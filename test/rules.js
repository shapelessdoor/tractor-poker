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

// ---- 定主（亮主）资格与选项：只有两种形式 ----
// 资格：必须同时持有 王 / 2 / 级数牌 三者
var declHand = [card('S', 5), card('S', 5), card('H', 5), card('D', 2), joker('SJ'), joker('BJ')];
var req = E.declarationRequirement(declHand, 5);
assert(req.ok === true, '王+2+级牌 齐 → 有定主资格');
assert(req.joker === 2 && req.two === 1 && req.level === 3, '资格计数正确，got ' + JSON.stringify(req));

var opts = E.possibleDeclarations(declHand, 5);
function has(label) { return opts.some(function (o) { return o.label === label; }); }
assert(opts.length > 0, '有资格时给出定主选项');
// 形式一：王 + 2 + 一张级数牌（每个有级牌的花色各一项）
assert(has('单张 ♠5'), '形式一：单张 ♠5');
assert(has('单张 ♥5'), '形式一：单张 ♥5');
// 形式二：王 + 2 + 同花色两张级数牌（♠ 有两张 → 只有 ♠ 有“对”）
assert(has('对 ♠5'), '形式二：对 ♠5');
assert(!has('对 ♥5'), '♥ 只有一张级牌，给不出“对”');
// 只有两种形式：强度只允许 1 / 2，且**不再有“用王定无主”**
assert(opts.every(function (o) { return o.strength === 1 || o.strength === 2; }),
  '只有两种形式（strength 1 / 2），got ' + JSON.stringify(opts.map(function (o) { return o.strength; })));
assert(opts.every(function (o) { return o.noTrump === false; }), '没有 NT（无主）选项');
assert(!opts.some(function (o) { return opts.some(function (p) { return p.noTrump; }); }), '任何选项都不是无主');
// 每个选项都带「用哪几张牌定的主」
assert(opts.every(function (o) { return Array.isArray(o.cards) && o.cards.length >= 1 && o.cards.length <= 2; }),
  '每个选项都带 cards（1~2 张）');
assert(opts.every(function (o) { return o.cards.every(function (c) { return !c.joker; }); }),
  '定主用的是级牌，不是王');
assert(opts.filter(function (o) { return o.strength === 1; })
  .every(function (o) { return o.cards.length === 1 && o.cards[0].rank === 5; }), '形式一 = 1 张级牌');
assert(opts.filter(function (o) { return o.strength === 2; })
  .every(function (o) { return o.cards.length === 2 && o.cards.every(function (c) { return c.rank === 5 && c.suit === o.trumpSuit; }); }),
  '形式二 = 同花色 2 张级牌');
// 界面要显示「某某 定主 大王 ♠5♠5 ♦2」→ 选项还得带上资格里那张王、那张 2
assert(opts.every(function (o) { return o.useJoker && o.useJoker.joker; }),
  '每个选项都带 useJoker（王），got ' + JSON.stringify(opts.map(function (o) { return o.useJoker && o.useJoker.joker; })));
assert(opts.every(function (o) { return o.useTwo && o.useTwo.rank === 2 && !o.useTwo.joker; }),
  '每个选项都带 useTwo（2），got ' + JSON.stringify(opts.map(function (o) { return o.useTwo && o.useTwo.rank; })));
assert(opts.every(function (o) { return o.useJoker.joker === 'BJ'; }),
  '手里有大小王 → useJoker 取大王（王大小：大王 > 小王）');
assert(opts.every(function (o) { return o.useTwo.suit === 'D'; }),
  '本手只有 ♦2 → useTwo = ♦2');
assert(opts.every(function (o) { return o.useJoker !== o.useTwo && o.cards.indexOf(o.useJoker) === -1 && o.cards.indexOf(o.useTwo) === -1; }),
  'useJoker / useTwo 与 cards（级牌）互不重叠');
console.log('定主两种形式 OK');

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

// ---- 定主评估 declarationScore：0~100 分 + 简要优势分析（四位玩家共用）----
function mk(suit, ranks) { return ranks.map(function (r) { return card(suit, r); }); }

// 强手：主花色 ♠ 很长、有大牌、级牌成对、双王双2，还缺一门
var strongHand = [joker('BJ'), joker('SJ')]
  .concat(mk('S', [5, 5, 2, 2, 14, 13, 12, 9, 8, 7, 6, 4]))
  .concat(mk('D', [3, 4, 6]))
  .concat(mk('C', [3, 4, 6]));
var strongOpts = E.possibleDeclarations(strongHand, 5);
assert(strongOpts.length === 2, '强手给出形式一 + 形式二两个选项，got ' + strongOpts.length);
var sF1 = E.declarationScore(strongHand, 5, strongOpts.filter(function (o) { return o.strength === 1; })[0]);
var sF2 = E.declarationScore(strongHand, 5, strongOpts.filter(function (o) { return o.strength === 2; })[0]);
assert(sF1.score >= 80 && sF1.score <= 100, '强手评分应在 80~100，got ' + sF1.score);
assert(sF1.verdict === 'high', '强手 verdict = high，got ' + sF1.verdict);
assert(sF2.score > sF1.score, '形式二（对）评分高于形式一：' + sF2.score + ' > ' + sF1.score);
assert(Array.isArray(sF1.pros) && sF1.pros.length > 0, '强手给出优势分析，got ' + JSON.stringify(sF1.pros));
assert(Array.isArray(sF1.cons) && sF1.cons.length > 0, '强手给出短板分析，got ' + JSON.stringify(sF1.cons));

// 弱手：主花色只有 2 张且无大牌、单王单2、没有缺门
var weakHand = [joker('BJ'), card('C', 2)]
  .concat(mk('D', [5, 9]))
  .concat(mk('S', [3, 4, 6, 7, 14]))
  .concat(mk('H', [3, 4, 6, 7]));
var wOpt = E.possibleDeclarations(weakHand, 5)[0];
assert(!!wOpt, '弱手仍有定主选项（有王/2/级牌）');
var wSc = E.declarationScore(weakHand, 5, wOpt);
assert(wSc.score <= 25, '弱手评分应在 25 以下，got ' + wSc.score);
assert(wSc.verdict === 'low', '弱手 verdict = low，got ' + wSc.verdict);
assert(wSc.score < sF1.score, '强手评分明显高于弱手：' + sF1.score + ' vs ' + wSc.score);

// 分值区间 + 无定主组合 → 0 分
assert(sF1.score >= 0 && sF1.score <= 100, '评分落在 0~100，got ' + sF1.score);
var noDecl = E.declarationScore(strongHand, 5, null);
assert(noDecl.score === 0 && noDecl.verdict === 'low', '没有定主组合 → 0 分 low');

// 单调性：主花色变长 → 评分不降
var h1 = [joker('BJ'), card('C', 2)].concat(mk('D', [5, 9])).concat(mk('S', [3, 4]));
var h2 = h1.concat(mk('D', [6, 7]));
var sc1 = E.declarationScore(h1, 5, E.possibleDeclarations(h1, 5)[0]);
var sc2 = E.declarationScore(h2, 5, E.possibleDeclarations(h2, 5)[0]);
assert(sc2.score > sc1.score, '主花色变长评分应上升：' + sc1.score + ' -> ' + sc2.score);

