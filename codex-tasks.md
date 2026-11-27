# proto-editor 优化任务（交给 Codex 执行）

用法：每次开一个 Codex 任务时，先粘贴「通用背景」，再粘贴一个「任务 N」。按编号顺序执行，任务 1 必须最先做。
函数名比行号可靠，行号只作参考，以实际代码为准。

---

## 通用背景（每个任务都附上）

```
你在维护一个 Electron 桌面工具「原型编辑器」（目录 proto-editor）：打开已有 HTML 原型，在画布上点选、拖拽、改文字/样式、插入组件，保存时把编辑写回原文件。

架构：
- main.js：主进程。菜单与快捷键（原生菜单 accelerator）、文件读写、保存前备份 .bak、预览文件写盘与兜底目录、最近打开、浏览器预览。
- preload.js：宿主窗口的 window.pe API。
- src/index.html + src/editor.js + src/*.js（component-library / layers-panel / color-controls / appearance-controls / component-properties / interaction-controls / context-menu / shortcuts）：宿主界面，左组件库、中画布、右属性面板。
- 画布是 <webview>，src/inject.js 作为 webview 的 preload 注入到原型页面，负责选中、拖拽、缩放手柄、吸附、辅助线、图层等；通过 ipcRenderer.sendToHost('pe-xxx', data, guestSession) 与宿主通信，宿主用 wv.send('pe-command', {cmd}) 下发命令。
- 编辑结果是「补丁」(patch) 数组，类型有 text / style / attr / options / insert / delete / reorder / reorder-edge / interaction / batch。src/runtime.js 是重放运行时：保存时它和补丁一起注入到原 HTML 的 </body> 前，原型打开时重放补丁；重复保存会先剥离旧注入块。
- 元素定位靠 makeSelector（inject.js）：优先 data-pe-insert / id，否则 nth-child 路径。

运行与测试：
- 本机全局设置了 ELECTRON_RUN_AS_NODE=1，直接 npm start 会让 Electron 当成 Node 启动并崩溃。启动用「启动编辑器.bat」，或先清除该变量再加 --no-sandbox。
- 根目录（或 tests/，若任务 1 已完成）有大量 verify-*.js 自动化检查脚本。

硬性约束：
1. 向后兼容：已经用旧版本保存过的原型（文件里带旧格式补丁和旧运行时）必须仍能正确打开、重放、再次保存。改补丁格式时，runtime.js 和 inject.js 都要能处理旧格式。
2. 不改写原型自身的业务脚本；仅编辑器用的状态（图层别名、分组、辅助线等）不写进 HTML。
3. 保持原生 JS、现有代码风格（var / IIFE），不引入框架和打包工具，不加不必要的依赖。
4. 界面文案用简体中文；本次新增或修改的代码写简体中文注释。
5. 改动最小化，只做本任务范围内的事，不顺手重构无关代码。
6. 完成后：跑全部已有检查脚本并保证通过；为新功能补充 verify 脚本；同步更新 README.md 对应章节；单独一个 git commit，说明改了什么。
7. 汇报时如实列出未完成、未验证或有风险的部分。
```

---

## 任务 1：工程基础（git + 测试整理）

```
目标：给项目建立版本控制和统一的测试入口，作为后续所有任务的安全网。

1. git init，添加 .gitignore：node_modules/、dist/、.tmp/、.verify/ 中的临时产物、.npm-cache/、.electron-cache/、editor.log、recent-files.json、exports/、dsh-image-gen/、.shortcut-baseline/（这是旧的手工基线拷贝，确认无引用后可删除或忽略）。做第一次提交。
2. 根目录有 60 多个 verify-*.js，package.json 只登记了 3 个。把它们移到 tests/ 目录，修正其中对 main.js、src/、.verify/assert.js 等的相对路径引用。
3. 区分两类测试：纯 Node/jsdom 即可运行的，和需要真实启动 Electron 的（文件名含 live、electron 或实际 spawn electron 的）。
4. 新增 tests/run-all.js：顺序运行一类测试，汇总通过/失败数，任一失败则退出码非 0。package.json 加 "test"（离线测试）和 "test:live"（需要 Electron 的测试，记得在子进程环境里删掉 ELECTRON_RUN_AS_NODE）。
5. 验收：npm test 全部通过；README 增加「测试」一节说明两条命令。
```

