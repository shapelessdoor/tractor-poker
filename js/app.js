/* ============================================================
 * 双升扑克 · 应用层（无框架，纯 DOM）
 * ============================================================ */
(function () {
  'use strict';

  var E = window.ShuangShengEngine;
  var Bots = window.ShuangShengBots;

  var SEAT_NAMES = ['你', '下家', '对家', '上家'];
  var SEAT_NAMES_2P = ['玩家1', '下家', '玩家2', '上家'];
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
    pevLevel: 0,           // 出牌评估/操作栏缩减等级：0 完整 → 1 去提示并一行 → 2 缩内容 → 3 隐藏评估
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

    // ---- 在线多人 ----
    online: false,          // 是否处在在线房间（此时 G.round 是快照门面，不是真 Round）
    mySeat: 0,              // 本机玩家的绝对座位；看客固定为 0（只用于屏幕旋转）
    isSpectator: false,     // 看客：没有手牌，但看得到四家手牌与底牌
    room: null,             // { code, token, name }
    netNames: null,         // 四个座位的玩家名（在线）
    netBots: null,          // 四个座位上坐的是不是机器人（在线，用来挂 🤖）
    netAbsent: null,        // 每个座位上的真人是否已退出房间（在线）
    netLobby: null,         // 房间大厅快照（在线，**任何阶段都带**）
    netSpectators: null,    // 看客名单（在线，只有名字，完整字段在 netLobby.spectators）
    netRoomCode: '',        // 当前房间名（在线）
    netIsHost: false,       // 本机是否房主（在线）
    lobbyWaitErr: '',       // 拉不到房间状态时的说明（房间被回收 / 令牌失效…）
    snapSeq: 0,             // 最后处理过的快照序号（丢弃迟到的旧包）
    declareSig: '',         // 定主弹窗内容签名（内容变了才重画）
    playInitSeat: null,     // 出牌评估 / 清选区时的座位（防止每次快照都清掉用户选择）
    shownResultRound: 0,    // 已经弹过结算的局号（一局只弹一次）
    savedPartnerHuman: false,

    sortDir: 'desc',                     // 组内大小方向：'desc' 从大到小 | 'asc' 从小到大
    groupOrder: E.DEFAULT_GROUP_ORDER.slice(), // 分组先后（常主 → 花色主 → 各花色辅牌），可用鼠标拖动调换
    // 双人同屏：玩家2（座位2）**自己的一份**分组先后 —— 重置 / 拖动换序只改他那手牌
    groupOrder2: E.DEFAULT_GROUP_ORDER.slice(),
    dealStyle: 'balanced',   // 发牌牌风：balanced | tractor | points | trump | single
    trickDisplayMs: 2000,    // 每轮出完后展示时长（可配置）
    declareThinkMs: 15000,   // 每局「定主思考」阶段时长（可配置，0 = 跳过）
    recentTricks: 2,         // 「前几轮出牌」默认回看几轮（0 = 全部）
    fontSize: 'std',         // 字号档位：'std' 标准 | 'large' 大 | 'xl' 特大（适老，顶栏「Aa」切换）
    // 叠放档位（设置 →「卡牌叠放」）：五个区域各自一档
    // 'strong' 强（露 30%）| 'medium' 中（露 50%，默认）| 'weak' 弱（露 80%）| 'none' 不（露 100%，不遮挡）
    stack: { table: 'medium', hand: 'medium', replay: 'medium', recent: 'medium', score: 'medium' },
    // 托管：on = 玩家1（座位0）；on2 = 玩家2（座位2，**只在双人同屏时用**）。
    // 策略 / 间隔全场共用（顶栏「设置」），只有开关按人分开。
    auto: { on: false, on2: false, intervalMs: 1200, strategy: 'follow' },
    showingTrick: false,      // 是否正在展示已完成的轮次
    lastTrick: null,          // { plays, winner, points }
    recommendText: '',
    recommendCards: null,     // 推荐出牌的具体牌（用于显示牌型标签）
    thinking: false,          // 是否处于「定主思考」阶段（本地 / 在线）
    thinkingSec: 0,           // 定主思考剩余秒数
    thinkingSkip: false,      // 兼容旧状态：提前结束思考（新流程不再使用）
    // 定主：每家本局只决定一次；本地读 G.declareActed，在线读快照门面
    declareActed: [false, false, false, false],
    declareQueue: [],         // 本地：思考期点了「立即开始定主」待弹窗的座位
    declareModalSeat: null,   // 本地：当前定主弹窗对应的座位
    earlyDeclareOpen: false,  // 在线：本机在思考期主动点按钮打开的定主弹窗
    declareDeadline: 0,       // 在线：定主思考本地截止时间（按快照剩余毫秒重锚）

    // ---- 状态条药丸：完整版 / 缩减版 ----
    sbCompact: false,         // true = 用缩减版文案（由 layoutStatusbar() 实测是否折行自动切换）
    // ---- 统一布局模式 / 降级分级（见 layoutInfo / computeLayout）----
    layout: null,             // { mode, device, orient, tier, tierName, ... } 由 refreshLayoutMode() 写入
    netStatus: null,          // 最近一次在线连接状态 { text, err }（chipRoom 药丸用）
    // ---- 第 2 步：手机布局 / 抽屉 / 触摸双人 / 看客 / 评估覆盖层 ----
    handTab: 0,               // 触摸端双人同屏当前显示的手牌：0（P1）或 2（P2）
    tabPending: null,         // 上一次自动切标签对应的待出牌座位（避免同一回合反复抢标签）
    infoOpen: false,          // 统一「本局信息」抽屉是否打开
    specOpen: true,           // 看客「四家明牌」面板展开状态
    evalOpen: false,          // 手机/PAD 横屏「推荐▾」出牌评估覆盖层是否展开
    // ---- 第 3 步：PAD 横屏可收起左侧「对局信息」栏 ----
    railCollapsed: false      // true = 左侧对局信息栏收起（仅 pad-landscape 生效）
  };

  function freshStats() {
    return { rounds: 0, teamWins: { 0: 0, 1: 0 }, totalPoints: { 0: 0, 1: 0 }, bestAdvance: { 0: 0, 1: 0 } };
  }

  // ------------------------------------------------------------------
  // 小工具
  // ------------------------------------------------------------------
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  // 在线模式下的座位称呼：坐**东**方的玩家叫「东家」，依次类推
  //   座位 0/1/2/3 = 东 / 北 / 西 / 南（原「南」「北」两位对调）
  //   DIR_KEYS 与 css 里的 .dir-e/.dir-n/.dir-w/.dir-s 一一对应，颜色跟着字走
  var ONLINE_SEAT_NAMES = ['东家', '北家', '西家', '南家'];
  var DIR_FULL = ['东', '北', '西', '南'];
  var DIR_KEYS = ['e', 'n', 'w', 's'];   // 与 css 里的 .dir-e/.dir-n/.dir-w/.dir-s 对应

  /*
   * 屏幕方位换算（在线模式的核心）：
   *   d(seat)  绝对座位 → 屏幕位置（0=下 1=右 2=上 3=左）
   *   a(pos)   屏幕位置 → 绝对座位
   * 出牌轮转始终是**逆时针**（座位 +1），所以坐在屏幕下方的人，其下一家总在**右边**。
   * 单机模式 mySeat = 0 → d(x) = x、a(x) = x，与改版前完全一致。
   */
  function d(seat) { return ((seat - G.mySeat) % 4 + 4) % 4; }
  function a(pos) { return (pos + G.mySeat) % 4; }

  // 某个座位的手牌张数：在线模式下「别人的手牌」是 null，只能看服务端给的计数
  function handCount(seat) {
    var r = G.round;
    if (!r) return 0;
    var h = r.hands && r.hands[seat];
    if (h) return h.length;
    return (r.handCounts && r.handCounts[seat]) || 0;
  }

  function seatName(seat) {
    if (G.online) return G.netNames && G.netNames[seat] || ONLINE_SEAT_NAMES[seat] || ('座位' + seat);
    return (G.partnerHuman ? SEAT_NAMES_2P : SEAT_NAMES)[seat];
  }
  function seatDirKey(seat) {
    if (!G.online) return null;
    return DIR_KEYS[((seat % 4) + 4) % 4];
  }
  // 在线模式：只有「我自己」这一手是我能操作的；看客没有手牌
  function isHuman(seat) {
    if (G.online) return !G.isSpectator && seat === G.mySeat;
    return seat === 0 || (G.partnerHuman && seat === 2);
  }
  function humanSeats() {
    if (G.online) return G.isSpectator ? [] : [G.mySeat];
    return G.partnerHuman ? [0, 2] : [0];
  }

  /* ==================================================================
   * 双人同屏的「按座位取状态」—— 玩家2 与玩家1 必须各管各的
   *   · 托管开关：G.auto.on（玩家1） / G.auto.on2（玩家2）
   *   · 分组顺序：G.groupOrder（玩家1） / G.groupOrder2（玩家2）
   * 策略、出牌间隔、组内方向仍是全场共用的一套（顶栏「设置」）。
   * 单人 / 在线一律落到玩家1 那一份上 —— 在线托管仍由服务端单开关执行。
   * ================================================================== */
  function isSeat2(seat) { return G.partnerHuman && seat === 2; }

  function autoOn(seat) { return isSeat2(seat) ? !!G.auto.on2 : !!G.auto.on; }
  function setAutoOn(seat, v) {
    if (isSeat2(seat)) G.auto.on2 = !!v; else G.auto.on = !!v;
  }
  // 当前本屏有哪些座位在托管（单人 = [0]）
  function autoSeatsOn() {
    var out = [];
    if (G.auto.on) out.push(0);
    if (G.partnerHuman && G.auto.on2) out.push(2);
    return out;
  }
  /*
   * 是否正等**某位真人**做人工决策，且这一位没开托管。
   * 操作条据此决定是给出牌按钮、还是整段显示「托管中」：
   * 托管开关现在是**按人**的（on = 玩家1 / on2 = 玩家2），
   * 双人同屏下玩家1 一托管，玩家2 这边必须照常给出牌 / 推荐出牌 / 清空，
   * 否则玩家2 会被「托管中」那一段吃掉操作条、根本没法出牌。
   * 定主 / 扣底同理 —— 等的是哪一位，就按那一位有没有托管来判。
   */
  function manualPending() {
    if (!G.round || !G.pendingType || G.pendingSeat == null) return false;
    if (!isHuman(G.pendingSeat)) return false;
    return !autoOn(G.pendingSeat);
  }

  // 定主状态：该座位本局是否已经定主 / 过。
  // 本地读 G.declareActed；在线读服务端快照门面 declareActed（权威）。
  function declareActed(seat) {
    if (seat == null) return false;
    if (G.online) return !!(G.round && G.round.declareActed && G.round.declareActed[seat]);
    return !!(G.declareActed && G.declareActed[seat]);
  }

  // 该座位现在还能不能在本局行动定主（未行动、能定主、非托管、是本机真人座位）
  function declareSeatEligible(seat) {
    if (seat == null || G.isSpectator) return false;
    var r = G.round;
    if (!r || r.phase !== 'declaring') return false;
    if (!r.canDeclare(seat)) return false;
    if (declareActed(seat)) return false;
    if (autoOn(seat)) return false;
    if (!isHuman(seat)) return false;
    return true;
  }

  // 思考阶段真人优先级高：可随时点「立即开始定主」立刻弹窗（其他玩家继续倒计时）
  function canEarlyDeclare(seat) {
    if (!G.thinking) return false;
    return declareSeatEligible(seat);
  }

  function earlyDeclareSeats() {
    if (!G.round || G.isSpectator || !G.thinking) return [];
    if (G.online) return canEarlyDeclare(G.mySeat) ? [G.mySeat] : [];
    return humanSeats().filter(function (s) { return canEarlyDeclare(s); });
  }

  // 当前是否有「我正在定主」的弹窗（在线：服务端 pending 或思考期自己主动打开；
  // 本地：openLocalDeclareModal 记录的座位）
  function declareModalSeatNow() {
    if (!G.round || G.isSpectator) return null;
    if (G.online) {
      if (G.pendingType === 'declare' && G.pendingSeat === G.mySeat) return G.mySeat;
      if (G.earlyDeclareOpen) return G.mySeat;
      return null;
    }
    return G.declareModalSeat;
  }

  // 在线定主思考倒计时：用快照里的剩余毫秒重锚到本地时钟，每秒刷新文案
  var thinkTickTimer = null;
  function stopThinkTick() {
    if (thinkTickTimer) { clearTimeout(thinkTickTimer); thinkTickTimer = null; }
  }
  function scheduleThinkTick() {
    stopThinkTick();
    if (!G.online || !G.thinking || !G.declareDeadline) return;
    thinkTickTimer = setTimeout(function tick() {
      thinkTickTimer = null;
      if (!G.online || !G.thinking) return;
      var left = G.declareDeadline - Date.now();
      var sec = Math.max(0, Math.ceil(left / 1000));
      if (sec !== G.thinkingSec) {
        G.thinkingSec = sec;
        render();
      }
      if (left > 0) scheduleThinkTick();
    }, 250);
  }
  function groupOrderOf(seat) { return isSeat2(seat) ? G.groupOrder2 : G.groupOrder; }
  function setGroupOrder(seat, order) {
    if (isSeat2(seat)) G.groupOrder2 = order; else G.groupOrder = order;
  }
  function teamOf(seat) { return E.teamOf(seat); }
  // 你 + 对家 = 队0（在线看客没有「我方」，按东 / 西 那一队显示）
  function myTeam() { return G.online ? E.teamOf(G.isSpectator ? 0 : G.mySeat) : 0; }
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

  /* ---- 第 3 步：键盘 Esc / F ----
   * Esc 只关闭「非阻断」弹窗（带 [data-close] 的规则 / 统计 / 设置 / 记牌 / 回顾 / 联网等）
   * 与统一信息抽屉；定主 / 扣底 / 结算 / 游戏结束等流程弹窗没有 [data-close]，不得被 Esc 关掉。
   * 输入控件（input / select / textarea / contenteditable）聚焦时不抢键。
   * 同时协调全屏 onFsKeydown（capture）：全屏时若还有可关闭层，Esc 先关层、不退出全屏。 */
  function keyTargetIsEditable(t) {
    if (!t) return false;
    var tag = t.tagName ? String(t.tagName).toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
    if (t.isContentEditable) return true;
    if (t.getAttribute && t.getAttribute('contenteditable') != null &&
        String(t.getAttribute('contenteditable')).toLowerCase() !== 'false') return true;
    return false;
  }

  function topDismissibleModal() {
    var list = document.querySelectorAll('.modal');
    var best = null, bestZ = -1;
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (m.classList.contains('hidden')) continue;
      if (!m.querySelector('[data-close]')) continue;   // 阻断型流程弹窗不参与
      var z = 50;
      try {
        if (window.getComputedStyle) {
          var zs = window.getComputedStyle(m).zIndex;
          if (zs && zs !== 'auto') z = parseInt(zs, 10) || 50;
        }
      } catch (e) { /* 取不到样式按默认层级 */ }
      if (z >= bestZ) { bestZ = z; best = m; }
    }
    return best;
  }

  function handleEscClose() {
    if (G.infoOpen) { closeInfoDrawer(); return true; }
    var m = topDismissibleModal();
    if (m) { closeModal(m.id); return true; }
    return false;
  }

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
  function groupOrderText(seat) {
    return groupOrderOf(seat).map(function (k) { return GROUP_NAMES[k] || k; }).join(' → ');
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
      inner = '<span class="rank">大王</span><span class="suit">★</span>';
    } else if (card.joker === 'SJ') {
      inner = '<span class="rank">小王</span><span class="suit">☆</span>';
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

  // 开关**某个座位**的托管（seat 缺省 = 玩家1）。
  // 双人同屏时两个开关互不影响；策略 / 间隔仍是全场共用的一套。
  function toggleAuto(seat) {
    if (seat == null) seat = 0;
    var next = !autoOn(seat);
    var who = G.partnerHuman ? '（' + seatName(seat) + '）' : '';
    if (G.online) {
      // 在线：托管由**服务端**执行（本机只有我这一份开关），这里只是把开关发过去
      G.auto.on = next;
      toast(next ? '已开启托管 · ' + strategyLabel() : '已关闭托管，交还给你操作');
      sendAuto();
      render();
      return;
    }
    setAutoOn(seat, next);
    if (next) {
      toast('已开启托管' + who + ' · ' + strategyLabel() + ' · 每 ' + G.auto.intervalMs + ' 毫秒出一张');
      resumeAuto(seat);
    } else {
      toast('已关闭托管' + who + '，交还给你操作');
    }
    render();
  }

  // 操作条上的「关闭托管」：本屏开着的托管一次全关（按钮只在有开关开着时才出现）
  function turnOffAllAuto() {
    if (!autoSeatsOn().length) return;
    if (G.online) { G.auto.on = false; sendAuto(); render(); toast('已关闭托管，交还给你操作'); return; }
    G.auto.on = false;
    G.auto.on2 = false;
    render();
    toast('已关闭托管，交还给你操作');
  }

  // 在线模式：把托管设置（开关 / 策略 / 间隔）交给服务端
  function sendAuto() {
    if (!G.online) return;
    act({ type: 'auto', on: G.auto.on, strategy: G.auto.strategy, intervalMs: G.auto.intervalMs });
  }

  // 打开托管时，若有正在等待玩家的人工决策，立即用托管逻辑接管。
  // seat = 刚打开托管的那个座位 —— 只接管**他自己**正在等的那一步，
  // 否则玩家2 一开托管就会把玩家1 手上没打完的牌抢走。
  function resumeAuto(fromSeat) {
    if (G.online) return;   // 在线模式由服务端托管，本地不得改牌局
    if (!G.pendingType || !G.round) return;
    if (fromSeat != null && G.pendingSeat !== fromSeat) return;
    var type = G.pendingType, seat = G.pendingSeat, resolve = G.pendingResolve;
    var r = G.round;

    if (type === 'declare') {
      closeModal('modalDeclare');
      G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
      var prevBest = r.bestDeclaration;
      var decl = Bots.botDeclare(r.hands[seat], r.trumpRank, r.bestDeclaration, G.difficulty, seat, r.defendingTeam);
      if (decl && r.declare(seat, decl)) flashDeclare(seat, decl, prevBest);
      else G.centerMsg = seatName(seat) + ' 过';
      if (!G.declareActed) G.declareActed = [false, false, false, false];
      G.declareActed[seat] = true;
      if (G.declareModalSeat === seat) G.declareModalSeat = null;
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

  // ==================================================================
  // 在线多人：房间名开桌 · WebSocket 推送 · 服务端权威
  //   - 本地只做「渲染 + 发意图」，牌局永远在服务端
  //   - 屏幕按 G.mySeat 转桌：自己永远在下方，下一家永远在右边
  // ==================================================================
  var Net = window.ShuangShengNet;
  // DIR_FULL / DIR_KEYS / ONLINE_SEAT_NAMES 统一定义在文件开头的「座位称呼」处

  // 发一个动作给服务端；被拒绝 / 断网都用 toast 说清楚
  function act(action) {
    if (!Net) { toast('在线模块未加载'); return Promise.resolve({ ok: false, error: '在线模块未加载' }); }
    return Net.act(action).then(function (res) {
      if (res && res.ok === false) toast(res.error || '服务端拒绝了这个操作');
      return res;
    }).catch(function (e) {
      toast((e && e.message) || '网络错误，操作没发出去');
      return { ok: false, error: e && e.message };
    });
  }

  function onNetStatus(text, isErr) {
    // 只记录状态，药丸文案统一由 applyStatusChips() 按完整 / 缩减版去写
    G.netStatus = { text: text || '', err: !!isErr };
    applyStatusChips();
    layoutStatusbar();           // 文案一变，是否要切缩减版 / 会不会折行都可能变
  }

  function netPhaseLabel(phase) {
    switch (phase) {
      case 'lobby': return '等待落座';
      case 'declare': return '定主中…';
      case 'kitty': return '扣底牌';
      case 'playing': return '出牌';
      case 'roundEnd': return '本局结算';
      case 'gameOver': return '游戏结束';
      default: return '连接中…';
    }
  }

  // ---- 进入在线房间（拆掉本地牌局）----
  function enterOnline(sess) {
    G.token++;                       // 掐掉本地牌局的异步循环
    // 本地「定主思考」被掐断时，thinkingPhase 会在换令牌后提前返回，
    // 不在这里清就会永远卡在 true → 在线操作栏一直显示「立即开始定主」。
    G.thinking = false; G.thinkingSkip = false; G.thinkingSec = 0;
    stopThinkTick();
    G.declareDeadline = 0;
    G.declareActed = [false, false, false, false];
    G.declareQueue = []; G.declareModalSeat = null; G.earlyDeclareOpen = false;
    G._declareModalPromise = null;
    cancelPending();
    closeAllModals();
    G.online = true;
    G.isSpectator = false;
    G.mySeat = 0;
    G.savedPartnerHuman = G.partnerHuman;
    G.partnerHuman = false;          // 在线绝不渲染「对家手牌」
    G.round = null;
    G.snapSeq = 0;
    G.history = [];
    G.currentRecord = null;
    G.gameOver = false;
    G.stats = freshStats();
    G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
    G.showingTrick = false; G.lastTrick = null; G.centerMsg = '';
    G.roundLog = [];
    G.memory = { played: [] };
    G.netNames = null; G.netLobby = null; G.netSpectators = null;
    G.netBots = null;
    G.netRoomCode = sess.code; G.netIsHost = false;
    G.netAbsent = null;
    G.lobbyWaitErr = '';
    G.phaseName = '连接中…';
    G.shownResultRound = 0;
    G.playInitSeat = null;
    G.declareSig = '';
    G.prevNetPhase = '';

    if (Net) {
      Net.state = { code: sess.code, token: sess.token, name: sess.name || '' };
      Net.online = true;
      Net.saveSession();
      Net.onState = onNetState;
      Net.onStatus = onNetStatus;
      Net.connect();
    }
    document.body.classList.add('online-mode');

    // ---- §6.2③ 快照本地缓存：握手还没回来，先用上一次的快照把牌桌画出来 ----
    // 不这么做，刷新页面会先闪一屏 startGame() 撞出来的**单机牌桌**（错的人、
    // 错的手牌），弱网时这一屏能停好几秒。
    // 画完必须把 seq 清零：缓存里的 seq 是**上一次会话**的计数，服务端重启后
    // 会从 0 重新数 —— 不清零，第一帧（seq 更小）就会被 onNetState 当成迟到的
    // 旧包丢掉，页面永远停在旧快照上。清零后任何一帧都进得来，最坏也只是被
    // 更新的那份覆盖掉。整段包在 try 里：缓存坏了就当没有，绝不能影响进房。
    if (Net && typeof Net.loadCachedState === 'function') {
      try {
        var cachedSnap = Net.loadCachedState(sess.code, sess.token);
        if (cachedSnap) { onNetState(cachedSnap); G.snapSeq = 0; }
      } catch (e) { /* 当作没有缓存，照常等服务端推首帧 */ }
    }

    render();
    toast('已加入房间 ' + sess.code);
  }

  function leaveOnline() {
    if (Net) {
      try { Net.act({ type: 'leave' }); } catch (e) {}
      Net.disconnect();
    }
    G.online = false;
    G.isSpectator = false;
    G.mySeat = 0;
    G.thinking = false; G.thinkingSkip = false; G.thinkingSec = 0;
    stopThinkTick();
    G.declareDeadline = 0;
    G.declareActed = [false, false, false, false];
    G.declareQueue = []; G.declareModalSeat = null; G.earlyDeclareOpen = false;
    G._declareModalPromise = null;
    G.room = null;
    G.round = null;
    G.netNames = null; G.netLobby = null; G.netSpectators = null; G.netRoomCode = '';
    G.netBots = null;
    G.netIsHost = false;
    G.netAbsent = null;
    G.lobbyWaitErr = '';
    G.snapSeq = 0;
    G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
    G.partnerHuman = G.savedPartnerHuman;
    G.prevNetPhase = '';
    document.body.classList.remove('online-mode', 'spec-mode');
    closeAllModals();
    startGame();
    toast('已回到单机模式');
  }

  // ---- 收到一份按我裁剪过的快照 ----
  function onNetState(snap) {
    if (!G.online || !snap) return;
    if (typeof snap.seq === 'number' && snap.seq < G.snapSeq) return;   // 迟到的旧包
    G.snapSeq = snap.seq;
    G.netRoomCode = snap.code || G.netRoomCode;
    if (snap.names) G.netNames = snap.names;
    if (snap.bots) G.netBots = snap.bots;
    // 每个座位上的真人是否已退出房间（超宽限期 → 机器人接管中）
    G.netAbsent = snap.absent || null;
    if (snap.stats) G.stats = snap.stats;
    if (snap.difficulty) {
      G.difficulty = snap.difficulty;
      var de = $('difficulty'); if (de) de.value = snap.difficulty;
    }
    if (snap.dealStyle) {
      G.dealStyle = snap.dealStyle;
      var ds = $('dealStyle'); if (ds) ds.value = snap.dealStyle;
    }
    if (typeof snap.declareThinkMs === 'number') {
      G.declareThinkMs = clampThink(snap.declareThinkMs);
      var dk = $('declareThink'); if (dk) dk.value = G.declareThinkMs;
    }

    // ---- 我是谁 ----
    var spec = !!(snap.me && snap.me.spectator);
    if (spec !== G.isSpectator) {
      G.isSpectator = spec;
      document.body.classList.toggle('spec-mode', spec);
      G.shownResultRound = 0;
      G.playInitSeat = null;
    }
    G.mySeat = (snap.me && typeof snap.me.seat === 'number' && snap.me.seat >= 0) ? snap.me.seat : 0;
    G.room = { code: snap.code, token: Net ? Net.state.token : null, name: snap.me && snap.me.name };

    /* 房间药丸完整版 = 「🌐 房名 · 身份/座位 · 名字」三段 —— 看客也**带上自己的名字**
       （me.name），与玩家版同构：缩减版正是从这三段里取房名 + 名字拼出来的。 */
    var myName = (snap.me && snap.me.name) || '';
    onNetStatus('🌐 ' + snap.code + ' · ' +
      (G.isSpectator
        ? ('👁 看客' + (myName ? ' · ' + myName : ''))
        : '你坐' + DIR_FULL[G.mySeat] + '方 · ' + seatName(G.mySeat)), false);

    var rd = snap.round;
    var prevPhase = G.prevNetPhase;
    G.prevNetPhase = snap.phase;

    // ---- 大厅：**任何阶段都带** ----
    // 牌局进行中也要能看落座方位与看客名单（否则「开局后再进房」的客户端
    // 永远拿不到 lobby → 落座大厅一直停在「正在等待房间状态」）。
    if (snap.lobby) {
      // 名字清单只是给「本房人员」卡片用的派生量，完整字段在 G.netLobby 里
      G.netLobby = snap.lobby;
      G.netSpectators = (snap.lobby.spectators || []).map(function (s) { return s.name; });
      G.netIsHost = !!snap.lobby.isHost;
      G.lobbyWaitErr = '';
    }

    if (snap.phase === 'lobby') {
      G.shownResultRound = 0;
      G.gameOver = false;
    }

    if (!rd) {
      G.round = null;
      G.pendingType = null; G.pendingSeat = null;
      G.showingTrick = false; G.lastTrick = null; G.centerMsg = '';
      G.roundLog = []; G.memory = { played: [] };
      G.playInitSeat = null; G.declareSig = '';
      G.thinking = false; G.thinkingSec = 0; G.declareDeadline = 0;
      G.declareActed = [false, false, false, false];
      G.earlyDeclareOpen = false;
      stopThinkTick();
      G.phaseName = netPhaseLabel(snap.phase);
      closeModal('modalDeclare'); closeModal('modalKitty');
    } else {
      G.round = Net.buildFacade(snap);
      G.roundNo = rd.roundNo;
      G.levels = { 0: rd.levels[0], 1: rd.levels[1] };
      G.defendingTeam = rd.defendingTeam;
      G.dealer = rd.dealer;
      G.gameOver = snap.gameOver === true;
      G.pendingType = rd.pendingType;
      G.pendingSeat = rd.pendingSeat;
      G.showingTrick = !!rd.showingTrick;
      G.lastTrick = rd.lastTrick || null;
      G.centerMsg = rd.centerMsg || '';
      G.roundLog = rd.roundLog || [];
      G.memory = { played: rd.played || [] };
      G.kittySeat = rd.kittySeat;
      // 定主状态以服务端快照为准：思考子阶段、已行动座位、本机倒计时
      G.declareActed = rd.declareActed
        ? [!!rd.declareActed[0], !!rd.declareActed[1], !!rd.declareActed[2], !!rd.declareActed[3]]
        : [false, false, false, false];
      G.thinking = !!rd.declareThinking;
      if (G.thinking) {
        var remMs = typeof rd.declareRemainingMs === 'number' ? Math.max(0, rd.declareRemainingMs) : 0;
        G.declareDeadline = Date.now() + remMs;
        G.thinkingSec = Math.max(0, Math.ceil(remMs / 1000));
        scheduleThinkTick();
      } else {
        G.declareDeadline = 0;
        G.thinkingSec = 0;
        stopThinkTick();
      }
      G.phaseName = snap.phase === 'declare'
        ? (rd.declareThinking ? '定主思考' : '定主')
        : netPhaseLabel(snap.phase);

      // 托管状态以服务端为准
      if (!G.isSpectator && snap.auto) {
        var mine = snap.auto[String(G.mySeat)];
        if (mine) {
          G.auto.on = !!mine.on;
          if (mine.strategy) G.auto.strategy = mine.strategy;
          if (mine.intervalMs) G.auto.intervalMs = mine.intervalMs;
          var asel = $('autoStrategy'); if (asel) asel.value = G.auto.strategy;
          var aint = $('autoInterval'); if (aint) aint.value = G.auto.intervalMs;
        }
      }

      // ---- 定主弹窗 ----
      // 思考期不自动弹窗；只有本人点了「立即开始定主」才提前打开。
      // 定主中机器人走完后服务端下发 pendingType='declare' 才自动弹窗。
      if (G.earlyDeclareOpen && !canEarlyDeclare(G.mySeat)) G.earlyDeclareOpen = false;
      var wantDeclare = !G.isSpectator && G.round.phase === 'declaring' && (
        (G.pendingType === 'declare' && G.pendingSeat === G.mySeat) ||
        (G.earlyDeclareOpen && canEarlyDeclare(G.mySeat))
      );
      if (!wantDeclare) {
        if (!$('modalDeclare').classList.contains('hidden')) closeModal('modalDeclare');
        G.declareSig = '';
        G.pendingResolve = null;
      } else {
        maybeOpenDeclare();
      }

      var wantKitty = G.pendingType === 'kitty' && G.pendingSeat === G.mySeat && !G.isSpectator;
      if (!wantKitty) {
        if (!$('modalKitty').classList.contains('hidden')) closeModal('modalKitty');
        G.discardSelected = []; G.kittyStrats = [];
      } else {
        maybeOpenKitty();
      }
      syncPlayInit();
    }

    // ---- 结算 / 结束（一局只弹一次）----
    if (snap.phase === 'roundEnd' || snap.phase === 'gameOver') {
      var rec = snap.record;
      if (rec && rec.round !== G.shownResultRound) {
        G.shownResultRound = rec.round;
        G.currentRecord = rec;
        pushHistory(rec);
        if (snap.phase === 'gameOver') showGameOver(snap.winnerTeam, rec);
        else showResult(rec);
      }
    } else {
      if (!$('modalResult').classList.contains('hidden')) closeModal('modalResult');
      if (!$('modalGameOver').classList.contains('hidden')) closeModal('modalGameOver');
    }

    refreshHistory(snap);

    // ---- 大厅弹窗：刚进大厅时自动打开；**只有「开局那一瞬间」才自动收起** ----
    // 旧版只要 phase !== 'lobby' 就强行关掉，于是牌局中点「在线多人」打开的
    // 大厅会被下一条快照立刻拍掉 —— 看客名单与「离开房间」根本来不及看。
    if (snap.phase === 'lobby') {
      if (prevPhase !== 'lobby') openModal('modalLobby');
      renderLobby();
    } else if (prevPhase === 'lobby' && !$('modalLobby').classList.contains('hidden')) {
      closeModal('modalLobby');
    } else if (!$('modalLobby').classList.contains('hidden')) {
      renderLobby();                 // 牌局中开着大厅 → 内容跟着快照刷新
    }

    render();
  }

  function pushHistory(rec) {
    if (!rec) return;
    for (var i = 0; i < G.history.length; i++) {
      if (G.history[i].round === rec.round) { G.history[i] = rec; return; }
    }
    G.history.push(rec);
  }

  // 回顾：以服务端落盘的记录为准（含完整 log）
  function refreshHistory(snap) {
    if (!Net || !Net.online) return;
    var want = snap.recordCount || 0;
    if (want === G._histWant && G.history.length === want) return;
    G._histWant = want;
    Net.records().then(function (json) {
      if (!Net.online) return;
      var list = (json && json.records) || [];
      G.history = list;
      // 「回顾 · 已结束的局」块已删 —— 历史只供「统计」弹窗的历史表使用，
      // 弹窗开着就顺手刷新一次，否则下次打开 buildScoreModal 会重建
      if ($('modalScore') && !$('modalScore').classList.contains('hidden')) buildScoreModal();
    }).catch(function () { /* 房间可能已关闭 */ });
  }

  // ---- 轮到我定主：打开 / 按内容签名刷新 ----
  function maybeOpenDeclare() {
    if (!G.online || !G.round || G.isSpectator) return;
    var best = G.round.bestDeclaration;
    var sig = G.mySeat + '|' + (best ? best.seat + ':' + best.strength : '-');
    var open = !$('modalDeclare').classList.contains('hidden');
    if (open && sig === G.declareSig) return;      // 内容没变就不重画
    G.declareSig = sig;
    humanDeclare(G.mySeat);
  }

  // ---- 轮到我扣底牌：打开一次即可（内容由点击驱动）----
  function maybeOpenKitty() {
    if (!G.online || !G.round || G.isSpectator) return;
    if (!$('modalKitty').classList.contains('hidden')) return;
    G.discardSelected = [];
    humanKitty(G.mySeat);
  }

  // ---- 出牌：换人时清一次选区并重算「出牌评估」----
  function syncPlayInit() {
    if (!G.online || !G.round || G.isSpectator) return;
    if (G.pendingType === 'play' && G.pendingSeat != null) {
      if (G.playInitSeat === G.pendingSeat) return;
      G.playInitSeat = G.pendingSeat;
      G.recommendText = ''; G.recommendCards = null; G.playEvalSel = -1;
      clearSelection();
      if (G.pendingSeat === G.mySeat) {
        G.playStrats = Bots.playStrategies(
          G.round.hands[G.mySeat], G.round.trickPlays, G.round.ctx(), G.mySeat, { memory: G.memory });
      } else {
        G.playStrats = [];
      }
    } else if (G.playInitSeat !== null) {
      G.playInitSeat = null;
      G.playStrats = [];
      clearSelection();
    }
  }

  // ------------------------------------------------------------------
  // 落座大厅
  // ------------------------------------------------------------------
  // 快照没到位时（刚进房、推送断了、房间被服务端回收）**主动拉一次**，
  // 免得大厅永远停在「正在等待房间状态」。2 秒内只拉一次，避免刷屏。
  var lobbyReqAt = 0;
  var lobbyRetryTimer = null;
  /** 返回 true = 已经发起了拉取；false = 被节流 / 不该拉 */
  function requestLobbyState(force) {
    if (!G.online || !Net || typeof Net.fetchState !== 'function') return false;
    var now = Date.now();
    if (!force && now - lobbyReqAt < 2000) return false;
    lobbyReqAt = now;
    Net.fetchState().then(function (snap) {
      if (!G.online || !snap) return;
      G.snapSeq = 0;                    // 主动拉回来的一定是当前最新状态
      onNetState(snap);
      if (!$('modalLobby').classList.contains('hidden')) renderLobby();
    }).catch(function (e) {
      var st = e && e.status;
      G.lobbyWaitErr = st === 404
        ? '这个房间已经被回收了（长时间没有人在线）。换一个房间，或者回到单机牌局。'
        : (st === 401
          ? '登录状态已失效，请重新加入房间。'
          : '拿不到房间状态：' + ((e && e.message) || '网络错误'));
      if (!$('modalLobby').classList.contains('hidden')) renderLobby();
    });
    return true;
  }
  /** 被节流挡下时，到点再画一次 —— 否则「正在等待」会一直挂着没人管 */
  function scheduleLobbyRetry() {
    if (lobbyRetryTimer) return;
    lobbyRetryTimer = setTimeout(function () {
      lobbyRetryTimer = null;
      if (G.online && !G.netLobby &&
        !$('modalLobby').classList.contains('hidden')) renderLobby();
    }, 2100);
  }

  function renderLobby() {
    if (!G.online) return;
    var box = $('lobbyBody');
    if (!box) return;
    var lb = G.netLobby;
    if (!lb) {
      // 还没等到房间状态 —— 给出路，而不是干等：
      //   · 有错（房间被回收 / 令牌失效）→ 明说，并允许「离开房间」；
      //   · 没错 → 拉一次快照，拉到就自己变成正常大厅。
      box.innerHTML = '<div class="lobby-wait">' +
        '<p class="hint">' + (G.lobbyWaitErr ? esc(G.lobbyWaitErr) : '正在等待房间状态…') + '</p>' +
        '<div class="modal-foot">' +
        '<button class="btn btn-ghost" id="btnLobbyQuit">离开房间</button>' +
        '<button class="btn btn-primary" id="btnLobbyRefetch"' + (G.lobbyWaitErr ? '' : ' disabled') +
        '>重新获取</button>' +
        '</div></div>';
      var bq = $('btnLobbyQuit');
      if (bq) bq.addEventListener('click', leaveOnline);
      var br = $('btnLobbyRefetch');
      if (br) br.addEventListener('click', function () { G.lobbyWaitErr = ''; requestLobbyState(true); });
      if (!G.lobbyWaitErr && !requestLobbyState()) scheduleLobbyRetry();
      return;
    }
    G.lobbyWaitErr = '';
    var running = !!G.round;              // 牌局进行中 → 大厅只读（坐下/改机器人/开始都会被服务端拒绝）

    var html = '<div class="room-line">' +
      '<span class="room-meta">房间名</span>' +
      '<b class="room-code">' + esc(G.netRoomCode) + '</b>' +
      '<span class="room-meta">把吉庆房间名发给朋友，或打开 <b>?room=' + esc(G.netRoomCode) + '</b> 直接进</span>' +
      '</div>';

    html += '<div class="lobby-seats">';
    lb.seats.forEach(function (s, i) {
      var key = DIR_KEYS[i];
      var cls = 'lobby-seat' + (s.empty ? ' free' : '') + (s.isMe ? ' me' : '') + (s.isBot ? ' bot' : '');
      var canSit = !!s.empty;                       // 空位就能坐（换位也走这里）
      if (canSit) cls += ' can-sit';
      html += '<div class="' + cls + '" data-dir="' + s.dir + '"' + (canSit ? ' data-sit="' + s.dir + '"' : '') + '>';
      if (s.isMe) html += '<span class="ls-me-tag">你</span>';
      html += '<span class="dir-badge lg dir-' + key + '">' + DIR_FULL[i] + '</span>';
      html += '<div class="ls-dir">' + s.label + '</div>';
      if (s.empty) {
        html += '<div class="ls-empty">空位</div>';
      } else {
        html += '<div class="ls-name">' + esc(s.name) + (s.isBot ? ' 🤖' : '') + '</div>';
        html += '<div class="ls-role">' + (s.isBot ? '机器人玩家' : '真人') +
          (s.isBot ? '' : (s.absent ? ' · 🤖 机器人接管中' : (s.connected ? '' : ' · 掉线'))) + '</div>';
      }
      // 只有东家（或代为主持的在座真人）能指定机器人；牌局进行中大厅只读
      var acts = [];
      if (!running && G.netIsHost && !s.isMe) {
        acts.push('<button class="btn btn-ghost" data-bot="' + s.dir + '" data-on="' +
          (s.isBot ? '0' : '1') + '">' + (s.isBot ? '改成真人' : '设为机器人') + '</button>');
      }
      if (!running && s.empty) acts.push('<button class="btn btn-primary" data-sit="' + s.dir + '">坐下</button>');
      if (!running && s.isMe) acts.push('<button class="btn btn-ghost" data-watch="1">转看客</button>');
      html += '<div class="ls-act">' + acts.join('') + '</div>';
      html += '</div>';
    });
    html += '</div>';

    // 看客名单
    var specs = lb.spectators || [];
    html += '<div class="spec-row"><span class="spec-cap">👁 看客（' + specs.length + '）· 可看到所有人的手牌与底牌</span>';
    html += specs.map(function (s) {
      return '<span class="spec-chip' + (s.isMe ? ' me' : '') + '">' + esc(s.name) + (s.isMe ? '（你）' : '') + '</span>';
    }).join('');
    html += G.isSpectator ? '<span class="spec-badge">你现在是看客</span>' : '';
    html += '</div>';

    // 主持人设置
    if (running) {
      html += '<div class="online-note">牌局进行中 · 这里只看落座与方位，点<b>离开房间</b>可回到单机牌局。</div>';
    } else if (G.netIsHost) {
      html += '<div class="online-note"><b>你是主持</b>：可以把任意方位设成<b>机器人玩家</b>（三缺一 / 二缺二都行），' +
        '四个方位都有人（或机器人）后点<b>开始</b>。难度在左上角「机器人难度」里改。</div>';
    } else {
      html += '<div class="online-note">等<b>坐东</b>的玩家指定机器人并开始。</div>';
    }

    html += '<div class="net-err" id="lobbyErr"></div>';
    html += '<div class="modal-foot" style="margin-top:10px">' +
      '<button class="btn btn-ghost" id="btnLobbyLeave">离开房间</button>' +
      (running
        ? '<span class="hint">牌局进行中</span>'
        : (G.netIsHost
          ? '<button class="btn btn-primary" id="btnLobbyStart"' + (lb.canStart ? '' : ' disabled') + '>开始游戏</button>'
          : '<span class="hint">' + (lb.ready ? '已就绪，等东家开始' : '还没坐满') + '</span>')) +
      '</div>';

    box.innerHTML = html;

    box.querySelectorAll('[data-sit]').forEach(function (b) {
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        act({ type: 'sit', dir: b.getAttribute('data-sit') });
      });
    });
    box.querySelectorAll('[data-bot]').forEach(function (b) {
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        act({ type: 'bot', dir: b.getAttribute('data-bot'), on: b.getAttribute('data-on') === '1' });
      });
    });
    var w = box.querySelector('[data-watch]');
    if (w) w.addEventListener('click', function () { act({ type: 'watch' }); });
    var st = $('btnLobbyStart');
    if (st) st.addEventListener('click', function () { act({ type: 'start' }); });
    var lv = $('btnLobbyLeave');
    if (lv) lv.addEventListener('click', leaveOnline);
  }

  // ------------------------------------------------------------------
  // 进入在线：顶栏按钮 / 建桌 / 加入 / 深链 / 断线重连
  // ------------------------------------------------------------------
  // ------------------------------------------------------------------
  // 玩家取名：真人没填昵称时，自动发一个「二字文雅词」（梅兰 / 琴棋 / 梅书 …）
  // 字池在 js/naming.js —— 7 组 × 每组 4 字 = 28 个文雅字，
  // 任取两个**不同的**字即成一个文雅词（**跨组也行**），再按 28 字固有次序排一次，
  // 共 C(28,2) = 378 种：不出倒序（兰梅）、也不出叠字（梅梅）。
  // ------------------------------------------------------------------
  function defaultPlayerName() {
    var N = (typeof window !== 'undefined' && window.ShuangShengNaming) || null;
    return (N && N.randomName()) || '玩家';
  }

  function openOnlineModal(prefill) {
    if (!Net) { toast('在线模块未加载'); return; }
    if (G.online) { openModal('modalLobby'); renderLobby(); return; }
    var ci = $('joinCode');
    if (ci && prefill) ci.value = prefill;
    var ni = $('myName');
    if (ni && !ni.value) ni.value = (Net.state && Net.state.name) || defaultPlayerName();
    openModal('modalOnline');
    renderRoomList();          // 顺手把「服务器上现有哪些房间」列出来，方便直接点着填
  }

  // ------------------------------------------------------------------
  // 房间名 = 两个吉庆字（字池见 server.js 的 AUSPICIOUS_CHARS）
  // ------------------------------------------------------------------
  function normCode(v) { return String(v == null ? '' : v).replace(/\s+/g, '').toUpperCase(); }
  function codeLen(c) { return Array.from(c).length; }

  function dirKeyOf(dir) {
    var k = String(dir || '').toLowerCase();
    return (k === 'e' || k === 'n' || k === 'w' || k === 's') ? k : 'e';
  }

  function roomSitText(r) {
    var p = [];
    p.push((r.humans || 0) + ' 真人');
    if (r.bots) p.push(r.bots + ' 机器人');
    if (r.spectators) p.push(r.spectators + ' 看客');
    if (r.openSeats) p.push('空 ' + r.openSeats + ' 位');
    p.push(netPhaseLabel(r.phase));
    if (r.roundNo > 1) p.push('第 ' + r.roundNo + ' 局');
    return p.join(' · ');
  }

  /** 加入窗里「当前服务器有的房间」列表：点一下自动填进房间名输入框 */
  function renderRoomList() {
    var box = $('roomList');
    if (!box || !Net || !Net.rooms) return;
    box.innerHTML = '<div class="room-list-head">正在读取服务器上的房间…</div>';
    Net.rooms().then(function (res) {
      var list = (res && res.rooms) || [];
      if (!list.length) {
        box.innerHTML = '<div class="room-list-head">服务器上还没有房间，点左边 <b>「开桌」</b> 开一个吧</div>';
        return;
      }
      box.innerHTML = '<div class="room-list-head">服务器上现有 <b>' + list.length + '</b> 个房间 · 点一下自动填入' +
        '<button type="button" class="btn btn-ghost room-refresh" id="btnRoomRefresh">刷新</button></div>' +
        list.map(function (r) {
          var chips = (r.seats || []).map(function (s) {
            if (!s) return '<span class="room-chip empty">空位</span>';
            return '<span class="room-chip' + (s.isBot ? ' bot' : '') + '">' +
              '<i class="dir-badge xs dir-' + dirKeyOf(s.dir) + '">' + esc(s.label) + '</i>' +
              esc(s.name) + '</span>';
          }).join('');
          return '<button type="button" class="room-item" data-room="' + esc(r.code) + '" title="点击填入房间名">' +
            '<span class="room-item-top"><b class="room-code">' + esc(r.code) + '</b>' +
            '<span class="room-meta">' + esc(roomSitText(r)) + '</span></span>' +
            '<span class="room-seats">' + chips + '</span>' +
            '</button>';
        }).join('');
      box.querySelectorAll('[data-room]').forEach(function (b) {
        b.addEventListener('click', function () {
          var ci = $('joinCode');
          if (ci) ci.value = b.getAttribute('data-room');
          var er = $('onlineErr'); if (er) er.textContent = '';
        });
      });
      var rf = $('btnRoomRefresh');
      if (rf) rf.addEventListener('click', function (ev) { ev.stopPropagation(); renderRoomList(); });
    }).catch(function () {
      box.innerHTML = '<div class="room-list-head">房间列表读取失败 ' +
        '<button type="button" class="btn btn-ghost room-refresh" id="btnRoomRetry">重试</button></div>';
      var rf2 = $('btnRoomRetry');
      if (rf2) rf2.addEventListener('click', function () { renderRoomList(); });
    });
  }

  function wireOnline() {
    var bo = $('btnOnline');
    if (bo) bo.addEventListener('click', function () {
      if (G.online) { openModal('modalLobby'); renderLobby(); }
      else openOnlineModal('');
    });

    var cr = $('btnCreateRoom');
    if (cr) cr.addEventListener('click', function () {
      var name = ($('myName').value || '').trim() || defaultPlayerName();
      cr.disabled = true;
      Net.createRoom(name).then(function (res) {
        cr.disabled = false;
        enterOnline({ code: res.code, token: res.token, name: name });
        closeModal('modalOnline');
      }).catch(function (e) {
        cr.disabled = false;
        $('onlineErr').textContent = e.message || '开桌失败';
      });
    });

    var jr = $('btnJoinRoom');
    if (jr) jr.addEventListener('click', function () {
      var code = normCode($('joinCode').value);
      var name = ($('myName').value || '').trim() || defaultPlayerName();
      if (codeLen(code) !== 2) {
        $('onlineErr').textContent = '房间名是两个吉庆字（如「吉祥」），也可以直接在下面的房间列表里点一个';
        return;
      }
      jr.disabled = true;
      Net.joinRoom(code, name).then(function (res) {
        jr.disabled = false;
        enterOnline({ code: res.code, token: res.token, name: name });
        closeModal('modalOnline');
      }).catch(function (e) {
        jr.disabled = false;
        $('onlineErr').textContent = e.message || '加入失败';
      });
    });
  }

  // 断线重连后自动回到房间（sessionStorage 里有码和令牌）
  function resumeOnline() {
    if (!Net) return;
    var sess = Net.loadSession();
    if (sess) { enterOnline(sess); return; }
    // ?room=吉庆  深链（中文会被浏览器百分号编码，先解回来）
    var m = /[?&]room=([^&]*)/.exec(location.search || '');
    if (!m) return;
    var code = m[1];
    try { code = decodeURIComponent(code); } catch (e) { /* 已经是明文 */ }
    code = normCode(code);
    if (codeLen(code) === 2) openOnlineModal(code);
  }

  // ------------------------------------------------------------------
  // 启动 / 重开
  // ------------------------------------------------------------------
  function init() {
    wireStatic();
    loadSettings();
    refreshLayoutMode();  // 统一布局模式 / L0–L3 分级写入 body（data-layout / data-tier）
    wireOnline();
    startGame();
    resumeOnline();     // 刷新页面后回到原来的房间；?room=吉庆 深链则直接打开加入框
  }

  function loadSettings() {
    try {
      var raw = localStorage.getItem('ss-settings');
      if (raw) {
        var s = JSON.parse(raw);
        if (s.difficulty) G.difficulty = s.difficulty;
        if (s.sortDir === 'asc' || s.sortDir === 'desc') G.sortDir = s.sortDir;
        if (s.groupOrder) G.groupOrder = normalizeGroupOrder(s.groupOrder);
        // 玩家2 的分组顺序（双人同屏）：老存档里没有这一项就沿用默认，两份互不相干
        if (s.groupOrder2) G.groupOrder2 = normalizeGroupOrder(s.groupOrder2);
        if (s.dealStyle && E.dealStyles.some(function (d) { return d.id === s.dealStyle; })) G.dealStyle = s.dealStyle;
        if (typeof s.trickDisplayMs === 'number') G.trickDisplayMs = s.trickDisplayMs;
        if (typeof s.partnerHuman === 'boolean') G.partnerHuman = s.partnerHuman;
        if (typeof s.autoIntervalMs === 'number') G.auto.intervalMs = s.autoIntervalMs;
        if (s.autoStrategy) G.auto.strategy = s.autoStrategy;
        if (typeof s.recentTricks === 'number') G.recentTricks = clampRecent(s.recentTricks);
        if (typeof s.declareThinkMs === 'number') G.declareThinkMs = clampThink(s.declareThinkMs);
        if (s.fontSize === 'large' || s.fontSize === 'xl') G.fontSize = s.fontSize;
        if (s.stack && typeof s.stack === 'object') {
          for (var sk = 0; sk < STACK_AREAS.length; sk++) {
            var sv = s.stack[STACK_AREAS[sk]];
            if (Object.prototype.hasOwnProperty.call(STACK_EXPOSE, sv)) G.stack[STACK_AREAS[sk]] = sv;
          }
        } else if (s.stackLevel && Object.prototype.hasOwnProperty.call(STACK_EXPOSE, s.stackLevel)) {
          // 兼容上一版「单档」存档（stackLevel）→ 五个区域统一沿用
          for (var sl = 0; sl < STACK_AREAS.length; sl++) G.stack[STACK_AREAS[sl]] = s.stackLevel;
        }
      }
    } catch (e) {}

    applyFontTier(G.fontSize);   // 先把 body 的字号档位类挂上，后面的渲染才按新字号算
    applyStackLevel();           // 叠放档位 → body 上的 --stack-<区域> 变量 + 重排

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
        difficulty: G.difficulty, sortDir: G.sortDir, groupOrder: G.groupOrder,
        groupOrder2: G.groupOrder2, dealStyle: G.dealStyle,
        trickDisplayMs: G.trickDisplayMs, partnerHuman: G.partnerHuman,
        autoIntervalMs: G.auto.intervalMs, autoStrategy: G.auto.strategy,
        recentTricks: G.recentTricks, declareThinkMs: G.declareThinkMs, fontSize: G.fontSize,
        stack: G.stack
      }));
    } catch (e) {}
  }

  /* ==================================================================
   * 移动端 / 适老改造
   *   ① layoutHands  —— 手牌自适应叠放（牌少露得多、牌多露得少）
   *   ② 字号三档     —— 顶栏「Aa」一键切换，localStorage 记住
   *   ③ 全屏切换     —— 顶栏「全屏」，浏览器不支持就整颗按钮藏起来
   *   ④ 「☰ 菜单」   —— 手机上把低频设置按钮收起来，桌面端不受影响
   *   ⑤ 触屏换组     —— 长按 400ms 拖动，替代桌面端的鼠标拖拽
   * ================================================================== */

  /* 按钮文字只写进 .tb-tx —— 图标（.tb-ic 里的内联 SVG）在另一层，
     直接写 button.textContent 会把图标一起冲掉。 */
  var FONT_LABEL = { std: '标准', large: '大', xl: '特大' };
  var FONT_NAME = { std: '标准', large: '大', xl: '特大' };

  function setBtnText(b, txt) {
    if (!b) return;
    var tx = b.querySelector ? b.querySelector('.tb-tx') : null;
    if (tx) tx.textContent = txt; else b.textContent = txt;
  }

  function applyFontTier(t) {
    if (t !== 'large' && t !== 'xl') t = 'std';
    G.fontSize = t;
    if (document.body) {
      document.body.classList.toggle('fs-large', t === 'large');
      document.body.classList.toggle('fs-xl', t === 'xl');
    }
    setBtnText($('btnFontSize'), FONT_LABEL[t]);
    refreshLayoutMode();    // 特大字号等会触发 L3 极限档 → 先刷新 data-layout / data-tier
    layoutHands();          // 字号变了，手牌的行宽与列数要重算
    layoutStatusbar();      // 药丸字号也跟着字号档变 → 状态条是否要换缩减版要重算
  }

  /* ---------------- 卡牌叠放四档（设置 →「卡牌叠放」） ----------------
   * 每张牌露出的宽度占牌宽的比例（露得越少 = 上层牌遮住下层牌越多）：
   *   强 strong = 露 30% ｜ 中 medium = 露 50%（遮一半，默认）｜ 弱 weak = 露 80% ｜ 不 none = 露 100%（不遮挡）
   * 五个区域**各自一档**（G.stack）：table 桌面区域（.trick-slot）、
   *   hand 手牌区域（手牌 + 四方看客明牌 + 双人同屏两手）、replay 回顾每轮、recent 前轮出牌
   *   （两者共用 .trick-plays，按所在弹窗区分）、score 本局得分 / 回顾分牌明细（.sc-list）。
   * CSS 侧读 body 行内样式上的 --stack-<区域>；JS 侧读 stackExpose(area)（同一套比例）。
   * 放不下时一律自动压小步长（layoutHand / layoutSpecHand / layoutTrickStacks / layoutRpStacks）。 */
  var STACK_EXPOSE = { strong: 0.30, medium: 0.50, weak: 0.80, none: 1.00 };
  var STACK_AREAS = ['table', 'hand', 'replay', 'recent', 'score'];
  var STACK_AREA_NAME = { table: '桌面区域', hand: '手牌区域', replay: '回顾每轮', recent: '前轮出牌', score: '本局得分' };
  var STACK_LEVEL_NAME = { strong: '强', medium: '中', weak: '弱', none: '不' };
  function stackExpose(area) {
    var lv = (G.stack && G.stack[area]) || 'medium';
    return Object.prototype.hasOwnProperty.call(STACK_EXPOSE, lv) ? STACK_EXPOSE[lv] : STACK_EXPOSE.medium;
  }
  function applyStackLevel() {
    if (!G.stack || typeof G.stack !== 'object') G.stack = {};
    for (var i = 0; i < STACK_AREAS.length; i++) {
      var a = STACK_AREAS[i];
      if (!Object.prototype.hasOwnProperty.call(STACK_EXPOSE, G.stack[a])) G.stack[a] = 'medium';
      if (document.body && document.body.style) {
        document.body.style.setProperty('--stack-' + a, String(stackExpose(a)));
      }
      var el = document.querySelector ? document.querySelector('[data-stack-area="' + a + '"]') : null;
      if (el) el.value = G.stack[a];
    }
    layoutHands();          // 手牌 / 看客明牌 / 牌桌出牌 / 回顾叠牌按各区档位重算
  }

  /* ---------------- ① 手牌叠放：按档位定步长 ---------------- */

  function unstackHand(handEl, cards) {
    handEl.classList.remove('hand-stack');
    handEl.classList.remove('hand-two-row');
    handEl.style.gridTemplateColumns = '';
    for (var i = 0; i < cards.length; i++) cards[i].style.zIndex = '';
  }

  /**
   * 给 #hand0 / #hand2 排一版「叠放」手牌 —— **一方的手牌永远只排一行（不折行）**。
   *
   * 算法（全部在这一处，CSS 只负责把结果画出来）：
   *   1. 平铺（gap 4px）一行放得下 → 用原来的逐张平铺（仍是一行，不折行）；
   *   2. 放不下 → 把相邻两张的**步长**压到 (可用宽 − 牌宽) / (张数 − 1)：
   *      也就是**上面的牌多遮盖一部分下面的牌**，遮挡比例随可用宽度自动调整，
   *      总宽 = (张数−1)×步长 + 牌宽 ≤ 可用宽，一行放完所有牌；
   *   3. 步长越大露得越多、越小露得越少，所以牌少露得多、牌多露得少。
   *
   * 换行与否完全由 grid 的列数决定：**正好 n 列 → 只有一行**；
   * 网格总宽 = 整行的真实视觉宽度，居中不偏，行首牌不需要负 margin 补偿。
   * 组与组之间不额外留空隙（那会把牌挤到第二行），改用 .grp-start 的左边
   * 分隔线 + 组标签来标。
   *
   * jsdom / 该行还没布局时 clientWidth 为 0 → 直接返回，一行样式都不加。
   */
  function layoutHand(handEl) {
    if (!handEl) return;
    var cards = handEl.querySelectorAll('.card');
    var n = cards.length;
    if (!n) { unstackHand(handEl, cards); return; }

    var cs = window.getComputedStyle ? window.getComputedStyle(handEl) : null;
    var padX = cs ? (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) : 4;
    /*
     * 量可用宽之前，先清掉**上一次**写进去的列宽。
     * 列宽是固定 px，而 .hand 是 flex 项（flex:1 1 auto）、min-width 取 auto =
     * 「内容最小宽度」= 各列之和 —— 一旦横屏算出 874px 的宽列，回竖屏后它就再也
     * 缩不回来（实测 430→932→430：hand0 卡在 842px，把手牌区撑出 420px 横向溢出，
     * 右边一半手牌被截掉，而且再怎么重排都修不回来 —— 因为下一次量到的还是 842）。
     * 清掉后 min-content 回到「一张牌宽」，flex 才收缩到真正的可用宽；
     * 这一步和后面写回列宽在同一个同步块里完成，中间不会发生绘制。
     */
    handEl.style.gridTemplateColumns = '';
    var avail = handEl.clientWidth - padX;
    if (!(avail > 0)) { unstackHand(handEl, cards); return; }        // 还没布局（jsdom / 隐藏行）

    var cw = cards[0].getBoundingClientRect().width;
    if (!(cw > 0)) { unstackHand(handEl, cards); return; }

    if (n <= 1) { unstackHand(handEl, cards); return; }   // 只有一张牌 → 不用叠

    /* 手机竖屏：牌多时自动折成两行（P1 L2 可读性）。
       单行按档位露出放不下（step 会被压得很窄）且张数 > 6 → 按 ceil(n/2) 列折两行，
       每行仍按档位步长叠放；两行总高交给单屏壳 layoutMobilePortrait 重新分配。
       桌面 / 横屏 / 看客不受影响，继续走下面的一行算法。 */
    var curL = layoutInfo();
    if (curL.phone && curL.portrait && n > 6) {
      var desired2 = Math.floor(cw * stackExpose('hand'));
      var fitOne = Math.floor((avail - cw) / (n - 1));
      if (fitOne < desired2) {
        var cols2 = Math.ceil(n / 2);
        if (cols2 > 1) {
          var fitTwo = Math.floor((avail - cw) / (cols2 - 1));
          var step2 = Math.min(desired2, fitTwo);
          if (step2 > cw) step2 = cw;
          if (step2 < 1) step2 = 1;
          var tmpl2 = [];
          for (var k2 = 0; k2 < cols2; k2++) tmpl2.push((k2 === cols2 - 1 ? cw : step2) + 'px');
          handEl.classList.add('hand-stack');
          handEl.classList.add('hand-two-row');
          handEl.style.gridTemplateColumns = tmpl2.join(' ');
          for (var q2 = 0; q2 < n; q2++) {
            cards[q2].style.zIndex = String(cards[q2].classList.contains('selected') ? n + 1 : q2 + 1);
          }
          return;
        }
      }
    }
    handEl.classList.remove('hand-two-row');

    /* 叠放档位直接定步长：desired = 牌宽 × 露出比例（强 20% / 中 50% / 弱 80%）；
       超出可用宽再自动压小到刚好放下 —— 任何时候都不横向溢出。
       仍是一行、不折行（一方的手牌永远只排一行）。 */
    var step = Math.floor(cw * stackExpose('hand'));
    var fit = Math.floor((avail - cw) / (n - 1));
    if (step > fit) step = fit;
    if (step > cw) step = cw;                        // 叠放态里不留缝（最多贴边）
    if (step < 1) step = 1;                          // 极窄兜底：不出现 0 / 负列宽

    var tmpl = [];
    for (var k = 0; k < n; k++) tmpl.push((k === n - 1 ? cw : step) + 'px');

    handEl.classList.add('hand-stack');
    handEl.style.gridTemplateColumns = tmpl.join(' ');
    for (var q = 0; q < n; q++) {
      // 越靠右的牌压在越上面（真实扇形）；选中的牌永远在最上层
      cards[q].style.zIndex = String(cards[q].classList.contains('selected') ? n + 1 : q + 1);
    }
  }

  /**
   * 看客面板里**一家**的明牌（.seat-hand-face）：同样叠放，**最多折成两行**。
   *   · 叠放档位直接定步长 desired = 牌宽 × 露出比例（强 20% / 中 50% / 弱 80%）；
   *   · 一行就能给出 desired → 一行（列数 = 张数）；
   *   · 一行不够宽（放不下 desired）→ 折两行（列数 = ceil(张数/2)），两行仍按 desired 排，
   *     还是放不下再自动压小到刚好放下（最多两行，绝不折第三行）。
   * 列数 / 步长写进 grid-template-columns（列宽 = 步长，最后一列 = 牌宽）。
   */
  function layoutSpecHand(face) {
    if (!face) return;
    var cards = face.querySelectorAll('.card');
    var n = cards.length;
    /* 量可用宽之前先清掉上一次写进去的列宽（与 layoutHand 同一个道理）：
       固定 px 的 grid-template-columns 一旦让 .seat-hand-face 的宽度被上一次
       （比如横屏）的列宽钉住，转屏后它量到的还是旧宽 → 这一家永远缩不回来。
       清掉后宽度回到父级的 100%，再按当前宽度重算。 */
    face.style.gridTemplateColumns = '';
    if (!n) return;
    var avail = face.clientWidth;
    if (!(avail > 0)) return;                        // 还没布局（jsdom / 面板隐藏）
    var cw = cards[0].getBoundingClientRect().width;
    if (!(cw > 0)) return;

    var desired = Math.max(1, Math.floor(cw * stackExpose('hand')));
    var cols, step;
    var fit1 = n > 1 ? Math.floor((avail - cw) / (n - 1)) : cw;
    if (n <= 1 || fit1 >= desired) {                 // 一行就给得出 desired → 一行
      cols = n; step = n > 1 ? desired : cw;
    } else {                                         // 一行放不下 desired → 折两行（最多两行）
      cols = Math.ceil(n / 2);
      var fit2 = cols > 1 ? Math.floor((avail - cw) / (cols - 1)) : cw;
      step = Math.min(desired, fit2);
      if (step < 1) step = 1;
    }
    if (step > cw) step = cw;
    var tmpl = [];
    for (var k = 0; k < cols; k++) tmpl.push((k === cols - 1 ? cw : step) + 'px');
    face.style.gridTemplateColumns = tmpl.join(' ');
  }

  function layoutSpecHands() {
    // 看客四家明牌：**逐家都重排**（转屏 / 字号切换 / 整块重渲染之后都走这里，不是只排第一家）
    var faces = document.querySelectorAll ? document.querySelectorAll('#specHands .seat-hand-face') : [];
    for (var i = 0; i < faces.length; i++) layoutSpecHand(faces[i]);
  }

  function layoutHands() {
    layoutHand($('hand0'));
    layoutHand($('hand2'));
    layoutSpecHands();      // 看客的四家明牌也随视口重排（叠放，1~2 行）
    layoutTrickStacks();    // 牌桌出牌区（.trick-slot）：档位步长 + 超出中央格自动压小
    layoutRpStacks();       // 回顾 / 前几轮出牌每格出牌：同上
  }

  /* 牌桌出牌区（.trick-slot）：同一方多张牌按叠放档位排步长；每格再按可用宽自动压小 ——
     「弱」档 8 张连对也不顶出中央格。左右两家各占一边 → 上限取半宽（留 24px 免得两家相碰），
     上下两家可占满中央格。写的是行内 --trick-step-x（CSS 没写时按牌宽 × 露出比例兜底）。 */
  function layoutTrickStacks() {
    var area = $('trickArea'); if (!area) return;
    var avail = area.clientWidth; if (!(avail > 0)) return;   // jsdom / 未布局
    var slots = area.querySelectorAll ? area.querySelectorAll('.trick-slot') : [];
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      var cards = slot.querySelectorAll('.card');
      var n = cards.length;
      if (n < 2) { slot.style.removeProperty('--trick-step-x'); continue; }
      var cw = cards[0].getBoundingClientRect().width;
      if (!(cw > 0)) { slot.style.removeProperty('--trick-step-x'); continue; }
      var side = slot.classList.contains('slot-left') || slot.classList.contains('slot-right');
      var cap = side ? Math.max(cw, (avail - 24) / 2) : avail;
      var desired = Math.floor(cw * stackExpose('table'));
      var fit = Math.floor((cap - cw) / (n - 1));
      var step = Math.min(desired, fit);
      if (step > cw) step = cw;
      if (step < 1) step = 1;
      slot.style.setProperty('--trick-step-x', step + 'px');
    }
  }

  /* 回顾 / 前几轮出牌里每格出牌（.trick-plays .rp-cards）：按档位排步长，超出格子剩下的宽
     自动压小（.rp-cards 设了 flex:1 1 0; min-width:0 才量得到可用宽；弹窗没开时量不到 → 跳过，
     CSS 默认仍按档位比例排）。 */
  function layoutRpStacks() {
    var boxes = document.querySelectorAll ? document.querySelectorAll('.trick-plays .rp-cards') : [];
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      var cards = box.querySelectorAll('.card');
      var n = cards.length;
      if (n < 2) { box.style.removeProperty('--rp-step-x'); continue; }
      var cw = cards[0].getBoundingClientRect().width;
      var avail = box.clientWidth;
      if (!(cw > 0) || !(avail > 0)) continue;
      // 回顾每轮 / 前轮出牌共用 .trick-plays，按所在弹窗分档（默认回顾）
      var area = (box.closest && box.closest('#modalRecent')) ? 'recent' : 'replay';
      var desired = Math.floor(cw * stackExpose(area));
      var fit = Math.floor((avail - cw) / (n - 1));
      var step = Math.min(desired, fit);
      if (step > cw) step = cw;
      if (step < 1) step = 1;
      box.style.setProperty('--rp-step-x', step + 'px');
    }
  }

  /* ---------------- ③ 全屏 ----------------
   * **退出全屏只能点顶栏那颗按钮**，其余出口一并堵上（fsByButton 是唯一放行闸门，
   * 只有按钮调用 exitFullscreen 之前才会置 true）：
   *   · ESC —— capture 阶段 preventDefault + stopPropagation。应用本身没有任何
   *             ESC 逻辑（不拿它关弹窗），所以不会误伤。再配合 Keyboard Lock
   *             （navigator.keyboard.lock(['Escape'])）把 ESC 真正交给页面；
   *             规范强制浏览器保留「长按 ESC 约 2 秒」这个逃生口，挡不住，
   *             由下面的 fsReenter() 立刻拉回来。
   *   · 浏览器自带的退出提示 / ✕、手机顶部下滑、切走标签页等 —— 这些 UI 在页面之外，
   *             页面挡不住，只能在 fullscreenchange 里认出「不是按钮让它退的」，
   *             立刻 requestFullscreen() 拉回去。
   *   · 顶边下滑手势 —— 全屏期间只拦「从屏幕上缘（clientY≤64）起手」的 touchmove，
   *             页面内部滚动（弹窗 / 侧栏 / 手牌）起手点在别处，照常放行。
   * 拉回有 10 秒窗口限速（最多 5 次），避免和浏览器死磕成死循环。 */
  var fsByButton = false;   // 本次退出是按钮发起的 → fullscreenchange 放行
  var fsReenterWin = 0;     // 拉回限速窗口的起点
  var fsReenterN = 0;       // 窗口内已拉回次数（≥5 就不再试）
  var fsGaveUp = false;     // 已经放弃拉回并提示过（同一窗口内只提示一次）
  var fsKeyLocked = false;  // Keyboard Lock 是否已成功锁上
  var fsTouchBound = false; // 顶缘 touchmove 拦截是否挂在 document 上

  function fsSupported() {
    var de = document.documentElement;
    return !!(de && (de.requestFullscreen || de.webkitRequestFullscreen));
  }
  function fsOn() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }
  function renderFullscreenBtn() {
    var b = $('btnFullscreen');
    if (!b) return;
    if (!fsSupported()) { b.hidden = true; return; }
    b.hidden = false;
    // 不用 ⛶ 这类符号字：部分字体里没有对应字形，会渲染成一个空方块（豆腐块）。
    // 文字只写 .tb-tx，图标（四角箭头 SVG）在 .tb-ic 里，别用整颗 textContent 冲掉它。
    setBtnText(b, fsOn() ? '退出全屏' : '全屏');
    b.title = fsOn() ? '退出浏览器全屏（只能点这里退出）' : '浏览器全屏显示，再点一次退出全屏';
    b.setAttribute('aria-pressed', fsOn() ? 'true' : 'false');
  }

  /* Keyboard Lock：把 ESC 从浏览器手里接过来（配合上面的 keydown 拦截）。
     Chrome ≥130 可能要权限；不支持 / 被拒就当没这层，静默降级，别弹错。 */
  function fsLockKeys() {
    if (fsKeyLocked) return;
    try {
      if (!navigator.keyboard || !navigator.keyboard.lock) return;
      var p = navigator.keyboard.lock(['Escape']);
      if (p && p.then) p.then(function () { fsKeyLocked = true; }, function () { /* 拒了就算了 */ });
    } catch (e) { /* 浏览器不支持 */ }
  }
  function fsUnlockKeys() {
    if (!fsKeyLocked) return;
    fsKeyLocked = false;
    try {
      if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
    } catch (e) { /* 同上 */ }
  }

  /* 「非按钮退出」→ 拉回全屏。10 秒窗口内最多 5 次，试不动就放弃并告诉用户出路。 */
  function fsReenter() {
    var now = Date.now();
    if (now - fsReenterWin > 10000) { fsReenterWin = now; fsReenterN = 0; fsGaveUp = false; }
    if (fsReenterN >= 5) {
      if (!fsGaveUp) { fsGaveUp = true; toast('全屏只能用顶栏「退出全屏」按钮进出'); }
      return;
    }
    fsReenterN++;
    var de = document.documentElement;
    var fn = de.requestFullscreen || de.webkitRequestFullscreen;
    if (!fn) return;
    try {
      var p = fn.call(de);
      if (p && p.catch) p.catch(function () { toast('全屏只能用顶栏「退出全屏」按钮进出'); });
    } catch (e) { toast('全屏只能用顶栏「退出全屏」按钮进出'); }
  }

  /* 顶缘 touchmove 拦截**只在全屏期间**挂上：平时不给 document 挂非 passive 监听，
     免得弹窗 / 侧栏的触摸滚动白白多过一道主线程。 */
  function fsBindTouch(bind) {
    if (bind === fsTouchBound) return;
    fsTouchBound = bind;
    try {
      if (bind) document.addEventListener('touchmove', onFsTouchMove, { passive: false });
      else document.removeEventListener('touchmove', onFsTouchMove);
    } catch (e) { /* 浏览器不认 options 对象就忽略 */ }
  }

  function onFullscreenChange() {
    renderFullscreenBtn();
    if (fsOn()) { fsLockKeys(); fsBindTouch(true); return; }
    fsUnlockKeys();
    fsBindTouch(false);
    if (fsByButton) { fsByButton = false; return; }   // 按钮发起的退出 → 放行
    fsReenter();                                      // 其余一律拉回
  }

  function onFsKeydown(e) {
    if (!fsOn()) return;                              // 非全屏时 ESC 行为不变
    if (e.key === 'Escape' || e.key === 'Esc' || e.keyCode === 27) {
      // 全屏下若还有可关闭的抽屉 / 非阻断弹窗：阻止浏览器默认的退出全屏，
      // 但不 stopPropagation —— 放行给全局 Esc 处理器先把该层关掉。
      if (!keyTargetIsEditable(e.target) && (G.infoOpen || topDismissibleModal())) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function onFsTouchMove(e) {
    if (!fsOn() || !e.touches || !e.touches.length) return;
    if (e.touches[0].clientY <= 64) e.preventDefault();   // 只拦屏幕顶缘起手的下滑
  }

  function toggleFullscreen() {
    try {
      if (fsOn()) {
        var ex = document.exitFullscreen || document.webkitExitFullscreen;
        if (ex) { fsByButton = true; ex.call(document); }
      } else {
        var de = document.documentElement;
        var p = (de.requestFullscreen || de.webkitRequestFullscreen).call(de);
        if (p && p.catch) p.catch(function () { toast('浏览器不允许进入全屏'); });
      }
    } catch (e) { toast('这个浏览器不支持全屏'); }
  }

  /* ---------------- ⑤ 触屏换组：长按 400ms 进入，拖到目标组松手 ---------------- */
  function wireTouchGroupDrag() {
    var dock = $('handDock');
    if (!dock || !dock.addEventListener) return;
    var timer = null, srcGrp = null, tgtGrp = null, srcSeat = null, tgtSeat = null,
      active = false, sx = 0, sy = 0;

    function cardUnder(x, y) {
      var el = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
      var card = (el && el.closest) ? el.closest('#handDock .card[data-grp]') : null;
      // 只能落在**同一手牌**上：双人同屏时两手牌的组名是同一套，不判座位会跨手换组
      return (card && seatOfCard(card) === srcSeat) ? card : null;
    }
    function reset() {
      if (timer) { clearTimeout(timer); timer = null; }
      clearDragMarks();
      srcGrp = null; tgtGrp = null; srcSeat = null; tgtSeat = null; active = false;
    }

    dock.addEventListener('touchstart', function (ev) {
      if (!ev.touches || ev.touches.length !== 1) return;
      var t = ev.touches[0];
      var el = (t.target && t.target.closest) ? t.target.closest('#handDock .card[data-grp]') : null;
      if (!el) return;
      sx = t.clientX; sy = t.clientY;
      srcGrp = null; tgtGrp = null; srcSeat = null; tgtSeat = null; active = false;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        srcGrp = el.getAttribute('data-grp');
        srcSeat = seatOfCard(el);
        if (!srcGrp) return;
        active = true;
        markGroup(srcGrp, 'dragging', true, srcSeat);
        if (navigator.vibrate) { try { navigator.vibrate(15); } catch (e) {} }
        toast('已选中这一组，手指滑到要交换的组上松手');
      }, 400);
    }, { passive: true });

    dock.addEventListener('touchmove', function (ev) {
      if (!ev.touches || !ev.touches.length) return;
      var t = ev.touches[0];
      if (!active) {
        // 还没进换组状态：手指一挪就取消长按，让页面照常滚动
        if (timer && (Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10)) reset();
        return;
      }
      if (ev.cancelable) ev.preventDefault();     // 换组途中不许把页面滚走
      var el = cardUnder(t.clientX, t.clientY);
      var g = el ? el.getAttribute('data-grp') : null;
      if (g === srcGrp) g = null;
      if (g !== tgtGrp) {
        markGroup(tgtGrp, 'drop-target', false, tgtSeat);
        tgtGrp = g;
        tgtSeat = (g == null) ? null : srcSeat;
        markGroup(tgtGrp, 'drop-target', true, tgtSeat);
      }
    }, { passive: false });

    function endTouch() {
      if (active && srcGrp && tgtGrp) moveGroup(srcGrp, tgtGrp, srcSeat);
      reset();
    }
    dock.addEventListener('touchend', endTouch, { passive: true });
    dock.addEventListener('touchcancel', reset, { passive: true });
  }

  function wireStatic() {
    $('difficulty').addEventListener('change', function () {
      G.difficulty = $('difficulty').value; persistSettings();
      if (G.online) { act({ type: 'settings', difficulty: G.difficulty }); return; }
      toast('难度：' + this.options[this.selectedIndex].text);
    });
    $('partnerBot').addEventListener('change', function () {
      if (G.online) { $('partnerBot').value = G.partnerHuman ? 'human' : 'bot'; toast('在线模式：搭档由房间里的真人决定'); return; }
      G.partnerHuman = $('partnerBot').value === 'human'; persistSettings(); startGame();
    });
    // 「重新开始」按钮已从顶栏删掉（重开一局仍可从「本局结算 / 游戏结束」弹窗进入）
    $('btnRules').addEventListener('click', function () { buildRules(); openModal('modalRules'); });
    $('btnScore').addEventListener('click', function () { buildScoreModal(); openModal('modalScore'); });
    // 记牌 / 前几轮出牌：右栏那两颗（#btnCounter / #chipRecent）已随右栏清空删除，
    // 状态条上的同名药丸是**唯一**入口，打开的仍是原来那两个弹窗。
    $('chipCounter').addEventListener('click', function () { buildCounter(); openModal('modalCounter'); });
    $('chipRecentTop').addEventListener('click', function () { buildRecent(); openModal('modalRecent'); layoutRpStacks(); });
    // 状态条「得分」药丸：点开与左栏「本局得分」同款的明细弹窗
    $('chipScore').addEventListener('click', function () { buildLiveScore(); openModal('modalLiveScore'); });
    // 状态条「主牌」药丸：统一「本局信息」抽屉（当前定主 / 得分明细 / 局数 · 坐庄 · 房间 · 人员）
    if ($('chipTrump')) $('chipTrump').addEventListener('click', openInfoDrawer);
    if ($('btnInfoDrawerClose')) $('btnInfoDrawerClose').addEventListener('click', closeInfoDrawer);
    if ($('infoDrawerBackdrop')) $('infoDrawerBackdrop').addEventListener('click', closeInfoDrawer);
    // 触摸端双人同屏 P1 / P2 标签
    ['handTab0', 'handTab2'].forEach(function (id) {
      var b = $(id);
      if (!b) return;
      b.addEventListener('click', function () {
        var seat = b.getAttribute('data-hand-tab') === '2' ? 2 : 0;
        if (!G.partnerHuman) return;
        G.handTab = seat;
        // 不覆盖 tabPending：同一回合内用户仍可手动切到另一手查看，
        // 直到「待出牌座位」再次变化才会自动切回。
        renderDock();
        layoutStatusbar();
      });
    });
    // 看客「四家明牌」折叠 / 展开
    if ($('btnSpecToggle')) $('btnSpecToggle').addEventListener('click', function () {
      G.specOpen = !G.specOpen;
      var box = $('specPanel');
      if (box) box.hidden = !G.specOpen;
      var btn = $('btnSpecToggle');
      if (btn) {
        btn.textContent = G.specOpen ? '收起明牌' : '展开明牌';
        btn.setAttribute('aria-expanded', G.specOpen ? 'true' : 'false');
      }
      layoutStatusbar();
      layoutHands();
    });
    // 手机横屏：「推荐▾」出牌评估覆盖层
    if ($('btnEvalToggle')) $('btnEvalToggle').addEventListener('click', function () {
      G.evalOpen = !G.evalOpen;
      syncEvalToggle();
    });
    // 状态条「房间」药丸：自动重连失败（或断线重连中）时点它 → 按原房间立刻重连
    if ($('chipRoom')) $('chipRoom').addEventListener('click', onChipRoomClick);
    // 顶栏「设置」：机器人难度 / 对家 / 每轮展示 / 定主思考 / 发牌牌风 / 组内顺序 /
    // 托管间隔 / 托管策略 —— 所有设置项都收在这一个弹窗里（id 未变，下面的接线照旧生效）
    $('btnSettings').addEventListener('click', function () { openModal('modalSettings'); });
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
    // 重置分组顺序（把拖乱的组恢复成 默认顺序）—— 玩家1 / 玩家2 各管各的
    $('btnSortHand').addEventListener('click', function () { resetGroupOrder(0); });
    if ($('btnSortHand2')) $('btnSortHand2').addEventListener('click', function () { resetGroupOrder(2); });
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
      if (G.online) { act({ type: 'settings', dealStyle: G.dealStyle }); return; }
      toast('发牌牌风：' + info.name + ' · ' + info.desc + '（下一局生效）');
    });

    // 卡牌叠放：五个区域（桌面 / 手牌 / 回顾每轮 / 前轮出牌 / 本局得分）各一档，一改立刻重排 + 记住
    document.querySelectorAll('#modalSettings [data-stack-area]').forEach(function (el) {
      el.addEventListener('change', function () {
        var area = el.getAttribute('data-stack-area');
        if (!G.stack) G.stack = {};
        G.stack[area] = el.value;
        applyStackLevel();
        persistSettings();
        toast('卡牌叠放 · ' + (STACK_AREA_NAME[area] || area) + '：' + (STACK_LEVEL_NAME[G.stack[area]] || '中'));
      });
    });

    // 每轮展示时长（可配置）
    $('trickDelay').addEventListener('change', function () {
      var v = parseInt($('trickDelay').value, 10);
      if (isNaN(v)) v = 2000;
      G.trickDisplayMs = Math.max(0, Math.min(10000, v));
      $('trickDelay').value = G.trickDisplayMs;
      persistSettings();
    });

    // 定主思考阶段时长（可配置，默认 15 秒，0 = 跳过；在线由房间设置统一广播）
    var dkEl = $('declareThink');
    if (dkEl) dkEl.addEventListener('change', function () {
      var v = clampThink(dkEl.value);
      var prev = G.declareThinkMs;
      G.declareThinkMs = v;
      dkEl.value = v;
      if (G.online) {
        act({ type: 'settings', declareThinkMs: v }).then(function (res) {
          if (res && res.ok === false) {
            G.declareThinkMs = prev;
            dkEl.value = prev;
            return;
          }
          persistSettings();
          toast(v === 0 ? '已关闭「定主思考」阶段' : '定主思考：每局 ' + (v / 1000) + ' 秒');
        });
        return;
      }
      persistSettings();
      toast(v === 0 ? '已关闭「定主思考」阶段' : '定主思考：每局 ' + (v / 1000) + ' 秒');
    });

    // 关闭模态
    document.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { closeModal(b.getAttribute('data-close')); });
    });

    // PAD 横屏：收起 / 展开左侧「对局信息」栏（状态存 G.railCollapsed，转屏保留）
    if ($('btnRailToggle')) $('btnRailToggle').addEventListener('click', function () {
      G.railCollapsed = !G.railCollapsed;
      syncRailToggle();
      layoutHands();
      layoutPevBar();
      layoutTrickStacks();
    });

    // 第 3 步：全局键盘 —— Esc 关闭信息抽屉 / 非阻断弹窗；F 切换全屏
    document.addEventListener('keydown', function (e) {
      var k = e.key || '';
      if (k === 'Escape' || k === 'Esc' || e.keyCode === 27) {
        if (keyTargetIsEditable(e.target)) return;
        if (handleEscClose()) { e.preventDefault(); }
        return;
      }
      if ((k === 'f' || k === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.repeat || keyTargetIsEditable(e.target)) return;
        if (!fsSupported()) return;
        e.preventDefault();
        toggleFullscreen();
      }
    });

    // 看客「看底牌」按钮 + #modalSpecKitty 底牌弹窗已按需求隐藏下线，
    // 这里不再有开合接线（原先：$('btnSpecKitty') → openModal('modalSpecKitty')）

    // 自动托管（玩家1 / 玩家2 各一颗，开关互不影响）
    $('btnAuto').addEventListener('click', function () { toggleAuto(0); });
    if ($('btnAuto2')) $('btnAuto2').addEventListener('click', function () { toggleAuto(2); });
    $('autoStrategy').addEventListener('change', function () {
      G.auto.strategy = $('autoStrategy').value;
      persistSettings();
      sendAuto();
      render();
      toast('托管策略：' + strategyLabel() + '（' + strategyDesc() + '）');
    });
    $('autoInterval').addEventListener('change', function () {
      var v = parseInt($('autoInterval').value, 10);
      if (isNaN(v)) v = 1200;
      G.auto.intervalMs = Math.max(200, Math.min(10000, v));
      $('autoInterval').value = G.auto.intervalMs;
      persistSettings();
      sendAuto();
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
      if (autoOn(seat)) return; // 这一手正在托管 → 不接受手动选牌
      if (G.pendingType === 'play' && G.pendingSeat === seat) toggleCard(seat, cardId);
    });

    /* ---------- 移动端 / 适老：字号、全屏、「更多」、触屏换组 ---------- */
    var fsBtn = $('btnFontSize');
    if (fsBtn) fsBtn.addEventListener('click', function () {
      var next = G.fontSize === 'std' ? 'large' : (G.fontSize === 'large' ? 'xl' : 'std');
      applyFontTier(next);
      persistSettings();
      toast('字号：' + FONT_NAME[next] + (next === 'std' ? '' : '（看不清可以继续点，三档循环）'));
    });

    var fcBtn = $('btnFullscreen');
    if (fcBtn) {
      if (fsSupported()) {
        fcBtn.addEventListener('click', toggleFullscreen);
        document.addEventListener('fullscreenchange', onFullscreenChange);
        document.addEventListener('webkitfullscreenchange', onFullscreenChange);
        // 只挂 resize 不挂 onFullscreenChange：resize 时若本来就不在全屏，
        // onFullscreenChange 会当成「非按钮退出」把全屏又拉起来。
        window.addEventListener('resize', renderFullscreenBtn);
        // ESC 拦截用 capture（抢在任何其它监听器之前吃到事件）；
        // 顶缘 touchmove 拦截由 onFullscreenChange 按全屏状态自己挂/摘（见 fsBindTouch）。
        document.addEventListener('keydown', onFsKeydown, true);
      }
      renderFullscreenBtn();
    }

    /* 顶栏实测高度 → --topbar-h：.modal 从顶栏**下沿**开始盖，
       于是顶栏永远可见、可点，不被任何弹窗遮罩压暗（CSS: inset: var(--topbar-h) 0 0 0）。
       顶栏高度会随视口折行变化（实测 1920/1440/1280/1024 → 58px；820 → 102px；
       768 → 149px；≤760px 收成 55px），只能量不能猜 → 用 ResizeObserver 跟踪。
       jsdom 没有该 API，退化成 resize 监听；量到 0（未渲染）时保留 CSS 兜底值 58px。 */
    function syncTopbarH() {
      var tb = document.querySelector('.topbar');
      if (!tb) return;
      var h = Math.round(tb.getBoundingClientRect().height);
      if (h > 0) document.documentElement.style.setProperty('--topbar-h', h + 'px');
    }
    syncTopbarH();
    var tbForH = document.querySelector('.topbar');
    if (tbForH && typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(syncTopbarH).observe(tbForH);
    } else {
      window.addEventListener('resize', syncTopbarH);
    }

    var ctBtn = $('btnControls');
    if (ctBtn) ctBtn.addEventListener('click', function () {
      var tb = document.querySelector('.topbar');
      var open = !!(tb && tb.classList.contains('open'));
      if (tb) tb.classList.toggle('open', !open);
      ctBtn.setAttribute('aria-expanded', open ? 'false' : 'true');
      // 只改 .tb-tx：图标（☰ ↔ ✕）由 CSS 按 aria-expanded 切换，别冲掉
      setBtnText(ctBtn, open ? '菜单' : '收起');
      ctBtn.title = open ? '展开 / 收起顶栏按钮' : '收起顶栏按钮';
      layoutHands();      // 展开会改变顶栏高度 → 手牌可用宽度可能变
    });

    wireTouchGroupDrag();

    // 视口一变（转屏 / 拖窗口 / 调字号）就重排手牌；rAF 去抖，连拖不会排几十遍
    if (window.addEventListener) {
      var layoutRaf = 0, layoutLater = 0;
      var relayoutOnce = function () {
        refreshLayoutMode();   // 转屏 / 缩放先刷新五类布局与 L0–L3 分级
        syncHandTabs();        // PC ↔ 触摸端切换时同步双人标签 / 两行显隐
        layoutHands();
        layoutStatusbar();
      };
      var relayoutAll = function () {
        if (layoutRaf) return;
        var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
        layoutRaf = raf(function () { layoutRaf = 0; relayoutOnce(); });
      };
      /* 转屏 / 缩放之后，视口尺寸常**晚一两帧**才真正定下来（iOS Safari 的
         orientationchange 早于新尺寸；滚动条出现 / 消失也会再挪一点宽度）。
         只在事件当下 rAF 排一遍会拿旧宽度算 → 看客四家明牌里只有刚被重建 /
         刚好量到新宽度的那一家重排了，其余三家还停在旧步长上。所以事件之后
         再补一遍延后重排（250ms 内去抖），保证看客四家明牌 + 两手手牌都按
         最终宽度重新叠放。 */
      var relayoutSoon = function () {
        relayoutAll();
        if (layoutLater) clearTimeout(layoutLater);
        layoutLater = setTimeout(function () { layoutLater = 0; relayoutAll(); }, 250);
      };
      window.addEventListener('resize', relayoutSoon);
      // 横竖屏切换：除了 resize，有些浏览器还会单独发 orientationchange（可能早于尺寸更新）
      window.addEventListener('orientationchange', relayoutSoon);
      // 移动端地址栏伸缩 / 软键盘：visualViewport 尺寸变化也触发重排
      if (window.visualViewport && window.visualViewport.addEventListener) {
        window.visualViewport.addEventListener('resize', relayoutSoon);
      }
    }
  }

  function startGame() {
    if (G.online) {
      // 在线模式：整局由服务端驱动，这里只负责「回大厅重开」
      act({ type: 'restart' });
      return;
    }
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
    G.declareActed = [false, false, false, false];
    G.declareQueue = [];
    G.declareModalSeat = null;
    G.earlyDeclareOpen = false;
    G.declareDeadline = 0;
    G._declareModalPromise = null;

    // ---- 定主：先「定主思考」（0 = 跳过），再「定主中」----
    await declaringPhase(token);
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

  // --- 本地定主：思考期点按钮排队的弹窗 ---
  function openLocalDeclareModal(seat) {
    if (G.online || !G.round || G.pendingType === 'declare') return null;
    var roundRef = G.round;
    G.declareModalSeat = seat;
    var p;
    p = humanDeclare(seat).then(function () {
      if (G.declareModalSeat === seat) G.declareModalSeat = null;
      if (!G.online && G.round === roundRef && roundRef.phase === 'declaring') {
        if (!G.declareActed) G.declareActed = [false, false, false, false];
        G.declareActed[seat] = true;
      }
      if (G._declareModalPromise === p) G._declareModalPromise = null;
      render();
    });
    G._declareModalPromise = p;
    return p;
  }

  function drainLocalEarlyQueue() {
    if (G.online || !G.round || G.pendingType === 'declare' || G._declareModalPromise) return false;
    while (G.declareQueue && G.declareQueue.length) {
      var s = G.declareQueue.shift();
      if (!declareSeatEligible(s)) continue;
      openLocalDeclareModal(s);
      return true;
    }
    return false;
  }

  function requestEarlyDeclare(seat) {
    if (!canEarlyDeclare(seat)) return;
    if (G.online) {
      if (seat !== G.mySeat || G.earlyDeclareOpen) return;
      G.earlyDeclareOpen = true;
      maybeOpenDeclare();
      render();
      return;
    }
    if (G.declareModalSeat === seat) return;
    if (!G.declareQueue) G.declareQueue = [];
    if (G.declareQueue.indexOf(seat) < 0) G.declareQueue.push(seat);
    drainLocalEarlyQueue();
    render();
  }

  // --- 定主：定主思考 + 定主中 ---
  // 思考期：始终走满配置时长（不因提前定主提前结束）；点「立即开始定主」只让
  // 该真人立刻弹窗定主/过，已行动者算最终确定，本局不再二次行动。
  // 思考结束：先完成思考期已点/排队的真人，再机器人/托管优先（可改定主），
  // 最后给未行动真人依次自动弹窗；每家本局只行动一次。
  async function declaringPhase(token) {
    var r = G.round;
    if (!r) return;
    var order = [];
    for (var i = 1; i <= 4; i++) order.push((r.dealer + i) % 4);
    G.declareActed = [false, false, false, false];
    G.declareQueue = [];
    G.declareModalSeat = null;
    G.earlyDeclareOpen = false;
    G._declareModalPromise = null;

    var ms = G.declareThinkMs;
    var thinking = ms > 0;
    var thinkEnd = thinking ? Date.now() + ms : 0;
    G.thinking = thinking;
    G.thinkingSkip = false;
    G.thinkingSec = thinking ? Math.ceil(ms / 1000) : 0;
    setPhase(thinking ? '定主思考' : '定主');
    render();

    var lastSec = G.thinkingSec;
    while (thinking && G.token === token && G.round === r && r.phase === 'declaring') {
      if (!G._declareModalPromise && G.declareQueue.length) {
        drainLocalEarlyQueue();
        if (G._declareModalPromise) render();
      }
      var left = thinkEnd - Date.now();
      if (left <= 0) break;
      var sec = Math.ceil(left / 1000);
      if (sec !== lastSec) { lastSec = sec; G.thinkingSec = sec; render(); }
      await delay(Math.min(100, left));
    }
    if (G.token !== token || G.round !== r) return;

    G.thinking = false;
    G.thinkingSec = 0;
    G.thinkingSkip = false;
    setPhase('定主');
    render();

    // 思考期已点了「立即开始定主」的（含排队中的）先完成，再轮到机器人
    while (G.token === token && G.round === r && r.phase === 'declaring') {
      if (!G._declareModalPromise && G.declareQueue.length) drainLocalEarlyQueue();
      if (!G._declareModalPromise) {
        if (!G.declareQueue.length) break;
        G.declareQueue = [];
        break;
      }
      await G._declareModalPromise;
      if (G.token !== token || G.round !== r) return;
    }
    if (G.token !== token || G.round !== r || r.phase !== 'declaring') return;

    // 定主中：机器人 / 托管席位优先（可用更强组合改定主；形式二锁主由引擎拦截）
    for (var bi = 0; bi < order.length; bi++) {
      if (G.token !== token || G.round !== r || r.phase !== 'declaring') return;
      var bs = order[bi];
      if (G.declareActed[bs] || !r.canDeclare(bs)) continue;
      var bsHuman = isHuman(bs);
      if (bsHuman && !autoOn(bs)) continue;
      await delay(bsHuman ? G.auto.intervalMs : 420);
      if (G.token !== token || G.round !== r || r.phase !== 'declaring') return;
      if (G.declareActed[bs] || !r.canDeclare(bs)) continue;
      if (bsHuman && !autoOn(bs)) continue; // 等待期间关掉托管 → 留给真人
      var prevBest = r.bestDeclaration;
      var bdecl = Bots.botDeclare(r.hands[bs], r.trumpRank, r.bestDeclaration,
        G.difficulty, bs, r.defendingTeam);
      if (bdecl && r.declare(bs, bdecl)) flashDeclare(bs, bdecl, prevBest);
      G.declareActed[bs] = true;
      render();
    }
    if (G.token !== token || G.round !== r || r.phase !== 'declaring') return;

    // 机器人走完 → 未行动真人按固定次序自动弹窗（每家只行动一次）
    for (var hi = 0; hi < order.length; hi++) {
      if (G.token !== token || G.round !== r || r.phase !== 'declaring') return;
      var hs = order[hi];
      if (G.declareActed[hs] || !r.canDeclare(hs)) continue;
      if (isHuman(hs) && !autoOn(hs)) {
        var hp = openLocalDeclareModal(hs);
        if (hp) { render(); await hp; }
        if (G.token !== token || G.round !== r) return;
        if (!G.declareActed[hs]) { G.declareActed[hs] = true; render(); }
      } else {
        // 兜底：机器人阶段结束后才打开托管的真人 / 残余机器人
        await delay(isHuman(hs) ? G.auto.intervalMs : 420);
        if (G.token !== token || G.round !== r || r.phase !== 'declaring') return;
        if (G.declareActed[hs] || !r.canDeclare(hs)) continue;
        if (isHuman(hs) && !autoOn(hs)) { hi--; continue; }
        var prevBest2 = r.bestDeclaration;
        var decl2 = Bots.botDeclare(r.hands[hs], r.trumpRank, r.bestDeclaration,
          G.difficulty, hs, r.defendingTeam);
        if (decl2 && r.declare(hs, decl2)) flashDeclare(hs, decl2, prevBest2);
        G.declareActed[hs] = true;
        render();
      }
    }
    if (G.token !== token || G.round !== r) return;
    G.thinking = false;
    G.thinkingSec = 0;
    G.thinkingSkip = false;
    G.declareModalSeat = null;
    setPhase('定主');
    render();
  }

  function flashDeclare(seat, decl, prevBest) {
    G.centerMsg = seatName(seat) + (prevBest ? ' 改定主 ' : ' 定主 ') + declUseLabel(decl);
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
    var s = G.mySeat;
    if (!r || !r.canDeclare(s)) return '';
    if (declareActed(s)) return '';
    var opts = r.declarationOptions(s);
    if (!opts.length) return '';
    var top = null;
    opts.forEach(function (o) {
      var ev = E.declarationScore(r.hands[s], r.trumpRank, o);
      if (!top || ev.score > top.score) top = ev;
    });
    var v = VERDICT_LABEL[top.verdict] || VERDICT_LABEL.mid;
    return ' · 你的定主评分 <b class="think-num">' + top.score + '</b>（' + v[0] + '）';
  }

  function humanDeclare(seat) {
    return new Promise(function (resolve) {
      var r = G.round;
      if (!r) { resolve(null); return; }   // 牌局已切换（重开 / 进入在线）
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
          var idx = parseInt(btn.getAttribute('data-decl'), 10);
          var o = all[idx];
          if (!o) return;
          // 在线：只把「第几号组合」发给服务端，弹窗保持打开直到快照推进
          if (G.online) { onlineDeclare(idx); return; }
          var prevBest = r.bestDeclaration;
          r.declare(seat, o);
          flashDeclare(seat, o, prevBest);
          if (!G.declareActed) G.declareActed = [false, false, false, false];
          G.declareActed[seat] = true;
          closeModal('modalDeclare');
          G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
          render(); resolve();
        });
      });
      var recBtn = $('btnRecDeclare');
      if (recBtn) recBtn.addEventListener('click', function () {
        var o = recommendDeclare(seat);
        if (!o) return;
        if (G.online) {
          var oi = -1;
          all.forEach(function (x, i) { if (x === o) oi = i; });
          if (oi >= 0) onlineDeclare(oi);
          return;
        }
        var prevRecBest = r.bestDeclaration;
        r.declare(seat, o);
        flashDeclare(seat, o, prevRecBest);
        if (!G.declareActed) G.declareActed = [false, false, false, false];
        G.declareActed[seat] = true;
        closeModal('modalDeclare');
        G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
        render(); resolve();
      });
      $('btnPassDeclare').addEventListener('click', function () {
        if (G.online) { onlineDeclare(-1); return; }
        r.declare(seat, null);
        G.centerMsg = seatName(seat) + ' 过';
        if (!G.declareActed) G.declareActed = [false, false, false, false];
        G.declareActed[seat] = true;
        closeModal('modalDeclare');
        G.pendingType = null; G.pendingSeat = null; G.pendingResolve = null;
        render(); resolve();
      });
    });
  }

  // 在线：把定主选择交给服务端（index < 0 = 不定主 / 过）
  function onlineDeclare(index) {
    var p = act(index < 0 ? { type: 'declarePass' } : { type: 'declare', index: index });
    if (p && typeof p.then === 'function') {
      p.then(function (res) {
        if (res && res.ok === false && G.online && Net && typeof Net.fetchState === 'function') {
          // 被拒绝（如思考已结束 / 已被更强定主压过）：拉一次权威快照清理陈旧弹窗
          Net.fetchState().then(function (snap) {
            if (!G.online || !snap) return;
            G.snapSeq = 0;
            onNetState(snap);
          }).catch(function () {});
        }
      });
    }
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

    if (isHuman(ks) && !autoOn(ks)) {
      await humanKitty(ks);
    } else {
      var discard = Bots.botDiscardKitty(r.hands[ks], r.ctx(), G.difficulty);
      r.discardKitty(ks, discard);
      if (isHuman(ks)) await delay(G.auto.intervalMs); // 托管扣底：留一点时间可看清
    }
  }

  function humanKitty(seat) {
    return new Promise(function (resolve) {
      if (!G.round) { resolve(null); return; }   // 牌局已切换（重开 / 进入在线）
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
    if (G.online) {
      // 在线：把 8 张扣底牌的 id 发给服务端，弹窗等快照推进后再关
      act({ type: 'kittyDiscard', ids: cards.map(function (c) { return c.id; }) });
      return;
    }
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
      if (autoOn(seat) && isHuman(seat)) {
        // 托管：按设定间隔自动出一张（只托管**这一位**，另一位仍等真人操作）
        await delay(G.auto.intervalMs);
        if (token !== G.token) return;
        if (!autoOn(seat)) continue; // 期间被关闭 → 交还玩家
        res = applyPlay(seat, autoChoose(seat));
      } else if (isHuman(seat)) {
        res = await humanPlay(seat);
        if (token !== G.token) return;
      } else {
        await delay(autoSeatsOn().length ? G.auto.intervalMs : 300);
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
    if (G.online) {
      // 在线：牌由服务端裁决，选区等快照（换人时自动清）再清
      act({ type: 'play', ids: cards.map(function (c) { return c.id; }) });
      return;
    }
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
      !autoOn(G.pendingSeat) && !G.thinking && !G.showingTrick;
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
      /*
       * 同一个按钮里写**两套文案**，靠 body 上的缩减等级类切换（与状态条药丸同一套做法）：
       *   完整版 .pev-full：牌面 · 评分 N · 胜率 M% + 牌型标签
       *   缩减版 .pev-short：牌面 · 胜M（第 2 级起，例：♦3♦3·胜62）
       * 缩减版排在后面 —— 测试与 hover 都以第一个 <small>（完整版）为准。
       */
      html += '<button class="pstrat' + (i === 0 ? ' best' : '') +
        (i === G.playEvalSel ? ' on' : '') + '" data-pev="' + i + '" title="' + title + '">' +
        '<b>' + label + (i === 0 ? '<i class="prec">推荐</i>' : '') + '</b>' +
        '<small class="pev-full">' + cards + ' · 评分 ' + g.score + ' · 胜率 ' + g.winRate + '%' +
        typeTagHTML(g.play, ctx) + '</small>' +
        '<small class="pev-short">' + cards + '·胜' + g.winRate + '</small></button>';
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

  /*
   * 推荐出牌：**多次点击在不同「出法」之间轮换** ——
   *   第一下（还没选 = -1）选评分最高的一手（第 0 组），之后逐组往下换，换完一圈回头；
   *   手动点过某个出法按钮时，就从那一组接着往下轮。
   * 出牌评估面板被缩到第 3 级整块隐藏时，这颗按钮就是**唯一**的出法入口。
   */
  function hintPlay() {
    var r = G.round; var seat = G.pendingSeat;
    if (seat == null || !r) return;
    if (!G.playStrats.length) {
      G.playStrats = Bots.playStrategies(r.hands[seat], r.trickPlays, r.ctx(), seat, { memory: G.memory });
    }
    if (!G.playStrats.length) return;
    var groups = groupPlayStrats(G.playStrats);
    if (!groups.length) return;
    var cur = G.playEvalSel;
    var next = (cur < 0 || cur >= groups.length - 1) ? 0 : cur + 1;
    applyPlayEval(next);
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
      declarerCards: declUseLabel(r.bestDeclaration),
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
    if (G.online) { act({ type: 'nextRound' }); return; }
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

  // 记牌器要不要标「底牌」—— **只有庄家**才标（同屏双人时这一屏含对家，照旧）；
  // 看客本来就看得到全部底牌，一并标注；底牌暗置 / 还没扣下 → 一律不标。
  // 标注逻辑与下面那句说明文字**必须共用这一个判定**：原来两处各写一份，
  // 说明那份漏了「看客」和 discarded 检查，看客就变成「格子标着底牌、
  // 下面却写着不标注」自相矛盾。
  function seesKitty(r) {
    return !!r && !r.kittyFaceDown && (r.discarded || []).length > 0 &&
      (G.isSpectator || humanSeats().indexOf(r.kittySeat()) !== -1);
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
    if (seesKitty(r)) {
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

    // 说明文字与上面的标注**必须同一个判定**（seesKitty），否则两处各说各话：
    // 看客会「格子标着底牌、下面却写着不标注」；庄家在还没扣下 / 底牌暗置时
    // 也会被说成「你没有拿到底牌」。
    var sawKitty = seesKitty(r);
    var zhuang = !!r && !G.isSpectator && humanSeats().indexOf(r.kittySeat()) !== -1;
    var kittyDesc = zhuang ? '你<b>作为庄家亲手扣下的 8 张</b>' : '<b>庄家亲手扣下的 8 张</b>';
    var kittyTail;
    if (sawKitty) {
      kittyTail = G.isSpectator ? '。看客本来就看得到全部底牌，这 8 张<b>一并标注</b>' : '。';
    } else if (r && r.kittyFaceDown) {
      kittyTail = '——本局底牌暗置（无人定主 · 不取不扣），<b>不标注</b>。';
    } else if (zhuang) {
      kittyTail = '——底牌还没扣下，扣完就会标。';
    } else {
      kittyTail = '——本局你没有拿到底牌，因此<b>不标注</b>，这 8 张按“未见”处理。';
    }
    html += '<div class="rules-note">“我有”= 仍在你（及同屏搭档）手中的牌；“底牌”= ' + kittyDesc + kittyTail +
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
    layoutRpStacks();     // 弹窗显示后才有宽度：按每格可用宽压小叠牌步长
  }

  // 一轮出牌的展示块（回顾 / 前几轮出牌 共用）
  // 排版：**两行 × 每行两家**，格子的阅读顺序就是出牌顺序 ——
  //   第一行 ①②、第二行 ③④（从左到右、从上到下），
  //   每格前面挂一枚 ①②③④ 徽章，头部再写一句「出牌顺序 ①→②→③→④」。
  var RP_ORDER = ['①', '②', '③', '④'];
  function trickBlockHTML(t, ctx) {
    var html = '<div class="trick-block">';
    html += '<div class="trick-head">第 ' + t.index + ' 轮 · <b>' + seatName(t.winner) + '</b> 获胜 · 本轮 ' +
      t.points + ' 分 <span class="trick-order">出牌顺序 ' + RP_ORDER.join('→') + '</span>' +
      '<span class="trick-score">累计 我方 ' + t.scoreAfter[0] + ' : ' + t.scoreAfter[1] + ' 对方</span></div>';
    html += '<div class="trick-plays">';
    t.plays.forEach(function (p, i) {
      var isWin = p.seat === t.winner;
      html += '<div class="replay-play' + (isWin ? ' win' : '') + '" title="这一轮第 ' + (i + 1) + ' 个出牌">' +
        '<span class="rp-order">' + (RP_ORDER[i] || String(i + 1)) + '</span>' +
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
    layoutRpStacks();     // 弹窗已开（切轮数重画）→ 立刻按格子可用宽排步长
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
    renderRoomMembers();         // 本房人员（真人 / 看客 / 机器人）：在线就显示，每份快照都重画
    if (!G.round) {
      applyStatusChips();        // 阶段 / 房间 / 托管药丸（原只写 chipPhase）
      layoutStatusbar();
      renderLobby();
      return;
    }
    renderStatus();
    renderSeats();
    if (G.isSpectator) renderSpectatorDock(); else renderDock();
    renderTrick();
    renderSidePanel();
    renderActionbar();
    renderPlayEval();
    layoutStatusbar();           // 文案 / 布局都定了 → 看状态条要不要换缩减版
  }

  // 托管按钮 —— 两颗按钮各看各的开关（双人同屏）
  function renderAutoBtn(id, seat) {
    var b = $(id);
    if (!b) return;
    var on = autoOn(seat);
    b.textContent = on ? '🤖 托管中' : '🤖 托管';
    b.classList.toggle('on', on);
    b.title = on
      ? ('托管进行中（' + strategyLabel() + ' · 每 ' + G.auto.intervalMs + ' 毫秒一张），点击关闭')
      : ('自动托管：由程序按所选策略自动出牌' + (G.partnerHuman ? '（' + seatName(seat) + ' 独立开关）' : ''));
  }

  function renderAuto() {
    renderAutoBtn('btnAuto', 0);
    if (G.partnerHuman) renderAutoBtn('btnAuto2', 2);
    // 状态条上的「托管」药丸文案统一在 applyStatusChips() 里写（完整 / 缩减两套）
  }

  /* ==================================================================
   * 状态条药丸：完整版 / 缩减版
   *   屏幕宽度不足以完整显示（一行折不下）时自动改用缩减版：
   *   去掉标签词，只保留最关键的数字 / 花色 / 名字 ——
   *     第 3 局 → 局3   主牌 ♠ 黑桃 → 主♠   级牌 4 → 级4
   *     坐庄 我方 · 书冬 → 庄书冬   出牌 → 出
   *     连接中断，15 秒后重连… → 断·15秒重连
   *     轮到：书花 → 到书花   🤖 托管 · 玩家1 · 跟牌省牌 → 托玩家1跟牌省牌
   *     记牌 · 已出 18/108 → 记18/108   前几轮出牌 · 2 轮 → 前2轮
   *     得分 0 : 5 → 分0:5
   *   实在还放不下就保持缩减版、按 DOM 顺序折行：
   *     chipRound → chipTrump → chipLevel → chipDefending → chipPhase → chipRoom →
   *     chipTurn → chipAuto → chipCounter → chipRecentTop → chipScore
   * ================================================================== */
  var PHASE_SHORT = {
    '准备中': '备', '定主思考': '定思', '定主中…': '定中', '定主': '定',
    '扣底牌': '扣', '出牌': '出', '等待落座': '等座', '本局结算': '结算',
    '游戏结束': '结束', '连接中…': '连接'
  };
  function phaseShort(name) {
    return PHASE_SHORT[name] || String(name || '').slice(0, 2) || '备';
  }
  function trumpShort() {
    var r = G.round;
    if (!r || r.noTrump || !r.trumpSuit) return '无主';
    return '主' + E.SUIT_SYMBOL[r.trumpSuit];
  }
  function roomChipShort(txt) {
    if (!txt) return '';
    var code = G.netRoomCode || (Net && Net.state && Net.state.code) || '';
    if (/^已连接房间/.test(txt)) return code ? ('🌐' + code) : txt;
    if (/^🌐/.test(txt)) {
      /* 缩减版 = **房名 · 当前玩家名**（看客同样用自己的名字，与完整版一致）。
         完整版固定是「🌐 房名 · 身份/座位 · 名字」三段 → 取最后一段就是名字；
         只有两段（还没拿到名字的老快照）就只留房名。房名优先取 netRoomCode，
         拿不到再从文案第一段里剥掉 🌐 兜底。 */
      var seg = txt.split('·');
      var who = seg.length >= 3 ? seg[seg.length - 1].trim() : '';
      var room = code || seg[0].replace('🌐', '').trim();
      return who ? (room + '·' + who) : room;
    }
    var m = /连接中断[，,]\s*(\d+)\s*秒后重连/.exec(txt);
    if (m) return '断·' + m[1] + '秒重连';
    if (/自动重连失败/.test(txt)) return '断·点击重连';
    if (/^重连中/.test(txt)) return '重连中';
    if (/^连接中/.test(txt)) return '连接中';
    return txt;
  }
  // 现在能不能点 chipRoom 药丸重连：在线模式 +（自动重连失败 或 处于断线/重连中）
  function canReconnect() {
    if (!G.online || !Net) return false;
    if (Net._reconnectFailed) return true;
    return !!(G.netStatus && G.netStatus.err);
  }
  function onChipRoomClick() {
    if (!canReconnect()) return;
    if (typeof Net.reconnect === 'function') Net.reconnect();
  }

  function applyStatusChips() {
    var C = !!G.sbCompact;
    var r = G.round;
    if (r) {
      var el;
      el = $('chipRound');
      if (el) el.textContent = C ? ('局' + G.roundNo) : ('第 ' + G.roundNo + ' 局');
      el = $('chipTrump');
      if (el) el.textContent = C ? trumpShort() : ('主牌 ' + trumpTextShort());
      el = $('chipLevel');
      if (el) el.textContent = C ? ('级' + E.rankLabel(r.trumpRank)) : ('级牌 ' + E.rankLabel(r.trumpRank));
      var zs = r.zhuangSeat();
      el = $('chipDefending');
      if (el) el.textContent = C
        ? (zs == null ? '庄待定' : '庄' + seatName(zs))
        : (zs == null ? '坐庄 · 待定' : '坐庄 ' + (r.defendingTeam === myTeam() ? '我方' : '对方') + ' · ' + seatName(zs));
      el = $('chipTurn');
      if (el) {
        if (G.showingTrick) el.textContent = C ? '展示中' : '本轮出牌展示中…';
        else if (r.phase === 'playing') el.textContent = C ? ('到' + seatName(r.turn)) : ('轮到：' + seatName(r.turn));
        else el.textContent = '';
      }
      el = $('chipCounter');
      if (el) {
        var nPlayed = G.memory.played.length;
        el.innerHTML = C
          ? '记<b id="playedCount">' + nPlayed + '</b>/108'
          : '记牌 · 已出 <b id="playedCount">' + nPlayed + '</b>/108';
      }
      el = $('chipRecentTop');
      if (el) {
        var rn = G.recentTricks === 0 ? '全部' : G.recentTricks + ' 轮';
        el.innerHTML = C
          ? '<b id="recentNTop">' + (G.recentTricks === 0 ? '全部' : '前' + G.recentTricks + '轮') + '</b>'
          : '<span class="chip-txt">前几轮出牌<b id="recentNTop"> · ' + rn + '</b></span><span class="chip-short">⏱</span>';
      }
      el = $('chipScore');
      if (el) {
        var my = myTeam(), ptA = r.points[my], ptB = r.points[1 - my];
        el.innerHTML = C
          ? '分<b id="scoreTopA">' + ptA + '</b>:<b id="scoreTopB">' + ptB + '</b>'
          : '得分 <b id="scoreTopA">' + ptA + '</b> : <b id="scoreTopB">' + ptB + '</b>';
      }
    }
    // 阶段 / 房间 / 托管：大厅（没有 round）时也要显示
    var cp = $('chipPhase');
    if (cp) cp.textContent = C ? phaseShort(G.phaseName) : G.phaseName;
    var ca = $('chipAuto');
    if (ca) {
      var on = autoSeatsOn();
      ca.textContent = on.length
        ? (C ? ('托' + (G.partnerHuman ? on.map(seatName).join('、') : '') + strategyLabel())
             : ('🤖 托管 · ' + (G.partnerHuman ? on.map(seatName).join('、') + ' · ' : '') + strategyLabel()))
        : '';
    }
    var chipRoom = $('chipRoom');
    if (chipRoom) {
      // 单机模式没有在线房间 → chipRoom 药丸整颗不显示；在线才显示
      chipRoom.hidden = !G.online;
      var st = G.netStatus || { text: '', err: false };
      chipRoom.textContent = C ? roomChipShort(st.text) : st.text;
      chipRoom.classList.toggle('off', !!st.err);
      chipRoom.classList.toggle('reconnect', canReconnect());
      chipRoom.title = (Net && Net._reconnectFailed)
        ? '自动重连失败 —— 点击按原房间重新连接'
        : '在线房间状态';
    }
  }

  // 状态条里所有可见药丸是不是都还在同一行
  function statusbarWraps(sb) {
    var kids = sb.children, top = null;
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i];
      if (!el) continue;
      if (!el.textContent || !el.textContent.trim()) continue;      // 空药丸（房间 / 轮到谁 / 托管）不算
      var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
      if (cs && cs.display === 'none') continue;
      var r = el.getBoundingClientRect();
      if (!(r.width > 0)) continue;
      if (top == null) top = r.top;
      else if (Math.abs(r.top - top) > 2) return true;             // 出现第二行 → 折行了
    }
    return false;
  }

  /* ==================================================================
   * ⓪ 统一布局模式（五类）与降级分级（L0–L3）
   *   一套组件系统、五种布局形态、四级降级 —— 布局由上到下统一判定：
   *   · 设备：短边 ≤ 500 → phone；短边 > 500 时粗指针/触屏 → pad，细指针 → pc；
   *   · 形态：phone-landscape / phone-portrait / pad-landscape / pad-portrait / pc；
   *   · 分级：
   *       L0 完整（大屏 PC / 大 PAD）
   *       L1 紧凑（小笔记本 / 小 PAD：PC 宽度 ≤1199 或可视高 <700；小 PAD）
   *       L2 手机标准（phone 横 / 竖屏；单行状态带、评估折叠、面板改抽屉）
   *       L3 极限（手机横屏可视高 <340、特大字号、窄屏双人同屏）
   *   结果写到 body：data-layout / data-device / data-orient / data-tier，
   *   并同步 class `layout-<mode>` 与 `tier-l0..l3`，CSS 以属性/类选择器接管；
   *   G.layout 留一份快照供布局函数与调试钩子读取。
   * ================================================================== */
  var LAYOUT_TIER_CLASSES = ['tier-l0', 'tier-l1', 'tier-l2', 'tier-l3'];
  var LAYOUT_MODE_CLASSES = ['layout-pc', 'layout-pad-landscape', 'layout-pad-portrait',
    'layout-phone-landscape', 'layout-phone-portrait'];

  // 指针类型：粗指针（手指）用于把 PAD 与 PC 分开；jsdom 没有 matchMedia 时退回 maxTouchPoints。
  function isCoarsePointer() {
    try {
      if (window.matchMedia) {
        if (window.matchMedia('(pointer: coarse)').matches) return true;
        if (window.matchMedia('(pointer: fine)').matches) return false;
        if (window.matchMedia('(hover: none)').matches) return true;
      }
    } catch (e) { /* 不支持 matchMedia 的环境忽略 */ }
    return !!((typeof navigator !== 'undefined' && navigator && navigator.maxTouchPoints) || 0);
  }

  // 可视视口：移动端地址栏伸缩时 visualViewport 比 innerHeight 更贴近真实可用高度
  // （只取更小的那个方向，避免桌面缩放把布局误判成小屏）。
  function viewportSize() {
    var w = window.innerWidth || 0, h = window.innerHeight || 0;
    var vv = window.visualViewport;
    if (vv && vv.width > 0 && vv.height > 0) {
      if (vv.width < w) w = Math.round(vv.width);
      if (vv.height < h) h = Math.round(vv.height);
    }
    return { w: w, h: h };
  }

  /* 纯函数：给定视口与上下文算出布局形态与降级等级（测试可直接调用）。 */
  function computeLayout(w, h, opts) {
    opts = opts || {};
    w = w > 0 ? w : 0;
    h = h > 0 ? h : 0;
    var shortSide = (w > 0 && h > 0) ? Math.min(w, h) : 0;
    var longSide = (w > 0 && h > 0) ? Math.max(w, h) : 0;
    var orient = (w > 0 && h > 0 && h < w) ? 'landscape' : 'portrait';
    var touch = opts.touch != null ? !!opts.touch : isCoarsePointer();
    var fontSize = opts.fontSize || G.fontSize || 'std';
    var partnerHuman = opts.partnerHuman != null ? !!opts.partnerHuman : !!G.partnerHuman;
    var device, mode;

    if (!(w > 0) || !(h > 0)) {
      device = 'pc'; mode = 'pc'; orient = 'landscape';
    } else if (shortSide <= 500) {
      device = 'phone';
      mode = 'phone-' + orient;
    } else if (touch) {
      device = 'pad';
      mode = 'pad-' + orient;
    } else {
      device = 'pc';
      mode = 'pc';
    }

    var tier = 0;
    if (device === 'phone') {
      tier = 2;
      if ((orient === 'landscape' && h < 340) ||
          fontSize === 'xl' ||
          (partnerHuman && shortSide <= 360)) tier = 3;
    } else if (device === 'pad') {
      // 大 PAD（短边 ≥700 且长边 ≥1000）完整档，小 PAD 紧凑档
      tier = (shortSide >= 700 && longSide >= 1000) ? 0 : 1;
    } else if (w > 0 && h > 0) {
      // 小笔记本 / 中等窗口进入紧凑档；大屏桌面保留完整档
      tier = (w <= 1199 || h < 700) ? 1 : 0;
    }

    return {
      mode: mode,
      device: device,
      orient: orient,
      tier: tier,
      tierName: 'L' + tier,
      shortSide: shortSide,
      longSide: longSide,
      w: w,
      h: h,
      touch: touch,
      phone: device === 'phone',
      pad: device === 'pad',
      pc: device === 'pc',
      portrait: orient === 'portrait',
      landscape: orient === 'landscape',
      compact: tier >= 1,
      fontSize: fontSize,
      partnerHuman: partnerHuman
    };
  }

  function detectLayout() {
    var vp = viewportSize();
    return computeLayout(vp.w, vp.h, { touch: isCoarsePointer() });
  }

  function applyLayoutClasses(info) {
    var b = document.body;
    if (!b) return;
    if (b.setAttribute) {
      b.setAttribute('data-layout', info.mode);
      b.setAttribute('data-device', info.device);
      b.setAttribute('data-orient', info.orient);
      b.setAttribute('data-tier', info.tierName);
    }
    if (b.classList) {
      var i;
      for (i = 0; i < LAYOUT_TIER_CLASSES.length; i++) b.classList.remove(LAYOUT_TIER_CLASSES[i]);
      for (i = 0; i < LAYOUT_MODE_CLASSES.length; i++) b.classList.remove(LAYOUT_MODE_CLASSES[i]);
      b.classList.add(LAYOUT_TIER_CLASSES[info.tier]);
      b.classList.add('layout-' + info.mode);
    }
  }

  // 强制重算并写回 body / G.layout（初始化、转屏、字号或双人设置变化时调用）。
  function refreshLayoutMode() {
    var info = detectLayout();
    G.layout = info;
    applyLayoutClasses(info);
    syncRailToggle();
    return info;
  }

  // 读取当前布局快照；视口 / 字号 / 双人设置变了就就地刷新，保证布局函数永远看同一套判定。
  function layoutInfo() {
    var vp = viewportSize();
    var cur = G.layout;
    var fontSize = G.fontSize || 'std';
    var partnerHuman = !!G.partnerHuman;
    if (cur && cur.w === vp.w && cur.h === vp.h &&
        cur.fontSize === fontSize && cur.partnerHuman === partnerHuman) {
      return cur;
    }
    var info = computeLayout(vp.w, vp.h, { touch: isCoarsePointer() });
    G.layout = info;
    applyLayoutClasses(info);
    return info;
  }

  /* ---------------- ④ 手机竖屏：牌桌 + 手牌区 精确铺满一屏 ----------------
   * 竖屏（≤760 宽且高 ≥ 宽）时：左右两栏整块隐藏（CSS），这里按
   * 「可视高 − 顶栏 − 状态条」把剩余高度分给牌桌和手牌区（README「高度协同」）：
   *   · 手牌区**永远拿满它的内容高** —— 绝不内部滚动（全站只有左右两栏可滚）；
   *   · 牌桌拿剩余空间，压到保底 PORTRAIT_MIN_TABLE（≤360 极小屏再让一档）为止；
   *   · 连保底都凑不够（320×568 特大字号 / 双人同屏等物理装不下）→ 两块各按
   *     内容 / 保底摆，多出的高度交给**整页滚动**兜底（body overflow-y:auto）；
   *   · 每次重排后按手牌区最新宽度再叠放一次手牌 → 永不横向滚动。
   * 横屏 / 非手机 → 清掉行内高度，回到原 CSS 布局（③ / ≤760 档）。
   * 每次 render / resize / 转屏 / 字号切换 / 状态条换行后都会重算。 */
  var PORTRAIT_MIN_TABLE = 260;        // 与 css @media(max-width:760) 的 .table min-height 260 同源
  var PORTRAIT_MIN_TABLE_TINY = 240;   // ≤360 极小屏再让 20px（配合工具栏压缩，见 style.css）

  /* 手机横屏：牌桌毛毡铺满可视区，状态带 / 手牌带以 fixed 叠层覆盖在牌桌上。
   * JS 只负责把两条叠层的实测高度写进 CSS 变量，让 .board 的上下 padding
   * 精确让开它们 —— 四家名牌 / 出牌区 / 手牌 / 操作簇永远互不遮挡。 */
  function layoutPhoneLandscape() {
    var body = document.body;
    if (!body || !body.style) return;
    var L = layoutInfo();
    if (!(L.phone && L.landscape)) {
      body.style.removeProperty('--land-status-h');
      body.style.removeProperty('--land-dock-h');
      return;
    }
    var sb = $('statusbar');
    var dock = $('handDock');
    var sh = sb ? Math.round(sb.getBoundingClientRect().height) : 0;
    var dh = dock ? Math.round(dock.getBoundingClientRect().height) : 0;
    if (sh > 0) body.style.setProperty('--land-status-h', sh + 'px');
    if (dh > 0) body.style.setProperty('--land-dock-h', dh + 'px');
  }

  function layoutMobilePortrait() {
    var vp = viewportSize();
    var w = vp.w, h = vp.h;
    var L = layoutInfo();
    // 统一按设备形态判定：仅手机竖屏套用「一屏壳」精确分配高度；
    // 手机横屏（含 932px 宽横屏机）不再被旧宽度阈值漏判，由横屏布局接管。
    var on = L.phone && L.portrait && w > 0 && h > 0;
    var board = document.querySelector ? document.querySelector('.board') : null;
    var dock = $('handDock');
    if (!on) {
      if (board) { board.style.height = ''; board.style.minHeight = ''; }
      if (dock) { dock.style.height = ''; dock.style.maxHeight = ''; }
      layoutPhoneLandscape(); // 手机横屏：量出叠层高度写 CSS 变量；其余形态清掉
      layoutHands();          // 清掉行内高度后手牌区宽度可能变
      return;
    }
    if (!board || !dock || !(h > 0)) return;
    var tb = document.querySelector('.topbar');
    var sb = $('statusbar');
    /* 量高用 getBoundingClientRect（浮点）而不是 offsetHeight（取整）：
       各段浮点高度相加正好 = 视口高，不会因取整多出 1px 的整页滚动条。 */
    var avail = h - (tb ? tb.getBoundingClientRect().height : 0)
                  - (sb ? sb.getBoundingClientRect().height : 0);
    if (!(avail > 0)) return;
    var cs = window.getComputedStyle ? window.getComputedStyle(board) : null;
    var padV = cs ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) : 0;

    // 先清掉上一次的行内高度再量：dock.scrollHeight 才是「全部内容的自然高度」
    dock.style.height = '';
    dock.style.maxHeight = '';
    board.style.height = '';
    board.style.minHeight = '';
    // scrollHeight = 内容 + padding；再加边框（offsetHeight − clientHeight）才是整块露出要的高度
    var dockContent = dock.scrollHeight + Math.max(0, dock.offsetHeight - dock.clientHeight);
    var floor = w <= 360 ? PORTRAIT_MIN_TABLE_TINY : PORTRAIT_MIN_TABLE;

    // 手牌区 = 内容高（**不夹断** → 永不内滚）；牌桌 = 剩余空间，最矮 padV + floor。
    // 凑不够时 board 停在保底、dock 拿满内容 → 总高 > 视口，由整页滚动兜底。
    var dockH = Math.max(0, dockContent);
    var boardH = Math.max(padV + floor, avail - dockH);
    dock.style.height = dockH + 'px';
    board.style.height = boardH + 'px';
    board.style.minHeight = '0';
    // 手牌区高度定了 → 手牌按最新宽度再叠放一次（没有滚动条吃宽度，一遍就收敛）
    layoutHands();
  }

  /* 单屏预算：手牌区（含出牌评估）在一屏里最多能占多高 —— pevFits() 靠它定级
     （放不下就降一级，而不是先给手牌区夹断高度让它内部滚）：
     · 竖屏单屏壳（≤760 且高 ≥ 宽）：可视高 − 顶栏 − 状态条 − 牌桌内边距 − 牌桌保底；
     · 桌面单屏（>1200 宽且 >700 高）：可视高 − 顶栏 − 状态条 − .board 保底 300；
     · 堆叠档③（窄 / 矮屏，整页滚动是该档设计）与量不到时（jsdom / 不可见）：
       不设限（Infinity）—— 与「量出来全是 0 就判放得下」同一条兜底。 */
  function dockBudget() {
    var vp = viewportSize();
    var w = vp.w, h = vp.h;
    if (!(w > 0) || !(h > 0)) return Infinity;
    var L = layoutInfo();
    var tb = document.querySelector('.topbar'), sb = $('statusbar');
    var avail = h - (tb ? tb.getBoundingClientRect().height : 0)
                  - (sb ? sb.getBoundingClientRect().height : 0);
    if (!(avail > 0)) return Infinity;
    if (L.phone && L.portrait) {
      var board = document.querySelector('.board');
      var cs = board && window.getComputedStyle ? window.getComputedStyle(board) : null;
      var padV = cs ? (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) : 0;
      var floor = w <= 360 ? PORTRAIT_MIN_TABLE_TINY : PORTRAIT_MIN_TABLE;
      return Math.max(0, avail - padV - floor);
    }
    // 桌面完整档的单屏壳（>1200 宽且 >700 高）：保留牌桌保底 300
    if (L.pc && L.tier === 0 && w > 1200 && h > 700) return Math.max(0, avail - 300);
    return Infinity;
  }

  /* ---------------- ⑤ 出牌评估 + 操作栏：三级缩减 ----------------
   * 屏幕宽 / 高放不下「完整版」时逐级让步（等级挂在 body 上：pev-l1 / pev-l2 / pev-l3）：
   *   0 完整 → 1 省掉提示性标识 + 两块并成一行 → 2 缩出法内容、按钮缩成「推荐」
   *   → 3 整块隐藏出牌评估（改用「推荐出牌」逐次点着轮换出法）。
   * 每一级都必须**先改样式、再按改完的实际高度重算手牌区**（layoutMobilePortrait）
   * 才量得准 —— 所以循环是「定级 → 定高 → 量」，量不过就往下降一级。
   * jsdom（宽 1024）量出来全是 0 → 判为放得下，停在第 0 级（完整版）；
   * 移动端（≤760px，与 CSS @media 同一条线）**只许缩减版** → 起点直接是第 2 级，
   * 第 0 / 1 级只在 PC（宽 > 760px）出现。 */
  var PevLevelCls = ['pev-l1', 'pev-l2', 'pev-l3'];

  function setPevLevel(lv) {
    G.pevLevel = lv;
    var b = document.body;
    if (!b || !b.classList) return;
    for (var i = 0; i < PevLevelCls.length; i++) b.classList.remove(PevLevelCls[i]);
    if (lv > 0 && b.classList.add) b.classList.add(PevLevelCls[lv - 1]);
  }

  // 容器里的子元素是不是折成了两行（判法同 statusbarWraps）。
  // 用**中心线**而不是 top：.actionbar 是 align-items:center，同行里按钮 / 空心 .spacer
  // 高度不同，top 会差出十几像素 → 拿 top 比会把「同一行」误判成折行。
  // 高度为 0 的元素（没内容的 .spacer）没有中心线可言，直接跳过。
  function rowWraps(el) {
    var kids = el.children, mid = null;
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (!c || !c.classList) continue;
      if (c.classList.contains('hint') || c.classList.contains('recommend')) continue; // 缩减级里已隐藏
      var cs = window.getComputedStyle ? window.getComputedStyle(c) : null;
      if (cs && cs.display === 'none') continue;
      var r = c.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) continue;
      var m = (r.top + r.bottom) / 2;
      if (mid == null) mid = m;
      else if (Math.abs(m - mid) > 2) return true;
    }
    return false;
  }

  // 移动端判定：统一走 layoutInfo()（短边 ≤500 的手机，横屏宽 844/932px 也算手机）。
  // 手机上出牌评估 / 操作栏**只许缩减版**（第 2 级：缩内容 + 两块并成一行），
  // 完整版（第 0 级）只在 PC / PAD 才有机会出现。
  // 视口量不到（0 / jsdom 默认 1024×768）时按 PC 处理 —— 与「量出来全是 0 就判放得下」同一条兜底。
  function pevNarrow() {
    var L = layoutInfo();
    return L.phone;
  }

  // 当前等级下，出牌评估 + 操作栏能不能「完整显示」：不横滚、不折行、不超一屏预算
  function pevFits() {
    var dock = $('handDock'), pev = $('playEval'), bar = $('actionbar');
    if (!dock || !pev || !bar || pev.hidden) return true;
    if (dock.scrollWidth > dock.clientWidth + 1) return false;    // 横向溢出：整块被挤出屏幕
    // 出法列表自己量一遍：它溢出时是往**操作栏底下压**（同在一行里），不会撑破
    // .hand-dock 的 scrollWidth —— 只看 dock 会漏判（实测 390×844 第 2 级
    // list.scrollWidth 316 > clientWidth 93，却因 dock 没被撑宽而误判为放得下）。
    var list = pev.querySelector('.pev-list');
    if (list && list.scrollWidth > list.clientWidth + 1) return false;
    /* 纵向：内容超过**一屏预算**（dockBudget）就得降级 —— 以前是拿
       dock.scrollHeight > dock.clientHeight 判（clientHeight 被 max-height /
       flex 收缩夹断过），但手牌区现在永不夹断、永不内滚，预算才是「一屏装不装得下」
       的真实判据；堆叠档③预算 = Infinity，这条自动放行（该档整页滚动是设计）。 */
    if (dock.scrollHeight > dockBudget() + 1) return false;
    if (G.pevLevel >= 1 && rowWraps(bar)) return false;           // 并成一行后操作栏还折行
    return true;
  }

  /* 手机横屏 / PAD 横屏：出牌评估折叠成「推荐▾」覆盖层（PAD 展开为横条）——
     切换按钮只在该形态显隐。 */
  function syncEvalToggle() {
    var L = layoutInfo();
    var b = document.body;
    var btn = $('btnEvalToggle');
    var pev = $('playEval');
    var modeOn = L.mode === 'phone-landscape' || L.mode === 'pad-landscape';
    var on = modeOn && !!pev && !pev.hidden && G.pevLevel < 3;
    if (btn) {
      btn.hidden = !on;
      btn.setAttribute('aria-expanded', (on && G.evalOpen) ? 'true' : 'false');
    }
    if (b && b.classList) {
      if (!on) G.evalOpen = false;
      b.classList.toggle('eval-open', !!(on && G.evalOpen));
    }
  }

  /* PAD 横屏：左侧「对局信息」窄栏可收起（#btnRailToggle 放在 body 级，不破坏 .board 三栏结构）。
     G.railCollapsed 跨转屏保留；其它形态按钮隐藏且不套 rail-collapsed。 */
  function syncRailToggle() {
    var L = layoutInfo();
    var b = document.body;
    var on = L.mode === 'pad-landscape';
    var btn = $('btnRailToggle');
    var collapsed = !!(on && G.railCollapsed);
    if (btn) {
      btn.hidden = !on;
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      btn.textContent = collapsed ? '› 信息' : '‹ 信息';
      btn.title = collapsed ? '展开左侧对局信息栏' : '收起左侧对局信息栏';
    }
    if (b && b.classList) b.classList.toggle('rail-collapsed', collapsed);
    if (b && b.style) {
      if (on) {
        var sb = $('statusbar');
        var top = sb ? Math.round(sb.getBoundingClientRect().bottom || 0) : 0;
        if (top > 0) b.style.setProperty('--rail-top', top + 'px');
      } else {
        b.style.removeProperty('--rail-top');
      }
    }
  }

  function layoutPevBar() {
    var pev = $('playEval');
    var narrow = pevNarrow();
    /* 这一回合没在显示 → PC 回到完整版；移动端**仍停在第 2 级**（操作栏同样只许缩减版）。
       再补一遍 layoutMobilePortrait：pev 显隐可能刚变过（内容高度跟着变），
       不重算的话牌桌 / 手牌区还停在上一次的高度 → 两区之间出空档。 */
    if (!pev || pev.hidden) {
      setPevLevel(narrow ? 2 : 0);
      layoutMobilePortrait();
      syncEvalToggle();
      return;
    }
    /* 量测期间先把过渡动画关掉：`.btn` 上挂着 `transition: all .15s`，等级一变
       字号 / 内边距就要花 150ms 渐变，而我们**紧接着就量** → 量到的全是中间值
       （实测第 2 级按钮稳态宽 144px，刚切过去那一下量到 240px）。判据忽宽忽窄，
       等级就随机跳：390×844 有时 L2、有时 L3。body.pev-measure 只在这一瞬间存在。 */
    var b = document.body;
    var has = b && b.classList;
    if (has) b.classList.add('pev-measure');
    try {
      /* 窄屏从第 2 级起量（0 / 1 两级在 ≤760px 上不许出现）；PC 从第 0 级（完整版）起。
         出法列表全端单行不折 → 放不下就沿阶梯往下降，最多到第 3 级（隐藏出牌评估）。 */
      for (var lv = narrow ? 2 : 0; lv <= 3; lv++) {
        setPevLevel(lv);
        layoutMobilePortrait();      // 内容高度变了 → 手牌区高度跟着变，才量得准
        if (pevFits() || lv >= 3) break;
      }
    } finally {
      if (has) b.classList.remove('pev-measure');
    }
    syncEvalToggle();
  }

  /* 实测：完整版放不下就切缩减版；窗口够宽后再切回完整版。
     jsdom / 不可见时 clientWidth 为 0 → 直接返回（保持默认的完整版）。 */
  function layoutStatusbar() {
    var sb = $('statusbar');
    if (!sb || !(sb.clientWidth > 0)) return;
    var L = layoutInfo();
    // L2 / L3（手机标准 / 极限档）状态带强制单行缩减文案；其余档位按实测折行切换。
    var forceCompact = L.tier >= 2;
    if (G.sbCompact) {
      G.sbCompact = false; applyStatusChips();
      if (forceCompact || statusbarWraps(sb)) { G.sbCompact = true; applyStatusChips(); }
    } else if (forceCompact || statusbarWraps(sb)) {
      G.sbCompact = true; applyStatusChips();
    }
    syncHandTabs();           // 视口跨形态变化时同步触摸端 P1/P2 标签显隐
    layoutMobilePortrait();   // 状态条高度可能变了 → 竖屏重新精确铺满一屏（横屏则清行内高度）
    layoutPevBar();           // 再看「出牌评估 + 操作栏」要不要降级（会回头复算手牌区高度）
    layoutPhoneLandscape();   // 操作栏等级变了 → 横屏叠层高度跟着重算
    syncRailToggle();         // PAD 横屏左栏开关位置（贴着状态带下沿）与显隐
  }

  function renderStatus() {
    var r = G.round;
    var zs = r.zhuangSeat();
    /* 「待定」那条说明改挂 title：正文从 163px 压到 ~63px。
       状态条在手机上本就顶着「两行」的硬上限（README 的 320×568 预算），
       多一个字就多折一行 → 牌桌直接少 34px；新增的「得分」药丸要靠这 70~100px 才塞得进同一行。 */
    $('chipDefending').title = zs == null
      ? '坐庄待定 —— 定主后才产生坐庄方'
      : '本局坐庄：' + (r.defendingTeam === myTeam() ? '我方' : '对方') + ' · ' + seatName(zs);
    var rn = $('recentN'); if (rn) rn.textContent = G.recentTricks === 0 ? '全部' : G.recentTricks + ' 轮';
    var cr = $('chipRecent');
    if (cr) {
      var nDone = G.roundLog.length;
      cr.title = nDone
        ? ('查看前面几轮各方的出牌情况（当前已打完 ' + nDone + ' 轮，默认 2 轮，可在弹窗里改）')
        : '本局还没有打完的轮次，出完一轮后即可查看';
    }
    // 状态条入口的 tooltip 跟着右栏一起刷新（同样只在元素存在时才动）
    var crT = $('chipRecentTop');
    if (crT && cr) crT.title = cr.title;
    /* 「得分」药丸：显示双方当前比分 —— 只在元素存在时追加更新，
       不动上面任何既有语句，renderStatus 的执行流不变。 */
    var scP = $('chipScore');
    var my = myTeam(), ptA = r.points[my], ptB = r.points[1 - my];
    if (scP) scP.title = '我方 ' + ptA + ' : ' + ptB + ' 对方 —— 点开看本局得分明细';
    // 所有药丸正文（含记牌 / 前几轮出牌 / 得分 / 轮到谁）统一在 applyStatusChips() 里写：
    // 完整版 / 缩减版两套文案都按 G.sbCompact 走。
    applyStatusChips();
  }

  function trumpTextShort() {
    var r = G.round;
    if (r.noTrump || !r.trumpSuit) return '无主';
    return E.SUIT_SYMBOL[r.trumpSuit] + ' ' + E.SUIT_NAME[r.trumpSuit];
  }

  // 定主的**级牌部分**（只有级牌：「♦6♦6」）。
  // 现在只剩两处用它 —— 定主选项按钮的 <small> 和「定主优势分析」标题，
  // 那里本来就在逐个列候选组合，短标签更好排。
  // 需要「王 + 级牌 + 2」完整点名的地方（中央提示 / 座位徽章 / declarerCards）
  // 一律用下面的 declUseLabel。
  function declCardsLabel(decl) {
    if (!decl) return '';
    var cards = decl.cards || [];
    var s = cards.length ? cards.map(cardShort).join('') : (decl.label || '');
    return decl.noTrump ? s + ' · 无主' : s;
  }

  /*
   * 定主**实际用到的完整牌组**：王 → 级牌 → 2
   *   「下家 定主 大王 ♦6♦6 ♥2」
   * 这才是「说清楚王大小 / 级数花色 / 2 花色」的意思 —— 三段分别点名
   * 用了哪张王、哪门花色的级牌、哪张 2。三者之间留一个空格，
   * 级牌那两张之间不留（它们是一对 /一个组合）。
   *
   * 老快照、老存档的 bestDeclaration 里没有 useJoker / useTwo，
   * 此时退回只显示级牌 —— 绝不能因为缺字段就报错或显示成空。
   */
  function declUseLabel(decl) {
    if (!decl) return '';
    var g = [];
    if (decl.useJoker) g.push(cardShort(decl.useJoker));
    var lv = decl.cards || [];
    if (lv.length) g.push(lv.map(cardShort).join(''));
    if (decl.useTwo) g.push(cardShort(decl.useTwo));
    var s = g.length ? g.join(' ') : (decl.label || '');
    return decl.noTrump ? s + ' · 无主' : s;
  }

  function seatInfoHTML(seat) {
    var r = G.round;
    var isZhuang = seat === r.zhuangSeat();
    var decl = (seat === r.declarerSeat && r.bestDeclaration) ? r.bestDeclaration : null;
    // 在线模式：给每个座位挂一枚炫酷的「东 / 北 / 西 / 南」方位徽章
    var dk = seatDirKey(seat);
    var dir = dk
      ? '<span class="dir-badge sm dir-' + dk + '" title="' + ONLINE_SEAT_NAMES[seat] + '">' +
        DIR_FULL[((seat % 4) + 4) % 4] + '</span> '
      : '';
    // 在线模式：该真人已退出房间 → 由机器人接管，挂一枚提示徽章
    var takeover = !!(G.online && G.netAbsent && G.netAbsent[seat]);
    // 在线模式：这个座位上坐的是机器人（机器人取的是「二字文雅词」名字，
    // 光看名字分不出人机，所以在名字后面挂一枚 🤖）
    var isBot = !!(G.online && G.netBots && G.netBots[seat]);
    return '<span class="pname">' + dir +
      (!G.isSpectator && seat === G.mySeat ? '★ ' : '') + seatName(seat) +
      (isBot ? ' <span class="badge bot-tag" title="机器人玩家">🤖</span>' : '') +
      ' <span class="badge badge-team-' + (teamOf(seat) === myTeam() ? 'a' : 'b') + '">' + (teamOf(seat) === myTeam() ? '我方' : '对方') + '</span>' +
      (takeover ? ' <span class="badge absent-tag" title="该玩家已退出房间，机器人正在替他打牌">🤖接管中</span>' : '') +
      (isZhuang ? ' <span class="badge badge-zhuang">庄</span>' : '') +
      (decl ? ' <span class="badge badge-liang">定主 ' + declUseLabel(decl) + '</span>' : '') +
      (r.turn === seat && r.phase === 'playing' && !G.showingTrick ? ' <span class="badge badge-turn">出</span>' : '') +
      '</span>' +
      '<span class="pcount">' + handCount(seat) + ' 张</span>';
  }

  // 桌上四方都挂名牌（**含真人玩家自己这一方**，双人同屏时 0 / 2 两位真人的名牌都在）；
  // 牌桌上不再画「手牌牌背」（card-back mini）—— 张数本来就写在名牌的「N 张」里。
  function renderSeats() {
    for (var pos = 0; pos < 4; pos++) {
      var el = $('seat' + pos); if (!el) continue;
      var seat = a(pos);                       // 屏幕位置 → 绝对座位（在线模式会转桌）
      el.innerHTML = '<div class="seat-info">' + seatInfoHTML(seat) + '</div>';
    }
  }

  // ---- 本房人员（左栏）----
  // 真人（在线 / 掉线 · 🤖接管中 · 🤖托管）· 看客（在线 / 掉线中 / 已离开）· 机器人 · 空位。
  // **在座真人与看客看到的是同一份**，随每份快照实时刷新；单机牌局整块隐藏。
  var memberTick = null;
  function renderRoomMembers() {
    var card = $('memberCard');
    if (!card) return;
    if (!G.online) {
      if (memberTick) { clearTimeout(memberTick); memberTick = null; }
      card.hidden = true;
      return;
    }
    card.hidden = false;

    var list = $('memberList');
    var cnt = $('memberCount');
    var lb = G.netLobby;
    if (!lb) {                                  // 还没等到房间状态
      if (list) list.innerHTML = '<span class="hint">正在等待房间状态…</span>';
      if (cnt) cnt.textContent = '--';
      return;
    }

    var rows = ['<div class="mem-head">四方座位</div>'];
    var humans = 0, bots = 0, pend = false;     // pend = 有人掉线但还没过宽限期 → 到点自己再翻一次牌

    (lb.seats || []).forEach(function (s, i) {
      var head = '<span class="dir-badge sm dir-' + DIR_KEYS[i] + '">' + DIR_FULL[i] + '</span>';
      if (!s || s.empty) {
        rows.push('<div class="mem-row free">' + head + '<span class="mem-name">空位</span></div>');
        return;
      }
      var tags = [];
      if (s.isMe) tags.push('<span class="mem-tag me">你</span>');
      if (s.isBot) {
        bots++;
        tags.push('<span class="mem-tag bot">🤖 机器人</span>');
      } else {
        humans++;
        tags.push('<span class="mem-tag ' + (s.connected ? 'on' : 'off') + '">' +
          (s.connected ? '在线' : '掉线') + '</span>');
        if (!s.connected && !s.absent) pend = true;   // 还在宽限期里，稍后会翻成「接管中」
        if (s.absent) tags.push('<span class="mem-tag takeover">🤖接管中</span>');
        if (s.auto) tags.push('<span class="mem-tag auto">🤖托管</span>');
      }
      rows.push('<div class="mem-row">' + head +
        '<span class="mem-name">' + esc(s.name || '') + '</span>' +
        '<span class="mem-tags">' + tags.join('') + '</span></div>');
    });

    var specs = lb.spectators || [];
    if (specs.length) {
      rows.push('<div class="mem-head">👁 看客（' + specs.length + '）</div>');
      specs.forEach(function (sp) {
        var tags = [];
        if (sp.isMe) tags.push('<span class="mem-tag me">你</span>');
        if (sp.connected === false) {
          if (!sp.left) pend = true;                 // 还在宽限期里，稍后会翻成「已离开」
          tags.push('<span class="mem-tag ' + (sp.left ? 'left' : 'off') + '">' +
            (sp.left ? '已离开' : '掉线中') + '</span>');
        } else {
          tags.push('<span class="mem-tag on">在线</span>');
        }
        rows.push('<div class="mem-row spec">' +
          '<span class="mem-name">👁 ' + esc(sp.name || '') + (sp.isMe ? '（你）' : '') + '</span>' +
          '<span class="mem-tags">' + tags.join('') + '</span></div>');
      });
    }

    if (list) list.innerHTML = rows.join('');
    if (cnt) cnt.textContent = '真' + humans + ' · 机' + bots + ' · 看' + specs.length;

    // 「掉线 → 🤖接管中」「掉线中 → 已离开」是服务端**宽限期到点**才发生的，
    // 那一刻并不会推快照 —— 自己定时再画一次，徽章才不会一直卡在旧状态。
    if (pend && !memberTick) {
      memberTick = setTimeout(function () {
        memberTick = null;
        if (G.online) renderRoomMembers();
      }, 1000);
    } else if (!pend && memberTick) {
      clearTimeout(memberTick); memberTick = null;
    }
  }

  // ---- 看客：底部手牌区换成「底牌 + 四家明牌」 ----
  // （本房人员名单在左栏 renderRoomMembers 里画，这里不再重复填 #memberList）
  function renderSpectatorDock() {
    var r = G.round;
    // 看客没有「我」：#handToolbar1 整条按需求不显示（style.css 的 body.spec-mode 规则），
    // 这里把 #myInfo 一并清空 —— DOM 里不再留一句没人看的看客说明（原为
    // 「👁 看客视角 / 你没有手牌，但四家手牌与底牌都是明的 · 房间 XXXX」）。
    var mi = $('myInfo'); if (mi) mi.innerHTML = '';
    var h0 = $('hand0'); if (h0) h0.innerHTML = '';
    var hr = $('handRow0'); if (hr) hr.hidden = true;
    var hr2 = $('handRow2'); if (hr2) hr2.hidden = true;
    var tb2 = $('handToolbar2'); if (tb2) tb2.hidden = true;  // 看客没有第二条工具栏
    var tabs = $('handTabs'); if (tabs) tabs.hidden = true;
    var gh = $('grpHint'); if (gh) gh.innerHTML = '';

    // 看客入口条：四家明牌默认展开，可一键收起让出牌桌空间（状态跨渲染保留）
    var sbar = $('specBar');
    if (sbar) sbar.hidden = false;
    var sbtn = $('btnSpecToggle');
    if (sbtn) {
      sbtn.textContent = G.specOpen ? '收起明牌' : '展开明牌';
      sbtn.setAttribute('aria-expanded', G.specOpen ? 'true' : 'false');
    }

    var box = $('specPanel');
    if (box) {
      box.hidden = !G.specOpen;
      // 顶部说明行 .spec-head（含 #specRoom「房间 XXXX」）已按需求整体删除 ——
      // 房间名只由状态条的房间药丸承载，这里不再往面板里重复第二遍。

      // 四家手牌全明（带东南西北徽章）
      var hands = $('specHands');
      if (hands) {
        hands.innerHTML = [0, 1, 2, 3].map(function (s) {
          var cards = r.hands[s] || [];
          return '<div class="spec-block"><div class="spec-block-head">' +
            '<span class="dir-badge sm dir-' + DIR_KEYS[s] + '">' + DIR_FULL[s] + '</span>' +
            '<b>' + esc(seatName(s)) + '</b>' +
            '<span class="sb-count">' + cards.length + ' 张</span></div>' +
            '<div class="seat-hand-face">' + sortedHand(s).map(function (c) {
              return cardHTML(c, { ctx: r.ctx(), seat: null, grp: 'spec' });
            }).join('') + '</div></div>';
        }).join('');
      }

      // 「看底牌」按钮 + #modalSpecKitty 底牌弹窗已按需求隐藏下线 ——
      // 原先往 #specKittyCount / #specKitty 填底牌的那段渲染一并移除，
      // 看客面板现在只画四家明牌；记牌器的底牌标注仍走 seesKitty()，不受影响。
    }

    // 四家明牌刚画进 DOM → 立刻按可用宽度排成叠放（一行，或最多两行）
    layoutHands();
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
    // 分组先后**按座位取**：双人同屏时玩家2 拖乱的组不会动到玩家1 的牌
    groupOrderOf(seat).forEach(function (k, i) { if (pos[k] == null) pos[k] = i; });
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
  // dragSeat / dropSeat：两手牌的 data-grp 取值是同一套（同一组名），
  // 不带座位会把另一手牌也一起点亮、甚至跨手换序 —— 双人同屏必须按座位圈死。
  var dragGrp = null, dropGrp = null, dragSeat = null, dropSeat = null;

  function seatOfCard(el) {
    var s = el ? el.getAttribute('data-seat') : null;
    return (s === '' || s == null) ? null : parseInt(s, 10);
  }

  function markGroup(gid, cls, on, seat) {
    if (!gid || !document.querySelectorAll) return;
    var list = document.querySelectorAll('#handDock .card[data-grp="' + gid + '"]' +
      (seat != null ? '[data-seat="' + seat + '"]' : ''));
    for (var i = 0; i < list.length; i++) list[i].classList.toggle(cls, !!on);
  }

  function clearDragMarks() {
    markGroup(dragGrp, 'dragging', false, dragSeat);
    markGroup(dropGrp, 'drop-target', false, dropSeat);
    dragGrp = null; dropGrp = null; dragSeat = null; dropSeat = null;
  }

  // 把某个座位的分组顺序恢复成默认（**只动这一位**，另一手牌原样不动）
  function resetGroupOrder(seat) {
    if (seat == null) seat = 0;
    setGroupOrder(seat, E.DEFAULT_GROUP_ORDER.slice());
    persistSettings();
    render();
    toast((G.partnerHuman ? seatName(seat) + '：' : '') + '已重置分组顺序：' + groupOrderText(seat));
  }

  // 把 from 组整体挪到 to 组现在所在的位置（to 不动，其余依次顺延）
  function moveGroup(from, to, seat) {
    if (!from || !to || from === to) return false;
    if (seat == null) seat = 0;
    var order = groupOrderOf(seat).slice();
    var fi = order.indexOf(from);
    var ti = order.indexOf(to);
    if (fi === -1 || ti === -1 || fi === ti) return false;
    order.splice(fi, 1);
    ti = order.indexOf(to);
    if (ti === -1) return false;
    order.splice(ti, 0, from);
    setGroupOrder(seat, normalizeGroupOrder(order));
    persistSettings();
    render();
    toast((G.partnerHuman ? seatName(seat) + '：' : '') + '分组顺序：' + groupOrderText(seat));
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
      dragSeat = seatOfCard(el);
      dropGrp = null; dropSeat = null;
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move';
        try { ev.dataTransfer.setData('text/plain', dragGrp); } catch (e) {}
      }
      markGroup(dragGrp, 'dragging', true, dragSeat);
    }, false);

    dock.addEventListener('dragover', function (ev) {
      if (!dragGrp) return;
      var el = cardOf(ev);
      if (!el) return;
      var tgt = el.getAttribute('data-grp');
      if (!tgt || tgt === dragGrp) return;
      // 只能在**同一手牌**里换组：跨手的落点直接忽略
      if (seatOfCard(el) !== dragSeat) return;
      if (ev.preventDefault) ev.preventDefault();
      if (ev.dataTransfer) { try { ev.dataTransfer.dropEffect = 'move'; } catch (e) {} }
      if (dropGrp !== tgt) {
        markGroup(dropGrp, 'drop-target', false, dropSeat);
        dropGrp = tgt; dropSeat = dragSeat;
        markGroup(dropGrp, 'drop-target', true, dropSeat);
      }
    }, false);

    dock.addEventListener('drop', function (ev) {
      if (!dragGrp || !dropGrp) return;
      if (ev.preventDefault) ev.preventDefault();
      var from = dragGrp, to = dropGrp, seat = dragSeat;
      clearDragMarks();
      moveGroup(from, to, seat);
    }, false);

    dock.addEventListener('dragend', clearDragMarks, false);
  }

  /* ---- 触摸端双人同屏：P1 / P2 标签切换当前单手牌 ----
   * PC（细指针）仍保持上下两行同时显示（既有测试与键鼠体验不变）；
   * 手机 / PAD（粗指针或短边 ≤500）只显示当前标签那一手，省出牌桌高度。 */
  function handTabMode() {
    if (!G.partnerHuman || G.isSpectator) return false;
    var L = layoutInfo();
    return !!(L && (L.phone || L.pad));
  }

  function syncHandTabs() {
    var tabs = $('handTabs');
    var on = handTabMode();
    if (tabs) tabs.hidden = !on;
    var hr0 = $('handRow0'), hr2 = $('handRow2');
    var tb1 = $('handToolbar1'), tb2 = $('handToolbar2');
    if (!G.partnerHuman || G.isSpectator) {
      if (tabs) tabs.hidden = true;
      return;
    }
    if (on) {
      if (G.handTab !== 2) G.handTab = 0;
      if (hr0) hr0.hidden = G.handTab !== 0;
      if (tb1) tb1.hidden = G.handTab !== 0;
      if (hr2) hr2.hidden = G.handTab !== 2;
      if (tb2) tb2.hidden = G.handTab !== 2;
    } else {
      // 回到 PC：双人同屏恢复上下两行同时显示
      if (hr0) hr0.hidden = false;
      if (tb1) tb1.hidden = false;
      if (hr2) hr2.hidden = false;
      if (tb2) tb2.hidden = false;
    }
    var b0 = $('handTab0'), b2 = $('handTab2');
    if (b0) {
      b0.textContent = 'P1 ' + seatName(0);
      b0.classList.toggle('active', G.handTab === 0);
      b0.setAttribute('aria-selected', G.handTab === 0 ? 'true' : 'false');
    }
    if (b2) {
      b2.textContent = 'P2 ' + seatName(2);
      b2.classList.toggle('active', G.handTab === 2);
      b2.setAttribute('aria-selected', G.handTab === 2 ? 'true' : 'false');
    }
  }

  function renderDock() {
    var r = G.round;
    var me = G.mySeat;
    var sp = $('specPanel'); if (sp) sp.hidden = true;
    var sbar = $('specBar'); if (sbar) sbar.hidden = true;
    // 「看底牌」按钮与 #modalSpecKitty 已隐藏下线 → 没有孤儿弹窗要收
    var hr0 = $('handRow0'); if (hr0) hr0.hidden = false;
    $('myInfo').innerHTML = seatInfoHTML(me);
    $('hand0').innerHTML = handCardsHTML(me);
    var gh = $('grpHint');
    if (gh) gh.innerHTML = '🃏 ' + groupHintText(me);
    $('handRow0').classList.toggle('active', G.pendingSeat === me || (!G.partnerHuman && r.turn === me));

    if (G.partnerHuman) {
      $('handRow2').hidden = false;
      var tb2 = $('handToolbar2'); if (tb2) tb2.hidden = false;
      $('handLabel2').textContent = seatName(2) + ' 手牌';
      $('hand2').innerHTML = handCardsHTML(2);
      $('handRow2').classList.toggle('active', G.pendingSeat === 2 || r.turn === 2);
      $('handLabel0').textContent = seatName(0) + ' 手牌';
      // 玩家2 自己那条工具栏：成对提示按**他那手牌**算；托管按钮态由 renderAuto 按 on2 填
      var mi2 = $('myInfo2'); if (mi2) mi2.innerHTML = seatInfoHTML(2);
      var gh2 = $('grpHint2'); if (gh2) gh2.innerHTML = '🃏 ' + groupHintText(2);
    } else {
      $('handRow2').hidden = true;
      var tb2b = $('handToolbar2'); if (tb2b) tb2b.hidden = true;
      $('handLabel0').textContent = G.online ? seatName(me) + '（你）' : '你';
    }

    // 触摸端双人同屏：待出牌座位变化时自动切到对应标签（同一回合内用户仍可手动切）
    if (handTabMode()) {
      var pend = (G.pendingType === 'play' && (G.pendingSeat === 0 || G.pendingSeat === 2))
        ? G.pendingSeat : null;
      if (pend != null && pend !== G.tabPending) { G.handTab = pend; G.tabPending = pend; }
      if (pend == null) G.tabPending = null;
    } else {
      G.tabPending = null;
    }
    syncHandTabs();

    // 手牌 DOM 刚重画完 → 重算叠放的列数与步长。
    // 这是**纯追加**的一行：上面的渲染逻辑一个字没动，layoutHand 在
    // jsdom（clientWidth 为 0）里直接返回，不写任何样式。
    layoutHands();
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
      var slot = $('slot' + d(p.seat)); if (!slot) return;   // 在线会转桌：牌跟着座位转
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
    layoutTrickStacks();     // 出牌区刚换过牌 → 按叠放档位 / 中央格可用宽排步长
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

  // 侧栏「当前定主」展示块：大图标 + 级牌 + 定主者（写清用了哪张王 / 哪门级牌 / 哪张 2）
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
        (declUseLabel(r.bestDeclaration) || '—') + '</span>';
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

  // 「回顾 · 已结束的局」块已删（统计弹窗里的 #replayCard 元素一并移除）。
  // 逐局回顾仍可从**统计弹窗每行的「回顾」按钮**（[data-review] → openReplay）进入，
  // 以及结算 / 游戏结束弹窗的「回顾本局」按钮 —— 功能一个不少。

  /*
   * 侧栏是**纯展示**。任何一块出错都只能让那一块空白，
   * 绝不能让 render() 中断 —— 否则 renderActionbar 不执行、定主弹窗也打不开，
   * 表现出来就是「定主功能坏了、无法定主」。
   */
  function sideSafe(fn) {
    try { fn(); } catch (e) { if (window.console && console.warn) console.warn('[侧栏渲染]', e); }
  }

  // 状态条「得分」药丸点开的弹窗：结构复刻左栏 .score-card，但**不带 id**
  // （#scoreA / #scoreCardsA 等 id 只属于左栏，重复 id 会让 $() 取错元素）
  function buildLiveScore() {
    var body = $('liveScoreBody');
    if (!body) return;
    var r = G.round;
    if (!r) { body.innerHTML = '<div class="score-card"><div class="sc-empty">牌局尚未开始</div></div>'; return; }
    var sub = '目标：对方 < 80 分' +
      (r.kittyFaceDown ? ' · 底牌暗置（' + r.kittyPoints + ' 分不入局）'
        : (r.kittyPoints ? ' · 底牌 +' + r.kittyPoints : ''));
    body.innerHTML =
      '<div class="score-card">' +
      '<div class="score-title">本局得分</div>' +
      '<div class="score-row"><span class="team team-a">我方</span><b>' + r.points[myTeam()] + '</b></div>' +
      '<div class="score-cards">' + scoreCardsHTML(myTeam()) + '</div>' +
      '<div class="score-row"><span class="team team-b">对方</span><b>' + r.points[1 - myTeam()] + '</b></div>' +
      '<div class="score-cards">' + scoreCardsHTML(1 - myTeam()) + '</div>' +
      '<div class="score-sub">' + sub + '</div>' +
      '</div>';
  }

  /* ---- 统一「本局信息」抽屉 ----
   * 手机 / PAD 隐藏左右栏后，由状态条「主牌」药丸打开；内容复用左栏模板：
   *   当前定主（#trumpCard 的 innerHTML）＋ 得分明细（buildLiveScore 的 #liveScoreBody）
   *   ＋ 局数 / 坐庄 / 房间 / 本房人员（在线时复制 #memberList）。
   * PC 左栏仍常驻；chipCounter / chipRecentTop / chipScore 仍打开原弹窗（契约不变）。 */
  function infoMemberHTML() {
    if (!G.online) {
      return '<div class="score-title">👥 本房人员</div>' +
        '<div class="sc-empty">单机模式 · 没有在线房间人员</div>';
    }
    var list = $('memberList');
    var cnt = $('memberCount');
    var html = '<div class="score-title">👥 本房人员 <span class="sb-count">' +
      esc(cnt ? cnt.textContent : '') + '</span></div><div class="member-list">';
    html += (list && list.innerHTML) ? list.innerHTML : '<span class="hint">正在等待房间状态…</span>';
    return html + '</div>';
  }

  function infoLine(label, value) {
    return '<div class="result-line"><span>' + esc(label) + '</span><b>' + value + '</b></div>';
  }

  function buildInfoDrawer() {
    var body = $('infoDrawerBody');
    if (!body) return;
    var r = G.round;
    var trumpHTML = '';
    try {
      if (r) renderTrumpCard();
      var tc = $('trumpCard');
      if (tc) trumpHTML = tc.innerHTML;
    } catch (e) { /* 侧栏出错不影响抽屉其它块 */ }
    if (!trumpHTML) {
      trumpHTML = '<div class="score-title">当前定主</div><div class="sc-empty">牌局尚未开始</div>';
    }
    var scoreHTML = '';
    try {
      buildLiveScore();
      var ls = $('liveScoreBody');
      if (ls) scoreHTML = ls.innerHTML;
    } catch (e2) { /* 用兜底文案 */ }
    if (!scoreHTML) {
      scoreHTML = '<div class="score-card"><div class="sc-empty">牌局尚未开始</div></div>';
    }

    var lines = '';
    if (r) {
      var zs = r.zhuangSeat();
      lines += infoLine('局数', '第 ' + G.roundNo + ' 局');
      lines += infoLine('坐庄', zs == null ? '待定'
        : esc(seatName(zs)) + ' · ' + (r.defendingTeam === myTeam() ? '我方' : '对方'));
      lines += infoLine('主牌', esc(trumpTextShort()));
      lines += infoLine('级牌', '我方 ' + E.rankLabel(G.levels[0]) + ' / 对方 ' + E.rankLabel(G.levels[1]));
      lines += infoLine('阶段', esc(G.phaseName || '--'));
    }
    lines += infoLine('房间', G.online
      ? esc(G.netRoomCode || (G.room && G.room.code) || '在线房间')
      : '单机模式');

    body.innerHTML =
      '<section class="drawer-section"><div class="trump-card info-trump">' + trumpHTML + '</div></section>' +
      '<section class="drawer-section"><div class="info-score">' + scoreHTML + '</div></section>' +
      '<section class="drawer-section">' +
        '<div class="score-title">对局概况</div>' +
        '<div class="info-lines">' + lines + '</div>' +
        '<div class="drawer-actions">' +
          '<button class="btn btn-ghost btn-xs" id="infoBtnCounter">记牌器</button>' +
          '<button class="btn btn-ghost btn-xs" id="infoBtnRecent">前几轮出牌</button>' +
          '<button class="btn btn-ghost btn-xs" id="infoBtnScore">本局得分</button>' +
        '</div>' +
      '</section>' +
      '<section class="drawer-section">' + infoMemberHTML() + '</section>';

    var bCounter = $('infoBtnCounter');
    if (bCounter) bCounter.addEventListener('click', function () {
      closeInfoDrawer(); buildCounter(); openModal('modalCounter');
    });
    var bRecent = $('infoBtnRecent');
    if (bRecent) bRecent.addEventListener('click', function () {
      closeInfoDrawer(); buildRecent(); openModal('modalRecent'); layoutRpStacks();
    });
    var bScore = $('infoBtnScore');
    if (bScore) bScore.addEventListener('click', function () {
      closeInfoDrawer(); buildLiveScore(); openModal('modalLiveScore');
    });
  }

  function openInfoDrawer() {
    G.infoOpen = true;
    buildInfoDrawer();
    var d = $('infoDrawer'), bd = $('infoDrawerBackdrop');
    if (bd) bd.classList.remove('hidden');
    if (d) d.classList.remove('hidden');
    var trig = $('chipTrump');
    if (trig && trig.setAttribute) trig.setAttribute('aria-expanded', 'true');
  }

  function closeInfoDrawer() {
    G.infoOpen = false;
    var d = $('infoDrawer'), bd = $('infoDrawerBackdrop');
    if (bd) bd.classList.add('hidden');
    if (d) d.classList.add('hidden');
    var trig = $('chipTrump');
    if (trig && trig.setAttribute) trig.setAttribute('aria-expanded', 'false');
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
    sideSafe(function () {
      var cs = $('counterSub');
      if (cs) cs.textContent = '已出 ' + G.memory.played.length + ' / 108 张';
    });
    if (G.infoOpen) sideSafe(buildInfoDrawer);
  }

  // 当前最强定主提示：「✅ <b>名字</b> 已定主 <牌组>」
  function bestDeclareNoticeHTML(r) {
    if (!r || !r.bestDeclaration) return '';
    var b = r.bestDeclaration;
    var bs = b.seat != null ? b.seat : r.declarerSeat;
    if (bs == null) return '';
    return '✅ <b>' + seatName(bs) + '</b> 已定主 ' + declUseLabel(b);
  }

  function renderActionbar() {
    var bar = $('actionbar'); var r = G.round;
    var html = '';

    if (G.isSpectator) {
      html += '<span class="hint">👁 看客视角 · 你正在观战，四家手牌与底牌都是明的</span>';
    } else if (G.thinking && G.phaseName === '定主思考') {
      // 定主思考（本地 / 在线同一套操作栏）：真人可点「立即开始定主」提前弹窗；
      // 只影响该真人，其他玩家继续倒计时到结束。
      var thinkTxt = thinkScoreText(r);
      var actedMe = declareActed(G.mySeat);
      var tbest = bestDeclareNoticeHTML(r);
      html += '<span class="hint">🧠 <b>定主思考</b> · 还剩 <b class="think-num">' +
        G.thinkingSec + '</b> 秒';
      if (actedMe) html += ' · 你已完成定主 / 过，等倒计时结束';
      else html += (thinkTxt || ' · 四家正在评估手牌…');
      if (G.centerMsg) html += '　·　' + G.centerMsg;
      if (tbest) html += '　·　' + tbest;
      html += '</span>';
      html += '<div class="spacer"></div>';
      if (autoSeatsOn().length) html += '<button class="btn btn-ghost" id="btnAutoOff">关闭托管</button>';
      var eSeats = earlyDeclareSeats();
      eSeats.forEach(function (s, i) {
        var label = (G.partnerHuman && eSeats.length > 1 ? seatName(s) + ' · ' : '') + '立即开始定主';
        html += '<button class="btn btn-accent" id="' + (i === 0 ? 'btnThinkSkip' : 'btnThinkSkip' + (i + 1)) +
          '" data-early-seat="' + s + '">' + label + '</button>';
      });
    } else if (autoSeatsOn().length && !manualPending()) {
      /*
       * 只有「没有任何一位真人在等人工决策」时才整段显示托管提示。
       * 否则（双人同屏：玩家1 托管、玩家2 等着出牌）必须往下走，
       * 让玩家2 拿到出牌 / 推荐出牌 / 清空这组按钮。
       * 正在托管的那一位由状态条药丸 #chipAuto + 各自的「🤖 托管」按钮体现。
       */
      var autoWho = G.partnerHuman ? autoSeatsOn().map(seatName).join('、') + ' · ' : '';
      html += '<span class="hint">🤖 托管中 · <b>' + autoWho + strategyLabel() + '</b> · 每 ' + G.auto.intervalMs + ' 毫秒出一张</span>';
      html += '<div class="spacer"></div>';
      html += '<button class="btn btn-accent" id="btnAutoOff">关闭托管</button>';
    } else if (G.showingTrick) {
      html += '<span class="hint">本轮出牌展示中' + (G.online ? '' : '（' + G.trickDisplayMs + ' 毫秒）') +
        '，随后进入下一轮…</span>';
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
      /* 两套文案（完整 / 缩减「推荐」）都写进 DOM，由 body.pev-l2 / pev-l3 切换 */
      html += '<button class="btn btn-accent" id="btnHint"><span class="lbl-full">推荐出牌</span>' +
        '<span class="lbl-short">推荐</span></button>';
      html += '<button class="btn btn-ghost" id="btnClear">清空</button>';
      html += '<button class="btn btn-primary" id="btnPlay"' + (legal ? '' : ' disabled') + '>出牌</button>';
    } else if (G.pendingType === 'kitty') {
      html += '<span class="hint">选择 8 张扣底牌，或点“推荐扣牌”…</span>';
    } else if (declareModalSeatNow() != null) {
      var modalBest = bestDeclareNoticeHTML(r);
      html += '<span class="hint">请在弹窗中选择定主…（坐庄人不能定主）' +
        (G.thinking ? '　·　定主思考还剩 <b class="think-num">' + G.thinkingSec + '</b> 秒' : '') +
        (modalBest ? '　·　' + modalBest : '') + '</span>';
    } else if (r && r.phase === 'declaring') {
      /*
       * 正在定主、但**轮不到你**（你是坐庄人 / 机器人优先中 / 已行动）：
       * 必须把原因写清楚 —— 否则状态条只显示「定主」，看起来就像「定主功能坏了、窗口不弹」。
       */
      var dbest = bestDeclareNoticeHTML(r);
      var declWhy;
      if (G.online) {
        if (declareActed(G.mySeat)) {
          declWhy = '你已定主 / 过 · 等其余玩家定主…';
        } else if (!r.canDeclare(G.mySeat)) {
          declWhy = '你是<b>坐庄人</b>，本局<b>不能定主</b> · 等其余三家定主…';
        } else {
          declWhy = '定主进行中 · 机器人优先行动，排到你时会自动弹窗';
        }
      } else {
        var waitingHuman = null;
        var mySeats = humanSeats();
        for (var mi = 0; mi < mySeats.length; mi++) {
          var hs = mySeats[mi];
          if (!declareActed(hs) && r.canDeclare(hs) && !autoOn(hs)) { waitingHuman = hs; break; }
        }
        if (!r.canDeclare(G.mySeat) && waitingHuman == null) {
          declWhy = '你是<b>坐庄人</b>，本局<b>不能定主</b> · 等其余三家定主…';
        } else if (declareActed(G.mySeat) && waitingHuman == null) {
          declWhy = '你已定主 / 过 · 等其余玩家定主…';
        } else {
          declWhy = '定主进行中 · 机器人优先行动，排到你时会自动弹窗';
        }
      }
      html += '<span class="hint">' + (G.centerMsg ? G.centerMsg + '　' : '') +
        (dbest ? dbest + '　' : '') + declWhy + '</span>';
    } else {
      html += '<span class="hint">' + (G.centerMsg || G.phaseName) + '</span>';
    }
    bar.innerHTML = html;
    // PAD 竖屏 / 横屏：操作簇只在真有按钮时悬浮（纯提示态不画空胶囊）
    bar.classList.toggle('has-actions', !!bar.querySelector('.btn'));

    var btnPlay = $('btnPlay'); if (btnPlay) btnPlay.addEventListener('click', confirmHumanPlay);
    var btnHint = $('btnHint'); if (btnHint) btnHint.addEventListener('click', hintPlay);
    var btnClear = $('btnClear'); if (btnClear) btnClear.addEventListener('click', function () { G.recommendText = ''; G.recommendCards = null; G.playEvalSel = -1; clearSelection(); render(); });
    var btnAutoOff = $('btnAutoOff'); if (btnAutoOff) btnAutoOff.addEventListener('click', turnOffAllAuto);
    bar.querySelectorAll('[data-early-seat]').forEach(function (b) {
      b.addEventListener('click', function () {
        var s = parseInt(b.getAttribute('data-early-seat'), 10);
        requestEarlyDeclare(s);
      });
    });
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
      '<li><b>双副牌</b>：108 张（两副各 54 张，含小王/大王），4 人两两组队，<b>你 + 对家 = 我方</b>，下家 + 上家 = 对方。</li>' +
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
      '<b>默认 15 秒</b>，在右侧「设置 → 定主思考」里可改（0 ~ 60000 毫秒，<b>填 0 直接跳过</b>）；' +
      '在线模式由<b>房间设置</b>统一决定并同步给所有玩家（东家可改，0 = 跳过）。' +
      '期间状态条会<b>倒计时</b>并显示<b>你自己的定主评分</b>；机器人<b>不动</b>、也不会自动弹窗。' +
      '合规真人可点<b>「立即开始定主」</b><b>立刻弹窗</b>定主或过，<b>只影响自己</b>，其他玩家继续倒计时到结束；' +
      '思考期已定主 / 过算<b>本局最终确定</b>，进入定主中后不再二次行动。' +
      '<b>倒计时结束后进入「定主中」</b>：<b>机器人 / 托管优先行动</b>（可用更强组合<b>改定主</b>压过真人，' +
      '形式二锁主仍除外），机器人走完后<b>未行动的真人按次序自动弹窗</b>；' +
      '<b>每家每局只决定一次</b>，不再有额外的抢先定主按钮。</li>' +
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
      '<b>「推荐出牌」按钮 = 直接选中评分最高的那一手</b>，' +
      '<b>再点一下就在其余「出法」之间依次轮换</b>（换完一圈回头）——' +
      '出牌评估面板被屏幕压到第 3 级整块隐藏时，靠它逐个看候选。' +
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
      '<b>定主</b>须同时持有王/2/级数牌、且坐庄人不能定主；定主思考结束后机器人优先且可用更强组合改定主（形式二锁主除外）；不做“甩牌/丢牌”(throwing)；跟牌只强制“跟花色+跟张数+（有对跟对）”，' +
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
    closeInfoDrawer();
  }

  // ------------------------------------------------------------------
  // 测试 / 调试钩子（不影响正常玩法）
  // ------------------------------------------------------------------
  window.ShuangShengApp = {
    G: G,
    d: d, a: a,
    seatName: seatName,
    enterOnline: enterOnline,
    leaveOnline: leaveOnline,
    onNetState: onNetState,
    onNetStatus: onNetStatus,
    act: act,
    renderLobby: renderLobby,
    // 状态条药丸：强制切完整 / 缩减版（测试 / 调试用；正常由 layoutStatusbar 自动切）
    setStatusCompact: function (v) { G.sbCompact = !!v; applyStatusChips(); },
    layoutStatusbar: layoutStatusbar,
    layoutMobilePortrait: layoutMobilePortrait,
    layoutPhoneLandscape: layoutPhoneLandscape,
    dockBudget: dockBudget,
    // 统一布局模式 / L0–L3 分级（测试 / 调试用）
    computeLayout: computeLayout,
    detectLayout: detectLayout,
    refreshLayoutMode: refreshLayoutMode,
    layoutInfo: layoutInfo,
    // 出牌评估 / 操作栏三级缩减：强制定级 + 实测量（测试 / 调试用；正常由 layoutPevBar 自动定）
    setPevLevel: setPevLevel,
    layoutPevBar: layoutPevBar,
    pevFits: pevFits,
    pevNarrow: pevNarrow,
    // 第 2 步：统一本局信息抽屉 / 触摸端 P1-P2 标签 / 看客明牌折叠 / 横屏评估覆盖层
    openInfoDrawer: openInfoDrawer,
    closeInfoDrawer: closeInfoDrawer,
    buildInfoDrawer: buildInfoDrawer,
    handTabMode: handTabMode,
    syncHandTabs: syncHandTabs,
    syncEvalToggle: syncEvalToggle,
    syncRailToggle: syncRailToggle
  };

  // ------------------------------------------------------------------
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();
