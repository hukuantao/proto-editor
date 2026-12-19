'use strict';
/* 外观主题：存储优先、系统偏好兜底、切换与按钮文案同步。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const ThemeMode = require('../src/theme-mode');

function memoryStorage(initial) {
  const data = Object.assign({}, initial || {});
  return {
    getItem: function (key) { return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
    setItem: function (key, value) { data[key] = String(value); }
  };
}

{
  const dom = new JSDOM('<button id="btn"><span data-theme-label>深色</span></button>');
  const doc = dom.window.document;
  const storage = memoryStorage();
  const mode = ThemeMode.create({ document: doc, button: doc.getElementById('btn'), storage: storage });
  assert.strictEqual(mode.init(), 'light');
  assert.strictEqual(doc.documentElement.getAttribute('data-theme'), 'light');
  assert.strictEqual(mode.toggle(), 'dark');
  assert.strictEqual(doc.documentElement.getAttribute('data-theme'), 'dark');
  assert.strictEqual(storage.getItem(ThemeMode.KEY), 'dark');
  assert.strictEqual(doc.querySelector('[data-theme-label]').textContent, '浅色');
  assert.strictEqual(doc.getElementById('btn').getAttribute('aria-pressed'), 'true');
  doc.getElementById('btn').click();
  assert.strictEqual(mode.get(), 'light');
  assert.strictEqual(storage.getItem(ThemeMode.KEY), 'light');
}

{
  const dom = new JSDOM('<button id="btn"></button>');
  dom.window.matchMedia = function () { return { matches: true }; };
  const mode = ThemeMode.create({ document: dom.window.document, button: dom.window.document.getElementById('btn'), storage: memoryStorage() });
  assert.strictEqual(mode.init(), 'dark', '无存储时跟随系统深色偏好');
}

{
  const dom = new JSDOM('<button id="btn"></button>');
  const mode = ThemeMode.create({ document: dom.window.document, storage: memoryStorage({ [ThemeMode.KEY]: 'dark' }) });
  assert.strictEqual(mode.init(), 'dark', '存储值优先于系统偏好');
  assert.strictEqual(mode.set('bogus'), 'light', '非法值归一化为 light');
}
console.log('外观主题检查通过');
