/* 验证同节点多选择器、原型重绘和弹窗自身动作的状态恢复。 */
'use strict';
var assert = require('assert'), fs = require('fs'), JSDOM = require('jsdom').JSDOM;
var html = '<!doctype html><button id="open">打开</button><button id="text">文字</button>' +
  '<section id="modal" data-pe-kind="dialog" data-pe-widget="dialog"><button data-pe-action="dialog-open" aria-expanded="false">打开</button><div data-pe-dialog hidden>弹窗<button data-pe-action="dialog-close">关闭</button></div></section>' +
  '<div id="area"><p id="one" class="notice">原始</p></div><p id="other">其他</p>';
var dom = new JSDOM(html, { runScripts:'outside-only', url:'https://example.test/' }), w=dom.window, d=w.document;
w.__PE_NO_OBSERVER__=true;
w.__PE_PATCHES__=[
 {type:'interaction',selector:'#open',action:{interactions:[{trigger:'click',actions:[{type:'dialog-open',target:'#modal'},{type:'text',target:'#one',value:'甲'},{type:'text',target:'.notice',value:'乙'},{type:'text',target:'#one',value:'甲'}]}]}},
 {type:'interaction',selector:'#text',action:{type:'text',target:'#other',value:'更改'}}
];
w.eval(fs.readFileSync('src/runtime.js','utf8')); w.eval(fs.readFileSync('src/widget-runtime.js','utf8')); d.dispatchEvent(new w.Event('DOMContentLoaded'));
d.querySelector('#open').click();
assert.equal(d.querySelector('#one').textContent,'甲');
var panel=d.querySelector('[data-pe-dialog]'); assert.equal(panel.hidden,false);
// 模拟内置关闭按钮对面板的正常操作，其他动作不得重新打开。
d.querySelector('[data-pe-action="dialog-close"]').click();
assert.equal(panel.hidden, true, '内置关闭按钮应关闭弹窗');
d.querySelector('#text').click();
assert.equal(panel.hidden,true,'其他文字动作不得覆盖组件自己关闭的状态');
// 重放期间也不得恢复旧的弹窗状态。
w.__PE_REPLAY__(); assert.equal(panel.hidden,true,'重放不能覆盖同一 DOM 上的用户操作');
// 两个过去指向同一节点的选择器在重绘后分别指向不同节点。
d.querySelector('#area').innerHTML='<p id="one">第一基线</p><p class="notice">第二基线</p>';
w.__PE_REPLAY__();
assert.equal(d.querySelector('#one').textContent,'甲'); assert.equal(d.querySelector('.notice').textContent,'甲');
// 替换按钮而保留面板，新按钮的原始属性也应被捕获。
var trigger=d.querySelector('[data-pe-action="dialog-open"]'); trigger.outerHTML='<button data-pe-action="dialog-open" aria-expanded="mixed">新按钮</button>';
d.querySelector('#open').click();
assert.equal(d.querySelector('[data-pe-action="dialog-open"]').getAttribute('aria-expanded'),'true');
w.__PE_RESET_INTERACTIONS__();
assert.equal(d.querySelector('#one').textContent,'第一基线','重绘后第一节点独立复位');
assert.equal(d.querySelector('.notice').textContent,'第二基线','重绘后第二节点独立复位');
assert.equal(d.querySelector('[data-pe-action="dialog-open"]').getAttribute('aria-expanded'),'mixed','替换的按钮独立复位');
dom.window.close();
// 先用 class 后用 id 修改同一节点，class 在原节点仍存在时转移到新节点。
var next = new JSDOM('<!doctype html><button id="act">执行</button><p id="one" class="notice">原始</p><p id="two">第二原文</p><p id="third">初始</p><p id="empty"></p><p id="append"></p><p id="inplace">最初</p>', { runScripts:'outside-only', url:'https://example.test/' });
var x=next.window, xd=x.document;
x.__PE_NO_OBSERVER__=true;
x.__PE_PATCHES__=[{type:'interaction',selector:'#act',action:{interactions:[{trigger:'click',actions:[
 {type:'text',target:'.notice',value:'甲'}, {type:'text',target:'#one',value:'乙'},
 {type:'text',target:'#third',value:'临时'}, {type:'text',target:'#empty',value:'临时'},
 {type:'text',target:'#append',value:'临时'}, {type:'text',target:'#inplace',value:'临时'}
]}]}}];
x.eval(fs.readFileSync('src/runtime.js','utf8')); xd.dispatchEvent(new x.Event('DOMContentLoaded'));
xd.querySelector('#act').click();
xd.querySelector('#one').classList.remove('notice'); xd.querySelector('#two').classList.add('notice');
var third=xd.querySelector('#third'); third.replaceChild(xd.createTextNode('business'),third.firstChild);
xd.querySelector('#append').appendChild(xd.createTextNode('追加业务'));
xd.querySelector('#inplace').firstChild.nodeValue='原地业务';
x.__PE_REPLAY__();
assert.equal(xd.querySelector('#one').textContent,'乙'); assert.equal(xd.querySelector('#two').textContent,'乙');
assert.equal(third.textContent,'临时');
x.__PE_RESET_INTERACTIONS__();
assert.equal(xd.querySelector('#one').textContent,'原始','class 先记录时原节点保留自身基线');
assert.equal(xd.querySelector('#two').textContent,'第二原文','class 指向的新节点保留自身基线');
assert.equal(third.textContent,'business','替换直接文本节点后恢复业务文本');
assert.equal(xd.querySelector('#empty').childNodes.length,0,'原本没有文本的节点复位时移除临时文本');
assert.equal(xd.querySelector('#append').textContent,'追加业务','保留业务追加的文本并移除临时文本');
assert.equal(xd.querySelector('#inplace').textContent,'原地业务','保留业务直接修改的文本');
next.window.close();
// 原先不同节点的选择器合并时，以真实节点为单位共享基线与最新动作。
var merged = new JSDOM('<!doctype html><button id="first">执行</button><button id="last">更新</button><p id="one">原始一</p><p id="two" class="notice">原始二</p>', { runScripts:'outside-only', url:'https://example.test/' });
var mw=merged.window, md=mw.document;
mw.__PE_NO_OBSERVER__=true;
mw.__PE_PATCHES__=[
 {type:'interaction',selector:'#first',action:{interactions:[{trigger:'click',actions:[{type:'text',target:'#one',value:'甲'},{type:'text',target:'.notice',value:'乙'}]}]}},
 {type:'interaction',selector:'#last',action:{type:'text',target:'#one',value:'最新'}}
];
mw.eval(fs.readFileSync('src/runtime.js','utf8')); md.dispatchEvent(new mw.Event('DOMContentLoaded'));
md.querySelector('#first').click();
md.querySelector('#two').classList.remove('notice'); md.querySelector('#one').classList.add('notice');
mw.__PE_REPLAY__();
assert.equal(md.querySelector('#one').textContent,'乙','合并重放按动作顺序保留最新文字');
md.querySelector('#last').click();
assert.equal(md.querySelector('#one').textContent,'最新','合并选择器后最新动作不得被旧状态覆盖');
mw.__PE_RESET_INTERACTIONS__();
assert.equal(md.querySelector('#one').textContent,'原始一','合并后原节点恢复原始基线');
assert.equal(md.querySelector('#two').textContent,'原始二','迁移前节点也恢复自身基线');
merged.window.close();
// 一条交互修改输入框后，异步动作不能覆盖用户后续输入。
var inputDom = new JSDOM('<!doctype html><button id="go">执行</button><input id="field" value="旧值">', { runScripts:'outside-only', url:'https://example.test/' });
var iw=inputDom.window, idoc=iw.document;
iw.__PE_NO_OBSERVER__=true;
iw.__PE_PATCHES__=[{type:'interaction',selector:'#go',action:{interactions:[{trigger:'click',actions:[{type:'text',target:'#field',value:'交互值'},{type:'delay',ms:20},{type:'hide',target:'#field'}]}]}}];
iw.eval(fs.readFileSync('src/runtime.js','utf8')); idoc.dispatchEvent(new iw.Event('DOMContentLoaded'));
idoc.querySelector('#go').click(); var field=idoc.querySelector('#field');
assert.equal(field.value,'交互值'); field.value='用户输入';
setTimeout(function () {
  try {
    assert.equal(field.style.display,'none','延时动作已执行');
    assert.equal(field.value,'用户输入','隐藏动作不能覆盖用户后续输入');
    iw.__PE_REPLAY__(); assert.equal(field.value,'用户输入','重放不能覆盖同一输入框的用户后续输入');
    iw.__PE_RESET_INTERACTIONS__();
    assert.equal(field.value,'用户输入','复位不能覆盖用户后续输入');
    console.log('交互别名、外部弹窗状态和重绘复位检查通过'); inputDom.window.close();
  } catch (e) { console.error(e); inputDom.window.close(); process.exitCode=1; }
}, 50);
