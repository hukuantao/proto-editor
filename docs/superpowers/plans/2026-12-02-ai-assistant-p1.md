# AI 助手 P1（改选中元件）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在编辑器右侧新增「AI」页签和 Ctrl+K 快捷输入，调用本机 Claude Code / Codex 生成对所选元件的修改，先在画布上预览，确认后作为一步补丁写入撤销栈。

**Architecture:** 主进程 `ai-service.js` 按请求无头启动 agent CLI（工具禁用、JSON Schema 约束输出、提示词经 stdin），由 `ai-adapters/*` 把各家事件流统一成 `progress / result / error`。渲染层 `src/ai-panel.js` 负责会话和待确认清单；`src/ai-protocol.js`（主进程与渲染层共用）负责提示词、Schema、校验和 ref→补丁转换；webview 的 `inject.js` 新增 `ai-context` 与 `ai-preview` 两个命令，预览复用现有 historyRecords，放弃复用 `history-apply` 就地撤销。

**Tech Stack:** Electron 45.5.0、Node.js ≥ 22.12、原生 JS（UMD 模块，无打包器）、jsdom 31（测试）。

设计文档：`docs/superpowers/specs/2026-12-02-ai-agent-integration-design.md`

## Global Constraints

- 不新增任何 npm 依赖。
- 所有界面文字、状态提示、注释使用简体中文。
- 渲染进程保持 `sandbox: true`、`contextIsolation: true`；agent 只在主进程启动，`shell: false`。
- agent 子进程环境中移除 `ELECTRON_RUN_AS_NODE`（不区分大小写）。
- 每次请求的工作目录为 `用户数据目录/ai-work/<requestId>`，为空目录，结束后删除。
- 不使用 Claude Code 的 `--bare`（不读取 OAuth 登录）。
- 同一时间最多一个 AI 请求；默认超时 240 秒（`timeoutMs: 240000`），设置允许 1–3600 秒。
- P1 的补丁类型白名单：`text`、`style`、`attr`、`delete`、`interaction`；`insert` 留给 P2。
- AI 只能用 ref（`r1`、`r2`…）指代元件；ref 不在映射内的补丁判为失败。
- 测试文件命名 `tests/verify-ai-*.js`（Node/jsdom）与 `tests/electron/verify-ai-*.js`（实时）；`npm test` 不调用真实 agent。
- 不覆盖原型文件；AI 修改只通过补丁落地。

## 文件结构

| 文件 | 新建/修改 | 职责 |
| --- | --- | --- |
| `src/ai-protocol.js` | 新建 | Schema、提示词、结果解析、ref→补丁转换、安全链接判断（UMD，全局 `PEAiProtocol`） |
| `ai-adapters/claude.js` | 新建 | Claude Code 参数与 `stream-json` 解析 |
| `ai-adapters/codex.js` | 新建 | Codex 参数与 `--json` 事件解析 |
| `ai-adapters/resolve.js` | 新建 | 从 PATH 和 npm `.cmd` 包装解析真实可执行文件 |
| `ai-service.js` | 新建 | IPC：探测、运行、取消、设置、确认弹窗；进程生命周期 |
| `src/inject.js` | 修改 | `ai-context`、`ai-preview` 命令 |
| `src/ai-panel.js` | 新建 | AI 页签 UI 与状态机、Ctrl+K 浮层（UMD，全局 `PEAiPanel`） |
| `src/editor.js` | 修改 | 创建面板、路由 `pe-ai-result`、提交批量补丁、放弃预览、待确认守卫 |
| `src/index.html`、`src/editor.css`、`src/panel-controls.js` | 修改 | AI 页签、浮层、样式、页签切换回调 |
| `preload.js`、`main.js`、`package.json` | 修改 | 暴露 `pe.ai`、接入服务、菜单与快捷键、打包文件 |
| `tests/fixtures/fake-agent.js` | 新建 | 输出 Claude 格式事件流的假 agent |
| `tests/fixtures/ai/*.jsonl` | 新建 | 真实录制并裁剪的事件流 |
| `scripts/ai-smoke.js` | 新建 | 手动调用真实 agent 的冒烟脚本 |

---

### Task 1: 共享协议模块 `src/ai-protocol.js`

**Files:**
- Create: `src/ai-protocol.js`
- Test: `tests/verify-ai-protocol.js`

**Interfaces:**
- Consumes: 无
- Produces（`require('./src/ai-protocol')` 或浏览器全局 `PEAiProtocol`）：
  - `schemaFor(mode: 'edit') → object`（深拷贝；未知模式抛错）
  - `buildPrompt({ mode, instruction, context, history?: [{role:'user'|'assistant', text}], retryError?: string }) → string`
  - `parseResult(mode, data: object|string) → { ok: true, message, patches: any[] } | { ok: false, error }`
  - `toPatches(raw: any[], refs: {[ref]: selector}) → [{ index, ok, patch?, reason?, summary }]`
  - `batchFrom(patches: object[], id: string, message: string) → { id, type:'batch', patches, hint }`
  - `safeLink(value: string) → boolean`

- [ ] **Step 1: 写失败的测试**

`tests/verify-ai-protocol.js`：

```js
'use strict';
/* AI 协议：Schema 兼容 Codex 严格模式，结果解析与补丁转换拒绝不安全内容。 */
const assert = require('assert');
const P = require('../src/ai-protocol');

// Schema：所有对象 additionalProperties=false，required 覆盖全部字段（Codex 严格模式要求）。
const schema = P.schemaFor('edit');
(function walk(node, at) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) {
    assert.strictEqual(node.additionalProperties, false, at + ' 必须禁止额外字段');
    assert.deepStrictEqual([...node.required].sort(), Object.keys(node.properties).sort(), at + ' 必须全部必填');
  }
  Object.keys(node.properties || {}).forEach(k => walk(node.properties[k], at + '.' + k));
  if (node.items) walk(node.items, at + '[]');
})(schema, 'edit');
assert.deepStrictEqual(schema.properties.patches.items.properties.op.enum, ['text', 'style', 'attr', 'delete', 'interaction']);
assert.throws(() => P.schemaFor('nope'), /未知的 AI 模式/);
schema.properties.message.type = 'number';
assert.strictEqual(P.schemaFor('edit').properties.message.type, 'string', 'schemaFor 返回副本');

// 提示词包含规则、上下文、历史、重试原因和用户要求。
const prompt = P.buildPrompt({ mode: 'edit', instruction: '改成圆角', context: { selected: [{ ref: 'r1' }] },
  history: [{ role: 'user', text: '上一轮' }, { role: 'assistant', text: '已处理' }], retryError: '缺少 patches 数组' });
assert.match(prompt, /只能用 data-ref 的编号/);
assert.match(prompt, /"ref": "r1"/);
assert.match(prompt, /用户：上一轮/);
assert.match(prompt, /助手：已处理/);
assert.match(prompt, /上一次输出无效[\s\S]*缺少 patches 数组/);
assert.match(prompt, /## 用户要求\n改成圆角$/);

// 结果解析：对象或 JSON 字符串。
assert.deepStrictEqual(P.parseResult('edit', '{"message":"好","patches":[]}'), { ok: true, message: '好', patches: [] });
assert.strictEqual(P.parseResult('edit', 'oops').ok, false);
assert.match(P.parseResult('edit', { message: 'x' }).error, /patches/);
assert.match(P.parseResult('edit', { patches: [] }).error, /message/);
assert.match(P.parseResult('edit', []).error, /JSON 对象/);

// 补丁转换。
const refs = { r1: '#btn', r2: '#tip' };
const base = { value: null, css: null, name: null, groups: null };
const items = P.toPatches([
  { ...base, op: 'style', ref: 'r1', css: [{ property: 'Border-Radius', value: ' 12px ' }, { property: '--brand', value: '#f00' }, { property: 'color', value: null }] },
  { ...base, op: 'text', ref: 'r2', value: '新提示' },
  { ...base, op: 'attr', ref: 'r1', name: 'title', value: '提交' },
  { ...base, op: 'attr', ref: 'r1', name: 'onclick', value: 'alert(1)' },
  { ...base, op: 'attr', ref: 'r1', name: 'href', value: 'javascript:alert(1)' },
  { ...base, op: 'style', ref: 'r1', css: [{ property: 'background', value: 'url(javascript:alert(1))' }] },
  { ...base, op: 'style', ref: 'r9', css: [{ property: 'color', value: 'red' }] },
  { ...base, op: 'insert', ref: 'r1' },
  { ...base, op: 'delete', ref: 'r2' },
  { ...base, op: 'interaction', ref: 'r1', groups: [{ trigger: 'click', actions: [
    { type: 'hide', target: 'r2', value: null, ms: null }, { type: 'delay', target: null, value: null, ms: 300 },
    { type: 'navigate', target: null, value: 'page2.html', ms: null }] }] },
  { ...base, op: 'interaction', ref: 'r1', groups: [{ trigger: 'click', actions: [{ type: 'navigate', target: null, value: 'javascript:x', ms: null }] }] },
  { ...base, op: 'attr', ref: 'r1', name: 'data-pe-interaction', value: '{}' }
], refs);
assert.deepStrictEqual(items[0].patch, { type: 'style', selector: '#btn', css: { 'border-radius': '12px', '--brand': '#f00', color: null }, important: true });
assert.deepStrictEqual(items[1].patch, { type: 'text', selector: '#tip', value: '新提示' });
assert.deepStrictEqual(items[2].patch, { type: 'attr', selector: '#btn', name: 'title', value: '提交' });
assert.strictEqual(items[3].ok, false, '拒绝 on* 属性');
assert.strictEqual(items[4].ok, false, '拒绝 javascript: 链接');
assert.strictEqual(items[5].ok, false, '拒绝 javascript: 样式值');
assert.match(items[6].reason, /找不到元件编号 r9/);
assert.match(items[7].reason, /不支持的修改类型/);
assert.deepStrictEqual(items[8].patch, { type: 'delete', selector: '#tip' });
assert.deepStrictEqual(items[9].patch, { type: 'interaction', selector: '#btn', action: { interactions: [{ trigger: 'click', actions: [
  { type: 'hide', target: '#tip' }, { type: 'delay', ms: 300 }, { type: 'navigate', value: 'page2.html' }] }] } });
assert.strictEqual(items[10].ok, false, '拒绝不安全的跳转');
assert.strictEqual(items[11].ok, false, '拒绝修改编辑器属性');
items.forEach((item, index) => { assert.strictEqual(item.index, index); assert.strictEqual(typeof item.summary, 'string'); });
assert.match(items[0].summary, /样式 r1/);

// 批量补丁与安全链接。
const batch = P.batchFrom([items[0].patch], 'ai-1', '已改为圆角并调整文字颜色以便阅读');
assert.deepStrictEqual(Object.keys(batch).sort(), ['hint', 'id', 'patches', 'type']);
assert.strictEqual(batch.type, 'batch'); assert.strictEqual(batch.id, 'ai-1');
assert.match(batch.hint, /^AI：/);
assert.notStrictEqual(batch.patches[0], items[0].patch, '批量补丁持有副本');
['page.html', '#top', './a/b.html', 'https://example.com'].forEach(v => assert.ok(P.safeLink(v), v));
['javascript:alert(1)', 'data:text/html,x', '', 'vbscript:x'].forEach(v => assert.ok(!P.safeLink(v), v));
console.log('AI 协议 Schema、提示词、解析与补丁转换检查通过');
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/verify-ai-protocol.js`
Expected: FAIL，报错 `Cannot find module '../src/ai-protocol'`

- [ ] **Step 3: 实现 `src/ai-protocol.js`**

```js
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node tests/verify-ai-protocol.js`
Expected: 输出 `AI 协议 Schema、提示词、解析与补丁转换检查通过`

- [ ] **Step 5: 提交**

```bash
git add src/ai-protocol.js tests/verify-ai-protocol.js
git commit -m "feat: 添加 AI 助手共享协议模块"
```

---

### Task 2: Claude Code 与 Codex 适配器

**Files:**
- Create: `ai-adapters/claude.js`、`ai-adapters/codex.js`
- Create: `tests/fixtures/ai/claude-auth-fail.jsonl`、`tests/fixtures/ai/claude-success.jsonl`、`tests/fixtures/ai/codex-success.jsonl`、`tests/fixtures/ai/codex-failed.jsonl`
- Test: `tests/verify-ai-adapters.js`

**Interfaces:**
- Consumes: 无
- Produces（两个模块形状相同）：
  - `id: 'claude'|'codex'`、`label: string`、`command: string`（PATH 中的命令名）、`needsSchemaFile: boolean`
  - `buildArgs({ schema: object, schemaFile: string, workDir: string }) → string[]`
  - `createParser() → { line(text: string) → Event[], end(code: number|null, stderrTail: string) → Event[] }`
  - `Event = { type:'progress', text } | { type:'result', data: object|string } | { type:'error', code:'auth'|'agent'|'exit'|'parse', message }`
  - 解析器契约：整个生命周期内最多产生一个终止事件（result 或 error）；`end` 在尚无终止事件时补一个 error。

- [ ] **Step 1: 写入事件流 fixture**

`tests/fixtures/ai/claude-auth-fail.jsonl`（2026-12-02 在本机实测录制并裁剪）：

```
{"type":"system","subtype":"hook_started","hook_name":"SessionStart:startup"}
{"type":"system","subtype":"init","cwd":"C:\\Temp\\x","tools":["StructuredOutput"]}
{"type":"assistant","error":"authentication_failed","message":{"content":[{"type":"text","text":"Not logged in · Please run /login"}]}}
{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}
```

`tests/fixtures/ai/claude-success.jsonl`（按 Claude Code `--json-schema` 的结果事件构造；Task 9 冒烟时用真实输出核对字段）：

```
{"type":"system","subtype":"init","cwd":"C:\\Temp\\x","tools":["StructuredOutput"]}
{"type":"assistant","message":{"content":[{"type":"tool_use","name":"StructuredOutput"}]}}
{"type":"result","subtype":"success","is_error":false,"result":"","structured_output":{"message":"已改为圆角","patches":[]}}
```

`tests/fixtures/ai/codex-success.jsonl`（本机实测录制并裁剪）：

```
{"type":"thread.started","thread_id":"01a235e7"}
{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Codex is ignoring 2 unrecognized configuration settings."}}
{"type":"turn.started"}
{"type":"item.completed","item":{"id":"item_1","type":"reasoning","text":"思考"}}
{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"{\"message\":\"一加一等于二。\",\"patches\":[]}"}}
{"type":"turn.completed","usage":{"input_tokens":35021,"output_tokens":50}}
```

`tests/fixtures/ai/codex-failed.jsonl`：

```
{"type":"thread.started","thread_id":"x"}
{"type":"turn.started"}
{"type":"error","message":"stream disconnected, retrying"}
{"type":"turn.failed","error":{"message":"401 Unauthorized: please run codex login"}}
```

- [ ] **Step 2: 写失败的测试**

`tests/verify-ai-adapters.js`：

