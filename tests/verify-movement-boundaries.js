/* 验证无法安全位移的元件会被拒绝，行内祖先不会错误影响坐标换算。 */
'use strict';

var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var inject = fs.readFileSync('src/inject.js', 'utf8');
var failures = [];

function run(name, test) {
  try { test(); console.log('PASS ' + name); }
  catch (error) { failures.push(name + '：' + error.message); }
}

function createPage(body) {
  var dom = new JSDOM('<!doctype html><html><head></head><body>' + body + '</body></html>', {
    runScripts: 'outside-only', pretendToBeVisual: true
  });
  var win = dom.window, doc = win.document, messages = [], receive;
  win.require = function () { return { ipcRenderer: {
    on: function (_, callback) { receive = callback; },
    sendToHost: function () { messages.push(Array.from(arguments)); }
  } }; };
  win.eval(inject);
  doc.dispatchEvent(new win.Event('DOMContentLoaded'));
  return { dom: dom, win: win, doc: doc, messages: messages, send: function (command) { receive(null, command); } };
}

function mouse(page, node, type, x, y) {
  node.dispatchEvent(new page.win.MouseEvent(type, {
    bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y
  }));
}
function patches(page) { return page.messages.filter(function (entry) { return entry[0] === 'pe-patch'; }); }
function hasWarning(page) { return page.messages.some(function (entry) { return entry[0] === 'pe-status' && /无法|不支持/.test(String(entry[1])); }); }

[
  ['普通非替换行内元素', '<span id="item" style="display:inline">文字</span>'],
  ['SVG 元素', '<svg xmlns="http://www.w3.org/2000/svg"><rect id="item" width="30" height="20"></rect></svg>']
].forEach(function (fixture) {
  ['方向键微调', '鼠标拖动', '面板设置', '对齐', '复制粘贴'].forEach(function (action) {
    run(fixture[0] + '的' + action, function () {
      var page = createPage(fixture[1]);
      try {
        var item = page.doc.getElementById('item');
        item.getBoundingClientRect = function () { return { left: 20, top: 20, right: 50, bottom: 40, width: 30, height: 20 }; };
        page.send({ cmd: 'layer-select', selector: '#item' });
        assert.ok(page.messages.some(function (entry) { return entry[0] === 'pe-select' && entry[1] && entry[1].selector === '#item'; }), '应先选中目标');
        page.messages.length = 0;
        if (action === '方向键微调') {
          page.doc.dispatchEvent(new page.win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
        } else if (action === '鼠标拖动') {
          mouse(page, item, 'mousedown', 10, 10);
          mouse(page, page.doc, 'mousemove', 30, 25);
          mouse(page, page.doc, 'mouseup', 30, 25);
        } else if (action === '面板设置') {
          page.send({ cmd: 'applyPosition', selector: '#item', axis: 'x', value: 20, liveRequest: 'boundary' });
          assert.ok(page.messages.some(function (entry) { return entry[0] === 'pe-live-failed' && entry[1] === 'boundary'; }), '面板必须收到失败回执');
        } else if (action === '对齐') {
          page.send({ cmd: 'align', direction: 'left' });
        } else {
          page.send({ cmd: 'copy' });
          page.send({ cmd: 'paste' });
        }
        assert.strictEqual(patches(page).length, 0, '不得生成位移补丁');
        assert.strictEqual(item.style.getPropertyValue('translate'), '', '不得写入无效位移');
        assert.ok(hasWarning(page), '应明确提示无法位移');
      } finally { page.dom.window.close(); }
    });
  });
});

run('行内祖先无效的缩放不影响子元件微调', function () {
  var page = createPage('<span id="parent" style="display:inline;transform:scale(2);scale:2"><button id="item">按钮</button></span>');
  try {
    var parent = page.doc.getElementById('parent'), item = page.doc.getElementById('item');
    var getStyle = page.win.getComputedStyle.bind(page.win);
    // jsdom 不计算 matrix，模拟浏览器提供的祖先计算样式。
    page.win.getComputedStyle = function (element) {
      var computed = getStyle(element);
      if (element !== parent) return computed;
      return new Proxy(computed, { get: function (target, key) {
        if (key === 'transform') return 'matrix(2, 0, 0, 2, 0, 0)';
        if (key === 'scale') return '2';
        return target[key];
      } });
    };
    page.send({ cmd: 'layer-select', selector: '#item' });
    page.messages.length = 0;
    page.doc.dispatchEvent(new page.win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'ArrowRight' }));
    var emitted = patches(page);
    assert.strictEqual(emitted.length, 1, '子元件应生成一次微调补丁');
    assert.match(emitted[0][1].css.translate, /^1px(?: 0px)?$/, '视口向右移动 1px 应保持 1px');
  } finally { page.dom.window.close(); }
});

if (failures.length) {
  failures.forEach(function (failure) { console.error('FAIL ' + failure); });
  process.exitCode = 1;
} else {
  console.log('位移边界检查通过');
}
