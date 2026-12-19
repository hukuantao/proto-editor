const { app, BrowserWindow, ipcMain, dialog, Menu, shell, net, safeStorage } = require('electron');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const childProcess = require('child_process');
const aiProtocol = require('./src/ai-protocol');
// 快捷键规则的唯一实现：菜单、设置窗口、校验共用，避免两边判断不一致。
const PE_SHORTCUTS = require('./src/shortcuts.js');

// 注入内容的边界标记：重复保存时先剥离旧注入，避免补丁层层叠加。
const START = '<!-- PROTO_EDITOR_PATCH_START -->';
const END = '<!-- PROTO_EDITOR_PATCH_END -->';
const BS = String.fromCharCode(92);   // 反斜杠，避免源码转义歧义
const NL = String.fromCharCode(10);   // 换行
const BLANK_PROTOTYPE = '<!DOCTYPE html>\n<html><head><meta charset="UTF-8"></head><body></body></html>\n';

let mainWindow;
// 仅允许本窗口登记已打开的原型或由主进程写出的预览路径。
const openedPreviewSources = new Set();
function previewPathKey(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
// 恢复服务使用与预览一致的已打开文件授权。
const recoveryService = require('./recovery-service')(ipcMain, {
  app: app, opened: openedPreviewSources, pathKey: previewPathKey, log: logLine,
  dialog: dialog, getWindow: function () { return mainWindow; }
});
// AI 助手：agent 只在主进程启动；只接受编辑器主窗口主框架发来的请求。
// 发送者必须是主窗口 webContents 且来自主框架，预览 webview 等子框架一律拒绝。
function isEditorMainFrame(event) {
  const contents = mainWindow && mainWindow.webContents;
  const frame = event && event.senderFrame;
  const mainFrame = contents && contents.mainFrame;
  if (!contents || !event || event.sender !== contents || !frame || !mainFrame) return false;
  return frame === mainFrame || (Number.isInteger(frame.processId) && Number.isInteger(frame.routingId) &&
    frame.processId === mainFrame.processId && frame.routingId === mainFrame.routingId);
}
const aiService = require('./ai-service')(ipcMain, {
  app: app, log: logLine, dialog: dialog, getWindow: function () { return mainWindow; },
  isTrustedSender: isEditorMainFrame,
  // 直连模型服务商走 Chromium 网络栈，自动使用系统代理；API Key 用系统钥匙串加密保存。
  fetch: function (url, init) { return net.fetch(url, init); },
  safeStorage: safeStorage,
  // 测试覆盖 PE_AI_AGENT_OVERRIDE 只在未打包的开发环境生效。
  allowAgentOverride: !app.isPackaged
});
require('./ai-sessions')(ipcMain, {
  app: app, log: logLine, isTrustedSender: isEditorMainFrame, isPrivacyAcknowledged: aiService.isPrivacyAcknowledged,
  confirmDelete: async function () {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'question', message: '删除当前 AI 会话？',
      buttons: ['删除', '取消'], defaultId: 1, cancelId: 1, noLink: true
    });
    return result.response === 0;
  }
});
if (app.on) app.on('will-quit', function () { aiService.cancelAll(); });
// 版本信息与更新检查：从 GitHub Releases 获取最新安装包。
const updateService = require('./update-service').create(ipcMain, {
  app: app, net: net, shell: shell, log: logLine,
  getWindow: function () { return mainWindow; }
});
// 退出提醒：渲染层每次补丁/保存后同步脏状态；主进程关闭窗口时据此询问。
let rendererDirty = false;
let closingConfirmed = false;
if (ipcMain.on) {
  ipcMain.on('set-dirty', function (event, dirty) { rendererDirty = !!dirty; });
}

function confirmClose(event) {
  if (closingConfirmed) return;
  if (!rendererDirty) { recoveryService.closeActive(); return; }
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  var choice = 1;
  if (dialog.showMessageBoxSync) {
    choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['保存', '不保存', '取消'],
      defaultId: 0,
      cancelId: 2,
      title: '未保存的修改',
      message: '当前原型有未保存的修改，是否保存后再退出？',
      detail: '选择“取消”可返回继续编辑。'
    });
  }
  if (choice === 2) return;
  if (choice === 1) {
    recoveryService.closeActive();
    closingConfirmed = true;
    if (mainWindow && mainWindow.close) mainWindow.close();
    return;
  }
  // 保存后退出：executeJavaScript 返回 Promise，等渲染层写完再真正关闭。
  var contents = mainWindow && mainWindow.webContents;
  if (!contents || !contents.executeJavaScript) {
    recoveryService.closeActive();
    closingConfirmed = true;
    if (mainWindow && mainWindow.close) mainWindow.close();
    return;
  }
  try {
    Promise.resolve(contents.executeJavaScript(
      'window.__peSaveForClose && window.__peSaveForClose()'
    )).then(function (ok) {
      if (ok !== false) {
        recoveryService.closeActive();
        closingConfirmed = true;
        if (mainWindow && mainWindow.close) mainWindow.close();
      }
    }).catch(function () { /* 保存失败时保持窗口打开 */ });
  } catch (e) { /* 保存失败时保持窗口打开 */ }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1680,
    height: 1000,
    minWidth: 1200,
    minHeight: 720,
    title: '高保真原型可视化编辑器',
    // 窗口与任务栏图标取自生成的品牌图标，开发与打包运行时路径不同。
    icon: path.join(__dirname, 'src', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true
    }
  });
  // 原型页面不可信，guest 只允许使用编辑器自己的沙箱预加载脚本。
  if (mainWindow.webContents && mainWindow.webContents.on) {
    // 宿主始终显示本地编辑界面，原型跳转仍由 guest 自行处理。
    mainWindow.webContents.on('will-navigate', function (event, destination) {
      try {
        var actual = new URL(destination), expected = new URL(pathToFileURL(path.join(__dirname, 'src', 'index.html')).href);
        if (actual.protocol === expected.protocol && actual.host === expected.host && actual.pathname === expected.pathname && !actual.search) return;
      } catch (e) { /* 无效地址不能作为宿主页面。 */ }
      event.preventDefault();
    });
    mainWindow.webContents.on('will-attach-webview', function (event, preferences, params) {
      var expected = path.join(__dirname, 'src', 'inject.js');
      function allowedPreload(value) {
        if (!value) return true;
        try {
          var actual = /^file:/i.test(value) ? fileURLToPath(value) : value;
          return previewPathKey(actual) === previewPathKey(expected);
        } catch (e) { return false; }
      }
      if (!allowedPreload(params.preload) || !allowedPreload(preferences.preload) || (params.allowpopups !== undefined && params.allowpopups !== false && params.allowpopups !== 'false')) {
        event.preventDefault(); return;
      }
      preferences.preload = expected;
      preferences.contextIsolation = true; preferences.nodeIntegration = false; preferences.sandbox = true;
      preferences.webSecurity = true; preferences.allowRunningInsecureContent = false;
      preferences.nodeIntegrationInSubFrames = false; preferences.nodeIntegrationInWorker = false;
      preferences.webviewTag = false; preferences.experimentalFeatures = false;
    });
  }
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
  if (mainWindow.webContents && mainWindow.webContents.once) {
    mainWindow.webContents.once('did-finish-load', function () { updateService.autoCheck(3000); });
  }
  closingConfirmed = false;
  rendererDirty = false;
  recoveryService.resetForWindow();
  if (mainWindow.on) mainWindow.on('close', confirmClose);
  // 每次创建窗口都读一遍磁盘配置，保证外部改动/恢复默认后菜单与设置窗口一致。
  currentShortcuts = loadShortcuts();
  buildAppMenu(currentShortcuts);
}

