/* 修改记录只展示会话中的补丁，不改写原型数据。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEChangeHistory = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var names = { text: '文字', style: '样式', attr: '属性', options: '选项', insert: '插入', delete: '删除', reorder: '调整层级', 'reorder-edge': '调整层级', interaction: '交互', batch: '批量修改' };
  var properties = { width: '宽度', height: '高度', left: '左侧', top: '顶部', translate: '位置', color: '文字颜色', 'background-color': '背景色', 'font-size': '字号', 'font-family': '字体', 'font-weight': '字重', display: '显示方式', opacity: '透明度' };

  function brief(value) {
    var text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return text.length > 60 ? text.slice(0, 60) + '…' : text;
  }
  function summary(patch) {
    if (patch.type === 'style' && patch.css) {
      return Object.keys(patch.css).map(function (key) { return (properties[key] || key) + ' ' + (patch.css[key] == null ? '清除' : brief(patch.css[key])); }).join('，');
    }
    if (patch.type === 'text') return brief(patch.value);
    if (patch.type === 'attr') return brief(patch.name) + ' ' + brief(patch.value);
    if (patch.type === 'options') return Array.isArray(patch.options) ? patch.options.length + ' 个选项' : '';
    if (patch.type === 'insert') return '插入到第 ' + (Number(patch.index || 0) + 1) + ' 个位置';
    if (patch.type === 'reorder-edge') return patch.edge === 'front' ? '置于顶层' : '置于底层';
    if (patch.type === 'interaction') {
      if (!patch.action) return '清除交互';
      if (Array.isArray(patch.action.interactions)) return patch.action.interactions.length + ' 条交互';
      return brief(patch.action.type);
    }
    if (patch.type === 'batch') return (Array.isArray(patch.patches) ? patch.patches.length : 0) + ' 项';
    return '';
  }
  function selectorFor(patch) {
    if (patch.type === 'insert' && patch.id != null) return '[data-pe-insert=' + JSON.stringify(String(patch.id)) + ']';
    if (patch.selector) return patch.selector;
    if (patch.type === 'batch' && Array.isArray(patch.patches)) {
      for (var i = 0; i < patch.patches.length; i++) {
        var selector = selectorFor(patch.patches[i] || {});
        if (selector) return selector;
      }
    }
    return patch.parentSelector || '';
  }
  function references(patch) {
    if (patch.type === 'batch') return (Array.isArray(patch.patches) ? patch.patches : []).reduce(function (all, child) { return all.concat(references(child || {})); }, []);
    var refs = [];
    if (patch.type === 'insert' || patch.type === 'reorder' || patch.type === 'reorder-edge') refs.push({ selector: patch.parentSelector || 'body', role: 'parent' });
    else if (patch.selector) refs.push({ selector: patch.selector, role: 'element' });
    if (patch.type === 'reorder-edge' && Array.isArray(patch.selectors)) patch.selectors.forEach(function (selector) { refs.push({ selector: selector, role: 'element' }); });
    if (patch.type === 'interaction' && patch.action) {
      // 新旧格式都映射到交互目标，显示对应的失效提示。
      var groups = Array.isArray(patch.action.interactions) ? patch.action.interactions : [{ actions: [patch.action] }];
      groups.forEach(function (group) {
        (group && Array.isArray(group.actions) ? group.actions : []).forEach(function (action) {
          if (action && action.type !== 'navigate' && action.type !== 'delay' && action.target) refs.push({ selector: action.target, role: 'interaction-target' });
        });
      });
    }
    return refs;
  }
  function issueText(issue) {
    if (issue.reason === 'ambiguous') return '匹配多个元件（' + issue.count + ' 个）';
    if (issue.reason === 'invalid') return '选择器无效';
    return '目标失效，找不到元件';
  }
  function create(options) {
    var doc = options.document, mount = options.mount;
    function makeButton(className, label, title, handler, iconName) {
      var button = doc.createElement('button');
      button.type = 'button'; button.className = className; button.title = title; button.setAttribute('aria-label', title);
      var icon = doc.defaultView.PEIcons && doc.defaultView.PEIcons.create ? doc.defaultView.PEIcons.create(iconName || 'circle', { size: 14 }) : null;
      if (icon) button.appendChild(icon);
      var text = doc.createElement('span'); text.textContent = label; button.appendChild(text);
      button.addEventListener('click', handler); return button;
    }
    function render(patches, issues) {
      patches = Array.isArray(patches) ? patches : [];
      issues = Array.isArray(issues) ? issues : [];
      var fragment = doc.createDocumentFragment();
      function row(patch, index, childPath) {
        var child = childPath.length > 0;
        patch = patch || {};
        var node = doc.createElement('div'); node.className = child ? 'change-history-child' : 'change-history-row';
        if (!child) node.setAttribute('data-patch-index', String(index));
        var relevant = issues.filter(function (issue) { return references(patch).some(function (ref) { return ref.selector === issue.selector && ref.role === issue.role; }); });
        if (relevant.length) node.classList.add('has-issue');
        var head = doc.createElement('div'); head.className = 'change-history-head';
        var target = selectorFor(patch);
        var label = [names[patch.type] || '修改', brief(patch.hint), summary(patch)].filter(Boolean).join(' · ');
        var select = makeButton('change-history-select', label, target || '没有可定位的元件', function () { if (target) options.onSelect(target); });
        select.disabled = !target; head.appendChild(select);
        var children;
        if (patch.type === 'batch' && Array.isArray(patch.patches) && patch.patches.length) {
          children = doc.createElement('div'); children.className = 'change-history-children'; children.hidden = true;
          var toggle = makeButton('change-history-toggle', '展开', '展开批量修改', function () {
            children.hidden = !children.hidden;
            var expanded = !children.hidden;
            toggle.querySelector('span').textContent = expanded ? '收起' : '展开';
            toggle.setAttribute('aria-label', expanded ? '收起批量修改' : '展开批量修改');
            toggle.title = expanded ? '收起批量修改' : '展开批量修改';
            var icon = toggle.querySelector('svg');
            if (icon) icon.replaceWith(doc.defaultView.PEIcons.create(expanded ? 'chevronDown' : 'chevronRight', { size: 14 }));
            toggle.setAttribute('aria-expanded', String(expanded));
          }, 'chevronRight');
          toggle.setAttribute('aria-expanded', 'false'); head.appendChild(toggle);
          patch.patches.forEach(function (subpatch, subindex) { children.appendChild(row(subpatch, index, childPath.concat(subindex))); });
        }
        // 子项路径相对顶层批量补丁，顶层删除保留原回调形式。
        head.appendChild(makeButton('change-history-delete', '删除', '删除这条修改', function () {
          if (child) options.onDelete(index, childPath.slice());
          else options.onDelete(index);
        }, 'trash'));
        node.appendChild(head);
        if (relevant.length) {
          var message = doc.createElement('div'); message.className = 'change-history-issue';
          message.textContent = relevant.map(issueText).filter(function (value, i, all) { return all.indexOf(value) === i; }).join('；');
          node.appendChild(message);
        }
        if (children) node.appendChild(children);
        return node;
      }
      patches.forEach(function (patch, index) { fragment.appendChild(row(patch, index, [])); });
      if (!patches.length) { var empty = doc.createElement('p'); empty.className = 'change-history-empty'; empty.textContent = '暂无修改记录'; fragment.appendChild(empty); }
      mount.replaceChildren(fragment);
    }
    return { render: render };
  }
  return { create: create };
});
