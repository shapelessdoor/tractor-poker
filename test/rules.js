/* 针对规则的单元测试 */
var E = require('../js/engine.js');
function assert(c, m) { if (!c) { console.error('FAIL:', m); process.exit(1); } }

var CTX5S = { trumpRank: 5, trumpSuit: 'S' }; // 级牌=5, 主花色=黑桃
function card(suit, rank) { return { id: suit + rank + Math.random(), suit: suit, rank: rank, joker: null, deck: 0 }; }
function joker(t) { return { id: t + Math.random(), suit: null, rank: null, joker: t, deck: 0 }; }

// ---- 主牌大小 ----
var bj = E.strength(joker('BJ'), CTX5S);
var sj = E.strength(joker('SJ'), CTX5S);
var levelS = E.strength(card('S', 5), CTX5S);   // 主花色级牌
var levelH = E.strength(card('H', 5), CTX5S);   // 级牌非主花色
var sA = E.strength(card('S', 14), CTX5S);      // 主花色A
var offA = E.strength(card('H', 14), CTX5S);    // 副牌A
assert(bj > sj, '大王>小王');
assert(sj > levelS, '小王>主花色级牌');
assert(levelS > levelH, '主花色级牌>级牌');
assert(levelH > sA, '级牌>主花色A');
assert(sA > offA, '主花色>副牌');
console.log('主牌大小 OK');

// ---- 级牌从自然序移除 ----
// 级牌=5 黑桃主；S4 与 S6 在主花色中应相邻（拖拉机 4466）
function pair(r, s) { return [card(s, r), card(s, r)]; }
var tractor466 = [card('S', 4), card('S', 4), card('S', 6), card('S', 6)];
assert(E.isTractor(tractor466, CTX5S), '4455去掉级牌后 4466 拖拉机');
// 含级牌对的不能成拖拉机
var withLevel = [card('S', 4), card('S', 4), card('S', 5), card('S', 5), card('S', 6), card('S', 6)];
assert(!E.isTractor(withLevel, CTX5S), '含级牌对不成拖拉机');
console.log('级牌移除 + 拖拉机 OK');

// ---- 对子 ----
assert(E.isPair([card('S', 7), card('S', 7)], CTX5S), '同花色同点数对子');
assert(!E.isPair([card('S', 7), card('H', 7)], CTX5S), '不同花色不是对子');
assert(E.isPair([joker('SJ'), joker('SJ')], CTX5S), '对小王');
assert(E.isPair([joker('BJ'), joker('BJ')], CTX5S), '对大王');
assert(!E.isPair([joker('SJ'), joker('BJ')], CTX5S), '小王大王不是对子');
assert(E.playType([card('S', 7), card('S', 7)], CTX5S) === 'pair', 'pair type');
assert(E.playType([card('S', 7)], CTX5S) === 'single', 'single type');
assert(E.playType([card('S', 7), card('H', 7)], CTX5S) === null, '非对子非单 null');
console.log('对子 OK');

// ---- 跟牌合法性 ----
var trumpRank = 2, TS = { trumpRank: 2, trumpSuit: 'S' };
// 领单张黑桃3，手上有黑桃须跟黑桃
var hand = [card('S', 9), card('H', 14), card('D', 3)];
var led = [{ seat: 1, cards: [card('S', 3)], type: 'single' }];
assert(!E.isLegalPlay(hand, [hand[1]], led, TS), '有黑桃不能垫红桃');
assert(E.isLegalPlay(hand, [hand[0]], led, TS), '跟黑桃');
// 没黑桃可垫任意
var hand2 = [card('H', 14), card('D', 3)];
assert(E.isLegalPlay(hand2, [hand2[0]], led, TS), '无黑桃可垫');
// 领对子，有对跟对
var ledPair = [{ seat: 1, cards: [card('S', 3), card('S', 3)], type: 'pair' }];
var handPair = [card('S', 9), card('S', 9), card('S', 4)];
assert(!E.isLegalPlay(handPair, [handPair[0], handPair[2]], ledPair, TS), '有对子不能不跟对');
assert(E.isLegalPlay(handPair, [handPair[0], handPair[1]], ledPair, TS), '跟对子');
// 领对子无对，须出2张同花色
var handNoPair = [card('S', 9), card('S', 4), card('H', 4)];
assert(!E.isLegalPlay(handNoPair, [handNoPair[0], handNoPair[2]], ledPair, TS), '领对子须出2张黑桃');
assert(E.isLegalPlay(handNoPair, [handNoPair[0], handNoPair[1]], ledPair, TS), '领对子出2张黑桃(不必凑对)');
console.log('跟牌 OK');

