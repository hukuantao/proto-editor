/*
 * 画布鼠标手势的离线验证（不依赖 Electron GUI）：
 * - Ctrl + 滚轮上/下滑：向宿主转发放大/缩小，普通滚轮不接管；
 * - 选中元件后 Ctrl + 左键长按：生成幂等的插入补丁并选中副本；
 * - 移动、松键、右键、交互模式都会取消长按，避免误复制。
 */
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');

const dom = new JSDOM(
  '<!doctype html><html><head></head><body><div id="item"><span id="child">Item</span></div><div id="other">Other</div></body></html>',
  { runScripts: 'outside-only', pretendToBeVisual: true }
);
const { window } = dom;
const events = [];
let command;
let timerId = 0;
const timers = new Map();

window.require = () => ({
  ipcRenderer: {
    sendToHost: (...args) => events.push(args),
    on: (name, cb) => { command = cb; }
  }
});
// 用可控定时器代替真实等待，长按测试无需真的等 550ms。
window.setTimeout = (fn, ms) => { const id = ++timerId; timers.set(id, { fn, ms }); return id; };
window.clearTimeout = (id) => timers.delete(id);
function fireTimers(ms) {
  Array.from(timers.entries()).filter(([, t]) => t.ms === ms).forEach(([id, t]) => {
    timers.delete(id);
    t.fn();
  });
}

window.eval(fs.readFileSync('src/inject.js', 'utf8'));
window.document.dispatchEvent(new window.Event('DOMContentLoaded'));

const doc = window.document;
const item = doc.getElementById('item');
const child = doc.getElementById('child');

function mouse(target, type, x, y, opts = {}) {
  const e = new window.MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y,
    button: opts.button || 0, ctrlKey: !!opts.ctrl
  });
  target.dispatchEvent(e);
  return e;
}
function wheel(deltaY, ctrl) {
  let e;
  if (window.WheelEvent) {
    e = new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, ctrlKey: ctrl });
  } else {
    e = new window.Event('wheel', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'deltaY', { value: deltaY });
    Object.defineProperty(e, 'ctrlKey', { value: ctrl });
  }
  child.dispatchEvent(e);
  return e;
}
function patches() { return events.filter((e) => e[0] === 'pe-patch').map((e) => e[1]); }
function zoomEvents() { return events.filter((e) => e[0] === 'pe-zoom').map((e) => e[1]); }
function selects() { return events.filter((e) => e[0] === 'pe-select').map((e) => e[1]); }

// 先选中元件，滚轮与长按都以当前选中项为准。
mouse(item, 'click', 10, 10);
assert.strictEqual(selects().at(-1).selector, '#item', 'click selects the element');

// Ctrl + 滚轮：上滑放大、下滑缩小，且阻止原型页面自身滚动。
const zoomBase = zoomEvents().length;
const up = wheel(-120, true);
assert.strictEqual(zoomEvents().length, zoomBase + 1, 'ctrl+wheel up sends one zoom event');
assert.strictEqual(zoomEvents().at(-1), 'in', 'ctrl+wheel up means zoom in');
assert.strictEqual(up.defaultPrevented, true, 'ctrl+wheel prevents prototype scroll');
const down = wheel(120, true);
assert.strictEqual(zoomEvents().at(-1), 'out', 'ctrl+wheel down means zoom out');
assert.strictEqual(down.defaultPrevented, true, 'ctrl+wheel down prevents prototype scroll');

// 普通滚轮不接管，交给原型页面。
const plain = wheel(120, false);
assert.strictEqual(zoomEvents().length, zoomBase + 2, 'plain wheel is not forwarded');
assert.strictEqual(plain.defaultPrevented, false, 'plain wheel keeps prototype scrolling');

// Ctrl + 滚轮是视图操作，交互模式下仍然可用。
command(null, { cmd: 'interact', on: true });
wheel(-120, true);
assert.strictEqual(zoomEvents().length, zoomBase + 3, 'interaction mode still forwards ctrl+wheel');
assert.strictEqual(zoomEvents().at(-1), 'in', 'interaction mode zoom keeps direction');
command(null, { cmd: 'interact', on: false });
// 进入交互模式会清空选中态，退出后重新选中才能测试长按复制。
mouse(item, 'click', 10, 10);

