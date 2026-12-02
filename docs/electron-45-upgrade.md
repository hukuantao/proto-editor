# Electron 30 到 45 的兼容性检查

检查依据为 Electron 45.5.0 发布版的 [Breaking Changes](https://github.com/electron/electron/blob/v45.5.0/docs/breaking-changes.md)，范围为 31 至 45 的每个主版本。本表区分编辑器源码直接使用的能力与原型页面可能自行使用的浏览器能力，不能推断所有第三方原型均兼容新版 Chromium。

| 版本 | 与本项目有关的变化及检查 |
| --- | --- |
| 31 | WebSQL 被移除。编辑器自身不调用 WebSQL，依赖它的旧原型可能无法运行；跨源 iframe 的权限策略变化也可能影响原型自身的嵌入内容。 |
| 32 | `File.path` 被移除，组件拖放使用 `DataTransfer` 字符串，不依赖该属性；自行使用 `File.path` 的原型需调整。Electron 还会清理用户数据目录中的旧 `databases` 目录，可能影响旧原型的 WebSQL 数据。旧 WebContents 历史导航接口弃用，本项目不调用。 |
| 33 | 已分离的 frame 获取语义变化，预览授权必须校验当前主帧和 URL；本地 HTML 使用 `file:`，不依赖自定义协议。原生模块需 C++20，本项目应用代码无原生模块。 |
| 34 | Windows 全屏时菜单栏隐藏；编辑器没有全屏入口，但原型自身的全屏行为需实际验证。 |
| 35 | Linux 文件对话框的 `defaultPath`、WebRequest 过滤和部分 Session API 有变化。静态导出的请求拦截未依赖旧过滤行为；本项目未调用被弃用的 Session preload 接口。 |
| 36 | `app.commandLine` 参数处理和部分打印、Session API 变化；编辑器没有依赖这些被移除或弃用的接口。 |
| 37 | WebUSB/WebSerial 阻止列表及 Utility Process 行为变化；编辑器未使用这些接口，使用硬件 API 的原型需自行验证。 |
| 38 | Linux 平台环境变量、`plugin-crashed` 与 frame routing API 变化；编辑器未使用被移除接口。 |
| 39 | `window.open` 弹窗默认可调整大小；编辑器禁用 guest 弹窗，普通同窗口导航维持现有行为。桌面音频采集与离屏绘制变化不涉及编辑器。 |
| 40 | 渲染进程访问 Electron clipboard 弃用；编辑器使用自己的画布剪贴板，不调用该 API。 |
| 41 | PDF WebContents 和 Cookie 事件变化；编辑器没有依赖这些行为。 |
| 42 | Electron npm 包不再通过自身 postinstall 自动下载二进制。本项目通过 `install-electron` 在安装依赖后准备二进制，保留 `electronDist` 指向的目录；离线安装需要预先准备对应缓存。 |
| 43 | 未指定 `defaultPath` 的文件对话框默认目录变为下载目录；打开原型和选择浏览器的初始目录可能因此变化。 |
| 44 | Windows ia32 不再支持；本项目 NSIS 目标为 x64。renderer 的 Electron clipboard 模块已移除，编辑器不调用。 |
| 45 | 沙箱 preload 不再提供 `events`、`timers`、`url` 的 Node 垫片及 `Buffer` 等全局变量；宿主和 guest preload 只 `require('electron')`，使用 Web API 和 `ipcRenderer.on`。子帧 worker 的 Node 权限、存储访问、显示捕获、ASAR 文件描述符及子窗口隔离规则也有变化，本项目不依赖这些接口，但原型自身相关功能应单独验证。 |

其余列在上述版本官方说明中的打印、系统托盘、macOS 权限、离屏渲染和弃用 API，经项目源码检索没有直接调用。原型文件的脚本由用户提供，不在该结论范围内。

打包配置保留 Windows x64 NSIS 的 `oneClick: false`、可选择安装目录以及中文安装语言；`electronDist` 指向已准备的 Electron 目录，`electronFuses.runAsNode` 保持关闭。编译前需使用项目锁文件安装依赖，并在目标环境中验证安装包与业务原型。
