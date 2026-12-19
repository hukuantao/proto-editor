'use strict';
/*
 * 大 DOM 性能基准：在 jsdom 中加载注入层，模拟悬停、空移动与拖拽，输出每次事件的平均耗时。
 * 运行：node scripts/perf-benchmark.js   可用环境变量 PE_BENCH_NODES / PE_BENCH_STEPS 调整规模。
 */
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '..');
const NODES = Number(process.env.PE_BENCH_NODES || 2000);
const STEPS = Number(process.env.PE_BENCH_STEPS || 60);
const HOVER_COUNT = Number(process.env.PE_BENCH_HOVER || 400);

function buildDom() {
  const cells = [];
  for (let i = 0; i < NODES; i++) cells.push('<div class="cell" id="c' + i + '"><span>item ' + i + '</span></div>');
  return new JSDOM('<!doctype html><html><head></head><body><div id="grid">' + cells.join('') + '</div><div id="target">target</div></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true });
}

function mouse(win, target, type, x, y, button) {
  target.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: button || 0 }));
}

function run() {
  const dom = buildDom();
  const win = dom.window;
  const events = [];
  win.require = () => ({ ipcRenderer: { sendToHost: function () { events.push(arguments[0]); }, on: function () {} } });
  win.eval(fs.readFileSync(process.env.PE_BENCH_INJECT || path.join(root, 'src', 'inject.js'), 'utf8'));
  win.document.dispatchEvent(new win.Event('DOMContentLoaded'));
  const doc = win.document;
  const target = doc.getElementById('target');
  mouse(win, target, 'click', 10, 10);
  mouse(win, target, 'click', 10, 10);

  const result = { nodes: NODES, steps: STEPS, hoverCount: HOVER_COUNT, samples: {} };

  // 预热。
  for (let i = 0; i < 30; i++) mouse(win, doc, 'mousemove', 50 + i, 40);
  events.length = 0;

  // 1. 空闲 mousemove：没有任何交互状态。
  let t0 = performance.now();
  for (let i = 0; i < 1000; i++) mouse(win, doc, 'mousemove', 100 + (i % 500), 100 + (i % 300));
  result.samples.idleMove = { count: 1000, totalMs: +(performance.now() - t0).toFixed(2), avgMs: 0 };

  // 2. 悬停切换：每次 mouseover 到新节点后再移动一次。
  t0 = performance.now();
  for (let i = 0; i < HOVER_COUNT; i++) {
    const cell = doc.getElementById('c' + (i % NODES));
    mouse(win, cell, 'mouseover', 10, 10);
    mouse(win, doc, 'mousemove', 20, 20);
  }
  result.samples.hover = { count: HOVER_COUNT * 2, totalMs: +(performance.now() - t0).toFixed(2) };

  // 3. 拖拽：mousedown 后连续移动 STEPS 步再抬起。
  events.length = 0;
  t0 = performance.now();
  mouse(win, target, 'mousedown', 10, 10);
  for (let i = 1; i <= STEPS; i++) mouse(win, doc, 'mousemove', 10 + i, 10 + i);
  mouse(win, doc, 'mouseup', 10 + STEPS, 10 + STEPS);
  const dragMs = performance.now() - t0;
  result.samples.drag = { count: STEPS, totalMs: +dragMs.toFixed(2), patchMessages: events.filter(function (name) { return name === 'pe-patch'; }).length };

  // 4. 选中后的悬停测量（Alt 按住）。
  const other = doc.getElementById('c5');
  t0 = performance.now();
  for (let i = 0; i < HOVER_COUNT; i++) {
    mouse(win, other, 'mouseover', 10, 10);
    other.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Alt', bubbles: true }));
    mouse(win, doc, 'mousemove', 20, 20);
    other.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'Alt', bubbles: true }));
  }
  result.samples.altHover = { count: HOVER_COUNT, totalMs: +(performance.now() - t0).toFixed(2) };

  Object.keys(result.samples).forEach(function (key) {
    const s = result.samples[key];
    s.avgMs = +(s.totalMs / s.count).toFixed(3);
  });
  dom.window.close();
  return result;
}

const report = run();
console.log('大 DOM 性能基准（jsdom，相对参考值）');
console.log('节点数：' + report.nodes + '，拖拽步数：' + report.steps + '，悬停切换：' + report.hoverCount);
Object.keys(report.samples).forEach(function (key) {
  const s = report.samples[key];
  console.log('  ' + key.padEnd(10) + ' 事件 ' + String(s.count).padStart(5) + ' 次，总耗时 ' + s.totalMs + ' ms，平均 ' + s.avgMs + ' ms' + (s.patchMessages !== undefined ? '，补丁消息 ' + s.patchMessages : ''));
});
console.log(JSON.stringify(report));
