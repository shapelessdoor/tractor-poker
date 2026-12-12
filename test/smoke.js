/* Node 自测：机器人自对弈，验证引擎守恒与不崩溃。 */
var E = require('../js/engine.js');
var Bots = require('../js/bots.js');

function assert(cond, msg) {
  if (!cond) { console.error('ASSERT FAIL:', msg); process.exitCode = 1; throw new Error(msg); }
}

// 简单可复现随机
function makeRng(seed) {
  var s = seed >>> 0;
  return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function runRound(defendingTeam, trumpRank, dealer, rng, difficulty, forceKitty, dealStyle) {
  var r = new E.Round({
    defendingTeam: defendingTeam, trumpRank: trumpRank, dealer: dealer, rng: rng,
    dealStyle: dealStyle,
    // 强制底牌分的用例必须走「取底牌」路径，否则无法验证抠底按末轮张数计分
    kittyFaceDown: forceKitty != null ? false : undefined
  });
  var ctx0 = function () { return r.ctx(); };

  // ---- 定主 ----
  var order = [];
  for (var i = 1; i <= 4; i++) order.push((dealer + i) % 4);
  order.forEach(function (seat) {
    if (!r.canDeclare(seat)) return;
    var decl = Bots.botDeclare(r.hands[seat], r.trumpRank, r.bestDeclaration, difficulty, seat, r.defendingTeam);
    if (decl) r.declare(seat, decl);
  });
  r.endDeclaring();

  // ---- 底牌 ----
  var ks = r.kittySeat();
  var origKitty; // 真正不在桌面上的底牌分

  if (r.kittyFaceDown) {
    // 底牌暗置：无人定主 → 庄家不能拿和看底牌
    assert(r.pickupKitty() === false, '暗置时 pickupKitty 必须失败');
    assert(r.discardKitty(ks, []) === false, '暗置时 discardKitty 必须失败');
    assert(r.skipKitty(), 'skipKitty ok');
    assert(r.phase === 'playing', '暗置后直接进入出牌, got ' + r.phase);
    assert(r.turn === ks, '暗置时由坐庄人先出, got ' + r.turn);
    assert(r.hands[ks].length === 25, '暗置时手牌仍 25, got ' + r.hands[ks].length);
    assert(r.kittyAwarded === 0 && r.kittyMultiplier === 1 && r.kouDi === false,
      '暗置时 底牌不计入 / 不按末轮张数计 / 不抠底');
    assert(r.discarded.length === 0, '暗置时没有扣下的底牌');
    origKitty = r.kittyPoints;                   // 整副底牌的分（均不入局）
    r._tableBase = E.TOTAL_POINTS - origKitty;
  } else {
    assert(r.pickupKitty(), 'pickupKitty ok');
    var hand33 = r.hands[ks];
    assert(hand33.length === 33, 'kitty pickup => 33 cards, got ' + hand33.length);
    var discard = Bots.botDiscardKitty(hand33, r.ctx(), difficulty);
    assert(discard.length === 8, 'discard 8');
    var ok = r.discardKitty(ks, discard);
    assert(ok, 'discardKitty ok');
    assert(r.turn === ks, '扣完底牌由坐庄人先出, got ' + r.turn);
    origKitty = r.kittyPoints;                   // 真正被埋掉的底牌分
    if (forceKitty != null) r.kittyPoints = forceKitty; // 强制底牌含分，用来验证抠底计分
    r._tableBase = E.TOTAL_POINTS - origKitty;   // 桌面上（非底牌）产生的总分
    assert(r.hands[ks].length === 25, 'back to 25');
    assert(r.phase === 'playing', 'playing phase');
  }

  // ---- 出牌 ----
  var memory = { played: [] };
  var guard = 0;
  while (r.phase === 'playing') {
    if (++guard > 5000) throw new Error('playing loop runaway');
    var seat = r.turn;
    var legal = r.legalPlays(seat);
    assert(legal.length > 0, 'has legal play seat ' + seat + ' trick ' + r.trickIndex);
    var play = Bots.botChoosePlay(r.hands[seat], r.trickPlays, r.ctx(), seat, difficulty, memory);
    assert(play, 'bot produced play');
    var res = r.play(seat, play);
    assert(res.ok, 'play ok: ' + res.reason + ' seat ' + seat);
    play.forEach(function (c) { memory.played.push(c); });
  }

  // ---- 结算 ----
  assert(r.phase === 'scoring', 'scoring phase');
  var totalCards = r.hands.reduce(function (a, h) { return a + h.length; }, 0);
  assert(totalCards === 0, 'all hands empty, got ' + totalCards);
  assert(r.order.length === 4, 'order len 4, got ' + r.order.length + ' ' + JSON.stringify(r.order));
  assert(r.trickIndex >= 1, 'at least one trick, got ' + r.trickIndex);

  var totalPoints = r.points[0] + r.points[1];
  // 桌面分 + 底牌计入（闲家抠底时按末轮出牌张数计），故总分可能 > 200
  var expected = r._tableBase + r.kittyAwarded;
  assert(totalPoints === expected,
    'points = 桌面分 + 底牌计入, got ' + totalPoints + ' expected ' + expected + ' ' + JSON.stringify(r.points));
  // 倍数 = 末轮出牌张数：1（单张）或偶数（对子/拖拉机），上限为单圈最大可能张数
  assert(r.kittyMultiplier >= 1 && r.kittyMultiplier <= 26 &&
    (r.kittyMultiplier === 1 || r.kittyMultiplier % 2 === 0),
    'kittyMultiplier 应为末轮张数(1 或偶数 ≤26), got ' + r.kittyMultiplier);
  if (r.kittyFaceDown) {
    assert(r.kittyAwarded === 0, '暗置时 kittyAwarded = 0, got ' + r.kittyAwarded);
    assert(r.kouDi === false, '暗置时 kouDi = false');
  } else {
    assert(r.kittyAwarded === r.kittyPoints * r.kittyMultiplier, 'kittyAwarded = kittyPoints × multiplier');
    if (r.kouDi) assert(r.kittyMultiplier >= 1, '抠底时倍数至少 ×1, got ' + r.kittyMultiplier);
    else assert(r.kittyMultiplier === 1, '保底(庄家赢末轮)必须 ×1, got ' + r.kittyMultiplier);
    assert(r.kouDi === (E.teamOf(r.lastTrickWinner) !== r.defendingTeam), 'kouDi = 末轮赢家不是坐庄方');
  }
  if (r.kittyPoints > 0) {
    console.log('    ' + (r.kittyFaceDown ? '底牌暗置' : '抠底') + ':',
      r.kittyFaceDown ? '不入局' : (r.kouDi ? '是' : '否(保底)'), '×' + r.kittyMultiplier,
      '底牌', r.kittyPoints, '→ 计入', r.kittyAwarded, '末轮牌型', r.lastTrickType);
  }

  // ---- 分牌明细：各队赢到的**具体**分牌（5 / 10 / K），供侧栏「本局得分」展示 ----
  var capFace = 0, offTable = 0;
  (r.kittyFaceDown ? r.kittyOriginal : r.discarded).forEach(function (c) {
    offTable += E.pointValue(c);
  });
  [0, 1].forEach(function (t) {
    var list = r.captured[t] || [];
    var face = 0;
    list.forEach(function (c) {
      assert(E.pointValue(c) > 0, 'captured 只应存分牌，got ' + JSON.stringify(c));
      face += E.pointValue(c);
    });
    capFace += face;
    if (forceKitty == null) {
      var diff = r.points[t] - face;
      assert(diff >= 0,
        '分牌牌面和不得超过该队得分, team=' + t + ' face=' + face + ' pts=' + r.points[t]);
      if (diff > 0) {
        assert(r.kittyMultiplier > 1 && diff === r.kittyAwarded - r.kittyPoints,
          '得分差额只能来自底牌按末轮张数计入, team=' + t + ' diff=' + diff +
          ' mult=' + r.kittyMultiplier + ' awarded=' + r.kittyAwarded);
      }
    }
  });
  // 底牌暗置时那 8 张从未入局，仍算「桌面上没有的分」；正常扣下的底牌
  // 会连同分牌一起计入 captured（末轮赢家拿到底牌分），所以不必再扣一次。
  var stillOffTable = r.kittyFaceDown ? offTable : 0;
  assert(capFace === E.TOTAL_POINTS - stillOffTable,
    'captured 分牌牌面和 = 全部分牌 - 未入局的分, got ' + capFace +
    ' 期望 ' + (E.TOTAL_POINTS - stillOffTable));
  var capN = (r.captured[0] || []).length + (r.captured[1] || []).length;
  assert(capN > 0, '本局至少记到一张分牌, got ' + capN);

  return r;
}

// 单局测试
['easy', 'medium', 'hard'].forEach(function (diff) {
  var r = runRound(0, 3, 0, makeRng(12345), diff);
  console.log('round ok [' + diff + '] points=', r.points, 'order=', r.order,
    'trumpSuit=', r.trumpSuit, 'declarer=', r.declarerSeat, 'kittyPts=', r.kittyPoints);
});

// ---- 发牌牌风：非默认牌风同样要整局跑通、分数守恒、牌一张不丢 ----
console.log('\n发牌牌风：');
['tractor', 'points', 'trump', 'single'].forEach(function (st) {
  var pts = 0;
  for (var i = 0; i < 3; i++) {
    var r = runRound(0, 3, 0, makeRng(60000 + i * 97), 'medium', null, st);
    assert(r.dealStyleApplied && r.dealStyleApplied.style === st, '牌风 ' + st + ' 应已应用');
    assert(r.hands[0].length === 0 && r.hands[1].length === 0 &&
      r.hands[2].length === 0 && r.hands[3].length === 0, '牌风 ' + st + ' 四家牌应打完');
    pts = r.points[0] + r.points[1];
  }
  console.log('  ' + st + ' 连跑 3 局 OK（末局总分 ' + pts + '，守恒断言在 runRound 内）');
});

// ---- 抠底计分：强制底牌含 30 分，跑多局验证倍数与保底/抠底两条分支 ----
console.log('\n抠底计分（强制底牌 30 分）：');
var sawKou = false, sawBao = false, sawMult = {}, sawTypes = {};
for (var si = 0; si < 40; si++) {
  var kr = runRound(si % 2, 3, si % 4, makeRng(1000 + si), 'hard', 30);
  if (kr.kouDi) { sawKou = true; sawMult[kr.kittyMultiplier] = true; sawTypes[kr.lastTrickType] = true; }
  else { sawBao = true; assert(kr.kittyMultiplier === 1 && kr.kittyAwarded === 30, '保底必须 ×1、计入 30'); }
  assert(kr.points[0] + kr.points[1] === kr._tableBase + kr.kittyAwarded,
    '强制底牌 30 时总分应为 桌面分+计入，got ' + (kr.points[0] + kr.points[1]) +
    ' 期望 ' + (kr._tableBase + kr.kittyAwarded));
}
assert(sawKou, '40 局中应出现过闲家抠底');
assert(sawBao, '40 局中应出现过庄家保底');
assert(Object.keys(sawMult).every(function (k) {
  var m = +k; return m >= 1 && m <= 26 && (m === 1 || m % 2 === 0);
}), '抠底倍数应 = 末轮出牌张数（1 或偶数且 ≤26），got ' + Object.keys(sawMult).join(','));
console.log('  抠底倍数出现：', Object.keys(sawMult).sort().join(', ') || '无',
  '| 末轮牌型：', Object.keys(sawTypes).join(', ') || '无');

// ---- 末轮抠底：确定性构造（单张/对子/拖拉机 × 抠底/保底）----
var _tid = 0;
function S(rk) { return { id: 'S' + rk + '_' + (_tid++), suit: 'S', rank: rk, joker: null, deck: 0 }; }

// 用4 手剧本牌直接打完“最后一圈”，验证倍数与计分
function playLastTrick(defendingTeam, kitty, plays) {
  var r = new E.Round({ defendingTeam: defendingTeam, trumpRank: 3, dealer: 0, rng: makeRng(4242), kittyFaceDown: false });
  r.endDeclaring();                       // 无人定主 → 无主(NT)
  r.pickupKitty();
  var ks = r.kittySeat();
  r.discardKitty(ks, Bots.botDiscardKitty(r.hands[ks], r.ctx(), 'hard'));
  r.kittyPoints = kitty;
  r.hands = plays.map(function (p) { return p.slice(); });
  r.trickPlays = [];
  r.order = [];
  r.turn = 0;
  for (var i = 0; i < 4; i++) {
    var res = r.play(i, r.hands[i].slice());
    assert(res.ok, '末轮出牌应合法: ' + (res.reason || '') + ' seat ' + i);
  }
  assert(r.phase === 'scoring', '末轮后进入结算');
  assert(r.order.length === 4, '四家均出完');
  var trickPts = 0;
  plays.forEach(function (p) { p.forEach(function (c) { trickPts += E.pointValue(c); }); });
  assert(r.points[0] + r.points[1] === trickPts + r.kittyAwarded,
    '总分 = 本轮分 + 底牌计入, got ' + (r.points[0] + r.points[1]) +
    ' 期望 ' + (trickPts + r.kittyAwarded));
  r._trickPts = trickPts;
  return r;
}

// (1) 闲家抠底 · 单张 → ×1（seat1 = 闲家赢）
var k1 = playLastTrick(0, 40, [[S(4)], [S(14)], [S(5)], [S(6)]]);
assert(k1.kouDi && k1.kittyMultiplier === 1 && k1.kittyAwarded === 40,
  '单张抠底 ×1（按末轮 1 张）, got kouDi=' + k1.kouDi + ' ×' + k1.kittyMultiplier);
assert(k1.lastTrickType === 'single', '末轮最大牌型 single, got ' + k1.lastTrickType);
assert(k1.points[0] === 0 && k1.points[1] === k1._trickPts + 40,
  '分全部归闲家, got ' + JSON.stringify(k1.points));

// (2) 闲家抠底 · 对子 → ×2
var k2 = playLastTrick(0, 40, [
  [S(4), S(4)], [S(14), S(14)], [S(5), S(5)], [S(6), S(6)]
]);
assert(k2.kouDi && k2.kittyMultiplier === 2 && k2.kittyAwarded === 80,
  '对子抠底 ×2（按末轮 2 张）, got ×' + k2.kittyMultiplier);
assert(k2.lastTrickType === 'pair', '末轮最大牌型 pair, got ' + k2.lastTrickType);
assert(k2.points[1] === k2._trickPts + 80, '闲家得分 = 本轮 + 80, got ' + JSON.stringify(k2.points));

// (3) 闲家抠底 · 2连对拖拉机 → ×4（4 张算 4 倍）
var k3 = playLastTrick(0, 40, [
  [S(4), S(4), S(5), S(5)],
  [S(14), S(14), S(13), S(13)],
  [S(12), S(12), S(11), S(11)],
  [S(10), S(10), S(9), S(9)]
]);
assert(k3.kouDi && k3.kittyMultiplier === 4 && k3.kittyAwarded === 160,
  '2连对拖拉机抠底 ×4（4 张）, got ×' + k3.kittyMultiplier);
assert(k3.lastTrickType === 'tractor', '末轮最大牌型 tractor, got ' + k3.lastTrickType);
assert(k3.points[1] === k3._trickPts + 160, '闲家得分 = 本轮 + 160, got ' + JSON.stringify(k3.points));

// (3b) 闲家抠底 · 3连对拖拉机 → ×6（6 张算 6 倍）
var k3b = playLastTrick(0, 40, [
  [S(4), S(4), S(5), S(5), S(6), S(6)],
  [S(14), S(14), S(13), S(13), S(12), S(12)],
  [S(11), S(11), S(10), S(10), S(9), S(9)],
  [S(8), S(8), S(7), S(7), S(6), S(6)]
]);
assert(k3b.kouDi && k3b.kittyMultiplier === 6 && k3b.kittyAwarded === 240,
  '3连对拖拉机抠底 ×6（6 张）, got ×' + k3b.kittyMultiplier);
assert(k3b.lastTrickType === 'tractor', '末轮最大牌型 tractor, got ' + k3b.lastTrickType);

// (4) 庄家保底 · 单张 → ×1
var k4 = playLastTrick(0, 40, [[S(14)], [S(4)], [S(5)], [S(6)]]);
assert(!k4.kouDi && k4.kittyMultiplier === 1 && k4.kittyAwarded === 40,
  '保底必须 ×1, got kouDi=' + k4.kouDi + ' ×' + k4.kittyMultiplier);
assert(k4.points[0] === k4._trickPts + 40 && k4.points[1] === 0, '保底分数归庄家');

// (5) 庄家保底 · 拖拉机领出 → 仍 ×1
var k5 = playLastTrick(0, 40, [
  [S(14), S(14), S(13), S(13)],
  [S(12), S(12), S(11), S(11)],
  [S(10), S(10), S(9), S(9)],
  [S(8), S(8), S(7), S(7)]
]);
assert(!k5.kouDi && k5.kittyMultiplier === 1 && k5.kittyAwarded === 40,
  '庄家拖拉机保底仍 ×1, got ×' + k5.kittyMultiplier);
console.log('末轮抠底确定性用例 OK（单张×1 / 对子×2 / 2连对×4 / 3连对×6 / 保底×1）');

// 升级逻辑单测
var lv = { 0: 3, 1: 3 };
var adv = E.advanceRound(lv, { defendingTeam: 0, points: { 0: 180, 1: 20 }, order: [0, 1, 2, 3] });
assert(adv.winnerTeam === 0, 'defending wins when opp<80');
console.log('advance opp=20 =>', adv.reason, 'adv', adv.advance, 'levels', adv.levels);

var adv2 = E.advanceRound(lv, { defendingTeam: 0, points: { 0: 100, 1: 100 }, order: [1, 3, 0, 2] });
assert(adv2.winnerTeam === 1, 'opp steals when opp>=80');
console.log('advance opp=100 =>', adv2.reason, 'adv', adv2.advance, 'levels', adv2.levels);

// 双上
var adv3 = E.advanceRound(lv, { defendingTeam: 0, points: { 0: 200, 1: 0 }, order: [0, 2, 1, 3] });
assert(adv3.advance === 3 && adv3.detail.doubleTop, 'double top => +3');
console.log('double top =>', adv3.reason, 'adv', adv3.advance);

// 整局循环
function runGame(difficulty, maxRounds) {
  var levels = { 0: 3, 1: 3 };
  var defendingTeam = 0;
  var dealer = 0;
  var history = [];
  var rng = makeRng(999);
  for (var round = 0; round < maxRounds; round++) {
    var trumpRank = levels[defendingTeam];
    var r = runRound(defendingTeam, trumpRank, dealer, rng, difficulty);
    var before = { 0: levels[0], 1: levels[1] };
    var scoring = r.scoringResult(levels);
    var over = E.checkGameOver(before, scoring);
    levels = scoring.levels;
    defendingTeam = scoring.defendingTeamNext;
    dealer = (dealer + 1) % 4;
    history.push({ round: round + 1, points: r.points, order: r.order, levels: { 0: levels[0], 1: levels[1] }, winner: scoring.winnerTeam, reason: scoring.reason });
    if (over.over) { console.log('GAME OVER winner team', over.winnerTeam); break; }
  }
  return history;
}

var hist = runGame('hard', 60);
console.log('\n整局跑通，共', hist.length, '局。前几局：');
hist.slice(0, 5).forEach(function (h) { console.log(JSON.stringify(h)); });
console.log('最终级牌：', JSON.stringify(hist[hist.length - 1].levels));

console.log('\nALL SMOKE TESTS PASSED');