// ---------- 可配置快捷键 ----------
// 顺序即菜单/设置窗口的展示顺序，也是磁盘配置出现冲突时的优先级（靠前者优先）。
// default 必须与改造前的原生菜单 accelerator 完全一致，保证老用户升级后手感不变。
const SHORTCUT_ACTIONS = [
  { action: 'new', label: '新建原型', default: 'CmdOrCtrl+N', description: '创建并编辑空白 HTML 原型' },
  { action: 'open', label: '打开原型…', default: 'CmdOrCtrl+O', description: '选择要编辑的 HTML 原型文件' },
  { action: 'save', label: '保存并覆盖', default: 'CmdOrCtrl+S', description: '写回原文件，写入前生成 .bak 备份' },
  { action: 'save-as', label: '另存为…', default: 'CmdOrCtrl+Shift+S', description: '把当前改动另存为新文件' },
  { action: 'preview', label: '预览原型（浏览器）', default: 'CmdOrCtrl+P', description: '用浏览器打开磁盘上的原型文件' },
  { action: 'pick-browser', label: '指定浏览器…', default: 'CmdOrCtrl+Shift+P', description: '选择用于预览的浏览器程序' },
  { action: 'undo', label: '撤销', default: 'CmdOrCtrl+Z', description: '回退上一步修改' },
  { action: 'redo', label: '重做', default: 'CmdOrCtrl+Y', description: '恢复已撤销的修改' },
  { action: 'zoom-in', label: '放大', default: 'CmdOrCtrl+Plus', description: '放大画布' },
  { action: 'zoom-out', label: '缩小', default: 'CmdOrCtrl+Minus', description: '缩小画布' },
  { action: 'zoom-reset', label: '实际大小（100%）', default: 'CmdOrCtrl+0', description: '恢复 100% 并归位画布' },
  { action: 'mode-edit', label: '切换到编辑模式', default: '', description: '鼠标用于选中与编辑元素' },
  { action: 'mode-pan', label: '切换到平移模式', default: '', description: '拖拽移动画布本身' },
  { action: 'mode-interact', label: '切换到交互模式（测试原型按钮）', default: 'CmdOrCtrl+I', description: '原型按钮恢复可点击' },
  { action: 'toggle-mode', label: '切换编辑 / 平移', default: 'CmdOrCtrl+E', description: '在编辑与平移之间切换' },
  { action: 'toggle-library', label: '显示 / 隐藏组件库', default: 'CmdOrCtrl+B', description: '收起或展开左侧组件库' },
  { action: 'toggle-inspector', label: '显示 / 隐藏属性面板', default: 'CmdOrCtrl+Alt+B', description: '收起或展开右侧属性面板' },
  { action: 'delete', label: '删除所选元素', default: 'Delete', description: '删除当前选中的原型元素' },
  { action: 'cancel-place', label: '取消放置', default: 'Esc', description: '退出组件放置状态' },
  { action: 'help', label: '快捷键说明', default: 'F1', description: '打开快捷键速查' },
  { action: 'shortcut-settings', label: '快捷键设置…', default: '', description: '打开快捷键设置窗口' },
  { action: 'ai-quick', label: 'AI 修改所选元件…', default: 'CmdOrCtrl+K', description: '打开 AI 快捷输入框，修改当前选中的元件' },
  { action: 'ai-settings', label: 'AI 助手设置…', default: '', description: '管理模型服务商、默认模型和超时时间' },
  { action: 'default-browser', label: '改用系统默认浏览器', default: '', description: '清除已指定的预览浏览器' }
];
const ACTION_LABELS = {};
SHORTCUT_ACTIONS.forEach(function (d) { ACTION_LABELS[d.action] = d.label; });

function defaultShortcuts() {
  var map = {};
  SHORTCUT_ACTIONS.forEach(function (d) { map[d.action] = d.default || ''; });
  return map;
}

// 版本升级后新增、且带默认键的动作；旧配置里没有它们时按“后分配”处理。
var LATE_DEFAULT_ACTIONS = ['new', 'toggle-inspector'];

// 只接受已知动作、合法组合；重复绑定时靠前的动作保留，后者回退默认值（默认值也冲突则禁用）。
function normalizeShortcutMap(map) {
  var result = defaultShortcuts();
  var used = {};
  if (!map || typeof map !== 'object') return result;
  // 旧配置缺少后加的动作时，先分配已有绑定，最后才尝试启用这些动作的默认键，
  // 避免用户已占用的组合（如 Ctrl+Alt+B）被新默认键挤掉。
  var lateDefaults = {};
  LATE_DEFAULT_ACTIONS.forEach(function (action) {
    if (Object.prototype.hasOwnProperty.call(map, action) || !result[action]) return;
    lateDefaults[action] = result[action];
    result[action] = '';
  });
  SHORTCUT_ACTIONS.forEach(function (d) {
    var n = PE_SHORTCUTS.normalize(result[d.action]);
    if (n && !used[n]) used[n] = d.action;
  });
  SHORTCUT_ACTIONS.forEach(function (d) {
    if (!Object.prototype.hasOwnProperty.call(map, d.action)) return;
    var value = map[d.action];
    if (typeof value !== 'string' || !PE_SHORTCUTS.validate(value).ok) return;
    var n = PE_SHORTCUTS.normalize(value);
    var old = PE_SHORTCUTS.normalize(result[d.action]);
    if (old && used[old] === d.action) delete used[old];
    if (n && used[n] && used[n] !== d.action) {
      // 回退到默认值；默认值同样被占用时只能禁用，不能把冲突带给 Electron 菜单。
      var fallback = d.default || '';
      if (PE_SHORTCUTS.normalize(fallback) && used[PE_SHORTCUTS.normalize(fallback)] &&
          used[PE_SHORTCUTS.normalize(fallback)] !== d.action) fallback = '';
      value = fallback;
      n = PE_SHORTCUTS.normalize(value);
    }
    result[d.action] = value;
    if (n && !used[n]) used[n] = d.action;
  });
  Object.keys(lateDefaults).forEach(function (action) {
    var n = PE_SHORTCUTS.normalize(lateDefaults[action]);
    if (n && !used[n]) { result[action] = lateDefaults[action]; used[n] = action; }
  });
  return result;
}

// 与 browser.json 相同的多路径兜底：用户数据 → 文档 → 临时目录 → 程序目录。
function shortcutConfigPaths() {
  var list = [];
  try { list.push(path.join(app.getPath('userData'), 'shortcuts.json')); } catch (e) {}
  try { list.push(path.join(app.getPath('documents'), 'proto-editor-shortcuts.json')); } catch (e) {}
  try { list.push(path.join(app.getPath('temp'), 'proto-editor-shortcuts.json')); } catch (e) {}
  try { list.push(path.join(__dirname, 'shortcuts.json')); } catch (e) {}
  return list;
}
let shortcutsInMemory = null;
function loadShortcuts() {
  var best = null;
  for (const p of shortcutConfigPaths()) {
    try {
      if (!fs.existsSync(p)) continue;
      var data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!data || !data.shortcuts || typeof data.shortcuts !== 'object') continue;
      if (!best || (data.savedAt || 0) >= (best.savedAt || 0)) best = data;
    } catch (e) { /* 坏配置忽略 */ }
  }
  if (!best) return shortcutsInMemory ? normalizeShortcutMap(shortcutsInMemory) : defaultShortcuts();
  shortcutsInMemory = best.shortcuts;
  return normalizeShortcutMap(best.shortcuts);
}
function saveShortcuts(map) {
  var normalized = normalizeShortcutMap(map);
  shortcutsInMemory = normalized;
  var content = JSON.stringify({ shortcuts: normalized, savedAt: Date.now() }, null, 2);
  for (const p of shortcutConfigPaths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content, 'utf8');
      return { ok: true, target: p };
    } catch (e) { /* 换下一个候选位置 */ }
  }
  // 全都写不进去时只保留在内存里，本次运行仍然生效。
  return { ok: false, target: '' };
}
let currentShortcuts = loadShortcuts();

