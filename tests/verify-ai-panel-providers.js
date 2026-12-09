'use strict';
/* AI 页签：服务商模型下拉、新会话、服务商错误提示、无可用模型。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const protocol = require('../src/ai-protocol');
const targets = require('../src/ai-targets');
const AiPanel = require('../src/ai-panel');
const tick = () => new Promise(r => setTimeout(r, 0));
function setup(settings, agents) {
  const dom = new JSDOM('<div id="ai"></div>'), doc = dom.window.document;
  const calls = { run: [], saved: [], status: [], confirm: [], discard: [] };
  let choice = 'cancel', count = 0;
  const api = {
    detect: async () => ({ agents: agents }),
    getSettings: async () => settings,
    saveSettings: async s => { calls.saved.push(s); return { ok: true }; },
    confirmPrivacy: async () => true,
    confirmPending: async label => { calls.confirm.push(label); return choice; },
    run: async payload => { calls.run.push(payload); return { ok: true, requestId: 'r' + (++count) }; },
    cancel: async () => ({ ok: true })
  };
  const host = {
    getDocumentKey: () => 'doc', status: t => calls.status.push(t), showTab() {}, openSettings() {}, pendingChanged() {}, commit() {},
    requestContext: async () => ({ ok: true, refs: { r1: '#btn' }, context: { selected: [] } }),
    preview: async patches => ({ ok: true, results: patches.map((p, index) => ({ index, ok: true })) }),
    discard: async id => { calls.discard.push(id); return true; }
  };
  const panel = AiPanel.create({ document: doc, mount: doc.getElementById('ai'), protocol, targets, api, host });
  return { dom, doc, panel, calls, setChoice: c => { choice = c; } };
}
const base = { version: 2, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: true, keyStorage: 'encrypted' };
const ollama = { id: 'p-00000001', name: 'Ollama', protocol: 'openai', baseUrl: 'http://localhost:11434/v1', hasKey: false, keyHint: '', keyError: '', params: {},
  models: [{ id: 'qwen2.5:7b', enabled: true, manual: false }, { id: 'llama3', enabled: false, manual: false }] };
const target = { type: 'provider', providerId: 'p-00000001', model: 'qwen2.5:7b' };
const stylePatch = { op: 'style', ref: 'r1', value: null, css: [{ property: 'color', value: 'red' }], name: null, groups: null };
(async function () {
  // 1. 分组下拉，默认选中服务商模型。
  let t = setup(Object.assign({ defaultTarget: target, providers: [ollama] }, base), [{ id: 'claude', label: 'Claude Code', available: true }]);
  await t.panel.ready;
  const select = t.doc.getElementById('ai-agent');
  assert.strictEqual(select.value, 'provider:p-00000001:qwen2.5:7b');
  assert.deepStrictEqual(Array.from(select.querySelectorAll('optgroup')).map(g => g.label), ['本机 Agent', 'Ollama']);
  assert.strictEqual(select.querySelector('option[value="provider:p-00000001:llama3"]'), null, '未勾选的模型不显示');

  // 2. 发送时传目标对象；进度用「服务商 · 模型」；服务商 auth 错误原样显示。
  t.panel.setSelection({ selector: '#btn' });
  assert.strictEqual(await t.panel.send('改成圆角'), true);
  assert.deepStrictEqual(t.calls.run[0].target, target);
  assert.match(t.doc.getElementById('ai-progress').textContent, /Ollama · qwen2\.5:7b 生成中/);
  t.panel.handleEvent({ requestId: 'r1', type: 'error', code: 'auth', message: 'API Key 无效或无权限，请在「AI 助手设置」中检查「Ollama」' });
  assert.match(t.doc.getElementById('ai-log').textContent, /检查「Ollama」/);
  assert.strictEqual(t.panel.phase(), 'idle');

  // 3. 切换下拉保存默认目标。
  select.value = 'cli:claude';
  select.dispatchEvent(new t.dom.window.Event('change'));
  assert.deepStrictEqual(t.calls.saved.at(-1), { defaultTarget: { type: 'cli', id: 'claude' } });

  // 4. 新会话：清空记录与多轮历史；运行中禁用。
  select.value = 'provider:p-00000001:qwen2.5:7b';
  await t.panel.send('第一轮');
  t.panel.handleEvent({ requestId: 'r2', type: 'result', data: { message: '第一轮完成', patches: [] } });
  await tick(); await tick();
  assert.match(t.doc.getElementById('ai-log').textContent, /第一轮完成/);
  assert.strictEqual(await t.panel.newSession(), true);
  assert.strictEqual(t.doc.getElementById('ai-log').textContent, '');
  assert.strictEqual(t.calls.status.at(-1), '已开始新会话');
  await t.panel.send('第二轮');
  assert.ok(!t.calls.run.at(-1).prompt.includes('第一轮'), '新会话不带之前的对话');
  assert.strictEqual(t.doc.getElementById('ai-new-session').disabled, true);
  assert.strictEqual(await t.panel.newSession(), false);

  // 5. 有待确认预览时先询问；取消则保留，放弃则清空。
  t.panel.handleEvent({ requestId: 'r3', type: 'result', data: { message: '改好了', patches: [stylePatch] } });
  await tick(); await tick();
  assert.strictEqual(t.panel.phase(), 'pending');
  t.setChoice('cancel');
  assert.strictEqual(await t.panel.newSession(), false);
  assert.deepStrictEqual(t.calls.confirm, ['新会话']);
  assert.strictEqual(t.panel.phase(), 'pending');
  t.setChoice('discard');
  assert.strictEqual(await t.panel.newSession(), true);
  assert.strictEqual(t.panel.phase(), 'idle');
  assert.strictEqual(t.calls.discard.length, 1);

  // 6. 没有任何可用模型。
  t = setup(Object.assign({ defaultTarget: null, providers: [] }, base), [{ id: 'claude', label: 'Claude Code', available: false, reason: '未安装' }]);
  await t.panel.ready;
  t.panel.setSelection({ selector: '#btn' });
  assert.strictEqual(t.doc.getElementById('ai-agent').value, '');
  assert.strictEqual(t.doc.getElementById('ai-send').disabled, true);
  assert.strictEqual(t.doc.getElementById('ai-agent').options[0].textContent, '请在设置中添加模型服务商');
  // 7. 待确认清单全部取消勾选后新会话：清单清空、回到 idle，记录与历史一并清空；画布上已无预览，不再询问或撤回。
  t = setup(Object.assign({ defaultTarget: target, providers: [ollama] }, base), [{ id: 'claude', label: 'Claude Code', available: true }]);
  await t.panel.ready;
  t.panel.setSelection({ selector: '#btn' });
  await t.panel.send('第一轮');
  t.panel.handleEvent({ requestId: 'r' + t.calls.run.length, type: 'result', data: { message: '改好了', patches: [stylePatch] } });
  await tick(); await tick();
  assert.strictEqual(t.panel.phase(), 'pending');
  assert.match(t.doc.getElementById('ai-log').textContent, /改好了/);
  t.doc.querySelectorAll('#ai-pending li input')[0].click(); await tick(); await tick();
  assert.strictEqual(t.panel.hasPending(), false, '全部取消勾选后不算待确认');
  assert.strictEqual(t.panel.phase(), 'pending', '清单保留，仍处于 pending');
  const discardsBeforeNew = t.calls.discard.length;
  assert.strictEqual(await t.panel.newSession(), true);
  assert.deepStrictEqual(t.calls.confirm, [], '没有待确认预览时不询问');
  assert.strictEqual(t.panel.phase(), 'idle', '新会话后回到 idle');
  assert.strictEqual(t.doc.querySelectorAll('#ai-pending li').length, 0, '待确认清单清空');
  assert.strictEqual(t.doc.getElementById('ai-pending').hidden, true);
  assert.strictEqual(t.doc.getElementById('ai-log').textContent, '', '会话记录清空');
  assert.strictEqual(t.calls.discard.length, discardsBeforeNew, '画布上已无预览，不再撤回');
  assert.strictEqual(t.calls.status.at(-1), '已开始新会话');
  // 历史也已清空：下一轮的提示不再带上一轮内容。
  await t.panel.send('第二轮');
  assert.ok(!t.calls.run.at(-1).prompt.includes('第一轮'), '新会话不带之前的对话');
  t.panel.handleEvent({ requestId: 'r' + t.calls.run.length, type: 'error', code: 'cancelled', message: '已取消' });
  assert.strictEqual(t.panel.phase(), 'idle');
  console.log('AI 页签服务商与新会话检查通过');
})().catch(e => { console.error(e); process.exit(1); });
