/* 非法输入应紧邻字段显示错误，修正后恢复实时预览。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), {runScripts:'outside-only',url:'https://editor.local/'});
const w=dom.window,d=w.document,sent=[],statuses=[];
for(const file of ['component-properties','appearance-controls','interaction-controls']) w.eval(fs.readFileSync('src/'+file+'.js','utf8'));
const opts={document:d,sendLive:(cmd)=>sent.push(cmd),send:(cmd)=>sent.push(cmd),endLiveGroup:()=>{},status:(s)=>statuses.push(s)};
const shape=w.PEComponentProperties.create(opts);
const appearance=w.PEAppearance.create({...opts,mount:d.getElementById('appearance-mount')});
const interaction=w.PEInteractionControls.create(opts);
function input(id,value,event='input'){const node=d.getElementById(id);node.value=value;node.dispatchEvent(new w.Event(event,{bubbles:true}));return node;}
function bad(node){assert.strictEqual(node.getAttribute('aria-invalid'),'true',node.id+' 应标记非法');let error=d.getElementById(node.id+'-error');assert(error && !error.hidden && error.textContent,node.id+' 应有可见提示');}
function good(node){assert.notStrictEqual(node.getAttribute('aria-invalid'),'true',node.id+' 修正后清除错误');}
shape.show({component:{kind:'shape'}});
let node=input('component-border-width','101');bad(node);node=input('component-border-width','10');good(node);assert.strictEqual(sent.at(-1).css['border-width'],'10px');
appearance.show({tag:'img',appearance:{}});
node=input('appearance-padding-top','2001');bad(node);node=input('appearance-padding-top','20');good(node);assert.strictEqual(sent.at(-1).css['padding-top'],'20px');
node=input('appearance-rotate','3601');bad(node);node=input('appearance-rotate','15');good(node);assert.strictEqual(sent.at(-1).css.rotate,'15deg');
node=input('appearance-box-shadow','xxx');bad(node);node=input('appearance-box-shadow','0 1px 2px red');good(node);assert.strictEqual(sent.at(-1).css['box-shadow'],'0 1px 2px red');
node=input('appearance-image-src','javascript:alert(1)','change');bad(node);node=input('appearance-image-src','https://example.org/x.png','change');good(node);assert.strictEqual(sent.at(-1).name,'src');
interaction.show({interaction:null});node=input('interaction-value','javascript:bad');d.getElementById('interaction-apply').click();bad(node);node=input('interaction-value','https://example.org');good(node);d.getElementById('interaction-apply').click();assert.strictEqual(sent.at(-1).action.interactions[0].actions[0].value,'https://example.org');
input('interaction-action','show','change');node=input('interaction-target','');d.getElementById('interaction-apply').click();bad(node);node=input('interaction-target','#valid');good(node);d.getElementById('interaction-apply').click();assert.strictEqual(sent.at(-1).action.interactions[0].actions[0].target,'#valid');
dom.window.close();console.log('组件、外观与交互字段就地校验通过');
