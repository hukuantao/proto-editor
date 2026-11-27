/* 真实 Electron 验证原型 translate 的优先级、拖动与保存重放。 */
'use strict';

var assert = require('assert/strict');
var fs = require('fs');
var path = require('path');
var electron = require('electron');
var app = electron.app;
var root = path.resolve(__dirname, '../..');
var tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
var workDir = fs.mkdtempSync(path.join(tempRoot, 'translate-priority-'));
var prototype = path.join(workDir, 'prototype.html');

// 两个元素的可见初始位移相同，其中一个的内联声明被样式表覆盖。
fs.writeFileSync(prototype, `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
body { margin: 0; }
.sample { position: absolute; left: 40px; width: 100px; height: 40px; transform: translateX(5px); }
#forced { top: 50px; translate: 12px 4px !important; }
#normal { top: 200px; translate: 12px 4px; }
</style></head><body>
<button id="forced" class="sample" style="translate: 90px 8px">优先级测试</button>
<button id="normal" class="sample">普通位移测试</button>
</body></html>`);
app.setPath('userData', workDir);
var originalGetPath = app.getPath.bind(app);
app.getPath = function (name) {
  return ['userData', 'documents', 'temp'].includes(name) ? workDir : originalGetPath(name);
};
electron.dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };

async function waitFor(label, read) {
  for (var attempt = 0; attempt < 100; attempt++) {
    var result = await read();
    if (result) return result;
    await new Promise(function (resolve) { setTimeout(resolve, 100); });
  }
  throw new Error('等待超时：' + label);
}

function readElement(contents, id) {
  return contents.executeJavaScript(`(function () {
    var element = document.getElementById(${JSON.stringify(id)});
    var rect = element.getBoundingClientRect();
    return {
      x: rect.x,
      y: rect.y,
      priority: element.style.getPropertyPriority('translate'),
      inlineTranslate: element.style.translate,
      transform: getComputedStyle(element).transform
    };
  })()`);
}

function dragElement(guest, id) {
  return guest.executeJavaScript(`(function () {
    var element = document.getElementById(${JSON.stringify(id)});
    var rect = element.getBoundingClientRect();
    var x = rect.x + 20;
    var y = rect.y + 20;
    function mouse(target, type, dx, dy) {
      target.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, clientX: x + dx, clientY: y + dy
      }));
    }
    mouse(element, 'click', 0, 0);
    mouse(element, 'mousedown', 0, 0);
    mouse(document, 'mousemove', 23, 17);
    mouse(document, 'mouseup', 23, 17);
  })()`);
}

require(path.join(root, 'main.js'));
app.whenReady().then(async function () {
  var win = await waitFor('编辑器窗口', function () { return electron.BrowserWindow.getAllWindows()[0]; });
  await waitFor('编辑器加载', function () {
    return win.webContents.executeJavaScript('!!document.querySelector("#btn-open")');
  });
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  var guest = await waitFor('原型 webview', function () {
    return electron.webContents.getAllWebContents().find(function (contents) {
      return contents.getType() === 'webview' && contents.getURL().includes('peSession=');
    });
  });
  await waitFor('访客注入', async function () {
    try { return await guest.executeJavaScript('!!document.querySelector("#pe-overlay")'); }
    catch (error) { return false; }
  });
  await win.webContents.executeJavaScript('document.querySelector("#snap-enabled").click()');

  var forcedBefore = await readElement(guest, 'forced');
  var normalBefore = await readElement(guest, 'normal');
  assert.equal(forcedBefore.inlineTranslate, '90px 8px', '夹具应保留被覆盖的内联位移');
  assert.equal(forcedBefore.x, 57, '样式表的实际位移应为 12px');

  await dragElement(guest, 'forced');
  var forcedAfter = await readElement(guest, 'forced');
  assert.equal(forcedAfter.x - forcedBefore.x, 23, '被覆盖的内联位移应按可见位置拖动');
  assert.equal(forcedAfter.y - forcedBefore.y, 17, '被覆盖的内联位移在纵向也应按可见位置拖动');
  assert.equal(forcedAfter.priority, 'important', '仅 translate 需要提升层叠优先级');
  assert.equal(forcedAfter.transform, forcedBefore.transform, '提高位移优先级应保留原型 transform');

  await dragElement(guest, 'normal');
  var normalAfter = await readElement(guest, 'normal');
  assert.equal(normalAfter.x - normalBefore.x, 23, '普通位移应沿横向生效');
  assert.equal(normalAfter.y - normalBefore.y, 17, '普通位移应沿纵向生效');
  assert.equal(normalAfter.priority, '', '普通位移使用普通内联优先级');
  await waitFor('编辑器收到第二次拖动', function () {
    return win.webContents.executeJavaScript('Number(document.querySelector("#prop-top").value) === 221');
  });
  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存补丁', function () {
    return fs.readFileSync(prototype, 'utf8').includes('PROTO_EDITOR_PATCH_START');
  });

  // 在独立窗口中运行保存文件里的补丁运行时，比较重放后的实际坐标和优先级。
  var preview = new electron.BrowserWindow({ show: false });
  await preview.loadFile(prototype);
  await waitFor('保存的补丁完成重放', async function () {
    var replayed = await readElement(preview.webContents, 'normal');
    return replayed.inlineTranslate === normalAfter.inlineTranslate;
  });
  assert.deepEqual(await readElement(preview.webContents, 'forced'), forcedAfter, '高优先级位移应完整重放');
  assert.deepEqual(await readElement(preview.webContents, 'normal'), normalAfter, '普通优先级位移应完整重放');
  console.log('真实 Electron translate 优先级与保存重放验证通过');
  app.exit(0);
}).catch(function (error) {
  console.error('translate 优先级验证失败：', error.stack);
  app.exit(1);
});
