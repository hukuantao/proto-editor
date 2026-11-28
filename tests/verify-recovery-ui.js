/* 校验恢复、丢弃与保存后的恢复文件清理。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms || 20));
(async function () {
  const dom = new JSDOM(fs.readFileSync('src/index.html','utf8'), {runScripts:'outside-only',url:'https://editor.local/'});
  const w=dom.window, doc=w.document, calls=[], records={}; let tick, menu, choice='restore', holdWrite=false, releaseWrite;
  const realSetInterval=w.setInterval.bind(w);
  w.setInterval=function(fn,ms){ if(ms===10000){tick=fn;return 1;} return realSetInterval(fn,ms); };
  const file='F:/pages/a.html';
  const disk={ok:true,path:file,clean:'<body><p id="x">原始</p></body>',patches:[],revision:'v1'};
  records[file]={path:file,revision:'v1',patches:[{id:'restored',type:'text',selector:'#x',value:'恢复'}],savedAt:100};
  w.pe={getRuntime:async()=>({}),openFile:async()=>disk,writePreview:async p=>({ok:true,file:'F:/pages/preview.html'}),
    readRecovery:async p=>records[p] || null,confirmRecovery:async p=>{calls.push(['confirm',p]);return choice;},
    writeRecovery:async p=>{calls.push(['write',p]);if(holdWrite) await new Promise(resolve=>{releaseWrite=resolve;});records[p.path]=p;return {ok:true};},
    clearRecovery:async p=>{calls.push(['clear',p]);delete records[p.path];return {ok:true};},
    saveFile:async p=>({ok:true,count:p.patches.length,revision:'v2'}),notifyDirty:()=>{},cleanupPreview:()=>{},onMenuAction:fn=>{menu=fn;}};
  w.eval(fs.readFileSync('src/component-library.js','utf8'));w.eval(fs.readFileSync('src/editor.js','utf8'));
  doc.querySelector('#btn-open').click();await wait(80);
  assert(calls.some(c=>c[0]==='confirm' && !c[1].conflict && c[1].count===1),'打开恢复应按补丁数确认');
  assert.match(doc.querySelector('#patch-count').textContent,/1 处修改/,'恢复补丁应进入编辑会话');
  assert(tick,'应设置十秒周期'); tick(); await wait(40);
  assert(calls.some(c=>c[0]==='write' && c[1].revision==='v1'),'未保存状态应生成快照');
  holdWrite=true; tick(); await wait(30); assert(releaseWrite,'第二次写入应在测试中保持未完成');
  const view=doc.querySelector('#preview');view.executeJavaScript=()=>Promise.resolve([]);
  doc.querySelector('#btn-save').click(); await wait(40);
  releaseWrite(); await wait(100);
  assert(!records[file],'保存成功应在先前异步写入完成后清理，防止快照复活');
  assert.equal(calls.at(-1)[0],'clear','清理应排在已开始的写入之后');
  dom.window.close();console.log('恢复提示、周期快照及保存清理检查通过');
})().catch(e=>{console.error(e);process.exitCode=1;});
