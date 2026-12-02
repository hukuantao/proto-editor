# AI 助手：接入本机 Claude Code / Codex 设计

日期：2026-12-02
状态：待审阅

## 1. 背景与目标

编辑器以**补丁（patch）**记录修改，不改写原型自身脚本；撤销、修改记录、保存、崩溃恢复都建立在补丁之上。本设计在此基础上新增「AI 助手」，调用用户本机已安装并已登录的 agent CLI，用自然语言完成四类工作：

| 场景 | 产出 | 落地方式 |
| --- | --- | --- |
| 改选中元件 | 文字 / 样式 / 属性 / 交互修改 | 补丁，待确认后入撤销栈 |
| 生成组件 / 区块 | 插入 HTML 片段 | 补丁（`insert`），同上 |
| 问答与审查 | 说明 + 可选修改建议 | 文字回复；建议可一键转为待确认补丁 |
| 生成 / 大改整页 | 完整 HTML | 写入同目录新文件，从不覆盖原文件 |

### 已确定的决策

1. 架构：主进程按请求无头启动 agent CLI（方案 A）。不内置 MCP 服务器，不引入官方 SDK 依赖。
2. 首版支持 Claude Code 与 Codex；适配器结构允许后续增加 opencode 等。
3. 上下文边界：**仅编辑器给定的上下文**。agent 的内置工具全部禁用，不读写原型目录。
4. 应用流程：**预览后确认**。AI 修改先以待确认状态显示在画布上，点「应用」才进入撤销栈和修改记录。
5. 入口：右侧面板新增「AI」页签 + 选中元件后 Ctrl+K 快捷输入。

### 非目标

- 不让 agent 直接读写磁盘上的原型文件或执行命令。
- 不复用 CLI 自身的会话持久化；多轮由编辑器自行组织上下文。
- 首版不做 `reorder` / `reorder-edge` / `options` 补丁的 AI 生成。
- 不把真实 agent 调用纳入 `npm test`。

## 2. 架构

```
渲染进程 (sandbox)                         主进程                         子进程
┌──────────────────────┐   IPC    ┌──────────────────────┐  spawn  ┌──────────────┐
│ ai-panel.js          │ ───────▶ │ ai-service.js        │ ──────▶ │ claude -p …  │
│ ai-context.js        │ ◀─────── │  ├ adapters/claude.js │ ◀────── │ codex exec … │
│ editor.js（提交补丁） │  事件流  │  └ adapters/codex.js  │ stdout  └──────────────┘
└─────────┬────────────┘          │ ai-protocol.js（共享）│
          │ pe-command            └──────────────────────┘
┌─────────▼────────────┐
│ inject.js（webview） │  ai-context / ai-preview / ai-preview-discard
└──────────────────────┘
```

### 2.1 模块与职责

| 模块 | 位置 | 职责 | 依赖 |
| --- | --- | --- | --- |
| `ai-service.js` | 主进程，根目录 | 探测 agent；启动、取消、超时；同一时间最多一个请求；写 `editor.log`；注册 IPC | adapters、ai-protocol、`child_process` |
| `ai-adapters/claude.js` | 主进程 | 生成 Claude Code 命令行参数；把 `stream-json` 事件解析成统一事件 | 无 |
| `ai-adapters/codex.js` | 主进程 | 生成 Codex 命令行参数；把 `--json` 事件解析成统一事件 | 无 |
| `src/ai-protocol.js` | 主进程与渲染层共用（UMD 风格，与 `src/shortcuts.js` 相同的共用方式） | 提示词模板、各模式输出 JSON Schema、输出校验与清洗、ref → 补丁转换 | 无 |
| `src/ai-context.js` | 渲染进程 | 向 webview 请求上下文并组装成提示词输入；维护 ref 映射 | ai-protocol |
| `src/ai-panel.js` | 渲染进程 | AI 页签、Ctrl+K 浮层、待确认清单、状态机 | ai-context、`window.pe` |
| `inject.js` 增量 | webview | `ai-context`、`ai-preview`、`ai-preview-discard` 三个命令 | 现有选择器与 historyRecords |
| `preload.js` 增量 | 预加载 | 暴露 `pe.ai.*` | IPC |

