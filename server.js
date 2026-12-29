#!/usr/bin/env node
/* ============================================================
 * 双升扑克 · 在线多人服务端
 *
 * 零 npm 依赖：只用 Node 内置 http / fs / path / crypto / url。
 *   · 静态站点服务（就是原来的纯静态页面）
 *   · 服务端 → 客户端：WebSocket 推送状态快照（RFC 6455 握手与帧由 js/ws.js 实现）
 *   · 客户端 → 服务端：POST JSON 上报动作
 *   · 回顾持久化：每局结束写 data/<房间名>/round-NN.json
 *
 * 为什么是 WebSocket 而不是 SSE：
 *   · 一个页面**只占一条连接**，且这条连接由浏览器复用，不会再把
 *     「每主机 6 条 HTTP/1.1 连接」的池子占满（SSE 会，曾导致新页面开不出来）；
 *   · 双向：服务端能 ping、能感知对端死活；将来要上行也无需另开通道。
 *
 * 启动：  node server.js            （默认 127.0.0.1:8080 端口）
 *         PORT=3000 node server.js
 *         HOST=127.0.0.1 PORT=8080 node server.js
 * ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');           // Node 内置 —— gzip 依然零 npm 依赖
const { URL } = require('url');

const Table = require('./js/table.js');
const Naming = require('./js/naming.js');   // 玩家取名策略（二字文雅词）
const ws = require('./js/ws.js');           // 零依赖 WebSocket（握手 + 帧编解码）

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = __dirname;
const DATA_DIR = process.env.SS_DATA || path.join(ROOT, 'data');

function envInt(name, dflt) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : dflt;
}

/* 心跳间隔：服务端每轮发一个协议级 ping，浏览器/客户端自动回 pong。
 * 连续两轮没收到 pong 就判定对端已死，发 close 帧后回收连接。 */
const HEARTBEAT_MS = Math.max(200, envInt('SS_HEARTBEAT_MS', 25000) || 25000);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2'
};

/* ------------------------------------------------------------------
 * 房间注册表
 * ------------------------------------------------------------------ */
const rooms = new Map();     // code -> Table
const streams = new Map();   // code -> Set<{conn, token, alive, hb}>

/* ------------------------------------------------------------------
 * 房间名策略：两个随机「吉庆字」拼成一个二字吉庆词
 *
 * 预置 108 个吉庆字（取自春联 / 起名 / 喜庆用字的通行经验：福禄寿喜财、
 * 吉祥如意、平安康宁、兴旺隆盛、富贵荣华、松柏龙凤、仁义礼智 …），
 * 两两组合共 108 × 107 = 11556 个二字吉庆词，随机取一个不与现有房间重名的。
 * ------------------------------------------------------------------ */
const AUSPICIOUS_CHARS = Array.from(
  '福禄寿喜财' +      // 1  核心吉庆
  '吉祥如意瑞' +      // 2
  '平安康宁和' +      // 3
  '顺兴隆盛昌' +      // 4  兴旺发达
  '泰旺广厚德' +      // 5
  '贤嘉庆丰登' +      // 6
  '富贵荣华鸿' +      // 7
  '辉煜焕曜光' +      // 8  光明焕采
  '明昭晟煊灿' +      // 9
  '晨曦皓昱宸' +      // 10
  '宇宙峰岳江' +      // 11 山川气象
  '河湖海清澄' +      // 12
  '润泽远博渊' +      // 13
  '松柏竹梅兰' +      // 14 祥草瑞木
  '菊桂芝桐梧' +      // 15
  '麟龙凤鹤鹏' +      // 16 祥禽瑞兽
  '仁礼智信忠' +      // 17 人文才德
  '孝廉恭俭谦' +      // 18
  '睦欢欣悦怡' +      // 19 和乐欢喜
  '舒春秋禧祉' +      // 20
  '霖霄云霞岚' +      // 21 云雨嘉气
  '祺贺源'            // 22 —— 合计 108 字
);

