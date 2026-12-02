/* webview 进入文档时，preload 必须已经设置。 */
'use strict';
var assert=require('assert'),fs=require('fs'),JSDOM=require('jsdom').JSDOM;
var dom=new JSDOM(fs.readFileSync('src/index.html','utf8'),{runScripts:'outside-only',url:'file:///C:/editor/src/index.html'});
var w=dom.window,d=w.document,canvas=d.getElementById('canvas'),original=canvas.appendChild,preloadAtAttach=null;
canvas.appendChild=function(node){var view=node.querySelector && node.querySelector('webview');if(view)preloadAtAttach=view.getAttribute('preload');return original.call(this,node);};
w.pe={getRuntime:function(){return new Promise(function(){});},cleanupPreview:function(){}};
w.eval(fs.readFileSync('src/component-library.js','utf8'));w.eval(fs.readFileSync('src/editor.js','utf8'));
assert.strictEqual(preloadAtAttach,'file:///C:/editor/src/inject.js','挂载前必须设置可信预加载 URL');
dom.window.close();
(async function(){
 var second=new JSDOM(fs.readFileSync('src/index.html','utf8'),{runScripts:'outside-only',url:'file:///C:/editor/src/index.html'}),x=second.window,doc=x.document;
 x.pe={getRuntime:async function(){return {injectUrl:'file:///C:/different/inject.js'};},openFile:async function(){return {ok:true,path:'C:/proto/a.html',clean:'<body></body>',patches:[],revision:'v1'};},writePreview:async function(){return {ok:true,file:'C:/proto/preview.html'};},cleanupPreview:function(){}};
 x.eval(fs.readFileSync('src/component-library.js','utf8'));x.eval(fs.readFileSync('src/editor.js','utf8'));doc.getElementById('btn-open').click();await new Promise(function(resolve){setTimeout(resolve,60);});
 assert(!doc.getElementById('preview').getAttribute('src'),'预加载路径不一致时不得导航');assert.match(doc.getElementById('status').textContent,/预加载脚本路径不一致/);
 second.window.close();console.log('webview 预加载设置时机检查通过');
})().catch(function(e){console.error(e);process.exitCode=1});
