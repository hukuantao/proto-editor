'use strict';
/* AI 页签状态机：发送、预览、应用、放弃、自动放弃、重试与错误提示。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const protocol = require('../src/ai-protocol');
const targets = require('../src/ai-targets');
const AiPanel = require('../src/ai-panel');
const dom = new JSDOM('<div id="ai"></div><div id="quick" hidden></div>');
const doc = dom.window.document;
const tick = () => new Promise(r => setTimeout(r, 0));
const calls = { run: [], context: [], preview: [], discard: [], commit: [], status: [], cancel: [], saved: [], pendingChanged: [], confirm: [], openSettings: [] };
let pendingChoice = 'cancel', runCount = 0, onDiscard = null;
// 模拟主进程：同一时刻只允许一个请求，第二次 run 返回 busy；failRunOnce 让下一次 run 启动失败。
let simulateMain = false, mainActive = false, failRunOnce = false, mainPanel = null;
let documentKey = 'doc-1|guest-1', sessionCount = 0, loadLater = null, draft = null;
const stored = new Map(), sessionCalls = { new: [], load: [], append: [], delete: [] };
function newSession() {
  return { id: 'session-' + (++sessionCount), title: '', agent: '', model: '', documentPath: '', createdAt: 1, updatedAt: 1, messages: [] };
}
const other = { ...newSession(), title: '其他原型', documentPath: 'doc-2', messages: [
  { role: 'user', text: '另一页需求', at: 1 }, { role: 'assistant', text: '另一页结果', at: 1 }
] };
stored.set(other.id, other);
const api = {
  detect: async () => ({ agents: [{ id: 'claude', label: 'Claude Code', available: true, version: '2.1.330' }, { id: 'codex', label: 'Codex', available: false, reason: '未安装' }] }),
  getSettings: async () => ({ version: 2, defaultTarget: { type: 'cli', id: 'codex' }, timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false, keyStorage: 'encrypted', providers: [] }),
  saveSettings: async s => { calls.saved.push(s); return { ok: true, settings: s }; },
  confirmPrivacy: async () => true,
  confirmPending: async label => { calls.confirm.push(label); return pendingChoice; },
  listSessions: async () => ({ ok: true, sessions: Array.from(stored.values(), ({ messages, ...summary }) => ({ ...summary, count: messages.length })) }),
  newSession: async () => {
    draft ||= newSession();
    sessionCalls.new.push(draft.id);
    return { ok: true, session: draft };
  },
  loadSession: async id => {
    sessionCalls.load.push(id);
    if (loadLater) await loadLater(id);
    return stored.has(id) ? { ok: true, session: stored.get(id) } : { ok: false, code: 'missing', error: '会话不存在' };
  },
  appendSession: async payload => {
    sessionCalls.append.push(payload);
    const prior = stored.get(payload.sessionId) || (draft && draft.id === payload.sessionId ? draft : newSession());
    const { agent, model, documentPath, messages } = payload;
    const session = { ...prior, agent, model, documentPath, title: prior.title || messages[0].text.slice(0, 40),
      messages: prior.messages.concat(messages.map(message => ({ ...message, at: 1 }))) };
    stored.set(session.id, session);
    if (prior === draft) draft = null;
    return { ok: true, session };
  },
  deleteSession: async id => { sessionCalls.delete.push(id); return { ok: true, deleted: stored.delete(id) }; },
  run: async payload => {
    calls.run.push(payload);
    if (failRunOnce) { failRunOnce = false; return { ok: false, code: 'spawn', error: '无法启动 Claude Code' }; }
    if (simulateMain) {
      if (mainActive) return { ok: false, code: 'busy', error: '已有 AI 请求正在运行' };
      mainActive = true;
    }
    return { ok: true, requestId: 'req-' + (++runCount) };
  },
  cancel: async id => { calls.cancel.push(id); return { ok: true }; }
};
const host = {
  getDocumentKey: () => documentKey,
  requestContext: async (sel, scope) => {
    calls.context.push({ sel, scope });
    return sel
      ? { ok: true, refs: { r1: '#btn', r2: '#tip' }, context: { selected: [{ ref: 'r1', html: '<button data-ref="r1">提交</button>' }] } }
      : { ok: true, refs: {}, context: { selected: [], outline: ['button#btn 「提交」'] } };
  },
  preview: async (patches, id) => { calls.preview.push({ patches, id }); return { ok: true, undoable: true, results: patches.map((p, index) => ({ index, ok: true, reason: '' })) }; },
  discard: async id => { calls.discard.push(id); if (onDiscard) await onDiscard(); return true; },
  commit: batch => calls.commit.push(batch),
  pendingChanged: () => calls.pendingChanged.push(mainPanel.hasPending()),
  status: text => calls.status.push(text),
  showTab: () => {},
  openSettings: () => calls.openSettings.push(true)
};
const style = (ref, value) => ({ op: 'style', ref, value: null, css: [{ property: 'border-radius', value }], name: null, groups: null });
(async function () {
  const panel = AiPanel.create({ document: doc, mount: doc.getElementById('ai'), quickMount: doc.getElementById('quick'), protocol, targets, api, host });
  mainPanel = panel;
  await panel.ready;
  const agent = doc.getElementById('ai-agent');
  assert.strictEqual(agent.value, 'cli:claude', '默认 agent 不可用时选第一个可用的');
  assert.strictEqual(agent.querySelector('option[value="cli:codex"]').disabled, true);
  const sessionList = doc.getElementById('ai-session-list');
  // 会话管理独立成弹窗：「历史会话」按钮打开弹窗，「新会话」在页签头部与弹窗底部各有一个入口。
  const sessionMask = doc.getElementById('ai-session-mask');
  const sessionOpen = doc.getElementById('ai-sessions');
  const sessionClose = doc.getElementById('ai-session-close');
  const sessionCancel = doc.getElementById('ai-session-cancel');
  const sessionNewInDialog = doc.getElementById('ai-session-new');
  const sessionNew = doc.getElementById('ai-new-session');
  assert.ok(sessionMask && sessionList && sessionOpen && sessionNew && sessionClose && sessionCancel && sessionNewInDialog, '会话弹窗与入口已渲染');
  assert.strictEqual(sessionMask.hidden, true, '弹窗默认隐藏');
  const sessionRow = id => sessionList.querySelector('li[data-session-id="' + id + '"]');
  const activeSessionId = () => {
    const active = sessionList.querySelector('.ai-session-item.is-active');
    return active ? active.getAttribute('data-session-id') : '';
  };
  const openSessions = async () => { sessionOpen.click(); await tick(); await tick(); assert.strictEqual(sessionMask.hidden, false, '历史会话弹窗已打开'); };
  const clickSession = id => {
    const row = sessionRow(id);
    assert.ok(row, '历史会话列表应包含 ' + id);
    row.querySelector('.ai-session-open').click();
  };
  const clickDelete = id => {
    const row = sessionRow(id);
    assert.ok(row, '历史会话列表应包含 ' + id);
    row.querySelector('.ai-session-delete').click();
  };
  const selectSession = async id => { clickSession(id); await tick(); await tick(); };
  await openSessions();
  assert.match(sessionRow(other.id).textContent, /其他原型/);
  assert.strictEqual(activeSessionId(), '', '尚无当前会话');
  sessionMask.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(sessionMask.hidden, true, 'Esc 关闭弹窗');
  sessionOpen.click(); await tick(); await tick();
  sessionClose.click();
  assert.strictEqual(sessionMask.hidden, true, '关闭按钮关闭弹窗');

  // 未选中元件时仍可对话：显示页面大纲提示，发送按钮可用，范围锁定为页面大纲。
  assert.strictEqual(doc.getElementById('ai-target').textContent, '未选中元件 · 基于页面大纲对话');
  assert.strictEqual(doc.getElementById('ai-send').disabled, false, '未选中元件也可发送');
  assert.strictEqual(doc.getElementById('ai-scope').disabled, true, '未选中元件时范围锁定为页面大纲');
  panel.setSelection({ selector: '#btn', hint: '提交按钮' });
  assert.strictEqual(doc.getElementById('ai-send').disabled, false);
  assert.strictEqual(doc.getElementById('ai-scope').disabled, false);
  assert.match(doc.getElementById('ai-target').textContent, /提交按钮/);

  assert.strictEqual(await panel.send('改成圆角'), true);
  assert.strictEqual(calls.run.length, 1);
  assert.deepStrictEqual([calls.run[0].target, calls.run[0].mode], [{ type: 'cli', id: 'claude' }, 'edit']);
  assert.match(calls.run[0].prompt, /改成圆角/); assert.match(calls.run[0].prompt, /data-ref=\\"r1\\"/);
  assert.strictEqual(panel.phase(), 'running');
  assert.strictEqual(doc.getElementById('ai-progress').hidden, false);
  assert.strictEqual(doc.getElementById('ai-send').disabled, true);
  panel.handleEvent({ requestId: 'other', type: 'result', data: {} });
  assert.strictEqual(panel.phase(), 'running', '忽略其他请求的事件');
  sessionNew.click();
  await openSessions();
  clickSession(other.id); await tick();
  assert.deepStrictEqual([sessionCalls.new.length, sessionCalls.load.length, sessionMask.hidden], [0, 0, false]);
  assert.strictEqual(calls.status.at(-1), 'AI 正在生成，请先取消或等待完成');
  sessionCancel.click();

  panel.handleEvent({ requestId: 'req-1', type: 'result', data: { message: '已改为圆角', patches: [style('r1', '12px'), style('r9', '1px'), style('r2', '4px')] } });
  await tick(); await tick();
  assert.strictEqual(panel.phase(), 'pending');
  const firstSessionId = activeSessionId();
  assert.ok(firstSessionId, '首轮自动创建会话');
  assert.deepStrictEqual(sessionCalls.append[0].messages, [{ role: 'user', text: '改成圆角' }, { role: 'assistant', text: '已改为圆角' }]);
  assert.strictEqual(sessionCalls.append[0].documentPath, 'doc-1');
  sessionNew.click();
  await openSessions();
  clickSession(other.id); await tick();
  clickDelete(firstSessionId); await tick();
  assert.deepStrictEqual([sessionCalls.new.length, sessionCalls.load.length, sessionCalls.delete.length, activeSessionId()], [0, 0, 0, firstSessionId]);
  assert.strictEqual(calls.status.at(-1), '请先应用或放弃当前 AI 修改');
  sessionCancel.click();
  assert.deepStrictEqual(calls.pendingChanged, [true], '进入待确认时通知宿主（running 与 idle 之间的切换不通知）');
  assert.strictEqual(calls.preview.length, 1);
  assert.deepStrictEqual(calls.preview[0].patches.map(p => p.selector), ['#btn', '#tip'], 'ref 无效的补丁不预览');
  const rows = doc.querySelectorAll('#ai-pending li');
  assert.strictEqual(rows.length, 3);
  assert.ok(rows[1].classList.contains('is-failed')); assert.match(rows[1].textContent, /找不到元件编号 r9/);
  assert.match(doc.getElementById('ai-log').textContent, /已改为圆角/);

  // 取消勾选后先放弃旧预览，再按剩余勾选项重新预览。
  rows[2].querySelector('input').click(); await tick(); await tick();
  assert.deepStrictEqual(calls.discard, [calls.preview[0].id]);
  assert.deepStrictEqual(calls.preview[1].patches.map(p => p.selector), ['#btn']);

  assert.strictEqual(panel.hasPending(), true);
  pendingChoice = 'cancel'; assert.strictEqual(await panel.guard('保存'), false);
  pendingChoice = 'apply'; assert.strictEqual(await panel.guard('保存'), true);
  assert.strictEqual(calls.commit.length, 1);
  assert.deepStrictEqual([calls.commit[0].id, calls.commit[0].type, calls.commit[0].patches.length], [calls.preview[1].id, 'batch', 1]);
  assert.match(calls.commit[0].hint, /^AI：已改为圆角/);
  assert.strictEqual(panel.phase(), 'idle'); assert.strictEqual(await panel.guard('保存'), true, '无预览时直接放行');
  assert.deepStrictEqual(calls.pendingChanged, [true, false], '应用后离开待确认再通知一次；勾选重新预览期间始终待确认，不重复通知');

  // 多轮：上一轮写入历史；无效输出自动重试一次，第二次失败显示原始回复。
  await panel.send('再加阴影');
  assert.match(calls.run[1].prompt, /用户：改成圆角/);
  panel.handleEvent({ requestId: 'req-2', type: 'result', data: 'not json' }); await tick(); await tick();
  assert.strictEqual(calls.run.length, 3); assert.match(calls.run[2].prompt, /上一次输出无效/);
  panel.handleEvent({ requestId: 'req-3', type: 'result', data: 'still bad' }); await tick();
  assert.strictEqual(panel.phase(), 'idle'); assert.match(doc.getElementById('ai-log').textContent, /原始回复：still bad/);

  // 画布被编辑时自动放弃预览，可重新预览。
  await panel.send('改回直角');
  panel.handleEvent({ requestId: 'req-4', type: 'result', data: { message: '已改为直角', patches: [style('r1', '0')] } }); await tick(); await tick();
  const discards = calls.discard.length;
  await panel.externalEdit();
  assert.strictEqual(calls.discard.length, discards + 1);
  assert.strictEqual(panel.phase(), 'stale'); assert.strictEqual(panel.hasPending(), false);
  assert.strictEqual(calls.pendingChanged.at(-1), false, '画布被编辑后预览已撤回，不再算待确认');
  assert.strictEqual(doc.getElementById('ai-repreview').hidden, false);
  doc.getElementById('ai-repreview').click(); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'pending');
  assert.strictEqual(calls.pendingChanged.at(-1), true, '重新预览后重新算待确认');
  doc.getElementById('ai-discard').click(); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle');
  assert.strictEqual(calls.pendingChanged.at(-1), false, '放弃后离开待确认');

  // 取消与未登录提示。
  await panel.send('试试');
  doc.getElementById('ai-cancel').click(); await tick();
  assert.deepStrictEqual(calls.cancel, ['req-5']);
  panel.handleEvent({ requestId: 'req-5', type: 'error', code: 'cancelled', message: '已取消' });
  assert.strictEqual(panel.phase(), 'idle');
  await panel.send('再试');
  panel.handleEvent({ requestId: 'req-6', type: 'error', code: 'auth', message: 'Not logged in' });
  assert.match(doc.getElementById('ai-log').textContent, /终端运行 claude[\s\S]*\/login/);

  // Ctrl+K 浮层：Enter 发送，Esc 关闭。
  panel.openQuick();
  const quick = doc.getElementById('ai-quick-input');
  assert.strictEqual(doc.getElementById('quick').hidden, false);
  quick.value = '文字加粗';
  quick.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await tick(); await tick();
  assert.strictEqual(doc.getElementById('quick').hidden, true);
  assert.match(calls.run.at(-1).prompt, /文字加粗/);

  // 页面重载：预览已随页面消失，面板放弃待确认状态，且不再调用 host.discard。
  panel.handleEvent({ requestId: 'req-7', type: 'result', data: { message: '已加粗', patches: [style('r1', '1px')] } }); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'pending');
  const discardsBeforeReset = calls.discard.length, statusBeforeReset = calls.status.length;
  assert.strictEqual(panel.resetPreview(), true);
  assert.strictEqual(panel.phase(), 'idle'); assert.strictEqual(panel.hasPending(), false);
  assert.strictEqual(calls.pendingChanged.at(-1), false, '页面重载使预览失效，同样通知宿主');
  assert.strictEqual(calls.discard.length, discardsBeforeReset, '画布已被重载，不再撤回预览');
  assert.strictEqual(doc.querySelectorAll('#ai-pending li').length, 0);
  assert.strictEqual(doc.getElementById('ai-pending').hidden, true);
  assert.match(calls.status.at(-1), /重载/); assert.match(doc.getElementById('ai-log').textContent, /预览页面已重载/);
  assert.strictEqual(await panel.guard('保存'), true, '重载后不再弹待确认');
  assert.strictEqual(panel.resetPreview(), false, '无待确认时是空操作');
  assert.strictEqual(calls.status.length, statusBeforeReset + 1);

  // 撤回预览失败导致宿主重载（回调 resetPreview）时，不能抹掉调用方正在处理的状态。
  await panel.send('再来一次');
  panel.handleEvent({ requestId: 'req-8', type: 'result', data: { message: '改成蓝色', patches: [style('r1', '2px')] } }); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'pending');
  let resetDuringDiscard = null;
  onDiscard = () => { resetDuringDiscard = panel.resetPreview(); };
  await panel.externalEdit();
  onDiscard = null;
  assert.strictEqual(resetDuringDiscard, false, '撤回期间的重载回调是空操作');
  assert.strictEqual(panel.phase(), 'stale'); assert.strictEqual(doc.querySelectorAll('#ai-pending li').length, 1, '清单保留，可重新预览');
  doc.getElementById('ai-discard').click(); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle');

  // 双击发送（或 Enter 加点击）：第二次不能再调用 api.run，否则它的 busy 失败会把第一次的 running 覆盖成 idle，结果被丢弃。
  simulateMain = true; mainActive = false;
  const runsBeforeDouble = calls.run.length;
  const doubleResults = await Promise.all([panel.send('双击发送'), panel.send('双击发送')]);
  simulateMain = false;
  assert.deepStrictEqual(doubleResults, [true, false], '重入的第二次发送直接返回 false');
  assert.strictEqual(calls.run.length, runsBeforeDouble + 1, 'api.run 只被调用一次');
  assert.strictEqual(panel.phase(), 'running', '第一次请求仍在运行');
  assert.strictEqual(doc.getElementById('ai-progress').hidden, false, '进度与取消按钮仍可见');
  assert.doesNotMatch(doc.getElementById('ai-log').textContent, /已有 AI 请求正在运行/);
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '双击也只改一次', patches: [style('r1', '3px')] } }); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'pending', '第一次的结果仍被接收');
  doc.getElementById('ai-discard').click(); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle');
  // 发送结束后可以再次发送（sending 标记已复位）。
  assert.strictEqual(await panel.send('再发一次'), true);
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'error', code: 'cancelled', message: '已取消' });
  assert.strictEqual(panel.phase(), 'idle');
  // 输出无效后的自动重试若启动失败，应回到 idle 而不是停在 running。
  await panel.send('重试会失败');
  failRunOnce = true;
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: 'not json' }); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle', '重试启动失败后回到 idle');
  assert.match(doc.getElementById('ai-log').textContent, /无法启动 Claude Code/);
  assert.strictEqual(doc.getElementById('ai-progress').hidden, true);

  // 全部取消勾选：清单保留供重新勾选，但画布上已没有任何预览，不再算待确认（关闭窗口、保存、撤销等不应误弹询问）。
  assert.strictEqual(panel.phase(), 'idle');
  await panel.send('取消勾选全部');
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '两处修改', patches: [style('r1', '5px'), style('r2', '6px')] } }); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'pending'); assert.strictEqual(panel.hasPending(), true);
  const boxes = () => doc.querySelectorAll('#ai-pending li input');
  assert.strictEqual(boxes().length, 2);
  const notifiedBeforeUncheck = calls.pendingChanged.length;
  assert.strictEqual(calls.pendingChanged.at(-1), true);
  boxes()[0].click(); await tick(); await tick();
  assert.strictEqual(panel.hasPending(), true, '还剩一项勾选，画布上仍有预览');
  assert.strictEqual(calls.pendingChanged.length, notifiedBeforeUncheck, '仍有预览时不重复通知');
  const previewsBeforeEmpty = calls.preview.length, discardsBeforeEmpty = calls.discard.length;
  boxes()[1].click(); await tick(); await tick();
  assert.strictEqual(calls.discard.length, discardsBeforeEmpty + 1, '最后一项取消勾选时撤回画布上的预览');
  assert.strictEqual(calls.preview.length, previewsBeforeEmpty, '没有勾选项时不再发起预览');
  assert.strictEqual(panel.phase(), 'pending', '清单保留，仍可重新勾选');
  assert.strictEqual(panel.hasPending(), false, '没有勾选项也没有画布预览，不算待确认');
  assert.deepStrictEqual(calls.pendingChanged.slice(notifiedBeforeUncheck), [false], '离开待确认时通知宿主一次');
  assert.strictEqual(doc.getElementById('ai-pending').hidden, false);
  assert.strictEqual(doc.querySelectorAll('#ai-pending li').length, 2, '清单仍然显示');
  assert.deepStrictEqual([...boxes()].map(b => [b.checked, b.disabled]), [[false, false], [false, false]], '复选框保持可用');
  const confirmsBeforeGuard = calls.confirm.length, discardsBeforeGuard = calls.discard.length, commitsBeforeGuard = calls.commit.length;
  pendingChoice = 'discard';
  assert.strictEqual(await panel.guard('保存'), true, '零勾选时 guard 直接放行');
  pendingChoice = 'cancel';
  assert.strictEqual(calls.confirm.length, confirmsBeforeGuard, '不弹应用/放弃询问');
  assert.strictEqual(calls.discard.length, discardsBeforeGuard, 'guard 不调用 host.discard');
  assert.strictEqual(calls.commit.length, commitsBeforeGuard, 'guard 不提交');
  assert.strictEqual(panel.phase(), 'pending', 'guard 不改动清单');
  // 重新勾选一项：恢复预览与待确认，再次通知宿主。
  boxes()[1].click(); await tick(); await tick();
  assert.deepStrictEqual(calls.preview.at(-1).patches.map(p => p.selector), ['#tip']);
  assert.strictEqual(panel.hasPending(), true, '重新勾选后恢复待确认');
  assert.deepStrictEqual(calls.pendingChanged.slice(notifiedBeforeUncheck), [false, true], '重新进入待确认再通知一次');
  assert.strictEqual(await panel.guard('保存'), false, '有预览时 guard 照常询问');
  assert.strictEqual(calls.confirm.length, confirmsBeforeGuard + 1);
  // 再次全部取消后点「放弃」：清空清单，不重复通知。
  boxes()[1].click(); await tick(); await tick();
  assert.strictEqual(panel.hasPending(), false);
  assert.deepStrictEqual(calls.pendingChanged.slice(notifiedBeforeUncheck), [false, true, false]);
  const discardsBeforeClear = calls.discard.length;
  doc.getElementById('ai-discard').click(); await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle'); assert.strictEqual(panel.hasPending(), false);
  assert.strictEqual(doc.querySelectorAll('#ai-pending li').length, 0, '放弃后清单清空');
  assert.strictEqual(doc.getElementById('ai-pending').hidden, true);
  assert.strictEqual(calls.discard.length, discardsBeforeClear, '画布上本来就没有预览，无需再撤回');
  assert.deepStrictEqual(calls.pendingChanged.slice(notifiedBeforeUncheck), [false, true, false], '已不是待确认，放弃不重复通知');
  assert.strictEqual(calls.status.at(-1), '已放弃 AI 修改');
  // 零勾选时点「应用」不提交任何东西（沿用既有行为：按放弃处理）。
  await panel.send('零勾选应用');
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '一处修改', patches: [style('r1', '7px')] } }); await tick(); await tick();
  boxes()[0].click(); await tick(); await tick();
  assert.strictEqual(panel.hasPending(), false);
  const commitsBeforeApply = calls.commit.length;
  assert.strictEqual(await panel.apply(), false); assert.strictEqual(calls.commit.length, commitsBeforeApply, '零勾选时应用不提交');
  assert.strictEqual(panel.phase(), 'idle');
  // 与页面重载（resetPreview）不冲突：零勾选的清单同样随重载清空，宿主不会被重复通知。
  await panel.send('零勾选后重载');
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '再一处修改', patches: [style('r1', '8px')] } }); await tick(); await tick();
  boxes()[0].click(); await tick(); await tick();
  assert.strictEqual(panel.hasPending(), false);
  const notifiedBeforeReset = calls.pendingChanged.length;
  assert.strictEqual(panel.resetPreview(), true);
  assert.strictEqual(panel.phase(), 'idle'); assert.strictEqual(doc.querySelectorAll('#ai-pending li').length, 0);
  assert.strictEqual(calls.pendingChanged.length, notifiedBeforeReset, '本来就不算待确认，重载不再通知');
  assert.strictEqual(await panel.guard('保存'), true);

  // 宿主没有提供 pendingChanged 时（回调可选）面板照常工作。
  const dom2 = new JSDOM('<div id="ai"></div>'), doc2 = dom2.window.document;
  const panel2 = AiPanel.create({ document: doc2, mount: doc2.getElementById('ai'), protocol, targets, api, host: Object.assign({}, host, { pendingChanged: undefined }) });
  await panel2.ready; panel2.setSelection({ selector: '#btn' });
  assert.strictEqual(await panel2.send('无回调'), true);
  panel2.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: 'm', patches: [style('r1', '1px')] } }); await tick(); await tick();
  assert.strictEqual(panel2.phase(), 'pending');
  await panel2.discard(); assert.strictEqual(panel2.phase(), 'idle');
  dom2.window.close();

  // 设置：保存超时与默认 agent。
  doc.getElementById('ai-settings-toggle').click();
  panel.openSettings();
  assert.strictEqual(calls.openSettings.length, 2, '「设置」链接与菜单都交给宿主打开对话框');
  assert.strictEqual(doc.getElementById('ai-timeout'), null, '页签内不再有超时设置框');
  // 回复处理前到达的事件（主进程可能先于 ai-run 回复发出）：不能丢弃，回复后仍应到达终态。
  const dom3 = new JSDOM('<div id="ai"></div>'), doc3 = dom3.window.document;
  let beforeReply = null, earlyRuns = 0;
  const api3 = Object.assign({}, api, { detect: async () => ({ agents: [{ id: 'claude', label: 'Claude Code', available: true }, { id: 'codex', label: 'Codex', available: true }] }), run: async payload => {
    calls.run.push(payload);
    const id = 'early-' + (++earlyRuns);
    if (beforeReply) beforeReply(id);
    return { ok: true, requestId: id };
  } });
  const panel3 = AiPanel.create({ document: doc3, mount: doc3.getElementById('ai'), protocol, targets, api: api3, host: Object.assign({}, host, { pendingChanged: undefined }) });
  await panel3.ready;
  panel3.setSelection({ selector: '#btn' });
  // 终态错误先于回复到达：回复后应回到 idle 并显示错误；其他请求的事件不影响本次运行。
  beforeReply = id => {
    panel3.handleEvent({ requestId: 'old-req', type: 'error', code: 'agent', message: '旧请求的错误' });
    panel3.handleEvent({ requestId: id, type: 'error', code: 'agent', message: '服务商请求失败' });
  };
  assert.strictEqual(await panel3.send('先报错'), true);
  assert.strictEqual(panel3.phase(), 'idle', '回复后应到达终态，不能卡在 running');
  assert.match(doc3.getElementById('ai-log').textContent, /服务商请求失败/);
  assert.doesNotMatch(doc3.getElementById('ai-log').textContent, /旧请求的错误/);
  // 进度与结果都先于回复到达：结果仍应进入待确认。
  beforeReply = id => {
    panel3.handleEvent({ requestId: id, type: 'progress', text: '生成中' });
    panel3.handleEvent({ requestId: id, type: 'result', data: { message: '先到的结果', patches: [style('r1', '9px')] } });
  };
  assert.strictEqual(await panel3.send('先到结果'), true);
  await tick(); await tick();
  assert.strictEqual(panel3.phase(), 'pending', '回复前到达的结果照常处理');
  assert.match(doc3.getElementById('ai-log').textContent, /先到的结果/);
  await panel3.discard();
  assert.strictEqual(panel3.phase(), 'idle');
  // 运行中切换下拉：登录提示仍指本次运行的 agent（默认 codex），而不是下拉框当前值。
  beforeReply = null;
  assert.strictEqual(await panel3.send('切换下拉'), true);
  doc3.getElementById('ai-agent').value = 'cli:claude';
  panel3.handleEvent({ requestId: 'early-' + earlyRuns, type: 'error', code: 'auth', message: 'Not logged in' });
  assert.match(doc3.getElementById('ai-log').textContent, /Codex 未登录：请在终端运行 codex login/);
  assert.doesNotMatch(doc3.getElementById('ai-log').textContent, /Claude Code 未登录/);
  beforeReply = null;
  dom3.window.close();

  // 新建会话保留当前选择，格式重试完成后只追加一次。
  const historyIds = [...stored.keys()];
  sessionNew.click(); await tick();
  sessionNew.click(); await tick();
  const newId = sessionCalls.new[0];
  assert.notStrictEqual(newId, firstSessionId);
  assert.deepStrictEqual(sessionCalls.new, [newId, newId]);
  assert.strictEqual(activeSessionId(), '', '草稿会话尚未写入历史列表');
  assert.deepStrictEqual(Array.from(sessionList.querySelectorAll('li[data-session-id]'), li => li.getAttribute('data-session-id')), historyIds);
  assert.strictEqual(doc.getElementById('ai-log').textContent, '');
  assert.strictEqual(agent.value, 'cli:claude');
  assert.strictEqual(await panel.send('新会话重试'), true);
  assert.doesNotMatch(calls.run.at(-1).prompt, /之前的对话/);
  assert.ok(sessionCalls.append[0].turnId);
  const appendCount = sessionCalls.append.length;
  await openSessions();
  clickDelete(other.id); await tick();
  assert.strictEqual(sessionCalls.delete.length, 0);
  assert.strictEqual(calls.status.at(-1), 'AI 正在生成，请先取消或等待完成');
  sessionCancel.click();
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: 'invalid' }); await tick();
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '重试成功', patches: [] } }); await tick();
  assert.strictEqual(sessionCalls.append.length, appendCount + 1);
  assert.strictEqual(sessionCalls.append.at(-1).sessionId, newId);
  assert.notStrictEqual(sessionCalls.append.at(-1).turnId, sessionCalls.append[0].turnId);
  assert.strictEqual(activeSessionId(), newId);

  // 较慢的旧请求不能覆盖最新选择。同一原型更换预览会话后仍能继续发送。
  documentKey = 'doc-1|guest-2';
  let resolveOld;
  loadLater = id => id === other.id ? new Promise(resolve => { resolveOld = resolve; }) : undefined;
  await openSessions();
  clickSession(other.id); clickSession(firstSessionId); await tick();
  resolveOld(); await tick();
  loadLater = null;
  await tick();
  assert.strictEqual(sessionMask.hidden, true, '载入成功后关闭弹窗');
  assert.strictEqual(activeSessionId(), firstSessionId);
  assert.match(doc.getElementById('ai-log').textContent, /用户：改成圆角[\s\S]*已改为圆角/);
  assert.strictEqual(await panel.send('接着改'), true);
  assert.match(calls.run.at(-1).prompt, /用户：改成圆角/);
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '接着改好了', patches: [] } });
  await tick(); await tick();
  assert.strictEqual(sessionCalls.append.at(-1).sessionId, firstSessionId, '继续对话追加到所选历史会话');
  assert.match(doc.getElementById('ai-log').textContent, /用户：改成圆角[\s\S]*接着改好了/);

  // 删除非当前会话：当前对话与当前选择保持不变，列表刷新移除该项。
  const removable = { id: 'removable-1', title: '可删除会话', agent: 'claude', model: '', documentPath: 'doc-1', createdAt: 1, updatedAt: 2, messages: [] };
  stored.set(removable.id, removable);
  await openSessions();
  assert.ok(sessionRow(removable.id), '列表应包含可删除会话');
  clickDelete(removable.id); await tick(); await tick();
  assert.deepStrictEqual(sessionCalls.delete, [removable.id]);
  assert.strictEqual(activeSessionId(), firstSessionId, '删除非当前会话不改变当前会话');
  assert.match(doc.getElementById('ai-log').textContent, /接着改好了/);
  assert.ok(!sessionRow(removable.id), '已删除会话从列表移除');
  assert.strictEqual(sessionMask.hidden, false, '删除后弹窗保持打开');
  sessionCancel.click();

  await openSessions();
  await selectSession(other.id);
  assert.match(doc.getElementById('ai-log').textContent, /用户：另一页需求[\s\S]*另一页结果/);
  assert.strictEqual(calls.status.at(-1), '已切换到其它原型的会话，请重新在画布中选择元件');
  // 切换会话后旧选区不保留；未选中元件时仍可对话，基于页面大纲而不是旧选区。
  assert.strictEqual(await panel.send('旧选择不得复用'), true);
  assert.strictEqual(doc.getElementById('ai-target').textContent, '未选中元件 · 基于页面大纲对话', '旧选区不得复用');
  assert.deepStrictEqual(calls.context.at(-1), { sel: null, scope: 'auto' });
  assert.doesNotMatch(calls.run.at(-1).prompt, /data-ref=\\"r1\\"/, '旧选区不进入上下文');
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '好的', patches: [] } });
  await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle');
  await openSessions();
  clickDelete(other.id); await tick(); await tick();
  assert.deepStrictEqual(sessionCalls.delete, [removable.id, other.id]);
  assert.strictEqual(activeSessionId(), '', '删除当前会话后清空当前选择');
  assert.ok(!sessionRow(other.id), '已删除的当前会话从列表移除');
  assert.strictEqual(doc.getElementById('ai-log').textContent, '');
  sessionCancel.click();

  // 弹窗内「新会话」创建草稿会话后关闭弹窗并清空当前对话。
  await openSessions();
  const newCount = sessionCalls.new.length;
  sessionNewInDialog.click(); await tick(); await tick();
  assert.strictEqual(sessionCalls.new.length, newCount + 1);
  assert.strictEqual(sessionMask.hidden, true, '弹窗内新建会话后关闭弹窗');
  assert.strictEqual(activeSessionId(), '', '草稿会话不写入历史列表');
  assert.strictEqual(doc.getElementById('ai-log').textContent, '');
  assert.strictEqual(calls.status.at(-1), '已开始新会话');

  // 切换原型后延迟保存，首次点「再次保存」须先提示，取消后重试同一份内容不再提示。
  const inlineWarning = 'AI 生成的原型含内联脚本，请确认后保存';
  const html = '<!DOCTYPE html><html><body><script>document.title = "原型";</script></body></html>';
  const createdSaves = [];
  api.saveCreatedPrototype = async value => {
    createdSaves.push({ html: value, status: calls.status.at(-1) });
    return { ok: false, code: 'cancelled' };
  };
  const generateAfterSwitch = async value => {
    panel.openCreate();
    quick.value = '创建原型';
    quick.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter' }));
    await tick();
    assert.strictEqual(panel.phase(), 'running');
    assert.strictEqual(calls.run.at(-1).mode, 'create');
    documentKey = documentKey === 'doc-1|guest-2' ? 'doc-2|guest-1' : 'doc-1|guest-2';
    panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '已创建原型', html: value } });
    await tick();
    assert.strictEqual(calls.status.at(-1), '原型已切换，AI 生成结果待保存');
  };
  const statusBeforeCreate = calls.status.length;
  await generateAfterSwitch(html);
  assert.deepStrictEqual(createdSaves, []);
  assert.ok(!calls.status.slice(statusBeforeCreate).includes(inlineWarning));
  const saveCreated = doc.getElementById('ai-create-save');
  assert.strictEqual(saveCreated.hidden, false);
  saveCreated.click(); await tick();
  assert.deepStrictEqual(createdSaves, [{ html, status: inlineWarning }]);
  saveCreated.click(); await tick();
  assert.deepStrictEqual(createdSaves[1], { html, status: '已取消保存，AI 生成的原型尚未保存' });
  assert.strictEqual(calls.status.slice(statusBeforeCreate).filter(status => status === inlineWarning).length, 1);

  const nextHtml = html.replace('原型', '新原型');
  await generateAfterSwitch(nextHtml);
  assert.strictEqual(createdSaves.length, 2);
  saveCreated.click(); await tick();
  assert.deepStrictEqual(createdSaves[2], { html: nextHtml, status: inlineWarning });

  const legacy = new JSDOM('<div id="ai"></div>');
  const legacyDoc = legacy.window.document;
  const legacyPanel = AiPanel.create({ document: legacyDoc, mount: legacyDoc.getElementById('ai'), protocol, targets,
    api: { ...api, listSessions: undefined }, host });
  await legacyPanel.ready;
  assert.strictEqual(legacyDoc.getElementById('ai-session-list'), null);
  legacy.window.close();
  // 关闭 jsdom 窗口以清除请求计时器，避免测试进程无法退出
  dom.window.close();
  console.log('AI 页签状态机检查通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
