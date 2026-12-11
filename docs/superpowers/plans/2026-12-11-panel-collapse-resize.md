# 右侧面板收起与左右面板拖动调宽 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 属性面板可收起（与组件库一致），左右面板可拖动边缘调宽并记住宽度。

**Architecture:** 收起逻辑留在 `src/editor.js`，把现有 `toggleLibrary` 抽成左右共用的 `setPanelCollapsed(side, collapsed)`。拖动调宽放进新模块 `src/panel-resize.js`（UMD，导出 `PEPanelResize`），通过 `.workspace` 上的 CSS 变量 `--library-width` / `--inspector-width` 控制宽度，宽度存 `localStorage`。

**Tech Stack:** Electron 渲染进程原生 JS（无构建），jsdom 离线测试，Electron 实机测试。

设计文档：`docs/superpowers/specs/2026-12-11-panel-collapse-resize-design.md`

## Global Constraints

- 组件库宽度 180–480px（默认 238），属性面板 240–560px（默认 274），画布至少保留 320px。
- 收起后宽 43px；收起状态不跨重启保存。
- 新快捷键动作 `toggle-inspector`，标签「显示 / 隐藏属性面板」，默认 `CmdOrCtrl+Alt+B`。
- 存储键 `pe.panelWidths`，值形如 `{"library":260,"inspector":300}`；读写失败只在本次运行生效。
- 拖动期间 `body.panel-resizing`，其下 `webview` 的 `pointer-events: none`。
- 新增/修改代码带简体中文注释；提交信息用简体中文。

---

### Task 1: 右侧属性面板收起

**Files:**
- Modify: `src/index.html`（`.inspector` 标题栏、画布工具栏按钮）
- Modify: `src/editor.css:129-147`（收起样式与左侧合并）
- Modify: `src/editor.js`（`SHORTCUT_FALLBACK`、`refreshShortcutUi`、折叠函数、`patch-count` 点击、`actions` 映射）
- Modify: `main.js`（`SHORTCUT_ACTIONS`、视图菜单、`normalizeShortcutMap` 的“后加默认键”迁移）
- Test: `tests/verify-panel-layout.js`（新建，本任务先写收起部分）、`tests/verify-shortcuts.js`

**Interfaces:**
- Produces: `setPanelCollapsed(side, collapsed)`、`isPanelCollapsed(side)`（`side` 为 `'library' | 'inspector'`，即面板元素 id）；`panelResize` 变量（Task 2 赋值，收起/展开后调用 `panelResize.refresh()`）。

- [ ] **Step 1: 写失败测试** `tests/verify-panel-layout.js`

```js
/* 右侧属性面板收起与左右面板拖动调宽（jsdom 离线验证）。 */
const assert = require('assert');
const fs = require('fs');
const { JSDOM } = require('jsdom');

function bootEditor() {
  const dom = new JSDOM(fs.readFileSync('src/index.html', 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://editor.local/' });
  const w = dom.window;
  let menu = null;
  w.pe = { getRuntime: async () => ({}), onMenuAction: cb => { menu = cb; } };
  if (fs.existsSync('src/panel-resize.js')) w.eval(fs.readFileSync('src/panel-resize.js', 'utf8'));
  w.eval(fs.readFileSync('src/editor.js', 'utf8'));
  return { w, doc: w.document, menu: name => menu(name) };
}

// ---------- 收起 / 展开 ----------
{
  const { doc, menu } = bootEditor();
  const inspector = doc.getElementById('inspector');
  const inner = doc.getElementById('btn-collapse-inspector');
  const bar = doc.getElementById('btn-toggle-inspector');
  assert.ok(inspector && inner && bar, '属性面板提供标题栏与工具栏两个收起按钮');
  assert.strictEqual(inner.getAttribute('aria-controls'), 'inspector');
  inner.click();
  assert.ok(inspector.classList.contains('collapsed'), '标题栏按钮收起属性面板');
  assert.strictEqual(inner.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(bar.getAttribute('aria-expanded'), 'false', '工具栏按钮同步状态');
  assert.strictEqual(bar.textContent, '‹');
  assert.ok(bar.classList.contains('active'));
  assert.match(bar.getAttribute('aria-label'), /展开属性面板/);
  bar.click();
  assert.ok(!inspector.classList.contains('collapsed'), '工具栏按钮展开属性面板');
  assert.strictEqual(inner.textContent, '›');
  menu('toggle-inspector');
  assert.ok(inspector.classList.contains('collapsed'), '菜单 / 快捷键动作 toggle-inspector 可收起');
  menu('toggle-inspector');
  // 左侧原有行为保持不变。
  doc.getElementById('btn-collapse-library').click();
  assert.ok(doc.getElementById('library').classList.contains('collapsed'), '组件库仍可收起');
  assert.strictEqual(doc.getElementById('btn-toggle-library').textContent, '›');
  doc.getElementById('patch-count').click();
  assert.ok(!doc.getElementById('library').classList.contains('collapsed'), '点修改数仍会展开组件库');
}
console.log('verify-panel-layout 收起部分通过');
```

