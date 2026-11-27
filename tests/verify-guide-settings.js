const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(resolve => setTimeout(resolve, 15));
(async () => {
  const html = fs.readFileSync('src/index.html', 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://editor.local/' });
  const w = dom.window, d = w.document, sent = [];
  let path = 'F:/one.html';
  w.pe = { getRuntime: async () => ({}), openFile: async () => ({ path, clean: '<body></body>', patches: [], revision: '1' }), writePreview: async () => ({ ok: true, file: 'F:/preview.html' }), cleanupPreview: () => {} };
  w.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  const view = d.getElementById('preview');
  view.executeJavaScript = () => Promise.resolve();
  view.send = (_, cmd) => sent.push(cmd);
  function event(channel, value, token) { const e = new w.Event('ipc-message'); e.channel = channel; e.args = [value, token]; view.dispatchEvent(e); }
  async function open() { d.getElementById('btn-open').click(); await wait(); const token = new URL(view.src).searchParams.get('peSession'); event('pe-log', 'inject-ready', token); return token; }
  let token = await open();
  d.getElementById('btn-guide-vertical').click();
  assert(sent.some(cmd => cmd.cmd === 'guide-add' && cmd.axis === 'x'));
  event('pe-guides', [{ axis: 'x', position: 120 }, { axis: 'y', position: 250 }], token);
  assert(w.localStorage.getItem('proto-editor-guides-v1:f:/one.html').includes('120'));
  d.getElementById('snap-enabled').checked = false;
  d.getElementById('snap-enabled').dispatchEvent(new w.Event('change'));
  assert(sent.some(cmd => cmd.cmd === 'snap' && cmd.on === false));
  sent.length = 0;
  path = 'F:/two.html'; token = await open();
  assert(sent.some(cmd => cmd.cmd === 'guides-set' && cmd.lines.length === 0), 'another document gets its own guides');
  assert.strictEqual(d.getElementById('snap-enabled').checked, true);
  sent.length = 0;
  path = 'F:/one.html'; token = await open();
  assert(sent.some(cmd => cmd.cmd === 'guides-set' && cmd.lines.length === 2), 'original guides are restored after reopening');
  assert.strictEqual(d.getElementById('snap-enabled').checked, false);
  dom.window.close();
  console.log('Guide settings checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
