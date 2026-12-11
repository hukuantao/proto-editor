/* AI 设置对话框：常规设置与模型服务商管理。只通过注入的 api / host 与外界交互，便于 jsdom 测试。
 * API Key 输入框只在用户填写时把新值交给主进程；已保存的 Key 从不回到渲染层。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PEAiSettingsDialog = factory();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  var LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
  var STRUCTURED = [['auto', '自动'], ['json_schema', 'JSON Schema'], ['json_object', 'JSON 模式'], ['off', '关闭']];
  var DEFAULT_PARAMS = { temperature: null, maxTokens: null, structured: 'auto', stream: true, headers: [] };

  function byId(a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }
  // 重新拉取后：保留已勾选的和手动添加的；新出现的默认不勾选；未勾选且已不在列表中的移除。
  function mergeModels(existing, fetched) {
    var fresh = {};
    fetched.forEach(function (id) { fresh[id] = true; });
    var kept = existing.filter(function (m) { return m.enabled || m.manual || fresh[m.id]; });
    var have = {};
    kept.forEach(function (m) { have[m.id] = true; });
    fetched.forEach(function (id) { if (!have[id]) kept.push({ id: id, enabled: false, manual: false }); });
    return kept.sort(byId);
  }
  // 每行「名称: 值」，空行忽略。
  function parseHeaders(text) {
    var headers = [], lines = String(text || '').split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var at = line.indexOf(':');
      if (at <= 0) return { error: '第 ' + (i + 1) + ' 行请求头应写成「名称: 值」' };
      headers.push({ name: line.slice(0, at).trim(), value: line.slice(at + 1).trim() });
    }
    return { headers: headers };
  }
  function formatHeaders(headers) { return (headers || []).map(function (h) { return h.name + ': ' + h.value; }).join('\n'); }
  function plainRemote(url) {
    try { var u = new URL(url); return u.protocol === 'http:' && LOCAL_HOSTS.indexOf(u.hostname) < 0; } catch (e) { return false; }
  }

  function create(options) {
    var doc = options.document, mask = options.mask, api = options.api, host = options.host, presets = options.presets, targets = options.targets;
    var state = { settings: null, agents: [], current: 'general', draft: null, snapshot: '', keyCleared: false, busy: false };
    function el(tag, cls, text) { var node = doc.createElement(tag); if (cls) node.className = cls; if (text != null) node.textContent = text; return node; }
    function button(id, text, cls) { var node = el('button', cls || '', text); node.type = 'button'; if (id) node.id = id; return node; }
    function input(id, type) { var node = el('input'); node.id = id; node.type = type || 'text'; return node; }
    function field(text, control, extra) { var node = el('label', 'ai-form-field'); node.append(el('span', 'ai-form-label', text), control); if (extra) node.append(extra); return node; }
    function group(text, control, extra) { var node = el('div', 'ai-form-field'); node.append(el('span', 'ai-form-label', text), control); if (extra) node.append(extra); return node; }
    function option(value, text) { var node = el('option', '', text); node.value = value; return node; }

    // ---------- 结构 ----------
    var dialog = el('section', 'modal ai-settings-dialog');
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-labelledby', 'ai-settings-title');
    var title = el('h2', '', 'AI 助手设置'); title.id = 'ai-settings-title';
    var closeButton = button('ai-settings-close', '', 'icon-btn'); closeButton.setAttribute('aria-label', '关闭');
    // 关闭按钮优先用 icons.js 的 SVG，图标脚本缺失时退回文字 ×。
    if (doc.defaultView && doc.defaultView.PEIcons) closeButton.appendChild(doc.defaultView.PEIcons.create('close', { size: 15 }));
    else closeButton.textContent = '\u00d7';
    var head = el('header', 'modal-head'); head.append(title, closeButton);
    var message = el('p', 'modal-msg'); message.id = 'ai-settings-msg'; message.hidden = true;

    var nav = el('ul', 'ai-settings-nav'); nav.id = 'ai-settings-list';
    var presetSelect = el('select'); presetSelect.id = 'ai-preset'; presetSelect.setAttribute('aria-label', '服务商预设');
    presets.PRESETS.forEach(function (p) { presetSelect.appendChild(option(p.id, p.name)); });
    var addButton = button('ai-provider-add', '添加服务商');
    var addRow = el('div', 'ai-settings-add'); addRow.append(presetSelect, addButton);
    var side = el('nav', 'ai-settings-side'); side.append(nav, addRow);

    var defaultSelect = el('select'); defaultSelect.id = 'ai-default-target';
    var timeoutInput = input('ai-general-timeout', 'number'); timeoutInput.min = '1'; timeoutInput.max = '3600';
    var cliStatus = el('ul', 'ai-cli-status'); cliStatus.id = 'ai-cli-status';
    var keyStorageNote = el('p', 'ai-note'); keyStorageNote.id = 'ai-key-storage-note';
    var generalSave = button('ai-general-save', '保存', 'primary');
    var generalActions = el('div', 'ai-settings-actions'); generalActions.append(generalSave);
    var general = el('div', 'ai-settings-page'); general.id = 'ai-general';
    general.append(field('默认模型', defaultSelect), field('超时（秒）', timeoutInput), group('本机 Agent', cliStatus), keyStorageNote, generalActions);

    var nameInput = input('ai-provider-name');
    var protocolSelect = el('select'); protocolSelect.id = 'ai-provider-protocol';
    protocolSelect.append(option('openai', 'OpenAI 兼容'), option('anthropic', 'Anthropic'));
    var urlInput = input('ai-provider-url', 'url'); urlInput.placeholder = 'https://api.example.com/v1';
    var urlWarning = el('span', 'ai-warn', 'API Key 将以明文传输'); urlWarning.id = 'ai-provider-url-warning'; urlWarning.hidden = true;
    var keyInput = input('ai-provider-key', 'password'); keyInput.autocomplete = 'off';
    var keyShow = button('ai-provider-key-show', '显示', 'ai-link');
    var keyClear = button('ai-provider-key-clear', '清除', 'ai-link');
    var keyNote = el('span', 'ai-note'); keyNote.id = 'ai-provider-key-note';
    var keyRow = el('div', 'ai-key-row'); keyRow.append(keyInput, keyShow, keyClear);
    var fetchButton = button('ai-models-fetch', '拉取模型列表');
    var manualInput = input('ai-model-manual'); manualInput.placeholder = '手动输入模型名';
    var manualButton = button('ai-models-add', '手动添加');
    var testButton = button('ai-provider-test', '测试连接');
    var modelTools = el('div', 'ai-model-tools'); modelTools.append(fetchButton, manualInput, manualButton, testButton);
    var filterInput = input('ai-models-filter', 'search'); filterInput.placeholder = '筛选模型';
    var modelList = el('ul', 'ai-model-list'); modelList.id = 'ai-models-list';
    var temperatureInput = input('ai-param-temperature', 'number'); temperatureInput.min = '0'; temperatureInput.max = '2'; temperatureInput.step = '0.1'; temperatureInput.placeholder = '服务商默认';
    var maxTokensInput = input('ai-param-max-tokens', 'number'); maxTokensInput.min = '1'; maxTokensInput.step = '1'; maxTokensInput.placeholder = '服务商默认';
    var structuredSelect = el('select'); structuredSelect.id = 'ai-param-structured';
    STRUCTURED.forEach(function (s) { structuredSelect.appendChild(option(s[0], s[1])); });
    var streamInput = input('ai-param-stream', 'checkbox');
    var headersInput = el('textarea'); headersInput.id = 'ai-param-headers'; headersInput.rows = 3;
    headersInput.placeholder = '每行一个，如 HTTP-Referer: https://example.com（不要在此填写密钥）';
    var advanced = el('details', 'ai-advanced'); advanced.id = 'ai-provider-advanced';
    advanced.append(el('summary', '', '高级'), field('temperature', temperatureInput), field('最大输出 token', maxTokensInput),
      field('结构化输出', structuredSelect), field('流式输出', streamInput), field('额外请求头', headersInput));
    var deleteButton = button('ai-provider-delete', '删除服务商');
    var saveButton = button('ai-provider-save', '保存', 'primary');
    var providerActions = el('div', 'ai-settings-actions'); providerActions.append(deleteButton, saveButton);
    var providerPage = el('div', 'ai-settings-page'); providerPage.id = 'ai-provider-form';
    providerPage.append(field('名称', nameInput), field('协议', protocolSelect), field('Base URL', urlInput, urlWarning), group('API Key', keyRow, keyNote),
      group('模型', modelTools), filterInput, modelList, advanced, providerActions);

    var main = el('div', 'ai-settings-main'); main.append(general, providerPage);
    var body = el('div', 'ai-settings-body'); body.append(side, main);
    dialog.append(head, message, body);
    mask.replaceChildren(dialog);

    // ---------- 状态与渲染 ----------
    function say(text, isError) { message.textContent = text || ''; message.hidden = !text; message.classList.toggle('error', !!isError); }
    function providerById(id) { return (state.settings.providers || []).filter(function (p) { return p.id === id; })[0] || null; }
    function formValue() {
      return JSON.stringify([nameInput.value, protocolSelect.value, urlInput.value, keyInput.value, state.keyCleared, state.draft && state.draft.models,
        temperatureInput.value, maxTokensInput.value, structuredSelect.value, streamInput.checked, headersInput.value]);
    }
    function dirty() { return state.current !== 'general' && !!state.draft && formValue() !== state.snapshot; }
    function confirmLeave() { return !dirty() || host.confirm('当前服务商有未保存的修改，确定放弃吗？'); }
    function renderNav() {
      var items = [{ id: 'general', label: '常规' }].concat(state.settings.providers.map(function (p) { return { id: p.id, label: p.name }; }));
      if (state.current === 'new') items.push({ id: 'new', label: state.draft.name || '新服务商' });
      nav.replaceChildren.apply(nav, items.map(function (item) {
        var li = el('li'), b = button('', item.label, item.id === state.current ? 'is-active' : '');
        b.dataset.id = item.id;
        b.addEventListener('click', function () { select(item.id); });
        li.appendChild(b);
        return li;
      }));
    }
    function renderGeneral() {
      var groups = targets.list(state.agents, state.settings.providers);
      targets.fill(doc, defaultSelect, groups, '没有可用的模型');
      var pick = targets.preferred(groups, state.settings.defaultTarget);
      defaultSelect.value = pick ? pick.key : '';
      timeoutInput.value = String(Math.round(state.settings.timeoutMs / 1000));
      cliStatus.replaceChildren.apply(cliStatus, state.agents.map(function (a) {
        return el('li', a.available ? '' : 'is-missing', a.label + '：' + (a.available ? '可用' + (a.version ? '（' + a.version + '）' : '') : (a.reason || '不可用')));
      }));
      var session = state.settings.keyStorage === 'session';
      keyStorageNote.textContent = session ? '系统不支持加密存储，API Key 只在本次运行有效' : '';
      keyStorageNote.hidden = !session;
    }
    function renderModels() {
      var filter = filterInput.value.trim().toLowerCase();
      var rows = state.draft.models.filter(function (m) { return !filter || m.id.toLowerCase().indexOf(filter) >= 0; }).map(function (m) {
        var li = el('li'), label = el('label'), box = el('input');
        box.type = 'checkbox'; box.checked = !!m.enabled; box.dataset.model = m.id;
        box.addEventListener('change', function () { m.enabled = box.checked; });
        label.append(box, el('span', '', m.id + (m.manual ? '（手动）' : '')));
        li.appendChild(label);
        if (m.manual) {
          var remove = button('', '删除', 'ai-link');
          remove.dataset.remove = m.id;
          remove.addEventListener('click', function () { state.draft.models = state.draft.models.filter(function (x) { return x !== m; }); renderModels(); });
          li.appendChild(remove);
        }
        return li;
      });
      if (!state.draft.models.length) rows = [el('li', 'ai-empty', '还没有模型，请拉取模型列表或手动添加')];
      modelList.replaceChildren.apply(modelList, rows);
    }
    function renderKey() {
      var d = state.draft;
      keyInput.placeholder = state.keyCleared ? '保存后清除已保存的 Key' : d.hasKey ? '已保存（' + d.keyHint + '），留空保持不变' : '在此填写 API Key';
      keyClear.hidden = !d.hasKey || state.keyCleared;
      var note = d.keyError || (d.keyRequired && !d.hasKey && !keyInput.value.trim() ? '此服务商需要 API Key' : '');
      keyNote.textContent = note; keyNote.hidden = !note;
    }
    function renderUrlWarning() { urlWarning.hidden = !plainRemote(urlInput.value.trim()); }
    function fillProvider() {
      var d = state.draft;
      nameInput.value = d.name; protocolSelect.value = d.protocol; urlInput.value = d.baseUrl;
      keyInput.value = ''; keyInput.type = 'password'; keyShow.textContent = '显示';
      temperatureInput.value = d.params.temperature == null ? '' : String(d.params.temperature);
      maxTokensInput.value = d.params.maxTokens == null ? '' : String(d.params.maxTokens);
      structuredSelect.value = d.params.structured; streamInput.checked = !!d.params.stream; headersInput.value = formatHeaders(d.params.headers);
      filterInput.value = ''; manualInput.value = '';
      deleteButton.hidden = !d.id;
      renderKey(); renderUrlWarning(); renderModels();
      state.snapshot = formValue();
    }
    function render() {
      renderNav();
      general.hidden = state.current !== 'general';
      providerPage.hidden = state.current === 'general';
      if (state.current === 'general') renderGeneral(); else fillProvider();
    }
    function draftFrom(p) {
      return { id: p.id, name: p.name, protocol: p.protocol, baseUrl: p.baseUrl, models: JSON.parse(JSON.stringify(p.models || [])),
        params: Object.assign({}, DEFAULT_PARAMS, p.params), hasKey: !!p.hasKey, keyHint: p.keyHint || '', keyError: p.keyError || '', keyRequired: false };
    }

    // ---------- 操作 ----------
    function select(id) {
      if (id === state.current || !confirmLeave()) return;
      state.keyCleared = false; say('');
      if (id === 'general') { state.current = 'general'; state.draft = null; }
      else { var p = providerById(id); if (!p) return; state.current = id; state.draft = draftFrom(p); }
      render();
    }
    function addFromPreset() {
      if (!confirmLeave()) return;
      var preset = presets.find(presetSelect.value) || presets.PRESETS[0];
      state.keyCleared = false; say('');
      state.current = 'new';
      state.draft = { id: null, name: preset.name, protocol: preset.protocol, baseUrl: preset.baseUrl, models: [],
        params: Object.assign({}, DEFAULT_PARAMS, { headers: [] }), hasKey: false, keyHint: '', keyError: '', keyRequired: !!preset.keyRequired };
      render();
      nameInput.focus();
    }
    function readParams() {
      var parsed = parseHeaders(headersInput.value);
      if (parsed.error) return parsed;
      return { params: { temperature: temperatureInput.value === '' ? null : Number(temperatureInput.value),
        maxTokens: maxTokensInput.value === '' ? null : Number(maxTokensInput.value),
        structured: structuredSelect.value, stream: streamInput.checked, headers: parsed.headers } };
    }
    // 拉取模型与测试连接用的请求：未保存的草稿 + 输入框里的新 Key（没填则由主进程取已保存的 Key）。
    function requestBase() {
      var parsed = parseHeaders(headersInput.value);
      if (parsed.error) return parsed;
      var request = { draft: { name: nameInput.value.trim(), protocol: protocolSelect.value, baseUrl: urlInput.value.trim(), headers: parsed.headers } };
      if (state.draft.id) request.providerId = state.draft.id;
      var key = keyInput.value.trim();
      if (key) request.apiKey = key;
      return { request: request };
    }
    async function withBusy(node, task) {
      if (state.busy) return;
      state.busy = true; node.disabled = true;
      try { await task(); } finally { state.busy = false; node.disabled = false; }
    }
    function fetchModels() {
      return withBusy(fetchButton, async function () {
        var base = requestBase();
        if (base.error) { say(base.error, true); return; }
        say('正在拉取模型列表…');
        // 返回后若草稿已切换或对话框已关闭，结果不属于当前草稿，直接丢弃。
        var draft = state.draft;
        var result = await api.fetchModels(base.request);
        if (state.draft !== draft) return;
        if (!result || !result.ok) { say((result && result.error) || '拉取模型列表失败', true); return; }
        state.draft.models = mergeModels(state.draft.models, result.models);
        renderModels();
        say('已拉取 ' + result.models.length + ' 个模型，请勾选要在 AI 页签中使用的模型');
      });
    }
    function addManual() {
      var id = manualInput.value.trim();
      if (!id) return;
      if (state.draft.models.some(function (m) { return m.id === id; })) { say('模型已在列表中', true); return; }
      state.draft.models.push({ id: id, enabled: true, manual: true });
      state.draft.models.sort(byId);
      manualInput.value = '';
      renderModels(); say('');
    }
    function testConnection() {
      return withBusy(testButton, async function () {
        var first = state.draft.models.filter(function (m) { return m.enabled; })[0] || state.draft.models[0];
        if (!first) { say('请先拉取或手动添加一个模型', true); return; }
        var base = requestBase();
        if (base.error) { say(base.error, true); return; }
        say('正在测试 ' + first.id + '…');
        // 返回后若草稿已切换或对话框已关闭，结果不属于当前草稿，不提示。
        var draft = state.draft;
        var result = await api.testProvider(Object.assign({ model: first.id }, base.request));
        if (state.draft !== draft) return;
        if (result && result.ok) say('连接成功（' + first.id + '，' + result.latencyMs + ' ms）：' + result.reply);
        else say((result && result.error) || '测试连接失败', true);
      });
    }
    function save() {
      return withBusy(saveButton, async function () {
        var params = readParams();
        if (params.error) { say(params.error, true); return; }
        var payload = { name: nameInput.value.trim(), protocol: protocolSelect.value, baseUrl: urlInput.value.trim(), models: state.draft.models, params: params.params };
        if (state.draft.id) payload.id = state.draft.id;
        var key = keyInput.value.trim();
        var draft = state.draft;
        var result = await api.saveProvider(payload, key ? key : state.keyCleared ? null : undefined);
        if (!result || !result.ok) { if (state.draft === draft) say((result && result.error) || '保存失败', true); return; }
        // 先把返回的服务商 id 记到草稿上（仅当草稿未切换时）：之后读取设置若失败，再次保存是更新而不是新建重复的服务商。
        if (state.draft === draft) draft.id = result.provider.id;
        // 保存已落盘：无论草稿是否已切换，都刷新设置、导航并通知面板；只有仍是原草稿时才把界面切到保存后的状态。
        state.settings = await api.getSettings();
        if (state.draft !== draft) { renderNav(); host.changed(); return; }
        state.current = result.provider.id; state.draft = draftFrom(result.provider); state.keyCleared = false;
        render();
        say(result.warning ? '已保存。' + result.warning : '已保存', !!result.warning);
        host.changed();
      });
    }
    function remove() {
      return withBusy(deleteButton, async function () {
        var draft = state.draft;
        if (!draft.id || !host.confirm('确定删除服务商「' + draft.name + '」吗？')) return;
        var result = await api.deleteProvider(draft.id);
        if (!result || !result.ok) { if (state.draft === draft) say((result && result.error) || '删除失败', true); return; }
        // 删除已落盘：无论草稿是否已切换，都刷新设置、导航并通知面板；只有仍是原草稿时才回到通用设置。
        state.settings = await api.getSettings();
        if (state.draft !== draft) { renderNav(); host.changed(); return; }
        state.current = 'general'; state.draft = null;
        render(); say('已删除'); host.changed();
      });
    }
    function saveGeneral() {
      return withBusy(generalSave, async function () {
        var seconds = Number(timeoutInput.value);
        if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) { say('超时需为 1–3600 之间的整数秒', true); return; }
        var partial = { timeoutMs: seconds * 1000 };
        if (defaultSelect.value) partial.defaultTarget = targets.parse(defaultSelect.value);
        var result = await api.saveSettings(partial);
        if (!result || !result.ok) { say((result && result.error) || '保存失败', true); return; }
        state.settings = await api.getSettings();
        renderGeneral(); say(result.warning || '已保存', !!result.warning); host.changed();
      });
    }

    closeButton.addEventListener('click', function () { close(); });
    addButton.addEventListener('click', addFromPreset);
    fetchButton.addEventListener('click', fetchModels);
    manualButton.addEventListener('click', addManual);
    manualInput.addEventListener('keydown', function (event) { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); addManual(); } });
    testButton.addEventListener('click', testConnection);
    saveButton.addEventListener('click', save);
    deleteButton.addEventListener('click', remove);
    generalSave.addEventListener('click', saveGeneral);
    filterInput.addEventListener('input', renderModels);
    urlInput.addEventListener('input', renderUrlWarning);
    keyInput.addEventListener('input', renderKey);
    keyShow.addEventListener('click', function () {
      var show = keyInput.type === 'password';
      keyInput.type = show ? 'text' : 'password'; keyShow.textContent = show ? '隐藏' : '显示';
    });
    keyClear.addEventListener('click', function () { state.keyCleared = true; keyInput.value = ''; renderKey(); });
    mask.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      close();
    });

    async function open(providerId) {
      say('');
      var detected = await api.detect(), settings = await api.getSettings();
      state.agents = (detected && detected.agents) || []; state.settings = settings;
      state.current = 'general'; state.draft = null; state.keyCleared = false;
      var p = providerId ? providerById(providerId) : null;
      if (p) { state.current = p.id; state.draft = draftFrom(p); }
      render();
      mask.hidden = false;
      (state.current === 'general' ? defaultSelect : nameInput).focus();
    }
    function close() {
      if (mask.hidden) return true;
      if (!confirmLeave()) return false;
      mask.hidden = true; state.current = 'general'; state.draft = null;
      return true;
    }
    return { open: open, close: close, isOpen: function () { return !mask.hidden; } };
  }
  return { create: create, mergeModels: mergeModels, parseHeaders: parseHeaders, plainRemote: plainRemote };
});
