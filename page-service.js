/* 同目录页面发现和路径校验。 */
'use strict';
const fs = require('fs');
const path = require('path');
module.exports = function (ipcMain, dependencies) {
  let active = '';
  function allowedName(name) { return /\.html?$/i.test(name) && !/^\.pe-preview-/i.test(name); }
  function samePath(a, b) { return dependencies.pathKey(a) === dependencies.pathKey(b); }
  function sourceDirectory(source) {
    if (typeof source !== 'string' || !active || !samePath(source, active)) throw new Error('当前原型已变化，请重试');
    // 相对资源以打开路径所在目录解析，文件链接的目标目录不影响页面列表。
    return fs.realpathSync(path.dirname(active));
  }
  ipcMain.handle('activate-page-document', async (event, source) => {
    if (typeof source !== 'string' || !dependencies.opened.has(dependencies.pathKey(source))) return false;
    active = path.resolve(source);
    return true;
  });
  ipcMain.handle('list-sibling-pages', async (event, source) => {
    try {
      const directory = sourceDirectory(source);
      const current = path.join(directory, path.basename(active));
      const pages = fs.readdirSync(directory, { withFileTypes: true }).filter(entry => {
        if (!allowedName(entry.name)) return false;
        if (entry.isFile()) return true;
        if (!entry.isSymbolicLink()) return false;
        const candidate = path.join(directory, entry.name);
        // 当前文件由用户打开，其他符号链接仍需限制在当前目录内。
        if (samePath(candidate, current)) return true;
        try {
          const real = fs.realpathSync(candidate);
          return samePath(path.dirname(real), directory) && fs.statSync(real).isFile();
        } catch (e) { return false; }
      }).map(entry => ({
        name: entry.name, path: path.join(directory, entry.name), href: encodeURIComponent(entry.name)
      })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
      return { ok: true, pages: pages, current: current };
    } catch (e) { return { ok: false, error: '读取页面列表失败：' + e.message }; }
  });
  ipcMain.handle('open-sibling-page', async (event, payload) => {
    try {
      const source = payload && payload.source, target = payload && payload.target;
      const directory = sourceDirectory(source);
      if (typeof target !== 'string' || !allowedName(path.basename(target))) throw new Error('页面路径无效');
      const real = fs.realpathSync(target);
      if (!samePath(path.dirname(real), directory) || !fs.statSync(real).isFile()) throw new Error('只能打开当前原型目录内的页面');
      const result = dependencies.readDocument(real);
      dependencies.opened.add(dependencies.pathKey(real));
      dependencies.pushRecent(real);
      return result;
    } catch (e) { return { ok: false, error: '打开页面失败：' + e.message }; }
  });
};
