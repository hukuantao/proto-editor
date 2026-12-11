/* 宿主侧元件右键菜单。动作统一交由编辑器命令处理。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEContextMenu = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function create(options) {
    var doc = options.document, win = doc.defaultView;
    var root = doc.createElement('div');
    root.id = 'pe-context-menu'; root.className = 'pe-context-menu'; root.hidden = true;
    root.setAttribute('role', 'menu'); root.setAttribute('aria-label', '元件操作');
    var items = [
      ['copy', '复制', 'copy'], ['paste', '粘贴', 'paste'], ['duplicate', '复制并粘贴', 'copy'],
      ['up', '上移一层', 'arrowUp'], ['down', '下移一层', 'arrowDown'], ['front', '置于顶层', 'arrowUp'], ['back', '置于底层', 'arrowDown'],
      ['copy-style', '复制样式', 'copy'], ['paste-style', '粘贴样式', 'paste'], ['save-component', '存为组件', 'component'], ['delete', '删除', 'trash']
    ];
    items.forEach(function (item) {
      var button = doc.createElement('button');
      button.type = 'button'; button.setAttribute('role', 'menuitem');
      button.setAttribute('data-action', item[0]);
      if (win.PEIcons && win.PEIcons.create) button.appendChild(win.PEIcons.create(item[2], { size: 15 }));
      var label = doc.createElement('span'); label.textContent = item[1]; button.appendChild(label);
      button.addEventListener('click', function (e) {
        e.stopPropagation(); root.hidden = true; options.onAction(item[0]);
      });
      root.appendChild(button);
    });
    doc.body.appendChild(root);
    function hide() { root.hidden = true; }
    doc.addEventListener('mousedown', function (e) { if (!root.contains(e.target)) hide(); }, true);
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') hide(); }, true);
    win.addEventListener('resize', hide);
    win.addEventListener('blur', hide);
    return {
      show: function (point, view, zoom) {
        if (!point || !view || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
        var rect = view.getBoundingClientRect(), scale = Number(zoom) || 1;
        root.hidden = false;
        var maxX = Math.max(0, win.innerWidth - (root.offsetWidth || 170));
        var maxY = Math.max(0, win.innerHeight - (root.offsetHeight || 300));
        root.style.left = Math.max(0, Math.min(maxX, rect.left + point.x * scale)) + 'px';
        root.style.top = Math.max(0, Math.min(maxY, rect.top + point.y * scale)) + 'px';
      },
      hide: hide
    };
  }
  return { create: create };
});