`package.json` 的 `build.files` 需加入 `ai-service.js`、`ai-adapters/**/*`（`src/**/*` 已包含协议模块）。

### 2.2 IPC 接口

| 通道 | 方向 | 参数 / 返回 |
| --- | --- | --- |
| `ai-detect` | invoke | → `{ agents: [{ id: 'claude'|'codex', available, version, reason }] }` |
| `ai-run` | invoke | `{ agent, mode, prompt, schemaName, timeoutMs }` → `{ requestId }`；已有请求运行时返回 `{ error: 'busy' }` |
| `ai-cancel` | invoke | `{ requestId }` → `{ ok }` |
| `ai-event` | main → renderer | `{ requestId, type: 'progress'|'result'|'error', text?, data?, code? }` |
| `ai-get-settings` / `ai-save-settings` | invoke | `{ defaultAgent, timeoutMs, wholePageTimeoutMs, privacyAcknowledged }` |

新 IPC 处理器沿用现有加固方式校验发送方（只接受主窗口 webContents）。

## 3. 上下文与输出协议

### 3.1 元件短编号（ref）

`ai-context` 在 webview 中为上下文涉及的元件分配 `r1`、`r2`…，同时返回 `ref → 稳定选择器` 映射（使用现有 `makeSelector`）。提示词明确要求 AI **只能用 ref 指代元件**，不得自造 CSS 选择器。转换补丁时 ref 不在映射内即判为失败项。

### 3.2 上下文内容（补丁类模式）

- 选中元件清洗后的 `outerHTML`：移除 `pe-*` class、`data-pe-*`（`data-pe-insert` 除外）、编辑器 overlay；每个后代元素带 `data-ref`；超过约 8 KB 时截断深层子树并标注。多选时逐个提供。
- 选中元件的关键计算样式：尺寸、display/position、字体、颜色、背景、边框、圆角、间距。
- 祖先链：复用现有 `selectionAncestors`，每层 `tag#id.class` 与 ref。
- 页面概要：`<title>`、深度 3 的结构树（标签、id、class、截断文字 ≤ 40 字），以及 `:root` 上的 CSS 变量和现有主色推断结果。
- 当前多轮会话：此前的用户指令、AI 回复摘要和尚未应用的待确认补丁。

### 3.3 输出 Schema

为兼容 Codex 严格模式（所有字段必填、`additionalProperties: false`、不能使用可变键对象），补丁统一用扁平对象，不适用的字段填 `null`，`css` 用数组表示。P1 的 Schema 只包含 `text/style/attr/delete/interaction` 及其字段，`insert`、`position`、`html` 在 P2 加入。

补丁类模式（改元件、生成组件）：

```json
{
  "message": "string，对修改的简短说明",
  "patches": [
    {
      "op": "text | style | attr | insert | delete | interaction",
      "ref": "r1",
      "value": "string | null",
      "css": [{ "property": "border-radius", "value": "8px 或 null(移除)" }],
      "name": "string | null",
      "position": "inside-start | inside-end | before | after | null",
      "html": "string | null",
      "groups": [
        {
          "trigger": "click | mouseenter | mouseleave",
          "actions": [{ "type": "navigate | show | hide | toggle | text | delay | dialog-open | dialog-close", "target": "ref | null", "value": "string | null", "ms": "number | null" }]
        }
      ]
    }
  ]
}
```

问答模式：`{ "message": string, "suggestions": [{ "title": string, "patches": [同上] }] }`。

整页模式：`{ "message": string, "html": string }`。

### 3.4 校验与清洗（`src/ai-protocol.js`）

