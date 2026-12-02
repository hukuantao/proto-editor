/* AI 助手协议：输出 Schema、提示词、结果校验与补丁转换。主进程与渲染层共用，不依赖 DOM 或 Electron。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PEAiProtocol = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var OPS = ['text', 'style', 'attr', 'delete', 'interaction'];
  var TRIGGERS = ['click', 'mouseenter', 'mouseleave'];
  var ACTIONS = ['navigate', 'show', 'hide', 'toggle', 'text', 'delay', 'dialog-open', 'dialog-close'];
  var TYPE_NAMES = { text: '文字', style: '样式', attr: '属性', delete: '删除', interaction: '交互' };
  var NULLABLE_STRING = { type: ['string', 'null'] };

  // Codex 严格模式要求：每个对象禁止额外字段且全部字段必填，不适用的字段用 null。
  var ACTION_SCHEMA = { type: 'object', additionalProperties: false, required: ['type', 'target', 'value', 'ms'], properties: {
    type: { type: 'string', enum: ACTIONS }, target: NULLABLE_STRING, value: NULLABLE_STRING, ms: { type: ['integer', 'null'] } } };
  var GROUP_SCHEMA = { type: 'object', additionalProperties: false, required: ['trigger', 'actions'], properties: {
    trigger: { type: 'string', enum: TRIGGERS }, actions: { type: 'array', items: ACTION_SCHEMA } } };
  var CSS_SCHEMA = { type: 'object', additionalProperties: false, required: ['property', 'value'], properties: {
    property: { type: 'string' }, value: NULLABLE_STRING } };
  var PATCH_SCHEMA = { type: 'object', additionalProperties: false, required: ['op', 'ref', 'value', 'css', 'name', 'groups'], properties: {
    op: { type: 'string', enum: OPS }, ref: { type: 'string' }, value: NULLABLE_STRING,
    css: { type: ['array', 'null'], items: CSS_SCHEMA }, name: NULLABLE_STRING,
    groups: { type: ['array', 'null'], items: GROUP_SCHEMA } } };
  var SCHEMAS = {
    edit: { type: 'object', additionalProperties: false, required: ['message', 'patches'], properties: {
      message: { type: 'string' }, patches: { type: 'array', items: PATCH_SCHEMA } } }
  };
  function schemaFor(mode) {
    if (!Object.prototype.hasOwnProperty.call(SCHEMAS, mode)) throw new Error('未知的 AI 模式：' + mode);
    return JSON.parse(JSON.stringify(SCHEMAS[mode]));
  }

  var RULES = [
    '你是 HTML 原型编辑器里的修改助手。只根据下面给出的上下文工作，不要读取文件、不要运行命令。',
    '只能用 data-ref 的编号（如 r1）指代元件，不要写 CSS 选择器。',
    '只输出符合给定 JSON Schema 的 JSON；不适用的字段填 null。',
    'op 含义：text 替换元件自身的文字（value）；style 设置内联样式（css 数组，value 为 null 表示移除该属性）；' +
      'attr 设置属性（name、value，value 为 null 表示移除；不要设置 on* 事件属性、style 或 data-pe-* 属性）；' +
      'delete 隐藏元件；interaction 设置点击、移入、移出交互（groups，动作 target 也用 ref）。',
    '颜色、字体优先沿用上下文中的 cssVariables 和 theme。',
    'message 用简体中文简要说明做了哪些修改。'
  ];
  function buildPrompt(input) {
    if (!input || !Object.prototype.hasOwnProperty.call(SCHEMAS, input.mode)) throw new Error('未知的 AI 模式：' + (input && input.mode));
    var parts = [RULES.join('\n'), '## 上下文\n' + JSON.stringify(input.context || {}, null, 2)];
    if (input.history && input.history.length) {
      parts.push('## 之前的对话\n' + input.history.map(function (turn) {
        return (turn.role === 'user' ? '用户：' : '助手：') + String(turn.text || '');
      }).join('\n'));
    }
    if (input.retryError) parts.push('## 上一次输出无效\n' + input.retryError + '\n请重新输出符合 Schema 的 JSON。');
    parts.push('## 用户要求\n' + String(input.instruction || ''));
    return parts.join('\n\n');
  }

  function parseResult(mode, data) {
    var value = data;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch (e) { return { ok: false, error: '输出不是有效的 JSON' }; }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: '输出应为 JSON 对象' };
    if (typeof value.message !== 'string') return { ok: false, error: '缺少 message 字段' };
    if (mode !== 'edit') return { ok: false, error: '未知的 AI 模式：' + mode };
    if (!Array.isArray(value.patches)) return { ok: false, error: '缺少 patches 数组' };
    return { ok: true, message: value.message, patches: value.patches };
  }

  // 只放行相对地址、锚点和 HTTP(S)，其他协议一律拒绝。
  function safeLink(value) {
    var text = String(value == null ? '' : value).trim();
    if (!text || /[\u0000-\u001f]/.test(text)) return false;
    var scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
    return !scheme || /^https?$/i.test(scheme[1]);
  }

  var CSS_NAME = /^(--[A-Za-z0-9_-]+|-?[a-z][a-z0-9-]*)$/;
  var BAD_CSS_VALUE = /javascript:|vbscript:|expression\s*\(/i;
  var LINK_ATTRS = ['href', 'src', 'action', 'formaction', 'xlink:href'];
  function fail(index, reason) { return { index: index, ok: false, reason: reason }; }
  function selectorOf(refs, ref) {
    return typeof ref === 'string' && Object.prototype.hasOwnProperty.call(refs, ref) ? refs[ref] : '';
  }
  function convertOne(item, index, refs) {
    if (!item || typeof item !== 'object') return fail(index, '补丁格式无效');
    if (OPS.indexOf(item.op) < 0) return fail(index, '不支持的修改类型：' + item.op);
    var selector = selectorOf(refs, item.ref);
    if (!selector) return fail(index, '找不到元件编号 ' + item.ref);
    if (item.op === 'text') {
      if (typeof item.value !== 'string') return fail(index, '文字修改缺少 value');
      return { index: index, ok: true, patch: { type: 'text', selector: selector, value: item.value } };
    }
    if (item.op === 'style') {
      if (!Array.isArray(item.css) || !item.css.length) return fail(index, '样式修改缺少 css');
      var css = {};
      for (var i = 0; i < item.css.length; i++) {
        var entry = item.css[i] || {}, name = String(entry.property || '').trim();
        if (name.indexOf('--') !== 0) name = name.toLowerCase();
        if (!CSS_NAME.test(name)) return fail(index, '无效的样式属性：' + name);
        if (entry.value != null && (typeof entry.value !== 'string' || BAD_CSS_VALUE.test(entry.value))) return fail(index, '不安全的样式值：' + name);
        css[name] = entry.value == null ? null : entry.value.trim();
      }
      return { index: index, ok: true, patch: { type: 'style', selector: selector, css: css, important: true } };
    }
    if (item.op === 'attr') {
      var attr = String(item.name || '').trim().toLowerCase();
      if (!/^[a-z][a-z0-9:_-]*$/.test(attr)) return fail(index, '无效的属性名');
      if (/^on/.test(attr) || attr === 'style' || attr === 'srcdoc' || attr.indexOf('data-pe-') === 0) return fail(index, '不允许修改属性 ' + attr);
      if (item.value != null && typeof item.value !== 'string') return fail(index, '属性值无效');
      if (item.value != null && LINK_ATTRS.indexOf(attr) >= 0 && !safeLink(item.value)) return fail(index, '链接不安全：' + item.value);
      return { index: index, ok: true, patch: { type: 'attr', selector: selector, name: attr, value: item.value == null ? null : item.value } };
    }
    if (item.op === 'delete') return { index: index, ok: true, patch: { type: 'delete', selector: selector } };
    if (!Array.isArray(item.groups) || !item.groups.length) return fail(index, '交互修改缺少 groups');
    var groups = [];
    for (var g = 0; g < item.groups.length; g++) {
      var group = item.groups[g] || {};
      if (TRIGGERS.indexOf(group.trigger) < 0 || !Array.isArray(group.actions) || !group.actions.length) return fail(index, '交互触发方式或动作无效');
      var actions = [];
      for (var a = 0; a < group.actions.length; a++) {
        var action = group.actions[a] || {};
        if (ACTIONS.indexOf(action.type) < 0) return fail(index, '不支持的交互动作：' + action.type);
        if (action.type === 'navigate') {
          if (typeof action.value !== 'string' || !safeLink(action.value)) return fail(index, '跳转地址不安全');
          actions.push({ type: 'navigate', value: action.value });
        } else if (action.type === 'delay') {
          if (!Number.isInteger(action.ms) || action.ms < 0) return fail(index, '延时必须是非负整数毫秒');
          actions.push({ type: 'delay', ms: action.ms });
        } else {
          var target = selectorOf(refs, action.target);
          if (!target) return fail(index, '找不到交互目标 ' + action.target);
          var converted = { type: action.type, target: target };
          if (action.type === 'text') converted.value = typeof action.value === 'string' ? action.value : '';
          actions.push(converted);
        }
      }
      groups.push({ trigger: group.trigger, actions: actions });
    }
    return { index: index, ok: true, patch: { type: 'interaction', selector: selector, action: { interactions: groups } } };
  }
  function brief(value) {
    var text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return text.length > 40 ? text.slice(0, 40) + '…' : text;
  }
  function summarize(item) {
    if (!item || typeof item !== 'object') return '无效补丁';
    var head = (TYPE_NAMES[item.op] || String(item.op)) + ' ' + String(item.ref || '');
    if (item.op === 'style' && Array.isArray(item.css)) {
      return head + '：' + item.css.map(function (c) { return (c && c.property) + ' ' + (c && c.value == null ? '清除' : brief(c && c.value)); }).join('，');
    }
    if (item.op === 'text') return head + '：' + brief(item.value);
    if (item.op === 'attr') return head + '：' + brief(item.name) + ' = ' + (item.value == null ? '移除' : brief(item.value));
    if (item.op === 'interaction' && Array.isArray(item.groups)) return head + '：' + item.groups.length + ' 组交互';
    return head;
  }
  function toPatches(raw, refs) {
    return (Array.isArray(raw) ? raw : []).map(function (item, index) {
      var result = convertOne(item, index, refs || {});
      result.summary = summarize(item);
      return result;
    });
  }
  function batchFrom(patches, id, message) {
    return { id: id, type: 'batch', patches: JSON.parse(JSON.stringify(patches || [])), hint: 'AI：' + brief(message) };
  }
  return { OPS: OPS, schemaFor: schemaFor, buildPrompt: buildPrompt, parseResult: parseResult,
    toPatches: toPatches, batchFrom: batchFrom, safeLink: safeLink, summarize: summarize };
});
