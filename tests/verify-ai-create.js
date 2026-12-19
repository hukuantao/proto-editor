'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const protocol = require('../src/ai-protocol');
const AiPanel = require('../src/ai-panel');
const targets = require('../src/ai-targets');
const createService = require('../ai-service');

const html = '<!DOCTYPE html>\n<HTML><head><meta charset="UTF-8"></head><body><h1>登录</h1></body></HTML>\n';
const message = '已生成登录页';
const generated = { message, html };
const reserved = ['PROTO_EDITOR_PATCH_START', 'PROTO_EDITOR_PATCH_END', '__PROTO_EDITOR_PATCHES__',
  'proto-editor-patch-data', 'proto-editor-runtime', 'proto-editor-overrides'];
const flush = () => new Promise(resolve => setImmediate(resolve));

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-create-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('创建协议要求消息和 HTML，未知模式仍抛错', () => {
  const schema = protocol.schemaFor('create');
  assert.deepEqual(schema.required, ['message', 'html']);
  assert.equal(schema.additionalProperties, false);
  assert.throws(() => protocol.schemaFor('zzz'), { message: '未知的 AI 模式：zzz' });
});

test('创建提示词要求完整自包含 HTML、内联资源和无围栏 JSON', () => {
  const prompt = protocol.buildPrompt({ mode: 'create', instruction: '做一个登录页' });
  for (const requirement of ['做一个登录页', '自包含', '内联', '禁止外链', '<!DOCTYPE html>', '<html>', '<head>',
    '<meta charset="UTF-8">', '<body>', '</body>', '<base>', 'http-equiv="refresh"', 'iframe', 'object', 'embed',
    '表单提交', 'data:', '语义化英文', '原生内联脚本', 'data-pe-*', 'pe-', ...reserved,
    '{"message":"给用户看的一句说明","html":"完整 HTML 源码"}', '不要用代码块']) {
    assert.ok(prompt.includes(requirement), requirement);
  }
  assert.doesNotMatch(prompt, /补丁|patches|data-ref/);
});

test('创建结果解析兼容裸 JSON、JSON 围栏及对象', () => {
  const fence = String.fromCharCode(96).repeat(3);
  for (const reply of [JSON.stringify(generated), fence + 'json\n' + JSON.stringify(generated) + '\n' + fence, generated]) {
    assert.deepEqual(protocol.parseResult('create', reply), { ok: true, ...generated });
  }
});

test('创建结果拒绝非法 JSON、缺失字段、文字和 HTML 长度越界及保留标记', () => {
  const invalid = [
    ['不是 JSON', /JSON/], [{ message }, /HTML/], [{ message, html: '<html></html>' }, /HTML/],
    [{ message, html: '<html><body></body></html>' }, /HTML 少于 40 字符/],
    [{ message, html: html.replace(/body/g, 'div') }, /HTML/],
    [{ message: 'x'.repeat(2001), html }, /message/], [{ message: ' \n', html }, /message/],
    [{ message, html: html.repeat(5000) }, /HTML/], [{ message, html: html.replace('</HTML>', '') }, /HTML/],
    ...reserved.map(marker => [{ message, html: html.replace('</body>', marker + '</body>') }, /保留标记/])
  ];
  for (const [reply, error] of invalid) {
    const result = protocol.parseResult('create', reply);
    assert.equal(result.ok, false);
    assert.match(result.error, error);
  }
});

test('ai-run 创建和编辑分别使用整页与常规超时', async t => {
  const dir = tempDir(t), handlers = {};
  const service = createService({ handle: (name, handler) => { handlers[name] = handler; } }, {
    app: { getPath: () => dir },
    isTrustedSender: event => event === 'editor',
    resolve: command => ({ command, args: [] }),
    spawn() {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      return child;
    }
  });
  t.after(() => service.cancelAll());
  const scheduled = [];
  const originalSetTimeout = global.setTimeout;
  global.setTimeout = (fn, delay) => {
    scheduled.push(delay);
    return originalSetTimeout(fn, delay);
  };
  try {
    for (const mode of ['create', 'edit']) {
      // 合并后 ai-run 只接受 target。
      const response = await handlers['ai-run']('editor', { target: { type: 'cli', id: 'claude' }, mode, prompt: '生成' });
      assert.equal(response.ok, true, response.error);
      await handlers['ai-cancel']('editor', { requestId: response.requestId });
    }
  } finally {
    global.setTimeout = originalSetTimeout;
  }
  assert.deepEqual(scheduled, [600000, 240000]);
});

