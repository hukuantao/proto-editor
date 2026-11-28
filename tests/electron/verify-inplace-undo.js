/* 真实 Electron 验证原型交互状态、撤销重做、微调合并和保存结果。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tempRoot, 'undo-electron-'));
const prototype = path.join(workDir, 'prototype.html');
fs.copyFileSync(path.join(root, 'tests/fixtures/undo-interactive.html'), prototype);
app.setPath('userData', workDir);
const originalGetPath = app.getPath.bind(app);
app.getPath = function (name) {
  return ['userData', 'documents', 'temp'].includes(name) ? workDir : originalGetPath(name);
};
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, test) {
  for (let attempt = 0; attempt < 70; attempt++) {
    try { if (await test()) return; } catch (e) { /* 重载过程中稍后再读取。 */ }
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  const win = await waitForWindow();
  await waitFor('编辑器加载', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  let guest;
  await waitFor('原型 webview', () => {
    guest = webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession='));
    return !!guest;
  });
  await waitFor('访客注入', () => guest.executeJavaScript('!!document.querySelector("#pe-overlay")'));

  // 在交互模式通过原型脚本打开弹窗，随后切到编辑模式修改弹窗文字。
  await win.webContents.executeJavaScript('document.querySelector("#btn-mode-interact").click()');
  await delay(150);
  await guest.executeJavaScript('document.querySelector("#open").click()');
  assert.equal(await guest.executeJavaScript('document.querySelector("#modal").style.display'), 'block');
  await win.webContents.executeJavaScript('document.querySelector("#btn-mode-edit").click()');
  await delay(100);
  await guest.executeJavaScript('document.querySelector("#item").click()');
  await waitFor('选中弹窗文字', () => win.webContents.executeJavaScript('document.querySelector("#prop-text").value === "原始文字"'));
  const url = guest.getURL();
  let navigations = 0;
  guest.on('did-start-navigation', (event, target, inPlace, mainFrame) => { if (mainFrame && !inPlace) navigations++; });
  await win.webContents.executeJavaScript(`(function(){var input=document.querySelector('#prop-text');input.value='编辑文字';input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await waitFor('文字编辑生效', () => guest.executeJavaScript('document.querySelector("#item").textContent === "编辑文字"'));
  await delay(150);
  await win.webContents.executeJavaScript('document.querySelector("#btn-undo").click()');
  await waitFor('就地撤销文字', () => guest.executeJavaScript('document.querySelector("#item").textContent === "原始文字"'));
  await delay(150);
  assert.equal(guest.getURL(), url, '撤销时页面地址不得变化');
  assert.equal(navigations, 0, '撤销不得导航');
  assert.equal(await guest.executeJavaScript('document.querySelector("#modal").style.display'), 'block', '撤销后原型弹窗保持打开');
  await win.webContents.executeJavaScript('document.querySelector("#btn-redo").click()');
  await waitFor('就地重做文字', () => guest.executeJavaScript('document.querySelector("#item").textContent === "编辑文字"'));
  assert.equal(navigations, 0, '重做不得导航');
  assert.equal(await guest.executeJavaScript('document.querySelector("#modal").style.display'), 'block', '重做后原型弹窗保持打开');

  // 十次连续方向键应生成一个撤销步骤，撤销后恢复原始位置。
  await guest.executeJavaScript('document.querySelector("#item").click()');
  const before = await guest.executeJavaScript('document.querySelector("#item").getBoundingClientRect().left');
  await guest.executeJavaScript(`(function(){for(var i=0;i<10;i++)document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));})()`);
  await waitFor('连续微调', () => guest.executeJavaScript(`Math.abs(document.querySelector('#item').getBoundingClientRect().left - ${before} - 10) < 0.1`));
  await delay(150);
  await win.webContents.executeJavaScript('document.querySelector("#btn-undo").click()');
  await waitFor('一次撤销十次微调', () => guest.executeJavaScript(`Math.abs(document.querySelector('#item').getBoundingClientRect().left - ${before}) < 0.1`));
  assert.equal(navigations, 0, '微调撤销不得导航');
  await win.webContents.executeJavaScript('document.querySelector("#btn-redo").click()');
  await waitFor('一次重做十次微调', () => guest.executeJavaScript(`Math.abs(document.querySelector('#item').getBoundingClientRect().left - ${before} - 10) < 0.1`));
  // 超过合并间隔的微调必须成为单独一步。
  await delay(650);
  await guest.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))`);
  await waitFor('间隔后的微调', () => guest.executeJavaScript(`Math.abs(document.querySelector('#item').getBoundingClientRect().left - ${before} - 11) < 0.1`));
  await win.webContents.executeJavaScript('document.querySelector("#btn-undo").click()');
  await waitFor('单独撤销间隔后的微调', () => guest.executeJavaScript(`Math.abs(document.querySelector('#item').getBoundingClientRect().left - ${before} - 10) < 0.1`));
  await win.webContents.executeJavaScript('document.querySelector("#btn-redo").click()');
  await waitFor('单独重做间隔后的微调', () => guest.executeJavaScript(`Math.abs(document.querySelector('#item').getBoundingClientRect().left - ${before} - 11) < 0.1`));
  // 两次不同编辑组的连续宽度修改应在保存时压缩，画布的当前补丁栈仍维持原样。
  await win.webContents.executeJavaScript(`(function(){
    var width=document.querySelector('#prop-width'); width.value='150'; width.dispatchEvent(new Event('input',{bubbles:true})); width.dispatchEvent(new Event('change',{bubbles:true}));
    width.value='160'; width.dispatchEvent(new Event('input',{bubbles:true})); width.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await waitFor('连续样式修改', () => guest.executeJavaScript(`document.querySelector('#item').style.width === '160px'`));
  await delay(200);
  const beforeSaveCount = await win.webContents.executeJavaScript(`Number(document.querySelector('#patch-count').textContent.match(/(\\d+)\\s*处修改/)[1])`);
  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存完成', () => fs.readFileSync(prototype, 'utf8').includes('PROTO_EDITOR_PATCH_START'));
  const saved = fs.readFileSync(prototype, 'utf8').match(/window\.__PROTO_EDITOR_PATCHES__=([\s\S]*?);<\/script>/);
  assert.ok(saved, '保存文件应包含补丁数据');
  const savedPatches = JSON.parse(saved[1]);
  assert.ok(savedPatches.length < beforeSaveCount, '连续样式补丁在保存时应减少');
  assert.ok(!JSON.stringify(savedPatches).includes('undoData'), '会话逆操作数据不得写入 HTML');
  const preview = new BrowserWindow({ show: false });
  await preview.loadFile(prototype);
  await waitFor('保存后重放', () => preview.webContents.executeJavaScript('document.querySelector("#item").textContent === "编辑文字"'));
  const replayTranslate = await preview.webContents.executeJavaScript('document.querySelector("#item").style.translate');
  const canvasTranslate = await guest.executeJavaScript('document.querySelector("#item").style.translate');
  assert.equal(replayTranslate, canvasTranslate, '保存后重放的微调结果与画布一致');
  assert.equal(await preview.webContents.executeJavaScript(`document.querySelector('#item').style.width`), '160px', '压缩保存后尺寸重放与画布一致');

  // 原型替换目标节点后，逆数据失效应回退重载并恢复滚动和选择。
  // 先恢复可撤销的选中步骤，保证重载前的目标就是微调步骤。
  await win.webContents.executeJavaScript('document.querySelector("#btn-undo").click()');
  await delay(200);
  await win.webContents.executeJavaScript('document.querySelector("#btn-undo").click()');
  await delay(200);
  await guest.executeJavaScript(`(function(){
    document.querySelector('#other').click();
    document.querySelector('#item').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,shiftKey:true}));
    window.scrollTo(0, 320);
    document.querySelector('#panel').scrollTop = 260;
    var item = document.querySelector('#item');
    item.replaceWith(item.cloneNode(true));
  })()`);
  await waitFor('替换前多选已同步宿主', () => win.webContents.executeJavaScript('document.querySelector("#sel-tag").textContent.includes("已选 2")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-undo").click()');
  await waitFor('失效逆数据触发重载', () => navigations > 0);
  await waitFor('重载后滚动恢复', () => guest.executeJavaScript('scrollY === 320 && document.querySelector("#panel").scrollTop === 260'));
  await waitFor('重载后选择恢复', () => win.webContents.executeJavaScript('!!document.querySelector(\'#sel-tag button[data-selector="#item"]\')'));
  assert.equal(await guest.executeJavaScript('document.querySelectorAll(".pe-multi-selected").length'), 2, '重载后应恢复两个选中元件');
  assert.match(await win.webContents.executeJavaScript('document.querySelector("#status").textContent'), /回退|重载|重新加载/);
  console.log('真实 Electron 就地撤销、交互状态、微调合并和保存重放验证通过');
  app.exit(0);
}).catch(function (error) {
  console.error('就地撤销 Electron 验证失败：', error && error.stack || error);
  app.exit(1);
});
async function waitForWindow() {
  let win;
  await waitFor('编辑器窗口', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  return win;
}
