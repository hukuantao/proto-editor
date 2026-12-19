'use strict';
/*
 * 更新对话框：发布说明 Markdown 子集渲染、版本对比、确认/取消、下载进度与错误重试。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const UpdateDialog = require('../src/update-dialog');
const root = path.join(__dirname, '..');

// 1. 发布说明渲染：标题、列表、段落、行内加粗与代码，不残留原始标记。
{
  const dom = new JSDOM('<div id="notes"></div>');
  const notes = dom.window.document.getElementById('notes');
  UpdateDialog.renderNotes(notes, '画布编辑体验与 AI 交互优化。\n\n### 画布编辑\n- 拖拽中按 **Esc** 或右键取消并还原\n- 新增「缩放到选区」按钮\n\n使用 `Enter` 提交。\n第二行继续。');
  assert.strictEqual(notes.querySelectorAll('h4').length, 1);
  assert.strictEqual(notes.querySelector('h4').textContent, '画布编辑');
  assert.strictEqual(notes.querySelectorAll('ul li').length, 2);
  assert.strictEqual(notes.querySelector('ul li strong').textContent, 'Esc');
  assert.strictEqual(notes.querySelectorAll('code').length, 1);
  assert.ok(notes.textContent.includes('第二行继续。'));
  assert.ok(!notes.textContent.includes('###'));
  assert.ok(!notes.textContent.includes('- 拖拽'));
}

// 2. 远端文本不当作 HTML 注入。
{
  const dom = new JSDOM('<div id="notes"></div>');
  const notes = dom.window.document.getElementById('notes');
  UpdateDialog.renderNotes(notes, '- <img src=x onerror=alert(1)>\n<script>alert(2)</script>');
  assert.strictEqual(notes.querySelector('img'), null);
  assert.strictEqual(notes.querySelector('script'), null);
  assert.ok(notes.textContent.includes('<img src=x onerror=alert(1)>'));
}

// 3. 对话框：版本对比、确认安装、Esc 关闭并恢复焦点。
{
  const dom = new JSDOM('<button id="chip">v0.2.0</button>');
  const doc = dom.window.document, win = dom.window;
  const chip = doc.getElementById('chip');
  chip.focus();
  const dialog = UpdateDialog.create({ document: doc });
  const calls = { install: 0, openPage: 0 };
  const info = {
    current: '0.2.0', latest: '0.3.0', canInstall: true,
    notes: '### 画布编辑\n- 拖拽中按 Esc 取消\n- 新增「缩放到选区」按钮',
    url: 'https://github.com/hukuantao/proto-editor/releases/tag/v0.3.0',
    publishedAt: '2026-12-19T02:22:00Z',
    asset: { name: 'ProtoEditor-Setup-0.3.0-x64.exe', size: 122315204 }
  };
  dialog.open(info, { onInstall: () => { calls.install++; }, onOpenPage: () => { calls.openPage++; } });
  assert.strictEqual(dialog.isOpen(), true);
  const mask = doc.getElementById('update-mask');
  assert.ok(mask, '应创建更新对话框遮罩');
  assert.strictEqual(mask.querySelector('#update-title').textContent, '发现新版本');
  assert.strictEqual(mask.querySelector('.update-version.is-current').textContent, 'v0.2.0');
  assert.strictEqual(mask.querySelector('.update-version.is-latest').textContent, 'v0.3.0');
  assert.strictEqual(mask.querySelectorAll('.update-notes h4').length, 1);
  assert.strictEqual(mask.querySelectorAll('.update-notes li').length, 2);
  assert.ok(mask.querySelector('.update-meta').textContent.includes('安装包 116.6 MB'));
  assert.ok(mask.querySelector('.update-meta').textContent.includes('2026-12-19'));
  const primary = mask.querySelector('#update-confirm');
  assert.strictEqual(primary.textContent, '立即下载并安装');
  assert.strictEqual(doc.activeElement, primary, '打开后焦点应落在主按钮');
  primary.click();
  assert.strictEqual(calls.install, 1);
  assert.strictEqual(calls.openPage, 0);
  mask.querySelector('.update-link').click();
  assert.strictEqual(calls.openPage, 1);

  // 下载中：禁用主按钮并显示进度条。
  dialog.setDownloading(true);
  assert.strictEqual(primary.disabled, true);
  assert.strictEqual(primary.textContent, '正在下载…');
  assert.strictEqual(mask.querySelector('#update-later').textContent, '后台下载');
  assert.strictEqual(mask.querySelector('.update-progress').hidden, false);
  dialog.setProgress(61, 122);
  assert.strictEqual(primary.textContent, '正在下载 50%');
  assert.strictEqual(mask.querySelector('.update-progress-fill').style.width, '50%');
  assert.strictEqual(mask.querySelector('.update-progress').getAttribute('aria-valuenow'), '50');
  assert.ok(mask.querySelector('.update-msg').textContent.includes('50%'));

  // 失败：恢复可点击并提供重试。
  dialog.setError('更新下载失败：网络中断');
  assert.strictEqual(primary.disabled, false);
  assert.strictEqual(primary.textContent, '重试下载');
  assert.ok(mask.querySelector('.update-msg').classList.contains('error'));
  primary.click();
  assert.strictEqual(calls.install, 2);

  // Esc 关闭并恢复焦点。
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(dialog.isOpen(), false);
  assert.strictEqual(doc.getElementById('update-mask'), null);
  assert.strictEqual(doc.activeElement, chip);
}

// 4. 无安装包时主按钮变为前往发布页。
{
  const dom = new JSDOM('<body></body>');
  const doc = dom.window.document;
  const dialog = UpdateDialog.create({ document: doc });
  const calls = { install: 0, openPage: 0 };
  dialog.open({ current: '0.2.0', latest: '0.3.0', canInstall: false, notes: '' }, {
    onInstall: () => { calls.install++; },
    onOpenPage: () => { calls.openPage++; }
  });
  const primary = doc.getElementById('update-confirm');
  assert.strictEqual(primary.textContent, '前往发布页下载');
  assert.ok(doc.querySelector('.update-notes').textContent.includes('本次更新包含若干修复与体验改进。'));
  primary.click();
  assert.strictEqual(calls.install, 0);
  assert.strictEqual(calls.openPage, 1);
  dialog.close();
}

// 5. 渲染层接线：加载新模块、不再用原生 confirm 展示更新说明。
{
  const html = fs.readFileSync(path.join(root, 'src', 'index.html'), 'utf8');
  const editorSource = fs.readFileSync(path.join(root, 'src', 'editor.js'), 'utf8');
  const controlsSource = fs.readFileSync(path.join(root, 'src', 'update-controls.js'), 'utf8');
  assert.ok(html.includes('<script src="update-dialog.js"></script>'), 'index.html 应加载更新对话框模块');
  assert.ok(html.includes('<script src="update-controls.js"></script>'), 'index.html 应加载更新控制模块');
  assert.ok(html.indexOf('<script src="update-dialog.js">') < html.indexOf('<script src="update-controls.js">'), '更新对话框应在更新控制之前加载');
  assert.ok(html.indexOf('<script src="update-controls.js">') < html.indexOf('<script src="editor.js">'), '更新控制应在 editor.js 之前加载');
  assert.ok(editorSource.includes('PEUpdateControls'), 'editor.js 应使用 PEUpdateControls');
  assert.ok(controlsSource.includes('PEUpdateDialog'), '更新控制模块应使用 PEUpdateDialog');
  assert.ok(controlsSource.includes('openUpdateDialog(result)'), '检查到新版本应打开更新对话框');
  assert.ok(controlsSource.includes('updateDialog.setProgress'), '下载进度应同步到对话框');
  assert.ok(controlsSource.includes('updateDialog.setError'), '下载失败应展示在对话框内');
  const checkBlock = controlsSource.slice(controlsSource.indexOf('function checkForUpdate()'), controlsSource.indexOf('function initVersionUi()'));
  assert.ok(!checkBlock.includes('window.confirm'), '检查更新流程不应再走原生确认框');
  assert.ok(controlsSource.includes('if (!updateDialog)'), '模块未加载时应保留原生确认框兜底');
}

console.log('更新对话框检查通过');
