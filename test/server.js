/* ============================================================
 * 在线多人服务端测试
 *   node test/server.js
 * 覆盖：落座阶段 / 东家指定机器人 / 看客 / 快照裁剪（不泄露隐藏信息）
 *       / 完整一局 / 回顾持久化 / HTTP + WebSocket 接口 / 静态服务安全
 * ============================================================ */
'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var http = require('http');
var net = require('net');
var crypto = require('crypto');
var zlib = require('zlib');
// Node 20 没有全局 WebSocket；测试使用零依赖最小 RFC 6455 客户端。
var WebSocket = require('./ws-client.js');

// 必须在 require server.js 之前设好
var TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-server-'));
process.env.SS_DATA = TMP;
process.env.SS_BOT_DELAY_MS = '1';
process.env.SS_PLAY_DELAY_MS = '1';
process.env.SS_TRICK_MS = '0';
// 心跳压到 0.5 秒：整个用例跑下来要几十秒，等于顺带做了一次
// 「活连接能不能一直扛住 ping/pong」的浸泡测试（坏了这里就会挂）。
process.env.SS_HEARTBEAT_MS = '500';

var Table = require('../js/table.js');
var E = require('../js/engine.js');
var srv = require('../server.js');

var passed = 0;
var failed = 0;
var PORT = 0;

function ok(cond, msg) {
  if (cond) { passed++; console.log('  \u2713 ' + msg); }
  else { failed++; console.log('  \u2717 ' + msg); }
}
function section(t) { console.log('\n== ' + t + ' =='); }
function seeded(s) {
  return function () {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}
function newTable(code) {
  return new Table({
    code: code,
    dataDir: path.join(TMP, code),
    trickDisplayMs: 0,
    botDelayMs: 1,
    playDelayMs: 1,
    declareThinkMs: 0,
    rng: seeded(code.charCodeAt(0) * 7 + code.charCodeAt(1))
  });
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function waitUntil(fn, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var t0 = Date.now();
    var iv = setInterval(function () {
      var v;
      try { v = fn(); } catch (e) { v = false; }
      if (v) { clearInterval(iv); resolve(v); }
      else if (Date.now() - t0 > timeoutMs) { clearInterval(iv); reject(new Error('timeout waiting')); }
    }, 5);
  });
}

/* ============================================================
 * 一、牌桌（Table）单元测试
 * ============================================================ */
