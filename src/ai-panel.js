/* AI 页签：会话、进度、待确认清单和 Ctrl+K 浮层。只通过注入的 api/host 与外界交互，便于 jsdom 测试。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEAiPanel = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var LOGIN_HINT = { claude: '请在终端运行 claude 并输入 /login 完成登录后重试', codex: '请在终端运行 codex login 完成登录后重试' };
  var CUSTOM_MODEL = '@custom';
  var EDIT_QUICK_PLACEHOLDER = '让 AI 修改元件或提问，Enter 发送，Esc 关闭';
  var CREATE_QUICK_PLACEHOLDER = '描述要创建的原型，Enter 生成，Esc 关闭';
  var ROLE_LABELS = { user: '用户：', assistant: 'AI 助手', system: '系统', error: '出错了' };
  // 输入区的快捷指令：点一下填入输入框，可继续编辑后再发送。
  var TEMPLATES = ['优化配色与层次', '统一圆角和间距', '加大标题字号', '改成主按钮样式', '调整布局对齐'];
  var SCOPE_OPTIONS = [{ value: 'auto', label: '自动（选中 + 页面大纲）' }, { value: 'selected', label: '仅所选元件' }];
  function create(options) {
    var doc = options.document, mount = options.mount, api = options.api, host = options.host, protocol = options.protocol, targets = options.targets;
    // starting：ai-run 回复尚未处理；early 暂存这期间到达的事件；runItem 记录本次运行的目标（用于进度与登录提示）。
    var state = { phase: 'idle', agents: [], groups: [], starting: false, early: [], runItem: null, settings: null, selection: null, history: [], sessionId: '', requestId: '', startedAt: 0,
      lastProgress: '', timer: null, instruction: '', context: null, refs: null, docKey: '', retried: false, message: '', items: [], previewId: '', busy: false, discarding: false, sending: false, pendingNotified: false,
      quickMode: 'edit', createdHtml: '', stream: null, scope: 'auto', attachments: [], quickAttachments: [], instructionImages: [] };
    // modelPreferences：本机 CLI agent 的模型偏好；requestSelection：发送时锁定的目标、模式与会话轮次，格式重试沿用。
    var modelPreferences = {}, requestSelection = null;
    var seq = 0, sessionSeq = 0, listSeq = 0, sessionChanging = false, savingCreated = false, sessionMismatch = false;
    var createdHtmlWarned = false;
    var sessionsAvailable = ['listSessions', 'loadSession', 'newSession', 'appendSession', 'deleteSession'].every(function (method) {
      return typeof api[method] === 'function';
    });
    function el(tag, cls, text) { var node = doc.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; }
    function button(id, text, cls) { var node = el('button', cls || '', text); node.type = 'button'; node.id = id; return node; }
    function iconEl(name, size) {
      var icons = doc.defaultView && doc.defaultView.PEIcons;
      return icons && typeof icons.create === 'function' ? icons.create(name, { size: size || 16 }) : null;
    }
    // 顶部图标按钮：有图标脚本时只放图标并用 title/aria-label 说明，缺失时退回文字，避免空按钮。
    function iconButton(id, iconName, label) {
      var node = button(id, '', 'ai-icon-btn');
      node.title = label; node.setAttribute('aria-label', label);
      var icon = iconEl(iconName, 17);
      if (icon) node.appendChild(icon); else node.textContent = label;
      return node;
    }
    var IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp';
    function imageUrl(image) { return 'data:' + image.mediaType + ';base64,' + image.data; }
    // 解析粘贴或文件选择得到的 data URL；只接受协议允许的图片类型。
    function dataUrlToImage(url, name) {
      var match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(url || ''));
      return match ? { mediaType: match[1], data: match[2], name: name || '' } : null;
    }
    function readImageFile(file) {
      return new Promise(function (resolve) {
        var Reader = (doc.defaultView && doc.defaultView.FileReader) || (typeof FileReader !== 'undefined' ? FileReader : null);
        if (!Reader || !file) { resolve(null); return; }
        try {
          var reader = new Reader();
          reader.onload = function () { resolve(dataUrlToImage(String(reader.result || ''), file.name)); };
          reader.onerror = function () { resolve(null); };
          reader.readAsDataURL(file);
        } catch (e) { resolve(null); }
      });
    }
    // 从剪贴板取图片文件；只识别 image/*，没有时返回空数组。
    function clipboardImageFiles(event) {
      var data = event && event.clipboardData;
      if (!data) return [];
      var files = [];
      if (data.items && data.items.length) {
        for (var i = 0; i < data.items.length; i++) {
          var item = data.items[i];
          if (item && item.kind === 'file' && /^image\//i.test(item.type || '') && typeof item.getAsFile === 'function') {
            var file = item.getAsFile();
            if (file) files.push(file);
          }
        }
      }
      if (!files.length && data.files && data.files.length) {
        for (var j = 0; j < data.files.length; j++) {
          if (/^image\//i.test(data.files[j].type || '')) files.push(data.files[j]);
        }
      }
      return files;
    }

    // 下拉值是 ai-targets 的目标键（cli:claude、provider:<id>:<模型>）；id 沿用 ai-agent 以兼容既有样式与测试。
    var agentSelect = el('select', 'ai-agent'); agentSelect.id = 'ai-agent'; agentSelect.setAttribute('aria-label', '模型');
    var newSessionButton = iconButton('ai-new-session', 'plus', '新会话');
    var historyButton = sessionsAvailable ? iconButton('ai-sessions', 'history', '历史会话') : null;
    var createButton = iconButton('ai-create', 'sparkles', 'AI 新建原型');
    var settingsToggle = iconButton('ai-settings-toggle', 'settings', 'AI 设置');
    var header = el('div', 'ai-header');
    var titleWrap = el('div', 'ai-title');
    var titleIcon = iconEl('sparkles', 16);
    if (titleIcon) titleWrap.appendChild(titleIcon);
    titleWrap.appendChild(el('span', 'ai-title-text', 'AI 助手'));
    var headerActions = el('div', 'ai-actions');
    headerActions.append(newSessionButton);
    if (historyButton) headerActions.appendChild(historyButton);
    headerActions.append(createButton, settingsToggle);
    header.append(titleWrap, headerActions);
    // 选中本机 agent 时才显示：在该 agent 内再选模型（CLI 默认、预设或自定义）。服务商模型已在上面的下拉中选定。
    var modelSelect = el('select'); modelSelect.id = 'ai-model'; modelSelect.disabled = true; modelSelect.setAttribute('aria-label', 'CLI 模型');
    var modelRow = el('label', 'ai-model-row'); modelRow.append(el('span', 'ai-label', 'CLI 模型'), modelSelect); modelRow.hidden = true;
    var modelCustom = el('input'); modelCustom.id = 'ai-model-custom'; modelCustom.type = 'text'; modelCustom.hidden = true;
    modelCustom.placeholder = '输入模型名称'; modelCustom.setAttribute('aria-label', '自定义模型');
    var target = el('div', 'ai-target'); target.id = 'ai-target';
    var scopeSelect = el('select', 'ai-scope'); scopeSelect.id = 'ai-scope'; scopeSelect.setAttribute('aria-label', '上下文范围');
    SCOPE_OPTIONS.forEach(function (opt) { var option = el('option', '', opt.label); option.value = opt.value; scopeSelect.appendChild(option); });
    var contextRow = el('div', 'ai-context-row'); contextRow.append(target, scopeSelect);
    var log = el('div', 'ai-log'); log.id = 'ai-log'; log.setAttribute('aria-live', 'polite');
    // 空状态只在没有任何消息时显示，放在 #ai-log 之外，避免混进消息文本。
    var empty = el('div', 'ai-welcome'); empty.id = 'ai-welcome';
    var emptyArt = el('div', 'ai-welcome-art');
    var emptyIcon = iconEl('robot', 26);
    if (emptyIcon) emptyArt.appendChild(emptyIcon);
    empty.append(emptyArt, el('p', 'ai-welcome-title', '今天想怎么改原型？'), el('p', 'ai-welcome-desc', '描述你想要的修改或问题，AI 会基于所选元件或页面内容回答'));
    var progress = el('div', 'ai-progress'); progress.id = 'ai-progress'; progress.hidden = true;
    var progressText = el('span', 'ai-progress-text'), cancelButton = button('ai-cancel', '取消');
    progress.append(progressText, cancelButton);
    var pending = el('div', 'ai-pending'); pending.id = 'ai-pending'; pending.hidden = true;
    var list = el('ul', 'ai-pending-list');
    var applyButton = button('ai-apply', '应用', 'primary'), discardButton = button('ai-discard', '放弃'), repreviewButton = button('ai-repreview', '重新预览');
    var pendingActions = el('div', 'ai-pending-actions'); pendingActions.append(applyButton, discardButton, repreviewButton);
    var selectAllBox = el('input', 'ai-select-all'); selectAllBox.type = 'checkbox'; selectAllBox.id = 'ai-select-all'; selectAllBox.setAttribute('aria-label', '全选修改项');
    var pendingTitle = el('span', 'ai-pending-title', '待确认的修改');
    var pendingHead = el('div', 'ai-pending-head'); pendingHead.append(selectAllBox, pendingTitle);
    pending.append(pendingHead, list, pendingActions);
    var input = el('textarea', 'ai-input'); input.id = 'ai-input'; input.rows = 2;
    input.placeholder = '描述修改或提问，Enter 发送，Shift+Enter 换行';
    var sendButton = button('ai-send', '', 'primary ai-send');
    sendButton.title = '发送'; sendButton.setAttribute('aria-label', '发送');
    var sendIcon = iconEl('arrowUp', 16);
    if (sendIcon) sendButton.appendChild(sendIcon); else sendButton.textContent = '发送';
    var createSave = button('ai-create-save', '再次保存', 'ai-create-save');
    var templates = el('div', 'ai-templates');
    TEMPLATES.forEach(function (text) {
      var chip = el('button', 'ai-template', text); chip.type = 'button';
      chip.addEventListener('click', function () { input.value = text; autoGrow(); input.focus(); });
      templates.appendChild(chip);
    });
    // 图片输入：附件缩略图条 + 隐藏文件选择框 + 回形针/图片按钮（也支持在输入框粘贴与拖放）。
    var attachments = el('div', 'ai-attachments'); attachments.id = 'ai-attachments'; attachments.hidden = true;
    var imageInput = el('input'); imageInput.id = 'ai-image-input'; imageInput.type = 'file'; imageInput.accept = IMAGE_ACCEPT;
    imageInput.multiple = true; imageInput.hidden = true;
    var attachButton = button('ai-attach', '', 'ai-attach');
    attachButton.title = '添加图片（也可直接粘贴或拖入）'; attachButton.setAttribute('aria-label', '添加图片');
    var attachIcon = iconEl('image', 16);
    if (attachIcon) attachButton.appendChild(attachIcon); else attachButton.textContent = '图片';
    var composerTop = el('div', 'ai-composer-top');
    composerTop.append(agentSelect, modelRow, modelCustom);
    var composerFoot = el('div', 'ai-composer-foot');
    composerFoot.append(attachButton, el('span', 'ai-hint', 'Enter 发送 · Shift+Enter 换行'), sendButton);
    var composer = el('div', 'ai-composer'); composer.append(composerTop, contextRow, templates, attachments, input, composerFoot, imageInput);
    var chatBody = el('div', 'ai-chat-body'); chatBody.append(empty, log, progress, pending, createSave);
    mount.replaceChildren(header, chatBody, composer);
    // 会话管理弹窗：历史会话列表、选择继续对话、删除与新建会话。仅在会话记录可用时创建。
    var sessionMask = null, sessionList = null, sessionMsg = null, sessionNewButton = null, sessionCloseButton = null, sessionCancelButton = null, sessionsCache = [];
    if (sessionsAvailable) {
      sessionMask = el('div', 'modal-mask'); sessionMask.id = 'ai-session-mask'; sessionMask.hidden = true;
      var sessionDialog = el('section', 'modal ai-session-dialog');
      sessionDialog.setAttribute('role', 'dialog'); sessionDialog.setAttribute('aria-modal', 'true'); sessionDialog.setAttribute('aria-labelledby', 'ai-session-title');
      var sessionHead = el('header', 'modal-head');
      var sessionTitle = el('h2', '', '历史会话'); sessionTitle.id = 'ai-session-title';
      sessionCloseButton = button('ai-session-close', '', 'icon-btn'); sessionCloseButton.setAttribute('aria-label', '关闭');
      // 关闭按钮优先用 icons.js 的 SVG，图标脚本缺失时退回文字 ×。
      if (doc.defaultView && doc.defaultView.PEIcons) sessionCloseButton.appendChild(doc.defaultView.PEIcons.create('close', { size: 15 }));
      else sessionCloseButton.textContent = '\u00d7';
      sessionHead.append(sessionTitle, sessionCloseButton);
      sessionMsg = el('p', 'modal-msg'); sessionMsg.id = 'ai-session-msg'; sessionMsg.hidden = true;
      sessionList = el('ul', 'ai-session-list'); sessionList.id = 'ai-session-list'; sessionList.setAttribute('aria-label', '历史会话');
      sessionNewButton = button('ai-session-new', '新会话');
      sessionCancelButton = button('ai-session-cancel', '关闭');
      var sessionFoot = el('footer', 'modal-foot');
      sessionFoot.append(sessionNewButton, el('span', 'spacer'), sessionCancelButton);
      sessionDialog.append(sessionHead, sessionMsg, sessionList, sessionFoot);
      sessionMask.appendChild(sessionDialog);
      (doc.body || mount).appendChild(sessionMask);
    }

    var quickInput = null, quickAttachments = null, quickImageInput = null, quickAttachButton = null;
    if (options.quickMount) {
      quickInput = el('input', 'ai-quick-input'); quickInput.id = 'ai-quick-input'; quickInput.type = 'text';
      quickInput.placeholder = EDIT_QUICK_PLACEHOLDER;
      // 快捷浮层自己的附件条与选择按钮：AI 新建和 Ctrl+K 都可附带参考图片。
      quickAttachments = el('div', 'ai-attachments'); quickAttachments.id = 'ai-quick-attachments'; quickAttachments.hidden = true;
      quickImageInput = el('input'); quickImageInput.id = 'ai-quick-image-input'; quickImageInput.type = 'file';
      quickImageInput.accept = IMAGE_ACCEPT; quickImageInput.multiple = true; quickImageInput.hidden = true;
      quickAttachButton = button('ai-quick-attach', '', 'ai-attach');
      quickAttachButton.title = '添加图片（也可直接粘贴或拖入）'; quickAttachButton.setAttribute('aria-label', '添加图片');
      var quickAttachIcon = iconEl('image', 16);
      if (quickAttachIcon) quickAttachButton.appendChild(quickAttachIcon); else quickAttachButton.textContent = '图片';
      var quickRow = el('div', 'ai-quick-row');
      quickRow.append(el('span', 'ai-quick-label', 'AI'), quickInput, quickAttachButton, quickImageInput);
      options.quickMount.replaceChildren(quickRow, quickAttachments);
    }

    function currentItem() { return targets.flatten(state.groups).filter(function (i) { return i.key === agentSelect.value; })[0] || null; }
    function agentLabel(item) { return item ? item.name : ''; }
    function timeText(ms) {
      var date = new Date(ms == null ? Date.now() : ms);
      if (isNaN(date.getTime())) return '';
      return ('0' + date.getHours()).slice(-2) + ':' + ('0' + date.getMinutes()).slice(-2);
    }
    // 行内格式：只识别 `code`、**粗体** 和 http(s) 链接，全部用 DOM 节点拼装，不拼接 HTML 字符串。
    var INLINE_PATTERN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/g;
    function appendInline(parent, text) {
      var rest = String(text == null ? '' : text), last = 0, match;
      INLINE_PATTERN.lastIndex = 0;
      while ((match = INLINE_PATTERN.exec(rest))) {
        if (match.index > last) parent.appendChild(doc.createTextNode(rest.slice(last, match.index)));
        var token = match[0];
        if (token.charAt(0) === '`') parent.appendChild(el('code', 'ai-inline-code', token.slice(1, -1)));
        else if (token.indexOf('**') === 0) parent.appendChild(el('strong', '', token.slice(2, -2)));
        else {
          var split = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
          var link = el('a', '', split ? split[1] : token);
          if (split) { link.href = split[2]; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
          parent.appendChild(link);
        }
        last = match.index + token.length;
      }
      if (last < rest.length) parent.appendChild(doc.createTextNode(rest.slice(last)));
    }
    // 轻量 Markdown：代码块、标题、列表、引用和段落；其余内容按原样保留换行。
    function renderMarkdown(text) {
      var frag = doc.createDocumentFragment();
      var lines = String(text == null ? '' : text).split(/\r?\n/), i = 0;
      function listMatch(line) { return /^\s*([-*+]|\d+\.)\s+(.*)$/.exec(line); }
      while (i < lines.length) {
        var line = lines[i];
        var fence = /^\s*```([\w+-]*)\s*$/.exec(line);
        if (fence) {
          var code = []; i++;
          while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { code.push(lines[i]); i++; }
          i++;
          var pre = el('pre', 'ai-code'), codeEl = el('code', '', code.join('\n'));
          if (fence[1]) codeEl.setAttribute('data-lang', fence[1]);
          pre.appendChild(codeEl); frag.appendChild(pre);
          continue;
        }
        var heading = /^\s*(#{1,4})\s+(.*)$/.exec(line);
        if (heading) { var h = el('div', 'ai-md-heading'); appendInline(h, heading[2]); frag.appendChild(h); i++; continue; }
        if (/^\s*$/.test(line)) { i++; continue; }
        var first = listMatch(line);
        if (first) {
          var ordered = /^\d+\.$/.test(first[1]);
          var listEl = el(ordered ? 'ol' : 'ul', 'ai-md-list');
          while (i < lines.length) {
            var m = listMatch(lines[i]);
            if (!m || /^\d+\.$/.test(m[1]) !== ordered) break;
            var li = el('li'); appendInline(li, m[2]); listEl.appendChild(li); i++;
          }
          frag.appendChild(listEl);
          continue;
        }
        if (/^\s*>\s?/.test(line)) {
          var quote = el('blockquote', 'ai-md-quote');
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            var q = el('div'); appendInline(q, lines[i].replace(/^\s*>\s?/, '')); quote.appendChild(q); i++;
          }
          frag.appendChild(quote);
          continue;
        }
        var para = el('div', 'ai-md-p'), firstLine = true;
        while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^\s*```/.test(lines[i]) &&
          !/^\s*#{1,4}\s+/.test(lines[i]) && !listMatch(lines[i]) && !/^\s*>\s?/.test(lines[i])) {
          if (!firstLine) para.appendChild(doc.createTextNode('\n'));
          appendInline(para, lines[i]);
          firstLine = false; i++;
        }
        frag.appendChild(para);
      }
      return frag;
    }
    function copyText(text) {
      var nav = (doc.defaultView || globalThis).navigator;
      if (!nav || !nav.clipboard || typeof nav.clipboard.writeText !== 'function') { host.status('当前环境不支持复制'); return; }
      nav.clipboard.writeText(text).then(function () { host.status('已复制'); }, function () { host.status('复制失败'); });
    }
    function actionButton(bubble, label, handler) {
      var btn = el('button', 'ai-msg-action', label); btn.type = 'button';
      btn.addEventListener('click', handler);
      var actions = bubble.foot.querySelector('.ai-msg-actions');
      if (!actions) { actions = el('span', 'ai-msg-actions'); bubble.foot.appendChild(actions); }
      actions.appendChild(btn);
      return btn;
    }
    function createBubble(role) {
      var item = el('div', 'ai-msg ai-msg-' + role); item.setAttribute('data-role', role);
      var head = el('div', 'ai-msg-head'); head.appendChild(el('span', 'ai-msg-role', ROLE_LABELS[role] || role));
      var details = el('details', 'ai-thinking'); details.hidden = true;
      details.appendChild(el('summary', 'ai-thinking-summary', '思考过程'));
      var thinkingBody = el('div', 'ai-thinking-body'); details.appendChild(thinkingBody);
      var body = el('div', 'ai-msg-body');
      // 时间放在伪元素里展示，避免混进消息正文的文本内容。
      var foot = el('div', 'ai-msg-foot'); var time = el('span', 'ai-msg-time'); time.setAttribute('data-time', timeText()); foot.appendChild(time);
      item.append(head);
      // 思考过程只属于助手消息。
      if (role === 'assistant') item.append(details);
      item.append(body, foot);
      return { item: item, head: head, details: details, thinkingBody: thinkingBody, body: body, foot: foot, time: time };
    }
    function fillThinking(bubble, thinking, open) {
      if (!thinking) return;
      bubble.details.hidden = false; bubble.details.open = !!open; bubble.thinkingBody.textContent = thinking;
    }
    function syncEmpty() { empty.hidden = log.childElementCount > 0; }
    // 用户消息可编辑/重发，助手消息可复制，错误消息可重试；操作按钮统一放在消息底部。
    function addLog(role, text, opts) {
      opts = opts || {};
      var bubble = createBubble(role);
      fillThinking(bubble, opts.thinking, opts.thinkingOpen);
      if (role === 'assistant') bubble.body.appendChild(renderMarkdown(text));
      else if (role === 'user') {
        if (opts.images && opts.images.length) {
          var gallery = el('div', 'ai-msg-images');
          opts.images.forEach(function (image, index) {
            var img = el('img', 'ai-msg-image');
            img.src = imageUrl(image); img.alt = image.name || ('图片 ' + (index + 1));
            gallery.appendChild(img);
          });
          bubble.body.appendChild(gallery);
        }
        var textNode = String(text == null ? '' : text);
        if (textNode) bubble.body.appendChild(el('span', 'ai-msg-text', textNode));
      } else bubble.body.textContent = text == null ? '' : String(text);
      if (opts.at != null) bubble.time.setAttribute('data-time', timeText(opts.at));
      if (role === 'user') {
        actionButton(bubble, '编辑', function () {
          input.value = String(text == null ? '' : text);
          state.attachments = (opts.images || []).slice();
          renderAttachments(); autoGrow(); input.focus();
        });
        actionButton(bubble, '重发', function () { send(text, (opts.images || []).slice()); });
      }
      if (role === 'user' || role === 'assistant') actionButton(bubble, '复制', function () { copyText(String(text == null ? '' : text)); });
      if (role === 'error' && opts.retry) actionButton(bubble, '重试', opts.retry);
      log.appendChild(bubble.item); log.scrollTop = log.scrollHeight;
      syncEmpty();
      return bubble;
    }
    function beginStream() {
      var bubble = createBubble('assistant');
      bubble.item.classList.add('is-streaming');
      log.appendChild(bubble.item); log.scrollTop = log.scrollHeight;
      syncEmpty();
      return { bubble: bubble, thinking: '', text: '', textStarted: false };
    }
    // 结束流式气泡：没有收到任何内容的空气泡直接移除，有内容的保留为普通消息。
    function finishStream() {
      var live = state.stream; if (!live) return null;
      state.stream = null;
      live.bubble.item.classList.remove('is-streaming');
      if (!live.thinking && !live.text) { live.bubble.item.remove(); syncEmpty(); return { bubble: null, thinking: '', text: '' }; }
      return live;
    }
    function addAssistant(text, live) {
      if (live && live.bubble) {
        // 复用流式气泡：正文换成解析后的最终说明，思考过程保留。
        live.bubble.body.replaceChildren(renderMarkdown(text));
        fillThinking(live.bubble, live.thinking, false);
        live.bubble.time.setAttribute('data-time', timeText());
        actionButton(live.bubble, '复制', function () { copyText(String(text == null ? '' : text)); });
        log.scrollTop = log.scrollHeight;
        return live.bubble;
      }
      return addLog('assistant', text, { thinking: live && live.thinking });
    }
    function applyDelta(event) {
      var chunk = typeof event.text === 'string' ? event.text : '';
      if (!chunk) return;
      if (!state.stream) state.stream = beginStream();
      var live = state.stream;
      if (event.channel === 'thinking') {
        live.thinking += chunk;
        live.bubble.details.hidden = false;
        // 思考过程先于正文出现：流式思考时自动展开，开始输出正文后再自动收起。
        live.bubble.details.open = true;
        live.bubble.thinkingBody.textContent = live.thinking;
      } else {
        live.text += chunk;
        // 开始输出正文时自动收起思考过程，仍可点开查看。
        if (!live.textStarted) { live.textStarted = true; if (live.thinking) live.bubble.details.open = false; }
        live.bubble.body.textContent = live.text;
      }
      log.scrollTop = log.scrollHeight;
    }
    function render() {
      var sel = state.selection;
      target.textContent = sel && sel.selector ? '目标：' + (sel.hint || sel.selector) + (sel.selectors && sel.selectors.length > 1 ? '（共 ' + sel.selectors.length + ' 个）' : '') : '未选中元件 · 基于页面大纲对话';
      progress.hidden = state.phase !== 'running';
      pending.hidden = state.phase !== 'pending' && state.phase !== 'stale';
      applyButton.hidden = state.phase !== 'pending';
      repreviewButton.hidden = state.phase !== 'stale';
      sendButton.disabled = state.phase === 'running' || sessionChanging || savingCreated || !agentSelect.value;
      newSessionButton.disabled = state.phase === 'running' || sessionChanging || savingCreated;
      createSave.hidden = !state.createdHtml || savingCreated;
      createSave.disabled = state.phase === 'running' || sessionChanging;
      updateSessionControls();
      // 未选中元件时只能基于页面大纲对话；恢复选区后回到用户原来选择的范围。
      var hasSelection = !!(sel && sel.selector);
      scopeSelect.disabled = state.phase === 'running' || !hasSelection;
      scopeSelect.value = hasSelection ? state.scope : 'auto';
      syncSelectAll();
    }
    // 「待确认」＝面板处于 pending，且画布上有预览（previewId），或仍有勾选项（正在重建预览）。
    // 全部取消勾选后清单仍保留以便重新勾选，但画布上没有任何预览，此时不能算待确认，否则关闭窗口、保存、撤销会误弹询问。
    function hasPending() {
      return state.phase === 'pending' && (!!state.previewId || state.items.some(function (i) { return i.ok && i.checked; }));
    }
    function setPhase(phase) {
      state.phase = phase; if (phase !== 'running') stopTimer(); render();
      // 进入或离开「待确认」时通知宿主：预览不进补丁栈，关闭窗口的脏状态需要把它算进去。
      // 与上次通知比较而不是与切换前比较：全部取消勾选时 phase 不变，待确认状态却会变。
      var now = hasPending();
      if (now === state.pendingNotified) return;
      state.pendingNotified = now;
      if (typeof host.pendingChanged === 'function') host.pendingChanged();
    }
    // 进度行：优先显示主进程推送的最近一次进度文本，没有时退回「<名称> 生成中…」；两种情况都附上已用秒数。
    function renderProgress() {
      var seconds = Math.round((Date.now() - state.startedAt) / 1000) + 's';
      progressText.textContent = state.lastProgress ? state.lastProgress + ' · ' + seconds : agentLabel(state.runItem) + ' 生成中… ' + seconds;
    }
    function startTimer() {
      stopTimer();
      renderProgress();
      state.timer = (doc.defaultView || globalThis).setInterval(renderProgress, 1000);
    }
    function stopTimer() { if (state.timer) { (doc.defaultView || globalThis).clearInterval(state.timer); state.timer = null; } }
    function checkedPatches() { return state.items.filter(function (i) { return i.ok && i.checked; }).map(function (i) { return i.patch; }); }
    function syncSelectAll() {
      var okItems = state.items.filter(function (i) { return i.ok; });
      var checked = okItems.filter(function (i) { return i.checked; }).length;
      selectAllBox.disabled = !okItems.length || state.phase !== 'pending';
      selectAllBox.checked = okItems.length > 0 && checked === okItems.length;
      selectAllBox.indeterminate = checked > 0 && checked < okItems.length;
      pendingTitle.textContent = '待确认的修改（已选 ' + checked + ' / ' + state.items.length + '）';
    }
    function renderItems() {
      var rows = state.items.map(function (item) {
        var row = el('li', item.ok ? '' : 'is-failed'), box = el('input');
        box.type = 'checkbox'; box.checked = !!item.checked; box.disabled = !item.ok || state.phase !== 'pending';
        box.addEventListener('click', function () { toggle(item, box.checked); });
        var main = el('div', 'ai-item-main');
        main.appendChild(el('span', 'ai-item-text', item.summary + (item.ok ? '' : '（' + item.reason + '）')));
        if (item.ok && item.detail) main.appendChild(el('span', 'ai-item-detail', item.detail));
        if (item.ok && item.target) main.appendChild(el('span', 'ai-item-target', '目标：' + item.target));
        row.append(box, main);
        return row;
      });
      list.replaceChildren.apply(list, rows);
      syncSelectAll();
    }
    function clearItems() { state.items = []; state.previewId = ''; renderItems(); }

    function documentPath(key) {
      // 宿主把预览会话编号附在路径后，用于判定异步结果是否仍属于当前画布。
      var separator = key.lastIndexOf('|');
      return separator < 0 ? key : key.slice(0, separator);
    }
    function sessionMessage(text) {
      if (!sessionMsg) return;
      sessionMsg.textContent = text || '';
      sessionMsg.hidden = !text;
    }
    function updateSessionControls() {
      if (historyButton) historyButton.disabled = sessionChanging || savingCreated;
      if (!sessionMask) return;
      var changing = sessionChanging || savingCreated;
      var busy = changing || state.phase === 'running' || state.sending;
      if (sessionNewButton) sessionNewButton.disabled = busy;
      if (sessionList) {
        // 载入中仍允许点选其它会话（后点选的覆盖先点选的）；删除与会话列表刷新期间禁用。
        Array.prototype.forEach.call(sessionList.querySelectorAll('.ai-session-open'), function (btn) { btn.disabled = savingCreated; });
        Array.prototype.forEach.call(sessionList.querySelectorAll('.ai-session-delete'), function (btn) { btn.disabled = changing; });
      }
    }
    function renderSessions() {
      if (!sessionList) return;
      if (!sessionsCache.length) { sessionList.replaceChildren(el('li', 'ai-session-empty', '暂无历史会话')); return; }
      var dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
      var rows = sessionsCache.map(function (session) {
        var active = session.id === state.sessionId;
        var row = el('li', 'ai-session-item' + (active ? ' is-active' : ''));
        row.setAttribute('data-session-id', session.id);
        var open = el('button', 'ai-session-open'); open.type = 'button';
        var meta = [];
        var date = new Date(session.updatedAt);
        if (!isNaN(date.getTime())) meta.push(dateFormat.format(date));
        if (typeof session.count === 'number') meta.push(session.count + ' 条消息');
        if (active) meta.push('当前');
        open.append(el('span', 'ai-session-title', session.title || '未命名会话'), el('span', 'ai-session-meta', meta.join(' · ')));
        open.addEventListener('click', function () { selectSession(session.id); });
        var del = el('button', 'ai-session-delete', '删除'); del.type = 'button';
        del.setAttribute('aria-label', '删除会话：' + (session.title || '未命名会话'));
        del.addEventListener('click', function () { deleteSession(session.id); });
        row.append(open, del);
        return row;
      });
      sessionList.replaceChildren.apply(sessionList, rows);
      updateSessionControls();
    }
    async function refreshSessions() {
      if (!sessionList) return;
      var current = ++listSeq;
      try {
        var result = await api.listSessions();
        if (current !== listSeq) return;
        if (!result || !result.ok) {
          var message = (result && result.error) || '无法读取 AI 会话列表';
          sessionMessage(message); host.status(message); return;
        }
        sessionsCache = result.sessions || [];
        renderSessions();
      } catch (e) {
        if (current === listSeq) { sessionMessage('无法读取 AI 会话列表'); host.status('无法读取 AI 会话列表'); }
      }
    }
    function activateSession(session) {
      state.sessionId = session ? session.id : '';
      state.history = session ? session.messages.slice() : [];
      state.message = ''; state.context = null; state.refs = null; state.docKey = '';
      state.attachments = []; renderAttachments();
      state.quickAttachments = []; renderQuickAttachments();
      sessionMismatch = false;
      clearItems(); log.replaceChildren();
      syncEmpty();
      state.history.forEach(function (message) {
        addLog(message.role, message.text, { at: message.at, images: message.images });
      });
      if (session && session.documentPath && session.documentPath !== documentPath(host.getDocumentKey())) {
        state.selection = null;
        sessionMismatch = true;
        host.status('已切换到其它原型的会话，请重新在画布中选择元件');
      }
      sessionMessage('');
      renderSessions();
      setPhase('idle');
    }
    // 新建、载入、删除会话；新建/载入成功返回是否已切换，删除成功返回是否已删除。
    async function changeSession(method, id) {
      if (state.phase === 'running' || state.sending) { sessionMessage('AI 正在生成，请先取消或等待完成'); host.status('AI 正在生成，请先取消或等待完成'); return false; }
      if (savingCreated) return false;
      if (hasPending() || state.busy) { sessionMessage('请先应用或放弃当前 AI 修改'); host.status('请先应用或放弃当前 AI 修改'); return false; }
      var current = ++sessionSeq, activated = false;
      sessionChanging = true; render();
      try {
        var result = await api[method](id);
        if (current !== sessionSeq) return false;
        if (!result || !result.ok) {
          var message = (result && result.error) || 'AI 会话操作失败';
          sessionMessage(message); host.status(message); return false;
        }
        if (method === 'deleteSession') {
          if (!result.deleted) return false;
          if (state.sessionId === id) { activateSession(null); activated = true; }
          return true;
        }
        activateSession(result.session); activated = true;
        if (result.warning) host.status(result.warning);
        return activated;
      } catch (e) {
        if (current === sessionSeq) { sessionMessage('AI 会话操作失败'); host.status('AI 会话操作失败'); }
        return false;
      } finally {
        if (current === sessionSeq) { sessionChanging = false; render(); }
        // 新建、删除后重新读取摘要；载入由 activateSession 刷新当前标记。
        if (method !== 'loadSession') refreshSessions();
      }
    }
    async function openSessions() {
      if (!sessionMask) return false;
      sessionMessage('');
      sessionMask.hidden = false;
      renderSessions();
      await refreshSessions();
      var focusTarget = sessionList.querySelector('.ai-session-open') || sessionNewButton;
      if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus();
      return true;
    }
    function closeSessions() {
      if (!sessionMask || sessionMask.hidden) return false;
      sessionMask.hidden = true;
      return true;
    }
    async function selectSession(id) {
      if (!id) return false;
      if (id === state.sessionId) { closeSessions(); return true; }
      sessionMessage('');
      var ok = await changeSession('loadSession', id);
      if (ok) { closeSessions(); if (!sessionMismatch) host.status('已加载历史会话，可继续对话'); }
      return ok;
    }
    async function deleteSession(id) {
      if (!id) return false;
      sessionMessage('');
      var ok = await changeSession('deleteSession', id);
      if (ok) host.status('已删除会话');
      return ok;
    }
    // 会话记录只保存目标的标识：本机 agent 记 agent id 与 CLI 模型；服务商记服务商 id 与模型名，不含任何 Key。
    function sessionMeta(run) {
      var t = run.target;
      return t.type === 'cli' ? { agent: t.id, model: t.model || '' } : { agent: 'provider:' + t.providerId, model: t.model };
    }
    async function appendSession(messages) {
      try {
        var meta = sessionMeta(requestSelection);
        var result = await api.appendSession({ sessionId: state.sessionId, turnId: requestSelection.turnId,
          agent: meta.agent, model: meta.model, documentPath: documentPath(state.docKey), messages: messages });
        if (!result || !result.ok) { host.status((result && result.error) || '无法保存 AI 会话记录'); return; }
        state.sessionId = result.session.id;
        if (result.warning) host.status(result.warning);
        refreshSessions();
      } catch (e) { host.status('无法保存 AI 会话记录'); }
    }

    // 本机 agent 的模型下拉：CLI 默认、适配器预设与自定义；选中服务商模型时隐藏。
    function renderModels() {
      var item = currentItem(), cli = !!item && item.kind === 'cli';
      var agent = cli ? state.agents.filter(function (a) { return a.id === item.agentId; })[0] : null;
      var models = (agent && agent.models) || [], saved = cli ? modelPreferences[item.agentId] || '' : '';
      var choices = [{ id: '', label: 'CLI 默认' }].concat(models, [{ id: CUSTOM_MODEL, label: '自定义…' }]);
      modelSelect.replaceChildren.apply(modelSelect, choices.map(function (model) {
        var option = el('option', '', model.label); option.value = model.id; return option;
      }));
      modelRow.hidden = !cli; modelSelect.disabled = !cli;
      var custom = cli && !!saved && !models.some(function (model) { return model.id === saved; });
      modelSelect.value = custom ? CUSTOM_MODEL : saved;
      modelCustom.hidden = !custom;
      modelCustom.value = custom ? saved : '';
    }
    function selectedModel() {
      return modelSelect.value === CUSTOM_MODEL ? modelCustom.value : modelSelect.value;
    }
    async function saveModel() {
      var item = currentItem(), model = selectedModel();
      if (!item || item.kind !== 'cli') return;
      if (!protocol.isValidModel(model)) { host.status('模型名称无效'); return; }
      if ((modelPreferences[item.agentId] || '') === model) return;
      var next = Object.assign({}, modelPreferences); next[item.agentId] = model;
      modelPreferences = next;
      try {
        var result = await api.saveSettings({ models: modelPreferences });
        if (!result || !result.ok) host.status((result && result.error) || 'AI 设置保存失败');
        else if (result.warning) host.status(result.warning);
      } catch (e) { host.status('AI 设置保存失败'); }
    }
    // 读取本机 agent 与服务商模型，重建下拉；选择顺序：设置中的默认目标（当前可用时）、重建前已选的项（仍可用时）、第一个可用项。
    async function refreshTargets() {
      var detected = await api.detect(), settings = await api.getSettings();
      state.agents = (detected && detected.agents) || []; state.settings = settings;
      modelPreferences = (settings && settings.models) || {};
      state.groups = targets.list(state.agents, settings.providers || []);
      var previousKey = agentSelect.value;
      targets.fill(doc, agentSelect, state.groups, '请在设置中添加模型服务商');
      var available = targets.flatten(state.groups).filter(function (i) { return i.available; });
      function usable(key) { return !!key && available.some(function (i) { return i.key === key; }); }
      var defaultKey = targets.keyOf(settings.defaultTarget);
      agentSelect.value = usable(defaultKey) ? defaultKey : usable(previousKey) ? previousKey : available.length ? available[0].key : '';
      renderModels(); render();
    }

    async function run(retryError) {
      var selection = requestSelection;
      var images = selection.images || [];
      // 只发图片、不写文字时补一句占位说明，保证提示词的「用户要求」不为空。
      var instruction = state.instruction || (images.length ? (selection.mode === 'create' ? '请根据附带的图片创建原型' : '请查看附带的图片') : '');
      var prompt = protocol.buildPrompt({ mode: selection.mode, instruction: instruction, context: state.context, history: state.history, retryError: retryError });
      var previousId = state.requestId;
      state.lastProgress = '';
      // 回复处理前主进程可能已发出事件（此时 requestId 尚未记录）：先暂存，回复后只重放本次请求的事件。
      state.starting = true; state.early = [];
      var response, early;
      try { response = await api.run({ target: selection.target, mode: selection.mode, prompt: prompt, images: images }); }
      catch (e) { response = { ok: false, error: e && e.message }; }
      finally { early = state.early; state.early = []; state.starting = false; }
      if (!response || !response.ok) {
        // 启动失败时把图片放回输入区，方便直接重试（消息气泡已保留本次发送记录）。
        if (images.length && selection.quick && !state.quickAttachments.length) { state.quickAttachments = images.slice(); renderQuickAttachments(); }
        else if (images.length && selection.mode === 'edit' && !state.attachments.length) { state.attachments = images.slice(); renderAttachments(); }
        addLog('error', (response && response.error) || 'AI 请求未能启动');
        // 等待期间若另一次 run 已启动成功（requestId 已变），不能把它的 running 覆盖成 idle，否则它的结果会被丢弃。
        if (state.requestId === previousId) setPhase('idle');
        return false;
      }
      state.requestId = response.requestId; state.startedAt = Date.now();
      setPhase('running'); startTimer();
      early.forEach(function (event) { handleEvent(event); });
      return true;
    }
    // 发送入口：同一时刻只处理一次，避免双击或 Enter 加点击造成两次 api.run。
    function send(text, images) { return sendInstruction(text, 'edit', images, false); }
    function sendCreate(text, images) { return sendInstruction(text, 'create', images, true); }
    function sendQuickEdit(text, images) { return sendInstruction(text, 'edit', images, true); }
    async function sendInstruction(text, mode, images, quick) {
      var instruction = String(text == null ? input.value : text).trim();
      // 快捷浮层（新建 / Ctrl+K）使用自己的附件；主输入区默认使用 state.attachments。
      var source = quick ? state.quickAttachments : state.attachments;
      var picked = images === undefined ? source.slice() : (Array.isArray(images) ? images.slice() : []);
      var normalized = protocol.normalizeImages(picked);
      if (!normalized.ok) { host.status(normalized.error); return false; }
      var attached = normalized.images;
      if ((!instruction && !attached.length) || state.phase === 'running' || state.busy || state.sending || sessionChanging || savingCreated) return false;
      state.sending = true;
      try { return await sendNow(instruction, text, mode, attached, quick); } finally { state.sending = false; }
    }
    async function sendNow(instruction, text, mode, images, quick) {
      var attached = Array.isArray(images) ? images : [];
      var sel = state.selection;
      var item = currentItem();
      if (!item) { host.status('没有可用的模型，请在 AI 设置中添加模型服务商，或安装 Claude Code / Codex'); return false; }
      var model = item.kind === 'cli' ? selectedModel() : '';
      if (!protocol.isValidModel(model)) { host.status('模型名称无效'); return false; }
      var sourcePath = mode === 'create' ? documentPath(host.getDocumentKey()) : '';
      if (state.settings && !state.settings.privacyAcknowledged) {
        if (!(await api.confirmPrivacy())) return false;
        state.settings.privacyAcknowledged = true;
      }
      if (mode === 'create') {
        if (!(await guard('新建原型'))) return false;
      } else {
        // 继续追问时先撤回当前预览，上一轮结果已在历史中。
        if (state.phase === 'pending') await discardPreview();
        // 未选中元件时仍可对话：范围回退为页面大纲，由提示词约定只回答、不改元件。
        var scope = state.scope === 'selected' && sel && sel.selector ? 'selected' : 'auto';
        var ctx = await host.requestContext(sel, scope);
        if (!ctx || !ctx.ok) { host.status((ctx && ctx.error) || '无法读取页面内容，请重试'); clearItems(); setPhase('idle'); return false; }
        state.context = ctx.context; state.refs = ctx.refs; state.docKey = host.getDocumentKey();
      }
      clearItems();
      state.stream = null;
      state.instruction = instruction; state.instructionImages = attached; state.retried = false;
      // 格式重试沿用同一个会话轮次及发送时选中的目标；本机 agent 选了具体模型时随目标一起发送。
      var crypto = (doc.defaultView || globalThis).crypto;
      var turnId = crypto && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now() + '-' + Math.random();
      var runTarget = item.kind === 'cli' && model ? Object.assign({}, item.target, { model: model }) : item.target;
      requestSelection = { target: runTarget, item: item, turnId: turnId, mode: mode, sourcePath: sourcePath, images: attached, quick: !!quick };
      state.runItem = item;
      // 图片已随本次请求锁定并展示在消息里，清空对应输入区的附件条。
      if (quick) { state.quickAttachments = []; renderQuickAttachments(); }
      else { state.attachments = []; renderAttachments(); }
      if (text == null) input.value = '';
      addLog('user', instruction, { images: attached });
      return run(null);
    }
    async function onResult(data) {
      stopTimer();
      var live = finishStream();
      var mode = requestSelection.mode;
      if (mode === 'edit' && host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，本次结果已丢弃'); setPhase('idle'); return; }
      var parsed = protocol.parseResult(mode, data);
      if (!parsed.ok) {
        if (!state.retried) { state.retried = true; addLog('system', '输出格式无效（' + parsed.error + '），正在重试一次'); await run(parsed.error); return; }
        addLog('error', 'AI 输出无效：' + parsed.error + (typeof data === 'string' && data ? '\n原始回复：' + data.slice(0, 500) : ''));
        setPhase('idle'); return;
      }
      if (mode === 'create') {
        addAssistant(parsed.message, live);
        state.createdHtml = parsed.html;
        createdHtmlWarned = false;
        setPhase('idle');
        if (documentPath(host.getDocumentKey()) !== requestSelection.sourcePath) {
          host.status('原型已切换，AI 生成结果待保存');
          return;
        }
        await saveCreated();
        return;
      }
      state.message = parsed.message;
      var userMessage = { role: 'user', text: state.instruction };
      if (requestSelection.images && requestSelection.images.length) {
        userMessage.images = requestSelection.images.map(function (image) { return { mediaType: image.mediaType, data: image.data, name: image.name }; });
      }
      var messages = [userMessage, { role: 'assistant', text: parsed.message }];
      state.history = state.history.concat(messages);
      addAssistant(parsed.message, live);
      if (sessionsAvailable) {
        await appendSession(messages);
        if (host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，本次结果已丢弃'); setPhase('idle'); return; }
      }
      state.items = protocol.toPatches(parsed.patches, state.refs, state.context).map(function (item) { item.checked = item.ok; return item; });
      // 没有补丁视为普通对话回答（例如未选中元件时的提问），不显示错误。
      if (!state.items.length) { clearItems(); setPhase('idle'); return; }
      if (!state.items.some(function (i) { return i.ok; })) {
        addLog('error', '没有可应用的修改：' + state.items.map(function (i) { return i.reason; }).join('；'));
        clearItems(); setPhase('idle'); return;
      }
      await preview();
    }
    async function saveCreated() {
      if (!state.createdHtml || savingCreated || state.phase === 'running' || state.sending || state.busy || sessionChanging) return;
      savingCreated = true;
      render();
      try {
        // 同一份生成结果在首次保存前提示，取消后再次保存时沿用提示状态。
        if (!createdHtmlWarned && /<script[\s>]/i.test(state.createdHtml)) {
          createdHtmlWarned = true;
          host.status('AI 生成的原型含内联脚本，请确认后保存');
        }
        var saved = await api.saveCreatedPrototype(state.createdHtml);
        if (!saved || !saved.ok) {
          host.status(saved && saved.code === 'cancelled' ? '已取消保存，AI 生成的原型尚未保存' :
            (saved && saved.error) || '无法保存 AI 生成的原型');
          return;
        }
        // 文件已经落盘；即使用户取消切换，也从最近打开访问，无需重复写入。
        state.createdHtml = '';
        host.status(saved.warning || '已保存：' + saved.path);
        var opened;
        try { opened = await host.openDocument(saved.path); } catch (e) { opened = false; }
        if (!opened || opened.ok === false) { host.status('原型已保存：' + saved.path); return; }
        state.sessionId = ''; state.history = []; state.context = null; state.refs = null; state.docKey = '';
        renderSessions();
        if (sessionsAvailable) refreshSessions();
        if (saved.warning) host.status(saved.warning);
      } catch (e) {
        host.status('无法保存 AI 生成的原型');
      } finally {
        savingCreated = false;
        render();
      }
    }
    async function preview() {
      var patches = checkedPatches();
      state.previewId = '';
      if (!patches.length) { setPhase('pending'); renderItems(); return; }
      var id = 'ai-' + Date.now().toString(36) + '-' + (++seq);
      var result = await host.preview(patches, id);
      if (!result || !result.ok) { addLog('error', '画布预览失败，可点「重新预览」再试'); setPhase('stale'); renderItems(); return; }
      state.previewId = id;
      var applied = state.items.filter(function (i) { return i.ok && i.checked; });
      (result.results || []).forEach(function (r) {
        var item = applied[r.index];
        if (item && !r.ok) { item.ok = false; item.checked = false; item.reason = r.reason; }
      });
      if (!state.items.some(function (i) { return i.ok; })) { addLog('error', '修改无法应用到画布'); state.previewId = ''; setPhase('idle'); renderItems(); return; }
      setPhase('pending'); renderItems();
    }
    async function discardPreview() {
      if (!state.previewId) return true;
      var id = state.previewId; state.previewId = '';
      // 撤回失败时宿主会重载页面并回调 resetPreview，此时由调用方继续处理状态，故用标记跳过。
      state.discarding = true;
      try { await host.discard(id); } finally { state.discarding = false; }
      return true;
    }
    // 页面重载后画布上的预览已不存在：只清理面板状态，不再调用 host.discard。
    function resetPreview() {
      if (state.phase !== 'pending' || state.discarding) return false;
      clearItems(); setPhase('idle');
      addLog('system', '预览页面已重载，未应用的 AI 修改已失效');
      host.status('预览页面已重载，已放弃未应用的 AI 修改');
      return true;
    }
    async function toggle(item, checked) {
      if (state.busy || state.phase !== 'pending') return;
      state.busy = true;
      try { item.checked = checked; await discardPreview(); await preview(); } finally { state.busy = false; }
    }
    // 全选/全不选：一次重算预览，避免逐项触发多次撤回与预览。
    async function toggleAll(checked) {
      if (state.busy || state.phase !== 'pending') return;
      state.busy = true;
      try {
        state.items.forEach(function (i) { if (i.ok) i.checked = checked; });
        await discardPreview(); await preview();
      } finally { state.busy = false; }
    }
    function autoGrow() {
      if (!input.style) return;
      input.style.height = 'auto';
      var height = input.scrollHeight;
      if (typeof height === 'number' && height > 0) input.style.height = Math.min(height, 220) + 'px';
    }
    // 附件区：渲染缩略图与移除按钮；state.attachments / quickAttachments 始终保存已校验的图片对象。
    function renderAttachmentStrip(container, list, onRemove) {
      if (!container) return;
      container.replaceChildren();
      container.hidden = list.length === 0;
      list.forEach(function (image, index) {
        var item = el('div', 'ai-attachment');
        var img = el('img', 'ai-attachment-img');
        img.src = imageUrl(image); img.alt = image.name || ('图片 ' + (index + 1));
        var remove = button('', '', 'ai-attachment-remove');
        remove.textContent = '\u00d7';
        remove.title = '移除图片'; remove.setAttribute('aria-label', '移除图片 ' + (index + 1));
        remove.addEventListener('click', function () { onRemove(index); });
        item.append(img, remove);
        container.appendChild(item);
      });
    }
    function renderAttachments() { renderAttachmentStrip(attachments, state.attachments, removeAttachment); }
    function renderQuickAttachments() { renderAttachmentStrip(quickAttachments, state.quickAttachments, removeQuickAttachment); }
    function removeAttachment(index) {
      var next = state.attachments.slice();
      next.splice(index, 1);
      state.attachments = next;
      renderAttachments();
    }
    function removeQuickAttachment(index) {
      var next = state.quickAttachments.slice();
      next.splice(index, 1);
      state.quickAttachments = next;
      renderQuickAttachments();
    }
    function addImages(images) {
      var normalized = protocol.normalizeImages(state.attachments.concat(images));
      if (!normalized.ok) { host.status(normalized.error); return false; }
      state.attachments = normalized.images;
      renderAttachments();
      return true;
    }
    function addQuickImages(images) {
      var normalized = protocol.normalizeImages(state.quickAttachments.concat(images));
      if (!normalized.ok) { host.status(normalized.error); return false; }
      state.quickAttachments = normalized.images;
      renderQuickAttachments();
      return true;
    }
    var attachmentQueue = Promise.resolve();
    function addImageFilesWith(files, add) {
      var list = [];
      for (var i = 0; i < files.length; i++) if (files[i] && typeof files[i] === 'object') list.push(files[i]);
      if (!list.length) return Promise.resolve(false);
      // 串行处理连续粘贴/拖入，避免并发读取时后一张覆盖前一张。
      attachmentQueue = attachmentQueue.then(function () {
        return Promise.all(list.map(readImageFile)).then(function (images) {
          var valid = images.filter(Boolean);
          if (!valid.length) { host.status('无法读取图片，仅支持 PNG、JPEG、GIF、WebP'); return false; }
          if (valid.length < list.length) host.status('部分图片无法读取，已忽略');
          return add(valid);
        });
      });
      return attachmentQueue;
    }
    function addImageFiles(files) { return addImageFilesWith(files, addImages); }
    function addQuickImageFiles(files) { return addImageFilesWith(files, addQuickImages); }
    async function apply() {
      if (state.phase !== 'pending' || state.busy) return false;
      var patches = checkedPatches();
      if (!patches.length || !state.previewId) { await discard(); return false; }
      host.commit(protocol.batchFrom(patches, state.previewId, state.message));
      state.previewId = ''; clearItems(); setPhase('idle'); host.status('已应用 AI 修改');
      return true;
    }
    async function discard() {
      if (state.phase !== 'pending' && state.phase !== 'stale') return false;
      await discardPreview(); clearItems(); setPhase('idle'); host.status('已放弃 AI 修改');
      return true;
    }
    async function externalEdit() {
      if (state.phase !== 'pending') return;
      await discardPreview();
      setPhase('stale'); renderItems();
      host.status('画布已被编辑，已撤回 AI 预览，可点「重新预览」');
    }
    async function guard(label) {
      if (!hasPending()) return true;
      var choice = await api.confirmPending(label);
      if (choice === 'apply') { await apply(); return true; }
      if (choice === 'discard') { await discard(); return true; }
      return false;
    }
    // 新会话：有待确认预览时先按「应用 / 放弃 / 取消」处理，再清空多轮历史、记录和待确认清单。
    // 支持会话记录时向主进程取一个尚未落盘的新会话（首轮完成后才写入历史），否则只清空本页签。
    async function newSession() {
      if (state.phase === 'running' || state.busy || state.sending || sessionChanging || savingCreated) return false;
      if (!(await guard('新会话'))) return false;
      // 待确认清单需清空：stale，或 pending 但已全部取消勾选。后者此时画布上没有预览（previewId 为空），清空清单即可。
      if (state.phase === 'stale' || state.phase === 'pending') { clearItems(); setPhase('idle'); }
      if (sessionsAvailable) {
        if (!(await changeSession('newSession'))) return false;
      } else {
        state.history = []; state.message = '';
        state.instruction = ''; state.instructionImages = [];
        state.attachments = []; renderAttachments();
        state.quickAttachments = []; renderQuickAttachments();
        log.replaceChildren(); syncEmpty();
      }
      host.status('已开始新会话');
      return true;
    }
    function handleEvent(event) {
      // ai-run 回复尚未处理时先暂存；回复后由 run() 重放，只有 requestId 与本次运行一致的事件才生效。
      if (state.starting) { if (event) state.early.push(event); return; }
      if (!event || event.requestId !== state.requestId || state.phase !== 'running') return;
      if (event.type === 'progress') { state.lastProgress = event.text; renderProgress(); return; }
      if (event.type === 'delta') { applyDelta(event); return; }
      if (event.type === 'result') { onResult(event.data); return; }
      var item = state.runItem;
      var message = event.code === 'auth' && item && item.kind === 'cli' ? item.name + ' 未登录：' + (LOGIN_HINT[item.agentId] || '请先登录') : event.message;
      finishStream();
      addLog(event.code === 'cancelled' ? 'system' : 'error', message, { retry: (state.instruction || state.instructionImages.length) ? retryLast : null });
      setPhase('idle');
    }
    function retryLast() {
      if ((!state.instruction && !state.instructionImages.length) || state.phase === 'running' || state.sending || state.busy) return;
      var selection = requestSelection, images = state.instructionImages.slice();
      if (selection && selection.quick) {
        if (selection.mode === 'create') sendCreate(state.instruction, images);
        else sendQuickEdit(state.instruction, images);
      } else send(state.instruction, images);
    }

    cancelButton.addEventListener('click', function () { if (state.requestId && state.phase === 'running') api.cancel(state.requestId); });
    createButton.addEventListener('click', openCreate);
    createSave.addEventListener('click', saveCreated);
    if (sessionsAvailable) {
      historyButton.addEventListener('click', function () { openSessions(); });
      sessionCloseButton.addEventListener('click', function () { closeSessions(); });
      sessionCancelButton.addEventListener('click', function () { closeSessions(); });
      sessionNewButton.addEventListener('click', async function () { if (await newSession()) closeSessions(); });
      sessionMask.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape') return;
        event.preventDefault(); event.stopPropagation();
        closeSessions();
      });
    }
    applyButton.addEventListener('click', function () { apply(); });
    discardButton.addEventListener('click', function () { discard(); });
    repreviewButton.addEventListener('click', async function () {
      if (state.phase !== 'stale' || state.busy || sessionChanging) return;
      if (host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，无法重新预览'); clearItems(); setPhase('idle'); return; }
      state.busy = true;
      try { await preview(); } finally { state.busy = false; }
    });
    sendButton.addEventListener('click', function () { send(); });
    input.addEventListener('input', autoGrow);
    attachButton.addEventListener('click', function () { imageInput.click(); });
    imageInput.addEventListener('change', function () {
      var files = imageInput.files ? Array.prototype.slice.call(imageInput.files) : [];
      imageInput.value = '';
      addImageFiles(files);
    });
    // 粘贴图片：只识别剪贴板里的 image/*；同时带文字时保留文字粘贴，图片单独进附件区。
    input.addEventListener('paste', function (event) {
      var files = clipboardImageFiles(event);
      if (!files.length) return;
      var text = '';
      try { text = event.clipboardData && event.clipboardData.getData ? event.clipboardData.getData('text/plain') || '' : ''; } catch (e) {}
      if (!text) event.preventDefault();
      addImageFiles(files);
    });
    // 拖入图片到输入区也能添加。
    composer.addEventListener('dragover', function (event) {
      var types = event.dataTransfer && event.dataTransfer.types;
      if (!types || Array.prototype.indexOf.call(types, 'Files') < 0) return;
      event.preventDefault();
    });
    composer.addEventListener('drop', function (event) {
      var files = event.dataTransfer && event.dataTransfer.files ? Array.prototype.slice.call(event.dataTransfer.files) : [];
      if (!files.length) return;
      event.preventDefault();
      addImageFiles(files);
    });
    scopeSelect.addEventListener('change', function () { state.scope = scopeSelect.value; });
    selectAllBox.addEventListener('click', function () { toggleAll(selectAllBox.checked); });
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
    });
    agentSelect.addEventListener('change', function () {
      if (agentSelect.value) api.saveSettings({ defaultTarget: targets.parse(agentSelect.value) });
      renderModels(); render();
    });
    modelSelect.addEventListener('change', function () {
      modelCustom.hidden = modelSelect.value !== CUSTOM_MODEL;
      if (modelCustom.hidden) { modelCustom.value = ''; saveModel(); }
      else modelCustom.focus();
    });
    modelCustom.addEventListener('change', saveModel);
    settingsToggle.addEventListener('click', function () { host.openSettings(); });
    newSessionButton.addEventListener('click', function () { newSession(); });
    function setQuickMode(mode) {
      state.quickMode = mode;
      quickInput.placeholder = mode === 'create' ? CREATE_QUICK_PLACEHOLDER : EDIT_QUICK_PLACEHOLDER;
    }
    function openCreate() {
      if (!quickInput) return;
      host.showTab();
      setQuickMode('create');
      renderQuickAttachments();
      options.quickMount.hidden = false; quickInput.focus();
    }
    function closeQuick() { if (options.quickMount) options.quickMount.hidden = true; if (quickInput) setQuickMode('edit'); }
    if (quickInput) {
      quickInput.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') { event.preventDefault(); closeQuick(); return; }
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          var value = quickInput.value, mode = state.quickMode;
          var images = state.quickAttachments.slice();
          quickInput.value = ''; closeQuick();
          if (mode === 'create') sendCreate(value, images);
          else { host.showTab(); sendQuickEdit(value, images); }
        }
      });
      quickAttachButton.addEventListener('click', function () { quickImageInput.click(); });
      quickImageInput.addEventListener('change', function () {
        var files = quickImageInput.files ? Array.prototype.slice.call(quickImageInput.files) : [];
        quickImageInput.value = '';
        addQuickImageFiles(files);
      });
      // 快捷浮层同样支持粘贴与拖入图片。
      quickInput.addEventListener('paste', function (event) {
        var files = clipboardImageFiles(event);
        if (!files.length) return;
        var text = '';
        try { text = event.clipboardData && event.clipboardData.getData ? event.clipboardData.getData('text/plain') || '' : ''; } catch (e) {}
        if (!text) event.preventDefault();
        addQuickImageFiles(files);
      });
      options.quickMount.addEventListener('dragover', function (event) {
        var types = event.dataTransfer && event.dataTransfer.types;
        if (!types || Array.prototype.indexOf.call(types, 'Files') < 0) return;
        event.preventDefault();
      });
      options.quickMount.addEventListener('drop', function (event) {
        var files = event.dataTransfer && event.dataTransfer.files ? Array.prototype.slice.call(event.dataTransfer.files) : [];
        if (!files.length) return;
        event.preventDefault();
        addQuickImageFiles(files);
      });
    }

    var ready = refreshTargets().catch(function (e) { addLog('error', '无法读取 AI 模型列表：' + (e && e.message || e)); });
    if (sessionsAvailable) ready = Promise.all([ready, refreshSessions()]);
    render();
    return {
      ready: ready, send: send, handleEvent: handleEvent, apply: apply, discard: discard, externalEdit: externalEdit, guard: guard, resetPreview: resetPreview,
      setSelection: function (sel) { state.selection = sel && sel.selector ? sel : null; render(); },
      hasPending: hasPending,
      phase: function () { return state.phase; },
      openCreate: openCreate,
      openQuick: function () {
        if (!options.quickMount || !quickInput) return;
        setQuickMode('edit');
        renderQuickAttachments();
        options.quickMount.hidden = false; quickInput.focus();
      },
      openSettings: function () { host.openSettings(); },
      newSession: newSession,
      openSessions: openSessions,
      closeSessions: closeSessions,
      isSessionsOpen: function () { return !!sessionMask && !sessionMask.hidden; },
      refresh: refreshTargets
    };
  }
  return { create: create };
});
