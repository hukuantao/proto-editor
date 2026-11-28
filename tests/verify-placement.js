/* 验证组件点击与拖放共用容器、顺序、锚点和重放逻辑。 */
'use strict';
var assert = require('assert');
var fs = require('fs');
var JSDOM = require('jsdom').JSDOM;
var html = '<!doctype html><body><div id="card" style="position:relative"><div id="list" style="display:flex;flex-direction:row"><button id="a">甲</button> <button id="b">乙</button></div></div></body>';
var dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
var w = dom.window, d = w.document, events = [], command, hit;
w.require = function () { return { ipcRenderer: { on: function (_, fn) { command = fn; }, sendToHost: function () { events.push(Array.from(arguments)); } } }; };
function rect(left, top, width, height) { return { left: left, top: top, right: left + width, bottom: top + height, width: width, height: height }; }
var card = d.querySelector('#card'), list = d.querySelector('#list'), a = d.querySelector('#a'), b = d.querySelector('#b');
card.getBoundingClientRect = function () { return rect(10, 20, 400, 200); };
list.getBoundingClientRect = function () { return rect(20, 30, 250, 80); };
a.getBoundingClientRect = function () { return rect(20, 30, 80, 30); };
b.getBoundingClientRect = function () { return rect(140, 30, 80, 30); };
d.elementFromPoint = function () { return hit || list; };
w.eval(fs.readFileSync('src/inject.js', 'utf8'));
d.dispatchEvent(new w.Event('DOMContentLoaded'));
// 选中手柄自身允许鼠标命中，放置命中检测仍必须穿透它。
var handle = d.querySelector('#pe-overlay .pe-se');
handle.style.pointerEvents = 'auto';
var originalHit = d.elementFromPoint;
d.elementFromPoint = function (x, y) {
  return handle.style.getPropertyValue('pointer-events') === 'none' ? originalHit(x, y) : handle;
};
function send(commandValue) { command(null, commandValue); }
function mouse(target, type, x, y) { var e = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }); target.dispatchEvent(e); return e; }
function latest() { return events.filter(function (entry) { return entry[0] === 'pe-patch'; }).at(-1)[1]; }
function transfer(type, x, y, token) {
  var e = new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(e, 'dataTransfer', { value: { types: ['text/plain'], getData: function () { return 'PE_COMPONENT:' + token; }, dropEffect: 'none' } });
  list.dispatchEvent(e); return e;
}
send({ cmd: 'prepare-component-drag', token: 't1', name: '按钮', html: '<button>新按钮</button>', placementMode: 'flow' });
transfer('dragover', 120, 40, 't1');
assert.ok(d.querySelector('#pe-insert-indicator'), '悬停时应显示插入指示线');
transfer('drop', 120, 40, 't1');
var patch = latest(), inserted = list.querySelector('[data-pe-insert]');
assert.ok(inserted && inserted.previousElementSibling === a && inserted.nextElementSibling === b, '横向列表在两项之间插入');
assert.strictEqual(patch.parentSelector, '#list');
assert.strictEqual(patch.index, Array.prototype.indexOf.call(list.childNodes, inserted));
assert.strictEqual(inserted.getAttribute('data-pe-insert'), patch.id, '实时节点使用稳定锚点');
assert.notStrictEqual(inserted.style.position, 'absolute', '默认保持布局流');
send({ cmd: 'place', name: '点击组件', html: '<span>点击</span>', placementMode: 'flow' });
hit = b; mouse(b, 'click', 160, 40);
var clickPatch = latest();
assert.strictEqual(clickPatch.parentSelector, '#list', '不可作为容器的按钮应回退到父级');
assert.ok(list.querySelector('[data-pe-insert="' + clickPatch.id + '"]'), '点击放置包含稳定锚点');
// 流式操作仍作为一步插入历史处理，撤销不会丢弃原有节点。
send({ cmd: 'history-apply', direction: 'undo', ids: [clickPatch.id], request: 'undo' });
assert.strictEqual(events.filter(function (entry) { return entry[0] === 'pe-history-result'; }).at(-1)[1].ok, true);
assert.strictEqual(list.querySelector('[data-pe-insert="' + clickPatch.id + '"]'), null);
send({ cmd: 'history-apply', direction: 'redo', ids: [clickPatch.id], request: 'redo' });
assert.ok(list.querySelector('[data-pe-insert="' + clickPatch.id + '"]'));
var replay = new JSDOM(html, { runScripts: 'outside-only' });
replay.window.__PE_NO_OBSERVER__ = true; replay.window.__PE_PATCHES__ = [patch, clickPatch];
replay.window.eval(fs.readFileSync('src/runtime.js', 'utf8'));
replay.window.document.dispatchEvent(new replay.window.Event('DOMContentLoaded'));
assert.strictEqual(replay.window.document.querySelector('#list').children.length, list.children.length, '保存重放恢复插入');
replay.window.close();

