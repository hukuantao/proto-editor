/* 主色映射应仅修改内置蓝色及配套浅色。 */
'use strict';
var assert = require('assert');
var theme = require('../src/theme-controls');
assert.equal(theme.normalize('#abc'), '#aabbcc');
assert.equal(theme.normalize('rgb(18, 150, 72)'), '#129648');
assert.equal(theme.normalize('rgba(18, 150, 72, 0)'), null);
assert.equal(theme.normalize('var(--not-resolved)'), null);
var template = '<button style="background:#2f6fed;color:#e8f0ff;border-color:#f0f5ff">按钮</button>';
var result = theme.apply(template, '#129648');
assert.match(result, /#129648/i);
assert.doesNotMatch(result, /#2f6fed|#e8f0ff|#f0f5ff/i);
assert.equal(theme.apply(template, ''), template);
assert.equal(theme.apply('<p>普通内容</p>', '#129648'), '<p>普通内容</p>');
console.log('组件主色转换检查通过');
