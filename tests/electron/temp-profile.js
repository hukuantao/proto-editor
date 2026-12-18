/* 测试专用用户目录：创建在 .tmp 下，并在所属进程退出后自动删除，避免 Chromium 缓存堆积。 */
'use strict';
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');

const tempRoot = path.resolve(__dirname, '../..', '.tmp');
const KEEP_TEMP = process.env.PE_KEEP_TEMP === '1';

// 独立清理进程等待测试进程退出后再删除目录；Windows 上 Chromium 退出前会占用缓存文件。
const CLEANER_SCRIPT = [
  'const fs = require("fs");',
  'const pid = Number(process.argv[1]);',
  'const dir = process.argv[2];',
  'function alive() { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } }',
  'const wait = setInterval(() => {',
  '  if (alive()) return;',
  '  clearInterval(wait);',
  '  let attempts = 0;',
  '  const remove = setInterval(() => {',
  '    attempts++;',
  '    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) {}',
  '    if (!fs.existsSync(dir) || attempts >= 120) { clearInterval(remove); process.exit(0); }',
  '  }, 200);',
  '}, 150);'
].join('\n');

function spawnCleaner(dir) {
  const env = Object.assign({}, process.env);
  Object.keys(env).forEach(function (key) {
    if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key];
  });
  // Electron 二进制通过 ELECTRON_RUN_AS_NODE 以纯 Node 方式运行清理脚本，不依赖 PATH 中的 node。
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  try {
    const child = childProcess.spawn(process.execPath, ['-e', CLEANER_SCRIPT, String(process.pid), dir], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: env
    });
    child.unref();
  } catch (e) { /* 清理进程启动失败不影响测试，run-all 会兜底清理过期目录。 */ }
}

function createTempProfile(prefix) {
  fs.mkdirSync(tempRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tempRoot, prefix));
  if (!KEEP_TEMP) {
    // 进程正常退出时先同步清理一次（离线测试无 Electron 子进程占用，通常可立即删净）。
    process.on('exit', function () {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); } catch (e) {}
    });
    // 兜底：若进程被强杀或文件仍被占用，由独立清理进程等待父进程结束后重试。
    spawnCleaner(dir);
  }
  return dir;
}

module.exports = { createTempProfile: createTempProfile };
