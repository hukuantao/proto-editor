/* 在禁止原型脚本执行的独立页面中固化补丁。 */
'use strict';
var fs = require('fs');
var path = require('path');
var pathToFileURL = require('url').pathToFileURL;
var app = require('electron').app;

// 从同一运行时提取重放函数，避免静态导出与保存后的语义出现两套实现。
function runtimeFunctions() {
  var source = fs.readFileSync(path.join(__dirname, 'runtime.js'), 'utf8');
  function section(start, end) {
    var first = source.indexOf(start), last = source.indexOf(end, first);
    if (first < 0 || last < 0) throw new Error('无法读取补丁重放逻辑');
    return source.slice(first, last);
  }
  return section('  function q(sel)', '  // 只诊断补丁指向') +
    section('  function setDirectText(', '  function captureInteractionBaseline(') +
    section('  function applyPatch(p)', '  function applyAll(');
}

async function build(options) {
  var BrowserWindow = options.BrowserWindow;
  if (typeof options.html !== 'string' || !Array.isArray(options.patches)) throw new Error('导出数据无效');
  // 使用临时文件避免大原型超过 data URL 的长度限制。
  var userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  var directory = fs.mkdtempSync(path.join(userData, 'static-export-'));
  var temporaryFile = path.join(directory, 'source.html');
  var win = null;
  try {
    fs.writeFileSync(temporaryFile, options.html, { encoding: 'utf8', flag: 'wx' });
    var sourceUrl = pathToFileURL(temporaryFile).href;
    var partition = 'static-export-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    win = new BrowserWindow({ show: false, webPreferences: { javascript: false, nodeIntegration: false, contextIsolation: true, sandbox: true, partition: partition } });
    // 仅允许加载该临时主页面，阻止图片、样式、iframe 等其他请求。
    win.webContents.session.webRequest.onBeforeRequest(function (details, callback) {
      callback({ cancel: details.resourceType !== 'mainFrame' || details.url !== sourceUrl });
    });
    win.webContents.on('will-navigate', function (event) { event.preventDefault(); });
    win.webContents.setWindowOpenHandler(function () { return { action: 'deny' }; });
    await win.loadURL(sourceUrl);
    var payload = JSON.stringify({ patches: options.patches, keepInsertIds: !!options.keepInsertIds, deferAfterFirst: !!options.deferAfterFirst }).replace(/</g, '\\u003c');
    var widgetRuntime = fs.readFileSync(path.join(__dirname, 'widget-runtime.js'), 'utf8');
    var expression = '(' + exportDocument.toString() + ')(' + payload + ', ' + JSON.stringify(runtimeFunctions()) + ', ' + JSON.stringify(widgetRuntime) + ')';
    win.webContents.debugger.attach('1.3');
    var response = await win.webContents.debugger.sendCommand('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails || !response.result || !response.result.value) throw new Error('静态页面固化失败');
    return response.result.value;
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

// 运行在已禁用页面脚本的隔离窗口，只执行编辑器提供的受控代码。
function exportDocument(payload, runtimeSource, widgetRuntime) {
  'use strict';
  var applyPatch = new Function(runtimeSource + '\nreturn applyPatch;')();
  var unresolved = [], deferred = false;
  function count(selector) {
    try { return document.querySelectorAll(selector).length; } catch (e) { return -1; }
  }
  function reason(p) {
    if (!p || typeof p !== 'object') return '补丁格式无效';
    if (p.type === 'interaction') return '交互需要运行时';
    if (['text', 'style', 'attr', 'options', 'delete', 'insert', 'reorder', 'reorder-edge'].indexOf(p.type) < 0) return '不支持的补丁类型';
    var selector = p.type === 'insert' || p.type === 'reorder' || p.type === 'reorder-edge' ? (p.parentSelector || 'body') : p.selector;
    var matches = selector ? count(selector) : 0;
    if (matches < 0) return '选择器无效';
    if (!matches) return '静态标记中找不到目标';
    if (matches > 1) return '静态标记中匹配多个目标';
    if (p.type === 'options') {
      var el = document.querySelector(selector);
      if (el.tagName.toLowerCase() !== 'select' || el.getAttribute('data-pe-kind') !== 'select' || !Array.isArray(p.options) ||
          !Array.prototype.every.call(el.children, function (child) {
            return child.tagName.toLowerCase() === 'option' && !child.children.length && Array.prototype.every.call(child.attributes, function (attr) {
              return ['value', 'selected', 'disabled'].indexOf(attr.name) !== -1;
            });
          })) return '选项结构不支持静态固化';
    }
    if (p.type === 'reorder') {
      var children = document.querySelector(selector).children, order = p.order || [];
      if (order.length !== children.length || !order.every(function (index) { return typeof index === 'number' && !!children[index]; })) return '目标子元素顺序不匹配';
    }
    if (p.type === 'reorder-edge') {
      var parent = document.querySelector(selector);
      if (!Array.isArray(p.selectors) || !p.selectors.length || ['front', 'back'].indexOf(p.edge) < 0 || p.selectors.some(function (item) {
        return count(item) !== 1 || document.querySelector(item).parentElement !== parent;
      })) return '排序目标不匹配';
    }
    return '';
  }
  function visit(p) {
    if (p && p.type === 'batch') {
      if (Array.isArray(p.patches)) p.patches.forEach(visit);
      else unresolved.push({ patch: p, reason: '批量补丁格式无效' });
      return;
    }
    if (deferred) { unresolved.push({ patch: p, reason: '为保持补丁顺序保留运行时' }); return; }
    var why = reason(p);
    if (why) { unresolved.push({ patch: p, reason: why }); deferred = payload.deferAfterFirst; return; }
    try { applyPatch(p); } catch (error) { unresolved.push({ patch: p, reason: '固化失败：' + error.message }); deferred = payload.deferAfterFirst; }
  }
  payload.patches.forEach(visit);
  // 固化内置组件的初始显示状态，监听器只存在于导出窗口。
  new Function(widgetRuntime)();
  var widgetCount = Array.prototype.filter.call(document.querySelectorAll('[data-pe-widget]'), function (el) {
    return el.getAttribute('data-pe-kind') === el.getAttribute('data-pe-widget');
  }).length;
  // 仅清理编辑器覆盖层和临时选择状态，保留原型自身标记。
  ['pe-overlay', 'pe-editbox', 'pe-guides', 'pe-snap-guides', 'pe-selection-box', 'pe-hover-label', 'pe-hover-distance', 'pe-layout-distance', 'pe-layout-grid', 'pe-layout-ruler', 'pe-manual-guides', 'pe-insert-indicator', 'pe-size-label', 'pe-inject-ui'].forEach(function (id) {
    var node = document.getElementById(id); if (node) node.remove();
  });
  document.documentElement.removeAttribute('data-pe-edit-mode');
  Array.prototype.forEach.call(document.querySelectorAll('.pe-hover,.pe-multi-selected'), function (el) {
    el.classList.remove('pe-hover', 'pe-multi-selected');
    if (!el.className) el.removeAttribute('class');
  });
  if (!payload.keepInsertIds) Array.prototype.forEach.call(document.querySelectorAll('[data-pe-insert]'), function (el) { el.removeAttribute('data-pe-insert'); });
  var html = Array.prototype.map.call(document.childNodes, function (node) {
    if (node.nodeType === 10) {
      return '<!DOCTYPE ' + node.name + (node.publicId ? ' PUBLIC "' + node.publicId + '"' : '') +
        (node.systemId ? (node.publicId ? ' ' : ' SYSTEM ') + '"' + node.systemId + '"' : '') + '>';
    }
    if (node.nodeType === 1) return node.outerHTML;
    if (node.nodeType === 8) return '<!--' + node.data + '-->';
    return node.nodeType === 3 ? node.textContent : '';
  }).join('');
  return { html: html, unresolved: unresolved, widgetCount: widgetCount };
}

module.exports = { build: build };
