/* 离开当前预览后，不向跳转页面注入补丁诊断代码。 */
'use strict';
const assert=require('assert'),fs=require('fs'),JSDOM=require('jsdom').JSDOM;
const wait=()=>new Promise(resolve=>setTimeout(resolve,30));
(async function(){
 const dom=new JSDOM(fs.readFileSync('src/index.html','utf8'),{runScripts:'outside-only',url:'file:///editor/src/index.html'}),w=dom.window,d=w.document;let saves=0, scripts=[];
 w.pe={getRuntime:async()=>({}),openFile:async()=>({ok:true,path:'F:/proto/a.html',clean:'<body></body>',patches:[{type:'text',selector:'#x'}],revision:'v1'}),writePreview:async()=>({ok:true,file:'F:/proto/preview.html'}),
 registerPreviewSession:async p=>({ok:true,session:'token'+p.sequence,url:'file:///F:/proto/preview.html?pe='+p.sequence+'&peSession=token'+p.sequence}),confirmPatchIssues:async()=>true,saveFile:async()=>{saves++;return {ok:true,revision:'v2'}},cleanupPreview(){}};
 w.eval(fs.readFileSync('src/component-library.js','utf8'));w.eval(fs.readFileSync('src/editor.js','utf8'));d.getElementById('btn-open').click();await wait();
 const view=d.getElementById('preview');let current=view.src;view.getURL=()=>current;view.send=()=>{};view.executeJavaScript=async code=>{scripts.push(code);return code.includes('__PE_INSPECT_PATCHES__')?[]:null;};
 function ready(){const e=new w.Event('ipc-message');e.channel='pe-log';e.args=['inject-ready',new URL(view.src).searchParams.get('peSession')];view.dispatchEvent(e);view.dispatchEvent(new w.Event('did-finish-load'));}
 ready();await wait();current='https://example.test/foreign';const nav=new w.Event('did-start-navigation');nav.url=current;nav.isMainFrame=true;nav.isInPlace=false;view.dispatchEvent(nav);
 scripts=[];d.getElementById('btn-save').click();await wait();assert.equal(saves,0,'离开预览时不得保存');assert(!scripts.some(code=>code.includes('__PE_INSPECT_PATCHES__')),'不得在外部页面执行诊断');
 d.getElementById('btn-return-preview').click();await wait();current=view.src;ready();await wait();scripts=[];d.getElementById('btn-save').click();await wait();assert.equal(saves,1,'返回原预览后可保存');assert(scripts.some(code=>code.includes('location.protocol')&&code.includes('__PE_INSPECT_PATCHES__')),'诊断脚本应验证 URL 和会话');
 dom.window.close();console.log('离开预览保存保护检查通过');
})().catch(e=>{console.error(e);process.exitCode=1});
