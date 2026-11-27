const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const host = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true });
const page = new JSDOM('<!doctype html><html><head></head><body><div id="item" style="position:absolute;left:1px;background-color:rgb(1,2,3)">A</div><div id="other">Other</div></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true });
const h = host.window, p = page.window;
h.pe = { getRuntime: () => Promise.resolve({}), cleanupPreview: () => {} };
h.eval(fs.readFileSync('src/component-library.js', 'utf8'));
h.eval(fs.readFileSync('src/color-controls.js', 'utf8'));
h.eval(fs.readFileSync('src/editor.js', 'utf8'));
const view = h.document.getElementById('preview');
view.executeJavaScript = () => Promise.resolve();
let receive;
p.require = () => ({ ipcRenderer: {
  on: (_, cb) => { receive = cb; },
  sendToHost: (channel, data) => { const event = new h.Event('ipc-message'); event.channel = channel; event.args = [data]; view.dispatchEvent(event); }
} });
p.eval(fs.readFileSync('src/inject.js', 'utf8'));
p.document.dispatchEvent(new p.Event('DOMContentLoaded'));
view.send = (_, cmd) => receive(null, cmd);
const item = p.document.getElementById('item');
item.dispatchEvent(new p.MouseEvent('click', { bubbles: true, cancelable: true }));
const el = id => h.document.getElementById(id);
function input(id, value) { const node = el(id); node.value = value; node.dispatchEvent(new h.Event('input', { bubbles: true })); }
input('prop-text', 'AB');
assert.strictEqual(item.textContent, 'AB', 'text immediately previews');
input('prop-text', 'ABC');
assert.strictEqual(item.textContent, 'ABC');
assert.match(el('patch-count').textContent, /补丁 1 · 可撤销 1/, 'typing groups undo history');
input('prop-left', '20');
assert.match(item.style.getPropertyValue('translate'), /^20px(?: 0px)?$/, 'X position previews through translate');
assert.strictEqual(item.style.left, '1px', 'position editing preserves original left');
input('prop-font-color', '#ff0000');
assert.strictEqual(item.style.color, 'rgb(255, 0, 0)', 'font color previews');
input('prop-bg-alpha', '50');
assert.strictEqual(item.style.backgroundColor, 'rgba(1, 2, 3, 0.5)', 'background alpha previews');
// 选中项变化时，排队的 IPC 仍必须作用于原元件。
const queued = [];
view.send = (_, cmd) => queued.push(cmd);
input('prop-text', 'Delayed');
const other = p.document.getElementById('other');
other.dispatchEvent(new p.MouseEvent('click', { bubbles: true, cancelable: true }));
assert.strictEqual(queued.length, 1);
receive(null, queued.shift());
assert.strictEqual(item.textContent, 'Delayed');
assert.strictEqual(other.textContent, 'Other');

// 失败不可因再次点击撤销而被忽略；必须重新选择后恢复。
input('prop-text', 'Failed');
const failed = queued.shift();
const failure = new h.Event('ipc-message'); failure.channel = 'pe-live-failed'; failure.args = [failed.liveRequest];
view.dispatchEvent(failure);
(async () => {
  el('btn-undo').click();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.match(el('status').textContent, /未能保存/);
  el('btn-undo').click();
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.match(el('status').textContent, /未能保存/, 'failure remains blocking');
  const before = el('patch-count').textContent;
  receive(null, failed);
  assert.strictEqual(el('patch-count').textContent, before, 'late failed patch is ignored');
  host.window.close(); page.window.close();
  console.log('Live preview checks passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
