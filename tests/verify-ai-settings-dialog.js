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

  // 异步返回时草稿已切换或对话框已关闭：结果不得并入其他草稿，关闭后不得报错，保存与删除仍要通知面板。
  const unhandled = [];
  const onUnhandled = e => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
  const providerA = { id: 'p-A', name: 'A', protocol: 'openai', baseUrl: 'https://a.example.com/v1', models: [{ id: 'a-model', enabled: true, manual: false }],
    params: { temperature: null, maxTokens: null, structured: 'auto', stream: true, headers: [] }, hasKey: false, keyHint: '', keyError: '' };
  const providerB = Object.assign({}, providerA, { id: 'p-B', name: 'B', baseUrl: 'https://b.example.com/v1', models: [] });
  settings.providers = [providerA, providerB];
  const modelIds = () => Array.from($('ai-models-list').querySelectorAll('input[data-model]')).map(b => b.dataset.model);
  async function switchTo(id) { doc.querySelector('#ai-settings-list button[data-id="' + id + '"]').click(); await settle(); }

  // 1. 拉取期间切换到 B：返回结果不得并入 B。
  let gate = deferred();
  api.fetchModels = async request => { calls.fetch.push(request); await gate.promise; return { ok: true, models: ['a-new'] }; };
  await dialog.open('p-A');
  assert.deepStrictEqual(modelIds(), ['a-model']);
  $('ai-models-fetch').click(); await settle();
  await switchTo('p-B');
  assert.strictEqual($('ai-provider-name').value, 'B');
  gate.resolve(); await settle();
  assert.deepStrictEqual(modelIds(), [], 'B 的模型列表不应含 A 的拉取结果');
  assert.strictEqual($('ai-settings-msg').hidden, true, '草稿已切换，不提示拉取结果');

  // 2. 拉取期间关闭对话框：返回后不报错。
  gate = deferred();
  await switchTo('p-A');
  $('ai-models-fetch').click(); await settle();
  assert.strictEqual(dialog.close(), true);
  gate.resolve(); await settle();
  assert.strictEqual(dialog.isOpen(), false);
  assert.deepStrictEqual(unhandled, [], '关闭后异步返回不应抛错');

  // 3. 测试连接期间切换草稿：结果不得提示到 B。
  gate = deferred();
  api.testProvider = async request => { calls.test.push(request); await gate.promise; return { ok: true, latencyMs: 1, reply: 'OK' }; };
  await dialog.open('p-A');
  $('ai-provider-test').click(); await settle();
  await switchTo('p-B');
  gate.resolve(); await settle();
  assert.strictEqual($('ai-settings-msg').hidden, true, '草稿已切换，不提示测试结果');
  assert.strictEqual($('ai-provider-name').value, 'B');

  // 4. 保存期间切换草稿：保存已落盘，仍通知面板，界面不拉回 A。
  gate = deferred();
  api.saveProvider = async (provider, apiKey) => {
    calls.save.push({ provider: JSON.parse(JSON.stringify(provider)), apiKey, hasApiKeyArg: apiKey !== undefined });
    await gate.promise;
    settings.providers = settings.providers.map(p => p.id === provider.id ? Object.assign({}, p, provider) : p);
    return { ok: true, provider: settings.providers.find(p => p.id === provider.id) };
  };
  await dialog.open('p-A');
  let changedBefore = calls.changed;
  $('ai-provider-save').click(); await settle();
  await switchTo('p-B');
  gate.resolve(); await settle();
  assert.strictEqual(calls.changed, changedBefore + 1, '保存已落盘，仍要通知面板');
  assert.strictEqual($('ai-provider-name').value, 'B', '保存返回后不把界面拉回 A');
  assert.ok(doc.querySelector('#ai-settings-list button[data-id="p-A"]'), '导航中 A 仍在');

  // 5. 删除期间切换草稿：删除已落盘，仍通知面板，界面不拉回 A。
  gate = deferred();
  api.deleteProvider = async id => {
    calls.del.push(id);
    await gate.promise;
    settings.providers = settings.providers.filter(p => p.id !== id);
    return { ok: true };
  };
  await dialog.open('p-A');
  changedBefore = calls.changed;
  $('ai-provider-delete').click(); await settle();
  await switchTo('p-B');
  gate.resolve(); await settle();
  assert.strictEqual(calls.changed, changedBefore + 1, '删除已落盘，仍要通知面板');
  assert.strictEqual($('ai-provider-form').hidden, false, '删除返回后不把界面拉回通用设置');
  assert.strictEqual($('ai-provider-name').value, 'B');
  assert.strictEqual($('ai-settings-msg').hidden, true, '草稿已切换，不提示删除结果');
  assert.strictEqual(doc.querySelector('#ai-settings-list button[data-id="p-A"]'), null, '导航中 A 已移除');

  // 6. 保存期间关闭对话框：返回后不报错，仍通知面板。
  gate = deferred();
  await dialog.open('p-B');
  changedBefore = calls.changed;
  $('ai-provider-save').click(); await settle();
  assert.strictEqual(dialog.close(), true);
  gate.resolve(); await settle();
  assert.strictEqual(calls.changed, changedBefore + 1, '关闭后保存返回仍要通知面板');
  assert.strictEqual(dialog.isOpen(), false);
  process.off('unhandledRejection', onUnhandled);
  assert.deepStrictEqual(unhandled, [], '关闭后异步返回不应抛错');

  // 7. 保存成功后读取设置失败：已保存的服务商 id 必须先记到草稿上，再次保存是更新而不是新建重复的服务商。
  const dom7 = new JSDOM('<div id="mask" class="modal-mask" hidden></div>');
  const doc7 = dom7.window.document, $7 = id => doc7.getElementById(id);
  let stored7 = [], nextId7 = 1, failGetOnce = false;
  const saves7 = [];
  const api7 = Object.assign({}, api, {
    getSettings: async () => {
      if (failGetOnce) { failGetOnce = false; throw new Error('读取设置失败'); }
      return Object.assign({}, settings, { providers: JSON.parse(JSON.stringify(stored7)) });
    },
    saveProvider: async (provider, apiKey) => {
      saves7.push({ id: provider.id, apiKey });
      const id = provider.id || 'p-0000000' + (nextId7++);
      const saved = Object.assign({ hasKey: false, keyHint: '', keyError: '' }, provider, { id });
      stored7 = stored7.filter(p => p.id !== id).concat([saved]);
      return { ok: true, provider: saved };
    }
  });
  const rejections7 = [];
  const onRejection7 = e => rejections7.push(e);
  process.on('unhandledRejection', onRejection7);
  const dialog7 = Dialog.create({ document: doc7, mask: $7('mask'), api: api7, host, presets, targets });
  await dialog7.open();
  $7('ai-preset').value = 'ollama'; $7('ai-provider-add').click(); await settle();
  failGetOnce = true;
  $7('ai-provider-save').click(); await settle();
  assert.strictEqual(stored7.length, 1, '第一次保存新建了一个服务商');
  assert.strictEqual(rejections7.length, 1, '读取设置失败向外抛出一次（由宿主处理）');
  $7('ai-provider-save').click(); await settle();
  assert.strictEqual(stored7.length, 1, '读取设置失败后再次保存，不得新建重复的服务商');
  assert.strictEqual(saves7[0].id, undefined, '第一次保存没有 id');
  assert.strictEqual(saves7[1].id, stored7[0].id, '第二次保存带上第一次返回的 id，走更新');
  process.off('unhandledRejection', onRejection7);
  dom7.window.close();

  console.log('AI 设置对话框检查通过');
})().catch(e => { console.error(e); process.exit(1); });
