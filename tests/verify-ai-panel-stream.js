'use strict';
/* AI 页签交互增强：流式文本与思考过程、消息操作、上下文范围、全选与快捷指令。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const protocol = require('../src/ai-protocol');
const targets = require('../src/ai-targets');
const AiPanel = require('../src/ai-panel');

const dom = new JSDOM('<div id="ai"></div>');
const doc = dom.window.document;
const tick = () => new Promise(r => setTimeout(r, 0));
const style = (ref, value) => ({ op: 'style', ref, value: null, css: [{ property: 'border-radius', value }], name: null, groups: null });

(async function () {
  try {
  const calls = { run: [], context: [], preview: [], discard: [], commit: [], status: [] };
  let runCount = 0;
  const api = {
    detect: async () => ({ agents: [{ id: 'claude', label: 'Claude Code', available: true }] }),
    getSettings: async () => ({ version: 2, defaultTarget: { type: 'cli', id: 'claude' }, privacyAcknowledged: true, providers: [], models: {} }),
    saveSettings: async s => ({ ok: true, settings: s }),
    confirmPrivacy: async () => true,
    confirmPending: async () => 'cancel',
    run: async payload => { calls.run.push(payload); return { ok: true, requestId: 'req-' + (++runCount) }; },
    cancel: async () => ({ ok: true })
  };
  const host = {
    getDocumentKey: () => 'doc.html|guest-1',
    requestContext: async (sel, scope) => {
      calls.context.push({ sel, scope });
      return { ok: true, refs: sel ? { r1: '#btn' } : {}, context: sel
        ? { selected: [{ ref: 'r1', html: '<button data-ref="r1">提交</button>', styles: { 'border-radius': '0px' } }] }
        : { selected: [], outline: [{ ref: 'r0', tag: 'body', text: '页面大纲' }] } };
    },
    preview: async (patches, id) => { calls.preview.push({ patches, id }); return { ok: true, results: patches.map((p, index) => ({ index, ok: true, reason: '' })) }; },
    discard: async id => { calls.discard.push(id); return true; },
    commit: batch => calls.commit.push(batch),
    pendingChanged: () => {},
    status: text => calls.status.push(text),
    showTab: () => {},
    openSettings: () => {}
  };
  const panel = AiPanel.create({ document: doc, mount: doc.getElementById('ai'), protocol, targets, api, host });
  await panel.ready;
  panel.setSelection({ selector: '#btn', hint: '提交按钮' });

  // 上下文范围默认自动，切换后传给宿主。
  const scope = doc.getElementById('ai-scope');
  assert.strictEqual(scope.value, 'auto');
  scope.value = 'selected';
  scope.dispatchEvent(new dom.window.Event('change'));
  assert.strictEqual(await panel.send('改成圆角'), true);
  assert.strictEqual(calls.context[0].scope, 'selected');

  // 思考过程流式展示；开始输出正文后自动收起，但内容保留。
  panel.handleEvent({ requestId: 'req-1', type: 'delta', channel: 'thinking', text: '先看' });
  panel.handleEvent({ requestId: 'req-1', type: 'delta', channel: 'thinking', text: '样式' });
  let thinking = doc.querySelector('#ai-log .ai-thinking');
  assert.strictEqual(thinking.hidden, false);
  assert.strictEqual(thinking.open, true, '思考过程流式输出时自动展开');
  assert.strictEqual(doc.querySelector('#ai-log .ai-thinking-body').textContent, '先看样式');
  assert.strictEqual(doc.querySelector('#ai-log .ai-msg-assistant .ai-msg-body').textContent, '');
  panel.handleEvent({ requestId: 'req-1', type: 'delta', channel: 'text', text: '好的，' });
  panel.handleEvent({ requestId: 'req-1', type: 'delta', channel: 'text', text: '这就改' });
  assert.strictEqual(thinking.open, false, '正文开始输出后思考过程自动收起');
  assert.strictEqual(doc.querySelector('#ai-log .ai-msg-assistant .ai-msg-body').textContent, '好的，这就改');
  panel.handleEvent({ requestId: 'req-1', type: 'result', data: { message: '已改为圆角\n\n- 圆角 12px\n- **保留阴影**', patches: [style('r1', '12px'), style('r1', '13px')] } });
  await tick(); await tick();
  const assistantBubbles = doc.querySelectorAll('#ai-log .ai-msg-assistant');
  assert.strictEqual(assistantBubbles.length, 1, '结果复用流式气泡，不重复渲染');
  assert.strictEqual(doc.querySelector('#ai-log .ai-thinking-body').textContent, '先看样式');
  assert.ok(doc.querySelector('#ai-log .ai-msg-assistant .ai-msg-body li'), '助手消息按 Markdown 列表渲染');
  assert.ok(doc.querySelector('#ai-log .ai-msg-assistant .ai-msg-body strong'), '助手消息按 Markdown 粗体渲染');
  assert.strictEqual(panel.phase(), 'pending');

  // 全选/全不选：一次重算预览。
  const selectAll = doc.getElementById('ai-select-all');
  assert.strictEqual(selectAll.checked, true);
  assert.match(doc.querySelector('.ai-pending-title').textContent, /已选 2 \/ 2/);
  selectAll.click(); await tick(); await tick();
  assert.strictEqual(selectAll.checked, false);
  assert.strictEqual(calls.preview.at(-1), calls.preview[0], '取消全选后不再预览');
  assert.strictEqual(panel.hasPending(), false);
  selectAll.click(); await tick(); await tick();
  assert.strictEqual(selectAll.checked, true);
  assert.strictEqual(calls.preview.at(-1).patches.length, 2);
  assert.match(doc.querySelector('.ai-pending-title').textContent, /已选 2 \/ 2/);
  await panel.discard();
  assert.strictEqual(panel.phase(), 'idle');

  // 用户消息：编辑把文本放回输入框；重发再次发送同一指令。
  const userBubble = doc.querySelector('#ai-log .ai-msg-user');
  const actions = Array.from(userBubble.querySelectorAll('.ai-msg-action'), b => b.textContent);
  assert.deepStrictEqual(actions, ['编辑', '重发', '复制']);
  actions.length = 0;
  userBubble.querySelector('.ai-msg-action').click();
  assert.strictEqual(doc.getElementById('ai-input').value, '改成圆角');
  const runsBeforeResend = calls.run.length;
  userBubble.querySelectorAll('.ai-msg-action')[1].click();
  await tick(); await tick();
  assert.strictEqual(calls.run.length, runsBeforeResend + 1, '重发再次发送同一指令');
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '已改好', patches: [] } });
  await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle');

  // 错误消息带「重试」，点击后按上一条指令重新发送。
  await panel.send('再加阴影');
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'error', code: 'agent', message: '请求失败' });
  const errorBubble = Array.from(doc.querySelectorAll('#ai-log .ai-msg-error')).pop();
  const retry = errorBubble.querySelector('.ai-msg-action');
  assert.strictEqual(retry.textContent, '重试');
  const runsBeforeRetry = calls.run.length;
  retry.click(); await tick(); await tick();
  assert.strictEqual(calls.run.length, runsBeforeRetry + 1);
  assert.match(calls.run.at(-1).prompt, /再加阴影/);

  // 快捷指令：点击填入输入框，可继续编辑。
  const chip = doc.querySelector('.ai-template');
  chip.click();
  assert.strictEqual(doc.getElementById('ai-input').value, chip.textContent);

  // 取消勾选全部项时标题同步显示已选数量。
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '两处', patches: [style('r1', '5px')] } });
  await tick(); await tick();
  assert.match(doc.querySelector('.ai-pending-title').textContent, /已选 1 \/ 1/);

  // 未选中元件时仍可对话：不要求选区，范围回退为页面大纲，空补丁视为普通回答。
  await panel.discard();
  panel.setSelection(null);
  assert.strictEqual(doc.getElementById('ai-scope').disabled, true, '未选中元件时范围锁定为页面大纲');
  assert.strictEqual(doc.getElementById('ai-send').disabled, false, '未选中元件仍可发送');
  assert.strictEqual(await panel.send('这个页面怎么优化'), true);
  assert.deepStrictEqual(calls.context.at(-1), { sel: null, scope: 'auto' });
  assert.match(calls.run.at(-1).prompt, /页面大纲/, '未选中元件时上下文带页面大纲');
  const previewsBeforeAnswer = calls.preview.length;
  panel.handleEvent({ requestId: 'req-' + runCount, type: 'result', data: { message: '建议统一间距', patches: [] } });
  await tick(); await tick();
  assert.strictEqual(panel.phase(), 'idle', '空补丁回答正常结束，不报错');
  assert.strictEqual(calls.preview.length, previewsBeforeAnswer, '空补丁回答不触发预览');
  assert.match(Array.from(doc.querySelectorAll('#ai-log .ai-msg-assistant .ai-msg-body')).pop().textContent, /建议统一间距/);

  console.log('AI 页签流式与交互增强检查通过');
  } finally { dom.window.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
