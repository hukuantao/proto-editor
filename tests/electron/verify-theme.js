/* 真实 Electron 验证原型主色、两种放置与自定义组件。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tmp = path.join(root, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
const dir = fs.mkdtempSync(path.join(tmp, 'theme-electron-'));
const file = path.join(dir, 'prototype.html');
fs.writeFileSync(file, '<!doctype html><html><head><style>:root{--color-primary:rgb(18, 150, 72)} #host{width:400px;height:300px;background:#fff}</style></head><body><div id="host"></div></body></html>');
fs.writeFileSync(path.join(dir, 'components.json'), JSON.stringify({ components:[{ id:'my-blue', name:'自定义蓝色', category:'我的分类', html:'<button style="color:#2f6fed">自定义蓝色</button>' }], savedAt:Date.now() }));
app.setPath('userData', dir);
const originalGetPath = app.getPath.bind(app); app.getPath = name => ['userData','documents','temp'].includes(name) ? dir : originalGetPath(name);
dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[file] });
function delay(ms){return new Promise(resolve=>setTimeout(resolve,ms));}
async function waitFor(label, predicate){for(let i=0;i<120;i++){try{if(await predicate())return;}catch(e){} await delay(100);}throw new Error('等待超时：'+label);}
function guest(){return webContents.getAllWebContents().find(item=>item.getType()==='webview' && item.getURL().includes('peSession='));}
require(path.join(root,'main.js'));
app.whenReady().then(async function(){
  let host; await waitFor('编辑器',()=>{host=BrowserWindow.getAllWindows()[0];return !!host;});
  await waitFor('打开入口',()=>host.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await host.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('原型主色',()=>host.webContents.executeJavaScript('document.querySelector("#theme-use-prototype").title.includes("#129648")'));
  await waitFor('自定义组件',()=>host.webContents.executeJavaScript('!!Array.from(document.querySelectorAll(".component")).find(x=>x.textContent.includes("自定义蓝色"))'));
  await host.webContents.executeJavaScript('var check=document.querySelector("#theme-use-prototype");check.checked=true;check.dispatchEvent(new Event("change",{bubbles:true})); Array.from(document.querySelectorAll(".component")).find(x=>x.textContent==="主按钮").click();');
  const page=guest();
  async function place(){await page.executeJavaScript('var box=document.querySelector("#host").getBoundingClientRect();document.querySelector("#host").dispatchEvent(new MouseEvent("click",{bubbles:true,clientX:box.left+10,clientY:box.top+10}));');}
  await waitFor('等待放置提示',()=>host.webContents.executeJavaScript('document.querySelector("#status").textContent.includes("点击放置")'));
  await place();
  await waitFor('点击插入',()=>page.executeJavaScript('document.querySelectorAll("[data-pe-insert]").length===1'));
  assert.equal(await page.executeJavaScript('document.querySelector("[data-pe-insert]").style.backgroundColor'),'rgb(18, 150, 72)','点击放置应采用原型主色');
  const token = await host.webContents.executeJavaScript('var transfer=new DataTransfer();var button=Array.from(document.querySelectorAll(".component")).find(x=>x.textContent==="主按钮");button.dispatchEvent(new DragEvent("dragstart",{bubbles:true,cancelable:true,dataTransfer:transfer}));transfer.getData("text/plain");');
  assert(token.startsWith('PE_COMPONENT:'));
  await delay(150);
  await page.executeJavaScript(`var transfer=new DataTransfer();transfer.setData('text/plain',${JSON.stringify(token)});var box=document.querySelector('#host').getBoundingClientRect();document.querySelector('#host').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:box.left+15,clientY:box.top+15}));`);
  await waitFor('拖放插入',()=>page.executeJavaScript('document.querySelectorAll("[data-pe-insert]").length===2'));
  assert.equal(await page.executeJavaScript('Array.from(document.querySelectorAll("[data-pe-insert]")).filter(x=>x.style.backgroundColor==="rgb(18, 150, 72)").length'),2,'拖放应采用原型主色');
  await host.webContents.executeJavaScript('Array.from(document.querySelectorAll(".component")).find(x=>x.textContent.includes("自定义蓝色")).click()');
  await waitFor('等待自定义放置',()=>host.webContents.executeJavaScript('document.querySelector("#status").textContent.includes("自定义蓝色")'));
  await place();
  await waitFor('自定义插入',()=>page.executeJavaScript('document.querySelectorAll("[data-pe-insert]").length===3'));
  assert.equal(await page.executeJavaScript('Array.from(document.querySelectorAll("[data-pe-insert]")).find(x=>x.textContent==="自定义蓝色").style.color'),'rgb(47, 111, 237)','自定义组件的颜色不变');
  console.log('真实 Electron 主色、点击拖入和自定义组件检查通过'); app.exit(0);
}).catch(function(error){console.error('主色 Electron 验证失败：',error.stack||error);app.exit(1);});
