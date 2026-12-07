// Минимальный WebSocket-сервер (RFC 6455) без зависимостей: рукопожатие, кадры, ping/pong, закрытие.
// Только то, что нужно терминалу: текстовые (JSON) и двоичные сообщения до 1 МБ.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MSG = 1 << 20;

/** отказ на этапе рукопожатия — обычным HTTP-ответом */
export function rejectUpgrade(socket, status, text) {
  try { socket.end('HTTP/1.1 ' + status + ' ' + text + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); } catch { /* */ }
}

export function acceptUpgrade(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || req.headers['sec-websocket-version'] !== '13' || !/websocket/i.test(req.headers.upgrade || '')) { rejectUpgrade(socket, 400, 'Bad Request'); return null; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  return new WsConn(socket, head);
}

class WsConn extends EventEmitter {
  constructor(socket, head) {
    super();
    this.socket = socket;
    this.open = true;
    this.buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    this.frag = null; // { opcode, parts, size }
    this.alive = true;
    socket.on('data', (d) => { this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d; this.parse(); });
    // http.Server держит сокеты полуоткрытыми (allowHalfOpen) — клиент ушёл, значит закрываем и мы
    socket.on('end', () => this.terminate());
    socket.on('close', () => this.finish());
    socket.on('error', () => this.finish());
    // проверка живости: ping раз в 25 с, нет ответа — закрываем
    this.timer = setInterval(() => {
      if (!this.alive) return this.terminate();
      this.alive = false;
      this.frame(0x9, Buffer.alloc(0));
    }, 25000);
    this.timer.unref();
    if (this.buf.length) setImmediate(() => this.parse());
  }
  parse() {
    while (this.open) {
      const b = this.buf;
      if (b.length < 2) return;
      const fin = (b[0] & 0x80) !== 0, op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; const hi = b.readUInt32BE(2); len = b.readUInt32BE(6); if (hi) return this.close(1009, 'too big'); off = 10; }
      if (!masked) return this.close(1002, 'unmasked'); // клиент обязан маскировать
      if (len > MAX_MSG) return this.close(1009, 'too big');
      if (b.length < off + 4 + len) return;
      const mask = b.subarray(off, off + 4);
      const data = Buffer.from(b.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
      this.buf = b.subarray(off + 4 + len);
      this.alive = true;
      if (op === 0x8) { this.close(data.length >= 2 ? data.readUInt16BE(0) : 1000); return; }
      if (op === 0x9) { this.frame(0xa, data); continue; }
      if (op === 0xa) continue;
      if (op === 0x0) {
        if (!this.frag) return this.close(1002, 'bad continuation');
        this.frag.parts.push(data); this.frag.size += data.length;
        if (this.frag.size > MAX_MSG) return this.close(1009, 'too big');
        if (fin) { const f = this.frag; this.frag = null; this.deliver(f.opcode, Buffer.concat(f.parts)); }
        continue;
      }
      if (op === 0x1 || op === 0x2) {
        if (this.frag) return this.close(1002, 'interleaved');
        if (fin) this.deliver(op, data); else this.frag = { opcode: op, parts: [data], size: data.length };
        continue;
      }
      return this.close(1003, 'bad opcode');
    }
  }
  deliver(op, data) { this.emit('message', op === 0x1 ? data.toString('utf8') : data, op === 0x2); }
  frame(op, payload) {
    if (!this.open || this.socket.destroyed) return false;
    const n = payload.length;
    const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.alloc(10);
    if (n >= 65536) { head[0] = 0x80 | op; head[1] = 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(n, 6); }
    return this.socket.write(n ? Buffer.concat([head, payload]) : head);
  }
  /** строка → текстовый кадр, Buffer → двоичный; false — буфер сокета полон (стоит притормозить) */
  send(data) { return typeof data === 'string' ? this.frame(0x1, Buffer.from(data, 'utf8')) : this.frame(0x2, data); }
  json(o) { return this.send(JSON.stringify(o)); }
  get buffered() { return this.socket.writableLength; }
  close(code = 1000, reason = '') {
    if (!this.open) return;
    const r = Buffer.from(String(reason).slice(0, 100));
    const p = Buffer.alloc(2 + r.length); p.writeUInt16BE(code, 0); r.copy(p, 2);
    this.frame(0x8, p);
    this.open = false;
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.finish();
  }
  terminate() { this.open = false; this.socket.destroy(); this.finish(); }
  finish() {
    if (this.done) return;
    this.done = true; this.open = false;
    clearInterval(this.timer);
    this.emit('close');
  }
}