function makeCode() {
  const P = AUSPICIOUS_CHARS;
  for (let t = 0; t < 500; t++) {
    const a = P[crypto.randomInt(P.length)];
    const b = P[crypto.randomInt(P.length)];
    if (a === b) continue;                       // 不要「福福」这种叠字，两个字尽量不同
    const c = a + b;
    if (!rooms.has(c)) return c;
  }
  // 11556 种组合 + 房间数极少，几乎走不到这里；兜底随便给一个两字词
  return P[crypto.randomInt(P.length)] + P[crypto.randomInt(P.length)];
}

function getOrCreateRoom(code) {
  if (code && rooms.has(code)) return rooms.get(code);
  if (!code) code = makeCode();
  const t = new Table({
    code,
    dataDir: path.join(DATA_DIR, code),
    botDelayMs: envInt('SS_BOT_DELAY_MS', undefined),
    playDelayMs: envInt('SS_PLAY_DELAY_MS', undefined),
    absentGraceMs: envInt('SS_ABSENT_GRACE_MS', undefined),
    trickDisplayMs: envInt('SS_TRICK_MS', undefined),
    declareThinkMs: envInt('SS_DECLARE_THINK_MS', undefined)
  });
  rooms.set(code, t);
  t.onStateChange(() => broadcastSoon(code));
  return t;
}

/** 房间概览（给「加入窗」的房间列表用：谁坐在哪、几个真人 / 机器人 / 看客） */
function roomSummary(t) {
  let live = 0;
  for (const e of t.tokens.values()) if (e.connected) live++;
  const DIRS = t.DIRS, LBL = t.DIR_LABEL;
  const seats = t.seats.map((s, i) => (s ? {
    dir: DIRS[i],
    label: LBL[DIRS[i]],
    name: s.name,
    isBot: !!s.isBot,
    connected: s.connected !== false
  } : null));
  return {
    code: t.code,
    phase: t.phase,
    roundNo: t.roundNo,
    seats,
    humans: seats.filter((s) => s && !s.isBot).length,
    bots: seats.filter((s) => s && s.isBot).length,
    spectators: t.spectators.length,
    openSeats: 4 - seats.filter(Boolean).length,
    live
  };
}

/** 空荡荡、没开局、又没人动过的房间不必出现在列表里（有人 / 正在打 / 刚刚有动静的都保留） */
function listRooms() {
  const now = Date.now();
  const out = [];
  for (const t of rooms.values()) {
    const s = roomSummary(t);
    const recent = now - (t.lastSeen || 0) < 120000;
    if (!s.live && t.phase === 'lobby' && !recent) continue;
    out.push(s);
  }
  // 有人的在前，然后按阶段（进行中的靠前），最后按房间名
  const rank = { playing: 0, declare: 0, kitty: 0, roundEnd: 1, gameOver: 2, lobby: 3 };
  out.sort((a, b) => (b.live - a.live) || ((rank[a.phase] ?? 9) - (rank[b.phase] ?? 9)) ||
    String(a.code).localeCompare(String(b.code), 'zh'));
  return out;
}

/* ------------------------------------------------------------------
 * WebSocket 推送
 *
 * 一条消息 = 一个 JSON 信封：{ t: 'hello' | 'state', ... }
 * 快照按**观看者**单独裁剪，所以必须每条连接各序列化一次。
 *
 * 两个省法（都是「移动端弱网」最在乎的 CPU 与流量）：
 *
 *  ① broadcastSoon：**去重复广播**。一次出牌会连着触发好几处状态变更
 *     （Table 内部改一次、act 收尾又改一次），旧版每一处都全量推一遍，
 *     等于把同一副牌推 2~3 次。这里把「同一段同步代码里的多次变更」
 *     攒成一次 setImmediate 到点只推最新的。
 *
 *  ② lastSeq：**同一帧不推第二遍**。每条连接记住上次收到的 seq，
 *     seq 没长就说明状态没变（比如房间刚断开、状态没动），直接跳过。
 *     这同时把「刚连上收到的首帧」和「紧接着的那次广播」重复也消掉了。
 *
 *  ③ snapshotJSON：**快照序列化缓存**。同一个 (seq, 令牌) 只序列化一次 ——
 *     重连时新旧两条连接短暂并存、以及 /api/state 兜底拉取，
 *     都直接吃上一条已序列化好的字符串。seq 一变就整份作废。
 *     快照里带 Date.now()（ts / absent / left），所以另加 1 秒 TTL：
 *     超时一律重算，掉线宽限期的翻转最迟 1 秒就能推下去。
 * ------------------------------------------------------------------ */
