/*
 * 双升机器人玩家
 * ------------------------------------------------------------
 * 三档难度：easy / medium / hard
 * 纯逻辑，无 DOM 依赖。UMD。
 *
 * 机器人在三个决策点使用启发式：
 *  1) 定主 botDeclare
 *  2) 扣底牌 botDiscardKitty
 *  3) 出牌   botChoosePlay
 * 难度越高，规则越精细（记牌、保主、喂分、控分等）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./engine.js'));
  } else {
    root.ShuangShengBots = factory(root.ShuangShengEngine);
  }
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  var DIFFICULTIES = [
    { id: 'easy', name: '简单', desc: '随机出牌，较少定主' },
    { id: 'medium', name: '中等', desc: '会跟牌、会压牌、会喂分' },
    { id: 'hard', name: '困难', desc: '记牌、保主、控分、抢分' }
  ];

  function rand(n) { return Math.floor(Math.random() * n); }
  function pick(arr) { return arr[rand(arr.length)]; }

  function totalStrength(cards, ctx) {
    var s = 0;
    cards.forEach(function (c) { s += E.strength(c, ctx); });
    return s;
  }
  function totalPoints(cards) {
    var p = 0;
    cards.forEach(function (c) { p += E.pointValue(c); });
    return p;
  }
  function totalLength(cards) { return cards.length; }

  // ------------------------------------------------------------------
  // 1) 定主（资格由 E.possibleDeclarations 把关：须同时有 王/2/级数牌）
  // ------------------------------------------------------------------
  function botDeclare(hand, trumpRank, currentBest, difficulty, seat, defendingTeam) {
    var options = E.possibleDeclarations(hand, trumpRank);
    var usable = options.filter(function (o) {
      return !currentBest || o.strength > currentBest.strength;
    });
    // 不要覆盖自己队友刚才的同等/更强定主
    if (currentBest && currentBest.seat != null && E.teamOf(currentBest.seat) === E.teamOf(seat)) {
      usable = options.filter(function (o) { return o.strength > currentBest.strength; });
    }
    if (!usable.length) return null;

    if (difficulty === 'easy') {
      // 30% 概率定主，随机选
      if (Math.random() < 0.3) return pick(usable);
      return null;
    }

    if (difficulty === 'hard') {
      // 评估花色强度：级牌 + 主花色张数 + 大牌
      var best = null, bestScore = -1;
      usable.forEach(function (o) {
        var score = o.strength * 10;
        if (!o.noTrump && o.trumpSuit) {
          score += suitStrength(hand, o.trumpSuit, trumpRank);
        } else if (o.noTrump) {
          score += jokerStrength(hand) * 3;
        }
        if (score > bestScore) { bestScore = score; best = o; }
      });
      // 弱手不强行定主（除非能压过当前）
      if (bestScore < 12 && !currentBest) return null;
      return best;
    }

    // medium：选最强可亮主项
    usable.sort(function (a, b) { return b.strength - a.strength; });
    return usable[0];
  }

  function suitStrength(hand, suit, trumpRank) {
    var score = 0;
    hand.forEach(function (c) {
      if (c.joker) return;
      if (c.suit !== suit) return;
      if (c.rank === trumpRank) score += 4; // 级牌
      else if (c.rank >= 13) score += 2;    // K/A
      else if (c.rank >= 11) score += 1;    // J/Q
    });
    return score;
  }

  function jokerStrength(hand) {
    var n = 0;
    hand.forEach(function (c) { if (c.joker) n++; });
    return n;
  }

  // ------------------------------------------------------------------
  // 2) 扣底牌：选 8 张弃掉
  // ------------------------------------------------------------------
  function botDiscardKitty(hand33, ctx, difficulty) {
    // 计算每张“保留价值”，弃最低的 8 张
    var scored = hand33.map(function (c) {
      return { card: c, value: keepValue(c, ctx, hand33, difficulty) };
    });
    scored.sort(function (a, b) { return a.value - b.value; });
    return scored.slice(0, 8).map(function (x) { return x.card; });
  }

  function keepValue(card, ctx, hand, difficulty) {
    var v = E.strength(card, ctx);
    // 避免弃分牌（分会进底牌池，可能给对手末轮）
    v += E.pointValue(card) * (difficulty === 'easy' ? 3 : 8);
    // 主牌尽量保留
    if (E.isTrump(card, ctx)) v += difficulty === 'easy' ? 20 : 60;
    // 有对子伙伴的牌更值得保留（别拆对）
    if (hasPartner(card, hand)) v += difficulty === 'easy' ? 5 : 15;
    // 王绝不弃
    if (card.joker) v += 1000;
    return v;
  }

  function hasPartner(card, hand) {
    var n = 0;
    hand.forEach(function (c) { if (c !== card && E.identical(c, card)) n++; });
    return n >= 1;
  }

  // ------------------------------------------------------------------
  // 3) 出牌
  // ------------------------------------------------------------------
  // memory: { played: [Card...] } 已打出的牌（hard 记牌用）
  function botChoosePlay(hand, trickPlays, ctx, seat, difficulty, memory) {
    var legal = E.getLegalPlays(hand, trickPlays, ctx);
    if (!legal.length) return null;
    if (difficulty === 'easy') return pick(legal);

    var leading = !trickPlays || trickPlays.length === 0;

    if (leading) {
      return leadPlay(legal, hand, ctx, seat, difficulty, memory);
    }

    // 跟牌
    var partnerWinning = isPartnerWinning(trickPlays, ctx, seat);
    var iAmLast = trickPlays.length === 3;

    // 本轮已出分
    var trickPts = E.trickPoints(trickPlays);

    // ---- 队友正在赢 ----
    if (partnerWinning) {
      if (iAmLast) {
        // 最后出牌：尽量把分喂给队友，但不能把赢家让给对手
        var feed = legal.slice().sort(function (a, b) { return totalPoints(b) - totalPoints(a); });
        for (var i = 0; i < feed.length; i++) {
          if (wouldWin(feed[i], trickPlays, ctx, seat)) return feed[i]; // 自己赢也行
          if (!wouldFlipToOpponent(feed[i], trickPlays, ctx, seat)) return feed[i]; // 喂分且不丢
        }
        return cheapest(legal, ctx);
      }
      // 还不是最后：出低分/低强度，别拆主
      return cheapestSafe(legal, ctx);
    }

    // ---- 自己/对手在赢 ----
    // 试着最便宜地赢
    var winners = legal.filter(function (p) { return wouldWin(p, trickPlays, ctx, seat); });
    if (winners.length) {
      // hard：已是最后或本轮有分时才抢；否则保守
      if (difficulty === 'hard') {
        // 保主：非主轮次优先用非主赢
        winners.sort(function (a, b) { return winCost(a, ctx) - winCost(b, ctx); });
      } else {
        winners.sort(function (a, b) { return totalStrength(a, ctx) - totalStrength(b, ctx); });
      }
      var win = winners[0];
      // 若本轮无分且非最后，且赢的代价高（主），则不抢
      if (difficulty === 'hard' && !iAmLast && trickPts === 0 && winCost(win, ctx) >= 50000) {
        return cheapestSafe(legal, ctx);
      }
      return win;
    }

    // 赢不了：出最省、尽量不给分
    if (difficulty === 'hard') return cheapestSafe(legal, ctx);
    return cheapest(legal, ctx);
  }

  function winCost(cards, ctx) {
    return totalStrength(cards, ctx);
  }

  // 领出
  function leadPlay(legal, hand, ctx, seat, difficulty, memory) {
    // 只考虑单张领出，挑最省、非主、非分
    var singles = legal.filter(function (p) { return p.length === 1; });
    var pool = singles.length ? singles : legal;

    if (difficulty === 'hard') {
      // 优先领“确立赢面”的高张（对手可能没有），但简化：领低非主
      var nonTrump = pool.filter(function (p) { return !E.isTrump(p[0], ctx); });
      var base = nonTrump.length ? nonTrump : pool;
      base = base.filter(function (p) { return E.pointValue(p[0]) === 0; });
      if (!base.length) base = nonTrump.length ? nonTrump : pool;
      base.sort(function (a, b) { return E.strength(a[0], ctx) - E.strength(b[0], ctx); });
      return base[0];
    }

    // medium：领最低非主非分
    var nt = pool.filter(function (p) { return !E.isTrump(p[0], ctx) && E.pointValue(p[0]) === 0; });
    var base2 = nt.length ? nt : pool;
    base2.sort(function (a, b) { return E.strength(a[0], ctx) - E.strength(b[0], ctx); });
    return base2[0];
  }

  // 出牌后本轮赢家是否为对手（非本队）
  function wouldFlipToOpponent(cards, trickPlays, ctx, seat) {
    var trial = trickPlays.concat([{ seat: seat, cards: cards, type: E.playType(cards, ctx) }]);
    var w = E.resolveTrick(trial, ctx);
    return w && E.teamOf(w.seat) !== E.teamOf(seat);
  }

  function wouldWin(cards, trickPlays, ctx, seat) {
    var trial = trickPlays.concat([{ seat: seat, cards: cards, type: E.playType(cards, ctx) }]);
    var w = E.resolveTrick(trial, ctx);
    return w && w.seat === seat;
  }

  function isPartnerWinning(trickPlays, ctx, seat) {
    if (!trickPlays || !trickPlays.length) return false;
    var w = E.resolveTrick(trickPlays, ctx);
    return w && E.teamOf(w.seat) === E.teamOf(seat);
  }

  function currentWinnerSeat(trickPlays, ctx) {
    var w = E.resolveTrick(trickPlays, ctx);
    return w ? w.seat : null;
  }

  // 最省：强度最小，平局少给分，少拆主
  function cheapest(legal, ctx) {
    var sorted = legal.slice().sort(function (a, b) {
      var sa = totalStrength(a, ctx) + totalPoints(a) * 0.01;
      var sb = totalStrength(b, ctx) + totalPoints(b) * 0.01;
      return sa - sb;
    });
    return sorted[0];
  }

  function cheapestSafe(legal, ctx) {
    // 赢不了时：先不给分，再不拆主，再强度最小
    var sorted = legal.slice().sort(function (a, b) {
      var pa = totalPoints(a), pb = totalPoints(b);
      if (pa !== pb) return pa - pb; // 少给分
      var ta = E.isTrump(a[0], ctx) ? 1 : 0;
      var tb = E.isTrump(b[0], ctx) ? 1 : 0;
      if (ta !== tb) return ta - tb; // 不拆主
      return totalStrength(a, ctx) - totalStrength(b, ctx);
    });
    return sorted[0];
  }

  // ------------------------------------------------------------------
  // 托管策略（预设常用打法）
  // ------------------------------------------------------------------
  var AUTO_STRATEGIES = [
    { id: 'follow',  name: '跟牌省牌', desc: '能不赢就不赢，出最省的牌，不主动抢分' },
    { id: 'grab',    name: '抢分激进', desc: '尽量赢下本轮并抢走 5/10/K，领出用高张立牌' },
    { id: 'defend',  name: '避分防守', desc: '尽量不给对手送分：有分才抢，没分垫小牌' },
    { id: 'team',    name: '配合队友', desc: '队友领先时不压队友，末手把分喂给队友' },
    { id: 'control', name: '控主稳打', desc: '保留主牌控场，优先用非主牌赢，不乱用主' },
    { id: 'random',  name: '随机动手', desc: '随机出一张合法牌（娱乐）' }
  ];

  function autoStrategyName(id) {
    for (var i = 0; i < AUTO_STRATEGIES.length; i++) {
      if (AUTO_STRATEGIES[i].id === id) return AUTO_STRATEGIES[i].name;
    }
    return id;
  }

  function cheapestWin(winners, ctx) {
    winners.sort(function (a, b) { return winCost(a, ctx) - winCost(b, ctx); });
    return winners[0];
  }

  // 末手喂分：出分最多、且不会把赢家翻给对手的一组
  function feedPartnerPlay(legal, trickPlays, ctx, seat) {
    var feed = legal.slice().sort(function (a, b) { return totalPoints(b) - totalPoints(a); });
    for (var i = 0; i < feed.length; i++) {
      if (!wouldFlipToOpponent(feed[i], trickPlays, ctx, seat)) return feed[i];
    }
    return null;
  }

  // 领出
  function autoLead(strategy, legal, hand, ctx, seat) {
    var singles = legal.filter(function (p) { return p.length === 1; });
    var pool = singles.length ? singles : legal;
    var noTrump = pool.filter(function (p) { return !E.isTrump(p[0], ctx); });
    var quiet = pool.filter(function (p) { return !E.isTrump(p[0], ctx) && E.pointValue(p[0]) === 0; });

    if (strategy === 'grab') {
      // 抢分：用非主高张先立牌（确立赢面），实在没有则出最高
      var hi = (noTrump.length ? noTrump : pool).slice();
      hi.sort(function (a, b) { return E.strength(b[0], ctx) - E.strength(a[0], ctx); });
      return hi[0];
    }
    // 其余：领低、非主、非分
    var base = (quiet.length ? quiet : (noTrump.length ? noTrump : pool)).slice();
    base.sort(function (a, b) { return E.strength(a[0], ctx) - E.strength(b[0], ctx); });
    return base[0];
  }

  // strategy: 见 AUTO_STRATEGIES
  function autoChoosePlay(strategy, hand, trickPlays, ctx, seat, memory) {
    var legal = E.getLegalPlays(hand, trickPlays, ctx);
    if (!legal.length) return null;
    if (strategy === 'random') return pick(legal);

    var leading = !trickPlays || trickPlays.length === 0;
    if (leading) return autoLead(strategy, legal, hand, ctx, seat);

    var partnerWinning = isPartnerWinning(trickPlays, ctx, seat);
    var iAmLast = trickPlays.length === 3;
    var trickPts = E.trickPoints(trickPlays);
    var winners = legal.filter(function (p) { return wouldWin(p, trickPlays, ctx, seat); });

    // ---- 队友在赢：所有策略都不压队友 ----
    if (partnerWinning) {
      if (iAmLast && strategy !== 'follow') {
        var fed = feedPartnerPlay(legal, trickPlays, ctx, seat);
        if (fed) return fed;
      }
      return cheapestSafe(legal, ctx);
    }

    // ---- 对手/自己在赢 ----
    switch (strategy) {
      case 'grab':
        // 只要能赢就赢（用最便宜的赢法）
        if (winners.length) return cheapestWin(winners, ctx);
        return cheapestSafe(legal, ctx);

      case 'defend':
        // 有分可收、或自己是末手时才抢；否则少给分
        if (winners.length && (iAmLast || trickPts > 0)) return cheapestWin(winners, ctx);
        return cheapestSafe(legal, ctx);

      case 'team':
        if (winners.length) return cheapestWin(winners, ctx);
        return cheapestSafe(legal, ctx);

      case 'control': {
        // 优先用非主牌赢，保住主牌
        var ntWin = winners.filter(function (p) { return !E.isTrump(p[0], ctx); });
        if (ntWin.length && (iAmLast || trickPts > 0)) return cheapestWin(ntWin, ctx);
        if (winners.length && (iAmLast || trickPts > 0)) return cheapestWin(winners, ctx);
        return cheapestSafe(legal, ctx);
      }

      case 'follow':
      default:
        // 能不赢就不赢；除非末手、或本轮有分且不用主去抢
        if (winners.length && (iAmLast || trickPts > 0)) {
          var w = cheapestWin(winners, ctx);
          if (iAmLast || winCost(w, ctx) < 50000) return w;
        }
        return cheapestSafe(legal, ctx);
    }
  }

  return {
    DIFFICULTIES: DIFFICULTIES,
    AUTO_STRATEGIES: AUTO_STRATEGIES,
    autoStrategyName: autoStrategyName,
    botDeclare: botDeclare,
    botDiscardKitty: botDiscardKitty,
    botChoosePlay: botChoosePlay,
    autoChoosePlay: autoChoosePlay,
    // 暴露内部用于测试
    _internals: { wouldWin: wouldWin, isPartnerWinning: isPartnerWinning, currentWinnerSeat: currentWinnerSeat }
  };
});
