const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pe-export-'));
const file = path.join(dir, 'original.html'), output = path.join(dir, 'export.html');
const handlers = {}, calls = [];
let unresolvedChoice = 0, outputPath = output, widgetChoice = 0, widgetMode = false, interactiveChoice = false;
const electron = { app: { whenReady: () => new Promise(() => {}), on() {}, getPath: () => dir },
  BrowserWindow: class { static getAllWindows() { return []; } },
  ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
  dialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
    showSaveDialog: async () => ({ canceled: false, filePath: outputPath }),
    showMessageBox: async (_window, options) => options.title === '静态导出选项' ? {response: 1, checkboxChecked: interactiveChoice} : options.title === '内置组件交互' ? {response: widgetChoice} : {response: unresolvedChoice}
  } };
const build = async function (options) { calls.push(options); return { html: '<!doctype html><html><body>静态内容</body></html>', unresolved: widgetMode ? [] : [{ patch: {type:'text', selector:'#dynamic', value:'变更'}, reason:'目标不存在' }], widgetCount: widgetMode ? 1 : 0 };  };
const load = Module._load;
Module._load = function (name) { if (name === 'electron') return electron; if (name === './src/static-export.js') return { build }; return load.apply(this, arguments); };
require('../main');
(async function () {
  fs.writeFileSync(file, '<html><body>原文</body></html>');
  const opened = await handlers['open-file']();
  assert(handlers['export-static'], '应提供导出处理器');
  const payload = {path:file, revision:opened.revision, patches:[{type:'text', selector:'#dynamic', value:'变更'}]};
  unresolvedChoice = 0;
  let result = await handlers['export-static'](null, payload);
  assert(result && result.ok && !fs.readFileSync(output,'utf8').includes('PROTO_EDITOR_PATCH_START'), '跳过动态补丁时输出干净 HTML');
  unresolvedChoice = 1;
  result = await handlers['export-static'](null, payload);
  assert(result && result.ok && fs.readFileSync(output,'utf8').includes('PROTO_EDITOR_PATCH_START'), '选择保留运行时时注入未固化补丁');
  assert(calls.some(call => call.keepInsertIds), '保留运行时也保留插入标识');
  interactiveChoice = true;
  result = await handlers['export-static'](null, payload);
  const interactiveHtml = fs.readFileSync(output, 'utf8');
  assert(result.ok && result.interactive && result.runtimeKept, '可交互版本应标记 interactive 并保留运行时');
  assert(interactiveHtml.includes('PROTO_EDITOR_PATCH_START') && interactiveHtml.includes('__PE_WIDGET_RUNTIME_READY__'), '可交互版本注入未固化补丁和组件运行时');
  interactiveChoice = false;
  widgetMode = true; widgetChoice = 1;
  result = await handlers['export-static'](null, payload);
  assert(result.ok && result.runtimeKept && fs.readFileSync(output, 'utf8').includes('__PE_WIDGET_RUNTIME_READY__'), '内置组件可选择保留运行时');
  widgetChoice = 0;
  result = await handlers['export-static'](null, payload);
  assert(result.ok && !result.runtimeKept && !fs.readFileSync(output, 'utf8').includes('PROTO_EDITOR_PATCH_START'), '内置组件可只保留静态外观');
  outputPath = file;
  result = await handlers['export-static'](null, payload);
  assert(result && !result.ok && fs.readFileSync(file,'utf8').includes('原文'), '导出不能覆盖原文件');
  fs.writeFileSync(file, '外部修改');
  result = await handlers['export-static'](null, payload);
  assert(result && result.externalModified, '文件变更后应阻止导出旧状态');
  Module._load = load;
  console.log('静态导出选项、动态补丁及版本保护检查通过');
})().catch(function (error) { Module._load = load; console.error(error); process.exitCode = 1; });