```js
'use strict';
/* 适配器：参数固定、事件流解析为统一事件、只产生一个终止事件。 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const claude = require('../ai-adapters/claude'), codex = require('../ai-adapters/codex');
function feed(adapter, fixture, code, stderr) {
  const parser = adapter.createParser(), events = [];
  fs.readFileSync(path.join(__dirname, 'fixtures', 'ai', fixture), 'utf8').split(/\r?\n/).filter(Boolean)
    .forEach(line => events.push(...parser.line(line)));
  events.push(...parser.end(code, stderr || ''));
  return events;
}
function terminal(events) { return events.filter(e => e.type !== 'progress'); }

const schema = { type: 'object' };
const claudeArgs = claude.buildArgs({ schema, schemaFile: '', workDir: 'W' });
assert.deepStrictEqual(claudeArgs, ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '',
  '--strict-mcp-config', '--setting-sources', 'project', '--disable-slash-commands', '--no-session-persistence',
  '--json-schema', '{"type":"object"}']);
assert.ok(!claudeArgs.includes('--bare'), '不能使用 --bare：它不读取 OAuth 登录');
assert.strictEqual(claude.needsSchemaFile, false);
assert.deepStrictEqual(codex.buildArgs({ schema, schemaFile: 'S.json', workDir: 'W' }),
  ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--output-schema', 'S.json', '-C', 'W', '-']);
assert.strictEqual(codex.needsSchemaFile, true);

let events = feed(claude, 'claude-auth-fail.jsonl', 1);
assert.deepStrictEqual(terminal(events), [{ type: 'error', code: 'auth', message: 'Not logged in · Please run /login' }], 'is_error 优先于 subtype');
events = feed(claude, 'claude-success.jsonl', 0);
assert.deepStrictEqual(terminal(events), [{ type: 'result', data: { message: '已改为圆角', patches: [] } }]);
assert.ok(events.some(e => e.type === 'progress'));
// 没有 structured_output 时退回 result 文本。
let parser = claude.createParser();
assert.deepStrictEqual(parser.line('{"type":"result","is_error":false,"result":"{\\"message\\":\\"m\\",\\"patches\\":[]}"}'),
  [{ type: 'result', data: '{"message":"m","patches":[]}' }]);
assert.deepStrictEqual(parser.end(0, ''), [], '已终止后 end 不再产生事件');
parser = claude.createParser();
assert.deepStrictEqual(parser.line('not json'), []);
assert.strictEqual(parser.end(2, 'boom')[0].code, 'exit');

events = feed(codex, 'codex-success.jsonl', 0);
assert.deepStrictEqual(terminal(events), [{ type: 'result', data: '{"message":"一加一等于二。","patches":[]}' }], '配置警告 item 不是失败');
events = feed(codex, 'codex-failed.jsonl', 1);
assert.deepStrictEqual(terminal(events), [{ type: 'error', code: 'auth', message: '401 Unauthorized: please run codex login' }]);
parser = codex.createParser();
parser.line('{"type":"turn.started"}');
assert.deepStrictEqual(parser.line('{"type":"turn.completed"}'), [{ type: 'error', code: 'parse', message: 'Codex 没有返回结果' }]);
parser = codex.createParser();
parser.line('{"type":"error","message":"stream disconnected"}');
const ended = parser.end(1, '');
assert.strictEqual(ended[0].code, 'exit'); assert.match(ended[0].message, /stream disconnected/);
console.log('AI 适配器参数与事件解析检查通过');
```

- [ ] **Step 3: 运行测试确认失败**

Run: `node tests/verify-ai-adapters.js`
Expected: FAIL，`Cannot find module '../ai-adapters/claude'`

- [ ] **Step 4: 实现 `ai-adapters/claude.js`**

```js
'use strict';
/* Claude Code 无头调用：禁用内置工具和 MCP、不加载用户 hooks/插件，按 stream-json 事件解析结果。 */
exports.id = 'claude';
exports.label = 'Claude Code';
exports.command = 'claude';
exports.needsSchemaFile = false;
exports.buildArgs = function (options) {
  return ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '',
    '--strict-mcp-config', '--setting-sources', 'project', '--disable-slash-commands', '--no-session-persistence',
    '--json-schema', JSON.stringify(options.schema)];
};
function authLike(text) { return /not logged in|\/login|authentication|unauthori[sz]ed|invalid api key/i.test(String(text || '')); }
exports.createParser = function () {
  var done = false, authFailed = false;
  function finish(event) { if (done) return []; done = true; return [event]; }
  return {
    line: function (text) {
      var event;
      try { event = JSON.parse(text); } catch (e) { return []; }
      if (!event || typeof event !== 'object' || done) return [];
      if (event.type === 'system' && event.subtype === 'init') return [{ type: 'progress', text: 'Claude Code 已启动' }];
      if (event.type === 'assistant') {
        if (event.error === 'authentication_failed') authFailed = true;
        return [{ type: 'progress', text: 'Claude Code 生成中' }];
      }
      if (event.type !== 'result') return [];
      // 未登录时 subtype 仍为 success，必须以 is_error 判断。
      if (event.is_error) {
        var message = typeof event.result === 'string' && event.result ? event.result : 'Claude Code 返回错误';
        return finish({ type: 'error', code: authFailed || authLike(message) ? 'auth' : 'agent', message: message });
      }
      if (event.structured_output && typeof event.structured_output === 'object') return finish({ type: 'result', data: event.structured_output });
      return finish({ type: 'result', data: typeof event.result === 'string' ? event.result : '' });
    },
    end: function (code, stderrTail) {
      var tail = String(stderrTail || '').trim();
      return finish({ type: 'error', code: authLike(tail) ? 'auth' : 'exit',
        message: 'Claude Code 意外退出（退出码 ' + code + '）' + (tail ? '：' + tail.slice(-200) : '') });
    }
  };
};
```

- [ ] **Step 5: 实现 `ai-adapters/codex.js`**

```js
'use strict';
/* Codex 无头调用：只读沙箱、不保存会话，从 --json 事件流中取最后一条 agent_message 作为结果。 */
exports.id = 'codex';
exports.label = 'Codex';
exports.command = 'codex';
exports.needsSchemaFile = true;
exports.buildArgs = function (options) {
  return ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
    '--output-schema', options.schemaFile, '-C', options.workDir, '-'];
};
function authLike(text) { return /login|401|unauthori[sz]ed|authentication/i.test(String(text || '')); }
exports.createParser = function () {
  var done = false, last = '', lastError = '';
  function finish(event) { if (done) return []; done = true; return [event]; }
  return {
    line: function (text) {
      var event;
      try { event = JSON.parse(text); } catch (e) { return []; }
      if (!event || typeof event !== 'object' || done) return [];
      if (event.type === 'turn.started') return [{ type: 'progress', text: 'Codex 生成中' }];
      if (event.type === 'item.completed' && event.item) {
        // 配置警告也以 type=error 的 item 出现，不代表请求失败。
        if (event.item.type === 'agent_message' && typeof event.item.text === 'string') last = event.item.text;
        if (event.item.type === 'reasoning') return [{ type: 'progress', text: 'Codex 思考中' }];
        return [];
      }
      // 顶层 error 可能是可重试的连接提示，只记下来，等 turn.failed 或进程退出再判定。
      if (event.type === 'error') { lastError = String(event.message || ''); return []; }
      if (event.type === 'turn.failed') {
        var message = String((event.error && event.error.message) || lastError || 'Codex 请求失败');
        return finish({ type: 'error', code: authLike(message) ? 'auth' : 'agent', message: message });
      }
      if (event.type === 'turn.completed') {
        return last ? finish({ type: 'result', data: last }) : finish({ type: 'error', code: 'parse', message: 'Codex 没有返回结果' });
      }
      return [];
    },
    end: function (code, stderrTail) {
      var detail = lastError || String(stderrTail || '').trim().slice(-200);
      return finish({ type: 'error', code: authLike(detail) ? 'auth' : 'exit',
        message: 'Codex 意外退出（退出码 ' + code + '）' + (detail ? '：' + detail : '') });
    }
  };
};
```

- [ ] **Step 6: 运行测试确认通过**

Run: `node tests/verify-ai-adapters.js`
Expected: 输出 `AI 适配器参数与事件解析检查通过`

- [ ] **Step 7: 提交**

```bash
git add ai-adapters/claude.js ai-adapters/codex.js tests/fixtures/ai tests/verify-ai-adapters.js
git commit -m "feat: 添加 Claude Code 与 Codex 无头调用适配器"
```

---

### Task 3: Windows 命令解析 `ai-adapters/resolve.js`

**Files:**
- Create: `ai-adapters/resolve.js`
- Test: `tests/verify-ai-resolve.js`

**Interfaces:**
- Consumes: 无
- Produces: `resolveCommand(name: string, deps: { platform, env, exists(file) → bool, readFile(file) → string }) → { command: string, args: string[] } | null`

- [ ] **Step 1: 写失败的测试**

`tests/verify-ai-resolve.js`：

```js
'use strict';
/* 命令解析：优先 .exe，其次解析 npm .cmd 包装的真实入口，.js 入口用 node 启动。 */
const assert = require('assert');
const { resolveCommand } = require('../ai-adapters/resolve');
const files = {
  'C:\\npm\\claude.cmd': '@ECHO off\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n',
  'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe': '',
  'D:\\node\\codex.cmd': 'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
  'D:\\node\\node_modules\\@openai\\codex\\bin\\codex.js': '',
  'D:\\node\\node.exe': '',
  'E:\\bin\\other.cmd': 'echo nothing'
};
const deps = { platform: 'win32', env: { Path: 'C:\\npm;D:\\node;E:\\bin' }, exists: f => Object.prototype.hasOwnProperty.call(files, f), readFile: f => files[f] };
assert.deepStrictEqual(resolveCommand('claude', deps), { command: 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe', args: [] });
assert.deepStrictEqual(resolveCommand('codex', deps), { command: 'D:\\node\\node.exe', args: ['D:\\node\\node_modules\\@openai\\codex\\bin\\codex.js'] });
assert.strictEqual(resolveCommand('other', deps), null, '无法识别的包装返回 null');
assert.strictEqual(resolveCommand('missing', deps), null);
// 同目录没有 node.exe 时，从 PATH 中找 node。
const noLocalNode = Object.assign({}, files); delete noLocalNode['D:\\node\\node.exe']; noLocalNode['E:\\bin\\node.exe'] = '';
assert.deepStrictEqual(resolveCommand('codex', Object.assign({}, deps, { exists: f => Object.prototype.hasOwnProperty.call(noLocalNode, f), readFile: f => noLocalNode[f] })),
  { command: 'E:\\bin\\node.exe', args: ['D:\\node\\node_modules\\@openai\\codex\\bin\\codex.js'] });
// .exe 直接在 PATH 中时优先使用。
files['C:\\npm\\claude.exe'] = '';
assert.deepStrictEqual(resolveCommand('claude', deps), { command: 'C:\\npm\\claude.exe', args: [] });
// 非 Windows 直接查找可执行文件。
assert.deepStrictEqual(resolveCommand('codex', { platform: 'linux', env: { PATH: '/usr/bin:/opt/bin' }, exists: f => f === '/opt/bin/codex', readFile: () => '' }),
  { command: '/opt/bin/codex', args: [] });
console.log('AI 命令解析检查通过');
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/verify-ai-resolve.js`
Expected: FAIL，`Cannot find module '../ai-adapters/resolve'`

- [ ] **Step 3: 实现 `ai-adapters/resolve.js`**

```js
'use strict';
/* 解析 agent 命令的真实可执行文件，避免经 cmd.exe 启动 npm 的 .cmd 包装（引号、长度和 shell 注入问题）。 */
var path = require('path');
function pathDirs(env, platform) {
  var key = Object.keys(env || {}).find(function (k) { return k.toUpperCase() === 'PATH'; });
  return String(key ? env[key] : '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
}
// npm 生成的包装最后一行形如 "%dp0%\node_modules\...\cli.exe" %*。
function shimTarget(content) {
  var match = /"%dp0%\\([^"]+)"\s*%\*/.exec(String(content || ''));
  return match ? match[1] : '';
}
function resolveCommand(name, deps) {
  var win = deps.platform === 'win32', p = win ? path.win32 : path.posix, dirs = pathDirs(deps.env, deps.platform);
  for (var i = 0; i < dirs.length; i++) {
    var dir = dirs[i];
    if (!win) {
      if (deps.exists(p.join(dir, name))) return { command: p.join(dir, name), args: [] };
      continue;
    }
    var exe = p.join(dir, name + '.exe');
    if (deps.exists(exe)) return { command: exe, args: [] };
    var shim = p.join(dir, name + '.cmd');
    if (!deps.exists(shim)) continue;
    var target = shimTarget(deps.readFile(shim));
    if (!target) continue;
    var full = p.join(dir, target);
    if (!deps.exists(full)) continue;
    if (/\.exe$/i.test(full)) return { command: full, args: [] };
    if (/\.c?js$/i.test(full)) {
      var localNode = p.join(dir, 'node.exe');
      var node = deps.exists(localNode) ? { command: localNode } : (name === 'node' ? null : resolveCommand('node', deps));
      return node ? { command: node.command, args: [full] } : null;
    }
  }
  return null;
}
module.exports = { resolveCommand: resolveCommand };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node tests/verify-ai-resolve.js`
Expected: 输出 `AI 命令解析检查通过`

- [ ] **Step 5: 提交**

```bash
git add ai-adapters/resolve.js tests/verify-ai-resolve.js
git commit -m "feat: 解析 npm 包装背后的 agent 可执行文件"
```

---

### Task 4: 主进程服务 `ai-service.js` 及接入

**Files:**
- Create: `ai-service.js`、`tests/fixtures/fake-agent.js`
- Modify: `main.js`（第 24–27 行 recoveryService 之后接入服务）、`preload.js`（`contextBridge.exposeInMainWorld('pe', …)` 对象末尾）、`package.json`（`build.files`）
- Test: `tests/verify-ai-service.js`

**Interfaces:**
- Consumes: Task 1 `schemaFor`；Task 2 适配器；Task 3 `resolveCommand`
- Produces:
  - `require('./ai-service')(ipcMain, { app, log, dialog, getWindow, isTrustedSender?, env?, spawn?, spawnSync?, execFile?, resolve?, adapters? }) → { cancelAll(), activePid() }`
  - IPC `ai-detect` → `{ agents: [{ id, label, available, version, reason }] }`
  - IPC `ai-run({ agent, mode, prompt })` → `{ ok: true, requestId } | { ok: false, code: 'denied'|'busy'|'agent'|'mode'|'prompt'|'missing'|'spawn', error }`
  - IPC `ai-cancel({ requestId })` → `{ ok }`
  - IPC `ai-get-settings` → `{ defaultAgent, timeoutMs, wholePageTimeoutMs, privacyAcknowledged }`；`ai-save-settings(partial)` → `{ ok, settings?, error?, warning? }`
  - IPC `ai-confirm-pending(label)` → `'apply'|'discard'|'cancel'`；`ai-confirm-privacy` → `boolean`
  - 推送 `ai-event`：`{ requestId, type:'progress', text } | { requestId, type:'result', data } | { requestId, type:'error', code, message }`，`code` 额外包括 `'timeout'|'cancelled'|'spawn'`
  - 环境变量 `PE_AI_AGENT_OVERRIDE`：JSON `{ "command": "...", "args": ["..."] }`，用于测试替换真实 agent（仍按所选适配器解析输出）
  - `window.pe.ai = { detect, run, cancel, getSettings, saveSettings, confirmPending, confirmPrivacy, onEvent }`

