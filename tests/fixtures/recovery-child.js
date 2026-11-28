/* 由恢复验收脚本启动的独立编辑器进程。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..'), dir = process.env.PE_RECOVERY_DIR;
const stage = process.env.PE_RECOVERY_STAGE, source = path.join(dir, 'prototype.html');
app.setPath('userData', dir);
const getPath = app.getPath.bind(app);
app.getPath = function (name) { return ['userData','documents','temp'].includes(name) ? dir : getPath(name); };
dialog.showOpenDialog = async function () { return { canceled:false, filePaths:[source] }; };
let prompts = 0;
dialog.showMessageBox = async function (_window, options) {
  if (options.title === '恢复未保存修改') { prompts++; return { response:0 }; }
  return { response:0 };
};
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, fn) { for (let i=0;i<240;i++) { try { if (await fn()) return; } catch (e) {} await delay(100); } throw new Error('等待超时：'+label); }
function guest() { return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); }
require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  let host;
  await waitFor('编辑器', () => { host=BrowserWindow.getAllWindows()[0]; return !!host; });
  await waitFor('打开入口', () => host.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await host.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('预览加载', () => guest() && guest().executeJavaScript('!!document.querySelector("#pe-overlay")'));
  if (stage === 'write') {
    await host.webContents.executeJavaScript('document.querySelector("#preview").send("pe-command",{cmd:"applyText",selector:"#first",value:"恢复一"}); document.querySelector("#preview").send("pe-command",{cmd:"applyText",selector:"#second",value:"恢复二"})');
    await waitFor('两处修改', () => host.webContents.executeJavaScript('/2 处修改/.test(document.querySelector("#patch-count").textContent)'));
    const recoveryDir=path.join(dir, 'recovery');
    await waitFor('定时快照落盘', () => {
      if (!fs.existsSync(recoveryDir)) return false;
      return fs.readdirSync(recoveryDir).filter(name => name.endsWith('.json')).some(name => {
        try { const value=JSON.parse(fs.readFileSync(path.join(recoveryDir,name),'utf8')); return value.path===source && value.patches.length===2 && value.revision && value.savedAt; }
        catch (e) { return false; }
      });
    });
    fs.writeFileSync(path.join(dir,'ready'), '快照已完整落盘');
    return;
  }
  const view=guest();
  await waitFor('恢复内容', () => view.executeJavaScript('document.querySelector("#first").textContent === "恢复一" && document.querySelector("#second").textContent === "恢复二"'));
  if (stage === 'restore') {
    if (prompts !== 1) throw new Error('预期一次恢复提示，实际 '+prompts);
    await host.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
    await waitFor('保存完成', () => fs.readFileSync(source,'utf8').includes('恢复一'));
    await waitFor('恢复文件清除', () => !fs.existsSync(path.join(dir,'recovery')) || !fs.readdirSync(path.join(dir,'recovery')).some(name => name.endsWith('.json')));
  } else if (prompts !== 0) throw new Error('保存后不应再次提示恢复');
  fs.writeFileSync(path.join(dir,stage+'-ok'), String(prompts));
  app.exit(0);
}).catch(function (e) { console.error(e.stack || e); app.exit(1); });
