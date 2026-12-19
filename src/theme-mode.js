/* 编辑器外观主题（浅色 / 深色）：写入 data-theme 并持久化。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEThemeMode = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var KEY = 'proto-editor-theme-v1';

  function normalize(value) { return value === 'dark' ? 'dark' : 'light'; }

  function create(options) {
    options = options || {};
    var doc = options.document;
    var win = doc && doc.defaultView ? doc.defaultView : (typeof window !== 'undefined' ? window : null);
    var button = options.button || null;
    var storage = options.storage !== undefined ? options.storage : (win && win.localStorage);
    var current = 'light';

    function readStored() {
      try { return storage && storage.getItem(KEY); } catch (e) { return null; }
    }
    function systemDark() {
      try { return !!(win && win.matchMedia && win.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { return false; }
    }
    function paint() {
      if (!doc) return;
      doc.documentElement.setAttribute('data-theme', current);
      if (button) {
        button.setAttribute('aria-pressed', current === 'dark' ? 'true' : 'false');
        button.title = current === 'dark' ? '切换到浅色外观' : '切换到深色外观';
        button.setAttribute('aria-label', button.title);
        var label = button.querySelector('[data-theme-label]');
        if (label) label.textContent = current === 'dark' ? '浅色' : '深色';
      }
    }
    function apply(value, persist) {
      current = normalize(value);
      if (persist !== false) {
        try { if (storage) storage.setItem(KEY, current); } catch (e) { /* 存储不可用时仅本次生效。 */ }
      }
      paint();
      return current;
    }
    function init() {
      var stored = readStored();
      current = normalize(stored || (systemDark() ? 'dark' : 'light'));
      paint();
      if (button) button.addEventListener('click', function () { apply(current === 'dark' ? 'light' : 'dark'); });
      return current;
    }
    function toggle() { return apply(current === 'dark' ? 'light' : 'dark'); }
    return { init: init, get: function () { return current; }, set: function (value) { return apply(value); }, toggle: toggle };
  }

  return { create: create, KEY: KEY };
});
