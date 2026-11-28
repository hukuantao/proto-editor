/* 验证重要结果提示与快捷键速查的可见行为。 */
'use strict';
var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var dom = new JSDOM('<!doctype html><body><button id="original">原焦点</button></body>', { runScripts: 'outside-only', url: 'https://editor.test/' });
var w = dom.window, doc = w.document, timers = [];
w.setTimeout = function (callback, delay) { timers.push({ callback: callback, delay: delay }); return timers.length; };
w.clearTimeout = function () {};
var source = 'src/feedback.js';
assert.ok(fs.existsSync(source), '应提供反馈模块');
w.eval(fs.readFileSync(source, 'utf8'));
var feedback = w.PEFeedback.create({ document: doc });
assert.strictEqual(feedback.isHelpOpen(), false);
var success = feedback.toast('保存成功', {});
assert.strictEqual(success.textContent.includes('保存成功'), true);
assert.strictEqual(success.getAttribute('role'), 'status');
assert.strictEqual(timers.length, 1, '成功提示应自动消失');
timers[0].callback();
assert.strictEqual(doc.body.contains(success), false);
var error = feedback.toast('保存失败 <script>', { error: true });
assert.strictEqual(error.getAttribute('role'), 'alert');
assert.strictEqual(error.querySelector('script'), null, '错误文案不能注入 HTML');
assert.strictEqual(timers.length, 1, '错误应保留至手动关闭');
error.querySelector('button').click();
assert.strictEqual(doc.body.contains(error), false);
doc.getElementById('original').focus();
feedback.openHelp([
  { action: 'open', label: '打开原型' },
  { action: 'undo', label: '撤销' },
  { action: 'zoom-in', label: '放大' },
  { action: 'toggle-mode', label: '切换模式' }
], { open: 'Ctrl+K', undo: 'Ctrl+Z', 'zoom-in': '', 'toggle-mode': 'Ctrl+E' }, function (key) { return '快捷键 ' + key; });
var dialog = doc.querySelector('[role="dialog"][aria-label="快捷键速查"]');
assert.ok(dialog, '应显示快捷键速查对话框');
assert.ok(dialog.textContent.includes('快捷键 Ctrl+K'), '显示当前生效的快捷键');
assert.ok(dialog.textContent.includes('鼠标手势') && dialog.textContent.includes('滚轮'), '包含鼠标手势');
assert.ok(dialog.textContent.includes('文件') && dialog.textContent.includes('编辑') && dialog.textContent.includes('视图'), '按功能分组');
assert.ok(!dialog.textContent.includes('快捷键 Ctrl+O'), '不能展示过期默认键');
doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
assert.strictEqual(doc.querySelector('[role="dialog"][aria-label="快捷键速查"]'), null, 'Esc 关闭速查');
assert.strictEqual(doc.activeElement.id, 'original', '关闭后恢复原焦点');
dom.window.close();
console.log('反馈提示与快捷键速查检查通过');
