/*
 * 快捷键设置的离线验证：不启动 Electron，也不改真实用户配置。
 * 1) src/shortcuts.js 的规则单测；
 * 2) stub electron 后 require 真实 main.js，验证 IPC / 菜单 / 持久化；
 * 3) jsdom 加载 index.html + shortcuts.js + editor.js，验证设置窗口交互。
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { JSDOM } = require('jsdom');

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed++;
}
function eq(actual, expected, message) {
  assert.strictEqual(actual, expected, message + '（实际：' + JSON.stringify(actual) + '）');
  passed++;
}

const S = require('../src/shortcuts.js');

// ---------- 1. 规则单测 ----------
eq(S.normalize('ctrl+s'), 'CmdOrCtrl+S', 'Ctrl 别名归一');
eq(S.normalize('CommandOrControl+Shift+P'), 'CmdOrCtrl+Shift+P', '修饰键顺序固定');
ok(S.validate('CmdOrCtrl+S').ok, '带主键的合法组合');
ok(S.validate('').ok, '空串表示不设置');
ok(S.validate('F1').ok, '功能键可单独使用');
ok(!S.validate('A').ok, '字母不能单独使用');
ok(!S.validate('Ctrl+Ctrl+S').ok, '修饰键重复被拒绝');
ok(!S.validate('Ctrl+S+A').ok, '多个主键被拒绝');
eq(S.fromKeyEvent({ key: '=', ctrlKey: true }), 'CmdOrCtrl+Plus', '等号录制为 Plus');
eq(S.fromKeyEvent({ key: 'Control' }), '', '纯修饰键不产生绑定');
eq(S.format('CmdOrCtrl+Minus', 'win32'), 'Ctrl+-', 'Windows 展示格式');
eq(S.format('CmdOrCtrl+S', 'darwin'), 'Cmd+S', 'macOS 展示格式');
eq(S.findConflicts({ a: 'CmdOrCtrl+S', b: 'Ctrl+s' }).length, 1, '别名冲突可识别');

// ---------- 2. stub electron 后加载真实 main.js ----------
const verifyHome = path.join(__dirname, '..', '.verify', 'shortcuts-home');
fs.rmSync(verifyHome, { recursive: true, force: true });
fs.mkdirSync(verifyHome, { recursive: true });
const oldConfig = path.join(verifyHome, 'userData', 'shortcuts.json');
fs.mkdirSync(path.dirname(oldConfig), { recursive: true });
fs.writeFileSync(oldConfig, JSON.stringify({ shortcuts: { open: 'Ctrl+N' } }));

const handlers = {};
let lastTemplate = null;
const electronStub = {
  app: {
    getPath(name) {
      if (name === 'userData') return path.join(verifyHome, 'userData');
      if (name === 'documents') return path.join(verifyHome, 'documents');
      if (name === 'temp') return path.join(verifyHome, 'temp');
      return verifyHome;
    },
    whenReady() { return Promise.resolve(); },
    on() {},
    quit() {}
  },
  BrowserWindow: function () {
    this.loadFile = function () {};
    this.webContents = { send() {}, on() {} };
    this.on = function () {};
  },
  Menu: {
    buildFromTemplate(template) { lastTemplate = template; return { template }; },
    setApplicationMenu(menu) { lastTemplate = menu && menu.template; }
  },
  ipcMain: { handle(channel, fn) { handlers[channel] = fn; } },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: { openExternal() {} }
};
electronStub.BrowserWindow.getAllWindows = function () { return []; };

const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return electronStub;
  return originalLoad.apply(this, arguments);
};
const main = require('../main.js');
Module._load = originalLoad;

function findItem(template, label) {
  if (!template) return null;
  for (const entry of template) {
    if (entry.label === label) return entry;
    if (entry.submenu) {
      const found = findItem(entry.submenu, label);
      if (found) return found;
    }
  }
  return null;
}
function findMenu(template, label) {
  const entry = findItem(template, label);
  return entry && entry.submenu ? entry.submenu : null;
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

(async function runMainTests() {
  await tick(); // 等 app.whenReady().then(createWindow) 建好初始菜单

  const migrated = await handlers['get-shortcuts']();
  eq(S.normalize(migrated.shortcuts.open), 'CmdOrCtrl+N', '保留旧配置中的 Ctrl+N');
  eq(migrated.shortcuts.new, '', '旧配置有冲突时禁用新建默认键');
  eq(findItem(lastTemplate, '新建原型…').accelerator, undefined, '冲突时新建菜单无 accelerator');
  const migratedSaved = await handlers['save-shortcuts']({}, { shortcuts: { help: 'F2' } });
  eq(migratedSaved.shortcuts.open, 'Ctrl+N', '保存其他快捷键时保留旧绑定');
  eq(migratedSaved.shortcuts.new, '', '保存其他快捷键时新建仍保持禁用');
  await handlers['reset-shortcuts']();

  eq(main.SHORTCUT_ACTIONS.length, 24, '共 24 个可配置项');
  eq(main.ACTION_LABELS.new, '新建原型', '新建动作名称');
  ok(main.SHORTCUT_ACTIONS.some(a => a.action === 'ai-quick' && a.default === 'CmdOrCtrl+K'), 'AI 快捷输入默认 Ctrl+K');
  ok(main.SHORTCUT_ACTIONS.some(a => a.action === 'ai-settings' && a.default === ''), 'AI 设置无默认快捷键');
  const defaults = main.defaultShortcuts();
  eq(defaults.open, 'CmdOrCtrl+O', '打开默认值');
  eq(defaults.new, 'CmdOrCtrl+N', '新建默认值');
  eq(defaults.help, 'F1', '帮助默认值');
  eq(defaults['mode-interact'], 'CmdOrCtrl+I', '交互模式默认值');
  eq(defaults['toggle-inspector'], 'CmdOrCtrl+Alt+B', '属性面板收起默认 Ctrl+Alt+B');
  // 旧配置里用户已把 Ctrl+Alt+B 绑给其他动作时，保留用户绑定，新动作的默认键让位。
  const migratedInspector = main.normalizeShortcutMap({ 'mode-pan': 'CmdOrCtrl+Alt+B' });
  eq(migratedInspector['mode-pan'], 'CmdOrCtrl+Alt+B', '旧配置占用 Ctrl+Alt+B 时保留用户绑定');
  eq(migratedInspector['toggle-inspector'], '', '属性面板默认键冲突时禁用');
  eq(main.normalizeShortcutMap({ help: 'F2' })['toggle-inspector'], 'CmdOrCtrl+Alt+B', '旧配置缺少该键时启用默认键');

  const meta = await handlers['get-shortcuts']();
  ok(meta.ok && meta.actions.length === 24, 'get-shortcuts 返回完整动作表');
  const fileMenu = findMenu(lastTemplate, '文件');
  eq(fileMenu[0].label, '新建原型…', '新建位于文件菜单首项');
  eq(fileMenu[0].accelerator, 'CmdOrCtrl+N', '新建菜单使用 Ctrl+N');
  const settingsMenu = findMenu(lastTemplate, '设置');
  ok(!!settingsMenu, '菜单中出现顶层设置菜单');
  ok(!!findItem(settingsMenu, '快捷键设置…'), '快捷键设置项在设置菜单中');
  ok(!!findItem(settingsMenu, '指定浏览器…'), '指定浏览器项在设置菜单中');
  ok(!!findItem(settingsMenu, '改用系统默认浏览器'), '系统默认浏览器项在设置菜单中');
  ok(!findItem(findMenu(lastTemplate, '文件'), '指定浏览器…') &&
     !findItem(findMenu(lastTemplate, '文件'), '改用系统默认浏览器'), '文件菜单不再含浏览器配置');
  ok(!findItem(findMenu(lastTemplate, '帮助'), '快捷键设置…'), '帮助菜单不再含快捷键设置');
  ok(!!findItem(findMenu(lastTemplate, '帮助'), '快捷键说明'), '帮助菜单保留快捷键说明');

  // 合法修改：菜单 accelerator 必须立刻跟着变。
  const changed = Object.assign({}, defaults, { open: 'CmdOrCtrl+Shift+O' });
  const saved = await handlers['save-shortcuts']({}, { shortcuts: changed });
  ok(saved.ok, '合法组合可保存：' + (saved.error || ''));
  eq(findItem(lastTemplate, '打开原型…').accelerator, 'CmdOrCtrl+Shift+O', '保存后菜单 accelerator 生效');
  const reread = main.loadShortcuts();
  eq(reread.open, 'CmdOrCtrl+Shift+O', '配置可从磁盘读回');

  // 部分提交时也要和「当前生效的自定义绑定」比对，不能只跟出厂默认比。
  const partialConflict = await handlers['save-shortcuts']({}, {
    shortcuts: { save: 'CmdOrCtrl+Shift+O' }
  });
  ok(!partialConflict.ok && partialConflict.error.includes('打开原型'), '与已有自定义绑定冲突也被拒绝');

  // 冲突：Ctrl+S 已属于保存并覆盖，必须拒绝并说明双方名称。
  const conflict = await handlers['save-shortcuts']({}, { shortcuts: Object.assign({}, defaults, { open: 'CmdOrCtrl+S' }) });
  ok(!conflict.ok, '重复绑定被拒绝');
  ok(conflict.error.includes('打开原型') && conflict.error.includes('保存并覆盖'), '错误提示含冲突双方中文名');

  // 非法：字母不能单独使用。
  const invalid = await handlers['save-shortcuts']({}, { shortcuts: Object.assign({}, defaults, { open: 'A' }) });
  ok(!invalid.ok && invalid.error.includes('字母'), '非法组合被拒绝并给出原因');

  // 空值：清空后不向 Electron 传 accelerator。
  const cleared = await handlers['save-shortcuts']({}, { shortcuts: Object.assign({}, defaults, { open: '' }) });
  ok(cleared.ok, '空值表示禁用');
  eq(findItem(lastTemplate, '打开原型…').accelerator, undefined, '禁用后菜单无 accelerator');

  // 录制期间所有 accelerator 都必须撤掉，结束后恢复。
  await handlers['set-shortcut-capture']({}, { on: true });
  eq(findItem(lastTemplate, '保存并覆盖').accelerator, undefined, '录制中抑制已有快捷键');
  await handlers['set-shortcut-capture']({}, { on: false });
  eq(findItem(lastTemplate, '保存并覆盖').accelerator, 'CmdOrCtrl+S', '录制结束恢复快捷键');

  // 恢复默认：菜单回到出厂值，磁盘配置清除。
  const reset = await handlers['reset-shortcuts']();
  ok(reset.ok, '恢复默认成功');
  eq(findItem(lastTemplate, '打开原型…').accelerator, 'CmdOrCtrl+O', '恢复默认后菜单生效');
  eq(main.loadShortcuts().open, 'CmdOrCtrl+O', '恢复默认后磁盘读回默认值');

  // ---------- 3. jsdom 界面交互 ----------
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'file:///proto-editor/index.html' });
  const win = dom.window;
  let savedPayload = null;
  let captured = [];
  let menuHandler = null;
  // 模拟主进程：get-shortcuts 每次返回最近一次保存的结果，否则无法验证冲突。
  let uiShortcuts = main.defaultShortcuts();
  win.pe = {
    getRuntime: () => Promise.resolve({ injectUrl: 'file:///inject.js', source: '' }),
    getShortcuts: () => Promise.resolve({
      ok: true, actions: main.SHORTCUT_ACTIONS, shortcuts: Object.assign({}, uiShortcuts), platform: 'win32'
    }),
    saveShortcuts: (shortcuts) => {
      savedPayload = shortcuts;
      uiShortcuts = Object.assign({}, shortcuts);
      return Promise.resolve({ ok: true, persisted: true, shortcuts });
    },
    resetShortcuts: () => {
      uiShortcuts = main.defaultShortcuts();
      return Promise.resolve({ ok: true, shortcuts: uiShortcuts });
    },
    setShortcutCapture: (on) => { captured.push(on); return Promise.resolve({ ok: true }); },
    getBrowser: () => Promise.resolve({ browser: '' }),
    onMenuAction: (fn) => { menuHandler = fn; },
    cleanupPreview: () => {},
    openFile: () => Promise.resolve(null),
    saveFile: () => Promise.resolve({ ok: true }),
    saveFileAs: () => Promise.resolve({ ok: true }),
    writePreview: () => Promise.resolve({ ok: true }),
    cleanupPreview2: () => {}
  };
  win.eval(fs.readFileSync(path.join(__dirname, '..', 'src', 'shortcuts.js'), 'utf8'));
  win.eval(fs.readFileSync(path.join(__dirname, '..', 'src', 'component-library.js'), 'utf8'));
  ok(!!win.PEShortcuts, '页面可用 PEShortcuts');
  win.eval(fs.readFileSync(path.join(__dirname, '..', 'src', 'editor.js'), 'utf8'));
  const interact = win.document.getElementById('btn-mode-interact');
  menuHandler('mode-interact');
  eq(interact.getAttribute('aria-pressed'), 'true', 'Ctrl+I 对应的菜单动作进入交互模式');
  menuHandler('mode-interact');
  eq(win.document.getElementById('btn-mode-edit').getAttribute('aria-pressed'), 'true', '再次触发 Ctrl+I 对应的菜单动作切回编辑');
  await tick();

  const doc = win.document;
  const click = (el) => el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  const press = (key, opts) => doc.dispatchEvent(new win.KeyboardEvent('keydown', Object.assign({
    key, bubbles: true, cancelable: true
  }, opts || {})));
  const mask = doc.getElementById('shortcut-mask');
  const list = doc.getElementById('shortcut-list');

  eq(mask.hidden, true, '设置窗口默认隐藏');
  menuHandler('shortcut-settings');
  await tick();
  eq(mask.hidden, false, '菜单动作打开设置窗口');
  eq(list.children.length, 24, '设置窗口列出 24 行');
  ok(list.textContent.includes('切换到交互模式'), '列表含交互模式说明');

  const firstRecord = list.querySelector('button.shortcut-record[data-action="open"]');
  click(firstRecord);
  eq(captured[captured.length - 1], true, '录制开始抑制原生菜单');
  // 录制键避开已被 AI 快捷输入占用的 Ctrl+K
  press('j', { ctrlKey: true });
  const openRow = list.querySelector('button.shortcut-record[data-action="open"]').closest('.shortcut-row');
  eq(openRow.querySelector('.shortcut-key').textContent, 'Ctrl+J', '录制结果写入草稿并展示');
  ok(doc.getElementById('shortcut-msg').textContent.includes('已录制'), '录制成功有中文反馈');
  eq(captured[captured.length - 1], false, '录制结束恢复原生菜单');

  click(doc.getElementById('btn-shortcut-save'));
  await tick();
  eq(savedPayload.open, 'CmdOrCtrl+J', '保存 payload 使用规范化组合');
  eq(mask.hidden, true, '保存成功后关闭窗口');

  // 冲突提示：把「保存并覆盖」也录成 Ctrl+J 应被拒绝。
  menuHandler('shortcut-settings');
  await tick();
  click(list.querySelector('button.shortcut-record[data-action="save"]'));
  press('j', { ctrlKey: true });
  ok(doc.getElementById('shortcut-msg').textContent.includes('已被'), '界面拒绝重复绑定');
  press('Escape');
  ok(doc.getElementById('shortcut-msg').textContent.includes('已取消录制'), '录制中 Esc 只取消录制');
  eq(mask.hidden, false, '取消录制后窗口仍打开');
  press('Escape');
  eq(mask.hidden, true, '未录制时 Esc 关闭设置窗口');
  dom.window.close();

  console.log('verify-shortcuts: ' + passed + ' 项断言全部通过');
})().catch((err) => {
  console.error('verify-shortcuts 失败: ' + (err && err.stack || err));
  process.exitCode = 1;
});
