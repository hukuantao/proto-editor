'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const claude = require('../ai-adapters/claude');
const codex = require('../ai-adapters/codex');
const createService = require('../ai-service');
const protocol = require('../src/ai-protocol');
const AiPanel = require('../src/ai-panel');
const targets = require('../src/ai-targets');

test('适配器提供静态预设，只有非空字符串才改变参数', () => {
  for (const [adapter, ids, modelArgs] of [
    [claude, ['opus', 'sonnet', 'haiku'], ['--model', 'vendor/model:1']],
    [codex, ['gpt-5-codex', 'gpt-5', 'gpt-5-mini'], ['-m', 'vendor/model:1']]
  ]) {
    assert.ok(Array.isArray(adapter.models), adapter.id + ' 应提供模型预设');
    const models = new Map(adapter.models.map(({ id, label }) => [id, label]));
    for (const id of ids) assert.ok(models.get(id), adapter.id + ' 缺少预设 ' + id);
    const options = { schema: { type: 'object' }, schemaFile: 'S.json', workDir: 'W' };
    const defaultArgs = adapter.buildArgs(options);
    for (const model of ['', null, 42]) {
      assert.deepStrictEqual(adapter.buildArgs({ ...options, model }), defaultArgs);
    }
    const args = adapter.buildArgs({ ...options, model: modelArgs[1] });
    const flag = args.indexOf(modelArgs[0]);
    assert.ok(flag >= 0, adapter.id + ' 应传模型选项');
    assert.deepStrictEqual(args.slice(flag, flag + 2), modelArgs);
    assert.deepStrictEqual(args.slice(0, flag).concat(args.slice(flag + 2)), defaultArgs);
    if (adapter === codex) {
      assert.strictEqual(args[0], 'exec');
      assert.strictEqual(args.at(-1), '-');
    }
  }
});

function service(dir, extra) {
  const handlers = {};
  createService({ handle(name, callback) { handlers[name] = callback; } }, {
    app: { getPath: () => dir },
    isTrustedSender: event => event === 'editor',
    resolve: command => ({ command, args: [] }),
    execFile: (command, args, options, callback) => callback(null, command + ' 1.0\n'),
    ...extra
  });
  return (name, payload, sender = 'editor') => handlers['ai-' + name](sender, payload);
}

test('ai-run 拒绝非法模型且不调用 spawn，合法模型传给适配器', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-model-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const invoke = service(dir, {
    spawn(command, args) {
      calls.push({ command, args });
      throw new Error('离线测试不启动进程');
    }
  });
  // 合并后 ai-run 只接受 target；本机 agent 的模型随目标一起传入。
  const payload = (agent, model) => ({ target: { type: 'cli', id: agent, model }, mode: 'edit', prompt: 'x' });
  const rejected = [];
  for (const model of ['bad model!', '-bad', 'x\ny', 'x\n', 'x'.repeat(101), null, 123]) {
    rejected.push(await invoke('run', payload('claude', model)));
  }
  assert.strictEqual(calls.length, 0, '非法模型不得调用 spawn');
  for (const result of rejected) {
    assert.deepStrictEqual(result, { ok: false, code: 'model', error: '模型名称无效' });
  }
  assert.strictEqual((await invoke('run', payload('claude', 'opus'), 'guest')).code, 'denied');
  assert.deepStrictEqual(calls, []);
  const customModel = 'provider/model.v1:beta-'.padEnd(100, 'x');
  for (const [agent, model, flag] of [
    ['claude', 'opus', '--model'], ['codex', customModel, '-m'], ['codex', '', '-m'], ['claude', undefined, '--model']
  ]) {
    assert.strictEqual((await invoke('run', payload(agent, model))).code, 'spawn');
    const { command, args } = calls.at(-1);
    assert.strictEqual(command, agent);
    const position = args.indexOf(flag);
    if (model) assert.deepStrictEqual(args.slice(position, position + 2), [flag, model]);
    else assert.strictEqual(position, -1);
  }
});

test('Claude 模型列表读取用户设置中的别名映射与 modelSettings', () => {
  const settings = {
    env: {
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-haiku-5-5',
      ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-sonnet-5-5',
      ANTHROPIC_MODEL: 'ignored'
    },
    modelSettings: { 'claude-opus-5-5': { effortLevel: 'high' }, 'claude-extra': {} }
  };
  const models = claude.listModels({ homeDir: '/home/test', readFile: () => JSON.stringify(settings) });
  assert.deepStrictEqual(models, [
    { id: 'opus', label: 'Opus · claude-opus-5-5' },
    { id: 'sonnet', label: 'Sonnet · claude-haiku-5-5' },
    { id: 'haiku', label: 'Haiku' },
    { id: 'fable', label: 'Fable · claude-sonnet-5-5' },
    { id: 'claude-extra', label: 'claude-extra' }
  ]);
  assert.deepStrictEqual(claude.listModels({ homeDir: '/home/test', readFile: () => '{bad' }), claude.models);
  assert.deepStrictEqual(claude.listModels({ homeDir: '/home/test', readFile: () => '{"env":{}}' }).map(m => m.id), ['opus', 'sonnet', 'haiku']);
});

