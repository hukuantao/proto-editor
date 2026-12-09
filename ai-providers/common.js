'use strict';
/* 服务商协议的公共部分：SSE 分帧、请求头合并、Schema 提示词。都是纯函数，不发请求。 */
const TRUNCATED = { code: 'truncated', message: '输出被截断，请在服务商高级设置中调大最大输出 token' };

// SSE 分帧：容忍任意位置切块与 \r\n，按空行切分事件，返回每个事件 data 行拼接后的文本。
function createSseParser() {
  let buffer = '';
  function take(final) {
    let hold = '';
    // 块末尾单独的 \r 可能与下一块开头的 \n 组成一个换行，留到下一块再处理。
    if (!final && buffer.endsWith('\r')) { hold = '\r'; buffer = buffer.slice(0, -1); }
    const parts = buffer.replace(/\r\n?/g, '\n').split('\n\n');
    buffer = (final ? '' : parts.pop()) + hold;
    const events = [];
    parts.forEach(function (block) {
      const lines = block.split('\n').filter(function (line) { return line.startsWith('data:'); });
      if (lines.length) events.push(lines.map(function (line) { return line.slice(5).replace(/^ /, ''); }).join('\n'));
    });
    return events;
  }
  return {
    push: function (chunk) { buffer += chunk; return take(false); },
    end: function () { return take(true); }
  };
}
// 先放用户的额外请求头，再放协议必需的头，避免被覆盖。HTTP 头名不区分大小写，
// 用户头与协议头同名（忽略大小写）时直接丢弃用户的那一项，避免同一头出现两次导致鉴权失败。
function mergeHeaders(extra, own) {
  const reserved = new Set(Object.keys(own).map(function (name) { return name.toLowerCase(); }));
  const result = {};
  (extra || []).forEach(function (h) {
    if (!reserved.has(String(h.name).toLowerCase())) result[h.name] = h.value;
  });
  return Object.assign(result, own);
}
function schemaHint(schema) {
  return '\n\n## 输出格式\n只输出一个 JSON 对象，不要输出任何其他文字，并符合以下 JSON Schema：\n' + JSON.stringify(schema);
}
function formatCount(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
module.exports = { TRUNCATED, createSseParser, mergeHeaders, schemaHint, formatCount };
