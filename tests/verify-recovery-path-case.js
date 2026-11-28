/* 按主进程同路径规则处理丢弃修改和恢复提示。 */
'use strict';
const assert=require('assert'),fs=require('fs'),JSDOM=require('jsdom').JSDOM;
const wait=()=>new Promise(resolve=>setTimeout(resolve,50));
async function run(windows){
 const dom=new JSDOM(fs.readFileSync('src/index.html','utf8'),{runScripts:'outside-only',url:'https://editor.local/'}),w=dom.window,d=w.document;
 const first=windows?'C:/Pages/A.html':'/tmp/A.html',second=windows?'c:/pages/a.html':'/tmp/a.html';let openCount=0,prompts=0;
 const records={[first]:{path:first,revision:'v1',patches:[{type:'text',selector:'#a',value:'旧'}],savedAt:1},[second]:{path:second,revision:'v1',patches:[{type:'text',selector:'#a',value:'旧'}],savedAt:1}};
 w.pe={getRuntime:async()=>({}),openFile:async()=>({ok:true,path:++openCount===1?first:second,revision:'v1',clean:'<body></body>',patches:[]}),writePreview:async()=>({ok:true,file:windows?'C:/Pages/preview.html':'/tmp/preview.html'}),
   confirmRefresh:async()=>'discard',readRecovery:async p=>openCount===1?null:records[p],confirmRecovery:async()=>{prompts++;return 'discard';},
   sameRecoveryPath:async(a,b)=>windows?a.toLowerCase()===b.toLowerCase():a===b,clearRecovery:async()=>true,writeRecovery:async()=>true,cleanupPreview:()=>{}};
 w.eval(fs.readFileSync('src/component-library.js','utf8'));w.eval(fs.readFileSync('src/editor.js','utf8'));d.querySelector('#btn-open').click();await wait();await wait();
 const view=d.querySelector('#preview');view.executeJavaScript=()=>Promise.resolve();const session=new URL(view.src).searchParams.get('peSession');
 function emit(ch,value){const e=new w.Event('ipc-message');e.channel=ch;e.args=[value,session];view.dispatchEvent(e);}
 emit('pe-log','inject-ready');emit('pe-patch',{id:'new',type:'text',selector:'#a',value:'新'});
 d.querySelector('#btn-open').click();await wait();await wait();await wait();dom.window.close();return prompts;
}
(async()=>{assert.equal(await run(true),0,'Windows 路径大小写不同仍视为当前文件，不再提示已丢弃内容');assert.equal(await run(false),1,'Linux 的大小写不同文件应单独提示恢复');console.log('恢复路径大小写与丢弃行为检查通过');})().catch(e=>{console.error(e);process.exitCode=1;});
