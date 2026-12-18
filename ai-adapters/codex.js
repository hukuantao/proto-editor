'use strict';
/* Codex 无头调用：只读沙箱、不保存会话，从 --json 事件流中取最后一条 agent_message 作为结果。 */
exports.id = 'codex';
exports.label = 'Codex';
exports.command = 'codex';
exports.needsSchemaFile = true;
exports.imageInput = 'file';
exports.models = [{ id: 'gpt-5-codex', label: 'GPT-5 Codex' }, { id: 'gpt-5', label: 'GPT-5' }, { id: 'gpt-5-mini', label: 'GPT-5 Mini' }];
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