- `op` 只接受白名单内的值；字段与 `op` 不匹配时该项失败。
- `style`：属性名须为合法 CSS 属性名；值中不得出现 `url(javascript:`、`expression(`。
- `attr`：拒绝 `on*`、`style`（改用 style 补丁）、`srcdoc`；`href`/`src`/`action` 的值复用现有 `safeLink` 规则。
- `insert`：移除 `<script>`、`<iframe>`、`<object>`、`<embed>`、`on*` 属性和 `javascript:` 链接；仍按现有组件库方式做 contextual 惰性解析。
- `interaction`：`target` 的 ref 转成选择器后，复用现有交互配置校验。
- 转换结果：`style` → `{ type:'style', selector, css:{…} }`；`insert` 的 `position` 转成现有 `parentSelector` + `index`；多条补丁最终合成一个 `batch`。

## 4. 待确认预览与应用

### 4.1 状态机（`ai-panel.js`）

```
idle ──发送──▶ running ──result──▶ pending ──应用──▶ idle（补丁已入撤销栈）
  ▲              │ 取消/超时/错误        │ 放弃 ──▶ idle（画布恢复）
  └──────────────┘                       └─继续追问─▶ running（先放弃当前预览，再连同上一轮结果重新请求）
```

- `ai-preview { previewId, patches }`：webview 通过现有 historyRecords 机制应用补丁，并记录 before/after；返回逐条 `{ index, ok, reason }`。
- 取消勾选某项：对当前预览做 `ai-preview-discard`，再只用勾选项重新 `ai-preview`。
- 「应用」：把勾选的补丁作为一个 `batch` 写入 `state.patches`（一步撤销），同时把 `previewId` 对应的 historyRecords 绑定到这一步，使 Ctrl+Z 能就地撤销；之后正常 `syncRuntimePatches`、刷新修改记录与计数。
- 「放弃」：`ai-preview-discard` 就地回退；无法安全回退时走现有「提示并重载」路径，尽量恢复滚动位置与选择。

### 4.2 与其他操作的交互

存在待确认预览时，以下操作先弹出「有待确认的 AI 修改：应用 / 放弃 / 取消」：撤销/重做、保存/另存为、刷新、切换页面/打开文件、导出静态 HTML、关闭窗口。

在画布或属性面板中直接编辑元件时不弹窗（编辑发生在 webview 内，无法事先拦截）：编辑器收到新补丁后自动放弃预览（就地回退失败时重载），清单保留并显示「重新预览」按钮，无需再次调用 agent。改变选择和切换「交互」模式不受影响。待确认补丁不写入崩溃恢复快照。

「放弃」直接复用现有 `history-apply`（direction: undo，ids: [previewId]）与重载兜底，不新增 webview 命令。

## 5. 整页模式

1. 输入：用现有静态导出流程（`static-export.js`，在禁止脚本的隔离页面里把补丁写入标记）得到当前页面的 HTML，并剥离编辑器注入块。超过约 200 KB 时拒绝并说明原因。
2. 请求：用户描述 + 页面 HTML + 同目录页面名列表（供页面链接使用）。超时默认 600 秒。
3. 预览：结果写入现有预览临时目录，以只读方式在画布加载；面板显示「保存为新页面 / 放弃」。
4. 保存：写入同目录 `<原文件名>-ai-YYYYMMDD-HHmm.html`，重名时追加序号，**从不覆盖**；随后通过现有页面切换流程打开新文件（切换前照常检查未保存修改）。
5. 「生成新页面」与「改写当前页」只是提示词不同，产出都写入新文件。

## 6. 界面

- **右侧面板「AI」页签**（位于「设计」「交互」之后）
  - 顶部：agent 下拉框（未探测到的显示为灰色并附安装说明），模式按钮「改元件 / 生成组件 / 整页 / 问答」。有选中元件时默认「改元件」，否则默认「问答」。「生成组件」附「放在所选元件内 / 之后」选项。
  - 中部：会话记录；运行时显示进度行（「Claude 生成中… 12s」）和「取消」按钮。
  - 底部：待确认清单。每项包含复选框、类型、目标（有图层别名时显示别名）和摘要；失败项标红并说明原因。下方为「应用」「放弃」按钮。问答建议显示为卡片，带「预览此建议」按钮。
