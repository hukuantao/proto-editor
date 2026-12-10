'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-new-prototype-'));
const handlers = {};
const skeleton = '<!DOCTYPE html>\n<html><head><meta charset="UTF-8"></head><body></body></html>\n';
let window, template, destination, dialogCalls = 0;
const electron = {
  app: { getPath: name => path.join(home, name), whenReady: () => Promise.resolve(), on() {} },
  BrowserWindow: class {
    constructor() { window = this; this.webContents = { mainFrame: {}, send() {} }; }
    loadFile() {} on() {}
  },
  ipcMain: { handle: (name, callback) => { handlers[name] = callback; }, on() {} },
  dialog: { showSaveDialog: async (parent, options) => {
    dialogCalls++;
    assert.strictEqual(parent, window);
    assert.strictEqual(options.title, '新建原型');
    assert.strictEqual(options.defaultPath, '未命名原型.html');
    assert.deepStrictEqual(options.filters.map(filter => filter.extensions), [['html']]);
    return destination;
  } },
  Menu: { buildFromTemplate: value => value, setApplicationMenu: value => { template = value; } }
};
const originalLoad = Module._load;
let main;
try {
  Module._load = function (name) { return name === 'electron' ? electron : originalLoad.apply(this, arguments); };
  main = require('../main');
} finally {
  Module._load = originalLoad;
}

async function run() {
  await new Promise(resolve => setImmediate(resolve));
  const create = handlers['create-prototype'];
  assert.strictEqual(typeof create, 'function', '编辑器注册 create-prototype IPC');
  const sender = window.webContents;
  const host = { sender, senderFrame: sender.mainFrame };
  const target = path.join(home, 'blank.html');
  destination = { canceled: false, filePath: target };
  assert.deepStrictEqual(await create({ sender, senderFrame: {} }), { ok: false, error: '拒绝访问' }, '子框架不能新建原型');
  assert.strictEqual(dialogCalls, 0, '拒绝请求时不打开保存对话框');
  assert(!fs.existsSync(target));

  destination = { canceled: true, filePath: target };
  const beforeCancel = fs.readdirSync(home);
  assert.deepStrictEqual(await create(host), { ok: false, code: 'cancelled' });
  assert.deepStrictEqual(fs.readdirSync(home), beforeCancel, '取消保存不落盘');

  destination = { canceled: false, filePath: target };
  fs.writeFileSync(target, '原文件内容');
  assert.deepStrictEqual(await create(host), {
    ok: false, code: 'exists', error: '目标文件已存在，请换一个位置或文件名。'
  });
  assert.strictEqual(fs.readFileSync(target, 'utf8'), '原文件内容');
  assert.strictEqual((await handlers['register-preview-session'](host, { path: target, sequence: 1 })).ok, false,
    '已存在的目标不会借新建取得预览授权');

  const existingHtm = path.join(home, 'existing.htm');
  destination = { canceled: false, filePath: existingHtm };
  fs.writeFileSync(existingHtm, '原 HTM 文件内容');
  assert.deepStrictEqual(await create(host), {
    ok: false, code: 'exists', error: '目标文件已存在，请换一个位置或文件名。'
  }, '对话框选中的 HTM 文件也必须接受覆盖检查');
  assert.strictEqual(fs.readFileSync(existingHtm, 'utf8'), '原 HTM 文件内容');
  assert(!fs.existsSync(path.join(home, 'existing.html')), '同名冲突时不能改扩展名另建文件');

  const fresh = path.join(home, 'created.htm');
  destination = { canceled: false, filePath: fresh };
  const result = await create(host, { content: '<body>应忽略渲染层提供的内容</body>' });
  assert.deepStrictEqual(result, {
    ok: true, path: fresh, content: skeleton, clean: skeleton, patches: [],
    revision: crypto.createHash('sha256').update(skeleton, 'utf8').digest('hex')
  });
  assert.strictEqual(fs.readFileSync(fresh, 'utf8'), skeleton, '骨架字节精确匹配');
  assert.strictEqual(main.loadRecentFiles()[0], fresh);
  const recentMenu = template[0].submenu.find(item => item.label === '最近打开');
  assert(recentMenu.submenu.some(item => item.label.includes(fresh)), '最近打开菜单立即更新');
  const stage = await handlers['write-preview'](host, {
    dir: home, name: '.pe-preview-blank.html', source: fresh, staged: true, content: result.clean
  });
  assert(stage.ok, '新原型直接使用既有预览暂存');
  assert((await handlers['register-preview-session'](host, { path: stage.file, sequence: 2 })).ok);

  const fileName = 'fallback.html';
  const usedFallback = path.join(home, 'userData', 'exports', fileName);
  const freeFallback = path.join(home, 'documents', 'proto-editor-exports', fileName);
  fs.mkdirSync(path.dirname(usedFallback), { recursive: true });
  fs.writeFileSync(usedFallback, '备用位置原文件');
  destination = { canceled: false, filePath: path.join(home, 'unavailable', fileName) };
  const originalMkdir = fs.mkdirSync;
  const appExports = path.resolve(__dirname, '..', 'exports');
  // 模拟安装目录不可写，其他候选使用真实文件系统验证排他写入。
  fs.mkdirSync = function (dir) {
    if (dir === appExports) throw Object.assign(new Error('目录不可写'), { code: 'EACCES' });
    return originalMkdir.apply(this, arguments);
  };
  try {
    const fallback = await create(host);
    assert(fallback.ok, fallback.error);
    assert.strictEqual(fallback.path, freeFallback);
    assert(fallback.warning.includes(freeFallback), '提示包含真实备用路径');
    assert.strictEqual(fs.readFileSync(usedFallback, 'utf8'), '备用位置原文件');
    assert.strictEqual(fs.readFileSync(fallback.path, 'utf8'), skeleton);
    assert.strictEqual(main.loadRecentFiles()[0], fallback.path);
    assert((await handlers['register-preview-session'](host, { path: fallback.path, sequence: 3 })).ok);
    assert.strictEqual((await handlers['register-preview-session'](host, { path: destination.filePath, sequence: 4 })).ok, false);
  } finally {
    fs.mkdirSync = originalMkdir;
  }

  const failedTarget = path.join(home, 'io-error.html');
  destination = { canceled: false, filePath: failedTarget };
  const originalWriteFile = fs.writeFileSync;
  const writeAttempts = [];
  fs.writeFileSync = function (file, content, options) {
    if (!options || options.flag !== 'a') writeAttempts.push(file);
    if (file === failedTarget) throw Object.assign(new Error('文件写入 I/O 错误'), { code: 'EIO' });
    return originalWriteFile.apply(this, arguments);
  };
  try {
    assert.deepStrictEqual(await create(host), { ok: false, error: '新建原型失败：文件写入 I/O 错误' });
    assert.deepStrictEqual(writeAttempts, [failedTarget], '普通 I/O 错误不会触发备用目录');
  } finally {
    fs.writeFileSync = originalWriteFile;
  }
  console.log('新建原型主进程检查通过');
}

run().finally(() => fs.rmSync(home, { recursive: true, force: true })).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
