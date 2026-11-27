const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const dir = path.join(__dirname, '..', '.tmp', 'refresh-check');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'case.html');
fs.writeFileSync(file, '<html><body>原始</body></html>');
const handlers = {};
let choice = 2, target = file;
const electron = {
  app: { whenReady: () => new Promise(() => {}), on() {}, getPath: () => dir },
  BrowserWindow: class { static getAllWindows() { return []; } },
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }), showSaveDialog: async () => ({ canceled: false, filePath: target }), showMessageBox: async () => ({ response: choice }) }
};
const load = Module._load;
Module._load = function (name) { if (name === 'electron') return electron; return load.apply(this, arguments); };
require('../main');
Module._load = load;
(async () => {
  const opened = await handlers['open-file']();
  assert(opened.revision, 'open records the content revision');
  fs.writeFileSync(file, '<html><body>外部变更</body></html>');
  const failed = await handlers['save-file'](null, { path: file, clean: opened.clean, patches: [], revision: opened.revision });
  assert.strictEqual(failed.externalModified, true, 'external change blocks saving');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '<html><body>外部变更</body></html>');
  const reloaded = await handlers['reload-file'](null, file);
  assert(reloaded.clean.includes('外部变更'), 'refresh rereads disk');
  assert.notStrictEqual(reloaded.revision, opened.revision);
  const sameTarget = await handlers['save-file-as'](null, { path: file, clean: opened.clean, patches: [], revision: opened.revision });
  assert.strictEqual(sameTarget.ok, false, 'save as cannot overwrite the original');
  target = path.join(dir, 'copy.html');
  const copy = await handlers['save-file-as'](null, { path: file, clean: opened.clean, patches: [], revision: opened.revision });
  assert(copy.ok && fs.readFileSync(target, 'utf8').includes('原始'), 'copy preserves editor version');
  assert(fs.readFileSync(file, 'utf8').includes('外部变更'), 'external version remains intact');
  const originalRead = fs.readFileSync;
  fs.readFileSync = function (p, ...args) { if (p === file) { const e = new Error('denied'); e.code = 'EACCES'; throw e; } return originalRead.call(this, p, ...args); };
  const unreadable = await handlers['save-file'](null, { path: file, clean: opened.clean, patches: [], revision: opened.revision });
  fs.readFileSync = originalRead;
  assert(unreadable.externalModified, 'unreadable disk blocks overwrite');
  const staged1 = await handlers['write-preview'](null, { dir, name: 'first.html', content: 'first', source: file, staged: true });
  const staged2 = await handlers['write-preview'](null, { dir, name: 'second.html', content: 'second', source: file, staged: true });
  assert(fs.existsSync(staged1.file) && fs.existsSync(staged2.file), 'staging retains existing preview');
  await handlers['cleanup-preview']();
  assert(!fs.existsSync(staged1.file) && !fs.existsSync(staged2.file), 'staged previews are cleaned up');
  choice = 0;
  assert.strictEqual(await handlers['confirm-refresh'](), 'save');
  choice = 1;
  assert.strictEqual(await handlers['confirm-refresh'](), 'discard');
  choice = 2;
  assert.strictEqual(await handlers['confirm-refresh'](), 'cancel');
  console.log('Refresh main checks passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
