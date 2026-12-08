# AI 自定义模型服务商 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在保留本机 Claude Code / Codex 的前提下，让 AI 助手能直连用户自定义的模型服务商（OpenAI 兼容、Anthropic），在设置对话框中管理服务商、拉取模型列表，并加入流式进度、新会话和可调请求参数。

**Architecture:** 主进程新增 `ai-providers/`（纯函数协议模块 + 用注入的 `net.fetch` 发请求的运行器）和 `ai-settings.js`（设置存储，Key 用 `safeStorage` 加密）。`ai-service.js` 按 target 分派到 CLI 或 HTTP，共用同一套请求生命周期。渲染层新增 `ai-targets.js`（模型下拉）、`ai-presets.js`（预设）、`ai-settings-dialog.js`（设置对话框），并改造 `ai-panel.js`。

**Tech Stack:** Electron 45.5.0（`net.fetch`、`safeStorage`）、Node 22（离线测试直接用 node 运行，内置 `fetch` / `Response` / `ReadableStream`）、jsdom 31、无新依赖。

规格：`docs/superpowers/specs/2026-12-08-ai-model-providers-design.md`

## Global Constraints

- **前置条件**：开始 Task 1 前，工作区里与本计划无关的未提交改动（`main.js`、`page-service.js`、`src/editor.js` 和若干测试文件中的另存为 / 画板改动）必须已由用户单独提交。每次提交只 `git add` 本任务列出的文件。
- 所有界面文案、错误信息、代码注释使用简体中文；新增代码只为本次改动写必要注释。
- 不新增任何 npm 依赖。
- 主进程模块：CommonJS + `'use strict'`。渲染层共享模块：沿用 `src/ai-protocol.js` 的 UMD 包装，挂到 `window.PEAi*`。
- API Key 明文不得出现在：设置文件、返回给渲染层的任何数据、日志。
- 离线测试脚本命名 `tests/verify-*.js`，由 `npm test`（`node tests/run-all.js`）自动发现；Electron 测试放在 `tests/electron/`。
- 每个任务结束前运行 `npm test`，全部通过才提交。
- 提交信息格式：`feat|fix|test|docs: 中文说明`，第二段为 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`。
- Task 6 把 `ai-run` 参数从 `agent` 改为 `target`，Task 7 才改面板；这两个任务之间 Electron 测试 `verify-ai-flow.js` 会失败，属预期，Task 10 统一验证。

## File Structure

| 文件 | 状态 | 职责 |
| --- | --- | --- |
| `src/ai-protocol.js` | 改 | `parseResult` 能从代码块或夹杂文字中提取 JSON |
| `ai-providers/common.js` | 新 | SSE 分帧、请求头合并、Schema 提示词、截断错误、数字格式化 |
| `ai-providers/openai.js` | 新 | OpenAI 兼容协议纯函数 |
| `ai-providers/anthropic.js` | 新 | Anthropic 协议纯函数 |
| `ai-providers/http-runner.js` | 新 | 发请求、取消、流式读取、降级、错误分类、拉取模型、测试连接 |
| `ai-settings.js` | 新 | 设置读写、迁移、校验、Key 加解密、脱敏视图 |
| `ai-service.js` | 改 | IPC 与请求生命周期，按 target 分派 |
| `main.js`、`preload.js`、`package.json` | 改 | 注入 `net.fetch` / `safeStorage`，暴露新 IPC，打包新文件 |
| `src/ai-targets.js` | 新 | 模型下拉的目标键、分组、填充与默认选中 |
| `src/ai-panel.js` | 改 | 模型下拉、新会话、服务商错误提示，移除页签内超时框 |
| `src/ai-presets.js` | 新 | 服务商预设 |
| `src/ai-settings-dialog.js` | 新 | AI 设置对话框 |
| `src/index.html`、`src/editor.css`、`src/editor.js` | 改 | 挂载对话框、样式、接线 |
| `tests/fixtures/fake-openai-server.js` | 新 | Electron 测试用的本地假 OpenAI 服务 |

---

### Task 1: `parseResult` 放宽 JSON 提取

**Files:**
- Modify: `src/ai-protocol.js`（`parseResult` 开头，约第 58–62 行）
- Test: `tests/verify-ai-protocol-extract.js`（新）

**Interfaces:**
- Produces: `protocol.parseResult(mode, data)` 签名与返回值不变；字符串输入新增两种提取方式。

- [ ] **Step 1: 写失败测试** `tests/verify-ai-protocol-extract.js`

```js
'use strict';
/* AI 协议：API 模型常见的代码块包裹、前后夹杂文字时也能取出 JSON。 */
const assert = require('assert');
const protocol = require('../src/ai-protocol');
const FENCE = '`'.repeat(3);
const text = JSON.stringify({ message: '已改为圆角', patches: [] });
const ok = { ok: true, message: '已改为圆角', patches: [] };
assert.deepStrictEqual(protocol.parseResult('edit', text), ok);
assert.deepStrictEqual(protocol.parseResult('edit', FENCE + 'json\n' + text + '\n' + FENCE), ok, 'json 代码块');
assert.deepStrictEqual(protocol.parseResult('edit', FENCE + '\n' + text + '\n' + FENCE), ok, '无语言标记的代码块');
assert.deepStrictEqual(protocol.parseResult('edit', '好的，结果如下：\n' + text + '\n以上。'), ok, '前后夹杂文字');
assert.deepStrictEqual(protocol.parseResult('edit', '完全不是 JSON'), { ok: false, error: '输出不是有效的 JSON' });
assert.deepStrictEqual(protocol.parseResult('edit', '{ 坏掉的 }'), { ok: false, error: '输出不是有效的 JSON' });
console.log('AI 协议 JSON 提取检查通过');
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-ai-protocol-extract.js`
Expected: FAIL，`json 代码块` 断言报错。

- [ ] **Step 3: 实现**。在 `src/ai-protocol.js` 中把

```js
  function parseResult(mode, data) {
    var value = data;
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch (e) { return { ok: false, error: '输出不是有效的 JSON' }; }
    }
```

替换为

```js
  // API 模型常把 JSON 包在代码块里，或在前后夹杂说明文字：依次尝试原文、第一个代码块、第一个 { 到最后一个 }。
  function extractJson(text) {
    var candidates = [text];
    var fence = /`{3}(?:json)?[ \t]*\r?\n?([\s\S]*?)`{3}/i.exec(text);
    if (fence) candidates.push(fence[1]);
    var start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
    for (var i = 0; i < candidates.length; i++) {
      try { return { ok: true, value: JSON.parse(candidates[i]) }; } catch (e) { /* 尝试下一种。 */ }
    }
    return { ok: false };
  }
  function parseResult(mode, data) {
    var value = data;
    if (typeof value === 'string') {
      var extracted = extractJson(value);
      if (!extracted.ok) return { ok: false, error: '输出不是有效的 JSON' };
      value = extracted.value;
    }
```

- [ ] **Step 4: 运行确认通过**

Run: `node tests/verify-ai-protocol-extract.js && npm test`
Expected: `AI 协议 JSON 提取检查通过`，`npm test` 全部通过。

- [ ] **Step 5: 提交**

```bash
git add src/ai-protocol.js tests/verify-ai-protocol-extract.js
git commit -m "feat: AI 结果解析支持代码块与夹杂文字中的 JSON" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: 协议公共模块与 OpenAI 兼容协议

**Files:**
- Create: `ai-providers/common.js`
- Create: `ai-providers/openai.js`
- Test: `tests/verify-ai-providers-openai.js`（新）

**Interfaces:**
- Produces（`ai-providers/common.js`）：
  - `createSseParser() → { push(chunk: string): string[], end(): string[] }`，返回每个事件 `data:` 行拼接后的文本。
  - `mergeHeaders(extra: {name,value}[], own: object) → object`（协议头覆盖用户头）。
  - `schemaHint(schema) → string`。
  - `formatCount(n: number) → string`（千分位）。
  - `TRUNCATED = { code: 'truncated', message: '输出被截断，请在服务商高级设置中调大最大输出 token' }`。
- Produces（协议模块统一接口，`openai.js` 与 Task 3 的 `anthropic.js` 相同）：
  - `LEVELS: string[]`；`baseOf(url) → string`
  - `buildChat({ baseUrl, key, model, prompt, schema|null, level, params: { temperature, maxTokens, headers }, stream }) → { method, url, headers, body }`
  - `buildModels({ baseUrl, key, headers, after? }) → { method: 'GET', url, headers }`
  - `parseModels(json) → { ids: string[], nextAfter: string|null }`，格式不符时抛错。
  - `createStream() → { feed(raw: string) → { error?: {code,message} }, received() → number, thinking() → boolean, end() → { data } | { error } }`
  - `parseResponse(json) → { data } | { error: {code,message} }`

- [ ] **Step 1: 写失败测试** `tests/verify-ai-providers-openai.js`

```js
'use strict';
/* OpenAI 兼容协议：地址规范化、请求构造、SSE 分帧、流式与非流式解析、模型列表。 */
const assert = require('assert');
const { createSseParser, formatCount } = require('../ai-providers/common');
const openai = require('../ai-providers/openai');

assert.strictEqual(openai.baseOf('https://api.deepseek.com/'), 'https://api.deepseek.com');
assert.strictEqual(openai.baseOf('https://x.com/v1/chat/completions'), 'https://x.com/v1');
assert.strictEqual(openai.baseOf('https://x.com/v1/models/'), 'https://x.com/v1');

// SSE：任意位置切块、\r\n、注释行、多个事件。
const text = 'data: {"a":1}\r\n\r\n: ping\n\ndata: {"a":2}\n\ndata: [DONE]\n\n';
for (let size = 1; size <= text.length; size++) {
  const parser = createSseParser();
  let out = [];
  for (let i = 0; i < text.length; i += size) out = out.concat(parser.push(text.slice(i, i + size)));
  out = out.concat(parser.end());
  assert.deepStrictEqual(out, ['{"a":1}', '{"a":2}', '[DONE]'], '切块大小 ' + size);
}
assert.deepStrictEqual(createSseParser().end(), []);
const tail = createSseParser(); tail.push('data: {"x":1}');
assert.deepStrictEqual(tail.end(), ['{"x":1}'], '流结束时没有空行也要处理最后一个事件');
assert.strictEqual(formatCount(1234567), '1,234,567');

// 请求构造。
const schema = { type: 'object' };
const base = { baseUrl: 'https://api.example.com/v1/', key: 'sk-test', model: 'm1', prompt: 'P', schema: schema,
  params: { temperature: null, maxTokens: null, headers: [{ name: 'HTTP-Referer', value: 'https://a.b' }] }, stream: true };
let req = openai.buildChat(Object.assign({ level: 'json_schema' }, base));
assert.strictEqual(req.method, 'POST');
assert.strictEqual(req.url, 'https://api.example.com/v1/chat/completions');
assert.deepStrictEqual(req.headers, { 'HTTP-Referer': 'https://a.b', 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: 'Bearer sk-test' });
assert.deepStrictEqual(req.body, { model: 'm1', messages: [{ role: 'user', content: 'P' }], stream: true,
  response_format: { type: 'json_schema', json_schema: { name: 'pe_edit', strict: true, schema: schema } } });
req = openai.buildChat(Object.assign({}, base, { level: 'json_object', stream: false, key: '', params: { temperature: 0.2, maxTokens: 4096, headers: [] } }));
assert.deepStrictEqual(req.headers, { 'Content-Type': 'application/json' }, '无 Key 时不发 Authorization，非流式不发 Accept');
assert.deepStrictEqual(req.body.response_format, { type: 'json_object' });
assert.match(req.body.messages[0].content, /^P\n\n## 输出格式\n[\s\S]*JSON Schema/);
assert.strictEqual(req.body.temperature, 0.2);
assert.strictEqual(req.body.max_tokens, 4096);
req = openai.buildChat(Object.assign({ level: 'off' }, base));
assert.ok(!('response_format' in req.body) && !('temperature' in req.body) && !('max_tokens' in req.body));
assert.match(req.body.messages[0].content, /JSON Schema/);
req = openai.buildChat(Object.assign({}, base, { schema: null, level: 'off' }));
assert.strictEqual(req.body.messages[0].content, 'P', '测试连接不带 Schema 提示');

// 模型列表。
assert.deepStrictEqual(openai.buildModels({ baseUrl: 'https://api.example.com/v1', key: 'k', headers: [] }),
  { method: 'GET', url: 'https://api.example.com/v1/models', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer k' } });
assert.deepStrictEqual(openai.parseModels({ data: [{ id: 'b' }, { id: 'a' }, {}] }), { ids: ['b', 'a'], nextAfter: null });
assert.deepStrictEqual(openai.parseModels({ models: [{ name: 'qwen2.5:7b' }, 'raw'] }), { ids: ['qwen2.5:7b', 'raw'], nextAfter: null });
assert.throws(() => openai.parseModels({ foo: 1 }), /格式无法识别/);

// 流式解析：思考内容只计入已接收字数，不进入结果。
let s = openai.createStream();
s.feed(JSON.stringify({ choices: [{ delta: { reasoning_content: '想一想' } }] }));
assert.strictEqual(s.thinking(), true);
assert.strictEqual(s.received(), 3);
s.feed(JSON.stringify({ choices: [{ delta: { content: '{"message":' } }] }));
s.feed(JSON.stringify({ choices: [{ delta: { content: '"ok"}' }, finish_reason: 'stop' }] }));
s.feed('[DONE]'); s.feed('不是 JSON');
assert.strictEqual(s.thinking(), false);
assert.deepStrictEqual(s.end(), { data: '{"message":"ok"}' });
s = openai.createStream();
s.feed(JSON.stringify({ choices: [{ delta: { content: '{' }, finish_reason: 'length' }] }));
assert.strictEqual(s.end().error.code, 'truncated');
assert.deepStrictEqual(openai.createStream().feed(JSON.stringify({ error: { message: '额度不足' } })), { error: { code: 'agent', message: '额度不足' } });

// 非流式解析。
assert.deepStrictEqual(openai.parseResponse({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }), { data: '{}' });
assert.strictEqual(openai.parseResponse({ choices: [{ message: { content: '{' }, finish_reason: 'length' }] }).error.code, 'truncated');
assert.strictEqual(openai.parseResponse({ error: { message: 'bad' } }).error.message, 'bad');
assert.strictEqual(openai.parseResponse({}).error.code, 'agent');
console.log('OpenAI 兼容协议检查通过');
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-ai-providers-openai.js`
Expected: FAIL，`Cannot find module '../ai-providers/common'`。

- [ ] **Step 3: 实现** `ai-providers/common.js`

```js
'use strict';
/* 服务商协议的公共部分：SSE 分帧、请求头合并、Schema 提示词。都是纯函数，不发请求。 */
const TRUNCATED = { code: 'truncated', message: '输出被截断，请在服务商高级设置中调大最大输出 token' };

// SSE 分帧：容忍任意位置切块与 \r\n，按空行切分事件，返回每个事件 data 行拼接后的文本。
function createSseParser() {
  let buffer = '';
  function take(final) {
    let hold = '';
    // 块末尾单独的 \r 可能与下一块开头的 \n 组成一个换行，留到下一块再处理。
    if (!final && buffer.endsWith('\r')) { hold = '\r'; buffer = buffer.slice(0, -1); }
    const parts = buffer.replace(/\r\n?/g, '\n').split('\n\n');
    buffer = (final ? '' : parts.pop()) + hold;
    const events = [];
    parts.forEach(function (block) {
      const lines = block.split('\n').filter(function (line) { return line.startsWith('data:'); });
      if (lines.length) events.push(lines.map(function (line) { return line.slice(5).replace(/^ /, ''); }).join('\n'));
    });
    return events;
  }
  return {
    push: function (chunk) { buffer += chunk; return take(false); },
    end: function () { return take(true); }
  };
}
// 先放用户的额外请求头，再放协议必需的头，避免被覆盖。
function mergeHeaders(extra, own) {
  const result = {};
  (extra || []).forEach(function (h) { result[h.name] = h.value; });
  return Object.assign(result, own);
}
function schemaHint(schema) {
  return '\n\n## 输出格式\n只输出一个 JSON 对象，不要输出任何其他文字，并符合以下 JSON Schema：\n' + JSON.stringify(schema);
}
function formatCount(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
module.exports = { TRUNCATED, createSseParser, mergeHeaders, schemaHint, formatCount };
```

- [ ] **Step 4: 实现** `ai-providers/openai.js`

```js
'use strict';
/* OpenAI 兼容协议：地址规范化、请求构造、模型列表与响应解析。纯函数，不发请求。 */
const { TRUNCATED, mergeHeaders, schemaHint } = require('./common');
const LEVELS = ['json_schema', 'json_object', 'off'];

function baseOf(url) {
  return String(url || '').trim().replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/i, '');
}
function headersFor(key, extra, stream) {
  const own = { 'Content-Type': 'application/json' };
  if (stream) own.Accept = 'text/event-stream';
  if (key) own.Authorization = 'Bearer ' + key;
  return mergeHeaders(extra, own);
}
// schema 为 null 时（测试连接）不附加输出格式说明；json_schema 级别由 response_format 约束，也不附加。
function buildChat(input) {
  const params = input.params || {};
  const hinted = !!input.schema && input.level !== 'json_schema';
  const body = { model: input.model, messages: [{ role: 'user', content: hinted ? input.prompt + schemaHint(input.schema) : input.prompt }], stream: !!input.stream };
  if (input.schema && input.level === 'json_schema') body.response_format = { type: 'json_schema', json_schema: { name: 'pe_edit', strict: true, schema: input.schema } };
  if (input.schema && input.level === 'json_object') body.response_format = { type: 'json_object' };
  if (params.temperature != null) body.temperature = params.temperature;
  if (params.maxTokens != null) body.max_tokens = params.maxTokens;
  return { method: 'POST', url: baseOf(input.baseUrl) + '/chat/completions', headers: headersFor(input.key, params.headers, input.stream), body: body };
}
function buildModels(input) {
  return { method: 'GET', url: baseOf(input.baseUrl) + '/models', headers: headersFor(input.key, input.headers, false) };
}
function parseModels(json) {
  const list = json && Array.isArray(json.data) ? json.data : json && Array.isArray(json.models) ? json.models : null;
  if (!list) throw new Error('模型列表格式无法识别');
  const ids = list.map(function (m) { return typeof m === 'string' ? m : m && (m.id || m.name); })
    .filter(function (id) { return typeof id === 'string' && id; });
  return { ids: ids, nextAfter: null };
}
function errorMessage(json) { return json && json.error ? String(json.error.message || json.error) : ''; }
// 正文计入结果；reasoning_content（DeepSeek、千问等的思考过程）只计入已接收字数。
function createStream() {
  let text = '', received = 0, thinking = false, truncated = false;
  return {
    feed: function (raw) {
      if (raw === '[DONE]') return {};
      let event;
      try { event = JSON.parse(raw); } catch (e) { return {}; }
      if (event && event.error) return { error: { code: 'agent', message: errorMessage(event).slice(0, 300) || '服务商返回错误' } };
      const choice = event && Array.isArray(event.choices) ? event.choices[0] : null;
      if (!choice) return {};
      const delta = choice.delta || {};
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) { received += delta.reasoning_content.length; thinking = true; }
      if (typeof delta.content === 'string' && delta.content) { text += delta.content; received += delta.content.length; thinking = false; }
      if (choice.finish_reason === 'length') truncated = true;
      return {};
    },
    received: function () { return received; },
    thinking: function () { return thinking; },
    end: function () { return truncated ? { error: TRUNCATED } : { data: text }; }
  };
}
function parseResponse(json) {
  if (json && json.error) return { error: { code: 'agent', message: errorMessage(json).slice(0, 300) } };
  const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
  if (!choice || !choice.message) return { error: { code: 'agent', message: '服务商响应缺少 choices' } };
  if (choice.finish_reason === 'length') return { error: TRUNCATED };
  return { data: typeof choice.message.content === 'string' ? choice.message.content : '' };
}
module.exports = { LEVELS, baseOf, buildChat, buildModels, parseModels, createStream, parseResponse };
```

- [ ] **Step 5: 运行确认通过**

Run: `node tests/verify-ai-providers-openai.js && npm test`
Expected: `OpenAI 兼容协议检查通过`，全部通过。

- [ ] **Step 6: 提交**

```bash
git add ai-providers/common.js ai-providers/openai.js tests/verify-ai-providers-openai.js
git commit -m "feat: 添加 OpenAI 兼容协议与 SSE 分帧" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Anthropic 协议

**Files:**
- Create: `ai-providers/anthropic.js`
- Test: `tests/verify-ai-providers-anthropic.js`（新）

**Interfaces:**
- Consumes: `ai-providers/common.js` 的 `TRUNCATED`、`mergeHeaders`、`schemaHint`。
- Produces: 与 Task 2 相同的协议模块接口；`LEVELS = ['tool', 'off']`；流式工具调用的结果 `data` 为对象。

- [ ] **Step 1: 写失败测试** `tests/verify-ai-providers-anthropic.js`

```js
'use strict';
/* Anthropic 协议：地址规范化、工具调用式结构化输出、模型分页与流式 / 非流式解析。 */
const assert = require('assert');
const anthropic = require('../ai-providers/anthropic');
const FENCE = '`'.repeat(3);

assert.strictEqual(anthropic.baseOf('https://api.anthropic.com/'), 'https://api.anthropic.com');
assert.strictEqual(anthropic.baseOf('https://gw.example.com/anthropic/v1/'), 'https://gw.example.com/anthropic');

const schema = { type: 'object' };
const base = { baseUrl: 'https://api.anthropic.com/v1', key: 'sk-ant', model: 'claude-x', prompt: 'P', schema: schema,
  params: { temperature: null, maxTokens: null, headers: [] }, stream: true };
let req = anthropic.buildChat(Object.assign({ level: 'tool' }, base));
assert.strictEqual(req.url, 'https://api.anthropic.com/v1/messages');
assert.deepStrictEqual(req.headers, { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01', Accept: 'text/event-stream', 'x-api-key': 'sk-ant' });
assert.strictEqual(req.body.max_tokens, 8192, '未设置时用默认最大输出');
assert.deepStrictEqual(req.body.tool_choice, { type: 'tool', name: 'submit_result' });
assert.deepStrictEqual(req.body.tools[0].input_schema, schema);
assert.strictEqual(req.body.messages[0].content, 'P');
assert.ok(!('temperature' in req.body));
req = anthropic.buildChat(Object.assign({}, base, { level: 'off', key: '', stream: false, params: { temperature: 0.5, maxTokens: 16, headers: [] } }));
assert.ok(!req.body.tools && !req.body.tool_choice);
assert.match(req.body.messages[0].content, /JSON Schema/);
assert.strictEqual(req.body.max_tokens, 16);
assert.strictEqual(req.body.temperature, 0.5);
assert.ok(!('x-api-key' in req.headers) && !('Accept' in req.headers));

assert.strictEqual(anthropic.buildModels({ baseUrl: 'https://api.anthropic.com', key: 'k', headers: [] }).url, 'https://api.anthropic.com/v1/models?limit=1000');
assert.strictEqual(anthropic.buildModels({ baseUrl: 'https://api.anthropic.com', key: 'k', headers: [], after: 'a b' }).url, 'https://api.anthropic.com/v1/models?limit=1000&after_id=a%20b');
assert.deepStrictEqual(anthropic.parseModels({ data: [{ id: 'm1' }], has_more: true, last_id: 'm1' }), { ids: ['m1'], nextAfter: 'm1' });
assert.deepStrictEqual(anthropic.parseModels({ data: [{ id: 'm2' }], has_more: false, last_id: 'm2' }), { ids: ['m2'], nextAfter: null });
assert.throws(() => anthropic.parseModels({}), /格式无法识别/);

let s = anthropic.createStream();
[
  { type: 'message_start' },
  { type: 'content_block_start', content_block: { type: 'tool_use' } },
  { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '嗯' } },
  { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"message":"ok",' } },
  { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '"patches":[]}' } },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
  { type: 'message_stop' }
].forEach(e => s.feed(JSON.stringify(e)));
assert.deepStrictEqual(s.end(), { data: { message: 'ok', patches: [] } });
assert.strictEqual(s.received(), 30);
s = anthropic.createStream();
const fenced = FENCE + 'json\n{}\n' + FENCE;
s.feed(JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: fenced } }));
assert.deepStrictEqual(s.end(), { data: fenced }, '关闭结构化时返回文本');
s = anthropic.createStream();
s.feed(JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }));
assert.strictEqual(s.end().error.code, 'truncated');
assert.deepStrictEqual(anthropic.createStream().feed(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: '过载' } })),
  { error: { code: 'agent', message: '过载' } });

