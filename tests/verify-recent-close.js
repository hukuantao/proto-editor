/*
 * 最近打开与关闭前未保存提醒的离线验证：
 * 不启动 Electron，用 stub 加载真实 main.js，检查持久化、菜单项、IPC 与关闭分支。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed++;
}
function eq(actual, expected, message) {
  assert.strictEqual(actual, expected, message + '（实际：' + JSON.stringify(actual) + '）');
  passed++;
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

// 主进程仍会检查仓库根目录的兜底配置，对测试屏蔽该路径以隔离真实历史。
const rootRecent = path.join(__dirname, '..', 'recent-files.json');
const testFs = Object.assign({}, fs, {
  existsSync(file) { return file !== rootRecent && fs.existsSync(file); },
  writeFileSync(file, ...args) {
    if (file === rootRecent) throw new Error('测试不得写入真实的最近打开记录');
    return fs.writeFileSync(file, ...args);
  }
});

let homeIndex = 0;
function loadMain() {
  const home = path.join(__dirname, '..', '.verify', 'recent-home-' + (++homeIndex));
  fs.rmSync(home, { recursive: true, force: true });
  fs.mkdirSync(home, { recursive: true });
  const state = {
    handlers: {},
    listeners: {},
    dirtyHandler: null,
    template: null,
    choice: 1,
    boxCalls: 0,
    executed: '',
    window: null
  };

  const browserWindow = function () {
    state.window = this;
    this.loadFile = function () {};
    this.webContents = {
      send() {},
      on() {},
      executeJavaScript(code) { state.executed = code; return Promise.resolve(true); }
    };
    this.on = function (name, fn) { state.listeners[name] = fn; };
    this.close = function () { this.closed = true; };
  };
  browserWindow.getAllWindows = function () { return []; };

  const stub = {
    app: {
      getPath(name) {
        if (name === 'userData') return path.join(home, 'userData');
        if (name === 'documents') return path.join(home, 'documents');
        if (name === 'temp') return path.join(home, 'temp');
        return home;
      },
      whenReady() { return Promise.resolve(); },
      on() {},
      quit() {}
    },
    BrowserWindow: browserWindow,
    ipcMain: {
      handle(channel, fn) { state.handlers[channel] = fn; },
      on(channel, fn) { if (channel === 'set-dirty') state.dirtyHandler = fn; }
    },
    dialog: {
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
      showMessageBoxSync() { state.boxCalls++; return state.choice; }
    },
    Menu: {
      buildFromTemplate(template) { state.template = template; return { template }; },
      setApplicationMenu(menu) { state.template = menu && menu.template; }
    },
    shell: { openExternal() {} }
  };

  const originalLoad = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return stub;
    if (request === 'fs') return testFs;
    return originalLoad.apply(this, arguments);
  };
  const cacheKey = require.resolve('../main.js');
  delete require.cache[cacheKey];
  const main = require('../main.js');
  Module._load = originalLoad;
  return { main, state, home };
}

function findMenu(template, label) {
  function walk(items) {
    for (const entry of items || []) {
      if (entry.label === label) return entry;
      if (entry.submenu) {
        const found = walk(entry.submenu);
        if (found) return found;
      }
    }
    return null;
  }
  return walk(template);
}

(async function run() {
  const session = loadMain();
  await tick();
  const { main, state, home } = session;

  eq(main.loadRecentFiles().length, 0, 'fresh profile has no recent files');
  const recent = findMenu(state.template, '最近打开');
  ok(recent && recent.submenu && recent.submenu[0].enabled === false, 'empty recent menu shows a disabled hint');

  main.pushRecentFile(path.join(home, 'a.html'));
  main.pushRecentFile(path.join(home, 'b.html'));
  main.pushRecentFile(path.join(home, 'a.html'));
  const files = main.loadRecentFiles();
  eq(files[0], path.join(home, 'a.html'), 'reopened file moves to the top');
  eq(files.length, 2, 'duplicate paths are removed');
  ok(fs.existsSync(path.join(home, 'userData', 'recent-files.json')), 'recent files are persisted');

  main.buildAppMenu(main.loadShortcuts());
  const filled = findMenu(state.template, '最近打开');
  eq(filled.submenu.length, 2, 'menu lists both recent files');
  ok(filled.submenu[0].label.includes('a.html'), 'menu label shows the file name');

  const target = path.join(home, 'b.html');
  fs.writeFileSync(target, '<!doctype html><html><body>hi</body></html>', 'utf8');
  const opened = await state.handlers['open-recent-file'](null, target);
  eq(opened.ok, true, 'open-recent-file reads a valid record');
  eq(opened.path, target, 'opened path is returned');
  eq(main.loadRecentFiles()[0], target, 'opening a record refreshes its position');

  fs.unlinkSync(target);
  const missing = await state.handlers['open-recent-file'](null, target);
  eq(missing.ok, false, 'missing file reports an error');
  ok(!main.loadRecentFiles().includes(target), 'missing file is removed from history');

  // 关闭提醒：取消 / 不保存 / 保存 三条分支分别用独立 session 验证。
  const cancelSession = loadMain();
  await tick();
  ok(typeof cancelSession.state.listeners.close === 'function', 'close handler is registered');
  cancelSession.state.dirtyHandler({}, true);
  cancelSession.state.choice = 2;
  let prevented = false;
  cancelSession.main.confirmClose({ preventDefault() { prevented = true; } });
  eq(prevented, true, 'dirty close is prevented before prompting');
  eq(cancelSession.state.boxCalls, 1, 'cancel branch prompts once');
  eq(cancelSession.state.window.closed, undefined, 'cancel keeps the window open');

  const discardSession = loadMain();
  await tick();
  discardSession.state.dirtyHandler({}, true);
  discardSession.state.choice = 1;
  discardSession.main.confirmClose({});
  eq(discardSession.state.window.closed, true, 'discard branch closes the window');

  const saveSession = loadMain();
  await tick();
  saveSession.state.dirtyHandler({}, true);
  saveSession.state.choice = 0;
  saveSession.main.confirmClose({});
  await tick();
  await tick();
  eq(saveSession.state.executed.includes('__peSaveForClose'), true, 'save branch asks renderer to save');
  eq(saveSession.state.window.closed, true, 'save branch closes after renderer confirms');

  const cleanSession = loadMain();
  await tick();
  cleanSession.state.dirtyHandler({}, false);
  cleanSession.main.confirmClose({});
  eq(cleanSession.state.boxCalls, 0, 'clean close never prompts');
  eq(cleanSession.state.window.closed, undefined, 'clean close does not block');

  console.log('Recent files and close prompt checks passed (' + passed + ' assertions)');
})().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
