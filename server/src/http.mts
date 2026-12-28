// HTTP + WebSocket: login (one-time link -> cookie), REST API, one WebSocket with notifications, panel files.
import { createServer, IncomingMessage, ServerResponse, Server } from 'node:http';
import { readFileSync, existsSync, statSync, appendFileSync, createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { join, normalize, extname, dirname } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { AGY_PANEL_DECISION, DISPATCHER_DEFAULT_MODES, DISPATCHER_SETTINGS_KEY, DISPLAY_SETTINGS_KEY, NAME_STYLES, RECENT_MIN, RECENT_LIMIT, isRecentCount, Hub, HttpError, agentErrorToHttp } from './hub.mjs';
import type { Db } from './db.mjs';
import type { ServerConfig } from './config.mjs';
import { acceptWebSocket, WsConn } from './ws.mjs';
import { UsageService } from './usagesvc.mjs';
import { OrderService } from './ordersvc.mjs';
import { LimitsService } from './limits.mjs';
import { PROVIDERS } from '../../agent/src/limits/model.mjs';
import { Notifier, stalePermissions, waitingFormNotices } from './notify.mjs';
import { readingAfterStop, resolveLimitStop, limitsOfAccount } from './limitstop.mjs';
import { LimitResume } from './limitresume.mjs';
import { RoutineService } from './routinesvc.mjs';
import { routineForService } from './routines.mjs';
import { MachineService } from './machinesvc.mjs';
import { Bootstrapper } from './bootstrap.mjs';
import { createHash } from 'node:crypto';
import { gzipSync, gzip } from 'node:zlib';
import { normalizeCreatedBy } from './orders.mjs';
import { systemTimeZone, stateDir } from './config.mjs';
import { ProjectsService } from './projects.mjs';
import { ProjectSkillsService } from './armory/projskillsvc.mjs';
import { ClaudeAuthService } from './claudeauth.mjs';
import { enginesFromInfo, enginesResponse } from './engines.mjs';
import { OnboardingService, hubMachine } from './onboarding.mjs';
import { HubPlacementService } from './hubplace.mjs';
import { PagePreviews, pageHeaders, isAbsolutePage, withShim } from './pagepreview.mjs';
import { ArmoryService, AUTO_DEPLOY_MS } from './armory/armorysvc.mjs';
/** 0.23.4: the agent answers a question form on another model (POST .../permissions/:id/respond with `model`). */
export const ANSWER_ON_MODEL_FEATURE = 'answer-on-model';
import { RelayService } from './relaysvc.mjs';
import { InboxService } from './inboxsvc.mjs';
import { WorkerService } from './workersvc.mjs';
import { LimitAlerts } from './limitalerts.mjs';
import { ReportWatch } from './reportwatch.mjs';
import { SESSION_LIMIT_KEY, limitErrors } from './sessionlimit.mjs';
import { Devices, DEVICE_COOKIE, DEVICE_TTL, deviceScope, pairingLinks } from './devices.mjs';
import { CodexService } from './codexsvc.mjs';
import { treeVersion } from './tree.mjs';
import { sendMachine } from './wiresend.mjs';
import { attentionItems, attentionState, AttentionWaiters, TurnWatch, deskHold, panelKind, DESK_HOLD_LOG_MS } from './attention.mjs';
import { PhoneAccessService } from './phoneaccess.mjs';

/** Date for notifications: English short weekday, day-month, 24 h clock (synthetic example from 2024: "Sat 09 Nov 11:00"). */
export function fmtDate(iso: string, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.hour}:${p.minute}`;
}

const COOKIE = 'longhall_sid';
export const VERSION = '0.29.9';
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};

export interface Principal { kind: 'web' | 'token' | 'service' | 'device'; id: string; scopes?: string[]; relayBinding?: { machine: string; sessionId: string } }

/**
 * Service token scopes (dispatcher MCP, routines). The web panel and main token have admin access; relay submission requires a bound service token.
 * read - reads (GET), sessions - creating and controlling sessions, orders - the orders board,
 * armory - editing armory files, preview-independent writes and deploys to enrolled nodes (0.10.0).
 * propose - proposing armory file changes (0.16.0): they reach the armory only when the user accepts them in the panel.
 * relay - exceptional decision handoff, additionally bound to a live Jarl session.
 * admin - never for services: permission decisions, directory MCP, raw RPC, machine reconnects, enrolling nodes,
 * registering armories, team members.
 */
export const SERVICE_SCOPES = ['read', 'sessions', 'orders', 'armory', 'propose', 'relay', 'worker'];
export const SCOPE_PRESETS: Record<string, string[]> = { dispatcher: ['read', 'sessions', 'orders', 'propose'], readonly: ['read'], routine: ['read', 'orders', 'routine'], armory: ['read', 'armory'] };
type Scope = 'read' | 'sessions' | 'orders' | 'armory' | 'propose' | 'relay' | 'worker' | 'admin';

function parseCookies(h: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (h || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}

const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

function send(res: ServerResponse, status: number, body: any, headers: Record<string, string> = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': typeof body === 'string' && !headers['content-type'] ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store', ...headers });
  res.end(data);
}

/** 0.26.23: a JSON body serialized by the handler itself (the tree's long-poll keeps it cached); sent as application/json. */
export class JsonText { constructor(readonly text: string) {} }

/** 0.26.23: JSON answers above this many bytes go gzipped to clients that accept it. */
export const GZIP_MIN_BYTES = 1024;
/** 0.26.23: level 1 on the zlib thread pool (measured: a 70 kB tree 1.3-1.6 ms, 100 kB history 3.5-7.5 ms when synchronous). */
const GZIP_LEVEL = 1;

/** Accept-Encoding names gzip (or *) with a non-zero quality. */
export function acceptsGzip(h: string | string[] | undefined): boolean {
  for (const part of String(h || '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map(x => x.trim());
    if (name !== 'gzip' && name !== '*') continue;
    const q = params.find(x => x.startsWith('q='));
    if (!q || Number(q.slice(2)) > 0) return true;
  }
  return false;
}

/** 0.26.23: an API answer - JSON gzipped (async, off the event loop) when the client accepts it and it is not tiny; text and
 * buffers, HEAD and statuses without a body exactly as `send`. 0.29.8: 304 for an unchanged GET answer (ETag). */
export async function sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: any, headers: Record<string, string> = {}) {
  if (!(body instanceof JsonText) && (typeof body === 'string' || Buffer.isBuffer(body))) return send(res, status, body, headers);
  const data = Buffer.from(body instanceof JsonText ? body.text : JSON.stringify(body));
  const small = data.length <= GZIP_MIN_BYTES;
  // 0.29.8: a GET answer that is not tiny carries an ETag; a client that kept the answer sends it back in If-None-Match
  // and gets 304 without the body (the panel's order list after every reconnect). Answers stay `no-store`: only a
  // client that asks this way keeps anything, in its own memory.
  if (req.method === 'GET' && status === 200 && !small) {
    const etag = `"${createHash('sha1').update(data).digest('base64url').slice(0, 22)}"`;
    if (req.headers['if-none-match'] === etag) return send(res, 304, '', { etag, ...headers });
    headers = { etag, ...headers };
  }
  if (req.method === 'HEAD' || status === 204 || status === 304 || small || !acceptsGzip(req.headers['accept-encoding'])) {
    send(res, status, data, { 'content-type': 'application/json', ...(small ? {} : { vary: 'accept-encoding' }), ...headers });
    return;
  }
  const gz = await new Promise<Buffer>((ok, fail) => gzip(data, { level: GZIP_LEVEL }, (e, b) => (e ? fail(e) : ok(b))));
  if (res.headersSent || res.destroyed) return;
  send(res, status, gz, { 'content-type': 'application/json', ...headers, 'content-encoding': 'gzip', vary: 'accept-encoding', 'content-length': String(gz.length) });
}

export function isJsonType(ct: string | undefined): boolean {
  return String(ct || '').split(';')[0].trim().toLowerCase() === 'application/json';
}

async function readJson(req: IncomingMessage, max = 2 << 20): Promise<any> {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const ct = req.headers['content-type'] || '';
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > max) throw new HttpError(413, 'TOO_LARGE', 'request too large'); chunks.push(c as Buffer); }
  if (!n) return {};
  // JSON only: forces a CORS preflight for cross-site requests (CSRF protection next to SameSite=Strict and the Origin
  // check in onRequest). 0.26.7: the MIME essence, not a substring - `text/plain; x=application/json` is CORS-safelisted
  if (!isJsonType(ct)) throw new HttpError(415, 'JSON_ONLY', 'Content-Type: application/json is required');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'BAD_JSON', 'invalid JSON'); }
}

type Handler = (ctx: { req: IncomingMessage; res: ServerResponse; params: Record<string, string>; query: URLSearchParams; body: any; who: Principal }) => Promise<any>;
interface Route { method: string; re: RegExp; keys: string[]; h: Handler; scope: Scope; path: string }

export class LonghallServer {
  http: Server;
  routes: Route[] = [];
  sockets = new Set<WsConn>();
  usage: UsageService;
  orders: OrderService;
  limits: LimitsService;
  notifier: Notifier;
  routines: RoutineService;
  /** 0.16.3: messages for sessions with an open dialog, delivered after it closes */
  inbox!: InboxService;
  limitResume!: LimitResume;
  worker!: WorkerService;
  limitAlerts!: LimitAlerts;
  reportWatch!: ReportWatch;
  machines: MachineService;
  armory: ArmoryService;
  /** 0.17.0: projects registry */
  projects: ProjectsService;
  projectSkills: ProjectSkillsService;
  claudeAuth: ClaudeAuthService;
  /** 0.20.0: the setup page's progress (kv onboarding) */
  onboarding: OnboardingService;
  /** 0.26.0: where the hub runs; moving it from the panel (Settings > Hub) */
  placement: HubPlacementService;
  codex: CodexService;
  devices: Devices;
  /** 0.25.0: phone access through Tailscale serve (phone origin in kv) */
  phone: PhoneAccessService;
  private attentionWaiters = new AttentionWaiters();
  /** 0.26.23: long-polls of /api/tree: woken by tree events, the serialized tree and its hashes cached between wakes */
  private treeWaiters = new AttentionWaiters();
  private treeCache: { at: number; dirty: boolean; json: string; sig: string; full: string; version: string } | null = null;
  /** 0.26.23: a long-polled tree that changed only in volatile fields is answered after this long (tests shorten it) */
  treeHoldMs = 10_000;
  /** 0.26.23: a held tree long-poll re-checks the tree at least this often, in case a change comes without a wake */
  treeRecheckMs = 2_000;
  /** 0.26.5: capability addresses of web pages rendered in the file preview (pagepreview.mts) */
  readonly pages = new PagePreviews();
  /** 0.26.4: last input in an open web panel (POST /api/desk/active); phones hold alerts while it is recent */
  private deskActiveAt = 0;
  private attentionSeen = new Map<string, number>();
  /** 0.26.19: which panel reported the last desk input, and the items whose hold ran out (logged once each) */
  private deskFrom = '';
  private deskOverdueLogged = new Set<string>();
  /** 0.26.19: each phone's last live-link request; a silence over 3 minutes is logged, and its end */
  private phoneSeen = new Map<string, { at: number; silent: boolean }>();
  private apkCache: { key: string; sha256: string } | null = null;
  private timers: NodeJS.Timeout[] = [];
  private stoppers: (() => void)[] = [];
  /** time zone for routines and labels (server.json `timezone`, default the process time zone) */
  tz: string;
  log: (m: string) => void = () => {};

  constructor(public cfg: ServerConfig, public db: Db, public hub: Hub, opts: { bootstrapper?: Bootstrapper; onlineWaitMs?: number } = {}) {
    this.devices = new Devices(db);
    this.phone = new PhoneAccessService(cfg.port, { get: k => db.kvGet(k), set: (k, v) => db.kvSet(k, v) });
    this.tz = cfg.timezone || systemTimeZone();
    this.usage = new UsageService(cfg, db, hub);
    this.codex = new CodexService(hub, db, m => this.log(m));
    this.usage.codexWeekStart = () => this.codex.weekStartMs();
    this.usage.profileLimits = p => limitsOfAccount(this.limits.all() as any[], p);
    this.orders = new OrderService(db, hub, this.usage);
    this.limits = new LimitsService(db, hub, 60e3, cfg);
    this.limits.log = m => this.log(m);
    this.notifier = new Notifier(db, ev => this.hub.emit('event', ev), cfg.notify || {}, m => this.log(m));
    this.routines = new RoutineService(db, hub, this.orders, this.limits, this.notifier, cfg.routineTickMs || 10e3, this.tz);
    this.machines = new MachineService(db, hub, opts.bootstrapper || new Bootstrapper(cfg.agentBundleDir, cfg.knownHostsFile || null), opts.onlineWaitMs);
    this.armory = new ArmoryService(cfg, db, hub);
    this.projects = new ProjectsService(hub, db, m => this.log(m));
    // 0.24.0: the deploy needs the checkout of a bound project on each machine (library skills in projects)
    this.armory.projectsSource = this.projects;
    this.projectSkills = new ProjectSkillsService(hub, this.projects, (a, k, h) => this.armory.history(a, k, h), (arm, skill, files, o, actor) => this.armory.addSkill(arm, skill, files, o, actor));
    this.armory.projectSkills = this.projectSkills;
    this.claudeAuth = new ClaudeAuthService(hub, this.notifier);
    this.onboarding = new OnboardingService(db, cfg, VERSION);
    this.placement = new HubPlacementService(VERSION, () => hubMachine(cfg));
    this.claudeAuth.log = m => this.log(m);
    this.routines.claudeAuth = this.claudeAuth;
    this.armory.notify = n => { this.notifier.notify(n); };
    this.armory.log = m => this.log(m);
    // 0.15.0 session routines: per-session usage and prompt files in the armory
    this.routines.usage = this.usage;
    this.routines.armory = this.armory;
    this.http = createServer((req, res) => this.onRequest(req, res).catch(e => this.fail(res, e)));
    this.http.on('upgrade', (req, sock) => this.onUpgrade(req, sock));
    this.hub.on('event', ev => this.fanout(ev));
    // 0.25.0: phone long-polls re-check on anything that can change what waits for the user or add a notice
    this.hub.on('event', (ev: any) => { if (['machine', 'permission.request', 'permission.resolved', 'session.state', 'notify'].includes(ev?.type)) this.attentionWaiters.wake(); });
    this.hub.on('event', (ev: any) => {
      if (!['machine', 'machine.removed', 'permission.request', 'permission.resolved', 'session.state'].includes(ev?.type)) return;
      if (this.treeCache) this.treeCache.dirty = true;
      this.treeWaiters.wake();
    });
    this.defineRoutes();
  }

  /** Background services: routine scheduler, limit readings, notifications (requests > 30 s, review, failures, limit > 80%). */
  startServices() {
    this.routines.log = m => this.log(m);
    this.routines.start();
    this.claudeAuth.start();
    this.stoppers.push(() => this.claudeAuth.stop());
    this.inbox.start();
    this.stoppers.push(() => this.inbox.stop());
    this.reportWatch.start();
    this.stoppers.push(() => this.reportWatch.stop());
    this.limits.start();
    const phoneTimer = setInterval(() => this.phoneSilenceCheck(), 60e3);
    phoneTimer.unref?.();
    this.stoppers.push(() => clearInterval(phoneTimer));
    const orderSeen = new Map<number, { status: string; error: string | null }>();
    for (const o of this.db.orders({ all: true })) orderSeen.set(o.id, { status: o.status, error: o.error });
    this.hub.on('event', (ev: any) => {
      if (ev.type !== 'order' || !ev.order) return;
      const o = ev.order;
      const prev = orderSeen.get(o.id);
      orderSeen.set(o.id, { status: o.status, error: o.error });
      if (o.status === 'review' && prev?.status !== 'review') {
        this.notifier.notify({ kind: 'review', key: `order-review:${o.id}:${o.resultAt || o.updatedAt}`, title: `Order #${o.id} ready for review`, body: `${o.title}${o.createdBy === 'routine' ? ' (routine)' : ''}`, url: `#/o/${o.id}` });
      }
      if (o.error && o.error !== prev?.error) {
        this.notifier.notify({ kind: 'failure', key: `order-error:${o.id}:${createHash('sha1').update(o.error).digest('hex').slice(0, 10)}`, title: `Order #${o.id}: error`, body: `${o.title}: ${o.error}`, url: `#/o/${o.id}` });
      }
    });
    // 0.18.34: a session stopped on a limit or credits (any tool): one notice a day, and a fresh reading of that provider
    this.hub.limitStopOf = (stop, model, machine, raw) => { const v = resolveLimitStop(stop, model, limitsOfAccount(this.limits.all() as any, raw?.profile)); return v && { ...v, autoResume: this.limitResume.autoResume(machine, raw) }; };
    this.limitResume.start();
    this.stoppers.push(() => this.limitResume.stop());
    const stopProbes = new Map<string, { n: number; at: number }>();
    this.hub.on('event', (ev: any) => {
      if (ev.type !== 'machine' || !ev.machine) return;
      for (const d of ev.machine.dirs || []) for (const s of d.sessions || []) {
        const st = s.limitStop;
        if (!st) continue;
        const day = (st.at || new Date().toISOString()).slice(0, 10);
        const key = `limit-stop:${ev.machine.name}:${s.sessionId}:${st.kind}:${day}`;
        this.notifier.notify({ kind: 'limit', key, title: `${s.name || 'Session'}: ${st.kind === 'credits' ? 'out of credits' : 'usage limit reached'}`, body: st.message, url: `#/s/${encodeURIComponent(ev.machine.name)}/${encodeURIComponent(s.sessionId)}` });
        if (readingAfterStop(st, s.model, limitsOfAccount(this.limits.all() as any, s.profile))) continue;
        const t = stopProbes.get(key) || { n: 0, at: 0 };
        if (t.n >= 3 || Date.now() - t.at < 120e3) continue;
        stopProbes.set(key, { n: t.n + 1, at: Date.now() });
        void this.limits.probe(st.provider, 'demand').then(() => this.hub.refresh(ev.machine.name)).catch(e => this.log(`limit stop: probe of ${st.provider}: ${e.message}`));
      }
    });
    this.limits.onChange = l => {
      void this.limitAlerts.tick().catch(e => this.log(`limit alerts: ${e?.message || e}`));
      if (l.pct !== null && l.pct >= 80) this.notifier.notify({ kind: 'limit', key: `limit80:${l.resetsAt}:${l.source === 'override' ? 'override' : 'reading'}`, title: `Weekly limit: ${l.pct}%`, body: `Used ${l.pct}% of the weekly Max limit${l.source === 'override' ? ' (test override)' : ''}; resets ${l.resetsAt ? fmtDate(l.resetsAt, this.tz) : '?'}.`, url: '#/usage' });
    };
    // Codex weekly limit meter: refreshed in the background, notification at 80% (once per limit week and account)
    const stopCodex = this.codex.warm(meters => {
      for (const m of meters) {
        const pct = m.primary?.usedPercent;
        if (typeof pct === 'number' && pct >= 80 && m.source === 'live') this.notifier.notify({ kind: 'limit', key: `codex80:${m.primary!.resetsAt}:${m.key}`, title: `Codex weekly limit: ${Math.round(pct)}%`, body: `Used ${Math.round(pct)}% of the Codex weekly limit${m.planType ? ` (${m.planType})` : ''}; resets ${m.primary!.resetsAt ? fmtDate(m.primary!.resetsAt, this.tz) : '?'}.`, url: '#/usage' });
      }
    });
    this.stoppers.push(stopCodex);
    this.hub.on('event', (ev: any) => {
      if (ev.type !== 'session.ready' || ev.tool !== 'codex' || !ev.turnId) return;
      const sess = this.hub.machines.get(ev.machine)?.sessions.find((s: any) => s.sessionId === ev.sessionId);
      this.notifier.notify({ kind: 'done', key: `codex-ready:${ev.machine}:${ev.sessionId}:${ev.turnId}`, title: `${sess?.name || 'Codex'}: finished`, body: 'The Codex turn has finished. Waiting for your next message.', url: `#/s/${encodeURIComponent(ev.machine)}/${encodeURIComponent(ev.sessionId)}` });
    });
    // 0.25.0: the same "finished, waiting for you" notice for Claude and Antigravity sessions (turns of at least 30 s)
    const turns = new TurnWatch();
    this.hub.on('event', (ev: any) => {
      if (ev.type !== 'machine' || !ev.machine || ev.machine.stale) return;
      const sessions = (ev.machine.dirs || []).flatMap((d: any) => d.sessions || []);
      const asking = new Set<string>((ev.machine.permissions || []).map((p: any) => p.sessionId).filter(Boolean));
      for (const s of turns.update(ev.machine.name, sessions, Date.now(), asking)) {
        this.notifier.notify({ kind: 'done', key: `done:${ev.machine.name}:${s.sessionId}:${Date.now()}`, title: `${s.name || 'Session'}: finished`, body: 'Waiting for your next message.', url: `#/s/${encodeURIComponent(ev.machine.name)}/${encodeURIComponent(s.sessionId)}` });
      }
    });
    const observedForms = new Map<string, { since: number; notified: boolean }>();
    const permTimer = setInterval(() => {
      const machines = [...this.hub.machines.values()].filter(m => m.conn.status === 'online' && !m.stale);
      for (const notice of waitingFormNotices(machines.map(m => ({ name: m.def.name, sessions: m.sessions, permissions: [...m.perms.values()] })), observedForms, Date.now())) this.notifier.notify(notice);
      const perms = machines.flatMap(m => [...m.perms.values()].map(p => ({ machine: m.def.name, ...p })));
      for (const p of stalePermissions(perms, Date.now(), 30)) {
        const m = this.hub.machines.get(p.machine);
        const sess = m?.sessions.find((x: any) => x.sessionId === p.sessionId);
        this.notifier.notify({ kind: 'permission', key: `perm:${p.machine}:${p.id}`, title: `Permission request waiting: ${p.toolName || p.event}`, body: `${sess?.name || (p.sessionId || '').slice(0, 8)} (${p.machine}) has been waiting over 30 s`, url: p.sessionId ? `#/s/${encodeURIComponent(p.machine)}/${encodeURIComponent(p.sessionId)}` : '#/waiting' });
      }
    }, 5000);
    permTimer.unref?.();
    this.timers.push(permTimer);
    // 0.23.11: automatic deploy of skill and role changes (does nothing while the setting is off)
    this.armory.startAutoDeploy(this.cfg.armoryAutoDeployMs || AUTO_DEPLOY_MS);
    this.stoppers.push(() => this.armory.stopAutoDeploy());
  }

  stopServices() { this.routines.stop(); this.limits.stop(); for (const t of this.timers) clearInterval(t); for (const f of this.stoppers) f(); }

  listen(): Promise<void> {
    return new Promise((res, rej) => { this.http.once('error', rej); this.http.listen(this.cfg.port, this.cfg.host, () => res()); });
  }
  close() { this.stopServices(); for (const s of this.sockets) s.close(1001); this.http.close(); this.http.closeAllConnections?.(); }

  private fail(res: ServerResponse, e: any) {
    const he = e instanceof HttpError ? e : agentErrorToHttp(e);
    if (!res.headersSent) send(res, he.status, { error: { code: he.code, message: he.message, data: he.data } });
    else res.end();
  }

  // ---------- authorization ----------

  hostAllowed(host: string | undefined): boolean {
    if (!host) return false;
    const p = this.cfg.port;
    const ok = [`localhost:${p}`, `127.0.0.1:${p}`, `[::1]:${p}`, ...this.cfg.allowedHosts];
    // 0.25.0: the phone origin published by `tailscale serve` (Host header of the tailnet name)
    const phone = this.phone.host();
    if (phone) ok.push(phone, phone.replace(/:443$/, ''));
    return ok.includes(host.toLowerCase());
  }

  principal(req: IncomingMessage): Principal | null {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) {
      const tok = auth.slice(7).trim();
      if (safeEq(tok, this.cfg.token)) return { kind: 'token', id: 'token' };
      const device = this.devices.authenticate(tok);
      if (device) return { kind: 'device', id: device.id, scopes: device.scopes };
      const st = this.db.serviceToken(tok); // looked up by sha256, independent of the token prefix
      if (st) return { kind: 'service', id: st.name, scopes: st.scopes, relayBinding: st.relayBinding };
      return null;
    }
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies[COOKIE];
    // An explicit mobile request must never inherit panel administration from another tab.
    if (req.headers['x-longhall-client'] !== 'device' && sid && this.db.webSession(sid)) return { kind: 'web', id: sid.slice(0, 6) };
    if (cookies[DEVICE_COOKIE]) {
      const device = this.devices.authenticate(cookies[DEVICE_COOKIE]);
      return device ? { kind: 'device', id: device.id, scopes: device.scopes } : null;
    }
    return null;
  }

  /**
   * 0.26.7 (security review H1): a write authorized by a cookie must come from the hub's own pages. SameSite=Strict
   * does not tell ports apart (localhost:5173 and localhost:8740 are one site), so a page on another local port could
   * send writes with the panel cookie. A browser always sends Origin (or Sec-Fetch-Site) with a write: it must name an
   * address of this hub. Bearer tokens are not sent by browsers on their own and stay as they are; a client without
   * either header is not a browser, so not a cross-site request.
   */
  checkCookieOrigin(req: IncomingMessage) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method || '')) return;
    if (req.headers.authorization?.startsWith('Bearer ')) return;
    const origin = req.headers.origin;
    if (origin !== undefined) {
      let host: string | null = null;
      try { const u = new URL(origin); if (u.protocol === 'http:' || u.protocol === 'https:') host = u.host; } catch { /* "null" and junk */ }
      if (!host || !this.hostAllowed(host)) throw new HttpError(403, 'ORIGIN', 'Requests that change something must come from the Longhall panel itself.');
      return;
    }
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'ORIGIN', 'Requests that change something must come from the Longhall panel itself.');
  }

  // ---------- routing ----------

  /** API route; scope = what a service token needs (default GET -> read, the rest -> admin, i.e. not for services). */
  on(method: string, path: string, h: Handler, scope?: Scope) {
    const keys: string[] = [];
    const re = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    this.routes.push({ method, re, keys, h, scope: scope || (method === 'GET' ? 'read' : 'admin'), path });
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse) {
    if (!this.hostAllowed(req.headers.host)) { send(res, 421, 'bad Host header'); return; }
    const url = new URL(req.url || '/', 'http://x');
    const path = url.pathname;
    if (path === '/api/mobile/install' && req.method === 'GET') {
      const apk = this.apk();
      send(res, 200, { apkUrl: apk ? new URL('/downloads/longhall.apk', this.deviceOrigin(req)).href : null, version: apk?.version ?? null, versionCode: apk?.versionCode ?? null, sha256: apk?.sha256 ?? null, size: apk?.size ?? null }, { 'cache-control': 'no-store' });
      return;
    }
    if (path === '/downloads/longhall.apk') {
      const file = this.apk()?.file;
      if (!['GET', 'HEAD'].includes(req.method || '') || !file) { send(res, 404, 'Android APK is not published by this hub.'); return; }
      res.writeHead(200, { 'content-type': 'application/vnd.android.package-archive', 'content-disposition': 'attachment; filename="longhall.apk"', 'content-length': statSync(file).size, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      if (req.method === 'HEAD') res.end(); else await pipeline(createReadStream(file), res);
      return;
    }
    if (path === '/api/devices/exchange' && req.method === 'POST') {
      this.devices.limit(req.socket.remoteAddress || 'unknown');
      const origin = req.headers.origin;
      if (origin && origin !== new URL(this.cfg.publicUrl).origin && origin !== this.phone.origin()) throw new HttpError(403, 'ORIGIN', 'Pair on the hub origin.');
      const body = await readJson(req, 4096);
      const result = this.devices.exchange(body);
      if (body.transport === 'cookie') send(res, 200, { device: result.device }, { 'set-cookie': this.deviceCookie(result.token, req) });
      else send(res, 200, result);
      return;
    }
    // 0.26.5: a page from a session's files and the files next to it (pagepreview.mts); the token is the credential
    if (path.startsWith('/preview/')) return this.servePage(req, res, path);
    if (path === '/login') return this.login(req, res, url);
    if (path === '/api/health') { send(res, 200, { ok: true, version: VERSION }); return; }
    if (path.startsWith('/api/')) {
      const who = this.principal(req);
      if (!who) throw new HttpError(401, 'UNAUTHORIZED', 'log in: run `longhall login` on a machine with Longhall');
      this.checkCookieOrigin(req);
      const t0 = Date.now();
      let route: Route | null = null;
      try {
        for (const r of this.routes) {
          if (r.method !== req.method) continue;
          const m = r.re.exec(path);
          if (!m) continue;
          route = r;
          if (who.kind === 'service' && (r.scope === 'admin' || !(who.scopes || []).includes(r.scope))) {
            throw new HttpError(403, 'FORBIDDEN', `service token "${who.id}" lacks the scope ${r.scope === 'admin' ? 'for this operation (admin only, in the panel)' : r.scope} (${req.method} ${r.path})`);
          }
          if (who.kind === 'device') {
            const scope = deviceScope(req.method!, r.path);
            if (!scope || !who.scopes?.includes(scope)) throw new HttpError(403, 'FORBIDDEN', 'This device does not have access to this operation.');
          }
          const params: Record<string, string> = {};
          r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
          // pasted images (0.14.1) are larger than ordinary requests
          const body = await readJson(req, r.path.endsWith('/upload') ? 18 << 20 : undefined);
          // 0.26.23: authenticated once per request; a write (it read a body, maybe a large upload) re-checks that the
          // device was not disconnected meanwhile - a read only, no second authentication and last_used_at write
          if (who.kind === 'device' && req.method !== 'GET' && !this.devices.stillValid(who.id)) throw new HttpError(401, 'UNAUTHORIZED', 'Device disconnected or expired.');
          if (who.kind === 'device' && deviceScope(req.method!, r.path) === 'respond' && body?.confirm !== true) throw new HttpError(409, 'NEEDS_CONFIRM', 'Confirm this response on your device.');
          const out = await r.h({ req, res, params, query: url.searchParams, body, who });
          if (!res.headersSent) await sendJson(req, res, 200, out ?? { ok: true });
          // 0.25.0: the phone's live connection polls every ~50 s; only its failures go to the audit log. 0.26.23: the same
          // for every successful device read, the held list request included (26k of 28k audit rows in 3 days were
          // phone polls); device writes, refusals and failures, and everything of service tokens are audited as before
          const quietRead = r.path === '/api/devices/attention' || (who.kind === 'device' && req.method === 'GET');
          if ((who.kind === 'service' || who.kind === 'device') && !quietRead) this.auditService(who, req.method!, path, route, 200, Date.now() - t0);
          return;
        }
        throw new HttpError(404, 'NOT_FOUND', `no route ${req.method} ${path}`);
      } catch (e: any) {
        if (who.kind === 'service' || who.kind === 'device') { const he = e instanceof HttpError ? e : agentErrorToHttp(e); this.auditService(who, req.method!, path, route, he.status, Date.now() - t0, `${he.code}: ${he.message}`); }
        // 0.16.28: a refused write from the panel left no trace (no audit, no log) - a routine "created" in the panel was
        // missing on the hub with nothing to show why (13.11). Every failed panel write is now in the audit log.
        else if (who.kind === 'web' && req.method !== 'GET') { const he = e instanceof HttpError ? e : agentErrorToHttp(e); this.auditService(who, req.method!, path, route, he.status, Date.now() - t0, `${he.code}: ${he.message}`); }
        throw e;
      }
    }
    return this.serveStatic(res, path, String(req.headers['accept-encoding'] || ''));
  }

  /** Scoped service and device calls include reads and denials in the audit log (0.16.28: and failed panel writes). */
  private auditService(who: Principal, verb: string, path: string, route: Route | null, status: number, ms: number, error?: string) {
    this.db.audit({ actor: `${who.kind}:${who.id}`, method: 'api', params: { verb, path, route: route?.path ?? null, status }, ok: status < 400, error, durationMs: ms });
  }

  private async servePage(req: IncomingMessage, res: ServerResponse, path: string) {
    const plain = (status: number, text: string) => send(res, status, text, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD', 'access-control-max-age': '600' }); res.end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(405, 'Only reading.');
    const r = this.pages.resolve(path);
    if ('status' in r) return plain(r.status, r.message);
    try {
      const f = await this.hub.call({ actor: `web:page-preview`, service: false }, r.grant.machine, 'sessions.file', { sessionId: r.grant.sessionId, path: r.path, content: true, asset: true });
      const raw = Buffer.from(f.data || '', 'base64');
      const buf = /\.x?html?$/i.test(r.path) ? withShim(raw) : raw;
      res.writeHead(200, { ...pageHeaders(r.path, String(req.headers.host || ''), r.grant.web), 'content-length': buf.length });
      if (req.method === 'HEAD') res.end(); else res.end(buf);
    } catch (e: any) {
      const he = e instanceof HttpError ? e : agentErrorToHttp(e);
      plain(/no such file/.test(he.message) ? 404 : he.status, he.message.replace(/^not shown: /, 'Not shown: '));
    }
  }

  private login(req: IncomingMessage, res: ServerResponse, url: URL) {
    const code = url.searchParams.get('code') || '';
    if (!code || !this.db.useLoginCode(code, String(req.headers['user-agent'] || '').slice(0, 200))) {
      send(res, 403, '<!doctype html><meta charset="utf-8"><title>Longhall</title><body style="font-family:system-ui;padding:2rem"><h1>This login link is not valid</h1><p>A link works once and expires. Get a new one: run <code>longhall login</code> in a terminal on a machine with Longhall.</p>', { 'content-type': 'text/html; charset=utf-8' });
      return;
    }
    const sid = this.db.createWebSession(String(req.headers['user-agent'] || '').slice(0, 200));
    this.db.audit({ actor: `web:${sid.slice(0, 6)}`, method: 'login', ok: true });
    res.writeHead(302, { location: '/', 'set-cookie': `${COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`, 'cache-control': 'no-store' });
    res.end();
  }

  /** gzip of panel files by path and mtime (0.16.14: the bundle went out uncompressed - 1.3 MB on a cold load, a lot
   * for a phone; compressed once per deploy). */
  private gzCache = new Map<string, { mtimeMs: number; gz: Buffer }>();

  private serveStatic(res: ServerResponse, path: string, acceptEncoding = '') {
    const root = this.cfg.webDir;
    let rel = normalize(decodeURIComponent(path)).replace(/^(\.\.[/\\])+/, '');
    if (rel.includes('..')) { send(res, 400, 'bad path'); return; }
    let file = join(root, rel);
    // a missing hashed asset (an old bundle after a deploy) is a 404 - never index.html, which would then be cached as
    // an immutable asset for a year (0.14.3)
    if (/^[/\\]?assets[/\\]/.test(rel) && (!file.startsWith(root) || !existsSync(file))) { send(res, 404, 'asset not found (panel redeployed - reload)'); return; }
    if (!file.startsWith(root) || !existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html');
    if (!existsSync(file)) { send(res, 404, 'panel not built (web/dist)'); return; }
    const immutable = /\/assets\//.test(file);
    const headers: Record<string, string> = { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff', vary: 'accept-encoding' };
    const body = readFileSync(file);
    if (/\bgzip\b/.test(acceptEncoding) && /\.(js|css|html|json|svg|txt|map|webmanifest)$/.test(file) && body.length > 1024) {
      const mtimeMs = statSync(file).mtimeMs;
      let c = this.gzCache.get(file);
      if (!c || c.mtimeMs !== mtimeMs) { c = { mtimeMs, gz: gzipSync(body, { level: 9 }) }; this.gzCache.set(file, c); }
      res.writeHead(200, { ...headers, 'content-encoding': 'gzip', 'content-length': String(c.gz.length) });
      res.end(c.gz);
      return;
    }
    res.writeHead(200, headers);
    res.end(body);
  }

  // ---------- WebSocket ----------

  private onUpgrade(req: IncomingMessage, sock: any) {
    const url = new URL(req.url || '/', 'http://x');
    const origin = req.headers.origin;
    if (url.pathname !== '/api/ws' || !this.hostAllowed(req.headers.host) || (origin && !this.hostAllowed(origin.replace(/^https?:\/\//, '')))) { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const who = this.principal(req);
    if (!who) { sock.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
    if (who.kind === 'service' || who.kind === 'device') { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const ws = acceptWebSocket(req, sock);
    if (!ws) return;
    const subs = new Set<string>(); // "machine\0sessionId"
    (ws as any).subs = subs;
    // 0.29.8: the wire revision of each machine as this socket holds it (deltas after {type:'deltas'}; see fanout)
    const hello = this.hub.wireTree();
    (ws as any).revs = new Map<string, number>(Object.entries(hello.revs).filter((e): e is [string, number] => e[1] !== null));
    this.sockets.add(ws);
    ws.send({ type: 'hello', tree: hello.tree, at: new Date().toISOString() });
    ws.on('message', async (text: string) => {
      let m: any;
      try { m = JSON.parse(text); } catch { return; }
      const key = `${m.machine}\0${m.sessionId}`;
      if (m.type === 'subscribe' && m.machine && m.sessionId) {
        if (subs.has(key) && m.fresh === true) await this.hub.renew(m.machine, m.sessionId); // 0.23.37: the panel saw its stream stop
        if (subs.has(key)) { ws.send({ type: 'subscribed', machine: m.machine, sessionId: m.sessionId, reqId: m.reqId }); return; }
        subs.add(key);
        try { await this.hub.subscribe(m.machine, m.sessionId); ws.send({ type: 'subscribed', machine: m.machine, sessionId: m.sessionId, reqId: m.reqId }); }
        catch (e: any) { subs.delete(key); ws.send({ type: 'error', reqId: m.reqId, machine: m.machine, sessionId: m.sessionId, error: { code: e.code, message: e.message } }); }
      } else if (m.type === 'unsubscribe' && subs.has(key)) {
        subs.delete(key);
        this.hub.unsubscribe(m.machine, m.sessionId);
      } else if (m.type === 'ping') ws.send({ type: 'pong', at: new Date().toISOString() });
      else if (m.type === 'deltas') {
        // 0.29.8: opt-in to machine deltas; the reply names the revisions of the nodes this socket was sent so far
        (ws as any).deltas = true;
        ws.send({ type: 'deltas', revs: Object.fromEntries((ws as any).revs) });
      } else if (m.type === 'resync' && typeof m.machine === 'string' && (ws as any).deltas) {
        const w = this.hub.wireNode(m.machine);
        if (!w) { (ws as any).revs.delete(m.machine); ws.send({ type: 'machine.removed', name: m.machine }); return; }
        (ws as any).revs.set(m.machine, w.rev);
        ws.send({ type: 'machine', machine: w.machine, rev: w.rev });
      }
    });
    ws.on('close', () => {
      this.sockets.delete(ws);
      for (const k of subs) { const [mm, sid] = k.split('\0'); this.hub.unsubscribe(mm, sid); }
      subs.clear();
    });
  }

  private fanout(ev: any) {
    if (ev.type === 'transcript.entry') {
      const key = `${ev.machine}\0${ev.sessionId}`;
      for (const ws of this.sockets) if ((ws as any).subs.has(key)) ws.send(ev);
      return;
    }
    if (ev.type === 'machine' && ev.wire) { sendMachine(this.sockets as Iterable<any>, ev.machine, ev.wire); return; } // 0.29.8: wiresend.mts
    if (ev.type === 'machine.removed') for (const ws of this.sockets) (ws as any).revs?.delete(ev.name);
    const text = JSON.stringify(ev);
    for (const ws of this.sockets) ws.send(text);
  }

  // ---------- API ----------

  private actor(who: Principal) { return who.kind === 'token' ? 'token' : `${who.kind}:${who.id}`; }

  private createdBy(who: Principal, body: any): string {
    if (who.kind === 'web') return 'user';
    if (who.kind === 'service') return (who.scopes || []).includes('routine') ? 'routine' : 'dispatcher';
    return normalizeCreatedBy(body?.createdBy) ?? 'user';
  }

  private deviceCookie(token: string, req?: IncomingMessage) {
    const viaPhone = !!req && !!this.phone.host() && String(req.headers.host || '').toLowerCase().replace(/:443$/, '') === this.phone.host()!.replace(/:443$/, '');
    return `${DEVICE_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? DEVICE_TTL / 1000 : 0}${viaPhone || new URL(this.cfg.publicUrl).protocol === 'https:' ? '; Secure' : ''}`;
  }

  /** 0.25.0: the origin phones use: the Tailscale phone origin when set, else publicUrl. */
  deviceOrigin(_req?: IncomingMessage): string {
    return this.phone.origin() || new URL(this.cfg.publicUrl).origin;
  }

  /** 0.25.0: the APK this hub serves (mobileApkPath, else the release's mobileApkDir) with its version and checksum. */
  apk(): { file: string; version: string | null; versionCode: number | null; sha256: string; size: number } | null {
    const file = this.cfg.mobileApkPath || (this.cfg.mobileApkDir ? join(this.cfg.mobileApkDir, 'longhall.apk') : '');
    if (!file || !existsSync(file)) return null;
    const st = statSync(file);
    if (!st.isFile()) return null;
    let meta: any = null;
    try { meta = JSON.parse(readFileSync(join(dirname(file), 'longhall-apk.json'), 'utf8')); } catch { /* no metadata: an older hand-copied APK */ }
    const key = `${file}:${st.size}:${st.mtimeMs}`;
    let sha256 = meta?.size === st.size && /^[a-f0-9]{64}$/.test(meta?.sha256 || '') ? meta.sha256 : null;
    if (!sha256) {
      if (this.apkCache?.key !== key) this.apkCache = { key, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') };
      sha256 = this.apkCache.sha256;
    }
    return { file, version: typeof meta?.version === 'string' ? meta.version : null, versionCode: Number.isInteger(meta?.versionCode) ? meta.versionCode : null, sha256, size: st.size };
  }

  /** 0.25.0: what the phone's live connection needs: waiting items, notices after the cursor, the served APK version. */
  /** 0.26.19: one log line per item held long at the desk (0.26.24: logged only, the hold goes on) - who kept the desk "active". */
  private logDeskOverdue(items: { key: string; session: string; title: string }[]) {
    const fresh = items.filter(i => !this.deskOverdueLogged.has(i.key));
    if (!fresh.length) return;
    for (const i of fresh) this.deskOverdueLogged.add(i.key);
    if (this.deskOverdueLogged.size > 500) this.deskOverdueLogged = new Set([...this.deskOverdueLogged].slice(-200));
    this.log(`attention: ${fresh.map(i => `"${i.session}: ${i.title}"`.slice(0, 80)).join(', ')} held ${DESK_HOLD_LOG_MS / 60_000} min while a panel had input (last from ${this.deskFrom || 'unknown'}, ${Math.round((Date.now() - this.deskActiveAt) / 1000)} s ago) - phones stay quiet until the input stops`);
  }

  /** 0.26.23: the tree serialized with its version; reused while no tree event came and it is younger than treeRecheckMs. */
  private treeSnapshot(fresh = false) {
    const c = this.treeCache;
    if (!fresh && c && !c.dirty && Date.now() - c.at < this.treeRecheckMs) return c;
    return (this.treeCache = { ...treeVersion(this.hub.tree()), at: Date.now(), dirty: false });
  }

  private phoneName(id: string): string { try { return (this.devices.list() as any[]).find(d => d.id === id)?.name || id.slice(0, 8); } catch { return id.slice(0, 8); } }
  private phoneBeat(id: string) {
    const prev = this.phoneSeen.get(id);
    const now = Date.now();
    if (prev?.silent) this.log(`phone link: "${this.phoneName(id)}" polls again after ${Math.round((now - prev.at) / 60e3)} min of silence`);
    this.phoneSeen.set(id, { at: now, silent: false });
  }
  /** 0.26.19 (owner, 7.12: no alerts, "Connecting…" for good): evidence when a phone's live link stops asking. */
  private phoneSilenceCheck() {
    const now = Date.now();
    for (const [id, s] of this.phoneSeen) {
      if (s.silent || now - s.at < 180e3) continue;
      if (now - s.at > 24 * 3600e3) { this.phoneSeen.delete(id); continue; }
      s.silent = true;
      this.log(`phone link: "${this.phoneName(id)}" has not polled for ${Math.round((now - s.at) / 60e3)} min (last ${new Date(s.at).toISOString().slice(11, 19)} UTC) - it gets no alerts until it polls again`);
    }
  }

  attentionSnapshot(after: number) {
    const machines = [...this.hub.machines.values()].filter(m => m.conn.status === 'online' && !m.stale)
      .map(m => ({ name: m.def.name, sessions: m.sessions, perms: [...m.perms.values()] }));
    const items = attentionItems(machines, this.attentionSeen);
    const { notices, cursor } = this.notifier.since(after);
    const apk = this.apk();
    return { cursor, state: attentionState(items), items, notices, app: apk?.versionCode ? { version: apk.version, versionCode: apk.versionCode } : null };
  }

  private defineRoutes() {
    const H = this.hub;
    const call = (who: Principal, machine: string, method: string, params: any) => H.call({ actor: this.actor(who), service: who.kind === 'service' }, machine, method, params);
    this.inbox = new InboxService(this.db, H, m => this.log(m));
    // 0.18.35: a session stopped on a limit goes on by itself once the limit is free
    this.limitResume = new LimitResume({
      machines: () => [...H.machines.values()].filter((m: any) => m.conn.status === 'online' && !m.stale).map((m: any) => ({ name: m.def.name, sessions: m.sessions, perms: [...m.perms.values()] as any[] })),
      offline: name => { const m: any = H.machines.get(name); return !!m && (m.conn.status !== 'online' || !!m.stale); },
      limits: now => this.limits.all(now) as any,
      probe: p => { void this.limits.probe(p, 'demand').catch(e => this.log(`limit resume: probe of ${p}: ${e.message}`)); },
      send: (machine, sid, text) => { const ctx = { actor: 'longhall:limit-resume', service: false }; return this.inbox.send({ kind: 'web', id: 'limit-resume' } as any, ctx, machine, sid, { text, queue: true }, p => H.call(ctx, machine, 'sessions.send', p)); },
      notify: n => { this.notifier.notify({ kind: 'limit', ...n }); },
      load: () => this.db.kvGet('limit-resume:v1'),
      save: v => this.db.kvSet('limit-resume:v1', v),
      changed: name => { H.refresh(name).catch(() => {}); },
      log: m => this.log(m),
    });
    this.worker = new WorkerService(this.db, H, () => this.inbox);
    H.worker = this.worker;
    // 0.29.0: a routine's post step delivers its message file to a session (inbox, like a team message)
    this.routines.deliver = (actor, machine, sid, text, kind) => this.worker.deliverFromRoutine(actor, machine, sid, text, kind);
    // 0.26.18: plan limits for sessions (team MCP) and their threshold alerts - one message, sent like limit-resume's
    this.limitAlerts = new LimitAlerts({
      db: this.db, all: () => this.limits.all() as any,
      sessions: name => { const m = H.machines.get(name); return m ? { online: m.conn.status === 'online', sessions: m.sessions as any[] } : null; },
      send: (machine, sid, text) => { const ctx = { actor: 'longhall:limit-alert', service: false }; return this.inbox.send({ kind: 'web', id: 'limit-alert' } as any, ctx, machine, sid, { text, queue: true }, p => H.call(ctx, machine, 'sessions.send', p)); },
      log: m => this.log(m),
    });
    this.worker.alerts = this.limitAlerts;
    this.reportWatch = new ReportWatch(H, () => this.inbox, m => this.log(m));
    this.worker.onReport = (m, sid) => this.reportWatch.reported(m, sid);

    this.on('GET', '/api/devices', async () => ({ devices: this.devices.list(), hubUrl: this.deviceOrigin() }), 'admin');
    this.on('POST', '/api/devices/pairing', async ({ body, who }) => {
      if (typeof body?.readonly !== 'boolean') throw new HttpError(400, 'PARAMS', 'Choose read-only or interactive access.');
      pairingLinks(this.deviceOrigin() + '/', ''); // validate before issuing a credential
      const grant = this.devices.issue(body.readonly, this.actor(who));
      return { ...grant, ...pairingLinks(this.deviceOrigin() + '/', grant.code) };
    });
    // 0.25.0: the phone's live connection. Answers at once on the first call (after missing), when a notice newer than
    // `after` exists or the waiting set differs from `state`; otherwise waits up to `wait` seconds (max 55) for a change.
    this.on('GET', '/api/devices/attention', async ({ query, res, who }) => {
      if (who.kind === 'device') this.phoneBeat(who.id);
      // 0.25.5: answers from the notification only for a device that may respond
      const canRespond = who.kind !== 'device' || !!who.scopes?.includes('respond');
      const after = query.has('after') && /^\d+$/.test(query.get('after')!) ? Number(query.get('after')) : null;
      const state = query.get('state') || '';
      const wait = Math.max(0, Math.min(55, Number(query.get('wait')) || 0)) * 1000;
      // 0.26.4: `quiet=N` (seconds, the phone's setting): while the web panel had input in the last N seconds the reply
      // says desk.quiet and the phone holds its alerts; the quiet state is part of `state`, so the long-poll answers
      // when it ends (the user left the computer) and the held items alert then
      const quietMs = Math.max(0, Math.min(3600, Number(query.get('quiet')) || 0)) * 1000;
      const deadline = Date.now() + wait;
      const closed = new AbortController();
      res.on('close', () => closed.abort());
      for (;;) {
        const base = this.attentionSnapshot(after ?? Number.MAX_SAFE_INTEGER);
        const hold = deskHold(this.deskActiveAt, quietMs, base.items);
        const quiet = hold.quiet;
        if (hold.overdue) this.logDeskOverdue(base.items);
        const snap = { ...base, state: quiet ? `${base.state}-q` : base.state, ...(quietMs ? { desk: { quiet } } : {}) };
        if (after === null || snap.notices.length || snap.state !== state || Date.now() >= deadline || closed.signal.aborted) return canRespond ? snap : { ...snap, items: snap.items.map(i => ({ ...i, actions: [] })) };
        const quietLeft = quiet ? hold.until - Date.now() + 50 : Infinity;
        await this.attentionWaiters.wait(Math.min(deadline - Date.now(), quietLeft), closed.signal);
      }
    });
    // 0.26.4: the web panel reports input (mouse, keys, scroll; at most every 10 s while visible): phones with "Quiet while
    // at the computer" hold their alerts meanwhile. Panel only (devices and service tokens are refused), not audited.
    this.on('POST', '/api/desk/active', async ({ who, req }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'Only the web panel reports activity.');
      this.deskFrom = panelKind(String(req.headers['user-agent'] || ''));
      const was = this.deskActiveAt;
      this.deskActiveAt = Date.now();
      if (this.deskActiveAt - was > 5000) this.attentionWaiters.wake();
      return { ok: true };
    });
    // 0.25.0: phone access (Tailscale serve). Admin only: it publishes the hub inside the tailnet.
    this.on('GET', '/api/phone/access', async () => {
      const apk = this.apk();
      return { ...(await this.phone.state()), deviceOrigin: this.deviceOrigin(), app: apk ? { version: apk.version, versionCode: apk.versionCode, size: apk.size, url: new URL('/downloads/longhall.apk', this.deviceOrigin()).href } : null };
    }, 'admin');
    this.on('POST', '/api/phone/access/login', async ({ who }) => {
      const r = await this.phone.login();
      this.db.audit({ actor: this.actor(who), method: 'phone.tailscale.login', ok: !!r.authUrl || !r.message, error: r.message || undefined });
      return r;
    });
    this.on('POST', '/api/phone/access/enable', async ({ who }) => {
      const r = await this.phone.enable();
      this.db.audit({ actor: this.actor(who), method: 'phone.access.enable', params: { origin: r.origin }, ok: r.ok, error: r.message || undefined });
      return r;
    });
    this.on('POST', '/api/phone/access/disable', async ({ who }) => {
      const r = await this.phone.disable();
      this.db.audit({ actor: this.actor(who), method: 'phone.access.disable', ok: r.ok, error: r.message || undefined });
      return r;
    });
    // 0.26.23: a held list request of that device is answered (401) at once, so the phone drops its data right away
    this.on('POST', '/api/devices/:id/revoke', async ({ params, who }) => { const r = this.devices.revoke(params.id, this.actor(who)); this.treeWaiters.wake(); return r; });
    this.on('GET', '/api/devices/me', async ({ who }) => {
      if (who.kind !== 'device') throw new HttpError(403, 'FORBIDDEN', 'Pair this browser from Phone in the panel.');
      return { device: this.devices.list().find(d => d.id === who.id) };
    });
    this.on('POST', '/api/devices/disconnect', async ({ who, res, req }) => {
      if (who.kind !== 'device') throw new HttpError(403, 'FORBIDDEN', 'A paired device is required.');
      this.devices.revoke(who.id, this.actor(who));
      send(res, 200, { ok: true }, { 'set-cookie': this.deviceCookie('', req) });
    });

    this.on('GET', '/api/me', async ({ who }) => ({ ok: true, principal: who.kind, name: who.kind === 'service' ? who.id : undefined, scopes: who.scopes, version: VERSION }));
    // temporary input diagnostics (0.14.1): the panel's composer reports focus / paste / input events (types and lengths,
    // never the text) so a dictation tool problem can be read on the hub; appended to client-input.jsonl, capped
    this.on('POST', '/api/client-log', async ({ body, who }) => {
      if (who.kind === 'service') throw new HttpError(403, 'FORBIDDEN', 'not for service tokens');
      const events = Array.isArray(body?.events) ? body.events.slice(0, 500) : [];
      const f = join(stateDir(), 'client-input.jsonl');
      try { if (existsSync(f) && statSync(f).size > 5e6) return { ok: true, dropped: events.length }; } catch {}
      appendFileSync(f, events.map((e: any) => JSON.stringify({ at: new Date().toISOString(), tab: String(body.tab || '').slice(0, 16), ...e })).join('\n') + (events.length ? '\n' : ''), { mode: 0o600 });
      return { ok: true };
    });
    this.on('POST', '/api/logout', async ({ req, res }) => {
      const sid = parseCookies(req.headers.cookie)[COOKIE];
      if (sid) this.db.deleteWebSession(sid);
      send(res, 200, { ok: true }, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
    });
    // 0.26.23: `version` = <sig>-<full> (tree.mts treeVersion). With `version` and `wait` (1-25 s) a long-poll for the phone:
    // a significant change answers at once, a volatile-only one after treeHoldMs (or at the deadline), none with
    // {unchanged}. Held requests are not audited and do not block the client's other requests.
    this.on('GET', '/api/tree', async ({ query, res, who }) => {
      const answer = (t: { json: string; version: string }) => new JsonText(`{"machines":${t.json},"at":${JSON.stringify(new Date().toISOString())},"version":${JSON.stringify(t.version)}}`);
      if (!query.has('version') && !query.has('wait')) return answer(this.treeSnapshot(true));
      const v = query.get('version') || '', w = query.get('wait') || '';
      if (!/^[0-9a-f]{6,40}-[0-9a-f]{6,40}$/.test(v) || !/^\d{1,2}$/.test(w) || Number(w) < 1 || Number(w) > 25) throw new HttpError(400, 'PARAMS', 'version must be <hex>-<hex> and wait 1-25 seconds');
      const [sig, full] = v.split('-');
      const t0 = Date.now(), deadline = t0 + Number(w) * 1000, holdUntil = Math.min(deadline, t0 + this.treeHoldMs);
      const closed = new AbortController();
      res.on('close', () => closed.abort());
      for (let first = true; ; first = false) {
        // a device disconnected while its request is held learns it at the next wake (the panel's Disconnect wakes it),
        // not when the wait runs out
        if (!first && who.kind === 'device' && !this.devices.stillValid(who.id)) throw new HttpError(401, 'UNAUTHORIZED', 'Device disconnected or expired.');
        const t = this.treeSnapshot(first);
        const now = Date.now();
        const out = t.sig !== sig || (t.full !== full && now >= holdUntil) ? answer(t) : now >= deadline || closed.signal.aborted ? { unchanged: true, version: t.version, at: new Date(now).toISOString() } : null;
        if (out) return out;
        await this.treeWaiters.wait(Math.max(1, Math.min(deadline, t.full !== full ? holdUntil : Infinity, now + this.treeRecheckMs) - now), closed.signal);
      }
    });
    this.on('GET', '/api/machines', async () => ({ machines: [...H.machines.values()].map(m => ({ name: m.def.name, type: m.def.type, status: m.conn.status, since: m.conn.since, lastError: m.conn.lastError, info: m.conn.info, source: H.isPanelMachine(m.def.name) ? 'panel' : 'config', removable: H.isPanelMachine(m.def.name), bootstrap: m.def.bootstrap ?? null })) }));
    // adding machines: bootstrap over ssh as a job; the panel polls the step state
    this.on('POST', '/api/machines', async ({ body, who }) => ({ job: this.machines.add(body, this.actor(who)) }));
    this.on('GET', '/api/bootstrap/:id', async ({ params }) => ({ job: this.machines.job(params.id) }));
    this.on('POST', '/api/machines/attach', async ({ body, who }) => this.machines.attach(body, this.actor(who)));
    this.on('POST', '/api/machines/:m/remove', async ({ params, body, who }) => this.machines.remove(params.m, { uninstall: body.uninstall === true, confirm: body.confirm === true }, this.actor(who)));
    this.on('POST', '/api/machines/:m/reconnect', async ({ params }) => { H.get(params.m).conn.kick(); return { ok: true }; });
    this.on('GET', '/api/machines/:m/info', async ({ params, who }) => call(who, params.m, 'machine.info', {}));
    this.on('GET', '/api/machines/:m/dirs', async ({ params, who }) => call(who, params.m, 'dirs.list', {}));
    // 0.20.0: engines of a machine for the setup page - installed / signed in plus how to install and sign in there;
    // agents without `engines` get the same shape from machine.info and the hub's Claude Code login check
    this.on('GET', '/api/machines/:m/engines', async ({ params, query, who }) => {
      const m = H.get(params.m);
      if (m.conn.status !== 'online') throw new HttpError(503, 'OFFLINE', `${params.m}: machine is offline`);
      const fresh = query.get('fresh') === '1';
      const info = m.conn.info || {};
      const platform = String(info.platform || m.def.bootstrap?.platform || 'unknown');
      if ((info.features || []).includes('engines')) {
        const r = await call(who, params.m, 'engines.status', { fresh });
        return enginesResponse(params.m, platform, r?.checkedAt || new Date().toISOString(), Array.isArray(r?.engines) ? r.engines : []);
      }
      let auth = m.claudeAuth ?? null;
      if ((fresh || !auth) && this.claudeAuth.supported(m)) auth = await this.claudeAuth.check(params.m, fresh).catch(() => auth);
      return enginesResponse(params.m, platform, new Date().toISOString(), enginesFromInfo(info, auth));
    });
    this.on('GET', '/api/machines/:m/sessions', async ({ params, query, who }) => call(who, params.m, 'sessions.list', { all: query.get('all') === '1' }));
    this.on('POST', '/api/machines/:m/sessions', async ({ params, body, who }) => call(who, params.m, 'sessions.create', { recipe: body.recipe, trust: !!body.trust, ...(typeof body.prompt === 'string' && body.prompt.trim() ? { prompt: body.prompt } : {}) }), 'sessions');
    this.on('POST', '/api/machines/:m/sessions/:sid/label', async ({ params, body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'Session labels are set in the web panel.');
      return H.setSessionLabel(params.m, params.sid, body?.name, this.actor(who));
    }, 'sessions');
    this.on('GET', '/api/machines/:m/sessions/:sid', async ({ params, who, query }) => call(who, params.m, 'sessions.get', { sessionId: params.sid, ...(query.get('skills') === '1' ? { skills: true } : {}) }));
    this.on('GET', '/api/machines/:m/sessions/:sid/history', async ({ params, query, who }) => {
      const n = (k: string) => (query.get(k) !== null && query.get(k) !== '' ? Number(query.get(k)) : undefined);
      return call(who, params.m, 'sessions.history', { sessionId: params.sid, afterLine: n('afterLine'), beforeLine: n('beforeLine'), limit: n('limit') ?? 80, includeNoise: query.get('noise') === '1' ? true : query.get('noise') === 'tech' ? 'tech' : undefined });
    });
    this.on('GET', '/api/machines/:m/sessions/:sid/capture', async ({ params, query, who }) => call(who, params.m, 'sessions.capture', { sessionId: params.sid, lines: Number(query.get('lines') || 60) }));
    this.on('GET', '/api/machines/:m/sessions/:sid/usage', async ({ params, who }) => this.usage.session(params.m, params.sid, this.actor(who)));
    this.on('GET', '/api/machines/:m/sessions/:sid/image', async ({ params, query, res, who }) => {
      // 0.26.10: a phone reads only images uploaded to this session (their name carries the session id's first 8
      // characters, see sessionsUpload), as JSON (json=1): the native app's bridge carries JSON, not bytes
      if (who.kind === 'device' && !(query.get('upload') || '').includes(`-${params.sid.slice(0, 8)}-`)) throw new HttpError(403, 'FORBIDDEN', 'A phone reads only the images uploaded to this session.');
      // 0.18.24: file=k - an image Claude sent with SendUserFile (file number k of that transcript line's result)
      const img = await call(who, params.m, 'sessions.image', query.get('upload') ? { sessionId: params.sid, upload: query.get('upload') } : query.get('file') !== null ? { sessionId: params.sid, line: Number(query.get('line')), file: Number(query.get('file')) } : { sessionId: params.sid, line: Number(query.get('line')), n: Number(query.get('n') || 0) });
      const type = /^image\/(png|jpeg|gif|webp)$/.test(img.mediaType || '') ? img.mediaType : 'application/octet-stream';
      if (query.get('json') === '1') return { mediaType: type, data: img.data };
      res.writeHead(200, { 'content-type': type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
      res.end(Buffer.from(img.data, 'base64'));
    });
    // 0.24.0: account profiles of a machine (agent/src/profiles.mts) and the active one - panel users only (scope admin)
    this.on('GET', '/api/machines/:m/profiles', async ({ params, query, who }) => ({ ...(await call(who, params.m, 'profiles.list', { logins: query.get('logins') === '1' })), active: H.activeProfile(params.m) }), 'admin');
    this.on('GET', '/api/profiles/active', async () => ({ active: Object.fromEntries([...(H as any).machines.keys()].map((n: string) => [n, H.activeProfile(n)])) }));
    this.on('POST', '/api/machines/:m/profiles', async ({ params, body, who }) => call(who, params.m, 'profiles.create', { name: body?.name }), 'admin');
    this.on('POST', '/api/machines/:m/profiles/active', async ({ params, body, who }) => {
      const id = String(body?.id || '');
      const list = await call(who, params.m, 'profiles.list', {});
      if (!(list.profiles || []).some((p: any) => p.id === id)) throw new HttpError(400, 'PARAMS', `no profile ${id} on ${params.m}`);
      H.setActiveProfile(params.m, id, this.actor(who));
      return { ok: true, active: id };
    }, 'admin');
    // 0.24.5: the dispatcher MCP (scope sessions) lists a machine's profiles (ids and names only, never the logins) and
    // switches the active one - the account new sessions, orders and routines without their own profile start on
    this.on('GET', '/api/machines/:m/profiles/brief', async ({ params, who }) => {
      const list = await call(who, params.m, 'profiles.list', {});
      return { machine: params.m, active: H.activeProfile(params.m), profiles: (list.profiles || []).map((p: any) => ({ id: p.id, name: p.name ?? null, isDefault: !!p.isDefault })) };
    }, 'sessions');
    this.on('POST', '/api/machines/:m/profiles/active/set', async ({ params, body, who }) => {
      const id = String(body?.id || '');
      const list = await call(who, params.m, 'profiles.list', {});
      if (!(list.profiles || []).some((p: any) => p.id === id)) throw new HttpError(400, 'PARAMS', `no profile ${id} on ${params.m} (profiles: ${(list.profiles || []).map((p: any) => p.id).join(', ')})`);
      const was = H.activeProfile(params.m);
      H.setActiveProfile(params.m, id, this.actor(who));
      return { ok: true, machine: params.m, active: id, was };
    }, 'sessions');
    this.on('POST', '/api/machines/:m/profiles/:id/rename', async ({ params, body, who }) => call(who, params.m, 'profiles.rename', { id: params.id, name: body?.name }), 'admin');
    this.on('POST', '/api/machines/:m/profiles/:id/login', async ({ params, body, who }) => call(who, params.m, 'profiles.login', { id: params.id, tool: body?.tool }), 'admin');
    this.on('POST', '/api/machines/:m/profiles/:id/remove', async ({ params, body, who }) => {
      const r = await call(who, params.m, 'profiles.remove', { id: params.id, confirm: body?.confirm === true });
      if (H.activeProfile(params.m) === params.id) H.setActiveProfile(params.m, 'default', this.actor(who));
      return r;
    }, 'admin');
    // 0.23.43: a file the session names, for the panel's preview - panel users only (scope admin: no service tokens,
    // no paired devices). The agent decides what may be read (working folders, no keys - agent/src/files.mts).
    this.on('GET', '/api/machines/:m/sessions/:sid/file', async ({ params, query, req, res, who }) => {
      const path = query.get('path') || '';
      if (query.get('info') === '1') return call(who, params.m, 'sessions.file', { sessionId: params.sid, path, ...(query.get('prepare') === '1' ? { prepare: true } : {}) });
      // 0.24.2: speaker notes of a presentation
      if (query.get('notes') === '1') return call(who, params.m, 'sessions.file', { sessionId: params.sid, path, notes: true });
      // 0.27.7: a film or sound file plays in the panel - the player asks for parts (HTTP Range), the agent reads each
      if (query.get('stream') === '1') {
        const want = parseRange(String(req.headers.range || ''));
        if (!want) { res.writeHead(416, { 'content-type': 'text/plain' }); res.end('bad range'); return undefined; }
        let start = want.start, end = want.end;
        if (want.suffix !== null) {
          const i = await call(who, params.m, 'sessions.file', { sessionId: params.sid, path });
          start = Math.max(0, Number(i.size) - want.suffix); end = null;
        }
        let f: any;
        try { f = await call(who, params.m, 'sessions.file', { sessionId: params.sid, path, range: { start, end } }); }
        catch (e: any) { if (e instanceof HttpError && e.status === 400 && /outside the file/.test(e.message)) { res.writeHead(416, { 'content-type': 'text/plain' }); res.end('range outside the file'); return undefined; } throw e; }
        const data = Buffer.from(f.data || '', 'base64');
        res.writeHead(206, { ...fileHeaders(f, false), 'accept-ranges': 'bytes', 'content-range': `bytes ${f.start}-${f.end}/${f.size}`, 'content-length': String(data.length) });
        res.end(data);
        return undefined;
      }
      const f = await call(who, params.m, 'sessions.file', { sessionId: params.sid, path, content: true });
      res.writeHead(200, fileHeaders(f, query.get('download') === '1'));
      res.end(Buffer.from(f.data || '', 'base64'));
    }, 'admin');
    // 0.26.5: render an .html file in the preview: the agent checks the file, the hub answers with a capability address
    this.on('POST', '/api/machines/:m/sessions/:sid/page', async ({ params, body, who }) => {
      const f = await call(who, params.m, 'sessions.file', { sessionId: params.sid, path: body?.path });
      if (!isAbsolutePage(f.path)) throw new HttpError(400, 'PARAMS', 'Only an .html file is shown as a page.');
      return this.pages.issue(params.m, params.sid, f.path, body?.web === true);
    }, 'admin');
    this.on('POST', '/api/machines/:m/sessions/:sid/reveal', async ({ params, body, who }) => call(who, params.m, 'sessions.reveal', { sessionId: params.sid, path: body?.path, mode: body?.mode === 'open' ? 'open' : 'reveal' }), 'admin');
    // clear / rename (0.14.0): /clear from the panel and naming a session (Claude Code /rename)
    for (const [path, method] of [['send', 'sessions.send'], ['interrupt', 'sessions.interrupt'], ['set', 'sessions.set'], ['restart', 'sessions.restart'], ['kill', 'sessions.kill'], ['clear', 'sessions.clear'], ['rename', 'sessions.rename'], ['clear-draft', 'sessions.clearDraft']] as const) {
      this.on('POST', `/api/machines/:m/sessions/:sid/${path}`, async ({ params, body, who }) => {
        if (who.kind === 'device') {
          // 0.26.11 (owner decision): restart (same conversation, no changes) and /clear from the phone's session menu;
          // confirmed on the device (respond scope + confirm, checked above), audited like every device request
          if (method === 'sessions.restart') return call(who, params.m, method, { sessionId: params.sid, changes: {}, confirm: true });
          if (method === 'sessions.clear') return call(who, params.m, method, { sessionId: params.sid, confirm: true });
          // 0.26.12 (owner, 6.12): closing from the phone too - the panel's Close (the session only, never its order)
          if (method === 'sessions.kill') return call(who, params.m, method, { sessionId: params.sid });
          // 0.25.4: Codex gets uploaded images natively (checked in hub.call: up to six, a writable Longhall thread)
          const images = Array.isArray(body?.images) && body.images.length ? body.images : null;
          if (typeof body?.text !== 'string' || (!body.text.trim() && !images) || body.text.length > 32000 || body.text.trimStart().startsWith('/') || /[\x00-\x08\x0b-\x1f\x7f]/.test(body.text)) throw new HttpError(400, 'PARAMS', 'Send a plain message of 1–32000 characters.');
          const msg = { text: body.text, confirm: body.confirm === true, ...(images ? { images } : {}) };
          // 0.25.8: phone messages take the panel's way through the session inbox (queued while the session cannot
          // take them, delivered in order); the hub picks the mode from the session, never from the phone's body
          if (method === 'sessions.send') return this.inbox.send(who, { actor: this.actor(who), service: false }, params.m, params.sid, { ...msg, queue: true }, p => call(who, params.m, method, p));
          return call(who, params.m, method, { ...msg, sessionId: params.sid });
        }
        // 0.16.3: a message for a session with an open dialog is queued on the hub (service tokens by default, the
        // panel with queue: true) and delivered once the dialog is closed; never typed into the dialog
        if (method === 'sessions.send') return this.inbox.send(who, { actor: this.actor(who), service: who.kind === 'service' }, params.m, params.sid, body || {}, p => call(who, params.m, method, p));
        return call(who, params.m, method, { ...body, sessionId: params.sid });
      }, 'sessions');
    // 0.27.4: stop the background shells, tasks and agents of an idle Claude Code session (the user's decision in the
    // panel's dialog; never a service token or a phone)
    this.on('POST', '/api/machines/:m/sessions/:sid/stop-background', async ({ params, body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'Stopping background work is available only in the web panel');
      return call(who, params.m, 'sessions.stopBackground', { sessionId: params.sid, confirm: body?.confirm === true });
    }, 'admin');
    this.on('POST', '/api/machines/:m/sessions/:sid/limit-resume', async ({ params, body }) => {
      if (typeof body?.enabled !== 'boolean') throw new HttpError(400, 'PARAMS', 'enabled: true or false');
      if (!this.limitResume.setEnabled(params.m, params.sid, body.enabled)) throw new HttpError(409, 'STATE', 'this session is not stopped on a limit');
      return { ok: true, enabled: body.enabled };
    }, 'admin');
    this.on('GET', '/api/machines/:m/sessions/:sid/inbox', async ({ params }) => this.inbox.list(params.m, params.sid));
    // 0.16.11: what the dispatcher (and other non-panel senders) sent to this session in the last 14 days
    this.on('GET', '/api/machines/:m/sessions/:sid/relayed', async ({ params }) => ({ messages: this.db.relayedSends(params.m, params.sid, new Date(Date.now() - 14 * 86400e3).toISOString()) }));
    this.on('POST', '/api/inbox/:id/cancel', async ({ params, who }) => this.inbox.cancel(Number(params.id), this.actor(who), who.kind === 'device'), 'admin');
    }
    // TUI dialog: panel admins or explicitly allowed, confirmed device responses; never service tokens.
    // prompt cache state (since 0.7.0): warm / expired, estimated full context rewrite, idle compaction
    this.on('GET', '/api/machines/:m/sessions/:sid/cache', async ({ params, who }) => {
      const h = await call(who, params.m, 'sessions.history', { sessionId: params.sid, limit: 400 });
      return { sessionId: params.sid, at: new Date().toISOString(), ...this.usage.cacheStateOf(h.entries || []), calibration: this.usage.calib() };
    });
    this.on('POST', '/api/machines/:m/sessions/:sid/agy-decision', async ({ params, body, who }) => {
      // 0.25.2: a person in the web panel, or a paired phone with the respond scope (the device gate already required confirm: true)
      if (who.kind !== 'web' && who.kind !== 'device') throw new HttpError(403, 'FORBIDDEN', 'Antigravity decisions are available only in the web panel and on paired phones');
      return H.call({ actor: this.actor(who), agyPanel: AGY_PANEL_DECISION }, params.m, 'sessions.agyRespond', { sessionId: params.sid, dialogId: body.dialogId, decision: body.decision, confirm: body.confirm === true });
    });
    this.on('GET', '/api/machines/:m/sessions/:sid/dialog', async ({ params, who }) => call(who, params.m, 'sessions.dialog', { sessionId: params.sid }));
    this.on('POST', '/api/machines/:m/sessions/:sid/upload', async ({ params, body, who }) => call(who, params.m, 'sessions.upload', { sessionId: params.sid, mediaType: body.mediaType, data: body.data }));
    this.on('POST', '/api/machines/:m/sessions/:sid/dialog', async ({ params, body, who }) => {
      if (who.kind === 'device') {
        const { dialog } = await call(who, params.m, 'sessions.dialog', { sessionId: params.sid });
        if (!dialog || dialog.id !== body.dialogId || !['question', 'permission', 'plan'].includes(dialog.kind) || body.keys || body.text !== undefined || !dialog.options.some((o: any) => o.key === body.key && !o.needsText)) throw new HttpError(409, 'STATE', 'Dialog changed or requires the terminal.');
      }
      // 0.16.23: text for a field of a settings screen (/permissions), checked by the agent
      return call(who, params.m, 'sessions.answerDialog', { sessionId: params.sid, dialogId: body.dialogId, key: body.key, ...(Array.isArray(body.keys) ? { keys: body.keys } : {}), ...(body.text !== undefined ? { text: body.text, submit: body.submit === true } : {}), confirm: body.confirm === true });
    });
    this.on('GET', '/api/machines/:m/sessions/:sid/worktree', async ({ params, who }) => call(who, params.m, 'worktree.status', { sessionId: params.sid }));
    this.on('POST', '/api/machines/:m/sessions/:sid/worktree/remove', async ({ params, body, who }) => call(who, params.m, 'worktree.remove', { sessionId: params.sid, force: body.force === true }), 'sessions');
    // roles (roles.list from the agents)
    this.on('GET', '/api/machines/:m/roles', async ({ params, who }) => call(who, params.m, 'roles.list', {}));
    this.on('GET', '/api/roles', async ({ who }) => {
      const out: Record<string, any> = {};
      await Promise.all([...H.machines.values()].map(async m => {
        if (m.conn.status !== 'online') { out[m.def.name] = { error: 'offline', roles: [] }; return; }
        try { out[m.def.name] = await call(who, m.def.name, 'roles.list', {}); } catch (e: any) { out[m.def.name] = { error: e.message, roles: [] }; }
      }));
      return { machines: out };
    });
    // orders board
    const O = this.orders;
    const oid = (p: Record<string, string>) => { const n = Number(String(p.id).replace(/^#/, '')); if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'PARAMS', 'order id: a number'); return n; };
    this.on('GET', '/api/orders', async ({ query }) => ({ orders: O.list({ status: query.get('status') || undefined, all: query.get('all') === '1' }) }));
    this.on('POST', '/api/orders', async ({ body, who }) => {
      const o = O.create(body, this.actor(who), this.createdBy(who, body));
      if (body.start !== true) return { order: o };
      // 0.16.11: the order exists even when its start fails - the answer says so (with its number) instead of an
      // error, so a retry does not create a second order
      try { return await O.start(o.id, this.actor(who)); }
      catch (e: any) { return { order: O.get(o.id), started: false, startError: { code: e?.code || 'ERROR', message: e?.message || String(e) }, note: `Order #${o.id} was created; starting it failed. Do not create it again - check order #${o.id} (it may still start) or start it with orders start.` }; }
    }, 'orders');
    this.on('GET', '/api/orders/:id', async ({ params }) => O.get(oid(params)));
    this.on('GET', '/api/orders/:id/usage', async ({ params, who }) => O.usageOf(oid(params), this.actor(who)));
    this.on('POST', '/api/orders/:id/update', async ({ params, body, who }) => ({ order: O.update(oid(params), body, this.actor(who)) }), 'orders');
    this.on('POST', '/api/orders/:id/start', async ({ params, who }) => O.start(oid(params), this.actor(who)), 'orders');
    this.on('POST', '/api/orders/:id/restart', async ({ params, who }) => O.restart(oid(params), this.actor(who)), 'orders');
    this.on('POST', '/api/orders/:id/move', async ({ params, body, who }) => ({ order: O.move(oid(params), String(body.status || ''), this.actor(who), body.note) }), 'orders');
    this.on('POST', '/api/orders/:id/cancel', async ({ params, body, who }) => O.finish(oid(params), 'cancelled', this.actor(who), { killSession: body.killSession, note: body.note }), 'orders');
    this.on('POST', '/api/orders/:id/close', async ({ params, body, who }) => O.finish(oid(params), 'done', this.actor(who), { killSession: body.killSession, note: body.note }), 'orders');
    // Longhall routines (0.15.4: the external routines view - crontab and source plugins - was removed)
    const R = this.routines;
    // 0.15.1: a service token (dispatcher MCP) sees environment names and whether steps exist, never values or commands
    const forWho = <T extends { session?: any } | null>(who: Principal, v: T): T => (who.kind === 'service' ? routineForService(v) : v);
    this.on('GET', '/api/routines', async ({ who }) => ({ routines: R.list().map(x => forWho(who, x)), limit: this.limits.current(), tz: this.tz }));
    this.on('GET', '/api/routines/awaiting', async () => ({ awaiting: R.awaitingCount() })); // 0.29.8: the panel's count without the list
    this.on('GET', '/api/routines/cron', async ({ query }) => R.preview(String(query.get('cron') || ''), query.get('tz')));
    // 0.16.26: create / update / delete also for a service token with the orders scope (the dispatcher MCP) - only when
    // the user turned on "Dispatcher: manage routines", with the limits enforced in RoutineService; the dispatcher's
    // `confirm` (the user agreed) and `dryRun` (preview: nothing is saved) travel in the body
    const wopts = (body: any) => ({ confirm: body?.confirm === true, dryRun: body?.dryRun === true, promptContent: body?.promptContent });
    this.on('POST', '/api/routines', async ({ body, who }) => {
      const res: any = await R.create(body, this.actor(who), wopts(body));
      return { ...res, routine: forWho(who, res.routine) };
    }, 'orders');
    // 0.15.0: the prompt file of a session routine (read: fresh from the armory or the snapshot; write: admin, armory file + snapshot)
    this.on('GET', '/api/routines/:id/prompt', async ({ params, who }) => R.readPrompt(params.id, this.actor(who)));
    this.on('POST', '/api/routines/:id/prompt', async ({ params, body, who }) => ({ ...(await R.writePrompt(params.id, body.content, this.actor(who))), routine: R.get(params.id) }));
    this.on('GET', '/api/routines/:id', async ({ params, who }) => ({ routine: forWho(who, R.get(params.id)) }));
    this.on('POST', '/api/routines/:id/update', async ({ params, body, who }) => {
      const res: any = await R.update(params.id, body, this.actor(who), wopts(body));
      return { ...res, routine: forWho(who, res.routine) };
    }, 'orders');
    this.on('POST', '/api/routines/:id/delete', async ({ params, body, who }) => R.remove(params.id, this.actor(who), wopts(body)), 'orders');
    // 0.16.26: the user approves the dispatcher's changes of steps, allow rules and environment - in the web panel only
    this.on('POST', '/api/routines/:id/approve', async ({ params, body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'only the user in the web panel can approve the dispatcher\'s routine changes');
      return { routine: R.approve(params.id, this.actor(who), body?.changedAt) };
    });
    this.on('POST', '/api/routines/:id/run', async ({ params, who }) => ({ run: await R.runNow(params.id, this.actor(who)), routine: forWho(who, R.get(params.id)) }), 'orders');
    this.on('POST', '/api/routines/:id/enable', async ({ params, who }) => ({ routine: forWho(who, R.setEnabled(params.id, true, this.actor(who))) }), 'orders');
    this.on('POST', '/api/routines/:id/disable', async ({ params, who }) => ({ routine: forWho(who, R.setEnabled(params.id, false, this.actor(who))) }), 'orders');
    // weekly limit for routine policies; test override for the admin only, with expiry
    this.on('GET', '/api/limits', async ({ query }) => { if (query.get('refresh') === '1') await this.limits.poll(); return this.limits.current(query.get('limit') || undefined); });
    // plan limits of every provider (0.13.0): reconciled from all machines; probe=auto starts the probes whose
    // limits are older than 5 minutes (not awaited - the panel polls while `probing` is not empty)
    this.on('GET', '/api/limits/all', async ({ query, who }) => {
      // 0.26.12: a device reads what the hub already has (no refresh, no probes)
      const device = who.kind === 'device';
      if ((!device && query.get('refresh') === '1') || !this.limits.polledAt()) await this.limits.poll();
      const probing = !device && query.get('probe') === 'auto' ? this.limits.scheduleProbes('demand') : [];
      return this.limits.view(Date.now(), probing);
    });
    // a probe now (admin only; still never two at once and at least 2 minutes apart)
    this.on('POST', '/api/limits/probe', async ({ body, who }) => {
      const provider = String(body.provider || '');
      if (!PROVIDERS.includes(provider)) throw new HttpError(400, 'PARAMS', `provider: ${PROVIDERS.join(' | ')}`);
      const r = await this.limits.probe(provider, 'force');
      this.db.audit({ actor: this.actor(who), machine: r.status.machine, method: 'limits.probe', params: { provider }, ok: !!r.run && r.run.status === 'ok', result: { started: r.started, status: r.run?.status ?? null, reason: r.reason, readings: r.run?.readings.length ?? 0 }, error: r.run && r.run.status !== 'ok' ? r.run.error || r.run.status : r.reason || undefined });
      return { started: r.started, reason: r.reason, status: r.status, result: r.run ? { status: r.run.status, error: r.run.error, readings: r.run.readings.length, at: r.run.at } : null, view: this.limits.view() };
    });
    this.on('POST', '/api/limits/override', async ({ body, who }) => {
      const pct = body.pct === null || body.pct === undefined ? null : Number(body.pct);
      if (pct !== null && !(pct >= 0 && pct <= 100)) throw new HttpError(400, 'PARAMS', 'pct: 0-100 or null');
      const o = this.limits.setOverride(pct, Number(body.minutes) || 10);
      this.db.audit({ actor: this.actor(who), method: 'limits.override', params: { pct, minutes: body.minutes }, ok: true, result: o });
      return { override: o, current: this.limits.current() };
    });
    // pinned sessions in the sidebar (0.16.1): one list on the hub (same on every device), keys "machine/sessionId"
    // 0.16.9: dispatcher settings - read by anyone with read access (the MCP reports them), changed only by the user in
    // the web panel (never by a bearer, service or device token), audited
    this.on('GET', '/api/settings/dispatcher', async () => this.hub.dispatcherSettings());
    this.on('POST', '/api/settings/dispatcher', async ({ body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'only the user in the web panel can change the dispatcher settings');
      if (body?.codexFullAccess !== undefined && typeof body.codexFullAccess !== 'boolean') throw new HttpError(400, 'PARAMS', 'codexFullAccess: true | false');
      if (body?.defaultMode !== undefined && !DISPATCHER_DEFAULT_MODES.includes(body.defaultMode)) throw new HttpError(400, 'PARAMS', `defaultMode: one of ${DISPATCHER_DEFAULT_MODES.join(', ')}`);
      if (body?.agyAuto !== undefined && typeof body.agyAuto !== 'boolean') throw new HttpError(400, 'PARAMS', 'agyAuto: true | false');
      if (body?.manageRoutines !== undefined && typeof body.manageRoutines !== 'boolean') throw new HttpError(400, 'PARAMS', 'manageRoutines: true | false');
      if (body?.codexFullAccess === undefined && body?.defaultMode === undefined && body?.agyAuto === undefined && body?.manageRoutines === undefined) throw new HttpError(400, 'PARAMS', 'codexFullAccess, defaultMode, agyAuto or manageRoutines is required');
      const prev = this.hub.dispatcherSettings();
      const next = { codexFullAccess: body.codexFullAccess ?? prev.codexFullAccess, defaultMode: body.defaultMode ?? prev.defaultMode, agyAuto: body.agyAuto ?? prev.agyAuto, manageRoutines: body.manageRoutines ?? prev.manageRoutines, changedAt: new Date().toISOString(), changedBy: this.actor(who) };
      this.db.kvSet(DISPATCHER_SETTINGS_KEY, next);
      const changed: any = {};
      if (next.codexFullAccess !== prev.codexFullAccess) changed.codexFullAccess = { was: prev.codexFullAccess, now: next.codexFullAccess };
      if (next.defaultMode !== prev.defaultMode) changed.defaultMode = { was: prev.defaultMode, now: next.defaultMode };
      if (next.agyAuto !== prev.agyAuto) changed.agyAuto = { was: prev.agyAuto, now: next.agyAuto };
      if (next.manageRoutines !== prev.manageRoutines) changed.manageRoutines = { was: prev.manageRoutines, now: next.manageRoutines };
      this.db.audit({ actor: this.actor(who), method: 'settings.dispatcher', params: { codexFullAccess: next.codexFullAccess, defaultMode: next.defaultMode, agyAuto: next.agyAuto, manageRoutines: next.manageRoutines, changed }, ok: true });
      this.hub.emit('event', { type: 'settings', key: 'dispatcher' });
      return next;
    });
    // 0.16.30: display settings (names: norse | english; 0.18.5: recent = rows of "Recent" in the tree) - read by the
    // panel, the PWA and Android (device read scope), changed only by the user in the web panel (one or both fields), audited
    // 0.18.22: the limit on sessions Jarl and other sessions start (Settings > Dispatcher); changed only in the web panel
    this.on('GET', '/api/settings/sessions', async () => ({ ...this.hub.limits.settings(), counted: this.hub.limits.counted(), perMachine: this.hub.limits.perMachine() }));
    this.on('POST', '/api/settings/sessions', async ({ body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'only the user in the web panel can change the session limit');
      const err = limitErrors(body);
      if (err) throw new HttpError(400, 'PARAMS', err);
      const prev = this.hub.limits.settings();
      const next = { max: body.max ?? prev.max, windowMin: body.windowMin ?? prev.windowMin, exempt: body.exempt ?? prev.exempt, changedAt: new Date().toISOString(), changedBy: this.actor(who) };
      this.db.kvSet(SESSION_LIMIT_KEY, next);
      this.db.audit({ actor: this.actor(who), method: 'settings.sessions', params: { was: { max: prev.max, windowMin: prev.windowMin, exempt: prev.exempt }, now: { max: next.max, windowMin: next.windowMin, exempt: next.exempt } }, ok: true });
      return { ...this.hub.limits.settings(), counted: this.hub.limits.counted(), perMachine: this.hub.limits.perMachine() };
    });
    // 0.20.0: onboarding (the setup page): read like other settings; steps, finish and reopen only by the user in the
    // web panel; started only by the installer with the admin token (idempotent, never reopens a finished one)
    // 0.26.0: Settings > Hub - where the hub runs and the move to another server (the installer's `hub move`), web panel only
    this.on('GET', '/api/hub/placement', async () => this.placement.placement(), 'admin');
    this.on('POST', '/api/hub/move/check', async ({ body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'only the user in the web panel can move the hub');
      const r = await this.placement.check(body);
      this.db.audit({ actor: this.actor(who), method: 'hub.move.check', params: { target: body?.target, sshPort: body?.sshPort ?? 22, trustHost: !!body?.trustHost, ok: !!r?.ok, need: r?.need ?? null }, ok: true });
      return r;
    }, 'admin');
    this.on('POST', '/api/hub/move/start', async ({ body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'only the user in the web panel can move the hub');
      const r = this.placement.start(body);
      this.db.audit({ actor: this.actor(who), method: 'hub.move.start', params: { target: body?.target, sshPort: body?.sshPort ?? 22, acceptManualWork: body?.acceptManualWork === true }, ok: true });
      return r;
    }, 'admin');
    this.on('GET', '/api/onboarding', async () => this.onboarding.view());
    this.on('POST', '/api/onboarding', async ({ body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'only the user in the web panel can change the onboarding');
      const v = this.onboarding.update(body, this.actor(who));
      this.hub.emit('event', { type: 'settings', key: 'onboarding', pending: v.pending });
      return v;
    });
    this.on('POST', '/api/onboarding/start', async ({ who }) => {
      if (who.kind !== 'token') throw new HttpError(403, 'FORBIDDEN', 'only the installer (admin token) can start the onboarding');
      return this.onboarding.start(this.actor(who));
    });
    this.on('GET', '/api/settings/display', async () => this.hub.displaySettings());
    this.on('POST', '/api/settings/display', async ({ body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'only the user in the web panel can change the display settings');
      if (body?.names === undefined && body?.recent === undefined) throw new HttpError(400, 'PARAMS', 'names or recent');
      if (body.names !== undefined && !NAME_STYLES.includes(body.names)) throw new HttpError(400, 'PARAMS', `names: one of ${NAME_STYLES.join(', ')}`);
      if (body.recent !== undefined && !isRecentCount(body.recent)) throw new HttpError(400, 'PARAMS', `recent: a whole number ${RECENT_MIN}-${RECENT_LIMIT}`);
      const prev = this.hub.displaySettings();
      const next = { names: body.names ?? prev.names, recent: body.recent ?? prev.recent, changedAt: new Date().toISOString(), changedBy: this.actor(who) };
      this.db.kvSet(DISPLAY_SETTINGS_KEY, next);
      const changed: any = {};
      if (next.names !== prev.names) changed.names = { was: prev.names, now: next.names };
      if (next.recent !== prev.recent) changed.recent = { was: prev.recent, now: next.recent };
      this.db.audit({ actor: this.actor(who), method: 'settings.display', params: { names: next.names, recent: next.recent, changed }, ok: true });
      this.hub.emit('event', { type: 'settings', key: 'display', names: next.names, recent: next.recent });
      return this.hub.displaySettings();
    });
    this.on('GET', '/api/settings/coordinator', async ({ who }) => ({ selection: this.hub.coordinatorSelection(), canChoose: who.kind === 'web' }));
    this.on('POST', '/api/settings/coordinator', async ({ body, who }) => {
      if (who.kind !== 'web') throw new HttpError(403, 'FORBIDDEN', 'only the user in the web panel can choose the active Jarl');
      return { selection: await this.hub.chooseCoordinator(this.actor(who), body), canChoose: true };
    });
    this.on('GET', '/api/pins', async () => ({ pins: this.db.kvGet<string[]>('pins') || [] }));
    this.on('POST', '/api/pins', async ({ body }) => {
      const key = String(body?.key || '');
      if (!/^[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._:-]{1,128}$/.test(key)) throw new HttpError(400, 'PARAMS', 'key: machine/sessionId');
      const cur = (this.db.kvGet<string[]>('pins') || []).filter(k => k !== key);
      const pins = body?.pinned === false ? cur : [...cur, key].slice(-50);
      this.db.kvSet('pins', pins);
      this.hub.emit('event', { type: 'pins', pins });
      return { pins };
    });
    // 0.23.32: only a person looking at the panel sees a session
    this.on('POST', '/api/seen', async ({ body, who }) => {
      // 0.25.3: also a paired phone that opens the session in the app (device read scope)
      if (who.kind !== 'web' && who.kind !== 'device') throw new HttpError(403, 'FORBIDDEN', 'only the web panel or a paired phone marks a session as seen');
      const { machine, sessionId } = body || {};
      if (typeof machine !== 'string' || typeof sessionId !== 'string' || !machine || !sessionId) throw new HttpError(400, 'PARAMS', 'machine and sessionId');
      return { changed: this.hub.markSeen(machine, sessionId) };
    });
    this.on('GET', '/api/notifications', async ({ query }) => ({ notifications: this.notifier.list(Number(query.get('limit') || 50)), sinks: this.notifier.sinks.map(s => s.name) }));
    this.on('GET', '/api/permissions', async () => ({ requests: [...H.machines.values()].flatMap(m => [...m.perms.values()].map(p => ({ machine: m.def.name, ...p }))) }));
    this.on('POST', '/api/machines/:m/permissions/:id/respond', async ({ params, body, who }) => {
      if (who.kind === 'device') {
        if (!['allow', 'deny'].includes(body?.decision)) throw new HttpError(400, 'PARAMS', 'Devices can allow once or deny.');
        return call(who, params.m, 'permissions.respond', { id: params.id, decision: body.decision, answers: body.answers, message: body.message, mode: 'default' });
      }
      // 0.23.4 (contract C2 section 5): answer a question form on another model - only agents that announce it (an older
      // agent would ignore `model` and let the turn continue on the current model)
      if (body?.model !== undefined && body?.model !== null) {
        const m = H.get(params.m);
        if (m.conn.status !== 'online') throw new HttpError(503, 'OFFLINE', `${params.m} is offline`);
        if (!(m.conn.info?.features || []).includes(ANSWER_ON_MODEL_FEATURE)) throw new HttpError(501, 'UNSUPPORTED', `${params.m}: the agent cannot answer on another model (it does not announce ${ANSWER_ON_MODEL_FEATURE}) - upgrade it`);
        if (typeof body.model !== 'string' || !body.model.trim()) throw new HttpError(400, 'PARAMS', 'model: a model as the session\'s /model menu offers it');
      }
      return call(who, params.m, 'permissions.respond', { ...body, id: params.id });
    });
    this.on('GET', '/api/machines/:m/mcp', async ({ params, query, who }) => call(who, params.m, 'mcp.list', { dir: query.get('dir') }));
    this.on('POST', '/api/machines/:m/mcp', async ({ params, body, who }) => call(who, params.m, 'mcp.add', { dir: body.dir, scope: body.scope, name: body.name, config: body.config }));
    this.on('POST', '/api/machines/:m/mcp/remove', async ({ params, body, who }) => call(who, params.m, 'mcp.remove', { dir: body.dir, scope: body.scope, name: body.name }));
    this.on('POST', '/api/machines/:m/rpc', async ({ params, body, who }) => call(who, params.m, String(body.method || ''), body.params || {}));
    this.on('GET', '/api/codex/limits', async ({ query }) => this.codex.limits(query.get('refresh') === '1'));
    this.on('GET', '/api/codex/usage', async ({ query }) => this.codex.usage(Number(query.get('days') || 7), query.get('refresh') === '1'));
    this.on('GET', '/api/machines/:m/codex/status', async ({ params, who }) => call(who, params.m, 'codex.status', {}));
    this.on('GET', '/api/machines/:m/codex/models', async ({ params, who }) => call(who, params.m, 'codex.models', {}));
    this.on('GET', '/api/machines/:m/antigravity/models', async ({ params, who }) => call(who, params.m, 'antigravity.models', {}));
    this.on('GET', '/api/usage', async ({ query }) => this.usage.report(Math.max(1, Math.min(Number(query.get('days') || 7), 30)), query.get('refresh') === '1', query.get('wait') === '1'));
    this.on('GET', '/api/usage/calibration', async () => this.usage.calib());
    // limit week history (90 days from all machines): refresh=1 recomputes in the background, wait=1 waits for the result
    this.on('GET', '/api/usage/history', async ({ query }) => {
      if (query.get('wait') === '1') return { ok: true, ...(await this.usage.history()) };
      if (query.get('refresh') === '1') this.usage.history().catch(() => {});
      return { ok: true, pending: this.usage.historyRunning() };
    });
    this.on('GET', '/api/audit', async ({ query }) => ({ rows: this.db.auditList(Number(query.get('limit') || 100), query.get('machine') || undefined) }));
    const relay = new RelayService(this.db, H);
    this.on('POST', '/api/machines/:m/sessions/:sid/relay', async ({ params, body, who }) => relay.send(who, params.m, params.sid, body), 'relay');
    this.on('GET', '/api/relays', async () => ({ relays: this.db.relays() }));
    this.on('GET', '/api/machines/:m/sessions/:sid/relays', async ({ params }) => ({ relays: this.db.relays(params.m, params.sid) }));
    this.on('GET', '/api/relays/:id', async ({ params, query }) => relay.verify(params.id, query.get('machine'), query.get('sessionId')));
    // 0.16.17: the team MCP of sessions Longhall starts (worker tokens: one session each) and the coordinator's links
    this.on('GET', '/api/worker/peers', async ({ who }) => ({ peers: this.worker.peers(who) }), 'worker');
    this.on('POST', '/api/worker/send', async ({ who, body }) => this.worker.send(who, body), 'worker');
    // 0.26.18: the plan limits of this session's account (its profile, or another one named) and its own usage
    this.on('GET', '/api/worker/limits', async ({ who, query }) => {
      const me = this.worker.self(who);
      const out: any = this.limitAlerts.view(me, { profile: query.get('profile'), machine: query.get('machine') });
      try { out.session = await this.usage.session(me.machine, me.s.sessionId, `service:${who.id}`); }
      catch (e: any) { out.session = null; out.sessionError = String(e?.message || e); }
      return out;
    }, 'worker');
    this.on('POST', '/api/worker/limit-alerts', async ({ who, body }) => this.limitAlerts.add(this.worker.self(who), body), 'worker');
    this.on('POST', '/api/worker/limit-alerts/cancel', async ({ who, body }) => this.limitAlerts.cancel(this.worker.self(who), body), 'worker');
    this.on('GET', '/api/worker/relays/:id', async ({ who, params }) => this.worker.relay(who, params.id), 'worker');
    // 0.23.9: the active coordinator relays a user decision with its own session token (checked live in RelayService)
    this.on('POST', '/api/worker/relay', async ({ who, body }) => relay.send(who, String(body?.machine || ''), String(body?.sessionId || ''), body), 'worker');
    this.on('GET', '/api/peers', async () => ({ links: this.worker.links() }));
    this.on('POST', '/api/peers/link', async ({ who, body }) => this.worker.link(this.actor(who), body), 'sessions');
    this.on('POST', '/api/peers/unlink', async ({ who, body }) => this.worker.link(this.actor(who), body, true), 'sessions');
    this.on('POST', '/api/relays/:id/revoke', async ({ params, body, who }) => relay.revoke(params.id, this.actor(who), body?.reason));
    this.armoryRoutes();
    this.projectRoutes();
  }

  /**
   * Armory (0.10.0). Inventory and previews are reads; armory file edits, deploys and drift actions need the `armory`
   * scope for a service token; enrolling nodes, registering armories and team members are admin (the user in the panel).
   */
  /** 0.17.0: projects = git repositories by remote, per machine (docs/projects.md). Reads for every reader, changes from the panel only. */
  private projectRoutes() {
    const P = this.projects;
    this.on('GET', '/api/projects', async ({ query }) => P.overview(query.get('refresh') === '1'));
    this.on('POST', '/api/projects/add', async ({ body }) => P.add(body), 'admin');
    this.on('POST', '/api/projects/update', async ({ body }) => P.update(body), 'admin');
    this.on('POST', '/api/projects/remove', async ({ body }) => P.remove(body), 'admin');
    this.on('POST', '/api/projects/node', async ({ body }) => P.setNode(body), 'admin');
    this.on('POST', '/api/projects/clone', async ({ body, who }) => P.clone(body, this.actor(who)), 'admin');
    this.on('POST', '/api/projects/roots', async ({ body }) => P.setRoots(body), 'admin');
    this.on('POST', '/api/projects/folders', async ({ body }) => P.setFolders(body), 'admin');
    // 0.23.30 local projects (a folder without a remote on one machine): folder picker, add / rename / remove, add a remote
    this.on('GET', '/api/projects/dirs', async ({ query }) => P.dirs(String(query.get('node') || ''), query.get('path'), query.get('hidden') === '1'), 'admin');
    this.on('POST', '/api/projects/local/add', async ({ body, who }) => P.localAdd(body, this.actor(who)), 'admin');
    this.on('POST', '/api/projects/local/update', async ({ body }) => P.localUpdate(body), 'admin');
    this.on('POST', '/api/projects/local/remove', async ({ body }) => P.localRemove(body), 'admin');
    this.on('POST', '/api/projects/local/remote', async ({ body, who }) => P.localRemote(body, this.actor(who)), 'admin');
    // 0.18.0: project skills (.claude/skills of each checkout): compare across machines, edit, copy without git, commit
    const S = this.projectSkills;
    // 0.19.0: the library view (sections, bindings, check against the deploy's desired state); read-only
    // 0.23.3: cached parts (contract C1 section 3); ?fresh=1 (or the older ?refresh=1) reads everything again
    this.on('GET', '/api/armory/library', async ({ query, who }) => this.armory.library(S, query.get('fresh') === '1' || query.get('refresh') === '1', this.actor(who)));
    // 0.23.0: bindings.json from the node mappings (preview without confirm, write with confirm; panel only) and the
    // skill visibility per machine, tool and project with snapshots in kv (library.visibility.<id>) to compare later
    this.on('POST', '/api/armory/library/bindings/init', async ({ body, who }) => this.armory.initBindings(body, this.actor(who)), 'admin');
    // 0.24.1: library skills kept in project repositories (mode repo): status (read), prepare a branch and accept from
    // the repository (admin: the user in the panel). The hub never pushes, merges or sends messages to sessions.
    this.on('GET', '/api/armory/library/repo/status', async ({ query, who }) => this.armory.repoStatusView({ project: query.get('project'), machine: query.get('machine'), fetch: query.get('fetch') === '1' }, this.actor(who)));
    this.on('POST', '/api/armory/library/repo/prepare', async ({ body, who }) => this.armory.repoPrepare(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/library/repo/accept', async ({ body, who }) => this.armory.repoAccept(body, this.actor(who)), 'admin');
    // 0.25.x (slice B5): editing the library from the panel - where items go (binding operations), a skill's files, a
    // role's skill list, the pending list of every machine and a deploy of all of them, imports with provenance and
    // "Connect to library". Reads for every reader; every write is the user's in the panel (admin), never a service
    // token: sessions propose changes (POST /api/armory/proposals).
    this.on('GET', '/api/armory/library/skill', async ({ query, who }) => this.armory.librarySkill({ section: query.get('section'), name: query.get('name') }, this.actor(who)));
    this.on('GET', '/api/armory/library/pending', async ({ query, who }) => this.armory.libraryPending(this.actor(who), { fresh: query.get('fresh') === '1' }));
    this.on('POST', '/api/armory/library/bindings', async ({ body, who }) => this.armory.editBindings(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/library/skill', async ({ body, who }) => this.armory.editSkill(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/library/role-skills', async ({ body, who }) => this.armory.editRoleSkills(body, this.actor(who)), 'admin');
    // 0.27.0: library agents (agents/<name>/AGENT.md): one agent with its file per tool, its edit (admin), and the
    // agents in the registered projects' .claude/agents (the source of "Connect to library" and imports)
    this.on('GET', '/api/armory/library/agent', async ({ query, who }) => this.armory.libraryAgent({ section: query.get('section'), name: query.get('name') }, this.actor(who)));
    this.on('POST', '/api/armory/library/agent', async ({ body, who }) => this.armory.editAgent(body, this.actor(who)), 'admin');
    this.on('GET', '/api/armory/library/project-agents', async ({ query, who }) => this.armory.projectAgentsView({ project: query.get('project') }, this.actor(who)));
    // 0.23.3 (contract C1): the project a role belongs to; the diff and the replacement of a hand-made copy of a library
    // skill in a project folder
    this.on('POST', '/api/armory/library/role-project', async ({ body, who }) => this.armory.editRoleProject(body, this.actor(who)), 'admin');
    // 0.23.4 (contract C2): built-in roles in the library (a file, a layer, a copy of a built-in skill into the layer),
    // the files and settings of any armory role, and the machines' local additions (<role>.local.md)
    this.on('GET', '/api/armory/library/builtin-file', async ({ query, who }) => this.armory.builtinFile({ role: query.get('role'), path: query.get('path'), machine: query.get('machine') }, this.actor(who)));
    this.on('POST', '/api/armory/library/builtin-customize', async ({ body, who }) => this.armory.builtinCustomize(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/library/builtin-skill-copy', async ({ body, who }) => this.armory.builtinSkillCopy(body, this.actor(who)), 'admin');
    this.on('GET', '/api/armory/library/role', async ({ query, who }) => this.armory.libraryRole({ section: query.get('section'), role: query.get('role') }, this.actor(who)));
    this.on('POST', '/api/armory/library/role', async ({ body, who }) => this.armory.editRole(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/library/role-settings', async ({ body, who }) => this.armory.editRoleSettings(body, this.actor(who)), 'admin');
    this.on('GET', '/api/armory/library/role-overlay', async ({ query, who }) => this.armory.roleOverlay({ role: query.get('role'), machine: query.get('machine') }, this.actor(who)));
    this.on('POST', '/api/armory/library/role-overlay', async ({ body, who }) => this.armory.writeRoleOverlay(body, this.actor(who)), 'admin');
    this.on('GET', '/api/armory/library/copy-diff', async ({ query, who }) => this.armory.copyDiff({ section: query.get('section'), name: query.get('name'), project: query.get('project'), machine: query.get('machine'), dir: query.get('dir') }, this.actor(who)));
    this.on('POST', '/api/armory/library/copy-replace', async ({ body, who }) => this.armory.copyReplace(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/library/deploy', async ({ body, who }) => this.armory.libraryDeploy(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/library/import', async ({ body, who }) => this.armory.importSkill(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/library/connect', async ({ body, who }) => this.armory.connectSkill(body, this.actor(who)), 'admin');
    this.on('GET', '/api/armory/library/visibility', async ({ query, who }) => this.armory.visibilityView(S, { refresh: query.get('refresh') === '1', compare: query.get('compare') }, this.actor(who)));
    this.on('GET', '/api/armory/library/visibility/snapshots', async () => this.armory.visibilitySnapshots());
    this.on('POST', '/api/armory/library/visibility/snapshot', async ({ body, who }) => this.armory.visibilitySnapshot(S, body, this.actor(who)), 'admin');
    this.on('GET', '/api/armory/project-skills', async ({ query, who }) => S.overview(query.get('refresh') === '1', this.actor(who)));
    this.on('GET', '/api/armory/project-skills/skill', async ({ query, who }) => S.read({ project: query.get('project'), node: query.get('node'), skill: query.get('skill'), dir: query.get('dir') }, this.actor(who)));
    this.on('POST', '/api/armory/project-skills/save', async ({ body, who }) => S.save(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/project-skills/copy', async ({ body, who }) => S.copy(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/project-skills/remove', async ({ body, who }) => S.remove(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/project-skills/commit', async ({ body, who }) => S.commit(body, this.actor(who)), 'admin');
    // 0.18.3: .agents/skills linked to .claude/skills; a project skill moved into a library (armory)
    this.on('POST', '/api/armory/project-skills/link', async ({ body, who }) => S.link(body, this.actor(who)), 'admin');
    this.on('POST', '/api/armory/project-skills/promote', async ({ body, who }) => S.promote(body, this.actor(who)), 'admin');
  }

  private armoryRoutes() {
    const A = this.armory;
    const actor = (who: Principal) => this.actor(who);
    const bool = (q: URLSearchParams, k: string) => q.get(k) === '1' || q.get(k) === 'true';
    this.on('GET', '/api/inventory', async ({ query, who }) => {
      const node = query.get('node');
      if (node) return { nodes: { [node]: await A.inventory(node, bool(query, 'refresh'), actor(who)) } };
      return A.inventoryAll(bool(query, 'refresh'), actor(who));
    });
    this.on('GET', '/api/inventory/diff', async ({ query, who }) => A.differences(bool(query, 'refresh'), actor(who)));
    this.on('GET', '/api/armory', async ({ who }) => A.overview(actor(who)));
    this.on('GET', '/api/armory/history', async ({ query }) => ({ rows: this.db.armoryHistory(Number(query.get('limit') || 100), { node: query.get('node') || undefined, armory: query.get('armory') || undefined }) }));
    this.on('POST', '/api/armory/armories', async ({ body, who }) => A.register(body, actor(who)));
    this.on('GET', '/api/armory/armories/:name', async ({ params, who }) => A.detail(params.name, actor(who)));
    this.on('POST', '/api/armory/armories/:name/update', async ({ params, body, who }) => A.update(params.name, body, actor(who)));
    this.on('POST', '/api/armory/armories/:name/remove', async ({ params, who }) => A.remove(params.name, actor(who)));
    this.on('GET', '/api/armory/armories/:name/file', async ({ params, query, who }) => A.readFile(params.name, String(query.get('path') || ''), actor(who)));
    this.on('POST', '/api/armory/armories/:name/file', async ({ params, body, who }) => A.writeFile(params.name, String(body.path || ''), body.content, actor(who), { encoding: body.encoding === 'base64' ? 'base64' : 'utf8' }), 'armory');
    this.on('POST', '/api/armory/armories/:name/file/remove', async ({ params, body, who }) => A.removeFile(params.name, String(body.path || ''), actor(who)), 'armory');
    this.on('GET', '/api/armory/nodes', async () => ({ nodes: A.nodes() }));
    this.on('GET', '/api/armory/pending', async ({ query, who }) => A.pending(actor(who), bool(query, 'refresh')));
    // 0.23.11: automatic deploy of skill and role changes - read by any reader, switched only by the panel or the
    // admin token (scope admin: never a service token), audited
    this.on('GET', '/api/armory/auto-deploy', async () => A.autoDeployView());
    this.on('POST', '/api/armory/auto-deploy', async ({ body, who }) => A.setAutoDeploy(body, actor(who)), 'admin');
    this.on('GET', '/api/armory/nodes/:node/desired', async ({ params, who }) => { const d = await A.desired(params.node, actor(who)); return { ...d, desired: { ...d.desired, skills: d.desired.skills.map(s => ({ name: s.name, armory: s.armory, hash: s.hash, files: s.files.map(f => f.path) })), dirs: d.desired.dirs.map(x => ({ rel: x.rel, armory: x.armory, hash: x.hash, files: x.files.map(f => f.path) })), libraryProjects: d.desired.libraryProjects?.map(e => ({ ...e, skills: e.skills.map(s => ({ ...s, files: s.files.map(f => f.path) })) })) } }; });
    this.on('GET', '/api/armory/nodes/:node/preview', async ({ params, query, who }) => A.preview(params.node, { only: query.get('only') ? String(query.get('only')).split(',') : undefined, takeOver: bool(query, 'takeOver'), overwriteDrift: bool(query, 'overwriteDrift') }, actor(who)));
    this.on('GET', '/api/armory/nodes/:node/status', async ({ params, who }) => A.status(params.node, actor(who)));
    this.on('POST', '/api/armory/nodes/:node/enroll', async ({ params, body, who }) => A.enroll(params.node, body, actor(who)));
    this.on('POST', '/api/armory/nodes/:node/unenroll', async ({ params, body, who }) => A.unenroll(params.node, actor(who), body));
    this.on('POST', '/api/armory/deploy', async ({ body, who }) => A.deploy(body, actor(who)), 'armory');
    this.on('GET', '/api/armory/drift', async ({ who }) => A.drift(actor(who)));
    this.on('POST', '/api/armory/nodes/:node/drift/accept', async ({ params, body, who }) => A.accept(params.node, String(body.item || ''), actor(who)), 'armory');
    this.on('POST', '/api/armory/nodes/:node/drift/overwrite', async ({ params, body, who }) => A.overwrite(params.node, String(body.item || ''), body, actor(who)), 'armory');
    this.on('POST', '/api/armory/skills/adopt', async ({ body, who }) => A.adoptSkill(body, actor(who)), 'armory');
    this.on('GET', '/api/armory/nodes/:node/skill', async ({ params, query, who }) => A.nodeSkill(params.node, String(query.get('path') || ''), actor(who)));
    this.on('POST', '/api/armory/skills/remove', async ({ body, who }) => A.removeNodeSkill(body, actor(who)), 'armory');
    // MCP servers in the canon (0.12.0): overview per node and tool, adopt (dry run without confirm), take over
    this.on('GET', '/api/armory/mcp', async ({ query, who }) => A.mcpOverview(actor(who), bool(query, 'refresh')));
    // adopt writes the node's secret store: admin only (the user in the panel), never a service token
    this.on('POST', '/api/armory/mcp/adopt', async ({ body, who }) => A.adoptMcp(body, actor(who)));
    this.on('POST', '/api/armory/mcp/takeover', async ({ body, who }) => A.takeOverMcp(body, actor(who)), 'armory');
    this.on('POST', '/api/armory/armories/:name/migrate', async ({ params, body, who }) => A.migrate(params.name, body, actor(who)), 'armory');
    // proposals (0.16.0): sessions propose (scope propose), the user decides in the panel (admin only - never a token)
    this.on('POST', '/api/armory/proposals', async ({ body, who }) => A.propose(body, actor(who)), 'propose');
    this.on('GET', '/api/armory/proposals', async ({ query }) => ({ proposals: A.proposals({ status: query.get('status') || undefined, limit: Number(query.get('limit') || 100) }) }));
    this.on('GET', '/api/armory/proposals/:id', async ({ params, who }) => A.proposalDetail(Number(params.id), actor(who)));
    this.on('POST', '/api/armory/proposals/:id/accept', async ({ params, body, who }) => A.acceptProposal(Number(params.id), body, actor(who)));
    this.on('POST', '/api/armory/proposals/:id/reject', async ({ params, body, who }) => A.rejectProposal(Number(params.id), body, actor(who)));
    this.on('POST', '/api/armory/proposals/:id/supersede', async ({ params, body, who }) => A.supersedeProposal(Number(params.id), body, actor(who)));
    this.on('GET', '/api/armory/approvals', async ({ query, who }) => A.approvals(bool(query, 'refresh'), actor(who)));
    this.on('POST', '/api/armory/approvals/promote', async ({ body, who }) => A.promote(body, actor(who)), 'armory');
    this.on('GET', '/api/teams', async ({ who }) => A.teams(actor(who)));
    this.on('POST', '/api/teams/:team/members', async ({ params, body, who }) => A.addMember(params.team, body, actor(who)));
    this.on('POST', '/api/teams/:team/members/:id/remove', async ({ params, who }) => A.removeMember(params.team, params.id, actor(who)));
    this.on('POST', '/api/teams/:team/mappings', async ({ params, body, who }) => A.setMapping(params.team, body, actor(who)), 'armory');
    this.on('GET', '/api/teams/:team/marketplace', async ({ params, who }) => A.buildMarketplace(params.team, actor(who), true));
    this.on('POST', '/api/teams/:team/marketplace', async ({ params, who }) => A.buildMarketplace(params.team, actor(who)), 'armory');
  }
}

/**
 * 0.23.43: headers of a previewed file. Nothing from it may run on the panel's origin: text, Markdown and HTML go as
 * plain text, SVG and everything else under a sandbox CSP; a PDF keeps no sandbox (browsers refuse their PDF viewer in
 * a sandbox), its scripts do not run in the viewers of Chrome and WebKit.
 */
/** 0.27.7: a `Range: bytes=` header of the panel's player: a start (and end), or the last N bytes; null = unusable. */
export function parseRange(h: string): { start: number; end: number | null; suffix: null } | { start: 0; end: null; suffix: number } | null {
  if (!h) return { start: 0, end: null, suffix: null };
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) return { start: 0, end: null, suffix: Number(m[2]) };
  const start = Number(m[1]), end = m[2] ? Number(m[2]) : null;
  if (!Number.isSafeInteger(start) || (end !== null && (!Number.isSafeInteger(end) || end < start))) return null;
  return { start, end, suffix: null };
}

export function fileHeaders(f: { name?: string; kind?: string; mediaType?: string }, download: boolean): Record<string, string> {
  const type = f.kind === 'image' && /^image\/(png|jpeg|gif|webp|svg\+xml|avif|bmp|x-icon)$/.test(f.mediaType || '') ? f.mediaType!
    : (f.kind === 'video' || f.kind === 'audio') && /^(video|audio)\/[\w.+-]+$/.test(f.mediaType || '') ? f.mediaType!
    : f.kind === 'pdf' || f.kind === 'office' ? 'application/pdf' : f.kind === 'text' || f.kind === 'markdown' ? 'text/plain; charset=utf-8' : 'application/octet-stream';
  const name = (f.kind === 'office' ? String(f.name || 'file').replace(/\.[^.]+$/, '') + '.pdf' : String(f.name || 'file')).replace(/[^\w .()+-]/g, '_').slice(0, 120);
  return {
    'content-type': type, 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff',
    'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${name}"`,
    ...(f.kind === 'pdf' || f.kind === 'office' ? {} : { 'content-security-policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'" }),
  };
}
