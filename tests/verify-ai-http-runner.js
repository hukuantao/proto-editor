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
      onEvent: e => { events.push(e); if (e.type !== 'progress' && e.type !== 'delta') resolve(events); } }, opts));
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
  assert.deepStrictEqual(events.filter(e => e.type === 'delta').map(e => e.channel + ':' + e.text),
    ['text:{"message":', 'text:"ok",', 'text:"patches":[]}'], '文本增量逐块转发，不被进度节流丢弃');
  assert.strictEqual(calls[0].url, 'https://api.example.com/v1/chat/completions');
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer sk-secret');
  assert.strictEqual(JSON.parse(calls[0].init.body).response_format.type, 'json_schema');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  // 1b. 思考过程：reasoning_content 转成 thinking 增量，且不进入最终结果文本。
  runner = createRunner({ fetch: async () => sse([
    'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: '先看' } }] }) + '\n\n',
    'data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: '样式' } }] }) + '\n\n',
    delta('{"message":"ok","patches":[]}'), 'data: [DONE]\n\n']) });
  events = await runChat(runner, { provider: provider() });
  assert.deepStrictEqual(events.filter(e => e.type === 'delta' && e.channel === 'thinking').map(e => e.text), ['先看', '样式']);
  assert.strictEqual(events.filter(e => e.type === 'delta' && e.channel === 'text').map(e => e.text).join(''), '{"message":"ok","patches":[]}');
  assert.deepStrictEqual(events.at(-1), { type: 'result', data: '{"message":"ok","patches":[]}' });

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

  // 11（新增）. 密钥脱敏：服务商报错回显 Key、网络错误含 Key、流内错误含 Key，都替换为 ***；测试连接与模型列表的错误信息同样处理。
  const r11a = await runChat(createRunner({ fetch: async () => json({ error: { message: 'bad key sk-secret' } }, 401) }), { provider: provider() });
  assert.strictEqual(r11a.at(-1).code, 'auth'); assert.ok(!r11a.at(-1).message.includes('sk-secret')); assert.ok(r11a.at(-1).message.includes('***'));
  const r11b = await runChat(createRunner({ fetch: async () => { throw new TypeError('connect ECONNREFUSED sk-secret'); } }), { provider: provider() });
  assert.ok(!r11b.at(-1).message.includes('sk-secret'));
  const r11c = await runChat(createRunner({ fetch: async () => sse(['data: ' + JSON.stringify({ error: { message: 'quota for sk-secret' } }) + '\n\n']) }), { provider: provider() });
  assert.strictEqual(r11c.at(-1).type, 'error'); assert.ok(!r11c.at(-1).message.includes('sk-secret'));
  const r11d = await createRunner({ fetch: async () => json({ error: { message: 'bad sk-secret' } }, 401) })
    .testProvider({ name: 'A', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', headers: [], key: 'sk-secret', model: 'c' });
  assert.strictEqual(r11d.ok, false); assert.ok(!r11d.error.includes('sk-secret')); assert.ok(r11d.error.includes('***'));
  const r11e = await createRunner({ fetch: async () => json({ error: { message: 'bad sk-secret' } }, 401) })
    .listModels({ name: 'A', protocol: 'openai', baseUrl: 'https://x.com/v1', headers: [], key: 'sk-secret' });
  assert.ok(!r11e.error.includes('sk-secret'));
  // 11（修复 1）. 只有进度与错误信息脱敏，成功结果原样返回：Key 为 none 时，结果中的 none 不被改写。
  const r11f = await runChat(createRunner({ fetch: async () => sse([delta('{"patches":[{"display":"none"}]}'), 'data: [DONE]\n\n']) }), { provider: provider(), key: 'none' });
  assert.deepStrictEqual(r11f.at(-1), { type: 'result', data: '{"patches":[{"display":"none"}]}' });
  const r11g = await runChat(createRunner({ fetch: async () => json({ content: [{ type: 'tool_use', name: 'submit_result', input: { display: 'none' } }] }) }), { provider: provider({ stream: false }, 'anthropic'), key: 'none' });
  assert.deepStrictEqual(r11g.at(-1), { type: 'result', data: { display: 'none' } });
  const r11h = await createRunner({ fetch: async () => json({ data: [{ id: 'none' }, { id: 'b' }], has_more: false }) })
    .listModels({ name: 'A', protocol: 'openai', baseUrl: 'https://x.com/v1', headers: [], key: 'none' });
  assert.deepStrictEqual(r11h, { ok: true, models: ['b', 'none'] });
  const r11i = await runChat(createRunner({ fetch: async () => json({ error: { message: 'no such model none' } }, 404) }), { provider: provider(), key: 'none' });
  assert.ok(!r11i.at(-1).message.includes('none'), '错误信息中的 Key 必须脱敏');

  // 12（新增）. 流中断或空结果不得当作成功：没有终止标记（[DONE]、finish_reason、message_stop）或没有正文都返回错误。
  const r12a = await runChat(createRunner({ fetch: async () => sse([delta('{"message":')]) }), { provider: provider() });
  assert.strictEqual(r12a.at(-1).type, 'error'); assert.strictEqual(r12a.at(-1).code, 'agent');
  const r12b = await runChat(createRunner({ fetch: async () => sse(['data: [DONE]\n\n']) }), { provider: provider() });
  assert.strictEqual(r12b.at(-1).type, 'error'); assert.match(r12b.at(-1).message, /空结果/);
  const r12c = await runChat(createRunner({ fetch: async () => sse(['event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"message":"ok"' } }) + '\n\n']) }),
    { provider: provider({}, 'anthropic') });
  assert.strictEqual(r12c.at(-1).type, 'error');
  const r12d = await runChat(createRunner({ fetch: async () => json({ choices: [{ message: { content: '' }, finish_reason: 'stop' }] }) }), { provider: provider({ stream: false }) });
  assert.strictEqual(r12d.at(-1).type, 'error'); assert.match(r12d.at(-1).message, /空结果/);
  // 服务商省略 [DONE]，但给出了 finish_reason：视为完整结束。
  const r12e = await runChat(createRunner({ fetch: async () => sse([delta('{}'), 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n']) }), { provider: provider() });
  assert.deepStrictEqual(r12e.at(-1), { type: 'result', data: '{}' });

  // 12（修复 2）. data 为 undefined 或 null 也视为空结果：非流式（tool_use 块无 input）与流式（工具入参为 null）都返回错误。
  const r12f = await runChat(createRunner({ fetch: async () => json({ content: [{ type: 'tool_use', name: 'submit_result' }] }) }), { provider: provider({ stream: false }, 'anthropic') });
  assert.deepStrictEqual(r12f.at(-1), { type: 'error', code: 'agent', message: '服务商返回了空结果' });
  const r12g = await runChat(createRunner({ fetch: async () => sse(['event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: 'null' } }) + '\n\n', 'data: {"type":"message_stop"}\n\n']) }), { provider: provider({}, 'anthropic') });
  assert.deepStrictEqual(r12g.at(-1), { type: 'error', code: 'agent', message: '服务商返回了空结果' });

  // 13（新增）. feed() 报错即停止（需求 4）：错误之后的内容不再处理，也不会变成成功结果。
  const r13 = await runChat(createRunner({ fetch: async () => sse([delta('{"a":'), 'data: ' + JSON.stringify({ error: { message: 'boom' } }) + '\n\n', delta('1}'), 'data: [DONE]\n\n']) }), { provider: provider() });
  assert.deepStrictEqual(r13.at(-1), { type: 'error', code: 'agent', message: 'boom' });

  // 14（新增）. 模型列表分页（需求 3）：has_more 为真但 last_id 为空时停止；永远有下一页时受 10 页上限约束。
  let pages = 0;
  runner = createRunner({ fetch: async () => { pages++; return json({ data: [{ id: 'm' + pages }], has_more: true, last_id: '' }); } });
  assert.deepStrictEqual(await runner.listModels({ name: 'A', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', headers: [], key: 'sk-secret' }), { ok: true, models: ['m1'] });
  assert.strictEqual(pages, 1);
  pages = 0;
  runner = createRunner({ fetch: async () => { pages++; return json({ data: [{ id: 'p' + pages }], has_more: true, last_id: 'x' + pages }); } });
  const capped = await runner.listModels({ name: 'A', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', headers: [], key: 'sk-secret' });
  assert.strictEqual(capped.ok, true); assert.strictEqual(pages, 10); assert.strictEqual(capped.models.length, 10);

  // 15（新增）. 先脱敏再截断：服务商回显的 Key 恰好跨过截断边界时，不能留下 Key 的前几位。
  const longKey = 'sk-secret-ABCDEFGH-1234';
  const noPrefix = (text, n) => { assert.ok(!text.includes(longKey.slice(0, n)), '不应含 Key 前 ' + n + ' 位：' + text.slice(-40)); assert.ok(text.includes('***'), '应含脱敏标记：' + text.slice(-40)); };
  // Key 从第 295 位开始：截断到 300 字时只剩前 5 位；从第 290 位开始则剩前 10 位（含前 8 位）。
  for (const [offset, kept] of [[295, 5], [290, 8]]) {
    // JSON 错误体的 error.message。
    let r = await runChat(createRunner({ fetch: async () => json({ error: { message: 'a'.repeat(offset) + longKey } }, 401) }), { provider: provider(), key: longKey });
    noPrefix(r.at(-1).message, kept);
    // 非 JSON 的错误体原文。
    r = await runChat(createRunner({ fetch: async () => new Response('b'.repeat(offset) + longKey, { status: 500 }) }), { provider: provider(), key: longKey });
    noPrefix(r.at(-1).message, kept);
    // 模型列表与测试连接的错误。
    const listed = await createRunner({ fetch: async () => json({ error: { message: 'c'.repeat(offset) + longKey } }, 403) })
      .listModels({ name: 'A', protocol: 'openai', baseUrl: 'https://x.com/v1', headers: [], key: longKey });
    noPrefix(listed.error, kept);
    const tested15 = await createRunner({ fetch: async () => json({ error: { message: 'd'.repeat(offset) + longKey } }, 429) })
      .testProvider({ name: 'A', protocol: 'openai', baseUrl: 'https://x.com/v1', headers: [], key: longKey, model: 'm' });
    noPrefix(tested15.error, kept);
  }
  // 非流式响应不是 JSON：只保留前 200 字，Key 从第 195 位开始。
  const notJson = await runChat(createRunner({ fetch: async () => new Response('e'.repeat(195) + longKey, { status: 200 }) }), { provider: provider({ stream: false }), key: longKey });
  assert.strictEqual(notJson.at(-1).type, 'error'); noPrefix(notJson.at(-1).message, 5);
  // 测试连接成功时的回复只取前 50 字：回显的 Key 跨过边界也不能留下前几位。
  const echoed = await createRunner({ fetch: async () => json({ choices: [{ message: { content: 'f'.repeat(45) + longKey }, finish_reason: 'stop' }] }) })
    .testProvider({ name: 'A', protocol: 'openai', baseUrl: 'https://x.com/v1', headers: [], key: longKey, model: 'm' });
  assert.strictEqual(echoed.ok, true); noPrefix(echoed.reply, 5);
  assert.strictEqual(echoed.reply.length <= 50, true, '回复仍截断到 50 字');

  console.log('直连运行器检查通过');
})().catch(e => { console.error(e); process.exit(1); });
