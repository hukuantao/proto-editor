'use strict';

const assert = require('assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const Module = require('module');
const path = require('path');
const test = require('node:test');

const tempRoot = path.join(__dirname, '..', '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tempRoot, 'save-as-check-'));
const chosenDir = path.join(workDir, 'chosen');
const source = path.join(workDir, 'source.html');
const target = path.join(chosenDir, 'copy.htm');
const installExports = path.resolve(__dirname, '..', 'exports');
const paths = {
  userData: path.join(workDir, 'user'),
  documents: path.join(workDir, 'documents'),
  temp: path.join(workDir, 'temp')
};
const fallbackDirs = [
  path.join(paths.userData, 'exports'),
  path.join(paths.documents, 'proto-editor-exports'),
  path.join(paths.temp, 'proto-editor-exports')
];
const oldTarget = Buffer.from('<html>已有目标</html>');
const originalBody = '<body>编辑时的原文';
const clean = '<html>' + originalBody + '</body></html>';
const changedSource = '<html><body>磁盘上的新版本</body></html>';

const handlers = {};
const electron = {
  app: { whenReady: () => new Promise(() => {}), on() {}, getPath: name => paths[name] },
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
  dialog: { showSaveDialog: async () => ({ filePath: target }) }
};
const load = Module._load;
Module._load = function (name) { return name === 'electron' ? electron : load.apply(this, arguments); };
try { require('../main'); }
finally { Module._load = load; }

function fileError(code) { return Object.assign(new Error('测试故障 ' + code), { code }); }
function revision(data) { return crypto.createHash('sha256').update(data, 'utf8').digest('hex'); }
function saveAs(patches = []) { return handlers['save-file-as'](null, { path: source, clean, patches, revision: revision(clean) }); }
function fallbackFile(dir) { return path.join(dir, path.basename(target)); }

test.before(() => {
  fs.mkdirSync(chosenDir);
  fs.writeFileSync(target, oldTarget);
  fs.writeFileSync(source, changedSource);
});
test.after(() => fs.rmSync(workDir, { recursive: true, force: true }));

function saveAsTo(t, opened, destination) {
  t.mock.method(electron.dialog, 'showSaveDialog', async () => ({ filePath: destination }));
  return handlers['save-file-as'](null, opened);
}

async function createTestLink(targetPath, linkPath, type) {
  try { await fs.promises.symlink(targetPath, linkPath, type); }
  catch (e) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(e.code)) throw e;
    return '当前 Windows 环境不允许创建 ' + type + '：' + e.code;
  }
}

test('Windows 扩展路径打开后，另存到普通路径不能覆盖外部修改', { skip: process.platform !== 'win32' }, async t => {
  const real = path.join(workDir, 'extended-path.html');
  const alias = path.toNamespacedPath(real);
  assert.notEqual(path.resolve(alias), path.resolve(real));
  fs.writeFileSync(real, clean);
  const opened = await handlers['reload-file'](null, alias);
  assert.equal(opened.revision, revision(clean));
  fs.writeFileSync(real, changedSource);

  const result = await saveAsTo(t, opened, real);

  assert.equal(fs.readFileSync(real, 'utf8'), changedSource, '另存为不能覆盖原文件上的外部修改');
  assert.equal(result.ok, false);

  fs.unlinkSync(real);
  assert.equal((await handlers['save-file-as'](null, opened)).ok, false, '源文件已删除时仍应拒绝其别名');
  assert.equal(fs.existsSync(real), false);
});

test('另存不能替换当前文件的硬链接目录项', async t => {
  const real = path.join(workDir, 'hard-source.html');
  const alias = path.join(workDir, 'hard-target.html');
  fs.writeFileSync(real, clean);
  fs.linkSync(real, alias);
  const opened = await handlers['reload-file'](null, real);
  assert.equal(opened.revision, revision(clean));
  fs.writeFileSync(alias, changedSource);
  const identity = fs.statSync(real, { bigint: true });

  const result = await saveAsTo(t, opened, alias);

  assert.equal(fs.statSync(alias, { bigint: true }).ino, identity.ino, '另存为不能用新文件替换硬链接');
  assert.equal(fs.readFileSync(alias, 'utf8'), changedSource);
  assert.equal(fs.readFileSync(real, 'utf8'), changedSource);
  assert.equal(result.ok, false);
});

