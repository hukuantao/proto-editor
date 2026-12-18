'use strict';

/*
 * 版本信息与自动更新：依托 GitHub Releases 获取最新安装包。
 * 只负责检查、下载、启动安装程序；界面提示由渲染层完成。
 * 网络请求统一走 Electron 的 net.fetch，自动使用系统代理。
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_REPO = 'hukuantao/proto-editor';
// 只允许从 GitHub 官方下载域名获取安装包，避免渲染层或中间结果诱导下载任意地址。
const ALLOWED_DOWNLOAD_HOSTS = [
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com'
];
const CACHE_MS = 60 * 1000;

function normalizeVersion(value) {
  var text = String(value == null ? '' : value).trim();
  if (!text) return '';
  if (text.charAt(0) === 'v' || text.charAt(0) === 'V') return text.slice(1);
  return text;
}

function parseVersion(value) {
  var text = normalizeVersion(value);
  var match = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/.exec(text);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(left, right) {
  var a = parseVersion(left);
  var b = parseVersion(right);
  if (!a || !b) return 0;
  for (var i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

function isNewer(latest, current) {
  var a = parseVersion(latest);
  var b = parseVersion(current);
  if (!a || !b) return false;
  for (var i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function create(ipcMain, deps) {
  var options = deps || {};
  var app = options.app;
  var net = options.net;
  var shell = options.shell;
  var getWindow = typeof options.getWindow === 'function' ? options.getWindow : function () { return null; };
  var log = typeof options.log === 'function' ? options.log : function () {};
  var repo = options.repo || DEFAULT_REPO;
  var packageVersion = options.version || require('./package.json').version;
  var cache = null;
  var cacheAt = 0;
  var downloading = false;
  var lastProgressAt = 0;

  function currentVersion() {
    try {
      if (app && typeof app.getVersion === 'function') {
        var fromApp = normalizeVersion(app.getVersion());
        if (fromApp) return fromApp;
      }
    } catch (e) { /* 回退到 package.json 版本 */ }
    return normalizeVersion(packageVersion);
  }

  function releasesPage() {
    return 'https://github.com/' + repo + '/releases/latest';
  }

  function pickAsset(release) {
    var assets = release && Array.isArray(release.assets) ? release.assets : [];
    var exes = assets.filter(function (asset) {
      return asset && typeof asset.browser_download_url === 'string' && /\.exe$/i.test(String(asset.name || ''));
    });
    if (!exes.length) return null;
    var setups = exes.filter(function (asset) { return /setup/i.test(String(asset.name || '')); });
    var chosen = setups[0] || exes[0];
    return {
      name: String(chosen.name || 'ProtoEditor-Setup.exe'),
      url: chosen.browser_download_url,
      size: Number(chosen.size) || 0
    };
  }

  function isAllowedDownload(url) {
    try {
      var parsed = new URL(url);
      return parsed.protocol === 'https:' && ALLOWED_DOWNLOAD_HOSTS.indexOf(parsed.hostname) !== -1;
    } catch (e) { return false; }
  }

  async function fetchLatestRelease() {
    var url = 'https://api.github.com/repos/' + repo + '/releases/latest';
    var response = await net.fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ProtoEditor/' + currentVersion()
      }
    });
    if (!response || !response.ok) {
      var status = response && response.status;
      if (status === 404) throw new Error('仓库还没有发布版本');
      if (status === 403 || status === 429) throw new Error('GitHub 接口访问受限，请稍后再试');
      throw new Error('GitHub 返回 ' + (status || '无响应'));
    }
    return response.json();
  }

  async function check(checkOptions) {
    var force = !!(checkOptions && checkOptions.force);
    var current = currentVersion();
    if (!force && cache && Date.now() - cacheAt < CACHE_MS) return cache;
    try {
      var release = await fetchLatestRelease();
      var latest = normalizeVersion(release && (release.tag_name || release.name));
      if (!parseVersion(latest)) throw new Error('无法识别最新版本号');
      var asset = pickAsset(release);
      var result = {
        ok: true,
        current: current,
        latest: latest,
        hasUpdate: isNewer(latest, current),
        url: (release && release.html_url) || releasesPage(),
        notes: String((release && release.body) || '').slice(0, 2000),
        publishedAt: (release && release.published_at) || '',
        asset: asset,
        canInstall: !!(asset && asset.url && isAllowedDownload(asset.url))
      };
      cache = result;
      cacheAt = Date.now();
      return result;
    } catch (e) {
      var message = (e && e.message) || String(e);
      log('检查更新失败: ' + message);
      return { ok: false, current: current, error: message };
    }
  }

  function sendToWindow(channel, payload) {
    var win = getWindow();
    if (!win || !win.webContents || typeof win.webContents.send !== 'function') return;
    try { win.webContents.send(channel, payload); } catch (e) { /* 窗口已销毁时忽略 */ }
  }

  async function writeBody(body, target, onChunk) {
    var out = fs.createWriteStream(target);
    try {
      if (body && typeof body.getReader === 'function') {
        var reader = body.getReader();
        while (true) {
          var step = await reader.read();
          if (step.done) break;
          var buf = Buffer.from(step.value);
          onChunk(buf.length);
          if (!out.write(buf)) await new Promise(function (resolve) { out.once('drain', resolve); });
        }
      } else if (body && typeof body[Symbol.asyncIterator] === 'function') {
        for await (var chunk of body) {
          var part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          onChunk(part.length);
          if (!out.write(part)) await new Promise(function (resolve) { out.once('drain', resolve); });
        }
      } else {
        throw new Error('无法读取下载内容');
      }
      await new Promise(function (resolve, reject) {
        out.end(function (err) { if (err) reject(err); else resolve(); });
      });
    } catch (e) {
      try { out.destroy(); } catch (err) { /* 忽略 */ }
      try { fs.rmSync(target, { force: true }); } catch (err) { /* 忽略 */ }
      throw e;
    }
  }

  async function download() {
    if (downloading) return { ok: false, error: '正在下载更新，请稍候' };
    downloading = true;
    try {
      var result = await check({ force: false });
      if (!result.ok) return { ok: false, error: result.error || '检查更新失败' };
      if (!result.hasUpdate) return { ok: false, error: '当前已是最新版本' };
      var asset = result.asset;
      if (!asset || !isAllowedDownload(asset.url)) {
        return { ok: false, error: '安装包地址不可用，请前往发布页下载', url: result.url };
      }
      var dir = app.getPath('downloads');
      fs.mkdirSync(dir, { recursive: true });
      var fileName = String(asset.name || 'ProtoEditor-Setup.exe').replace(/[\\/:*?"<>|]/g, '_');
      if (!/\.exe$/i.test(fileName)) fileName += '.exe';
      var target = path.join(dir, fileName);
      var response = await net.fetch(asset.url, {
        headers: { 'User-Agent': 'ProtoEditor/' + currentVersion() }
      });
      if (!response || !response.ok) {
        throw new Error('下载失败（HTTP ' + ((response && response.status) || '?') + '）');
      }
      var total = asset.size || 0;
      if (!total && response.headers && typeof response.headers.get === 'function') {
        total = Number(response.headers.get('content-length')) || 0;
      }
      var received = 0;
      var report = function () {
        var now = Date.now();
        if (now - lastProgressAt < 300 && (total === 0 || received < total)) return;
        lastProgressAt = now;
        sendToWindow('pe-update-progress', { received: received, total: total });
      };
      if (response.body && (typeof response.body.getReader === 'function' || typeof response.body[Symbol.asyncIterator] === 'function')) {
        await writeBody(response.body, target, function (bytes) {
          received += bytes;
          report();
        });
      } else if (typeof response.arrayBuffer === 'function') {
        var data = Buffer.from(await response.arrayBuffer());
        fs.writeFileSync(target, data);
        received = data.length;
      } else {
        throw new Error('无法读取下载内容');
      }
      if (total > 0 && received !== total) throw new Error('安装包下载不完整');
      sendToWindow('pe-update-progress', { received: received, total: total || received, done: true });
      var openError = '';
      if (shell && typeof shell.openPath === 'function') {
        try { openError = await shell.openPath(target); } catch (e) { openError = (e && e.message) || String(e); }
      }
      return {
        ok: true,
        path: target,
        version: result.latest,
        launched: !openError,
        openError: openError
      };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    } finally {
      downloading = false;
    }
  }

  async function openDownloadPage() {
    var result = cache && cache.ok ? cache : await check({ force: false });
    var url = (result && result.ok && result.url) || releasesPage();
    if (!shell || typeof shell.openExternal !== 'function') return { ok: false, error: '无法打开浏览器' };
    try {
      await shell.openExternal(url);
      return { ok: true, url: url };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  // 启动后的静默检查：只把结果推给渲染层，不弹窗打断用户。
  function autoCheck(delay) {
    var timer = setTimeout(function () {
      check({ force: false }).then(function (result) {
        if (!result || !result.ok || !result.hasUpdate) return;
        sendToWindow('pe-update-available', result);
      });
    }, typeof delay === 'number' ? delay : 4000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    return timer;
  }

  if (ipcMain && typeof ipcMain.handle === 'function') {
    ipcMain.handle('get-app-info', function () {
      return { version: currentVersion(), repo: repo, releasesUrl: releasesPage() };
    });
    ipcMain.handle('check-update', function (event, checkOptions) {
      return check({ force: !!(checkOptions && checkOptions.force) });
    });
    ipcMain.handle('download-update', function () { return download(); });
    ipcMain.handle('open-update-page', function () { return openDownloadPage(); });
  }

  return {
    check: check,
    download: download,
    autoCheck: autoCheck,
    openDownloadPage: openDownloadPage,
    currentVersion: currentVersion,
    compareVersions: compareVersions,
    isNewer: isNewer
  };
}

module.exports = {
  create: create,
  normalizeVersion: normalizeVersion,
  parseVersion: parseVersion,
  compareVersions: compareVersions,
  isNewer: isNewer,
  DEFAULT_REPO: DEFAULT_REPO
};
