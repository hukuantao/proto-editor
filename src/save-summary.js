/* 保存前把补丁快照归纳成用户可读的修改摘要。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PESaveSummary = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var LABELS = {
    text: '文字', style: '样式', attr: '属性', options: '选项', interaction: '交互',
    delete: '删除', insert: '新增', reorder: '排序', 'reorder-edge': '层级'
  };
  var ORDER = ['text', 'style', 'attr', 'options', 'interaction', 'insert', 'delete', 'reorder', 'reorder-edge'];

  function flatten(patches) {
    var out = [];
    (Array.isArray(patches) ? patches : []).forEach(function (patch) {
      if (!patch) return;
      if (patch.type === 'batch' && Array.isArray(patch.patches)) {
        flatten(patch.patches).forEach(function (item) { out.push(item); });
        return;
      }
      out.push(patch);
    });
    return out;
  }

  function summarize(patches) {
    var list = flatten(patches);
    var counts = {};
    list.forEach(function (patch) {
      var type = patch.type || 'style';
      counts[type] = (counts[type] || 0) + 1;
    });
    var groups = ORDER.filter(function (type) { return counts[type]; }).map(function (type) {
      return { type: type, label: LABELS[type] || type, count: counts[type] };
    });
    Object.keys(counts).forEach(function (type) {
      if (ORDER.indexOf(type) === -1) groups.push({ type: type, label: LABELS[type] || type, count: counts[type] });
    });
    return { total: list.length, groups: groups, counts: counts };
  }

  function describe(patch) {
    if (!patch) return '';
    var type = patch.type || 'style';
    var hint = patch.hint ? String(patch.hint) : '';
    var suffix = hint ? '（' + hint + '）' : '';
    if (type === 'text') {
      var value = String(patch.value == null ? '' : patch.value).replace(/\s+/g, ' ').slice(0, 40);
      return '文字：' + value + suffix;
    }
    if (type === 'style') return '样式：' + Object.keys(patch.css || {}).join('、') + suffix;
    if (type === 'attr') return '属性：' + patch.name + suffix;
    if (type === 'options') return '选项：' + (Array.isArray(patch.options) ? patch.options.length : 0) + ' 项' + suffix;
    if (type === 'interaction') return '交互：' + ((patch.action && patch.action.type) || '') + suffix;
    return (LABELS[type] || type) + suffix;
  }

  function lines(patches, limit) {
    limit = limit || 8;
    var list = flatten(patches);
    var out = list.slice(0, limit).map(describe);
    if (list.length > limit) out.push('…以及另外 ' + (list.length - limit) + ' 处修改');
    return out;
  }

  return { summarize: summarize, lines: lines, flatten: flatten, describe: describe };
});