- [ ] **Step 1: 写假 agent**

`tests/fixtures/fake-agent.js`：

```js
'use strict';
/* 测试用假 agent：读取 stdin 提示词，按其中的 FAKE_MODE 标记输出 Claude Code 格式的事件流。 */
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', function () {
  const mode = (/FAKE_MODE:([a-z-]+)/.exec(input) || [])[1] || 'success';
  const out = value => process.stdout.write(JSON.stringify(value) + '\n');
  out({ type: 'system', subtype: 'init', cwd: process.cwd() });
  if (mode === 'hang') { setInterval(function () {}, 1000); return; }
  if (mode === 'fail') { process.stderr.write('fake failure\n'); process.exit(3); }
  if (mode === 'auth') {
    out({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' });
    return;
  }
  if (mode === 'invalid') { out({ type: 'result', subtype: 'success', is_error: false, result: 'not json' }); return; }
  const data = { message: '已改为圆角', patches: [{ op: 'style', ref: 'r1', value: null, css: [{ property: 'border-radius', value: '12px' }], name: null, groups: null }] };
  if (mode === 'env') data.env = { runAsNode: process.env.ELECTRON_RUN_AS_NODE || null, cwd: process.cwd(), prompt: input.slice(0, 200) };
  out({ type: 'assistant', message: { content: [{ type: 'text', text: '处理中' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: data });
});
```

- [ ] **Step 2: 写失败的测试**

`tests/verify-ai-service.js`：

```js
'use strict';
/* AI 主进程服务：假 agent 驱动的运行、忙碌、取消、超时、退出码、环境与工作目录。 */
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-service-'));
const fake = path.join(__dirname, 'fixtures', 'fake-agent.js');
function makeService(extra) {
  const handlers = {}, events = [], logs = [];
  const ipc = { handle(name, fn) { handlers[name] = fn; }, on() {} };
  const win = { isDestroyed: () => false, webContents: { send: (channel, event) => { assert.strictEqual(channel, 'ai-event'); events.push(event); } } };
  const service = require('../ai-service')(ipc, Object.assign({
    app: { getPath: () => dir }, log: m => logs.push(m), getWindow: () => win,
    isTrustedSender: event => event === 'trusted',
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', PE_AI_AGENT_OVERRIDE: JSON.stringify({ command: process.execPath, args: [fake] }) }),
    dialog: { showMessageBox: async () => ({ response: 1 }) }
  }, extra || {}));
  return { handlers, events, logs, service };
}
function waitTerminal(events, id, ms) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    (function poll() {
      const hit = events.find(e => e.requestId === id && e.type !== 'progress');
      if (hit) return resolve(hit);
      if (Date.now() - started > (ms || 10000)) return reject(new Error('等待 AI 事件超时'));
      setTimeout(poll, 20);
    })();
  });
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return false; } }
(async function () {
  const s = makeService();
  assert.strictEqual((await s.handlers['ai-run']('stranger', { agent: 'claude', mode: 'edit', prompt: 'x' })).code, 'denied');
  assert.strictEqual((await s.handlers['ai-run']('trusted', { agent: 'nope', mode: 'edit', prompt: 'x' })).code, 'agent');
  assert.strictEqual((await s.handlers['ai-run']('trusted', { agent: 'claude', mode: 'zzz', prompt: 'x' })).code, 'mode');
  assert.strictEqual((await s.handlers['ai-run']('trusted', { agent: 'claude', mode: 'edit', prompt: '' })).code, 'prompt');

  // 成功：结果来自 structured_output；子进程环境移除 ELECTRON_RUN_AS_NODE；工作目录为空目录并在结束后删除。
  let run = await s.handlers['ai-run']('trusted', { agent: 'claude', mode: 'edit', prompt: 'FAKE_MODE:env 改成圆角' });
  assert.ok(run.ok && /^[a-f0-9]{16}$/.test(run.requestId));
  let done = await waitTerminal(s.events, run.requestId);
  assert.strictEqual(done.type, 'result');
  assert.strictEqual(done.data.env.runAsNode, null);
  assert.strictEqual(path.basename(done.data.env.cwd), run.requestId);
  assert.match(done.data.env.prompt, /改成圆角/, '提示词经 stdin 传入');
  assert.ok(s.events.some(e => e.requestId === run.requestId && e.type === 'progress'));
  await new Promise(r => setTimeout(r, 100));
  assert.ok(!fs.existsSync(path.join(dir, 'ai-work', run.requestId)), '工作目录已清理');

  // 忙碌与取消：取消后进程被结束。
  run = await s.handlers['ai-run']('trusted', { agent: 'claude', mode: 'edit', prompt: 'FAKE_MODE:hang' });
  assert.strictEqual((await s.handlers['ai-run']('trusted', { agent: 'claude', mode: 'edit', prompt: 'x' })).code, 'busy');
  await new Promise(r => setTimeout(r, 300));
  const pid = s.service.activePid();
  assert.ok(pid && alive(pid));
  assert.deepStrictEqual(await s.handlers['ai-cancel']('trusted', { requestId: run.requestId }), { ok: true });
  done = await waitTerminal(s.events, run.requestId);
  assert.deepStrictEqual([done.type, done.code], ['error', 'cancelled']);
  await new Promise(r => setTimeout(r, 1000));
  assert.ok(!alive(pid), '取消后进程树被结束');

  // 超时：设置最小 1 秒。
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { timeoutMs: 10 })).ok, false, '超时低于 1 秒被拒绝');
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { timeoutMs: 1000 })).ok, true);
  run = await s.handlers['ai-run']('trusted', { agent: 'claude', mode: 'edit', prompt: 'FAKE_MODE:hang' });
  done = await waitTerminal(s.events, run.requestId, 5000);
  assert.deepStrictEqual([done.type, done.code], ['error', 'timeout']);
  assert.match(done.message, /超时（1 秒）/);
  await s.handlers['ai-save-settings']('trusted', { timeoutMs: 240000 });

  // 非零退出与未登录。
  run = await s.handlers['ai-run']('trusted', { agent: 'claude', mode: 'edit', prompt: 'FAKE_MODE:fail' });
  done = await waitTerminal(s.events, run.requestId);
  assert.deepStrictEqual([done.type, done.code], ['error', 'exit']);
  assert.match(done.message, /退出码 3/);
  assert.ok(s.logs.some(m => /fake failure/.test(m)), 'stderr 写入日志');
  run = await s.handlers['ai-run']('trusted', { agent: 'claude', mode: 'edit', prompt: 'FAKE_MODE:auth' });
  assert.strictEqual((await waitTerminal(s.events, run.requestId)).code, 'auth');

  // 设置持久化与默认值。
  const settings = await s.handlers['ai-get-settings']('trusted');
  assert.deepStrictEqual(settings, { defaultAgent: 'claude', timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false });
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { defaultAgent: 'codex' })).settings.defaultAgent, 'codex');
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { defaultAgent: 'evil' })).ok, false);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8')).defaultAgent, 'codex');
  assert.strictEqual(await s.handlers['ai-confirm-pending']('trusted', '保存'), 'discard', '按钮顺序：应用、放弃、取消');
  assert.strictEqual(await s.handlers['ai-confirm-privacy']('trusted'), false);

  // 没有覆盖时走解析器；解析失败报告未安装。
  const env = Object.assign({}, process.env); delete env.PE_AI_AGENT_OVERRIDE;
  const missing = makeService({ env, resolve: () => null, execFile: (cmd, args, opts, cb) => cb(new Error('nope')) });
  assert.strictEqual((await missing.handlers['ai-run']('trusted', { agent: 'codex', mode: 'edit', prompt: 'x' })).code, 'missing');
  const detected = await missing.handlers['ai-detect']('trusted');
  assert.deepStrictEqual(detected.agents.map(a => [a.id, a.available]), [['claude', false], ['codex', false]]);
  const found = makeService({ env, resolve: name => ({ command: name + '.exe', args: [] }), execFile: (cmd, args, opts, cb) => cb(null, cmd === 'claude.exe' ? '2.1.330 (Claude Code)\n' : 'codex-cli 0.167.0\n') });
  assert.deepStrictEqual((await found.handlers['ai-detect']('trusted')).agents.map(a => a.version), ['2.1.330 (Claude Code)', 'codex-cli 0.167.0']);
  s.service.cancelAll();
  console.log('AI 主进程服务运行、忙碌、取消、超时、退出、设置与探测检查通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
```

- [ ] **Step 3: 运行测试确认失败**

Run: `node tests/verify-ai-service.js`
Expected: FAIL，`Cannot find module '../ai-service'`

- [ ] **Step 4: 实现 `ai-service.js`**

```js
'use strict';
/* AI 助手主进程服务：探测本机 agent、无头启动、超时与取消、设置持久化。agent 只在这里启动。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const protocol = require('./src/ai-protocol');
const { resolveCommand } = require('./ai-adapters/resolve');
const DEFAULT_ADAPTERS = { claude: require('./ai-adapters/claude'), codex: require('./ai-adapters/codex') };
const DEFAULT_SETTINGS = { defaultAgent: 'claude', timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false };

module.exports = function (ipcMain, options) {
  const adapters = options.adapters || DEFAULT_ADAPTERS;
  const spawn = options.spawn || childProcess.spawn;
  const spawnSync = options.spawnSync || childProcess.spawnSync;
  const execFile = options.execFile || childProcess.execFile;
  const baseEnv = options.env || process.env;
  const log = options.log || function () {};
  let active = null;

  function trusted(event) { return !options.isTrustedSender || options.isTrustedSender(event); }
  function childEnv() {
    const env = {};
    Object.keys(baseEnv).forEach(function (key) { if (key.toUpperCase() !== 'ELECTRON_RUN_AS_NODE') env[key] = baseEnv[key]; });
    return env;
  }
  function isFile(file) { try { return fs.statSync(file).isFile(); } catch (e) { return false; } }
  function resolveAgent(id) {
    if (baseEnv.PE_AI_AGENT_OVERRIDE) {
      try {
        const value = JSON.parse(baseEnv.PE_AI_AGENT_OVERRIDE);
        if (value && typeof value.command === 'string') return { command: value.command, args: Array.isArray(value.args) ? value.args.map(String) : [] };
      } catch (e) { log('PE_AI_AGENT_OVERRIDE 无效: ' + e.message); }
      return null;
    }
    return (options.resolve || resolveCommand)(adapters[id].command, { platform: process.platform, env: baseEnv, exists: isFile, readFile: function (f) { return fs.readFileSync(f, 'utf8'); } });
  }
  function emit(event) {
    const win = options.getWindow && options.getWindow();
    if (win && !(win.isDestroyed && win.isDestroyed()) && win.webContents) win.webContents.send('ai-event', event);
  }

  // ---------- 设置：与自定义组件相同的目录兜底顺序 ----------
  function settingPaths() {
    const result = [];
    ['userData', 'documents', 'temp'].forEach(function (name) {
      try { result.push(path.join(options.app.getPath(name), name === 'userData' ? 'ai-settings.json' : 'proto-editor-ai-settings.json')); } catch (e) { /* 该目录不可用时跳过。 */ }
    });
    result.push(path.join(__dirname, 'ai-settings.json'));
    return result;
  }
  function validSettings(value) {
    return value && Object.prototype.hasOwnProperty.call(adapters, value.defaultAgent) &&
      Number.isInteger(value.timeoutMs) && value.timeoutMs >= 1000 && value.timeoutMs <= 3600000 &&
      Number.isInteger(value.wholePageTimeoutMs) && value.wholePageTimeoutMs >= 1000 && value.wholePageTimeoutMs <= 3600000 &&
      typeof value.privacyAcknowledged === 'boolean';
  }
  let memorySettings = null;
  function loadSettings() {
    if (memorySettings) return Object.assign({}, memorySettings);
    const paths = settingPaths();
    for (let i = 0; i < paths.length; i++) {
      try {
        const value = Object.assign({}, DEFAULT_SETTINGS, JSON.parse(fs.readFileSync(paths[i], 'utf8')));
        if (validSettings(value)) { memorySettings = value; return Object.assign({}, value); }
      } catch (e) { /* 文件不存在或无效时检查下一个位置。 */ }
    }
    return Object.assign({}, DEFAULT_SETTINGS);
  }
  function saveSettings(partial) {
    const next = Object.assign(loadSettings(), partial || {});
    if (!validSettings(next)) return { ok: false, error: 'AI 设置无效：超时需在 1–3600 秒之间，agent 需为 claude 或 codex' };
    const paths = settingPaths(); let error = '';
    for (let i = 0; i < paths.length; i++) {
      try {
        fs.mkdirSync(path.dirname(paths[i]), { recursive: true });
        fs.writeFileSync(paths[i], JSON.stringify(next, null, 2), 'utf8');
        memorySettings = next;
        return { ok: true, settings: Object.assign({}, next) };
      } catch (e) { error = String(e.message || e); }
    }
    memorySettings = next;
    return { ok: true, settings: Object.assign({}, next), warning: 'AI 设置无法写入磁盘，仅本次运行有效：' + error };
  }

  // ---------- 进程生命周期 ----------
  function killTree(child) {
    if (!child || child.exitCode !== null) return;
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      else {
        process.kill(-child.pid, 'SIGTERM');
        setTimeout(function () { try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* 已退出。 */ } }, 2000).unref();
      }
    } catch (e) { try { child.kill('SIGKILL'); } catch (ignored) { /* 已退出。 */ } }
  }
  function removeQuietly(target) { try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) { log('清理 AI 工作目录失败: ' + e.message); } }

  ipcMain.handle('ai-detect', async function (event) {
    if (!trusted(event)) return { agents: [] };
    const ids = Object.keys(adapters);
    const agents = await Promise.all(ids.map(function (id) {
      const target = resolveAgent(id);
      if (!target) return { id: id, label: adapters[id].label, available: false, version: '', reason: '未安装或不在 PATH 中' };
      return new Promise(function (resolve) {
        try {
          execFile(target.command, target.args.concat(['--version']), { timeout: 5000, windowsHide: true, env: childEnv() }, function (error, stdout) {
            const version = String(stdout || '').trim().split(/\r?\n/)[0];
            resolve(error ? { id: id, label: adapters[id].label, available: false, version: '', reason: '无法运行：' + (error.message || error) }
              : { id: id, label: adapters[id].label, available: true, version: version, reason: '' });
          });
        } catch (e) { resolve({ id: id, label: adapters[id].label, available: false, version: '', reason: '无法运行：' + e.message }); }
      });
    }));
    return { agents: agents };
  });

  ipcMain.handle('ai-run', async function (event, payload) {
    if (!trusted(event)) return { ok: false, code: 'denied', error: '拒绝访问' };
    if (active) return { ok: false, code: 'busy', error: '已有 AI 请求正在运行' };
    const adapter = payload && Object.prototype.hasOwnProperty.call(adapters, payload.agent) ? adapters[payload.agent] : null;
    if (!adapter) return { ok: false, code: 'agent', error: '未知的 agent' };
    let schema;
    try { schema = protocol.schemaFor(payload.mode); } catch (e) { return { ok: false, code: 'mode', error: e.message }; }
    if (typeof payload.prompt !== 'string' || !payload.prompt || payload.prompt.length > 400000) return { ok: false, code: 'prompt', error: '提示词为空或过长' };
    const target = resolveAgent(payload.agent);
    if (!target) return { ok: false, code: 'missing', error: adapter.label + ' 未安装或不在 PATH 中' };
    const id = crypto.randomBytes(8).toString('hex');
    const root = path.join(options.app.getPath('userData'), 'ai-work');
    const workDir = path.join(root, id), schemaFile = path.join(root, id + '.schema.json');
    try {
      fs.mkdirSync(workDir, { recursive: true });
      if (adapter.needsSchemaFile) fs.writeFileSync(schemaFile, JSON.stringify(schema), 'utf8');
    } catch (e) { return { ok: false, code: 'spawn', error: '无法创建 AI 工作目录：' + e.message }; }
    const timeoutMs = loadSettings().timeoutMs;
    let child;
    try {
      child = spawn(target.command, target.args.concat(adapter.buildArgs({ schema: schema, schemaFile: schemaFile, workDir: workDir })), {
        cwd: workDir, env: childEnv(), windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      removeQuietly(workDir); removeQuietly(schemaFile);
      return { ok: false, code: 'spawn', error: '无法启动 ' + adapter.label + '：' + e.message };
    }
    const parser = adapter.createParser();
    let buffer = '', stderr = '';
    active = { id: id, child: child, finished: false, timer: null };
    function finish(result) {
      if (!active || active.id !== id || active.finished) return;
      active.finished = true; clearTimeout(active.timer);
      if (result.type === 'error') {
        log('AI 请求失败（' + adapter.id + '）：' + result.message + (stderr ? ' | stderr: ' + stderr : ''));
        killTree(child);
      } else {
        // 已得到结果但进程迟迟不退出时，给 3 秒收尾后结束。
        setTimeout(function () { killTree(child); }, 3000).unref();
      }
      active = null;
      emit(Object.assign({ requestId: id }, result));
    }
    // Windows 不能删除仍被进程用作工作目录的文件夹，清理放到进程关闭之后。
    function cleanup() { removeQuietly(workDir); removeQuietly(schemaFile); }
    function deliver(result) {
      if (result.type === 'progress') emit({ requestId: id, type: 'progress', text: result.text });
      else finish(result);
    }
    active.timer = setTimeout(function () {
      finish({ type: 'error', code: 'timeout', message: adapter.label + ' 超时（' + Math.round(timeoutMs / 1000) + ' 秒）' });
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function (chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
        if (line) parser.line(line).forEach(deliver);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', function (chunk) { stderr = (stderr + chunk).slice(-2048); });
    child.on('error', function (e) { finish({ type: 'error', code: 'spawn', message: '无法启动 ' + adapter.label + '：' + e.message }); cleanup(); });
    child.on('close', function (code) {
      if (buffer.trim()) parser.line(buffer.trim()).forEach(deliver);
      buffer = '';
      parser.end(code, stderr).forEach(deliver);
      cleanup();
    });
    child.stdin.on('error', function () { /* 进程提前退出时写入 stdin 会报错，由 close 事件统一处理。 */ });
    child.stdin.end(payload.prompt, 'utf8');
    return { ok: true, requestId: id };
  });

  ipcMain.handle('ai-cancel', async function (event, payload) {
    if (!trusted(event) || !active || !payload || payload.requestId !== active.id) return { ok: false };
    const current = active;
    killTree(current.child);
    if (active === current && !current.finished) {
      current.finished = true; clearTimeout(current.timer); active = null;
      emit({ requestId: current.id, type: 'error', code: 'cancelled', message: '已取消' });
    }
    return { ok: true };
  });

  ipcMain.handle('ai-get-settings', async function (event) { return trusted(event) ? loadSettings() : null; });
  ipcMain.handle('ai-save-settings', async function (event, partial) {
    if (!trusted(event)) return { ok: false, error: '拒绝访问' };
    const allowed = {};
    ['defaultAgent', 'timeoutMs', 'wholePageTimeoutMs', 'privacyAcknowledged'].forEach(function (key) {
      if (partial && Object.prototype.hasOwnProperty.call(partial, key)) allowed[key] = partial[key];
    });
    return saveSettings(allowed);
  });
  ipcMain.handle('ai-confirm-pending', async function (event, label) {
    if (!trusted(event) || !options.dialog) return 'cancel';
    const result = await options.dialog.showMessageBox(options.getWindow && options.getWindow(), {
      type: 'question', buttons: ['应用', '放弃', '取消'], defaultId: 0, cancelId: 2, noLink: true,
      message: '有待确认的 AI 修改', detail: '继续「' + String(label || '当前操作').slice(0, 20) + '」前，请选择如何处理画布上的 AI 预览。' });
    return ['apply', 'discard', 'cancel'][result.response] || 'cancel';
  });
  ipcMain.handle('ai-confirm-privacy', async function (event) {
    if (!trusted(event) || !options.dialog) return false;
    const result = await options.dialog.showMessageBox(options.getWindow && options.getWindow(), {
      type: 'info', buttons: ['继续', '取消'], defaultId: 0, cancelId: 1, noLink: true,
      message: 'AI 助手会把所选元件的 HTML 和页面概要发送给所选 agent 的服务商处理',
      detail: 'agent 使用你在本机已登录的账号。确认后不再提示。' });
    if (result.response !== 0) return false;
    saveSettings({ privacyAcknowledged: true });
    return true;
  });

  return {
    cancelAll: function () { if (active) { killTree(active.child); clearTimeout(active.timer); active = null; } },
    activePid: function () { return active && active.child ? active.child.pid : 0; }
  };
};
```

