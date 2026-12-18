/* 使用项目临时目录运行 Windows 打包，避免受系统临时目录限制。 */
'use strict';
var fs = require('fs');
var path = require('path');
var spawnSync = require('child_process').spawnSync;
var buildTempDirectory = path.join(path.resolve(__dirname, '..'), '.tmp', 'nsis-temp');
fs.mkdirSync(buildTempDirectory, { recursive: true });
var env = Object.assign({}, process.env, { TEMP: buildTempDirectory, TMP: buildTempDirectory });
// 用户环境可能设置此变量，打包子进程不应继承它。
Object.keys(env).forEach(function (name) { if (name.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[name]; });
var result = spawnSync(process.execPath, [require.resolve('electron-builder/cli.js'), '--win', 'nsis', '--x64', '--publish', 'never'].concat(process.argv.slice(2)), {
  cwd: path.resolve(__dirname, '..'), env: env, stdio: 'inherit'
});
try {
  fs.rmSync(buildTempDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch (e) { console.warn('清理打包临时目录失败：' + e.message); }
if (result.error) console.error('Windows 打包失败：' + result.error.message);
process.exitCode = result.status === null ? 1 : result.status;
