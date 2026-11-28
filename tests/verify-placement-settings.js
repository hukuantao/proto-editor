/* 验证放置模式默认为布局，并在点击及拖放时一致传递、跨会话保存。 */
'use strict';
var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var wait = function () { return new Promise(function (resolve) { setTimeout(resolve, 20); }); };
async function setup(saved) {
  var dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only', url: 'https://editor.local/' });
  var w = dom.window, d = w.document, sent = [];
  if (saved) w.localStorage.setItem('proto-editor-placement-mode-v1', saved);
  w.pe = { getRuntime: async function () { return {}; }, openFile: async function () { return { path: 'F:/one.html', clean: '<body></body>', patches: [] }; }, writePreview: async function () { return { ok: true, file: 'F:/preview.html' }; }, cleanupPreview: function () {} };
  w.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  var view = d.getElementById('preview'); view.send = function (_, command) { sent.push(command); }; view.executeJavaScript = async function () {};
  d.getElementById('btn-open').click(); await wait();
  return { dom: dom, window: w, document: d, sent: sent };
}
(async function () {
  var first = await setup();
  var toggle = first.document.getElementById('placement-free');
  assert.ok(toggle, '组件库应提供自由定位开关');
  assert.strictEqual(toggle.checked, false, '默认跟随布局');
  var firstComponent = first.document.querySelector('.component');
  firstComponent.click();
  assert.ok(first.sent.some(function (cmd) { return cmd.cmd === 'place' && cmd.placementMode === 'flow'; }), '点击放置携带默认模式');
  toggle.checked = true; toggle.dispatchEvent(new first.window.Event('change', { bubbles: true }));
  assert.strictEqual(first.window.localStorage.getItem('proto-editor-placement-mode-v1'), 'free');
  assert.ok(first.sent.some(function (cmd) { return cmd.cmd === 'placement-mode' && cmd.mode === 'free'; }));
  first.document.querySelector('.component').click();
  assert.ok(first.sent.some(function (cmd) { return cmd.cmd === 'place' && cmd.placementMode === 'free'; }), '点击放置携带自由定位模式');
  var transfer = { effectAllowed: '', setData: function (type, value) { this[type] = value; } };
  var start = new first.window.Event('dragstart', { bubbles: true, cancelable: true });
  Object.defineProperty(start, 'dataTransfer', { value: transfer });
  first.document.querySelector('.component').dispatchEvent(start);
  assert.ok(first.sent.some(function (cmd) { return cmd.cmd === 'prepare-component-drag' && cmd.placementMode === 'free'; }), '拖放携带自由定位模式');
  var saved = first.window.localStorage.getItem('proto-editor-placement-mode-v1');
  first.dom.window.close();
  var second = await setup(saved);
  assert.strictEqual(second.document.getElementById('placement-free').checked, true, '重新启动后恢复模式');
  second.dom.window.close();
  console.log('组件放置模式及持久化检查通过');
})().catch(function (error) { console.error(error); process.exitCode = 1; });
