const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const delay = () => new Promise(resolve => setTimeout(resolve, 25));
(async () => {
  const host = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { url: 'https://editor.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = host.window, doc = w.document;
  w.pe = {
    getRuntime: async () => ({}), openFile: async () => ({ ok: true, path: 'C:/demo.html', clean: '<body></body>', patches: [], revision: 'one' }),
    writePreview: async () => ({ ok: true, file: 'C:/preview.html' }), cleanupPreview: () => {}
  };
  ['component-library', 'layers-panel'].forEach(name => w.eval(fs.readFileSync('src/' + name + '.js', 'utf8')));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  const view = doc.getElementById('preview');
  view.executeJavaScript = async () => {};
  doc.getElementById('btn-open').click(); await delay(); await delay();
  const session = new URL(view.src).searchParams.get('peSession');
  assert(session, 'preview session is established');
  const guest = new JSDOM('<!doctype html><body><div id="panel"><button id="one">按钮</button><button id="two">按钮二</button></div></body>', { url: 'https://preview.test/?peSession=' + session, runScripts: 'outside-only', pretendToBeVisual: true });
  let command;
  guest.window.require = () => ({ ipcRenderer: {
    on: (_, fn) => { command = fn; },
    sendToHost: (channel, data, token) => { const e = new w.Event('ipc-message'); e.channel = channel; e.args = [data, token]; view.dispatchEvent(e); }
  } });
  view.send = (_, payload) => command(null, payload);
  guest.window.eval(fs.readFileSync('src/inject.js', 'utf8'));
  guest.window.document.dispatchEvent(new guest.window.Event('DOMContentLoaded'));
  await delay();
  assert(doc.querySelectorAll('.layer-row').length >= 2, 'tree appears after preview ready');
  const row = [...doc.querySelectorAll('.layer-row')].find(el => el.querySelector('.layer-name').title === '#one');
  assert(row, 'page button appears in tree');
  row.querySelector('.layer-name').click(); await delay();
  assert.strictEqual(doc.getElementById('sel-tag').textContent, '#one', 'tree click selects in canvas');
  row.querySelector('[aria-label="锁定图层"]').click(); await delay();
  assert(doc.getElementById('selection-props').hidden, 'locking current layer clears selection');
  const stored = JSON.parse(w.localStorage.getItem('proto-editor-layers-v1:c:/demo.html'));
  assert(stored['#one'].locked, 'layer state saved for current file');
  [...doc.querySelectorAll('.layer-row')].find(el => el.querySelector('.layer-name').title === '#one').querySelector('[aria-label="解锁图层"]').click();
  const one = guest.window.document.getElementById('one'), two = guest.window.document.getElementById('two');
  one.dispatchEvent(new guest.window.MouseEvent('click', { bubbles: true, cancelable: true }));
  two.dispatchEvent(new guest.window.MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
  doc.getElementById('layers-group-create').click(); await delay(); await delay();
  assert.strictEqual(doc.querySelectorAll('.layer-group-row').length, 1, 'selected layers can be grouped');
  const savedGroups = JSON.parse(w.localStorage.getItem('proto-editor-layers-v1:c:/demo.html:groups'));
  assert.deepStrictEqual(savedGroups[0].members, ['#one', '#two']);
  view.send('pe-command', { cmd: 'deselect' });
  doc.querySelector('.layer-group-name').click(); await delay();
  assert.match(doc.getElementById('sel-tag').textContent, /#two/, 'selecting group restores primary selection');
  assert(doc.getElementById('sel-tag').textContent.includes('2') || guest.window.document.querySelectorAll('.pe-multi-selected').length === 2, 'group restores multi-selection');
  one.getBoundingClientRect = () => ({ left: 20, top: 20, right: 60, bottom: 40, width: 40, height: 20 });
  two.getBoundingClientRect = () => ({ left: 80, top: 20, right: 120, bottom: 40, width: 40, height: 20 });
  view.send('pe-command', { cmd: 'snap', on: false });
  one.dispatchEvent(new guest.window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 30, clientY: 30, button: 0 }));
  guest.window.document.dispatchEvent(new guest.window.MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: 50, clientY: 45, button: 0 }));
  guest.window.document.dispatchEvent(new guest.window.MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: 50, clientY: 45, button: 0 }));
  assert.match(one.style.getPropertyValue('translate'), /20px\s+15px/, 'group drag moves first member');
  assert.match(two.style.getPropertyValue('translate'), /20px\s+15px/, 'group drag moves second member');
  guest.window.close(); host.window.close();
  console.log('Layers end-to-end checks passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
