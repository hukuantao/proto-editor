/* 属性面板数值输入的标签拖动与方向键调整。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PENumericControls = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function install(options) {
    var doc = options.document, root = options.root || doc, win = doc.defaultView;
    var drag = null, keyChanged = new WeakSet();

    // 数值字段与标签可能由组件属性动态创建，事件使用委托方式处理。
    Array.prototype.forEach.call(root.querySelectorAll('input[type="number"]'), function (input) {
      var label = input.closest('label');
      if (!label && input.id) label = Array.prototype.find.call(root.querySelectorAll('label[for]'), function (item) { return item.htmlFor === input.id; });
      if (!label && input.previousElementSibling && input.previousElementSibling.tagName === 'SPAN') label = input.previousElementSibling;
      if (!label && input.parentElement && input.parentElement.previousElementSibling && input.parentElement.previousElementSibling.tagName === 'LABEL') label = input.parentElement.previousElementSibling;
      if (!label) return;
      var handle = label.querySelector('span') || label;
      handle.style.cursor = 'ew-resize';
      if (!handle.title) handle.title = '按住左右拖动调整数值';
    });

    function isNumberInput(input) {
      return !!input && input.tagName === 'INPUT' && input.type === 'number' && !input.disabled && !input.readOnly;
    }
    function inputForLabel(target) {
      if (!target || target.nodeType !== 1 || target.closest('input,textarea,select,button')) return null;
      var label = target.closest('label,span');
      if (!label || !root.contains(label)) return null;
      var input = null;
      if (label.tagName === 'LABEL' && label.htmlFor) input = doc.getElementById(label.htmlFor);
      if (!isNumberInput(input)) input = label.querySelector('input[type="number"]');
      if (!isNumberInput(input) && label.tagName === 'SPAN' && label.parentElement) {
        input = label.parentElement.querySelector('input[type="number"]');
      }
      if (!isNumberInput(input) && label.tagName === 'LABEL' && label.nextElementSibling) {
        var next = label.nextElementSibling;
        input = isNumberInput(next) ? next : next.querySelector('input[type="number"]');
      }
      return isNumberInput(input) && root.contains(input) ? input : null;
    }
    function bounded(input, value) {
      var min = input.min !== '' ? Number(input.min) : -Infinity;
      var max = input.max !== '' ? Number(input.max) : Infinity;
      if (Number.isFinite(min)) value = Math.max(min, value);
      if (Number.isFinite(max)) value = Math.min(max, value);
      // 保留小数同时消除浮点加减产生的尾数。
      return Math.round(value * 1e8) / 1e8;
    }
    function changeValue(input, value) {
      var next = String(bounded(input, value));
      if (input.value === next) return false;
      input.value = next;
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
      return true;
    }
    function finishDrag(cancel) {
      if (!drag) return;
      var active = drag;
      drag = null;
      if (cancel && active.changed) {
        active.input.value = active.original;
        active.input.dispatchEvent(new win.Event('input', { bubbles: true }));
      }
      if (active.changed) active.input.dispatchEvent(new win.Event('change', { bubbles: true }));
      else if (!cancel && active.input.focus) active.input.focus();
    }
    root.addEventListener('mousedown', function (event) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return;
      var input = inputForLabel(event.target);
      if (!input) return;
      var start = Number(input.value);
      if (input.value === '' || !Number.isFinite(start)) start = 0;
      drag = { input: input, startX: event.clientX, start: start, original: input.value, changed: false };
      event.preventDefault();
    });
    win.addEventListener('mousemove', function (event) {
      if (!drag) return;
      var delta = Math.round(event.clientX - drag.startX);
      if (!delta && !drag.changed) return;
      if (changeValue(drag.input, drag.start + delta)) drag.changed = true;
      event.preventDefault();
    });
    win.addEventListener('mouseup', function () { finishDrag(false); });
    win.addEventListener('blur', function () { finishDrag(true); });
    doc.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && drag) {
        event.preventDefault(); event.stopPropagation();
        if (event.stopImmediatePropagation) event.stopImmediatePropagation();
        finishDrag(true); return;
      }
      var input = event.target;
      if (!isNumberInput(input) || !root.contains(input) || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || event.ctrlKey || event.metaKey || event.altKey) return;
      var base = input.value === '' ? 0 : Number(input.value);
      if (!Number.isFinite(base)) return;
      var delta = (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1);
      if (changeValue(input, base + delta)) keyChanged.add(input);
      // 禁止浏览器原生步进再次修改数值。
      event.preventDefault();
    }, true);
    doc.addEventListener('keyup', function (event) {
      if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || !keyChanged.has(event.target)) return;
      keyChanged.delete(event.target);
      event.target.dispatchEvent(new win.Event('change', { bubbles: true }));
    }, true);
    return { cancel: function () { finishDrag(true); } };
  }

  return { install: install };
});
