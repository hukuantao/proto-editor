'use strict';

const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setImmediate(resolve));
const old = { ok: true, path: 'C:/example/old.html', clean: '<body>旧内容</body>', patches: [], revision: 'old' };
const fresh = { ok: true, path: 'C:/example/new.html', clean: '<body></body>', patches: [], revision: 'new' };

async function scenario(options) {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only' });
  const w = dom.window, $ = id => w.document.getElementById(id), calls = [];
  let menu, pending = !!options.aiPending;
  w.PEAiProtocol = {};
  // 合并后编辑器还需要 ai-targets（模型下拉分组）才会创建 AI 页签。
  w.PEAiTargets = {};
  w.PEAiPanel = { create: () => ({
    guard: async label => { calls.push(['guard', label]); return !pending; },
    hasPending: () => pending, resetPreview() {}, setSelection() {}, externalEdit() {}
  }) };
  w.pe = {
    ai: { onEvent() {} }, getRuntime: async () => ({}), openFile: async () => ({ ...old, patches: [] }),
    onMenuAction: handler => { menu = handler; }, cleanupPreview() {},
    confirmRefresh: async action => { calls.push(['confirm', action]); return options.choice; },
    createPrototype: async () => {
      calls.push(['create']);
      if (options.editDuringDialog) guest('pe-patch', { type: 'text', selector: '#x', value: '刚刚编辑' });
      return options.result || { ...fresh, patches: [] };
    },
    readRecovery: async file => {
      calls.push(['read', file]);
      return file === old.path ? null : { patches: [{ type: 'text' }], revision: 'obsolete' };
    },
    confirmRecovery: async () => { calls.push(['recover']); return 'restore'; },
    clearRecovery: async payload => { calls.push(['clear', payload.path]); },
    writePreview: async payload => {
      calls.push(['preview', payload.source, payload.staged]);
      if (options.stageFailure && payload.source === fresh.path) return { ok: false, error: '预览暂存失败' };
      return { ok: true, file: 'C:/example/' + payload.name };
    }
  };
  if (options.authorizationFailure) w.pe.registerPreviewSession = async () => ({ ok: false, error: '无法授权预览' });
  w.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  const view = $('preview');
  function guest(channel, payload) {
    const event = new w.Event('ipc-message');
    event.channel = channel;
    event.args = [payload, new URL(view.src).searchParams.get('peSession')];
    view.dispatchEvent(event);
  }
  try {
    if (options.dirty) {
      pending = false;
      $('btn-open').click();
      await tick();
      pending = !!options.aiPending;
      view.executeJavaScript = () => Promise.resolve();
      guest('pe-log', 'inject-ready');
      guest('pe-patch', { type: 'text', selector: '#x', value: '已有编辑' });
    }
    calls.length = 0;
    if (options.entry === 'menu') menu('new');
    else $(options.entry || 'btn-new').click();
    await tick();
    if (options.loadFailure) {
      view.dispatchEvent(Object.assign(new w.Event('did-fail-load'), {
        isMainFrame: true, errorCode: -6, errorDescription: 'ERR_FILE_NOT_FOUND', validatedURL: view.src
      }));
    }
    return {
      calls: calls.slice(), path: $('file-path').textContent, status: $('status').textContent,
      save: !$('btn-save').disabled, canvas: $('canvas').classList.contains('has-document'),
      patchCount: $('patch-count').textContent
    };
  } finally {
    w.close();
  }
}

(async function () {
  for (const entry of ['btn-new', 'btn-new-canvas', 'menu']) {
    const result = await scenario({ entry });
    assert.deepStrictEqual(result.calls, [['guard', '新建原型'], ['create'], ['preview', fresh.path, true]], entry);
    assert.strictEqual(result.path, fresh.path);
    assert(result.save && result.canvas, '新文件立即进入可保存的画布');
    assert.strictEqual(result.patchCount, '0 处修改');
  }
  const pending = await scenario({ dirty: true, aiPending: true });
  assert.deepStrictEqual(pending.calls, [['guard', '新建原型']], '取消 AI 确认后不发起创建');
  const cancelled = await scenario({ dirty: true, choice: 'cancel' });
  assert.deepStrictEqual(cancelled.calls, [['guard', '新建原型'], ['confirm', 'open']], '取消丢弃后不发起创建');
  assert.strictEqual(cancelled.status, '已取消新建原型');
  assert.strictEqual(cancelled.path, old.path);
  assert.strictEqual(cancelled.patchCount, '1 处修改');
  const dialogCancelled = await scenario({ result: { ok: false, code: 'cancelled' } });
  assert.strictEqual(dialogCancelled.status, '已取消新建原型');
  assert(!dialogCancelled.canvas);
  const exists = await scenario({ result: { ok: false, code: 'exists', error: '目标文件已存在，请换一个位置或文件名。' } });
  assert.match(exists.status, /目标文件已存在，请换一个位置或文件名。/);
  assert(!exists.canvas);

  const samePath = await scenario({ dirty: true, choice: 'discard', result: { ...fresh, path: old.path } });
  assert.deepStrictEqual(samePath.calls, [['guard', '新建原型'], ['confirm', 'open'], ['create'], ['preview', old.path, true]],
    '重建当前路径时跳过旧恢复记录的读取与删除');
  assert.strictEqual(samePath.patchCount, '0 处修改');
  const newEdit = await scenario({ dirty: true, choice: 'discard', editDuringDialog: true });
  assert.deepStrictEqual(newEdit.calls, [['guard', '新建原型'], ['confirm', 'open'], ['create']]);
  assert.strictEqual(newEdit.path, old.path);
  assert.strictEqual(newEdit.patchCount, '2 处修改');
  const openingFailures = [
    [newEdit, '操作期间文档或修改已变化，已保留当前内容'],
    [await scenario({ stageFailure: true }), '预览暂存失败'],
    [await scenario({ authorizationFailure: true }), '预览启动失败：无法授权预览'],
    [await scenario({ loadFailure: true }), '预览加载失败：ERR_FILE_NOT_FOUND']
  ];
  for (const [failure, reason] of openingFailures) {
    assert.strictEqual(failure.status, '新建原型已保存到：' + fresh.path + '。打开失败：' + reason);
  }
  console.log('新建原型编辑器检查通过');
})().catch(error => { console.error(error); process.exitCode = 1; });