// ---- 赢牌 ----
// 领黑桃5，黑桃A，主牌黑桃级牌2，小王，大王
function trick(plays) { return plays.map(function (p, i) { return { seat: i, cards: p.cards, type: p.type }; }); }
var T = TS;
// 单张：同花色高者胜
var w = E.resolveTrick(trick([{ cards: [card('S', 5)], type: 'single' }, { cards: [card('S', 14)], type: 'single' }, { cards: [card('S', 9)], type: 'single' }, { cards: [card('H', 14)], type: 'single' }]), T);
assert(w.seat === 1, '黑桃A胜（级牌2已移除自然序，主花色A高）, got ' + w.seat);
// 主花色压副牌A（领副牌）
w = E.resolveTrick(trick([{ cards: [card('H', 9)], type: 'single' }, { cards: [card('H', 14)], type: 'single' }, { cards: [card('S', 3)], type: 'single' }, { cards: [card('D', 14)], type: 'single' }]), T);
assert(w.seat === 2, '黑桃3(主)压副牌A');
// 级牌2压A
w = E.resolveTrick(trick([{ cards: [card('S', 14)], type: 'single' }, { cards: [card('H', 2)], type: 'single' }, { cards: [card('S', 9)], type: 'single' }, { cards: [card('H', 9)], type: 'single' }]), T);
assert(w.seat === 1, '级牌2压A');
// 大王压一切
w = E.resolveTrick(trick([{ cards: [joker('BJ')], type: 'single' }, { cards: [card('S', 14)], type: 'single' }, { cards: [joker('SJ')], type: 'single' }, { cards: [card('S', 2)], type: 'single' }]), T);
assert(w.seat === 0, '大王最大');
// 小王压级牌+主
w = E.resolveTrick(trick([{ cards: [card('S', 2)], type: 'single' }, { cards: [joker('SJ')], type: 'single' }, { cards: [card('S', 14)], type: 'single' }, { cards: [card('H', 2)], type: 'single' }]), T);
assert(w.seat === 1, '小王压级牌');
// 平局先出胜（两张相同）
w = E.resolveTrick(trick([{ cards: [card('S', 9)], type: 'single' }, { cards: [card('S', 9)], type: 'single' }, { cards: [card('S', 3)], type: 'single' }, { cards: [card('H', 9)], type: 'single' }]), T);
assert(w.seat === 0, '相同强度先出胜');
// 对子领出：需对子压
w = E.resolveTrick(trick([
  { cards: [card('S', 9), card('S', 9)], type: 'pair' },
  { cards: [card('S', 14), card('H', 14)], type: 'pair' }, // 不是对子不能压
  { cards: [card('S', 10), card('S', 10)], type: 'pair' },
  { cards: [card('S', 14), card('S', 14)], type: 'pair' }   // 对A最高
]), T);
assert(w.seat === 3, '对A压对10；非对子不能压');
console.log('赢牌 OK');

