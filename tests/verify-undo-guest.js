'use strict';
const assert = require('assert');
const fs = require('fs');
const {JSDOM} = require('jsdom');
const dom = new JSDOM('<body><div id="dialog"><p id="target">原始<span>子项</span>尾部</p></div></body>', {runScripts:'outside-only',pretendToBeVisual:true});
const w = dom.window, d = w.document, messages=[]; let listener;
w.require=()=>({ipcRenderer:{sendToHost:(...a)=>messages.push(a),on:(_,fn)=>listener=fn}});
w.eval(fs.readFileSync('src/inject.js','utf8')); d.dispatchEvent(new w.Event('DOMContentLoaded'));
listener(null,{cmd:'applyText',selector:'#target',value:'新文字'});
let patch=messages.filter(a=>a[0]==='pe-patch').at(-1)[1];
listener(null,{cmd:'history-apply',direction:'undo',ids:[patch.id],request:'1'});
assert.strictEqual(messages.filter(a=>a[0]==='pe-history-result').at(-1)?.[1].ok,true,'undo acknowledges success');
assert.strictEqual(d.querySelector('#target').textContent,'原始子项尾部');
listener(null,{cmd:'history-apply',direction:'redo',ids:[patch.id],request:'2'});
assert.strictEqual(d.querySelector('#target').textContent,'新文字子项');
const replacement=d.querySelector('#target').cloneNode(true);d.querySelector('#target').replaceWith(replacement);
listener(null,{cmd:'history-apply',direction:'undo',ids:[patch.id],request:'3'});
assert.strictEqual(messages.filter(a=>a[0]==='pe-history-result').at(-1)[1].ok,false,'replacement forces fallback');
function command(cmd){listener(null,cmd);}
function lastPatch(){return messages.filter(a=>a[0]==='pe-patch').at(-1)[1];}
function history(direction, ids) {
  command({cmd:'history-apply',direction,ids,request:'history'});
  return messages.filter(a=>a[0]==='pe-history-result').at(-1)[1].ok;
}
// 多次实时属性修改应依次回滚，恢复样式及其原始优先级。
replacement.style.setProperty('color','blue','important');
command({cmd:'applyStyle',selector:'#target',css:{color:'red'}}); const styleA=lastPatch();
command({cmd:'applyStyle',selector:'#target',css:{color:'green'}}); const styleB=lastPatch();
assert.strictEqual(history('undo',[styleA.id,styleB.id]),true);
assert.strictEqual(replacement.style.color,'blue');
assert.strictEqual(replacement.style.getPropertyPriority('color'),'important');
assert.strictEqual(history('redo',[styleA.id,styleB.id]),true);
assert.strictEqual(replacement.style.color,'green');
// 外部脚本修改目标属性时应拒绝就地回滚。
replacement.style.color='purple';
assert.strictEqual(history('undo',[styleA.id,styleB.id]),false);
assert.strictEqual(replacement.style.color,'purple');
// 微调合并组的各个原始补丁 ID 都可以作为一步回滚。
command({cmd:'layer-select',selector:'#target'});
command({cmd:'applyText',selector:'#target',value:'再改文字'}); const selectedText=lastPatch();
const selectionMessagesBefore=messages.filter(a=>a[0]==='pe-select').length;
assert.strictEqual(history('undo',[selectedText.id]),true);
assert.ok(messages.filter(a=>a[0]==='pe-select').length>selectionMessagesBefore,'回滚后需同步选中项的属性面板');
assert.strictEqual(messages.filter(a=>a[0]==='pe-select').at(-1)[1].text,'新文字');
command({cmd:'snap',on:false});
// 撤销首次样式写入应恢复 style 属性缺失状态，避免改变 [style] 选择器匹配。
const plain = d.createElement('div'); plain.id = 'plain'; d.body.appendChild(plain);
command({cmd:'applyStyle',selector:'#plain',css:{color:'red'}}); const firstStyle = lastPatch();
assert.strictEqual(plain.style.color,'red');
assert.strictEqual(history('undo',[firstStyle.id]),true);
assert.strictEqual(plain.hasAttribute('style'),false);
assert.strictEqual(history('redo',[firstStyle.id]),true);
assert.strictEqual(plain.style.color,'red');
const moves=[];
for(let i=0;i<3;i++) { d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true})); moves.push(lastPatch()); }
assert.strictEqual(new Set(moves.map(p=>p.liveGroup)).size,1);
assert.strictEqual(history('undo',moves.map(p=>p.id)),true);
assert.strictEqual(replacement.style.getPropertyValue('translate'),'');
assert.strictEqual(history('redo',moves.map(p=>p.id)),true);
assert.strictEqual(replacement.style.getPropertyValue('translate'),'3px');
// 即使在 500 毫秒内，切换选区再切回来也应开始新的微调步骤。
command({cmd:'layer-select',selector:'#target'});
d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
const previousGroup=lastPatch().liveGroup;
command({cmd:'layer-select',selector:'#dialog'});
command({cmd:'layer-select',selector:'#target'});
d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
assert.notStrictEqual(lastPatch().liveGroup,previousGroup,'更换选区后不应跨选区合并微调');
// 复选框实时状态可能和 checked 属性不一致，回退应恢复属性及状态。
const checkbox=d.createElement('input');checkbox.id='check';checkbox.type='checkbox';checkbox.setAttribute('checked','');checkbox.checked=false;d.body.appendChild(checkbox);
command({cmd:'applyComponentAttr',selector:'#check',name:'checked',value:true}); const attr=lastPatch();
assert.strictEqual(checkbox.checked,true);
assert.strictEqual(history('undo',[attr.id]),true); assert.strictEqual(checkbox.hasAttribute('checked'),true); assert.strictEqual(checkbox.checked,false);
assert.strictEqual(history('redo',[attr.id]),true); assert.strictEqual(checkbox.checked,true);
// 选项替换前后的节点和实时选中项都必须完整恢复。
const select=d.createElement('select'); select.id='select'; select.setAttribute('data-pe-kind','select');
select.innerHTML='<option value="a" selected>A</option><option value="b">B</option>'; select.selectedIndex=1;d.body.appendChild(select);
command({cmd:'applyComponentOptions',selector:'#select',options:[{label:'C',value:'c',selected:true},{label:'D',value:'d'}]});const options=lastPatch();
assert.strictEqual(history('undo',[options.id]),true);assert.strictEqual(select.options.length,2);assert.strictEqual(select.value,'b');
assert.strictEqual(history('redo',[options.id]),true);assert.strictEqual(select.value,'c');
// 删除保留 display 的旧值和优先级，复制插入与层级操作在原节点上撤销。
const box=d.createElement('div');box.id='box';box.innerHTML='<div id="one" style="display:inline!important"></div><div id="two"></div><div id="three"></div>';d.body.appendChild(box);
command({cmd:'layer-select',selector:'#one'});command({cmd:'delete'});const deleted=lastPatch();
assert.strictEqual(history('undo',[deleted.id]),true);assert.strictEqual(d.querySelector('#one').style.getPropertyValue('display'),'inline');assert.strictEqual(d.querySelector('#one').style.getPropertyPriority('display'),'important');
assert.strictEqual(history('redo',[deleted.id]),true);assert.strictEqual(d.querySelector('#one').style.display,'none');
assert.strictEqual(history('undo',[deleted.id]),true);
command({cmd:'layer-select',selector:'#two'}); command({cmd:'up'});const reordered=lastPatch();
assert.strictEqual(box.children[0].id,'two');assert.strictEqual(history('undo',[reordered.id]),true);assert.strictEqual(box.children[0].id,'one');
assert.strictEqual(history('redo',[reordered.id]),true);assert.strictEqual(box.children[0].id,'two');
command({cmd:'layer-select',selector:'#two'});command({cmd:'front'});const edge=lastPatch();
assert.strictEqual(box.children[2].id,'two');assert.strictEqual(history('undo',[edge.id]),true);assert.strictEqual(box.children[0].id,'two');
assert.strictEqual(history('redo',[edge.id]),true);assert.strictEqual(box.children[2].id,'two');
d.querySelector('#one').style.display='block';
command({cmd:'layer-select',selector:'#one'});command({cmd:'copy'});command({cmd:'paste'});const inserted=lastPatch();const clone=box.lastElementChild;
assert.strictEqual(history('undo',[inserted.id]),true);assert.strictEqual(box.contains(clone),false);
assert.strictEqual(history('redo',[inserted.id]),true);assert.strictEqual(box.lastElementChild,clone);
// batch 部分失效时不能留下部分回滚。
command({cmd:'applyStyle',selector:'#one',selectors:['#one','#three'],css:{color:'red'}});const batch=lastPatch();
d.querySelector('#one').style.color='blue';
assert.strictEqual(history('undo',[batch.id]),false);
assert.strictEqual(d.querySelector('#three').style.color,'red');assert.strictEqual(d.querySelector('#one').style.color,'blue');
command({cmd:'layer-select',selector:'#one'});
setTimeout(function () {
  try {
    var view=messages.filter(a=>a[0]==='pe-history-view').at(-1);
    assert.ok(view && Array.isArray(view[1].state.selectors),'选区变化应向宿主发送可恢复的视图状态');
    assert.deepStrictEqual(Array.from(view[1].state.selectors), ['#one']);
    console.log('guest history checks passed');
  } catch (error) { console.error(error); process.exitCode=1; }
  finally { w.close(); }
},120);
