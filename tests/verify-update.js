/* 版本信息与自动更新：版本比较、GitHub 检查、安装包下载与主进程接线。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const update = require('../update-service');

(async () => {
  // 1. 版本号解析与比较
  assert.strictEqual(update.normalizeVersion('v0.2.0'), '0.2.0');
  assert.strictEqual(update.normalizeVersion(' 0.2.0 '), '0.2.0');
  assert.deepStrictEqual(update.parseVersion('v1.2.3'), [1, 2, 3]);
  assert.strictEqual(update.parseVersion('abc'), null);
  assert.strictEqual(update.compareVersions('0.2.0', '0.1.0'), 1);
  assert.strictEqual(update.compareVersions('0.1.0', '0.2.0'), -1);
  assert.strictEqual(update.compareVersions('v0.2.0', '0.2.0'), 0);
  assert.strictEqual(update.isNewer('v0.2.0', '0.1.0'), true);
  assert.strictEqual(update.isNewer('0.2.0', '0.2.0'), false);
  assert.strictEqual(update.isNewer('0.1.0', '0.2.0'), false);
  assert.strictEqual(update.isNewer('bad', '0.2.0'), false);

  // 2. 服务创建：检查更新、下载、自动检查
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-update-'));
  const handlers = {};
  const ipcMain = { handle: (name, fn) => { handlers[name] = fn; } };
  let currentVersion = '0.1.0';
  let releasePayload = null;
  let fetchImpl = null;
  const calls = [];
  const sent = [];
  const opened = [];
  const fakeNet = {
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (fetchImpl) return fetchImpl(url, init);
      return { ok: true, status: 200, json: async () => releasePayload };
    }
  };
  const service = update.create(ipcMain, {
    app: { getVersion: () => currentVersion, getPath: () => dir },
    net: fakeNet,
    shell: { openPath: async (target) => { opened.push(target); return ''; } },
    log: () => {},
    getWindow: () => ({ webContents: { send: (channel, payload) => sent.push({ channel, payload }) } })
  });

  releasePayload = {
    tag_name: 'v0.2.0',
    html_url: 'https://github.com/hukuantao/proto-editor/releases/tag/v0.2.0',
    body: '更新说明',
    published_at: '2026-12-18T07:00:00Z',
    assets: [
      { name: 'notes.txt', browser_download_url: 'https://github.com/hukuantao/proto-editor/releases/download/v0.2.0/notes.txt', size: 10 },
      { name: 'ProtoEditor-Setup-0.2.0-x64.exe', browser_download_url: 'https://github.com/hukuantao/proto-editor/releases/download/v0.2.0/ProtoEditor-Setup-0.2.0-x64.exe', size: 6 }
    ]
  };

  const info = await handlers['get-app-info']();
  assert.strictEqual(info.version, '0.1.0');
  assert.strictEqual(info.repo, 'hukuantao/proto-editor');

  const result = await handlers['check-update'](null, { force: true });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.current, '0.1.0');
  assert.strictEqual(result.latest, '0.2.0');
  assert.strictEqual(result.hasUpdate, true);
  assert.strictEqual(result.canInstall, true);
  assert.strictEqual(result.asset.name, 'ProtoEditor-Setup-0.2.0-x64.exe');
  assert.strictEqual(result.notes, '更新说明');
  assert.strictEqual(calls[0].url, 'https://api.github.com/repos/hukuantao/proto-editor/releases/latest');
  assert.strictEqual(calls[0].init.headers.Accept, 'application/vnd.github+json');
  assert.strictEqual(calls[0].init.headers['User-Agent'], 'ProtoEditor/0.1.0');

  // 2.1 下载安装包：流式写入 downloads 目录并启动安装程序
  fetchImpl = async (url) => {
    if (url.indexOf('/releases/latest') !== -1) return { ok: true, status: 200, json: async () => releasePayload };
    return {
      ok: true, status: 200,
      headers: { get: () => '6' },
      body: {
        getReader: () => {
          const chunks = [Buffer.from('PK'), Buffer.from('DATA')];
          let index = 0;
          return { read: async () => index < chunks.length ? { done: false, value: new Uint8Array(chunks[index++]) } : { done: true } };
        }
      }
    };
  };
  const download = await handlers['download-update']();
  assert.strictEqual(download.ok, true, download.error);
  assert.strictEqual(download.launched, true);
  assert.strictEqual(download.version, '0.2.0');
  assert.strictEqual(path.basename(download.path), 'ProtoEditor-Setup-0.2.0-x64.exe');
  assert.strictEqual(fs.readFileSync(download.path, 'utf8'), 'PKDATA');
  assert.strictEqual(opened[0], download.path);
  const progressDone = sent.filter((item) => item.channel === 'pe-update-progress' && item.payload.done);
  assert.strictEqual(progressDone.length, 1);
  assert.strictEqual(progressDone[0].payload.received, 6);

  // 2.1.1 自动检查：发现新版本时推送给渲染层（复用缓存结果，不重复请求）
  sent.length = 0;
  service.autoCheck(0);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const available = sent.filter((item) => item.channel === 'pe-update-available');
  assert.strictEqual(available.length, 1);
  assert.strictEqual(available[0].payload.latest, '0.2.0');

  // 2.2 已是最新版本时检查结果和下载行为
  currentVersion = '0.2.0';
  releasePayload = Object.assign({}, releasePayload, { tag_name: 'v0.2.0' });
  fetchImpl = null;
  const latestResult = await handlers['check-update'](null, { force: true });
  assert.strictEqual(latestResult.hasUpdate, false);
  const noDownload = await handlers['download-update']();
  assert.strictEqual(noDownload.ok, false);
  assert.match(noDownload.error, /已是最新版本/);

  // 2.3 非 GitHub 安装包地址不执行下载
  currentVersion = '0.1.0';
  releasePayload = Object.assign({}, releasePayload, {
    tag_name: 'v0.3.0',
    assets: [{ name: 'ProtoEditor-Setup-0.3.0-x64.exe', browser_download_url: 'http://evil.example/setup.exe', size: 6 }]
  });
  const blocked = await handlers['check-update'](null, { force: true });
  assert.strictEqual(blocked.hasUpdate, true);
  assert.strictEqual(blocked.canInstall, false);
  const blockedDownload = await handlers['download-update']();
  assert.strictEqual(blockedDownload.ok, false);
  assert.match(blockedDownload.error, /地址不可用/);

  // 2.4 网络错误降级为可读错误
  fetchImpl = async () => { throw new Error('network down'); };
  const failed = await handlers['check-update'](null, { force: true });
  assert.strictEqual(failed.ok, false);
  assert.match(failed.error, /network down/);

  // 3. 主进程接线：IPC 处理器与菜单入口
  const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert(mainSource.includes("require('./update-service')"), '主进程应加载 update-service');
  assert(mainSource.includes("item('检查更新…', 'check-update', '')"), '帮助菜单应提供检查更新入口');
  assert(mainSource.includes('updateService.autoCheck('), '窗口加载完成后应自动检查更新');

  const mainHandlers = {};
  const electron = {
    app: { whenReady: () => new Promise(() => {}), on() {}, getPath: () => dir, getVersion: () => '0.2.0' },
    BrowserWindow: class { static getAllWindows() { return []; } },
    ipcMain: { handle: (name, fn) => { mainHandlers[name] = fn; }, on() {} },
    dialog: {}, shell: {}, net: {}, safeStorage: {}
  };
  const load = Module._load;
  Module._load = function (name) { if (name === 'electron') return electron; return load.apply(this, arguments); };
  try {
    delete require.cache[require.resolve('../main.js')];
    require('../main.js');
  } finally {
    Module._load = load;
  }
  assert.strictEqual(typeof mainHandlers['get-app-info'], 'function');
  assert.strictEqual(typeof mainHandlers['check-update'], 'function');
  assert.strictEqual(typeof mainHandlers['download-update'], 'function');
  assert.strictEqual(typeof mainHandlers['open-update-page'], 'function');
  const mainInfo = await mainHandlers['get-app-info']();
  assert.strictEqual(mainInfo.version, '0.2.0');

  // 4. preload 与渲染层接线
  let exposed = null;
  const preloadLoad = Module._load;
  Module._load = function (name) {
    if (name === 'electron') {
      return {
        contextBridge: { exposeInMainWorld: (key, value) => { exposed = { key, value }; } },
        ipcRenderer: { invoke: () => Promise.resolve({}), on: () => {}, send: () => {} }
      };
    }
    return preloadLoad.apply(this, arguments);
  };
  try {
    delete require.cache[require.resolve('../preload.js')];
    require('../preload.js');
  } finally {
    Module._load = preloadLoad;
  }
  assert(exposed && exposed.key === 'pe');
  ['getAppInfo', 'checkUpdate', 'downloadUpdate', 'openUpdatePage', 'onUpdateAvailable', 'onUpdateProgress'].forEach((name) => {
    assert.strictEqual(typeof exposed.value[name], 'function', 'preload 应暴露 ' + name);
  });

  const html = fs.readFileSync(path.join(root, 'src', 'index.html'), 'utf8');
  assert(html.includes('id="btn-check-update"'), '工具栏应包含版本号/检查更新入口');
  const editorSource = fs.readFileSync(path.join(root, 'src', 'editor.js'), 'utf8');
  const controlsSource = fs.readFileSync(path.join(root, 'src', 'update-controls.js'), 'utf8');
  assert(editorSource.includes('PEUpdateControls'), '渲染层应接入更新控制模块');
  assert(editorSource.includes("'check-update': function () { if (updateControls) updateControls.checkForUpdate(); }"), '渲染层应处理检查更新动作');
  assert(editorSource.includes('if (updateControls) updateControls.init();'), '渲染层应初始化版本信息');
  assert(controlsSource.includes("'发现新版本 v'"), '渲染层应展示新版本提示');

  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.version, '0.3.0', '版本号应已递增');
  assert(pkg.build.files.includes('update-service.js'), '打包文件应包含 update-service.js');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('版本与自动更新检查通过');
})().catch((err) => { console.error(err); process.exitCode = 1; });
