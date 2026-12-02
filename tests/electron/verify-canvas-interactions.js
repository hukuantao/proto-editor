/* 真实 Electron 验证层级选择、原位编辑、等比缩放和临时平移。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tmp = path.join(root, '.tmp');
fs.mkdirSync(tmp, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tmp, 'canvas-interactions-'));
const prototype = path.join(workDir, 'prototype.html');
fs.copyFileSync(path.join(root, 'tests/fixtures/canvas-interactions.html'), prototype);
app.setPath('userData', workDir);
const originalGetPath = app.getPath.bind(app);
app.getPath = function (name) {
  return ['userData', 'documents', 'temp'].includes(name) ? workDir : originalGetPath(name);
};
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, test) {
  for (let attempt = 0; attempt < 70; attempt++) {
    try { if (await test()) return; } catch (e) { /* 预览加载期间稍后重试。 */ }
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  let win;
  await waitFor('编辑器窗口', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  await waitFor('编辑器加载', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  let guest;
  await waitFor('原型 webview', () => {
    guest = webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession='));
    return !!guest;
  });
  await waitFor('访客注入', () => guest.executeJavaScript('!!document.querySelector("#pe-overlay")'));
  // 等待会话授权完成，避免 webview 尚被宿主禁用鼠标时就发出首击。
  await waitFor('预览允许交互', () => win.webContents.executeJavaScript(`(function(){var v=document.querySelector('#preview');return v && getComputedStyle(v).pointerEvents !== 'none';})()`));
  win.show(); win.focus();
  await waitFor('编辑器窗口获得焦点', () => win.isFocused());
  // 等待 webview 完成首帧合成，避免窗口刚显示时真实坐标点击被丢弃。
  await win.webContents.capturePage();
  await delay(150);
  win.webContents.debugger.attach('1.3');
  const devtools = win.webContents.debugger;
  async function input(type, x, y, extra) {
    await devtools.sendCommand('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'none' }, extra || {}));
  }
  async function key(type, value, code, windowsVirtualKeyCode, modifiers) {
    await devtools.sendCommand('Input.dispatchKeyEvent', { type, key: value, code, windowsVirtualKeyCode, modifiers: modifiers || 0 });
  }
  async function targetPoint(selector) {
    const view = await win.webContents.executeJavaScript(`(function(){var r=document.querySelector('webview').getBoundingClientRect();return {left:r.left,top:r.top};})()`);
    const element = await guest.executeJavaScript(`(function(){var r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
    return { x: view.left + element.x, y: view.top + element.y };
  }
  async function click(point, button, count) {
    const selected = button || 'left', clicks = count || 1;
    await input('mouseMoved', point.x, point.y);
    await input('mousePressed', point.x, point.y, { button: selected, clickCount: clicks });
    await input('mouseReleased', point.x, point.y, { button: selected, clickCount: clicks });
  }
  async function selected(selector) {
    return guest.executeJavaScript(`(function(){var a=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();var b=document.querySelector('#pe-overlay').getBoundingClientRect();return Math.abs(a.left-b.left)<1 && Math.abs(a.top-b.top)<1 && Math.abs(a.width-b.width)<1 && Math.abs(a.height-b.height)<1;})()`);
  }

  // 真实鼠标先选标题，Escape 逐层选中嵌套卡片，Enter 再向下选择。
  await click(await targetPoint('#title'));
  await waitFor('标题选中', () => selected('#title'));
  await key('rawKeyDown', 'Escape', 'Escape', 27); await key('keyUp', 'Escape', 'Escape', 27);
  await waitFor('Escape 选中中层', () => selected('#middle'));
  await key('rawKeyDown', 'Escape', 'Escape', 27); await key('keyUp', 'Escape', 'Escape', 27);
  await waitFor('Escape 选中外层', () => selected('#outer'));
  await key('rawKeyDown', 'Enter', 'Enter', 13); await key('keyUp', 'Enter', 'Enter', 13);
  await waitFor('Enter 选中第一个子元件', () => selected('#middle'));
  await waitFor('祖先链可点击', () => win.webContents.executeJavaScript(`!!document.querySelector('#sel-tag button[data-selector="#outer"]')`));
  await win.webContents.executeJavaScript(`document.querySelector('#sel-tag button[data-selector="#outer"]').click()`);
  await waitFor('面包屑选中外层', () => selected('#outer'));

  // 原位编辑只提交纯文本，Shift+Enter 换行并保存重放。
  const titlePoint = await targetPoint('#title');
  await click(titlePoint, 'left', 1); await click(titlePoint, 'left', 2);
  await waitFor('标题进入原位编辑', () => guest.executeJavaScript(`document.querySelector('#title').isContentEditable`));
  await guest.executeJavaScript(`(function(){var selection=window.getSelection(),range=document.createRange();range.selectNodeContents(document.querySelector('#title'));selection.removeAllRanges();selection.addRange(range);})()`);
  await devtools.sendCommand('Input.insertText', { text: '新标题' });
  await key('rawKeyDown', 'Enter', 'Enter', 13, 8); await key('keyUp', 'Enter', 'Enter', 13, 8);
  await devtools.sendCommand('Input.insertText', { text: '第二行' });
  await key('rawKeyDown', 'Enter', 'Enter', 13); await key('keyUp', 'Enter', 'Enter', 13);
  await delay(250);
  const editResult = await guest.executeJavaScript(`(function(){var e=document.querySelector('#title');return {editable:e.isContentEditable,text:e.textContent,html:e.innerHTML};})()`);
  assert.deepEqual(editResult, { editable: false, text: '新标题\n第二行', html: '新标题\n第二行' }, '原位文本提交应保留换行且不生成 HTML：' + JSON.stringify(editResult));
  await waitFor('原位编辑提交', () => guest.executeJavaScript(`!document.querySelector('#title').isContentEditable && document.querySelector('#title').textContent === '新标题\\n第二行'`));
  assert.equal(await guest.executeJavaScript(`document.querySelector('#title').children.length`), 0, '原位编辑不能写入 HTML 元素');

  // 原型元件悬停标签和 Alt 测距直接显示在访客画面中。
  const hoverPoint = await targetPoint('#resize');
  await input('mouseMoved', hoverPoint.x, hoverPoint.y);
  await waitFor('悬停尺寸标签', () => guest.executeJavaScript(`(function(){var e=document.querySelector('#pe-hover-label');return e&&e.style.display==='block'&&/div.*120.*80/.test(e.textContent);})()`));
  await key('rawKeyDown', 'Alt', 'AltLeft', 18, 1);
  await input('mouseMoved', hoverPoint.x + 1, hoverPoint.y + 1, { modifiers: 1 });
  await waitFor('Alt 测距', () => guest.executeJavaScript(`!!document.querySelector('#pe-hover-distance span')`));
  await key('keyUp', 'Alt', 'AltLeft', 18);

  // 用真实鼠标拖动东南手柄，Shift 应使宽高比保持 3:2。
  await click(await targetPoint('#resize'));
  await waitFor('缩放目标选中', () => selected('#resize'));
  const handle = await targetPoint('#pe-overlay .pe-se');
  await input('mouseMoved', handle.x, handle.y);
  await input('mousePressed', handle.x, handle.y, { button: 'left', clickCount: 1, modifiers: 8 });
  await input('mouseMoved', handle.x + 60, handle.y + 40, { button: 'left', buttons: 1, modifiers: 8 });
  await waitFor('缩放尺寸标签', () => guest.executeJavaScript(`(function(){var e=document.querySelector('#pe-size-label');return e&&e.style.display==='block'&&/×/.test(e.textContent);})()`));
  await input('mouseReleased', handle.x + 60, handle.y + 40, { button: 'left', clickCount: 1, modifiers: 8 });
  const size = await guest.executeJavaScript(`(function(){var r=document.querySelector('#resize').getBoundingClientRect();return {w:r.width,h:r.height};})()`);
  assert.ok(size.w > 150 && Math.abs(size.w / size.h - 1.5) < 0.03, 'Shift 缩放保持宽高比：' + JSON.stringify(size));
  const centerBefore = await guest.executeJavaScript(`(function(){var r=document.querySelector('#resize').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};})()`);
  const centerHandle = await targetPoint('#pe-overlay .pe-se');
  await input('mouseMoved', centerHandle.x, centerHandle.y);
  await input('mousePressed', centerHandle.x, centerHandle.y, { button: 'left', clickCount: 1, modifiers: 1 });
  await input('mouseMoved', centerHandle.x + 15, centerHandle.y + 10, { button: 'left', buttons: 1, modifiers: 1 });
  await input('mouseReleased', centerHandle.x + 15, centerHandle.y + 10, { button: 'left', clickCount: 1, modifiers: 1 });
  const centerAfter = await guest.executeJavaScript(`(function(){var r=document.querySelector('#resize').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};})()`);
  assert.ok(centerAfter.w > centerBefore.w && centerAfter.h > centerBefore.h, 'Alt 手柄扩大元件');
  assert.ok(Math.abs(centerAfter.x - centerBefore.x) < 1 && Math.abs(centerAfter.y - centerBefore.y) < 1, 'Alt 缩放保持中心：' + JSON.stringify(centerAfter));

  // 东边缘接近另一个元件时应自动吸附。
  const beforeSnap = await guest.executeJavaScript(`(function(){var a=document.querySelector('#resize').getBoundingClientRect(),b=document.querySelector('#snap-target').getBoundingClientRect();return {distance:b.left-a.right};})()`);
  const east = await targetPoint('#pe-overlay .pe-e');
  await input('mouseMoved', east.x, east.y);
  await input('mousePressed', east.x, east.y, { button: 'left', clickCount: 1 });
  await input('mouseMoved', east.x + beforeSnap.distance - 2, east.y, { button: 'left', buttons: 1 });
  await input('mouseReleased', east.x + beforeSnap.distance - 2, east.y, { button: 'left', clickCount: 1 });
  const snapped = await guest.executeJavaScript(`(function(){var a=document.querySelector('#resize').getBoundingClientRect(),b=document.querySelector('#snap-target').getBoundingClientRect();return b.left-a.right;})()`);
  assert.ok(Math.abs(snapped) < 1, '缩放边缘应吸附邻近元件：' + snapped);

  // 焦点在 guest 时，空格拖动应平移宿主 stage，松开后继续选择元件。
  const panFrom = await targetPoint('#resize');
  const stageBefore = await win.webContents.executeJavaScript(`(function(){var s=document.querySelector('.stage');return {x:parseFloat(s.style.left)||0,y:parseFloat(s.style.top)||0};})()`);
  await key('rawKeyDown', ' ', 'Space', 32);
  await input('mousePressed', panFrom.x, panFrom.y, { button: 'left', clickCount: 1 });
  await input('mouseMoved', panFrom.x + 45, panFrom.y + 25, { button: 'left', buttons: 1 });
  await input('mouseReleased', panFrom.x + 45, panFrom.y + 25, { button: 'left', clickCount: 1 });
  await key('keyUp', ' ', 'Space', 32);
  await waitFor('空格拖动画布', async () => {
    const position = await win.webContents.executeJavaScript(`(function(){var s=document.querySelector('.stage');return {x:parseFloat(s.style.left)||0,y:parseFloat(s.style.top)||0};})()`);
    return Math.abs(position.x - stageBefore.x - 45) < 3 && Math.abs(position.y - stageBefore.y - 25) < 3;
  });
  // 等待已移动的 webview 完成一帧合成，再按用户看到的位置发送真实鼠标事件。
  await win.webContents.executeJavaScript('new Promise(function (resolve) { requestAnimationFrame(resolve); })');
  await click(await targetPoint('#title'));
  await waitFor('松开空格后继续编辑', () => selected('#title'));
  // 鼠标中键平移也应在松开后退出临时模式。
  const middleFrom = await targetPoint('#resize');
  const middleBefore = await win.webContents.executeJavaScript(`(function(){var s=document.querySelector('.stage');return {x:parseFloat(s.style.left)||0,y:parseFloat(s.style.top)||0};})()`);
  await input('mouseMoved', middleFrom.x, middleFrom.y);
  await input('mousePressed', middleFrom.x, middleFrom.y, { button: 'middle', clickCount: 1 });
  await input('mouseMoved', middleFrom.x + 28, middleFrom.y + 18, { button: 'middle', buttons: 4 });
  await input('mouseReleased', middleFrom.x + 28, middleFrom.y + 18, { button: 'middle', clickCount: 1 });
  await waitFor('中键拖动画布', async () => {
    const position = await win.webContents.executeJavaScript(`(function(){var s=document.querySelector('.stage');return {x:parseFloat(s.style.left)||0,y:parseFloat(s.style.top)||0};})()`);
    return Math.abs(position.x - middleBefore.x - 28) < 3 && Math.abs(position.y - middleBefore.y - 18) < 3;
  });
  await click(await targetPoint('#title'));
  await waitFor('松开中键后继续编辑', () => selected('#title'));

  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存补丁', () => fs.readFileSync(prototype, 'utf8').includes('PROTO_EDITOR_PATCH_START'));
  const preview = new BrowserWindow({ show: false });
  await preview.loadFile(prototype);
  await waitFor('原位文本重放', () => preview.webContents.executeJavaScript(`document.querySelector('#title').textContent === '新标题\\n第二行'`));
  assert.equal(await preview.webContents.executeJavaScript(`document.querySelector('#title').children.length`), 0, '保存后的原型仅包含纯文本');
  devtools.detach();
  console.log('真实 Electron 层级选择、原位编辑、等比缩放与空格平移验证通过');
  app.exit(0);
}).catch(function (error) {
  console.error('画布交互 Electron 验证失败：', error && error.stack || error);
  app.exit(1);
});
