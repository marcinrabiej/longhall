// A private, independent owner of the Codex stdio connection. Agent disconnects
// never stop the provider, drop its approvals, or replay a submitted command.
import { createServer, createConnection, type Socket, type Server } from 'node:net';
import { mkdirSync, chmodSync, writeFileSync, readFileSync, unlinkSync, openSync, closeSync, existsSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { AppServer, AppServerError, type AppServerOpts } from './appserver.mjs';
import { LineSplitter } from '../rpc.mjs';

type Frame = { method: string; params: any; order: number };
export interface RuntimeConfig { socketPath: string; provider: Omit<AppServerOpts, 'log'> }
/** Written by a detached runtime once it listens; lets a client tell a dead runtime's socket from a live owner's. */
export const runtimePidFile = (socketPath: string) => socketPath + '.pid';

/**
 * A refused or missing socket may be stale only when no live runtime owns it. The PID file names the owner; the
 * process must exist and run `codex-runtime` (a reused PID of another program does not count). Anything else is stale.
 */
export function liveRuntimeOwner(socketPath: string): number | null {
  let pid: number;
  try { pid = Number(JSON.parse(readFileSync(runtimePidFile(socketPath), 'utf8')).pid); } catch { return null; }
  if (!Number.isInteger(pid) || pid <= 1) return null;
  try { process.kill(pid, 0); } catch (e: any) { if (e.code !== 'EPERM') return null; }
  const ps = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 });
  if (ps.status !== 0) return null;
  return / codex-runtime( |$)/m.test(ps.stdout) ? pid : null;
}
export class CodexRuntime {
  generation = randomUUID();
  readonly provider: AppServer;
  private listener: Server | null = null;
  private owner: Socket | null = null;
  private attached = false;
  private eventOrder = 0;
  private peers = new Set<Socket>();
  private threads = new Map<string, { thread?: Frame; status?: Frame; turn?: Frame; settings?: Frame }>();
  private questions = new Map<string, { id: number | string; method: string; params: any; preview?: Frame }>();
  private items = new Map<string, Frame>();
  /** Threads loaded in the provider by this runtime (thread/start, thread/resume), until unsubscribed or closed. */
  private loaded = new Map<string, any>();
  constructor(readonly config: RuntimeConfig) {
    this.provider = new AppServer(config.provider);
    this.provider.on('notification', (method, params) => {
      const frame = { method, params, order: ++this.eventOrder };
      const id = params.threadId ?? params.thread?.id;
      if (id) {
        const t = this.threads.get(id) ?? {};
        if (method === 'thread/started') t.thread = frame;
        if (method === 'thread/status/changed') t.status = frame;
        if (method === 'thread/settings/updated') t.settings = frame;
        if (method === 'turn/started' || method === 'turn/completed') t.turn = frame;
        if (method === 'thread/closed') { this.threads.delete(id); this.loaded.delete(id); } else this.threads.set(id, t);
      }
      if (method === 'serverRequest/resolved') this.questions.delete(String(params.requestId));
      if ((method === 'item/started' || method === 'item/fileChange/patchUpdated') && params.item?.id) {
        this.items.set(params.item.id, frame);
        for (const q of this.questions.values()) if (q.params.itemId === params.item.id) q.preview = frame;
        if (this.items.size > 200) this.items.delete(this.items.keys().next().value!);
      }
      if (method === 'turn/completed') for (const [key, q] of this.questions) if ((q.params.threadId ?? q.params.conversationId) === id) this.questions.delete(key);
      this.publish({ kind: 'notification', method, params });
    });
    this.provider.on('request', (id, method, params) => {
      const q = { id, method, params, preview: this.items.get(params.itemId) }; this.questions.set(String(id), q);
      this.publish({ kind: 'request', ...q });
    });
    this.provider.on('exit', x => {
      this.threads.clear(); this.questions.clear(); this.items.clear(); this.loaded.clear(); this.generation = randomUUID();
      this.publish({ kind: 'providerExit', ...x });
    });
  }
  private publish(value: any) { if (this.attached) this.send(this.owner, value); }
  private send(s: Socket | null, value: any) { if (s && !s.destroyed) s.write(JSON.stringify(value) + '\n'); }
  async listen() {
    mkdirSync(dirname(this.config.socketPath), { recursive: true, mode: 0o700 });
    // Never unlink a live or merely slow socket. Recovery of a stale path is explicit.
    this.listener = createServer(s => {
      this.peers.add(s); const split = new LineSplitter();
      s.on('error', () => {});
      s.on('close', () => { this.peers.delete(s); if (this.owner === s) { this.owner = null; this.attached = false; } });
      s.on('data', bytes => { for (const line of split.push(bytes)) {
        let m: any; try { m = JSON.parse(line); } catch { s.destroy(); return; }
        void this.handle(s, m).catch(e => this.send(s, { kind: 'reply', id: m.id, error: { code: e.code ?? -32603, message: e.message } }));
      } });
    });
    await new Promise<void>((resolve, reject) => { this.listener!.once('error', reject); this.listener!.listen(this.config.socketPath, resolve); });
    chmodSync(this.config.socketPath, 0o600);
  }
  private async handle(s: Socket, m: any) {
    if (m.kind === 'attach') {
      if (this.owner && this.owner !== s && !this.owner.destroyed) throw new AppServerError(-32001, 'Another Longhall agent is connected to this runtime');
      this.owner = s; this.attached = false;
      const info = await this.provider.start();
      if (this.owner !== s || s.destroyed) return;
      const notifications: Frame[] = [];
      for (const t of this.threads.values()) for (const k of ['thread', 'settings', 'turn', 'status'] as const) if (t[k]) notifications.push(t[k]!);
      notifications.push(...this.items.values());
      for (const q of this.questions.values()) if (q.preview && !notifications.includes(q.preview)) notifications.push(q.preview);
      notifications.sort((a, b) => a.order - b.order);
      const loaded = [...this.loaded].map(([threadId, status]) => ({ threadId, status }));
      this.send(s, { kind: 'reply', id: m.id, result: { protocol: 1, generation: this.generation, runtimePid: process.pid, providerPid: this.provider.pid, info, notifications, requests: [...this.questions.values()], loaded } });
      this.attached = true;
      return;
    }
    if (this.owner !== s) throw new AppServerError(-32001, 'Attach to the runtime before sending commands');
    if (m.kind === 'rpc') {
      const result = await this.provider.request(m.method, m.params, m.timeoutMs);
      this.track(m.method, m.params, result);
      this.send(s, { kind: 'reply', id: m.id, result }); return;
    }
    if (m.kind === 'answer') {
      const q = this.questions.get(String(m.requestId));
      if (!q || m.generation !== this.generation) throw new AppServerError(-32001, 'Approval is no longer pending in this runtime');
      if (m.error) this.provider.respondError(q.id, m.error.code, m.error.message); else this.provider.respond(q.id, m.result);
      this.questions.delete(String(q.id)); this.send(s, { kind: 'reply', id: m.id, result: { ok: true } }); return;
    }
    throw new AppServerError(-32601, 'Unknown runtime message');
  }
  /**
   * Which threads the provider holds, from confirmed RPC results. A resumed thread emits no thread/started, so without
   * this a reattached agent would resume it again; an unsubscribed one must not look loaded from its old frames.
   */
  private track(method: string, params: any, result: any) {
    const id = method === 'thread/start' ? result?.thread?.id : params?.threadId;
    if (!id) return;
    if (method === 'thread/start' || method === 'thread/resume') this.loaded.set(id, result?.thread?.status ?? { type: 'idle' });
    if (method === 'thread/unsubscribe') {
      this.loaded.delete(id); this.threads.delete(id);
      for (const [key, frame] of this.items) if (frame.params?.threadId === id) this.items.delete(key);
    }
  }
  // Only used by an explicit runtime shutdown (or disposable tests), never by an agent disconnect.
  async close() {
    for (const s of this.peers) s.destroy();
    this.provider.stop();
    if (this.listener) await new Promise<void>(resolve => this.listener!.close(() => resolve()));
    this.listener = null;
  }
}

