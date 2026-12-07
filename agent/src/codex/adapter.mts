// Codex tool adapter of the agent (protocol 3): inventory of Codex threads, conversation history and live tail from
// rollouts, per-thread token usage, the Codex rate-limit reading, and control of the threads Longhall starts through
// the Codex app-server protocol (new thread, send, interrupt, approvals as Longhall permission cards).
//
// Ownership: Longhall writes only to threads it started itself (a record under <stateDir>/codex/threads/<id>.json).
// Threads of Codex Desktop, the Codex TUI or `codex exec` are read-only: they are loaded in another process, and two
// processes driving one thread would interleave writes to the same rollout (one conversation = one process).
import { limitStopKind } from '../limitstop.mjs';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { RpcError, ERR } from '../rpc.mjs';
import type { PermissionQueue } from '../permissions.mjs';
import type { TranscriptEntry } from '../transcript.mjs';
import { AppServer, AppServerError } from './appserver.mjs';
import { PersistentAppServer, liveRuntimeOwner } from './runtime.mjs';
import { DEFAULT_PROFILE, PROFILE_ID, findProfile, ensureProfile, profileEnv, codexProfileHome } from '../profiles.mjs';
import { resolveCodexBinary, codexHome, CodexBinary } from './bin.mjs';
import { listRollouts, findRollout, threadNames, appendThreadName } from './threads.mjs';
import { fileCtx, readMeta, readCodexHistory, CodexFollower, tailState, TailState, rolloutUsage, normalizeLimit, CodexLimit, tokensOf, CodexTokens, zeroTokens, addTokens, ThreadMeta, CodexHistoryOpts } from './rollout.mjs';
import { codexSnapshotReadings } from '../limits/codex.mjs';
import type { LimitReading } from '../limits/model.mjs';
import { APPROVAL_POLICIES, SANDBOX_MODES, AskForApproval, SandboxMode, PINNED_CODEX_VERSION } from './protocol.mjs';
import { CodexEventLog, describeNotification, oneLine } from './eventlog.mjs';
import { COLLABORATION_VERSION, COLLABORATION_INSTRUCTIONS } from './collaboration.mjs';
import { codexImages } from './images.mjs';
import type { UserInput } from './protocol.mjs';

export interface CodexAgentConfig {
  /** false = the adapter is off (the agent reports Codex as disabled) */
  enabled: boolean;
  /** explicit path to the codex binary (otherwise PATH, then known install locations) */
  path: string | null;
  /** Codex home (default $CODEX_HOME or ~/.codex) */
  home: string | null;
  /** dedicated = the agent starts its own `codex app-server` (default); proxy = `codex app-server proxy` to a shared daemon */
  appServer: 'dedicated' | 'proxy' | 'persistent';
  /** threads modified within this many hours are listed (default 168 = 7 days since 0.15.2, before 24); `all` lists 30 days */
  listHours: number;
  /** the dedicated app-server stops after this many idle minutes (no running turn, no pending approval) */
  idleStopMin: number;
}

/** 0.15.2: a week of threads, so every thread of a directory shows in the tree (older ones fold under "Older"). */
export const DEFAULT_LIST_HOURS = 168;

export function codexConfig(raw: any): CodexAgentConfig {
  const c = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: c.enabled !== false,
    path: typeof c.path === 'string' && c.path ? c.path : null,
    home: typeof c.home === 'string' && c.home ? c.home : null,
    appServer: c.appServer === 'persistent' ? 'persistent' : c.appServer === 'proxy' ? 'proxy' : 'dedicated',
    listHours: Number(c.listHours) > 0 ? Number(c.listHours) : DEFAULT_LIST_HOURS,
    idleStopMin: Number(c.idleStopMin) > 0 ? Number(c.idleStopMin) : 10,
  };
}

/** A Codex thread started by Longhall (stored like a Claude session recipe). */
export interface CodexRecipe {
  skillLaunch?: string;
  clearedFrom?: string;
  clearedAt?: string;
  tool: 'codex';
  sessionId: string;
  machine?: string;
  cwd: string;
  name: string | null;
  model: string | null;
  effort: string | null;
  approvalPolicy: AskForApproval;
  sandbox: SandboxMode;
  createdAt: string;
  updatedAt?: string;
  createdBy?: string;
  orderId?: string;
  path?: string | null;
  /**
   * 0.15.2: settings changed in Longhall (sessions.set) that the thread has not used yet - sent as overrides with the
   * next `turn/start` (Codex keeps them for the following turns too) and removed once that turn started.
   */
  pending?: CodexPending;
  /** 0.16.1: closed in Longhall (Close session): unloaded from the app-server, shown as ended until a restart */
  closedAt?: string | null;
  restartedAt?: string;
  /** 0.17.4: a thread of another client (Codex Desktop, the TUI) taken over by Longhall: who owned it, when */
  takenOver?: { from: string; at: string };
  /**
   * 0.18.6: Longhall role (roles/<role>): its text, local overlay and skills go to Codex as `developerInstructions` of
   * thread/start and of every thread/resume; the coordinator alias, decision relay and team peers read it like a
   * Claude Code session's recipe.role.
   */
  role?: string | null;
  /**
   * 0.18.6: the role was given to a thread that had already started (sessions.set / restart changes): its history has
   * no role text, so the next turn/start carries it as an extra input item before the message (cleared once sent).
   */
  roleMessagePending?: boolean;
  collaborationVersion?: number;
  /**
   * 0.24.0: account profile (profiles.mts) whose Codex login runs the thread: its own app-server (CODEX_HOME of the
   * profile). Absent = the default profile (the machine's own login), as before profiles; "default" is never stored.
   */
  profile?: string | null;
}

/** The profile of a recipe (or of a `profile` param): null, absent, "" and "default" are the default profile. */
export const profileOfRecipe = (r: { profile?: string | null } | null | undefined): string => (r?.profile && r.profile !== DEFAULT_PROFILE ? r.profile : DEFAULT_PROFILE);

/** Settings of a Longhall Codex thread the panel can change (sessions.set). */
export interface CodexPending { model?: string; effort?: string; approvalPolicy?: AskForApproval; sandbox?: SandboxMode }
export const CODEX_SET_FIELDS = ['model', 'effort', 'approvalPolicy', 'sandbox'] as const;

/**
 * thread/start and thread/resume take the sandbox as a mode string ("workspace-write"); turn/start takes a policy
 * object (`sandboxPolicy`, verified against the codex-cli 0.166.0-alpha.5.1 schema: `{type: "readOnly"}`,
 * `{type: "workspaceWrite", writableRoots?, networkAccess?, ...}`, `{type: "dangerFullAccess"}`). Longhall sends the
 * mode's plain policy (no extra writable roots, network access off = Codex's defaults for that mode).
 */
export function sandboxPolicyOf(mode: SandboxMode): { type: 'readOnly' | 'workspaceWrite' | 'dangerFullAccess' } {
  return { type: mode === 'read-only' ? 'readOnly' : mode === 'danger-full-access' ? 'dangerFullAccess' : 'workspaceWrite' };
}

/**
 * Overrides of the next turn/start of a Longhall thread: the recipe's effort with every turn (as before), and the
 * settings changed in Longhall since the last turn (model, approvalPolicy, sandboxPolicy) - each "for this turn and
 * subsequent turns" in the app-server protocol.
 */
export function turnOverrides(r: Pick<CodexRecipe, 'effort' | 'pending'>): { effort?: string; model?: string; approvalPolicy?: AskForApproval; sandboxPolicy?: ReturnType<typeof sandboxPolicyOf> } {
  const p = r.pending || {};
  return {
    ...(r.effort ? { effort: r.effort } : {}),
    ...(p.model ? { model: p.model } : {}),
    ...(p.approvalPolicy ? { approvalPolicy: p.approvalPolicy } : {}),
    ...(p.sandbox ? { sandboxPolicy: sandboxPolicyOf(p.sandbox) } : {}),
  };
}

const MODEL_ID_RE = /^[A-Za-z0-9._:/-]{1,80}$/;
const ROLE_NAME_RE = /^[A-Za-z0-9_-]+$/;

/** Input of a turn/start: the message, preceded by the role text when the role came after the thread started (0.18.6). */
export function turnInput(text: string, roleText: string | null, images: string[] = []): UserInput[] {
  const item = (t: string) => ({ type: 'text' as const, text: t, text_elements: [] as [] });
  return [...(roleText ? [item(`[Longhall: this thread now has a Longhall role. Its instructions follow and apply from now on, together with your existing instructions; the user's message comes after them.]\n\n${roleText}`)] : []), ...(text ? [item(text)] : []), ...images.map(path => ({ type: 'localImage' as const, path }))];
}

interface Live {
  status: 'notLoaded' | 'idle' | 'active' | 'systemError';
  flags: string[];
  turnId: string | null;
  model: string | null;
  effort: string | null;
  at: number;
}

export const EFFORT_RE = /^(none|minimal|low|medium|high|xhigh|max|ultra)$/;

/** Validates a recipe for a new Codex thread (also used by the server for the same checks). */
export function validateCodexRecipe(r: any): CodexRecipe {
  if (!r || typeof r !== 'object') throw new RpcError(ERR.PARAMS, 'recipe: object');
  if (typeof r.cwd !== 'string' || !r.cwd.startsWith('/')) throw new RpcError(ERR.PARAMS, 'recipe.cwd: absolute path');
  const approvalPolicy = (r.approvalPolicy ?? 'on-request') as AskForApproval;
  const sandbox = (r.sandbox ?? 'workspace-write') as SandboxMode;
  if (!APPROVAL_POLICIES.includes(approvalPolicy)) throw new RpcError(ERR.PARAMS, `recipe.approvalPolicy: one of ${APPROVAL_POLICIES.join(', ')}`);
  if (!SANDBOX_MODES.includes(sandbox)) throw new RpcError(ERR.PARAMS, `recipe.sandbox: one of ${SANDBOX_MODES.join(', ')}`);
  // the equivalent of --dangerously-bypass-approvals-and-sandbox is forbidden, like bypassPermissions for Claude Code
  // 0.16.1: never + danger-full-access allowed (the owner's decision, 5.11.2026 - as in Codex Desktop)
  if (r.effort != null && (typeof r.effort !== 'string' || !EFFORT_RE.test(r.effort))) throw new RpcError(ERR.PARAMS, 'recipe.effort: none | minimal | low | medium | high | xhigh | max | ultra');
  if (r.model != null && (typeof r.model !== 'string' || !MODEL_ID_RE.test(r.model))) throw new RpcError(ERR.PARAMS, 'recipe.model: a model id');
  // 0.18.6: a role is kept (until then it was dropped without a word); Claude Code-only role options are refused
  if (r.role != null && r.role !== '' && (typeof r.role !== 'string' || !ROLE_NAME_RE.test(r.role))) throw new RpcError(ERR.PARAMS, 'recipe.role: a role name (letters, digits, - and _)');
  if (r.roleMode != null && r.roleMode !== '') throw new RpcError(ERR.PARAMS, 'recipe.roleMode: Claude Code sessions only - a Codex thread gets the role as its developer instructions');
  // 0.24.0: the format only; whether the profile exists is checked when the thread starts (create)
  if (r.profile != null && r.profile !== '' && (typeof r.profile !== 'string' || !PROFILE_ID.test(r.profile))) throw new RpcError(ERR.PARAMS, 'recipe.profile: a profile id');
  return {
    ...(typeof r.role === 'string' && r.role ? { role: r.role } : {}),
    ...(typeof r.profile === 'string' && r.profile && r.profile !== DEFAULT_PROFILE ? { profile: r.profile } : {}),
    tool: 'codex', sessionId: '', cwd: r.cwd.replace(/\/+$/, '') || '/', name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 120) : null,
    model: r.model ?? null, effort: r.effort ?? null, approvalPolicy, sandbox, createdAt: new Date().toISOString(),
    ...(typeof r.orderId === 'string' || typeof r.orderId === 'number' ? { orderId: String(r.orderId) } : {}),
  };
}

