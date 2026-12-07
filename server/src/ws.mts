// Minimal WebSocket server (RFC 6455): text frames, fragmentation, ping/pong, close. No dependencies.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 16 << 20;

export class WsConn extends EventEmitter {
  private buf: Buffer = Buffer.alloc(0);
  private frag: Buffer[] = [];
  private fragOp = 0;
  private alive = true;
  closed = false;
  private hb: NodeJS.Timeout;
  constructor(private sock: Duplex, heartbeatMs = 25000) {
    super();
    sock.on('data', d => this.onData(d as Buffer));
    sock.on('close', () => this.finish());
    sock.on('error', () => this.finish());
    this.hb = setInterval(() => {
      if (!this.alive) { this.sock.destroy(); return; }
      this.alive = false;
      this.frame(0x9, Buffer.alloc(0));
    }, heartbeatMs);
    this.hb.unref?.();
  }

  send(obj: any) { if (!this.closed) this.frame(0x1, Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8')); }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const r = Buffer.from(reason, 'utf8');
    const p = Buffer.alloc(2 + r.length);
    p.writeUInt16BE(code, 0); r.copy(p, 2);
    this.frame(0x8, p);
    this.sock.end();
    this.finish();
  }

  private finish() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.hb);
    this.emit('close');
  }

  private frame(op: number, payload: Buffer) {
    if (this.sock.destroyed) return;
    const n = payload.length;
    let head: Buffer;
    if (n < 126) { head = Buffer.alloc(2); head[1] = n; }
    else if (n < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(n, 2); }
    else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    head[0] = 0x80 | op;
    this.sock.write(Buffer.concat([head, payload]));
  }

  private onData(d: Buffer) {
    this.alive = true;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; const big = this.buf.readBigUInt64BE(2); if (big > BigInt(MAX_MESSAGE)) { this.sock.destroy(); return; } len = Number(big); off = 10; }
      if (!masked) { this.close(1002, 'unmasked client frame'); return; }
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);
      if (op === 0x8) { this.close(1000); return; }
      if (op === 0x9) { this.frame(0xa, payload); continue; }
      if (op === 0xa) continue;
      if (op === 0x1 || op === 0x2) { this.frag = [payload]; this.fragOp = op; }
      else if (op === 0x0) this.frag.push(payload);
      else continue;
      if (this.frag.reduce((a, b) => a + b.length, 0) > MAX_MESSAGE) { this.close(1009, 'message too large'); return; }
      if (fin) {
        const msg = Buffer.concat(this.frag);
        this.frag = [];
        if (this.fragOp === 0x1) this.emit('message', msg.toString('utf8'));
      }
    }
  }
}

/** Protocol handshake; returns the connection or null (a 400 response has been sent). */
export function acceptWebSocket(req: IncomingMessage, sock: Duplex): WsConn | null {
  const key = req.headers['sec-websocket-key'];
  if (typeof key !== 'string' || (req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    sock.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  return new WsConn(sock);
}
