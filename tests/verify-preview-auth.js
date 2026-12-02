const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const dir = path.join(__dirname, '..', '.tmp', 'preview-auth');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'source.html');
fs.writeFileSync(file, '<html><body>原型</body></html>');
const handlers = {};
let created;
class FakeWindow {
  constructor() { created = this; this.webContents = { mainFrame: { url: 'file:///editor/index.html' }, send() {} }; }
  loadFile() {} on() {} static getAllWindows() { return []; }
}
const electron = {
  app: { whenReady: () => Promise.resolve(), on() {}, getPath: () => dir },
  BrowserWindow: FakeWindow,
  ipcMain: { handle: (name, cb) => { handlers[name] = cb; }, on() {} },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) },
  Menu: { buildFromTemplate: value => value, setApplicationMenu() {} }
};
const originalLoad = Module._load;
Module._load = function (name) { return name === 'electron' ? electron : originalLoad.apply(this, arguments); };
require('../main');
Module._load = originalLoad;
(async () => {
  await new Promise(resolve => setTimeout(resolve, 20));
  await handlers['open-file']();
  const host = { sender: created.webContents, senderFrame: created.webContents.mainFrame };
  assert.strictEqual((await handlers['register-preview-session']({ sender: {}, senderFrame: {} }, { path: file, sequence: 1 })).ok, false, 'guest cannot register sessions');
  assert.strictEqual((await handlers['register-preview-session']({ sender: created.webContents, senderFrame: {} }, { path: file, sequence: 1 })).ok, false, 'subframe cannot register sessions');
  assert.strictEqual((await handlers['register-preview-session'](host, { path: path.join(dir, 'unknown.html'), sequence: 1 })).ok, false, 'unknown files cannot be authorized');
  const registered = await handlers['register-preview-session'](host, { path: file, sequence: 1 });
  assert(registered.ok && /^[a-f0-9]{64}$/.test(registered.session), 'main issues high entropy opaque nonce');
  assert(!registered.session.includes(path.basename(file)), 'nonce does not expose local path');
  const guestFrame = { url: registered.url };
  const guest = { hostWebContents: created.webContents, mainFrame: guestFrame };
  assert.strictEqual((await handlers['verify-preview-session']({ sender: guest, senderFrame: guestFrame }, registered.session)).ok, true);
  assert.strictEqual((await handlers['verify-preview-session']({ sender: { hostWebContents: {} }, senderFrame: { url: registered.url } }, registered.session)).ok, false, 'unrelated webview is rejected');
  assert.strictEqual((await handlers['verify-preview-session']({ sender: guest, senderFrame: { url: 'https://other.test/?pe=1&peSession=' + registered.session } }, registered.session)).ok, false, 'copied nonce cannot authorize another URL');
  assert.strictEqual((await handlers['verify-preview-session']({ sender: guest, senderFrame: guestFrame }, 'forged')).ok, false, 'forged nonce is rejected');
  const later = await handlers['register-preview-session'](host, { path: file, sequence: 2 });
  assert(later.ok && later.session !== registered.session);
  assert.strictEqual((await handlers['verify-preview-session']({ sender: guest, senderFrame: guestFrame }, registered.session)).ok, false, 'old nonce is retired');
  const staged = await handlers['write-preview'](host, { dir, name: 'staged.html', content: '<body>preview</body>', source: file, staged: true });
  assert((await handlers['register-preview-session'](host, { path: staged.file, sequence: 3 })).ok, 'main-created staged preview is allowed');
  await handlers['cleanup-preview']();
  console.log('Preview authorization checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
