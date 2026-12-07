/* ============================================================
 * 双升扑克 · 应用层（无框架，纯 DOM）
 * ============================================================ */
(function () {
  'use strict';

  var E = window.ShuangShengEngine;
  var Bots = window.ShuangShengBots;

  var SEAT_NAMES = ['你', '右家', '对家', '左家'];
  var SEAT_NAMES_2P = ['玩家1', '右家', '玩家2', '左家'];
  var PLACE_NAMES = ['头游', '二游', '三游', '末游'];
  var TYPE_LABEL = { single: '单张', pair: '对子', tractor: '拖拉机' };

  // ------------------------------------------------------------------
  // 全局状态
  // ------------------------------------------------------------------
  var G = {
    difficulty: 'medium',
    partnerHuman: false,
    levels: { 0: 2, 1: 2 },
    defendingTeam: 0,
    dealer: 0,
    roundNo: 1,
    round: null,
    memory: { played: [] },
    selected: [],          // 选中的卡 id（出牌）
    selSeat: null,         // 选中卡属于哪个座位
    discardSelected: [],   // 选中的底牌 id
    pendingSeat: null,     // 当前等待输入的座位
    pendingType: null,     // 'declare' | 'kitty' | 'play'
    pendingResolve: null,
    kittySeat: null,
    history: [],           // 每局结算历史
    currentRecord: null,   // 当前局结算记录（含回顾日志）
    roundLog: [],          // 本局每一轮出牌日志
    stats: null,
    gameOver: false,
    lastTrickWinner: null,
    centerMsg: '',
    phaseName: '准备中',
    sortMode: 'suit',        // 'suit' | 'smart' | 'rank' 理牌方式
    trickDisplayMs: 2000,    // 每轮出完后展示时长（可配置）
    recentTricks: 2,         // 「前几轮出牌」默认回看几轮（0 = 全部）
    auto: { on: false, intervalMs: 1200, strategy: 'follow' }, // 自动托管
    showingTrick: false,      // 是否正在展示已完成的轮次
    lastTrick: null,          // { plays, winner, points }
    recommendText: '',
    recommendCards: null     // 推荐出牌的具体牌（用于显示牌型标签）
  };

  function freshStats() {
    return { rounds: 0, teamWins: { 0: 0, 1: 0 }, totalPoints: { 0: 0, 1: 0 }, bestAdvance: { 0: 0, 1: 0 } };
  }

  // ------------------------------------------------------------------
  // 小工具
  // ------------------------------------------------------------------
  function $(id) { return document.getElementById(id); }
  function seatName(seat) { return (G.partnerHuman ? SEAT_NAMES_2P : SEAT_NAMES)[seat]; }
  function isHuman(seat) { return seat === 0 || (G.partnerHuman && seat === 2); }
  function humanSeats() { return G.partnerHuman ? [0, 2] : [0]; }
  function teamOf(seat) { return E.teamOf(seat); }
  function myTeam() { return 0; } // 你 + 对家 = 队0
  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function toast(msg) {
    var el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 1800);
  }

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) { $(id).classList.add('hidden'); }

  // 「前几轮出牌」可选轮数：1 / 2 / 3 / 5 / 全部(0)
  var RECENT_CHOICES = [1, 2, 3, 5, 0];
  function clampRecent(v) {
    v = parseInt(v, 10);
    if (isNaN(v)) return 2;
    if (RECENT_CHOICES.indexOf(v) === -1) return 2;
    return v;
  }

  // ------------------------------------------------------------------
  // 卡牌渲染
  // ------------------------------------------------------------------
  function cardHTML(card, opts) {
    opts = opts || {};
    var ctx = opts.ctx;
    var cls = 'card';
    if (card.joker) {
      cls += ' joker ' + (card.joker === 'BJ' ? 'big' : 'small');
    } else {
      cls += E.SUIT_COLOR[card.suit] === 'red' ? ' red' : ' black';
    }
    if (opts.small) cls += ' trick-card';
    if (opts.selected) cls += ' selected';
    if (opts.illegal) cls += ' illegal';
    if (ctx && E.isTrump(card, ctx)) cls += ' is-trump';
    if (opts.group === 'pair') cls += ' is-pair grp';
    if (opts.group === 'tractor') cls += ' is-tractor grp';

    var inner;
    if (card.joker === 'BJ') {
      inner = '<span class="rank">大王</span><span class="suit">🃏</span>';
    } else if (card.joker === 'SJ') {
      inner = '<span class="rank">小王</span><span class="suit">🂿</span>';
    } else {
      var sym = E.SUIT_SYMBOL[card.suit];
      inner = '<span class="rank">' + E.rankLabel(card.rank) + '</span>' +
        '<span class="suit">' + sym + '</span>' +
        '<span class="corner">' + sym + '</span>';
    }
    if (opts.tag) inner += '<i class="grp-tag">' + opts.tag + '</i>';
    return '<div class="' + cls + '" data-card-id="' + card.id + '" data-seat="' + (opts.seat != null ? opts.seat : '') + '">' + inner + '</div>';
  }

  function backHTML(mini) { return '<div class="card-back' + (mini ? ' mini' : '') + '"></div>'; }

  // ------------------------------------------------------------------
  // 选中卡管理
  // ------------------------------------------------------------------
  function selectedCards(seat) {
    var hand = G.round.hands[seat];
    var ids = G.selected;
    return hand.filter(function (c) { return ids.indexOf(c.id) !== -1; });
  }

  function toggleCard(seat, id) {
    if (G.selSeat !== seat) { G.selSeat = seat; G.selected = []; }
    G.recommendText = ''; G.recommendCards = null;
    var i = G.selected.indexOf(id);
    if (i === -1) G.selected.push(id); else G.selected.splice(i, 1);
    render();
  }

  function clearSelection() { G.selected = []; G.selSeat = null; }

  // ------------------------------------------------------------------
  // 自动托管
  // ------------------------------------------------------------------
  function strategyLabel() {
    return Bots.autoStrategyName ? Bots.autoStrategyName(G.auto.strategy) : G.auto.strategy;
  }

  function strategyDesc() {
    var list = Bots.AUTO_STRATEGIES || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === G.auto.strategy) return list[i].desc;
    return '';
  }

  function toggleAuto() {
    G.auto.on = !G.auto.on;
    if (G.auto.on) {
      toast('已开启托管 · ' + strategyLabel() + ' · 每 ' + G.auto.intervalMs + ' 毫秒出一张');
      resumeAuto();
    } else {
      toast('已关闭托管，交还给你操作');
    }
    render();
  }

  // 打开托管时，若有正在等待玩家的人工决策，立即用托管逻辑接管
  function resumeAuto() {
    if (!G.pendingType || !G.round) return;
    var type = G.pendingType, seat = G.pendingSeat, resolve = G.pendingResolve;
    var r = G.round;

    if (type === 'declare') {
      closeModal('modalDeclare');
      G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
      var decl = Bots.botDeclare(r.hands[seat], r.trumpRank, r.bestDeclaration, G.difficulty, seat, r.defendingTeam);
      if (decl && r.declare(seat, decl)) flashDeclare(seat, decl);
      render();
      if (resolve) resolve(null);
      return;
    }

    if (type === 'kitty') {
      closeModal('modalKitty');
      G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
      G.discardSelected = [];
      var discard = Bots.botDiscardKitty(r.hands[seat], r.ctx(), G.difficulty);
      r.discardKitty(seat, discard);
      render();
      if (resolve) resolve(null);
      return;
    }

    // 出牌：解开等待，让主循环走托管分支
    cancelPending();
  }

  // 托管时的出牌选择
  function autoChoose(seat) {
    var r = G.round;
    var choice = Bots.autoChoosePlay(G.auto.strategy, r.hands[seat], r.trickPlays, r.ctx(), seat, G.memory);
    if (!choice) {
      var legal = r.legalPlays(seat);
      choice = legal.length ? legal[0] : null;
    }
    return choice;
  }

  // ------------------------------------------------------------------
  // 启动 / 重开
  // ------------------------------------------------------------------
  function init() {
    wireStatic();
    loadSettings();
    startGame();
  }

  function loadSettings() {
    try {
      var raw = localStorage.getItem('ss-settings');
      if (raw) {
        var s = JSON.parse(raw);
        if (s.difficulty) G.difficulty = s.difficulty;
        if (s.sortMode) G.sortMode = s.sortMode;
        if (typeof s.trickDisplayMs === 'number') G.trickDisplayMs = s.trickDisplayMs;
        if (typeof s.partnerHuman === 'boolean') G.partnerHuman = s.partnerHuman;
        if (typeof s.autoIntervalMs === 'number') G.auto.intervalMs = s.autoIntervalMs;
        if (s.autoStrategy) G.auto.strategy = s.autoStrategy;
        if (typeof s.recentTricks === 'number') G.recentTricks = clampRecent(s.recentTricks);
      }
    } catch (e) {}

    // 托管策略选项（唯一数据源：bots.js 的 AUTO_STRATEGIES）
    var sel = $('autoStrategy');
    if (sel && !sel.options.length) {
      (Bots.AUTO_STRATEGIES || []).forEach(function (s) {
        var o = document.createElement('option');
        o.value = s.id;
        o.textContent = s.name;
        o.title = s.desc;
        sel.appendChild(o);
      });
    }
    if (sel) sel.value = G.auto.strategy;

    $('difficulty').value = G.difficulty;
    $('sortMode').value = G.sortMode;
    $('trickDelay').value = G.trickDisplayMs;
    $('autoInterval').value = G.auto.intervalMs;
    $('partnerBot').value = G.partnerHuman ? 'human' : 'bot';
    var rn = $('recentN');
    if (rn) rn.textContent = G.recentTricks === 0 ? '全部' : G.recentTricks + ' 轮';
  }

  function persistSettings() {
    try {
      localStorage.setItem('ss-settings', JSON.stringify({
        difficulty: G.difficulty, sortMode: G.sortMode,
        trickDisplayMs: G.trickDisplayMs, partnerHuman: G.partnerHuman,
        autoIntervalMs: G.auto.intervalMs, autoStrategy: G.auto.strategy,
        recentTricks: G.recentTricks
      }));
    } catch (e) {}
  }

  function wireStatic() {
    $('difficulty').addEventListener('change', function () { G.difficulty = $('difficulty').value; persistSettings(); toast('难度：' + this.options[this.selectedIndex].text); });
    $('partnerBot').addEventListener('change', function () { G.partnerHuman = $('partnerBot').value === 'human'; persistSettings(); startGame(); });
    $('btnRestart').addEventListener('click', startGame);
    $('btnRules').addEventListener('click', function () { buildRules(); openModal('modalRules'); });
    $('btnScore').addEventListener('click', function () { buildScoreModal(); openModal('modalScore'); });
    $('btnCounter').addEventListener('click', function () { buildCounter(); openModal('modalCounter'); });
    $('chipCounter').addEventListener('click', function () { buildCounter(); openModal('modalCounter'); });
    $('chipRecent').addEventListener('click', function () { buildRecent(); openModal('modalRecent'); });
    $('btnReview').addEventListener('click', function () { if (G.currentRecord) openReplay(G.currentRecord); });
    $('btnReviewEnd').addEventListener('click', function () { if (G.currentRecord) openReplay(G.currentRecord); });
    $('btnNextRound').addEventListener('click', function () { closeModal('modalResult'); nextRound(); });
    $('btnNewGame').addEventListener('click', function () { closeModal('modalGameOver'); startGame(); });
    $('btnKittyAuto').addEventListener('click', recommendKitty);
    $('btnKittyConfirm').addEventListener('click', confirmKitty);

    // 理牌
    $('sortMode').addEventListener('change', function () {
      G.sortMode = $('sortMode').value;
      persistSettings();
      render();
    });
    $('btnSortHand').addEventListener('click', function () {
      render();
      toast('已自动理牌：' + { suit: '按花色', smart: '主牌优先', rank: '按点数' }[G.sortMode]);
    });

    // 每轮展示时长（可配置）
    $('trickDelay').addEventListener('change', function () {
      var v = parseInt($('trickDelay').value, 10);
      if (isNaN(v)) v = 2000;
      G.trickDisplayMs = Math.max(0, Math.min(10000, v));
      $('trickDelay').value = G.trickDisplayMs;
      persistSettings();
    });

    // 关闭模态
    document.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { closeModal(b.getAttribute('data-close')); });
    });

    // 自动托管
    $('btnAuto').addEventListener('click', toggleAuto);
    $('autoStrategy').addEventListener('change', function () {
      G.auto.strategy = $('autoStrategy').value;
      persistSettings();
      render();
      toast('托管策略：' + strategyLabel() + '（' + strategyDesc() + '）');
    });
    $('autoInterval').addEventListener('change', function () {
      var v = parseInt($('autoInterval').value, 10);
      if (isNaN(v)) v = 1200;
      G.auto.intervalMs = Math.max(200, Math.min(10000, v));
      $('autoInterval').value = G.auto.intervalMs;
      persistSettings();
      render();
      toast('托管出牌间隔：每 ' + G.auto.intervalMs + ' 毫秒一张');
    });

    // 卡牌点击（事件委托）
    document.body.addEventListener('click', function (ev) {
      var cardEl = ev.target.closest('[data-card-id]');
      if (!cardEl) return;
      var seatAttr = cardEl.getAttribute('data-seat');
      var cardId = cardEl.getAttribute('data-card-id');
      var kittyCtx = cardEl.closest('#kittyHand');
      if (kittyCtx) { toggleKittyCard(cardId); return; }
      if (seatAttr === '' || seatAttr == null) return;
      var seat = parseInt(seatAttr, 10);
      if (!isHuman(seat)) return;
      if (G.auto.on) return; // 托管中不接受手动选牌
      if (G.pendingType === 'play' && G.pendingSeat === seat) toggleCard(seat, cardId);
    });
  }

  function startGame() {
    cancelPending();
    closeAllModals();
    G.token = (G.token || 0) + 1;
    G.difficulty = $('difficulty').value || 'medium';
    G.levels = { 0: E.MIN_LEVEL, 1: E.MIN_LEVEL };
    G.defendingTeam = 0;
    G.dealer = 0;
    G.roundNo = 1;
    G.history = [];
    G.stats = freshStats();
    G.gameOver = false;
    startRound();
  }

  // ------------------------------------------------------------------
  // 一局流程
  // ------------------------------------------------------------------
  async function startRound() {
    var token = ++G.token;
    var trumpRank = G.levels[G.defendingTeam];
    // 第一局还没有「庄」：由定主结果选定坐庄（定主者的对家挂庄）
    G.round = new E.Round({
      defendingTeam: G.defendingTeam,
      trumpRank: trumpRank,
      dealer: G.dealer,
      determineZhuang: G.roundNo === 1
    });
    G.memory = { played: [] };
    G.roundLog = [];
    G.currentRecord = null;
    clearSelection();
    G.discardSelected = [];
    G.pendingSeat = null; G.pendingType = null; G.pendingResolve = null;
    G.lastTrickWinner = null;
    G.centerMsg = '';
    G.showingTrick = false;
    G.lastTrick = null;
    G.recommendText = ''; G.recommendCards = null;
    setPhase('定主中…');
    render();

    await declaringPhase();
    if (token !== G.token) return;
    G.round.endDeclaring();
    setPhase('扣底牌');
    render();

    await kittyPhase();
    if (token !== G.token) return;
    render();

    await playingPhase();
    if (token !== G.token) return;

    await scoringPhase();
  }

  function cancelPending() {
    if (G.pendingResolve) {
      var r = G.pendingResolve;
      G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
      try { r(null); } catch (e) {}
    }
  }

  function setPhase(name) { G.phaseName = name; }

  // --- 定主 ---
  async function declaringPhase() {
    var r = G.round;
    var order = [];
    for (var i = 1; i <= 4; i++) order.push((r.dealer + i) % 4);
    setPhase('定主');

    for (var idx = 0; idx < order.length; idx++) {
      var seat = order[idx];
      if (!r.canDeclare(seat)) continue; // 坐庄人不能定主
      if (isHuman(seat) && !G.auto.on) {
        await humanDeclare(seat);
      } else {
        // 机器人不覆盖“玩家”已做的定主（避免玩家定主被莫名改回无主/别的花色）
        var bestSeat = r.bestDeclaration && r.bestDeclaration.seat;
        var bestIsHuman = bestSeat != null && isHuman(bestSeat);
        if (!bestIsHuman) {
          var decl = Bots.botDeclare(r.hands[seat], r.trumpRank, r.bestDeclaration, G.difficulty, seat, r.defendingTeam);
          if (decl) { r.declare(seat, decl); flashDeclare(seat, decl); }
        }
        render();
        await delay(isHuman(seat) ? G.auto.intervalMs : 420);
      }
    }
  }

  function flashDeclare(seat, decl) {
    G.centerMsg = seatName(seat) + ' 定主 ' + declCardsLabel(decl);
  }

  // 「推荐定主」：从所有能压过当前定主的组合里自动挑一个最强的
  function recommendDeclare(seat) {
    var r = G.round;
    var usable = r.declarationOptions(seat).filter(function (o) {
      return !r.bestDeclaration || o.strength > r.bestDeclaration.strength;
    });
    if (!usable.length) return null;
    var botPick = Bots.botDeclare(r.hands[seat], r.trumpRank, r.bestDeclaration, 'hard', seat, r.defendingTeam);
    if (botPick) return botPick;
    usable.sort(function (a, b) { return b.strength - a.strength; });
    return usable[0];
  }

  function humanDeclare(seat) {
    return new Promise(function (resolve) {
      var r = G.round;
      // 列出**所有**可以定主的组合；压不过当前定主的置灰不可点
      var all = r.declarationOptions(seat);
      var best = r.bestDeclaration;
      var req = E.declarationRequirement(r.hands[seat], r.trumpRank);
      var body = $('declareBody');
      var zs = r.zhuangSeat();
      var html = '<p style="margin-top:0;color:var(--ink-soft)">' +
        (zs == null
          // 第一局：还没有「庄」，四人都可以定主
          ? '<b>第一局还没有「庄」，四个人都可以定主。</b>' +
            '定主结束后，<b>定主者的对家挂「庄」</b>（取底牌、第一个出牌）；无人定主则随机选一人挂庄。'
          : '本局坐庄人是 <b>' + seatName(zs) + '</b>，<b>坐庄人不能定主</b>，你可以定主。') +
        '</p>' +
        '<p style="margin-top:0;color:var(--ink-soft)">定主须<b>同时</b>持有 <b>王 / 2 / 级数牌</b> 三者 —— ' +
        '王 <b>' + req.joker + '</b> · 2 <b>' + req.two + '</b> · 级牌 <b>' + req.level + '</b>' +
        (req.ok ? '　✅ 满足' : '　❌ 缺一不可，本手不能定主') + '</p>' +
        '<p style="margin-top:0;color:var(--ink-soft)"><b>定主只有两种形式：</b>' +
        '① 王 + 2 + <b>一张</b>级数牌；② 王 + 2 + <b>同花色一对</b>级数牌。' +
        '② 可以压过 ①，一旦用 ② 定下，<b>他人无法再改</b>。</p>' +
        '<p style="margin-top:0;color:var(--ink-soft)">当前最强定主：' +
        (best ? best.label : '无') + '　·　你共有 <b>' + all.length + '</b> 种可定主组合</p>';
      html += '<div class="declare-opts">';
      if (all.length === 0) {
        html += '<span style="color:var(--ink-soft)">' +
          (req.ok ? '没有可定主的组合' : '缺少王 / 2 / 级数牌，无法定主') + '</span>';
      }
      all.forEach(function (o, i) {
        var usable = !best || o.strength > best.strength;
        html += '<button class="btn ' + (usable ? 'btn-accent' : 'btn-ghost') + '"' +
          (usable ? '' : ' disabled style="opacity:.45;cursor:not-allowed"') +
          ' data-decl="' + i + '">' + o.label +
          '<br><small>' + declCardsLabel(o) + (usable ? '' : ' · 已被压过') + '</small></button>';
      });
      html += '</div>';
      var rec = recommendDeclare(seat);
      html += '<div class="modal-foot" style="border:none;padding:0;margin-top:8px">' +
        (rec ? '<button class="btn btn-accent" id="btnRecDeclare">推荐定主：' + rec.label + '</button>' : '') +
        '<button class="btn btn-ghost" id="btnPassDeclare">不定主 / 过</button></div>';
      body.innerHTML = html;

      G.pendingType = 'declare'; G.pendingSeat = seat; G.pendingResolve = resolve;
      openModal('modalDeclare');

      body.querySelectorAll('[data-decl]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (btn.disabled) return;
          var o = all[parseInt(btn.getAttribute('data-decl'), 10)];
          if (!o) return;
          r.declare(seat, o);
          closeModal('modalDeclare');
          G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
          render(); resolve();
        });
      });
      var recBtn = $('btnRecDeclare');
      if (recBtn) recBtn.addEventListener('click', function () {
        var o = recommendDeclare(seat);
        if (!o) return;
        r.declare(seat, o);
        closeModal('modalDeclare');
        G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
        render(); resolve();
      });
      $('btnPassDeclare').addEventListener('click', function () {
        closeModal('modalDeclare');
        G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
        render(); resolve();
      });
    });
  }

  // --- 底牌 ---
  async function kittyPhase() {
    var r = G.round;
    var ks = r.kittySeat();
    G.kittySeat = ks;

    // 底牌暗置：无人定主（无主局）→ 庄家不能拿和看底牌
    if (r.kittyFaceDown) {
      G.centerMsg = '无人定主 · 底牌暗置，本局不取不扣';
      render();
      await delay(900);
      if (G.round !== r) return;
      if (!r.skipKitty()) r.beginPlaying(); // 兜底：无论如何都要进入出牌阶段
      G.centerMsg = '底牌暗置 · 共 ' + r.kittyPoints + ' 分不入局（局末翻开展示）';
      render();
      await delay(1400);
      if (G.round === r) G.centerMsg = '';
      return;
    }

    r.pickupKitty();
    render();

    if (isHuman(ks) && !G.auto.on) {
      await humanKitty(ks);
    } else {
      var discard = Bots.botDiscardKitty(r.hands[ks], r.ctx(), G.difficulty);
      r.discardKitty(ks, discard);
      if (isHuman(ks)) await delay(G.auto.intervalMs); // 托管扣底：留一点时间可看清
    }
  }

  function humanKitty(seat) {
    return new Promise(function (resolve) {
      G.pendingType = 'kitty'; G.pendingSeat = seat; G.pendingResolve = resolve;
      G.discardSelected = [];
      buildKittyModal(seat);
      openModal('modalKitty');
    });
  }

  function buildKittyModal(seat) {
    var r = G.round;
    var hand = r.hands[seat];
    var sel = G.discardSelected.length;
    $('kittyHint').textContent = '已选 ' + sel + '/8（从 ' + hand.length + ' 张中选 8 张扣下）';
    $('kittyHand').innerHTML = hand.map(function (c) {
      var chosen = G.discardSelected.indexOf(c.id) !== -1;
      return cardHTML(c, { ctx: r.ctx(), selected: chosen, seat: seat });
    }).join('');
    $('btnKittyConfirm').disabled = sel !== 8;
  }

  // 推荐扣牌：按机器人策略自动选出建议扣掉的 8 张
  function recommendKitty() {
    var r = G.round; var seat = G.pendingSeat;
    if (seat == null) return;
    var discard = Bots.botDiscardKitty(r.hands[seat], r.ctx(), G.difficulty);
    G.discardSelected = discard.map(function (c) { return c.id; });
    buildKittyModal(seat);
    $('kittyHint').textContent = '已按推荐选好 8 张，可自行调整后确认';
  }

  function toggleKittyCard(id) {
    var i = G.discardSelected.indexOf(id);
    if (i === -1) { if (G.discardSelected.length < 8) G.discardSelected.push(id); }
    else G.discardSelected.splice(i, 1);
    buildKittyModal(G.pendingSeat);
  }

  function confirmKitty() {
    var r = G.round; var seat = G.pendingSeat;
    var hand = r.hands[seat];
    var cards = hand.filter(function (c) { return G.discardSelected.indexOf(c.id) !== -1; });
    if (cards.length !== 8) return;
    var resolve = G.pendingResolve;
    r.discardKitty(seat, cards);
    closeModal('modalKitty');
    G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
    G.discardSelected = [];
    render();
    if (resolve) resolve();
  }

  // --- 出牌 ---
  async function playingPhase() {
    var r = G.round;
    var token = G.token;
    setPhase('出牌');
    while (r.phase === 'playing' && token === G.token) {
      var seat = r.turn;
      var res = null;
      if (G.auto.on && isHuman(seat)) {
        // 托管：按设定间隔自动出一张
        await delay(G.auto.intervalMs);
        if (token !== G.token) return;
        if (!G.auto.on) continue; // 期间被关闭 → 交还玩家
        res = applyPlay(seat, autoChoose(seat));
      } else if (isHuman(seat)) {
        res = await humanPlay(seat);
        if (token !== G.token) return;
      } else {
        await delay(G.auto.on ? G.auto.intervalMs : 300);
        if (token !== G.token) return;
        var play = Bots.botChoosePlay(r.hands[seat], r.trickPlays, r.ctx(), seat, G.difficulty, G.memory);
        res = applyPlay(seat, play);
      }
      // 一轮 4 家出完后，完整展示本轮出牌 N 毫秒再继续
      if (res && res.trickDone) {
        await showCompletedTrick(token);
        if (token !== G.token) return;
      }
      render();
    }
  }

  function humanPlay(seat) {
    return new Promise(function (resolve) {
      G.pendingType = 'play'; G.pendingSeat = seat; G.pendingResolve = resolve;
      G.recommendText = ''; G.recommendCards = null;
      clearSelection();
      render();
      // action bar wires buttons dynamically in renderActionbar
    });
  }

  // 人类点“出牌”
  function confirmHumanPlay() {
    var r = G.round; var seat = G.pendingSeat;
    var cards = selectedCards(seat);
    if (!E.isLegalPlay(r.hands[seat], cards, r.trickPlays, r.ctx())) { toast('这组牌不能这样出'); return; }
    var resolve = G.pendingResolve;
    var res = applyPlay(seat, cards);
    clearSelection();
    G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
    render();
    if (resolve) resolve(res);
  }

  // 执行一次出牌；返回引擎结果（含是否完成一轮）
  function applyPlay(seat, cards) {
    var r = G.round;
    if (!cards || !cards.length) return null;
    // 若这是本轮第 4 家，先快照前 3 家，便于稍后完整展示
    var completing = r.trickPlays.length === 3;
    var before = completing ? r.trickPlays.map(function (p) {
      return { seat: p.seat, cards: p.cards.slice(), type: p.type };
    }) : null;
    var type = E.playType(cards, r.ctx());
    var res = r.play(seat, cards);
    if (!res.ok) { toast('出牌失败'); return null; }
    cards.forEach(function (c) { G.memory.played.push(c); });
    if (res.trickDone) {
      G.lastTrickWinner = res.trickWinner;
      G.lastTrick = {
        plays: before.concat([{ seat: seat, cards: cards.slice(), type: type }]),
        winner: res.trickWinner,
        points: res.trickPoints,
        index: r.trickIndex
      };
      // 记录本局每一轮，供“回顾”使用
      G.roundLog.push({
        index: r.trickIndex,
        plays: G.lastTrick.plays.map(function (p) {
          return { seat: p.seat, cards: p.cards.slice(), type: p.type };
        }),
        winner: res.trickWinner,
        points: res.trickPoints,
        scoreAfter: { 0: r.points[0], 1: r.points[1] }
      });
      G.centerMsg = seatName(res.trickWinner) + ' 收本轮' + (res.trickPoints ? ' +' + res.trickPoints + ' 分' : '');
    }
    return res;
  }

  // 展示已完成的这一轮，停留 trickDisplayMs 毫秒
  function showCompletedTrick(token) {
    if (!G.lastTrick) return Promise.resolve();
    var ms = G.trickDisplayMs;
    if (!ms || ms <= 0) { G.showingTrick = false; G.lastTrick = null; return Promise.resolve(); }
    return new Promise(function (resolve) {
      G.showingTrick = true;
      G.recommendText = ''; G.recommendCards = null;
      render();
      setTimeout(function () {
        if (token !== G.token) { resolve(); return; }
        G.showingTrick = false;
        G.lastTrick = null;
        G.centerMsg = '';
        render();
        resolve();
      }, ms);
    });
  }

  // 推荐出牌：选中建议的牌并显示说明
  function hintPlay() {
    var r = G.round; var seat = G.pendingSeat;
    var legal = r.legalPlays(seat);
    if (!legal.length) return;
    var suggestion = Bots.botChoosePlay(r.hands[seat], r.trickPlays, r.ctx(), seat, G.difficulty, G.memory) || legal[0];
    G.selSeat = seat;
    G.selected = suggestion.map(function (c) { return c.id; });
    G.recommendText = describePlay(suggestion, r.ctx());
    G.recommendCards = suggestion.slice();
    render();
  }

  /*
   * 推荐出牌的牌面描述（牌型本身由 .type-tag 标签呈现）
   *   ♥2  /  ♠K♠K  /  ♠J♠J♠Q♠Q
   */
  function describePlay(cards, ctx) {
    var t = E.playType(cards, ctx);
    if (t === 'single') return cardShort(cards[0]);
    if (t === 'pair') return cardShort(cards[0]) + cardShort(cards[1]);
    if (t === 'tractor') return cards.map(cardShort).join('');
    return cards.length + ' 张';
  }

  // 选中牌的牌型标签（带颜色）
  function typeTagHTML(cards, ctx) {
    if (!cards.length) return '';
    var t = E.playType(cards, ctx);
    if (!t) return '<span class="type-tag tt-none">不成牌型</span>';
    var extra = '';
    if (t === 'pair') extra = ' ×2';
    else if (t === 'tractor') extra = ' ' + (cards.length / 2) + '连对';
    return '<span class="type-tag tt-' + t + '">' + TYPE_LABEL[t] + extra + '</span>';
  }

  function cardShort(c) {
    if (c.joker === 'BJ') return '大王';
    if (c.joker === 'SJ') return '小王';
    return E.SUIT_SYMBOL[c.suit] + E.rankLabel(c.rank);
  }

  // --- 结算 ---
  async function scoringPhase() {
    var r = G.round;
    var before = { 0: G.levels[0], 1: G.levels[1] };
    var scoring = r.scoringResult(G.levels);
    var over = E.checkGameOver(before, scoring);

    // 统计
    G.stats.rounds++;
    G.stats.teamWins[scoring.winnerTeam]++;
    G.stats.totalPoints[0] += r.points[0];
    G.stats.totalPoints[1] += r.points[1];
    if (scoring.advance > G.stats.bestAdvance[scoring.winnerTeam]) G.stats.bestAdvance[scoring.winnerTeam] = scoring.advance;

    var record = {
      round: G.roundNo,
      defendingTeam: r.defendingTeam,
      trumpSuit: r.trumpSuit,
      noTrump: r.noTrump,
      trumpRank: r.trumpRank,
      points: { 0: r.points[0], 1: r.points[1] },
      order: r.order.slice(),
      kittyPoints: r.kittyPoints,
      kittyMultiplier: r.kittyMultiplier,
      kittyAwarded: r.kittyAwarded,
      kouDi: r.kouDi,
      lastTrickType: r.lastTrickType,
      winnerTeam: scoring.winnerTeam,
      advance: scoring.advance,
      reason: scoring.reason,
      levels: { 0: scoring.levels[0], 1: scoring.levels[1] },
      declarerSeat: r.declarerSeat,
      declarerCards: declCardsLabel(r.bestDeclaration),
      zhuangSeat: r.zhuangSeat(),
      kittyFaceDown: !!r.kittyFaceDown,
      kittyOriginal: (r.kittyOriginal || []).slice(),
      kittyDiscard: r.discarded.slice(),
      log: G.roundLog.slice()
    };
    G.history.push(record);
    G.currentRecord = record;

    // 应用升级
    G.levels = scoring.levels;
    G.defendingTeam = scoring.defendingTeamNext;

    render();
    showResult(record);

    if (over.over) {
      G.gameOver = true;
      var token = G.token;
      await delay(200);
      if (token !== G.token) return;
      showGameOver(over.winnerTeam, record);
    }
  }

  function nextRound() {
    if (G.gameOver) return;
    G.roundNo++;
    // 「庄」必须落在坐庄队内：先轮转一位，若不在坐庄队则再顺延一位
    var next = (G.dealer + 1) % 4;
    if (teamOf(next) !== G.defendingTeam) next = (next + 1) % 4;
    G.dealer = next;
    startRound();
  }

  // ------------------------------------------------------------------
  // 结算 / 结束 模态
  // ------------------------------------------------------------------
  function showResult(rec) {
    $('resultTitle').textContent = '第 ' + rec.round + ' 局 · ' + (rec.winnerTeam === myTeam() ? '我方得胜 🎉' : '对方得胜');
    var orderHtml = rec.order.map(function (seat, i) {
      return '<span class="ord"><b>' + PLACE_NAMES[i] + '</b> ' + seatName(seat) +
        ' <span class="badge badge-team-' + (teamOf(seat) === myTeam() ? 'a' : 'b') + '">' + (teamOf(seat) === myTeam() ? '我方' : '对方') + '</span></span>';
    }).join('');

    // 底牌分 / 抠底翻倍 / 底牌暗置
    var kp = rec.kittyPoints || 0, mult = rec.kittyMultiplier || 1, award = rec.kittyAwarded || kp;
    var kittyLine;
    if (rec.kittyFaceDown) {
      kittyLine = '<b>暗置 · ' + kp + ' 分未计入（无人定主 · 庄家不能拿和看底牌）</b>';
    } else if (!kp) {
      kittyLine = '<b>0 · 底牌没有分</b>';
    } else if (rec.kouDi) {
      kittyLine = '<b>+' + kp + ' × ' + mult + '（' + (TYPE_LABEL[rec.lastTrickType] || '单张') + '抠底）' +
        ' = <span class="kou-di">+' + award + '</span></b>';
    } else {
      kittyLine = '<b>+' + kp + '（保底 · 不翻倍）</b>';
    }

    // 局末展示本局底牌
    var kittyCards = (rec.kittyFaceDown ? rec.kittyOriginal : rec.kittyDiscard) || [];
    var rctx = { trumpRank: rec.trumpRank, trumpSuit: rec.noTrump ? null : rec.trumpSuit };
    var kittyShow = kittyCards.length
      ? '<div class="replay-kitty" style="margin-top:6px"><div class="score-title">' +
        (rec.kittyFaceDown ? '本局底牌（整局暗置 · 共 ' + kp + ' 分 · 未入局）'
                           : '本局扣下的底牌（' + kp + ' 分）') +
        '</div><div class="rp-cards">' +
        kittyCards.map(function (c) { return cardHTML(c, { ctx: rctx, small: true }); }).join('') +
        '</div></div>'
      : '';

    var upText = rec.advance > 0 ? ('+' + rec.advance + ' 级') : '上台 · 不升级';
    var html =
      '<div class="result-line"><span>本局得分</span><b>我方 ' + rec.points[0] + ' : ' + rec.points[1] + ' 对方</b></div>' +
      '<div class="result-line"><span>坐庄 / 定主</span><b>' + (rec.defendingTeam === myTeam() ? '我方' : '对方') +
        '（' + (rec.zhuangSeat != null ? seatName(rec.zhuangSeat) : '—') + ' 庄）· ' +
        (rec.declarerSeat != null
          ? seatName(rec.declarerSeat) + ' 定主 ' + (rec.declarerCards || '')
          : '无人定主') + '</b></div>' +
      '<div class="result-line"><span>主牌</span><b>' + trumpText(rec) + '</b></div>' +
      '<div class="result-line"><span>底牌分</span>' + kittyLine + '</div>' +
      kittyShow +
      '<div class="result-line"><span>升级</span><b>' + (rec.winnerTeam === myTeam() ? '我方' : '对方') + ' ' + upText + '（' + rec.reason + '）</b></div>' +
      '<div class="result-line"><span>级牌</span><b>我方 ' + E.rankLabel(rec.levels[0]) + ' · 对方 ' + E.rankLabel(rec.levels[1]) + '</b></div>' +
      '<div style="margin-top:10px">' + orderHtml + '</div>';
    $('resultBody').innerHTML = html;
    openModal('modalResult');
  }

  function trumpText(rec) {
    var rank = E.rankLabel(rec.trumpRank);
    if (rec.noTrump || !rec.trumpSuit) return '无主(NT) · 级牌' + rank;
    return E.SUIT_SYMBOL[rec.trumpSuit] + ' ' + E.SUIT_NAME[rec.trumpSuit] + ' · 级牌' + rank;
  }

  // ------------------------------------------------------------------
  // 记牌器：标记 108 张牌的出牌情况
  // ------------------------------------------------------------------
  function counterStateName(st) {
    return { played: '已出', mine: '我有', kitty: '底牌', unknown: '未见' }[st] || st;
  }

  function counterTileHTML(card, state) {
    var inner;
    if (card.joker) {
      inner = '<span class="ct-r">' + (card.joker === 'BJ' ? '大王' : '小王') + '</span>';
    } else {
      inner = '<span class="ct-r">' + E.rankLabel(card.rank) + '</span>' +
        '<span class="ct-s">' + E.SUIT_SYMBOL[card.suit] + '</span>';
    }
    var color = card.joker ? (card.joker === 'BJ' ? 'red' : 'black')
      : (E.SUIT_COLOR[card.suit] === 'red' ? 'red' : 'black');
    var title = cardShort(card) + ' · ' + counterStateName(state);
    return '<div class="ct ' + state + ' ' + color + '" title="' + title + '">' + inner + '</div>';
  }

  function buildCounter() {
    var r = G.round;
    var deck = E.buildDeck();
    var playedIds = {};
    G.memory.played.forEach(function (c) { playedIds[c.id] = true; });
    var mineIds = {};
    if (r) humanSeats().forEach(function (s) {
      (r.hands[s] || []).forEach(function (c) { mineIds[c.id] = true; });
    });
    var kittyIds = {};
    // 记牌只在玩家「作为庄家确实拿到底牌」时才标注底牌；其他情况一律不标注
    if (r && !r.kittyFaceDown && humanSeats().indexOf(r.kittySeat()) !== -1) {
      (r.discarded || []).forEach(function (c) { kittyIds[c.id] = true; });
    }

    function stateOf(card) {
      if (playedIds[card.id]) return 'played';
      if (mineIds[card.id]) return 'mine';
      if (kittyIds[card.id]) return 'kitty';
      return 'unknown';
    }

    var stateById = {};
    deck.forEach(function (c) { stateById[c.id] = stateOf(c); });

    var totals = { played: 0, mine: 0, kitty: 0, unknown: 0 };
    var suitPlayed = { S: 0, H: 0, D: 0, C: 0 };
    var jokerPlayed = 0;
    deck.forEach(function (c) {
      var st = stateById[c.id];
      totals[st]++;
      if (c.joker) { if (st === 'played') jokerPlayed++; }
      else if (st === 'played') suitPlayed[c.suit]++;
    });

    var html = '<div class="cnt-legend">' +
      '<span class="lg"><i class="ct played"></i>已出</span>' +
      '<span class="lg"><i class="ct mine"></i>我有</span>' +
      '<span class="lg"><i class="ct kitty"></i>底牌</span>' +
      '<span class="lg"><i class="ct unknown"></i>未见</span>' +
      '</div>';
    html += '<div class="cnt-summary">' +
      '<span>已出 <b>' + totals.played + '</b>/108</span>' +
      '<span>我有 <b>' + totals.mine + '</b></span>' +
      '<span>底牌 <b>' + totals.kitty + '</b></span>' +
      '<span>未见 <b>' + totals.unknown + '</b></span>' +
      '</div>';

    E.SUITS.forEach(function (suit) {
      var cards = deck.filter(function (c) { return c.suit === suit; })
        .sort(function (a, b) { return a.rank - b.rank || a.deck - b.deck; });
      html += '<div class="cnt-suit"><div class="cnt-suit-head">' +
        '<span>' + E.SUIT_SYMBOL[suit] + ' ' + E.SUIT_NAME[suit] + '</span>' +
        '<span class="cnt-suit-stat">已出 ' + suitPlayed[suit] + ' / 26</span></div>' +
        '<div class="cnt-grid">' +
        cards.map(function (c) { return counterTileHTML(c, stateById[c.id]); }).join('') +
        '</div></div>';
    });

    var jokers = deck.filter(function (c) { return c.joker; })
      .sort(function (a, b) { return (a.joker === 'BJ' ? 1 : 0) - (b.joker === 'BJ' ? 1 : 0) || a.deck - b.deck; });
    html += '<div class="cnt-suit"><div class="cnt-suit-head">' +
      '<span>🃏 王</span><span class="cnt-suit-stat">已出 ' + jokerPlayed + ' / 4</span></div>' +
      '<div class="cnt-grid">' +
      jokers.map(function (c) { return counterTileHTML(c, stateById[c.id]); }).join('') +
      '</div></div>';

    var sawKitty = !!r && !r.kittyFaceDown && humanSeats().indexOf(r.kittySeat()) !== -1;
    html += '<div class="rules-note">“我有”= 仍在你（及同屏搭档）手中的牌；“底牌”= 你<b>作为庄家亲手扣下的 8 张</b>' +
      (sawKitty ? '。' : '——本局你没有拿到底牌，因此<b>不标注</b>，这 8 张按“未见”处理。') +
      '“未见”= 尚未出现、可能在对手手中或底牌堆。点击状态条上的“记牌”随时刷新，<b>牌局结束时会展示本局底牌</b>。</div>';
    $('counterBody').innerHTML = html;
  }

  // ------------------------------------------------------------------
  // 本局回顾：逐轮展示所有出牌
  // ------------------------------------------------------------------
  function openReplay(rec) {
    if (!rec) return;
    buildReplay(rec);
    openModal('modalReplay');
  }

  // 一轮出牌的展示块（回顾 / 前几轮出牌 共用）
  function trickBlockHTML(t, ctx) {
    var html = '<div class="trick-block">';
    html += '<div class="trick-head">第 ' + t.index + ' 轮 · <b>' + seatName(t.winner) + '</b> 获胜 · 本轮 ' +
      t.points + ' 分 <span class="trick-score">累计 我方 ' + t.scoreAfter[0] + ' : ' + t.scoreAfter[1] + ' 对方</span></div>';
    html += '<div class="trick-plays">';
    t.plays.forEach(function (p) {
      var isWin = p.seat === t.winner;
      html += '<div class="replay-play' + (isWin ? ' win' : '') + '">' +
        '<span class="rp-seat">' + seatName(p.seat) + '</span>' +
        '<span class="rp-cards">' + p.cards.map(function (c) { return cardHTML(c, { ctx: ctx, small: true }); }).join('') + '</span>' +
        '</div>';
    });
    return html + '</div></div>';
  }

  function buildReplay(rec) {
    $('replayTitle').textContent = '第 ' + rec.round + ' 局 · 本局回顾';
    var ctx = { trumpRank: rec.trumpRank, trumpSuit: rec.noTrump ? null : rec.trumpSuit };
    var kittyTag = rec.kittyFaceDown
      ? ('底牌暗置 · ' + (rec.kittyPoints || 0) + ' 分未计入')
      : ('底牌 +' + (rec.kittyPoints || 0));
    var html = '<div class="replay-head">' +
      '<div class="result-line"><span>主牌</span><b>' + trumpText(rec) + '</b></div>' +
      '<div class="result-line"><span>坐庄 / 定主</span><b>' + (rec.defendingTeam === myTeam() ? '我方' : '对方') +
        '（' + (rec.zhuangSeat != null ? seatName(rec.zhuangSeat) : '—') + ' 庄）· ' +
        (rec.declarerSeat != null
          ? seatName(rec.declarerSeat) + ' 定主 ' + (rec.declarerCards || '')
          : '无人定主') + '</b></div>' +
      '<div class="result-line"><span>最终比分</span><b>我方 ' + rec.points[0] + ' : ' + rec.points[1] + ' 对方（' + kittyTag + '）</b></div>' +
      '<div class="result-line"><span>升级</span><b>' + (rec.winnerTeam === myTeam() ? '我方' : '对方') + ' +' + rec.advance + '（' + rec.reason + '）</b></div>' +
      '</div>';

    var log = rec.log || [];
    if (!log.length) {
      html += '<div class="replay-empty">本局没有可回顾的出牌记录。</div>';
    } else {
      html += '<div class="replay-list">';
      log.forEach(function (t) { html += trickBlockHTML(t, ctx); });
      html += '</div>';
    }

    // 底牌：同时展示「扣牌前」的原始 8 张 与「扣牌后」实际扣下的 8 张
    var preCards = rec.kittyOriginal || [];
    if (preCards.length) {
      var prePts = preCards.reduce(function (a, c) { return a + E.pointValue(c); }, 0);
      html += '<div class="replay-kitty"><div class="score-title">扣牌前的底牌（原始 ' +
        preCards.length + ' 张 · ' + prePts + ' 分）</div><div class="rp-cards">' +
        preCards.map(function (c) { return cardHTML(c, { ctx: ctx, small: true }); }).join('') +
        '</div></div>';
    }
    var postCards = rec.kittyDiscard || [];
    if (postCards.length) {
      html += '<div class="replay-kitty"><div class="score-title">扣牌后的底牌（实际扣下 ' +
        postCards.length + ' 张 · ' + (rec.kittyPoints || 0) + ' 分）</div><div class="rp-cards">' +
        postCards.map(function (c) { return cardHTML(c, { ctx: ctx, small: true }); }).join('') +
        '</div></div>';
    } else if (rec.kittyFaceDown) {
      html += '<div class="replay-kitty"><div class="score-title">扣牌后的底牌：<b>无人取牌、无人扣牌</b>' +
        '（底牌暗置 · ' + (rec.kittyPoints || 0) + ' 分未入局）</div></div>';
    }
    $('replayBody').innerHTML = html;
  }

  // ------------------------------------------------------------------
  // 前几轮出牌：随时查看前面若干轮各方的出牌（默认 2 轮）
  // ------------------------------------------------------------------
  function recentCtx() {
    var r = G.round;
    if (!r) return { trumpRank: 3, trumpSuit: null };
    return { trumpRank: r.trumpRank, trumpSuit: r.noTrump ? null : r.trumpSuit };
  }

  function buildRecent() {
    var r = G.round;
    var log = G.roundLog || [];
    var n = G.recentTricks;                       // 0 = 全部
    var take = n === 0 ? log.length : Math.min(n, log.length);
    var list = log.slice(log.length - take);      // 最近 take 轮，按轮次升序
    var ctx = recentCtx();

    $('recentTitle').textContent = '前几轮出牌 · 本局已打完 ' + log.length + ' 轮';

    var html = '<div class="recent-tools"><span class="recent-label">回看轮数</span>';
    RECENT_CHOICES.forEach(function (c) {
      var on = G.recentTricks === c;
      html += '<button class="btn ' + (on ? 'btn-accent' : 'btn-ghost') + '" data-recent="' + c + '">' +
        (c === 0 ? '全部' : c + ' 轮') + '</button>';
    });
    html += '<span class="recent-tip">默认 2 轮 · 只统计已经打完的轮次</span></div>';

    if (!list.length) {
      html += '<div class="replay-empty">本局还没有打完的轮次。</div>';
    } else {
      html += '<div class="replay-list">';
      list.forEach(function (t) { html += trickBlockHTML(t, ctx); });
      html += '</div>';
      if (n !== 0 && log.length > take) {
        html += '<div class="rules-note">本局共打完 ' + log.length + ' 轮，这里只显示<b>最近 ' +
          take + ' 轮</b>（点上方按钮切换）。</div>';
      }
    }

    if (r && r.phase === 'playing' && r.trickPlays && r.trickPlays.length) {
      html += '<div class="rules-note">当前第 ' + (r.trickIndex + 1) + ' 轮进行中，已出 ' +
        r.trickPlays.length + '/4 家（桌面可见，暂不计入）。</div>';
    }

    $('recentBody').innerHTML = html;

    $('recentBody').querySelectorAll('[data-recent]').forEach(function (b) {
      b.addEventListener('click', function () {
        G.recentTricks = clampRecent(b.getAttribute('data-recent'));
        persistSettings();
        render();
        buildRecent();
      });
    });
  }

  function showGameOver(winnerTeam, rec) {
    closeModal('modalResult');
    $('gameOverTitle').textContent = winnerTeam === myTeam() ? '🎉 我方夺冠！' : '😢 对方夺冠';
    $('gameOverBody').innerHTML =
      '<p>某队达到最高级 <b>A</b> 并获胜，游戏结束。</p>' +
      '<div class="result-line"><span>总局数</span><b>' + G.stats.rounds + '</b></div>' +
      '<div class="result-line"><span>我方胜局</span><b>' + G.stats.teamWins[0] + '</b></div>' +
      '<div class="result-line"><span>对方胜局</span><b>' + G.stats.teamWins[1] + '</b></div>';
    openModal('modalGameOver');
  }

  // ------------------------------------------------------------------
  // 渲染
  // ------------------------------------------------------------------
  function render() {
    renderAuto();
    if (!G.round) return;
    renderStatus();
    renderSeats();
    renderDock();
    renderTrick();
    renderSidePanel();
    renderActionbar();
  }

  // 托管按钮 / 状态条指示
  function renderAuto() {
    var ba = $('btnAuto');
    if (ba) {
      ba.textContent = G.auto.on ? '🤖 托管中' : '🤖 托管';
      ba.classList.toggle('on', G.auto.on);
      ba.title = G.auto.on
        ? ('托管进行中（' + strategyLabel() + ' · 每 ' + G.auto.intervalMs + ' 毫秒一张），点击关闭')
        : '自动托管：由程序按所选策略自动出牌';
    }
    var chip = $('chipAuto');
    if (chip) {
      chip.textContent = G.auto.on ? '🤖 托管 · ' + strategyLabel() : '';
    }
  }

  function renderStatus() {
    var r = G.round;
    $('chipRound').textContent = '第 ' + G.roundNo + ' 局';
    $('chipTrump').textContent = '主牌 ' + trumpTextShort();
    $('chipLevel').textContent = '级牌 ' + E.rankLabel(r.trumpRank);
    var zs = r.zhuangSeat();
    $('chipDefending').textContent = zs == null
      ? '坐庄 · 待定（定主后产生）'
      : '坐庄 ' + (r.defendingTeam === myTeam() ? '我方' : '对方') + ' · ' + seatName(zs);
    $('chipPhase').textContent = G.phaseName;
    var pc = $('playedCount'); if (pc) pc.textContent = G.memory.played.length;
    var rn = $('recentN'); if (rn) rn.textContent = G.recentTricks === 0 ? '全部' : G.recentTricks + ' 轮';
    var cr = $('chipRecent');
    if (cr) {
      var nDone = G.roundLog.length;
      cr.title = nDone
        ? ('查看前面几轮各方的出牌情况（当前已打完 ' + nDone + ' 轮，默认 2 轮，可在弹窗里改）')
        : '本局还没有打完的轮次，出完一轮后即可查看';
    }
    var turnEl = $('chipTurn');
    if (G.showingTrick) turnEl.textContent = '本轮出牌展示中…';
    else if (r.phase === 'playing') turnEl.textContent = '轮到：' + seatName(r.turn);
    else turnEl.textContent = '';
  }

  function trumpTextShort() {
    var r = G.round;
    if (r.noTrump || !r.trumpSuit) return '无主';
    return E.SUIT_SYMBOL[r.trumpSuit] + ' ' + E.SUIT_NAME[r.trumpSuit];
  }

  // 定主所用的牌（显示在玩家名字旁）
  function declCardsLabel(decl) {
    if (!decl) return '';
    var cards = decl.cards || [];
    var s = cards.length ? cards.map(cardShort).join('') : (decl.label || '');
    return decl.noTrump ? s + ' · 无主' : s;
  }

  function seatInfoHTML(seat) {
    var r = G.round; var hand = r.hands[seat];
    var isZhuang = seat === r.zhuangSeat();
    var decl = (seat === r.declarerSeat && r.bestDeclaration) ? r.bestDeclaration : null;
    return '<span class="pname">' +
      (seat === 0 ? '★ ' : '') + seatName(seat) +
      ' <span class="badge badge-team-' + (teamOf(seat) === myTeam() ? 'a' : 'b') + '">' + (teamOf(seat) === myTeam() ? '我方' : '对方') + '</span>' +
      (isZhuang ? ' <span class="badge badge-zhuang">庄</span>' : '') +
      (decl ? ' <span class="badge badge-liang">定主 ' + declCardsLabel(decl) + '</span>' : '') +
      (r.turn === seat && r.phase === 'playing' && !G.showingTrick ? ' <span class="badge badge-turn">出</span>' : '') +
      '</span>' +
      '<span class="pcount">' + hand.length + ' 张</span>';
  }

  // 桌上：只显示他人牌背；我的手牌统一放到下方大号手牌区
  function renderSeats() {
    for (var seat = 0; seat < 4; seat++) {
      var el = $('seat' + seat); if (!el) continue;
      if (seat === 0) { el.innerHTML = ''; continue; }
      var hand = G.round.hands[seat];
      var vertical = (seat === 1 || seat === 3);
      var shown = Math.min(hand.length, 13);
      var backs = '';
      for (var i = 0; i < shown; i++) backs += backHTML(true);
      var handHTML = '<div class="seat-hand-back' + (vertical ? ' vertical' : '') + '">' + backs + '</div>';
      el.innerHTML = '<div class="seat-info">' + seatInfoHTML(seat) + '</div>' + handHTML;
    }
  }

  // ---- 下方手牌区 ----
  function suitOrder(eff) {
    var m = { C: 0, D: 1, S: 2, H: 3, TRUMP: 4 };
    return m[eff] != null ? m[eff] : 9;
  }

  // 按当前理牌方式返回一个排序后的手牌副本（不改动引擎内部顺序）
  function sortedHand(seat) {
    var r = G.round; var ctx = r.ctx();
    var arr = r.hands[seat].slice();
    if (G.sortMode === 'rank') {
      arr.sort(function (a, b) {
        return (E.strength(a, ctx) - E.strength(b, ctx)) ||
          (suitOrder(E.effectiveSuit(a, ctx)) - suitOrder(E.effectiveSuit(b, ctx)));
      });
    } else if (G.sortMode === 'smart') {
      // 主牌优先：主牌放最左，其余按花色，组内按大小（对子/连对自然相邻）
      arr.sort(function (a, b) {
        var ea = E.effectiveSuit(a, ctx), eb = E.effectiveSuit(b, ctx);
        var ta = ea === 'TRUMP' ? 0 : 1, tb = eb === 'TRUMP' ? 0 : 1;
        if (ta !== tb) return ta - tb;
        var sa = suitOrder(ea), sb = suitOrder(eb);
        if (sa !== sb) return sa - sb;
        return E.strength(a, ctx) - E.strength(b, ctx);
      });
    } else {
      E.sortHand(arr, ctx);
    }
    return arr;
  }

  /*
   * 理牌提示：找出一手牌里的“成对 / 拖拉机”分组
   * 返回 { byId: {cardId: {kind:'pair'|'tractor', gid, len}},
   *        pairs: 不成拖拉机的对子数, tractors: 拖拉机段数, longest: 最长连对数 }
   * 拖拉机优先（其内的对子不再重复计为“对子”）。
   */
  function handGroups(seat) {
    var out = { byId: {}, pairs: 0, tractors: 0, longest: 0 };
    var r = G.round;
    if (!r) return out;
    var ctx = r.ctx();
    var hand = r.hands[seat];
    if (!hand || !hand.length) return out;

    var usedInTractor = {};
    E.tractorRuns(hand, ctx).forEach(function (run, gi) {
      if (run.length < 2) return;
      out.tractors++;
      if (run.length > out.longest) out.longest = run.length;
      run.forEach(function (pr) {
        out.byId[pr.pair[0].id] = { kind: 'tractor', gid: gi, len: run.length };
        out.byId[pr.pair[1].id] = { kind: 'tractor', gid: gi, len: run.length };
        usedInTractor[pr.pair[0].id] = true;
        usedInTractor[pr.pair[1].id] = true;
      });
    });

    E.findPairs(hand, ctx).forEach(function (p, i) {
      if (usedInTractor[p[0].id]) return;
      out.pairs++;
      out.byId[p[0].id] = { kind: 'pair', gid: i, len: 1 };
      out.byId[p[1].id] = { kind: 'pair', gid: i, len: 1 };
    });
    return out;
  }

  function handCardsHTML(seat) {
    var ctx = G.round.ctx();
    var selectedIds = (G.selSeat === seat) ? G.selected : [];
    var sorted = sortedHand(seat);
    var groups = handGroups(seat);

    // 每组只在排序后的第一张牌上挂标签，避免重复
    var seen = {}, tags = {};
    sorted.forEach(function (c) {
      var g = groups.byId[c.id];
      if (!g) return;
      var key = g.kind + g.gid;
      if (seen[key]) return;
      seen[key] = true;
      tags[c.id] = g.kind === 'tractor' ? ('拖' + g.len) : '对';
    });

    return sorted.map(function (c) {
      var g = groups.byId[c.id];
      return cardHTML(c, {
        ctx: ctx,
        selected: selectedIds.indexOf(c.id) !== -1,
        seat: seat,
        group: g ? g.kind : null,
        tag: tags[c.id] || null
      });
    }).join('');
  }

  // 工具栏里的成对/拖拉机提示文案
  function groupHintText(seat) {
    var g = handGroups(seat);
    if (!g.pairs && !g.tractors) return '未成对';
    var parts = [];
    if (g.pairs) parts.push('成对 <b>' + g.pairs + '</b>');
    if (g.tractors) parts.push('拖拉机 <b>' + g.tractors + '</b>（最长 ' + g.longest + ' 连对）');
    return parts.join(' · ');
  }

  function renderDock() {
    var r = G.round;
    $('myInfo').innerHTML = seatInfoHTML(0);
    $('hand0').innerHTML = handCardsHTML(0);
    var gh = $('grpHint');
    if (gh) gh.innerHTML = '🃏 ' + groupHintText(0);
    $('handRow0').classList.toggle('active', G.pendingSeat === 0 || (!G.partnerHuman && r.turn === 0));

    if (G.partnerHuman) {
      $('handRow2').hidden = false;
      $('handLabel2').textContent = seatName(2) + ' 手牌';
      $('hand2').innerHTML = handCardsHTML(2);
      $('handRow2').classList.toggle('active', G.pendingSeat === 2 || r.turn === 2);
      $('handLabel0').textContent = seatName(0) + ' 手牌';
    } else {
      $('handRow2').hidden = true;
      $('handLabel0').textContent = '你';
    }
  }

  function renderTrick() {
    var r = G.round; var ctx = r.ctx();
    var showing = G.showingTrick && G.lastTrick;
    var plays = showing ? G.lastTrick.plays : r.trickPlays;

    ['slot0', 'slot1', 'slot2', 'slot3'].forEach(function (id) {
      var el = $(id); if (!el) return;
      el.innerHTML = ''; el.classList.remove('winner');
    });
    plays.forEach(function (p) {
      var slot = $('slot' + p.seat); if (!slot) return;
      slot.innerHTML = p.cards.map(function (c) { return cardHTML(c, { ctx: ctx, small: true }); }).join('');
      if (showing && p.seat === G.lastTrick.winner) slot.classList.add('winner');
    });

    var info = '';
    if (showing) {
      info = '本轮 ' + G.lastTrick.points + ' 分<br><span style="opacity:.9">' + seatName(G.lastTrick.winner) + ' 获胜</span>';
    } else {
      var pts = E.trickPoints(r.trickPlays);
      if (r.trickPlays.length) info = '本轮 ' + pts + ' 分';
    }
    $('trickInfo').innerHTML = info;
    $('centerMsg').textContent = G.centerMsg;
  }

  function renderSidePanel() {
    var r = G.round;
    $('scoreA').textContent = r.points[myTeam()];
    $('scoreB').textContent = r.points[1 - myTeam()];
    var sub = '目标：对方 < 80 分' +
      (r.kittyFaceDown ? ' · 底牌暗置（' + r.kittyPoints + ' 分不入局）'
        : (r.kittyPoints ? ' · 底牌 +' + r.kittyPoints : ''));
    $('scoreSub').textContent = sub;

    var order = r.order;
    var html = '<div class="score-title">出完顺序</div>';
    if (!order.length) html += '<div style="color:var(--ink-soft)">尚无</div>';
    order.forEach(function (seat, i) {
      html += '<div class="ord"><b>' + PLACE_NAMES[i] + '</b> ' + seatName(seat) + '</div>';
    });
    // 累计
    html += '<div class="score-sub">累计胜局 我方 ' + G.stats.teamWins[0] + ' : ' + G.stats.teamWins[1] + ' 对方</div>';
    $('orderCard').innerHTML = html;

    var cs = $('counterSub');
    if (cs) cs.textContent = '已出 ' + G.memory.played.length + ' / 108 张';
  }

  function renderActionbar() {
    var bar = $('actionbar'); var r = G.round;
    var html = '';

    if (G.auto.on) {
      html += '<span class="hint">🤖 托管中 · <b>' + strategyLabel() + '</b> · 每 ' + G.auto.intervalMs + ' 毫秒出一张</span>';
      html += '<div class="spacer"></div>';
      html += '<button class="btn btn-accent" id="btnAutoOff">关闭托管</button>';
    } else if (G.showingTrick) {
      html += '<span class="hint">本轮出牌展示中（' + G.trickDisplayMs + ' 毫秒），随后进入下一轮…</span>';
    } else if (G.pendingType === 'play' && G.pendingSeat != null) {
      var seat = G.pendingSeat;
      var cards = selectedCards(seat);
      var legal = E.isLegalPlay(r.hands[seat], cards, r.trickPlays, r.ctx());
      html += '<span class="hint">' + seatName(seat) + ' 出牌 · 已选 <b>' + cards.length + '</b> 张 ' +
        (cards.length ? typeTagHTML(cards, r.ctx()) : '（未选牌）') + '</span>';
      if (G.recommendText) {
        var rt = G.recommendCards ? typeTagHTML(G.recommendCards, r.ctx()) : '';
        html += '<span class="recommend">推荐：' + G.recommendText + rt + '</span>';
      }
      html += '<div class="spacer"></div>';
      html += '<button class="btn btn-accent" id="btnHint">推荐出牌</button>';
      html += '<button class="btn btn-ghost" id="btnClear">清空</button>';
      html += '<button class="btn btn-primary" id="btnPlay"' + (legal ? '' : ' disabled') + '>出牌</button>';
    } else if (G.pendingType === 'kitty') {
      html += '<span class="hint">选择 8 张扣底牌，或点“推荐扣牌”…</span>';
    } else if (G.pendingType === 'declare') {
      html += '<span class="hint">请在弹窗中选择定主…（坐庄人不能定主）</span>';
    } else {
      html += '<span class="hint">' + (G.centerMsg || G.phaseName) + '</span>';
    }
    bar.innerHTML = html;

    var btnPlay = $('btnPlay'); if (btnPlay) btnPlay.addEventListener('click', confirmHumanPlay);
    var btnHint = $('btnHint'); if (btnHint) btnHint.addEventListener('click', hintPlay);
    var btnClear = $('btnClear'); if (btnClear) btnClear.addEventListener('click', function () { G.recommendText = ''; G.recommendCards = null; clearSelection(); render(); });
    var btnAutoOff = $('btnAutoOff'); if (btnAutoOff) btnAutoOff.addEventListener('click', toggleAuto);
  }

  // ------------------------------------------------------------------
  // 规则 / 统计 文案
  // ------------------------------------------------------------------
  function buildRules() {
    $('rulesBody').innerHTML =
      '<ul class="rules-list">' +
      '<li><b>双副牌</b>：108 张（两副各 54 张，含小王/大王），4 人两两组队，<b>你 + 对家 = 我方</b>，右家 + 左家 = 对方。</li>' +
      '<li><b>发牌</b>：每人 25 张，留 8 张底牌；<b>坐庄人</b>（名字旁挂「庄」的那位）取底牌，再扣 8 张回去。' +
      '<b>每局第一个出牌的必须是坐庄人</b>。</li>' +
      '<li><b>级牌</b>：每队各有等级（<b>起始 3</b>，封顶 A）。本局主牌等级 = <b>坐庄队级牌</b>。级牌始终是主牌。</li>' +
      '<li><b>常主2</b>：<b>所有 2 永远是主牌</b>（常主），2 不参与级数、不参与定主；大小位于级牌之下、A 之上（主2 &gt; 副2）。</li>' +
      '<li><b>定主（= 亮主，同一个意思）</b>：<b>坐庄人不能定主，其余三人都可以</b>；且定主者必须<b>同时</b>持有' +
      '<b>王 / 2 / 级数牌</b> 三者，缺一不可。<b>定主只有两种形式：</b>' +
      '<b>形式一 = 王 + 2 + 一张级数牌</b>；<b>形式二 = 王 + 2 + 同花色两张级数牌（对）</b>。' +
      '<b>形式二可以压过形式一</b>；一旦用<b>形式二</b>定下，<b>他人无法再改定主</b>。' +
      '<b>不再有“用王定无主”</b>，无主只在<b>无人定主</b>时产生。' +
      '定主时会<b>列出你手里所有可以定主的组合</b>，压不过当前定主的会置灰并标注原因，另有<b>「推荐定主」</b>按钮自动帮你选最强的一种。' +
      '<b>谁定主、用了哪几张牌</b>，都会显示在该玩家名字旁。</li>' +
      '<li><b>第一局坐庄</b>：第一局发牌时<b>还没有「庄」，四个人都可以定主</b>；定主结束后，' +
      '<b>谁成功定主（如有改定，以改定为准），谁的对家挂「庄」</b> —— 该对家取底牌、第一个出牌，其所在队即为坐庄方；' +
      '<b>如果无人定主，则随机选一人挂「庄」</b>。第二局起，由上一局获胜队坐庄。</li>' +
      '<li><b>底牌暗置</b>：<b>只要有人定主（无论坐庄方还是对方定主），庄家一定拿得到底牌</b>；' +
      '<b>只有「无人定主」（无主局）时，庄家才不能拿和看底牌</b> —— ' +
      '整副 8 张底牌整局保持暗置，谁都不取、不扣，<b>这 8 张的分不计入本局</b>（本局总分回到 200），' +
      '到<b>牌局结束</b>时才翻开展示。不再看坐庄人的对家有没有定主资格。</li>' +
      '<li><b>首出</b>：<b>每局开始，必须由挂「庄」徽章的坐庄人第一个出牌</b>（与谁定主无关）。</li>' +
      '<li><b>主牌大小</b>：大王 &gt; 小王 &gt; 主花色级牌 &gt; 级牌 &gt; 主2 &gt; 副2 &gt; 主花色普通牌 &gt; 副牌。无主时仅王+级牌+常主2为主。</li>' +
      '<li><b>牌型</b>：单张 / 对子 / 拖拉机（连对）。领出什么，跟同花色、跟同张数，有对跟对。</li>' +
      '<li><b>成对 · 拖拉机提示</b>：理牌时手牌会自动高亮——<span class="lg-pair">琥珀色 = 成对</span>、' +
      '<span class="lg-tractor">紫色 = 拖拉机</span>，每组第一张牌左下角标「<b>对</b>」或「<b>拖N</b>」；' +
      '工具栏实时显示本手“成对 / 拖拉机”数量；<b>推荐出牌</b>会直接标出牌型标签。</li>' +
      '<li><b>拖拉机构成</b>：同花色、大小相邻的联对。副牌按“去掉级牌”后的自然序相邻；' +
      '<b>主牌</b>按主牌梯队相邻，因此 <b>大王对+小王对、小王对+主级牌对、主级牌对+副级牌对、副级牌对+主2对、' +
      '主2对+副2对、副2对+主花色A对</b> 都是拖拉机。</li>' +
      '<li><b>分牌</b>：5=5，10=10，K=10（双副共 200 分）。</li>' +
      '<li><b>抠底（底牌翻倍）</b>：末轮由 <b>闲家</b> 赢 = 抠底，底牌分按末轮<b>最大牌型</b>翻倍：' +
      '<b>单张 ×2 · 对子 ×4 · 2连对 ×8 · 3连对 ×16 · 4连对 ×32</b>（即 2<sup>对数+1</sup>）。' +
      '坐庄方赢末轮为 <b>保底</b>，底牌分按 ×1 计入。</li>' +
      '<li><b>记牌</b>：点状态条“记牌”查看 108 张牌的出没情况。' +
      '<b>只有当你作为庄家真的拿到底牌时</b>，才会把扣下的 8 张标成“底牌”；' +
      '其他情况（你不是庄家、或底牌暗置）<b>一律不标注</b>，这 8 张按“未见”处理，' +
      '到<b>牌局结束</b>时在结算与回顾里展示本局底牌。</li>' +
      '<li><b>前几轮出牌</b>：状态条上的「<b>前几轮出牌</b>」按钮可随时打开，' +
      '<b>查看前面若干轮里四方各出了什么牌</b>（谁赢、本轮几分、累计比分一目了然）。' +
      '<b>默认回看 2 轮</b>，弹窗里可切到 <b>1 / 2 / 3 / 5 / 全部</b>，选择会被记住。' +
      '只统计<b>已经打完的轮次</b>，进行中的那轮仍以桌面为准。</li>' +
      '<li><b>回顾</b>：一局结束时点「回顾」，逐轮展示本局所有出牌，' +
      '并<b>同时展示“扣牌前的底牌”（原始 8 张）和“扣牌后的底牌”（实际扣下的 8 张）</b>；' +
      '底牌暗置时只展示原始底牌并注明“无人取牌、无人扣牌”。</li>' +
      '<li><b>升级分档</b>：庄家方守住（对方 &lt; 80）——0 分 <b>+3</b>(大光)、1~39 <b>+2</b>(小光)、40~79 <b>+1</b>、双上 <b>+3</b>；' +
      '闲家夺庄（≥ 80）——<b>80~119 只上台不升级</b>、120~159 <b>+1</b>、160~199 <b>+2</b>、≥200 <b>每 40 分 +1</b>；闲家双上 <b>+3</b>。</li>' +
      '<li><b>结束</b>：某队达到 <b>A</b> 级并获胜即夺冠。</li>' +
      '</ul>' +
      '<div class="rules-note"><b>说明（简化变体）</b>：本实现为“简化但忠实”的双升。相对严格赛事规则，简化了：' +
      '<b>定主</b>须同时持有王/2/级数牌、且坐庄人不能定主，机器人不会覆盖玩家已做的定主；不做“甩牌/丢牌”(throwing)；跟牌只强制“跟花色+跟张数+（有对跟对）”，' +
      '未完整实现严格的“全截/全墩”；底牌分按弃掉的 8 张计。' +
      '核心（双副、级牌、常主2、主牌梯队、单/对/拖拉机、成对与拖拉机提示、抠底翻倍、分牌、升级分档、双上）完整保留。</div>';
  }

  function buildScoreModal() {
    var s = G.stats;
    var html =
      '<div class="result-line"><span>总局数</span><b>' + s.rounds + '</b></div>' +
      '<div class="result-line"><span>我方胜局</span><b>' + s.teamWins[0] + '</b></div>' +
      '<div class="result-line"><span>对方胜局</span><b>' + s.teamWins[1] + '</b></div>' +
      '<div class="result-line"><span>当前级牌 我方/对方</span><b>' + E.rankLabel(G.levels[0]) + ' / ' + E.rankLabel(G.levels[1]) + '</b></div>' +
      '<div class="result-line"><span>累计得分 我方/对方</span><b>' + s.totalPoints[0] + ' / ' + s.totalPoints[1] + '</b></div>' +
      '<div class="result-line"><span>最大升级 我方/对方</span><b>+' + s.bestAdvance[0] + ' / +' + s.bestAdvance[1] + '</b></div>';

    html += '<table class="score-table"><thead><tr><th>局</th><th>我方</th><th>对方</th><th>主</th><th>胜</th><th>升</th><th>级牌</th><th></th></tr></thead><tbody>';
    G.history.slice().reverse().forEach(function (h, idx) {
      var realIdx = G.history.length - 1 - idx;
      html += '<tr><td>' + h.round + '</td><td>' + h.points[0] + '</td><td>' + h.points[1] + '</td>' +
        '<td>' + (h.noTrump ? '无' : (E.SUIT_SYMBOL[h.trumpSuit] || '无')) + '</td>' +
        '<td>' + (h.winnerTeam === myTeam() ? '我' : '对') + '</td><td>+' + h.advance + '</td>' +
        '<td>' + E.rankLabel(h.levels[0]) + '/' + E.rankLabel(h.levels[1]) + '</td>' +
        '<td><button class="btn btn-ghost btn-xs" data-review="' + realIdx + '">回顾</button></td></tr>';
    });
    html += '</tbody></table>';
    $('scoreBody').innerHTML = html;
    $('scoreBody').querySelectorAll('[data-review]').forEach(function (b) {
      b.addEventListener('click', function () {
        var i = parseInt(b.getAttribute('data-review'), 10);
        if (G.history[i]) openReplay(G.history[i]);
      });
    });
  }

  function closeAllModals() {
    document.querySelectorAll('.modal').forEach(function (m) { m.classList.add('hidden'); });
  }

  // ------------------------------------------------------------------
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
