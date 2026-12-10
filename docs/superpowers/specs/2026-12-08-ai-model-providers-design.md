# AI 助手：自定义模型服务商与体验优化设计

日期：2026-12-08
状态：待审阅
前置：`2026-12-02-ai-agent-integration-design.md`（P1 已实现：本机 Claude Code / Codex、改元件模式、待确认预览）

## 1. 背景与目标

P1 只能调用本机已安装并登录的 Claude Code / Codex CLI，启动慢（Codex 简单请求约 80 秒）、依赖本机登录。本次在保留 CLI agent 的前提下：

1. 设置中可**自定义添加模型服务商**（OpenAI 兼容、Anthropic 两种协议），并能**拉取模型列表**、手动添加模型、测试连接。
2. 内置常用**服务商预设**，一键填入名称、协议和 Base URL。
3. 直连 API 时**流式输出**，实时显示已接收字数。
4. AI 页签新增**新会话**按钮，清空多轮历史。
5. 每个服务商的**请求参数可调**：temperature、最大输出 token、结构化输出方式、流式开关、额外请求头。

### 已确定的决策

1. 架构：主进程用 Electron `net.fetch` 直连服务商 HTTP 接口（走系统代理），不引入任何 SDK。
2. 协议：OpenAI 兼容（`/chat/completions`、`/models`）+ Anthropic 原生（`/v1/messages`、`/v1/models`）。
3. API Key 用 `safeStorage` 加密，只在主进程解密；渲染层永远拿不到明文。
4. 设置界面为编辑器内模态对话框，沿用现有 `.modal-mask` / `.modal` 样式。
5. CLI agent 保留，与服务商模型在同一个「模型」下拉中分组显示。

### 非目标

- Azure OpenAI 部署式 URL、Gemini 原生接口（Gemini 可用其 OpenAI 兼容端点）。
- 按模型单独设置参数、用量与费用统计。
- 应用内代理设置（使用系统代理）。
- 整页 / 生成组件 / 问答模式（仍属后续阶段），本次只覆盖现有「改元件」模式。

## 2. 架构

```
渲染进程                                   主进程
┌───────────────────────────┐   IPC   ┌────────────────────────────────┐
│ ai-panel.js（模型下拉、    │ ──────▶ │ ai-service.js（IPC、请求生命周期）│
│   新会话、进度）           │ ◀────── │  ├ ai-settings.js（读写/迁移/加密）│
│ ai-settings-dialog.js     │ ai-event│  ├ CLI：ai-adapters/*（不变）      │
│ ai-presets.js（预设）      │         │  └ HTTP：ai-providers/            │
└───────────────────────────┘         │      ├ openai.js   （纯函数）     │
                                      │      ├ anthropic.js（纯函数）     │
                                      │      └ http-runner.js（net.fetch）│
                                      └────────────────────────────────┘
```

### 2.1 模块与职责

| 模块 | 职责 | 依赖 |
| --- | --- | --- |
| `ai-settings.js`（新，从 `ai-service.js` 拆出） | 设置读写与目录兜底、v1→v2 迁移、校验、Key 加解密、给渲染层的脱敏视图 | `fs`、注入的 `safeStorage` |
| `ai-providers/openai.js`（新） | 规范化 Base URL；构造模型列表 / 对话请求；解析模型列表、SSE 增量、非流式响应；错误分类 | 无 |
| `ai-providers/anthropic.js`（新） | 同上；模型列表分页；用强制工具调用取结构化结果 | 无 |
| `ai-providers/http-runner.js`（新） | 发请求、`AbortController` 取消、SSE 分帧、结构化输出降级、响应大小上限、进度节流 | 注入的 `fetch`、上面两个协议模块 |
| `ai-service.js`（改） | IPC 注册、可信发送方校验、同一时间一个请求、超时；按 target 分派到 CLI 或 HTTP | 以上全部 |
| `src/ai-presets.js`（新，UMD） | 服务商预设列表 | 无 |
| `src/ai-settings-dialog.js`（新，UMD） | AI 设置对话框；只通过注入的 `api` / `host` 与外界交互，便于 jsdom 测试 | `ai-presets` |
| `src/ai-panel.js`（改） | 模型下拉分组、新会话、服务商错误提示；移除页签内的超时设置框 | — |
| `src/ai-protocol.js`（改） | `parseResult` 放宽 JSON 提取 | — |
| `preload.js`、`main.js`、`src/editor.js`、`src/index.html`、`src/editor.css`（改） | 暴露新 IPC、注入 `net.fetch` 与 `safeStorage`、挂载对话框 | — |

