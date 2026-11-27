/*
 * 快捷键规范化 / 校验 / 展示的纯逻辑模块。
 *
 * 主进程（CommonJS require）和编辑器页面（浏览器全局 PEShortcuts）共用同一份规则，
 * 避免「菜单里显示一套、设置窗口里判断另一套」。本文件不依赖 Electron 或 DOM。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.PEShortcuts = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var MOD_ALIAS = {
    cmdorctrl: 'CmdOrCtrl', commandorcontrol: 'CmdOrCtrl', ctrlormd: 'CmdOrCtrl',
    ctrl: 'CmdOrCtrl', control: 'CmdOrCtrl', command: 'CmdOrCtrl', cmd: 'CmdOrCtrl',
    meta: 'CmdOrCtrl', super: 'CmdOrCtrl',
    alt: 'Alt', option: 'Alt',
    shift: 'Shift'
  };
  var KEY_ALIAS = {
    '=': 'Plus', '+': 'Plus', plus: 'Plus', add: 'Plus',
    '-': 'Minus', '_': 'Minus', minus: 'Minus', subtract: 'Minus',
    escape: 'Esc', esc: 'Esc',
    ' ': 'Space', space: 'Space', spacebar: 'Space',
    return: 'Enter', enter: 'Enter',
    del: 'Delete', delete: 'Delete',
    up: 'Up', arrowup: 'Up', down: 'Down', arrowdown: 'Down',
    left: 'Left', arrowleft: 'Left', right: 'Right', arrowright: 'Right',
    pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End',
    insert: 'Insert', ins: 'Insert', tab: 'Tab', backspace: 'Backspace',
    ',': 'Comma', comma: 'Comma', '.': 'Period', period: 'Period',
    '/': 'Slash', slash: 'Slash', ';': 'Semicolon', semicolon: 'Semicolon',
    "'": 'Quote', quote: 'Quote', '[': 'BracketLeft', bracketleft: 'BracketLeft',
    ']': 'BracketRight', bracketright: 'BracketRight',
    '\\': 'Backslash', backslash: 'Backslash', '`': 'Backquote', backquote: 'Backquote'
  };

  var ALLOWED = {};
  var STANDALONE = {};
  (function () {
    var i;
    for (i = 1; i <= 24; i++) {
      ALLOWED['F' + i] = true;
      STANDALONE['F' + i] = true;
    }
    for (i = 65; i <= 90; i++) ALLOWED[String.fromCharCode(i)] = true;
    for (i = 48; i <= 57; i++) ALLOWED[String.fromCharCode(i)] = true;
    // 功能键单独按下也有明确含义（Delete 删除、Esc 取消放置、F1 帮助），不能一刀切要求修饰键。
    ['Plus', 'Minus', 'Esc', 'Delete', 'Backspace', 'Enter', 'Space', 'Tab',
      'Up', 'Down', 'Left', 'Right', 'Home', 'End', 'PageUp', 'PageDown', 'Insert',
      'Comma', 'Period', 'Slash', 'Semicolon', 'Quote', 'BracketLeft', 'BracketRight',
      'Backslash', 'Backquote'].forEach(function (k) {
        ALLOWED[k] = true;
        if (k !== 'Plus' && k !== 'Minus') STANDALONE[k] = true;
      });
  })();

  function keyName(raw) {
    var s = String(raw || '');
    var low = s.toLowerCase();
    // Control / Shift / Alt / Meta 单独按下时不产生绑定，避免把修饰键本身记成主键。
    if (MOD_ALIAS[low]) return '';
    if (KEY_ALIAS[low]) return KEY_ALIAS[low];
    if (/^[a-z]$/i.test(s)) return s.toUpperCase();
    if (/^[0-9]$/.test(s)) return s;
    if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(s)) return 'F' + s.slice(1);
    return '';
  }

  // 统一用于比较与持久化前的规范化：修饰键固定顺序，别名归一，主键大写。
  function normalize(accel) {
    if (typeof accel !== 'string' || !accel) return '';
    var mods = { CmdOrCtrl: false, Alt: false, Shift: false };
    var key = '';
    var extra = [];
    String(accel).split('+').forEach(function (raw) {
      var p = String(raw).trim();
      if (!p) return;
      var low = p.toLowerCase();
      if (MOD_ALIAS[low]) {
        mods[MOD_ALIAS[low]] = true;
      } else if (!key) {
        key = keyName(p) || p.toUpperCase();
      } else {
        extra.push(p);
      }
    });
    if (!key) return '';
    var out = [];
    ['CmdOrCtrl', 'Alt', 'Shift'].forEach(function (m) { if (mods[m]) out.push(m); });
    out.push(key);
    // 形如 A+B 的输入保留额外片段，保证规范化结果唯一且会被 validate 拒绝。
    if (extra.length) out.push(extra.join('+'));
    return out.join('+');
  }

  // 空串表示"不设置"。返回 {ok:true} 或 {ok:false,error:'中文原因'}。
  function validate(accel) {
    if (typeof accel !== 'string') return { ok: false, error: '快捷键必须是文本' };
    if (!accel) return { ok: true };
    var seen = {};
    var count = 0;
    var keys = [];
    String(accel).split('+').forEach(function (raw) {
      var p = String(raw).trim();
      if (!p) return;
      var low = p.toLowerCase();
      if (MOD_ALIAS[low]) {
        if (seen[MOD_ALIAS[low]]) {
          seen.__dup = true;
        } else {
          seen[MOD_ALIAS[low]] = true;
          count++;
        }
      } else {
        keys.push(p);
      }
    });
    if (seen.__dup) return { ok: false, error: '修饰键不能重复' };
    if (!keys.length) return { ok: false, error: '缺少主键' };
    if (keys.length > 1) return { ok: false, error: '一个快捷键只能有一个主键' };
    var key = keyName(keys[0]);
    if (!key || !ALLOWED[key]) return { ok: false, error: '不支持的按键：' + keys[0] };
    if (!count && !STANDALONE[key]) {
      return { ok: false, error: '字母 / 数字需要搭配 Ctrl、Alt 或 Shift' };
    }
    return { ok: true };
  }

  // 从键盘事件生成 accelerator；纯修饰键返回空串。Escape 由调用方解释为"取消录制"。
  function fromKeyEvent(e, platform) {
    if (!e) return '';
    var parts = [];
    // 跨平台统一记 CmdOrCtrl：一份 shortcuts.json 在 Windows / mac 上都能用。
    if (e.ctrlKey || e.metaKey) parts.push('CmdOrCtrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    var key = keyName(e.key || e.code || '');
    if (!key) return '';
    parts.push(key);
    return parts.join('+');
  }

  // 界面展示：Windows 显示 Ctrl+，mac 显示 Cmd+；Plus/Minus 显示为 + / -。
  function format(accel, platform) {
    if (!accel || typeof accel !== 'string') return '不设置';
    var n = normalize(accel);
    if (!n) return accel;
    var mac = platform === 'darwin' || platform === 'mac';
    return n.split('+').map(function (p) {
      if (p === 'CmdOrCtrl') return mac ? 'Cmd' : 'Ctrl';
      if (p === 'Plus') return '+';
      if (p === 'Minus') return '-';
      return p;
    }).join('+');
  }

  // 返回重复绑定列表： [{accel:'CmdOrCtrl+S', actions:['open','save']}]，空值忽略。
  function findConflicts(map) {
    var used = {};
    var result = [];
    if (!map || typeof map !== 'object') return result;
    Object.keys(map).forEach(function (action) {
      var n = normalize(map[action]);
      if (!n) return;
      if (!used[n]) { used[n] = action; return; }
      var found = null;
      for (var i = 0; i < result.length; i++) {
        if (result[i].accel === n) { found = result[i]; break; }
      }
      if (found) found.actions.push(action);
      else result.push({ accel: n, actions: [used[n], action] });
    });
    return result;
  }

  return {
    normalize: normalize,
    validate: validate,
    fromKeyEvent: fromKeyEvent,
    format: format,
    findConflicts: findConflicts
  };
});
