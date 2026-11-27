/* 保存前的压缩必须保留原始补丁在真实重放运行时中的最终效果。 */
'use strict';

var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var compress = require('../src/patch-compression.js').compress;
var runtime = fs.readFileSync('src/runtime.js', 'utf8');
var html = '<!doctype html><body><div id="item" style="color:blue; margin:1px; width:12px"></div><div id="other" data-pe-insert="p-1"></div></body>';

function replay(patches) {
  var dom = new JSDOM(html, { runScripts: 'outside-only' });
  dom.window.__PE_NO_OBSERVER__ = true;
  dom.window.__PE_PATCHES__ = patches;
  dom.window.eval(runtime);
  dom.window.document.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
  var result = dom.window.document.body.innerHTML;
  dom.window.close();
  return result;
}

var page = new JSDOM(html);
var document = page.window.document;
function check(patches, expectedLength, label) {
  var before = JSON.stringify(patches);
  var result = compress(patches, document);
  assert.strictEqual(replay(result), replay(patches), label + ' 的重放结果');
  assert.strictEqual(result.length, expectedLength, label + ' 的数量');
  assert.strictEqual(JSON.stringify(patches), before, label + ' 不得修改原补丁');
}

check([
  { type: 'style', selector: '#item', css: { color: 'red' } },
  { type: 'style', selector: '#item', css: { color: 'green' } },
  { type: 'style', selector: '#item', css: { color: 'purple' } }
], 1, '连续更新同一属性');
check([
  { type: 'style', selector: '#item', css: { translate: '1px 2px' } },
  { type: 'style', selector: '#item', css: { translate: '3px 4px' } }
], 1, '连续微调后的位移');
check([
  { type: 'style', selector: '[data-pe-insert="p-1"]', css: { color: 'red' } },
  { type: 'style', selector: '[data-pe-insert="p-1"]', css: { color: 'green' } }
], 1, '插入元件的稳定锚点');
check([
  { type: 'style', selector: 'body', css: { color: 'red' } },
  { type: 'style', selector: 'body', css: { color: 'green' } }
], 1, '画布根元素');
check([
  { type: 'style', selector: '#item', css: { color: 'red', width: '3px' } },
  { type: 'style', selector: '#item', css: { color: 'green' } }
], 2, '多属性补丁保留其他属性');
check([
  { type: 'style', selector: '#other', css: { color: 'red' } },
  { type: 'style', selector: '#other', css: { color: null } }
], 2, '保留首次写入留下的空 style 属性');
check([
  { type: 'style', selector: '#item', css: { color: null } },
  { type: 'style', selector: '#item', css: { color: 'red' } }
], 2, '先移除再写入会改变声明顺序');
check([
  { type: 'style', selector: '#item', css: { color: 'red' }, important: true },
  { type: 'style', selector: '#item', css: { color: null }, important: true }
], 2, '删除属性和优先级');
check([
  { type: 'style', selector: '#item', css: { color: 'red' } },
  { type: 'style', selector: '#item', css: { color: '' } }
], 2, '空字符串清除属性');
check([
  { type: 'style', selector: '#item', css: { color: 'red' } },
  { type: 'style', selector: '#item', css: { color: '不是颜色' } }
], 2, '无效新值不能覆盖有效旧值');
check([
  { type: 'style', selector: '#item', css: { 'margin-left': '3px' } },
  { type: 'style', selector: '#item', css: { margin: '4px' } },
  { type: 'style', selector: '#item', css: { 'margin-left': '5px' } }
], 3, '缩写属性和声明顺序');
check([
  { type: 'style', selector: '#item', css: { color: 'red' } },
  { type: 'delete', selector: '#item' },
  { type: 'style', selector: '#item', css: { color: 'green' } }
], 3, '结构性屏障');
check([
  { type: 'style', selector: '#item', css: { color: 'red' } },
  { type: 'style', selector: '#other', css: { color: 'green' } },
  { type: 'style', selector: '#item', css: { color: 'blue' } }
], 3, '不同选择器屏障');
check([
  { type: 'style', selector: '#item:not([style*="red"])', css: { color: 'red' } },
  { type: 'style', selector: '#item:not([style*="red"])', css: { color: 'green' } }
], 2, '依赖样式属性的选择器不能压缩');
check([
  { type: 'style', selector: '#item:hover', css: { color: 'red' } },
  { type: 'style', selector: '#item:hover', css: { color: 'green' } }
], 2, '伪类选择器不能压缩');
check([
  { type: 'style', selector: 'body > #item', css: { color: 'red' } },
  { type: 'style', selector: 'body > #item', css: { color: 'green' } }
], 2, '组合选择器不能压缩');
check([
  { type: 'style', selector: '#item', css: { color: 'red' }, important: true },
  { type: 'style', selector: '#item', css: { color: 'green' } }
], 2, '优先级不同的补丁');
assert.strictEqual(compress([
  { type: 'style', selector: '#item', css: { color: 'red' } },
  { type: 'style', selector: '#item', css: { color: 'green' } }
]).length, 2, '缺少 DOM 时保持原始补丁');
page.window.close();
console.log('保存补丁压缩与真实重放等价检查通过');
