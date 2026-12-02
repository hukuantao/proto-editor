'use strict';
/* AI 协议：Schema 兼容 Codex 严格模式，结果解析与补丁转换拒绝不安全内容。 */
const assert = require('assert');
const P = require('../src/ai-protocol');

// Schema：所有对象 additionalProperties=false，required 覆盖全部字段（Codex 严格模式要求）。
const schema = P.schemaFor('edit');
(function walk(node, at) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object'))) {
    assert.strictEqual(node.additionalProperties, false, at + ' 必须禁止额外字段');
    assert.deepStrictEqual([...node.required].sort(), Object.keys(node.properties).sort(), at + ' 必须全部必填');
  }
  Object.keys(node.properties || {}).forEach(k => walk(node.properties[k], at + '.' + k));
  if (node.items) walk(node.items, at + '[]');
})(schema, 'edit');
assert.deepStrictEqual(schema.properties.patches.items.properties.op.enum, ['text', 'style', 'attr', 'delete', 'interaction']);
assert.throws(() => P.schemaFor('nope'), /未知的 AI 模式/);
schema.properties.message.type = 'number';
assert.strictEqual(P.schemaFor('edit').properties.message.type, 'string', 'schemaFor 返回副本');

// 提示词包含规则、上下文、历史、重试原因和用户要求。
const prompt = P.buildPrompt({ mode: 'edit', instruction: '改成圆角', context: { selected: [{ ref: 'r1' }] },
  history: [{ role: 'user', text: '上一轮' }, { role: 'assistant', text: '已处理' }], retryError: '缺少 patches 数组' });
assert.match(prompt, /只能用 data-ref 的编号/);
assert.match(prompt, /"ref": "r1"/);
assert.match(prompt, /用户：上一轮/);
assert.match(prompt, /助手：已处理/);
assert.match(prompt, /上一次输出无效[\s\S]*缺少 patches 数组/);
assert.match(prompt, /## 用户要求\n改成圆角$/);

// 结果解析：对象或 JSON 字符串。
assert.deepStrictEqual(P.parseResult('edit', '{"message":"好","patches":[]}'), { ok: true, message: '好', patches: [] });
assert.strictEqual(P.parseResult('edit', 'oops').ok, false);
assert.match(P.parseResult('edit', { message: 'x' }).error, /patches/);
assert.match(P.parseResult('edit', { patches: [] }).error, /message/);
assert.match(P.parseResult('edit', []).error, /JSON 对象/);

// 补丁转换。
const refs = { r1: '#btn', r2: '#tip' };
const base = { value: null, css: null, name: null, groups: null };
const items = P.toPatches([
  { ...base, op: 'style', ref: 'r1', css: [{ property: 'Border-Radius', value: ' 12px ' }, { property: '--brand', value: '#f00' }, { property: 'color', value: null }] },
  { ...base, op: 'text', ref: 'r2', value: '新提示' },
  { ...base, op: 'attr', ref: 'r1', name: 'title', value: '提交' },
  { ...base, op: 'attr', ref: 'r1', name: 'onclick', value: 'alert(1)' },
  { ...base, op: 'attr', ref: 'r1', name: 'href', value: 'javascript:alert(1)' },
  { ...base, op: 'style', ref: 'r1', css: [{ property: 'background', value: 'url(javascript:alert(1))' }] },
  { ...base, op: 'style', ref: 'r9', css: [{ property: 'color', value: 'red' }] },
  { ...base, op: 'insert', ref: 'r1' },
  { ...base, op: 'delete', ref: 'r2' },
  { ...base, op: 'interaction', ref: 'r1', groups: [{ trigger: 'click', actions: [
    { type: 'hide', target: 'r2', value: null, ms: null }, { type: 'delay', target: null, value: null, ms: 300 },
    { type: 'navigate', target: null, value: 'page2.html', ms: null }] }] },
  { ...base, op: 'interaction', ref: 'r1', groups: [{ trigger: 'click', actions: [{ type: 'navigate', target: null, value: 'javascript:x', ms: null }] }] },
  { ...base, op: 'attr', ref: 'r1', name: 'data-pe-interaction', value: '{}' }
], refs);
assert.deepStrictEqual(items[0].patch, { type: 'style', selector: '#btn', css: { 'border-radius': '12px', '--brand': '#f00', color: null }, important: true });
assert.deepStrictEqual(items[1].patch, { type: 'text', selector: '#tip', value: '新提示' });
assert.deepStrictEqual(items[2].patch, { type: 'attr', selector: '#btn', name: 'title', value: '提交' });
assert.strictEqual(items[3].ok, false, '拒绝 on* 属性');
assert.strictEqual(items[4].ok, false, '拒绝 javascript: 链接');
assert.strictEqual(items[5].ok, false, '拒绝 javascript: 样式值');
assert.match(items[6].reason, /找不到元件编号 r9/);
assert.match(items[7].reason, /不支持的修改类型/);
assert.deepStrictEqual(items[8].patch, { type: 'delete', selector: '#tip' });
assert.deepStrictEqual(items[9].patch, { type: 'interaction', selector: '#btn', action: { interactions: [{ trigger: 'click', actions: [
  { type: 'hide', target: '#tip' }, { type: 'delay', ms: 300 }, { type: 'navigate', value: 'page2.html' }] }] } });
assert.strictEqual(items[10].ok, false, '拒绝不安全的跳转');
assert.strictEqual(items[11].ok, false, '拒绝修改编辑器属性');
items.forEach((item, index) => { assert.strictEqual(item.index, index); assert.strictEqual(typeof item.summary, 'string'); });
assert.match(items[0].summary, /样式 r1/);

// 批量补丁与安全链接。
const batch = P.batchFrom([items[0].patch], 'ai-1', '已改为圆角并调整文字颜色以便阅读');
assert.deepStrictEqual(Object.keys(batch).sort(), ['hint', 'id', 'patches', 'type']);
assert.strictEqual(batch.type, 'batch'); assert.strictEqual(batch.id, 'ai-1');
assert.match(batch.hint, /^AI：/);
assert.notStrictEqual(batch.patches[0], items[0].patch, '批量补丁持有副本');
['page.html', '#top', './a/b.html', 'https://example.com'].forEach(v => assert.ok(P.safeLink(v), v));
['javascript:alert(1)', 'data:text/html,x', '', 'vbscript:x'].forEach(v => assert.ok(!P.safeLink(v), v));
console.log('AI 协议 Schema、提示词、解析与补丁转换检查通过');