async function createPanel(t, apiOptions, hostOptions) {
  const dom = new JSDOM('<div id="mount"></div><div id="quick" hidden></div>');
  t.after(() => dom.window.close());
  const document = dom.window.document, get = id => document.getElementById(id), quick = get('quick');
  const calls = { runs: [], saved: [], opened: [], statuses: [], tabs: 0 };
  const aiPanel = AiPanel.create({
    document, mount: get('mount'), quickMount: quick, protocol, targets,
    api: {
      // 合并后设置只经 getSettings 读取，ai-detect 只返回 agent 列表。
      detect: async () => ({ agents: [{ id: 'claude', label: 'Claude', available: true }] }),
      getSettings: async () => ({ defaultTarget: { type: 'cli', id: 'claude' }, timeoutMs: 240000, privacyAcknowledged: true }),
      run: async payload => ({ ok: true, requestId: 'run-' + calls.runs.push(payload) }),
      saveCreatedPrototype: async value => {
        calls.saved.push(value);
        return { ok: true, path: 'login.html' };
      },
      ...apiOptions
    },
    host: {
      getDocumentKey: () => '',
      requestContext: async () => { throw new Error('创建不应读取编辑上下文'); },
      showTab: () => { calls.tabs++; },
      status: value => calls.statuses.push(value),
      openDocument: async file => { calls.opened.push(file); return true; },
      ...hostOptions
    }
  });
  await aiPanel.ready;
  function key(value) {
    get('ai-quick-input').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: value, bubbles: true }));
  }
  async function submit() {
    get('ai-quick-input').value = '做一个登录页';
    key('Enter');
    await flush();
  }
  async function result(data = generated) {
    aiPanel.handleEvent({ requestId: 'run-' + calls.runs.length, type: 'result', data });
    await flush();
  }
  return { aiPanel, calls, get, key, quick, submit, result, document };
}

test('无选中元件时面板入口可打开创建浮层，Esc 恢复编辑提示', async t => {
  const { aiPanel, calls, get, key, quick, document } = await createPanel(t);
  // 没有会话接口时不渲染历史会话入口与弹窗；页签头部的「新会话」仍只清空当前页签。
  assert.equal(get('ai-session-list'), null);
  assert.equal(get('ai-sessions'), null);
  assert.equal(get('ai-session-mask'), null);
  assert.ok(get('ai-new-session'));
  get('ai-create').click();
  assert.equal(calls.tabs, 1);
  assert.equal(quick.hidden, false);
  assert.equal(get('ai-quick-input').placeholder, '描述要创建的原型，Enter 生成，Esc 关闭');
  assert.equal(document.activeElement, get('ai-quick-input'));
  key('Escape');
  assert.equal(quick.hidden, true);
  assert.equal(get('ai-quick-input').placeholder, '让 AI 修改元件或提问，Enter 发送，Esc 关闭');
  aiPanel.openQuick();
  assert.equal(quick.hidden, false, '未选中元件也能打开快捷输入');
});