- [ ] **Step 5: 运行服务测试确认通过**

Run: `node tests/verify-ai-service.js`
Expected: 输出 `AI 主进程服务运行、忙碌、取消、超时、退出、设置与探测检查通过`

- [ ] **Step 6: 接入 `main.js`**

在第 27 行（`recoveryService` 的 `});` 之后）插入：

```js
// AI 助手：agent 只在主进程启动；只接受编辑器主窗口发来的请求。
const aiService = require('./ai-service')(ipcMain, {
  app: app, log: logLine, dialog: dialog, getWindow: function () { return mainWindow; },
  isTrustedSender: function (event) { return !!(mainWindow && event && event.sender === mainWindow.webContents); }
});
if (app.on) app.on('will-quit', function () { aiService.cancelAll(); });
```

- [ ] **Step 7: 接入 `preload.js`**

在 `setShortcutCapture: …` 这一行末尾加逗号，并在其后、`});` 之前加入：

```js
  // AI 助手：请求与事件全部经主进程，渲染层不接触子进程。
  ai: {
    detect: () => ipcRenderer.invoke('ai-detect'),
    run: (payload) => ipcRenderer.invoke('ai-run', payload),
    cancel: (requestId) => ipcRenderer.invoke('ai-cancel', { requestId }),
    getSettings: () => ipcRenderer.invoke('ai-get-settings'),
    saveSettings: (settings) => ipcRenderer.invoke('ai-save-settings', settings),
    confirmPending: (label) => ipcRenderer.invoke('ai-confirm-pending', label),
    confirmPrivacy: () => ipcRenderer.invoke('ai-confirm-privacy'),
    onEvent: (callback) => ipcRenderer.on('ai-event', (_event, value) => callback(value))
  }
```

- [ ] **Step 8: 更新 `package.json` 的 `build.files`**

```json
"files": ["main.js", "preload.js", "page-service.js", "custom-components.js", "recovery-service.js", "ai-service.js", "ai-adapters/**/*", "src/**/*"],
```

- [ ] **Step 9: 运行全部离线测试**

Run: `npm test`
Expected: 全部通过（包括新增的 4 个 `verify-ai-*.js`），无失败

- [ ] **Step 10: 提交**

```bash
git add ai-service.js tests/fixtures/fake-agent.js tests/verify-ai-service.js main.js preload.js package.json
git commit -m "feat: 添加 AI 助手主进程服务并接入预加载接口"
```

---

### Task 5: webview 命令 `ai-context` 与 `ai-preview`

**Files:**
- Modify: `src/inject.js`（在 `applyHistory` 函数结束之后插入 AI 函数块；在 `pe-command` 的 `switch` 中 `case 'history-apply':` 分支之后插入两个 case）
- Test: `tests/verify-ai-guest.js`

**Interfaces:**
- Consumes: inject.js 现有 `makeSelector`、`selectionAncestors`、`setDirectText`、`beginHistory`、`captureHistory`、`historyRecords`、`historyObserver`、`validInteraction`、`isLayerLocked`、`readPrototypeTheme`、`refreshOverlay`
- Produces（回执统一走 `sendToHost('pe-ai-result', …)`）：
  - 命令 `{ cmd:'ai-context', request, selector, selectors? }` → `{ request, ok:true, refs: {r1: selector…}, context: { title, selected:[{ ref, html, styles, ancestors }], outline: string[], cssVariables, theme } } | { request, ok:false, error }`
  - 命令 `{ cmd:'ai-preview', request, previewId, patches: editorPatch[] }` → `{ request, ok:true, results:[{ index, ok, reason }], undoable: boolean }`；成功应用的补丁以 `{ id: previewId, type:'batch' }` 记入 `historyRecords[previewId]`，之后可用现有 `history-apply` 撤销/重做

- [ ] **Step 1: 写失败的测试**

`tests/verify-ai-guest.js`：

```js
'use strict';
/* webview 侧 AI 命令：上下文清洗与 ref 分配；预览记入就地历史，可整体撤销和重做。 */
const assert = require('assert'), fs = require('fs');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><head><title>订单页</title><style>:root{--primary:#1677ff;--gap:8px} .card{padding:4px}</style></head><body>' +
  '<div id="card" class="card pe-hover" data-pe-test="1"><button id="btn" class="primary">提交</button><span>说明</span><script>var leaked=1</script></div>' +
  '<p id="tip">提示</p></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window, d = w.document, messages = []; let listener;
w.require = () => ({ ipcRenderer: { sendToHost: (...a) => messages.push(a), on: (_, fn) => { listener = fn; } } });
w.eval(fs.readFileSync('src/inject.js', 'utf8')); d.dispatchEvent(new w.Event('DOMContentLoaded'));
function ask(cmd) { listener(null, cmd); return messages.filter(a => a[0] === 'pe-ai-result' && a[1].request === cmd.request).at(-1)[1]; }

const ctx = ask({ cmd: 'ai-context', request: 'c1', selector: '#card' });
assert.strictEqual(ctx.ok, true);
assert.deepStrictEqual(ctx.refs, { r1: '#card', r2: '#btn', r3: '#card > span:nth-child(2)', r4: '#card > script:nth-child(3)' });
const html = ctx.context.selected[0].html;
assert.strictEqual(ctx.context.selected[0].ref, 'r1');
assert.match(html, /^<div id="card" class="card" data-ref="r1">/);
assert.match(html, /data-ref="r2"/);
assert.doesNotMatch(html, /pe-hover|data-pe-test|<script|leaked/, '移除编辑器标记和脚本');
assert.strictEqual(typeof ctx.context.selected[0].styles.display, 'string');
assert.ok(Array.isArray(ctx.context.selected[0].ancestors));
assert.strictEqual(ctx.context.title, '订单页');
assert.deepStrictEqual(ctx.context.cssVariables, { '--primary': '#1677ff', '--gap': '8px' });
assert.ok(ctx.context.outline.some(line => /^div#card\.card/.test(line)));
assert.ok(ctx.context.outline.some(line => /^  button#btn\.primary 「提交」/.test(line)));
assert.ok(!ctx.context.outline.some(line => /script/.test(line)));
assert.deepStrictEqual(ask({ cmd: 'ai-context', request: 'c2', selector: '#missing' }), { request: 'c2', ok: false, error: '所选元件已失效，请重新选择' });

const preview = ask({ cmd: 'ai-preview', request: 'p1', previewId: 'ai-test-1', patches: [
  { type: 'style', selector: '#btn', css: { 'border-radius': '12px' }, important: true },
  { type: 'text', selector: '#btn', value: '确定' },
  { type: 'attr', selector: '#tip', name: 'title', value: '说明文字' },
  { type: 'style', selector: '#missing', css: { color: 'red' }, important: true },
  { type: 'interaction', selector: '#btn', action: { interactions: [{ trigger: 'click', actions: [{ type: 'hide', target: '#nope' }] }] } },
  { type: 'delete', selector: '#tip' }
] });
assert.deepStrictEqual(preview.results.map(r => r.ok), [true, true, true, false, false, true]);
assert.match(preview.results[3].reason, /不存在或不唯一/);
assert.match(preview.results[4].reason, /交互目标或链接无效/);
assert.strictEqual(preview.undoable, true);
const btn = d.getElementById('btn'), tip = d.getElementById('tip');
assert.strictEqual(btn.style.getPropertyValue('border-radius'), '12px');
assert.strictEqual(btn.style.getPropertyPriority('border-radius'), 'important');
assert.strictEqual(btn.textContent, '确定');
assert.strictEqual(tip.getAttribute('title'), '说明文字');
assert.strictEqual(tip.style.display, 'none');
assert.ok(!messages.some(a => a[0] === 'pe-patch'), '预览不产生补丁');

listener(null, { cmd: 'history-apply', direction: 'undo', ids: ['ai-test-1'], request: 'h1' });
assert.strictEqual(messages.filter(a => a[0] === 'pe-history-result').at(-1)[1].ok, true);
assert.strictEqual(btn.style.getPropertyValue('border-radius'), '');
assert.strictEqual(btn.textContent, '提交');
assert.strictEqual(tip.hasAttribute('title'), false);
assert.strictEqual(tip.style.display, '');
listener(null, { cmd: 'history-apply', direction: 'redo', ids: ['ai-test-1'], request: 'h2' });
assert.strictEqual(btn.textContent, '确定');
assert.strictEqual(tip.style.display, 'none');
const none = ask({ cmd: 'ai-preview', request: 'p2', previewId: 'ai-test-2', patches: [{ type: 'text', selector: '#missing', value: 'x' }] });
assert.deepStrictEqual([none.results[0].ok, none.undoable], [false, false]);
console.log('webview AI 上下文与预览检查通过');
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/verify-ai-guest.js`
Expected: FAIL，读取 `ctx` 时报 `Cannot read properties of undefined`（尚无 `pe-ai-result` 回执）

- [ ] **Step 3: 在 `applyHistory` 之后插入 AI 函数块**

在 `src/inject.js` 中 `function applyHistory(cmd) { … }` 结束的 `}` 之后（`var nudgeGroup = '' …` 之前）插入：

