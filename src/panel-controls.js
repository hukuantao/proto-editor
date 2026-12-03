/* 页签、属性分组和画布辅助线入口。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEPanelControls = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function init(options) {
    var doc = options.document, win = doc.defaultView;
    // 页签共享键盘操作，支持左栏的三个面板。
    function tabs(buttons, panels, onShow) {
      if (buttons.some(function (button) { return !button; }) || panels.some(function (panel) { return !panel; })) return null;
      function show(index) {
        panels.forEach(function (panel, i) { panel.hidden = i !== index; });
        buttons.forEach(function (button, i) {
          button.setAttribute('aria-selected', String(i === index));
          button.tabIndex = i === index ? 0 : -1;
        });
        if (onShow) onShow(index);
      }
      buttons.forEach(function (button, index) {
        button.addEventListener('click', function () { show(index); });
        button.addEventListener('keydown', function (event) {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) < 0) return;
          event.preventDefault();
          var next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
            (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
          show(next); buttons[next].focus();
        });
      });
      show(0);
      return show;
    }
    var inspectorButtons = [doc.getElementById('inspector-tab-design'), doc.getElementById('inspector-tab-interaction')];
    var inspectorPanels = [doc.getElementById('inspector-design'), doc.getElementById('inspector-interaction')];
    if (doc.getElementById('inspector-tab-ai') && doc.getElementById('inspector-ai')) {
      inspectorButtons.push(doc.getElementById('inspector-tab-ai')); inspectorPanels.push(doc.getElementById('inspector-ai'));
    }
    // AI 页签不依赖选中元件，切到 AI 时隐藏「未选中」提示与元件属性区。
    tabs(inspectorButtons, inspectorPanels, function (index) {
      var inspector = doc.querySelector('.inspector');
      if (inspector) inspector.classList.toggle('ai-active', !!inspectorButtons[index] && inspectorButtons[index].id === 'inspector-tab-ai');
    });
    var sidebarButtons = [doc.getElementById('sidebar-tab-components'), doc.getElementById('sidebar-tab-layers')];
    var sidebarPanels = [doc.getElementById('sidebar-components'), doc.getElementById('layers-panel')];
    if (doc.getElementById('sidebar-tab-history') && doc.getElementById('change-history')) {
      sidebarButtons.push(doc.getElementById('sidebar-tab-history')); sidebarPanels.push(doc.getElementById('change-history'));
    }
    if (doc.getElementById('sidebar-tab-pages') && doc.getElementById('pages-panel')) {
      sidebarButtons.push(doc.getElementById('sidebar-tab-pages')); sidebarPanels.push(doc.getElementById('pages-panel'));
    }
    var showSidebar = tabs(sidebarButtons, sidebarPanels);
    var key = 'proto-editor-inspector-sections-v1', saved = {};
    try { saved = JSON.parse(win.localStorage.getItem(key) || '{}') || {}; } catch (e) { saved = {}; }
    if (typeof saved !== 'object' || Array.isArray(saved)) saved = {};
    Array.prototype.forEach.call(doc.querySelectorAll('[data-inspector-section]'), function (section) {
      var name = section.getAttribute('data-inspector-section');
      if (typeof saved[name] === 'boolean') section.open = saved[name];
      section.addEventListener('toggle', function () {
        saved[name] = section.open;
        try { win.localStorage.setItem(key, JSON.stringify(saved)); } catch (e) { /* 保留本次会话状态。 */ }
      });
    });
    var button = doc.getElementById('guide-visibility-toggle'), visible = doc.getElementById('guide-visible');
    function sync() { if (button && visible) { button.setAttribute('aria-pressed', String(visible.checked)); button.title = visible.checked ? '隐藏辅助线' : '显示辅助线'; } }
    if (button && visible) {
      button.addEventListener('click', function () { visible.click(); sync(); });
      visible.addEventListener('change', sync); sync();
    }
    return { syncGuide: sync, showSidebar: showSidebar };
  }
  return { init: init };
});