// 组件放置期间，覆盖层手柄不能触发原元件的缩放，并应穿透到其下容器。
send({ cmd: 'place', name: '手柄下方', html: '<i>手柄</i>', placementMode: 'flow' });
hit = b;
var countBeforeHandle = events.filter(function (entry) { return entry[0] === 'pe-patch'; }).length;
mouse(handle, 'mousedown', 160, 40); mouse(d, 'mousemove', 185, 40); mouse(d, 'mouseup', 185, 40);
assert.strictEqual(events.filter(function (entry) { return entry[0] === 'pe-patch'; }).length, countBeforeHandle, '放置时操作手柄不能误缩放已有元件');
mouse(handle, 'click', 160, 40);
var overlayPatch = latest();
assert.strictEqual(overlayPatch.parentSelector, '#list', '点击选中手柄应穿透到实际容器');
assert.ok(list.querySelector('[data-pe-insert="' + overlayPatch.id + '"]'));

// 反向 flex 仍按可见顺序放入两个元件之间。
var reversed = d.createElement('div'); reversed.id = 'reverse'; reversed.style.display = 'flex'; reversed.style.flexDirection = 'row-reverse';
var r1 = d.createElement('div'), r2 = d.createElement('div'); r1.id = 'r1'; r2.id = 'r2'; reversed.append(r1, d.createTextNode(' '), r2); d.body.appendChild(reversed);
reversed.getBoundingClientRect = function () { return rect(0, 200, 200, 50); };
r1.getBoundingClientRect = function () { return rect(120, 200, 60, 30); }; r2.getBoundingClientRect = function () { return rect(20, 200, 60, 30); };
hit = reversed; send({ cmd: 'place', name: '反向', html: '<span>新</span>', placementMode: 'flow' }); mouse(reversed, 'click', 100, 210);
assert.strictEqual(reversed.children[1].textContent, '新', 'row-reverse 在可见间隙插入');
reversed.style.flexDirection = 'column-reverse';
r1.getBoundingClientRect = function () { return rect(0, 300, 60, 30); }; r2.getBoundingClientRect = function () { return rect(0, 220, 60, 30); };
var old = reversed.children[1]; old.remove();
send({ cmd: 'place', name: '纵向', html: '<span>纵</span>', placementMode: 'flow' }); mouse(reversed, 'click', 20, 280);
assert.strictEqual(reversed.children[1].textContent, '纵', 'column-reverse 在可见间隙插入');

// flex 换行后按鼠标所在行命中，不应仅比较所有元素的横坐标。
var wrapped = d.createElement('div'); wrapped.id = 'wrapped'; wrapped.style.cssText = 'display:flex;flex-wrap:wrap';
var w1 = d.createElement('div'), w2 = d.createElement('div'), w3 = d.createElement('div'), w4 = d.createElement('div');
wrapped.append(w1, w2, w3, w4); d.body.appendChild(wrapped);
wrapped.getBoundingClientRect = function () { return rect(0, 400, 200, 120); };
w1.getBoundingClientRect = function () { return rect(0, 400, 70, 40); }; w2.getBoundingClientRect = function () { return rect(100, 400, 70, 40); };
w3.getBoundingClientRect = function () { return rect(0, 460, 70, 40); }; w4.getBoundingClientRect = function () { return rect(100, 460, 70, 40); };
hit = wrapped; send({ cmd: 'place', name: '换行', html: '<span>换</span>', placementMode: 'flow' }); mouse(wrapped, 'click', 85, 475);
assert.strictEqual(wrapped.children[3].textContent, '换', 'flex 换行时应插到第二行两项之间');

