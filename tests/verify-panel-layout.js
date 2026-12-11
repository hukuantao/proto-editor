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
