const assert = require('assert');
const { JSDOM } = require('jsdom');
const components = require('../src/component-extra');
const expected = ['表格', '分页', '日期选择', '开关', '树形列表', '标签页', '弹窗', '菜单', '搜索栏', '直线', '箭头', '图片'];
assert.deepStrictEqual(components.map(c => c.name), expected);
assert.strictEqual(new Set(components.map(c => c.name)).size, components.length);
for (const component of components) {
  const dom = new JSDOM('<!doctype html><body>' + component.html + '</body>');
  const doc = dom.window.document;
  assert.strictEqual(doc.body.children.length, 1, component.name + ' has a single draggable root');
  assert(!doc.querySelector('script'), component.name + ' has no injected script');
  for (const element of doc.body.querySelectorAll('*')) assert(![...element.attributes].some(a => /^on/i.test(a.name)), 'no inline event handler');
  dom.window.close();
}
const date = new JSDOM(components.find(c => c.name === '日期选择').html);
assert.strictEqual(date.window.document.querySelector('input').type, 'date');
date.window.close();
const tree = new JSDOM(components.find(c => c.name === '树形列表').html);
assert(tree.window.document.querySelector('details > summary'));
tree.window.close();
console.log('Extra components checks passed');
