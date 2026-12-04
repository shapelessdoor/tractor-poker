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

// ---- 亮主选项 ----
var declHand = [card('S', 5), card('S', 5), card('H', 5), joker('SJ'), joker('BJ')];
var opts = E.possibleDeclarations(declHand, 5);
function has(label) { return opts.some(function (o) { return o.label === label; }); }
assert(has('亮 ♠5'), '亮黑桃5');
assert(has('亮 ♥5'), '亮红桃5');
assert(has('亮对 ♠5'), '亮对黑桃5');
assert(opts.some(function (o) { return o.noTrump && o.strength === 3; }), '小王无主');
assert(opts.some(function (o) { return o.noTrump && o.strength === 5; }), '大王无主');
console.log('亮主选项 OK');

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
// 2 不参与亮主（级数从3起，2不是级牌）
var dHand = [card('S', 2), card('H', 2), card('S', 3), card('H', 3)];
var dopts = E.possibleDeclarations(dHand, 3);
assert(dopts.some(function (o) { return o.label === '亮 ♠3'; }), '级牌3可亮');
assert(dopts.every(function (o) { return o.label.indexOf('2') === -1; }), '常主2不参与亮主');
// 2 不能与 A 组成拖拉机（2为常主，不在自然序）
assert(!E.isTractor([card('S', 2), card('S', 2), card('S', 14), card('S', 14)], ctxC), '常主2对不能与A成拖拉机');
assert(!E.isTractor([card('S', 2), card('S', 2)], ctxC), '常主2对本身不是拖拉机');
console.log('常主2 + 级数3 OK');

console.log('\nALL RULE UNIT TESTS PASSED');