// ---------- 最近打开 ----------
// 与快捷键配置相同：优先写用户数据目录，受保护目录再依次降级，全写不进去就只留内存。
const RECENT_LIMIT = 10;
let recentInMemory = null;
function recentConfigPaths() {
  var out = [];
  function add(p) { if (p && out.indexOf(p) === -1) out.push(p); }
  try { add(path.join(app.getPath('userData'), 'recent-files.json')); } catch (e) {}
  try { add(path.join(app.getPath('documents'), 'proto-editor-recent-files.json')); } catch (e) {}
  try { add(path.join(app.getPath('temp'), 'proto-editor-recent-files.json')); } catch (e) {}
  add(path.join(__dirname, 'recent-files.json'));
  return out;
}
function loadRecentFiles() {
  var best = null, newest = -1;
  recentConfigPaths().forEach(function (p) {
    try {
      if (!fs.existsSync(p)) return;
      var data = JSON.parse(fs.readFileSync(p, 'utf8'));
      var list = Array.isArray(data) ? data : (data && data.files);
      if (!Array.isArray(list)) return;
      var ts = Number(data && data.savedAt) || 0;
      if (ts >= newest) {
        newest = ts;
        best = list.filter(function (f) { return typeof f === 'string' && f; }).slice(0, RECENT_LIMIT);
      }
    } catch (e) {}
  });
  return best || (recentInMemory ? recentInMemory.slice() : []);
}
function saveRecentFiles(list) {
  recentInMemory = list.slice(0, RECENT_LIMIT);
  var content = JSON.stringify({ files: recentInMemory, savedAt: Date.now() }, null, 2);
  for (const p of recentConfigPaths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content, 'utf8');
      return { ok: true, target: p };
    } catch (e) {}
  }
  return { ok: false, target: '' };
}
function pushRecentFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return;
  var list = loadRecentFiles().filter(function (p) { return p !== filePath; });
  list.unshift(filePath);
  saveRecentFiles(list);
}
function recentMenuItems() {
  var list = loadRecentFiles();
  if (!list.length) return [{ label: '（暂无记录）', enabled: false }];
  return list.map(function (p) {
    return {
      label: path.basename(p) + ' — ' + p,
      click: function () {
        if (mainWindow && mainWindow.webContents) {
          mainWindow.webContents.send('pe-menu-action', { action: 'open-recent', path: p });
        }
      }
    };
  });
}

// 应用菜单：全部简体中文。点击时把动作名发给渲染层，由 editor.js 的 runAction 统一执行，
// 保证「点菜单」和「按快捷键」走同一条代码路径。electron 在测试中会被 stub 掉，
// 这里对 Menu 做存在性判断，避免离线验证因缺少菜单模块而中断。
function menuTemplate(map, suppress) {
  function item(label, action, fallback) {
    var configured = Object.prototype.hasOwnProperty.call(map, action) ? map[action] : fallback;
    var accel;
    // 录制期间不挂任何 accelerator：否则按 Ctrl+S 录制时会真的触发一次保存。
    // 非法值（空串表示不设置）一律不交给 Electron。
    if (!suppress && typeof configured === 'string' && configured && PE_SHORTCUTS.validate(configured).ok) {
      accel = configured;
    }
    return {
      label: label,
      accelerator: accel,
      click: function () {
        if (mainWindow && mainWindow.webContents) {
          mainWindow.webContents.send('pe-menu-action', action);
        }
      }
    };
  }
  function role(label, roleName) { return { label: label, role: roleName }; }
  function sep() { return { type: 'separator' }; }

  return [
    {
      label: '文件',
      submenu: [
        item('新建原型…', 'new', 'CmdOrCtrl+N'),
        item('用 AI 创建原型…', 'ai-create'),
        item('打开原型…', 'open', 'CmdOrCtrl+O'),
        { label: '最近打开', submenu: recentMenuItems() },
        item('保存并覆盖', 'save', 'CmdOrCtrl+S'),
        item('另存为…', 'save-as', 'CmdOrCtrl+Shift+S'),
        item('导出静态 HTML…', 'export-static', ''),
        item('移除编辑器修改，还原原文件…', 'restore-original', ''),
        sep(),
        item('预览原型（浏览器）', 'preview', 'CmdOrCtrl+P'),
        sep(),
        role('退出', 'quit')
      ]
    },
    {
      label: '编辑',
      submenu: [
        item('撤销', 'undo', 'CmdOrCtrl+Z'),
        item('重做', 'redo', 'CmdOrCtrl+Y'),
        sep(),
        item('删除所选元素', 'delete', 'Delete'),
        item('取消放置', 'cancel-place', 'Esc'),
        sep(),
        item('AI 修改所选元件…', 'ai-quick', 'CmdOrCtrl+K')
      ]
    },
    {
      label: '视图',
      submenu: [
        item('放大', 'zoom-in', 'CmdOrCtrl+Plus'),
        item('缩小', 'zoom-out', 'CmdOrCtrl+Minus'),
        item('实际大小（100%）', 'zoom-reset', 'CmdOrCtrl+0'),
        sep(),
        item('切换到编辑模式', 'mode-edit'),
        item('切换到平移模式', 'mode-pan'),
        item('切换到交互模式（测试原型按钮）', 'mode-interact', 'CmdOrCtrl+I'),
        item('切换编辑 / 平移', 'toggle-mode', 'CmdOrCtrl+E'),
        sep(),
        item('显示 / 隐藏组件库', 'toggle-library', 'CmdOrCtrl+B'),
        item('显示 / 隐藏属性面板', 'toggle-inspector', 'CmdOrCtrl+Alt+B')
      ]
    },
    {
      label: '设置',
      submenu: [
        item('快捷键设置…', 'shortcut-settings'),
        item('AI 助手…', 'ai-settings'),
        sep(),
        item('指定浏览器…', 'pick-browser', 'CmdOrCtrl+Shift+P'),
        item('改用系统默认浏览器', 'default-browser')
      ]
    },
    {
      label: '窗口',
      submenu: [role('最小化', 'minimize'), role('关闭窗口', 'close')]
    },
    {
      label: '帮助',
      submenu: [
        item('快捷键说明', 'help', 'F1'),
        item('检查更新…', 'check-update', '')
      ]
    }
  ];
}

function buildAppMenu(shortcuts, options) {
  if (!Menu || !Menu.buildFromTemplate || !Menu.setApplicationMenu) return;
  var map = shortcuts || currentShortcuts || defaultShortcuts();
  var suppress = !!(options && options.suppressAccelerators);
  try {
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(map, suppress)));
  } catch (e) {
    // 某个 accelerator 不被当前 Electron 接受时不能让整个菜单消失，退回出厂默认值。
    logLine('buildAppMenu 失败，回退默认快捷键: ' + ((e && e.message) || e));
    try {
      Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(defaultShortcuts(), suppress)));
    } catch (e2) { /* 菜单模块本身不可用 */ }
  }
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

// 去掉上一次保存时写入的注入块，使每次保存都是“原始文件 + 当前全部补丁”。
function stripInjection(html) {
  const s = html.indexOf(START);
  const e = html.indexOf(END);
  if (s === -1 || e === -1 || e < s) return html;
  return html.slice(0, s) + html.slice(e + END.length);
}

// 从已保存文件里读出既有补丁，供再次打开时接着编辑。
function extractPatches(html) {
  const m = html.match(/window\.__PROTO_EDITOR_PATCHES__=([\s\S]*?);<\/script>/);
  if (!m) return [];
  try { return JSON.parse(m[1]); } catch (e) { return []; }
}

function documentRevision(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function readDocument(p) {
  const content = fs.readFileSync(p, 'utf8');
  return { ok: true, path: p, content, clean: stripInjection(content), patches: extractPatches(content), revision: documentRevision(content) };
}

function buildInjection(patches) {
  const runtime = fs.readFileSync(path.join(__dirname, 'src', 'runtime.js'), 'utf8');
  const widgetRuntime = fs.readFileSync(path.join(__dirname, 'src', 'widget-runtime.js'), 'utf8');
  // 把 < 转成 \u003c，防止补丁里的 HTML 片段提前闭合 <script>。
  const json = JSON.stringify(patches).split('<').join(BS + 'u003c');
  return [
    START,
    '<style id="proto-editor-overrides"></style>',
    '<script id="proto-editor-patch-data">window.__PROTO_EDITOR_PATCHES__=' + json + ';</script>',
    '<script id="proto-editor-runtime">',
    runtime, widgetRuntime,
    '</script>',
    END
  ].join(NL);
}

// 渲染进程（沙箱化的 preload）拿不到 fs，注入脚本路径与运行时源码由主进程提供。
ipcMain.handle('get-runtime', async () => {
  const injectFile = path.join(__dirname, 'src', 'inject.js');
  return {
    // webview 的 preload 属性必须是 file: 协议的 URL。
    injectUrl: pathToFileURL(injectFile).href,
    source: fs.readFileSync(path.join(__dirname, 'src', 'runtime.js'), 'utf8') + '\n' +
      fs.readFileSync(path.join(__dirname, 'src', 'widget-runtime.js'), 'utf8')
  };
});

ipcMain.handle('open-file', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择要编辑的 HTML 原型',
    properties: ['openFile'],
    filters: [{ name: 'HTML 文件', extensions: ['html', 'htm'] }]
  });
  if (r.canceled || !r.filePaths.length) return null;
  const p = r.filePaths[0];
  let content;
  try {
    content = fs.readFileSync(p, 'utf8');
  } catch (e) {
    // 读不进来要给出能排查的话，而不是让渲染进程收到一句“Error invoking remote method”。
    const code = (e && e.code) || '';
    const msg = '读取文件失败（' + code + '）：' + ((e && e.message) || e);
    logLine('open-file 读取失败: ' + p + ' ' + code + ' ' + ((e && e.message) || e));
    return { ok: false, error: msg, path: p };
  }
  logLine('open-file 成功: ' + p + '（' + content.length + ' 字符）');
  pushRecentFile(p);
  openedPreviewSources.add(previewPathKey(p));
  return { ok: true, path: p, content, clean: stripInjection(content), patches: extractPatches(content), revision: documentRevision(content) };
});