const SNAP_TTL_MS = 1000;
const snapCache = new Map();   // 房间码 -> { seq, map: Map(令牌 -> { json, at }) }

function snapshotJSON(t, token) {
  const now = Date.now();
  let c = snapCache.get(t.code);
  if (!c || c.seq !== t.seq) {
    c = { seq: t.seq, map: new Map() };
    snapCache.set(t.code, c);
  }
  const hit = c.map.get(token);
  if (hit && now - hit.at < SNAP_TTL_MS) return hit.json;
  const json = JSON.stringify(t.snapshot(token));
  if (c.map.size >= 32) c.map.clear();   // 防长房攒着不放
  c.map.set(token, { json: json, at: now });
  return json;
}

const dirtyRooms = new Set();
let flushHandle = null;

function broadcastSoon(code) {
  dirtyRooms.add(code);
  if (flushHandle) return;
  flushHandle = setImmediate(() => {
    flushHandle = null;
    const codes = Array.from(dirtyRooms);
    dirtyRooms.clear();
    for (const c of codes) broadcast(c);
  });
}

function broadcast(code) {
  const t = rooms.get(code);
  const set = streams.get(code);
  if (!t || !set) return;
  const seq = t.seq;
  for (const s of set) {
    if (!s.conn.isAlive()) continue;
    if (s.lastSeq === seq) continue;      // 状态没变，别把同一帧推第二遍
    try {
      s.conn.send('{"t":"state","data":' + snapshotJSON(t, s.token) + '}');
      s.lastSeq = seq;
    } catch (e) { s.lastSeq = null; }     // 断开的连接由 close 事件清理
  }
}

function addStream(code, token, entry) {
  if (!streams.has(code)) streams.set(code, new Set());
  streams.get(code).add(entry);
}

function removeStream(code, entry) {
  const set = streams.get(code);
  if (!set) return;
  set.delete(entry);
  if (!set.size) streams.delete(code);
}

/* ------------------------------------------------------------------
 * 工具
 * ------------------------------------------------------------------ */
function sendJSON(req, res, code, obj) {
  sendJSONRaw(req, res, code, JSON.stringify(obj));
}

/* 已经序列化好的字符串直接出站 —— 快照缓存（snapshotJSON）吐的就是字符串，
 * 这里不再 stringify 一遍。 */
function sendJSONRaw(req, res, code, json) {
  sendPayload(req, res, code, 'application/json; charset=utf-8', Buffer.from(json, 'utf8'), 'no-store');
}

/* ------------------------------------------------------------------
 * 统一出站
 *
 * 只有一处负责「写响应头 + 可能压缩」，这样 gzip / ETag / 缓存策略
 * 不会在静态文件和 JSON 接口上各写一套（历史上就是两套，改一处漏一处）。
 *
 *  · gzip：只压**可压缩类型**且体积 > 1KB 的（一张 27KB 的 html 不压是浪费，
 *    一个 12B 的 304 没必要压），并带上 Vary 让中间缓存按编码分开存。
 *  · ETag：由「mtime + 体积」算出来的弱校验子，够用来识别「文件改没改」，
 *    又比每次算整个文件的 sha1 便宜。
 *  · 缓存策略由调用方决定：入口页 no-store（改了立刻生效），
 *    静态资源 no-cache（可缓存但每次回源校验 → 命中 304 就不重下）。
 * ------------------------------------------------------------------ */
const COMPRESSIBLE = /^(text\/|application\/javascript|application\/json|image\/svg|application\/xml)/;

function acceptsGzip(req) {
  return /(^|,)\s*gzip(\s*(,|$)|$)/i.test(String(req.headers['accept-encoding'] || ''));
}

function etagBase(st, size) {
  return 'W/"' + st.mtimeMs.toString(16) + '-' + size.toString(16) + '"';
}