test('Codex 模型列表解析模型目录并按优先级过滤', async () => {
  const catalog = '\uFEFF' + JSON.stringify({ models: [
    { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2 Astra', priority: 1002, visibility: 'list', supported_in_api: true },
    { slug: 'hidden', display_name: 'Hidden', priority: 1, visibility: 'hide', supported_in_api: true },
    { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', priority: 1000, visibility: 'list', supported_in_api: true },
    { slug: 'no-api', display_name: 'No API', priority: 1001, visibility: 'list', supported_in_api: false },
    { slug: 'gpt-6.3-astra', display_name: 'Duplicate', priority: 1000, visibility: 'list', supported_in_api: true }
  ] });
  const expected = [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' }, { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' }];
  assert.deepStrictEqual(codex.parseModels(catalog), expected);
  assert.deepStrictEqual(codex.parseModels('not json'), codex.models);
  assert.deepStrictEqual(codex.parseModels('{"models":[]}'), codex.models);
  const calls = [];
  const listed = await codex.listModels({ command: 'codex', commandArgs: ['--foo'],
    execFile: (command, args, options, callback) => { calls.push([command, args]); callback(null, catalog); } });
  assert.deepStrictEqual(listed, expected);
  assert.deepStrictEqual(calls[0][1], ['--foo', 'debug', 'models']);
  assert.deepStrictEqual(await codex.listModels({ execFile: (c, a, o, cb) => cb(new Error('x')) }), codex.models);
  assert.deepStrictEqual(await codex.listModels({}), codex.models);
});

test('ai-detect 返回 CLI 实际可用模型，读取失败回退静态预设', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-detect-models-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-detect-home-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({
    env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5', ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-haiku-5-5' }
  }));
  const catalog = JSON.stringify({ models: [
    { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', priority: 1000, visibility: 'list', supported_in_api: true }
  ] });
  const invoke = service(dir, {
    homeDir: home,
    execFile: (command, args, options, callback) => args.includes('debug') ? callback(null, catalog) : callback(null, command + ' 1.0\n')
  });
  const byId = Object.fromEntries((await invoke('detect')).agents.map(a => [a.id, a]));
  assert.ok(byId.claude.available && byId.codex.available);
  assert.ok(byId.claude.models.some(m => m.id === 'opus' && /claude-opus-5-5/.test(m.label)), 'Claude 读取用户设置映射');
  assert.deepStrictEqual(byId.codex.models, [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' }]);
  const fallback = service(dir, {
    homeDir: home,
    execFile: (command, args, options, callback) => args.includes('debug') ? callback(new Error('失败')) : callback(null, command + ' 1.0\n')
  });
  const fb = Object.fromEntries((await fallback('detect')).agents.map(a => [a.id, a]));
  assert.deepStrictEqual(fb.codex.models, codex.models, '目录读取失败回退静态预设');
});

test('模型偏好校验后写盘，由新建服务回读，ai-detect 附带模型预设', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-model-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'ai-settings.json');
  fs.writeFileSync(file, JSON.stringify({ defaultAgent: 'codex', privacyAcknowledged: true }));
  const invoke = service(dir);
  // 合并后设置只经 ai-get-settings 读取；旧 v1 文件迁移为 defaultTarget。
  const initial = await invoke('get-settings');
  assert.deepStrictEqual(initial.defaultTarget, { type: 'cli', id: 'codex' }, '兼容没有 models 的旧设置');
  assert.strictEqual(initial.privacyAcknowledged, true);
  assert.deepStrictEqual(initial.models, {});
  const models = { claude: 'opus', codex: '' };
  assert.deepStrictEqual((await invoke('save-settings', { models })).settings.models, models);
  for (const invalid of [null, [], 'opus', new Date(0), new Map(), { unknown: 'opus' }, { claude: 'bad model!' }, { codex: null }]) {
    assert.strictEqual((await invoke('save-settings', { models: invalid })).ok, false, '应拒绝 ' + Object.prototype.toString.call(invalid));
  }
  assert.strictEqual((await invoke('save-settings', { models: { claude: 'sonnet' } }, 'guest')).ok, false);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).models, models);
  const restored = service(dir, { resolve: () => null });
  assert.deepStrictEqual((await restored('get-settings')).models, models);
  const detected = await restored('detect');
  assert.deepStrictEqual(detected.agents.map(a => [a.id, a.available, a.models]), [
    ['claude', false, claude.models], ['codex', false, codex.models]
  ]);
  assert.deepStrictEqual(await restored('detect', undefined, 'guest'), { agents: [] });
});

