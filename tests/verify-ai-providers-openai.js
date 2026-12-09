'use strict';
/* OpenAI 兼容协议：地址规范化、请求构造、SSE 分帧、流式与非流式解析、模型列表。 */
const assert = require('assert');
const { createSseParser, formatCount, mergeHeaders } = require('../ai-providers/common');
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

// 请求头名不区分大小写：用户头与协议头同名（忽略大小写）时以协议头为准，其它用户头保留。
assert.deepStrictEqual(mergeHeaders([{ name: 'authorization', value: 'Bearer evil' }, { name: 'content-type', value: 'text/plain' }, { name: 'HTTP-Referer', value: 'https://a.b' }],
  { Authorization: 'Bearer k', 'Content-Type': 'application/json' }),
  { 'HTTP-Referer': 'https://a.b', Authorization: 'Bearer k', 'Content-Type': 'application/json' });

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
// 流内错误：end() 必须返回 feed() 报告的同一个错误，不能返回空的成功结果。
const failedStream = openai.createStream();
const fed = failedStream.feed(JSON.stringify({ error: { message: '额度不足' } }));
assert.deepStrictEqual(failedStream.end().error, fed.error);

// 非流式解析。
assert.deepStrictEqual(openai.parseResponse({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] }), { data: '{}' });
assert.strictEqual(openai.parseResponse({ choices: [{ message: { content: '{' }, finish_reason: 'length' }] }).error.code, 'truncated');
assert.strictEqual(openai.parseResponse({ error: { message: 'bad' } }).error.message, 'bad');
assert.strictEqual(openai.parseResponse({}).error.code, 'agent');
console.log('OpenAI 兼容协议检查通过');