function sendPayload(req, res, code, type, buf, cache, etag) {
  const gz = buf.length > 1024 && acceptsGzip(req) && COMPRESSIBLE.test(type);
  const head = {
    'Content-Type': type,
    'Cache-Control': cache,
    'Vary': 'Accept-Encoding'
  };
  // 编码不同 = 不同的表示形式 → 校验子也得不同，否则「压过的 304」会被拿去比「没压的」
  if (etag) head.ETag = gz ? etag.slice(0, -1) + ':g"' : etag;
  if (gz) {
    return zlib.gzip(buf, (err, out) => {
      if (err) { head['Content-Length'] = buf.length; res.writeHead(code, head); return res.end(buf); }
      head['Content-Encoding'] = 'gzip';
      head['Content-Length'] = out.length;
      res.writeHead(code, head);
      res.end(out);
    });
  }
  head['Content-Length'] = buf.length;
  res.writeHead(code, head);
  res.end(buf);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 64 * 1024) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  const abs = path.normalize(path.join(ROOT, rel));
  if (abs !== ROOT && !abs.startsWith(ROOT + path.sep)) {
    return sendJSON(req, res, 403, { error: 'forbidden' });
  }
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) return sendJSON(req, res, 404, { error: 'not found: ' + rel });
    const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
    const isEntry = abs === path.join(ROOT, 'index.html');

    /* 缓存策略
     *   · 入口页 no-store：零构建站点「改完刷新就生效」的底线，绝不缓存
     *   · 其余资源 no-cache + ETag：可以缓存，但每次回源校验；
     *     文件没动 → 304 空响应（省掉 144KB 的 app.js），动了 → 立刻拿到新的
     *     （旧版一刀切 no-store，等于每次刷新都把 300KB 重新下一遍） */
    const cache = isEntry ? 'no-store' : 'no-cache';
    const etag = etagBase(st, st.size);

    // 浏览器存的是「带不带 :g 后缀」都可能，比对前先把编码后缀剥掉 ——
    // 弱校验子本来就只回答「内容变没变」，不回答「用哪种编码压的」。
    const inm = String(req.headers['if-none-match'] || '').replace(/:g"$/, '"');
    if (inm && (inm === etag || inm === '*')) {
      res.writeHead(304, { 'Cache-Control': cache, 'Vary': 'Accept-Encoding' });
      return res.end();
    }
    fs.readFile(abs, (e, buf) => {
      if (e) return sendJSON(req, res, 404, { error: 'not found: ' + rel });
      sendPayload(req, res, 200, type, buf, cache, etag);
    });
  });
}

/* ------------------------------------------------------------------
 * API
 * ------------------------------------------------------------------ */
