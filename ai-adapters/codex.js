'use strict';
/* Codex 无头调用：只读沙箱、不保存会话，从 --json 事件流中取最后一条 agent_message 作为结果。 */
exports.id = 'codex';
exports.label = 'Codex';
exports.command = 'codex';
exports.needsSchemaFile = true;
exports.imageInput = 'file';
exports.models = [{ id: 'gpt-5-codex', label: 'GPT-5 Codex' }, { id: 'gpt-5', label: 'GPT-5' }, { id: 'gpt-5-mini', label: 'GPT-5 Mini' }];
// 解析 `codex debug models` 的模型目录 JSON：只保留可在下拉中展示（visibility=list）且可通过 API 调用的模型。
// 解析失败或目录为空时回退到静态预设。
exports.parseModels = function (text) {
  try {
    const json = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
    const raw = json && Array.isArray(json.models) ? json.models : [];
    const seen = {}, out = [];
    raw.slice().sort(function (a, b) {
      const pa = a && typeof a.priority === 'number' ? a.priority : 0;
      const pb = b && typeof b.priority === 'number' ? b.priority : 0;
      return pa - pb;
    }).forEach(function (model) {
      if (!model || typeof model.slug !== 'string' || !model.slug || seen[model.slug]) return;
      if (model.visibility && model.visibility !== 'list') return;
      if (model.supported_in_api === false) return;
      seen[model.slug] = true;
      out.push({ id: model.slug, label: typeof model.display_name === 'string' && model.display_name ? model.display_name : model.slug });
    });
    return out.length ? out.slice(0, 60) : exports.models.slice();
  } catch (e) { return exports.models.slice(); }
};
// 运行 `codex debug models` 取当前 CLI（含用户配置的模型目录）实际可用的模型列表。
exports.listModels = function (options) {
  options = options || {};
  if (typeof options.execFile !== 'function') return Promise.resolve(exports.models.slice());
  return new Promise(function (resolve) {
    try {
      const command = options.command || exports.command;
      const args = (Array.isArray(options.commandArgs) ? options.commandArgs : []).concat(['debug', 'models']);
      options.execFile(command, args, { timeout: options.timeout || 8000, windowsHide: true, env: options.env || process.env, maxBuffer: 16 * 1024 * 1024 }, function (error, stdout) {
        resolve(error ? exports.models.slice() : exports.parseModels(stdout));
      });
    } catch (e) { resolve(exports.models.slice()); }
  });
};
exports.buildArgs = function (options) {
  const args = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
    '--output-schema', options.schemaFile, '-C', options.workDir];
  if (typeof options.model === 'string' && options.model) args.push('-m', options.model);
  // Codex 通过 --image 读取本地图片文件，由主进程写入本次调用的临时工作目录。
  (Array.isArray(options.imageFiles) ? options.imageFiles : []).forEach(function (file) { args.push('-i', file); });
  return args.concat('-');
};
function authLike(text) { return /\b401\b|unauthori[sz]ed|not logged in|codex login|please (log ?in|run .*login)/i.test(String(text || '')); }
exports.createParser = function () {
  var done = false, last = '', lastError = '';
  function finish(event) { if (done) return []; done = true; return [event]; }
  return {
    line: function (text) {
      var event;
      try { event = JSON.parse(text); } catch (e) { return []; }
      if (!event || typeof event !== 'object' || done) return [];
      if (event.type === 'turn.started') return [{ type: 'progress', text: 'Codex 生成中' }];
      if (event.type === 'item.completed' && event.item) {
        // 配置警告也以 type=error 的 item 出现，不代表请求失败。
        if (event.item.type === 'agent_message' && typeof event.item.text === 'string') last = event.item.text;
        if (event.item.type === 'reasoning') {
          var events = [{ type: 'progress', text: 'Codex 思考中' }];
          if (typeof event.item.text === 'string' && event.item.text) events.push({ type: 'delta', channel: 'thinking', text: event.item.text });
          return events;
        }
        return [];
      }
      // 顶层 error 可能是可重试的连接提示，只记下来，等 turn.failed 或进程退出再判定。
      if (event.type === 'error') { lastError = String(event.message || ''); return []; }
      if (event.type === 'turn.failed') {
        var message = String((event.error && event.error.message) || lastError || 'Codex 请求失败');
        return finish({ type: 'error', code: authLike(message) ? 'auth' : 'agent', message: message });
      }
      if (event.type === 'turn.completed') {
        return last ? finish({ type: 'result', data: last }) : finish({ type: 'error', code: 'parse', message: 'Codex 没有返回结果' });
      }
      return [];
    },
    end: function (code, stderrTail) {
      var detail = lastError || String(stderrTail || '').trim().slice(-200);
      return finish({ type: 'error', code: authLike(detail) ? 'auth' : 'exit',
        message: 'Codex 意外退出（退出码 ' + code + '）' + (detail ? '：' + detail : '') });
    }
  };
};
