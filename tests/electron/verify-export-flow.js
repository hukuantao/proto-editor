/* 验证文件菜单导出与还原的完整调用路径。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const temp = path.join(root, '.tmp'); fs.mkdirSync(temp, { recursive: true });
const dir = fs.mkdtempSync(path.join(temp, 'export-flow-'));
const source = path.join(dir, 'source.html'), output = path.join(dir, 'output.html'), retained = path.join(dir, 'retained.html');
let keepRuntime = false;
const clean = '<!doctype html><html><body><button id="target">旧文字</button><script>document.body.insertAdjacentHTML("beforeend", "<b id=dynamic>动态节点</b>");</script></body></html>';
const runtime = fs.readFileSync(path.join(root, 'src/runtime.js'), 'utf8');
const patches = [{type:'text',selector:'#target',value:'新文字'},{type:'text',selector:'#dynamic',value:'动态修改'}];
const block = '<!-- PROTO_EDITOR_PATCH_START --><script id="proto-editor-patch-data">window.__PROTO_EDITOR_PATCHES__=' + JSON.stringify(patches) + ';</script><script id="proto-editor-runtime">' + runtime + '</script><!-- PROTO_EDITOR_PATCH_END -->';
fs.writeFileSync(source, clean.replace('</body>', block + '</body>'));
app.setPath('userData', dir);
const getPath = app.getPath.bind(app); app.getPath = name => ['userData','documents','temp'].includes(name) ? dir : getPath(name);
dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[source] });
dialog.showSaveDialog = async () => ({ canceled:false, filePath:keepRuntime ? retained : output });
dialog.showMessageBox = async (_win, options) => options.title === '静态导出选项' ? { response:1, checkboxChecked:false } : options.title === '部分修改无法固化' ? { response:keepRuntime ? 1 : 0 } : { response:1 };
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate) { for (let i = 0; i < 120; i++) { try { if (await predicate()) return; } catch (e) {} await delay(100); } throw new Error('等待超时：' + label); }
function guest() { return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); }
require(path.join(root,'main.js'));
app.whenReady().then(async function () {
  let win; await waitFor('编辑器', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  await waitFor('打开按钮', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('补丁重放', () => guest() && guest().executeJavaScript('document.querySelector("#target").textContent === "新文字"'));
  win.webContents.send('pe-menu-action', 'export-static');
  await waitFor('导出文件', () => fs.existsSync(output));
  const html = fs.readFileSync(output,'utf8');
  assert.match(html, /<button id="target">新文字<\/button>/);
  assert.doesNotMatch(html, /PROTO_EDITOR_PATCH_START|__PE_RUNTIME_READY__|data-pe-insert=/);
  const browser = new BrowserWindow({show:false, webPreferences:{nodeIntegration:false,contextIsolation:true}});
  await browser.loadFile(output);
  assert.equal(await browser.webContents.executeJavaScript('document.querySelectorAll("#dynamic").length'), 1, '原型脚本只生成一次动态节点');
  assert.equal(await browser.webContents.executeJavaScript('document.querySelector("#target").textContent'), '新文字');
  browser.destroy();
  keepRuntime = true;
  win.webContents.send('pe-menu-action', 'export-static');
  await waitFor('保留运行时的导出文件', () => fs.existsSync(retained));
  const retainedBrowser = new BrowserWindow({show:false, webPreferences:{nodeIntegration:false,contextIsolation:true}});
  await retainedBrowser.loadFile(retained);
  await waitFor('动态补丁重放', () => retainedBrowser.webContents.executeJavaScript('document.querySelector("#dynamic").textContent === "动态修改"'));
  assert.equal(await retainedBrowser.webContents.executeJavaScript('document.querySelectorAll("#dynamic").length'), 1);
  retainedBrowser.destroy();
  win.webContents.send('pe-menu-action', 'restore-original');
  await waitFor('还原完成', () => !fs.readFileSync(source,'utf8').includes('PROTO_EDITOR_PATCH_START'));
  assert(fs.readFileSync(source + '.bak','utf8').includes('PROTO_EDITOR_PATCH_START'), '备份含还原前的编辑器修改');
  await waitFor('还原后画布', () => guest() && guest().executeJavaScript('document.querySelector("#target").textContent === "旧文字"'));
  console.log('菜单导出、浏览器加载与还原流程通过'); app.exit(0);
}).catch(error => { console.error(error.stack || error); app.exit(1); });
