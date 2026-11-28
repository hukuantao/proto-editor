const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pe-restore-'));
const file = path.join(dir, 'original.html');
const handlers = {};
const electron = { app: { whenReady: () => new Promise(() => {}), on() {}, getPath: () => dir },
  BrowserWindow: class { static getAllWindows() { return []; } },
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }), showMessageBox: async () => ({ response: 1 }) } };
const load = Module._load;
Module._load = function (name) { return name === 'electron' ? electron : load.apply(this, arguments); };
require('../main'); Module._load = load;
(async function () {
  fs.writeFileSync(file, '<html><body>原文</body></html>');
  const opened = await handlers['open-file']();
  const saved = await handlers['save-file'](null, { path: file, revision: opened.revision, patches: [{type:'text', selector:'body', value:'修改'}] });
  assert(saved.ok);
  const modified = fs.readFileSync(file, 'utf8');
  assert(handlers['restore-original'], '提供移除编辑器修改的处理器');
  const stale = await handlers['restore-original'](null, { path: file, revision: opened.revision });
  assert(stale.externalModified && fs.readFileSync(file, 'utf8') === modified, '版本冲突不得覆盖');
  const write = fs.writeFileSync;
  fs.writeFileSync = function (target) { if (target === file + '.bak') throw new Error('备份失败'); return write.apply(this, arguments); };
  const noBackup = await handlers['restore-original'](null, { path: file, revision: saved.revision });
  fs.writeFileSync = write;
  assert(!noBackup.ok && fs.readFileSync(file, 'utf8') === modified, '备份失败时不得覆盖原文件');
  const restored = await handlers['restore-original'](null, { path: file, revision: saved.revision });
  assert(restored.ok && restored.revision, '还原成功并返回新版本');
  assert(!fs.readFileSync(file, 'utf8').includes('PROTO_EDITOR_PATCH_START'), '移除注入块');
  assert.strictEqual(fs.readFileSync(file + '.bak', 'utf8'), modified, '备份还原前文件');
  console.log('还原原文件与冲突保护检查通过');
})().catch(function (error) { console.error(error); process.exitCode = 1; });