// ---- 无主(NT) ----
var NT = { trumpRank: 2, trumpSuit: null };
w = E.resolveTrick(trick([{ cards: [card('S', 14)], type: 'single' }, { cards: [card('H', 9)], type: 'single' }, { cards: [card('S', 3)], type: 'single' }, { cards: [card('D', 14)], type: 'single' }]), NT);
assert(w.seat === 0, 'NT无主花色，同花色高者胜');
w = E.resolveTrick(trick([{ cards: [card('S', 14)], type: 'single' }, { cards: [card('H', 2)], type: 'single' }, { cards: [card('S', 3)], type: 'single' }, { cards: [card('D', 14)], type: 'single' }]), NT);
assert(w.seat === 1, 'NT级牌2是主，压A');
console.log('无主 OK');

// ---- 分牌 ----
assert(E.pointValue(card('S', 5)) === 5, '5=5');
assert(E.pointValue(card('S', 10)) === 10, '10=10');
assert(E.pointValue(card('S', 13)) === 10, 'K=10');
assert(E.pointValue(card('S', 14)) === 0, 'A=0');
assert(E.pointValue(joker('BJ')) === 0, '王=0');
console.log('分牌 OK');

// ---- 定主（亮主）资格与选项 ----
// 资格：必须同时持有 王 / 2 / 级数牌 三者
var declHand = [card('S', 5), card('S', 5), card('H', 5), card('D', 2), joker('SJ'), joker('BJ')];
var req = E.declarationRequirement(declHand, 5);
assert(req.ok === true, '王+2+级牌 齐 → 有定主资格');
assert(req.joker === 2 && req.two === 1 && req.level === 3, '资格计数正确，got ' + JSON.stringify(req));

var opts = E.possibleDeclarations(declHand, 5);
function has(label) { return opts.some(function (o) { return o.label === label; }); }
assert(opts.length > 0, '有资格时给出定主选项');
assert(has('亮 ♠5'), '亮黑桃5');
assert(has('亮 ♥5'), '亮红桃5');
assert(has('亮对 ♠5'), '亮对黑桃5');
assert(opts.some(function (o) { return o.noTrump && o.strength === 3; }), '小王无主');
assert(opts.some(function (o) { return o.noTrump && o.strength === 5; }), '大王无主');
// 每个选项都带「用哪几张牌定的主」
assert(opts.every(function (o) { return Array.isArray(o.cards) && o.cards.length >= 1 && o.cards.length <= 2; }),
  '每个选项都带 cards（1~2 张）');
assert(opts.filter(function (o) { return !o.noTrump && o.strength === 1; })
  .every(function (o) { return o.cards[0].rank === 5; }), '亮花色用的是级牌');
assert(opts.filter(function (o) { return o.noTrump; })
  .every(function (o) { return o.cards.every(function (c) { return !!c.joker; }); }), '无主用的是王');
assert(opts.filter(function (o) { return o.strength === 2 || o.strength === 4 || o.strength === 6; })
  .every(function (o) { return o.cards.length === 2; }), '对子定主用 2 张');
console.log('定主资格 + 选项 OK');

// ---- 缺一不可：王 / 2 / 级数牌 ----
var base = [card('S', 5), card('H', 5), card('D', 2), joker('BJ')];
assert(E.possibleDeclarations(base, 5).length > 0, '三者齐全 → 可定主');
var noJoker = [card('S', 5), card('H', 5), card('D', 2)];
assert(!E.declarationRequirement(noJoker, 5).ok, '缺王 → 不能定主');
assert(E.possibleDeclarations(noJoker, 5).length === 0, '缺王 → 无定主选项');
var noTwo = [card('S', 5), card('H', 5), joker('BJ')];
assert(!E.declarationRequirement(noTwo, 5).ok, '缺2 → 不能定主');
assert(E.possibleDeclarations(noTwo, 5).length === 0, '缺2 → 无定主选项');
var noLevel = [card('S', 7), card('D', 2), joker('BJ')];
assert(!E.declarationRequirement(noLevel, 5).ok, '缺级数牌 → 不能定主');
assert(E.possibleDeclarations(noLevel, 5).length === 0, '缺级数牌 → 无定主选项');
console.log('定主缺一不可 OK');