const DAY = 86400e3;
const accountKey = (id: string | null | undefined) => (id ? createHash('sha256').update(String(id)).digest('hex').slice(0, 12) : null);

export interface CodexDeps {
  stateDir: string;
  queue: PermissionQueue;
  broadcast: (method: string, params: any) => void;
  log: (m: string) => void;
  agentVersion: string;
  machine: string;
  /**
   * 0.18.6: the role's Codex instructions (roles.codexRoleInstructions); throws when the role cannot run in Codex.
   * Missing = roles are refused for Codex threads (explicit error, never dropped).
   */
  roleInstructions?: (role: string, cwd?: string | null, notes?: string[], onDelivery?: (mode: 'inline' | 'file') => void) => string;
  prepareSkills?: (r: CodexRecipe, phase: 'start' | 'resume', roleText: string, delivery?: 'inline' | 'file') => { key: string; prompt: string; mapping: string };
  runtimeEntry?: string;
}

/** persistent mode: a question's card id is stable across agent restarts within one provider generation. */
function questionId(generation: string, rpcId: number | string) { return createHash('sha256').update(`${generation}:${rpcId}`).digest('hex').slice(0, 16); }

type LimitLive = { reading: CodexLimit; at: string; accountKey: string | null; byLimitId: Record<string, CodexLimit> };

/**
 * 0.24.0: one app-server per account profile (a Codex app-server serves one login = one CODEX_HOME). The default
 * profile's slot is the app-server of before profiles (same env, same runtime socket); another profile's gets the
 * profile's CODEX_HOME and, in persistent mode, its own runtime (runtime-<profile>.sock).
 */
interface Slot {
  profile: string;
  srv: AppServer | null;
  idleTimer: NodeJS.Timeout | null;
  /** persistent mode: reconnect to the runtime after a lost connection or a failed attach (backoff, never a resend) */
  reconnectTimer: NodeJS.Timeout | null;
  reconnectDelay: number;
  limitLive: LimitLive | null;
  limitError: string | null;
  /** persistent mode, another profile: its runtime was shut down when idle - a disconnect is not a loss to repair */
  parked: boolean;
}

export class CodexAdapter extends EventEmitter {
  private slots = new Map<string, Slot>();
  /** The default profile's app-server (the one app-server of before profiles). */
  get server(): AppServer | null { return this.slots.get(DEFAULT_PROFILE)?.srv ?? null; }
  /** The app-server of a profile (null while it was never started). */
  serverOf(profile: string | null | undefined): AppServer | null { return this.slots.get(profileOfRecipe({ profile }))?.srv ?? null; }
  live = new Map<string, Live>();
  /** profile of the app-server a thread was last seen in (threads without a recipe: the server that reported them) */
  private where = new Map<string, string>();
  private restarting = new Set<string>();
  private bin: CodexBinary | null = null;
  private binAt = 0;
  private version: string | null = null;
  private versionFor: string | null = null;
  private tails = new Map<string, { size: number; mtimeMs: number; st: TailState }>();
  private stopped = false;
  /** true while a runtime snapshot is applied: its frames are state, not new events for the thread logs */
  private replaying = false;
  /** pending app-server requests: queue id -> {rpcId, method, threadId} */
  private approvals = new Map<string, { rpcId: number | string; method: string; threadId: string; params?: any; profile: string }>();
  private items = new Map<string, any>();

  constructor(public cfg: CodexAgentConfig, private deps: CodexDeps) { super(); this.events = new CodexEventLog(join(deps.stateDir, 'codex', 'logs')); }
  /** 0.16.3: per-thread event log of Longhall's threads (the panel's "Log", in place of a terminal screen) */
  readonly events: CodexEventLog;
  private ev(id: string | null | undefined, text: string | null) { if (id && text && !this.replaying && this.isOwned(id)) this.events.add(id, text); }
  /** The event log of a Longhall thread for the panel (sessions.capture). */
  logText(s: any, lines = 200): string {
    const r = this.requireOwned(s, true);
    return this.events.tail(r.sessionId, lines) || '(nothing logged yet - the log starts with Longhall 0.16.3: turns, commands, file changes, approvals, errors and Longhall actions)';
  }

  get home() { return codexHome(this.cfg.home); }
  private recipesDir() { return join(this.deps.stateDir, 'codex', 'threads'); }

  binary(): CodexBinary {
    if (!this.bin || Date.now() - this.binAt > 60e3) { this.bin = resolveCodexBinary({ configured: this.cfg.path }); this.binAt = Date.now(); }
    return this.bin;
  }

  installed(): boolean { return this.cfg.enabled && !!this.binary().path; }

  async cliVersion(): Promise<string | null> {
    const b = this.binary().path;
    if (!b) return null;
    if (this.versionFor === b && this.version) return this.version;
    const out = await new Promise<string>(res => execFile(b, ['--version'], { timeout: 15000, encoding: 'utf8' }, (_e, so) => res(String(so || ''))));
    this.version = out.trim().replace(/^codex(-cli)?\s+/, '') || null;
    this.versionFor = b;
    return this.version;
  }

  /** codex.status {profile?}: installation, home, app-server state of a profile (default: the default profile; read-only). */
  async status(p: { profile?: string | null } = {}) {
    const b = this.binary();
    const home = this.home;
    const daemonSock = join(home, 'app-server-control', 'app-server-control.sock');
    const profile = profileOfRecipe(p);
    const srv = this.serverOf(profile);
    const appServer = (s: AppServer | null | undefined) => ({ mode: this.cfg.appServer, running: !!s?.running, pid: s?.pid ?? null, runtimePid: s instanceof PersistentAppServer ? s.runtimePid : null, generation: s instanceof PersistentAppServer ? s.generation : null, startedAt: s?.startedAt ? new Date(s.startedAt).toISOString() : null, lastError: s?.lastError ?? null, sharedDaemon: existsSync(daemonSock) });
    return {
      profile, ...(profile !== DEFAULT_PROFILE ? { profileHome: codexProfileHome(profile), profileHomeExists: existsSync(codexProfileHome(profile)!), profileKnown: !!findProfile(profile) } : {}),
      // every profile app-server this agent started (or attached to)
      profileServers: [...this.slots.values()].map(x => ({ profile: x.profile, ...appServer(x.srv), parked: x.parked })),
      enabled: this.cfg.enabled,
      installed: this.installed(),
      binary: b.path, binarySource: b.source,
      version: this.installed() ? await this.cliVersion() : null,
      pinnedProtocol: PINNED_CODEX_VERSION,
      home, homeExists: existsSync(home), sessionsDir: existsSync(join(home, 'sessions')),
      appServer: appServer(srv),
      ownedThreads: profile === DEFAULT_PROFILE ? this.recipes().length : this.recipes().filter(r => profileOfRecipe(r) === profile).length,
      note: !this.cfg.enabled ? 'the Codex adapter is disabled in agent.json (codex.enabled: false)' : !b.path ? 'codex not installed (not on PATH and not in a known location; set codex.path in agent.json)' : null,
    };
  }

  // ---------- recipes (threads started by Longhall) ----------

  loadRecipe(id: string): CodexRecipe | null { try { return JSON.parse(readFileSync(join(this.recipesDir(), `${id}.json`), 'utf8')); } catch { return null; } }
  saveRecipe(r: CodexRecipe) {
    mkdirSync(this.recipesDir(), { recursive: true, mode: 0o700 });
    r.updatedAt = new Date().toISOString();
    const p = join(this.recipesDir(), `${r.sessionId}.json`);
    writeFileSync(p + '.tmp', JSON.stringify(r, null, 2));
    renameSync(p + '.tmp', p);
  }
  recipes(): CodexRecipe[] {
    const out: CodexRecipe[] = [];
    try { for (const f of readdirSync(this.recipesDir())) if (f.endsWith('.json')) { const r = this.loadRecipe(f.slice(0, -5)); if (r?.sessionId) out.push(r); } } catch {}
    return out;
  }
  isOwned(id: string) { return existsSync(join(this.recipesDir(), `${id}.json`)); }

  // ---------- inventory ----------

  private tail(path: string): TailState {
    let st: { size: number; mtimeMs: number };
    try { st = statSync(path); } catch { return tailState(path); }
    const c = this.tails.get(path);
    if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.st;
    const t = tailState(path);
    this.tails.set(path, { size: st.size, mtimeMs: st.mtimeMs, st: t });
    if (this.tails.size > 500) for (const k of [...this.tails.keys()].slice(0, 250)) this.tails.delete(k);
    return t;
  }

  private info(f: { id: string; path: string | null; mtimeMs: number; meta: ThreadMeta | null }, names: Map<string, { name: string }>): any {
    const recipe = this.loadRecipe(f.id);
    const live = this.live.get(f.id);
    const t = f.path ? this.tail(f.path) : null;
    const pending = this.deps.queue.list().some(r => r.sessionId === f.id);
    let state: string = 'idle', stateSource = 'transcript';
    const closed = !!recipe?.closedAt && !(live && live.status !== 'notLoaded');
    if (closed) { state = 'ended'; stateSource = 'longhall'; }
    else if (pending) { state = 'permission'; stateSource = 'appserver'; }
    else if (live && live.status !== 'notLoaded') {
      stateSource = 'appserver';
      state = live.status === 'active' ? (live.flags.includes('waitingOnApproval') ? 'permission' : live.flags.includes('waitingOnUserInput') ? 'waiting' : 'working') : 'idle';
    } else if (t?.turnOpen && Date.now() - f.mtimeMs < 15 * 60e3) state = 'working';
    const meta = f.meta;
    // originator "longhall" without a record here = started by another Longhall agent instance (or a test client): not ours
    const owner = recipe ? 'longhall' : meta?.originator === 'longhall' ? 'another Longhall agent' : meta?.originator || 'unknown';
    const openFormIds = recipe && !closed && f.path ? [...fileCtx(f.path).openQuestions.keys()] : [];
    const profile = recipe ? profileOfRecipe(recipe) : this.where.get(f.id) || DEFAULT_PROFILE;
    const loaded = !!live && live.status !== 'notLoaded' && !!this.serverOf(profile)?.running;
    return {
      sessionId: f.id, tool: 'codex', openFormIds,
      // 0.24.0: the account profile whose login runs the thread (threads of other clients: the default profile)
      profile,
      cleared: recipe?.clearedFrom ? { from: recipe.clearedFrom, at: recipe.clearedAt ?? null, pending: false } : null,
      name: names.get(f.id)?.name || recipe?.name || (meta?.agentPath ? `${meta.agentNickname || 'subagent'} ${meta.agentPath}` : null),
      cwd: meta?.cwd || recipe?.cwd || null,
      kind: meta?.source === 'exec' ? 'headless' : 'interactive',
      managed: !!recipe,
      tmux: null, pid: null,
      state, stateSource,
      // the rollout's latest turn_context is what the last turn really used; live values cover a thread without turns yet
      model: t?.model || live?.model || recipe?.model || null,
      configuredModel: recipe?.model || null,
      effort: t?.effort || live?.effort || recipe?.effort || null,
      permissionMode: t?.approvalPolicy || recipe?.approvalPolicy || null,
      lastActivity: new Date(f.mtimeMs).toISOString(),
      transcriptPath: f.path,
      recipe: recipe ? { ...recipe } : null,
      claudeVersion: null,
      toolVersion: meta?.cliVersion || null,
      parentId: meta?.parentThreadId || null,
      writable: !!recipe && this.installed(),
      ...(t?.limitStop && state !== 'working' && state !== 'ended' ? { limitStop: { kind: limitStopKind(t.limitStop.message)!, message: t.limitStop.message, at: t.limitStop.at, provider: 'openai' as const } } : {}),
      codex: {
        // 0.15.2: settings changed in Longhall that apply with the next turn
        pending: recipe?.pending && Object.keys(recipe.pending).length ? { ...recipe.pending } : null,
        restarting: this.restarting.has(f.id), restartedAt: recipe?.restartedAt,
        openQuestionCount: openFormIds.length,
        originator: meta?.originator || null, source: meta?.source || null, owner, loaded,
        sandbox: t?.sandbox || recipe?.sandbox || null, approvalPolicy: t?.approvalPolicy || recipe?.approvalPolicy || null,
        agentPath: meta?.agentPath || null, agentNickname: meta?.agentNickname || null,
        usage: t?.usage ? { total: t.usage.total, contextWindow: t.usage.contextWindow } : null,
      },
      // 0.15.3: context of the last request (input + output tokens of last_token_usage, as Codex counts its context)
      // against the model's context window from the same token_count event
      context: t?.usage?.last && t.usage.contextWindow ? { used: t.usage.last.total, size: t.usage.contextWindow, pct: Math.round((t.usage.last.total / t.usage.contextWindow) * 1000) / 10, source: 'codex', at: t.usage.at } : null,
    };
  }

