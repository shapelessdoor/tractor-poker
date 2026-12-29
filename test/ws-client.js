/* 测试用最小 WebSocket 客户端（零依赖，兼容 Node 20；Node 20 无全局 WebSocket）
 *
 * 仅实现项目测试所需 RFC 6455 子集：
 *   - 握手、文本帧发送（客户端掩码）、服务端帧解析（含 126/127 长度与分片）
 *   - 自动回 pong / close；支持 onopen/onmessage/onclose/onerror 与 addEventListener
 * 不用于生产浏览器/服务端，只供 test/server.js 与 Node 20 下的 test/online.js 使用。
 */
'use strict';

const net = require('net');
const crypto = require('crypto');

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

class TestWebSocket {
  constructor(url) {
    this.url = String(url);
    this.readyState = CONNECTING;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    this._listeners = { open: [], message: [], close: [], error: [] };
    this._buffer = Buffer.alloc(0);
    this._handshakeDone = false;
    this._fragOpcode = 0;
    this._fragChunks = [];
    this._closeEmitted = false;
    this._closeCode = 1006;

    let u;
    try {
      u = new URL(this.url);
    } catch (e) {
      setImmediate(() => { this._emit('error', {}); this._emitClose(1006); });
      return;
    }
    const host = u.hostname || '127.0.0.1';
    const port = Number(u.port || 80);
    const path = (u.pathname || '/') + (u.search || '');
    this._socket = net.connect({ host, port });
    this._socket.setNoDelay(true);
    this._socket.on('connect', () => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = 'GET ' + path + ' HTTP/1.1\r\n' +
        'Host: ' + u.host + '\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + key + '\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n';
      try { this._socket.write(req); } catch (e) { this._fail(1006); }
    });
    this._socket.on('data', (chunk) => this._onData(chunk));
    this._socket.on('error', () => {
      this._emit('error', {});
      this._fail(1006);
    });
    this._socket.on('close', () => {
      if (!this._closeEmitted) this._emitClose(this._closeCode);
    });
  }

  addEventListener(type, fn) {
    if (typeof fn !== 'function') return;
    if (!this._listeners[type]) this._listeners[type] = [];
    this._listeners[type].push(fn);
  }

  removeEventListener(type, fn) {
    const list = this._listeners[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }

  _emit(type, ev) {
    const prop = this['on' + type];
    if (typeof prop === 'function') {
      try { prop.call(this, ev); } catch (e) { console.error('[test-ws] handler error:', e); }
    }
    const list = (this._listeners[type] || []).slice();
    for (const fn of list) {
      try { fn.call(this, ev); } catch (e) { console.error('[test-ws] listener error:', e); }
    }
  }

  _emitClose(code) {
    if (this._closeEmitted) return;
    this._closeEmitted = true;
    this.readyState = CLOSED;
    this._closeCode = code;
    this._emit('close', { code });
  }

  _fail(code) {
    this._closeCode = code;
    try { if (this._socket) this._socket.destroy(); } catch (e) {}
    this._emitClose(code);
  }

  _onData(chunk) {
    this._buffer = Buffer.concat([this._buffer, chunk]);
    if (!this._handshakeDone) {
      const idx = this._buffer.indexOf('\r\n\r\n');
      if (idx < 0) return;
      const head = this._buffer.slice(0, idx).toString('latin1');
      this._buffer = this._buffer.slice(idx + 4);
      if (!/^HTTP\/1\.[01] 101\b/.test(head)) {
        this._emit('error', {});
        this._fail(1006);
        return;
      }
      this._handshakeDone = true;
      this.readyState = OPEN;
      this._emit('open', {});
    }
    this._parseFrames();
  }

  _parseFrames() {
    for (;;) {
      const buf = this._buffer;
      if (buf.length < 2) return;
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = !!(b0 & 0x80);
      const opcode = b0 & 0x0f;
      const masked = !!(b1 & 0x80);
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
          this._fail(1009);
          return;
        }
        len = Number(big);
        offset = 10;
      }
      let maskKey = null;
      if (masked) {
        if (buf.length < offset + 4) return;
        maskKey = buf.slice(offset, offset + 4);
        offset += 4;
      }
      if (buf.length < offset + len) return;
      let payload = buf.slice(offset, offset + len);
      this._buffer = buf.slice(offset + len);
      if (masked) {
        const copy = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) copy[i] = payload[i] ^ maskKey[i & 3];
        payload = copy;
      }

      if (opcode === 0x8) { // close
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        this.readyState = CLOSING;
        try { this._socket.end(); } catch (e) {}
        this._emitClose(code);
        try { this._socket.destroy(); } catch (e) {}
        return;
      }
      if (opcode === 0x9) { // ping → pong
        this._sendFrame(0xA, payload);
        continue;
      }
      if (opcode === 0xA) continue; // pong

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (opcode === 0x1) this._emit('message', { data: payload.toString('utf8') });
        } else {
          this._fragOpcode = opcode;
          this._fragChunks = [payload];
        }
      } else if (opcode === 0x0) {
        this._fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this._fragChunks);
          const op = this._fragOpcode;
          this._fragChunks = [];
          this._fragOpcode = 0;
          if (op === 0x1) this._emit('message', { data: full.toString('utf8') });
        }
      }
    }
  }

  _sendFrame(opcode, payload) {
    if (!this._socket || this._socket.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[1] = 0x80 | len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | opcode;
    const mask = crypto.randomBytes(4);
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
    try { this._socket.write(Buffer.concat([header, mask, masked])); } catch (e) {}
  }

  send(data) {
    if (this.readyState !== OPEN) return;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    this._sendFrame(0x1, payload);
  }

  close(code) {
    if (this.readyState === CLOSED || this.readyState === CLOSING) return;
    this.readyState = CLOSING;
    this._closeCode = code || 1000;
    const payload = Buffer.alloc(2);
    payload.writeUInt16BE(code || 1000, 0);
    this._sendFrame(0x8, payload);
    try { this._socket.end(); } catch (e) {}
    const t = setTimeout(() => {
      try { if (this._socket) this._socket.destroy(); } catch (e) {}
    }, 30);
    if (t.unref) t.unref();
  }
}

TestWebSocket.CONNECTING = CONNECTING;
TestWebSocket.OPEN = OPEN;
TestWebSocket.CLOSING = CLOSING;
TestWebSocket.CLOSED = CLOSED;

module.exports = TestWebSocket;
