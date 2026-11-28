/* 我的组件与内置组件共用放置入口。 */
'use strict';
var assert=require('assert'), JSDOM=require('jsdom').JSDOM, library=require('../src/component-library.js');
var doc=new JSDOM('<input id="search"><div id="list"></div>').window.document, selected=[],renamed=[],deleted=[];
var lib=library.createLibrary({document:doc,list:doc.querySelector('#list'),search:doc.querySelector('#search'),components:[{name:'按钮',category:'基础',html:'<button>按钮</button>'}],onActivate:function(c){selected.push(c);},onDragStart:function(){},onRename:function(c){renamed.push(c.id);},onDelete:function(c){deleted.push(c.id);}});
lib.setCustom([{id:'mine',name:'提交',category:'表单',html:'<button>提交</button>'}]);
assert.match(doc.querySelector('#list').textContent,/我的组件/);
assert.match(doc.querySelector('#list').textContent,/表单/);
var item=doc.querySelector('[data-custom-id="mine"]'); assert(item); item.querySelector('.component').click();
assert.equal(selected[0].html,'<button>提交</button>'); assert.equal(selected[0].custom,true);
item=doc.querySelector('[data-custom-id="mine"]'); item.querySelector('[data-custom-action="rename"]').click(); item.querySelector('[data-custom-action="delete"]').click();
assert.deepStrictEqual(renamed,['mine']);assert.deepStrictEqual(deleted,['mine']);
doc.querySelector('#search').value='表单';doc.querySelector('#search').dispatchEvent(new doc.defaultView.Event('input'));
assert(doc.querySelector('[data-custom-id="mine"]'));assert(!doc.querySelector('[data-component-index="0"]'));
console.log('我的组件搜索、操作和放置检查通过');
