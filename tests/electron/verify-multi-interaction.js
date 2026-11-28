/* 验证交互模式与保存后的浏览器均顺序执行动作并兼容旧补丁。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const temp = path.join(root, '.tmp');
fs.mkdirSync(temp, { recursive: true });
const workDir = fs.mkdtempSync(path.join(temp, 'multi-interaction-'));
const prototype = path.join(workDir, 'prototype.html');
const oldRuntime = fs.readFileSync(path.join(root, 'tests/fixtures/legacy-interaction-runtime.js'), 'utf8');
const oldPatches = [{ type: 'interaction', selector: '#old', action: { type: 'text', target: '#old-result', value: '旧格式已执行' } }];
const injection = '<!-- PROTO_EDITOR_PATCH_START --><script id="proto-editor-patch-data">window.__PROTO_EDITOR_PATCHES__=' +
  JSON.stringify(oldPatches) + ';</script><script id="proto-editor-runtime">' + oldRuntime + '</script><!-- PROTO_EDITOR_PATCH_END -->';
fs.writeFileSync(prototype, '<!doctype html><html><body><button id="old">旧按钮</button><span id="old-result">旧原文</span>' +
  '<button id="new">新按钮</button><div id="notice" style="display:none">提示</div><button id="cancel">取消测试</button>' +
  '<div id="cancel-target">未执行</div>' + injection + '</body></html>');
app.setPath('userData', workDir);
const getPath = app.getPath.bind(app);
app.getPath = name => ['userData', 'documents', 'temp'].includes(name) ? workDir : getPath(name);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [prototype] });
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, condition) {
  for (let i = 0; i < 120; i++) { try { if (await condition()) return; } catch (e) { /* 预览初始化时稍后重试。 */ } await delay(100); }
  throw new Error('等待超时：' + label);
}
function getGuest() { return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); }
const sequence = { interactions: [{ trigger: 'click', actions: [
  { type: 'show', target: '#notice' }, { type: 'delay', ms: 1500 }, { type: 'hide', target: '#notice' }
] }] };
const delayedText = { interactions: [{ trigger: 'click', actions: [
  { type: 'delay', ms: 1500 }, { type: 'text', target: '#cancel-target', value: '延时执行' }
] }] };
require(path.join(root, 'main.js'));
app.whenReady().then(async () => {
  let win;
  await waitFor('编辑器窗口', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  await waitFor('打开按钮', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('预览完成', () => getGuest() && getGuest().executeJavaScript('!!document.querySelector("#pe-overlay")'));
  let guest = getGuest();
  await win.webContents.executeJavaScript('document.querySelector("#btn-mode-interact").click()');
  await delay(150);
  await guest.executeJavaScript('document.querySelector("#old").click()');
  await waitFor('旧格式点击执行', () => guest.executeJavaScript('document.querySelector("#old-result").textContent === "旧格式已执行"'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-mode-edit").click()');
  await waitFor('旧交互状态复位', () => guest.executeJavaScript('document.querySelector("#old-result").textContent === "旧原文"'));
  await win.webContents.executeJavaScript(`document.querySelector('#preview').send('pe-command', {cmd:'applyInteraction',selector:'#new',action:${JSON.stringify(sequence)}})`);
  await waitFor('新交互补丁', () => guest.executeJavaScript(`document.querySelector('#new').getAttribute('data-pe-interaction') === ${JSON.stringify(JSON.stringify(sequence))}`));
  await win.webContents.executeJavaScript(`document.querySelector('#preview').send('pe-command', {cmd:'applyInteraction',selector:'#cancel',action:${JSON.stringify(delayedText)}})`);
  await waitFor('延时补丁', () => guest.executeJavaScript('!!document.querySelector("#cancel").getAttribute("data-pe-interaction")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-mode-interact").click()');
  await delay(150);
  await guest.executeJavaScript('document.querySelector("#new").click()');
  await waitFor('点击后立即显示', () => guest.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display !== "none"'));
  await delay(1100);
  assert.notEqual(await guest.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display'), 'none', '延时未到时提示仍显示');
  await waitFor('延时隐藏', () => guest.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display === "none"'));
  await guest.executeJavaScript('document.querySelector("#cancel").click()');
  await win.webContents.executeJavaScript('document.querySelector("#btn-mode-edit").click()');
  await delay(1750);
  assert.equal(await guest.executeJavaScript('document.querySelector("#cancel-target").textContent'), '未执行', '切回编辑模式应取消未完成动作');
  assert.equal(await guest.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display'), 'none', '切回编辑模式应恢复原始显隐状态');
  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存新补丁', () => fs.readFileSync(prototype, 'utf8').includes('"interactions"'));
  const saved = fs.readFileSync(prototype, 'utf8');
  assert(saved.includes('"selector":"#old"'), '保存时保留旧格式补丁');
  const browser = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true } });
  await browser.loadFile(prototype);
  await browser.webContents.executeJavaScript('document.querySelector("#old").click()');
  await waitFor('浏览器旧格式执行', () => browser.webContents.executeJavaScript('document.querySelector("#old-result").textContent === "旧格式已执行"'));
  await browser.webContents.executeJavaScript('document.querySelector("#new").click()');
  await waitFor('浏览器立即显示', () => browser.webContents.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display !== "none"'));
  await delay(1100);
  assert.notEqual(await browser.webContents.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display'), 'none', '浏览器延时未到时提示仍显示');
  await waitFor('浏览器延时隐藏', () => browser.webContents.executeJavaScript('getComputedStyle(document.querySelector("#notice")).display === "none"'));
  browser.destroy();
  console.log('多动作延时、旧格式与编辑器及浏览器行为验证通过'); app.exit(0);
}).catch(error => { console.error('多交互 Electron 验证失败：', error.stack || error); app.exit(1); });
