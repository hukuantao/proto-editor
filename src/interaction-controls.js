/* 选中元件的点击交互配置，动作通过现有补丁保存。 */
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
    var doc = options.document, selected = null;
    function el(id) { return doc.getElementById(id); }
    var action = el('interaction-action'), target = el('interaction-target'), value = el('interaction-value');
    // 保留原有状态栏提示，同时把错误显示在对应字段旁。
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
    function updateFields() {
      var type = action.value;
      el('interaction-target-fields').hidden = type === 'navigate';
      el('interaction-value-field').hidden = type !== 'navigate' && type !== 'text';
      el('interaction-value-label').textContent = type === 'navigate' ? '跳转地址' : '新文字';
      value.placeholder = type === 'navigate' ? '相对路径、#锚点或 https:// 链接' : '点击后显示的文字';
      if (el('interaction-pages')) el('interaction-pages').hidden = type !== 'navigate';
      fieldError(target, ''); fieldError(value, '');
    }
    action.addEventListener('change', updateFields);
    target.addEventListener('input', function () {
      if (this.getAttribute('aria-invalid') === 'true' && this.value.trim()) fieldError(this, '');
    });
    value.addEventListener('input', function () {
      if (this.getAttribute('aria-invalid') === 'true' && (action.value !== 'navigate' || safeLink(this.value, doc.location.href))) fieldError(this, '');
    });
    el('interaction-pick-target').addEventListener('click', function () {
      if (selected) options.send({ cmd: 'pick-interaction-target' });
    });
    el('interaction-apply').addEventListener('click', function () {
      if (!selected) return;
      var type = action.value, configured = { type: type };
      if (type === 'navigate') {
        if (!safeLink(value.value, doc.location.href)) { fieldError(value, '请输入安全的相对地址、锚点或 HTTP(S) 地址'); options.status('请输入安全的相对地址、锚点或 HTTP(S) 地址'); return; }
        fieldError(value, '');
        configured.value = value.value.trim();
      } else {
        if (!target.value.trim()) { fieldError(target, '请选择交互目标'); options.status('请选择交互目标'); return; }
        fieldError(target, '');
        configured.target = target.value.trim();
        if (type === 'text') configured.value = value.value;
      }
      options.sendLive({ cmd: 'applyInteraction', action: configured }, this);
      options.endLiveGroup(this);
    });
    el('interaction-clear').addEventListener('click', function () {
      if (!selected) return;
      options.sendLive({ cmd: 'applyInteraction', action: null }, this);
      options.endLiveGroup(this);
    });
    updateFields();
    return {
      show: function (info) {
        selected = info;
        var current = info && info.interaction;
        action.value = current && ['navigate', 'show', 'hide', 'text'].indexOf(current.type) >= 0 ? current.type : 'navigate';
        target.value = current && current.target || '';
        value.value = current && current.value || '';
        updateFields();
      },
      picked: function (selector) { if (selected && typeof selector === 'string') { target.value = selector; fieldError(target, ''); } }
    };
  }
  return { create: create, safeLink: safeLink };
});
