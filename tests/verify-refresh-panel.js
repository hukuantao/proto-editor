const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(resolve => setTimeout(resolve, 20));

async function scenario(choice, reloadResult, saveResult, change, saveFirst, duringPreview) {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window, doc = w.document, calls = [];
  const original = { ok: true, path: 'F:/test/index.html', clean: '<body>原始</body>', patches: [{ id: 'old', type: 'text' }], revision: 'v1' };
  w.pe = {
    getRuntime: async () => ({}), openFile: async () => original,
    writePreview: async p => { calls.push(['preview', p.content, p.name, p.staged]); if (duringPreview && p.content.includes('外部')) patch(); return { ok: true, file: 'F:/test/' + p.name }; },
    reloadFile: async p => { calls.push(['reload', p]); return reloadResult || { ok: true, path: p, clean: '<body>外部</body>', patches: [{ id: 'external' }], revision: 'v2' }; },
    confirmRefresh: async () => { calls.push(['prompt']); return choice; },
    saveFile: async p => { calls.push(['save', p]); if (saveResult === 'inject') patch(); return saveResult === 'inject' ? { ok: true, revision: 'v3' } : (saveResult || { ok: true, count: 2, revision: 'v3' }); },
    saveFileAs: async () => null, cleanupPreview: () => {}
  };
  w.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  doc.getElementById('btn-open').click();
  await wait();
  const view = doc.getElementById('preview');
  view.executeJavaScript = () => Promise.resolve();
  function guestEvent(channel, payload) { const evt = new w.Event('ipc-message'); evt.channel = channel; evt.args = [payload, new URL(view.src).searchParams.get('peSession')]; view.dispatchEvent(evt); }
  function patch() { guestEvent('pe-patch', { id: 'new' + Math.random(), type: 'text' }); }
  guestEvent('pe-log', 'inject-ready');
  if (change) patch();
  if (saveFirst) { doc.getElementById('btn-save').click(); await wait(); }
  doc.getElementById('btn-refresh').click();
  await wait(); await wait();
  const result = { calls, status: doc.getElementById('status').textContent, count: doc.getElementById('patch-count').textContent };
  dom.window.close();
  return result;
}
(async () => {
  let r = await scenario('cancel', null, null, false);
  assert(!r.calls.some(c => c[0] === 'prompt'), 'saved patches do not count as dirty');
  assert(r.calls.some(c => c[0] === 'reload'));
  r = await scenario('cancel', null, null, true, true);
  assert(r.calls.some(c => c[0] === 'save') && !r.calls.some(c => c[0] === 'prompt'), 'successful save resets dirty baseline');
  r = await scenario('cancel', null, null, true);
  assert(r.calls.some(c => c[0] === 'prompt') && !r.calls.some(c => c[0] === 'reload'), 'cancel preserves edits');
  r = await scenario('discard', null, null, true);
  assert(r.calls.some(c => c[0] === 'reload') && r.calls.some(c => c[0] === 'preview' && c[1].includes('外部')));
  assert.match(r.count, /1 处修改/, 'discard loads patches from disk');
  r = await scenario('save', null, { ok: false, externalModified: true, error: '外部已修改' }, true);
  assert(r.calls.some(c => c[0] === 'save') && !r.calls.some(c => c[0] === 'reload'), 'conflict preserves unsaved edits');
  r = await scenario('discard', { ok: false, error: '读取失败' }, null, true);
  assert.match(r.status, /读取失败/);
  assert.match(r.count, /2 处修改/, 'read failure preserves edits');
  r = await scenario('save', null, 'inject', true);
  assert(!r.calls.some(c => c[0] === 'reload'), 'new edits during saving abort refresh');
  assert.match(r.count, /3 处修改/);
  r = await scenario('discard', null, null, true, false, true);
  assert.match(r.count, /3 处修改/, 'new edits during preview staging remain intact');
  const previews = r.calls.filter(c => c[0] === 'preview');
  assert(previews[0][2] !== previews[1][2] && previews.every(c => c[3]), 'refresh stages to a separate preview file');
  console.log('Refresh panel checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
