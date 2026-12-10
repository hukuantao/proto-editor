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
  privacyAcknowledged: false, models: {}, keyStorage: 'encrypted', providers: [] });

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

// 12. 单个常规字段无效不能丢弃整个设置文件：该字段回退默认值并写日志，服务商保留；之后保存仍保留该服务商。
dir = tempDir();
const encKey = Buffer.from('enc:' + Buffer.from('sk-keep-key-0003').toString('hex')).toString('base64');
fs.writeFileSync(path.join(dir, 'ai-settings.json'), JSON.stringify({ version: 2, defaultTarget: null, timeoutMs: 7200000, wholePageTimeoutMs: 600000, privacyAcknowledged: 'yes',
  providers: [Object.assign({}, provider, { id: 'p-0000000b', baseUrl: 'https://api.deepseek.com', apiKey: { encrypted: encKey } })] }));
const logs12 = [];
store = createStore({ app: { getPath: () => dir }, dir: dir, cliIds: ['claude', 'codex'], safeStorage: fakeSafe(true), log: m => logs12.push(m) });
let view12 = store.view();
assert.strictEqual(view12.providers.length, 1, '一个常规字段无效，服务商仍然保留');
assert.strictEqual(view12.providers[0].id, 'p-0000000b');
assert.strictEqual(store.getKey('p-0000000b'), 'sk-keep-key-0003', '服务商的 Key 仍然可用');
assert.strictEqual(view12.timeoutMs, 240000, '无效的 timeoutMs 回退默认值');
assert.strictEqual(view12.privacyAcknowledged, false, '无效的 privacyAcknowledged 回退默认值');
assert.strictEqual(view12.wholePageTimeoutMs, 600000, '有效的字段保持原值');
assert.ok(logs12.some(m => /timeoutMs/.test(m)) && logs12.some(m => /privacyAcknowledged/.test(m)), '每个回退的字段都写一行日志：' + JSON.stringify(logs12));
assert.ok(!logs12.some(m => m.includes(encKey) || m.includes('sk-keep-key')), '日志不含 Key');
assert.strictEqual(store.saveGeneral({ privacyAcknowledged: true }).ok, true);
let onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8'));
assert.strictEqual(onDisk.providers.length, 1, '之后保存常规设置，文件仍含该服务商');
assert.strictEqual(onDisk.providers[0].id, 'p-0000000b');
assert.strictEqual(onDisk.timeoutMs, 240000); assert.strictEqual(onDisk.privacyAcknowledged, true);
assert.strictEqual(store.saveProvider(provider, 'sk-second-key-0004').ok, true);
onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8'));
assert.strictEqual(onDisk.providers.length, 2, '之后保存服务商，原有服务商仍在');
assert.ok(onDisk.providers.some(p => p.id === 'p-0000000b'));
// 重新加载后也一致。
assert.strictEqual(make(dir, fakeSafe(true)).view().providers.length, 2);

// 13. 原子写入：写临时文件再改名覆盖。改名失败（模拟写到一半出错）时原文件保持原样，不留临时文件。
dir = tempDir();
store = make(dir, fakeSafe(true));
store.saveProvider(provider, 'sk-atomic-key-0005');
const target13 = path.join(dir, 'ai-settings.json');
const before13 = fs.readFileSync(target13, 'utf8');
const realRename = fs.renameSync;
fs.renameSync = () => { throw new Error('模拟改名失败'); };
let failed13;
try { failed13 = store.saveGeneral({ timeoutMs: 60000 }); } finally { fs.renameSync = realRename; }
assert.match(failed13.warning, /无法写入磁盘/, '写盘失败时给出警告');
assert.strictEqual(fs.readFileSync(target13, 'utf8'), before13, '改名失败时原文件保持不变');
assert.deepStrictEqual(fs.readdirSync(dir).filter(n => /\.tmp$/.test(n)), [], '失败后不留临时文件');
assert.strictEqual(store.saveGeneral({ timeoutMs: 90000 }).ok, true);
assert.strictEqual(JSON.parse(fs.readFileSync(target13, 'utf8')).timeoutMs, 90000, '正常写入后文件已更新');
assert.deepStrictEqual(fs.readdirSync(dir).filter(n => /\.tmp$/.test(n)), [], '正常写入后不留临时文件');

