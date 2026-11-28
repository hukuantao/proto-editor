/* 从目标原型读取主色，响应宿主请求且不留下额外 DOM。 */
'use strict';
var assert = require('assert'), fs = require('fs'), JSDOM = require('jsdom').JSDOM;
function inspect(markup) {
  var dom = new JSDOM(markup, {runScripts:'outside-only',pretendToBeVisual:true,url:'file:///prototype.html'});
  var w=dom.window, sent=[], command;
  w.require=function(){return {ipcRenderer:{sendToHost:function(){sent.push([].slice.call(arguments));},on:function(_name, fn){command=fn;}}};};
  w.eval(fs.readFileSync('src/inject.js','utf8')); w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  command(null,{cmd:'get-prototype-theme'});
  var found=sent.filter(function(e){return e[0]==='pe-theme-color';}).pop();
  var result=found && found[1]; dom.window.close(); return result;
}
assert.equal(inspect('<style>:root{--primary:#18a957}</style><body><button>提交</button>'),'#18a957');
assert.equal(inspect('<style>:root{--primary:invalid;--color-primary:rgb(17, 68, 136)}</style><body></body>'),'rgb(17, 68, 136)');
assert.equal(inspect('<body><button class="primary" style="background:rgb(200, 30, 80)">确定</button></body>'),'rgb(200, 30, 80)');
assert.equal(inspect('<body><button style="background:rgb(30, 60, 190)">普通</button><button class="btn-primary" style="background:rgb(200, 30, 80)">主按钮</button></body>'),'rgb(200, 30, 80)','优先使用明确主按钮');
assert.equal(inspect('<body><button class="btn-primary" style="background:rgb(25, 25, 25)">黑色主题</button><button style="background:rgb(30, 60, 190)">普通</button></body>'),'rgb(25, 25, 25)','显式主按钮可使用灰阶主题');
assert.equal(inspect('<body></body>'),null);
console.log('原型主色推断检查通过');
