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
    function updateFields() {
      var type = action.value;
      el('interaction-target-fields').hidden = type === 'navigate';
      el('interaction-value-field').hidden = type !== 'navigate' && type !== 'text';
      el('interaction-value-label').textContent = type === 'navigate' ? '跳转地址' : '新文字';
      value.placeholder = type === 'navigate' ? '相对路径、#锚点或 https:// 链接' : '点击后显示的文字';
    }
    action.addEventListener('change', updateFields);
    el('interaction-pick-target').addEventListener('click', function () {
      if (selected) options.send({ cmd: 'pick-interaction-target' });
    });
    el('interaction-apply').addEventListener('click', function () {
      if (!selected) return;
      var type = action.value, configured = { type: type };
      if (type === 'navigate') {
        if (!safeLink(value.value, doc.location.href)) { options.status('请输入安全的相对地址、锚点或 HTTP(S) 地址'); return; }
        configured.value = value.value.trim();
      } else {
        if (!target.value.trim()) { options.status('请选择交互目标'); return; }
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
      picked: function (selector) { if (selected && typeof selector === 'string') target.value = selector; }
    };
  }
  return { create: create, safeLink: safeLink };
});
