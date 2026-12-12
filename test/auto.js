/*
 * 托管策略单元测试：
 *  - AUTO_STRATEGIES 预设齐全、名称可查
 *  - 每种策略在任意局面下都返回“合法”的一组牌
 *  - 出牌评估 playStrategies：六种策略、合法在手、评分→胜率、≥3 种出法
 *  - 用托管策略跑完整局，200 分仍守恒
 */
'use strict';
var E = require('../js/engine.js');
var Bots = require('../js/bots.js');

var failures = 0;
function ok(cond, msg) {
  if (cond) console.log('  ok  ' + msg);
  else { failures++; console.error('  FAIL ' + msg); }
}
function key(cards) { return cards.map(function (c) { return c.id; }).sort().join('|'); }

// --- 1) 预设策略 ---
console.log('预设策略:');
ok(Bots.AUTO_STRATEGIES.length >= 4, '至少预设 4 种策略，实际 ' + Bots.AUTO_STRATEGIES.length);
var ids = Bots.AUTO_STRATEGIES.map(function (s) { return s.id; });
['follow', 'grab', 'defend', 'team', 'control', 'random'].forEach(function (id) {
  ok(ids.indexOf(id) !== -1, '包含策略 ' + id);
});
ok(Bots.AUTO_STRATEGIES.every(function (s) { return s.name && s.desc; }), '每种策略都有名称与说明');
ok(Bots.autoStrategyName('grab') === '抢分激进', 'autoStrategyName 查表正确');
ok(Bots.autoStrategyName('nope') === 'nope', '未知策略回退为原 id');

// --- 2) 每种策略在随机局面下都返回合法牌 ---
console.log('策略合法性:');
var strategies = ids.slice();
var rngSeed = 12345;
function rnd() { rngSeed = (rngSeed * 1103515245 + 12345) & 0x7fffffff; return rngSeed / 0x7fffffff; }

var legalChecks = 0, nullReturns = 0;
var sampleRounds = 6;
for (var t = 0; t < sampleRounds; t++) {
  var round = new E.Round({ defendingTeam: t % 2, trumpRank: E.MIN_LEVEL, dealer: t % 4, rng: rnd });
  round.endDeclaring();
  var ks = round.kittySeat();
  if (round.kittyFaceDown) round.skipKitty();   // 底牌暗置：不取不扣
  else {
    round.pickupKitty();
    round.discardKitty(ks, Bots.botDiscardKitty(round.hands[ks], round.ctx(), 'medium'));
  }

  var step = 0;
  while (round.phase === 'playing' && step < 400) {
    step++;
    var seat = round.turn;
    var legal = round.legalPlays(seat);
    if (!legal.length) break;

    strategies.forEach(function (s) {
      var pick = Bots.autoChoosePlay(s, round.hands[seat], round.trickPlays, round.ctx(), seat, { played: [] });
      if (!pick) { nullReturns++; return; }
      var found = legal.some(function (p) { return key(p) === key(pick); });
      legalChecks++;
      if (!found) {
        failures++;
        console.error('  FAIL 策略 ' + s + ' 第 ' + round.trickIndex + ' 轮 座 ' + seat +
          ' 返回了非法牌 ' + key(pick));
      }
    });

    // 轮换策略推进，覆盖所有策略的实战路径
    var advStrategy = strategies[step % strategies.length];
    var choice = Bots.autoChoosePlay(advStrategy, round.hands[seat], round.trickPlays, round.ctx(), seat, { played: [] }) || legal[0];
    var res = round.play(seat, choice);
    if (!res.ok) { failures++; console.error('  FAIL 推进出牌失败: ' + JSON.stringify(res)); break; }
  }
}
ok(legalChecks > 200, '共校验 ' + legalChecks + ' 次策略选牌合法性');
ok(nullReturns === 0, '有牌可出时策略从不返回 null（null 次数 ' + nullReturns + '）');

