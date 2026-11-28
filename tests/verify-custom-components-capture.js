/* 保存组件前只复制原型标记并移除编辑器痕迹。 */
'use strict';
var assert=require('assert'),fs=require('fs'),JSDOM=require('jsdom').JSDOM;
var dom=new JSDOM('<!doctype html><body><div id="card" data-pe-insert="x" class="card pe-hover" data-pe-interaction="{}"><span class="pe-multi-selected keep" data-pe-edit-mode="edit">内容</span><b id="pe-prototype-content">保留内容</b><template><span class="pe-hidden keep" data-pe-test="1">模板</span><template><i data-pe-child="1">嵌套</i></template></template><div id="pe-overlay">覆盖层</div></div><svg id="drawing"><circle id="dot"></circle></svg></body>',{runScripts:'outside-only',pretendToBeVisual:true,url:'file:///example.html'});
var w=dom.window,doc=w.document,sent=[],command;w.require=function(){return{ipcRenderer:{sendToHost:function(){sent.push(Array.prototype.slice.call(arguments));},on:function(_name,fn){command=fn;}}}};
w.eval(fs.readFileSync('src/inject.js','utf8'));doc.dispatchEvent(new w.Event('DOMContentLoaded'));
command(null,{cmd:'component-capture',selector:'#card',request:'one'});
var result=sent.filter(function(e){return e[0]==='pe-component-captured';}).pop();
assert(result && result[1].ok,'应捕获当前元件');
assert.match(result[1].html,/class="card"/);assert.match(result[1].html,/class="keep"/);
assert.doesNotMatch(result[1].html,/\bpe-|data-pe-/);assert.match(result[1].html,/保留内容/,'普通元件仅移除标识并保留内容'); assert.match(result[1].html,/模板/,'模板内容应保留');assert.equal(doc.querySelector('#card').getAttribute('data-pe-insert'),'x','不修改画布原件');
command(null,{cmd:'component-capture',selector:'#dot',request:'svg'});
assert.equal(sent.filter(function(e){return e[0]==='pe-component-captured';}).pop()[1].namespace,'http://www.w3.org/2000/svg','保存 SVG 子节点时记录命名空间');
command(null,{cmd:'component-capture',selector:'#missing',request:'two'});
assert.equal(sent.filter(function(e){return e[0]==='pe-component-captured';}).pop()[1].ok,false,'目标失效时明确失败');
console.log('自定义组件捕获与清理检查通过');dom.window.close();