test('目录 junction 和文件符号链接的另存保护', async t => {
  const directory = path.join(workDir, 'real');
  const junction = path.join(workDir, 'junction');
  const real = path.join(workDir, 'symbolic-source.html');
  const alias = path.join(workDir, 'symbolic-target.html');
  fs.mkdirSync(directory);
  fs.writeFileSync(real, clean);
  const junctionSkip = await createTestLink(directory, junction, 'junction');
  // 在拒绝创建目录链接的环境中，避免再次等待文件链接权限检查。
  const symlinkSkip = junctionSkip || await createTestLink(real, alias, 'file');
  await t.test('经目录 junction 打开后，另存到真实路径不能覆盖外部修改', { skip: junctionSkip }, async subtest => {
    const original = path.join(directory, 'prototype.html');
    fs.writeFileSync(original, clean);
    const opened = await handlers['reload-file'](null, path.join(junction, 'prototype.html'));
    assert.equal(opened.revision, revision(clean));
    fs.writeFileSync(original, changedSource);

    const result = await saveAsTo(subtest, opened, original);

    assert.equal(fs.readFileSync(original, 'utf8'), changedSource, '另存为不能覆盖原文件上的外部修改');
    assert.equal(result.ok, false);
    assert.match(result.error, /请选择与当前文件不同的位置/);
  });

  await t.test('文件符号链接与真实路径双向另存都保留链接及外部修改', { skip: symlinkSkip }, async subtest => {
    const openedAlias = await handlers['reload-file'](null, alias);
    const openedReal = await handlers['reload-file'](null, real);
    assert.equal(openedAlias.revision, revision(clean));
    assert.equal(openedReal.revision, revision(clean));
    fs.writeFileSync(real, changedSource);
    const choose = subtest.mock.method(electron.dialog, 'showSaveDialog', async () => ({ filePath: real }));

    assert.equal((await handlers['save-file-as'](null, openedAlias)).ok, false);
    choose.mock.mockImplementation(async () => ({ filePath: alias }));
    assert.equal((await handlers['save-file-as'](null, openedReal)).ok, false);
    assert.equal(fs.lstatSync(alias).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(real, 'utf8'), changedSource);
    assert.equal(fs.readFileSync(alias, 'utf8'), changedSource);
  });
});

test('中途写入失败保留已有目标，备用副本的版本可正常保存', async t => {
  fs.writeFileSync(target, oldTarget);
  const fsWrite = fs.writeFileSync;
  const fsOpen = fs.openSync;
  const fsMkdir = fs.mkdirSync;
  const fsAppend = fs.appendFileSync;
  const opened = new Map();
  let interrupted = false;
  t.mock.method(fs, 'mkdirSync', (name, ...args) => {
    if (name === installExports) throw fileError('EACCES');
    return fsMkdir(name, ...args);
  });
  t.mock.method(fs, 'appendFileSync', (name, ...args) => {
    if (name === path.join(installExports, '..', 'editor.log')) throw fileError('EACCES');
    return fsAppend(name, ...args);
  });
  t.mock.method(fs, 'openSync', (name, ...args) => {
    const fd = fsOpen(name, ...args);
    if (path.dirname(name) === chosenDir) opened.set(fd, name);
    return fd;
  });
  t.mock.method(fs, 'writeFileSync', (name, data, ...args) => {
    if (!interrupted && (name === target || opened.has(name))) {
      fsWrite(name, Buffer.from(data).subarray(0, 8), ...args);
      interrupted = true;
      throw fileError('ENOSPC');
    }
    return fsWrite(name, data, ...args);
  });
  const result = await saveAs();
  assert(interrupted, '真实写入前 8 字节后应注入故障');
  assert.deepEqual(fs.readFileSync(target), oldTarget, '所选目标的原始字节不能被截断');
  assert.deepEqual(fs.readdirSync(chosenDir), [path.basename(target)], '清理写了一半的临时文件');
  assert.equal(result.path, fallbackFile(fallbackDirs[0]));
  const saved = fs.readFileSync(result.path, 'utf8');
  assert(saved.includes(originalBody));
  assert.equal(result.revision, revision(saved));
  assert.equal((await handlers['save-file'](null, { path: result.path, revision: result.revision })).ok, true);
  assert.equal(fs.readFileSync(source, 'utf8'), changedSource);
});