- **Ctrl+K 快捷输入**：在画布顶部居中弹出单行输入框（P1 不跟随元件位置，避免换算画布缩放与平移），Enter 以「改元件」模式发送并切到 AI 页签，Esc 关闭。加入 `shortcuts.js` 的可自定义列表，默认 Ctrl+K。
- **菜单「设置 → AI 助手…」**：默认 agent、普通超时（默认 240 秒）、整页超时（默认 600 秒）。配置写入 `用户数据目录/ai-settings.json`，失败时与其他配置相同，依次兜底到文档目录、临时目录、程序目录。
- **首次使用提示**：原型内容会发送给所选 agent 的服务商处理；确认后不再提示（记录在 `privacyAcknowledged`）。

## 7. Agent 调用

### 7.1 命令行

| | Claude Code | Codex |
| --- | --- | --- |
| 基本 | `claude -p --output-format stream-json --verbose` | `codex exec --json --ephemeral --skip-git-repo-check` |
| 禁用工具 / 沙箱 | `--tools ""` | `--sandbox read-only` |
| 结构化输出 | `--json-schema <schema JSON>` | `--output-schema <临时 schema 文件>` |
| 隔离 | `--strict-mcp-config`（不加载 MCP）、`--setting-sources project`（空工作目录下即不加载用户 hooks/插件）、`--disable-slash-commands`、`--no-session-persistence` | `-C <工作目录>` |
| 提示词 | 经 stdin 传入 | 经 stdin 传入（`codex exec -`） |

不使用 Claude Code 的 `--bare`：该模式只认 `ANTHROPIC_API_KEY`，不读取 OAuth 登录。提示词（含系统要求）统一经 stdin 传入，两个 agent 共用同一提示词文本。

2026-12-02 实测（claude 2.1.330、codex 0.167.0）：

- Codex：结果在 `item.completed` 且 `item.type === "agent_message"` 的 `text` 中（JSON 字符串），`turn.completed` 表示结束；配置警告也以 `item.type === "error"` 出现，**不能视为失败**。最简单的请求耗时约 80 秒、约 3.5 万输入 token（加载了用户全局配置）；`--ignore-user-config` 运行超过 5 分钟未结束，暂不采用。
- Claude Code：本机独立 CLI 未登录时，结果事件为 `subtype: "success"` 但 `is_error: true`，`result` 为 `Not logged in · Please run /login`，前一条 assistant 消息带 `error: "authentication_failed"`。适配器必须以 `is_error` 判断失败。

### 7.2 进程环境

- 工作目录：每次请求新建空目录 `用户数据目录/ai-work/<requestId>`，结束后删除，避免 agent 读取原型目录或项目目录下的 `CLAUDE.md` / `AGENTS.md`。
- 环境变量：继承用户环境以保留登录状态，但移除 `ELECTRON_RUN_AS_NODE`。
- Windows：`claude`、`codex` 是 npm 生成的 `.cmd` 包装。实测 `claude.cmd` 指向原生 `node_modules@anthropic-aiclaude-codeinclaude.exe`，`codex.cmd` 指向 `node node_modules@openaicodexincodex.js`。解析器从 `.cmd` 中读出 `"%dp0%…" %*` 目标，`.exe` 直接启动，`.js` 用同目录 `node.exe`（不存在时取 PATH 中的 node）启动；全程 `shell: false`。
- 取消 / 超时：Windows 用 `taskkill /T /F /PID` 结束整个进程树，其他平台向进程组发送 SIGTERM，再发 SIGKILL。

### 7.3 探测

启动时和打开 AI 页签时，并行执行 `<cli> --version`（每个 5 秒超时），结果缓存到本次运行结束。未安装时提示安装方式；运行时报出认证错误则提示在终端运行 `claude` 或 `codex login` 完成登录。

