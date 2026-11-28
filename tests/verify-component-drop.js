/* 组件拖放验证布局、自由定位和旧插入补丁的重放。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const html = '<!doctype html><body><div id="target" style="position:relative"></div></body>';
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
const target = window.document.getElementById('target');
const sent = [];
let command;
window.document.elementFromPoint = () => target;
target.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 });
window.require = () => ({ ipcRenderer: { sendToHost: (...args) => sent.push(args), on: (channel, cb) => { command = cb; } } });
window.eval(fs.readFileSync('src/inject.js', 'utf8'));
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
function drop(value, x, y) {
  const event = new window.MouseEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['text/plain'], getData: () => value } });
  target.dispatchEvent(event);
  return event;
}
function patchCount() { return sent.filter(entry => entry[0] === 'pe-patch').length; }
function lastPatch() { return sent.filter(entry => entry[0] === 'pe-patch').at(-1)[1]; }

// 组件库令牌错误时，不能消耗拖动或插入任何内容。
command(null, { cmd: 'prepare-component-drag', token: 'flow', name: '按钮', html: '<button>布局按钮</button>' });
drop('PE_COMPONENT:wrong', 90, 120);
assert.strictEqual(patchCount(), 0, 'untrusted drag is ignored');
const flowEvent = drop('PE_COMPONENT:flow', 90, 120);
const flowPatch = lastPatch();
const flowButton = target.querySelector('button');
assert(flowEvent.defaultPrevented, 'valid drop is consumed');
assert.strictEqual(flowPatch.type, 'insert');
assert.strictEqual(flowPatch.parentSelector, '#target', 'default drop uses the hit container');
assert(flowButton, 'flow component is inserted into the container');
assert.notStrictEqual(flowButton.style.position, 'absolute', 'default placement follows layout');
assert.strictEqual(flowButton.getAttribute('data-pe-insert'), flowPatch.id, 'flow placement has a stable anchor');

// 自由定位仍以鼠标位置放置，并记录到同一个定位容器的补丁中。
command(null, { cmd: 'prepare-component-drag', token: 'free', name: '自由按钮', html: '<button>自由按钮</button>', placementMode: 'free' });
drop('PE_COMPONENT:free', 90, 120);
const freePatch = lastPatch();
const freeButton = target.querySelector('[data-pe-insert="' + freePatch.id + '"]');
assert.strictEqual(freePatch.parentSelector, '#target');
assert(freeButton, 'free component is inserted into the positioned container');
assert.strictEqual(freeButton.style.position, 'absolute');
assert.strictEqual(freeButton.style.left, '90px');
assert.strictEqual(freeButton.style.top, '120px');
assert(freePatch.html.includes('left: 90px') && freePatch.html.includes('top: 120px'), 'free coordinates are saved in the insert patch');

const replay = new JSDOM(html, { runScripts: 'outside-only' });
// 旧版补丁可无须 data-pe-insert 写入 HTML，运行时继续补上锚点。
const legacy = { id: 'legacy', type: 'insert', parentSelector: 'body', index: 1, html: '<button style="position:absolute;left:5px;top:6px">旧按钮</button>' };
replay.window.__PE_PATCHES__ = [flowPatch, freePatch, legacy, { type: 'style', selector: '[data-pe-insert="' + freePatch.id + '"]', css: { color: 'red' } }];
replay.window.__PE_NO_OBSERVER__ = true;
replay.window.eval(fs.readFileSync('src/runtime.js', 'utf8'));
replay.window.document.dispatchEvent(new replay.window.Event('DOMContentLoaded'));
const restoredFlow = replay.window.document.querySelector('#target [data-pe-insert="' + flowPatch.id + '"]');
const restoredFree = replay.window.document.querySelector('#target [data-pe-insert="' + freePatch.id + '"]');
const restoredLegacy = replay.window.document.querySelector('body > [data-pe-insert="legacy"]');
assert(restoredFlow && restoredFlow.textContent === '布局按钮', 'layout insertion survives replay');
assert(restoredFree && restoredFree.style.left === '90px' && restoredFree.style.top === '120px', 'free coordinates survive replay');
assert.strictEqual(restoredFree.style.color, 'red', 'later patches can target the stable anchor');
assert(restoredLegacy && restoredLegacy.style.left === '5px' && restoredLegacy.style.top === '6px', 'legacy insert patch survives replay');
replay.window.close();
dom.window.close();
console.log('Component drop checks passed');