assert.deepStrictEqual(anthropic.parseResponse({ content: [{ type: 'text', text: '先说明' }, { type: 'tool_use', input: { message: 'ok', patches: [] } }], stop_reason: 'tool_use' }),
  { data: { message: 'ok', patches: [] } });
assert.deepStrictEqual(anthropic.parseResponse({ content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' }), { data: 'OK' });
assert.strictEqual(anthropic.parseResponse({ content: [], stop_reason: 'max_tokens' }).error.code, 'truncated');
assert.strictEqual(anthropic.parseResponse({ type: 'error', error: { message: 'bad' } }).error.message, 'bad');
console.log('Anthropic 协议检查通过');
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-ai-providers-anthropic.js`
Expected: FAIL，`Cannot find module '../ai-providers/anthropic'`。

- [ ] **Step 3: 实现** `ai-providers/anthropic.js`

```js
'use strict';
/* Anthropic 原生协议：地址规范化、请求构造、模型列表分页与响应解析。结构化输出用强制工具调用。纯函数，不发请求。 */
const { TRUNCATED, mergeHeaders, schemaHint } = require('./common');
const LEVELS = ['tool', 'off'];
const VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 8192;
const TOOL = 'submit_result';

function baseOf(url) { return String(url || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, ''); }
function headersFor(key, extra, stream) {
  const own = { 'Content-Type': 'application/json', 'anthropic-version': VERSION };
  if (stream) own.Accept = 'text/event-stream';
  if (key) own['x-api-key'] = key;
  return mergeHeaders(extra, own);
}
function buildChat(input) {
  const params = input.params || {};
  const useTool = !!input.schema && input.level === 'tool';
  const content = input.schema && !useTool ? input.prompt + schemaHint(input.schema) : input.prompt;
  const body = { model: input.model, max_tokens: params.maxTokens != null ? params.maxTokens : DEFAULT_MAX_TOKENS,
    messages: [{ role: 'user', content: content }], stream: !!input.stream };
  if (useTool) {
    body.tools = [{ name: TOOL, description: '提交对原型元件的修改结果', input_schema: input.schema }];
    body.tool_choice = { type: 'tool', name: TOOL };
  }
  if (params.temperature != null) body.temperature = params.temperature;
  return { method: 'POST', url: baseOf(input.baseUrl) + '/v1/messages', headers: headersFor(input.key, params.headers, input.stream), body: body };
}
function buildModels(input) {
  const query = '?limit=1000' + (input.after ? '&after_id=' + encodeURIComponent(input.after) : '');
  return { method: 'GET', url: baseOf(input.baseUrl) + '/v1/models' + query, headers: headersFor(input.key, input.headers, false) };
}
function parseModels(json) {
  if (!json || !Array.isArray(json.data)) throw new Error('模型列表格式无法识别');
  const ids = json.data.map(function (m) { return m && m.id; }).filter(function (id) { return typeof id === 'string' && id; });
  return { ids: ids, nextAfter: json.has_more && typeof json.last_id === 'string' ? json.last_id : null };
}
function errorMessage(json) { return json && json.error ? String(json.error.message || json.error.type || '') : ''; }
// 工具调用时结果由 input_json_delta 拼成 JSON；关闭结构化时结果是文本。思考内容只计入已接收字数。
function createStream() {
  let text = '', json = '', received = 0, thinking = false, truncated = false;
  return {
    feed: function (raw) {
      let event;
      try { event = JSON.parse(raw); } catch (e) { return {}; }
      if (!event || typeof event !== 'object') return {};
      if (event.type === 'error') return { error: { code: 'agent', message: errorMessage(event).slice(0, 300) || '服务商返回错误' } };
      if (event.type === 'content_block_delta' && event.delta) {
        const d = event.delta;
        if (d.type === 'text_delta' && typeof d.text === 'string') { text += d.text; received += d.text.length; thinking = false; }
        else if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') { json += d.partial_json; received += d.partial_json.length; thinking = false; }
        else if (d.type === 'thinking_delta' && typeof d.thinking === 'string') { received += d.thinking.length; thinking = true; }
      }
      if (event.type === 'message_delta' && event.delta && event.delta.stop_reason === 'max_tokens') truncated = true;
      return {};
    },
    received: function () { return received; },
    thinking: function () { return thinking; },
    end: function () {
      if (truncated) return { error: TRUNCATED };
      if (json) { try { return { data: JSON.parse(json) }; } catch (e) { return { data: json }; } }
      return { data: text };
    }
  };
}
function parseResponse(json) {
  if (json && json.type === 'error') return { error: { code: 'agent', message: errorMessage(json).slice(0, 300) } };
  if (!json || !Array.isArray(json.content)) return { error: { code: 'agent', message: '服务商响应缺少 content' } };
  if (json.stop_reason === 'max_tokens') return { error: TRUNCATED };
  const tool = json.content.filter(function (c) { return c && c.type === 'tool_use'; })[0];
  if (tool) return { data: tool.input };
  return { data: json.content.filter(function (c) { return c && c.type === 'text'; }).map(function (c) { return c.text; }).join('') };
}
module.exports = { LEVELS, baseOf, buildChat, buildModels, parseModels, createStream, parseResponse };
```

- [ ] **Step 4: 运行确认通过**

Run: `node tests/verify-ai-providers-anthropic.js && npm test`
Expected: `Anthropic 协议检查通过`，全部通过。

- [ ] **Step 5: 提交**

```bash
git add ai-providers/anthropic.js tests/verify-ai-providers-anthropic.js
git commit -m "feat: 添加 Anthropic 协议与工具调用式结构化输出" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: HTTP 运行器

**Files:**
- Create: `ai-providers/http-runner.js`
- Test: `tests/verify-ai-http-runner.js`（新）

**Interfaces:**
- Consumes: Task 2、3 的协议模块接口；`common.createSseParser`、`common.formatCount`。
- Produces: `require('./ai-providers/http-runner')(deps)`，`deps = { fetch(url, init) → Promise<Response>, now?() → number, timeouts?: { models?: number, test?: number } }`，返回：
  - `chat({ provider: { id, name, protocol, baseUrl, params: { temperature, maxTokens, structured, stream, headers } }, key, model, prompt, schema, onEvent }) → { cancel() }`。`onEvent` 收到多次 `{ type: 'progress', text }`，最后一次 `{ type: 'result', data }` 或 `{ type: 'error', code, message }`；取消后不再回调。
  - `listModels({ name, protocol, baseUrl, headers, key }) → Promise<{ ok: true, models: string[] } | { ok: false, code, error }>`
  - `testProvider({ name, protocol, baseUrl, headers, key, model }) → Promise<{ ok: true, latencyMs, reply } | { ok: false, code, error }>`

- [ ] **Step 1: 写失败测试** `tests/verify-ai-http-runner.js`

```js
'use strict';
/* 直连运行器：流式结果与进度节流、降级链与缓存、错误分类、取消、大小上限、模型列表分页、测试连接。 */
const assert = require('assert');
const createRunner = require('../ai-providers/http-runner');
const enc = new TextEncoder();
function sse(chunks, status) {
  const body = new ReadableStream({ start(c) { chunks.forEach(t => c.enqueue(enc.encode(t))); c.close(); } });
  return new Response(body, { status: status || 200 });
}
function json(value, status) { return new Response(JSON.stringify(value), { status: status || 200 }); }
function delta(text) { return 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n'; }
function provider(params, protocol) {
  return { id: 'p-00000001', name: 'DeepSeek', protocol: protocol || 'openai', baseUrl: 'https://api.example.com/v1',
    params: Object.assign({ temperature: null, maxTokens: null, structured: 'auto', stream: true, headers: [] }, params) };
}
function runChat(runner, opts) {
  return new Promise(resolve => {
    const events = [];
    runner.chat(Object.assign({ key: 'sk-secret', model: 'm1', prompt: 'P', schema: { type: 'object' },
      onEvent: e => { events.push(e); if (e.type !== 'progress') resolve(events); } }, opts));
  });
}
function hang() {
  return (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
}
(async function () {
  // 1. 流式成功：结果拼接、进度节流、请求带 Key。
  let clock = 0; const calls = [];
  let runner = createRunner({ now: () => (clock += 100), fetch: async (url, init) => {
    calls.push({ url, init });
    return sse([delta('{"message":'), delta('"ok",'), delta('"patches":[]}'), 'data: [DONE]\n\n']);
  } });
  let events = await runChat(runner, { provider: provider() });
  assert.deepStrictEqual(events.at(-1), { type: 'result', data: '{"message":"ok","patches":[]}' });
  assert.strictEqual(events[0].text, 'DeepSeek · m1 请求中');
  const progress = events.filter(e => e.type === 'progress');
  assert.ok(progress.length >= 2 && progress.length <= 3, '进度被节流：' + progress.length);
  assert.ok(progress.some(e => /^DeepSeek · m1 生成中，已接收 \d+ 字$/.test(e.text)));
  assert.strictEqual(calls[0].url, 'https://api.example.com/v1/chat/completions');
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer sk-secret');
  assert.strictEqual(JSON.parse(calls[0].init.body).response_format.type, 'json_schema');
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  // 2. 降级：json_schema 返回 400 → json_object 成功，并按「服务商 + 模型」缓存。
  const bodies = [];
  runner = createRunner({ fetch: async (url, init) => {
    const body = JSON.parse(init.body); bodies.push(body);
    if (body.response_format && body.response_format.type === 'json_schema') return json({ error: { message: 'response_format json_schema is not supported' } }, 400);
    return sse([delta('{}'), 'data: [DONE]\n\n']);
  } });
  events = await runChat(runner, { provider: provider() });
  assert.deepStrictEqual(events.at(-1), { type: 'result', data: '{}' });
  assert.deepStrictEqual(bodies.map(b => b.response_format && b.response_format.type), ['json_schema', 'json_object']);
  assert.ok(events.some(e => e.type === 'progress' && e.text === '服务商不支持结构化输出，改用JSON 模式重试'));
  await runChat(runner, { provider: provider() });
  assert.deepStrictEqual(bodies.map(b => b.response_format && b.response_format.type), ['json_schema', 'json_object', 'json_object'], '再次请求直接用缓存的级别');

  // 3. 与结构化无关的 400 不降级；指定级别时不降级。
  runner = createRunner({ fetch: async () => json({ error: { message: 'model not found' } }, 400) });
  events = await runChat(runner, { provider: provider() });
  assert.deepStrictEqual(events.at(-1), { type: 'error', code: 'agent', message: '请求失败（HTTP 400）：model not found' });
  let count = 0;
  runner = createRunner({ fetch: async () => { count++; return json({ error: { message: 'response_format unsupported' } }, 400); } });
  await runChat(runner, { provider: provider({ structured: 'json_schema' }) });
  assert.strictEqual(count, 1);

  // 4. 错误分类，错误信息不含 Key。
  for (const [status, code, re] of [[401, 'auth', /API Key 无效或无权限，请在「AI 助手设置」中检查「DeepSeek」/], [404, 'not-found', /Base URL/], [429, 'rate-limit', /额度/], [503, 'server', /HTTP 503/]]) {
    runner = createRunner({ fetch: async () => json({ error: { message: 'x' } }, status) });
    const last = (await runChat(runner, { provider: provider() })).at(-1);
    assert.strictEqual(last.code, code); assert.match(last.message, re);
    assert.ok(!last.message.includes('sk-secret'));
  }
  runner = createRunner({ fetch: async () => { throw new TypeError('fetch failed'); } });
  let last = (await runChat(runner, { provider: Object.assign(provider(), { baseUrl: 'http://localhost:11434/v1' }) })).at(-1);
  assert.strictEqual(last.code, 'network');
  assert.match(last.message, /^无法连接 localhost，请确认本地模型服务已启动（fetch failed）$/);

  // 5. 截断、非流式。
  runner = createRunner({ fetch: async () => sse(['data: ' + JSON.stringify({ choices: [{ delta: { content: '{' }, finish_reason: 'length' }] }) + '\n\n']) });
  assert.strictEqual((await runChat(runner, { provider: provider() })).at(-1).code, 'truncated');
  runner = createRunner({ fetch: async () => json({ choices: [{ message: { content: '{"a":1}' }, finish_reason: 'stop' }] }) });
  assert.deepStrictEqual((await runChat(runner, { provider: provider({ stream: false }) })).at(-1), { type: 'result', data: '{"a":1}' });

  // 6. Anthropic：工具调用结果为对象，Key 放在 x-api-key。
  runner = createRunner({ fetch: async (url, init) => {
    assert.strictEqual(init.headers['x-api-key'], 'sk-secret');
    return sse(['event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"message":"ok","patches":[]}' } }) + '\n\n',
      'data: {"type":"message_stop"}\n\n']);
  } });
  assert.deepStrictEqual((await runChat(runner, { provider: provider({}, 'anthropic') })).at(-1), { type: 'result', data: { message: 'ok', patches: [] } });

  // 7. 取消：中止请求，之后不再回调。
  let aborted = false;
  runner = createRunner({ fetch: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => { aborted = true; reject(new DOMException('aborted', 'AbortError')); })) });
  const seen = [];
  runner.chat({ provider: provider(), key: 'k', model: 'm1', prompt: 'P', schema: {}, onEvent: e => seen.push(e) }).cancel();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(aborted, true);
  assert.deepStrictEqual(seen.map(e => e.type), ['progress'], '取消后只剩发送前的进度');

  // 8. 超过 4 MB 中止。
  const big = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'x'.repeat(1024 * 1024) } }] }) + '\n\n';
  runner = createRunner({ fetch: async () => sse([big, big, big, big, big]) });
  assert.strictEqual((await runChat(runner, { provider: provider() })).at(-1).code, 'too-large');

  // 9. 模型列表：Anthropic 翻页、去重排序；超时；鉴权失败。
  const urls = [];
  runner = createRunner({ fetch: async url => {
    urls.push(url);
    return url.includes('after_id') ? json({ data: [{ id: 'a' }, { id: 'c' }], has_more: false }) : json({ data: [{ id: 'c' }, { id: 'b' }], has_more: true, last_id: 'b' });
  } });
  assert.deepStrictEqual(await runner.listModels({ name: 'A', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', headers: [], key: 'k' }), { ok: true, models: ['a', 'b', 'c'] });
  assert.strictEqual(urls[1], 'https://api.anthropic.com/v1/models?limit=1000&after_id=b');
  runner = createRunner({ timeouts: { models: 30 }, fetch: hang() });
  assert.deepStrictEqual(await runner.listModels({ name: 'A', protocol: 'openai', baseUrl: 'https://x.com/v1', headers: [], key: '' }), { ok: false, code: 'timeout', error: '拉取模型列表超时' });
  runner = createRunner({ fetch: async () => json({ error: { message: 'bad key' } }, 401) });
  assert.strictEqual((await runner.listModels({ name: 'A', protocol: 'openai', baseUrl: 'https://x.com/v1', headers: [], key: 'k' })).code, 'auth');

  // 10. 测试连接：非流式、不带结构化参数，Anthropic 的 max_tokens 为 16。
  let testBody;
  runner = createRunner({ fetch: async (url, init) => { testBody = JSON.parse(init.body); return json({ content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' }); } });
  const tested = await runner.testProvider({ name: 'A', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', headers: [], key: 'k', model: 'claude-x' });
  assert.strictEqual(tested.ok, true); assert.strictEqual(tested.reply, 'OK'); assert.ok(tested.latencyMs >= 0);
  assert.strictEqual(testBody.max_tokens, 16); assert.strictEqual(testBody.stream, false); assert.ok(!testBody.tools);
  console.log('直连运行器检查通过');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-ai-http-runner.js`
Expected: FAIL，`Cannot find module '../ai-providers/http-runner'`。

- [ ] **Step 3: 实现** `ai-providers/http-runner.js`

```js
'use strict';
/* 直连服务商：发请求、取消、流式读取、结构化输出降级与错误分类。fetch 由调用方注入（主进程传 net.fetch）。
 * Key 只放进请求头，不写日志，也不出现在返回的错误信息里。 */
const { createSseParser, formatCount } = require('./common');
const PROTOCOLS = { openai: require('./openai'), anthropic: require('./anthropic') };
const MAX_CHARS = 4 * 1024 * 1024;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];
const FALLBACK = /response_format|json_schema|json_object|structured|tool/i;
const LEVEL_NAMES = { json_object: 'JSON 模式', off: '提示词约束' };

function detailOf(text) {
  try {
    const json = JSON.parse(text);
    const value = json && json.error ? (json.error.message || json.error) : json && json.message;
    if (typeof value === 'string') return value.slice(0, 300);
  } catch (e) { /* 不是 JSON 时用原文。 */ }
  return String(text || '').trim().slice(0, 300);
}
function withDetail(text, detail) { return detail ? text + '：' + detail : text; }
function classifyStatus(status, bodyText, name) {
  const detail = detailOf(bodyText);
  if (status === 401 || status === 403) return { code: 'auth', message: withDetail('API Key 无效或无权限，请在「AI 助手设置」中检查「' + name + '」', detail) };
  if (status === 404) return { code: 'not-found', message: withDetail('接口地址或模型名不存在，请检查 Base URL 和模型', detail) };
  if (status === 429) return { code: 'rate-limit', message: withDetail('请求过于频繁或额度不足', detail) };
  if (status >= 500) return { code: 'server', message: withDetail('服务商暂时不可用（HTTP ' + status + '）', detail) };
  return { code: 'agent', message: withDetail('请求失败（HTTP ' + status + '）', detail) };
}
function classifyNetwork(error, baseUrl) {
  let host = '';
  try { host = new URL(baseUrl).hostname; } catch (e) { /* 地址已在保存时校验。 */ }
  const local = LOCAL_HOSTS.indexOf(host) >= 0;
  return { code: 'network', message: '无法连接 ' + (host || baseUrl) + (local ? '，请确认本地模型服务已启动' : '') + '（' + String((error && error.message) || error) + '）' };
}
async function textOf(response) { try { return await response.text(); } catch (e) { return ''; } }
function fail(code, message) { return { ok: false, code: code, error: message }; }
function failFrom(error) { return fail(error.code, error.message); }

module.exports = function createRunner(deps) {
  const now = deps.now || Date.now;
  const timeouts = Object.assign({ models: 20000, test: 30000 }, deps.timeouts);
  const levelCache = new Map();

  function send(spec, signal) {
    return deps.fetch(spec.url, { method: spec.method, headers: spec.headers, body: spec.body ? JSON.stringify(spec.body) : undefined, signal: signal });
  }
  function levelsFor(provider) {
    const setting = provider.params.structured;
    if (setting === 'auto') return PROTOCOLS[provider.protocol].LEVELS.slice();
    if (provider.protocol === 'anthropic') return [setting === 'off' ? 'off' : 'tool'];
    return [setting];
  }
  async function readStream(response, proto, label, progress) {
    const parser = createSseParser(), stream = proto.createStream();
    const reader = response.body.getReader(), decoder = new TextDecoder();
    function handle(items) {
      for (const raw of items) {
        const step = stream.feed(raw);
        if (step.error) return step.error;
        if (stream.received() > MAX_CHARS) return { code: 'too-large', message: '响应过大，已中止' };
      }
      if (items.length) progress(label + (stream.thinking() ? ' 思考中' : ' 生成中') + '，已接收 ' + formatCount(stream.received()) + ' 字');
      return null;
    }
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const error = handle(parser.push(decoder.decode(chunk.value, { stream: true })));
      if (error) { reader.cancel().catch(function () {}); return Object.assign({ type: 'error' }, error); }
    }
    const error = handle(parser.push(decoder.decode()).concat(parser.end()));
    if (error) return Object.assign({ type: 'error' }, error);
    const end = stream.end();
    return end.error ? Object.assign({ type: 'error' }, end.error) : { type: 'result', data: end.data };
  }
  async function readJson(response, proto) {
    const text = await textOf(response);
    if (text.length > MAX_CHARS) return { type: 'error', code: 'too-large', message: '响应过大，已中止' };
    let json;
    try { json = JSON.parse(text); } catch (e) { return { type: 'error', code: 'agent', message: '服务商返回的不是 JSON：' + text.slice(0, 200) }; }
    const out = proto.parseResponse(json);
    return out.error ? Object.assign({ type: 'error' }, out.error) : { type: 'result', data: out.data };
  }

  function chat(options) {
    const controller = new AbortController();
    const provider = options.provider, proto = PROTOCOLS[provider.protocol];
    const label = provider.name + ' · ' + options.model;
    const auto = provider.params.structured === 'auto';
    const cacheKey = provider.id + '\n' + options.model;
    let levels = levelsFor(provider);
    if (auto && levelCache.has(cacheKey)) levels = levels.slice(Math.max(0, levels.indexOf(levelCache.get(cacheKey))));
    let lastProgress = -Infinity;
    function emit(event) { if (!controller.signal.aborted) options.onEvent(event); }
    function progress(text, force) {
      const t = now();
      if (!force && t - lastProgress < 250) return;
      lastProgress = t;
      emit({ type: 'progress', text: text });
    }
    async function attempt() {
      for (let i = 0; i < levels.length; i++) {
        const spec = proto.buildChat({ baseUrl: provider.baseUrl, key: options.key, model: options.model, prompt: options.prompt,
          schema: options.schema, level: levels[i], params: provider.params, stream: provider.params.stream });
        let response;
        try { response = await send(spec, controller.signal); }
        catch (e) { return Object.assign({ type: 'error' }, classifyNetwork(e, provider.baseUrl)); }
        if (!response.ok) {
          const body = await textOf(response);
          // 只有服务商明确不支持结构化参数时才降级，其他 400 原样报告。
          if (i < levels.length - 1 && (response.status === 400 || response.status === 422) && FALLBACK.test(body)) {
            progress('服务商不支持结构化输出，改用' + LEVEL_NAMES[levels[i + 1]] + '重试', true);
            continue;
          }
          return Object.assign({ type: 'error' }, classifyStatus(response.status, body, provider.name));
        }
        if (auto) levelCache.set(cacheKey, levels[i]);
        return provider.params.stream && response.body ? readStream(response, proto, label, progress) : readJson(response, proto);
      }
      return { type: 'error', code: 'agent', message: '服务商拒绝了所有输出格式' };
    }
    progress(label + ' 请求中', true);
    attempt().then(emit, function (e) { emit({ type: 'error', code: 'agent', message: String((e && e.message) || e) }); });
    return { cancel: function () { controller.abort(); } };
  }

  async function listModels(input) {
    const proto = PROTOCOLS[input.protocol];
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeouts.models);
    try {
      const ids = [];
      let after = null;
      for (let page = 0; page < 10; page++) {
        const spec = proto.buildModels({ baseUrl: input.baseUrl, key: input.key, headers: input.headers, after: after });
        let response;
        try { response = await send(spec, controller.signal); }
        catch (e) { return controller.signal.aborted ? fail('timeout', '拉取模型列表超时') : failFrom(classifyNetwork(e, input.baseUrl)); }
        const text = await textOf(response);
        if (controller.signal.aborted) return fail('timeout', '拉取模型列表超时');
        if (!response.ok) return failFrom(classifyStatus(response.status, text, input.name));
        let parsed;
        try { parsed = proto.parseModels(JSON.parse(text)); } catch (e) { return fail('agent', '模型列表格式无法识别'); }
        parsed.ids.forEach(function (id) { ids.push(id); });
        if (!parsed.nextAfter) break;
        after = parsed.nextAfter;
      }
      const valid = ids.filter(function (id) { return id.length <= 200 && !/[\u0000-\u001f\u007f]/.test(id); });
      return { ok: true, models: Array.from(new Set(valid)).sort().slice(0, 2000) };
    } finally { clearTimeout(timer); }
  }

  async function testProvider(input) {
    const proto = PROTOCOLS[input.protocol];
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeouts.test);
    const started = now();
    try {
      const spec = proto.buildChat({ baseUrl: input.baseUrl, key: input.key, model: input.model, prompt: '这是连接测试，只回复 OK。', schema: null, level: 'off',
        params: { temperature: null, maxTokens: input.protocol === 'anthropic' ? 16 : null, headers: input.headers }, stream: false });
      let response;
      try { response = await send(spec, controller.signal); }
      catch (e) { return controller.signal.aborted ? fail('timeout', '测试连接超时') : failFrom(classifyNetwork(e, input.baseUrl)); }
      if (!response.ok) return failFrom(classifyStatus(response.status, await textOf(response), input.name));
      const out = await readJson(response, proto);
      if (controller.signal.aborted) return fail('timeout', '测试连接超时');
      if (out.type === 'error') return fail(out.code, out.message);
      return { ok: true, latencyMs: now() - started, reply: (typeof out.data === 'string' ? out.data : JSON.stringify(out.data)).slice(0, 50) };
    } finally { clearTimeout(timer); }
  }

  return { chat: chat, listModels: listModels, testProvider: testProvider };
};
```

- [ ] **Step 4: 运行确认通过**

Run: `node tests/verify-ai-http-runner.js && npm test`
Expected: `直连运行器检查通过`，全部通过。

- [ ] **Step 5: 提交**

```bash
git add ai-providers/http-runner.js tests/verify-ai-http-runner.js
git commit -m "feat: 添加直连模型服务商的 HTTP 运行器" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: 设置存储 `ai-settings.js`

**Files:**
- Create: `ai-settings.js`
- Test: `tests/verify-ai-settings.js`（新）

**Interfaces:**
- Produces: `require('./ai-settings')(options)`，`options = { app, dir, cliIds: string[], safeStorage?, log? }`，返回：
  - `load()` → 内部设置（含 `apiKey: { encrypted }`），只在主进程使用。
  - `view()` → 脱敏视图 `{ version: 2, defaultTarget, timeoutMs, wholePageTimeoutMs, privacyAcknowledged, keyStorage: 'encrypted'|'session', providers: [{ id, name, protocol, baseUrl, models, params, hasKey, keyHint, keyError }] }`。
  - `saveGeneral(partial)` → `{ ok, settings, warning? } | { ok: false, error }`，接受 `defaultTarget`、`timeoutMs`、`wholePageTimeoutMs`、`privacyAcknowledged`。
  - `saveProvider(input, apiKey)` → `{ ok, provider, warning? } | { ok: false, error }`；`apiKey` 字符串替换、`null` 清除、`undefined` 保持。
  - `deleteProvider(id)` → `{ ok, settings, warning? } | { ok: false, error }`。
  - `getProvider(id)` → 不含 Key 的服务商副本或 `null`。`getKey(id)` → 明文 Key 或 `''`。
  - 静态函数：`require('./ai-settings').validBaseUrl(url) → ''|错误文案`，`.normalizeParams(raw) → { params } | { error }`。

- [ ] **Step 1: 写失败测试** `tests/verify-ai-settings.js`

```js
'use strict';
/* AI 设置存储：迁移、校验、Key 加解密、脱敏视图、内存兜底与默认模型维护。 */
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os');
const createStore = require('../ai-settings');
function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-settings-')); }
function fakeSafe(available) {
  return { isEncryptionAvailable: () => available,
    encryptString: text => Buffer.from('enc:' + Buffer.from(text).toString('hex')),
    decryptString: buf => { const s = buf.toString(); if (!s.startsWith('enc:')) throw new Error('bad'); return Buffer.from(s.slice(4), 'hex').toString(); } };
}
function make(dir, safe) { return createStore({ app: { getPath: () => dir }, dir: dir, cliIds: ['claude', 'codex'], safeStorage: safe }); }
const provider = { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/', models: [{ id: 'deepseek-chat', enabled: true }],
  params: { headers: [{ name: 'HTTP-Referer', value: 'https://a.b' }] } };

// 1. 无文件时的默认值。
let dir = tempDir(), store = make(dir, fakeSafe(true));
assert.deepStrictEqual(store.view(), { version: 2, defaultTarget: { type: 'cli', id: 'claude' }, timeoutMs: 240000, wholePageTimeoutMs: 600000,
  privacyAcknowledged: false, keyStorage: 'encrypted', providers: [] });

// 2. v1 迁移。
dir = tempDir();
fs.writeFileSync(path.join(dir, 'ai-settings.json'), JSON.stringify({ defaultAgent: 'codex', timeoutMs: 30000, wholePageTimeoutMs: 600000, privacyAcknowledged: true }));
store = make(dir, fakeSafe(true));
assert.deepStrictEqual(store.view().defaultTarget, { type: 'cli', id: 'codex' });
assert.strictEqual(store.view().timeoutMs, 30000);
assert.strictEqual(store.view().privacyAcknowledged, true);

// 3. 新建服务商：规范化、默认参数、Key 加密写盘、脱敏视图。
let saved = store.saveProvider(provider, '  sk-1234567890abcd  ');
assert.strictEqual(saved.ok, true, saved.error);
const id = saved.provider.id;
assert.match(id, /^p-[0-9a-f]{8}$/);
assert.strictEqual(saved.provider.baseUrl, 'https://api.deepseek.com');
assert.deepStrictEqual(saved.provider.params, { temperature: null, maxTokens: null, structured: 'auto', stream: true, headers: [{ name: 'HTTP-Referer', value: 'https://a.b' }] });
assert.deepStrictEqual(saved.provider.models, [{ id: 'deepseek-chat', enabled: true, manual: false }]);
assert.strictEqual(saved.provider.hasKey, true);
assert.strictEqual(saved.provider.keyHint, '…abcd');
const file = fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8');
assert.ok(!file.includes('sk-1234567890abcd'), '文件里没有明文 Key');
assert.strictEqual(JSON.parse(file).version, 2);
assert.ok(!JSON.stringify(store.view()).includes('sk-1234567890abcd'), '视图里没有明文 Key');
assert.strictEqual(store.getKey(id), 'sk-1234567890abcd');
assert.strictEqual(make(dir, fakeSafe(true)).getKey(id), 'sk-1234567890abcd', '重新加载后能解密');
assert.ok(!('apiKey' in store.getProvider(id)));

// 4. Key 保持、清除、替换。
assert.strictEqual(store.saveProvider(Object.assign({ id: id }, provider, { name: 'DS' })).provider.hasKey, true, 'undefined 保持不变');
assert.strictEqual(store.saveProvider(Object.assign({ id: id }, provider), null).provider.hasKey, false, 'null 清除');
assert.strictEqual(store.saveProvider(Object.assign({ id: id }, provider), 'short').provider.keyHint, '已保存');
assert.strictEqual(store.saveProvider(Object.assign({ id: id }, provider), 'has space').ok, false);

// 5. 校验。
[
  [{ name: '' }, /名称/], [{ protocol: 'gemini' }, /协议/], [{ baseUrl: 'ftp://x' }, /http/], [{ baseUrl: 'https://u:p@x.com' }, /用户名/],
  [{ baseUrl: 'https://x.com/v1?a=1' }, /查询/], [{ models: [{ id: 'a' }, { id: 'a' }] }, /重复/], [{ models: [{ id: 'a\nb' }] }, /控制字符/],
  [{ params: { temperature: 3 } }, /temperature/], [{ params: { maxTokens: 1.5 } }, /最大输出/], [{ params: { structured: 'xml' } }, /结构化/],
  [{ params: { headers: [{ name: 'Authorization', value: 'Bearer x' }] } }, /API Key/], [{ params: { headers: [{ name: 'X-A', value: 'a\nb' }] } }, /换行/]
].forEach(function ([patch, re]) {
  const out = store.saveProvider(Object.assign({}, provider, patch));
  assert.strictEqual(out.ok, false, JSON.stringify(patch));
  assert.match(out.error, re);
});
assert.strictEqual(store.saveProvider(Object.assign({ id: 'p-ffffffff' }, provider)).ok, false, '不存在的 id');

// 6. 默认模型。
assert.strictEqual(store.saveGeneral({ defaultTarget: { type: 'provider', providerId: id, model: 'deepseek-chat' } }).ok, true);
assert.strictEqual(store.saveGeneral({ defaultTarget: { type: 'provider', providerId: id, model: 'nope' } }).ok, false);
assert.strictEqual(store.saveGeneral({ defaultTarget: { type: 'cli', id: 'evil' } }).ok, false);
assert.strictEqual(store.saveGeneral({ timeoutMs: 10 }).ok, false);
store.saveProvider(Object.assign({ id: id }, provider, { models: [{ id: 'other', enabled: true }] }));
assert.strictEqual(store.view().defaultTarget, null, '默认模型被移除后置空');
store.saveGeneral({ defaultTarget: { type: 'provider', providerId: id, model: 'other' } });
assert.strictEqual(store.deleteProvider(id).ok, true);
assert.strictEqual(store.view().defaultTarget, null, '删除服务商后置空');
assert.strictEqual(store.deleteProvider(id).ok, false);

// 7. 加密不可用：Key 只在内存。
dir = tempDir(); store = make(dir, fakeSafe(false));
saved = store.saveProvider(provider, 'sk-session-key-0001');
assert.match(saved.warning, /只在本次运行有效/);
assert.strictEqual(store.view().keyStorage, 'session');
assert.strictEqual(store.getKey(saved.provider.id), 'sk-session-key-0001');
assert.ok(!fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8').includes('sk-session'), '文件里没有明文 Key');

// 8. 解密失败视为无 Key；无效服务商被忽略。
dir = tempDir();
fs.writeFileSync(path.join(dir, 'ai-settings.json'), JSON.stringify({ version: 2, defaultTarget: null, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false,
  providers: [Object.assign({}, provider, { id: 'p-0000000a', baseUrl: 'https://api.deepseek.com', apiKey: { encrypted: Buffer.from('garbage').toString('base64') } }), { id: 'bad', name: 'x' }] }));
store = make(dir, fakeSafe(true));
const loaded = store.view().providers;
assert.strictEqual(loaded.length, 1);
assert.strictEqual(loaded[0].hasKey, false);
assert.match(loaded[0].keyError, /无法解密/);
assert.strictEqual(store.getKey('p-0000000a'), '');
console.log('AI 设置存储检查通过');
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-ai-settings.js`
Expected: FAIL，`Cannot find module '../ai-settings'`。

- [ ] **Step 3: 实现** `ai-settings.js`

```js
'use strict';
/* AI 设置存储：目录兜底读写、v1→v2 迁移、校验、API Key 加解密与给渲染层的脱敏视图。
 * Key 明文只出现在主进程内存中：写入文件前用 safeStorage 加密；系统不支持加密时只保存在内存里。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STRUCTURED = ['auto', 'json_schema', 'json_object', 'off'];
const FORBIDDEN_HEADERS = ['host', 'content-length', 'content-type', 'connection', 'transfer-encoding', 'cookie', 'authorization', 'x-api-key', 'api-key'];
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_PROVIDERS = 50, MAX_MODELS = 2000;

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function has(obj, key) { return !!obj && Object.prototype.hasOwnProperty.call(obj, key); }
function validTimeout(value) { return Number.isInteger(value) && value >= 1000 && value <= 3600000; }
function validKey(key) { return typeof key === 'string' && key.length >= 1 && key.length <= 1000 && !/[\s\u0000-\u001f\u007f]/.test(key); }

function validBaseUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) return 'Base URL 不能为空且不超过 500 个字符';
  let url;
  try { url = new URL(value.trim()); } catch (e) { return 'Base URL 不是有效的网址'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Base URL 只支持 http 或 https';
  if (url.username || url.password) return 'Base URL 不能包含用户名或密码';
  if (url.search || url.hash) return 'Base URL 不能包含查询参数或 #';
  return '';
}
function normalizeParams(raw) {
  const p = raw || {};
  const temperature = p.temperature == null || p.temperature === '' ? null : Number(p.temperature);
  if (temperature !== null && !(temperature >= 0 && temperature <= 2)) return { error: 'temperature 需在 0–2 之间' };
  const maxTokens = p.maxTokens == null || p.maxTokens === '' ? null : Number(p.maxTokens);
  if (maxTokens !== null && !(Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 1000000)) return { error: '最大输出 token 需为 1–1000000 的整数' };
  const structured = p.structured == null ? 'auto' : p.structured;
  if (STRUCTURED.indexOf(structured) < 0) return { error: '结构化输出方式无效' };
  const stream = p.stream == null ? true : p.stream;
  if (typeof stream !== 'boolean') return { error: '流式输出开关无效' };
  const headers = Array.isArray(p.headers) ? p.headers : [];
  if (headers.length > 20) return { error: '额外请求头最多 20 条' };
  const out = [];
  for (const h of headers) {
    const name = h && typeof h.name === 'string' ? h.name.trim() : '';
    const value = h && typeof h.value === 'string' ? h.value.trim() : '';
    if (!/^[A-Za-z0-9-]{1,64}$/.test(name)) return { error: '请求头名称无效：' + name };
    if (FORBIDDEN_HEADERS.indexOf(name.toLowerCase()) >= 0) return { error: '不能自定义请求头 ' + name + '（密钥请填在 API Key 中）' };
    if (value.length > 1000 || CONTROL.test(value)) return { error: '请求头 ' + name + ' 的值过长或包含换行' };
    out.push({ name: name, value: value });
  }
  return { params: { temperature: temperature, maxTokens: maxTokens, structured: structured, stream: stream, headers: out } };
}
function normalizeProvider(input) {
  if (!input || typeof input !== 'object') return { error: '服务商数据无效' };
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 40) return { error: '名称需为 1–40 个字' };
  if (input.protocol !== 'openai' && input.protocol !== 'anthropic') return { error: '协议需为 OpenAI 兼容或 Anthropic' };
  const urlError = validBaseUrl(input.baseUrl);
  if (urlError) return { error: urlError };
  const models = Array.isArray(input.models) ? input.models : [];
  if (models.length > MAX_MODELS) return { error: '模型最多 ' + MAX_MODELS + ' 个' };
  const seen = new Set(), outModels = [];
  for (const m of models) {
    const id = m && typeof m.id === 'string' ? m.id.trim() : '';
    if (!id || id.length > 200 || CONTROL.test(id)) return { error: '模型名需为 1–200 个字且不含控制字符' };
    if (seen.has(id)) return { error: '模型重复：' + id };
    seen.add(id);
    outModels.push({ id: id, enabled: !!m.enabled, manual: !!m.manual });
  }
  const params = normalizeParams(input.params);
  if (params.error) return params;
  return { provider: { name: name, protocol: input.protocol, baseUrl: input.baseUrl.trim().replace(/\/+$/, ''), models: outModels, params: params.params } };
}

module.exports = function createSettingsStore(options) {
  const cliIds = options.cliIds || ['claude', 'codex'];
  const log = options.log || function () {};
  const safe = options.safeStorage || null;
  const sessionKeys = new Map();
  const DEFAULTS = { version: 2, defaultTarget: { type: 'cli', id: cliIds[0] }, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false, providers: [] };
  let memory = null;

  function encryption() { try { return !!(safe && safe.isEncryptionAvailable()); } catch (e) { return false; } }
  // 与自定义组件相同的目录兜底顺序。
  function paths() {
    const result = [];
    ['userData', 'documents', 'temp'].forEach(function (name) {
      try { result.push(path.join(options.app.getPath(name), name === 'userData' ? 'ai-settings.json' : 'proto-editor-ai-settings.json')); } catch (e) { /* 该目录不可用时跳过。 */ }
    });
    result.push(path.join(options.dir || __dirname, 'ai-settings.json'));
    return result;
  }
  // 返回 undefined 表示格式无效；null 表示「未设置」。
  function normalizeTarget(target) {
    if (target === null) return null;
    if (target && target.type === 'cli' && typeof target.id === 'string') return { type: 'cli', id: target.id };
    if (target && target.type === 'provider' && typeof target.providerId === 'string' && typeof target.model === 'string') {
      return { type: 'provider', providerId: target.providerId, model: target.model };
    }
    return undefined;
  }
  function validTarget(target, providers) {
    if (target === null) return true;
    if (!target) return false;
    if (target.type === 'cli') return cliIds.indexOf(target.id) >= 0;
    const provider = providers.filter(function (p) { return p.id === target.providerId; })[0];
    return !!provider && provider.models.some(function (m) { return m.id === target.model; });
  }
  function validGeneral(value) {
    return validTimeout(value.timeoutMs) && validTimeout(value.wholePageTimeoutMs) && typeof value.privacyAcknowledged === 'boolean';
  }
  // v1 只有 defaultAgent；其余字段沿用。
  function migrate(raw) {
    if (raw.version === 2) return raw;
    return { version: 2, defaultTarget: cliIds.indexOf(raw.defaultAgent) >= 0 ? { type: 'cli', id: raw.defaultAgent } : clone(DEFAULTS.defaultTarget),
      timeoutMs: has(raw, 'timeoutMs') ? raw.timeoutMs : DEFAULTS.timeoutMs,
      wholePageTimeoutMs: has(raw, 'wholePageTimeoutMs') ? raw.wholePageTimeoutMs : DEFAULTS.wholePageTimeoutMs,
      privacyAcknowledged: has(raw, 'privacyAcknowledged') ? raw.privacyAcknowledged : false, providers: [] };
  }
  function sanitize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const value = migrate(raw);
    if (!validGeneral(value)) return null;
    const providers = [];
    (Array.isArray(value.providers) ? value.providers : []).slice(0, MAX_PROVIDERS).forEach(function (p) {
      const result = normalizeProvider(p);
      const idOk = p && typeof p.id === 'string' && /^p-[0-9a-f]{8}$/.test(p.id) && !providers.some(function (x) { return x.id === p.id; });
      if (result.error || !idOk) { log('忽略无效的 AI 服务商设置：' + (result.error || 'id 无效')); return; }
      const provider = Object.assign({ id: p.id }, result.provider);
      if (p.apiKey && typeof p.apiKey.encrypted === 'string') provider.apiKey = { encrypted: p.apiKey.encrypted };
      providers.push(provider);
    });
    const target = normalizeTarget(value.defaultTarget);
    return { version: 2, defaultTarget: target !== undefined && validTarget(target, providers) ? target : null,
      timeoutMs: value.timeoutMs, wholePageTimeoutMs: value.wholePageTimeoutMs, privacyAcknowledged: value.privacyAcknowledged, providers: providers };
  }
  function load() {
    if (memory) return clone(memory);
    const list = paths();
    for (let i = 0; i < list.length; i++) {
      let raw;
      try { raw = JSON.parse(fs.readFileSync(list[i], 'utf8')); } catch (e) { continue; }
      const value = sanitize(raw);
      if (value) { memory = value; return clone(value); }
    }
    return clone(DEFAULTS);
  }
  // 返回空字符串表示写盘成功，否则返回提示文案（设置仍在本次运行内生效）。
  function write(next) {
    const list = paths();
    let error = '';
    for (let i = 0; i < list.length; i++) {
      try {
        fs.mkdirSync(path.dirname(list[i]), { recursive: true });
        fs.writeFileSync(list[i], JSON.stringify(next, null, 2), 'utf8');
        memory = clone(next);
        return '';
      } catch (e) { error = String(e.message || e); }
    }
    memory = clone(next);
    return 'AI 设置无法写入磁盘，仅本次运行有效：' + error;
  }
  function keyOf(provider) {
    if (sessionKeys.has(provider.id)) return { value: sessionKeys.get(provider.id), error: '' };
    if (!provider.apiKey) return { value: '', error: '' };
    if (!encryption()) return { value: '', error: '系统不支持解密已保存的 Key，请重新填写' };
    try { return { value: safe.decryptString(Buffer.from(provider.apiKey.encrypted, 'base64')), error: '' }; }
    catch (e) { return { value: '', error: '已保存的 Key 无法解密，请重新填写' }; }
  }
  function viewProvider(provider) {
    const key = keyOf(provider);
    return { id: provider.id, name: provider.name, protocol: provider.protocol, baseUrl: provider.baseUrl,
      models: clone(provider.models), params: clone(provider.params), hasKey: !!key.value,
      keyHint: key.value ? (key.value.length >= 8 ? '…' + key.value.slice(-4) : '已保存') : '', keyError: key.error };
  }
  function view() {
    const value = load();
    return { version: 2, defaultTarget: value.defaultTarget, timeoutMs: value.timeoutMs, wholePageTimeoutMs: value.wholePageTimeoutMs,
      privacyAcknowledged: value.privacyAcknowledged, keyStorage: encryption() ? 'encrypted' : 'session', providers: value.providers.map(viewProvider) };
  }
  function done(extra, warnings) {
    const out = Object.assign({ ok: true }, extra);
    const warning = warnings.filter(Boolean).join('；');
    if (warning) out.warning = warning;
    return out;
  }
  function saveGeneral(partial) {
    const next = load();
    ['timeoutMs', 'wholePageTimeoutMs', 'privacyAcknowledged'].forEach(function (key) { if (has(partial, key)) next[key] = partial[key]; });
    if (!validGeneral(next)) return { ok: false, error: 'AI 设置无效：超时需在 1–3600 秒之间' };
    if (has(partial, 'defaultTarget')) {
      const target = normalizeTarget(partial.defaultTarget);
      if (target === undefined || !validTarget(target, next.providers)) return { ok: false, error: '默认模型无效，请重新选择' };
      next.defaultTarget = target;
    }
    const warning = write(next);
    return done({ settings: view() }, [warning]);
  }
  function newId(providers) {
    for (;;) {
      const id = 'p-' + crypto.randomBytes(4).toString('hex');
      if (!providers.some(function (p) { return p.id === id; })) return id;
    }
  }
  function saveProvider(input, apiKey) {
    const current = load();
    const normalized = normalizeProvider(input);
    if (normalized.error) return { ok: false, error: normalized.error };
    const index = input.id ? current.providers.findIndex(function (p) { return p.id === input.id; }) : -1;
    if (input.id && index < 0) return { ok: false, error: '服务商不存在，可能已被删除' };
    if (index < 0 && current.providers.length >= MAX_PROVIDERS) return { ok: false, error: '服务商最多 ' + MAX_PROVIDERS + ' 个' };
    const previous = index >= 0 ? current.providers[index] : null;
    const provider = Object.assign({ id: previous ? previous.id : newId(current.providers) }, normalized.provider);
    const warnings = [];
    if (apiKey === undefined) {
      if (previous && previous.apiKey) provider.apiKey = previous.apiKey;
    } else if (apiKey === null) {
      sessionKeys.delete(provider.id);
    } else {
      const key = typeof apiKey === 'string' ? apiKey.trim() : '';
      if (!validKey(key)) return { ok: false, error: 'API Key 需为 1–1000 个字符且不含空白' };
      if (encryption()) { provider.apiKey = { encrypted: safe.encryptString(key).toString('base64') }; sessionKeys.delete(provider.id); }
      else { sessionKeys.set(provider.id, key); warnings.push('系统不支持加密存储，API Key 只在本次运行有效'); }
    }
    const providers = current.providers.slice();
    if (index >= 0) providers[index] = provider; else providers.push(provider);
    const next = Object.assign({}, current, { providers: providers });
    if (!validTarget(next.defaultTarget, providers)) next.defaultTarget = null;
    warnings.push(write(next));
    return done({ provider: viewProvider(provider) }, warnings);
  }
  function deleteProvider(id) {
    const current = load();
    const providers = current.providers.filter(function (p) { return p.id !== id; });
    if (providers.length === current.providers.length) return { ok: false, error: '服务商不存在，可能已被删除' };
    sessionKeys.delete(id);
    const next = Object.assign({}, current, { providers: providers });
    if (next.defaultTarget && next.defaultTarget.type === 'provider' && next.defaultTarget.providerId === id) next.defaultTarget = null;
    const warning = write(next);
    return done({ settings: view() }, [warning]);
  }
  function find(id) { return load().providers.filter(function (p) { return p.id === id; })[0] || null; }
  function getProvider(id) {
    const found = find(id);
    if (!found) return null;
    delete found.apiKey;
    return found;
  }
  function getKey(id) { const found = find(id); return found ? keyOf(found).value : ''; }
  return { load: load, view: view, saveGeneral: saveGeneral, saveProvider: saveProvider, deleteProvider: deleteProvider, getProvider: getProvider, getKey: getKey };
};
module.exports.validBaseUrl = validBaseUrl;
module.exports.normalizeParams = normalizeParams;
```

- [ ] **Step 4: 运行确认通过**

Run: `node tests/verify-ai-settings.js && npm test`
Expected: `AI 设置存储检查通过`，全部通过。

- [ ] **Step 5: 提交**

```bash
git add ai-settings.js tests/verify-ai-settings.js
git commit -m "feat: 添加 AI 设置存储，支持服务商与加密保存 API Key" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: `ai-service.js` 接入服务商，主进程注入与预加载接口