---

## 任务 2：画板尺寸与视觉缩放

```
问题：
- webview 在 src/editor.css 里是 width:100%/height:100%，原型的 CSS 视口宽度 = 窗口宽 − 左栏 − 右栏（窗口 1200 宽时只有约 700px）。收起组件库、改变窗口大小都会让响应式原型重排。
- 缩放在 editor.js 的 applyZoom 里用 wv.setZoomFactor(state.zoom)。这是浏览器式缩放，会改变 CSS 视口：缩到 50% 时页面按两倍宽度重新布局。
- 结果是在编辑器里摆好的位置，到真实浏览器（如 1920 宽）里可能错位。

要求：
1. 增加「画板尺寸」：预设 1920×1080、1440×900、1366×768、768×1024（平板）、375×812（手机），外加自定义宽高，以及保留现状的「适应窗口（自由尺寸）」选项。入口放在画布工具栏。
2. 固定画板时，webview 元素的像素尺寸 = 设计宽高 × 缩放比，同时 setZoomFactor(缩放比)，使原型内 window.innerWidth 始终等于设计宽，缩放只改变显示大小，不再重排。画板外是画布底色，可平移。
3. 增加「适应窗口」缩放（按画板完整放进可视区计算缩放比）。缩放范围从 50%–200% 放宽到 25%–400%；Ctrl+滚轮（inject.js 转发 pe-zoom）和工具栏按钮都要生效；「100%」按钮仍是复位缩放与平移。
4. 平移目前通过 stage 的 left/top 实现（注释说明了 webview 在容器 transform 下合成有问题，不要改回 transform）。改尺寸后平移、右键菜单定位（contextMenu.show(d, wv, state.zoom)）、辅助线、标尺、吸附在各缩放比下都要坐标正确。
5. 画板设置按原型路径记住（参考辅助线 guideKey 的 localStorage 方式），切换原型时恢复。
6. 验收：在 375 与 1920 两种画板下打开同一个响应式原型，切换缩放 25%/100%/400%，页面不重排、选中框与手柄对齐元素；补 verify 脚本断言缩放前后 guest 页面 innerWidth 不变。
```

---

## 任务 3：位移改用 CSS translate 属性 + 面板显示 X/Y

```
问题 A：拖动、方向键微调、对齐、等距分布、复制粘贴偏移，都在写 `transform: translate(...) <计算后的matrix>` 并加 !important。相关函数在 inject.js：movedTransform、startDrag/onDragEnd、nudgeSelection、alignSelected、layoutSelected、duplicateSelected、pasteSelection。baseTransform 取的是 getComputedStyle 的 transform，会把动画/hover 的瞬时状态烘焙进去，并用 !important 永久覆盖原型自带的 transform 动效（hover 上浮、弹窗滑入等）。

问题 B：属性面板的「左移/上移」读写的是内联 left/top（inject.js select() 里 css.left = el.style.left；editor.js applyPosition），和拖动写的 transform 不是一回事。拖完面板数值不变；对 position:static 的元素填 left/top 没有任何效果。

要求：
1. 新的位移统一写独立 CSS 属性 `translate`（与 transform 叠加，不覆盖），不再加 !important（若测试证明原型样式优先级会压过内联样式，再针对 translate 单独加，并写注释说明原因）。新位移 = 元素已有的内联 translate + 本次增量；仍需用 viewportToParentMatrix 把视口位移换算到父坐标系。
2. resize 时西/北手柄的位置补偿同样改用 translate。
3. 兼容：旧补丁里的 transform 位移必须照常重放；对一个已有旧 transform 位移补丁的元素再拖动时，不能出现位置跳变（可在首次新拖动时把旧位移迁移为 translate，并写成新补丁）。
4. 面板改为「X / Y」：显示元素相对其 offsetParent（或画板）的渲染位置（getBoundingClientRect 换算，考虑缩放）。修改 X/Y 时换算成 translate 增量，和拖动走同一条补丁路径。宽高保持现状；对 display:inline 等宽高无效的元素给出提示。
5. 验收：对一个带 CSS hover transform 动画的按钮，拖动保存后在浏览器里 hover 动画仍然有效；拖动后面板 X/Y 实时更新，修改 X/Y 与拖动结果一致；旧格式补丁的样例文件重放位置不变。补 verify 脚本覆盖这三点。
```