test('创建模式格式错误重试一次，成功后保存打开、保留日志并复位会话', async t => {
  const session = { id: 'old', title: '旧会话', updatedAt: 0, messages: [{ role: 'user', text: '旧编辑' }] };
  let appends = 0, sessionLists = 0, sessionChanges = 0;
  const { aiPanel, calls, get, submit, result } = await createPanel(t, {
    listSessions: async () => { sessionLists++; return { ok: true, sessions: [session] }; },
    loadSession: async () => { sessionChanges++; return { ok: true, session }; },
    newSession: async () => { sessionChanges++; return { ok: true }; },
    deleteSession: async () => { sessionChanges++; return { ok: true, deleted: true }; },
    appendSession: async () => { appends++; }
  });
  const dialog = get('ai-session-mask');
  const sessionRow = () => get('ai-session-list').querySelector('li[data-session-id="' + session.id + '"]');
  const activeSessionId = () => {
    const active = get('ai-session-list').querySelector('.ai-session-item.is-active');
    return active ? active.getAttribute('data-session-id') : '';
  };
  async function openSessions() { get('ai-sessions').click(); await flush(); assert.equal(dialog.hidden, false); }
  async function selectOldSession() {
    const row = sessionRow();
    assert.ok(row, '历史会话弹窗应列出旧会话');
    row.querySelector('.ai-session-open').click();
    await flush();
  }
  await openSessions();
  await selectOldSession();
  assert.equal(activeSessionId(), session.id);
  assert.equal(dialog.hidden, true, '选中历史会话后关闭弹窗');
  aiPanel.openCreate();
  await submit();
  assert.equal(calls.runs.length, 1);
  assert.equal(calls.runs[0].mode, 'create');
  assert.doesNotMatch(calls.runs[0].prompt, /旧编辑/);
  assert.equal(aiPanel.phase(), 'running');
  get('ai-new-session').click();
  await openSessions();
  sessionRow().querySelector('.ai-session-delete').click();
  sessionRow().querySelector('.ai-session-open').click();
  assert.equal(await aiPanel.send('编辑请求'), false);
  assert.equal(sessionChanges, 1);
  assert.equal(calls.statuses.at(-1), 'AI 正在生成，请先取消或等待完成');
  get('ai-session-cancel').click();
  await result('无效');
  assert.equal(calls.runs.length, 2);
  assert.equal(calls.runs[1].mode, 'create');
  assert.match(calls.runs[1].prompt, /上一次输出无效/);
  await result();
  assert.equal(aiPanel.phase(), 'idle');
  assert.deepEqual(calls.saved, [html]);
  assert.deepEqual(calls.opened, ['login.html']);
  assert.equal(calls.statuses.at(-1), '已保存：login.html');
  assert.equal(get('ai-create-save').hidden, true);
  assert.equal(activeSessionId(), '', '保存并打开新原型后复位当前会话');
  assert.match(get('ai-log').textContent, /已生成登录页/);
  assert.equal(appends, 0);
  assert.equal(sessionLists, 4);
});

test('第二次无效回复结束创建并记录原始回复前 500 字', async t => {
  const { aiPanel, calls, get, submit, result } = await createPanel(t);
  aiPanel.openCreate();
  await submit();
  await result('无效');
  const reply = 'x'.repeat(500) + '截断';
  await result(reply);
  assert.equal(aiPanel.phase(), 'idle');
  assert.equal(calls.runs.length, 2);
  assert.deepEqual(calls.saved, []);
  assert.match(get('ai-log').textContent, /AI 输出无效：/);
  assert.ok(get('ai-log').textContent.endsWith(reply.slice(0, 500)));
});

test('创建结果在发送后切换原型时只保留 HTML，支持再次保存', async t => {
  let documentKey = 'old.html|guest-1', confirmPrivacy;
  const { aiPanel, calls, get, submit, result } = await createPanel(t, {
    getSettings: async () => ({ defaultTarget: { type: 'cli', id: 'claude' }, timeoutMs: 240000, privacyAcknowledged: false }),
    confirmPrivacy: () => new Promise(resolve => { confirmPrivacy = resolve; })
  }, { getDocumentKey: () => documentKey });
  aiPanel.openCreate();
  await submit();
  // 首个 await 尚未结束时换文档，确保比对使用发送时的路径。
  documentKey = 'other.html|guest-2';
  confirmPrivacy(true);
  await flush();
  await result();
  assert.equal(aiPanel.phase(), 'idle');
  assert.deepEqual(calls.saved, []);
  assert.deepEqual(calls.opened, []);
  assert.equal(calls.statuses.at(-1), '原型已切换，AI 生成结果待保存');
  const retry = get('ai-create-save');
  assert.equal(retry.hidden, false);
  assert.equal(retry.disabled, false);
  retry.click();
  await flush();
  assert.deepEqual(calls.saved, [html]);
  assert.deepEqual(calls.opened, ['login.html']);
  assert.equal(retry.hidden, true);
});

