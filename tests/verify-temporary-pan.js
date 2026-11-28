/* 验证 guest 将空格和中键交给宿主，同时保留输入与交互模式。 */
'use strict';
var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var dom = new JSDOM('<!doctype html><body><div id="target" tabindex="0">文字</div><input id="input"></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
var win = dom.window, doc = win.document, messages = [], command;
win.require = function () { return { ipcRenderer: { on: function (_, fn) { command = fn; }, sendToHost: function () { messages.push(Array.from(arguments)); } } }; };
win.eval(fs.readFileSync('src/inject.js', 'utf8'));
doc.dispatchEvent(new win.Event('DOMContentLoaded'));
var target = doc.getElementById('target'), input = doc.getElementById('input');
function key(node, type) { var event = new win.KeyboardEvent(type, { key: ' ', code: 'Space', bubbles: true, cancelable: true }); node.dispatchEvent(event); return event; }
function mouse(node, type, button) { var event = new win.MouseEvent(type, { button: button, clientX: 10, clientY: 20, bubbles: true, cancelable: true }); node.dispatchEvent(event); return event; }
function phases() { return messages.filter(function (item) { return item[0] === 'pe-temporary-pan'; }).map(function (item) { return item[1].phase; }); }
target.focus();
assert.strictEqual(key(target, 'keydown').defaultPrevented, true);
assert.strictEqual(mouse(target, 'mousedown', 0).defaultPrevented, true);
mouse(target, 'mousemove', 0); mouse(target, 'mouseup', 0); key(target, 'keyup');
assert.deepStrictEqual(phases(), ['space-down', 'start', 'move', 'end', 'space-up']);
messages.length = 0;
assert.strictEqual(mouse(target, 'mousedown', 1).defaultPrevented, true);
mouse(target, 'mouseup', 1);
assert.deepStrictEqual(phases(), ['start', 'end']);
messages.length = 0; input.focus();
assert.strictEqual(key(input, 'keydown').defaultPrevented, false, '输入框内空格应交给原型');
assert.deepStrictEqual(phases(), []);
command(null, { cmd: 'interact', on: true }); target.focus();
assert.strictEqual(key(target, 'keydown').defaultPrevented, false, '交互模式空格应交给原型');
assert.strictEqual(mouse(target, 'mousedown', 1).defaultPrevented, false, '交互模式中键应交给原型');
assert.deepStrictEqual(phases(), []);
dom.window.close();
console.log('guest 临时平移和输入保护检查通过');
