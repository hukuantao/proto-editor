const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setTimeout(resolve, 15));
(async () => {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, doc = w.document, commands = [];
  w.pe = { getRuntime: async () => ({}), openFile: async () => ({ ok: true, path: 'F:/test/a.html', clean: '<body></body>', patches: [], revision: 'v1' }), writePreview: async p => ({ ok: true, file: 'F:/test/' + p.name }), cleanupPreview: async () => {} };
  w.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  const view = doc.getElementById('preview');
  view.send = (_, cmd) => commands.push(cmd);
  view.executeJavaScript = async () => {};
  doc.getElementById('btn-open').click(); await tick();
  const session = new URL(view.src).searchParams.get('peSession');
  function message(channel, payload) { const event = new w.Event('ipc-message'); event.channel = channel; event.args = [payload, session]; view.dispatchEvent(event); }
  message('pe-log', 'inject-ready');
  assert(commands.some(c => c.cmd === 'layout-distance' && c.on === true), 'distance settings sync when document opens');
  message('pe-select', { selector: '#a', selectionCount: 3, css: {}, font: {} });
  doc.querySelector('[data-pe-layout="distribute-horizontal"]').click(); await tick();
  assert(commands.some(c => c.cmd === 'layout' && c.operation === 'distribute-horizontal'), 'panel sends distribution command');
  doc.querySelector('[data-pe-layout="same-width"]').click(); await tick();
  assert(commands.some(c => c.cmd === 'layout' && c.operation === 'same-width'), 'panel sends size command');
  const grid = doc.getElementById('layout-show-grid'); grid.checked = true; grid.dispatchEvent(new w.Event('change'));
  assert(commands.some(c => c.cmd === 'layout-grid' && c.on === true), 'grid toggle reaches guest');
  dom.window.close();
  console.log('Layout panel checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
