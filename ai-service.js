'use strict';
/* AI 助手主进程服务：探测本机 agent、无头启动、超时与取消、设置持久化。agent 只在这里启动。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const protocol = require('./src/ai-protocol');
const { resolveCommand } = require('./ai-adapters/resolve');
const DEFAULT_ADAPTERS = { claude: require('./ai-adapters/claude'), codex: require('./ai-adapters/codex') };
const DEFAULT_SETTINGS = { defaultAgent: 'claude', timeoutMs: 240000, wholePageTimeoutMs: 600000, privacyAcknowledged: false, models: {} };

module.exports = function (ipcMain, options) {
  const adapters = options.adapters || DEFAULT_ADAPTERS;
  const spawn = options.spawn || childProcess.spawn;
  const spawnSync = options.spawnSync || childProcess.spawnSync;
  const execFile = options.execFile || childProcess.execFile;
  const baseEnv = options.env || process.env;
  const log = options.log || function () {};
  let active = null;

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

  // ---------- 设置：与自定义组件相同的目录兜底顺序 ----------
  function settingPaths() {
    const result = [];
    ['userData', 'documents', 'temp'].forEach(function (name) {
      try { result.push(path.join(options.app.getPath(name), name === 'userData' ? 'ai-settings.json' : 'proto-editor-ai-settings.json')); } catch (e) { /* 该目录不可用时跳过。 */ }
    });
    result.push(path.join(__dirname, 'ai-settings.json'));
    return result;
  }
  function validSettings(value) {
    const models = value && value.models;
    const modelPrototype = models && Object.getPrototypeOf(models);
    return value && Object.prototype.hasOwnProperty.call(adapters, value.defaultAgent) &&
      Number.isInteger(value.timeoutMs) && value.timeoutMs >= 1000 && value.timeoutMs <= 3600000 &&
      Number.isInteger(value.wholePageTimeoutMs) && value.wholePageTimeoutMs >= 1000 && value.wholePageTimeoutMs <= 3600000 &&
      typeof value.privacyAcknowledged === 'boolean' &&
      models && (modelPrototype === Object.prototype || modelPrototype === null) &&
      Object.entries(models).every(function ([id, model]) {
        return Object.prototype.hasOwnProperty.call(adapters, id) && protocol.isValidModel(model);
      });
  }
  let memorySettings = null;
  function loadSettings() {
    if (memorySettings) return Object.assign({}, memorySettings);
    const paths = settingPaths();
    for (let i = 0; i < paths.length; i++) {
      try {
        const value = Object.assign({}, DEFAULT_SETTINGS, JSON.parse(fs.readFileSync(paths[i], 'utf8')));
        if (validSettings(value)) { memorySettings = value; return Object.assign({}, value); }
      } catch (e) { /* 文件不存在或无效时检查下一个位置。 */ }
    }
    return Object.assign({}, DEFAULT_SETTINGS);
  }
  function saveSettings(partial) {
    const next = Object.assign(loadSettings(), partial || {});
    if (!validSettings(next)) return { ok: false, error: 'AI 设置无效：请检查超时（1–3600 秒）、agent 和模型名称' };
    const paths = settingPaths(); let error = '';
    for (let i = 0; i < paths.length; i++) {
      const temp = paths[i] + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
      try {
        fs.mkdirSync(path.dirname(paths[i]), { recursive: true });
        // 设置写完后再替换旧文件，避免留下半份模型偏好。
        fs.writeFileSync(temp, JSON.stringify(next, null, 2), 'utf8');
        fs.renameSync(temp, paths[i]);
        memorySettings = next;
        return { ok: true, settings: Object.assign({}, next) };
      } catch (e) {
        error = String(e.message || e);
        removeQuietly(temp);
      }
    }
    memorySettings = next;
    return { ok: true, settings: Object.assign({}, next), warning: 'AI 设置无法写入磁盘，仅本次运行有效：' + error };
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

  ipcMain.handle('ai-detect', async function (event) {
    if (!trusted(event)) return { agents: [] };
    const ids = Object.keys(adapters);
    const agents = await Promise.all(ids.map(function (id) {
      const target = resolveAgent(id);
      if (!target) return { id: id, label: adapters[id].label, available: false, version: '', reason: '未安装或不在 PATH 中' };
      return new Promise(function (resolve) {
        try {
          execFile(target.command, target.args.concat(['--version']), { timeout: 5000, windowsHide: true, env: childEnv() }, function (error, stdout) {
            const version = String(stdout || '').trim().split(/\r?\n/)[0];
            resolve(error ? { id: id, label: adapters[id].label, available: false, version: '', reason: '无法运行：' + (error.message || error) }
              : { id: id, label: adapters[id].label, available: true, version: version, reason: '' });
          });
        } catch (e) { resolve({ id: id, label: adapters[id].label, available: false, version: '', reason: '无法运行：' + e.message }); }
      });
    }));
    return {
      agents: agents.map(function (agent) { return { ...agent, models: adapters[agent.id].models }; }),
      settings: loadSettings()
    };
  });

  ipcMain.handle('ai-run', async function (event, payload) {
    if (!trusted(event)) return { ok: false, code: 'denied', error: '拒绝访问' };
    if (active) return { ok: false, code: 'busy', error: '已有 AI 请求正在运行' };
    const adapter = payload && Object.prototype.hasOwnProperty.call(adapters, payload.agent) ? adapters[payload.agent] : null;
    if (!adapter) return { ok: false, code: 'agent', error: '未知的 agent' };
    let schema;
    try { schema = protocol.schemaFor(payload.mode); } catch (e) { return { ok: false, code: 'mode', error: e.message }; }
    if (typeof payload.prompt !== 'string' || !payload.prompt || payload.prompt.length > 400000) return { ok: false, code: 'prompt', error: '提示词为空或过长' };
    const model = payload.model;
    if (model !== undefined && !protocol.isValidModel(model)) return { ok: false, code: 'model', error: '模型名称无效' };
    const target = resolveAgent(payload.agent);
    if (!target) return { ok: false, code: 'missing', error: adapter.label + ' 未安装或不在 PATH 中' };
    const id = crypto.randomBytes(8).toString('hex');
    const root = path.join(options.app.getPath('userData'), 'ai-work');
    const workDir = path.join(root, id), schemaFile = path.join(root, id + '.schema.json');
    try {
      fs.mkdirSync(workDir, { recursive: true });
      if (adapter.needsSchemaFile) fs.writeFileSync(schemaFile, JSON.stringify(schema), 'utf8');
    } catch (e) { return { ok: false, code: 'spawn', error: '无法创建 AI 工作目录：' + e.message }; }
    const settings = loadSettings();
    const timeoutMs = payload.mode === 'create' ? settings.wholePageTimeoutMs : settings.timeoutMs;
    let child;
    try {
      child = spawn(target.command, target.args.concat(adapter.buildArgs({ schema: schema, schemaFile: schemaFile, workDir: workDir, model: model })), {
        cwd: workDir, env: childEnv(), windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      removeQuietly(workDir); removeQuietly(schemaFile);
      return { ok: false, code: 'spawn', error: '无法启动 ' + adapter.label + '：' + e.message };
    }
    const parser = adapter.createParser();
    let buffer = '', stderr = '';
    active = { id: id, child: child, finished: false, timer: null };
    function finish(result) {
      if (!active || active.id !== id || active.finished) return;
      active.finished = true; clearTimeout(active.timer);
      if (result.type === 'error') {
        log('AI 请求失败（' + adapter.id + '）：' + result.message + (stderr ? ' | stderr: ' + stderr : ''));
        killTree(child);
      } else {
        // 已得到结果但进程迟迟不退出时，给 3 秒收尾后结束。
        setTimeout(function () { killTree(child); }, 3000).unref();
      }
      active = null;
      emit(Object.assign({ requestId: id }, result));
    }
    // Windows 不能删除仍被进程用作工作目录的文件夹，清理放到进程关闭之后。
    function cleanup() { removeQuietly(workDir); removeQuietly(schemaFile); }
    function deliver(result) {
      if (result.type === 'progress') emit({ requestId: id, type: 'progress', text: result.text });
      else finish(result);
    }
    active.timer = setTimeout(function () {
      finish({ type: 'error', code: 'timeout', message: adapter.label + ' 超时（' + Math.round(timeoutMs / 1000) + ' 秒）' });
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', function (chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim(); buffer = buffer.slice(index + 1);
        if (line) parser.line(line).forEach(deliver);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', function (chunk) { stderr = (stderr + chunk).slice(-2048); });
    child.on('error', function (e) { finish({ type: 'error', code: 'spawn', message: '无法启动 ' + adapter.label + '：' + e.message }); cleanup(); });
    child.on('close', function (code) {
      if (buffer.trim()) parser.line(buffer.trim()).forEach(deliver);
      buffer = '';
      parser.end(code, stderr).forEach(deliver);
      cleanup();
    });
    child.stdin.on('error', function () { /* 进程提前退出时写入 stdin 会报错，由 close 事件统一处理。 */ });
    child.stdin.end(payload.prompt, 'utf8');
    return { ok: true, requestId: id };
  });

  ipcMain.handle('ai-cancel', async function (event, payload) {
    if (!trusted(event) || !active || !payload || payload.requestId !== active.id) return { ok: false };
    const current = active;
    killTree(current.child);
    if (active === current && !current.finished) {
      current.finished = true; clearTimeout(current.timer); active = null;
      emit({ requestId: current.id, type: 'error', code: 'cancelled', message: '已取消' });
    }
    return { ok: true };
  });

  ipcMain.handle('ai-get-settings', async function (event) { return trusted(event) ? loadSettings() : null; });
  ipcMain.handle('ai-save-settings', async function (event, partial) {
    if (!trusted(event)) return { ok: false, error: '拒绝访问' };
    const allowed = {};
    // 隐私同意只能经 ai-confirm-privacy 的确认对话框写入，渲染层不能直接设置。
    ['defaultAgent', 'timeoutMs', 'wholePageTimeoutMs', 'models'].forEach(function (key) {
      if (partial && Object.prototype.hasOwnProperty.call(partial, key)) allowed[key] = partial[key];
    });
    return saveSettings(allowed);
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
      message: 'AI 助手会把所选元件的 HTML 和页面概要发送给所选 agent 的服务商处理',
      detail: 'Claude Code：内置工具和 MCP 全部禁用。\nCodex：只启用只读沙箱，限制写入，但仍可能读取本机文件，并可能加载你的全局配置。\nagent 使用你在本机已登录的账号。会话记录会保存在本机。确认后不再提示。' });
    if (result.response !== 0) return false;
    saveSettings({ privacyAcknowledged: true });
    return true;
  });

  return {
    isPrivacyAcknowledged: function () { return loadSettings().privacyAcknowledged; },
    cancelAll: function () { if (active) { killTree(active.child); clearTimeout(active.timer); active = null; } },
    activePid: function () { return active && active.child ? active.child.pid : 0; }
  };
};
