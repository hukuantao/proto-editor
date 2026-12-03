'use strict';
/* 编辑器接入 AI：页签、脚本顺序、回执路由、提交与守卫都已接好。 */
const assert = require('assert'), fs = require('fs');
const html = fs.readFileSync('src/index.html', 'utf8'), editor = fs.readFileSync('src/editor.js', 'utf8');
const panelControls = fs.readFileSync('src/panel-controls.js', 'utf8'), css = fs.readFileSync('src/editor.css', 'utf8');
assert.match(html, /<button id="inspector-tab-ai"[^>]*aria-controls="inspector-ai"[^>]*>AI<\/button>/);
assert.match(html, /<div id="inspector-ai" role="tabpanel" aria-labelledby="inspector-tab-ai" hidden><\/div>\s*<\/aside>/);
assert.match(html, /<div id="ai-quick" class="ai-quick" hidden><\/div>/);
const order = ['ai-protocol.js', 'ai-panel.js', 'editor.js'].map(name => html.indexOf('<script src="' + name + '"></script>'));
assert.ok(order.every(i => i > 0) && order[0] < order[1] && order[1] < order[2], 'AI 脚本在 editor.js 之前加载');
assert.match(panelControls, /inspector-tab-ai/);
assert.match(panelControls, /ai-active/);
assert.match(css, /\.inspector\.ai-active > #no-selection/);
assert.match(editor, /ch === 'pe-ai-result'/, 'AI 回执走 historyRequests 路由');
assert.match(editor, /function commitAiBatch\(batch\)/);
assert.match(editor, /function discardAiPreview\(previewId\)/);
assert.match(editor, /function aiGuard\(label\)/);
['doOpen', 'doRefresh', 'doSave', 'doSaveAs', 'doExportStatic', 'doRestoreOriginal'].forEach(function (name) {
  const re = new RegExp('async function ' + name + '\\([^)]*\\) \\{\\s*if \\(!\\(await aiGuard\\(');
  assert.match(editor, re, name + ' 先检查待确认的 AI 修改');
});
assert.match(editor, /function doUndo\(\) \{ return aiGuard\('撤销'\)/);
assert.match(editor, /function doRedo\(\) \{ return aiGuard\('重做'\)/);
assert.match(editor, /window\.__peSaveForClose = async function \(\) \{\s*if \(!\(await aiGuard\('关闭窗口'\)\)\) return false;/);
assert.match(editor, /if \(aiPanel\) aiPanel\.externalEdit\(\);/);
assert.match(editor, /if \(aiPanel\) aiPanel\.setSelection\(state\.selected\);/);
console.log('编辑器 AI 接线检查通过');
