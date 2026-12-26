/* ============================================================
 * 双升扑克 · 在线多人客户端（零依赖：fetch + WebSocket）
 *
 * 只负责「搬运」：
 *   WS   /api/stream   状态推送（断线按指数退避重连）
 *   POST /api/room | /api/join | /api/action
 *   GET  /api/records | /api/record
 * 并把服务端**按观看者裁剪过的快照**变成一个「看起来像 Round」的门面对象，
 * 让 app.js 的渲染代码不用关心自己是在本地还是在线。
 *
 * 为什么是 WebSocket 而不是 SSE：EventSource 会让**每个标签页永久占住
 * 一条 HTTP/1.1 连接**，把浏览器「每主机 6 条连接」的池子吃满 —— 后开的
 * 页面 CSS/JS 全在排队，状态栏一直「正在传输数据」。WebSocket 一条连接
 * 双向复用，没有这个副作用。
 *
 * 令牌与房间名存在 sessionStorage：刷新页面不会掉线。
 * ============================================================ */
(function (root) {
  'use strict';

  var E = root.ShuangShengEngine;

  var SESSION_KEY = 'ss-room';

  var Net = {
    /* ---- 由 app.js 注入 ---- */
    onState: null,   // (snapshot) => void
    onStatus: null,  // (text, isError) => void

    /* ---- 当前会话 ---- */
    online: false,
    state: { code: null, token: null, name: null },

    _ws: null,
    _retryTimer: null,
    _retry: 0,
    _leaving: false,
    /* 自动重连最多试 RECONNECT_MAX 次（1+2+4+8+15 ≈ 30 秒）；
       用完仍连不上就置 _reconnectFailed = true 并停止自动重试，
       状态条药丸显示「自动重连失败，点击重连」→ 点它调 Net.reconnect() 按原房间重连。 */
    RECONNECT_MAX: 5,
    _reconnectFailed: false
  };

  // ------------------------------------------------------------------
  // HTTP
  // ------------------------------------------------------------------
  function http(method, path, body) {
    var opts = { method: method, headers: {} };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(path, opts).then(function (res) {
      return res.text().then(function (text) {
        var json = null;
        try { json = JSON.parse(text); } catch (e) {}
        if (!res.ok) {
          var err = new Error((json && json.error) || ('HTTP ' + res.status));
          err.status = res.status;
          err.json = json;
          throw err;
        }
        return json;
      });
    });
  }

  Net.createRoom = function (name) { return http('POST', '/api/room', { name: name }); };
  Net.joinRoom = function (code, name) { return http('POST', '/api/join', { code: code, name: name }); };

  Net.act = function (action) {
    if (!Net.online) return Promise.resolve({ ok: false, error: '不在房间中' });
    return http('POST', '/api/action', {
      code: Net.state.code, token: Net.state.token, action: action
    });
  };

  Net.records = function () {
    return http('GET', '/api/records?code=' + encodeURIComponent(Net.state.code));
  };

  Net.record = function (n) {
    return http('GET', '/api/record?code=' + encodeURIComponent(Net.state.code) +
      '&round=' + encodeURIComponent(n));
  };

  /** 服务器上现有哪些房间（加入窗里的房间列表用） */
  Net.rooms = function () { return http('GET', '/api/rooms'); };

  /**
   * 主动拉一次快照（推送没到 / 连接断了 / 房间状态没到位时兜底）。
   * 404 = 房间已被回收，401 = 令牌失效 —— 调用方据此让用户「离开房间」。
   */
  Net.fetchState = function () {
    if (!Net.state.code || !Net.state.token) {
      return Promise.reject(new Error('没有房间会话'));
    }
    return http('GET', '/api/state?code=' + encodeURIComponent(Net.state.code) +
      '&token=' + encodeURIComponent(Net.state.token));
  };

  // ------------------------------------------------------------------
  // 会话持久化（刷新页面不掉线）
  // ------------------------------------------------------------------
  Net.saveSession = function () {
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(Net.state)); } catch (e) {}
  };

  Net.loadSession = function () {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (s && s.code && s.token) { Net.state = s; return s; }
    } catch (e) {}
    return null;
  };

  Net.clearSession = function () {
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
    Net.state = { code: null, token: null, name: null };
  };

  // ------------------------------------------------------------------
  // §6.2③ 快照本地缓存：弱网 / 冷启动时**先画上一次的牌桌**，再等服务端推新的。
  //
  // 解决的问题：刷新页面后要等 WebSocket 握手 + 首帧才画图，这段时间页面
  // 显示的是 `startGame()` 撞出来的**单机牌桌**（错的人、错的手牌）。网络差时
  // 这个错误画面能停好几秒。小程序那边对应 `wx.getStorageSync('ss-cache')`，
  // 网页版就是 localStorage —— 同一套改造，两边通用。
  //
  // 为什么只存**一条**、且按 (房间码, 令牌) 认：
  //   · localStorage 是全浏览器共享的。只按房间码存，同一台手机换个人加入
  //     同一间房就会先闪出上一个人的手牌 —— 本地串号。
  //   · 只保留最近一条就够了：缓存只为「刷新页面」这一次续命，历史会话留着
  //     既没用又会慢慢把 5MB 配额吃光。
  // ------------------------------------------------------------------
  var CACHE_KEY = 'ss-cache:last';

  /** 每收到一帧状态就落一次盘（服务端已做去重广播，帧数很少）。 */
  Net.cacheState = function (snap) {
    if (!snap || !Net.state.code || !Net.state.token) return;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        code: Net.state.code, token: Net.state.token, snap: snap
      }));
    } catch (e) { /* 隐私模式 / 配额满 —— 缓存只是锦上添花，丢了不影响对局 */ }
  };

  /** 只有**同一次会话**（同房间 + 同令牌）才命中；否则返回 null。 */
  Net.loadCachedState = function (code, token) {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      if (!c || c.code !== code || c.token !== token || !c.snap) return null;
      return c.snap;
    } catch (e) { return null; }
  };

  // ------------------------------------------------------------------
  // WebSocket：状态推送（断线后按指数退避重连）
  //
  // 服务端推的是 JSON 信封：{ t:'hello'|'state', ... }。
  // 心跳由协议层的 ping/pong 负责，浏览器自动应答，JS 这边不用管。
  // ------------------------------------------------------------------
  function wsURL() {
    var loc = (typeof location !== 'undefined' && location) ? location : null;
    var secure = !!(loc && /^https:$/i.test(String(loc.protocol)));
    var host = (loc && (loc.host || loc.hostname)) || '';
    return (secure ? 'wss://' : 'ws://') + host +
      '/api/stream?code=' + encodeURIComponent(Net.state.code) +
      '&token=' + encodeURIComponent(Net.state.token);
  }

  Net.connect = function () {
    Net._leaving = false;
    if (!Net.online || !Net.state.code || !Net.state.token) return;
    Net._closeStream();

    var sock;
    try { sock = new WebSocket(wsURL()); } catch (e) {
      Net._scheduleReconnect();
      return;
    }
    Net._ws = sock;

    sock.onopen = function () {
      Net._retry = 0;
      Net._reconnectFailed = false;
      if (Net.onStatus) Net.onStatus('已连接房间 ' + Net.state.code, false);
    };

    sock.onmessage = function (ev) {
      var msg = null;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (!msg || typeof msg.t !== 'string') return;
      // 业务级心跳：服务端 ping 过来就回一声 pong。
      // 协议级 ping 浏览器会自动应答，但有些 JS WebSocket 实现（Node 的
      // undici 就是）不会 —— 两层都答，服务端才不会把活连接当成僵尸掐掉。
      if (msg.t === 'ping') {
        try { sock.send('{"t":"pong"}'); } catch (e) { /* 断了就断了 */ }
        return;
      }
      // hello 只是握手回执（状态已经在 onopen 里报过了）
      if (msg.t === 'state') {
        Net.cacheState(msg.data);          // 同一份存进 localStorage，刷新时先画它
        if (Net.onState) Net.onState(msg.data);
      }
    };

    sock.onclose = function () {
      // WebSocket 的 error 之后必定跟着 close —— 重连只挂在 close 上，
      // 免得同一次断线排出两个重连定时器。
      if (Net._leaving) return;
      Net._closeStream();
      Net._scheduleReconnect();
    };

    sock.onerror = function () { /* 具体处理统一放在 onclose */ };
  };

  Net._scheduleReconnect = function () {
    if (Net._leaving || !Net.online) return;
    // 自动重连次数用完 → 判定「自动重连失败」，不再排下一次；等用户点状态条药丸手动重连。
    if (Net._retry >= Net.RECONNECT_MAX) {
      Net._reconnectFailed = true;
      if (Net.onStatus) Net.onStatus('自动重连失败，点击重连', true);
      return;
    }
    var wait = Math.min(15000, 1000 * Math.pow(2, Net._retry++));
    if (Net.onStatus) Net.onStatus('连接中断，' + Math.round(wait / 1000) + ' 秒后重连…', true);
    if (Net._retryTimer) clearTimeout(Net._retryTimer);
    Net._retryTimer = setTimeout(function () { Net._retryTimer = null; Net.connect(); }, wait);
  };

  /* 按**原先的房间**重新连接（自动重连失败 / 连接中断时点状态条药丸走这里）：
     用 Net.state 里保留的 code + token 立刻重开 WebSocket，并把重连计数清零重来。 */
  Net.reconnect = function () {
    if (!Net.online || !Net.state || !Net.state.code || !Net.state.token) return false;
    Net._leaving = false;
    Net._retry = 0;
    Net._reconnectFailed = false;
    if (Net._retryTimer) { clearTimeout(Net._retryTimer); Net._retryTimer = null; }
    if (Net.onStatus) Net.onStatus('重连中…', true);
    Net.connect();
    return true;
  };

  Net._closeStream = function () {
    if (!Net._ws) return;
    var sock = Net._ws;
    Net._ws = null;
    // 先摘回调再 close：否则 close() 会再触发一次 onclose，排出第二个重连定时器
    try {
      sock.onopen = sock.onmessage = sock.onerror = sock.onclose = null;
    } catch (e) {}
    try { sock.close(); } catch (e) {}
  };

  Net.disconnect = function () {
    Net._leaving = true;
    Net._closeStream();
    if (Net._retryTimer) { clearTimeout(Net._retryTimer); Net._retryTimer = null; }
    Net._retry = 0;
    Net._reconnectFailed = false;
    Net.online = false;
    Net.clearSession();
  };

  // ------------------------------------------------------------------
  // 快照 → 「像 Round 一样」的门面
  // ------------------------------------------------------------------
  var MUTATORS = [
    'declare', 'play', 'discardKitty', 'pickupKitty',
    'skipKitty', 'endDeclaring', 'beginPlaying'
  ];

  /**
   * 把服务端快照里的 round 段包装成 app.js 认识的 Round 形状。
   * 数据字段直接取；方法按观看者裁剪；**所有会改牌局的方法一律抛错** ——
   * 在线模式必须发给服务端，谁忘了拦就会立刻炸出来而不是悄悄改坏状态。
   */
  Net.buildFacade = function (snap) {
    var rd = snap && snap.round;
    if (!rd) return null;
    var mySeat = snap.me ? snap.me.seat : -1;
    var mine = rd.mine;

    var f = {
      /* ---- 数据字段（与 engine.Round 同名） ---- */
      hands: rd.hands,
      handCounts: rd.handCounts,
      phase: rd.enginePhase,
      turn: rd.turn,
      leadSeat: rd.leadSeat,
      trickPlays: rd.trickPlays,
      trickIndex: rd.trickIndex,
      trumpRank: rd.trumpRank,
      trumpSuit: rd.trumpSuit,
      noTrump: rd.noTrump,
      dealStyle: rd.dealStyle,
      defendingTeam: rd.defendingTeam,
      dealer: rd.dealer,
      bestDeclaration: rd.bestDeclaration,
      declarerSeat: rd.declarerSeat,
      points: rd.points,
      captured: rd.captured,
      order: rd.order,
      kittyPoints: rd.kittyPoints,
      kittyMultiplier: rd.kittyMultiplier,
      kittyAwarded: rd.kittyAwarded,
      kouDi: rd.kouDi,
      lastTrickType: rd.lastTrickType,
      kittyFaceDown: rd.kittyFaceDown,
      kittyOriginal: rd.kittyOriginal,
      kitty: rd.kitty,
      discarded: rd.discarded,
      determineZhuang: false,
      // 定主状态（服务端权威）：本局各座位是否已定主 / 过、是否仍处定主思考
      declareActed: rd.declareActed || [false, false, false, false],
      declareThinking: !!rd.declareThinking,
      declareEndsAt: rd.declareEndsAt || 0,
      declareRemainingMs: rd.declareRemainingMs || 0,

      /* ---- 只读方法 ---- */
      ctx: function () {
        return { trumpRank: rd.trumpRank, trumpSuit: rd.trumpSuit };
      },
      zhuangSeat: function () { return rd.zhuangSeat; },
      kittySeat: function () { return rd.kittySeat; },
      canDeclare: function (seat) {
        if (rd.enginePhase !== 'declaring') return false;
        if (rd.declareActed && rd.declareActed[seat]) return false;
        if (seat === mySeat) return !!(mine && mine.canDeclare);
        return seat !== rd.zhuangSeat;
      },
      declarationOptions: function (seat) {
        if (seat === mySeat && mine && mine.declareOptions) return mine.declareOptions;
        return [];
      },
      declarationRequirement: function (seat) {
        if (seat === mySeat && mine && mine.declareReq) return mine.declareReq;
        return { ok: false, joker: '?', two: '?', level: '?' };
      },
      legalPlays: function (seat) {
        if (seat !== mySeat || !mine) return [];
        return E.getLegalPlays(mine.hand, rd.trickPlays, f.ctx());
      },
      scoringResult: function () { return null; }
    };

    /* ---- 变更方法：在线模式必须走服务端 ---- */
    MUTATORS.forEach(function (m) {
      f[m] = function () {
        throw new Error('在线模式：' + m + '() 必须发给服务端，不能本地改牌局');
      };
    });

    return f;
  };

  root.ShuangShengNet = Net;
})(typeof self !== 'undefined' ? self : this);