`package.json` 的 `build.files` 加入 `ai-settings.js`、`ai-providers/**/*`。

## 3. 设置数据（`ai-settings.json` v2）

```json
{
  "version": 2,
  "defaultTarget": { "type": "provider", "providerId": "p-3f9a1c2d", "model": "deepseek-chat" },
  "timeoutMs": 240000,
  "wholePageTimeoutMs": 600000,
  "privacyAcknowledged": true,
  "providers": [
    {
      "id": "p-3f9a1c2d",
      "name": "DeepSeek",
      "protocol": "openai",
      "baseUrl": "https://api.deepseek.com",
      "apiKey": { "encrypted": "<base64>" },
      "models": [ { "id": "deepseek-chat", "enabled": true, "manual": false } ],
      "params": { "temperature": null, "maxTokens": null, "structured": "auto", "stream": true,
                  "headers": [ { "name": "HTTP-Referer", "value": "https://example.com" } ] }
    }
  ]
}
```

- `defaultTarget`：`{ type: 'cli', id: 'claude' | 'codex' }`、`{ type: 'provider', providerId, model }` 或 `null`（由面板选第一个可用项）。模型名可能含 `:`、`/`，因此不拼成字符串。保存时 provider 类型必须指向已存在的服务商及其模型列表中的模型；读取时若指向已不存在的服务商或模型，按 `null` 处理。
- **迁移**：无 `version` 的 v1 文件 → `defaultTarget = { type: 'cli', id: defaultAgent }`、`providers = []`，其余字段保留；下次保存时写成 v2。
- **校验**（不通过则整项拒绝并返回中文原因）：
  - 服务商最多 50 个；`id` 由主进程生成（`p-` + 8 位十六进制）；`name` 1–40 字。
  - `protocol` ∈ `openai | anthropic`。
  - `baseUrl`：可被 `URL` 解析，协议为 `http:` / `https:`，不含用户名密码、查询串和 `#`，长度 ≤ 500。
  - `models` 最多 2000 项，`id` 1–200 字且不含控制字符，同一服务商内不重复。
  - `temperature`：`null` 或 0–2；`maxTokens`：`null` 或 1–1000000 的整数；`structured` ∈ `auto | json_schema | json_object | off`；`stream` 为布尔。
  - `headers` 最多 20 条；名称匹配 `^[A-Za-z0-9-]{1,64}$`，且不能是 `host`、`content-length`、`content-type`、`connection`、`transfer-encoding`、`cookie`、`authorization`、`x-api-key`、`api-key`（密钥必须填在 API Key 中，才会加密）；值 ≤ 1000 字且不含换行。
- **Key 存储**：
  - `safeStorage.isEncryptionAvailable()` 为真时，以 `encryptString` 加密后存 base64。
  - 否则 Key 只保存在内存（本次运行有效），保存结果带 `warning`，设置视图的 `keyStorage` 为 `'session'`。
  - Key 规则：去掉首尾空白后 1–1000 字，不含空白和控制字符。
  - 留空保持不变：更新已有服务商时 `apiKey` 缺省表示沿用已保存的 Key；但 Base URL 的来源（协议 + 主机 + 端口）改变且未提供新 Key 时，保存会被拒绝并提示重新填写 Key，已保存的 Key 绝不会发往不同的来源（没有已保存 Key 的服务商不受此限）。
  - 解密失败（如换了 Windows 账户）视为无 Key，在服务商详情提示「已保存的 Key 无法解密，请重新填写」。
