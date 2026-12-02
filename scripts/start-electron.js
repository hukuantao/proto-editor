/* 在受限盘符运行 Electron 时，把沙箱运行时放到 Windows 用户本地目录。 */
'use strict';

var fs = require('fs');
var path = require('path');
var os = require('os');
var childProcess = require('child_process');
var root = path.resolve(__dirname, '..');

function electronRuntime() {
  if (process.env.ELECTRON_OVERRIDE_DIST_PATH) {
    return path.join(process.env.ELECTRON_OVERRIDE_DIST_PATH, 'electron.exe');
  }
  if (process.platform !== 'win32') return require('electron');

  var source = path.join(root, 'node_modules', 'electron', 'dist');
  var version = fs.readFileSync(path.join(source, 'version'), 'utf8').trim();
  var localData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  var destination = path.join(localData, 'proto-editor-electron-' + version);
  var destinationVersion = '';

  try { destinationVersion = fs.readFileSync(path.join(destination, 'version'), 'utf8').trim(); }
  catch (error) { /* 首次启动或复制不完整时重新准备运行时。 */ }

  if (destinationVersion !== version || !fs.existsSync(path.join(destination, 'electron.exe'))) {
    fs.mkdirSync(destination, { recursive: true });
    fs.cpSync(source, destination, { recursive: true, force: true });
  }
  return path.join(destination, 'electron.exe');
}

var env = Object.assign({}, process.env);
Object.keys(env).forEach(function (name) {
  if (name.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[name];
});

var executable;
try { executable = electronRuntime(); }
catch (error) {
  console.error('准备 Electron 运行时失败：' + error.message);
  process.exit(1);
}

var args = ['.'];
if (process.env.PE_UNSAFE_NO_SANDBOX === '1') args.unshift('--no-sandbox');
var detached = process.argv.indexOf('--detached') !== -1;

var child = childProcess.spawn(executable, args, {
  cwd: root,
  env: env,
  stdio: detached ? 'ignore' : 'inherit',
  detached: detached,
  windowsHide: false
});

child.on('error', function (error) {
  console.error('启动 Electron 失败：' + error.message);
  process.exitCode = 1;
});
child.on('exit', function (code, signal) {
  if (signal) process.exitCode = 1;
  else process.exitCode = code == null ? 1 : code;
});
if (detached) child.unref();
