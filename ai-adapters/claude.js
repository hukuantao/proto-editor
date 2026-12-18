'use strict';
/* Claude Code 无头调用：禁用内置工具和 MCP，按 stream-json 事件解析结果。
 * 设置来源必须包含 user：用户在 ~/.claude/settings.json 的 env 里配置的凭据（第三方网关的 token / base url）
 * 只有加载用户级设置才能生效，否则会报「Not logged in」。加载用户设置的同时用 disableAllHooks 关闭
 * 用户和插件的 hooks，避免它们在无头调用里执行；也不能用 --bare，它不读取 OAuth 登录。 */
exports.id = 'claude';
exports.label = 'Claude Code';
exports.command = 'claude';
exports.needsSchemaFile = false;
exports.imageInput = 'inline';
exports.models = [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }, { id: 'haiku', label: 'Haiku' }];
exports.buildArgs = function (options) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '',
    '--strict-mcp-config', '--setting-sources', 'user,project', '--settings', '{"disableAllHooks":true}',
    '--disable-slash-commands', '--no-session-persistence',
    '--include-partial-messages'];
  // 带图片时改用流式 JSON 输入，把文字与图片块一起从 stdin 传给 CLI。
  if (Array.isArray(options.images) && options.images.length) args.push('--input-format', 'stream-json');
  args.push('--json-schema', JSON.stringify(options.schema));
  if (typeof options.model === 'string' && options.model) args.push('--model', options.model);
  return args;
};
exports.buildInput = function (options) {
  const images = Array.isArray(options.images) ? options.images : [];
  if (!images.length) return options.prompt;
  const content = [{ type: 'text', text: options.prompt }];
  images.forEach(function (image) {
    content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } });
  });
  return JSON.stringify({ type: 'user', message: { role: 'user', content: content } }) + '\n';
};
function authLike(text) { return /not logged in|\/login|authentication[ _](failed|required|error)|unauthori[sz]ed|invalid api key/i.test(String(text || '')); }
exports.createParser = function () {
  var done = false, authFailed = false, streamed = false;
  function finish(event) { if (done) return []; done = true; return [event]; }
  // 只把文字和思考过程交给界面实时展示；工具入参是结构化结果，不展示。
  function delta(channel, text) { if (typeof text !== 'string' || !text) return []; streamed = true; return [{ type: 'delta', channel: channel, text: text }]; }
  return {
    line: function (text) {
      var event;
      try { event = JSON.parse(text); } catch (e) { return []; }
      if (!event || typeof event !== 'object' || done) return [];
      if (event.type === 'system' && event.subtype === 'init') return [{ type: 'progress', text: 'Claude Code 已启动' }];
      if (event.type === 'stream_event' && event.event) {
        var deltaEvent = event.event.delta;
        if (event.event.type === 'content_block_delta' && deltaEvent) {
          if (deltaEvent.type === 'text_delta') return delta('text', deltaEvent.text);
          if (deltaEvent.type === 'thinking_delta') return delta('thinking', deltaEvent.thinking);
        }
        return [];
      }
      if (event.type === 'assistant') {
        if (event.error === 'authentication_failed') authFailed = true;
        var events = [{ type: 'progress', text: 'Claude Code 生成中' }];
        // 旧版 CLI 或未开启部分消息时不发 stream_event，退回到 assistant 事件里的完整内容。
        var blocks = !streamed && event.message && Array.isArray(event.message.content) ? event.message.content : [];
        blocks.forEach(function (block) {
          if (block && block.type === 'thinking') events.push.apply(events, delta('thinking', block.thinking));
          else if (block && block.type === 'text') events.push.apply(events, delta('text', block.text));
        });
        return events;
      }
      if (event.type !== 'result') return [];
      // 未登录时 subtype 仍为 success，必须以 is_error 判断。
      if (event.is_error) {
        var message = typeof event.result === 'string' && event.result ? event.result : 'Claude Code 返回错误';
        return finish({ type: 'error', code: authFailed || authLike(message) ? 'auth' : 'agent', message: message });
      }
      if (event.structured_output && typeof event.structured_output === 'object') return finish({ type: 'result', data: event.structured_output });
      return finish({ type: 'result', data: typeof event.result === 'string' ? event.result : '' });
    },
    end: function (code, stderrTail) {
      var tail = String(stderrTail || '').trim();
      return finish({ type: 'error', code: authLike(tail) ? 'auth' : 'exit',
        message: 'Claude Code 意外退出（退出码 ' + code + '）' + (tail ? '：' + tail.slice(-200) : '') });
    }
  };
};
