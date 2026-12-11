/* 右侧属性面板收起与左右面板拖动调宽（jsdom 离线验证）。 */
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');

function bootEditor() {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://editor.local/' });
  const w = dom.window;
  let menu = null;
  w.pe = { getRuntime: async () => ({}), onMenuAction: cb => { menu = cb; } };
  // 按 index.html 中的顺序加载全部脚本，与真实页面一致。
  const html = fs.readFileSync('src/index.html', 'utf8');
  for (const m of html.matchAll(/<script src="([^"]+)"><\/script>/g)) w.eval(fs.readFileSync('src/' + m[1], 'utf8'));
  return { w, doc: w.document, menu: name => menu(name) };
}

// ---------- 收起 / 展开 ----------
{
  const { doc, menu } = bootEditor();
  const inspector = doc.getElementById('inspector');
  const inner = doc.getElementById('btn-collapse-inspector');
  const bar = doc.getElementById('btn-toggle-inspector');
  assert.ok(inspector && inner && bar, '属性面板提供标题栏与工具栏两个收起按钮');
  assert.strictEqual(inner.getAttribute('aria-controls'), 'inspector');
  inner.click();
  assert.ok(inspector.classList.contains('collapsed'), '标题栏按钮收起属性面板');
  assert.strictEqual(inner.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(bar.getAttribute('aria-expanded'), 'false', '工具栏按钮同步状态');
  assert.strictEqual(bar.textContent, '‹');
  assert.ok(bar.classList.contains('active'));
  assert.match(bar.getAttribute('aria-label'), /展开属性面板/);
  bar.click();
  assert.ok(!inspector.classList.contains('collapsed'), '工具栏按钮展开属性面板');
  assert.strictEqual(inner.textContent, '›');
  menu('toggle-inspector');
  assert.ok(inspector.classList.contains('collapsed'), '菜单 / 快捷键动作 toggle-inspector 可收起');
  menu('toggle-inspector');
  // 左侧原有行为保持不变。
  doc.getElementById('btn-collapse-library').click();
  assert.ok(doc.getElementById('library').classList.contains('collapsed'), '组件库仍可收起');
  assert.strictEqual(doc.getElementById('btn-toggle-library').textContent, '›');
  doc.getElementById('patch-count').click();
  assert.ok(!doc.getElementById('library').classList.contains('collapsed'), '点修改数仍会展开组件库');
}
console.log('verify-panel-layout 收起部分通过');

// ---------- 拖动调宽 ----------
const PanelResize = require('../src/panel-resize.js');
const { clampWidth, LIMITS, STORAGE_KEY } = PanelResize;
assert.ok(/<script src="panel-resize\.js"><\/script>/.test(fs.readFileSync('src/index.html', 'utf8')), 'index.html 引入 panel-resize.js');

// 纯函数：上下限、给画布留 320px、非法值。
assert.strictEqual(clampWidth('library', 100), LIMITS.library.min, '低于最小值时取最小值');
assert.strictEqual(clampWidth('library', 900), LIMITS.library.max, '超过最大值时取最大值');
assert.strictEqual(clampWidth('inspector', 300.4), 300, '宽度取整');
assert.strictEqual(clampWidth('inspector', 500, { workspaceWidth: 1000, otherWidth: 238 }), 1000 - 238 - 320, '给画布至少留 320px');
assert.strictEqual(clampWidth('library', 400, { workspaceWidth: 600, otherWidth: 274 }), LIMITS.library.min, '空间不足时不低于最小值');
assert.strictEqual(clampWidth('library', 'abc'), LIMITS.library.def, '非法值回退默认值');

function memoryStorage(initial) {
  const data = Object.assign({}, initial);
  return { data, getItem: k => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); } };
}
function mount(storage) {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { pretendToBeVisual: true });
  const doc = dom.window.document;
  const api = PanelResize.init({ document: doc, workspace: doc.querySelector('.workspace'), library: doc.getElementById('library'), inspector: doc.getElementById('inspector'), storage });
  return { w: dom.window, doc, api, ws: doc.querySelector('.workspace') };
}
const down = (w, x) => new w.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: x });
const move = (w, x) => new w.MouseEvent('pointermove', { bubbles: true, clientX: x });
const up = (w, x) => new w.MouseEvent('pointerup', { bubbles: true, clientX: x });
const key = (w, k) => new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });

