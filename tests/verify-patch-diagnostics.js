const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<!doctype html><body><div id="anchor"></div><p class="duplicate"></p><p class="duplicate"></p></body>', {runScripts:'outside-only'});
const w = dom.window;
w.__PE_PATCHES__ = [];
w.__PE_NO_OBSERVER__ = true;
w.eval(fs.readFileSync('src/runtime.js', 'utf8'));
w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
assert.strictEqual(typeof w.__PE_INSPECT_PATCHES__, 'function');
const diagnostics = w.__PE_INSPECT_PATCHES__([
  {type:'style', selector:'#anchor', css:{color:'red'}},
  {type:'text', selector:'#gone', value:'a'},
  {type:'style', selector:'.duplicate', css:{color:'red'}},
  {type:'batch', patches:[{type:'attr',selector:'#gone',name:'title',value:'a'}]},
  {type:'insert', parentSelector:'#missing-parent',html:'<span></span>'},
  {type:'interaction', selector:'#anchor', action:{type:'hide',target:'#missing-target'}}
]);
assert(diagnostics.some(item => item.selector === '#gone' && item.reason === 'missing'));
assert(diagnostics.some(item => item.selector === '.duplicate' && item.reason === 'ambiguous' && item.count === 2));
assert(diagnostics.some(item => item.selector === '#missing-parent' && item.reason === 'missing'));
assert(diagnostics.some(item => item.selector === '#missing-target' && item.reason === 'missing'));
assert(!diagnostics.some(item => item.selector === '#anchor'));
const cleared = w.__PE_INSPECT_PATCHES__([
  {type:'interaction', selector:'#anchor', action:{type:'hide',target:'#old-target'}},
  {type:'interaction', selector:'#anchor', action:null}
]);
assert(!cleared.some(item => item.selector === '#old-target'), 'cleared interaction target is not reported');
assert.strictEqual(w.document.querySelector('#anchor').getAttribute('style'), null, 'diagnosis does not mutate prototype');
dom.window.close();
console.log('Patch diagnostics checks passed');
