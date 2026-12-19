/* ============================================================
 * 双升扑克 · 零依赖 WebSocket 服务端（RFC 6455 最小子集）
 *
 * 只用 Node 内置的 crypto —— 不引入 ws / socket.io 等任何 npm 包，
 * 与本站「零构建、零运行时依赖」的约定保持一致。
 *
 * 支持：握手（Sec-WebSocket-Accept）、文本帧（含分片）、客户端掩码解码、
 *       ping / pong、close、126 / 127 三种长度编码、消息大小上限。
 * 不支持：permessage-deflate 等扩展 —— 握手回包里**不带**扩展头，
 *         浏览器据此自动降级为不压缩帧，无需我们实现。
 *
 * 用法：
 *   const ws = require('./js/ws.js');
 *   server.on('upgrade', (req, socket, head) => {
 *     const conn = ws.upgrade(req, socket, head, { onMessage, onPong, onClose });
 *     if (conn) conn.send('hello');
 *   });
 * ============================================================
 */
'use strict';

const crypto = require('crypto');

/* RFC 6455 固定 GUID */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BIN = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

/* 单条消息上限：本应用最大快照约 11 KB，1 MB 已经非常宽裕 */
const MAX_MESSAGE = 1024 * 1024;

const STATUS_TEXT = {
  400: 'Bad Request',
  401: 'Unauthorized',
  404: 'Not Found',
  405: 'Method Not Allowed',
  426: 'Upgrade Required',
  500: 'Internal Server Error'
};

/** 握手应答键：base64( sha1( key + GUID ) ) */
function acceptKey(key) {
  return crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
}

/**
 * 服务端 → 客户端帧（**不带掩码**，这是服务端帧的强制要求）
 * @param {string|Buffer} payload
 * @param {number} opcode
 */
function encode(payload, opcode) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload == null ? '' : String(payload), 'utf8');
  const len = body.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | (opcode & 0x0f);   // FIN = 1
  return Buffer.concat([header, body]);
}

/** 升级失败时回一段普通 HTTP（浏览器 WebSocket 只会拿到 error/close） */
function fail(socket, status, message) {
  const body = JSON.stringify({ error: message });
  try {
    socket.write(
      'HTTP/1.1 ' + status + ' ' + (STATUS_TEXT[status] || 'Error') + '\r\n' +
      'Content-Type: application/json; charset=utf-8\r\n' +
      'Content-Length: ' + Buffer.byteLength(body) + '\r\n' +
      'Connection: close\r\n\r\n' + body
    );
  } catch (e) { /* 对端已经走了 */ }
  try { socket.destroy(); } catch (e) {}
  return null;
}

/* ------------------------------------------------------------------
 * Conn：一条已握手的 WebSocket 连接
 * ------------------------------------------------------------------ */
function Conn(socket, handlers) {
  this.socket = socket;
  this._h = handlers || {};
  this._buf = Buffer.alloc(0);
  this._frag = null;         // 分片消息累积
  this._dead = false;

  socket.on('data', (c) => this._onData(c));
  socket.on('close', () => this.destroy());
  socket.on('end', () => this.destroy());
  socket.on('error', () => this.destroy());
}

/**
 * 派发一个回调。name 必须**就是 handlers 对象的键名**
 * （'onMessage' / 'onPong' / 'onClose'），不是裸的事件名 —— 写成 'message'
 * 会静默查不到函数，回调永远不触发（这个坑真的踩过一次）。
 */
Conn.prototype._emit = function (name, arg) {
  const fn = this._h[name];
  if (fn) { try { fn(arg); } catch (e) { /* 回调里的错不能拖垮连接 */ } }
};

Conn.prototype._write = function (buf) {
  if (this._dead) return false;
  try { return this.socket.write(buf); } catch (e) { this.destroy(); return false; }
};

/** 发一条文本帧 */
Conn.prototype.send = function (str) {
  return this._write(encode(str, OP_TEXT));
};

/** 心跳 ping（浏览器会自动回 pong，JS 层看不到也无需看到） */
Conn.prototype.ping = function () {
  return this._write(encode('', OP_PING));
};

