/* 按元件类型展示属性；所有修改走宿主实时补丁与撤销链路。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEComponentProperties = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function create(options) {
    var doc = options.document, current = null, currentOptions = [];
    function el(id) { return doc.getElementById(id); }
    // 错误只绑定当前字段，修正或切换元件时自动清除。
    function fieldError(input, message) {
      var id = input.id + '-error', hint = doc.getElementById(id);
      if (!hint && message) {
        hint = doc.createElement('small'); hint.id = id; hint.className = 'field-error';
        hint.setAttribute('role', 'status'); input.parentNode.appendChild(hint);
      }
      if (hint) { hint.textContent = message || ''; hint.hidden = !message; }
      var described = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (item) { return item && item !== id; });
      if (message) { described.push(id); input.setAttribute('aria-invalid', 'true'); }
      else input.removeAttribute('aria-invalid');
      if (described.length) input.setAttribute('aria-describedby', described.join(' ')); else input.removeAttribute('aria-describedby');
    }
    function send(cmd, source) { if (current) options.sendLive(cmd, source); }
    function bind(id, event, fn) {
      var input = el(id);
      input.addEventListener(event, function () { if (current) fn(input); });
      input.addEventListener('blur', function () { options.endLiveGroup(input); });
      if (event === 'change') input.addEventListener('change', function () { options.endLiveGroup(input); });
    }
    function attr(name, value, source) { send({ cmd: 'applyComponentAttr', name: name, value: value }, source); }
    bind('component-placeholder', 'input', function (input) { attr('placeholder', input.value, input); });
    bind('component-disabled', 'change', function (input) { attr('disabled', input.checked ? '' : null, input); });
    bind('component-checked', 'change', function (input) { attr('checked', input.checked ? '' : null, input); });
    bind('component-options', 'input', function (input) {
      var lines = input.value === '' ? [] : input.value.split(/\r?\n/);
      var used = [];
      var next = lines.map(function (line) {
        var divider = line.indexOf('|');
        var label = divider < 0 ? line : line.slice(0, divider);
        var value = divider < 0 ? label : line.slice(divider + 1);
        var match = currentOptions.findIndex(function (prior, index) { return !used[index] && prior.value === value; });
        if (match < 0) match = currentOptions.findIndex(function (prior, index) { return !used[index] && prior.label === label; });
        if (match >= 0) used[match] = true;
        var prior = match < 0 ? {} : currentOptions[match];
        return { label: label, value: value, disabled: !!prior.disabled, selected: !!prior.selected };
      });
      currentOptions = next;
      send({ cmd: 'applyComponentOptions', options: next }, input);
    });
    function style(property, value, input) { var css = {}; css[property] = value; send({ cmd: 'applyStyle', css: css }, input); }
    [['component-border-width', 'border-width'], ['component-border-radius', 'border-radius']].forEach(function (field) {
      bind(field[0], 'input', function (input) {
        if (input.value === '' && !(input.validity && input.validity.badInput)) { fieldError(input, ''); return; }
        var n = Number(input.value);
        var valid = !(input.validity && input.validity.badInput) && Number.isFinite(n) && n >= 0 && n <= Number(input.max);
        fieldError(input, valid ? '' : '请输入 0 到 ' + input.max + ' 之间的数值');
        if (valid) style(field[1], n + 'px', input);
      });
    });
    bind('component-border-style', 'change', function (input) { style('border-style', input.value, input); });
    bind('component-border-color', 'input', function (input) { style('border-color', input.value, input); });
    return { show: function (info) {
      ['component-border-width', 'component-border-radius'].forEach(function (id) { fieldError(el(id), ''); });
      current = info && info.component || null;
      var kind = current && current.kind;
      var composite = ['table', 'pagination', 'tree', 'tabs', 'dialog', 'menu', 'search', 'switch', 'image'].indexOf(kind) !== -1;
      el('component-text-field').hidden = kind === 'select' || kind === 'input' || kind === 'choice' || composite;
      el('component-composite-hint').hidden = !composite || kind === 'image';
      el('component-shape-properties').hidden = kind !== 'shape';
      el('component-select-properties').hidden = kind !== 'select';
      el('component-input-properties').hidden = kind !== 'input';
      el('component-control-properties').hidden = kind !== 'input' && kind !== 'select' && kind !== 'choice';
      el('component-checked-row').hidden = kind !== 'choice';
      if (!current) return;
      if (kind === 'shape') {
        el('component-border-width').value = parseFloat(current.borderWidth) || 0;
        el('component-border-radius').value = /px$/.test(current.borderRadius || '') ? parseFloat(current.borderRadius) : '';
        el('component-border-style').value = current.borderStyle || 'none';
        var match = (current.borderColor || '').match(/^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/i);
        if (match) el('component-border-color').value = '#' + [match[1], match[2], match[3]].map(function (v) { return Number(v).toString(16).padStart(2, '0'); }).join('');
      }
      if (kind === 'select') {
        currentOptions = Array.isArray(current.options) ? current.options : [];
        el('component-options').value = currentOptions.map(function (o) { return o.label === o.value ? o.label : o.label + '|' + o.value; }).join('\n');
        el('component-options').disabled = !current.optionsEditable;
        el('component-options-hint').textContent = current.optionsEditable ? '每行一个选项；名称和值不同时用 | 分隔。' : '该下拉框来自原型或含复杂选项，为保留原行为暂不支持编辑选项。';
      }
      if (kind === 'input') el('component-placeholder').value = current.placeholder || '';
      el('component-disabled').checked = !!current.disabled;
      el('component-checked').checked = !!current.checked;
    } };
  }
  return { create: create };
});
