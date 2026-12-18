'use strict';
/* AI 图片输入：协议校验、适配器/服务商图片载荷、会话保存与面板附件交互。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');
const protocol = require('../src/ai-protocol');
const targets = require('../src/ai-targets');
const AiPanel = require('../src/ai-panel');
const claude = require('../ai-adapters/claude');
const codex = require('../ai-adapters/codex');
const openai = require('../ai-providers/openai');
const anthropic = require('../ai-providers/anthropic');
const createSessions = require('../ai-sessions');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const img = { mediaType: 'image/png', data: PNG, name: 'shot.png' };
const tick = () => new Promise(r => setTimeout(r, 0));

async function main() {
  // 1. 协议层：图片校验与大小限制。
  assert.deepStrictEqual(protocol.normalizeImages([]), { ok: true, images: [] });
  assert.deepStrictEqual(protocol.normalizeImages(undefined), { ok: true, images: [] });
  const normalized = protocol.normalizeImages([img]);
  assert.strictEqual(normalized.ok, true);
  assert.deepStrictEqual(normalized.images, [{ mediaType: 'image/png', data: PNG, name: 'shot.png' }]);
  assert.strictEqual(protocol.normalizeImages([{ mediaType: 'image/jpeg', data: PNG }]).images[0].name, '');
  assert.strictEqual(protocol.normalizeImages([{ mediaType: 'image/svg+xml', data: PNG }]).ok, false, '拒绝非白名单类型');
  assert.strictEqual(protocol.normalizeImages([{ mediaType: 'image/png', data: 'not-base64!' }]).ok, false, '拒绝非法 base64');
  assert.strictEqual(protocol.normalizeImages([{ mediaType: 'image/png', data: 'AAA' }]).ok, false, '拒绝长度非法的 base64');
  assert.strictEqual(protocol.normalizeImages([{ mediaType: 'image/png', data: '' }]).ok, false, '拒绝空图片');
  assert.strictEqual(protocol.normalizeImages(new Array(protocol.MAX_IMAGES + 1).fill(img)).ok, false, '限制图片数量');
  assert.strictEqual(protocol.normalizeImages([{ mediaType: 'image/png', data: 'A'.repeat(protocol.MAX_IMAGE_CHARS + 4) }]).ok, false, '限制单张大小');
  assert.strictEqual(protocol.normalizeImages(new Array(protocol.MAX_IMAGES).fill({ mediaType: 'image/png', data: 'A'.repeat(protocol.MAX_IMAGE_CHARS) })).ok, false, '限制总大小');
  assert.strictEqual(protocol.imageExt('image/png'), 'png');
  assert.strictEqual(protocol.imageExt('image/jpeg'), 'jpg');
  assert.strictEqual(protocol.imageExt('image/webp'), 'webp');

  // 2. 适配器：无图片时参数不变，有图片时 Claude 走 stream-json 输入、Codex 传 -i 文件。
  const schema = { type: 'object' };
  const claudePlain = claude.buildArgs({ schema });
  assert.ok(!claudePlain.includes('--input-format'), '无图片时不加 --input-format');
  const claudeImage = claude.buildArgs({ schema, images: [img] });
  assert.strictEqual(claudeImage[claudeImage.indexOf('--input-format') + 1], 'stream-json');
  assert.ok(claudeImage.indexOf('--input-format') < claudeImage.indexOf('--json-schema'));
  assert.strictEqual(claude.buildInput({ prompt: '看图', images: [] }), '看图');
  const line = JSON.parse(claude.buildInput({ prompt: '看图', images: [img] }).trim());
  assert.strictEqual(line.type, 'user');
  assert.deepStrictEqual(line.message.content[0], { type: 'text', text: '看图' });
  assert.deepStrictEqual(line.message.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } });
  const codexPlain = codex.buildArgs({ schemaFile: 's.json', workDir: 'D:/w' });
  assert.ok(!codexPlain.includes('-i'));
  const codexImage = codex.buildArgs({ schemaFile: 's.json', workDir: 'D:/w', imageFiles: ['D:/w/image-1.png'] });
  assert.ok(codexImage.indexOf('-i') > codexImage.indexOf('-C'));
  assert.ok(codexImage.indexOf('-i') < codexImage.lastIndexOf('-'), '-i 放在末尾的 - 之前');
  assert.strictEqual(codexImage[codexImage.indexOf('-i') + 1], 'D:/w/image-1.png');

  // 3. 服务商：有图片时消息内容改为图文数组，无图片保持字符串。
  const base = { baseUrl: 'https://api.example.com/v1', key: 'k', model: 'm', prompt: '看图', schema };
  const oaiPlain = openai.buildChat(base);
  assert.strictEqual(typeof oaiPlain.body.messages[0].content, 'string');
  const oaiImage = openai.buildChat(Object.assign({}, base, { images: [img] })).body;
  assert.strictEqual(oaiImage.messages[0].content[0].type, 'text');
  assert.deepStrictEqual(oaiImage.messages[0].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,' + PNG } });
  const antPlain = anthropic.buildChat(base).body;
  assert.strictEqual(typeof antPlain.messages[0].content, 'string');
  const antImage = anthropic.buildChat(Object.assign({}, base, { images: [img] })).body;
  assert.deepStrictEqual(antImage.messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } });
  assert.strictEqual(antImage.messages[0].content[1].type, 'text');

  // 4. 会话：图片随用户消息保存，纯图片会话标题回退为「图片对话」。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-images-'));
  try {
    const handlers = {};
    createSessions({ handle(name, cb) { handlers[name] = cb; } }, {
      app: { getPath: () => dir }, log() {}, isTrustedSender: e => e === 'ok'
    });
    const invoke = (name, payload) => handlers['ai-' + name]('ok', payload);
    const { session: empty } = await invoke('new-session');
    const appended = await invoke('append-session', {
      sessionId: empty.id, turnId: 't1', agent: 'claude', model: 'opus', documentPath: 'D:/a.html',
      messages: [{ role: 'user', text: '', images: [img] }, { role: 'assistant', text: '收到' }]
    });
    assert.strictEqual(appended.ok, true, appended.error);
    assert.strictEqual(appended.session.title, '图片对话');
    assert.deepStrictEqual(appended.session.messages[0].images, [{ mediaType: 'image/png', data: PNG, name: 'shot.png' }]);
    const loaded = await invoke('load-session', empty.id);
    assert.strictEqual(loaded.session.messages[0].images[0].data, PNG);
    const bad = await invoke('append-session', {
      sessionId: empty.id, turnId: 't2', agent: 'claude', model: 'opus', documentPath: 'D:/a.html',
      messages: [{ role: 'user', text: 'x', images: [{ mediaType: 'image/svg+xml', data: PNG }] }, { role: 'assistant', text: 'y' }]
    });
    assert.strictEqual(bad.ok, false, '非法图片消息被拒绝');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 4b. 主进程：ai-run 校验图片并把图片放进服务商请求体；非法图片直接拒绝。
  const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-images-svc-'));
  try {
    const handlers = {}, fetches = [];
    const enc = new TextEncoder();
    const sse = chunks => new Response(new ReadableStream({ start(c) { chunks.forEach(t => c.enqueue(enc.encode(t))); c.close(); } }), { status: 200 });
    require('../ai-service')({ handle(name, fn) { handlers[name] = fn; }, on() {} }, {
      app: { getPath: () => sdir }, log() {}, safeStorage: { isEncryptionAvailable: () => true, encryptString: t => Buffer.from('enc:' + t), decryptString: b => b.toString().slice(4) },
      getWindow: () => ({ isDestroyed: () => false, webContents: { send: () => {} } }),
      isTrustedSender: e => e === 't',
      fetch: (url, init) => { fetches.push({ url, init }); return Promise.resolve(sse(['data: ' + JSON.stringify({ choices: [{ delta: { content: '{"message":"ok","patches":[]}' } }] }) + '\n\n', 'data: [DONE]\n\n'])); }
    });
    const saved = await handlers['ai-save-provider']('t', { provider: { name: 'P', protocol: 'openai', baseUrl: 'https://api.example.com/v1', models: [{ id: 'm1', enabled: true }], params: {} }, apiKey: 'k' });
    assert.strictEqual(saved.ok, true, saved.error);
    const target = { type: 'provider', providerId: saved.provider.id, model: 'm1' };
    const rejected = await handlers['ai-run']('t', { target, mode: 'edit', prompt: 'x', images: [{ mediaType: 'image/svg+xml', data: PNG }] });
    assert.strictEqual(rejected.ok, false);
    assert.strictEqual(rejected.code, 'image');
    const run = await handlers['ai-run']('t', { target, mode: 'edit', prompt: '看图', images: [img] });
    assert.strictEqual(run.ok, true, run.error);
    await new Promise(r => setTimeout(r, 80));
    const body = JSON.parse(fetches.at(-1).init.body);
    assert.deepStrictEqual(body.messages[0].content[1], { type: 'image_url', image_url: { url: 'data:image/png;base64,' + PNG } });
  } finally {
    fs.rmSync(sdir, { recursive: true, force: true });
  }

  // 5. 面板：粘贴/选择图片、纯图片发送、附件回显与移除、重发携带图片。
  const dom = new JSDOM('<div id="ai"></div>');
  const doc = dom.window.document;
  const calls = { run: [], sessions: [], status: [] };
  let runCount = 0;
  const api = {
    detect: async () => ({ agents: [{ id: 'claude', label: 'Claude Code', available: true }] }),
    getSettings: async () => ({ version: 2, defaultTarget: { type: 'cli', id: 'claude' }, privacyAcknowledged: true, providers: [], models: {} }),
    saveSettings: async s => ({ ok: true, settings: s }),
    confirmPrivacy: async () => true,
    confirmPending: async () => 'cancel',
    run: async payload => { calls.run.push(payload); return { ok: true, requestId: 'req-' + (++runCount) }; },
    cancel: async () => ({ ok: true }),
    listSessions: async () => ({ ok: true, sessions: [] }),
    newSession: async () => ({ ok: true, session: { id: 's1', title: '', messages: [] } }),
    loadSession: async () => ({ ok: false, code: 'missing' }),
    appendSession: async payload => { calls.sessions.push(payload); return { ok: true }; },
    deleteSession: async () => ({ ok: true })
  };
  const host = {
    getDocumentKey: () => 'doc.html|guest-1',
    requestContext: async () => ({ ok: true, refs: { r1: '#btn' }, context: { selected: [{ ref: 'r1', html: '<button data-ref="r1">提交</button>', styles: { 'border-radius': '0px' } }] } }),
    preview: async () => ({ ok: true, results: [] }),
    discard: async () => true,
    commit: () => {},
    pendingChanged: () => {},
    status: text => calls.status.push(text),
    showTab: () => {},
    openSettings: () => {}
  };
  const panel = AiPanel.create({ document: doc, mount: doc.getElementById('ai'), protocol, targets, api, host });
  await panel.ready;
  panel.setSelection({ selector: '#btn', hint: '提交按钮' });

  // 通过粘贴事件添加图片。
  const paste = new dom.window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: {
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => new dom.window.File([Buffer.from(PNG, 'base64')], 'pasted.png', { type: 'image/png' }) }],
    files: [],
    getData: () => ''
  } });
  doc.getElementById('ai-input').dispatchEvent(paste);
  await new Promise(r => setTimeout(r, 60));
  assert.strictEqual(paste.defaultPrevented, true, '纯图片粘贴阻止默认行为');
  assert.strictEqual(doc.getElementById('ai-attachments').hidden, false);
  assert.strictEqual(doc.querySelectorAll('#ai-attachments .ai-attachment').length, 1);
  assert.strictEqual(doc.querySelector('.ai-attachment-img').src, 'data:image/png;base64,' + PNG);

  // 纯图片发送：提示词带占位说明，载荷携带图片，消息气泡展示图片。
  assert.strictEqual(await panel.send(''), true);
  const first = calls.run[0];
  assert.strictEqual(first.images.length, 1);
  assert.strictEqual(first.images[0].mediaType, 'image/png');
  assert.ok(first.prompt.includes('请查看附带的图片'));
  assert.strictEqual(doc.getElementById('ai-attachments').hidden, true, '发送后清空附件区');
  assert.strictEqual(doc.querySelectorAll('#ai-log .ai-msg-user .ai-msg-image').length, 1);
  panel.handleEvent({ requestId: 'req-1', type: 'result', data: { message: '已修改', patches: [] } });
  await tick(); await tick();
  assert.strictEqual(calls.sessions.length, 1);
  assert.strictEqual(calls.sessions[0].messages[0].images[0].data, PNG);

  // 重发按钮携带原图片。
  const resend = doc.querySelector('#ai-log .ai-msg-user .ai-msg-action:nth-child(2)');
  assert.strictEqual(resend.textContent, '重发');
  resend.click(); await tick(); await tick();
  assert.strictEqual(calls.run.length, 2);
  assert.strictEqual(calls.run[1].images.length, 1);
  assert.ok(calls.run[1].prompt.includes('请查看附带的图片'));

  // 编辑按钮回填文字与附件。
  const edit = doc.querySelector('#ai-log .ai-msg-user .ai-msg-action:nth-child(1)');
  edit.click(); await tick();
  assert.strictEqual(doc.getElementById('ai-attachments').hidden, false, '编辑回填附件');
  assert.strictEqual(doc.querySelectorAll('#ai-attachments .ai-attachment').length, 1);
  // 移除附件后没有文字时不允许发送。
  doc.querySelector('.ai-attachment-remove').click(); await tick();
  assert.strictEqual(doc.getElementById('ai-attachments').hidden, true);
  assert.strictEqual(await panel.send(''), false);

  // 非法图片类型在协议层被拒绝，不进入附件区。
  const badPaste = new dom.window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(badPaste, 'clipboardData', { value: {
    items: [{ kind: 'file', type: 'image/svg+xml', getAsFile: () => new dom.window.File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' }) }],
    files: [], getData: () => ''
  } });
  doc.getElementById('ai-input').dispatchEvent(badPaste);
  await new Promise(r => setTimeout(r, 60));
  assert.strictEqual(doc.getElementById('ai-attachments').hidden, true, '不支持的图片类型不添加');

  console.log('AI 图片输入检查通过');
}

main().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