```js
  // ---------- AI 助手：上下文与待确认预览 ----------
  var AI_STYLE_KEYS = ['display', 'position', 'width', 'height', 'margin', 'padding', 'gap', 'font-family', 'font-size',
    'font-weight', 'line-height', 'color', 'background-color', 'border', 'border-radius', 'box-shadow', 'opacity'];
  var AI_MAX_REFS = 60, AI_MAX_HTML = 8000, AI_MAX_OUTLINE = 80;
  function aiSlice(list) { return Array.prototype.slice.call(list || []); }
  function aiQuery(selector) {
    try { var list = document.querySelectorAll(selector); return list.length === 1 ? list[0] : null; } catch (e) { return null; }
  }
  // 清洗副本：去掉脚本、编辑器 class 和 data-pe-*（data-pe-insert 保留，用于定位插入元件）。
  function aiCleanClone(root) {
    aiSlice(root.querySelectorAll('script, style, #pe-overlay, #pe-guides, #pe-editbox')).forEach(function (node) { node.remove(); });
    [root].concat(aiSlice(root.querySelectorAll('*'))).forEach(function (el) {
      aiSlice(el.classList).forEach(function (name) { if (name.indexOf('pe-') === 0) el.classList.remove(name); });
      if (el.hasAttribute('class') && !el.getAttribute('class').trim()) el.removeAttribute('class');
      aiSlice(el.attributes).forEach(function (attr) {
        if (attr.name.indexOf('data-pe-') === 0 && attr.name !== 'data-pe-insert') el.removeAttribute(attr.name);
      });
    });
  }
  function aiOutline(node, depth, lines) {
    aiSlice(node.children).forEach(function (child) {
      if (lines.length >= AI_MAX_OUTLINE || /^(SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE)$/.test(child.tagName) || /^pe-/.test(child.id || '')) return;
      var cls = typeof child.className === 'string' ? child.className.split(/\s+/).filter(function (c) { return c && c.indexOf('pe-') !== 0; }).slice(0, 2).join('.') : '';
      var own = aiSlice(child.childNodes).filter(function (n) { return n.nodeType === 3; }).map(function (n) { return n.nodeValue; })
        .join(' ').replace(/\s+/g, ' ').trim().slice(0, 40);
      lines.push(new Array(depth + 1).join('  ') + child.tagName.toLowerCase() + (child.id ? '#' + child.id : '') + (cls ? '.' + cls : '') + (own ? ' 「' + own + '」' : ''));
      if (depth < 2) aiOutline(child, depth + 1, lines);
    });
  }
  function aiCssVariables() {
    var vars = {};
    aiSlice(document.styleSheets).forEach(function (sheet) {
      var rules;
      try { rules = sheet.cssRules; } catch (e) { return; }
      aiSlice(rules).forEach(function (rule) {
        if (!rule.style || !/(^|,)\s*:root\s*(,|$)/.test(rule.selectorText || '')) return;
        for (var i = 0; i < rule.style.length && Object.keys(vars).length < 40; i++) {
          var name = rule.style[i];
          if (name.indexOf('--') === 0) vars[name] = rule.style.getPropertyValue(name).trim();
        }
      });
    });
    return vars;
  }
  function collectAiContext(cmd) {
    var selectors = Array.isArray(cmd.selectors) && cmd.selectors.length ? cmd.selectors : [cmd.selector];
    var refs = {}, count = 0, selected = [];
    for (var i = 0; i < selectors.length; i++) {
      var target = aiQuery(selectors[i]);
      if (!target || !document.body.contains(target)) return { ok: false, error: '所选元件已失效，请重新选择' };
      // 原件与副本的后代顺序一致，按位置把 ref 写到副本上，不改动原型 DOM。
      var clone = target.cloneNode(true);
      var originals = [target].concat(aiSlice(target.querySelectorAll('*'))), copies = [clone].concat(aiSlice(clone.querySelectorAll('*')));
      for (var j = 0; j < originals.length && (count < AI_MAX_REFS || j === 0); j++) {
        var ref = 'r' + (++count);
        refs[ref] = makeSelector(originals[j]);
        copies[j].setAttribute('data-ref', ref);
      }
      aiCleanClone(clone);
      var html = clone.outerHTML;
      if (html.length > AI_MAX_HTML) html = html.slice(0, AI_MAX_HTML) + '<!-- 已截断 -->';
      var computed = window.getComputedStyle(target), styles = {};
      AI_STYLE_KEYS.forEach(function (key) { styles[key] = computed.getPropertyValue(key); });
      selected.push({ ref: clone.getAttribute('data-ref'), html: html, styles: styles,
        ancestors: selectionAncestors(target).map(function (item) { return item.label; }) });
    }
    var outline = [];
    aiOutline(document.body, 0, outline);
    var theme = null;
    try { theme = readPrototypeTheme(); } catch (e) { theme = null; }
    return { ok: true, refs: refs, context: { title: document.title || '', selected: selected, outline: outline, cssVariables: aiCssVariables(), theme: theme } };
  }
  // 返回空字符串表示已应用；先校验再改动，失败的补丁不留下半截修改。
  function applyAiPatch(p) {
    var el = p && p.selector ? aiQuery(p.selector) : null;
    if (!el || !document.body.contains(el)) return '目标元件不存在或不唯一';
    if (typeof isLayerLocked === 'function' && isLayerLocked(el)) return '目标元件已锁定';
    try {
      if (p.type === 'text') { if (typeof p.value !== 'string') return '文字无效'; setDirectText(el, p.value); return ''; }
      if (p.type === 'style') {
        var keys = Object.keys(p.css || {});
        if (!keys.length) return '样式为空';
        var probe = document.createElement('div');
        for (var i = 0; i < keys.length; i++) {
          var value = p.css[keys[i]];
          if (value == null || value === '' || keys[i].indexOf('--') === 0) continue;
          probe.style.setProperty(keys[i], value, 'important');
          if (!probe.style.getPropertyValue(keys[i])) return '样式值无效：' + keys[i];
        }
        keys.forEach(function (k) {
          if (p.css[k] == null || p.css[k] === '') el.style.removeProperty(k);
          else el.style.setProperty(k, p.css[k], 'important');
        });
        return '';
      }
      if (p.type === 'attr') {
        if (typeof p.name !== 'string' || /^on/i.test(p.name)) return '属性无效';
        if (p.value == null) el.removeAttribute(p.name); else el.setAttribute(p.name, String(p.value));
        return '';
      }
      if (p.type === 'delete') { el.style.setProperty('display', 'none', 'important'); return ''; }
      if (p.type === 'interaction') {
        if (!p.action || !validInteraction(p.action)) return '交互目标或链接无效';
        el.setAttribute('data-pe-interaction', JSON.stringify(p.action));
        return '';
      }
    } catch (e) { return '应用失败：' + (e && e.message || e); }
    return '不支持的修改类型';
  }
  function previewAiPatches(cmd) {
    var results = [], applied = [];
    beginHistory();
    (Array.isArray(cmd.patches) ? cmd.patches : []).forEach(function (patch, index) {
      var reason = patch && typeof patch === 'object' ? applyAiPatch(patch) : '补丁格式无效';
      results.push({ index: index, ok: !reason, reason: reason });
      if (!reason) applied.push(patch);
    });
    var undoable = false;
    if (applied.length && typeof cmd.previewId === 'string' && cmd.previewId) {
      captureHistory({ id: cmd.previewId, type: 'batch', patches: applied });
      undoable = !!historyRecords[cmd.previewId];
    } else if (historyObserver) { historyObserver.disconnect(); historyObserver = null; }
    refreshOverlay();
    return { ok: true, results: results, undoable: undoable };
  }
```

- [ ] **Step 4: 在 `pe-command` 中加入两个 case**

在 `case 'history-apply': … break;` 之后插入：

```js
      case 'ai-context':
        ipcRenderer.sendToHost('pe-ai-result', Object.assign({ request: cmd.request }, collectAiContext(cmd)), guestSession);
        break;
      case 'ai-preview':
        ipcRenderer.sendToHost('pe-ai-result', Object.assign({ request: cmd.request }, previewAiPatches(cmd)), guestSession);
        break;
```

- [ ] **Step 5: 运行测试确认通过**

Run: `node tests/verify-ai-guest.js`
Expected: 输出 `webview AI 上下文与预览检查通过`

如果 `ref` 断言中 `r3`/`r4` 的选择器不同，说明 `makeSelector` 对无 id 元素的输出格式与预期不符：用 `console.log(ctx.refs)` 打印实际值核对后，按实际格式更新断言（不改 `makeSelector`）。

如果 `cssVariables` 在 jsdom 中为 `{}`，先在 jsdom 里确认 `rule.style` 是否枚举自定义属性；不枚举时把 `aiCssVariables` 改为从 `rule.style.cssText` 用 `/(--[\w-]+)\s*:\s*([^;]+)/g` 提取，两种环境都能工作，再跑测试。

- [ ] **Step 6: 运行现有 guest 测试，确认没有回归**

Run: `node tests/verify-undo-guest.js && node tests/verify-interaction-guest.js && node tests/verify-multi-interaction-guest.js`
Expected: 全部通过

- [ ] **Step 7: 提交**

```bash
git add src/inject.js tests/verify-ai-guest.js
git commit -m "feat: webview 支持 AI 上下文采集与待确认预览"
```

---

### Task 6: AI 页签模块 `src/ai-panel.js`

**Files:**
- Create: `src/ai-panel.js`
- Test: `tests/verify-ai-panel.js`

**Interfaces:**
- Consumes: Task 1 `PEAiProtocol`；Task 4 `window.pe.ai` 的形状（测试中用假对象）
- Produces（全局 `PEAiPanel` / CommonJS）：
  - `create({ document, mount, quickMount?, protocol, api, host }) → controller`
  - `api = { detect, run, cancel, getSettings, saveSettings, confirmPending, confirmPrivacy }`（同 `window.pe.ai`，不含 `onEvent`）
  - `host = { getDocumentKey() → string, requestContext(selection) → Promise<ctx|null>, preview(patches, previewId) → Promise<result|null>, discard(previewId) → Promise<boolean>, commit(batch), status(text), showTab() }`
  - `controller = { ready: Promise, send(text?) → Promise<boolean>, handleEvent(event), setSelection(sel|null), hasPending() → boolean, phase() → 'idle'|'running'|'pending'|'stale', apply() → Promise<boolean>, discard() → Promise<boolean>, externalEdit() → Promise<void>, guard(label) → Promise<boolean>, openQuick(), openSettings() }`
  - DOM id：`ai-agent`、`ai-target`、`ai-log`、`ai-progress`、`ai-cancel`、`ai-pending`、`ai-apply`、`ai-discard`、`ai-repreview`、`ai-input`、`ai-send`、`ai-settings`、`ai-timeout`、`ai-settings-save`、`ai-quick-input`

- [ ] **Step 1: 写失败的测试**

`tests/verify-ai-panel.js`：

```js
'use strict';
/* AI 页签状态机：发送、预览、应用、放弃、自动放弃、重试与错误提示。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const protocol = require('../src/ai-protocol');
const AiPanel = require('../src/ai-panel');
const dom = new JSDOM('<div id="ai"></div><div id="quick" hidden></div>');
const doc = dom.window.document;
const tick = () => new Promise(r => setTimeout(r, 0));
const calls = { run: [], preview: [], discard: [], commit: [], status: [], cancel: [], saved: [] };
let pendingChoice = 'cancel', runCount = 0;
const api = {
  detect: async () => ({ agents: [{ id: 'claude', label: 'Claude Code', available: true, version: '2.1.330' }, { id: 'codex', label: 'Codex', available: false, reason: '未安装' }] }),
  getSettings: async () => ({ defaultAgent: 'codex', timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false }),
  saveSettings: async s => { calls.saved.push(s); return { ok: true, settings: s }; },
  confirmPrivacy: async () => true,
  confirmPending: async () => pendingChoice,
  run: async payload => { calls.run.push(payload); return { ok: true, requestId: 'req-' + (++runCount) }; },
  cancel: async id => { calls.cancel.push(id); return { ok: true }; }
};
const host = {
  getDocumentKey: () => 'doc-1',
  requestContext: async () => ({ ok: true, refs: { r1: '#btn', r2: '#tip' }, context: { selected: [{ ref: 'r1', html: '<button data-ref="r1">提交</button>' }] } }),
  preview: async (patches, id) => { calls.preview.push({ patches, id }); return { ok: true, undoable: true, results: patches.map((p, index) => ({ index, ok: true, reason: '' })) }; },
  discard: async id => { calls.discard.push(id); return true; },
  commit: batch => calls.commit.push(batch),
  status: text => calls.status.push(text),
  showTab: () => {}
};
const style = (ref, value) => ({ op: 'style', ref, value: null, css: [{ property: 'border-radius', value }], name: null, groups: null });
(async function () {
  const panel = AiPanel.create({ document: doc, mount: doc.getElementById('ai'), quickMount: doc.getElementById('quick'), protocol, api, host });
  await panel.ready;
  const agent = doc.getElementById('ai-agent');
  assert.strictEqual(agent.value, 'claude', '默认 agent 不可用时选第一个可用的');
  assert.strictEqual(agent.querySelector('option[value=codex]').disabled, true);

  assert.strictEqual(await panel.send('改成圆角'), false);
  assert.strictEqual(calls.status.at(-1), '请先在画布中选择元件');
  panel.setSelection({ selector: '#btn', hint: '提交按钮' });
  assert.match(doc.getElementById('ai-target').textContent, /提交按钮/);

  assert.strictEqual(await panel.send('改成圆角'), true);
  assert.strictEqual(calls.run.length, 1);
  assert.deepStrictEqual([calls.run[0].agent, calls.run[0].mode], ['claude', 'edit']);
  assert.match(calls.run[0].prompt, /改成圆角/); assert.match(calls.run[0].prompt, /data-ref=\\"r1\\"/);
  assert.strictEqual(panel.phase(), 'running');
  assert.strictEqual(doc.getElementById('ai-progress').hidden, false);
  assert.strictEqual(doc.getElementById('ai-send').disabled, true);
  panel.handleEvent({ requestId: 'other', type: 'result', data: {} });
  assert.strictEqual(panel.phase(), 'running', '忽略其他请求的事件');

  panel.handleEvent({ requestId: 'req-1', type: 'result', data: { message: '已改为圆角', patches: [style('r1', '12px'), style('r9', '1px'), style('r2', '4px')] } });
  await tick(); await tick();
  assert.strictEqual(panel.phase(), 'pending');
  assert.strictEqual(calls.preview.length, 1);
  assert.deepStrictEqual(calls.preview[0].patches.map(p => p.selector), ['#btn', '#tip'], 'ref 无效的补丁不预览');
  const rows = doc.querySelectorAll('#ai-pending li');
  assert.strictEqual(rows.length, 3);
  assert.ok(rows[1].classList.contains('is-failed')); assert.match(rows[1].textContent, /找不到元件编号 r9/);
  assert.match(doc.getElementById('ai-log').textContent, /已改为圆角/);

  // 取消勾选后先放弃旧预览，再按剩余勾选项重新预览。
  rows[2].querySelector('input').click(); await tick(); await tick();
  assert.deepStrictEqual(calls.discard, [calls.preview[0].id]);
  assert.deepStrictEqual(calls.preview[1].patches.map(p => p.selector), ['#btn']);

  assert.strictEqual(panel.hasPending(), true);
  pendingChoice = 'cancel'; assert.strictEqual(await panel.guard('保存'), false);
  pendingChoice = 'apply'; assert.strictEqual(await panel.guard('保存'), true);
  assert.strictEqual(calls.commit.length, 1);
  assert.deepStrictEqual([calls.commit[0].id, calls.commit[0].type, calls.commit[0].patches.length], [calls.preview[1].id, 'batch', 1]);
  assert.match(calls.commit[0].hint, /^AI：已改为圆角/);
  assert.strictEqual(panel.phase(), 'idle'); assert.strictEqual(await panel.guard('保存'), true, '无预览时直接放行');

  // 多轮：上一轮写入历史；无效输出自动重试一次，第二次失败显示原始回复。
  await panel.send('再加阴影');
  assert.match(calls.run[1].prompt, /用户：改成圆角/);
  panel.handleEvent({ requestId: 'req-2', type: 'result', data: 'not json' }); await tick(); await tick();
  assert.strictEqual(calls.run.length, 3); assert.match(calls.run[2].prompt, /上一次输出无效/);
  panel.handleEvent({ requestId: 'req-3', type: 'result', data: 'still bad' }); await tick();
  assert.strictEqual(panel.phase(), 'idle'); assert.match(doc.getElementById('ai-log').textContent, /原始回复：still bad/);

  // 画布被编辑时自动放弃预览，可重新预览。
  await panel.send('改回直角');
  panel.handleEvent({ requestId: 'req-4', type: 'result', data: { message: '已改为直角', patches: [style('r1', '0')] } }); await tick(); await tick();
  const discards = calls.discard.length;
  await panel.externalEdit();
  assert.strictEqual(calls.discard.length, discards + 1);
  assert.strictEqual(panel.phase(), 'stale'); assert.strictEqual(panel.hasPending(), false);
  assert.strictEqual(doc.getElementById('ai-repreview').hidden, false);
  doc.getElementById('ai-repreview').click(); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'pending');
  doc.getElementById('ai-discard').click(); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle');

  // 取消与未登录提示。
  await panel.send('试试');
  doc.getElementById('ai-cancel').click(); await tick();
  assert.deepStrictEqual(calls.cancel, ['req-5']);
  panel.handleEvent({ requestId: 'req-5', type: 'error', code: 'cancelled', message: '已取消' });
  assert.strictEqual(panel.phase(), 'idle');
  await panel.send('再试');
  panel.handleEvent({ requestId: 'req-6', type: 'error', code: 'auth', message: 'Not logged in' });
  assert.match(doc.getElementById('ai-log').textContent, /终端运行 claude[\s\S]*\/login/);

  // Ctrl+K 浮层：Enter 发送，Esc 关闭。
  panel.openQuick();
  const quick = doc.getElementById('ai-quick-input');
  assert.strictEqual(doc.getElementById('quick').hidden, false);
  quick.value = '文字加粗';
  quick.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await tick(); await tick();
  assert.strictEqual(doc.getElementById('quick').hidden, true);
  assert.match(calls.run.at(-1).prompt, /文字加粗/);

  // 设置：保存超时与默认 agent。
  panel.openSettings();
  doc.getElementById('ai-timeout').value = '300';
  doc.getElementById('ai-settings-save').click(); await tick();
  assert.deepStrictEqual(calls.saved.at(-1), { defaultAgent: 'claude', timeoutMs: 300000 });
  console.log('AI 页签状态机检查通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node tests/verify-ai-panel.js`
