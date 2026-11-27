const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setTimeout(resolve, 30));
(async function () {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts:'outside-only', url:'file:///app/index.html' });
  const w = dom.window, calls = [];
  let confirm = false;
  w.pe = {
    getRuntime: async () => ({}),
    openFile: async () => ({ok:true,path:'F:/test.html',clean:'<body></body>',patches:[{type:'text',selector:'#gone'}],revision:'1'}),
    writePreview: async () => ({ok:true,file:'F:/preview.html'}),
    confirmPatchIssues: async issues => { calls.push(['confirm', issues]); return confirm; },
    saveFile: async payload => { calls.push(['save',payload]); return {ok:true,revision:'2',count:1}; },
    cleanupPreview: () => Promise.resolve()
  };
  w.eval(fs.readFileSync('src/component-library.js','utf8'));
  w.eval(fs.readFileSync('src/editor.js','utf8'));
  const view = w.document.getElementById('preview');
  view.executeJavaScript = async code => code.includes('__PE_INSPECT_PATCHES__') ? [{selector:'#gone',reason:'missing'}] : null;
  w.document.getElementById('btn-open').click(); await tick();
  w.document.getElementById('btn-save').click(); await tick();
  assert(calls.some(c => c[0] === 'confirm'), 'unresolved selector is presented to user');
  assert(!calls.some(c => c[0] === 'save'), 'cancelling diagnostics leaves file untouched');
  confirm = true;
  w.document.getElementById('btn-save').click(); await tick();
  assert(calls.some(c => c[0] === 'save'), 'explicitly accepting warning allows saving');
  dom.window.close();
  console.log('Save diagnostics checks passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
