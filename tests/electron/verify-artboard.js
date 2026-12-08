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
  win.webContents.backgroundThrottling = false;
  await waitFor('编辑器加载', async function () {
    return win.webContents.executeJavaScript('!!document.querySelector("#btn-open")');
  });
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  const guest = await waitFor('原型 webview', function () {
    return webContents.getAllWebContents().find(function (item) {
      return item.getType() === 'webview' && item.getURL().indexOf('peSession=') !== -1;
    });
  });
  guest.backgroundThrottling = false;
  await waitFor('编辑器交互注入', async function () {
    try { return await guest.executeJavaScript('!!document.querySelector("#pe-overlay")'); }
    catch (e) { return false; }
  });
  const hasArtboardSelector = await win.webContents.executeJavaScript('!!document.querySelector("#artboard-size")');
  assert.ok(hasArtboardSelector, '画布工具栏应提供画板尺寸选择器');

  if (app.commandLine.hasSwitch('force-device-scale-factor')) {
    const dpr = await win.webContents.executeJavaScript('devicePixelRatio');
    const forcedDpr = Number(app.commandLine.getSwitchValue('force-device-scale-factor'));
    assert.ok(Math.abs(dpr - forcedDpr) < 0.00001, 'Electron 宿主应运行在指定 DPI');
    await win.webContents.executeJavaScript(`(() => {
      const select = document.querySelector('#artboard-size');
      select.value = 'custom';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const width = document.querySelector('#artboard-width');
      width.value = '1';
      document.querySelector('#artboard-height').value = '251';
      width.dispatchEvent(new Event('change', { bubbles: true }));
      return document.querySelector('webview').getBoundingClientRect().width;
    })()`);
    await delay(500);
    const result = await guest.executeJavaScript(`({
      width: innerWidth, height: innerHeight,
      exact: matchMedia('(width: 1px) and (height: 251px)').matches
    })`);
    assert.deepStrictEqual(result, { width: 1, height: 251, exact: true }, '分数 DPI 的 1×251 固定视口');
    console.log('PASS 1×251 @ ' + Math.round(dpr * 100) + '% DPI');
  }

  for (const preset of [
    { value: '375x812', width: 375, height: 812, left: 24, targetWidth: 120 },
    { value: '1920x1080', width: 1920, height: 1080, left: 100, targetWidth: 300 }
  ]) {
    await win.webContents.executeJavaScript(`(function () {
      document.querySelector('#btn-zoom-reset').click();
      var select = document.querySelector('#artboard-size');
      if (!select) throw new Error('缺少画板尺寸选择器');
      select.value = ${JSON.stringify(preset.value)};
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor('画板尺寸生效 ' + preset.value, async function () {
      // 先读取宿主布局，等待更新的 iframe 尺寸同步到访客。
      await win.webContents.executeJavaScript('document.querySelector("webview").getBoundingClientRect().width');
      return guest.executeJavaScript(`innerWidth === ${preset.width} && innerHeight === ${preset.height}`);
    });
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
        var element = document.querySelector('#target');
        var layout = getComputedStyle(element);
        var target = element.getBoundingClientRect();
        var overlay = document.querySelector('#pe-overlay').getBoundingClientRect();
        var handle = document.querySelector('#pe-overlay .pe-se').getBoundingClientRect();
        return { width: innerWidth, height: innerHeight,
          exactViewport: matchMedia('(width: ${preset.width}px) and (height: ${preset.height}px)').matches,
          layoutLeft: parseFloat(layout.left), layoutWidth: parseFloat(layout.width),
          target: { left: target.left, top: target.top, width: target.width, height: target.height },
          overlay: { left: overlay.left, top: overlay.top, width: overlay.width, height: overlay.height },
          handle: { left: handle.left, top: handle.top, right: handle.right, bottom: handle.bottom },
          display: getComputedStyle(document.querySelector('#pe-overlay')).display };
      })()`);

      assert.strictEqual(host.zoom.trim(), Math.round(zoom * 100) + '%', '工具栏缩放显示');
      assert.ok(Math.abs(host.width - preset.width * zoom) < 1, 'webview 显示宽度 ' + JSON.stringify(host));
      assert.ok(Math.abs(host.height - preset.height * zoom) < 1, 'webview 显示高度 ' + JSON.stringify(host));
      assert.strictEqual(result.width, preset.width, 'guest CSS 视口宽度 ' + JSON.stringify(result));
      assert.strictEqual(result.height, preset.height, 'guest CSS 视口高度 ' + JSON.stringify(result));
      assert.strictEqual(result.exactViewport, true, 'CSS 媒体查询与设计尺寸完全匹配 ' + JSON.stringify(result));
      assert.strictEqual(result.layoutLeft, preset.left, '响应式布局左边距');
      assert.strictEqual(result.layoutWidth, preset.targetWidth, '响应式布局宽度');
      assert.ok(Math.abs(result.target.left - preset.left) < 1 / 64, '渲染后左边距与响应式布局一致');
      assert.ok(Math.abs(result.target.width - preset.targetWidth) < 1 / 64, '渲染后宽度与响应式布局一致');
      assert.strictEqual(result.display, 'block', '应显示选中框');
      for (const axis of ['left', 'top', 'width', 'height']) {
        assert.ok(Math.abs(result.target[axis] - result.overlay[axis]) < 1, '选中框 ' + axis + ' 与元件对齐 ' + JSON.stringify(result));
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