- **脱敏视图**（`ai-get-settings` 返回）：每个服务商以 `hasKey`、`keyHint` 代替 `apiKey`。`keyHint` 在 Key 长度 ≥ 8 时为 `…` 加末 4 位，否则为「已保存」。

## 4. IPC 接口

全部沿用现有可信发送方校验（只接受主窗口主框架）。

| 通道 | 参数 → 返回 |
| --- | --- |
| `ai-get-settings` | → 脱敏设置视图（含 `keyStorage`） |
| `ai-save-settings` | `{ defaultTarget?, timeoutMs?, wholePageTimeoutMs? }` → `{ ok, settings, warning? }`；`privacyAcknowledged` 仍只能经 `ai-confirm-privacy` 写入 |
| `ai-save-provider`（新） | `{ provider: { id?, name, protocol, baseUrl, models, params }, apiKey?: string \| null }` → `{ ok, provider, warning? }`。无 `id` 时新建；`apiKey` 为字符串则替换，`null` 清除，缺省保持不变 |
| `ai-delete-provider`（新） | `{ id }` → `{ ok }`；若 `defaultTarget` 指向该服务商则改为 `null` |
| `ai-fetch-models`（新） | `{ providerId?, draft: { protocol, baseUrl, headers }, apiKey? }` → `{ ok, models: [id] }` 或 `{ ok: false, code, error }` |
| `ai-test-provider`（新） | 同上再加 `model` → `{ ok, latencyMs, reply }` 或 `{ ok: false, code, error }` |
| `ai-run` | `{ target, mode, prompt }`；`target` 见第 3 节。服务商与模型必须存在于设置中 |
| `ai-detect`、`ai-cancel`、`ai-event`、`ai-confirm-pending`、`ai-confirm-privacy` | 不变（隐私提示文案见第 7 节） |

`ai-fetch-models` / `ai-test-provider` 使用对话框里**尚未保存的草稿**，以便保存前验证。Key 取值顺序：参数里非空的 `apiKey` → `providerId` 对应的已保存 Key → 无。已保存的 Key 只在草稿的 Base URL 与已保存的 Base URL 来源相同（协议 + 主机 + 端口）时才使用；来源不同且没有填写新 Key 时直接返回 `{ ok: false, code: 'invalid', error: 'Base URL 已更改，请重新填写 API Key' }`、不发任何请求，避免已保存的 Key 被发往不同的地址。

## 5. 调用细节

### 5.1 Base URL 规范化

- 去掉末尾 `/`。
- OpenAI 兼容：末尾若是 `/chat/completions` 或 `/models` 则去掉；请求地址为 `{base}/chat/completions`、`{base}/models`。
- Anthropic：末尾若是 `/v1` 则去掉；请求地址为 `{base}/v1/messages`、`{base}/v1/models`。

### 5.2 请求头

- 通用：`Content-Type: application/json`；流式时加 `Accept: text/event-stream`；再附加用户的额外请求头。
- OpenAI 兼容：有 Key 时 `Authorization: Bearer <key>`。
- Anthropic：有 Key 时 `x-api-key: <key>`；总是带 `anthropic-version: 2023-06-01`。

### 5.3 对话请求

提示词沿用 `protocol.buildPrompt` 生成的整段文本，作为一条 `user` 消息发送。

**OpenAI 兼容**：`{ model, messages, stream, response_format?, temperature?, max_tokens? }`。`temperature`、`max_tokens` 为 `null` 时不发送。`response_format` 按结构化级别：

| 级别 | 请求 | 提示词 |
| --- | --- | --- |
| `json_schema` | `{ type: 'json_schema', json_schema: { name: 'pe_edit', strict: true, schema } }` | 原样 |
| `json_object` | `{ type: 'json_object' }` | 末尾追加「只输出一个 JSON 对象，符合以下 JSON Schema：<schema>」 |
| `off` | 不发送 | 同上 |