Expected: FAIL，`Cannot find module '../src/ai-panel'`

- [ ] **Step 3: 实现 `src/ai-panel.js`**

```js
/* AI 页签：会话、进度、待确认清单和 Ctrl+K 浮层。只通过注入的 api/host 与外界交互，便于 jsdom 测试。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEAiPanel = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var LOGIN_HINT = { claude: '请在终端运行 claude 并输入 /login 完成登录后重试', codex: '请在终端运行 codex login 完成登录后重试' };
  function create(options) {
    var doc = options.document, mount = options.mount, api = options.api, host = options.host, protocol = options.protocol;
    var state = { phase: 'idle', agents: [], settings: null, selection: null, history: [], requestId: '', startedAt: 0,
      timer: null, instruction: '', context: null, refs: null, docKey: '', retried: false, message: '', items: [], previewId: '', busy: false };
    var seq = 0;
    function el(tag, cls, text) { var node = doc.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; }
    function button(id, text, cls) { var node = el('button', cls || '', text); node.type = 'button'; node.id = id; return node; }

    var agentSelect = el('select', 'ai-agent'); agentSelect.id = 'ai-agent';
    var settingsToggle = button('ai-settings-toggle', '设置', 'ai-link');
    var header = el('div', 'ai-header'); header.append(el('span', 'ai-label', 'Agent'), agentSelect, settingsToggle);
    var settingsBox = el('div', 'ai-settings'); settingsBox.id = 'ai-settings'; settingsBox.hidden = true;
    var timeoutInput = el('input'); timeoutInput.id = 'ai-timeout'; timeoutInput.type = 'number'; timeoutInput.min = '1'; timeoutInput.max = '3600';
    var settingsSave = button('ai-settings-save', '保存设置');
    var timeoutLabel = el('label', 'ai-field', '超时（秒）'); timeoutLabel.append(timeoutInput);
    settingsBox.append(timeoutLabel, settingsSave);
    var target = el('div', 'ai-target'); target.id = 'ai-target';
    var log = el('div', 'ai-log'); log.id = 'ai-log'; log.setAttribute('aria-live', 'polite');
    var progress = el('div', 'ai-progress'); progress.id = 'ai-progress'; progress.hidden = true;
    var progressText = el('span', 'ai-progress-text'), cancelButton = button('ai-cancel', '取消');
    progress.append(progressText, cancelButton);
    var pending = el('div', 'ai-pending'); pending.id = 'ai-pending'; pending.hidden = true;
    var list = el('ul', 'ai-pending-list');
    var applyButton = button('ai-apply', '应用', 'primary'), discardButton = button('ai-discard', '放弃'), repreviewButton = button('ai-repreview', '重新预览');
    var pendingActions = el('div', 'ai-pending-actions'); pendingActions.append(applyButton, discardButton, repreviewButton);
    pending.append(el('div', 'ai-pending-title', '待确认的修改'), list, pendingActions);
    var input = el('textarea', 'ai-input'); input.id = 'ai-input'; input.rows = 3;
    input.placeholder = '描述要对所选元件做的修改，Enter 发送，Shift+Enter 换行';
    var sendButton = button('ai-send', '发送', 'primary ai-send');
    mount.replaceChildren(header, settingsBox, target, log, progress, pending, input, sendButton);

    var quickInput = null;
    if (options.quickMount) {
      quickInput = el('input', 'ai-quick-input'); quickInput.id = 'ai-quick-input'; quickInput.type = 'text';
      quickInput.placeholder = '让 AI 修改所选元件，Enter 发送，Esc 关闭';
      options.quickMount.replaceChildren(el('span', 'ai-quick-label', 'AI'), quickInput);
    }

    function agentLabel(id) { var found = state.agents.filter(function (a) { return a.id === id; })[0]; return found ? found.label : id; }
    function addLog(role, text) { var item = el('div', 'ai-msg ai-msg-' + role, text); log.appendChild(item); log.scrollTop = log.scrollHeight; }
    function render() {
      var sel = state.selection;
      target.textContent = sel && sel.selector ? '目标：' + (sel.hint || sel.selector) + (sel.selectors && sel.selectors.length > 1 ? '（共 ' + sel.selectors.length + ' 个）' : '') : '请先在画布中选择元件';
      progress.hidden = state.phase !== 'running';
      pending.hidden = state.phase !== 'pending' && state.phase !== 'stale';
      applyButton.hidden = state.phase !== 'pending';
      repreviewButton.hidden = state.phase !== 'stale';
      sendButton.disabled = state.phase === 'running' || !agentSelect.value || !(sel && sel.selector);
    }
    function setPhase(phase) { state.phase = phase; if (phase !== 'running') stopTimer(); render(); }
    function startTimer() {
      stopTimer();
      var label = agentLabel(agentSelect.value);
      function tickText() { progressText.textContent = label + ' 生成中… ' + Math.round((Date.now() - state.startedAt) / 1000) + 's'; }
      tickText();
      state.timer = (doc.defaultView || globalThis).setInterval(tickText, 1000);
    }
    function stopTimer() { if (state.timer) { (doc.defaultView || globalThis).clearInterval(state.timer); state.timer = null; } }
    function checkedPatches() { return state.items.filter(function (i) { return i.ok && i.checked; }).map(function (i) { return i.patch; }); }
    function renderItems() {
      var rows = state.items.map(function (item) {
        var row = el('li', item.ok ? '' : 'is-failed'), box = el('input');
        box.type = 'checkbox'; box.checked = !!item.checked; box.disabled = !item.ok || state.phase !== 'pending';
        box.addEventListener('click', function () { toggle(item, box.checked); });
        var label = el('span', 'ai-item-text', item.summary + (item.ok ? '' : '（' + item.reason + '）'));
        row.append(box, label);
        return row;
      });
      list.replaceChildren.apply(list, rows);
    }
    function clearItems() { state.items = []; state.previewId = ''; renderItems(); }

    async function refreshAgents() {
      var detected = await api.detect(), settings = await api.getSettings();
      state.agents = (detected && detected.agents) || []; state.settings = settings;
      var optionNodes = state.agents.map(function (a) {
        var option = el('option', '', a.label + (a.available ? '' : '（' + (a.reason || '不可用') + '）'));
        option.value = a.id; option.disabled = !a.available; return option;
      });
      agentSelect.replaceChildren.apply(agentSelect, optionNodes);
      var preferred = state.agents.filter(function (a) { return a.available && a.id === settings.defaultAgent; })[0] ||
        state.agents.filter(function (a) { return a.available; })[0];
      agentSelect.value = preferred ? preferred.id : '';
      timeoutInput.value = String(Math.round(settings.timeoutMs / 1000));
      render();
    }

    async function run(retryError) {
      var prompt = protocol.buildPrompt({ mode: 'edit', instruction: state.instruction, context: state.context, history: state.history, retryError: retryError });
      var response = await api.run({ agent: agentSelect.value, mode: 'edit', prompt: prompt });
      if (!response || !response.ok) { addLog('error', (response && response.error) || 'AI 请求未能启动'); setPhase('idle'); return false; }
      state.requestId = response.requestId; state.startedAt = Date.now();
      setPhase('running'); startTimer();
      return true;
    }
    async function send(text) {
      var instruction = String(text == null ? input.value : text).trim();
      if (!instruction || state.phase === 'running' || state.busy) return false;
      var sel = state.selection;
      if (!sel || !sel.selector) { host.status('请先在画布中选择元件'); return false; }
      if (!agentSelect.value) { host.status('没有可用的 agent，请先安装 Claude Code 或 Codex'); return false; }
      if (state.settings && !state.settings.privacyAcknowledged) {
        if (!(await api.confirmPrivacy())) return false;
        state.settings.privacyAcknowledged = true;
      }
      // 继续追问时先撤回当前预览，上一轮结果已在历史中。
      if (state.phase === 'pending') await discardPreview();
      var ctx = await host.requestContext(sel);
      if (!ctx || !ctx.ok) { host.status((ctx && ctx.error) || '无法读取所选元件，请重新选择'); clearItems(); setPhase('idle'); return false; }
      clearItems();
      state.context = ctx.context; state.refs = ctx.refs; state.docKey = host.getDocumentKey();
      state.instruction = instruction; state.retried = false;
      if (text == null) input.value = '';
      addLog('user', instruction);
      return run(null);
    }
    async function onResult(data) {
      stopTimer();
      if (host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，本次结果已丢弃'); setPhase('idle'); return; }
      var parsed = protocol.parseResult('edit', data);
      if (!parsed.ok) {
        if (!state.retried) { state.retried = true; addLog('system', '输出格式无效（' + parsed.error + '），正在重试一次'); await run(parsed.error); return; }
        addLog('error', 'AI 输出无效：' + parsed.error + (typeof data === 'string' && data ? '\n原始回复：' + data.slice(0, 500) : ''));
        setPhase('idle'); return;
      }
      state.message = parsed.message;
      state.history.push({ role: 'user', text: state.instruction }, { role: 'assistant', text: parsed.message });
      addLog('assistant', parsed.message);
      state.items = protocol.toPatches(parsed.patches, state.refs).map(function (item) { item.checked = item.ok; return item; });
      if (!state.items.some(function (i) { return i.ok; })) {
        addLog('error', state.items.length ? '没有可应用的修改：' + state.items.map(function (i) { return i.reason; }).join('；') : 'AI 没有给出修改');
        clearItems(); setPhase('idle'); return;
      }
      await preview();
    }
    async function preview() {
      var patches = checkedPatches();
      state.previewId = '';
      if (!patches.length) { setPhase('pending'); renderItems(); return; }
      var id = 'ai-' + Date.now().toString(36) + '-' + (++seq);
      var result = await host.preview(patches, id);
      if (!result || !result.ok) { addLog('error', '画布预览失败，可点「重新预览」再试'); setPhase('stale'); renderItems(); return; }
      state.previewId = id;
      var applied = state.items.filter(function (i) { return i.ok && i.checked; });
      (result.results || []).forEach(function (r) {
        var item = applied[r.index];
        if (item && !r.ok) { item.ok = false; item.checked = false; item.reason = r.reason; }
      });
      if (!state.items.some(function (i) { return i.ok; })) { addLog('error', '修改无法应用到画布'); state.previewId = ''; setPhase('idle'); renderItems(); return; }
      setPhase('pending'); renderItems();
    }
    async function discardPreview() {
      if (!state.previewId) return true;
      var id = state.previewId; state.previewId = '';
      await host.discard(id);
      return true;
    }
    async function toggle(item, checked) {
      if (state.busy || state.phase !== 'pending') return;
      state.busy = true;
      try { item.checked = checked; await discardPreview(); await preview(); } finally { state.busy = false; }
    }
    async function apply() {
      if (state.phase !== 'pending' || state.busy) return false;
      var patches = checkedPatches();
      if (!patches.length || !state.previewId) { await discard(); return false; }
      host.commit(protocol.batchFrom(patches, state.previewId, state.message));
      state.previewId = ''; clearItems(); setPhase('idle'); host.status('已应用 AI 修改');
      return true;
    }
    async function discard() {
      if (state.phase !== 'pending' && state.phase !== 'stale') return false;
      await discardPreview(); clearItems(); setPhase('idle'); host.status('已放弃 AI 修改');
      return true;
    }
    async function externalEdit() {
      if (state.phase !== 'pending') return;
      await discardPreview();
      setPhase('stale'); renderItems();
      host.status('画布已被编辑，已撤回 AI 预览，可点「重新预览」');
    }
    async function guard(label) {
      if (state.phase !== 'pending') return true;
      var choice = await api.confirmPending(label);
      if (choice === 'apply') { await apply(); return true; }
      if (choice === 'discard') { await discard(); return true; }
      return false;
    }
    function handleEvent(event) {
      if (!event || event.requestId !== state.requestId || state.phase !== 'running') return;
      if (event.type === 'progress') { progressText.textContent = event.text + ' · ' + Math.round((Date.now() - state.startedAt) / 1000) + 's'; return; }
      if (event.type === 'result') { onResult(event.data); return; }
      var message = event.code === 'auth' ? agentLabel(agentSelect.value) + ' 未登录：' + (LOGIN_HINT[agentSelect.value] || '请先登录') : event.message;
      addLog(event.code === 'cancelled' ? 'system' : 'error', message);
      setPhase('idle');
    }

    cancelButton.addEventListener('click', function () { if (state.requestId && state.phase === 'running') api.cancel(state.requestId); });
    applyButton.addEventListener('click', function () { apply(); });
    discardButton.addEventListener('click', function () { discard(); });
    repreviewButton.addEventListener('click', function () {
      if (state.phase !== 'stale') return;
      if (host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，无法重新预览'); clearItems(); setPhase('idle'); return; }
      preview();
    });
    sendButton.addEventListener('click', function () { send(); });
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
    });
    agentSelect.addEventListener('change', function () { if (agentSelect.value) api.saveSettings({ defaultAgent: agentSelect.value }); render(); });
    settingsToggle.addEventListener('click', function () { settingsBox.hidden = !settingsBox.hidden; });
    settingsSave.addEventListener('click', async function () {
      var seconds = Number(timeoutInput.value);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) { host.status('超时需为 1–3600 之间的整数秒'); return; }
      var result = await api.saveSettings({ defaultAgent: agentSelect.value || state.settings.defaultAgent, timeoutMs: seconds * 1000 });
      if (result && result.ok) { state.settings = Object.assign({}, state.settings, result.settings); settingsBox.hidden = true; host.status(result.warning || 'AI 设置已保存'); }
      else host.status((result && result.error) || 'AI 设置保存失败');
    });
    function closeQuick() { if (options.quickMount) options.quickMount.hidden = true; }
    if (quickInput) {
      quickInput.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') { event.preventDefault(); closeQuick(); return; }
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          var value = quickInput.value; quickInput.value = ''; closeQuick();
          host.showTab(); send(value);
        }
      });
    }

    var ready = refreshAgents().catch(function (e) { addLog('error', '无法探测本机 agent：' + (e && e.message || e)); });
    render();
    return {
      ready: ready, send: send, handleEvent: handleEvent, apply: apply, discard: discard, externalEdit: externalEdit, guard: guard,
      setSelection: function (sel) { state.selection = sel && sel.selector ? sel : null; render(); },
      hasPending: function () { return state.phase === 'pending'; },
      phase: function () { return state.phase; },
      openQuick: function () {
        if (!state.selection) { host.status('请先在画布中选择元件'); return; }
        if (!options.quickMount || !quickInput) return;
        options.quickMount.hidden = false; quickInput.focus();
      },
      openSettings: function () { settingsBox.hidden = false; timeoutInput.focus(); }
    };
  }
  return { create: create };
});
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node tests/verify-ai-panel.js`
Expected: 输出 `AI 页签状态机检查通过`

