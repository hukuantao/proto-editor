const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><head></head><body><div id="a">A</div><div id="b">B</div></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://example.test/' });
const w = dom.window, doc = w.document, sent = [];
let command;
w.require = () => ({ ipcRenderer: { sendToHost: (...args) => sent.push(args), on: (_, cb) => { command = cb; } } });
const a = doc.getElementById('a'), b = doc.getElementById('b');
a.getBoundingClientRect = () => ({ left: 20, top: 30, right: 70, bottom: 50, width: 50, height: 20 });
b.getBoundingClientRect = () => ({ left: 130, top: 80, right: 170, bottom: 110, width: 40, height: 30 });
w.eval(fs.readFileSync('src/inject.js', 'utf8'));
doc.dispatchEvent(new w.Event('DOMContentLoaded'));
function click(el, shiftKey) { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: !!shiftKey })); }
click(a); click(b, true);
b.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 130, clientY: 80 }));
doc.dispatchEvent(new w.MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: 160, clientY: 80 }));
doc.dispatchEvent(new w.MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: 160, clientY: 80 }));
const groupDrag = sent.filter(e => e[0] === 'pe-patch').at(-1)[1];
assert(groupDrag.type === 'batch' && groupDrag.patches.length === 2, 'multi-selection drag moves all members in one patch');
click(b); // 消费浏览器在拖动松手后合成的 click。
a.style.removeProperty('translate'); b.style.removeProperty('translate');
command(null, { cmd: 'align', direction: 'left' });
const patch = sent.filter(e => e[0] === 'pe-patch').at(-1)[1];
assert.strictEqual(patch.type, 'batch', 'multi-element alignment creates one undoable batch');
assert.strictEqual(patch.patches.length, 1, 'already aligned elements need no patch');
assert.strictEqual(patch.patches[0].selector, '#b');
assert.match(patch.patches[0].css.translate, /-110px/);
assert.match(b.style.getPropertyValue('translate'), /-110px/);
assert(sent.some(e => e[0] === 'pe-select' && e[1].selectionCount === 2), 'selection reports both items');
const cases = [
  ['center', '#a', '50px'], ['right', '#a', '100px'], ['top', '#b', '-50px'],
  ['middle', '#a', '30px'], ['bottom', '#a', '60px']
];
cases.forEach(([direction, selector, amount]) => {
  a.style.removeProperty('translate'); b.style.removeProperty('translate');
  command(null, { cmd: 'align', direction });
  const batch = sent.filter(e => e[0] === 'pe-patch').at(-1)[1];
  assert.strictEqual(batch.type, 'batch');
  assert(batch.patches.some(p => p.selector === selector && p.css.translate.includes(amount)), direction + ' aligns correct edge');
});
const replay = new JSDOM('<!doctype html><body><div id="a"></div><div id="b"></div></body>', { runScripts: 'outside-only' });
replay.window.__PE_PATCHES__ = [patch]; replay.window.__PE_NO_OBSERVER__ = true;
replay.window.eval(fs.readFileSync('src/runtime.js', 'utf8'));
replay.window.document.dispatchEvent(new replay.window.Event('DOMContentLoaded'));
assert.match(replay.window.document.getElementById('b').style.getPropertyValue('translate'), /-110px/, 'batch alignment replays');
// 父容器缩放时，视口中 110px 的位移对应局部 55px。
const scaled = doc.createElement('div'); scaled.style.transform = 'matrix(2, 0, 0, 2, 0, 0)';
doc.body.appendChild(scaled); scaled.appendChild(b);
a.style.removeProperty('translate'); b.style.removeProperty('translate');
click(a); click(b, true);
command(null, { cmd: 'align', direction: 'left' });
const scaledPatch = sent.filter(e => e[0] === 'pe-patch').at(-1)[1];
assert.match(scaledPatch.patches[0].css.translate, /-55px/, 'alignment converts the screen delta through a scaled parent');
// 元件自身的 CSS zoom 同样影响其独立 translate 位移。
b.style.zoom = '2'; a.style.removeProperty('translate'); b.style.removeProperty('translate');
command(null, { cmd: 'align', direction: 'left' });
const zoomPatch = sent.filter(e => e[0] === 'pe-patch').at(-1)[1];
assert.match(zoomPatch.patches[0].css.translate, /-27\.5px/, 'element zoom is included in coordinate conversion');
b.style.zoom = '';
// 样式表的动态 transform 和已有内联 transform 必须由原型继续控制。
const originalGetComputedStyle = w.getComputedStyle.bind(w);
w.getComputedStyle = function (element) {
  const computed = originalGetComputedStyle(element);
  if (element !== b) return computed;
  return new Proxy(computed, { get(target, key) { return key === 'transform' ? 'matrix(2, 0, 0, 2, 0, 0)' : target[key]; } });
};
b.style.transform = 'scale(3)';
command(null, { cmd: 'align', direction: 'left' });
const effectivePatch = sent.filter(e => e[0] === 'pe-patch').at(-1)[1];
assert.strictEqual(effectivePatch.patches[0].css.transform, undefined, 'alignment does not bake the computed stylesheet transform');
assert.strictEqual(b.style.transform, 'scale(3)', 'alignment leaves the original inline transform intact');
assert.strictEqual(b.style.getPropertyPriority('translate'), '', 'alignment does not set translate as important');
w.getComputedStyle = originalGetComputedStyle;
// 被选元件重绘移除后，不得把多选误当作单选并移动到画布。
a.remove();
const beforeStaleAlign = sent.filter(e => e[0] === 'pe-patch').length;
command(null, { cmd: 'align', direction: 'left' });
assert.strictEqual(sent.filter(e => e[0] === 'pe-patch').length, beforeStaleAlign, 'stale selection aborts alignment');
assert(sent.some(e => e[0] === 'pe-status' && /失效|重新选择/.test(e[1])), 'stale selection warns the user');
replay.window.close(); dom.window.close();
console.log('Alignment checks passed');
