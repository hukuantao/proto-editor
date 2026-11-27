// 用 stub 的 electron 模块加载真实 main.js，在目标原型的"副本"上跑完整 打开→保存→再打开 流程，
// 再用 jsdom 加载保存后的副本，断言注入不影响原型自身脚本且补丁可重放。绝不改动原始文件。
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');

// 默认使用仓库内的样例，也允许手动指定原型与副本路径。
const customSource = process.env.TARGET_ORIG;
const customCopy = process.env.TARGET_COPY;
if (Boolean(customSource) !== Boolean(customCopy)) throw new Error('请同时设置 TARGET_ORIG 和 TARGET_COPY');
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-pipeline-'));
const src = customSource || path.join(__dirname, 'fixtures', 'pipeline.html');
const dst = customCopy || path.join(workDir, 'pipeline-copy.html');
const handlers = {};
const appStub = {
  // 隔离最近打开与日志。此脚本通过 IPC 处理器测试文件流程。
  getPath: () => workDir,
  whenReady: () => new Promise(() => {}),
  on: () => {},
  quit: () => {}
};
const electronStub = {
  app: appStub,
  BrowserWindow: function () { return { loadFile: () => {} }; },
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; }, on: () => {} },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [dst] }) }
};
const origLoad = Module._load;
Module._load = function (req, parent, isMain) {
  if (req === 'electron') return electronStub;
  return origLoad.apply(this, arguments);
};
require('../main.js');
Module._load = origLoad;

(async () => {
  if (!fs.existsSync(src)) throw new Error('原始文件不存在: ' + src);
  // 副本必须是新文件，避免覆盖已有文件或通过硬链接改写原型。
  fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
  console.log('原始文件大小:', fs.statSync(src).size, '字节（仅复制，未改动）');

  // 1) 通过 open-file 处理器读取副本
  const opened = await handlers['open-file']();
  if (!opened) throw new Error('open-file 返回 null');
  console.log('open-file: 读取 OK, 初始补丁数 =', opened.patches.length);

  // 2) 构造补丁并保存
  const patches = [
    { id: 't1', type: 'text', selector: customSource ? 'body' : '#message', value: '占位' },
    { id: 's1', type: 'style', selector: 'body', css: { outline: '1px solid rgb(1, 2, 3)' } },
    { id: 'd1', type: 'delete', selector: customSource ? 'script' : '#obsolete' }
  ];
  const saved = await handlers['save-file'](null, { path: dst, patches });
  console.log('save-file:', JSON.stringify(saved));
  if (!saved.ok || !fs.existsSync(dst + '.bak')) throw new Error('保存或备份失败');
  const savedHtml = fs.readFileSync(dst, 'utf8');
  if (savedHtml.indexOf('<!-- PROTO_EDITOR_PATCH_START -->') === -1) throw new Error('缺少注入块');
  console.log('保存后文件大小:', savedHtml.length, '字节; .bak 存在: 是');

  // 3) 再次打开，应读回刚才的补丁（验证 extractPatches 正则正确）
  const reopened = await handlers['open-file']();
  console.log('再次打开: 读回补丁数 =', reopened.patches.length);
  if (reopened.patches.length !== patches.length) throw new Error('extractPatches 未能读回补丁');

  // 4) 幂等性：把已保存的内容再保存一次，注入块不应叠加
  const savedAgain = await handlers['save-file'](null, { path: dst, patches });
  if (!savedAgain.ok) throw new Error('二次保存失败');
  const twice = fs.readFileSync(dst, 'utf8');
  const cnt = twice.split('<!-- PROTO_EDITOR_PATCH_START -->').length - 1;
  console.log('二次保存后注入块数量:', cnt);
  if (cnt !== 1) throw new Error('注入块叠加');

  // 5) jsdom 加载保存后的副本：原型自身脚本不应报错，注入 runtime 应执行
  const errors = [];
  const dom = new JSDOM(twice, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: new (require('jsdom').VirtualConsole)().on('jsdomError', e => errors.push(e.message))
  });
  try {
    await new Promise(r => setTimeout(r, 200));
    const w = dom.window;
    if (w.document.body.style.outline !== '1px solid rgb(1, 2, 3)') throw new Error('样式补丁未重放');
    if (!customSource) {
      if (w.document.getElementById('message').textContent !== '占位') throw new Error('文字补丁未重放');
      if (w.getComputedStyle(w.document.getElementById('obsolete')).display !== 'none') throw new Error('删除补丁未重放');
      w.document.getElementById('toggle').click();
      if (w.document.getElementById('state').textContent !== '已点击') throw new Error('原型交互未保留');
    }
    if (errors.length) throw new Error('原型脚本执行报错：' + errors.slice(0, 3).join('，'));
  } finally {
    dom.window.close();
  }

  console.log('\nSAVE-REOPEN PIPELINE PASSED');
})().catch(e => {
  console.error('PIPELINE FAILED:', e.message);
  process.exitCode = 1;
}).finally(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
});
