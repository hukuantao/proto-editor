const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
(async () => {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, doc = w.document, commands = [];
  w.pe = {
    getRuntime: async () => ({}),
    openFile: async () => ({ ok: true, path: 'F:/test/a.html', clean: '<body></body>', patches: [], revision: 'v1' }),
    writePreview: async p => ({ ok: true, file: 'F:/test/' + p.name }),
    cleanupPreview: async () => {}
  };
  w.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  const view = doc.getElementById('preview');
  view.send = (_, cmd) => {
    commands.push(cmd);
    // 模拟 guest 完成就地历史操作，使断言等待实际回执。
    if (cmd.cmd === 'history-apply') message('pe-history-result', { request: cmd.request, ok: true });
  };
  view.executeJavaScript = async () => {};
  doc.getElementById('btn-open').click(); await tick();
  const session = new URL(view.src).searchParams.get('peSession');
  function message(channel, payload) {
    const event = new w.Event('ipc-message'); event.channel = channel; event.args = [payload, session]; view.dispatchEvent(event);
  }
  message('pe-log', 'inject-ready');
  message('pe-select', { selector: '#a', selectionCount: 2, css: {}, font: {} });
  assert.match(doc.getElementById('sel-tag').textContent, /已选 2 个元件/);
  doc.querySelector('[data-pe-align="left"]').click(); await tick();
  assert(commands.some(c => c.cmd === 'align' && c.direction === 'left'), 'panel sends left alignment command');
  message('pe-patch', { id: 'batch', type: 'batch', patches: [{ type: 'style', selector: '#a', css: { transform: 'translate(10px, 0)' } }, { type: 'style', selector: '#b', css: { transform: 'translate(20px, 0)' } }] });
  assert.match(doc.getElementById('patch-count').textContent, /补丁 1 · 可撤销 1/);
  doc.getElementById('btn-undo').click(); await tick();
  assert.match(doc.getElementById('patch-count').textContent, /补丁 0 · 可撤销 0 · 可重做 1/, 'one undo reverts the whole batch');
  doc.getElementById('btn-redo').click(); await tick();
  assert.match(doc.getElementById('patch-count').textContent, /补丁 1/, 'one redo restores the batch');
  dom.window.close();
  console.log('Alignment panel checks passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
