/* 文字和组件背景颜色控件；样式变更仍由宿主记录为普通补丁。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEColors = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function parseColor(doc, value) {
    // 这些颜色依赖被选中元件的上下文，不能用编辑器侧栏的样式解析。
    if (/\b(?:currentcolor|inherit|initial|unset|revert(?:-layer)?)\b|\bvar\s*\(/i.test(value || '')) return null;
    var probe = doc.createElement('span');
    probe.style.color = value || '';
    if (!probe.style.color) return null;
    probe.style.display = 'none';
    doc.body.appendChild(probe);
    var computed = doc.defaultView.getComputedStyle(probe).color;
    probe.remove();
    if (computed === 'transparent') return { hex: '#000000', alpha: 0 };
    var match = computed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
    if (!match) return null;
    var hex = '#' + [match[1], match[2], match[3]].map(function (part) {
      return Number(part).toString(16).padStart(2, '0');
    }).join('');
    return { hex: hex, alpha: match[4] === undefined ? 1 : Number(match[4]) };
  }
  function toRgba(hex, percent) {
    var n = parseInt(hex.slice(1), 16);
    return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + (percent / 100) + ')';
  }
  function create(options) {
    var doc = options.document, win = doc.defaultView;
    function el(id) { return doc.getElementById(id); }
    var text = el('prop-font-color'), textPicker = el('prop-font-color-picker');
    var bg = el('prop-bg-color'), bgPicker = el('prop-bg-color-picker');
    var alpha = el('prop-bg-alpha'), alphaNumber = el('prop-bg-alpha-number');
    var selected = false, baseline = null, selectionVersion = 0, transparentDefault = false;
    function syncPicker(input, picker) {
      var parsed = parseColor(doc, input.value);
      if (parsed) picker.value = parsed.hex;
      return parsed;
    }
    function syncAlpha(value) { alpha.value = value; alphaNumber.value = value; }
    function eyedropper(input, picker) {
      if (!win.EyeDropper) { options.status('当前环境不支持屏幕吸色，请使用颜色选择器或手动输入'); return; }
      var version = selectionVersion;
      new win.EyeDropper().open().then(function (result) {
        if (!selected || selectionVersion !== version) return;
        if (input === bg && transparentDefault) { syncAlpha(100); transparentDefault = false; }
        input.value = result.sRGBHex;
        picker.value = result.sRGBHex;
        input.dispatchEvent(new win.Event('input', { bubbles: true }));
      }).catch(function (err) {
        if (!err || err.name !== 'AbortError') options.status('吸色失败，请重试或使用颜色选择器');
      });
    }
    text.addEventListener('input', function () { syncPicker(text, textPicker); });
    textPicker.addEventListener('input', function () { text.value = textPicker.value; text.dispatchEvent(new win.Event('input', { bubbles: true })); });
    el('btn-font-eyedropper').addEventListener('click', function () { eyedropper(text, textPicker); });
    bg.addEventListener('input', function () {
      var parsed = syncPicker(bg, bgPicker);
      // 仅显式输入 alpha 时调整透明度，选色或吸色不应覆盖已有透明度。
      if (parsed && (/^(?:rgba|hsla)\(/i.test(bg.value.trim()) || /\//.test(bg.value) || /^transparent$/i.test(bg.value.trim()) || /^#(?:[0-9a-f]{4}|[0-9a-f]{8})$/i.test(bg.value.trim()))) syncAlpha(Math.round(parsed.alpha * 100));
      else if (parsed && transparentDefault) syncAlpha(100);
      if (parsed) transparentDefault = false;
      applyBackground(bg);
    });
    bgPicker.addEventListener('input', function () {
      if (transparentDefault) { syncAlpha(100); transparentDefault = false; }
      bg.value = bgPicker.value;
      applyBackground(bgPicker);
    });
    el('btn-bg-eyedropper').addEventListener('click', function () { eyedropper(bg, bgPicker); });
    alpha.addEventListener('input', function () { transparentDefault = false; alphaNumber.value = alpha.value; applyBackground(alpha); });
    alphaNumber.addEventListener('input', function () { transparentDefault = false; if (alphaNumber.value !== '') alpha.value = alphaNumber.value; applyBackground(alphaNumber); });
    function applyBackground(source) {
      if (!selected) return;
      var parsed = syncPicker(bg, bgPicker), percent = Number(alphaNumber.value);
      var alphaValid = alphaNumber.value !== '' && Number.isFinite(percent) && percent >= 0 && percent <= 100;
      // 直接在字段旁说明无效输入，修正后自动清除提示。
      el('background-color-error').hidden = !!parsed;
      el('background-alpha-error').hidden = alphaValid;
      bg.setAttribute('aria-invalid', String(!parsed));
      alphaNumber.setAttribute('aria-invalid', String(!alphaValid));
      if (!parsed || !alphaValid) return;
      var value = toRgba(parsed.hex, percent);
      if (value === baseline) return;
      if (options.sendLive) options.sendLive({ cmd: 'applyStyle', css: { 'background-color': value } }, source);
      else options.send({ cmd: 'applyStyle', css: { 'background-color': value } });
      baseline = value;
    }
    [textPicker, bg, bgPicker, alpha, alphaNumber].forEach(function (input) {
      function endGroup() {
        if (!options.endLiveGroup) return;
        options.endLiveGroup(input);
        if (input === textPicker) options.endLiveGroup(text);
      }
      input.addEventListener('change', endGroup);
      input.addEventListener('blur', endGroup);
    });
    return { show: function (info) {
      selectionVersion++;
      selected = !!info;
      el('background-color-error').hidden = true;
      el('background-alpha-error').hidden = true;
      bg.removeAttribute('aria-invalid'); alphaNumber.removeAttribute('aria-invalid');
      if (!info) { baseline = null; return; }
      syncPicker(text, textPicker);
      var color = info.backgroundColor || 'transparent';
      var parsed = parseColor(doc, color);
      if (!parsed) {
        options.status('当前背景颜色格式无法识别，请重新选择背景底色');
        parsed = { hex: '#000000', alpha: 1 };
      }
      transparentDefault = parsed.alpha === 0;
      bg.value = color;
      bgPicker.value = parsed.hex;
      syncAlpha(Math.round(parsed.alpha * 100));
      baseline = toRgba(parsed.hex, Math.round(parsed.alpha * 100));
    } };
  }
  return { parseColor: parseColor, toRgba: toRgba, create: create };
});