export interface PersistentOpts extends AppServerOpts { socketPath: string; runtimeEntry?: string }
export class PersistentAppServer extends AppServer {
  generation: string | null = null;
  runtimePid: number | null = null;
  private socket: Socket | null = null;
  private providerPid: number | null = null;
  private sequence = 0;
  private opening: Promise<any> | null = null;
  private snapshotApplied = false;
  private buffered: any[] = [];
  private waits = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void; timer: NodeJS.Timeout }>();
  constructor(readonly persistentOpts: PersistentOpts) { super(persistentOpts); }
  override get running() { return !!this.socket && !this.socket.destroyed && !!this.info; }
  override get pid() { return this.providerPid; }
  override start(): Promise<any> {
    if (this.running) return Promise.resolve(this.info);
    if (this.opening) return this.opening;
    const opening = this.open().finally(() => { if (this.opening === opening) this.opening = null; });
    this.opening = opening; return opening;
  }
  private async connect() {
    const s = createConnection(this.persistentOpts.socketPath);
    await new Promise<void>((resolve, reject) => { s.once('connect', resolve); s.once('error', reject); });
    this.socket = s; this.snapshotApplied = false; this.buffered = []; const split = new LineSplitter();
    s.on('error', () => {});
    s.on('close', () => { if (this.socket === s) this.disconnected(); });
    s.on('data', bytes => { if (this.socket !== s) return; for (const line of split.push(bytes)) {
      let m: any; try { m = JSON.parse(line); } catch { s.destroy(); return; }
      if (m.kind === 'reply') {
        const p = this.waits.get(m.id); if (!p) continue;
        this.waits.delete(m.id); clearTimeout(p.timer);
        if (m.error) p.reject(new AppServerError(m.error.code, m.error.message)); else p.resolve(m.result);
      } else if (!this.snapshotApplied) this.buffered.push(m);
      else this.event(m);
    } });
  }
  private event(m: any) {
    if (m.kind === 'notification') this.emit('notification', m.method, m.params);
    else if (m.kind === 'request') this.emit('request', m.id, m.method, m.params);
    else if (m.kind === 'providerExit') { this.info = null; this.emit('exit', m); this.stop(); }
  }
  private async open() {
    try { await this.connect(); }
    catch (e: any) {
      if (e.code !== 'ECONNREFUSED' && e.code !== 'ENOENT') throw e;
      // A refused socket is not proof that its owner is dead: a live runtime (PID file, process running
      // codex-runtime) is never replaced. A socket left by a runtime that died (crash, kill, reboot) is removed,
      // otherwise Codex would stay unavailable until someone deleted it by hand.
      const owner = liveRuntimeOwner(this.persistentOpts.socketPath);
      if (owner) throw new AppServerError(-32099, `Codex runtime (pid ${owner}) refused the connection; it is left running, check its log (${this.persistentOpts.socketPath}.log)`);
      if (!this.persistentOpts.runtimeEntry) throw e;
      const dir = dirname(this.persistentOpts.socketPath); mkdirSync(dir, { recursive: true, mode: 0o700 });
      const lock = this.persistentOpts.socketPath + '.spawn';
      if (!takeSpawnLock(lock)) throw new AppServerError(-32099, 'Another agent is starting the Codex runtime; retrying');
      let raced = false;
      try { await this.connect(); raced = true; } catch {}
      if (raced) { this.release(lock); return this.attach(); }
      if (existsSync(this.persistentOpts.socketPath)) {
        this.persistentOpts.log?.(`codex runtime: removing the socket of a runtime that is no longer running (${this.persistentOpts.socketPath})`);
        try { unlinkSync(this.persistentOpts.socketPath); } catch {}
      }
      try { unlinkSync(runtimePidFile(this.persistentOpts.socketPath)); } catch {}
      const configFile = this.persistentOpts.socketPath + '.' + randomUUID() + '.json';
      const { socketPath, runtimeEntry, log, ...provider } = this.persistentOpts;
      writeFileSync(configFile, JSON.stringify({ socketPath, provider }), { mode: 0o600 });
      const logFd = openSync(this.persistentOpts.socketPath + '.log', 'a', 0o600);
      let launchError: Error | undefined;
      try {
        const p = spawn(process.execPath, [runtimeEntry, 'codex-runtime', configFile], { detached: true, stdio: ['ignore', logFd, logFd] });
        p.once('error', e => { launchError = e; }); p.unref();
      } finally { closeSync(logFd); }
      const deadline = Date.now() + 10000;
      try {
        while (true) {
          if (launchError) throw launchError;
          try { await this.connect(); break; } catch (x) { if (Date.now() > deadline) throw x; await new Promise(r => setTimeout(r, 50)); }
        }
      } finally { try { unlinkSync(configFile); } catch {} this.release(lock); }
    }
    return this.attach();
  }
  private release(lock: string) { try { unlinkSync(lock); } catch {} }
  private async attach() {
    try {
      const snapshot = await this.command({ kind: 'attach' }, 35000);
      if (snapshot.protocol !== 1) throw new AppServerError(-32001, 'Unsupported Codex runtime protocol; the runtime was left running');
      this.generation = snapshot.generation; this.runtimePid = snapshot.runtimePid; this.providerPid = snapshot.providerPid; this.info = snapshot.info; this.startedAt = Date.now(); this.lastError = null;
      this.emit('snapshot', snapshot);
      this.snapshotApplied = true;
      const buffered = this.buffered; this.buffered = [];
      for (const event of buffered) this.event(event);
      if (!this.running) throw new AppServerError(-32099, 'Codex runtime disconnected while attaching');
      return this.info;
    } catch (e) { this.stop(); throw e; }
  }
  private command(frame: any, ms: number): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => { this.waits.delete(id); reject(new AppServerError(-32008, 'Codex runtime response timed out; command is not replayed')); }, ms); timer.unref?.();
      this.waits.set(id, { resolve, reject, timer });
      try { this.sendFrame({ ...frame, id }); } catch (e) { clearTimeout(timer); this.waits.delete(id); reject(e); }
    });
  }
  private sendFrame(frame: any) { if (!this.socket || this.socket.destroyed) throw new AppServerError(-32099, 'Codex runtime disconnected'); this.socket.write(JSON.stringify(frame) + '\n'); }
  override request<T = any>(method: string, params: any, timeoutMs = 60000): Promise<T> { return this.command({ kind: 'rpc', method, params, timeoutMs }, timeoutMs + 1000); }
  override async respond(id: string | number, result: any) { await this.command({ kind: 'answer', generation: this.generation, requestId: id, result }, 15000); }
  override respondError(id: string | number, code: number, message: string) { this.sendFrame({ kind: 'answer', generation: this.generation, requestId: id, error: { code, message } }); }
  private disconnected() {
    this.socket = null; this.info = null; this.snapshotApplied = false; this.buffered = [];
    for (const p of this.waits.values()) { clearTimeout(p.timer); p.reject(new AppServerError(-32099, 'Agent connection closed; command outcome may be uncertain, not replayed')); }
    this.waits.clear(); this.emit('disconnected');
  }
  override stop() { const s = this.socket; this.disconnected(); s?.destroy(); }
}

