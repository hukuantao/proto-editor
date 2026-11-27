const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setTimeout(resolve, 30));
(async () => {
  const dom = new JSDOM(fs.readFileSync('src/index.html','utf8'), {runScripts:'outside-only', url:'file:///editor/index.html'});
  const w = dom.window, saved = [];
  w.pe = {getRuntime:async()=>({}), openFile:async()=>({path:'F:/test.html',clean:'<body/>',patches:[],revision:'1'}),writePreview:async()=>({file:'F:/preview.html'}),saveFile:async p=>(saved.push(p),{ok:true,revision:'2'}),cleanupPreview:()=>{}};
  w.eval(fs.readFileSync('src/component-library.js','utf8'));
  w.eval(fs.readFileSync('src/editor.js','utf8'));
  const d = w.document, view = d.getElementById('preview');
  view.send = () => {};
  view.executeJavaScript = async () => null;
  d.getElementById('btn-open').click(); await tick();
  const token = new URL(view.src).searchParams.get('peSession');
  function message(channel, data) { let e = new w.Event('ipc-message'); e.channel = channel; e.args = [data,token]; view.dispatchEvent(e); }
  message('pe-log','inject-ready');
  message('pe-patch',{type:'batch',liveGroup:'one',patches:[{type:'style',selector:'#a',css:{color:'red'}},{type:'style',selector:'#b',css:{color:'red'}}]});
  message('pe-patch',{type:'batch',liveGroup:'one',patches:[{type:'style',selector:'#a',css:{'font-size':'18px'}},{type:'style',selector:'#b',css:{'font-size':'18px'}}]});
  d.getElementById('btn-save').click(); await tick();
  assert.strictEqual(saved[0].patches.length,1, 'continuous batch edit is one undo entry');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(saved[0].patches[0].patches[0].css)),{color:'red','font-size':'18px'},'batch style properties are preserved');
  dom.window.close();
  console.log('Live batch checks passed');
})().catch(e=>{ console.error(e); process.exitCode=1; });