// 分牌敞口：无大牌的长副牌里窝着分牌 → 拉低评分
var rfHand = [joker('BJ'), card('C', 2)].concat(mk('D', [5, 9])).concat(mk('S', [3, 4, 6, 7, 14]));
var rpHand = [joker('BJ'), card('C', 2)].concat(mk('D', [5, 9])).concat(mk('S', [3, 4, 6, 7, 10]));
var rf = E.declarationScore(rfHand, 5, E.possibleDeclarations(rfHand, 5)[0]);
var rp = E.declarationScore(rpHand, 5, E.possibleDeclarations(rpHand, 5)[0]);
assert(rf.score > rp.score, '分牌敞口会拉低评分：' + rf.score + ' > ' + rp.score);
console.log('定主评估 OK（强 ' + sF1.score + ' / 形式二 ' + sF2.score + ' / 弱 ' + wSc.score + '）');

// ---- 机器人按评分定主：高分才定主 ----
var Bots = require('../js/bots.js');
assert(Bots.botDeclare(weakHand, 5, null, 'medium', 1, 0) === null, '评分低 → 机器人不定主');
assert(Bots.botDeclare(weakHand, 5, null, 'hard', 1, 0) === null, '评分低 → 困难机器人也不定主');
var bMed = Bots.botDeclare(strongHand, 5, null, 'medium', 1, 0);
var bHard = Bots.botDeclare(strongHand, 5, null, 'hard', 1, 0);
assert(!!bMed && bMed.strength === 2, '评分高 → 中等机器人定主且选评分最高的形式二');
assert(!!bHard && bHard.strength === 2, '评分高 → 困难机器人定主且选评分最高的形式二');
console.log('机器人评分门槛 OK');

// ---- 扣牌评估 evaluateKeptHand / discardStrategies（四位玩家共用）----
var KEPT_CTX = { trumpRank: 5, trumpSuit: 'H' }; // 级牌=5，主花色=红桃

// 一手 33 张 = 25 张留下 + 8 张扣下。结构刻意分明：
//   主牌 ♥ 很长（含对2、对级牌）、♠ 有 A/K/Q/J、♣ 是弱副牌带分、♦ 又短又小
var keepHand = [joker('BJ'), joker('SJ')]
  .concat(mk('H', [2, 2, 5, 5, 14, 13, 10, 9, 8, 7, 6, 4]))  // 主花色 12 张
  .concat(mk('S', [14, 13, 12, 11, 10, 9, 8]))                 // 黑桃 7 张（强副牌）
  .concat(mk('C', [14, 13, 10, 7, 6, 5, 4, 3]))                // 梅花 8 张（弱副牌带分）
  .concat(mk('D', [3, 4, 6, 7]));                              // 方块 4 张（又短又小）
assert(keepHand.length === 33, '扣牌评估用例手牌应为 33 张，got ' + keepHand.length);

// 1) evaluateKeptHand：区间 + 单调性
var keptSample = keepHand.slice(0, 25);
var evSample = E.evaluateKeptHand(keptSample, KEPT_CTX);
assert(typeof evSample.score === 'number' && evSample.score >= 0 && evSample.score <= 100,
  '扣牌评分落在 0~100，got ' + evSample.score);
assert(evSample.winRate >= 10 && evSample.winRate <= 88,
  '胜率估计落在 10%~88%，got ' + evSample.winRate);
assert(!!evSample.features && typeof evSample.features.trumpN === 'number' &&
  typeof evSample.features.voids === 'number' && typeof evSample.features.pairs === 'number',
  '返回特征明细：' + JSON.stringify(evSample.features));

// 主牌更多 → 评分更高（两副手牌只差「副牌换主牌」，缺门/对子/大牌都一样）
var base25 = mk('S', [14, 13, 12, 11, 10, 9, 8]).concat(mk('D', [3, 4, 6, 7, 8, 9]))
  .concat(mk('C', [3, 4, 6, 7, 8, 9])).concat([joker('BJ'), joker('SJ')])
  .concat(mk('H', [14, 13, 12, 11]));
var more25 = mk('S', [14, 13, 12, 11, 10, 9]).concat(mk('D', [3, 4, 6, 7, 8, 9]))
  .concat(mk('C', [3, 4, 6, 7, 8])).concat([joker('BJ'), joker('SJ')])
  .concat(mk('H', [14, 13, 12, 11, 10, 9]));
assert(base25.length === 25 && more25.length === 25,
  '单调性用例都是 25 张：' + base25.length + '/' + more25.length);
var evBase = E.evaluateKeptHand(base25, KEPT_CTX);
var evMore = E.evaluateKeptHand(more25, KEPT_CTX);
assert(evMore.score > evBase.score,
  '主牌更多评分应更高：' + evBase.score + ' -> ' + evMore.score +
  '（主牌 ' + evBase.features.trumpN + ' -> ' + evMore.features.trumpN + '）');

// 2) discardStrategies：4 种策略，每种都是合法的 8 张扣牌
var strats = E.discardStrategies(keepHand, KEPT_CTX);
assert(strats.length === 4, '扣牌策略应为 4 种，got ' + strats.length);
var ids4 = strats.map(function (s) { return s.id; }).join(',');
assert(ids4 === 'control,ruff,points,balance', '四种策略 id，got ' + ids4);
assert(new Set(strats.map(function (s) { return s.name; })).size === 4, '四种策略名字互不相同');

var distinctDiscard = 0;
strats.forEach(function (s) {
  assert(s.discard.length === 8, s.id + ' 扣 8 张，got ' + s.discard.length);
  assert(s.kept.length === 25, s.id + ' 留 25 张，got ' + s.kept.length);
  assert(s.discard.length + s.kept.length === keepHand.length, s.id + ' 扣+留 = 整手');
  var seen = {};
  s.discard.forEach(function (c) {
    assert(!seen[c.id], s.id + ' 扣牌有重复：' + c.id);
    seen[c.id] = 1;
    assert(keepHand.some(function (h) { return h.id === c.id; }), s.id + ' 扣的牌不在手里');
  });
  s.kept.forEach(function (c) { assert(!seen[c.id], s.id + ' 留下的牌被重复扣掉'); });
  assert(typeof s.score === 'number' && s.score >= 0 && s.score <= 100,
    s.id + ' 策略评分落在 0~100，got ' + s.score);
  assert(s.winRate >= 10 && s.winRate <= 88, s.id + ' 胜率估计落在 10%~88%，got ' + s.winRate);
  assert(typeof s.desc === 'string' && s.desc.length > 4, s.id + ' 带策略说明');
  assert(s.dumpPoints >= 0 && typeof s.dumpPoints === 'number', s.id + ' 记录了扣进底牌的分');
});
strats.forEach(function (s, i) {
  strats.forEach(function (t, j) {
    if (i >= j) return;
    var a = s.discard.map(function (c) { return c.id; }).sort().join(',');
    var b = t.discard.map(function (c) { return c.id; }).sort().join(',');
    if (a !== b) distinctDiscard++;
  });
});
assert(distinctDiscard >= 4,
  '不同策略扣的牌确实不同（本手 6 对里有 ' + distinctDiscard + ' 对不同）');

// 3) 保分避险：这手牌的非分副牌足够 8 张 → 底牌里一张分都不许有
var pStrat = strats.filter(function (s) { return s.id === 'points'; })[0];
assert(pStrat.dumpPoints === 0, '保分避险不往底牌塞分，got ' + pStrat.dumpPoints);

// 4) 造缺门：掏掉最短且无大牌的方块 → 留下的手里 ♦ 变成缺门
var rStrat = strats.filter(function (s) { return s.id === 'ruff'; })[0];
assert(rStrat.features.voids >= 1,
  '造缺门后留下的手里至少有一个缺门，got ' + rStrat.features.voids);
