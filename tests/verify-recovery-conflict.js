/* 文件版本变化时必须让用户明确选择恢复或丢弃。 */
'use strict';
const assert=require('assert'),fs=require('fs'),JSDOM=require('jsdom').JSDOM;
const wait=()=>new Promise(resolve=>setTimeout(resolve,40));
async function scenario(decision){
  const dom=new JSDOM(fs.readFileSync('src/index.html','utf8'),{runScripts:'outside-only',url:'https://editor.local/'}),w=dom.window,d=w.document;
  let stored={path:'F:/case/a.html',revision:'old',savedAt:5,patches:[{type:'text',selector:'#x',value:'恢复'}]},confirmed=null;
  w.pe={getRuntime:async()=>({}),openFile:async()=>({ok:true,path:'F:/case/a.html',revision:'new',clean:'<body></body>',patches:[]}),
    writePreview:async()=>({ok:true,file:'F:/case/preview.html'}),readRecovery:async()=>stored,confirmRecovery:async p=>{confirmed=p;return decision;},
    clearRecovery:async p=>{if(!p.expectedSavedAt || stored.savedAt===p.expectedSavedAt) stored=null;},writeRecovery:async()=>{},cleanupPreview:()=>{}};
  w.eval(fs.readFileSync('src/component-library.js','utf8'));w.eval(fs.readFileSync('src/editor.js','utf8'));
  d.querySelector('#btn-open').click();await wait();await wait();
  const result={confirmed,count:d.querySelector('#patch-count').textContent,stored,status:d.querySelector('#status').textContent};dom.window.close();return result;
}
(async function(){
  let r=await scenario('restore');assert(r.confirmed.conflict,'文件版本不同必须明确提醒');assert.match(r.count,/1 处修改/);assert(r.stored,'恢复后保留快照直到保存');
  r=await scenario('discard');assert(r.confirmed.conflict);assert.match(r.count,/0 处修改/);assert.equal(r.stored,null,'丢弃恢复快照后删除文件');
  r=await scenario('cancel');assert.match(r.status,/取消/);assert(r.stored,'取消应保留恢复记录');
  console.log('恢复版本冲突、丢弃和取消检查通过');
})().catch(e=>{console.error(e);process.exitCode=1;});