test('同一原型只更换预览会话时继续自动保存创建结果', async t => {
  let documentKey = 'same.html|guest-1';
  const { aiPanel, calls, submit, result } = await createPanel(t, {}, { getDocumentKey: () => documentKey });
  aiPanel.openCreate();
  await submit();
  documentKey = 'same.html|guest-2';
  await result();
  assert.deepEqual(calls.saved, [html]);
});

test('取消保存和保存错误保留 HTML，可点击再次保存直至成功', async t => {
  const writes = [], responses = [{ ok: false, code: 'cancelled' }, { ok: false, error: '目标文件已存在' },
    { ok: true, path: 'fallback/login.html', warning: '已改用备用目录' }];
  const { aiPanel, calls, get, submit, result } = await createPanel(t, {
    saveCreatedPrototype: async value => { writes.push(value); return responses.shift(); }
  });
  aiPanel.openCreate();
  await submit();
  await result();
  const retry = get('ai-create-save');
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, '再次保存');
  assert.equal(calls.statuses.at(-1), '已取消保存，AI 生成的原型尚未保存');
  assert.deepEqual(calls.opened, []);
  retry.click();
  await flush();
  assert.equal(retry.hidden, false);
  assert.equal(calls.statuses.at(-1), '目标文件已存在');
  retry.click();
  await flush();
  assert.deepEqual(writes, [html, html, html]);
  assert.deepEqual(calls.opened, ['fallback/login.html']);
  assert.equal(calls.statuses.at(-1), '已改用备用目录');
  assert.equal(retry.hidden, true);
});

test('磁盘保存成功但打开失败时仍提示已保存位置', async t => {
  for (const openDocument of [async () => false, async () => { throw new Error('打开失败'); }]) {
    const { aiPanel, calls, get, submit, result } = await createPanel(t, {}, { openDocument });
    aiPanel.openCreate();
    await submit();
    await result();
    assert.deepEqual(calls.saved, [html]);
    assert.equal(calls.statuses.at(-1), '原型已保存：login.html');
    assert.equal(get('ai-create-save').hidden, true);
  }
});

test('空画布和菜单打开创建浮层，保存后由编辑器打开真实路径', async t => {
  const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const { window } = new JSDOM(source('src/index.html'), { runScripts: 'outside-only' });
  t.after(() => window.close());
  const get = id => window.document.getElementById(id);
  const target = 'C:/example/login.html', calls = [];
  let dispatchMenu, dispatchAi;
  window.pe = {
    getRuntime: async () => ({}),
    onMenuAction: callback => { dispatchMenu = callback; },
    ai: {
      detect: async () => ({ agents: [{ id: 'codex', label: 'Codex', available: true }] }),
      getSettings: async () => ({ defaultTarget: { type: 'cli', id: 'codex' }, timeoutMs: 240000, privacyAcknowledged: true }),
      onEvent: callback => { dispatchAi = callback; },
      run: async ({ mode }) => { calls.push(['run', mode]); return { ok: true, requestId: 'create' }; },
      saveCreatedPrototype: async value => { calls.push(['save', value]); return { ok: true, path: target }; }
    },
    openRecentFile: async file => {
      calls.push(['open', file]);
      return { ok: true, path: file, clean: html, patches: [], revision: 'created' };
    },
    writePreview: async ({ source, content }) => {
      calls.push(['stage', source, content]);
      return { ok: true, file: 'C:/example/.pe-preview-login.html' };
    }
  };
  // 与 index.html 一致：ai-targets 在 ai-panel 之前加载，编辑器才会创建 AI 页签。
  for (const script of ['component-library', 'panel-controls', 'ai-protocol', 'ai-targets', 'ai-panel', 'editor']) {
    window.eval(source('src/' + script + '.js'));
  }
  await flush();
  const quick = get('ai-quick'), field = get('ai-quick-input');
  const key = value => field.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true }));
  get('btn-ai-create-canvas').click();
  assert.equal(quick.hidden, false);
  assert.equal(get('inspector-ai').hidden, false);
  key('Escape');
  dispatchMenu('ai-create');
  assert.equal(quick.hidden, false);
  field.value = '做一个登录页';
  key('Enter');
  await flush();
  dispatchAi({ type: 'result', requestId: 'create', data: generated });
  await flush();
  assert.deepEqual(calls, [['run', 'create'], ['save', html], ['open', target], ['stage', target, html]]);
  assert.equal(get('file-path').textContent, target);
  assert.equal(get('btn-save').disabled, false);
});