## 8. 错误处理

| 情况 | 表现 |
| --- | --- |
| 未安装 / 未登录 | 面板给出具体修复步骤，不进入 running |
| 已有请求运行中 | 发送按钮禁用；IPC 返回 `busy` |
| 超时 / 用户取消 | 结束进程树，面板显示「已取消」或「已超时（120 秒）」，可重试 |
| 输出不符合 Schema / JSON 解析失败 | 自动重试一次，在提示词里附上校验错误；仍失败则显示 agent 原始回复，不生成补丁 |
| 部分补丁失败（ref 不存在、应用失败） | 仅标记失败项，其余项照常预览和应用 |
| 预览无法安全回退 | 走现有「提示并重载」路径 |
| 整页输入过大 | 发送前拒绝并说明大小限制 |
| 子进程非零退出 | 把 stderr 末尾 2 KB 写入 `editor.log`，面板显示简要原因 |

## 9. 测试

按现有约定放在 `tests/verify-ai-*.js`（Node / jsdom）与 `tests/electron/verify-ai-*.js`（实时）。

- `verify-ai-adapters.js`：两个适配器生成的参数；用录制的事件流 fixture 验证解析结果（progress、result、error、截断流）。
- `verify-ai-protocol.js`：Schema 校验；清洗 `on*`、`javascript:`、`<script>`、`srcdoc`；ref 未知；`insert.position` 转换；合成 `batch`。
- `verify-ai-context.js`（jsdom）：清洗 outerHTML、分配 ref、截断、移除编辑器 class。
- `verify-ai-panel.js`：状态机流转；待确认时保存、撤销、切换页面会弹出确认；取消勾选后重新预览。
- `verify-ai-service.js`：用 `tests/fixtures/fake-agent.js` 验证超时结束进程树、取消、busy、非零退出、环境变量中移除 `ELECTRON_RUN_AS_NODE`、工作目录清理。fake agent 通过环境变量 `PE_AI_AGENT_OVERRIDE` 注入。
- `tests/electron/verify-ai-flow.js`：使用 fake agent，验证预览 → 应用 → 保存 → 重新打开后补丁仍在；放弃后画布与原来一致；应用后 Ctrl+Z 就地撤销。
- 真实 agent 冒烟：可选脚本 `scripts/ai-smoke.js`，手动运行，不纳入 `npm test`。

## 10. 分期

| 期 | 内容 | 验收 |
| --- | --- | --- |
| P1 | 基础设施（ai-service、两个适配器、ai-protocol、探测、设置）、「改元件」、待确认预览 / 应用 / 放弃、Ctrl+K | 用 Claude Code 和 Codex 都能把选中按钮改成圆角主色并保存重开后保留；对应测试通过 |
| P2 | 「生成组件」（`insert` 及清洗） | 能在所选容器内或其后插入 AI 生成的区块，脚本被移除，撤销正常 |
| P3 | 「问答」与建议转补丁 | 审查结果以卡片显示，建议可预览后应用 |
| P4 | 「整页」新文件流程 | 生成的新页面写入同目录新文件并自动打开，原文件未改动 |

每一期单独写实现计划并验收。

## 11. 风险与需先行验证的事项

1. Claude Code `--tools ""` 与 `--json-schema` 同时使用时，结构化结果在 `result` 事件中的字段（预期为 `structured_output`，否则解析 `result` 文本）。本机 Claude CLI 需先在终端运行 `claude` 完成 `/login` 才能实测。
2. 已确认：`--bare` 不读 OAuth 登录，不采用。
3. 已确认：两个 npm 包装的真实入口见 7.2。
4. Codex 冷启动约 80 秒（简单请求）。进度行需显示已用时间；若真实请求经常超过 240 秒，再考虑 `-c model_reasoning_effort=low` 或在设置中开放模型选择。
5. Codex 严格 Schema 对嵌套数组（`groups[].actions[]`）的支持；不支持时 P1 暂不开放 `interaction` 补丁。
