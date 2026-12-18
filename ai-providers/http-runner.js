'use strict';
/* 直连服务商：发请求、取消、流式读取、结构化输出降级与错误分类。fetch 由调用方注入（主进程传 net.fetch）。
 * Key 只放进请求头，不写日志，也不出现在返回的错误信息里。 */
const { createSseParser, formatCount } = require('./common');
const PROTOCOLS = { openai: require('./openai'), anthropic: require('./anthropic') };
const MAX_CHARS = 4 * 1024 * 1024;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]'];
const FALLBACK = /response_format|json_schema|json_object|structured|tool/i;
const LEVEL_NAMES = { json_object: 'JSON 模式', off: '提示词约束' };
const EMPTY = '服务商返回了空结果';
const INTERRUPTED = '响应流在结束前中断，结果不完整，请重试';

// 流正常结束的标记：OpenAI 的 [DONE] 或 finish_reason，Anthropic 的 message_stop。缺少它说明流被中途断开。
function isTerminal(raw) {
  if (raw === '[DONE]') return true;
  let event;
  try { event = JSON.parse(raw); } catch (e) { return false; }
  if (!event || typeof event !== 'object') return false;
  if (event.type === 'message_stop') return true;
  const choice = Array.isArray(event.choices) ? event.choices[0] : null;
  return !!(choice && choice.finish_reason);
}
// 脱敏只作用于会展示给用户的文字：进度文本与错误信息。成功结果原样返回，避免改写正常数据。
function scrubText(text, key) { return key && typeof text === 'string' ? text.split(key).join('***') : text; }
function cleanEvent(event, key) {
  if (event.type === 'progress') return Object.assign({}, event, { text: scrubText(event.text, key) });
  if (event.type === 'delta') return Object.assign({}, event, { text: scrubText(event.text, key) });
  if (event.type === 'error') return Object.assign({}, event, { message: scrubText(event.message, key) });
  return event;
}
function cleanResult(result, key) {
  return result.ok ? result : Object.assign({}, result, { error: scrubText(result.error, key) });
}

// 先对完整文本脱敏，再截断：否则 Key 恰好跨过截断边界时，会留下 Key 的前几位。
function detailOf(text, key) {
  try {
    const json = JSON.parse(text);
    const value = json && json.error ? (json.error.message || json.error) : json && json.message;
    if (typeof value === 'string') return scrubText(value, key).slice(0, 300);
  } catch (e) { /* 不是 JSON 时用原文。 */ }
  return scrubText(String(text || '').trim(), key).slice(0, 300);
}
function withDetail(text, detail) { return detail ? text + '：' + detail : text; }
function classifyStatus(status, bodyText, name, key) {
  const detail = detailOf(bodyText, key);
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
  async function readStream(response, proto, label, progress, onDelta) {
    const parser = createSseParser(), stream = proto.createStream();
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let done = false;
    function handle(items) {
      for (const raw of items) {
        const step = stream.feed(raw);
        if (step.error) return step.error;
        if (typeof stream.takeDeltas === 'function') stream.takeDeltas().forEach(function (delta) { onDelta(delta.channel, delta.text); });
        if (isTerminal(raw)) done = true;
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
    if (!done) return { type: 'error', code: 'agent', message: INTERRUPTED };
    const end = stream.end();
    if (end.error) return Object.assign({ type: 'error' }, end.error);
    return end.data == null || end.data === '' ? { type: 'error', code: 'agent', message: EMPTY } : { type: 'result', data: end.data };
  }
  async function readJson(response, proto, key) {
    const text = await textOf(response);
    if (text.length > MAX_CHARS) return { type: 'error', code: 'too-large', message: '响应过大，已中止' };
    let json;
    try { json = JSON.parse(text); } catch (e) { return { type: 'error', code: 'agent', message: '服务商返回的不是 JSON：' + scrubText(text, key).slice(0, 200) }; }
    const out = proto.parseResponse(json);
    if (out.error) return Object.assign({ type: 'error' }, out.error);
    return out.data == null || out.data === '' ? { type: 'error', code: 'agent', message: EMPTY } : { type: 'result', data: out.data };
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
    function emit(event) { if (!controller.signal.aborted) options.onEvent(cleanEvent(event, options.key)); }
    function progress(text, force) {
      const t = now();
      if (!force && t - lastProgress < 250) return;
      lastProgress = t;
      emit({ type: 'progress', text: text });
    }
    async function attempt() {
      for (let i = 0; i < levels.length; i++) {
        const spec = proto.buildChat({ baseUrl: provider.baseUrl, key: options.key, model: options.model, prompt: options.prompt,
          schema: options.schema, level: levels[i], params: provider.params, stream: provider.params.stream, images: options.images });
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
          return Object.assign({ type: 'error' }, classifyStatus(response.status, body, provider.name, options.key));
        }
        if (auto) levelCache.set(cacheKey, levels[i]);
        const onDelta = function (channel, text) { emit({ type: 'delta', channel: channel, text: text }); };
        return provider.params.stream && response.body ? readStream(response, proto, label, progress, onDelta) : readJson(response, proto, options.key);
      }
      return { type: 'error', code: 'agent', message: '服务商拒绝了所有输出格式' };
    }
    progress(label + ' 请求中', true);
    attempt().then(emit, function (e) { emit({ type: 'error', code: 'agent', message: String((e && e.message) || e) }); });
    return { cancel: function () { controller.abort(); } };
  }

  async function listModels(input) { return cleanResult(await fetchModels(input), input.key); }
  async function fetchModels(input) {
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
        if (!response.ok) return failFrom(classifyStatus(response.status, text, input.name, input.key));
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

  async function testProvider(input) { return cleanResult(await fetchTest(input), input.key); }
  async function fetchTest(input) {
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
      if (!response.ok) return failFrom(classifyStatus(response.status, await textOf(response), input.name, input.key));
      const out = await readJson(response, proto, input.key);
      if (controller.signal.aborted) return fail('timeout', '测试连接超时');
      if (out.type === 'error') return fail(out.code, out.message);
      return { ok: true, latencyMs: now() - started, reply: scrubText(typeof out.data === 'string' ? out.data : JSON.stringify(out.data), input.key).slice(0, 50) };
    } finally { clearTimeout(timer); }
  }

  return { chat: chat, listModels: listModels, testProvider: testProvider };
};