// ---- 定主阶段：坐庄人不能定主，其余三人都可以；底牌归坐庄人 ----
function mkRound(defTeam, dealer) {
  var r = new E.Round({ defendingTeam: defTeam, trumpRank: 3, dealer: dealer });
  r.endDeclaring(); // 无人定主
  return r;
}
var zr = mkRound(0, 0);            // 坐庄队0，庄=0号
assert(zr.zhuangSeat() === 0, '庄=0号位');
assert(zr.canDeclare(0) === false, '坐庄人不能定主');
assert(zr.canDeclare(1) === true, '其余三人可以定主 (1)');
assert(zr.canDeclare(2) === true, '其余三人可以定主 (2)');
assert(zr.canDeclare(3) === true, '其余三人可以定主 (3)');
assert(zr.kittySeat() === zr.zhuangSeat(), '底牌归坐庄人取，与谁定主无关');
assert(zr.declarerSeat === null, '无人定主时 declarerSeat 为 null（庄不被误记为定主者）');
// dealer 不在坐庄队时，庄顺延到坐庄队那一位
var zr2 = mkRound(1, 0);
assert(zr2.zhuangSeat() === 1, 'dealer 不在坐庄队 → 庄顺延到坐庄队，got ' + zr2.zhuangSeat());
assert(zr2.kittySeat() === 1, '底牌仍归坐庄人');
assert(zr2.canDeclare(1) === false && zr2.canDeclare(0) && zr2.canDeclare(2) && zr2.canDeclare(3),
  '坐庄人不能定主，其余三人都可以');
console.log('坐庄人 / 定主权限 OK');

// ---- declare() 本身把关：资格不足直接拒绝 ----
var dr = new E.Round({ defendingTeam: 0, trumpRank: 5, dealer: 0 });
dr.hands[1] = [card('S', 5), card('H', 5), card('D', 7)];   // 缺王、缺 2
var fakeDecl = { trumpSuit: 'S', noTrump: false, strength: 1, label: '亮 ♠5', cards: [dr.hands[1][0]] };
assert(dr.canDeclare(1) === true, '1 号位不是坐庄人，可以被问是否定主');
assert(dr.declare(1, fakeDecl) === false, '缺王/缺2 → declare() 拒绝');
assert(dr.declarerSeat === null, '资格不足不会被记成定主者');
assert(dr.phase === 'declaring', '仍在定主阶段');
dr.hands[1] = [card('S', 5), card('D', 2), joker('BJ')];     // 王 + 2 + 级牌 齐
var okDecl = dr.declare(1, { trumpSuit: 'S', noTrump: false, strength: 1, label: '亮 ♠5', cards: [dr.hands[1][0]] });
assert(okDecl === true, '三者齐 → declare() 接受');
assert(dr.declarerSeat === 1, '记下定主者 = 1 号位');
assert(dr.trumpSuit === 'S' && dr.noTrump === false, '主花色 = 黑桃');
console.log('declare 资格把关 OK');

