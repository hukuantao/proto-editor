/* 将内置组件的默认蓝色映射为原型主色。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEThemeControls = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function normalize(value, doc) {
    if (typeof value !== 'string') return null;
    value = value.trim().toLowerCase();
    var hex = value.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
    var parts;
    if (hex) {
      var digits = hex[1];
      if (digits.length <= 4) digits = digits.split('').map(function (item) { return item + item; }).join('');
      if (digits.length === 8 && parseInt(digits.slice(6), 16) === 0) return null;
      return '#' + digits.slice(0, 6).toLowerCase();
    }
    var rgb = value.match(/^rgba?\(\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)\s*[, ]\s*([\d.]+%?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
    if (rgb) {
      if (rgb[4] !== undefined && parseFloat(rgb[4]) === 0) return null;
      parts = rgb.slice(1, 4).map(function (component) {
        var number = parseFloat(component);
        if (component.indexOf('%') >= 0) number = number * 255 / 100;
        return Math.round(number);
      });
      if (parts.some(function (number) { return !Number.isFinite(number) || number < 0 || number > 255; })) return null;
      return '#' + parts.map(function (number) { return number.toString(16).padStart(2, '0'); }).join('');
    }
    // CSS 命名颜色和浏览器支持的其他颜色交给 canvas 规范化，不修改原型 DOM。
    if (doc && value && value !== 'transparent' && value !== 'currentcolor') {
      try {
        var canvas = doc.createElement('canvas'); canvas.width = 1; canvas.height = 1;
        var context = canvas.getContext('2d');
        if (!context) return null;
        context.fillStyle = '#010203'; context.fillStyle = value;
        var first = context.fillStyle;
        context.fillStyle = '#fefdfc'; context.fillStyle = value;
        if (first !== context.fillStyle) return null;
        context.clearRect(0, 0, 1, 1); context.fillStyle = first; context.fillRect(0, 0, 1, 1);
        var pixel = context.getImageData(0, 0, 1, 1).data;
        if (!pixel[3]) return null;
        return '#' + [pixel[0], pixel[1], pixel[2]].map(function (number) { return number.toString(16).padStart(2, '0'); }).join('');
      } catch (e) { return null; }
    }
    return null;
  }
  function tint(color, ratio) {
    var parts = [1, 3, 5].map(function (index) {
      var channel = parseInt(color.slice(index, index + 2), 16);
      return Math.round(255 + (channel - 255) * ratio).toString(16).padStart(2, '0');
    });
    return '#' + parts.join('');
  }
  function apply(html, color, doc) {
    var primary = normalize(color, doc);
    if (!primary || typeof html !== 'string') return html;
    var replacements = { '#2f6fed': primary, '#e8f0ff': tint(primary, 0.11), '#f0f5ff': tint(primary, 0.065) };
    // 只处理组件模板的内联样式，不替换显示文字或其他属性。
    return html.replace(/(\bstyle\s*=\s*)(["'])([\s\S]*?)\2/gi, function (_all, prefix, quote, css) {
      return prefix + quote + css.replace(/#(?:2f6fed|e8f0ff|f0f5ff)(?![0-9a-f])/gi, function (match) { return replacements[match.toLowerCase()]; }) + quote;
    });
  }
  return { normalize: normalize, apply: apply };
});
