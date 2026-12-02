'use strict';

var fs = require('fs');
var path = require('path');
var spawnSync = require('child_process').spawnSync;
var mode = process.argv[2] || 'offline';

if (mode !== 'offline' && mode !== 'live') {
  console.error('用法：node tests/run-all.js [offline|live]');
  process.exit(1);
}

var live = mode === 'live';
var testDir = live ? path.join(__dirname, 'electron') : __dirname;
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
  // 仅显式选择诊断模式时关闭沙箱，正常测试保持隔离。
  var args = live && env.PE_UNSAFE_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];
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
process.exitCode = failed ? 1 : 0;