var dLeft = rStrat.kept.filter(function (c) { return !E.isTrump(c, KEPT_CTX) && c.suit === 'D'; });
assert(dLeft.length === 0, '被掏空的应是方块，仍剩 ' + dLeft.length + ' 张');

// 5) 手牌太短（≤8 张）时无从扣牌 → 返回空
assert(E.discardStrategies(keepHand.slice(0, 8), KEPT_CTX).length === 0,
  '只有 8 张时无扣牌策略可言');
console.log('扣牌评估 OK（4 种策略 / 评分 ' +
  strats.map(function (s) { return s.name + ' ' + s.score; }).join('、') + '）');

// ---- 机器人扣底牌：三档难度都复用扣牌评估 ----
['easy', 'medium', 'hard'].forEach(function (d) {
  for (var i = 0; i < 50; i++) {
    var dis = Bots.botDiscardKitty(keepHand, KEPT_CTX, d);
    assert(dis.length === 8, d + ' 机器人扣 8 张，got ' + dis.length);
    var seen = {};
    dis.forEach(function (c) {
      assert(!seen[c.id], d + ' 机器人扣牌有重复');
      seen[c.id] = 1;
      assert(keepHand.some(function (h) { return h.id === c.id; }), d + ' 机器人扣的牌不在手里');
    });
  }
});
console.log('机器人扣底牌 OK');

// ---- 出牌评估 evaluatePlay / countUnseenBeaters / playStrategies（四位玩家共用）----
var PE_CTX = { trumpRank: 5, trumpSuit: 'S' }; // 级牌=5，主花色=黑桃
var peHand = [joker('BJ'), joker('SJ')]
  .concat(mk('S', [14, 13, 12, 11, 10, 7]))   // 主花色 6 张
  .concat(mk('H', [14, 14, 10, 7, 6, 5, 3])) // 红桃 7 张（一对 A + 分牌）
  .concat(mk('D', [8, 8, 7, 7]))               // 方块 4 张（8877 是拖拉机）
  .concat(mk('C', [3, 4]));                    // 梅花 2 张
assert(peHand.length === 21, '出牌评估用例手牌应为 21 张，got ' + peHand.length);
var peLeadInfo = { hand: peHand, trickPlays: [], seat: 0 };

// 1) 单手评估：评分 / 胜率区间 + 特征明细 + 纯函数
var evLead = E.evaluatePlay([card('H', 3)], PE_CTX, peLeadInfo);
assert(typeof evLead.score === 'number' && evLead.score >= 0 && evLead.score <= 100,
  '出牌评分落在 0~100，got ' + evLead.score);
assert(evLead.winRate >= 25 && evLead.winRate <= 85,
  '胜率估计落在 25%~85%，got ' + evLead.winRate);
assert(evLead.features.leading === true && evLead.features.type === 'single',
  '领出特征明细：' + JSON.stringify(evLead.features));
assert(typeof evLead.features.raw === 'number', '保留原始分 raw 便于校准');
assert(E.evaluatePlay([card('H', 3)], PE_CTX, peLeadInfo).score === evLead.score,
  'evaluatePlay 是纯函数（同输入同评分）');
// 跟牌局面的特征
var peLed = [{ seat: 1, cards: [card('H', 14)], type: 'single' }];
var evFollow = E.evaluatePlay([card('H', 3)], PE_CTX, { hand: peHand, trickPlays: peLed, seat: 0 });
assert(evFollow.features.leading === false && typeof evFollow.features.willWin === 'boolean',
  '跟牌特征明细：' + JSON.stringify(evFollow.features));

// 统一刻度的分量
assert(E.cardTier(joker('BJ'), PE_CTX) === 1, '大王分量 = 1');
assert(E.cardTier(card('H', 3), PE_CTX) === 0, '副牌最小张分量 = 0');
assert(E.playTier([card('H', 7), card('H', 3)], PE_CTX) === E.cardTier(card('H', 7), PE_CTX),
  'playTier 取这手里最强的一张');

// 2) 记牌器分析：不传记牌就不做，传了就数「还没见过的压牌」
assert(E.countUnseenBeaters([card('H', 3)], PE_CTX, peLeadInfo) === null,
  '不传记牌 → 不做记牌分析');
var bEmpty = E.countUnseenBeaters([card('H', 3)], PE_CTX,
  { hand: peHand, trickPlays: [], seat: 0, memory: { played: [] } });
assert(typeof bEmpty === 'number' && bEmpty > 0, '传记牌 → 返回未见压牌数，got ' + bEmpty);
// 把所有能压过 ♥3 的牌都记成「已出」→ 未见压牌数归 0
var memAll = { played: [] };
E.buildDeck().forEach(function (c) {
  if (E.strength(c, PE_CTX) > E.strength(card('H', 3), PE_CTX) &&
    (E.isTrump(c, PE_CTX) || E.effectiveSuit(c, PE_CTX) === 'H')) memAll.played.push(c);
});
assert(E.countUnseenBeaters([card('H', 3)], PE_CTX,
  { hand: peHand, trickPlays: [], seat: 0, memory: memAll }) === 0,
  '能压的牌全出完 → 未见压牌数为 0');

// 3) 拆对判断（成对推荐的基础）
var hA1 = null, hA2 = null;
peHand.forEach(function (c) {
  if (c.suit === 'H' && c.rank === 14) { if (!hA1) hA1 = c; else hA2 = c; }
});
assert(!!hA1 && !!hA2, '手里有一对红桃 A');
assert(E.breaksPair([hA1], peHand) === true, '只出一张 A → 拆散了对子');
assert(E.breaksPair([hA1, hA2], peHand) === false, '两张一起出 → 没拆对');

// 4) playStrategies：六种托管策略各提一手合法候选 + 评分 + 胜率
function peDistinct(list) {
  var u = {};
  list.forEach(function (s) { u[s.play.map(function (c) { return c.id; }).sort().join('|')] = 1; });
  return Object.keys(u).length;
}
function checkPeStrats(list, led, hand, tag) {
  list.forEach(function (s) {
    assert(!!s.play && s.play.length > 0, tag + ' ' + s.id + ' 有候选出牌');
    assert(E.isLegalPlay(hand, s.play, led, PE_CTX), tag + ' ' + s.id + ' 候选出牌合法');
    s.play.forEach(function (c) {
      assert(hand.some(function (h) { return h.id === c.id; }), tag + ' ' + s.id + ' 出的牌在手里');
    });
    assert(s.score >= 0 && s.score <= 100, tag + ' ' + s.id + ' 评分 0~100，got ' + s.score);
    assert(s.winRate === Math.max(25, Math.min(85, Math.round(42 + s.score * 0.4))),
      tag + ' ' + s.id + ' 胜率由评分推出，got ' + s.winRate);
    assert(typeof s.name === 'string' && s.name.length >= 3 && typeof s.desc === 'string',
      tag + ' ' + s.id + ' 带名称与说明');
  });
}

var peStrats = Bots.playStrategies(peHand, [], PE_CTX, 0, {});
assert(peStrats.length === 6, '出牌策略应为 6 种，got ' + peStrats.length);
assert(peStrats.map(function (s) { return s.id; }).join(',') === 'follow,grab,defend,team,control,random',
  '六种策略与托管一一对应，got ' + peStrats.map(function (s) { return s.id; }).join(','));
