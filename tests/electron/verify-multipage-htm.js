/* 用真实 Electron 验证同目录切换和相对页面交互。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp'); fs.mkdirSync(tempRoot, { recursive: true });
const dir = fs.mkdtempSync(path.join(tempRoot, 'pages-electron-'));
const names = ['首页.html', '二 #页.html', 'third.htm'];
names.forEach((name, i) => fs.writeFileSync(path.join(dir, name), '<!doctype html><html><body><button id="target">页面 ' + i + '</button></body></html>'));
const first = path.join(dir, names[0]);
app.setPath('userData', dir);
const getPath = app.getPath.bind(app); app.getPath = name => ['userData', 'documents', 'temp'].includes(name) ? dir : getPath(name);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [first] });
let closeChoice = 2, confirmationCount = 0;
dialog.showMessageBox = async () => { confirmationCount++; return { response: closeChoice }; };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate) {
  for (let i = 0; i < 100; i++) { try { if (await predicate()) return; } catch (e) {} await delay(100); }
  throw new Error('等待超时：' + label);
}
function guest() { return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); }
require(path.join(root, 'main.js'));
app.whenReady().then(async () => {
  let win;
  await waitFor('编辑器', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  await waitFor('打开按钮', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('页面列表', () => win.webContents.executeJavaScript('document.querySelectorAll("#pages-list button").length >= 2'));
  const listed = await win.webContents.executeJavaScript('Array.from(document.querySelectorAll("#pages-list button"), b => b.textContent)');
  assert.ok(listed.includes(names[2]), '页面列表应包含 third.htm；实际：' + JSON.stringify(listed));
  await win.webContents.executeJavaScript('document.querySelector("#sidebar-tab-pages").click()');
  assert.equal(await win.webContents.executeJavaScript('document.querySelector("#pages-panel").hidden'), false);
  async function switchTo(name, text) {
    await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('#pages-list button')).find(b => b.textContent === ${JSON.stringify(name)}).click()`);
    await waitFor('切换到 ' + name, async () => guest() && await guest().executeJavaScript('document.querySelector("#target") && document.querySelector("#target").textContent') === text);
  }
  await switchTo(names[1], '页面 1'); await switchTo(names[2], '页面 2'); await switchTo(names[0], '页面 0');
  await waitFor('预览可编辑', async () => guest() && await guest().executeJavaScript('!!document.querySelector("#pe-overlay")'));
  await guest().executeJavaScript('document.querySelector("#target").click()');
  await waitFor('选中按钮', () => win.webContents.executeJavaScript('!!document.querySelector(\'#sel-tag button[data-selector="#target"]\')'));
  await win.webContents.executeJavaScript(`document.querySelector('#inspector-tab-interaction').click(); var list = document.querySelector('#interaction-pages'); list.value = ${JSON.stringify(encodeURIComponent(names[1]))}; list.dispatchEvent(new Event('change', {bubbles:true})); document.querySelector('#interaction-apply').click();`);
  assert.equal(await win.webContents.executeJavaScript('document.querySelector("#interaction-value").value'), encodeURIComponent(names[1]));
  await waitFor('交互补丁', () => win.webContents.executeJavaScript('/1 处修改/.test(document.querySelector("#patch-count").textContent)'));
  await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('#pages-list button')).find(b => b.textContent === ${JSON.stringify(names[2])}).click()`);
  await waitFor('未保存确认', () => confirmationCount > 0);
  assert.equal(await guest().executeJavaScript('document.querySelector("#target").textContent'), '页面 0', '取消切换保留当前页面');
  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存完成', () => fs.readFileSync(first, 'utf8').includes('__PROTO_EDITOR_PATCHES__'));
  const browser = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true } });
  await browser.loadFile(first);
  await browser.webContents.executeJavaScript('document.querySelector("#target").click()');
  await waitFor('浏览器预览跳转', () => decodeURIComponent(browser.webContents.getURL()).includes(names[1]));
  browser.destroy(); console.log('三页面切换与浏览器相对跳转验证通过'); app.exit(0);
}).catch(error => { console.error('多页面 Electron 验证失败：', error.stack || error); app.exit(1); });
