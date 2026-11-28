/* 新旧交互重放、触发、延时和复位检查。 */
'use strict';
var assert = require('assert'), fs = require('fs'), JSDOM = require('jsdom').JSDOM;
var source = fs.readFileSync('src/runtime.js', 'utf8');
var html = '<!doctype html><html><body><button id="trigger"><span>触发</span></button><p id="notice" hidden>原文</p>' +
  '<div id="modal" data-pe-widget="dialog" data-pe-kind="dialog"><button data-pe-action="dialog-open" aria-expanded="false">打开</button><div data-pe-dialog hidden>弹窗</div></div>' +
  '<button id="old">旧按钮</button><button id="alias-trigger">别名按钮</button><p id="legacy" style="display:none">旧内容</p>' +
  '<div id="outer"><span id="inner">内层</span></div><p id="outer-state">外初始</p><p id="inner-state">内初始</p>' +
  '<div id="click-parent"><button id="hover-child">悬停</button><button id="click-child">点击</button></div><p id="click-state">未点击</p><p id="alias" class="alias">原文</p></body></html>';
var dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://example.test/page.html' });
var w = dom.window, d = w.document;
var config = { interactions: [
  { trigger: 'click', actions: [{type:'show',target:'#notice'}, {type:'delay',ms:30}, {type:'hide',target:'#notice'}] },
  { trigger: 'mouseenter', actions: [{type:'text',target:'#notice',value:'移入'}, {type:'dialog-open',target:'#modal'}] },
  { trigger: 'mouseleave', actions: [{type:'toggle',target:'#notice'}, {type:'dialog-close',target:'#modal'}] }
] };
w.__PE_NO_OBSERVER__ = true;
w.__PE_PATCHES__ = [{type:'interaction',selector:'#trigger',action:config}, {type:'interaction',selector:'#old',action:{type:'show',target:'#legacy'}},
  {type:'interaction',selector:'#outer',action:{interactions:[{trigger:'mouseenter',actions:[{type:'text',target:'#outer-state',value:'外移入'}]},{trigger:'mouseleave',actions:[{type:'text',target:'#outer-state',value:'外移出'}]}]}},
  {type:'interaction',selector:'#inner',action:{interactions:[{trigger:'mouseenter',actions:[{type:'text',target:'#inner-state',value:'内移入'}]},{trigger:'mouseleave',actions:[{type:'text',target:'#inner-state',value:'内移出'}]}]}},
  {type:'interaction',selector:'#click-parent',action:{type:'text',target:'#click-state',value:'父点击'}},
  {type:'interaction',selector:'#hover-child',action:{interactions:[{trigger:'mouseenter',actions:[{type:'text',target:'#inner-state',value:'悬停'}]}]}},
  {type:'interaction',selector:'#click-child',action:{type:'text',target:'#click-state',value:'子点击'}},
  {type:'interaction',selector:'#alias-trigger',action:{interactions:[{trigger:'click',actions:[{type:'text',target:'#alias',value:'甲'},{type:'text',target:'.alias',value:'乙'},{type:'text',target:'#alias',value:'甲'}]}]}}];
