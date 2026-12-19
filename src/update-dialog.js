'use strict';
/*
 * 更新对话框：展示版本对比与发布说明，提供下载进度和错误重试。
 * 发布说明按常用 Markdown 子集解析（标题、无序列表、段落、行内加粗与代码），
 * 所有内容通过 DOM 节点与 textContent 写入，避免将远端文本当作 HTML 注入。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEUpdateDialog = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  function appendInline(parent, text) {
    var doc = parent.ownerDocument;
    var pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
    var last = 0, match;
    while ((match = pattern.exec(text))) {
      if (match.index > last) parent.appendChild(doc.createTextNode(text.slice(last, match.index)));
      var token = match[0];
      if (token.charAt(0) === '*') {
        var strong = doc.createElement('strong');
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else {
        var code = doc.createElement('code');
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      }
      last = match.index + token.length;
    }
    if (last < text.length) parent.appendChild(doc.createTextNode(text.slice(last)));
  }

  function renderNotes(container, text) {
    var doc = container.ownerDocument;
    container.replaceChildren();
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var i = 0;
    while (i < lines.length) {
      var line = lines[i].trim();
      if (!line) { i++; continue; }
      var heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        var level = Math.min(4, heading[1].length + 2);
        var title = doc.createElement('h' + level);
        appendInline(title, heading[2]);
        container.appendChild(title);
        i++;
        continue;
      }
      if (/^[-*]\s+/.test(line)) {
        var ul = doc.createElement('ul');
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          var li = doc.createElement('li');
          appendInline(li, lines[i].replace(/^\s*[-*]\s+/, ''));
          ul.appendChild(li);
          i++;
        }
        container.appendChild(ul);
        continue;
      }
      var p = doc.createElement('p');
      var buffer = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s+|[-*]\s+)/.test(lines[i])) {
        buffer.push(lines[i].trim());
        i++;
      }
      appendInline(p, buffer.join(' '));
      container.appendChild(p);
    }
    return container;
  }

  function formatSize(bytes) {
    var n = Number(bytes) || 0;
    if (n <= 0) return '';
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  function formatDate(value) {
    if (!value) return '';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '';
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function create(options) {
    var doc = options.document;
    var mask = null, previousFocus = null, handlers = {}, info = null;
    var els = {}, downloading = false;

    function onKeyDown(event) {
      if (!mask) return;
      if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault();
        if (event.stopImmediatePropagation) event.stopImmediatePropagation();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      var focusable = mask.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled)');
      if (!focusable.length) return;
      var first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
    }

    function close() {
      if (!mask) return;
      doc.removeEventListener('keydown', onKeyDown, true);
      mask.remove();
      mask = null;
      els = {};
      if (previousFocus && previousFocus.isConnected && previousFocus.focus) previousFocus.focus();
      previousFocus = null;
    }

    function setDownloading(flag) {
      downloading = !!flag;
      if (!mask) return;
      els.primary.disabled = downloading;
      els.primary.textContent = downloading ? '正在下载…' : (info.canInstall ? '立即下载并安装' : '前往发布页下载');
      els.later.textContent = downloading ? '后台下载' : '稍后';
      els.bar.hidden = !downloading;
      if (downloading) {
        els.msg.hidden = true;
        els.msg.classList.remove('error');
      }
    }

    function setProgress(received, total) {
      if (!mask) return;
      var done = Number(received) || 0, all = Number(total) || 0;
      var percent = all > 0 ? Math.max(0, Math.min(100, Math.round(done / all * 100))) : 0;
      els.bar.hidden = false;
      els.fill.style.width = percent + '%';
      els.bar.setAttribute('aria-valuenow', String(percent));
      els.primary.textContent = '正在下载 ' + percent + '%';
      els.msg.hidden = false;
      els.msg.classList.remove('error');
      els.msg.textContent = all > 0
        ? '正在下载更新 ' + percent + '%（' + formatSize(done) + ' / ' + formatSize(all) + '）'
        : '已下载 ' + formatSize(done);
    }

    function setError(message) {
      downloading = false;
      if (!mask) return;
      els.primary.disabled = false;
      els.primary.textContent = '重试下载';
      els.later.textContent = '稍后';
      els.bar.hidden = true;
      els.msg.hidden = !message;
      els.msg.classList.toggle('error', !!message);
      els.msg.textContent = String(message || '');
    }

    function open(result, nextHandlers) {
      if (mask) close();
      info = result || {};
      handlers = nextHandlers || {};
      downloading = false;
      previousFocus = doc.activeElement;

      mask = doc.createElement('div');
      mask.className = 'modal-mask update-mask';
      mask.id = 'update-mask';
      var dialog = doc.createElement('section');
      dialog.className = 'modal update-dialog';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'update-title');

      var head = doc.createElement('header');
      head.className = 'modal-head update-head';
      var titleWrap = doc.createElement('div');
      titleWrap.className = 'update-title-wrap';
      var title = doc.createElement('h2');
      title.id = 'update-title';
      title.textContent = '发现新版本';
      var versions = doc.createElement('div');
      versions.className = 'update-versions';
      var from = doc.createElement('span');
      from.className = 'update-version is-current';
      from.textContent = 'v' + (info.current || '');
      var arrow = doc.createElement('span');
      arrow.className = 'update-arrow';
      arrow.textContent = '→';
      arrow.setAttribute('aria-hidden', 'true');
      var to = doc.createElement('span');
      to.className = 'update-version is-latest';
      to.textContent = 'v' + (info.latest || '');
      versions.appendChild(from);
      versions.appendChild(arrow);
      versions.appendChild(to);
      titleWrap.appendChild(title);
      titleWrap.appendChild(versions);
      var closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'icon-btn update-close';
      closeBtn.setAttribute('aria-label', '关闭更新提示');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', close);
      head.appendChild(titleWrap);
      head.appendChild(closeBtn);

      var body = doc.createElement('div');
      body.className = 'update-body';
      var meta = doc.createElement('div');
      meta.className = 'update-meta';
      var published = formatDate(info.publishedAt);
      if (published) {
        var date = doc.createElement('span');
        date.className = 'update-date';
        date.textContent = '发布于 ' + published;
        meta.appendChild(date);
      }
      var size = formatSize(info.asset && info.asset.size);
      if (size) {
        var sizeText = doc.createElement('span');
        sizeText.className = 'update-size';
        sizeText.textContent = '安装包 ' + size;
        meta.appendChild(sizeText);
      }
      if (info.url && handlers.onOpenPage) {
        var link = doc.createElement('button');
        link.type = 'button';
        link.className = 'update-link';
        link.textContent = '查看发布页';
        link.addEventListener('click', function () { handlers.onOpenPage(); });
        meta.appendChild(link);
      }
      if (meta.childNodes.length) body.appendChild(meta);

      var notes = doc.createElement('div');
      notes.className = 'update-notes';
      if (info.notes) renderNotes(notes, info.notes);
      else {
        var empty = doc.createElement('p');
        empty.textContent = '本次更新包含若干修复与体验改进。';
        notes.appendChild(empty);
      }
      body.appendChild(notes);

      var bar = doc.createElement('div');
      bar.className = 'update-progress';
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', '更新下载进度');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      bar.hidden = true;
      var fill = doc.createElement('span');
      fill.className = 'update-progress-fill';
      bar.appendChild(fill);
      body.appendChild(bar);

      var msg = doc.createElement('p');
      msg.className = 'update-msg';
      msg.setAttribute('role', 'status');
      msg.hidden = true;
      body.appendChild(msg);

      var foot = doc.createElement('footer');
      foot.className = 'modal-foot update-foot';
      var later = doc.createElement('button');
      later.type = 'button';
      later.id = 'update-later';
      later.textContent = '稍后';
      later.addEventListener('click', close);
      var primary = doc.createElement('button');
      primary.type = 'button';
      primary.id = 'update-confirm';
      primary.className = 'primary';
      primary.textContent = info.canInstall ? '立即下载并安装' : '前往发布页下载';
      primary.addEventListener('click', function () {
        if (downloading) return;
        if (info.canInstall && handlers.onInstall) handlers.onInstall();
        else if (handlers.onOpenPage) handlers.onOpenPage();
      });
      foot.appendChild(later);
      foot.appendChild(primary);

      dialog.appendChild(head);
      dialog.appendChild(body);
      dialog.appendChild(foot);
      mask.appendChild(dialog);
      els = { mask: mask, dialog: dialog, primary: primary, later: later, bar: bar, fill: fill, msg: msg };
      doc.body.appendChild(mask);
      doc.addEventListener('keydown', onKeyDown, true);
      if (primary.focus) primary.focus();
    }

    return {
      open: open,
      close: close,
      setDownloading: setDownloading,
      setProgress: setProgress,
      setError: setError,
      isOpen: function () { return !!mask; }
    };
  }

  return { create: create, renderNotes: renderNotes, formatSize: formatSize };
});
