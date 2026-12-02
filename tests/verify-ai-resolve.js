'use strict';
/* 命令解析：优先 .exe，其次解析 npm .cmd 包装的真实入口，.js 入口用 node 启动。 */
const assert = require('assert');
const { resolveCommand } = require('../ai-adapters/resolve');
const files = {
  'C:\\npm\\claude.cmd': '@ECHO off\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n',
  'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe': '',
  'D:\\node\\codex.cmd': 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
  'D:\\node\\node_modules\\@openai\\codex\\bin\\codex.js': '',
  'D:\\node\\node.exe': '',
  'E:\\bin\\other.cmd': 'echo nothing'
};
const deps = { platform: 'win32', env: { Path: 'C:\\npm;D:\\node;E:\\bin' }, exists: f => Object.prototype.hasOwnProperty.call(files, f), readFile: f => files[f] };
assert.deepStrictEqual(resolveCommand('claude', deps), { command: 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe', args: [] });
assert.deepStrictEqual(resolveCommand('codex', deps), { command: 'D:\\node\\node.exe', args: ['D:\\node\\node_modules\\@openai\\codex\\bin\\codex.js'] });
assert.strictEqual(resolveCommand('other', deps), null, '无法识别的包装返回 null');
assert.strictEqual(resolveCommand('missing', deps), null);
// 同目录没有 node.exe 时，从 PATH 中找 node。
const noLocalNode = Object.assign({}, files); delete noLocalNode['D:\\node\\node.exe']; noLocalNode['E:\\bin\\node.exe'] = '';
assert.deepStrictEqual(resolveCommand('codex', Object.assign({}, deps, { exists: f => Object.prototype.hasOwnProperty.call(noLocalNode, f), readFile: f => noLocalNode[f] })),
  { command: 'E:\\bin\\node.exe', args: ['D:\\node\\node_modules\\@openai\\codex\\bin\\codex.js'] });
// .exe 直接在 PATH 中时优先使用。
files['C:\\npm\\claude.exe'] = '';
assert.deepStrictEqual(resolveCommand('claude', deps), { command: 'C:\\npm\\claude.exe', args: [] });
// 非 Windows 直接查找可执行文件。
assert.deepStrictEqual(resolveCommand('codex', { platform: 'linux', env: { PATH: '/usr/bin:/opt/bin' }, exists: f => f === '/opt/bin/codex', readFile: () => '' }),
  { command: '/opt/bin/codex', args: [] });
console.log('AI 命令解析检查通过');
