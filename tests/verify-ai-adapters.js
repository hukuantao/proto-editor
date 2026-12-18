'use strict';
/* 适配器：参数固定、事件流解析为统一事件、只产生一个终止事件。 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const claude = require('../ai-adapters/claude'), codex = require('../ai-adapters/codex');
function feed(adapter, fixture, code, stderr) {
  const parser = adapter.createParser(), events = [];
  fs.readFileSync(path.join(__dirname, 'fixtures', 'ai', fixture), 'utf8').split(/\r?\n/).filter(Boolean)
    .forEach(line => events.push(...parser.line(line)));
  events.push(...parser.end(code, stderr || ''));
  return events;
}
function terminal(events) { return events.filter(e => e.type !== 'progress' && e.type !== 'delta'); }

const schema = { type: 'object' };
const claudeArgs = claude.buildArgs({ schema, schemaFile: '', workDir: 'W' });
assert.deepStrictEqual(claudeArgs, ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '',
  '--strict-mcp-config', '--setting-sources', 'user,project', '--settings', '{"disableAllHooks":true}',
  '--disable-slash-commands', '--no-session-persistence', '--include-partial-messages',
  '--json-schema', '{"type":"object"}']);
assert.deepStrictEqual(claude.buildArgs({ schema, schemaFile: '', workDir: 'W', model: 'opus' }),
  claudeArgs.concat(['--model', 'opus']));
assert.ok(!claudeArgs.includes('--bare'), '不能使用 --bare：它不读取 OAuth 登录');
// 回归：必须加载用户级设置（凭据在 ~/.claude/settings.json 的 env 里），且同时禁用 hooks，不得回退到 project 单源。
const sources = claudeArgs[claudeArgs.indexOf('--setting-sources') + 1];
assert.ok(sources.split(',').includes('user'), '设置来源必须包含 user，否则丢失 settings.json 里配置的凭据');
assert.notStrictEqual(sources, 'project', '不能回退为仅 project 设置来源');
assert.deepStrictEqual(JSON.parse(claudeArgs[claudeArgs.indexOf('--settings') + 1]), { disableAllHooks: true }, '加载用户设置时必须禁用 hooks');
assert.strictEqual(claudeArgs[claudeArgs.indexOf('--tools') + 1], '', '内置工具必须全部禁用');
assert.strictEqual(claude.needsSchemaFile, false);
assert.deepStrictEqual(codex.buildArgs({ schema, schemaFile: 'S.json', workDir: 'W' }),
  ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--output-schema', 'S.json', '-C', 'W', '-']);
assert.deepStrictEqual(codex.buildArgs({ schema, schemaFile: 'S.json', workDir: 'W', model: 'gpt-5' }),
  ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--output-schema', 'S.json', '-C', 'W', '-m', 'gpt-5', '-']);
assert.strictEqual(codex.needsSchemaFile, true);

let events = feed(claude, 'claude-auth-fail.jsonl', 1);
assert.deepStrictEqual(terminal(events), [{ type: 'error', code: 'auth', message: 'Not logged in · Please run /login' }], 'is_error 优先于 subtype');
assert.deepStrictEqual(events.filter(e => e.type === 'delta'), [{ type: 'delta', channel: 'text', text: 'Not logged in · Please run /login' }], '无流式事件时回退 assistant 文本');
events = feed(claude, 'claude-success.jsonl', 0);
assert.deepStrictEqual(terminal(events), [{ type: 'result', data: { message: '已改为圆角', patches: [] } }]);
assert.ok(events.some(e => e.type === 'progress'));
// 流式事件：文本与思考过程分别转成 delta，已流式输出过的文本不再从 assistant 事件重复发送。
let parser = claude.createParser();
assert.deepStrictEqual(parser.line('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"先想一想"}}}'),
  [{ type: 'delta', channel: 'thinking', text: '先想一想' }]);
assert.deepStrictEqual(parser.line('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"好的"}}}'),
  [{ type: 'delta', channel: 'text', text: '好的' }]);
assert.deepStrictEqual(parser.line('{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"先想一想"},{"type":"text","text":"好的"}]}}'),
  [{ type: 'progress', text: 'Claude Code 生成中' }], '已有流式增量时不重复发 delta');
parser = claude.createParser();
assert.deepStrictEqual(parser.line('{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"想"},{"type":"text","text":"说"}]}}'),
  [{ type: 'progress', text: 'Claude Code 生成中' }, { type: 'delta', channel: 'thinking', text: '想' }, { type: 'delta', channel: 'text', text: '说' }], '没有流式事件时从 assistant 内容回退');
parser = codex.createParser();
assert.deepStrictEqual(parser.line('{"type":"item.completed","item":{"type":"reasoning","text":"思考内容"}}'),
  [{ type: 'progress', text: 'Codex 思考中' }, { type: 'delta', channel: 'thinking', text: '思考内容' }]);
// 没有 structured_output 时退回 result 文本。
parser = claude.createParser();
assert.deepStrictEqual(parser.line('{"type":"result","is_error":false,"result":"{\\"message\\":\\"m\\",\\"patches\\":[]}"}'),
  [{ type: 'result', data: '{"message":"m","patches":[]}' }]);
assert.deepStrictEqual(parser.end(0, ''), [], '已终止后 end 不再产生事件');
parser = claude.createParser();
assert.deepStrictEqual(parser.line('not json'), []);
assert.strictEqual(parser.end(2, 'boom')[0].code, 'exit');
// 回归：无关的 authentication 字样不应判为认证失败；authentication_failed 仍判为 auth。
parser = claude.createParser();
assert.strictEqual(parser.end(1, 'authentication header present')[0].code, 'exit');
parser = claude.createParser();
assert.strictEqual(parser.end(1, 'authentication_failed')[0].code, 'auth');

events = feed(codex, 'codex-success.jsonl', 0);
assert.deepStrictEqual(terminal(events), [{ type: 'result', data: '{"message":"一加一等于二。","patches":[]}' }], '配置警告 item 不是失败');
events = feed(codex, 'codex-failed.jsonl', 1);
assert.deepStrictEqual(terminal(events), [{ type: 'error', code: 'auth', message: '401 Unauthorized: please run codex login' }]);
parser = codex.createParser();
parser.line('{"type":"turn.started"}');
assert.deepStrictEqual(parser.line('{"type":"turn.completed"}'), [{ type: 'error', code: 'parse', message: 'Codex 没有返回结果' }]);
parser = codex.createParser();
parser.line('{"type":"error","message":"stream disconnected"}');
const ended = parser.end(1, '');
assert.strictEqual(ended[0].code, 'exit'); assert.match(ended[0].message, /stream disconnected/);
// 回归：超时与 UUID 片段中的 401 不应判为认证失败；真正的登录提示仍判为 auth。
parser = codex.createParser();
assert.strictEqual(parser.end(1, 'timeout after 14012ms')[0].code, 'exit');
parser = codex.createParser();
assert.strictEqual(parser.end(1, 'trace 0192e401-7d2a-4c1b-9f3e-5a6b7c8d9e0f timed out')[0].code, 'exit');
parser = codex.createParser();
assert.strictEqual(parser.end(1, 'please run codex login')[0].code, 'auth');
console.log('AI 适配器参数与事件解析检查通过');
