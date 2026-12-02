/* 撤销尚未收到画布回执时，后续历史命令应排队且不能跨文档执行。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(label, predicate) {
  for (let i=0;i<80;i++) { if (predicate()) return; await wait(10); }
  throw new Error('等待超时：' + label);
}
(async function () {
  const dom = new JSDOM(fs.readFileSync('src/index.html','utf8'), {runScripts:'outside-only',pretendToBeVisual:true,url:'file:///editor/index.html'});
  const w=dom.window, doc=w.document, sent=[];
  let openCount=0;
  w.pe={
    getRuntime:async()=>({}), cleanupPreview:()=>{},
    openFile:async()=>({ok:true,path:++openCount===1?'F:/project/one.html':'F:/project/two.html',clean:'<body></body>',patches:[],revision:'r'+openCount}),
    writePreview:async p=>({ok:true,file:p.dir+'/'+p.name}),
    confirmRefresh:async()=> 'discard'
  };
  w.eval(fs.readFileSync('src/component-library.js','utf8'));
  w.eval(fs.readFileSync('src/editor.js','utf8'));
  const view=doc.getElementById('preview');view.send=(_channel,cmd)=>sent.push(cmd);view.executeJavaScript=()=>Promise.resolve();
  function event(channel,data,session){const e=new w.Event('ipc-message');e.channel=channel;e.args=[data,session];view.dispatchEvent(e);}
  function session(){try{return new URL(view.src).searchParams.get('peSession');}catch(e){return null;}}
  doc.querySelector('#btn-open').click(); await until('首个文档',()=>!!session());
  const first=session(); event('pe-log','inject-ready',first);
  event('pe-patch',{type:'text',id:'one',selector:'#a',value:'内容'},first);
  doc.querySelector('#btn-undo').click();
  await until('撤销命令',()=>sent.some(c=>c.cmd==='history-apply'&&c.direction==='undo'));
  const undo=sent.find(c=>c.cmd==='history-apply'&&c.direction==='undo');
  assert.strictEqual(doc.querySelector('#btn-redo').disabled, false, '撤销处理中应允许排队重做');
  doc.querySelector('#btn-redo').click();
  event('pe-history-result',{request:undo.request,ok:true},first);
  await until('排队的重做命令',()=>sent.some(c=>c.cmd==='history-apply'&&c.direction==='redo'));
  const redo=sent.find(c=>c.cmd==='history-apply'&&c.direction==='redo');
  event('pe-history-result',{request:redo.request,ok:true},first);
  await until('重做完成',()=>doc.querySelector('#patch-count').textContent==='1 处修改');
  sent.length=0;doc.querySelector('#btn-undo').click();
  await until('第二次撤销命令',()=>sent.some(c=>c.cmd==='history-apply'&&c.direction==='undo'));
  doc.querySelector('#btn-redo').click(); doc.querySelector('#btn-open').click();
  await until('切换文档',()=>doc.querySelector('#document-name').textContent==='two.html');
  await wait(1350);
  assert(!sent.some(c=>c.cmd==='history-apply'&&c.direction==='redo'),'切换文档后旧会话的排队命令不得执行');
  dom.window.close(); console.log('历史命令排队与会话隔离通过');
})().catch(function(error){console.error(error);process.exitCode=1;});
