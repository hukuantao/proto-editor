'use strict';
/* webview 侧 AI 命令：上下文清洗与 ref 分配；预览记入就地历史，可整体撤销和重做。 */
const assert = require('assert'), fs = require('fs');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><html><head><title>订单页</title><style>:root{--primary:#1677ff;--gap:8px} .card{padding:4px}</style></head><body>' +
  '<div id="card" class="card pe-hover" data-pe-test="1"><button id="btn" class="primary">提交</button><span>说明</span><script>var leaked=1</script></div>' +
  '<p id="tip">提示</p></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window, d = w.document, messages = []; let listener;
w.require = () => ({ ipcRenderer: { sendToHost: (...a) => messages.push(a), on: (_, fn) => { listener = fn; } } });
w.eval(fs.readFileSync('src/inject.js', 'utf8')); d.dispatchEvent(new w.Event('DOMContentLoaded'));
// 回执由 jsdom 窗口的独立 realm 创建；与 IPC 一样按纯数据复制后再断言，避免原型不一致导致 deepStrictEqual 误判。
function ask(cmd) { listener(null, cmd); return JSON.parse(JSON.stringify(messages.filter(a => a[0] === 'pe-ai-result' && a[1].request === cmd.request).at(-1)[1])); }

const ctx = ask({ cmd: 'ai-context', request: 'c1', selector: '#card' });
assert.strictEqual(ctx.ok, true);
assert.deepStrictEqual(ctx.refs, { r1: '#card', r2: '#btn', r3: '#card > span:nth-child(2)', r4: '#card > script:nth-child(3)' });
const html = ctx.context.selected[0].html;
assert.strictEqual(ctx.context.selected[0].ref, 'r1');
assert.match(html, /^<div id="card" class="card" data-ref="r1">/);
assert.match(html, /data-ref="r2"/);
assert.doesNotMatch(html, /pe-hover|data-pe-test|<script|leaked/, '移除编辑器标记和脚本');
assert.strictEqual(typeof ctx.context.selected[0].styles.display, 'string');
assert.ok(Array.isArray(ctx.context.selected[0].ancestors));
assert.strictEqual(ctx.context.title, '订单页');
assert.deepStrictEqual(ctx.context.cssVariables, { '--primary': '#1677ff', '--gap': '8px' });
assert.ok(ctx.context.outline.some(line => /^div#card\.card/.test(line)));
assert.ok(ctx.context.outline.some(line => /^  button#btn\.primary 「提交」/.test(line)));
assert.ok(!ctx.context.outline.some(line => /script/.test(line)));
assert.deepStrictEqual(ask({ cmd: 'ai-context', request: 'c2', selector: '#missing' }), { request: 'c2', ok: false, error: '所选元件已失效，请重新选择' });
// 未选中元件时只返回页面大纲，不读取任何选中元件。
const outlineOnly = ask({ cmd: 'ai-context', request: 'c3', selectors: [], scope: 'auto' });
assert.strictEqual(outlineOnly.ok, true);
assert.deepStrictEqual(outlineOnly.context.selected, []);
assert.deepStrictEqual(outlineOnly.refs, {});
assert.ok(outlineOnly.context.outline.some(line => /^div#card\.card/.test(line)));

const preview = ask({ cmd: 'ai-preview', request: 'p1', previewId: 'ai-test-1', patches: [
  { type: 'style', selector: '#btn', css: { 'border-radius': '12px' }, important: true },
  { type: 'text', selector: '#btn', value: '确定' },
  { type: 'attr', selector: '#tip', name: 'title', value: '说明文字' },
  { type: 'style', selector: '#missing', css: { color: 'red' }, important: true },
  { type: 'interaction', selector: '#btn', action: { interactions: [{ trigger: 'click', actions: [{ type: 'hide', target: '#nope' }] }] } },
  { type: 'delete', selector: '#tip' }
] });
assert.deepStrictEqual(preview.results.map(r => r.ok), [true, true, true, false, false, true]);
assert.match(preview.results[3].reason, /不存在或不唯一/);
assert.match(preview.results[4].reason, /交互目标或链接无效/);
assert.strictEqual(preview.undoable, true);
const btn = d.getElementById('btn'), tip = d.getElementById('tip');
assert.strictEqual(btn.style.getPropertyValue('border-radius'), '12px');
assert.strictEqual(btn.style.getPropertyPriority('border-radius'), 'important');
assert.strictEqual(btn.textContent, '确定');
assert.strictEqual(tip.getAttribute('title'), '说明文字');
assert.strictEqual(tip.style.display, 'none');
assert.ok(!messages.some(a => a[0] === 'pe-patch'), '预览不产生补丁');

listener(null, { cmd: 'history-apply', direction: 'undo', ids: ['ai-test-1'], request: 'h1' });
assert.strictEqual(messages.filter(a => a[0] === 'pe-history-result').at(-1)[1].ok, true);
assert.strictEqual(btn.style.getPropertyValue('border-radius'), '');
assert.strictEqual(btn.textContent, '提交');
assert.strictEqual(tip.hasAttribute('title'), false);
assert.strictEqual(tip.style.display, '');
listener(null, { cmd: 'history-apply', direction: 'redo', ids: ['ai-test-1'], request: 'h2' });
assert.strictEqual(btn.textContent, '确定');
assert.strictEqual(tip.style.display, 'none');
const none = ask({ cmd: 'ai-preview', request: 'p2', previewId: 'ai-test-2', patches: [{ type: 'text', selector: '#missing', value: 'x' }] });
assert.deepStrictEqual([none.results[0].ok, none.undoable], [false, false]);
console.log('webview AI 上下文与预览检查通过');
