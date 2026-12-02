/* 验证新 Electron 下真实 webview、原生快捷键和窗口关闭保护。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { app, BrowserWindow, dialog, webContents, Menu } = require('electron');
const root = path.resolve(__dirname, '../..'), tmp = path.join(root, '.tmp');
fs.mkdirSync(tmp, { recursive: true });
const dir = fs.mkdtempSync(path.join(tmp, 'electron-compat-'));
const file = path.join(dir, 'prototype.html');
fs.writeFileSync(file, '<!doctype html><html><body><button id="target" style="background:#2366cc">测试按钮</button><input id="focus" value="输入"></body></html>');
app.setPath('userData', dir);
const originalPath = app.getPath.bind(app);
app.getPath = function (name) { return ['userData', 'documents', 'temp'].includes(name) ? dir : originalPath(name); };
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [file] }; };
let closePrompts = 0;
dialog.showMessageBoxSync = function () { closePrompts++; return 2; };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate) {
  for (let i = 0; i < 100; i++) { try { if (await predicate()) return; } catch (e) { /* 切换期间稍后重试。 */ } await delay(100); }
  var active = BrowserWindow.getAllWindows()[0];
  var state = active ? await active.webContents.executeJavaScript('(function(){var s=document.querySelector("#status"),v=document.querySelector("#preview");return {status:s&&s.textContent,view:v&&v.outerHTML};})()').catch(function(){return null}) : null;
  throw new Error('等待超时：' + label + ' ' + JSON.stringify({state:state,contents:webContents.getAllWebContents().map(function(item){return {type:item.getType(),url:item.getURL()}})}));
}
function nativeCtrlB(expectedHandle) {
  const script = [
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class PEKeyboard { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte key, byte scan, int flags, UIntPtr extra); [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }'",
    '$foreground = [PEKeyboard]::GetForegroundWindow().ToInt64()',
    'Write-Output $foreground',
    'if ($foreground -ne [long]$env:PE_TEST_HWND) { exit 0 }',
    '[PEKeyboard]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)',
    '[PEKeyboard]::keybd_event(0x42, 0, 0, [UIntPtr]::Zero)',
    'Start-Sleep -Milliseconds 30',
    '[PEKeyboard]::keybd_event(0x42, 0, 2, [UIntPtr]::Zero)',
    '[PEKeyboard]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)'
  ].join('; ');
  const result = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 10000, env: Object.assign({}, process.env, { TEMP: dir, TMP: dir, PE_TEST_HWND: String(expectedHandle) }) });
  if (result.error || result.status !== 0) throw new Error('原生按键注入失败：' + (result.error || result.stderr));
  return result.stdout.trim();
}
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  let win;
  await waitFor('编辑器窗口', function () { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  await waitFor('编辑器入口', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  let guest;
  await waitFor('授权预览', function () { guest = webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); return !!guest; });
  await waitFor('preload 执行和宿主握手', async () => await guest.executeJavaScript('!!document.querySelector("#pe-overlay")') && await win.webContents.executeJavaScript('document.querySelector("#preview").style.pointerEvents !== "none"'));
  assert(await win.webContents.executeJavaScript('!!document.querySelector("#preview").getAttribute("preload")'), 'webview 在加载前配置 preload');
  assert.strictEqual(await guest.executeJavaScript('typeof require'), 'undefined', '访客页面不能访问 Node require');
  assert.strictEqual(await win.webContents.executeJavaScript('typeof require'), 'undefined', '宿主页面不能访问 Node require');
  const unknown = path.join(dir, 'unknown.html'); fs.writeFileSync(unknown, '<body>未知</body>');
  const rejected = await win.webContents.executeJavaScript(`window.pe.registerPreviewSession({path:${JSON.stringify(unknown)},sequence:909})`);
  assert.strictEqual(rejected.ok, false, '未经打开的路径不得注册预览会话');
  await guest.executeJavaScript('document.querySelector("#target").click()');
  await waitFor('sendToHost 通知选中', () => win.webContents.executeJavaScript('!!document.querySelector(\'#sel-tag button[data-selector="#target"]\')'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-zoom-in").click()');
  await waitFor('setZoomFactor 生效', () => Math.abs(guest.getZoomFactor() - 1.1) < 0.02);
  assert.strictEqual(await guest.executeJavaScript('document.querySelector("#target").textContent'), '测试按钮', 'executeJavaScript 可读取访客页面');
  win.show(); win.focus();
  await waitFor('窗口焦点', () => win.isFocused());
  await win.webContents.executeJavaScript('document.querySelector("#preview").focus()');
  guest.focus();
  await waitFor('webview 焦点', () => guest.isFocused());
  if (process.platform === 'win32') {
    const menu = Menu.getApplicationMenu().items.find(item => item.label === '视图');
    assert(menu && menu.submenu.items.some(item => /显示|隐藏/.test(item.label) && /B/.test(item.accelerator || '')), '原生菜单包含组件库快捷键');
    const before = await win.webContents.executeJavaScript('document.querySelector("#library").classList.contains("collapsed")');
    // 仅当前台窗口确为测试窗口时发送原生按键，避免影响用户的其他应用。
    const handle = win.getNativeWindowHandle().readBigUInt64LE().toString();
    const foreground = nativeCtrlB(handle);
    if (foreground === handle) {
      await waitFor('原生快捷键从 webview 生效', async () => await win.webContents.executeJavaScript('document.querySelector("#library").classList.contains("collapsed")') !== before);
      nativeCtrlB(handle);
      await waitFor('恢复侧栏', async () => await win.webContents.executeJavaScript('document.querySelector("#library").classList.contains("collapsed")') === before);
    } else console.log('未验证原生快捷键：当前测试窗口不是系统前台窗口');
  }
  // 调用系统 EyeDropper 后主动取消，验证真实 API 和用户激活链，不读取用户屏幕颜色。
  assert.strictEqual(await win.webContents.executeJavaScript('typeof window.EyeDropper'), 'function', 'Electron 应提供屏幕吸色 API');
  await win.webContents.executeJavaScript(`(function(){window.__peDropperTest={called:false,opened:false,canceled:false,error:''};var Original=window.EyeDropper;window.EyeDropper=function(){};window.EyeDropper.prototype.open=function(){window.__peDropperTest.called=true;var controller=new AbortController();setTimeout(function(){controller.abort()},350);var promise=new Original().open({signal:controller.signal});window.__peDropperTest.opened=true;return promise.catch(function(e){window.__peDropperTest.canceled=e.name==='AbortError';window.__peDropperTest.error=e.name;throw e;});};})()`);
  await win.webContents.executeJavaScript('document.querySelector(\'[data-inspector-section="font"]\').open=true;document.querySelector("#btn-font-eyedropper").scrollIntoView({block:"center"})');
  const point = await win.webContents.executeJavaScript(`(function(){var r=document.querySelector('#btn-font-eyedropper').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mousePressed',x:point.x,y:point.y,button:'left',clickCount:1});
  await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseReleased',x:point.x,y:point.y,button:'left',clickCount:1});
  await waitFor('真实吸色 API 取消', () => win.webContents.executeJavaScript('window.__peDropperTest.called && window.__peDropperTest.canceled'));
  win.webContents.debugger.detach();
  await win.webContents.executeJavaScript('document.querySelector("#inspector-tab-design").click(); var p=document.querySelector("#prop-text");p.value="已修改";p.dispatchEvent(new Event("input",{bubbles:true}));p.dispatchEvent(new Event("change",{bubbles:true}));');
  await waitFor('未保存修改', () => win.webContents.executeJavaScript('!document.querySelector("#document-dirty").hidden'));
  win.close(); await delay(150);
  assert.strictEqual(closePrompts, 1, '关闭前询问未保存修改');
  assert.strictEqual(win.isDestroyed(), false, '取消关闭保持窗口');
  console.log('Electron webview、预览授权、系统吸色取消与关闭确认检查通过'); app.exit(0);
}).catch(function (error) { console.error(error.stack || error); app.exit(1); });
