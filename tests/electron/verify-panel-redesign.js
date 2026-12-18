/* 真实 Electron 验证面板改版，并保存 1200 像素宽截图。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents, Menu } = require('electron');
const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = require('./temp-profile').createTempProfile('panel-redesign-');
const prototype = path.join(workDir, 'prototype.html');
fs.copyFileSync(path.join(root, 'tests/fixtures/panel-redesign.html'), prototype);
app.setPath('userData', workDir);
const originalGetPath = app.getPath.bind(app);
app.getPath = function (name) { return ['userData', 'documents', 'temp'].includes(name) ? workDir : originalGetPath(name); };
let chosenFile = prototype;
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [chosenFile] }; };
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
  let win, guest;
  await waitFor('编辑器窗口', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  win.setContentSize(1200, 820);
  await waitFor('编辑器加载', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open") && document.querySelector("#status").textContent !== "预加载脚本未生效，编辑器不可用"'));
  await delay(300);
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('原型加载', () => {
    guest = webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession='));
    return !!guest;
  });
  await waitFor('画布就绪', async () => await win.webContents.executeJavaScript('getComputedStyle(document.querySelector("webview")).pointerEvents !== "none"') && await guest.executeJavaScript('!!document.querySelector("#pe-overlay")'));
  await guest.executeJavaScript('document.querySelector("#target").click()');
  await waitFor('属性面板显示', () => win.webContents.executeJavaScript('!document.querySelector("#selection-props").hidden'));
  await delay(350);
  const capture = await win.webContents.capturePage();
  if (process.env.PE_PANEL_CAPTURE_BEFORE === '1') {
    fs.writeFileSync(path.join(tempRoot, 'panel-before.png'), capture.toPNG());
    console.log('已拍摄改版前截图，内容窗口宽度 1200');
    app.exit(0);
    return;
  }
  fs.writeFileSync(path.join(tempRoot, 'panel-after.png'), capture.toPNG());
  const dimensions = await win.webContents.executeJavaScript(`({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth})`);
  assert.strictEqual(dimensions.width, 1200, '测试窗口内容宽度');
  assert.ok(dimensions.scrollWidth <= dimensions.width && dimensions.bodyWidth <= dimensions.width, '1200px 窗口不能出现横向溢出');
  assert.ok(await win.webContents.executeJavaScript(`!!document.querySelector('#inspector-tab-design') && !!document.querySelector('#inspector-tab-interaction')`), '属性面板提供设计与交互页签');
  assert.ok(await win.webContents.executeJavaScript(`['btn-apply-style','btn-apply-text','btn-apply-font','btn-apply-background'].every(id => !document.getElementById(id))`), '实时编辑无需应用按钮');
  assert.ok(await win.webContents.executeJavaScript(`(function(){var items=Array.from(document.querySelectorAll('[data-pe-align], [data-pe-layout]'));return items.length === 10 && items.every(item=>item.title && item.getAttribute('aria-label'));})()`), '对齐与分布按钮提供提示和无障碍名称');
  const alignment = await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('[data-pe-align], [data-pe-layout]')).map(item=>({top:Math.round(item.getBoundingClientRect().top),width:item.getBoundingClientRect().width}))`);
  assert.strictEqual(new Set(alignment.map(item => item.top)).size, 1, '对齐和分布图标应排在同一行');

  // 切换页签时只显示所属功能，原有图层、吸附和辅助线 ID 持续可用。
  await win.webContents.executeJavaScript('document.querySelector("#inspector-tab-interaction").click()');
  assert.ok(await win.webContents.executeJavaScript('!document.querySelector("#inspector-interaction").hidden && document.querySelector("#inspector-design").hidden'), '交互页签显示点击交互');
  await win.webContents.executeJavaScript('document.querySelector("#inspector-tab-design").click()');
  assert.ok(await win.webContents.executeJavaScript('!document.querySelector("#inspector-design").hidden && document.querySelector("#inspector-interaction").hidden'), '设计页签恢复');
  await win.webContents.executeJavaScript('document.querySelector("#sidebar-tab-layers").click()');
  assert.ok(await win.webContents.executeJavaScript(`(function(){var e=document.querySelector('#layers-panel');return !!e && !e.hidden && getComputedStyle(e).display!=='none';})()`), '图层页签显示图层树');
  await win.webContents.executeJavaScript('document.querySelector("#sidebar-tab-components").click()');
  assert.ok(await win.webContents.executeJavaScript(`getComputedStyle(document.querySelector('#component-list')).display !== 'none'`), '组件页签恢复');
  await win.webContents.executeJavaScript('document.querySelector("#guide-menu-toggle").click()');
  assert.ok(await win.webContents.executeJavaScript(`(function(){var e=document.querySelector('#guide-menu');return !!e && e.open && !!e.querySelector('#guide-visible') && !!e.querySelector('#snap-enabled');})()`), '画布工具栏下拉提供辅助线与吸附设置');
  await win.webContents.executeJavaScript('document.querySelector("#guide-menu-toggle").click()');

  // 数字字段先输入有效值，再用键盘和标签横向拖动，检查画布实时响应。
  await win.webContents.executeJavaScript(`(function(){var el=document.querySelector('#prop-width');el.value='140';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await waitFor('宽度即时生效', () => guest.executeJavaScript(`document.querySelector('#target').style.width === '140px'`));
  await win.webContents.executeJavaScript(`(function(){var el=document.querySelector('#prop-width');el.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true}));})()`);
  await waitFor('方向键增加一像素', () => guest.executeJavaScript(`document.querySelector('#target').style.width === '141px'`));
  await win.webContents.executeJavaScript(`(function(){var el=document.querySelector('#prop-width');el.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',shiftKey:true,bubbles:true,cancelable:true}));})()`);
  await waitFor('Shift 方向键增加十像素', () => guest.executeJavaScript(`document.querySelector('#target').style.width === '151px'`));
  const label = await win.webContents.executeJavaScript(`(function(){var r=document.querySelector('#prop-width').closest('label').querySelector('span').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
  win.show(); win.focus();
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: label.x, y: label.y, button: 'none' });
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: label.x, y: label.y, button: 'left', clickCount: 1 });
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: label.x + 20, y: label.y, button: 'left', buttons: 1 });
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: label.x + 20, y: label.y, button: 'left', clickCount: 1 });
  await waitFor('拖动标签修改宽度', () => guest.executeJavaScript(`parseFloat(document.querySelector('#target').style.width) > 151`));
  const validWidth = await guest.executeJavaScript(`document.querySelector('#target').style.width`);
  await win.webContents.executeJavaScript(`(function(){var el=document.querySelector('#prop-width');el.value='-1';el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  assert.ok(await win.webContents.executeJavaScript(`(function(){var e=document.querySelector('#prop-width-error');return !!e && !e.hidden && e.textContent.length > 0;})()`), '非法宽度应在字段旁提示');
  assert.strictEqual(await guest.executeJavaScript(`document.querySelector('#target').style.width`), validWidth, '非法输入不能修改画布宽度');
  await win.webContents.executeJavaScript(`(function(){var el=document.querySelector('#prop-width');el.value=${JSON.stringify(parseFloat(validWidth))};el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  assert.ok(await win.webContents.executeJavaScript(`document.querySelector('#prop-width-error').hidden && document.querySelector('#prop-width').getAttribute('aria-invalid') !== 'true'`), '恢复原来的有效值应清除提示');

  // 原生菜单绑定 F1；CDP 合成按键不会经过 Windows 的原生菜单分发。
  const helpMenu = Menu.getApplicationMenu().items.find(item => item.label === '帮助');
  const helpAction = helpMenu.submenu.items.find(item => item.label === '快捷键说明');
  assert.strictEqual(helpAction.accelerator, 'F1', '快捷键速查应绑定 F1');
  helpAction.click(helpAction, win, win.webContents);
  await waitFor('快捷键速查', () => win.webContents.executeJavaScript(`!!document.querySelector('[role="dialog"][aria-label="快捷键速查"]')`));
  assert.ok(await win.webContents.executeJavaScript(`document.querySelector('[role="dialog"][aria-label="快捷键速查"]').textContent.includes('鼠标手势')`));
  await win.webContents.executeJavaScript('document.querySelector(".pe-help-close").click()');
  win.webContents.debugger.detach();

  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存成功提示', () => win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.pe-toast')).some(item => /保存/.test(item.textContent) && !item.classList.contains('pe-toast-error'))`));
  chosenFile = path.join(workDir, 'missing.html');
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('打开失败提示', () => win.webContents.executeJavaScript(`!!document.querySelector('.pe-toast-error')`));
  await delay(4800);
  assert.ok(await win.webContents.executeJavaScript(`!!document.querySelector('.pe-toast-error')`), '错误提示应保留到手动关闭');
  await win.webContents.executeJavaScript(`document.querySelector('.pe-toast-error button').click()`);
  assert.ok(await win.webContents.executeJavaScript(`!document.querySelector('.pe-toast-error')`), '错误提示可手动关闭');
  // 收起设计分组后重新加载宿主，折叠偏好应保留。
  await win.webContents.executeJavaScript(`document.querySelector('[data-inspector-section="font"]').open = false`);
  await waitFor('折叠状态保存', () => win.webContents.executeJavaScript(`JSON.parse(localStorage.getItem('proto-editor-inspector-sections-v1') || '{}').font === false`));
  await win.webContents.reload();
  await waitFor('重新加载属性面板', () => win.webContents.executeJavaScript(`!!document.querySelector('[data-inspector-section="font"]')`));
  await delay(250);
  assert.strictEqual(await win.webContents.executeJavaScript(`document.querySelector('[data-inspector-section="font"]').open`), false, '分组折叠状态跨会话保留');
  console.log('面板布局 Electron 检查通过');
  app.exit(0);
}).catch(function (error) {
  console.error('面板 Electron 验证失败：', error && error.stack || error);
  app.exit(1);
});