  /**
   * Codex threads as Longhall sessions: modified within listHours (default 7 days; 30 days with `all`), plus every
   * owned thread of the last 7 days. The rollout tails are cached by size and mtime, so a repeated listing only stats.
   */
  list(p: { all?: boolean } = {}): any[] {
    if (!this.cfg.enabled) return [];
    const home = this.home;
    const since = Date.now() - (p.all ? 30 * DAY : this.cfg.listHours * 3600e3);
    const files = listRollouts(home, since);
    const seen = new Set(files.map(f => f.id));
    const names = threadNames(home);
    // Codex subagent threads (parentThreadId, names like "Dirac /root/task") are the parent's internal work - their
    // content shows in the parent; listed only with `all`, reachable by id (0.15.4)
    const out = files.filter(f => p.all || !f.meta?.parentThreadId).map(f => this.info(f, names));
    for (const r of this.recipes()) {
      if (seen.has(r.sessionId)) continue;
      if (!p.all && Date.now() - Date.parse(r.updatedAt || r.createdAt) > 7 * DAY) continue;
      const path = r.path && existsSync(r.path) ? r.path : findRollout(home, r.sessionId);
      let mtimeMs = Date.parse(r.updatedAt || r.createdAt) || Date.now();
      if (path) { try { mtimeMs = statSync(path).mtimeMs; } catch {} }
      out.push(this.info({ id: r.sessionId, path, mtimeMs, meta: path ? readMeta(path) : null }, names));
    }
    return out.sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''));
  }

  /** One thread by id (also older than the list window). */
  get(id: string): any | null {
    if (!this.cfg.enabled || !/^[0-9a-f-]{36}$/.test(id)) return null;
    const r = this.loadRecipe(id);
    const path = (r?.path && existsSync(r.path) ? r.path : null) || findRollout(this.home, id);
    if (!path && !r) return null;
    let mtimeMs = Date.now();
    if (path) { try { mtimeMs = statSync(path).mtimeMs; } catch {} }
    return this.info({ id, path, mtimeMs, meta: path ? readMeta(path) : null }, threadNames(this.home));
  }

  history(s: any, opts: CodexHistoryOpts) {
    if (!s.transcriptPath || !existsSync(s.transcriptPath)) return { entries: [], nextLine: 0, totalLines: 0 };
    const page = readCodexHistory(s.transcriptPath, opts);
    return { ...page, openQuestions: [...fileCtx(s.transcriptPath).openQuestions.values()] };
  }

  follower(s: any, onEntry: (e: TranscriptEntry) => void, fromLine?: number) { return new CodexFollower(s.transcriptPath, onEntry, fromLine); }

  /** sessions.usage for a Codex thread: tokens (never limit units - Codex has its own limit), plus subagent threads. */
  usage(s: any, sinceMs?: number) {
    const empty = { sessionId: s.sessionId, tool: 'codex', main: {}, subagents: {}, messages: 0, subagentFiles: 0, first: null, last: null, bytes: 0, window: null, codex: null as any };
    if (!s.transcriptPath || !existsSync(s.transcriptPath)) return empty;
    const u = rolloutUsage(s.transcriptPath, sinceMs);
    const costs = u.costs.map(r => ({ ...r }));
    let subTotal = zeroTokens(), subWindow = zeroTokens(), subThreads = 0;
    const created = Date.parse(readMeta(s.transcriptPath)?.createdAt || '') || 0;
    for (const f of listRollouts(this.home, created || Date.now() - 30 * DAY, { slackDays: 1 })) {
      if (f.meta?.parentThreadId !== s.sessionId) continue;
      const su = rolloutUsage(f.path, sinceMs);
      subTotal = addTokens(subTotal, su.total); subThreads++; costs.push(...su.costs);
      if (su.window) subWindow = addTokens(subWindow, su.window.tokens);
    }
    let bytes = 0;
    try { bytes = statSync(s.transcriptPath).size; } catch {}
    return {
      ...empty, messages: u.requests, first: u.first, last: u.last, bytes, subagentFiles: subThreads,
      codex: { costs, total: u.total, requests: u.requests, contextWindow: u.contextWindow, subagents: { threads: subThreads, total: subTotal }, window: u.window ? { sinceMs: u.window.sinceMs, tokens: u.window.tokens, requests: u.window.requests, subagents: subWindow } : null },
    };
  }

  /**
   * codex.usage {days, profile?}: per-thread tokens in the window for the usage page (top threads and the sum).
   * 0.24.0: `profile` keeps the threads of that account profile (by the thread's recipe; threads of other clients and
   * subagent threads without a recipe of their own count for the default profile, a subagent thread for its parent's).
   */
  usageReport(days: number, profile?: string | null) {
    const d = Math.max(1, Math.min(Number(days) || 7, 60));
    const since = Date.now() - d * DAY;
    const only = profile === undefined || profile === null || profile === '' ? null : profileOfRecipe({ profile });
    if (!this.cfg.enabled) return { days: d, threads: [], total: zeroTokens(), requests: 0, ...(only ? { profile: only } : {}) };
    const names = threadNames(this.home);
    const threads: any[] = [];
    let total = zeroTokens(), requests = 0;
    for (const f of listRollouts(this.home, since)) {
      const prof = this.threadProfile(f.id, f.meta?.parentThreadId);
      if (only && prof !== only) continue;
      const u = rolloutUsage(f.path, since);
      if (!u.window || !u.window.requests) continue;
      total = addTokens(total, u.window.tokens);
      requests += u.window.requests;
      const t = this.tail(f.path);
      threads.push({ sessionId: f.id, name: names.get(f.id)?.name || null, cwd: f.meta?.cwd || null, parentId: f.meta?.parentThreadId || null, model: t.model, originator: f.meta?.originator || null, tokens: u.window.tokens, requests: u.window.requests, last: u.last, profile: prof });
    }
    threads.sort((a, b) => b.tokens.total - a.tokens.total);
    return { days: d, since: new Date(since).toISOString(), threads, total, requests, ...(only ? { profile: only } : {}) };
  }

  /**
   * The account profile of a thread from its recipe (a subagent thread: its parent's); a thread without a recipe is
   * the default profile's (threads of Codex Desktop, the TUI, codex exec run on the machine's own login).
   */
  threadProfile(id: string, parentId?: string | null): string {
    const r = this.loadRecipe(id) || (parentId ? this.loadRecipe(parentId) : null);
    return r ? profileOfRecipe(r) : DEFAULT_PROFILE;
  }
  /** Profile of a thread for app-server bookkeeping: its recipe, else the app-server that reported it. */
  private profileOf(id: string): string {
    const r = this.loadRecipe(id);
    return r ? profileOfRecipe(r) : this.where.get(id) || DEFAULT_PROFILE;
  }

  // ---------- app-server (one per account profile, 0.24.0) ----------

  private slot(profile: string): Slot {
    let s = this.slots.get(profile);
    if (!s) { s = { profile, srv: null, idleTimer: null, reconnectTimer: null, reconnectDelay: 0, limitLive: null, limitError: null, parked: false }; this.slots.set(profile, s); }
    return s;
  }

  /** persistent mode: the runtime socket of a profile (the default profile keeps runtime.sock). */
  runtimeSocket(profile: string) { return join(this.deps.stateDir, 'codex', profile === DEFAULT_PROFILE ? 'runtime.sock' : `runtime-${profile}.sock`); }

  /**
   * The app-server of an account profile, started (or attached to) on demand. The default profile's is the app-server
   * of before profiles: same env (CODEX_HOME only when codex.home is set), same runtime socket. Another profile's runs
   * with the profile's CODEX_HOME (its own auth.json; sessions and the thread store stay shared) - the profile must exist.
   */
  private async ensureServer(profile: string = DEFAULT_PROFILE): Promise<AppServer> {
    if (!this.cfg.enabled) throw new RpcError(ERR.STATE, 'the Codex adapter is disabled on this machine (agent.json codex.enabled: false)');
    const bin = this.binary().path;
    if (!bin) throw new RpcError(ERR.STATE, 'codex not installed on this machine');
    const slot = this.slot(profile);
    if (slot.srv?.running) { this.touch(slot); return slot.srv; }
    if (profile !== DEFAULT_PROFILE) {
      if (!findProfile(profile)) throw new RpcError(ERR.PARAMS, `account profile ${profile} does not exist on this machine (profiles.list)`, { profile });
      // links to the shared ~/.codex entries (a newer Codex may have added some); safe to run before every start
      try { ensureProfile(profile); } catch (e: any) { throw new RpcError(ERR.STATE, `account profile ${profile}: its Codex home could not be prepared: ${e.message}`, { profile }); }
    }
    if (!slot.srv) {
      const env = profile === DEFAULT_PROFILE ? (this.cfg.home ? { CODEX_HOME: this.home } : undefined) : profileEnv(profile, 'codex');
      const opts = { bin, args: this.cfg.appServer === 'proxy' ? ['app-server', 'proxy'] : ['app-server'], clientVersion: this.deps.agentVersion, log: this.deps.log, env };
      const srv: AppServer = this.cfg.appServer === 'persistent'
        ? new PersistentAppServer({ ...opts, socketPath: this.runtimeSocket(profile), runtimeEntry: this.deps.runtimeEntry })
        : new AppServer(opts);
      const tag = profile === DEFAULT_PROFILE ? '' : ` (profile ${profile})`;
      srv.on('snapshot', (snapshot: any) => this.applySnapshot(slot, snapshot));
      srv.on('disconnected', () => {
        if (this.stopped || slot.parked) return;
        this.deps.log(`codex: connection to the Codex runtime${tag} lost; reconnecting (nothing is resent)`);
        this.scheduleReconnect(slot);
      });
      srv.on('notification', (m: string, p: any) => this.onNotification(profile, m, p));
      srv.on('request', (id: any, m: string, p: any) => this.onServerRequest(profile, id, m, p));
      srv.on('exit', (x: any) => {
        this.deps.log(`codex${tag}: ${x.message}`);
        this.dropServerState(profile, `app-server stopped: ${oneLine(x.message, 160)}`, 'app-server-exit');
      });
      slot.srv = srv;
    }
    slot.parked = false;
    try { await slot.srv.start(); }
    catch (e: any) { throw new RpcError(ERR.STATE, `codex app-server${profile === DEFAULT_PROFILE ? '' : ` of profile ${profile}`} is not available: ${e.message}`); }
    this.touch(slot);
    return slot.srv;
  }

  /** A profile's app-server is gone: its approvals are withdrawn and its threads are no longer loaded. */
  private dropServerState(profile: string, why: string | null, reason: string) {
    for (const [qid, a] of this.approvals) if (a.profile === profile) { try { this.deps.queue.cancel(qid, reason); } catch {} this.approvals.delete(qid); }
    for (const [id, l] of this.live) {
      if (this.profileOf(id) !== profile) continue;
      if (l.status !== 'notLoaded' && why) this.ev(id, why);
      this.live.set(id, { ...l, status: 'notLoaded', flags: [], turnId: null }); this.stateChanged(id);
    }
  }

  /** Nothing of the profile runs: no turn, no open approval, no restart in progress. */
  private profileBusy(profile: string) {
    return [...this.restarting].some(id => this.profileOf(id) === profile)
      || [...this.live].some(([id, l]) => l.status === 'active' && this.profileOf(id) === profile)
      || [...this.approvals.values()].some(a => a.profile === profile);
  }

  /**
   * Idle stop: no running turn and no pending approval of the profile for idleStopMin. The dedicated app-server stops
   * (as before profiles). In persistent mode the default profile's runtime is kept (turns survive agent exits); another
   * profile's runtime is shut down when idle (its threads are resumed on the next use), so a profile used now and then
   * does not keep a Codex process running.
   */
  private touch(slot: Slot | string = DEFAULT_PROFILE, ms = this.cfg.idleStopMin * 60e3) {
    const s = typeof slot === 'string' ? this.slots.get(slot) : slot;
    if (!s) return;
    if (this.cfg.appServer === 'persistent' && s.profile === DEFAULT_PROFILE) return; // Retain ownership and running turns across agent exits.
    if (s.idleTimer) clearTimeout(s.idleTimer);
    s.idleTimer = setTimeout(() => {
      s.idleTimer = null;
      if (this.profileBusy(s.profile)) { this.touch(s); return; }
      const tag = s.profile === DEFAULT_PROFILE ? '' : ` of profile ${s.profile}`;
      if (s.srv instanceof PersistentAppServer) {
        if (!s.srv.running) return;
        const pid = s.srv.runtimePid;
        this.deps.log(`codex: stopping the idle Codex runtime${tag}${pid ? ` (pid ${pid})` : ''}`);
        s.parked = true;
        s.srv.stop();
        // the runtime's own shutdown (SIGTERM = runtime.close: provider stopped, socket and PID file removed)
        if (pid && pid !== process.pid) { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
        this.dropServerState(s.profile, 'Codex runtime stopped (idle)', 'runtime-idle-stop');
        return;
      }
      this.deps.log(`codex: stopping the idle app-server${tag}`);
      s.srv?.stop();
    }, ms);
    s.idleTimer.unref?.();
  }

  /**
   * persistent mode: the runtime's view replaces this connection's. Questions still open keep their card (same id,
   * no new card, no answer); cards the runtime no longer has are withdrawn. Threads that left the view are announced
   * idle so the panel does not keep showing a stale state. Snapshot frames do not go to the thread logs again.
   * 0.24.0: per profile - only that profile's approvals and threads are replaced.
   */
  private applySnapshot(slot: Slot, snapshot: any) {
    const profile = slot.profile;
    const stableId = (rpcId: any) => questionId(snapshot.generation, rpcId);
    const open = new Set<string>((snapshot.requests || []).map((q: any) => stableId(q.id)));
    for (const [qid, a] of this.approvals) if (a.profile === profile && !open.has(qid)) { try { this.deps.queue.cancel(qid, 'runtime-reconnect'); } catch {} this.approvals.delete(qid); }
    const before = [...this.live.keys()].filter(id => this.profileOf(id) === profile);
    for (const id of before) this.live.delete(id);
    this.replaying = true;
    try {
      for (const t of snapshot.loaded || []) { this.where.set(t.threadId, profile); this.live.set(t.threadId, { status: t.status?.type === 'active' ? 'active' : 'idle', flags: t.status?.activeFlags || [], turnId: null, model: null, effort: null, at: Date.now() }); }
      for (const n of snapshot.notifications || []) this.onNotification(profile, n.method, n.params);
      for (const q of snapshot.requests || []) {
        if (this.approvals.has(stableId(q.id))) { const tid = q.params?.threadId || q.params?.conversationId; if (tid) this.setLive(tid, { status: 'active', flags: ['waitingOnApproval'] }); continue; }
        if (q.preview) this.onNotification(profile, q.preview.method, q.preview.params);
        this.onServerRequest(profile, q.id, q.method, q.params);
      }
    } finally { this.replaying = false; }
    const mine = [...this.live.keys()].filter(id => this.profileOf(id) === profile);
    for (const id of new Set([...before, ...mine])) this.stateChanged(id);
    const kept = mine.map(id => [id, this.live.get(id)!] as const).filter(([id, l]) => l.status === 'active' && this.isOwned(id));
    for (const [id, l] of kept) this.ev(id, `reconnected to the Codex runtime: ${l.flags.includes('waitingOnApproval') ? 'its question is still open' : 'the turn is still running'}`);
    const approvals = [...this.approvals.values()].filter(a => a.profile === profile).length;
    this.deps.log(`codex: attached to runtime ${snapshot.runtimePid}${profile === DEFAULT_PROFILE ? '' : ` of profile ${profile}`} (provider ${snapshot.providerPid}, ${mine.length} thread(s), ${approvals} open question(s))`);
  }

  private scheduleReconnect(slot: Slot) {
    if (this.stopped || slot.parked || !this.cfg.enabled || this.cfg.appServer !== 'persistent' || slot.reconnectTimer) return;
    slot.reconnectDelay = Math.min(30e3, slot.reconnectDelay ? slot.reconnectDelay * 2 : 250);
    slot.reconnectTimer = setTimeout(() => {
      slot.reconnectTimer = null;
      this.ensureServer(slot.profile).then(() => { slot.reconnectDelay = 0; }, e => {
        this.deps.log(`codex runtime reconnect${slot.profile === DEFAULT_PROFILE ? '' : ` (profile ${slot.profile})`}: ${e.message}`);
        // a profile removed meanwhile: nothing to reconnect to
        if (slot.profile !== DEFAULT_PROFILE && !findProfile(slot.profile)) return;
        this.scheduleReconnect(slot);
      });
    }, slot.reconnectDelay);
    slot.reconnectTimer.unref?.();
  }

  /**
   * Agent start in persistent mode: attach to the runtime now (open questions reach the panel without a click), retry
   * until it works. 0.24.0: also to every still running runtime of another profile (runtime-<profile>.sock with a live
   * owner), so its open questions and running turns show too; a profile runtime that is not running starts on demand.
   */
  async reconnect() {
    if (!this.cfg.enabled || this.cfg.appServer !== 'persistent') return;
    for (const profile of this.runningProfileRuntimes()) {
      this.ensureServer(profile).then(() => { this.slot(profile).reconnectDelay = 0; }, e => { this.deps.log(`codex runtime reconnect (profile ${profile}): ${e.message}`); this.scheduleReconnect(this.slot(profile)); });
    }
    const slot = this.slot(DEFAULT_PROFILE);
    try { await this.ensureServer(); slot.reconnectDelay = 0; }
    catch (e) { this.scheduleReconnect(slot); throw e; }
  }

  /** Profiles (not the default) whose persistent runtime is running now, by its socket's PID file. */
  private runningProfileRuntimes(): string[] {
    let names: string[] = [];
    try { names = readdirSync(join(this.deps.stateDir, 'codex')); } catch { return []; }
    const out: string[] = [];
    for (const n of names) {
      const m = /^runtime-([a-z0-9][a-z0-9-]{0,31})\.sock$/.exec(n);
      if (!m || m[1] === DEFAULT_PROFILE || !PROFILE_ID.test(m[1])) continue;
      if (!findProfile(m[1])) continue;
      if (liveRuntimeOwner(this.runtimeSocket(m[1]))) out.push(m[1]);
    }
    return out;
  }

  stop() {
    this.stopped = true;
    for (const s of this.slots.values()) {
      if (s.idleTimer) clearTimeout(s.idleTimer); s.idleTimer = null;
      if (s.reconnectTimer) clearTimeout(s.reconnectTimer); s.reconnectTimer = null;
      s.srv?.stop();
    }
  }

  private setLive(id: string, patch: Partial<Live>) {
    const cur = this.live.get(id) || { status: 'idle', flags: [], turnId: null, model: null, effort: null, at: Date.now() };
    const next = { ...cur, ...patch, at: Date.now() } as Live;
    this.live.set(id, next);
    if (cur.status !== next.status || cur.flags.join() !== next.flags.join()) this.stateChanged(id);
  }

  private stateChanged(id: string) {
    const l = this.live.get(id);
    const state = !l || l.status === 'notLoaded' || l.status === 'idle' || l.status === 'systemError' ? 'idle' : l.flags.includes('waitingOnApproval') ? 'permission' : l.flags.includes('waitingOnUserInput') ? 'waiting' : 'working';
    this.deps.broadcast('session.state', { sessionId: id, tool: 'codex', state, restarting: this.restarting.has(id), model: l?.model ?? null, effort: l?.effort ?? null, permissionMode: null, event: 'codex', at: new Date().toISOString() });
  }

  private onNotification(profile: string, method: string, p: any) {
    const id = p?.threadId || p?.thread?.id;
    if (id && (method === 'thread/started' || method === 'turn/started' || method === 'thread/status/changed')) this.where.set(id, profile);
    if (id) this.ev(id, describeNotification(method, p));
    switch (method) {
      case 'thread/status/changed': if (id && p.status) this.setLive(id, { status: p.status.type, flags: p.status.activeFlags || [] }); break;
      // thread/started carries the config default effort; the recipe's effort (sent with every turn) wins
      case 'thread/started': if (id && this.isOwned(id)) this.setLive(id, { status: p.thread?.status?.type || 'idle', model: this.live.get(id)?.model ?? p.thread?.model ?? null, effort: this.live.get(id)?.effort ?? this.loadRecipe(id)?.effort ?? p.thread?.reasoningEffort ?? null }); break;
      case 'thread/settings/updated': if (id) this.setLive(id, { model: p.settings?.model ?? p.threadSettings?.model ?? this.live.get(id)?.model ?? null, effort: this.loadRecipe(id)?.effort ?? p.settings?.reasoningEffort ?? this.live.get(id)?.effort ?? null }); break;
      case 'turn/started': if (id) this.setLive(id, { status: 'active', turnId: p.turn?.id ?? null }); break;
      case 'turn/completed':
        if (id) { if (!this.replaying && this.isOwned(id) && p.turn?.id && p.turn?.status === 'completed') this.deps.broadcast('session.ready', { sessionId: id, tool: 'codex', turnId: p.turn.id }); this.setLive(id, { status: 'idle', flags: [], turnId: null }); this.deps.queue.cancelForSession(id, 'stop'); for (const [q, a] of this.approvals) if (a.threadId === id) this.approvals.delete(q); }
        break;
      case 'item/started': case 'item/fileChange/patchUpdated': if (p.item?.id) { this.items.set(p.item.id, p.item); if (this.items.size > 200) this.items.delete(this.items.keys().next().value!); } break;
      case 'serverRequest/resolved':
        for (const [q, a] of this.approvals) if (a.profile === profile && String(a.rpcId) === String(p.requestId) && (!id || a.threadId === id)) { this.approvals.delete(q); try { this.deps.queue.cancel(q, 'resolved'); } catch {} }
        break;
      case 'account/rateLimits/updated': {
        const r = normalizeLimit(p.rateLimits);
        const slot = this.slot(profile);
        if (r) slot.limitLive = { reading: r, at: new Date().toISOString(), accountKey: slot.limitLive?.accountKey ?? null, byLimitId: { ...(slot.limitLive?.byLimitId || {}), [r.limitId || 'codex']: r } };
        break;
      }
    }
  }

  /** Server -> client requests: approvals become Longhall permission cards; anything else is declined explicitly. */
  private onServerRequest(profile: string, rpcId: number | string, method: string, p: any) {
    // request ids are per app-server: the same id from two profiles' servers is two requests
    if ([...this.approvals.values()].some(a => a.rpcId === rpcId && a.profile === profile)) return;
    const srv = this.serverOf(profile);
    const threadId = p.threadId || p.conversationId || null;
    if (threadId) this.where.set(threadId, profile);
    let toolName: string | null = null, toolInput: any = null;
    if (method === 'item/commandExecution/requestApproval') { toolName = 'Bash'; toolInput = { command: p.command ?? null, cwd: p.cwd ?? null, reason: p.reason ?? null, kind: p.kind ?? 'command' }; }
    else if (method === 'execCommandApproval') { toolName = 'Bash'; toolInput = { command: Array.isArray(p.command) ? p.command.join(' ') : p.command, cwd: p.cwd ?? null, reason: p.reason ?? null }; }
    else if (method === 'item/fileChange/requestApproval') {
      const it = this.items.get(p.itemId);
      toolName = 'apply_patch';
      toolInput = { reason: p.reason ?? null, grantRoot: p.grantRoot ?? null, changes: it?.changes ?? null };
    } else if (method === 'applyPatchApproval') { toolName = 'apply_patch'; toolInput = { reason: p.reason ?? null, grantRoot: p.grantRoot ?? null, changes: p.fileChanges ?? null }; }
    if (method === 'mcpServer/elicitation/request') { toolName = `mcp:${p.serverName || 'server'}`; toolInput = { message: p.message, mode: p.mode, url: p.url, requested_schema: p.requestedSchema }; }
    if (method === 'item/tool/requestUserInput') { toolName = 'AskUserQuestion'; toolInput = { questions: (p.questions || []).map((q: any) => ({ header: q.header || 'Question', question: q.question, multiSelect: false, options: q.options || [] })) }; }
    if (!toolName || !threadId) {
      this.ev(threadId, `request ${method} declined (not supported by Longhall)`);
      // not surfaced in the panel: answered so the turn does not hang (elicitations declined, the rest refused)
      try {
        if (method === 'mcpServer/elicitation/request') void Promise.resolve(srv?.respond(rpcId, { action: 'decline', content: null, _meta: null })).catch(e => this.deps.log(`codex: decline not confirmed: ${e.message}`));
        else srv?.respondError(rpcId, -32601, `${method} is not supported by Longhall`);
      } catch {}
      this.deps.log(`codex: declined server request ${method}`);
      return;
    }
    const { id } = this.deps.queue.add({
      event: method === 'mcpServer/elicitation/request' ? 'CodexElicitation' : method === 'item/tool/requestUserInput' ? 'CodexInput' : 'CodexApproval', sessionId: threadId, cwd: p.cwd ?? null, toolName, toolInput, suggestions: null,
      permissionMode: this.loadRecipe(threadId)?.approvalPolicy ?? null,
      raw: { codex: { method, rpcId, itemId: p.itemId ?? p.callId ?? null, turnId: p.turnId ?? null } },
    }, 7 * DAY, srv instanceof PersistentAppServer && srv.generation ? { id: questionId(srv.generation, rpcId) } : {});
    this.approvals.set(id, { rpcId, method, threadId, params: p, profile });
    this.ev(threadId, `approval asked: ${toolName === 'Bash' ? `$ ${oneLine(toolInput?.command, 160)}` : 'file changes'}${toolInput?.reason ? ` - ${oneLine(toolInput.reason, 100)}` : ''}`);
    this.setLive(threadId, { status: 'active', flags: ['waitingOnApproval'] });
  }

  /** permissions.respond for a Codex approval: allow -> accept, allow_always -> acceptForSession, deny -> decline. */
  async answer(queueId: string, decision: 'allow' | 'deny' | 'allow_always', message?: string, input?: any, answers?: unknown) {
    const a = this.approvals.get(queueId);
    if (!a) throw new RpcError(ERR.NOT_FOUND, `no pending Codex approval ${queueId}`);
    // 0.24.0: answered through the app-server of the profile that asked
    const srv = this.serverOf(a.profile);
    if (!srv?.running) throw new RpcError(ERR.STATE, 'the Codex app-server that asked for this approval is no longer running');
    const legacy = a.method === 'execCommandApproval' || a.method === 'applyPatchApproval';
    let result: any = legacy
      ? { decision: decision === 'allow' ? 'approved' : decision === 'allow_always' ? 'approved_for_session' : { denied: { rejection: message || 'Declined in Longhall' } } }
      : { decision: decision === 'allow' ? 'accept' : decision === 'allow_always' ? 'acceptForSession' : 'decline' };
    if (a.method === 'mcpServer/elicitation/request') {
      if (decision === 'allow_always') throw new RpcError(ERR.PARAMS, 'MCP forms are answered once');
      if (decision === 'allow' && a.params?.mode !== 'url' && (!input || typeof input !== 'object' || Array.isArray(input))) throw new RpcError(ERR.PARAMS, 'MCP form response must be a JSON object');
      result = { action: decision === 'deny' ? 'decline' : 'accept', content: decision === 'deny' || a.params?.mode === 'url' ? null : input };
    }
    if (a.method === 'item/tool/requestUserInput') {
      const questions = a.params?.questions || [];
      if (decision !== 'deny' && (!Array.isArray(answers) || answers.length !== questions.length || answers.some(x => typeof x !== 'string' || !x.trim()))) throw new RpcError(ERR.PARAMS, 'Answer every Codex question');
      result = { answers: Object.fromEntries(questions.map((q: any, i: number) => [q.id, { answers: [decision === 'deny' ? `The user declined this form. ${message || 'No reason given.'}` : (answers as string[])[i]] }])) };
    }
    await srv.respond(a.rpcId, result);
    this.approvals.delete(queueId);
    this.ev(a.threadId, `approval answered in the panel: ${decision === 'allow' ? 'allowed' : decision === 'allow_always' ? 'allowed for the session' : 'denied'}`);
    // 0.26.8: the runtime may report the request resolved while the answer is on its way (it then left the queue
    // already) - the answer went through, so this is not an error (seen as "no pending request" on slower machines)
    if (this.deps.queue.list().some(q => q.id === queueId)) this.deps.queue.settle(queueId, decision, 'cli', result);
    this.setLive(a.threadId, { flags: [] });
    this.touch(a.profile);
    return { ok: true, id: queueId, output: result };
  }

  isCodexRequest(queueId: string) { return this.approvals.has(queueId); }

  // ---------- control ----------

  private requireOwned(s: any, readOnly = false): CodexRecipe {
    if (!readOnly && this.restarting.has(s.sessionId)) throw new RpcError(ERR.STATE, 'Codex thread is restarting', { restarting: true, notSent: true });
    const r = this.loadRecipe(s.sessionId);
    if (!r) throw new RpcError(ERR.STATE, `Codex thread ${s.sessionId} was not started by Longhall (owner: ${s.codex?.owner || 'unknown'}) - it is read-only here: it may be open in Codex Desktop or another client, and one thread must not be driven by two processes. Continue it in that client.`, { sessionId: s.sessionId, owner: s.codex?.owner ?? null });
    return r;
  }

  /** The role's Codex instructions; a role that cannot run in Codex is an explicit error (0.18.6). */
  roleText(role: string, cwd: string | null = null, notes?: string[], onDelivery?: (mode: 'inline' | 'file') => void): string {
    if (!this.deps.roleInstructions) throw new RpcError(ERR.PARAMS, `role ${role}: this agent cannot give roles to Codex threads`);
    try { return this.deps.roleInstructions(role, cwd, notes, onDelivery); }
    catch (e: any) { throw new RpcError(ERR.PARAMS, `role ${role} cannot be used for a Codex thread: ${e?.message || e}`); }
  }

  /**
   * developerInstructions of thread/resume for a thread with a role. Codex does not add them to a resumed thread's
   * history (verified with codex-cli 0.167.0-alpha.4.1); it keeps them in the thread's settings and puts them back into
   * the context after a compaction - without them a compaction would drop the role. A role that no longer resolves
   * (removed from the node) does not block the resume: the thread resumes without it and the log says so.
   */
  private launchInstructions(r: CodexRecipe, phase: 'start' | 'resume', notes?: string[]) {
    let delivery: 'inline' | 'file' | undefined;
    const roleText = r.role ? this.roleText(r.role, r.cwd, notes, mode => { delivery = mode; }) : '';
    const launch = this.deps.prepareSkills?.(r, phase, roleText, delivery);
    return { key: launch?.key, mapping: launch?.mapping, developerInstructions: [launch?.prompt || roleText, COLLABORATION_INSTRUCTIONS].filter(Boolean).join('\n\n') };
  }

  /** Loads an owned thread into the app-server (after an agent or app-server restart). */
  private async ensureLoaded(r: CodexRecipe, forceResume = false) {
    // 0.24.0: the app-server of the thread's profile (its login)
    const profile = profileOfRecipe(r);
    const srv = await this.ensureServer(profile);
    this.where.set(r.sessionId, profile);
    // a closed thread (Close session) opens again when it is used
    if (r.closedAt) { r.closedAt = null; this.saveRecipe(r); }
    const l = this.live.get(r.sessionId);
    if (!forceResume && l && l.status !== 'notLoaded') return srv;
    // the recipe's model too (0.15.2: it may have been changed in Longhall since the thread started)
    let launch: ReturnType<CodexAdapter['launchInstructions']>;
    try { launch = this.launchInstructions(r, 'resume'); }
    catch (e: any) {
      if (!r.role || forceResume) throw e;
      this.ev(r.sessionId, `role ${r.role} not applied on resume: ${oneLine(e.message, 200)}`);
      launch = this.launchInstructions({ ...r, role: null }, 'resume');
    }
    const res: any = await srv.request('thread/resume', { threadId: r.sessionId, excludeTurns: true, ...(r.model ? { model: r.model } : {}), approvalPolicy: r.approvalPolicy, sandbox: r.sandbox, developerInstructions: launch.developerInstructions }, 60000);
    if (res?.thread?.id !== r.sessionId) throw new RpcError(ERR.STATE, 'Codex did not confirm resuming the requested thread');
    if ((forceResume && r.role) || launch.mapping || r.skillLaunch) {
      const text = 'The following is the current Longhall role and skill mapping. It replaces all earlier Longhall role instructions and local overlays in this conversation. Other system, developer and project instructions still apply.\n\n' + launch.developerInstructions;
      await srv.request('thread/inject_items', { threadId: r.sessionId, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }] }, 30000);
      if (forceResume && r.role) { delete r.roleMessagePending; r.collaborationVersion = COLLABORATION_VERSION; }
    }
    r.skillLaunch = launch.key;
    this.saveRecipe(r);
    this.setLive(r.sessionId, { status: res?.thread?.status?.type === 'active' ? 'active' : 'idle', model: res?.model ?? r.model, effort: res?.reasoningEffort ?? r.effort });
    return srv;
  }

  async create(p: { recipe: any; prompt?: string; actor?: string }) {
    const r = validateCodexRecipe({ ...p.recipe, model: p.recipe?.model ?? 'gpt-6.2-astra', effort: p.recipe?.effort ?? 'high' });
    if (!existsSync(r.cwd)) throw new RpcError(ERR.PARAMS, `directory does not exist: ${r.cwd}`);
    // 0.24.0: the thread runs on the login of its account profile (the default profile = the machine's own login)
    const profile = profileOfRecipe(r);
    if (profile !== DEFAULT_PROFILE && !findProfile(profile)) throw new RpcError(ERR.PARAMS, `recipe.profile: account profile ${profile} does not exist on this machine (profiles.list)`, { profile });
    if (p.prompt !== undefined && (typeof p.prompt !== 'string' || !p.prompt.trim())) throw new RpcError(ERR.PARAMS, 'prompt: non-empty text');
    // 0.18.6: the role goes in as the thread's developer instructions; a role Codex cannot run is refused up front
    const roleNotes: string[] = [];
    const launch = this.launchInstructions(r, 'start', roleNotes);
    const developerInstructions = launch.developerInstructions;
    let srv: AppServer;
    try { srv = await this.ensureServer(profile); }
    catch (e) {
      if (this.binary().path && p.prompt) {
        if (r.role) throw new RpcError(ERR.STATE, `codex app-server is not available, and a thread with role ${r.role} needs it (codex exec cannot take the role's instructions): ${(e as any)?.message || e}`);
        return this.createWithExec(r, p.prompt, launch.key, launch.mapping);
      }
      throw e;
    }
    const res: any = await srv.request('thread/start', { model: r.model, cwd: r.cwd, approvalPolicy: r.approvalPolicy, sandbox: r.sandbox, serviceName: 'longhall', ...(developerInstructions ? { developerInstructions } : {}) }, 120000);
    const t = res?.thread;
    if (!t?.id) throw new RpcError(ERR.INTERNAL, 'codex app-server returned no thread');
    r.sessionId = t.id;
    this.where.set(t.id, profile);
    r.skillLaunch = launch.key;
    r.collaborationVersion = COLLABORATION_VERSION;
    r.machine = this.deps.machine;
    r.path = t.path ?? null;
    r.model = res.model ?? r.model;
    if (p.actor) r.createdBy = p.actor;
    this.saveRecipe(r);
    this.ev(t.id, `thread started by Longhall in ${r.cwd} (model ${r.model ?? 'default'}, effort ${r.effort ?? 'default'}, approvals ${r.approvalPolicy}, sandbox ${r.sandbox}${r.role ? `, role ${r.role}` : ''}${profile !== DEFAULT_PROFILE ? `, profile ${profile}` : ''})`);
    this.setLive(t.id, { status: 'idle', model: res.model ?? r.model, effort: r.effort ?? res.reasoningEffort ?? null });
    const notes: string[] = [...roleNotes];
    if (r.name) { try { await srv.request('thread/name/set', { threadId: t.id, name: r.name }, 15000); } catch (e: any) { notes.push(`name not set: ${e.message}`); } }
    let promptSent: boolean | undefined;
    if (p.prompt !== undefined) {
      try { await this.startTurn(srv, r, p.prompt); promptSent = true; } catch (e: any) { promptSent = false; notes.push(`first message not sent: ${e.message}`); }
    }
    return { sessionId: t.id, tool: 'codex', cwd: r.cwd, model: r.model, effort: r.effort, approvalPolicy: r.approvalPolicy, sandbox: r.sandbox, role: r.role ?? null, profile, rollout: r.path, started: true, promptSent, notes, via: 'app-server' };
  }

  /** turn/start with the recipe's overrides; settings changed in Longhall are applied with it (then no longer pending). */
  private async startTurn(srv: AppServer, r: CodexRecipe, text: string, images: string[] = []) {
    // Existing threads get the same concise coordination policy without an interrupt or a new turn.
    if (r.collaborationVersion !== COLLABORATION_VERSION) {
      await srv.request('thread/inject_items', { threadId: r.sessionId, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: COLLABORATION_INSTRUCTIONS }] }] }, 30000);
      r.collaborationVersion = COLLABORATION_VERSION; this.saveRecipe(r);
    }
    // 0.18.6: a role given after the thread started reaches its history with the next message (once)
    let roleText: string | null = null;
    if (r.role && r.roleMessagePending) {
      try { roleText = this.roleText(r.role, r.cwd); }
      catch (e: any) { this.ev(r.sessionId, `role ${r.role} text not sent: ${oneLine(e.message, 200)}`); }
    }
    const res: any = await srv.request('turn/start', { threadId: r.sessionId, input: turnInput(text, roleText, images), ...turnOverrides(r), summary: 'auto' }, 60000);
    this.ev(r.sessionId, `message sent: ${oneLine(text, 120)}${r.pending && Object.keys(r.pending).length ? `   (with ${Object.entries(r.pending).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}${roleText ? `   (with the instructions of role ${r.role})` : ''}`);
    if (roleText) delete r.roleMessagePending;
    if (r.pending || roleText) { delete r.pending; this.saveRecipe(r); }
    this.setLive(r.sessionId, { status: 'active', turnId: res?.turn?.id ?? null, ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}) });
    return res?.turn?.id ?? null;
  }

  /**
   * sessions.set for a Longhall thread (0.15.2): model, effort, approval policy and sandbox are stored in the recipe
   * and sent as overrides with the next turn/start (Codex has no live settings call; a running turn keeps its
   * settings, the change applies from the next turn). 0.16.1: never + danger-full-access is allowed (the owner's
   * decision, as in Codex Desktop).
   *
   * 0.18.6: `role` gives the thread a Longhall role without losing its conversation: stored in the recipe at once (the
   * coordinator alias, relay and peers see it), its text goes with the next message (roleMessagePending) and becomes
   * the thread's developer instructions with the next resume - a restart (unload + resume, same conversation) when the
   * thread is loaded now (needsRestart), so a later compaction keeps the role.
   */
  set(s: any, p: { model?: unknown; effort?: unknown; approvalPolicy?: unknown; sandbox?: unknown; permissionMode?: unknown; role?: unknown }) {
    if (p.permissionMode !== undefined) throw new RpcError(ERR.PARAMS, 'Codex threads have no permission mode - change approvalPolicy (untrusted | on-request | never) or sandbox (read-only | workspace-write | danger-full-access)');
    const r = this.requireOwned(s);
    const given = CODEX_SET_FIELDS.filter(k => p[k] !== undefined && p[k] !== null && p[k] !== '');
    const roleGiven = p.role !== undefined && p.role !== null && p.role !== '';
    if (!given.length && !roleGiven) throw new RpcError(ERR.PARAMS, `nothing to change - pass one of ${[...CODEX_SET_FIELDS, 'role'].join(', ')}`);
    if (roleGiven && (typeof p.role !== 'string' || !ROLE_NAME_RE.test(p.role))) throw new RpcError(ERR.PARAMS, 'role: a role name (letters, digits, - and _)');
    // a role Codex cannot run is refused before anything changes
    if (roleGiven && p.role !== r.role) this.roleText(p.role as string);
    if (p.model != null && p.model !== '' && (typeof p.model !== 'string' || !MODEL_ID_RE.test(p.model))) throw new RpcError(ERR.PARAMS, 'model: a model id (codex.models)');
    if (p.effort != null && p.effort !== '' && (typeof p.effort !== 'string' || !EFFORT_RE.test(p.effort))) throw new RpcError(ERR.PARAMS, 'effort: none | minimal | low | medium | high | xhigh | max | ultra');
    if (p.approvalPolicy != null && p.approvalPolicy !== '' && !APPROVAL_POLICIES.includes(p.approvalPolicy as AskForApproval)) throw new RpcError(ERR.PARAMS, `approvalPolicy: one of ${APPROVAL_POLICIES.join(', ')}`);
    if (p.sandbox != null && p.sandbox !== '' && !SANDBOX_MODES.includes(p.sandbox as SandboxMode)) throw new RpcError(ERR.PARAMS, `sandbox: one of ${SANDBOX_MODES.join(', ')}`);
    const next = { model: r.model, effort: r.effort, approvalPolicy: r.approvalPolicy, sandbox: r.sandbox } as Record<typeof CODEX_SET_FIELDS[number], any>;
    for (const k of given) next[k] = p[k];
    const changed: CodexPending = {};
    for (const k of given) if (next[k] !== (r as any)[k]) (changed as any)[k] = next[k];
    const l = this.live.get(r.sessionId);
    const turnRunning = !!l && l.status === 'active';
    if (Object.keys(changed).length) {
      Object.assign(r, changed);
      r.pending = { ...(r.pending || {}), ...changed };
      this.saveRecipe(r);
      this.deps.log(`codex: settings of ${r.sessionId} changed (${Object.entries(changed).map(([k, v]) => `${k}=${v}`).join(', ')}), applied with the next turn`);
      this.ev(r.sessionId, `settings changed: ${Object.entries(changed).map(([k, v]) => `${k} ${v}`).join(', ')} (from the next turn)`);
    }
    let roleChanged = false;
    if (roleGiven && p.role !== r.role) {
      const before = r.role ?? null;
      r.role = p.role as string;
      r.roleMessagePending = true;
      this.saveRecipe(r);
      roleChanged = true;
      this.deps.log(`codex: role of ${r.sessionId} set to ${r.role}${before ? ` (was ${before})` : ''}`);
      this.ev(r.sessionId, `role set to ${r.role}${before ? ` (was ${before})` : ''}: its instructions go with the next message${l && l.status !== 'notLoaded' ? '; a restart (same conversation) makes them the thread\'s developer instructions' : ''}`);
    }
    const loaded = !!l && l.status !== 'notLoaded';
    return {
      sessionId: r.sessionId, tool: 'codex', changed: { ...changed, ...(roleChanged ? { role: r.role } : {}) }, unchanged: [...given.filter(k => !(k in changed)), ...(roleGiven && !roleChanged ? ['role'] : [])],
      settings: { model: r.model, effort: r.effort, approvalPolicy: r.approvalPolicy, sandbox: r.sandbox, ...(r.role ? { role: r.role } : {}) },
      pending: r.pending && Object.keys(r.pending).length ? { ...r.pending } : null,
      // Codex applies settings per turn: always from the next turn/start; turnRunning = a turn is running right now
      appliesOnNextTurn: true, turnRunning,
      ...(roleChanged ? {
        roleMessagePending: true,
        // loaded in the app-server = its settings come from an earlier start/resume without the role: a restart (unload
        // + resume, the conversation stays) gives them the role, so it survives a compaction
        needsRestart: loaded,
        note: `role ${r.role} is set: the coordinator alias, relay and peers see it now; its instructions go to Codex with the next message${loaded ? '; restart the thread (same conversation, only with the user\'s consent) so they stay after a context compaction' : ' and as developer instructions when the thread is loaded'}`,
      } : {}),
    };
  }

  async send(s: any, p: { text: string; force?: boolean; images?: unknown }) {
    const r = this.requireOwned(s);
    const images = codexImages(this.deps.stateDir, r.sessionId, p.images);
    if (typeof p.text !== 'string' || (!p.text.length && !images.length)) throw new RpcError(ERR.PARAMS, 'text or images required');
    const checkDialog = () => {
      const live = this.live.get(r.sessionId);
      if (this.deps.queue.list().some(q => q.sessionId === r.sessionId) || live?.flags.some(f => ['waitingOnApproval', 'waitingOnUserInput'].includes(f))) {
        throw new RpcError(ERR.DIALOG_OPEN, 'Codex is waiting for the user; messages cannot answer or bypass its approval or input request');
      }
    };
    checkDialog();
    let srv: AppServer;
    try { srv = await this.ensureLoaded(r); }
    catch (e: any) {
      // 0.18.11: a resume failure is not proof that another writer/transport is safe to use - no exec fallback.
      // No turn RPC has been sent; retain the draft (and its images) and report the original failure.
      throw new RpcError(ERR.STATE, `Codex thread could not be loaded; message not sent${images.length ? ', images not sent' : ''}: ${e.message}`, { notSent: true, stage: 'thread/resume', ...(images.length ? { images: images.length } : {}) });
    }
    const l = this.live.get(r.sessionId);
    checkDialog();
    if (l?.status === 'active') {
      // Codex supports follow-ups natively; an explicit force:false requests a later turn.
      if (p.force === false) throw new RpcError(ERR.STATE, 'Codex thread is working - queued for the next turn', { state: 'working' });
      if (l.turnId) {
        try {
          await srv.request('turn/steer', { threadId: r.sessionId, input: turnInput(p.text, null, images), expectedTurnId: l.turnId }, 30000);
        } catch (e) {
          // A rejected steer may race with completion. Do not replay blindly: a timeout/disconnect can mean
          // the input was accepted. Even an explicit rejection leaves the sender in control of the next turn.
          if (e instanceof AppServerError && [-32600, -32602].includes(e.code)) throw new RpcError(ERR.STATE, `Codex rejected the follow-up: ${e.message}`, { state: 'working', notSent: true });
          throw e;
        }
        this.ev(r.sessionId, `message added to the running turn: ${oneLine(p.text, 120)}`);
        return { ok: true, sessionId: r.sessionId, steered: true, draft: null };
      }
      throw new RpcError(ERR.STATE, 'Codex is working but its turn id is not available yet; message not sent', { state: 'working', notSent: true });
    }
    const turnId = await this.startTurn(srv, r, p.text, images);
    this.saveRecipe(r);
    return { ok: true, sessionId: r.sessionId, turnId, draft: null };
  }

  // ---------- 0.16.1: close, restart and clear a Longhall thread (the panel's session actions) ----------

  /** Unloads the thread from Longhall's app-server (thread/unsubscribe) after interrupting a running turn. */
  private async unload(r: CodexRecipe, providerLoaded = false) {
    const l = this.live.get(r.sessionId);
    const srv = this.serverOf(profileOfRecipe(r));
    if (!srv?.running || (!providerLoaded && (!l || l.status === 'notLoaded'))) { this.setLive(r.sessionId, { status: 'notLoaded' }); return; }
    if (l?.status === 'active' && l.turnId) { try { await srv.request('turn/interrupt', { threadId: r.sessionId, turnId: l.turnId }, 30000); } catch { /* the turn may have ended meanwhile */ } }
    await srv.request('thread/unsubscribe', { threadId: r.sessionId }, 30000);
    this.setLive(r.sessionId, { status: 'notLoaded', turnId: null } as any);
  }

  /**
   * Close session: interrupts a running turn, unloads the thread and marks it closed (state ended). The rollout stays
   * and Codex Desktop is not touched (no archive); Restart opens it again.
   */
  async kill(s: any) {
    const r = this.requireOwned(s);
    await this.unload(r);
    r.closedAt = new Date().toISOString();
    this.saveRecipe(r);
    this.stateChanged(r.sessionId);
    this.deps.log(`codex: thread ${r.sessionId} closed`);
    this.ev(r.sessionId, 'closed in Longhall (unloaded from the app-server)');
    return { ok: true, sessionId: r.sessionId, tool: 'codex', closed: true };
  }

  /**
   * Restart: unloads the thread and resumes it with the recipe's settings (and changes: model, effort, approval policy,
   * sandbox, role). 0.24.0: changes.profile moves the thread to another account profile (same conversation, the shared
   * thread store): unloaded from the old profile's app-server, resumed in the new one's (e.g. after a usage limit).
   */
  async restart(s: any, p: { changes?: any; takeover?: boolean; confirm?: boolean; actor?: string; profile?: string | null } = {}) {
    if (p.takeover === true && !this.loadRecipe(s.sessionId)) {
      if (p.confirm !== true) throw new RpcError(ERR.NEEDS_CONFIRM, 'takeover requires confirm (a user decision)');
      return this.takeover(s, { actor: p.actor, profile: p.profile ?? p.changes?.profile });
    }
    const r = this.requireOwned(s);
    const ch = p.changes || {};
    let moveTo: string | null = null;
    if (ch.profile !== undefined && ch.profile !== null) {
      if (ch.profile !== '' && (typeof ch.profile !== 'string' || !PROFILE_ID.test(ch.profile))) throw new RpcError(ERR.PARAMS, 'changes.profile: a profile id');
      const target = profileOfRecipe({ profile: ch.profile });
      if (target !== DEFAULT_PROFILE && !findProfile(target)) throw new RpcError(ERR.PARAMS, `changes.profile: account profile ${target} does not exist on this machine (profiles.list)`, { profile: target });
      if (target !== profileOfRecipe(r)) moveTo = target;
    }
    const allowed = CODEX_SET_FIELDS.filter(k => ch[k] !== undefined && ch[k] !== null && ch[k] !== '');
    // 0.18.6: changes.role gives the thread a role (sessions.set role) and the resume below makes it its instructions
    const role = ch.role !== undefined && ch.role !== null && ch.role !== '' ? ch.role : undefined;
    if (allowed.length || role !== undefined) this.set(s, { ...Object.fromEntries(allowed.map(k => [k, ch[k]])), ...(role !== undefined ? { role } : {}) });
    const r2 = this.loadRecipe(r.sessionId) || r;
    this.restarting.add(r2.sessionId);
    this.stateChanged(r2.sessionId);
    try {
      this.ev(r2.sessionId, `restart: unloading and resuming the thread${moveTo ? ` on account profile ${moveTo}` : ''}`);
      const from = profileOfRecipe(r2);
      // moving away from a profile whose app-server is not running (or no longer starts): the thread is not loaded there
      const provider = moveTo ? (this.serverOf(from)?.running ? this.serverOf(from)! : null) : await this.ensureServer(from);
      if (provider) {
        // Unsubscribe acknowledges detachment immediately. The provider can keep the old
        // thread resident for another minute; resuming it then would rejoin the old instance.
        await this.unload(r2, await this.providerHasThread(provider, r2.sessionId));
        const deadline = Date.now() + 120000;
        while (await this.providerHasThread(provider, r2.sessionId)) {
          if (Date.now() >= deadline) throw new RpcError(ERR.STATE, 'Codex still has this thread loaded. Restart timed out before resume.');
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      } else this.setLive(r2.sessionId, { status: 'notLoaded', turnId: null } as any);
      if (moveTo) {
        if (moveTo === DEFAULT_PROFILE) delete r2.profile; else r2.profile = moveTo;
        this.saveRecipe(r2);
        this.where.set(r2.sessionId, moveTo);
        this.deps.log(`codex: thread ${r2.sessionId} moved from profile ${from} to ${moveTo}`);
        this.ev(r2.sessionId, `account profile changed: ${from} -> ${moveTo}`);
      }
      r2.closedAt = null;
      await this.ensureLoaded(r2, true);
      r2.restartedAt = new Date().toISOString();
      this.saveRecipe(r2);
      this.ev(r2.sessionId, 'restart complete: conversation resumed and ready for a message');
      return { ok: true, sessionId: r2.sessionId, tool: 'codex', restarted: true, settings: { model: r2.model, effort: r2.effort, approvalPolicy: r2.approvalPolicy, sandbox: r2.sandbox, ...(r2.role ? { role: r2.role } : {}) }, profile: profileOfRecipe(r2), ...(moveTo ? { profileChanged: true } : {}), ...(r2.roleMessagePending ? { roleMessagePending: true } : {}) };
    } catch (err: any) {
      this.ev(r2.sessionId, `restart failed: ${oneLine(err.message, 220)}`);
      throw err;
    } finally {
      this.restarting.delete(r2.sessionId);
      this.stateChanged(r2.sessionId);
    }
  }

  private async providerHasThread(provider: AppServer, id: string) {
    let cursor: string | null = null;
    do {
      const page: { data: string[]; nextCursor?: string | null } = await provider.request('thread/loaded/list', { cursor }, 10000);
      if (page.data.includes(id)) return true;
      cursor = page.nextCursor ?? null;
    } while (cursor);
    return false;
  }

  /** Clear: a new thread in the same directory with the same settings and name (Codex has no /clear); the old one is closed. */
  async clear(s: any) {
    const r = this.requireOwned(s);
    const l = this.live.get(r.sessionId);
    if (l && l.status === 'active') throw new RpcError(ERR.STATE, 'the Codex thread is working - clear works when it is idle (or interrupt first)', { state: 'working' });
    const created: any = await this.create({ recipe: { tool: 'codex', cwd: r.cwd, name: r.name, model: r.model, effort: r.effort, approvalPolicy: r.approvalPolicy, sandbox: r.sandbox, ...(r.role ? { role: r.role } : {}), ...(r.profile ? { profile: r.profile } : {}) }, actor: r.createdBy });
    const nr = this.loadRecipe(created.sessionId);
    if (nr && r.orderId) { nr.orderId = r.orderId; this.saveRecipe(nr); }
    this.ev(r.sessionId, `clear: continued in a new thread ${created.sessionId}`);
    this.ev(created.sessionId, `clear: continues thread ${r.sessionId}`);
    await this.kill(s);
    const successor = this.loadRecipe(created.sessionId);
    if (successor) this.saveRecipe({ ...successor, clearedFrom: r.sessionId, clearedAt: new Date().toISOString() });
    return { ok: true, sessionId: r.sessionId, newSessionId: created.sessionId, tool: 'codex', cleared: true };
  }

  /**
   * 0.17.4: takes over a thread of another client (Codex Desktop, the Codex TUI) after the user confirmed it is closed
   * there: a recipe with the thread's own settings, then thread/resume in Longhall's app-server - from then it is a
   * Longhall thread (send, Clear, Close, Restart, rename, settings). One thread must not be driven by two processes, so
   * a running turn and a subagent thread (its parent drives it) are refused.
   */
  async takeover(s: any, p: { actor?: string; profile?: string | null } = {}) {
    if (this.loadRecipe(s.sessionId)) return { ok: true, sessionId: s.sessionId, tool: 'codex', takenOver: false, note: 'already a Longhall thread' };
    if (!this.installed()) throw new RpcError(ERR.STATE, 'Codex is not installed on this machine');
    if (s.parentId || s.codex?.agentPath) throw new RpcError(ERR.STATE, 'a subagent thread is driven by its parent thread - take over the parent instead');
    if (s.state === 'working' || s.state === 'permission') throw new RpcError(ERR.STATE, `the thread is working in ${s.codex?.owner || 'its client'} - let the turn end and close the thread there, then take it over`, { state: s.state });
    if (!s.cwd || !existsSync(s.cwd)) throw new RpcError(ERR.STATE, `the thread's directory does not exist here: ${s.cwd || '(none)'}`);
    // 0.24.0: continued on the default profile's login unless the takeover names a profile
    const r = validateCodexRecipe({ tool: 'codex', cwd: s.cwd, name: s.name, model: s.model && MODEL_ID_RE.test(s.model) ? s.model : null, effort: s.effort && EFFORT_RE.test(s.effort) ? s.effort : null, approvalPolicy: APPROVAL_POLICIES.includes(s.codex?.approvalPolicy) ? s.codex.approvalPolicy : undefined, sandbox: SANDBOX_MODES.includes(s.codex?.sandbox) ? s.codex.sandbox : undefined, ...(p.profile ? { profile: p.profile } : {}) });
    if (r.profile && !findProfile(r.profile)) throw new RpcError(ERR.PARAMS, `profile: account profile ${r.profile} does not exist on this machine (profiles.list)`, { profile: r.profile });
    r.sessionId = s.sessionId;
    r.machine = this.deps.machine;
    r.path = s.transcriptPath ?? null;
    if (p.actor) r.createdBy = p.actor;
    r.takenOver = { from: s.codex?.owner || 'unknown', at: new Date().toISOString() };
    this.saveRecipe(r);
    try { await this.ensureLoaded(r); }
    catch (e: any) { try { unlinkSync(join(this.recipesDir(), `${r.sessionId}.json`)); } catch { /* not written */ } throw e; }
    this.ev(r.sessionId, `taken over by Longhall from ${r.takenOver.from} (model ${r.model ?? 'default'}, approvals ${r.approvalPolicy}, sandbox ${r.sandbox})`);
    this.deps.log(`codex: thread ${r.sessionId} taken over from ${r.takenOver.from}`);
    this.stateChanged(r.sessionId);
    return { ok: true, sessionId: r.sessionId, tool: 'codex', takenOver: true, from: r.takenOver.from, profile: profileOfRecipe(r), settings: { model: r.model, effort: r.effort, approvalPolicy: r.approvalPolicy, sandbox: r.sandbox } };
  }

  /**
   * 0.17.3: renames a Longhall thread - `thread/name/set` when the app-server has it loaded, else (or when the index
   * does not show it) a line in session_index.jsonl like Codex writes; the recipe name follows (Clear keeps it).
   */
  async rename(s: any, name: string) {
    const r = this.requireOwned(s);
    const l = this.live.get(r.sessionId);
    let applied = 'index';
    const srv = this.serverOf(profileOfRecipe(r));
    if (srv?.running && l && l.status !== 'notLoaded') {
      try { await srv.request('thread/name/set', { threadId: r.sessionId, name }, 15000); applied = 'app-server'; }
      catch (e: any) { this.deps.log(`codex: thread/name/set ${r.sessionId} failed: ${e.message}`); }
    }
    if (threadNames(this.home).get(r.sessionId)?.name !== name) { appendThreadName(this.home, r.sessionId, name); if (applied !== 'app-server') applied = 'index'; }
    r.name = name;
    this.saveRecipe(r);
    this.ev(r.sessionId, `renamed in Longhall: ${name}`);
    this.stateChanged(r.sessionId);
    return { ok: true, sessionId: r.sessionId, name, verified: true, applied };
  }

  async interrupt(s: any) {
    const r = this.requireOwned(s);
    const l = this.live.get(r.sessionId);
    const srv = this.serverOf(profileOfRecipe(r));
    if (!srv?.running || !l || l.status !== 'active' || !l.turnId) return { ok: true, sessionId: r.sessionId, note: 'no running turn' };
    await srv.request('turn/interrupt', { threadId: r.sessionId, turnId: l.turnId }, 30000);
    this.ev(r.sessionId, 'interrupt sent from Longhall');
    return { ok: true, sessionId: r.sessionId };
  }

  // ---------- fallback without the app-server protocol: codex exec ----------

  private execArgs(r: CodexRecipe): string[] {
    // codex exec has no interactive approvals: never --dangerously-bypass-approvals-and-sandbox, never --approve-for-me
    return ['--json', '-s', r.sandbox, '-C', r.cwd, ...(r.model ? ['-m', r.model] : []), ...(r.effort ? ['-c', `model_reasoning_effort="${r.effort}"`] : []), '--skip-git-repo-check'];
  }

  private spawnExec(args: string[], r: CodexRecipe): Promise<string | null> {
    return new Promise(resolve => {
      // 0.24.0: a profile's thread runs on the profile's login (its CODEX_HOME); the default profile's env is unchanged
      const env = { ...process.env, ...(r.profile ? profileEnv(r.profile, 'codex') : {}) };
      delete env.CLAUDE_CODE_OAUTH_TOKEN;
      const child = spawn(this.binary().path!, args, { cwd: r.cwd, env, stdio: ['ignore', 'pipe', 'ignore'], detached: true });
      let buf = '', done = false;
      const finish = (v: string | null) => { if (!done) { done = true; resolve(v); } };
      child.stdout!.on('data', d => {
        buf += d;
        const m = /"(?:thread_id|session_id)"\s*:\s*"([0-9a-f-]{36})"/.exec(buf);
        if (m) finish(m[1]);
        if (buf.length > 1 << 20) buf = buf.slice(-4096);
      });
      child.on('exit', () => finish(null));
      child.on('error', () => finish(null));
      setTimeout(() => finish(null), 30000).unref?.();
      child.unref();
    });
  }

  private async createWithExec(r: CodexRecipe, prompt: string, launchKey?: string, mapping?: string) {
    const config = mapping ? ['-c', 'developer_instructions=' + JSON.stringify(mapping)] : [];
    const id = await this.spawnExec(['exec', ...this.execArgs(r), ...config, prompt], r);
    if (!id) throw new RpcError(ERR.STATE, 'codex app-server is not available and codex exec did not report a thread id');
    r.sessionId = id;
    r.skillLaunch = launchKey;
    r.machine = this.deps.machine;
    r.path = findRollout(this.home, id);
    this.saveRecipe(r);
    return { sessionId: id, tool: 'codex', cwd: r.cwd, model: r.model, effort: r.effort, approvalPolicy: r.approvalPolicy, sandbox: r.sandbox, profile: profileOfRecipe(r), started: true, promptSent: true, notes: ['started with codex exec (no app-server): approvals are not available, the run is non-interactive'], via: 'exec' };
  }

  // ---------- models and limits ----------

  /** codex.models {profile?}: the models the profile's login offers (default: the default profile). */
  async models(p: { profile?: string | null } = {}) {
    const srv = await this.ensureServer(profileOfRecipe(p));
    const out: any[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const r: any = await srv.request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) }, 30000);
      for (const m of r?.data || []) out.push({ id: m.id, displayName: m.displayName, description: m.description, isDefault: !!m.isDefault, hidden: !!m.hidden, defaultEffort: m.defaultReasoningEffort ?? null, efforts: (m.supportedReasoningEfforts || []).map((e: any) => e.reasoningEffort) });
      cursor = r?.nextCursor || null;
      if (!cursor) break;
    }
    // Available current Astra models can be absent from a long-lived provider's model cache.
    if (!out.some(m => m.id === 'gpt-6.2-astra')) out.unshift({ id: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra', description: 'GPT-6.2 Astra', isDefault: true, hidden: false, defaultEffort: 'high', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] });
    return { models: out.map(m => ({ ...m, isDefault: m.id === 'gpt-6.2-astra', ...(m.id === 'gpt-6.2-astra' ? { defaultEffort: 'high' } : {}) })), approvalPolicies: APPROVAL_POLICIES, sandboxModes: SANDBOX_MODES };
  }

  /**
   * Newest rate-limit reading found in rollouts (token_count events) - a fallback when the live read fails.
   * 0.24.0: only threads of the profile (by recipe; threads without one are the default profile's).
   */
  rolloutLimit(profile: string = DEFAULT_PROFILE): { reading: CodexLimit; at: string; threadId: string } | null {
    let best: { reading: CodexLimit; at: string; threadId: string } | null = null;
    for (const f of listRollouts(this.home, Date.now() - 14 * DAY, { max: 40 }).slice(0, 40)) {
      if (this.threadProfile(f.id, f.meta?.parentThreadId) !== profile) continue;
      const t = this.tail(f.path);
      if (t.limit && (!best || t.limit.at > best.at)) best = { reading: t.limit.reading, at: t.limit.at, threadId: f.id };
      if (best && f.mtimeMs < Date.parse(best.at)) break;
    }
    return best;
  }

  /**
   * codex.limits {refresh?, maxAgeSec?, profile?}: the weekly limit reading of a profile's login (default: the default
   * profile). Primary source: a live account read through the profile's app-server (account/rateLimits/read; also kept
   * fresh from account/rateLimits/updated while it runs), at most every maxAgeSec unless refresh. Fallback: the newest
   * token_count reading in the profile's rollouts (may be stale).
   */
  async limits(p: { refresh?: boolean; maxAgeSec?: number; profile?: string | null } = {}) {
    const profile = profileOfRecipe(p);
    const st = { installed: this.installed(), enabled: this.cfg.enabled, ...(profile !== DEFAULT_PROFILE ? { profile } : {}) };
    if (!this.installed()) return { ...st, live: null, rollout: this.cfg.enabled ? this.rolloutLimit(profile) : null, error: this.cfg.enabled ? 'codex not installed' : 'disabled' };
    const slot = this.slot(profile);
    const maxAge = (Number(p.maxAgeSec) > 0 ? Number(p.maxAgeSec) : 300) * 1000;
    const fresh = slot.limitLive && Date.now() - Date.parse(slot.limitLive.at) < maxAge;
    if (p.refresh || !fresh) {
      try {
        const srv = await this.ensureServer(profile);
        const r: any = await srv.request('account/rateLimits/read', null, 30000);
        const reading = normalizeLimit(r?.rateLimits);
        const by: Record<string, CodexLimit> = {};
        for (const [k, v] of Object.entries<any>(r?.rateLimitsByLimitId || {})) { const n = normalizeLimit(v); if (n) by[k] = n; }
        if (reading) slot.limitLive = { reading, at: new Date().toISOString(), accountKey: accountKey(r?.accountId), byLimitId: by };
        slot.limitError = null;
        // a limits-only start: stop the app-server again soon unless a Longhall thread of the profile is loaded in it
        if (![...this.live].some(([id, l]) => l.status !== 'notLoaded' && this.profileOf(id) === profile)) this.touch(slot, 60e3);
      } catch (e: any) { slot.limitError = e.message; }
    }
    return { ...st, live: slot.limitLive ? { ...slot.limitLive, source: 'app-server' } : null, rollout: this.rolloutLimit(profile), error: slot.limitError };
  }

  /**
   * Generic plan-limit readings (0.13.0): the cached app-server reading (every entry of rateLimitsByLimitId, else the
   * main snapshot) and the newest token_count rate limits of each recent rollout (cheap: cached rollout tails).
   *
   * 0.24.0, account profiles: `profile` = the readings of that profile only. Without it: the default profile's
   * readings (exactly as before profiles, untagged) followed by every other profile's whose app-server ran in this
   * agent - tagged `profile: <id>`, its rollout readings carrying the profile's account key (skipped while the key is
   * not known yet, so they are never counted for another account). A rollout counts for the profile of its thread's
   * recipe; threads without a recipe (other clients) are the default profile's.
   */
  limitReadings(days = 8, profile?: string | null): (LimitReading & { profile?: string })[] {
    if (!this.cfg.enabled) return [];
    const only = profile === undefined || profile === null || profile === '' ? null : profileOfRecipe({ profile });
    const profiles = only ? [only] : [DEFAULT_PROFILE, ...[...this.slots.keys()].filter(k => k !== DEFAULT_PROFILE)];
    const machine = this.deps.machine;
    const files = listRollouts(this.home, Date.now() - days * DAY, { max: 30, slackDays: 1 }).slice(0, 30);
    const out: (LimitReading & { profile?: string })[] = [];
    for (const prof of profiles) {
      const tag = prof === DEFAULT_PROFILE ? {} : { profile: prof };
      const ll = this.slots.get(prof)?.limitLive ?? null;
      const mine: LimitReading[] = [];
      if (ll) {
        const by = Object.entries(ll.byLimitId || {});
        const ctx = { kind: 'codex-appserver' as const, machine, at: ll.at, account: ll.accountKey };
        if (by.length) for (const [k, v] of by) mine.push(...codexSnapshotReadings(v, k, ctx));
        else mine.push(...codexSnapshotReadings(ll.reading, null, ctx));
      }
      // another profile's rollout readings need its account key (from a live read) to be told apart from the default's
      const rolloutAccount = prof === DEFAULT_PROFILE ? undefined : ll?.accountKey;
      if (prof === DEFAULT_PROFILE || rolloutAccount) {
        for (const f of files) {
          if (this.threadProfile(f.id, f.meta?.parentThreadId) !== prof) continue;
          const t = this.tail(f.path);
          if (t.limit) mine.push(...codexSnapshotReadings(t.limit.reading, t.limit.reading.limitId, { kind: 'codex-rollout', machine, at: new Date(Date.parse(t.limit.at)).toISOString(), sessionId: f.id, ...(rolloutAccount ? { account: rolloutAccount } : {}) }));
        }
      }
      for (const x of mine) out.push({ ...x, ...tag });
    }
    return out;
  }

  /**
   * A live account read now (the OpenAI "probe"): account/rateLimits/read through Longhall's own app-server of the
   * profile (default: the default profile), no model turn.
   */
  async limitProbe(p: { profile?: string | null } = {}): Promise<{ readings: LimitReading[]; error: string | null; installed: boolean }> {
    if (!this.installed()) return { readings: [], error: this.cfg.enabled ? 'codex not installed' : 'codex disabled in the agent config', installed: false };
    const profile = profileOfRecipe(p);
    const t0 = Date.now();
    const r = await this.limits({ refresh: true, profile });
    const ll = this.slots.get(profile)?.limitLive;
    if (!ll || Date.parse(ll.at) < t0 - 1000) return { readings: [], error: r.error || 'the account read returned no rate limits', installed: true };
    return { readings: this.limitReadings(8, profile).filter(x => x.source.kind === 'codex-appserver'), error: null, installed: true };
  }
}

export type { CodexTokens };
export { tokensOf };
