/* 自定义组件持久化，按快捷键配置的目录顺序回退。 */
'use strict';
var fs = require('fs'), path = require('path'), crypto = require('crypto');
module.exports = function (ipcMain, app, programDir) {
  var memory = [], lastSavedAt = 0;
  function paths() {
    var result = [];
    try { result.push(path.join(app.getPath('userData'), 'components.json')); } catch (e) {}
    try { result.push(path.join(app.getPath('documents'), 'proto-editor-components.json')); } catch (e) {}
    try { result.push(path.join(app.getPath('temp'), 'proto-editor-components.json')); } catch (e) {}
    try { result.push(path.join(programDir, 'components.json')); } catch (e) {}
    return result;
  }
  function load() {
    var best = null;
    paths().forEach(function (file) {
      try {
        var data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!data || !Array.isArray(data.components)) return;
        if (!best || (Number(data.savedAt) || 0) >= (Number(best.savedAt) || 0)) best = data;
      } catch (e) { /* 文件不存在或内容无效时检查下一个位置。 */ }
    });
    if (best) { memory = best.components; lastSavedAt = Math.max(lastSavedAt, Number(best.savedAt) || 0); }
    return memory.slice();
  }
  function persist(items) {
    var savedAt = Math.max(Date.now(), lastSavedAt + 1), content = JSON.stringify({ components: items, savedAt: savedAt }, null, 2);
    var targets = paths(), error = '';
    for (var i = 0; i < targets.length; i++) {
      try {
        fs.mkdirSync(path.dirname(targets[i]), { recursive: true });
        fs.writeFileSync(targets[i], content, 'utf8');
        memory = items.slice(); lastSavedAt = savedAt;
        return { ok: true, target: targets[i] };
      } catch (e) { error = String(e.message || e); }
    }
    return { ok: false, error: '组件保存失败：' + (error || '没有可写位置') };
  }
  function validText(value, max) { return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max; }
  ipcMain.handle('custom-components-list', async function () { return { ok: true, components: load() }; });
  ipcMain.handle('custom-component-save', async function (_event, input) {
    if (!input || !validText(input.name, 100) || !validText(input.category, 100) || !validText(input.html, 10000000)) return { ok: false, error: '请填写有效的组件名称、分类和内容' };
    var item = { id: crypto.randomBytes(16).toString('hex'), name: input.name.trim(), category: input.category.trim(), html: input.html };
    if (['http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg', 'http://www.w3.org/1998/Math/MathML'].indexOf(input.namespace) >= 0) item.namespace = input.namespace;
    var items = load(); items.push(item);
    var result = persist(items); if (result.ok) result.component = item; return result;
  });
  ipcMain.handle('custom-component-rename', async function (_event, input) {
    if (!input || !validText(input.id, 100) || !validText(input.name, 100) || !validText(input.category, 100)) return { ok: false, error: '请填写有效的组件名称和分类' };
    var found = false, items = load().map(function (item) {
      if (item.id !== input.id) return item;
      found = true; return Object.assign({}, item, { name: input.name.trim(), category: input.category.trim() });
    });
    if (!found) return { ok: false, error: '组件不存在，请刷新后重试' };
    return persist(items);
  });
  ipcMain.handle('custom-component-delete', async function (_event, id) {
    if (!validText(id, 100)) return { ok: false, error: '组件标识无效' };
    var items = load(), filtered = items.filter(function (item) { return item.id !== id; });
    if (filtered.length === items.length) return { ok: false, error: '组件不存在，请刷新后重试' };
    return persist(filtered);
  });
};