- [ ] **Step 2: 运行确认失败**：`node tests/verify-panel-layout.js`，预期 `属性面板提供标题栏与工具栏两个收起按钮` 断言失败。

- [ ] **Step 3: 实现**
  - `index.html`：`<aside class="inspector">` → `<aside class="inspector" id="inspector">`；`<h3>属性面板</h3>` 换成
    ```html
    <div class="lib-head">
      <h3>属性面板</h3>
      <button id="btn-collapse-inspector" type="button" class="collapse-btn" aria-label="收起属性面板" aria-controls="inspector" aria-expanded="true" title="收起属性面板（Ctrl+Alt+B）">›</button>
    </div>
    ```
    画布工具栏 `.guide-toolbar` 之后加
    ```html
    <button id="btn-toggle-inspector" type="button" class="icon-btn" aria-label="收起属性面板" aria-controls="inspector" aria-expanded="true" title="收起属性面板（Ctrl+Alt+B）">›</button>
    ```
  - `editor.css`：收起规则改为左右共用
    ```css
    .library.collapsed, .inspector.collapsed { width: 43px; padding: 14px 6px; overflow: hidden; scrollbar-gutter: auto; }
    .library.collapsed > :not(.lib-head), .inspector.collapsed > :not(.lib-head),
    .library.collapsed h3, .inspector.collapsed h3 { display: none !important; }
    .library.collapsed .lib-head, .inspector.collapsed .lib-head { justify-content: center; }
    .library.collapsed::after, .inspector.collapsed::after { content: "组件库"; display: block; margin: 14px auto 0; writing-mode: vertical-rl; letter-spacing: 3px; font-size: 11px; color: var(--muted); }
    .inspector.collapsed::after { content: "属性面板"; }
    ```
  - `editor.js`：
    - `SHORTCUT_FALLBACK` 在 `toggle-library` 后加 `{ action: 'toggle-inspector', label: '显示 / 隐藏属性面板', description: '收起或展开右侧属性面板', default: 'CmdOrCtrl+Alt+B' }`。
    - `refreshShortcutUi` 末尾加属性面板两个按钮的 `setShortcutTitle`。
    - `patch-count` 点击：`if (libraryCollapsed) toggleLibrary();` → `if (isPanelCollapsed('library')) setPanelCollapsed('library', false);`
    - 「组件库折叠」整段替换为：
    ```js
    // ---------- 左右面板折叠与调宽 ----------
    var PANEL_UI = {
      library: { name: '组件库', action: 'toggle-library', buttons: ['btn-collapse-library', 'btn-toggle-library'], expandedIcon: '‹', collapsedIcon: '›' },
      inspector: { name: '属性面板', action: 'toggle-inspector', buttons: ['btn-collapse-inspector', 'btn-toggle-inspector'], expandedIcon: '›', collapsedIcon: '‹' }
    };
    var panelResize = null;
    function isPanelCollapsed(side) { return !!$(side) && $(side).classList.contains('collapsed'); }
    // 标题栏按钮（buttons[0]）与画布工具栏按钮（buttons[1]）共用同一个折叠状态。
    function setPanelCollapsed(side, collapsed) {
      var ui = PANEL_UI[side], panel = $(side);
      if (!panel) return;
      panel.classList.toggle('collapsed', collapsed);
      var label = (collapsed ? '展开' : '收起') + ui.name;
      ui.buttons.forEach(function (id, index) {
        var b = $(id);
        if (!b) return;
        b.textContent = collapsed ? ui.collapsedIcon : ui.expandedIcon;
        b.title = label + shortcutHint(ui.action);
        b.setAttribute('aria-label', label);
        b.setAttribute('aria-expanded', String(!collapsed));
        if (index === 1) b.classList.toggle('active', collapsed);
      });
      if (panelResize) panelResize.refresh();
      setStatus(collapsed ? '已收起' + ui.name + shortcutHint(ui.action) : '已展开' + ui.name);
    }
    function toggleLibrary() { setPanelCollapsed('library', !isPanelCollapsed('library')); }
    function toggleInspector() { setPanelCollapsed('inspector', !isPanelCollapsed('inspector')); }
    PANEL_UI.library.buttons.forEach(function (id) { if ($(id)) $(id).addEventListener('click', toggleLibrary); });
    PANEL_UI.inspector.buttons.forEach(function (id) { if ($(id)) $(id).addEventListener('click', toggleInspector); });
    ```
    - `actions` 映射加 `'toggle-inspector': toggleInspector,`。
  - `main.js`：
    - `SHORTCUT_ACTIONS` 在 `toggle-library` 后加 `{ action: 'toggle-inspector', label: '显示 / 隐藏属性面板', default: 'CmdOrCtrl+Alt+B', description: '收起或展开右侧属性面板' }`。
    - 视图菜单在组件库项后加 `item('显示 / 隐藏属性面板', 'toggle-inspector', 'CmdOrCtrl+Alt+B')`。
    - `normalizeShortcutMap`：把只针对 `new` 的“旧配置缺少该键时，最后才尝试启用默认键”推广为列表 `LATE_DEFAULT_ACTIONS = ['new', 'toggle-inspector']`，避免旧配置里用户已把 `Ctrl+Alt+B` 绑给别的动作时被新默认键挤掉。

