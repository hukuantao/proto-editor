/* 启动脚本默认保留沙箱，只有用户显式启用诊断选项才关闭。 */
'use strict';
var assert = require('assert'), fs = require('fs');
var packageJson = require('../package.json');
var launch = fs.readFileSync('启动编辑器.bat', 'utf8');
var diagnose = fs.readFileSync('诊断启动.bat', 'utf8');
var startup = fs.readFileSync('scripts/start-electron.js', 'utf8');
assert.match(launch, /scripts\\start-electron\.js/i, 'Windows 启动器应使用统一 Electron 启动入口');
assert.match(launch, /--detached/i, '双击启动器应在编辑器打开后关闭命令窗口');
assert.match(startup, /ELECTRON_OVERRIDE_DIST_PATH/i, '应允许显式指定安全目录中的 Electron');
assert.match(startup, /LOCALAPPDATA/i, '应将沙箱运行时准备到本地用户目录');
assert.match(startup, /fs\.cpSync/i, '应自动复制 Electron 运行时');
assert.match(startup, /ELECTRON_RUN_AS_NODE/i, 'Electron 子进程环境应清除 Node 模式变量');
assert.match(startup, /PE_UNSAFE_NO_SANDBOX === '1'/i, '仅显式诊断选项可以关闭沙箱');
assert.strictEqual(packageJson.scripts.start, 'node scripts/start-electron.js', 'npm start 应使用统一启动入口');
assert.match(diagnose, /PE_UNSAFE_NO_SANDBOX/i, '不安全模式必须由用户明确选择');
assert(!/^"%EXE%"\s+--no-sandbox/im.test(diagnose), '诊断脚本不得无条件关闭沙箱');
console.log('Electron 启动脚本安全默认值检查通过');