**Files:**
- Modify: `ai-service.js`（整体替换为下方内容）
- Modify: `main.js`（第 1 行 `require('electron')`、第 38–43 行 `aiService` 创建）
- Modify: `preload.js`（`ai: { … }` 块，第 58–66 行）
- Modify: `package.json`（`build.files`）
- Modify: `tests/verify-ai-service.js`（`agent` → `target`；第 81–85 行设置断言）
- Test: `tests/verify-ai-service-providers.js`（新）

**Interfaces:**
- Consumes: Task 4 `createRunner(deps)`；Task 5 `createSettingsStore(options)` 及其静态 `validBaseUrl`、`normalizeParams`。
- Produces（IPC，渲染层经 `window.pe.ai` 调用）：
  - `ai-run { target: { type: 'cli', id } | { type: 'provider', providerId, model }, mode, prompt }` → `{ ok, requestId } | { ok: false, code, error }`
  - `ai-get-settings` → Task 5 的 `view()`
  - `ai-save-settings { defaultTarget?, timeoutMs?, wholePageTimeoutMs? }`
  - `ai-save-provider { provider, apiKey? }`、`ai-delete-provider { id }`
  - `ai-fetch-models { providerId?, draft: { name?, protocol, baseUrl, headers }, apiKey? }`、`ai-test-provider`（同上加 `model`）
  - `pe.ai.saveProvider(provider, apiKey)`、`pe.ai.deleteProvider(id)`、`pe.ai.fetchModels(request)`、`pe.ai.testProvider(request)`
