/* 主色开关一致应用于点击放置和拖入，跳过自定义组件。 */
'use strict';
var assert = require('assert'), fs = require('fs'), JSDOM = require('jsdom').JSDOM;
var dom = new JSDOM(fs.readFileSync('src/index.html','utf8'), {runScripts:'outside-only',url:'https://editor.local/'});
var w = dom.window, d = w.document, sent = [], options, opens=0;
w.pe = { getRuntime: async function(){return {};}, openFile: async function(){opens++;return {path:opens===1?'F:/a.html':'F:/b.html',clean:'<body></body>',patches:[]};}, writePreview: async function(){return {ok:true,file:'F:/preview.html'};}, cleanupPreview: function(){} };
w.eval(fs.readFileSync('src/theme-controls.js','utf8'));
w.PEComponentLibrary = { createLibrary:function(value){options=value;return {clearActive:function(){}};} };
w.eval(fs.readFileSync('src/editor.js','utf8'));
var view=d.getElementById('preview'); view.send=function(_channel,cmd){sent.push(cmd);}; view.executeJavaScript=async function(){};
function wait(){return new Promise(function(resolve){setTimeout(resolve,30);});}
(async function(){
  d.getElementById('btn-open').click(); await wait();
  var session=new URL(view.src).searchParams.get('peSession');
  var ready=new w.Event('ipc-message');ready.channel='pe-log';ready.args=['inject-ready',session];view.dispatchEvent(ready);
  var message=new w.Event('ipc-message');message.channel='pe-theme-color';message.args=['rgb(18, 150, 72)',session];view.dispatchEvent(message);
  var toggle=d.getElementById('theme-use-prototype');assert(toggle && !toggle.checked,'主色开关默认关闭');
  toggle.checked=true;toggle.dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(w.localStorage.getItem('proto-editor-use-prototype-theme-v1'),'true');
  var builtin=options.components.find(function(item){return item.name==='主按钮';});
  options.onActivate(builtin);
  assert.match(sent.filter(function(x){return x.cmd==='place';}).pop().html,/#129648/i,'点击放置使用主色');
  var transfer={setData:function(){}};
  options.onDragStart(builtin,{dataTransfer:transfer});
  assert.match(sent.filter(function(x){return x.cmd==='prepare-component-drag';}).pop().html,/#129648/i,'拖入使用同一颜色');
  options.onActivate({name:'自定义',custom:true,html:'<button style="color:#2f6fed">自定义</button>'});
  assert.match(sent.filter(function(x){return x.cmd==='place';}).pop().html,/#2f6fed/i,'自定义组件维持自身颜色');
  d.getElementById('btn-open').click(); await wait();
  view.dispatchEvent(message);
  options.onActivate(builtin);
  assert.match(sent.filter(function(x){return x.cmd==='place';}).pop().html,/#2f6fed/i,'切换原型后旧会话主色不可沿用');
  toggle.checked=false;toggle.dispatchEvent(new w.Event('change',{bubbles:true}));options.onActivate(builtin);
  assert.match(sent.filter(function(x){return x.cmd==='place';}).pop().html,/#2f6fed/i,'关闭开关后恢复模板颜色');
  dom.window.close();console.log('主色开关、点击拖入及自定义组件检查通过');
})().catch(function(e){console.error(e);dom.window.close();process.exitCode=1;});