---

## 任务 4：撤销/重做不再整页重载 + 微调合并 + 补丁压缩

```
问题：
- editor.js 的 doUndo / doRedo / replayFrom 都调用 loadPreview() 重新加载整个 webview 并重放所有补丁：大文件会闪烁；交互模式里打开的弹窗、切换的标签页、滚动位置、当前选中全部丢失。
- inject.js 的 nudgeSelection 每按一次方向键就 emit 一条补丁，形成一步撤销；按 20 下要撤销 20 次，保存后 HTML 里也堆 20 条。

要求（分两阶段，都要完成）：
阶段 1（兜底）：任何仍需重载的场景，重载完成后恢复原型的滚动位置（window 和主要滚动容器），并按选择器重新选中之前选中的元件（多选也恢复）。
阶段 2（就地撤销）：
1. inject.js 在应用每条补丁前记录逆操作数据：style 记各属性旧的内联值与优先级；text 记旧的直接文本节点；attr/options 记旧值；insert 记插入的节点；delete 记被隐藏前的 display；reorder/reorder-edge 记旧顺序；batch 递归。
2. 撤销/重做时，宿主向 webview 发命令就地回滚或重新应用这一步，不重载。逆操作数据只保存在编辑会话内存里，保存到 HTML 前必须剥离（不能写进文件）。
3. 无法就地处理的情况（逆数据缺失、目标节点已被原型脚本重绘替换等）回退到阶段 1 的重载方式，并在状态栏说明。
4. 宿主的补丁栈（state.patches/undo/redo）仍是唯一事实来源；就地撤销后要用 syncRuntimePatches 同步运行时的补丁列表。
微调合并：同一选区连续方向键微调，若间隔小于 500ms，合并为同一条补丁、同一步撤销。可复用 editor.js 里 pe-patch 处理对 liveGroup 的合并逻辑。
保存时压缩：保存前对补丁做无损压缩，例如同一选择器的连续 style 补丁，在中间没有影响该元素的结构性补丁（insert/delete/reorder）时合并为一条。压缩前后的重放结果必须一致。
验收：交互模式打开弹窗后回到编辑模式修改弹窗内文字，撤销/重做都不关闭弹窗、不闪烁；连续按方向键 10 次只产生 1 步撤销；保存后补丁数量减少，且重新打开的结果与保存前画布一致。补 verify 脚本。
```

---

## 任务 5：选择层级、原位改字、缩放手柄、临时平移

```
1. 选择层级（inject.js onClickCapture 现在直接 select(e.target)，总选中最深的元素，嵌套深的容器很难选）：
   - 属性面板顶部（目前显示原始选择器的 #sel-tag）改为面包屑：祖先链逐级可点击选中，最多显示最近 5 级，超出折叠。
   - 快捷键：Esc 选中父级（注意 main.js 菜单里 Esc 绑定了 cancel-place：放置中时取消放置，否则选父级；文字编辑中时取消编辑）；Enter 选中第一个可选子元素。
   - 可读名称：用「图层别名（layers-panel 的 alias）> 标签名 + 第一个 class / id > 文本片段」代替 body > div:nth-child(3)… 这种原始选择器；原始选择器放在 title 悬浮提示里。
2. 原位改字（inject.js openEditBox 现在弹出一个 textarea）：
   - 元素只含文本节点时，双击进入 contentEditable 原位编辑：Enter 提交，Shift+Enter 换行，Esc 取消，失焦提交。只取纯文本，生成与现在相同的 text 补丁（复用 setDirectText 的语义），禁止把 HTML 写进去。
   - 元素含子元素等复杂结构时，保留现有弹框方式。
3. 缩放手柄（inject.js onDragMove 的 resize 分支）：Shift 保持宽高比；Alt 以中心为基准缩放；缩放时边缘也参与吸附（复用 calculateSnap / drawSnapGuides）；拖动和缩放时在选中框旁显示「宽 × 高」标签。
4. 悬停与测距：悬停元素时显示「标签名 · 宽×高」小标签；有选中元素时按住 Alt 悬停另一个元素，显示两者上下左右间距（可复用 renderLayoutDistance 的绘制方式）。
5. 临时平移：编辑模式下按住空格拖动、或按住鼠标中键拖动，临时平移画布，松开回到原模式。焦点在 webview 里时按键先到 guest 页面，需要像 pe-zoom 一样由 inject.js 把空格按下/抬起转发给宿主；交互模式、文字编辑中、焦点在输入框时不得拦截空格。
6. 验收：三层嵌套卡片可用 Esc 逐级选到外层；双击纯文本标题原位改字后保存重放正确；Shift 缩放保持比例；空格拖动平移后松开可继续编辑。补 verify 脚本。
```

