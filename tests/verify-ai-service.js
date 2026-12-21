'use strict';
/* AI 主进程服务：假 agent 驱动的运行、忙碌、取消、超时、退出码、环境与工作目录。 */
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-service-'));
const fake = path.join(__dirname, 'fixtures', 'fake-agent.js');
function makeService(extra) {
  const handlers = {}, events = [], logs = [];
  const ipc = { handle(name, fn) { handlers[name] = fn; }, on() {} };
  const win = { isDestroyed: () => false, webContents: { send: (channel, event) => { assert.strictEqual(channel, 'ai-event'); events.push(event); } } };
  const service = require('../ai-service')(ipc, Object.assign({
    app: { getPath: () => dir }, log: m => logs.push(m), getWindow: () => win,
    isTrustedSender: event => event === 'trusted',
    allowAgentOverride: true,
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', PE_AI_AGENT_OVERRIDE: JSON.stringify({ command: process.execPath, args: [fake] }) }),
    dialog: { showMessageBox: async () => ({ response: 1 }) }
  }, extra || {}));
  return { handlers, events, logs, service };
}
function waitTerminal(events, id, ms) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    (function poll() {
      const hit = events.find(e => e.requestId === id && e.type !== 'progress' && e.type !== 'delta');
      if (hit) return resolve(hit);
      if (Date.now() - started > (ms || 10000)) return reject(new Error('等待 AI 事件超时'));
      setTimeout(poll, 20);
    })();
  });
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return false; } }
(async function () {
  const s = makeService();
  assert.strictEqual((await s.handlers['ai-run']('stranger', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: 'x' })).code, 'denied');
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'nope' }, mode: 'edit', prompt: 'x' })).code, 'agent');
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'zzz', prompt: 'x' })).code, 'mode');
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: '' })).code, 'prompt');

  // 成功：结果来自 structured_output；子进程环境移除 ELECTRON_RUN_AS_NODE；工作目录为空目录并在结束后删除。
  let run = await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: 'FAKE_MODE:env 改成圆角' });
  assert.ok(run.ok && /^[a-f0-9]{16}$/.test(run.requestId));
  let done = await waitTerminal(s.events, run.requestId);
  assert.strictEqual(done.type, 'result', '首次运行应返回结果，实际：' + (done.message || ''));
  assert.strictEqual(done.data.env.runAsNode, null);
  assert.strictEqual(path.basename(done.data.env.cwd), run.requestId);
  assert.match(done.data.env.prompt, /改成圆角/, '提示词经 stdin 传入');
  assert.ok(s.events.some(e => e.requestId === run.requestId && e.type === 'progress'));
  await new Promise(r => setTimeout(r, 100));
  assert.ok(!fs.existsSync(path.join(dir, 'ai-work', run.requestId)), '工作目录已清理');

  // 忙碌与取消：取消后进程被结束。
  run = await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: 'FAKE_MODE:hang' });
  assert.strictEqual((await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: 'x' })).code, 'busy');
  await new Promise(r => setTimeout(r, 300));
  const pid = s.service.activePid();
  assert.ok(pid && alive(pid));
  assert.deepStrictEqual(await s.handlers['ai-cancel']('trusted', { requestId: run.requestId }), { ok: true });
  done = await waitTerminal(s.events, run.requestId);
  assert.deepStrictEqual([done.type, done.code], ['error', 'cancelled']);
  await new Promise(r => setTimeout(r, 1000));
  assert.ok(!alive(pid), '取消后进程树被结束');

  // 超时：设置最小 1 秒。
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { timeoutMs: 10 })).ok, false, '超时低于 1 秒被拒绝');
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { timeoutMs: 1000 })).ok, true);
  run = await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: 'FAKE_MODE:hang' });
  done = await waitTerminal(s.events, run.requestId, 5000);
  assert.deepStrictEqual([done.type, done.code], ['error', 'timeout']);
  assert.match(done.message, /超时（1 秒）/);
  await s.handlers['ai-save-settings']('trusted', { timeoutMs: 240000 });

  // 非零退出与未登录。
  run = await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: 'FAKE_MODE:fail' });
  done = await waitTerminal(s.events, run.requestId);
  assert.deepStrictEqual([done.type, done.code], ['error', 'exit']);
  assert.match(done.message, /退出码 3/);
  assert.ok(s.logs.some(m => /fake failure/.test(m)), 'stderr 写入日志');
  run = await s.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: 'FAKE_MODE:auth' });
  assert.strictEqual((await waitTerminal(s.events, run.requestId)).code, 'auth');

  // 设置持久化与默认值。
  const settings = await s.handlers['ai-get-settings']('trusted');
  // models：本机 CLI agent 的模型偏好（新建原型分支引入），默认为空对象，表示都用 CLI 默认模型。
  assert.deepStrictEqual(settings, { version: 2, defaultTarget: { type: 'cli', id: 'claude' }, timeoutMs: 240000, wholePageTimeoutMs: 600000,
    privacyAcknowledged: false, models: {}, keyStorage: 'session', providers: [] });
  assert.deepStrictEqual((await s.handlers['ai-save-settings']('trusted', { defaultTarget: { type: 'cli', id: 'codex' } })).settings.defaultTarget, { type: 'cli', id: 'codex' });
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { defaultTarget: { type: 'cli', id: 'evil' } })).ok, false);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8')).defaultTarget, { type: 'cli', id: 'codex' });
  assert.strictEqual(await s.handlers['ai-confirm-pending']('trusted', '保存'), 'discard', '按钮顺序：应用、放弃、取消');
  assert.strictEqual(await s.handlers['ai-confirm-privacy']('trusted'), false);

  // 隐私同意不能经渲染层 IPC 直接写入；只有确认对话框选择「继续」才记录。
  assert.strictEqual((await s.handlers['ai-save-settings']('trusted', { privacyAcknowledged: true })).ok, true);
  assert.strictEqual((await s.handlers['ai-get-settings']('trusted')).privacyAcknowledged, false, '渲染层不能经 ai-save-settings 绕过隐私确认');
  let privacyDialog = null;
  const consent = makeService({ dialog: { showMessageBox: async (win, dialogOptions) => { privacyDialog = dialogOptions; return { response: 0 }; } } });
  assert.strictEqual(await consent.handlers['ai-confirm-privacy']('trusted'), true);
  // 弹窗如实区分两个 agent 的隔离强度：Claude Code 工具全禁用；Codex 只有只读沙箱（仍可能读文件、加载全局配置）。
  assert.match(privacyDialog.detail, /Claude Code：内置工具和 MCP 全部禁用/);
  assert.match(privacyDialog.detail, /Codex：只启用只读沙箱.*仍可能读取本机文件.*全局配置/);
  assert.doesNotMatch(privacyDialog.detail, /Codex[^\n]*全部禁用/, '不能把 Codex 也说成全部禁用');
  assert.strictEqual((await consent.handlers['ai-get-settings']('trusted')).privacyAcknowledged, true, '确认「继续」后记录同意');

  // 没有覆盖时走解析器；解析失败报告未安装。
  const env = Object.assign({}, process.env); delete env.PE_AI_AGENT_OVERRIDE;
  const missing = makeService({ env, resolve: () => null, execFile: (cmd, args, opts, cb) => cb(new Error('nope')) });
  assert.strictEqual((await missing.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'codex' }, mode: 'edit', prompt: 'x' })).code, 'missing');
  const detected = await missing.handlers['ai-detect']('trusted');
  assert.deepStrictEqual(detected.agents.map(a => [a.id, a.available]), [['claude', false], ['codex', false]]);
  const found = makeService({ env, resolve: name => ({ command: name + '.exe', args: [] }), execFile: (cmd, args, opts, cb) => cb(null, cmd === 'claude.exe' ? '2.1.330 (Claude Code)\n' : 'codex-cli 0.167.0\n') });
  assert.deepStrictEqual((await found.handlers['ai-detect']('trusted')).agents.map(a => a.version), ['2.1.330 (Claude Code)', 'codex-cli 0.167.0']);

  // 生产默认不读取测试覆盖：未开启 allowAgentOverride（显式传 false）时，环境变量被忽略，只走解析器。
  const guarded = makeService({ allowAgentOverride: false, resolve: () => null });
  assert.strictEqual((await guarded.handlers['ai-run']('trusted', { target: { type: 'cli', id: 'claude' }, mode: 'edit', prompt: 'FAKE_MODE:success 不应启动' })).code, 'missing', '未开启覆盖时忽略 PE_AI_AGENT_OVERRIDE');
  s.service.cancelAll();
  console.log('AI 主进程服务运行、忙碌、取消、超时、退出、设置与探测检查通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
