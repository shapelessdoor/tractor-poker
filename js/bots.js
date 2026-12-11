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
  //    再由「定主评估」E.declarationScore 打分：**评分够高才定主**。
  // ------------------------------------------------------------------
  /*
   * 定主评分门槛（与引擎 verdict 同一套刻度 0~100）：
   *   约 45 分以下 = 手牌定主不利于本方 → 不定主
   *   50 分 ≈ 有资格的手牌里前一半
   *   easy 仍保留「随机亮主」的脾气，只是也要够 45 分。
   */
  var DECLARE_GATE = { easy: 45, medium: 50, hard: 50 };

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

    // --- 定主评估：给每个可用组合打分，取最高分 ---
    var scored = usable.map(function (o) {
      return { o: o, sc: E.declarationScore(hand, trumpRank, o).score };
    }).sort(function (a, b) { return b.sc - a.sc; });
    var top = scored[0];

    var gate = DECLARE_GATE[difficulty] != null ? DECLARE_GATE[difficulty] : 50;
    // 评分低 = 手牌定主不利于本方获胜 → 不定主
    if (top.sc < gate) return null;

    if (difficulty === 'easy') {
      // 简单机器人：够分也只有 30% 概率亮主，且随机挑一个
      if (Math.random() < 0.3) return pick(scored).o;
      return null;
    }

    // 中等 / 困难：选评分最高的可用组合（评分里已含「形式二 +6」的锁主加成）
    return top.o;
  }

  // ------------------------------------------------------------------
  // 2) 扣底牌：选 8 张弃掉
  //    直接复用引擎的「扣牌评估」E.discardStrategies —— 四种策略各自针对
  //    这手具体牌打分并估算胜率，机器人按难度挑一种执行：
  //      easy   从「接近最高分」的策略里随机挑一种（保留一点脾气）
  //      medium/hard 一律取评分最高的策略
  // ------------------------------------------------------------------
  function botDiscardKitty(hand33, ctx, difficulty) {
    var strats = E.discardStrategies(hand33, ctx);
    if (!strats.length) return (hand33 || []).slice(0, 8);

    var best = 0;
    for (var i = 1; i < strats.length; i++) {
      if (strats[i].score > strats[best].score) best = i;
    }
    if (difficulty === 'easy') {
      // 简单机器人：只在「与最高分相差 3 分以内」的策略里随机挑
      var near = [];
      strats.forEach(function (s, idx) {
        if (s.score >= strats[best].score - 3) near.push(idx);
      });
      return strats[near[rand(near.length)]].discard;
    }
    return strats[best].discard;
  }

  // ------------------------------------------------------------------
  // 3) 出牌：出牌评估 playStrategies + 按难度挑一个
  // ------------------------------------------------------------------
  /*
   * 出牌评估（**四位玩家共用**，含三个机器人）：
   * 针对「当前这一轮 + 这一手牌」，让每个托管策略各自提出一手候选牌，
   * 再由 E.evaluatePlay 统一打分 → 评分(0~100) + 胜率估计(25~85%)。
   *
   *   opts.legal  复用已经算好的合法出牌
   *   opts.memory 记牌记录 —— **只有真人玩家与困难机器人会传**
   *
   * 同一手牌必然得到同一个评分，所以给出相同出法的策略可以合并展示；
   * 但只要还有 ≥3 种合法出法，这里**保证至少给出 3 种不同出法**
   * （重复的那个策略改从「还没被选走的牌」里挑自己次优的一手，
   *   被保留下来的那一手永远不会丢 → 最高分不会因此变差）。
   */
  function playKey(play) {
    return play.map(function (c) { return c.id; }).sort().join('|');
  }

  function playStrategies(hand, trickPlays, ctx, seat, opts) {
    opts = opts || {};
    var legal = opts.legal || E.getLegalPlays(hand, trickPlays, ctx);
    if (!legal.length) return [];
    var memory = opts.memory || null;
    var info = { hand: hand, trickPlays: trickPlays, seat: seat, memory: memory };

    function entry(s, play) {
      var ev = E.evaluatePlay(play, ctx, info);
      return {
        id: s.id, name: s.name, desc: s.desc,
        play: play, key: playKey(play),
        score: ev.score, winRate: ev.winRate, features: ev.features
      };
    }

    var out = [];
    for (var i = 0; i < AUTO_STRATEGIES.length; i++) {
      var s = AUTO_STRATEGIES[i];
      out.push(entry(s, pickCandidate(s.id, legal, hand, trickPlays, ctx, seat, memory) || legal[0]));
    }

    // 多样性下限：至少 min(3, **不同**合法出法数) 种不同出法
    // （引擎给出的 legal 里可能有同一种出法的重复条目，所以要按「去重后的种数」算）
    var legalKinds = {};
    legal.forEach(function (p) { legalKinds[playKey(p)] = 1; });
    var need = Math.min(3, Object.keys(legalKinds).length);
    var guard = 0;
    while (guard++ < 8) {
      var counts = {};
      out.forEach(function (o) { counts[o.key] = (counts[o.key] || 0) + 1; });
      if (Object.keys(counts).length >= need) break;
      var idx = -1;
      for (var k = out.length - 1; k >= 0; k--) {
        if (counts[out[k].key] > 1) { idx = k; break; } // 从后面的策略开始让位
      }
      if (idx < 0) break;
      var taken = {};
      out.forEach(function (o, j) { if (j !== idx) taken[o.key] = 1; });
      var pool = legal.filter(function (p) { return !taken[playKey(p)]; });
      if (!pool.length) break;
      var alt = pickCandidate(AUTO_STRATEGIES[idx].id, pool, hand, trickPlays, ctx, seat, memory);
      if (!alt) break;
      out[idx] = entry(AUTO_STRATEGIES[idx], alt);
    }
    return out;
  }

  // 评分最高的那一手（供「推荐出牌」与机器人共用）
  function bestStrategy(strats) {
    if (!strats || !strats.length) return null;
    var best = 0;
    for (var i = 1; i < strats.length; i++) if (strats[i].score > strats[best].score) best = i;
    return strats[best];
  }

  /*
   * 记牌器分析的开放范围：**只有真人玩家与困难机器人**。
   * 真人由 app 直接把 G.memory 传进 playStrategies；机器人在这里按难度过滤。
   */
  function memoryFor(difficulty, memory) {
    return difficulty === 'hard' ? (memory || null) : null;
  }

  /*
   * 机器人出牌：**全部走同一套出牌评估**
   *   easy    在 6 个策略候选里随机挑一个（保留脾气，不用记牌）
   *   medium  取评分最高的策略（**不用**记牌器）
   *   hard    取评分最高的策略 + **记牌器分析**
   */
  function botChoosePlay(hand, trickPlays, ctx, seat, difficulty, memory) {
    var strats = playStrategies(hand, trickPlays, ctx, seat, {
      memory: memoryFor(difficulty, memory)
    });
    if (!strats.length) return null;
    if (difficulty === 'easy') return pick(strats).play;
    var best = bestStrategy(strats);
    return best ? best.play : null;
  }

  function winCost(cards, ctx) {
    return totalStrength(cards, ctx);
  }

  // 跟牌省牌用：先不动主，再看分量（含分牌加权），最后才看强度
  function cheapestByTier(legal, ctx) {
    var sorted = legal.slice().sort(function (a, b) {
      var ta = E.isTrump(a[0], ctx) ? 1 : 0;
      var tb = E.isTrump(b[0], ctx) ? 1 : 0;
      if (ta !== tb) return ta - tb;              // 先不动主
      var ka = E.playTier(a, ctx) + totalPoints(a) * 0.05;
      var kb = E.playTier(b, ctx) + totalPoints(b) * 0.05;
      if (ka !== kb) return ka - kb;              // 再看分量（分牌略加权）
      return totalStrength(a, ctx) - totalStrength(b, ctx);
    });
    return sorted[0];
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

  // 保主：能不垫主就不垫主
  function cheapestSafeNoTrump(legal, ctx) {
    var nt = legal.filter(function (p) { return !E.isTrump(p[0], ctx); });
    return cheapestSafe(nt.length ? nt : legal, ctx);
  }

  /*
   * 按「垫哪一门副牌」挑一张垫牌：
   *   prefer='long'  垫最长副牌（把长套垫短，便于后面立牌抢分）
   *   prefer='short' 走最短副牌门（短门先走，别留着被对手连收）
   *   keepPairs      尽量不拆对
   * 分量键 = 分量 + 分牌加权，避免把 5/10/K 白送出去。
   */
  function dumpFromSuit(legal, hand, ctx, prefer, keepPairs) {
    var side = legal.filter(function (p) { return !E.isTrump(p[0], ctx); });
    if (!side.length) return null;
    var lens = {};
    hand.forEach(function (c) {
      if (E.isTrump(c, ctx)) return;
      var s = E.effectiveSuit(c, ctx);
      lens[s] = (lens[s] || 0) + 1;
    });
    var target = null;
    Object.keys(lens).forEach(function (s) {
      if (target === null) target = s;
      else if (prefer === 'long' ? lens[s] > lens[target] : lens[s] < lens[target]) target = s;
    });
    var inSuit = side.filter(function (p) { return E.effectiveSuit(p[0], ctx) === target; });
    var pool = inSuit.length ? inSuit : side;
    if (keepPairs) {
      var noBreak = pool.filter(function (p) { return !E.breaksPair(p, hand); });
      if (noBreak.length) pool = noBreak;
    }
    pool.sort(function (a, b) {
      var ka = E.playTier(a, ctx) + totalPoints(a) * 0.05;
      var kb = E.playTier(b, ctx) + totalPoints(b) * 0.05;
      if (ka !== kb) return ka - kb;
      return totalStrength(a, ctx) - totalStrength(b, ctx);
    });
    return pool[0];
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

  // 某个托管策略在当前局面下会出的那一手（六个策略共用的候选生成器）
  function pickCandidate(strategy, legal, hand, trickPlays, ctx, seat, memory) {
    if (!legal || !legal.length) return null;
    if (strategy === 'random') return pick(legal);

    var leading = !trickPlays || trickPlays.length === 0;
    if (leading) return autoLead(strategy, legal, hand, ctx, seat);

    var partnerWinning = isPartnerWinning(trickPlays, ctx, seat);
    var iAmLast = trickPlays.length === 3;
    var trickPts = E.trickPoints(trickPlays);
    var winners = legal.filter(function (p) { return wouldWin(p, trickPlays, ctx, seat); });
    var grabby = iAmLast || trickPts > 0;   // 末手、或本轮有分，才值得抢

    // ---- 队友在赢：不压队友（抢分激进例外）----
    if (partnerWinning) {
      if (iAmLast && strategy !== 'follow') {
        var fed = feedPartnerPlay(legal, trickPlays, ctx, seat);
        if (fed) return fed;
      }
      switch (strategy) {
        case 'grab':
          if (winners.length) return cheapestWin(winners, ctx);
          return dumpFromSuit(legal, hand, ctx, 'long', false) || cheapestSafe(legal, ctx);
        case 'follow':
          return cheapestByTier(legal, ctx);
        case 'control':
          return cheapestSafeNoTrump(legal, ctx);
        default:
          return cheapestSafe(legal, ctx);
      }
    }

    // ---- 对手在赢 ----
    switch (strategy) {
      case 'grab':
        // 抢分激进：能赢就赢；赢不了就垫最长副牌，把长套垫短便于后面立牌抢分
        if (winners.length) return cheapestWin(winners, ctx);
        return dumpFromSuit(legal, hand, ctx, 'long', false) || cheapestSafe(legal, ctx);

      case 'defend':
        // 避分防守：有分可收、或自己是末手时才抢；否则垫**不带分**的牌
        if (winners.length && grabby) return cheapestWin(winners, ctx);
        return cheapestSafe(legal, ctx);

      case 'team': {
        // 配合队友：能赢时尽量不拆对；赢不了就走最短副牌门，且不拆对
        if (winners.length && grabby) {
          var noBreak = winners.filter(function (p) { return !E.breaksPair(p, hand); });
          return cheapestWin(noBreak.length ? noBreak : winners, ctx);
        }
        return dumpFromSuit(legal, hand, ctx, 'short', true) || cheapestSafe(legal, ctx);
      }

      case 'control': {
        // 控主稳打：优先用非主牌赢；只有本轮有分时才肯动主；否则保主垫副
        var ntWin = winners.filter(function (p) { return !E.isTrump(p[0], ctx); });
        if (ntWin.length && grabby) return cheapestWin(ntWin, ctx);
        if (winners.length && trickPts > 0) return cheapestWin(winners, ctx);
        return cheapestSafeNoTrump(legal, ctx);
      }

      case 'follow':
      default:
        // 能不赢就不赢；除非末手、或不用主就能抢下本轮有分的牌
        if (winners.length && grabby) {
          var w = cheapestWin(winners, ctx);
          if (iAmLast || winCost(w, ctx) < 50000) return w;
        }
        // 跟牌省牌：垫**分量最小**的（省牌优先于避分）
        return cheapestByTier(legal, ctx);
    }
  }

  /*
   * 领出：六个策略各有明确偏好，**对子与拖拉机都在候选之内**
   *   follow  跟牌省牌  领全局最低的非主非分单张
   *   grab    抢分激进  非主高张立牌；没有就领最大的拖拉机 / 对子强攻
   *   defend  避分防守  绝不领分，先走最短副牌门里的最低单张
   *   team    配合队友  优先领对子（让队友有机会上手 / 毙牌）
   *   control 控主稳打  主多时领主消耗对手主，否则把最长副牌垫短
   *   random  随机动手  在 pickCandidate 里直接随机
   */
  function autoLead(strategy, legal, hand, ctx, seat) {
    var singles = [], pairs = [], tractors = [];
    legal.forEach(function (p) {
      if (p.length === 1) singles.push(p);
      else if (p.length === 2) pairs.push(p);
      else tractors.push(p);
    });
    var noTrumpSingles = singles.filter(function (p) { return !E.isTrump(p[0], ctx); });
    var quietSingles = noTrumpSingles.filter(function (p) { return E.pointValue(p[0]) === 0; });
    var sidePairs = pairs.filter(function (p) { return !E.isTrump(p[0], ctx); });

    function lowest(list) {
      if (!list.length) return null;
      return list.slice().sort(function (x, y) {
        return E.strength(x[0], ctx) - E.strength(y[0], ctx);
      })[0];
    }
    function highest(list) {
      if (!list.length) return null;
      return list.slice().sort(function (x, y) {
        return E.strength(y[0], ctx) - E.strength(x[0], ctx);
      })[0];
    }
    function fallback() {
      return lowest(quietSingles) || lowest(noTrumpSingles) || lowest(singles) || legal[0];
    }

    switch (strategy) {
      case 'grab': {
        // 抢分激进：先用非主高张（K/A）立牌确立赢面，没有就领最大的拖拉机/对子强攻
        var hi = highest(noTrumpSingles);
        if (hi && E.strength(hi[0], ctx) >= 9) return hi;
        var big = highest(tractors) || highest(pairs);
        if (big) return big;
        return hi || fallback();
      }

      case 'defend': {
        // 避分防守：绝不领分；先走「最短的副牌门」里的最低非分单张
        if (!quietSingles.length) return fallback();
        var lens = {};
        hand.forEach(function (c) {
          if (E.isTrump(c, ctx)) return;
          var s = E.effectiveSuit(c, ctx);
          lens[s] = (lens[s] || 0) + 1;
        });
        var best = null;
        quietSingles.forEach(function (p) {
          var s = E.effectiveSuit(p[0], ctx);
          var ls = lens[s] || 0;
          if (!best || ls < (lens[best.s] || 0) ||
            (ls === (lens[best.s] || 0) && E.strength(p[0], ctx) < E.strength(best.p[0], ctx))) {
            best = { s: s, p: p };
          }
        });
        return best ? best.p : fallback();
      }

      case 'team':
        // 配合队友：优先领**对子**（让队友有机会上手 / 毙牌），否则领低非主非分
        return lowest(sidePairs) || lowest(quietSingles) || lowest(pairs) || fallback();

      case 'control': {
        // 控主稳打：主多时领主消耗对手主（有主对就领主对），否则把最长副牌垫短
        var trumpN = 0;
        hand.forEach(function (c) { if (E.isTrump(c, ctx)) trumpN++; });
        if (trumpN >= 6) {
          var tp = legal.filter(function (p) {
            return (p.length === 1 || p.length === 2) && E.isTrump(p[0], ctx);
          });
          if (tp.length) {
            return tp.slice().sort(function (x, y) {
              if (x.length !== y.length) return y.length - x.length; // 对子优先
              return E.strength(x[0], ctx) - E.strength(y[0], ctx);
            })[0];
          }
        }
        var sideLens = {};
        hand.forEach(function (c) {
          if (E.isTrump(c, ctx)) return;
          var s = E.effectiveSuit(c, ctx);
          sideLens[s] = (sideLens[s] || 0) + 1;
        });
        var longest = null;
        Object.keys(sideLens).forEach(function (s) {
          if (longest === null || sideLens[s] > sideLens[longest]) longest = s;
        });
        var inLongest = quietSingles.filter(function (p) {
          return E.effectiveSuit(p[0], ctx) === longest;
        });
        return lowest(inLongest) || lowest(quietSingles) || fallback();
      }

      case 'follow':
      default:
        // 跟牌省牌：领全局最低的非主非分单张
        return lowest(quietSingles) || lowest(noTrumpSingles) || lowest(singles) || legal[0];
    }
  }

  // strategy: 见 AUTO_STRATEGIES（与出牌评估 playStrategies 共用同一套候选生成）
  function autoChoosePlay(strategy, hand, trickPlays, ctx, seat, memory) {
    var legal = E.getLegalPlays(hand, trickPlays, ctx);
    if (!legal.length) return null;
    return pickCandidate(strategy, legal, hand, trickPlays, ctx, seat, memory) || legal[0];
  }

  return {
    DIFFICULTIES: DIFFICULTIES,
    AUTO_STRATEGIES: AUTO_STRATEGIES,
    autoStrategyName: autoStrategyName,
    botDeclare: botDeclare,
    botDiscardKitty: botDiscardKitty,
    botChoosePlay: botChoosePlay,
    autoChoosePlay: autoChoosePlay,
    playStrategies: playStrategies,
    bestStrategy: bestStrategy,
    pickCandidate: pickCandidate,
    memoryFor: memoryFor,
    // 暴露内部用于测试
    _internals: { wouldWin: wouldWin, isPartnerWinning: isPartnerWinning, currentWinnerSeat: currentWinnerSeat }
  };
});