async function tableTests() {
  section('落座阶段');
  var t = newTable('T1');
  var a = t.join('甲');
  var b = t.join('乙');
  var c = t.join('丙');
  var d = t.join('丁');
  ok(a.seat === 0 && b.seat === 1 && c.seat === 2 && d.seat === 3,
    '前四位真人自动落座 东/北/西/南');
  ok(t.seats[0].name === '甲' && t.seats[3].name === '丁', '座位表与名字对应');
  ok(t.snapshot(a.token).me.seat === 0, '甲知道自己坐东');

  var e5 = t.join('戊');
  ok(e5.spectator === true && e5.seat === null, '第 5 位真人直接标注成「看客」');
  ok(t.spectators.length === 1, '看客列表长度 = 1');
  ok(t.snapshot(e5.token).me.spectator === true, '戊知道自己是看客');
  ok(t.snapshot(e5.token).me.name === '戊',
    '看客快照带自己的名字 me.name（状态条房间药丸「房名·名字」的缩减排料）');

  ok(t.act(a.token, { type: 'sit', dir: 'W' }).ok === false, '已被占用的方位不能再坐');
  ok(t.act(b.token, { type: 'sit', dir: 'S' }).ok === false, '别人的方位不能抢');

  section('东家指定机器人（三缺一 / 二缺二）');
  ok(t.act(b.token, { type: 'bot', dir: 'N', on: true }).ok === false, '非东家不能指定机器人');
  ok(t.act(a.token, { type: 'bot', dir: 'N', on: true }).ok, '东家可以把「北」（座位1）指定为机器人');
  ok(t.seats[1] && t.seats[1].isBot === true, '北位已是机器人');
  ok(srv.isWenyaName(t.seats[1].name) && Array.from(t.seats[1].name).length === 2,
    '机器人取的是「二字文雅词」名字：' + t.seats[1].name);
  ok(t.spectators.some(function (s) { return s.name === '乙'; }), '被顶下去的乙变成看客');
  ok(t.act(a.token, { type: 'bot', dir: 'N', on: false }).ok, '可以改回空位');
  ok(t.seats[1] === null, '北位已清空');
  ok(t.act(a.token, { type: 'bot', dir: 'N', on: true }).ok, '再次设为机器人');

  ok(t.act(a.token, { type: 'bot', dir: 'W', on: true }).ok, '西位设为机器人');
  ok(t.act(a.token, { type: 'bot', dir: 'S', on: true }).ok, '南位（座位3）设为机器人（丁变看客）');
  ok(t.act(a.token, { type: 'bot', dir: 'E', on: true }).ok === false, '不能把唯一在座的真人也设成机器人');

  ok(t.snapshot(a.token).lobby.canStart === true, '1 真人 + 3 机器人 → 可以开局');
  ok(t.snapshot(a.token).lobby.isHost === true, '东家视角 isHost = true');
  ok(t.snapshot(b.token).lobby.isHost === false, '看客视角 isHost = false');

  // 机器人名字也走取名策略 → 快照要额外告诉客户端「这个座位坐的是机器人」
  var seatNames = t.seats.map(function (s) { return s && s.name; }).filter(Boolean);
  ok(new Set(seatNames).size === seatNames.length,
    '四个座位的名字互不重复（自动取名避开已用名）：' + seatNames.join(' / '));
  ok(JSON.stringify(t.snapshot(a.token).bots) === JSON.stringify([false, true, true, true]),
    '快照带 bots[]，客户端据此挂 🤖：' + JSON.stringify(t.snapshot(a.token).bots));

  section('开局与隐藏信息裁剪');
  ok(t.act(a.token, { type: 'start' }).ok, '东家开局');
  ok(t.phase === 'declare', '进入定主阶段');

  var ps = t.snapshot(a.token);
  ok(ps.round !== null, '快照含对局数据');
  ok(ps.round.hands[0] !== null && ps.round.hands[0].length === 25, '真人看得到自己的手牌（25 张）');
  ok(ps.round.hands[1] === null && ps.round.hands[2] === null && ps.round.hands[3] === null,
    '真人的快照里其他三家手牌一律为 null');
  ok(ps.round.kitty === null, '真人看不到底牌');
  ok(ps.round.kittyOriginal === null, '真人看不到原始底牌');
  ok(ps.round.mine && ps.round.mine.hand === ps.round.hands[0], 'mine.hand 与自己的手牌一致');

  var raw = JSON.stringify(ps);
  var other = ps.round.hands[1] || [];
  var leaked = other.some(function (card) { return raw.indexOf('"' + card.id + '"') >= 0; });
  ok(!leaked, '序列化后的快照里不含他人任何一张牌的 id');

  var ss = t.snapshot(b.token);   // 乙 = 看客
  ok(ss.me.spectator === true && ss.round.mine === null, '看客没有 mine');
  ok(ss.round.hands.every(function (h) { return Array.isArray(h); }), '看客拿得到四家手牌数组');
  ok(Array.isArray(ss.round.kitty), '看客看得到底牌');

  section('动作必须轮到自己');
  ok(t.act(a.token, { type: 'play', ids: ['x'] }).ok === false, '定主阶段不能出牌');
  ok(t.act(b.token, { type: 'declarePass' }).ok === false, '看客不能定主');
  ok(t.act(a.token, { type: 'declarePass' }).ok === false, '还没轮到东家，不能定主');

  /* ============================================================
   * 定主两阶段：房间设置 / 定主思考 / 提前行动 / 机器人优先改定主
   * ============================================================ */
  section('定主思考 · 在线房间设置');
  var ts = new Table({
    code: 'TS', dataDir: path.join(TMP, 'TS'), trickDisplayMs: 0,
    botDelayMs: 1, playDelayMs: 1, rng: seeded(4242)
  });
  var sa = ts.join('甲S'), sb = ts.join('乙S');
  ok(ts.snapshot(sa.token).declareThinkMs === 15000,
    '新房间默认定主思考 15000 毫秒（并随快照广播）');
  ok(ts.act(sa.token, { type: 'settings', declareThinkMs: 1234 }).ok,
    '东家可在房间设置里修改定主思考时长');
  ok(ts.snapshot(sb.token).declareThinkMs === 1234,
    '所有玩家的快照同步到新的定主思考时长');
  var setGuest = ts.act(sb.token, { type: 'settings', declareThinkMs: 500 });
  ok(setGuest.ok === false && /东家|坐「东」方/.test(setGuest.error),
    '非东家不能改房间的定主思考设置');
  ok(ts.act(sa.token, { type: 'settings', declareThinkMs: 999999 }).ok &&
    ts.snapshot(sa.token).declareThinkMs === 60000,
    '定主思考时长上限夹到 60000 毫秒');
  ok(ts.act(sa.token, { type: 'settings', declareThinkMs: -1 }).ok &&
    ts.snapshot(sa.token).declareThinkMs === 0,
    '定主思考时长下限夹到 0（跳过思考阶段）');

  section('定主思考 · 任意真人可提前行动 / 重复与非 pending 拒绝');
  var th = new Table({
    code: 'TH', dataDir: path.join(TMP, 'TH'), trickDisplayMs: 0,
    botDelayMs: 1, playDelayMs: 1, declareThinkMs: 140, rng: seeded(2026)
  });
  var h0 = th.join('东H'), h1 = th.join('北H'), h2 = th.join('西H'), h3 = th.join('南H');
  ok(th.act(h0.token, { type: 'start' }).ok, '四位真人开局（定主思考 140 毫秒）');
  var hs = th.snapshot(h0.token);
  ok(hs.round.declareThinking === true, '开局先进入「定主思考」子阶段');
  ok(hs.round.declareRemainingMs > 0 && hs.round.declareRemainingMs <= 140,
    '快照带剩余思考毫秒数：' + hs.round.declareRemainingMs);
  ok(hs.round.pendingType === null && hs.round.pendingSeat === null,
    '思考阶段不设置 pending（不会自动弹窗）');
  ok(Array.isArray(hs.round.mine.declareOptions) && hs.round.mine.declareOptions !== null,
    '思考阶段向真人下发可定主组合（mine.declareOptions）');
  ok(hs.round.declareActed.join(',') === 'false,false,false,false',
    '开局四家定主 acted 都是 false');
  ok(hs.round.mine.canDeclare === true, '第一局无庄，四位真人都可以定主');

  // 思考期任意合规真人都能提前过，不必等第一个座位
  var earlyPass = th.act(h2.token, { type: 'declarePass' });
  ok(earlyPass.ok, '思考期非首个座位（西家）也能提前「过」');
  var dup = th.act(h2.token, { type: 'declarePass' });
  ok(dup.ok === false && /重复|已经/.test(dup.error),
    '同一座位本局重复行动被服务端拒绝：' + dup.error);
  hs = th.snapshot(h0.token);
  ok(hs.round.declareActed[2] === true && hs.round.declareActed[0] === false,
    '提前行动只标记该座位 acted，不结束思考阶段');
  ok(hs.round.declareThinking === true && hs.round.pendingType === null && hs.round.pendingSeat === null,
    '提前行动后思考继续倒计时，且仍不产生 pending');

  await waitUntil(function () {
    var s = th.snapshot(h0.token);
    return s.round && s.round.declareThinking === false && s.round.pendingType === 'declare';
  }, 3000);
  var sAfter = th.snapshot(h0.token);
  ok(sAfter.round.pendingType === 'declare' && sAfter.round.pendingSeat === 1,
    '思考结束进入定主中：先轮到未行动的首个顺序座位（北家 1），已行动的西家不二次弹窗');
  var earlyOut = th.act(h3.token, { type: 'declarePass' });
  ok(earlyOut.ok === false && /还没轮到你/.test(earlyOut.error),
    '定主中非 pending 座位提交被拒绝：' + earlyOut.error);
  ok(th.act(h1.token, { type: 'declarePass' }).ok, 'pending 位北家提交「过」成功');
  await waitUntil(function () {
    var s = th.snapshot(h0.token);
    return s.round.pendingType === 'declare' && s.round.pendingSeat === 3;
  }, 2000);
  ok(th.act(h3.token, { type: 'declarePass' }).ok, '轮到南家 3 提交「过」成功');
  await waitUntil(function () {
    var s = th.snapshot(h0.token);
    return s.round.pendingType === 'declare' && s.round.pendingSeat === 0;
  }, 2000);
  ok(th.act(h0.token, { type: 'declarePass' }).ok, '最后轮到东家 0 提交「过」成功');
  await waitUntil(function () { return th.phase === 'kitty'; }, 2000);
  var sEnd = th.snapshot(h0.token);
  ok(sEnd.round && sEnd.round.declareActed.every(Boolean),
    '四家每家只行动一次，全部行动完进入扣底阶段');
  ok(sEnd.phase === 'kitty', '定主中结束后阶段推进到 kitty');

  section('定主 · 坐庄人服务端拒绝');
  var tz = new Table({
    code: 'TZ', dataDir: path.join(TMP, 'TZ'), trickDisplayMs: 0,
    botDelayMs: 1, playDelayMs: 1, declareThinkMs: 200, rng: seeded(77)
  });
  var z0 = tz.join('东Z'), z1 = tz.join('北Z'), z2 = tz.join('西Z'), z3 = tz.join('南Z');
  ok(tz.act(z0.token, { type: 'start' }).ok, '坐庄人测试开局');
  tz.round.determineZhuang = false;
  tz.round._zhuangSeat = null;
  var sz = tz.snapshot(z0.token);
  ok(sz.round.zhuangSeat === 0 && sz.round.mine.canDeclare === false,
    '坐庄人（东家 0）的 mine.canDeclare=false');
  var rz = tz.act(z0.token, { type: 'declarePass' });
  ok(rz.ok === false && /坐庄人/.test(rz.error),
    '坐庄人定主在服务端被拒绝（思考期也不能提交）：' + rz.error);
  ok(tz.snapshot(z0.token).round.declareActed[0] === false,
    '被拒绝的坐庄人没有被标记为已行动');

  section('定主中 · 机器人优先且可用形式二改定主人定主');
  var tr = new Table({
    code: 'TR', dataDir: path.join(TMP, 'TR'), trickDisplayMs: 0,
    botDelayMs: 1, playDelayMs: 1, declareThinkMs: 320, rng: seeded(999),
    difficulty: 'medium'
  });
  var r0 = tr.join('东R');
  tr.act(r0.token, { type: 'bot', dir: 'N', on: true });
  tr.act(r0.token, { type: 'bot', dir: 'W', on: true });
  tr.act(r0.token, { type: 'bot', dir: 'S', on: true });
  ok(tr.act(r0.token, { type: 'start' }).ok, '1 真人 + 3 机器人开局（定主思考 320 毫秒）');
  var rr = tr.round;
  ok(!!rr && rr.trumpRank >= 3, '牌局已发牌');
  // 从整副已发牌（含底牌）重新分配手牌，构造可确定验证的牌型：
  // 真人只拿形式一（单张级牌），北家机器人拿同花色对级牌的形式二 + 主花色大牌。
  var allCards = [];
  rr.hands.forEach(function (hand) { allCards = allCards.concat(hand); });
  allCards = allCards.concat(rr.kitty || []);
  function takeCard(pred) {
    for (var k = 0; k < allCards.length; k++) {
      if (pred(allCards[k])) return allCards.splice(k, 1)[0];
    }
    return null;
  }
  var rank = rr.trumpRank;
  var S = 'S', H = 'H';
  var bJoker = takeCard(function (c) { return c.joker === 'BJ'; });
  var bTwo = takeCard(function (c) { return !c.joker && c.rank === 2; });
  var bLv1 = takeCard(function (c) { return !c.joker && c.rank === rank && c.suit === S; });
  var bLv2 = takeCard(function (c) { return !c.joker && c.rank === rank && c.suit === S; });
  var hJoker = takeCard(function (c) { return c.joker === 'SJ'; });
  var hTwo = takeCard(function (c) { return !c.joker && c.rank === 2; });
  var hLv = takeCard(function (c) { return !c.joker && c.rank === rank && c.suit === H; });
  ok(!!(bJoker && bTwo && bLv1 && bLv2 && hJoker && hTwo && hLv),
    '成功构造形式一（真人）与形式二（机器人）的定主牌');
  var botHand = [bJoker, bTwo, bLv1, bLv2];
  while (botHand.length < 25) {
    var sCard = takeCard(function (c) {
      return !c.joker && c.suit === S && c.rank !== 2 && c.rank !== rank;
    });
    if (sCard) botHand.push(sCard);
    else break;
  }
  var humanHand = [hJoker, hTwo, hLv];
  while (humanHand.length < 25) {
    var fCard = takeCard(function (c) {
      return !c.joker && c.rank !== 2 && c.rank !== rank;
    });
    if (fCard) humanHand.push(fCard);
    else break;
  }
  ok(botHand.length === 25 && humanHand.length === 25,
    '构造手牌均为 25 张（机器人 ' + botHand.length + ' / 真人 ' + humanHand.length + '）');
  var rest = allCards.slice();
  var remainingHands = [[], [], [], []];
  remainingHands[0] = humanHand;
  remainingHands[1] = botHand;
  for (var rseat = 2; rseat < 4; rseat++) {
    remainingHands[rseat] = rest.splice(0, 25);
  }
  rr.hands = remainingHands;
  rr.kitty = rest.slice();
  rr.kittyOriginal = rest.slice();
  var hOpts = rr.declarationOptions(0);
  var bOpts = rr.declarationOptions(1);
  ok(hOpts.length === 1 && hOpts[0].strength === 1 && hOpts[0].trumpSuit === H,
    '真人只拿到形式一（单张 ♥' + rank + '）');
  var bPair = bOpts.filter(function (o) { return o.strength === 2 && o.trumpSuit === S; })[0];
  ok(!!bPair, '北家机器人拿到形式二（对 ♠' + rank + '）');
  ok(!!bPair && E.declarationScore(botHand, rank, bPair).score >= 50,
    '机器人形式二手牌评分达到定主门槛：' + (bPair ? E.declarationScore(botHand, rank, bPair).score : '无'));

  var humanEarly = tr.act(r0.token, { type: 'declare', index: 0 });
  ok(humanEarly.ok, '真人在定主思考期提前用形式一定主成功');
  var rs1 = tr.snapshot(r0.token);
  ok(rs1.round.declareThinking === true, '真人提前定主后思考倒计时继续');
  ok(rs1.round.declareActed[0] === true && rs1.round.declareActed[1] === false,
    '真人已 acted，机器人思考期尚未行动');
  ok(rs1.round.bestDeclaration && rs1.round.bestDeclaration.seat === 0 &&
    rs1.round.bestDeclaration.strength === 1,
    '当前最强定主是真人东家的形式一');
  var dupR = tr.act(r0.token, { type: 'declarePass' });
  ok(dupR.ok === false && /重复|已经/.test(dupR.error),
    '真人提前定主后不能再提交第二次：' + dupR.error);
  ok(rs1.round.pendingType === null, '思考阶段不设置 pending，等倒计时结束');

  // 机器人连续行动间隔可短至 1ms，轮询快照可能错过「改定主」提示窗口；
  // 用状态变更监听同步抓取当时的裁剪快照，避免依赖轮询时序。
  var overrideSnap = null;
  tr.onStateChange(function (table) {
    var s = table.snapshot(r0.token);
    if (s.round && s.round.bestDeclaration &&
        s.round.bestDeclaration.seat === 1 &&
        s.round.bestDeclaration.strength === 2 &&
        /改定主/.test(s.round.centerMsg || '')) {
      overrideSnap = s;
    }
  });
  await waitUntil(function () {
    var s = tr.snapshot(r0.token);
    return s.round && s.round.bestDeclaration && s.round.bestDeclaration.seat === 1;
  }, 4000).catch(function () { return null; });
  ok(overrideSnap && overrideSnap.round.bestDeclaration &&
    overrideSnap.round.bestDeclaration.seat === 1 &&
    overrideSnap.round.bestDeclaration.strength === 2,
    '定主中机器人优先行动，用形式二压过真人的形式一（改定主）');
  ok(overrideSnap && /改定主/.test(overrideSnap.round.centerMsg || ''),
    '中心提示写明「改定主」：' + (overrideSnap && overrideSnap.round.centerMsg));
  ok(overrideSnap && overrideSnap.round.declareActed[0] === true &&
    overrideSnap.round.declareActed[1] === true,
    '机器人改定主后真人 acted 保持 true（不会二次行动）');
  await waitUntil(function () {
    var s = tr.snapshot(r0.token);
    return s.phase === 'kitty' || s.phase === 'playing' || s.phase === 'roundEnd';
  }, 4000);
  ok(tr.phase !== 'declare', '机器人全部走完并跳过已行动真人，定主结束进入扣底');
  ok(tr.declareActed[0] === true && tr.declareActed[1] === true &&
    tr.declareActed[2] === true && tr.declareActed[3] === true,
    '四家都已行动一次');

  section('完整一局 + 回顾持久化');
  ok(t.act(a.token, { type: 'auto', on: true, strategy: 'team', intervalMs: 50 }).ok, '真人开托管');
  var snap = null;
  await waitUntil(function () {
    snap = t.snapshot(a.token);
    return snap.phase === 'roundEnd' || snap.phase === 'gameOver';
  }, 60000).catch(function () { return null; });

  ok(snap && (snap.phase === 'roundEnd' || snap.phase === 'gameOver'), '一局跑到结算');
  if (snap) {
    ok(snap.record && snap.record.round === 1, '记录了第 1 局');
    ok(snap.record.log && snap.record.log.length > 0, '记录含每一轮出牌日志');
    ok(typeof snap.record.winnerTeam === 'number' && !!snap.record.levels, '记录含胜负与升级');
    ok(snap.record.kittyOriginal && snap.record.kittyOriginal.length === 8, '记录含底牌（结算后公开）');
    ok(snap.round.hands[0] && snap.round.hands[0].length === 0, '结算后自己的手牌出完了');
    ok(snap.round.mine && snap.round.mine.hand.length === 0, 'mine.hand 也出完了');
    ok(snap.stats.rounds === 1, '统计：局数 1');
  }

  var files = [];
  try { files = fs.readdirSync(path.join(TMP, 'T1')); } catch (e) {}
  ok(files.indexOf('round-001.json') >= 0, '第 1 局已写成 data/T1/round-001.json');
  ok(t.recordList().length === 1, 'recordList 返回 1 条');
  ok(!!t.getRecord(1), 'getRecord(1) 拿得到');

  section('下一局');
  var nr = t.act(a.token, { type: 'nextRound' });
  ok(nr.ok, '真人点「下一局」');
  ok(t.phase === 'declare' && t.roundNo === 2, '进入第 2 局定主阶段');
  ok(t.round.determineZhuang === false, '第二局不再由定主结果选庄');
  ok(t.recordList().length === 1, '记录列表仍然是 1 条（只存已打完的局）');

  section('真人退出房间 → 机器人接管 · 同名回来坐回原位');
  // 大厅里的「接管中」标记
  var tl = newTable('TL');
  var q1 = tl.join('甲L'), q2 = tl.join('乙L'), q3 = tl.join('丙L'), q4 = tl.join('丁L');
  tl.absentGraceMs = 1;
  tl.disconnect(q1.token);
  await sleep(30);
  var lSnap = tl.snapshot(q1.token);
  ok(lSnap.lobby.seats[0].connected === false, '大厅里该座位显示为掉线');
  ok(lSnap.lobby.seats[0].absent === true, '超过宽限期 → 大厅标记「机器人接管中」');
  ok(lSnap.absent[0] === true && lSnap.absent[1] === false, 'absent 数组只有退出的那位为 true');

  // 关掉甲的托管：这一局必须**因为「真人退出」才由机器人接手**，否则分不清是谁在打
  ok(t.act(a.token, { type: 'auto', on: false }).ok, '关掉甲的托管（真人要自己打）');
  t.absentGraceMs = 250;              // 测试用：宽限期缩到 250 毫秒
  t.playDelayMs = 25;                 // 放慢一点，留出「牌局进行中回来」的窗口
  var lv = t.act(a.token, { type: 'leave' });
  ok(lv.ok && lv.handoff === true, '牌局进行中「离开房间」不再报错，改为交棒给机器人');
  ok(t.seats[0] && t.seats[0].name === '甲' && t.seats[0].connected === false,
    '座位仍属于甲，只是标记为掉线');
  ok(t.snapshot(a.token).absent[0] === false, '宽限期内还不算「已退出」（给刷新页面留时间）');
  await sleep(400);
  ok(t.snapshot(a.token).absent[0] === true, '超过宽限期 → 判定为已退出房间，机器人接管');

  // 机器人替他把定主 / 底牌 / 出牌都打下去，牌局没有卡住
  await waitUntil(function () {
    var s = t.snapshot(a.token);
    return s.round && (s.phase === 'playing' || s.phase === 'roundEnd' || s.phase === 'gameOver');
  }, 60000).catch(function () { return null; });
  var mid = t.snapshot(a.token);
  ok(mid.round && (mid.phase === 'playing' || mid.phase === 'roundEnd' || mid.phase === 'gameOver'),
    '甲退出后机器人接管，牌局继续推进（' + mid.phase + '）');

  // 牌局还没结束就用同一个昵称回来 → 坐回原位
  var back = t.join('甲');
  ok(back.seat === 0 && back.spectator === false, '同名再进房 → 坐回原来的「东」位，不是看客');
  ok(t.seats[0].name === '甲' && t.seats[0].connected === true, '座位还给甲并恢复在线');
  var bSnap = t.snapshot(back.token);
  ok(bSnap.me.seat === 0 && bSnap.absent[0] === false, '新令牌知道自己坐东，且不再是「接管中」');
  ok(t.snapshot(a.token).me.spectator === true, '旧令牌作废，只剩看客视角');

  ok(t.act(back.token, { type: 'auto', on: true, strategy: 'team', intervalMs: 50 }).ok,
    '回来后可以继续操作（开托管）');
  await waitUntil(function () {
    var s = t.snapshot(back.token);
    return s.phase === 'roundEnd' || s.phase === 'gameOver';
  }, 60000).catch(function () { return null; });
  var fin = t.snapshot(back.token);
  ok(fin.phase === 'roundEnd' || fin.phase === 'gameOver', '甲回来后这一局照样打完');
  ok(t.recordList().length === 2, '第 2 局也写进了回顾，共 ' + t.recordList().length + ' 条');

  /* ---- 大厅进出：退出就是真退出，绝不能攒出「幽灵看客」 ---- */
  section('大厅进出多次也不留幽灵看客');
  var tx = newTable('LX');
  var xa = tx.join('甲X');
  var xb = tx.join('乙X');
  ok(tx.snapshot(xa.token).lobby.spectators.length === 0, '刚进房时看客名单 0 人');
  var lvx = tx.act(xa.token, { type: 'leave' });
  ok(lvx.ok === true && lvx.left === true, '大厅里「离开房间」→ 服务端确认已退出');
  ok(tx.seats[0] === null, '东位被腾出来了');
  ok(tx.spectators.length === 0, '**没有**把退出的人塞进看客名单（旧版会）');
  ok(tx.hasToken(xa.token) === false, '退出者的令牌作废');
  ok(tx.snapshot(xb.token).lobby.spectators.length === 0, '留在房里的人看到的看客名单仍是 0 人');

  var reseatOk = true;
  for (var rp = 0; rp < 4; rp++) {
    var re = tx.join('甲X');
    if (!(re.seat === 0 && re.spectator === false)) reseatOk = false;
    tx.act(re.token, { type: 'leave' });
  }
  ok(reseatOk, '反复进出 4 轮，每次都能重新坐下（不会被当成看客）');
  ok(tx.spectators.length === 0, '进出 4 轮之后看客名单仍是 0 人');
  ok(tx.seats.filter(Boolean).length === 1, '只有乙还坐着，其余三个空位');
  ok(tx.snapshot(xb.token).lobby.spectators.length === 0, '乙看到的看客名单始终干净');

  // 直接关掉标签页留下的同名看客残留（掉线但没退房）→ 再进房必须清掉
  var tg = newTable('GD');
  tg.join('甲G'); tg.join('乙G'); tg.join('丙G'); tg.join('丁G');
  var gs = tg.join('戊G');
  ok(gs.spectator === true && tg.spectators.length === 1, '第 5 人是看客（名单 1 人）');
  tg.disconnect(gs.token);
  ok(tg.spectators.length === 1 && tg.spectators[0].connected === false,
    '掉线的看客先留在名单里（给页面刷新留余地）');
  var gs2 = tg.join('戊G');
  ok(gs2.spectator === true, '同名看客再进房仍然是看客');
  ok(tg.spectators.length === 1, '同名的掉线残留被清掉，看客名单不翻倍');
  ok(tg.spectators[0].token === gs2.token, '名单里留下的是新令牌');
  ok(tg.hasToken(gs.token) === false, '旧的残留令牌作废');

  // 看客的「在线 / 已离开」也要在快照里交代清楚（本房人员卡片靠它打徽章）
  var th = newTable('GK');
  var hk = th.join('甲K'); th.join('乙K'); th.join('丙K'); th.join('丁K');
  th.absentGraceMs = 300;                // 宽限期缩到 300 毫秒，便于测「已离开」
  var hs = th.join('戊K');
  ok(hs.spectator === true, '戊K 是看客');
  var snapK = function () { return th.snapshot(hk.token).lobby.spectators; };
  var k0 = snapK();
  ok(k0.length === 1 && k0[0].connected === true && k0[0].left === false,
    '在线看客标成 connected=true / left=false');
  th.disconnect(hs.token);
  var k1 = snapK();
  ok(k1.length === 1 && k1[0].connected === false && k1[0].left === false,
    '刚掉线、还没过宽限期 → connected=false / left=false（多半只是在刷新页面）：' +
    JSON.stringify(k1));
  await sleep(450);
  var k2 = snapK();
  ok(k2.length === 1 && k2[0].connected === false && k2[0].left === true,
    '掉线超过宽限期 → left=true（本房人员里显示「已离开」）：' + JSON.stringify(k2));

  /* ---- 快照任何阶段都带 lobby ---- */
  section('快照任何阶段都带 lobby（牌局中也能看落座与看客）');
  var tp = newTable('PL');
  var pa = tp.join('甲P');
  var pb = tp.join('乙P');
  var s0 = tp.snapshot(pa.token);
  ok(!!s0.lobby && s0.lobby.running === false, '大厅阶段快照带 lobby，running=false');
  ok(s0.lobby.seats.every(function (s) { return typeof s.auto === 'boolean'; }),
    '每个座位都交代了「托管」状态（auto 是布尔）');
  ok(s0.lobby.seats[0].auto === false && s0.lobby.seats[1].auto === false,
    '还没人开托管 → 两个真人座位 auto=false');
  ok(tp.act(pb.token, { type: 'auto', on: true }).ok, '乙（北）开托管');
  ok(tp.snapshot(pa.token).lobby.seats[1].auto === true, '甲看到乙的座位挂着 auto=true');
  ok(tp.snapshot(pa.token).lobby.seats[0].auto === false, '甲自己的座位仍是 auto=false');
  ok(tp.act(pb.token, { type: 'auto', on: false }).ok, '乙关掉托管（回到真人自己打）');
  ok(tp.snapshot(pa.token).lobby.seats[1].auto === false, '关掉后 auto 立刻回到 false');
  ok(tp.act(pa.token, { type: 'bot', dir: 'W', on: true }).ok, '东家把西位设成机器人');
  ok(tp.act(pa.token, { type: 'bot', dir: 'S', on: true }).ok, '东家把南位设成机器人');
  var sBots = tp.snapshot(pa.token);
  ok(sBots.lobby.seats[2].isBot === true && sBots.lobby.seats[2].auto === false &&
    sBots.lobby.seats[3].isBot === true && sBots.lobby.seats[3].auto === false,
    '机器人座位 auto 恒为 false（托管是真人才有的开关）');
  ok(tp.act(pa.token, { type: 'start' }).ok, '东家开局');
  await waitUntil(function () { return tp.phase !== 'lobby'; }, 30000).catch(function () {});
  var pm = tp.snapshot(pb.token);
  ok(pm.phase !== 'lobby', '牌局已进入 ' + pm.phase);
  ok(!!pm.lobby, '**牌局进行中快照仍然带 lobby**（旧版没有 → 大厅永远「正在等待房间状态」）');
  ok(pm.lobby.running === true, 'lobby.running 标出牌局进行中');
  ok(Array.isArray(pm.lobby.seats) && pm.lobby.seats.length === 4,
    '牌局中的 lobby 也含四方座位');
  ok(Array.isArray(pm.lobby.spectators), '牌局中的 lobby 也含看客名单');
  ok(pm.lobby.seats.every(function (s) { return typeof s.auto === 'boolean'; }),
    '牌局中的 lobby 也带每个座位的托管状态');
  ok(pm.lobby.spectators.every(function (s) {
    return typeof s.connected === 'boolean' && typeof s.left === 'boolean';
  }), '牌局中的 lobby 也带看客的在线 / 已离开状态');
  ok(pm.lobby.seats[0].name === '甲P' && pm.lobby.seats[0].label === '东',
    '牌局中照样能看到谁坐在东位');
  ok(pm.lobby.canStart === false && pm.lobby.ready === false, '牌局中大厅只读（canStart=false）');
  ok(pm.lobby.isHost === false, '看客/对家视角 isHost=false');
}

