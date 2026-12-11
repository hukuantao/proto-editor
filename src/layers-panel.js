/* 图层树仅维护编辑器工作区状态，避免把锁定、隐藏和别名写入原型。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PELayers = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function create(options) {
    var doc = options.document, win = doc.defaultView, list = doc.getElementById('layers-list');
    var search = doc.getElementById('layers-search'), state = Object.create(null), items = [], selected = '', path = '', cache = Object.create(null), groups = [], groupCache = Object.create(null);
    function key(value) { return 'proto-editor-layers-v1:' + String(value || '').replace(/\\/g, '/').toLowerCase(); }
    function persist() {
      if (!path) return;
      var k = key(path), raw = JSON.stringify(state), groupRaw = JSON.stringify(groups); cache[k] = raw; groupCache[k] = groupRaw;
      try { win.localStorage.setItem(k, raw); win.localStorage.setItem(k + ':groups', groupRaw); }
      catch (e) { options.status('图层设置无法持久化，本次运行内仍可使用'); }
    }
    function entry(selector) { return state[selector] || { name: '', locked: false, hidden: false }; }
    function update(selector, changes) {
      if (!path) return;
      var next = Object.assign({}, entry(selector), changes);
      if (!next.name && !next.locked && !next.hidden) delete state[selector];
      else state[selector] = next;
      persist(); options.send({ cmd: 'layers-state', state: state }); render();
    }
    /* 图标按钮：label 为文字标签，icon 为 icons.js 图标名（缺省时按文字渲染）。 */
    function action(label, title, fn, icon) {
      var button = doc.createElement('button'); button.type = 'button'; button.title = title; button.setAttribute('aria-label', title);
      var icons = win && win.PEIcons;
      if (icon && icons) { button.classList.add('layer-icon-action'); button.appendChild(icons.create(icon, { size: 14, weight: 1.7 })); }
      else button.textContent = label;
      button.addEventListener('click', function (e) { e.stopPropagation(); fn(); });
      return button;
    }
    function render() {
      var q = search.value.trim().toLowerCase(), fragment = doc.createDocumentFragment(), count = 0;
      var groupList = doc.getElementById('layers-groups');
      groupList.replaceChildren();
      groups.forEach(function (group) {
        if (q && group.name.toLowerCase().indexOf(q) < 0) return;
        var row = doc.createElement('div'); row.className = 'layer-group-row';
        var selectGroup = action(group.name + ' (' + group.members.length + ')' + (group.invalid ? ' · 已失效' : ''), '选择分组：' + group.name, function () { options.selectGroup(group.id); });
        selectGroup.className = 'layer-group-name'; row.appendChild(selectGroup);
        row.appendChild(action('重命名', '重命名分组', function () {
          var name = win.prompt('请输入分组名称：', group.name);
          if (name === null || !name.trim()) return;
          groups = groups.map(function (g) { return g.id === group.id ? Object.assign({}, g, { name: name.trim().slice(0, 120) }) : g; });
          persist(); options.send({ cmd: 'layers-groups', groups: groups }); render();
        }));
        row.appendChild(action('解组', '取消分组', function () {
          groups = groups.filter(function (g) { return g.id !== group.id; });
          persist(); options.send({ cmd: 'layers-groups', groups: groups }); render();
        }));
        groupList.appendChild(row);
      });
      items.forEach(function (item) {
        var data = entry(item.selector), label = data.name || item.label || item.selector;
        if (q && (label + ' ' + item.selector).toLowerCase().indexOf(q) < 0) return;
        count++;
        var row = doc.createElement('div'); row.className = 'layer-row' + (selected === item.selector || item.selected ? ' selected' : ''); row.setAttribute('role', 'treeitem'); row.setAttribute('aria-level', String(item.depth + 1));
        var name = doc.createElement('button'); name.type = 'button'; name.className = 'layer-name'; name.style.paddingLeft = (5 + Math.min(item.depth, 7) * 9) + 'px'; name.textContent = label; name.title = item.selector;
        name.addEventListener('click', function () { options.select(item.selector); }); row.appendChild(name);
        row.appendChild(action('重命名', '重命名图层（仅编辑器）', function () {
          var value = win.prompt('请输入图层名称，留空恢复默认名称：', data.name || '');
          if (value !== null) update(item.selector, { name: value.trim().slice(0, 120) });
        }));
        row.appendChild(action(data.locked ? '解锁' : '锁定', data.locked ? '解锁图层' : '锁定图层', function () { update(item.selector, { locked: !data.locked }); }, data.locked ? 'unlock' : 'lock'));
        row.appendChild(action(data.hidden ? '显示' : '隐藏', data.hidden ? '显示图层' : '在编辑画布隐藏图层', function () { update(item.selector, { hidden: !data.hidden }); }, data.hidden ? 'eyeOff' : 'eye'));
        row.appendChild(action('上移', '向上移动一层', function () { options.move(item.selector, 'up'); }, 'arrowUp'));
        row.appendChild(action('下移', '向下移动一层', function () { options.move(item.selector, 'down'); }, 'arrowDown'));
        fragment.appendChild(row);
      });
      list.replaceChildren(fragment);
      if (!count) { var empty = doc.createElement('p'); empty.className = 'layers-empty'; empty.textContent = q ? '没有找到图层' : '打开原型后显示元件结构'; list.appendChild(empty); }
    }
    search.addEventListener('input', render);
    doc.getElementById('layers-refresh').addEventListener('click', function () { options.send({ cmd: 'layers-request' }); });
    doc.getElementById('layers-group-create').addEventListener('click', function () { if (path) options.captureGroup(); else options.status('请先打开原型文件'); });
    render();
    return {
      restore: function (value) {
        path = value || ''; selected = ''; items = []; state = Object.create(null); groups = [];
        var raw = cache[key(path)], groupRaw = groupCache[key(path)];
        try { raw = raw || win.localStorage.getItem(key(path)); groupRaw = groupRaw || win.localStorage.getItem(key(path) + ':groups'); } catch (e) { options.status('图层设置无法持久化，本次运行内仍可使用'); }
        try { var parsed = raw ? JSON.parse(raw) : {}; Object.keys(parsed || {}).forEach(function (selector) { state[selector] = parsed[selector]; }); } catch (e) { state = Object.create(null); }
        try { var storedGroups = groupRaw ? JSON.parse(groupRaw) : []; groups = Array.isArray(storedGroups) ? storedGroups.filter(function (g) { return g && typeof g.id === 'string' && typeof g.name === 'string' && Array.isArray(g.members) && g.members.length >= 2; }).slice(0, 200) : []; } catch (e) { groups = []; }
        render();
      },
      sync: function () { options.send({ cmd: 'layers-state', state: state }); options.send({ cmd: 'layers-groups', groups: groups }); options.send({ cmd: 'layers-request' }); },
      addGroup: function (members) {
        if (!Array.isArray(members) || members.length < 2) { options.status('请先选中至少两个元件再成组'); return; }
        groups = groups.concat([{ id: 'group-' + Date.now().toString(36) + Math.random().toString(36).slice(2), name: '分组 ' + (groups.length + 1), members: members.slice() }]);
        persist(); options.send({ cmd: 'layers-groups', groups: groups }); render();
      },
      setGroups: function (data) { groups = Array.isArray(data) ? data : []; persist(); render(); },
      setItems: function (data) { items = Array.isArray(data) ? data : []; render(); },
      setState: function (data) { state = Object.assign(Object.create(null), data || {}); persist(); render(); },
      setSelection: function (info) { selected = info && info.selector || ''; render(); },
      transfer: function (value) { path = value || ''; persist(); }
    };
  }
  return { create: create };
});
