/* 检查 Windows 构建仅给子进程设置可写临时目录，并传递参数和退出码。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const wrapper = path.join(__dirname, '..', 'scripts', 'build-win.js');
assert(fs.existsSync(wrapper), '应提供构建入口');
const source = fs.readFileSync(wrapper, 'utf8');
let captured, made, removed;
const root = path.resolve(__dirname, '..');
const fakeRequire = function(name) {
  if (name === 'path') return path;
  if (name === 'fs') return {
    mkdirSync: function(dir, opts) { made = {dir, opts}; },
    rmSync: function(dir, opts) { removed = {dir, opts}; }
  };
  if (name === 'child_process') return { spawnSync: function(command, args, options) { captured = {command, args, options}; return {status: 7}; } };
  throw new Error(name);
};
fakeRequire.resolve = function(name) { assert.strictEqual(name, 'electron-builder/cli.js'); return 'builder-cli.js'; };
const fakeProcess = { env: {TEMP:'old-temp',TMP:'old-tmp',KEEP:'present'}, argv:['node',wrapper,'--config.extra=true'], execPath:'node-bin', exitCode:0 };
vm.runInNewContext(source, {require:fakeRequire, __dirname:path.join(root,'scripts'), process:fakeProcess, console});
assert.strictEqual(made.dir, path.join(root,'.tmp','nsis-temp'));
assert.strictEqual(removed.dir, made.dir, '打包结束后应清理临时目录');
assert.strictEqual(captured.command,'node-bin');
assert.deepStrictEqual(Array.from(captured.args), ['builder-cli.js','--win','nsis','--x64','--publish','never','--config.extra=true']);
assert.strictEqual(captured.options.env.TEMP,made.dir); assert.strictEqual(captured.options.env.TMP,made.dir);
assert.strictEqual(captured.options.env.KEEP,'present'); assert.strictEqual(fakeProcess.env.TEMP,'old-temp');
assert.strictEqual(fakeProcess.exitCode,7,'失败时应保留退出码');
console.log('Windows 构建入口及临时目录检查通过');
