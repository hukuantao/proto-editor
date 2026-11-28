/* 多交互面板的旧格式兼容、排序、选目标和校验。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const dom = new JSDOM(fs.readFileSync('src/index.html','utf8'), {runScripts:'outside-only',url:'https://editor.local/'});
const w = dom.window, d = w.document, sent = [];
w.eval(fs.readFileSync('src/interaction-controls.js','utf8'));
const panel = w.PEInteractionControls.create({document:d,send:c=>sent.push(c),sendLive:c=>sent.push(c),endLiveGroup:()=>{},status:()=>{}});
function node(id) { return d.getElementById(id); }
function set(id, value, event) { const e = node(id); e.value = value; e.dispatchEvent(new w.Event(event || 'input',{bubbles:true})); }
panel.show({selector:'#button',interaction:{type:'show',target:'#tip'}});
assert.equal(node('interaction-trigger').value,'click');
assert.equal(node('interaction-action').value,'show');
assert.equal(node('interaction-target').value,'#tip');
node('interaction-action-add').click();
set('interaction-action','delay','change'); set('interaction-delay','1500');
node('interaction-action-add').click(); set('interaction-action','hide','change'); set('interaction-target','#tip');
node('interaction-apply').click();
assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1).action)),{interactions:[{trigger:'click',actions:[{type:'show',target:'#tip'},{type:'delay',ms:1500},{type:'hide',target:'#tip'}]}]});
node('interaction-action-up').click(); node('interaction-apply').click();
assert.deepEqual(sent.at(-1).action.interactions[0].actions.map(x=>x.type),['show','hide','delay']);
node('interaction-add').click(); set('interaction-trigger','mouseenter','change');
set('interaction-action','dialog-open','change'); node('interaction-pick-target').click();
assert.equal(sent.at(-1).cmd,'pick-interaction-target'); assert.equal(sent.at(-1).actionType,'dialog-open'); panel.picked('#dialog');
node('interaction-up').click(); node('interaction-apply').click();
assert.equal(sent.at(-1).action.interactions[0].trigger,'mouseenter');
assert.equal(sent.at(-1).action.interactions[0].actions[0].target,'#dialog');
node('interaction-delete').click(); node('interaction-apply').click();
assert.equal(sent.at(-1).action.interactions.length,1);
node('interaction-action-select-2').click(); set('interaction-delay','-1'); const before=sent.length;
node('interaction-apply').click(); assert.equal(sent.length,before); assert.equal(node('interaction-delay').getAttribute('aria-invalid'),'true');
set('interaction-delay','200'); assert.notEqual(node('interaction-delay').getAttribute('aria-invalid'),'true');
node('interaction-action-add').click(); set('interaction-action','navigate','change'); set('interaction-value','javascript:alert(1)');
node('interaction-apply').click(); assert.equal(sent.length,before); assert.equal(node('interaction-value').getAttribute('aria-invalid'),'true');
node('interaction-action-delete').click(); node('interaction-apply').click();
assert.deepEqual(sent.at(-1).action.interactions[0].actions.map(x=>x.type), ['show','hide','delay'], '删除动作后保留其余顺序');
node('interaction-clear').click(); assert.equal(sent.at(-1).action,null);
dom.window.close(); console.log('多交互面板兼容、编辑与校验通过');
