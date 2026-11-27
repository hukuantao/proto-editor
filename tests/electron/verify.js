// 端到端验证：构造注入后的 HTML，用无头 Electron 加载，断言补丁真实生效，
// 特别是"原型 render() 整体重绘后补丁仍在"这一核心机制。
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

// Electron 与 jsdom 各用独立样例，避免两个入口同时运行时覆盖 HTML。
const DIR = path.join(__dirname, '../..', '.verify', 'electron');
const TEST_HTML = path.join(DIR, 'case.html');

const BS = String.fromCharCode(92);
const START = '<!-- PROTO_EDITOR_PATCH_START -->';
const END = '<!-- PROTO_EDITOR_PATCH_END -->';

function buildInjection(patches) {
  const runtime = fs.readFileSync(path.join(__dirname, '../..', 'src', 'runtime.js'), 'utf8');
  const json = JSON.stringify(patches).split('<').join(BS + 'u003c');
  return [START,
    '<script id="proto-editor-patch-data">window.__PROTO_EDITOR_PATCHES__=' + json + ';</script>',
    '<script id="proto-editor-runtime">', runtime, '</script>', END].join('\n');
}

// 模拟原型整体重绘，由测试控制两次 DOM 替换的时机。
const base = [
  '<!doctype html><html><head><meta charset="utf-8"></head><body>',
  '<div id="main"><p id="p1">原始文字</p><ul id="list">',
  '<li id="a">A</li><li id="b">B</li><li id="c">C</li></ul>',
  '<div id="gone">删除我</div></div>',
  '<script>',
  'window.redrawPrototype = function(){',
  '  document.getElementById("main").innerHTML =',
  '    \'<p id="p1">原始文字</p><ul id="list">\' +',
  '    \'<li id="a">A</li><li id="b">B</li><li id="c">C</li></ul>\' +',
  '    \'<div id="gone">删除我</div>\';',
  '};',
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

fs.mkdirSync(DIR, { recursive: true });
const out = base.replace('</body>', buildInjection(patches) + '\n</body>');
fs.writeFileSync(TEST_HTML, out, 'utf8');
fs.writeFileSync(path.join(DIR, 'patches.json'), JSON.stringify(patches, null, 2), 'utf8');

// 使用测试专用的用户数据目录，文件加载或断言失败时返回非零退出码。
app.setPath('userData', DIR);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(TEST_HTML);
  const r = await win.webContents.executeJavaScript(`(async function(){
    for (var i = 0; i < 2; i++) {
      window.redrawPrototype();
      if (document.getElementById('p1').textContent !== '原始文字') throw new Error('样例未重绘');
      // 重放使用 60 毫秒防抖，每次重绘后都留出重放时间。
      await new Promise(function (resolve) { setTimeout(resolve, 160); });
      if (document.getElementById('p1').textContent !== '修改后的文字') throw new Error('重绘后未恢复文字');
    }
    var p1 = document.getElementById('p1');
    var list = document.getElementById('list');
    var order = Array.prototype.slice.call(list.children).map(function(n){return n.id;}).join(',');
    var added = document.querySelector('[data-pe-insert="p4"]');
    return {
      text: p1.textContent,
      color: p1.style.color,
      gone: getComputedStyle(document.getElementById('gone')).display,
      added: added ? added.textContent : null,
      order: order,
      attr: document.getElementById('a').getAttribute('title')
    };
  })()`);
  const checks = [
    ['文字重放', r.text === '修改后的文字', r.text],
    ['样式重放', r.color === 'rgb(255, 0, 0)', r.color],
    ['删除重放', r.gone === 'none', r.gone],
    ['插入重放', r.added === '插入节点', r.added],
    ['排序重放', r.order === 'c,b,a', r.order],
    ['属性重放', r.attr === '属性已改', r.attr]
  ];
  checks.forEach(c => {
    console.log((c[1] ? 'PASS ' : 'FAIL ') + c[0] + ' -> ' + JSON.stringify(c[2]));
  });
  const ok = checks.every(c => c[1]);
  console.log(ok ? '\nALL CHECKS PASSED' : '\nSOME CHECKS FAILED');
  app.exit(ok ? 0 : 1);
}).catch(e => {
  console.error('VERIFY ERROR', e);
  app.exit(1);
});
