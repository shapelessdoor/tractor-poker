/* 在线多人端到端测试：真实 server.js（HTTP + WebSocket）+ jsdom 页面
 *
 *   npm i jsdom      # 仅本测试需要，站点本身无任何构建 / 依赖
 *   node test/online.js
 *
 * 覆盖：
 *   1. 顶栏「联网」→ 开桌 → 落座大厅的「东南西北」四方炫酷标注
 *   2. 真人自选方位（转看客 → 自己换坐「西」）
 *   3. 坐「东」的玩家指定空位为机器人（二缺二：2 真人 + 2 机器人）
 *   4. 开局后的**转桌渲染**：自己的座位永远在下方，下一家永远在右
 *   5. 第 5 个真人自动变「看客」：四家手牌 + 底牌全明
 *   6. 一局打完 → 回顾从服务端读回，且磁盘上真的有 JSON 文件
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

let JSDOM, VirtualConsole;
try {
  const m = require('jsdom');
  JSDOM = m.JSDOM; VirtualConsole = m.VirtualConsole;
} catch (e) {
  console.log('SKIP：未安装 jsdom（npm i jsdom 后再运行本测试）');
  process.exit(0);
}

const ROOT = path.join(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- 极速牌局（服务端） ---- */
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-online-'));
process.env.SS_DATA = DATA_DIR;
process.env.SS_BOT_DELAY_MS = '1';
process.env.SS_PLAY_DELAY_MS = '30';
process.env.SS_TRICK_MS = '1';
process.env.SS_ABSENT_GRACE_MS = '500';   // 真人退出房间后 0.5 秒就由机器人接管
// 旧流程用例不等 15 秒思考；新的在线定主思考流程在后面的独立房间设置 4 秒验证。
process.env.SS_DECLARE_THINK_MS = '0';

const srv = require('../server.js');

let pass = 0, fail = 0;
function ok(c, m) {
  if (c) { pass++; console.log('  ok    ' + m); }
  else { fail++; console.log('  FAIL  ' + m); }
}
function section(t) { console.log('\n== ' + t + ' =='); }

async function waitUntil(fn, ms, label) {
  const t0 = Date.now();
  for (;;) {
    let v = false;
    try { v = fn(); } catch (e) { v = false; }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('等待超时：' + label);
    await sleep(20);
  }
}

let BASE = '';
let PORT = 0;
function listen() {
  return new Promise((resolve, reject) => {
    srv.server.listen(0, '127.0.0.1', () => {
      PORT = srv.server.address().port;
      BASE = 'http://127.0.0.1:' + PORT;
      resolve();
    });
    srv.server.on('error', reject);
  });
}

/* ---- 测试自己用的 HTTP 客户端（模拟其他真人） ---- */
function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(new URL(p, BASE), {
      method,
      headers: data
        ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
        : {}
    }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => {
        let j = null; try { j = JSON.parse(s); } catch (e) {}
        if (res.statusCode >= 400) reject(new Error((j && j.error) || ('HTTP ' + res.statusCode)));
        else resolve(j);
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/* ---- 注入页面的 fetch（走真实 HTTP） ---- */
function makeFetch() {
  return function (url, opts) {
    return new Promise((resolve, reject) => {
      const data = opts && opts.body;
      const req = http.request(new URL(url, BASE), {
        method: (opts && opts.method) || 'GET',
        headers: (opts && opts.headers) || {}
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            text: () => Promise.resolve(text)
          });
        });
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  };
}

/* ---- 注入页面的 WebSocket（Node 22+ 用内置 RFC 6455 客户端，Node 20 用测试客户端）----
 *
 * 不用 jsdom 自带的实现：细节不可控（尤其是 ping/pong 与 close code）。
 * 这里换掉之后顺便把每条连接登记下来，收尾时一次性关掉，
 * 免得残留连接把 srv.server.close() 拖住。 */
const TestWebSocket = require('./ws-client.js');
const BaseWebSocket = typeof globalThis.WebSocket === 'function' ? globalThis.WebSocket : TestWebSocket;
const liveWS = [];
class TrackedWS extends BaseWebSocket {
  constructor(url) {
    super(url);
    liveWS.push(this);
  }
}
TrackedWS.CONNECTING = 0;
TrackedWS.OPEN = 1;
TrackedWS.CLOSING = 2;
TrackedWS.CLOSED = 3;

/* ---- 把 <script src> 内联，便于 jsdom 直接执行 ---- */
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  .replace(/<script src="([^"]+)"><\/script>/g, (m, src) =>
    '<script>\n' +
    fs.readFileSync(path.join(ROOT, src), 'utf8').replace(/<\/script>/gi, '<\\/script>') +
    '\n</script>');

const pages = [];
function openPage() {
  const pageErrs = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => pageErrs.push(String((e && e.message) || e)));
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'http://127.0.0.1:' + PORT + '/',
    virtualConsole: vc,
    beforeParse(window) {
      window.fetch = makeFetch();
      // 页面里的 ws:// 地址由 location.host 拼出来，所以 url 必须带上端口
      window.WebSocket = TrackedWS;
      window.__errs = pageErrs;
      window.addEventListener('error', (ev) => pageErrs.push(String(ev.message || ev.error)));
      try {
        window.localStorage.setItem('ss-settings', JSON.stringify({
          difficulty: 'easy', trickDisplayMs: 0, partnerHuman: false,
          autoIntervalMs: 60, autoStrategy: 'follow',
          // 故意保留「定主思考」：本地思考循环被进在线房间掐断时，
          // G.thinking 必须被复位，否则操作栏会一直顶着「立即开始定主」。
          declareThinkMs: 15000
        }));
      } catch (e) { /* jsdom 版本差异 */ }
    }
  });
  dom.__errs = pageErrs;
  pages.push(dom);
  return dom;
}

const DIRS = ['E', 'N', 'W', 'S'];

