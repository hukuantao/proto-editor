/* 验证静态导出不会执行原型脚本，并按补丁顺序处理动态目标。 */
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { app, BrowserWindow } = require('electron');
const tempRoot = path.resolve(__dirname, '../../.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
app.setPath('userData', fs.mkdtempSync(path.join(tempRoot, 'static-export-')));
const exporter = require(path.resolve(__dirname, '../../src/static-export.js'));
app.on('window-all-closed', function () {});
app.whenReady().then(async function () {
  let requests = 0;
  const server = http.createServer(function (request, response) { requests++; response.end('<script>parent.document.body.setAttribute("data-ran","yes")</script>'); });
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  const address = 'http://127.0.0.1:' + server.address().port;
  const html = '<!DOCTYPE html><html><head><script>document.body.innerHTML += "<b id=dynamic>动态</b>";</script></head>' +
    '<body data-test="保留"><img src="' + address + '/image"><iframe src="' + address + '/frame"></iframe><iframe srcdoc="&lt;script&gt;parent.document.body.setAttribute(&amp;quot;data-ran&amp;quot;,&amp;quot;yes&amp;quot;)&lt;/script&gt;"></iframe><div id="host"><button id="target" class="original pe-hover">旧文本</button></div></body></html>';
  const patches = [
    { type: 'text', selector: '#target', value: '新文本' },
    { type: 'insert', id: 'new-button', parentSelector: '#host', index: 1, html: '<button>插入</button>' },
    { type: 'style', selector: '[data-pe-insert="new-button"]', css: { width: '120px' } },
    { type: 'text', selector: '#dynamic', value: '动态修改' },
    { type: 'style', selector: '#target', css: { color: 'red' } }
  ];
  const skip = await exporter.build({ BrowserWindow: BrowserWindow, html: html, patches: patches });
  assert.equal(skip.unresolved.length, 1);
  assert.equal(skip.unresolved[0].patch.selector, '#dynamic');
  assert.match(skip.html, /<button id="target" class="original" style="color: red;">新文本<\/button>/);
  assert.match(skip.html, /style="width: 120px;"/);
  assert.doesNotMatch(skip.html, /data-pe-insert=/);
  assert.match(skip.html, /<script>document\.body\.innerHTML \+= "<b id=dynamic>动态<\/b>";<\/script>/);
  assert.doesNotMatch(skip.html, /<b id="dynamic">/);
  const large = await exporter.build({ BrowserWindow: BrowserWindow, html: '<!doctype html><p id=target>' + '大'.repeat(800000) + '</p>', patches: [{ type: 'text', selector: '#target', value: '已固化' }] });
  assert.match(large.html, />已固化<\/p>/, '超过 2 MB 的原型应可导出');
  assert.equal(fs.readdirSync(app.getPath('userData')).filter(function (name) { return name.startsWith('static-export-'); }).length, 0, '临时原型应在导出后清理');
  const csp = await exporter.build({ BrowserWindow: BrowserWindow, html: '<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src &apos;none&apos;"><p id="target">原文</p>', patches: [{ type: 'text', selector: '#target', value: '新文' }] });
  assert.match(csp.html, />新文<\/p>/, '原型 CSP 不应阻止导出');
  const retained = await exporter.build({ BrowserWindow: BrowserWindow, html: html, patches: patches, keepInsertIds: true, deferAfterFirst: true });
  assert.deepEqual(retained.unresolved.map(function (item) { return item.patch.selector; }), ['#dynamic', '#target']);
  assert.match(retained.html, /data-pe-insert="new-button"/);
  assert.doesNotMatch(retained.html, /color: red/);
  // 重开交付文件，核对正常脚本解析模式与内置表格的初始显示。
  const browser = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  const original = '<!DOCTYPE html><html><head><noscript><link rel="stylesheet" href="fallback.css"></noscript><title>保留标题</title></head>' +
    '<body><noscript><strong>无脚本提示</strong></noscript><main><p>原文</p></main><script>document.body.dataset.ran = "yes";</script></body></html>';
  const table = require('../../src/component-extra.js').find(function (item) { return item.name === '表格'; });
  const output = await exporter.build({ BrowserWindow: BrowserWindow, html: original, patches: [
    { type: 'text', selector: 'body > main:nth-child(2) > p', value: '新文' },
    { type: 'insert', id: 'inserted-table', parentSelector: 'main', index: 1, html: table.html }
  ] });
  assert.equal(output.widgetCount, 1, '提示内置组件的静态交互限制');
  const outputFile = path.join(app.getPath('userData'), 'exported.html');
  fs.writeFileSync(outputFile, output.html, 'utf8');
  await browser.loadFile(outputFile);
  const view = await browser.webContents.executeJavaScript(`({
    title: document.title,
    fallback: document.head.querySelector('noscript').textContent,
    paragraph: document.querySelector('main > p').textContent,
    ran: document.body.dataset.ran,
    visibleRows: document.querySelectorAll('tr[data-pe-row]:not([hidden])').length,
    prevDisabled: document.querySelector('[data-pe-action="page-prev"]').disabled,
    patchRuntime: !!window.__PROTO_EDITOR_PATCHES__,
    widgetRuntime: !!window.__PE_WIDGET_RUNTIME_READY__
  })`);
  browser.destroy();
  assert.deepStrictEqual(view, { title: '保留标题', fallback: '<link rel="stylesheet" href="fallback.css">', paragraph: '新文',
    ran: 'yes', visibleRows: 2, prevDisabled: true, patchRuntime: false, widgetRuntime: false });
  await new Promise(function (resolve) { setTimeout(resolve, 300); });
  assert.equal(requests, 0, '导出过程不请求远程图片或 iframe');
  assert.doesNotMatch(retained.html, /data-ran="yes"/);
  await new Promise(function (resolve) { server.close(resolve); });
  console.log('静态固化、脚本隔离、动态补丁与顺序检查通过');
  app.exit(0);
}).catch(function (error) { console.error(error.stack || error); app.exit(1); });
