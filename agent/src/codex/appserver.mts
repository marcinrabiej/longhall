// JSON-RPC client for `codex app-server` over stdio: a dedicated app-server process owned by the agent (default),
// or `codex app-server proxy` to a shared app-server daemon (agent.json `codex.appServer: "proxy"`). One message per
// line. Server -> client requests (approvals) are emitted as 'request' and answered with respond().
import { spawn, ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { LineSplitter } from '../rpc.mjs';
import type { InitializeResponse } from './protocol.mjs';

export interface AppServerOpts {
  bin: string;
  /** ['app-server'] (dedicated) or ['app-server', 'proxy'] (shared daemon) */
  args: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  clientVersion: string;
  log?: (m: string) => void;
  requestTimeoutMs?: number;
}

export class AppServerError extends Error {
  constructor(public code: number, message: string, public data?: any) { super(message); }
}

export class AppServer extends EventEmitter {
  proc: ChildProcess | null = null;
  info: InitializeResponse | null = null;
  startedAt: number | null = null;
  lastError: string | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void; timer: NodeJS.Timeout; method: string }>();
  private starting: Promise<InitializeResponse> | null = null;
  private stderrTail = '';

  constructor(public opts: AppServerOpts) { super(); this.setMaxListeners(0); }

  get running() { return !!this.proc && this.proc.exitCode === null && !!this.info; }
  get pid() { return this.proc?.pid ?? null; }

  start(): Promise<InitializeResponse> {
    if (this.running) return Promise.resolve(this.info!);
    if (this.starting) return this.starting;
    const starting = (async () => {
      const env = { ...process.env, ...(this.opts.env || {}) };
      delete (env as any).CLAUDE_CODE_OAUTH_TOKEN;
      const p = spawn(this.opts.bin, this.opts.args, { stdio: ['pipe', 'pipe', 'pipe'], env, cwd: this.opts.cwd });
      this.proc = p;
      this.stderrTail = '';
      const sp = new LineSplitter();
      p.stdout!.on('data', d => { if (this.proc === p) for (const l of sp.push(d)) this.onLine(l); });
      p.stderr!.on('data', d => { if (this.proc === p) this.stderrTail = (this.stderrTail + String(d)).slice(-4000); });
      p.stdin!.on('error', () => {});
      const exited = new Promise<never>((_, rej) => {
        p.once('error', e => { const msg = `cannot start ${this.opts.bin}: ${e.message}`; this.retire(p, msg, null, null); rej(new AppServerError(-32099, msg)); });
        p.once('exit', (code, sig) => {
          // 0.16.1: a process stopped earlier may exit after a new one started - its exit must not reject the new
          // process's requests (initialize) or mark the threads unloaded
          if (this.proc !== p) { rej(new AppServerError(-32099, 'previous app-server exited')); return; }
          const msg = `app-server exited (${sig || code})${this.stderrTail ? `: ${this.stderrTail.trim().split('\n').slice(-3).join(' | ')}` : ''}`;
          this.retire(p, msg, code, sig);
          rej(new AppServerError(-32099, msg));
        });
      });
      exited.catch(() => {});
      const init = this.request('initialize', { clientInfo: { name: 'longhall', title: 'Longhall', version: this.opts.clientVersion }, capabilities: { experimentalApi: true, requestAttestation: false } }, 30000);
      const info = await Promise.race([init, exited]);
      if (this.proc !== p) throw new AppServerError(-32099, 'app-server replaced during initialization');
      this.notify('initialized', undefined);
      this.info = info;
      this.startedAt = Date.now();
      this.lastError = null;
      this.opts.log?.(`codex app-server started (pid ${p.pid}, ${this.opts.args.join(' ')})`);
      return info;
    })().finally(() => { if (this.starting === starting) this.starting = null; });
    this.starting = starting;
    return starting;
  }

  private write(msg: any) {
    if (!this.proc || this.proc.exitCode !== null) throw new AppServerError(-32099, 'app-server is not running');
    this.proc.stdin!.write(JSON.stringify(msg) + '\n');
  }

  request<T = any>(method: string, params: any, timeoutMs?: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new AppServerError(-32008, `codex app-server: ${method} timed out`)); }, timeoutMs ?? this.opts.requestTimeoutMs ?? 60000);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.write({ jsonrpc: '2.0', id, method, params }); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  notify(method: string, params: any) { try { this.write(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }); } catch {} }

  /** Answer to a server -> client request. */
  respond(id: number | string, result: any) { this.write({ jsonrpc: '2.0', id, result }); }
  respondError(id: number | string, code: number, message: string) { this.write({ jsonrpc: '2.0', id, error: { code, message } }); }

  private onLine(line: string) {
    if (!line.trim()) return;
    let m: any;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id !== undefined && m.id !== null && m.method === undefined) {
      const w = this.pending.get(Number(m.id));
      if (!w) return;
      clearTimeout(w.timer);
      this.pending.delete(Number(m.id));
      if (m.error) w.reject(new AppServerError(Number(m.error.code) || -32603, `codex app-server: ${m.error.message || 'error'}`, m.error.data));
      else w.resolve(m.result);
      return;
    }
    if (typeof m.method === 'string' && m.id !== undefined && m.id !== null) { this.emit('request', m.id, m.method, m.params || {}); return; }
    if (typeof m.method === 'string') this.emit('notification', m.method, m.params || {});
  }

  /** Retire synchronously: loaded threads and pending RPCs belong to this process.
   * Its eventual exit or buffered stdout must never affect a replacement process. */
  private retire(p: ChildProcess, message: string, code: number | null, signal: NodeJS.Signals | null) {
    if (this.proc !== p) return;
    this.proc = null;
    this.info = null;
    this.starting = null;
    this.lastError = message;
    for (const [, w] of this.pending) { clearTimeout(w.timer); w.reject(new AppServerError(-32099, message)); }
    this.pending.clear();
    this.emit('exit', { code, signal, message });
  }

  stop() {
    const p = this.proc;
    if (!p) return;
    this.retire(p, 'app-server stopped by Longhall', null, 'SIGTERM');
    if (p.exitCode === null) { try { p.stdin?.end(); } catch {} p.kill('SIGTERM'); setTimeout(() => { if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL'); }, 3000).unref?.(); }
  }
}