- 模块选项新增：`options.fetch`（未提供时服务商功能返回「当前环境不支持直连模型服务商」）、`options.safeStorage`。

- [ ] **Step 1: 写失败测试** `tests/verify-ai-service-providers.js`

```js
'use strict';
/* AI 主进程服务：直连服务商的运行、取消、超时、日志不含 Key，服务商管理与拉取模型 / 测试连接的 IPC。 */
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-service-providers-'));
const safeStorage = { isEncryptionAvailable: () => true, encryptString: t => Buffer.from('enc:' + t), decryptString: b => b.toString().slice(4) };
const enc = new TextEncoder();
let fetchImpl = null;
const fetchCalls = [];
function make() {
  const handlers = {}, events = [], logs = [];
  require('../ai-service')({ handle(name, fn) { handlers[name] = fn; }, on() {} }, {
    app: { getPath: () => dir }, log: m => logs.push(m), safeStorage,
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (channel, event) => events.push(event) } }),
    isTrustedSender: e => e === 'trusted',
    fetch: (url, init) => { fetchCalls.push({ url, init }); return fetchImpl(url, init); },
    dialog: { showMessageBox: async () => ({ response: 1 }) } });
  return { handlers, events, logs };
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
function sse(chunks) { return new Response(new ReadableStream({ start(c) { chunks.forEach(t => c.enqueue(enc.encode(t))); c.close(); } }), { status: 200 }); }
function hang() {
  let signal = null;
  return { get signal() { return signal; }, fetch: (url, init) => new Promise((resolve, reject) => { signal = init.signal; init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }) };
}
(async function () {
  const s = make();
  const saved = await s.handlers['ai-save-provider']('trusted', { provider: { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.example.com/v1',
    models: [{ id: 'm1', enabled: true }], params: {} }, apiKey: 'sk-secret-0001' });
  assert.strictEqual(saved.ok, true, saved.error);
  const id = saved.provider.id;
  assert.ok(!JSON.stringify(await s.handlers['ai-get-settings']('trusted')).includes('sk-secret-0001'), '设置视图不含 Key');
  assert.strictEqual((await s.handlers['ai-save-provider']('stranger', {})).ok, false);
  const target = { type: 'provider', providerId: id, model: 'm1' };

  // 运行：结果经 ai-event 送达，请求带 Key。
  fetchImpl = async () => sse(['data: ' + JSON.stringify({ choices: [{ delta: { content: '{"message":"ok","patches":[]}' } }] }) + '\n\n', 'data: [DONE]\n\n']);
  let run = await s.handlers['ai-run']('trusted', { target, mode: 'edit', prompt: '改成圆角' });
  assert.strictEqual(run.ok, true, run.error);
  let done = await waitTerminal(s.events, run.requestId);
  assert.deepStrictEqual(done, { requestId: run.requestId, type: 'result', data: '{"message":"ok","patches":[]}' });
  assert.strictEqual(fetchCalls.at(-1).init.headers.Authorization, 'Bearer sk-secret-0001');
  assert.ok(s.events.some(e => e.requestId === run.requestId && e.type === 'progress'));
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target: { type: 'provider', providerId: id, model: 'nope' }, mode: 'edit', prompt: 'x' })).code, 'agent');

  // 取消：中止请求，只发一次 cancelled。
  let pending = hang(); fetchImpl = pending.fetch;
  run = await s.handlers['ai-run']('trusted', { target, mode: 'edit', prompt: 'x' });
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target, mode: 'edit', prompt: 'x' })).code, 'busy');
  assert.deepStrictEqual(await s.handlers['ai-cancel']('trusted', { requestId: run.requestId }), { ok: true });
  assert.strictEqual(pending.signal.aborted, true);
  await new Promise(r => setTimeout(r, 30));
  assert.deepStrictEqual(s.events.filter(e => e.requestId === run.requestId && e.type !== 'progress').map(e => e.code), ['cancelled']);

  // 超时：中止请求并报 timeout。
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { timeoutMs: 1000 })).ok, true);
  pending = hang(); fetchImpl = pending.fetch;
  run = await s.handlers['ai-run']('trusted', { target, mode: 'edit', prompt: 'x' });
  done = await waitTerminal(s.events, run.requestId, 5000);
  assert.strictEqual(done.code, 'timeout');
  assert.strictEqual(done.message, 'DeepSeek · m1 超时（1 秒）');
  assert.strictEqual(pending.signal.aborted, true);
  await s.handlers['ai-save-settings']('trusted', { timeoutMs: 240000 });

  // 401：auth 错误，日志不含 Key。
  fetchImpl = async () => new Response(JSON.stringify({ error: { message: 'invalid key' } }), { status: 401 });
  run = await s.handlers['ai-run']('trusted', { target, mode: 'edit', prompt: 'x' });
  done = await waitTerminal(s.events, run.requestId);
  assert.strictEqual(done.code, 'auth');
  assert.ok(s.logs.some(m => /DeepSeek \/ m1/.test(m)));
  assert.ok(!s.logs.some(m => m.includes('sk-secret-0001')), '日志不含 Key');

  // 拉取模型：参数里的新 Key 优先，否则用已保存的 Key。
  fetchImpl = async () => new Response(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }] }), { status: 200 });
  const draft = { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.example.com/v1', headers: [] };
  assert.deepStrictEqual(await s.handlers['ai-fetch-models']('trusted', { providerId: id, draft }), { ok: true, models: ['a', 'b'] });
  assert.strictEqual(fetchCalls.at(-1).init.headers.Authorization, 'Bearer sk-secret-0001');
  await s.handlers['ai-fetch-models']('trusted', { providerId: id, draft, apiKey: 'sk-new-0002' });
  assert.strictEqual(fetchCalls.at(-1).init.headers.Authorization, 'Bearer sk-new-0002');
  assert.strictEqual((await s.handlers['ai-fetch-models']('trusted', { draft: Object.assign({}, draft, { baseUrl: 'file:///etc' }) })).code, 'invalid');
  assert.strictEqual((await s.handlers['ai-fetch-models']('stranger', { draft })).code, 'denied');

  // 测试连接。
  fetchImpl = async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }), { status: 200 });
  const tested = await s.handlers['ai-test-provider']('trusted', { providerId: id, draft, model: 'm1' });
  assert.strictEqual(tested.ok, true);
  assert.strictEqual(tested.reply, 'OK');
  assert.strictEqual((await s.handlers['ai-test-provider']('trusted', { providerId: id, draft, model: '' })).error, '请先拉取或手动添加一个模型');

  // 删除服务商后无法再运行。
  assert.strictEqual((await s.handlers['ai-delete-provider']('trusted', { id })).ok, true);
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target, mode: 'edit', prompt: 'x' })).code, 'agent');
  console.log('AI 服务商主进程服务检查通过');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-ai-service-providers.js`
Expected: FAIL，`s.handlers['ai-save-provider'] is not a function`。

- [ ] **Step 3: 整体替换** `ai-service.js`

