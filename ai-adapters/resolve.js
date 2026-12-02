'use strict';
/* 解析 agent 命令的真实可执行文件，避免经 cmd.exe 启动 npm 的 .cmd 包装（引号、长度和 shell 注入问题）。 */
var path = require('path');
function pathDirs(env, platform) {
  var key = Object.keys(env || {}).find(function (k) { return k.toUpperCase() === 'PATH'; });
  return String(key ? env[key] : '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
}
// npm 生成的包装最后一行形如 "%dp0%\node_modules\...\cli.exe" %*。
function shimTarget(content) {
  var match = /"%dp0%\\([^"]+)"\s*%\*/.exec(String(content || ''));
  return match ? match[1] : '';
}
function resolveCommand(name, deps) {
  var win = deps.platform === 'win32', p = win ? path.win32 : path.posix, dirs = pathDirs(deps.env, deps.platform);
  for (var i = 0; i < dirs.length; i++) {
    var dir = dirs[i];
    if (!win) {
      if (deps.exists(p.join(dir, name))) return { command: p.join(dir, name), args: [] };
      continue;
    }
    var exe = p.join(dir, name + '.exe');
    if (deps.exists(exe)) return { command: exe, args: [] };
    var shim = p.join(dir, name + '.cmd');
    if (!deps.exists(shim)) continue;
    var target = shimTarget(deps.readFile(shim));
    if (!target) continue;
    var full = p.join(dir, target);
    if (!deps.exists(full)) continue;
    if (/\.exe$/i.test(full)) return { command: full, args: [] };
    if (/\.c?js$/i.test(full)) {
      var localNode = p.join(dir, 'node.exe');
      var node = deps.exists(localNode) ? { command: localNode } : (name === 'node' ? null : resolveCommand('node', deps));
      return node ? { command: node.command, args: [full] } : null;
    }
  }
  return null;
}
module.exports = { resolveCommand: resolveCommand };