**Anthropic**：`{ model, max_tokens, messages, stream, temperature? }`，`max_tokens` 为 `null` 时用 8192。

| 级别 | 请求 | 结果 |
| --- | --- | --- |
| `tool`（对应设置里的 `auto` / `json_schema` / `json_object`） | `tools: [{ name: 'submit_result', description, input_schema: schema }]`，`tool_choice: { type: 'tool', name: 'submit_result' }` | 工具调用的 `input` 对象 |
| `off` | 不带工具，提示词追加 Schema 说明 | 文本 |

**降级**：结构化设为 `auto` 时，OpenAI 按 `json_schema → json_object → off`、Anthropic 按 `tool → off` 逐级尝试。只有返回 400 或 422 且错误内容匹配 `/response_format|json_schema|json_object|structured|tool/i` 时才降到下一级；成功的级别在本次运行内按「服务商 + 模型」缓存。设为具体级别时不降级。降级时进度行显示「服务商不支持结构化输出，改用 JSON 模式重试」。

### 5.4 流式解析

- 按 SSE 规则分帧：以空行分隔事件，取 `data:` 行，容忍任意位置切块和 `\r\n`。
- OpenAI：累加 `choices[0].delta.content`；`delta.reasoning_content` 不计入结果，只把进度显示为「思考中」；`[DONE]` 结束；帧内出现 `error` 对象时按错误处理；`finish_reason: 'length'` 视为截断。
- Anthropic：累加 `text_delta.text` 或 `input_json_delta.partial_json`；`error` 事件按错误处理；`message_delta.delta.stop_reason === 'max_tokens'` 视为截断。
- 进度事件最多每 250 ms 一次，文本如「DeepSeek · deepseek-chat 生成中，已接收 1,234 字」。
- 累计内容超过 4 MB 时中止并报错。
- 关闭流式时读取完整 JSON 响应，取 `choices[0].message.content` 或 `content[]` 中的 `tool_use.input` / `text`。

结果交给现有 `ai-event { type: 'result', data }`。`data` 为字符串或对象，由 `protocol.parseResult` 统一处理。

### 5.5 模型列表

- OpenAI 兼容：`GET {base}/models`，接受 `{ data: [...] }` 或 `{ models: [...] }`，每项取 `id`（无则取 `name`）。
- Anthropic：`GET {base}/v1/models?limit=1000`，按 `has_more` / `last_id` → `after_id` 翻页，最多 10 页。
- 结果去重、按字母排序，最多 2000 项，超时 20 秒。
- 合并规则（在对话框中完成）：已勾选的和手动添加的保留；新出现的默认不勾选；未勾选且不再出现在列表中的非手动模型移除。

### 5.6 测试连接

用当前草稿和所选模型（默认第一个已勾选的模型）发一次非流式请求「只回复 OK」，不带结构化参数；Anthropic 的 `max_tokens` 为 16。超时 30 秒。成功时返回耗时和回复的前 50 字。列表里没有任何模型时不发请求，提示「请先拉取或手动添加一个模型」。

### 5.7 错误分类

| 情况 | code | 提示 |
| --- | --- | --- |
| 401 / 403 | `auth` | API Key 无效或无权限，请在「AI 助手设置」中检查「<服务商>」 |
| 404 | `not-found` | 接口地址或模型名不存在，请检查 Base URL 和模型 |
| 429 | `rate-limit` | 请求过于频繁或额度不足 |
| 5xx | `server` | 服务商暂时不可用（HTTP <状态码>） |
| 连接失败 / DNS 失败 | `network` | 无法连接 <host>；本机地址提示「请确认本地模型服务已启动」 |
| 超时 / 取消 | `timeout` / `cancelled` | 沿用现有文案 |
| 截断 | `truncated` | 输出被截断，请在服务商高级设置中调大最大输出 token |
| 超过 4 MB | `too-large` | 响应过大，已中止 |
| 其他 | `agent` | 服务商返回的 `error.message`，截断到 300 字 |