// ---- 常主2 + 级数从3开始 ----
assert(E.MIN_LEVEL === 3, '级数从3开始（2为常主不参与级数）, got ' + E.MIN_LEVEL);
assert(E.ORDER_RANKS.indexOf(2) === -1, '2 不在自然序(比大小)中');
assert(E.NATURAL_RANKS.indexOf(2) !== -1, '2 仍在牌堆中');
var ctxC = { trumpRank: 7, trumpSuit: 'S' };
// 所有2都是主牌（常主），无论花色、无论是否有主花色
assert(E.effectiveSuit(card('S', 2), ctxC) === E.TRUMP, '主2是主牌');
assert(E.effectiveSuit(card('H', 2), ctxC) === E.TRUMP, '副2是主牌(常主)');
assert(E.effectiveSuit(card('D', 2), ctxC) === E.TRUMP, '方块2是主牌(常主)');
assert(E.effectiveSuit(card('C', 2), { trumpRank: 7, trumpSuit: null }) === E.TRUMP, 'NT下2也是常主');
assert(E.isTrump(card('C', 2), { trumpRank: 7, trumpSuit: null }), 'NT下2 isTrump');
// 大小：主2 > 副2 > 主A > 副A；且 级牌 > 主2
var c2main = E.strength(card('S', 2), ctxC);
var c2off = E.strength(card('H', 2), ctxC);
var mainA = E.strength(card('S', 14), ctxC);
var offA = E.strength(card('H', 14), ctxC);
var lvlMain = E.strength(card('S', 7), ctxC);
var lvlOff = E.strength(card('H', 7), ctxC);
assert(c2main > c2off, '主2 > 副2');
assert(c2off > mainA, '副2 > 主A');
assert(mainA > offA, '主A > 副A');
assert(lvlOff > c2main, '级牌 > 主2');
assert(lvlMain > lvlOff, '主花色级牌 > 级牌');
assert(E.natRankIndex(2, 7) === -1, '2 不在自然序下标中');
// 2 不参与定主（级数从3起，2不是级牌）
var dHand = [card('S', 2), card('H', 2), card('S', 3), card('H', 3), joker('BJ')];
var dopts = E.possibleDeclarations(dHand, 3);
assert(dopts.some(function (o) { return o.label === '亮 ♠3'; }), '级牌3可亮');
assert(dopts.every(function (o) { return o.label.indexOf('2') === -1; }), '常主2不参与定主');
// 2 不能与 A 组成拖拉机（2为常主，不在自然序）
assert(!E.isTractor([card('S', 2), card('S', 2), card('S', 14), card('S', 14)], ctxC), '常主2对不能与A成拖拉机');
assert(!E.isTractor([card('S', 2), card('S', 2)], ctxC), '常主2对本身不是拖拉机');
console.log('常主2 + 级数3 OK');

// ---- 主牌拖拉机构成（王对 / 级牌对 / 常主2对 都能进拖拉机） ----
var C5 = { trumpRank: 5, trumpSuit: 'S' }; // 级牌5、主花色黑桃
function jpair(t) { return [joker(t), joker(t)]; }

// 相邻 → 成拖拉机
assert(E.isTractor(jpair('SJ').concat(pair(5, 'S')), C5), '小王对 + 主级牌对 = 拖拉机');
assert(E.isTractor(jpair('BJ').concat(jpair('SJ')), C5), '大王对 + 小王对 = 拖拉机');
assert(E.isTractor(pair(5, 'S').concat(pair(5, 'H')), C5), '主级牌对 + 副级牌对 = 拖拉机');
assert(E.isTractor(pair(5, 'H').concat(pair(2, 'S')), C5), '副级牌对 + 主2对 = 拖拉机');
assert(E.isTractor(pair(2, 'S').concat(pair(2, 'H')), C5), '主2对 + 副2对 = 拖拉机');
assert(E.isTractor(pair(2, 'H').concat(pair(14, 'S')), C5), '副2对 + 主花色A对 = 拖拉机');
assert(E.isTractor(pair(14, 'S').concat(pair(13, 'S')), C5), '主A对 + 主K对 = 拖拉机');
assert(E.isTractor(pair(14, 'S').concat(pair(13, 'S')).concat(pair(12, 'S')), C5), '主A/K/Q 三连对');

// 不相邻 / 跨花色 → 不成拖拉机
assert(!E.isTractor(jpair('BJ').concat(pair(5, 'S')), C5), '大王对+主级牌对 不相邻（小王在中间）');
assert(!E.isTractor(pair(5, 'S').concat(pair(2, 'S')), C5), '主级牌对+主2对 不相邻（副级牌在中间）');
assert(!E.isTractor(pair(2, 'S').concat(pair(14, 'S')), C5), '主2对+主A对 不相邻（副2在中间）');
assert(!E.isTractor(pair(14, 'S').concat(pair(13, 'H')), C5), '跨花色不是拖拉机');
assert(!E.isTractor(pair(14, 'S').concat(pair(12, 'S')), C5), '跳级（A+Q）不是拖拉机');

