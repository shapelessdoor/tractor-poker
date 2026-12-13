/* ============================================================
 * 双升扑克 · 应用层（无框架，纯 DOM）
 * ============================================================ */
(function () {
  'use strict';

  var E = window.ShuangShengEngine;
  var Bots = window.ShuangShengBots;

  var SEAT_NAMES = ['你', '右家', '对家', '左家'];
  var SEAT_NAMES_2P = ['玩家1', '右家', '玩家2', '左家'];
  // 分组顺序的显示名（与 engine 的 DEFAULT_GROUP_ORDER 一一对应）
  var GROUP_NAMES = { const: '常主', main: '花色主', C: '♣', D: '♦', S: '♠', H: '♥' };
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
    prevDefendingTeam: 0,     // 上一局坐庄队（庄位轮转用）
    roundNo: 1,
    round: null,
    memory: { played: [] },
    selected: [],          // 选中的卡 id（出牌）
    selSeat: null,         // 选中卡属于哪个座位
    discardSelected: [],   // 选中的底牌 id
    kittyStrats: [],       // 扣牌评估：当前手牌的四种扣牌策略
    playStrats: [],        // 出牌评估：本轮六种出牌策略的候选与评分
    playEvalSel: -1,       // 出牌评估里当前被点中的那一组（-1 = 未点）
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
    sortDir: 'desc',                     // 组内大小方向：'desc' 从大到小 | 'asc' 从小到大
    groupOrder: E.DEFAULT_GROUP_ORDER.slice(), // 分组先后（常主 → 花色主 → 各花色辅牌），可用鼠标拖动调换
    dealStyle: 'balanced',   // 发牌牌风：balanced | tractor | points | trump | single
    trickDisplayMs: 2000,    // 每轮出完后展示时长（可配置）
    declareThinkMs: 15000,   // 每局「定主思考」阶段时长（可配置，0 = 跳过）
    recentTricks: 2,         // 「前几轮出牌」默认回看几轮（0 = 全部）
    auto: { on: false, intervalMs: 1200, strategy: 'follow' }, // 自动托管
    showingTrick: false,      // 是否正在展示已完成的轮次
    lastTrick: null,          // { plays, winner, points }
    recommendText: '',
    recommendCards: null,     // 推荐出牌的具体牌（用于显示牌型标签）
    thinking: false,          // 是否处于「定主思考」阶段
    thinkingSec: 0,           // 定主思考剩余秒数
    thinkingSkip: false       // 点了「立即开始定主」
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

  // 「定主思考」阶段时长（毫秒）：0 ~ 60 秒
  function clampThink(v) {
    v = parseInt(v, 10);
    if (isNaN(v)) return 15000;
    return Math.max(0, Math.min(60000, v));
  }

  // 分组顺序必须是默认六组的一个完整排列（**保留传入的先后**），
  // 缺组 / 全是未知键时才回落到默认；重复键与未知键直接忽略。
  function normalizeGroupOrder(arr) {
    var def = E.DEFAULT_GROUP_ORDER;
    if (!Array.isArray(arr)) return def.slice();
    var seen = {}, out = [];
    for (var i = 0; i < arr.length; i++) {
      var k = arr[i];
      if (def.indexOf(k) === -1 || seen[k]) continue;
      seen[k] = true;
      out.push(k);
    }
    return out.length === def.length ? out : def.slice();
  }

  // 当前分组顺序的可读文本，例如「常主 → 花色主 → ♣ → ♦ → ♠ → ♥」
  function groupOrderText() {
    return G.groupOrder.map(function (k) { return GROUP_NAMES[k] || k; }).join(' → ');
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
    if (opts.grpStart) cls += ' grp-start';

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
    // 手牌卡带 data-grp + draggable：拖动任意一张即可调换「它所在那一组」的先后
    var attrs = ' data-card-id="' + card.id + '" data-seat="' + (opts.seat != null ? opts.seat : '') + '"';
    if (opts.grp) attrs += ' data-grp="' + opts.grp + '" draggable="true"';
    return '<div class="' + cls + '"' + attrs + '>' + inner + '</div>';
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
    G.playEvalSel = -1;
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
      G.kittyStrats = [];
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
        if (s.sortDir === 'asc' || s.sortDir === 'desc') G.sortDir = s.sortDir;
        if (s.groupOrder) G.groupOrder = normalizeGroupOrder(s.groupOrder);
        if (s.dealStyle && E.dealStyles.some(function (d) { return d.id === s.dealStyle; })) G.dealStyle = s.dealStyle;
        if (typeof s.trickDisplayMs === 'number') G.trickDisplayMs = s.trickDisplayMs;
        if (typeof s.partnerHuman === 'boolean') G.partnerHuman = s.partnerHuman;
        if (typeof s.autoIntervalMs === 'number') G.auto.intervalMs = s.autoIntervalMs;
        if (s.autoStrategy) G.auto.strategy = s.autoStrategy;
        if (typeof s.recentTricks === 'number') G.recentTricks = clampRecent(s.recentTricks);
        if (typeof s.declareThinkMs === 'number') G.declareThinkMs = clampThink(s.declareThinkMs);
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
    var sd = $('sortDir');
    if (sd) sd.value = G.sortDir;
    var ds = $('dealStyle');
    if (ds) ds.value = G.dealStyle;
    updateDealStyleTip();
    $('trickDelay').value = G.trickDisplayMs;
    $('autoInterval').value = G.auto.intervalMs;
    $('partnerBot').value = G.partnerHuman ? 'human' : 'bot';
    var dk = $('declareThink');
    if (dk) dk.value = G.declareThinkMs;
    var rn = $('recentN');
    if (rn) rn.textContent = G.recentTricks === 0 ? '全部' : G.recentTricks + ' 轮';
  }

  // 设置里「发牌牌风」的说明文字
  function updateDealStyleTip() {
    var tip = $('dealStyleTip');
    if (!tip) return;
    var info = E.dealStyleInfo(G.dealStyle);
    tip.innerHTML = '<b>' + info.name + '</b>：' + info.desc + '。' + info.tip;
  }

  function persistSettings() {
    try {
      localStorage.setItem('ss-settings', JSON.stringify({
        difficulty: G.difficulty, sortDir: G.sortDir, groupOrder: G.groupOrder, dealStyle: G.dealStyle,
        trickDisplayMs: G.trickDisplayMs, partnerHuman: G.partnerHuman,
        autoIntervalMs: G.auto.intervalMs, autoStrategy: G.auto.strategy,
        recentTricks: G.recentTricks, declareThinkMs: G.declareThinkMs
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

    // 组内大小方向（设置里只提供「从大到小 / 从小到大」两种）
    var sdEl = $('sortDir');
    if (sdEl) sdEl.addEventListener('change', function () {
      G.sortDir = sdEl.value === 'asc' ? 'asc' : 'desc';
      sdEl.value = G.sortDir;
      persistSettings();
      render();
      toast('组内顺序：' + (G.sortDir === 'asc' ? '从小到大' : '从大到小'));
    });
    // 重置分组顺序（把拖乱的组恢复成 默认顺序）
    $('btnSortHand').addEventListener('click', function () {
      G.groupOrder = E.DEFAULT_GROUP_ORDER.slice();
      persistSettings();
      render();
      toast('已重置分组顺序：' + groupOrderText());
    });
    // 拖动手牌调换「组与组」的先后（事件委托到 #handDock，重渲染后依然有效）
    wireHandDrag();

    // 发牌牌风（下一局生效）
    var dsEl = $('dealStyle');
    if (dsEl) dsEl.addEventListener('change', function () {
      G.dealStyle = E.dealStyleInfo(dsEl.value).id;   // 非法值回落到「均衡」
      dsEl.value = G.dealStyle;
      persistSettings();
      updateDealStyleTip();
      var info = E.dealStyleInfo(G.dealStyle);
      toast('发牌牌风：' + info.name + ' · ' + info.desc + '（下一局生效）');
    });

    // 每轮展示时长（可配置）
    $('trickDelay').addEventListener('change', function () {
      var v = parseInt($('trickDelay').value, 10);
      if (isNaN(v)) v = 2000;
      G.trickDisplayMs = Math.max(0, Math.min(10000, v));
      $('trickDelay').value = G.trickDisplayMs;
      persistSettings();
    });

    // 定主思考阶段时长（可配置，默认 15 秒，0 = 跳过）
    var dkEl = $('declareThink');
    if (dkEl) dkEl.addEventListener('change', function () {
      var v = clampThink(dkEl.value);
      G.declareThinkMs = v;
      dkEl.value = v;
      persistSettings();
      toast(v === 0 ? '已关闭「定主思考」阶段' : '定主思考：每局 ' + (v / 1000) + ' 秒');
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
    G.prevDefendingTeam = 0;   // 上一局坐庄队（庄位轮转用）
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
      dealStyle: G.dealStyle,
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
    G.thinking = false; G.thinkingSkip = false; G.thinkingSec = 0;

    // ---- 定主思考：定主前的独立阶段（时长可在设置里改，0 = 跳过）----
    if (G.declareThinkMs > 0) {
      setPhase('定主思考');
      render();
      await thinkingPhase(token);
      if (token !== G.token) return;
    }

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

  // --- 定主思考：每局定主前的独立思考阶段 ---
  // 时长 G.declareThinkMs（默认 15 秒，可在「设置」里改，0 由 startRound 直接跳过）。
  // 这里**只等待**：定主顺序与逻辑完全不变，倒计时结束才进入 declaringPhase()。
  async function thinkingPhase(token) {
    var ms = G.declareThinkMs;
    if (!ms || ms <= 0) return;

    G.thinking = true;
    G.thinkingSkip = false;
    G.thinkingSec = Math.ceil(ms / 1000);
    render();

    var end = Date.now() + ms;
    var lastSec = G.thinkingSec;
    while (G.token === token && !G.thinkingSkip) {
      var left = end - Date.now();
      if (left <= 0) break;
      var sec = Math.ceil(left / 1000);
      // 只在整秒变化时重绘，避免每 200 毫秒刷一次 DOM
      if (sec !== lastSec) { lastSec = sec; G.thinkingSec = sec; render(); }
      await delay(Math.min(200, left));
    }
    // 被「重开 / 下一局」打断时不要动共享状态，新一轮自己会初始化
    if (G.token !== token) return;

    G.thinking = false;
    G.thinkingSec = 0;
    G.thinkingSkip = false;
    render();
  }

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

  // 「推荐定主」：从所有能压过当前定主的组合里，挑**定主评分**最高的一个
  function recommendDeclare(seat) {
    var r = G.round;
    var usable = r.declarationOptions(seat).filter(function (o) {
      return !r.bestDeclaration || o.strength > r.bestDeclaration.strength;
    });
    if (!usable.length) return null;
    var best = null, bestSc = -1;
    usable.forEach(function (o) {
      var sc = E.declarationScore(r.hands[seat], r.trumpRank, o).score;
      if (sc > bestSc) { bestSc = sc; best = o; }
    });
    return best;
  }

  var VERDICT_LABEL = {
    high: ['适合定主', 'ok'],
    mid: ['可定可不定', 'mid'],
    low: ['手牌偏弱，谨慎定主', 'bad']
  };

  // 定主弹窗里的「定主评分 + 简要定主优势分析」（四位玩家共用 E.declarationScore）
  function declareScoreHTML(all, evs, topIdx) {
    if (topIdx < 0) {
      return '<div class="decl-score v-none">' +
        '<div class="decl-score-head">' +
        '<span class="decl-score-label">定主评分</span>' +
        '<b class="decl-score-num">—</b><span class="decl-score-den">/ 100</span>' +
        '<span class="decl-score-tag">本手不能定主</span></div>' +
        '<div class="decl-score-why"><div class="why-t">' +
        '缺少 王 / 2 / 级数牌三者之一，没有可评估的定主组合</div></div>' +
        '</div>';
    }
    var ev = evs[topIdx];
    var v = VERDICT_LABEL[ev.verdict] || VERDICT_LABEL.mid;
    var h = '<div class="decl-score v-' + v[1] + '">' +
      '<div class="decl-score-head">' +
      '<span class="decl-score-label">定主评分</span>' +
      '<b class="decl-score-num">' + ev.score + '</b>' +
      '<span class="decl-score-den">/ 100</span>' +
      '<span class="decl-score-tag">' + v[0] + '</span>' +
      '</div>' +
      '<div class="decl-score-bar"><i style="width:' + ev.score + '%"></i></div>' +
      '<div class="decl-score-why">' +
      '<div class="why-t">定主优势分析 · 按 <b>' + all[topIdx].label + '</b>（' +
      declCardsLabel(all[topIdx]) + '）评估</div><ul>';
    ev.pros.forEach(function (p) { h += '<li class="good">✔ ' + p + '</li>'; });
    ev.cons.forEach(function (c) { h += '<li class="bad">✘ ' + c + '</li>'; });
    h += '</ul></div></div>';
    return h;
  }

  // 「定主思考」阶段状态条里：你自己的定主评分（只有你能看到自己的牌）
  function thinkScoreText(r) {
    if (!r || !r.canDeclare(0)) return '';
    var opts = r.declarationOptions(0);
    if (!opts.length) return '';
    var top = null;
    opts.forEach(function (o) {
      var ev = E.declarationScore(r.hands[0], r.trumpRank, o);
      if (!top || ev.score > top.score) top = ev;
    });
    var v = VERDICT_LABEL[top.verdict] || VERDICT_LABEL.mid;
    return ' · 你的定主评分 <b class="think-num">' + top.score + '</b>（' + v[0] + '）';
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
      // 每个组合的定主评分（0~100）；topIdx = 「你真正能点的组合」里评分最高的那个
      var evs = all.map(function (o) { return E.declarationScore(r.hands[seat], r.trumpRank, o); });
      var topIdx = -1;
      evs.forEach(function (ev, i) {
        var usable = !best || all[i].strength > best.strength;
        if (!usable) return;
        if (topIdx < 0 || ev.score > evs[topIdx].score) topIdx = i;
      });
      if (topIdx < 0) { // 全都被压过 → 退回「评分最高的那个」用于分析
        evs.forEach(function (ev, i) { if (topIdx < 0 || ev.score > evs[topIdx].score) topIdx = i; });
      }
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
      // 定主评分 + 简要优势分析
      html += declareScoreHTML(all, evs, topIdx);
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
          '<br><small>' + declCardsLabel(o) + ' · 评分 ' + evs[i].score +
          (usable ? '' : ' · 已被压过') + '</small></button>';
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
    renderKittyStrats(seat);
    $('kittyHint').textContent = '已选 ' + sel + '/8（从 ' + hand.length + ' 张中选 8 张扣下）';
    $('kittyHand').innerHTML = hand.map(function (c) {
      var chosen = G.discardSelected.indexOf(c.id) !== -1;
      return cardHTML(c, { ctx: r.ctx(), selected: chosen, seat: seat });
    }).join('');
    $('btnKittyConfirm').disabled = sel !== 8;
  }

  /*
   * 扣牌评估（四位玩家共用 E.discardStrategies）：
   * 针对**这手具体牌**给出四种扣牌策略，每种都带一个评分和一个胜率估计，
   * 点一下就把该策略建议的 8 张牌选上；评分最高的那个挂「推荐」标。
   */
  function renderKittyStrats(seat) {
    var box = $('kittyStrats');
    if (!box) return;
    var r = G.round;
    var strats = E.discardStrategies(r.hands[seat], r.ctx());
    G.kittyStrats = strats;
    if (!strats.length) { box.innerHTML = ''; return; }

    var best = 0;
    strats.forEach(function (s, i) { if (s.score > strats[best].score) best = i; });
    var selKey = G.discardSelected.slice().sort().join(',');

    box.innerHTML = strats.map(function (s, i) {
      var ids = s.discard.map(function (c) { return c.id; }).sort().join(',');
      var on = G.discardSelected.length === 8 && ids === selKey;
      return '<button type="button" class="kstrat' + (on ? ' on' : '') +
        (i === best ? ' best' : '') + '" data-kstrat="' + i + '" title="' + s.desc + '">' +
        '<b>' + s.name + (i === best ? '<i class="krec">推荐</i>' : '') + '</b>' +
        '<small>评分 ' + s.score + ' · 胜率估 ' + s.winRate + '%</small></button>';
    }).join('');

    box.querySelectorAll('.kstrat').forEach(function (b) {
      b.addEventListener('click', function () {
        applyKittyStrategy(parseInt(b.getAttribute('data-kstrat'), 10));
      });
    });
  }

  // 套用某一种扣牌策略：把它的 8 张牌一次性选上
  function applyKittyStrategy(i) {
    var strats = G.kittyStrats || [];
    var s = strats[i];
    if (!s || G.pendingSeat == null) return;
    G.discardSelected = s.discard.map(function (c) { return c.id; });
    buildKittyModal(G.pendingSeat);
    $('kittyHint').textContent = '已选「' + s.name + '」· 评分 ' + s.score +
      ' · 胜率估 ' + s.winRate + '% — ' + s.desc;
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
    G.kittyStrats = [];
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
      G.playEvalSel = -1;
      clearSelection();
      // 出牌评估：真人玩家可以使用记牌器分析
      G.playStrats = Bots.playStrategies(
        G.round.hands[seat], G.round.trickPlays, G.round.ctx(), seat, { memory: G.memory });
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

  /*
   * 出牌评估：把「六个托管策略」各自的候选，按**出法**归并成展示项。
   * 同一手牌必然得到同一个评分，所以给出相同出法的策略会合并到一个按钮上
   * （例如「跟牌省牌 等 3 种」），既不重复也不误导；评分从高到低排列。
   */
  function groupPlayStrats(strats) {
    var groups = [], byKey = {};
    (strats || []).forEach(function (s) {
      if (!s || !s.play || !s.play.length) return;
      var k = s.play.map(function (c) { return c.id; }).sort().join('|');
      var g = byKey[k];
      if (g) {
        g.names.push(s.name);
        g.ids.push(s.id);
        if (s.score > g.score) { g.score = s.score; g.winRate = s.winRate; }
        return;
      }
      g = {
        key: k, play: s.play.slice(), score: s.score, winRate: s.winRate,
        features: s.features || {}, names: [s.name], ids: [s.id]
      };
      byKey[k] = g;
      groups.push(g);
    });
    // 稳定排序：同分时保持策略的原始顺序（跟牌省牌优先）
    groups.sort(function (a, b) { return b.score - a.score; });
    return groups;
  }

  // 出牌评估面板：六个策略按钮，点一下就选好那手牌
  function renderPlayEval() {
    var box = $('playEval');
    if (!box) return;
    var r = G.round;
    var show = !!r && G.pendingType === 'play' && G.pendingSeat != null &&
      !G.auto.on && !G.thinking && !G.showingTrick;
    if (!show) { box.hidden = true; box.innerHTML = ''; return; }

    var groups = groupPlayStrats(G.playStrats);
    if (!groups.length) { box.hidden = true; box.innerHTML = ''; return; }

    var ctx = r.ctx();
    var html = '<div class="pev-head"><b>出牌评估</b>' +
      '<span>' + G.playStrats.length + ' 种策略 · 共 ' + groups.length + ' 种出法</span>' +
      '<i class="pev-mem">🃏 记牌分析</i></div><div class="pev-list">';

    groups.forEach(function (g, i) {
      var label = g.names.length > 1 ? g.names[0] + ' 等 ' + g.names.length + ' 种' : g.names[0];
      var cards = describePlay(g.play, ctx);
      var title = g.names.join(' · ') + ' → ' + cards +
        '（评分 ' + g.score + ' · 胜率 ' + g.winRate + '%）';
      html += '<button class="pstrat' + (i === 0 ? ' best' : '') +
        (i === G.playEvalSel ? ' on' : '') + '" data-pev="' + i + '" title="' + title + '">' +
        '<b>' + label + (i === 0 ? '<i class="prec">推荐</i>' : '') + '</b>' +
        '<small>' + cards + ' · 评分 ' + g.score + ' · 胜率 ' + g.winRate + '%' +
        typeTagHTML(g.play, ctx) + '</small></button>';
    });
    html += '</div>';

    box.hidden = false;
    box.innerHTML = html;
    box.querySelectorAll('[data-pev]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyPlayEval(parseInt(btn.getAttribute('data-pev'), 10));
      });
    });
  }

  // 点中某个出牌策略 → 自动选好那手牌
  function applyPlayEval(i) {
    if (G.pendingSeat == null) return;
    var g = groupPlayStrats(G.playStrats)[i];
    if (!g) return;
    G.playEvalSel = i;
    G.selSeat = G.pendingSeat;
    G.selected = g.play.map(function (c) { return c.id; });
    G.recommendText = describePlay(g.play, G.round.ctx());
    G.recommendCards = g.play.slice();
    render();
  }

  // 推荐出牌：选中「出牌评估」里评分最高的那一手（等同于点第一个策略按钮）
  function hintPlay() {
    var r = G.round; var seat = G.pendingSeat;
    if (seat == null || !r) return;
    if (!G.playStrats.length) {
      G.playStrats = Bots.playStrategies(r.hands[seat], r.trickPlays, r.ctx(), seat, { memory: G.memory });
    }
    if (!G.playStrats.length) return;
    applyPlayEval(0);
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
      captured: {
        0: ((r.captured && r.captured[0]) || []).slice(),
        1: ((r.captured && r.captured[1]) || []).slice()
      },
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

    // 记下本局**真实**坐庄者与本局坐庄队：下一局庄位轮转要据此判断连任还是前进
    if (r.zhuangSeat() != null) G.dealer = r.zhuangSeat();
    G.prevDefendingTeam = r.defendingTeam;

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
    /*
     * 庄位轮转（方向与出牌轮转一致，都是逆时针 +1）：
     *   - 上一局**坐庄方获胜** → 同一位坐庄者连任，庄位不动；
     *   - 上一局**闲家夺庄** → 庄位前进一位，落到新坐庄队成员身上。
     */
    G.dealer = E.nextDealerSeat(G.dealer, G.prevDefendingTeam, G.defendingTeam);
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

    // 底牌分 / 抠底按末轮张数计分 / 底牌暗置
    var kp = rec.kittyPoints || 0, mult = rec.kittyMultiplier || 1, award = rec.kittyAwarded || kp;
    var kittyLine;
    if (rec.kittyFaceDown) {
      kittyLine = '<b>暗置 · ' + kp + ' 分未计入（无人定主 · 庄家不能拿和看底牌）</b>';
    } else if (!kp) {
      kittyLine = '<b>0 · 底牌没有分</b>';
    } else if (rec.kouDi) {
      kittyLine = '<b>+' + kp + ' × ' + mult + '（' + (TYPE_LABEL[rec.lastTrickType] || '单张') +
        '抠底 · 按末轮出牌 ' + mult + ' 张）' +
        ' = <span class="kou-di">+' + award + '</span></b>';
    } else {
      kittyLine = '<b>+' + kp + '（保底 · 按 ×1 计入）</b>';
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

    // 分牌明细：本局各队赢到的**具体**分牌（回顾的「得分情况」）
    var cap = rec.captured || null;
    html += '<div class="replay-score"><div class="score-title">分牌明细</div>';
    [0, 1].forEach(function (t) {
      html += '<div class="rs-row"><div class="rs-head">' +
        '<span class="team ' + (t === 0 ? 'team-a' : 'team-b') + '">' + (t === 0 ? '我方' : '对方') + '</span>' +
        '<b>' + rec.points[t] + ' 分</b></div>' +
        '<div class="rs-body">' + scoreDetailHTML(rec.points[t], cap ? cap[t] : null, rec.kittyMultiplier) +
        '</div></div>';
    });
    html += '</div>';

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
    renderPlayEval();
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
  // 唯一的理牌策略：
  //   1) 按「常主组 → 花色主组 → 各花色辅牌组」分块，块的先后可由用户拖动调换（G.groupOrder）；
  //   2) 辅牌组先按花色区分（一个花色一组），组内再按大小排；
  //   3) 组内方向只有两种：从大到小（默认）/ 从小到大（G.sortDir，设置里可切）；
  //   4) 最后一律用 E.typeKey 收尾 —— 强度相同的牌（各花色非主级牌同为 70000 等）
  //      靠它把同一对的两张钉在一起，保证「成对的两张牌永远相邻」。
  function sortedHand(seat) {
    var r = G.round; var ctx = r.ctx();
    var arr = r.hands[seat].slice();
    var pos = {};
    G.groupOrder.forEach(function (k, i) { if (pos[k] == null) pos[k] = i; });
    var dir = G.sortDir === 'asc' ? 1 : -1; // asc: 小 → 大；desc: 大 → 小
    arr.sort(function (a, b) {
      var oa = pos[E.sortGroupOf(a, ctx)];
      var ob = pos[E.sortGroupOf(b, ctx)];
      if (oa == null) oa = 99;
      if (ob == null) ob = 99;
      if (oa !== ob) return oa - ob;
      return (E.strength(a, ctx) - E.strength(b, ctx)) * dir || (E.typeKey(a) - E.typeKey(b));
    });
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

    var prevGrp = null;
    return sorted.map(function (c) {
      var g = groups.byId[c.id];
      // 分组键 + 组首标记：组首牌加 .grp-start（画分隔线），并作为拖拽换序的落点提示
      var grp = E.sortGroupOf(c, ctx);
      var grpStart = grp !== prevGrp;
      prevGrp = grp;
      return cardHTML(c, {
        ctx: ctx,
        selected: selectedIds.indexOf(c.id) !== -1,
        seat: seat,
        group: g ? g.kind : null,
        tag: tags[c.id] || null,
        grp: grp,
        grpStart: grpStart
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

  // ---- 分组拖拽换序：用鼠标拖动手牌，即可调换「组与组」的先后 ----
  var dragGrp = null, dropGrp = null;

  function markGroup(gid, cls, on) {
    if (!gid || !document.querySelectorAll) return;
    var list = document.querySelectorAll('#handDock .card[data-grp="' + gid + '"]');
    for (var i = 0; i < list.length; i++) list[i].classList.toggle(cls, !!on);
  }

  function clearDragMarks() {
    markGroup(dragGrp, 'dragging', false);
    markGroup(dropGrp, 'drop-target', false);
    dragGrp = null;
    dropGrp = null;
  }

  // 把 from 组整体挪到 to 组现在所在的位置（to 不动，其余依次顺延）
  function moveGroup(from, to) {
    if (!from || !to || from === to) return false;
    var order = G.groupOrder.slice();
    var fi = order.indexOf(from);
    var ti = order.indexOf(to);
    if (fi === -1 || ti === -1 || fi === ti) return false;
    order.splice(fi, 1);
    ti = order.indexOf(to);
    if (ti === -1) return false;
    order.splice(ti, 0, from);
    G.groupOrder = normalizeGroupOrder(order);
    persistSettings();
    render();
    toast('分组顺序：' + groupOrderText());
    return true;
  }

  function wireHandDrag() {
    var dock = $('handDock');
    if (!dock) return;

    function cardOf(ev) {
      var t = ev.target;
      return (t && t.closest) ? t.closest('#handDock .card[data-grp]') : null;
    }

    dock.addEventListener('dragstart', function (ev) {
      var el = cardOf(ev);
      if (!el) return;
      dragGrp = el.getAttribute('data-grp');
      dropGrp = null;
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move';
        try { ev.dataTransfer.setData('text/plain', dragGrp); } catch (e) {}
      }
      markGroup(dragGrp, 'dragging', true);
    }, false);

    dock.addEventListener('dragover', function (ev) {
      if (!dragGrp) return;
      var el = cardOf(ev);
      if (!el) return;
      var tgt = el.getAttribute('data-grp');
      if (!tgt || tgt === dragGrp) return;
      if (ev.preventDefault) ev.preventDefault();
      if (ev.dataTransfer) { try { ev.dataTransfer.dropEffect = 'move'; } catch (e) {} }
      if (dropGrp !== tgt) {
        markGroup(dropGrp, 'drop-target', false);
        dropGrp = tgt;
        markGroup(dropGrp, 'drop-target', true);
      }
    }, false);

    dock.addEventListener('drop', function (ev) {
      if (!dragGrp || !dropGrp) return;
      if (ev.preventDefault) ev.preventDefault();
      var from = dragGrp, to = dropGrp;
      clearDragMarks();
      moveGroup(from, to);
    }, false);

    dock.addEventListener('dragend', clearDragMarks, false);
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

  // ------------------------------------------------------------------
  // 大图标（路径取自 Bootstrap Icons 1.11.3，MIT 许可）
  // 用于侧栏「当前定主」展示块：渐变填充 + 发光
  // ------------------------------------------------------------------
  var ICON_PATH = {
    spade: 'M7.184 11.246A3.5 3.5 0 0 1 1 9c0-1.602 1.14-2.633 2.66-4.008C4.986 3.792 6.602 2.33 8 0c1.398 2.33 3.014 3.792 4.34 4.992C13.86 6.367 15 7.398 15 9a3.5 3.5 0 0 1-6.184 2.246 20 20 0 0 0 1.582 2.907c.231.35-.02.847-.438.847H6.04c-.419 0-.67-.497-.438-.847a20 20 0 0 0 1.582-2.907',
    heart: 'M4 1c2.21 0 4 1.755 4 3.92C8 2.755 9.79 1 12 1s4 1.755 4 3.92c0 3.263-3.234 4.414-7.608 9.608a.513.513 0 0 1-.784 0C3.234 9.334 0 8.183 0 4.92 0 2.755 1.79 1 4 1',
    diamond: 'M2.45 7.4 7.2 1.067a1 1 0 0 1 1.6 0L13.55 7.4a1 1 0 0 1 0 1.2L8.8 14.933a1 1 0 0 1-1.6 0L2.45 8.6a1 1 0 0 1 0-1.2',
    club: 'M11.5 12.5a3.5 3.5 0 0 1-2.684-1.254 20 20 0 0 0 1.582 2.907c.231.35-.02.847-.438.847H6.04c-.419 0-.67-.497-.438-.847a20 20 0 0 0 1.582-2.907 3.5 3.5 0 1 1-2.538-5.743 3.5 3.5 0 1 1 6.708 0A3.5 3.5 0 1 1 11.5 12.5',
    none: 'M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0m-4.646-2.646a.5.5 0 0 0-.708-.708l-6 6a.5.5 0 0 0 .708.708z',
    trophy: 'M2.5.5A.5.5 0 0 1 3 0h10a.5.5 0 0 1 .5.5q0 .807-.034 1.536a3 3 0 1 1-1.133 5.89c-.79 1.865-1.878 2.777-2.833 3.011v2.173l1.425.356c.194.048.377.135.537.255L13.3 15.1a.5.5 0 0 1-.3.9H3a.5.5 0 0 1-.3-.9l1.838-1.379c.16-.12.343-.207.537-.255L6.5 13.11v-2.173c-.955-.234-2.043-1.146-2.833-3.012a3 3 0 1 1-1.132-5.89A33 33 0 0 1 2.5.5m.099 2.54a2 2 0 0 0 .72 3.935c-.333-1.05-.588-2.346-.72-3.935m10.083 3.935a2 2 0 0 0 .72-3.935c-.133 1.59-.388 2.885-.72 3.935',
    star: 'M3.612 15.443c-.386.198-.824-.149-.746-.592l.83-4.73L.173 6.765c-.329-.314-.158-.888.283-.95l4.898-.696L7.538.792c.197-.39.73-.39.927 0l2.184 4.327 4.898.696c.441.062.612.636.282.95l-3.522 3.356.83 4.73c.078.443-.36.79-.746.592L8 13.187l-4.389 2.256z'
  };
  var SUIT_ICON = { S: 'spade', H: 'heart', D: 'diamond', C: 'club' };

  // 生成一个渐变填充的大图标 SVG（自带 <defs>，无外部依赖）
  function iconSVG(name, opts) {
    opts = opts || {};
    var gid = 'gi-' + name + '-' + (opts.g || 'a');
    var st = opts.stops || ['#cbd5e1', '#334155'];
    return '<svg class="big-ic' + (opts.cls ? ' ' + opts.cls : '') + '" viewBox="0 0 16 16" ' +
      'aria-hidden="true" focusable="false" role="presentation">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0.3" y2="1">' +
      '<stop offset="0" stop-color="' + st[0] + '"/><stop offset="1" stop-color="' + st[1] + '"/>' +
      '</linearGradient></defs>' +
      '<path d="' + ICON_PATH[name] + '" fill="url(#' + gid + ')"/></svg>';
  }

  var TONE_RED = ['#ffc2c9', '#e11d48'];
  var TONE_INK = ['#a5b4c4', '#0f172a'];
  var TONE_VIOLET = ['#ddd6fe', '#6d28d9'];
  var TONE_GOLD = ['#fde68a', '#f59e0b'];

  // 侧栏「当前定主」展示块：大图标 + 级牌 + 定主者 + 主牌梯队
  function renderTrumpCard() {
    var el = $('trumpCard');
    if (!el) return;
    var r = G.round;
    if (!r) { el.innerHTML = ''; return; }

    var pending = r.phase === 'dealing' || r.phase === 'declaring';
    var icon, tone, name, sub;

    if (pending) {
      icon = iconSVG('star', { g: 'gold', stops: TONE_GOLD });
      tone = 't-gold';
      name = G.thinking ? '定主思考' : '定主中';
      sub = G.thinking ? '各家正在评估手牌…' : '等待各家定主…';
    } else if (r.trumpSuit == null) {
      icon = iconSVG('none', { g: 'nt', stops: TONE_VIOLET });
      tone = 't-violet';
      name = '无主';
      sub = '主牌只有王 · 级牌' + E.rankLabel(r.trumpRank) + ' · 常主 2';
    } else {
      var s = r.trumpSuit;
      var red = E.SUIT_COLOR[s] === 'red';
      icon = iconSVG(SUIT_ICON[s], { g: red ? 'red' : 'ink', stops: red ? TONE_RED : TONE_INK });
      tone = red ? 't-red' : 't-dark';
      name = E.SUIT_NAME[s] + '主';
      sub = E.SUIT_SYMBOL[s] + ' ' + E.SUIT_NAME[s] + '为主 · 级牌 ' + E.rankLabel(r.trumpRank);
    }

    var who;
    if (pending) {
      who = '尚未定主';
    } else if (r.declarerSeat != null) {
      who = iconSVG('trophy', { g: 'gold', stops: TONE_GOLD, cls: 'mini-ic' }) +
        '<span>' + seatName(r.declarerSeat) + ' 定主 ' +
        (declCardsLabel(r.bestDeclaration) || '—') + '</span>';
    } else {
      who = iconSVG('none', { g: 'nt2', stops: TONE_VIOLET, cls: 'mini-ic' }) +
        '<span>无人定主 · 底牌暗置</span>';
    }

    el.innerHTML =
      '<div class="score-title">当前定主</div>' +
      '<div class="trump-main">' +
      '<span class="trump-icon ' + tone + '">' + icon + '</span>' +
      '<span class="trump-side">' +
      '<span class="trump-name">' + name + '</span>' +
      '<span class="trump-rank">级牌 <b>' + E.rankLabel(r.trumpRank) + '</b></span>' +
      '</span></div>' +
      '<div class="trump-sub">' + sub + '</div>' +
      '<div class="trump-who">' + who + '</div>' +
      '<div class="trump-chips">' +
      '<span class="tchip">王 恒为主</span>' +
      '<span class="tchip">常主 2</span>' +
      '</div>';
  }

  // 分牌小牌（不带 data-card-id，避免与手牌选择器冲突）
  function miniCardHTML(c) {
    if (c.joker) {
      return '<div class="card joker ' + (c.joker === 'BJ' ? 'big' : 'small') + '">' +
        '<span class="rank">' + (c.joker === 'BJ' ? '大王' : '小王') + '</span></div>';
    }
    var cls = 'card ' + (E.SUIT_COLOR[c.suit] === 'red' ? 'red' : 'black');
    return '<div class="' + cls + '"><span class="rank">' + E.rankLabel(c.rank) + '</span>' +
      '<span class="suit">' + E.SUIT_SYMBOL[c.suit] + '</span></div>';
  }

  // 分值 + 具体分牌的明细（侧栏「本局得分」与回顾弹窗共用）
  // total = 该队实际计入的分，cards = 该队赢到的分牌，mult = 抠底倍数
  function scoreDetailHTML(total, cards, mult) {
    if (!cards || !cards.length) return '<div class="sc-empty">尚无分牌</div>';
    var sum = 0;
    for (var i = 0; i < cards.length; i++) sum += E.pointValue(cards[i]);
    var cap = '牌面 ' + sum + ' 分';
    // 抠底按末轮张数计分时实际计入分 > 牌面分，补一句说明
    if (total > sum && mult > 1) cap += ' · 底牌 ×' + mult + ' +' + (total - sum) + ' 分';
    return '<div class="sc-list">' + cards.map(miniCardHTML).join('') + '</div>' +
      '<div class="sc-cap">' + cap + '</div>';
  }

  function scoreCardsHTML(team) {
    var r = G.round;
    return scoreDetailHTML(r.points[team], (r.captured && r.captured[team]) || [], r.kittyMultiplier);
  }

  // 侧栏「回顾」：所有已经结束的局，点开即可回看
  function renderReplayList() {
    var el = $('replayCard');
    if (!el) return;
    var hist = G.history || [];
    var html = '<div class="score-title">回顾 · 已结束的局</div>';

    if (!hist.length) {
      html += '<div class="rp-empty">还没有已结束的局。<br/>结束后可回看<b>出牌 / 得分 / 扣牌</b>（含扣牌前后底牌）。</div>';
    } else {
      for (var i = hist.length - 1; i >= 0; i--) {
        var rec = hist[i];
        var win = rec.winnerTeam === 0 ? '我方' : '对方';
        html += '<button type="button" class="rp-round" data-replay="' + i + '">' +
          '<span class="rr-no">第 ' + rec.round + ' 局</span>' +
          '<span class="rr-score">我方 ' + rec.points[0] + ' : ' + rec.points[1] + ' 对方</span>' +
          '<span class="rr-tag">' + win + ' +' + rec.advance + '</span>' +
          '<span class="rr-go">回顾</span>' +
          '</button>';
      }
      html += '<div class="score-sub">共 ' + hist.length + ' 局 · 累计胜局 我方 ' +
        G.stats.teamWins[0] + ' : ' + G.stats.teamWins[1] + ' 对方</div>';
    }
    el.innerHTML = html;

    el.querySelectorAll('[data-replay]').forEach(function (b) {
      b.addEventListener('click', function () {
        var i = Number(b.getAttribute('data-replay'));
        if (G.history[i]) openReplay(G.history[i]);
      });
    });
  }

  /*
   * 侧栏是**纯展示**。任何一块出错都只能让那一块空白，
   * 绝不能让 render() 中断 —— 否则 renderActionbar 不执行、定主弹窗也打不开，
   * 表现出来就是「定主功能坏了、无法定主」。
   */
  function sideSafe(fn) {
    try { fn(); } catch (e) { if (window.console && console.warn) console.warn('[侧栏渲染]', e); }
  }

  function renderSidePanel() {
    var r = G.round;
    if (!r) return;
    sideSafe(function () {
      $('scoreA').textContent = r.points[myTeam()];
      $('scoreB').textContent = r.points[1 - myTeam()];
      var sub = '目标：对方 < 80 分' +
        (r.kittyFaceDown ? ' · 底牌暗置（' + r.kittyPoints + ' 分不入局）'
          : (r.kittyPoints ? ' · 底牌 +' + r.kittyPoints : ''));
      $('scoreSub').textContent = sub;
    });
    sideSafe(function () { $('scoreCardsA').innerHTML = scoreCardsHTML(myTeam()); });
    sideSafe(function () { $('scoreCardsB').innerHTML = scoreCardsHTML(1 - myTeam()); });
    sideSafe(renderTrumpCard);
    sideSafe(renderReplayList);
    sideSafe(function () {
      var cs = $('counterSub');
      if (cs) cs.textContent = '已出 ' + G.memory.played.length + ' / 108 张';
    });
  }

  function renderActionbar() {
    var bar = $('actionbar'); var r = G.round;
    var html = '';

    if (G.thinking) {
      var thinkTxt = thinkScoreText(r);
      html += '<span class="hint">🧠 <b>定主思考</b> · 还剩 <b class="think-num">' +
        G.thinkingSec + '</b> 秒' + (thinkTxt || ' · 四家正在评估手牌…') + '</span>';
      html += '<div class="spacer"></div>';
      if (G.auto.on) html += '<button class="btn btn-ghost" id="btnAutoOff">关闭托管</button>';
      html += '<button class="btn btn-accent" id="btnThinkSkip">立即开始定主</button>';
    } else if (G.auto.on) {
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
    } else if (r && r.phase === 'declaring') {
      /*
       * 正在定主、但**轮不到你**（你是坐庄人 / 还没排到你）：
       * 必须把原因写清楚 —— 否则状态条只显示「定主」，看起来就像「定主功能坏了、窗口不弹」。
       */
      var declWhy = r.canDeclare(0)
        ? '定主进行中 · 排到你时会自动弹窗'
        : '你是<b>坐庄人</b>，本局<b>不能定主</b> · 等其余三家定主…';
      html += '<span class="hint">' + (G.centerMsg ? G.centerMsg + '　' : '') + declWhy + '</span>';
    } else {
      html += '<span class="hint">' + (G.centerMsg || G.phaseName) + '</span>';
    }
    bar.innerHTML = html;

    var btnPlay = $('btnPlay'); if (btnPlay) btnPlay.addEventListener('click', confirmHumanPlay);
    var btnHint = $('btnHint'); if (btnHint) btnHint.addEventListener('click', hintPlay);
    var btnClear = $('btnClear'); if (btnClear) btnClear.addEventListener('click', function () { G.recommendText = ''; G.recommendCards = null; G.playEvalSel = -1; clearSelection(); render(); });
    var btnAutoOff = $('btnAutoOff'); if (btnAutoOff) btnAutoOff.addEventListener('click', toggleAuto);
    var btnThinkSkip = $('btnThinkSkip');
    if (btnThinkSkip) btnThinkSkip.addEventListener('click', function () { G.thinkingSkip = true; });
  }

  // ------------------------------------------------------------------
  // 规则 / 统计 文案
  // ------------------------------------------------------------------
  // 「发牌牌风」列表文案（与 engine 的 DEAL_STYLES 同源，避免两处写死）
  function dealStyleListText() {
    return (E.dealStyles || []).map(function (s) {
      return '<b>' + s.name + '</b>（' + s.desc + '）';
    }).join(' · ');
  }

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
      '定主时会<b>列出你手里所有可以定主的组合</b>（每个都标了<b>评分</b>），压不过当前定主的会置灰并标注原因，' +
      '另有<b>「推荐定主」</b>按钮自动帮你选<b>评分最高</b>的一种。' +
      '<b>谁定主、用了哪几张牌</b>，都会显示在该玩家名字旁。' +
      '<b>状态条会写明为什么这局没弹定主窗</b>：还没轮到你 →「定主进行中 · 排到你时会自动弹窗」；' +
      '你是坐庄人 →「你是坐庄人，本局不能定主 · 等其余三家定主…」' +
      '（<b>坐庄连庄</b>时可能连续几局都是后一种状态，属正常）。</li>' +
      '<li><b>定主思考（定主前阶段）</b>：每局发完牌后<b>先走一段「定主思考」</b>，' +
      '<b>默认 15 秒</b>，在右侧「设置 → 定主思考」里可改（0 ~ 60000 毫秒，<b>填 0 直接跳过</b>）。' +
      '期间状态条会<b>倒计时</b>并显示<b>你自己的定主评分</b>，还有<b>「立即开始定主」</b>按钮可随时跳过；' +
      '<b>倒计时结束后才进入定主阶段，定主顺序与定主逻辑完全不变</b>。</li>' +
      '<li><b>定主评估（定主评分 0~100）</b>：对<b>每一个可定主组合</b>打分，<b>四位玩家共用</b>。' +
      '加分项 = <b>主花色张数 / 主花色大牌 A/K/Q/J / 主花色级牌对 / 王 / 常主2 / 缺门 / 形式二锁主</b>；' +
      '扣分项 = <b>无大牌的长副牌里窝着的分牌敞口</b>。' +
      '定主弹窗顶部给出<b>评分 + 进度条 + 结论</b>（<b>≥62 适合定主 · 45~61 可定可不定 · &lt;45 手牌偏弱</b>）' +
      '与<b>简要定主优势分析</b>（✔ 优势 / ✘ 短板），每个组合按钮各标评分；' +
      '<b>机器人评分 ≥50 才定主、评分低则不定主</b>（简单机器人 45 分 + 30% 概率）。</li>' +
      '<li><b>扣牌评估（扣牌策略评分 0~100 + 胜率估计）</b>：坐庄人取到底牌要<b>扣下 8 张</b>时，' +
      '扣牌弹窗顶部会针对<b>这手具体牌</b>给出<b>四种扣牌策略</b>，<b>四位玩家（含三个机器人）共用同一套评估</b>：' +
      '<b>留主控场</b>（保主保大牌，先把最长的副牌垫短）、' +
      '<b>造缺门</b>（整门掏空一门弱副牌，制造缺门用主毙牌抢分）、' +
      '<b>保分避险</b>（绝不把 5/10/K 扣进底牌，避免被闲家抠底多计分）、' +
      '<b>均衡不拆对</b>（成对不拆、每门至少留 2 张，垫掉单张孤牌）。' +
      '每个策略按钮都标出<b>评分（0~100）与胜率估计（10%~88%）</b>，' +
      '评分 = <b>留下的 25 张的强度</b>（主牌张数 / 主牌顶端 / 缺门 / 副牌大牌 / 成对 / 副牌短套 / 弱副牌分牌敞口）' +
      '− <b>扣进底牌的分牌风险</b>，<b>最高分者挂「推荐」</b>；' +
      '<b>点一下按钮就自动选好该策略建议的 8 张</b>，之后仍可手动调整再「确认扣牌」。' +
      '<b>机器人按难度执行</b>：简单机器人在接近最高分的策略里随机挑一种，中等 / 困难一律取评分最高的。</li>' +
      '<li><b>出牌评估（出牌策略评分 0~100 + 胜率估计）</b>：<b>轮到你出牌时</b>，操作栏上方会列出' +
      '<b>六种出牌策略</b>（与「托管」的六个策略<b>同一套</b>：' +
      '<b>跟牌省牌 / 抢分激进 / 避分防守 / 配合队友 / 控主稳打 / 随机动手</b>），' +
      '每种策略都针对<b>本轮当前手牌</b>提出一手候选，再由同一把尺子打分，' +
      '给出<b>评分（0~100）与胜率估计（25%~85%）</b>，<b>四位玩家（含三个机器人）共用同一套评估</b>。' +
      '评分看的是<b>这一手打完后本轮归我方的概率、能收多少分、会不会白送分、是否浪费大牌</b>，' +
      '并<b>优先推荐成对与拖拉机</b>（领出对子 / 拖拉机更难被单张压住，同时提示<b>不要拆对</b>）。' +
      '<b>给出相同出法的策略会合并成一个按钮</b>（如「跟牌省牌 等 3 种」），' +
      '<b>最高分挂「推荐」</b>；<b>点一下按钮就自动选好那手牌</b>，之后仍可手动调整再「出牌」，' +
      '<b>「推荐出牌」按钮 = 直接选中评分最高的那一手</b>。' +
      '<b>记牌器分析只对真人玩家与困难机器人开放</b>：它会用「哪些牌已经出过」算出<b>这手牌到底压不压得住</b>' +
      '（面板上的「🃏 记牌分析」徽标即表示当前已启用），简单 / 中等机器人不做记牌分析；' +
      '<b>机器人按难度执行</b>：简单机器人在六种候选里随机挑一种，中等 / 困难取评分最高的那一种。</li>' +
      '<li><b>第一局坐庄</b>：第一局发牌时<b>还没有「庄」，四个人都可以定主</b>；定主结束后，' +
      '<b>谁成功定主（如有改定，以改定为准），谁的对家挂「庄」</b> —— 该对家取底牌、第一个出牌，其所在队即为坐庄方；' +
      '<b>如果无人定主，则随机选一人挂「庄」</b>。' +
      '<b>坐庄轮转</b>：<b>坐庄方获胜 → 下一局还是同一位坐庄者（连任，不轮转）</b>；' +
      '<b>闲家夺庄 → 庄位前进一位</b>，落到新坐庄队成员身上；' +
      '<b>坐庄轮转方向与出牌轮转方向一致，都是逆时针</b>（0→1→2→3）。</li>' +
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
      '<li><b>理牌方式</b>（唯一策略，手牌固定分块显示）：' +
      '<b>常主组</b>（大小王 + 级数牌 + 常主2） → <b>花色主组</b>（主花色普通牌） → ' +
      '<b>各花色辅牌组</b>（♣ / ♦ / ♠ / ♥ 各一组，<b>先按花色区分、再按大小排列</b>）。' +
      '组内大小方向在<b>侧栏「设置 → 组内顺序」</b>里二选一：<b>从大到小</b>（默认）/ <b>从小到大</b>；' +
      '<b>用鼠标拖动手牌里的任意一张，就能把那一整组换到别的组的位置</b>，' +
      '拖完工具栏会显示新的分组顺序，点「<b>重置分组</b>」可恢复默认顺序。' +
      '<b>任何分组顺序、任何方向下，同一对的两张牌都始终相邻</b>，每一对都不会被拆开。</li>' +
      '<li><b>发牌牌风</b>（侧栏「设置」里可选，<b>下一局生效</b>）：' +
      '只改变四家手牌的<b>分布</b>，不改变牌的总数，也<b>不偏袒任何一家</b> —— ' +
      dealStyleListText() + '。</li>' +
      '<li><b>分牌</b>：5=5，10=10，K=10（双副共 200 分）。' +
      '侧栏「<b>本局得分</b>」除了分值，还会<b>列出具体是哪些分牌</b>' +
      '（例如我方得分 15 分 = 一个 ♥10 + 一个 ♠5），并注明<b>牌面合计</b>；' +
      '抠底按末轮张数计分时另注「底牌 ×N +M 分」。</li>' +
      '<li><b>当前定主展示</b>：侧栏顶部单独一块，用<b>大图标</b>实时展示当前定主 —— ' +
      '大号花色图标（渐变 + 发光）配<b>级牌徽章</b>，并写明<b>谁定主、用了哪几张牌</b>；' +
      '无主局显示专属图标；下方常驻「<b>王 恒为主</b>」「<b>常主 2</b>」主牌梯队提示。</li>' +
      '<li><b>抠底（底牌按末轮张数计分）</b>：末轮由 <b>闲家</b> 赢 = 抠底，底牌分按末轮<b>出牌张数</b>计：' +
      '<b>单张 ×1 · 对子 ×2 · 2连对 ×4 · 3连对 ×6 · 4连对 ×8</b>（<b>拖拉机有几张就算几倍</b>）。' +
      '坐庄方赢末轮为 <b>保底</b>，底牌分同样按 ×1 计入。</li>' +
      '<li><b>记牌</b>：点状态条“记牌”查看 108 张牌的出没情况。' +
      '<b>只有当你作为庄家真的拿到底牌时</b>，才会把扣下的 8 张标成“底牌”；' +
      '其他情况（你不是庄家、或底牌暗置）<b>一律不标注</b>，这 8 张按“未见”处理，' +
      '到<b>牌局结束</b>时在结算与回顾里展示本局底牌。</li>' +
      '<li><b>前几轮出牌</b>：状态条上的「<b>前几轮出牌</b>」按钮可随时打开，' +
      '<b>查看前面若干轮里四方各出了什么牌</b>（谁赢、本轮几分、累计比分一目了然）。' +
      '<b>默认回看 2 轮</b>，弹窗里可切到 <b>1 / 2 / 3 / 5 / 全部</b>，选择会被记住。' +
      '只统计<b>已经打完的轮次</b>，进行中的那轮仍以桌面为准。</li>' +
      '<li><b>回顾</b>：侧栏「<b>回顾 · 已结束的局</b>」会列出<b>所有已经结束的局</b>，' +
      '点任意一局即可回看该局的<b>出牌情况、得分情况（含具体是哪些分牌）和扣牌情况</b>；' +
      '每一局都<b>同时展示“扣牌前的底牌”（原始 8 张）和“扣牌后的底牌”（实际扣下的 8 张）</b>；' +
      '底牌暗置时只展示原始底牌并注明“无人取牌、无人扣牌”。' +
      '一局打完时，结算弹窗里同样提供「回顾本局」按钮。</li>' +
      '<li><b>升级分档</b>：庄家方守住（对方 &lt; 80）——0 分 <b>+3</b>(大光)、1~39 <b>+2</b>(小光)、40~79 <b>+1</b>、双上 <b>+3</b>；' +
      '闲家夺庄（≥ 80）——<b>80~119 只上台不升级</b>、120~159 <b>+1</b>、160~199 <b>+2</b>、≥200 <b>每 40 分 +1</b>；闲家双上 <b>+3</b>。</li>' +
      '<li><b>结束</b>：某队达到 <b>A</b> 级并获胜即夺冠。</li>' +
      '</ul>' +
      '<div class="rules-note"><b>说明（简化变体）</b>：本实现为“简化但忠实”的双升。相对严格赛事规则，简化了：' +
      '<b>定主</b>须同时持有王/2/级数牌、且坐庄人不能定主，机器人不会覆盖玩家已做的定主；不做“甩牌/丢牌”(throwing)；跟牌只强制“跟花色+跟张数+（有对跟对）”，' +
      '未完整实现严格的“全截/全墩”；底牌分按弃掉的 8 张计。' +
      '核心（双副、级牌、常主2、主牌梯队、单/对/拖拉机、成对与拖拉机提示、抠底按末轮张数计分、分牌、升级分档、双上）完整保留。</div>';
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
