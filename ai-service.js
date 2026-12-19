'use strict';
/* AI 助手主进程服务：探测本机 agent、无头启动 CLI 或直连模型服务商、超时与取消、设置与服务商管理。
 * agent 进程与服务商请求只在这里发起；API Key 只在主进程解密，不回传渲染层。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const childProcess = require('child_process');
const protocol = require('./src/ai-protocol');
const { resolveCommand } = require('./ai-adapters/resolve');
const createSettingsStore = require('./ai-settings');
const createRunner = require('./ai-providers/http-runner');
const DEFAULT_ADAPTERS = { claude: require('./ai-adapters/claude'), codex: require('./ai-adapters/codex') };
const UNSUPPORTED = '当前环境不支持直连模型服务商';

module.exports = function (ipcMain, options) {
  const adapters = options.adapters || DEFAULT_ADAPTERS;
  const spawn = options.spawn || childProcess.spawn;
  const spawnSync = options.spawnSync || childProcess.spawnSync;
  const execFile = options.execFile || childProcess.execFile;
  const baseEnv = options.env || process.env;
  const homeDir = options.homeDir || os.homedir();
  const readText = options.readFile || function (file) { return fs.readFileSync(file, 'utf8'); };
  const log = options.log || function () {};
  const store = createSettingsStore({ app: options.app, dir: __dirname, cliIds: Object.keys(adapters), safeStorage: options.safeStorage, log: log });
  const runner = options.fetch ? createRunner({ fetch: options.fetch }) : null;
  let active = null;

  function has(obj, key) { return !!obj && Object.prototype.hasOwnProperty.call(obj, key); }
  function trusted(event) { return !options.isTrustedSender || options.isTrustedSender(event); }
  function childEnv() {
    const env = {};
    Object.keys(baseEnv).forEach(function (key) { if (key.toUpperCase() !== 'ELECTRON_RUN_AS_NODE') env[key] = baseEnv[key]; });
    return env;
  }
  function isFile(file) { try { return fs.statSync(file).isFile(); } catch (e) { return false; } }
  function resolveAgent(id) {
    // 测试覆盖只在显式开启（未打包的开发环境）时读取；生产包忽略，避免环境变量替换 agent 可执行文件。
    if (options.allowAgentOverride && baseEnv.PE_AI_AGENT_OVERRIDE) {
      try {
        const value = JSON.parse(baseEnv.PE_AI_AGENT_OVERRIDE);
        if (value && typeof value.command === 'string') return { command: value.command, args: Array.isArray(value.args) ? value.args.map(String) : [] };
      } catch (e) { log('PE_AI_AGENT_OVERRIDE 无效: ' + e.message); }
      return null;
    }
    return (options.resolve || resolveCommand)(adapters[id].command, { platform: process.platform, env: baseEnv, exists: isFile, readFile: function (f) { return fs.readFileSync(f, 'utf8'); } });
  }
  function emit(event) {
    const win = options.getWindow && options.getWindow();
    if (win && !(win.isDestroyed && win.isDestroyed()) && win.webContents) win.webContents.send('ai-event', event);
  }

  // ---------- 进程生命周期 ----------
  function killTree(child) {
    if (!child || child.exitCode !== null) return;
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      else {
        process.kill(-child.pid, 'SIGTERM');
        setTimeout(function () { try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { /* 已退出。 */ } }, 2000).unref();
      }
    } catch (e) { try { child.kill('SIGKILL'); } catch (ignored) { /* 已退出。 */ } }
  }
  function removeQuietly(target) { try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) { log('清理 AI 工作目录失败: ' + e.message); } }

  // ---------- 请求生命周期：同一时间一个请求；结果、错误、超时、取消都只发一次事件 ----------
  function track(id, label, timeoutMs) {
    const entry = { id: id, finished: false, timer: null, cancel: function () {}, onFinish: function () {}, pid: function () { return 0; } };
    entry.finish = function (result) {
      if (active !== entry || entry.finished) return;
      entry.finished = true; clearTimeout(entry.timer); active = null;
      entry.onFinish(result);
      emit(Object.assign({ requestId: id }, result));
    };
    entry.deliver = function (result) {
      // 流式增量只用于界面实时展示，不结束请求；请求结束后到达的增量一律丢弃。
      if (result.type === 'delta') {
        if (active === entry && !entry.finished) emit({ requestId: id, type: 'delta', channel: result.channel, text: result.text });
        return;
      }
      if (result.type !== 'progress') { entry.finish(result); return; }
      if (active === entry && !entry.finished) emit({ requestId: id, type: 'progress', text: result.text });
    };
    active = entry;
    entry.timer = setTimeout(function () {
      entry.finish({ type: 'error', code: 'timeout', message: label + ' 超时（' + Math.round(timeoutMs / 1000) + ' 秒）' });
    }, timeoutMs);
    return entry;
  }

  // model 为本机 agent 的模型名，缺省或空串表示使用 CLI 默认模型；timeoutMs 按模式取常规或整页超时。
  function startCli(id, agentId, model, schema, prompt, timeoutMs, images) {
    const adapter = adapters[agentId];
    const target = resolveAgent(agentId);
    if (!target) return { ok: false, code: 'missing', error: adapter.label + ' 未安装或不在 PATH 中' };
    const imageList = Array.isArray(images) ? images : [];
    if (imageList.length && !adapter.imageInput) return { ok: false, code: 'image', error: adapter.label + ' 不支持图片输入' };
    const root = path.join(options.app.getPath('userData'), 'ai-work');
    const workDir = path.join(root, id), schemaFile = path.join(root, id + '.schema.json');
    let imageFiles = [];
    try {
      fs.mkdirSync(workDir, { recursive: true });
      if (adapter.needsSchemaFile) fs.writeFileSync(schemaFile, JSON.stringify(schema), 'utf8');
      // Codex 只接受本地图片文件：按顺序写入本次调用的临时工作目录，随工作目录一起清理。
      if (imageList.length && adapter.imageInput === 'file') {
        imageFiles = imageList.map(function (image, index) {
          const file = path.join(workDir, 'image-' + (index + 1) + '.' + protocol.imageExt(image.mediaType));
          fs.writeFileSync(file, Buffer.from(image.data, 'base64'));
          return file;
        });
      }
    } catch (e) { return { ok: false, code: 'spawn', error: '无法创建 AI 工作目录：' + e.message }; }
    let child;
    try {
      child = spawn(target.command, target.args.concat(adapter.buildArgs({ schema: schema, schemaFile: schemaFile, workDir: workDir, model: model, images: imageList, imageFiles: imageFiles })), {
        cwd: workDir, env: childEnv(), windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      removeQuietly(workDir); removeQuietly(schemaFile);
      return { ok: false, code: 'spawn', error: '无法启动 ' + adapter.label + '：' + e.message };
    }
    const parser = adapter.createParser();
    let buffer = '', stderr = '';
    const entry = track(id, adapter.label, timeoutMs);
    entry.pid = function () { return child.pid; };
    entry.cancel = function () { killTree(child); };
    entry.onFinish = function (result) {
      if (result.type === 'error') {
        if (result.code !== 'cancelled') log('AI 请求失败（' + adapter.id + '）：' + result.message + (stderr ? ' | stderr: ' + stderr : ''));
        killTree(child);
      } else {
        // 已得到结果但进程迟迟不退出时，给 3 秒收尾后结束。
        setTimeout(function () { killTree(child); }, 3000).unref();
      }
    };
    // Windows 不能删除仍被进程用作工作目录的文件夹，清理放到进程关闭之后。
    function cleanup() { removeQuietly(workDir); removeQuietly(schemaFile); }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function (chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
        if (line) parser.line(line).forEach(entry.deliver);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', function (chunk) { stderr = (stderr + chunk).slice(-2048); });
    child.on('error', function (e) { entry.finish({ type: 'error', code: 'spawn', message: '无法启动 ' + adapter.label + '：' + e.message }); cleanup(); });
    child.on('close', function (code) {
      if (buffer.trim()) parser.line(buffer.trim()).forEach(entry.deliver);
      buffer = '';
      parser.end(code, stderr).forEach(entry.deliver);
      cleanup();
    });
    child.stdin.on('error', function () { /* 进程提前退出时写入 stdin 会报错，由 close 事件统一处理。 */ });
    const input = typeof adapter.buildInput === 'function' ? adapter.buildInput({ prompt: prompt, images: imageList }) : prompt;
    child.stdin.end(input, 'utf8');
    return { ok: true, requestId: id };
  }

  function startProvider(id, provider, model, schema, prompt, timeoutMs, images) {
    if (!runner) return { ok: false, code: 'spawn', error: UNSUPPORTED };
    const entry = track(id, provider.name + ' · ' + model, timeoutMs);
    let handle = null, cancelRequested = false;
    entry.cancel = function () { cancelRequested = true; if (handle) handle.cancel(); };
    entry.onFinish = function (result) {
      if (result.type !== 'error') return;
      if (handle) handle.cancel();
      if (result.code !== 'cancelled') log('AI 请求失败（' + provider.name + ' / ' + model + '）：' + result.code + ' ' + result.message);
    };
    // 延后到 ai-run 返回 requestId 之后再发起：同步产生的进度或错误不会先于回复到达渲染层。
    setImmediate(function () {
      if (cancelRequested || entry.finished) { entry.finish({ type: 'error', code: 'cancelled', message: '已取消' }); return; }
      try {
        handle = runner.chat({ provider: provider, key: store.getKey(provider.id), model: model, prompt: prompt, schema: schema, images: images,
          onEvent: function (event) { entry.deliver(event); } });
      } catch (e) {
        // 同步异常不带原始信息，避免错误文本中夹带 Key；详细分类由 onFinish 写入日志。
        entry.finish({ type: 'error', code: 'agent', message: '无法发起服务商请求' });
        return;
      }
      if (entry.finished || cancelRequested) handle.cancel();
    });
    return { ok: true, requestId: id };
  }

  ipcMain.handle('ai-detect', async function (event) {
    if (!trusted(event)) return { agents: [] };
    const ids = Object.keys(adapters);
    const agents = await Promise.all(ids.map(function (id) {
      const adapter = adapters[id];
      const target = resolveAgent(id);
      const fallback = Array.isArray(adapter.models) ? adapter.models : [];
      if (!target) return { id: id, label: adapter.label, available: false, version: '', reason: '未安装或不在 PATH 中', models: fallback };
      return new Promise(function (resolve) {
        // 探测到可用后向适配器要该 CLI 实际可用的模型列表（Codex 读模型目录、Claude 读用户设置）；失败时回退静态预设。
        function detected(available, version, reason) {
          if (!available || typeof adapter.listModels !== 'function') {
            resolve({ id: id, label: adapter.label, available: available, version: version, reason: reason, models: fallback });
            return;
          }
          let pending;
          try {
            pending = adapter.listModels({ homeDir: homeDir, readFile: readText, command: target.command, commandArgs: target.args, execFile: execFile, env: childEnv(), timeout: 8000 });
          } catch (e) { pending = null; }
          Promise.resolve(pending).then(function (models) {
            resolve({ id: id, label: adapter.label, available: true, version: version, reason: '', models: Array.isArray(models) && models.length ? models : fallback });
          }, function () {
            resolve({ id: id, label: adapter.label, available: true, version: version, reason: '', models: fallback });
          });
        }
        try {
          execFile(target.command, target.args.concat(['--version']), { timeout: 5000, windowsHide: true, env: childEnv() }, function (error, stdout) {
            const version = String(stdout || '').trim().split(/\r?\n/)[0];
            if (error) detected(false, '', '无法运行：' + (error.message || error));
            else detected(true, version, '');
          });
        } catch (e) { detected(false, '', '无法运行：' + e.message); }
      });
    }));
    // 附上各 agent 的模型列表，供 AI 页签的「CLI 模型」下拉使用；设置仍只经 ai-get-settings 读取。
    return { agents: agents };
  });

  ipcMain.handle('ai-run', async function (event, payload) {
    if (!trusted(event)) return { ok: false, code: 'denied', error: '拒绝访问' };
    if (active) return { ok: false, code: 'busy', error: '已有 AI 请求正在运行' };
    const target = payload && payload.target;
    let provider = null;
    if (target && target.type === 'provider' && typeof target.providerId === 'string' && typeof target.model === 'string') {
      provider = store.getProvider(target.providerId);
      if (!provider || !provider.models.some(function (m) { return m.id === target.model; })) {
        return { ok: false, code: 'agent', error: '模型不存在，请在 AI 设置中检查服务商' + (provider ? '「' + provider.name + '」' : '') };
      }
    } else if (!(target && target.type === 'cli' && has(adapters, target.id))) {
      return { ok: false, code: 'agent', error: '未知的 agent 或模型' };
    }
    // 本机 agent 的目标可附带 model（缺省或空串＝CLI 默认模型）；服务商的模型已按设置中的模型列表校验。
    if (!provider && target.model !== undefined && !protocol.isValidModel(target.model)) return { ok: false, code: 'model', error: '模型名称无效' };
    let schema;
    try { schema = protocol.schemaFor(payload.mode); } catch (e) { return { ok: false, code: 'mode', error: e.message }; }
    if (typeof payload.prompt !== 'string' || !payload.prompt || payload.prompt.length > 400000) return { ok: false, code: 'prompt', error: '提示词为空或过长' };
    const normalizedImages = protocol.normalizeImages(payload.images);
    if (!normalizedImages.ok) return { ok: false, code: 'image', error: normalizedImages.error };
    const images = normalizedImages.images;
    // 新建原型生成整页 HTML，用整页超时；改元件用常规超时。两类目标一致。
    const settings = store.load();
    const timeoutMs = payload.mode === 'create' ? settings.wholePageTimeoutMs : settings.timeoutMs;
    const id = crypto.randomBytes(8).toString('hex');
    return provider ? startProvider(id, provider, target.model, schema, payload.prompt, timeoutMs, images)
      : startCli(id, target.id, target.model, schema, payload.prompt, timeoutMs, images);
  });

  ipcMain.handle('ai-cancel', async function (event, payload) {
    if (!trusted(event) || !active || !payload || payload.requestId !== active.id) return { ok: false };
    const current = active;
    current.cancel();
    current.finish({ type: 'error', code: 'cancelled', message: '已取消' });
    return { ok: true };
  });

  ipcMain.handle('ai-get-settings', async function (event) { return trusted(event) ? store.view() : null; });
  ipcMain.handle('ai-save-settings', async function (event, partial) {
    if (!trusted(event)) return { ok: false, error: '拒绝访问' };
    const allowed = {};
    // 隐私同意只能经 ai-confirm-privacy 的确认对话框写入，渲染层不能直接设置。
    // models 为本机 CLI agent 的模型偏好，由设置存储统一校验。
    ['defaultTarget', 'timeoutMs', 'wholePageTimeoutMs', 'models'].forEach(function (key) { if (has(partial, key)) allowed[key] = partial[key]; });
    return store.saveGeneral(allowed);
  });
  ipcMain.handle('ai-save-provider', async function (event, payload) {
    if (!trusted(event)) return { ok: false, error: '拒绝访问' };
    return store.saveProvider(payload && payload.provider, has(payload, 'apiKey') ? payload.apiKey : undefined);
  });
  ipcMain.handle('ai-delete-provider', async function (event, payload) {
    if (!trusted(event)) return { ok: false, error: '拒绝访问' };
    return store.deleteProvider(payload && payload.id);
  });
  // 对话框里尚未保存的草稿也能拉取模型和测试；Key 取参数里的新值，否则取已保存的值。
  // 已保存的 Key 只发往同一来源：草稿的 Base URL 换了来源又没填新 Key 时直接报错，不发请求。
  function draftOf(payload) {
    const draft = payload && payload.draft;
    if (!draft || (draft.protocol !== 'openai' && draft.protocol !== 'anthropic')) return { error: '协议无效' };
    const urlError = createSettingsStore.validBaseUrl(draft.baseUrl);
    if (urlError) return { error: urlError };
    const params = createSettingsStore.normalizeParams({ headers: draft.headers });
    if (params.error) return { error: params.error };
    let key = typeof payload.apiKey === 'string' ? payload.apiKey.trim() : '';
    if (!key && typeof payload.providerId === 'string') {
      const saved = store.getKey(payload.providerId);
      if (saved) {
        const stored = store.getProvider(payload.providerId);
        if (!stored || !createSettingsStore.sameOrigin(stored.baseUrl, draft.baseUrl)) return { error: 'Base URL 已更改，请重新填写 API Key' };
        key = saved;
      }
    }
    const name = typeof draft.name === 'string' && draft.name.trim() ? draft.name.trim().slice(0, 40) : '服务商';
    return { input: { name: name, protocol: draft.protocol, baseUrl: draft.baseUrl.trim(), headers: params.params.headers, key: key } };
  }
  ipcMain.handle('ai-fetch-models', async function (event, payload) {
    if (!trusted(event)) return { ok: false, code: 'denied', error: '拒绝访问' };
    if (!runner) return { ok: false, code: 'spawn', error: UNSUPPORTED };
    const draft = draftOf(payload);
    if (draft.error) return { ok: false, code: 'invalid', error: draft.error };
    return runner.listModels(draft.input);
  });
  ipcMain.handle('ai-test-provider', async function (event, payload) {
    if (!trusted(event)) return { ok: false, code: 'denied', error: '拒绝访问' };
    if (!runner) return { ok: false, code: 'spawn', error: UNSUPPORTED };
    const draft = draftOf(payload);
    if (draft.error) return { ok: false, code: 'invalid', error: draft.error };
    const model = typeof payload.model === 'string' ? payload.model.trim() : '';
    if (!model) return { ok: false, code: 'invalid', error: '请先拉取或手动添加一个模型' };
    return runner.testProvider(Object.assign({ model: model }, draft.input));
  });
  ipcMain.handle('ai-confirm-pending', async function (event, label) {
    if (!trusted(event) || !options.dialog) return 'cancel';
    const result = await options.dialog.showMessageBox(options.getWindow && options.getWindow(), {
      type: 'question', buttons: ['应用', '放弃', '取消'], defaultId: 0, cancelId: 2, noLink: true,
      message: '有待确认的 AI 修改', detail: '继续「' + String(label || '当前操作').slice(0, 20) + '」前，请选择如何处理画布上的 AI 预览。' });
    return ['apply', 'discard', 'cancel'][result.response] || 'cancel';
  });
  ipcMain.handle('ai-confirm-privacy', async function (event) {
    if (!trusted(event) || !options.dialog) return false;
    const result = await options.dialog.showMessageBox(options.getWindow && options.getWindow(), {
      type: 'info', buttons: ['继续', '取消'], defaultId: 0, cancelId: 1, noLink: true,
      message: 'AI 助手会把所选元件的 HTML 和页面概要发送给所选 agent 或模型服务商处理',
      detail: 'Claude Code：内置工具和 MCP 全部禁用。\nCodex：只启用只读沙箱，限制写入，但仍可能读取本机文件，并可能加载你的全局配置。\n' +
        '本机 agent 使用你在本机已登录的账号；直连模型服务商时，内容会发送到你填写的 Base URL，并使用你提供的 API Key。' +
        'AI 会话记录会保存在本机。确认后不再提示。' });
    if (result.response !== 0) return false;
    store.saveGeneral({ privacyAcknowledged: true });
    return true;
  });

  return {
    // 会话记录服务据此拒绝在隐私确认之前写盘。
    isPrivacyAcknowledged: function () { return store.load().privacyAcknowledged; },
    cancelAll: function () { if (active) { const current = active; active = null; clearTimeout(current.timer); current.cancel(); } },
    activePid: function () { return active ? active.pid() : 0; }
  };
};