// 可以领出主牌拖拉机
var leadHand = [joker('SJ'), joker('SJ'), card('S', 5), card('S', 5), card('H', 9)];
assert(E.isLegalPlay(leadHand, [leadHand[0], leadHand[1], leadHand[2], leadHand[3]], [], C5),
  '可领出「小王对+主级牌对」拖拉机');
console.log('主牌拖拉机构成 OK');

// ---- tractorRuns / findTractors 与 isTractor 一致 ----
var sampleHand = [
  card('S', 14), card('S', 14), card('S', 13), card('S', 13), card('S', 12), card('S', 12),
  card('H', 9), card('H', 9),
  joker('SJ'), joker('SJ'),
  card('S', 5), card('S', 5)
];
function flat(run) { var a = []; run.forEach(function (x) { a.push(x.pair[0], x.pair[1]); }); return a; }
var runs = E.tractorRuns(sampleHand, C5);
assert(runs.length === 2, '应有 2 段拖拉机（A/K/Q 与 小王+主5），got ' + runs.length);
runs.forEach(function (run) {
  assert(E.isTractor(flat(run), C5), 'tractorRuns 段必须是合法拖拉机');
});
var found = E.findTractors(sampleHand, C5);
assert(found.length >= 4, 'findTractors 应含各长度子连对, got ' + found.length);
found.forEach(function (tc) {
  assert(E.isTractor(tc, C5), 'findTractors 输出必须是合法拖拉机');
});
assert(E.findPairs(sampleHand, C5).length === 6, '样本手牌应有 6 对，got ' +
  E.findPairs(sampleHand, C5).length);
console.log('tractorRuns 一致性 OK');

// ---- 抠底倍数（单张×2 / 对子×4 / 2连对×8 / 3连对×16 / 4连对×32） ----
function only(cards) { return [{ seat: 0, cards: cards, type: E.playType(cards, CTX5S) }]; }
assert(E.kittyMultiplier(only([card('S', 9)]), CTX5S) === 2, '单张抠底 ×2');
assert(E.kittyMultiplier(only(pair(7, 'S')), CTX5S) === 4, '对子抠底 ×4');
assert(E.kittyMultiplier(only(tractor466), CTX5S) === 8, '2连对拖拉机抠底 ×8');
assert(E.kittyMultiplier(only([card('S', 6), card('S', 6), card('S', 7), card('S', 7), card('S', 8), card('S', 8)]), CTX5S) === 16,
  '3连对拖拉机抠底 ×16');
assert(E.kittyMultiplier(only([card('S', 6), card('S', 6), card('S', 7), card('S', 7), card('S', 8), card('S', 8),
  card('S', 9), card('S', 9)]), CTX5S) === 32, '4连对拖拉机抠底 ×32');
// 末轮按“该圈最大牌型”算：领出拖拉机，其余三家只跟单（不成牌型）→ 仍按拖拉机
var lastTrick = [
  { seat: 0, cards: tractor466, type: 'tractor' },
  { seat: 1, cards: [card('H', 3), card('H', 3), card('H', 6), card('H', 7)], type: null },
  { seat: 2, cards: [card('D', 3), card('D', 3), card('D', 6), card('D', 7)], type: null },
  { seat: 3, cards: [card('C', 3), card('C', 3), card('C', 6), card('C', 7)], type: null }
];
assert(E.kittyMultiplier(lastTrick, CTX5S) === 8, '领拖拉机、他人不成牌型 → 仍按拖拉机 ×8');
assert(E.kittyMultiplierForTrick(lastTrick, CTX5S).type === 'tractor', '最大牌型识别为拖拉机');
assert(E.kittyMultiplier([], CTX5S) === 1, '空轮次倍数 1');
console.log('抠底倍数 OK');

