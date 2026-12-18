'use strict';

var fs = require('fs');
var path = require('path');
var spawnSync = require('child_process').spawnSync;

// 真实 Electron 默认保持沙箱；仅显式选择诊断模式才追加不安全参数。
function electronArgs(env) {
  return env.PE_UNSAFE_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];
}

// 兜底清理异常中断遗留的临时用户目录，避免 Chromium 缓存长期堆积。
function cleanupStaleTempDirs(tempRoot) {
  var maxAge = 24 * 60 * 60 * 1000;
  var entries;
  try { entries = fs.readdirSync(tempRoot, { withFileTypes: true }); } catch (e) { return; }
  var now = Date.now();
  entries.forEach(function (entry) {
    if (!entry.isDirectory()) return;
    var target = path.join(tempRoot, entry.name);
    try {
      if (now - fs.statSync(target).mtimeMs < maxAge) return;
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (e) { /* 正在使用的目录跳过 */ }
  });
}

function run(mode) {
  if (mode !== 'offline' && mode !== 'live') {
    console.error('用法：node tests/run-all.js [offline|live]');
    process.exit(1);
  }

  var live = mode === 'live';
  var testDir = live ? path.join(__dirname, 'electron') : __dirname;
  var tempRoot = path.join(__dirname, '..', '.tmp');
  cleanupStaleTempDirs(tempRoot);

  var files = fs.readdirSync(testDir, { withFileTypes: true }).filter(function (entry) {
    return entry.isFile() && /^verify(?:-.+)?\.js$/.test(entry.name);
  }).map(function (entry) { return entry.name; }).sort();

  if (!files.length) {
    console.error('没有找到' + (live ? ' Electron' : '离线') + '测试脚本');
    process.exit(1);
  }

  // Electron 的本地安装标记可能带行尾换行，启动前去除行尾空白。
  var executable = live ? require('electron').trimEnd() : process.execPath;
  var env = Object.assign({}, process.env);
  if (live) {
    // Windows 的子进程环境变量名不区分大小写。
    Object.keys(env).forEach(function (key) {
      if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
    });
  }

  var failed = 0;
  files.forEach(function (file) {
    console.log('\n运行 ' + file);
    var args = live ? electronArgs(env) : [];
    // 每个脚本在独立进程运行，并保留旧脚本读取 src/ 时使用的项目根目录。
    var result = spawnSync(executable, args.concat(path.join(testDir, file)), {
      cwd: path.resolve(__dirname, '..'),
      env: env,
      stdio: 'inherit',
      timeout: 60000
    });
    if (result.status !== 0 || result.error) {
      failed++;
      console.error('失败 ' + file + '（' +
        (result.error ? result.error.message : result.signal || '退出码 ' + result.status) + '）');
    }
  });

  console.log('\n' + (live ? 'Electron 测试' : '离线测试') +
    '汇总：通过 ' + (files.length - failed) + ' 项，失败 ' + failed + ' 项');
  cleanupStaleTempDirs(tempRoot);
  process.exitCode = failed ? 1 : 0;
}

if (require.main === module) {
  run(process.argv[2] || 'offline');
}

module.exports = { electronArgs: electronArgs };
