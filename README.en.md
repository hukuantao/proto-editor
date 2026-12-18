# High-Fidelity Prototype Visual Editor

An Electron desktop tool that opens existing HTML prototypes so you can select, drag, edit text, delete, reorder and drop in components directly on the page, save back over the original file, and preserve the prototype's own interactions as much as possible. It includes an AI assistant that can modify the selected element in natural language.

[简体中文](README.md) | English

![Editor main window](docs/screenshots/editor-overview.png)

> The screenshots use the sample prototype "Cloud Workspace" and are captured from the real running application.

## Table of Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [How It Works (why edits stick and nothing is lost)](#how-it-works-why-edits-stick-and-nothing-is-lost)
- [Running](#running)
- [Usage](#usage)
  - [Layers, groups and layout](#layers-groups-and-layout)
  - [Components and click interactions](#components-and-click-interactions)
- [Menus and Shortcuts](#menus-and-shortcuts)
  - [Shortcut settings](#shortcut-settings)
  - [Canvas mouse gestures (defaults)](#canvas-mouse-gestures-defaults)
  - [Recent files and unsaved reminders](#recent-files-and-unsaved-reminders)
- [Change History](#change-history)
- [Static Export and Multi-Page](#static-export-and-multi-page)
- [Element Interactions](#element-interactions)
- [Custom Components and Primary Color](#custom-components-and-primary-color)
- [Crash Recovery](#crash-recovery)
- [AI Assistant](#ai-assistant)
- [Testing](#testing)
- [Building](#building)
- [Caveats](#caveats)
- [What Happens When the Directory Is Not Writable](#what-happens-when-the-directory-is-not-writable)
- [Project Structure](#project-structure)

## Features

- **Open and edit**: open an `.html` prototype directly; saved editor patches are detected automatically so you can continue where you left off.
- **Point-and-click editing**: click to select, double-click to edit text, drag to move, drag handles to resize; supports multi-select, marquee selection, alignment, equal spacing, equal width/height, copy/paste, delete and z-order changes.
- **Keeps prototype scripts intact**: edits are recorded as patches (patch data injected before `</body>` of the original HTML) and replayed by a runtime after DOM changes; the prototype's own business scripts are not rewritten.
- **Full interaction configuration**: configure click, mouse-enter or mouse-leave interactions and run actions in order: open link, show, hide, toggle visibility, change text, delay, open/close dialog components.
- **Component library**: built-in shapes, form controls, tables, pagination, date pickers, switches, trees, tabs, dialogs, menus, search bars and more; drag them onto the canvas or click to place.
- **Custom components and primary color**: save elements from a prototype as custom components, and let newly inserted built-in components use the primary color inferred from the prototype.
- **AI assistant**: call a locally installed and logged-in Claude Code or Codex, or connect directly to OpenAI-compatible / Anthropic providers, to modify the selected element's text, styles, attributes, visibility and interactions in natural language.
- **Change history and undo**: all changes are recorded in order; jump to elements, remove individual entries, undo/redo; recover unsaved edits after a crash.
- **Multi-page and static export**: switch between HTML files in the same directory and export static HTML that does not depend on scripts.
- **Customizable shortcuts**: record, change, clear and reset shortcuts in settings; changes take effect immediately and persist.
- **Cross-platform**: based on Electron 45.5.0; Windows launchers and installer build commands are provided.

## Screenshots

### Editor and properties panel

After opening a prototype: the component library and Layers/History/Pages tabs on the left, the canvas in the middle, and the Design/Interaction/AI inspector on the right.

![Editor and properties panel](docs/screenshots/editor-overview.png)

### Interaction configuration

Select an element and configure triggers and actions in the Interaction tab on the right, for example clicking the "New task" button to show the chart card.

![Interaction configuration](docs/screenshots/editor-interaction.png)

### AI assistant

Describe changes in natural language in the AI tab; choose the model provider, context scope and quick commands, and attach images.

![AI assistant](docs/screenshots/editor-ai.png)

### Change history

The Change History tab in the left sidebar lists edits to the current prototype in order; click an entry to locate the element, and red marks flag invalid or conflicting entries.

![Change history](docs/screenshots/editor-history.png)

### Empty canvas welcome page

When no prototype is open, the welcome page lets you open an existing prototype or start from the sample prototype.

![Empty canvas welcome page](docs/screenshots/editor-empty.png)

## How It Works (why edits stick and nothing is lost)

Existing prototypes may re-render the page from scripts. This tool records edits as **patches** and tries to replay them while the prototype runs, instead of rewriting the prototype's own business scripts:

- On save, a marker block is injected before `</body>` of the original HTML: patch data plus the replay runtime.
- The runtime replays patches after DOM changes; affected nodes are also restored when they are re-rendered in the editing preview. If the target element disappears, the selector is not unique, or the structure changes substantially, manual checking may still be needed.
- Saving repeatedly first strips the old injected block, so patches never pile up.

Patches cover text, styles, attributes, insertions, deletions, ordering, interactions and batch operations. A single multi-element move, alignment or batch style change counts as one undo step.

## Running

Node.js 22.12 or later is required. Installing dependencies prepares the Electron binary automatically; the first install needs access to the Electron download source, and offline installs need the appropriate cache prepared in advance.

```powershell
npm install
npm start
```

`npm start` and `启动编辑器.bat` on Windows share the same launcher, which clears `ELECTRON_RUN_AS_NODE` and enables the sandbox by default. If the project is on a restricted drive letter, the launcher copies the runtime for the current Electron version to `%LOCALAPPDATA%` before starting, avoiding Electron exiting with `0x80000003` on the F drive. The first copy needs a few hundred MB of disk space and some time. `诊断启动.bat` keeps the console window visible with startup messages. Test entry points also enable the sandbox by default.

Only for troubleshooting, explicitly setting `PE_UNSAFE_NO_SANDBOX=1` makes the launcher and Electron tests pass `--no-sandbox`. This disables the process sandbox; use the default mode when running untrusted prototypes.

Windows installers are built with `npm run dist:win`. The project uses Electron 45.5.0 and electron-builder 26.18.1; see [Electron upgrade checks](docs/electron-45-upgrade.md) for version-by-version compatibility checks.

## Usage

1. Click "打开原型" (Open prototype) in the top toolbar or on the empty canvas and choose the target `.html` file (patches previously saved in the file are detected automatically so you can keep editing). The canvas top shows the file name; the dot next to it means there are unsaved changes.
2. On the prototype canvas:
   - **Single click** selects an element (a blue selection box with 8 handles appears).
   - **Double-click a plain-text element** to edit text in place: Enter commits, Shift+Enter inserts a new line, Esc cancels. Content containing child elements uses the text editing box, and form controls use their dedicated inspector fields.
   - **Drag the element body** to move it, drag corner or edge handles to resize, hold Shift to keep the aspect ratio and Alt to scale from the center; snapping is available while dragging and resizing.
   - Use the breadcrumb at the top of the inspector to select ancestors; Esc selects the parent, Enter selects the first selectable child. Hovering shows dimensions; hold Alt to see distances to the selected element.
   - In edit mode, hold Space and drag, or drag with the middle mouse button, to temporarily pan the canvas.
   - **Shift + click** adds or removes a selection, or **Shift + drag** marquee-selects; multi-selections can be moved together, deleted, aligned and restyled.
   - **Delete / Backspace** deletes selected elements; the context menu offers copy, paste, z-order, copy style and delete.
   - The inspector on the right has Design and Interaction tabs; Design groups are collapsible and remember their state. Valid edits preview immediately; numeric values can be adjusted with arrow keys (hold Shift for steps of 10) or by dragging the field label. X / Y show the element's rendered position relative to its positioned parent. Plain inline elements do not support translation, and their width/height settings may not take effect; SVG inner elements and 3D transforms that cannot be safely converted do not support translation.
   - The component library on the left supports category search, dragging onto the canvas, or click-to-place. By default a component is inserted in layout order into the container under the cursor; the "自由定位" (free positioning) switch places it in a positioned container instead. Static containers fall back to the nearest positioned ancestor or the page.
3. **Undo / Redo** (Ctrl+Z / Ctrl+Y) operate on the current canvas first and keep the prototype's interaction state. Consecutive arrow-key nudges on the same selection within 500 ms merge into one step; if a prototype re-render makes an operation unsafe to roll back, the editor prompts and reloads, trying to restore the scroll position and selection. Saving conservatively merges adjacent same-property style patches.
4. Zoom with ± in the canvas toolbar, or switch mouse modes with **Edit / Pan / Interact**:
   - Choose a preset size in "画板" (Artboard) or enter custom width/height; settings are saved locally per prototype path. "适应窗口（自由尺寸）" (Fit window, free size) follows the available canvas space.
   - A fixed artboard can be zoomed to the visible area with "适应窗口", from 25% to 400%. If the artboard is still larger than the viewport at 25%, pan to inspect it.
   - **Edit**: the mouse selects elements, drags them and resizes them with handles.
   - **Pan**: drag the canvas itself (the prototype page does not scroll).
   - **Interact**: test buttons, navigation and inputs in the prototype; editing selection and dragging no longer take over the page (Ctrl+I toggles). Newly added click interactions execute their configured actions.
   - Switching back to Edit leaves the canvas where it is; click "100%" to reset zoom and canvas position.
5. Click `‹` in the canvas toolbar or the component library title bar to collapse the library and click again to expand it (Ctrl+B); the inspector can likewise be collapsed from the right end of the canvas toolbar or the `›` in its title bar (Ctrl+Alt+B). Drag the right edge of the component library or the left edge of the inspector to resize (library 180–480 px, inspector 240–560 px); focus an edge and use ←/→ to fine-tune, double-click an edge to restore the default width; adjusted widths persist across restarts.
6. To **test prototype buttons** directly, switch to "交互" (Interact) in the canvas toolbar (Ctrl+I) and test buttons, forms and navigation in the canvas. When original page scripts and added interactions coexist, verify against the actual prototype.
   - For full browser capabilities (new tabs, downloads, DevTools, etc.), click "▷ 预览" (Preview) in the toolbar (Ctrl+P) to open the current prototype file in a browser.
   - The system default browser is used by default; to pin a specific browser, click "浏览器…" (Ctrl+Shift+P) once and previews will always use it, with its name shown on the button. Menu **Settings → Use system default browser** switches back.
   - Browser preview opens the **file on disk**, so it shows the last saved state; when there are unsaved changes the status bar reports how many remain unsaved.
   - Both choosing a browser and switching to the system default live under the **Settings** menu.
7. Click "刷新" (Refresh) to reload the prototype from disk; with unsaved changes you can save, discard or cancel. Click "保存并覆盖" (Save and overwrite) to write back to the original file; before writing, recognizable patch targets are checked and you are prompted to continue when targets are invalid or ambiguous. If the disk file was changed by another program or cannot be verified, it is never overwritten silently—save a copy first. If the backup cannot be written, you are warned that no backup was created.

### Layers, groups and layout

- Switch to the Layers tab in the left sidebar to search, select and locate elements, set aliases, lock, hide in the editing canvas or reorder siblings. Aliases, locks and hidden states are saved locally per prototype path. Interact mode restores the prototype's visible state.
- With at least two elements selected, click "所选成组" (Group selection) to create a logical group; select a group in the Layers panel to operate on it as a whole, rename it or ungroup it. Groups are saved locally and do not change the prototype DOM structure; if members are deleted or replaced so a group becomes invalid, regroup them.
- The inspector's Design → Align section provides six-direction alignment, horizontal/vertical equal spacing and equal width/height. Single selection aligns to the canvas, multi-selection aligns to the selection; equal spacing needs at least three elements, and equal width/height uses the last selected element as the reference.
- The guides button in the canvas toolbar toggles guide display; the adjacent drop-down provides snapping, grid, rulers, distance hints and adding/clearing guides. Guides can be dragged to adjust or double-clicked to delete; hidden guides do not participate in snapping. The grid is currently display-only and not a snapping target. Guides are saved locally per prototype path.

### Components and click interactions

- Built-in components include shapes, selects, inputs, checkboxes, radio buttons, images, tables, pagination, date pickers, switches, trees, tabs, dialogs, menus and search bars. Tables and search use in-component sample data and do not connect to a backend; standalone pagination keeps its own page number. Tabs, dialogs and menus provide basic switching or show/hide behavior.
- For an image element, enter a URL or choose a local PNG, JPEG, GIF or WebP file (up to 10 MB); local files are embedded into the prototype. Options of external or structurally complex selects are read-only to avoid breaking their existing behavior.
- After selecting an element, choose open link, show, hide or change target text under Click Interaction on the right; pick a target on the canvas or enter a unique selector, then click "保存交互" (Save interaction). Each element currently has one click action; links support relative paths, anchors and HTTP(S). Switch to Interact mode or preview after saving to test; after navigating away from the prototype, click "返回原预览" (Back to original preview).

## Menus and Shortcuts

All menus are in Simplified Chinese, and shortcuts are handled by the native menu—**they also work while focus is inside the prototype canvas**. The table below shows the **factory defaults**; use menu **Settings → Shortcut settings…** to assign your own combinations; changes take effect immediately and persist across restarts.

| Default shortcut | Action |
| --- | --- |
| Ctrl+O | Open prototype |
| Ctrl+S | Save and overwrite |
| Ctrl+Shift+S | Save as |
| Ctrl+P | Preview prototype in browser |
| Ctrl+Shift+P | Choose the preview browser |
| Ctrl+Z / Ctrl+Y | Undo / Redo |
| Ctrl+= / Ctrl+- | Zoom in / Zoom out |
| Ctrl+0 | Actual size (100%) |
| Ctrl+E | Toggle Edit / Pan (switches back to Edit from Interact first) |
| Ctrl+I | Toggle Edit / Interact (test prototype buttons) |
| Ctrl+B | Show / hide component library |
| Ctrl+Alt+B | Show / hide inspector |
| Ctrl+C / Ctrl+V | Copy / paste selected elements on the editing canvas |
| Ctrl+A | Select all selectable siblings in the selected element's container; body when nothing is selected |
| Arrow keys / Shift + arrows | Nudge selected elements by 1 px / 10 px |
| Delete | Delete selected elements |
| Esc | Cancel placement |
| F1 | Open the shortcut and mouse-gesture cheat sheet |

Menu structure: **File** (open, recent, save, save as, preview prototype, quit) · **Edit** (undo, redo, delete selected elements, cancel placement) · **View** (zoom in, zoom out, actual size, edit/pan, switch to interact mode, show/hide component library, show/hide inspector) · **Settings** (shortcut settings…, choose browser, use system default browser) · **Window** (minimize, close) · **Help** (shortcut help).

### Shortcut settings

- **Entry**: menu **Settings → Shortcut settings…**. The list shows all customizable actions, their descriptions and current keys.
- **Recording**: click "录制…" on a row and press the desired key combination; Esc cancels the recording. Pressing only modifiers such as Ctrl / Alt / Shift does not create a binding.
- **Clear / Default / Restore defaults**: "清除" sets no shortcut; a row's "默认" restores just that row; "恢复默认" at the bottom restores everything immediately.
- **Validation**: letters and digits must be combined with Ctrl / Alt / Shift; function keys such as F1–F24, Delete and Esc can be used alone; duplicate bindings are rejected with the two conflicting entries named, and invalid combinations are never written into the menu.
- **Scope**: after clicking "保存" (Save), menus and toolbar hints update immediately without restarting; shortcuts are handled by the native menu and work while focus is inside the prototype canvas.
- **Persistence**: configuration is written to `userData/shortcuts.json`, with fallbacks to `Documents/proto-editor-shortcuts.json`, `system temp/proto-editor-shortcuts.json` and `program directory/shortcuts.json`; if nothing is writable, the status bar says "仅本次运行有效" (valid for this run only).

### Canvas mouse gestures (defaults)

These are built-in canvas gestures and do not appear in the recordable shortcut list. Ctrl + wheel is a view operation available in Edit, Pan and Interact modes; the normal wheel and the prototype's own click interactions are unaffected. Copying works only in Edit mode so you do not accidentally modify elements while testing.

| Gesture | Action |
| --- | --- |
| Ctrl + wheel up | Zoom in (10% per notch, max 200%) |
| Ctrl + wheel down | Zoom out (10% per notch, min 50%) |
| With an element selected, hold Ctrl + left mouse button for about 0.5 s, then drag | After the long press, the element is copied and enters drag placement; release the mouse or Ctrl to drop it, and the copy is selected. Moving more than 6 px before the long-press time or switching to Interact mode cancels the copy |

Copying writes an "insert" patch and, after dropping, a "style" patch for the copy; undo therefore takes two steps, and saving and reopening the prototype preserves the copy's final position.

Canvas copy/paste uses the editor's internal clipboard: you can keep pasting after refreshing or undo-reloading the same prototype, and it is cleared when switching prototypes; it is not the system clipboard. Copying existing DOM cannot copy event listeners dynamically registered by scripts with `addEventListener`; check the copy in Interact mode before using it.

### Recent files and unsaved reminders

- **File → Recent** lists up to 10 recently opened prototypes; click one to reopen it. Files that no longer exist are removed from the list.
- The list is written to `userData/recent-files.json`, with fallbacks to `Documents/proto-editor-recent-files.json`, `system temp/proto-editor-recent-files.json` and `program directory/recent-files.json`.
- Closing the window or quitting with unsaved changes prompts "Save / Don't save / Cancel"; Save saves first and then exits, Cancel returns to editing. Switching files from Recent also asks whether to discard unsaved changes first.

## Change History

The Change History tab in the left sidebar lists edits to the current prototype in order. Click an entry to locate the element; batch changes can be expanded. The delete button next to an entry adds removing that operation as one change to the undo history, and undo can restore it; deleting a structural change warns how many later entries may be affected. Red marks mean the target does not exist, the selector is invalid, or it matches multiple elements. The change count in the status bar also opens this panel.

![Change history](docs/screenshots/editor-history.png)

## Static Export and Multi-Page

"File → Export static HTML…" writes locatable edits into the original markup in an isolated page where prototype scripts are forbidden. You can choose whether to keep `data-pe-insert` markers on export. Edits that cannot be applied in static markup are listed one by one; you can skip them or keep the runtime so they replay after the page runs, in which case the required insert markers are kept. Built-in components have their initial appearance baked in, and their interactions need the runtime kept. Exporting to the original file's directory is recommended so existing relative resources and page links keep working.

"File → Remove editor changes and restore original file…" checks whether the original file was modified externally, creates a `.bak` before writing, and then removes the saved editor injection block. The "Pages" tab in the left sidebar lists HTML files in the same directory; switching pages checks for unsaved changes first. The page drop-down in interaction settings accepts relative links in the same directory.

## Element Interactions

After selecting an element, add click, mouse-enter or mouse-leave interactions in the Interaction tab on the right and configure actions in order: open link, show, hide, toggle visibility, change text, delay and open/close dialog components. Interaction and action order can be adjusted, and targets can be picked on the canvas or entered as selectors. Delays are in milliseconds; links support relative addresses, anchors and HTTP(S) addresses.

Legacy single-action configurations appear as one click interaction and use the new multi-action format when saved again. Switching back to Edit mode restores the state before testing interactions and cancels pending delayed actions.

## Custom Components and Primary Color

After selecting an element, choose "存为组件" (Save as component) from the context menu or inspector, enter a name and choose or type a category. Components are saved in `components.json` in the user data directory, with fallbacks to Documents, temp and the program directory. The "My components" section of the library supports search, rename, delete and placement. Components keep the prototype's plain classes and get their styles from the current prototype, so they may need adjustment in another prototype.

When "使用原型主色" (Use prototype primary color) is enabled in the library, newly inserted built-in components use the color inferred from the prototype's CSS variables or primary button; the default color is used when no primary color is detected. Custom components keep their own colors.

## Crash Recovery

With unsaved changes, every 10 seconds the editor writes the current prototype path, file version and patch snapshot to `recovery/` in the user data directory. After an abnormal exit, reopening that prototype lets you recover or discard the snapshot; if the disk file has changed, you are warned before recovering. The snapshot is cleaned up after a successful save, when changes are discarded, or on a normal close.

## AI Assistant

The AI tab in the right-hand panel can call a locally installed and logged-in Claude Code or Codex to modify the selected element's text, styles, attributes, visibility and interactions in natural language. You can also press Ctrl+K with an element selected to open a quick input box.

- The AI only sees content provided by the editor: the selected element's sanitized HTML, key styles, ancestor chain, page structure summary and CSS variables. The agent's working directory is a temporary empty directory. All built-in Claude Code tools (files, commands, etc.) and MCP tools are disabled; Codex runs in a read-only sandbox that restricts writes, but it may still read local files and load your global configuration. On first use you are warned that content will be sent to the chosen agent's provider.
- Changes returned by the AI first appear on the canvas and are listed on the right, where individual items can be unchecked. Clicking "应用" (Apply) records them as one change in undo and change history; "放弃" (Discard) restores the original state. With pending changes, saving, undoing, refreshing, switching pages and closing the window ask how to handle them first; editing directly on the canvas automatically withdraws the preview, and "重新预览" (Re-preview) brings it back.
- The icon buttons at the top right of the tab header provide "New conversation", "History", "New prototype with AI" and "AI settings". "History" opens a session manager dialog where you can view, delete or load a past conversation to continue editing; "New conversation" in the dialog and in the tab header both clear the current conversation (asking whether to apply or discard pending changes first). Deleting a non-current conversation does not affect the ongoing one. The conversation area uses chat bubbles, and the bottom input card contains model selection, context scope, quick commands and a round send button.
- The input card supports adding images: click the image button to choose files, paste a screenshot directly, or drag images into the input area, up to 4 (PNG / JPEG / GIF / WebP, about 2.2 MB each and about 6 MB total in base64). You can send images only or mix text and images. Images appear in the user's chat bubble and are saved in session history (when the total image volume in a session exceeds the limit, images are dropped starting from the oldest messages while text is kept); Claude Code inlines images in streaming JSON input, Codex writes them to the temporary working directory for the run and passes them with `-i`, and direct providers send them in OpenAI / Anthropic multimodal formats.
- "Settings → AI assistant…" lets you add model providers (OpenAI-compatible and Anthropic protocols), choose a default model and set a timeout (default 240 seconds); API keys are saved with system encryption (valid only for the current run when the system does not support encryption). A Codex request usually takes more than a minute.
- When an agent is not logged in, the panel explains: for Claude Code run `claude` in a terminal and enter `/login`; for Codex run `codex login`. Configuring Claude Code credentials via `env` in `~/.claude/settings.json` (for example a third-party gateway's token and base URL) also works: the editor loads user-level settings but disables hooks in them.
- Settings are saved in `ai-settings.json` in the user data directory, with fallbacks to Documents, temp and the program directory.

## Testing

After installing dependencies, run from the project root:

```bash
npm test
npm run test:live
```

- `npm test` runs the Node and jsdom checks under `tests/`, including live preview and save/reopen tests.
- `npm run test:live` runs the checks under `tests/electron/` in real Electron and needs a desktop environment where Electron can start. The runner removes `ELECTRON_RUN_AS_NODE` from the child process environment.

Both commands run scripts one by one in filename order, summarize pass/fail counts and return a non-zero exit code if any script fails. Add new tests to the matching directory and name them `verify-*.js`.

## Building

```bash
npm run dist:win
```

Builds a Windows installer with electron-builder (`ProtoEditor-Setup-<version>-<arch>.exe`); the build configuration is in the `build` field of `package.json`.

## Caveats

- Overwriting a save modifies the original file; make sure the `.bak` backup exists before making irreversible changes.
- Elements are located using stable identifiers or DOM paths; after the prototype is modified externally or re-rendered, selectors may become invalid, match multiple elements, or point to a different element. The pre-save target check flags missing or ambiguous targets but cannot guarantee recognizing semantic changes after structural changes; check the canvas and preview before saving.
- To avoid misapplied replays, bring-to-front/send-to-back only run when siblings have stable identifiers and there is no unsafe mixed text; with complex transforms or different box models, unified CSS width/height may not produce the same visual box.
- Edit mode intercepts the prototype's own clicks to select elements; Interact mode is for testing the prototype and new actions. Scripts, resource paths and events of different prototypes may affect results—verify in practice, especially after copying existing elements or configuring navigation.

## What Happens When the Directory Is Not Writable

On some machines the prototype file lives in a directory managed by security software (such as 360's `360MoveData` directory), or on a read-only or network drive, where **even the temp directory cannot be written**. In such cases the editor falls back in the following order so changes do not vanish:

1. **Open**: the preview file tries `prototype directory` → `app data directory` → `system temp directory`; if none is writable, the original file is loaded directly into the canvas (the status bar says "已直接加载原文件").
2. **Save**: first try to create `original-name.html.bak` and then overwrite the original file; if backup fails, saving may still continue with a warning. If the original file is unreadable or was modified externally and the disk version cannot be verified, overwriting is blocked—use "Save as" to save a copy; other write failures are handled according to the status message.
3. The main process failure reason (errno number + target path) is written to `editor directory/editor.log`; if the app directory is not writable, it is written to `editor.log` in the user data directory or temp directory instead.

> If the status bar shows "已改存为" after saving, the original location was blocked by the system or security software and the changes were saved to the shown path; to overwrite the original file, first add the directory to the security software's trust list, or move the prototype file to a normal user directory and edit it there.

## Project Structure

```text
proto-editor/
├─ main.js                 # Electron main process entry
├─ preload.js              # Preload script
├─ page-service.js         # Prototype page read/write, backup and preview service
├─ custom-components.js    # Custom component storage
├─ recovery-service.js     # Crash recovery snapshots
├─ ai-service.js           # AI request orchestration
├─ ai-settings.js          # AI settings storage
├─ ai-sessions.js          # AI session history
├─ ai-adapters/            # Claude Code / Codex adapters
├─ ai-providers/           # OpenAI-compatible / Anthropic direct providers
├─ src/                    # Renderer UI: editor, inspector, AI panel, component library, etc.
│  ├─ editor.js            # Core canvas editing
│  ├─ inject.js            # Editing runtime injected into the prototype
│  ├─ runtime.js           # Patch replay runtime
│  ├─ component-library.js # Built-in component library
│  ├─ interaction-controls.js # Interaction configuration
│  ├─ change-history.js    # Change history panel
│  └─ ...
├─ scripts/                # Launcher and build scripts
├─ tests/                  # Node / jsdom tests
│  └─ electron/            # Real Electron tests
├─ docs/                   # Documentation and screenshots
│  ├─ electron-45-upgrade.md
│  └─ screenshots/
├─ 启动编辑器.bat
├─ 诊断启动.bat
└─ package.json
```
