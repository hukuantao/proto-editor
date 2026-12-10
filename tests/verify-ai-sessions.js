'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const createSessions = require('../ai-sessions');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pe-ai-sessions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, file: path.join(dir, 'ai-sessions.json') };
}

function service(dir, options) {
  const handlers = {};
  createSessions({ handle(name, callback) { handlers[name] = callback; } }, {
    app: { getPath: name => { assert.strictEqual(name, 'userData'); return dir; } },
    log() {},
    isTrustedSender: event => event === 'editor',
    ...options
  });
  return (name, payload, sender = 'editor') => handlers['ai-' + name](sender, payload);
}

function turn(sessionId, turnId, text = '改成圆角') {
  return { sessionId, turnId, agent: 'claude', model: 'opus', documentPath: 'D:/demo/a.html',
    messages: [{ role: 'user', text }, { role: 'assistant', text: '已修改' }] };
}

test('删除内存草稿不落盘，后续新建使用新 id', async t => {
  const { dir, file } = fixture(t);
  const invoke = service(dir);
  const { session: draft } = await invoke('new-session');
  assert.strictEqual(fs.existsSync(file), false);
  assert.deepStrictEqual(await invoke('delete-session', draft.id), { ok: true, deleted: true });
  assert.strictEqual(fs.existsSync(file), false);
  assert.deepStrictEqual(await invoke('list-sessions'), { ok: true, sessions: [] });
  assert.strictEqual((await invoke('load-session', draft.id)).code, 'missing');
  const next = await invoke('new-session');
  assert.strictEqual(next.ok, true);
  assert.notStrictEqual(next.session.id, draft.id);
});

test('新建、追加、摘要、重启加载、删除和原子写入', async t => {
  const { dir, file } = fixture(t);
  const invoke = service(dir);
  const { ok, session: empty } = await invoke('new-session');
  assert.strictEqual(ok, true);
  assert.match(empty.id, /^[0-9a-f]{16}$/);
  assert.deepStrictEqual([empty.title, empty.agent, empty.model, empty.documentPath, empty.messages], ['', '', '', '', []]);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  const title = '1234567890123456789012345678901234567890';
  const payload = turn(empty.id, 't1', title + '省略的部分');
  const { session } = await invoke('append-session', payload);
  const { messages, ...summary } = session;
  assert.strictEqual(session.title, title);
  assert.deepStrictEqual([session.agent, session.model, session.documentPath], ['claude', 'opus', 'D:/demo/a.html']);
  assert.strictEqual(session.createdAt, empty.createdAt);
  assert.ok(session.updatedAt >= session.createdAt);
  assert.deepStrictEqual(messages, payload.messages.map(message => ({ ...message, at: session.updatedAt })));
  assert.deepStrictEqual(await invoke('list-sessions'), { ok: true, sessions: [{ ...summary, count: 2 }] });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, sessions: [session] });
  assert.deepStrictEqual(fs.readdirSync(dir), ['ai-sessions.json']);

  const restored = service(dir);
  assert.deepStrictEqual(await restored('load-session', empty.id), { ok: true, session });
  assert.deepStrictEqual(await restored('delete-session', empty.id), { ok: true, deleted: true });
  const reloaded = service(dir);
  assert.deepStrictEqual(await reloaded('list-sessions'), { ok: true, sessions: [] });
  assert.deepStrictEqual(await reloaded('load-session', empty.id), { ok: false, code: 'missing', error: '会话不存在' });
  assert.deepStrictEqual(await reloaded('delete-session', empty.id), { ok: true, deleted: false });
});

test('找不到会话时追加首轮，同一会话 turnId 重复时直接返回当前记录', async t => {
  const { dir } = fixture(t);
  const invoke = service(dir);
  const first = await invoke('append-session', turn('missing', 't1'));
  assert.strictEqual(first.ok, true);
  assert.strictEqual(first.session.messages.length, 2);
  const id = first.session.id;
  assert.notStrictEqual(id, 'missing');
  const second = await invoke('append-session', turn(id, 't2'));
  assert.strictEqual(second.session.messages.length, 4);
  assert.deepStrictEqual(await invoke('append-session', turn(id, 't1', '重复投递')), second);
  assert.strictEqual((await invoke('append-session', turn(undefined, 't1'))).session.messages.length, 2);
  assert.strictEqual((await invoke('list-sessions')).sessions.length, 2);
});

