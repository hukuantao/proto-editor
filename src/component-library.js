/* 组件库只负责分类、过滤和交互，放置由编辑器宿主处理。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEComponentLibrary = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function createLibrary(options) {
    var doc = options.document, list = options.list, search = options.search;
    var components = options.components, collapsed = {}, active = null;
    function render() {
      var query = search.value.trim().toLowerCase(), groups = {};
      components.forEach(function (component, index) {
        if (query && (component.name + ' ' + component.category).toLowerCase().indexOf(query) < 0) return;
        var category = component.category || '其他';
        if (!groups[category]) groups[category] = [];
        groups[category].push({ component: component, index: index });
      });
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
          button.title = component.name + '：拖动到画布或点击后放置';
          button.draggable = true;
          button.setAttribute('data-icon', component.icon || '◇');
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
          grid.appendChild(button);
        });
        group.appendChild(grid);
        list.appendChild(group);
      });
    }
    search.addEventListener('input', render);
    render();
    return { clearActive: function () {
      active = null;
      list.querySelectorAll('.component.active').forEach(function (button) { button.classList.remove('active'); });
    } };
  }
  return { createLibrary: createLibrary };
});