checkPeStrats(peStrats, [], peHand, '领出');
assert(peDistinct(peStrats) >= 3, '领出时至少给出 3 种不同出法，got ' + peDistinct(peStrats));
peStrats.forEach(function (s) {
  assert(s.features.beaters === null, '领出 ' + s.id + ' 未传记牌 → beaters 为 null');
});

// 5) 跟牌场景同样给 6 种策略，且记牌分析已生效
var peFollow = Bots.playStrategies(peHand, peLed, PE_CTX, 0, { memory: { played: [] } });
assert(peFollow.length === 6, '跟牌时同样给出 6 种策略，got ' + peFollow.length);
checkPeStrats(peFollow, peLed, peHand, '跟牌');
assert(peDistinct(peFollow) >= 3, '跟牌时至少给出 3 种不同出法，got ' + peDistinct(peFollow));
peFollow.forEach(function (s) {
  assert(typeof s.features.beaters === 'number', '跟牌 ' + s.id + ' 传了记牌 → 做记牌分析');
});

// 6) 记牌分析会修正评分（同一手牌、同一局面，只差记牌）
var peMemStrats = Bots.playStrategies(peHand, peLed, PE_CTX, 0, { memory: { played: memAll.played } });
var changed = peMemStrats.filter(function (s, i) { return s.score !== peFollow[i].score; }).length;
assert(changed > 0, '记牌分析会修正评分，实际 ' + changed + ' / 6 种策略评分变化');

// 7) 成对 / 拖拉机的推荐
var teamLead = peStrats.filter(function (s) { return s.id === 'team'; })[0];
assert(E.playType(teamLead.play, PE_CTX) === 'pair',
  '配合队友领出成对牌，实际 ' + teamLead.play.length + ' 张');
var peT = [joker('BJ'), joker('SJ')]
  .concat(mk('S', [14, 13, 12, 11, 10, 7]))
  .concat(mk('H', [6, 5, 3]))
  .concat(mk('D', [8, 8, 7, 7]))
  .concat(mk('C', [3, 4, 9]));
var peTStrats = Bots.playStrategies(peT, [], PE_CTX, 0, {});
checkPeStrats(peTStrats, [], peT, '拖拉机手牌');
var grabT = peTStrats.filter(function (s) { return s.id === 'grab'; })[0];
assert(E.playType(grabT.play, PE_CTX) === 'tractor', '抢分激进领出 8877 拖拉机');
assert(peDistinct(peTStrats) >= 3, '拖拉机手牌同样至少 3 种出法，got ' + peDistinct(peTStrats));

// 8) 记牌器只对真人与困难机器人开放
assert(Bots.memoryFor('easy', { played: [] }) === null, '简单机器人不做记牌分析');
assert(Bots.memoryFor('medium', { played: [] }) === null, '中等机器人不做记牌分析');
assert(!!Bots.memoryFor('hard', { played: [] }), '困难机器人可以做记牌分析');
assert(Bots.memoryFor('hard', null) === null, '没有记牌记录时就是 null');

// 9) 三档机器人都走同一套出牌评估，出牌永远合法
['easy', 'medium', 'hard'].forEach(function (d) {
  for (var i = 0; i < 30; i++) {
    var p = Bots.botChoosePlay(peHand, [], PE_CTX, 0, d, { played: [] });
    assert(!!p && E.isLegalPlay(peHand, p, [], PE_CTX), d + ' 机器人领出合法');
    var q = Bots.botChoosePlay(peHand, peLed, PE_CTX, 0, d, { played: [] });
    assert(!!q && E.isLegalPlay(peHand, q, peLed, PE_CTX), d + ' 机器人跟牌合法');
  }
});
console.log('出牌评估 OK（6 种策略 / 评分 ' +
  peStrats.map(function (s) { return s.name + ' ' + s.score; }).join('、') + '）');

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
var fakeDecl = { trumpSuit: 'S', noTrump: false, strength: 1, label: '单张 ♠5', cards: [dr.hands[1][0]] };
assert(dr.canDeclare(1) === true, '1 号位不是坐庄人，可以被问是否定主');
assert(dr.declare(1, fakeDecl) === false, '缺王/缺2 → declare() 拒绝');
assert(dr.declarerSeat === null, '资格不足不会被记成定主者');
assert(dr.phase === 'declaring', '仍在定主阶段');
dr.hands[1] = [card('S', 5), card('D', 2), joker('BJ')];     // 王 + 2 + 级牌 齐
var okDecl = dr.declare(1, { trumpSuit: 'S', noTrump: false, strength: 1, label: '单张 ♠5', cards: [dr.hands[1][0]] });
assert(okDecl === true, '三者齐 → declare() 接受');
assert(dr.declarerSeat === 1, '记下定主者 = 1 号位');
assert(dr.trumpSuit === 'S' && dr.noTrump === false, '主花色 = 黑桃');
console.log('declare 资格把关 OK');

// ---- 压制关系：形式二 > 形式一；形式一不能互改；形式二锁死 ----
function declOptsFor(hand) { return E.possibleDeclarations(hand, 5); }
var lr = new E.Round({ defendingTeam: 0, trumpRank: 5, dealer: 0 });
// 座位 0 = 坐庄人（不能定主）
lr.hands[1] = [card('S', 5), card('D', 2), joker('BJ')];                    // 只有「单张 ♠5」
lr.hands[2] = [card('H', 5), card('H', 5), card('D', 2), joker('SJ')];      // 有「对 ♥5」
lr.hands[3] = [card('S', 5), card('S', 5), card('D', 2), joker('BJ')];      // 有「对 ♠5」

var s1 = declOptsFor(lr.hands[1])[0];                       // 单张 ♠5 (strength 1)
assert(s1.strength === 1, '座位1 = 形式一');
assert(lr.declare(1, s1) === true, '形式一可以先定主');
assert(lr.bestDeclaration.strength === 1 && lr.declarerSeat === 1, '记下形式一');

// 形式一 不能改掉 形式一（不同花色也不行）
var s3 = declOptsFor(lr.hands[1])[0];
assert(lr.declare(1, s3) === false, '同强度不能自己改自己');
lr.hands[3] = [card('H', 5), card('D', 2), joker('BJ')];
var s3b = declOptsFor(lr.hands[3])[0];                       // 单张 ♥5 (strength 1)
assert(s3b.strength === 1 && s3b.trumpSuit === 'H', '座位3 = 形式一(红桃)');
assert(lr.declare(3, s3b) === false, '形式一不能改掉形式一（先亮者站住）');
assert(lr.declarerSeat === 1 && lr.trumpSuit === 'S', '主花色仍是黑桃');

// 形式二 可以压过 形式一
lr.hands[2] = [card('H', 5), card('H', 5), card('D', 2), joker('SJ')];
var p2 = declOptsFor(lr.hands[2]).filter(function (o) { return o.strength === 2; })[0];
assert(p2 && p2.trumpSuit === 'H', '座位2 有「对 ♥5」');
assert(lr.declare(2, p2) === true, '形式二可以压过形式一');
assert(lr.declarerSeat === 2 && lr.trumpSuit === 'H', '改定主后：定主者=2、主花色=红桃');

