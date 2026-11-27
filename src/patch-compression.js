/* 保存时保守压缩相邻的同属性样式补丁，保留补丁顺序和旧格式。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEPatchCompression = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function stableSelector(selector) {
    // 排除伪类、组合选择器和依赖 style 的属性选择器，防止第一条修改目标匹配。
    return typeof selector === 'string' && (selector === 'body' ||
      /^#[A-Za-z_][A-Za-z0-9_-]*$/.test(selector) || /^\[data-pe-insert="[A-Za-z0-9_-]+"\]$/.test(selector));
  }

  function compress(patches, document) {
    if (!Array.isArray(patches)) throw new TypeError('补丁必须是数组');
    var doc = document || (typeof window !== 'undefined' && window.document);
    // 无 DOM 环境无法验证 CSS 值是否有效，此时保留全部补丁。
    var style = doc && doc.createElement ? doc.createElement('div').style : null;
    var result = [];
    patches.forEach(function (patch) {
      var previous = result[result.length - 1];
      var keys = patch && patch.type === 'style' && patch.css && Object.keys(patch.css);
      var priorKeys = previous && previous.type === 'style' && previous.css && Object.keys(previous.css);
      if (!style || !keys || !priorKeys || keys.length !== 1 || priorKeys.length !== 1 ||
          keys[0] !== priorKeys[0] || !stableSelector(patch.selector) || patch.selector !== previous.selector ||
          !!patch.important !== !!previous.important) {
        result.push(patch);
        return;
      }
      var key = keys[0], value = patch.css[key], previousValue = previous.css[key], valid = false;
      // 清除样式可能改变 style 属性是否存在，或者改变随后重设属性的声明顺序。
      if (value != null && value !== '' && previousValue != null && previousValue !== '') {
        // setProperty 会忽略无效值，如果直接丢掉上一条则会改变最终样式。
        try {
          style.cssText = '';
          style.setProperty(key, value, patch.important ? 'important' : '');
          valid = style.getPropertyValue(key) !== '';
        } catch (e) { valid = false; }
      }
      if (valid) result[result.length - 1] = patch;
      else result.push(patch);
    });
    return result;
  }

  return { compress: compress };
});