---

## 任务 6：统一组件放置方式

```
问题：两种放置方式行为不一致。
- 点选组件再点画布（inject.js placeAt）：作为被点元素的最后一个子节点追加，位置不在点击处，也没有 data-pe-insert 稳定标识。
- 从组件库拖入（inject.js onComponentDrop）：一律绝对定位挂到 body，所在容器滚动或移动时不跟随。

要求：
1. 两种方式统一为「放进鼠标下方的容器」：用 elementFromPoint 找目标，跳过编辑器自身的覆盖层，跳过不能有子元素的元素（input、img、br、hr、select、textarea 等，改用其父元素）。
2. 默认「跟随布局」：根据鼠标相对目标容器子元素的位置计算插入索引（按容器主轴方向判断前后），拖动/悬停时显示插入指示线。
3. 提供「自由定位」选项（组件库顶部开关，记住选择）：容器本身已定位（非 static）时，在容器内绝对定位到鼠标处；容器是 static 时不要修改容器的 position（会改变原型布局），回退到最近的已定位祖先或 body，并在状态栏说明。
4. 所有插入的节点都带 data-pe-insert 唯一 id，insert 补丁的 parentSelector/index 与新逻辑一致，runtime.js 重放后位置正确。
5. 兼容旧的 insert 补丁。
6. 验收：在 flex 横向列表的两项之间拖入按钮，插入到这两项之间；自由定位放入已定位卡片后，移动卡片时组件跟随；保存重新打开位置不变。补 verify 脚本。
```

---

## 任务 7：界面布局整理

```
1. 属性面板（src/index.html 的 .inspector）：
   - 字段已经实时预览，去掉冗余按钮：btn-apply-style、btn-apply-text、btn-apply-font、btn-apply-background。先全局搜索这些 id，确认 verify 脚本和其他模块里的引用，同步修改；输入非法时就地提示。
   - 分成「设计」「交互」两个页签：交互页签放点击交互；设计页签内按「位置与大小 / 对齐 / 文字 / 字体 / 背景 / 外观 / 层级」分组，可折叠，折叠状态记住。
   - 对齐与分布改为图标按钮（保留 data-pe-align / data-pe-layout 属性和 title 提示），一行排完，去掉两段长说明（改成 title）。
   - 数字输入框支持按住标签左右拖动调值，上下键 ±1、Shift+上下键 ±10。
2. 「辅助线与吸附」是视图设置不是元件属性，从属性面板移到画布工具栏，做成图标开关和一个下拉（显示辅助线、对齐吸附、网格、标尺、距离提示、添加横/纵线、清空）。保留原有元素 id，editor.js 的逻辑无需重写。
3. 左栏顶部改为「组件 | 图层」页签，图层面板（#layers-panel）不再折叠在组件库里。收起左栏（Ctrl+B）的行为不变。
4. 反馈：
   - 新增轻量 toast（右下角，自动消失，错误需手动关闭）。保存成功/失败、补丁目标失效、另存/改存位置、打开失败等重要结果同时用 toast 提示；setStatus 保留。
   - F1（editor.js actions.help）改为打开「快捷键速查」弹窗，分组列出当前生效的快捷键和鼠标手势，不再把所有内容塞进状态栏。
5. 窗口宽 1200 时界面不溢出、不出现横向滚动条。
6. 验收：更新受影响的 verify 脚本；截图对比改动前后（可存到 .tmp/），汇报里附上截图路径。
```

---

## 任务 8：修改记录面板