// 形式二 之后，任何声明都压不过（锁死）
lr.hands[3] = [card('S', 5), card('S', 5), card('D', 2), joker('BJ')];
var p3 = declOptsFor(lr.hands[3]).filter(function (o) { return o.strength === 2; })[0];
assert(p3 && p3.strength === 2, '座位3 也有「对 ♠5」');
assert(lr.declare(3, p3) === false, '形式二不能改形式二 → 他人无法改定主');
lr.hands[1] = [card('S', 5), card('D', 2), joker('BJ')];
assert(lr.declare(1, declOptsFor(lr.hands[1])[0]) === false, '形式一也压不过形式二');
assert(lr.declarerSeat === 2 && lr.bestDeclaration.strength === 2, '最终定主 = 座位2 的形式二');
console.log('定主压制 / 形式二锁死 OK');

// ---- 第一局坐庄：由定主结果选定 ----
// (1) 有人定主 → 定主者的对家挂「庄」，其所在队为坐庄方
var or1 = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, determineZhuang: true, rng: seeded(7) });
assert(or1.zhuangSeat() === null, '第一局定主结束前还没有「庄」, got ' + or1.zhuangSeat());
assert(or1.canDeclare(0) && or1.canDeclare(1) && or1.canDeclare(2) && or1.canDeclare(3),
  '第一局四个人都可以定主');
assert(or1.turn === null, '第一局尚未定庄 → turn 为空');
or1.hands[3] = [card('S', 3), card('D', 2), joker('BJ')];   // 3 号位满足资格（单张 ♠3）
var o1d = or1.declarationOptions(3)[0];
assert(or1.declare(3, o1d) === true, '第一局 3 号位可以定主');
or1.endDeclaring();
assert(or1.declarerSeat === 3, '定主者 = 3 号位');
assert(or1.zhuangSeat() === 1, '定主者(3)的对家(1)挂庄, got ' + or1.zhuangSeat());
assert(or1.defendingTeam === 1, '坐庄方 = 定主者所在队（0 → 1）, got ' + or1.defendingTeam);
assert(or1.kittySeat() === 1, '底牌归挂庄者取');
assert(or1.zhuangPartner() === 3, '挂庄者的对家 = 定主者');
assert(or1.kittyFaceDown === false, '定主者必有资格 → 第一局底牌不暗置');
assert(or1.canDeclare(1) === false, '定主结束后 1 号位成为庄，不能再定主');

// (2) 有改定主 → 以改定（更强）为准
var or2 = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, determineZhuang: true, rng: seeded(7) });
or2.hands[1] = [card('S', 3), card('D', 2), joker('BJ')];                  // 形式一
or2.hands[3] = [card('H', 3), card('H', 3), card('D', 2), joker('SJ')];    // 形式二（对 ♥3）
assert(or2.declare(1, or2.declarationOptions(1)[0]) === true, '先由 1 号位形式一定主');
assert(or2.declare(3, or2.declarationOptions(3).filter(function (o) { return o.strength === 2; })[0]) === true,
  '3 号位用形式二改定主');
or2.endDeclaring();
assert(or2.declarerSeat === 3, '以改定为准 → 定主者 = 3');
assert(or2.zhuangSeat() === 1, '改定后挂庄者 = 3 的对家(1), got ' + or2.zhuangSeat());

// (3) 无人定主 → 随机选一人挂「庄」
var or3 = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, determineZhuang: true, rng: seeded(11) });
or3.endDeclaring();
var z3 = or3.zhuangSeat();
assert(typeof z3 === 'number' && z3 >= 0 && z3 <= 3, '无人定主 → 随机选一人挂庄, got ' + z3);
assert(or3.defendingTeam === E.teamOf(z3), '坐庄方 = 随机庄所在队, got ' + or3.defendingTeam);
assert(or3.kittySeat() === z3, '随机庄取底牌');
assert(or3.noTrump === true && or3.trumpSuit === null, '无人定主 → 无主(NT)');
console.log('第一局坐庄选定 OK');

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
assert(dopts.some(function (o) { return o.label === '单张 ♠3'; }), '级牌3可亮');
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

// ---- 抠底倍数 = 末轮出牌张数（单张×1 / 对子×2 / 2连对×4 / 3连对×6 / 4连对×8） ----
function only(cards) { return [{ seat: 0, cards: cards, type: E.playType(cards, CTX5S) }]; }
assert(E.kittyMultiplier(only([card('S', 9)]), CTX5S) === 1, '单张抠底 ×1');
assert(E.kittyMultiplier(only(pair(7, 'S')), CTX5S) === 2, '对子抠底 ×2');
assert(E.kittyMultiplier(only(tractor466), CTX5S) === 4, '2连对拖拉机抠底 ×4（几张算几倍）');
assert(E.kittyMultiplier(only([card('S', 6), card('S', 6), card('S', 7), card('S', 7), card('S', 8), card('S', 8)]), CTX5S) === 6,
  '3连对拖拉机抠底 ×6');
assert(E.kittyMultiplier(only([card('S', 6), card('S', 6), card('S', 7), card('S', 7), card('S', 8), card('S', 8),
  card('S', 9), card('S', 9)]), CTX5S) === 8, '4连对拖拉机抠底 ×8');
// 倍数恒等于张数：对子 2 张 → ×2，n 连对拖拉机 2n 张 → ×2n
var SEQ5 = [3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14]; // 级牌 5 已从自然序移除
function tractorN(pairs) {
  var cs = [];
  for (var i = 0; i < pairs; i++) cs.push(card('S', SEQ5[i]), card('S', SEQ5[i]));
  return cs;
}
[1, 2, 3, 4, 5].forEach(function (pairs) {
  var cs = tractorN(pairs);
  assert(E.playType(cs, CTX5S) === (pairs === 1 ? 'pair' : 'tractor'),
    pairs + ' 连对能识别为' + (pairs === 1 ? '对子' : '拖拉机'));
  assert(E.kittyMultiplier(only(cs), CTX5S) === cs.length,
    pairs + ' 连对（' + cs.length + ' 张）→ ×' + cs.length);
});
// 末轮按“该圈最大牌型”算：领出拖拉机，其余三家只跟单（不成牌型）→ 仍按拖拉机张数
var lastTrick = [
  { seat: 0, cards: tractor466, type: 'tractor' },
  { seat: 1, cards: [card('H', 3), card('H', 3), card('H', 6), card('H', 7)], type: null },
  { seat: 2, cards: [card('D', 3), card('D', 3), card('D', 6), card('D', 7)], type: null },
  { seat: 3, cards: [card('C', 3), card('C', 3), card('C', 6), card('C', 7)], type: null }
];
assert(E.kittyMultiplier(lastTrick, CTX5S) === 4, '领拖拉机、他人不成牌型 → 仍按拖拉机 4 张 ×4');
assert(E.kittyMultiplierForTrick(lastTrick, CTX5S).type === 'tractor', '最大牌型识别为拖拉机');
assert(E.kittyMultiplier([], CTX5S) === 1, '空轮次倍数 1');
console.log('抠底倍数 OK（= 末轮出牌张数）');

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

// ---- 底牌暗置：**无人定主 → 一律暗置**；有人定主（含对方定主）→ 一定可取 ----
function seeded(seed) {
  var s = seed >>> 0;
  return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function teamOf(seat) { return seat % 2; }

// (1) 无人定主（无主局）→ 整副底牌暗置，庄家不能拿和看底牌
var fd = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, rng: seeded(17) });
fd.endDeclaring();                       // 全程没人定主
assert(fd.declarerSeat === null, '这一局无人定主');
assert(fd.kittyFaceDown === true, '无人定主 → 底牌一律暗置, got ' + fd.kittyFaceDown);
assert(fd.zhuangPartner() === E.partnerOf(fd.zhuangSeat()), 'zhuangPartner = 坐庄人的对家');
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
  '暗置时底牌分不计入 / 不按末轮张数计 / 不抠底');
