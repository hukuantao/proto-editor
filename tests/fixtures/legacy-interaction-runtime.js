/*
 * 原型编辑器的重放运行时。
 * 该文件会被注入到目标 HTML 的 </body> 前，负责在页面每次重绘后重新应用编辑补丁。
 * 目标原型使用 innerHTML 整体替换内容区，仅靠静态改 DOM 会丢失改动，
 * 因此必须监听 DOM 变化并幂等地重放全部补丁。
 */
(function () {
  'use strict';
  if (window.__PE_RUNTIME_READY__) return;
  window.__PE_RUNTIME_READY__ = true;

  // 编辑预览态用 __PE_PATCHES__，保存后的文件用 __PROTO_EDITOR_PATCHES__，二者兼容。
  var PATCHES = window.__PE_PATCHES__ || window.__PROTO_EDITOR_PATCHES__ || [];
  // 编辑预览中的补丁会持续变化；宿主同步最新快照供重绘恢复使用。
  window.__PE_SET_PATCHES__ = function (patches) { if (Array.isArray(patches)) PATCHES = patches; };
  // 交互状态不属于编辑补丁；重绘时仅恢复本次预览中已触发的状态。
  var interactionState = Object.create(null);
  // 回到编辑模式后不再把上次试交互状态当作可重放状态，避免覆盖后续编辑。
  var modeObserver = new MutationObserver(function () {
    if (document.documentElement.getAttribute('data-pe-edit-mode') === 'edit') resetInteractionState();
  });
  modeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-pe-edit-mode'] });

  function safeLink(value) {
    if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f\\]/.test(value)) return null;
    value = value.trim();
    if (value.indexOf('//') === 0) return null;
    var scheme = value.match(/^([a-z][a-z0-9+.-]*):/i);
    if (scheme && !/^https?$/i.test(scheme[1])) return null;
    try {
      var url = new URL(value, window.location.href);
      if (scheme && url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      return value;
    } catch (e) { return null; }
  }

  function q(sel) {
    if (!sel) return null;
    try { return document.querySelector(sel); } catch (e) { return null; }
  }
  function qa(sel) {
    if (!sel) return [];
    try { return Array.prototype.slice.call(document.querySelectorAll(sel)); } catch (e) { return []; }
  }

  // 只诊断补丁指向，不修改原型；保存前暴露失效或不唯一的选择器。
  function inspectPatches(patches) {
    var issues = [], seen = Object.create(null), interactions = Object.create(null);
    function check(selector, role) {
      if (!selector) return;
      var count;
      try { count = document.querySelectorAll(selector).length; }
      catch (e) { count = -1; }
      if (count === 1) return;
      var reason = count < 0 ? 'invalid' : count === 0 ? 'missing' : 'ambiguous';
      var key = role + '|' + selector + '|' + reason;
      if (!seen[key]) { seen[key] = true; issues.push({ selector: selector, role: role, reason: reason, count: Math.max(0, count) }); }
    }
    function visit(p) {
      if (!p || typeof p !== 'object') return;
      if (p.type === 'batch') { if (Array.isArray(p.patches)) p.patches.forEach(visit); return; }
      if (p.type === 'insert' || p.type === 'reorder' || p.type === 'reorder-edge') check(p.parentSelector || 'body', 'parent');
      else check(p.selector, 'element');
      if (p.type === 'reorder-edge' && Array.isArray(p.selectors)) p.selectors.forEach(function (selector) { check(selector, 'element'); });
      if (p.type === 'interaction' && p.selector) interactions[p.selector] = p.action;
    }
    if (Array.isArray(patches)) patches.forEach(visit);
    Object.keys(interactions).forEach(function (selector) {
      var action = interactions[selector];
      if (action && action.type !== 'navigate') check(action.target, 'interaction-target');
    });
    return issues;
  }
  window.__PE_INSPECT_PATCHES__ = inspectPatches;

  // 修改元素的第一个直接文本节点，避免破坏其内部图标/子元素。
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

  function captureInteractionBaseline(state, el) {
    if (state.baseline && state.baseline.node === el) return;
    var textNodes = Array.prototype.filter.call(el.childNodes, function (node) { return node.nodeType === 3; });
    state.baseline = {
      node: el, textNodes: textNodes.map(function (node) { return { node: node, value: node.nodeValue }; }),
      value: 'value' in el ? el.value : undefined,
      display: el.style.getPropertyValue('display'), priority: el.style.getPropertyPriority('display')
    };
  }
  function resetInteractionState() {
    Object.keys(interactionState).forEach(function (selector) {
      var state = interactionState[selector], base = state.baseline, el = base && base.node;
      if (!el || !document.documentElement.contains(el)) return;
      if (state.text !== undefined) {
        var tag = el.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') {
          if (el.value === state.text) el.value = base.value;
        } else {
          var direct = Array.prototype.filter.call(el.childNodes, function (node) { return node.nodeType === 3; });
          if (direct.map(function (node) { return node.nodeValue; }).join('') === state.text) {
            if (!base.textNodes.length && direct.length === 1) direct[0].remove();
            else base.textNodes.forEach(function (entry) { if (entry.node.parentNode === el) entry.node.nodeValue = entry.value; });
          }
        }
      }
      if (state.display !== undefined && el.style.getPropertyValue('display') === (state.display || '') && el.style.getPropertyPriority('display') === (state.priority || '')) {
        if (base.display) el.style.setProperty('display', base.display, base.priority);
        else el.style.removeProperty('display');
      }
    });
    interactionState = Object.create(null);
  }
  window.__PE_RESET_INTERACTIONS__ = resetInteractionState;
  function restoreInteractionState() {
    Object.keys(interactionState).forEach(function (selector) {
      var el = q(selector), state = interactionState[selector];
      if (!el) return;
      captureInteractionBaseline(state, el);
      if (state.text !== undefined) {
        var tag = el.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') el.value = state.text;
        else setDirectText(el, state.text);
      }
      if (state.display !== undefined) {
        if (state.display === null) el.style.removeProperty('display');
        else el.style.setProperty('display', state.display, state.priority || '');
      }
    });
  }

  // 委托监听仅注册一次，保留原型上已有的事件监听器。
  document.addEventListener('click', function (event) {
    if (document.documentElement.getAttribute('data-pe-edit-mode') === 'edit') return;
    var source = event.target && event.target.closest && event.target.closest('[data-pe-interaction]');
    if (!source) return;
    var action;
    try { action = JSON.parse(source.getAttribute('data-pe-interaction')); } catch (e) { return; }
    if (!action || typeof action !== 'object') return;
    if (action.type === 'navigate') {
      var link = safeLink(action.value);
      if (link) { event.preventDefault(); window.location.assign(link); }
      return;
    }
    if (!['show', 'hide', 'text'].includes(action.type) || typeof action.target !== 'string') return;
    var target = q(action.target);
    if (!target) return;
    var state = interactionState[action.target] || {};
    captureInteractionBaseline(state, target);
    if (action.type === 'text') state.text = String(action.value == null ? '' : action.value);
    else if (action.type === 'hide') {
      if (state.display !== 'none') {
        state.previousDisplay = target.style.getPropertyValue('display');
        state.previousPriority = target.style.getPropertyPriority('display');
      }
      state.display = 'none'; state.priority = 'important';
    } else {
      state.display = state.previousDisplay || null; state.priority = state.previousPriority || '';
      if (state.display === null) {
        target.style.removeProperty('display');
        if (window.getComputedStyle(target).display === 'none') { state.display = 'block'; state.priority = 'important'; }
      }
    }
    interactionState[action.target] = state;
    restoreInteractionState();
  }, true);

  function applyPatch(p) {
    if (!p) return;
    var el = p.selector ? q(p.selector) : null;
    switch (p.type) {
      case 'interaction':
        if (el) {
          if (!p.action) el.removeAttribute('data-pe-interaction');
          else el.setAttribute('data-pe-interaction', JSON.stringify(p.action));
        }
        break;
      case 'batch':
        if (Array.isArray(p.patches)) p.patches.forEach(applyPatch);
        break;
      case 'text':
        if (el) setDirectText(el, String(p.value == null ? '' : p.value));
        break;
      case 'style':
        if (el && p.css) {
          Object.keys(p.css).forEach(function (k) {
            if (p.css[k] == null) el.style.removeProperty(k);
            else el.style.setProperty(k, p.css[k], p.important ? 'important' : '');
          });
        }
        break;
      case 'delete':
        if (el) el.style.setProperty('display', 'none', 'important');
        break;
      case 'insert': {
        var parent = p.parentSelector ? q(p.parentSelector) : document.body;
        if (!parent) break;
        var wrap = document.createElement('div');
        wrap.innerHTML = p.html || '';
        var nodes = Array.prototype.slice.call(wrap.childNodes);
        var existing = qa('[data-pe-insert="' + p.id + '"]');
        // 单根组件仍在正确父节点时保留实例，避免页面自身重绘触发补丁重放后丢失输入和组件状态。
        if (nodes.length === 1 && nodes[0].nodeType === 1 && existing.length === 1 && existing[0].parentNode === parent) {
          var live = existing[0];
          var withoutLive = Array.prototype.slice.call(parent.childNodes).filter(function (node) { return node !== live; });
          var wantedIndex = Math.max(0, Math.min(withoutLive.length, p.index || 0));
          var reference = withoutLive[wantedIndex] || null;
          if (live.nextSibling !== reference) parent.insertBefore(live, reference);
          break;
        }
        // 节点缺失或多根片段仍按原始插入补丁重建。
        existing.forEach(function (n) { n.remove(); });
        nodes.forEach(function (n) {
          if (n.nodeType === 1) n.setAttribute('data-pe-insert', p.id);
        });
        var index = Math.max(0, Math.min(parent.childNodes.length, p.index || 0));
        nodes.reverse().forEach(function (n) { parent.insertBefore(n, parent.childNodes[index] || null); });
        break;
      }
      case 'reorder': {
        var parent = p.parentSelector ? q(p.parentSelector) : null;
        if (!parent) break;
        var kids = Array.prototype.slice.call(parent.children);
        var order = p.order || [];
        if (order.length !== kids.length) break;
        var valid = order.every(function (i) { return typeof i === 'number' && kids[i]; });
        if (!valid) break;
        var same = order.every(function (idx, i) { return kids[i] === kids[idx]; });
        if (same) break;
        order.forEach(function (idx) { parent.appendChild(kids[idx]); });
        break;
      }
      case 'reorder-edge': {
        var edgeParent = p.parentSelector ? q(p.parentSelector) : null;
        if (!edgeParent || !Array.isArray(p.selectors) || !p.selectors.length || (p.edge !== 'front' && p.edge !== 'back')) break;
        var selectedNodes = p.selectors.map(function (selector) {
          var matches = qa(selector);
          return matches.length === 1 && matches[0].parentElement === edgeParent ? matches[0] : null;
        });
        if (selectedNodes.some(function (node) { return !node; }) || new Set(selectedNodes).size !== selectedNodes.length) break;
        var children = Array.prototype.slice.call(edgeParent.children).filter(function (node) { return node.id !== 'pe-overlay' && node.id !== 'pe-editbox'; });
        var moving = children.filter(function (node) { return selectedNodes.indexOf(node) >= 0; });
        if (moving.length !== selectedNodes.length) break;
        var remainder = children.filter(function (node) { return selectedNodes.indexOf(node) < 0; });
        var targetOrder = p.edge === 'front' ? remainder.concat(moving) : moving.concat(remainder);
        if (targetOrder.every(function (node, index) { return node === children[index]; })) break;
        if (p.edge === 'front') moving.forEach(function (node) { edgeParent.appendChild(node); });
        else moving.reverse().forEach(function (node) { edgeParent.insertBefore(node, edgeParent.firstChild); });
        break;
      }
      case 'options':
        if (el && el.tagName.toLowerCase() === 'select' && el.getAttribute('data-pe-kind') === 'select' && Array.isArray(p.options) &&
          Array.prototype.every.call(el.children, function (child) {
            return child.tagName.toLowerCase() === 'option' && child.children.length === 0 &&
              Array.prototype.every.call(child.attributes, function (a) { return ['value', 'selected', 'disabled'].indexOf(a.name) !== -1; });
          })) {
          // DOM 变化会触发重放；选项配置未变时保留用户交互产生的当前选中项。
          var unchanged = el.children.length === p.options.length && Array.prototype.every.call(el.children, function (option, i) {
            var def = p.options[i];
            return option.tagName.toLowerCase() === 'option' && option.textContent === String(def.label || '') &&
              option.value === String(def.value || '') && option.disabled === !!def.disabled && option.defaultSelected === !!def.selected;
          });
          if (unchanged) break;
          el.replaceChildren();
          p.options.forEach(function (o) {
            var option = document.createElement('option');
            option.textContent = String(o.label || ''); option.value = String(o.value || '');
            option.disabled = !!o.disabled; option.selected = !!o.selected;
            if (o.selected) option.setAttribute('selected', '');
            el.appendChild(option);
          });
        }
        break;
      case 'attr':
        if (el) {
          if (p.value == null) el.removeAttribute(p.name);
          else el.setAttribute(p.name, p.value);
          if (p.name === 'checked' && 'checked' in el) el.checked = p.value != null;
        }
        break;
      default:
        break;
    }
  }

  function applyAll(patches) {
    (patches || []).forEach(applyPatch);
    restoreInteractionState();
  }

  var applying = false;
  var timer = null;
  var replayObservers = [];
  function schedule() {
    if (applying) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () {
      applying = true;
      try {
        applyAll(PATCHES);
        if (window.__PE_NO_OBSERVER__) document.dispatchEvent(new CustomEvent('pe-runtime-replayed', { detail: inspectPatches(PATCHES) }));
      }
      catch (e) { console.warn('[proto-editor] replay error', e); }
      finally {
        // 清掉本次重放同步产生的记录，而不是屏蔽后续 60ms 的真实原型更新。
        replayObservers.forEach(function (observer) { observer.takeRecords(); });
        applying = false;
      }
    }, 60);
  }

  function removedPatchTarget(records) {
    var selectors = [];
    function collect(p) {
      if (!p) return;
      if (p.type === 'batch') { if (Array.isArray(p.patches)) p.patches.forEach(collect); return; }
      var s = p.type === 'insert' || p.type === 'reorder' || p.type === 'reorder-edge' ? p.parentSelector : p.selector;
      if (s && selectors.indexOf(s) < 0) selectors.push(s);
      if (p.type === 'interaction' && p.action && p.action.target && selectors.indexOf(p.action.target) < 0) selectors.push(p.action.target);
      if (p.type === 'insert' && p.id) selectors.push('[data-pe-insert="' + p.id + '"]');
    }
    PATCHES.forEach(collect);
    var structural = selectors.some(function (selector) { return /:nth-(?:child|of-type)\(/.test(selector); });
    return records.some(function (record) {
      var parent = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (parent && parent.closest && parent.closest('#pe-overlay, #pe-editbox, #pe-guides, #pe-snap-guides, #pe-selection-box')) return false;
      return Array.prototype.some.call(record.removedNodes, function (node) {
        if (node.nodeType !== 1 || node.id === 'pe-overlay' || node.id === 'pe-guides' || node.id === 'pe-snap-guides') return false;
        // 被移除的节点已脱离祖先，body > ... :nth-child 路径无法再 matches；保守重检一次。
        if (structural) return true;
        return selectors.some(function (selector) {
          try { return node.matches(selector) || !!node.querySelector(selector); } catch (e) { return false; }
        });
      });
    });
  }

  function init() {
    applyAll(PATCHES);
    // 编辑器预览态下由注入层直接改 DOM，无需常驻观察器；保存后的文件才需要它跟随重绘。
    if (window.__PE_NO_OBSERVER__) {
      window.__PE_REPLAY__ = function () { applyAll(PATCHES); };
      // 只有受补丁影响的节点被原型移除时才恢复，避免编辑器自己的普通 DOM 更新触发重放。
      var previewObserver = new MutationObserver(function (records) {
        if (!applying && removedPatchTarget(records)) schedule();
      });
      previewObserver.observe(document.body, { childList: true, subtree: true });
      replayObservers.push(previewObserver);
      return;
    }
    var mo = new MutationObserver(function () { schedule(); });
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    replayObservers.push(mo);
    window.__PE_REPLAY__ = function () { schedule(); };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
