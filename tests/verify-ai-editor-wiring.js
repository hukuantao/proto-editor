'use strict';
/* 编辑器接入 AI：页签、脚本顺序、回执路由、提交与守卫都已接好。 */
const assert = require('assert'), fs = require('fs');
const html = fs.readFileSync('src/index.html', 'utf8'), editor = fs.readFileSync('src/editor.js', 'utf8');
const panelControls = fs.readFileSync('src/panel-controls.js', 'utf8'), css = fs.readFileSync('src/editor.css', 'utf8');
assert.match(html, /<button id="inspector-tab-ai"[^>]*aria-controls="inspector-ai"[^>]*>AI<\/button>/);
assert.match(html, /<div id="inspector-ai" role="tabpanel" aria-labelledby="inspector-tab-ai" hidden><\/div>\s*<\/aside>/);
assert.match(html, /<div id="ai-quick" class="ai-quick" hidden><\/div>/);
assert.match(html, /class="toolbar-group file-actions"[^>]*>\s*<button id="btn-new"[^>]*title="新建原型（Ctrl\+N）"/);
// 空状态按钮前置了 SVG 图标，因此允许按钮内先出现图标占位元素再出现文案。
assert.match(html, /id="canvas-empty"[\s\S]*?<button id="btn-new-canvas"[^>]*>[\s\S]*?新建空白原型<\/button>/);
const order = ['ai-protocol.js', 'ai-targets.js', 'ai-presets.js', 'ai-settings-dialog.js', 'ai-panel.js', 'editor.js'].map(name => html.indexOf('<script src="' + name + '"></script>'));
assert.ok(order.every((v, i) => v > 0 && (i === 0 || order[i - 1] < v)), 'AI 脚本按顺序在 editor.js 之前加载');
assert.match(html, /<div id="ai-settings-mask" class="modal-mask" hidden><\/div>/);
assert.match(editor, /aiSettingsDialog = window\.PEAiSettingsDialog\.create\(/);
assert.match(editor, /changed: function \(\) \{ if \(aiPanel\) aiPanel\.refresh\(\); \}/);
assert.match(editor, /'ai-settings': function \(\) \{ openAiSettings\(\); \}/);
assert.match(editor, /openSettings: function \(\) \{ openAiSettings\(\); \}/);
assert.match(editor, /if \(aiSettingsDialog && aiSettingsDialog\.isOpen\(\)\) \{ if \(name === 'cancel-place'\) aiSettingsDialog\.close\(\); return; \}/);
assert.match(css, /\.ai-settings-page\[hidden\] \{ display: none; \}/);
assert.match(editor, /'ai-create': function \(\) \{ if \(aiPanel\) aiPanel\.openCreate\(\); else setStatus\('AI 助手暂不可用'\); \}/);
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
// 待确认时只处理预览（应用/放弃），不再顺带执行历史操作。
assert.match(editor, /function guardedHistory\(label, direction\) \{\s*var hadPending = !!\(aiPanel && aiPanel\.hasPending\(\)\);\s*return aiGuard\(label\)\.then\(function \(ok\) \{ return ok && !hadPending \? queueHistory\(direction\) : undefined; \}\);/);
assert.match(editor, /function doUndo\(\) \{ return guardedHistory\('撤销', 'undo'\); \}/);
assert.match(editor, /function doRedo\(\) \{ return guardedHistory\('重做', 'redo'\); \}/);
// AI 请求用更长的超时，预览超时后补发撤销以清理可能已应用的画布修改；其余调用方仍用默认超时。
assert.match(editor, /function historyRequest\(command, channel, timeoutMs\) \{/);
assert.match(editor, /\}, timeoutMs \|\| 1200\);/);
assert.match(editor, /cmd: 'ai-context'[^\n]*'pe-ai-result', AI_REQUEST_TIMEOUT\)/);
assert.match(editor, /cmd: 'ai-preview'[^\n]*'pe-ai-result', AI_REQUEST_TIMEOUT\)/);
assert.match(editor, /if \(!result\) historyRequest\(\{ cmd: 'history-apply', direction: 'undo', ids: \[previewId\] \}, 'pe-history-result'\);/);
// 页面重载会清掉画布上的预览，面板待确认状态随之失效。
assert.match(editor, /function loadPreview\(restore, createdPath\) \{\s*if \(aiPanel\) aiPanel\.resetPreview\(\);/);
assert.match(editor, /window\.__peSaveForClose = async function \(\) \{\s*if \(!\(await aiGuard\('关闭窗口'\)\)\) return false;/);
// 待确认的预览不进补丁栈（isDirty 为 false），但关闭窗口会丢弃它：上报给主进程的脏状态要把它算进去，
// 面板进入/离开待确认时通过 host.pendingChanged 重新上报，否则页面干净时关闭窗口不会弹保存询问。
assert.match(editor, /function notifyDirty\(dirty\) \{\s*if \(api\.notifyDirty\) api\.notifyDirty\(!!dirty \|\| !!\(aiPanel && aiPanel\.hasPending\(\)\)\);\s*\}/);
assert.match(editor, /\$\('btn-save'\)\.disabled = !state\.path;\s*notifyDirty\(dirty\);/, 'refreshCounts 经 notifyDirty 上报');
assert.match(editor, /pendingChanged: function \(\) \{ notifyDirty\(isDirty\(\)\); \}/, '面板待确认状态变化时重新上报脏状态');
assert.ok(!/api\.notifyDirty\(dirty\)/.test(editor), '不再绕过 notifyDirty 直接上报');
assert.match(editor, /if \(aiPanel\) aiPanel\.externalEdit\(\);/);
assert.match(editor, /if \(aiPanel\) aiPanel\.setSelection\(state\.selected\);/);
console.log('编辑器 AI 接线检查通过');