assert(fd.discarded.length === 0, '暗置时没有扣下的底牌');
assert(fd.skipKitty() === false, 'skipKitty 只能用一次');

// (2) **对方定主 + 坐庄人的对家没有定主资格** → 庄家照样拿得到底牌
var opp = null, oppSeat = -1, oppOpt = null;
for (var s2 = 1; s2 <= 6000 && !opp; s2++) {
  var r2 = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, rng: seeded(s2 * 7919 + 13) });
  // 本例专门挑「老规则下会暗置」的局：坐庄人的对家缺王 / 2 / 级数牌之一
  if (E.declarationRequirement(r2.hands[r2.zhuangPartner()], r2.trumpRank).ok) continue;
  for (var t = 0; t < 4; t++) {
    if (teamOf(t) === r2.defendingTeam) continue;        // 只找**对方**的人
    if (!r2.canDeclare(t)) continue;
    var os = E.possibleDeclarations(r2.hands[t], r2.trumpRank);
    if (os.length) { opp = r2; oppSeat = t; oppOpt = os[0]; break; }
  }
}
assert(!!opp, '能找到「对方定主 + 坐庄人对家无定主资格」的牌局');
if (opp) {
  assert(opp.declare(oppSeat, oppOpt) === true, '对方可以定主');
  opp.endDeclaring();
  assert(opp.declarerSeat === oppSeat, '定主者 = 对方座位 ' + oppSeat);
  assert(opp.defendingTeam === 0, '坐庄方仍是 0 队, got ' + opp.defendingTeam);
  assert(E.declarationRequirement(opp.hands[opp.zhuangPartner()], opp.trumpRank).ok === false,
    '坐庄人的对家确实没有定主资格（老规则会暗置的那种局）');
  assert(opp.kittyFaceDown === false,
    '★ 对方定主后，坐庄者也可以拿底牌（不暗置）, got ' + opp.kittyFaceDown);
  assert(opp.pickupKitty() === true, 'pickupKitty 成功');
  assert(opp.hands[opp.kittySeat()].length === 33, '取底牌后 33 张');
  assert(opp.discardKitty(opp.kittySeat(), opp.hands[opp.kittySeat()].slice(0, 8)) === true,
    'discardKitty 成功');
  assert(opp.turn === opp.zhuangSeat(), '扣完底牌由坐庄人先出, got ' + opp.turn);
  assert(opp.phase === 'playing', '进入出牌阶段');
}

