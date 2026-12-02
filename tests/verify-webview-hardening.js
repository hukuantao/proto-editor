/* 主进程必须约束 webview 的预加载脚本和危险能力。 */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
const handlers = {}, dir = path.join(__dirname, '..', '.tmp', 'webview-hardening'); fs.mkdirSync(dir, {recursive:true});
const source = path.join(dir, 'source.html'); fs.writeFileSync(source, '<html><body>测试</body></html>');
let window;
class FakeWindow {
  constructor(options) { window = this; this.options = options; this.listeners = {}; this.webContents = {mainFrame:{url:'file:///editor/index.html'}, on:(name, fn)=>{this.listeners[name]=fn;}, send() {}}; }
  loadFile() {} on() {} static getAllWindows() {return [];}
}
const electron = {app:{whenReady:()=>Promise.resolve(),on(){},getPath:()=>dir},BrowserWindow:FakeWindow,
 ipcMain:{handle:(name,fn)=>{handlers[name]=fn;},on(){}}, dialog:{showOpenDialog:async()=>({canceled:false,filePaths:[source]})},
 Menu:{buildFromTemplate:x=>x,setApplicationMenu(){}}};
const load=Module._load; Module._load=function(name){return name==='electron'?electron:load.apply(this,arguments)}; require('../main'); Module._load=load;
(async function(){
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.strictEqual(window.options.webPreferences.contextIsolation,true);assert.strictEqual(window.options.webPreferences.nodeIntegration,false);
 assert.strictEqual(window.options.webPreferences.sandbox,true,'宿主必须明确启用沙箱');
 assert.strictEqual(typeof window.listeners['will-attach-webview'],'function','主进程必须检查 webview');
 assert.strictEqual(typeof window.listeners['will-navigate'],'function','宿主窗口应阻止外部导航');
 let blocked=false;window.listeners['will-navigate']({preventDefault(){blocked=true;}},'https://outside.test/');assert(blocked,'宿主不得跳转到外部网页');
 const goodPath=path.join(path.resolve(__dirname,'..'),'src','inject.js');
 let prevented=false, p={preload:require('url').pathToFileURL(goodPath).href}, prefs={nodeIntegration:true,contextIsolation:false,sandbox:false,webSecurity:false,webviewTag:true};
 window.listeners['will-attach-webview']({preventDefault(){prevented=true;}},prefs,p);
 assert(!prevented);assert.equal(prefs.preload,goodPath);assert.equal(prefs.nodeIntegration,false);assert.equal(prefs.contextIsolation,true);assert.equal(prefs.sandbox,true);assert.equal(prefs.webSecurity,true);assert.equal(prefs.webviewTag,false);assert.equal(prefs.nodeIntegrationInSubFrames,false);assert.equal(prefs.nodeIntegrationInWorker,false);
 prevented=false;window.listeners['will-attach-webview']({preventDefault(){prevented=true;}},{},{preload:'file:///evil.js'});assert(prevented,'拒绝其他 preload');
 prevented=false;window.listeners['will-attach-webview']({preventDefault(){prevented=true;}},{},{preload:require('url').pathToFileURL(goodPath).href,allowpopups:''});assert(prevented,'拒绝请求弹窗的 webview');
 await handlers['open-file'](); const host={sender:window.webContents,senderFrame:window.webContents.mainFrame};
 const session=await handlers['register-preview-session'](host,{path:source,sequence:1});
 const mainFrame={url:session.url,processId:123,routingId:456};const guest={hostWebContents:window.webContents,mainFrame};
 assert((await handlers['verify-preview-session']({sender:guest,senderFrame:mainFrame},session.session)).ok,'guest 主帧可获授权');
 assert(!(await handlers['verify-preview-session']({sender:guest,senderFrame:{url:session.url,processId:123,routingId:457}},session.session)).ok,'相同 URL 的子帧不能获得授权');
 console.log('webview 沙箱、预加载和主帧授权检查通过');
})().catch(error=>{console.error(error);process.exitCode=1;});