ipcMain.handle('reload-file', async (event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return { ok: false, error: '文件路径无效' };
  try { return readDocument(filePath); }
  catch (e) { return { ok: false, error: '读取文件失败：' + ((e && e.message) || e) }; }
});

ipcMain.handle('confirm-refresh', async (event, action) => {
  const opening = action === 'open';
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning', title: opening ? '打开原型' : '刷新原型',
    message: opening ? '当前原型有未保存的修改，打开其他文件前是否保存？' : '当前原型有未保存的修改，刷新前是否保存？',
    detail: opening ? '不保存将丢弃当前原型的本次修改。' : '不保存将丢弃本次修改，并重新读取磁盘上的原型。',
    buttons: opening ? ['保存并打开', '不保存并打开', '取消'] : ['保存并刷新', '不保存并刷新', '取消'], defaultId: 0, cancelId: 2, noLink: true
  });
  return ['save', 'discard', 'cancel'][result.response] || 'cancel';
});

ipcMain.handle('confirm-patch-issues', async (event, issues) => {
  const list = Array.isArray(issues) ? issues.slice(0, 8) : [];
  const labels = { missing: '未找到', ambiguous: '匹配多个元件', invalid: '选择器无效' };
  const detail = list.map(function (item) {
    return (labels[item.reason] || '无法确认') + '：' + String(item.selector || '').slice(0, 160);
  }).join('\n');
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning', title: '检查原型修改', message: '部分修改可能无法正确应用到原型，是否仍要保存？',
    detail: detail + (Array.isArray(issues) && issues.length > list.length ? '\n……另有更多问题' : ''),
    buttons: ['返回检查', '仍然保存'], defaultId: 0, cancelId: 0, noLink: true
  });
  return result.response === 1;
});

// 删除修改前告知可能受影响的后续记录数。
ipcMain.handle('confirm-history-delete', async (event, count) => {
  if (!Number.isSafeInteger(count) || count < 1) return false;
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning', title: '删除修改记录', message: '删除后可能影响后续 ' + count + ' 条修改，是否继续？',
    buttons: ['取消', '删除'], defaultId: 0, cancelId: 0, noLink: true
  });
  return result.response === 1;
});

ipcMain.handle('notify-save-conflict', async (event, message) => {
  await dialog.showMessageBox(mainWindow, {
    type: 'warning', title: '无法安全保存',
    message: '磁盘文件已变化或无法读取，未覆盖原文件。',
    detail: (typeof message === 'string' ? message : '') + '\n请先使用“另存为”保存副本，再按需要打开原文件并刷新。',
    buttons: ['知道了'], noLink: true
  });
});

ipcMain.handle('get-recent-files', async () => loadRecentFiles());

ipcMain.handle('open-recent-file', async (event, filePath) => {
  if (!filePath || typeof filePath !== 'string') return { ok: false, error: '最近打开记录无效' };
  var content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    // 记录失效时直接移除，避免菜单里一直躺着打不开的项。
    saveRecentFiles(loadRecentFiles().filter(function (p) { return p !== filePath; }));
    return { ok: false, error: '读取失败：' + ((e && e.message) || e) };
  }
  pushRecentFile(filePath);
  openedPreviewSources.add(previewPathKey(filePath));
  return { ok: true, path: filePath, content, clean: stripInjection(content), patches: extractPatches(content), revision: documentRevision(content) };
});

// 多页面操作只接受当前已打开原型所在目录。
require('./page-service')(ipcMain, { opened: openedPreviewSources, pathKey: previewPathKey, readDocument: readDocument, pushRecent: pushRecentFile });
require('./custom-components.js')(ipcMain, app, __dirname);

// 把「干净原文 + 当前补丁」拼成最终文件内容（紧凑注入，反复保存不累积空行）。
function compose(clean, patches) {
  const injection = buildInjection(patches || []);
  const lower = clean.toLowerCase();
  const idx = lower.lastIndexOf('</body>');
  return idx === -1
    ? clean + injection
    : clean.slice(0, idx) + injection + clean.slice(idx);
}

// 用户目录整体不可写时的落点候选。
// 不能只认 __dirname/exports：应用若装在 Program Files 之类受保护目录下，那里同样写不进去；
// 用户数据目录和「文档」目录通常不受数据保护软件拦截，放最后再用系统临时目录兜底。
function exportDirs() {
  const list = [];
  try { list.push(path.join(__dirname, 'exports')); } catch (e) {}
  try { list.push(path.join(app.getPath('userData'), 'exports')); } catch (e) {}
  try { list.push(path.join(app.getPath('documents'), 'proto-editor-exports')); } catch (e) {}
  try { list.push(path.join(app.getPath('temp'), 'proto-editor-exports')); } catch (e) {}
  return list;
}

function removeIncompleteSave(file) {
  try { fs.unlinkSync(file); }
  catch (e) {
    if (e.code !== 'ENOENT') logLine('清理未完成的保存文件失败: ' + file + ' ' + e.code + ' ' + e.message);
  }
}

function writeNewSave(file, content) {
  // 排他打开后才拥有该文件，避免在重名时清理掉别人的文件。
  const fd = fs.openSync(file, 'wx');
  let failure;
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } catch (e) { failure = e; }
  try { fs.closeSync(fd); }
  catch (e) {
    if (failure) logLine('关闭未完成的保存文件失败: ' + file + ' ' + e.code + ' ' + e.message);
    else failure = e;
  }
  if (failure) {
    removeIncompleteSave(file);
    throw failure;
  }
}

function replaceSavedCopy(target, content) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const temporary = path.join(dir, '.pe-save-' + crypto.randomUUID() + '.tmp');
  writeNewSave(temporary, content);
  try {
    // 临时文件已完整写入并关闭。直接同目录替换，保留替换失败时的原目标。
    fs.renameSync(temporary, target);
  } catch (e) {
    removeIncompleteSave(temporary);
    throw e;
  }
}

// 按候选顺序把内容写到第一个写得进去的位置，返回实际落点。
function writeExported(fileName, content, writeFlag) {
  const base = path.basename(fileName || '') || 'prototype.html';
  const failures = [];
  const dirs = exportDirs();
  const occupiedDirs = [];
  for (const dir of dirs) {
    const target = path.join(dir, base);
    try {
      fs.mkdirSync(dir, { recursive: true });
      if (writeFlag === 'wx') writeNewSave(target, content);
      else fs.writeFileSync(target, content, 'utf8');
      return { ok: true, target, failures: failures.join('; ') };
    } catch (e) {
      failures.push(target + ' → ' + ((e && e.code) || '') + ' ' + ((e && e.message) || e));
      if (writeFlag === 'wx' && e.code === 'EEXIST' && e.path === target) occupiedDirs.push(dir);
    }
  }
  const { name, ext } = path.parse(base);
  const stem = Buffer.byteLength(name) > 200 ? Array.from(name).slice(0, 50).join('') : name;
  // 各目录的原名都已尝试，再为有同名文件的目录生成新文件名。
  for (const dir of occupiedDirs) {
    while (true) {
      const target = path.join(dir, stem + '-' + crypto.randomUUID() + ext);
      try {
        writeNewSave(target, content);
        return { ok: true, target, failures: failures.join('; ') };
      } catch (e) {
        if (e.code === 'EEXIST' && e.path === target) continue;
        failures.push(target + ' → ' + ((e && e.code) || '') + ' ' + ((e && e.message) || e));
        break;
      }
    }
  }
  return { ok: false, target: null, failures: failures.join('; ') };
}