// 旧运行时被 preload 标记抑制后，新运行时仍需安装且不可写入只读标记。
var fallback = new JSDOM('<!doctype html><button id="legacy-source">点我</button><p id="fallback-target">原文</p>', { runScripts: 'outside-only', url: 'https://example.test/' });
Object.defineProperty(fallback.window, '__PE_RUNTIME_READY__', { value: 'pe-editor-preload', writable: false });
fallback.window.__PE_PATCHES__ = [{ type: 'interaction', selector: '#legacy-source', action: { interactions: [{ trigger: 'click', actions: [{ type: 'text', target: '#fallback-target', value: '已修改' }] }] } }];
fallback.window.eval(source);
fallback.window.document.dispatchEvent(new fallback.window.Event('DOMContentLoaded'));
fallback.window.document.querySelector('#legacy-source').click();
assert.equal(fallback.window.document.querySelector('#fallback-target').textContent, '已修改', 'preload 只读标记不应阻止新版运行时');
fallback.window.close();
w.eval(source);
d.dispatchEvent(new w.Event('DOMContentLoaded'));
var trigger=d.querySelector('#trigger'), notice=d.querySelector('#notice'), modal=d.querySelector('[data-pe-dialog]');
function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
(async function () {
  d.querySelector('#hover-child').click();
  assert.equal(d.querySelector('#click-state').textContent, '父点击', '仅配置悬停的子元件不能屏蔽父点击');
  d.querySelector('#click-child').click();
  assert.equal(d.querySelector('#click-state').textContent, '子点击', '子父都有点击时优先子元件');
  d.querySelector('#alias-trigger').click();
  assert.equal(d.querySelector('#alias').textContent, '甲', '同一元件的不同选择器应按顺序更新');
  var inner = d.querySelector('#inner');
  inner.dispatchEvent(new w.MouseEvent('mouseover', {bubbles:true,relatedTarget:d.body}));
  assert.equal(d.querySelector('#outer-state').textContent, '外移入', '从外部进入内层也触发外层移入');
  assert.equal(d.querySelector('#inner-state').textContent, '内移入', '内层也触发移入');
  inner.dispatchEvent(new w.MouseEvent('mouseout', {bubbles:true,relatedTarget:d.querySelector('#outer')}));
  assert.equal(d.querySelector('#outer-state').textContent, '外移入', '从内层移到外层不触发外层移出');
  assert.equal(d.querySelector('#inner-state').textContent, '内移出');
  inner.dispatchEvent(new w.MouseEvent('mouseover', {bubbles:true,relatedTarget:d.querySelector('#outer')}));
  assert.equal(d.querySelector('#outer-state').textContent, '外移入', '从外层进入内层不再次触发外层');
  inner.dispatchEvent(new w.MouseEvent('mouseout', {bubbles:true,relatedTarget:d.body}));
  assert.equal(d.querySelector('#outer-state').textContent, '外移出', '离开内层并穿过外层边界时触发外层移出');
  assert.equal(d.querySelector('#inner-state').textContent, '内移出', '内层也触发移出');
  trigger.click();
  assert.equal(w.getComputedStyle(notice).display === 'none', false, '点击立即显示隐藏的元件');
  await wait(45);
  assert.equal(w.getComputedStyle(notice).display, 'none', '延时后隐藏元件');
  trigger.dispatchEvent(new w.MouseEvent('mouseover', {bubbles:true,relatedTarget:d.body}));
  assert.equal(notice.textContent, '移入'); assert.equal(modal.hidden, false, '移入打开弹窗');
  // 元件内部移动不能再次触发移入或移出。
  trigger.querySelector('span').dispatchEvent(new w.MouseEvent('mouseout', {bubbles:true,relatedTarget:trigger}));
  assert.equal(modal.hidden, false, '子元素间移动不视为移出');
  trigger.dispatchEvent(new w.MouseEvent('mouseout', {bubbles:true,relatedTarget:d.body}));
  assert.equal(modal.hidden, true, '移出关闭弹窗');
  var issues=w.__PE_INSPECT_PATCHES__([{type:'interaction',selector:'#trigger',action:{interactions:[{trigger:'click',actions:[{type:'show',target:'#missing'}]}]}}]);
  assert(issues.some(function (i) { return i.selector === '#missing' && i.role === 'interaction-target'; }), '检查新格式的动作目标');
  // 原型重绘替换目标时，当前交互状态应恢复到新节点。
  var replacement = notice.cloneNode(true); notice.replaceWith(replacement); notice = replacement;
  notice.textContent = '重绘后原文'; notice.hidden = true; notice.style.removeProperty('display');
  w.__PE_REPLAY__();
  assert.equal(notice.textContent, '移入', '重绘后恢复交互文字');
  d.querySelector('#old').click(); assert.notEqual(w.getComputedStyle(d.querySelector('#legacy')).display, 'none', '旧格式仍然执行');
  trigger.click(); d.documentElement.setAttribute('data-pe-edit-mode','edit');
  await wait(60);
  assert.equal(notice.hidden, true, '返回编辑模式恢复 hidden'); assert.equal(notice.textContent, '重绘后原文', '恢复重绘节点自身的文字');
  assert.equal(d.querySelector('#alias').textContent, '原文', '不同选择器共享同一个复位基线');
  assert.equal(modal.hidden,true); assert.equal(d.querySelector('#legacy').style.display,'none', '旧动作也复位');
  console.log('多交互、延时、弹窗和旧格式兼容检查通过'); dom.window.close();
})().catch(function (e) { console.error(e); dom.window.close(); process.exitCode=1; });