- [ ] **Step 4: `tests/verify-shortcuts.js`**：动作总数 23 → 24（两处）；新增断言 `defaults['toggle-inspector'] === 'CmdOrCtrl+Alt+B'`，以及旧配置 `{ 'mode-pan': 'CmdOrCtrl+Alt+B' }` 归一化后 `mode-pan` 保留该键、`toggle-inspector` 为空。

- [ ] **Step 5: 运行** `node tests/verify-panel-layout.js && node tests/verify-shortcuts.js`，预期全部通过。

- [ ] **Step 6: 提交** `feat: 属性面板支持收起`

### Task 2: 左右面板拖动调宽

**Files:**
- Create: `src/panel-resize.js`
- Modify: `src/index.html`（在 `panel-controls.js` 后引入 `panel-resize.js`）
- Modify: `src/editor.css`（宽度改用 CSS 变量、拖动条样式、≤520px 隐藏拖动条）
- Modify: `src/editor.js`（折叠代码后初始化 `PEPanelResize`）
- Test: `tests/verify-panel-layout.js`（追加）

**Interfaces:**
- Consumes: Task 1 的 `panelResize` 变量与 `setPanelCollapsed` 中的 `panelResize.refresh()` 调用。
- Produces: `PEPanelResize.init({ document, workspace, library, inspector, storage }) → { refresh(), reset(side) }`；`PEPanelResize.clampWidth(side, width, { workspaceWidth, otherWidth }) → number`；常量 `LIMITS`、`CANVAS_MIN`、`STORAGE_KEY`。

- [ ] **Step 1: 追加失败测试**（`clampWidth` 三种夹取与非法值；拖动 pointerdown/move/up 改 CSS 变量并保存、`body.panel-resizing` 进出；→/← 键 16px；双击恢复并删除保存值；带存储值启动恢复且夹到上限；损坏 JSON 忽略；存储抛错仍可调整；收起时拖动条隐藏；`index.html` 引入脚本）。
- [ ] **Step 2: 运行确认失败**（`require('../src/panel-resize.js')` 找不到模块）。
- [ ] **Step 3: 实现 `src/panel-resize.js`**（`clampWidth` 先夹上下限再按 `workspaceWidth - otherWidth - 320` 收窄且不低于最小值；拖动条作为 `.workspace` 的零宽 flex 子项插在面板与画布之间，`::before` 提供 6px 命中区；拖动监听挂在 `window` 上，`pointerup` / `pointercancel` / `blur` 结束并写存储；`resize` 时 `refresh()`）。
- [ ] **Step 4: CSS**：`.library { width: var(--library-width, 238px) }`、`.inspector { width: var(--inspector-width, 274px) }`，三个断点同样改为 `var(--…, 原值)`；拖动条与 `body.panel-resizing` 样式；`@media (max-width: 520px)` 中 `.panel-resizer { display: none; }`。
- [ ] **Step 5: 接入 `editor.js`**：
    ```js
    if (window.PEPanelResize && $('library') && $('inspector')) {
      var panelStorage = null;
      try { panelStorage = window.localStorage; } catch (e) { /* 存储不可用时宽度仅本次运行生效。 */ }
      panelResize = window.PEPanelResize.init({ document: document, workspace: document.querySelector('.workspace'), library: $('library'), inspector: $('inspector'), storage: panelStorage });
    }
    ```
- [ ] **Step 6: 运行** `node tests/verify-panel-layout.js`，预期通过。
- [ ] **Step 7: 提交** `feat: 左右面板支持拖动调整宽度`

### Task 3: 实机验证与全量测试

**Files:**
- Create: `tests/electron/verify-panel-resize.js`

- [ ] **Step 1:** 参照 `tests/electron/verify-panel-redesign.js` 的启动方式：1200×820 窗口打开原型，用 `debugger` 的 `Input.dispatchMouseEvent` 按住组件库拖动条、经过画布（webview 上方）向右拖 150px 后松开，断言组件库宽度增加约 150px 且 `body` 不再有 `panel-resizing`；点击 `#btn-toggle-inspector` 后属性面板宽 43px、右拖动条隐藏；`reload()` 后组件库宽度仍为拖动后的值。
- [ ] **Step 2:** `node tests/run-all.js` 与 `npx electron tests/electron/verify-panel-resize.js` 均通过。
- [ ] **Step 3: 提交** `test: 添加面板拖动调宽的 Electron 实机测试`
