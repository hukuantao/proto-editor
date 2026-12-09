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
// 偏离 brief：流内错误保留，与 OpenAI 一致；feed 返回的错误在 end() 中也必须返回，不能当作空的成功结果。
const failed = anthropic.createStream();
const failedFeed = failed.feed(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: '过载' } }));
failed.feed(JSON.stringify({ type: 'message_stop' }));
assert.deepStrictEqual(failed.end(), failedFeed, '流内错误在 end() 中保留');
assert.deepStrictEqual(failed.end(), { error: { code: 'agent', message: '过载' } });

assert.deepStrictEqual(anthropic.parseResponse({ content: [{ type: 'text', text: '先说明' }, { type: 'tool_use', input: { message: 'ok', patches: [] } }], stop_reason: 'tool_use' }),
  { data: { message: 'ok', patches: [] } });
assert.deepStrictEqual(anthropic.parseResponse({ content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' }), { data: 'OK' });
assert.strictEqual(anthropic.parseResponse({ content: [], stop_reason: 'max_tokens' }).error.code, 'truncated');
assert.strictEqual(anthropic.parseResponse({ type: 'error', error: { message: 'bad' } }).error.message, 'bad');
console.log('Anthropic 协议检查通过');
