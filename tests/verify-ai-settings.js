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
// 9. Base URL 中的空 ? 与 # 也必须拒绝（否则拼接 /chat/completions 时会得到 …/v1?/chat/completions）。
assert.notStrictEqual(createStore.validBaseUrl('https://x.com/v1?'), '', '空 ? 必须拒绝');
assert.notStrictEqual(createStore.validBaseUrl('https://x.com/v1#'), '', '空 # 必须拒绝');
assert.match(createStore.validBaseUrl('https://x.com/v1?'), /查询/);
assert.strictEqual(createStore.validBaseUrl('https://x.com/v1'), '', '正常地址仍然允许');
assert.strictEqual(store.saveProvider(Object.assign({}, provider, { baseUrl: 'https://x.com/v1?' })).ok, false, '保存时也拒绝空 ?');

// 10. 疑似密钥的请求头名被拒绝；常用的非密钥请求头仍然允许。
assert.match(createStore.normalizeParams({ headers: [{ name: 'X-Api-Token', value: 'abc' }] }).error, /API Key/);
['HTTP-Referer', 'X-Title', 'anthropic-beta', 'OpenAI-Organization', 'User-Agent'].forEach(function (name) {
  assert.ok(createStore.normalizeParams({ headers: [{ name: name, value: 'v' }] }).params, name + ' 应当允许');
});

// 11. 系统报告可加密，但加密调用抛错：退回会话内存，不把异常抛给调用方。
dir = tempDir();
const throwing = Object.assign(fakeSafe(true), { encryptString: () => { throw new Error('boom'); } });
store = make(dir, throwing);
saved = store.saveProvider(provider, 'sk-throw-key-0002');
assert.strictEqual(saved.ok, true, saved.error);
assert.match(saved.warning, /只在本次运行有效/);
assert.strictEqual(store.getKey(saved.provider.id), 'sk-throw-key-0002', '会话内可用');
assert.ok(!fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8').includes('sk-throw-key'), '文件里没有明文 Key');
console.log('AI 设置存储检查通过');
