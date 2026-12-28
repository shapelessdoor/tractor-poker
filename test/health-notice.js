/* 健康游戏忠告公共组件：纯 Node 假 DOM + 假时钟测试（无需 jsdom）
 *
 * 覆盖：
 *   - 每次页面加载展示 2 秒，随后 180ms 淡出并隐藏
 *   - 展示期间拦截真实输入，放行程序化（isTrusted=false）测试事件
 *   - BFCache pageshow.persisted 重放完整 2 秒
 *   - visibilitychange 隐藏时暂停、可见时恢复剩余时间
 *   - 再次 show() 重置计时；不访问 cookie/localStorage/sessionStorage
 *
 * 运行：node test/health-notice.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const code = fs.readFileSync(path.join(ROOT, 'js/health-notice.js'), 'utf8');

let pass = 0, fail = 0;
function ok(cond, msg) {
  if (cond) { pass++; console.log('  ok    ' + msg); }
  else { fail++; console.log('  FAIL  ' + msg); }
}
function section(title) { console.log('\n== ' + title + ' =='); }

function makeHarness() {
  let now = 0;
  let nextTimerId = 1;
  const timers = new Map();

  function setTimeoutFake(fn, delay) {
    const id = nextTimerId++;
    timers.set(id, { id, fn, delay: Number(delay) || 0, due: now + (Number(delay) || 0) });
    return id;
  }
  function clearTimeoutFake(id) { timers.delete(id); }
  function advance(ms) {
    const target = now + ms;
    for (;;) {
      let next = null;
      timers.forEach((t) => {
        if (t.due <= target && (!next || t.due < next.due || (t.due === next.due && t.id < next.id))) next = t;
      });
      if (!next) break;
      timers.delete(next.id);
      now = next.due;
      next.fn();
    }
    now = target;
  }

  const classSet = new Set();
  function Evented() {
    this._listeners = Object.create(null);
  }
  Evented.prototype.addEventListener = function (type, fn) {
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  };
  Evented.prototype.dispatch = function (type, ev) {
    const list = this._listeners[type] || [];
    for (let i = 0; i < list.length; i++) list[i](ev || {});
  };

  const notice = new Evented();
  notice.hidden = false;
  notice.offsetWidth = 0;
  notice._attrs = Object.create(null);
  notice.classList = {
    add: function (c) { classSet.add(c); },
    remove: function () { for (let i = 0; i < arguments.length; i++) classSet.delete(arguments[i]); },
    contains: function (c) { return classSet.has(c); }
  };
  notice.setAttribute = function (k, v) { notice._attrs[k] = String(v); };
  notice.getAttribute = function (k) { return Object.prototype.hasOwnProperty.call(notice._attrs, k) ? notice._attrs[k] : null; };
  notice.removeAttribute = function (k) { delete notice._attrs[k]; };
  notice.focus = function () { doc.activeElement = notice; };
  notice.blur = function () { if (doc.activeElement === notice) doc.activeElement = null; };
  notice.contains = function (el) { return el === notice; };

  const doc = new Evented();
  doc.readyState = 'complete';
  doc.hidden = false;
  doc.activeElement = null;
  doc.getElementById = function (id) { return id === 'healthGameNotice' ? notice : null; };
  Object.defineProperty(doc, 'cookie', {
    get: function () { throw new Error('forbidden cookie access'); },
    set: function () { throw new Error('forbidden cookie access'); }
  });

  const win = new Evented();
  const ctx = {
    document: doc,
    window: win,
    setTimeout: setTimeoutFake,
    clearTimeout: clearTimeoutFake,
    console: console,
    Date: { now: function () { return now; } }
  };
  Object.defineProperty(ctx, 'localStorage', {
    get: function () { throw new Error('forbidden localStorage access'); }
  });
  Object.defineProperty(ctx, 'sessionStorage', {
    get: function () { throw new Error('forbidden sessionStorage access'); }
  });

  vm.runInNewContext(code, ctx, { filename: 'js/health-notice.js' });
  return {
    notice: notice,
    doc: doc,
    win: win,
    api: win.HealthGameNotice,
    advance: advance,
    timerCount: function () { return timers.size; },
    now: function () { return now; }
  };
}

function fakeEvent(isTrusted) {
  return {
    isTrusted: isTrusted,
    prevented: false,
    stopped: false,
    immediateStopped: false,
    preventDefault: function () { this.prevented = true; },
    stopPropagation: function () { this.stopped = true; },
    stopImmediatePropagation: function () { this.immediateStopped = true; }
  };
}

/* ---------- 1. 初始展示与 2 秒 + 180ms 时序 ---------- */
section('首屏 2 秒展示与淡出');
{
  const h = makeHarness();
  ok(h.api && h.api.durationMs === 2000, '暴露 HealthGameNotice 且时长为 2000ms');
  ok(h.api.isActive() === true, '脚本加载后立即进入 active 状态');
  ok(h.notice.hidden === false && h.notice.classList.contains('is-counting'),
     '遮罩立即可见并开始进度动画');
  ok(h.notice.getAttribute('aria-hidden') === null, '初始移除 aria-hidden（对辅助技术可见）');
  ok(h.doc.activeElement === h.notice, '遮罩获得焦点（在遮罩内时允许）');
  ok(h.timerCount() === 1, '仅安排一个展示计时器');

  h.advance(1999);
  ok(h.api.isActive() === true && h.notice.hidden === false &&
     !h.notice.classList.contains('is-leaving'), '1999ms 时仍完整显示');
  h.advance(1);
  ok(h.notice.classList.contains('is-leaving') && !h.notice.classList.contains('is-counting') &&
     h.notice.hidden === false, '2000ms 时进入 is-leaving 淡出阶段');
  ok(h.timerCount() === 1, '安排 180ms 淡出计时器');
  h.advance(179);
  ok(h.notice.hidden === false, '淡出 179ms 时仍未隐藏');
  h.advance(1);
  ok(h.notice.hidden === true && h.api.isActive() === false &&
     !h.notice.classList.contains('is-leaving') && !h.notice.classList.contains('is-counting'),
     '2000+180ms 后隐藏并清理状态');
  ok(h.notice.getAttribute('aria-hidden') === 'true', '隐藏后 aria-hidden=true');
  ok(h.doc.activeElement === null, '隐藏时释放焦点');
  ok(h.timerCount() === 0, '隐藏后无残留计时器');
}

