/*
 * 预加载脚本：向页面暴露最小 API。
 *
 * 注意：Electron 20 起渲染进程默认开启 sandbox，沙箱化的 preload 只能
 * require('electron')，无法 require('fs') / require('path')。
 * 之前这里用 fs 同步读取 runtime.js，会让 preload 直接抛错，
 * window.pe 从未被暴露，editor.js 在取 window.pe.injectPath 时中断，
 * 表现为「打开原型」按钮点了没反应、组件库空白。
 * 现在文件读取统一交给主进程（get-runtime），preload 只依赖 electron 模块。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pe', {
  getRuntime: () => ipcRenderer.invoke('get-runtime'),
  createPrototype: () => ipcRenderer.invoke('create-prototype'),
  openFile: () => ipcRenderer.invoke('open-file'),
  openRecentFile: (filePath) => ipcRenderer.invoke('open-recent-file', filePath),
  activatePageDocument: (filePath) => ipcRenderer.invoke('activate-page-document', filePath),
  listSiblingPages: (filePath) => ipcRenderer.invoke('list-sibling-pages', filePath),
  openSiblingPage: (source, target) => ipcRenderer.invoke('open-sibling-page', { source, target }),
  getRecentFiles: () => ipcRenderer.invoke('get-recent-files'),
  listCustomComponents: () => ipcRenderer.invoke('custom-components-list'),
  saveCustomComponent: (component) => ipcRenderer.invoke('custom-component-save', component),
  renameCustomComponent: (component) => ipcRenderer.invoke('custom-component-rename', component),
  deleteCustomComponent: (id) => ipcRenderer.invoke('custom-component-delete', id),
  // 退出提醒用：主进程只读这个布尔值，不直接碰渲染层状态。
  notifyDirty: (dirty) => ipcRenderer.send('set-dirty', !!dirty),
  reloadFile: (filePath) => ipcRenderer.invoke('reload-file', filePath),
  readRecovery: (filePath) => ipcRenderer.invoke('recovery-read', filePath),
  sameRecoveryPath: (first, second) => ipcRenderer.invoke('recovery-same-path', first, second),
  writeRecovery: (payload) => ipcRenderer.invoke('recovery-write', payload),
  clearRecovery: (payload) => ipcRenderer.invoke('recovery-clear', payload),
  confirmRecovery: (payload) => ipcRenderer.invoke('recovery-confirm', payload),
  setRecoveryActive: (filePath) => ipcRenderer.send('recovery-set-active', filePath),
  confirmRefresh: (action) => ipcRenderer.invoke('confirm-refresh', action),
  notifySaveConflict: (message) => ipcRenderer.invoke('notify-save-conflict', message),
  saveFile: (payload) => ipcRenderer.invoke('save-file', payload),
  saveFileAs: (payload) => ipcRenderer.invoke('save-file-as', payload),
  exportStatic: (payload) => ipcRenderer.invoke('export-static', payload),
  restoreOriginal: (payload) => ipcRenderer.invoke('restore-original', payload),
  confirmPatchIssues: (issues) => ipcRenderer.invoke('confirm-patch-issues', issues),
  confirmHistoryDelete: (count) => ipcRenderer.invoke('confirm-history-delete', count),
  writePreview: (payload) => ipcRenderer.invoke('write-preview', payload),
  registerPreviewSession: (payload) => ipcRenderer.invoke('register-preview-session', payload),
  cleanupPreview: () => ipcRenderer.invoke('cleanup-preview'),
  // 主进程菜单点击时把动作名发过来；渲染层只收动作名，不碰 IPC 细节。
  onMenuAction: (callback) => ipcRenderer.on('pe-menu-action', (_event, action) => callback(action)),
  // 浏览器预览：HTML 里的原型点击被编辑拦截，交给浏览器才能试真实交互。
  getBrowser: () => ipcRenderer.invoke('get-browser'),
  saveBrowser: (browser) => ipcRenderer.invoke('save-browser', { browser }),
  pickBrowser: () => ipcRenderer.invoke('pick-browser'),
  openPreview: (payload) => ipcRenderer.invoke('open-preview', payload),
  // 快捷键设置：全部通过 IPC 交给主进程，渲染层不直接读写配置文件。
  getShortcuts: () => ipcRenderer.invoke('get-shortcuts'),
  saveShortcuts: (shortcuts) => ipcRenderer.invoke('save-shortcuts', { shortcuts }),
  resetShortcuts: () => ipcRenderer.invoke('reset-shortcuts'),
  setShortcutCapture: (on) => ipcRenderer.invoke('set-shortcut-capture', { on }),
  // 版本与自动更新：检查 GitHub Releases 并下载安装包。
  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  checkUpdate: () => ipcRenderer.invoke('check-update', { force: true }),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  openUpdatePage: () => ipcRenderer.invoke('open-update-page'),
  onUpdateAvailable: (callback) => ipcRenderer.on('pe-update-available', (_event, info) => callback(info)),
  onUpdateProgress: (callback) => ipcRenderer.on('pe-update-progress', (_event, info) => callback(info)),
  // AI 助手：请求与事件全部经主进程，渲染层不接触子进程。
  ai: {
    detect: () => ipcRenderer.invoke('ai-detect'),
    run: (payload) => ipcRenderer.invoke('ai-run', payload),
    saveCreatedPrototype: (html) => ipcRenderer.invoke('ai-save-created', { html }),
    cancel: (requestId) => ipcRenderer.invoke('ai-cancel', { requestId }),
    getSettings: () => ipcRenderer.invoke('ai-get-settings'),
    saveSettings: (settings) => ipcRenderer.invoke('ai-save-settings', settings),
    confirmPending: (label) => ipcRenderer.invoke('ai-confirm-pending', label),
    confirmPrivacy: () => ipcRenderer.invoke('ai-confirm-privacy'),
    // apiKey：字符串替换、null 清除、不传保持不变（不传时不放进参数，避免序列化差异）。
    saveProvider: (provider, apiKey) => ipcRenderer.invoke('ai-save-provider', apiKey === undefined ? { provider } : { provider, apiKey }),
    deleteProvider: (id) => ipcRenderer.invoke('ai-delete-provider', { id }),
    fetchModels: (request) => ipcRenderer.invoke('ai-fetch-models', request),
    testProvider: (request) => ipcRenderer.invoke('ai-test-provider', request),
    onEvent: (callback) => ipcRenderer.on('ai-event', (_event, value) => callback(value)),
    listSessions: () => ipcRenderer.invoke('ai-list-sessions'),
    loadSession: (id) => ipcRenderer.invoke('ai-load-session', id),
    newSession: () => ipcRenderer.invoke('ai-new-session'),
    appendSession: (payload) => ipcRenderer.invoke('ai-append-session', payload),
    deleteSession: (id) => ipcRenderer.invoke('ai-delete-session', id)
  }
});
