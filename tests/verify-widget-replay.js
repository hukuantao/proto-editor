const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const widgets = require('../src/component-extra');
const tabs = widgets.find(w => w.name === '标签页').html;
const table = widgets.find(w => w.name === '表格').html;
(async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><main id="app"></main></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  w.__PE_PATCHES__ = [
    { id: 'a', type: 'insert', parentSelector: '#app', index: 0, html: tabs },
    { id: 'b', type: 'insert', parentSelector: '#app', index: 1, html: table }
  ];
  w.__PE_NO_OBSERVER__ = true;
  let receive;
  w.require = () => ({ ipcRenderer: { sendToHost() {}, on: (_, cb) => { receive = cb; } } });
  w.eval(fs.readFileSync('src/inject.js', 'utf8'));
  w.eval(fs.readFileSync('src/runtime.js', 'utf8'));
  w.eval(fs.readFileSync('src/widget-runtime.js', 'utf8'));
  d.dispatchEvent(new w.Event('DOMContentLoaded'));
  const root = () => d.querySelector('[data-pe-widget="tabs"]');
  const clickTab = () => root().querySelector('[data-pe-tab="2"]').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  clickTab();
  assert(root().querySelector('[data-pe-panel="2"]').hidden, 'editor mode intercepts original interactions');
  receive(null, { cmd: 'interact', on: true });
  clickTab();
  assert(!root().querySelector('[data-pe-panel="2"]').hidden, 'interaction mode operates the component');
  w.__PE_REPLAY__();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert(!root().querySelector('[data-pe-panel="2"]').hidden, 'replay preserves the current widget state');
  clickTab();
  assert(!root().querySelector('[data-pe-panel="2"]').hidden, 'delegated events also work after replay');
  assert.strictEqual([...d.querySelectorAll('[data-pe-widget="table"] [data-pe-row]')].filter(row => !row.hidden).length, 2, 'new table initializes after replay');
  w.close();
  console.log('Widget replay and mode checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
