/* 在真实 Electron 中验证新建原型入口、写入和画布状态。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app, BrowserWindow, dialog, Menu } = require('electron');
const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tempRoot, 'new-prototype-electron-'));
const filesDir = path.join(workDir, 'files');
fs.mkdirSync(filesDir);
app.setPath('userData', workDir);
const getPath = app.getPath.bind(app);
app.getPath = name => ['userData', 'documents', 'temp'].includes(name) ? workDir : getPath(name);
let saveResult = { canceled: true }, saveCalls = 0;
const messages = [];
dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
dialog.showSaveDialog = async () => { saveCalls++; return saveResult; };
dialog.showMessageBox = async (_window, options) => { messages.push(options); return { response: 0 }; };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate) {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await delay(100);
  }
  throw new assert.AssertionError({ message: '等待超时：' + label });
}
function cleanup(code) {
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  // Windows 上 Chromium 仍占用 userData，等待 Electron 退出后清理。
  const script = 'const fs=require("fs");const p=+process.argv[1],d=process.argv[2];const t=setInterval(()=>{try{process.kill(p,0)}catch(e){clearInterval(t);fs.rmSync(d,{recursive:true,force:true,maxRetries:10,retryDelay:200})}},100)';
  const cleaner = spawn('node', ['-e', script, String(process.pid), workDir], { detached: true, stdio: 'ignore' });
  cleaner.unref();
  app.exit(code);
}
require(path.join(root, 'main.js'));
app.whenReady().then(async () => {
  const failures = [];
  async function check(label, action) {
    try { await action(); console.log('通过：' + label); }
    catch (error) { failures.push(error); console.error('失败：' + label, error.stack || error); }
  }
  let win;
  await waitFor('编辑器窗口', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  const run = code => win.webContents.executeJavaScript(code);
  await waitFor('编辑器初始化', () => run('!!window.pe && !!document.querySelector("#ai-quick-input")'));

  // 空画布 AI 入口不依赖真实 agent。
  await run('document.querySelector("#btn-ai-create-canvas").click()');
  assert.strictEqual(await run('document.querySelector("#ai-quick").hidden'), false, 'AI 新建入口应显示快捷输入框');
  assert.strictEqual(await run('document.querySelector("#ai-quick-input").placeholder'), '描述要创建的原型，Enter 生成，Esc 关闭', 'AI 新建入口应显示创建态提示');
  await run('document.querySelector("#ai-quick-input").dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}))');
  assert.strictEqual(await run('document.querySelector("#ai-quick").hidden'), true, '按 Esc 应关闭 AI 快捷输入框');

  const blank = path.join(filesDir, 'blank.html');
  saveResult = { canceled: false, filePath: blank };
  await run('window.__newEvents=[]; new MutationObserver(() => window.__newEvents.push(document.querySelector("#status").textContent)).observe(document.querySelector("#status"), {childList:true,subtree:true,characterData:true})');
  await run('document.querySelector("#btn-new-canvas").click()');
  await waitFor('空白原型预览加载', () => run('document.querySelector("#status").textContent.includes("已加载：blank.html")'));
  assert.strictEqual(fs.readFileSync(blank, 'utf8'), '<!DOCTYPE html>\n<html><head><meta charset="UTF-8"></head><body></body></html>\n', '空白原型应写入完整空白骨架');
  await check('空白原型画布路径', async () => assert.strictEqual(await run('document.querySelector("#file-path").textContent'), blank, '空白新建后画布应切换到新文件'));
  await check('空白原型保存按钮', async () => assert.strictEqual(await run('document.querySelector("#btn-save").disabled'), false, '新建后保存按钮应可用'));
  if (failures.length) console.error('空白新建状态变化：', await run('window.__newEvents'));
  assert.ok((await run('window.pe.getRecentFiles()')).includes(blank), '最近文件列表应包含新建原型路径');
  assert.ok(!messages.some(item => JSON.stringify(item).includes('恢复上次未保存内容')), '新建原型不应提示恢复旧内容');

  const toolbar = path.join(filesDir, 'toolbar.html');
  saveResult = { canceled: false, filePath: toolbar };
  const beforeToolbar = saveCalls;
  await run('document.querySelector("#btn-new").click()');
  await waitFor('工具栏新建原型打开', async () => await run('document.querySelector("#file-path").textContent') === toolbar);
  assert.strictEqual(saveCalls, beforeToolbar + 1, '工具栏新建应弹出一次保存对话框');
  assert.ok(fs.existsSync(toolbar), '工具栏新建应创建文件');
  const newItem = Menu.getApplicationMenu().items.flatMap(item => item.submenu ? item.submenu.items : []).find(item => item.label === '新建原型…');
  assert.ok(newItem && /^(CommandOrControl|CmdOrCtrl)\+N$/i.test(newItem.accelerator), '新建菜单应注册 CmdOrCtrl+N 快捷键');

  const existing = path.join(filesDir, 'existing.html');
  const sentinel = Buffer.from('原文件哨兵\r\n\0', 'utf8');
  fs.writeFileSync(existing, sentinel);
  saveResult = { canceled: false, filePath: existing };
  await run('document.querySelector("#btn-new").click()');
  await waitFor('同名保护提示', () => run('document.querySelector("#status").textContent.includes("已存在")'));
  assert.deepStrictEqual(fs.readFileSync(existing), sentinel, '同名新建不得改变原文件的任何字节');

  const beforeCancel = fs.readdirSync(filesDir).sort();
  saveResult = { canceled: true };
  await run('document.querySelector("#btn-new").click()');
  await waitFor('取消新建提示', () => run('document.querySelector("#status").textContent.includes("已取消新建原型")'));
  assert.deepStrictEqual(fs.readdirSync(filesDir).sort(), beforeCancel, '取消新建不得增加文件');

  const invalid = path.join(filesDir, 'invalid.html');
  saveResult = { canceled: false, filePath: invalid };
  const beforeInvalid = saveCalls;
  const invalidResult = await run('window.pe.ai.saveCreatedPrototype("<div>hi</div>")');
  assert.strictEqual(invalidResult.ok, false, '不完整 HTML 应拒绝保存');
  assert.strictEqual(invalidResult.code, 'invalid', '不完整 HTML 应返回 invalid');
  assert.strictEqual(saveCalls, beforeInvalid, '无效 HTML 不应弹出保存对话框');
  assert.strictEqual(fs.existsSync(invalid), false, '不完整 HTML 不应产生文件');

  const aiPath = path.join(filesDir, 'ai.html');
  const html = '<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><p>AI 原型</p></body></html>';
  saveResult = { canceled: false, filePath: aiPath };
  const pathBeforeAiSave = await run('document.querySelector("#file-path").textContent');
  const result = await run('window.pe.ai.saveCreatedPrototype(' + JSON.stringify(html) + ')');
  assert.strictEqual(result.ok, true, '完整 AI 原型应保存成功');
  assert.strictEqual(result.path, aiPath, 'AI 保存通道应返回保存文件路径');
  assert.deepStrictEqual(fs.readFileSync(aiPath), Buffer.from(html, 'utf8'), 'AI 原型落盘字节应与输入 HTML 一致');
  await check('AI 保存通道只写盘不切换画布', async () => assert.strictEqual(await run('document.querySelector("#file-path").textContent'), pathBeforeAiSave, 'AI 保存通道只写盘不切换画布'));
  // 模拟保存成功后由面板发起的打开操作，单独验证保存文件可进入画布。
  win.webContents.send('pe-menu-action', { action: 'open-recent', path: aiPath });
  await waitFor('已保存 AI 原型打开', async () => await run('document.querySelector("#file-path").textContent') === aiPath);
  assert.strictEqual(await run('document.querySelector("#file-path").textContent'), aiPath, '打开后画布路径为 AI 生成文件');
  assert.strictEqual(await run('document.querySelector("#btn-save").disabled'), false, '已保存的 AI 原型打开后应允许保存');
  if (failures.length) throw new Error('新建原型验证存在 ' + failures.length + ' 项断言失败');
  console.log('新建原型 Electron 验证通过');
  cleanup(0);
}).catch(error => { console.error('新建原型 Electron 验证失败：', error.stack || error); cleanup(1); });