/** 主动关闭：先发 close 帧再断 TCP */
Conn.prototype.close = function (code, reason) {
  if (this._dead) return;
  const payload = Buffer.alloc(2 + Buffer.byteLength(reason || ''));
  payload.writeUInt16BE(code || 1000, 0);
  if (reason) payload.write(reason, 2, 'utf8');
  this._write(encode(payload, OP_CLOSE));
  this.destroy();
};

Conn.prototype.destroy = function () {
  if (this._dead) return;
  this._dead = true;
  try { this.socket.destroy(); } catch (e) {}
  this._emit('onClose');
};

Conn.prototype.isAlive = function () { return !this._dead; };

/* ---- 帧解析（增量：半包、粘包、分片都要能吃下） ---- */
Conn.prototype._onData = function (chunk) {
  if (this._dead) return;
  this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : chunk;

  for (;;) {
    const b = this._buf;
    if (b.length < 2) return;

    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;

    if (len === 126) {
      if (b.length < 4) return;
      len = b.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (b.length < 10) return;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(MAX_MESSAGE)) return this.destroy();   // 超大帧直接断
      len = Number(big);
      off = 10;
    }
    if (len > MAX_MESSAGE) return this.destroy();

    let mask = null;
    if (masked) {
      if (b.length < off + 4) return;
      mask = b.subarray(off, off + 4);
      off += 4;
    }
    if (b.length < off + len) return;        // 半包，等下一批

    let payload = b.subarray(off, off + len);
    if (mask) {
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
      payload = out;
    }
    this._buf = b.subarray(off + len);
    this._frame(fin, opcode, payload);
    if (this._dead) return;
  }
};

Conn.prototype._frame = function (fin, opcode, payload) {
  switch (opcode) {
    case OP_PING:
      this._write(encode(payload, OP_PONG));          // 必须原样回带 payload
      return;

    case OP_PONG:
      this._emit('onPong');
      return;

    case OP_CLOSE:
      this._write(encode(payload, OP_CLOSE));         // 回一声再断
      this.destroy();
      return;

    case OP_TEXT:
    case OP_BIN: {
      const data = this._frag ? Buffer.concat([this._frag, payload]) : payload;
      if (fin) {
        this._frag = null;
        if (opcode === OP_TEXT) this._emit('onMessage', data.toString('utf8'));
      } else {
        this._frag = data;
      }
      return;
    }

    case OP_CONT: {
      if (!this._frag) return this.destroy();         // 没有起始分片 → 协议错误
      const data = Buffer.concat([this._frag, payload]);
      if (fin) { this._frag = null; this._emit('onMessage', data.toString('utf8')); }
      else this._frag = data;
      return;
    }

    default:
      this.destroy();                                 // 未知 opcode
  }
};

/* ------------------------------------------------------------------
 * upgrade：把一次 HTTP Upgrade 变成 Conn
 * @param {http.IncomingMessage} req
 * @param {net.Socket} socket
 * @param {Buffer} head  upgrade 前已经读到的字节
 * @param {{onMessage?:Function, onPong?:Function, onClose?:Function}} handlers
 * @returns {Conn|null} 失败时已回过状态码并销毁 socket，返回 null
 * ------------------------------------------------------------------ */
function upgrade(req, socket, head, handlers) {
  if (req.method !== 'GET') return fail(socket, 405, 'method not allowed');

  const upg = String(req.headers.upgrade || '').toLowerCase();
  const conn = String(req.headers.connection || '').toLowerCase();
  const key = req.headers['sec-websocket-key'];
  const ver = String(req.headers['sec-websocket-version'] || '');
  if (upg !== 'websocket' || conn.indexOf('upgrade') < 0 || !key || ver !== '13') {
    return fail(socket, 400, 'bad websocket upgrade');
  }

  try {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + acceptKey(key) + '\r\n\r\n'
    );
    socket.setNoDelay(true);
  } catch (e) {
    return fail(socket, 500, 'upgrade failed');
  }

  const c = new Conn(socket, handlers);
  if (head && head.length) c._onData(head);
  return c;
}

module.exports = { upgrade, fail, encode, acceptKey, MAX_MESSAGE };