async function handleAPI(req, res, url) {
  const p = url.pathname;
  const q = url.searchParams;

  if (req.method === 'GET' && p === '/api/rooms') {
    return sendJSON(req, res, 200, { rooms: listRooms() });
  }

  if (req.method === 'POST' && p === '/api/room') {
    const body = await readBody(req);
    const t = getOrCreateRoom(null);
    const info = t.join(String(body.name == null ? '' : body.name).slice(0, 16));
    return sendJSON(req, res, 200, { code: t.code, token: info.token, seat: info.seat, spectator: info.spectator, phase: t.phase });
  }

  if (req.method === 'POST' && p === '/api/join') {
    const body = await readBody(req);
    const code = String(body.code || '').toUpperCase().trim();
    const t = rooms.get(code);
    if (!t) return sendJSON(req, res, 404, { error: '房间不存在：' + code });
    const info = t.join(String(body.name == null ? '' : body.name).slice(0, 16));
    return sendJSON(req, res, 200, { code, token: info.token, seat: info.seat, spectator: info.spectator, phase: t.phase });
  }

  // 真正的状态推送走 **WebSocket 升级**（见下面的 server.on('upgrade')）。
  // 这里只接「没带 Upgrade 头」的普通 GET：鉴权照常给 404 / 401，
  // 令牌合法则明确说要用 WebSocket —— curl 直接访问时不至于一头雾水。
  if (req.method === 'GET' && p === '/api/stream') {
    const code = String(q.get('code') || '').toUpperCase();
    const token = String(q.get('token') || '');
    const t = rooms.get(code);
    if (!t) return sendJSON(req, res, 404, { error: '房间不存在' });
    if (!t.hasToken(token)) return sendJSON(req, res, 401, { error: '令牌无效' });
    return sendJSON(req, res, 426, { error: '状态推送需要 WebSocket 连接（Upgrade: websocket）' });
  }

  if (req.method === 'GET' && p === '/api/state') {
    // 主动拉一次「按我裁剪过的快照」：推送断了、房间刚被清掉、或者客户端
    // 压根没等到推送时用它兜底 —— 落座大厅靠它才能从「正在等待房间状态」里出来。
    const code = String(q.get('code') || '').toUpperCase();
    const token = String(q.get('token') || '');
    const t = rooms.get(code);
    if (!t) return sendJSON(req, res, 404, { error: '房间不存在：' + code });
    if (!t.hasToken(token)) return sendJSON(req, res, 401, { error: '令牌无效' });
    return sendJSONRaw(req, res, 200, snapshotJSON(t, token));
  }

  if (req.method === 'POST' && p === '/api/action') {
    const body = await readBody(req);
    const code = String(body.code || '').toUpperCase();
    const token = String(body.token || '');
    const t = rooms.get(code);
    if (!t) return sendJSON(req, res, 404, { error: '房间不存在' });
    if (!t.hasToken(token)) return sendJSON(req, res, 401, { error: '令牌无效' });
    let out;
    try { out = t.act(token, body.action || {}); }
    catch (e) { return sendJSON(req, res, 400, { error: String(e && e.message || e) }); }
    broadcastSoon(code);   // act() 里已经攒过一次了，这里只是兜底（多半会合并掉）
    return sendJSON(req, res, out && out.ok === false ? 409 : 200, out || { ok: true });
  }

  if (req.method === 'GET' && p === '/api/records') {
    const code = String(q.get('code') || '').toUpperCase();
    const t = rooms.get(code);
    if (!t) return sendJSON(req, res, 404, { error: '房间不存在' });
    return sendJSON(req, res, 200, { records: t.recordList() });
  }

  if (req.method === 'GET' && p === '/api/record') {
    const code = String(q.get('code') || '').toUpperCase();
    const n = Number(q.get('round'));
    const t = rooms.get(code);
    if (!t) return sendJSON(req, res, 404, { error: '房间不存在' });
    const rec = t.getRecord(n);
    if (!rec) return sendJSON(req, res, 404, { error: '没有这一局的记录' });
    return sendJSON(req, res, 200, { record: rec });
  }

  return sendJSON(req, res, 404, { error: 'unknown api ' + p });
}

/* ------------------------------------------------------------------
 * 启动
 * ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch (e) { return sendJSON(req, res, 400, { error: 'bad url' }); }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleAPI(req, res, url);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url.pathname);
    } else {
      sendJSON(req, res, 405, { error: 'method not allowed' });
    }
  } catch (e) {
    if (!res.headersSent) sendJSON(req, res, 500, { error: String(e && e.message || e) });
    else try { res.end(); } catch (_) {}
  }
});

/* ------------------------------------------------------------------
 * WebSocket 升级：GET /api/stream?code=&token=
 *
 * 握手与帧由 js/ws.js 负责；这里只做四件事：
 *   1. 鉴权（房间不存在 404 / 令牌无效 401 —— 以普通 HTTP 状态回，升级前发）
 *   2. 挂进本房间的连接表
 *   3. 发首帧：hello + 按本观看者裁剪过的快照
 *   4. 起心跳，识别并回收死连接
 *
 * 收尾只回调**一次**：老的 SSE 把 close 同时挂在 req 和 res 上，
 * 关闭时会跑两遍 → 白白多触发一次 disconnect + broadcast。
 * ------------------------------------------------------------------ */