(async function main() {
  try {
    await listen();

    /* ================= 1. 开桌 + 落座大厅 ================= */
    section('开桌 / 落座大厅（东南西北四方标注）');
    const A = openPage();
    const wA = A.window, dA = wA.document;
    await waitUntil(() => wA.ShuangShengApp && wA.ShuangShengApp.G.round, 10000, '页面 A 初始化');
    const GA = wA.ShuangShengApp.G;

    ok(!!dA.getElementById('btnOnline'), '顶栏有「联网」按钮');
    dA.getElementById('btnOnline').click();
    await waitUntil(() => !dA.getElementById('modalOnline').classList.contains('hidden'), 3000, '在线窗');
    ok(true, '点按钮弹出「开桌 / 加入」窗口');
    ok(!!dA.getElementById('joinCode') && !!dA.getElementById('btnCreateRoom') &&
       !!dA.getElementById('btnJoinRoom'), '窗口里有开桌表单与房间名加入表单');
    ok(!!dA.getElementById('roomList'), '加入按钮下面有「服务器现有房间」列表 #roomList');

    dA.getElementById('myName').value = '阿东';
    dA.getElementById('btnCreateRoom').click();
    await waitUntil(() => GA.online && Array.from(GA.netRoomCode || '').length === 2, 8000, '开桌');
    ok(true, '开桌成功，吉庆房间名 ' + GA.netRoomCode);
    const ROOM_A = GA.netRoomCode;      // 早记下来：离开房间时 G.netRoomCode 会被清空
    ok(GA.mySeat === 0, '第一个空位自动落座 → 我坐「东」（座位 0）');

    await waitUntil(() => !dA.getElementById('modalLobby').classList.contains('hidden'), 5000, '大厅弹窗');
    const seatEls = dA.querySelectorAll('#lobbyBody .lobby-seat');
    ok(seatEls.length === 4, '大厅列出 4 个方位卡，实际 ' + seatEls.length);
    const dirTxt = Array.from(seatEls).map((s) => (s.querySelector('.ls-dir') || {}).textContent);
    ok(dirTxt.join(',') === '东,北,西,南', '四方标注为「东 北 西 南」：' + dirTxt.join(','));
    ['e', 'n', 'w', 's'].forEach((k) => {
      ok(!!dA.querySelector('#lobbyBody .dir-badge.lg.dir-' + k),
        '「' + { e: '东', n: '北', w: '西', s: '南' }[k] + '」用的是炫酷方位徽章 .dir-badge.lg.dir-' + k);
    });
    ok(seatEls[0].classList.contains('me'), '东家卡标出「你」');
    ok(!!dA.querySelector('#lobbyBody .room-code'), '大厅显示可复制的房间名');
    ok(dA.getElementById('chipRoom').textContent.indexOf(GA.netRoomCode) !== -1,
      '状态条上的在线徽章带房间名：' + dA.getElementById('chipRoom').textContent);

    /* ================= 2. 第二个真人：自选方位 ================= */
    section('真人自选方位（落座 / 转看客 / 换位）');
    const B = openPage();
    const wB = B.window, dB = wB.document;
    await waitUntil(() => wB.ShuangShengApp && wB.ShuangShengApp.G.round, 10000, '页面 B 初始化');
    const GB = wB.ShuangShengApp.G;

    dB.getElementById('btnOnline').click();
    await waitUntil(() => !dB.getElementById('modalOnline').classList.contains('hidden'), 3000, 'B 的在线窗');
    await waitUntil(() => dB.querySelectorAll('#roomList .room-item').length > 0, 8000, '房间列表');
    const roomItems = dB.querySelectorAll('#roomList .room-item');
    ok(roomItems.length >= 1, '加入按钮下面列出服务器现有的房间，共 ' + roomItems.length + ' 个');
    const itemA = Array.from(roomItems).find((el) => el.getAttribute('data-room') === GA.netRoomCode);
    ok(!!itemA, '列表里能看到 A 刚开的吉庆房间名「' + GA.netRoomCode + '」');
    ok(!!itemA && /真人/.test(itemA.textContent) && /空 \d 位|看客|机器人/.test(itemA.textContent),
      '房间项标注了人员情况：' + (itemA ? itemA.textContent.replace(/\s+/g, ' ').trim() : ''));
    if (itemA) itemA.click();
    ok(dB.getElementById('joinCode').value === GA.netRoomCode, '点一下房间项自动填入房间名');
    dB.getElementById('myName').value = '小北';
    dB.getElementById('btnJoinRoom').click();
    await waitUntil(() => GB.online && GB.netRoomCode === GA.netRoomCode, 8000, 'B 加入房间');
    await waitUntil(() => GB.mySeat === 1, 5000, 'B 自动坐北');
    ok(GB.mySeat === 1, '第二个真人自动落在第一个空位「北」');

    await waitUntil(() => dB.querySelector('#lobbyBody [data-watch]'), 5000, '转看客按钮');
    dB.querySelector('#lobbyBody [data-watch]').click();
    await waitUntil(() => GB.isSpectator, 5000, 'B 转看客');
    ok(GB.isSpectator, '真人可以随时转成「看客」');

    await waitUntil(() => dB.querySelector('#lobbyBody [data-sit="W"]'), 5000, '空位可坐');
    dB.querySelector('#lobbyBody [data-sit="W"]').click();
    await waitUntil(() => GB.mySeat === 2, 5000, 'B 坐西');
    ok(GB.mySeat === 2, '看客自己选了「西」方落座');
    ok(dB.querySelector('#lobbyBody .lobby-seat[data-dir="W"]').classList.contains('me'),
      '西家卡标出「你」');
    ok(!dB.querySelector('#lobbyBody .lobby-seat[data-dir="N"]').classList.contains('me'),
      '原来的北家卡不再标「你」');

    /* ================= 3. 东家指定机器人（二缺二） ================= */
    section('坐「东」指定机器人玩家（二缺二）');
    // B 先转看客，把「西」空出来 → 验证「空位也能被指定成机器人」
    dB.querySelector('#lobbyBody [data-watch]').click();
    await waitUntil(() => GB.isSpectator && GA.netLobby.seats[2].empty, 5000, '西位空出');
    ok(GA.netLobby.seats[2].empty, 'B 转看客后「西」空出来');

    for (const idx of [1, 3]) {   // 北 / 南 空位 → 机器人
      const dir = DIRS[idx];
      const btn = dA.querySelector('#lobbyBody [data-bot="' + dir + '"][data-on="1"]');
      ok(!!btn, '坐东的玩家可以把「' + ['东', '北', '西', '南'][idx] + '」设成机器人');
      if (btn) btn.click();
      await waitUntil(() => GA.netLobby.seats[idx].isBot, 5000, dir + ' 变机器人');
    }
    ok(GA.netLobby.seats[1].isBot && GA.netLobby.seats[3].isBot, '北 / 南 都已是机器人');
    // 机器人同样走「二字文雅词」取名策略，且互不重复、互不撞真人名
    const botNames1 = [GA.netLobby.seats[1].name, GA.netLobby.seats[3].name];
    ok(botNames1.every((n) => n && Array.from(n).length === 2 && n !== '玩家'),
      '机器人名字是两个字的文雅词：' + botNames1.join(' / '));
    ok(botNames1[0] !== botNames1[1], '两台机器人的名字互不重复');
    ok(GA.netBots && GA.netBots[1] === true && GA.netBots[3] === true && GA.netBots[0] === false,
      '快照带 bots[] 标出机器人座位：' + JSON.stringify(GA.netBots));
    const NM0 = wA.ShuangShengNaming;
    ok(!!NM0 && GA.netBots && GA.netBots.every((b, i) => !b || NM0.isWenyaName(GA.netNames[i])),
      '机器人座位的名字都通过文雅词校验：' + GA.netNames.filter((n) => n).join(' / '));
    ok(GA.netLobby.seats[0].isMe && GA.netLobby.seats[2].empty, '东家是我 · 西位空着（二缺二里的空位）');
    ok(!!dA.querySelector('#lobbyBody [data-bot="W"][data-on="1"]'),
      '空着的「西」也能被东家指定成机器人（三缺一 / 二缺二都适配）');

    // B 自己坐回「西」→ 2 真人 + 2 机器人的「二缺二」开局
    dB.querySelector('#lobbyBody [data-sit="W"]').click();
    await waitUntil(() => GB.mySeat === 2 && !GB.isSpectator, 5000, 'B 坐回西');
    ok(GB.mySeat === 2 && !GB.isSpectator, 'B 坐回「西」→ 2 真人 + 2 机器人');

    /* ================= 4. 开局 + 转桌渲染 ================= */
    section('开局 · 屏幕转桌（自己在下方，下一家在右）');
    const startBtn = dA.querySelector('#btnLobbyStart');
    ok(!!startBtn && !startBtn.disabled, '四个方位都有人 / 机器人 → 东家可以开始');
    startBtn.click();
    await waitUntil(() => GA.round && GA.round.phase === 'declaring', 8000, '牌局开始');
    ok(true, '牌局进入定主阶段');
    // 机器人名字也是文雅词，光看名字分不出人机 → 牌桌名牌上必须挂 🤖
    ok(/🤖/.test((dA.getElementById('seat1') || {}).textContent || '') &&
       /🤖/.test((dA.getElementById('seat3') || {}).textContent || ''),
      '牌桌上两台机器人的名牌都挂 🤖 徽章');

    // 进在线房间会掐断本地思考循环，G.thinking 必须复位；本房间
    // SS_DECLARE_THINK_MS=0（跳过思考），所以定主阶段也没有「立即开始定主」。
    // 在线思考期的按钮/弹窗行为在后面的独立房间设置 4 秒验证。
    ok(!GA.thinking, '进入在线房间后 G.thinking 已复位（本地「定主思考」不会残留）');
    ok(!/立即开始定主/.test(dA.getElementById('actionbar').textContent),
      '在线定主阶段（本房间跳过定主思考）的操作栏不显示「立即开始定主」');

    // 我是东（seat0）→ 下方=东、右=北、上=西、左=南
    const badgeOf = (doc, id) => doc.querySelector('#' + id + ' .dir-badge');
    ok(!!badgeOf(dA, 'seat1') && badgeOf(dA, 'seat1').classList.contains('dir-n'),
      'A（坐东）：屏幕右边挂「北」徽章');
    ok(!!badgeOf(dA, 'seat2') && badgeOf(dA, 'seat2').classList.contains('dir-w'),
      'A（坐东）：屏幕上方挂「西」徽章');
    ok(!!badgeOf(dA, 'seat3') && badgeOf(dA, 'seat3').classList.contains('dir-s'),
      'A（坐东）：屏幕左边挂「南」徽章');
    ok(!!dA.querySelector('#seat0 .seat-info') && !dA.querySelector('#seat0 .card'),
      'A 自己的座位在牌桌上也挂 seat-info 名牌（不重复画手牌）');
    ok(dA.querySelectorAll('#seat1 .card-back').length === 0 && !!dA.querySelector('#seat1 .seat-info'),
      '别家在桌上只挂名牌，不再画 card-back mini 牌背');
    ok(dA.querySelectorAll('#hand0 .card').length === 25, 'A 的 25 张手牌在下方手牌区');

    // 我是西（seat2）→ 下方=西、右=南、上=东、左=北
    await waitUntil(() => GB.round && GB.round.phase === 'declaring', 8000, 'B 也收到牌局');
    ok(!!badgeOf(dB, 'seat1') && badgeOf(dB, 'seat1').classList.contains('dir-s'),
      'B（坐西）：屏幕右边挂「南」徽章（转桌了）');
    ok(!!badgeOf(dB, 'seat2') && badgeOf(dB, 'seat2').classList.contains('dir-e'),
      'B（坐西）：屏幕上方挂「东」徽章');
    ok(!!badgeOf(dB, 'seat3') && badgeOf(dB, 'seat3').classList.contains('dir-n'),
      'B（坐西）：屏幕左边挂「北」徽章');
    ok(!!dB.querySelector('#seat0 .seat-info') && !dB.querySelector('#seat0 .card'),
      'B 自己的座位（西）在下方只挂 seat-info 名牌，不重复画手牌');
    ok(dB.querySelectorAll('#hand0 .card').length === 25, 'B 的 25 张手牌在下方手牌区');
    ok(dB.querySelectorAll('#seat2 .card-back').length === 0 && !!dB.querySelector('#seat2 .seat-info'),
      'B 眼里「东家」在屏幕上方只剩名牌（不再画牌背）');
    ok(wB.ShuangShengApp.d(2) === 0 && wB.ShuangShengApp.a(0) === 2, '换算函数 d()/a() 正确');

    // 牌局进行中重开落座大厅 → 只读，但随时能「离开房间」
    dA.getElementById('btnOnline').click();
    await waitUntil(() => !dA.getElementById('modalLobby').classList.contains('hidden'), 3000, '牌局中重开大厅');
    ok(/牌局进行中/.test(dA.getElementById('lobbyBody').textContent), '牌局进行中的大厅写明「牌局进行中」');
    ok(!dA.querySelector('#lobbyBody [data-sit]'), '牌局进行中，大厅不再提供「坐下」');
    ok(!dA.querySelector('#lobbyBody [data-bot]'), '牌局进行中，大厅不再提供「设为机器人」');
    ok(!dA.querySelector('#btnLobbyStart'), '牌局进行中，大厅不再提供「开始游戏」');
    ok(!!dA.querySelector('#btnLobbyLeave'), '牌局进行中仍可「离开房间」');
    ok(GA.netLobby && GA.netLobby.running === true, '牌局中的快照也带 lobby（running=true）');
    ok(Array.isArray(GA.netLobby.spectators), '牌局中的大厅也带看客名单');
    await sleep(900);                       // 让服务端再推几条快照
    ok(!dA.getElementById('modalLobby').classList.contains('hidden'),
      '大厅打开后**不会**被下一条快照拍掉（旧版 phase≠lobby 就强行关）');
    ok(/牌局进行中/.test(dA.getElementById('lobbyBody').textContent), '等了几拍之后大厅内容还在');
    dA.querySelector('#modalLobby [data-close]').click();
    await waitUntil(() => dA.getElementById('modalLobby').classList.contains('hidden'), 3000, '关闭大厅');
    ok(true, '关掉大厅回到牌桌');

    /* ================= 5. 第 5 个真人 → 看客 ================= */
    section('第 5 个真人 → 看客（四家手牌 + 底牌全明）');
    const C = openPage();
    const wC = C.window, dC = wC.document;
    await waitUntil(() => wC.ShuangShengApp && wC.ShuangShengApp.G.round, 10000, '页面 C 初始化');
    const GC = wC.ShuangShengApp.G;

    dC.getElementById('btnOnline').click();
    dC.getElementById('joinCode').value = GA.netRoomCode;
    dC.getElementById('myName').value = '老三';
    dC.getElementById('btnJoinRoom').click();
    await waitUntil(() => GC.online && GC.isSpectator, 8000, 'C 变看客');
    ok(GC.isSpectator, '座位满了 → 第 5 个真人直接标注成「看客」');
    ok(GC.mySeat === 0, '看客的屏幕仍以东家在下方（mySeat 归 0，只影响转桌）');
    ok(dC.body.classList.contains('spec-mode'), 'body 挂上 spec-mode（隐藏操作区）');

    await waitUntil(() => !dC.getElementById('specPanel').hidden, 5000, '看客面板');
    ok(true, '看客面板 #specPanel 打开');
    ok(dC.getElementById('handRow0').hidden, '看客没有自己的手牌行');
    /* 第 2 步：看客入口条 #specBar + 一键折叠 / 展开四家明牌 */
    ok(!dC.getElementById('specBar').hidden, '看客入口条 #specBar 显示');
    const specToggle = dC.getElementById('btnSpecToggle');
    ok(specToggle.textContent.trim() === '收起明牌' && specToggle.getAttribute('aria-expanded') === 'true',
      '看客入口条默认「收起明牌」且 aria-expanded=true');
    specToggle.click();
    ok(dC.getElementById('specPanel').hidden, '点「收起明牌」→ 折叠四家明牌面板');
    ok(specToggle.textContent.trim() === '展开明牌' && specToggle.getAttribute('aria-expanded') === 'false',
      '按钮文案切为「展开明牌」且 aria-expanded=false');
    specToggle.click();
    ok(!dC.getElementById('specPanel').hidden && specToggle.textContent.trim() === '收起明牌',
      '再点「展开明牌」→ 四家明牌恢复显示');
    /* 第 2 步：看客点状态条主牌药丸也能打开统一「本局信息」抽屉 */
    dC.getElementById('chipTrump').click();
    ok(!dC.getElementById('infoDrawer').classList.contains('hidden'),
      '看客点状态条主牌药丸 → 打开统一「本局信息」抽屉');
    const drawTxtC = dC.getElementById('infoDrawerBody').textContent;
    ok(/当前定主/.test(drawTxtC) && /本局得分/.test(drawTxtC) &&
       /对局概况/.test(drawTxtC) && /本房人员/.test(drawTxtC) &&
       drawTxtC.indexOf(GA.netRoomCode) >= 0,
      '看客抽屉含当前定主 / 本局得分 / 对局概况（含房间号）/ 本房人员');
    dC.getElementById('btnInfoDrawerClose').click();
    ok(dC.getElementById('infoDrawer').classList.contains('hidden'), '看客信息抽屉可关闭');
    const specBlocks = dC.querySelectorAll('#specHands .spec-block');
    ok(specBlocks.length === 4, '看客面板列出四家手牌，实际 ' + specBlocks.length);
    const faceCounts = Array.from(specBlocks)
      .map((b) => b.querySelectorAll('.seat-hand-face .card').length);
    ok(faceCounts.every((n) => n === 25), '四家手牌全是明牌且各 25 张：' + faceCounts.join(','));
    ok(!!dC.querySelector('#specHands .dir-badge.sm.dir-e') &&
       !!dC.querySelector('#specHands .dir-badge.sm.dir-n'),
      '看客面板里也带东南西北徽章');
    /* 顶部说明行 .spec-head（「👁 看客视角 · 房间 XXXX · 你没有手牌…」，含 #specRoom）
       与 #handToolbar1 里那句重复的看客说明，都按需求删掉 —— 面板里只剩四家明牌 */
    ok(!dC.querySelector('#specPanel .spec-head') && !dC.getElementById('specRoom'),
      '看客面板顶部说明行 .spec-head / #specRoom 已整体删除');
    const chipTxtC = (dC.getElementById('chipRoom') || {}).textContent || '';
    ok(chipTxtC.indexOf(GA.netRoomCode) >= 0,
      '房间名不再在面板里重复第二遍，改由状态条「房间」药丸承载 → ' + chipTxtC);
    ok(dC.getElementById('myInfo').innerHTML === '',
      '#handToolbar1 里的 #myInfo 已清空（看客没有「我」的信息条）');
    ok(dC.querySelectorAll('#seat1 .card-back').length === 0 && !!dC.querySelector('#seat1 .seat-info'),
      '看客在牌桌上看到四方名牌（不再画 card-back mini 牌背，四家明牌在下面面板）');
    ok(!!dC.querySelector('#seat0 .seat-info') && !!dC.querySelector('#seat2 .seat-info') &&
       !!dC.querySelector('#seat3 .seat-info'),
      '看客的牌桌上四方 seat-info 都有');

    /* ---- 「看底牌」按钮 + #modalSpecKitty 底牌弹窗已按需求**隐藏下线** ----
       按钮、弹窗、底牌渲染、对应样式规则都不再存在（不是留 display:none），
       看客面板只剩 header + 四家明牌两行 */
    ok(!dC.querySelector('#specPanel > .spec-block'),
      '看客面板不常驻底牌 .spec-block');
    ok(dC.querySelectorAll('#btnSpecKitty').length === 0,
      '看客面板上没有「看底牌」按钮 #btnSpecKitty（已隐藏下线）');
    ok(dC.querySelectorAll('#modalSpecKitty').length === 0,
      '「底牌」弹窗 #modalSpecKitty 已从页面移除');
    ok(dC.querySelectorAll('#specKitty').length === 0 &&
       dC.querySelectorAll('#specKittyCount').length === 0,
      '#specKitty / #specKittyCount 都不存在（底牌不再单独渲染）');
    ok(!dC.getElementById('specPanel').hidden,
      '看客面板本身仍在，四家明牌照常展示');

    /* ---- 记牌器：**标注与说明文字必须同源** ----
       原来两处各写一份判定，说明那份漏了「看客」→ 看客会「格子标着底牌、
       下面却写着不标注」自相矛盾。这里按实际计数反查文案是否一致。 */
    dC.getElementById('chipCounter').click();
    await waitUntil(() => !!dC.getElementById('counterBody').querySelector('.cnt-summary'), 4000, '看客记牌器');
    const cntSum = dC.getElementById('counterBody').querySelector('.cnt-summary').textContent;
    const cntNote = ((dC.getElementById('counterBody').querySelector('.rules-note')) || {}).textContent || '';
    const kittyN = +((/底牌\s*(\d+)/.exec(cntSum) || [])[1] || -1);
    ok(kittyN >= 0, '看客记牌器可打开，底牌计数 = ' + kittyN + '（' + cntSum.replace(/\s+/g, ' ').trim() + '）');
    if (kittyN === 8) {
      ok(/一并标注/.test(cntNote) && !/没有拿到底牌/.test(cntNote),
        '标了 8 张 → 说明文字也说「一并标注」（不再自相矛盾）：' + cntNote.slice(0, 70));
    } else {
      ok(!/一并标注/.test(cntNote),
        '没标（暗置 / 还没扣下）→ 说明文字也不说「一并标注」：' + cntNote.slice(0, 70));
    }
    const cc = dC.querySelector('[data-close="modalCounter"]');
    if (cc) cc.click();
    ok(dC.getElementById('modalCounter').classList.contains('hidden'), '看客的记牌器可关闭');

    /* ---- 本房人员：看客自己**和在座真人**都要看得到同一份名单 ---- */
    await waitUntil(() => !dA.getElementById('memberCard').hidden &&
      /老三/.test(dA.getElementById('memberList').textContent), 8000, 'A 看到本房人员');
    ok(!dA.getElementById('memberCard').hidden, '**在座真人**右栏也有「👥 本房人员」卡片');
    const memTxtA = dA.getElementById('memberList').textContent;
    ok(/老三/.test(memTxtA), 'A 看到的名单里有看客 C：' + memTxtA.trim());
    ok(/老三/.test(memTxtA) && /在线/.test(memTxtA),
      '看客「老三」在本房人员里标成在线：' + memTxtA.trim());
    ok(dA.getElementById('memberCount').textContent.replace(/\s/g, '') === '真2·机2·看1',
      'A 看到的人数统计「真 · 机 · 看」：' + dA.getElementById('memberCount').textContent.trim());
    const rowsA = Array.from(dA.querySelectorAll('#memberList .mem-row'));
    const specRowsA = rowsA.filter((r) => r.classList.contains('spec'));
    ok(specRowsA.length === 1 && /老三/.test(specRowsA[0].textContent),
      '看客区只列「老三」一人：' + specRowsA.map((r) => r.textContent.trim()).join(' | '));
    ok(rowsA.some((r) => /阿东/.test(r.textContent)) && rowsA.some((r) => /小北/.test(r.textContent)),
      '四位在座玩家都出现在「四方座位」里：' + rowsA.map((r) => r.textContent.trim()).join(' | '));
    ok(rowsA.filter((r) => /🤖 机器人/.test(r.textContent)).length === 2,
      '两席机器人各自挂「🤖 机器人」徽章');
    ok(!specRowsA.some((r) => /小北/.test(r.textContent)),
      '坐在「西」的真人不会被误列成看客');
    ok(!dC.getElementById('memberCard').hidden, '看客自己右栏也有本房人员卡片');
    const memTxtC = dC.getElementById('memberList').textContent;
    ok(/老三（你）/.test(memTxtC),
      'C 在名单里被标成自己：' + memTxtC.trim());
    ok(/老三/.test(memTxtC) && /在线/.test(memTxtC),
      'C 看自己也是「在线」：' + memTxtC.trim());
    ok(/阿东/.test(memTxtC) && /小北/.test(memTxtC),
      'C 看得到四位在座玩家：' + memTxtC.trim());

    /* 看客的四家明牌 / 底牌要**展开**：整行铺开 + 牌面放大 + 手牌区放高
     * （jsdom 这边没有加载外部 css/style.css，getComputedStyle 拿不到级联结果，
     *   所以直接对样式表做契约断言 —— 与 test/dom.js 的做法一致） */
    const specCss = fs.readFileSync(path.join(ROOT, 'css/style.css'), 'utf8');
    ok(/\.seat-hand-face \{[^}]*max-width: none/.test(specCss),
      '看客明牌整行铺开（去掉旧的 190px 限宽）');
    ok(/\.seat-hand-face \.card \{[^}]*width: 46px; height: 66px/.test(specCss),
      '看客手牌牌面放大到 46×66（旧版 22×32 的小牌）');
    ok(!/body\.spec-mode \.hand-dock \{[^}]*(max-height|overflow)/
      .test(specCss.replace(/\/\*[\s\S]*?\*\//g, '')),
      '看客手牌区 = 自然内容高（62vh 上限与内部滚动已移除，同「只有侧栏可滚」契约）');
    ok(/body\.spec-mode \.hand-dock \.hand-toolbar[^{]*\{[^}]*display: none/.test(specCss),
      '看客模式 #handToolbar1 整条不显示（原规则只藏里面的 .hand-tools）');
    ok(!/\.spec-head\s*\{/.test(specCss),
      '.spec-head 样式规则已随顶部说明行一并删除（不是留 display:none）');
    ok(dC.querySelectorAll('#specKitty').length === 0,
      '看客底牌容器 #specKitty 已随「看底牌」功能一起下线');
    ok(/#specHands \{[^}]*display: grid[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/.test(specCss),
      '四家明牌排成两行（#specHands 是 2 列网格，原为一列四块）');
    ok(!/\.spec-actions\s*\{/.test(specCss) && !/\.spec-kitty\s*\{/.test(specCss),
      '「看底牌」按钮行 .spec-actions 与底牌块 .spec-kitty 的样式规则已移除');

    /* ================= 6. 真人自己出牌 + 退出房间 → 机器人接管 ================= */
    section('第一轮出牌：真人自己出牌（操作栏必须是「出牌」）');
    dA.getElementById('btnAuto').click();
    dB.getElementById('btnAuto').click();
    await waitUntil(() => GA.auto && GA.auto.on && GB.auto && GB.auto.on, 5000, '两家都开托管');
    ok(true, '两个真人各自开托管（托管由服务端执行），先把定主 / 扣底走完');

    // 托管一开，本房人员里对应座位立刻挂上「🤖托管」
    await waitUntil(() => /🤖托管/.test(dA.getElementById('memberList').textContent), 8000,
      '本房人员标出托管');
    const memRowsAuto = Array.from(dA.querySelectorAll('#memberList .mem-row'));
    const rowNamed = (n) => memRowsAuto.find((r) => r.textContent.indexOf(n) !== -1);
    ok(!!rowNamed('阿东') && /🤖托管/.test(rowNamed('阿东').textContent),
      '开了托管的真人 A 在本房人员里挂「🤖托管」：' +
      (rowNamed('阿东') ? rowNamed('阿东').textContent.trim() : '(没有阿东的行)'));
    ok(memRowsAuto.filter((r) => /🤖 机器人/.test(r.textContent))
      .every((r) => r.textContent.indexOf('托管') === -1),
      '机器人座位不会被标成托管（它们本来就是机器打的）');

    await waitUntil(() => GA.round && GA.round.phase === 'playing', 60000, '进入出牌阶段');
    ok(true, '牌局进入第一轮出牌阶段');
    ok(!/立即开始定主/.test(dA.getElementById('actionbar').textContent),
      '出牌阶段没有残留「立即开始定主」');

    // 关掉 A 的托管 → 服务端把出牌权交回真人，验证「出牌」按钮真的显示出来
    dA.getElementById('btnAuto').click();
    await waitUntil(() => !GA.auto.on, 5000, 'A 关掉托管');
    await waitUntil(() => GA.pendingType === 'play' && GA.pendingSeat === 0, 60000, '轮到 A 出牌');
    const barTxt = dA.getElementById('actionbar').textContent;
    ok(!!dA.getElementById('btnPlay'), '真人轮到自己出牌时显示「出牌」按钮');
    ok(!/立即开始定主/.test(barTxt), '「出牌」没有被「立即开始定主」盖住');
    dA.getElementById('btnAuto').click();          // 再开托管，把剩下的牌打完
    await waitUntil(() => GA.auto.on, 5000, 'A 重新开托管');

    /* ---- 真人退出房间 → 机器人接管 ---- */
    section('真人退出房间 → 机器人接管（相当于托管）');
    dB.getElementById('btnAuto').click();          // B 先关托管，否则分不清是谁在打
    await waitUntil(() => !GB.auto.on, 5000, 'B 关掉托管');
    dB.getElementById('btnOnline').click();
    await waitUntil(() => !dB.getElementById('modalLobby').classList.contains('hidden'), 3000, 'B 的大厅');
    ok(!!dB.getElementById('btnLobbyLeave'), '牌局进行中 B 也能「离开房间」');
    dB.getElementById('btnLobbyLeave').click();
    await waitUntil(() => !GB.online, 8000, 'B 离开房间');
    ok(!GB.online, '真人中途退出房间（座位保留，交给机器人）');

    // A 这边看到 B 的座位挂上「接管中」
    await waitUntil(() => GA.netAbsent && GA.netAbsent[2], 8000, 'B 的座位标记为接管中');
    ok(/接管中/.test(dA.getElementById('seat2').textContent),
      'A 眼里「西家」座位挂着「🤖接管中」徽章');

    // 本房人员要同步：B 还挂在名单里（座位没丢），但状态从「在线」翻成「掉线 + 接管中」
    await waitUntil(() => /接管中/.test(dA.getElementById('memberList').textContent), 8000,
      '本房人员标出接管中');
    const memAfterLeave = dA.getElementById('memberList').textContent;
    ok(/小北/.test(memAfterLeave) && /掉线/.test(memAfterLeave) && /接管中/.test(memAfterLeave),
      'B 离房后本房人员仍列着他，状态是「掉线 + 🤖接管中」：' + memAfterLeave.trim());
    ok(dA.getElementById('memberCount').textContent.replace(/\s/g, '') === '真2·机2·看1',
      'B 离房座位仍算真人席（同名可回来），计数不变：' +
      dA.getElementById('memberCount').textContent.trim());

    /* ---- 一局打完 → 服务端持久化的回顾 ---- */
    section('回顾 · 服务端持久化');
    await waitUntil(() => GA.phaseName === '本局结算', 90000, '一局打完');
    ok(true, 'B 退出后由机器人接管，第 1 局照样打完');
    await waitUntil(() => GA.history.length >= 1, 8000, '回顾读回');
    ok(GA.history.length >= 1, '客户端的回顾列表来自服务端，实际 ' + GA.history.length + ' 局');
    ok(Array.isArray(GA.history[0].log) && GA.history[0].log.length > 0,
      '回顾记录含完整出牌日志，共 ' + (GA.history[0].log || []).length + ' 轮');
    // 「回顾 · 已结束的局」块已删 → 第 1 局改从「统计」弹窗的历史表里看
    dA.getElementById('btnScore').click();
    await sleep(60);
    const scBody = dA.getElementById('scoreBody');
    const scRows = scBody ? scBody.querySelectorAll('.score-table tbody tr') : [];
    const scNo = scBody ? [...scBody.querySelectorAll('.score-table tbody tr td:first-child')]
      .map((e) => e.textContent.trim()) : [];
    ok(scRows.length >= 1 && scNo.indexOf('1') !== -1,
      '统计弹窗历史表列出第 1 局，实际局号 ' + JSON.stringify(scNo));
    const scClose = dA.querySelector('[data-close="modalScore"]');
    if (scClose) scClose.click();

    const recs = await api('GET', '/api/records?code=' + GA.netRoomCode);
    ok(recs.records && recs.records.length >= 1, 'HTTP /api/records 返回记录');
    ok(recs.records[0].log && recs.records[0].log.length > 0, '服务端记录里有出牌日志');
    const diskFile = path.join(DATA_DIR, GA.netRoomCode, 'round-001.json');
    ok(fs.existsSync(diskFile), '磁盘上有 ' + path.relative(ROOT, diskFile));
    ok(JSON.parse(fs.readFileSync(diskFile, 'utf8')).round === 1, '落盘文件内容就是第 1 局');

    /* ================= 7. 离开房间回单机 ================= */
    section('离开房间 → 回到单机模式');
    ok(!!dA.getElementById('btnOnline'), '顶栏仍可回到在线入口');
    wA.ShuangShengApp.leaveOnline();
    await waitUntil(() => !GA.online && GA.round, 8000, '回到单机');
    ok(!GA.online, '已退出在线模式');
    ok(!dA.body.classList.contains('online-mode'), 'body 上的 online-mode 已摘掉');
    ok(!dA.body.classList.contains('spec-mode'), 'body 上的 spec-mode 已摘掉');
    ok(dA.querySelectorAll('#hand0 .card').length > 0, '单机牌局重新跑起来，手牌在下方');

    /* ================= 8. 反复进出房间 ================= */
    section('反复进出房间（「在线多人」不再卡在「正在等待房间状态」）');
    const codeX = ROOM_A;
    const rejoin = async (tag, leaveIt) => {
      dA.getElementById('btnOnline').click();
      await waitUntil(() => !dA.getElementById('modalOnline').classList.contains('hidden'), 3000, '在线窗 ' + tag);
      dA.getElementById('joinCode').value = codeX;
      dA.getElementById('myName').value = '阿东';
      dA.getElementById('btnJoinRoom').click();
      await waitUntil(() => GA.online && GA.netRoomCode === codeX, 8000,
        '第 ' + tag + ' 次进房（在线窗报错：' +
        ((dA.getElementById('onlineErr') || {}).textContent || '无') + '）');
      // 关键回归：点「在线多人」打开的大厅必须有内容，不能一直「正在等待房间状态」
      dA.getElementById('btnOnline').click();
      await waitUntil(() => !dA.getElementById('modalLobby').classList.contains('hidden'), 3000, '大厅 ' + tag);
      await waitUntil(() => !/正在等待房间状态/.test(dA.getElementById('lobbyBody').textContent),
        8000, '大厅有内容 ' + tag);
      const lbTxt = dA.getElementById('lobbyBody').textContent;
      ok(!/正在等待房间状态/.test(lbTxt), '第 ' + tag + ' 次进房，「在线多人」打开的大厅有内容');
      ok(lbTxt.indexOf('阿东') !== -1, '第 ' + tag + ' 次进房，大厅里能看到自己「阿东」落座');
      ok(lbTxt.indexOf('离开房间') !== -1, '第 ' + tag + ' 次进房，大厅里仍可「离开房间」');
      const sp = GA.netSpectators || [];
      ok(sp.filter((n) => n === '阿东').length === 0,
        '第 ' + tag + ' 次进房，看客名单里没有「阿东」的幽灵：' + JSON.stringify(sp));
      ok(new Set(sp).size === sp.length, '第 ' + tag + ' 次进房，看客名单没有重复项：' + JSON.stringify(sp));
      const lvb = dA.getElementById('btnLobbyLeave');
      ok(!!lvb, '第 ' + tag + ' 次进房有「离开房间」按钮');
      if (leaveIt) {
        if (lvb) lvb.click();
        await waitUntil(() => !GA.online, 8000, '第 ' + tag + ' 次离开');
        ok(!GA.online, '第 ' + tag + ' 次离开房间成功');
      }
    };
    for (let i = 1; i <= 3; i++) await rejoin(String(i), true);

    // 最后再进一次（不退），确认名单里只有真围观的那位，没有进出留下的同名残留
    await rejoin('末', false);
    await waitUntil(() => Array.isArray(GA.netSpectators), 5000, '拿到看客名单');
    const spFinal = GA.netSpectators || [];
    ok(spFinal.indexOf('老三') >= 0, '真正围观的「老三」还在名单里：' + JSON.stringify(spFinal));
    ok(spFinal.filter((n) => n === '阿东').length === 0,
      '反复进出 4 轮后看客名单没有「阿东」幽灵：' + JSON.stringify(spFinal));
    ok(new Set(spFinal).size === spFinal.length, '反复进出后看客名单无重复：' + JSON.stringify(spFinal));
    ok(spFinal.length <= 2, '看客名单总人数 ' + spFinal.length + '（没有越攒越多）');
    ok(/老三/.test(dA.getElementById('memberList').textContent),
      '右栏「本房人员」列出老三：' + dA.getElementById('memberList').textContent.trim());
    const specRowsEnd = Array.from(dA.querySelectorAll('#memberList .mem-row'))
      .filter((r) => r.classList.contains('spec'));
    ok(specRowsEnd.length === 1 && /老三/.test(specRowsEnd[0].textContent),
      '反复进出 4 轮后看客区仍只有「老三」，没有同名幽灵：' +
      specRowsEnd.map((r) => r.textContent.trim()).join(' | '));

    /* ================= 9. 在线定主两阶段（房间设置 / 定主思考） ================= */
    section('在线定主两阶段 · 房间设置 / 定主思考 / 提前定主 / 机器人优先');
    const P1 = openPage();
    const w1 = P1.window, d1 = w1.document;
    await waitUntil(() => w1.ShuangShengApp && w1.ShuangShengApp.G.round, 10000, '页面 P1 初始化');
    const G1 = w1.ShuangShengApp.G;
    d1.getElementById('btnOnline').click();
    await waitUntil(() => !d1.getElementById('modalOnline').classList.contains('hidden'), 3000, 'P1 在线窗');
    d1.getElementById('myName').value = '阿思';
    d1.getElementById('btnCreateRoom').click();
    await waitUntil(() => G1.online && Array.from(G1.netRoomCode || '').length === 2, 8000, 'P1 开桌');
    await waitUntil(() => !d1.getElementById('modalLobby').classList.contains('hidden'), 5000, 'P1 大厅');
    const ROOM_B = G1.netRoomCode;
    ok(G1.mySeat === 0, 'P1 开桌坐东');

    const P2 = openPage();
    const w2 = P2.window, d2 = w2.document;
    await waitUntil(() => w2.ShuangShengApp && w2.ShuangShengApp.G.round, 10000, '页面 P2 初始化');
    const G2 = w2.ShuangShengApp.G;
    d2.getElementById('btnOnline').click();
    await waitUntil(() => !d2.getElementById('modalOnline').classList.contains('hidden'), 3000, 'P2 在线窗');
    d2.getElementById('joinCode').value = ROOM_B;
    d2.getElementById('myName').value = '阿北';
    d2.getElementById('btnJoinRoom').click();
    await waitUntil(() => G2.online && G2.netRoomCode === ROOM_B, 8000, 'P2 加入房间');
    await waitUntil(() => G2.mySeat === 1, 5000, 'P2 坐北');
    ok(G2.mySeat === 1, 'P2 加入后自动坐北（座位 1）');

    for (const dir of ['W', 'S']) {
      const b = d1.querySelector('#lobbyBody [data-bot="' + dir + '"][data-on="1"]');
      ok(!!b, '东家 P1 可把「' + dir + '」空位设为机器人');
      if (b) b.click();
      const idx = dir === 'W' ? 2 : 3;
      await waitUntil(() => G1.netLobby && G1.netLobby.seats[idx].isBot, 5000, dir + ' 变机器人');
    }
    ok(G1.netLobby.seats[2].isBot && G1.netLobby.seats[3].isBot,
      '西 / 南两席为机器人 → 2 真人 + 2 机器人开局');

    // 在线房间设置的定主思考时长：默认 0（环境变量）→ 东家改为 4000 → 所有客户端同步
    await waitUntil(() => G1.declareThinkMs === 0 && G2.declareThinkMs === 0, 5000,
      '在线默认定主思考 0 同步');
    ok(d1.getElementById('declareThink').value === '0' &&
       d2.getElementById('declareThink').value === '0',
      '在线默认定主思考 0 同步到双方设置输入框');
    const dk1 = d1.getElementById('declareThink');
    dk1.value = '4000';
    dk1.dispatchEvent(new w1.Event('change'));
    await waitUntil(() => G1.declareThinkMs === 4000 && G2.declareThinkMs === 4000 &&
      d2.getElementById('declareThink').value === '4000', 5000, '东家设置定主思考 4000 广播');
    ok(true, '东家在房间设置改定主思考=4000 毫秒 → 双方快照与输入框同步');

    const dk2 = d2.getElementById('declareThink');
    dk2.value = '500';
    dk2.dispatchEvent(new w2.Event('change'));
    await waitUntil(() => G2.declareThinkMs === 4000 && dk2.value === '4000', 5000,
      '非东家设置被拒并回滚');
    ok(true, '非东家改定主思考被服务端拒绝 → 客户端回滚到房间值 4000');

    const startB = d1.querySelector('#btnLobbyStart');
    ok(!!startB && !startB.disabled, '两真人两机器人 → 东家可开始');
    startB.click();
    await waitUntil(() => G1.round && G1.round.phase === 'declaring' && G1.thinking, 8000,
      'P1 进入定主思考');
    await waitUntil(() => G2.round && G2.round.phase === 'declaring' && G2.thinking, 8000,
      'P2 进入定主思考');
    ok(G1.phaseName === '定主思考' && G2.phaseName === '定主思考',
      '在线开局双方都进入「定主思考」子阶段');
    ok(/定主思考/.test(d1.getElementById('actionbar').textContent) &&
       /立即开始定主/.test(d1.getElementById('actionbar').textContent) &&
       !!d1.getElementById('btnThinkSkip'),
      'P1 思考阶段显示倒计时与「立即开始定主」按钮');
    ok(!!d2.getElementById('btnThinkSkip'), 'P2 思考阶段也有自己的「立即开始定主」按钮');
    ok(d1.getElementById('modalDeclare').classList.contains('hidden') &&
       d2.getElementById('modalDeclare').classList.contains('hidden'),
      '在线定主思考期间双方都不会自动弹出定主窗');
    ok(G1.pendingType === null && G1.pendingSeat === null &&
       G2.pendingType === null && G2.pendingSeat === null,
      '服务端思考阶段不下发 pending（不会自动开窗）');
    const sec0 = G1.thinkingSec;
    ok(sec0 >= 3, '客户端按快照剩余毫秒显示倒计时：' + sec0 + ' 秒');

    // P1 点击「立即开始定主」：只本人弹窗，P2 继续倒计时，机器人仍不动
    d1.getElementById('btnThinkSkip').click();
    await waitUntil(() => !d1.getElementById('modalDeclare').classList.contains('hidden'), 2000,
      'P1 提前弹定主窗');
    ok(G1.earlyDeclareOpen && G1.thinking, 'P1 点「立即开始定主」只打开本人弹窗，思考继续');
    ok(!G2.earlyDeclareOpen && d2.getElementById('modalDeclare').classList.contains('hidden'),
      'P2 没有被 P1 的点击带着弹窗，继续倒计时');
    ok(!G1.round.bestDeclaration && G1.declareActed[2] === false && G1.declareActed[3] === false,
      '思考阶段机器人尚未行动，当前没有最强定主');
    d1.getElementById('btnPassDeclare').click();
    await waitUntil(() => G1.declareActed[0] === true &&
      d1.getElementById('modalDeclare').classList.contains('hidden'), 4000, 'P1 提前过生效');
    await sleep(60);
    ok(G1.thinking && G2.thinking, 'P1 提前过后双方仍在定主思考倒计时（不提前结束）');
    ok(!G2.earlyDeclareOpen && d2.getElementById('modalDeclare').classList.contains('hidden'),
      'P2 仍未被弹窗打扰');
    ok(/你已完成定主 \/ 过/.test(d1.getElementById('actionbar').textContent),
      'P1 操作栏提示已完成定主/过，等待倒计时');

    // P2 也点「立即开始定主」，但暂不提交：倒计时继续并本地递减
    d2.getElementById('btnThinkSkip').click();
    await waitUntil(() => !d2.getElementById('modalDeclare').classList.contains('hidden'), 2000,
      'P2 提前弹定主窗');
    ok(G2.earlyDeclareOpen && G2.thinking, 'P2 点「立即开始定主」只打开本人弹窗');
    ok(d1.getElementById('modalDeclare').classList.contains('hidden'),
      'P1 已行动不会二次弹窗');
    await sleep(1000);
    ok(G1.thinking, 'P2 暂未提交，倒计时继续走满');
    ok(G1.thinkingSec < sec0,
      '客户端倒计时按快照重锚本地递减：' + sec0 + ' → ' + G1.thinkingSec + ' 秒');

    // 思考倒计时结束 → 关闭提前弹窗，机器人先行动，再给未行动的 P2 pending 自动弹窗
    await waitUntil(() => !G2.thinking && G2.round && G2.round.phase === 'declaring' &&
      G2.pendingType === 'declare' && G2.pendingSeat === 1, 12000, 'P2 收到定主中 pending');
    ok(G2.pendingType === 'declare' && G2.pendingSeat === 1,
      '思考结束后机器人走完，未行动真人 P2 成为 pending');
    ok(G2.declareActed[2] === true && G2.declareActed[3] === true,
      '服务端定主中两台机器人都已优先行动');
    ok(G2.declareActed[0] === true && G2.declareActed[1] === false,
      'P1 思考期已过保持 acted；P2 还未行动');
    ok(G2.earlyDeclareOpen === false, '思考倒计时结束未提交 → 提前打开标记被清理');
    ok(!d2.getElementById('modalDeclare').classList.contains('hidden'),
      '定主中 pending 轮到 P2 → 自动弹出 P2 的定主窗');
    ok(d1.getElementById('modalDeclare').classList.contains('hidden'),
      'P1 不会二次弹出定主窗');
    ok(!d1.getElementById('btnThinkSkip') && !d2.getElementById('btnThinkSkip'),
      '思考结束后双方都没有「立即开始定主」残留按钮');

    d2.getElementById('btnPassDeclare').click();
    await waitUntil(() => G2.declareActed[1] === true &&
      G2.round && G2.round.phase !== 'declaring', 8000, 'P2 提交后定主结束');
    await waitUntil(() => G1.round && G1.round.phase !== 'declaring', 8000, 'P1 同步离开定主');
    ok(d2.getElementById('modalDeclare').classList.contains('hidden'),
      'P2 提交后定主弹窗关闭');
    ok(!G1.thinking && !G2.thinking, '双方定主思考状态都已复位');
    ok(!/立即开始定主/.test(d1.getElementById('actionbar').textContent) &&
       !/定主思考/.test(d1.getElementById('actionbar').textContent),
      '后续阶段操作栏无「立即开始定主 / 定主思考」残留');
  } catch (e) {
    fail++;
    console.log('  FAIL  未捕获：' + ((e && e.stack) || e));
  }

  /* ---- 收尾 ---- */
  try { liveWS.forEach((ws) => ws.close()); } catch (e) {}
  for (const p of pages) { try { p.window.close(); } catch (e) {} }
  try { srv.server.close(); } catch (e) {}

  console.log('\n----------------------------------------');
  console.log('online: passed=' + pass + ' failed=' + fail);
  process.exit(fail ? 1 : 0);
})();
