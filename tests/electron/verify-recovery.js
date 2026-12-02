/* 真实结束测试子进程并重启，验证崩溃恢复与保存清理。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { app } = require('electron');
const root = path.resolve(__dirname, '../..');
const tmp = path.join(root, '.tmp');
fs.mkdirSync(tmp, { recursive: true });
const dir = fs.mkdtempSync(path.join(tmp, 'recovery-crash-'));
const children = [];
fs.writeFileSync(path.join(dir, 'prototype.html'), '<!doctype html><html><body><p id="first">原文一</p><p id="second">原文二</p></body></html>');

function spawn(stage) {
  const env = Object.assign({}, process.env, { PE_RECOVERY_DIR: dir, PE_RECOVERY_STAGE: stage });
  Object.keys(env).forEach(function (key) { if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key]; });
  // 独立 userData 参数也会传给 Electron 子进程，便于清理属于本次测试的孤儿。
  const args = (env.PE_UNSAFE_NO_SANDBOX === '1' ? ['--no-sandbox'] : []).concat(['--user-data-dir=' + dir, path.join(root, 'tests/fixtures/recovery-child.js')]);
  const child = cp.spawn(process.execPath, args, { env: env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', function (data) { output += data; });
  child.stderr.on('data', function (data) { output += data; });
  child.on('error', function (error) { child.spawnError = error; });
  child.output = function () { return output; };
  children.push(child);
  return child;
}
function delay(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
function exited(child) { return child.exitCode !== null || child.signalCode !== null || !!child.spawnError; }
async function waitFor(label, predicate, child) {
  for (let i = 0; i < 240; i++) {
    if (predicate()) return;
    if (exited(child)) throw new Error(label + '进程提前退出：' + (child.exitCode || child.signalCode || child.spawnError) + ' ' + child.output());
    await delay(100);
  }
  throw new Error('等待超时：' + label + ' ' + child.output());
}
function finished(child) {
  if (exited(child)) return Promise.resolve(child.exitCode);
  return new Promise(function (resolve) { child.once('exit', resolve); child.once('error', function () { resolve(null); }); });
}
function terminateTree(child) {
  if (!child.pid || exited(child)) return;
  if (process.platform === 'win32') {
    // 仅结束由本测试启动的根进程及其后代，不能按 electron.exe 进程名清理。
    const result = cp.spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000, encoding: 'utf8' });
    if (result.error) throw result.error;
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}
function cleanupOrphans() {
  if (process.platform !== 'win32') return;
  // 根进程已退出时只清理命令行包含本次唯一 userData 且可执行文件匹配的进程。
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$targetDir = [IO.Path]::GetFullPath($env:PE_RECOVERY_TEST_DIR).TrimEnd([char[]]@('\\', '/'))",
    "$targetExe = [IO.Path]::GetFullPath($env:PE_RECOVERY_TEST_EXE)",
    "$escapedDir = [regex]::Escape($targetDir)",
    "$directoryPattern = '(?i)(?:^|\\s)\"?--user-data-dir=(?:\"' + $escapedDir + '\"|' + $escapedDir + '\"?)(?=\\s|$)'",
    "function Is-TestProcess($item) {",
    "  return $item -and $item.ExecutablePath -and $item.CommandLine -and [string]::Equals([IO.Path]::GetFullPath($item.ExecutablePath), $targetExe, [StringComparison]::OrdinalIgnoreCase) -and [regex]::IsMatch($item.CommandLine, $directoryPattern)",
    "}",
    "Get-CimInstance Win32_Process -Filter \"Name = 'electron.exe'\" | Where-Object { Is-TestProcess $_ } | ForEach-Object {",
    "  $current = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $_.ProcessId)",
    "  if ($current -and $current.CreationDate -eq $_.CreationDate -and (Is-TestProcess $current)) { Stop-Process -Id $current.ProcessId -Force -ErrorAction SilentlyContinue }",
    "}",
    "$remaining = @(Get-CimInstance Win32_Process -Filter \"Name = 'electron.exe'\" | Where-Object { Is-TestProcess $_ })",
    "if ($remaining.Count) { Write-Error ('测试进程未清理：' + ($remaining.ProcessId -join ',')); exit 1 }"
  ].join('\n');
  const env = Object.assign({}, process.env, { PE_RECOVERY_TEST_DIR: dir, PE_RECOVERY_TEST_EXE: process.execPath });
  const result = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: env, windowsHide: true, timeout: 6000, encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error('清理测试孤儿进程失败：' + ((result.error && result.error.message) || result.stderr || result.status));
}
async function verify() {
  const first = spawn('write');
  await waitFor('快照', function () { return fs.existsSync(path.join(dir, 'ready')); }, first);
  terminateTree(first);
  await finished(first);
  cleanupOrphans();
  const second = spawn('restore');
  await waitFor('恢复及保存', function () { return fs.existsSync(path.join(dir, 'restore-ok')); }, second);
  assert.strictEqual(await finished(second), 0, second.output());
  const third = spawn('verify');
  await waitFor('保存后重开', function () { return fs.existsSync(path.join(dir, 'verify-ok')); }, third);
  assert.strictEqual(await finished(third), 0, third.output());
  assert.strictEqual(fs.readFileSync(path.join(dir, 'verify-ok'), 'utf8'), '0');
}
app.whenReady().then(async function () {
  let result = 0, timeout;
  try {
    // 小于统一测试入口的 60 秒超时，确保失败时仍有时间清理子进程。
    await Promise.race([verify(), new Promise(function (_, reject) { timeout = setTimeout(function () { reject(new Error('恢复验收超时')); }, 45000); })]);
    console.log('强制结束、重启恢复全部修改及保存后不再提示通过');
  } catch (error) {
    result = 1;
    console.error(error.stack || error);
  } finally {
    clearTimeout(timeout);
    try {
      children.forEach(terminateTree);
      cleanupOrphans();
    } catch (error) { result = 1; console.error(error.stack || error); }
    app.exit(result);
  }
});
