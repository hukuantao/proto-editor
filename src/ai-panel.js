/* AI 页签：会话、进度、待确认清单和 Ctrl+K 浮层。只通过注入的 api/host 与外界交互，便于 jsdom 测试。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEAiPanel = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var LOGIN_HINT = { claude: '请在终端运行 claude 并输入 /login 完成登录后重试', codex: '请在终端运行 codex login 完成登录后重试' };
  function create(options) {
    var doc = options.document, mount = options.mount, api = options.api, host = options.host, protocol = options.protocol;
    var state = { phase: 'idle', agents: [], settings: null, selection: null, history: [], requestId: '', startedAt: 0,
      timer: null, instruction: '', context: null, refs: null, docKey: '', retried: false, message: '', items: [], previewId: '', busy: false, discarding: false, sending: false, pendingNotified: false };
    var seq = 0;
    function el(tag, cls, text) { var node = doc.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; }
    function button(id, text, cls) { var node = el('button', cls || '', text); node.type = 'button'; node.id = id; return node; }

    var agentSelect = el('select', 'ai-agent'); agentSelect.id = 'ai-agent';
    var settingsToggle = button('ai-settings-toggle', '设置', 'ai-link');
    var header = el('div', 'ai-header'); header.append(el('span', 'ai-label', 'Agent'), agentSelect, settingsToggle);
    var settingsBox = el('div', 'ai-settings'); settingsBox.id = 'ai-settings'; settingsBox.hidden = true;
    var timeoutInput = el('input'); timeoutInput.id = 'ai-timeout'; timeoutInput.type = 'number'; timeoutInput.min = '1'; timeoutInput.max = '3600';
    var settingsSave = button('ai-settings-save', '保存设置');
    var timeoutLabel = el('label', 'ai-field', '超时（秒）'); timeoutLabel.append(timeoutInput);
    settingsBox.append(timeoutLabel, settingsSave);
    var target = el('div', 'ai-target'); target.id = 'ai-target';
    var log = el('div', 'ai-log'); log.id = 'ai-log'; log.setAttribute('aria-live', 'polite');
    var progress = el('div', 'ai-progress'); progress.id = 'ai-progress'; progress.hidden = true;
    var progressText = el('span', 'ai-progress-text'), cancelButton = button('ai-cancel', '取消');
    progress.append(progressText, cancelButton);
    var pending = el('div', 'ai-pending'); pending.id = 'ai-pending'; pending.hidden = true;
    var list = el('ul', 'ai-pending-list');
    var applyButton = button('ai-apply', '应用', 'primary'), discardButton = button('ai-discard', '放弃'), repreviewButton = button('ai-repreview', '重新预览');
    var pendingActions = el('div', 'ai-pending-actions'); pendingActions.append(applyButton, discardButton, repreviewButton);
    pending.append(el('div', 'ai-pending-title', '待确认的修改'), list, pendingActions);
    var input = el('textarea', 'ai-input'); input.id = 'ai-input'; input.rows = 3;
    input.placeholder = '描述要对所选元件做的修改，Enter 发送，Shift+Enter 换行';
    var sendButton = button('ai-send', '发送', 'primary ai-send');
    mount.replaceChildren(header, settingsBox, target, log, progress, pending, input, sendButton);

    var quickInput = null;
    if (options.quickMount) {
      quickInput = el('input', 'ai-quick-input'); quickInput.id = 'ai-quick-input'; quickInput.type = 'text';
      quickInput.placeholder = '让 AI 修改所选元件，Enter 发送，Esc 关闭';
      options.quickMount.replaceChildren(el('span', 'ai-quick-label', 'AI'), quickInput);
    }

    function agentLabel(id) { var found = state.agents.filter(function (a) { return a.id === id; })[0]; return found ? found.label : id; }
    function addLog(role, text) { var item = el('div', 'ai-msg ai-msg-' + role, text); log.appendChild(item); log.scrollTop = log.scrollHeight; }
    function render() {
      var sel = state.selection;
      target.textContent = sel && sel.selector ? '目标：' + (sel.hint || sel.selector) + (sel.selectors && sel.selectors.length > 1 ? '（共 ' + sel.selectors.length + ' 个）' : '') : '请先在画布中选择元件';
      progress.hidden = state.phase !== 'running';
      pending.hidden = state.phase !== 'pending' && state.phase !== 'stale';
      applyButton.hidden = state.phase !== 'pending';
      repreviewButton.hidden = state.phase !== 'stale';
      sendButton.disabled = state.phase === 'running' || !agentSelect.value || !(sel && sel.selector);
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
    function startTimer() {
      stopTimer();
      var label = agentLabel(agentSelect.value);
      function tickText() { progressText.textContent = label + ' 生成中… ' + Math.round((Date.now() - state.startedAt) / 1000) + 's'; }
      tickText();
      state.timer = (doc.defaultView || globalThis).setInterval(tickText, 1000);
    }
    function stopTimer() { if (state.timer) { (doc.defaultView || globalThis).clearInterval(state.timer); state.timer = null; } }
    function checkedPatches() { return state.items.filter(function (i) { return i.ok && i.checked; }).map(function (i) { return i.patch; }); }
    function renderItems() {
      var rows = state.items.map(function (item) {
        var row = el('li', item.ok ? '' : 'is-failed'), box = el('input');
        box.type = 'checkbox'; box.checked = !!item.checked; box.disabled = !item.ok || state.phase !== 'pending';
        box.addEventListener('click', function () { toggle(item, box.checked); });
        var label = el('span', 'ai-item-text', item.summary + (item.ok ? '' : '（' + item.reason + '）'));
        row.append(box, label);
        return row;
      });
      list.replaceChildren.apply(list, rows);
    }
    function clearItems() { state.items = []; state.previewId = ''; renderItems(); }

    async function refreshAgents() {
      var detected = await api.detect(), settings = await api.getSettings();
      state.agents = (detected && detected.agents) || []; state.settings = settings;
      var optionNodes = state.agents.map(function (a) {
        var option = el('option', '', a.label + (a.available ? '' : '（' + (a.reason || '不可用') + '）'));
        option.value = a.id; option.disabled = !a.available; return option;
      });
      agentSelect.replaceChildren.apply(agentSelect, optionNodes);
      var preferred = state.agents.filter(function (a) { return a.available && a.id === settings.defaultAgent; })[0] ||
        state.agents.filter(function (a) { return a.available; })[0];
      agentSelect.value = preferred ? preferred.id : '';
      timeoutInput.value = String(Math.round(settings.timeoutMs / 1000));
      render();
    }

    async function run(retryError) {
      var prompt = protocol.buildPrompt({ mode: 'edit', instruction: state.instruction, context: state.context, history: state.history, retryError: retryError });
      var previousId = state.requestId;
      var response = await api.run({ agent: agentSelect.value, mode: 'edit', prompt: prompt });
      if (!response || !response.ok) {
        addLog('error', (response && response.error) || 'AI 请求未能启动');
        // 等待期间若另一次 run 已启动成功（requestId 已变），不能把它的 running 覆盖成 idle，否则它的结果会被丢弃。
        if (state.requestId === previousId) setPhase('idle');
        return false;
      }
      state.requestId = response.requestId; state.startedAt = Date.now();
      setPhase('running'); startTimer();
      return true;
    }
    // 发送入口：同一时刻只处理一次，避免双击或 Enter 加点击造成两次 api.run。
    async function send(text) {
      var instruction = String(text == null ? input.value : text).trim();
      if (!instruction || state.phase === 'running' || state.busy || state.sending) return false;
      state.sending = true;
      try { return await sendNow(instruction, text); } finally { state.sending = false; }
    }
    async function sendNow(instruction, text) {
      var sel = state.selection;
      if (!sel || !sel.selector) { host.status('请先在画布中选择元件'); return false; }
      if (!agentSelect.value) { host.status('没有可用的 agent，请先安装 Claude Code 或 Codex'); return false; }
      if (state.settings && !state.settings.privacyAcknowledged) {
        if (!(await api.confirmPrivacy())) return false;
        state.settings.privacyAcknowledged = true;
      }
      // 继续追问时先撤回当前预览，上一轮结果已在历史中。
      if (state.phase === 'pending') await discardPreview();
      var ctx = await host.requestContext(sel);
      if (!ctx || !ctx.ok) { host.status((ctx && ctx.error) || '无法读取所选元件，请重新选择'); clearItems(); setPhase('idle'); return false; }
      clearItems();
      state.context = ctx.context; state.refs = ctx.refs; state.docKey = host.getDocumentKey();
      state.instruction = instruction; state.retried = false;
      if (text == null) input.value = '';
      addLog('user', instruction);
      return run(null);
    }
    async function onResult(data) {
      stopTimer();
      if (host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，本次结果已丢弃'); setPhase('idle'); return; }
      var parsed = protocol.parseResult('edit', data);
      if (!parsed.ok) {
        if (!state.retried) { state.retried = true; addLog('system', '输出格式无效（' + parsed.error + '），正在重试一次'); await run(parsed.error); return; }
        addLog('error', 'AI 输出无效：' + parsed.error + (typeof data === 'string' && data ? '\n原始回复：' + data.slice(0, 500) : ''));
        setPhase('idle'); return;
      }
      state.message = parsed.message;
      state.history.push({ role: 'user', text: state.instruction }, { role: 'assistant', text: parsed.message });
      addLog('assistant', parsed.message);
      state.items = protocol.toPatches(parsed.patches, state.refs).map(function (item) { item.checked = item.ok; return item; });
      if (!state.items.some(function (i) { return i.ok; })) {
        addLog('error', state.items.length ? '没有可应用的修改：' + state.items.map(function (i) { return i.reason; }).join('；') : 'AI 没有给出修改');
        clearItems(); setPhase('idle'); return;
      }
      await preview();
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
    function handleEvent(event) {
      if (!event || event.requestId !== state.requestId || state.phase !== 'running') return;
      if (event.type === 'progress') { progressText.textContent = event.text + ' · ' + Math.round((Date.now() - state.startedAt) / 1000) + 's'; return; }
      if (event.type === 'result') { onResult(event.data); return; }
      var message = event.code === 'auth' ? agentLabel(agentSelect.value) + ' 未登录：' + (LOGIN_HINT[agentSelect.value] || '请先登录') : event.message;
      addLog(event.code === 'cancelled' ? 'system' : 'error', message);
      setPhase('idle');
    }

    cancelButton.addEventListener('click', function () { if (state.requestId && state.phase === 'running') api.cancel(state.requestId); });
    applyButton.addEventListener('click', function () { apply(); });
    discardButton.addEventListener('click', function () { discard(); });
    repreviewButton.addEventListener('click', function () {
      if (state.phase !== 'stale') return;
      if (host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，无法重新预览'); clearItems(); setPhase('idle'); return; }
      preview();
    });
    sendButton.addEventListener('click', function () { send(); });
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
    });
    agentSelect.addEventListener('change', function () { if (agentSelect.value) api.saveSettings({ defaultAgent: agentSelect.value }); render(); });
    settingsToggle.addEventListener('click', function () { settingsBox.hidden = !settingsBox.hidden; });
    settingsSave.addEventListener('click', async function () {
      var seconds = Number(timeoutInput.value);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) { host.status('超时需为 1–3600 之间的整数秒'); return; }
      var result = await api.saveSettings({ defaultAgent: agentSelect.value || state.settings.defaultAgent, timeoutMs: seconds * 1000 });
      if (result && result.ok) { state.settings = Object.assign({}, state.settings, result.settings); settingsBox.hidden = true; host.status(result.warning || 'AI 设置已保存'); }
      else host.status((result && result.error) || 'AI 设置保存失败');
    });
    function closeQuick() { if (options.quickMount) options.quickMount.hidden = true; }
    if (quickInput) {
      quickInput.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') { event.preventDefault(); closeQuick(); return; }
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          var value = quickInput.value; quickInput.value = ''; closeQuick();
          host.showTab(); send(value);
        }
      });
    }

    var ready = refreshAgents().catch(function (e) { addLog('error', '无法探测本机 agent：' + (e && e.message || e)); });
    render();
    return {
      ready: ready, send: send, handleEvent: handleEvent, apply: apply, discard: discard, externalEdit: externalEdit, guard: guard, resetPreview: resetPreview,
      setSelection: function (sel) { state.selection = sel && sel.selector ? sel : null; render(); },
      hasPending: hasPending,
      phase: function () { return state.phase; },
      openQuick: function () {
        if (!state.selection) { host.status('请先在画布中选择元件'); return; }
        if (!options.quickMount || !quickInput) return;
        options.quickMount.hidden = false; quickInput.focus();
      },
      openSettings: function () { settingsBox.hidden = false; timeoutInput.focus(); }
    };
  }
  return { create: create };
});
