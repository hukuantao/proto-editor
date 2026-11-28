/* 验证属性数值控件的键盘步进、标签拖动与即时预览事件。 */
'use strict';
var assert = require('assert');
var JSDOM = require('jsdom').JSDOM;
var controls = require('../src/numeric-controls');
var dom = new JSDOM('<!doctype html><body><div id="panel">' +
  '<label><span id="width-label">宽度</span><input id="width" type="number" min="0" max="20" step="0.1" value="5.5"></label>' +
  '<div><span id="border-label">描边</span><input id="border" type="number" value="3"></div>' +
  '<label for="rotate" id="rotate-label">旋转</label><input id="rotate" type="number" value="-2">' +
  '<input id="plain" type="text" value="abc"></div></body>', { url: 'https://editor.local/', pretendToBeVisual: true });
var win = dom.window, doc = win.document, panel = doc.querySelector('#panel');
controls.install({ document: doc, root: panel });
function key(input, name, shift) {
  var event = new win.KeyboardEvent('keydown', { key: name, shiftKey: !!shift, bubbles: true, cancelable: true });
  input.dispatchEvent(event);
  input.dispatchEvent(new win.KeyboardEvent('keyup', { key: name, shiftKey: !!shift, bubbles: true }));
  return event;
}
function mouse(target, type, x, opts) {
  var event = new win.MouseEvent(type, Object.assign({ button: 0, clientX: x, bubbles: true, cancelable: true }, opts || {}));
  target.dispatchEvent(event); return event;
}
var width = doc.getElementById('width'), notifications = [];
width.addEventListener('input', function () { notifications.push(['input', width.value]); });
width.addEventListener('change', function () { notifications.push(['change', width.value]); });
assert.ok(key(width, 'ArrowUp').defaultPrevented, '方向键由编辑器处理，防止浏览器重复步进');
assert.strictEqual(width.value, '6.5', '上键应加 1');
key(width, 'ArrowDown', true);
assert.strictEqual(width.value, '0', 'Shift+下键减 10，并遵守最小值');
assert.ok(notifications.some(function (event) { return event[0] === 'input'; }), '键盘步进触发实时预览');
assert.ok(notifications.some(function (event) { return event[0] === 'change'; }), '键盘松开结束一次调整');
width.value = '5.5'; notifications.length = 0;
mouse(doc.getElementById('width-label'), 'mousedown', 100);
mouse(win, 'mousemove', 104);
assert.strictEqual(width.value, '9.5', '标签向右拖动 4 像素应加 4');
mouse(win, 'mouseup', 104);
assert.deepStrictEqual(notifications.map(function (event) { return event[0]; }), ['input', 'change']);
mouse(doc.getElementById('width-label'), 'mousedown', 0);
mouse(win, 'mousemove', 50);
assert.strictEqual(width.value, '20', '拖动遵守最大值');
key(doc, 'Escape');
assert.strictEqual(width.value, '9.5', 'Esc 取消拖动应恢复原始值');
notifications.length = 0;
mouse(doc.getElementById('width-label'), 'mousedown', 100);
mouse(win, 'mousemove', 102);
win.dispatchEvent(new win.Event('blur'));
mouse(win, 'mousemove', 106);
assert.strictEqual(width.value, '9.5', '窗口失焦应取消拖动且不能继续变化');
var border = doc.getElementById('border');
mouse(doc.getElementById('border-label'), 'mousedown', 0); mouse(win, 'mousemove', -2); mouse(win, 'mouseup', -2);
assert.strictEqual(border.value, '1', '同一容器中的 span 可拖动');
var rotate = doc.getElementById('rotate');
mouse(doc.getElementById('rotate-label'), 'mousedown', 0); mouse(win, 'mousemove', 3); mouse(win, 'mouseup', 3);
assert.strictEqual(rotate.value, '1', 'for 关联的标签可拖动');
// 事件委托还需覆盖安装后创建的组件专属属性。
var dynamic = doc.createElement('div');
dynamic.innerHTML = '<span id="dynamic-label">边距</span><input id="dynamic-value" type="number" min="-5" max="5" value="0.25">';
panel.appendChild(dynamic);
var dynamicInput = doc.getElementById('dynamic-value');
mouse(doc.getElementById('dynamic-label'), 'mousedown', 10); mouse(win, 'mousemove', 12); mouse(win, 'mouseup', 12);
assert.strictEqual(dynamicInput.value, '2.25', '后续新增字段仍可拖动并保留小数');
dynamicInput.disabled = true;
assert.strictEqual(key(dynamicInput, 'ArrowUp').defaultPrevented, false, '禁用字段不接管方向键');
assert.strictEqual(dynamicInput.value, '2.25');
assert.strictEqual(key(doc.getElementById('plain'), 'ArrowUp').defaultPrevented, false, '普通文本输入不受影响');
dom.window.close();
console.log('数值输入步进、拖动与事件检查通过');