// --- 2b) 出牌评估：六个策略在随机局面下都给出合法、在手的候选 ---
console.log('出牌评估:');
var peSituations = 0, peStratsBad = 0, peNull = 0, peIllegal = 0;
var peWinRateBad = 0, peFloorMiss = 0, peDistinctSum = 0, peRich = 0;
for (var t2 = 0; t2 < sampleRounds; t2++) {
  var round2 = new E.Round({ defendingTeam: t2 % 2, trumpRank: E.MIN_LEVEL, dealer: t2 % 4, rng: rnd });
  round2.endDeclaring();
  var ks2 = round2.kittySeat();
  if (round2.kittyFaceDown) round2.skipKitty();
  else {
    round2.pickupKitty();
    round2.discardKitty(ks2, Bots.botDiscardKitty(round2.hands[ks2], round2.ctx(), 'medium'));
  }

  var step2 = 0;
  while (round2.phase === 'playing' && step2 < 400) {
    step2++;
    var seat2 = round2.turn;
    var legal2 = round2.legalPlays(seat2);
    if (!legal2.length) break;

    var st2 = Bots.playStrategies(round2.hands[seat2], round2.trickPlays, round2.ctx(), seat2, {});
    peSituations++;
    if (st2.length !== 6) peStratsBad++;

    var seen2 = {};
    st2.forEach(function (s) {
      if (!s.play || !s.play.length) { peNull++; return; }
      var inLegal = legal2.some(function (p) { return key(p) === key(s.play); });
      var inHand = s.play.every(function (c) {
        return round2.hands[seat2].some(function (h) { return h.id === c.id; });
      });
      if (!inLegal || !inHand) peIllegal++;
      var expect = Math.max(25, Math.min(85, Math.round(42 + s.score * 0.4)));
      if (s.winRate !== expect) peWinRateBad++;
      seen2[key(s.play)] = 1;
    });
    var distinct2 = Object.keys(seen2).length;
    peDistinctSum += distinct2;
    var legalKinds2 = {};
    legal2.forEach(function (p) { legalKinds2[key(p)] = 1; });
    var kinds2 = Object.keys(legalKinds2).length;
    if (kinds2 >= 3) peRich++;
    if (distinct2 < Math.min(3, kinds2)) peFloorMiss++;

    var choice2 = st2[step2 % st2.length].play;
    var res2 = round2.play(seat2, choice2);
    if (!res2.ok) { failures++; console.error('  FAIL 出牌评估推进失败: ' + JSON.stringify(res2)); break; }
  }
}
ok(peSituations > 50, '共采样 ' + peSituations + ' 个出牌局面');
ok(peStratsBad === 0, '每个局面都给出 6 种策略（异常 ' + peStratsBad + '）');
ok(peNull === 0, '策略从不给出空候选（异常 ' + peNull + '）');
ok(peIllegal === 0, '候选出牌全部合法且在手（异常 ' + peIllegal + '）');
ok(peWinRateBad === 0, '胜率一律由评分推出（异常 ' + peWinRateBad + '）');
ok(peFloorMiss === 0, '合法出法 ≥3 种时至少给出 3 种不同出法（异常 ' + peFloorMiss + '）');
ok(peRich > 0, '采样到 ' + peRich + ' 个「不同合法出法 ≥3 种」的局面，这些局面全部给出 ≥3 种出法');
console.log('  平均不同出法数 ' + (peDistinctSum / peSituations).toFixed(2) +
  '（跟对子/跟三张等「合法出法本身不足 3 种」的局面按其实际种数计）');

// --- 3) 策略跑完整局，200 分守恒 ---
console.log('托管整局:');
var total = 0;
strategies.forEach(function (s, i) {
  var r2 = new E.Round({ defendingTeam: i % 2, trumpRank: E.MIN_LEVEL, dealer: i, rng: rnd });
  r2.endDeclaring();
  var k2 = r2.kittySeat();
  if (r2.kittyFaceDown) r2.skipKitty();          // 底牌暗置：不取不扣
  else {
    r2.pickupKitty();
    r2.discardKitty(k2, Bots.botDiscardKitty(r2.hands[k2], r2.ctx(), 'hard'));
  }
  var guard = 0;
  while (r2.phase === 'playing' && guard++ < 500) {
    var st = r2.turn;
    var lg = r2.legalPlays(st);
    var ch = Bots.autoChoosePlay(s, r2.hands[st], r2.trickPlays, r2.ctx(), st, { played: [] }) || lg[0];
    if (!r2.play(st, ch).ok) { failures++; console.error('  FAIL ' + s + ' 推进失败'); break; }
  }
  var sum = r2.points[0] + r2.points[1];
  total += sum;
  var expectedSum = E.TOTAL_POINTS - r2.kittyPoints + r2.kittyAwarded;
  ok(r2.phase === 'scoring' && sum === expectedSum,
    '策略 ' + s + ' 打完整局，比分 ' + r2.points[0] + ':' + r2.points[1] + ' = ' + sum +
    '（期望 ' + expectedSum + '，抠底' + (r2.kouDi ? '×' + r2.kittyMultiplier : '否') + '）');
  ok(r2.order.length === 4, '策略 ' + s + ' 四家均已出完');
});

if (failures) {
  console.error('\nAUTO STRATEGY TESTS FAILED (' + failures + ')');
  process.exit(1);
}
console.log('\nALL AUTO STRATEGY TESTS PASSED');
