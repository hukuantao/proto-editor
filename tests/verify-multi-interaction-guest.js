/* 画布校验新交互格式，拒绝不安全或失效的动作。 */
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><body><button id="source">触发</button><div id="target">提示</div><div id="dialog" data-pe-widget="dialog" data-pe-kind="dialog"><button data-pe-action="dialog-open"></button><div data-pe-dialog hidden></div></div></body>', {runScripts:'outside-only',pretendToBeVisual:true,url:'file:///prototype.html'});
const w=dom.window, sent=[]; let command;
w.require=()=>({ipcRenderer:{sendToHost:(...args)=>sent.push(args),on:(_,fn)=>{command=fn;}}});
w.eval(fs.readFileSync('src/inject.js','utf8'));w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
function apply(action,id){command(null,{cmd:'applyInteraction',selector:'#source',action:action,liveRequest:id});}
w.document.querySelector('#source').click();
command(null,{cmd:'pick-interaction-target',actionType:'dialog-open'});
w.document.querySelector('#dialog button').click();
assert.strictEqual(sent.filter(e=>e[0]==='pe-interaction-target').at(-1)[1], '#dialog', '选择弹窗内部应定位组件根节点');
const valid={interactions:[{trigger:'click',actions:[{type:'show',target:'#target'},{type:'delay',ms:1500},{type:'hide',target:'#target'}]},{trigger:'mouseenter',actions:[{type:'dialog-open',target:'#dialog'}]}]};
apply(valid,'valid');
assert(sent.some(e=>e[0]==='pe-patch'&&e[1].liveRequest==='valid'),'新格式应创建补丁');
assert.deepStrictEqual(JSON.parse(w.document.querySelector('#source').getAttribute('data-pe-interaction')),valid);
for (const [id, action] of [
 ['url',{interactions:[{trigger:'click',actions:[{type:'navigate',value:'javascript:alert(1)'}]}]}],
 ['missing',{interactions:[{trigger:'click',actions:[{type:'toggle',target:'#missing'}]}]}],
 ['delay',{interactions:[{trigger:'click',actions:[{type:'delay',ms:-1}]}]}],
 ['trigger',{interactions:[{trigger:'load',actions:[{type:'show',target:'#target'}]}]}]
]) {apply(action,id);assert(sent.some(e=>e[0]==='pe-live-failed'&&e[1]===id),id+' 应被拒绝');}
assert.deepStrictEqual(JSON.parse(w.document.querySelector('#source').getAttribute('data-pe-interaction')),valid,'校验失败不改变先前配置');
dom.window.close();console.log('多动作画布校验检查通过');
