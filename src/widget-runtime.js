/* 编辑器内置组件的最小运行时。所有事件均限定在 data-pe-widget 内，不接管原有原型。 */
(function () {
  'use strict';
  if (window.__PE_WIDGET_RUNTIME_READY__) return;
  window.__PE_WIDGET_RUNTIME_READY__ = true;
  var doc = document, initialized = new WeakSet();
  function roots(node) {
    if (!node || node.nodeType !== 1) return [];
    var result = node.hasAttribute('data-pe-widget') ? [node] : [];
    return result.concat(Array.prototype.slice.call(node.querySelectorAll('[data-pe-widget]')));
  }
  function owned(node) {
    if (!node || node.nodeType !== 1) return null;
    var root = node.closest('[data-pe-widget]');
    if (!root) return null;
    var type = root.getAttribute('data-pe-widget');
    return root.getAttribute('data-pe-kind') === type ? root : null;
  }
  function positive(value, fallback, max) {
    var number = Number(value);
    return Number.isInteger(number) && number > 0 ? Math.min(number, max) : fallback;
  }
  function query(root) {
    var input = root.querySelector('[data-pe-query]');
    return input ? input.value.trim().toLocaleLowerCase() : '';
  }
  function updatePages(root) {
    var type = root.getAttribute('data-pe-widget'), all = [], matches = [];
    var size = positive(root.getAttribute('data-pe-page-size'), 2, 1000);
    var total = positive(root.getAttribute('data-pe-total'), 1, 10000);
    if (type === 'table') {
      all = Array.prototype.slice.call(root.querySelectorAll('[data-pe-row]'));
      var needle = query(root);
      matches = all.filter(function (row) { return !needle || row.textContent.toLocaleLowerCase().indexOf(needle) >= 0; });
      total = Math.max(1, Math.ceil(matches.length / size));
    }
    var page = Math.min(total, positive(root.getAttribute('data-pe-page'), 1, 10000));
    root.setAttribute('data-pe-page', String(page));
    if (type === 'table') {
      var visible = new Set(matches.slice((page - 1) * size, page * size));
      all.forEach(function (row) { row.hidden = !visible.has(row); });
    }
    var label = root.querySelector('[data-pe-page-label]');
    if (label) label.textContent = page + ' / ' + total;
    var prev = root.querySelector('[data-pe-action="page-prev"]');
    var next = root.querySelector('[data-pe-action="page-next"]');
    if (prev) prev.disabled = page <= 1;
    if (next) next.disabled = page >= total;
  }
  function updateSearch(root) {
    var needle = query(root);
    Array.prototype.forEach.call(root.querySelectorAll('[data-pe-search-item]'), function (item) {
      item.hidden = !!needle && item.textContent.toLocaleLowerCase().indexOf(needle) < 0;
    });
  }
  function initialize(root) {
    if (initialized.has(root) || owned(root) !== root) return;
    initialized.add(root);
    var type = root.getAttribute('data-pe-widget');
    if (type === 'table' || type === 'pagination') updatePages(root);
    if (type === 'search') updateSearch(root);
  }
  function selectTab(root, button) {
    var selected = button.getAttribute('data-pe-tab');
    Array.prototype.forEach.call(root.querySelectorAll('[data-pe-tab]'), function (tab) {
      tab.setAttribute('aria-selected', tab.getAttribute('data-pe-tab') === selected ? 'true' : 'false');
    });
    Array.prototype.forEach.call(root.querySelectorAll('[data-pe-panel]'), function (panel) {
      panel.hidden = panel.getAttribute('data-pe-panel') !== selected;
    });
  }
  function toggle(root, panelSelector, triggerSelector, open) {
    var panel = root.querySelector(panelSelector), trigger = root.querySelector(triggerSelector);
    if (!panel) return;
    panel.hidden = !open;
    if (trigger) trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  doc.addEventListener('click', function (e) {
    var target = e.target && e.target.nodeType === 1 ? e.target.closest('[data-pe-action]') : null;
    var root = owned(target);
    if (!root || target.disabled) return;
    initialize(root);
    var type = root.getAttribute('data-pe-widget'), action = target.getAttribute('data-pe-action');
    if ((type === 'table' || type === 'pagination') && (action === 'page-next' || action === 'page-prev')) {
      var page = positive(root.getAttribute('data-pe-page'), 1, 10000);
      root.setAttribute('data-pe-page', String(Math.max(1, page + (action === 'page-next' ? 1 : -1))));
      updatePages(root);
    } else if (type === 'tabs' && action === 'select-tab') selectTab(root, target);
    else if (type === 'dialog' && (action === 'dialog-open' || action === 'dialog-close')) toggle(root, '[data-pe-dialog]', '[data-pe-action="dialog-open"]', action === 'dialog-open');
    else if (type === 'menu' && action === 'menu-toggle') {
      var panel = root.querySelector('[data-pe-menu]');
      if (panel) toggle(root, '[data-pe-menu]', '[data-pe-action="menu-toggle"]', panel.hidden);
    } else if (type === 'search' && action === 'search') updateSearch(root);
  });
  doc.addEventListener('input', function (e) {
    var root = owned(e.target);
    if (!root || !e.target.hasAttribute('data-pe-query')) return;
    initialize(root);
    var type = root.getAttribute('data-pe-widget');
    if (type === 'table') { root.setAttribute('data-pe-page', '1'); updatePages(root); }
    else if (type === 'search') updateSearch(root);
  });
  function init() {
    roots(doc.documentElement).forEach(initialize);
    new MutationObserver(function (records) {
      records.forEach(function (record) {
        Array.prototype.forEach.call(record.addedNodes, function (node) { roots(node).forEach(initialize); });
      });
    }).observe(doc.documentElement, { childList: true, subtree: true });
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