test('模型面板切换 agent 即回显，支持自定义、默认值和运行载荷', async t => {
  const dom = new JSDOM('<div id="ai"></div>');
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const settings = { defaultAgent: 'claude', timeoutMs: 240000, privacyAcknowledged: true, models: { claude: 'opus', codex: 'vendor/model' } };
  const runs = [], saved = [], statuses = [];
  let acceptRequest = false;
  const panel = AiPanel.create({
    document: doc, mount: doc.getElementById('ai'), protocol, targets,
    api: {
      detect: async () => ({ agents: [claude, codex].map(({ id, label, models }) => ({ id, label, models, available: true })), settings }),
      getSettings: async () => settings,
      saveSettings: async partial => {
        saved.push(partial);
        return { ok: true, settings: { ...settings, ...partial }, warning: partial.models ? '仅本次运行有效' : undefined };
      },
      run: async payload => {
        runs.push(payload);
        return acceptRequest ? { ok: true, requestId: 'req-' + runs.length } : { ok: false, error: '离线测试不启动进程' };
      }
    },
    host: {
      status: message => statuses.push(message),
      requestContext: async () => ({ ok: true, context: {}, refs: {} }),
      getDocumentKey: () => 'doc'
    }
  });
  await panel.ready;
  panel.setSelection({ selector: '#button' });
  const agent = doc.getElementById('ai-agent');
  const model = doc.getElementById('ai-model');
  const custom = doc.getElementById('ai-model-custom');
  assert.ok(model && custom, '面板应提供模型下拉与自定义输入');
  const change = (el, value) => { el.value = value; el.dispatchEvent(new dom.window.Event('change')); };
  assert.strictEqual(model.value, 'opus');
  assert.strictEqual(custom.hidden, true);
  await panel.send('使用 Claude 预设');
  assert.deepStrictEqual(runs.at(-1).target, { type: 'cli', id: 'claude', model: 'opus' });
  change(model, 'sonnet');
  assert.deepStrictEqual(saved.at(-1).models, { claude: 'sonnet', codex: 'vendor/model' });

  change(agent, 'cli:codex');
  assert.ok(Array.from(model.options).some(option => option.value === 'gpt-5'));
  assert.ok(Array.from(model.options).every(option => option.value !== 'opus'));
  assert.strictEqual(custom.hidden, false);
  assert.strictEqual(custom.value, 'vendor/model');
  change(custom, 'bad model!');
  assert.strictEqual(statuses.at(-1), '模型名称无效');
  assert.strictEqual(await panel.send('非法自定义模型'), false);
  assert.strictEqual(runs.length, 1);
  change(custom, 'vendor/gpt:2');
  await panel.send('使用 Codex 自定义模型');
  assert.deepStrictEqual(runs.at(-1).target, { type: 'cli', id: 'codex', model: 'vendor/gpt:2' });
  assert.deepStrictEqual(saved.at(-1).models, { claude: 'sonnet', codex: 'vendor/gpt:2' });
  assert.ok(statuses.includes('仅本次运行有效'));
  change(agent, 'cli:claude');
  assert.strictEqual(model.value, 'sonnet');
  change(agent, 'cli:codex');
  assert.strictEqual(custom.value, 'vendor/gpt:2');
  change(model, '');
  assert.strictEqual(custom.hidden, true);
  await panel.send('使用 CLI 默认模型');
  assert.deepStrictEqual(runs.at(-1).target, { type: 'cli', id: 'codex' }, 'CLI 默认模型不附带 model');
  assert.deepStrictEqual(saved.at(-1).models, { claude: 'sonnet', codex: '' });

  const customOption = Array.from(model.options).find(option => option.textContent === '自定义…');
  assert.ok(customOption);
  change(model, customOption.value);
  assert.strictEqual(custom.hidden, false);
  change(custom, 'new/model');
  acceptRequest = true;
  assert.strictEqual(await panel.send('用新自定义模型运行'), true);
  const requestId = 'req-' + runs.length;
  change(agent, 'cli:claude');
  panel.handleEvent({ requestId, type: 'result', data: '无效格式' });
  assert.deepStrictEqual(runs.at(-1).target, { type: 'cli', id: 'codex', model: 'new/model' }, '重试沿用原请求的模型');
  assert.match(runs.at(-1).prompt, /上一次输出无效/);
});