test('限制 50 个会话、200 条完整消息和 20000 字符', async t => {
  const { dir } = fixture(t);
  const invoke = service(dir);
  const oldest = (await invoke('append-session', turn(undefined, 'oldest'))).session.id;
  const { session: { id } } = await invoke('new-session');
  const turns = Array.from({ length: 100 }, (_, i) => turn(id, 't' + i, '第 ' + i + ' 轮').messages).flat();
  const long = '长'.repeat(21000);
  const payload = { ...turn(id, 'batch'), messages: [...turns, ...turn(id, 'long', long).messages] };
  const { session } = await invoke('append-session', payload);
  assert.strictEqual(session.messages.length, 200);
  assert.strictEqual(session.messages[0].text, '第 1 轮');
  assert.ok(session.messages.every((message, index) => message.role === (index % 2 ? 'assistant' : 'user')));
  assert.strictEqual(session.messages.at(-2).text.length, 20000);
  assert.strictEqual(session.title, '第 0 轮');
  assert.strictEqual((await invoke('append-session', { ...turn(id, 'incomplete'), messages: [{ role: 'user', text: '半轮' }] })).ok, false);

  for (let i = 0; i < 49; i++) await invoke('append-session', turn(undefined, 'new-' + i));
  const { sessions } = await invoke('list-sessions');
  assert.strictEqual(sessions.length, 50);
  assert.ok(sessions.some(session => session.id === id));
  assert.strictEqual((await invoke('load-session', oldest)).code, 'missing');
});

test('反复新建会话复用空会话且不挤掉 50 条真实历史', async t => {
  const { dir, file } = fixture(t);
  const invoke = service(dir);
  for (let i = 0; i < 50; i++) await invoke('append-session', turn(undefined, 't' + i));
  const { sessions } = await invoke('list-sessions');
  assert.strictEqual(sessions.length, 50);
  const before = fs.readFileSync(file, 'utf8');
  const { session: empty } = await invoke('new-session');
  for (let i = 0; i < 51; i++) assert.deepStrictEqual(await invoke('new-session'), { ok: true, session: empty });
  assert.deepStrictEqual(await invoke('list-sessions'), { ok: true, sessions });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);

  // 旧版本落盘的空会话也不能挤掉真实记录。
  const snapshot = JSON.parse(before);
  fs.writeFileSync(file, JSON.stringify({ ...snapshot, sessions: [...snapshot.sessions, empty] }));
  assert.deepStrictEqual(await service(dir)('list-sessions'), { ok: true, sessions });
});

test('追加时备份损坏的会话文件并保留原文', async t => {
  const { dir, file } = fixture(t);
  const corrupt = '{"sessions": [损坏的历史';
  fs.writeFileSync(file, corrupt);
  const result = await service(dir)('append-session', turn(undefined, 't1'));
  assert.strictEqual(result.ok, true);
  const backups = fs.readdirSync(dir).filter(name => name.startsWith('ai-sessions.json.bad-'));
  assert.strictEqual(backups.length, 1);
  assert.strictEqual(fs.readFileSync(path.join(dir, backups[0]), 'utf8'), corrupt);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).sessions, [result.session]);
});

test('无法备份损坏的会话文件时保留原文件和内存记录', async t => {
  const { dir, file } = fixture(t);
  fs.writeFileSync(file, '{');
  const logs = [];
  const invoke = service(dir, { log: message => logs.push(message) });
  const renameSync = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, target) => {
    if (source === file) throw Object.assign(new Error('测试备份失败'), { code: 'EACCES' });
    return renameSync(source, target);
  });
  const result = await invoke('append-session', turn(undefined, 't1'));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.warning, '会话记录无法写入磁盘，仅本次运行有效');
  assert.deepStrictEqual(await invoke('load-session', result.session.id), { ok: true, session: result.session });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{');
  assert.strictEqual(logs.filter(message => /备份.*失败/.test(message)).length, 1);
});

test('损坏 JSON、未知版本、会话字段及消息无效时忽略坏记录', async t => {
  const { dir, file } = fixture(t);
  for (const content of ['{', JSON.stringify({ version: 2, sessions: [] })]) {
    fs.writeFileSync(file, content);
    assert.deepStrictEqual(await service(dir)('list-sessions'), { ok: true, sessions: [] });
  }
  const { session } = await service(dir)('append-session', turn(undefined, 't1'));
  const malformed = [null, 3, { text: '缺少角色', at: 1 }].map((bad, i) => ({
    ...session, id: '0'.repeat(15) + i, messages: [bad, session.messages[1]]
  }));
  fs.writeFileSync(file, JSON.stringify({ version: 1, sessions: [null, { ...session, id: 'f'.repeat(16), createdAt: 'bad' }, ...malformed, session] }));
  assert.deepStrictEqual((await service(dir)('list-sessions')).sessions.map(s => s.id), [session.id]);
});

