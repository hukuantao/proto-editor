/* 真实 Electron 验证：面板拖动调宽（含鼠标经过画布 webview）、属性面板收起与宽度记忆。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tempRoot, 'panel-resize-'));
const prototype = path.join(workDir, 'prototype.html');
fs.copyFileSync(path.join(root, 'tests/fixtures/panel-redesign.html'), prototype);
app.setPath('userData', workDir);
const originalGetPath = app.getPath.bind(app);
app.getPath = function (name) { return ['userData', 'documents', 'temp'].includes(name) ? workDir : originalGetPath(name); };
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate) {
  for (let i = 0; i < 100; i++) {
    try { if (await predicate()) return; } catch (e) { /* 加载中的窗口下一次重试。 */ }
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  let win;
  await waitFor('编辑器窗口', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  win.setContentSize(1200, 820);
  const js = code => win.webContents.executeJavaScript(code);
  await waitFor('编辑器加载', () => js('!!document.querySelector(".panel-resizer-library")'));
  await delay(300);
  await js('document.querySelector("#btn-open").click()');
  await waitFor('原型加载', () => webContents.getAllWebContents().some(item => item.getType() === 'webview' && item.getURL().includes('peSession=')));
  await delay(500);

  const width = sel => js(`Math.round(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect().width)`);
  const handlePoint = sel => js(`(function(){var r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:Math.round(r.left),y:Math.round(r.top+r.height/2)};})()`);
  win.show(); win.focus();
  win.webContents.debugger.attach('1.3');
  const mouse = (type, x, y, extra) => win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left' }, extra));

  // 组件库：一步跳到画布深处（超过最大宽度，鼠标落在 webview 上方），再拖回，应持续跟随。
  const libraryStart = await width('#library');
  const left = await handlePoint('.panel-resizer-library');
  await mouse('mouseMoved', left.x, left.y, { button: 'none' });
  await mouse('mousePressed', left.x, left.y, { clickCount: 1 });
  await mouse('mouseMoved', left.x + 400, left.y, { buttons: 1 });
  assert.ok(await js('document.body.classList.contains("panel-resizing")'), '拖动中 body 带 panel-resizing');
  assert.strictEqual(await width('#library'), 480, '组件库最多 480px');
  await mouse('mouseMoved', left.x + 150, left.y, { buttons: 1 });
  await mouse('mouseReleased', left.x + 150, left.y, { clickCount: 1 });
  const libraryAfter = await width('#library');
  assert.ok(Math.abs(libraryAfter - (libraryStart + 150)) <= 2, '鼠标经过画布后仍跟随拖动（' + libraryStart + ' → ' + libraryAfter + '）');
  assert.ok(!(await js('document.body.classList.contains("panel-resizing")')), '松开后移除拖动标记');
  assert.strictEqual(await js('JSON.parse(localStorage.getItem("pe.panelWidths")).library'), libraryAfter, '组件库宽度已保存');

  // 属性面板：向左拖 100px 变宽。
  const inspectorStart = await width('#inspector');
  const right = await handlePoint('.panel-resizer-inspector');
  await mouse('mouseMoved', right.x, right.y, { button: 'none' });
  await mouse('mousePressed', right.x, right.y, { clickCount: 1 });
  await mouse('mouseMoved', right.x - 100, right.y, { buttons: 1 });
  await mouse('mouseReleased', right.x - 100, right.y, { clickCount: 1 });
  const inspectorAfter = await width('#inspector');
  assert.ok(Math.abs(inspectorAfter - (inspectorStart + 100)) <= 2, '属性面板向左拖变宽（' + inspectorStart + ' → ' + inspectorAfter + '）');
  win.webContents.debugger.detach();

  const dims = await js('({w:innerWidth,s:document.documentElement.scrollWidth})');
  assert.ok(dims.s <= dims.w, '调宽后窗口不出现横向溢出');

  // 收起 / 展开属性面板。
  await js('document.querySelector("#btn-toggle-inspector").click()');
  assert.strictEqual(await width('#inspector'), 43, '属性面板收起为 43px 窄条');
  assert.ok(await js('document.querySelector(".panel-resizer-inspector").hidden'), '收起后隐藏右侧拖动条');
  await js('document.querySelector("#btn-toggle-inspector").click()');
  assert.strictEqual(await width('#inspector'), inspectorAfter, '展开后恢复调整过的宽度');

  // 重新加载宿主页面，宽度应保留。
  await win.webContents.reload();
  await waitFor('重新加载', () => js('!!document.querySelector(".panel-resizer-library")'));
  await delay(300);
  assert.strictEqual(await width('#library'), libraryAfter, '组件库宽度跨会话保留');
  assert.strictEqual(await width('#inspector'), inspectorAfter, '属性面板宽度跨会话保留');
  console.log('面板调宽 Electron 检查通过');
  app.exit(0);
}).catch(function (error) {
  console.error('面板调宽 Electron 验证失败：', error && error.stack || error);
  app.exit(1);
});
