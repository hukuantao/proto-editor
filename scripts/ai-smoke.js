'use strict';
/* 手动冒烟：用本机已登录的真实 agent 跑一次「改元件」请求，打印耗时、事件和解析结果。不纳入 npm test。
 * 用法：node scripts/ai-smoke.js claude   或   node scripts/ai-smoke.js codex */
const os = require('os'), path = require('path'), fs = require('fs');
const agent = process.argv[2] || 'claude';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-smoke-'));
const handlers = {};
const protocol = require('../src/ai-protocol');
const started = Date.now();
const service = require('../ai-service')({ handle: (name, fn) => { handlers[name] = fn; } }, {
  app: { getPath: () => dir }, log: m => console.error('[log]', m), dialog: null,
  getWindow: () => ({ isDestroyed: () => false, webContents: { send: (_channel, event) => onEvent(event) } })
});
function onEvent(event) {
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (event.type === 'progress') { console.log(secs + 's progress', event.text); return; }
  console.log(secs + 's ' + event.type, JSON.stringify(event.data !== undefined ? event.data : event, null, 2));
  if (event.type === 'result') {
    const parsed = protocol.parseResult('edit', event.data);
    console.log('解析：', JSON.stringify(parsed.ok ? protocol.toPatches(parsed.patches, { r1: '#btn' }) : parsed, null, 2));
  }
  service.cancelAll();
  // Windows 上子进程仍以工作目录为 cwd 时无法删除；ai-service 会在 3 秒内结束子进程并清理，等它收尾后再删临时目录。
  setTimeout(function () {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
    catch (e) { console.error('[清理] 临时目录未能删除：' + dir + '（' + e.message + '）'); }
  }, 4000);
}
(async function () {
  console.log('探测：', JSON.stringify(await handlers['ai-detect'](null)));
  const prompt = protocol.buildPrompt({ mode: 'edit', instruction: '把按钮改成 12px 圆角，文字改为「立即提交」',
    context: { title: '冒烟', selected: [{ ref: 'r1', html: '<button data-ref="r1">提交</button>', styles: { 'border-radius': '0px' }, ancestors: ['body'] }], outline: ['button 「提交」'], cssVariables: {}, theme: null } });
  console.log('启动：', JSON.stringify(await handlers['ai-run'](null, { target: { type: 'cli', id: agent }, mode: 'edit', prompt })));
})();
