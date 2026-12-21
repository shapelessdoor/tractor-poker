/*
 * 双升 (Shuang Sheng / Double-Up) 扑克引擎
 * ------------------------------------------------------------
 * 纯逻辑，无 DOM 依赖。UMD：浏览器挂到 window.ShuangShengEngine，
 * Node 下 module.exports。
 *
 * 本实现是“简化但忠实”的双升变体，规则在 README 里说明。
 * 核心规则摘要：
 *  - 双副牌 108 张（含 4 张王），4 人两两组队（0&2 vs 1&3）。
 *  - 每人 25 张，底牌 8 张。每队各有自己的“级牌”等级（起始 3，2 为常主不参与级数）。
 *  - 本局“级牌”等级(trumpRank) = 坐庄队(defendingTeam) 的级牌等级。
 *  - 定主（=亮主）：**只有两种形式** —— 形式一 = 王+2+**一张**级数牌；
 *    形式二 = 王+2+**同花色两张**级数牌（对）。资格须同时持有王/2/级数牌三者
 *    （2 不参与定主）。形式二可压过形式一，一旦用形式二定下则无人能改；
 *    不再提供“用王定无主”，无主只在无人定主时产生。底牌始终归坐庄人取。
 *  - 第一局坐庄：第一局发牌时还没有“庄”，四人都可定主；定主结束后，
 *    **定主者的对家挂“庄”**（其所在队 = 坐庄方），无人定主则随机选一人挂庄。
 *  - 底牌暗置：**无人定主（无主局）时庄家不能拿和看底牌** —— 整副底牌整局
 *    暗置（不取不扣、分数不入局），到牌局结束才翻开展示。**只要有人定主
 *    （无论坐庄方还是对方），庄家一定取得到底牌。**
 *  - 首出：每局开始由**坐庄人**第一个出牌。
 *  - 常主：所有 2 永远是主牌（常主），大小位于级牌之下、A 之上（主2 > 副2）。
 *  - 主牌 trump 判定：王 > 级牌(主花色级牌最大) > 常主2 > 主花色普通牌 > 副牌；
 *    无主(NT)时仅王 + 级牌 + 常主2 为主。
 *  - 牌型：单张 / 对子 / 拖拉机(连对)。出牌需跟牌、跟对(简化规则)。
 *  - 分牌：5=5, 10=10, K=10（双副共 200 分）。底牌分计入末轮得分方。
 *  - 升级：闲家得分 <80 庄家方升级，否则闲家方夺庄升级（见 advanceRound）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ShuangShengEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------------
  // 常量
  // ------------------------------------------------------------------
  var SUITS = ['S', 'H', 'D', 'C']; // 黑桃 红桃 方块 梅花
  var SUIT_SYMBOL = { S: '♠', H: '♥', D: '♦', C: '♣' };
  var SUIT_NAME = { S: '黑桃', H: '红桃', D: '方块', C: '梅花' };
  var SUIT_COLOR = { S: 'black', H: 'red', D: 'red', C: 'black' };

  // 牌面点数（用于发牌），2..A
  var NATURAL_RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  // 自然大小序（用于比大小/拖拉机相邻）：2 为“常主”，不参与自然序，故为 3..A
  var ORDER_RANKS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
  var RANK_LABEL = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
    11: 'J', 12: 'Q', 13: 'K', 14: 'A'
  };

  var TRUMP = 'TRUMP'; // 有效花色：主牌
  var MIN_LEVEL = 3;   // 2 为常主，不参与级数，故级数从 3 开始
  var MAX_LEVEL = 14; // A
  var TOTAL_POINTS = 200;
  var POINT_THRESHOLD = 80;
  var TEAMS = { 0: 'N/S', 1: 'E/W' };

  // ------------------------------------------------------------------
  // 基础工具
  // ------------------------------------------------------------------
  function rankLabel(rank) {
    return RANK_LABEL[rank] || String(rank);
  }

  function levelName(rank) {
    return rankLabel(rank);
  }

  function isJoker(card) {
    return !!card.joker;
  }

  function pointValue(card) {
    if (!card || card.joker) return 0;
    if (card.rank === 5) return 5;
    if (card.rank === 10 || card.rank === 13) return 10; // 10 与 K
    return 0;
  }

  function teamOf(seat) {
    return seat % 2; // 0&2 -> 队0 ; 1&3 -> 队1
  }

  function partnerOf(seat) {
    return (seat + 2) % 4;
  }

  function clone(o) {
    return JSON.parse(JSON.stringify(o));
  }

  // ------------------------------------------------------------------
  // 牌组
  // ------------------------------------------------------------------
  function buildDeck() {
    var cards = [];
    var id = 0;
    for (var deck = 0; deck < 2; deck++) {
      for (var s = 0; s < SUITS.length; s++) {
        for (var r = 0; r < NATURAL_RANKS.length; r++) {
          cards.push({
            id: 'c' + (id++),
            suit: SUITS[s],
            rank: NATURAL_RANKS[r],
            joker: null,
            deck: deck
          });
        }
      }
      // 小王 + 大王
      cards.push({ id: 'c' + (id++), suit: null, rank: null, joker: 'SJ', deck: deck });
      cards.push({ id: 'c' + (id++), suit: null, rank: null, joker: 'BJ', deck: deck });
    }
    return cards;
  }

  function shuffle(cards, rng) {
    var a = cards.slice();
    var random = rng || Math.random;
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(random() * (i + 1));
      var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  // ------------------------------------------------------------------
  // 有效花色 / 主牌 / 强度
  // ------------------------------------------------------------------
  // ctx: { trumpRank: number, trumpSuit: 'S'|'H'|'D'|'C'|null }
  function isLevelCard(card, trumpRank) {
    return !card.joker && card.rank === trumpRank;
  }

  function effectiveSuit(card, ctx) {
    if (!card) return null;
    if (card.joker) return TRUMP;
    if (card.rank === 2) return TRUMP; // 2 为常主：永远是主牌
    if (isLevelCard(card, ctx.trumpRank)) return TRUMP;
    if (ctx.trumpSuit && card.suit === ctx.trumpSuit) return TRUMP;
    return card.suit;
  }

  function isTrump(card, ctx) {
    return effectiveSuit(card, ctx) === TRUMP;
  }

  // ------------------------------------------------------------------
  // 理牌分组（唯一理牌策略：主 / 辅 严格分块）
  // ------------------------------------------------------------------
  // 分组键只有 6 个：
  //   'const' —— 常主组：大小王 + 级数牌 + 常主2（永远是主牌）
  //   'main'  —— 花色主组：已定主时的主花色普通牌
  //   'C'/'D'/'S'/'H' —— 各花色辅牌组（先按花色区分，再按大小排列）
  // 分组只回答「这张牌属于哪一组」；组内大小一律由 strength() 决定，
  // 顺序（从大到小 / 从小到大）与组与组的先后由应用层控制。
  var DEFAULT_GROUP_ORDER = ['const', 'main', 'C', 'D', 'S', 'H'];
  function sortGroupOf(card, ctx) {
    if (!card) return null;
    if (card.joker || card.rank === 2 || isLevelCard(card, ctx.trumpRank)) return 'const';
    if (ctx.trumpSuit && card.suit === ctx.trumpSuit) return 'main';
    return card.suit; // 'C' | 'D' | 'S' | 'H'
  }

  // 在“去掉级牌、且不含常主2”后的自然序中的下标 0..10（joker/级牌/2 不参与）
  function natRankIndex(rank, trumpRank) {
    var list = ORDER_RANKS.filter(function (r) { return r !== trumpRank; });
    return list.indexOf(rank);
  }

  // 数值强度，越大越强。用于比较。
  // 大王 > 小王 > 主花色级牌 > 级牌 > 主2 > 副2 > 主花色普通牌 > 副牌普通牌
  // （2 为常主，位于级牌之下、A 之上；主2 强于副2）
  function strength(card, ctx) {
    if (!card) return -1;
    if (card.joker === 'BJ') return 100000;
    if (card.joker === 'SJ') return 90000;
    if (isLevelCard(card, ctx.trumpRank)) {
      if (ctx.trumpSuit && card.suit === ctx.trumpSuit) return 80000;
      return 70000;
    }
    if (card.rank === 2) {
      // 常主2：主2 > 副2
      if (ctx.trumpSuit && card.suit === ctx.trumpSuit) return 60000;
      return 59000;
    }
    var idx = natRankIndex(card.rank, ctx.trumpRank); // 0..10
    if (ctx.trumpSuit && card.suit === ctx.trumpSuit) return 50000 + idx;
    return idx;
  }

  // 两张是否“完全相同”（同花色同点数；王同类型）。双副中每张至多两份。
  function identical(a, b) {
    if (a.joker || b.joker) return a.joker === b.joker && !!a.joker;
    return a.suit === b.suit && a.rank === b.rank;
  }

  // ------------------------------------------------------------------
  // 牌型：单张 single / 对子 pair / 拖拉机 tractor（连对）
  // ------------------------------------------------------------------
  function isPair(cards, ctx) {
    return cards.length === 2 && identical(cards[0], cards[1]);
  }

  // 主牌梯队下标（越大越强），用于判定主牌拖拉机的“相邻”：
  //   大王 > 小王 > 主花色级牌 > 级牌 > 主2 > 副2 > 主花色A > … > 主花色最小牌
  // 与 strength() 的大小顺序完全一致，因此理牌后拖拉机必然相邻。
  // 无主(NT)时没有主花色普通牌入主，级牌/常主2 各自占一档。
  function trumpLadder(card, ctx) {
    var hasSuit = !!ctx.trumpSuit;
    if (card.joker === 'BJ') return hasSuit ? 16 : 14;
    if (card.joker === 'SJ') return hasSuit ? 15 : 13;
    if (isLevelCard(card, ctx.trumpRank)) {
      if (!hasSuit) return 12;
      return card.suit === ctx.trumpSuit ? 14 : 13;
    }
    if (card.rank === 2) { // 常主2
      if (!hasSuit) return 11;
      return card.suit === ctx.trumpSuit ? 12 : 11;
    }
    return natRankIndex(card.rank, ctx.trumpRank); // 主花色普通牌 0..10
  }

  // 一对在“其所属花色序列”中的位置（相邻差 1 才能连成拖拉机）
  function pairLadderKey(oneCard, ctx) {
    if (effectiveSuit(oneCard, ctx) === TRUMP) return trumpLadder(oneCard, ctx);
    return natRankIndex(oneCard.rank, ctx.trumpRank);
  }

  // 拖拉机：偶数>=4，全部配成对，同一有效花色，对子在序列中相邻。
  // 主牌可含 大/小王对、主/副级牌对、主/副常主2对（按主牌梯队相邻）；
  // 副牌按“去掉级牌”后的自然序相邻。（与 findTractors 保持一致）
  function isTractor(cards, ctx) {
    var n = cards.length;
    if (n < 4 || n % 2 !== 0) return false;
    // 配对
    var pool = cards.slice();
    var pairs = [];
    while (pool.length) {
      var c = pool.pop();
      var idx = -1;
      for (var i = 0; i < pool.length; i++) {
        if (identical(c, pool[i])) { idx = i; break; }
      }
      if (idx === -1) return false;
      pool.splice(idx, 1);
      pairs.push(c);
    }
    // 同一有效花色 + 梯队相邻
    var eff = effectiveSuit(pairs[0], ctx);
    var keys = [];
    for (var k = 0; k < pairs.length; k++) {
      if (effectiveSuit(pairs[k], ctx) !== eff) return false;
      keys.push(pairLadderKey(pairs[k], ctx));
    }
    keys.sort(function (a, b) { return a - b; });
    for (var m = 1; m < keys.length; m++) {
      if (keys[m] - keys[m - 1] !== 1) return false; // 相邻才成拖拉机
    }
    return true;
  }

  // 返回牌型；非法返回 null
  function playType(cards, ctx) {
    if (!cards || cards.length === 0) return null;
    if (cards.length === 1) return 'single';
    if (isPair(cards, ctx)) return 'pair';
    if (isTractor(cards, ctx)) return 'tractor';
    return null;
  }

  function isValidGrouping(cards, ctx) {
    return playType(cards, ctx) !== null;
  }

  // 一个出牌的有效花色（单张/对子/拖拉机内一致）
  function playSuit(playCards, ctx) {
    return effectiveSuit(playCards[0], ctx);
  }

  function playStrength(playCards, ctx) {
    var best = -1;
    for (var i = 0; i < playCards.length; i++) {
      var s = strength(playCards[i], ctx);
      if (s > best) best = s;
    }
    return best;
  }

  // ------------------------------------------------------------------
  // 跟牌合法性（简化但忠实的规则）
  // ------------------------------------------------------------------
  function subsetOf(played, hand) {
    var pool = hand.slice();
    for (var i = 0; i < played.length; i++) {
      var pid = played[i].id;
      var found = -1;
      for (var j = 0; j < pool.length; j++) {
        if (pool[j].id === pid) { found = j; break; }
      }
      if (found === -1) return false;
      pool.splice(found, 1);
    }
    return true;
  }

  function availablePairExists(available) {
    for (var i = 0; i < available.length; i++) {
      for (var j = i + 1; j < available.length; j++) {
        if (identical(available[i], available[j])) return true;
      }
    }
    return false;
  }

  /*
   * isLegalPlay(handBefore, played, trickPlays, ctx)
   *  handBefore: 出牌前手牌
   *  played: 本次要打出的牌数组
   *  trickPlays: 本轮已出的 [{seat, cards, type}...]（空=领出）
   */
  function isLegalPlay(handBefore, played, trickPlays, ctx) {
    if (!played || played.length === 0) return false;
    if (!subsetOf(played, handBefore)) return false;

    // 领出：必须是合法牌型（单张/对子/拖拉机）
    if (!trickPlays || trickPlays.length === 0) return isValidGrouping(played, ctx);
    // 跟牌：不要求凑成合法牌型（跟不上对子也要打出对应张数）

    var led = trickPlays[0];
    var n = led.cards.length;
    if (played.length !== n) return false;

    var ledSuit = effectiveSuit(led.cards[0], ctx);
    var available = handBefore.filter(function (c) { return effectiveSuit(c, ctx) === ledSuit; });

    var k = Math.min(n, available.length);
    var playedMatching = played.filter(function (c) { return effectiveSuit(c, ctx) === ledSuit; });
    if (playedMatching.length < k) return false; // 必须尽量跟牌

    // 对子领出且有对子可跟 => 必须跟对（简化规则）
    if (led.type === 'pair' && n === 2) {
      if (availablePairExists(available) && !isPair(played, ctx)) return false;
    }

    return true;
  }

  // ------------------------------------------------------------------
  // 枚举合法出牌（有上限，供机器人使用）
  // ------------------------------------------------------------------
  function combinations(arr, k, cap) {
    var out = [];
    var chosen = [];
    function rec(start) {
      if (out.length >= cap) return;
      if (chosen.length === k) { out.push(chosen.slice()); return; }
      for (var i = start; i < arr.length; i++) {
        chosen.push(arr[i]);
        rec(i + 1);
        chosen.pop();
        if (out.length >= cap) return;
      }
    }
    if (k === 0) return [[]];
    rec(0);
    return out;
  }

  function findPairs(hand, ctx) {
    var pairs = [];
    var used = {};
    for (var i = 0; i < hand.length; i++) {
      if (used[hand[i].id]) continue;
      for (var j = i + 1; j < hand.length; j++) {
        if (used[hand[j].id]) continue;
        if (identical(hand[i], hand[j])) {
          pairs.push([hand[i], hand[j]]);
          used[hand[i].id] = true;
          used[hand[j].id] = true;
          break;
        }
      }
    }
    return pairs;
  }

  // 手牌中所有“最大拖拉机连段”。每段 = 若干相邻对子的数组（长度>=2 才成段）。
  // 与 isTractor 使用同一套 pairLadderKey，保证两者一致。
  function tractorRuns(hand, ctx) {
    return tractorRunsFromPairs(findPairs(hand, ctx), ctx);
  }

  // 已经算好对子时的连段扫描（发牌牌风评分要反复调用，避免重复找对子）
  function tractorRunsFromPairs(pairs, ctx) {
    var bySuit = {};
    pairs.forEach(function (p) {
      var eff = effectiveSuit(p[0], ctx);
      (bySuit[eff] = bySuit[eff] || []).push(p);
    });
    var runs = [];
    Object.keys(bySuit).forEach(function (eff) {
      var list = bySuit[eff].map(function (p) {
        return { pair: p, key: pairLadderKey(p[0], ctx) };
      }).sort(function (a, b) { return a.key - b.key; });

      var cur = [];
      for (var i = 0; i < list.length; i++) {
        if (cur.length === 0 || list[i].key - cur[cur.length - 1].key === 1) { cur.push(list[i]); }
        else { if (cur.length >= 2) runs.push(cur); cur = [list[i]]; }
      }
      if (cur.length >= 2) runs.push(cur);
    });
    return runs;
  }

  // 找出手牌中所有拖拉机（含子区间）
  function findTractors(hand, ctx) {
    var tractors = [];
    tractorRuns(hand, ctx).forEach(function (run) {
      // 所有长度>=2 的子连对
      for (var len = 2; len <= run.length; len++) {
        for (var start = 0; start + len <= run.length; start++) {
          var cards = [];
          for (var t = start; t < start + len; t++) {
            cards.push(run[t].pair[0], run[t].pair[1]);
          }
          tractors.push(cards);
        }
      }
    });
    return tractors;
  }

  function getLegalPlays(hand, trickPlays, ctx) {
    var results = [];
    function add(cards) {
      if (isLegalPlay(hand, cards, trickPlays, ctx)) results.push(cards);
    }

    if (!trickPlays || trickPlays.length === 0) {
      // 领出：所有单张 + 对子 + 拖拉机
      for (var i = 0; i < hand.length; i++) add([hand[i]]);
      findPairs(hand, ctx).forEach(add);
      findTractors(hand, ctx).forEach(add);
      return results;
    }

    var led = trickPlays[0];
    var n = led.cards.length;
    var ledSuit = effectiveSuit(led.cards[0], ctx);
    var available = hand.filter(function (c) { return effectiveSuit(c, ctx) === ledSuit; });
    var k = Math.min(n, available.length);
    var rest = hand.filter(function (c) { return effectiveSuit(c, ctx) !== ledSuit; });

    var matchingCombos = combinations(available, k, 120);
    // 跟对时显式补上相同对子（防止枚举截断漏掉）
    if (led.type === 'pair' && n === 2) {
      findPairs(available, ctx).forEach(function (p) { matchingCombos.push(p); });
    }
    var needFill = n - k;
    matchingCombos.forEach(function (mc) {
      if (needFill === 0) {
        add(mc);
      } else {
        var fills = combinations(rest, needFill, 24);
        // 如果 rest 不够，用可用数填充（k 已经 min 过，rest 一定够）
        fills.forEach(function (fill) { add(mc.concat(fill)); });
      }
    });

    // 兜底：万一没生成出合法项，构造一个
    if (results.length === 0) {
      var pool = available.concat(rest);
      var cand = pool.slice(0, n);
      if (isValidGrouping(cand, ctx)) results.push(cand);
      else {
        // 最后兜底：单张（若 n==1）
        if (n === 1) results.push([pool[0]]);
      }
    }
    return results;
  }

  // ------------------------------------------------------------------
  // 一轮(trick)结算
  // ------------------------------------------------------------------
  function canWinTrick(play, ledType, ledSuit, ctx) {
    var suit = playSuit(play.cards, ctx);
    if (ledSuit === TRUMP) {
      if (suit !== TRUMP) return false;
    } else {
      if (suit !== ledSuit && suit !== TRUMP) return false;
    }
    if (ledType !== 'single') {
      // 对子/拖拉机领出，要同型才能压（简化）
      if (!isPair(play.cards, ctx) && !isTractor(play.cards, ctx)) return false;
    }
    return true;
  }

  // trickPlays 按出牌顺序；返回 {seat, cards, index, strength}
  function resolveTrick(trickPlays, ctx) {
    if (!trickPlays || trickPlays.length === 0) return null;
    var ledType = trickPlays[0].type;
    var ledSuit = effectiveSuit(trickPlays[0].cards[0], ctx);
    var best = null;
    for (var i = 0; i < trickPlays.length; i++) {
      var p = trickPlays[i];
      if (!canWinTrick(p, ledType, ledSuit, ctx)) continue;
      var s = playStrength(p.cards, ctx);
      if (best === null || s > best.strength) {
        best = { seat: p.seat, cards: p.cards, index: i, strength: s };
      }
      // 平强度：先出者胜，因为只在 s>best 时替换
    }
    return best;
  }

  function trickPoints(trickPlays) {
    var pts = 0;
    trickPlays.forEach(function (p) {
      p.cards.forEach(function (c) { pts += pointValue(c); });
    });
    return pts;
  }

  /*
   * 抠底倍数 = **末轮出牌的张数**
   * ------------------------------------------------------------
   * 末轮（最后一圈）按“该圈中能成立的最大牌型”的**张数**给底牌分计分：
   *   单张(1张)      ×1
   *   对子(2张)      ×2
   *   2连对拖拉机    ×4
   *   3连对拖拉机    ×6
   *   4连对拖拉机    ×8 …
   * 即 倍数 = 张数（拖拉机有几张就算几倍）。
   * 只有“闲家”（非坐庄方）赢下末轮才叫抠底、才按张数计；
   * 坐庄方赢末轮为“保底”，底牌分按 1 倍计入。
   */
  function kittyMultiplierForTrick(trickPlays, ctx) {
    if (!trickPlays || !trickPlays.length) return { multiplier: 1, type: null };
    var n = 0, type = null;
    for (var i = 0; i < trickPlays.length; i++) {
      var cards = trickPlays[i].cards;
      var t = playType(cards, ctx);
      if (t && cards.length > n) { n = cards.length; type = t; }
    }
    if (n === 0) return { multiplier: 1, type: null }; // 理论上不会发生（领出必是合法牌型）
    return { multiplier: n, type: type };
  }

  // 只要倍数的便捷版（供外部/测试）
  function kittyMultiplier(trickPlays, ctx) {
    return kittyMultiplierForTrick(trickPlays, ctx).multiplier;
  }

  // ------------------------------------------------------------------
  // 定主（亮主）
  // ------------------------------------------------------------------
  /*
   * 定主资格：手牌必须**同时**持有 王 / 2 / 级数牌 三者，缺一不可。
   * 返回 {joker, two, level, ok}，供规则说明与定主弹窗展示。
   */
  function declarationRequirement(hand, trumpRank) {
    var joker = 0, two = 0, level = 0;
    hand.forEach(function (c) {
      if (c.joker) joker++;
      else if (c.rank === 2) two++;
      else if (c.rank === trumpRank) level++;
    });
    return { joker: joker, two: two, level: level, ok: joker > 0 && two > 0 && level > 0 };
  }

  /*
   * 定主**只有两种形式**（资格仍须同时持有 王 / 2 / 级数牌）：
   *   形式一：王 + 2 + **一张**级数牌              → strength 1
   *   形式二：王 + 2 + **同花色两张**级数牌（对）  → strength 2
   * 形式二可以压过形式一；一旦出现形式二，他人**无法再改定主**。
   * 不再提供「用王亮无主」的选项 —— 无主只在**无人定主**时产生。
   * 返回 [{trumpSuit, noTrump, strength, label, cards, useJoker, useTwo}]：
   *   · cards     = 实际用到的级牌（1 或 2 张，同花色）
   *   · useJoker  = 资格里那张**王**（大王优先，与 strength() 的王大小一致）
   *   · useTwo    = 资格里那张 **2**（♠♥♦♣ 花色序取第一张）
   * 后两个字段是**补记**：原先只记 cards，界面就只能显示成「♦6♦6」，
   * 看不出用了哪张王、哪张 2。declare() 会把整份对象 clone 进 bestDeclaration，
   * 于是任何时候都还能还原出「大王 ♦6♦6 ♥2」。级牌不可能是 2（级数从 3 起，
   * 见 MIN_LEVEL），所以 useTwo 与 cards 不会撞成同一张牌。
   */
  function possibleDeclarations(hand, trumpRank) {
    if (!declarationRequirement(hand, trumpRank).ok) return [];

    var useJoker = null, useTwo = null;
    hand.forEach(function (c) {
      if (c.joker) {
        if (!useJoker || (c.joker === 'BJ' && useJoker.joker !== 'BJ')) useJoker = c;
      } else if (c.rank === 2) {
        if (!useTwo || SUITS.indexOf(c.suit) < SUITS.indexOf(useTwo.suit)) useTwo = c;
      }
    });

    var opts = [];
    var levelBySuit = { S: [], H: [], D: [], C: [] };
    hand.forEach(function (c) {
      if (!c.joker && c.rank === trumpRank) levelBySuit[c.suit].push(c);
    });

    SUITS.forEach(function (s) {
      var lv = levelBySuit[s];
      if (lv.length >= 1) {
        opts.push({
          trumpSuit: s, noTrump: false, strength: 1,
          label: '单张 ' + SUIT_SYMBOL[s] + rankLabel(trumpRank),
          cards: [lv[0]],
          useJoker: useJoker, useTwo: useTwo
        });
      }
      if (lv.length >= 2) {
        opts.push({
          trumpSuit: s, noTrump: false, strength: 2,
          label: '对 ' + SUIT_SYMBOL[s] + rankLabel(trumpRank),
          cards: [lv[0], lv[1]],
          useJoker: useJoker, useTwo: useTwo
        });
      }
    });

    opts.sort(function (a, b) { return a.strength - b.strength; });
    return opts;
  }

  /*
   * 定主评估：给「用 decl 定主」这件事打分（0~100）。
   * 四位玩家共用 —— 机器人据此决定定不定主，玩家在定主弹窗里看到分数与简要分析。
   *
   * 评分依据（通行的双升亮主经验，按 25 张手牌折算；各项分母是「一手好牌」
   * 的参考值而不是理论最大值，最后再线性校准铺满 0~100）：
   *   主花色张数 —— 定主后这门整体升为主牌，9 张算很好      ×26
   *   主花色大牌 A/K/Q/J —— 变成主牌后极难被压，4 张很强     ×15
   *   主花色级牌 —— 成对即形式二，可锁死定主，2 张封顶       ×10
   *   王 —— 永远的主牌顶端，2 张很强                         ×14
   *   常主 2 —— 永远是副主，4 张不错                          × 8
   *   缺门 —— 副牌空门，随时可毙牌抢分，2 个封顶             ×16
   *   形式二（对）锁主加成                                     +6
   *   分牌敞口 —— 无大牌的长副牌里窝着的 5/10/K             −12
   *
   * 返回 { score: 0~100, verdict: 'high'|'mid'|'low', pros: [], cons: [] }
   *   verdict: high ≥62 适合定主 · mid 45~61 可定可不定 · low <45 手牌偏弱
   *   （分数分布：约 p10=35 / p50=52 / p90=69，故 62 分已是前 1/4 的好牌）
   */
  function declarationScore(hand, trumpRank, decl) {
    if (!decl || !decl.trumpSuit) {
      return {
        score: 0, verdict: 'low',
        pros: ['本手没有定主资格'],
        cons: ['缺少 王 / 2 / 级数牌，无法定主']
      };
    }
    var s = decl.trumpSuit;
    var keys = ['S', 'H', 'D', 'C'];
    var cnt = { S: 0, H: 0, D: 0, C: 0 };
    var big = { S: 0, H: 0, D: 0, C: 0 };
    var pts = { S: 0, H: 0, D: 0, C: 0 };
    var jokers = 0, twos = 0;

    hand.forEach(function (c) {
      if (c.joker) { jokers++; return; }
      cnt[c.suit]++;
      if (c.rank === 2) twos++;
      if (c.rank >= 11) big[c.suit]++;        // A/K/Q/J
      pts[c.suit] += pointValue(c);
    });

    var len = cnt[s];                          // 主花色张数
    var bigN = big[s];                         // 主花色大牌
    var lv = 0;
    hand.forEach(function (c) { if (!c.joker && c.suit === s && c.rank === trumpRank) lv++; });

    var voids = 0, riskPts = 0;
    keys.forEach(function (x) {
      if (x === s) return;
      if (cnt[x] === 0) { voids++; return; }
      if (cnt[x] >= 4 && big[x] === 0) riskPts += pts[x]; // 长而无大牌的弱副牌
    });

    var raw = Math.min(len, 9) / 9 * 26 +
      Math.min(bigN, 4) / 4 * 15 +
      Math.min(lv, 2) / 2 * 10 +
      Math.min(jokers, 2) / 2 * 14 +
      Math.min(twos, 4) / 4 * 8 +
      Math.min(voids, 2) / 2 * 16 +
      (decl.strength === 2 ? 6 : 0) -
      Math.min(riskPts, 50) / 50 * 12;
    // 校准：一手极差的牌约 15 分、一手极强的牌约 80 分，
    // 线性铺满 0~100，让「评分高/低」真的落在刻度两端。
    var score = Math.round((raw - 15) / 65 * 100);
    score = Math.max(0, Math.min(100, score));

    var pros = [];
    if (len >= 9) pros.push('主花色 ' + len + ' 张，定主后主牌充足');
    else if (len >= 6) pros.push('主花色 ' + len + ' 张，厚度中等');
    if (bigN >= 3) pros.push('主花色有 A/K/Q/J 共 ' + bigN + ' 张，控场力强');
    else if (bigN >= 1 && len >= 7) pros.push('主花色有 ' + bigN + ' 张大牌撑场');
    if (voids >= 2) pros.push('缺门 ' + voids + ' 个，随时可毙牌抢分');
    else if (voids === 1) pros.push('有 1 个缺门，可毙一轮');
    if (jokers >= 2) pros.push('王 ' + jokers + ' 张，主牌顶端稳');
    if (decl.strength === 2) pros.push('级牌成对，可锁死定主不被改');
    if (!pros.length) pros.push('手牌结构平庸，没有突出优势');

    var cons = [];
    if (len <= 4) cons.push('主花色仅 ' + len + ' 张，定主后主牌偏薄');
    if (bigN === 0) cons.push('主花色没有 A/K/Q/J，大牌不足');
    if (riskPts > 0) cons.push('弱副牌里的分牌敞口 ' + riskPts + ' 分');
    if (voids === 0) cons.push('没有缺门，副牌只能硬跟');
    if (lv === 0) cons.push('主花色里没有级牌');
    if (!cons.length) cons.push('暂无明显短板');

    return {
      score: score,
      verdict: score >= 62 ? 'high' : (score >= 45 ? 'mid' : 'low'),
      pros: pros.slice(0, 3),
      cons: cons.slice(0, 3)
    };
  }

  // 扣牌评估的线性校准区间（由 raw 的实际分布测定，见 README「扣牌评估」）
  var KEPT_RAW_MIN = 36;
  var KEPT_RAW_MAX = 94;

  // ------------------------------------------------------------------
  // 扣牌评估：给「扣掉 8 张之后留下的 25 张」打分（0~100）并换算成胜率估计
  // ------------------------------------------------------------------
  /*
   * 四位玩家共用 —— 机器人据此在几种扣牌策略里挑最好的，
   * 玩家在扣底牌弹窗里看到每种策略的评分与胜率估计，点一下即可套用。
   *
   * evaluateKeptHand 评估「留下的 25 张」（各项分母是「一手好牌」参考值）：
   *   主牌张数       —— 主牌越多越能控局保底，12 张封顶      ×32
   *   主牌顶端       —— 王 / 级牌 / 主花色 A~J，6 张很强     ×20
   *   缺门           —— 副牌空门，随时可毙牌抢分，3 个封顶    ×18
   *   副牌大牌       —— 非主的 A/K，5 张很强                 ×14
   *   成对           —— 一对可赢一墩，6 对封顶               ×12
   *   副牌短套       —— 最长副牌越短越早用主毙牌，8 张以内    ×24
   *   弱副牌分牌敞口 —— 长而无大牌的副牌里窝着的分          −12
   * raw 上限 120，实测分布约 min 31 / p10 59 / p50 73 / p90 83 / max 94，
   * 按校准区间 [36, 94] 线性铺满 0~100。
   *
   * 胜率估计：胜率 ≈ 28% + 0.55 × 评分（限制在 10%~88%）。
   *   评分 0 → 28%、评分 50 → 56%、评分 80 → 72%、评分 100 → 83%
   *
   * discardStrategies 在此基础上给出 4 种扣法，每种都针对**这手具体牌**打分：
   *   策略评分 = 留下的 25 张的强度分 − 扣进底牌的分牌 ×4/40
   * （底牌分一旦被闲家抠底会按末轮张数多计，所以往底牌里塞分是实打实的扣分项）。
   * 同一手牌下 4 种策略的评分极差约 4~15 分（胜率差 2~8 个百分点），
   * 但**最高分者会随牌型变化**，实测「评分最高」占比约为：
   * 造缺门 31% / 均衡不拆对 31% / 保分避险 23% / 留主控场 15%，
   * 推荐按钮因此不会总落在同一个策略上。
   *
   * 四种策略（对应通行的扣牌经验）：
   *   control  留主控场   保主保大牌，先把最长的副牌垫短（分牌与对子不特殊照顾）
   *   ruff     造缺门     整门掏空一门弱副牌，制造缺门用主毙牌抢分
   *   points   保分避险   绝不把 5/10/K 扣进底牌，避免被抠底多计分
   *   balance  均衡不拆对 主牌 / 大牌 / 成对全留，每门副牌至少留 2 张，垫孤牌
   */
  function evaluateKeptHand(hand, ctx) {
    ctx = ctx || {};
    var trumpN = 0, trumpTop = 0, winners = 0;
    var cnt = { S: 0, H: 0, D: 0, C: 0 };
    var big = { S: 0, H: 0, D: 0, C: 0 };
    var pts = { S: 0, H: 0, D: 0, C: 0 };

    (hand || []).forEach(function (c) {
      var pv = pointValue(c);
      if (isTrump(c, ctx)) {
        trumpN++;
        if (c.joker || c.rank === ctx.trumpRank) trumpTop++;        // 王 / 级牌
        else if (ctx.trumpSuit && c.suit === ctx.trumpSuit && c.rank >= 11) trumpTop++; // 主花色大牌
      } else {
        cnt[c.suit]++;
        pts[c.suit] += pv;
        if (c.rank >= 11) big[c.suit]++; // A/K/Q/J
        if (c.rank >= 13) winners++;      // A/K
      }
    });

    var voids = 0, riskPts = 0;
    SUITS.forEach(function (x) {
      if (ctx.trumpSuit && x === ctx.trumpSuit) return; // 主花色不算缺门
      if (cnt[x] === 0) voids++;
      else if (cnt[x] >= 4 && big[x] === 0) riskPts += pts[x];
    });

    var pairN = countPairs(hand);

    // 最长副牌：越短越早用主毙牌（缺门是「已经掏空」，这里是「离掏空还有多远」）
    var maxSide = 0;
    SUITS.forEach(function (x) { if (cnt[x] > maxSide) maxSide = cnt[x]; });

    var raw = Math.min(trumpN, 12) / 12 * 32 +
      Math.min(trumpTop, 6) / 6 * 20 +
      Math.min(voids, 3) / 3 * 18 +
      Math.min(winners, 5) / 5 * 14 +
      Math.min(pairN, 6) / 6 * 12 +
      Math.max(0, 8 - maxSide) / 8 * 24 -
      Math.min(riskPts, 40) / 40 * 12;

    var score = Math.round((raw - KEPT_RAW_MIN) / (KEPT_RAW_MAX - KEPT_RAW_MIN) * 100);
    score = Math.max(0, Math.min(100, score));

    return {
      score: score,
      winRate: Math.max(10, Math.min(88, Math.round(28 + score * 0.55))),
      features: {
        trumpN: trumpN, trumpTop: trumpTop, voids: voids,
        winners: winners, pairs: pairN, maxSide: maxSide, weakPts: riskPts
      }
    };
  }

  // ---- 扣牌策略的公共小工具 ---------------------------------------
  function suitLengths(hand, ctx) {
    var m = { S: 0, H: 0, D: 0, C: 0 };
    hand.forEach(function (c) { if (!isTrump(c, ctx)) m[c.suit]++; });
    return m;
  }

  function hasPartner(card, hand) {
    for (var i = 0; i < hand.length; i++) {
      if (hand[i] !== card && identical(hand[i], card)) return true;
    }
    return false;
  }

  function bigCount(cards) {
    var n = 0;
    cards.forEach(function (c) { if (c.rank >= 11) n++; });
    return n;
  }

  // 手里完整成对的「种数」（同花色同点数各两张，王按类型）
  function countPairs(hand) {
    var seen = {}, n = 0;
    (hand || []).forEach(function (c) {
      var k = c.joker ? 'J:' + c.joker : (c.suit + ':' + c.rank);
      seen[k] = (seen[k] || 0) + 1;
    });
    Object.keys(seen).forEach(function (k) { if (seen[k] >= 2) n++; });
    return n;
  }

  // 副牌通用保留价值：大牌最该留、点数小的先垫、长套里的小牌优先垫
  function sideValue(card, ctx, lens) {
    var v = card.rank >= 11 ? 40000 : 0;  // A/K/Q/J 绝不轻易垫
    v += card.rank * 20;                  // 点数大的留、点数小的垫
    v -= (lens[card.suit] || 0) * 60;     // 长套里的小牌优先垫
    return v;
  }

  // 策略一「留主控场」的价值：保主、保大牌，然后**先把最长的副牌垫短** ——
  // 副牌越短越早用主毙牌；分牌与对子在这里都不特殊照顾（代价由评分里的
  // 底牌分风险体现）。
  function controlValue(card, ctx, hand, lens) {
    if (isTrump(card, ctx)) return 1000000;
    return sideValue(card, ctx, lens) - (lens[card.suit] || 0) * 1500;
  }

  // 策略四「均衡不拆对」的价值：主牌 > 大牌 > 成对 > 普通副牌
  function balanceValue(card, ctx, hand, lens) {
    if (isTrump(card, ctx)) return 10000000;
    if (card.rank >= 11) return 1000000;
    if (hasPartner(card, hand)) return 100000;
    return sideValue(card, ctx, lens);
  }

  // 把候选扣牌规整成「恰好 8 张、且都是手牌里的牌」；不足时按 valFn 补齐
  function fillToEight(candidates, hand, valFn) {
    var out = [], seen = {};
    (candidates || []).forEach(function (c) {
      if (out.length >= 8 || !c || seen[c.id]) return;
      var ok = false;
      for (var i = 0; i < hand.length; i++) if (hand[i].id === c.id) { ok = true; break; }
      if (!ok) return;
      seen[c.id] = 1;
      out.push(c);
    });
    if (out.length < 8) {
      var rest = hand.filter(function (c) { return !seen[c.id]; }).sort(function (a, b) {
        return valFn(a) - valFn(b);
      });
      rest.forEach(function (c) { if (out.length < 8) { seen[c.id] = 1; out.push(c); } });
    }
    return out;
  }

  // ---- 四种扣牌策略 ------------------------------------------------
  // 策略一：留主控场 —— 保主保大牌，先把最长的副牌垫短（早点用主毙）
  function planControl(hand, ctx) {
    var lens = suitLengths(hand, ctx);
    var val = function (c) { return controlValue(c, ctx, hand, lens); };
    var sorted = hand.slice().sort(function (a, b) { return val(a) - val(b); });
    return fillToEight(sorted.slice(0, 8), hand, val);
  }

  // 策略二：造缺门 —— 掏空副牌，制造缺门用主毙牌
  function planRuff(hand, ctx) {
    var lens = suitLengths(hand, ctx);
    var val = function (c) { return controlValue(c, ctx, hand, lens); };
    var bySuit = { S: [], H: [], D: [], C: [] };
    hand.forEach(function (c) { if (!isTrump(c, ctx)) bySuit[c.suit].push(c); });

    // 只考虑「一次能掏完」的门（≤8 张）；无大牌的门优先，其次大牌少的，
    // 再其次短门优先（省扣牌名额，能多掏一门是一门）
    var order = SUITS.filter(function (s) {
      return bySuit[s].length > 0 && bySuit[s].length <= 8;
    }).sort(function (a, b) {
      var ba = bigCount(bySuit[a]), bb = bigCount(bySuit[b]);
      if ((ba === 0) !== (bb === 0)) return ba === 0 ? -1 : 1;
      if (ba !== bb) return ba - bb;
      return bySuit[a].length - bySuit[b].length;
    });

    // 只有「能一次掏完」的门才动 —— 掏一半还把 A/K 垫进去是最亏的做法
    var out = [];
    order.forEach(function (s) {
      if (out.length + bySuit[s].length <= 8) out = out.concat(bySuit[s]);
    });
    // 还有名额 → 从剩下的副牌里垫价值最低的（大牌自然排在最后）
    if (out.length < 8) {
      var used = {};
      out.forEach(function (c) { used[c.id] = 1; });
      var rest = hand.filter(function (c) { return !isTrump(c, ctx) && !used[c.id]; })
        .sort(function (a, b) { return sideValue(a, ctx, lens) - sideValue(b, ctx, lens); });
      out = out.concat(rest.slice(0, 8 - out.length));
    }
    return fillToEight(out, hand, val);
  }

  // 策略三：保分避险 —— 分牌绝不进底牌
  function planPoints(hand, ctx) {
    var lens = suitLengths(hand, ctx);
    var big = { S: 0, H: 0, D: 0, C: 0 };
    hand.forEach(function (c) { if (!isTrump(c, ctx) && c.rank >= 11) big[c.suit]++; });

    function val(c) {
      if (isTrump(c, ctx)) return 10000000;      // 主牌里的分留着自己赢，最后才动
      var pv = pointValue(c);
      if (pv > 0) {
        // 被迫垫分时：先垫「长而无大牌的弱副牌」里的分，再垫点数小的
        var weak = lens[c.suit] >= 4 && !big[c.suit];
        return 100000 + (weak ? 0 : 60000) + pv * 100 + c.rank * 20 - lens[c.suit] * 60;
      }
      return sideValue(c, ctx, lens);
    }

    var noPts = hand.filter(function (c) {
      return !isTrump(c, ctx) && pointValue(c) === 0;
    }).sort(function (a, b) { return val(a) - val(b); });
    return fillToEight(noPts.slice(0, 8), hand, val);
  }

  // 策略四：均衡不拆对 —— 主牌 / 大牌 / 成对全留，每门副牌至少留 2 张，垫孤牌
  function planBalance(hand, ctx) {
    var lens = suitLengths(hand, ctx);
    var val = function (c) { return balanceValue(c, ctx, hand, lens); };
    var keep = {};
    hand.forEach(function (c) {
      if (isTrump(c, ctx) || c.rank >= 11 || hasPartner(c, hand)) keep[c.id] = 1;
    });
    // 每门副牌至少留 2 张：牌型不偏科，不会一上来就被迫用主
    SUITS.forEach(function (s) {
      if (ctx.trumpSuit && s === ctx.trumpSuit) return;
      var n = 0;
      hand.forEach(function (c) { if (keep[c.id] && !isTrump(c, ctx) && c.suit === s) n++; });
      if (n >= 2) return;
      var extra = hand.filter(function (c) {
        return !keep[c.id] && !isTrump(c, ctx) && c.suit === s;
      }).sort(function (a, b) { return b.rank - a.rank; }); // 留点数大的补位
      while (n < 2 && extra.length) { keep[extra.shift().id] = 1; n++; }
    });
    var pool = hand.filter(function (c) { return !keep[c.id]; })
      .sort(function (a, b) { return val(a) - val(b); });
    return fillToEight(pool.slice(0, 8), hand, val);
  }

  var DISCARD_PLANS = [
    { id: 'control', name: '留主控场', desc: '主牌与大牌全留，先把最长的副牌垫短', pick: planControl },
    { id: 'ruff', name: '造缺门', desc: '整门掏空一门弱副牌，制造缺门用主毙牌抢分', pick: planRuff },
    { id: 'points', name: '保分避险', desc: '绝不把 5/10/K 扣进底牌，避免被闲家抠底多计分', pick: planPoints },
    { id: 'balance', name: '均衡不拆对', desc: '成对不拆、每门留 2 张，垫掉单张孤牌', pick: planBalance }
  ];

  /*
   * 针对这手具体牌给出全部扣牌策略。
   * 返回 [{ id, name, desc, discard[8], kept, dumpPoints, score 0~100,
   *         winRate 10~88, features }]
   * 保证：每个 discard 恰好 8 张、互不重复、都是手牌里的牌；
   *       discard ∪ kept === 手牌。
   */
  function discardStrategies(hand, ctx) {
    if (!hand || hand.length <= 8) return [];
    ctx = ctx || {};
    var lens = suitLengths(hand, ctx);
    var out = [];
    var fallback = function (c) { return controlValue(c, ctx, hand, lens); };
    DISCARD_PLANS.forEach(function (p) {
      var discard = p.pick(hand, ctx);
      if (discard.length !== 8) discard = fillToEight(discard, hand, fallback);
      if (discard.length !== 8) return;
      var dids = {};
      discard.forEach(function (c) { dids[c.id] = 1; });
      var kept = hand.filter(function (c) { return !dids[c.id]; });
      var ev = evaluateKeptHand(kept, ctx);
      var dumpPts = 0;
      discard.forEach(function (c) { dumpPts += pointValue(c); });
      var score = ev.score - Math.min(dumpPts, 40) / 40 * 4; // 底牌塞分的抠底风险
      score = Math.max(0, Math.min(100, Math.round(score)));
      out.push({
        id: p.id,
        name: p.name,
        desc: p.desc,
        discard: discard,
        kept: kept,
        dumpPoints: dumpPts,
        score: score,
        winRate: Math.max(10, Math.min(88, Math.round(28 + score * 0.55))),
        features: ev.features
      });
    });
    return out;
  }

  // ------------------------------------------------------------------
  // 出牌评估：给「这一手该不该这么出」打分（0~100）+ 胜率估计
  // ------------------------------------------------------------------
  /*
   * 四位玩家共用 —— 机器人据此在几种出牌策略里挑最好的，
   * 玩家在操作栏看到每种策略的评分与胜率估计，点一下即可选牌出牌。
   *
   * evaluatePlay 打分维度（raw 实测约 −33 ~ +68，按校准区间 [−50, 62] 铺满 0~100）：
   *   赢下/守住本轮 —— 这手打完后本轮归我方的概率        ×34（领出 ×14）
   *   收分           —— 赢下后本轮的分归我方             ×30（仅跟牌）
   *   不送分         —— 我方赢不了时，垫进去的分白送     −26
   *   省牌           —— 不轻易把大牌/主牌用掉             ×16
   *   成对 / 拖拉机   —— 领出对子与拖拉机更难被单张压住   ×16 起
   *   不拆对         —— 单张领出却拆散了手里的一对       −14
   *   保主           —— 非主轮次里主动用主（手里还有该门副牌） −16
   *   控主领主       —— 自己主多时领主消耗对手主         ±
   *   压过队友       —— 队友在赢却硬压过去，白费大牌     −12
   *   记牌器分析     —— **只有真人与困难机器人**会传入记牌
   *
   * 胜率估计：胜率 ≈ 42% + 0.40 × 评分（限制在 25%~85%）。
   */
  var PLAY_RAW_MIN = -50;
  var PLAY_RAW_MAX = 62;

  // 单张牌的「分量」0~1：strength() 的量纲在副牌(0~10)与主牌(50000+)之间不可比，
  // 这里统一到 0~1，供「省牌」这类项使用。
  function cardTier(card, ctx) {
    var s = strength(card, ctx);
    if (s >= 100000) return 1;      // 大王
    if (s >= 90000) return 0.95;    // 小王
    if (s >= 80000) return 0.92;    // 主花色级牌
    if (s >= 70000) return 0.88;    // 级牌
    if (s >= 60000) return 0.84;    // 主2
    if (s >= 59000) return 0.80;    // 副2
    if (s >= 50000) return (s - 50000) / 10; // 主花色普通牌
    return Math.max(0, s) / 10;     // 副牌普通牌
  }

  // 一手牌里「分量最大」的那张（对子/拖拉机取最强的一张）
  function playTier(play, ctx) {
    var t = 0;
    for (var i = 0; i < play.length; i++) {
      var v = cardTier(play[i], ctx);
      if (v > t) t = v;
    }
    return t;
  }

  function sumPlayPoints(play) {
    var p = 0;
    for (var i = 0; i < play.length; i++) p += pointValue(play[i]);
    return p;
  }

  // 这手牌是否拆散了手里原本的一对（出的牌里有、手里还剩同款）
  function breaksPair(cards, hand) {
    if (!cards || !cards.length || !hand) return false;
    var played = {};
    cards.forEach(function (c) { played[c.id] = 1; });
    for (var i = 0; i < cards.length; i++) {
      var same = 0, samePlayed = 0;
      for (var j = 0; j < hand.length; j++) {
        if (!identical(hand[j], cards[i])) continue;
        same++;
        if (played[hand[j].id]) samePlayed++;
      }
      if (same - samePlayed >= 1) return true;
    }
    return false;
  }

  var FULL_DECK = null;
  function fullDeck() {
    if (!FULL_DECK) FULL_DECK = buildDeck();
    return FULL_DECK;
  }

  /*
   * 记牌器分析：统计「还没见过的、能压过这手牌的牌」有多少张。
   * 未见 = 不在记牌记录里、不在自己手里、不在本轮桌面。
   * **只有真人玩家与困难机器人会传入 memory**，其余一律返回 null（不做记牌分析）。
   */
  function countUnseenBeaters(play, ctx, info) {
    var memory = info && info.memory;
    if (!memory || !memory.played) return null;

    var seen = {};
    function mark(list) {
      for (var i = 0; i < (list ? list.length : 0); i++) {
        if (list[i] && list[i].id != null) seen[list[i].id] = 1;
      }
    }
    mark(memory.played);
    mark(info.hand);
    var tp = info.trickPlays || [];
    for (var i = 0; i < tp.length; i++) mark(tp[i].cards);

    var myStr = playStrength(play, ctx);
    var mySuit = effectiveSuit(play[0], ctx);
    var leading = !tp.length;
    var ledSuit = leading ? null : effectiveSuit(tp[0].cards[0], ctx);
    var type = playType(play, ctx);

    var n = 0;
    var deck = fullDeck();
    for (var k = 0; k < deck.length; k++) {
      var c = deck[k];
      if (seen[c.id]) continue;
      var ok;
      if (ledSuit === TRUMP) ok = isTrump(c, ctx);
      else if (ledSuit === null) ok = isTrump(c, ctx) || effectiveSuit(c, ctx) === mySuit;
      else ok = isTrump(c, ctx) || effectiveSuit(c, ctx) === ledSuit;
      if (!ok) continue;
      if (strength(c, ctx) <= myStr) continue;
      n++;
    }
    // 对子 / 拖拉机要「同型」才压得住 → 按一半折算成对数
    if (type && type !== 'single') n = Math.ceil(n / 2);
    return n;
  }

  /*
   * evaluatePlay(play, ctx, info)
   *   info: { hand, trickPlays, seat, memory }
   * 返回 { score 0~100, winRate 25~85, features }
   */
  function evaluatePlay(play, ctx, info) {
    info = info || {};
    ctx = ctx || {};
    if (!play || !play.length) {
      return { score: 0, winRate: 42, features: { leading: true, type: null } };
    }

    var hand = info.hand || [];
    var trickPlays = info.trickPlays || [];
    var seat = info.seat;
    var leading = trickPlays.length === 0;
    var isLast = trickPlays.length === 3;
    var type = playType(play, ctx) || 'single';
    var pts = sumPlayPoints(play);
    var tier = playTier(play, ctx);
    var trumpPlay = isTrump(play[0], ctx);
    var trickPts = trickPoints(trickPlays);
    var myTeam = seat == null ? null : teamOf(seat);

    // ---- 记牌器分析（只有真人 / 困难机器人有）----
    var beaters = countUnseenBeaters(play, ctx, info);
    // 没有记牌时的先验：领出按牌面高低估，跟牌按「能压住」的先验估
    var baseCertainty = leading ? Math.min(0.9, 0.25 + 0.65 * tier) : 0.55;
    var certainty = beaters == null ? baseCertainty : 1 / (1 + beaters);
    // 没有记牌时，对子/拖拉机更难被单张压住 → 先验抬高
    if (beaters == null && leading) {
      if (type === 'pair') certainty = Math.min(0.95, certainty + 0.18);
      else if (type === 'tractor') certainty = Math.min(0.97, certainty + 0.28);
    }

    // ---- 本轮当前局面 ----
    var partnerWinning = false;
    if (!leading && myTeam != null) {
      var cur = resolveTrick(trickPlays, ctx);
      if (cur) partnerWinning = teamOf(cur.seat) === myTeam;
    }
    var willWin = false;
    if (!leading) {
      var trial = trickPlays.concat([{ seat: seat, cards: play, type: type }]);
      var w = resolveTrick(trial, ctx);
      willWin = !!w && w.seat === seat;
    }

    // 本轮最终归我方的概率
    var winP;
    if (leading) winP = certainty;
    else if (willWin) winP = isLast ? 1 : certainty;
    else if (partnerWinning) winP = isLast ? 1 : certainty * 0.75;
    else winP = 0;

    var raw = 0;

    // 1) 赢下 / 守住本轮（领出时桌上没分，守住的价值低一些）
    raw += (leading ? 14 : 34) * winP;

    // 2) 收分：赢下后本轮的分归我方（领出时桌上本来没分）
    if (!leading) raw += 30 * winP * Math.min(trickPts + pts, 40) / 40;

    // 3) 不送分：我方赢不了时，我垫进去的分就是白送
    raw -= 26 * Math.min(pts, 40) / 40 * (1 - winP);

    // 4) 省牌：不轻易把大牌用掉
    raw += 16 * (1 - tier);

    // 5) 压过队友：队友在赢却硬压过去，白费一张大牌
    if (!leading && willWin && partnerWinning) raw -= 12;

    // 6) 保主：非主轮次里主动用主（手里还留着该门副牌就更亏）
    if (!leading && trumpPlay && !isLast) {
      var ledSuit = effectiveSuit(trickPlays[0].cards[0], ctx);
      if (ledSuit !== TRUMP) {
        var hasLed = false;
        for (var i = 0; i < hand.length; i++) {
          if (!isTrump(hand[i], ctx) && effectiveSuit(hand[i], ctx) === ledSuit) { hasLed = true; break; }
        }
        raw -= 16 * (hasLed ? 1 : 0.35) * (trickPts > 0 ? 0.5 : 1);
      }
    }

    // 7) 牌型：领出对子 / 拖拉机更难被单张压住；单张领出别拆对
    if (leading) {
      if (type === 'pair') raw += 16;
      else if (type === 'tractor') raw += 16 + Math.min(12, (play.length / 2 - 2) * 6);
      else if (breaksPair(play, hand)) raw -= 14;
    }

    // 8) 控主领主：自己主多时领主消耗对手主；主少还乱领主是浪费
    if (leading && trumpPlay) {
      var trumpN = 0;
      for (var j = 0; j < hand.length; j++) if (isTrump(hand[j], ctx)) trumpN++;
      raw += trumpN >= 6 ? 8 : -14;
    }

    // 9) 记牌器分析：把「到底压不压得住」的把握修正回来
    if (beaters != null) raw += 10 * (certainty - baseCertainty);

    var score = Math.round((raw - PLAY_RAW_MIN) / (PLAY_RAW_MAX - PLAY_RAW_MIN) * 100);
    score = Math.max(0, Math.min(100, score));
    return {
      score: score,
      winRate: Math.max(25, Math.min(85, Math.round(42 + score * 0.4))),
      features: {
        raw: raw,
        leading: leading,
        type: type,
        points: pts,
        tier: tier,
        trickPts: trickPts,
        winP: winP,
        willWin: willWin,
        partnerWinning: partnerWinning,
        beaters: beaters,
        certainty: certainty
      }
    };
  }

  // ------------------------------------------------------------------
  // 升级 / 计分（通用双升升级分档）
  // ------------------------------------------------------------------
  /*
   * result: {
   *   defendingTeam,            // 坐庄队
   *   points: {0:n,1:n},        // 双方得分（含底牌分，抠底按末轮张数计分后可 >200）
   *   order: [seat,seat,seat,seat] // 出完牌顺序（头游->末游）
   * }
   * 分档（闲家得分 O）：
   *   O < 80  庄家方守住：O=0 → +3(大光)，1~39 → +2(小光)，40~79 → +1，双上 → +3
   *   O ≥ 80  闲家夺庄：80~119 → +0(只上台不升级)，120~159 → +1，160~199 → +2，
   *            ≥200 → 每 40 分再 +1；闲家双上 → +3
   * 返回 {winnerTeam, advance, reason, levels:{0,1}, detail}
   */
  function advanceRound(teamLevels, result) {
    var D = result.defendingTeam;
    var O = 1 - D;
    var opp = result.points[O] || 0; // 闲家得分
    var order = result.order || [];
    var levels = { 0: teamLevels[0], 1: teamLevels[1] };

    function hasDoubleTop(team) {
      return teamOf(order[0]) === team && teamOf(order[1]) === team;
    }

    var winnerTeam, advance, reason;

    if (opp < POINT_THRESHOLD) {
      // 庄家方守住
      winnerTeam = D;
      if (hasDoubleTop(D)) { advance = 3; reason = '双上(头游+二游)'; }
      else if (opp === 0) { advance = 3; reason = '闲家零分 · 大光'; }
      else if (opp < 40) { advance = 2; reason = '闲家得分<40 · 小光'; }
      else { advance = 1; reason = '闲家得分40~79'; }
    } else {
      // 闲家夺庄（通用分档）：
      //   80~119 → 上台不升级(+0)
      //   120~159 → +1，160~199 → +2，≥200 起每 40 分再 +1
      winnerTeam = O;
      if (hasDoubleTop(O)) { advance = 3; reason = '闲家双上'; }
      else if (opp < 120) { advance = 0; reason = '闲家上台(80~119) · 不升级'; }
      else {
        advance = 1 + Math.floor((opp - 120) / 40);
        reason = '闲家得分 ' + opp + ' · 每 40 分 +1';
      }
    }

    levels[winnerTeam] = Math.min(MAX_LEVEL, levels[winnerTeam] + advance);

    return {
      winnerTeam: winnerTeam,
      defendingTeamNext: winnerTeam,
      advance: advance,
      reason: reason,
      oppPoints: opp,
      levels: levels,
      detail: {
        declarerTeam: D,
        oppPoints: opp,
        doubleTop: hasDoubleTop(winnerTeam)
      }
    };
  }

  // 游戏结束判定（简化）：某队到达 A(14) 且本局胜出，则该队夺冠
  function checkGameOver(levelsBefore, advResult) {
    // 在升级前已处于最高级 A，且本局获胜
    if (levelsBefore[advResult.winnerTeam] >= MAX_LEVEL) {
      return { over: true, winnerTeam: advResult.winnerTeam };
    }
    return { over: false, winnerTeam: null };
  }

  // ------------------------------------------------------------------
  // Round：一局的状态机（不含 AI）
  // ------------------------------------------------------------------
  /*
   * 下一局的坐庄座位（庄位轮转）。
   *   - **坐庄方获胜** → 下一局仍由**同一位**坐庄者坐庄（不轮转）；
   *   - **闲家夺庄** → 庄位沿出牌轮转方向前进一位，落到新坐庄队的成员身上。
   * 出牌顺序是 turn = (turn + 1) % 4（0→1→2→3，逆时针），
   * 庄位轮转同样用 +1，方向与出牌轮转一致，都是逆时针。
   */
  function nextDealerSeat(prevDealer, prevDefendingTeam, winnerTeam) {
    var d = prevDealer == null ? 0 : Math.floor(Number(prevDealer));
    if (!isFinite(d)) d = 0;
    d = ((d % 4) + 4) % 4;
    if (winnerTeam === prevDefendingTeam) return d;   // 坐庄者胜利 → 连任
    var next = (d + 1) % 4;
    if (teamOf(next) !== winnerTeam) next = (next + 1) % 4;
    return next;
  }

  // ------------------------------------------------------------------
  // 发牌牌风（dealing style）
  // ------------------------------------------------------------------
  /*
   * 「牌风」只改变**四家手牌的分布**，不改变牌的总数、也不偏袒任何一家
   * （四家机会均等，只是“这局牌长什么样”不同）：
   *
   *   balanced  均衡     完全随机（默认，与不启用牌风时逐张一致）
   *   tractor   拖拉机多 成对与连对更多、更长 —— 网上经验：连对越密越容易
   *                     靠“甩拖拉机”一举收分，也更考验跟牌方有没有对子
   *   points    分数集中 分牌(5/10/K)扎堆到少数人手里 —— 局面更刺激，
   *                     容易出现单局 150+ 分或大光
   *   trump     常主集中 大小王 / 级数牌 / 常主2 扎堆 —— 控主与抢分更极端，
   *                     谁拿到谁主控局面
   *   single    单牌为主 成对概率低、单张更多 —— 手牌更散，跟牌与垫牌更吃算牌
   *
   * 做法：先正常洗牌分成 4×25 + 底牌 8，再做若干轮「两人各抽一张互换」的
   * 贪心爬山——只有让该牌风评分**变高**的交换才保留。评分按“每家手牌分数”
   * 累加；集中类指标用**平方和**（总分守恒时平方和越大越集中）。
   *
   * 定主前还不知道主花色，因此评分统一用 `trumpSuit: null` 的“未知主花色”
   * 视角：常主 = 大小王 + 级数牌 + 常主2；拖拉机按“去掉级牌”的自然序。
   */
  var DEAL_STYLE_ITERATIONS = 800;
  // 连续这么多次交换都没有收益就提前收手（牌风评分是爬山， plateau 后再跑纯属浪费）
  var DEAL_STYLE_STREAK = 250;

  // 「单牌为主」每家最多保留几对（拆到这一步就不再拆了：
  // 一局里一对都不剩的话，「有对跟对 / 拖拉机」就完全失效了）
  var SINGLE_PAIR_BUDGET = 1;

  var SUIT_INDEX = { C: 0, D: 1, S: 2, H: 3 };

  // 牌型键（同花色同点数 / 同类王 → 同键）。数字键比拼字符串快一倍多。
  // 也用作**理牌的最终并列键**：强度相同的牌（例如各花色的非主级牌都是 70000）
  // 靠它把「同一对的两张」钉在一起，保证成对的两张牌永远相邻。
  function typeKey(c) {
    if (c.joker) return c.joker === 'BJ' ? 121 : 120;
    return (SUIT_INDEX[c.suit] << 5) | c.rank;   // 0..110，与王键 120/121 不冲突
  }

  var DEAL_STYLES = [
    { id: 'balanced', name: '均衡', desc: '完全随机发牌（默认）',
      tip: '与不启用牌风时完全一致：四家机会均等。' },
    { id: 'tractor', name: '拖拉机多', desc: '成对与连对更多、更长',
      tip: '手里的对子更密集，更容易凑出拖拉机，甩牌收分更凶。' },
    { id: 'points', name: '分数集中', desc: '分牌 5/10/K 扎堆到少数人手里',
      tip: '局面更刺激：容易出现单局高分，也容易被抠底一把翻盘。' },
    { id: 'trump', name: '常主集中', desc: '大小王 / 级数牌 / 常主2 扎堆',
      tip: '常主牌集中在少数人手里，谁拿到谁主控局面。' },
    { id: 'single', name: '单牌为主', desc: '成对概率低、单张更多',
      tip: '手牌更散，跟牌与垫牌更考验算牌。' }
  ];

  function dealStyleInfo(id) {
    for (var i = 0; i < DEAL_STYLES.length; i++) if (DEAL_STYLES[i].id === id) return DEAL_STYLES[i];
    return DEAL_STYLES[0];
  }

  function hasDealStyle(id) {
    return DEAL_STYLES.some(function (s) { return s.id === id; });
  }

  /*
   * O(n) 找对子：双副里每种牌最多 2 张，用「花色#点数 / 王类型」做哈希即可。
   * 只供发牌牌风评分反复调用（2000 次迭代 × 4 家），游戏逻辑仍走 findPairs。
   */
  function pairsByHash(hand) {
    var seen = {}, out = [];
    for (var i = 0; i < hand.length; i++) {
      var c = hand[i];
      var k = typeKey(c);
      if (seen[k] == null) seen[k] = c;
      else { out.push([seen[k], c]); seen[k] = null; }
    }
    return out;
  }

  /*
   * 单家手牌在某牌风下的得分（越大越符合该牌风）。
   * 注意：points / trump 用平方和，四家相加才是“集中度”；
   * tractor / single 的总和本身就不守恒（对子会随分布变化）。
   */
  function dealStyleScore(hand, ctx, style) {
    if (!hand || !hand.length) return 0;
    switch (style) {
      case 'tractor': {
        var pairs = pairsByHash(hand);
        var runs = tractorRunsFromPairs(pairs, ctx);
        var inTractor = 0;
        for (var i = 0; i < runs.length; i++) inTractor += runs[i].length;
        // 连段里的对子能直接当拖拉机出，比孤立对子更值钱
        return 2 * inTractor + pairs.length;
      }
      case 'single': {
        // 成对概率低：尽量把对子拆开；超出“每家预算”的对子越多罚得越狠（二次罚分），
        // 拆到预算以内就不再有收益，贪心自然停手，不会把整局拆成一对不剩。
        var p = pairsByHash(hand).length;
        var over = p > SINGLE_PAIR_BUDGET ? p - SINGLE_PAIR_BUDGET : 0;
        return -over * over;
      }
      case 'points': {
        var pts = 0;
        for (var p2 = 0; p2 < hand.length; p2++) pts += pointValue(hand[p2]);
        return pts * pts;
      }
      case 'trump': {
        var n = 0;
        for (var t = 0; t < hand.length; t++) if (isTrump(hand[t], ctx)) n++;
        return n * n;
      }
      default:
        return 0;
    }
  }

  /*
   * 就地优化四家手牌，使其更符合给定牌风。返回 { style, iterations, improved }。
   * `hands` 每家张数必须相同；只在不同家之间互换，因此张数、总牌数都不变。
   */
  function applyDealStyle(hands, ctx, style, rng, iterations) {
    var st = hasDealStyle(style) ? style : 'balanced';
    var iters = iterations != null ? iterations : DEAL_STYLE_ITERATIONS;
    if (st === 'balanced' || !hands || hands.length < 2) {
      return { style: st, iterations: 0, improved: 0 };
    }
    var random = rng || Math.random;
    var n = hands.length;
    var size = hands[0].length;
    if (!size) return { style: st, iterations: 0, improved: 0 };

    var scores = [];
    for (var s = 0; s < n; s++) scores[s] = dealStyleScore(hands[s], ctx, st);

    var improved = 0, done = 0, streak = 0;
    for (var k = 0; k < iters; k++) {
      var a = Math.floor(random() * n);
      var b = Math.floor(random() * n);
      if (a === b) continue;
      var ia = Math.floor(random() * size);
      var ib = Math.floor(random() * size);
      var ca = hands[a][ia], cb = hands[b][ib];
      if (ca === cb) continue;
      done++;

      var before = scores[a] + scores[b];
      hands[a][ia] = cb; hands[b][ib] = ca;
      var na = dealStyleScore(hands[a], ctx, st);
      var nb = dealStyleScore(hands[b], ctx, st);
      if (na + nb > before) {
        scores[a] = na; scores[b] = nb; improved++;
        streak = 0;
      } else {
        hands[a][ia] = ca; hands[b][ib] = cb;   // 回退
        // 连续多次都换不出收益 = 已经爬到平台，提前收手省时间
        if (++streak >= DEAL_STYLE_STREAK) break;
      }
    }
    return { style: st, iterations: done, improved: improved };
  }

  function Round(opts) {
    opts = opts || {};
    this.defendingTeam = opts.defendingTeam === 1 ? 1 : 0;
    this.trumpRank = opts.trumpRank != null
      ? opts.trumpRank
      : MIN_LEVEL; // 通常 = 坐庄队级牌（级数从 3 起）
    // 「庄」必须是 0..3 的合法座位号
    var dz = opts.dealer != null ? Math.floor(Number(opts.dealer)) : 0;
    if (!isFinite(dz)) dz = 0;
    this.dealer = ((dz % 4) + 4) % 4;
    this.rng = opts.rng || Math.random;
    // 发牌牌风（balanced | tractor | points | trump | single）
    this.dealStyle = hasDealStyle(opts.dealStyle) ? opts.dealStyle : 'balanced';
    this.dealStyleApplied = null;   // applyDealStyle 的返回值（便于测试/统计）

    /*
     * 第一局坐庄：`determineZhuang` 时本局还没有「庄」——
     * 定主阶段四人都可以定主，定主结束后才由**定主者的对家**挂「庄」
     * （无人定主则随机选一人）。因此 `_zhuangSeat` 暂为 null，
     * 底牌是否暗置也要等定主结束才能判定。
     */
    this.determineZhuang = !!opts.determineZhuang;
    this._zhuangSeat = null;
    this._forceKittyFaceDown = opts.kittyFaceDown; // 测试用强制值

    this.trumpSuit = null;      // null = 无主(NT)
    this.noTrump = true;
    this.declarerSeat = null;   // 定主者；null = 无人定主
    this.bestDeclaration = null;

    this.hands = [[], [], [], []];
    this.kitty = [];            // 底牌 8 张
    this.kittyOriginal = [];
    this.discarded = [];        // 坐庄方弃掉的 8 张
    this.kittyFaceDown = false; // 底牌暗置：庄家不能拿和看底牌
    this.phase = 'dealing';

    this.trickPlays = [];       // 当前轮
    this.trickIndex = 0;        // 第几轮（0-based）
    this.leadSeat = null;
    this.turn = null;
    this.points = { 0: 0, 1: 0 };
    // 各队已经赢到的**分牌**（5 / 10 / K），供「本局得分 · 分牌明细」展示；
    // 只存分牌本体，不含非分牌。
    this.captured = { 0: [], 1: [] };
    this.order = [];            // 出完顺序
    this.lastTrickWinner = null;
    this.kittyPoints = 0;       // 底牌原始分：正常 = 弃掉的 8 张；暗置 = 整副底牌（均未进桌面）
    this.kittyMultiplier = 1;   // 抠底倍数：闲家抠底时 = 末轮出牌张数，保底 = 1
    this.kittyAwarded = 0;      // 底牌实际计入的分（暗置时恒为 0）
    this.kouDi = false;         // 是否被闲家抠底
    this.lastTrickType = null;  // 末轮的最大牌型（single/pair/tractor）
    this.events = [];

    this._deal();

    /*
     * 底牌是否暗置：**无人定主（无主局）→ 庄家一律不能拿和看底牌**；
     * 只要有人定主（无论坐庄方还是对方），庄家一定取得到底牌。
     * 由于要等定主结果出来才能判定，真正的计算统一放在 endDeclaring() 里；
     * 这里只落实 opts.kittyFaceDown 的强制值（测试用）。
     */
    if (this._forceKittyFaceDown != null) {
      this.kittyFaceDown = !!this._forceKittyFaceDown;
      if (this.kittyFaceDown) {
        this.kittyPoints = sumPoints(this.kittyOriginal); // 底牌原始分 = 整副底牌
      }
    }
  }

  /*
   * 底牌是否暗置：**无人定主 → 一律暗置**；有人定主 → 一定可取。
   * 不再看坐庄人的对家有没有定主资格。可由 opts.kittyFaceDown 强制（测试用）。
   * 须在 endDeclaring() 之后调用（那时才知道本局有没有人定主）。
   */
  Round.prototype._computeKittyFaceDown = function () {
    if (this._forceKittyFaceDown != null) return !!this._forceKittyFaceDown;
    return this.declarerSeat == null;
  };

  Round.prototype._deal = function () {
    var deck = shuffle(buildDeck(), this.rng);
    // 25*4 = 100，底牌 8
    var pos = 0;
    for (var seat = 0; seat < 4; seat++) {
      this.hands[seat] = [];
      for (var i = 0; i < 25; i++) {
        this.hands[seat].push(deck[pos++]);
      }
    }
    this.kitty = deck.slice(pos, pos + 8);
    this.kittyOriginal = this.kitty.slice();
    // 发牌牌风：按设定优化四家手牌的牌型分布（balanced 不做任何调整）
    this.dealStyleApplied = applyDealStyle(this.hands, this.ctx(), this.dealStyle, this.rng);
    // 手牌排序
    for (var s = 0; s < 4; s++) sortHand(this.hands[s], this.ctx());
    this.phase = 'declaring';
    // 每局开始由坐庄人第一个出牌（扣完底牌后仍保持）；第一局尚未选出庄 → null
    this.turn = this.determineZhuang ? null : this.zhuangSeat();
    this.leadSeat = this.turn;
    this.emit('deal', {});
  };

  Round.prototype.ctx = function () {
    return { trumpRank: this.trumpRank, trumpSuit: this.trumpSuit };
  };

  Round.prototype.emit = function (type, data) {
    this.events.push({ type: type, data: data, trickIndex: this.trickIndex });
  };

  // --- 定主 ---
  Round.prototype.declarationOptions = function (seat) {
    return possibleDeclarations(this.hands[seat], this.trumpRank);
  };

  // 定主资格（须同时拥有 王 / 2 / 级数牌 三者）
  Round.prototype.declarationRequirement = function (seat) {
    return declarationRequirement(this.hands[seat], this.trumpRank);
  };

  /*
   * 本局「庄」（坐庄人）：坐庄队里负责取底牌、挂「庄」徽章的那一位。
   * 必须落在坐庄队内——若传入的 dealer 不在坐庄队，则顺延到其下一位。
   * 第一局（determineZhuang）：定主结束前返回 null（还没有庄）。
   */
  Round.prototype.zhuangSeat = function () {
    if (this._zhuangSeat != null) return this._zhuangSeat;
    if (this.determineZhuang) return null;
    var d = this.dealer;
    if (typeof d !== 'number' || !isFinite(d) || d < 0 || d > 3) d = 0;
    d = Math.floor(d);
    return teamOf(d) === this.defendingTeam ? d : (d + 1) % 4;
  };

  Round.prototype.canDeclare = function (seat) {
    // 第一局：还没有「庄」，四个人都可以定主
    if (this.determineZhuang && this._zhuangSeat == null) return true;
    // 坐庄人不能定主，其余三人都可以
    return seat !== this.zhuangSeat();
  };

  // declaration: {trumpSuit, noTrump, strength, cards} 或 null（不亮/过）
  Round.prototype.declare = function (seat, declaration) {
    if (this.phase !== 'declaring') return false;
    if (!this.canDeclare(seat)) return false;
    if (declaration == null) return true; // 过
    // 新规则：定主者必须同时持有 王 / 2 / 级数牌（三者缺一不可）
    if (!declarationRequirement(this.hands[seat], this.trumpRank).ok) return false;
    // 必须比当前更强
    if (this.bestDeclaration && declaration.strength <= this.bestDeclaration.strength) return false;
    this.trumpSuit = declaration.noTrump ? null : declaration.trumpSuit;
    this.noTrump = !!declaration.noTrump;
    this.declarerSeat = seat;
    this.bestDeclaration = clone(declaration);
    this.bestDeclaration.seat = seat;
    this.emit('declare', { seat: seat, declaration: clone(declaration) });
    return true;
  };

  // 结束定主阶段 -> 底牌
  Round.prototype.endDeclaring = function () {
    if (this.phase !== 'declaring') return;

    /*
     * 第一局坐庄的选定：谁成功定主（如有改定，以改定为准），
     * **谁的对家挂「庄」**，其所在队即为坐庄方；
     * 如果无人定主，则随机选一人挂「庄」。
     */
    if (this.determineZhuang && this._zhuangSeat == null) {
      var zs = this.declarerSeat != null
        ? partnerOf(this.declarerSeat)
        : Math.floor(this.rng() * 4) % 4;
      this._zhuangSeat = zs;
      this.defendingTeam = teamOf(zs);
    }

    if (this.declarerSeat == null) {
      // 无人定主：无主(NT)；declarerSeat 保持 null（界面显示「无人」）
      this.trumpSuit = null;
      this.noTrump = true;
    }

    // 底牌是否暗置：**无人定主 → 一律暗置**；有人定主（含对方定主）→ 一定可取
    this.kittyFaceDown = this._computeKittyFaceDown();
    this.kittyPoints = this.kittyFaceDown ? sumPoints(this.kittyOriginal) : 0;
    this.phase = 'kitty';
    // 重新排序（主牌已定）
    for (var s = 0; s < 4; s++) sortHand(this.hands[s], this.ctx());
    this.emit('endDeclaring', {
      trumpSuit: this.trumpSuit,
      noTrump: this.noTrump,
      declarerSeat: this.declarerSeat,
      zhuangSeat: this.zhuangSeat(),
      defendingTeam: this.defendingTeam,
      trumpRank: this.trumpRank
    });
  };

  // 底牌始终归「坐庄人」取（与谁定主无关）
  Round.prototype.kittySeat = function () {
    return this.zhuangSeat();
  };

  // 本局坐庄人的对家（定主权限、界面展示用）
  Round.prototype.zhuangPartner = function () {
    var z = this.zhuangSeat();
    return z == null ? null : partnerOf(z);
  };

  // 取底牌（并入手牌，共 33 张）；底牌暗置时不可取
  Round.prototype.pickupKitty = function () {
    if (this.phase !== 'kitty') return false;
    if (this.kittyFaceDown) return false;
    var seat = this.kittySeat();
    this.hands[seat] = this.hands[seat].concat(this.kitty);
    this.kitty = [];
    sortHand(this.hands[seat], this.ctx());
    this.emit('kittyPickup', { seat: seat });
    return true;
  };

  /*
   * 底牌暗置：**无人定主（无主局）** → 不取、不扣，整副底牌保持暗置，
   * 直接进入出牌阶段（由坐庄人先出）。
   */
  Round.prototype.skipKitty = function () {
    if (this.phase !== 'kitty') return false;
    if (!this.kittyFaceDown) return false;
    this.discarded = [];
    this.kittyMultiplier = 1;
    this.kittyAwarded = 0;
    this.kouDi = false;
    this.beginPlaying();
    this.emit('kittySkip', {
      zhuangSeat: this.zhuangSeat(),
      partnerSeat: this.zhuangPartner(),
      kittyPoints: this.kittyPoints
    });
    return true;
  };

  // 进入出牌阶段：**坐庄人第一个出牌**
  Round.prototype.beginPlaying = function () {
    this.phase = 'playing';
    this.turn = this.zhuangSeat();
    this.leadSeat = this.turn;
    this.trickPlays = [];
    this.trickIndex = 0;
  };

  // 弃 8 张底牌（简化：任意 8 张，但手牌须保持 25）；底牌暗置时不可弃
  Round.prototype.discardKitty = function (seat, cards) {
    if (this.phase !== 'kitty') return false;
    if (this.kittyFaceDown) return false;
    if (seat !== this.kittySeat()) return false;
    if (!cards || cards.length !== 8) return false;
    if (!subsetOf(cards, this.hands[seat])) return false;
    // 移除
    cards.forEach(function (c) {
      var idx = findById(this.hands[seat], c.id);
      if (idx !== -1) this.hands[seat].splice(idx, 1);
    }, this);
    this.discarded = cards.slice();
    this.kittyPoints = sumPoints(this.discarded);
    // 底牌分只计弃掉的 8 张（原底牌已并入手牌再处理）
    sortHand(this.hands[seat], this.ctx());
    this.beginPlaying();            // 坐庄人第一个出牌
    this.emit('kittyDiscard', { seat: seat });
    return true;
  };

  // --- 出牌 ---
  Round.prototype.legalPlays = function (seat) {
    return getLegalPlays(this.hands[seat], this.trickPlays, this.ctx());
  };

  Round.prototype.play = function (seat, cards) {
    if (this.phase !== 'playing') return { ok: false, reason: 'not playing' };
    if (seat !== this.turn) return { ok: false, reason: 'not your turn' };
    if (!isLegalPlay(this.hands[seat], cards, this.trickPlays, this.ctx())) {
      return { ok: false, reason: 'illegal' };
    }
    // 从手牌移除
    cards.forEach(function (c) {
      var idx = findById(this.hands[seat], c.id);
      if (idx !== -1) this.hands[seat].splice(idx, 1);
    }, this);

    // 记录出完顺序：手牌变空即记一游
    if (this.hands[seat].length === 0 && this.order.indexOf(seat) === -1) {
      this.order.push(seat);
      this.emit('finished', { seat: seat, place: this.order.length });
    }

    var type = playType(cards, this.ctx());
    var play = { seat: seat, cards: cards.slice(), type: type };
    this.trickPlays.push(play);
    this.emit('play', { seat: seat, cards: clone(cards), type: type });

    var result = { ok: true, trickDone: false, trickWinner: null, roundDone: false };

    if (this.trickPlays.length === 4) {
      // 结算本轮
      var win = resolveTrick(this.trickPlays, this.ctx());
      var pts = trickPoints(this.trickPlays);
      var wteam = teamOf(win.seat);
      var lastPlays = this.trickPlays.slice(); // 末轮四家出牌（用于判定抠底倍数）
      this.points[wteam] += pts;
      // 记下本桌被谁赢走的分牌（牌面值，供得分明细展示）
      for (var ci = 0; ci < lastPlays.length; ci++) {
        var cc = lastPlays[ci].cards;
        for (var cj = 0; cj < cc.length; cj++) {
          if (pointValue(cc[cj]) > 0) this.captured[wteam].push(cc[cj]);
        }
      }
      this.lastTrickWinner = win.seat;
      this.emit('trickEnd', { winner: win.seat, points: pts, total: clone(this.points) });

      this.trickPlays = [];
      this.trickIndex++;
      this.leadSeat = win.seat;
      this.turn = win.seat;

      result.trickDone = true;
      result.trickWinner = win.seat;
      result.trickPoints = pts;

      if (this.order.length === 4) {
        // 底牌分计入末轮得分方；闲家赢末轮 = 抠底，倍数 = 末轮出牌张数。
        // 底牌暗置时没有底牌可抠：不按张数计、不计入（分数不入局）。
        var lastTeam = teamOf(this.lastTrickWinner);
        var kou = !this.kittyFaceDown && lastTeam !== this.defendingTeam;
        var km = kittyMultiplierForTrick(lastPlays, this.ctx());
        this.kouDi = kou;
        this.lastTrickType = km.type;
        this.kittyMultiplier = kou ? km.multiplier : 1;
        this.kittyAwarded = this.kittyFaceDown ? 0 : this.kittyPoints * this.kittyMultiplier;
        this.points[lastTeam] += this.kittyAwarded;
        // 底牌里的分牌归末轮赢家（暗置时 kittyAwarded = 0，不记）
        if (this.kittyAwarded > 0) {
          for (var ki = 0; ki < this.discarded.length; ki++) {
            if (pointValue(this.discarded[ki]) > 0) this.captured[lastTeam].push(this.discarded[ki]);
          }
        }
        this.emit('kittyScored', {
          team: lastTeam,
          points: this.kittyPoints,          // 底牌原始分
          multiplier: this.kittyMultiplier,  // 倍数
          awarded: this.kittyAwarded,        // 实际计入
          kouDi: kou,                        // 是否抠底
          type: this.lastTrickType           // 末轮最大牌型
        });
        result.kittyMultiplier = this.kittyMultiplier;
        result.kittyAwarded = this.kittyAwarded;
        result.kouDi = kou;
        this.phase = 'scoring';
        result.roundDone = true;
        result.order = this.order.slice();
        result.points = clone(this.points);
      }
    } else {
      this.turn = (this.turn + 1) % 4;
    }
    return result;
  };

  // --- 结算 ---
  Round.prototype.scoringResult = function (teamLevels) {
    var result = {
      defendingTeam: this.defendingTeam,
      points: clone(this.points),
      order: this.order.slice(),
      kittyPoints: this.kittyPoints,
      kittyMultiplier: this.kittyMultiplier,
      kittyAwarded: this.kittyAwarded,
      kouDi: this.kouDi,
      lastTrickType: this.lastTrickType
    };
    var adv = advanceRound(teamLevels, result);
    adv.kittyMultiplier = this.kittyMultiplier;
    adv.kittyAwarded = this.kittyAwarded;
    adv.kouDi = this.kouDi;
    return adv;
  };

  return {
    SUITS: SUITS,
    SUIT_SYMBOL: SUIT_SYMBOL,
    SUIT_NAME: SUIT_NAME,
    SUIT_COLOR: SUIT_COLOR,
    NATURAL_RANKS: NATURAL_RANKS,
    ORDER_RANKS: ORDER_RANKS,
    RANK_LABEL: RANK_LABEL,
    TRUMP: TRUMP,
    MIN_LEVEL: MIN_LEVEL,
    MAX_LEVEL: MAX_LEVEL,
    TOTAL_POINTS: TOTAL_POINTS,
    POINT_THRESHOLD: POINT_THRESHOLD,
    TEAMS: TEAMS,
    rankLabel: rankLabel,
    levelName: levelName,
    isJoker: isJoker,
    pointValue: pointValue,
    teamOf: teamOf,
    partnerOf: partnerOf,
    buildDeck: buildDeck,
    shuffle: shuffle,
    isLevelCard: isLevelCard,
    effectiveSuit: effectiveSuit,
    isTrump: isTrump,
    sortGroupOf: sortGroupOf,
    DEFAULT_GROUP_ORDER: DEFAULT_GROUP_ORDER,
    natRankIndex: natRankIndex,
    strength: strength,
    identical: identical,
    isPair: isPair,
    isTractor: isTractor,
    pairLadderKey: pairLadderKey,
    trumpLadder: trumpLadder,
    playType: playType,
    kittyMultiplierForTrick: kittyMultiplierForTrick,
    kittyMultiplier: kittyMultiplier,
    isValidGrouping: isValidGrouping,
    playSuit: playSuit,
    playStrength: playStrength,
    subsetOf: subsetOf,
    isLegalPlay: isLegalPlay,
    getLegalPlays: getLegalPlays,
    findPairs: findPairs,
    findTractors: findTractors,
    tractorRuns: tractorRuns,
    tractorRunsFromPairs: tractorRunsFromPairs,
    dealStyles: DEAL_STYLES,
    dealStyleInfo: dealStyleInfo,
    dealStyleScore: dealStyleScore,
    applyDealStyle: applyDealStyle,
    typeKey: typeKey,
    combinations: combinations,
    resolveTrick: resolveTrick,
    trickPoints: trickPoints,
    possibleDeclarations: possibleDeclarations,
    declarationRequirement: declarationRequirement,
    declarationScore: declarationScore,
    evaluateKeptHand: evaluateKeptHand,
    discardStrategies: discardStrategies,
    evaluatePlay: evaluatePlay,
    countUnseenBeaters: countUnseenBeaters,
    playTier: playTier,
    cardTier: cardTier,
    breaksPair: breaksPair,
    advanceRound: advanceRound,
    nextDealerSeat: nextDealerSeat,
    checkGameOver: checkGameOver,
    sortHand: sortHand,
    Round: Round
  };

  // ------------------------------------------------------------------
  // 手牌排序
  // ------------------------------------------------------------------
  function findById(arr, id) {
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return i;
    return -1;
  }

  function sumPoints(cards) {
    var p = 0;
    cards.forEach(function (c) { p += pointValue(c); });
    return p;
  }

  function sortHand(hand, ctx) {
    // 先按有效花色分组，再按强度；王最后。
    // 最后用 typeKey 收尾：强度相同的牌（各花色的非主级牌 / 非主常主2 都同强度）
    // 必须把同一对的两张钉在一起，否则会出现「成对的两张不相邻」。
    var order = { C: 0, D: 1, S: 2, H: 3, TRUMP: 4 };
    hand.sort(function (a, b) {
      var ea = effectiveSuit(a, ctx);
      var eb = effectiveSuit(b, ctx);
      if (ea !== eb) {
        var oa = order[ea] != null ? order[ea] : 99;
        var ob = order[eb] != null ? order[eb] : 99;
        return oa - ob;
      }
      return (strength(a, ctx) - strength(b, ctx)) || (typeKey(a) - typeKey(b));
    });
    return hand;
  }
});
