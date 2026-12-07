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
    var pairs = findPairs(hand, ctx);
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
   * 抠底倍数（经典规则）
   * ------------------------------------------------------------
   * 末轮（最后一圈）按“该圈中能成立的最大牌型”的张数给底牌分翻倍：
   *   单张(1张)      ×2
   *   对子(2张)      ×4
   *   2连对拖拉机    ×8
   *   3连对拖拉机    ×16
   *   4连对拖拉机    ×32 …
   * 即 2^(对数+1) = 2^(floor(张数/2)+1)。
   * 只有“闲家”（非坐庄方）赢下末轮才叫抠底、才翻倍；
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
    return { multiplier: Math.pow(2, Math.floor(n / 2) + 1), type: type };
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
   * 返回 [{trumpSuit, noTrump, strength, label, cards}]，cards = 实际用到的级牌。
   */
  function possibleDeclarations(hand, trumpRank) {
    if (!declarationRequirement(hand, trumpRank).ok) return [];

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
          cards: [lv[0]]
        });
      }
      if (lv.length >= 2) {
        opts.push({
          trumpSuit: s, noTrump: false, strength: 2,
          label: '对 ' + SUIT_SYMBOL[s] + rankLabel(trumpRank),
          cards: [lv[0], lv[1]]
        });
      }
    });

    opts.sort(function (a, b) { return a.strength - b.strength; });
    return opts;
  }

  // ------------------------------------------------------------------
  // 升级 / 计分（通用双升升级分档）
  // ------------------------------------------------------------------
  /*
   * result: {
   *   defendingTeam,            // 坐庄队
   *   points: {0:n,1:n},        // 双方得分（含底牌分，抠底翻倍后可 >200）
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
    this.order = [];            // 出完顺序
    this.lastTrickWinner = null;
    this.kittyPoints = 0;       // 底牌原始分：正常 = 弃掉的 8 张；暗置 = 整副底牌（均未进桌面）
    this.kittyMultiplier = 1;   // 抠底倍数：闲家抠底时 = 2^(最大牌型对数+1)，保底 = 1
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
        // 底牌分计入末轮得分方；闲家赢末轮 = 抠底，按最大牌型翻倍。
        // 底牌暗置时没有底牌可抠：不翻倍、不计入（分数不入局）。
        var lastTeam = teamOf(this.lastTrickWinner);
        var kou = !this.kittyFaceDown && lastTeam !== this.defendingTeam;
        var km = kittyMultiplierForTrick(lastPlays, this.ctx());
        this.kouDi = kou;
        this.lastTrickType = km.type;
        this.kittyMultiplier = kou ? km.multiplier : 1;
        this.kittyAwarded = this.kittyFaceDown ? 0 : this.kittyPoints * this.kittyMultiplier;
        this.points[lastTeam] += this.kittyAwarded;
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
    combinations: combinations,
    resolveTrick: resolveTrick,
    trickPoints: trickPoints,
    possibleDeclarations: possibleDeclarations,
    declarationRequirement: declarationRequirement,
    advanceRound: advanceRound,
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
    // 先按有效花色分组，再按强度；王最后
    var order = { C: 0, D: 1, S: 2, H: 3, TRUMP: 4 };
    hand.sort(function (a, b) {
      var ea = effectiveSuit(a, ctx);
      var eb = effectiveSuit(b, ctx);
      if (ea !== eb) {
        var oa = order[ea] != null ? order[ea] : 99;
        var ob = order[eb] != null ? order[eb] : 99;
        return oa - ob;
      }
      return strength(a, ctx) - strength(b, ctx);
    });
    return hand;
  }
});
