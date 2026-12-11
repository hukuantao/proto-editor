/* 组件库只负责分类、过滤和交互，放置由编辑器宿主处理。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEComponentLibrary = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  // 组件缩略图标：优先用 icons.js 的 SVG；图标名缺失时退回圆点，保持网格对齐。
  function makeIcon(name, size) {
    var icons = typeof window !== 'undefined' && window.PEIcons;
    if (!icons) return null;
    var svg = icons.create(name || 'circle', { size: size || 20, weight: 1.7 });
    if (svg) svg.setAttribute('class', 'component-icon');
    return svg;
  }
  function createLibrary(options) {
    var doc = options.document, list = options.list, search = options.search;
    var components = options.components, custom = [], collapsed = {}, active = null;
    function render() {
      var query = search.value.trim().toLowerCase(), groups = {};
      components.concat(custom).forEach(function (component, index) {
        if (query && (component.name + ' ' + component.category).toLowerCase().indexOf(query) < 0) return;
        var category = component.custom ? '我的组件' : (component.category || '其他');
        if (!groups[category]) groups[category] = [];
        groups[category].push({ component: component, index: index });
      });
      if (!query && options.onRename && options.onDelete && !groups['我的组件']) groups['我的组件'] = [];
      list.replaceChildren();
      if (!Object.keys(groups).length) {
        var empty = doc.createElement('p');
        empty.className = 'component-empty';
        empty.textContent = '没有找到匹配的组件';
        list.appendChild(empty);
        return;
      }
      Object.keys(groups).forEach(function (category) {
        var group = doc.createElement('section');
        group.className = 'component-group';
        var heading = doc.createElement('button');
        heading.type = 'button';
        heading.className = 'component-group-title';
        var expanded = query || !collapsed[category];
        heading.textContent = (expanded ? '▾ ' : '▸ ') + category + ' (' + groups[category].length + ')';
        heading.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        heading.addEventListener('click', function () { collapsed[category] = !collapsed[category]; render(); });
        group.appendChild(heading);
        var grid = doc.createElement('div');
        grid.className = 'component-grid';
        grid.hidden = !expanded;
        groups[category].forEach(function (item) {
          var component = item.component, button = doc.createElement('button'), dragging = false, dragToken = null;
          button.type = 'button';
          button.className = 'component' + (active === component ? ' active' : '');
          button.textContent = component.name;
          button.title = component.name + (component.custom ? ' · ' + component.category + '（样式来自当前原型）' : '') + '：拖动到画布或点击后放置';
          button.draggable = true;
          var icon = makeIcon(component.icon);
          if (icon) button.appendChild(icon);
          button.setAttribute('data-component-index', item.index);
          button.addEventListener('click', function () {
            if (dragging) return;
            if (options.onActivate(component) !== false) { active = component; render(); }
          });
          button.addEventListener('dragstart', function (event) {
            dragging = true;
            dragToken = options.onDragStart(component, event);
            if (dragToken === false) { dragging = false; event.preventDefault(); }
          });
          button.addEventListener('dragend', function (event) {
            if (options.onDragEnd) options.onDragEnd(component, event, dragToken);
            setTimeout(function () { dragging = false; }, 0);
          });
          if (component.custom) {
            var card = doc.createElement('div'); card.className = 'custom-component-card'; card.setAttribute('data-custom-id', component.id);
            card.appendChild(button);
            var categoryLabel = doc.createElement('small'); categoryLabel.textContent = component.category; categoryLabel.title = '样式来自当前原型'; card.appendChild(categoryLabel);
            var actions = doc.createElement('div'); actions.className = 'custom-component-actions';
            [['rename', '重命名', options.onRename], ['delete', '删除', options.onDelete]].forEach(function (entry) {
              var control = doc.createElement('button'); control.type = 'button'; control.textContent = entry[1]; control.setAttribute('data-custom-action', entry[0]);
              control.addEventListener('click', function () { if (entry[2]) entry[2](component); }); actions.appendChild(control);
            });
            card.appendChild(actions); grid.appendChild(card);
          } else grid.appendChild(button);
        });
        if (category === '我的组件' && !groups[category].length) { var note = doc.createElement('p'); note.className = 'component-empty'; note.textContent = '暂无自定义组件'; grid.appendChild(note); }
        group.appendChild(grid);
        list.appendChild(group);
      });
    }
    search.addEventListener('input', render);
    render();
    return { setCustom: function (items) {
      custom = (Array.isArray(items) ? items : []).filter(function (item) { return item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.category === 'string' && typeof item.html === 'string'; }).map(function (item) { return Object.assign({}, item, { custom: true }); });
      render();
    }, clearActive: function () {
      active = null;
      list.querySelectorAll('.component.active').forEach(function (button) { button.classList.remove('active'); });
    } };
  }
  return { createLibrary: createLibrary };
});