/* ============================================================
 * 二、HTTP + WebSocket 接口测试
 * ============================================================ */
function req(method, p, body, extra) {
  return new Promise(function (resolve, reject) {
    var data = body ? JSON.stringify(body) : null;
    var headers = data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {};
    if (extra) { for (var k in extra) headers[k] = extra[k]; }
    var r = http.request({
      host: '127.0.0.1',
      port: PORT,
      method: method,
      path: p,
      headers: headers
    }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        var raw = Buffer.concat(chunks);
        var text = raw.toString('utf8');
        var json = null;
        try { json = JSON.parse(text); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, text: text, raw: raw, json: json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

/** 打开一条 WebSocket 长连接，持续收集按观看者裁剪过的 state 快照 */
function collectStream(p) {
  var handle = {
    states: [],
    ws: null,
    close: function () { try { handle.ws.close(); } catch (e) {} }
  };
  var sock = new WebSocket('ws://127.0.0.1:' + PORT + p);
  handle.ws = sock;
  sock.addEventListener('message', function (ev) {
    var msg = null;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (msg && msg.t === 'ping') {              // 业务级心跳要回，否则会被当成僵尸掐掉
      try { sock.send('{"t":"pong"}'); } catch (e) {}
      return;
    }
    if (msg && msg.t === 'state') handle.states.push(msg.data);
  });
  sock.addEventListener('error', function () { /* 由 close 统一处理 */ });
  return handle;
}

async function httpTests() {
  section('静态服务');
  PORT = await new Promise(function (resolve) {
    srv.server.listen(0, '127.0.0.1', function () { resolve(srv.server.address().port); });
  });

  var home = await req('GET', '/');
  ok(home.status === 200 && home.text.indexOf('双升') >= 0, 'GET / 返回 index.html');
  ok(String(home.headers['cache-control']).indexOf('no-store') >= 0, '入口页 index.html 带 Cache-Control: no-store（改完刷新就生效）');
  ok((await req('GET', '/css/style.css')).status === 200, 'GET /css/style.css');
  var js = await req('GET', '/js/table.js');
  ok(js.status === 200 && js.text.indexOf('ShuangShengTable') >= 0, 'GET /js/table.js');
  var trav = await req('GET', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd');
  ok(trav.status === 403 || trav.status === 404, '路径穿越被挡住（' + trav.status + '）');
  ok((await req('GET', '/no-such-file.html')).status === 404, '不存在的文件返回 404');

  /* ---- 缓存头 / gzip 协商 / 条件请求（ARCHITECTURE §6.2 服务端改造项）---- */
  section('静态资源缓存与压缩');
  var cssPlain = await req('GET', '/css/style.css');
  var baseEtag = String(cssPlain.headers['etag'] || '');
  ok(baseEtag.indexOf('W/"') === 0, '静态资源带弱 ETag（' + baseEtag + '）');
  ok(String(cssPlain.headers['cache-control']) === 'no-cache',
    '非入口资源 Cache-Control: no-cache（可缓存但每次回源校验，实际 ' +
    cssPlain.headers['cache-control'] + '）');
  ok(String(cssPlain.headers['vary']).indexOf('Accept-Encoding') >= 0,
    '静态资源带 Vary: Accept-Encoding（压没压是两种表示，缓存必须分开）');

  var cssGz = await req('GET', '/css/style.css', null, { 'Accept-Encoding': 'gzip' });
  ok(cssGz.headers['content-encoding'] === 'gzip',
    'Accept-Encoding: gzip → Content-Encoding: gzip（实际 ' + cssGz.headers['content-encoding'] + '）');
  ok(String(cssGz.headers['etag']).slice(-3) === ':g"',
    'gzip 表示的 ETag 带 :g 后缀（' + cssGz.headers['etag'] + '）');
  ok(cssGz.raw.length > 100 && cssGz.raw.length < cssPlain.raw.length,
    'style.css 被真正压小了：' + cssPlain.raw.length + ' → ' + cssGz.raw.length + ' 字节');
  var roundTrip = '';
  try { roundTrip = zlib.gunzipSync(cssGz.raw).toString('utf8'); } catch (e) { roundTrip = '__gunzip_failed__'; }
  ok(roundTrip === cssPlain.text, 'gzip 解压后与未压缩原文逐字节一致（' + roundTrip.length + ' 字节）');

  var cond1 = await req('GET', '/css/style.css', null, { 'If-None-Match': baseEtag });
  ok(cond1.status === 304 && cond1.raw.length === 0,
    'If-None-Match 命中 → 304 且空响应体（实际 ' + cond1.status + ' / ' + cond1.raw.length + ' 字节）');
  var cond2 = await req('GET', '/css/style.css', null,
    { 'Accept-Encoding': 'gzip', 'If-None-Match': String(cssGz.headers['etag']) });
  ok(cond2.status === 304, '带 :g 后缀的校验子也能命中 → 304（实际 ' + cond2.status + '）');
  var cond3 = await req('GET', '/css/style.css', null, { 'If-None-Match': 'W/"nope-nope"' });
  ok(cond3.status === 200 && cond3.raw.length > 0, '校验子对不上 → 照常回 200 全量内容');
  var jsGz = await req('GET', '/js/table.js', null, { 'Accept-Encoding': 'gzip' });
  ok(jsGz.headers['content-encoding'] === 'gzip' &&
    zlib.gunzipSync(jsGz.raw).toString('utf8') === js.text,
    'js/table.js 同样可 gzip 且往返一致');

  section('房间接口');
  var created = await req('POST', '/api/room', { name: '房主' });
  ok(created.status === 200 && created.json && created.json.code && created.json.token, 'POST /api/room 开桌拿到房间名与令牌');
  var CODE = created.json.code;
  var T1 = created.json.token;
  var EC = encodeURIComponent(CODE);   // 中文房间名进 URL 必须百分号编码
  ok(Array.from(CODE).length === 2, '房间名是两个字（' + CODE + '）');
  ok(srv.AUSPICIOUS_CHARS.length === 108 && new Set(srv.AUSPICIOUS_CHARS).size === 108,
    '预置吉庆字正好 108 个且互不重复');
  ok(srv.AUSPICIOUS_CHARS.indexOf(CODE[0]) >= 0 && srv.AUSPICIOUS_CHARS.indexOf(CODE[1]) >= 0,
    '房间名的两个字都取自吉庆字池（' + CODE + '）');
  ok(CODE[0] !== CODE[1], '房间名两个字不同（不是「福福」这种叠字）');
  var seenNames = {};
  var nameDup = false;
  for (var ni = 0; ni < 20; ni++) {
    var nm = srv.makeCode();
    if (seenNames[nm]) nameDup = true;
    seenNames[nm] = 1;
  }
  ok(!nameDup, '连续取 20 个房间名互不重复');

  /* ---- 玩家取名策略：7 组 × 每组 4 字 = 28 个文雅字，任取两字成词（跨组也行） ---- */
  section('玩家取名策略（二字文雅词）');
  ok(srv.WENYA_GROUPS.length === 7, '预置 7 组文雅字，实际 ' + srv.WENYA_GROUPS.length + ' 组');
  ok(srv.WENYA_GROUPS.every(function (g) { return Array.from(g.chars).length === 4; }),
    '每组正好 4 个字（梅兰竹菊 / 琴棋书画 …）');
  ok(srv.WENYA_CHARS.length === 28 && new Set(srv.WENYA_CHARS).size === 28,
    '28 个文雅字互不重复，实际 ' + srv.WENYA_CHARS.length + ' 个');
  ok(srv.WENYA_WORDS.length === 378 && new Set(srv.WENYA_WORDS).size === 378,
    '28 字任取两个不同的字（跨组也行、按固有次序）共 378 个，实际 ' +
    srv.WENYA_WORDS.length + ' 个');
  ok(srv.WENYA_WORDS.every(function (w) { return srv.isWenyaName(w); }),
    '378 个词全部通过文雅词校验');
  ok(srv.WENYA_WORDS.every(function (w) { return srv.isWenyaName(w) && !srv.isWenyaName(w[1] + w[0]); }),
    '每个词都是 28 字固有正序，倒过来不算（出「梅兰」不出「兰梅」）');
  ok(srv.WENYA_WORDS.every(function (w) {
    return Array.from(w).length === 2 && w[0] !== w[1];
  }), '每个文雅词都是两个不同的字（不出「梅梅」这种叠字）');

  // 词库必须**完整覆盖** 28 字的两两组合，一个不漏
  var full = [];
  for (var ci = 0; ci < srv.WENYA_CHARS.length; ci++) {
    for (var cj = ci + 1; cj < srv.WENYA_CHARS.length; cj++) {
      full.push(srv.WENYA_CHARS[ci] + srv.WENYA_CHARS[cj]);
    }
  }
  ok(full.length === 378 && full.every(function (w) { return srv.WENYA_WORDS.indexOf(w) >= 0; }),
    '词库完整覆盖 28 字两两组合（C(28,2)=378，无遗漏）');
  // 跨组两字现在**算**文雅词；倒序与叠字仍然不算
  ok(srv.isWenyaName('梅书') && srv.isWenyaName('兰笔') && srv.isWenyaName('棋砚') &&
    ['梅书', '兰笔', '棋砚'].every(function (w) { return srv.WENYA_WORDS.indexOf(w) >= 0; }),
    '跨组两字也算文雅词，且都进了词库：梅书 / 兰笔 / 棋砚');
  ok(!srv.isWenyaName('兰梅') && !srv.isWenyaName('书梅') && !srv.isWenyaName('梅梅') &&
    !srv.isWenyaName('玩家') && !srv.isWenyaName('梅'),
    '倒序（兰梅 / 书梅）、叠字（梅梅）、非字池（玩家 / 单字）仍然不算');

  var poolOk = true;
  for (var pi = 0; pi < 40; pi++) if (!srv.isWenyaName(srv.randomName())) poolOk = false;
  ok(poolOk, '随机取 40 次，每次都是合法的二字文雅词');

  // 取名也必须真的会跨组（否则词库放开了、随机取名还缩在同一组里）
  var crossCnt = 0;
  for (var xi = 0; xi < 200; xi++) {
    var rw = srv.randomName();
    var grpA = Math.floor(srv.WENYA_CHARS.indexOf(rw[0]) / 4);   // 每组正好 4 字，按 4 整除即得组号
    var grpB = Math.floor(srv.WENYA_CHARS.indexOf(rw[1]) / 4);
    if (grpA !== grpB) crossCnt++;
  }
  ok(crossCnt > 0, '随机取 200 次里取到过跨组文雅词，实际 ' + crossCnt + ' 次');

  var six = [];
  for (var si = 0; si < 6; si++) six.push(srv.randomName(six));
  ok(new Set(six).size === 6, '连续取 6 个名字互不重复（自动避开已用名）：' + six.join(' '));

  // 没填昵称的真人 → 服务端自动发一个文雅词，且不会撞名
  var tn = newTable('取名');
  tn.join(''); tn.join(''); tn.join(''); tn.join('');
  var autoNames = tn.seats.map(function (s) { return s && s.name; });
  ok(autoNames.every(function (n) { return srv.isWenyaName(n); }),
    '四位没填昵称的真人都自动拿到文雅词：' + autoNames.join(' / '));
  ok(new Set(autoNames).size === 4, '四个自动取的名字互不重复');
  ok(tn.seats.filter(function (s) { return s && s.isBot; }).length === 0, '自动取名只影响真人座位');

  var badJoin = await req('POST', '/api/join', { code: 'ZZZZ', name: 'x' });
  ok(badJoin.status === 404, '加入不存在的房间 → 404');

  var tokens = [T1];
  for (var i = 0; i < 3; i++) {
    var j = await req('POST', '/api/join', { code: CODE, name: '玩家' + i });
    ok(j.status === 200 && j.json.seat === i + 1,
      '第 ' + (i + 2) + ' 人落座 ' + ['东', '北', '西', '南'][i + 1]);
    tokens.push(j.json.token);
  }
  var j5 = await req('POST', '/api/join', { code: CODE, name: '旁观' });
  ok(j5.status === 200 && j5.json.spectator === true, '第 5 人是看客');
  var SPEC = j5.json.token;

  var rooms = await req('GET', '/api/rooms');
  ok(rooms.status === 200 && rooms.json.rooms.length >= 1, 'GET /api/rooms 列出房间');
  var mine = (rooms.json.rooms || []).filter(function (r) { return r.code === CODE; })[0];
  ok(!!mine, '列表里有刚开的这个房间（' + CODE + '）');
  ok(mine && Array.isArray(mine.seats) && mine.seats.length === 4 &&
    mine.humans + mine.bots + mine.openSeats === 4,
    '房间概览标出四方人员情况：真人 ' + (mine && mine.humans) + ' / 机器人 ' +
    (mine && mine.bots) + ' / 空位 ' + (mine && mine.openSeats));
  ok(mine && mine.seats[0] && mine.seats[0].label === '东' && mine.seats[1].label === '北' &&
    mine.seats[2].label === '西' && mine.seats[3].label === '南',
    '房间概览的四方标注是 东 / 北 / 西 / 南');
  ok(mine && typeof mine.spectators === 'number' && mine.spectators >= 1, '房间概览含看客数');

  section('鉴权');
  ok((await req('POST', '/api/action', { code: CODE, token: 'bogus', action: { type: 'start' } })).status === 401,
    '错误令牌 → 401');
  ok((await req('GET', '/api/stream?code=' + EC + '&token=bogus')).status === 401, '错误令牌的 /api/stream → 401');
  ok((await req('POST', '/api/action', { code: 'ZZZZ', token: T1, action: { type: 'start' } })).status === 404,
    '错误房间名 → 404');
  var badType = await req('POST', '/api/action', { code: CODE, token: T1, action: { type: 'frobnicate' } });
  ok(badType.status === 409 && badType.json && badType.json.ok === false && !!badType.json.error,
    '未知动作被拒绝（HTTP ' + badType.status + '）');

  section('主动拉快照 /api/state（推送没到时的兜底）');
  var stOk = await req('GET', '/api/state?code=' + EC + '&token=' + T1);
  ok(stOk.status === 200 && stOk.json && stOk.json.code === CODE,
    'GET /api/state 返回 200 且是本房间的快照');
  ok(!!stOk.json.lobby && Array.isArray(stOk.json.lobby.seats) && stOk.json.lobby.seats.length === 4,
    '快照带 lobby（四方座位）');
  ok(Array.isArray(stOk.json.lobby.spectators), '快照带看客名单');
  ok(typeof stOk.json.seq === 'number', '快照带 seq（客户端据此丢掉迟到的旧包）');
  ok((await req('GET', '/api/state?code=' + EC + '&token=bogus')).status === 401,
    '/api/state 错误令牌 → 401');
  ok((await req('GET', '/api/state?code=ZZZZ&token=' + T1)).status === 404,
    '/api/state 房间不存在 → 404');
  ok((await req('GET', '/api/state')).status === 404, '/api/state 没带参数 → 404');

  section('WebSocket 推送');
  var one = await new Promise(function (resolve, reject) {
    var got = [];
    var sock = new WebSocket('ws://127.0.0.1:' + PORT +
      '/api/stream?code=' + EC + '&token=' + T1);
    var to = setTimeout(function () {
      try { sock.close(); } catch (e) {}
      reject(new Error('等首帧超时（已收到 ' + got.length + ' 条）'));
    }, 5000);
    sock.addEventListener('message', function (ev) {
      var msg = null;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg && msg.t === 'ping') { try { sock.send('{"t":"pong"}'); } catch (e) {} return; }
      got.push(msg);
      if (got.length >= 2) {
        clearTimeout(to);
        try { sock.close(); } catch (e) {}
        resolve(got);
      }
    });
    sock.addEventListener('error', function () { /* 由 close 统一处理 */ });
    sock.addEventListener('close', function () {
      clearTimeout(to);
      if (got.length < 2) reject(new Error('连接被服务端关闭（只收到 ' + got.length + ' 条）'));
    });
  });
  ok(one.length >= 2 && one[0].t === 'hello', 'WebSocket 先发 hello 再发 state');
  ok(one[0].code === CODE && one[0].token === T1, 'hello 里带房间名与令牌');
  var st = one[1].data;
  ok(st.code === CODE && st.me && st.me.seat === 0, '快照带房间名与我的座位');
  ok(st.phase === 'lobby' && st.lobby && st.lobby.seats.length === 4, '大厅快照含四个方位');
  ok(st.lobby.seats[0].isMe === true, '东家高亮为自己');
  ok(st.lobby.seats[0].label === '东' && st.dirs.join('') === 'ENWS', '方位标注为东 / 北 / 西 / 南');

  section('WebSocket 鉴权');
  var plain = await req('GET', '/api/stream?code=' + EC + '&token=' + T1);
  ok(plain.status === 426,
    '普通 GET（没带 Upgrade 头）→ 426 提示要用 WebSocket（实际 ' + plain.status + '）');
  var wsRejected = await new Promise(function (resolve) {
    var sock = new WebSocket('ws://127.0.0.1:' + PORT +
      '/api/stream?code=' + EC + '&token=bogus');
    var to = setTimeout(function () { resolve('timeout'); }, 5000);
    sock.addEventListener('error', function () { /* 由 close 统一处理 */ });
    sock.addEventListener('close', function (ev) {
      clearTimeout(to);
      resolve(String(ev && ev.code));
    });
  });
  ok(wsRejected !== 'timeout',
    '错误令牌的 WebSocket 握手被服务端拒绝（close code ' + wsRejected + '）');
  var wsNoRoom = await new Promise(function (resolve) {
    var sock = new WebSocket('ws://127.0.0.1:' + PORT +
      '/api/stream?code=ZZZZ&token=' + T1);
    var to = setTimeout(function () { resolve('timeout'); }, 5000);
    sock.addEventListener('error', function () {});
    sock.addEventListener('close', function (ev) {
      clearTimeout(to);
      resolve(String(ev && ev.code));
    });
  });
  ok(wsNoRoom !== 'timeout',
    '不存在房间的 WebSocket 握手被服务端拒绝（close code ' + wsNoRoom + '）');

  section('东家指定机器人并开局');
  // 先挂上两条 WebSocket，才能看到定主 / 底牌阶段。
  // 心跳已被压到 500ms —— 这两条连接要一路扛完整局的 ping/pong，
  // 谁的 pong 逻辑坏了，下面「真人收到 88 份快照」就会先挂掉。
  var hStream = collectStream('/api/stream?code=' + EC + '&token=' + T1);
  var sStream = collectStream('/api/stream?code=' + EC + '&token=' + SPEC);

  var botS = await req('POST', '/api/action', { code: CODE, token: T1, action: { type: 'bot', dir: 'N', on: true } });
  ok(botS.status === 200 && botS.json.ok, '东家把北（座位1）设成机器人');
  var botW = await req('POST', '/api/action', { code: CODE, token: T1, action: { type: 'bot', dir: 'W', on: true } });
  var botN = await req('POST', '/api/action', { code: CODE, token: T1, action: { type: 'bot', dir: 'S', on: true } });
  ok(botW.json.ok && botN.json.ok, '西 / 南（座位3）也设成机器人');
  var notHost = await req('POST', '/api/action', { code: CODE, token: tokens[1], action: { type: 'bot', dir: 'S', on: false } });
  ok(notHost.status === 409 && notHost.json.ok === false, '非东家改机器人 → 409 + 错误说明');

  var start = await req('POST', '/api/action', { code: CODE, token: T1, action: { type: 'start' } });
  ok(start.status === 200 && start.json.ok, '东家开局');
  var auto = await req('POST', '/api/action', { code: CODE, token: T1, action: { type: 'auto', on: true, strategy: 'team', intervalMs: 50 } });
  ok(auto.json.ok, '真人开托管');

  // 牌局进行中也要能主动拉到 lobby —— 「在线多人」按钮靠它兜底，
  // 否则开局之后进来的客户端永远停在「正在等待房间状态」。
  var midSt = await req('GET', '/api/state?code=' + EC + '&token=' + T1);
  ok(midSt.status === 200 && midSt.json && midSt.json.phase !== 'lobby' && !!midSt.json.lobby,
    '牌局进行中 /api/state 仍返回 lobby（当前 ' + (midSt.json && midSt.json.phase) + '）');
  ok(midSt.json.lobby.running === true && midSt.json.lobby.canStart === false,
    '牌局中 lobby.running=true / canStart=false');
  ok(midSt.json.lobby.seats.length === 4, '牌局中的 lobby 仍含四方座位');
  ok(midSt.json.lobby.seats[0].auto === true && midSt.json.lobby.seats[1].auto === false,
    '东家刚开了托管 → lobby.seats[0].auto=true，别人仍是 false：' +
    midSt.json.lobby.seats.map(function (s) { return s.auto; }).join('/'));
  var specSt = await req('GET', '/api/state?code=' + EC + '&token=' + SPEC);
  ok(specSt.status === 200 && Array.isArray(specSt.json.lobby.spectators) &&
    specSt.json.lobby.spectators.length >= 1,
    '看客拿得到本房人员里的看客名单（真人拿得到同一份）：' +
    (specSt.json && specSt.json.lobby.spectators.map(function (s) { return s.name; }).join('/')));
  ok(specSt.json.lobby.spectators.every(function (s) {
    return typeof s.connected === 'boolean' && typeof s.left === 'boolean';
  }), '每个看客都交代了 connected / left：' +
  JSON.stringify(specSt.json.lobby.spectators));

  section('对局中的快照裁剪（WebSocket）');
  var done = false;
  for (var k = 0; k < 1200 && !done; k++) {
    await sleep(25);
    var rr = await req('GET', '/api/records?code=' + EC);
    if (rr.json && rr.json.records && rr.json.records.length >= 1) done = true;
  }
  ok(done, '整局通过 HTTP 跑完（托管）');

  var hStates = hStream.states.filter(function (s) { return s.round; });
  var sStates = sStream.states.filter(function (s) { return s.round; });
  ok(hStates.length > 5, '真人收到 ' + hStates.length + ' 份带对局的快照');
  ok(sStates.length > 5, '看客收到 ' + sStates.length + ' 份带对局的快照');

  // 去重复广播（ARCHITECTURE §6.2）：同一条 seq 只准推一次，且 seq 只增不减。
  // 一次动作如果被推成两帧（旧版就是这样），客户端会重放同一份状态、白花一次渲染。
  [['真人', hStream], ['看客', sStream]].forEach(function (pair) {
    var all = pair[1].states.map(function (s) { return s.seq; });
    var dup = 0, back = 0;
    for (var q = 1; q < all.length; q++) {
      if (all[q] === all[q - 1]) dup++;
      else if (all[q] < all[q - 1]) back++;
    }
    ok(all.length > 5 && dup === 0 && back === 0,
      pair[0] + '收到的 ' + all.length + ' 份快照 seq 严格递增（重复 ' + dup + ' 份 / 倒退 ' + back + ' 份）');
  });

  var badHands = hStates.filter(function (s) {
    return s.round.hands.some(function (h, i) { return i !== 0 && h !== null; });
  });
  ok(badHands.length === 0, '真人快照里其他三家手牌始终为 null（' + badHands.length + ' 例异常）');

  var badKitty = hStates.filter(function (s) {
    return s.round.kitty !== null ||
      (s.round.kittyOriginal !== null && s.round.enginePhase !== 'scoring');
  });
  ok(badKitty.length === 0, '真人快照里始终没有底牌（' + badKitty.length + ' 例异常）');

  // 按 seq 配对：看客那一份里「还在手上、尚未打出」的牌，
  // 绝不能出现在真人收到的同一份快照里。
  // 打出后的牌、亮出来的定主牌、历史回顾都是公开信息，先从「隐藏集合」里剔掉。
  // 「亮出来的定主牌」= 定主**实际用到的整副组合**：王 + 级牌 + 2。
  // 定主就是把这三样一起亮出来（界面 trump-who 也直接写成
  // 「某某 定主 大王 ♦6♦6 ♥2」），所以 useJoker / useTwo 同属公开信息；
  // 只标 cards 会把那张王和那张 2 误判成「藏在别人手里的暗牌」。
  var specBySeq = {};
  sStates.forEach(function (s) { specBySeq[s.seq] = s; });
  var paired = 0;
  var leakedIds = [];
  hStates.forEach(function (s) {
    if (s.round.enginePhase === 'scoring') return;
    var o = specBySeq[s.seq];
    if (!o) return;
    paired++;

    var publicIds = {};
    function mark(list) { (list || []).forEach(function (c) { if (c && c.id) publicIds[c.id] = true; }); }
    if (s.round.bestDeclaration) {
      mark(s.round.bestDeclaration.cards);
      mark([s.round.bestDeclaration.useJoker, s.round.bestDeclaration.useTwo]);
    }
    if (s.round.record) {
      mark(s.round.record.kittyOriginal);
      mark(s.round.record.kittyDiscard);
      (s.round.record.log || []).forEach(function (t) { mark(t.plays && t.plays.map(function (p) { return p.cards; }).reduce(function (a, b) { return a.concat(b); }, [])); });
      mark(s.round.record.captured && s.round.record.captured[0]);
      mark(s.round.record.captured && s.round.record.captured[1]);
    }
    mark(s.round.trickPlays && s.round.trickPlays.map(function (p) { return p.cards; }).reduce(function (a, b) { return a.concat(b); }, []));
    if (s.round.lastTrick) mark(s.round.lastTrick.plays.map(function (p) { return p.cards; }).reduce(function (a, b) { return a.concat(b); }, []));
    mark(s.round.captured && s.round.captured[0]);
    mark(s.round.captured && s.round.captured[1]);
    mark(s.round.played);
    mark(o.round.kitty);
    mark(o.round.kittyOriginal);
    mark(o.round.discarded);

    var hidden = {};
    [1, 2, 3].forEach(function (i) {
      (o.round.hands[i] || []).forEach(function (c) { if (!publicIds[c.id]) hidden[c.id] = true; });
    });
    var raw = JSON.stringify(s);
    Object.keys(hidden).forEach(function (id) {
      if (raw.indexOf('"' + id + '"') >= 0 && leakedIds.indexOf(id) < 0) leakedIds.push(id);
    });
  });
  ok(paired > 5, '按 seq 配对了 ' + paired + ' 组「真人 vs 看客」快照');
  ok(leakedIds.length === 0,
    '真人快照里不含任何「尚未打出」的他人手牌（泄露 ' + leakedIds.length + ' 张）');

  var specOk = sStates.every(function (s) {
    return s.round.hands.every(function (h) { return Array.isArray(h); });
  });
  ok(specOk, '看客每份快照都有四家手牌');
  var specKitty = sStates.filter(function (s) { return Array.isArray(s.round.kitty) && s.round.kitty.length === 8; });
  ok(specKitty.length > 0, '看客看得到 8 张底牌');

  hStream.close();
  sStream.close();

  section('回顾持久化（HTTP）');
  var recs = await req('GET', '/api/records?code=' + EC);
  ok(recs.status === 200 && recs.json.records.length >= 1, 'GET /api/records 返回记录');
  var rec1 = await req('GET', '/api/record?code=' + EC + '&round=1');
  ok(rec1.status === 200 && rec1.json.record && rec1.json.record.log.length > 0, 'GET /api/record?round=1 返回完整记录');
  ok(Array.isArray(rec1.json.record.kittyOriginal) && rec1.json.record.kittyOriginal.length === 8, '记录里有底牌');
  ok((await req('GET', '/api/record?code=' + EC + '&round=99')).status === 404, '不存在的局 → 404');
  ok((await req('GET', '/api/records?code=ZZZZ')).status === 404, '不存在的房间 → 404');

  var roomFiles = [];
  try { roomFiles = fs.readdirSync(path.join(TMP, CODE)); } catch (e) {}
  ok(roomFiles.indexOf('round-001.json') >= 0, '磁盘上有 ' + CODE + '/round-001.json');

  /* ---- 心跳：只握手、之后一个 pong 都不回 → 服务端必须主动掐掉 ----
   * 这条连接用独立房间，免得它被回收时把 T1 标成掉线，影响后面的断言。 */
  section('WebSocket 心跳（不回 pong 的僵尸连接被回收）');
  var zombie = await new Promise(function (resolve) {
    var room = null;
    req('POST', '/api/room', {}).then(function (r) {
      return req('POST', '/api/join', { code: r.json.code, name: '僵尸甲' });
    }).then(function (j) { room = j.json.code; start(j.json.token); })
      .catch(function (e) { resolve('setup: ' + (e && e.message || e)); });

    function start(token) {
      var t0 = Date.now();
      var upgraded = false;
      var done = false;
      var to = setTimeout(function () { finish('timeout'); }, 6000);
      var sock = net.connect(PORT, '127.0.0.1', function () {
        sock.write(
          'GET /api/stream?code=' + encodeURIComponent(room) +
          '&token=' + encodeURIComponent(token) + ' HTTP/1.1\r\n' +
          'Host: 127.0.0.1:' + PORT + '\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          'Sec-WebSocket-Key: ' + crypto.randomBytes(16).toString('base64') + '\r\n' +
          'Sec-WebSocket-Version: 13\r\n\r\n');
      });
      sock.on('data', function (c) {
        // 握手成功之后**故意不回 pong**，模拟拔网线的对端
        if (!upgraded) upgraded = c.toString('latin1').indexOf('101 Switching Protocols') >= 0;
      });
      sock.on('close', function () { finish(upgraded ? (Date.now() - t0) : 'no-upgrade'); });
      sock.on('error', function () { /* 由 close 收尾 */ });

      function finish(v) {
        if (done) return;
        done = true;
        clearTimeout(to);
        try { sock.destroy(); } catch (e) {}
        resolve(v);
      }
    }
  });
  ok(typeof zombie === 'number' && zombie >= 400 && zombie < 3000,
    '握手成功后不回 pong → 服务端在 2~3 个心跳周期内掐掉（' +
    (typeof zombie === 'number' ? zombie + 'ms' : zombie) + '）');

  /* ---- 反面：老实回 pong 的连接必须一直活着 ----
   * 这条是 _emit 派发名写错（'message' vs 'onMessage'）那类 bug 的守门员：
   * 一旦业务级 pong 收不到，连接会在第 2 个心跳就被掐，这里立刻红。 */
  var survived = await new Promise(function (resolve) {
    req('POST', '/api/room', {}).then(function (r) {
      return req('POST', '/api/join', { code: r.json.code, name: '心跳乙' });
    }).then(function (j) { start(j.json.code, j.json.token); })
      .catch(function (e) { resolve('setup: ' + (e && e.message || e)); });

    function start(code, token) {
      var sock = new WebSocket('ws://127.0.0.1:' + PORT +
        '/api/stream?code=' + encodeURIComponent(code) + '&token=' + encodeURIComponent(token));
      var pings = 0;
      var done = false;
      var to = setTimeout(function () { finish('timeout'); }, 6000);
      var alive = setTimeout(function () { finish(pings); }, 2200);  // 2.2s ≈ 4 个心跳周期

      sock.addEventListener('message', function (ev) {
        var m = null;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m && m.t === 'ping') { pings++; try { sock.send('{"t":"pong"}'); } catch (e) {} }
      });
      sock.addEventListener('close', function () { finish('closed@' + pings); });

      function finish(v) {
        if (done) return;
        done = true;
        clearTimeout(to);
        clearTimeout(alive);
        try { sock.close(); } catch (e) {}
        resolve(v);
      }
    }
  });
  ok(typeof survived === 'number' && survived >= 3,
    '老实回 pong 的连接扛过 4 个心跳周期仍在线（收到 ' + survived + ' 次 ping）');
}

/* ============================================================ */
async function main() {
  try {
    await tableTests();
    await httpTests();
  } catch (e) {
    failed++;
    console.error('\n测试异常：', e && e.stack || e);
  }

  console.log('\n----------------------------------------');
  console.log('server: passed=' + passed + ' failed=' + failed);
  try { srv.server.close(); } catch (e) {}
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  process.exit(failed ? 1 : 0);
}

main();
