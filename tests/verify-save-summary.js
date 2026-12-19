'use strict';
/* 保存修改摘要：补丁分类计数、描述行与截断。 */
const assert = require('assert');
const Summary = require('../src/save-summary');

const patches = [
  { type: 'text', value: '新的标题', hint: '标题' },
  { type: 'style', css: { color: '#123456', fontSize: '18px' }, hint: '主按钮' },
  { type: 'batch', patches: [{ type: 'attr', name: 'title' }, { type: 'interaction', action: { type: 'navigate' } }] },
  { type: 'insert' }, { type: 'delete' }, { type: 'reorder' }, { type: 'reorder-edge' },
  { type: 'options', options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }] }
];
const summary = Summary.summarize(patches);
assert.strictEqual(summary.total, 9);
assert.deepStrictEqual(summary.groups.map(function (g) { return g.type + ':' + g.count; }),
  ['text:1', 'style:1', 'attr:1', 'options:1', 'interaction:1', 'insert:1', 'delete:1', 'reorder:1', 'reorder-edge:1']);
assert.ok(summary.groups.some(function (g) { return g.label === '文字' && g.count === 1; }));
assert.ok(summary.groups.some(function (g) { return g.label === '样式' && g.count === 1; }));

const lines = Summary.lines(patches, 3);
assert.strictEqual(lines.length, 4);
assert.ok(lines[0].includes('文字：新的标题'));
assert.ok(lines[1].includes('样式：color、fontSize'));
assert.ok(lines[2].includes('属性：title'));
assert.ok(lines[3].includes('另外 6 处修改'));

assert.deepStrictEqual(Summary.summarize([]), { total: 0, groups: [], counts: {} });
assert.deepStrictEqual(Summary.lines([]), []);
console.log('保存修改摘要检查通过');
