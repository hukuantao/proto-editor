/* 真实 Electron 验证布局放置、自由定位和旧插入补丁重放。 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, dialog, webContents } = require('electron');
const root = path.resolve(__dirname, '../..');
const tempRoot = path.join(root, '.tmp');
fs.mkdirSync(tempRoot, { recursive: true });
const workDir = fs.mkdtempSync(path.join(tempRoot, 'placement-electron-'));
const prototype = path.join(workDir, 'prototype.html');
fs.copyFileSync(path.join(root, 'tests/fixtures/placement.html'), prototype);
app.setPath('userData', workDir);
const getPath = app.getPath.bind(app);
app.getPath = name => ['userData', 'documents', 'temp'].includes(name) ? workDir : getPath(name);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [prototype] });

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(label, predicate) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try { if (await predicate()) return; } catch (e) { /* 页面导航期间重试。 */ }
    await delay(100);
  }
  throw new Error('等待超时：' + label);
}

require(path.join(root, 'main.js'));
app.whenReady().then(async () => {
  let win, guest;
  await waitFor('编辑器窗口', () => { win = BrowserWindow.getAllWindows()[0]; return !!win; });
  await waitFor('组件库', () => win.webContents.executeJavaScript('!!document.querySelector(".component")'));
  await win.webContents.executeJavaScript('document.querySelector("#btn-open").click()');
  await waitFor('预览 webview', () => {
    guest = webContents.getAllWebContents().find(item => item.getType() === 'webview' && item.getURL().includes('peSession='));
    return !!guest;
  });
  await waitFor('预览可编辑', async () => {
    return await win.webContents.executeJavaScript('document.querySelector("webview").style.pointerEvents !== "none"') &&
      await guest.executeJavaScript('!!document.querySelector("#pe-overlay")');
  });

  const hasSwitch = await win.webContents.executeJavaScript('!!document.querySelector("#placement-free")');
  assert.ok(hasSwitch, '组件库顶部必须提供自由定位开关');
  assert.strictEqual(await win.webContents.executeJavaScript('document.querySelector("#placement-free").checked'), false, '默认跟随布局');

  // 点击放置在 input 上，实际插入应落入其可容纳子元素的父容器。
  await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.component')).find(function (item) { return item.textContent === '主按钮'; }).click()`);
  await delay(150);
  await guest.executeJavaScript(`(function () {
    var r = document.querySelector('#click-input').getBoundingClientRect(), x = r.left + 8, y = r.top + 8;
    document.elementFromPoint(x, y).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
  })()`);
  await waitFor('点击布局插入', () => guest.executeJavaScript('!!document.querySelector("#click-target > [data-pe-insert]")'));
  const clickedId = await guest.executeJavaScript('document.querySelector("#click-target > [data-pe-insert]").getAttribute("data-pe-insert")');
  assert.ok(clickedId, '点击放置的组件要有稳定标识');

  // 从宿主组件库取得真实拖动令牌，在 guest 中重放浏览器的拖动事件。
  const tokenData = await win.webContents.executeJavaScript(`(function () {
    var button = Array.from(document.querySelectorAll('.component')).find(function (item) { return item.textContent === '主按钮'; });
    var transfer = new DataTransfer();
    button.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    return transfer.getData('text/plain');
  })()`);
  assert.match(tokenData, /^PE_COMPONENT:/, '组件库应登记拖放令牌');
  await delay(150);
  const gap = await guest.executeJavaScript(`(function () {
    var a = document.querySelector('#first').getBoundingClientRect();
    var b = document.querySelector('#second').getBoundingClientRect();
    return { x: (a.right + b.left) / 2, y: (a.top + a.bottom) / 2 };
  })()`);
  await guest.executeJavaScript(`(function () {
    var transfer = new DataTransfer(); transfer.setData('text/plain', ${JSON.stringify(tokenData)});
    var options = { bubbles: true, cancelable: true, clientX: ${gap.x}, clientY: ${gap.y}, dataTransfer: transfer };
    var target = document.elementFromPoint(${gap.x}, ${gap.y});
    target.dispatchEvent(new DragEvent('dragover', options));
  })()`);
  const indicator = await guest.executeJavaScript(`(function () {
    var all = Array.from(document.querySelectorAll('[id^="pe-"]'));
    return all.some(function (el) { return /insert|placement|indicator/.test(el.id) && getComputedStyle(el).display !== 'none'; });
  })()`);
  assert.ok(indicator, '拖动时应显示插入指示线');
  await guest.executeJavaScript(`(function () {
    var transfer = new DataTransfer(); transfer.setData('text/plain', ${JSON.stringify(tokenData)});
    var target = document.elementFromPoint(${gap.x}, ${gap.y});
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: ${gap.x}, clientY: ${gap.y}, dataTransfer: transfer }));
  })()`);
  await waitFor('布局插入', () => guest.executeJavaScript('document.querySelector("#row > [data-pe-insert]") !== null'));
  const flow = await guest.executeJavaScript(`(function () {
    var row = document.querySelector('#row');
    var node = row.querySelector('[data-pe-insert]');
    return { order: Array.from(row.children).map(function (item) { return item.id || item.getAttribute('data-pe-insert'); }),
      id: node.getAttribute('data-pe-insert'), position: node.style.position };
  })()`);
  assert.deepStrictEqual(flow.order, ['first', flow.id, 'second'], '横向 flex 两项中间插入');
  assert.notStrictEqual(flow.position, 'absolute', '布局放置不应使用绝对定位');

  // 点击放置命中不允许子元素的 img，选择其父容器后回退到定位卡片。
  await win.webContents.executeJavaScript(`(function () {
    var toggle = document.querySelector('#placement-free'); toggle.checked = true; toggle.dispatchEvent(new Event('change', { bubbles: true }));
    Array.from(document.querySelectorAll('.component')).find(function (item) { return item.textContent === '次按钮'; }).click();
  })()`);
  await delay(150);
  const click = await guest.executeJavaScript(`(function () { var r = document.querySelector('#void').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await guest.executeJavaScript(`(function () {
    var x = ${click.x}, y = ${click.y}, target = document.elementFromPoint(x, y);
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
  })()`);
  await waitFor('自由定位插入', () => guest.executeJavaScript('!!document.querySelector("#card > [data-pe-insert]")'));
  const positioned = await guest.executeJavaScript(`(function () {
    var card = document.querySelector('#card'); var node = card.querySelector(':scope > [data-pe-insert]');
    var before = node.getBoundingClientRect(); var cardBefore = card.getBoundingClientRect();
    card.style.transform = 'translate(35px, 20px)';
    var after = node.getBoundingClientRect(); var cardAfter = card.getBoundingClientRect();
    return { id: node.getAttribute('data-pe-insert'), position: node.style.position,
      relativeX: before.left - cardBefore.left, relativeY: before.top - cardBefore.top, left: before.left, top: before.top,
      dx: after.left - before.left, dy: after.top - before.top,
      relativeAfterX: after.left - cardAfter.left, relativeAfterY: after.top - cardAfter.top,
      staticPosition: document.querySelector('#static-child').style.position };
  })()`);
  assert.strictEqual(positioned.position, 'absolute');
  assert.ok(Math.abs(positioned.left - click.x) < 1 && Math.abs(positioned.top - click.y) < 1, '自由定位应落在点击坐标');
  assert.strictEqual(positioned.staticPosition, '', '不得修改 static 容器的 position');
  assert.ok(Math.abs(positioned.dx - 35) < 0.1 && Math.abs(positioned.dy - 20) < 0.1, '组件跟随卡片移动');
  assert.ok(Math.abs(positioned.relativeAfterX - positioned.relativeX) < 0.1 && Math.abs(positioned.relativeAfterY - positioned.relativeY) < 0.1, '组件在卡片内位置不变');
  assert.match(await win.webContents.executeJavaScript('document.querySelector("#status").textContent'), /定位|容器|祖先/, '回退定位祖先应提示');

  await win.webContents.executeJavaScript('document.querySelector("#btn-save").click()');
  await waitFor('保存原型', () => fs.readFileSync(prototype, 'utf8').includes('PROTO_EDITOR_PATCH_START'));
  const saved = fs.readFileSync(prototype, 'utf8');
  const patches = JSON.parse(saved.match(/window\.__PROTO_EDITOR_PATCHES__=([\s\S]*?);<\/script>/)[1]);
  const inserted = patches.filter(item => item.type === 'insert');
  assert.ok(inserted.some(item => item.id === clickedId && item.parentSelector === '#click-target'), '点击放置补丁记录实际父容器');
  assert.ok(inserted.some(item => item.id === flow.id && item.parentSelector === '#row'), '布局补丁记录目标容器');
  assert.ok(inserted.some(item => item.id === positioned.id && item.parentSelector === '#card'), '自由定位补丁记录定位祖先');
  const preview = new BrowserWindow({ show: false });
  await preview.loadFile(prototype);
  await waitFor('保存后补丁重放', () => preview.webContents.executeJavaScript(`!!document.querySelector('#row [data-pe-insert="${flow.id}"]') && !!document.querySelector('#card [data-pe-insert="${positioned.id}"]')`));
  const replay = await preview.webContents.executeJavaScript(`(function () {
    var row = document.querySelector('#row');
    var node = document.querySelector('[data-pe-insert="${positioned.id}"]');
    var card = document.querySelector('#card'); var r = node.getBoundingClientRect(), p = card.getBoundingClientRect();
    return { order: Array.from(row.children).map(function (item) { return item.id || item.getAttribute('data-pe-insert'); }), x: r.left - p.left, y: r.top - p.top };
  })()`);
  assert.deepStrictEqual(replay.order, flow.order, '重开后保持布局插入顺序');
  assert.ok(Math.abs(replay.x - positioned.relativeX) < 0.1 && Math.abs(replay.y - positioned.relativeY) < 0.1, '重开后保持自由定位');

  // 旧 insert 补丁中没有任何新增字段，仍可由现有 runtime 重放。
  const oldFile = path.join(workDir, 'legacy.html');
  const oldPatch = [{ id: 'legacy-old', type: 'insert', parentSelector: '#row', index: 1, html: '<button>旧组件</button>' }];
  const runtime = fs.readFileSync(path.join(root, 'src/runtime.js'), 'utf8');
  fs.writeFileSync(oldFile, fs.readFileSync(path.join(root, 'tests/fixtures/placement.html'), 'utf8').replace('</body>', '<script>window.__PROTO_EDITOR_PATCHES__=' + JSON.stringify(oldPatch) + ';</script><script>' + runtime + '</script></body>'));
  const oldPreview = new BrowserWindow({ show: false });
  await oldPreview.loadFile(oldFile);
  await waitFor('旧补丁重放', () => oldPreview.webContents.executeJavaScript('!!document.querySelector("#row > [data-pe-insert=legacy-old]")'));
  assert.strictEqual(await oldPreview.webContents.executeJavaScript('document.querySelector("#row > [data-pe-insert=legacy-old]").textContent'), '旧组件');
  console.log('真实 Electron 布局插入、自由定位、保存重放及旧补丁验证通过');
  app.exit(0);
}).catch(error => {
  console.error('组件放置 Electron 验证失败：', error && error.stack || error);
  app.exit(1);
});
