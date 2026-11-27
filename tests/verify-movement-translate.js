/* 验证普通移动使用独立 translate，并保持旧格式 transform 补丁可重放。 */
'use strict';

var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var html = '<!doctype html><html><head><style>' +
  '#item { transform: scale(1); } #item:hover { transform: translateY(-8px); }' +
  '</style></head><body><button id="item" style="translate: 5px 7px">按钮</button></body></html>';
var dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
var win = dom.window;
var doc = win.document;
var messages = [];
var receive;
win.require = function () {
  return { ipcRenderer: {
    sendToHost: function () { messages.push(Array.from(arguments)); },
    on: function (_, callback) { receive = callback; }
  } };
};
win.eval(fs.readFileSync('src/inject.js', 'utf8'));
doc.dispatchEvent(new win.Event('DOMContentLoaded'));
var item = doc.getElementById('item');
function mouse(target, type, x, y) {
  target.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
}
mouse(item, 'click', 10, 10);
receive(null, { cmd: 'snap', on: false });
mouse(item, 'mousedown', 10, 10);
mouse(doc, 'mousemove', 30, 25);
mouse(doc, 'mouseup', 30, 25);
var patch = messages.filter(function (message) { return message[0] === 'pe-patch'; }).at(-1)[1];
assert.strictEqual(item.style.transform, '', '拖动不得覆盖原型自身 transform');
assert.ok(patch.css.translate, '移动补丁应写入独立 translate');
assert.strictEqual(patch.css.transform, undefined, '新移动补丁不得包含 transform');
assert.strictEqual(item.style.getPropertyPriority('translate'), '', '普通移动不应设置 important');
assert.ok(/25(?:\.0+)?px/.test(patch.css.translate) && /22(?:\.0+)?px/.test(patch.css.translate), '在已有内联 translate 上累加拖动位移');

// 旋转父容器后，面板仍使用父容器坐标，改 X 与沿父容器 X 方向拖动一致。
var parent = doc.createElement('div');
var child = doc.createElement('button');
child.id = 'rotated-child';
parent.style.transform = 'matrix(0,1,-1,0,0,0)';
parent.appendChild(child);
doc.body.appendChild(parent);
Object.defineProperties(parent, { offsetWidth: { value: 200 }, offsetHeight: { value: 120 } });
Object.defineProperties(child, { offsetWidth: { value: 50 }, offsetHeight: { value: 20 }, offsetParent: { value: parent } });
parent.getBoundingClientRect = function () { return { left: 100, top: 50, width: 120, height: 200 }; };
child.getBoundingClientRect = function () { return { left: 160, top: 80, width: 20, height: 50 }; };
receive(null, { cmd: 'layer-select', selector: '#rotated-child' });
var selection = messages.filter(function (message) { return message[0] === 'pe-select'; }).at(-1)[1];
assert.strictEqual(selection.position.x, 30);
assert.strictEqual(selection.position.y, 40);
receive(null, { cmd: 'applyPosition', axis: 'x', value: 40 });
var positionPatch = messages.filter(function (message) { return message[0] === 'pe-patch'; }).at(-1)[1];
assert.strictEqual(positionPatch.css.translate, '10px 0px');

// 旧版本的 transform 补丁仍然按原样重放，包括原有的 important 标记。
var legacy = new JSDOM(html, { runScripts: 'outside-only' });
legacy.window.__PE_PATCHES__ = [{ type: 'style', selector: '#item', css: { transform: 'translate(20px,15px) matrix(1,0,0,1,0,0)' }, important: true }];
legacy.window.__PE_NO_OBSERVER__ = true;
legacy.window.eval(fs.readFileSync('src/runtime.js', 'utf8'));
legacy.window.document.dispatchEvent(new legacy.window.Event('DOMContentLoaded'));
var restored = legacy.window.document.getElementById('item');
assert.strictEqual(restored.style.transform.replace(/\s/g, ''), 'translate(20px,15px)matrix(1,0,0,1,0,0)');
assert.strictEqual(restored.style.getPropertyPriority('transform'), 'important');
legacy.window.close();
win.close();
console.log('独立 translate 位移与旧补丁重放检查通过');