function writeNewPrototype(target, content = BLANK_PROTOTYPE) {
  try {
    fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'wx' });
    return { path: target };
  } catch (error) {
    // 只在目标路径不可写时启用备用目录，同名冲突交给用户重选。
    if (!['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EROFS'].includes(error.code)) throw error;
    const fileName = path.basename(target);
    for (const dir of exportDirs()) {
      const backupTarget = path.join(dir, fileName);
      if (previewPathKey(backupTarget) === previewPathKey(target)) continue;
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(backupTarget, content, { encoding: 'utf8', flag: 'wx' });
        return { path: backupTarget, warning: '选择的位置无法写入，已新建到：' + backupTarget };
      } catch (fallbackError) {
        logLine('create-prototype 备用位置不可用: ' + backupTarget + ' ' + fallbackError.message);
      }
    }
    throw error;
  }
}

ipcMain.handle('create-prototype', async event => {
  if (!isEditorMainFrame(event)) return { ok: false, error: '拒绝访问' };
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '新建原型', defaultPath: '未命名原型.html',
      filters: [{ name: 'HTML 文件', extensions: ['html'] }]
    });
    if (result.canceled || !result.filePath) return { ok: false, code: 'cancelled' };
    const created = writeNewPrototype(path.resolve(result.filePath));
    openedPreviewSources.add(previewPathKey(created.path));
    pushRecentFile(created.path);
    buildAppMenu(currentShortcuts);
    return {
      ok: true, ...created, content: BLANK_PROTOTYPE, clean: BLANK_PROTOTYPE,
      patches: [], revision: documentRevision(BLANK_PROTOTYPE)
    };
  } catch (error) {
    if (error.code === 'EEXIST') return { ok: false, code: 'exists', error: '目标文件已存在，请换一个位置或文件名。' };
    logLine('create-prototype 失败: ' + error.message);
    return { ok: false, error: '新建原型失败：' + error.message };
  }
});

ipcMain.handle('ai-save-created', async (event, payload) => {
  if (!isEditorMainFrame(event)) return { ok: false, error: '拒绝访问' };
  const html = payload && payload.html;
  if (aiProtocol.createdHtmlError(html)) return { ok: false, code: 'invalid', error: '原型内容无效' };
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: '保存 AI 生成的原型', defaultPath: 'AI生成原型.html',
      filters: [{ name: 'HTML 文件', extensions: ['html'] }]
    });
    if (result.canceled || !result.filePath) return { ok: false, code: 'cancelled' };
    const created = writeNewPrototype(path.resolve(result.filePath), html);
    openedPreviewSources.add(previewPathKey(created.path));
    pushRecentFile(created.path);
    buildAppMenu(currentShortcuts);
    return { ok: true, ...created };
  } catch (error) {
    if (error.code === 'EEXIST') return { ok: false, code: 'exists', error: '目标文件已存在，请换一个位置或文件名。' };
    logLine('ai-save-created 失败: ' + error.message);
    return { ok: false, error: '无法写入文件：' + error.message };
  }
});

ipcMain.handle('save-file', async (event, payload) => {
  const { path: filePath, patches, clean: memClean, revision } = payload || {};
  if (!filePath) return { ok: false, error: '未指定文件路径' };
  let original = null;
  let out = null;
  try {
    try {
      original = fs.readFileSync(filePath, 'utf8');
    } catch (readErr) {
      if (revision) return { ok: false, externalModified: true, error: '无法读取磁盘文件，不能确认是否已被其他程序修改。请另存为副本。' };
      // 安全软件在连续拦截后会连读取一起拒绝（实测 EPERM: open '...index.html'）。
      // 此时用打开时留在内存里的干净内容继续拼装，别让“读不到”变成“保存不了”。
      if (typeof memClean !== 'string') throw readErr;
      logLine('save-file 读取原文件失败，改用内存内容: ' + filePath + ' ' +
        ((readErr && readErr.code) || '') + ' ' + ((readErr && readErr.message) || readErr));
    }
    if (revision && documentRevision(original) !== revision) {
      return { ok: false, externalModified: true, error: '磁盘文件已被其他程序修改，未覆盖。请先另存为副本，再重新打开原文件。' };
    }
    out = compose(
      typeof original === 'string' ? stripInjection(original) : memClean,
      patches
    );

    // 覆盖前留一份 .bak，便于误操作后恢复。
    // 注意：备份失败不能连累保存本身——用户机器上 .bak 常被安全软件拦下（实测 EPERM），
    // 因为备份没写成而放弃覆盖，等于让用户的修改无处可去。
    let backupPath = '';
    if (typeof original === 'string') {
      try {
        fs.writeFileSync(filePath + '.bak', original, 'utf8');
        backupPath = filePath + '.bak';
      } catch (bakErr) {
        logLine('save-file 备份失败（忽略，继续保存）: ' + filePath + '.bak ' +
          ((bakErr && bakErr.code) || '') + ' ' + ((bakErr && bakErr.message) || bakErr));
      }
    }
    fs.writeFileSync(filePath, out, 'utf8');
    logLine('save-file 成功: ' + filePath + ' 补丁 ' + (patches || []).length + ' 条');
    return {
      ok: true, backup: backupPath,
      count: (patches || []).length, revision: documentRevision(out)
    };
  } catch (e) {
    const err = String((e && e.message) || e);
    const code = (e && e.code) || '';
    // 目录不可写（受保护目录、只读盘、被安全软件拦截）时，让上层引导用户“另存为”，
    // 否则用户点保存只会看到一条错误、修改无从落地。
    const blocked = ['EPERM', 'EACCES', 'EROFS', 'EBUSY', 'EISDIR', 'ENOTDIR', 'ENOENT']
      .indexOf(code) !== -1;
    logLine('save-file 失败: ' + filePath + ' ' + code + ' ' + err);

    // 原文件所在位置整体不可写时（360 数据保护目录、只读盘、网络盘等），
    // 用户机器上的“另存为”对话框同样指不回可写位置——实测连 %TEMP% 都被拒。
    // 这里直接退到编辑器自身的 exports 目录：该目录与应用同盘，通常不受这些拦截影响，
    // 先把改动落到一个确定能写的地方，避免用户的修改彻底丢失。
    if (blocked && typeof out === 'string' && !revision) {
      const moved = writeExported(path.basename(filePath), out);
      if (moved.ok) {
        openedPreviewSources.add(previewPathKey(moved.target));
        logLine('save-file 改存到备用位置: ' + moved.target + '（原目标不可写: ' + code + '）');
        return {
          ok: true, relocated: true, path: moved.target, count: (patches || []).length,
          backup: '', error: err, revision: documentRevision(out)
        };
      }
      logLine('save-file 备用位置也全部失败: ' + moved.failures);
    }

    return { ok: false, error: err, code, needSaveAs: blocked };
  }
});