test('保存 IPC 鉴权、校验、取消、排他写入和预览登记', async t => {
  const dir = tempDir(t), handlers = {};
  let editor, selected, dialogCalls = 0, fileMenu;
  const electron = {
    app: { getPath: name => path.join(dir, name), whenReady: () => Promise.resolve(), on() {} },
    BrowserWindow: class {
      constructor() { editor = this; this.webContents = { mainFrame: {}, send() {} }; }
      loadFile() {} on() {}
    },
    ipcMain: { handle: (name, callback) => { handlers[name] = callback; }, on() {} },
    dialog: { showSaveDialog: async (parent, options) => {
      dialogCalls++;
      assert.equal(parent, editor);
      assert.equal(options.title, '保存 AI 生成的原型');
      assert.equal(options.defaultPath, 'AI生成原型.html');
      assert.deepEqual(options.filters.map(filter => filter.extensions), [['html']]);
      return selected;
    } },
    Menu: { buildFromTemplate: value => value, setApplicationMenu: template => { fileMenu = template[0].submenu; } }
  };
  const originalLoad = Module._load;
  let main;
  try {
    Module._load = function (name) { return name === 'electron' ? electron : originalLoad.apply(this, arguments); };
    main = require('../main');
  } finally {
    Module._load = originalLoad;
  }
  await flush();
  assert.ok(fileMenu.some(item => item.label === '用 AI 创建原型…'));
  const save = handlers['ai-save-created'];
  assert.equal(typeof save, 'function');
  const sender = editor.webContents, trusted = { sender, senderFrame: sender.mainFrame };
  assert.deepEqual(await save({ sender, senderFrame: {} }, { html }), { ok: false, error: '拒绝访问' });
  for (const invalid of [null, '', '<body></body>', '<html>', '<html></html>', '<html><body></body></html>',
    html.replace(/body/g, 'div'), html.repeat(5000), ...reserved.map(marker => html + marker)]) {
    assert.deepEqual(await save(trusted, { html: invalid }), { ok: false, code: 'invalid', error: '原型内容无效' });
  }
  assert.equal(dialogCalls, 0);
  selected = { canceled: true };
  assert.deepEqual(await save(trusted, { html }), { ok: false, code: 'cancelled' });

  const existing = path.join(dir, 'existing.html');
  fs.writeFileSync(existing, '已有内容');
  selected = { canceled: false, filePath: existing };
  assert.deepEqual(await save(trusted, { html }), {
    ok: false, code: 'exists', error: '目标文件已存在，请换一个位置或文件名。'
  });
  assert.equal(fs.readFileSync(existing, 'utf8'), '已有内容');

  const target = path.join(dir, 'login.html');
  selected = { canceled: false, filePath: path.join(dir, 'absent', '..', 'login.html') };
  assert.deepEqual(await save(trusted, { html }), { ok: true, path: target });
  assert.equal(fs.readFileSync(target, 'utf8'), html);
  assert.equal(main.loadRecentFiles()[0], target);
  assert.equal((await handlers['register-preview-session'](trusted, { path: target, sequence: 1 })).ok, true);
  const opened = await handlers['open-recent-file'](trusted, target);
  assert.equal(opened.clean, html);
  assert.deepEqual(opened.patches, []);

  selected = { canceled: false, filePath: path.join(dir, 'missing', 'fallback.html') };
  const appExports = path.resolve(__dirname, '..', 'exports');
  const originalMkdir = fs.mkdirSync;
  fs.mkdirSync = function (candidate) {
    if (candidate === appExports) throw Object.assign(new Error('目录不可写'), { code: 'EACCES' });
    return originalMkdir.apply(this, arguments);
  };
  try {
    const result = await save(trusted, { html });
    const fallback = path.join(dir, 'userData', 'exports', 'fallback.html');
    assert.equal(result.ok, true, result.error);
    assert.equal(result.path, fallback);
    assert.ok(result.warning.includes(fallback));
    assert.equal(fs.readFileSync(fallback, 'utf8'), html);
    assert.equal(main.loadRecentFiles()[0], fallback);
  } finally {
    fs.mkdirSync = originalMkdir;
  }
});
