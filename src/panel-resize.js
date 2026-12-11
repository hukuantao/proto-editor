/* 左右面板拖动调宽：拖动条、键盘微调、双击恢复默认与宽度记忆。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEPanelResize = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  // def 与 editor.css 中的默认宽度一致，仅在无布局信息时作为计算基准。
  var LIMITS = {
    library: { min: 180, max: 480, def: 238, cssVar: '--library-width', label: '调整组件库宽度' },
    inspector: { min: 240, max: 560, def: 274, cssVar: '--inspector-width', label: '调整属性面板宽度' }
  };
  var CANVAS_MIN = 320, COLLAPSED_WIDTH = 43, KEY_STEP = 16, STORAGE_KEY = 'pe.panelWidths';

  // 生效宽度：先夹到上下限，再给画布至少留 CANVAS_MIN；空间实在不足时不低于最小值。
  function clampWidth(side, width, context) {
    var limit = LIMITS[side];
    var value = Number(width);
    if (width === null || width === '' || !isFinite(value)) value = limit.def;
    value = Math.min(limit.max, Math.max(limit.min, Math.round(value)));
    var total = context && context.workspaceWidth;
    if (total > 0) value = Math.max(limit.min, Math.min(value, total - (context.otherWidth || 0) - CANVAS_MIN));
    return value;
  }

  // 只接受数字宽度；损坏或不可读的存储一律当作“未调整过”。
  function readSaved(storage) {
    var parsed = null, result = {};
    try { var raw = storage && storage.getItem(STORAGE_KEY); parsed = raw ? JSON.parse(raw) : null; } catch (e) { parsed = null; }
    Object.keys(LIMITS).forEach(function (side) {
      if (parsed && typeof parsed[side] === 'number' && isFinite(parsed[side])) result[side] = parsed[side];
    });
    return result;
  }

  function init(options) {
    var doc = options.document, win = doc.defaultView, workspace = options.workspace, storage = options.storage || null;
    var panels = { library: options.library, inspector: options.inspector };
    var saved = readSaved(storage), handles = {};

    function persist() {
      try { if (storage) storage.setItem(STORAGE_KEY, JSON.stringify(saved)); } catch (e) { /* 存储不可用时仅本次运行生效。 */ }
    }
    function isCollapsed(side) { return panels[side].classList.contains('collapsed'); }
    // 优先取实际布局宽度；无布局环境（如测试）回退到保存值或默认值。
    function widthOf(side) {
      if (isCollapsed(side)) return COLLAPSED_WIDTH;
      return panels[side].getBoundingClientRect().width || saved[side] || LIMITS[side].def;
    }
    function contextFor(side) {
      return { workspaceWidth: workspace.clientWidth, otherWidth: widthOf(side === 'library' ? 'inspector' : 'library') };
    }
    // 保存值不受窗口大小影响；窗口变小时只临时收窄生效宽度，放大后自动回到保存值。
    function apply(side) {
      var limit = LIMITS[side], handle = handles[side];
      if (saved[side] == null) workspace.style.removeProperty(limit.cssVar);
      else workspace.style.setProperty(limit.cssVar, clampWidth(side, saved[side], contextFor(side)) + 'px');
      handle.hidden = isCollapsed(side);
      handle.setAttribute('aria-valuenow', String(Math.round(widthOf(side))));
    }
    function setWidth(side, width) {
      saved[side] = clampWidth(side, width, contextFor(side));
      apply(side);
    }
    function reset(side) { delete saved[side]; apply(side); persist(); }
    function refresh() { apply('library'); apply('inspector'); }

    function startDrag(side, event) {
      if (event.button !== 0 || isCollapsed(side)) return;
      event.preventDefault();
      var handle = handles[side], startX = event.clientX, startWidth = widthOf(side);
      // 组件库向右拖变宽，属性面板向左拖变宽。
      var direction = side === 'library' ? 1 : -1;
      // body.panel-resizing 会关闭 webview 的鼠标事件，否则鼠标经过画布时拖动会中断。
      doc.body.classList.add('panel-resizing');
      handle.classList.add('active');
      function onMove(e) { setWidth(side, startWidth + direction * (e.clientX - startX)); }
      function onEnd() {
        doc.body.classList.remove('panel-resizing');
        handle.classList.remove('active');
        win.removeEventListener('pointermove', onMove);
        win.removeEventListener('pointerup', onEnd);
        win.removeEventListener('pointercancel', onEnd);
        win.removeEventListener('blur', onEnd);
        persist();
      }
      win.addEventListener('pointermove', onMove);
      win.addEventListener('pointerup', onEnd);
      win.addEventListener('pointercancel', onEnd);
      win.addEventListener('blur', onEnd);
    }

    function createHandle(side) {
      var limit = LIMITS[side], handle = doc.createElement('div');
      handle.className = 'panel-resizer panel-resizer-' + side;
      handle.setAttribute('role', 'separator');
      handle.setAttribute('aria-orientation', 'vertical');
      handle.setAttribute('aria-label', limit.label);
      handle.setAttribute('aria-controls', panels[side].id);
      handle.setAttribute('aria-valuemin', String(limit.min));
      handle.setAttribute('aria-valuemax', String(limit.max));
      handle.title = limit.label + '：拖动调整，双击恢复默认';
      handle.tabIndex = 0;
      handle.addEventListener('pointerdown', function (e) { startDrag(side, e); });
      handle.addEventListener('dblclick', function () { reset(side); });
      // 聚焦后 ←/→ 每次 16px，方向与拖动一致。
      handle.addEventListener('keydown', function (e) {
        var step = e.key === 'ArrowRight' ? KEY_STEP : e.key === 'ArrowLeft' ? -KEY_STEP : 0;
        if (!step || isCollapsed(side)) return;
        e.preventDefault();
        setWidth(side, widthOf(side) + (side === 'library' ? step : -step));
        persist();
      });
      return handle;
    }

    // 拖动条是 .workspace 的零宽子项，插在面板与画布之间，不改变现有布局。
    handles.library = createHandle('library');
    handles.inspector = createHandle('inspector');
    panels.library.after(handles.library);
    panels.inspector.before(handles.inspector);
    win.addEventListener('resize', refresh);
    refresh();
    return { refresh: refresh, reset: reset };
  }

  return { init: init, clampWidth: clampWidth, LIMITS: LIMITS, CANVAS_MIN: CANVAS_MIN, STORAGE_KEY: STORAGE_KEY };
});