for (const content of ['{"version":2,"sessions":[]}', '[]', 'null', '{"version":1,"sessions":{}}']) {
  test('备份结构不识别的会话文件后可写入新历史：' + content, async t => {
    const { dir, file } = fixture(t);
    fs.writeFileSync(file, content);
    const invoke = service(dir);
    assert.deepStrictEqual(await invoke('list-sessions'), { ok: true, sessions: [] });
    const files = fs.readdirSync(dir);
    assert.strictEqual(files.length, 1);
    assert.match(files[0], /^ai-sessions\.json\.bad-\d+$/);
    const backup = path.join(dir, files[0]);
    assert.strictEqual(fs.readFileSync(backup, 'utf8'), content);

    const result = await invoke('append-session', turn(undefined, 't1'));
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.warning, undefined);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, sessions: [result.session] });
    assert.strictEqual(fs.readFileSync(backup, 'utf8'), content);
  });
}

test('读取会话文件遇到 I/O 错误时原文件保留在原位且禁止写盘', async t => {
  const { dir, file } = fixture(t);
  await service(dir)('append-session', turn(undefined, 'old', '已有历史'));
  const before = fs.readFileSync(file);
  const logs = [];
  const invoke = service(dir, { log: message => logs.push(message) });
  const readFileSync = fs.readFileSync;
  const read = t.mock.method(fs, 'readFileSync', (target, ...args) => {
    if (target === file) throw Object.assign(new Error('测试读取繁忙'), { code: 'EBUSY' });
    return readFileSync(target, ...args);
  });
  assert.deepStrictEqual(await invoke('list-sessions'), { ok: true, sessions: [] });
  read.mock.restore();
  assert.deepStrictEqual(fs.readdirSync(dir), ['ai-sessions.json']);
  assert.match(logs.join('\n'), /读取 AI 会话记录失败.*测试读取繁忙/);

  const result = await invoke('append-session', turn(undefined, 'new'));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.warning, '会话记录无法写入磁盘，仅本次运行有效');
  assert.deepStrictEqual(await invoke('load-session', result.session.id), { ok: true, session: result.session });
  assert.deepStrictEqual(fs.readdirSync(dir), ['ai-sessions.json']);
  assert.deepStrictEqual(fs.readFileSync(file), before);
});

test('所有会话 IPC 先拒绝不可信来源', async t => {
  const { dir } = fixture(t);
  const invoke = service(dir);
  for (const name of ['new-session', 'append-session', 'list-sessions', 'load-session', 'delete-session']) {
    assert.deepStrictEqual(await invoke(name, undefined, 'webview'), { ok: false, error: '拒绝访问' });
  }
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('原子替换失败保留旧磁盘内容和新内存记录，清理临时文件', async t => {
  const { dir, file } = fixture(t);
  const invoke = service(dir);
  const { session: { id } } = await invoke('append-session', turn(undefined, 't0'));
  const before = fs.readFileSync(file, 'utf8');
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('测试写入失败'); });
  const result = await invoke('append-session', turn(id, 't1'));
  rename.mock.restore();
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.warning, '会话记录无法写入磁盘，仅本次运行有效');
  assert.strictEqual((await invoke('load-session', id)).session.messages.length, 4);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  assert.deepStrictEqual(fs.readdirSync(dir), ['ai-sessions.json']);
});

test('接入隐私确认时会话内容须经同意才可追加，删除取消时保留记录', async t => {
  const { dir, file } = fixture(t);
  let acknowledged = false, confirmed = false;
  const invoke = service(dir, { isPrivacyAcknowledged: () => acknowledged, confirmDelete: async () => confirmed });
  const { session: { id } } = await invoke('new-session');
  assert.strictEqual(fs.existsSync(file), false);
  assert.strictEqual((await invoke('append-session', turn(id, 't1'))).ok, false);
  assert.deepStrictEqual((await invoke('load-session', id)).session.messages, []);
  acknowledged = true;
  assert.strictEqual((await invoke('append-session', turn(id, 't1'))).ok, true);
  assert.deepStrictEqual(await invoke('delete-session', id), { ok: true, deleted: false });
  assert.strictEqual((await invoke('load-session', id)).ok, true);
  confirmed = true;
  assert.deepStrictEqual(await invoke('delete-session', id), { ok: true, deleted: true });
});
