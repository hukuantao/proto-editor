/* 真实 Electron 验证拖动、坐标面板、保存与原型悬停样式。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');

const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tempRoot, 'movement-electron-'));
const prototype = path.join(workDir, 'prototype.html');
fs.copyFileSync(path.join(root, 'tests/fixtures/movement-hover.html'), prototype);
app.setPath('userData', workDir);

const originalGetPath = app.getPath.bind(app);
app.getPath = function (name) {
  return ['userData', 'documents', 'temp'].includes(name) ? workDir : originalGetPath(name);
};
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, test) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await test();
    if (result) return result;
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}

require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  const win = await waitFor('编辑器窗口', () => BrowserWindow.getAllWindows()[0]);
  await waitFor('编辑器加载', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  const guest = await waitFor('原型 webview', () => webContents.getAllWebContents().find(item =>
    item.getType() === 'webview' && item.getURL().includes('peSession=')));
  await waitFor('访客注入', async () => {
    try { return await guest.executeJavaScript('!!document.querySelector("#pe-overlay")'); }
    catch (e) { return false; }
  });
  await guest.executeJavaScript(`(function () {
    var item = document.getElementById('item');
    function mouse(target, type, x, y) {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
    }
    mouse(item, 'click', 70, 80);
    mouse(item, 'mousedown', 70, 80);
    mouse(document, 'mousemove', 100, 95);
    mouse(document, 'mouseup', 100, 95);
  })()`);
  await waitFor('拖动后坐标面板更新', () => win.webContents.executeJavaScript(`
    Number(document.getElementById('prop-left').value) === 70 && Number(document.getElementById('prop-top').value) === 65
  `));
  const moved = await guest.executeJavaScript(`(function () {
    var item = document.getElementById('item');
    return { translate: item.style.translate, transform: item.style.transform, priority: item.style.getPropertyPriority('translate') };
  })()`);
  assert.ok(moved.translate, '拖动应生成独立 translate');
  assert.strictEqual(moved.transform, '', '拖动不得写入 transform');
  assert.strictEqual(moved.priority, '', 'translate 默认不应使用 important');

  await win.webContents.executeJavaScript(`(function () {
    var x = document.getElementById('prop-left'); x.value = '100'; x.dispatchEvent(new Event('input', { bubbles: true }));
    var y = document.getElementById('prop-top'); y.value = '80'; y.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor('坐标修改作用到画布', () => guest.executeJavaScript(`(function () {
    var item = document.getElementById('item').getBoundingClientRect();
    var parent = document.getElementById('parent').getBoundingClientRect();
    return Math.abs(item.left - parent.left - 100) < 0.1 && Math.abs(item.top - parent.top - 80) < 0.1;
  })()`));
  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存补丁', () => fs.readFileSync(prototype, 'utf8').includes('PROTO_EDITOR_PATCH_START'));

  // 重新打开落盘文件，用 Chromium 的 CSS 调试接口触发真实 :hover。
  const preview = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await preview.loadFile(prototype);
  await delay(100);
  const contents = preview.webContents;
  const normal = await contents.executeJavaScript('getComputedStyle(document.getElementById("item")).transform');
  contents.debugger.attach('1.3');
  await contents.debugger.sendCommand('DOM.enable');
  await contents.debugger.sendCommand('CSS.enable');
  const documentTree = await contents.debugger.sendCommand('DOM.getDocument');
  const node = await contents.debugger.sendCommand('DOM.querySelector', { nodeId: documentTree.root.nodeId, selector: '#item' });
  await contents.debugger.sendCommand('CSS.forcePseudoState', { nodeId: node.nodeId, forcedPseudoClasses: ['hover'] });
  const hovered = await contents.executeJavaScript('getComputedStyle(document.getElementById("item")).transform');
  contents.debugger.detach();
  assert.notStrictEqual(hovered, normal, '保存后悬停应继续改变原型的 transform');
  assert.match(hovered, /matrix\(1, 0, 0, 1, 0, -8\)/, '悬停应生效原型设置的上浮');
  // 将旧版本生成的 transform 补丁写入独立样例，再用真实编辑器继续拖动。
  const legacyPath = path.join(workDir, 'legacy.html');
  const legacyPatch = [{ id: 'old', type: 'style', selector: '#item', css: { transform: 'translate(20px, 15px) matrix(1, 0, 0, 1, 0, 0)' }, important: true }];
  const legacyHtml = fs.readFileSync(path.join(root, 'tests/fixtures/movement-hover.html'), 'utf8');
  const legacyInjection = '<!-- PROTO_EDITOR_PATCH_START -->\n<script id="proto-editor-patch-data">window.__PROTO_EDITOR_PATCHES__=' + JSON.stringify(legacyPatch) + ';</script>\n<script id="proto-editor-runtime">' + fs.readFileSync(path.join(root, 'src/runtime.js'), 'utf8') + '</script>\n<!-- PROTO_EDITOR_PATCH_END -->';
  fs.writeFileSync(legacyPath, legacyHtml.replace('</body>', legacyInjection + '</body>'));
  await waitFor('第一次保存完成', () => win.webContents.executeJavaScript('!document.querySelector("#document-dirty").hidden') .then(dirty => !dirty));
  dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [legacyPath] }; };
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('旧补丁重放', () => guest.executeJavaScript(`(function(){var item=document.querySelector('#item');return item && item.style.transform.indexOf('20px') >= 0;})()`));
  const legacyBefore = await guest.executeJavaScript(`(function(){var r=document.querySelector('#item').getBoundingClientRect();return {x:r.left,y:r.top};})()`);
  await guest.executeJavaScript(`(function(){
    var item=document.querySelector('#item');
    function mouse(target,type,x,y){target.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y}));}
    mouse(item,'click',100,100); mouse(item,'mousedown',100,100); mouse(document,'mousemove',113,109); mouse(document,'mouseup',113,109);
  })()`);
  const legacyAfter = await guest.executeJavaScript(`(function(){var r=document.querySelector('#item').getBoundingClientRect();return {x:r.left,y:r.top};})()`);
  assert.ok(Math.abs(legacyAfter.x - legacyBefore.x - 13) < 0.1 && Math.abs(legacyAfter.y - legacyBefore.y - 9) < 0.1, '旧补丁重放后继续拖动不得跳位');
  await waitFor('接收旧样例的新增补丁', () => win.webContents.executeJavaScript('!document.querySelector("#document-dirty").hidden'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存旧样例的新位移', () => fs.readFileSync(legacyPath, 'utf8').includes('"translate":"13px 9px"'));
  const legacyPreview = new BrowserWindow({ show: false });
  await legacyPreview.loadFile(legacyPath);
  const replayedLegacy = await legacyPreview.webContents.executeJavaScript(`(function(){var r=document.querySelector('#item').getBoundingClientRect();return {x:r.left,y:r.top};})()`);
  assert.ok(Math.abs(replayedLegacy.x - legacyAfter.x) < 0.1 && Math.abs(replayedLegacy.y - legacyAfter.y) < 0.1, '旧补丁与新位移再次保存后应保持位置');
  console.log('真实 Electron 拖动、X/Y、保存及悬停动画验证通过');
  app.exit(0);
}).catch(function (error) {
  console.error('位移 Electron 验证失败：', error && error.stack || error);
  app.exit(1);
});
