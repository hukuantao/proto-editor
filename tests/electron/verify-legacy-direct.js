/* 验证直接加载旧原型时只启用当前编辑器运行时。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, ipcMain, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tmp = path.join(root, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
const dir = fs.mkdtempSync(path.join(tmp, 'legacy-direct-'));
const file = path.join(dir, 'original.html');
const runtime = fs.readFileSync(path.join(root, 'tests/fixtures/legacy-interaction-runtime.js'), 'utf8');
const oldPatches = [{ type:'interaction', selector:'#old', action:{ type:'text', target:'#result', value:'旧交互' } }];
const injection = '<!-- PROTO_EDITOR_PATCH_START --><script id="proto-editor-patch-data">window.__PROTO_EDITOR_PATCHES__=' + JSON.stringify(oldPatches) + ';</script><script id="proto-editor-runtime">' + runtime + '</script><!-- PROTO_EDITOR_PATCH_END -->';
fs.writeFileSync(file, '<!doctype html><html><head>' + injection + '</head><body><button id="old">旧</button><span id="result">原文</span><button id="new">新</button><div id="notice">提示</div><script>document.addEventListener("click",function(e){if(e.target.id==="old")document.body.dataset.business=String(1+Number(document.body.dataset.business||0));});</script></body></html>');
app.setPath('userData', dir);
const getPath = app.getPath.bind(app); app.getPath = name => ['userData','documents','temp'].includes(name) ? dir : getPath(name);
dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[file] });
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = function (channel, listener) {
  return handle(channel, channel === 'write-preview' ? async (_event,payload) => ({ok:true,direct:true,target:payload.source}) : listener);
};
function delay(ms){ return new Promise(resolve=>setTimeout(resolve,ms)); }
async function waitFor(label,fn){ for(let i=0;i<120;i++){try{if(await fn())return;}catch(e){} await delay(100);}throw new Error('等待超时：'+label); }
function guest(){ return webContents.getAllWebContents().find(item=>item.getType()==='webview' && item.getURL().includes('peSession=')); }
require(path.join(root,'main.js'));
app.whenReady().then(async function(){
  let host; await waitFor('编辑器',()=>{host=BrowserWindow.getAllWindows()[0];return !!host;});
  await waitFor('打开入口',()=>host.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await host.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('直接预览',()=>guest() && guest().executeJavaScript('!!document.querySelector("#pe-overlay")'));
  let view=guest();
  assert.equal(await view.executeJavaScript('window.__PE_RUNTIME_READY__'), 'pe-editor-preload', '旧运行时必须在注册监听器之前受控');
  const sequence={ interactions:[{trigger:'click',actions:[{type:'toggle',target:'#notice'}]}] };
  await host.webContents.executeJavaScript(`document.querySelector('#preview').send('pe-command',{cmd:'applyInteraction',selector:'#new',action:${JSON.stringify(sequence)}})`);
  await waitFor('新交互已配置',()=>view.executeJavaScript('!!document.querySelector("#new").getAttribute("data-pe-interaction")'));
  await host.webContents.executeJavaScript('document.querySelector("#btn-mode-interact").click()'); await delay(150);
  await view.executeJavaScript('window.__textMutations = 0; new MutationObserver(function(records){ window.__textMutations += records.length; }).observe(document.querySelector("#result"), { characterData:true, childList:true, subtree:true }); document.querySelector("#old").click()');
  await waitFor('旧格式执行',()=>view.executeJavaScript('document.querySelector("#result").textContent === "旧交互"'));
  assert.equal(await view.executeJavaScript('document.body.dataset.business'),'1','原型自身业务监听器执行一次');
  assert.equal(await view.executeJavaScript('window.__textMutations'),1,'新运行时只能注册一次点击处理器');
  await view.executeJavaScript('document.querySelector("#new").click()');
  await waitFor('新交互执行',()=>view.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display === "none"'));
  await view.executeJavaScript('document.querySelector("#new").click()');
  await waitFor('新交互第二次执行',()=>view.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display !== "none"'));
  await host.webContents.executeJavaScript('document.querySelector("#btn-mode-edit").click()');
  await waitFor('还原旧交互',()=>view.executeJavaScript('document.querySelector("#result").textContent === "原文"'));
  console.log('直接加载旧原型的运行时接管与业务脚本检查通过'); app.exit(0);
}).catch(e=>{console.error(e.stack||e);app.exit(1)});