// 在禁用原型脚本的隔离页面中固化可定位的补丁。
ipcMain.handle('export-static', async (event, payload) => {
  const filePath = payload && payload.path, revision = payload && payload.revision;
  const patches = payload && payload.patches;
  if (!filePath || !revision || !Array.isArray(patches)) return { ok: false, error: '缺少原文件、版本或修改记录' };
  if (!openedPreviewSources.has(previewPathKey(filePath))) return { ok: false, error: '原型文件尚未打开' };
  try {
    const original = fs.readFileSync(filePath, 'utf8');
    if (documentRevision(original) !== revision) return { ok: false, externalModified: true, error: '磁盘文件已被其他程序修改，请重新打开后导出。' };
    const options = await dialog.showMessageBox(mainWindow, {
      type: 'question', title: '静态导出选项', message: '导出 HTML',
      detail: '请将导出文件保存在原目录，确保原有相对资源路径可用。\n选择「可交互版本」会保留编辑器运行时，使原型交互和内置组件继续可用。',
      checkboxLabel: '导出可交互版本（保留交互与组件运行时）', checkboxChecked: false,
      buttons: ['取消', '继续'], defaultId: 1, cancelId: 0, noLink: true
    });
    if (options.response !== 1) return null;
    const interactive = !!options.checkboxChecked;
    const build = require('./src/static-export.js').build;
    const input = { BrowserWindow: BrowserWindow, html: stripInjection(original), patches: patches, keepInsertIds: interactive, sourcePath: filePath };
    let result = await build(input), runtimeKept = interactive, runtimePatches = [];
    if (interactive) {
      // 可交互版本不询问是否保留运行时：交互补丁统一交给运行时在加载后应用。
      runtimePatches = result.unresolved.map(function (entry) { return entry.patch; });
    } else if (result.unresolved.length) {
      const detail = result.unresolved.map(function (entry, index) {
        return (index + 1) + '. ' + String(entry.patch.hint || entry.patch.selector || entry.patch.type || '修改').slice(0, 100) + '：' + String(entry.reason || '无法固化');
      }).join('\n');
      const choice = await dialog.showMessageBox(mainWindow, {
        type: 'warning', title: '部分修改无法固化', message: '以下修改无法应用到静态标记，请选择处理方式。',
        detail: detail, buttons: ['跳过', '保留运行时', '取消'], defaultId: 2, cancelId: 2, noLink: true
      });
      if (choice.response === 2) return null;
      if (choice.response === 1) {
        runtimeKept = true;
        result = await build(Object.assign({}, input, { keepInsertIds: true, deferAfterFirst: true }));
        runtimePatches = result.unresolved.map(function (entry) { return entry.patch; });
      }
    }
    if (!interactive && result.widgetCount && !runtimeKept) {
      const widgetChoice = await dialog.showMessageBox(mainWindow, {
        type: 'question', title: '内置组件交互', message: '静态文件中的内置组件将保留初始外观，交互需要运行时。',
        buttons: ['仅保留外观', '保留运行时', '取消'], defaultId: 0, cancelId: 2, noLink: true
      });
      if (widgetChoice.response === 2) return null;
      runtimeKept = widgetChoice.response === 1;
    }
    const destination = await dialog.showSaveDialog(mainWindow, {
      title: interactive ? '导出可交互 HTML' : '导出静态 HTML', defaultPath: path.join(path.dirname(filePath), path.basename(filePath, path.extname(filePath)) + (interactive ? '-可交互.html' : '-静态.html')),
      filters: [{ name: 'HTML 文件', extensions: ['html', 'htm'] }]
    });
    if (destination.canceled || !destination.filePath) return null;
    const target = destination.filePath;
    if (path.resolve(target).toLowerCase() === path.resolve(filePath).toLowerCase()) return { ok: false, error: '请选择与原文件不同的位置。' };
    if (fs.existsSync(target)) {
      const sourceStat = fs.statSync(filePath), targetStat = fs.statSync(target);
      if (sourceStat.dev === targetStat.dev && sourceStat.ino === targetStat.ino) return { ok: false, error: '导出位置指向原文件，请选择其他位置。' };
    }
    if (documentRevision(fs.readFileSync(filePath, 'utf8')) !== revision) return { ok: false, externalModified: true, error: '导出期间原文件已发生变化，未写入导出文件。' };
    const output = runtimeKept ? compose(result.html, runtimePatches) : result.html;
    fs.writeFileSync(target, output, 'utf8');
    return { ok: true, path: target, runtimeKept: runtimeKept, interactive: interactive, unresolved: result.unresolved.length,
      resourceWarning: path.resolve(path.dirname(filePath)).toLowerCase() !== path.resolve(path.dirname(target)).toLowerCase() };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

// 还原先校验磁盘版本，并确保备份成功后再移除注入块。
ipcMain.handle('restore-original', async (event, payload) => {
  const filePath = payload && payload.path, revision = payload && payload.revision;
  if (!filePath || !revision) return { ok: false, error: '缺少原文件或版本信息' };
  if (!openedPreviewSources.has(previewPathKey(filePath))) return { ok: false, error: '原型文件尚未打开' };
  const choice = await dialog.showMessageBox(mainWindow, {
    type: 'warning', title: '还原原文件', message: '将移除原文件中的全部编辑器修改，并丢弃当前未保存的修改。',
    detail: '操作前会将当前文件备份为 .bak。', buttons: ['取消', '还原'], defaultId: 0, cancelId: 0, noLink: true
  });
  if (choice.response !== 1) return null;
  try {
    const original = fs.readFileSync(filePath, 'utf8');
    if (documentRevision(original) !== revision) return { ok: false, externalModified: true, error: '磁盘文件已被其他程序修改，未还原。' };
    const clean = stripInjection(original);
    fs.writeFileSync(filePath + '.bak', original, 'utf8');
    fs.writeFileSync(filePath, clean, 'utf8');
    return { ok: true, clean: clean, revision: documentRevision(clean), backup: filePath + '.bak' };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
});

function isCurrentSaveTarget(source, target) {
  if (previewPathKey(source) === previewPathKey(target)) return true;
  try {
    // 文件真实路径可识别 junction、符号链接和 Windows 的扩展路径。
    if (previewPathKey(fs.realpathSync.native(source)) === previewPathKey(fs.realpathSync.native(target))) return true;
  } catch (e) {
    // 文件已被移除或无法读取时，仍可用真实父目录识别同一个目录项。
    try {
      const sourceEntry = path.join(fs.realpathSync.native(path.dirname(source)), path.basename(source));
      const targetEntry = path.join(fs.realpathSync.native(path.dirname(target)), path.basename(target));
      if (previewPathKey(sourceEntry) === previewPathKey(targetEntry)) return true;
    } catch (parentError) { /* 原目录不可访问时仍允许另存副本。 */ }
  }
  try {
    // rename 会替换所选目录项。硬链接路径虽不同，也应保留指向当前文件的目录项。
    const current = fs.statSync(source, { bigint: true });
    const destination = fs.statSync(target, { bigint: true });
    return current.ino !== 0n && current.dev === destination.dev && current.ino === destination.ino;
  } catch (e) { return false; }
}

// 原文件写不进去时的出路：另存到用户选定的位置。
ipcMain.handle('save-file-as', async (event, payload) => {
  const { path: filePath, patches, clean: memClean, revision } = payload || {};
  const r = await dialog.showSaveDialog(mainWindow, {
    title: '另存为',
    defaultPath: filePath || 'prototype.html',
    filters: [{ name: 'HTML 文件', extensions: ['html', 'htm'] }]
  });
  if (r.canceled || !r.filePath) return null;
  try {
    const target = r.filePath;
    if (revision && filePath && isCurrentSaveTarget(filePath, target)) {
      return { ok: false, error: '另存为请选择与当前文件不同的位置。' };
    }
    // 目标可能是新文件：优先沿用内存里的干净内容，读不到原文件时就地重建。
    let clean;
    if (revision && typeof memClean === 'string') {
      clean = memClean;
    } else if (filePath && fs.existsSync(filePath)) {
      try {
        clean = stripInjection(fs.readFileSync(filePath, 'utf8'));
      } catch (e) {
        clean = typeof memClean === 'string' ? memClean : null;
      }
    } else {
      clean = typeof memClean === 'string' ? memClean : null;
    }
    if (typeof clean !== 'string') {
      clean = BLANK_PROTOTYPE;
    }
    // 另存往往是在原目录整体不可写之后才发生的，用户可能选了同一个受保护目录；
    // 因此写入失败时同样退到编辑器自身的 exports 目录，保证改动有落点。
    const out = compose(clean, patches || []);
    let finalTarget = target;
    try {
      replaceSavedCopy(finalTarget, out);
    } catch (e) {
      // 用户选择的是另一个位置，备用写入只能新建，避免覆盖未确认的既有文件。
      const moved = writeExported(path.basename(target), out, 'wx');
      if (!moved.ok) {
        logLine('save-file-as 备用位置也全部失败: ' + moved.failures);
        throw e;
      }
      finalTarget = moved.target;
      logLine('save-file-as 目标不可写，改存备用位置: ' + finalTarget + '（' + ((e && e.code) || '') + '）');
    }
    logLine('save-file-as 成功: ' + finalTarget + ' 补丁 ' + (patches || []).length + ' 条');
    openedPreviewSources.add(previewPathKey(finalTarget));
    return { ok: true, path: finalTarget, count: (patches || []).length, revision: documentRevision(out) };
  } catch (e) {
    const err = String((e && e.message) || e);
    logLine('save-file-as 失败: ' + ((e && e.code) || '') + ' ' + err);
    return { ok: false, error: err, code: (e && e.code) || '' };
  }
});

// 主进程日志：渲染进程只拿得到“Error invoking remote method”这种笼统信息，
// 真实原因（errno / 目标路径）必须落到文件里才能排查。
// 应用目录不一定可写（装在 Program Files 下时不可写），所以按候选顺序落到第一个能写的位置。
let logFile = null;
function logTargets() {
  const list = [];
  try { list.push(path.join(__dirname, 'editor.log')); } catch (e) {}
  try { list.push(path.join(app.getPath('userData'), 'editor.log')); } catch (e) {}
  try { list.push(path.join(app.getPath('temp'), 'proto-editor-editor.log')); } catch (e) {}
  return list;
}
function logLine(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg + NL;
  if (logFile) {
    try { fs.appendFileSync(logFile, line); return; } catch (e) { logFile = null; }
  }
  const targets = logTargets();
  for (let i = 0; i < targets.length; i++) {
    try {
      fs.mkdirSync(path.dirname(targets[i]), { recursive: true });
      fs.appendFileSync(targets[i], line);
      logFile = targets[i];
      return;
    } catch (e) { /* 换下一个候选位置 */ }
  }
}

// 把剥离过注入的干净内容写成临时预览文件，供 webview 加载。
// 首选原文件所在目录：原型里的相对路径资源（<img src="./a.png">）只有放在同目录才加载得到。
// 该目录不可写时（只读盘、Program Files 之类受保护目录、网络盘）退到临时目录，
// 保证“能打开原型”，只是相对资源可能缺失。
let previewFile = null;
const previewFiles = new Set();
const previewSessions = new Map();
ipcMain.handle('register-preview-session', async (event, payload) => {
  const mainFrame = mainWindow && mainWindow.webContents && mainWindow.webContents.mainFrame;
  const frame = event && event.senderFrame;
  const sameFrame = !!(frame && mainFrame && (frame === mainFrame ||
    (Number.isInteger(frame.processId) && Number.isInteger(frame.routingId) &&
     frame.processId === mainFrame.processId && frame.routingId === mainFrame.routingId)));
  if (!mainWindow || !mainWindow.webContents || !event || event.sender !== mainWindow.webContents || !sameFrame) {
    return { ok: false, error: '预览授权来源无效' };
  }
  const target = payload && payload.path, seq = payload && payload.sequence;
  if (typeof target !== 'string' || !target || !Number.isSafeInteger(seq) || seq < 1) return { ok: false, error: '预览授权参数无效' };
  const key = previewPathKey(target);
  const knownPreview = Array.from(previewFiles).some(file => previewPathKey(file) === key);
  if (!knownPreview && !openedPreviewSources.has(key)) return { ok: false, error: '预览目标不是已打开的原型或编辑器预览' };
  const session = crypto.randomBytes(32).toString('hex');
  const url = pathToFileURL(path.resolve(target));
  url.searchParams.set('pe', String(seq));
  url.searchParams.set('peSession', session);
  previewSessions.clear();
  previewSessions.set(session, url.href);
  return { ok: true, session, url: url.href };
});
ipcMain.handle('verify-preview-session', async (event, session) => {
  if (!event || !event.sender || !mainWindow || !mainWindow.webContents ||
      event.sender.hostWebContents !== mainWindow.webContents || !event.senderFrame || !event.sender.mainFrame ||
      !(event.senderFrame === event.sender.mainFrame ||
        (Number.isInteger(event.senderFrame.processId) && Number.isInteger(event.senderFrame.routingId) &&
         event.senderFrame.processId === event.sender.mainFrame.processId && event.senderFrame.routingId === event.sender.mainFrame.routingId)) ||
      typeof session !== 'string' || !previewSessions.has(session)) return { ok: false };
  try {
    const actual = new URL(event.senderFrame.url), expected = new URL(previewSessions.get(session));
    return { ok: actual.protocol === expected.protocol && actual.host === expected.host && actual.pathname === expected.pathname && actual.search === expected.search };
  } catch (e) { return { ok: false }; }
});
ipcMain.handle('write-preview', async (event, payload) => {
  const { dir, name, content, source, staged } = payload || {};
  if (!dir || !name || typeof content !== 'string') {
    const msg = '预览文件参数不完整（dir=' + dir + '，name=' + name + '，content=' + typeof content + '）';
    logLine('write-preview 参数错误: ' + msg);
    return { ok: false, error: msg };
  }

  // 换原型时先把上一份预览清掉，避免用户目录里越积越多的 .pe-preview-*.html。
  const previous = previewFile;

  // 候选顺序：原目录（能保住相对资源）→ 应用数据目录 → 系统临时目录。
  // 有的机器上 %TEMP% 也会被安全软件拦成 EPERM，所以必须多留一级。
  // 回退位置改用不带点前缀的文件名：部分安全软件会把点开头的隐藏文件当可疑对象直接拒绝创建。
  const plainName = name.replace(/^\.+/, '') || 'pe-preview.html';
  const candidates = [
    path.join(dir, name),
    path.join(app.getPath('userData'), 'proto-editor-preview', plainName),
    path.join(app.getPath('temp'), 'proto-editor-preview', plainName)
  ];
  const failures = [];

  for (let i = 0; i < candidates.length; i++) {
    const target = candidates[i];
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      previewFiles.add(target);
      if (!staged) previewFile = target;
      if (!staged && previous && previous !== target) {
        try { fs.unlinkSync(previous); } catch (e) { /* 上一份删除失败不影响本次 */ }
        previewFiles.delete(previous);
      }
      const fallback = i > 0;
      logLine('write-preview 成功: ' + target + (fallback ? '（回退）' : '') +
        (failures.length ? ' 先前失败: ' + failures.join(' | ') : ''));
      return { ok: true, file: target, fallback, error: failures.join('; ') };
    } catch (e) {
      failures.push(target + ' → ' + ((e && e.code) ? e.code + ': ' : '') + ((e && e.message) || e));
    }
  }

  const msg = failures.join('; ');
  // 三级都写不进去时不再整体失败：直接把原文件交给 webview 显示。
  // 代价是原文件里已存的补丁块也会执行（与刚读进编辑器的补丁一致，画面仍是同一份），
  // 但至少编辑器可用；保存链路不依赖预览文件，照常工作。
  if (source && fs.existsSync(source)) {
    logLine('write-preview 全部失败，改为直接加载原文件: ' + source + ' 原因: ' + msg);
    return { ok: true, file: null, fallback: true, direct: true, target: source, error: msg };
  }

  logLine('write-preview 全部失败且无法回退原文件: ' + msg);
  return { ok: false, error: msg };
});

ipcMain.handle('cleanup-preview', async () => {
  previewFiles.forEach(function (file) {
    try { if (fs.existsSync(file)) fs.unlinkSync(file); } catch (e) {}
  });
  previewFiles.clear();
  previewSessions.clear();
  previewFile = null;
});

// ---------- 浏览器预览 ----------
// 编辑模式下 inject.js 会拦截原型内的点击（这是选中元素所必需的），
// 所以「试交互」要走浏览器直接打开原文件：浏览器不会加载 inject.js，原型自身逻辑照常工作。

// 把本机路径转成 file: URL，供指定浏览器时作为参数传入。
// 中文、空格用 encodeURI 编码；# ? 会被浏览器当成锚点/查询串，必须额外编码。
function toFileUrl(p) {
  let s = String(p || '').replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(s)) s = '/' + s;                 // C:/... → /C:/...
  else if (/^\/\//.test(s)) s = s.replace(/^\/\//, '');    // UNC：//server/share → server/share
  else if (!s.startsWith('/')) s = '/' + s;
  return 'file://' + encodeURI(s).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

// 记住用户指定的浏览器。应用目录/userData 都可能不可写（实测安全软件会拦 %TEMP%），
// 所以逐个候选位置尝试，写到第一个能写的地方。
function browserConfigPaths() {
  const list = [];
  try { list.push(path.join(app.getPath('userData'), 'browser.json')); } catch (e) {}
  try { list.push(path.join(app.getPath('documents'), 'proto-editor-browser.json')); } catch (e) {}
  try { list.push(path.join(app.getPath('temp'), 'proto-editor-browser.json')); } catch (e) {}
  try { list.push(path.join(__dirname, 'browser.json')); } catch (e) {}
  return list;
}
let browserInMemory = '';
function loadBrowser() {
  let best = null;
  for (const p of browserConfigPaths()) {
    try {
      if (!fs.existsSync(p)) continue;
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!data || typeof data.browser !== 'string' || !data.browser) continue;
      if (!best || (data.savedAt || 0) >= (best.savedAt || 0)) best = data;
    } catch (e) { /* 坏配置忽略 */ }
  }
  return best ? best.browser : browserInMemory;
}
function saveBrowser(exe) {
  browserInMemory = exe;
  for (const p of browserConfigPaths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify({ browser: exe, savedAt: Date.now() }), 'utf8');
      return { ok: true, target: p };
    } catch (e) { /* 换下一个候选 */ }
  }
  return { ok: false };
}

// 拉起浏览器：指定 exe 时用 spawn（detached 让编辑器关掉后浏览器仍在）；
// 未指定时用 electron 的 shell.openPath 交给系统默认浏览器。
function launchBrowser(exe, filePath, url) {
  if (!exe) {
    if (!shell || typeof shell.openPath !== 'function') {
      return Promise.resolve({ ok: false, error: '当前环境不支持打开默认浏览器' });
    }
    try {
      const r = shell.openPath(filePath);
      // Electron 30 返回 Promise<string>，空串表示成功；老版本直接返回 string。
      if (r && typeof r.then === 'function') {
        return r.then((msg) => msg ? { ok: false, error: String(msg) } : { ok: true });
      }
      return Promise.resolve(r ? { ok: false, error: String(r) } : { ok: true });
    } catch (e) {
      return Promise.resolve({ ok: false, error: String((e && e.message) || e) });
    }
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = childProcess.spawn(exe, [url], { detached: true, stdio: 'ignore' });
    } catch (e) {
      resolve({ ok: false, error: '浏览器启动失败：' + String((e && e.message) || e) });
      return;
    }
    let settled = false;
    function finish(r) { if (settled) return; settled = true; resolve(r); }
    child.on('error', (err) => finish({ ok: false, error: '浏览器启动失败：' + String((err && err.message) || err) }));
    child.on('spawn', () => finish({ ok: true }));
    if (typeof child.unref === 'function') child.unref();
    // 某些平台不触发 spawn 事件，给一小段时间后按成功处理，避免界面卡住。
    setTimeout(() => finish({ ok: true }), 300);
  });
}

