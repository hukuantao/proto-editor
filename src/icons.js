/* 内联 SVG 图标集：渲染层离线打包，不依赖任何外部图标库或字体。
   统一 24×24 网格、1.8 描边、圆角端点，颜色继承 currentColor，随按钮状态变色。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEIcons = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';

  // 线框图标：每个名字对应一组 path 的 d 属性。
  var ICONS = {
    /* ---- 全局操作 ---- */
    copy: ['M8 8h10.5v12H8z', 'M5.5 16H4.8V4h10v2'],
    paste: ['M8 6h10v14H6V6h2', 'M9 4h6v4H9z'],
    paint: ['M4.5 19.5h5l9.7-9.7a2.1 2.1 0 0 0-3-3l-9.7 9.7v3Z', 'M13.8 8.2l3 3'],
    component: ['M4.5 5.5h6v6h-6z', 'M13.5 5.5h6v6h-6z', 'M4.5 14.5h6v5h-6z', 'M13.5 14.5h6v5h-6z'],
    plus: ['M12 5.5v13M5.5 12h13'],
    minus: ['M5.5 12h13'],
    folder: ['M3.5 8.2A2 2 0 0 1 5.5 6.2h3.6l2 2.1h6.9a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2V8.2Z', 'M3.7 11.4h16.6'],
    refresh: ['M20.2 12a8.2 8.2 0 1 1-2.6-6', 'M20.4 4.2v4.4h-4.4'],
    undo: ['M4.2 9.4h9.6a5.6 5.6 0 0 1 0 11.2H8.6', 'M8.2 5.4 4.2 9.4l4 4'],
    redo: ['M19.8 9.4h-9.6a5.6 5.6 0 0 0 0 11.2h5.2', 'M15.8 5.4l4 4-4 4'],
    external: ['M14.4 4.2h5.4v5.4', 'M19.6 4.4 11 13', 'M17.6 13.6v4.8a2 2 0 0 1-2 2H5.8a2 2 0 0 1-2-2V8.6a2 2 0 0 1 2-2h4.8'],
    browser: ['M12 3.4a8.6 8.6 0 1 0 0 17.2 8.6 8.6 0 0 0 0-17.2Z', 'M3.6 12h16.8', 'M12 3.6a13 13 0 0 1 0 16.8 13 13 0 0 1 0-16.8Z'],
    close: ['M6.4 6.4l11.2 11.2', 'M17.6 6.4 6.4 17.6'],
    check: ['M5 12.6l4.4 4.4L19 6.8'],
    trash: ['M4.8 7.2h14.4', 'M9.2 7.2V4.8h5.6v2.4', 'M7.2 7.2l.8 12h8l.8-12', 'M10 10.5v5.8', 'M14 10.5v5.8'],
    history: ['M4.6 12a7.4 7.4 0 1 0 2.2-5.2', 'M4.6 4.6v4h4', 'M12 8.4V12l2.4 1.5'],
    settings: ['M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Z', 'M19.4 12a7.4 7.4 0 0 0-.1-1.2l2-1.5-1.8-3.1-2.3.9a7.2 7.2 0 0 0-2.1-1.2l-.3-2.3h-3.6l-.3 2.3a7.2 7.2 0 0 0-2.1 1.2l-2.3-.9L4.7 9.3l2 1.5a7.4 7.4 0 0 0 0 2.4l-2 1.5 1.8 3.1 2.3-.9a7.2 7.2 0 0 0 2.1 1.2l.3 2.3h3.6l.3-2.3a7.2 7.2 0 0 0 2.1-1.2l2.3.9 1.8-3.1-2-1.5c.06-.4.1-.8.1-1.2Z'],
    sparkles: ['M11 3.6l1.7 4.4 4.4 1.7-4.4 1.7L11 15.8l-1.7-4.4L4.9 9.7l4.4-1.7L11 3.6Z', 'M18.2 14.6l.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9.9-2.3Z'],
    robot: ['M6 8.4h12a2 2 0 0 1 2 2v5.6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V10.4a2 2 0 0 1 2-2Z', 'M12 5v3.4', 'M9.2 12.8h.01', 'M14.8 12.8h.01', 'M9.6 15.6h4.8'],
    /* ---- 画布与视图 ---- */
    grid: ['M4.4 4.4h6v6h-6zM13.6 4.4h6v6h-6zM4.4 13.6h6v6h-6zM13.6 13.6h6v6h-6z'],
    theme: ['M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z', 'M12 3.4v2.2', 'M12 18.4v2.2', 'M3.4 12h2.2', 'M18.4 12h2.2', 'M5.9 5.9l1.6 1.6', 'M16.5 16.5l1.6 1.6', 'M18.1 5.9l-1.6 1.6', 'M7.5 16.5l-1.6 1.6'],
    chevronDown: ['M7 10.2l5 5 5-5'],
    chevronRight: ['M10 7.2l5 5-5 5'],
    fit: ['M4.4 9.4V4.4h5', 'M19.6 14.6v5h-5', 'M14.6 4.4h5v5', 'M9.4 19.6h-5v-5'],
    layers: ['M12 3.6 3.8 8l8.2 4.4L20.2 8 12 3.6Z', 'M4 12.4l8 4.3 8-4.3', 'M4 16.6l8 4.3 8-4.3'],
    /* ---- 面板折叠（方向随面板） ---- */
    panelLeft: ['M4.6 5.4h14.8v13.2H4.6z', 'M9.8 5.4v13.2'],
    panelRight: ['M4.6 5.4h14.8v13.2H4.6z', 'M14.2 5.4v13.2'],
    /* ---- 对齐与分布 ---- */
    alignLeft: ['M4.6 4.4v15.2', 'M8.4 8.4h10.6', 'M8.4 15.6h6.4'],
    alignCenterH: ['M12 4.4v15.2', 'M6.2 8.4h11.6', 'M8.4 15.6h7.2'],
    alignRight: ['M19.4 4.4v15.2', 'M5 8.4h10.6', 'M9.2 15.6h6.4'],
    alignTop: ['M4.4 4.6h15.2', 'M8.4 8.4v10.6', 'M15.6 8.4v6.4'],
    alignMiddleV: ['M4.4 12h15.2', 'M8.4 6.2v11.6', 'M15.6 8.4v7.2'],
    alignBottom: ['M4.4 19.4h15.2', 'M8.4 5v10.6', 'M15.6 9.2v6.4'],
    distributeH: ['M4.4 5.2v13.6', 'M19.6 5.2v13.6', 'M9.4 9.4h5.2v5.2H9.4z'],
    distributeV: ['M5.2 4.4h13.6', 'M5.2 19.6h13.6', 'M9.4 9.4h5.2v5.2H9.4z'],
    sameWidth: ['M4.4 4.6v14.8', 'M19.6 4.6v14.8', 'M8.4 12h7.2', 'M10.4 9.8 8.2 12l2.2 2.2', 'M13.6 9.8 15.8 12l-2.2 2.2'],
    sameHeight: ['M4.6 4.4h14.8', 'M4.6 19.6h14.8', 'M12 8.4v7.2', 'M9.8 10.4 12 8.2l2.2 2.2', 'M9.8 13.6 12 15.8l2.2-2.2'],
    /* ---- 组件库：基础 ---- */
    button: ['M5 8.6h14a1.4 1.4 0 0 1 1.4 1.4v4a1.4 1.4 0 0 1-1.4 1.4H5a1.4 1.4 0 0 1-1.4-1.4v-4A1.4 1.4 0 0 1 5 8.6Z', 'M8.6 12h6.8'],
    buttonGhost: ['M5 8.6h14a1.4 1.4 0 0 1 1.4 1.4v4a1.4 1.4 0 0 1-1.4 1.4H5a1.4 1.4 0 0 1-1.4-1.4v-4A1.4 1.4 0 0 1 5 8.6Z', 'M8.6 12h4.2'],
    paragraph: ['M5 6.6h14', 'M5 11.4h14', 'M5 16.2h8.6'],
    heading: ['M6.4 5.4v13.2', 'M17.6 5.4v13.2', 'M6.4 12h11.2'],
    divider: ['M3.6 12h16.8', 'M7 8.4h.01', 'M12 8.4h.01', 'M17 8.4h.01'],
    badge: ['M4.4 7.4h8.4l7 4.6-7 4.6H4.4z', 'M8 12h3.4'],
    /* ---- 组件库：表单 ---- */
    input: ['M4.4 8.4h15.2v7.2H4.4z', 'M8.2 10.4v3.2'],
    textarea: ['M4.4 6.6h15.2v10.8H4.4z', 'M7.4 10.4h9', 'M7.4 13.8h5.6'],
    select: ['M4.4 7.4h15.2v9.2H4.4z', 'M9.6 10.8l2.4 2.6 2.4-2.6'],
    checkbox: ['M4.8 6.2h14.4v11.6H4.8z', 'M8.2 12.2l2.6 2.6 5-5.4'],
    radio: ['M12 3.8a8.2 8.2 0 1 0 0 16.4 8.2 8.2 0 0 0 0-16.4Z', 'M12 8.4a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2Z'],
    toggle: ['M8.4 7.6h7.2a4.4 4.4 0 0 1 0 8.8H8.4a4.4 4.4 0 0 1 0-8.8Z', 'M15.4 9.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z'],
    date: ['M4.6 6.8h14.8v12.6H4.6z', 'M4.6 10.8h14.8', 'M8.4 4.2v3.2', 'M15.6 4.2v3.2'],
    search: ['M10.8 4.4a6.4 6.4 0 1 0 0 12.8 6.4 6.4 0 0 0 0-12.8Z', 'M15.6 15.6 20 20'],
    /* ---- 组件库：容器与内容 ---- */
    card: ['M4.4 5.4h15.2v13.2H4.4z', 'M4.4 9.8h15.2', 'M7.6 13.2h5.4'],
    alert: ['M12 4.2 3.6 19.4h16.8L12 4.2Z', 'M12 9.8v4.2', 'M12 16.4h.01'],
    image: ['M4.4 5.4h15.2v13.2H4.4z', 'M6.4 16.2l4.4-4.6 3 3.2 2.4-2.6 2.4 3.2', 'M9.2 9.4h.01'],
    picture: ['M4.4 5.4h15.2v13.2H4.4z', 'M6.4 16.2l4.4-4.6 3 3.2 2.4-2.6 2.4 3.2'],
    /* ---- 组件库：图形 ---- */
    square: ['M4.6 4.6h14.8v14.8H4.6z'],
    roundedSquare: ['M8.6 4.6h6.8a4 4 0 0 1 4 4v6.8a4 4 0 0 1-4 4H8.6a4 4 0 0 1-4-4V8.6a4 4 0 0 1 4-4Z'],
    circle: ['M12 4.2a7.8 7.8 0 1 0 0 15.6 7.8 7.8 0 0 0 0-15.6Z'],
    line: ['M4.4 19.6 19.6 4.4'],
    arrowRight: ['M4.4 12h14.4', 'M13.4 6.6 19.2 12l-5.8 5.4'],
    /* ---- 组件库：数据与导航 ---- */
    table: ['M4.4 5.4h15.2v13.2H4.4z', 'M4.4 9.8h15.2', 'M4.4 14.6h15.2', 'M9.6 9.8v8.8'],
    pagination: ['M6 6.4v11.2', 'M18 6.4v11.2', 'M10.4 12h.01', 'M13.6 12h.01'],
    tree: ['M6.4 4.4v15.2', 'M6.4 8.6h4.4', 'M6.4 15.4h4.4', 'M14.4 6.6h5.2', 'M14.4 15.4h5.2'],
    tabs: ['M4.4 7.4h15.2v11.2H4.4z', 'M4.4 11.4h15.2', 'M8 7.4v4'],
    dialog: ['M4.4 6.2h15.2v10H9.4l-5 3.4V6.2Z', 'M8.4 9.8h7.2', 'M8.4 12.8h4.4'],
    menu: ['M4.4 7h15.2', 'M4.4 12h15.2', 'M4.4 17h15.2'],
    /* ---- 图层操作 ---- */
    pencil: ['M4.4 19.6h4.2L19.4 8.8a2.9 2.9 0 0 0-4.2-4.2L4.4 15.4v4.2Z'],
    lock: ['M7.4 11.2V8.4a4.6 4.6 0 0 1 9.2 0v2.8', 'M5.6 11.2h12.8v8.6H5.6z'],
    unlock: ['M7.4 11.2V8.4a4.6 4.6 0 0 1 8.7-2.2', 'M5.6 11.2h12.8v8.6H5.6z'],
    eye: ['M2.6 12S6.4 6.2 12 6.2 21.4 12 21.4 12 17.6 17.8 12 17.8 2.6 12 2.6 12Z', 'M12 9.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2Z'],
    eyeOff: ['M4 4l16 16', 'M9.6 6.7A9.9 9.9 0 0 1 12 6.2c5.6 0 9.4 5.8 9.4 5.8a17 17 0 0 1-3.4 4', 'M6.3 8.2A17.4 17.4 0 0 0 2.6 12S6.4 17.8 12 17.8a9.7 9.7 0 0 0 3.3-.6'],
    arrowUp: ['M12 19.4V5', 'M6.2 10.8 12 5l5.8 5.8'],
    arrowDown: ['M12 4.6V19', 'M6.2 13.2 12 19l5.8-5.8'],
    /* ---- 空状态与品牌 ---- */
    brand: ['M4.6 7.4h8.2a1.6 1.6 0 0 1 1.6 1.6v7a1.6 1.6 0 0 1-1.6 1.6H4.6A1.6 1.6 0 0 1 3 16V9a1.6 1.6 0 0 1 1.6-1.6Z', 'M13.8 10.4h4.2a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4h-4.2', 'M16.4 10.4V8a1.4 1.4 0 0 0-1.4-1.4H4.6A1.4 1.4 0 0 0 3.2 8', 'M6.4 13.4h4.4'],
    cursor: ['M6.4 3.6 18 12l-5.2.8 3 5.4-2.6 1.4-3-5.4-3.8 3.6V3.6Z']
  };

  // 需要实心填充的细节（开关旋钮等）。
  var SOLID = {
    toggle: ['M15.4 9.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4Z'],
    radio: ['M12 9.4a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2Z'],
    image: ['M9.2 9.4h.01'],
    picture: []
  };

  function doc() {
    if (typeof document !== 'undefined' && document) return document;
    return null;
  }

  /* 生成一个 SVG 图标元素；name 不存在时回退为圆点，避免布局塌陷。 */
  function create(name, options) {
    var d = doc(), config = options || {};
    if (!d) return null;
    var size = config.size || 16;
    var svg = d.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(config.weight || 1.8));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'pe-icon' + (config.className ? ' ' + config.className : ''));
    var strokes = ICONS[name] || ICONS.circle;
    strokes.forEach(function (pathData) {
      var path = d.createElementNS(NS, 'path');
      path.setAttribute('d', pathData);
      svg.appendChild(path);
    });
    (SOLID[name] || []).forEach(function (pathData) {
      var solid = d.createElementNS(NS, 'path');
      solid.setAttribute('d', pathData);
      solid.setAttribute('fill', 'currentColor');
      solid.setAttribute('stroke', 'none');
      svg.appendChild(solid);
    });
    return svg;
  }

  /* 把占位元素 <span data-pe-icon="name"> 替换为 SVG；幂等，可重复调用。 */
  function mount(scope) {
    var d = doc();
    if (!d) return 0;
    var host = scope || d;
    var nodes = host.querySelectorAll('[data-pe-icon]');
    var count = 0;
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.getAttribute('data-pe-icon-ready') === '1') continue;
      var size = Number(node.getAttribute('data-pe-icon-size')) || 16;
      var weight = Number(node.getAttribute('data-pe-icon-weight')) || 1.8;
      var svg = create(node.getAttribute('data-pe-icon'), { size: size, weight: weight });
      if (!svg) continue;
      node.appendChild(svg);
      node.setAttribute('data-pe-icon-ready', '1');
      count++;
    }
    return count;
  }

  var api = { create: create, mount: mount, names: Object.keys(ICONS) };

  // 页面首次加载时自动替换静态占位；动态渲染的模块自行调用 mount/svg。
  var d = doc();
  if (d) {
    if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', function () { mount(d); });
    else mount(d);
  }
  return api;
});