```
现状：状态栏只显示「补丁 N · 可撤销 N · 可重做 N」。每条补丁有 hint 字段（元件简述）；runtime.js 提供 window.__PE_INSPECT_PATCHES__ 检查失效/多重匹配，目前只在保存前调用（editor.js confirmPatchTargets）。

要求：
1. 新增「修改记录」面板（放在左栏页签或右栏页签，与任务 7 的布局一致）：按时间列出每条补丁，显示类型中文名 + hint + 摘要（例如「样式 · 提交按钮 · 宽度 120px」），batch 可展开。
2. 点击一条：在画布选中并滚动到对应元件（复用 layer-select 命令）。
3. 单独删除某条修改：生成新的补丁数组，并作为一步可撤销操作入栈；就地应用或重载由任务 4 的机制决定。删除会影响后续补丁（例如删掉插入，后面针对该插入节点的样式补丁会失效）时，先提示受影响的条数，确认后再删。
4. 失效标记：打开、撤销/重做、补丁变化后（防抖）调用 __PE_INSPECT_PATCHES__，把失效或多重匹配的条目标红，并说明原因。
5. 状态栏的补丁计数改为「N 处修改」，点击可打开面板。
6. 验收：verify 脚本覆盖定位、删除单条后撤销恢复、失效标红。
```

---

## 任务 9：导出固化 HTML + 多页面原型

```
A. 导出固化 HTML（文件菜单「导出静态 HTML…」）：
1. 把补丁真正应用到原始 HTML 标记上，输出不带编辑器运行时、不带注入块的干净文件，用于交付给开发。
2. 不能序列化原型脚本运行后生成的 DOM（否则脚本再次运行会重复渲染）。建议在主进程用隐藏窗口、禁用原型脚本加载干净的原始 HTML，在其中应用补丁后序列化；若补丁目标是脚本动态生成的节点、在静态标记里找不到，就列出这些补丁，让用户选择「跳过」或「这部分保留运行时」。
3. 输出前清理编辑器痕迹：pe-hover、pe-multi-selected 等 class，data-pe-edit-mode，#pe-overlay / #pe-editbox / 辅助线等节点。是否保留 data-pe-insert 做成选项。
4. 另加「移除编辑器修改，还原原文件」：剥离注入块写回（先备份 .bak，走现有保存的冲突检测）。

B. 多页面原型：
1. 左栏增加「页面」列表：列出当前原型同目录下的 .html 文件，排除 .pe-preview-* 临时文件和 .bak。点击切换走 doOpen 的现有流程（有未保存修改时先确认）。主进程需要新增按路径打开的 IPC，并校验路径必须在当前原型目录内。
2. 交互「打开链接/跳转页面」的地址输入框增加下拉：列出同目录页面，选中后填入相对路径。
3. 验收：含 3 个页面的目录可以互相切换；跳转下拉生成的相对路径在浏览器预览中能跳转成功；导出的静态文件在浏览器打开后与编辑器画布一致，且不含任何 pe- 运行时代码。补 verify 脚本。
```

---

## 任务 10：交互能力增强

```
现状：每个元件只能配一条点击动作（打开链接 / 显示 / 隐藏 / 修改文字）。相关代码：src/interaction-controls.js（面板）、inject.js 的 readInteraction / applyInteraction 命令、runtime.js 的 document click 处理和 interaction 补丁、safeLink 链接校验。

要求：
1. 数据结构升级为：一个元件可有多条交互，每条 = 触发方式（点击 / 鼠标移入 / 鼠标移出）+ 一组顺序执行的动作。动作类型：打开链接、显示、隐藏、切换显隐、修改文字、延时（毫秒）、打开/关闭弹窗组件（组件库里的弹窗）。
2. 旧的单动作 interaction 补丁必须继续生效，在面板里显示为一条「点击」交互；再次编辑后按新格式保存。
3. 面板支持添加、删除、上下排序交互和动作；目标元件仍可画布选择或填写选择器；链接继续走 safeLink 白名单（相对路径、锚点、http/https）。
4. 交互模式与 runtime 的重放逻辑一致；resetInteractionState / restoreInteractionState 能正确复位多动作产生的状态。
5. 验收：「点击按钮 → 显示提示 → 延时 1500ms → 隐藏提示」在编辑器交互模式和浏览器预览中表现一致；旧格式样例文件行为不变。补 verify 脚本。
```

