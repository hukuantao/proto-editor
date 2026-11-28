const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(resolve => setTimeout(resolve, 20));
(async () => {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window, doc = w.document;
  w.pe = {
    getRuntime: async () => ({}),
    openFile: async () => ({ ok: true, path: 'F:/test/a.html', clean: '<body>A</body>', patches: [], revision: 'v1' }),
    reloadFile: async () => ({ ok: true, clean: '<body>B</body>', patches: [], revision: 'v2' }),
    writePreview: async () => ({ ok: true, file: 'F:/test/preview.html' }), cleanupPreview() {}
  };
  w.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  doc.getElementById('btn-open').click();
  await wait();
  const view = doc.getElementById('preview');
  view.executeJavaScript = () => Promise.resolve();
  function session() { return new URL(view.src).searchParams.get('peSession'); }
  function event(channel, value, token) { const e = new w.Event('ipc-message'); e.channel = channel; e.args = [value, token]; view.dispatchEvent(e); }
  const old = session();
  assert(old, 'navigation receives a session identifier');
  event('pe-log', 'inject-ready', old);
  event('pe-patch', { id: 'old', type: 'text' }, old);
  assert.match(doc.getElementById('patch-count').textContent, /1 处修改/);
  w.pe.confirmRefresh = async () => 'discard';
  doc.getElementById('btn-refresh').click();
  await wait(); await wait();
  const next = session();
  assert(next && next !== old, 'refresh creates a new session');
  event('pe-log', 'inject-ready', old);
  event('pe-patch', { id: 'stale1', type: 'delete' }, old);
  assert.match(doc.getElementById('patch-count').textContent, /0 处修改/, 'old ready and patch are ignored');
  event('pe-patch', { id: 'early', type: 'style' }, next);
  assert.match(doc.getElementById('patch-count').textContent, /0 处修改/, 'new patch waits until new guest is ready');
  event('pe-log', 'inject-ready', next);
  event('pe-patch', { id: 'new', type: 'style' }, next);
  event('pe-select', { selector: '#new', css: {}, font: {} }, next);
  event('pe-select', null, old);
  assert.strictEqual(doc.getElementById('selection-props').hidden, false, 'old selection events cannot clear the new selection');
  event('pe-patch', { id: 'stale2', type: 'insert' }, old);
  assert.match(doc.getElementById('patch-count').textContent, /1 处修改/, 'only the new session is accepted');
  dom.window.close();
  const page = new JSDOM('<!doctype html><body><div id="item">Hello</div></body>', { url: 'file:///F:/test/preview.html?peSession=' + next, runScripts: 'outside-only' });
  const messages = [];
  let command;
  page.window.require = () => ({ ipcRenderer: { on: (_, cb) => { command = cb; }, sendToHost: (...args) => messages.push(args) } });
  page.window.eval(fs.readFileSync('src/inject.js', 'utf8'));
  page.window.document.dispatchEvent(new page.window.Event('DOMContentLoaded'));
  page.window.document.getElementById('item').dispatchEvent(new page.window.MouseEvent('click', { bubbles: true }));
  command(null, { cmd: 'applyText', value: 'Edited' });
  assert(messages.some(m => m[0] === 'pe-log' && m[2] === next), 'guest readiness carries navigation session');
  assert(messages.some(m => m[0] === 'pe-select' && m[2] === next), 'guest selection carries navigation session');
  assert(messages.some(m => m[0] === 'pe-patch' && m[2] === next), 'guest patch carries navigation session');
  page.window.close();
  console.log('Document session isolation checks passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
