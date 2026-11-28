/* 页面列表和同目录跳转地址选择。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEPagesPanel = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  function create(options) {
    var doc = options.document;
    options.select.addEventListener('change', function () {
      if (!this.value) return;
      options.input.value = this.value;
      options.input.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
      this.value = '';
    });
    function setPages(pages, current) {
      options.mount.replaceChildren(); options.select.replaceChildren();
      var placeholder = doc.createElement('option'); placeholder.value = ''; placeholder.textContent = '选择同目录页面…'; options.select.appendChild(placeholder);
      pages.forEach(function (page) {
        var button = doc.createElement('button'); button.type = 'button'; button.textContent = page.name; button.title = page.path;
        if (page.path.toLowerCase() === String(current || '').toLowerCase()) button.setAttribute('aria-current', 'page');
        button.addEventListener('click', function () { if (page.path !== current) options.open(page.path); });
        options.mount.appendChild(button);
        var item = doc.createElement('option'); item.value = page.href; item.textContent = page.name; options.select.appendChild(item);
      });
      if (!pages.length) { var empty = doc.createElement('p'); empty.textContent = '暂无同目录页面'; options.mount.appendChild(empty); }
    }
    setPages([], '');
    return { setPages: setPages };
  }
  return { create: create };
});