{
  const storage = memoryStorage();
  const { w, doc, api, ws } = mount(storage);
  const left = doc.querySelector('.panel-resizer-library'), right = doc.querySelector('.panel-resizer-inspector');
  assert.ok(left && right, '两侧拖动条已创建');
  assert.strictEqual(left.previousElementSibling.id, 'library', '左拖动条紧跟组件库');
  assert.strictEqual(right.nextElementSibling.id, 'inspector', '右拖动条紧邻属性面板');
  assert.strictEqual(left.getAttribute('role'), 'separator');
  assert.strictEqual(left.getAttribute('aria-controls'), 'library');
  assert.strictEqual(ws.style.getPropertyValue('--library-width'), '', '未拖动时沿用 CSS 默认宽度');

  left.dispatchEvent(down(w, 238));
  assert.ok(doc.body.classList.contains('panel-resizing'), '拖动中标记 body');
  w.dispatchEvent(move(w, 300));
  assert.strictEqual(ws.style.getPropertyValue('--library-width'), '300px', '组件库向右拖变宽');
  w.dispatchEvent(up(w, 300));
  assert.ok(!doc.body.classList.contains('panel-resizing'), '松开后移除拖动标记');
  assert.deepStrictEqual(JSON.parse(storage.data[STORAGE_KEY]), { library: 300 }, '松开后保存宽度');
  w.dispatchEvent(move(w, 400));
  assert.strictEqual(ws.style.getPropertyValue('--library-width'), '300px', '松开后不再跟随鼠标');

  right.dispatchEvent(down(w, 900));
  w.dispatchEvent(move(w, 850));
  w.dispatchEvent(up(w, 850));
  assert.strictEqual(ws.style.getPropertyValue('--inspector-width'), '324px', '属性面板向左拖变宽');

  right.dispatchEvent(key(w, 'ArrowRight'));
  assert.strictEqual(ws.style.getPropertyValue('--inspector-width'), '308px', '→ 键让属性面板变窄 16px');
  left.dispatchEvent(key(w, 'ArrowLeft'));
  assert.strictEqual(ws.style.getPropertyValue('--library-width'), '284px', '← 键让组件库变窄 16px');
  assert.strictEqual(left.getAttribute('aria-valuenow'), '284', '拖动条报告当前宽度');

  left.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
  assert.strictEqual(ws.style.getPropertyValue('--library-width'), '', '双击恢复默认宽度');
  assert.deepStrictEqual(JSON.parse(storage.data[STORAGE_KEY]), { inspector: 308 }, '双击后删除该侧保存值');

  doc.getElementById('inspector').classList.add('collapsed');
  api.refresh();
  assert.ok(right.hidden, '面板收起时隐藏拖动条');
  right.dispatchEvent(down(w, 900));
  assert.ok(!doc.body.classList.contains('panel-resizing'), '收起的面板不能拖动');
}
{
  const { ws } = mount(memoryStorage({ [STORAGE_KEY]: JSON.stringify({ library: 999, inspector: 320 }) }));
  assert.strictEqual(ws.style.getPropertyValue('--library-width'), '480px', '恢复时夹到最大值');
  assert.strictEqual(ws.style.getPropertyValue('--inspector-width'), '320px', '恢复保存的宽度');
}
{
  const { ws } = mount(memoryStorage({ [STORAGE_KEY]: '{bad' }));
  assert.strictEqual(ws.style.getPropertyValue('--library-width'), '', '损坏的存储值被忽略');
}
{
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const { w, doc, ws } = mount(throwing);
  doc.querySelector('.panel-resizer-library').dispatchEvent(key(w, 'ArrowRight'));
  assert.strictEqual(ws.style.getPropertyValue('--library-width'), '254px', '存储不可用时本次运行仍可调整');
}
// 编辑器接入：收起属性面板时隐藏右侧拖动条。
{
  const { doc } = bootEditor();
  const right = doc.querySelector('.panel-resizer-inspector');
  assert.ok(right && !right.hidden, '编辑器初始化拖动条');
  doc.getElementById('btn-toggle-inspector').click();
  assert.ok(right.hidden, '编辑器收起属性面板后隐藏右侧拖动条');
  doc.getElementById('btn-toggle-inspector').click();
  assert.ok(!right.hidden, '展开后恢复右侧拖动条');
}
console.log('verify-panel-layout 全部通过');
