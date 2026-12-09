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
