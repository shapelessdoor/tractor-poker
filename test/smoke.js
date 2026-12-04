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

function runRound(defendingTeam, trumpRank, dealer, rng, difficulty) {
  var r = new E.Round({ defendingTeam: defendingTeam, trumpRank: trumpRank, dealer: dealer, rng: rng });
  var ctx0 = function () { return r.ctx(); };

  // ---- 亮主 ----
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
  r.pickupKitty();
  var hand33 = r.hands[ks];
  assert(hand33.length === 33, 'kitty pickup => 33 cards, got ' + hand33.length);
  var discard = Bots.botDiscardKitty(hand33, r.ctx(), difficulty);
  assert(discard.length === 8, 'discard 8');
  var ok = r.discardKitty(ks, discard);
  assert(ok, 'discardKitty ok');
  assert(r.hands[ks].length === 25, 'back to 25');
  assert(r.phase === 'playing', 'playing phase');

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
  assert(totalPoints === E.TOTAL_POINTS, 'points conserved ==200, got ' + totalPoints + ' ' + JSON.stringify(r.points));

  return r;
}

// 单局测试
['easy', 'medium', 'hard'].forEach(function (diff) {
  var r = runRound(0, 2, 0, makeRng(12345), diff);
  console.log('round ok [' + diff + '] points=', r.points, 'order=', r.order,
    'trumpSuit=', r.trumpSuit, 'declarer=', r.declarerSeat, 'kittyPts=', r.kittyPoints);
});

// 升级逻辑单测
var lv = { 0: 2, 1: 2 };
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
  var levels = { 0: 2, 1: 2 };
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