server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch (e) { return ws.fail(socket, 400, 'bad url'); }

  if (url.pathname !== '/api/stream') return ws.fail(socket, 404, 'unknown endpoint');

  const code = String(url.searchParams.get('code') || '').toUpperCase();
  const token = String(url.searchParams.get('token') || '');
  const t = rooms.get(code);
  if (!t) return ws.fail(socket, 404, '房间不存在');
  if (!t.hasToken(token)) return ws.fail(socket, 401, '令牌无效');

  const entry = { token, alive: true, conn: null, hb: null, lastSeq: null };
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(entry.hb);
    removeStream(code, entry);
    t.disconnect(token);
    if (entry.conn) { try { entry.conn.destroy(); } catch (e) {} }
    broadcastSoon(code);
  };

  const conn = ws.upgrade(req, socket, head, {
    onPong: () => { entry.alive = true; },                 // 协议级 pong（浏览器自动回）
    onMessage: (text) => {                                 // 业务级 pong（兜底）
      try { if (JSON.parse(text).t === 'pong') entry.alive = true; } catch (e) { /* 忽略 */ }
    },
    onClose: finish
  });
  if (!conn || closed) return;
  entry.conn = conn;
  // 同一个令牌重新连上（刷新页面 / 断线重连）要把「掉线」改回「在线」。
  // 这里原先漏了：断过线的人会一直挂着「掉线 / 🤖接管中」，哪怕他早就回来了。
  // 放在 addStream 之前，这样 t.connect 触发的广播不会抢在 hello 前面发给他。
  t.connect(token);
  addStream(code, token, entry);

  conn.send('{"t":"hello","code":' + JSON.stringify(code) +
    ',"token":' + JSON.stringify(token) + '}');
  conn.send('{"t":"state","data":' + snapshotJSON(t, token) + '}');
  // 首帧的 seq 记下来：紧跟着那次（多半已经攒着的）广播就不会把同一帧再推一遍
  entry.lastSeq = t.seq;

  // 心跳：每轮同时发一个**协议级 ping**（浏览器收到会自动回 pong，JS 看不到）
  // 和一个**业务级 {"t":"ping"}**（有些 JS WebSocket 实现不自动应答协议级 ping，
  // 比如 Node 的 undici —— 少了这一层，活连接也会被当成僵尸掐掉）。
  // 任意一种 pong 都算「还活着」；一轮都没回的，下一轮发 close 帧收掉。
  entry.hb = setInterval(() => {
    if (!entry.alive) {
      try { conn.close(4001, 'heartbeat timeout'); } catch (e) { /* 已经断了 */ }
      return finish();
    }
    entry.alive = false;
    try { conn.send('{"t":"ping"}'); } catch (e) {}
    conn.ping();
  }, HEARTBEAT_MS);
  if (entry.hb.unref) entry.hb.unref();
});

fs.mkdirSync(DATA_DIR, { recursive: true });

/* 闲置房间回收：30 分钟没有任何人在线的房间直接丢弃（记录已在磁盘上） */
const SWEEP_MS = 10 * 60 * 1000;
const sweep = setInterval(() => {
  const now = Date.now();
  for (const [code, t] of Array.from(rooms)) {
    let live = false;
    for (const e of t.tokens.values()) if (e.connected) { live = true; break; }
    if (!live && now - (t.lastSeen || 0) > 30 * 60 * 1000) {
      // 房间没了，挂在它上面的连接也一并请走（否则客户端要干等到心跳超时）
      const set = streams.get(code);
      if (set) {
        for (const e of Array.from(set)) {
          try { e.conn.close(1001, 'room gone'); } catch (_) {}
        }
      }
      rooms.delete(code);
      streams.delete(code);
    }
  }
}, SWEEP_MS);
if (sweep.unref) sweep.unref();

/* 只有直接运行时才监听端口；被 require（测试）时由调用方决定 */
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const shownHost = HOST.includes(':') ? '[' + HOST + ']' : HOST;
    console.log('双升 · 在线多人服务端已启动');
    console.log('  监听:  http://' + shownHost + ':' + PORT);
    console.log('  数据:  ' + DATA_DIR);
    console.log('  (Ctrl+C 退出)');
  });
}

module.exports = {
  server, rooms, DATA_DIR, makeCode, AUSPICIOUS_CHARS, listRooms, roomSummary,
  // 玩家取名策略的字池（7 组 × 4 字 = 28 字 / 378 个二字文雅词），供测试与文档引用
  WENYA_GROUPS: Naming.WENYA_GROUPS,
  WENYA_CHARS: Naming.WENYA_CHARS,
  WENYA_WORDS: Naming.WENYA_WORDS,
  randomName: Naming.randomName,
  isWenyaName: Naming.isWenyaName
};
