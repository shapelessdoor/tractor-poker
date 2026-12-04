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
    stats: null,
    gameOver: false,
    lastTrickWinner: null,
    centerMsg: '',
    phaseName: '准备中',
    sortMode: 'suit',        // 'suit' | 'smart' | 'rank' 理牌方式
    trickDisplayMs: 2000,    // 每轮出完后展示时长（可配置）
    showingTrick: false,      // 是否正在展示已完成的轮次
    lastTrick: null,          // { plays, winner, points }
    recommendText: ''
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
    G.recommendText = '';
    var i = G.selected.indexOf(id);
    if (i === -1) G.selected.push(id); else G.selected.splice(i, 1);
    render();
  }

  function clearSelection() { G.selected = []; G.selSeat = null; }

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
      }
    } catch (e) {}
    $('difficulty').value = G.difficulty;
    $('sortMode').value = G.sortMode;
    $('trickDelay').value = G.trickDisplayMs;
    $('partnerBot').value = G.partnerHuman ? 'human' : 'bot';
  }

  function persistSettings() {
    try {
      localStorage.setItem('ss-settings', JSON.stringify({
        difficulty: G.difficulty, sortMode: G.sortMode,
        trickDisplayMs: G.trickDisplayMs, partnerHuman: G.partnerHuman
      }));
    } catch (e) {}
  }

  function wireStatic() {
    $('difficulty').addEventListener('change', function () { G.difficulty = $('difficulty').value; persistSettings(); toast('难度：' + this.options[this.selectedIndex].text); });
    $('partnerBot').addEventListener('change', function () { G.partnerHuman = $('partnerBot').value === 'human'; persistSettings(); startGame(); });
    $('btnRestart').addEventListener('click', startGame);
    $('btnRules').addEventListener('click', function () { buildRules(); openModal('modalRules'); });
    $('btnScore').addEventListener('click', function () { buildScoreModal(); openModal('modalScore'); });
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
    G.round = new E.Round({ defendingTeam: G.defendingTeam, trumpRank: trumpRank, dealer: G.dealer });
    G.memory = { played: [] };
    clearSelection();
    G.discardSelected = [];
    G.pendingSeat = null; G.pendingType = null; G.pendingResolve = null;
    G.lastTrickWinner = null;
    G.centerMsg = '';
    G.showingTrick = false;
    G.lastTrick = null;
    G.recommendText = '';
    setPhase('亮主中…');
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

  // --- 亮主 ---
  async function declaringPhase() {
    var r = G.round;
    var order = [];
    for (var i = 1; i <= 4; i++) order.push((r.dealer + i) % 4);
    setPhase('亮主');

    for (var idx = 0; idx < order.length; idx++) {
      var seat = order[idx];
      if (!r.canDeclare(seat)) continue;
      if (isHuman(seat)) {
        await humanDeclare(seat);
      } else {
        // 机器人不覆盖“玩家”已做的亮主（避免玩家亮主被莫名改回无主/别的花色）
        var bestSeat = r.bestDeclaration && r.bestDeclaration.seat;
        var bestIsHuman = bestSeat != null && isHuman(bestSeat);
        if (!bestIsHuman) {
          var decl = Bots.botDeclare(r.hands[seat], r.trumpRank, r.bestDeclaration, G.difficulty, seat, r.defendingTeam);
          if (decl) { r.declare(seat, decl); flashDeclare(seat, decl); }
        }
        render();
        await delay(420);
      }
    }
  }

  function flashDeclare(seat, decl) {
    G.centerMsg = seatName(seat) + ' ' + decl.label;
  }

  function humanDeclare(seat) {
    return new Promise(function (resolve) {
      var r = G.round;
      var opts = r.declarationOptions(seat).filter(function (o) {
        return !r.bestDeclaration || o.strength > r.bestDeclaration.strength;
      });
      var body = $('declareBody');
      var html = '<p style="margin-top:0;color:var(--ink-soft)">' + seatName(seat) +
        '，你是坐庄队成员，可用级牌（' + E.rankLabel(r.trumpRank) + '）亮主花色，或用王亮“无主”。当前最强亮主：' +
        (r.bestDeclaration ? r.bestDeclaration.label : '无') + '</p>';
      html += '<div class="declare-opts">';
      if (opts.length === 0) html += '<span style="color:var(--ink-soft)">无可亮选项</span>';
      opts.forEach(function (o, i) {
        html += '<button class="btn btn-accent" data-decl="' + i + '">' + o.label + '</button>';
      });
      html += '</div>';
      html += '<div class="modal-foot" style="border:none;padding:0;margin-top:8px">' +
        '<button class="btn btn-ghost" id="btnPassDeclare">不亮 / 过</button></div>';
      body.innerHTML = html;

      G.pendingType = 'declare'; G.pendingSeat = seat; G.pendingResolve = null;
      openModal('modalDeclare');

      body.querySelectorAll('[data-decl]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var o = opts[parseInt(btn.getAttribute('data-decl'), 10)];
          r.declare(seat, o);
          closeModal('modalDeclare');
          G.pendingType = null; G.pendingSeat = null;
          render(); resolve();
        });
      });
      $('btnPassDeclare').addEventListener('click', function () {
        closeModal('modalDeclare');
        G.pendingType = null; G.pendingSeat = null;
        render(); resolve();
      });
    });
  }

  // --- 底牌 ---
  async function kittyPhase() {
    var r = G.round;
    var ks = r.kittySeat();
    G.kittySeat = ks;
    r.pickupKitty();
    render();

    if (isHuman(ks)) {
      await humanKitty(ks);
    } else {
      var discard = Bots.botDiscardKitty(r.hands[ks], r.ctx(), G.difficulty);
      r.discardKitty(ks, discard);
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
      if (isHuman(seat)) {
        res = await humanPlay(seat);
        if (token !== G.token) return;
      } else {
        await delay(300);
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
      G.recommendText = '';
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
      G.recommendText = '';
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
    render();
  }

  function describePlay(cards, ctx) {
    var t = E.playType(cards, ctx);
    if (t === 'single') return '单张 ' + cardShort(cards[0]);
    if (t === 'pair') return '对子 ' + cardShort(cards[0]);
    if (t === 'tractor') return '拖拉机 ' + (cards.length / 2) + ' 连对';
    return cards.length + ' 张';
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
      winnerTeam: scoring.winnerTeam,
      advance: scoring.advance,
      reason: scoring.reason,
      levels: { 0: scoring.levels[0], 1: scoring.levels[1] }
    };
    G.history.push(record);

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
    G.dealer = (G.dealer + 1) % 4;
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
    var html =
      '<div class="result-line"><span>本局得分</span><b>我方 ' + rec.points[0] + ' : ' + rec.points[1] + ' 对方</b></div>' +
      '<div class="result-line"><span>坐庄方</span><b>' + (rec.defendingTeam === myTeam() ? '我方' : '对方') + '</b></div>' +
      '<div class="result-line"><span>主牌</span><b>' + trumpText(rec) + '</b></div>' +
      '<div class="result-line"><span>底牌分</span><b>+' + rec.kittyPoints + '</b></div>' +
      '<div class="result-line"><span>升级</span><b>' + (rec.winnerTeam === myTeam() ? '我方' : '对方') + ' +' + rec.advance + '（' + rec.reason + '）</b></div>' +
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
    if (!G.round) return;
    renderStatus();
    renderSeats();
    renderDock();
    renderTrick();
    renderSidePanel();
    renderActionbar();
  }

  function renderStatus() {
    var r = G.round;
    $('chipRound').textContent = '第 ' + G.roundNo + ' 局';
    $('chipTrump').textContent = '主牌 ' + trumpTextShort();
    $('chipLevel').textContent = '级牌 ' + E.rankLabel(r.trumpRank);
    $('chipDefending').textContent = '坐庄 ' + (r.defendingTeam === myTeam() ? '我方' : '对方');
    $('chipPhase').textContent = G.phaseName;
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

  function seatInfoHTML(seat) {
    var r = G.round; var hand = r.hands[seat];
    return '<span class="pname">' +
      (seat === 0 ? '★ ' : '') + seatName(seat) +
      ' <span class="badge badge-team-' + (teamOf(seat) === myTeam() ? 'a' : 'b') + '">' + (teamOf(seat) === myTeam() ? '我方' : '对方') + '</span>' +
      (teamOf(seat) === r.defendingTeam ? ' <span class="badge badge-zhuang">庄</span>' : '') +
      (seat === r.declarerSeat ? ' <span class="badge badge-liang">亮</span>' : '') +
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

  function handCardsHTML(seat) {
    var ctx = G.round.ctx();
    var selectedIds = (G.selSeat === seat) ? G.selected : [];
    return sortedHand(seat).map(function (c) {
      return cardHTML(c, { ctx: ctx, selected: selectedIds.indexOf(c.id) !== -1, seat: seat });
    }).join('');
  }

  function renderDock() {
    var r = G.round;
    $('myInfo').innerHTML = seatInfoHTML(0);
    $('hand0').innerHTML = handCardsHTML(0);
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
    var sub = '目标：对方 < 80 分' + (r.kittyPoints ? ' · 底牌 +' + r.kittyPoints : '');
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
  }

  function renderActionbar() {
    var bar = $('actionbar'); var r = G.round;
    var html = '';

    if (G.showingTrick) {
      html += '<span class="hint">本轮出牌展示中（' + G.trickDisplayMs + ' 毫秒），随后进入下一轮…</span>';
    } else if (G.pendingType === 'play' && G.pendingSeat != null) {
      var seat = G.pendingSeat;
      var cards = selectedCards(seat);
      var legal = E.isLegalPlay(r.hands[seat], cards, r.trickPlays, r.ctx());
      var typeName = cards.length ? (E.playType(cards, r.ctx()) || '不成牌型') : '未选牌';
      html += '<span class="hint">' + seatName(seat) + ' 出牌 · 已选 <b>' + cards.length + '</b> 张（' + typeName + '）</span>';
      if (G.recommendText) html += '<span class="recommend">推荐：' + G.recommendText + '</span>';
      html += '<div class="spacer"></div>';
      html += '<button class="btn btn-accent" id="btnHint">推荐出牌</button>';
      html += '<button class="btn btn-ghost" id="btnClear">清空</button>';
      html += '<button class="btn btn-primary" id="btnPlay"' + (legal ? '' : ' disabled') + '>出牌</button>';
    } else if (G.pendingType === 'kitty') {
      html += '<span class="hint">选择 8 张扣底牌，或点“推荐扣牌”…</span>';
    } else if (G.pendingType === 'declare') {
      html += '<span class="hint">请在弹窗中选择亮主…</span>';
    } else {
      html += '<span class="hint">' + (G.centerMsg || G.phaseName) + '</span>';
    }
    bar.innerHTML = html;

    var btnPlay = $('btnPlay'); if (btnPlay) btnPlay.addEventListener('click', confirmHumanPlay);
    var btnHint = $('btnHint'); if (btnHint) btnHint.addEventListener('click', hintPlay);
    var btnClear = $('btnClear'); if (btnClear) btnClear.addEventListener('click', function () { G.recommendText = ''; clearSelection(); render(); });
  }

  // ------------------------------------------------------------------
  // 规则 / 统计 文案
  // ------------------------------------------------------------------
  function buildRules() {
    $('rulesBody').innerHTML =
      '<ul class="rules-list">' +
      '<li><b>双副牌</b>：108 张（两副各 54 张，含小王/大王），4 人两两组队，<b>你 + 对家 = 我方</b>，右家 + 左家 = 对方。</li>' +
      '<li><b>发牌</b>：每人 25 张，留 8 张底牌；庄家方取底牌，再扣 8 张回去。</li>' +
      '<li><b>级牌</b>：每队各有等级（<b>起始 3</b>，封顶 A）。本局主牌等级 = <b>坐庄队级牌</b>。级牌始终是主牌。</li>' +
      '<li><b>常主2</b>：<b>所有 2 永远是主牌</b>（常主），2 不参与级数、不参与亮主；大小位于级牌之下、A 之上（主2 &gt; 副2）。</li>' +
      '<li><b>亮主</b>：仅坐庄队成员可亮主，用级牌亮主花色，或用王亮“无主”(NT)；更强者可反。无人亮主则无主。</li>' +
      '<li><b>主牌大小</b>：大王 &gt; 小王 &gt; 主花色级牌 &gt; 级牌 &gt; 主2 &gt; 副2 &gt; 主花色普通牌 &gt; 副牌。无主时仅王+级牌+常主2为主。</li>' +
      '<li><b>牌型</b>：单张 / 对子 / 拖拉机（连对）。领出什么，跟同花色、跟同张数，有对跟对。</li>' +
      '<li><b>分牌</b>：5=5，10=10，K=10（双副共 200 分）。底牌分计入末轮得分方。</li>' +
      '<li><b>胜负/升级</b>：庄家方让对方得分 &lt; 80 即守住；对方 ≥ 80 夺庄。升级 +1~+3；头游+二游同队“双上”+3。</li>' +
      '<li><b>结束</b>：某队达到 <b>A</b> 级并获胜即夺冠。</li>' +
      '</ul>' +
      '<div class="rules-note"><b>说明（简化变体）</b>：本实现为“简化但忠实”的双升。相对严格赛事规则，简化了：' +
      '亮主仅限坐庄队，且机器人不会覆盖玩家已做的亮主；不做“甩牌/丢牌”(throwing)；拖拉机不含级牌/王/常主2、不跨花色；跟牌只强制“跟花色+跟张数+（有对跟对）”，未完整实现严格的“全截/全墩”；' +
      '底牌分按弃掉的 8 张计；升级分档做了合理化。核心（双副、级牌、常主2、主、单/对/拖拉机、跟牌、分牌、升级、双上）完整保留。</div>';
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

    html += '<table class="score-table"><thead><tr><th>局</th><th>我方</th><th>对方</th><th>主</th><th>胜</th><th>升</th><th>级牌</th></tr></thead><tbody>';
    G.history.slice().reverse().forEach(function (h) {
      html += '<tr><td>' + h.round + '</td><td>' + h.points[0] + '</td><td>' + h.points[1] + '</td>' +
        '<td>' + (h.noTrump ? '无' : (E.SUIT_SYMBOL[h.trumpSuit] || '无')) + '</td>' +
        '<td>' + (h.winnerTeam === myTeam() ? '我' : '对') + '</td><td>+' + h.advance + '</td>' +
        '<td>' + E.rankLabel(h.levels[0]) + '/' + E.rankLabel(h.levels[1]) + '</td></tr>';
    });
    html += '</tbody></table>';
    $('scoreBody').innerHTML = html;
  }

  function closeAllModals() {
    document.querySelectorAll('.modal').forEach(function (m) { m.classList.add('hidden'); });
  }

  // ------------------------------------------------------------------
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