- [ ] **Step 5: 提交**

```bash
git add src/ai-panel.js tests/verify-ai-panel.js
git commit -m "feat: 添加 AI 页签状态机与待确认清单"
```

---

### Task 7: 编辑器接入（页签、预览路由、提交、守卫）

**Files:**
- Modify: `src/index.html`（第 123 行后加页签按钮；第 252 行 `#selection-props` 结束后加面板；第 118 行画布 `</section>` 前加浮层；脚本列表加两项）
- Modify: `src/panel-controls.js:10-32`（`tabs` 支持 `onShow`；属性面板加入 AI 页签）
- Modify: `src/editor.css`（文件末尾追加样式）
- Modify: `src/editor.js`（多处，见下）
- Test: `tests/verify-ai-editor-wiring.js`

**Interfaces:**
- Consumes: Task 4 `window.pe.ai`；Task 5 `pe-ai-result` 回执；Task 6 `PEAiPanel.create` 与 `controller`
- Produces:
  - editor.js 内部函数 `commitAiBatch(batch)`、`discardAiPreview(previewId) → Promise<boolean>`、`aiGuard(label) → Promise<boolean>`，变量 `aiPanel`
  - DOM：`#inspector-tab-ai`、`#inspector-ai`、`#ai-quick`；`.inspector.ai-active` 时隐藏 `#no-selection` 与 `#selection-props`

- [ ] **Step 1: 写失败的接线检查**

`tests/verify-ai-editor-wiring.js`（静态检查接线点，行为由 Task 9 的 Electron 测试覆盖）：

```js
'use strict';
/* 编辑器接入 AI：页签、脚本顺序、回执路由、提交与守卫都已接好。 */
const assert = require('assert'), fs = require('fs');
const html = fs.readFileSync('src/index.html', 'utf8'), editor = fs.readFileSync('src/editor.js', 'utf8');
const panelControls = fs.readFileSync('src/panel-controls.js', 'utf8'), css = fs.readFileSync('src/editor.css', 'utf8');
assert.match(html, /<button id="inspector-tab-ai"[^>]*aria-controls="inspector-ai"[^>]*>AI<\/button>/);
assert.match(html, /<div id="inspector-ai" role="tabpanel" aria-labelledby="inspector-tab-ai" hidden><\/div>\s*<\/aside>/);
assert.match(html, /<div id="ai-quick" class="ai-quick" hidden><\/div>/);
const order = ['ai-protocol.js', 'ai-panel.js', 'editor.js'].map(name => html.indexOf('<script src="' + name + '"></script>'));
assert.ok(order.every(i => i > 0) && order[0] < order[1] && order[1] < order[2], 'AI 脚本在 editor.js 之前加载');
assert.match(panelControls, /inspector-tab-ai/);
assert.match(panelControls, /ai-active/);
assert.match(css, /\.inspector\.ai-active > #no-selection/);
assert.match(editor, /ch === 'pe-ai-result'/, 'AI 回执走 historyRequests 路由');
assert.match(editor, /function commitAiBatch\(batch\)/);
assert.match(editor, /function discardAiPreview\(previewId\)/);
assert.match(editor, /function aiGuard\(label\)/);
['doOpen', 'doRefresh', 'doSave', 'doSaveAs', 'doExportStatic', 'doRestoreOriginal'].forEach(function (name) {
  const re = new RegExp('async function ' + name + '\\([^)]*\\) \\{\\s*if \\(!\\(await aiGuard\\(');
  assert.match(editor, re, name + ' 先检查待确认的 AI 修改');
});
assert.match(editor, /function doUndo\(\) \{ return aiGuard\('撤销'\)/);
assert.match(editor, /function doRedo\(\) \{ return aiGuard\('重做'\)/);
assert.match(editor, /window\.__peSaveForClose = async function \(\) \{\s*if \(!\(await aiGuard\('关闭窗口'\)\)\) return false;/);
assert.match(editor, /if \(aiPanel\) aiPanel\.externalEdit\(\);/);
assert.match(editor, /if \(aiPanel\) aiPanel\.setSelection\(state\.selected\);/);
console.log('编辑器 AI 接线检查通过');
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-ai-editor-wiring.js`
Expected: FAIL，第一个断言失败（没有 `inspector-tab-ai`）

- [ ] **Step 3: 修改 `src/index.html`**

第 123 行（交互页签按钮）之后加：

```html
      <button id="inspector-tab-ai" type="button" role="tab" aria-controls="inspector-ai" aria-selected="false">AI</button>
```

第 252 行（`#selection-props` 的结束 `</div>`）之后、`</aside>` 之前加：

```html
    <div id="inspector-ai" role="tabpanel" aria-labelledby="inspector-tab-ai" hidden></div>
```

第 118 行画布区域的 `</section>` 之前加：

```html
    <div id="ai-quick" class="ai-quick" hidden></div>
```

脚本列表中 `<script src="numeric-controls.js"></script>` 之后、`<script src="editor.js"></script>` 之前加：

```html
<script src="ai-protocol.js"></script>
<script src="ai-panel.js"></script>
```

- [ ] **Step 4: 修改 `src/panel-controls.js`**

`function tabs(buttons, panels) {` 改为 `function tabs(buttons, panels, onShow) {`，并在 `show(index)` 函数体末尾（`buttons.forEach(…)` 之后）加：

```js
        if (onShow) onShow(index);
```

第 32 行属性面板的 `tabs(…)` 调用替换为：

```js
    var inspectorButtons = [doc.getElementById('inspector-tab-design'), doc.getElementById('inspector-tab-interaction')];
    var inspectorPanels = [doc.getElementById('inspector-design'), doc.getElementById('inspector-interaction')];
    if (doc.getElementById('inspector-tab-ai') && doc.getElementById('inspector-ai')) {
      inspectorButtons.push(doc.getElementById('inspector-tab-ai')); inspectorPanels.push(doc.getElementById('inspector-ai'));
    }
    // AI 页签不依赖选中元件，切到 AI 时隐藏「未选中」提示与元件属性区。
    tabs(inspectorButtons, inspectorPanels, function (index) {
      var inspector = doc.querySelector('.inspector');
      if (inspector) inspector.classList.toggle('ai-active', !!inspectorButtons[index] && inspectorButtons[index].id === 'inspector-tab-ai');
    });
```

- [ ] **Step 5: 在 `src/editor.css` 末尾追加样式**

```css
/* ---------- AI 助手 ---------- */
.inspector.ai-active > #no-selection, .inspector.ai-active > #selection-props { display: none !important; }
#inspector-ai { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px 12px; min-height: 0; }
#inspector-ai[hidden] { display: none; }
.ai-header { display: flex; align-items: center; gap: 6px; }
.ai-header .ai-agent { flex: 1; min-width: 0; }
.ai-label { color: var(--muted); font-size: 12px; }
.ai-link { border: 0; background: none; color: var(--accent); cursor: pointer; padding: 2px 4px; }
.ai-settings { display: flex; align-items: end; gap: 8px; padding: 8px; background: var(--surface-subtle); border-radius: var(--radius); }
.ai-settings[hidden], .ai-progress[hidden], .ai-pending[hidden] { display: none; }
.ai-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
.ai-field input { width: 88px; }
.ai-target { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
.ai-log { display: flex; flex-direction: column; gap: 6px; max-height: 240px; overflow: auto; }
.ai-msg { padding: 6px 8px; border-radius: var(--radius); font-size: 12px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.ai-msg-user { background: var(--accent-soft); align-self: flex-end; }
.ai-msg-assistant { background: var(--surface-subtle); }
.ai-msg-system { color: var(--muted); }
.ai-msg-error { background: #fdecec; color: #a12622; }
.ai-progress { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); }
.ai-pending { border: 1px solid var(--line); border-radius: var(--radius); padding: 8px; }
.ai-pending-title { font-weight: 600; font-size: 12px; margin-bottom: 6px; }
.ai-pending-list { list-style: none; margin: 0 0 8px; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.ai-pending-list li { display: flex; gap: 6px; align-items: flex-start; font-size: 12px; overflow-wrap: anywhere; }
.ai-pending-list li.is-failed { color: #a12622; }
.ai-pending-actions { display: flex; gap: 6px; }
.ai-pending-actions [hidden] { display: none; }
.ai-input { width: 100%; box-sizing: border-box; resize: vertical; font: inherit; }
.ai-send { align-self: flex-end; }
.ai-quick { position: fixed; top: 96px; left: 50%; transform: translateX(-50%); z-index: 50; display: flex; align-items: center; gap: 8px;
  width: min(560px, 70vw); padding: 8px 10px; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: 0 8px 24px rgba(23, 37, 45, .18); }
.ai-quick[hidden] { display: none; }
.ai-quick-label { font-weight: 700; color: var(--accent); }
.ai-quick-input { flex: 1; min-width: 0; font: inherit; }
```

- [ ] **Step 6: 修改 `src/editor.js` 回执路由**

第 1047 行条件改为：

```js
    if (ch === 'pe-history-result' || ch === 'pe-history-state' || ch === 'pe-component-captured' || ch === 'pe-ai-result') {
```

- [ ] **Step 7: 在 `pe-patch` 分支末尾通知面板、在 `pe-select` 分支同步选择**

`pe-patch` 分支中 `if (liveRequest && livePending[liveRequest + ':resolve']) livePending[liveRequest + ':resolve'](true);` 之后加：

```js
      // 画布或属性面板直接编辑时撤回 AI 预览（编辑已入栈，回退失败时重载也会保留它）。
      if (aiPanel) aiPanel.externalEdit();
```

`pe-select` 分支 `showSelection(d);` 之后加：

```js
      if (aiPanel) aiPanel.setSelection(state.selected);
```

- [ ] **Step 8: 在 `applyHistory` 函数之前加入提交与放弃函数**

在 `async function applyHistory(direction) {`（约第 1395 行）之前插入：

```js
  // ---------- AI 助手：提交与放弃预览 ----------
  // 预览已在 guest 中记入 historyRecords[batch.id]，提交后 Ctrl+Z 可就地撤销。
  function commitAiBatch(batch) {
    state.undo.push(JSON.parse(JSON.stringify(state.patches)));
    undoHistoryIds.push([batch.id]);
    state.patches.push(batch);
    lastLiveGroup = null;
    state.redo = []; redoHistoryIds = [];
    refreshCounts();
    syncRuntimePatches();
  }
  async function discardAiPreview(previewId) {
    var result = await historyRequest({ cmd: 'history-apply', direction: 'undo', ids: [previewId] }, 'pe-history-result');
    if (result && result.ok) return true;
    var view = await historyRequest({ cmd: 'history-capture' }, 'pe-history-state');
    loadPreview({ state: view ? view.state : lastGuestView, message: '已重载预览以撤回 AI 修改' });
    return true;
  }
  function aiGuard(label) { return aiPanel ? aiPanel.guard(label) : Promise.resolve(true); }
```

- [ ] **Step 9: 给各操作加守卫**

先执行 `grep -n "await doSave()\|= doSave()\|doSave()\.then" src/editor.js`，确认 `doSave` 的调用方如何使用返回值；若有调用方把返回值当作「是否成功」，守卫中的 `return;` 改为返回与原失败路径相同的值。

以下函数体的第一行加入守卫（其余代码不变）：

```js
  async function doOpen(recentPath, sibling) {
    if (!(await aiGuard('打开原型'))) return;
```

```js
  async function doRefresh() {
    if (!(await aiGuard('刷新'))) return;
```

```js
  async function doSave() {
    if (!(await aiGuard('保存'))) return;
```

```js
  async function doSaveAs() {
    if (!(await aiGuard('另存为'))) return;
```

```js
  async function doExportStatic() {
    if (!(await aiGuard('导出静态 HTML'))) return;
```

```js
  async function doRestoreOriginal() {
    if (!(await aiGuard('还原原文件'))) return;
```

```js
  window.__peSaveForClose = async function () {
    if (!(await aiGuard('关闭窗口'))) return false;
```

第 1454–1455 行替换为：

```js
  function doUndo() { return aiGuard('撤销').then(function (ok) { return ok ? queueHistory('undo') : undefined; }); }
  function doRedo() { return aiGuard('重做').then(function (ok) { return ok ? queueHistory('redo') : undefined; }); }
```

- [ ] **Step 10: 创建面板**

在 `if (api.onMenuAction) api.onMenuAction(runAction);` 之前插入：

