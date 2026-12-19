/*
 * 编辑器交互层：作为 webview 的 preload 运行，注入到原型页面里。
 * 它拦截原型自身的点击/键盘交互，提供可视化编辑能力，
 * 并把每一次编辑操作封装成"补丁"发回宿主（editor.js）统一管理。
 */
(function () {
  'use strict';
  var electron = require('electron'), ipcRenderer = electron.ipcRenderer;
  var guestSession = new URLSearchParams(window.location.search).get('peSession') || '';
  // 旧原型被直接加载时，先阻止旧版编辑器运行时注册无法移除的监听器。
  // 新运行时识别只读标记后接管；普通浏览器及未授权的页面不会设置此标记。
  if (guestSession && electron.contextBridge && typeof electron.contextBridge.exposeInMainWorld === 'function') {
    try { electron.contextBridge.exposeInMainWorld('__PE_RUNTIME_READY__', 'pe-editor-preload'); }
    catch (e) { ipcRenderer.sendToHost('pe-log', '旧运行时保护未生效：' + e.message, guestSession); }
  }
  if (window.__PE_INJECT_READY__) return;
  window.__PE_INJECT_READY__ = true;

  var selected = null;      // 当前选中的元素
  var selectedItems = [];  // Shift 多选，selected 始终为当前主元件
  var selectionAnchors = []; // 重绘后只对有自身稳定锚点的元件尝试恢复选择
  var placing = null;       // 放置模式 {html, name}
  var componentDrag = null; // 仅接受宿主事先登记的组件拖拽
  var editing = false;      // 文字编辑中
  var pickingInteractionTarget = false; // 在画布上选择交互目标
  var pickingInteractionType = ''; // 弹窗动作选择组件根节点。
  var drag = null;          // 拖拽/缩放状态
  var snapEnabled = true;   // 拖动时自动对齐参考线
  var suppressDragClick = false; // 拖动结束后的 click 不应改变当前选中项
  var copyPress = null;     // Ctrl + 鼠标左键长按复制状态 {el, sx, sy, timer, clone, base, dx, dy, dragging}
  var COPY_HOLD_MS = 550;   // 长按判定阈值（毫秒）
  var COPY_MOVE_TOLERANCE = 6; // 长按期间允许的鼠标位移（像素）
  var panMode = false;      // 画布平移模式（仅用于屏蔽选中；位移由宿主完成）
  var interactMode = false; // 交互模式：完全不拦截事件，让原型自身脚本照常运行

  function makeSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.hasAttribute('data-pe-insert')) return '[data-pe-insert="' + el.getAttribute('data-pe-insert') + '"]';
    if (el.id) return '#' + cssEscape(el.id);
    if (el === document.body) return 'body';
    var parts = [], cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.body) {
      var p = cur.parentElement;
      if (!p) break;
      var idx = Array.prototype.indexOf.call(p.children, cur) + 1;
      parts.unshift(cur.tagName.toLowerCase() + ':nth-child(' + idx + ')');
      if (p.id) { parts.unshift('#' + cssEscape(p.id)); break; }
      if (p.hasAttribute('data-pe-insert')) { parts.unshift('[data-pe-insert="' + p.getAttribute('data-pe-insert') + '"]'); break; }
      if (p === document.body) { parts.unshift('body'); break; }
      cur = p;
    }
    return parts.join(' > ');
  }

  function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/([^\w-])/g, '\\$1');
  }

  // 图层名称、锁定和隐藏属于编辑器工作区状态，不改写原型元素。
  var layerState = Object.create(null), layerBindings = [], layerRefreshTimer = null;
  var layerGroups = [], layerGroupBindings = [];
  function safeLayerQuery(selector) {
    if (typeof selector !== 'string' || !selector || /[{};\r\n]/.test(selector)) return null;
    try { return document.querySelector(selector); } catch (e) { return null; }
  }
  function isLayerLocked(el) {
    for (var node = el; node && node !== document.documentElement; node = node.parentElement) {
      var state = layerState[makeSelector(node)];
      if (state && state.locked) return true;
    }
    return false;
  }
  function isLayerHidden(el) {
    for (var node = el; node && node !== document.documentElement; node = node.parentElement) {
      var state = layerState[makeSelector(node)];
      if (state && state.hidden) return true;
    }
    return false;
  }
  function applyLayerStyles() {
    var style = document.getElementById('pe-layer-style');
    if (!style) {
      style = document.createElement('style'); style.id = 'pe-layer-style';
      (document.head || document.documentElement).appendChild(style);
    }
    var rules = [];
    Object.keys(layerState).forEach(function (selector) {
      if (layerState[selector].hidden && safeLayerQuery(selector)) rules.push('html.pe-layer-edit ' + selector + ',html.pe-layer-edit ' + selector + ' *{visibility:hidden!important;pointer-events:none!important;}');
    });
    var text = rules.join('\n');
    if (style.textContent !== text) style.textContent = text;
    document.documentElement.classList.toggle('pe-layer-edit', !interactMode);
  }
  function setLayerState(incoming) {
    var next = Object.create(null), bindings = [];
    if (incoming && typeof incoming === 'object') Object.keys(incoming).forEach(function (selector) {
      var el = safeLayerQuery(selector), data = incoming[selector];
      if (!selector || /[{};\r\n]/.test(selector) || !data || typeof data !== 'object' || (el && (!document.body.contains(el) || (typeof el.id === 'string' && el.id.indexOf('pe-') === 0)))) return;
      var value = { name: typeof data.name === 'string' ? data.name.slice(0, 120) : '', locked: !!data.locked, hidden: !!data.hidden };
      if (!value.name && !value.locked && !value.hidden) return;
      next[selector] = value;
      bindings.push({ node: el, selector: selector, value: value });
    });
    layerState = next; layerBindings = bindings;
    applyLayerStyles();
    var remaining = selectedItems.filter(function (item) { return !isLayerLocked(item) && !isLayerHidden(item); });
    if (remaining.length !== selectedItems.length) {
      selectedItems.forEach(function (item) { if (remaining.indexOf(item) < 0) item.classList.remove('pe-multi-selected'); });
      selectedItems = remaining;
      select(remaining[remaining.length - 1] || null, true);
    }
    // 重命名图层时同步刷新面包屑，避免别名停留在旧值。
    if (selected) ipcRenderer.sendToHost('pe-ancestors', { selector: makeSelector(selected), ancestors: selectionAncestors(selected) }, guestSession);
  }
  function reconcileLayerState() {
    var next = Object.create(null), used = new Set(), bindings = [], rebound = false;
    layerBindings.forEach(function (binding) {
      if (!document.body.contains(binding.node)) return;
      var selector = makeSelector(binding.node);
      if (!selector || used.has(binding.node)) return;
      used.add(binding.node); next[selector] = binding.value;
      bindings.push({ node: binding.node, selector: selector, value: binding.value });
    });
    layerBindings.forEach(function (binding) {
      if (document.body.contains(binding.node)) return;
      var node = safeLayerQuery(binding.selector);
      if (!node || !document.body.contains(node) || used.has(node)) {
        if (!Object.prototype.hasOwnProperty.call(next, binding.selector)) {
          next[binding.selector] = binding.value;
          bindings.push({ node: null, selector: binding.selector, value: binding.value });
        }
        return;
      }
      rebound = true;
      used.add(node); next[binding.selector] = binding.value;
      bindings.push({ node: node, selector: binding.selector, value: binding.value });
    });
    var changed = JSON.stringify(layerState) !== JSON.stringify(next);
    layerState = next; layerBindings = bindings;
    if (changed || rebound) {
      applyLayerStyles();
      if (changed) ipcRenderer.sendToHost('pe-layer-state', next, guestSession);
    }
  }
  function emitLayers() {
    var items = [];
    function visit(parent, depth) {
      Array.prototype.forEach.call(parent.children, function (el) {
        if (items.length >= 2000 || /^(SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE)$/.test(el.tagName.toUpperCase()) || /^pe-/.test(typeof el.id === 'string' ? el.id : '')) return;
        var selector = makeSelector(el), data = layerState[selector] || {};
        items.push({ selector: selector, depth: depth, label: hint(el), name: data.name || '', locked: !!data.locked, hidden: !!data.hidden, selected: selectedItems.indexOf(el) !== -1 });
        visit(el, depth + 1);
      });
    }
    if (document.body) visit(document.body, 0);
    ipcRenderer.sendToHost('pe-layers', items, guestSession);
  }
  function setLayerGroups(incoming) {
    layerGroups = []; layerGroupBindings = [];
    if (!Array.isArray(incoming)) return;
    incoming.slice(0, 200).forEach(function (group) {
      if (!group || typeof group.id !== 'string' || !Array.isArray(group.members)) return;
      var members = group.members.filter(function (s, i, a) { return typeof s === 'string' && s && !/[{};\r\n]/.test(s) && a.indexOf(s) === i; }).slice(0, 200);
      if (members.length < 2) return;
      var normalized = { id: group.id.slice(0, 80), name: typeof group.name === 'string' ? group.name.slice(0, 120) : '', members: members, invalid: !!group.invalid };
      var nodes = members.map(safeLayerQuery);
      var ready = !normalized.invalid && nodes.every(function (node, i) { return node && document.body.contains(node) && nodes.indexOf(node) === i; });
      layerGroups.push(normalized);
      layerGroupBindings.push({ id: normalized.id, members: members.map(function (selector, i) { return { selector: selector, node: ready ? nodes[i] : null }; }) });
    });
  }
  function reconcileLayerGroups() {
    var changed = false;
    layerGroups = layerGroups.map(function (group, index) {
      var binding = layerGroupBindings[index], invalid = group.invalid;
      if (invalid) return group;
      var alive = binding.members.filter(function (member) { return document.body.contains(member.node); }).length;
      if (alive && alive !== binding.members.length) {
        // 局部删除或替换无法安全判断成员身份，必须由用户重新分组。
        invalid = true; changed = true;
      } else if (!alive) {
        var candidates = binding.members.map(function (member) { return safeLayerQuery(member.selector); });
        if (candidates.every(function (node, i) { return node && document.body.contains(node) && candidates.indexOf(node) === i; })) {
          binding.members.forEach(function (member, i) { member.node = candidates[i]; });
        }
      }
      var members = binding.members.map(function (member) {
        if (document.body.contains(member.node)) {
          var selector = makeSelector(member.node);
          if (selector !== member.selector) { member.selector = selector; changed = true; }
        }
        return member.selector;
      });
      return { id: group.id, name: group.name, members: members, invalid: invalid };
    });
    if (changed) ipcRenderer.sendToHost('pe-layer-groups', layerGroups, guestSession);
  }
  function scheduleLayers() {
    if (layerRefreshTimer) clearTimeout(layerRefreshTimer);
    layerRefreshTimer = setTimeout(function () { layerRefreshTimer = null; reconcileLayerState(); reconcileLayerGroups(); emitLayers(); }, 100);
  }

  function hint(el) {
    var t = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    var c = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
    return '<' + el.tagName.toLowerCase() + (c ? '.' + c : '') + '>' + (t ? ' “' + t + '”' : '');
  }

  // 撤销数据只保留在当前 webview 会话中，不随补丁发送或保存。
  var historyRecords = Object.create(null), historyObserver = null, historyMutations = [], historyForeignMutations = [], historyExtras = new WeakMap();
  function beginHistory() {
    if (historyObserver) historyObserver.disconnect();
    historyMutations = [];
    historyForeignMutations = [];
    historyExtras = new WeakMap();
    // 未在编辑动作同步执行期间收集到的变更可能来自原型自身脚本。
    historyObserver = new MutationObserver(function (records) { historyForeignMutations.push.apply(historyForeignMutations, records); });
    historyObserver.observe(document.body, { subtree: true, attributes: true, attributeOldValue: true,
      characterData: true, characterDataOldValue: true, childList: true });
    var observer = historyObserver;
    setTimeout(function () {
      // 无补丁产生的取消操作不应长时间监听原型页面。
      if (historyObserver === observer && !drag && !(copyPress && copyPress.dragging)) {
        observer.disconnect(); historyObserver = null; historyMutations = []; historyForeignMutations = [];
      }
    }, 0);
  }
  function oldAttribute(node, name, records) {
    for (var i = 0; i < records.length; i++) {
      if (records[i].type === 'attributes' && records[i].target === node && records[i].attributeName === name) return records[i].oldValue;
    }
    return node.getAttribute(name);
  }
  function styleValues(css, properties) {
    var probe = document.createElement('div');
    if (css != null) probe.setAttribute('style', css);
    var out = {};
    properties.forEach(function (name) { out[name] = { value: probe.style.getPropertyValue(name), priority: probe.style.getPropertyPriority(name) }; });
    return out;
  }
  function priorChildren(parent, records) {
    var children = Array.prototype.slice.call(parent.childNodes);
    for (var i = records.length - 1; i >= 0; i--) {
      var record = records[i];
      if (record.type !== 'childList' || record.target !== parent) continue;
      Array.prototype.forEach.call(record.addedNodes, function (node) {
        var index = children.indexOf(node); if (index >= 0) children.splice(index, 1);
      });
      var index = record.nextSibling ? children.indexOf(record.nextSibling) : children.length;
      if (index < 0) return null;
      children.splice.apply(children, [index, 0].concat(Array.prototype.slice.call(record.removedNodes)));
    }
    return children;
  }
  function captureHistory(patch) {
    if (!historyObserver || !patch.id) return;
    historyMutations.push.apply(historyMutations, historyObserver.takeRecords());
    historyObserver.disconnect(); historyObserver = null;
    var entries = [], ok = true;
    function capture(p) {
      if (!p || !ok) { ok = false; return; }
      if (p.type === 'batch') { if (!Array.isArray(p.patches)) { ok = false; return; } p.patches.forEach(capture); return; }
      var node;
      try { node = document.querySelector(p.type === 'insert' || p.type === 'reorder' || p.type === 'reorder-edge' ? p.parentSelector : p.selector); }
      catch (e) { ok = false; return; }
      if (!node) { ok = false; return; }
      if (historyForeignMutations.some(function (record) { return record.target === node || node.contains(record.target); })) { ok = false; return; }
      if (p.type === 'style' || p.type === 'delete') {
        var properties = p.type === 'delete' ? ['display'] : Object.keys(p.css || {});
        if (!properties.length) { ok = false; return; }
        var beforeStyle = oldAttribute(node, 'style', historyMutations), afterStyle = node.getAttribute('style');
        entries.push({ type: 'style', node: node, selector: p.selector, properties: properties,
          before: styleValues(beforeStyle, properties), after: styleValues(afterStyle, properties),
          beforeStyle: beforeStyle, afterStyle: afterStyle });
      } else if (p.type === 'attr' || p.type === 'interaction') {
        var name = p.type === 'interaction' ? 'data-pe-interaction' : p.name;
        entries.push({ type: 'attr', node: node, selector: p.selector, name: name,
          before: oldAttribute(node, name, historyMutations), after: node.getAttribute(name),
          beforeChecked: name === 'checked' ? historyExtras.get(node) : undefined,
          afterChecked: name === 'checked' ? node.checked : undefined });
        if (name === 'checked' && typeof historyExtras.get(node) !== 'boolean') ok = false;
      } else if (p.type === 'text' || p.type === 'options' || p.type === 'insert' || p.type === 'reorder' || p.type === 'reorder-edge') {
        var before = priorChildren(node, historyMutations);
        if (!before) { ok = false; return; }
        var after = Array.prototype.slice.call(node.childNodes), texts = [];
        if (p.type === 'text') {
          before.concat(after).forEach(function (child) {
            if (child.nodeType !== 3 || texts.some(function (item) { return item.node === child; })) return;
            var old = child.nodeValue;
            for (var i = 0; i < historyMutations.length; i++) if (historyMutations[i].type === 'characterData' && historyMutations[i].target === child) { old = historyMutations[i].oldValue; break; }
            texts.push({ node: child, before: old, after: child.nodeValue });
          });
        }
        if (!entries.some(function (entry) { return entry.type === 'children' && entry.node === node; })) {
          entries.push({ type: 'children', node: node, selector: p.type === 'text' || p.type === 'options' ? p.selector : p.parentSelector,
            before: before, after: after, texts: texts,
            beforeSelected: p.type === 'options' ? historyExtras.get(node) : undefined,
            afterSelected: p.type === 'options' ? Array.prototype.map.call(node.options, function (option) { return option.selected; }) : undefined });
          if (p.type === 'options' && !Array.isArray(historyExtras.get(node))) ok = false;
        }
      } else ok = false;
    }
    capture(patch);
    if (ok && entries.length) historyRecords[patch.id] = entries;
    historyMutations = [];
  }
  function historyNodeValid(entry) {
    try { return document.querySelector(entry.selector) === entry.node && document.body.contains(entry.node); } catch (e) { return false; }
  }
  function setHistoryEntry(entry, side) {
    if (entry.type === 'style') {
      var current = entry.node.getAttribute('style'), opposite = side === 'before' ? 'after' : 'before';
      if (current === entry[opposite + 'Style']) {
        // 完整恢复声明顺序，以及 style 属性缺失和为空的区别。
        if (current !== entry[side + 'Style']) {
          if (entry[side + 'Style'] == null) entry.node.removeAttribute('style');
          else entry.node.setAttribute('style', entry[side + 'Style']);
        }
      } else {
        // 原型脚本可能改了其他内联样式，只还原本次补丁涉及的属性。
        entry.properties.forEach(function (key) {
          var value = entry[side][key];
          if (value.value) entry.node.style.setProperty(key, value.value, value.priority);
          else entry.node.style.removeProperty(key);
        });
      }
    } else if (entry.type === 'attr') {
      if (entry[side] == null) entry.node.removeAttribute(entry.name); else entry.node.setAttribute(entry.name, entry[side]);
      if (entry.name === 'checked' && 'checked' in entry.node) entry.node.checked = entry[side + 'Checked'];
    } else {
      // 文字编辑通常只改文本节点，保持已有子元件附着以保留焦点和交互状态。
      var wanted = entry[side];
      Array.prototype.slice.call(entry.node.childNodes).forEach(function (node) {
        if (wanted.indexOf(node) < 0) entry.node.removeChild(node);
      });
      var next = null;
      for (var i = wanted.length - 1; i >= 0; i--) {
        var child = wanted[i];
        if (child.parentNode !== entry.node || child.nextSibling !== next) entry.node.insertBefore(child, next);
        next = child;
      }
      entry.texts.forEach(function (text) { text.node.nodeValue = text[side]; });
      if (entry[side + 'Selected']) entry[side + 'Selected'].forEach(function (selected, i) { entry.node.options[i].selected = selected; });
    }
  }
  function applyHistory(cmd) {
    var ids = Array.isArray(cmd.ids) ? cmd.ids.slice() : [];
    if (cmd.direction !== 'undo' && cmd.direction !== 'redo') return false;
    if (cmd.direction === 'undo') ids.reverse();
    if (!ids.length || ids.some(function (id) { return !historyRecords[id]; })) return false;
    var from = cmd.direction === 'undo' ? 'after' : 'before';
    var to = cmd.direction === 'undo' ? 'before' : 'after';
    var applied = [], operations = [], virtual = new WeakMap(), virtualText = new WeakMap();
    function simulated(entry) {
      var node = entry.node, state = virtual.get(node);
      if (!state) { state = { styles: Object.create(null), attrs: Object.create(null) }; virtual.set(node, state); }
      if (!historyNodeValid(entry)) return false;
      if (entry.type === 'style') return entry.properties.every(function (key) {
        var current = state.styles[key] || { value: node.style.getPropertyValue(key), priority: node.style.getPropertyPriority(key) };
        if (current.value !== entry[from][key].value || current.priority !== entry[from][key].priority) return false;
        state.styles[key] = entry[to][key]; return true;
      });
      if (entry.type === 'attr') {
        var current = Object.prototype.hasOwnProperty.call(state.attrs, entry.name) ? state.attrs[entry.name] : node.getAttribute(entry.name);
        if (current !== entry[from]) return false;
        if (entry.name === 'checked') {
          var checked = Object.prototype.hasOwnProperty.call(state, 'checked') ? state.checked : node.checked;
          if (checked !== entry[from + 'Checked']) return false;
          state.checked = entry[to + 'Checked'];
        }
        state.attrs[entry.name] = entry[to]; return true;
      }
      var children = state.children || Array.prototype.slice.call(node.childNodes);
      if (children.length !== entry[from].length || !entry[from].every(function (child, i) { return children[i] === child; })) return false;
      if (!entry.texts.every(function (text) { return (virtualText.has(text.node) ? virtualText.get(text.node) : text.node.nodeValue) === text[from]; })) return false;
      if (entry[from + 'Selected']) {
        var selected = state.selected || Array.prototype.map.call(node.options, function (option) { return option.selected; });
        if (!entry[from + 'Selected'].every(function (value, i) { return selected[i] === value; })) return false;
        state.selected = entry[to + 'Selected'];
      }
      state.children = entry[to];
      entry.texts.forEach(function (text) { virtualText.set(text.node, text[to]); });
      return true;
    }
    // 先模拟整步全部前置条件，避免 batch 中途失败造成可见的部分变更。
    for (var i = 0; i < ids.length; i++) {
      var entries = historyRecords[ids[i]].slice();
      if (cmd.direction === 'undo') entries.reverse();
      for (var j = 0; j < entries.length; j++) {
        if (!simulated(entries[j])) return false;
        operations.push(entries[j]);
      }
    }
    try {
      operations.forEach(function (entry) { setHistoryEntry(entry, to); applied.push(entry); });
      if (selected && !document.body.contains(selected)) select(null);
      else if (selected) select(selected, true);
      else refreshOverlay();
      return true;
    } catch (e) {
      applied.reverse().forEach(function (entry) { setHistoryEntry(entry, from); });
      return false;
    }
  }
  // ---------- AI 助手：上下文与待确认预览 ----------
  var AI_STYLE_KEYS = ['display', 'position', 'width', 'height', 'margin', 'padding', 'gap', 'font-family', 'font-size',
    'font-weight', 'line-height', 'color', 'background-color', 'border', 'border-radius', 'box-shadow', 'opacity'];
  var AI_MAX_REFS = 60, AI_MAX_HTML = 8000, AI_MAX_OUTLINE = 80;
  function aiSlice(list) { return Array.prototype.slice.call(list || []); }
  function aiQuery(selector) {
    try { var list = document.querySelectorAll(selector); return list.length === 1 ? list[0] : null; } catch (e) { return null; }
  }
  // 清洗副本：去掉脚本、编辑器 class 和 data-pe-*（data-pe-insert 保留，用于定位插入元件）。
  function aiCleanClone(root) {
    aiSlice(root.querySelectorAll('script, style, #pe-overlay, #pe-guides, #pe-editbox')).forEach(function (node) { node.remove(); });
    [root].concat(aiSlice(root.querySelectorAll('*'))).forEach(function (el) {
      aiSlice(el.classList).forEach(function (name) { if (name.indexOf('pe-') === 0) el.classList.remove(name); });
      if (el.hasAttribute('class') && !el.getAttribute('class').trim()) el.removeAttribute('class');
      aiSlice(el.attributes).forEach(function (attr) {
        if (attr.name.indexOf('data-pe-') === 0 && attr.name !== 'data-pe-insert') el.removeAttribute(attr.name);
      });
    });
  }
  function aiOutline(node, depth, lines) {
    aiSlice(node.children).forEach(function (child) {
      if (lines.length >= AI_MAX_OUTLINE || /^(SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE)$/.test(child.tagName) || /^pe-/.test(child.id || '')) return;
      var cls = typeof child.className === 'string' ? child.className.split(/\s+/).filter(function (c) { return c && c.indexOf('pe-') !== 0; }).slice(0, 2).join('.') : '';
      var own = aiSlice(child.childNodes).filter(function (n) { return n.nodeType === 3; }).map(function (n) { return n.nodeValue; })
        .join(' ').replace(/\s+/g, ' ').trim().slice(0, 40);
      lines.push(new Array(depth + 1).join('  ') + child.tagName.toLowerCase() + (child.id ? '#' + child.id : '') + (cls ? '.' + cls : '') + (own ? ' 「' + own + '」' : ''));
      if (depth < 2) aiOutline(child, depth + 1, lines);
    });
  }
  function aiCssVariables() {
    var vars = {};
    aiSlice(document.styleSheets).forEach(function (sheet) {
      var rules;
      try { rules = sheet.cssRules; } catch (e) { return; }
      aiSlice(rules).forEach(function (rule) {
        if (!rule.style || !/(^|,)\s*:root\s*(,|$)/.test(rule.selectorText || '')) return;
        for (var i = 0; i < rule.style.length && Object.keys(vars).length < 40; i++) {
          var name = rule.style[i];
          if (name.indexOf('--') === 0) vars[name] = rule.style.getPropertyValue(name).trim();
        }
      });
    });
    return vars;
  }
  function collectAiContext(cmd) {
    // 未选中元件时 selectors 为空数组：仍然返回页面大纲供对话，不读取任何选中元件。
    var selectors = Array.isArray(cmd.selectors) ? cmd.selectors.filter(function (item) { return typeof item === 'string' && item; }) : [];
    if (!selectors.length && typeof cmd.selector === 'string' && cmd.selector) selectors = [cmd.selector];
    var refs = {}, count = 0, selected = [];
    for (var i = 0; i < selectors.length; i++) {
      var target = aiQuery(selectors[i]);
      if (!target || !document.body.contains(target)) return { ok: false, error: '所选元件已失效，请重新选择' };
      // 原件与副本的后代顺序一致，按位置把 ref 写到副本上，不改动原型 DOM。
      var clone = target.cloneNode(true);
      var originals = [target].concat(aiSlice(target.querySelectorAll('*'))), copies = [clone].concat(aiSlice(clone.querySelectorAll('*')));
      for (var j = 0; j < originals.length && (count < AI_MAX_REFS || j === 0); j++) {
        var ref = 'r' + (++count);
        refs[ref] = makeSelector(originals[j]);
        copies[j].setAttribute('data-ref', ref);
      }
      aiCleanClone(clone);
      var html = clone.outerHTML;
      if (html.length > AI_MAX_HTML) html = html.slice(0, AI_MAX_HTML) + '<!-- 已截断 -->';
      var computed = window.getComputedStyle(target), styles = {};
      AI_STYLE_KEYS.forEach(function (key) { styles[key] = computed.getPropertyValue(key); });
      selected.push({ ref: clone.getAttribute('data-ref'), html: html, styles: styles,
        ancestors: selectionAncestors(target).map(function (item) { return item.label; }) });
    }
    var outline = [];
    // scope 为 selected 时只带所选元件，不再附带整页大纲；没有选中元件时始终带大纲。
    if (cmd.scope !== 'selected' || !selectors.length) aiOutline(document.body, 0, outline);
    var theme = null;
    try { theme = readPrototypeTheme(); } catch (e) { theme = null; }
    return { ok: true, refs: refs, context: { title: document.title || '', selected: selected, outline: outline, cssVariables: aiCssVariables(), theme: theme } };
  }
  // 返回空字符串表示已应用；先校验再改动，失败的补丁不留下半截修改。
  function applyAiPatch(p) {
    var el = p && p.selector ? aiQuery(p.selector) : null;
    if (!el || !document.body.contains(el)) return '目标元件不存在或不唯一';
    if (typeof isLayerLocked === 'function' && isLayerLocked(el)) return '目标元件已锁定';
    try {
      if (p.type === 'text') { if (typeof p.value !== 'string') return '文字无效'; setDirectText(el, p.value); return ''; }
      if (p.type === 'style') {
        var keys = Object.keys(p.css || {});
        if (!keys.length) return '样式为空';
        var probe = document.createElement('div');
        for (var i = 0; i < keys.length; i++) {
          var value = p.css[keys[i]];
          if (value == null || value === '' || keys[i].indexOf('--') === 0) continue;
          probe.style.setProperty(keys[i], value, 'important');
          if (!probe.style.getPropertyValue(keys[i])) return '样式值无效：' + keys[i];
        }
        keys.forEach(function (k) {
          if (p.css[k] == null || p.css[k] === '') el.style.removeProperty(k);
          else el.style.setProperty(k, p.css[k], 'important');
        });
        return '';
      }
      if (p.type === 'attr') {
        if (typeof p.name !== 'string' || /^on/i.test(p.name)) return '属性无效';
        if (p.value == null) el.removeAttribute(p.name); else el.setAttribute(p.name, String(p.value));
        return '';
      }
      if (p.type === 'delete') { el.style.setProperty('display', 'none', 'important'); return ''; }
      if (p.type === 'interaction') {
        if (!p.action || !validInteraction(p.action)) return '交互目标或链接无效';
        el.setAttribute('data-pe-interaction', JSON.stringify(p.action));
        return '';
      }
    } catch (e) { return '应用失败：' + (e && e.message || e); }
    return '不支持的修改类型';
  }
  function previewAiPatches(cmd) {
    var results = [], applied = [];
    beginHistory();
    (Array.isArray(cmd.patches) ? cmd.patches : []).forEach(function (patch, index) {
      var reason = patch && typeof patch === 'object' ? applyAiPatch(patch) : '补丁格式无效';
      results.push({ index: index, ok: !reason, reason: reason });
      if (!reason) applied.push(patch);
    });
    var undoable = false;
    if (applied.length && typeof cmd.previewId === 'string' && cmd.previewId) {
      captureHistory({ id: cmd.previewId, type: 'batch', patches: applied });
      undoable = !!historyRecords[cmd.previewId];
    } else if (historyObserver) { historyObserver.disconnect(); historyObserver = null; }
    refreshOverlay();
    return { ok: true, results: results, undoable: undoable };
  }
  var nudgeGroup = '', nudgeTime = 0, nudgeKey = '';
  function emit(patch) {
    if (patch.liveGroup !== nudgeGroup) { nudgeGroup = ''; nudgeTime = 0; nudgeKey = ''; }
    captureHistory(patch);
    ipcRenderer.sendToHost('pe-patch', patch, guestSession);
  }
  function emitSelection(info) {
    ipcRenderer.sendToHost('pe-select', info, guestSession);
  }
  function emitLog(msg) {
    ipcRenderer.sendToHost('pe-log', msg, guestSession);
  }

  // ---------- 选中覆盖层 ----------
  var overlay = null;
  function buildOverlay() {
    overlay = document.createElement('div');
    overlay.id = 'pe-overlay';
    overlay.innerHTML =
      '<i class="pe-h pe-nw" data-h="nw"></i><i class="pe-h pe-ne" data-h="ne"></i>' +
      '<i class="pe-h pe-sw" data-h="sw"></i><i class="pe-h pe-se" data-h="se"></i>' +
      '<i class="pe-h pe-n" data-h="n"></i><i class="pe-h pe-s" data-h="s"></i>' +
      '<i class="pe-h pe-w" data-h="w"></i><i class="pe-h pe-e" data-h="e"></i>' +
      '<span id="pe-size-label" style="display:none;position:absolute;left:0;top:100%;margin-top:7px;padding:2px 5px;white-space:nowrap;background:#2563a8;color:white;font:11px sans-serif;pointer-events:none;"></span>';
    document.body.appendChild(overlay);
  }

  function addUIStyle() {
    var css = '' +
      '#pe-overlay{position:fixed;z-index:2147483000;pointer-events:none;display:none;' +
      'box-shadow:0 0 0 2px #2f6fed,0 0 0 5px rgba(47,111,237,.18);transition:none;}' +
      '#pe-overlay .pe-h{position:absolute;width:9px;height:9px;background:#fff;border:2px solid #2f6fed;' +
      'border-radius:2px;pointer-events:auto;}' +
      '#pe-overlay .pe-nw{top:-5px;left:-5px;cursor:nwse-resize;}#pe-overlay .pe-ne{top:-5px;right:-5px;cursor:nesw-resize;}' +
      '#pe-overlay .pe-sw{bottom:-5px;left:-5px;cursor:nesw-resize;}#pe-overlay .pe-se{bottom:-5px;right:-5px;cursor:nwse-resize;}' +
      '#pe-overlay .pe-n{top:-5px;left:50%;margin-left:-5px;cursor:ns-resize;}#pe-overlay .pe-s{bottom:-5px;left:50%;margin-left:-5px;cursor:ns-resize;}' +
      '#pe-overlay .pe-w{left:-5px;top:50%;margin-top:-5px;cursor:ew-resize;}#pe-overlay .pe-e{right:-5px;top:50%;margin-top:-5px;cursor:ew-resize;}' +
      '#pe-editbox{position:fixed;z-index:2147483001;display:none;min-width:180px;' +
      'border:2px solid #2f6fed;border-radius:4px;padding:6px;font:13px/1.5 sans-serif;background:#fff;color:#1f2430;' +
      'box-shadow:0 6px 22px rgba(20,30,60,.22);}' +
      '#pe-editbox textarea{width:100%;min-height:52px;border:0;outline:0;resize:both;font:inherit;color:inherit;background:transparent;}' +
      '#pe-editbox .pe-actions{text-align:right;margin-top:4px;}' +
      '#pe-editbox button{font:11px sans-serif;padding:3px 9px;border:1px solid #c8cfdb;border-radius:4px;background:#fff;cursor:pointer;}' +
      '#pe-editbox button.ok{background:#2f6fed;border-color:#2f6fed;color:#fff;}' +
      '.pe-hover{outline:2px dashed #7aa2ff !important;outline-offset:1px;}' +
      '.pe-multi-selected{outline:2px solid #2f6fed !important;outline-offset:2px;}' +
      '.pe-copying{outline:2px dashed #f59e0b !important;outline-offset:3px;}' +
      'html.pe-placing,html.pe-placing *{cursor:crosshair !important;}' +
      'html.pe-pan,html.pe-pan *{cursor:grab !important;}';
    var s = document.createElement('style');
    s.id = 'pe-inject-ui';
    s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  }

  function refreshOverlay() {
    if (!selected || !overlay) { if (overlay) overlay.style.display = 'none'; return; }
    if (!document.body.contains(selected)) { overlay.style.display = 'none'; return; }
    var r = selected.getBoundingClientRect();
    overlay.style.display = 'block';
    overlay.style.left = r.left + 'px';
    overlay.style.top = r.top + 'px';
    overlay.style.width = r.width + 'px';
    overlay.style.height = r.height + 'px';
  }

  // 面板使用 offsetParent 内容坐标，滚动和边框不应改变显示的位置。
  function renderedPosition(el, cachedMatrix) {
    var rect = el.getBoundingClientRect(), parent = el.offsetParent;
    if (!parent) return { x: rect.left + (window.scrollX || 0), y: rect.top + (window.scrollY || 0) };
    var parentRect = parent.getBoundingClientRect(), matrix = cachedMatrix || viewportToParentMatrix(el, parent);
    if (!matrix.valid) return null;
    var dx = rect.left - parentRect.left, dy = rect.top - parentRect.top;
    var x = matrix.a * dx + matrix.c * dy, y = matrix.b * dx + matrix.d * dy;
    if (Math.abs(matrix.b) > 1e-8 || Math.abs(matrix.c) > 1e-8 || matrix.a < 0 || matrix.d < 0) {
      // 旋转、倾斜或翻转后，视口包围盒的左上角可能并非元素原来的左上角。
      var parentForward = invertMatrix(matrix);
      var elementForward = invertMatrix(viewportToParentMatrix(el, el));
      if (!elementForward) return null;
      var parentCorner = boxCorner(parent, parentForward);
      var elementCorner = boxCorner(el, elementForward);
      dx += parentCorner.x - elementCorner.x;
      dy += parentCorner.y - elementCorner.y;
      var localCorner = boxCorner(el, {
        a: matrix.a * elementForward.a + matrix.c * elementForward.b,
        b: matrix.b * elementForward.a + matrix.d * elementForward.b,
        c: matrix.a * elementForward.c + matrix.c * elementForward.d,
        d: matrix.b * elementForward.c + matrix.d * elementForward.d
      });
      x = matrix.a * dx + matrix.c * dy + localCorner.x;
      y = matrix.b * dx + matrix.d * dy + localCorner.y;
    }
    return { x: x - parent.clientLeft + parent.scrollLeft, y: y - parent.clientTop + parent.scrollTop };
  }
  function invertMatrix(matrix) {
    if (!matrix.valid) return null;
    var det = matrix.a * matrix.d - matrix.b * matrix.c;
    return { a: matrix.d / det, b: -matrix.b / det, c: -matrix.c / det, d: matrix.a / det };
  }
  function boxCorner(el, matrix) {
    var w = el.offsetWidth, h = el.offsetHeight;
    if (!Number.isFinite(w) || !Number.isFinite(h)) {
      var box = el.getBBox && el.getBBox();
      w = box ? box.width : 0;
      h = box ? box.height : 0;
    }
    return { x: Math.min(0, matrix.a * w) + Math.min(0, matrix.c * h),
      y: Math.min(0, matrix.b * w) + Math.min(0, matrix.d * h) };
  }
  // 拖拽预览期间选中元件与祖先变换都不变，调用方传入拖拽开始时缓存的 selector/matrix，避免每次移动都重算选择器和矩阵。
  function notifyPosition(selector, cachedMatrix) {
    if (!selected || !document.body.contains(selected)) return;
    if (typeof selector !== 'string') { selector = null; cachedMatrix = null; }
    var position = renderedPosition(selected, cachedMatrix);
    if (position) ipcRenderer.sendToHost('pe-position', { selector: selector || makeSelector(selected), x: position.x, y: position.y }, guestSession);
  }

  function canEditComponentOptions(el) {
    return el.getAttribute('data-pe-kind') === 'select' &&
      Array.prototype.every.call(el.children, function (child) {
        return child.tagName.toLowerCase() === 'option' && child.children.length === 0 &&
          Array.prototype.every.call(child.attributes, function (a) { return ['value', 'selected', 'disabled'].indexOf(a.name) !== -1; });
      });
  }

  function describeComponent(el, cs) {
    var tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || 'text').toLowerCase();
    var kind = el.getAttribute('data-pe-kind') || (tag === 'img' ? 'image' : tag === 'select' ? 'select' : tag === 'textarea' ? 'input' : tag === 'input' ? (type === 'checkbox' || type === 'radio' ? 'choice' : 'input') : '');
    if (!kind) return null;
    var result = { kind: kind, placeholder: el.getAttribute('placeholder') || '', disabled: el.hasAttribute('disabled'), checked: !!el.checked,
      borderWidth: cs.borderTopWidth || '', borderStyle: cs.borderTopStyle || 'none', borderColor: cs.borderTopColor || '', borderRadius: cs.borderTopLeftRadius || '' };
    if (kind === 'select') {
      result.optionsEditable = canEditComponentOptions(el);
      result.options = Array.prototype.map.call(el.options, function (o) { return { label: o.textContent, value: o.value, disabled: o.disabled, selected: o.defaultSelected }; });
    }
    return result;
  }

  function isReplacedElement(el) {
    return /^(IMG|INPUT|TEXTAREA|SELECT|VIDEO|CANVAS|IFRAME|OBJECT|EMBED)$/.test(el.tagName);
  }

  function readInteraction(el) {
    try { return JSON.parse(el.getAttribute('data-pe-interaction') || 'null'); } catch (e) { return null; }
  }

  function safeInteractionLink(value) {
    if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f\\]/.test(value)) return false;
    value = value.trim();
    if (value.indexOf('//') === 0) return false;
    var scheme = value.match(/^([a-z][a-z0-9+.-]*):/i);
    if (scheme && !/^https?$/i.test(scheme[1])) return false;
    try { new URL(value, window.location.href); return true; } catch (e) { return false; }
  }

  // 在画布侧再次校验每个动作，避免无效链接或目标进入补丁。
  function validInteractionAction(action) {
    if (!action || ['navigate', 'show', 'hide', 'toggle', 'text', 'delay', 'dialog-open', 'dialog-close'].indexOf(action.type) < 0) return false;
    if (action.type === 'navigate') return safeInteractionLink(action.value);
    if (action.type === 'delay') return Number.isInteger(action.ms) && action.ms >= 0 && action.ms <= 2147483647;
    try {
      var matches = document.querySelectorAll(action.target || '');
      if (matches.length !== 1 || matches[0].closest('#pe-overlay, #pe-guides, #pe-editbox')) return false;
      if (action.type === 'dialog-open' || action.type === 'dialog-close') {
        return matches[0].getAttribute('data-pe-widget') === 'dialog' && matches[0].getAttribute('data-pe-kind') === 'dialog' && !!matches[0].querySelector('[data-pe-dialog]');
      }
      return true;
    } catch (e) { return false; }
  }
  function validInteraction(action) {
    if (action === null) return true;
    if (!action || typeof action !== 'object') return false;
    if (!Array.isArray(action.interactions)) return validInteractionAction(action);
    return action.interactions.length > 0 && action.interactions.every(function (item) {
      return item && ['click', 'mouseenter', 'mouseleave'].indexOf(item.trigger) >= 0 &&
        Array.isArray(item.actions) && item.actions.length > 0 && item.actions.every(validInteractionAction);
    });
  }

  // 点击弹窗的内部控件时，交互目标应是所属弹窗组件。
  function resolveInteractionTarget(target) {
    if (!target || !target.closest) return null;
    if (pickingInteractionType === 'dialog-open' || pickingInteractionType === 'dialog-close') {
      var dialog = target.closest('[data-pe-widget="dialog"][data-pe-kind="dialog"]');
      if (!dialog) ipcRenderer.sendToHost('pe-status', '请选择弹窗组件', guestSession);
      return dialog;
    }
    return target;
  }

  // 面包屑仅展示可见、可操作的原型元素，选择器仍用于精确定位。
  function isSelectable(el) {
    if (!el || el.nodeType !== 1 || !document.body.contains(el) || el === document.documentElement) return false;
    if (/^(SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE)$/.test(el.tagName) || (typeof el.id === 'string' && /^pe-/.test(el.id))) return false;
    if (isLayerLocked(el) || isLayerHidden(el)) return false;
    var style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }
  function selectionAncestors(el) {
    var result = [];
    for (var node = el; node && node.nodeType === 1; node = node.parentElement) {
      if (isSelectable(node)) {
        var selector = makeSelector(node), alias = layerState[selector] && layerState[selector].name;
        var cls = typeof node.className === 'string' ? node.className.trim().split(/\s+/).filter(function (c) { return c && c.indexOf('pe-') !== 0; })[0] : '';
        var text = (node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 18);
        var label = alias || node.tagName.toLowerCase() + (node.id ? '#' + node.id : cls ? '.' + cls : '') + (text ? ' · ' + text : '');
        result.unshift({ selector: selector, label: label });
      }
      if (node === document.body) break;
    }
    return result;
  }
  function selectParent() {
    if (!selected) return;
    var parent = selected.parentElement;
    while (parent && parent !== document.documentElement && !isSelectable(parent)) parent = parent.parentElement;
    if (parent && parent !== document.documentElement) select(parent);
  }
  function selectChild() {
    if (!selected) return;
    var child = Array.prototype.find.call(selected.children, isSelectable);
    if (child) select(child);
  }

  function select(el, keepMulti) {
    if (editing) return;
    if (selected !== el) { nudgeGroup = ''; nudgeTime = 0; nudgeKey = ''; }
    if (selected && selected !== el) selected.classList.remove('pe-hover');
    if (!keepMulti) {
      selectedItems.forEach(function (item) { item.classList.remove('pe-multi-selected'); });
      selectedItems = el ? [el] : [];
    }
    selectedItems.forEach(function (item) { item.classList.toggle('pe-multi-selected', selectedItems.length > 1); });
    selected = el;
    selectionAnchors = selectedItems.map(function (item) {
      return { selector: makeSelector(item), tag: item.tagName, stable: !!(item.id || item.hasAttribute('data-pe-insert')) };
    });
    if (el && overlay) {
      refreshOverlay();
      var cs = window.getComputedStyle(el);
      var appearance = {};
      ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
        'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border-top-left-radius',
        'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
        'border-style', 'border-color', 'box-shadow', 'rotate', 'background-color', 'color',
        'font-family', 'font-size', 'font-weight', 'font-style', 'text-align'].forEach(function (property) {
        appearance[property] = cs.getPropertyValue(property) || '';
      });
      emitSelection({
        selector: makeSelector(el), hint: hint(el), tag: el.tagName.toLowerCase(),
        ancestors: selectionAncestors(el),
        selectionCount: selectedItems.length, selectors: selectedItems.map(makeSelector),
        text: directText(el),
        backgroundColor: cs.backgroundColor,
        appearance: appearance,
        imageSrc: el.tagName.toLowerCase() === 'img' ? (el.getAttribute('src') || '') : '',
        interaction: readInteraction(el),
        component: describeComponent(el, cs),
        position: renderedPosition(el),
        // 普通行内元素不接受 width/height；替换元素仍可设置尺寸。
        sizeEditable: cs.display !== 'inline' || isReplacedElement(el),
        font: {
          family: cs.fontFamily, size: cs.fontSize, weight: cs.fontWeight,
          style: cs.fontStyle, decoration: cs.textDecorationLine || cs.textDecoration,
          color: cs.color, align: cs.textAlign
        },
        css: {
          left: el.style.left || '', top: el.style.top || '',
          width: el.style.width || '', height: el.style.height || ''
        }
      });
    } else {
      refreshOverlay();
      emitSelection(null);
    }
    scheduleLayers();
    scheduleHistoryView();
  }

  function selectLayerItems(items) {
    var valid = items.length >= 2 && items.every(function (item, index) {
      return item && item !== document.body && document.body.contains(item) && !isLayerLocked(item) && !isLayerHidden(item) && items.indexOf(item) === index && !items.some(function (other) { return other && other !== item && (other.contains(item) || item.contains(other)); });
    });
    if (!valid || interactMode) return false;
    nudgeGroup = ''; nudgeTime = 0; nudgeKey = '';
    selectedItems.forEach(function (item) { item.classList.remove('pe-multi-selected'); });
    selectedItems = items;
    select(items[items.length - 1], true);
    emitLayers();
    return true;
  }

  function toggleMulti(el) {
    if (!el || el === document.body || el === document.documentElement) return;
    if ((typeof isLayerLocked === 'function' && isLayerLocked(el)) || (typeof isLayerHidden === 'function' && isLayerHidden(el))) return;
    nudgeGroup = ''; nudgeTime = 0; nudgeKey = '';
    var index = selectedItems.indexOf(el);
    if (index >= 0) {
      selectedItems.splice(index, 1);
      el.classList.remove('pe-multi-selected');
    } else {
      // 避免父子同时移动两次。
      if (selectedItems.some(function (item) { return item.contains(el) || el.contains(item); })) return;
      selectedItems.push(el);
    }
    select(selectedItems[selectedItems.length - 1] || null, true);
  }

  // 对齐、分布与拖拽使用同一坐标换算，包含独立 rotate/scale 和 zoom。
  function parentDelta(el, dx, dy) {
    var matrix = viewportToParentMatrix(el);
    if (!matrix.valid) return null;
    return { x: matrix.a * dx + matrix.c * dy, y: matrix.b * dx + matrix.d * dy };
  }
  function alignSelected(direction) {
    beginHistory();
    var items = selectedItems.filter(function (item) { return document.body.contains(item); });
    if (items.length !== selectedItems.length) {
      selectedItems.forEach(function (item) { if (items.indexOf(item) < 0) item.classList.remove('pe-multi-selected'); });
      selectedItems = items;
      select(items[items.length - 1] || null, true);
      ipcRenderer.sendToHost('pe-status', '部分选中元件已失效，请重新选择后再对齐', guestSession);
      return;
    }
    if (items.some(function (item) { return item === document.body || item === document.documentElement; })) {
      ipcRenderer.sendToHost('pe-status', '画布本身不参与元件对齐，请选择元件', guestSession);
      return;
    }
    if (!items.length || ['left', 'center', 'right', 'top', 'middle', 'bottom'].indexOf(direction) < 0) return;
    var rects = items.map(function (item) { return item.getBoundingClientRect(); });
    var bounds;
    if (items.length === 1) {
      var root = document.documentElement;
      var left = -(window.scrollX || 0), top = -(window.scrollY || 0);
      bounds = { left: left, top: top, right: left + Math.max(root.scrollWidth, root.clientWidth, window.innerWidth), bottom: top + Math.max(root.scrollHeight, root.clientHeight, window.innerHeight) };
    } else {
      bounds = { left: Math.min.apply(null, rects.map(function (r) { return r.left; })), right: Math.max.apply(null, rects.map(function (r) { return r.right; })), top: Math.min.apply(null, rects.map(function (r) { return r.top; })), bottom: Math.max.apply(null, rects.map(function (r) { return r.bottom; })) };
    }
    var patches = [], adjustments = [], invalidTransform = false;
    items.forEach(function (item, i) {
      var r = rects[i], dx = 0, dy = 0;
      if (direction === 'left') dx = bounds.left - r.left;
      if (direction === 'center') dx = (bounds.left + bounds.right - r.left - r.right) / 2;
      if (direction === 'right') dx = bounds.right - r.right;
      if (direction === 'top') dy = bounds.top - r.top;
      if (direction === 'middle') dy = (bounds.top + bounds.bottom - r.top - r.bottom) / 2;
      if (direction === 'bottom') dy = bounds.bottom - r.bottom;
      if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;
      var matrix = viewportToParentMatrix(item);
      if (!matrix.valid) { invalidTransform = true; return; }
      var state = translateState(item);
      adjustments.push({ item: item, important: state.important, translate: movedTranslate({ base: state.base, parentInverse: matrix }, dx, dy) });
    });
    if (invalidTransform) {
      ipcRenderer.sendToHost('pe-status', '部分元件的变换无法换算，未执行对齐', guestSession);
      return;
    }
    adjustments.forEach(function (entry) {
      setTranslate(entry.item, entry.translate, entry.important);
      patches.push(translatePatch(makeSelector(entry.item), entry.translate, entry.important));
    });
    if (!patches.length) return;
    emit({ id: uid(), type: 'batch', patches: patches, hint: '对齐元件' });
    refreshOverlay();
    notifyPosition();
  }

  // ---------- 多选尺寸与等距分布 ----------
  function layoutSelected(operation) {
    beginHistory();
    var items = selectedItems.filter(function (item) { return document.body.contains(item); });
    if (items.length !== selectedItems.length) {
      ipcRenderer.sendToHost('pe-status', '部分选中元件已失效，请重新选择后再操作', guestSession);
      return;
    }
    if (items.some(function (item) { return isLayerLocked(item) || isLayerHidden(item); })) {
      ipcRenderer.sendToHost('pe-status', '选中元件包含锁定或隐藏图层，请重新选择后再操作', guestSession);
      return;
    }
    if (items.some(function (item) { return item === document.body || item === document.documentElement; })) {
      ipcRenderer.sendToHost('pe-status', '画布本身不参与尺寸与等距操作', guestSession);
      return;
    }
    var horizontal = operation === 'distribute-horizontal';
    var vertical = operation === 'distribute-vertical';
    var dimension = operation === 'same-width' ? 'width' : operation === 'same-height' ? 'height' : '';
    if ((!horizontal && !vertical && !dimension) || items.length < (dimension ? 2 : 3)) {
      ipcRenderer.sendToHost('pe-status', dimension ? '统一尺寸至少需要选择两个元件' : '等距分布至少需要选择三个元件', guestSession);
      return;
    }
    var patches = [];
    if (dimension) {
      // 以最后选中元件的计算尺寸为基准，避免覆盖其他样式。
      var reference = window.getComputedStyle(selected)[dimension];
      if (!/^\d+(?:\.\d+)?px$/.test(reference) || parseFloat(reference) <= 0) {
        ipcRenderer.sendToHost('pe-status', '无法读取基准元件的尺寸', guestSession);
        return;
      }
      items.forEach(function (item) {
        if (item === selected || window.getComputedStyle(item)[dimension] === reference) return;
        item.style.setProperty(dimension, reference, 'important');
        var css = {}; css[dimension] = reference;
        patches.push({ type: 'style', selector: makeSelector(item), css: css, important: true });
      });
    } else {
      var entries = items.map(function (item) { return { item: item, rect: item.getBoundingClientRect() }; });
      var start = horizontal ? 'left' : 'top', end = horizontal ? 'right' : 'bottom', size = horizontal ? 'width' : 'height';
      entries.sort(function (a, b) { return a.rect[start] - b.rect[start]; });
      var span = entries[entries.length - 1].rect[end] - entries[0].rect[start];
      var total = entries.reduce(function (sum, entry) { return sum + entry.rect[size]; }, 0);
      var gap = (span - total) / (entries.length - 1);
      var position = entries[0].rect[end] + gap;
      for (var i = 1; i < entries.length - 1; i++) {
        var entry = entries[i], displacement = position - entry.rect[start];
        position += entry.rect[size] + gap;
        if (Math.abs(displacement) < 0.01) continue;
        var delta = parentDelta(entry.item, horizontal ? displacement : 0, vertical ? displacement : 0);
        if (!delta) { ipcRenderer.sendToHost('pe-status', '部分元件的变换无法换算，未完成等距分布', guestSession); return; }
        entry.delta = delta;
      }
      entries.forEach(function (entry) {
        if (!entry.delta) return;
        var state = translateState(entry.item), base = state.base;
        var translate = [addTranslate(base[0], entry.delta.x), addTranslate(base[1], entry.delta.y)].concat(base.slice(2)).join(' ');
        setTranslate(entry.item, translate, state.important);
        patches.push(translatePatch(makeSelector(entry.item), translate, state.important));
      });
    }
    if (patches.length) emit({ id: uid(), type: 'batch', patches: patches, hint: dimension ? '统一尺寸' : '等距分布' });
    refreshOverlay();
    notifyPosition();
  }

  // ---------- 文字编辑 ----------
  var editbox = null, inlineEdit = null;
  function restoreInlineEdit() {
    if (!inlineEdit) return;
    var edit = inlineEdit, el = edit.el;
    // 恢复原始节点和可编辑属性，避免将编辑器状态写进原型补丁。
    el.replaceChildren.apply(el, edit.nodes);
    edit.nodes.forEach(function (node, index) { node.nodeValue = edit.values[index]; });
    if (edit.editable == null) el.removeAttribute('contenteditable');
    else el.setAttribute('contenteditable', edit.editable);
    if (edit.whiteSpace) el.style.setProperty('white-space', edit.whiteSpace, edit.whiteSpacePriority);
    else el.style.removeProperty('white-space');
    if (!edit.hadStyle && !el.getAttribute('style')) el.removeAttribute('style');
    inlineEdit = null;
  }
  function commitInlineEdit() {
    if (!inlineEdit) return;
    var el = inlineEdit.el;
    var value = typeof el.innerText === 'string' ? el.innerText.replace(/\r\n?/g, '\n') : el.textContent;
    var previous = inlineEdit.values.join('');
    el.removeEventListener('paste', pasteInlineText, true);
    el.removeEventListener('blur', onInlineBlur, true);
    restoreInlineEdit();
    editing = false;
    if (value !== previous && document.body.contains(el)) {
      beginHistory();
      setDirectText(el, value);
      emit({ id: uid(), type: 'text', selector: makeSelector(el), value: value, hint: hint(el) });
    }
    if (selected === el && document.body.contains(el)) select(el, true);
    refreshOverlay();
  }
  function pasteInlineText(e) {
    if (!inlineEdit || !e.clipboardData) return;
    e.preventDefault(); e.stopPropagation();
    insertInlineText(e.clipboardData.getData('text/plain'));
  }
  function insertInlineText(text) {
    // 插入纯文本，禁止粘贴 HTML 标签或富文本样式。
    if (document.execCommand) { document.execCommand('insertText', false, text); return; }
    var selection = window.getSelection();
    if (!selection || !selection.rangeCount) return;
    var range = selection.getRangeAt(0);
    if (!inlineEdit.el.contains(range.commonAncestorContainer)) return;
    range.deleteContents();
    var node = document.createTextNode(text); range.insertNode(node); range.setStartAfter(node); range.collapse(true);
    selection.removeAllRanges(); selection.addRange(range);
  }
  function openInlineEdit(el) {
    var nodes = Array.prototype.slice.call(el.childNodes);
    inlineEdit = { el: el, nodes: nodes, values: nodes.map(function (node) { return node.nodeValue; }),
      editable: el.getAttribute('contenteditable'), whiteSpace: el.style.getPropertyValue('white-space'),
      whiteSpacePriority: el.style.getPropertyPriority('white-space'), hadStyle: el.hasAttribute('style') };
    editing = true;
    el.setAttribute('contenteditable', 'plaintext-only');
    el.style.setProperty('white-space', 'pre-wrap');
    el.addEventListener('paste', pasteInlineText, true);
    el.addEventListener('blur', onInlineBlur, true);
    el.focus();
    var selection = window.getSelection();
    if (selection && document.createRange) {
      var range = document.createRange(); range.selectNodeContents(el);
      selection.removeAllRanges(); selection.addRange(range);
    }
  }
  function onInlineBlur() { if (inlineEdit) commitInlineEdit(); }
  function openEditBox() {
    if (!selected) return;
    // 纯文本元件直接在原位置编辑；含子元素时保留原有弹框。
    if (Array.prototype.every.call(selected.childNodes, function (node) { return node.nodeType === 3; })) {
      openInlineEdit(selected); return;
    }
    var text = directText(selected);
    var r = selected.getBoundingClientRect();
    if (!editbox) {
      editbox = document.createElement('div');
      editbox.id = 'pe-editbox';
      editbox.innerHTML = '<textarea></textarea><div class="pe-actions">' +
        '<button data-a="cancel">取消</button> <button class="ok" data-a="ok">应用</button></div>';
      document.body.appendChild(editbox);
      editbox.querySelector('[data-a="cancel"]').addEventListener('click', function (e) {
        e.stopPropagation(); closeEditBox();
      });
      editbox.querySelector('[data-a="ok"]').addEventListener('click', function (e) {
        e.stopPropagation(); commitEditBox();
      });
      editbox.addEventListener('mousedown', function (e) { e.stopPropagation(); });
      editbox.addEventListener('click', function (e) { e.stopPropagation(); });
    }
    editing = true;
    editbox.style.display = 'block';
    editbox.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 320)) + 'px';
    editbox.style.top = Math.max(8, Math.min(r.top, window.innerHeight - 150)) + 'px';
    var ta = editbox.querySelector('textarea');
    ta.value = text;
    ta.focus(); ta.select();
  }
  function closeEditBox() {
    if (inlineEdit) {
      inlineEdit.el.removeEventListener('paste', pasteInlineText, true);
      inlineEdit.el.removeEventListener('blur', onInlineBlur, true);
      restoreInlineEdit();
    }
    editing = false;
    if (editbox) editbox.style.display = 'none';
  }
  function commitEditBox() {
    if (inlineEdit) { commitInlineEdit(); return; }
    if (!selected || !editbox) return;
    beginHistory();
    var val = editbox.querySelector('textarea').value;
    setDirectText(selected, val);
    emit({ id: uid(), type: 'text', selector: makeSelector(selected), value: val, hint: hint(selected) });
    closeEditBox();
    refreshOverlay();
  }
  function directText(el) {
    var out = '';
    for (var i = 0; i < el.childNodes.length; i++) {
      if (el.childNodes[i].nodeType === 3) out += el.childNodes[i].nodeValue;
    }
    return out.trim() || (el.textContent || '').trim();
  }
  function setDirectText(el, text) {
    var texts = [];
    for (var i = 0; i < el.childNodes.length; i++) {
      if (el.childNodes[i].nodeType === 3) texts.push(el.childNodes[i]);
    }
    if (texts.length) {
      texts[0].nodeValue = text;
      for (var j = 1; j < texts.length; j++) texts[j].nodeValue = '';
    } else {
      el.insertBefore(document.createTextNode(text), el.firstChild);
    }
  }

  // ---------- 拖拽移动 / 缩放 ----------
  var snapGuides = null;
  function clearSnapGuides() {
    if (snapGuides) snapGuides.replaceChildren();
  }
  function invalidateSnapOnScroll() {
    // 已缓存的目标矩形均属于滚动前的视口，当前拖动结束前不再使用它们。
    if (drag) { drag.snapTargets = null; clearSnapGuides(); }
  }
  function drawSnapGuides(result) {
    clearSnapGuides();
    if (!result || (!result.x && !result.y)) return;
    if (!snapGuides) {
      snapGuides = document.createElement('div');
      snapGuides.id = 'pe-snap-guides';
      snapGuides.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:2147482999;';
      // 挂在根节点，避免 body 自身 transform 使 fixed 参考线脱离视口坐标。
      document.documentElement.appendChild(snapGuides);
    }
    ['x', 'y'].forEach(function (axis) {
      if (!result[axis]) return;
      var line = document.createElement('div');
      line.className = 'pe-snap-line';
      line.style.cssText = axis === 'x'
        ? 'position:fixed;pointer-events:none;top:0;height:100vh;width:1px;background:#ef4444;left:' + result.x.line + 'px;'
        : 'position:fixed;pointer-events:none;left:0;width:100vw;height:1px;background:#ef4444;top:' + result.y.line + 'px;';
      snapGuides.appendChild(line);
    });
  }
  function snapTargets(el) {
    var targets = { x: [], y: [] };
    function addRect(r) {
      if (!r || !(r.width > 0 && r.height > 0)) return;
      targets.x.push(r.left, r.left + r.width / 2, r.right);
      targets.y.push(r.top, r.top + r.height / 2, r.bottom);
    }
    addRect(document.documentElement.getBoundingClientRect());
    // 优先检查同级元件，并限制候选数量与总扫描量，避免大型原型拖动卡顿。
    var nodes = Array.prototype.slice.call(el.parentElement ? el.parentElement.children : []);
    nodes = nodes.concat(Array.prototype.slice.call(document.body.querySelectorAll('*')));
    var seen = new Set(), visibility = new WeakMap(), accepted = 0;
    function isVisible(node) {
      var chain = [], cursor = node;
      while (cursor && !visibility.has(cursor)) { chain.push(cursor); cursor = cursor.parentElement; }
      var visible = !cursor || visibility.get(cursor);
      while (chain.length) {
        var currentNode = chain.pop(), style = window.getComputedStyle(currentNode);
        visible = visible && style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && parseFloat(style.opacity || '1') !== 0;
        visibility.set(currentNode, visible);
      }
      return visible;
    }
    for (var i = 0; i < nodes.length && i < 5000 && accepted < 1500; i++) {
      var node = nodes[i];
      if (seen.has(node)) continue;
      seen.add(node);
      if (selectedItems.some(function (item) { return node === item || item.contains(node) || node.contains(item); })) continue;
      if (node.closest('#pe-overlay, #pe-editbox, #pe-snap-guides, #pe-manual-guides, #pe-guides')) continue;
      if (!isVisible(node)) continue;
      var r = node.getBoundingClientRect();
      if (r.right < 0 || r.bottom < 0 || r.left > window.innerWidth || r.top > window.innerHeight) continue;
      if (r.width > 0 && r.height > 0) { addRect(r); accepted++; }
    }
    return targets;
  }
  // 原点和目标均为 viewport CSS 像素，与事件坐标及页面缩放一致。
  function calculateSnap(rect, dx, dy, targets) {
    var manual = typeof getManualSnapGuides === 'function' ? getManualSnapGuides() : { x: [], y: [] };
    function nearest(values, lines) {
      var best = null;
      values.forEach(function (value) {
        lines.forEach(function (line) {
          var offset = line - value;
          if (Math.abs(offset) <= 6 && (!best || Math.abs(offset) < Math.abs(best.offset))) best = { offset: offset, line: line };
        });
      });
      return best;
    }
    return {
      x: nearest([rect.left + dx, rect.left + rect.width / 2 + dx, rect.right + dx], targets.x.concat(manual.x || [])),
      y: nearest([rect.top + dy, rect.top + rect.height / 2 + dy, rect.bottom + dy], targets.y.concat(manual.y || []))
    };
  }
  // 缩放只吸附正在移动的边，不能用静止边或中心线替代。
  function resizeSnap(rect, horizontal, vertical, targets) {
    var point = { left: rect.x, right: rect.x, top: rect.y, bottom: rect.y, width: 0, height: 0 };
    var result = calculateSnap(point, 0, 0, targets);
    if (!horizontal) result.x = null;
    if (!vertical) result.y = null;
    return result;
  }
  // 将已有 translate 拆成分量，括号内的空格属于 calc()/var() 表达式。
  function translateParts(value) {
    if (!value || value === 'none') return ['0px', '0px'];
    var parts = [], depth = 0, token = '';
    Array.prototype.forEach.call(value.trim(), function (char) {
      if (/\s/.test(char) && depth === 0) {
        if (token) { parts.push(token); token = ''; }
      } else {
        if (char === '(') depth++;
        if (char === ')') depth--;
        token += char;
      }
    });
    if (token) parts.push(token);
    if (parts.length === 1) parts.push('0px');
    return parts;
  }
  function translateState(el) {
    var inline = el.style.getPropertyValue('translate'), priority = el.style.getPropertyPriority('translate');
    var computed = window.getComputedStyle(el).translate || '';
    // 原型的 translate !important 会压过普通内联样式；只对这种情况提升 translate 的优先级。
    el.style.setProperty('translate', '123456.789px 98765.432px');
    var normal = window.getComputedStyle(el).translate || '';
    el.style.setProperty('translate', '123456.789px 98765.432px', 'important');
    var forced = window.getComputedStyle(el).translate || '';
    if (inline) el.style.setProperty('translate', inline, priority); else el.style.removeProperty('translate');
    var important = normal !== forced;
    // 当内联值本来被覆盖时以真实生效值为基准，避免首次拖动跳位。
    // var() 可能展开成两个分量；使用计算值再叠加，避免生成无效的 calc(var(...))。
    var base = important || /\bvar\s*\(/i.test(inline) ? computed : (inline || computed);
    return { base: translateParts(base), important: important };
  }
  function setTranslate(el, value, important) {
    el.style.setProperty('translate', value, important ? 'important' : '');
  }
  function translatePatch(selector, value, important) {
    var patch = { type: 'style', selector: selector, css: { translate: value } };
    if (important) patch.important = true;
    return patch;
  }
  function addTranslate(base, delta) {
    var amount = Math.round(delta * 1000) / 1000;
    if (!amount) return base;
    if (/^-?(?:\d+\.?\d*|\.\d+)px$/i.test(base) || base === '0') {
      return (Math.round((parseFloat(base) + amount) * 1000) / 1000) + 'px';
    }
    return 'calc(' + base + (amount < 0 ? ' - ' : ' + ') + Math.abs(amount) + 'px)';
  }
  function movedTranslate(dragState, dx, dy) {
    var m = dragState.parentInverse, base = dragState.base;
    var x = m.a * dx + m.c * dy, y = m.b * dx + m.d * dy;
    return [addTranslate(base[0], x), addTranslate(base[1], y)].concat(base.slice(2)).join(' ');
  }
  // 祖先的独立 rotate/scale 参与父坐标换算。
  function individualMatrix(style) {
    var rotation = String(style.rotate || 'none').trim(), scale = String(style.scale || 'none').trim();
    var angle = 0, sx = 1, sy = 1;
    if (rotation !== 'none') {
      var m = rotation.match(/^(?:z\s+)?(-?(?:\d+\.?\d*|\.\d+))(deg|rad|turn|grad)$/i);
      if (!m) return null;
      angle = Number(m[1]) * ({ deg: Math.PI / 180, rad: 1, turn: 2 * Math.PI, grad: Math.PI / 200 })[m[2].toLowerCase()];
    }
    if (scale !== 'none') {
      var parts = scale.split(/\s+/);
      if (parts.length > 2) return null;
      function number(value) { return /%$/.test(value) ? parseFloat(value) / 100 : Number(value); }
      sx = number(parts[0]); sy = parts.length > 1 ? number(parts[1]) : sx;
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    }
    var cos = Math.cos(angle), sin = Math.sin(angle);
    return { a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy };
  }
  // 指针位移是视口坐标；祖先若被缩放或旋转，先转换回元件父坐标系。
  function viewportToParentMatrix(el, parent) {
    var a = 1, b = 0, c = 0, d = 1;
    var supported = true;
    // SVG 内部视口及普通行内盒子的变换不能套用 HTML 父级矩阵。
    var ownStyle = window.getComputedStyle(el);
    if (!parent && (el.ownerSVGElement || (ownStyle.display === 'inline' && !isReplacedElement(el)) || ownStyle.display === 'contents')) {
      return { a: 1, b: 0, c: 0, d: 1, valid: false };
    }
    if (!parent && ownStyle.perspective && ownStyle.perspective !== 'none') {
      return { a: 1, b: 0, c: 0, d: 1, valid: false };
    }
    function zoomFactor(style) {
      var value = String(style.zoom || ''), factor = parseFloat(value);
      if (value.indexOf('%') >= 0) factor /= 100;
      return Number.isFinite(factor) && factor > 0 ? factor : 1;
    }
    var node = parent || el.parentElement;
    while (node) {
      var style = window.getComputedStyle(node), raw = style.transform;
      var ma = 1, mb = 0, mc = 0, md = 1;
      if (style.perspective && style.perspective !== 'none') supported = false;
      // 普通行内元素和 display:contents 的 transform 不作用于后代。
      var ignoredTransform = (style.display === 'inline' && !isReplacedElement(node)) || style.display === 'contents';
      if (ignoredTransform) raw = 'none';
      if (raw && raw !== 'none') {
        try {
          var Matrix = window.DOMMatrixReadOnly || window.DOMMatrix;
          if (Matrix) { var m = new Matrix(raw); ma = m.a; mb = m.b; mc = m.c; md = m.d; if (m.is2D === false) supported = false; }
          else {
            var match = raw.match(/^matrix\(([^)]+)\)$/);
            var values = match ? match[1].split(',').map(Number) : [];
            if (values.length === 6 && values.every(Number.isFinite)) { ma = values[0]; mb = values[1]; mc = values[2]; md = values[3]; }
            else supported = false;
          }
        } catch (e) { supported = false; }
      }
      var individual = ignoredTransform ? { a: 1, b: 0, c: 0, d: 1 } : individualMatrix(style);
      if (!individual) supported = false;
      else {
        var ta = individual.a * ma + individual.c * mb, tb = individual.b * ma + individual.d * mb;
        var tc = individual.a * mc + individual.c * md, td = individual.b * mc + individual.d * md;
        ma = ta; mb = tb; mc = tc; md = td;
      }
      var zoom = zoomFactor(style);
      ma *= zoom; mb *= zoom; mc *= zoom; md *= zoom;
      var na = ma * a + mc * b, nb = mb * a + md * b;
      var nc = ma * c + mc * d, nd = mb * c + md * d;
      a = na; b = nb; c = nc; d = nd;
      node = node.parentElement;
    }
    // 独立 translate 在元件自身 rotate/scale 之前生效，无需逆变换自身旋转和缩放。
    var ownZoom = parent ? 1 : zoomFactor(ownStyle);
    a *= ownZoom; b *= ownZoom; c *= ownZoom; d *= ownZoom;
    var det = a * d - b * c;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return { a: 1, b: 0, c: 0, d: 1, valid: false };
    return { a: d / det, b: -b / det, c: -c / det, d: a / det, valid: supported };
  }
  function startDrag(e, handle) {
    if (!selected || editing || e.button !== 0) return;
    if (selectedItems.length > 1 && handle !== 'move') {
      e.preventDefault(); e.stopPropagation();
      ipcRenderer.sendToHost('pe-status', '多选时不能缩放，请先单独选择元件', guestSession);
      return;
    }
    var items = selectedItems.filter(function (item) {
      return document.body.contains(item) && !(typeof isLayerLocked === 'function' && isLayerLocked(item)) && !(typeof isLayerHidden === 'function' && isLayerHidden(item));
    });
    if (!items.length || items.length !== selectedItems.length) return;
    beginHistory();
    e.preventDefault(); e.stopPropagation();
    var r = selected.getBoundingClientRect();
    var boxStyle = window.getComputedStyle(selected);
    var cssWidth = parseFloat(boxStyle.width), cssHeight = parseFloat(boxStyle.height);
    var scaleWidth = selected.offsetWidth ? r.width / selected.offsetWidth : 1;
    var scaleHeight = selected.offsetHeight ? r.height / selected.offsetHeight : 1;
    var group = items.map(function (item) {
      var state = translateState(item);
      return {
        el: item, selector: makeSelector(item), base: state.base, important: state.important, parentInverse: viewportToParentMatrix(item), rect: item.getBoundingClientRect(),
        inlineTranslate: item.style.getPropertyValue('translate'), inlineTranslatePriority: item.style.getPropertyPriority('translate')
      };
    });
    if (group.some(function (item) { return !item.parentInverse.valid; })) {
      ipcRenderer.sendToHost('pe-status', '包含不支持位移的行内或 SVG 元件、三维或退化变换，无法安全拖动', guestSession); return;
    }
    if (group.length > 1) {
      var left = Math.min.apply(null, group.map(function (item) { return item.rect.left; }));
      var top = Math.min.apply(null, group.map(function (item) { return item.rect.top; }));
      var right = Math.max.apply(null, group.map(function (item) { return item.rect.right; }));
      var bottom = Math.max.apply(null, group.map(function (item) { return item.rect.bottom; }));
      r = { left: left, top: top, right: right, bottom: bottom, width: right - left, height: bottom - top };
    }
    drag = {
      handle: handle, sx: e.clientX, sy: e.clientY,
      left: r.left, top: r.top, width: r.width, height: r.height,
      el: selected, group: group,
      base: group[group.length - 1].base,
      important: group[group.length - 1].important,
      inlineTranslate: selected.style.getPropertyValue('translate'),
      inlineTranslatePriority: selected.style.getPropertyPriority('translate'),
      inlineWidth: selected.style.getPropertyValue('width'),
      inlineWidthPriority: selected.style.getPropertyPriority('width'),
      inlineHeight: selected.style.getPropertyValue('height'),
      inlineHeightPriority: selected.style.getPropertyPriority('height'),
      parentInverse: viewportToParentMatrix(selected),
      selector: makeSelector(selected),
      positionMatrix: viewportToParentMatrix(selected, selected.offsetParent),
      cssWidth: Number.isFinite(cssWidth) ? cssWidth : r.width / scaleWidth,
      cssHeight: Number.isFinite(cssHeight) ? cssHeight : r.height / scaleHeight,
      scaleWidth: scaleWidth || 1, scaleHeight: scaleHeight || 1,
      snapTargets: snapEnabled ? snapTargets(selected) : null,
      dx: 0, dy: 0, w: r.width, h: r.height, offsetX: 0, offsetY: 0,
      lastX: e.clientX, lastY: e.clientY, shiftKey: e.shiftKey, altKey: e.altKey, edgeDir: null,
      moved: false
    };
    document.addEventListener('mousemove', onDragMove, true);
    document.addEventListener('mouseup', onDragEnd, true);
    if (historyObserver) historyMutations.push.apply(historyMutations, historyObserver.takeRecords());
  }
  function onDragMove(e) {
    if (!drag) return;
    e.preventDefault(); e.stopPropagation();
    drag.lastX = e.clientX; drag.lastY = e.clientY;
    drag.shiftKey = e.shiftKey; drag.altKey = e.altKey;
    applyDragMove();
    updateEdgePan();
  }
  // 边拖边平移时由宿主回报平移量，注入层用同一套几何计算重算预览。
  function applyDragMove() {
    if (!drag) return;
    var e = { clientX: drag.lastX, clientY: drag.lastY, shiftKey: drag.shiftKey, altKey: drag.altKey };
    var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) < 2) return;
    drag.moved = true;
    if (drag.handle === 'move') {
      if (snapEnabled && drag.parentInverse.valid && drag.snapTargets && drag.width > 0 && drag.height > 0) {
        var result = calculateSnap({ left: drag.left, top: drag.top, right: drag.left + drag.width, bottom: drag.top + drag.height, width: drag.width, height: drag.height }, dx, dy, drag.snapTargets);
        if (result.x) dx += result.x.offset;
        if (result.y) dy += result.y.offset;
        drawSnapGuides(result);
      } else clearSnapGuides();
      drag.dx = dx; drag.dy = dy;
      drag.group.forEach(function (item) { setTranslate(item.el, movedTranslate(item, dx, dy), item.important); });
    } else {
      var h = drag.handle, east = h.indexOf('e') >= 0, west = h.indexOf('w') >= 0;
      var south = h.indexOf('s') >= 0, north = h.indexOf('n') >= 0;
      var horizontal = east || west, vertical = south || north, symmetric = e.altKey;
      var factor = symmetric ? 2 : 1;
      function geometry(x, y, preferredAxis) {
        var dw = horizontal ? (east ? x : -x) * factor : 0;
        var dh = vertical ? (south ? y : -y) * factor : 0;
        var nw = Math.max(12, drag.width + dw), nh = Math.max(12, drag.height + dh);
        if (e.shiftKey && drag.width > 0 && drag.height > 0) {
          var sx = (drag.width + dw) / drag.width, sy = (drag.height + dh) / drag.height;
          var useX = preferredAxis === 'x' || (!preferredAxis && horizontal && (!vertical || Math.abs(sx - 1) >= Math.abs(sy - 1)));
          var scale = Math.max(12 / drag.width, 12 / drag.height, useX ? sx : sy);
          nw = drag.width * scale; nh = drag.height * scale;
        }
        var nl = symmetric || !horizontal ? (drag.width - nw) / 2 : west ? drag.width - nw : 0;
        var nt = symmetric || !vertical ? (drag.height - nh) / 2 : north ? drag.height - nh : 0;
        return { w: nw, h: nh, left: nl, top: nt };
      }
      var next = geometry(dx, dy, null);
      if (snapEnabled && drag.snapTargets && drag.width > 0 && drag.height > 0) {
        var edge = { x: drag.left + next.left + (east ? next.w : 0), y: drag.top + next.top + (south ? next.h : 0) };
        var snap = resizeSnap(edge, horizontal, vertical, drag.snapTargets);
        // 保持比例时只跟随误差最小的一条边，避免两个吸附目标互相冲突。
        if (e.shiftKey && snap.x && snap.y) {
          if (Math.abs(snap.x.offset) <= Math.abs(snap.y.offset)) snap.y = null; else snap.x = null;
        }
        if (snap.x) dx += snap.x.offset;
        if (snap.y) dy += snap.y.offset;
        if (snap.x || snap.y) next = geometry(dx, dy, e.shiftKey ? (snap.x ? 'x' : 'y') : null);
        drawSnapGuides(snap);
      } else clearSnapGuides();
      drag.w = next.w; drag.h = next.h; drag.offsetX = next.left; drag.offsetY = next.top;
      // 拖拽几何使用视口边框盒，CSS width/height 使用元素的盒模型和显示比例。
      drag.cssW = Math.max(0, drag.cssWidth + (next.w - drag.width) / drag.scaleWidth);
      drag.cssH = Math.max(0, drag.cssHeight + (next.h - drag.height) / drag.scaleHeight);
      drag.el.style.width = drag.cssW + 'px';
      drag.el.style.height = drag.cssH + 'px';
      // 切换 Alt/Shift 时也重算位置，避免沿用上一帧的偏移。
      if (next.left || next.top) setTranslate(drag.el, movedTranslate(drag, next.left, next.top), drag.important);
      else if (drag.inlineTranslate) drag.el.style.setProperty('translate', drag.inlineTranslate, drag.inlineTranslatePriority);
      else drag.el.style.removeProperty('translate');
    }
    refreshOverlay();
    var sizeLabel = document.getElementById('pe-size-label');
    if (sizeLabel) {
      var measured = drag.handle === 'move' ? drag.el.getBoundingClientRect() : { width: drag.w, height: drag.h };
      sizeLabel.textContent = Math.round(measured.width) + ' × ' + Math.round(measured.height);
      sizeLabel.style.display = 'block';
    }
    notifyPosition(drag.selector, drag.positionMatrix);
    // 消费本次同步预览的变更，后续异步记录视为原型脚本改动。
    if (historyObserver) historyMutations.push.apply(historyMutations, historyObserver.takeRecords());
  }
  // 拖拽中按 Esc 或右键：恢复行内样式，不提交任何补丁。
  function cancelDrag() {
    if (!drag) return;
    clearSnapGuides();
    stopEdgePan();
    document.removeEventListener('mousemove', onDragMove, true);
    document.removeEventListener('mouseup', onDragEnd, true);
    var d = drag; drag = null;
    var sizeLabel = document.getElementById('pe-size-label');
    if (sizeLabel) sizeLabel.style.display = 'none';
    if (d.handle === 'move') {
      d.group.forEach(function (item) {
        if (item.inlineTranslate) item.el.style.setProperty('translate', item.inlineTranslate, item.inlineTranslatePriority || '');
        else item.el.style.removeProperty('translate');
      });
    } else {
      if (d.inlineWidth) d.el.style.setProperty('width', d.inlineWidth, d.inlineWidthPriority || '');
      else d.el.style.removeProperty('width');
      if (d.inlineHeight) d.el.style.setProperty('height', d.inlineHeight, d.inlineHeightPriority || '');
      else d.el.style.removeProperty('height');
      if (d.inlineTranslate) d.el.style.setProperty('translate', d.inlineTranslate, d.inlineTranslatePriority || '');
      else d.el.style.removeProperty('translate');
    }
    // 丢弃拖拽预览产生的变更记录，避免被误判为原型脚本改动。
    if (historyObserver) historyMutations.push.apply(historyMutations, historyObserver.takeRecords());
    refreshOverlay();
    notifyPosition(d.selector, d.positionMatrix);
  }
  var edgePanTimer = 0, EDGE_PAN_ZONE = 28;
  function stopEdgePan() {
    if (edgePanTimer) { clearTimeout(edgePanTimer); edgePanTimer = 0; }
  }
  // 指针停在视口边缘后按固定节奏请求宿主平移画布；独立于渲染帧，避免干扰其他动画测量。
  function updateEdgePan() {
    if (!drag || !drag.moved) { stopEdgePan(); return; }
    var x = 0, y = 0;
    if (drag.lastX <= EDGE_PAN_ZONE) x = -1; else if (drag.lastX >= window.innerWidth - EDGE_PAN_ZONE) x = 1;
    if (drag.lastY <= EDGE_PAN_ZONE) y = -1; else if (drag.lastY >= window.innerHeight - EDGE_PAN_ZONE) y = 1;
    drag.edgeDir = (x || y) ? { x: x, y: y } : null;
    if (!drag.edgeDir) { stopEdgePan(); return; }
    if (edgePanTimer) return;
    var loop = function () {
      edgePanTimer = 0;
      if (!drag || !drag.edgeDir) return;
      ipcRenderer.sendToHost('pe-edge-pan', { x: drag.edgeDir.x, y: drag.edgeDir.y }, guestSession);
      edgePanTimer = setTimeout(loop, 16);
    };
    edgePanTimer = setTimeout(loop, 16);
  }
  function onDragEnd(e) {
    if (!drag) return;
    clearSnapGuides();
    stopEdgePan();
    e.stopPropagation();
    document.removeEventListener('mousemove', onDragMove, true);
    document.removeEventListener('mouseup', onDragEnd, true);
    var d = drag; drag = null;
    var sizeLabel = document.getElementById('pe-size-label');
    if (sizeLabel) sizeLabel.style.display = 'none';
    if (!d.moved) return;
    suppressDragClick = true;
    setTimeout(function () { suppressDragClick = false; }, 0);
    var css = {};
    if (d.handle === 'move') {
      css.translate = movedTranslate(d, d.dx, d.dy);
      if (d.group.length > 1) {
        emit({ id: uid(), type: 'batch', hint: '移动多个元件', patches: d.group.map(function (item) { return translatePatch(item.selector, movedTranslate(item, d.dx, d.dy), item.important); }) });
        refreshOverlay();
        return;
      }
    } else {
      css.width = d.cssW + 'px'; css.height = d.cssH + 'px';
      if (d.offsetX || d.offsetY) css.translate = movedTranslate(d, d.offsetX, d.offsetY);
    }
    if (d.important && d.handle !== 'move' && css.translate) {
      var translate = css.translate; delete css.translate;
      emit({ id: uid(), type: 'batch', hint: hint(d.el), patches: [
        { type: 'style', selector: makeSelector(d.el), css: css }, translatePatch(makeSelector(d.el), translate, true)
      ] });
    } else {
      var patch = { id: uid(), type: 'style', selector: makeSelector(d.el), css: css, hint: hint(d.el) };
      if (d.important && d.handle === 'move') patch.important = true;
      emit(patch);
    }
    refreshOverlay();
    notifyPosition(d.selector, d.positionMatrix);
  }

  // ---------- Ctrl + 左键长按复制 ----------
  function cancelCopyPress() {
    if (!copyPress) return;
    var p = copyPress;
    copyPress = null;
    if (p.timer) clearTimeout(p.timer);
    if (p.el && p.el.classList) p.el.classList.remove('pe-copying');
    // 已经生成副本：把拖动后的最终位置写成 style 补丁，保证撤销/保存与画面一致。
    if (p.clone) {
      if (p.clone.classList) p.clone.classList.remove('pe-copying');
      if (p.dx || p.dy) {
        var translate = movedTranslate(p, p.dx, p.dy);
        setTranslate(p.clone, translate, p.important);
        emit(Object.assign({ id: uid(), hint: '移动副本：' + hint(p.clone) }, translatePatch(makeSelector(p.clone), translate, p.important)));
      }
      ipcRenderer.sendToHost('pe-status',
        (p.dx || p.dy ? '已复制并移动元件：' : '已复制元件：') + hint(p.clone), guestSession);
      refreshOverlay();
    }
  }

  function duplicateSelected(el) {
    var parent = el.parentElement;
    if (!parent || !document.body.contains(el)) return null;
    beginHistory();
    var clone = el.cloneNode(true);
    clone.classList.remove('pe-multi-selected');
    var id = uid();
    // 用独立的 data-pe-insert 作为补丁锚点，避免与原元素共用选择器。
    clone.removeAttribute('data-pe-insert');
    clone.setAttribute('data-pe-insert', id);
    // 复制 id 会造成 DOM 里出现重复 id；改名后原 id 的样式仍生效，也不破坏宿主选择器。
    if (clone.id) clone.id = clone.id + '-copy-' + id.slice(1);
    // index 按"尚未插入副本"时的 childNodes 计算，重放运行时会先移除旧副本再按同一 index 插入。
    var index = Array.prototype.indexOf.call(parent.childNodes, el) + 1;
    var parentSelector = parent === document.body ? 'body' : makeSelector(parent);
    parent.insertBefore(clone, el.nextSibling);
    var matrix = viewportToParentMatrix(clone);
    if (!matrix.valid) { clone.remove(); ipcRenderer.sendToHost('pe-status', '元件的变换无法换算，无法复制', guestSession); return null; }
    // 使用独立位移保留原型的 transform 样式和动画。
    var state = translateState(clone);
    setTranslate(clone, movedTranslate({ base: state.base, parentInverse: matrix }, 18, 18), state.important);
    emit({
      id: id,
      type: 'insert',
      parentSelector: parentSelector,
      index: index,
      html: clone.outerHTML,
      hint: '复制：' + hint(el)
    });
    // 复制结束后的 click 不应把选中项切回原元素。
    suppressDragClick = true;
    setTimeout(function () { suppressDragClick = false; }, 0);
    select(clone);
    refreshOverlay();
    ipcRenderer.sendToHost('pe-status', '已复制元件：' + hint(el), guestSession);
    return clone;
  }

  function startCopyPress(e) {
    if (!selected || editing || placing || panMode || interactMode) return;
    if (e.button !== 0 || !e.ctrlKey) return;
    cancelCopyPress();
    var el = selected;
    el.classList.add('pe-copying');
    copyPress = {
      el: el,
      sx: e.clientX,
      sy: e.clientY,
      timer: setTimeout(function () {
        var p = copyPress;
        if (!p) return;
        if (p.el && p.el.classList) p.el.classList.remove('pe-copying');
        // 长按到达后先生成副本并保持按压状态，后续拖动直接摆放这个副本。
        p.clone = duplicateSelected(p.el);
        if (p.clone) {
          var state = translateState(p.clone);
          p.base = state.base;
          p.important = state.important;
          p.parentInverse = viewportToParentMatrix(p.clone);
          p.dragging = true;
          if (p.clone.classList) p.clone.classList.add('pe-copying');
        }
      }, COPY_HOLD_MS)
    };
  }

  function onCopyPressMove(e) {
    if (!copyPress) return;
    var dx = e.clientX - copyPress.sx;
    var dy = e.clientY - copyPress.sy;
    if (!copyPress.dragging) {
      // 长按判定前的大幅移动仍按旧规则取消，避免普通拖拽被误判为复制。
      if (Math.abs(dx) + Math.abs(dy) > COPY_MOVE_TOLERANCE) cancelCopyPress();
      return;
    }
    if (!historyObserver) beginHistory();
    e.preventDefault();
    e.stopPropagation();
    copyPress.dx = dx;
    copyPress.dy = dy;
    // base 已含初始 18px 错开；这里叠加指针位移，松开鼠标才落补丁。
    setTranslate(copyPress.clone, movedTranslate(copyPress, dx, dy), copyPress.important);
    refreshOverlay();
    notifyPosition();
    if (historyObserver) historyMutations.push.apply(historyMutations, historyObserver.takeRecords());
  }

  // Ctrl + 滚轮：交给宿主缩放整个画布，避免原型页面自身滚动。
  // 缩放属于视图操作，交互模式下仍然生效；原型自己的普通滚轮行为不受影响。
  function onWheelCapture(e) {
    if (!e.ctrlKey || !e.deltaY || placing || editing) return;
    e.preventDefault();
    e.stopPropagation();
    ipcRenderer.sendToHost('pe-zoom', e.deltaY < 0 ? 'in' : 'out', guestSession);
  }

  // 空格与中键临时平移由宿主移动 stage，输入控件和交互模式保留原生按键行为。
  var temporarySpace = false, temporaryDrag = false;
  function temporaryInput(target) {
    return !!(target && target.closest && target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'));
  }
  function sendTemporaryPan(phase, e) {
    ipcRenderer.sendToHost('pe-temporary-pan', { phase: phase, x: e && e.clientX, y: e && e.clientY, button: e && e.button }, guestSession);
  }
  function temporaryKeyDown(e) {
    if ((e.code !== 'Space' && e.key !== ' ') || e.ctrlKey || e.altKey || e.metaKey || interactMode || panMode || editing || placing || temporaryInput(e.target) || temporaryInput(document.activeElement)) return;
    e.preventDefault(); e.stopPropagation();
    if (!temporarySpace) { temporarySpace = true; sendTemporaryPan('space-down', e); }
  }
  function temporaryKeyUp(e) {
    if ((e.code !== 'Space' && e.key !== ' ') || !temporarySpace) return;
    temporarySpace = false; temporaryDrag = false;
    sendTemporaryPan('space-up', e); e.preventDefault(); e.stopPropagation();
  }
  function temporaryMouseDown(e) {
    if (interactMode || panMode || editing || placing || temporaryInput(e.target) || temporaryInput(document.activeElement)) return;
    if (e.button !== 1 && !(e.button === 0 && temporarySpace)) return;
    temporaryDrag = true; sendTemporaryPan('start', e);
    e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  function temporaryMouseMove(e) {
    if (!temporaryDrag) return;
    sendTemporaryPan('move', e); e.preventDefault(); e.stopPropagation();
  }
  function temporaryMouseUp(e) {
    if (!temporaryDrag) return;
    temporaryDrag = false; sendTemporaryPan('end', e); e.preventDefault(); e.stopPropagation();
  }
  function clearTemporaryPan() {
    if (temporarySpace || temporaryDrag) sendTemporaryPan('cancel');
    temporarySpace = false; temporaryDrag = false;
  }

  // ---------- 删除 / 排序 / 放置 ----------
  function removeSelected() {
    if (!selected) return;
    var items = editableSelection();
    if (!items.length || items.length !== selectedItems.length) return;
    beginHistory();
    var patches = items.map(function (el) { return { type: 'delete', selector: makeSelector(el), hint: hint(el) }; });
    items.forEach(function (el) { el.style.setProperty('display', 'none', 'important'); });
    if (patches.length === 1) emit(Object.assign({ id: uid() }, patches[0]));
    else emit({ id: uid(), type: 'batch', patches: patches, hint: '删除多个元件' });
    select(null);
    refreshOverlay();
  }
  function editableSelection() {
    return selectedItems.filter(function (el) {
      return el !== document.body && document.body.contains(el) && !(typeof isLayerLocked === 'function' && isLayerLocked(el)) && !(typeof isLayerHidden === 'function' && isLayerHidden(el));
    });
  }
  function nudgeSelection(dx, dy) {
    var items = editableSelection();
    if (!items.length || items.length !== selectedItems.length) return;
    beginHistory();
    var changes = items.map(function (el) {
      var matrix = viewportToParentMatrix(el);
      if (!matrix.valid) return null;
      var state = translateState(el);
      return { el: el, selector: makeSelector(el), important: state.important, translate: movedTranslate({ base: state.base, parentInverse: matrix }, dx, dy) };
    });
    if (changes.some(function (item) { return !item; })) {
      ipcRenderer.sendToHost('pe-status', '包含不支持位移的行内或 SVG 元件、三维或退化变换，无法微调', guestSession); return;
    }
    changes.forEach(function (item) { setTranslate(item.el, item.translate, item.important); });
    var patches = changes.map(function (item) { return translatePatch(item.selector, item.translate, item.important); });
    var key = items.map(makeSelector).join('\n'), now = Date.now();
    if (!nudgeGroup || nudgeKey !== key || now - nudgeTime >= 500) nudgeGroup = 'nudge-' + uid();
    nudgeKey = key; nudgeTime = now;
    var patch = patches.length === 1 ? Object.assign({ id: uid(), hint: '微调元件' }, patches[0]) : { id: uid(), type: 'batch', patches: patches, hint: '微调多个元件' };
    patch.liveGroup = nudgeGroup;
    emit(patch);
    refreshOverlay();
    notifyPosition();
  }
  function applyPositionCommand(cmd) {
    var target;
    try { target = cmd.selector ? document.querySelector(cmd.selector) : selected; } catch (e) { target = null; }
    var selectors = Array.isArray(cmd.selectors) && cmd.selectors.length > 1 ? cmd.selectors : [cmd.selector];
    var items = selectors.map(function (selector) {
      try { return selector ? document.querySelector(selector) : target; } catch (e) { return null; }
    });
    if (!target || !document.body.contains(target) || (cmd.axis !== 'x' && cmd.axis !== 'y') || !Number.isFinite(cmd.value) ||
        items.indexOf(target) < 0 || items.some(function (el, index) {
          return !el || el === document.body || !document.body.contains(el) || items.indexOf(el) !== index || isLayerLocked(el) || isLayerHidden(el);
        })) return false;
    var position = renderedPosition(target), offsetParent = target.offsetParent;
    var offsetMatrix = offsetParent ? viewportToParentMatrix(target, offsetParent) : { a: 1, b: 0, c: 0, d: 1, valid: true };
    if (!position || !offsetMatrix.valid) return false;
    var change = cmd.value - position[cmd.axis];
    var x = cmd.axis === 'x' ? change : 0, y = cmd.axis === 'y' ? change : 0;
    // 面板是 offsetParent 坐标；先反算视口位移，再分别换算各元件的父坐标。
    var forward = invertMatrix(offsetMatrix);
    var dx = forward.a * x + forward.c * y;
    var dy = forward.b * x + forward.d * y;
    var changes = items.map(function (el) {
      var matrix = viewportToParentMatrix(el);
      if (!matrix.valid) return null;
      var state = translateState(el);
      return { el: el, selector: makeSelector(el), important: state.important, translate: movedTranslate({ base: state.base, parentInverse: matrix }, dx, dy) };
    });
    if (changes.some(function (item) { return !item; })) return false;
    var patches = changes.map(function (item) {
      setTranslate(item.el, item.translate, item.important);
      return translatePatch(item.selector, item.translate, item.important);
    });
    var patch = patches.length === 1 ? Object.assign({ id: uid(), hint: hint(target) }, patches[0]) :
      { id: uid(), type: 'batch', patches: patches, hint: '移动多个元件' };
    patch.liveGroup = cmd.liveGroup; patch.liveRequest = cmd.liveRequest;
    emit(patch);
    refreshOverlay(); notifyPosition();
    return true;
  }
  var copiedElements = [];
  function copySelection() {
    var items = editableSelection();
    if (!items.length || items.length !== selectedItems.length) return;
    copiedElements = items.map(function (el) {
      return { parentSelector: el.parentElement === document.body ? 'body' : makeSelector(el.parentElement), html: el.outerHTML };
    });
    ipcRenderer.sendToHost('pe-clipboard', copiedElements, guestSession);
    ipcRenderer.sendToHost('pe-status', '已复制 ' + copiedElements.length + ' 个元件', guestSession);
  }
  // 复制和自定义组件放置时同步更新节点内部的 ID 引用。
  function rewriteIdReferences(nodes, ids) {
    nodes.forEach(function (node) {
      [node].concat(Array.prototype.slice.call(node.querySelectorAll('*'))).forEach(function (child) {
        ['for', 'form', 'list', 'headers', 'aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-activedescendant', 'aria-details', 'aria-errormessage'].forEach(function (name) {
          if (child.hasAttribute(name)) child.setAttribute(name, child.getAttribute(name).split(/\s+/).map(function (value) { return ids[value] || value; }).join(' '));
        });
        ['href', 'xlink:href'].forEach(function (name) {
          var value = child.getAttribute(name);
          if (value && value[0] === '#' && ids[value.slice(1)]) child.setAttribute(name, '#' + ids[value.slice(1)]);
        });
      });
    });
  }
  function pasteSelection() {
    if (!copiedElements.length) return;
    beginHistory();
    var entries = copiedElements.map(function (entry) {
      var parent;
      try { parent = document.querySelector(entry.parentSelector); } catch (e) { return null; }
      if (!parent || (typeof isLayerLocked === 'function' && isLayerLocked(parent)) || (typeof isLayerHidden === 'function' && isLayerHidden(parent))) return null;
      var wrap = document.createElement('div'); wrap.innerHTML = entry.html;
      var clone = wrap.firstElementChild;
      if (!clone) return null;
      var id = uid();
      return { parent: parent, node: clone, id: id, parentSelector: entry.parentSelector };
    });
    if (entries.some(function (entry) { return !entry; })) {
      ipcRenderer.sendToHost('pe-status', '粘贴位置已失效或锁定，请重新复制元件', guestSession); return;
    }
    // 同一批副本中的 id 引用一并重映射，保持标签和无障碍关联。
    var ids = Object.create(null);
    entries.forEach(function (entry) {
      [entry.node].concat(Array.prototype.slice.call(entry.node.querySelectorAll('*'))).forEach(function (node) {
        node.classList.remove('pe-hover', 'pe-multi-selected', 'pe-copying');
        node.removeAttribute('data-pe-insert');
        if (node.id) { var old = node.id; node.id = old + '-copy-' + entry.id.slice(1); ids[old] = node.id; }
      });
      entry.node.setAttribute('data-pe-insert', entry.id);
    });
    rewriteIdReferences(entries.map(function (entry) { return entry.node; }), ids);
    // 先检查所有副本的父变换，失败时撤回临时插入，避免只粘贴一部分。
    entries.forEach(function (entry) { entry.parent.appendChild(entry.node); entry.matrix = viewportToParentMatrix(entry.node); });
    if (entries.some(function (entry) { return !entry.matrix.valid; })) {
      entries.forEach(function (entry) { entry.node.remove(); });
      ipcRenderer.sendToHost('pe-status', '元件的变换无法换算，无法粘贴', guestSession); return;
    }
    var patches = entries.map(function (entry) {
      var index = Array.prototype.indexOf.call(entry.parent.childNodes, entry.node);
      var state = translateState(entry.node);
      setTranslate(entry.node, movedTranslate({ base: state.base, parentInverse: entry.matrix }, 18, 18), state.important);
      return { id: entry.id, type: 'insert', parentSelector: entry.parentSelector, index: index, html: entry.node.outerHTML, hint: '粘贴元件' };
    });
    emit(patches.length === 1 ? patches[0] : { id: uid(), type: 'batch', patches: patches, hint: '粘贴多个元件' });
    select(null);
    selectedItems = entries.map(function (entry) { return entry.node; });
    select(selectedItems[selectedItems.length - 1], true);
  }
  function reorderEdge(edge) {
    var items = editableSelection();
    if (!items.length || items.length !== selectedItems.length) return;
    beginHistory();
    var parents = [];
    items.forEach(function (item) { if (parents.indexOf(item.parentElement) < 0) parents.push(item.parentElement); });
    var patches = [];
    for (var i = 0; i < parents.length; i++) {
      var parent = parents[i];
      var children = Array.prototype.filter.call(parent.children, function (el) { return !/^pe-(?:overlay|editbox|guides|snap-guides|selection-box)$/.test(el.id || ''); });
      var group = children.filter(function (el) { return items.indexOf(el) >= 0; });
      var others = children.filter(function (el) { return items.indexOf(el) < 0; });
      if (!others.length) continue;
      var safe = children.every(function (el) {
        if (!el.id && !el.hasAttribute('data-pe-insert')) return false;
        try { return document.querySelectorAll(makeSelector(el)).length === 1; } catch (e) { return false; }
      });
      if (!safe || Array.prototype.some.call(parent.childNodes, function (node) { return node.nodeType === 3 && !!node.nodeValue.trim(); })) {
        ipcRenderer.sendToHost('pe-status', '当前同级元件缺少稳定标识或包含混排文字，暂不能安全调整层级', guestSession); return;
      }
      var desired = edge === 'front' ? others.concat(group) : group.concat(others);
      if (desired.every(function (el, n) { return children[n] === el; })) continue;
      patches.push({ type: 'reorder-edge', parentSelector: makeSelector(parent), selectors: group.map(makeSelector), edge: edge });
    }
    if (!patches.length) return;
    patches.forEach(function (patch) {
      var parent = document.querySelector(patch.parentSelector);
      var group = patch.selectors.map(function (selector) { return document.querySelector(selector); });
      if (patch.edge === 'front') group.forEach(function (el) { parent.appendChild(el); });
      else group.slice().reverse().forEach(function (el) { parent.insertBefore(el, parent.firstChild); });
    });
    emit({ id: uid(), type: 'batch', patches: patches, hint: edge === 'front' ? '置于顶层' : '置于底层' });
    refreshOverlay();
  }
  function canSelectCanvas(el) {
    if (!el || el.nodeType !== 1 || el === document.body || el === document.documentElement) return false;
    if (el.closest('#pe-overlay, #pe-editbox, #pe-guides, #pe-snap-guides')) return false;
    if ((typeof isLayerLocked === 'function' && isLayerLocked(el)) || (typeof isLayerHidden === 'function' && isLayerHidden(el))) return false;
    var css = window.getComputedStyle(el), rect = el.getBoundingClientRect();
    return css.display !== 'none' && css.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  }
  function selectAllSiblings() {
    var parent = selected && selected.parentElement || document.body;
    var items = Array.prototype.filter.call(parent.children, canSelectCanvas);
    if (!items.length) return;
    select(null); selectedItems = items; select(items[items.length - 1], true);
    ipcRenderer.sendToHost('pe-status', '已全选当前容器内 ' + items.length + ' 个元件', guestSession);
  }
  function startMarquee(e) {
    var sx = e.clientX, sy = e.clientY, box = null, moved = false;
    function move(event) {
      var left = Math.min(sx, event.clientX), top = Math.min(sy, event.clientY);
      var width = Math.abs(event.clientX - sx), height = Math.abs(event.clientY - sy);
      if (!moved && width + height < 6) return;
      moved = true;
      if (!box) {
        box = document.createElement('div'); box.id = 'pe-selection-box';
        box.style.cssText = 'position:fixed;pointer-events:none;border:1px solid #2f6fed;background:rgba(47,111,237,.12);z-index:2147483002;';
        document.documentElement.appendChild(box);
      }
      box.style.left = left + 'px'; box.style.top = top + 'px'; box.style.width = width + 'px'; box.style.height = height + 'px';
      event.preventDefault(); event.stopPropagation();
    }
    function end(event) {
      document.removeEventListener('mousemove', move, true); document.removeEventListener('mouseup', end, true);
      if (box) box.remove();
      if (!moved) return;
      var left = Math.min(sx, event.clientX), top = Math.min(sy, event.clientY), right = Math.max(sx, event.clientX), bottom = Math.max(sy, event.clientY);
      var items = [];
      Array.prototype.forEach.call(document.body.querySelectorAll('*'), function (node) {
        if (!canSelectCanvas(node)) return;
        var r = node.getBoundingClientRect();
        if (r.left >= left && r.top >= top && r.right <= right && r.bottom <= bottom && !items.some(function (item) { return item.contains(node); })) items.push(node);
      });
      select(null); selectedItems = items; select(items[items.length - 1] || null, true);
      suppressDragClick = true; setTimeout(function () { suppressDragClick = false; }, 0);
      event.preventDefault(); event.stopPropagation();
    }
    document.addEventListener('mousemove', move, true); document.addEventListener('mouseup', end, true);
  }
  function reorderSelected(dir) {
    if (!selected) return;
    var el = selected, p = el.parentElement;
    if (!p) return;
    var kids = Array.prototype.slice.call(p.children);
    var i = kids.indexOf(el);
    var j = i + (dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= kids.length) return;
    beginHistory();
    if (dir < 0) p.insertBefore(el, kids[j]);
    else p.insertBefore(el, kids[j + 1] || null);
    var order = Array.prototype.slice.call(p.children).map(function (c) { return kids.indexOf(c); });
    emit({ id: uid(), type: 'reorder', parentSelector: makeSelector(p), order: order, hint: hint(el) });
    refreshOverlay();
  }
  var placementMode = 'flow', insertionIndicator = null;
  // 原型自身的空元素、表单项和编辑器覆盖层不作为放置容器。
  // 表格和表单子节点必须放进与其标签兼容的祖先容器。
  function customContainerTags(component) {
    if (!component || !component.custom) return null;
    var tag = String(component.html || '').match(/^\s*<([a-z][a-z0-9-]*)[\s/>]/i);
    // SVG 子节点必须在 SVG 命名空间内解析，完整 SVG 根可放入 HTML。
    var name = tag ? tag[1].toLowerCase() : '';
    var svgTags = ['circle', 'ellipse', 'path', 'rect', 'g', 'line', 'polyline', 'polygon', 'defs', 'clippath', 'mask', 'filter', 'lineargradient', 'radialgradient', 'stop', 'pattern', 'symbol', 'use', 'text', 'textpath', 'tspan', 'foreignobject', 'marker'];
    if (name !== 'svg' && (component.namespace === 'http://www.w3.org/2000/svg' || (!component.namespace && svgTags.indexOf(name) >= 0))) return ['SVG'];
    if (name !== 'math' && component.namespace === 'http://www.w3.org/1998/Math/MathML') return ['MATH'];
    var containers = { tr: ['TBODY', 'THEAD', 'TFOOT'], td: ['TR'], th: ['TR'], tbody: ['TABLE'], thead: ['TABLE'], tfoot: ['TABLE'], caption: ['TABLE'], colgroup: ['TABLE'], col: ['COLGROUP'], option: ['SELECT', 'OPTGROUP'], optgroup: ['SELECT'] };
    return tag ? containers[tag[1].toLowerCase()] || null : null;
  }
  function placementContainer(point, fallback, requiredTags) {
    // 覆盖层的手柄可能自行设置 pointer-events:auto，命中检测时连同子节点暂时屏蔽。
    var layers = document.querySelectorAll('#pe-overlay, #pe-overlay *, #pe-editbox, #pe-editbox *, #pe-guides, #pe-guides *, #pe-snap-guides, #pe-snap-guides *, #pe-selection-box, #pe-insert-indicator, #pe-hover-label, #pe-hover-distance');
    var prior = Array.prototype.map.call(layers, function (layer) {
      var value = layer.style.getPropertyValue('pointer-events'), priority = layer.style.getPropertyPriority('pointer-events');
      layer.style.setProperty('pointer-events', 'none', 'important');
      return { layer: layer, value: value, priority: priority };
    });
    var hit = null;
    try { hit = document.elementFromPoint ? document.elementFromPoint(point.x, point.y) : fallback; }
    finally { prior.forEach(function (item) {
      if (item.value) item.layer.style.setProperty('pointer-events', item.value, item.priority);
      else item.layer.style.removeProperty('pointer-events');
    }); }
    var target = hit || fallback;
    if (target && target.nodeType !== 1) target = target.parentElement;
    while (target && target !== document.body && ((target.ownerSVGElement && (!requiredTags || requiredTags.indexOf('SVG') < 0)) ||
      (requiredTags ? requiredTags.indexOf(String(target.tagName).toUpperCase()) < 0 :
        /^(INPUT|IMG|BR|HR|SELECT|TEXTAREA|OPTION|BUTTON|IFRAME|VIDEO|AUDIO|CANVAS|OBJECT|EMBED|SCRIPT|STYLE|LINK|META|TABLE|THEAD|TBODY|TFOOT|TR|COL|COLGROUP)$/.test(target.tagName)) ||
      (target.id && /^pe-/.test(target.id)))) target = target.parentElement;
    return target && document.body.contains(target) ? target : document.body;
  }
  function placementSlot(parent, point) {
    var style = window.getComputedStyle(parent), direction = style.flexDirection || 'row';
    var flex = /flex/.test(style.display);
    var horizontal = flex && /^row/.test(direction);
    var reverse = flex && /-reverse$/.test(direction);
    if (horizontal && style.direction === 'rtl') reverse = !reverse;
    var children = Array.prototype.map.call(parent.children, function (child, index) {
      var cs = window.getComputedStyle(child), rect = child.getBoundingClientRect();
      // 绝对定位和固定定位的子元件不参与布局顺序，不能作为布局插入锚点。
      if (/^pe-/.test(child.id || '') || cs.display === 'none' || cs.visibility === 'hidden' ||
          cs.position === 'absolute' || cs.position === 'fixed' || rect.width <= 0 || rect.height <= 0) return null;
      var order = Number(cs.order || 0);
      return { node: child, index: index, rect: rect, order: Number.isFinite(order) ? order : 0 };
    }).filter(Boolean);
    // Flex 先按 order、再按 DOM 顺序布局，reverse 只改变主轴方向。
    if (flex) children.sort(function (a, b) { return a.order - b.order || a.index - b.index; });
    var line = children;
    if (flex && style.flexWrap && style.flexWrap !== 'nowrap' && children.length) {
      var cross = horizontal ? point.y : point.x, groups = [];
      children.forEach(function (item) {
        var start = horizontal ? item.rect.top : item.rect.left, end = horizontal ? item.rect.bottom : item.rect.right;
        var group = groups.find(function (candidate) { return Math.min(candidate.end, end) > Math.max(candidate.start, start); });
        if (!group) { group = { start: start, end: end, items: [] }; groups.push(group); }
        group.start = Math.min(group.start, start); group.end = Math.max(group.end, end); group.items.push(item);
      });
      groups.sort(function (a, b) {
        var da = cross < a.start ? a.start - cross : cross > a.end ? cross - a.end : 0;
        var db = cross < b.start ? b.start - cross : cross > b.end ? cross - b.end : 0;
        return da - db;
      });
      line = groups[0].items;
    }
    var axis = horizontal ? point.x : point.y, target = null;
    for (var i = 0; i < line.length; i++) {
      var rect = line[i].rect;
      var middle = horizontal ? (rect.left + rect.right) / 2 : (rect.top + rect.bottom) / 2;
      if (reverse ? axis > middle : axis < middle) { target = line[i]; break; }
    }
    var last = line.length ? line[line.length - 1] : null;
    var following = target || (last ? children[children.indexOf(last) + 1] : null);
    var boundary = target ? target.rect : (last ? last.rect : parent.getBoundingClientRect());
    var edge = horizontal ? (target ? (reverse ? boundary.right : boundary.left) : (reverse ? boundary.left : boundary.right)) :
      (target ? (reverse ? boundary.bottom : boundary.top) : (reverse ? boundary.top : boundary.bottom));
    // 插到同 order 组的下一个节点之前，或最后一项之后，避免修改已有组件。
    return { reference: following ? following.node : (last ? last.node.nextSibling : null),
      order: flex ? (following ? following.order : (last ? last.order : 0)) : null,
      horizontal: horizontal, edge: edge, rect: boundary };
  }
  function hideInsertionIndicator() { if (insertionIndicator) insertionIndicator.style.display = 'none'; }
  function showInsertionIndicator(point, fallback) {
    if (placementMode !== 'flow') { hideInsertionIndicator(); return; }
    var requiredTags = customContainerTags(placing || componentDrag);
    var parent = placementContainer(point, fallback, requiredTags);
    if (requiredTags && requiredTags.indexOf(String(parent.tagName).toUpperCase()) < 0) { hideInsertionIndicator(); return; }
    var slot = placementSlot(parent, point), rect = slot.rect;
    if (!insertionIndicator) {
      insertionIndicator = document.createElement('div'); insertionIndicator.id = 'pe-insert-indicator';
      insertionIndicator.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;background:#087e72;box-shadow:0 0 0 1px white;';
      document.documentElement.appendChild(insertionIndicator);
    }
    insertionIndicator.style.display = 'block';
    insertionIndicator.style.left = (slot.horizontal ? slot.edge : rect.left) + 'px';
    insertionIndicator.style.top = (slot.horizontal ? rect.top : slot.edge) + 'px';
    insertionIndicator.style.width = (slot.horizontal ? 3 : Math.max(12, rect.width)) + 'px';
    insertionIndicator.style.height = (slot.horizontal ? Math.max(12, rect.height) : 3) + 'px';
  }
  function insertComponent(component, point, fallback) {
    var requiredTags = customContainerTags(component);
    var parent = placementContainer(point, fallback, requiredTags), original = parent;
    if (requiredTags && requiredTags.indexOf(String(parent.tagName).toUpperCase()) < 0) { ipcRenderer.sendToHost('pe-status', '组件需要放入兼容的表格、表单或图形容器', guestSession); return false; }
    if (requiredTags && placementMode === 'free') { ipcRenderer.sendToHost('pe-status', '此类组件需要跟随布局放置', guestSession); return false; }
    if (isLayerLocked(parent) || isLayerHidden(parent)) { ipcRenderer.sendToHost('pe-status', '目标容器已锁定或隐藏，无法放置组件', guestSession); return false; }
    if (placementMode === 'free') {
      while (parent !== document.body && (!window.getComputedStyle(parent).position || window.getComputedStyle(parent).position === 'static')) parent = parent.parentElement;
      if (parent !== original) ipcRenderer.sendToHost('pe-status', '目标容器未定位，已放入最近的定位祖先或画布', guestSession);
      if (isLayerLocked(parent) || isLayerHidden(parent)) { ipcRenderer.sendToHost('pe-status', '定位祖先已锁定或隐藏，无法放置组件', guestSession); return false; }
    }
    var nodes;
    if (component.custom) {
      // 在无浏览上下文的文档中以容器 innerHTML 解析，保留上下文并阻止 script 运行。
      var inertDocument = document.implementation.createHTMLDocument('');
      var context = inertDocument.createElementNS(parent.namespaceURI, parent.localName);
      context.innerHTML = component.html;
      nodes = Array.prototype.filter.call(context.childNodes, function (node) { return node.nodeType === 1; });
      // 冲突 ID 单独重映射，避免选择器和内部无障碍引用指向原型中的其他节点。
      var ids = Object.create(null), used = Object.create(null), suffix = uid().slice(1);
      nodes.forEach(function (node) {
        [node].concat(Array.prototype.slice.call(node.querySelectorAll('[id]'))).forEach(function (item) {
          if (!item.id) return;
          var old = item.id;
          if (document.getElementById(old) || used[old]) { item.id = old + '-copy-' + suffix; while (document.getElementById(item.id) || used[item.id]) item.id += '-1'; ids[old] = item.id; }
          used[item.id] = true;
        });
      });
      rewriteIdReferences(nodes, ids);
    } else {
      var wrap = document.createElement('div'); wrap.innerHTML = component.html;
      nodes = Array.prototype.slice.call(wrap.children);
    }
    if (!nodes.length) { ipcRenderer.sendToHost('pe-status', '组件内容无效，无法放置', guestSession); return false; }
    var slot = placementMode === 'flow' ? placementSlot(parent, point) : null;
    var reference = slot ? slot.reference : null;
    beginHistory();
    var patches = [], last = null;
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i], id = uid();
      node.setAttribute('data-pe-insert', id);
      if (placementMode === 'free') { node.style.position = 'absolute'; node.style.left = '0px'; node.style.top = '0px'; node.style.margin = '0'; }
      var index = reference ? Array.prototype.indexOf.call(parent.childNodes, reference) : parent.childNodes.length;
      parent.insertBefore(node, reference);
      if (slot && slot.order !== null && Number(window.getComputedStyle(node).order || 0) !== slot.order) {
        // 新节点跟随相邻 flex 项的 order，已有节点及其样式不变。
        node.style.setProperty('order', String(slot.order));
        if (Number(window.getComputedStyle(node).order || 0) !== slot.order) node.style.setProperty('order', String(slot.order), 'important');
      }
      if (placementMode === 'free') {
        var rect = node.getBoundingClientRect(), delta = parentDelta(node, point.x - rect.left, point.y - rect.top);
        if (!delta) {
          nodes.slice(0, i + 1).forEach(function (inserted) { inserted.remove(); });
          ipcRenderer.sendToHost('pe-status', '目标容器的变换无法换算，无法放置组件', guestSession); return false;
        }
        node.style.left = delta.x + 'px'; node.style.top = delta.y + 'px';
      }
      var insertPatch = { id: id, type: 'insert', parentSelector: makeSelector(parent), index: index, html: node.outerHTML, hint: component.name };
      if (component.custom) insertPatch.contextual = true;
      patches.push(insertPatch);
      last = node;
    }
    emit(patches.length === 1 ? patches[0] : { id: uid(), type: 'batch', patches: patches, hint: component.name });
    hideInsertionIndicator();
    select(last); refreshOverlay();
    return true;
  }
  function placeAt(el, event) {
    if (!placing || !el) return;
    if (insertComponent(placing, { x: event.clientX, y: event.clientY }, el)) setPlacing(null);
  }
  function setPlacing(v) {
    placing = v;
    if (!v) hideInsertionIndicator();
    document.documentElement.classList.toggle('pe-placing', !!v);
    ipcRenderer.sendToHost('pe-placing', v ? v.name : null, guestSession);
  }

  // 手动辅助线保存在宿主当前会话中，不作为原型补丁写入 HTML。
  var manualGuides = [], guidesVisible = true, guidesRoot = null, guideDrag = null;
  function guideScroll(axis) { return axis === 'x' ? (window.scrollX || 0) : (window.scrollY || 0); }
  function getManualSnapGuides() {
    var result = { x: [], y: [] };
    if (!guidesVisible || interactMode) return result;
    manualGuides.forEach(function (guide) { result[guide.axis].push(guide.position - guideScroll(guide.axis)); });
    return result;
  }
  function emitGuides() { ipcRenderer.sendToHost('pe-guides', manualGuides.map(function (g) { return { axis: g.axis, position: g.position }; }), guestSession); }
  function renderManualGuides() {
    if (!guidesRoot) return;
    guidesRoot.style.display = guidesVisible && !interactMode ? 'block' : 'none';
    guidesRoot.replaceChildren();
    manualGuides.forEach(function (guide, index) {
      var line = document.createElement('div'), vertical = guide.axis === 'x';
      line.setAttribute('data-guide', String(index));
      line.title = '拖动调整辅助线，双击删除';
      line.style.cssText = 'position:fixed;pointer-events:auto;touch-action:none;' + (vertical
        ? 'top:0;bottom:0;width:9px;cursor:ew-resize;background:linear-gradient(to right,transparent 4px,#ea6d18 4px,#ea6d18 5px,transparent 5px);'
        : 'left:0;right:0;height:9px;cursor:ns-resize;background:linear-gradient(to bottom,transparent 4px,#ea6d18 4px,#ea6d18 5px,transparent 5px);');
      line.style[vertical ? 'left' : 'top'] = (guide.position - guideScroll(guide.axis) - 4) + 'px';
      guidesRoot.appendChild(line);
    });
  }
  function guideElement(target) { return target && target.closest ? target.closest('#pe-guides [data-guide]') : null; }
  function stopGuideEvent(e) {
    e.preventDefault(); e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }
  function beginGuideDrag(e, line) {
    stopGuideEvent(e);
    if (e.button !== 0 || panMode || interactMode) return;
    var index = Number(line.getAttribute('data-guide'));
    var guide = manualGuides[index];
    if (!guide) return;
    var pointer = guide.axis === 'x' ? e.clientX : e.clientY;
    guideDrag = { index: index, axis: guide.axis, offset: guide.position - pointer - guideScroll(guide.axis) };
  }
  function guideMouseMove(e) {
    if (!guideDrag || !manualGuides[guideDrag.index]) return;
    stopGuideEvent(e);
    var axis = guideDrag.axis;
    manualGuides[guideDrag.index].position = Math.round((axis === 'x' ? e.clientX : e.clientY) + guideScroll(axis) + guideDrag.offset);
    renderManualGuides();
  }
  function guideMouseUp(e) {
    if (!guideDrag) return;
    stopGuideEvent(e);
    guideDrag = null; emitGuides();
  }

  // 网格和标尺只属于编辑器，放在 body 外且不接收指针事件。
  var showLayoutGrid = false, showLayoutRuler = false, showLayoutDistance = true;
  var layoutGrid = null, layoutRuler = null, layoutDistance = null, distanceFrame = 0;
  function createLayoutLayer(id, z) {
    var layer = document.createElement('div');
    layer.id = id;
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:' + z + ';';
    document.documentElement.appendChild(layer);
    return layer;
  }
  function renderLayoutVisuals() {
    if (!layoutGrid) layoutGrid = createLayoutLayer('pe-layout-grid', 2147482990);
    layoutGrid.style.display = showLayoutGrid && !interactMode ? 'block' : 'none';
    layoutGrid.style.backgroundImage = 'linear-gradient(to right,rgba(80,100,150,.12) 1px,transparent 1px),linear-gradient(to bottom,rgba(80,100,150,.12) 1px,transparent 1px)';
    layoutGrid.style.backgroundSize = '10px 10px';
    layoutGrid.style.backgroundPosition = (-(window.scrollX || 0)) + 'px ' + (-(window.scrollY || 0)) + 'px';
    if (!layoutRuler) layoutRuler = createLayoutLayer('pe-layout-ruler', 2147482991);
    layoutRuler.style.display = showLayoutRuler && !interactMode ? 'block' : 'none';
    layoutRuler.replaceChildren();
    if (!showLayoutRuler || interactMode) return;
    ['x', 'y'].forEach(function (axis) {
      var horizontal = axis === 'x', scroll = horizontal ? (window.scrollX || 0) : (window.scrollY || 0);
      var extent = horizontal ? window.innerWidth : window.innerHeight;
      var bar = document.createElement('div');
      bar.style.cssText = 'position:fixed;background:rgba(248,250,255,.94);color:#667085;font:9px sans-serif;' + (horizontal ? 'left:0;right:0;top:0;height:18px;border-bottom:1px solid #ccd4e3;' : 'left:0;top:0;bottom:0;width:18px;border-right:1px solid #ccd4e3;');
      for (var p = Math.floor(scroll / 10) * 10; p <= scroll + extent; p += 10) {
        var major = p % 50 === 0, mark = document.createElement('span');
        mark.style.cssText = 'position:absolute;box-sizing:border-box;' + (horizontal ? 'left:' + (p - scroll) + 'px;bottom:0;border-left:1px solid #aab5c8;height:' + (major ? 8 : 4) + 'px;' : 'top:' + (p - scroll) + 'px;right:0;border-top:1px solid #aab5c8;width:' + (major ? 8 : 4) + 'px;');
        if (major) { mark.textContent = String(p); if (horizontal) mark.style.bottom = '7px'; else mark.style.right = '7px'; }
        bar.appendChild(mark);
      }
      layoutRuler.appendChild(bar);
    });
  }
  function clearLayoutDistance() { if (layoutDistance) layoutDistance.replaceChildren(); }
  function renderLayoutDistance() {
    distanceFrame = 0;
    clearLayoutDistance();
    if (!showLayoutDistance || interactMode || !drag || drag.handle !== 'move' || !drag.moved) return;
    var moving = drag.el, rect = moving.getBoundingClientRect(), nearestX = null, nearestY = null;
    if (drag.group && drag.group.length > 1) {
      var groupRects = drag.group.map(function (item) { return item.el.getBoundingClientRect(); });
      rect = { left: Math.min.apply(null, groupRects.map(function (r) { return r.left; })), right: Math.max.apply(null, groupRects.map(function (r) { return r.right; })), top: Math.min.apply(null, groupRects.map(function (r) { return r.top; })), bottom: Math.max.apply(null, groupRects.map(function (r) { return r.bottom; })) };
    }
    var candidates = moving.parentElement ? moving.parentElement.children : [];
    Array.prototype.forEach.call(candidates, function (node) {
      if (selectedItems.some(function (item) { return node === item || node.contains(item) || item.contains(node); }) || node.id === 'pe-overlay' || node.id === 'pe-editbox') return;
      if (isLayerHidden(node)) return;
      var style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return;
      var r = node.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return;
      var dx = r.left >= rect.right ? r.left - rect.right : rect.left >= r.right ? rect.left - r.right : -1;
      var dy = r.top >= rect.bottom ? r.top - rect.bottom : rect.top >= r.bottom ? rect.top - r.bottom : -1;
      if (dx >= 0 && Math.min(rect.bottom, r.bottom) >= Math.max(rect.top, r.top) && (!nearestX || dx < nearestX.distance)) nearestX = { distance: dx, x: r.left >= rect.right ? rect.right : r.right, y: Math.max(rect.top, r.top) };
      if (dy >= 0 && Math.min(rect.right, r.right) >= Math.max(rect.left, r.left) && (!nearestY || dy < nearestY.distance)) nearestY = { distance: dy, x: Math.max(rect.left, r.left), y: r.top >= rect.bottom ? rect.bottom : r.bottom };
    });
    if (!nearestX && !nearestY) return;
    if (!layoutDistance) layoutDistance = createLayoutLayer('pe-layout-distance', 2147482998);
    [nearestX, nearestY].forEach(function (entry) {
      if (!entry) return;
      var label = document.createElement('span');
      label.style.cssText = 'position:fixed;pointer-events:none;background:#e45454;color:#fff;padding:1px 4px;border-radius:3px;font:10px sans-serif;left:' + entry.x + 'px;top:' + entry.y + 'px;';
      label.textContent = Math.round(entry.distance) + ' px';
      layoutDistance.appendChild(label);
    });
  }
  function scheduleLayoutDistance() {
    if (!showLayoutDistance || !drag || distanceFrame) return;
    distanceFrame = window.requestAnimationFrame(renderLayoutDistance);
  }

  function onComponentDragOver(e) {
    if (!componentDrag || interactMode || panMode || editing || !e.dataTransfer) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    showInsertionIndicator({ x: e.clientX, y: e.clientY }, e.target);
  }
  function onComponentDrop(e) {
    if (!componentDrag || interactMode || panMode || editing || !e.dataTransfer) return;
    if (e.dataTransfer.getData('text/plain') !== 'PE_COMPONENT:' + componentDrag.token) return;
    e.preventDefault(); e.stopPropagation();
    var component = componentDrag;
    componentDrag = null;
    insertComponent(component, { x: e.clientX, y: e.clientY }, e.target);
    setPlacing(null);
  }

  function uid() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  // ---------- 画布平移 ----------
  // 平移由宿主移动 webview 完成（移动的是画布本身）。这里不再滚动页面内容：
  // 之前用 window.scrollBy 滚的是原型页面，用户看到的是"翻页面"而不是"拖画布"。
  // 保留 panMode 只为平移期间屏蔽元素选中，避免拖动时误选。

  // ---------- 事件拦截（capture 阶段，先于原型自身监听） ----------
  function onClickCapture(e) {
    // 交互模式：完全放行，原型自己的按钮/链接/脚本照常响应。
    if (interactMode) return;
    if (suppressDragClick) {
      suppressDragClick = false;
      e.preventDefault(); e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      return;
    }
    if (editing) {
      // 原位编辑保留光标行为，同时阻止原型业务点击。
      if (inlineEdit) { e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); }
      return;
    }
    var t = e.target;
    if (placing && !panMode) {
      // 放置时优先穿透编辑器覆盖层，再按实际鼠标坐标定位容器。
      e.preventDefault(); e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      placeAt(t && t.nodeType === 1 ? t : t && t.parentElement, e);
      return;
    }
    if (pickingInteractionTarget) {
      e.preventDefault(); e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      pickingInteractionTarget = false;
      var target = resolveInteractionTarget(t && (t.nodeType === 1 ? t : t.parentElement));
      if (target && !target.closest('#pe-overlay, #pe-guides, #pe-editbox')) {
        ipcRenderer.sendToHost('pe-interaction-target', makeSelector(target), guestSession);
      }
      return;
    }
    if (guideElement(t)) { stopGuideEvent(e); return; }
    if (t && (t.id === 'pe-overlay' || (t.closest && t.closest('#pe-overlay')))) return;
    if (panMode) { e.preventDefault(); e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    if (t && ((typeof isLayerLocked === 'function' && isLayerLocked(t)) || (typeof isLayerHidden === 'function' && isLayerHidden(t)))) return;
    if (e.shiftKey) { toggleMulti(t.nodeType === 1 ? t : t.parentElement); return; }
    select(t.nodeType === 1 ? t : t.parentElement);
  }
  function onDblClickCapture(e) {
    if (interactMode) return;
    var line = guideElement(e.target);
    if (line) {
      stopGuideEvent(e);
      var index = Number(line.getAttribute('data-guide'));
      if (manualGuides[index]) { manualGuides.splice(index, 1); renderManualGuides(); emitGuides(); }
      return;
    }
    if (editing || placing) return;
    if (e.target && ((typeof isLayerLocked === 'function' && isLayerLocked(e.target)) || (typeof isLayerHidden === 'function' && isLayerHidden(e.target)))) { e.preventDefault(); e.stopPropagation(); return; }
    e.preventDefault(); e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    select(e.target.nodeType === 1 ? e.target : e.target.parentElement);
    // 表单控件应通过专属属性面板编辑，不能把文字节点写入 select 等控件。
    if (selected && /^(select|input|textarea)$/.test(selected.tagName.toLowerCase())) return;
    openEditBox();
  }
  function onMouseDownCapture(e) {
    var guideLine = guideElement(e.target);
    if (guideLine) { beginGuideDrag(e, guideLine); return; }
    if (!interactMode) ipcRenderer.sendToHost('pe-context-dismiss', null, guestSession);
    if (pickingInteractionTarget) {
      if (e.button === 0 && e.target && e.target.disabled) {
        e.preventDefault(); e.stopPropagation();
        pickingInteractionTarget = false;
        var pickedTarget = resolveInteractionTarget(e.target);
        if (pickedTarget) ipcRenderer.sendToHost('pe-interaction-target', makeSelector(pickedTarget), guestSession);
      }
      return;
    }
    if (!interactMode && e.target && ((typeof isLayerLocked === 'function' && isLayerLocked(e.target)) || (typeof isLayerHidden === 'function' && isLayerHidden(e.target)))) { e.preventDefault(); e.stopPropagation(); return; }
    // disabled 控件不会触发常规 click，编辑模式下仍允许先选中并恢复其属性。
    if (!interactMode && !panMode && !placing && !editing && e.button === 0 && e.target && e.target.disabled && !e.shiftKey) {
      if (selected !== e.target) { e.preventDefault(); e.stopPropagation(); select(e.target); return; }
    }
    if (interactMode || panMode || placing || editing || e.button !== 0) return;
    // 手柄事件由覆盖层自身处理；Shift 在这里用于等比缩放，不能启动框选。
    if (e.target && e.target.closest && e.target.closest('#pe-overlay')) return;
    if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) { startMarquee(e); return; }
    if (!selected) return;
    var target = e.target;
    if (target && target.nodeType === 1 && selectedItems.some(function (item) { return item.contains(target); })) {
      // Ctrl + 左键长按用于复制，普通左键仍立即开始移动拖拽。
      if (e.ctrlKey) {
        e.preventDefault();
        e.stopPropagation();
        startCopyPress(e);
        return;
      }
      startDrag(e, 'move');
    }
  }
  // 悬停提示和测距层仅存在于编辑器，不参与原型保存。
  var hoveredElement = null, hoverLabel = null, hoverDistance = null, hoverAltState = false;
  function hideHoverFeedback() {
    if (hoverLabel) hoverLabel.style.display = 'none';
    if (hoverDistance) hoverDistance.replaceChildren();
  }
  function renderHoverDistance(target) {
    if (!hoverDistance) hoverDistance = createLayoutLayer('pe-hover-distance', 2147483001);
    hoverDistance.replaceChildren();
    if (!selected || !target || target === selected || !document.body.contains(selected)) return;
    var a = selected.getBoundingClientRect(), b = target.getBoundingClientRect();
    var distances = [];
    if (b.left >= a.right) distances.push({ value: b.left - a.right, x: (a.right + b.left) / 2, y: Math.max(a.top, b.top), axis: '右' });
    else if (a.left >= b.right) distances.push({ value: a.left - b.right, x: (b.right + a.left) / 2, y: Math.max(a.top, b.top), axis: '左' });
    if (b.top >= a.bottom) distances.push({ value: b.top - a.bottom, x: Math.max(a.left, b.left), y: (a.bottom + b.top) / 2, axis: '下' });
    else if (a.top >= b.bottom) distances.push({ value: a.top - b.bottom, x: Math.max(a.left, b.left), y: (b.bottom + a.top) / 2, axis: '上' });
    distances.forEach(function (entry) {
      var label = document.createElement('span');
      label.style.cssText = 'position:fixed;pointer-events:none;background:#e45454;color:#fff;padding:1px 4px;border-radius:3px;font:10px sans-serif;left:' + entry.x + 'px;top:' + entry.y + 'px;';
      label.textContent = entry.axis + ' ' + Math.round(entry.value) + ' px';
      hoverDistance.appendChild(label);
    });
  }
  function showHoverFeedback(target, alt) {
    if (!target || interactMode || panMode || editing || placing || drag) { hideHoverFeedback(); return; }
    var rect = target.getBoundingClientRect();
    if (!hoverLabel) {
      hoverLabel = createLayoutLayer('pe-hover-label', 2147483001);
      hoverLabel.style.inset = 'auto';
      hoverLabel.style.cssText += 'padding:2px 5px;background:#2563a8;color:white;border-radius:3px;font:11px sans-serif;white-space:nowrap;';
    }
    hoverLabel.textContent = target.tagName.toLowerCase() + ' · ' + Math.round(rect.width) + ' × ' + Math.round(rect.height);
    hoverLabel.style.left = Math.max(0, rect.left) + 'px';
    hoverLabel.style.top = Math.max(0, rect.top - 22) + 'px';
    hoverLabel.style.display = 'block';
    if (alt) renderHoverDistance(target); else if (hoverDistance) hoverDistance.replaceChildren();
  }
  function onMouseOver(e) {
    if (interactMode || panMode || editing || placing || drag) return;
    var t = e.target;
    if (!t || t.nodeType !== 1 || t.closest('#pe-overlay, #pe-guides, #pe-editbox')) return;
    if (hoveredElement && hoveredElement !== t) hoveredElement.classList.remove('pe-hover');
    hoveredElement = t;
    hoverAltState = !!e.altKey;
    t.classList.add('pe-hover');
    showHoverFeedback(t, e.altKey);
  }
  function onMouseOut(e) {
    var t = e.target;
    if (t && t.nodeType === 1) t.classList.remove('pe-hover');
    if (hoveredElement === t) { hoveredElement = null; hideHoverFeedback(); }
  }
  function onHoverMove(e) {
    if (!hoveredElement) return;
    // 悬停标签锚定在元件包围盒上，指针在元件内移动不需要重复测量与写 DOM；只有 Alt 状态变化时才重绘。
    if (!!e.altKey === hoverAltState) return;
    hoverAltState = !!e.altKey;
    showHoverFeedback(hoveredElement, e.altKey);
  }
  function onContextMenu(e) {
    if (interactMode || panMode || placing || editing || pickingInteractionTarget || guideElement(e.target)) return;
    if (drag) { cancelDrag(); e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); return; }
    var target = e.target && e.target.nodeType === 1 ? e.target : null;
    if (!target || target.closest('#pe-overlay, #pe-editbox, #pe-guides, #pe-snap-guides, #pe-selection-box') || (typeof isLayerLocked === 'function' && isLayerLocked(target)) || (typeof isLayerHidden === 'function' && isLayerHidden(target))) return;
    e.preventDefault(); e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    if (!selectedItems.some(function (item) { return item.contains(target); })) select(target);
    ipcRenderer.sendToHost('pe-contextmenu', { x: e.clientX, y: e.clientY }, guestSession);
  }
  function onKeyDown(e) {
    // 交互模式：键盘事件也放行给原型（输入框、快捷键等）。
    if (interactMode) return;
    if (drag && e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      cancelDrag(); return;
    }
    if (pickingInteractionTarget && e.key === 'Escape') { e.preventDefault(); pickingInteractionTarget = false; ipcRenderer.sendToHost('pe-status', '已取消选择交互目标', guestSession); return; }
    if (editing) {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); closeEditBox(); }
      else if (inlineEdit && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); commitInlineEdit(); }
      else if (inlineEdit && e.key === 'Enter' && e.shiftKey) {
        // 显式插入换行文本，避免 Chromium 产生临时块元素或遗漏换行。
        e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); insertInlineText('\n');
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      if (placing) setPlacing(null); else if (!panMode && !pickingInteractionTarget) selectParent();
      return;
    }
    if (panMode || placing || pickingInteractionTarget) return;
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); selectChild(); return;
    }
    var shortcut = e.ctrlKey || e.metaKey;
    var key = String(e.key || '').toLowerCase();
    if (shortcut && !e.altKey && key === 'c' && selected) {
      e.preventDefault(); e.stopPropagation(); copySelection(); return;
    }
    if (shortcut && !e.altKey && key === 'a') {
      e.preventDefault(); e.stopPropagation(); selectAllSiblings(); return;
    }
    if (shortcut && !e.altKey && key === 'v' && copiedElements.length) {
      e.preventDefault(); e.stopPropagation(); pasteSelection(); return;
    }
    var directions = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    if (!shortcut && !e.altKey && selected && directions[key]) {
      e.preventDefault(); e.stopPropagation();
      var step = e.shiftKey ? 10 : 1;
      nudgeSelection(directions[key][0] * step, directions[key][1] * step); return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      e.preventDefault(); e.stopPropagation(); removeSelected();
    }
  }

  // 同一控件的连续多选样式修改需要累积，才能合并成一次可重放的撤销记录。
  var multiStyleGroups = Object.create(null);
  var historyViewTimer = null;
  function scheduleHistoryView() {
    if (historyViewTimer) clearTimeout(historyViewTimer);
    historyViewTimer = setTimeout(function () {
      historyViewTimer = null;
      ipcRenderer.sendToHost('pe-history-view', { state: captureViewState() }, guestSession);
    }, 80);
  }
  function captureViewState() {
    var scroll = [];
    Array.prototype.forEach.call(document.querySelectorAll('body *'), function (node) {
      if (!node.scrollLeft && !node.scrollTop) return;
      var selector = makeSelector(node);
      try {
        if (selector && document.querySelectorAll(selector).length === 1) scroll.push({ selector: selector, left: node.scrollLeft, top: node.scrollTop });
      } catch (e) { /* 无法安全识别的容器不保存。 */ }
    });
    var selectors = [];
    selectedItems.forEach(function (item, index) {
      if (document.body.contains(item)) { selectors.push(makeSelector(item)); return; }
      // 重绘替换了节点时，仅恢复原选区中可唯一识别的稳定锚点。
      var anchor = selectionAnchors[index];
      if (!anchor || !anchor.stable) return;
      try {
        var matches = document.querySelectorAll(anchor.selector);
        if (matches.length === 1 && matches[0].tagName === anchor.tag) selectors.push(anchor.selector);
      } catch (e) { /* 不能可靠识别时不恢复该项。 */ }
    });
    return { left: window.scrollX || 0, top: window.scrollY || 0, scroll: scroll, selectors: selectors };
  }
  function restoreViewState(state) {
    if (!state || typeof state !== 'object') return;
    try { window.scrollTo(Number(state.left) || 0, Number(state.top) || 0); } catch (e) { /* 不支持滚动时跳过。 */ }
    (Array.isArray(state.scroll) ? state.scroll : []).forEach(function (item) {
      try {
        var matches = document.querySelectorAll(item.selector);
        if (matches.length === 1) { matches[0].scrollLeft = Number(item.left) || 0; matches[0].scrollTop = Number(item.top) || 0; }
      } catch (e) { /* 失效选择器不能影响其他容器。 */ }
    });
    var items = (Array.isArray(state.selectors) ? state.selectors : []).map(function (selector) {
      try { var matches = document.querySelectorAll(selector); return matches.length === 1 ? matches[0] : null; } catch (e) { return null; }
    }).filter(function (node) { return node && document.body.contains(node) && !isLayerHidden(node) && !isLayerLocked(node); });
    if (items.length > 1) selectLayerItems(items);
    else select(items[0] || null);
  }
  // 仅从原型的样式变量和常见主按钮推断颜色，不修改页面节点。
  function readPrototypeTheme() {
    var names = ['--primary', '--color-primary', '--primary-color', '--primaryColor', '--brand-primary', '--brand-color', '--theme-color', '--el-color-primary', '--ant-primary-color', '--bs-primary'];
    var probe = document.createElement('span');
    function valid(value) {
      value = String(value || '').trim();
      if (!value || /^var\(/i.test(value) || /^(transparent|currentcolor|inherit|initial|unset|revert|revert-layer)$/i.test(value)) return '';
      probe.style.color = ''; probe.style.color = value;
      if (!probe.style.color || /^rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/i.test(probe.style.color)) return '';
      return value;
    }
    var containers = [document.body, document.documentElement];
    for (var i = 0; i < containers.length; i++) {
      if (!containers[i]) continue;
      var style = window.getComputedStyle(containers[i]);
      for (var j = 0; j < names.length; j++) {
        var color = valid(style.getPropertyValue(names[j]));
        if (color) return color;
      }
    }
    // 先扫描明确标记的主按钮，再回退到提交按钮和其他普通按钮。
    var selectors = [
      'button[class*="primary" i], [class*="primary" i] > button, input[class*="primary" i]',
      'input[type="submit"], button[type="submit"]',
      'button'
    ];
    for (var k = 0; k < selectors.length; k++) {
      var buttons = document.querySelectorAll(selectors[k]);
      for (var m = 0; m < buttons.length; m++) {
        if (buttons[m].closest('#pe-overlay, #pe-guides, #pe-editbox')) continue;
        var background = valid(window.getComputedStyle(buttons[m]).backgroundColor);
        if (!background) continue;
        // 普通按钮排除浏览器默认灰色；显式主按钮可使用灰阶主题。
        var rgb = background.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
        if (k > 0 && rgb && Math.max(+rgb[1], +rgb[2], +rgb[3]) - Math.min(+rgb[1], +rgb[2], +rgb[3]) < 8) continue;
        return background;
      }
    }
    return null;
  }

  // 保存组件时只清理克隆节点，避免改变画布中的原型。
  function captureComponent(selector) {
    try {
      var matches = document.querySelectorAll(selector || '');
      if (matches.length !== 1 || !document.body.contains(matches[0])) return null;
      var clone = matches[0].cloneNode(true);
      var overlays = '#pe-overlay, #pe-editbox, #pe-guides, #pe-snap-guides, #pe-selection-box, #pe-hover-label, #pe-hover-distance, #pe-layout-distance, #pe-layout-grid, #pe-layout-ruler, #pe-manual-guides, #pe-insert-indicator, #pe-size-label, #pe-inject-ui';
      function clean(root) {
        Array.prototype.slice.call(root.querySelectorAll(overlays)).forEach(function (node) { node.remove(); });
        var nodes = (root.nodeType === 1 ? [root] : []).concat(Array.prototype.slice.call(root.querySelectorAll('*')));
        nodes.forEach(function (node) {
          Array.prototype.slice.call(node.attributes).forEach(function (attribute) {
            if (/^(?:data-)?pe-/i.test(attribute.name) || (attribute.name === 'id' && /^pe-/i.test(attribute.value))) node.removeAttribute(attribute.name);
          });
          Array.prototype.slice.call(node.classList || []).forEach(function (name) { if (/^pe-/i.test(name)) node.classList.remove(name); });
          if (node.hasAttribute('class') && !node.getAttribute('class').trim()) node.removeAttribute('class');
          if (node.tagName && node.tagName.toLowerCase() === 'template' && node.content) clean(node.content);
        });
      }
      clean(clone);
      return { html: clone.outerHTML, namespace: matches[0].namespaceURI || '' };
    } catch (e) { return null; }
  }

  // ---------- 接收宿主命令 ----------
  ipcRenderer.on('pe-command', function (evt, cmd) {
    // 宿主切换模式/选中态时，未完成的长按应作废旧操作，避免突然冒出副本。
    cancelCopyPress();
    if (cmd && ['applyInteraction', 'applyComponentAttr', 'applyComponentOptions', 'applyText', 'applyPosition', 'applyStyle'].indexOf(cmd.cmd) >= 0) beginHistory();
    switch (cmd && cmd.cmd) {
      case 'component-capture': {
        var componentHtml = captureComponent(cmd.selector);
        ipcRenderer.sendToHost('pe-component-captured', { request: cmd.request, ok: !!componentHtml, html: componentHtml ? componentHtml.html : '', namespace: componentHtml ? componentHtml.namespace : '' }, guestSession);
        break;
      }
      case 'get-prototype-theme':
        ipcRenderer.sendToHost('pe-theme-color', readPrototypeTheme(), guestSession);
        break;
      case 'history-capture':
        ipcRenderer.sendToHost('pe-history-state', { request: cmd.request, state: captureViewState() }, guestSession);
        break;
      case 'history-restore': restoreViewState(cmd.state); break;
      case 'history-apply':
        var applied = applyHistory(cmd);
        ipcRenderer.sendToHost('pe-history-result', { request: cmd.request, ok: applied }, guestSession);
        break;
      case 'edge-panned':
        // 宿主平移画布后，访客视口坐标同步偏移，用同一几何逻辑继续拖拽。
        if (drag && Number.isFinite(cmd.dx) && Number.isFinite(cmd.dy)) {
          drag.sx -= cmd.dx; drag.sy -= cmd.dy;
          applyDragMove();
        }
        break;
      case 'selection-rect': {
        var box = null;
        selectedItems.forEach(function (item) {
          if (!item || !document.body.contains(item)) return;
          var r = item.getBoundingClientRect();
          if (!box) box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
          else { box.left = Math.min(box.left, r.left); box.top = Math.min(box.top, r.top); box.right = Math.max(box.right, r.right); box.bottom = Math.max(box.bottom, r.bottom); }
        });
        if (!box) { ipcRenderer.sendToHost('pe-selection-rect', { ok: false }, guestSession); break; }
        ipcRenderer.sendToHost('pe-selection-rect', { ok: true, x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top }, guestSession);
        break;
      }
      case 'ai-context':
        ipcRenderer.sendToHost('pe-ai-result', Object.assign({ request: cmd.request }, collectAiContext(cmd)), guestSession);
        break;
      case 'ai-preview':
        ipcRenderer.sendToHost('pe-ai-result', Object.assign({ request: cmd.request }, previewAiPatches(cmd)), guestSession);
        break;
      case 'pick-interaction-target':
        if (!interactMode && !panMode && selected) { pickingInteractionType = cmd.actionType || ''; pickingInteractionTarget = true; ipcRenderer.sendToHost('pe-status', '请在画布中点击交互目标，Esc 取消', guestSession); }
        break;
      case 'applyInteraction':
        var interactionTarget;
        try { interactionTarget = cmd.selector ? document.querySelector(cmd.selector) : selected; } catch (e) { interactionTarget = null; }
        var action = cmd.action;
        var validAction = validInteraction(action);
        if (interactionTarget && validAction) {
          if (action === null) interactionTarget.removeAttribute('data-pe-interaction');
          else interactionTarget.setAttribute('data-pe-interaction', JSON.stringify(action));
          emit({ id: uid(), type: 'interaction', selector: makeSelector(interactionTarget), action: action, hint: hint(interactionTarget), liveGroup: cmd.liveGroup, liveRequest: cmd.liveRequest });
          ipcRenderer.sendToHost('pe-status', action ? '交互已设置' : '交互已清除', guestSession);
        } else {
          if (cmd.liveRequest) ipcRenderer.sendToHost('pe-live-failed', cmd.liveRequest, guestSession);
          ipcRenderer.sendToHost('pe-status', '交互设置无效：请检查触发方式、延时、链接和目标元件', guestSession);
        }
        break;
      case 'layers-request': reconcileLayerState(); reconcileLayerGroups(); emitLayers(); break;
      case 'layers-groups': setLayerGroups(cmd.groups); break;
      case 'layer-group-capture':
        ipcRenderer.sendToHost('pe-layer-group-members', selectedItems.filter(function (item) { return document.body.contains(item) && !isLayerLocked(item) && !isLayerHidden(item); }).map(makeSelector), guestSession);
        break;
      case 'layer-select-group': {
        var groupIndex = layerGroups.findIndex(function (group) { return group.id === cmd.id; });
        var groupBinding = groupIndex >= 0 ? layerGroupBindings[groupIndex] : null;
        var groupNodes = groupBinding && !layerGroups[groupIndex].invalid ? groupBinding.members.map(function (member) { return member.node; }) : [];
        if (!selectLayerItems(groupNodes)) ipcRenderer.sendToHost('pe-status', '分组中有元件失效、锁定或隐藏，请检查或重新分组', guestSession);
        break;
      }
      case 'layer-select-many': {
        var groupItems = Array.isArray(cmd.selectors) ? cmd.selectors.map(safeLayerQuery) : [];
        if (!selectLayerItems(groupItems)) ipcRenderer.sendToHost('pe-status', '分组中有元件失效、锁定或隐藏，请检查后再选择', guestSession);
        break;
      }
      case 'clipboard-set':
        copiedElements = Array.isArray(cmd.items) ? cmd.items.filter(function (item) { return item && typeof item.parentSelector === 'string' && typeof item.html === 'string' && typeof item.transform === 'string'; }).slice(0, 100) : [];
        break;
      case 'copy': if (!panMode && !interactMode && !editing) copySelection(); break;
      case 'paste': if (!panMode && !interactMode && !editing) pasteSelection(); break;
      case 'select-all': if (!panMode && !interactMode && !editing) selectAllSiblings(); break;
      case 'front': if (!panMode && !interactMode && !editing) reorderEdge('front'); break;
      case 'back': if (!panMode && !interactMode && !editing) reorderEdge('back'); break;
      case 'layers-state': setLayerState(cmd.state); emitLayers(); break;
      case 'select-parent': if (!editing && !interactMode && !panMode && !placing) selectParent(); break;
      case 'select-child': if (!editing && !interactMode && !panMode && !placing) selectChild(); break;
      case 'select-ancestor': {
        var ancestor = safeLayerQuery(cmd.selector);
        if (!editing && !interactMode && !panMode && !placing && selected && ancestor && ancestor.contains(selected) && isSelectable(ancestor)) select(ancestor);
        break;
      }
      case 'layer-select': {
        var layer = safeLayerQuery(cmd.selector);
        if (layer && document.body.contains(layer) && !isLayerLocked(layer) && !isLayerHidden(layer) && !interactMode) {
          select(layer);
          if (typeof layer.scrollIntoView === 'function') layer.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          emitLayers();
        } else ipcRenderer.sendToHost('pe-status', '图层已锁定、隐藏或不存在，请先解锁或显示', guestSession);
        break;
      }
      case 'layer-move': {
        var movingLayer = safeLayerQuery(cmd.selector);
        if (movingLayer && document.body.contains(movingLayer) && !isLayerLocked(movingLayer) && !isLayerHidden(movingLayer) && !interactMode) {
          select(movingLayer); reorderSelected(cmd.direction === 'up' ? -1 : 1); scheduleLayers();
        }
        break;
      }
      case 'guides-set':
        manualGuides = Array.isArray(cmd.lines) ? cmd.lines.filter(function (g) { return g && (g.axis === 'x' || g.axis === 'y') && Number.isFinite(g.position); }).map(function (g) { return { axis: g.axis, position: g.position }; }) : [];
        renderManualGuides(); break;
      case 'guide-add':
        if (cmd.axis === 'x' || cmd.axis === 'y') {
          manualGuides.push({ axis: cmd.axis, position: Math.round((cmd.axis === 'x' ? window.innerWidth : window.innerHeight) / 2 + guideScroll(cmd.axis)) });
          renderManualGuides(); emitGuides();
        }
        break;
      case 'guide-visible': guidesVisible = !!cmd.on; renderManualGuides(); break;
      case 'guides-clear': manualGuides = []; renderManualGuides(); emitGuides(); break;
      case 'snap':
        snapEnabled = !!cmd.on;
        if (!snapEnabled) clearSnapGuides();
        break;
      case 'layout-grid': showLayoutGrid = !!cmd.on; renderLayoutVisuals(); break;
      case 'layout-ruler': showLayoutRuler = !!cmd.on; renderLayoutVisuals(); break;
      case 'layout-distance': showLayoutDistance = !!cmd.on; if (!showLayoutDistance) clearLayoutDistance(); break;
      case 'placement-mode': placementMode = (cmd.placementMode || cmd.mode) === 'free' ? 'free' : 'flow'; hideInsertionIndicator(); break;
      case 'place':
        placementMode = cmd.placementMode === 'free' ? 'free' : 'flow';
        setPlacing({ html: cmd.html, name: cmd.name, custom: !!cmd.custom, namespace: cmd.namespace || '' }); break;
      case 'prepare-component-drag':
        placementMode = cmd.placementMode === 'free' ? 'free' : 'flow';
        componentDrag = { token: cmd.token, html: cmd.html, name: cmd.name, custom: !!cmd.custom, namespace: cmd.namespace || '' };
        break;
      case 'clear-component-drag':
        if (componentDrag && componentDrag.token === cmd.token) { componentDrag = null; hideInsertionIndicator(); }
        break;
      case 'cancel-place': setPlacing(null); break;
      case 'temporary-pan-end':
        temporaryDrag = false;
        if (cmd.release) temporarySpace = false;
        break;
      case 'escape':
        if (editing) closeEditBox();
        else if (placing) setPlacing(null);
        else if (!interactMode && !panMode) selectParent();
        break;
      case 'delete': removeSelected(); break;
      case 'up': reorderSelected(-1); break;
      case 'down': reorderSelected(1); break;
      case 'edit': openEditBox(); break;
      case 'deselect': select(null); break;
      case 'align': if (!panMode && !interactMode && !placing && !editing) alignSelected(cmd.direction); break;
      case 'layout': if (!panMode && !interactMode && !placing && !editing) layoutSelected(cmd.operation); break;
      case 'pan':
        panMode = !!cmd.on;
        if (panMode) { clearTemporaryPan(); hideHoverFeedback(); if (hoveredElement) hoveredElement.classList.remove('pe-hover'); hoveredElement = null; }
        if (panMode) clearSnapGuides();
        document.documentElement.classList.toggle('pe-pan', panMode);
        if (panMode) select(null);
        renderLayoutVisuals();
        break;
      case 'interact':
        // 交互模式与平移互斥：进入交互时回收平移态，避免 pe-pan 光标与事件屏蔽残留。
        interactMode = !!cmd.on;
        if (interactMode && drag) cancelDrag();
        if (interactMode) { clearTemporaryPan(); hideHoverFeedback(); if (hoveredElement) hoveredElement.classList.remove('pe-hover'); hoveredElement = null; }
        renderLayoutVisuals();
        clearLayoutDistance();
        pickingInteractionTarget = false;
        document.documentElement.setAttribute('data-pe-edit-mode', interactMode ? 'interact' : 'edit');
        applyLayerStyles();
        if (interactMode) clearSnapGuides();
        renderManualGuides();
        if (interactMode) {
          panMode = false;
          document.documentElement.classList.remove('pe-pan');
          select(null);
          // 清掉编辑模式留下的悬停虚线，避免交互时还看到编辑高亮。
          var hovers = document.querySelectorAll('.pe-hover');
          for (var hi = 0; hi < hovers.length; hi++) hovers[hi].classList.remove('pe-hover');
        }
        break;
      case 'applyComponentAttr':
        var attrTarget = cmd.selector ? document.querySelector(cmd.selector) : selected;
        var imageValue = cmd.value == null ? '' : String(cmd.value);
        var imageSafe = !imageValue || (!/^[\u0000-\u0020]|[\u0000-\u001f]/.test(imageValue) &&
          (/^data:/i.test(imageValue) ? /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(imageValue) :
            (/^[a-z][a-z0-9+.-]*:/i.test(imageValue) ? /^https?:/i.test(imageValue) : !/^\/\//.test(imageValue) && imageValue.indexOf('\\') < 0)));
        var allowedAttribute = ['placeholder', 'disabled', 'checked'].indexOf(cmd.name) !== -1 ||
          (cmd.name === 'src' && attrTarget && attrTarget.tagName.toLowerCase() === 'img' && imageSafe);
        if (attrTarget && allowedAttribute) {
          if (cmd.name === 'checked') historyExtras.set(attrTarget, !!attrTarget.checked);
          var attrValue = cmd.value == null || cmd.value === false ? null : String(cmd.value);
          if (attrValue === null) attrTarget.removeAttribute(cmd.name);
          else attrTarget.setAttribute(cmd.name, attrValue);
          if (cmd.name === 'checked') attrTarget.checked = attrValue !== null;
          emit({ id: uid(), type: 'attr', selector: makeSelector(attrTarget), name: cmd.name, value: attrValue, hint: hint(attrTarget), liveGroup: cmd.liveGroup, liveRequest: cmd.liveRequest });
        } else if (cmd.liveRequest) ipcRenderer.sendToHost('pe-live-failed', cmd.liveRequest, guestSession);
        break;
      case 'applyComponentOptions':
        var optionTarget = cmd.selector ? document.querySelector(cmd.selector) : selected;
        if (optionTarget && optionTarget.tagName.toLowerCase() === 'select' && canEditComponentOptions(optionTarget) && Array.isArray(cmd.options)) {
          historyExtras.set(optionTarget, Array.prototype.map.call(optionTarget.options, function (option) { return option.selected; }));
          var options = cmd.options.map(function (o) { return { label: String(o.label || ''), value: String(o.value || ''), disabled: !!o.disabled, selected: !!o.selected }; });
          optionTarget.replaceChildren();
          options.forEach(function (o) {
            var option = document.createElement('option');
            option.textContent = o.label; option.value = o.value;
            option.disabled = o.disabled; option.selected = o.selected;
            if (o.selected) option.setAttribute('selected', '');
            optionTarget.appendChild(option);
          });
          emit({ id: uid(), type: 'options', selector: makeSelector(optionTarget), options: options, hint: hint(optionTarget), liveGroup: cmd.liveGroup, liveRequest: cmd.liveRequest });
        } else if (cmd.liveRequest) ipcRenderer.sendToHost('pe-live-failed', cmd.liveRequest, guestSession);
        break;
      case 'applyText':
        var textTarget = cmd.selector ? document.querySelector(cmd.selector) : selected;
        if (textTarget && typeof cmd.value === 'string') {
          setDirectText(textTarget, cmd.value);
          emit({ id: uid(), type: 'text', selector: makeSelector(textTarget), value: cmd.value, hint: hint(textTarget), liveGroup: cmd.liveGroup, liveRequest: cmd.liveRequest });
          refreshOverlay();
        } else if (cmd.liveRequest) ipcRenderer.sendToHost('pe-live-failed', cmd.liveRequest, guestSession);
        break;
      case 'applyPosition':
        if (!applyPositionCommand(cmd)) {
          ipcRenderer.sendToHost('pe-status', '元件位置或父级变换无法换算', guestSession);
          if (cmd.liveRequest) ipcRenderer.sendToHost('pe-live-failed', cmd.liveRequest, guestSession);
        }
        break;
      case 'applyStyle':
        var styleTarget = cmd.selector ? document.querySelector(cmd.selector) : selected;
        if (styleTarget && cmd.css && Array.isArray(cmd.selectors) && cmd.selectors.length > 1) {
          var targets = cmd.selectors.map(function (selector) {
            try { return document.querySelector(selector); } catch (e) { return null; }
          });
          if (targets.some(function (el) { return !el || !document.body.contains(el) || (typeof isLayerLocked === 'function' && isLayerLocked(el)) || (typeof isLayerHidden === 'function' && isLayerHidden(el)); })) {
            if (cmd.liveRequest) ipcRenderer.sendToHost('pe-live-failed', cmd.liveRequest, guestSession);
            break;
          }
          var key = cmd.liveGroup || uid(), prior = multiStyleGroups[key] || {};
          var allCss = Object.assign({}, prior, cmd.css);
          multiStyleGroups = Object.create(null); multiStyleGroups[key] = allCss;
          targets.forEach(function (el) { Object.keys(cmd.css).forEach(function (k) {
            if (cmd.css[k] === '' || cmd.css[k] == null) el.style.removeProperty(k);
            else el.style.setProperty(k, cmd.css[k], 'important');
          }); });
          emit({ id: uid(), type: 'batch', patches: cmd.selectors.map(function (selector) { return { type: 'style', selector: selector, css: Object.assign({}, allCss), important: true }; }), hint: '批量修改元件样式', liveGroup: cmd.liveGroup, liveRequest: cmd.liveRequest });
          refreshOverlay();
        } else if (styleTarget && cmd.css && !(typeof isLayerLocked === 'function' && isLayerLocked(styleTarget)) && !(typeof isLayerHidden === 'function' && isLayerHidden(styleTarget))) {
          Object.keys(cmd.css).forEach(function (k) {
            if (cmd.css[k] === '' || cmd.css[k] == null) styleTarget.style.removeProperty(k);
            else styleTarget.style.setProperty(k, cmd.css[k], 'important');
          });
          emit({ id: uid(), type: 'style', selector: makeSelector(styleTarget), css: cmd.css, important: true, hint: hint(styleTarget), liveGroup: cmd.liveGroup, liveRequest: cmd.liveRequest });
          refreshOverlay();
        } else if (cmd.liveRequest) ipcRenderer.sendToHost('pe-live-failed', cmd.liveRequest, guestSession);
        break;
      case 'reload-state':
        // 宿主在撤销/重做后重新注入补丁，这里只需清掉选中态。
        select(null);
        break;
      default: break;
    }
  });

  // ---------- 启动 ----------
  function boot() {
    document.documentElement.setAttribute('data-pe-edit-mode', 'edit');
    addUIStyle();
    buildOverlay();
    guidesRoot = document.createElement('div');
    guidesRoot.id = 'pe-guides';
    guidesRoot.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147482999;';
    // 辅助线位于 body 之外，复制页面容器时不会被克隆进原型补丁。
    document.documentElement.appendChild(guidesRoot);
    renderManualGuides();
    window.addEventListener('keydown', temporaryKeyDown, true);
    window.addEventListener('keyup', temporaryKeyUp, true);
    window.addEventListener('mousedown', temporaryMouseDown, true);
    window.addEventListener('mousemove', temporaryMouseMove, true);
    window.addEventListener('mouseup', temporaryMouseUp, true);
    // 在 window 捕获阶段接管参考线，先于原型注册在 document 上的捕获监听器。
    window.addEventListener('mousedown', function (e) { var line = guideElement(e.target); if (line && !placing) beginGuideDrag(e, line); }, true);
    window.addEventListener('click', function (e) { if (!placing && guideElement(e.target)) stopGuideEvent(e); }, true);
    window.addEventListener('dblclick', function (e) { if (!placing && guideElement(e.target)) onDblClickCapture(e); }, true);
    document.addEventListener('mousemove', guideMouseMove, true);
    document.addEventListener('mousemove', scheduleLayoutDistance, true);
    document.addEventListener('mouseup', clearLayoutDistance, true);
    document.addEventListener('mouseup', guideMouseUp, true);
    document.addEventListener('scroll', renderManualGuides, true);
    document.addEventListener('scroll', renderLayoutVisuals, true);
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('pe-runtime-replayed', function (event) {
      if (selectedItems.some(function (item) { return !document.body.contains(item); })) {
        var restored = [];
        selectionAnchors.forEach(function (anchor) {
          if (!anchor.stable) return;
          try {
            var matches = document.querySelectorAll(anchor.selector);
            if (matches.length === 1 && matches[0].tagName === anchor.tag && !isLayerLocked(matches[0]) && !isLayerHidden(matches[0])) restored.push(matches[0]);
          } catch (e) { /* 无法可靠识别时清除选择，避免修改错误元件。 */ }
        });
        selectedItems = restored;
        select(restored[restored.length - 1] || null, true);
      }
      if (Array.isArray(event.detail) && event.detail.length) ipcRenderer.sendToHost('pe-status', '原型重绘后有 ' + event.detail.length + ' 项修改目标失效或不唯一，请保存前检查', guestSession);
      notifyPosition();
    });
    document.addEventListener('mousedown', onMouseDownCapture, true);
    document.addEventListener('mousemove', onCopyPressMove, true);
    document.addEventListener('mousemove', onHoverMove, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Alt') { hoverAltState = true; if (hoveredElement) showHoverFeedback(hoveredElement, true); }
    }, true);
    document.addEventListener('mouseup', cancelCopyPress, true);
    document.addEventListener('keyup', function (e) {
      if (e.key === 'Control') cancelCopyPress();
      if (e.key === 'Alt') { hoverAltState = false; if (hoverDistance) hoverDistance.replaceChildren(); }
    }, true);
    // wheel 在 document 上默认是 passive，必须显式关闭 passive 才能阻止原型页面滚动。
    document.addEventListener('wheel', onWheelCapture, { capture: true, passive: false });
    document.addEventListener('dragover', onComponentDragOver, true);
    document.addEventListener('drop', onComponentDrop, true);
    document.addEventListener('dragleave', function (e) { if (componentDrag && !e.relatedTarget) hideInsertionIndicator(); }, true);
    document.addEventListener('mousemove', function (e) {
      if (placing && !interactMode && !panMode && !editing) showInsertionIndicator({ x: e.clientX, y: e.clientY }, e.target);
    }, true);
    document.addEventListener('dblclick', onDblClickCapture, true);
    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', refreshOverlay, true);
    document.addEventListener('scroll', notifyPosition, true);
    document.addEventListener('scroll', scheduleHistoryView, true);
    document.addEventListener('scroll', invalidateSnapOnScroll, true);
    window.addEventListener('resize', refreshOverlay);
    window.addEventListener('resize', notifyPosition);
    window.addEventListener('scroll', scheduleHistoryView, true);
    window.addEventListener('resize', renderLayoutVisuals);
    // 拖拽中窗口失焦不会收到 mouseup，按取消处理避免卡在预览状态。
    window.addEventListener('blur', function () { if (drag) cancelDrag(); });
    overlay.addEventListener('mousedown', function (e) {
      var h = e.target.getAttribute && e.target.getAttribute('data-h');
      if (h && !placing) startDrag(e, h);
    }, true);
    // 平移模式下不接管拖拽：画布由宿主移动 webview，这里只负责屏蔽点击选中。
    // 原型 render() 整体替换内容区后，选中元素会被重建：按选择器重新定位覆盖层。
    var mo = new MutationObserver(function () { refreshOverlay(); scheduleLayers(); });
    mo.observe(document.body, { childList: true, subtree: true });
    emitLog('inject-ready');
  }

  function startAuthorizedEditor() {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }
  // Electron 中只有主进程核验过的预览 URL 才启用编辑拦截；跳转页保持原有行为。
  if (typeof ipcRenderer.invoke === 'function') {
    if (guestSession) ipcRenderer.invoke('verify-preview-session', guestSession).then(function (result) {
      if (result && result.ok) startAuthorizedEditor();
    }).catch(function () {});
  } else {
    // 离线 DOM 测试桩不提供 invoke；实际 Electron 始终执行上面的校验。
    startAuthorizedEditor();
  }
})();
