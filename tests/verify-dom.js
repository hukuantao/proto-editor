// jsdom 版端到端验证：在普通 Node 里执行注入脚本，验证补丁在 innerHTML 整体重绘后仍被重放。
// （Electron 二进制在无交互桌面的 agent shell 中无法初始化 GUI，故用同构 DOM 环境验证核心逻辑。）
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const BS = String.fromCharCode(92);
const START = '<!-- PROTO_EDITOR_PATCH_START -->';
const END = '<!-- PROTO_EDITOR_PATCH_END -->';

function buildInjection(patches) {
  const runtime = fs.readFileSync(path.join(__dirname, '..', 'src', 'runtime.js'), 'utf8');
  const json = JSON.stringify(patches).split('<').join(BS + 'u003c');
  return [START,
    '<script id="proto-editor-patch-data">window.__PROTO_EDITOR_PATCHES__=' + json + ';</script>',
    '<script id="proto-editor-runtime">', runtime, '</script>', END].join('\n');
}

// 模拟真实原型：内联脚本在 120ms 时用 innerHTML 整体替换 #main（等价于 render() 重绘）。
const base = [
  '<!doctype html><html><head><meta charset="utf-8"></head><body>',
  '<div id="main"><p id="p1">原始文字</p><ul id="list">',
  '<li id="a">A</li><li id="b">B</li><li id="c">C</li></ul>',
  '<div id="gone">删除我</div></div>',
  '<script>',
  'setTimeout(function(){',
  '  document.getElementById("main").innerHTML =',
  '    \'<p id="p1">原始文字</p><ul id="list">\' +',
  '    \'<li id="a">A</li><li id="b">B</li><li id="c">C</li></ul>\' +',
  '    \'<div id="gone">删除我</div>\';',
  '}, 120);',
  '<\/script></body></html>'
].join('\n');

const patches = [
  { id: 'p1', type: 'text', selector: '#p1', value: '修改后的文字' },
  { id: 'p2', type: 'style', selector: '#p1', css: { color: 'rgb(255, 0, 0)' } },
  { id: 'p3', type: 'delete', selector: '#gone' },
  { id: 'p4', type: 'insert', parentSelector: '#main', index: 9, html: '<b id="added">插入节点</b>' },
  { id: 'p5', type: 'reorder', parentSelector: '#list', order: [2, 1, 0] },
  { id: 'p6', type: 'attr', selector: '#a', name: 'title', value: '属性已改' }
];

const DIR = path.join(__dirname, '..', '.verify');
fs.mkdirSync(DIR, { recursive: true });
const out = base.replace('</body>', buildInjection(patches) + '\n</body>');
fs.writeFileSync(path.join(DIR, 'case.html'), out, 'utf8');

const dom = new JSDOM(out, { runScripts: 'dangerously', pretendToBeVisual: true });
const { window } = dom;

// 等重绘（120ms）+ 重放 debounce（60ms）之后再断言。
setTimeout(() => {
  const d = window.document;
  const p1 = d.getElementById('p1');
  const list = d.getElementById('list');
  const order = Array.prototype.slice.call(list.children).map(n => n.id).join(',');
  const added = d.querySelector('[data-pe-insert="p4"]');
  const r = {
    text: p1.textContent,
    color: p1.style.color,
    gone: window.getComputedStyle(d.getElementById('gone')).display,
    added: added ? added.textContent : null,
    order,
    attr: d.getElementById('a').getAttribute('title')
  };
  const checks = [
    ['文字重放', r.text === '修改后的文字', r.text],
    ['样式重放', r.color === 'rgb(255, 0, 0)', r.color],
    ['删除重放', r.gone === 'none', r.gone],
    ['插入重放', r.added === '插入节点', r.added],
    ['排序重放', r.order === 'c,b,a', r.order],
    ['属性重放', r.attr === '属性已改', r.attr]
  ];
  let ok = true;
  checks.forEach(c => {
    console.log((c[1] ? 'PASS ' : 'FAIL ') + c[0] + ' -> ' + JSON.stringify(c[2]));
    if (!c[1]) ok = false;
  });
  console.log(ok ? '\nALL CHECKS PASSED' : '\nSOME CHECKS FAILED');
  window.close();
  process.exit(ok ? 0 : 1);
}, 420);