日志只记录服务商名、模型、状态码和错误摘要，不记录 Key、请求头和提示词。

## 6. 运行生命周期（`ai-service.js`）

- 现有 `active` 改为通用结构 `{ id, finished, timer, cancel() }`。CLI 的 `cancel` 结束进程树；HTTP 的 `cancel` 调 `AbortController.abort()`。
- 忙碌、超时（`timeoutMs` 同时用于 CLI 和 HTTP）、取消、`finish` 只发一次结果，这些行为对两类 target 一致。
- CLI 分支只把原有代码整理进函数，行为不变。
- HTTP 分支不创建工作目录。
- `fetch` 通过 `options.fetch` 注入（测试用假实现，`main.js` 传入 `net.fetch`）；`safeStorage` 通过 `options.safeStorage` 注入。

## 7. 界面

### 7.1 AI 设置对话框（`#ai-settings-mask`）

入口：菜单「设置 → AI 助手…」和 AI 页签的「设置」链接。

- **左栏**：「常规」+ 服务商列表 +「添加服务商」按钮（点击后先选预设，再进入新服务商表单）。
- **常规页**：
  - 默认模型（与 AI 页签的下拉同源）。
  - 超时（秒，1–3600）。
  - 本机 Claude Code / Codex 探测结果，只读，附安装 / 登录提示。
  - `keyStorage` 为 `'session'` 时提示「系统不支持加密存储，API Key 只在本次运行有效」。
- **服务商页**：
  - 名称、协议、Base URL。
  - API Key：密码框，可切换显示；已保存时占位文字为「已保存（…abcd），留空保持不变」；附「清除」按钮。
  - 按钮：「拉取模型列表」「手动添加模型」「测试连接」。
  - 模型筛选框 + 勾选列表；手动添加的模型可删除。
  - 「高级」折叠区：temperature、最大输出 token（留空 = 服务商默认）、结构化输出（自动 / JSON Schema / JSON 模式 / 关闭）、流式输出开关、额外请求头（每行 `名称: 值`，提示「不要在此填写密钥」）。
  - 底部：「删除服务商」「保存」。
- **提示**：
  - Base URL 为 `http:` 且主机不是 `localhost` / `127.0.0.1` / `::1` 时提示「API Key 将以明文传输」，不阻止保存。
  - 预设要求 Key 而未填写时提示，不阻止保存。
- **未保存修改**：切换左栏项或关闭对话框时，若表单有改动，先询问是否放弃（经注入的 `host.confirm`）。
- 操作结果和错误显示在对话框内的 `.modal-msg` 中；网络请求进行中禁用对应按钮。
- Esc 关闭（同样检查未保存修改）；打开时焦点落在第一个输入框。
- 保存、删除服务商或修改默认模型后，通知 AI 页签刷新模型下拉。

### 7.2 服务商预设（`src/ai-presets.js`）

| 预设 | 协议 | Base URL | 需要 Key |
| --- | --- | --- | --- |
| OpenAI | openai | `https://api.openai.com/v1` | 是 |
| Anthropic | anthropic | `https://api.anthropic.com` | 是 |
| DeepSeek | openai | `https://api.deepseek.com` | 是 |
| 通义千问（DashScope） | openai | `https://dashscope.aliyuncs.com/compatible-mode/v1` | 是 |
| Kimi（Moonshot） | openai | `https://api.moonshot.cn/v1` | 是 |
| 智谱 GLM | openai | `https://open.bigmodel.cn/api/paas/v4` | 是 |
| 硅基流动 | openai | `https://api.siliconflow.cn/v1` | 是 |
| OpenRouter | openai | `https://openrouter.ai/api/v1` | 是 |
| Ollama（本地） | openai | `http://localhost:11434/v1` | 否 |
| LM Studio（本地） | openai | `http://localhost:1234/v1` | 否 |
| 自定义（OpenAI 兼容） | openai | 空 | 否 |
| 自定义（Anthropic 兼容） | anthropic | 空 | 否 |