```js
'use strict';
/* AI 助手主进程服务：探测本机 agent、无头启动 CLI 或直连模型服务商、超时与取消、设置与服务商管理。
 * agent 进程与服务商请求只在这里发起；API Key 只在主进程解密，不回传渲染层。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const protocol = require('./src/ai-protocol');
const { resolveCommand } = require('./ai-adapters/resolve');
const createSettingsStore = require('./ai-settings');
const createRunner = require('./ai-providers/http-runner');
const DEFAULT_ADAPTERS = { claude: require('./ai-adapters/claude'), codex: require('./ai-adapters/codex') };
const UNSUPPORTED = '当前环境不支持直连模型服务商';

module.exports = function (ipcMain, options) {
  const adapters = options.adapters || DEFAULT_ADAPTERS;
  const spawn = options.spawn || childProcess.spawn;
  const spawnSync = options.spawnSync || childProcess.spawnSync;
  const execFile = options.execFile || childProcess.execFile;
  const baseEnv = options.env || process.env;
  const log = options.log || function () {};
  const store = createSettingsStore({ app: options.app, dir: __dirname, cliIds: Object.keys(adapters), safeStorage: options.safeStorage, log: log });
  const runner = options.fetch ? createRunner({ fetch: options.fetch }) : null;
  let active = null;

  function has(obj, key) { return !!obj && Object.prototype.hasOwnProperty.call(obj, key); }
  function trusted(event) { return !options.isTrustedSender || options.isTrustedSender(event); }
  function childEnv() {
    const env = {};
    Object.keys(baseEnv).forEach(function (key) { if (key.toUpperCase() !== 'ELECTRON_RUN_AS_NODE') env[key] = baseEnv[key]; });
    return env;
  }
  function isFile(file) { try { return fs.statSync(file).isFile(); } catch (e) { return false; } }
  function resolveAgent(id) {
    // 测试覆盖只在显式开启（未打包的开发环境）时读取；生产包忽略，避免环境变量替换 agent 可执行文件。
    if (options.allowAgentOverride && baseEnv.PE_AI_AGENT_OVERRIDE) {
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

  // ---------- 请求生命周期：同一时间一个请求；结果、错误、超时、取消都只发一次事件 ----------
  function track(id, label, timeoutMs) {
    const entry = { id: id, finished: false, timer: null, cancel: function () {}, onFinish: function () {}, pid: function () { return 0; } };
    entry.finish = function (result) {
      if (active !== entry || entry.finished) return;
      entry.finished = true; clearTimeout(entry.timer); active = null;
      entry.onFinish(result);
      emit(Object.assign({ requestId: id }, result));
    };
    entry.deliver = function (result) {
      if (result.type !== 'progress') { entry.finish(result); return; }
      if (active === entry && !entry.finished) emit({ requestId: id, type: 'progress', text: result.text });
    };
    active = entry;
    entry.timer = setTimeout(function () {
      entry.finish({ type: 'error', code: 'timeout', message: label + ' 超时（' + Math.round(timeoutMs / 1000) + ' 秒）' });
    }, timeoutMs);
    return entry;
  }

  function startCli(id, agentId, schema, prompt) {
    const adapter = adapters[agentId];
    const target = resolveAgent(agentId);
    if (!target) return { ok: false, code: 'missing', error: adapter.label + ' 未安装或不在 PATH 中' };
    const root = path.join(options.app.getPath('userData'), 'ai-work');
    const workDir = path.join(root, id), schemaFile = path.join(root, id + '.schema.json');
    try {
      fs.mkdirSync(workDir, { recursive: true });
      if (adapter.needsSchemaFile) fs.writeFileSync(schemaFile, JSON.stringify(schema), 'utf8');
    } catch (e) { return { ok: false, code: 'spawn', error: '无法创建 AI 工作目录：' + e.message }; }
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
    const entry = track(id, adapter.label, store.load().timeoutMs);
    entry.pid = function () { return child.pid; };
    entry.cancel = function () { killTree(child); };
    entry.onFinish = function (result) {
      if (result.type === 'error') {
        if (result.code !== 'cancelled') log('AI 请求失败（' + adapter.id + '）：' + result.message + (stderr ? ' | stderr: ' + stderr : ''));
        killTree(child);
      } else {
        // 已得到结果但进程迟迟不退出时，给 3 秒收尾后结束。
        setTimeout(function () { killTree(child); }, 3000).unref();
      }
    };
    // Windows 不能删除仍被进程用作工作目录的文件夹，清理放到进程关闭之后。
    function cleanup() { removeQuietly(workDir); removeQuietly(schemaFile); }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function (chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
        if (line) parser.line(line).forEach(entry.deliver);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', function (chunk) { stderr = (stderr + chunk).slice(-2048); });
    child.on('error', function (e) { entry.finish({ type: 'error', code: 'spawn', message: '无法启动 ' + adapter.label + '：' + e.message }); cleanup(); });
    child.on('close', function (code) {
      if (buffer.trim()) parser.line(buffer.trim()).forEach(entry.deliver);
      buffer = '';
      parser.end(code, stderr).forEach(entry.deliver);
      cleanup();
    });
    child.stdin.on('error', function () { /* 进程提前退出时写入 stdin 会报错，由 close 事件统一处理。 */ });
    child.stdin.end(prompt, 'utf8');
    return { ok: true, requestId: id };
  }

  function startProvider(id, provider, model, schema, prompt) {
    if (!runner) return { ok: false, code: 'spawn', error: UNSUPPORTED };
    const entry = track(id, provider.name + ' · ' + model, store.load().timeoutMs);
    const handle = runner.chat({ provider: provider, key: store.getKey(provider.id), model: model, prompt: prompt, schema: schema,
      onEvent: function (event) { entry.deliver(event); } });
    entry.cancel = handle.cancel;
    entry.onFinish = function (result) {
      if (result.type !== 'error') return;
      handle.cancel();
      if (result.code !== 'cancelled') log('AI 请求失败（' + provider.name + ' / ' + model + '）：' + result.code + ' ' + result.message);
    };
    return { ok: true, requestId: id };
  }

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
    const target = payload && payload.target;
    let provider = null;
    if (target && target.type === 'provider' && typeof target.providerId === 'string' && typeof target.model === 'string') {
      provider = store.getProvider(target.providerId);
      if (!provider || !provider.models.some(function (m) { return m.id === target.model; })) {
        return { ok: false, code: 'agent', error: '模型不存在，请在 AI 设置中检查服务商' + (provider ? '「' + provider.name + '」' : '') };
      }
    } else if (!(target && target.type === 'cli' && has(adapters, target.id))) {
      return { ok: false, code: 'agent', error: '未知的 agent 或模型' };
    }
    let schema;
    try { schema = protocol.schemaFor(payload.mode); } catch (e) { return { ok: false, code: 'mode', error: e.message }; }
    if (typeof payload.prompt !== 'string' || !payload.prompt || payload.prompt.length > 400000) return { ok: false, code: 'prompt', error: '提示词为空或过长' };
    const id = crypto.randomBytes(8).toString('hex');
    return provider ? startProvider(id, provider, target.model, schema, payload.prompt) : startCli(id, target.id, schema, payload.prompt);
  });

  ipcMain.handle('ai-cancel', async function (event, payload) {
    if (!trusted(event) || !active || !payload || payload.requestId !== active.id) return { ok: false };
    const current = active;
    current.cancel();
    current.finish({ type: 'error', code: 'cancelled', message: '已取消' });
    return { ok: true };
  });

  ipcMain.handle('ai-get-settings', async function (event) { return trusted(event) ? store.view() : null; });
  ipcMain.handle('ai-save-settings', async function (event, partial) {
    if (!trusted(event)) return { ok: false, error: '拒绝访问' };
    const allowed = {};
    // 隐私同意只能经 ai-confirm-privacy 的确认对话框写入，渲染层不能直接设置。
    ['defaultTarget', 'timeoutMs', 'wholePageTimeoutMs'].forEach(function (key) { if (has(partial, key)) allowed[key] = partial[key]; });
    return store.saveGeneral(allowed);
  });
  ipcMain.handle('ai-save-provider', async function (event, payload) {
    if (!trusted(event)) return { ok: false, error: '拒绝访问' };
    return store.saveProvider(payload && payload.provider, has(payload, 'apiKey') ? payload.apiKey : undefined);
  });
  ipcMain.handle('ai-delete-provider', async function (event, payload) {
    if (!trusted(event)) return { ok: false, error: '拒绝访问' };
    return store.deleteProvider(payload && payload.id);
  });
  // 对话框里尚未保存的草稿也能拉取模型和测试；Key 取参数里的新值，否则取已保存的值。
  function draftOf(payload) {
    const draft = payload && payload.draft;
    if (!draft || (draft.protocol !== 'openai' && draft.protocol !== 'anthropic')) return { error: '协议无效' };
    const urlError = createSettingsStore.validBaseUrl(draft.baseUrl);
    if (urlError) return { error: urlError };
    const params = createSettingsStore.normalizeParams({ headers: draft.headers });
    if (params.error) return { error: params.error };
    let key = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    if (!key && typeof payload.providerId === 'string') key = store.getKey(payload.providerId);
    const name = typeof draft.name === 'string' && draft.name.trim() ? draft.name.trim().slice(0, 40) : '服务商';
    return { input: { name: name, protocol: draft.protocol, baseUrl: draft.baseUrl.trim(), headers: params.params.headers, key: key } };
  }
  ipcMain.handle('ai-fetch-models', async function (event, payload) {
    if (!trusted(event)) return { ok: false, code: 'denied', error: '拒绝访问' };
    if (!runner) return { ok: false, code: 'spawn', error: UNSUPPORTED };
    const draft = draftOf(payload);
    if (draft.error) return { ok: false, code: 'invalid', error: draft.error };
    return runner.listModels(draft.input);
  });
  ipcMain.handle('ai-test-provider', async function (event, payload) {
    if (!trusted(event)) return { ok: false, code: 'denied', error: '拒绝访问' };
    if (!runner) return { ok: false, code: 'spawn', error: UNSUPPORTED };
    const draft = draftOf(payload);
    if (draft.error) return { ok: false, code: 'invalid', error: draft.error };
    const model = typeof payload.model === 'string' ? payload.model.trim() : '';
    if (!model) return { ok: false, code: 'invalid', error: '请先拉取或手动添加一个模型' };
    return runner.testProvider(Object.assign({ model: model }, draft.input));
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
      message: 'AI 助手会把所选元件的 HTML 和页面概要发送给所选 agent 或模型服务商处理',
      detail: 'Claude Code：内置工具和 MCP 全部禁用。\nCodex：只启用只读沙箱，限制写入，但仍可能读取本机文件，并可能加载你的全局配置。\n' +
        '本机 agent 使用你在本机已登录的账号；直连模型服务商时，内容会发送到你填写的 Base URL，并使用你提供的 API Key。确认后不再提示。' });
    if (result.response !== 0) return false;
    store.saveGeneral({ privacyAcknowledged: true });
    return true;
  });

  return {
    cancelAll: function () { if (active) { const current = active; active = null; clearTimeout(current.timer); current.cancel(); } },
    activePid: function () { return active ? active.pid() : 0; }
  };
};
```

- [ ] **Step 4: 更新既有测试** `tests/verify-ai-service.js`

把所有 `ai-run` 参数里的 `agent` 改为 `target`：

```bash
sed -i "s/{ agent: '\([a-z]*\)',/{ target: { type: 'cli', id: '\1' },/g" tests/verify-ai-service.js
```

再把第 81–85 行（以 `const settings = await s.handlers['ai-get-settings']` 开头的 5 行）替换为：

```js
  const settings = await s.handlers['ai-get-settings']('trusted');
  assert.deepStrictEqual(settings, { version: 2, defaultTarget: { type: 'cli', id: 'claude' }, timeoutMs: 240000, wholePageTimeoutMs: 600000,
    privacyAcknowledged: false, keyStorage: 'session', providers: [] });
  assert.deepStrictEqual((await s.handlers['ai-save-settings']('trusted', { defaultTarget: { type: 'cli', id: 'codex' } })).settings.defaultTarget, { type: 'cli', id: 'codex' });
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { defaultTarget: { type: 'cli', id: 'evil' } })).ok, false);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8')).defaultTarget, { type: 'cli', id: 'codex' });
```

Run: `grep -n "agent:" tests/verify-ai-service.js`
Expected: 无输出。

- [ ] **Step 5: 主进程注入** `main.js`

第 1 行改为：

```js
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, net, safeStorage } = require('electron');
```

第 38–43 行的 `aiService` 创建改为：

```js
const aiService = require('./ai-service')(ipcMain, {
  app: app, log: logLine, dialog: dialog, getWindow: function () { return mainWindow; },
  isTrustedSender: isEditorMainFrame,
  // 直连模型服务商走 Chromium 网络栈，自动使用系统代理；API Key 用系统钥匙串加密保存。
  fetch: function (url, init) { return net.fetch(url, init); },
  safeStorage: safeStorage,
  // 测试覆盖 PE_AI_AGENT_OVERRIDE 只在未打包的开发环境生效。
  allowAgentOverride: !app.isPackaged
});
```

- [ ] **Step 6: 预加载接口** `preload.js`，在 `ai: { … }` 块里 `confirmPrivacy` 一行之后加入：

```js
    // apiKey：字符串替换、null 清除、不传保持不变（不传时不放进参数，避免序列化差异）。
    saveProvider: (provider, apiKey) => ipcRenderer.invoke('ai-save-provider', apiKey === undefined ? { provider } : { provider, apiKey }),
    deleteProvider: (id) => ipcRenderer.invoke('ai-delete-provider', { id }),
    fetchModels: (request) => ipcRenderer.invoke('ai-fetch-models', request),
    testProvider: (request) => ipcRenderer.invoke('ai-test-provider', request),
```

- [ ] **Step 7: 打包文件** `package.json`，`build.files` 中把 `"ai-service.js", "ai-adapters/**/*",` 改为：

```json
"ai-service.js", "ai-settings.js", "ai-adapters/**/*", "ai-providers/**/*",
```

- [ ] **Step 8: 运行确认通过**

Run: `node tests/verify-ai-service-providers.js && node tests/verify-ai-service.js && npm test`
Expected: `AI 服务商主进程服务检查通过`，原服务测试通过，`npm test` 全部通过。

- [ ] **Step 9: 提交**