/* ---------- 2. 真实输入拦截 vs 程序化事件 ---------- */
section('输入拦截');
{
  const h = makeHarness();
  const click = fakeEvent(true);
  h.doc.dispatch('click', click);
  ok(click.prevented && click.stopped && click.immediateStopped,
     'active 期间真实 click 被 preventDefault/stopPropagation/stopImmediatePropagation');
  const key = fakeEvent(true);
  h.doc.dispatch('keydown', key);
  ok(key.prevented && key.stopped, 'active 期间真实 keydown 被拦截');
  const wheel = fakeEvent(true);
  h.doc.dispatch('wheel', wheel);
  ok(wheel.prevented, 'active 期间真实 wheel 被拦截');

  const testClick = fakeEvent(false);
  h.doc.dispatch('click', testClick);
  ok(!testClick.prevented && !testClick.stopped && !testClick.immediateStopped,
     '程序化测试事件（isTrusted=false）不被拦截');

  const noFlag = fakeEvent(undefined);
  h.doc.dispatch('keydown', noFlag);
  ok(noFlag.prevented, '非测试事件缺失 isTrusted=false 时仍按真实输入拦截（保守策略）');

  h.advance(2000 + 180);
  const after = fakeEvent(true);
  h.doc.dispatch('click', after);
  ok(!after.prevented && !after.stopped, '遮罩隐藏后不再拦截真实输入');
}

/* ---------- 3. BFCache 重放 ---------- */
section('BFCache（pageshow.persisted）');
{
  const h = makeHarness();
  h.advance(2000 + 180);
  ok(h.notice.hidden === true && h.api.isActive() === false, '首次展示已结束');

  h.win.dispatch('pageshow', { persisted: false });
  ok(h.notice.hidden === true && h.api.isActive() === false,
     '普通 pageshow（persisted=false）不重放');

  h.win.dispatch('pageshow', { persisted: true });
  ok(h.notice.hidden === false && h.api.isActive() === true &&
     h.notice.classList.contains('is-counting'), 'pageshow.persisted=true 重新展示并重头计时');
  ok(h.notice.getAttribute('aria-hidden') === null, '重放后移除 aria-hidden（对辅助技术可见）');
  const click = fakeEvent(true);
  h.doc.dispatch('click', click);
  ok(click.prevented, 'BFCache 重放期间再次拦截真实输入');
  h.advance(1999);
  ok(h.notice.hidden === false && !h.notice.classList.contains('is-leaving'), '重放后 1999ms 仍显示');
  h.advance(1 + 180);
  ok(h.notice.hidden === true && h.api.isActive() === false, '重放后 2 秒 + 180ms 隐藏');
}