// 视觉次序由 order 决定；新节点与所指节点同组，已有节点不能被改写。
var ordered = d.createElement('div'); ordered.id = 'ordered'; ordered.style.display = 'flex';
var oa = d.createElement('div'), ob = d.createElement('div'), oc = d.createElement('div');
oa.id = 'oa'; ob.id = 'ob'; oc.id = 'oc'; oa.style.order = '2'; ob.style.order = '-1'; oc.style.order = '1';
ordered.append(oa, ob, oc); d.body.appendChild(ordered);
ordered.getBoundingClientRect = function () { return rect(0, 550, 300, 50); };
ob.getBoundingClientRect = function () { return rect(0, 550, 60, 40); };
oc.getBoundingClientRect = function () { return rect(100, 550, 60, 40); };
oa.getBoundingClientRect = function () { return rect(200, 550, 60, 40); };
hit = ordered; send({ cmd: 'place', name: '有序', html: '<span>序</span>', placementMode: 'flow' }); mouse(ordered, 'click', 80, 570);
var orderedNode = ordered.querySelector('[data-pe-insert]');
assert.strictEqual(orderedNode.style.order, '1', '新节点应采用右侧项的 order 并排在它之前');
assert.strictEqual(orderedNode.nextElementSibling, oc, '相同 order 内通过 DOM 次序插入');
assert.deepStrictEqual([oa.style.order, ob.style.order, oc.style.order], ['2', '-1', '1'], '原有组件 order 保持不变');
var orderedPatch = latest();

// 绝对定位的徽标不参与 flex 布局，不应抢占后续插入锚点。
var positionedBadge = d.createElement('div'); positionedBadge.style.position = 'absolute';
positionedBadge.getBoundingClientRect = function () { return rect(400, 550, 20, 20); };
ordered.insertBefore(positionedBadge, ordered.firstChild);
hit = ordered; send({ cmd: 'place', name: '避开徽标', html: '<span>流</span>', placementMode: 'flow' }); mouse(ordered, 'click', 180, 570);
var flowNode = Array.from(ordered.children).find(function (item) { return item.textContent === '流'; });
assert.strictEqual(flowNode.nextElementSibling, oa, '脱离布局流的元素不能干扰插入顺序');
flowNode.remove(); positionedBadge.remove();
var orderedReplay = new JSDOM('<!doctype html><body><div id="ordered" style="display:flex"><div id="oa" style="order:2"></div><div id="ob" style="order:-1"></div><div id="oc" style="order:1"></div></div></body>', { runScripts: 'outside-only' });
orderedReplay.window.__PE_NO_OBSERVER__ = true; orderedReplay.window.__PE_PATCHES__ = [orderedPatch];
orderedReplay.window.eval(fs.readFileSync('src/runtime.js', 'utf8'));
orderedReplay.window.document.dispatchEvent(new orderedReplay.window.Event('DOMContentLoaded'));
var replayNode = orderedReplay.window.document.querySelector('#ordered [data-pe-insert]');
assert.strictEqual(replayNode.style.order, '1', 'order 应写入补丁并在重放后保留');
assert.strictEqual(replayNode.nextElementSibling.id, 'oc');
orderedReplay.window.close(); orderedNode.remove();
ordered.style.flexDirection = 'row-reverse';
ob.getBoundingClientRect = function () { return rect(200, 550, 60, 40); };
oc.getBoundingClientRect = function () { return rect(100, 550, 60, 40); };
oa.getBoundingClientRect = function () { return rect(0, 550, 60, 40); };
send({ cmd: 'place', name: '反向顺序', html: '<span>反序</span>', placementMode: 'flow' }); mouse(ordered, 'click', 180, 570);
var orderedReverse = ordered.querySelector('[data-pe-insert]');
assert.strictEqual(orderedReverse.style.order, '1', '反向 flex 的视觉间隙仍按 order 插入');
assert.strictEqual(orderedReverse.nextElementSibling, oc);

