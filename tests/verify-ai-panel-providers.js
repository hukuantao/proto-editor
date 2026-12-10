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

  // 8. 流式进度：主进程推送的进度文本不能被每秒一次的计时刷新覆盖；新一轮运行时清空。
  t = setup(Object.assign({ defaultTarget: target, providers: [ollama] }, base), [{ id: 'claude', label: 'Claude Code', available: true }]);
  await t.panel.ready;
  t.panel.setSelection({ selector: '#btn' });
  const ticks = [];
  let fakeNow = 1000000;
  const realNow = Date.now;
  Date.now = () => fakeNow;
  t.dom.window.setInterval = fn => { ticks.push(fn); return ticks.length; };
  t.dom.window.clearInterval = () => {};
  try {
    const progressLine = () => t.doc.querySelector('#ai-progress .ai-progress-text').textContent;
    await t.panel.send('看进度');
    const rid = 'r' + t.calls.run.length;
    assert.match(progressLine(), /^Ollama · qwen2\.5:7b 生成中… 0s$/, '没有进度事件时显示默认文案');
    t.panel.handleEvent({ requestId: rid, type: 'progress', text: 'Ollama · qwen2.5:7b 生成中，已接收 1,234 字' });
    assert.strictEqual(progressLine(), 'Ollama · qwen2.5:7b 生成中，已接收 1,234 字 · 0s', '进度事件立即显示');
    fakeNow += 1000; ticks.at(-1)();
    assert.strictEqual(progressLine(), 'Ollama · qwen2.5:7b 生成中，已接收 1,234 字 · 1s', '计时刷新后仍显示最近一次进度，只更新秒数');
    t.panel.handleEvent({ requestId: rid, type: 'progress', text: 'Ollama · qwen2.5:7b 生成中，已接收 2,000 字' });
    fakeNow += 1000; ticks.at(-1)();
    assert.strictEqual(progressLine(), 'Ollama · qwen2.5:7b 生成中，已接收 2,000 字 · 2s');
    t.panel.handleEvent({ requestId: rid, type: 'error', code: 'cancelled', message: '已取消' });
    assert.strictEqual(t.panel.phase(), 'idle');
    // 新一轮不沿用上一轮的进度文本。
    await t.panel.send('再来一轮');
    assert.match(progressLine(), /^Ollama · qwen2\.5:7b 生成中… 0s$/, '新一轮运行清空上一轮的进度');
    t.panel.handleEvent({ requestId: 'r' + t.calls.run.length, type: 'error', code: 'cancelled', message: '已取消' });
  } finally { Date.now = realNow; }

  // 9. 默认模型：在设置里改了默认模型后刷新，下拉应跟随；默认项不可用时保留当前选择，再不行选第一个可用项。
  const multi = Object.assign({}, ollama, { models: [{ id: 'qwen2.5:7b', enabled: true, manual: false }, { id: 'llama3', enabled: true, manual: false }] });
  const live = Object.assign({ defaultTarget: target, providers: [multi] }, base);
  t = setup(live, [{ id: 'claude', label: 'Claude Code', available: true }]);
  await t.panel.ready;
  const liveSelect = t.doc.getElementById('ai-agent');
  assert.strictEqual(liveSelect.value, 'provider:p-00000001:qwen2.5:7b');
  live.defaultTarget = { type: 'provider', providerId: 'p-00000001', model: 'llama3' };
  await t.panel.refresh();
  assert.strictEqual(liveSelect.value, 'provider:p-00000001:llama3', '设置里的默认模型变化后，刷新应选中新的默认模型');
  // 默认目标当前不可用（本机 codex 未检测到）：保留当前选择。
  live.defaultTarget = { type: 'cli', id: 'codex' };
  await t.panel.refresh();
  assert.strictEqual(liveSelect.value, 'provider:p-00000001:llama3', '默认项不可用时保留当前选择');
  // 默认为空：同样保留当前选择。
  live.defaultTarget = null;
  await t.panel.refresh();
  assert.strictEqual(liveSelect.value, 'provider:p-00000001:llama3');
  // 当前选择与默认项都不再可用：选第一个可用项。
  multi.models = [{ id: 'qwen2.5:7b', enabled: false, manual: false }, { id: 'llama3', enabled: false, manual: false }];
  await t.panel.refresh();
  assert.strictEqual(liveSelect.value, 'cli:claude', '都不可用时选第一个可用项');
  console.log('AI 页签服务商与新会话检查通过');
})().catch(e => { console.error(e); process.exit(1); });