/* ---------- 4. 可见性暂停/恢复 ---------- */
section('visibilitychange 暂停与恢复');
{
  const h = makeHarness();
  h.advance(500);
  h.doc.hidden = true;
  h.doc.dispatch('visibilitychange', {});
  ok(h.timerCount() === 0, '切入后台后暂停计时（清除 timer）');
  h.advance(5000);
  ok(h.notice.hidden === false && h.api.isActive() === true,
     '后台停留 5 秒不推进/不隐藏');

  h.doc.hidden = false;
  h.doc.dispatch('visibilitychange', {});
  ok(h.timerCount() === 1, '恢复可见后重新安排剩余时间计时器');
  h.advance(1499);
  ok(h.notice.hidden === false && !h.notice.classList.contains('is-leaving'),
     '恢复后 1499ms 仍未结束（剩余约 1500ms）');
  h.advance(1);
  ok(h.notice.classList.contains('is-leaving'), '剩余 1500ms 到达后进入淡出');
  h.advance(180);
  ok(h.notice.hidden === true && h.api.isActive() === false, '淡出后隐藏');
}

/* ---------- 5. 后台打开首屏 / 手动 show 重置 ---------- */
section('后台打开与重复 show');
{
  const h = makeHarness();
  h.advance(1000);
  h.api.show();
  ok(h.api.isActive() === true && h.notice.hidden === false, '手动 show() 重置展示');
  h.advance(1999);
  ok(h.notice.hidden === false && !h.notice.classList.contains('is-leaving'),
     'show() 后重新完整计时 2000ms');
  h.advance(1 + 180);
  ok(h.notice.hidden === true, 'show() 后完整隐藏');

  // 模拟页面在后台加载：boot 时 document.hidden=true，先显示但不计时
  const hiddenHarness = (function () {
    const h2 = makeHarness();
    // 这个 harness 启动时是可见的；通过切后台重置为初始场景
    h2.advance(2000 + 180);
    h2.doc.hidden = true;
    h2.api.show();
    return h2;
  })();
  ok(hiddenHarness.notice.hidden === false && hiddenHarness.api.isActive() === true &&
     hiddenHarness.timerCount() === 0, '后台调用 show() 时先显示遮罩但不启动计时');
  hiddenHarness.advance(5000);
  ok(hiddenHarness.notice.hidden === false, '后台停留不会自动消失');
  hiddenHarness.doc.hidden = false;
  hiddenHarness.doc.dispatch('visibilitychange', {});
  ok(hiddenHarness.timerCount() === 1, '切到前台后开始 2 秒计时');
  hiddenHarness.advance(1999);
  ok(hiddenHarness.notice.hidden === false && !hiddenHarness.notice.classList.contains('is-leaving'),
     '前台 1999ms 仍显示');
  hiddenHarness.advance(1 + 180);
  ok(hiddenHarness.notice.hidden === true, '前台满 2 秒并淡出后隐藏');
}

/* ---------- 6. dismiss 与静态约束 ---------- */
section('dismiss 与无持久化约束');
{
  const h = makeHarness();
  h.api.dismiss();
  ok(h.notice.hidden === true && h.api.isActive() === false && h.timerCount() === 0,
     'dismiss() 立即隐藏并清理计时器');
  h.advance(5000);
  ok(h.notice.hidden === true, 'dismiss 后计时器不会重新显示');
}
{
  const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  ok(!/localStorage|sessionStorage|document\.cookie/.test(stripped),
     '源码（去注释）不访问 localStorage/sessionStorage/document.cookie');
  ok(/var DURATION_MS = 2000;/.test(stripped) && /var FADE_MS = 180;/.test(stripped),
     '常量 DURATION_MS=2000、FADE_MS=180 与实现一致');
}

console.log('\nhealth-notice: passed=' + pass + ' failed=' + fail);
process.exit(fail ? 1 : 0);
