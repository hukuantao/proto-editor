/* 在真实 Electron 中验证修改记录的定位、诊断和删除撤销。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tempRoot, 'history-electron-'));
const prototype = path.join(workDir, 'prototype.html');
const patches = [
  { type: 'text', selector: '#target', value: '修改后的文字', hint: '测试按钮' },
  { type: 'insert', id: 'history-insert', parentSelector: '#container', index: 0, html: '<button>插入按钮</button>', hint: '插入按钮' },
  { type: 'style', selector: '[data-pe-insert="history-insert"]', css: { width: '120px' }, hint: '插入按钮' },
  { type: 'text', selector: '#missing-target', value: '失效文字', hint: '缺失按钮' }
];
const runtime = fs.readFileSync(path.join(root, 'src/runtime.js'), 'utf8');
const injection = '<!-- PROTO_EDITOR_PATCH_START -->\n<script id="proto-editor-patch-data">window.__PROTO_EDITOR_PATCHES__=' +
  JSON.stringify(patches).replace(/</g, '\\u003c') + ';</script>\n<script id="proto-editor-runtime">' + runtime +
  '</script>\n<!-- PROTO_EDITOR_PATCH_END -->';
const fixture = fs.readFileSync(path.join(root, 'tests/fixtures/history.html'), 'utf8');
fs.writeFileSync(prototype, fixture.replace('</body>', injection + '</body>'));
app.setPath('userData', workDir);
const originalGetPath = app.getPath.bind(app);
app.getPath = function (name) {
  return ['userData', 'documents', 'temp'].includes(name) ? workDir : originalGetPath(name);
};
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };
const originalShowMessageBox = dialog.showMessageBox.bind(dialog);
const confirmMessages = [];
let confirmResponse = 0;
dialog.showMessageBox = async function (window, options) {
  if (options && options.title === '删除修改记录') {
    confirmMessages.push(options.message);
    return { response: confirmResponse };
  }
  return originalShowMessageBox(window, options);
};
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, test) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try { if (await test()) return; } catch (e) { /* 重载期间稍后重试。 */ }
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}
function guestContents() {
  return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession='));
}
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  let win;
  await waitFor('编辑器窗口', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  await waitFor('编辑器加载', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('原型加载', () => guestContents() && guestContents().executeJavaScript('!!document.querySelector("#pe-overlay")'));
  await waitFor('修改记录入口', () => win.webContents.executeJavaScript('!!document.querySelector("#sidebar-tab-history")'));
  await waitFor('状态栏修改计数', () => win.webContents.executeJavaScript('/4\\s*处修改/.test(document.querySelector("#patch-count").textContent)'));
  await win.webContents.executeJavaScript('document.querySelector("#patch-count").click()');
  await waitFor('状态栏打开修改记录', () => win.webContents.executeJavaScript('document.querySelector("#sidebar-tab-history").getAttribute("aria-selected") === "true"'));
  await waitFor('修改记录列表', () => win.webContents.executeJavaScript('document.querySelectorAll("#change-history .change-history-row[data-patch-index]").length === 4'));
  await waitFor('失效补丁标记', () => win.webContents.executeJavaScript('!!document.querySelector("#change-history .change-history-row:nth-child(4).has-issue")'));
  const issueText = await win.webContents.executeJavaScript('document.querySelector("#change-history .change-history-row:nth-child(4)").textContent');
  assert.match(issueText, /失效|不存在|缺失|找不到/, '失效条目应说明原因');

  // 点击记录应定位选区并将远处元素滚入视口。
  await win.webContents.executeJavaScript('document.querySelector("#change-history .change-history-row:nth-child(1) .change-history-select").click()');
  await waitFor('滚动到目标', () => guestContents().executeJavaScript('window.scrollY > 0'));
  await waitFor('选中目标', () => win.webContents.executeJavaScript('!!document.querySelector(\'#sel-tag button[data-selector="#target"]\')'));

  // 删除普通文字补丁后，一次撤销应恢复原有补丁和画布文字。
  await win.webContents.executeJavaScript('document.querySelector("#change-history .change-history-row:nth-child(1) .change-history-delete").click()');
  await waitFor('删除文字修改', () => guestContents().executeJavaScript('document.querySelector("#target").textContent === "原始文字"'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-undo").click()');
  await waitFor('撤销删除', () => guestContents().executeJavaScript('document.querySelector("#target").textContent === "修改后的文字"'));
  await waitFor('记录已恢复', () => win.webContents.executeJavaScript('document.querySelectorAll("#change-history .change-history-row[data-patch-index]").length === 4'));
  await waitFor('恢复后的失效诊断', () => win.webContents.executeJavaScript('!!document.querySelector("#change-history .change-history-row:nth-child(4).has-issue")'));

  // 删除插入补丁会使后续样式补丁失效，取消和确认均需核验。
  await win.webContents.executeJavaScript('document.querySelector("#change-history .change-history-row:nth-child(2) .change-history-delete").click()');
  await waitFor('依赖影响确认', () => confirmMessages.length > 0);
  assert.match(confirmMessages[0], /1/, '确认提示应包含受影响条数');
  assert.ok(await guestContents().executeJavaScript('!!document.querySelector(\'[data-pe-insert="history-insert"]\')'), '取消后插入节点仍存在');
  assert.equal(await win.webContents.executeJavaScript('document.querySelectorAll("#change-history .change-history-row[data-patch-index]").length'), 4);
  confirmResponse = 1;
  await win.webContents.executeJavaScript('document.querySelector("#change-history .change-history-row:nth-child(2) .change-history-delete").click()');
  await waitFor('确认删除插入', () => guestContents().executeJavaScript('!document.querySelector(\'[data-pe-insert="history-insert"]\')'));
  await waitFor('依赖补丁标红', () => win.webContents.executeJavaScript('!!document.querySelector("#change-history .change-history-row:nth-child(2).has-issue")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-undo").click()');
  await waitFor('撤销插入删除', () => guestContents().executeJavaScript('!!document.querySelector(\'[data-pe-insert="history-insert"]\') && document.querySelector(\'[data-pe-insert="history-insert"]\').style.width === "120px"'));
  console.log('修改记录定位、删除撤销、依赖确认和失效标记验证通过');
  app.exit(0);
}).catch(function (error) {
  console.error('修改记录 Electron 验证失败：', error && error.stack || error);
  app.exit(1);
});
