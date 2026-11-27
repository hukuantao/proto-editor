const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
(async () => {
  const dom = new JSDOM('<!doctype html><body><button id="a">修改</button><button id="b">隐藏</button><div id="target">原始 <b>图标</b> 文字</div></body>', {runScripts:'outside-only'});
  const w = dom.window, d = w.document;
  w.__PE_NO_OBSERVER__ = true;
  w.__PE_PATCHES__ = [
    {type:'interaction',selector:'#a',action:{type:'text',target:'#target',value:'临时'}},
    {type:'interaction',selector:'#b',action:{type:'hide',target:'#target'}}
  ];
  w.eval(fs.readFileSync('src/runtime.js','utf8'));
  d.dispatchEvent(new w.Event('DOMContentLoaded'));
  d.documentElement.setAttribute('data-pe-edit-mode','interact');
  d.getElementById('a').click(); d.getElementById('b').click();
  assert.strictEqual(d.getElementById('target').style.display,'none');
  d.documentElement.setAttribute('data-pe-edit-mode','edit');
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.strictEqual(d.getElementById('target').textContent,'原始 图标 文字');
  assert.strictEqual(d.getElementById('target').style.display,'');
  assert.strictEqual(d.querySelector('#target b').textContent,'图标');
  d.documentElement.setAttribute('data-pe-edit-mode','interact');
  d.getElementById('a').click();
  d.getElementById('target').firstChild.nodeValue = '页面脚本修改';
  d.documentElement.setAttribute('data-pe-edit-mode','edit');
  await new Promise(resolve=>setTimeout(resolve,10));
  assert(d.getElementById('target').textContent.startsWith('页面脚本修改'), 'switching modes preserves later original-page script changes');
  dom.window.close();
  console.log('Interaction reset checks passed');
})().catch(e=>{console.error(e);process.exitCode=1});
