/* 编辑选中元件的多条交互及顺序动作。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEInteractionControls = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function safeLink(value, base) {
    if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f\\]/.test(value)) return false;
    value = value.trim();
    if (value.indexOf('//') === 0) return false;
    var scheme = value.match(/^([a-z][a-z0-9+.-]*):/i);
    if (scheme && !/^https?$/i.test(scheme[1])) return false;
    try { new URL(value, base); return true; } catch (e) { return false; }
  }
  function create(options) {
    var doc = options.document, selected = null, interactions = [], interactionIndex = 0, actionIndex = 0, picking = null;
    function el(id) { return doc.getElementById(id); }
    var trigger = el('interaction-trigger'), action = el('interaction-action'), target = el('interaction-target');
    var value = el('interaction-value'), delay = el('interaction-delay');
    var triggerNames = { click: '点击', mouseenter: '鼠标移入', mouseleave: '鼠标移出' };
    var actionNames = { navigate: '打开链接', show: '显示元件', hide: '隐藏元件', toggle: '切换显隐', text: '修改文字', delay: '延时', 'dialog-open': '打开弹窗', 'dialog-close': '关闭弹窗' };
    function currentInteraction() { return interactions[interactionIndex] || null; }
    function currentAction() { var entry = currentInteraction(); return entry && entry.actions[actionIndex] || null; }
    // 把错误放在字段旁，同时保留状态栏提示。
    function fieldError(input, message) {
      var id = input.id + '-error', hint = doc.getElementById(id);
      if (!hint && message) {
        hint = doc.createElement('small'); hint.id = id; hint.className = 'field-error';
        hint.setAttribute('role', 'status'); input.parentNode.insertBefore(hint, input.nextSibling);
      }
      if (hint) { hint.textContent = message || ''; hint.hidden = !message; }
      var described = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (item) { return item && item !== id; });
      if (message) { described.push(id); input.setAttribute('aria-invalid', 'true'); }
      else input.removeAttribute('aria-invalid');
      if (described.length) input.setAttribute('aria-describedby', described.join(' ')); else input.removeAttribute('aria-describedby');
    }
    function clearErrors() { [target, value, delay].forEach(function (input) { fieldError(input, ''); }); }
    function syncForm() {
      var entry = currentInteraction(), item = currentAction();
      if (!entry) return;
      entry.trigger = trigger.value;
      if (!item) return;
      item.type = action.value;
      item.target = target.value;
      item.value = value.value;
      item.ms = delay.value;
    }
    function updateFields() {
      var entry = currentInteraction(), item = currentAction(), type = item ? action.value : '';
      el('interaction-target-fields').hidden = !item || type === 'navigate' || type === 'delay';
      el('interaction-value-field').hidden = !item || (type !== 'navigate' && type !== 'text');
      el('interaction-delay-field').hidden = !item || type !== 'delay';
      el('interaction-value-label').textContent = type === 'navigate' ? '跳转地址' : '新文字';
      value.placeholder = type === 'navigate' ? '相对路径、#锚点或 https:// 链接' : '点击后显示的文字';
      target.placeholder = type === 'dialog-open' || type === 'dialog-close' ? '选择弹窗组件或输入选择器' : '选择元件或输入选择器';
      if (el('interaction-pages')) el('interaction-pages').hidden = type !== 'navigate';
      trigger.disabled = !entry; action.disabled = !item;
      ['interaction-up', 'interaction-down', 'interaction-delete', 'interaction-action-add'].forEach(function (id) { el(id).disabled = !entry; });
      ['interaction-action-up', 'interaction-action-down', 'interaction-action-delete'].forEach(function (id) { el(id).disabled = !item; });
      el('interaction-up').disabled = !entry || interactionIndex === 0;
      el('interaction-down').disabled = !entry || interactionIndex === interactions.length - 1;
      el('interaction-action-up').disabled = !item || actionIndex === 0;
      el('interaction-action-down').disabled = !item || actionIndex === entry.actions.length - 1;
    }
    function renderList(container, items, index, names, prefix, onSelect) {
      container.replaceChildren();
      items.forEach(function (item, i) {
        var button = doc.createElement('button'); button.type = 'button'; button.id = prefix + i;
        var label = names[item.trigger || item.type] || '未知类型';
        if (item.trigger) label += ' · ' + item.actions.length + ' 个动作';
        else if (item.target) label += ' · ' + item.target;
        else if (item.type === 'navigate' && item.value) label += ' · ' + item.value;
        else if (item.type === 'delay' && item.ms != null) label += ' · ' + item.ms + ' 毫秒';
        button.textContent = label;
        button.setAttribute('aria-pressed', String(i === index));
        button.addEventListener('click', function () { syncForm(); onSelect(i); render(); });
        container.appendChild(button);
      });
    }
    function render() {
      var entry = currentInteraction(), item = currentAction();
      trigger.value = entry ? entry.trigger : 'click';
      action.value = item && actionNames[item.type] ? item.type : 'navigate';
      target.value = item && item.target || ''; value.value = item && item.value || '';
      delay.value = item && item.ms != null ? String(item.ms) : '0';
      renderList(el('interaction-list'), interactions, interactionIndex, triggerNames, 'interaction-select-', function (i) { interactionIndex = i; actionIndex = 0; });
      renderList(el('interaction-actions'), entry ? entry.actions : [], actionIndex, actionNames, 'interaction-action-select-', function (i) { actionIndex = i; });
      clearErrors(); updateFields();
    }
    function move(items, from, to) {
      if (to < 0 || to >= items.length) return from;
      var item = items.splice(from, 1)[0]; items.splice(to, 0, item); return to;
    }
    function defaultAction() { return { type: 'navigate', value: '' }; }
    function defaultInteraction() { return { trigger: 'click', actions: [defaultAction()] }; }
    function updateValue() {
      syncForm();
      if (target.getAttribute('aria-invalid') === 'true' && target.value.trim()) fieldError(target, '');
      if (value.getAttribute('aria-invalid') === 'true' && (action.value !== 'navigate' || safeLink(value.value, doc.location.href))) fieldError(value, '');
      if (delay.getAttribute('aria-invalid') === 'true' && delay.value !== '' && Number.isInteger(Number(delay.value)) && Number(delay.value) >= 0 && Number(delay.value) <= 2147483647) fieldError(delay, '');
    }
    [target, value, delay].forEach(function (input) { input.addEventListener('input', updateValue); });
    trigger.addEventListener('change', function () { syncForm(); render(); });
    action.addEventListener('change', function () { syncForm(); render(); });
    el('interaction-add').addEventListener('click', function () { syncForm(); interactions.push(defaultInteraction()); interactionIndex = interactions.length - 1; actionIndex = 0; render(); });
    el('interaction-delete').addEventListener('click', function () { interactions.splice(interactionIndex, 1); interactionIndex = Math.max(0, Math.min(interactionIndex, interactions.length - 1)); actionIndex = 0; render(); });
    el('interaction-up').addEventListener('click', function () { syncForm(); interactionIndex = move(interactions, interactionIndex, interactionIndex - 1); render(); });
    el('interaction-down').addEventListener('click', function () { syncForm(); interactionIndex = move(interactions, interactionIndex, interactionIndex + 1); render(); });
    el('interaction-action-add').addEventListener('click', function () { syncForm(); var entry = currentInteraction(); if (!entry) return; entry.actions.push(defaultAction()); actionIndex = entry.actions.length - 1; render(); });
    el('interaction-action-delete').addEventListener('click', function () { var entry = currentInteraction(); if (!entry) return; entry.actions.splice(actionIndex, 1); actionIndex = Math.max(0, Math.min(actionIndex, entry.actions.length - 1)); render(); });
    el('interaction-action-up').addEventListener('click', function () { syncForm(); var entry = currentInteraction(); if (entry) actionIndex = move(entry.actions, actionIndex, actionIndex - 1); render(); });
    el('interaction-action-down').addEventListener('click', function () { syncForm(); var entry = currentInteraction(); if (entry) actionIndex = move(entry.actions, actionIndex, actionIndex + 1); render(); });
    el('interaction-pick-target').addEventListener('click', function () {
      if (!selected || !currentAction()) return;
      picking = { selector: selected.selector, action: currentAction() };
      options.send({ cmd: 'pick-interaction-target', actionType: currentAction().type });
    });
    function validationError(i, j, input, message) {
      interactionIndex = i; actionIndex = j; render(); fieldError(input, message); options.status(message); input.focus();
    }
    function configuredInteractions() {
      var output = [];
      for (var i = 0; i < interactions.length; i++) {
        var entry = interactions[i], result = { trigger: entry.trigger, actions: [] };
        if (!triggerNames[entry.trigger]) { options.status('请选择有效的触发方式'); return null; }
        if (!entry.actions.length) { interactionIndex = i; actionIndex = 0; render(); options.status('请为交互添加动作'); return null; }
        for (var j = 0; j < entry.actions.length; j++) {
          var item = entry.actions[j], configured = { type: item.type };
          if (!actionNames[item.type]) { options.status('请选择有效的动作类型'); return null; }
          if (item.type === 'navigate') {
            if (!safeLink(item.value, doc.location.href)) { validationError(i, j, value, '请输入安全的相对地址、锚点或 HTTP(S) 地址'); return null; }
            configured.value = item.value.trim();
          } else if (item.type === 'delay') {
            var ms = Number(item.ms);
            if (item.ms === '' || !Number.isInteger(ms) || ms < 0 || ms > 2147483647) { validationError(i, j, delay, '请输入 0 到 2147483647 的整数毫秒'); return null; }
            configured.ms = ms;
          } else {
            if (!item.target || !item.target.trim()) { validationError(i, j, target, '请选择交互目标'); return null; }
            try { doc.querySelector(item.target.trim()); } catch (e) { validationError(i, j, target, '请输入有效的目标选择器'); return null; }
            configured.target = item.target.trim();
            if (item.type === 'text') configured.value = item.value || '';
          }
          result.actions.push(configured);
        }
        output.push(result);
      }
      return output;
    }
    el('interaction-apply').addEventListener('click', function () {
      if (!selected) return;
      syncForm();
      var configured = configuredInteractions(); if (!configured) return;
      options.sendLive({ cmd: 'applyInteraction', action: configured.length ? { interactions: configured } : null }, this);
      options.endLiveGroup(this);
    });
    el('interaction-clear').addEventListener('click', function () {
      if (!selected) return;
      options.sendLive({ cmd: 'applyInteraction', action: null }, this); options.endLiveGroup(this);
      interactions = []; interactionIndex = 0; actionIndex = 0; render();
    });
    render();
    return {
      show: function (info) {
        selected = info;
        var current = info && info.interaction;
        if (current && Array.isArray(current.interactions)) interactions = JSON.parse(JSON.stringify(current.interactions)).map(function (entry) {
          return { trigger: entry.trigger, actions: Array.isArray(entry.actions) ? entry.actions : [] };
        });
        else if (current && current.type) interactions = [{ trigger: 'click', actions: [Object.assign({}, current)] }];
        else interactions = info ? [defaultInteraction()] : [];
        interactionIndex = 0; actionIndex = 0; render();
      },
      picked: function (selector) {
        if (picking && selected && selected.selector === picking.selector && currentAction() === picking.action && typeof selector === 'string') {
          target.value = selector; syncForm(); fieldError(target, '');
        }
        picking = null;
      }
    };
  }
  return { create: create, safeLink: safeLink };
});
