/* 页签、属性分组和画布辅助线入口。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEPanelControls = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function init(options) {
    var doc = options.document, win = doc.defaultView;
    function tabs(firstButton, secondButton, firstPanel, secondPanel) {
      if (!firstButton || !secondButton || !firstPanel || !secondPanel) return;
      function show(first) {
        firstPanel.hidden = !first; secondPanel.hidden = first;
        firstButton.setAttribute('aria-selected', String(first));
        secondButton.setAttribute('aria-selected', String(!first));
        firstButton.tabIndex = first ? 0 : -1; secondButton.tabIndex = first ? -1 : 0;
      }
      firstButton.addEventListener('click', function () { show(true); });
      secondButton.addEventListener('click', function () { show(false); });
      [firstButton, secondButton].forEach(function (button, index) {
        button.addEventListener('keydown', function (event) {
          if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) < 0) return;
          event.preventDefault();
          var first = event.key === 'Home' ? true : event.key === 'End' ? false : index !== 0;
          show(first); (first ? firstButton : secondButton).focus();
        });
      });
      show(true);
    }
    tabs(doc.getElementById('inspector-tab-design'), doc.getElementById('inspector-tab-interaction'), doc.getElementById('inspector-design'), doc.getElementById('inspector-interaction'));
    tabs(doc.getElementById('sidebar-tab-components'), doc.getElementById('sidebar-tab-layers'), doc.getElementById('sidebar-components'), doc.getElementById('layers-panel'));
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
    return { syncGuide: sync };
  }
  return { init: init };
});
