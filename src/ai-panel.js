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
    var doc = options.document, mount = options.mount, api = options.api, host = options.host, protocol = options.protocol, targets = options.targets;
    // starting：ai-run 回复尚未处理；early 暂存这期间到达的事件；runItem 记录本次运行的目标（用于进度与登录提示）。
    var state = { phase: 'idle', agents: [], groups: [], starting: false, early: [], runItem: null, settings: null, selection: null, history: [], sessionId: '', requestId: '', startedAt: 0,
      lastProgress: '', timer: null, instruction: '', context: null, refs: null, docKey: '', retried: false, message: '', items: [], previewId: '', busy: false, discarding: false, sending: false, pendingNotified: false,
      quickMode: 'edit', createdHtml: '' };
    // modelPreferences：本机 CLI agent 的模型偏好；requestSelection：发送时锁定的目标、模式与会话轮次，格式重试沿用。
    var modelPreferences = {}, requestSelection = null;
    var seq = 0, sessionSeq = 0, listSeq = 0, sessionChanging = false, savingCreated = false;
    var createdHtmlWarned = false;
    var sessionsAvailable = ['listSessions', 'loadSession', 'newSession', 'appendSession', 'deleteSession'].every(function (method) {
      return typeof api[method] === 'function';
    });
    function el(tag, cls, text) { var node = doc.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; }
    function button(id, text, cls) { var node = el('button', cls || '', text); node.type = 'button'; node.id = id; return node; }

    // 下拉值是 ai-targets 的目标键（cli:claude、provider:<id>:<模型>）；id 沿用 ai-agent 以兼容既有样式与测试。
    var agentSelect = el('select', 'ai-agent'); agentSelect.id = 'ai-agent'; agentSelect.setAttribute('aria-label', '模型');
    var newSessionButton = button('ai-new-session', '新会话', 'ai-link');
    var settingsToggle = button('ai-settings-toggle', '设置', 'ai-link');
    var createButton = button('ai-create', 'AI 新建原型', 'ai-link');
    var header = el('div', 'ai-header'); header.append(el('span', 'ai-label', '模型'), agentSelect, newSessionButton, settingsToggle, createButton);
    // 选中本机 agent 时才显示：在该 agent 内再选模型（CLI 默认、预设或自定义）。服务商模型已在上面的下拉中选定。
    var modelSelect = el('select'); modelSelect.id = 'ai-model'; modelSelect.disabled = true; modelSelect.setAttribute('aria-label', 'CLI 模型');
    var modelRow = el('label', 'ai-header'); modelRow.append(el('span', 'ai-label', 'CLI 模型'), modelSelect); modelRow.hidden = true;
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
    mount.replaceChildren(header, modelRow, modelCustom, target, log, progress, createSave, pending, input, sendButton);
    // 会话记录：历史会话下拉与删除。「新会话」按钮在页签头部，与历史会话共用同一个入口（见 newSession）。
    var sessionList = el('select'); sessionList.id = 'ai-session-list'; sessionList.setAttribute('aria-label', '历史会话');
    var sessionDelete = button('ai-session-delete', '删除');
    sessionDelete.setAttribute('aria-label', '删除当前会话');
    if (sessionsAvailable) {
      var sessionRow = el('div', 'ai-header'); sessionRow.append(sessionList, sessionDelete);
      mount.prepend(sessionRow);
    }

    var quickInput = null;
    if (options.quickMount) {
      quickInput = el('input', 'ai-quick-input'); quickInput.id = 'ai-quick-input'; quickInput.type = 'text';
      quickInput.placeholder = EDIT_QUICK_PLACEHOLDER;
      options.quickMount.replaceChildren(el('span', 'ai-quick-label', 'AI'), quickInput);
    }

    function currentItem() { return targets.flatten(state.groups).filter(function (i) { return i.key === agentSelect.value; })[0] || null; }
    function agentLabel(item) { return item ? item.name : ''; }
    function addLog(role, text) { var item = el('div', 'ai-msg ai-msg-' + role, text); log.appendChild(item); log.scrollTop = log.scrollHeight; }
    function render() {
      var sel = state.selection;
      target.textContent = sel && sel.selector ? '目标：' + (sel.hint || sel.selector) + (sel.selectors && sel.selectors.length > 1 ? '（共 ' + sel.selectors.length + ' 个）' : '') : '请先在画布中选择元件';
      progress.hidden = state.phase !== 'running';
      pending.hidden = state.phase !== 'pending' && state.phase !== 'stale';
      applyButton.hidden = state.phase !== 'pending';
      repreviewButton.hidden = state.phase !== 'stale';
      sendButton.disabled = state.phase === 'running' || sessionChanging || savingCreated || !agentSelect.value || !(sel && sel.selector);
      newSessionButton.disabled = state.phase === 'running' || sessionChanging || savingCreated;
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
        var nodes = result.sessions.map(function (session) {
          var date = new Date(session.updatedAt);
          var title = session.title || '未命名会话';
          var option = el('option', '', isNaN(date.getTime()) ? title : title + ' · ' + dateFormat.format(date));
          option.value = session.id;
          return option;
        });
        sessionList.replaceChildren.apply(sessionList, [placeholder].concat(nodes));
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
    // 新建、载入、删除会话；返回是否已切换到结果会话。
    async function changeSession(method, id) {
      selectActiveSession();
      if (state.phase === 'running' || state.sending) { host.status('AI 正在生成，请先取消或等待完成'); return false; }
      if (savingCreated) return false;
      if (hasPending() || state.busy) { host.status('请先应用或放弃当前 AI 修改'); return false; }
      var current = ++sessionSeq, activated = false;
      sessionChanging = true; render();
      try {
        var result = await api[method](id);
        if (current !== sessionSeq) return false;
        if (!result || !result.ok) { host.status((result && result.error) || 'AI 会话操作失败'); return false; }
        if (method !== 'deleteSession' || result.deleted) { activateSession(result.session); activated = true; }
        if (result.warning) host.status(result.warning);
        return activated;
      } catch (e) {
        if (current === sessionSeq) host.status('AI 会话操作失败');
        return false;
      } finally {
        if (current === sessionSeq) { sessionChanging = false; render(); }
        // 新建后选中历史占位项，删除后重新读取摘要。
        if (method !== 'loadSession') refreshSessions();
        else if (current === sessionSeq) selectActiveSession();
      }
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
      var prompt = protocol.buildPrompt({ mode: selection.mode, instruction: state.instruction, context: state.context, history: state.history, retryError: retryError });
      var previousId = state.requestId;
      state.lastProgress = '';
      // 回复处理前主进程可能已发出事件（此时 requestId 尚未记录）：先暂存，回复后只重放本次请求的事件。
      state.starting = true; state.early = [];
      var response, early;
      try { response = await api.run({ target: selection.target, mode: selection.mode, prompt: prompt }); }
      catch (e) { response = { ok: false, error: e && e.message }; }
      finally { early = state.early; state.early = []; state.starting = false; }
      if (!response || !response.ok) {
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
        var ctx = await host.requestContext(sel);
        if (!ctx || !ctx.ok) { host.status((ctx && ctx.error) || '无法读取所选元件，请重新选择'); clearItems(); setPhase('idle'); return false; }
        state.context = ctx.context; state.refs = ctx.refs; state.docKey = host.getDocumentKey();
      }
      clearItems();
      state.instruction = instruction; state.retried = false;
      // 格式重试沿用同一个会话轮次及发送时选中的目标；本机 agent 选了具体模型时随目标一起发送。
      var crypto = (doc.defaultView || globalThis).crypto;
      var turnId = crypto && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Date.now() + '-' + Math.random();
      var runTarget = item.kind === 'cli' && model ? Object.assign({}, item.target, { model: model }) : item.target;
      requestSelection = { target: runTarget, item: item, turnId: turnId, mode: mode, sourcePath: sourcePath };
      state.runItem = item;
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
        log.replaceChildren();
      }
      host.status('已开始新会话');
      return true;
    }
    function handleEvent(event) {
      // ai-run 回复尚未处理时先暂存；回复后由 run() 重放，只有 requestId 与本次运行一致的事件才生效。
      if (state.starting) { if (event) state.early.push(event); return; }
      if (!event || event.requestId !== state.requestId || state.phase !== 'running') return;
      if (event.type === 'progress') { state.lastProgress = event.text; renderProgress(); return; }
      if (event.type === 'result') { onResult(event.data); return; }
      var item = state.runItem;
      var message = event.code === 'auth' && item && item.kind === 'cli' ? item.name + ' 未登录：' + (LOGIN_HINT[item.agentId] || '请先登录') : event.message;
      addLog(event.code === 'cancelled' ? 'system' : 'error', message);
      setPhase('idle');
    }

    cancelButton.addEventListener('click', function () { if (state.requestId && state.phase === 'running') api.cancel(state.requestId); });
    createButton.addEventListener('click', openCreate);
    createSave.addEventListener('click', saveCreated);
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
      options.quickMount.hidden = false; quickInput.focus();
    }
    function closeQuick() { if (options.quickMount) options.quickMount.hidden = true; if (quickInput) setQuickMode('edit'); }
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
        if (!state.selection) { host.status('请先在画布中选择元件'); return; }
        if (!options.quickMount || !quickInput) return;
        setQuickMode('edit');
        options.quickMount.hidden = false; quickInput.focus();
      },
      openSettings: function () { host.openSettings(); },
      newSession: newSession,
      refresh: refreshTargets
    };
  }
  return { create: create };
});
