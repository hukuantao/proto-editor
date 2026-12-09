/* 在真实 Electron 中用假 agent 验证：预览 → 放弃 → 应用 → 撤销 → 重做 → 保存 → 刷新。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tmp = path.join(root, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tmp, 'ai-flow-electron-'));
const prototype = path.join(workDir, 'prototype.html');
const second = path.join(workDir, 'second.html');
fs.writeFileSync(prototype, '<!doctype html><html><head><style>#btn{padding:8px}</style></head><body><button id="btn">提交</button><p id="tip">提示</p></body></html>');
fs.writeFileSync(second, '<!doctype html><html><body><button id="replacement">另一个文档</button></body></html>');
let selectedFile = prototype;
const nodePath = childProcess.execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim();
process.env.PE_AI_AGENT_OVERRIDE = JSON.stringify({ command: nodePath, args: [path.join(root, 'tests', 'fixtures', 'fake-agent.js')] });
app.setPath('userData', workDir);
const getPath = app.getPath.bind(app);
app.getPath = function (name) { return ['userData', 'documents', 'temp'].includes(name) ? workDir : getPath(name); };
fs.writeFileSync(path.join(workDir, 'ai-settings.json'), JSON.stringify({ defaultAgent: 'claude', timeoutMs: 30000, wholePageTimeoutMs: 600000, privacyAcknowledged: true }));
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [selectedFile] }; };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate, tries) {
  for (let attempt = 0; attempt < (tries || 150); attempt++) {
    try { if (await predicate()) return; } catch (e) { /* 渲染期间稍后重试。 */ }
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}
function guest() { return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); }
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  let win;
  await waitFor('编辑器窗口', function () { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  const run = code => win.webContents.executeJavaScript(code);
  await waitFor('打开原型按钮', () => run('!!document.querySelector("#btn-open")'));
  await run('document.querySelector("#btn-open").click()');
  await waitFor('预览就绪', async () => guest() && await guest().executeJavaScript('!!document.querySelector("#pe-overlay")') && await run('document.querySelector("webview").style.pointerEvents !== "none"'));
  const view = guest();
  const radius = () => view.executeJavaScript('document.querySelector("#btn").style.getPropertyValue("border-radius")');
  await view.executeJavaScript('document.querySelector("#btn").click()');
  await waitFor('选中按钮', () => run('!!document.querySelector(\'#sel-tag button[data-selector="#btn"]\')'));
  await run('document.querySelector("#inspector-tab-ai").click()');
  await waitFor('agent 就绪', () => run('document.querySelector("#ai-agent").value === "cli:claude"'));
  async function ask(text) {
    await run(`(function(){ var i=document.querySelector('#ai-input'); i.value=${JSON.stringify(text)}; document.querySelector('#ai-send').click(); })()`);
    await waitFor('AI 预览', async () => await radius() === '12px' && await run('!document.querySelector("#ai-apply").hidden'));
  }
  // 放弃：画布恢复。
  await ask('改成圆角 FAKE_MODE:success');
  assert.strictEqual(await run('document.querySelector("#ai-pending li").textContent.includes("border-radius")'), true);
  await run('document.querySelector("#ai-discard").click()');
  await waitFor('放弃后恢复', async () => await radius() === '');
  // 应用 → 撤销 → 重做 → 保存 → 刷新。
  await ask('改成圆角');
  await run('document.querySelector("#ai-apply").click()');
  await waitFor('应用完成', () => run('document.querySelector("#ai-pending").hidden'));
  await run('document.querySelector("#btn-undo").click()');
  await waitFor('撤销', async () => await radius() === '');
  await run('document.querySelector("#btn-redo").click()');
  await waitFor('重做', async () => await radius() === '12px');
  await run('document.querySelector("#btn-save").click()');
  await waitFor('保存写盘', () => /border-radius/.test(fs.readFileSync(prototype, 'utf8')));
  const aiWork = path.join(workDir, 'ai-work');
  assert.ok(!fs.existsSync(aiWork) || fs.readdirSync(aiWork).length === 0, 'AI 工作目录已清理');
  await run('document.querySelector("#btn-refresh").click()');
  await waitFor('刷新后保留', async () => guest() && await guest().executeJavaScript('document.querySelector("#btn").style.getPropertyValue("border-radius")') === '12px');
  await guest().executeJavaScript('document.querySelector("#btn").click()');
  await waitFor('切换前的 AI 选区', () => run('document.querySelector("#ai-target").textContent.startsWith("目标：")'));
  selectedFile = second;
  await run('document.querySelector("#btn-open").click()');
  await waitFor('新文档预览', async () => guest() && await guest().executeJavaScript('!!document.querySelector("#replacement")'));
  assert.strictEqual(await run('document.querySelector("#ai-target").textContent'), '请先在画布中选择元件', '切换文档后清空 AI 选区');
  assert.strictEqual(await run('document.querySelector("#ai-send").disabled'), true, '新文档尚未选中元件');
  console.log('AI 预览、放弃、应用、撤销重做、保存刷新的 Electron 流程通过');
  app.exit(0);
}).catch(function (error) { console.error(error.stack || error); app.exit(1); });
