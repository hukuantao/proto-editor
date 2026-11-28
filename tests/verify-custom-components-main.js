/* 自定义组件存储、降级与原子更新。 */
'use strict';
var assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os');
var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-components-'));
var register = require('../custom-components.js'), handlers = {};
register({ handle: function (name, fn) { handlers[name] = fn; } }, { getPath: function (kind) { return path.join(dir, kind); } }, path.join(dir, 'program'));
(async function () {
  var first = await handlers['custom-component-save'](null, {name:'提交',category:'表单',html:'<button>提交</button>'});
  assert(first.ok && first.component.id);
  var items = await handlers['custom-components-list']();
  assert.equal(items.components[0].name,'提交');
  var updated = await handlers['custom-component-rename'](null, {id:first.component.id,name:'确定',category:'常用'});
  assert(updated.ok); items = await handlers['custom-components-list']();
  assert.equal(items.components[0].name,'确定'); assert.equal(items.components[0].category,'常用');
  assert.equal((await handlers['custom-component-save'](null,{name:'',category:'',html:'x'})).ok,false);
  assert((await handlers['custom-component-delete'](null,first.component.id)).ok);
  assert.equal((await handlers['custom-components-list']()).components.length,0);
  var originalWrite = fs.writeFileSync;
  fs.writeFileSync = function (file) {
    if (String(file) === path.join(dir, 'userData', 'components.json')) { var error = new Error('用户目录不可写'); error.code = 'EACCES'; throw error; }
    return originalWrite.apply(this, arguments);
  };
  var fallback = await handlers['custom-component-save'](null, {name:'备用',category:'表单',html:'<button>备用</button>'});
  fs.writeFileSync = originalWrite;
  assert(fallback.ok && fallback.target === path.join(dir, 'documents', 'proto-editor-components.json'), '用户数据目录失败时使用文档目录');
  assert.equal((await handlers['custom-components-list']()).components[0].name, '备用', '回退文件的新内容优先于旧主文件');
  var svg = await handlers['custom-component-save'](null, {name:'圆点',category:'图形',html:'<circle></circle>',namespace:'http://www.w3.org/2000/svg'});
  assert(svg.ok && svg.component.namespace === 'http://www.w3.org/2000/svg');
  assert((await handlers['custom-components-list']()).components.some(function(item){return item.name === '圆点' && item.namespace === 'http://www.w3.org/2000/svg';}), '组件重新读取时保留 SVG 命名空间');
  var htmlItem = await handlers['custom-component-save'](null, {name:'文字元件',category:'HTML',html:'<text>内容</text>',namespace:'http://www.w3.org/1999/xhtml'});
  assert(htmlItem.ok && htmlItem.component.namespace === 'http://www.w3.org/1999/xhtml', 'HTML 命名空间与 SVG 标签可区分');
  console.log('自定义组件存储检查通过');
})().catch(function (e) { console.error(e); process.exitCode = 1; });
