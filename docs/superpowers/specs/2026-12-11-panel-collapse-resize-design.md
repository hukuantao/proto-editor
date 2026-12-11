# 右侧面板收起与左右面板拖动调宽 设计

日期：2026-12-11

## 目标

1. 右侧属性面板可以收起，交互与左侧组件库一致。
2. 左侧组件库、右侧属性面板都可以拖动边缘调整宽度，并记住宽度。

## 一、右侧属性面板收起

- `index.html`：属性面板标题由 `<h3>属性面板</h3>` 改为与组件库相同的标题栏结构
  `.lib-head`：标题 + 收起按钮 `#btn-collapse-inspector`（展开时显示 `›`，收起时显示 `‹`）。
  `.inspector` 增加 `id="inspector"`，供按钮的 `aria-controls` 引用。
- 收起后 `.inspector.collapsed` 宽 43px，隐藏标题栏以外的全部内容（含 AI 页签面板），
  用 `::after` 竖排显示「属性面板」，样式与 `.library.collapsed` 对称。
- 画布工具栏最右端新增 `#btn-toggle-inspector`（与 `#btn-toggle-library` 对称）。
- 新增快捷键动作 `toggle-inspector`，标签「显示 / 隐藏属性面板」，默认 `CmdOrCtrl+Alt+B`：
  - `main.js` 的 `SHORTCUT_ACTIONS` 与「视图」菜单各加一项；
  - `editor.js` 的回退动作表 `SHORTCUT_FALLBACK`、`actions` 映射、`refreshShortcutUi` 的按钮提示同步。
- `editor.js` 把现有 `toggleLibrary` 的按钮/aria/提示更新逻辑抽成左右共用的
  `setPanelCollapsed(side, collapsed)`，`toggleLibrary` / `toggleInspector` 只负责翻转状态。
- 收起状态与左侧现状一致，不跨重启保存。

## 二、左右面板拖动调宽

### 交互

- 组件库右边缘、属性面板左边缘各放一条拖动条（`.panel-resizer`，命中宽度 6px，
  `role="separator"`、`aria-orientation="vertical"`、`tabindex="0"`，带 `aria-valuenow/min/max`）。
  悬停或聚焦时显示 `col-resize` 光标与高亮线。
- 宽度范围：组件库 180–480px（默认 238px），属性面板 240–560px（默认 274px）；
  任何时候画布至少保留 320px。
- 拖动期间给 `body` 加 `panel-resizing` 类：`webview` 设 `pointer-events: none`
  （否则鼠标经过画布时 webview 截走 mousemove，拖动会卡住），全局光标为 `col-resize`，禁止选中文本。
- 双击拖动条恢复默认宽度；聚焦后 ←/→ 每次调 16px（组件库 → 变宽；属性面板 ← 变宽）。
- 面板收起时隐藏对应拖动条；窗口宽度 ≤520px 的上下堆叠布局下不显示拖动条。

### 宽度存储与生效

- 宽度通过 CSS 变量 `--library-width` / `--inspector-width` 写在 `.workspace` 上；
  CSS 中 `.library { width: var(--library-width, 238px) }`，各响应式断点改为
  `var(--library-width, <原断点宽度>)`。没拖过时沿用现有响应式默认宽度。
- 用户拖出的宽度保存在 `localStorage`（键 `pe.panelWidths`，值形如 `{"library":260,"inspector":300}`），启动时恢复。
  读写失败时只在本次运行生效，不打断操作。
- 实际生效宽度 = 把保存值夹到 [最小值, 最大值]，再按「工作区宽度 − 另一侧面板宽度 − 320」收窄（不低于最小值）；
  窗口变小时临时收窄但不改保存值，窗口放大后回到保存值。窗口 `resize` 时重新计算。
- 恢复默认（双击）时删除该侧保存值，移除 CSS 变量，回到 CSS 默认宽度。

## 三、代码组织

- 新增 `src/panel-resize.js`（UMD，导出 `PEPanelResize`，写法同 `panel-controls.js`）：
  - 纯函数 `clampWidth(side, width, context)`：按最小/最大值、工作区宽度、另一侧宽度算出生效宽度，便于单测；
  - `init({ document, workspace, library, inspector, storage })`：创建拖动条、绑定指针/键盘/双击、读写存储、监听窗口尺寸；
  - 返回 `{ reset(side), refresh() }`，`refresh` 供收起/展开后重新计算并同步拖动条显隐。
- `editor.js` 在组件库折叠代码附近调用 `PEPanelResize.init`，收起/展开后调用 `refresh()`。
- `index.html` 在 `panel-controls.js` 之后引入 `panel-resize.js`。

## 四、测试

- 新增 `tests/verify-panel-layout.js`（jsdom）：
  - 右侧收起按钮与工具栏按钮共享状态、`aria-expanded` / 标签 / 文字切换，`toggle-inspector` 快捷键动作已注册；
  - `clampWidth` 的最小值、最大值、画布保留 320px 三种夹取；
  - 拖动（pointerdown/move/up）改变 CSS 变量并写入存储，拖动期间 `body.panel-resizing` 存在、结束后移除；
  - 双击恢复默认并删除存储值；←/→ 键调整；
  - 带存储值启动时恢复宽度；面板收起时拖动条隐藏。
- `tests/verify-shortcuts.js` 中动作总数断言由 23 改为 24。
- 在真实应用中手动拖动一次，确认拖过画布时不卡住、宽度重启后保留。

## 不做

- 拖到最小值以下自动收起（YAGNI）。
- 收起状态跨重启保存（与左侧现状保持一致）。
