/* AI 页签：会话、进度、待确认清单和 Ctrl+K 浮层。只通过注入的 api/host 与外界交互，便于 jsdom 测试。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEAiPanel = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var LOGIN_HINT = { claude: '请在终端运行 claude 并输入 /login 完成登录后重试', codex: '请在终端运行 codex login 完成登录后重试' };
  var CUSTOM_MODEL = '@custom';
  var EDIT_QUICK_PLACEHOLDER = '让 AI 修改所选元件，Enter 发送，Esc 关闭';
  var CREATE_QUICK_PLACEHOLDER = '描述要创建的原型，Enter 生成，Esc 关闭';
  function create(options) {
    var doc = options.document, mount = options.mount, api = options.api, host = options.host, protocol = options.protocol;
    var state = { phase: 'idle', agents: [], settings: null, selection: null, history: [], sessionId: '', requestId: '', startedAt: 0,
      timer: null, instruction: '', context: null, refs: null, docKey: '', retried: false, message: '', items: [], previewId: '', busy: false, discarding: false, sending: false, pendingNotified: false,
      quickMode: 'edit', createdHtml: '' };
    var modelPreferences = {}, requestSelection = null;
    var seq = 0, sessionSeq = 0, listSeq = 0, sessionChanging = false, savingCreated = false;
    var createdHtmlWarned = false;
    var sessionsAvailable = ['listSessions', 'loadSession', 'newSession', 'appendSession', 'deleteSession'].every(function (method) {
      return typeof api[method] === 'function';
    });
    function el(tag, cls, text) { var node = doc.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; }
    function button(id, text, cls) { var node = el('button', cls || '', text); node.type = 'button'; node.id = id; return node; }

    var agentSelect = el('select', 'ai-agent'); agentSelect.id = 'ai-agent';
    var settingsToggle = button('ai-settings-toggle', '设置', 'ai-link');
    var createButton = button('ai-create', 'AI 新建原型', 'ai-link');
    var header = el('div', 'ai-header'); header.append(el('span', 'ai-label', 'Agent'), agentSelect, settingsToggle, createButton);
    var settingsBox = el('div', 'ai-settings'); settingsBox.id = 'ai-settings'; settingsBox.hidden = true;
    var timeoutInput = el('input'); timeoutInput.id = 'ai-timeout'; timeoutInput.type = 'number'; timeoutInput.min = '1'; timeoutInput.max = '3600';
    var settingsSave = button('ai-settings-save', '保存设置');
    var timeoutLabel = el('label', 'ai-field', '超时（秒）'); timeoutLabel.append(timeoutInput);
    settingsBox.append(timeoutLabel, settingsSave);
    var modelSelect = el('select'); modelSelect.id = 'ai-model'; modelSelect.disabled = true;
    var modelRow = el('label', 'ai-header'); modelRow.append(el('span', 'ai-label', '模型'), modelSelect);
    var modelCustom = el('input'); modelCustom.id = 'ai-model-custom'; modelCustom.type = 'text'; modelCustom.hidden = true;
    modelCustom.placeholder = '输入模型名称'; modelCustom.setAttribute('aria-label', '自定义模型');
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
    var createSave = button('ai-create-save', '再次保存', 'ai-send');
    mount.replaceChildren(header, settingsBox, modelRow, modelCustom, target, log, progress, createSave, pending, input, sendButton);
    var sessionList = el('select'); sessionList.id = 'ai-session-list'; sessionList.setAttribute('aria-label', '历史会话');
    var sessionNew = button('ai-session-new', '新建会话'), sessionDelete = button('ai-session-delete', '删除');
    sessionDelete.setAttribute('aria-label', '删除当前会话');
    if (sessionsAvailable) {
      var sessionRow = el('div', 'ai-header'); sessionRow.append(sessionNew, sessionList, sessionDelete);
      mount.prepend(sessionRow);
    }

    var quickInput = null;
    if (options.quickMount) {
      quickInput = el('input', 'ai-quick-input'); quickInput.id = 'ai-quick-input'; quickInput.type = 'text';
      quickInput.placeholder = EDIT_QUICK_PLACEHOLDER;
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
      sendButton.disabled = state.phase === 'running' || sessionChanging || savingCreated || !agentSelect.value || !(sel && sel.selector);
      createSave.hidden = !state.createdHtml || savingCreated;
      createSave.disabled = state.phase === 'running' || sessionChanging;
      sessionDelete.disabled = !state.sessionId;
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
      var label = agentLabel(requestSelection.agent);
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

    function documentPath(key) {
      // 宿主把预览会话编号附在路径后，用于判定异步结果是否仍属于当前画布。
      var separator = key.lastIndexOf('|');
      return separator < 0 ? key : key.slice(0, separator);
    }
    function selectActiveSession() {
      sessionList.value = state.sessionId;
      if (sessionList.selectedIndex < 0) sessionList.value = '';
    }
    async function refreshSessions() {
      var current = ++listSeq;
      try {
        var result = await api.listSessions();
        if (current !== listSeq) return;
        if (!result || !result.ok) { host.status((result && result.error) || '无法读取 AI 会话列表'); return; }
        var placeholder = el('option', '', '历史会话'); placeholder.value = ''; placeholder.disabled = true;
        var dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
        var options = result.sessions.map(function (session) {
          var date = new Date(session.updatedAt);
          var title = session.title || '未命名会话';
          var option = el('option', '', isNaN(date.getTime()) ? title : title + ' · ' + dateFormat.format(date));
          option.value = session.id;
          return option;
        });
        sessionList.replaceChildren(placeholder, ...options);
        selectActiveSession();
      } catch (e) {
        if (current === listSeq) host.status('无法读取 AI 会话列表');
      }
    }
    function activateSession(session) {
      state.sessionId = session ? session.id : '';
      state.history = session ? session.messages.slice() : [];
      state.message = ''; state.context = null; state.refs = null; state.docKey = '';
      clearItems(); log.replaceChildren();
      state.history.forEach(function (message) {
        addLog(message.role, message.role === 'user' ? '用户：' + message.text : message.text);
      });
      if (session && session.documentPath && session.documentPath !== documentPath(host.getDocumentKey())) {
        state.selection = null;
        host.status('已切换到其它原型的会话，请重新在画布中选择元件');
      }
      setPhase('idle');
    }
    async function changeSession(method, id) {
      selectActiveSession();
      if (state.phase === 'running' || state.sending) { host.status('AI 正在生成，请先取消或等待完成'); return; }
      if (savingCreated) return;
      if (hasPending() || state.busy) { host.status('请先应用或放弃当前 AI 修改'); return; }
      var current = ++sessionSeq;
      sessionChanging = true; render();
      try {
        var result = await api[method](id);
        if (current !== sessionSeq) return;
        if (!result || !result.ok) { host.status((result && result.error) || 'AI 会话操作失败'); return; }
        if (method !== 'deleteSession' || result.deleted) activateSession(result.session);
        if (result.warning) host.status(result.warning);
      } catch (e) {
        if (current === sessionSeq) host.status('AI 会话操作失败');
      } finally {
        if (current === sessionSeq) { sessionChanging = false; render(); }
        // 新建后选中历史占位项，删除后重新读取摘要。
        if (method !== 'loadSession') refreshSessions();
        else if (current === sessionSeq) selectActiveSession();
      }
    }
    async function appendSession(messages) {
      try {
        var result = await api.appendSession({ sessionId: state.sessionId, turnId: requestSelection.turnId,
          agent: requestSelection.agent, model: requestSelection.model, documentPath: documentPath(state.docKey), messages: messages });
        if (!result || !result.ok) { host.status((result && result.error) || '无法保存 AI 会话记录'); return; }
        state.sessionId = result.session.id;
        if (result.warning) host.status(result.warning);
        refreshSessions();
      } catch (e) { host.status('无法保存 AI 会话记录'); }
    }

    function renderModels() {
      var id = agentSelect.value, agent = state.agents.find(function (item) { return item.id === id; });
      var models = (agent && agent.models) || [], saved = modelPreferences[id] || '';
      var choices = [{ id: '', label: 'CLI 默认' }].concat(models, [{ id: CUSTOM_MODEL, label: '自定义…' }]);
      modelSelect.replaceChildren.apply(modelSelect, choices.map(function (model) {
        var option = el('option', '', model.label); option.value = model.id; return option;
      }));
      modelSelect.disabled = !agent;
      var custom = !!saved && !models.some(function (model) { return model.id === saved; });
      modelSelect.value = custom ? CUSTOM_MODEL : saved;
      modelCustom.hidden = !custom;
      modelCustom.value = custom ? saved : '';
    }
    function selectedModel() {
      return modelSelect.value === CUSTOM_MODEL ? modelCustom.value : modelSelect.value;
    }
    async function saveModel() {
      var id = agentSelect.value, model = selectedModel();
      if (!id) return;
      if (!protocol.isValidModel(model)) { host.status('模型名称无效'); return; }
      if ((modelPreferences[id] || '') === model) return;
      modelPreferences = Object.assign({}, modelPreferences, { [id]: model });
      try {
        var result = await api.saveSettings({ models: modelPreferences });
        if (!result || !result.ok) host.status((result && result.error) || 'AI 设置保存失败');
        else if (result.warning) host.status(result.warning);
      } catch (e) { host.status('AI 设置保存失败'); }
    }
    async function refreshAgents() {
      var detected = await api.detect(), settings = (detected && detected.settings) || await api.getSettings();
      state.agents = (detected && detected.agents) || []; state.settings = settings;
      modelPreferences = settings.models || {};
      var optionNodes = state.agents.map(function (a) {
        var option = el('option', '', a.label + (a.available ? '' : '（' + (a.reason || '不可用') + '）'));
        option.value = a.id; option.disabled = !a.available; return option;
      });
      agentSelect.replaceChildren.apply(agentSelect, optionNodes);
      var preferred = state.agents.filter(function (a) { return a.available && a.id === settings.defaultAgent; })[0] ||
        state.agents.filter(function (a) { return a.available; })[0];
      agentSelect.value = preferred ? preferred.id : '';
      timeoutInput.value = String(Math.round(settings.timeoutMs / 1000));
      renderModels(); render();
    }

    async function run(retryError) {
      var mode = requestSelection.mode;
      var prompt = protocol.buildPrompt({ mode: mode, instruction: state.instruction, context: state.context, history: state.history, retryError: retryError });
      var previousId = state.requestId, response;
      try {
        response = await api.run({ agent: requestSelection.agent, model: requestSelection.model, mode: mode, prompt: prompt });
      } catch (e) {
        response = { ok: false, error: e && e.message };
      }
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
    function send(text) { return sendInstruction(text, 'edit'); }
    function sendCreate(text) { return sendInstruction(text, 'create'); }
    async function sendInstruction(text, mode) {
      var instruction = String(text == null ? input.value : text).trim();
      if (!instruction || state.phase === 'running' || state.busy || state.sending || sessionChanging || savingCreated) return false;
      state.sending = true;
      try { return await sendNow(instruction, text, mode); } finally { state.sending = false; }
    }
    async function sendNow(instruction, text, mode) {
      var sel = state.selection;
      if (mode === 'edit' && (!sel || !sel.selector)) { host.status('请先在画布中选择元件'); return false; }
      var agent = agentSelect.value, model = selectedModel();
      if (!agent) { host.status('没有可用的 agent，请先安装 Claude Code 或 Codex'); return false; }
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
        var ctx = await host.requestContext(sel);
        if (!ctx || !ctx.ok) { host.status((ctx && ctx.error) || '无法读取所选元件，请重新选择'); clearItems(); setPhase('idle'); return false; }
        state.context = ctx.context; state.refs = ctx.refs; state.docKey = host.getDocumentKey();
      }
      clearItems();
      state.instruction = instruction; state.retried = false;
      // 格式重试沿用同一个会话轮次及发送时选中的 agent 和模型。
      var crypto = (doc.defaultView || globalThis).crypto;
      var turnId = crypto && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now() + '-' + Math.random();
      requestSelection = { agent: agent, model: model, turnId: turnId, mode: mode, sourcePath: sourcePath };
      if (text == null) input.value = '';
      addLog('user', instruction);
      return run(null);
    }
    async function onResult(data) {
      stopTimer();
      var mode = requestSelection.mode;
      if (mode === 'edit' && host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，本次结果已丢弃'); setPhase('idle'); return; }
      var parsed = protocol.parseResult(mode, data);
      if (!parsed.ok) {
        if (!state.retried) { state.retried = true; addLog('system', '输出格式无效（' + parsed.error + '），正在重试一次'); await run(parsed.error); return; }
        addLog('error', 'AI 输出无效：' + parsed.error + (typeof data === 'string' && data ? '\n原始回复：' + data.slice(0, 500) : ''));
        setPhase('idle'); return;
      }
      if (mode === 'create') {
        addLog('assistant', parsed.message);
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
      var messages = [{ role: 'user', text: state.instruction }, { role: 'assistant', text: parsed.message }];
      state.history = state.history.concat(messages);
      addLog('assistant', parsed.message);
      if (sessionsAvailable) {
        await appendSession(messages);
        if (host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，本次结果已丢弃'); setPhase('idle'); return; }
      }
      state.items = protocol.toPatches(parsed.patches, state.refs).map(function (item) { item.checked = item.ok; return item; });
      if (!state.items.some(function (i) { return i.ok; })) {
        addLog('error', state.items.length ? '没有可应用的修改：' + state.items.map(function (i) { return i.reason; }).join('；') : 'AI 没有给出修改');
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
        sessionList.value = '';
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
      if (event.type === 'result') { state.requestId = ''; onResult(event.data); return; }
      var agent = requestSelection.agent;
      var message = event.code === 'auth' ? agentLabel(agent) + ' 未登录：' + (LOGIN_HINT[agent] || '请先登录') : event.message;
      addLog(event.code === 'cancelled' ? 'system' : 'error', message);
      setPhase('idle');
    }

    cancelButton.addEventListener('click', function () { if (state.requestId && state.phase === 'running') api.cancel(state.requestId); });
    createButton.addEventListener('click', openCreate);
    createSave.addEventListener('click', saveCreated);
    sessionNew.addEventListener('click', function () { changeSession('newSession'); });
    sessionList.addEventListener('change', function () { if (sessionList.value) changeSession('loadSession', sessionList.value); });
    sessionDelete.addEventListener('click', function () { if (state.sessionId) changeSession('deleteSession', state.sessionId); });
    applyButton.addEventListener('click', function () { apply(); });
    discardButton.addEventListener('click', function () { discard(); });
    repreviewButton.addEventListener('click', async function () {
      if (state.phase !== 'stale' || state.busy || sessionChanging) return;
      if (host.getDocumentKey() !== state.docKey) { addLog('system', '原型已切换，无法重新预览'); clearItems(); setPhase('idle'); return; }
      state.busy = true;
      try { await preview(); } finally { state.busy = false; }
    });
    sendButton.addEventListener('click', function () { send(); });
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
    });
    agentSelect.addEventListener('change', function () {
      if (agentSelect.value) api.saveSettings({ defaultAgent: agentSelect.value });
      renderModels(); render();
    });
    modelSelect.addEventListener('change', function () {
      modelCustom.hidden = modelSelect.value !== CUSTOM_MODEL;
      if (modelCustom.hidden) { modelCustom.value = ''; saveModel(); }
      else modelCustom.focus();
    });
    modelCustom.addEventListener('change', saveModel);
    settingsToggle.addEventListener('click', function () { settingsBox.hidden = !settingsBox.hidden; });
    settingsSave.addEventListener('click', async function () {
      var seconds = Number(timeoutInput.value);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) { host.status('超时需为 1–3600 之间的整数秒'); return; }
      var result = await api.saveSettings({ defaultAgent: agentSelect.value || state.settings.defaultAgent, timeoutMs: seconds * 1000 });
      if (result && result.ok) { state.settings = Object.assign({}, state.settings, result.settings); settingsBox.hidden = true; host.status(result.warning || 'AI 设置已保存'); }
      else host.status((result && result.error) || 'AI 设置保存失败');
    });
    function setQuickMode(mode) {
      state.quickMode = mode;
      quickInput.placeholder = mode === 'create' ? CREATE_QUICK_PLACEHOLDER : EDIT_QUICK_PLACEHOLDER;
    }
    function openCreate() {
      if (!quickInput) return;
      host.showTab();
      setQuickMode('create');
      options.quickMount.hidden = false; quickInput.focus();
    }
    function closeQuick() { options.quickMount.hidden = true; setQuickMode('edit'); }
    if (quickInput) {
      quickInput.addEventListener('keydown', function (event) {
        if (event.key === 'Escape') { event.preventDefault(); closeQuick(); return; }
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          var value = quickInput.value, mode = state.quickMode;
          quickInput.value = ''; closeQuick();
          if (mode === 'create') sendCreate(value);
          else { host.showTab(); send(value); }
        }
      });
    }

    var ready = refreshAgents().catch(function (e) { addLog('error', '无法探测本机 agent：' + (e && e.message || e)); });
    if (sessionsAvailable) ready = Promise.all([ready, refreshSessions()]);
    render();
    return {
      ready: ready, send: send, handleEvent: handleEvent, apply: apply, discard: discard, externalEdit: externalEdit, guard: guard, resetPreview: resetPreview,
      setSelection: function (sel) { state.selection = sel && sel.selector ? sel : null; render(); },
      hasPending: hasPending,
      phase: function () { return state.phase; },
      openCreate: openCreate,
      openQuick: function () {
        if (!state.selection) { host.status('请先在画布中选择元件'); return; }
        if (!options.quickMount || !quickInput) return;
        setQuickMode('edit');
        options.quickMount.hidden = false; quickInput.focus();
      },
      openSettings: function () { settingsBox.hidden = false; timeoutInput.focus(); }
    };
  }
  return { create: create };
});