---

## 任务 11：自定义组件 + 崩溃恢复

```
A. 自定义组件：
1. 右键菜单和属性面板增加「存为组件」：保存选中元素的 outerHTML（去掉 pe- 相关 class 和属性），可命名、选择分类。注意：依赖原型 class 样式的组件放到别的原型里会丢样式，面板上要提示「样式来自当前原型」。
2. 存储放在用户数据目录的 components.json，兜底顺序与 shortcuts.json 一致（参考 main.js 的写入兜底逻辑），新增对应 IPC 和 preload API。
3. 组件库（src/component-library.js）新增「我的组件」分类，支持搜索、重命名、删除、拖入画布（走任务 6 的放置逻辑）。
4. 主题色：内置组件颜色写死为 #2f6fed。打开原型后由 inject.js 读取原型的 CSS 自定义属性（如 --primary、--color-primary 等常见命名）或主按钮颜色推断主色；组件库顶部提供「使用原型主色」开关，开启时插入的内置组件把 #2f6fed 系列颜色替换为推断出的主色。

B. 崩溃恢复：
1. 有未保存修改时，每 10 秒把 { path, revision, patches, savedAt } 写到用户数据目录 recovery/ 下（文件名用路径哈希），写失败时静默跳过并记录到 editor.log。
2. 保存成功、选择「不保存」放弃修改、正常关闭时删除对应恢复文件。
3. 打开原型时若存在该路径的恢复文件：revision 与磁盘一致时询问「恢复上次未保存的 N 处修改？」；不一致时说明原文件已变化，提供「仍然恢复」「丢弃」选项。
4. 验收：编辑后强制结束进程，再打开同一原型，可恢复全部修改；保存后不再出现恢复提示。补 verify 脚本。
```

---

## 任务 12：升级 Electron

```
现状：package.json 中 electron 为 ^30.5.1，已停止安全更新；而本工具会在 webview 里执行任意原型脚本。.electron-cache 里已有 v45 的试探包。

要求：
1. 升级到当前最新稳定版 Electron，并同步检查 electron-builder 兼容性（package.json 的 electronDist、electronFuses、nsis 配置）。
2. 重点回归：webview 的 preload 属性设置时机（editor.js 有注释说明必须在插入 DOM 前设置）、ipc sendToHost、setZoomFactor、executeJavaScript、菜单 accelerator 在焦点位于 webview 内时仍生效、拖放 dataTransfer、吸色（EyeDropper）、窗口关闭前的未保存确认、预览会话授权（register-preview-session）。
3. 检查 Electron 各版本的破坏性变更说明，逐条确认与本项目相关的项。
4. 保持 contextIsolation: true、nodeIntegration: false；顺带检查 webview 的 webPreferences 是否可以进一步收紧。
5. 验收：npm test 和 npm run test:live 全部通过；npm run dist:win 能打出安装包，安装后能打开、编辑、保存一个原型；README 的运行说明按需更新。
```

---

## 任务 13：代码拆分（不改行为）

```
现状：src/editor.js 和 src/inject.js 都是 1500 行以上的单个 IIFE；宿主与注入层之间的消息（'pe-xxx' 通道名和 cmd 名称）以字符串形式散落在两边。

要求：
1. 纯重构，不改变任何行为和界面。
2. editor.js 按职责拆分为若干文件：预览与会话、打开/刷新/保存、补丁栈与撤销、属性面板、模式与缩放平移、快捷键设置窗口、浏览器预览。沿用现有 window.PExxx 模块挂载方式，在 index.html 中按依赖顺序引入。
3. inject.js 拆分为选择、拖拽与缩放、吸附与辅助线、图层、文字编辑、命令分发等模块。先确认 webview preload 的运行环境能否 require 本地文件；不能的话，用构建前拼接脚本或其他不引入打包工具的方式实现，并说明取舍。
4. 把所有通道名和命令名集中到一个协议常量文件，两端共用；顺便列出现在未被使用的命令。
5. 验收：全部测试通过；拆分前后各手动走一遍「打开 → 选中 → 拖动 → 改字 → 撤销 → 保存 → 重新打开」，结果一致。
```