// 纵向 flex 换列按横向位置确定所在列，再比较纵向中点。
var columns = d.createElement('div'); columns.id = 'columns'; columns.style.cssText = 'display:flex;flex-flow:column wrap;flex-direction:column;flex-wrap:wrap';
var columnNodes = Array.from({ length: 4 }, function () { return d.createElement('div'); });
columnNodes.forEach(function (node) { columns.appendChild(node); }); d.body.appendChild(columns);
columns.getBoundingClientRect = function () { return rect(0, 650, 200, 100); };
columnNodes.forEach(function (node, index) { node.getBoundingClientRect = function () { return rect(index < 2 ? 0 : 100, index % 2 ? 710 : 650, 60, 35); }; });
hit = columns; send({ cmd: 'place', name: '换列', html: '<span>列</span>', placementMode: 'flow' }); mouse(columns, 'click', 120, 695);
assert.strictEqual(columns.children[3].textContent, '列', '纵向 flex 换列应在目标列的两项间插入');

// 自由放置以前一帧真实盒子为原点，包含定位容器的边框和滚动。
var realRect = w.HTMLElement.prototype.getBoundingClientRect;
w.HTMLElement.prototype.getBoundingClientRect = function () {
  if (this.hasAttribute('data-pe-insert') && this.parentElement === card) {
    return rect(2 + (parseFloat(this.style.left) || 0), 18 + (parseFloat(this.style.top) || 0), 20, 20);
  }
  if (this.hasAttribute('data-pe-insert') && this.parentElement === d.body) {
    return rect(parseFloat(this.style.left) || 0, parseFloat(this.style.top) || 0, 20, 20);
  }
  return realRect.call(this);
};
hit = a; send({ cmd: 'place', name: '自由', html: '<button>自由</button>', placementMode: 'free' }); mouse(a, 'click', 80, 65);
var free = latest(), freeNode = card.querySelector('[data-pe-insert="' + free.id + '"]');
assert.strictEqual(free.parentSelector, '#card', '静态内部容器回退已定位祖先');
assert.strictEqual(freeNode.style.left, '78px'); assert.strictEqual(freeNode.style.top, '47px');
assert.ok(events.some(function (entry) { return entry[0] === 'pe-status' && /祖先|画布/.test(entry[1]); }), '回退时应提示');
assert.strictEqual(list.style.position, '', '不能修改静态容器的定位');
// body 静态时也根据实际原点定位，不依赖 body 自身是否是 containing block。
hit = d.body; send({ cmd: 'place', name: '画布', html: '<button>画布</button>', placementMode: 'free' }); mouse(d.body, 'click', 45, 70);
var bodyPatch = latest(), bodyNode = d.body.querySelector('[data-pe-insert="' + bodyPatch.id + '"]');
assert.strictEqual(bodyPatch.parentSelector, 'body'); assert.strictEqual(bodyNode.style.left, '45px'); assert.strictEqual(bodyNode.style.top, '70px');
// 模式切换时指示线不应残留。
hit = list; send({ cmd: 'prepare-component-drag', token: 't2', name: '按钮', html: '<button>新</button>', placementMode: 'flow' });
transfer('dragover', 120, 40, 't2'); assert.strictEqual(d.querySelector('#pe-insert-indicator').style.display, 'block');
send({ cmd: 'placement-mode', placementMode: 'free' }); assert.strictEqual(d.querySelector('#pe-insert-indicator').style.display, 'none');
dom.window.close();
console.log('组件放置、插入顺序及补丁重放检查通过');