预设只填名称、协议和 Base URL，不内置模型名。实现时按各服务商官方文档核对上表地址。

### 7.3 AI 页签

- 「Agent」下拉改为「模型」下拉，用 `<optgroup>` 分组：
  - 「本机 Agent」：Claude Code、Codex，不可用时置灰并附原因。
  - 每个服务商一组，只列出已勾选的模型。
- 没有任何可用项时，下拉显示「请在设置中添加模型服务商」，发送按钮禁用。
- 切换下拉即保存 `defaultTarget`（沿用现有行为）。
- 移除页签内的超时设置框，「设置」改为打开对话框。
- **新会话**按钮（`#ai-new-session`）：
  - 运行中禁用。
  - 有待确认预览时先走现有 `guard('新会话')`（应用 / 放弃 / 取消）。
  - 之后清空多轮历史、会话记录和待确认清单，回到 idle，状态栏提示「已开始新会话」。
- 进度行显示主进程推送的流式进度文本 + 已用秒数（现有格式）。
- `auth` 错误：CLI 沿用现有登录提示；服务商显示第 5.7 节文案。

### 7.4 隐私提示

改为「AI 助手会把所选元件的 HTML 和页面概要发送给所选 agent 或模型服务商处理」。详情补充：直连服务商时，内容按你填写的 Base URL 发送，并使用你提供的 API Key。仍只确认一次。

## 8. `ai-protocol.parseResult` 放宽

字符串结果先尝试直接 `JSON.parse`；失败时依次尝试：

1. 取第一个 ```json（或 ```）代码块的内容。
2. 取第一个 `{` 到最后一个 `}` 之间的文本。

都失败才报「输出不是有效的 JSON」。现有的一次自动重试机制不变。

## 9. 测试

离线（`npm test`）：

- `tests/verify-ai-providers.js`（新）：
  - Base URL 规范化；两种协议的请求地址、请求头、请求体（各结构化级别、`null` 参数不发送）。
  - SSE 在任意位置切块（含 `\r\n`）解析正确；`reasoning_content` 不计入结果。
  - 截断与流内错误；模型列表两种返回格式；Anthropic 翻页；错误分类表逐项覆盖。
- `tests/verify-ai-settings.js`（新）：
  - v1→v2 迁移；各校验规则；用假 `safeStorage` 加解密。
  - 加密不可用时 Key 只存在内存，且文件里没有明文；脱敏视图不含 Key；删除服务商时重置 `defaultTarget`；解密失败视为无 Key。
- `tests/verify-ai-service.js`（改）：
  - 用假 `fetch`（可控的流式 body）驱动服务商运行：结果、进度节流、取消触发 abort、超时、忙碌。
  - `auto` 降级链与缓存；`ai-fetch-models` / `ai-test-provider` 的 Key 取值顺序；CLI 用例改用 `target` 参数。
- `tests/verify-ai-panel.js`（改）：分组下拉与默认选中、无可用项时禁用发送、新会话（含待确认时的询问）、服务商 `auth` 提示。
- `tests/verify-ai-settings-dialog.js`（新，jsdom）：
  - 从预设新建；拉取模型后合并；筛选；手动添加与删除。
  - 只有改过 Key 时才发送 `apiKey`；清除 Key 发送 `null`。
  - 未保存修改的询问；http 明文提示；删除服务商。
- `tests/verify-ai-protocol.js`（改）：`parseResult` 的代码块与夹杂文字提取。
- `tests/verify-ai-editor-wiring.js`（改）：对话框挂载、菜单入口、保存后刷新面板。

Electron（`node tests/run-all.js live`）：

- `tests/electron/verify-ai-flow.js` 增加服务商场景：
  - 启动本地假 OpenAI 服务（node `http`，输出 SSE）。
  - 经 `pe.ai.saveProvider` 添加服务商，选中其模型并发送。
  - 走真实 `net.fetch` 完成预览与应用。
  - 再验证 401 时显示 Key 无效提示。
