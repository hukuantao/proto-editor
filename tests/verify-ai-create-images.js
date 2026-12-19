'use strict';
/* AI 新建 / 快捷输入支持参考图片：浮层附件、粘贴、纯图片新建、失败回填与重试模式。 */
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const protocol = require('../src/ai-protocol');
const targets = require('../src/ai-targets');
const AiPanel = require('../src/ai-panel');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const html = '<!DOCTYPE html>\n<html><head><meta charset="UTF-8"></head><body><h1>登录</h1></body></html>\n';
const flush = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function pasteImage(dom, input) {
  const event = new dom.window.Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: {
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => new dom.window.File([Buffer.from(PNG, 'base64')], 'ref.png', { type: 'image/png' }) }],
    files: [], getData: () => ''
  } });
  input.dispatchEvent(event);
  return event;
}

async function createPanel(overrides) {
  const dom = new JSDOM('<div id="mount"></div><div id="quick" hidden></div>');
  const document = dom.window.document, get = id => document.getElementById(id);
  const calls = { runs: [], saved: [], statuses: [], tabs: 0 };
  const runImpl = (overrides && overrides.run) || (async () => ({ ok: true, requestId: 'run-' + calls.runs.length }));
  const panel = AiPanel.create({
    document, mount: get('mount'), quickMount: get('quick'), protocol, targets,
    api: {
      detect: async () => ({ agents: [{ id: 'claude', label: 'Claude', available: true }] }),
      getSettings: async () => ({ defaultTarget: { type: 'cli', id: 'claude' }, timeoutMs: 240000, privacyAcknowledged: true }),
      saveSettings: async () => ({ ok: true }),
      confirmPrivacy: async () => true,
      confirmPending: async () => 'cancel',
      run: async payload => { calls.runs.push(payload); return runImpl(payload); },
      cancel: async () => ({ ok: true }),
      saveCreatedPrototype: async value => { calls.saved.push(value); return { ok: true, path: 'new.html' }; }
    },
    host: {
      getDocumentKey: () => '',
      requestContext: async () => ({ ok: true, refs: {}, context: {} }),
      preview: async () => ({ ok: true, results: [] }),
      discard: async () => true,
      commit: () => {},
      pendingChanged: () => {},
      status: text => calls.statuses.push(text),
      showTab: () => { calls.tabs++; },
      openSettings: () => {},
      openDocument: async () => true
    }
  });
  await panel.ready;
  return { dom, document, get, calls, panel };
}

async function main() {
  // 1. 创建提示词要求参考图片。
  const prompt = protocol.buildPrompt({ mode: 'create', instruction: '照图做一个登录页' });
  assert.match(prompt, /参考图片/);

  // 2. 快捷浮层粘贴图片 → 缩略图 → 纯图片新建发送，载荷携带图片且提示词补占位说明。
  {
    const { dom, document, get, calls, panel } = await createPanel({});
    panel.openCreate();
    const quick = get('quick');
    const quickInput = get('ai-quick-input');
    assert.equal(get('ai-quick-attachments').hidden, true);
    const paste = pasteImage(dom, quickInput);
    await wait(60);
    assert.equal(paste.defaultPrevented, true, '纯图片粘贴阻止默认行为');
    assert.equal(get('ai-quick-attachments').hidden, false, '快捷浮层显示附件缩略图');
    assert.equal(document.querySelectorAll('#ai-quick-attachments .ai-attachment').length, 1);
    assert.equal(document.querySelector('#ai-quick-attachments .ai-attachment-img').src, 'data:image/png;base64,' + PNG);

    quickInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    assert.equal(calls.runs.length, 1);
    const first = calls.runs[0];
    assert.equal(first.mode, 'create');
    assert.equal(first.images.length, 1);
    assert.equal(first.images[0].mediaType, 'image/png');
    assert.ok(first.prompt.includes('请根据附带的图片创建原型'), first.prompt);
    assert.equal(quick.hidden, true, '发送后关闭快捷浮层');
    assert.equal(get('ai-quick-attachments').hidden, true, '发送后清空快捷附件区');
    assert.equal(document.querySelectorAll('#ai-log .ai-msg-user .ai-msg-image').length, 1, '消息气泡展示图片');

    panel.handleEvent({ requestId: 'run-1', type: 'result', data: { message: '已生成登录页', html } });
    await flush();
    assert.equal(calls.saved.length, 1);
  }

  // 3. 新建启动失败时图片回到快捷浮层，可重新打开浮层继续发送。
  {
    const { dom, document, get, calls, panel } = await createPanel({ run: async () => ({ ok: false, error: '启动失败' }) });
    panel.openCreate();
    const quickInput = get('ai-quick-input');
    pasteImage(dom, quickInput);
    await wait(60);
    quickInput.value = '照图做一个登录页';
    quickInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    assert.equal(calls.runs.length, 1);
    assert.equal(get('ai-quick-attachments').hidden, false, '启动失败后图片回填到快捷浮层');
    assert.equal(document.querySelectorAll('#ai-quick-attachments .ai-attachment').length, 1);
    assert.ok(document.querySelector('#ai-log .ai-msg-error'), '显示启动失败提示');
    panel.openCreate();
    assert.equal(get('ai-quick-attachments').hidden, false, '重新打开新建浮层仍能看到回填图片');
    assert.equal(calls.runs.length, 1);
  }

  // 4. 运行中出错后点重试：保持创建模式并携带原图片。
  {
    const { dom, document, get, calls, panel } = await createPanel({});
    panel.openCreate();
    const quickInput = get('ai-quick-input');
    pasteImage(dom, quickInput);
    await wait(60);
    quickInput.value = '照图做一个登录页';
    quickInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    assert.equal(calls.runs.length, 1);
    panel.handleEvent({ requestId: 'run-1', type: 'error', code: 'failed', message: '模型失败' });
    const retry = document.querySelector('#ai-log .ai-msg-error .ai-msg-action');
    assert.ok(retry, '显示重试按钮');
    retry.click();
    await flush();
    assert.equal(calls.runs.length, 2);
    assert.equal(calls.runs[1].mode, 'create', '重试保持创建模式');
    assert.equal(calls.runs[1].images.length, 1, '重试携带原图片');
    assert.ok(calls.runs[1].prompt.includes('照图做一个登录页'));
  }

  // 5. 快捷编辑（Ctrl+K）同样携带浮层附件，移除按钮生效。
  {
    const { dom, document, get, calls, panel } = await createPanel({});
    panel.openQuick();
    const quickInput = get('ai-quick-input');
    pasteImage(dom, quickInput);
    await wait(60);
    document.querySelector('#ai-quick-attachments .ai-attachment-remove').click();
    assert.equal(get('ai-quick-attachments').hidden, true, '移除按钮清空附件');
    pasteImage(dom, quickInput);
    await wait(60);
    quickInput.value = '把按钮改成主色';
    quickInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    assert.equal(calls.runs.length, 1);
    assert.equal(calls.runs[0].mode, 'edit');
    assert.equal(calls.runs[0].images.length, 1, '快捷编辑携带图片');
    assert.equal(get('ai-quick-attachments').hidden, true);
  }

  console.log('AI 新建图片输入检查通过');
}

main().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
