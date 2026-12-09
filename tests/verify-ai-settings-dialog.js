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
  console.log('AI 设置对话框检查通过');
})().catch(e => { console.error(e); process.exit(1); });