// Ctrl + 左键长按复制：生成 insert 补丁，副本错开显示并自动选中。
const patchBase = patches().length;
mouse(child, 'mousedown', 10, 10, { ctrl: true });
assert.strictEqual(item.classList.contains('pe-copying'), true, 'long press shows pending feedback');
fireTimers(550);
assert.strictEqual(patches().length, patchBase + 1, 'long press emits exactly one patch');
const copy = patches().at(-1);
assert.strictEqual(copy.type, 'insert', 'copy is persisted as an insert patch');
assert.strictEqual(copy.parentSelector, 'body', 'copy targets the same parent');
assert.strictEqual(copy.index, 1, 'copy is inserted right after the original');
assert(copy.html.includes('data-pe-insert="' + copy.id + '"'), 'copy html carries its own insert id');
const clone = doc.querySelector('[data-pe-insert="' + copy.id + '"]');
assert(clone, 'copy exists in the live DOM');
assert.notStrictEqual(clone, item, 'copy is a new node');
assert(clone.style.transform.replace(/\s/g, '').includes('translate(18px,18px)'), 'copy is visually offset');
assert.strictEqual(doc.querySelectorAll('#item').length, 1, 'original id is not duplicated');
assert.strictEqual(selects().at(-1).selector, '[data-pe-insert="' + copy.id + '"]', 'copy becomes selected');
assert(events.some((e) => e[0] === 'pe-status' && String(e[1]).includes('已复制元件')), 'status reports the copy');

// 长按后继续按住拖动：副本实时跟随指针，松键落定一条 style 补丁。
mouse(doc, 'mousemove', 60, 45);
const movedTransform = clone.style.transform.replace(/\s/g, '');
assert(movedTransform.includes('translate(18px,18px)translate(50px,35px)'), 'dragging offsets the copy live');
mouse(doc, 'mouseup', 60, 45);
assert.strictEqual(patches().length, patchBase + 2, 'drag emits one additional style patch');
const movePatch = patches().at(-1);
assert.strictEqual(movePatch.type, 'style', 'final position is a style patch');
assert.strictEqual(movePatch.selector, '[data-pe-insert="' + copy.id + '"]', 'style patch targets the copy');
assert(movePatch.css.transform.replace(/\s/g, '').includes('translate(50px,35px)'), 'style patch keeps drag offset');
assert(events.some((e) => e[0] === 'pe-status' && String(e[1]).includes('已复制并移动元件')), 'status reports final placement');
const copyPatches = [copy, movePatch];

// 长按期间移动鼠标会取消复制（保留普通拖拽的可能性）。
const beforeMove = patches().length;
mouse(child, 'mousedown', 10, 10, { ctrl: true });
mouse(doc, 'mousemove', 30, 10);
fireTimers(550);
assert.strictEqual(patches().length, beforeMove, 'moving during long press cancels copy');
assert.strictEqual(item.classList.contains('pe-copying'), false, 'cancel clears the pending feedback');

// 提前松键同样取消。
mouse(child, 'mousedown', 10, 10, { ctrl: true });
mouse(doc, 'mouseup', 10, 10);
fireTimers(550);
assert.strictEqual(patches().length, beforeMove, 'releasing early cancels copy');

// 右键 + Ctrl 不触发复制。
mouse(child, 'mousedown', 10, 10, { ctrl: true, button: 2 });
fireTimers(550);
assert.strictEqual(patches().length, beforeMove, 'right button never copies');

// 交互模式下也不复制。
command(null, { cmd: 'interact', on: true });
mouse(child, 'mousedown', 10, 10, { ctrl: true });
fireTimers(550);
assert.strictEqual(patches().length, beforeMove, 'interaction mode never copies');

// 副本补丁必须能被保存后的重放运行时还原，否则保存重开就丢失。
const replayDom = new JSDOM(
  '<!doctype html><html><head></head><body><div id="item"><span id="child">Item</span></div><div id="other">Other</div></body></html>',
  { runScripts: 'outside-only', pretendToBeVisual: true }
);
replayDom.window.__PE_PATCHES__ = copyPatches;
replayDom.window.eval(fs.readFileSync('src/runtime.js', 'utf8'));
replayDom.window.document.dispatchEvent(new replayDom.window.Event('DOMContentLoaded'));
const replayClone = replayDom.window.document.querySelector('[data-pe-insert="' + copy.id + '"]');
assert(replayClone, 'copy patch replays into a fresh document');
assert(replayClone.style.transform.replace(/\s/g, '').includes('translate(18px,18px)translate(50px,35px)'), 'replayed copy keeps its final dragged offset');

dom.window.close();
replayDom.window.close();
console.log('Canvas gesture checks passed');
