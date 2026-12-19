'use strict';
/* 统一自绘模态：确认、复选框、Esc 取消、焦点循环与多层堆叠。 */
const assert = require('assert');
const { JSDOM } = require('jsdom');
const PEModal = require('../src/modal');

(async function () {
  const dom = new JSDOM('<button id="trigger">打开</button>');
  const doc = dom.window.document, win = dom.window;
  const modal = PEModal.create({ document: doc });
  const trigger = doc.getElementById('trigger');
  trigger.focus();

  // 确认对话框：默认焦点在主按钮，点击后返回 true。
  const pending = modal.confirm('确定覆盖？', { title: '保存修改', okText: '保存' });
  assert.strictEqual(modal.isOpen(), true);
  const mask = doc.querySelector('[data-pe-modal]');
  assert.ok(mask && mask.classList.contains('modal-mask'));
  assert.strictEqual(mask.querySelector('.pe-modal-message').textContent, '确定覆盖？');
  const buttons = mask.querySelectorAll('.modal-foot button');
  assert.strictEqual(buttons.length, 2);
  assert.strictEqual(doc.activeElement, buttons[1], '默认焦点应在主按钮');
  buttons[1].click();
  assert.strictEqual(await pending, true);
  assert.strictEqual(modal.isOpen(), false);
  assert.strictEqual(doc.activeElement, trigger, '关闭后恢复焦点');

  // Esc 取消，checkbox 状态随结果返回。
  const pending2 = modal.open({
    title: '保存', message: '即将写入', items: ['文字：新标题', '样式：color'],
    checkbox: { label: '以后不再显示', checked: false },
    buttons: [{ id: 'cancel', text: '取消', cancel: true }, { id: 'save', text: '保存', variant: 'primary' }]
  });
  const mask2 = doc.querySelector('[data-pe-modal]');
  assert.strictEqual(mask2.querySelectorAll('.pe-modal-items li').length, 2);
  mask2.querySelector('.pe-modal-check input').checked = true;
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  const result2 = await pending2;
  assert.strictEqual(result2.id, 'cancel');
  assert.strictEqual(result2.cancel, true);
  assert.strictEqual(result2.checked, true);
  assert.strictEqual(doc.querySelector('[data-pe-modal]'), null);

  // Tab 焦点循环；多层堆叠时只处理最上层。
  const top = modal.confirm('第一层');
  const topMask = doc.querySelector('[data-pe-modal]');
  const closeBtn = topMask.querySelector('.pe-modal-close');
  closeBtn.focus();
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
  const lastButton = topMask.querySelectorAll('.modal-foot button')[1];
  assert.strictEqual(doc.activeElement, lastButton, 'Shift+Tab 应循环到最后一个可聚焦元素');
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  assert.strictEqual(doc.activeElement, closeBtn, 'Tab 应从最后一个可聚焦元素循环回第一个');
  const second = modal.confirm('第二层');
  doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(await second, false, 'Esc 只关闭最上层');
  assert.strictEqual(doc.querySelectorAll('[data-pe-modal]').length, 1);
  modal.close();
  assert.strictEqual(await top, false);
  assert.strictEqual(doc.querySelector('[data-pe-modal]'), null);

  console.log('统一自绘模态检查通过');
})().catch(function (error) { console.error(error); process.exitCode = 1; });
