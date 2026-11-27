const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');
const widgets = require('../src/component-extra');
const dir = path.join(__dirname, '..', '.tmp', 'widget-save-check');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'case.html');
fs.writeFileSync(file, '<!doctype html><html><head></head><body><main id="app"></main></body></html>');
const handlers = {};
const electron = {
  app: { whenReady: () => new Promise(() => {}), on() {}, getPath: () => dir },
  BrowserWindow: class { static getAllWindows() { return []; } },
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) }
};
const load = Module._load;
Module._load = function (name) { if (name === 'electron') return electron; return load.apply(this, arguments); };
require('../main'); Module._load = load;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const source = await handlers['open-file']();
  const html = name => widgets.find(w => w.name === name).html;
  const patches = [
    { id: 'tabs', type: 'insert', parentSelector: '#app', index: 0, html: html('标签页') },
    { id: 'table', type: 'insert', parentSelector: '#app', index: 1, html: html('表格') }
  ];
  const saved = await handlers['save-file'](null, { path: file, revision: source.revision, clean: source.clean, patches });
  assert(saved.ok, 'prototype saves');
  const dom = new JSDOM(fs.readFileSync(file, 'utf8'), { runScripts: 'dangerously', pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  await wait(20);
  const root = name => d.querySelector('[data-pe-widget="' + name + '"]');
  const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  assert(root('tabs') && root('table'), 'saved patches replay component templates');
  click(root('tabs').querySelector('[data-pe-tab="2"]'));
  click(root('table').querySelector('[data-pe-action="page-next"]'));
  assert.strictEqual(root('tabs').querySelector('[data-pe-panel="2"]').hidden, false);
  assert.strictEqual(root('table').querySelector('[data-pe-page-label]').textContent, '2 / 3');
  await wait(250);
  assert.strictEqual(root('tabs').querySelector('[data-pe-panel="2"]').hidden, false, 'automatic replay preserves the selected tab');
  assert.strictEqual(root('table').querySelector('[data-pe-page-label]').textContent, '2 / 3', 'automatic replay preserves current pagination');
  d.body.appendChild(d.createElement('aside'));
  await wait(250);
  assert.strictEqual(root('tabs').querySelector('[data-pe-panel="2"]').hidden, false, 'unrelated DOM changes preserve widget state');
  assert.strictEqual(root('table').querySelector('[data-pe-page-label]').textContent, '2 / 3');
  d.getElementById('app').innerHTML = '<p>重新渲染</p>';
  await wait(250);
  assert.strictEqual(d.querySelectorAll('[data-pe-widget="tabs"]').length, 1, 'redraw restores one tabs widget');
  assert.strictEqual(d.querySelectorAll('[data-pe-widget="table"]').length, 1, 'redraw restores one table widget');
  click(root('tabs').querySelector('[data-pe-tab="2"]'));
  assert.strictEqual(root('tabs').querySelector('[data-pe-panel="2"]').hidden, false, 'restored widget remains interactive');
  dom.window.close();
  console.log('Widget save and dynamic DOM checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
