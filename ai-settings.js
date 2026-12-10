'use strict';
/* AI 设置存储：目录兜底读写、v1→v2 迁移、校验、API Key 加解密与给渲染层的脱敏视图。
 * Key 明文只出现在主进程内存中：写入文件前用 safeStorage 加密；系统不支持加密时只保存在内存里。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isValidModel } = require('./src/ai-protocol');

const STRUCTURED = ['auto', 'json_schema', 'json_object', 'off'];
const FORBIDDEN_HEADERS = ['host', 'content-length', 'content-type', 'connection', 'transfer-encoding', 'cookie', 'authorization', 'x-api-key', 'api-key'];
const CONTROL = /[\u0000-\u001f\u007f]/;
// 头名疑似携带密钥（如 X-Api-Token）也拒绝，避免密钥明文写入设置文件或返回渲染层。
const SECRET_HEADER = /auth|token|secret|key|password|credential|signature|cookie/i;
const MAX_PROVIDERS = 50, MAX_MODELS = 2000;

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function has(obj, key) { return !!obj && Object.prototype.hasOwnProperty.call(obj, key); }
function validTimeout(value) { return Number.isInteger(value) && value >= 1000 && value <= 3600000; }
function validKey(key) { return typeof key === 'string' && key.length >= 1 && key.length <= 1000 && !/[\s\u0000-\u001f\u007f]/.test(key); }

function validBaseUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) return 'Base URL 不能为空且不超过 500 个字符';
  // 空的 ? 与 # 也要拒绝：URL 解析后查询串为空，拼接路径时会得到 …/v1?/chat/completions。
  if (/[?#]/.test(value.trim())) return 'Base URL 不能包含查询参数或 #';
  let url;
  try { url = new URL(value.trim()); } catch (e) { return 'Base URL 不是有效的网址'; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Base URL 只支持 http 或 https';
  if (url.username || url.password) return 'Base URL 不能包含用户名或密码';
  if (url.search || url.hash) return 'Base URL 不能包含查询参数或 #';
  return '';
}
// 两个 Base URL 的来源（协议 + 主机 + 端口）是否相同；解析失败一律视为不同。已保存的 Key 只允许发往同一来源。
function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin; } catch (e) { return false; }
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
    if (FORBIDDEN_HEADERS.indexOf(name.toLowerCase()) >= 0 || SECRET_HEADER.test(name)) return { error: '不能自定义请求头 ' + name + '（密钥请填在 API Key 中）' };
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
  // models：本机 CLI agent 的模型偏好 { agentId: 模型名 }，空串或缺省表示 CLI 默认模型；与服务商的模型列表无关。
  const DEFAULTS = { version: 2, defaultTarget: { type: 'cli', id: cliIds[0] }, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false, models: {}, providers: [] };
  let memory = null;

  function encryption() { try { return !!(safe && safe.isEncryptionAvailable()); } catch (e) { return false; } }
  // 加密失败（包括 safeStorage 抛错）时返回空串，由调用方退回会话内存，不把异常抛给 IPC。
  function encryptKey(key) {
    if (!encryption()) return '';
    try { return safe.encryptString(key).toString('base64'); } catch (e) { return ''; }
  }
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
  // 只接受普通对象，键为已知 agent，值为合法模型名。
  function validModels(value) {
    const proto = value && typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
    return (proto === Object.prototype || proto === null) && Object.keys(value).every(function (id) {
      return cliIds.indexOf(id) >= 0 && isValidModel(value[id]);
    });
  }
  function validGeneral(value) {
    return validTimeout(value.timeoutMs) && validTimeout(value.wholePageTimeoutMs) && typeof value.privacyAcknowledged === 'boolean';
  }
  // v1 只有 defaultAgent；其余字段沿用（包括新建原型分支在 v1 文件里写入的 models）。
  function migrate(raw) {
    if (raw.version === 2) return raw;
    return { version: 2, defaultTarget: cliIds.indexOf(raw.defaultAgent) >= 0 ? { type: 'cli', id: raw.defaultAgent } : clone(DEFAULTS.defaultTarget),
      timeoutMs: has(raw, 'timeoutMs') ? raw.timeoutMs : DEFAULTS.timeoutMs,
      wholePageTimeoutMs: has(raw, 'wholePageTimeoutMs') ? raw.wholePageTimeoutMs : DEFAULTS.wholePageTimeoutMs,
      privacyAcknowledged: has(raw, 'privacyAcknowledged') ? raw.privacyAcknowledged : false,
      models: has(raw, 'models') ? raw.models : {}, providers: [] };
  }
  function sanitize(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const value = migrate(raw);
    // 单个常规字段无效时只让该字段回退默认值并写日志，不丢弃整个文件，否则其中的服务商会在下次保存时被覆盖掉。
    function general(key, valid) {
      if (valid(value[key])) return value[key];
      log('AI 设置项 ' + key + ' 无效，已恢复默认值');
      return DEFAULTS[key];
    }
    const timeoutMs = general('timeoutMs', validTimeout);
    const wholePageTimeoutMs = general('wholePageTimeoutMs', validTimeout);
    const privacyAcknowledged = general('privacyAcknowledged', function (v) { return typeof v === 'boolean'; });
    // 合并前写出的 v2 文件没有 models，静默取默认值；有但无效时同样回退并写日志。
    const models = has(value, 'models') ? clone(general('models', validModels)) : {};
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
    const targetOk = target !== undefined && validTarget(target, providers);
    if (!targetOk && value.defaultTarget != null) log('AI 设置项 defaultTarget 无效或指向已不存在的模型，已重置为未设置');
    return { version: 2, defaultTarget: targetOk ? target : null,
      timeoutMs: timeoutMs, wholePageTimeoutMs: wholePageTimeoutMs, privacyAcknowledged: privacyAcknowledged, models: models, providers: providers };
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
  // 原子写入：先写同目录下的临时文件，再改名覆盖目标，写到一半出错时原文件保持不变。
  function write(next) {
    const list = paths();
    let error = '';
    for (let i = 0; i < list.length; i++) {
      const temp = list[i] + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
      try {
        fs.mkdirSync(path.dirname(list[i]), { recursive: true });
        fs.writeFileSync(temp, JSON.stringify(next, null, 2), 'utf8');
        fs.renameSync(temp, list[i]);
        memory = clone(next);
        return '';
      } catch (e) {
        error = String(e.message || e);
        try { fs.rmSync(temp, { force: true }); } catch (ignored) { /* 临时文件清理失败不影响提示。 */ }
      }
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
      privacyAcknowledged: value.privacyAcknowledged, models: clone(value.models), keyStorage: encryption() ? 'encrypted' : 'session', providers: value.providers.map(viewProvider) };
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
    if (has(partial, 'models')) {
      if (!validModels(partial.models)) return { ok: false, error: 'AI 设置无效：本机 agent 的模型名称无效' };
      next.models = clone(partial.models);
    }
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
    // 已保存 Key 的服务商换了 Base URL 的来源时，必须重新填写 Key，旧 Key 不会跟着发往新地址；此时不改动任何内容。
    if (previous && apiKey === undefined && (previous.apiKey || sessionKeys.has(previous.id)) && !sameOrigin(previous.baseUrl, normalized.provider.baseUrl)) {
      return { ok: false, error: 'Base URL 已更改，请重新填写 API Key（旧 Key 不会用于新地址）' };
    }
    const provider = Object.assign({ id: previous ? previous.id : newId(current.providers) }, normalized.provider);
    const warnings = [];
    if (apiKey === undefined) {
      if (previous && previous.apiKey) provider.apiKey = previous.apiKey;
    } else if (apiKey === null) {
      sessionKeys.delete(provider.id);
    } else {
      const key = typeof apiKey === 'string' ? apiKey.trim() : '';
      if (!validKey(key)) return { ok: false, error: 'API Key 需为 1–1000 个字符且不含空白' };
      const encrypted = encryptKey(key);
      if (encrypted) { provider.apiKey = { encrypted: encrypted }; sessionKeys.delete(provider.id); }
      else { sessionKeys.set(provider.id, key); warnings.push(encryption() ? 'API Key 加密失败，只在本次运行有效' : '系统不支持加密存储，API Key 只在本次运行有效'); }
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
module.exports.sameOrigin = sameOrigin;
module.exports.normalizeParams = normalizeParams;
