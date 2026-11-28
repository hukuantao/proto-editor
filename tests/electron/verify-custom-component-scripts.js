/* 验证自定义组件的脚本在放置和运行时重放期间均保持惰性。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..'), temp = path.join(root, '.tmp');
fs.mkdirSync(temp, { recursive: true });
const dir = fs.mkdtempSync(path.join(temp, 'custom-script-electron-'));
const file = path.join(dir, 'prototype.html');
fs.writeFileSync(file, '<!doctype html><html><body><div id="target" style="width:240px;height:100px;background:#ddd"></div><table><tbody id="rows"><tr><td id="cell" style="width:200px;height:80px">原行</td></tr></tbody></table><svg id="drawing" width="100" height="100"><circle id="source-dot" cx="30" cy="30" r="12" fill="red"></circle></svg><script>window.__businessScript = (window.__businessScript || 0) + 1;</script></body></html>');
app.setPath('userData', dir);
const getPath = app.getPath.bind(app); app.getPath = name => ['userData', 'documents', 'temp'].includes(name) ? dir : getPath(name);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate) {
  for (let i = 0; i < 100; i++) { try { if (await predicate()) return; } catch (e) {} await delay(100); }
  throw new Error('等待超时：' + label);
}
function guest() { return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); }
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  let host;
  await waitFor('编辑器', () => { host = BrowserWindow.getAllWindows()[0]; return !!host; });
  await waitFor('打开入口', () => host.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await host.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('画布就绪', () => guest() && guest().executeJavaScript('!!document.querySelector("#pe-overlay")'));
  const view = guest();
  async function place(selector, content, namespace) {
    await host.webContents.executeJavaScript(`document.querySelector('webview').send('pe-command', {cmd:'place', name:'测试组件', custom:true, html:${JSON.stringify(content)}, namespace:${JSON.stringify(namespace || '')}, placementMode:'flow'})`);
    await delay(100);
    await view.executeJavaScript(`(function(){var n=document.querySelector(${JSON.stringify(selector)}),r=n.getBoundingClientRect(); n.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:${JSON.stringify(selector)} === '#target' ? r.bottom-3 : r.top+r.height/2,button:0}));})()`);
  }
  const card = '<section id="custom-card"><svg width="20" height="20"><circle id="circle" cx="10" cy="10" r="8"></circle><script>window.__svgScript = (window.__svgScript || 0) + 1;</script></svg><script>window.__customScript = (window.__customScript || 0) + 1;</script></section>';
  const row = '<tr id="custom-row"><td>自定义行<script>window.__rowScript = (window.__rowScript || 0) + 1;</script></td></tr>';
  await place('#target', card);
  await waitFor('普通组件插入', () => view.executeJavaScript('!!document.querySelector("#target #custom-card")'));
  await place('#cell', row);
  await waitFor('表格行插入', () => view.executeJavaScript('!!document.querySelector("#rows > #custom-row")'));
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const svgChild = '<circle id="inserted-dot" cx="60" cy="60" r="10"></circle>';
  await place('#target', svgChild, svgNamespace);
  await delay(100);
  assert.equal(await view.executeJavaScript('!!document.querySelector("#target #inserted-dot")'), false, 'SVG 子节点不能放到 HTML 容器');
  await place('#source-dot', svgChild, svgNamespace);
  await waitFor('SVG 子节点插入', () => view.executeJavaScript('!!document.querySelector("#drawing > #inserted-dot")'));
  assert.equal(await view.executeJavaScript('document.querySelector("#inserted-dot").namespaceURI'), svgNamespace);
  await place('#target', '<svg id="standalone-svg" width="20" height="20"><circle cx="10" cy="10" r="4"></circle></svg>', svgNamespace);
  await waitFor('完整 SVG 插入', () => view.executeJavaScript('!!document.querySelector("#target #standalone-svg")'));
  assert.equal(await view.executeJavaScript('document.querySelector("#standalone-svg").namespaceURI'), svgNamespace);

  const live = await view.executeJavaScript('({ custom: window.__customScript || 0, row: window.__rowScript || 0, svgScript: window.__svgScript || 0, business: window.__businessScript, svg: document.querySelector("#circle").namespaceURI, scripts: document.querySelectorAll("#custom-card script, #custom-row script").length })');
  assert.deepStrictEqual(live, { custom: 0, row: 0, svgScript: 0, business: 1, svg: 'http://www.w3.org/2000/svg', scripts: 3 });
  await host.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存完成', () => fs.readFileSync(file, 'utf8').includes('PROTO_EDITOR_PATCH_START'));
  const browser = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true } });
  await browser.loadFile(file);
  await waitFor('重放完成', () => browser.webContents.executeJavaScript('!!document.querySelector("#target #custom-card") && !!document.querySelector("#rows > #custom-row")'));
  await waitFor('SVG 重放', () => browser.webContents.executeJavaScript('!!document.querySelector("#drawing > #inserted-dot") && !!document.querySelector("#target #standalone-svg")'));
  assert.equal(await browser.webContents.executeJavaScript('document.querySelector("#drawing > #inserted-dot").namespaceURI'), svgNamespace);
  assert.equal(await browser.webContents.executeJavaScript('document.querySelector("#target #standalone-svg").namespaceURI'), svgNamespace);
  const replay = await browser.webContents.executeJavaScript('({ custom: window.__customScript || 0, row: window.__rowScript || 0, svgScript: window.__svgScript || 0, business: window.__businessScript, svg: document.querySelector("#circle").namespaceURI, scripts: document.querySelectorAll("#custom-card script, #custom-row script").length })');
  assert.deepStrictEqual(replay, { custom: 0, row: 0, svgScript: 0, business: 1, svg: 'http://www.w3.org/2000/svg', scripts: 3 });
  browser.destroy();
  console.log('自定义组件脚本惰性、表格与 SVG 放置及重放检查通过'); app.exit(0);
}).catch(error => { console.error(error.stack || error); app.exit(1); });
