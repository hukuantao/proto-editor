const assert = require('assert');
const { JSDOM } = require('jsdom');
const { createLibrary } = require('../src/component-library');
const dom = new JSDOM('<input id="search"><div id="list"></div>');
const { document } = dom.window;
const activated = [], dragged = [];
const components = [
  { name: '主按钮', category: '基础', html: '<button>按钮</button>' },
  { name: '输入框', category: '表单', html: '<input>' },
  { name: '标题', category: '基础', html: '<h3>标题</h3>' }
];
createLibrary({ document, list: document.getElementById('list'), search: document.getElementById('search'), components,
  onActivate: c => activated.push(c.name), onDragStart: (c, e) => { dragged.push(c.name); e.dataTransfer.setData('text/plain', 'test'); } });
assert.strictEqual(document.querySelectorAll('.component-group').length, 2, 'shows categories');
assert.strictEqual(document.querySelectorAll('.component').length, 3, 'shows all components');
document.getElementById('search').value = '输入';
document.getElementById('search').dispatchEvent(new dom.window.Event('input'));
assert.deepStrictEqual([...document.querySelectorAll('.component')].map(e => e.textContent.trim()), ['输入框']);
document.querySelector('.component').click();
assert.deepStrictEqual(activated, ['输入框']);
const drag = new dom.window.Event('dragstart', { bubbles: true, cancelable: true });
drag.dataTransfer = { setData(type, value) { this[type] = value; } };
document.querySelector('.component').dispatchEvent(drag);
assert.deepStrictEqual(dragged, ['输入框']);
assert.strictEqual(drag.dataTransfer['text/plain'], 'test');
document.getElementById('search').value = '没有这个组件';
document.getElementById('search').dispatchEvent(new dom.window.Event('input'));
assert(document.querySelector('.component-empty'), 'shows empty search state');
console.log('Component library checks passed');
dom.window.close();
