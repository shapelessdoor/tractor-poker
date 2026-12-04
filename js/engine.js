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
 *  - 亮主：仅坐庄队成员可亮主，用级牌亮主花色，或用王亮“无主”(NT)（2 不参与亮主）。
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

  // 拖拉机：偶数>=4，全部配成对，同一有效花色，对子按点数相邻（去掉级牌），
  // 不含王、不含级牌对、同花色内相邻。（简化规则）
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
      var other = pool.splice(idx, 1)[0];
      pairs.push(c);
      // 王/级牌/常主2 对不能进拖拉机
      if (c.joker || c.rank === 2 || isLevelCard(c, ctx.trumpRank)) return false;
    }
    // 同一有效花色
    var eff = effectiveSuit(pairs[0], ctx);
    for (var k = 0; k < pairs.length; k++) {
      if (effectiveSuit(pairs[k], ctx) !== eff) return false;
      if (pairs[k].joker || pairs[k].rank === 2 || isLevelCard(pairs[k], ctx.trumpRank)) return false;
    }
    // 花色内相邻（去掉级牌后的自然序）
    // 对于主牌有效花色，主花色普通牌与级牌分离；级牌已排除。
    var keys = pairs.map(function (c) { return c.rank; });
    keys.sort(function (a, b) { return a - b; });
    for (var m = 1; m < keys.length; m++) {
      // 相邻性基于“去掉级牌后”的序
      var prevIdx = natRankIndex(keys[m - 1], ctx.trumpRank);
      var curIdx = natRankIndex(keys[m], ctx.trumpRank);
      if (curIdx - prevIdx !== 1) return false;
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

  // 找出手牌中所有拖拉机（含子区间）
  function findTractors(hand, ctx) {
    var pairs = findPairs(hand, ctx);
    // 按有效花色分组
    var bySuit = {};
    pairs.forEach(function (p) {
      if (p[0].joker || p[0].rank === 2 || isLevelCard(p[0], ctx.trumpRank)) return;
      var eff = effectiveSuit(p[0], ctx);
      (bySuit[eff] = bySuit[eff] || []).push(p);
    });
    var tractors = [];
    Object.keys(bySuit).forEach(function (eff) {
      var list = bySuit[eff].slice().sort(function (a, b) { return a[0].rank - b[0].rank; });
      // 去掉级牌后的自然序相邻
      var runs = [];
      var cur = [];
      for (var i = 0; i < list.length; i++) {
        if (cur.length === 0) { cur.push(list[i]); continue; }
        var prevIdx = natRankIndex(cur[cur.length - 1][0].rank, ctx.trumpRank);
        var curIdx = natRankIndex(list[i][0].rank, ctx.trumpRank);
        if (curIdx - prevIdx === 1) { cur.push(list[i]); }
        else { runs.push(cur); cur = [list[i]]; }
      }
      if (cur.length) runs.push(cur);
      runs.forEach(function (run) {
        if (run.length >= 2) {
          // 所有长度>=2 的子连对
          for (var len = 2; len <= run.length; len++) {
            for (var start = 0; start + len <= run.length; start++) {
              var cards = [];
              for (var t = start; t < start + len; t++) {
                cards.push(run[t][0], run[t][1]);
              }
              tractors.push(cards);
            }
          }
        }
      });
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

  // ------------------------------------------------------------------
  // 亮主
  // ------------------------------------------------------------------
  // 返回玩家当前可做的亮主选项 [{trumpSuit, noTrump, strength, label}]
  function possibleDeclarations(hand, trumpRank) {
    var opts = [];
    var levelBySuit = { S: 0, H: 0, D: 0, C: 0 };
    var smallJoker = 0, bigJoker = 0;
    hand.forEach(function (c) {
      if (c.joker === 'SJ') smallJoker++;
      else if (c.joker === 'BJ') bigJoker++;
      else if (c.rank === trumpRank) levelBySuit[c.suit]++;
    });

    SUITS.forEach(function (s) {
      if (levelBySuit[s] >= 1) {
        opts.push({
          trumpSuit: s, noTrump: false, strength: 1,
          label: '亮 ' + SUIT_SYMBOL[s] + rankLabel(trumpRank)
        });
      }
      if (levelBySuit[s] >= 2) {
        opts.push({
          trumpSuit: s, noTrump: false, strength: 2,
          label: '亮对 ' + SUIT_SYMBOL[s] + rankLabel(trumpRank)
        });
      }
    });
    if (smallJoker >= 1) opts.push({ trumpSuit: null, noTrump: true, strength: 3, label: '小王·无主' });
    if (smallJoker >= 2) opts.push({ trumpSuit: null, noTrump: true, strength: 4, label: '对小王·无主' });
    if (bigJoker >= 1) opts.push({ trumpSuit: null, noTrump: true, strength: 5, label: '大王·无主' });
    if (bigJoker >= 2) opts.push({ trumpSuit: null, noTrump: true, strength: 6, label: '对大王·无主' });

    opts.sort(function (a, b) { return a.strength - b.strength; });
    return opts;
  }

  // ------------------------------------------------------------------
  // 升级 / 计分（简化的双升升级规则）
  // ------------------------------------------------------------------
  /*
   * result: {
   *   defendingTeam,            // 坐庄队
   *   points: {0:n,1:n},        // 双方得分（含底牌分）
   *   order: [seat,seat,seat,seat] // 出完牌顺序（头游->末游）
   * }
   * 返回 {winnerTeam, advance, levels:{0,1}, details}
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
      else if (opp === 0) { advance = 3; reason = '闲家零分'; }
      else if (opp < 40) { advance = 2; reason = '闲家得分<40'; }
      else { advance = 1; reason = '闲家得分<80'; }
    } else {
      // 闲家夺庄
      winnerTeam = O;
      if (hasDoubleTop(O)) { advance = 3; reason = '闲家双上'; }
      else if (opp >= 160) { advance = 2; reason = '闲家大胜'; }
      else { advance = 1; reason = '闲家夺庄'; }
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
    this.defendingTeam = opts.defendingTeam != null ? opts.defendingTeam : 0;
    this.trumpRank = opts.trumpRank != null
      ? opts.trumpRank
      : MIN_LEVEL; // 通常 = 坐庄队级牌（级数从 3 起）
    this.dealer = opts.dealer != null ? opts.dealer : 0;
    this.rng = opts.rng || Math.random;

    this.trumpSuit = null;      // null = 无主(NT)
    this.noTrump = true;
    this.declarerSeat = null;   // 亮主者；null=无人亮主
    this.bestDeclaration = null;

    this.hands = [[], [], [], []];
    this.kitty = [];            // 底牌 8 张
    this.kittyOriginal = [];
    this.discarded = [];        // 坐庄方弃掉的 8 张
    this.phase = 'dealing';

    this.trickPlays = [];       // 当前轮
    this.trickIndex = 0;        // 第几轮（0-based）
    this.leadSeat = null;
    this.turn = null;
    this.points = { 0: 0, 1: 0 };
    this.order = [];            // 出完顺序
    this.lastTrickWinner = null;
    this.kittyPoints = 0;
    this.events = [];

    this._deal();
  }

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
    this.turn = (this.dealer + 1) % 4;
    this.leadSeat = this.turn;
    this.emit('deal', {});
  };

  Round.prototype.ctx = function () {
    return { trumpRank: this.trumpRank, trumpSuit: this.trumpSuit };
  };

  Round.prototype.emit = function (type, data) {
    this.events.push({ type: type, data: data, trickIndex: this.trickIndex });
  };

  // --- 亮主 ---
  Round.prototype.declarationOptions = function (seat) {
    return possibleDeclarations(this.hands[seat], this.trumpRank);
  };

  Round.prototype.canDeclare = function (seat) {
    // 仅坐庄队成员可亮主（简化）
    return teamOf(seat) === this.defendingTeam;
  };

  // declaration: {trumpSuit, noTrump, strength} 或 null（不亮/过）
  Round.prototype.declare = function (seat, declaration) {
    if (this.phase !== 'declaring') return false;
    if (!this.canDeclare(seat)) return false;
    if (declaration == null) return true; // 过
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

  // 结束亮主阶段 -> 底牌
  Round.prototype.endDeclaring = function () {
    if (this.phase !== 'declaring') return;
    if (this.declarerSeat == null) {
      // 无人亮主：无主(NT)，坐庄队代表取底牌
      this.trumpSuit = null;
      this.noTrump = true;
      this.declarerSeat = this.defendingTeam; // 0 或 1 号位
    }
    this.phase = 'kitty';
    // 重新排序（主牌已定）
    for (var s = 0; s < 4; s++) sortHand(this.hands[s], this.ctx());
    this.emit('endDeclaring', {
      trumpSuit: this.trumpSuit,
      noTrump: this.noTrump,
      declarerSeat: this.declarerSeat,
      defendingTeam: this.defendingTeam,
      trumpRank: this.trumpRank
    });
  };

  Round.prototype.kittySeat = function () {
    return this.declarerSeat;
  };

  // 取底牌（并入手牌，共 33 张）
  Round.prototype.pickupKitty = function () {
    if (this.phase !== 'kitty') return false;
    var seat = this.kittySeat();
    this.hands[seat] = this.hands[seat].concat(this.kitty);
    this.kitty = [];
    sortHand(this.hands[seat], this.ctx());
    this.emit('kittyPickup', { seat: seat });
    return true;
  };

  // 弃 8 张底牌（不能含... 简化：任意 8 张，但手牌须保持 25）
  Round.prototype.discardKitty = function (seat, cards) {
    if (this.phase !== 'kitty') return false;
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
    this.phase = 'playing';
    this.turn = (this.dealer + 1) % 4; // 头家先出
    this.leadSeat = this.turn;
    this.trickPlays = [];
    this.trickIndex = 0;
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
        // 最后一轮底牌分给末轮得分方
        var lastTeam = teamOf(this.lastTrickWinner);
        this.points[lastTeam] += this.kittyPoints;
        this.emit('kittyScored', { team: lastTeam, points: this.kittyPoints });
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
      order: this.order.slice()
    };
    return advanceRound(teamLevels, result);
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
    playType: playType,
    isValidGrouping: isValidGrouping,
    playSuit: playSuit,
    playStrength: playStrength,
    subsetOf: subsetOf,
    isLegalPlay: isLegalPlay,
    getLegalPlays: getLegalPlays,
    findPairs: findPairs,
    findTractors: findTractors,
    combinations: combinations,
    resolveTrick: resolveTrick,
    trickPoints: trickPoints,
    possibleDeclarations: possibleDeclarations,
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