ipcMain.handle('get-browser', async () => ({ browser: loadBrowser() }));

ipcMain.handle('save-browser', async (event, payload) => {
  if (!payload || !Object.prototype.hasOwnProperty.call(payload, 'browser') || typeof payload.browser !== 'string') {
    return { ok: false, error: '未指定浏览器' };
  }
  const exe = payload.browser;
  // 传空串表示「改回系统默认浏览器」：删掉所有位置的配置，别只清内存，
  // 否则下次启动又读回旧的那个浏览器，用户会以为设置没生效。
  if (!exe) {
    browserInMemory = '';
    const removed = [];
    for (const p of browserConfigPaths()) {
      try { if (fs.existsSync(p)) { fs.unlinkSync(p); removed.push(p); } } catch (e) {}
    }
    return { ok: true, cleared: true, removed };
  }
  const r = saveBrowser(exe);
  // 全都写不进去时只记在内存里：本次运行仍然可用，重新启动才会丢。
  return { ok: true, persisted: r.ok, target: r.target || '' };
});

ipcMain.handle('pick-browser', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择用于预览的浏览器',
    properties: ['openFile'],
    filters: [{ name: '可执行文件', extensions: ['exe'] }]
  });
  if (r.canceled || !r.filePaths || !r.filePaths.length) return null;
  return { path: r.filePaths[0] };
});

