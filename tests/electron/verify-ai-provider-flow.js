'use strict';
/* Electron 端到端：在 AI 设置对话框中添加服务商、拉取模型，经真实 net.fetch 直连本地假服务完成预览与应用；Key 错误时显示提示。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const startFakeOpenAI = require('../fixtures/fake-openai-server');
const root = path.resolve(__dirname, '../..');
const tmp = path.join(root, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tmp, 'ai-provider-electron-'));
const prototype = path.join(workDir, 'prototype.html');
fs.writeFileSync(prototype, '<!doctype html><html><head><style>#btn{padding:8px}</style></head><body><button id="btn">提交</button></body></html>');
app.setPath('userData', workDir);
const getPath = app.getPath.bind(app);
app.getPath = function (name) { return ['userData', 'documents', 'temp'].includes(name) ? workDir : getPath(name); };
fs.writeFileSync(path.join(workDir, 'ai-settings.json'), JSON.stringify({ defaultAgent: 'claude', timeoutMs: 30000, wholePageTimeoutMs: 600000, privacyAcknowledged: true }));
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };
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
  const fake = await startFakeOpenAI();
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

  // 在设置对话框中添加服务商：先用错误的 Key 拉取，看到提示后改用正确的 Key。
  await run('document.querySelector("#ai-settings-toggle").click()');
  await waitFor('设置对话框', () => run('!document.querySelector("#ai-settings-mask").hidden'));
  await run(`(function () {
    document.querySelector('#ai-preset').value = 'custom-openai';
    document.querySelector('#ai-provider-add').click();
    document.querySelector('#ai-provider-name').value = '本地假服务';
    document.querySelector('#ai-provider-url').value = ${JSON.stringify(fake.url)};
    document.querySelector('#ai-provider-key').value = 'sk-wrong-key';
    document.querySelector('#ai-models-fetch').click();
  })()`);
  await waitFor('Key 错误提示', () => run('/API Key 无效或无权限/.test(document.querySelector("#ai-settings-msg").textContent)'));
  await run(`(function () { document.querySelector('#ai-provider-key').value = 'sk-live-test'; document.querySelector('#ai-models-fetch').click(); })()`);
  await waitFor('拉取到模型', () => run('!!document.querySelector(\'#ai-models-list input[data-model="fake-model"]\')'));
  await run(`(function () {
    var box = document.querySelector('#ai-models-list input[data-model="fake-model"]');
    box.checked = true; box.dispatchEvent(new Event('change'));
    document.querySelector('#ai-provider-save').click();
  })()`);
  await waitFor('保存服务商', () => run('/已保存/.test(document.querySelector("#ai-settings-msg").textContent)'));
  assert.ok(!fs.readFileSync(path.join(workDir, 'ai-settings.json'), 'utf8').includes('sk-live-test'), '设置文件里没有明文 Key');
  await run('document.querySelector("#ai-settings-close").click()');
  await waitFor('关闭对话框', () => run('document.querySelector("#ai-settings-mask").hidden'));

  // 选中服务商模型并发送，经 net.fetch 拿到流式结果后预览、应用。
  await waitFor('模型下拉刷新', () => run('!!document.querySelector(\'#ai-agent option[value$=":fake-model"]\')'));
  await run(`(function () {
    var s = document.querySelector('#ai-agent');
    s.value = s.querySelector('option[value$=":fake-model"]').value;
    s.dispatchEvent(new Event('change'));
    var i = document.querySelector('#ai-input'); i.value = '改成圆角';
    document.querySelector('#ai-send').click();
  })()`);
  await waitFor('AI 预览', async () => await radius() === '12px' && await run('!document.querySelector("#ai-apply").hidden'));
  const chat = fake.requests.filter(r => r.url === '/v1/chat/completions').at(-1);
  assert.strictEqual(JSON.parse(chat.body).model, 'fake-model');
  assert.strictEqual(JSON.parse(chat.body).stream, true);
  await run('document.querySelector("#ai-apply").click()');
  await waitFor('应用完成', () => run('document.querySelector("#ai-pending").hidden'));
  assert.strictEqual(await radius(), '12px');

  // 新会话后改用错误的 Key，请求失败时显示明确提示。
  await run('document.querySelector("#ai-new-session").click()');
  await waitFor('新会话', () => run('document.querySelector("#ai-log").textContent === ""'));
  const resaved = await run(`window.pe.ai.getSettings().then(function (s) {
    var p = s.providers[0];
    return window.pe.ai.saveProvider({ id: p.id, name: p.name, protocol: p.protocol, baseUrl: p.baseUrl, models: p.models, params: p.params }, 'sk-wrong-key');
  })`);
  assert.strictEqual(resaved.ok, true, resaved.error);
  await run(`(function () { var i = document.querySelector('#ai-input'); i.value = '再改一次'; document.querySelector('#ai-send').click(); })()`);
  await waitFor('Key 无效提示', () => run('/API Key 无效或无权限，请在「AI 助手设置」中检查「本地假服务」/.test(document.querySelector("#ai-log").textContent)'));
  fake.close();
  console.log('AI 直连服务商的 Electron 流程通过');
  app.exit(0);
}).catch(function (error) { console.error(error.stack || error); app.exit(1); });
