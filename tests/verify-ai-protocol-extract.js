'use strict';
/* AI 协议：API 模型常见的代码块包裹、前后夹杂文字时也能取出 JSON。 */
const assert = require('assert');
const protocol = require('../src/ai-protocol');
const FENCE = '`'.repeat(3);
const text = JSON.stringify({ message: '已改为圆角', patches: [] });
const ok = { ok: true, message: '已改为圆角', patches: [] };
assert.deepStrictEqual(protocol.parseResult('edit', text), ok);
assert.deepStrictEqual(protocol.parseResult('edit', FENCE + 'json\n' + text + '\n' + FENCE), ok, 'json 代码块');
assert.deepStrictEqual(protocol.parseResult('edit', FENCE + '\n' + text + '\n' + FENCE), ok, '无语言标记的代码块');
assert.deepStrictEqual(protocol.parseResult('edit', '好的，结果如下：\n' + text + '\n以上。'), ok, '前后夹杂文字');
assert.deepStrictEqual(protocol.parseResult('edit', '完全不是 JSON'), { ok: false, error: '输出不是有效的 JSON' });
assert.deepStrictEqual(protocol.parseResult('edit', '{ 坏掉的 }'), { ok: false, error: '输出不是有效的 JSON' });
console.log('AI 协议 JSON 提取检查通过');
