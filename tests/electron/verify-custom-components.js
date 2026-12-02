/* 在独立 Electron 进程中检查自定义组件保存、重启、检索和放置。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const childProcess = require('child_process');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const argumentsList = process.argv.slice(2);
const phaseIndex = argumentsList.indexOf('--component-phase');
const phase = phaseIndex < 0 ? '' : argumentsList[phaseIndex + 1];
const workDir = phaseIndex < 0 ? '' : argumentsList[phaseIndex + 2];
const prototype = workDir && path.join(workDir, 'prototype.html');
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if (await predicate()) return; } catch (e) { /* 导航及渲染期间稍后重试。 */ }
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}
function guest() { return webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession=')); }

if (!phase) {
  app.whenReady().then(function () {
    const tmp = path.join(root, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
    const directory = fs.mkdtempSync(path.join(tmp, 'custom-components-electron-'));
    fs.writeFileSync(path.join(directory, 'prototype.html'), '<!doctype html><html><head><style>.business{color:rgb(51,68,85)} #drop{width:400px;height:180px;border:1px solid black;margin-top:20px}</style></head><body>' +
      '<button id="one" class="business pe-hover pe-example" data-pe-kind="button" data-keep="1">第一个<span class="pe-inner business" data-pe-test="x">内部</span></button>' +
      '<button id="two" class="business pe-selected" data-pe-kind="button">第二个</button><div id="drop"></div></body></html>');
    const env = Object.assign({}, process.env);
    Object.keys(env).forEach(function (key) { if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key]; });
    ['save', 'restart'].forEach(function (name) {
      const args = env.PE_UNSAFE_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];
      const result = childProcess.spawnSync(process.execPath, args.concat([__filename, '--component-phase', name, directory]), { env: env, encoding: 'utf8', timeout: 50000 });
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.error || result.status !== 0) throw result.error || new Error(name + ' 阶段失败，退出码 ' + result.status);
    });
    console.log('自定义组件两入口、跨进程持久化、搜索、改名、删除和放置通过');
    app.exit(0);
  }).catch(function (error) { console.error(error.stack || error); app.exit(1); });
} else {
  app.setPath('userData', workDir);
  const getPath = app.getPath.bind(app);
  app.getPath = function (name) { return ['userData', 'documents', 'temp'].includes(name) ? workDir : getPath(name); };
  dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };
  require(path.join(root, 'main.js'));
  app.whenReady().then(async function () {
    let win;
    await waitFor('编辑器窗口', function () { win = BrowserWindow.getAllWindows()[0]; return !!win; });
    await waitFor('打开原型按钮', () => win.webContents.executeJavaScript('!!document.querySelector("#btn-open")'));
    await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
    await waitFor('预览就绪', async () => guest() && await guest().executeJavaScript('!!document.querySelector("#pe-overlay")') && await win.webContents.executeJavaScript('document.querySelector("webview").style.pointerEvents !== "none"'));
    const view = guest();
    async function select(selector) {
      await view.executeJavaScript(`document.querySelector(${JSON.stringify(selector)}).click()`);
      await waitFor('选择元件 ' + selector, () => win.webContents.executeJavaScript(`!!document.querySelector('#sel-tag button[data-selector="${selector}"]')`));
    }
    async function fillDialog(name, category) {
      await waitFor('组件设置弹窗', () => win.webContents.executeJavaScript('!!document.querySelector("#custom-component-mask") && !document.querySelector("#custom-component-mask").hidden'));
      await win.webContents.executeJavaScript(`(function(){ var n=document.querySelector('#custom-component-name'), c=document.querySelector('#custom-component-category'); n.value=${JSON.stringify(name)}; n.dispatchEvent(new Event('input',{bubbles:true})); c.value=${JSON.stringify(category)}; c.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#custom-component-submit').click(); })()`);
      await waitFor('组件设置完成', () => win.webContents.executeJavaScript('document.querySelector("#custom-component-mask").hidden'));
    }
    function stored() { return JSON.parse(fs.readFileSync(path.join(workDir, 'components.json'), 'utf8')).components; }
    if (phase === 'save') {
      await select('#one');
      await win.webContents.executeJavaScript('document.querySelector("#btn-save-component").click()');
      await fillDialog('属性入口组件', '业务分类');
      await waitFor('组件持久化', () => fs.existsSync(path.join(workDir, 'components.json')) && stored().length === 1);
      let html = stored()[0].html;
      assert.match(html, /business/); assert.match(html, /data-keep="1"/);
      assert.doesNotMatch(html, /\bdata-pe-[\w-]+\s*=|\bpe-(?:hover|example|inner)\b/, '保存的根及子元素清理编辑器标记');
      await select('#two');
      await view.executeJavaScript(`(function(){var e=document.querySelector('#two'),r=e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+2,clientY:r.top+2,button:2}));})()`);
      await waitFor('右键菜单', () => win.webContents.executeJavaScript('!!document.querySelector("#pe-context-menu [data-action=save-component]") && !document.querySelector("#pe-context-menu").hidden'));
      await win.webContents.executeJavaScript('document.querySelector("#pe-context-menu [data-action=save-component]").click()');
      await fillDialog('右键入口组件', '另一分类');
      await waitFor('第二组件持久化', () => stored().length === 2);
      assert.doesNotMatch(stored()[1].html, /\bdata-pe-[\w-]+\s*=|\bpe-selected\b/);
    } else if (phase === 'restart') {
      await waitFor('重启后组件出现', () => win.webContents.executeJavaScript('document.querySelectorAll("[data-custom-id]").length === 2'));
      const layout = await win.webContents.executeJavaScript(`(function(){
        var library=document.querySelector('.library'), old=library.style.width;
        library.style.width='144px';
        var card=document.querySelector('[data-custom-id]'), grid=card.parentElement;
        var buttons=Array.from(card.querySelectorAll('[data-custom-action]'));
        var result={card:card.getBoundingClientRect().width, grid:grid.getBoundingClientRect().width,
          buttons:buttons.map(function(b){var r=b.getBoundingClientRect(), range=document.createRange(); range.selectNodeContents(b); return {width:r.width,scroll:b.scrollWidth,lines:range.getClientRects().length};})};
        library.style.width=old; return result;
      })()`);
      assert(layout.card >= layout.grid - 1, '窄侧栏中的自定义组件应占满一行');
      assert(layout.buttons.every(button => button.width >= button.scroll && button.lines === 1), '操作按钮文字应完整横向显示');
      await win.webContents.executeJavaScript(`var search=document.querySelector('#component-search'); search.value='业务分类'; search.dispatchEvent(new Event('input',{bubbles:true}));`);
      assert.equal(await win.webContents.executeJavaScript('document.querySelectorAll("[data-custom-id]").length'), 1, '分类可搜索');
      assert.match(await win.webContents.executeJavaScript('document.querySelector("[data-custom-id] .component").title'), /样式来自当前原型/);
      await win.webContents.executeJavaScript('document.querySelector("[data-custom-id] [data-custom-action=rename]").click()');
      await fillDialog('改名后的组件', '业务分类');
      await waitFor('改名持久化', () => stored().some(item => item.name === '改名后的组件'));
      await win.webContents.executeJavaScript(`var search=document.querySelector('#component-search'); search.value='改名后的组件'; search.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-custom-id] .component').click();`);
      await delay(150);
      await view.executeJavaScript(`(function(){var e=document.querySelector('#drop'),r=e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:r.left+12,clientY:r.top+12,button:0}));})()`);
      await waitFor('点击放置自定义组件', () => view.executeJavaScript('!!document.querySelector("#drop [data-pe-insert]")'));
      const token = await win.webContents.executeJavaScript(`(function(){var e=document.querySelector('[data-custom-id] .component'),t=new DataTransfer();e.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:t}));return t.getData('text/plain');})()`);
      assert.match(token, /^PE_COMPONENT:/); await delay(150);
      await view.executeJavaScript(`(function(){var e=document.querySelector('#drop'),r=e.getBoundingClientRect(),t=new DataTransfer();t.setData('text/plain',${JSON.stringify(token)});e.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,clientX:r.right-12,clientY:r.bottom-12,dataTransfer:t}));})()`);
      await waitFor('拖放自定义组件', () => view.executeJavaScript('document.querySelectorAll("#drop [data-pe-insert]").length === 2'));
      await win.webContents.executeJavaScript(`var search=document.querySelector('#component-search'); search.value='右键入口组件'; search.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-custom-id] [data-custom-action=delete]').click();`);
      await waitFor('删除确认', () => win.webContents.executeJavaScript('!document.querySelector("#custom-component-mask").hidden'));
      await win.webContents.executeJavaScript('document.querySelector("#custom-component-submit").click()');
      await waitFor('删除持久化', () => stored().length === 1);
      assert.strictEqual(stored()[0].name, '改名后的组件');
    }
    app.exit(0);
  }).catch(function (error) { console.error(error.stack || error); app.exit(1); });
}
