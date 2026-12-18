/* AI 会话历史只保存在本机用户数据目录。 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const protocol = require('./src/ai-protocol');

const MAX_SESSIONS = 50;
const MAX_MESSAGES = 200;
const MAX_TEXT = 20000;
// 单个会话最多保留的图片数据量（base64 字符数）；超出时从最旧的消息开始丢弃图片，只保留文字。
const MAX_SESSION_IMAGE_CHARS = 8000000;
const TRUNCATED = '…（已截断）';
const WRITE_WARNING = '会话记录无法写入磁盘，仅本次运行有效';

function validMessages(messages, stored) {
  return Array.isArray(messages) && messages.length % 2 === 0 && messages.every(function (message, index) {
    return message && message.role === (index % 2 ? 'assistant' : 'user') && typeof message.text === 'string' &&
      (!stored || Number.isFinite(message.at) && message.at >= 0) &&
      (message.images == null || (message.role === 'user' && protocol.normalizeImages(message.images).ok));
  });
}

// 消息里的图片统一走协议层校验并只保留必要字段；无图片时不写入 images 字段。
function cleanImages(images) {
  if (images == null) return undefined;
  const normalized = protocol.normalizeImages(images);
  return normalized.ok && normalized.images.length ? normalized.images : undefined;
}

function trimImages(messages) {
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const images = messages[i].images;
    if (!images) continue;
    const size = images.reduce(function (sum, image) { return sum + image.data.length; }, 0);
    if (total + size > MAX_SESSION_IMAGE_CHARS) { delete messages[i].images; continue; }
    total += size;
  }
  return messages;
}

function validSession(session) {
  return session && typeof session.id === 'string' && /^[0-9a-f]{16}$/.test(session.id) &&
    typeof session.title === 'string' && typeof session.agent === 'string' && typeof session.model === 'string' &&
    typeof session.documentPath === 'string' && Number.isFinite(session.createdAt) && session.createdAt >= 0 &&
    Number.isFinite(session.updatedAt) && session.updatedAt >= session.createdAt && validMessages(session.messages, true);
}

function truncate(text) {
  return text.length <= MAX_TEXT ? text : text.slice(0, MAX_TEXT - TRUNCATED.length) + TRUNCATED;
}

function sortRecent(sessions) {
  return sessions.sort(function (a, b) { return b.updatedAt - a.updatedAt; });
}

function emptySession(now) {
  return { id: crypto.randomBytes(8).toString('hex'), title: '', agent: '', model: '', documentPath: '',
    createdAt: now, updatedAt: now, messages: [] };
}

module.exports = function (ipcMain, options) {
  let sessions, draft;
  let backupFailed = false;
  const turnIds = new Map();

  function sessionFile() { return path.join(options.app.getPath('userData'), 'ai-sessions.json'); }

  function backupCorruptFile(target) {
    try { fs.renameSync(target, target + '.bad-' + Date.now()); } catch (e) {
      backupFailed = true;
      options.log('备份 AI 会话记录失败: ' + e.message);
    }
  }

  function load() {
    if (sessions) return sessions;
    sessions = [];
    let target, value;
    try {
      target = sessionFile();
      value = JSON.parse(fs.readFileSync(target, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') {
        options.log('读取 AI 会话记录失败: ' + e.message);
        // I/O 读取失败时，保留原文件并禁止本次运行写盘。
        if (target && e instanceof SyntaxError) backupCorruptFile(target);
        else backupFailed = true;
      }
      return sessions;
    }
    if (!value || value.version !== 1 || !Array.isArray(value.sessions)) {
      options.log('读取 AI 会话记录失败: 文件结构不识别');
      backupCorruptFile(target);
      return sessions;
    }
    const history = value.sessions.filter(session => validSession(session) && session.messages.length);
    sessions = sortRecent(history).slice(0, MAX_SESSIONS).map(function (session) {
      const { id, title, agent, model, documentPath, createdAt, updatedAt } = session;
      const messages = session.messages.slice(-MAX_MESSAGES).map(function ({ role, text, at, images }) {
        const message = { role, text: truncate(text), at };
        const kept = role === 'user' ? cleanImages(images) : undefined;
        if (kept) message.images = kept;
        return message;
      });
      return { id, title, agent, model, documentPath, createdAt, updatedAt, messages: trimImages(messages) };
    });
    return sessions;
  }

  function save(result) {
    // 无法安全替换原文件时，只保留本次运行的记录。
    if (backupFailed) return { ...result, warning: WRITE_WARNING };
    let temporary = '';
    try {
      const target = sessionFile();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
      // 写完临时文件才替换历史，失败时保留原文件和当前内存状态。
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, sessions }), { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(temporary, target);
      return result;
    } catch (e) {
      if (temporary) { try { fs.unlinkSync(temporary); } catch (ignored) { /* 临时文件可能尚未创建。 */ } }
      options.log('写入 AI 会话记录失败: ' + e.message);
      return { ...result, warning: WRITE_WARNING };
    }
  }

  function put(session) {
    const recent = sortRecent([session, ...load().filter(item => item.id !== session.id)]);
    recent.slice(MAX_SESSIONS).forEach(item => turnIds.delete(item.id));
    sessions = recent.slice(0, MAX_SESSIONS);
  }

  function findSession(id) {
    return load().find(item => item.id === id) || (draft && draft.id === id ? draft : null);
  }

  function register(name, handler) {
    ipcMain.handle('ai-' + name, function (event, payload) {
      if (!options.isTrustedSender(event)) return { ok: false, error: '拒绝访问' };
      return handler(payload);
    });
  }

  register('list-sessions', function () {
    return { ok: true, sessions: load().map(function ({ messages, ...summary }) {
      return { ...summary, count: messages.length };
    }) };
  });

  register('load-session', function (id) {
    const session = findSession(id);
    return session ? { ok: true, session } : { ok: false, code: 'missing', error: '会话不存在' };
  });

  register('new-session', function () {
    // 首轮完成后才进入历史，重复新建复用同一个内存会话。
    if (!draft) draft = emptySession(Date.now());
    return { ok: true, session: draft };
  });

  register('append-session', function (payload) {
    if (!payload || typeof payload.turnId !== 'string' || !payload.turnId ||
        (payload.sessionId != null && typeof payload.sessionId !== 'string')) {
      return { ok: false, error: '会话消息无效' };
    }
    const { sessionId, turnId, messages, agent = '', model = '', documentPath = '' } = payload;
    const current = findSession(sessionId);
    const seen = turnIds.get(sessionId);
    if (current && seen && seen.has(turnId)) return { ok: true, session: current };
    if (!validMessages(messages, false) || !messages.length ||
        typeof agent !== 'string' || typeof model !== 'string' || typeof documentPath !== 'string') {
      return { ok: false, error: '会话消息无效' };
    }
    if (options.isPrivacyAcknowledged && !options.isPrivacyAcknowledged()) {
      return { ok: false, error: '请先确认 AI 隐私提示' };
    }

    const now = Math.max(Date.now(), current ? current.updatedAt : 0);
    const prior = current || emptySession(now);
    const additions = messages.slice(-MAX_MESSAGES).map(function ({ role, text, images }) {
      const message = { role, text: truncate(text), at: now };
      const kept = role === 'user' ? cleanImages(images) : undefined;
      if (kept) message.images = kept;
      return message;
    });
    // 每次只收完整轮次，200 条的偶数上限会整对裁剪。
    const session = { ...prior, agent, model, documentPath, updatedAt: now,
      title: prior.title || ((prior.messages[0] || messages[0]).text || '图片对话').slice(0, 40),
      messages: trimImages(prior.messages.concat(additions).slice(-MAX_MESSAGES)) };
    put(session);
    if (current && current === draft) draft = null;
    const ids = seen || new Set();
    ids.add(turnId);
    turnIds.set(session.id, ids);
    return save({ ok: true, session });
  });

  register('delete-session', async function (id) {
    const session = findSession(id);
    if (!session || (options.confirmDelete && !(await options.confirmDelete()))) return { ok: true, deleted: false };
    if (draft && draft.id === id) {
      draft = null;
      return { ok: true, deleted: true };
    }
    const remaining = sessions.filter(item => item.id !== id);
    if (remaining.length === sessions.length) return { ok: true, deleted: false };
    sessions = remaining;
    turnIds.delete(id);
    return save({ ok: true, deleted: true });
  });
};
