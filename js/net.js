/* ============================================================
 * 双升扑克 · 在线多人客户端（零依赖：fetch + EventSource/SSE）
 *
 * 只负责「搬运」：
 *   POST /api/room | /api/join | /api/action
 *   GET  /api/stream (SSE，断线自动重连)
 *   GET  /api/records | /api/record
 * 并把服务端**按观看者裁剪过的快照**变成一个「看起来像 Round」的门面对象，
 * 让 app.js 的渲染代码不用关心自己是在本地还是在线。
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

    _es: null,
    _retryTimer: null,
    _retry: 0,
    _leaving: false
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
   * 主动拉一次快照（SSE 没推送 / 断了 / 房间状态没到位时兜底）。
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
  // SSE：状态推送（断线后按指数退避重连）
  // ------------------------------------------------------------------
  Net.connect = function () {
    Net._leaving = false;
    if (!Net.online || !Net.state.code || !Net.state.token) return;
    Net._closeStream();

    var url = '/api/stream?code=' + encodeURIComponent(Net.state.code) +
      '&token=' + encodeURIComponent(Net.state.token);
    var es;
    try { es = new EventSource(url); } catch (e) {
      Net._scheduleReconnect();
      return;
    }
    Net._es = es;

    es.addEventListener('hello', function () {
      Net._retry = 0;
      if (Net.onStatus) Net.onStatus('已连接房间 ' + Net.state.code, false);
    });

    es.addEventListener('state', function (ev) {
      var snap = null;
      try { snap = JSON.parse(ev.data); } catch (e) { return; }
      if (Net.onState) Net.onState(snap);
    });

    es.addEventListener('error', function () {
      // EventSource 自己会重连；只有彻底 CLOSED 才需要我们接手
      if (Net._leaving) return;
      if (es.readyState === EventSource.CLOSED) {
        Net._closeStream();
        Net._scheduleReconnect();
      } else if (Net.onStatus) {
        Net.onStatus('连接中断，正在重连…', true);
      }
    });
  };

  Net._scheduleReconnect = function () {
    if (Net._leaving || !Net.online) return;
    var wait = Math.min(15000, 1000 * Math.pow(2, Net._retry++));
    if (Net.onStatus) Net.onStatus('连接中断，' + Math.round(wait / 1000) + ' 秒后重连…', true);
    if (Net._retryTimer) clearTimeout(Net._retryTimer);
    Net._retryTimer = setTimeout(function () { Net._retryTimer = null; Net.connect(); }, wait);
  };

  Net._closeStream = function () {
    if (Net._es) { try { Net._es.close(); } catch (e) {} Net._es = null; }
  };

  Net.disconnect = function () {
    Net._leaving = true;
    Net._closeStream();
    if (Net._retryTimer) { clearTimeout(Net._retryTimer); Net._retryTimer = null; }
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

      /* ---- 只读方法 ---- */
      ctx: function () {
        return { trumpRank: rd.trumpRank, trumpSuit: rd.trumpSuit };
      },
      zhuangSeat: function () { return rd.zhuangSeat; },
      kittySeat: function () { return rd.kittySeat; },
      canDeclare: function (seat) {
        if (rd.enginePhase !== 'declaring') return false;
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