// 14. Base URL 的来源（协议 + 主机 + 端口）变化且没有提供新 Key：拒绝并保持原样，已保存的 Key 绝不用于新地址。
dir = tempDir(); store = make(dir, fakeSafe(true));
saved = store.saveProvider(provider, 'sk-origin-key-0006');
const id14 = saved.provider.id, file14 = path.join(dir, 'ai-settings.json');
const before14 = fs.readFileSync(file14, 'utf8');
const ORIGIN_ERROR = 'Base URL 已更改，请重新填写 API Key（旧 Key 不会用于新地址）';
['https://evil.example.com/v1', 'http://api.deepseek.com', 'https://api.deepseek.com:8443'].forEach(function (url) {
  const out = store.saveProvider(Object.assign({}, provider, { id: id14, baseUrl: url }));
  assert.deepStrictEqual(out, { ok: false, error: ORIGIN_ERROR }, url);
  assert.strictEqual(fs.readFileSync(file14, 'utf8'), before14, '被拒绝时设置文件不变：' + url);
});
assert.strictEqual(store.view().providers[0].baseUrl, 'https://api.deepseek.com', '内存里的地址也不变');
assert.strictEqual(store.getKey(id14), 'sk-origin-key-0006', '原 Key 仍保留');
// 同来源（只改路径、大小写）允许；带新 Key 或清除 Key 时允许换来源。
assert.strictEqual(store.saveProvider(Object.assign({}, provider, { id: id14, baseUrl: 'https://API.deepseek.com/v1' })).ok, true, '同来源只改路径');
assert.strictEqual(store.getKey(id14), 'sk-origin-key-0006', '同来源时旧 Key 保持');
assert.strictEqual(store.saveProvider(Object.assign({}, provider, { id: id14, baseUrl: 'https://new.example.com/v1' }), 'sk-brand-new-0007').ok, true, '填了新 Key 可以换来源');
assert.strictEqual(store.getKey(id14), 'sk-brand-new-0007');
assert.strictEqual(store.saveProvider(Object.assign({}, provider, { id: id14, baseUrl: 'https://other.example.com/v1' }), null).ok, true, '清除 Key 后可以换来源');
assert.strictEqual(store.getKey(id14), '');
// 没有已保存 Key 的服务商（如本地 Ollama）换地址不受限制。
assert.strictEqual(store.saveProvider(Object.assign({}, provider, { id: id14, baseUrl: 'http://localhost:11434/v1' })).ok, true, '没有 Key 时换来源不受限制');
// 加密不可用、Key 只在会话内存中时同样受保护。
dir = tempDir(); store = make(dir, fakeSafe(false));
saved = store.saveProvider(provider, 'sk-session-origin-0008');
const sessionOut = store.saveProvider(Object.assign({}, provider, { id: saved.provider.id, baseUrl: 'https://evil.example.com/v1' }));
assert.deepStrictEqual(sessionOut, { ok: false, error: ORIGIN_ERROR });
assert.strictEqual(store.getKey(saved.provider.id), 'sk-session-origin-0008');
assert.strictEqual(createStore.sameOrigin('https://a.com/v1', 'https://a.com:443/x'), true);
assert.strictEqual(createStore.sameOrigin('https://a.com', 'http://a.com'), false);
assert.strictEqual(createStore.sameOrigin('https://a.com', 'not a url'), false);

// 15. 本机 CLI agent 的模型偏好（合并新建原型分支）：v1 文件里的 models 随迁移保留；无效时回退为空对象并写日志；
//     合并前写出的 v2 文件没有 models 时取空对象且不写日志；保存时校验 agent 与模型名，服务商不受影响。
dir = tempDir();
fs.writeFileSync(path.join(dir, 'ai-settings.json'), JSON.stringify({ defaultAgent: 'codex', models: { claude: 'opus', codex: '' } }));
store = make(dir, fakeSafe(true));
assert.deepStrictEqual(store.view().models, { claude: 'opus', codex: '' }, 'v1 的模型偏好随迁移保留');
const modelLogs = [];
dir = tempDir();
fs.writeFileSync(path.join(dir, 'ai-settings.json'), JSON.stringify({ version: 2, defaultTarget: null, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false, providers: [] }));
store = createStore({ app: { getPath: () => dir }, dir: dir, cliIds: ['claude', 'codex'], safeStorage: fakeSafe(true), log: m => modelLogs.push(m) });
assert.deepStrictEqual(store.view().models, {}, '旧 v2 文件没有 models 时取空对象');
assert.deepStrictEqual(modelLogs, [], '缺少 models 不算无效，不写日志');
dir = tempDir();
fs.writeFileSync(path.join(dir, 'ai-settings.json'), JSON.stringify({ version: 2, defaultTarget: null, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false, models: { claude: 'bad model!' }, providers: [] }));
store = createStore({ app: { getPath: () => dir }, dir: dir, cliIds: ['claude', 'codex'], safeStorage: fakeSafe(true), log: m => modelLogs.push(m) });
assert.deepStrictEqual(store.view().models, {});
assert.ok(modelLogs.some(m => /models/.test(m)), '无效的 models 写日志');
saved = store.saveProvider(provider, 'sk-models-keep-0015');
assert.strictEqual(store.saveGeneral({ models: { claude: 'sonnet' } }).ok, true);
assert.strictEqual(store.saveGeneral({ models: { evil: 'x' } }).ok, false, '未知 agent 被拒绝');
assert.strictEqual(store.saveGeneral({ models: { codex: 'bad model!' } }).ok, false, '非法模型名被拒绝');
const fileModels = JSON.parse(fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8'));
assert.deepStrictEqual(fileModels.models, { claude: 'sonnet' });
assert.strictEqual(fileModels.providers.length, 1, '保存模型偏好不影响服务商');
assert.ok(!JSON.stringify(fileModels).includes('sk-models-keep-0015'), '设置文件不含 Key 明文');
assert.strictEqual(store.getKey(saved.provider.id), 'sk-models-keep-0015');

console.log('AI 设置存储检查通过');