// ---- 升级分档 ----
var LV = { 0: 3, 1: 3 };
function advFor(opp, order, D) {
  var pts = { 0: 0, 1: 0 };
  pts[1 - D] = opp; // 只有闲家得分被读取
  return E.advanceRound(LV, { defendingTeam: D, points: pts, order: order });
}
// 庄家方守住（坐庄=0，闲家=1）
assert(advFor(0, [0, 1, 2, 3], 0).advance === 3, '闲家 0 分 → +3（大光）');
assert(advFor(20, [0, 1, 2, 3], 0).advance === 2, '闲家 20 分 → +2（小光）');
assert(advFor(39, [0, 1, 2, 3], 0).advance === 2, '闲家 39 分 → +2');
assert(advFor(40, [0, 1, 2, 3], 0).advance === 1, '闲家 40 分 → +1');
assert(advFor(79, [0, 1, 2, 3], 0).advance === 1, '闲家 79 分 → +1');
assert(advFor(79, [0, 2, 1, 3], 0).advance === 3, '坐庄方双上 → +3');
// 闲家夺庄（order 让闲家拿头游、但非双上）
var O_ORDER = [1, 0, 3, 2];
assert(advFor(80, O_ORDER, 0).winnerTeam === 1, '闲家 80 分夺庄');
assert(advFor(80, O_ORDER, 0).defendingTeamNext === 1, '闲家上台成为坐庄方');
assert(advFor(80, O_ORDER, 0).advance === 0, '闲家 80 分 → 上台不升级(+0)');
assert(advFor(119, O_ORDER, 0).advance === 0, '闲家 119 分 → 上台不升级(+0)');
assert(advFor(120, O_ORDER, 0).advance === 1, '闲家 120 分 → +1');
assert(advFor(159, O_ORDER, 0).advance === 1, '闲家 159 分 → +1');
assert(advFor(160, O_ORDER, 0).advance === 2, '闲家 160 分 → +2');
assert(advFor(199, O_ORDER, 0).advance === 2, '闲家 199 分 → +2');
assert(advFor(200, O_ORDER, 0).advance === 3, '闲家 200 分 → +3');
assert(advFor(239, O_ORDER, 0).advance === 3, '闲家 239 分 → +3');
assert(advFor(240, O_ORDER, 0).advance === 4, '闲家 240 分 → +4（每 40 分 +1）');
assert(advFor(85, [1, 3, 0, 2], 0).advance === 3, '闲家双上 → +3');
assert(advFor(80, O_ORDER, 0).reason.indexOf('不升级') !== -1, '80~119 的 reason 说明不升级');
console.log('升级分档 OK');

