'use strict';
/* 假 OpenAI 兼容服务：/v1/models 返回模型列表；/v1/chat/completions 以 SSE 返回把 r1 改成圆角的补丁。
 * Authorization 不是 Bearer sk-live-test 时返回 401。 */
const http = require('http');
module.exports = function start() {
  const requests = [];
  const server = http.createServer(function (req, res) {
    let body = '';
    req.on('data', function (chunk) { body += chunk; });
    req.on('end', function () {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: body });
      if (req.headers.authorization !== 'Bearer sk-live-test') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const result = JSON.stringify({ message: '已改为圆角', patches: [{ op: 'style', ref: 'r1', value: null, css: [{ property: 'border-radius', value: '12px' }], name: null, groups: null }] });
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        [result.slice(0, 20), result.slice(20)].forEach(function (piece) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n');
        });
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      resolve({ url: 'http://127.0.0.1:' + server.address().port + '/v1', requests: requests, close: function () { server.close(); } });
    });
  });
};