/** O_EXCL lock so two agents never spawn two runtimes; a lock left by a dead agent is taken over. */
function takeSpawnLock(lock: string): boolean {
  for (let i = 0; i < 2; i++) {
    try { const fd = openSync(lock, 'wx', 0o600); try { writeSync(fd, String(process.pid)); } finally { closeSync(fd); } return true; }
    catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      let holder = 0; try { holder = Number(readFileSync(lock, 'utf8')); } catch {}
      let alive = false; if (holder > 1) { try { process.kill(holder, 0); alive = true; } catch (x: any) { alive = x.code === 'EPERM'; } }
      if (alive && holder !== process.pid) return false;
      try { unlinkSync(lock); } catch {}
    }
  }
  return false;
}

export async function runCodexRuntime(configFile: string) {
  const config = JSON.parse(readFileSync(configFile, 'utf8')) as RuntimeConfig;
  const runtime = new CodexRuntime(config);
  await runtime.listen();
  const pidFile = runtimePidFile(config.socketPath);
  writeFileSync(pidFile, JSON.stringify({ pid: process.pid, generation: runtime.generation, startedAt: new Date().toISOString() }), { mode: 0o600 });
  console.error(`${new Date().toISOString()} codex runtime ${process.pid} listening on ${config.socketPath}`);
  // Explicit runtime shutdown only (SIGTERM/SIGINT to this PID). A hangup from a closed terminal is not one.
  process.on('SIGHUP', () => {});
  const close = () => { try { unlinkSync(pidFile); } catch {} void runtime.close().then(() => process.exit(0)); };
  process.on('SIGTERM', close); process.on('SIGINT', close);
}