```bash
git add ai-service.js main.js preload.js package.json tests/verify-ai-service.js tests/verify-ai-service-providers.js
git commit -m "feat: AI 服务接入模型服务商并暴露服务商管理接口" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: 模型下拉共享模块与 AI 页签改造

**Files:**
- Create: `src/ai-targets.js`
- Modify: `src/ai-panel.js`
- Modify: `src/index.html`（在 `<script src="ai-panel.js"></script>` 之前加一行）
- Modify: `src/editor.js`（AI 助手创建块与 `ai-settings` 动作）
- Modify: `tests/verify-ai-panel.js`
- Test: `tests/verify-ai-targets.js`（新）、`tests/verify-ai-panel-providers.js`（新）

**Interfaces:**
- Consumes: Task 6 的 `pe.ai.run({ target })`、`pe.ai.getSettings()` 视图。
- Produces（`window.PEAiTargets` / `require('./src/ai-targets')`）：
  - `keyOf(target) → string`（`cli:<id>` 或 `provider:<providerId>:<model>`）；`parse(key) → target | null`
  - `list(agents, providers) → [{ label, items: [{ key, target, label, name, available, reason, kind: 'cli'|'provider', agentId?, providerName? }] }]`
  - `flatten(groups) → item[]`；`fill(doc, select, groups, emptyText)`；`preferred(groups, target) → item | null`
- Produces（`PEAiPanel.create` 选项与返回值）：选项新增 `targets`、`host.openSettings()`；返回值新增 `newSession() → Promise<boolean>`、`refresh() → Promise`；`openSettings()` 改为调用 `host.openSettings()`。

- [ ] **Step 1: 写失败测试** `tests/verify-ai-targets.js`

```js
'use strict';
/* 模型下拉：目标键往返、分组、置灰与默认选中。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const targets = require('../src/ai-targets');
const doc = new JSDOM('<select id="s"></select>').window.document;
const select = doc.getElementById('s');
const t = { type: 'provider', providerId: 'p-00000001', model: 'qwen2.5:7b' };
assert.strictEqual(targets.keyOf(t), 'provider:p-00000001:qwen2.5:7b');
assert.deepStrictEqual(targets.parse(targets.keyOf(t)), t, '模型名含冒号也能还原');
assert.deepStrictEqual(targets.parse('cli:claude'), { type: 'cli', id: 'claude' });
assert.strictEqual(targets.parse('junk'), null);
assert.strictEqual(targets.parse(''), null);
const agents = [{ id: 'claude', label: 'Claude Code', available: false, reason: '未安装' }, { id: 'codex', label: 'Codex', available: true }];
const providers = [{ id: 'p-00000001', name: 'Ollama', models: [{ id: 'qwen2.5:7b', enabled: true }, { id: 'llama3', enabled: false }] },
  { id: 'p-00000002', name: '空', models: [{ id: 'x', enabled: false }] }];
const groups = targets.list(agents, providers);
assert.deepStrictEqual(groups.map(g => g.label), ['本机 Agent', 'Ollama'], '没有勾选模型的服务商不显示');
targets.fill(doc, select, groups, '请在设置中添加模型服务商');
assert.deepStrictEqual(Array.from(select.querySelectorAll('optgroup')).map(g => g.label), ['本机 Agent', 'Ollama']);
assert.strictEqual(select.querySelector('option[value="cli:claude"]').disabled, true);
assert.match(select.querySelector('option[value="cli:claude"]').textContent, /未安装/);
assert.strictEqual(targets.preferred(groups, t).key, targets.keyOf(t));
assert.strictEqual(targets.preferred(groups, { type: 'cli', id: 'claude' }).key, 'cli:codex', '默认项不可用时选第一个可用项');
assert.strictEqual(targets.preferred(groups, null).key, 'cli:codex');
const item = targets.flatten(groups).filter(i => i.key === targets.keyOf(t))[0];
assert.strictEqual(item.name, 'Ollama · qwen2.5:7b');
assert.strictEqual(item.kind, 'provider');
const none = targets.list([{ id: 'claude', label: 'Claude Code', available: false }], []);
targets.fill(doc, select, none, '请在设置中添加模型服务商');
assert.strictEqual(select.options[0].value, '');
assert.strictEqual(select.options[0].textContent, '请在设置中添加模型服务商');
assert.strictEqual(targets.preferred(none, null), null);
console.log('模型下拉检查通过');
```

- [ ] **Step 2: 写失败测试** `tests/verify-ai-panel-providers.js`

```js
'use strict';
/* AI 页签：服务商模型下拉、新会话、服务商错误提示、无可用模型。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const protocol = require('../src/ai-protocol');
const targets = require('../src/ai-targets');
const AiPanel = require('../src/ai-panel');
const tick = () => new Promise(r => setTimeout(r, 0));
function setup(settings, agents) {
  const dom = new JSDOM('<div id="ai"></div>'), doc = dom.window.document;
  const calls = { run: [], saved: [], status: [], confirm: [], discard: [] };
  let choice = 'cancel', count = 0;
  const api = {
    detect: async () => ({ agents: agents }),
    getSettings: async () => settings,
    saveSettings: async s => { calls.saved.push(s); return { ok: true }; },
    confirmPrivacy: async () => true,
    confirmPending: async label => { calls.confirm.push(label); return choice; },
    run: async payload => { calls.run.push(payload); return { ok: true, requestId: 'r' + (++count) }; },
    cancel: async () => ({ ok: true })
  };
  const host = {
    getDocumentKey: () => 'doc', status: t => calls.status.push(t), showTab() {}, openSettings() {}, pendingChanged() {}, commit() {},
    requestContext: async () => ({ ok: true, refs: { r1: '#btn' }, context: { selected: [] } }),
    preview: async patches => ({ ok: true, results: patches.map((p, index) => ({ index, ok: true })) }),
    discard: async id => { calls.discard.push(id); return true; }
  };
  const panel = AiPanel.create({ document: doc, mount: doc.getElementById('ai'), protocol, targets, api, host });
  return { dom, doc, panel, calls, setChoice: c => { choice = c; } };
}
const base = { version: 2, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: true, keyStorage: 'encrypted' };
const ollama = { id: 'p-00000001', name: 'Ollama', protocol: 'openai', baseUrl: 'http://localhost:11434/v1', hasKey: false, keyHint: '', keyError: '', params: {},
  models: [{ id: 'qwen2.5:7b', enabled: true, manual: false }, { id: 'llama3', enabled: false, manual: false }] };
const target = { type: 'provider', providerId: 'p-00000001', model: 'qwen2.5:7b' };
const stylePatch = { op: 'style', ref: 'r1', value: null, css: [{ property: 'color', value: 'red' }], name: null, groups: null };
(async function () {
  // 1. 分组下拉，默认选中服务商模型。
  let t = setup(Object.assign({ defaultTarget: target, providers: [ollama] }, base), [{ id: 'claude', label: 'Claude Code', available: true }]);
  await t.panel.ready;
  const select = t.doc.getElementById('ai-agent');
  assert.strictEqual(select.value, 'provider:p-00000001:qwen2.5:7b');
  assert.deepStrictEqual(Array.from(select.querySelectorAll('optgroup')).map(g => g.label), ['本机 Agent', 'Ollama']);
  assert.strictEqual(select.querySelector('option[value="provider:p-00000001:llama3"]'), null, '未勾选的模型不显示');

  // 2. 发送时传目标对象；进度用「服务商 · 模型」；服务商 auth 错误原样显示。
  t.panel.setSelection({ selector: '#btn' });
  assert.strictEqual(await t.panel.send('改成圆角'), true);
  assert.deepStrictEqual(t.calls.run[0].target, target);
  assert.match(t.doc.getElementById('ai-progress').textContent, /Ollama · qwen2\.5:7b 生成中/);
  t.panel.handleEvent({ requestId: 'r1', type: 'error', code: 'auth', message: 'API Key 无效或无权限，请在「AI 助手设置」中检查「Ollama」' });
  assert.match(t.doc.getElementById('ai-log').textContent, /检查「Ollama」/);
  assert.strictEqual(t.panel.phase(), 'idle');

  // 3. 切换下拉保存默认目标。
  select.value = 'cli:claude';
  select.dispatchEvent(new t.dom.window.Event('change'));
  assert.deepStrictEqual(t.calls.saved.at(-1), { defaultTarget: { type: 'cli', id: 'claude' } });

  // 4. 新会话：清空记录与多轮历史；运行中禁用。
  select.value = 'provider:p-00000001:qwen2.5:7b';
  await t.panel.send('第一轮');
  t.panel.handleEvent({ requestId: 'r2', type: 'result', data: { message: '第一轮完成', patches: [] } });
  await tick(); await tick();
  assert.match(t.doc.getElementById('ai-log').textContent, /第一轮完成/);
  assert.strictEqual(await t.panel.newSession(), true);
  assert.strictEqual(t.doc.getElementById('ai-log').textContent, '');
  assert.strictEqual(t.calls.status.at(-1), '已开始新会话');
  await t.panel.send('第二轮');
  assert.ok(!t.calls.run.at(-1).prompt.includes('第一轮'), '新会话不带之前的对话');
  assert.strictEqual(t.doc.getElementById('ai-new-session').disabled, true);
  assert.strictEqual(await t.panel.newSession(), false);

  // 5. 有待确认预览时先询问；取消则保留，放弃则清空。
  t.panel.handleEvent({ requestId: 'r3', type: 'result', data: { message: '改好了', patches: [stylePatch] } });
  await tick(); await tick();
  assert.strictEqual(t.panel.phase(), 'pending');
  t.setChoice('cancel');
  assert.strictEqual(await t.panel.newSession(), false);
  assert.deepStrictEqual(t.calls.confirm, ['新会话']);
  assert.strictEqual(t.panel.phase(), 'pending');
  t.setChoice('discard');
  assert.strictEqual(await t.panel.newSession(), true);
  assert.strictEqual(t.panel.phase(), 'idle');
  assert.strictEqual(t.calls.discard.length, 1);

  // 6. 没有任何可用模型。
  t = setup(Object.assign({ defaultTarget: null, providers: [] }, base), [{ id: 'claude', label: 'Claude Code', available: false, reason: '未安装' }]);
  await t.panel.ready;
  t.panel.setSelection({ selector: '#btn' });
  assert.strictEqual(t.doc.getElementById('ai-agent').value, '');
  assert.strictEqual(t.doc.getElementById('ai-send').disabled, true);
  assert.strictEqual(t.doc.getElementById('ai-agent').options[0].textContent, '请在设置中添加模型服务商');
  console.log('AI 页签服务商与新会话检查通过');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 3: 运行确认失败**

Run: `node tests/verify-ai-targets.js; node tests/verify-ai-panel-providers.js`
Expected: 两个都 FAIL，`Cannot find module '../src/ai-targets'`。

- [ ] **Step 4: 实现** `src/ai-targets.js`

```js
/* 模型下拉：本机 agent 与服务商模型的目标键、分组、填充与默认选中。AI 页签与设置对话框共用。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PEAiTargets = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  // 服务商 id 不含冒号，模型名可能含冒号：只按前两个冒号切分。
  function keyOf(target) {
    if (!target) return '';
    return target.type === 'cli' ? 'cli:' + target.id : 'provider:' + target.providerId + ':' + target.model;
  }
  function parse(key) {
    var text = String(key || '');
    if (text.indexOf('cli:') === 0 && text.length > 4) return { type: 'cli', id: text.slice(4) };
    if (text.indexOf('provider:') === 0) {
      var rest = text.slice(9), at = rest.indexOf(':');
      if (at > 0 && at < rest.length - 1) return { type: 'provider', providerId: rest.slice(0, at), model: rest.slice(at + 1) };
    }
    return null;
  }
  function list(agents, providers) {
    var groups = [{ label: '本机 Agent', items: (agents || []).map(function (a) {
      return { key: 'cli:' + a.id, target: { type: 'cli', id: a.id }, label: a.label, name: a.label, available: !!a.available, reason: a.reason || '', kind: 'cli', agentId: a.id };
    }) }];
    (providers || []).forEach(function (p) {
      var items = (p.models || []).filter(function (m) { return m.enabled; }).map(function (m) {
        var target = { type: 'provider', providerId: p.id, model: m.id };
        return { key: keyOf(target), target: target, label: m.id, name: p.name + ' · ' + m.id, available: true, reason: '', kind: 'provider', providerName: p.name };
      });
      if (items.length) groups.push({ label: p.name, items: items });
    });
    return groups;
  }
  function flatten(groups) { return (groups || []).reduce(function (all, g) { return all.concat(g.items); }, []); }
  function fill(doc, select, groups, emptyText) {
    var nodes = groups.filter(function (g) { return g.items.length; }).map(function (g) {
      var group = doc.createElement('optgroup');
      group.label = g.label;
      g.items.forEach(function (item) {
        var option = doc.createElement('option');
        option.value = item.key;
        option.textContent = item.label + (item.available ? '' : '（' + (item.reason || '不可用') + '）');
        option.disabled = !item.available;
        group.appendChild(option);
      });
      return group;
    });
    if (!flatten(groups).some(function (i) { return i.available; })) {
      var empty = doc.createElement('option');
      empty.value = ''; empty.textContent = emptyText;
      nodes.unshift(empty);
    }
    select.replaceChildren.apply(select, nodes);
  }
  function preferred(groups, target) {
    var items = flatten(groups).filter(function (i) { return i.available; });
    var key = keyOf(target);
    return items.filter(function (i) { return i.key === key; })[0] || items[0] || null;
  }
  return { keyOf: keyOf, parse: parse, list: list, flatten: flatten, fill: fill, preferred: preferred };
});
```

- [ ] **Step 5: 改造** `src/ai-panel.js`（逐处替换）

5a. 选项解构（`var doc = options.document, …` 一行）末尾加入 `targets`：

```js
    var doc = options.document, mount = options.mount, api = options.api, host = options.host, protocol = options.protocol, targets = options.targets;
```

5b. `state` 初始化中把 `agents: [],` 改为 `agents: [], groups: [],`。

5c. 把从 `var agentSelect = el('select', 'ai-agent');` 到 `settingsBox.append(timeoutLabel, settingsSave);` 的 8 行替换为：

```js
    // 下拉值是 ai-targets 的目标键（cli:claude、provider:<id>:<模型>）；id 沿用 ai-agent 以兼容既有样式与测试。
    var agentSelect = el('select', 'ai-agent'); agentSelect.id = 'ai-agent'; agentSelect.setAttribute('aria-label', '模型');
    var newSessionButton = button('ai-new-session', '新会话', 'ai-link');
    var settingsToggle = button('ai-settings-toggle', '设置', 'ai-link');
    var header = el('div', 'ai-header'); header.append(el('span', 'ai-label', '模型'), agentSelect, newSessionButton, settingsToggle);
```

5d. `mount.replaceChildren(header, settingsBox, target, log, progress, pending, input, sendButton);` 改为：

```js
    mount.replaceChildren(header, target, log, progress, pending, input, sendButton);
```

5e. 把 `function agentLabel(id) { … }` 一行替换为：

```js
    function currentItem() { return targets.flatten(state.groups).filter(function (i) { return i.key === agentSelect.value; })[0] || null; }
    function agentLabel() { var item = currentItem(); return item ? item.name : ''; }
```

并把 `startTimer` 中的 `var label = agentLabel(agentSelect.value);` 改为 `var label = agentLabel();`。

5f. `render()` 中 `sendButton.disabled = …` 一行之后加入：

```js
      newSessionButton.disabled = state.phase === 'running';
```

5g. 把整个 `async function refreshAgents() { … }` 替换为：

```js
    // 读取本机 agent 与服务商模型，重建下拉；已选项仍可用时保持不变，否则按默认目标或第一个可用项选择。
    async function refreshTargets() {
      var detected = await api.detect(), settings = await api.getSettings();
      state.agents = (detected && detected.agents) || []; state.settings = settings;
      state.groups = targets.list(state.agents, settings.providers || []);
      var current = agentSelect.value ? targets.parse(agentSelect.value) : settings.defaultTarget;
      targets.fill(doc, agentSelect, state.groups, '请在设置中添加模型服务商');
      var pick = targets.preferred(state.groups, current);
      agentSelect.value = pick ? pick.key : '';
      render();
    }
```

5h. `run()` 中的 `api.run({ agent: agentSelect.value, mode: 'edit', prompt: prompt })` 改为：

```js
      var response = await api.run({ target: targets.parse(agentSelect.value), mode: 'edit', prompt: prompt });
```

5i. `sendNow()` 中的提示改为：

```js
      if (!agentSelect.value) { host.status('没有可用的模型，请在 AI 设置中添加模型服务商，或安装 Claude Code / Codex'); return false; }
```

5j. `handleEvent()` 中的 `var message = …` 一行改为（本机 agent 显示登录提示；服务商的提示已由主进程给出）：

```js
      var item = currentItem();
      var message = event.code === 'auth' && item && item.kind === 'cli' ? item.name + ' 未登录：' + (LOGIN_HINT[item.agentId] || '请先登录') : event.message;
```

5k. 在 `function handleEvent` 之前加入新会话：

```js
    // 新会话：清空多轮历史与记录。有待确认预览时先按「应用 / 放弃 / 取消」处理。
    async function newSession() {
      if (state.phase === 'running' || state.busy || state.sending) return false;
      if (!(await guard('新会话'))) return false;
      if (state.phase === 'stale') { clearItems(); setPhase('idle'); }
      state.history = []; state.message = '';
      log.replaceChildren();
      host.status('已开始新会话');
      return true;
    }
```

5l. 事件绑定：把 `agentSelect.addEventListener('change', …)`、`settingsToggle.addEventListener('click', …)` 和整个 `settingsSave.addEventListener('click', async function () { … });` 替换为：

```js
    agentSelect.addEventListener('change', function () { if (agentSelect.value) api.saveSettings({ defaultTarget: targets.parse(agentSelect.value) }); render(); });
    settingsToggle.addEventListener('click', function () { host.openSettings(); });
    newSessionButton.addEventListener('click', function () { newSession(); });
```

5m. 把 `var ready = refreshAgents().catch(function (e) { addLog('error', '无法探测本机 agent：' + (e && e.message || e)); });` 改为：

```js
    var ready = refreshTargets().catch(function (e) { addLog('error', '无法读取 AI 模型列表：' + (e && e.message || e)); });
```

5n. 返回对象中把 `openSettings: function () { settingsBox.hidden = false; timeoutInput.focus(); }` 替换为：

```js
      openSettings: function () { host.openSettings(); },
      newSession: newSession,
      refresh: refreshTargets
```

Run: `grep -n "settingsBox\|timeoutInput\|settingsSave\|refreshAgents" src/ai-panel.js`
Expected: 无输出。

- [ ] **Step 6: 更新既有测试** `tests/verify-ai-panel.js`

- 第 5 行之后加入：`const targets = require('../src/ai-targets');`
- `calls` 对象加入 `openSettings: []`。
- `getSettings` 改为：

```js
  getSettings: async () => ({ version: 2, defaultTarget: { type: 'cli', id: 'codex' }, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false, keyStorage: 'encrypted', providers: [] }),
```

- `host` 对象加入：`openSettings: () => calls.openSettings.push(true),`
- `AiPanel.create({ … })` 的参数加入 `targets,`。
- 第 52–53 行改为：

```js
  assert.strictEqual(agent.value, 'cli:claude', '默认 agent 不可用时选第一个可用的');
  assert.strictEqual(agent.querySelector('option[value="cli:codex"]').disabled, true);
```

- 第 57 行改为：

```js
  assert.deepStrictEqual([calls.run[0].target, calls.run[0].mode], [{ type: 'cli', id: 'claude' }, 'edit']);
```

- 第 266–269 行（`panel.openSettings();` 起的 4 行）替换为：

```js
  doc.getElementById('ai-settings-toggle').click();
  panel.openSettings();
  assert.strictEqual(calls.openSettings.length, 2, '「设置」链接与菜单都交给宿主打开对话框');
  assert.strictEqual(doc.getElementById('ai-timeout'), null, '页签内不再有超时设置框');
```

- [ ] **Step 7: 编辑器接线（只接 targets 与打开设置的入口）**

`src/index.html`：在 `<script src="ai-panel.js"></script>` 之前加入一行：

```html
<script src="ai-targets.js"></script>
```

`src/editor.js`：

- `'ai-settings'` 动作改为：

```js
    'ai-settings': function () { openAiSettings(); },
```

- 把 `var aiPanel = null;` 一行替换为：

```js
  var aiPanel = null;
  var aiSettingsDialog = null;
  function openAiSettings() { if (aiSettingsDialog) aiSettingsDialog.open(); else setStatus('AI 设置暂不可用'); }
```

- `if (window.PEAiPanel && window.PEAiProtocol && api.ai && $('inspector-ai')) {` 改为：

```js
  if (window.PEAiPanel && window.PEAiProtocol && window.PEAiTargets && api.ai && $('inspector-ai')) {
```

- `window.PEAiPanel.create({` 的参数里在 `protocol: window.PEAiProtocol,` 之后加入 `targets: window.PEAiTargets,`；`host` 对象中 `showTab` 一行之后加入：

```js
        openSettings: function () { openAiSettings(); },
```

- [ ] **Step 8: 运行确认通过**

Run: `node tests/verify-ai-targets.js && node tests/verify-ai-panel-providers.js && node tests/verify-ai-panel.js && npm test`
Expected: 三个脚本各自输出通过信息，`npm test` 全部通过。

- [ ] **Step 9: 提交**

```bash
git add src/ai-targets.js src/ai-panel.js src/index.html src/editor.js tests/verify-ai-targets.js tests/verify-ai-panel-providers.js tests/verify-ai-panel.js
git commit -m "feat: AI 页签改为按服务商分组的模型下拉并加入新会话" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: 服务商预设与 AI 设置对话框

**Files:**
- Create: `src/ai-presets.js`
- Create: `src/ai-settings-dialog.js`
- Test: `tests/verify-ai-settings-dialog.js`（新）

**Interfaces:**
- Consumes: Task 6 的 `pe.ai.detect / getSettings / saveSettings / saveProvider / deleteProvider / fetchModels / testProvider`；Task 7 的 `PEAiTargets`。
- Produces：
  - `window.PEAiPresets = { PRESETS: [{ id, name, protocol, baseUrl, keyRequired }], find(id) }`
  - `window.PEAiSettingsDialog.create({ document, mask, api, host: { confirm(message) → boolean, status(text), changed() }, presets, targets }) → { open(providerId?) → Promise, close() → boolean, isOpen() → boolean }`
  - 静态：`mergeModels(existing, fetchedIds)`、`parseHeaders(text) → { headers } | { error }`、`plainRemote(url) → boolean`

- [ ] **Step 1: 核对预设地址**。逐个打开下列官方文档，确认 OpenAI 兼容 Base URL 与 Step 4 的 `PRESETS` 一致；不一致时以官方文档为准修改 `PRESETS` 和 Step 2 测试中的 DeepSeek 断言，并同步更新规格第 7.2 节：
  - DeepSeek：https://api-docs.deepseek.com/
  - 通义千问 DashScope 兼容模式：https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope
  - Kimi：https://platform.moonshot.cn/docs/api/chat
  - 智谱：https://docs.bigmodel.cn/
  - 硅基流动：https://docs.siliconflow.cn/
  - OpenRouter：https://openrouter.ai/docs/api-reference/overview
  - Ollama：https://github.com/ollama/ollama/blob/main/docs/openai.md
  - LM Studio：https://lmstudio.ai/docs/app/api/endpoints/openai

- [ ] **Step 2: 写失败测试** `tests/verify-ai-settings-dialog.js`

```js
'use strict';
/* AI 设置对话框：预设新建、拉取合并、筛选、手动添加、Key 只在改动时发送、清除、测试连接、明文提示、未保存询问、删除、常规设置。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const presets = require('../src/ai-presets');
const targets = require('../src/ai-targets');
const Dialog = require('../src/ai-settings-dialog');
const tick = () => new Promise(r => setTimeout(r, 0));
async function settle() { for (let i = 0; i < 4; i++) await tick(); }

// 纯函数。
assert.deepStrictEqual(Dialog.mergeModels([{ id: 'keep', enabled: true, manual: false }, { id: 'gone', enabled: false, manual: false }, { id: 'mine', enabled: false, manual: true }], ['new', 'keep']),
  [{ id: 'keep', enabled: true, manual: false }, { id: 'mine', enabled: false, manual: true }, { id: 'new', enabled: false, manual: false }]);
assert.deepStrictEqual(Dialog.parseHeaders('HTTP-Referer: https://a.b\n\n X-Title : 原型 '), { headers: [{ name: 'HTTP-Referer', value: 'https://a.b' }, { name: 'X-Title', value: '原型' }] });
assert.match(Dialog.parseHeaders('坏行').error, /第 1 行/);
assert.strictEqual(Dialog.plainRemote('http://api.example.com/v1'), true);
assert.strictEqual(Dialog.plainRemote('http://localhost:11434/v1'), false);
assert.strictEqual(Dialog.plainRemote('https://api.example.com'), false);
assert.ok(presets.PRESETS.some(p => p.id === 'ollama' && p.protocol === 'openai' && p.keyRequired === false));
assert.strictEqual(presets.find('deepseek').baseUrl, 'https://api.deepseek.com');

const dom = new JSDOM('<div id="mask" class="modal-mask" hidden></div>');
const doc = dom.window.document, $ = id => doc.getElementById(id);
const calls = { save: [], fetch: [], test: [], del: [], general: [], confirm: [], changed: 0 };
let confirmAnswer = true;
let settings = { version: 2, defaultTarget: { type: 'cli', id: 'claude' }, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: true, keyStorage: 'encrypted', providers: [] };
const api = {
  detect: async () => ({ agents: [{ id: 'claude', label: 'Claude Code', available: true, version: '2.1' }, { id: 'codex', label: 'Codex', available: false, reason: '未安装' }] }),
  getSettings: async () => JSON.parse(JSON.stringify(settings)),
  saveSettings: async partial => { calls.general.push(partial); settings = Object.assign({}, settings, partial); return { ok: true, settings }; },
  saveProvider: async (provider, apiKey) => {
    calls.save.push({ provider: JSON.parse(JSON.stringify(provider)), apiKey, hasApiKeyArg: apiKey !== undefined });
    const previous = settings.providers[0] || {};
    const saved = Object.assign({ id: provider.id || 'p-00000001', hasKey: apiKey === null ? false : (apiKey !== undefined || previous.hasKey === true), keyHint: '…abcd', keyError: '' }, provider);
    settings.providers = [saved];
    return { ok: true, provider: saved };
  },
  deleteProvider: async id => { calls.del.push(id); settings.providers = []; return { ok: true }; },
  fetchModels: async request => { calls.fetch.push(request); return { ok: true, models: ['deepseek-chat', 'deepseek-reasoner'] }; },
  testProvider: async request => { calls.test.push(request); return { ok: true, latencyMs: 120, reply: 'OK' }; }
};
const host = { confirm: m => { calls.confirm.push(m); return confirmAnswer; }, status() {}, changed: () => { calls.changed++; } };
function input(id, value) { $(id).value = value; $(id).dispatchEvent(new dom.window.Event('input')); }
(async function () {
  const dialog = Dialog.create({ document: doc, mask: $('mask'), api, host, presets, targets });
  await dialog.open();
  assert.strictEqual($('mask').hidden, false);
  assert.strictEqual($('ai-general').hidden, false);
  assert.strictEqual($('ai-default-target').value, 'cli:claude');
  assert.strictEqual($('ai-general-timeout').value, '240');
  assert.match($('ai-cli-status').textContent, /Codex：未安装/);

  // 常规设置。
  $('ai-general-timeout').value = '120'; $('ai-general-save').click(); await settle();
  assert.deepStrictEqual(calls.general.at(-1), { timeoutMs: 120000, defaultTarget: { type: 'cli', id: 'claude' } });
  $('ai-general-timeout').value = '0'; $('ai-general-save').click(); await settle();
  assert.match($('ai-settings-msg').textContent, /1–3600/);

  // 从预设新建。
  $('ai-preset').value = 'deepseek'; $('ai-provider-add').click(); await settle();
  assert.strictEqual($('ai-provider-form').hidden, false);
  assert.strictEqual($('ai-provider-name').value, 'DeepSeek');
  assert.strictEqual($('ai-provider-url').value, 'https://api.deepseek.com');
  assert.strictEqual($('ai-provider-delete').hidden, true, '未保存的服务商没有删除按钮');
  assert.match($('ai-provider-key-note').textContent, /需要 API Key/);

  // 没有模型时测试连接在本地拦截。
  $('ai-provider-test').click(); await settle();
  assert.strictEqual(calls.test.length, 0);
  assert.match($('ai-settings-msg').textContent, /请先拉取或手动添加/);

  // 拉取模型：草稿 + 输入的 Key；新拉到的默认不勾选。
  $('ai-provider-key').value = 'sk-typed-0001';
  $('ai-models-fetch').click(); await settle();
  assert.deepStrictEqual(calls.fetch[0], { draft: { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', headers: [] }, apiKey: 'sk-typed-0001' });
  assert.strictEqual($('ai-models-list').querySelectorAll('input[type=checkbox]').length, 2);
  assert.ok(Array.from($('ai-models-list').querySelectorAll('input')).every(b => !b.checked));

  // 筛选与勾选。
  input('ai-models-filter', 'chat');
  assert.strictEqual($('ai-models-list').querySelectorAll('li').length, 1);
  const box = $('ai-models-list').querySelector('input[data-model="deepseek-chat"]');
  box.checked = true; box.dispatchEvent(new dom.window.Event('change'));
  input('ai-models-filter', '');

  // 手动添加与删除。
  $('ai-model-manual').value = 'my-model'; $('ai-models-add').click();
  assert.ok($('ai-models-list').querySelector('[data-remove="my-model"]'));
  $('ai-models-list').querySelector('[data-remove="my-model"]').click();
  assert.strictEqual($('ai-models-list').querySelector('[data-model="my-model"]'), null);

  // 保存：参数与输入的 Key。
  $('ai-param-temperature').value = '0.3';
  $('ai-param-headers').value = 'HTTP-Referer: https://a.b';
  $('ai-provider-save').click(); await settle();
  assert.deepStrictEqual(calls.save[0].provider, { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com',
    models: [{ id: 'deepseek-chat', enabled: true, manual: false }, { id: 'deepseek-reasoner', enabled: false, manual: false }],
    params: { temperature: 0.3, maxTokens: null, structured: 'auto', stream: true, headers: [{ name: 'HTTP-Referer', value: 'https://a.b' }] } });
  assert.strictEqual(calls.save[0].apiKey, 'sk-typed-0001');
  assert.strictEqual(calls.changed, 2, '保存常规设置与服务商后都通知面板');
  assert.strictEqual($('ai-provider-delete').hidden, false);
  assert.strictEqual($('ai-provider-key').value, '', '保存后清空 Key 输入框');
  assert.match($('ai-provider-key').placeholder, /已保存（…abcd），留空保持不变/);

  // 不改 Key 再保存：不传 apiKey；清除 Key：传 null。
  $('ai-provider-save').click(); await settle();
  assert.strictEqual(calls.save[1].hasApiKeyArg, false);
  $('ai-provider-key-clear').click();
  $('ai-provider-save').click(); await settle();
  assert.strictEqual(calls.save[2].apiKey, null);

  // 测试连接：用第一个已勾选的模型，带 providerId。
  $('ai-provider-test').click(); await settle();
  assert.strictEqual(calls.test[0].model, 'deepseek-chat');
  assert.strictEqual(calls.test[0].providerId, 'p-00000001');
  assert.match($('ai-settings-msg').textContent, /连接成功（deepseek-chat，120 ms）：OK/);

  // http 明文提示。
  input('ai-provider-url', 'http://api.example.com/v1');
  assert.strictEqual($('ai-provider-url-warning').hidden, false);
  input('ai-provider-url', 'http://localhost:11434/v1');
  assert.strictEqual($('ai-provider-url-warning').hidden, true);

  // 未保存修改：切换与关闭都询问，拒绝则留在原处。
  confirmAnswer = false;
  doc.querySelector('#ai-settings-list button[data-id="general"]').click();
  assert.strictEqual(calls.confirm.length, 1);
  assert.strictEqual($('ai-provider-form').hidden, false);
  assert.strictEqual(dialog.close(), false);
  assert.strictEqual($('mask').hidden, false);
  confirmAnswer = true;

  // 删除服务商。
  $('ai-provider-delete').click(); await settle();
  assert.deepStrictEqual(calls.del, ['p-00000001']);
  assert.strictEqual($('ai-general').hidden, false);

  // Esc 关闭。
  $('ai-general-timeout').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual($('mask').hidden, true);
  assert.strictEqual(dialog.isOpen(), false);
  console.log('AI 设置对话框检查通过');
})().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 3: 运行确认失败**

Run: `node tests/verify-ai-settings-dialog.js`
Expected: FAIL，`Cannot find module '../src/ai-presets'`。

- [ ] **Step 4: 实现** `src/ai-presets.js`

```js
/* 模型服务商预设：只填名称、协议和 Base URL，不内置模型名（模型名变化快，靠拉取或手动添加）。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PEAiPresets = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var PRESETS = [
    { id: 'openai', name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', keyRequired: true },
    { id: 'anthropic', name: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', keyRequired: true },
    { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', keyRequired: true },
    { id: 'dashscope', name: '通义千问（DashScope）', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyRequired: true },
    { id: 'moonshot', name: 'Kimi（Moonshot）', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', keyRequired: true },
    { id: 'zhipu', name: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', keyRequired: true },
    { id: 'siliconflow', name: '硅基流动', protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', keyRequired: true },
    { id: 'openrouter', name: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', keyRequired: true },
    { id: 'ollama', name: 'Ollama（本地）', protocol: 'openai', baseUrl: 'http://localhost:11434/v1', keyRequired: false },
    { id: 'lmstudio', name: 'LM Studio（本地）', protocol: 'openai', baseUrl: 'http://localhost:1234/v1', keyRequired: false },
    { id: 'custom-openai', name: '自定义（OpenAI 兼容）', protocol: 'openai', baseUrl: '', keyRequired: false },
    { id: 'custom-anthropic', name: '自定义（Anthropic 兼容）', protocol: 'anthropic', baseUrl: '', keyRequired: false }
  ];
  function find(id) { return PRESETS.filter(function (p) { return p.id === id; })[0] || null; }
  return { PRESETS: PRESETS, find: find };
});
```

- [ ] **Step 5: 实现** `src/ai-settings-dialog.js`

```js
/* AI 设置对话框：常规设置与模型服务商管理。只通过注入的 api / host 与外界交互，便于 jsdom 测试。
 * API Key 输入框只在用户填写时把新值交给主进程；已保存的 Key 从不回到渲染层。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEAiSettingsDialog = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
  var STRUCTURED = [['auto', '自动'], ['json_schema', 'JSON Schema'], ['json_object', 'JSON 模式'], ['off', '关闭']];
  var DEFAULT_PARAMS = { temperature: null, maxTokens: null, structured: 'auto', stream: true, headers: [] };

  function byId(a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }
  // 重新拉取后：保留已勾选的和手动添加的；新出现的默认不勾选；未勾选且已不在列表中的移除。
  function mergeModels(existing, fetched) {
    var fresh = {};
    fetched.forEach(function (id) { fresh[id] = true; });
    var kept = existing.filter(function (m) { return m.enabled || m.manual || fresh[m.id]; });
    var have = {};
    kept.forEach(function (m) { have[m.id] = true; });
    fetched.forEach(function (id) { if (!have[id]) kept.push({ id: id, enabled: false, manual: false }); });
    return kept.sort(byId);
  }
  // 每行「名称: 值」，空行忽略。
  function parseHeaders(text) {
    var headers = [], lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var at = line.indexOf(':');
      if (at <= 0) return { error: '第 ' + (i + 1) + ' 行请求头应写成「名称: 值」' };
      headers.push({ name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() });
    }
    return { headers: headers };
  }
  function formatHeaders(headers) { return (headers || []).map(function (h) { return h.name + ': ' + h.value; }).join('\n'); }
  function plainRemote(url) {
    try { var u = new URL(url); return u.protocol === 'http:' && LOCAL_HOSTS.indexOf(u.hostname) < 0; } catch (e) { return false; }
  }

  function create(options) {
    var doc = options.document, mask = options.mask, api = options.api, host = options.host, presets = options.presets, targets = options.targets;
    var state = { settings: null, agents: [], current: 'general', draft: null, snapshot: '', keyCleared: false, busy: false };
    function el(tag, cls, text) { var node = doc.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; }
    function button(id, text, cls) { var node = el('button', cls || '', text); node.type = 'button'; if (id) node.id = id; return node; }
    function input(id, type) { var node = el('input'); node.id = id; node.type = type || 'text'; return node; }
    function field(text, control, extra) { var node = el('label', 'ai-form-field'); node.append(el('span', 'ai-form-label', text), control); if (extra) node.append(extra); return node; }
    function group(text, control, extra) { var node = el('div', 'ai-form-field'); node.append(el('span', 'ai-form-label', text), control); if (extra) node.append(extra); return node; }
    function option(value, text) { var node = el('option', '', text); node.value = value; return node; }

    // ---------- 结构 ----------
    var dialog = el('section', 'modal ai-settings-dialog');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'ai-settings-title');
    var title = el('h2', '', 'AI 助手设置'); title.id = 'ai-settings-title';
    var closeButton = button('ai-settings-close', '×'); closeButton.setAttribute('aria-label', '关闭');
    var head = el('header', 'modal-head'); head.append(title, closeButton);
    var message = el('p', 'modal-msg'); message.id = 'ai-settings-msg'; message.hidden = true;

    var nav = el('ul', 'ai-settings-nav'); nav.id = 'ai-settings-list';
    var presetSelect = el('select'); presetSelect.id = 'ai-preset'; presetSelect.setAttribute('aria-label', '服务商预设');
    presets.PRESETS.forEach(function (p) { presetSelect.appendChild(option(p.id, p.name)); });
    var addButton = button('ai-provider-add', '添加服务商');
    var addRow = el('div', 'ai-settings-add'); addRow.append(presetSelect, addButton);
    var side = el('nav', 'ai-settings-side'); side.append(nav, addRow);

    var defaultSelect = el('select'); defaultSelect.id = 'ai-default-target';
    var timeoutInput = input('ai-general-timeout', 'number'); timeoutInput.min = '1'; timeoutInput.max = '3600';
    var cliStatus = el('ul', 'ai-cli-status'); cliStatus.id = 'ai-cli-status';
    var keyStorageNote = el('p', 'ai-note'); keyStorageNote.id = 'ai-key-storage-note';
    var generalSave = button('ai-general-save', '保存', 'primary');
    var generalActions = el('div', 'ai-settings-actions'); generalActions.append(generalSave);
    var general = el('div', 'ai-settings-page'); general.id = 'ai-general';
    general.append(field('默认模型', defaultSelect), field('超时（秒）', timeoutInput), group('本机 Agent', cliStatus), keyStorageNote, generalActions);

    var nameInput = input('ai-provider-name');
    var protocolSelect = el('select'); protocolSelect.id = 'ai-provider-protocol';
    protocolSelect.append(option('openai', 'OpenAI 兼容'), option('anthropic', 'Anthropic'));
    var urlInput = input('ai-provider-url', 'url'); urlInput.placeholder = 'https://api.example.com/v1';
    var urlWarning = el('span', 'ai-warn', 'API Key 将以明文传输'); urlWarning.id = 'ai-provider-url-warning'; urlWarning.hidden = true;
    var keyInput = input('ai-provider-key', 'password'); keyInput.autocomplete = 'off';
    var keyShow = button('ai-provider-key-show', '显示', 'ai-link');
    var keyClear = button('ai-provider-key-clear', '清除', 'ai-link');
    var keyNote = el('span', 'ai-note'); keyNote.id = 'ai-provider-key-note';
    var keyRow = el('div', 'ai-key-row'); keyRow.append(keyInput, keyShow, keyClear);
    var fetchButton = button('ai-models-fetch', '拉取模型列表');
    var manualInput = input('ai-model-manual'); manualInput.placeholder = '手动输入模型名';
    var manualButton = button('ai-models-add', '手动添加');
    var testButton = button('ai-provider-test', '测试连接');
    var modelTools = el('div', 'ai-model-tools'); modelTools.append(fetchButton, manualInput, manualButton, testButton);
    var filterInput = input('ai-models-filter', 'search'); filterInput.placeholder = '筛选模型';
    var modelList = el('ul', 'ai-model-list'); modelList.id = 'ai-models-list';
    var temperatureInput = input('ai-param-temperature', 'number'); temperatureInput.min = '0'; temperatureInput.max = '2'; temperatureInput.step = '0.1'; temperatureInput.placeholder = '服务商默认';
    var maxTokensInput = input('ai-param-max-tokens', 'number'); maxTokensInput.min = '1'; maxTokensInput.step = '1'; maxTokensInput.placeholder = '服务商默认';
    var structuredSelect = el('select'); structuredSelect.id = 'ai-param-structured';
    STRUCTURED.forEach(function (s) { structuredSelect.appendChild(option(s[0], s[1])); });
    var streamInput = input('ai-param-stream', 'checkbox');
    var headersInput = el('textarea'); headersInput.id = 'ai-param-headers'; headersInput.rows = 3;
    headersInput.placeholder = '每行一个，如 HTTP-Referer: https://example.com（不要在此填写密钥）';
    var advanced = el('details', 'ai-advanced'); advanced.id = 'ai-provider-advanced';
    advanced.append(el('summary', '', '高级'), field('temperature', temperatureInput), field('最大输出 token', maxTokensInput),
      field('结构化输出', structuredSelect), field('流式输出', streamInput), field('额外请求头', headersInput));
    var deleteButton = button('ai-provider-delete', '删除服务商');
    var saveButton = button('ai-provider-save', '保存', 'primary');
    var providerActions = el('div', 'ai-settings-actions'); providerActions.append(deleteButton, saveButton);
    var providerPage = el('div', 'ai-settings-page'); providerPage.id = 'ai-provider-form';
    providerPage.append(field('名称', nameInput), field('协议', protocolSelect), field('Base URL', urlInput, urlWarning), group('API Key', keyRow, keyNote),
      group('模型', modelTools), filterInput, modelList, advanced, providerActions);

    var main = el('div', 'ai-settings-main'); main.append(general, providerPage);
    var body = el('div', 'ai-settings-body'); body.append(side, main);
    dialog.append(head, message, body);
    mask.replaceChildren(dialog);

    // ---------- 状态与渲染 ----------
    function say(text, isError) { message.textContent = text || ''; message.hidden = !text; message.classList.toggle('error', !!isError); }
    function providerById(id) { return (state.settings.providers || []).filter(function (p) { return p.id === id; })[0] || null; }
    function formValue() {
      return JSON.stringify([nameInput.value, protocolSelect.value, urlInput.value, keyInput.value, state.keyCleared, state.draft && state.draft.models,
        temperatureInput.value, maxTokensInput.value, structuredSelect.value, streamInput.checked, headersInput.value]);
    }
    function dirty() { return state.current !== 'general' && !!state.draft && formValue() !== state.snapshot; }
    function confirmLeave() { return !dirty() || host.confirm('当前服务商有未保存的修改，确定放弃吗？'); }
    function renderNav() {
      var items = [{ id: 'general', label: '常规' }].concat(state.settings.providers.map(function (p) { return { id: p.id, label: p.name }; }));
      if (state.current === 'new') items.push({ id: 'new', label: state.draft.name || '新服务商' });
      nav.replaceChildren.apply(nav, items.map(function (item) {
        var li = el('li'), b = button('', item.label, item.id === state.current ? 'is-active' : '');
        b.dataset.id = item.id;
        b.addEventListener('click', function () { select(item.id); });
        li.appendChild(b);
        return li;
      }));
    }
    function renderGeneral() {
      var groups = targets.list(state.agents, state.settings.providers);
      targets.fill(doc, defaultSelect, groups, '没有可用的模型');
      var pick = targets.preferred(groups, state.settings.defaultTarget);
      defaultSelect.value = pick ? pick.key : '';
      timeoutInput.value = String(Math.round(state.settings.timeoutMs / 1000));
      cliStatus.replaceChildren.apply(cliStatus, state.agents.map(function (a) {
        return el('li', a.available ? '' : 'is-missing', a.label + '：' + (a.available ? '可用' + (a.version ? '（' + a.version + '）' : '') : (a.reason || '不可用')));
      }));
      var session = state.settings.keyStorage === 'session';
      keyStorageNote.textContent = session ? '系统不支持加密存储，API Key 只在本次运行有效' : '';
      keyStorageNote.hidden = !session;
    }
    function renderModels() {
      var filter = filterInput.value.trim().toLowerCase();
      var rows = state.draft.models.filter(function (m) { return !filter || m.id.toLowerCase().indexOf(filter) >= 0; }).map(function (m) {
        var li = el('li'), label = el('label'), box = el('input');
        box.type = 'checkbox'; box.checked = !!m.enabled; box.dataset.model = m.id;
        box.addEventListener('change', function () { m.enabled = box.checked; });
        label.append(box, el('span', '', m.id + (m.manual ? '（手动）' : '')));
        li.appendChild(label);
        if (m.manual) {
          var remove = button('', '删除', 'ai-link');
          remove.dataset.remove = m.id;
          remove.addEventListener('click', function () { state.draft.models = state.draft.models.filter(function (x) { return x !== m; }); renderModels(); });
          li.appendChild(remove);
        }
        return li;
      });
      if (!state.draft.models.length) rows = [el('li', 'ai-empty', '还没有模型，请拉取模型列表或手动添加')];
      modelList.replaceChildren.apply(modelList, rows);
    }
    function renderKey() {
      var d = state.draft;
      keyInput.placeholder = state.keyCleared ? '保存后清除已保存的 Key' : d.hasKey ? '已保存（' + d.keyHint + '），留空保持不变' : '在此填写 API Key';
      keyClear.hidden = !d.hasKey || state.keyCleared;
      var note = d.keyError || (d.keyRequired && !d.hasKey && !keyInput.value.trim() ? '此服务商需要 API Key' : '');
      keyNote.textContent = note; keyNote.hidden = !note;
    }
    function renderUrlWarning() { urlWarning.hidden = !plainRemote(urlInput.value.trim()); }
    function fillProvider() {
      var d = state.draft;
      nameInput.value = d.name; protocolSelect.value = d.protocol; urlInput.value = d.baseUrl;
      keyInput.value = ''; keyInput.type = 'password'; keyShow.textContent = '显示';
      temperatureInput.value = d.params.temperature == null ? '' : String(d.params.temperature);
      maxTokensInput.value = d.params.maxTokens == null ? '' : String(d.params.maxTokens);
      structuredSelect.value = d.params.structured; streamInput.checked = !!d.params.stream; headersInput.value = formatHeaders(d.params.headers);
      filterInput.value = ''; manualInput.value = '';
      deleteButton.hidden = !d.id;
      renderKey(); renderUrlWarning(); renderModels();
      state.snapshot = formValue();
    }
    function render() {
      renderNav();
      general.hidden = state.current !== 'general';
      providerPage.hidden = state.current === 'general';
      if (state.current === 'general') renderGeneral(); else fillProvider();
    }
    function draftFrom(p) {
      return { id: p.id, name: p.name, protocol: p.protocol, baseUrl: p.baseUrl, models: JSON.parse(JSON.stringify(p.models || [])),
        params: Object.assign({}, DEFAULT_PARAMS, p.params), hasKey: !!p.hasKey, keyHint: p.keyHint || '', keyError: p.keyError || '', keyRequired: false };
    }

    // ---------- 操作 ----------
    function select(id) {
      if (id === state.current || !confirmLeave()) return;
      state.keyCleared = false; say('');
      if (id === 'general') { state.current = 'general'; state.draft = null; }
      else { var p = providerById(id); if (!p) return; state.current = id; state.draft = draftFrom(p); }
      render();
    }
    function addFromPreset() {
      if (!confirmLeave()) return;
      var preset = presets.find(presetSelect.value) || presets.PRESETS[0];
      state.keyCleared = false; say('');
      state.current = 'new';
      state.draft = { id: null, name: preset.name, protocol: preset.protocol, baseUrl: preset.baseUrl, models: [],
        params: Object.assign({}, DEFAULT_PARAMS, { headers: [] }), hasKey: false, keyHint: '', keyError: '', keyRequired: !!preset.keyRequired };
      render();
      nameInput.focus();
    }
    function readParams() {
      var parsed = parseHeaders(headersInput.value);
      if (parsed.error) return parsed;
      return { params: { temperature: temperatureInput.value === '' ? null : Number(temperatureInput.value),
        maxTokens: maxTokensInput.value === '' ? null : Number(maxTokensInput.value),
        structured: structuredSelect.value, stream: streamInput.checked, headers: parsed.headers } };
    }
    // 拉取模型与测试连接用的请求：未保存的草稿 + 输入框里的新 Key（没填则由主进程取已保存的 Key）。
    function requestBase() {
      var parsed = parseHeaders(headersInput.value);
      if (parsed.error) return parsed;
      var request = { draft: { name: nameInput.value.trim(), protocol: protocolSelect.value, baseUrl: urlInput.value.trim(), headers: parsed.headers } };
      if (state.draft.id) request.providerId = state.draft.id;
      var key = keyInput.value.trim();
      if (key) request.apiKey = key;
      return { request: request };
    }
    async function withBusy(node, task) {
      if (state.busy) return;
      state.busy = true; node.disabled = true;
      try { await task(); } finally { state.busy = false; node.disabled = false; }
    }
    function fetchModels() {
      return withBusy(fetchButton, async function () {
        var base = requestBase();
        if (base.error) { say(base.error, true); return; }
        say('正在拉取模型列表…');
        var result = await api.fetchModels(base.request);
        if (!result || !result.ok) { say((result && result.error) || '拉取模型列表失败', true); return; }
        state.draft.models = mergeModels(state.draft.models, result.models);
        renderModels();
        say('已拉取 ' + result.models.length + ' 个模型，请勾选要在 AI 页签中使用的模型');
      });
    }
    function addManual() {
      var id = manualInput.value.trim();
      if (!id) return;
      if (state.draft.models.some(function (m) { return m.id === id; })) { say('模型已在列表中', true); return; }
      state.draft.models.push({ id: id, enabled: true, manual: true });
      state.draft.models.sort(byId);
      manualInput.value = '';
      renderModels(); say('');
    }
    function testConnection() {
      return withBusy(testButton, async function () {
        var first = state.draft.models.filter(function (m) { return m.enabled; })[0] || state.draft.models[0];
        if (!first) { say('请先拉取或手动添加一个模型', true); return; }
        var base = requestBase();
        if (base.error) { say(base.error, true); return; }
        say('正在测试 ' + first.id + '…');
        var result = await api.testProvider(Object.assign({ model: first.id }, base.request));
        if (result && result.ok) say('连接成功（' + first.id + '，' + result.latencyMs + ' ms）：' + result.reply);
        else say((result && result.error) || '测试连接失败', true);
      });
    }
    function save() {
      return withBusy(saveButton, async function () {
        var params = readParams();
        if (params.error) { say(params.error, true); return; }
        var payload = { name: nameInput.value.trim(), protocol: protocolSelect.value, baseUrl: urlInput.value.trim(), models: state.draft.models, params: params.params };
        if (state.draft.id) payload.id = state.draft.id;
        var key = keyInput.value.trim();
        var result = await api.saveProvider(payload, key ? key : state.keyCleared ? null : undefined);
        if (!result || !result.ok) { say((result && result.error) || '保存失败', true); return; }
        state.settings = await api.getSettings();
        state.current = result.provider.id; state.draft = draftFrom(result.provider); state.keyCleared = false;
        render();
        say(result.warning ? '已保存。' + result.warning : '已保存', !!result.warning);
        host.changed();
      });
    }
    function remove() {
      return withBusy(deleteButton, async function () {
        if (!state.draft.id || !host.confirm('确定删除服务商「' + state.draft.name + '」吗？')) return;
        var result = await api.deleteProvider(state.draft.id);
        if (!result || !result.ok) { say((result && result.error) || '删除失败', true); return; }
        state.settings = await api.getSettings();
        state.current = 'general'; state.draft = null;
        render(); say('已删除'); host.changed();
      });
    }
    function saveGeneral() {
      return withBusy(generalSave, async function () {
        var seconds = Number(timeoutInput.value);
        if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) { say('超时需为 1–3600 之间的整数秒', true); return; }
        var partial = { timeoutMs: seconds * 1000 };
        if (defaultSelect.value) partial.defaultTarget = targets.parse(defaultSelect.value);
        var result = await api.saveSettings(partial);
        if (!result || !result.ok) { say((result && result.error) || '保存失败', true); return; }
        state.settings = await api.getSettings();
        renderGeneral(); say(result.warning || '已保存', !!result.warning); host.changed();
      });
    }

    closeButton.addEventListener('click', function () { close(); });
    addButton.addEventListener('click', addFromPreset);
    fetchButton.addEventListener('click', fetchModels);
    manualButton.addEventListener('click', addManual);
    manualInput.addEventListener('keydown', function (event) { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); addManual(); } });
    testButton.addEventListener('click', testConnection);
    saveButton.addEventListener('click', save);
    deleteButton.addEventListener('click', remove);
    generalSave.addEventListener('click', saveGeneral);
    filterInput.addEventListener('input', renderModels);
    urlInput.addEventListener('input', renderUrlWarning);
    keyInput.addEventListener('input', renderKey);
    keyShow.addEventListener('click', function () {
      var show = keyInput.type === 'password';
      keyInput.type = show ? 'text' : 'password'; keyShow.textContent = show ? '隐藏' : '显示';
    });
    keyClear.addEventListener('click', function () { state.keyCleared = true; keyInput.value = ''; renderKey(); });
    mask.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      close();
    });

    async function open(providerId) {
      say('');
      var detected = await api.detect(), settings = await api.getSettings();
      state.agents = (detected && detected.agents) || []; state.settings = settings;
      state.current = 'general'; state.draft = null; state.keyCleared = false;
      var p = providerId ? providerById(providerId) : null;
      if (p) { state.current = p.id; state.draft = draftFrom(p); }
      render();
      mask.hidden = false;
      (state.current === 'general' ? defaultSelect : nameInput).focus();
    }
    function close() {
      if (mask.hidden) return true;
      if (!confirmLeave()) return false;
      mask.hidden = true; state.current = 'general'; state.draft = null;
      return true;
    }
    return { open: open, close: close, isOpen: function () { return !mask.hidden; } };
  }
  return { create: create, mergeModels: mergeModels, parseHeaders: parseHeaders, plainRemote: plainRemote };
});
```

- [ ] **Step 6: 运行确认通过**

Run: `node tests/verify-ai-settings-dialog.js && npm test`
Expected: `AI 设置对话框检查通过`，全部通过。

- [ ] **Step 7: 提交**

```bash
git add src/ai-presets.js src/ai-settings-dialog.js tests/verify-ai-settings-dialog.js
git commit -m "feat: 添加模型服务商预设与 AI 设置对话框" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: 编辑器接入设置对话框

**Files:**
- Modify: `src/index.html`（对话框容器与脚本）
- Modify: `src/editor.css`（文件末尾追加样式）
- Modify: `src/editor.js`（创建对话框、`runAction` 模态守卫）
- Modify: `main.js`（第 174 行菜单描述）
- Modify: `tests/verify-ai-editor-wiring.js`

**Interfaces:**
- Consumes: Task 7 的 `aiSettingsDialog` 变量与 `openAiSettings()`、`aiPanel.refresh()`；Task 8 的 `PEAiSettingsDialog.create`。

- [ ] **Step 1: 写失败测试**：在 `tests/verify-ai-editor-wiring.js` 中把

```js
const order = ['ai-protocol.js', 'ai-panel.js', 'editor.js'].map(name => html.indexOf('<script src="' + name + '"></script>'));
```

替换为

```js
const order = ['ai-protocol.js', 'ai-targets.js', 'ai-presets.js', 'ai-settings-dialog.js', 'ai-panel.js', 'editor.js'].map(name => html.indexOf('<script src="' + name + '"></script>'));
```

并把下一行 `assert.ok(order.every(i => i > 0) && order[0] < order[1] && order[1] < order[2], …)` 替换为：

```js
assert.ok(order.every((v, i) => v > 0 && (i === 0 || order[i - 1] < v)), 'AI 脚本按顺序在 editor.js 之前加载');
assert.match(html, /<div id="ai-settings-mask" class="modal-mask" hidden><\/div>/);
assert.match(editor, /aiSettingsDialog = window\.PEAiSettingsDialog\.create\(/);
assert.match(editor, /changed: function \(\) \{ if \(aiPanel\) aiPanel\.refresh\(\); \}/);
assert.match(editor, /'ai-settings': function \(\) \{ openAiSettings\(\); \}/);
assert.match(editor, /openSettings: function \(\) \{ openAiSettings\(\); \}/);
assert.match(editor, /if \(aiSettingsDialog && aiSettingsDialog\.isOpen\(\)\) \{ if \(name === 'cancel-place'\) aiSettingsDialog\.close\(\); return; \}/);
assert.match(css, /\.ai-settings-page\[hidden\] \{ display: none; \}/);
```

- [ ] **Step 2: 运行确认失败**

Run: `node tests/verify-ai-editor-wiring.js`
Expected: FAIL，脚本顺序断言失败。

- [ ] **Step 3: 修改** `src/index.html`

在 `#shortcut-mask` 整个块的结束 `</div>`（`<div id="shortcut-mask" …>` 对应的闭合标签）之后加入：

```html
<div id="ai-settings-mask" class="modal-mask" hidden></div>
```

在 `<script src="ai-targets.js"></script>` 之后、`<script src="ai-panel.js"></script>` 之前加入：

```html
<script src="ai-presets.js"></script>
<script src="ai-settings-dialog.js"></script>
```

- [ ] **Step 4: 修改** `src/editor.js`

在 `api.ai.onEvent(function (event) { aiPanel.handleEvent(event); });` 所在的 `if` 块结束 `}` 之后加入：

```js
  if (window.PEAiSettingsDialog && window.PEAiPresets && window.PEAiTargets && api.ai && api.ai.saveProvider && $('ai-settings-mask')) {
    aiSettingsDialog = window.PEAiSettingsDialog.create({
      document: document, mask: $('ai-settings-mask'), api: api.ai, presets: window.PEAiPresets, targets: window.PEAiTargets,
      host: {
        confirm: function (message) { return window.confirm(message); },
        status: setStatus,
        // 服务商、默认模型或超时变更后刷新 AI 页签的模型下拉。
        changed: function () { if (aiPanel) aiPanel.refresh(); }
      }
    });
  }
```

在 `runAction` 中 `// 原生菜单快捷键不得穿透组件保存窗口。` 那一行判断之后加入：

```js
    // AI 设置对话框同样是模态窗口：Esc 交给对话框关闭，其余菜单快捷键不穿透到画布。
    if (aiSettingsDialog && aiSettingsDialog.isOpen()) { if (name === 'cancel-place') aiSettingsDialog.close(); return; }
```

- [ ] **Step 5: 追加样式** 到 `src/editor.css` 末尾

```css
/* AI 设置对话框 */
.ai-settings-dialog { width: min(760px, 100%); max-height: calc(100vh - 32px); display: flex; flex-direction: column; }
.ai-settings-body { display: grid; grid-template-columns: 180px 1fr; min-height: 0; flex: 1; overflow: hidden; }
.ai-settings-side { display: flex; flex-direction: column; gap: 8px; padding: 12px; border-right: 1px solid var(--line); background: var(--surface-subtle); overflow: auto; }
.ai-settings-nav { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.ai-settings-nav button { width: 100%; text-align: left; border: 0; background: none; padding: 6px 8px; border-radius: 6px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-settings-nav button.is-active { background: var(--accent); color: #fff; }
.ai-settings-add { display: grid; gap: 6px; margin-top: auto; }
.ai-settings-main { overflow: auto; padding: 12px 16px; }
.ai-settings-page { display: grid; gap: 10px; }
.ai-settings-page[hidden] { display: none; }
.ai-form-field { display: grid; gap: 4px; font-size: 12px; }
.ai-form-label { color: var(--muted); font-size: 12px; }
.ai-key-row, .ai-model-tools { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.ai-key-row input { flex: 1; min-width: 0; }
.ai-model-list { list-style: none; margin: 0; padding: 4px; max-height: 220px; overflow: auto; border: 1px solid var(--line); border-radius: 6px; }
.ai-model-list li { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 2px 4px; font-size: 12px; }
.ai-model-list .ai-empty { color: var(--muted); }
.ai-cli-status { margin: 0; padding-left: 18px; font-size: 12px; }
.ai-cli-status .is-missing { color: var(--muted); }
.ai-warn { color: #9f2637; font-size: 11px; }
.ai-note { color: var(--muted); font-size: 11px; margin: 0; }
.ai-settings-actions { display: flex; justify-content: flex-end; gap: 8px; }
.ai-advanced summary { cursor: pointer; font-size: 12px; color: var(--muted); }
.ai-advanced[open] { display: grid; gap: 8px; }
```

- [ ] **Step 6: 菜单描述** `main.js` 第 174 行，把 `description: '选择默认 agent 和超时时间'` 改为：

```js
description: '管理模型服务商、默认模型和超时时间'
```

Run: `grep -rn "选择默认 agent 和超时时间" tests src main.js`
Expected: 无输出（若有测试断言旧文案，同步改为新文案）。

- [ ] **Step 7: 运行确认通过**

Run: `node tests/verify-ai-editor-wiring.js && npm test`
Expected: `编辑器 AI 接线检查通过`，全部通过。

- [ ] **Step 8: 提交**

```bash
git add src/index.html src/editor.css src/editor.js main.js tests/verify-ai-editor-wiring.js
git commit -m "feat: 编辑器接入 AI 设置对话框" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Electron 端到端验证

**Files:**
- Create: `tests/fixtures/fake-openai-server.js`
- Create: `tests/electron/verify-ai-provider-flow.js`
- Modify: `tests/electron/verify-ai-flow.js`（第 45 行）

**Interfaces:**
- Consumes: 全部前序任务。`fake-openai-server.js` 导出 `start() → Promise<{ url, requests: [{ method, url, headers, body }], close() }>`。

- [ ] **Step 1: 更新既有 Electron 测试** `tests/electron/verify-ai-flow.js` 第 45 行：

```js
  await waitFor('agent 就绪', () => run('document.querySelector("#ai-agent").value === "cli:claude"'));
```

- [ ] **Step 2: 写假服务** `tests/fixtures/fake-openai-server.js`

```js
'use strict';
/* 假 OpenAI 兼容服务：/v1/models 返回模型列表；/v1/chat/completions 以 SSE 返回把 r1 改成圆角的补丁。
 * Authorization 不是 Bearer sk-live-test 时返回 401。 */
const http = require('http');
module.exports = function start() {
  const requests = [];
  const server = http.createServer(function (req, res) {
    let body = '';
    req.on('data', function (chunk) { body += chunk; });
    req.on('end', function () {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: body });
      if (req.headers.authorization !== 'Bearer sk-live-test') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const result = JSON.stringify({ message: '已改为圆角', patches: [{ op: 'style', ref: 'r1', value: null, css: [{ property: 'border-radius', value: '12px' }], name: null, groups: null }] });
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        [result.slice(0, 20), result.slice(20)].forEach(function (piece) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n');
        });
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      resolve({ url: 'http://127.0.0.1:' + server.address().port + '/v1', requests: requests, close: function () { server.close(); } });
    });
  });
};
```

- [ ] **Step 3: 写 Electron 测试** `tests/electron/verify-ai-provider-flow.js`

```js
'use strict';
/* Electron 端到端：在 AI 设置对话框中添加服务商、拉取模型，经真实 net.fetch 直连本地假服务完成预览与应用；Key 错误时显示提示。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const startFakeOpenAI = require('../fixtures/fake-openai-server');
const root = path.resolve(__dirname, '../..');
const tmp = path.join(root, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tmp, 'ai-provider-electron-'));
const prototype = path.join(workDir, 'prototype.html');
fs.writeFileSync(prototype, '<!doctype html><html><head><style>#btn{padding:8px}</style></head><body><button id="btn">提交</button></body></html>');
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
  const fake = await startFakeOpenAI();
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

  // 在设置对话框中添加服务商：先用错误的 Key 拉取，看到提示后改用正确的 Key。
  await run('document.querySelector("#ai-settings-toggle").click()');
  await waitFor('设置对话框', () => run('!document.querySelector("#ai-settings-mask").hidden'));
  await run(`(function () {
    document.querySelector('#ai-preset').value = 'custom-openai';
    document.querySelector('#ai-provider-add').click();
    document.querySelector('#ai-provider-name').value = '本地假服务';
    document.querySelector('#ai-provider-url').value = ${JSON.stringify(fake.url)};
    document.querySelector('#ai-provider-key').value = 'sk-wrong-key';
    document.querySelector('#ai-models-fetch').click();
  })()`);
  await waitFor('Key 错误提示', () => run('/API Key 无效或无权限/.test(document.querySelector("#ai-settings-msg").textContent)'));
  await run(`(function () { document.querySelector('#ai-provider-key').value = 'sk-live-test'; document.querySelector('#ai-models-fetch').click(); })()`);
  await waitFor('拉取到模型', () => run('!!document.querySelector(\'#ai-models-list input[data-model="fake-model"]\')'));
  await run(`(function () {
    var box = document.querySelector('#ai-models-list input[data-model="fake-model"]');
    box.checked = true; box.dispatchEvent(new Event('change'));
    document.querySelector('#ai-provider-save').click();
  })()`);
  await waitFor('保存服务商', () => run('/已保存/.test(document.querySelector("#ai-settings-msg").textContent)'));
  assert.ok(!fs.readFileSync(path.join(workDir, 'ai-settings.json'), 'utf8').includes('sk-live-test'), '设置文件里没有明文 Key');
  await run('document.querySelector("#ai-settings-close").click()');
  await waitFor('关闭对话框', () => run('document.querySelector("#ai-settings-mask").hidden'));

  // 选中服务商模型并发送，经 net.fetch 拿到流式结果后预览、应用。
  await waitFor('模型下拉刷新', () => run('!!document.querySelector(\'#ai-agent option[value$=":fake-model"]\')'));
  await run(`(function () {
    var s = document.querySelector('#ai-agent');
    s.value = s.querySelector('option[value$=":fake-model"]').value;
    s.dispatchEvent(new Event('change'));
    var i = document.querySelector('#ai-input'); i.value = '改成圆角';
    document.querySelector('#ai-send').click();
  })()`);
  await waitFor('AI 预览', async () => await radius() === '12px' && await run('!document.querySelector("#ai-apply").hidden'));
  const chat = fake.requests.filter(r => r.url === '/v1/chat/completions').at(-1);
  assert.strictEqual(JSON.parse(chat.body).model, 'fake-model');
  assert.strictEqual(JSON.parse(chat.body).stream, true);
  await run('document.querySelector("#ai-apply").click()');
  await waitFor('应用完成', () => run('document.querySelector("#ai-pending").hidden'));
  assert.strictEqual(await radius(), '12px');

  // 新会话后改用错误的 Key，请求失败时显示明确提示。
  await run('document.querySelector("#ai-new-session").click()');
  await waitFor('新会话', () => run('document.querySelector("#ai-log").textContent === ""'));
  const resaved = await run(`window.pe.ai.getSettings().then(function (s) {
    var p = s.providers[0];
    return window.pe.ai.saveProvider({ id: p.id, name: p.name, protocol: p.protocol, baseUrl: p.baseUrl, models: p.models, params: p.params }, 'sk-wrong-key');
  })`);
  assert.strictEqual(resaved.ok, true, resaved.error);
  await run(`(function () { var i = document.querySelector('#ai-input'); i.value = '再改一次'; document.querySelector('#ai-send').click(); })()`);
  await waitFor('Key 无效提示', () => run('/API Key 无效或无权限，请在「AI 助手设置」中检查「本地假服务」/.test(document.querySelector("#ai-log").textContent)'));
  fake.close();
  console.log('AI 直连服务商的 Electron 流程通过');
  app.exit(0);
}).catch(function (error) { console.error(error.stack || error); app.exit(1); });
```

- [ ] **Step 4: 运行 Electron 测试**

Run: `node tests/run-all.js live`
Expected: 包括 `verify-ai-flow.js` 与 `verify-ai-provider-flow.js` 在内全部通过，输出中有 `AI 直连服务商的 Electron 流程通过`。只想单独跑新测试时：`npx electron tests/electron/verify-ai-provider-flow.js`（确保环境变量里没有 `ELECTRON_RUN_AS_NODE`）。

- [ ] **Step 5: 全量离线测试**

Run: `npm test`
Expected: 全部通过。

- [ ] **Step 6: 提交**

```bash
git add tests/fixtures/fake-openai-server.js tests/electron/verify-ai-provider-flow.js tests/electron/verify-ai-flow.js
git commit -m "test: 添加直连模型服务商的 Electron 端到端测试" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Spec 覆盖对照

| 规格条目 | 任务 |
| --- | --- |
| 目标 1：自定义服务商、拉取模型、手动添加、测试连接 | 4、5、6、8 |
| 目标 2：服务商预设 | 8 |
| 目标 3：流式进度 | 4（进度节流与字数）、7（面板显示） |
| 目标 4：新会话 | 7 |
| 目标 5：请求参数可调 | 5（校验）、4（请求构造）、8（界面） |
| 第 3 节：v2 设置、迁移、校验、Key 加密与脱敏 | 5 |
| 第 4 节：IPC 接口 | 6 |
| 第 5 节：地址、请求头、降级、流式、模型列表、测试连接、错误分类、日志不含 Key | 2、3、4、6 |
| 第 6 节：统一请求生命周期 | 6 |
| 第 7.1 节：设置对话框（含 http 明文提示、未保存询问、Esc） | 8、9 |
| 第 7.3 节：AI 页签分组下拉、无可用项、移除超时框 | 7 |
| 第 7.4 节：隐私提示 | 6 |
| 第 8 节：`parseResult` 放宽 | 1 |
| 第 9 节：测试 | 各任务 + 10 |
