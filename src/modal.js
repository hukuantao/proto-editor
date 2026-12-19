/* 统一的自绘模态：确认、提示与带选项的对话框，替代 window.confirm / alert。
   支持 Esc 取消、Tab 焦点循环、关闭后恢复焦点，以及多层模态堆叠。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEModal = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var uid = 0;

  function create(options) {
    var doc = (options && options.document) || (typeof document !== 'undefined' ? document : null);
    if (!doc) throw new Error('PEModal 需要 document');
    var stack = [];

    function focusables(node) {
      return Array.prototype.slice.call(node.querySelectorAll(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
      )).filter(function (item) { return !item.hidden; });
    }

    function open(config) {
      config = config || {};
      return new Promise(function (resolve) {
        var id = 'pe-modal-' + (++uid);
        var previous = doc.activeElement;
        var mask = doc.createElement('div');
        mask.className = 'modal-mask pe-modal-mask';
        mask.setAttribute('data-pe-modal', '');
        var dialog = doc.createElement('section');
        dialog.className = 'modal pe-modal' + (config.tone === 'danger' ? ' pe-modal-danger' : '');
        dialog.setAttribute('role', config.alert ? 'alertdialog' : 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', id + '-title');
        dialog.setAttribute('tabindex', '-1');
        var head = doc.createElement('header');
        head.className = 'modal-head';
        var title = doc.createElement('h2');
        title.id = id + '-title';
        title.textContent = config.title || (config.alert ? '提示' : '确认操作');
        head.appendChild(title);
        var closeBtn = doc.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'icon-btn pe-modal-close';
        closeBtn.setAttribute('aria-label', '关闭');
        closeBtn.textContent = '×';
        head.appendChild(closeBtn);
        dialog.appendChild(head);

        var body = doc.createElement('div');
        body.className = 'pe-modal-body';
        if (config.message) {
          var message = doc.createElement('p');
          message.className = 'pe-modal-message';
          message.textContent = String(config.message);
          body.appendChild(message);
        }
        if (config.detail) {
          var detail = doc.createElement('p');
          detail.className = 'pe-modal-detail';
          detail.textContent = String(config.detail);
          body.appendChild(detail);
        }
        if (config.items && config.items.length) {
          var list = doc.createElement('ul');
          list.className = 'pe-modal-items';
          config.items.forEach(function (text) {
            var li = doc.createElement('li');
            li.textContent = String(text);
            list.appendChild(li);
          });
          body.appendChild(list);
        }
        var checkbox = null;
        if (config.checkbox) {
          var label = doc.createElement('label');
          label.className = 'pe-modal-check';
          checkbox = doc.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = !!config.checkbox.checked;
          var labelText = doc.createElement('span');
          labelText.textContent = String(config.checkbox.label || '');
          label.appendChild(checkbox);
          label.appendChild(labelText);
          body.appendChild(label);
        }
        dialog.appendChild(body);

        var foot = doc.createElement('footer');
        foot.className = 'modal-foot';
        var buttons = (config.buttons && config.buttons.length) ? config.buttons : [
          { id: 'cancel', text: config.cancelText || '取消', cancel: true },
          { id: 'ok', text: config.okText || (config.alert ? '知道了' : '确定'), variant: config.alert ? 'primary' : (config.tone === 'danger' ? 'danger' : 'primary') }
        ];
        var buttonEls = {};
        buttons.forEach(function (item) {
          var button = doc.createElement('button');
          button.type = 'button';
          button.textContent = String(item.text || item.id || '');
          if (item.variant) button.className = item.variant === 'primary' ? 'primary' : item.variant;
          button.addEventListener('click', function () { finish(item.id); });
          foot.appendChild(button);
          buttonEls[item.id] = button;
        });
        dialog.appendChild(foot);
        mask.appendChild(dialog);
        doc.body.appendChild(mask);

        var openFlag = true;
        var entry = { mask: mask, finish: function (resultId) { finish(resultId); } };
        stack.push(entry);

        function finish(resultId) {
          if (!openFlag) return;
          openFlag = false;
          doc.removeEventListener('keydown', onKeyDown, true);
          mask.remove();
          var index = stack.indexOf(entry);
          if (index !== -1) stack.splice(index, 1);
          if (previous && previous.focus && previous.isConnected !== false) {
            try { previous.focus(); } catch (e) { /* 焦点恢复失败不影响关闭。 */ }
          }
          var picked = buttons.filter(function (item) { return item.id === resultId; })[0];
          resolve({ id: resultId, checked: !!(checkbox && checkbox.checked), cancel: !picked || !!picked.cancel });
        }

        function onKeyDown(event) {
          if (stack.length && stack[stack.length - 1] !== entry) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            var cancel = buttons.filter(function (item) { return item.cancel; })[0];
            finish(cancel ? cancel.id : null);
            return;
          }
          if (event.key === 'Tab') {
            var items = focusables(dialog);
            if (!items.length) { event.preventDefault(); return; }
            var first = items[0], last = items[items.length - 1];
            var active = doc.activeElement;
            if (event.shiftKey && (active === first || !dialog.contains(active))) {
              event.preventDefault(); last.focus();
            } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
              event.preventDefault(); first.focus();
            }
          }
        }
        doc.addEventListener('keydown', onKeyDown, true);
        closeBtn.addEventListener('click', function () {
          var cancel = buttons.filter(function (item) { return item.cancel; })[0];
          finish(cancel ? cancel.id : null);
        });
        var nonCancel = buttons.filter(function (item) { return !item.cancel; });
        var defaultId = config.defaultId || (nonCancel[0] || buttons[buttons.length - 1]).id;
        try { (buttonEls[defaultId] || dialog).focus(); } catch (e) { /* 焦点失败不影响打开。 */ }
      });
    }

    function confirm(message, config) {
      config = config || {};
      return open(Object.assign({
        title: config.title || '确认操作',
        message: message,
        detail: config.detail,
        tone: config.tone
      }, config, {
        buttons: [
          { id: 'cancel', text: config.cancelText || '取消', cancel: true },
          { id: 'ok', text: config.okText || '确定', variant: config.tone === 'danger' ? 'danger' : 'primary' }
        ]
      })).then(function (result) { return result.id === 'ok'; });
    }

    function alert(message, config) {
      config = config || {};
      return open(Object.assign({
        alert: true,
        title: config.title || '提示',
        message: message,
        detail: config.detail
      }, config, {
        buttons: [{ id: 'ok', text: config.okText || '知道了', variant: 'primary' }]
      })).then(function () {});
    }

    function isOpen() { return stack.length > 0; }

    function close() {
      if (!stack.length) return;
      stack[stack.length - 1].finish(null);
    }

    return { open: open, confirm: confirm, alert: alert, isOpen: isOpen, close: close };
  }

  return { create: create };
});
