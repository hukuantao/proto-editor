'use strict';
/* Claude Code 无头调用：禁用内置工具和 MCP、不加载用户 hooks/插件，按 stream-json 事件解析结果。 */
exports.id = 'claude';
exports.label = 'Claude Code';
exports.command = 'claude';
exports.needsSchemaFile = false;
exports.buildArgs = function (options) {
  return ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '',
    '--strict-mcp-config', '--setting-sources', 'project', '--disable-slash-commands', '--no-session-persistence',
    '--json-schema', JSON.stringify(options.schema)];
};
function authLike(text) { return /not logged in|\/login|authentication[ _](failed|required|error)|unauthori[sz]ed|invalid api key/i.test(String(text || '')); }
exports.createParser = function () {
  var done = false, authFailed = false;
  function finish(event) { if (done) return []; done = true; return [event]; }
  return {
    line: function (text) {
      var event;
      try { event = JSON.parse(text); } catch (e) { return []; }
      if (!event || typeof event !== 'object' || done) return [];
      if (event.type === 'system' && event.subtype === 'init') return [{ type: 'progress', text: 'Claude Code 已启动' }];
      if (event.type === 'assistant') {
        if (event.error === 'authentication_failed') authFailed = true;
        return [{ type: 'progress', text: 'Claude Code 生成中' }];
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
