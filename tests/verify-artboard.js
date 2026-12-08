'use strict';

var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var wait = function () { return new Promise(function (resolve) { setTimeout(resolve, 20); }); };

(async function () {
  var html = fs.readFileSync('src/index.html', 'utf8');
  var dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://editor.local/' });
  var win = dom.window;
  var doc = win.document;
  var file = 'F:/one.html';
  var guestZoom = 1;
  win.pe = {
    getRuntime: async function () { return {}; },
    openFile: async function () { return { path: file, clean: '<body></body>', patches: [], revision: '1' }; },
    writePreview: async function () { return { ok: true, file: 'F:/preview.html' }; },
    cleanupPreview: function () {}
  };
  win.eval(fs.readFileSync('src/component-library.js', 'utf8'));
  win.eval(fs.readFileSync('src/editor.js', 'utf8'));

  var canvas = doc.getElementById('canvas');
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, value: 960 });
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, value: 540 });
  var view = doc.getElementById('preview');
  var stage = view.parentElement;
  view.executeJavaScript = function () { return Promise.resolve(); };
  view.send = function () {};
  view.setZoomFactor = function (zoom) { guestZoom = zoom; };

  function element(id) {
    var result = doc.getElementById(id);
    assert.ok(result, '缺少画板控件 ' + id);
    return result;
  }
  function change(id, value) {
    var input = element(id);
    input.value = value;
    input.dispatchEvent(new win.Event('change', { bubbles: true }));
  }
  function click(id, count) {
    for (var i = 0; i < (count || 1); i++) element(id).click();
  }
  function actualZoom() {
    var transform = /^scale\(([^)]+)\)$/.exec(view.style.transform);
    assert.ok(transform, '固定画板设置显示缩放');
    return Number(transform[1]);
  }
  function verifySize(width, height) {
    assert.strictEqual(guestZoom, 1, '固定画板的客体缩放保持 100%');
    assert.strictEqual(view.style.width, width + 'px', '客体视口宽度');
    assert.strictEqual(view.style.height, height + 'px', '客体视口高度');
    assert.ok(Math.abs(parseFloat(stage.style.width) - width * actualZoom()) < 0.01, '画板显示宽度');
    assert.ok(Math.abs(parseFloat(stage.style.height) - height * actualZoom()) < 0.01, '画板显示高度');
  }
  async function open() {
    click('btn-open');
    await wait();
    var token = new URL(view.src).searchParams.get('peSession');
    var event = new win.Event('ipc-message');
    event.channel = 'pe-log';
    event.args = ['inject-ready', token];
    view.dispatchEvent(event);
    return token;
  }

  try {
    var token = await open();
    assert.strictEqual(element('artboard-size').value, 'free', '新原型默认使用自由尺寸');
    change('artboard-size', '375x812');
    verifySize(375, 812);

    // 使用工具栏触及缩放上下限，并核对尺寸和缩放同步变化。
    click('btn-zoom-out', 100);
    assert.strictEqual(actualZoom(), 0.25, '缩放下限为 25%');
    verifySize(375, 812);
    click('btn-zoom-in', 100);
    assert.strictEqual(actualZoom(), 4, '缩放上限为 400%');
    verifySize(375, 812);
    click('btn-zoom-reset');
    assert.strictEqual(actualZoom(), 1, '复位为 100%');
    verifySize(375, 812);

    // webview 转发的 Ctrl + 滚轮使用相同缩放入口。
    var zoomEvent = new win.Event('ipc-message');
    zoomEvent.channel = 'pe-zoom';
    zoomEvent.args = ['out', token];
    view.dispatchEvent(zoomEvent);
    assert.ok(actualZoom() < 1, '客体转发的缩小事件应调整缩放');
    verifySize(375, 812);
    click('btn-zoom-reset');

    // 画布平移仍由 left/top 承载，100% 会同时归位。
    click('btn-mode-pan');
    var panLayer = doc.querySelector('.pan-layer');
    panLayer.dispatchEvent(new win.WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -1 }));
    assert.ok(actualZoom() > 1, '平移覆盖层的 Ctrl 滚轮应调整缩放');
    click('btn-zoom-reset');
    panLayer.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 20 }));
    win.dispatchEvent(new win.MouseEvent('mousemove', { clientX: 60, clientY: 50 }));
    win.dispatchEvent(new win.MouseEvent('mouseup'));
    assert.strictEqual(stage.style.left, '50px');
    assert.strictEqual(stage.style.top, '30px');
    click('btn-zoom-reset');
    assert.strictEqual(stage.style.left, '0px');
    assert.strictEqual(stage.style.top, '0px');
    click('btn-mode-edit');

    file = 'F:/two.html';
    await open();
    assert.strictEqual(element('artboard-size').value, 'free', '另一个原型使用独立的默认画板');
    change('artboard-size', '1920x1080');
    verifySize(1920, 1080);
    click('btn-zoom-fit');
    assert.strictEqual(actualZoom(), 0.5, '按可视区适应 1920×1080');
    verifySize(1920, 1080);

    file = 'F:/one.html';
    await open();
    assert.strictEqual(element('artboard-size').value, '375x812', '重新打开时恢复原型的画板');
    verifySize(375, 812);

    change('artboard-size', 'custom');
    change('artboard-width', '800');
    change('artboard-height', '600');
    verifySize(800, 600);
    file = 'F:/two.html';
    await open();
    assert.strictEqual(element('artboard-size').value, '1920x1080', '切回原型恢复另一套设置');
    file = 'F:/one.html';
    await open();
    assert.strictEqual(element('artboard-size').value, 'custom', '重新打开恢复自定义设置');
    assert.strictEqual(element('artboard-width').value, '800');
    assert.strictEqual(element('artboard-height').value, '600');
    verifySize(800, 600);

    // 重建宿主后仅恢复 localStorage，验证跨会话持久化而非仅命中内存缓存。
    var reloaded = new JSDOM(html, { runScripts: 'outside-only', url: 'https://editor.local/' });
    try {
      for (var index = 0; index < win.localStorage.length; index++) {
        var key = win.localStorage.key(index);
        reloaded.window.localStorage.setItem(key, win.localStorage.getItem(key));
      }
      reloaded.window.pe = win.pe;
      reloaded.window.eval(fs.readFileSync('src/component-library.js', 'utf8'));
      reloaded.window.eval(fs.readFileSync('src/editor.js', 'utf8'));
      reloaded.window.document.getElementById('btn-open').click();
      await wait();
      assert.strictEqual(reloaded.window.document.getElementById('artboard-size').value, 'custom', '重新启动后恢复自定义画板');
      assert.strictEqual(reloaded.window.document.getElementById('artboard-width').value, '800');
      assert.strictEqual(reloaded.window.document.getElementById('artboard-height').value, '600');
    } finally {
      reloaded.window.close();
    }

    change('artboard-size', 'free');
    assert.ok(!stage.style.width || stage.style.width === '100%', '自由尺寸恢复占满画布');
    assert.ok(!stage.style.height || stage.style.height === '100%', '自由尺寸恢复占满画布');
    assert.strictEqual(view.style.width, '', '自由尺寸恢复自适应客体宽度');
    assert.strictEqual(view.style.height, '', '自由尺寸恢复自适应客体高度');
    assert.strictEqual(view.style.transform, '', '自由尺寸清除固定画板显示缩放');
    assert.strictEqual(guestZoom, 0.5, '自由尺寸仍使用原生客体缩放');
    console.log('画板尺寸、缩放及按原型路径恢复检查通过');
  } finally {
    win.close();
  }
})().catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
