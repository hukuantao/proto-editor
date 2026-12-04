'use strict';
/* 测试用假 agent：读取 stdin 提示词，按其中的 FAKE_MODE 标记输出 Claude Code 格式的事件流。 */
// 探测可用性时主进程以 --version 启动且不关闭 stdin，必须立即应答，否则要等 5 秒超时才被判为不可用。
if (process.argv.includes('--version')) { process.stdout.write('fake-agent 0.0.0\n'); process.exit(0); }
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', function () {
  const mode = (/FAKE_MODE:([a-z-]+)/.exec(input) || [])[1] || 'success';
  const out = value => process.stdout.write(JSON.stringify(value) + '\n');
  out({ type: 'system', subtype: 'init', cwd: process.cwd() });
  if (mode === 'hang') { setInterval(function () {}, 1000); return; }
  if (mode === 'fail') { process.stderr.write('fake failure\n'); process.exit(3); }
  if (mode === 'auth') {
    out({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' });
    return;
  }
  if (mode === 'invalid') { out({ type: 'result', subtype: 'success', is_error: false, result: 'not json' }); return; }
  const data = { message: '已改为圆角', patches: [{ op: 'style', ref: 'r1', value: null, css: [{ property: 'border-radius', value: '12px' }], name: null, groups: null }] };
  if (mode === 'env') data.env = { runAsNode: process.env.ELECTRON_RUN_AS_NODE || null, cwd: process.cwd(), prompt: input.slice(0, 200) };
  out({ type: 'assistant', message: { content: [{ type: 'text', text: '处理中' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: data });
});