// (3) 我方（坐庄方）定主 → 同样可取
var av = null;
for (var s3 = 1; s3 <= 6000 && !av; s3++) {
  var r3 = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, rng: seeded(s3 * 7919 + 13) });
  var t3 = E.partnerOf(r3.zhuangSeat());                 // 坐庄人的对家 = 我方唯一能定主的人
  if (!r3.canDeclare(t3)) continue;
  var os3 = E.possibleDeclarations(r3.hands[t3], r3.trumpRank);
  if (!os3.length) continue;
  if (r3.declare(t3, os3[0])) av = r3;
}
assert(!!av, '能找到「我方定主」的牌局');
if (av) {
  av.endDeclaring();
  assert(av.declarerSeat === av.zhuangPartner(), '我方定主者 = 坐庄人的对家');
  assert(av.kittyFaceDown === false, '我方定主 → 底牌可取, got ' + av.kittyFaceDown);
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
frc.endDeclaring();
assert(frc.kittyFaceDown === true && frc.phase === 'kitty',
  '强制暗置在 endDeclaring 后仍然成立, got faceDown=' + frc.kittyFaceDown + ' phase=' + frc.phase);
var frn = new E.Round({ defendingTeam: 0, trumpRank: 3, dealer: 0, rng: seeded(99), kittyFaceDown: false });
assert(frn.kittyFaceDown === false, 'opts.kittyFaceDown=false → 强制可取');
frn.endDeclaring();                       // 无人定主，但被强制成可取
assert(frn.kittyFaceDown === false && frn.pickupKitty() === true,
  '强制可取：即使无人定主也能取底牌, got faceDown=' + frn.kittyFaceDown);
console.log('底牌暗置 OK');

// ---- 首出：每局由挂「庄」的坐庄人第一个出牌（不是 dealer、不是定主者）----
// 无人定主本会底牌暗置，这里强制「可取」以验证扣完底牌后的首出
var fr0 = new E.Round({ defendingTeam: 1, trumpRank: 3, dealer: 0, rng: seeded(5), kittyFaceDown: false });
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

// ---- 坐庄轮转：坐庄方获胜 → 同一位坐庄者连任；闲家夺庄 → 沿出牌方向（逆时针 +1）前进 ----
// 出牌顺序是 turn = (turn + 1) % 4，即 0→1→2→3（逆时针）；庄位轮转必须与之同向。
assert(E.nextDealerSeat(0, 0, 0) === 0, '坐庄方(队0)获胜 → 坐庄者 0 连任');
assert(E.nextDealerSeat(2, 1, 1) === 2, '坐庄方(队1)获胜 → 坐庄者 2 连任');
assert(E.nextDealerSeat(3, 0, 0) === 3, '任意座位的坐庄者获胜都不轮转');
assert(E.nextDealerSeat(0, 0, 1) === 1, '夺庄 → 庄位 +1（0→1）');
assert(E.nextDealerSeat(1, 1, 0) === 2, '夺庄 → 庄位 +1（1→2）');
assert(E.nextDealerSeat(2, 0, 1) === 3, '夺庄 → 庄位 +1（2→3）');
assert(E.nextDealerSeat(3, 1, 0) === 0, '夺庄 → 庄位 +1（3→0，绕回）');
assert(E.nextDealerSeat(7, 0, 0) === 3, '非法座位号会被归一化, got ' + E.nextDealerSeat(7, 0, 0));
// 新庄位必须落在**新坐庄队**内（坐庄者必然在坐庄队内，故只取合法输入）
[[0, 0, 1], [2, 0, 1], [1, 1, 0], [3, 1, 0]].forEach(function (c) {
  var nd = E.nextDealerSeat(c[0], c[1], c[2]);
  assert(nd % 2 === c[2], '夺庄后新庄位 ' + nd + ' 必须属于新坐庄队 ' + c[2]);
});
// 连续夺庄：庄位走 0→1→2→3，与出牌轮转方向完全一致（都是逆时针）
var ndSeq = [], ndD = 0, ndTeam = 0;
for (var ndi = 0; ndi < 4; ndi++) {
  var ndNext = 1 - ndTeam;
  ndD = E.nextDealerSeat(ndD, ndTeam, ndNext);
  ndSeq.push(ndD);
  ndTeam = ndNext;
}
assert(ndSeq.join(',') === '1,2,3,0',
  '连续夺庄时庄位沿 0→1→2→3（逆时针，与出牌同向）轮转, got ' + ndSeq.join(','));
// 连续坐庄方获胜：庄位一动不动
var kkD = 2, kkSeq = [];
for (var kki = 0; kki < 3; kki++) { kkD = E.nextDealerSeat(kkD, 1, 1); kkSeq.push(kkD); }
assert(kkSeq.join(',') === '2,2,2', '坐庄方连赢 3 局 → 庄位始终是 2, got ' + kkSeq.join(','));
console.log('坐庄轮转 OK');

// ---- 发牌牌风（dealing style）----
(function () {
  var styles = E.dealStyles;
  assert(styles.length === 5, '发牌牌风共 5 种, got ' + styles.length);
  var ids = styles.map(function (s) { return s.id; });
  ['balanced', 'tractor', 'points', 'trump', 'single'].forEach(function (id) {
    assert(ids.indexOf(id) !== -1, '缺少牌风 ' + id + ', got ' + ids.join(','));
  });
  assert(ids[0] === 'balanced', '默认牌风必须排在首位且为 balanced, got ' + ids[0]);
  styles.forEach(function (s) {
    assert(s.name && s.desc && s.tip, '牌风 ' + s.id + ' 缺少 name/desc/tip');
  });
  assert(E.dealStyleInfo('tractor').id === 'tractor', 'dealStyleInfo(tractor)');
  assert(E.dealStyleInfo('nope').id === 'balanced', '未知牌风回落 balanced');
  assert(E.dealStyleInfo().id === 'balanced', '缺省牌风回落 balanced');

  var CTX = { trumpRank: 3, trumpSuit: null };
  function deal(style, seed) {
    return new E.Round({ rng: seeded(seed), trumpRank: 3, dealStyle: style });
  }
  function handKey(r) {
    return r.hands.map(function (h) {
      return h.map(function (c) { return c.id; }).join(',');
    }).join('|');
  }

  // 结构不变量：4×25 + 8 底牌，108 张一张不缺一张不重
  ids.forEach(function (st, i) {
    var r = deal(st, 1000 + i * 37);
    r.hands.forEach(function (h, s) {
      assert(h.length === 25, st + ' 第' + s + '家应为 25 张, got ' + h.length);
    });
    assert(r.kitty.length === 8, st + ' 底牌应为 8 张, got ' + r.kitty.length);
    var seen = {};
    r.hands.concat([r.kitty]).forEach(function (h) {
      h.forEach(function (c) { assert(!seen[c.id], st + ' 牌 ' + c.id + ' 重复出现'); seen[c.id] = true; });
    });
    assert(Object.keys(seen).length === 108, st + ' 共 108 张, got ' + Object.keys(seen).length);
    assert(r.dealStyleApplied && r.dealStyleApplied.style === st, st + ' 应记录已应用的牌风');
  });

  // 确定性：同种子同牌风 → 逐张一致；balanced 与「不传牌风」逐张一致
  assert(handKey(deal('tractor', 42)) === handKey(deal('tractor', 42)), '同种子同牌风结果一致');
  assert(handKey(deal('single', 42)) === handKey(deal('single', 42)), 'single 牌风同样确定');
  var noStyle = new E.Round({ rng: seeded(42), trumpRank: 3 });
  assert(handKey(noStyle) === handKey(new E.Round({ rng: seeded(42), trumpRank: 3, dealStyle: 'balanced' })),
    'balanced 必须与不传牌风逐张一致');

  // 评分基本性质
  var h0 = deal('balanced', 7).hands[0];
  assert(E.dealStyleScore([], CTX, 'tractor') === 0, '空手评分 0');
  var pts = 0; h0.forEach(function (c) { pts += E.pointValue(c); });
  assert(E.dealStyleScore(h0, CTX, 'points') === pts * pts, 'points 评分 = 分牌数平方');
  var tn = 0; h0.forEach(function (c) { if (E.isTrump(c, CTX)) tn++; });
  assert(E.dealStyleScore(h0, CTX, 'trump') === tn * tn, 'trump 评分 = 常主张数平方');
  assert(E.dealStyleScore(h0, CTX, 'single') <= 0, 'single 评分不为正');
  assert(E.dealStyleScore(h0, CTX, 'unknown-style') === 0, '未知牌风评分 0');

  // ---- 方向性：同一批种子，各牌风相对「均衡」必须朝目标方向移动 ----
  var N = 40;
  function measure(style, metric) {
    var sum = 0;
    for (var i = 0; i < N; i++) {
      var r = new E.Round({ rng: seeded(70000 + i * 131), trumpRank: 3, dealStyle: style });
      for (var s = 0; s < 4; s++) sum += metric(r.hands[s], CTX);
    }
    return sum / N;
  }
  function pairsOf(h) { return E.findPairs(h, CTX).length; }
  function tractorScore(h) {
    var inT = 0;
    E.tractorRuns(h, CTX).forEach(function (run) { inT += run.length; });
    return 2 * inT + pairsOf(h);
  }
  function ptsSq(h) { var p = 0; h.forEach(function (c) { p += E.pointValue(c); }); return p * p; }
  function trumpSq(h) {
    var n = 0;
    h.forEach(function (c) { if (E.isTrump(c, CTX)) n++; });
    return n * n;
  }

  var bTrac = measure('balanced', tractorScore), sTrac = measure('tractor', tractorScore);
  assert(sTrac > bTrac * 2, '拖拉机牌风显著提高成对/连对量: ' + bTrac.toFixed(1) + ' → ' + sTrac.toFixed(1));
  var bPr = measure('balanced', pairsOf), sPr = measure('single', pairsOf);
  assert(sPr < bPr * 0.6, '单牌牌风显著降低对子数: ' + bPr.toFixed(1) + ' → ' + sPr.toFixed(1));
  assert(sPr <= 6, '单牌牌风每局对子总数应很少（评分以每家留 1 对为上限）, got ' + sPr.toFixed(1));
  var bPts = measure('balanced', ptsSq), sPts = measure('points', ptsSq);
  assert(sPts > bPts * 1.8, '分数牌风显著提高分牌集中度: ' + bPts.toFixed(0) + ' → ' + sPts.toFixed(0));
  var bTru = measure('balanced', trumpSq), sTru = measure('trump', trumpSq);
  assert(sTru > bTru * 1.8, '常主牌风显著提高常主集中度: ' + bTru.toFixed(0) + ' → ' + sTru.toFixed(0));

  console.log('发牌牌风 OK（5 种 · 拖拉机 ' + bTrac.toFixed(1) + '→' + sTrac.toFixed(1) +
    ' · 对子 ' + bPr.toFixed(1) + '→' + sPr.toFixed(1) +
    ' · 分集中 ' + bPts.toFixed(0) + '→' + sPts.toFixed(0) +
    ' · 常主集中 ' + bTru.toFixed(0) + '→' + sTru.toFixed(0) + '）');
})();

// ---- 理牌分组：常主组 / 花色主组 / 各花色辅牌组 ----
var GC5 = { trumpRank: 5, trumpSuit: 'S' };   // 级牌5、主花色黑桃
var GNT = { trumpRank: 5, trumpSuit: null };  // 无主

assert(typeof E.sortGroupOf === 'function', '导出 sortGroupOf');
assert(E.DEFAULT_GROUP_ORDER.join(',') === 'const,main,C,D,S,H',
  '默认分组顺序 = ' + E.DEFAULT_GROUP_ORDER.join(','));

// 常主组：大小王 / 级数牌 / 常主2 —— 不论花色、不论有没有主花色
assert(E.sortGroupOf(joker('BJ'), GC5) === 'const', '大王 → 常主组');
assert(E.sortGroupOf(joker('SJ'), GNT) === 'const', '小王 → 常主组（无主局同样）');
assert(E.sortGroupOf(card('S', 5), GC5) === 'const', '主花色级牌 → 常主组');
assert(E.sortGroupOf(card('H', 5), GC5) === 'const', '副花色级牌 → 常主组');
assert(E.sortGroupOf(card('C', 5), GNT) === 'const', '无主局级牌 → 常主组');
assert(E.sortGroupOf(card('S', 2), GC5) === 'const', '主2 → 常主组');
assert(E.sortGroupOf(card('C', 2), GC5) === 'const', '副2 → 常主组');
assert(E.sortGroupOf(card('H', 2), GNT) === 'const', '无主局 2 仍是常主组');

// 花色主组：只有「已定主 + 主花色 + 普通牌」才进
assert(E.sortGroupOf(card('S', 14), GC5) === 'main', '主花色A → 花色主组');
assert(E.sortGroupOf(card('S', 9), GC5) === 'main', '主花色9 → 花色主组');
// 优先级：常主 先于 花色主 —— 主花色的级牌/2 仍归常主组
assert(E.sortGroupOf(card('S', 5), GC5) !== 'main', '主花色级牌不进花色主组（先判常主）');
assert(E.sortGroupOf(card('S', 2), GC5) !== 'main', '主2 不进花色主组（先判常主）');
// 无主局没有「花色主组」
assert(E.sortGroupOf(card('S', 14), GNT) === 'S', '无主局 ♠A → ♠辅牌组');

// 各花色辅牌组：先按花色区分
assert(E.sortGroupOf(card('C', 14), GC5) === 'C', '♣A → ♣辅牌组');
assert(E.sortGroupOf(card('C', 3), GC5) === 'C', '♣3 → ♣辅牌组（同花色同组）');
assert(E.sortGroupOf(card('D', 3), GC5) === 'D', '♦3 → ♦辅牌组');
assert(E.sortGroupOf(card('H', 9), GC5) === 'H', '♥9 → ♥辅牌组');
assert(E.sortGroupOf(card('H', 9), GNT) === 'H', '无主局 ♥9 → ♥辅牌组');
assert(E.sortGroupOf(null, GC5) === null, 'null → null');
console.log('理牌分组键 OK');

// 整副牌按应用层同一套比较器排序后的性质
function sortLikeApp(hand, ctx, order, dir) {
  var pos = {};
  order.forEach(function (k, i) { if (pos[k] == null) pos[k] = i; });
  var d = dir === 'asc' ? 1 : -1; // asc: 小 → 大；desc: 大 → 小
  return hand.slice().sort(function (a, b) {
    var oa = pos[E.sortGroupOf(a, ctx)];
    var ob = pos[E.sortGroupOf(b, ctx)];
    if (oa == null) oa = 99;
    if (ob == null) ob = 99;
    if (oa !== ob) return oa - ob;
    return (E.strength(a, ctx) - E.strength(b, ctx)) * d || (E.typeKey(a) - E.typeKey(b));
  });
}

function blocksOf(hand, ctx) {
  var out = [], prev = null;
  hand.forEach(function (c) {
    var k = E.sortGroupOf(c, ctx);
    if (k !== prev) { out.push(k); prev = k; }
  });
  return out;
}

function pairPositions(hand) {
  var pos = {}, i;
  for (i = 0; i < hand.length; i++) {
    var k = hand[i].joker ? hand[i].joker : hand[i].suit + hand[i].rank;
    (pos[k] = pos[k] || []).push(i);
  }
  var split = [];
  Object.keys(pos).forEach(function (k) {
    if (pos[k].length === 2 && Math.abs(pos[k][0] - pos[k][1]) !== 1) split.push(k);
  });
  return split;
}

function withinBlocksSorted(hand, ctx, dir) {
  var i = 0, okAll = true;
  while (i < hand.length) {
    var g = E.sortGroupOf(hand[i], ctx), j = i;
    while (j < hand.length && E.sortGroupOf(hand[j], ctx) === g) j++;
    for (var t = i + 1; t < j; t++) {
      var d = E.strength(hand[t], ctx) - E.strength(hand[t - 1], ctx);
      if (dir === 'asc' ? d < 0 : d > 0) okAll = false;
    }
    i = j;
  }
  return okAll;
}

var DECK = E.buildDeck();
assert(DECK.length === 108, '整副 108 张, got ' + DECK.length);

var ORDERS = [
  E.DEFAULT_GROUP_ORDER.slice(),
  ['H', 'S', 'D', 'C', 'main', 'const'],       // 用户拖出来的自定义顺序
  ['main', 'const', 'H', 'C', 'S', 'D'],
  ['const', 'H', 'main', 'S', 'C', 'D']
];

ORDERS.forEach(function (order, oi) {
  ['desc', 'asc'].forEach(function (dir) {
    var sorted = sortLikeApp(shuffleDeck(oi * 31 + 7), GC5, order, dir);
    var blocks = blocksOf(sorted, GC5);

    // 1) 分组块连续且不重复，出现顺序 = order 的子序列
    var uniq = blocks.slice();
    assert(uniq.length === new Set(uniq).size, 'order' + oi + '/' + dir + '：每个组只出现一次');
    var expect = order.filter(function (k) { return uniq.indexOf(k) !== -1; });
    assert(uniq.join(',') === expect.join(','),
      'order' + oi + '/' + dir + '：分块顺序 = ' + uniq.join(',') + '，应为 ' + expect.join(','));

    // 2) 组内方向正确
    assert(withinBlocksSorted(sorted, GC5, dir),
      'order' + oi + '/' + dir + '：组内' + (dir === 'asc' ? '从小到大' : '从大到小') + '单调');

    // 3) 成对的两张永远相邻
    var sp = pairPositions(sorted);
    assert(sp.length === 0,
      'order' + oi + '/' + dir + '：成对相邻，散开的对 = ' + (sp.join(',') || '无'));

    // 4) 分组键覆盖：108 张里没有落不进任何组的牌
    var allKnown = sorted.every(function (c) {
      var k = E.sortGroupOf(c, GC5);
      return k && order.indexOf(k) !== -1;
    });
    assert(allKnown, 'order' + oi + '/' + dir + '：每张牌都有分组');
  });
});

// 无主局（没有花色主组）同样成立
(function () {
  var sorted = sortLikeApp(shuffleDeck(4242), GNT, E.DEFAULT_GROUP_ORDER.slice(), 'desc');
  var blocks = blocksOf(sorted, GNT);
  assert(blocks.indexOf('main') === -1, '无主局不出现花色主组：' + blocks.join(','));
  assert(pairPositions(sorted).length === 0, '无主局成对相邻');
})();

// 25 张小样本（真实手牌规模）也逐一手验
for (var hi = 0; hi < 200; hi++) {
  var hand25 = shuffleDeck(1000 + hi).slice(0, 25);
  ['desc', 'asc'].forEach(function (dir) {
    var s25 = sortLikeApp(hand25, GC5, E.DEFAULT_GROUP_ORDER.slice(), dir);
    assert(pairPositions(s25).length === 0, '手牌样本 ' + hi + '/' + dir + ' 成对相邻');
    assert(withinBlocksSorted(s25, GC5, dir), '手牌样本 ' + hi + '/' + dir + ' 组内有序');
  });
}

function shuffleDeck(seed) {
  return E.shuffle(DECK, seeded(seed));
}

console.log('理牌分组排序 OK（' + ORDERS.length + ' 种组序 × 2 方向 · 整副 108 张 + 200 手样本）');

console.log('\nALL RULE UNIT TESTS PASSED');
