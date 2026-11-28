/* 编辑器结果提示与快捷键速查。所有文字通过 textContent 写入。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEFeedback = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function create(options) {
    var doc = options.document, win = doc.defaultView, dialog = null, previousFocus = null;
    var toastRegion = doc.createElement('div');
    toastRegion.className = 'pe-toast-region';
    toastRegion.setAttribute('aria-label', '操作提示');
    doc.body.appendChild(toastRegion);

    // 样式放在模块内以避免调用方必须维护额外的独立文件。
    if (!doc.getElementById('pe-feedback-style')) {
      var style = doc.createElement('style');
      style.id = 'pe-feedback-style';
      style.textContent = '.pe-toast-region{position:fixed;right:16px;bottom:40px;z-index:10000;display:flex;flex-direction:column;gap:8px;max-width:min(400px,calc(100vw - 32px));pointer-events:none}' +
        '.pe-toast{pointer-events:auto;display:flex;align-items:flex-start;gap:12px;padding:10px 12px;border:1px solid #9ebfc0;border-radius:8px;background:#f4fffc;color:#183d3c;box-shadow:0 4px 18px #102b3033;font:13px/1.45 sans-serif;overflow-wrap:anywhere}' +
        '.pe-toast-error{background:#fff1f0;border-color:#dc9996;color:#8b2925}.pe-toast span{flex:1;min-width:0}.pe-toast button,.pe-help-close{border:0;background:transparent;color:inherit;font-size:19px;line-height:1;cursor:pointer;padding:0 2px}' +
        '.pe-help-mask{position:fixed;inset:0;z-index:10001;display:grid;place-items:center;padding:16px;background:#14252ec2}' +
        '.pe-help-dialog{width:min(640px,100%);max-height:min(84vh,710px);display:flex;flex-direction:column;overflow:hidden;border:1px solid #b9cccd;border-radius:13px;background:#fff;color:#263c42;box-shadow:0 20px 50px #0b222859;font:13px/1.5 sans-serif}' +
        '.pe-help-header{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #d4e0e1}.pe-help-header h2{margin:0;font-size:17px}' +
        '.pe-help-content{overflow:auto;min-height:0;padding:8px 16px 16px}.pe-help-group h3{margin:12px 0 5px;font-size:13px;color:#10695e}.pe-help-row{display:flex;justify-content:space-between;gap:16px;padding:5px 0;border-bottom:1px solid #edf2f2}.pe-help-row kbd{flex:none;border-radius:4px;padding:1px 5px;background:#e8f3f1;font:12px monospace;color:#155e54}.pe-help-row span{min-width:0;overflow-wrap:anywhere}';
      (doc.head || doc.documentElement).appendChild(style);
    }

    function toast(message, config) {
      var isError = !!(config && config.error);
      var item = doc.createElement('div'), text = doc.createElement('span'), close = doc.createElement('button');
      item.className = 'pe-toast' + (isError ? ' pe-toast-error' : '');
      item.setAttribute('role', isError ? 'alert' : 'status');
      text.textContent = String(message == null ? '' : message);
      close.type = 'button'; close.textContent = '×'; close.setAttribute('aria-label', '关闭提示');
      item.appendChild(text); item.appendChild(close); toastRegion.appendChild(item);
      var timer = null;
      function dismiss() { if (timer != null) win.clearTimeout(timer); item.remove(); }
      close.addEventListener('click', dismiss);
      if (!isError) timer = win.setTimeout(dismiss, 4500);
      return item;
    }

    function closeHelp() {
      if (!dialog) return;
      doc.removeEventListener('keydown', onHelpKey, true);
      dialog.remove(); dialog = null;
      if (previousFocus && previousFocus.isConnected && previousFocus.focus) previousFocus.focus();
      previousFocus = null;
    }
    function onHelpKey(event) {
      if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault(); event.stopPropagation();
        if (event.stopImmediatePropagation) event.stopImmediatePropagation();
        closeHelp();
      }
    }
    function groupName(action) {
      if (['open', 'save', 'save-as', 'preview', 'pick-browser', 'default-browser'].indexOf(action) >= 0) return '文件';
      if (['undo', 'redo', 'delete', 'cancel-place'].indexOf(action) >= 0) return '编辑';
      if (/^(zoom-|mode-|toggle-)/.test(action)) return '视图';
      return '其他';
    }
    function openHelp(actions, mapping, format) {
      if (dialog) closeHelp();
      previousFocus = doc.activeElement;
      dialog = doc.createElement('div'); dialog.className = 'pe-help-mask';
      var panel = doc.createElement('section'); panel.className = 'pe-help-dialog';
      panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', '快捷键速查');
      var header = doc.createElement('header'); header.className = 'pe-help-header';
      var title = doc.createElement('h2'); title.textContent = '快捷键速查';
      var close = doc.createElement('button'); close.type = 'button'; close.className = 'pe-help-close';
      close.textContent = '×'; close.setAttribute('aria-label', '关闭快捷键速查'); close.addEventListener('click', closeHelp);
      header.appendChild(title); header.appendChild(close); panel.appendChild(header);
      var content = doc.createElement('div'); content.className = 'pe-help-content';
      var groups = { '文件': [], '编辑': [], '视图': [], '其他': [] };
      (Array.isArray(actions) ? actions : []).forEach(function (action) {
        if (!action || !action.action || !mapping || !mapping[action.action]) return;
        var value = mapping[action.action];
        groups[groupName(action.action)].push({ label: action.label || action.action, key: format ? format(value) : value });
      });
      groups['鼠标手势'] = [
        { label: '缩放画布', key: 'Ctrl + 滚轮' },
        { label: '临时平移画布', key: '空格 + 拖动 / 鼠标中键拖动' },
        { label: '多选元件', key: 'Shift + 单击 / 拖动' },
        { label: '等比缩放元件', key: 'Shift + 拖动手柄' },
        { label: '从中心缩放元件', key: 'Alt + 拖动手柄' },
        { label: '查看元件间距', key: 'Alt + 悬停' },
        { label: '复制并拖动元件', key: 'Ctrl + 左键长按后拖动' },
        { label: '原位编辑文本', key: '双击；Enter 提交，Shift + Enter 换行' }
      ];
      groups['画布按键'] = [
        { label: '选中父级、取消放置或取消文字编辑', key: 'Esc' },
        { label: '选中第一个可选子元件', key: 'Enter' },
        { label: '微调选中元件', key: '方向键 / Shift + 方向键' }
      ];
      Object.keys(groups).forEach(function (name) {
        if (!groups[name].length) return;
        var section = doc.createElement('section'), heading = doc.createElement('h3');
        section.className = 'pe-help-group'; heading.textContent = name; section.appendChild(heading);
        groups[name].forEach(function (entry) {
          var row = doc.createElement('div'), label = doc.createElement('span'), key = doc.createElement('kbd');
          row.className = 'pe-help-row'; label.textContent = entry.label; key.textContent = entry.key;
          row.appendChild(label); row.appendChild(key); section.appendChild(row);
        });
        content.appendChild(section);
      });
      panel.appendChild(content); dialog.appendChild(panel); doc.body.appendChild(dialog);
      dialog.addEventListener('click', function (event) { if (event.target === dialog) closeHelp(); });
      doc.addEventListener('keydown', onHelpKey, true);
      close.focus();
      return panel;
    }
    return { toast: toast, openHelp: openHelp, closeHelp: closeHelp, isHelpOpen: function () { return !!dialog; } };
  }
  return { create: create };
});
