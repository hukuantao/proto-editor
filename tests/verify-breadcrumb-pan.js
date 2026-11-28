/* 验证面包屑选择与宿主临时平移。 */
'use strict';
var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var wait = function () { return new Promise(function (resolve) { setTimeout(resolve, 15); }); };
(async function () {
  var dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only', url: 'https://editor.local/' });
  var w = dom.window, d = w.document, commands = [];
  w.pe = { getRuntime: async function () { return {}; }, openFile: async function () { return { path: 'F:/test.html', clean: '<body></body>', patches: [] }; }, writePreview: async function () { return { ok: true, file: 'F:/preview.html' }; }, cleanupPreview: function () {} };
  w.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  var view = d.getElementById('preview');
  view.executeJavaScript = async function () {};
  view.send = function (_, command) { commands.push(command); };
  d.getElementById('btn-open').click(); await wait();
  var token = new URL(view.src).searchParams.get('peSession');
  function message(channel, data) { var event = new w.Event('ipc-message'); event.channel = channel; event.args = [data, token]; view.dispatchEvent(event); }
  message('pe-log', 'inject-ready');
  var ancestors = Array.from({ length: 7 }, function (_, index) { return { selector: '#node' + index, label: '层级' + index }; });
  message('pe-select', { selector: '#node6', ancestors: ancestors, selectionCount: 1, css: {}, font: {} });
  var crumbs = d.querySelectorAll('#sel-tag > button[data-selector]');
  assert.strictEqual(crumbs.length, 5, '最多直接显示最近五层');
  assert.ok(d.querySelector('#sel-tag details'), '较早层级应折叠');
  crumbs[0].click();
  await wait();
  assert.ok(commands.some(function (item) { return item.cmd === 'select-ancestor' && item.selector === '#node2'; }), '点击面包屑选择指定祖先');
  assert.strictEqual(crumbs[0].title, '#node2', '选择器作为悬浮提示');
  // 从 guest 按住空格后由覆盖层拖动，松开后恢复编辑模式。
  message('pe-temporary-pan', { phase: 'space-down' });
  var pan = d.querySelector('.pan-layer'), stage = view.parentElement;
  assert.strictEqual(pan.style.display, 'block');
  pan.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: 10, clientY: 20 }));
  w.dispatchEvent(new w.MouseEvent('mousemove', { clientX: 70, clientY: 50 }));
  w.dispatchEvent(new w.MouseEvent('mouseup', { button: 0 }));
  message('pe-temporary-pan', { phase: 'space-up' });
  assert.strictEqual(stage.style.left, '60px');
  assert.strictEqual(stage.style.top, '30px');
  assert.strictEqual(pan.style.display, 'none');
  assert.strictEqual(d.getElementById('btn-mode-edit').getAttribute('aria-pressed'), 'true');
  var canvas = d.getElementById('canvas');
  canvas.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1, clientX: 20, clientY: 20 }));
  w.dispatchEvent(new w.MouseEvent('mousemove', { clientX: 50, clientY: 40 }));
  w.dispatchEvent(new w.MouseEvent('mouseup', { button: 1 }));
  assert.strictEqual(stage.style.left, '90px', '画板外中键可平移画布');
  assert.strictEqual(stage.style.top, '50px');
  dom.window.close();
  console.log('层级面包屑与临时平移检查通过');
})().catch(function (error) { console.error(error); process.exitCode = 1; });
