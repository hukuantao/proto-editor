/* 自定义组件冲突 ID 和表格标签的插入与旧补丁兼容。 */
'use strict';
var assert=require('assert'),fs=require('fs'),JSDOM=require('jsdom').JSDOM;
var html='<!doctype html><body><section id="original"><label for="field" aria-describedby="hint">姓名</label><input id="field"><span id="hint">说明</span><a href="#field">定位</a></section><div id="target"></div><table><tbody id="rows"><tr id="existing"><td>旧行</td></tr></tbody></table><svg id="drawing" width="100" height="100"><circle id="old-dot" cx="10" cy="10" r="5"></circle></svg></body>';
var dom=new JSDOM(html,{runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,d=w.document,events=[],command,hit;
w.require=function(){return {ipcRenderer:{on:function(_,fn){command=fn;},sendToHost:function(){events.push(Array.from(arguments));}}};};
d.elementFromPoint=function(){return hit;};w.eval(fs.readFileSync('src/inject.js','utf8'));d.dispatchEvent(new w.Event('DOMContentLoaded'));
function send(cmd){command(null,cmd);}
function mouse(target,type){target.dispatchEvent(new w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:10,clientY:10,button:0}));}
function patch(){return events.filter(function(e){return e[0]==='pe-patch';}).at(-1)[1];}
function place(target,html){hit=target;send({cmd:'place',name:'自定义',html:html,custom:true,placementMode:'flow'});mouse(target,'click');return patch();}
var target=d.querySelector('#target'), source=d.querySelector('#original').outerHTML;
var first=place(target,source),second=place(target,source);
var copies=target.querySelectorAll('[data-pe-insert]');assert.equal(copies.length,2);
Array.prototype.forEach.call(copies,function(copy){var input=copy.querySelector('input'),label=copy.querySelector('label'),link=copy.querySelector('a');assert.notEqual(input.id,'field');assert.equal(label.htmlFor,input.id);assert.equal(label.getAttribute('aria-describedby'),copy.querySelector('span').id);assert.equal(link.getAttribute('href'),'#'+input.id);});
assert.notEqual(copies[0].querySelector('input').id,copies[1].querySelector('input').id);assert(first.contextual&&second.contextual);
var row=d.querySelector('#existing td'), rowHtml='<tr id="custom-row"><td><span id="cell-text">新行</span></td></tr>';
var rowPatch=place(row,rowHtml);assert.equal(rowPatch.parentSelector,'#rows');assert.equal(d.querySelectorAll('#rows > tr').length,2);assert(rowPatch.contextual);
hit=d.querySelector('#existing td');send({cmd:'prepare-component-drag',token:'row',name:'表格行',html:rowHtml,custom:true,placementMode:'flow'});
var event=new w.MouseEvent('drop',{bubbles:true,cancelable:true,clientX:10,clientY:10});Object.defineProperty(event,'dataTransfer',{value:{types:['text/plain'],getData:function(){return 'PE_COMPONENT:row';}}});hit.dispatchEvent(event);
var dragPatch=patch();assert.equal(d.querySelectorAll('#rows > tr').length,3);assert(dragPatch.contextual);assert.notEqual(d.querySelectorAll('#rows > tr')[1].id,d.querySelectorAll('#rows > tr')[2].id);
var before=events.filter(function(e){return e[0]==='pe-patch';}).length;place(target,rowHtml);assert.equal(events.filter(function(e){return e[0]==='pe-patch';}).length,before,'不兼容容器不得静默插入');
// SVG 子节点只能放入 SVG，完整 SVG 根节点仍可放进普通容器。
var drawing=d.querySelector('#drawing'), dot=d.querySelector('#old-dot'), svgNamespace='http://www.w3.org/2000/svg';
hit=target; send({cmd:'place',name:'圆形',html:'<circle cx="30" cy="30" r="5"></circle>',custom:true,namespace:svgNamespace,placementMode:'flow'});
var beforeSvg=events.filter(function(e){return e[0]==='pe-patch';}).length; mouse(target,'click');
assert.equal(events.filter(function(e){return e[0]==='pe-patch';}).length,beforeSvg,'SVG 子节点不能放进普通 HTML 容器');
hit=dot; send({cmd:'place',name:'圆形',html:'<circle cx="30" cy="30" r="5"></circle>',custom:true,namespace:svgNamespace,placementMode:'flow'}); mouse(dot,'click');
var circlePatch=patch(), circle=drawing.querySelector('[data-pe-insert]'); assert(circle);assert.equal(circle.namespaceURI,svgNamespace);assert.equal(circlePatch.parentSelector,'#drawing');
hit=dot; send({cmd:'prepare-component-drag',token:'svg',name:'路径',html:'<path d="M0 0 L10 10"></path>',custom:true,namespace:svgNamespace,placementMode:'flow'});
var svgDrop=new w.MouseEvent('drop',{bubbles:true,cancelable:true,clientX:10,clientY:10});Object.defineProperty(svgDrop,'dataTransfer',{value:{types:['text/plain'],getData:function(){return 'PE_COMPONENT:svg';}}});dot.dispatchEvent(svgDrop);
var pathPatch=patch(), insertedPath=drawing.querySelector('path[data-pe-insert]');assert(insertedPath);assert.equal(insertedPath.namespaceURI,svgNamespace);
hit=target;send({cmd:'place',name:'完整图形',html:'<svg><circle cx="1" cy="1" r="1"></circle></svg>',custom:true,namespace:svgNamespace,placementMode:'flow'});mouse(target,'click');
var rootPatch=patch(), rootSvg=target.querySelector('svg[data-pe-insert]');assert(rootSvg);assert.equal(rootSvg.namespaceURI,svgNamespace);
hit=target;send({cmd:'place',name:'HTML 文本',html:'<text>内容</text>',custom:true,namespace:'http://www.w3.org/1999/xhtml',placementMode:'flow'});mouse(target,'click');
var htmlPatch=patch(), htmlText=target.querySelector('text[data-pe-insert]');assert(htmlText);assert.equal(htmlText.namespaceURI,'http://www.w3.org/1999/xhtml');
var replay=new JSDOM(html,{runScripts:'outside-only'});replay.window.__PE_NO_OBSERVER__=true;replay.window.__PE_PATCHES__=[first,second,rowPatch,dragPatch,circlePatch,pathPatch,rootPatch,htmlPatch];replay.window.eval(fs.readFileSync('src/runtime.js','utf8'));replay.window.document.dispatchEvent(new replay.window.Event('DOMContentLoaded'));
assert.equal(replay.window.document.querySelectorAll('#rows > tr').length,3,'保存后的表格行按上下文重放');
assert.equal(replay.window.document.querySelectorAll('#target [data-pe-insert]').length,4,'自定义组件重放');
assert.equal(replay.window.document.querySelector('#drawing circle[data-pe-insert]').namespaceURI,svgNamespace);
assert.equal(replay.window.document.querySelector('#drawing path[data-pe-insert]').namespaceURI,svgNamespace);
Array.prototype.forEach.call(replay.window.document.querySelectorAll('#target section[data-pe-insert]'),function(copy){assert.equal(copy.querySelector('label').htmlFor,copy.querySelector('input').id);});
replay.window.close();dom.window.close();console.log('自定义组件 ID 冲突、上下文放置与保存重放检查通过');
