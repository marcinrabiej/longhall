// Connection to the agent of one machine: JSON-RPC 2.0 (one message per line) over a unix socket (local)
// or through `ssh <args> node <agent.mjs> connect` (ssh). Ping, call timeouts, reconnect with growing backoff.
import { connect, Socket } from 'node:net';
import { spawn, ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, statSync, watch, FSWatcher } from 'node:fs';
import { dirname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { LineBuffer } from './lines.mjs';
import { MachineDef, expandHome } from './config.mjs';

export type ConnStatus = 'connecting' | 'online' | 'offline';

export class AgentError extends Error {
  constructor(public code: number, message: string, public data?: any) { super(message); }
}

export interface ConnOpts { pingMs?: number; pingTimeoutMs?: number; pingMisses?: number; callTimeoutMs?: number; reconnectMinMs?: number; reconnectMaxMs?: number; knownHostsFile?: string }

/** Quoting for the remote shell (ssh passes the command as text). */
export const shq = (s: string) => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

interface Pending { resolve: (v: any) => void; reject: (e: any) => void; timer: NodeJS.Timeout; method: string; cid?: string }

/** 0.16.12: a write call cut off by a broken connection, waiting for its result from the agent after the reconnect. */
interface Parked { resolve: (v: any) => void; reject: (e: any) => void; method: string; until: number }

/** A broken connection during a write call whose outcome could not be learned (the agent may have carried it out). */
export const UNCERTAIN = -32097;
/** How long a cut-off write call waits for the connection to come back and for its result. */
export const PARK_MS = 60_000;

/**
 * Events: 'status' (status, error), 'online' (info), 'notification' (method, params).
 */
export class AgentConnection extends EventEmitter {
  status: ConnStatus = 'offline';
  lastError: string | null = null;
  info: any = null;
  since = Date.now();
  private sock: Socket | null = null;
  private child: ChildProcess | null = null;
  private write: ((s: string) => void) | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private stopped = true;
  private retryMs: number;
  private retryTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private gen = 0;
  /** 0.16.12: last time anything came from the agent (any line counts as a sign of life for the ping) */
  private lastRx = 0;
  private pingMisses = 0;
  private parked = new Map<string, Parked>();
  private parkTimer: NodeJS.Timeout | null = null;
  /** 0.18.5 (local socket): the socket file connected to (inode) and a watch on its directory */
  private sockIno: number | null = null;
  private dirWatch: FSWatcher | null = null;
  opts: Required<Omit<ConnOpts, 'knownHostsFile'>>;
  knownHosts: string | null;

  constructor(public def: MachineDef, opts: ConnOpts = {}) {
    super();
    const { knownHostsFile, ...rest } = opts;
    this.knownHosts = knownHostsFile || null;
    this.opts = { pingMs: 15000, pingTimeoutMs: 10000, pingMisses: 3, callTimeoutMs: 30000, reconnectMinMs: 1000, reconnectMaxMs: 15000, ...rest };
    this.retryMs = this.opts.reconnectMinMs;
  }

  start() { if (!this.stopped) return; this.stopped = false; this.watchSocket(); this.connect(); }
  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.dirWatch?.close(); this.dirWatch = null;
    this.teardown('stopped');
  }

  /**
   * 0.18.5: a machine behind an ssh tunnel (local socket made by `ssh -R`) reconnects with a new socket file. Its
   * directory is watched: a new socket while offline is tried at once (no waiting for the backoff), and a socket
   * replaced while online drops the old connection at once (it led to the dead ssh session; before, two missed pings
   * took 25-40 s to notice).
   */
  private watchSocket() {
    if (this.def.type === 'ssh' || !this.def.socket || this.dirWatch) return;
    const path = this.def.socket, name = basename(path);
    try {
      this.dirWatch = watch(dirname(path), (_ev, f) => { if (!f || String(f) === name) this.socketChanged(); });
      this.dirWatch.on('error', () => { this.dirWatch?.close(); this.dirWatch = null; });
      this.dirWatch.unref?.();
    } catch { this.dirWatch = null; /* no directory yet: the backoff and the ping check still work */ }
  }

  private socketIno(): number | null { try { return statSync(this.def.socket!).ino; } catch { return null; } }

  private socketChanged() {
    if (this.stopped) return;
    const ino = this.socketIno();
    if (this.status === 'offline') { if (ino !== null) this.kick(); return; }
    if (this.status === 'online' && this.sockIno !== null && ino !== this.sockIno) {
      this.closed(ino === null ? 'the socket was removed (tunnel reconnecting)' : 'the socket was replaced (tunnel reconnected)');
      if (ino !== null) this.kick();
    }
  }

  private setStatus(s: ConnStatus, err?: string | null) {
    if (err !== undefined) this.lastError = err;
    if (this.status === s) return;
    this.status = s;
    this.since = Date.now();
    this.emit('status', s, this.lastError);
  }

  private connect() {
    if (this.stopped) return;
    const gen = ++this.gen;
    this.setStatus('connecting');
    const lb = new LineBuffer();
    const onData = (d: Buffer) => { if (gen === this.gen) { this.lastRx = Date.now(); for (const l of lb.push(d)) this.onLine(l); } };
    const onClose = (why: string) => { if (gen === this.gen) this.closed(why); };
    try {
      if (this.def.type === 'ssh') {
        const args = (this.def.ssh || []).map(expandHome);
        const agent = this.def.agentPath || '~/.local/share/longhall/agent.mjs';
        const env = Object.entries(this.def.env || {}).map(([k, v]) => `${k}=${shq(v)} `).join('');
        const kh = this.knownHosts ? ['-o', `UserKnownHostsFile=${this.knownHosts} ~/.ssh/known_hosts`, '-o', 'StrictHostKeyChecking=accept-new'] : [];
        const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', ...kh, ...args, `${env}${this.def.node || 'node'} ${agent} connect`], { stdio: ['pipe', 'pipe', 'pipe'] });
        this.child = child;
        let stderr = '';
        child.stderr!.on('data', d => { stderr = (stderr + d).slice(-2000); });
        child.stdout!.on('data', onData);
        child.stdin!.on('error', () => {});
        child.on('error', e => onClose(`ssh: ${e.message}`));
        child.on('close', code => onClose(`ssh exited (${code})${stderr.trim() ? ': ' + stderr.trim().split('\n').pop() : ''}`));
        this.write = s => { if (!child.stdin!.destroyed) child.stdin!.write(s); };
        this.handshake(gen);
      } else {
        const path = this.def.socket!;
        if (!existsSync(path)) { onClose(`no socket ${path}`); return; }
        this.sockIno = this.socketIno();
        const sock = connect(path);
        this.sock = sock;
        sock.on('connect', () => this.handshake(gen));
        sock.on('data', onData);
        sock.on('error', (e: any) => onClose(`socket: ${e.code || e.message}`));
        sock.on('close', () => onClose('connection closed'));
        this.write = s => { if (!sock.destroyed) sock.write(s); };
      }
    } catch (e: any) { onClose(String(e?.message || e)); }
  }

  private async handshake(gen: number) {
    try {
      const info = await this.call('machine.info', {}, 20000);
      if (gen !== this.gen) return;
      this.info = info;
      this.retryMs = this.opts.reconnectMinMs;
      this.setStatus('online', null);
      this.emit('online', info);
      this.pingMisses = 0;
      this.pingTimer = setInterval(() => this.ping(gen), this.opts.pingMs);
      this.pingTimer.unref?.();
      if (this.parked.size) void this.collectParked(gen);
    } catch (e: any) {
      if (gen === this.gen) this.closed(`no answer from the agent: ${e.message}`);
    }
  }

  /**
   * 0.16.12: one missed ping no longer breaks the connection (a busy agent or a stalled tunnel for a few seconds cut
   * off every call in flight): it breaks after misses in a row with nothing else from the agent meanwhile.
   * 0.29.8: three misses, not two (about 40 s of silence with the default timing). A link that loses packets stalls
   * for 20-30 s and then carries on; closing the connection then failed every call in flight and showed the machine
   * offline although nothing was down. A connection that really ended closes its socket and is noticed at once.
   */
  private async ping(gen: number) {
    // 0.18.5: no directory watch (or a missed event): the socket file is compared on every ping too
    if (this.def.type !== 'ssh' && this.sockIno !== null && this.socketIno() !== this.sockIno) { this.socketChanged(); return; }
    const t0 = Date.now();
    try { await this.call('ping', {}, this.opts.pingTimeoutMs); if (gen === this.gen) this.pingMisses = 0; }
    catch (e: any) {
      if (gen !== this.gen || this.status !== 'online') return;
      if (this.lastRx >= t0) return; // the agent answered something else meanwhile - alive
      if (++this.pingMisses >= this.opts.pingMisses) this.closed(`ping: ${e.message} (${this.pingMisses} times in a row)`);
    }
  }

  /** After a reconnect: the results of the write calls the broken connection cut off (rpc.results of the agent). */
  private async collectParked(gen: number) {
    while (this.parked.size && gen === this.gen && this.status === 'online') {
      const cids = [...this.parked.keys()];
      let res: any = null;
      if ((this.info?.features || []).includes('call-results')) {
        try { res = await this.call('rpc.results', { cids }, 10_000); } catch { res = null; }
      }
      if (gen !== this.gen) return;
      const out = res?.results || {};
      for (const cid of cids) {
        const p = this.parked.get(cid);
        if (!p) continue;
        const r = out[cid];
        if (r?.state === 'done') {
          this.parked.delete(cid);
          if (r.error) p.reject(new AgentError(r.error.code, r.error.message, r.error.data));
          else p.resolve(r.result);
        } else if (!r) {
          // the agent does not know the call (it never arrived, or the agent restarted)
          this.parked.delete(cid);
          p.reject(uncertain(this.def.name, p.method, 'the agent has no record of it'));
        }
        // running: stays parked, asked again
      }
      if (this.parked.size) await new Promise(r => setTimeout(r, 2000));
    }
  }

  private expireParked() {
    const now = Date.now();
    for (const [cid, p] of this.parked) if (p.until <= now) { this.parked.delete(cid); p.reject(uncertain(this.def.name, p.method, 'the connection did not come back in time')); }
    if (this.parkTimer) { clearTimeout(this.parkTimer); this.parkTimer = null; }
    if (this.parked.size) { this.parkTimer = setTimeout(() => this.expireParked(), Math.max(500, Math.min(...[...this.parked.values()].map(p => p.until)) - now)); this.parkTimer.unref?.(); }
  }

  private teardown(why: string) {
    this.gen++;
    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      // 0.16.12: a write call may already be carried out by the agent - it waits for the reconnect and its result
      if (p.cid && why !== 'stopped') { this.parked.set(p.cid, { resolve: p.resolve, reject: p.reject, method: p.method, until: Date.now() + PARK_MS }); continue; }
      p.reject(new AgentError(-32099, `machine ${this.def.name} disconnected (${why})`));
    }
    this.pending.clear();
    if (this.parked.size) this.expireParked();
    if (why === 'stopped') for (const [cid, p] of this.parked) { this.parked.delete(cid); p.reject(uncertain(this.def.name, p.method, 'the hub stopped')); }
    this.sock?.destroy(); this.sock = null;
    if (this.child) { try { this.child.kill('SIGTERM'); } catch {} this.child = null; }
    this.write = null;
  }

  private closed(why: string) {
    this.teardown(why);
    this.setStatus('offline', why);
    if (this.stopped) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, this.retryMs);
    this.retryTimer.unref?.();
    this.retryMs = Math.min(this.opts.reconnectMaxMs, Math.round(this.retryMs * 1.7));
  }

  /** Immediate connection attempt (e.g. requested from the UI). */
  kick() { if (this.status === 'offline' && !this.stopped) { if (this.retryTimer) clearTimeout(this.retryTimer); this.retryTimer = null; this.retryMs = this.opts.reconnectMinMs; this.connect(); } }

  /**
   * 0.26.25 (owner, 7.12: the panel "disconnected" while the network was fine): bytes the agent sent, per method (answers)
   * and per notification, since the last takeTraffic(). Everything shares one ssh connection with the panel, so a few
   * MB of answers stall the panel's requests for seconds; the hub logs the top methods every 10 min.
   */
  private traffic = new Map<string, { n: number; bytes: number }>();
  private trafficFrom = Date.now();
  private count(key: string, bytes: number) {
    const t = this.traffic.get(key);
    if (t) { t.n++; t.bytes += bytes; } else this.traffic.set(key, { n: 1, bytes });
  }
  /** The counted traffic since the last call (the counters start again). */
  takeTraffic(now = Date.now()): { sinceMs: number; total: number; top: { key: string; n: number; bytes: number }[] } {
    const top = [...this.traffic.entries()].map(([key, v]) => ({ key, ...v })).sort((a, b) => b.bytes - a.bytes);
    const res = { sinceMs: now - this.trafficFrom, total: top.reduce((s, t) => s + t.bytes, 0), top };
    this.traffic = new Map(); this.trafficFrom = now;
    return res;
  }

  private onLine(line: string) {
    if (!line.trim()) return;
    let m: any;
    try { m = JSON.parse(line); } catch { return; }
    const bytes = Buffer.byteLength(line) + 1;
    if (m.id !== undefined && m.id !== null && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!;
      this.count(p.method, bytes);
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new AgentError(m.error.code, m.error.message, m.error.data));
      else p.resolve(m.result);
    } else if (typeof m.method === 'string') {
      this.count(`event ${m.method}`, bytes);
      this.emit('notification', m.method, m.params);
    }
  }

  /**
   * durable (0.16.12, write calls): the call carries an id the agent keeps its result under (`cid`, ignored by older
   * agents); if the connection breaks meanwhile, the result is asked for after the reconnect instead of an error.
   */
  call(method: string, params: any = {}, timeoutMs?: number, o: { durable?: boolean } = {}): Promise<any> {
    if (!this.write || (this.status !== 'online' && method !== 'machine.info')) {
      return Promise.reject(new AgentError(-32098, `machine ${this.def.name} is offline${this.lastError ? ` (${this.lastError})` : ''}`));
    }
    const id = ++this.seq;
    const t = timeoutMs ?? this.opts.callTimeoutMs;
    const cid = o.durable ? randomUUID() : undefined;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AgentError(-32008, `${method}: no answer from agent ${this.def.name} within ${Math.round(t / 1000)} s`));
      }, t);
      this.pending.set(id, { resolve, reject, timer, method, cid });
      this.write!(JSON.stringify(cid ? { jsonrpc: '2.0', id, method, params, cid } : { jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
}

function uncertain(machine: string, method: string, why: string) {
  return new AgentError(UNCERTAIN, `${method}: the outcome on ${machine} is unknown (${why}) - it may have been carried out; check before repeating it`, { uncertain: true, method });
}
