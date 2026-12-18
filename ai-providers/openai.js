'use strict';
/* OpenAI 兼容协议：地址规范化、请求构造、模型列表与响应解析。纯函数，不发请求。 */
const { TRUNCATED, mergeHeaders, schemaHint } = require('./common');
const LEVELS = ['json_schema', 'json_object', 'off'];

function baseOf(url) {
  return String(url || '').trim().replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/i, '');
}
function headersFor(key, extra, stream) {
  const own = { 'Content-Type': 'application/json' };
  if (stream) own.Accept = 'text/event-stream';
  if (key) own.Authorization = 'Bearer ' + key;
  return mergeHeaders(extra, own);
}
// schema 为 null 时（测试连接）不附加输出格式说明；json_schema 级别由 response_format 约束，也不附加。
function buildChat(input) {
  const params = input.params || {};
  const hinted = !!input.schema && input.level !== 'json_schema';
  const text = hinted ? input.prompt + schemaHint(input.schema) : input.prompt;
  const images = Array.isArray(input.images) ? input.images : [];
  // 无图片时保持纯字符串 content，兼容只接受文本的服务商；有图片时用 OpenAI 多模态内容数组。
  const content = images.length ? [{ type: 'text', text: text }].concat(images.map(function (image) {
    return { type: 'image_url', image_url: { url: 'data:' + image.mediaType + ';base64,' + image.data } };
  })) : text;
  const body = { model: input.model, messages: [{ role: 'user', content: content }], stream: !!input.stream };
  if (input.schema && input.level === 'json_schema') body.response_format = { type: 'json_schema', json_schema: { name: 'pe_edit', strict: true, schema: input.schema } };
  if (input.schema && input.level === 'json_object') body.response_format = { type: 'json_object' };
  if (params.temperature != null) body.temperature = params.temperature;
  if (params.maxTokens != null) body.max_tokens = params.maxTokens;
  return { method: 'POST', url: baseOf(input.baseUrl) + '/chat/completions', headers: headersFor(input.key, params.headers, input.stream), body: body };
}
function buildModels(input) {
  return { method: 'GET', url: baseOf(input.baseUrl) + '/models', headers: headersFor(input.key, input.headers, false) };
}
function parseModels(json) {
  const list = json && Array.isArray(json.data) ? json.data : json && Array.isArray(json.models) ? json.models : null;
  if (!list) throw new Error('模型列表格式无法识别');
  const ids = list.map(function (m) { return typeof m === 'string' ? m : m && (m.id || m.name); })
    .filter(function (id) { return typeof id === 'string' && id; });
  return { ids: ids, nextAfter: null };
}
function errorMessage(json) { return json && json.error ? String(json.error.message || json.error) : ''; }
// 正文计入结果；reasoning_content（DeepSeek、千问等的思考过程）只计入已接收字数。
// 流式增量单独排队，由 takeDeltas() 交给上层展示；不影响 end() 返回的完整结果。
function createStream() {
  let text = '', received = 0, thinking = false, truncated = false, failure = null, deltas = [];
  function pushDelta(channel, value) { if (value) deltas.push({ channel: channel, text: value }); }
  return {
    feed: function (raw) {
      if (raw === '[DONE]') return {};
      let event;
      try { event = JSON.parse(raw); } catch (e) { return {}; }
      if (event && event.error) {
        // 只记录第一个错误；feed() 与 end() 都返回它，避免失败的流被当作空的成功结果。
        if (!failure) failure = { code: 'agent', message: errorMessage(event).slice(0, 300) || '服务商返回错误' };
        return { error: failure };
      }
      const choice = event && Array.isArray(event.choices) ? event.choices[0] : null;
      if (!choice) return {};
      const delta = choice.delta || {};
      const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
      if (reasoning) { received += reasoning.length; thinking = true; pushDelta('thinking', reasoning); }
      if (typeof delta.content === 'string' && delta.content) { text += delta.content; received += delta.content.length; thinking = false; pushDelta('text', delta.content); }
      if (choice.finish_reason === 'length') truncated = true;
      return {};
    },
    received: function () { return received; },
    thinking: function () { return thinking; },
    takeDeltas: function () { const out = deltas; deltas = []; return out; },
    end: function () {
      if (failure) return { error: failure };
      return truncated ? { error: TRUNCATED } : { data: text };
    }
  };
}
function parseResponse(json) {
  if (json && json.error) return { error: { code: 'agent', message: errorMessage(json).slice(0, 300) } };
  const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
  if (!choice || !choice.message) return { error: { code: 'agent', message: '服务商响应缺少 choices' } };
  if (choice.finish_reason === 'length') return { error: TRUNCATED };
  return { data: typeof choice.message.content === 'string' ? choice.message.content : '' };
}
module.exports = { LEVELS, baseOf, buildChat, buildModels, parseModels, createStream, parseResponse };
