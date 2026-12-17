#!/usr/bin/env node
/* ============================================================
 * 双升扑克 · 在线多人服务端
 *
 * 零 npm 依赖：只用 Node 内置 http / fs / path / crypto / url。
 *   · 静态站点服务（就是原来的纯静态页面）
 *   · 服务端 → 客户端：Server-Sent Events 推送状态快照
 *   · 客户端 → 服务端：POST JSON 上报动作
 *   · 回顾持久化：每局结束写 data/<房间名>/round-NN.json
 *
 * 启动：  node server.js            （默认 8080 端口）
 *         PORT=3000 node server.js
 * ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const Table = require('./js/table.js');
const Naming = require('./js/naming.js');   // 玩家取名策略（二字文雅词）

const PORT = Number(process.env.PORT) || 8080;
const ROOT = __dirname;
const DATA_DIR = process.env.SS_DATA || path.join(ROOT, 'data');
const HEARTBEAT_MS = 25000;

function envInt(name, dflt) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 ? v : dflt;
}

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
const streams = new Map();   // code -> Set<{res, token}>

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
    trickDisplayMs: envInt('SS_TRICK_MS', undefined)
  });
  rooms.set(code, t);
  t.onStateChange(() => broadcast(code));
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
 * SSE 推送
 * ------------------------------------------------------------------ */
function broadcast(code) {
  const t = rooms.get(code);
  const set = streams.get(code);
  if (!t || !set) return;
  for (const s of set) {
    try {
      s.res.write('event: state\ndata: ' + JSON.stringify(t.snapshot(s.token)) + '\n\n');
    } catch (e) { /* 断开的连接由 close 事件清理 */ }
  }
}

function addStream(code, token, res) {
  if (!streams.has(code)) streams.set(code, new Set());
  streams.get(code).add({ res, token });
}

function removeStream(code, res) {
  const set = streams.get(code);
  if (!set) return;
  for (const s of Array.from(set)) if (s.res === res) set.delete(s);
  if (!set.size) streams.delete(code);
}

/* ------------------------------------------------------------------
 * 工具
 * ------------------------------------------------------------------ */
function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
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
    return sendJSON(res, 403, { error: 'forbidden' });
  }
  fs.readFile(abs, (err, buf) => {
    if (err) return sendJSON(res, 404, { error: 'not found: ' + rel });
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // 站点零构建、直接改文件即可生效 → 不缓存，免去「旧缓存」困扰
      'Cache-Control': 'no-store',
      'Content-Length': buf.length
    });
    res.end(buf);
  });
}

/* ------------------------------------------------------------------
 * API
 * ------------------------------------------------------------------ */
async function handleAPI(req, res, url) {
  const p = url.pathname;
  const q = url.searchParams;

  if (req.method === 'GET' && p === '/api/rooms') {
    return sendJSON(res, 200, { rooms: listRooms() });
  }

  if (req.method === 'POST' && p === '/api/room') {
    const body = await readBody(req);
    const t = getOrCreateRoom(null);
    const info = t.join(String(body.name == null ? '' : body.name).slice(0, 16));
    return sendJSON(res, 200, { code: t.code, token: info.token, seat: info.seat, spectator: info.spectator, phase: t.phase });
  }

  if (req.method === 'POST' && p === '/api/join') {
    const body = await readBody(req);
    const code = String(body.code || '').toUpperCase().trim();
    const t = rooms.get(code);
    if (!t) return sendJSON(res, 404, { error: '房间不存在：' + code });
    const info = t.join(String(body.name == null ? '' : body.name).slice(0, 16));
    return sendJSON(res, 200, { code, token: info.token, seat: info.seat, spectator: info.spectator, phase: t.phase });
  }

  if (req.method === 'GET' && p === '/api/stream') {
    const code = String(q.get('code') || '').toUpperCase();
    const token = String(q.get('token') || '');
    const t = rooms.get(code);
    if (!t) return sendJSON(res, 404, { error: '房间不存在' });
    if (!t.hasToken(token)) return sendJSON(res, 401, { error: '令牌无效' });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write('retry: 3000\n\n');
    res.write('event: hello\ndata: ' + JSON.stringify({ code, token }) + '\n\n');
    res.write('event: state\ndata: ' + JSON.stringify(t.snapshot(token)) + '\n\n');
    addStream(code, token, res);

    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, HEARTBEAT_MS);
    const onClose = () => {
      clearInterval(hb);
      removeStream(code, res);
      t.disconnect(token);
      broadcast(code);
    };
    req.on('close', onClose);
    res.on('close', onClose);
    return;
  }

  if (req.method === 'GET' && p === '/api/state') {
    // 主动拉一次「按我裁剪过的快照」：SSE 断了、房间刚被清掉、或者客户端
    // 压根没等到推送时用它兜底 —— 落座大厅靠它才能从「正在等待房间状态」里出来。
    const code = String(q.get('code') || '').toUpperCase();
    const token = String(q.get('token') || '');
    const t = rooms.get(code);
    if (!t) return sendJSON(res, 404, { error: '房间不存在：' + code });
    if (!t.hasToken(token)) return sendJSON(res, 401, { error: '令牌无效' });
    return sendJSON(res, 200, t.snapshot(token));
  }

  if (req.method === 'POST' && p === '/api/action') {
    const body = await readBody(req);
    const code = String(body.code || '').toUpperCase();
    const token = String(body.token || '');
    const t = rooms.get(code);
    if (!t) return sendJSON(res, 404, { error: '房间不存在' });
    if (!t.hasToken(token)) return sendJSON(res, 401, { error: '令牌无效' });
    let out;
    try { out = t.act(token, body.action || {}); }
    catch (e) { return sendJSON(res, 400, { error: String(e && e.message || e) }); }
    broadcast(code);
    return sendJSON(res, out && out.ok === false ? 409 : 200, out || { ok: true });
  }

  if (req.method === 'GET' && p === '/api/records') {
    const code = String(q.get('code') || '').toUpperCase();
    const t = rooms.get(code);
    if (!t) return sendJSON(res, 404, { error: '房间不存在' });
    return sendJSON(res, 200, { records: t.recordList() });
  }

  if (req.method === 'GET' && p === '/api/record') {
    const code = String(q.get('code') || '').toUpperCase();
    const n = Number(q.get('round'));
    const t = rooms.get(code);
    if (!t) return sendJSON(res, 404, { error: '房间不存在' });
    const rec = t.getRecord(n);
    if (!rec) return sendJSON(res, 404, { error: '没有这一局的记录' });
    return sendJSON(res, 200, { record: rec });
  }

  return sendJSON(res, 404, { error: 'unknown api ' + p });
}

/* ------------------------------------------------------------------
 * 启动
 * ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); }
  catch (e) { return sendJSON(res, 400, { error: 'bad url' }); }

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleAPI(req, res, url);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url.pathname);
    } else {
      sendJSON(res, 405, { error: 'method not allowed' });
    }
  } catch (e) {
    if (!res.headersSent) sendJSON(res, 500, { error: String(e && e.message || e) });
    else try { res.end(); } catch (_) {}
  }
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
      rooms.delete(code);
      streams.delete(code);
    }
  }
}, SWEEP_MS);
if (sweep.unref) sweep.unref();

/* 只有直接运行时才监听端口；被 require（测试）时由调用方决定 */
if (require.main === module) {
  server.listen(PORT, () => {
    console.log('双升 · 在线多人服务端已启动');
    console.log('  本机:  http://localhost:' + PORT);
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
