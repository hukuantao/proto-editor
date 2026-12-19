/* 编辑器壳层：补丁栈、打开/预览、属性面板、撤销重做、保存。 */
(function () {
  'use strict';
  var api = window.pe;
  var $ = function (id) { return document.getElementById(id); };
  var runtimeSource = '';

  // preload 若未能执行（window.pe 不存在），直接兜底提示，避免整个脚本静默中断。
  if (!api) {
    var statusEl = $('status');
    if (statusEl) statusEl.textContent = '预加载脚本未生效，编辑器不可用';
    return;
  }
  var feedback = window.PEFeedback ? window.PEFeedback.create({ document: document }) : null;
  var panels = window.PEPanelControls ? window.PEPanelControls.init({ document: document }) : null;

  var state = {
    path: null,
    // 打开时留在内存里的干净内容（已剥离旧注入块）。原文件被安全软件锁住读不回来时，
    // 保存仍能用它继续拼装，避免“读不到”直接变成“保存不了”。
    clean: '',
    revision: '',
    patches: [],
    undo: [],
    redo: [],
    // 与最后一次保存/打开时的补丁快照比较，得到退出提醒用的脏状态。
    savedPatches: '[]',
    clipboard: [],
    selected: null,
    placing: null,
    zoom: 1
  };

  // ---------- 快捷键设置 ----------
  // shortcuts.js 未加载时仍用这份兜底表，保证设置窗口不会因为缺脚本而白屏。
  var shortcutLib = window.PEShortcuts || null;
  var SHORTCUT_FALLBACK = [
    { action: 'new', label: '新建原型', description: '创建并编辑空白 HTML 原型', default: 'CmdOrCtrl+N' },
    { action: 'open', label: '打开原型…', description: '选择要编辑的 HTML 原型文件', default: 'CmdOrCtrl+O' },
    { action: 'save', label: '保存并覆盖', description: '写回原文件，写入前生成 .bak 备份', default: 'CmdOrCtrl+S' },
    { action: 'save-as', label: '另存为…', description: '把当前改动另存为新文件', default: 'CmdOrCtrl+Shift+S' },
    { action: 'preview', label: '预览原型（浏览器）', description: '用浏览器打开磁盘上的原型文件', default: 'CmdOrCtrl+P' },
    { action: 'pick-browser', label: '指定浏览器…', description: '选择用于预览的浏览器程序', default: 'CmdOrCtrl+Shift+P' },
    { action: 'undo', label: '撤销', description: '回退上一步修改', default: 'CmdOrCtrl+Z' },
    { action: 'redo', label: '重做', description: '恢复已撤销的修改', default: 'CmdOrCtrl+Y' },
    { action: 'zoom-in', label: '放大', description: '放大画布', default: 'CmdOrCtrl+Plus' },
    { action: 'zoom-out', label: '缩小', description: '缩小画布', default: 'CmdOrCtrl+Minus' },
    { action: 'zoom-reset', label: '实际大小（100%）', description: '恢复 100% 并归位画布', default: 'CmdOrCtrl+0' },
    { action: 'mode-edit', label: '切换到编辑模式', description: '鼠标用于选中与编辑元素', default: '' },
    { action: 'mode-pan', label: '切换到平移模式', description: '拖拽移动画布本身', default: '' },
    { action: 'mode-interact', label: '切换到交互模式（测试原型按钮）', description: '原型按钮恢复可点击', default: 'CmdOrCtrl+I' },
    { action: 'toggle-mode', label: '切换编辑 / 平移', description: '在编辑与平移之间切换', default: 'CmdOrCtrl+E' },
    { action: 'toggle-library', label: '显示 / 隐藏组件库', description: '收起或展开左侧组件库', default: 'CmdOrCtrl+B' },
    { action: 'toggle-inspector', label: '显示 / 隐藏属性面板', description: '收起或展开右侧属性面板', default: 'CmdOrCtrl+Alt+B' },
    { action: 'delete', label: '删除所选元素', description: '删除当前选中的原型元素', default: 'Delete' },
    { action: 'cancel-place', label: '取消放置', description: '退出组件放置状态', default: 'Esc' },
    { action: 'help', label: '快捷键说明', description: '打开快捷键速查', default: 'F1' },
    { action: 'shortcut-settings', label: '快捷键设置…', description: '打开快捷键设置窗口', default: '' },
    { action: 'default-browser', label: '改用系统默认浏览器', description: '清除已指定的预览浏览器', default: '' }
  ];
  var shortcutState = {
    actions: SHORTCUT_FALLBACK,
    map: {},
    draft: {},
    platform: 'win32',
    open: false,
    recording: '',
    saving: false
  };

  function sNormalize(value) { return shortcutLib ? shortcutLib.normalize(value) : (value || ''); }
  function sValidate(value) { return shortcutLib ? shortcutLib.validate(value) : { ok: true }; }
  function sFormat(value) { return shortcutLib ? shortcutLib.format(value, shortcutState.platform) : (value || '不设置'); }
  function sFromKeyEvent(e) { return shortcutLib ? shortcutLib.fromKeyEvent(e, shortcutState.platform) : ''; }
  function sFindConflicts(map) { return shortcutLib ? shortcutLib.findConflicts(map) : []; }
  function defaultShortcutMap() {
    var m = {};
    shortcutState.actions.forEach(function (d) { m[d.action] = d.default || ''; });
    return m;
  }
  function shortcutHint(action) {
    var value = shortcutState.map[action];
    return value ? '（' + sFormat(value) + '）' : '';
  }
  function setShortcutTitle(id, base, action) {
    var el = $(id);
    if (el) el.title = base + shortcutHint(action);
  }
  function labelOf(action) {
    for (var i = 0; i < shortcutState.actions.length; i++) {
      if (shortcutState.actions[i].action === action) return shortcutState.actions[i].label;
    }
    return action;
  }

  // webview 先脱离文档创建：preload 属性必须在元素插入 DOM（触发导航）之前设置，
  // 否则会被忽略，交互层注入不进去。
  var wv = document.createElement('webview');
  wv.id = 'preview';
  // 宿主与 inject.js 同目录，先设置预加载路径再将 webview 接入文档。
  if (window.location.protocol === 'file:') wv.setAttribute('preload', new URL('inject.js', window.location.href).href);

  // 画布容器：webview 放进 stage，平移时整体移动 stage（即“画布”本身）。
  // 之前把平移交给原型内部 window.scrollBy，滚的是原型页面的内容，
  // 看起来像在翻页面而不是拖动画布。
  var stage = document.createElement('div');
  stage.className = 'stage';
  stage.appendChild(wv);

  // 平移覆盖层：盖在 stage 之上，只有「平移画布」打开时才接收鼠标事件，
  // 避免拖动画布时把点击传到原型里误选元素。
  var panLayer = document.createElement('div');
  panLayer.className = 'pan-layer';
  var panOffset = { x: 0, y: 0 };
  var panDrag = null;
  var temporarySpace = false, temporaryMiddle = false;

  function updatePanLayer() {
    panLayer.style.display = (mode === 'pan' || (mode === 'edit' && (temporarySpace || temporaryMiddle))) ? 'block' : 'none';
  }
  function stopTemporaryPan() {
    temporarySpace = false; temporaryMiddle = false; panDrag = null;
    panLayer.classList.remove('dragging');
    updatePanLayer();
    send({ cmd: 'temporary-pan-end', release: true });
  }
  function inputFocused(target) {
    return !!(target && target.closest && target.closest('input,textarea,select,button,[contenteditable]:not([contenteditable="false"])'));
  }
  function beginPan(x, y, button) {
    panDrag = { sx: x, sy: y, ox: panOffset.x, oy: panOffset.y, button: button };
    panLayer.classList.add('dragging');
  }
  function temporaryPanMessage(data) {
    if (!data || mode !== 'edit' || !state.path) return;
    if (data.phase === 'cancel') stopTemporaryPan();
    else if (data.phase === 'space-down') { temporarySpace = true; updatePanLayer(); }
    else if (data.phase === 'space-up') { temporarySpace = false; if (!temporaryMiddle) stopTemporaryPan(); }
    else if (data.phase === 'start' && (data.button === 1 || (data.button === 0 && temporarySpace)) && Number.isFinite(data.x) && Number.isFinite(data.y)) {
      var rect = wv.getBoundingClientRect();
      temporaryMiddle = data.button === 1; updatePanLayer();
      beginPan(rect.left + data.x * state.zoom, rect.top + data.y * state.zoom, data.button);
    } else if (data.phase === 'move' && panDrag && (temporaryMiddle || temporarySpace)) {
      var viewRect = wv.getBoundingClientRect();
      panOffset.x = panDrag.ox + viewRect.left + data.x * state.zoom - panDrag.sx;
      panOffset.y = panDrag.oy + viewRect.top + data.y * state.zoom - panDrag.sy;
      applyPan();
    } else if (data.phase === 'end' && panDrag && (temporaryMiddle || temporarySpace)) {
      temporaryMiddle = false; panDrag = null; panLayer.classList.remove('dragging'); updatePanLayer();
    }
  }

  function applyPan() {
    // 用 left/top 定位而不是 CSS transform：webview 是独立合成的客户层，
    // 某些 Electron 版本下容器 transform 不会带动客户层，left/top 一定能移动。
    stage.style.left = panOffset.x + 'px';
    stage.style.top = panOffset.y + 'px';
  }
  function resetPan() {
    panOffset = { x: 0, y: 0 };
    panDrag = null;
    panLayer.classList.remove('dragging');
    applyPan();
  }

  panLayer.addEventListener('mousedown', function (e) {
    if (mode !== 'pan' && !(temporarySpace && e.button === 0) && e.button !== 1) return;
    beginPan(e.clientX, e.clientY, e.button);
    e.preventDefault();
  });
  $('canvas').addEventListener('mousedown', function (e) {
    if (mode !== 'edit' || e.button !== 1 || e.target !== $('canvas')) return;
    temporaryMiddle = true; updatePanLayer(); beginPan(e.clientX, e.clientY, 1); e.preventDefault();
  });
  window.addEventListener('mousemove', function (e) {
    if (!panDrag) return;
    panOffset.x = panDrag.ox + (e.clientX - panDrag.sx);
    panOffset.y = panDrag.oy + (e.clientY - panDrag.sy);
    applyPan();
  });
  window.addEventListener('mouseup', function () {
    if (!panDrag) return;
    panDrag = null;
    panLayer.classList.remove('dragging');
    if (temporaryMiddle) { temporaryMiddle = false; updatePanLayer(); }
    send({ cmd: 'temporary-pan-end', release: false });
  });
  window.addEventListener('keydown', function (e) {
    if (e.code !== 'Space' || e.repeat || e.ctrlKey || e.altKey || e.metaKey || mode !== 'edit' || !state.path || inputFocused(e.target)) return;
    temporarySpace = true; updatePanLayer(); e.preventDefault();
  }, true);
  window.addEventListener('keyup', function (e) {
    if (e.code !== 'Space' || !temporarySpace) return;
    temporarySpace = false; if (!temporaryMiddle) stopTemporaryPan(); e.preventDefault();
  }, true);
  window.addEventListener('blur', function () { if (temporarySpace || temporaryMiddle) stopTemporaryPan(); });

  $('canvas').appendChild(stage);
  $('canvas').appendChild(panLayer);

  // 注入脚本路径与运行时源码由主进程提供（沙箱 preload 里没有 fs）。
  var runtimeFailure = '';
  var runtimeReady = api.getRuntime().then(function (rt) {
    runtimeSource = (rt && rt.source) || '';
    // 挂载后不能更换预加载脚本；路径不一致时中止预览。
    if (rt && rt.injectUrl) {
      var initialPreload = wv.getAttribute('preload');
      if (initialPreload && initialPreload !== rt.injectUrl) throw new Error('预加载脚本路径不一致');
      if (!initialPreload) wv.setAttribute('preload', rt.injectUrl);
    }
    return rt;
  }).catch(function (e) {
    runtimeFailure = '加载编辑器运行时失败：' + ((e && e.message) || e);
    setStatus(runtimeFailure);
    return null;
  });

  // ---------- 组件库 ----------
  var COMPONENTS = [
    { name: '主按钮', html: '<button style="padding:8px 18px;border:0;border-radius:6px;background:#2f6fed;color:#fff;font-size:14px;cursor:pointer;">按钮</button>' },
    { name: '次按钮', html: '<button style="padding:8px 18px;border:1px solid #2f6fed;border-radius:6px;background:#fff;color:#2f6fed;font-size:14px;cursor:pointer;">按钮</button>' },
    { name: '文本段落', html: '<p style="margin:8px 0;line-height:1.7;font-size:14px;">这是一段新添加的文本内容。</p>' },
    { name: '标题', html: '<h3 style="margin:8px 0;font-size:18px;font-weight:700;">新标题</h3>' },
    { name: '信息卡片', html: '<div style="padding:14px 16px;border:1px solid #e4e8f0;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.06);"><b>卡片标题</b><div style="margin-top:6px;color:#667085;">卡片描述内容</div></div>' },
    { name: '标签徽标', html: '<span style="display:inline-block;padding:2px 10px;border-radius:12px;background:#e8f0ff;color:#2f6fed;font-size:12px;">标签</span>' },
    { name: '输入框', html: '<input type="text" placeholder="请输入" style="padding:8px 10px;border:1px solid #c8cfdb;border-radius:6px;font-size:14px;">' },
    { name: '分割线', html: '<hr style="width:160px;border:0;border-top:1px solid #e4e8f0;margin:12px 0;">' },
    { name: '提示条', html: '<div style="padding:10px 14px;border-left:4px solid #2f6fed;background:#f0f5ff;border-radius:4px;">提示信息内容</div>' },
    { name: '图片占位', html: '<div style="width:160px;height:100px;border:1px dashed #b8c2d4;border-radius:6px;display:grid;place-items:center;color:#98a2b3;">图片</div>' },
    { name: '矩形', html: '<div data-pe-kind="shape" style="width:160px;height:90px;background:#e8f0ff;border:1px solid #2f6fed;border-radius:0;"></div>' },
    { name: '圆角矩形', html: '<div data-pe-kind="shape" style="width:160px;height:90px;background:#e8f0ff;border:1px solid #2f6fed;border-radius:12px;"></div>' },
    { name: '椭圆', html: '<div data-pe-kind="shape" style="width:120px;height:90px;background:#e8f0ff;border:1px solid #2f6fed;border-radius:50%;"></div>' },
    { name: '下拉框', html: '<select data-pe-kind="select" style="width:160px;padding:8px;border:1px solid #c8cfdb;border-radius:4px;background:#fff;"><option value="1">选项一</option><option value="2">选项二</option><option value="3">选项三</option></select>' },
    { name: '多行输入', html: '<textarea data-pe-kind="input" placeholder="请输入" style="width:180px;height:80px;padding:8px;border:1px solid #c8cfdb;border-radius:4px;"></textarea>' },
    { name: '复选框', html: '<input data-pe-kind="choice" type="checkbox" style="width:16px;height:16px;">' },
    { name: '单选框', html: '<input data-pe-kind="choice" type="radio" style="width:16px;height:16px;">' }
  ];
  if (Array.isArray(window.PEExtraComponents)) COMPONENTS = COMPONENTS.concat(window.PEExtraComponents);
  // 第二个字段为 icons.js 中的图标名，组件库按它渲染 SVG 缩略图。
  var COMPONENT_CATEGORIES = {
    '主按钮': ['基础', 'button'], '次按钮': ['基础', 'buttonGhost'], '文本段落': ['基础', 'paragraph'],
    '标题': ['基础', 'heading'], '分割线': ['基础', 'divider'], '标签徽标': ['基础', 'badge'],
    '输入框': ['表单', 'input'], '信息卡片': ['容器与内容', 'card'],
    '提示条': ['容器与内容', 'alert'], '图片占位': ['容器与内容', 'picture'],
    '矩形': ['图形', 'square'], '圆角矩形': ['图形', 'roundedSquare'], '椭圆': ['图形', 'circle'],
    '下拉框': ['表单', 'select'], '多行输入': ['表单', 'textarea'], '复选框': ['表单', 'checkbox'], '单选框': ['表单', 'radio']
  };
  COMPONENTS.forEach(function (c) {
    var meta = COMPONENT_CATEGORIES[c.name] || [c.category || '其他', c.icon || 'circle'];
    c.category = meta[0]; c.icon = meta[1];
  });
  // 主题色偏好只影响新插入的内置组件，不写入原型设置。
  var prototypeThemeColor = null, usePrototypeTheme = false;
  var themeSwitch = $('theme-use-prototype'), themeKey = 'proto-editor-use-prototype-theme-v1';
  try { usePrototypeTheme = window.localStorage.getItem(themeKey) === 'true'; } catch (e) { /* 存储不可用时沿用默认设置。 */ }
  if (themeSwitch) {
    themeSwitch.checked = usePrototypeTheme;
    themeSwitch.addEventListener('change', function () {
      usePrototypeTheme = this.checked;
      try { window.localStorage.setItem(themeKey, String(usePrototypeTheme)); } catch (e) { setStatus('主色设置无法保存，仅本次运行有效'); }
      if (usePrototypeTheme && !prototypeThemeColor) setStatus('尚未识别原型主色，继续使用默认颜色');
      refreshThemePlacement();
    });
  }
  function themeComponentHtml(component) {
    return usePrototypeTheme && prototypeThemeColor && !component.custom && window.PEThemeControls
      ? window.PEThemeControls.apply(component.html, prototypeThemeColor, document) : component.html;
  }
  function refreshThemePlacement() {
    if (state.placing && state.path) send({ cmd: 'place', html: themeComponentHtml(state.placing), name: state.placing.name, custom: !!state.placing.custom, namespace: state.placing.namespace || '', placementMode: placementMode });
  }
  // 放置模式是编辑器偏好，不写入原型文件。
  var placementMode = 'flow', placementModeKey = 'proto-editor-placement-mode-v1';
  try { if (window.localStorage.getItem(placementModeKey) === 'free') placementMode = 'free'; } catch (e) { /* 存储不可用时采用默认模式。 */ }
  $('placement-free').checked = placementMode === 'free';
  $('placement-free').addEventListener('change', function () {
    placementMode = this.checked ? 'free' : 'flow';
    try { window.localStorage.setItem(placementModeKey, placementMode); }
    catch (e) { setStatus('放置模式无法保存，仅本次运行有效'); }
    send({ cmd: 'placement-mode', mode: placementMode });
  });
  var componentLibrary = window.PEComponentLibrary.createLibrary({
    document: document, list: $('component-list'), search: $('component-search'), components: COMPONENTS,
    onActivate: function (c) {
      if (!state.path) { setStatus('请先打开一个原型文件'); return false; }
      if (mode !== 'edit') setMode('edit');
      state.placing = c;
      $('btn-cancel-place').hidden = false;
      send({ cmd: 'place', html: themeComponentHtml(c), name: c.name, custom: !!c.custom, namespace: c.namespace || '', placementMode: placementMode });
      setStatus('请在原型中点击放置「' + c.name + '」');
    },
    onDragStart: function (c, e) {
      if (!state.path) { setStatus('请先打开一个原型文件'); return false; }
      if (mode !== 'edit') setMode('edit');
      send({ cmd: 'cancel-place' });
      var token = Date.now().toString(36) + Math.random().toString(36).slice(2);
      send({ cmd: 'prepare-component-drag', token: token, html: themeComponentHtml(c), name: c.name, custom: !!c.custom, namespace: c.namespace || '', placementMode: placementMode });
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', 'PE_COMPONENT:' + token);
      setStatus('拖动「' + c.name + '」到画布放置');
      return token;
    },
    onDragEnd: function (c, e, token) {
      if (token) setTimeout(function () { send({ cmd: 'clear-component-drag', token: token }); }, 500);
    },
    onRename: function (c) { openCustomComponentDialog('rename', c); },
    onDelete: function (c) { openCustomComponentDialog('delete', c); }
  });

  function send(cmd) {
    if (!wv.send || navigationAway) return false;
    try {
      wv.send('pe-command', cmd);
      return true;
    } catch (e) {
      // 首次加载前没有可接收命令的 guest，模式等设置会在注入就绪后同步。
      if (e && e.message === 'The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.') return false;
      throw e;
    }
  }
  var contextMenu = window.PEContextMenu ? window.PEContextMenu.create({ document: document, onAction: performContextAction }) : null;
  async function performContextAction(action) {
    var current = state.selected;
    try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
    if (current !== state.selected) return;
    if (action === 'save-component') { await captureCustomComponent(); return; }
    if (action === 'copy-style' || action === 'paste-style') {
      var styleButton = $(action === 'copy-style' ? 'appearance-copy' : 'appearance-paste');
      if (styleButton) styleButton.click();
      return;
    }
    if (action === 'duplicate') { send({ cmd: 'copy' }); send({ cmd: 'paste' }); return; }
    if (['copy', 'paste', 'up', 'down', 'front', 'back', 'delete'].indexOf(action) !== -1) send({ cmd: action });
  }
  var layersPanel = window.PELayers ? window.PELayers.create({
    document: document, send: send, status: setStatus,
    select: async function (selector) {
      try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
      if (mode !== 'edit') setMode('edit');
      send({ cmd: 'layer-select', selector: selector });
    },
    selectGroup: async function (id) {
      try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
      if (mode !== 'edit') setMode('edit');
      send({ cmd: 'layer-select-group', id: id });
    },
    captureGroup: async function () {
      try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
      if (mode !== 'edit') { setStatus('请先在编辑模式选择元件'); return; }
      send({ cmd: 'layer-group-capture' });
    },
    move: async function (selector, direction) {
      try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
      if (mode !== 'edit') setMode('edit');
      send({ cmd: 'layer-move', selector: selector, direction: direction });
    }
  }) : null;
  var changeHistory = window.PEChangeHistory ? window.PEChangeHistory.create({
    document: document, mount: $('change-history'),
    onSelect: async function (selector) {
      try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
      if (mode !== 'edit') setMode('edit');
      send({ cmd: 'layer-select', selector: selector });
    },
    onDelete: deleteHistoryPatch
  }) : null;
  var historyInspectTimer = null, historyInspectVersion = 0, historyIssues = [], historyIssuesSnapshot = '';
  // 诊断结果只应用到发起检查时的文档和补丁快照。
  function refreshChangeHistory() {
    if (!changeHistory) return;
    var key = String(state.path) + JSON.stringify(state.patches);
    if (key !== historyIssuesSnapshot) { historyIssues = []; historyIssuesSnapshot = key; }
    changeHistory.render(state.patches, historyIssues);
    var version = ++historyInspectVersion;
    if (historyInspectTimer) clearTimeout(historyInspectTimer);
    if (!state.path || !previewLoaded || navigationAway) return;
    historyInspectTimer = setTimeout(async function () {
      var path = state.path, session = activeGuestSession, snapshot = JSON.stringify(state.patches);
      try {
        var json = snapshot.replace(/</g, '\\u003c');
        var issues = await wv.executeJavaScript('(function(){if(!(' + currentPreviewGuard() + ') || typeof window.__PE_INSPECT_PATCHES__ !== "function") return null; return window.__PE_INSPECT_PATCHES__(' + json + ');})()');
        if (version !== historyInspectVersion || state.path !== path || session !== activeGuestSession || snapshot !== JSON.stringify(state.patches) || !Array.isArray(issues)) return;
        historyIssues = issues;
        changeHistory.render(state.patches, issues);
      } catch (e) { /* 预览重载期间稍后重新检查。 */ }
    }, 200);
  }
  // 结构或定位属性变化可能影响后续任意选择器，按后续记录保守计数。
  function affectedHistoryCount(patches, index, childPath) {
    var target = patches[index], structural = false, selectors = [], later = [], found = false;
    (childPath || []).forEach(function (part) { target = target && target.patches && target.patches[part]; });
    function visit(patch) {
      if (!patch) return;
      if (patch === target) {
        found = true;
        collect(patch);
        return;
      }
      if (patch.type === 'batch') { (patch.patches || []).forEach(visit); return; }
      if (found) later.push(patch);
    }
    function collect(patch) {
      if (!patch) return;
      if (patch.type === 'batch') { (patch.patches || []).forEach(collect); return; }
      if (['insert', 'delete', 'reorder', 'reorder-edge'].indexOf(patch.type) !== -1 ||
          (patch.type === 'attr' && ['id', 'class'].indexOf(patch.name) !== -1)) structural = true;
      if (patch.selector) selectors.push(patch.selector);
    }
    patches.forEach(visit);
    return later.filter(function (patch) {
      var selector = patch.selector || patch.parentSelector;
      var alreadyInvalid = selector && historyIssues.some(function (issue) { return issue.selector === selector && (issue.reason === 'missing' || issue.reason === 'invalid'); });
      return !alreadyInvalid && (structural || (!!patch.selector && selectors.indexOf(patch.selector) !== -1));
    }).length;
  }
  async function deleteHistoryPatch(index, childPath) {
    if (historyBusy || !state.path) return;
    historyBusy = true;
    try {
      var beforeFlush = JSON.stringify(state.patches), originalPath = state.path;
      await flushPendingProperties();
      if (originalPath !== state.path || beforeFlush !== JSON.stringify(state.patches)) { setStatus('修改记录已变化，请重试'); return; }
      var snapshot = JSON.stringify(state.patches), path = state.path, session = activeGuestSession;
      if (index < 0 || index >= state.patches.length) return;
      var affected = affectedHistoryCount(state.patches, index, childPath);
      if (affected && !(api.confirmHistoryDelete && await api.confirmHistoryDelete(affected))) return;
      if (state.path !== path || activeGuestSession !== session || JSON.stringify(state.patches) !== snapshot) {
        setStatus('修改记录已变化，请重试'); return;
      }
      var next = JSON.parse(snapshot), list = next, positions = [index].concat(childPath || []);
      for (var i = 0; i < positions.length - 1; i++) {
        if (!list[positions[i]] || !Array.isArray(list[positions[i]].patches)) return;
        list = list[positions[i]].patches;
      }
      if (positions[positions.length - 1] < 0 || positions[positions.length - 1] >= list.length) return;
      list.splice(positions[positions.length - 1], 1);
      if (await replayFrom(next)) setStatus('已删除修改记录，可撤销恢复');
      else setStatus('修改记录已变化，请重试');
    } catch (e) { setStatus('删除修改失败：' + e.message); }
    finally { historyBusy = false; }
  }
  $('patch-count').addEventListener('click', function () {
    if (isPanelCollapsed('library')) setPanelCollapsed('library', false);
    if (panels && panels.showSidebar) panels.showSidebar(2);
  });
  var pagesPanel = window.PEPagesPanel ? window.PEPagesPanel.create({
    document: document, mount: $('pages-list'), select: $('interaction-pages'), input: $('interaction-value'),
    open: function (page) { doOpen(page, true); }
  }) : null;
  var pagesRequest = 0;
  // 路径提交后刷新页面，忽略旧文档迟到的结果。
  async function refreshPages() {
    var request = ++pagesRequest, source = state.path;
    if (!pagesPanel || !source || !api.activatePageDocument || !api.listSiblingPages) return;
    try {
      if (!await api.activatePageDocument(source)) throw new Error('页面目录授权失败');
      var result = await api.listSiblingPages(source);
      if (request !== pagesRequest || state.path !== source) return;
      if (!result || !result.ok) throw new Error(result && result.error || '读取页面列表失败');
      pagesPanel.setPages(result.pages, result.current || source);
    } catch (e) {
      if (request === pagesRequest && state.path === source) { pagesPanel.setPages([], ''); setStatus(e.message); }
    }
  }
  // 自定义组件只存清理后的克隆，不改动画布中的原节点。
  var customComponentMode = '', customComponentItem = null, customComponentHtml = '', customComponentNamespace = '', customComponentBusy = false;
  async function refreshCustomComponents() {
    if (!api.listCustomComponents) return;
    try {
      var result = await api.listCustomComponents();
      if (result && result.ok) componentLibrary.setCustom(result.components);
      else if (result && result.error) setStatus(result.error);
    } catch (e) { setStatus('读取自定义组件失败：' + e.message); }
  }
  function closeCustomComponentDialog() {
    if (customComponentBusy) return;
    $('custom-component-mask').hidden = true; customComponentMode = ''; customComponentItem = null; customComponentHtml = ''; customComponentNamespace = '';
  }
  function openCustomComponentDialog(mode, item, html, namespace) {
    customComponentMode = mode; customComponentItem = item || null; customComponentHtml = html || ''; customComponentNamespace = namespace || '';
    $('custom-component-title').textContent = mode === 'save' ? '存为组件' : mode === 'rename' ? '重命名组件' : '删除组件';
    $('custom-component-tip').textContent = mode === 'delete' ? '确定删除「' + item.name + '」？' : '样式来自当前原型，放入其他原型时可能需要调整。';
    $('custom-component-fields').hidden = mode === 'delete';
    $('custom-component-name').value = item ? item.name : '';
    $('custom-component-category').value = item ? item.category : '常用';
    $('custom-component-error').hidden = true;
    $('custom-component-submit').textContent = mode === 'delete' ? '删除' : '保存';
    $('custom-component-mask').hidden = false;
    (mode === 'delete' ? $('custom-component-submit') : $('custom-component-name')).focus();
  }
  async function captureCustomComponent() {
    var current = state.selected, path = state.path, session = activeGuestSession;
    if (!current || !current.selector || !path) { setStatus('请先选择要保存的元件'); return; }
    try {
      await flushPendingProperties();
      if (current !== state.selected || path !== state.path || session !== activeGuestSession) { setStatus('选区已变化，请重试'); return; }
      var result = await historyRequest({ cmd: 'component-capture', selector: current.selector }, 'pe-component-captured');
      if (current !== state.selected || path !== state.path || session !== activeGuestSession) { setStatus('选区已变化，请重试'); return; }
      if (!result || !result.ok || !result.html) { setStatus('元件已失效，无法存为组件'); return; }
      openCustomComponentDialog('save', null, result.html, result.namespace);
    } catch (e) { setStatus('存为组件失败：' + e.message); }
  }
  $('btn-save-component').addEventListener('click', captureCustomComponent);
  $('custom-component-close').addEventListener('click', closeCustomComponentDialog);
  $('custom-component-cancel').addEventListener('click', closeCustomComponentDialog);
  $('custom-component-submit').addEventListener('click', async function () {
    if (customComponentBusy || !customComponentMode) return;
    var name = $('custom-component-name').value.trim(), category = $('custom-component-category').value.trim();
    if (customComponentMode !== 'delete' && (!name || !category)) {
      $('custom-component-error').textContent = '请填写组件名称和分类'; $('custom-component-error').hidden = false; return;
    }
    customComponentBusy = true; this.disabled = true;
    try {
      var result;
      if (customComponentMode === 'save') result = await api.saveCustomComponent({ name: name, category: category, html: customComponentHtml, namespace: customComponentNamespace });
      else if (customComponentMode === 'rename') result = await api.renameCustomComponent({ id: customComponentItem.id, name: name, category: category });
      else result = await api.deleteCustomComponent(customComponentItem.id);
      if (!result || !result.ok) throw new Error(result && result.error || '操作失败');
      setStatus(customComponentMode === 'delete' ? '已删除组件' : '组件已保存');
      customComponentBusy = false; closeCustomComponentDialog();
      await refreshCustomComponents();
    } catch (e) { $('custom-component-error').textContent = e.message; $('custom-component-error').hidden = false; setStatus(e.message); }
    finally { customComponentBusy = false; this.disabled = false; }
  });
  document.addEventListener('keydown', function (event) {
    if (!$('custom-component-mask').hidden && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCustomComponentDialog(); }
  }, true);
  refreshCustomComponents();
  // 每个原型独立保存辅助线；存储不可用时本次运行仍可使用。
  var guideCache = {}, guideState = { lines: [], visible: true, snap: true }, guideStorageWarned = false;
  function guideKey(path) { return 'proto-editor-guides-v1:' + String(path || '').replace(/\\/g, '/').toLowerCase(); }
  function persistGuides() {
    if (!state.path) return;
    var key = guideKey(state.path), value = JSON.stringify(guideState);
    guideCache[key] = value;
    try { window.localStorage.setItem(key, value); }
    catch (e) {
      if (!guideStorageWarned) { guideStorageWarned = true; setStatus('辅助线存储不可用，本次运行内仍可使用'); }
    }
  }
  function restoreGuides(path) {
    var key = guideKey(path), raw = guideCache[key], data = null;
    try { raw = raw || window.localStorage.getItem(key); }
    catch (e) {
      if (!guideStorageWarned) { guideStorageWarned = true; setStatus('辅助线存储不可用，本次运行内仍可使用'); }
    }
    try { data = raw ? JSON.parse(raw) : null; } catch (e) { data = null; }
    guideState = {
      lines: data && Array.isArray(data.lines) ? data.lines.filter(function (g) { return g && (g.axis === 'x' || g.axis === 'y') && Number.isFinite(g.position); }) : [],
      visible: !data || data.visible !== false,
      snap: !data || data.snap !== false
    };
    $('guide-visible').checked = guideState.visible;
    $('snap-enabled').checked = guideState.snap;
    if (panels) panels.syncGuide();
  }
  function syncGuides() {
    send({ cmd: 'guides-set', lines: guideState.lines });
    send({ cmd: 'guide-visible', on: guideState.visible });
    send({ cmd: 'snap', on: guideState.snap });
  }
  function requireGuideDocument() {
    if (state.path) return true;
    setStatus('请先打开原型文件'); return false;
  }
  function addGuide(axis) {
    if (!requireGuideDocument()) return;
    if (mode !== 'edit') setMode('edit');
    if (!guideState.visible) {
      guideState.visible = true; $('guide-visible').checked = true; persistGuides();
      send({ cmd: 'guide-visible', on: true });
    }
    send({ cmd: 'guide-add', axis: axis });
  }
  $('btn-guide-horizontal').addEventListener('click', function () { addGuide('y'); });
  $('btn-guide-vertical').addEventListener('click', function () { addGuide('x'); });
  $('btn-guide-clear').addEventListener('click', function () { if (requireGuideDocument()) send({ cmd: 'guides-clear' }); });
  $('guide-visible').addEventListener('change', function () { guideState.visible = this.checked; persistGuides(); send({ cmd: 'guide-visible', on: this.checked }); });
  $('snap-enabled').addEventListener('change', function () { guideState.snap = this.checked; persistGuides(); send({ cmd: 'snap', on: this.checked }); });
  function syncLayoutOptions() {
    if (!state.path) return;
    send({ cmd: 'layout-grid', on: $('layout-show-grid').checked });
    send({ cmd: 'layout-ruler', on: $('layout-show-ruler').checked });
    send({ cmd: 'layout-distance', on: $('layout-show-distance').checked });
  }
  ['layout-show-grid', 'layout-show-ruler', 'layout-show-distance'].forEach(function (id) {
    $(id).addEventListener('change', syncLayoutOptions);
  });
  // webview 每次（重新）加载后 inject.js 都从编辑模式起步；
  // 若编辑器当前处于平移/交互模式，需要在注入就绪后同步过去，避免状态不一致。
  function applyModeToWebview() {
    var currentMode = (typeof mode === 'string') ? mode : 'edit';
    send({ cmd: 'pan', on: currentMode === 'pan' });
    send({ cmd: 'interact', on: currentMode === 'interact' });
    syncGuides();
    if (layersPanel) layersPanel.sync();
    syncLayoutOptions();
  }
  function setStatus(s) {
    var el = $('status');
    el.textContent = s;
    // 状态栏宽度有限会被省略号截断，完整信息挂到 title 上，悬停可见。
    el.title = s;
  }
  function setResult(message, error) {
    setStatus(message);
    if (feedback) feedback.toast(message, { error: !!error });
  }
  function isDirty() {
    return JSON.stringify(state.patches) !== state.savedPatches;
  }
  // 所有恢复快照读写串行执行，防止保存后的旧写入重新生成恢复文件。
  var recoveryQueue = Promise.resolve(), recoveryObservedPath = '', recoveryObservedDirty = false;
  function queueRecovery(task) {
    recoveryQueue = recoveryQueue.then(task, task).catch(function () { /* 主进程已记录恢复文件错误。 */ });
    return recoveryQueue;
  }
  function clearRecovery(path, savedAt) {
    if (!path || typeof api.clearRecovery !== 'function') return Promise.resolve();
    return queueRecovery(function () { return api.clearRecovery({ path: path, expectedSavedAt: savedAt }); });
  }
  function writeRecovery() {
    if (!state.path || !isDirty() || typeof api.writeRecovery !== 'function') return Promise.resolve();
    var path = state.path, revision = state.revision;
    return queueRecovery(function () {
      if (state.path !== path || state.revision !== revision || !isDirty()) return;
      return api.writeRecovery({ path: path, revision: revision, patches: JSON.parse(JSON.stringify(state.patches)), savedAt: Date.now() });
    });
  }
  function observeRecovery(path, dirty) {
    // 撤销回保存状态后不应再次提示已不存在的修改。
    if (path && path === recoveryObservedPath && recoveryObservedDirty && !dirty) clearRecovery(path);
    recoveryObservedPath = path; recoveryObservedDirty = dirty;
  }
  function activeRecovery(path) {
    if (api.setRecoveryActive) api.setRecoveryActive(path || '');
  }
  if (typeof api.writeRecovery === 'function') setInterval(writeRecovery, 10000);

  function refreshCounts() {
    var dirty = isDirty();
    var path = state.path || '';
    observeRecovery(path, dirty);
    $('canvas').classList.toggle('has-document', !!path);
    $('canvas-empty').hidden = !!path;
    $('document-name').textContent = path ? path.split(/[\\/]/).pop() : '画布';
    $('document-name').title = path;
    $('document-dirty').hidden = !dirty;
    $('file-path').hidden = !path;
    $('file-path').textContent = path;
    $('file-path').title = path;
    $('patch-count').textContent = state.patches.length + ' 处修改';
    $('patch-count').title = '打开修改记录（可撤销 ' + state.undo.length + '，可重做 ' + state.redo.length + '）';
    refreshChangeHistory();
    $('btn-undo').disabled = state.undo.length === 0;
    $('btn-redo').disabled = state.redo.length === 0;
    $('btn-save').disabled = !state.path;
    notifyDirty(dirty);
  }
  // 主进程据此决定关闭窗口时是否提醒；这里不弹窗，避免遮挡 webview 交互。
  // 待确认的 AI 预览不进补丁栈（isDirty 为 false），但关闭窗口会丢弃它，所以也算作未保存。
  function notifyDirty(dirty) {
    if (api.notifyDirty) api.notifyDirty(!!dirty || !!(aiPanel && aiPanel.hasPending()));
  }

  // 把当前生效的快捷键同步到界面提示（工具栏 title 与状态栏），不再写死 Ctrl+...。
  function refreshShortcutUi() {
    if (!shortcutState.map || !Object.keys(shortcutState.map).length) shortcutState.map = defaultShortcutMap();
    var tip = $('tip');
    if (tip) {
      tip.textContent = '编辑模式：单击选中 · 双击改文字 · 拖拽移动 · 拉手柄缩放 · Delete 删除　|　' +
        '交互模式：原型按钮可正常点击　|　快捷键：' + sFormat(shortcutState.map.help || 'F1') +
        ' 帮助 · ' + (shortcutState.map['shortcut-settings']
          ? sFormat(shortcutState.map['shortcut-settings']) + ' 设置'
          : '菜单「设置 → 快捷键设置…」可自定义');
      tip.title = tip.textContent;
    }
    setShortcutTitle('btn-new', '新建原型', 'new');
    setShortcutTitle('btn-open', '打开原型', 'open');
    setShortcutTitle('btn-save', '保存并覆盖', 'save');
    setShortcutTitle('btn-preview', '用浏览器打开原型，测试真实页面交互', 'preview');
    setShortcutTitle('btn-undo', '撤销', 'undo');
    setShortcutTitle('btn-redo', '重做', 'redo');
    setShortcutTitle('btn-zoom-out', '缩小', 'zoom-out');
    setShortcutTitle('btn-zoom-reset', '恢复 100%', 'zoom-reset');
    setShortcutTitle('btn-zoom-in', '放大', 'zoom-in');
    setShortcutTitle('btn-mode-edit', '编辑模式：点击选中元素', 'mode-edit');
    setShortcutTitle('btn-mode-pan', '平移模式：拖拽移动画布', 'mode-pan');
    setShortcutTitle('btn-mode-interact', '交互模式：原型按钮可正常点击', 'mode-interact');
    if (typeof refreshBrowserButton === 'function') refreshBrowserButton();
    var collapsed = $('library') && $('library').classList.contains('collapsed');
    var libraryLabel = (collapsed ? '展开' : '收起') + '组件库';
    setShortcutTitle('btn-collapse-library', libraryLabel, 'toggle-library');
    setShortcutTitle('btn-toggle-library', libraryLabel, 'toggle-library');
    var inspectorCollapsed = $('inspector') && $('inspector').classList.contains('collapsed');
    var inspectorLabel = (inspectorCollapsed ? '展开' : '收起') + '属性面板';
    setShortcutTitle('btn-collapse-inspector', inspectorLabel, 'toggle-inspector');
    setShortcutTitle('btn-toggle-inspector', inspectorLabel, 'toggle-inspector');
  }

  async function loadShortcutsAtStartup() {
    if (typeof api.getShortcuts !== 'function') { refreshShortcutUi(); return; }
    try {
      var r = await api.getShortcuts();
      if (r && r.ok && r.shortcuts) {
        if (r.actions && r.actions.length) shortcutState.actions = r.actions;
        shortcutState.platform = r.platform || shortcutState.platform;
        var m = defaultShortcutMap();
        shortcutState.actions.forEach(function (d) {
          if (Object.prototype.hasOwnProperty.call(r.shortcuts, d.action)) {
            m[d.action] = r.shortcuts[d.action];
          }
        });
        shortcutState.map = m;
      }
    } catch (e) { /* 配置读不到就用默认值，不影响编辑器打开 */ }
    refreshShortcutUi();
  }

  // ---------- 打开 / 预览 ----------
  function previewName(filePath) {
    var base = (filePath || state.path).split(/[\\/]/).pop();
    return '.pe-preview-' + base;
  }
  function previewDir(filePath) {
    var p = (filePath || state.path).replace(/[\\/][^\\/]*$/, '');
    // 盘符根目录（F:\a.html → F:）必须补分隔符，否则 path.join 得到的是“盘符相对路径”，
    // 写入的目录随进程工作目录漂移，正是预览写入可能失败的来源之一。
    if (/^[a-zA-Z]:$/.test(p)) p += '\\';
    return p;
  }
  var previewSeq = 0;
  var expectedGuestSession = null, activeGuestSession = null, enforceGuestSession = false;
  var expectedPreviewUrl = '', navigationAway = false, pendingPreviewNavigation = false;
  // 逆操作只在当前 guest 会话有效，不进入补丁或保存文件。
  var undoHistoryIds = [], redoHistoryIds = [], historyRequests = Object.create(null), historySequence = 0;
  var historyBusy = false, pendingHistoryRestore = null, previewLoaded = false, lastGuestView = null;
  var previewStageSeq = 0;
  var previewStageSession = Date.now().toString(36) + Math.random().toString(36).slice(2);
  function previewStageName(filePath) {
    return '.pe-preview-' + previewStageSession + '-' + (++previewStageSeq) + '-' + (filePath || state.path).split(/[\\/]/).pop();
  }
  // 预览文件的实际落盘路径由主进程返回（原目录不可写时会回退到临时目录）。
  var previewPath = '';
  function isCurrentPreviewUrl(value) {
    if (!value || !expectedPreviewUrl || !expectedGuestSession) return false;
    try {
      var actual = new URL(value), expected = new URL(expectedPreviewUrl);
      return actual.protocol === expected.protocol && actual.host === expected.host &&
        actual.pathname === expected.pathname && actual.search === expected.search && actual.searchParams.get('peSession') === expectedGuestSession;
    } catch (e) { return false; }
  }
  function currentPreviewGuard() {
    if (!expectedPreviewUrl || !expectedGuestSession) return 'false';
    var expected = new URL(expectedPreviewUrl);
    return 'location.protocol===' + JSON.stringify(expected.protocol) + '&&location.host===' + JSON.stringify(expected.host) +
      '&&location.pathname===' + JSON.stringify(expected.pathname) +
      '&&location.search===' + JSON.stringify(expected.search) +
      '&&new URLSearchParams(location.search).get("peSession")===' + JSON.stringify(expectedGuestSession);
  }
  function markNavigationAway() {
    navigationAway = true;
    activeGuestSession = null;
    wv.style.pointerEvents = '';
    $('btn-return-preview').hidden = false;
    showSelection(null);
    setStatus('正在查看跳转页面，可点击“返回原预览”继续编辑');
  }
  var createdPreviewPath = '';
  function newOpenFailure(path, reason) {
    return '新建原型已保存到：' + path + '。打开失败：' + reason;
  }
  function loadPreview(restore, createdPath) {
    if (aiPanel) aiPanel.resetPreview(); // 重载会清掉画布上尚未应用的 AI 预览，面板的待确认状态同步失效
    createdPreviewPath = createdPath || '';
    prototypeThemeColor = null;
    if (contextMenu) contextMenu.hide();
    pendingHistoryRestore = restore || null;
    previewLoaded = false;
    // 在更换文档的同一调用栈立即废弃旧会话，避免其迟到消息污染新补丁栈。
    var sequence = ++previewSeq;
    var session = previewStageSession + '-' + sequence;
    expectedGuestSession = session;
    activeGuestSession = null;
    enforceGuestSession = true;
    navigationAway = false;
    pendingPreviewNavigation = true;
    $('btn-return-preview').hidden = true;
    wv.style.pointerEvents = 'none';
    var target = previewPath ||
      (previewDir().replace(/[\\/]+$/, '').replace(/\\/g, '/') + '/' + previewName());
    target = target.replace(/\\/g, '/');
    var nextUrl = 'file:///' + target + '?pe=' + sequence + '&peSession=' + encodeURIComponent(session);
    expectedPreviewUrl = nextUrl;
    // 必须等 preload 写好且 webview 已入 DOM 再导航，否则交互层注入不进去。
    runtimeReady.then(async function () {
      if (runtimeFailure) throw new Error(runtimeFailure);
      if (expectedGuestSession !== session) return;
      if (typeof api.registerPreviewSession === 'function') {
        var authorized = await api.registerPreviewSession({ path: target, sequence: sequence });
        if (expectedGuestSession !== session) return;
        if (!authorized || !authorized.ok || !authorized.session || !authorized.url) throw new Error((authorized && authorized.error) || '无法授权预览');
        session = authorized.session;
        nextUrl = authorized.url;
        expectedGuestSession = session;
        expectedPreviewUrl = nextUrl;
      }
      // 追加序号绕过缓存：撤销/重做时 URL 相同，必须强制 webview 重新加载并重放补丁。
      wv.src = nextUrl;
    }).catch(function (e) {
      if (sequence !== previewSeq) return;
      pendingPreviewNavigation = false;
      var reason = '预览启动失败：' + ((e && e.message) || e);
      if (createdPath) setResult(newOpenFailure(createdPath, reason), true);
      else setStatus(reason);
    });
  }
  function injectRuntime() {
    var json = JSON.stringify(state.patches).replace(/</g, '\\u003c');
    // 直接加载原文件（写盘全被拒绝时的兜底）会连文件里自带的注入块一起执行：
    // 那个运行时已经装了 MutationObserver，会用文件里的旧补丁反复重放，把编辑器里的
    // 新改动“弹回”原样。它捕获的正是 window.__PROTO_EDITOR_PATCHES__ 这个数组对象，
    // 原地清空长度即可让它的重放变成空操作（引用相同，清空对两边都生效）。
    var code = 'if(' + currentPreviewGuard() + '){' + 'if(!document.documentElement.hasAttribute("data-pe-edit-mode"))document.documentElement.setAttribute("data-pe-edit-mode","edit");' + 'try{if(window.__PROTO_EDITOR_PATCHES__){window.__PROTO_EDITOR_PATCHES__.length=0;}}catch(e){}' +
      'window.__PE_NO_OBSERVER__=true;window.__PE_PATCHES__=' + json + ';' +
      runtimeSource + '\n' +
      'if(window.__PE_SET_PATCHES__)window.__PE_SET_PATCHES__(window.__PE_PATCHES__);' +
      'if(window.__PE_REPLAY__)window.__PE_REPLAY__();}';
    return wv.executeJavaScript(code).catch(function () {});
  }
  function restorePreviewState() {
    if (!pendingHistoryRestore || !previewLoaded || !activeGuestSession) return;
    var saved = pendingHistoryRestore, session = activeGuestSession;
    pendingHistoryRestore = null;
    injectRuntime().then(function () {
      if (session !== activeGuestSession) return;
      send({ cmd: 'history-restore', state: saved.state });
      if (saved.message) setStatus(saved.message);
    });
  }
  // timeoutMs 可选，默认 1200 毫秒；AI 的上下文采集与预览较慢，调用方传入更长的超时。
  var AI_REQUEST_TIMEOUT = 10000;
  function historyRequest(command, channel, timeoutMs) {
    if (!activeGuestSession || navigationAway || !wv.send) return Promise.resolve(null);
    var request = 'history-' + (++historySequence), session = activeGuestSession;
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { delete historyRequests[request]; resolve(null); }, timeoutMs || 1200);
      historyRequests[request] = { channel: channel, session: session, resolve: function (data) {
        clearTimeout(timer); delete historyRequests[request]; resolve(data);
      } };
      command.request = request;
      try { if (send(command)) return; } catch (e) { /* 发送失败时立即结束请求。 */ }
      clearTimeout(timer);
      delete historyRequests[request];
      resolve(null);
    });
  }
  var patchSyncTimer = null;
  function syncRuntimePatches() {
    if (patchSyncTimer) clearTimeout(patchSyncTimer);
    var session = expectedGuestSession;
    patchSyncTimer = setTimeout(function () {
      patchSyncTimer = null;
      if (navigationAway || !wv.executeJavaScript || (enforceGuestSession && activeGuestSession !== session)) return;
      var json = JSON.stringify(state.patches).replace(/</g, '\\u003c');
      var guard = currentPreviewGuard();
      wv.executeJavaScript('if(' + guard + '&&window.__PE_SET_PATCHES__)window.__PE_SET_PATCHES__(' + json + ');').catch(function () {});
    }, 0);
  }

  wv.addEventListener('did-start-navigation', function (e) {
    if (!state.path || !expectedPreviewUrl) return;
    if (e.isMainFrame === false || e.isInPlace) return;
    if (e.url && !isCurrentPreviewUrl(e.url)) { pendingPreviewNavigation = false; markNavigationAway(); }
  });
  wv.addEventListener('did-fail-load', function (e) {
    if (!createdPreviewPath || !e.isMainFrame || e.errorCode === -3 || !isCurrentPreviewUrl(e.validatedURL)) return;
    pendingPreviewNavigation = false;
    setResult(newOpenFailure(createdPreviewPath, '预览加载失败：' + e.errorDescription), true);
    createdPreviewPath = '';
  });
  wv.addEventListener('did-finish-load', function () {
    if (!state.path || !expectedPreviewUrl) return;
    var url = '';
    try { url = typeof wv.getURL === 'function' ? wv.getURL() : wv.src; } catch (e) { url = ''; }
    if (!isCurrentPreviewUrl(url)) { if (!pendingPreviewNavigation) markNavigationAway(); return; }
    createdPreviewPath = '';
    pendingPreviewNavigation = false;
    navigationAway = false;
    previewLoaded = true;
    send({ cmd: 'get-prototype-theme' });
    injectRuntime().then(refreshChangeHistory);
    setStatus('已加载：' + (state.path ? state.path.split(/[\\/]/).pop() : '原型'));
    restorePreviewState();
  });
  $('btn-return-preview').addEventListener('click', function () {
    if (state.path) loadPreview(lastGuestView ? { state: lastGuestView } : null);
  });

  var documentOperation = 0;
  async function doOpen(recentPath, sibling, createNew) {
    if (!(await aiGuard(createNew ? '新建原型' : '打开原型'))) return;
    var operation = ++documentOperation, discardedCurrent = false, createdPath = '';
    var cancelMessage = createNew ? '已取消新建原型' : '已取消打开';
    // 任何一步失败都要在状态栏可见，避免再次出现“点了没反应”的观感。
    setStatus(createNew ? '正在新建原型…' : '正在打开原型…');
    try {
      if (typeof flushPendingProperties === 'function') await flushPendingProperties();
      if (operation !== documentOperation) return false;
      if (state.path && isDirty()) {
        var choice = await api.confirmRefresh('open');
        if (operation !== documentOperation) return false;
        if (choice === 'cancel' || !choice) { setStatus(cancelMessage); return false; }
        if (choice === 'save' && !await doSave()) return false;
        if (choice !== 'save' && choice !== 'discard') return false;
        discardedCurrent = choice === 'discard';
        if (typeof flushPendingProperties === 'function') await flushPendingProperties();
        if (operation !== documentOperation) return false;
        if (choice === 'save' && isDirty()) { setStatus('保存期间产生了新的修改，请重试打开'); return false; }
      }
      var agreedPath = state.path, agreedRevision = state.revision, agreedPatches = JSON.stringify(state.patches);
      function unchanged() {
        if (operation === documentOperation && state.path === agreedPath && state.revision === agreedRevision &&
            JSON.stringify(state.patches) === agreedPatches && !(createNew && aiPanel && aiPanel.hasPending())) return true;
        if (createdPath) throw new Error('操作期间文档或修改已变化，已保留当前内容');
        return false;
      }
      var r;
      if (createNew) {
        r = await api.createPrototype();
        if (r && r.ok) createdPath = r.path;
      } else if (typeof recentPath === 'string' && recentPath) {
        r = sibling ? await api.openSiblingPage(agreedPath, recentPath) : await api.openRecentFile(recentPath);
      } else r = await api.openFile();
      if (operation !== documentOperation && !createdPath) return;
      if (!r || (createNew && r.code === 'cancelled')) { setStatus(cancelMessage); return; }
      // 主进程读取或创建失败时，直接显示原因并保留当前文档。
      if (r.ok === false) throw new Error(r.error || (createNew ? '无法创建文件' : '读取文件失败'));
      if (typeof flushPendingProperties === 'function') await flushPendingProperties();
      if (!unchanged()) {
        if (operation === documentOperation) setStatus('打开期间产生了新的修改，已保留当前内容，请重试');
        return false;
      }
      // 在提交切换之前检查恢复快照，取消或迟到的确认不会改变当前文档。
      var recovery = null, recoveryChoice = '', recoveryPath = r.path, discardedSamePath = false;
      if (discardedCurrent && state.path) {
        // 与主进程使用相同的平台路径规则，避免 Windows 大小写差异重复提示。
        discardedSamePath = typeof api.sameRecoveryPath === 'function'
          ? await api.sameRecoveryPath(state.path, r.path) : state.path === r.path;
        if (!unchanged()) return false;
      }
      // 路径可能曾属于已删除的原型，首次打开空白文件时跳过这份旧快照。
      if (!createNew && !discardedSamePath && api.readRecovery && api.confirmRecovery) {
        await recoveryQueue;
        recovery = await api.readRecovery(recoveryPath);
        if (!unchanged()) return false;
        if (recovery && Array.isArray(recovery.patches)) {
          recoveryChoice = await api.confirmRecovery({ count: recovery.patches.length, conflict: recovery.revision !== r.revision });
          if (!unchanged()) return false;
          if (recoveryChoice !== 'restore' && recoveryChoice !== 'discard') { setStatus('已取消打开'); return false; }
        }
      }
      var base = r.path.split(/[\\/]/).pop();
      var previousPath = state.path;
      var wp = await api.writePreview({
        dir: previewDir(r.path), name: previewStageName(r.path), content: r.clean, source: r.path, staged: true
      });
      if (wp && wp.ok === false) throw new Error(wp.error || '预览文件写入失败');
      if (typeof flushPendingProperties === 'function') await flushPendingProperties();
      if (!unchanged()) return;
      if (createNew || state.path !== r.path) { state.clipboard = []; lastGuestView = null; }
      var sameDocumentView = !createNew && state.path === r.path ? await historyRequest({ cmd: 'history-capture' }, 'pe-history-state') : null;
      if (!unchanged()) return;
      if (discardedCurrent && previousPath && !(createNew && discardedSamePath)) clearRecovery(previousPath);
      if (recoveryChoice === 'discard') clearRecovery(recoveryPath, recovery.savedAt);
      state.path = r.path;
      activeRecovery(state.path);
      refreshPages();
      restoreGuides(r.path);
      restoreArtboard(r.path);
      if (layersPanel) layersPanel.restore(r.path);
      state.clean = typeof r.clean === 'string' ? r.clean : '';
      state.patches = Array.isArray(r.patches) ? r.patches : [];
      state.revision = r.revision || '';
      state.savedPatches = JSON.stringify(state.patches);
      if (recoveryChoice === 'restore') state.patches = recovery.patches;
      state.undo = []; state.redo = [];
      undoHistoryIds = []; redoHistoryIds = [];
      // 即使重建当前路径，首次计数也不应清除该路径残留的快照。
      if (createNew) recoveryObservedDirty = false;
      try {
        showSelection(null);
        // direct 表示预览文件写不进去（目录受保护/被安全软件拦截），改为直接显示原文件。
        previewPath = (wp && wp.file) || (wp && wp.target) || r.path;
        resetPan();   // 换原型时画布回到原位，避免沿用上一个文件的平移偏移
        loadPreview(sameDocumentView ? { state: sameDocumentView.state } : (state.path === previousPath && lastGuestView ? { state: lastGuestView } : null), createdPath);
        if (createNew) setMode('edit');
      } finally {
        if (createNew) refreshCounts();
      }
      if (!createNew) refreshCounts();
      var note = '';
      if (wp && wp.direct) note = '（预览文件无法写入，已直接加载原文件）';
      else if (wp && wp.fallback) note = '（原目录不可写，预览改用临时文件，相对资源可能缺失）';
      if (guideStorageWarned) note += '（辅助线存储不可用，仅本次运行有效）';
      if (createNew && r.warning) setResult(r.warning + note, false);
      else setStatus((createNew ? '已新建：' : recoveryChoice === 'restore' ? '已恢复未保存的修改：' : '已打开：') + base + note);
      return true;
    } catch (e) {
      var reason = (e && e.message) || e;
      setResult(createdPath ? newOpenFailure(createdPath, reason) : (createNew ? '新建失败：' : '打开失败：') + reason, true);
      return false;
    }
  }
  function doNew() { return doOpen(null, false, true); }
  function doOpenRecent(filePath) { return doOpen(filePath); }
  $('btn-open').addEventListener('click', function () { doOpen(); });
  $('btn-open-canvas').addEventListener('click', function () { doOpen(); });

  var refreshInProgress = false;
  async function doRefresh() {
    if (!(await aiGuard('刷新'))) return;
    if (refreshInProgress) return;
    if (!state.path) { setStatus('请先打开一个原型文件'); return; }
    refreshInProgress = true;
    var operation = ++documentOperation;
    $('btn-refresh').disabled = true;
    try {
      if (typeof flushPendingProperties === 'function') await flushPendingProperties();
      if (operation !== documentOperation) return;
      var sourcePath = state.path;
      if (JSON.stringify(state.patches) !== state.savedPatches) {
        var choice = await api.confirmRefresh();
        if (operation !== documentOperation) return;
        if (choice === 'cancel' || !choice) { setStatus('已取消刷新'); return; }
        if (choice === 'save') {
          if (!await doSave() || state.path !== sourcePath) return;
          if (typeof flushPendingProperties === 'function') await flushPendingProperties();
          if (JSON.stringify(state.patches) !== state.savedPatches) throw new Error('保存期间产生了新的修改，已保留当前内容，请重试刷新');
        } else if (choice !== 'discard') return;
      }
      var expectedPatches = JSON.stringify(state.patches), expectedRevision = state.revision;
      var r = await api.reloadFile(sourcePath);
      if (!r || r.ok === false) throw new Error((r && r.error) || '读取文件失败');
      if (typeof flushPendingProperties === 'function') await flushPendingProperties();
      if (operation !== documentOperation || state.path !== sourcePath || state.revision !== expectedRevision || JSON.stringify(state.patches) !== expectedPatches) throw new Error('刷新期间发生了新的编辑，已保留当前内容，请重试');
      var wp = await api.writePreview({ dir: previewDir(), name: previewStageName(), content: r.clean, source: sourcePath, staged: true });
      if (wp && wp.ok === false) throw new Error(wp.error || '预览文件写入失败');
      if (typeof flushPendingProperties === 'function') await flushPendingProperties();
      if (operation !== documentOperation || state.path !== sourcePath || state.revision !== expectedRevision || JSON.stringify(state.patches) !== expectedPatches) throw new Error('刷新期间发生了新的编辑，已保留当前内容，请重试');
      var viewState = await historyRequest({ cmd: 'history-capture' }, 'pe-history-state');
      if (operation !== documentOperation || state.path !== sourcePath || state.revision !== expectedRevision || JSON.stringify(state.patches) !== expectedPatches) throw new Error('刷新期间发生了新的编辑，已保留当前内容，请重试');
      clearRecovery(sourcePath);
      state.clean = r.clean;
      state.patches = Array.isArray(r.patches) ? r.patches : [];
      state.savedPatches = JSON.stringify(state.patches);
      state.revision = r.revision || '';
      state.undo = []; state.redo = [];
      undoHistoryIds = []; redoHistoryIds = [];
      previewPath = (wp && wp.file) || (wp && wp.target) || sourcePath;
      showSelection(null);
      resetPan();
      loadPreview(viewState ? { state: viewState.state } : (lastGuestView ? { state: lastGuestView } : null));
      refreshCounts();
      setStatus('已刷新：' + sourcePath.split(/[\\/]/).pop());
    } catch (e) { setStatus('刷新失败：' + ((e && e.message) || e)); }
    finally { refreshInProgress = false; $('btn-refresh').disabled = false; }
  }
  $('btn-refresh').addEventListener('click', doRefresh);

  // ---------- 接收 webview 事件 ----------
  var livePending = {}, liveSequence = 0, lastLiveGroup = null, liveFailure = false;
  var liveGroups = new WeakMap();
  function sendLive(cmd, source) {
    if (!state.selected || !state.selected.selector) return;
    var group = source && liveGroups.get(source);
    if (!group) {
      group = 'live-' + (++liveSequence);
      if (source) liveGroups.set(source, group);
    }
    var request = 'req-' + (++liveSequence);
    cmd.selector = state.selected.selector;
    if ((cmd.cmd === 'applyStyle' || cmd.cmd === 'applyPosition') && Array.isArray(state.selected.selectors) && state.selected.selectors.length > 1) cmd.selectors = state.selected.selectors.slice();
    cmd.liveGroup = group;
    cmd.liveRequest = request;
    livePending[request] = new Promise(function (resolve) {
      var timer = setTimeout(function () { delete livePending[request]; delete livePending[request + ':resolve']; liveFailure = true; resolve(); }, 5000);
      livePending[request + ':resolve'] = function (ok) {
        clearTimeout(timer); delete livePending[request]; delete livePending[request + ':resolve'];
        if (!ok) liveFailure = true;
        resolve();
      };
    });
    send(cmd);
  }
  async function flushPendingProperties() {
    while (Object.keys(livePending).some(function (key) { return !/:resolve$/.test(key); })) {
      await Promise.all(Object.keys(livePending).filter(function (key) { return !/:resolve$/.test(key); }).map(function (key) { return livePending[key]; }));
    }
    liveGroups = new WeakMap();
    lastLiveGroup = null;
    if (liveFailure) throw new Error('属性预览未能保存，请重新选择元件并重新修改');
  }
  wv.addEventListener('ipc-message', function (e) {
    var ch = e.channel, d = e.args[0];
    if (navigationAway) return;
    if (enforceGuestSession) {
      var guestSession = e.args[1];
      if (!guestSession || guestSession !== expectedGuestSession) return;
      if (ch === 'pe-log' && d === 'inject-ready') {
        activeGuestSession = guestSession;
        wv.style.pointerEvents = '';
      } else if (activeGuestSession !== guestSession) return;
    }
    if (ch === 'pe-history-result' || ch === 'pe-history-state' || ch === 'pe-component-captured' || ch === 'pe-ai-result') {
      var pending = d && historyRequests[d.request];
      if (pending && pending.channel === ch && pending.session === activeGuestSession) pending.resolve(d);
      return;
    }
    if (ch === 'pe-history-view') {
      if (d && d.state) lastGuestView = d.state;
      return;
    }
    if (ch === 'pe-patch') {
      // 超时或旧文档迟到的回执不再写入当前补丁栈。
      if (d.liveRequest && !livePending[d.liveRequest + ':resolve']) return;
      var previous = state.patches[state.patches.length - 1];
      var sameGroup = d.liveGroup && d.liveGroup === lastLiveGroup && previous && previous.selector === d.selector && previous.type === d.type;
      if (sameGroup && d.type === 'batch') {
        var oldItems = previous.patches || [], newItems = d.patches || [];
        var oldKeys = oldItems.map(function (item) { return item.type + '|' + item.selector; }).sort().join('\n');
        var newKeys = newItems.map(function (item) { return item.type + '|' + item.selector; }).sort().join('\n');
        if (oldKeys !== newKeys || !newItems.every(function (item) { return item.type === 'style'; })) sameGroup = false;
        else d.patches = newItems.map(function (item) {
          var old = oldItems.find(function (prior) { return prior.type === item.type && prior.selector === item.selector; });
          return Object.assign({}, item, { css: Object.assign({}, old && old.css, item.css) });
        });
      }
      var liveRequest = d.liveRequest, group = d.liveGroup;
      delete d.liveRequest; delete d.liveGroup;
      if (sameGroup) {
        if (undoHistoryIds.length) undoHistoryIds[undoHistoryIds.length - 1].push(d.id);
        if (d.type === 'style') d.css = Object.assign({}, previous.css, d.css);
        state.patches[state.patches.length - 1] = d;
      } else {
        state.undo.push(JSON.parse(JSON.stringify(state.patches)));
        undoHistoryIds.push([d.id]);
        state.patches.push(d);
      }
      lastLiveGroup = group || null;
      state.redo = [];
      redoHistoryIds = [];
      refreshCounts();
      syncRuntimePatches();
      if (liveRequest && livePending[liveRequest + ':resolve']) livePending[liveRequest + ':resolve'](true);
      // 画布或属性面板直接编辑时撤回 AI 预览（编辑已入栈，回退失败时重载也会保留它）。
      if (aiPanel) aiPanel.externalEdit();
    } else if (ch === 'pe-live-failed') {
      if (livePending[d + ':resolve']) livePending[d + ':resolve'](false);
    } else if (ch === 'pe-clipboard') {
      state.clipboard = Array.isArray(d) ? d : [];
    } else if (ch === 'pe-layers') {
      if (layersPanel) layersPanel.setItems(d);
    } else if (ch === 'pe-layer-groups') {
      if (layersPanel) layersPanel.setGroups(d);
    } else if (ch === 'pe-layer-group-members') {
      if (layersPanel) layersPanel.addGroup(d);
    } else if (ch === 'pe-layer-state') {
      if (layersPanel) layersPanel.setState(d);
    } else if (ch === 'pe-guides') {
      if (Array.isArray(d)) {
        guideState.lines = d.filter(function (g) { return g && (g.axis === 'x' || g.axis === 'y') && Number.isFinite(g.position); }).map(function (g) { return { axis: g.axis, position: g.position }; });
        persistGuides();
      }
    } else if (ch === 'pe-theme-color') {
      prototypeThemeColor = window.PEThemeControls ? window.PEThemeControls.normalize(d, document) : null;
      if (themeSwitch) themeSwitch.title = prototypeThemeColor ? '原型主色：' + prototypeThemeColor : '未识别主色，将使用内置颜色';
      refreshThemePlacement();
    } else if (ch === 'pe-contextmenu') {
      if (contextMenu) contextMenu.show(d, wv, state.zoom);
    } else if (ch === 'pe-context-dismiss') {
      if (contextMenu) contextMenu.hide();
    } else if (ch === 'pe-select') {
      showSelection(d);
    } else if (ch === 'pe-ancestors' && state.selected && d && d.selector === state.selected.selector) {
      state.selected.ancestors = d.ancestors;
      renderBreadcrumb(state.selected);
    } else if (ch === 'pe-position') {
      updatePosition(d);
    } else if (ch === 'pe-selection-rect') {
      zoomToSelection(d);
    } else if (ch === 'pe-edge-pan') {
      edgePanMessage(d);
    } else if (ch === 'pe-interaction-target') {
      if (interactionControls) interactionControls.picked(d);
    } else if (ch === 'pe-placing') {
      if (!d) {
        state.placing = null;
        componentLibrary.clearActive();
        $('btn-cancel-place').hidden = true;
      }
    } else if (ch === 'pe-log') {
      if (d === 'inject-ready') { injectRuntime().then(refreshChangeHistory); applyModeToWebview(); send({ cmd: 'get-prototype-theme' }); if (state.clipboard.length) send({ cmd: 'clipboard-set', items: state.clipboard }); restorePreviewState(); }
    } else if (ch === 'pe-zoom') {
      // Ctrl + 滚轮由注入层转发；方向只认 in/out，避免误触发其他缩放。
      if (d === 'in') zoomIn();
      else if (d === 'out') zoomOut();
    } else if (ch === 'pe-temporary-pan') {
      temporaryPanMessage(d);
    } else if (ch === 'pe-status') {
      if (/修改目标失效或不唯一/.test(String(d || ''))) setResult(String(d), true);
      else setStatus(String(d || ''));
    }
  });

  var fontBaseline = null;
  var fontDecoration = '';
  var componentProperties = window.PEComponentProperties ? window.PEComponentProperties.create({ document: document, sendLive: sendLive, endLiveGroup: function (el) { liveGroups.delete(el); } }) : null;
  var interactionControls = window.PEInteractionControls ? window.PEInteractionControls.create({ document: document, send: send, sendLive: sendLive, endLiveGroup: function (el) { liveGroups.delete(el); }, status: setStatus }) : null;
  var appearanceControls = window.PEAppearance ? window.PEAppearance.create({ document: document, mount: $('appearance-mount'), sendLive: sendLive, endLiveGroup: function (el) { liveGroups.delete(el); }, status: setStatus }) : null;
  var colorControls = window.PEColors ? window.PEColors.create({ document: document, send: send, sendLive: sendLive, endLiveGroup: function (el) { liveGroups.delete(el); }, status: setStatus }) : null;
  if (window.PENumericControls) window.PENumericControls.install({ document: document, root: document.querySelector('.inspector') });
  function syncFontPreset() {
    // 不在预设中的现有字体栈保持原值，可继续手工编辑。
    var value = $('prop-font-family').value.trim();
    var preset = $('prop-font-preset');
    preset.value = Array.prototype.some.call(preset.options, function (option) {
      return option.value && option.value === value;
    }) ? value : '';
  }
  $('prop-font-preset').addEventListener('change', function () {
    if (this.value) $('prop-font-family').value = this.value;
    applyFont(this, true);
    liveGroups.delete(this);
  });
  $('prop-font-family').addEventListener('input', syncFontPreset);
  function readFontForm() {
    return {
      family: $('prop-font-family').value.trim(), size: $('prop-font-size').value,
      weight: $('prop-font-weight').value, style: $('prop-font-style').value,
      align: $('prop-text-align').value, color: $('prop-font-color').value.trim(),
      underline: $('prop-font-underline').checked
    };
  }
  function showSelection(info) {
    if (layersPanel) layersPanel.setSelection(info);
    // 失败后明确重新选择，恢复操作；请用户重新修改失败的属性。
    if (info && liveFailure && !Object.keys(livePending).length) {
      liveFailure = false;
      setStatus('请重新修改未保存的属性');
    }
    state.selected = info;
    if (aiPanel) aiPanel.setSelection(state.selected);
    ['prop-left', 'prop-top', 'prop-width', 'prop-height', 'prop-font-size', 'prop-font-family', 'prop-font-color'].forEach(function (id) { fieldError($(id), ''); });
    $('batch-style-hint').hidden = !info || !(info.selectionCount > 1);
    $('no-selection').hidden = !!info;
    $('selection-props').hidden = !info;
    if (componentProperties) componentProperties.show(info);
    if (interactionControls) interactionControls.show(info);
    if (appearanceControls) appearanceControls.show(info);
    if (!info) { if (colorControls) colorControls.show(null); return; }
    renderBreadcrumb(info);
    $('prop-text').value = info.text || '';
    textBaseline = $('prop-text').value;
    // X/Y 是渲染位置，宽高仍使用原有样式值。
    ['left', 'top'].forEach(function (key) {
      var axis = key === 'left' ? 'x' : 'y';
      var value = info.position && info.position[axis];
      $('prop-' + key).value = Number.isFinite(value) ? String(value) : '';
      positionBaseline[key] = $('prop-' + key).value;
    });
    ['width', 'height'].forEach(function (key) {
      var value = info.css && info.css[key] || '';
      var n = parseFloat(value);
      $('prop-' + key).value = Number.isFinite(n) ? String(n) : '';
      positionBaseline[key] = $('prop-' + key).value;
    });
    $('position-size-hint').hidden = info.sizeEditable !== false;
    var font = info.font || {};
    $('prop-font-family').value = font.family || '';
    syncFontPreset();
    $('prop-font-size').value = parseFloat(font.size) || '';
    $('prop-font-weight').value = font.weight === 'normal' ? '400' : font.weight === 'bold' ? '700' : (font.weight || '');
    $('prop-font-style').value = /^(italic|oblique)/.test(font.style || '') ? font.style.split(' ')[0] : 'normal';
    $('prop-text-align').value = font.align || '';
    $('prop-font-color').value = font.color || '';
    fontDecoration = font.decoration || '';
    $('prop-font-underline').checked = /\bunderline\b/.test(fontDecoration);
    fontBaseline = readFontForm();
    if (colorControls) colorControls.show(info);
  }

  // 祖先节点来自 guest；使用文本节点显示别名，选择器只用于定位和悬浮提示。
  function renderBreadcrumb(info) {
    var root = $('sel-tag');
    root.replaceChildren();
    if (info.selectionCount > 1) root.appendChild(document.createTextNode('已选 ' + info.selectionCount + ' 个元件 · '));
    var ancestors = Array.isArray(info.ancestors) ? info.ancestors : [];
    if (!ancestors.length) { root.appendChild(document.createTextNode(info.selector || '')); return; }
    function appendItem(container, item) {
      var button = document.createElement('button');
      button.type = 'button'; button.textContent = item.label || '元件';
      button.title = item.selector; button.setAttribute('data-selector', item.selector);
      button.addEventListener('click', async function () {
        try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
        if (mode !== 'edit') setMode('edit');
        send({ cmd: 'select-ancestor', selector: item.selector });
      });
      container.appendChild(button);
    }
    var earlier = ancestors.slice(0, -5);
    if (earlier.length) {
      var details = document.createElement('details'), summary = document.createElement('summary');
      summary.textContent = '…'; summary.title = '显示更早的祖先层级'; details.appendChild(summary);
      earlier.forEach(function (item) { appendItem(details, item); });
      root.appendChild(details);
    }
    ancestors.slice(-5).forEach(function (item) { appendItem(root, item); });
  }

  // ---------- 属性面板操作 ----------
  var textBaseline = '', positionBaseline = {};
  function updatePosition(position) {
    if (!state.selected || !position || position.selector !== state.selected.selector) return;
    state.selected.position = { x: position.x, y: position.y };
    ['left', 'top'].forEach(function (key) {
      var input = $('prop-' + key), value = position[key === 'left' ? 'x' : 'y'];
      // 用户正在输入时保留输入内容，下一次位置通知会继续同步。
      if (!Number.isFinite(value) || document.activeElement === input) return;
      input.value = String(value);
      positionBaseline[key] = input.value;
    });
  }
  function applyText(source) {
    var value = $('prop-text').value;
    if (!state.selected || value === textBaseline) return;
    sendLive({ cmd: 'applyText', value: value }, source);
    textBaseline = value;
  }
  $('prop-text').addEventListener('input', function () { applyText(this); });
  $('prop-text').addEventListener('blur', function () { liveGroups.delete(this); });
  // 错误提示紧邻输入框，修正后立即清除。
  function fieldError(input, message) {
    var id = input.id + '-error', element = $(id);
    if (!element && message) {
      element = document.createElement('small'); element.id = id; element.className = 'field-error';
      element.setAttribute('role', 'status'); input.parentNode.appendChild(element);
      input.setAttribute('aria-describedby', id);
    }
    if (element) { element.textContent = message || ''; element.hidden = !message; }
    if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  function applyPosition(key, source, allowEmpty) {
    if (!state.selected) return;
    var value = $('prop-' + key).value;
    var input = $('prop-' + key);
    if (input.validity && input.validity.badInput) { fieldError(input, '请输入有效数值'); return; }
    var n = Number(value);
    var invalid = !!(input.validity && input.validity.badInput) || (value !== '' && (!Number.isFinite(n) || ((key === 'width' || key === 'height') && n < 0)));
    fieldError(input, invalid ? '请输入有效数值，宽度和高度不能为负数' : '');
    if (invalid) return;
    if (value === positionBaseline[key] || (value === '' && !allowEmpty)) return;
    if ((key === 'left' || key === 'top') && value === '') return;
    if (key === 'left' || key === 'top') {
      sendLive({ cmd: 'applyPosition', axis: key === 'left' ? 'x' : 'y', value: n }, source);
    } else {
      var css = {}; css[key] = value === '' ? '' : n + 'px';
      sendLive({ cmd: 'applyStyle', css: css }, source);
    }
    positionBaseline[key] = value;
  }
  ['left', 'top', 'width', 'height'].forEach(function (key) {
    var input = $('prop-' + key);
    input.addEventListener('input', function () { applyPosition(key, input, false); });
    input.addEventListener('change', function () { applyPosition(key, input, true); liveGroups.delete(input); });
    input.addEventListener('blur', function () {
      liveGroups.delete(input);
      if ((key === 'left' || key === 'top') && state.selected && state.selected.position) {
        updatePosition({ selector: state.selected.selector, x: state.selected.position.x, y: state.selected.position.y });
      }
    });
  });
  function applyFont(source, automatic) {
    if (!state.selected || !fontBaseline) return;
    var form = readFontForm(), css = {};
    var fontSizeInput = $('prop-font-size');
    var invalidSize = !!(fontSizeInput.validity && fontSizeInput.validity.badInput) || (form.size !== '' && (!Number.isFinite(Number(form.size)) || Number(form.size) < 1 || Number(form.size) > 500));
    fieldError($('prop-font-size'), invalidSize ? '字号请输入 1 到 500 之间的数值' : '');
    if (invalidSize) return;
    var colorProbe = document.createElement('span').style;
    if (form.family !== fontBaseline.family && form.family) {
      colorProbe.fontFamily = form.family;
      if (!colorProbe.fontFamily) { fieldError($('prop-font-family'), '请输入有效的字体名称'); return; }
    }
    fieldError($('prop-font-family'), '');
    if (form.color !== fontBaseline.color && form.color) {
      colorProbe.color = form.color;
      if (!colorProbe.color) { fieldError($('prop-font-color'), '请输入有效的文字颜色'); return; }
    }
    fieldError($('prop-font-color'), '');
    if (form.family !== fontBaseline.family) css['font-family'] = form.family;
    if (form.size !== fontBaseline.size) css['font-size'] = form.size ? form.size + 'px' : '';
    if (form.weight !== fontBaseline.weight) css['font-weight'] = form.weight;
    if (form.style !== fontBaseline.style) css['font-style'] = form.style;
    if (form.align !== fontBaseline.align) css['text-align'] = form.align;
    if (form.color !== fontBaseline.color) css.color = form.color;
    if (form.underline !== fontBaseline.underline) {
      var lines = (fontDecoration.match(/\b(?:overline|line-through)\b/g) || []);
      if (form.underline) lines.push('underline');
      fontDecoration = lines.join(' ') || 'none';
      css['text-decoration-line'] = fontDecoration;
    }
    if (!Object.keys(css).length) return;
    sendLive({ cmd: 'applyStyle', css: css }, source);
    fontBaseline = form;
    if (!automatic) setStatus('已应用字体样式');
  }
  ['prop-font-family', 'prop-font-size', 'prop-font-color'].forEach(function (id) {
    var input = $(id);
    input.addEventListener('input', function () {
      if (id === 'prop-font-size' && input.value === '' && !(input.validity && input.validity.badInput)) { fieldError(input, ''); return; }
      applyFont(input, true);
    });
    input.addEventListener('change', function () { applyFont(input, true); liveGroups.delete(input); });
    input.addEventListener('blur', function () { liveGroups.delete(input); });
  });
  ['prop-font-weight', 'prop-font-style', 'prop-text-align', 'prop-font-underline'].forEach(function (id) {
    var input = $(id);
    input.addEventListener('change', function () { applyFont(input, true); liveGroups.delete(input); });
  });
  $('btn-move-up').addEventListener('click', function () { send({ cmd: 'up' }); });
  $('btn-move-down').addEventListener('click', function () { send({ cmd: 'down' }); });
  $('btn-move-front').addEventListener('click', function () { performContextAction('front'); });
  $('btn-move-back').addEventListener('click', function () { performContextAction('back'); });
  $('btn-delete').addEventListener('click', function () { send({ cmd: 'delete' }); });
  $('btn-cancel-place').addEventListener('click', function () { send({ cmd: 'cancel-place' }); });
  document.querySelectorAll('[data-pe-align]').forEach(function (button) {
    button.addEventListener('click', async function () {
      var current = state.selected;
      if (!current) return;
      try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
      if (current !== state.selected) return;
      send({ cmd: 'align', direction: button.getAttribute('data-pe-align') });
    });
  });
  document.querySelectorAll('[data-pe-layout]').forEach(function (button) {
    button.addEventListener('click', async function () {
      var current = state.selected;
      if (!current) return;
      try { await flushPendingProperties(); } catch (e) { setStatus(e.message); return; }
      if (current !== state.selected) return;
      send({ cmd: 'layout', operation: button.getAttribute('data-pe-layout') });
    });
  });

  // ---------- 撤销 / 重做 ----------
  async function replayFrom(snapshot) {
    var path = state.path, current = JSON.stringify(state.patches), session = activeGuestSession;
    var view = await historyRequest({ cmd: 'history-capture' }, 'pe-history-state');
    if (state.path !== path || activeGuestSession !== session || JSON.stringify(state.patches) !== current) return false;
    state.undo.push(JSON.parse(JSON.stringify(state.patches)));
    undoHistoryIds.push([]);
    state.redo = [];
    redoHistoryIds = [];
    state.patches = snapshot;
    loadPreview(view ? { state: view.state } : (lastGuestView ? { state: lastGuestView } : null));
    refreshCounts();
    return true;
  }
  // ---------- AI 助手：提交与放弃预览 ----------
  // 预览已在 guest 中记入 historyRecords[batch.id]，提交后 Ctrl+Z 可就地撤销。
  function commitAiBatch(batch) {
    state.undo.push(JSON.parse(JSON.stringify(state.patches)));
    undoHistoryIds.push([batch.id]);
    state.patches.push(batch);
    lastLiveGroup = null;
    state.redo = []; redoHistoryIds = [];
    refreshCounts();
    syncRuntimePatches();
  }
  async function discardAiPreview(previewId) {
    var result = await historyRequest({ cmd: 'history-apply', direction: 'undo', ids: [previewId] }, 'pe-history-result');
    if (result && result.ok) return true;
    var view = await historyRequest({ cmd: 'history-capture' }, 'pe-history-state');
    loadPreview({ state: view ? view.state : lastGuestView, message: '已重载预览以撤回 AI 修改' });
    return true;
  }
  function aiGuard(label) { return aiPanel ? aiPanel.guard(label) : Promise.resolve(true); }
  async function applyHistory(direction) {
    if (historyBusy) return;
    historyBusy = true;
    // 待画布回执期间允许用户排队执行相反方向的历史操作。
    if (direction === 'undo' && state.undo.length) $('btn-redo').disabled = false;
    if (direction === 'redo' && state.redo.length) $('btn-undo').disabled = false;
    try {
      await flushPendingProperties();
      var from = direction === 'undo' ? state.undo : state.redo;
      var to = direction === 'undo' ? state.redo : state.undo;
      var fromIds = direction === 'undo' ? undoHistoryIds : redoHistoryIds;
      var toIds = direction === 'undo' ? redoHistoryIds : undoHistoryIds;
      if (!from.length) return;
      var current = JSON.stringify(state.patches), path = state.path, session = activeGuestSession;
      var ids = fromIds[fromIds.length - 1] || [];
      var result = ids.length && ids.every(Boolean) ? await historyRequest({ cmd: 'history-apply', direction: direction, ids: ids }, 'pe-history-result') : null;
      if (state.path !== path || activeGuestSession !== session || JSON.stringify(state.patches) !== current) {
        // 若 guest 已回滚但宿主收到了新补丁，重载当前栈以消除两边的分歧。
        if (result && result.ok && state.path === path && activeGuestSession === session) {
          var changedView = await historyRequest({ cmd: 'history-capture' }, 'pe-history-state');
          if (state.path === path && activeGuestSession === session) loadPreview({ state: changedView ? changedView.state : lastGuestView, message: '编辑期间历史发生变化，已重载以恢复当前修改' });
        }
        setStatus('撤销或重做期间原型发生变化，请重试'); return;
      }
      var view = result && result.ok ? null : await historyRequest({ cmd: 'history-capture' }, 'pe-history-state');
      if (state.path !== path || activeGuestSession !== session || JSON.stringify(state.patches) !== current) {
        setStatus('撤销或重做期间原型发生变化，请重试'); return;
      }
      var next = from.pop();
      to.push(JSON.parse(current));
      fromIds.pop(); toIds.push(ids);
      state.patches = next;
      lastLiveGroup = null;
      if (result && result.ok) {
        syncRuntimePatches();
        setStatus(direction === 'undo' ? '已撤销' : '已重做');
      } else {
        var message = '目标已变化或缺少会话记录，已重载预览以' + (direction === 'undo' ? '撤销' : '重做');
        loadPreview({ state: view ? view.state : lastGuestView, message: message });
        setStatus(message);
      }
      refreshCounts();
    } catch (e) { setStatus(e.message); }
    finally {
      historyBusy = false;
      $('btn-undo').disabled = state.undo.length === 0;
      $('btn-redo').disabled = state.redo.length === 0;
    }
  }
  // 按触发顺序处理历史操作，并阻止旧文档的请求落到新会话。
  var historyQueue = Promise.resolve();
  function queueHistory(direction) {
    var path = state.path, session = activeGuestSession;
    historyQueue = historyQueue.then(function () {
      if (state.path !== path || activeGuestSession !== session) return;
      return applyHistory(direction);
    }).catch(function (e) { setStatus((e && e.message) || String(e)); });
    return historyQueue;
  }
  // 有待确认的 AI 预览时，守卫弹窗处理完预览（应用/放弃）即止，不再顺带撤销/重做一步历史。
  function guardedHistory(label, direction) {
    var hadPending = !!(aiPanel && aiPanel.hasPending());
    return aiGuard(label).then(function (ok) { return ok && !hadPending ? queueHistory(direction) : undefined; });
  }
  function doUndo() { return guardedHistory('撤销', 'undo'); }
  function doRedo() { return guardedHistory('重做', 'redo'); }
  $('btn-undo').addEventListener('click', doUndo);
  $('btn-redo').addEventListener('click', doRedo);

  // ---------- 缩放 / 平移 ----------
  // 画板设置属于编辑器状态，按原型路径保存，不注入原型文件。
  var artboard = { size: 'free', width: 1920, height: 1080 };
  var artboardCache = {}, artboardStorageWarned = false;
  var artboardPresets = {
    '1920x1080': [1920, 1080], '1440x900': [1440, 900], '1366x768': [1366, 768],
    '768x1024': [768, 1024], '375x812': [375, 812]
  };
  function artboardKey(path) { return 'proto-editor-artboard-v1:' + String(path || '').replace(/\\/g, '/').toLowerCase(); }
  function validArtboardDimension(value) { return Number.isInteger(value) && value >= 1 && value <= 16384; }
  function persistArtboard() {
    if (!state.path) return;
    var key = artboardKey(state.path), value = JSON.stringify(artboard);
    artboardCache[key] = value;
    try { window.localStorage.setItem(key, value); }
    catch (e) {
      if (!artboardStorageWarned) { artboardStorageWarned = true; setStatus('画板设置无法保存，仅本次运行有效'); }
    }
  }
  function updateArtboardControls() {
    $('artboard-size').value = artboard.size;
    $('artboard-width').value = artboard.width;
    $('artboard-height').value = artboard.height;
    $('artboard-custom').hidden = artboard.size !== 'custom';
  }
  function restoreArtboard(path) {
    var key = artboardKey(path), raw = artboardCache[key], saved = null;
    try { raw = raw || window.localStorage.getItem(key); }
    catch (e) {
      if (!artboardStorageWarned) { artboardStorageWarned = true; setStatus('画板设置无法读取，仅本次运行有效'); }
    }
    try { saved = raw ? JSON.parse(raw) : null; } catch (e) { saved = null; }
    artboard = { size: 'free', width: 1920, height: 1080 };
    if (saved && (saved.size === 'free' || saved.size === 'custom' || artboardPresets[saved.size]) &&
        validArtboardDimension(saved.width) && validArtboardDimension(saved.height)) {
      artboard = { size: saved.size, width: saved.width, height: saved.height };
    }
    updateArtboardControls();
    applyZoom();
  }
  function renderArtboard() {
    var dimensions = artboardPresets[artboard.size] || [artboard.width, artboard.height];
    var fixed = artboard.size !== 'free';
    var layoutZoom = 1, pixelRatio = window.devicePixelRatio;
    // 最多尝试到 100 倍以覆盖整百分比 DPI，用 Chromium 的单精度比较判断整像素。
    if (fixed && !Number.isInteger(pixelRatio)) {
      for (var factor = 1; factor <= 100; factor++) {
        if (dimensions.every(function (size) {
          var scaledSize = size * factor;
          return Math.fround(Math.round(scaledSize * pixelRatio) / scaledSize) === Math.fround(pixelRatio);
        })) {
          layoutZoom = factor;
          break;
        }
      }
    }
    stage.style.width = fixed ? (dimensions[0] * state.zoom) + 'px' : '100%';
    stage.style.height = fixed ? (dimensions[1] * state.zoom) + 'px' : '100%';
    // CSS zoom 同时调整 webview 布局与访客的像素比例，合成缩放只影响显示尺寸。
    wv.style.width = fixed ? dimensions[0] + 'px' : '';
    wv.style.height = fixed ? dimensions[1] + 'px' : '';
    wv.style.zoom = layoutZoom === 1 ? '' : String(layoutZoom);
    wv.style.transform = fixed ? 'scale(' + (state.zoom / layoutZoom) + ')' : '';
    wv.style.transformOrigin = fixed ? 'top left' : '';
    return fixed ? 1 : state.zoom;
  }
  function applyZoom() {
    var guestZoom = renderArtboard();
    // 切换文件时 webview 可能尚未就绪，dom-ready 后会重新设置。
    try { if (wv.setZoomFactor) wv.setZoomFactor(guestZoom); }
    catch (e) { if (state.path && !/attached|ready|initialized/i.test(String(e.message))) setStatus('画布缩放失败：' + e.message); }
    $('btn-zoom-reset').textContent = Math.round(state.zoom * 100) + '%';
  }
  function zoomIn() { state.zoom = Math.min(4, Math.round((state.zoom + 0.1) * 100) / 100); applyZoom(); }
  function zoomOut() { state.zoom = Math.max(0.25, Math.round((state.zoom - 0.1) * 100) / 100); applyZoom(); }
  function zoomReset() { state.zoom = 1; applyZoom(); resetPan(); }
  function zoomFit() {
    if (artboard.size === 'free') { setStatus('请先选择固定画板尺寸'); return; }
    var dimensions = artboardPresets[artboard.size] || [artboard.width, artboard.height];
    var canvas = $('canvas');
    var fit = Math.min(canvas.clientWidth / dimensions[0], canvas.clientHeight / dimensions[1]);
    if (!Number.isFinite(fit) || fit <= 0) { setStatus('画布尚未准备好'); return; }
    state.zoom = Math.min(4, Math.max(0.25, fit));
    applyZoom(); resetPan();
    if (fit < 0.25) setStatus('已缩小至 25%，画板仍大于可视区，可通过平移查看');
  }
  // 把访客返回的选区包围盒（访客视口 CSS 像素）缩放并居中到画布可视区。
  function zoomToSelection(rect) {
    if (!rect || !rect.ok || !(rect.width > 0) || !(rect.height > 0)) { setStatus('请先选中要放大的元件'); return; }
    var canvas = $('canvas'), pad = 48;
    var availW = canvas.clientWidth - pad * 2, availH = canvas.clientHeight - pad * 2;
    if (availW <= 0 || availH <= 0) { setStatus('画布尚未准备好'); return; }
    var fit = Math.min(availW / rect.width, availH / rect.height);
    state.zoom = Math.min(4, Math.max(0.25, fit));
    applyZoom();
    panOffset.x = canvas.clientWidth / 2 - (rect.x + rect.width / 2) * state.zoom;
    panOffset.y = canvas.clientHeight / 2 - (rect.y + rect.height / 2) * state.zoom;
    applyPan();
  }
  // 拖拽到视口边缘时按方向平移画布，并回报访客坐标增量，使元件持续跟随指针。
  function edgePanMessage(dir) {
    if (!dir || mode !== 'edit' || !state.path) return;
    var step = 16;
    var shiftX = dir.x ? dir.x * step : 0, shiftY = dir.y ? dir.y * step : 0;
    panOffset.x -= shiftX; panOffset.y -= shiftY;
    applyPan();
    send({ cmd: 'edge-panned', dx: shiftX, dy: shiftY });
  }
  $('artboard-size').addEventListener('change', function () {
    artboard = { size: this.value, width: artboard.width, height: artboard.height };
    updateArtboardControls(); persistArtboard(); applyZoom();
  });
  ['artboard-width', 'artboard-height'].forEach(function (id) {
    $(id).addEventListener('change', function () {
      var width = Number($('artboard-width').value), height = Number($('artboard-height').value);
      if (!validArtboardDimension(width) || !validArtboardDimension(height)) {
        setStatus('画板宽高请输入 1 至 16384 的整数'); updateArtboardControls(); return;
      }
      artboard = { size: 'custom', width: width, height: height };
      updateArtboardControls(); persistArtboard(); applyZoom();
    });
  });
  wv.addEventListener('dom-ready', applyZoom);
  window.addEventListener('resize', function () { if (artboard.size !== 'free') applyZoom(); });
  $('btn-zoom-in').addEventListener('click', zoomIn);
  $('btn-zoom-out').addEventListener('click', zoomOut);
  $('btn-zoom-reset').addEventListener('click', zoomReset);
  $('btn-zoom-fit').addEventListener('click', zoomFit);
  $('btn-zoom-selection').addEventListener('click', function () { send({ cmd: 'selection-rect' }); });
  // 平移覆盖层和画板外的滚轮由宿主接收，原型内的滚轮仍由注入层转发。
  $('canvas').addEventListener('wheel', function (e) {
    if (!e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    if (e.deltaY < 0) zoomIn(); else zoomOut();
  }, { passive: false });

  // ---------- 鼠标模式：编辑 / 平移 / 交互（按钮切换） ----------
  // 交互模式是"真机预览"：inject.js 完全不拦截事件，原型自己的按钮、表单、脚本照常运行。
  // 之前只有"编辑 / 平移"，编辑模式必然吞掉所有点击，用户点原型按钮自然没反应；
  // 想测试交互只能另开浏览器。加入本模式后，编辑器内即可直接验证原型交互。
  var mode = 'edit';
  function setMode(next) {
    var returnFromNavigation = navigationAway && next !== 'interact';
    mode = (next === 'pan' || next === 'interact') ? next : 'edit';
    var panOn = mode === 'pan';
    var interactOn = mode === 'interact';
    $('btn-mode-edit').classList.toggle('active', mode === 'edit');
    $('btn-mode-pan').classList.toggle('active', panOn);
    $('btn-mode-edit').setAttribute('aria-pressed', String(mode === 'edit'));
    $('btn-mode-pan').setAttribute('aria-pressed', String(panOn));
    var btnInteract = $('btn-mode-interact');
    if (btnInteract) {
      btnInteract.classList.toggle('active', interactOn);
      btnInteract.setAttribute('aria-pressed', String(interactOn));
    }
    $('canvas').classList.toggle('panning', panOn);
    if (mode !== 'edit') stopTemporaryPan();
    updatePanLayer();
    // 平移由宿主移动 stage 完成；两个模式都通知 webview：
    // 平移期间屏蔽点击选中；交互期间彻底放行事件给原型。
    send({ cmd: 'pan', on: panOn });
    send({ cmd: 'interact', on: interactOn });
    if (interactOn) {
      // 进入交互模式先清掉选中态与放置态，避免残留高亮和误放置。
      send({ cmd: 'deselect' });
      send({ cmd: 'cancel-place' });
      setStatus('交互模式：原型按钮可正常点击（Ctrl+I 或 Ctrl+E 切回编辑）');
    } else if (panOn) {
      setStatus('平移模式：拖拽画布移动（Ctrl+E 切回编辑）');
    } else {
      setStatus('编辑模式：点击选中元素（Ctrl+E 切换平移，Ctrl+I 交互）');
    }
    // 非平移模式结束拖拽但保留当前位移。
    if (!panOn) { panDrag = null; panLayer.classList.remove('dragging'); }
    if (returnFromNavigation && state.path) loadPreview(lastGuestView ? { state: lastGuestView } : null);
  }
  $('btn-mode-edit').addEventListener('click', function () { setMode('edit'); });
  $('btn-mode-pan').addEventListener('click', function () { setMode('pan'); });
  if ($('btn-mode-interact')) $('btn-mode-interact').addEventListener('click', function () { setMode('interact'); });

  // ---------- 左右面板折叠与调宽 ----------
  // side 即面板元素 id；buttons[0] 为面板标题栏按钮，buttons[1] 为画布工具栏按钮。
  var PANEL_UI = {
    library: { name: '组件库', action: 'toggle-library', buttons: ['btn-collapse-library', 'btn-toggle-library'], expandedIcon: '‹', collapsedIcon: '›' },
    inspector: { name: '属性面板', action: 'toggle-inspector', buttons: ['btn-collapse-inspector', 'btn-toggle-inspector'], expandedIcon: '›', collapsedIcon: '‹' }
  };
  var panelResize = null;
  function isPanelCollapsed(side) { return !!$(side) && $(side).classList.contains('collapsed'); }
  // 标题栏按钮与画布工具栏按钮共用同一个折叠状态。
  function setPanelCollapsed(side, collapsed) {
    var ui = PANEL_UI[side], panel = $(side);
    if (!panel) return;
    panel.classList.toggle('collapsed', collapsed);
    var label = (collapsed ? '展开' : '收起') + ui.name;
    ui.buttons.forEach(function (id, index) {
      var b = $(id);
      if (!b) return;
      b.textContent = collapsed ? ui.collapsedIcon : ui.expandedIcon;
      b.title = label + shortcutHint(ui.action);
      b.setAttribute('aria-label', label);
      b.setAttribute('aria-expanded', String(!collapsed));
      if (index === 1) b.classList.toggle('active', collapsed);
    });
    // 收起后另一侧可用空间变化，拖动条显隐与宽度夹取需要重新计算。
    if (panelResize) panelResize.refresh();
    setStatus(collapsed ? '已收起' + ui.name + shortcutHint(ui.action) : '已展开' + ui.name);
  }
  function toggleLibrary() { setPanelCollapsed('library', !isPanelCollapsed('library')); }
  function toggleInspector() { setPanelCollapsed('inspector', !isPanelCollapsed('inspector')); }
  PANEL_UI.library.buttons.forEach(function (id) { if ($(id)) $(id).addEventListener('click', toggleLibrary); });
  PANEL_UI.inspector.buttons.forEach(function (id) { if ($(id)) $(id).addEventListener('click', toggleInspector); });
  // 左右面板拖动调宽；宽度记在 localStorage，存储不可用时仅本次运行生效。
  if (window.PEPanelResize && $('library') && $('inspector')) {
    var panelStorage = null;
    try { panelStorage = window.localStorage; } catch (e) { /* 存储不可用时宽度仅本次运行生效。 */ }
    panelResize = window.PEPanelResize.init({ document: document, workspace: document.querySelector('.workspace'), library: $('library'), inspector: $('inspector'), storage: panelStorage });
  }

  // ---------- 保存 ----------
  // 检查补丁时仅允许访问当前授权的预览主页面。
  function isCurrentGuestForSave(session) {
    if (navigationAway || !previewLoaded || !session || activeGuestSession !== session || expectedGuestSession !== session) return false;
    try { return isCurrentPreviewUrl(typeof wv.getURL === 'function' ? wv.getURL() : wv.src); }
    catch (e) { return false; }
  }
  async function confirmPatchTargets(snapshot, sourcePath, sourceRevision) {
    if (typeof api.confirmPatchIssues !== 'function') return true;
    if (!wv.executeJavaScript) throw new Error('预览尚未就绪，无法检查修改目标');
    var guarded = typeof api.registerPreviewSession === 'function', session = activeGuestSession;
    if (guarded && !isCurrentGuestForSave(session)) throw new Error('请返回原预览并等待加载完成后再保存');
    var json = JSON.stringify(snapshot).replace(/</g, '\\u003c');
    var guard = guarded ? currentPreviewGuard() : 'true';
    var issues = await wv.executeJavaScript('(function(){if(!(' + guard + ') || typeof window.__PE_INSPECT_PATCHES__!=="function")return null;return window.__PE_INSPECT_PATCHES__(' + json + ');})()');
    if (guarded && !isCurrentGuestForSave(session)) throw new Error('预览已变化，请返回原预览后重试');
    if (!Array.isArray(issues)) throw new Error('无法检查修改目标，请等待预览加载完成后重试');
    if (issues.length) {
      setResult('部分补丁目标失效或不唯一，请检查后决定是否保存', true);
      if (!await api.confirmPatchIssues(issues)) { setStatus('已取消保存，请检查失效的元件'); return false; }
    }
    await flushPendingProperties();
    if ((guarded && !isCurrentGuestForSave(session)) || state.path !== sourcePath || state.revision !== sourceRevision || JSON.stringify(state.patches) !== JSON.stringify(snapshot)) {
      setStatus('检查期间原型发生变化，请重新保存'); return false;
    }
    return true;
  }
  async function doSave() {
    if (!(await aiGuard('保存'))) return false; // 调用方把返回值当作「是否保存成功」，取消时与失败路径一致。
    if (!state.path) return false;
    setStatus('正在保存…');
    try {
      if (typeof flushPendingProperties === 'function') await flushPendingProperties();
      var snapshot = JSON.parse(JSON.stringify(state.patches));
      var sourcePath = state.path, sourceRevision = state.revision;
      if (!await confirmPatchTargets(snapshot, sourcePath, sourceRevision)) return false;
      // 压缩仅作用于磁盘快照，编辑会话与撤销历史继续使用原始补丁。
      var persisted = window.PEPatchCompression ? window.PEPatchCompression.compress(snapshot, document) : snapshot;
      var r = await api.saveFile({ path: sourcePath, patches: persisted, clean: state.clean, revision: sourceRevision });
      if (state.path !== sourcePath || state.revision !== sourceRevision) return false;
      if (r && r.ok && r.relocated) {
        // 原位置整体不可写（360 数据保护目录 / 只读盘），已改存到编辑器下的 exports 目录，
        // 把落点直接告诉用户，避免他以为保存成功却找不到文件。
        clearRecovery(sourcePath);
        state.path = r.path;
        activeRecovery(state.path);
        refreshPages();
        persistGuides();
        persistArtboard();
        if (layersPanel) layersPanel.transfer(r.path);
        state.revision = r.revision || '';
        state.savedPatches = JSON.stringify(snapshot);
        refreshCounts();
        if (isDirty()) writeRecovery();
        setResult('原文件不可写，已改存为：' + r.path + '（' + r.count + ' 处修改）', false);
        return true;
      }
      if (r && r.ok) {
        clearRecovery(sourcePath);
        state.revision = r.revision || '';
        state.savedPatches = JSON.stringify(snapshot);
        refreshCounts();
        if (isDirty()) writeRecovery();
        // 备份可能没写成（原文件可写但 .bak 被安全软件拦下），此时不要显示空的备份名。
        var bakName = (typeof r.backup === 'string' && r.backup) ? r.backup.split(/[\\/]/).pop() : '';
        setResult(bakName
          ? ('已保存 ' + r.count + ' 处修改 · 备份：' + bakName)
          : ('已保存 ' + r.count + ' 处修改（未生成备份文件）'), false);
        return true;
      }
      if (r && r.externalModified) {
        setResult(r.error || '文件已被外部修改，未覆盖，请另存为副本', true);
        if (typeof api.notifySaveConflict === 'function') await api.notifySaveConflict(r.error);
        return false;
      }
      // 原文件不可写（受保护目录/只读盘/被安全软件拦截）时，直接引导另存为，
      // 否则用户点保存只能看到一条错误，改动无从落地。
      if (r && r.needSaveAs) {
        setStatus('原文件不可写，请另存为新文件…');
        return await doSaveAs();
      }
      setResult('保存失败：' + ((r && r.error) || '未知错误'), true);
      return false;
    } catch (e) {
      setResult('保存失败：' + ((e && e.message) || e), true);
      return false;
    }
  }
  async function doSaveAs() {
    if (!(await aiGuard('另存为'))) return false;
    if (!state.path) { setStatus('请先打开一个原型文件'); return false; }
    setStatus('请选择另存位置…');
    try {
      if (typeof flushPendingProperties === 'function') await flushPendingProperties();
      var snapshot = JSON.parse(JSON.stringify(state.patches));
      var sourcePath = state.path, sourceRevision = state.revision;
      if (!await confirmPatchTargets(snapshot, sourcePath, sourceRevision)) return false;
      var persisted = window.PEPatchCompression ? window.PEPatchCompression.compress(snapshot, document) : snapshot;
      var sa = await api.saveFileAs({ path: sourcePath, patches: persisted, clean: state.clean, revision: sourceRevision });
      if (state.path !== sourcePath || state.revision !== sourceRevision) return false;
      if (!sa) { setStatus('已取消另存为'); return false; }
      if (sa.ok) {
        clearRecovery(sourcePath);
        state.path = sa.path;
        activeRecovery(state.path);
        refreshPages();
        persistGuides();
        persistArtboard();
        if (layersPanel) layersPanel.transfer(sa.path);
        state.revision = sa.revision || '';
        state.savedPatches = JSON.stringify(snapshot);
        refreshCounts();
        if (isDirty()) writeRecovery();
        setResult('已另存为：' + sa.path + '（' + sa.count + ' 处修改）', false);
        return true;
      } else {
        setResult('另存为失败：' + (sa.error || '未知错误'), true);
        return false;
      }
    } catch (e) {
      setResult('另存为失败：' + ((e && e.message) || e), true);
      return false;
    }
  }
  // 导出使用当前补丁快照，不改变编辑中的原型。
  async function doExportStatic() {
    if (!(await aiGuard('导出静态 HTML'))) return;
    if (!state.path) { setStatus('请先打开一个原型文件'); return; }
    try {
      await flushPendingProperties();
      var sourcePath = state.path, sourceRevision = state.revision;
      var snapshot = JSON.parse(JSON.stringify(state.patches));
      setStatus('正在导出静态 HTML…');
      var result = await api.exportStatic({ path: sourcePath, revision: sourceRevision, patches: snapshot });
      if (!result) { setStatus('已取消导出'); return; }
      if (!result.ok) { setResult('导出失败：' + (result.error || '未知错误'), true); return; }
      var note = result.runtimeKept ? '（已保留编辑器运行时）' : result.unresolved ? '（已跳过 ' + result.unresolved + ' 条无法固化的修改）' : '';
      if (result.resourceWarning) note += '（导出目录不同，相对资源路径可能需要调整）';
      setResult('已导出：' + result.path + note, false);
    } catch (e) { setResult('导出失败：' + ((e && e.message) || e), true); }
  }
  // 还原成功后重置保存基线；确认期间的新修改仍留在会话中。
  async function doRestoreOriginal() {
    if (!(await aiGuard('还原原文件'))) return;
    if (!state.path || historyBusy) { if (!state.path) setStatus('请先打开一个原型文件'); return; }
    historyBusy = true;
    try {
      await flushPendingProperties();
      var sourcePath = state.path, sourceRevision = state.revision, snapshot = JSON.stringify(state.patches);
      var view = await historyRequest({ cmd: 'history-capture' }, 'pe-history-state');
      if (sourcePath !== state.path || sourceRevision !== state.revision || snapshot !== JSON.stringify(state.patches)) { setStatus('原型发生变化，请重新操作'); return; }
      var result = await api.restoreOriginal({ path: sourcePath, revision: sourceRevision });
      if (!result) { setStatus('已取消还原'); return; }
      if (!result.ok) { setResult('还原失败：' + (result.error || '未知错误'), true); return; }
      if (sourcePath !== state.path || sourceRevision !== state.revision) { setResult('原文件已还原，请重新打开以查看', false); return; }
      var changed = snapshot !== JSON.stringify(state.patches);
      clearRecovery(sourcePath);
      state.clean = result.clean; state.revision = result.revision;
      if (!changed) state.patches = [];
      state.savedPatches = '[]'; state.undo = []; state.redo = [];
      undoHistoryIds = []; redoHistoryIds = []; lastLiveGroup = null;
      loadPreview(view ? { state: view.state } : (lastGuestView ? { state: lastGuestView } : null));
      refreshCounts();
      if (isDirty()) writeRecovery();
      setResult(changed ? '原文件已还原，操作期间的新修改仍保留在编辑器中' : '已还原原文件，备份保存在 .bak', false);
    } catch (e) { setResult('还原失败：' + ((e && e.message) || e), true); }
    finally { historyBusy = false; }
  }
  $('btn-save').addEventListener('click', doSave);

  // 主进程关闭窗口询问“保存”时调用；Promise resolve(true) 才真正关闭。
  window.__peSaveForClose = async function () {
    if (!(await aiGuard('关闭窗口'))) return false;
    var saved = !state.path ? await doSaveAs() : await doSave();
    // 保存期间产生的新修改仍需保留，不能直接关闭窗口。
    if (saved && isDirty()) { setStatus('保存期间产生了新的修改，请再次保存'); return false; }
    return saved;
  };

  // ---------- 浏览器预览 ----------
  // 编辑器内点「交互」即可直接测试原型交互（inject.js 完全放行事件）。
  // 浏览器预览是另一条路：用系统真实浏览器打开磁盘文件，环境更接近最终用户，
  // 适合验证需要完整浏览器能力（下载、新标签页等）的交互。
  var browserExe = '';

  function browserLabel() {
    if (!browserExe) return '浏览器…';
    var name = browserExe.split(/[\\/]/).pop().replace(/\.exe$/i, '');
    return name.length > 10 ? name.slice(0, 10) + '…' : name;
  }
  function refreshBrowserButton() {
    var b = $('btn-pick-browser');
    if (!b) return;
    b.textContent = browserLabel();
    b.title = (browserExe
      ? ('预览浏览器：' + browserExe + '（重新指定）')
      : '未指定浏览器，预览时使用系统默认浏览器（指定）') + shortcutHint('pick-browser');
  }

  // 启动时读回上次指定的浏览器；没有就留空走系统默认。
  if (typeof api.getBrowser === 'function') {
    api.getBrowser().then(function (r) {
      browserExe = (r && r.browser) || '';
      refreshBrowserButton();
    }).catch(function () { refreshBrowserButton(); });
  }

  async function doPreview() {
    if (!state.path) { setStatus('请先打开一个原型文件再预览'); return; }
    if (typeof api.openPreview !== 'function') { setStatus('当前环境不支持浏览器预览'); return; }
    setStatus('正在用浏览器打开原型…');
    try {
      var r = await api.openPreview({ path: state.path, browser: browserExe });
      if (!r || r.ok === false) {
        setStatus('预览失败：' + ((r && r.error) || '未知错误'));
        return;
      }
      // 预览读的是磁盘上的文件，没保存的改动看不到，这里必须说清楚。
      var base = state.path.split(/[\\/]/).pop();
      var tail = JSON.stringify(state.patches) !== state.savedPatches
        ? ('（预览的是上次保存的内容，还有 ' + state.patches.length + ' 处修改未保存）')
        : '';
      setStatus('已用 ' + r.browserUsed + ' 打开：' + base + tail);
    } catch (e) {
      setStatus('预览失败：' + ((e && e.message) || e));
    }
  }

  async function doPickBrowser() {
    if (typeof api.pickBrowser !== 'function') { setStatus('当前环境不支持指定浏览器'); return; }
    setStatus('请选择用于预览的浏览器程序…');
    try {
      var r = await api.pickBrowser();
      if (!r || !r.path) { setStatus('已取消选择浏览器'); return; }
      browserExe = r.path;
      var s = await api.saveBrowser(r.path);
      refreshBrowserButton();
      // 配置写不进去时只对本次运行有效，直接告诉用户，免得下次启动发现又变回默认。
      var note = (s && s.persisted === false) ? '（配置无法写盘，仅本次运行有效）' : '';
      setStatus('已设置预览浏览器：' + r.path.split(/[\\/]/).pop() + note);
      if (state.path) await doPreview();
    } catch (e) {
      setStatus('设置浏览器失败：' + ((e && e.message) || e));
    }
  }

  async function doUseDefaultBrowser() {
    if (typeof api.saveBrowser !== 'function') { setStatus('当前环境不支持修改浏览器设置'); return; }
    try {
      var r = await api.saveBrowser('');
      if (r && r.ok === false) { setStatus('改回系统默认浏览器失败：' + (r.error || '未知错误')); return; }
      browserExe = '';
      refreshBrowserButton();
      setStatus('预览已改回系统默认浏览器');
    } catch (e) {
      setStatus('改回系统默认浏览器失败：' + ((e && e.message) || e));
    }
  }

  if ($('btn-preview')) $('btn-preview').addEventListener('click', doPreview);
  if ($('btn-pick-browser')) $('btn-pick-browser').addEventListener('click', doPickBrowser);
  refreshBrowserButton();

  // ---------- 快捷键设置窗口 ----------
  function showShortcutMsg(text, isError) {
    var el = $('shortcut-msg');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
    el.className = isError ? 'modal-msg error' : 'modal-msg';
  }

  function renderShortcutRows() {
    var list = $('shortcut-list');
    if (!list) return;
    list.innerHTML = '';
    shortcutState.actions.forEach(function (d) {
      var value = Object.prototype.hasOwnProperty.call(shortcutState.draft, d.action)
        ? shortcutState.draft[d.action] : '';
      var row = document.createElement('div');
      row.className = 'shortcut-row';
      var info = document.createElement('div');
      info.className = 'shortcut-info';
      var name = document.createElement('span');
      name.className = 'shortcut-name';
      name.textContent = d.label;
      var desc = document.createElement('span');
      desc.className = 'shortcut-desc';
      desc.textContent = d.description || '';
      info.appendChild(name);
      info.appendChild(desc);
      var key = document.createElement('span');
      key.className = 'shortcut-key';
      key.textContent = value ? sFormat(value) : '不设置';
      var rec = document.createElement('button');
      rec.type = 'button';
      rec.className = 'shortcut-record';
      rec.setAttribute('data-action', d.action);
      rec.textContent = shortcutState.recording === d.action ? '按下按键…' : '录制…';
      if (shortcutState.recording === d.action) rec.classList.add('recording');
      var clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'shortcut-clear';
      clear.setAttribute('data-action', d.action);
      clear.textContent = '清除';
      var def = document.createElement('button');
      def.type = 'button';
      def.className = 'shortcut-default';
      def.setAttribute('data-action', d.action);
      def.textContent = '默认';
      row.appendChild(info);
      row.appendChild(key);
      row.appendChild(rec);
      row.appendChild(clear);
      row.appendChild(def);
      list.appendChild(row);
    });
  }

  function stopRecording() {
    if (!shortcutState.recording) return;
    shortcutState.recording = '';
    // 恢复原生菜单 accelerator；IPC 失败也不能卡住窗口，故忽略异常。
    if (typeof api.setShortcutCapture === 'function') {
      try { api.setShortcutCapture(false).catch(function () {}); } catch (e) {}
    }
    renderShortcutRows();
  }

  function startRecording(action) {
    if (shortcutState.saving) return;
    if (shortcutState.recording && shortcutState.recording !== action) stopRecording();
    shortcutState.recording = action;
    showShortcutMsg('正在录制「' + labelOf(action) + '」：请按下组合键，Esc 取消', false);
    if (typeof api.setShortcutCapture === 'function') {
      try { api.setShortcutCapture(true).catch(function () {}); } catch (e) {}
    }
    renderShortcutRows();
  }

  function applyRecordedKey(e) {
    var action = shortcutState.recording;
    if (!action) return;
    if (e.key === 'Escape' || e.key === 'Esc') {
      stopRecording();
      showShortcutMsg('已取消录制', false);
      e.preventDefault();
      return;
    }
    var accel = sFromKeyEvent(e);
    if (!accel) return; // 只按了 Ctrl/Shift/Alt 等修饰键，继续等主键
    e.preventDefault();
    e.stopPropagation();
    var check = sValidate(accel);
    if (!check.ok) {
      showShortcutMsg(check.error || '该按键组合不可用', true);
      return;
    }
    var candidate = {};
    Object.keys(shortcutState.draft).forEach(function (a) { candidate[a] = shortcutState.draft[a]; });
    candidate[action] = accel;
    var conflicts = sFindConflicts(candidate).filter(function (c) {
      return c.actions.indexOf(action) >= 0;
    });
    if (conflicts.length) {
      var names = conflicts[0].actions.filter(function (a) { return a !== action; }).map(labelOf).join('、');
      showShortcutMsg('组合键 ' + sFormat(accel) + ' 已被「' + names + '」占用，请换一个', true);
      return;
    }
    shortcutState.draft[action] = accel;
    stopRecording();
    showShortcutMsg('已录制「' + labelOf(action) + '」：' + sFormat(accel), false);
  }

  async function openShortcutSettings() {
    if (shortcutState.open) return;
    if (typeof api.getShortcuts === 'function') {
      try {
        var r = await api.getShortcuts();
        if (r && r.ok && r.shortcuts) {
          if (r.actions && r.actions.length) shortcutState.actions = r.actions;
          shortcutState.platform = r.platform || shortcutState.platform;
          var fresh = defaultShortcutMap();
          shortcutState.actions.forEach(function (d) {
            if (Object.prototype.hasOwnProperty.call(r.shortcuts, d.action)) {
              fresh[d.action] = r.shortcuts[d.action];
            }
          });
          shortcutState.map = fresh;
        }
      } catch (e) { /* 读不到配置时用当前内存值 */ }
    }
    shortcutState.draft = Object.assign({}, shortcutState.map);
    shortcutState.open = true;
    var mask = $('shortcut-mask');
    if (mask) mask.hidden = false;
    showShortcutMsg('', false);
    renderShortcutRows();
  }

  function closeShortcutSettings() {
    stopRecording();
    shortcutState.open = false;
    shortcutState.draft = {};
    var mask = $('shortcut-mask');
    if (mask) mask.hidden = true;
  }

  async function saveShortcutSettings() {
    if (shortcutState.saving) return;
    if (typeof api.saveShortcuts !== 'function') {
      showShortcutMsg('当前环境不支持保存快捷键', true);
      return;
    }
    shortcutState.saving = true;
    var btn = $('btn-shortcut-save');
    if (btn) btn.disabled = true;
    try {
      var draft = Object.assign({}, shortcutState.draft);
      shortcutState.actions.forEach(function (d) {
        if (!Object.prototype.hasOwnProperty.call(draft, d.action)) {
          draft[d.action] = shortcutState.map[d.action] || '';
        }
      });
      var r = await api.saveShortcuts(draft);
      if (!r || !r.ok) {
        showShortcutMsg((r && r.error) || '保存失败', true);
        return;
      }
      shortcutState.map = Object.assign(defaultShortcutMap(), r.shortcuts || {});
      refreshShortcutUi();
      closeShortcutSettings();
      setStatus('快捷键设置已保存' + (r.persisted === false ? '（配置文件不可写，仅本次运行有效）' : ''));
    } catch (e) {
      showShortcutMsg('保存失败：' + ((e && e.message) || e), true);
    } finally {
      shortcutState.saving = false;
      if (btn) btn.disabled = false;
    }
  }

  async function resetShortcutSettings() {
    if (typeof api.resetShortcuts !== 'function') {
      shortcutState.draft = defaultShortcutMap();
      renderShortcutRows();
      showShortcutMsg('已恢复默认（仅草稿，未保存）', false);
      return;
    }
    try {
      var r = await api.resetShortcuts();
      if (!r || !r.ok) { showShortcutMsg((r && r.error) || '恢复默认失败', true); return; }
      shortcutState.map = Object.assign(defaultShortcutMap(), r.shortcuts || {});
      shortcutState.draft = Object.assign({}, shortcutState.map);
      refreshShortcutUi();
      renderShortcutRows();
      showShortcutMsg('已恢复默认快捷键', false);
    } catch (e) {
      showShortcutMsg('恢复默认失败：' + ((e && e.message) || e), true);
    }
  }

  if ($('btn-shortcut-close')) $('btn-shortcut-close').addEventListener('click', closeShortcutSettings);
  if ($('btn-shortcut-cancel')) $('btn-shortcut-cancel').addEventListener('click', closeShortcutSettings);
  if ($('btn-shortcut-save')) $('btn-shortcut-save').addEventListener('click', function () { saveShortcutSettings(); });
  if ($('btn-shortcut-reset')) $('btn-shortcut-reset').addEventListener('click', function () { resetShortcutSettings(); });
  if ($('shortcut-mask')) {
    $('shortcut-mask').addEventListener('click', function (e) {
      if (e.target === $('shortcut-mask')) closeShortcutSettings();
    });
  }
  if ($('shortcut-list')) {
    $('shortcut-list').addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      if (btn.classList.contains('shortcut-record')) { startRecording(action); return; }
      if (btn.classList.contains('shortcut-clear')) {
        shortcutState.draft[action] = '';
        showShortcutMsg('「' + labelOf(action) + '」已清空，保存后生效', false);
        renderShortcutRows();
        return;
      }
      if (btn.classList.contains('shortcut-default')) {
        for (var i = 0; i < shortcutState.actions.length; i++) {
          if (shortcutState.actions[i].action === action) {
            shortcutState.draft[action] = shortcutState.actions[i].default || '';
            break;
          }
        }
        showShortcutMsg('「' + labelOf(action) + '」已恢复默认值，保存后生效', false);
        renderShortcutRows();
      }
    });
  }
  // 只在设置窗口打开时监听；capture 阶段先于 webview/页面其它处理器拿到按键。
  document.addEventListener('keydown', function (e) {
    if (!shortcutState.open) return;
    if (shortcutState.recording) { applyRecordedKey(e); return; }
    if (e.key === 'Escape' || e.key === 'Esc') {
      closeShortcutSettings();
      e.preventDefault();
    }
  }, true);

  // ---------- 菜单动作 / 快捷键统一分发 ----------
  var actions = {
    new: doNew,
    open: doOpen,
    save: doSave,
    'save-as': doSaveAs,
    'export-static': doExportStatic,
    'restore-original': doRestoreOriginal,
    undo: doUndo,
    redo: doRedo,
    'zoom-in': zoomIn,
    'zoom-out': zoomOut,
    'zoom-reset': zoomReset,
    'mode-edit': function () { setMode('edit'); },
    'mode-pan': function () { setMode('pan'); },
    // Ctrl+E 在编辑/平移之间切换；若当前在交互模式，则直接回到编辑，保证能"切回去"。
    'toggle-mode': function () { setMode(mode === 'edit' ? 'pan' : 'edit'); },
    // Ctrl+I 在编辑/交互之间切换，方便反复"编辑→点按钮验证→再编辑"。
    'mode-interact': function () { setMode(mode === 'interact' ? 'edit' : 'interact'); },
    'toggle-library': toggleLibrary,
    'toggle-inspector': toggleInspector,
    preview: doPreview,
    'pick-browser': doPickBrowser,
    'default-browser': doUseDefaultBrowser,
    'shortcut-settings': function () { openShortcutSettings(); },
    'ai-quick': function () { if (aiPanel) aiPanel.openQuick(); else setStatus('AI 助手暂不可用'); },
    'ai-create': function () { if (aiPanel) aiPanel.openCreate(); else setStatus('AI 助手暂不可用'); },
    'ai-settings': function () { openAiSettings(); },
    'check-update': function () { checkForUpdate(); },
    'cancel-place': function () { send({ cmd: 'escape' }); },
    'delete': function () { send({ cmd: 'delete' }); },
    help: function () {
      if (feedback) feedback.openHelp(shortcutState.actions, shortcutState.map, sFormat);
      else setStatus('快捷键速查暂不可用');
    }
  };
  function runAction(name) {
    // 原生菜单快捷键不得穿透组件保存窗口。
    if (!$('custom-component-mask').hidden) { if (name === 'cancel-place') closeCustomComponentDialog(); return; }
    // AI 设置对话框同样是模态窗口：Esc 交给对话框关闭，其余菜单快捷键不穿透到画布。
    if (aiSettingsDialog && aiSettingsDialog.isOpen()) { if (name === 'cancel-place') aiSettingsDialog.close(); return; }
    // 速查是模态窗口，原生菜单快捷键也不能穿透到画布执行编辑操作。
    if (feedback && feedback.isHelpOpen()) {
      if (name === 'help') feedback.closeHelp();
      return;
    }
    // 最近打开菜单项带文件路径，主进程发来的不是纯动作名而是 { action, path }。
    if (name && typeof name === 'object') {
      if (name.action === 'open-recent') doOpenRecent(name.path);
      return;
    }
    var fn = actions[name];
    if (typeof fn === 'function') fn();
  }
  // ---------- AI 助手 ----------
  var aiPanel = null;
  var aiSettingsDialog = null;
  function openAiSettings() { if (aiSettingsDialog) aiSettingsDialog.open(); else setStatus('AI 设置暂不可用'); }
  if (window.PEAiPanel && window.PEAiProtocol && window.PEAiTargets && api.ai && $('inspector-ai')) {
    aiPanel = window.PEAiPanel.create({
      document: document, mount: $('inspector-ai'), quickMount: $('ai-quick'), protocol: window.PEAiProtocol, targets: window.PEAiTargets, api: api.ai,
      host: {
        getDocumentKey: function () { return (state.path || '') + '|' + (activeGuestSession || ''); },
        requestContext: function (sel, scope) {
          sel = sel || {};
          return historyRequest({ cmd: 'ai-context', selector: sel.selector, selectors: sel.selectors, scope: scope || 'auto' }, 'pe-ai-result', AI_REQUEST_TIMEOUT);
        },
        preview: function (patches, previewId) {
          return historyRequest({ cmd: 'ai-preview', patches: patches, previewId: previewId }, 'pe-ai-result', AI_REQUEST_TIMEOUT).then(function (result) {
            // 超时：guest 可能已应用补丁，补发撤销清理（guest 按序处理；未应用时 id 不存在，只回 ok:false，不改动历史）。
            if (!result) historyRequest({ cmd: 'history-apply', direction: 'undo', ids: [previewId] }, 'pe-history-result');
            return result;
          });
        },
        discard: discardAiPreview,
        commit: commitAiBatch,
        openDocument: function (p) { return doOpen(p); },
        pendingChanged: function () { notifyDirty(isDirty()); },
        status: setStatus,
        showTab: function () { $('inspector-tab-ai').click(); },
        openSettings: function () { openAiSettings(); }
      }
    });
    api.ai.onEvent(function (event) { aiPanel.handleEvent(event); });
  }
  if (window.PEAiSettingsDialog && window.PEAiPresets && window.PEAiTargets && api.ai && api.ai.saveProvider && $('ai-settings-mask')) {
    aiSettingsDialog = window.PEAiSettingsDialog.create({
      document: document, mask: $('ai-settings-mask'), api: api.ai, presets: window.PEAiPresets, targets: window.PEAiTargets,
      host: {
        confirm: function (message) { return window.confirm(message); },
        status: setStatus,
        // 服务商、默认模型或超时变更后刷新 AI 页签的模型下拉。
        changed: function () { if (aiPanel) aiPanel.refresh(); }
      }
    });
  }

  // ---------- 版本与自动更新 ----------
  var appVersion = '';
  var updateState = { latest: '', hasUpdate: false, checking: false, downloading: false };

  function notifyUpdate(message, isError) {
    if (feedback) feedback.toast(message, { error: !!isError });
    else setStatus(message);
  }

  function renderVersionUi() {
    var chip = $('btn-check-update');
    if (!chip) return;
    chip.disabled = updateState.downloading;
    if (updateState.downloading) {
      chip.classList.remove('has-update');
      chip.textContent = '正在下载更新…';
      chip.title = '正在下载新版本安装包';
      return;
    }
    if (updateState.hasUpdate && updateState.latest) {
      chip.classList.add('has-update');
      chip.textContent = '发现新版本 v' + updateState.latest;
      chip.title = '点击下载并安装新版本';
      return;
    }
    chip.classList.remove('has-update');
    chip.textContent = appVersion ? 'v' + appVersion : '';
    chip.title = '当前版本，点击检查更新';
  }

  function installUpdate() {
    if (updateState.downloading || updateState.checking) return;
    if (!api.downloadUpdate) { notifyUpdate('当前环境不支持下载更新', true); return; }
    updateState.downloading = true;
    renderVersionUi();
    setStatus('正在下载新版本…');
    api.downloadUpdate().then(function (result) {
      updateState.downloading = false;
      if (result && result.ok) {
        updateState.hasUpdate = false;
        updateState.latest = '';
        renderVersionUi();
        notifyUpdate('新版本安装包已下载：' + result.path + (result.launched ? '，已启动安装程序' : '，请手动运行安装程序'));
        setStatus('更新安装包已就绪');
      } else {
        renderVersionUi();
        notifyUpdate('更新下载失败：' + ((result && result.error) || '未知错误'), true);
        setStatus('更新下载失败');
      }
    }).catch(function (e) {
      updateState.downloading = false;
      renderVersionUi();
      notifyUpdate('更新下载失败：' + ((e && e.message) || e), true);
      setStatus('更新下载失败');
    });
  }

  function checkForUpdate() {
    if (updateState.checking || updateState.downloading) return;
    if (!api.checkUpdate) { notifyUpdate('当前环境不支持检查更新', true); return; }
    updateState.checking = true;
    setStatus('正在检查更新…');
    api.checkUpdate().then(function (result) {
      updateState.checking = false;
      if (!result || !result.ok) {
        notifyUpdate('检查更新失败：' + ((result && result.error) || '网络不可用'), true);
        setStatus('检查更新失败');
        return;
      }
      if (!result.hasUpdate) {
        updateState.hasUpdate = false;
        updateState.latest = '';
        renderVersionUi();
        notifyUpdate('当前已是最新版本 v' + result.current);
        setStatus('当前已是最新版本');
        return;
      }
      updateState.latest = result.latest;
      updateState.hasUpdate = true;
      renderVersionUi();
      var message = '发现新版本 v' + result.latest + '（当前 v' + result.current + '）。';
      if (result.notes) message += '\n\n' + String(result.notes).slice(0, 300);
      message += '\n\n是否立即下载并安装？';
      if (!window.confirm(message)) { setStatus('发现新版本 v' + result.latest); return; }
      if (result.canInstall) { installUpdate(); return; }
      if (api.openUpdatePage) {
        api.openUpdatePage().then(function (opened) {
          if (opened && opened.ok) notifyUpdate('已在浏览器打开下载页面');
          else notifyUpdate('无法打开下载页面：' + ((opened && opened.error) || '未知错误'), true);
        });
      } else {
        notifyUpdate('请前往发布页下载：' + result.url, true);
      }
    }).catch(function (e) {
      updateState.checking = false;
      notifyUpdate('检查更新失败：' + ((e && e.message) || e), true);
      setStatus('检查更新失败');
    });
  }

  function initVersionUi() {
    var chip = $('btn-check-update');
    if (chip) chip.addEventListener('click', function () {
      if (updateState.downloading) return;
      if (updateState.hasUpdate) installUpdate(); else checkForUpdate();
    });
    if (api.getAppInfo) {
      api.getAppInfo().then(function (info) {
        if (!info || !info.version) return;
        appVersion = info.version;
        document.title = '原型可视化编辑器 v' + appVersion;
        renderVersionUi();
      }).catch(function () {});
    }
    if (api.onUpdateAvailable) api.onUpdateAvailable(function (info) {
      if (!info || !info.hasUpdate) return;
      updateState.latest = info.latest;
      updateState.hasUpdate = true;
      renderVersionUi();
      notifyUpdate('发现新版本 v' + info.latest + '，点击左上角版本号即可下载更新');
    });
    if (api.onUpdateProgress) api.onUpdateProgress(function (progress) {
      if (!progress || !updateState.downloading || progress.done) return;
      var text = progress.total ? ' ' + Math.min(100, Math.round(progress.received / progress.total * 100)) + '%' : '';
      setStatus('正在下载新版本…' + text);
      var chip = $('btn-check-update');
      if (chip) chip.textContent = '正在下载更新' + text;
    });
    renderVersionUi();
  }

  $('btn-new').addEventListener('click', function () { runAction('new'); });
  $('btn-new-canvas').addEventListener('click', function () { runAction('new'); });
  $('btn-ai-create-canvas').addEventListener('click', function () { runAction('ai-create'); });
  // 主进程菜单点击后通过 IPC 转发动作名（菜单在 main.js 里是简体中文）。
  if (api.onMenuAction) api.onMenuAction(runAction);

  // 快捷键全部由主进程菜单 accelerator 处理：它是原生菜单，焦点落在 webview 里也能触发。
  // 渲染层不再重复监听同一批组合键，否则 Ctrl+E / Ctrl+B 会被转发两次、切换两次等于没切。

  window.addEventListener('beforeunload', function () { api.cleanupPreview(); });
  refreshCounts();
  refreshShortcutUi();
  initVersionUi();
  loadShortcutsAtStartup();
})();