test('Windows 原生重命名覆盖已有目标并返回新版本', async t => {
  fs.writeFileSync(target, oldTarget);
  const rename = t.mock.method(fs, 'renameSync');
  const result = await saveAs();
  assert.equal(result.path, target);
  assert.equal(rename.mock.callCount(), 1);
  const [temporary, renamedTarget] = rename.mock.calls[0].arguments;
  assert.equal(path.dirname(temporary), chosenDir);
  assert.equal(renamedTarget, target);
  assert.deepEqual(fs.readdirSync(chosenDir), [path.basename(target)]);
  const saved = fs.readFileSync(target, 'utf8');
  assert(saved.includes(originalBody));
  assert.equal(result.revision, revision(saved));
  fs.writeFileSync(target, '外部再次修改');
  const stale = await handlers['save-file'](null, { path: target, revision: result.revision });
  assert.equal(stale.externalModified, true);
  assert.equal(fs.readFileSync(target, 'utf8'), '外部再次修改');
});

test('替换失败后清理临时文件，清理失败保留原始错误和已有目标', async t => {
  fs.writeFileSync(target, oldTarget);
  const fsMkdir = fs.mkdirSync;
  const fsUnlink = fs.unlinkSync;
  let denyCleanup = false;
  let temporary;
  t.mock.method(fs, 'mkdirSync', (name, ...args) => {
    if (name === installExports || fallbackDirs.includes(name)) throw fileError('EACCES');
    return fsMkdir(name, ...args);
  });
  t.mock.method(fs, 'renameSync', (from, to) => {
    assert.equal(to, target);
    temporary = from;
    const content = fs.readFileSync(from, 'utf8');
    assert(content.startsWith('<html>' + originalBody) && content.endsWith('</body></html>'), '替换发生前临时文件应完整');
    throw fileError('EPERM');
  });
  t.mock.method(fs, 'unlinkSync', name => {
    if (denyCleanup && name === temporary) throw fileError('EBUSY');
    return fsUnlink(name);
  });
  const failed = await saveAs();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'EPERM');
  assert.deepEqual(fs.readFileSync(target), oldTarget);
  assert(!fs.existsSync(temporary), '替换失败后应清理临时文件');
  denyCleanup = true;
  const uncleaned = await saveAs();
  assert.equal(uncleaned.code, 'EPERM');
  assert.deepEqual(fs.readFileSync(target), oldTarget);
  assert(fs.existsSync(temporary));
  assert(fs.readFileSync(path.join(paths.userData, 'editor.log'), 'utf8').includes('EBUSY'), '日志应记录清理失败');
  fsUnlink(temporary);
});

test('同名备用文件全部已存在时连续回退，每次保存新文件并跳过不可写目录', async t => {
  fs.writeFileSync(target, oldTarget);
  fallbackDirs.forEach(dir => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fallbackFile(dir), '保留 ' + dir);
  });
  const fsOpen = fs.openSync;
  const fsWrite = fs.writeFileSync;
  const fsMkdir = fs.mkdirSync;
  let denyAll = false;
  t.mock.method(fs, 'mkdirSync', (name, ...args) => {
    if (name === chosenDir || name === installExports || (denyAll && fallbackDirs.includes(name))) throw fileError('EACCES');
    return fsMkdir(name, ...args);
  });
  const checkDenied = name => {
    if (typeof name === 'string' && path.dirname(name) === fallbackDirs[0] && name !== fallbackFile(fallbackDirs[0])) {
      throw fileError('EACCES');
    }
  };
  t.mock.method(fs, 'openSync', (name, ...args) => { checkDenied(name); return fsOpen(name, ...args); });
  t.mock.method(fs, 'writeFileSync', (name, ...args) => { checkDenied(name); return fsWrite(name, ...args); });
  const first = await saveAs();
  const second = await saveAs();
  assert(first.ok && second.ok, '同名文件占满各备用目录时仍能保存');
  assert.notEqual(first.path, second.path);
  for (const result of [first, second]) {
    assert.equal(path.dirname(result.path), fallbackDirs[1], '应跳过拒绝新文件的第一个备用目录');
    assert.equal(path.extname(result.path), '.htm');
    assert.equal(result.revision, revision(fs.readFileSync(result.path, 'utf8')));
  }
  fallbackDirs.forEach(dir => assert.equal(fs.readFileSync(fallbackFile(dir), 'utf8'), '保留 ' + dir));
  denyAll = true;
  const failed = await saveAs();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'EACCES');
  assert.deepEqual(fs.readFileSync(target), oldTarget);
});
