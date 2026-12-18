'use strict';
/* Anthropic 原生协议：地址规范化、请求构造、模型列表分页与响应解析。结构化输出用强制工具调用。纯函数，不发请求。 */
const { TRUNCATED, mergeHeaders, schemaHint } = require('./common');
const LEVELS = ['tool', 'off'];
const VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 8192;
const TOOL = 'submit_result';

function baseOf(url) { return String(url || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, ''); }
function headersFor(key, extra, stream) {
  const own = { 'Content-Type': 'application/json', 'anthropic-version': VERSION };
  if (stream) own.Accept = 'text/event-stream';
  if (key) own['x-api-key'] = key;
  return mergeHeaders(extra, own);
}
function buildChat(input) {
  const params = input.params || {};
  const useTool = !!input.schema && input.level === 'tool';
  const text = input.schema && !useTool ? input.prompt + schemaHint(input.schema) : input.prompt;
  const images = Array.isArray(input.images) ? input.images : [];
  // 图片块放在文字前，符合 Anthropic 多模态消息惯例；无图片时保持纯字符串 content。
  const content = images.length ? images.map(function (image) {
    return { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } };
  }).concat([{ type: 'text', text: text }]) : text;
  const body = { model: input.model, max_tokens: params.maxTokens != null ? params.maxTokens : DEFAULT_MAX_TOKENS,
    messages: [{ role: 'user', content: content }], stream: !!input.stream };
  if (useTool) {
    body.tools = [{ name: TOOL, description: '提交对原型元件的修改结果', input_schema: input.schema }];
    body.tool_choice = { type: 'tool', name: TOOL };
  }
  if (params.temperature != null) body.temperature = params.temperature;
  return { method: 'POST', url: baseOf(input.baseUrl) + '/v1/messages', headers: headersFor(input.key, params.headers, input.stream), body: body };
}
function buildModels(input) {
  const query = '?limit=1000' + (input.after ? '&after_id=' + encodeURIComponent(input.after) : '');
  return { method: 'GET', url: baseOf(input.baseUrl) + '/v1/models' + query, headers: headersFor(input.key, input.headers, false) };
}
function parseModels(json) {
  if (!json || !Array.isArray(json.data)) throw new Error('模型列表格式无法识别');
  const ids = json.data.map(function (m) { return m && m.id; }).filter(function (id) { return typeof id === 'string' && id; });
  return { ids: ids, nextAfter: json.has_more && typeof json.last_id === 'string' ? json.last_id : null };
}
function errorMessage(json) { return json && json.error ? String(json.error.message || json.error.type || '') : ''; }
// 工具调用时结果由 input_json_delta 拼成 JSON；关闭结构化时结果是文本。思考内容只计入已接收字数。
// text_delta / thinking_delta 同时进入增量队列，供界面实时展示；input_json_delta 是结构化结果，不展示。
function createStream() {
  let text = '', json = '', received = 0, thinking = false, truncated = false, failure = null, deltas = [];
  function pushDelta(channel, value) { if (value) deltas.push({ channel: channel, text: value }); }
  return {
    feed: function (raw) {
      let event;
      try { event = JSON.parse(raw); } catch (e) { return {}; }
      if (!event || typeof event !== 'object') return {};
      if (event.type === 'error') {
        // 只记录第一个错误；feed() 与 end() 都返回它，避免失败的流被当作空的成功结果。
        if (!failure) failure = { code: 'agent', message: errorMessage(event).slice(0, 300) || '服务商返回错误' };
        return { error: failure };
      }
      if (event.type === 'content_block_delta' && event.delta) {
        const d = event.delta;
        if (d.type === 'text_delta' && typeof d.text === 'string') { text += d.text; received += d.text.length; thinking = false; pushDelta('text', d.text); }
        else if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') { json += d.partial_json; received += d.partial_json.length; thinking = false; }
        else if (d.type === 'thinking_delta' && typeof d.thinking === 'string') { received += d.thinking.length; thinking = true; pushDelta('thinking', d.thinking); }
      }
      if (event.type === 'message_delta' && event.delta && event.delta.stop_reason === 'max_tokens') truncated = true;
      return {};
    },
    received: function () { return received; },
    thinking: function () { return thinking; },
    takeDeltas: function () { const out = deltas; deltas = []; return out; },
    end: function () {
      if (failure) return { error: failure };
      if (truncated) return { error: TRUNCATED };
      if (json) { try { return { data: JSON.parse(json) }; } catch (e) { return { data: json }; } }
      return { data: text };
    }
  };
}
function parseResponse(json) {
  if (json && json.type === 'error') return { error: { code: 'agent', message: errorMessage(json).slice(0, 300) } };
  if (!json || !Array.isArray(json.content)) return { error: { code: 'agent', message: '服务商响应缺少 content' } };
  if (json.stop_reason === 'max_tokens') return { error: TRUNCATED };
  const tool = json.content.filter(function (c) { return c && c.type === 'tool_use'; })[0];
  if (tool) return { data: tool.input };
  return { data: json.content.filter(function (c) { return c && c.type === 'text'; }).map(function (c) { return c.text; }).join('') };
}
module.exports = { LEVELS, baseOf, buildChat, buildModels, parseModels, createStream, parseResponse };
