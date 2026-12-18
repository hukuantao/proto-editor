'use strict';

var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var spawnSync = require('child_process').spawnSync;
var testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-runner-'));
var testDir = path.join(testRoot, 'tests');

try {
  fs.mkdirSync(path.join(testDir, 'electron'), { recursive: true });
  var runner = path.join(testDir, 'run-all.js');
  var source = path.join(__dirname, 'run-all.js');
  assert.ok(fs.existsSync(source), '应提供统一的测试入口');
  fs.copyFileSync(source, runner);

  // 用独立脚本验证分类、顺序、工作目录和失败后的继续执行。
  fs.writeFileSync(path.join(testDir, 'verify-a.js'), 'console.log("第一个脚本");');
  fs.writeFileSync(path.join(testDir, 'verify-b.js'), 'process.exitCode = 7;');
  fs.writeFileSync(path.join(testDir, 'verify-c.js'),
    'require("assert").strictEqual(process.cwd(), require("path").dirname(__dirname));' +
    'console.log("最后一个脚本");');
  fs.writeFileSync(path.join(testDir, 'electron', 'verify.js'), 'throw new Error("此脚本属于 Electron 测试");');

  var result = spawnSync(process.execPath, [runner], { cwd: testDir, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.strictEqual(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /第一个脚本[\s\S]*verify-b\.js[\s\S]*最后一个脚本/);
  assert.match(result.stdout, /通过 2 项，失败 1 项/);

  fs.unlinkSync(path.join(testDir, 'verify-b.js'));
  var passing = spawnSync(process.execPath, [runner], { cwd: testDir, encoding: 'utf8' });
  assert.ifError(passing.error);
  assert.strictEqual(passing.status, 0, passing.stdout + passing.stderr);
  assert.match(passing.stdout, /通过 2 项，失败 0 项/);
  // 真实 Electron 默认保持沙箱；仅显式选择诊断模式才追加不安全参数。
  var electronStub = path.join(testRoot, 'node_modules', 'electron');
  fs.mkdirSync(electronStub, { recursive: true });
  fs.writeFileSync(path.join(electronStub, 'index.js'), 'module.exports = process.execPath;');
  var liveEnv = Object.assign({}, process.env); delete liveEnv.PE_UNSAFE_NO_SANDBOX;
  if (process.versions.electron) {
    // 当前 Node 实际由 Electron 以 Node 模式提供，process.execPath 不是独立 node，
    // 直接启动会打开桌面应用而不是执行脚本，因此这里直接校验参数构造逻辑。
    var electronArgs = require('./run-all.js').electronArgs;
    assert.deepStrictEqual(electronArgs({}), [], '默认运行入口不能传入 --no-sandbox');
    assert.deepStrictEqual(electronArgs({ PE_UNSAFE_NO_SANDBOX: '1' }), ['--no-sandbox']);
    console.log('测试入口的分类、顺序、汇总和退出码验证通过（Electron 运行时跳过真实入口启动）');
  } else {
    // 子进程输出经继承管道在不同 Node 版本上捕获不稳定，改用标记文件确认入口与参数。
    var marker = path.join(testRoot, 'live-marker.json');
    fs.writeFileSync(path.join(testDir, 'electron', 'verify.js'),
      'require("fs").writeFileSync(' + JSON.stringify(marker) + ', JSON.stringify({ argv: process.argv.slice(2) }));');
    var live = spawnSync(process.execPath, [runner, 'live'], { cwd: testDir, encoding: 'utf8', env: liveEnv });
    assert.strictEqual(live.status, 0, '默认运行入口不能传入 --no-sandbox：' + live.stderr);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(marker, 'utf8')).argv, [], '默认运行入口不能传入 --no-sandbox');
    console.log('测试入口的分类、顺序、汇总和退出码验证通过');
  }
} finally {
  fs.rmSync(testRoot, { recursive: true, force: true });
}
