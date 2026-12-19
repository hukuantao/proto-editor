/* 验证拖拽取消（Esc/右键）、行内重命名、缩放到选区与边缘自动平移。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');

function rect(x, y, width, height) { return { left: x, top: y, right: x + width, bottom: y + height, width, height }; }

// ---------- 注入层（访客） ----------
const guest = new JSDOM('<!doctype html><body><div id="item" style="width:100px;height:50px;translate: 5px 7px"></div><div id="other"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
const w = guest.window, d = w.document, messages = [];
let command;
w.require = () => ({ ipcRenderer: { on: (_, fn) => { command = fn; }, sendToHost: (...args) => messages.push(args) } });
const item = d.getElementById('item'), other = d.getElementById('other');
item.getBoundingClientRect = () => rect(100, 100, parseFloat(item.style.width) || 100, parseFloat(item.style.height) || 50);
other.getBoundingClientRect = () => rect(250, 100, 100, 50);
d.documentElement.getBoundingClientRect = () => rect(0, 0, 1000, 800);
w.eval(fs.readFileSync('src/inject.js', 'utf8'));
d.dispatchEvent(new w.Event('DOMContentLoaded'));
function mouse(target, type, x, y, extra) {
  target.dispatchEvent(new w.MouseEvent(type, Object.assign({ bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }, extra || {})));
}
function key(k) { d.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }
function patches() { return messages.filter(m => m[0] === 'pe-patch'); }

mouse(item, 'click', 150, 125);
command(null, { cmd: 'snap', on: false });
assert.notStrictEqual(d.querySelector('#pe-overlay').style.display, 'none', '选中后显示覆盖层');

// 1. Esc 取消移动：恢复原始 translate，不提交补丁，选区保留。
mouse(item, 'mousedown', 150, 125);
mouse(d, 'mousemove', 190, 140);
assert.notStrictEqual(item.style.getPropertyValue('translate'), '5px 7px', '拖拽预览已修改 translate');
const beforeEsc = patches().length;
key('Escape');
assert.strictEqual(item.style.getPropertyValue('translate'), '5px 7px', 'Esc 恢复拖拽前的行内 translate');
assert.strictEqual(patches().length, beforeEsc, 'Esc 不提交移动补丁');
assert.notStrictEqual(d.querySelector('#pe-overlay').style.display, 'none', 'Esc 取消拖拽不清除选区');
mouse(d, 'mousemove', 250, 200);
assert.strictEqual(item.style.getPropertyValue('translate'), '5px 7px', '取消后继续移动鼠标不再拖动元件');
mouse(d, 'mouseup', 250, 200);
assert.strictEqual(patches().length, beforeEsc, '取消后 mouseup 不提交补丁');

// 2. 右键取消移动。
mouse(item, 'mousedown', 150, 125);
mouse(d, 'mousemove', 180, 130);
assert.notStrictEqual(item.style.getPropertyValue('translate'), '5px 7px', '右键取消前已有预览位移');
mouse(item, 'contextmenu', 180, 130);
assert.strictEqual(item.style.getPropertyValue('translate'), '5px 7px', '右键取消恢复 translate');
assert.strictEqual(patches().length, beforeEsc, '右键取消不提交补丁');

// 3. Esc 取消缩放：恢复原始宽高和 translate。
const se = d.querySelector('#pe-overlay .pe-se');
mouse(se, 'mousedown', 200, 150);
mouse(d, 'mousemove', 240, 160);
assert.notStrictEqual(item.style.width, '100px', '缩放预览已修改宽度');
key('Escape');
assert.strictEqual(item.style.width, '100px', 'Esc 恢复缩放前的行内宽度');
assert.strictEqual(item.style.height, '50px', 'Esc 恢复缩放前的行内高度');
assert.strictEqual(item.style.getPropertyValue('translate'), '5px 7px', 'Esc 恢复缩放前的 translate');
assert.strictEqual(patches().length, beforeEsc, 'Esc 不提交缩放补丁');

// 4. 正常拖拽仍提交补丁。
mouse(item, 'mousedown', 150, 125);
mouse(d, 'mousemove', 190, 140);
mouse(d, 'mouseup', 190, 140);
assert.strictEqual(patches().length, beforeEsc + 1, '正常拖拽提交一次补丁');
item.style.setProperty('translate', '5px 7px');

// 5. 边缘平移回报：宿主平移后访客坐标增量继续拖动。
mouse(item, 'mousedown', 150, 125);
mouse(d, 'mousemove', 190, 140);
const beforePan = item.style.getPropertyValue('translate');
command(null, { cmd: 'edge-panned', dx: 16, dy: 0 });
assert.notStrictEqual(item.style.getPropertyValue('translate'), beforePan, '边缘平移回报后继续位移');
assert.match(item.style.getPropertyValue('translate'), /61(?:\.0+)?px/, '平移量累加到拖拽位移');
mouse(d, 'mouseup', 190, 140);
item.style.setProperty('translate', '5px 7px');

// 6. 选区包围盒回报。
command(null, { cmd: 'selection-rect' });
const box = messages.filter(m => m[0] === 'pe-selection-rect').at(-1)[1];
assert.deepStrictEqual([box.ok, box.x, box.y, box.width, box.height], [true, 100, 100, 100, 50], '回报当前选区包围盒');
guest.window.close();

// ---------- 宿主：缩放至选区与边缘平移 ----------
const PELayers = require('../src/layers-panel.js');
(async function () {
  const host = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only', url: 'https://editor.local/' });
  const win = host.window, doc = win.document, file = 'F:/one.html', sent = [];
  win.pe = {
    getRuntime: async function () { return {}; },
    openFile: async function () { return { path: file, clean: '<body></body>', patches: [], revision: '1' }; },
    writePreview: async function () { return { ok: true, file: 'F:/preview.html' }; },
    cleanupPreview: function () {}
  };
  win.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  win.eval(fs.readFileSync('src/editor.js', 'utf8'));
  const canvas = doc.getElementById('canvas');
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 960 });
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 540 });
  const view = doc.getElementById('preview'), stage = view.parentElement;
  view.executeJavaScript = function () { return Promise.resolve(); };
  view.send = function (channel, cmd) { sent.push([channel, cmd]); };
  view.setZoomFactor = function () {};
  try {
    doc.getElementById('btn-open').click();
    await new Promise(r => setTimeout(r, 20));
    const token = new URL(view.src).searchParams.get('peSession');
    function guestMessage(channel, args) {
      const event = new win.Event('ipc-message'); event.channel = channel; event.args = [args, token]; view.dispatchEvent(event);
    }
    guestMessage('pe-log', 'inject-ready');
    doc.getElementById('btn-zoom-selection').click();
    assert.strictEqual(sent.filter(x => x[1] && x[1].cmd === 'selection-rect').length, 1, '按钮向访客请求选区包围盒');
    guestMessage('pe-selection-rect', { ok: true, x: 100, y: 50, width: 400, height: 200 });
    assert.strictEqual(doc.getElementById('btn-zoom-reset').textContent, '216%', '缩放到选区并限制在缩放范围内');
    assert.strictEqual(stage.style.left, '-168px', '选区水平居中');
    assert.strictEqual(stage.style.top, '-54px', '选区垂直居中');
    guestMessage('pe-edge-pan', { x: 1, y: 0 });
    assert.strictEqual(stage.style.left, '-184px', '右边缘触发画布向左平移');
    const pan = sent.filter(x => x[1] && x[1].cmd === 'edge-panned').at(-1)[1];
    assert.deepStrictEqual([pan.dx, pan.dy], [16, 0], '回报访客坐标增量');
  } finally {
    win.close();
  }

  // ---------- 图层面板行内重命名 ----------
  const panelDom = new JSDOM('<!doctype html><body><div id="layers-groups"></div><div id="layers-list"></div><input id="layers-search"><button id="layers-refresh"></button><button id="layers-group-create"></button></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const pw = panelDom.window, pd = pw.document, panelSent = [];
  pw.prompt = function () { throw new Error('不应调用 prompt'); };
  const panel = PELayers.create({
    document: pd, send: function (cmd) { panelSent.push(cmd); }, select: function () {}, selectGroup: function () {},
    move: function () {}, captureGroup: function () {}, status: function () {}
  });
  panel.restore('demo.html');
  panel.setItems([{ selector: '#a', label: 'A', depth: 0 }]);
  function renameButton(scope) {
    return Array.from(scope.querySelectorAll('button')).find(b => b.title.indexOf('重命名') === 0);
  }
  renameButton(pd.querySelector('.layer-row')).click();
  let input = pd.querySelector('.layer-rename-input');
  assert.ok(input, '行内重命名显示输入框');
  input.value = '新名字';
  input.dispatchEvent(new pw.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.ok(pd.querySelector('.layer-row').textContent.includes('新名字'), 'Enter 提交图层名称');
  assert.strictEqual(panelSent.filter(c => c.cmd === 'layers-state').at(-1).state['#a'].name, '新名字', '图层名称写入状态');

  renameButton(pd.querySelector('.layer-row')).click();
  input = pd.querySelector('.layer-rename-input');
  input.value = '不应保存';
  input.dispatchEvent(new pw.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.ok(pd.querySelector('.layer-row').textContent.includes('新名字'), 'Esc 取消图层重命名');

  panel.setGroups([{ id: 'g1', name: '分组 1', members: ['#a', '#b'] }]);
  renameButton(pd.querySelector('.layer-group-row')).click();
  input = pd.querySelector('.layer-rename-input');
  input.value = '设计分组';
  input.dispatchEvent(new pw.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.ok(pd.querySelector('.layer-group-row').textContent.includes('设计分组'), 'Enter 提交分组名称');
  panelDom.window.close();
  console.log('拖拽取消、行内重命名、缩放到选区与边缘平移检查通过');
})().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