// ---- 底牌暗置：坐庄人的对家无定主资格 → 庄家不能拿和看底牌 ----
function seeded(seed) {
  var s = seed >>> 0;
  return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function findKittyRound(wantFaceDown, defTeam, dealer) {
  for (var s = 1; s <= 400; s++) {
    var r = new E.Round({ defendingTeam: defTeam, trumpRank: 3, dealer: dealer, rng: seeded(s * 7919 + 13) });
    if (!!r.kittyFaceDown === wantFaceDown) return r;
  }
  return null;
}

var fd = findKittyRound(true, 0, 0);
assert(!!fd, '能找到「底牌暗置」的牌局');
if (fd) {
  var zp = fd.zhuangPartner();
  assert(zp === E.partnerOf(fd.zhuangSeat()), 'zhuangPartner = 坐庄人的对家');
  assert(E.declarationRequirement(fd.hands[zp], fd.trumpRank).ok === false,
    '暗置的判定依据：对家确实缺王 / 2 / 级数牌之一');
  fd.endDeclaring();
  assert(fd.phase === 'kitty', '定主结束进入扣底阶段, got ' + fd.phase);
  var ks0 = fd.zhuangSeat();
  assert(fd.pickupKitty() === false, '暗置时不能取底牌');
  assert(fd.discardKitty(ks0, fd.hands[ks0].slice(0, 8)) === false, '暗置时不能扣底牌');
  var expKp = 0;
  fd.kittyOriginal.forEach(function (c) { expKp += E.pointValue(c); });
  assert(fd.kittyPoints === expKp,
    '暗置时 kittyPoints = 整副底牌的分, got ' + fd.kittyPoints + ' 期望 ' + expKp);
  assert(fd.skipKitty() === true, 'skipKitty 成功');
  assert(fd.phase === 'playing', '暗置后直接进入出牌, got ' + fd.phase);
  assert(fd.turn === ks0, '暗置后由坐庄人先出, got ' + fd.turn);
  assert(fd.hands[ks0].length === 25, '暗置时手牌仍是 25 张, got ' + fd.hands[ks0].length);
  assert(fd.kittyAwarded === 0 && fd.kittyMultiplier === 1 && fd.kouDi === false,
    '暗置时底牌分不计入 / 不翻倍 / 不抠底');
  assert(fd.discarded.length === 0, '暗置时没有扣下的底牌');
  assert(fd.skipKitty() === false, 'skipKitty 只能用一次');
}

var av = findKittyRound(false, 0, 0);
assert(!!av, '能找到「底牌可取」的牌局');
if (av) {
  assert(E.declarationRequirement(av.hands[av.zhuangPartner()], av.trumpRank).ok === true,
    '可取时对家确实有定主资格');
  av.endDeclaring();
  assert(av.pickupKitty() === true, '可取时 pickupKitty 成功');
  assert(av.hands[av.kittySeat()].length === 33, '取底牌后 33 张');
  assert(av.discardKitty(av.kittySeat(), av.hands[av.kittySeat()].slice(0, 8)) === true,
    'discardKitty 成功');
  assert(av.turn === av.zhuangSeat(), '扣完底牌由坐庄人先出, got ' + av.turn);
  assert(av.phase === 'playing', '进入出牌阶段');
}

// 可由 opts 强制（测试用）
var frc = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, rng: seeded(99), kittyFaceDown: true });
assert(frc.kittyFaceDown === true, 'opts.kittyFaceDown=true → 强制暗置');
var frn = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, rng: seeded(99), kittyFaceDown: false });
assert(frn.kittyFaceDown === false, 'opts.kittyFaceDown=false → 强制可取');
console.log('底牌暗置 OK');

// ---- 首出：每局由挂「庄」的坐庄人第一个出牌（不是 dealer、不是定主者）----
var fr0 = new E.Round({ defendingTeam: 1, trumpRank: 3, dealer: 0, rng: seeded(5) });
assert(fr0.zhuangSeat() === 1, 'dealer(0) 不在坐庄队 → 庄 = 1');
assert(fr0.turn === fr0.zhuangSeat(), '开局 turn 即坐庄人, got ' + fr0.turn);
fr0.endDeclaring();
assert(fr0.pickupKitty() === true, '取底牌');
assert(fr0.discardKitty(fr0.kittySeat(), fr0.hands[fr0.kittySeat()].slice(0, 8)) === true, '扣底牌');
assert(fr0.turn === 1, '首出 = 坐庄人(1)，不是 dealer(0), got ' + fr0.turn);
assert(fr0.leadSeat === 1, 'leadSeat = 坐庄人, got ' + fr0.leadSeat);

var fr1 = new E.Round({ defendingTeam: 1, trumpRank: 3, dealer: 0, rng: seeded(6), kittyFaceDown: true });
fr1.endDeclaring();
assert(fr1.skipKitty() === true, '暗置局 skipKitty');
assert(fr1.turn === 1 && fr1.leadSeat === 1, '暗置局首出同样是坐庄人, got ' + fr1.turn);
console.log('首出 = 坐庄人 OK');

console.log('\nALL RULE UNIT TESTS PASSED');