ipcMain.handle('open-preview', async (event, payload) => {
  const { path: filePath, browser } = payload || {};
  if (!filePath) return { ok: false, error: '请先打开原型再预览' };
  // 明确不存在（ENOENT）才报错；EPERM 之类拦截不挡，交给浏览器自己打开。
  try { fs.accessSync(filePath); } catch (e) {
    if ((e && e.code) === 'ENOENT') return { ok: false, error: '原型文件不存在：' + filePath };
  }
  const exe = typeof browser === 'string' && browser ? browser : loadBrowser();
  if (exe) {
    try { fs.accessSync(exe); } catch (e) {
      if ((e && e.code) === 'ENOENT') return { ok: false, error: '浏览器程序不存在：' + exe };
    }
  }
  const url = toFileUrl(filePath);
  const r = await launchBrowser(exe, filePath, url);
  if (!r.ok) {
    logLine('open-preview 失败: ' + filePath + ' → ' + r.error);
    return { ok: false, error: r.error };
  }
  logLine('open-preview 成功: ' + url + '（' + (exe || '系统默认浏览器') + '）');
  return { ok: true, browserUsed: exe || '系统默认浏览器', url };
});

ipcMain.handle('get-shortcuts', async () => {
  currentShortcuts = loadShortcuts();
  return {
    ok: true,
    actions: SHORTCUT_ACTIONS.map(function (d) {
      return { action: d.action, label: d.label, description: d.description, default: d.default || '' };
    }),
    shortcuts: currentShortcuts,
    platform: process.platform
  };
});

ipcMain.handle('save-shortcuts', async (event, payload) => {
  var incoming = (payload && payload.shortcuts) || {};
  var unknown = Object.keys(incoming).filter(function (k) { return !ACTION_LABELS[k]; });
  if (unknown.length) return { ok: false, error: '未知的操作：' + unknown.join('、') };
  for (const action of Object.keys(incoming)) {
    var value = incoming[action];
    if (typeof value !== 'string') return { ok: false, error: ACTION_LABELS[action] + ' 的快捷键格式不正确' };
    var check = PE_SHORTCUTS.validate(value);
    if (!check.ok) return { ok: false, error: ACTION_LABELS[action] + '：' + check.error };
  }
  // 没提交的动作沿用当前生效配置（而不是出厂默认），否则会漏掉与已有自定义绑定的冲突。
  var candidate = normalizeShortcutMap(currentShortcuts);
  SHORTCUT_ACTIONS.forEach(function (d) {
    if (Object.prototype.hasOwnProperty.call(incoming, d.action)) {
      candidate[d.action] = PE_SHORTCUTS.normalize(incoming[d.action]);
    }
  });
  var conflicts = PE_SHORTCUTS.findConflicts(candidate);
  if (conflicts.length) {
    var c = conflicts[0];
    var names = c.actions.map(function (a) { return ACTION_LABELS[a] || a; }).join(' 与 ');
    return {
      ok: false,
      error: '组合键 ' + PE_SHORTCUTS.format(c.accel, process.platform) + ' 同时分配给：' + names + '，请改掉其中一个'
    };
  }
  var r = saveShortcuts(candidate);
  currentShortcuts = loadShortcuts();
  buildAppMenu(currentShortcuts);
  return { ok: true, persisted: r.ok, target: r.target || '', shortcuts: currentShortcuts };
});

ipcMain.handle('reset-shortcuts', async () => {
  shortcutsInMemory = null;
  for (const p of shortcutConfigPaths()) {
    try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
  }
  currentShortcuts = defaultShortcuts();
  buildAppMenu(currentShortcuts);
  return { ok: true, shortcuts: currentShortcuts };
});

ipcMain.handle('set-shortcut-capture', async (event, payload) => {
  // 录制中临时撤掉所有 accelerator：否则按 Ctrl+S 录制时会触发一次真实的保存。
  // 渲染层即使没收到返回值也不能阻止录制，所以这里不抛错。
  buildAppMenu(currentShortcuts, { suppressAccelerators: !!(payload && payload.on) });
  return { ok: true };
});

// 供离线验证直接检查路径转换逻辑（主进程被 stub require 时也能取到）。
module.exports = {
  toFileUrl: toFileUrl,
  SHORTCUT_ACTIONS: SHORTCUT_ACTIONS,
  ACTION_LABELS: ACTION_LABELS,
  defaultShortcuts: defaultShortcuts,
  normalizeShortcutMap: normalizeShortcutMap,
  loadShortcuts: loadShortcuts,
  saveShortcuts: saveShortcuts,
  shortcutConfigPaths: shortcutConfigPaths,
  loadRecentFiles: loadRecentFiles,
  saveRecentFiles: saveRecentFiles,
  pushRecentFile: pushRecentFile,
  recentMenuItems: recentMenuItems,
  confirmClose: confirmClose,
  buildAppMenu: buildAppMenu,
  menuTemplate: menuTemplate
};
