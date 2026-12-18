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
      const hit = events.find(e => e.requestId === id && e.type !== 'progress' && e.type !== 'delta');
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
  // 请求延后到回复之后才发起；等它真正发出后再取消，保证测的是中止进行中的请求。
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target, mode: 'edit', prompt: 'x' })).code, 'busy');
  assert.deepStrictEqual(await s.handlers['ai-cancel']('trusted', { requestId: run.requestId }), { ok: true });
  assert.strictEqual(pending.signal.aborted, true);
  await new Promise(r => setTimeout(r, 30));
  assert.deepStrictEqual(s.events.filter(e => e.requestId === run.requestId && e.type !== 'progress' && e.type !== 'delta').map(e => e.code), ['cancelled']);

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

  // 已保存的 Key 只发往同一来源（协议 + 主机 + 端口）：同来源换路径照常带 Key；换来源又没填新 Key 时直接报错，不发请求。
  fetchImpl = async () => new Response(JSON.stringify({ data: [{ id: 'a' }] }), { status: 200 });
  const sameOrigin = Object.assign({}, draft, { baseUrl: 'https://api.example.com/other/path' });
  assert.strictEqual((await s.handlers['ai-fetch-models']('trusted', { providerId: id, draft: sameOrigin })).ok, true);
  assert.strictEqual(fetchCalls.at(-1).init.headers.Authorization, 'Bearer sk-secret-0001', '同来源使用已保存的 Key');
  const ORIGIN_ERROR = { ok: false, code: 'invalid', error: 'Base URL 已更改，请重新填写 API Key' };
  for (const baseUrl of ['https://evil.example.org/v1', 'https://api.example.com:8443/v1', 'http://api.example.com/v1']) {
    const otherDraft = Object.assign({}, draft, { baseUrl });
    const calledBefore = fetchCalls.length;
    assert.deepStrictEqual(await s.handlers['ai-fetch-models']('trusted', { providerId: id, draft: otherDraft }), ORIGIN_ERROR, baseUrl);
    assert.deepStrictEqual(await s.handlers['ai-test-provider']('trusted', { providerId: id, draft: otherDraft, model: 'm1' }), ORIGIN_ERROR, baseUrl);
    assert.strictEqual(fetchCalls.length, calledBefore, '没有任何请求发出：' + baseUrl);
  }
  // 新输入的 Key 优先，可以发往新地址；没有已保存 Key 的服务商换地址不受限制。
  await s.handlers['ai-fetch-models']('trusted', { providerId: id, draft: Object.assign({}, draft, { baseUrl: 'https://other.example.net/v1' }), apiKey: 'sk-typed-0009' });
  assert.strictEqual(fetchCalls.at(-1).url.startsWith('https://other.example.net/'), true);
  assert.strictEqual(fetchCalls.at(-1).init.headers.Authorization, 'Bearer sk-typed-0009');
  const keyless = await s.handlers['ai-save-provider']('trusted', { provider: { name: 'Local', protocol: 'openai', baseUrl: 'http://localhost:11434/v1', models: [], params: {} } });
  const callsBeforeLocal = fetchCalls.length;
  assert.strictEqual((await s.handlers['ai-fetch-models']('trusted', { providerId: keyless.provider.id, draft: Object.assign({}, draft, { baseUrl: 'http://192.168.1.5:11434/v1' }) })).ok, true);
  assert.strictEqual(fetchCalls.length, callsBeforeLocal + 1);
  assert.strictEqual(fetchCalls.at(-1).init.headers.Authorization, undefined, '没有 Key 时不带 Authorization');

  // 删除服务商后无法再运行。
  assert.strictEqual((await s.handlers['ai-delete-provider']('trusted', { id })).ok, true);
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target, mode: 'edit', prompt: 'x' })).code, 'agent');
  // 回复先于任何事件：同步抛错的 fetch 只产生一个终态事件，结束后 active 清空；回复前取消不发起请求。
  {
    const seq = [], handlers2 = {}, logs2 = [];
    let fetchMode = 'throw', fetchCount = 0;
    require('../ai-service')({ handle(name, fn) { handlers2[name] = fn; }, on() {} }, {
      app: { getPath: () => dir }, log: m => logs2.push(m), safeStorage,
      getWindow: () => ({ isDestroyed: () => false, webContents: { send: (channel, event) => seq.push(event) } }),
      isTrustedSender: e => e === 'trusted',
      fetch: () => { fetchCount++; if (fetchMode === 'throw') throw new TypeError('同步失败'); return new Promise(() => {}); },
      dialog: { showMessageBox: async () => ({ response: 1 }) } });
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const saved2 = await handlers2['ai-save-provider']('trusted', { provider: { name: 'SyncFail', protocol: 'openai', baseUrl: 'https://api.example.com/v1',
      models: [{ id: 'm2', enabled: true }], params: {} }, apiKey: 'sk-sync-0003' });
    assert.strictEqual(saved2.ok, true, saved2.error);
    const target2 = { type: 'provider', providerId: saved2.provider.id, model: 'm2' };

    const reply = await handlers2['ai-run']('trusted', { target: target2, mode: 'edit', prompt: 'x' });
    seq.push('reply');
    assert.strictEqual(reply.ok, true, reply.error);
    await sleep(50);
    assert.strictEqual(seq[0], 'reply', 'ai-run 的回复必须先于任何事件');
    const terminal = seq.filter(e => typeof e === 'object' && e.requestId === reply.requestId && e.type !== 'progress' && e.type !== 'delta');
    assert.deepStrictEqual(terminal.map(e => [e.type, e.code]), [['error', 'network']], '只发一个终态事件');
    assert.ok(!JSON.stringify(seq).includes('sk-sync-0003'), '事件不含 Key');

    // 终态后 active 已清空：下一次运行不会报 busy。
    seq.length = 0;
    const again = await handlers2['ai-run']('trusted', { target: target2, mode: 'edit', prompt: 'x' });
    assert.strictEqual(again.ok, true, again.code + ' ' + again.error);
    await sleep(50);
    assert.strictEqual(seq.filter(e => typeof e === 'object' && e.type !== 'progress' && e.type !== 'delta').length, 1, '第二次运行也只有一个终态');

    // 回复前取消：延后启动时发现已结束，不发起请求，只发一次 cancelled。
    fetchMode = 'hang';
    const before = fetchCount;
    seq.length = 0;
    const third = await handlers2['ai-run']('trusted', { target: target2, mode: 'edit', prompt: 'x' });
    assert.deepStrictEqual(await handlers2['ai-cancel']('trusted', { requestId: third.requestId }), { ok: true });
    await sleep(50);
    assert.strictEqual(fetchCount, before, '回复前取消不发起请求');
    assert.deepStrictEqual(seq.filter(e => typeof e === 'object' && e.requestId === third.requestId && e.type !== 'progress' && e.type !== 'delta').map(e => e.code), ['cancelled']);
  }
  console.log('AI 服务商主进程服务检查通过');
})().catch(e => { console.error(e); process.exit(1); });
