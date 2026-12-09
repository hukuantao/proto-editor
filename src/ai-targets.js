/* 模型下拉：本机 agent 与服务商模型的目标键、分组、填充与默认选中。AI 页签与设置对话框共用。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PEAiTargets = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  // 服务商 id 不含冒号，模型名可能含冒号：只按前两个冒号切分。
  function keyOf(target) {
    if (!target) return '';
    return target.type === 'cli' ? 'cli:' + target.id : 'provider:' + target.providerId + ':' + target.model;
  }
  function parse(key) {
    var text = String(key || '');
    if (text.indexOf('cli:') === 0 && text.length > 4) return { type: 'cli', id: text.slice(4) };
    if (text.indexOf('provider:') === 0) {
      var rest = text.slice(9), at = rest.indexOf(':');
      if (at > 0 && at < rest.length - 1) return { type: 'provider', providerId: rest.slice(0, at), model: rest.slice(at + 1) };
    }
    return null;
  }
  function list(agents, providers) {
    var groups = [{ label: '本机 Agent', items: (agents || []).map(function (a) {
      return { key: 'cli:' + a.id, target: { type: 'cli', id: a.id }, label: a.label, name: a.label, available: !!a.available, reason: a.reason || '', kind: 'cli', agentId: a.id };
    }) }];
    (providers || []).forEach(function (p) {
      var items = (p.models || []).filter(function (m) { return m.enabled; }).map(function (m) {
        var target = { type: 'provider', providerId: p.id, model: m.id };
        return { key: keyOf(target), target: target, label: m.id, name: p.name + ' · ' + m.id, available: true, reason: '', kind: 'provider', providerName: p.name };
      });
      if (items.length) groups.push({ label: p.name, items: items });
    });
    return groups;
  }
  function flatten(groups) { return (groups || []).reduce(function (all, g) { return all.concat(g.items); }, []); }
  function fill(doc, select, groups, emptyText) {
    var nodes = groups.filter(function (g) { return g.items.length; }).map(function (g) {
      var group = doc.createElement('optgroup');
      group.label = g.label;
      g.items.forEach(function (item) {
        var option = doc.createElement('option');
        option.value = item.key;
        option.textContent = item.label + (item.available ? '' : '（' + (item.reason || '不可用') + '）');
        option.disabled = !item.available;
        group.appendChild(option);
      });
      return group;
    });
    if (!flatten(groups).some(function (i) { return i.available; })) {
      var empty = doc.createElement('option');
      empty.value = ''; empty.textContent = emptyText;
      nodes.unshift(empty);
    }
    select.replaceChildren.apply(select, nodes);
  }
  function preferred(groups, target) {
    var items = flatten(groups).filter(function (i) { return i.available; });
    var key = keyOf(target);
    return items.filter(function (i) { return i.key === key; })[0] || items[0] || null;
  }
  return { keyOf: keyOf, parse: parse, list: list, flatten: flatten, fill: fill, preferred: preferred };
});
