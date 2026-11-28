'use strict';
var assert = require('assert');
var JSDOM = require('jsdom').JSDOM;
var history = require('../src/change-history');
var doc = new JSDOM('<div id="history"></div>').window.document;
var selected = [], deleted = [];
var panel = history.create({ document: doc, mount: doc.getElementById('history'), onSelect: function (s) { selected.push(s); }, onDelete: function (i, path) { deleted.push({ index: i, path: path }); } });
panel.render([
  { type: 'style', selector: '#button', hint: '提交按钮', css: { width: '120px' } },
  { type: 'insert', id: 'insert-1', parentSelector: '#card', hint: '<img src=x onerror=alert(1)>' },
  { type: 'batch', hint: '批量', patches: [{ type: 'text', selector: '#missing', value: '你好' }, { type: 'attr', selector: '#button', name: 'title', value: '提示' }] }
], [{ selector: '#missing', role: 'element', reason: 'missing', count: 0 }, { selector: '#card', role: 'parent', reason: 'ambiguous', count: 2 }]);
var rows = doc.querySelectorAll('.change-history-row[data-patch-index]');
assert.strictEqual(rows.length, 3);
assert.match(rows[0].textContent, /样式.*提交按钮.*宽度.*120px/);
assert.strictEqual(doc.querySelectorAll('img').length, 0, '元件名称按纯文本显示');
assert(rows[1].classList.contains('has-issue'));
assert.match(rows[1].textContent, /多个|2/);
assert(rows[2].classList.contains('has-issue'));
rows[0].querySelector('.change-history-select').click();
rows[1].querySelector('.change-history-select').click();
rows[1].querySelector('.change-history-delete').click();
assert.deepStrictEqual(selected, ['#button', '[data-pe-insert="insert-1"]']);
assert.deepStrictEqual(deleted, [{ index: 1, path: undefined }]);
rows[2].querySelector('.change-history-toggle').click();
var children = rows[2].querySelectorAll('.change-history-child');
assert.strictEqual(children.length, 2);
assert(children[0].classList.contains('has-issue'));
assert.match(children[0].textContent, /失效|找不到/);
children[0].querySelector('.change-history-select').click();
assert.strictEqual(selected[2], '#missing');
children[0].querySelector('.change-history-delete').click();
assert.deepStrictEqual(deleted[1], { index: 2, path: [0] });
panel.render([{ type: 'batch', patches: [{ type: 'batch', patches: [{ type: 'text', selector: '#nested', value: '嵌套' }] }] }], []);
var nested = doc.querySelector('.change-history-row');
nested.querySelector('.change-history-toggle').click();
var innerBatch = nested.querySelector('.change-history-child');
innerBatch.querySelector('.change-history-toggle').click();
innerBatch.querySelector('.change-history-child').querySelector('.change-history-delete').click();
assert.deepStrictEqual(deleted[2], { index: 0, path: [0, 0] });
panel.render([{ type: 'interaction', selector: '#source', action: { interactions: [{ trigger: 'click', actions: [{ type: 'show', target: '#lost' }, { type: 'delay', ms: 1500 }] }, { trigger: 'mouseleave', actions: [{ type: 'hide', target: '#other' }] }] } }], [{ selector: '#lost', role: 'interaction-target', reason: 'missing', count: 0 }]);
assert(doc.querySelector('.change-history-row').classList.contains('has-issue'), '多动作目标失效应标红');
assert.match(doc.querySelector('.change-history-row').textContent, /2 条交互/, '多交互摘要应显示数量');
panel.render([], []);
assert.match(doc.getElementById('history').textContent, /暂无/);
console.log('修改记录面板检查通过');
