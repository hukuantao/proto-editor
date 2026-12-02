// 在真实 Electron webview 中验证画板尺寸、响应式断点和选中覆盖层。
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');

const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tempRoot, 'artboard-electron-'));
const prototype = path.join(workDir, 'responsive.html');
fs.copyFileSync(path.join(root, 'tests/fixtures/artboard-responsive.html'), prototype);
app.setPath('userData', workDir);

// 主进程只读写测试目录中的配置，打开文件时使用可重复的样例。
const originalGetPath = app.getPath.bind(app);
app.getPath = function (name) {
  if (name === 'userData' || name === 'documents' || name === 'temp') return workDir;
  return originalGetPath(name);
};
dialog.showOpenDialog = async function () { return { canceled: false, filePaths: [prototype] }; };

function delay(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
async function waitFor(label, getValue) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await getValue();
    if (value) return value;
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}

// 加载真正的主进程、preload、编辑器和访客注入脚本。
require(path.join(root, 'main.js'));

app.whenReady().then(async function () {
  const win = await waitFor('编辑器窗口', function () { return BrowserWindow.getAllWindows()[0]; });
  await waitFor('编辑器加载', async function () {
    return win.webContents.executeJavaScript('!!document.querySelector("#btn-open")');
  });
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  const guest = await waitFor('原型 webview', function () {
    return webContents.getAllWebContents().find(function (item) {
      return item.getType() === 'webview' && item.getURL().indexOf('peSession=') !== -1;
    });
  });
  await waitFor('编辑器交互注入', async function () {
    try { return await guest.executeJavaScript('!!document.querySelector("#pe-overlay")'); }
    catch (e) { return false; }
  });
  const hasArtboardSelector = await win.webContents.executeJavaScript('!!document.querySelector("#artboard-size")');
  assert.ok(hasArtboardSelector, '画布工具栏应提供画板尺寸选择器');

  for (const preset of [
    { value: '375x812', width: 375, height: 812, left: 24, targetWidth: 120 },
    { value: '1920x1080', width: 1920, height: 1080, left: 100, targetWidth: 300 }
  ]) {
    await win.webContents.executeJavaScript(`(function () {
      var select = document.querySelector('#artboard-size');
      if (!select) throw new Error('缺少画板尺寸选择器');
      select.value = ${JSON.stringify(preset.value)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await delay(250);
    await guest.executeJavaScript('document.querySelector("#target").click()');

    for (const zoom of [0.25, 1, 4]) {
      await win.webContents.executeJavaScript(`(async function () {
        document.querySelector('#btn-zoom-reset').click();
        var count = ${zoom === 0.25 ? 15 : zoom === 4 ? 40 : 0};
        var button = document.querySelector(${JSON.stringify(zoom < 1 ? '#btn-zoom-out' : '#btn-zoom-in')});
        for (var i = 0; i < count; i++) button.click();
      })()`);
      await delay(350);
      const host = await win.webContents.executeJavaScript(`(function () {
        var view = document.querySelector('webview').getBoundingClientRect();
        return { width: view.width, height: view.height, zoom: document.querySelector('#btn-zoom-reset').textContent };
      })()`);
      const result = await guest.executeJavaScript(`(function () {
        var target = document.querySelector('#target').getBoundingClientRect();
        var overlay = document.querySelector('#pe-overlay').getBoundingClientRect();
        var handle = document.querySelector('#pe-overlay .pe-se').getBoundingClientRect();
        return { width: innerWidth, height: innerHeight, target: { left: target.left, top: target.top, width: target.width, height: target.height },
          overlay: { left: overlay.left, top: overlay.top, width: overlay.width, height: overlay.height },
          handle: { left: handle.left, top: handle.top, right: handle.right, bottom: handle.bottom },
          display: getComputedStyle(document.querySelector('#pe-overlay')).display };
      })()`);

      assert.strictEqual(host.zoom.trim(), Math.round(zoom * 100) + '%', '工具栏缩放显示');
      assert.ok(Math.abs(host.width - preset.width * zoom) < 1, 'webview 显示宽度 ' + JSON.stringify(host));
      assert.ok(Math.abs(host.height - preset.height * zoom) < 1, 'webview 显示高度 ' + JSON.stringify(host));
      assert.strictEqual(result.width, preset.width, 'guest CSS 视口宽度 ' + JSON.stringify(result));
      assert.strictEqual(result.height, preset.height, 'guest CSS 视口高度 ' + JSON.stringify(result));
      assert.strictEqual(result.target.left, preset.left, '响应式布局左边距');
      assert.strictEqual(result.target.width, preset.targetWidth, '响应式布局宽度');
      assert.strictEqual(result.display, 'block', '应显示选中框');
      for (const axis of ['left', 'top', 'width', 'height']) {
        assert.ok(Math.abs(result.target[axis] - result.overlay[axis]) < 1, '选中框 ' + axis + ' 与元件对齐');
      }
      assert.ok(result.handle.left <= result.target.left + result.target.width && result.handle.right >= result.target.left + result.target.width, '右下缩放手柄水平对齐');
      assert.ok(result.handle.top <= result.target.top + result.target.height && result.handle.bottom >= result.target.top + result.target.height, '右下缩放手柄垂直对齐');
      console.log('PASS ' + preset.value + ' @ ' + Math.round(zoom * 100) + '%，访客宽度 ' + result.width);
    }
  }

  app.exit(0);
}).catch(function (error) {
  console.error('画板 Electron 验证失败：', error && error.stack || error);
  app.exit(1);
});
