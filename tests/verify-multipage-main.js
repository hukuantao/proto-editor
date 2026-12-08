const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const base = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pe-pages-'));
const inside = path.join(base, 'pages'); fs.mkdirSync(inside);
const first = path.join(inside, '首页.html'), second = path.join(inside, '二 #页.html'), third = path.join(inside, 'three.HTML');
const htm = path.join(inside, 'four.HTM'), preview = path.join(inside, '.pe-preview-temp.htm');
[first, second, third, htm, preview, path.join(inside, 'old.html.bak')].forEach(file => fs.writeFileSync(file, '<html><body></body></html>'));
const outside = path.join(base, 'outside.htm'); fs.writeFileSync(outside, '<html></html>');
const linkedSource = path.join(inside, 'linked.html'), linkedEscape = path.join(inside, 'escape.htm');
let selected = first;
const handlers = {};
const electron = {app: {whenReady: () => new Promise(() => {}), on() {}, getPath: () => base}, BrowserWindow: class {}, ipcMain: { handle(name, fn) { handlers[name] = fn; } }, dialog: {showOpenDialog: async () => ({canceled:false,filePaths:[selected]})}};
const load = Module._load; Module._load = function (name) { return name === 'electron' ? electron : load.apply(this, arguments); };
require('../main'); Module._load = load;
(async function () {
  await handlers['open-file']();
  assert(await handlers['activate-page-document'](null, first));
  const listed = await handlers['list-sibling-pages'](null, first);
  assert.deepStrictEqual(listed.pages.map(p => p.name).sort(), ['four.HTM', 'three.HTML', '二 #页.html', '首页.html'].sort());
  assert.strictEqual(listed.pages.find(p => p.path === second).href, encodeURIComponent('二 #页.html'));
  assert((await handlers['open-sibling-page'](null, { source: first, target: second })).ok);
  assert((await handlers['open-sibling-page'](null, { source: first, target: htm })).ok);
  assert(!(await handlers['open-sibling-page'](null, { source: first, target: outside })).ok);
  assert(!(await handlers['open-sibling-page'](null, { source: first, target: preview })).ok);
  assert(!(await handlers['list-sibling-pages'](null, outside)).ok);
  assert(await handlers['activate-page-document'](null, second));
  assert(!(await handlers['list-sibling-pages'](null, first)).ok, '旧原型不能继续读取目录');
  assert(!(await handlers['open-sibling-page'](null, { source: first, target: third })).ok, '旧原型不能打开页面');
  assert((await handlers['list-sibling-pages'](null, second)).ok, '当前原型目录仍可读取');
  // 模拟文件符号链接，避免依赖 Windows 创建符号链接的管理员权限。
  fs.writeFileSync(linkedSource, '<html></html>'); fs.writeFileSync(linkedEscape, '<html></html>');
  selected = linkedSource;
  await handlers['open-file']();
  assert(await handlers['activate-page-document'](null, linkedSource));
  const realpath = fs.realpathSync, readdir = fs.readdirSync;
  fs.readdirSync = function (value, ...args) {
    const entries = readdir.call(this, value, ...args);
    if (value !== inside || !args[0] || !args[0].withFileTypes) return entries;
    return entries.map(entry => [path.basename(linkedSource), path.basename(linkedEscape)].includes(entry.name)
      ? { name: entry.name, isFile: () => false, isSymbolicLink: () => true } : entry);
  };
  fs.realpathSync = function (value, ...args) {
    if (value === linkedSource || value === linkedEscape) return outside;
    return realpath.call(this, value, ...args);
  };
  try {
    const links = await handlers['list-sibling-pages'](null, linkedSource);
    assert(links.ok && links.pages.some(p => p.path === second), '页面列表使用链接所在目录');
    assert(!links.pages.some(p => p.path === outside), '不使用链接目标所在目录');
    assert(links.pages.some(p => p.path === linkedSource), '当前链接在页面列表中显示');
    assert.strictEqual(links.current, linkedSource, '当前页保持用户打开的路径');
    assert(!links.pages.some(p => p.path === linkedEscape), '不显示指向目录外的其他链接');
    assert((await handlers['open-sibling-page'](null, { source: linkedSource, target: second })).ok, '可切换到链接所在目录的页面');
    assert(!(await handlers['open-sibling-page'](null, { source: linkedSource, target: linkedEscape })).ok, '拒绝通过符号链接访问目录外的页面');
  } finally { fs.realpathSync = realpath; fs.readdirSync = readdir; }
  console.log('同目录页面列表、相对链接和路径限制通过');
})().catch(err => { console.error(err); process.exitCode = 1; });