```js
  // ---------- AI 助手 ----------
  var aiPanel = null;
  if (window.PEAiPanel && window.PEAiProtocol && api.ai && $('inspector-ai')) {
    aiPanel = window.PEAiPanel.create({
      document: document, mount: $('inspector-ai'), quickMount: $('ai-quick'), protocol: window.PEAiProtocol, api: api.ai,
      host: {
        getDocumentKey: function () { return (state.path || '') + '|' + (activeGuestSession || ''); },
        requestContext: function (sel) { return historyRequest({ cmd: 'ai-context', selector: sel.selector, selectors: sel.selectors }, 'pe-ai-result'); },
        preview: function (patches, previewId) { return historyRequest({ cmd: 'ai-preview', patches: patches, previewId: previewId }, 'pe-ai-result'); },
        discard: discardAiPreview,
        commit: commitAiBatch,
        status: setStatus,
        showTab: function () { $('inspector-tab-ai').click(); }
      }
    });
    api.ai.onEvent(function (event) { aiPanel.handleEvent(event); });
  }
```

- [ ] **Step 11: 运行接线检查与全部离线测试**

Run: `node tests/verify-ai-editor-wiring.js && npm test`
Expected: 接线检查输出 `编辑器 AI 接线检查通过`；`npm test` 全部通过

- [ ] **Step 12: 提交**

```bash
git add src/index.html src/panel-controls.js src/editor.css src/editor.js tests/verify-ai-editor-wiring.js
git commit -m "feat: 编辑器接入 AI 页签、预览提交与待确认守卫"
```

---

### Task 8: Ctrl+K 快捷输入与「设置 → AI 助手…」菜单

**Files:**
- Modify: `main.js`（`SHORTCUT_ACTIONS` 末尾；`menuTemplate` 的「编辑」与「设置」子菜单）
- Modify: `src/editor.js`（`actions` 对象）
- Modify: `tests/verify-shortcuts.js:104,111,213`（动作数 20 → 22）

**Interfaces:**
- Consumes: Task 7 `aiPanel`
- Produces: 菜单动作 `ai-quick`（默认 `CmdOrCtrl+K`）、`ai-settings`（无默认快捷键）

- [ ] **Step 1: 先改快捷键测试的期望值**

`tests/verify-shortcuts.js` 中三处 `20` 改为 `22`：

```js
  eq(main.SHORTCUT_ACTIONS.length, 22, '共 22 个可配置项');
```

```js
  ok(meta.ok && meta.actions.length === 22, 'get-shortcuts 返回完整动作表');
```

```js
  eq(list.children.length, 22, '设置窗口列出 22 行');
```

并紧跟第 104 行（同一作用域）加入：

```js
  ok(main.SHORTCUT_ACTIONS.some(a => a.action === 'ai-quick' && a.default === 'CmdOrCtrl+K'), 'AI 快捷输入默认 Ctrl+K');
  ok(main.SHORTCUT_ACTIONS.some(a => a.action === 'ai-settings' && a.default === ''), 'AI 设置无默认快捷键');
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-shortcuts.js`
Expected: FAIL，`共 22 个可配置项`

- [ ] **Step 3: 修改 `main.js`**

`SHORTCUT_ACTIONS` 中 `{ action: 'default-browser', … }` 之前插入两项：

```js
  { action: 'ai-quick', label: 'AI 修改所选元件…', default: 'CmdOrCtrl+K', description: '打开 AI 快捷输入框，修改当前选中的元件' },
  { action: 'ai-settings', label: 'AI 助手设置…', default: '', description: '选择默认 agent 和超时时间' },
```

`menuTemplate` 的「编辑」子菜单末尾（最后一项后补逗号）加：

```js
        sep(),
        item('AI 修改所选元件…', 'ai-quick', 'CmdOrCtrl+K')
```

「设置」子菜单在 `item('快捷键设置…', 'shortcut-settings'),` 之后加：

```js
        item('AI 助手…', 'ai-settings'),
```

- [ ] **Step 4: 修改 `src/editor.js` 的 `actions` 对象**

在 `'shortcut-settings': function () { openShortcutSettings(); },` 之后加：

```js
    'ai-quick': function () { if (aiPanel) aiPanel.openQuick(); else setStatus('AI 助手暂不可用'); },
    'ai-settings': function () { if (aiPanel) { $('inspector-tab-ai').click(); aiPanel.openSettings(); } else setStatus('AI 助手暂不可用'); },
```

- [ ] **Step 5: 运行测试确认通过**

Run: `node tests/verify-shortcuts.js && npm test`
Expected: 全部通过

- [ ] **Step 6: 提交**

```bash
git add main.js src/editor.js tests/verify-shortcuts.js
git commit -m "feat: 添加 AI 快捷输入快捷键与设置菜单"
```

---

### Task 9: Electron 实时流程测试、真实 agent 冒烟脚本与说明文档

**Files:**
- Create: `tests/electron/verify-ai-flow.js`、`scripts/ai-smoke.js`
- Modify: `README.md`（「崩溃恢复」一节之后新增「AI 助手」一节）

**Interfaces:**
- Consumes: 前面所有任务；`PE_AI_AGENT_OVERRIDE`；`tests/fixtures/fake-agent.js`
- Produces: 无

- [ ] **Step 1: 写 Electron 实时测试**

`tests/electron/verify-ai-flow.js`：

```js
/* 在真实 Electron 中用假 agent 验证：预览 → 放弃 → 应用 → 撤销 → 重做 → 保存 → 刷新。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tmp = path.join(root, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tmp, 'ai-flow-electron-'));
const prototype = path.join(workDir, 'prototype.html');
fs.writeFileSync(prototype, '<!doctype html><html><head><style>#btn{padding:8px}</style></head><body><button id="btn">提交</button><p id="tip">提示</p></body></html>');
const nodePath = childProcess.execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim();
process.env.PE_AI_AGENT_OVERRIDE = JSON.stringify({ command: nodePath, args: [path.join(root, 'tests', 'fixtures', 'fake-agent.js')] });
app.setPath('userData', workDir);
const getPath = app.getPath.bind(app);
app.getPath = function (name) { return ['userData', 'documents', 'temp'].includes(name) ? workDir : getPath(name); };
fs.writeFileSync(path.join(workDir, 'ai-settings.json'), JSON.stringify({ defaultAgent: 'claude', timeoutMs: 30000, wholePageTimeoutMs: 600000, privacyAcknowledged: true }));
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate, tries) {
  for (let attempt = 0; attempt < (tries || 150); attempt++) {
    try { if (await predicate()) return; } catch (e) { /* 渲染期间稍后重试。 */ }
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}
function guest() { return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); }
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  let win;
  await waitFor('编辑器窗口', function () { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  const run = code => win.webContents.executeJavaScript(code);
  await waitFor('打开原型按钮', () => run('!!document.querySelector("#btn-open")'));
  await run('document.querySelector("#btn-open").click()');
  await waitFor('预览就绪', async () => guest() && await guest().executeJavaScript('!!document.querySelector("#pe-overlay")') && await run('document.querySelector("webview").style.pointerEvents !== "none"'));
  const view = guest();
  const radius = () => view.executeJavaScript('document.querySelector("#btn").style.getPropertyValue("border-radius")');
  await view.executeJavaScript('document.querySelector("#btn").click()');
  await waitFor('选中按钮', () => run('!!document.querySelector(\'#sel-tag button[data-selector="#btn"]\')'));
  await run('document.querySelector("#inspector-tab-ai").click()');
  await waitFor('agent 就绪', () => run('document.querySelector("#ai-agent").value === "claude"'));
  async function ask(text) {
    await run(`(function(){ var i=document.querySelector('#ai-input'); i.value=${JSON.stringify(text)}; document.querySelector('#ai-send').click(); })()`);
    await waitFor('AI 预览', async () => await radius() === '12px' && await run('!document.querySelector("#ai-apply").hidden'));
  }
  // 放弃：画布恢复。
  await ask('改成圆角 FAKE_MODE:success');
  assert.strictEqual(await run('document.querySelector("#ai-pending li").textContent.includes("border-radius")'), true);
  await run('document.querySelector("#ai-discard").click()');
  await waitFor('放弃后恢复', async () => await radius() === '');
  // 应用 → 撤销 → 重做 → 保存 → 刷新。
  await ask('改成圆角');
  await run('document.querySelector("#ai-apply").click()');
  await waitFor('应用完成', () => run('document.querySelector("#ai-pending").hidden'));
  await run('document.querySelector("#btn-undo").click()');
  await waitFor('撤销', async () => await radius() === '');
  await run('document.querySelector("#btn-redo").click()');
  await waitFor('重做', async () => await radius() === '12px');
  await run('document.querySelector("#btn-save").click()');
  await waitFor('保存写盘', () => /border-radius/.test(fs.readFileSync(prototype, 'utf8')));
  const aiWork = path.join(workDir, 'ai-work');
  assert.ok(!fs.existsSync(aiWork) || fs.readdirSync(aiWork).length === 0, 'AI 工作目录已清理');
  await run('document.querySelector("#btn-refresh").click()');
  await waitFor('刷新后保留', async () => guest() && await guest().executeJavaScript('document.querySelector("#btn").style.getPropertyValue("border-radius")') === '12px');
  console.log('AI 预览、放弃、应用、撤销重做、保存刷新的 Electron 流程通过');
  app.exit(0);
}).catch(function (error) { console.error(error.stack || error); app.exit(1); });
```

- [ ] **Step 2: 运行实时测试**

先确认按钮 id：`grep -n 'id="btn-save"\|id="btn-refresh"\|id="btn-undo"\|id="btn-redo"' src/index.html`，若与测试不同，按实际 id 替换。

Run: `npm run test:live`
Expected: `verify-ai-flow.js` 输出 `AI 预览、放弃、应用、撤销重做、保存刷新的 Electron 流程通过`，其余实时测试保持通过

- [ ] **Step 3: 写真实 agent 冒烟脚本**

`scripts/ai-smoke.js`：

```js
'use strict';
/* 手动冒烟：用本机已登录的真实 agent 跑一次「改元件」请求，打印耗时、事件和解析结果。不纳入 npm test。
 * 用法：node scripts/ai-smoke.js claude   或   node scripts/ai-smoke.js codex */
const os = require('os'), path = require('path'), fs = require('fs');
const agent = process.argv[2] || 'claude';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-smoke-'));
const handlers = {};
const protocol = require('../src/ai-protocol');
const started = Date.now();
const service = require('../ai-service')({ handle: (name, fn) => { handlers[name] = fn; } }, {
  app: { getPath: () => dir }, log: m => console.error('[log]', m), dialog: null,
  getWindow: () => ({ isDestroyed: () => false, webContents: { send: (_channel, event) => onEvent(event) } })
});
function onEvent(event) {
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (event.type === 'progress') { console.log(secs + 's progress', event.text); return; }
  console.log(secs + 's ' + event.type, JSON.stringify(event.data !== undefined ? event.data : event, null, 2));
  if (event.type === 'result') {
    const parsed = protocol.parseResult('edit', event.data);
    console.log('解析：', JSON.stringify(parsed.ok ? protocol.toPatches(parsed.patches, { r1: '#btn' }) : parsed, null, 2));
  }
  service.cancelAll(); fs.rmSync(dir, { recursive: true, force: true });
}
(async function () {
  console.log('探测：', JSON.stringify(await handlers['ai-detect'](null)));
  const prompt = protocol.buildPrompt({ mode: 'edit', instruction: '把按钮改成 12px 圆角，文字改为「立即提交」',
    context: { title: '冒烟', selected: [{ ref: 'r1', html: '<button data-ref="r1">提交</button>', styles: { 'border-radius': '0px' }, ancestors: ['body'] }], outline: ['button 「提交」'], cssVariables: {}, theme: null } });
  console.log('启动：', JSON.stringify(await handlers['ai-run'](null, { agent, mode: 'edit', prompt })));
})();
```

- [ ] **Step 4: 用真实 agent 冒烟（手动，需要已登录）**

本机的 Claude Code 独立 CLI 当前未登录。先在终端运行 `claude`，输入 `/login` 完成登录，然后：

Run: `node scripts/ai-smoke.js claude`
Expected: 出现 `result` 事件，解析结果中 r1 有 `border-radius: 12px` 的 style 补丁和 text 补丁；记录耗时。核对 `result` 事件里结构化结果所在字段：如果不在 `structured_output`，按实际字段修改 `ai-adapters/claude.js`，把真实输出裁剪后更新 `tests/fixtures/ai/claude-success.jsonl`，再运行 `node tests/verify-ai-adapters.js`。

Run: `node scripts/ai-smoke.js codex`
Expected: 出现 `result` 事件且解析成功（实测简单请求约 80 秒）。若 Codex 报 Schema 不被接受（嵌套的 `groups[].actions[]`），在 `src/ai-protocol.js` 中把 `interaction` 从 `OPS` 移除并删去 `groups` 字段，同步更新 `tests/verify-ai-protocol.js` 的相关断言，并在设计文档第 11 节记录。

- [ ] **Step 5: 在 `README.md`「崩溃恢复」一节之后加入「AI 助手」**

```markdown
### AI 助手

右侧面板的「AI」页签可以调用本机已安装并登录的 Claude Code 或 Codex，用自然语言修改所选元件的文字、样式、属性、显隐和交互。也可以在选中元件后按 Ctrl+K 打开快捷输入框。

- AI 只看到编辑器提供的内容：所选元件清洗后的 HTML、关键样式、祖先层级、页面结构概要和 CSS 变量。agent 的文件、命令和 MCP 工具全部禁用，工作目录是一个临时空目录。首次使用时会提示内容将发送给所选 agent 的服务商。
- AI 返回的修改先显示在画布上，右侧列出每一项，可以取消勾选个别项。点「应用」后作为一步修改进入撤销和修改记录，「放弃」恢复原状。有待确认的修改时，保存、撤销、刷新、切换页面和关闭窗口会先询问如何处理；直接在画布上编辑会自动撤回预览，可点「重新预览」。
- 「设置 → AI 助手…」可选择默认 agent 和超时时间（默认 240 秒）。Codex 一次请求通常需要一分钟以上。
- agent 未登录时面板会提示：Claude Code 在终端运行 `claude` 后输入 `/login`；Codex 运行 `codex login`。
- 设置保存在用户数据目录的 `ai-settings.json`，不可写时依次尝试文档目录、临时目录和程序目录。
```

- [ ] **Step 6: 运行全部测试**

Run: `npm test && npm run test:live`
Expected: 全部通过

- [ ] **Step 7: 提交**

```bash
git add tests/electron/verify-ai-flow.js scripts/ai-smoke.js README.md
git commit -m "test: 添加 AI 助手实时流程测试与真实 agent 冒烟脚本"
```

---

## 完成标准（对应设计文档 P1 验收）

- `npm test`、`npm run test:live` 全部通过。
- 用 Claude Code 和 Codex（均已登录）各完成一次：选中按钮 →「改成圆角主色」→ 预览 → 应用 → 保存 → 刷新后仍保留。
- 未登录、取消、超时三种情况在面板上有明确提示，且不残留子进程和 `ai-work` 目录。
