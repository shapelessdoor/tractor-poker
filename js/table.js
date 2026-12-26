/* ============================================================
 * 双升扑克 · 在线牌桌（服务端权威状态机）
 *
 * 一个 Table = 一个房间：落座阶段 → 定主 → 扣底牌 → 出牌 → 结算 → 下一局。
 * 所有隐藏信息（四家手牌、底牌、扣下的 8 张）都留在服务端，
 * 对外只给「按观看者裁剪」的快照 snapshot(token)。
 *
 * UMD：Node 下 module.exports（server.js 用），浏览器挂 window.ShuangShengTable。
 * ============================================================ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./engine.js'),
      require('./bots.js'),
      { fs: require('fs'), path: require('path') },
      require('./naming.js')
    );
  } else {
    root.ShuangShengTable = factory(root.ShuangShengEngine, root.ShuangShengBots, null, root.ShuangShengNaming);
  }
})(typeof self !== 'undefined' ? self : this, function (E, Bots, nodeFs, Naming) {
  'use strict';

  var fs = nodeFs && nodeFs.fs;
  var path = nodeFs && nodeFs.path;

  // 玩家取名策略（js/naming.js）：没填昵称的真人、东家指定的机器人，
  // 都自动发一个「二字文雅词」（梅兰 / 琴棋 / 梅书 …，7 组 × 4 字 = 28 字，
  // 任取两个不同的字即成词、跨组也行，按 28 字固有次序排一次，共 C(28,2) = 378 种）。
  // 字池缺失时退回「玩家」，保证房间永远开得出来。
  function makeName(used) {
    if (Naming && typeof Naming.randomName === 'function') {
      var n = Naming.randomName(used);
      if (n) return n;
    }
    return '玩家';
  }

  // 座位 0/1/2/3 = 东 / 北 / 西 / 南（原「南」「北」两位对调，与 app.js 的 DIR_FULL 保持一致）
  var DIRS = ['E', 'N', 'W', 'S'];
  var DIR_LABEL = { E: '东', N: '北', W: '西', S: '南' };
  var PLACE_NAMES = ['头游', '二游', '三游', '末游'];

  var BOT_DELAY_MS = 420;        // 机器人定主 / 扣牌思考停顿（与单机一致）
  var PLAY_DELAY_MS = 300;       // 机器人出牌停顿（与单机一致）
  var KITTY_FACE_DOWN_MS = 900;  // 底牌暗置提示
  var KITTY_FACE_DOWN_MS2 = 1400;
  var NEXT_ROUND_AUTO_MS = 120000; // 结算后无人点「下一局」则自动继续
  var ABSENT_GRACE_MS = 8000;      // 真人退出 / 掉线后的宽限期：这段时间内仍等他，超时才由机器人接管
  var DECLARE_THINK_MS = 15000;    // 每局定主前的思考阶段默认时长（房间设置可改，0 = 跳过）

  var tokenSeq = 0;
  function newToken() {
    tokenSeq++;
    var rnd = '';
    for (var i = 0; i < 12; i++) rnd += Math.floor(Math.random() * 16).toString(16);
    return 't' + tokenSeq + rnd;
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function clampThink(v) {
    v = Number(v);
    if (!isFinite(v)) return DECLARE_THINK_MS;
    return Math.max(0, Math.min(60000, Math.round(v)));
  }

  function cardShort(c) {
    if (c.joker === 'BJ') return '大王';
    if (c.joker === 'SJ') return '小王';
    return E.SUIT_SYMBOL[c.suit] + E.rankLabel(c.rank);
  }

  // 与 app.js 的 declUseLabel 完全一致：定主**实际用到的完整牌组**（王 → 级牌 → 2），
  // 三段之间留一个空格，级牌那两张之间不留（它们是一个组合）。
  // 老快照 / 老存档的 bestDeclaration 没有 useJoker / useTwo → 退回只显示级牌，
  // 绝不能因为缺字段就报错或显示成空。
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

  function Table(opts) {
    opts = opts || {};
    this.code = opts.code || '';
    this.dataDir = opts.dataDir || null;
    this.rng = opts.rng || Math.random;
    this.trickDisplayMs = opts.trickDisplayMs != null ? opts.trickDisplayMs : 2000;
    this.botDelayMs = opts.botDelayMs != null ? opts.botDelayMs : BOT_DELAY_MS;
    this.playDelayMs = opts.playDelayMs != null ? opts.playDelayMs : PLAY_DELAY_MS;
    this.difficulty = opts.difficulty || 'medium';
    this.dealStyle = opts.dealStyle || 'balanced';
    this.declareThinkMs = opts.declareThinkMs != null
      ? clampThink(opts.declareThinkMs) : DECLARE_THINK_MS;
    // 真人退出房间 / 掉线后的宽限期（毫秒）：先等他回来，超时就让机器人顶上
    this.absentGraceMs = opts.absentGraceMs != null ? opts.absentGraceMs : ABSENT_GRACE_MS;

    // ---- 落座阶段 ----
    this.phase = 'lobby';            // lobby | declare | kitty | playing | roundEnd | gameOver
    this.seats = [null, null, null, null];   // 东 / 北 / 西 / 南
    this.spectators = [];
    this.tokens = new Map();
    this.auto = {};                  // seat -> {on, strategy, intervalMs}
    this.seq = 0;

    // ---- 比赛 ----
    this.round = null;
    this.roundNo = 1;
    this.levels = { 0: E.MIN_LEVEL, 1: E.MIN_LEVEL };
    this.defendingTeam = 0;
    this.dealer = 0;
    this.prevDefendingTeam = 0;
    this.gameOver = false;
    this.winnerTeam = null;
    this.stats = {
      rounds: 0,
      teamWins: { 0: 0, 1: 0 },
      totalPoints: { 0: 0, 1: 0 },
      bestAdvance: { 0: 0, 1: 0 }
    };

    // ---- 本局 ----
    this.memory = { played: [] };
    this.roundLog = [];
    this.record = null;
    this._records = null;
    this.pendingType = null;         // declare | kitty | play
    this.pendingSeat = null;
    this.declareOrder = [];
    this.declareIdx = 0;
    this.declareActed = [false, false, false, false]; // 本局各座位是否已定主 / 过（每座位只决定一次）
    this.declareThinking = false;   // 是否处于「定主思考」子阶段（机器人不动、不自动弹窗）
    this.declareEndsAt = 0;         // 定主思考截止时间（毫秒时间戳）
    this.showingTrick = false;
    this.lastTrick = null;
    this.centerMsg = '';

    // ---- 驱动 ----
    this._listeners = [];
    this._pumping = false;
    this._pumpWanted = false;
    this._runToken = 0;
    this._kittyPicked = false;
    this._kittyFaceDownDone = false;
    this._roundEndTimer = null;
    this._absentTimer = null;
    this.lastSeen = Date.now();
  }

  // ------------------------------------------------------------------
  // 订阅 / 变更通知
  // ------------------------------------------------------------------
  Table.prototype.onStateChange = function (fn) {
    if (typeof fn === 'function') this._listeners.push(fn);
  };

  Table.prototype._changed = function () {
    this.seq++;
    this.lastSeen = Date.now();
    var ls = this._listeners;
    for (var i = 0; i < ls.length; i++) {
      try { ls[i](this); } catch (e) { console.error('[table] listener error:', e); }
    }
  };

  // ------------------------------------------------------------------
  // 身份 / 落座
  // ------------------------------------------------------------------
  Table.prototype.hasToken = function (token) {
    return !!(token && this.tokens.has(token));
  };

  Table.prototype._entry = function (token) {
    return (token && this.tokens.get(token)) || null;
  };

  Table.prototype.connect = function (token) {
    var e = this._entry(token);
    if (!e) return false;
    if (!e.connected) { e.connected = true; this._changed(); }
    else e.lastSeen = Date.now();
    return true;
  };

  Table.prototype.disconnect = function (token) {
    var e = this._entry(token);
    if (!e) return;
    e.connected = false;
    e.lastSeen = Date.now();
    this._changed();
    // 真人退出房间 / 关页面 → 宽限期一到就由机器人接管，牌局不会卡在他这一手
    if (e.seat != null) this._scheduleAbsentPump();
  };

  /**
   * 这个座位上的真人是不是已经「退出房间」了？
   * 只有**掉线超过宽限期**（absentGraceMs）才算 —— 刷新页面的那几秒不会被抢走出牌权。
   */
  Table.prototype._absentSeat = function (s) {
    if (!s || s.isBot || s.connected !== false) return false;
    return (Date.now() - (s.lastSeen || 0)) > this.absentGraceMs;
  };

  Table.prototype._absent = function (seat) {
    return this._absentSeat(this.seats[seat]);
  };

  /** 宽限期结束后重新推一把：等真人的时候驱动循环是停着的，不推就永远停在那一手 */
  Table.prototype._scheduleAbsentPump = function () {
    var self = this;
    if (this._absentTimer) clearTimeout(this._absentTimer);
    this._absentTimer = setTimeout(function () {
      self._absentTimer = null;
      self._pump();
    }, this.absentGraceMs + 100);
    if (this._absentTimer.unref) this._absentTimer.unref();
  };

  /** 清掉离开太久的看客（在座玩家的座位永远保留） */
  Table.prototype._pruneSpectators = function () {
    var now = Date.now();
    for (var i = this.spectators.length - 1; i >= 0; i--) {
      var s = this.spectators[i];
      if (!s.connected && now - (s.lastSeen || 0) > 5 * 60 * 1000) {
        this.tokens.delete(s.token);
        this.spectators.splice(i, 1);
      }
    }
  };

  /** 当前房间里已经用掉的名字（四方落座的 + 看客），自动取名时避开它们 */
  Table.prototype.usedNames = function () {
    var out = [];
    for (var i = 0; i < 4; i++) if (this.seats[i] && this.seats[i].name) out.push(this.seats[i].name);
    this.spectators.forEach(function (s) { if (s && s.name) out.push(s.name); });
    return out;
  };

  /** 进房：大厅里有空位就自动落座，否则直接标注为「看客」 */
  Table.prototype.join = function (name) {
    name = String(name == null ? '' : name).trim().slice(0, 16);
    // 没填昵称 → 自动发一个「二字文雅词」（取名策略见 js/naming.js）
    if (!name) name = makeName(this.usedNames());
    this._pruneSpectators();
    // 同名的旧「看客」掉线残留（换浏览器 / 直接关页面留下的）→ 一并清掉，
    // 否则退出再进几次之后，看客名单里全是同一个人的幽灵条目。
    for (var gi = this.spectators.length - 1; gi >= 0; gi--) {
      var g = this.spectators[gi];
      if (g && g.name === name && g.connected === false) {
        this.tokens.delete(g.token);
        this.spectators.splice(gi, 1);
      }
    }
    var token = newToken();
    var entry = { token: token, name: name, seat: null, isBot: false, connected: true, lastSeen: Date.now() };
    this.tokens.set(token, entry);

    // ① 同名且掉线的座位 → 视为本人回来，坐回原位。
    //    **大厅与牌局中都适用**：真人中途退出房间，座位先由机器人顶着；
    //    他用同一个昵称再进房就把座位还给他（出牌权随之交还）。
    var back = -1;
    for (var i = 0; i < 4; i++) {
      var s = this.seats[i];
      if (s && !s.isBot && !s.connected && s.name === name) { back = i; break; }
    }
    if (back >= 0) {
      this.tokens.delete(this.seats[back].token); // 旧令牌作废
      entry.seat = back;
      this.seats[back] = entry;
    } else if (this.phase === 'lobby') {
      var free = this.seats.indexOf(null);
      if (free >= 0) { entry.seat = free; this.seats[free] = entry; }
      else this.spectators.push(entry);
    } else {
      this.spectators.push(entry);
    }
    this._changed();
    if (entry.seat != null) this._pump();   // 本人回来了，可能正等着他出牌
    return { token: token, seat: entry.seat, spectator: entry.seat == null };
  };

  /** 选择自己坐哪一方 */
  Table.prototype._sit = function (token, dir) {
    var e = this._entry(token);
    if (!e) return { ok: false, error: '令牌无效' };
    if (this.phase !== 'lobby') return { ok: false, error: '牌局已经开始，只能观战' };
    var idx = DIRS.indexOf(String(dir || '').toUpperCase());
    if (idx < 0) return { ok: false, error: '方位不对' };
    var cur = this.seats[idx];
    if (cur && cur !== e) return { ok: false, error: '「' + DIR_LABEL[DIRS[idx]] + '」已有人落座' };
    if (e.seat != null && e.seat !== idx) this.seats[e.seat] = null;
    var si = this.spectators.indexOf(e);
    if (si >= 0) this.spectators.splice(si, 1);
    e.seat = idx;
    this.seats[idx] = e;
    this._changed();
    return { ok: true, seat: idx };
  };

  /** 转为看客 */
  Table.prototype._watch = function (token) {
    var e = this._entry(token);
    if (!e) return { ok: false, error: '令牌无效' };
    if (e.seat == null) return { ok: true };
    // 牌局进行中不能空出座位：座位一空，轮到他时没人打牌，整桌会卡死。
    // （离座请走「离开房间」，座位会留给机器人接管。）
    if (this.phase !== 'lobby') return { ok: false, error: '牌局进行中不能转看客，请用「离开房间」' };
    this.seats[e.seat] = null;
    e.seat = null;
    if (this.spectators.indexOf(e) < 0) this.spectators.push(e);
    this._changed();
    return { ok: true };
  };

  /** 除了 excludeSeat 之外，还有没有真人在座 */
  Table.prototype._otherHumanSeated = function (excludeSeat) {
    for (var i = 0; i < 4; i++) {
      if (i === excludeSeat) continue;
      var s = this.seats[i];
      if (s && !s.isBot) return true;
    }
    return false;
  };

  Table.prototype._leave = function (token) {
    var e = this._entry(token);
    if (!e) return { ok: false, error: '令牌无效' };
    // 牌局进行中：座位**保留**，人先退 —— 机器人随即接管（相当于托管），
    // 他用同一个昵称再进房时座位还给他。
    if (this.phase !== 'lobby') {
      if (e.connected !== false) {
        e.connected = false;
        e.lastSeen = Date.now();
        this._scheduleAbsentPump();
        this._changed();
      }
      return { ok: true, seat: e.seat, handoff: true };
    }
    // 大厅阶段：**真的退出房间** —— 腾出座位、从看客名单里摘掉、令牌作废。
    // （旧版只是把你挪进看客名单、令牌还留着，于是「退出再进」一次就多一条
    //   幽灵看客，看客名单越滚越长，真人反而被埋在里面看不出来。）
    if (e.seat != null) { this.seats[e.seat] = null; e.seat = null; }
    var si = this.spectators.indexOf(e);
    if (si >= 0) this.spectators.splice(si, 1);
    this.tokens.delete(token);
    this._changed();
    return { ok: true, left: true };
  };

  // ------------------------------------------------------------------
  // 东家主持：指定机器人 / 开始
  // ------------------------------------------------------------------
  Table.prototype.hostSeat = function () {
    var east = this.seats[0];
    if (east && !east.isBot && east.connected) return 0;
    for (var i = 0; i < 4; i++) {
      var s = this.seats[i];
      if (s && !s.isBot && s.connected) return i;
    }
    return -1;
  };

  Table.prototype._isHost = function (token) {
    var e = this._entry(token);
    if (!e || e.seat == null) return false;
    var east = this.seats[0];
    if (east && !east.isBot && east.connected) return e.seat === 0;
    return true; // 东家是机器人 / 空位 / 掉线 → 任意在座真人可代为主持
  };

  Table.prototype._anyHumanSeated = function () {
    for (var i = 0; i < 4; i++) {
      var s = this.seats[i];
      if (s && !s.isBot) return true;
    }
    return false;
  };

  Table.prototype._canStart = function () {
    if (this.phase !== 'lobby') return false;
    for (var i = 0; i < 4; i++) if (!this.seats[i]) return false;
    return this._anyHumanSeated();
  };

  /** 东家把某一方指定成机器人玩家（三缺一 / 二缺二） */
  Table.prototype._setBot = function (token, dir, on) {
    if (this.phase !== 'lobby') return { ok: false, error: '牌局已经开始' };
    if (!this._isHost(token)) return { ok: false, error: '只有坐「东」方的玩家可以指定机器人' };
    var idx = DIRS.indexOf(String(dir || '').toUpperCase());
    if (idx < 0) return { ok: false, error: '方位不对' };
    var cur = this.seats[idx];

    if (on) {
      if (cur && cur.isBot) return { ok: true };       // 已经是机器人
      if (cur && !cur.isBot) {
        // 要把这位真人请下去 → 必须还留得下别的真人
        if (!this._otherHumanSeated(idx)) {
          return { ok: false, error: '至少要留一位真人玩家落座' };
        }
        cur.seat = null;
        if (this.spectators.indexOf(cur) < 0) this.spectators.push(cur);
      }
      this.seats[idx] = {
        isBot: true,
        // 机器人也走同一套取名策略：一个「二字文雅词」（梅兰 / 琴棋 …）。
        // 人机区分不再靠名字，快照里的 bots[] 会在牌桌上挂一枚 🤖。
        name: makeName(this.usedNames()),
        seat: idx,
        connected: true
      };
    } else {
      if (!cur) return { ok: true };
      if (!cur.isBot) {
        cur.seat = null;
        if (this.spectators.indexOf(cur) < 0) this.spectators.push(cur);
      }
      this.seats[idx] = null;
    }
    this._changed();
    return { ok: true };
  };

  Table.prototype._setSettings = function (token, s) {
    if (this.phase !== 'lobby') return { ok: false, error: '牌局已经开始' };
    if (!this._isHost(token)) return { ok: false, error: '只有坐「东」方的玩家可以改设置' };
    if (s.difficulty && ['easy', 'medium', 'hard'].indexOf(s.difficulty) >= 0) this.difficulty = s.difficulty;
    if (s.dealStyle && ['balanced', 'tractor', 'points', 'trump', 'single'].indexOf(s.dealStyle) >= 0) this.dealStyle = s.dealStyle;
    if (s.declareThinkMs != null && isFinite(Number(s.declareThinkMs))) {
      this.declareThinkMs = clampThink(s.declareThinkMs);
    }
    this._changed();
    return { ok: true };
  };

  Table.prototype._start = function (token) {
    if (!this._isHost(token)) return { ok: false, error: '只有坐「东」方的玩家可以开始' };
    if (!this._canStart()) {
      return { ok: false, error: '四个方位都要有人（或由东家指定为机器人）才能开始' };
    }
    this._resetMatch();
    this._startRound();
    return { ok: true };
  };

  Table.prototype._resetMatch = function () {
    this.roundNo = 0;              // _startRound() 会先自增 → 第一局 = 1
    this.levels = { 0: E.MIN_LEVEL, 1: E.MIN_LEVEL };
    this.defendingTeam = 0;
    this.dealer = 0;
    this.prevDefendingTeam = 0;
    this.gameOver = false;
    this.winnerTeam = null;
    this.stats = { rounds: 0, teamWins: { 0: 0, 1: 0 }, totalPoints: { 0: 0, 1: 0 }, bestAdvance: { 0: 0, 1: 0 } };
    this.record = null;
    this.declareThinking = false;
    this.declareEndsAt = 0;
    this.declareActed = [false, false, false, false];
  };

  // ------------------------------------------------------------------
  // 驱动：一个「排空」循环。等人时返回 false 停下，动作到来再 _pump()
  // ------------------------------------------------------------------
  Table.prototype._pump = function () {
    var self = this;
    // 关键：先置「想推进」标记。若上一轮排空还没走完微任务就来了新请求，
    // 这次请求不能被丢掉（否则 phase 刚从 lobby 变成 declare 时会永远卡住）。
    self._pumpWanted = true;
    if (self._pumping) return;
    self._pumping = true;
    var tk = self._runToken;
    (async function () {
      try {
        do {
          self._pumpWanted = false;
          var worked = await self._advance(tk);
          if (tk !== self._runToken) break;
        } while (worked || self._pumpWanted);
      } catch (err) {
        console.error('[table] 驱动异常:', err);
      } finally {
        self._pumping = false;
      }
    })();
  };

  Table.prototype._advance = async function (tk) {
    if (tk !== this._runToken) return false;
    if (this.phase === 'lobby' || this.phase === 'roundEnd' || this.phase === 'gameOver') return false;

    // 整轮出完 → 先完整展示，再结算
    if (this.showingTrick) {
      var ms = this.trickDisplayMs;
      if (!ms || ms <= 0) {
        this.showingTrick = false; this.lastTrick = null; this.centerMsg = '';
        this._changed();
        return true;
      }
      await delay(ms);
      if (tk !== this._runToken) return false;
      this.showingTrick = false; this.lastTrick = null; this.centerMsg = '';
      this._changed();
      return true;
    }

    if (this.phase === 'declare') return this._advanceDeclare(tk);
    if (this.phase === 'kitty') return this._advanceKitty(tk);
    if (this.phase === 'playing') return this._advancePlay(tk);
    return false;
  };

  // ---- 定主 ----
  // 两个子阶段：
  //   ① 定主思考（declareThinkMs > 0）：机器人不动；合规真人可提前提交
  //      declare / declarePass（每座位本局一次）；倒计时结束才进入 ②。
  //   ② 定主中：机器人 / 托管 / 缺席席位优先行动（可用更强组合改定主），
  //      然后按固定次序给未行动真人下发 pending；全部合规座位行动完 → 扣底。
  Table.prototype._allDeclareActed = function (r) {
    if (!r) return true;
    for (var i = 0; i < 4; i++) {
      if (!r.canDeclare(i)) continue; // 坐庄人不能定主，不计入
      if (!this.declareActed[i]) return false;
    }
    return true;
  };

  Table.prototype._botLikeDeclareSeat = function (seat) {
    return this._isBot(seat) || this._autoOn(seat) || this._absent(seat);
  };

  Table.prototype._finishDeclare = function () {
    var r = this.round;
    if (!r) return false;
    r.endDeclaring();
    this.phase = 'kitty';
    this.pendingType = null; this.pendingSeat = null;
    this.declareThinking = false;
    this.declareEndsAt = 0;
    this._kittyPicked = false;
    this._kittyFaceDownDone = false;
    this.centerMsg = '';
    this._changed();
    return true;
  };

  Table.prototype._advanceDeclare = async function (tk) {
    var r = this.round;
    if (!r) return false;
    if (this.phase !== 'declare') return false;

    // ---- ① 定主思考：只走倒计时（真人可提前 action；机器人不动）----
    if (this.declareThinking) {
      if (this.pendingType || this.pendingSeat != null) {
        this.pendingType = null; this.pendingSeat = null;
        this._changed();
      }
      var left = this.declareEndsAt - Date.now();
      if (left > 0) {
        await delay(Math.min(left, 100));
        if (tk !== this._runToken) return false;
        if (this.phase !== 'declare' || this.round !== r || !this.declareThinking) return false;
        return true;
      }
      this.declareThinking = false;
      this.declareEndsAt = 0;
      this._changed();
      return true;
    }

    if (this._allDeclareActed(r)) return this._finishDeclare();

    // ---- ② 定主中：机器人 / 托管 / 缺席优先（可改定主压过真人）----
    var botSeat = -1;
    for (var bi = 0; bi < this.declareOrder.length; bi++) {
      var bs = this.declareOrder[bi];
      if (this.declareActed[bs] || !r.canDeclare(bs)) continue;
      if (this._botLikeDeclareSeat(bs)) { botSeat = bs; break; }
    }
    if (botSeat >= 0) {
      if (this.pendingType || this.pendingSeat != null) {
        this.pendingType = null; this.pendingSeat = null;
        this._changed();
      }
      await delay(this.botDelayMs);
      if (tk !== this._runToken) return false;
      if (this.phase !== 'declare' || this.round !== r) return false;
      if (this.declareThinking) return false;
      if (this.declareActed[botSeat] || !r.canDeclare(botSeat)) return true;
      // 延时期间托管被关 / 离线真人回来了 → 让回真人处理
      if (!this._botLikeDeclareSeat(botSeat)) return true;
      var prevBest = r.bestDeclaration;
      var decl = Bots.botDeclare(r.hands[botSeat], r.trumpRank, r.bestDeclaration,
        this.difficulty, botSeat, r.defendingTeam);
      if (decl && r.declare(botSeat, decl)) {
        this.centerMsg = this._name(botSeat) + (prevBest ? ' 改定主 ' : ' 定主 ') + declUseLabel(decl);
      }
      this.declareActed[botSeat] = true;
      this._changed();
      return true;
    }

    // ---- ③ 机器人走完 → 按固定次序给未行动真人自动弹窗 ----
    var humanSeat = -1;
    for (var hi = 0; hi < this.declareOrder.length; hi++) {
      var hs = this.declareOrder[hi];
      if (this.declareActed[hs] || !r.canDeclare(hs)) continue;
      humanSeat = hs;
      break;
    }
    if (humanSeat < 0) return this._finishDeclare();

    if (this.pendingType !== 'declare' || this.pendingSeat !== humanSeat) {
      this.pendingType = 'declare';
      this.pendingSeat = humanSeat;
      this._changed();
    }
    return false; // 等真人
  };

  // ---- 取底牌 / 扣底牌 ----
  Table.prototype._advanceKitty = async function (tk) {
    var r = this.round;
    if (!r) return false;

    // 底牌暗置：无人定主 → 不取不扣
    if (r.kittyFaceDown) {
      if (this._kittyFaceDownDone) return false;
      this._kittyFaceDownDone = true;
      this.centerMsg = '无人定主 · 底牌暗置，本局不取不扣';
      this._changed();
      await delay(KITTY_FACE_DOWN_MS);
      if (tk !== this._runToken) return false;
      if (!r.skipKitty()) r.beginPlaying();
      this.centerMsg = '底牌暗置 · 共 ' + r.kittyPoints + ' 分不入局（局末翻开展示）';
      this._changed();
      await delay(KITTY_FACE_DOWN_MS2);
      if (tk !== this._runToken) return false;
      this.centerMsg = '';
      this.phase = 'playing';
      this._changed();
      return true;
    }

    if (!this._kittyPicked) {
      this._kittyPicked = true;
      r.pickupKitty();
      var ks = r.kittySeat();
      if (this._isHuman(ks) && !this._autoOn(ks) && !this._absent(ks)) {
        this.pendingType = 'kitty';
        this.pendingSeat = ks;
        this._changed();
        return false; // 等真人扣牌
      }
      await delay(this.botDelayMs);
      if (tk !== this._runToken) return false;
      if (this.phase !== 'kitty') return false;
      var discard = Bots.botDiscardKitty(r.hands[ks], r.ctx(), this.difficulty);
      if (!r.discardKitty(ks, discard)) r.beginPlaying();
      this.pendingType = null; this.pendingSeat = null;
      this.phase = 'playing';
      this._changed();
      return true;
    }
    return false;
  };

  // ---- 出牌 ----
  Table.prototype._advancePlay = async function (tk) {
    var r = this.round;
    if (!r) return false;
    if (r.phase === 'scoring') { this._finishRound(); return true; }
    if (r.phase !== 'playing') return false;

    var seat = r.turn;
    var isBot = this._isBot(seat);
    var auto = this._autoOn(seat);
    var absent = this._absent(seat);   // 真人退出房间 / 掉线 → 机器人接管（相当于托管）

    if (!isBot && !auto && !absent) {
      if (this.pendingType !== 'play' || this.pendingSeat !== seat) {
        this.pendingType = 'play';
        this.pendingSeat = seat;
        this._changed();
      }
      return false; // 等真人
    }

    if (this.pendingType || this.pendingSeat != null) {
      this.pendingType = null; this.pendingSeat = null;
      this._changed();
    }

    var ms = (isBot || absent) ? this.playDelayMs
      : ((this.auto[seat] && this.auto[seat].intervalMs) || 600);
    await delay(ms);
    if (tk !== this._runToken) return false;
    if (this.phase !== 'playing' || r.phase !== 'playing' || r.turn !== seat) {
      this._changed();
      return true;
    }
    // 等待期间本人回来了 → 这一手交还给他，机器人不抢走出牌权
    if (!this._isBot(seat) && !this._autoOn(seat) && !this._absent(seat)) {
      this.pendingType = 'play';
      this.pendingSeat = seat;
      this._changed();
      return false;
    }

    var play;
    if (isBot || absent) {
      play = Bots.botChoosePlay(r.hands[seat], r.trickPlays, r.ctx(), seat, this.difficulty, this.memory);
    } else {
      play = Bots.autoChoosePlay(this.auto[seat].strategy || 'follow', r.hands[seat], r.trickPlays, r.ctx(), seat, this.memory);
    }
    if (!play || !play.length) {
      var legal = r.legalPlays(seat);
      play = legal && legal.length ? legal[0] : null;
    }
    if (!play || !play.length) return false;
    this._applyPlay(seat, play);
    this._changed();
    return true;
  };

  // 与 app.js 的 applyPlay 完全一致的记账
  Table.prototype._applyPlay = function (seat, cards) {
    var r = this.round;
    if (!cards || !cards.length) return null;
    var completing = r.trickPlays.length === 3;
    var before = completing ? r.trickPlays.map(function (p) {
      return { seat: p.seat, cards: p.cards.slice(), type: p.type };
    }) : null;
    var type = E.playType(cards, r.ctx());
    var res = r.play(seat, cards);
    if (!res.ok) return null;
    for (var i = 0; i < cards.length; i++) this.memory.played.push(cards[i]);
    if (res.trickDone) {
      var lastTrick = {
        plays: before.concat([{ seat: seat, cards: cards.slice(), type: type }]),
        winner: res.trickWinner,
        points: res.trickPoints,
        index: r.trickIndex
      };
      this.roundLog.push({
        index: r.trickIndex,
        plays: lastTrick.plays.map(function (p) {
          return { seat: p.seat, cards: p.cards.slice(), type: p.type };
        }),
        winner: res.trickWinner,
        points: res.trickPoints,
        scoreAfter: { 0: r.points[0], 1: r.points[1] }
      });
      if (this.trickDisplayMs > 0) {
        this.lastTrick = lastTrick;
        this.showingTrick = true;
        this.centerMsg = this._name(res.trickWinner) + ' 收本轮' +
          (res.trickPoints ? ' +' + res.trickPoints + ' 分' : '');
      }
    }
    return res;
  };

  // ---- 结算 ----
  Table.prototype._finishRound = function () {
    var r = this.round;
    var before = { 0: this.levels[0], 1: this.levels[1] };
    var scoring = r.scoringResult(this.levels);
    var over = E.checkGameOver(before, scoring);

    this.stats.rounds++;
    this.stats.teamWins[scoring.winnerTeam]++;
    this.stats.totalPoints[0] += r.points[0];
    this.stats.totalPoints[1] += r.points[1];
    if (scoring.advance > this.stats.bestAdvance[scoring.winnerTeam]) {
      this.stats.bestAdvance[scoring.winnerTeam] = scoring.advance;
    }

    var record = {
      round: this.roundNo,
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
      log: this.roundLog.slice()
    };

    this.record = record;
    this._saveRecord(record);

    this.levels = scoring.levels;
    this.defendingTeam = scoring.defendingTeamNext;
    if (r.zhuangSeat() != null) this.dealer = r.zhuangSeat();
    this.prevDefendingTeam = r.defendingTeam;

    this.pendingType = null; this.pendingSeat = null;
    this.gameOver = !!over.over;
    this.winnerTeam = over.over ? over.winnerTeam : null;
    this.phase = over.over ? 'gameOver' : 'roundEnd';

    var self = this;
    if (this._roundEndTimer) clearTimeout(this._roundEndTimer);
    this._roundEndTimer = null;
    if (!over.over) {
      this._roundEndTimer = setTimeout(function () {
        self._roundEndTimer = null;
        if (self.phase === 'roundEnd') {
          self._startRound();
        }
      }, NEXT_ROUND_AUTO_MS);
      if (this._roundEndTimer.unref) this._roundEndTimer.unref();
    }
    this._changed();
  };

  Table.prototype._startRound = function () {
    if (this._roundEndTimer) { clearTimeout(this._roundEndTimer); this._roundEndTimer = null; }
    this.roundNo++;
    this.dealer = E.nextDealerSeat(this.dealer, this.prevDefendingTeam, this.defendingTeam);

    this.round = new E.Round({
      defendingTeam: this.defendingTeam,
      trumpRank: this.levels[this.defendingTeam],
      dealer: this.dealer,
      dealStyle: this.dealStyle,
      determineZhuang: this.roundNo === 1,
      rng: this.rng
    });

    this.memory = { played: [] };
    this.roundLog = [];
    this.pendingType = null;
    this.pendingSeat = null;
    this.showingTrick = false;
    this.lastTrick = null;
    this.centerMsg = '';
    this._kittyPicked = false;
    this._kittyFaceDownDone = false;

    this.declareOrder = [];
    for (var i = 1; i <= 4; i++) this.declareOrder.push((this.round.dealer + i) % 4);
    this.declareIdx = 0;
    this.declareActed = [false, false, false, false];
    this.declareThinking = this.declareThinkMs > 0;
    this.declareEndsAt = this.declareThinking ? Date.now() + this.declareThinkMs : 0;

    this.phase = 'declare';
    this._changed();
    this._pump();
  };

  // ------------------------------------------------------------------
  // 动作入口（来自客户端 POST）
  // ------------------------------------------------------------------
  Table.prototype.act = function (token, a) {
    a = a || {};
    var e = this._entry(token);
    if (!e) return { ok: false, error: '令牌无效' };
    e.lastSeen = Date.now();
    var out;

    switch (a.type) {
      case 'sit': out = this._sit(token, a.dir); break;
      case 'watch': out = this._watch(token); break;
      case 'leave': out = this._leave(token); break;
      case 'bot': out = this._setBot(token, a.dir, !!a.on); break;
      case 'settings': out = this._setSettings(token, a); break;
      case 'start': out = this._start(token); break;
      case 'declare': out = this._doDeclare(token, Number(a.index)); break;
      case 'declarePass': out = this._doDeclare(token, -1); break;
      case 'kittyDiscard': out = this._doKittyDiscard(token, a.ids); break;
      case 'play': out = this._doPlay(token, a.ids); break;
      case 'auto': out = this._doAuto(token, a); break;
      case 'nextRound': out = this._doNextRound(token); break;
      case 'restart': out = this._doRestart(token); break;
      default: out = { ok: false, error: '未知动作：' + a.type };
    }

    if (out && out.ok !== false) {
      this._changed();
      this._pump();
    }
    return out || { ok: true };
  };

  Table.prototype._needTurn = function (e, type) {
    if (this.phase === 'lobby') return '还在落座阶段';
    if (this.pendingType !== type) return '还没轮到你';
    if (e.seat == null) return '看客不能操作';
    if (this.pendingSeat !== e.seat) return '还没轮到你';
    return null;
  };

  Table.prototype._doDeclare = function (token, index) {
    var e = this._entry(token);
    if (!e) return { ok: false, error: '令牌无效' };
    if (this.phase === 'lobby') return { ok: false, error: '还在落座阶段' };
    if (this.phase !== 'declare') return { ok: false, error: '现在不是定主阶段' };
    if (e.seat == null) return { ok: false, error: '看客不能定主' };
    var r = this.round;
    if (!r || r.phase !== 'declaring') return { ok: false, error: '现在不是定主阶段' };
    var seat = e.seat;

    // 每家本局只决定一次（思考期提前行动 / 定主中 pending 行动均算）
    if (this.declareActed[seat]) return { ok: false, error: '你已经定主 / 过，本局不能重复行动' };
    if (!r.canDeclare(seat)) return { ok: false, error: '坐庄人不能定主' };

    // 思考期：任何合规真人都可提前行动；定主中：只有轮到自己（pending）才能行动
    var myPending = this.pendingType === 'declare' && this.pendingSeat === seat;
    if (!this.declareThinking && !myPending) return { ok: false, error: '还没轮到你' };

    if (index < 0) {
      r.declare(seat, null); // 不定主 / 过
      this.centerMsg = this._name(seat) + ' 过';
    } else {
      var opts = r.declarationOptions(seat);
      var o = opts[index];
      if (!o) return { ok: false, error: '定主选项无效' };
      if (r.bestDeclaration && o.strength <= r.bestDeclaration.strength) {
        return { ok: false, error: '压不过当前定主' };
      }
      var prevBest = r.bestDeclaration;
      if (!r.declare(seat, o)) return { ok: false, error: '定主失败' };
      this.centerMsg = this._name(seat) + (prevBest ? ' 改定主 ' : ' 定主 ') + declUseLabel(o);
    }
    this.declareActed[seat] = true;
    this.declareIdx++;
    if (this.pendingType === 'declare' && this.pendingSeat === seat) {
      this.pendingType = null;
      this.pendingSeat = null;
    }
    return { ok: true };
  };

  Table.prototype._doKittyDiscard = function (token, ids) {
    var e = this._entry(token);
    var err = this._needTurn(e, 'kitty');
    if (err) return { ok: false, error: err };
    var r = this.round;
    var seat = e.seat;
    ids = Array.isArray(ids) ? ids : [];
    if (ids.length !== 8) return { ok: false, error: '要选 8 张牌扣底' };

    var hand = r.hands[seat];
    var picked = [];
    var used = {};
    for (var i = 0; i < hand.length; i++) {
      if (ids.indexOf(hand[i].id) >= 0 && !used[hand[i].id]) {
        picked.push(hand[i]);
        used[hand[i].id] = true;
      }
    }
    if (picked.length !== 8) return { ok: false, error: '有牌不在你手里' };
    if (!r.discardKitty(seat, picked)) return { ok: false, error: '扣牌失败' };

    this.pendingType = null;
    this.pendingSeat = null;
    this.phase = 'playing';
    return { ok: true };
  };

  Table.prototype._doPlay = function (token, ids) {
    var e = this._entry(token);
    if (this.phase !== 'playing') return { ok: false, error: '现在不是出牌阶段' };
    if (e.seat == null) return { ok: false, error: '看客不能操作' };
    var r = this.round;
    if (r.phase !== 'playing') return { ok: false, error: '现在不是出牌阶段' };
    if (r.turn !== e.seat) return { ok: false, error: '还没轮到你' };
    if (this.pendingType !== 'play' || this.pendingSeat !== e.seat) return { ok: false, error: '还没轮到你' };

    ids = Array.isArray(ids) ? ids : [];
    if (!ids.length) return { ok: false, error: '请先选牌' };
    var hand = r.hands[e.seat];
    var cards = [];
    var used = {};
    for (var i = 0; i < hand.length; i++) {
      if (ids.indexOf(hand[i].id) >= 0 && !used[hand[i].id]) {
        cards.push(hand[i]);
        used[hand[i].id] = true;
      }
    }
    if (cards.length !== ids.length) return { ok: false, error: '有牌不在你手里' };
    if (!E.isLegalPlay(hand, cards, r.trickPlays, r.ctx())) {
      return { ok: false, error: '这组牌不能这样出' };
    }
    var res = this._applyPlay(e.seat, cards);
    if (!res) return { ok: false, error: '出牌失败' };
    this.pendingType = null;
    this.pendingSeat = null;
    return { ok: true };
  };

  Table.prototype._doAuto = function (token, a) {
    var e = this._entry(token);
    if (!e || e.seat == null) return { ok: false, error: '看客不能托管' };
    var seat = e.seat;
    var cur = this.auto[seat] || {};
    this.auto[seat] = {
      on: !!a.on,
      strategy: a.strategy || cur.strategy || 'follow',
      intervalMs: Math.max(50, Math.min(6000, Number(a.intervalMs) || cur.intervalMs || 600))
    };
    if (!a.on) {
      // 关掉托管：把可能被托管占住的等待交还真人
      if (this.pendingType && this.pendingSeat === seat) {
        this.pendingType = null;
        this.pendingSeat = null;
      }
    }
    return { ok: true };
  };

  Table.prototype._doNextRound = function (token) {
    var e = this._entry(token);
    if (!e || e.seat == null) return { ok: false, error: '看客不能操作' };
    if (this.phase !== 'roundEnd') return { ok: false, error: '这一局还没有结束' };
    this._startRound();
    return { ok: true };
  };

  Table.prototype._doRestart = function (token) {
    var e = this._entry(token);
    if (!e || e.seat == null) return { ok: false, error: '看客不能操作' };
    if (this.phase !== 'gameOver') return { ok: false, error: '比赛还没有结束' };
    this._runToken++;
    if (this._roundEndTimer) { clearTimeout(this._roundEndTimer); this._roundEndTimer = null; }
    this._resetMatch();
    this.round = null;
    this.roundLog = [];
    this.memory = { played: [] };
    this.phase = 'lobby';
    this.pendingType = null;
    this.pendingSeat = null;
    this.declareThinking = false;
    this.declareEndsAt = 0;
    this.declareActed = [false, false, false, false];
    this.showingTrick = false;
    this.lastTrick = null;
    this.centerMsg = '';
    return { ok: true };
  };

  // ------------------------------------------------------------------
  // 小工具
  // ------------------------------------------------------------------
  Table.prototype._isBot = function (seat) {
    var s = this.seats[seat];
    return !!(s && s.isBot);
  };

  Table.prototype._isHuman = function (seat) {
    var s = this.seats[seat];
    return !!(s && !s.isBot);
  };

  Table.prototype._autoOn = function (seat) {
    var a = this.auto[seat];
    return !!(a && a.on && this._isHuman(seat));
  };

  Table.prototype._name = function (seat) {
    var s = this.seats[seat];
    if (s) return s.name;
    return DIR_LABEL[DIRS[seat]] + '家';
  };

  // ------------------------------------------------------------------
  // 回顾持久化（data/<房间名>/round-NNN.json）
  // ------------------------------------------------------------------
  Table.prototype._saveRecord = function (rec) {
    this._records = null;
    if (!fs || !path || !this.dataDir) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      var name = 'round-' + String(rec.round).replace(/^(\d+)$/, function (m) {
        return m.length < 3 ? ('000' + m).slice(-3) : m;
      }) + '.json';
      fs.writeFileSync(path.join(this.dataDir, name), JSON.stringify(rec), 'utf8');
    } catch (e) {
      console.error('[table] 保存回顾失败:', e);
    }
  };

  Table.prototype.recordList = function () {
    if (this._records) return this._records;
    var list = [];
    if (this.record) list.push(this.record);
    if (fs && path && this.dataDir) {
      try {
        var files = fs.readdirSync(this.dataDir).filter(function (f) { return /^round-\d+\.json$/.test(f); });
        files.sort();
        for (var i = 0; i < files.length; i++) {
          try {
            var rec = JSON.parse(fs.readFileSync(path.join(this.dataDir, files[i]), 'utf8'));
            if (!this.record || rec.round !== this.record.round) list.push(rec);
          } catch (e) { /* 跳过坏文件 */ }
        }
      } catch (e) { /* 目录还不存在 */ }
    }
    list.sort(function (a, b) { return a.round - b.round; });
    this._records = list;
    return list;
  };

  Table.prototype.getRecord = function (n) {
    var list = this.recordList();
    for (var i = 0; i < list.length; i++) if (list[i].round === n) return list[i];
    return null;
  };

  // ------------------------------------------------------------------
  // 按观看者裁剪的快照 —— 绝不把完整 Round 直接序列化出去
  // ------------------------------------------------------------------
  Table.prototype.snapshot = function (token) {
    var e = this._entry(token);
    var isSpec = !e || e.seat == null;
    var mySeat = isSpec ? -1 : e.seat;
    var r = this.round;
    var tbl = this;

    var snap = {
      seq: this.seq,
      code: this.code,
      phase: this.phase,
      ts: Date.now(),
      me: { seat: mySeat, spectator: isSpec, name: e ? e.name : '' },
      names: this.seats.map(function (s) { return s ? s.name : null; }),
      // 每个座位上坐的是不是机器人（机器人取的是「二字文雅词」名字，
      // 光看名字分不出人机 → 客户端据此在名牌上挂一枚 🤖）
      bots: this.seats.map(function (s) { return !!(s && s.isBot); }),
      // 每个座位上的真人是否已「退出房间」（超过宽限期 → 机器人接管中）
      absent: this.seats.map(function (s) { return tbl._absentSeat(s); }),
      dirs: DIRS.slice(),
      dirLabels: DIR_LABEL,
      stats: this.stats,
      record: this.record,
      recordCount: this.recordList().length,
      gameOver: this.gameOver,
      winnerTeam: this.winnerTeam,
      auto: this.auto,
      difficulty: this.difficulty,
      dealStyle: this.dealStyle,
      declareThinkMs: this.declareThinkMs
    };

    // 大厅信息**每个阶段都带**：牌局进行中也要能看落座方位与看客名单
    // （旧版只在 phase==='lobby' 时带，于是「开局后再进房」的客户端
    //   永远拿不到 lobby → 落座大厅一直停在「正在等待房间状态」）。
    var host = this.hostSeat();
    snap.lobby = {
      seats: this.seats.map(function (s, i) {
        return {
          dir: DIRS[i],
          label: DIR_LABEL[DIRS[i]],
          empty: !s,
          isBot: !!(s && s.isBot),
          name: s ? s.name : null,
          connected: s ? s.connected !== false : false,
          absent: tbl._absentSeat(s),
          // 这位真人自己开了托管（机器人座位恒为 false）
          auto: tbl._autoOn(i),
          isMe: !!(e && s && !s.isBot && s.token === e.token)
        };
      }),
      // 看客也要交代清楚「在不在线 / 是不是已经走了」，
      // 否则名单里躺着一个早退了的人，别人看不出他还在不在。
      spectators: this.spectators.map(function (s) {
        var off = s.connected === false;
        return {
          name: s.name,
          isMe: !!(e && s.token === e.token),
          connected: !off,
          // 掉线超过宽限期（与座位接管同一个 grace）→ 标成「已离开」
          left: off && (Date.now() - (s.lastSeen || 0)) > tbl.absentGraceMs
        };
      }),
      hostSeat: host,
      isHost: this._isHost(token),
      canStart: this._canStart(),
      ready: this._canStart(),
      running: this.phase !== 'lobby'
    };

    if (r) {
      var isKittySeat = !isSpec && mySeat === r.kittySeat();
      var revealKitty = isSpec || r.phase === 'scoring' ||
        (r.phase === 'playing' && !r.kittyFaceDown && isKittySeat);
      var declareRemainingMs = this.declareThinking
        ? Math.max(0, this.declareEndsAt - Date.now()) : 0;
      var myCanDeclare = !isSpec && r.phase === 'declaring' &&
        !this.declareActed[mySeat] && r.canDeclare(mySeat);
      var myDeclareOpen = myCanDeclare && (
        this.declareThinking ||
        (this.pendingType === 'declare' && this.pendingSeat === mySeat)
      );

      snap.round = {
        roundNo: this.roundNo,
        dealer: this.dealer,
        defendingTeam: this.defendingTeam,
        levels: { 0: this.levels[0], 1: this.levels[1] },
        trumpRank: r.trumpRank,
        trumpSuit: r.trumpSuit,
        noTrump: r.noTrump,
        dealStyle: r.dealStyle,
        enginePhase: r.phase,
        turn: r.turn,
        leadSeat: r.leadSeat,
        trickIndex: r.trickIndex,
        trickPlays: r.trickPlays,
        points: r.points,
        captured: r.captured,
        order: r.order,
        bestDeclaration: r.bestDeclaration,
        declarerSeat: r.declarerSeat,
        zhuangSeat: r.zhuangSeat(),
        kittySeat: r.kittySeat(),
        kittyFaceDown: !!r.kittyFaceDown,
        kittyPoints: r.kittyPoints,
        kittyMultiplier: r.kittyMultiplier,
        kittyAwarded: r.kittyAwarded,
        kouDi: r.kouDi,
        lastTrickType: r.lastTrickType,
        handCounts: r.hands.map(function (h) { return h.length; }),
        hands: r.hands.map(function (h, i) {
          if (isSpec) return h;
          return i === mySeat ? h : null;   // 别人的手牌一律 null，绝不下发
        }),
        kitty: isSpec ? r.kitty : null,
        kittyOriginal: isSpec ? r.kittyOriginal : null,
        discarded: (isSpec || isKittySeat || r.phase === 'scoring') ? r.discarded : null,
        lastTrick: this.lastTrick,
        showingTrick: this.showingTrick,
        centerMsg: this.centerMsg,
        roundLog: this.roundLog.slice(),
        pendingSeat: this.pendingSeat,
        pendingType: this.pendingType,
        declareIdx: this.declareIdx,
        declareCount: this.declareOrder.length,
        declareThinking: !!this.declareThinking,
        declareEndsAt: this.declareThinking ? this.declareEndsAt : 0,
        declareRemainingMs: declareRemainingMs,
        declareActed: this.declareActed.slice(),
        played: this.memory.played,
        mine: isSpec ? null : {
          seat: mySeat,
          hand: r.hands[mySeat],
          canDeclare: myCanDeclare,
          declareOptions: myDeclareOpen ? r.declarationOptions(mySeat) : null,
          declareReq: myDeclareOpen
            ? E.declarationRequirement(r.hands[mySeat], r.trumpRank) : null
        }
      };
    } else {
      snap.round = null;
    }

    return snap;
  };

  Table.prototype.DIRS = DIRS;
  Table.prototype.DIR_LABEL = DIR_LABEL;

  Table.DIRS = DIRS;
  Table.DIR_LABEL = DIR_LABEL;
  Table.PLACE_NAMES = PLACE_NAMES;

  return Table;
});
