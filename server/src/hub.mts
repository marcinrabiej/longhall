// Hub: connections to the agents of all machines, cache of sessions/directories/requests, transcript subscriptions,
// fan-out of notifications to browsers and the ONLY place where agent methods are executed (guard + audit log).
import { trackUnseen, type UnseenMarks } from './unseen.mjs';
import { SessionLimits } from './sessionlimit.mjs';
import { COORDINATOR_KEY, COORDINATOR_AUTO_RESTART, coordinatorEligible, restartedCoordinator, type CoordinatorSelection } from './coordinator.mjs';
import type { ClaudeAuthView } from './claudeauth.mjs';
import { EventEmitter } from 'node:events';
import { AgentConnection, AgentError, ConnOpts } from './agentconn.mjs';
import type { MachineDef, ServerConfig } from './config.mjs';
import type { Db } from './db.mjs';
import { buildDirs, MachineNode, type SessionNode } from './tree.mjs';
import { machineDelta, nodeOfBase, sameDirs, wireBase, type WireBase } from '../../shared/treedelta.mjs';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public data?: any) { super(message); }
}

/** Agent methods that change state (audited). */
/** Write calls after which the session list is read again a moment later (0.16.14). */
const FOLLOW_UP_METHODS = new Set(['sessions.create', 'sessions.restart', 'sessions.clear', 'sessions.kill', 'sessions.rename']);
/** 0.24.0: id of a machine's own logins (agent/src/profiles.mts). */
export const DEFAULT_PROFILE = 'default';
export const WRITE_METHODS = new Set(['sessions.reveal', 'sessions.stopBackground', 'profiles.create', 'profiles.rename', 'profiles.remove', 'profiles.login', 'sessions.send', 'sessions.clearDraft', 'sessions.interrupt', 'sessions.set', 'sessions.restart', 'sessions.kill', 'sessions.create', 'sessions.answerDialog', 'sessions.agyRespond', 'sessions.clear', 'sessions.rename', 'sessions.upload', 'permissions.respond', 'mcp.add', 'mcp.remove', 'worktree.remove',
  'armory.apply', 'armory.enroll', 'armory.unenroll', 'armory.fs.write', 'armory.fs.remove', 'armory.git', 'armory.mcp.adopt', 'armory.skill.remove', 'armory.projectSkills.write', 'armory.projectSkills.remove', 'armory.projectSkills.commit', 'armory.projectSkills.link', 'armory.libraryRepo.prepare', 'armory.import.fetch', 'armory.libraryCopy.replace', 'projects.clone', 'projects.setDirectories', 'projects.mkdir', 'projects.addRemote', 'limits.probe', 'routines.exec', 'roles.overlay.write']);
/** Armory methods (agent protocol 2, 0.10.0): only for agents that report protocol >= 2. */
export const ARMORY_METHODS = new Set(['inventory.get', 'armory.status', 'armory.preview', 'armory.nodeFiles', 'armory.fs.tree', 'armory.fs.read', 'armory.apply', 'armory.enroll', 'armory.unenroll', 'armory.fs.write', 'armory.fs.remove', 'armory.git', 'armory.mcp.extract', 'armory.mcp.adopt', 'armory.skill.remove', 'armory.projectSkills.list', 'armory.projectSkills.read', 'armory.projectSkills.write', 'armory.projectSkills.remove', 'armory.projectSkills.commit', 'armory.projectSkills.link', 'armory.libraryRepo.status', 'armory.libraryRepo.read', 'armory.libraryRepo.prepare', 'armory.import.fetch', 'armory.libraryCopy.replace', 'armory.projectAgents.list', 'armory.projectAgents.read']);
export const ARMORY_PROTOCOL = 2;
/** Codex tool adapter methods (agent protocol 3, 0.11.0): only for agents that report protocol >= 3. */
export const CODEX_METHODS = new Set(['codex.status', 'codex.limits', 'codex.models', 'codex.usage']);
export const TOOLS_PROTOCOL = 3;
/** One canon for all tools (agent protocol 4, 0.12.0): the Antigravity target, MCP extraction / adoption, per-tool node files. */
export const CANON_METHODS = new Set(['armory.mcp.extract', 'armory.mcp.adopt']);
export const CANON_PROTOCOL = 4;
/** Generic plan limits (agent protocol 5, 0.13.0): readings of every provider and limit probes. */
export const LIMITS_METHODS = new Set(['limits.readings', 'limits.probe']);
export const LIMITS_PROTOCOL = 5;
/** Antigravity CLI sessions, /clear and rename (agent protocol 6, 0.14.0). */
export const SESSIONS6_METHODS = new Set(['sessions.clear', 'sessions.rename']);
export const AGY_PROTOCOL = 6;
/** Routine sessions (agent protocol 7, 0.15.0, feature `routine-sessions`): the routine marker, permission rules, skip-permissions. */
export const ROUTINE_PROTOCOL = 7;
export function routineSessionsAvailable(info: any): { available: boolean; reason: string | null } {
  if (!info) return { available: false, reason: 'machine is offline' };
  if (Number(info.protocol) >= ROUTINE_PROTOCOL && (info.features || []).includes('routine-sessions')) return { available: true, reason: null };
  return { available: false, reason: `agent ${info.agentVersion || '(unknown version)'} does not support routine sessions - upgrade the agent to 0.15.0 or newer` };
}
/**
 * The routine scheduler's capability (0.15.0): only code holding this symbol (RoutineService) may pass the routine
 * marker, permission rules or skip-permissions in a session recipe. A symbol cannot come from JSON, so no HTTP route,
 * service token, dispatcher MCP or raw RPC call can carry it.
 */
export const SCHEDULER: unique symbol = Symbol('longhall-routine-scheduler');
/** Only the authenticated, confirmed web route can supply this in-process capability. */
export const AGY_PANEL_DECISION: unique symbol = Symbol('agy-panel-decision');
/** Recipe fields only the routine scheduler sets (0.15.1: `env`). */
export const SCHEDULER_RECIPE_FIELDS = ['routine', 'skipPermissions', 'permissions', 'env'];
/**
 * Agent methods only the routine scheduler calls (0.15.1): `routines.exec` runs a routine's pre / post shell step -
 * arbitrary command execution on the machine, so the same capability as skip-permissions, never anything else.
 */
export const SCHEDULER_METHODS = new Set(['routines.exec']);
/** Routine steps and environment (0.15.1, protocol 7 + feature `routine-steps`). */
export function routineStepsAvailable(info: any): { available: boolean; reason: string | null } {
  if (!info) return { available: false, reason: 'machine is offline' };
  if (Number(info.protocol) >= ROUTINE_PROTOCOL && (info.features || []).includes('routine-steps')) return { available: true, reason: null };
  return { available: false, reason: `agent ${info.agentVersion || '(unknown version)'} does not support routine steps and environment - upgrade the agent to 0.15.1 or newer` };
}
/** Can the agent of this machine start Antigravity sessions (protocol 6 and the agy CLI installed)? */
export function agyAvailable(info: any): { available: boolean; reason: string | null } {
  if (!info) return { available: false, reason: 'machine is offline' };
  if (!(Number(info.protocol) >= AGY_PROTOCOL)) return { available: false, reason: `agent ${info.agentVersion || '(unknown version)'} does not support Antigravity sessions - upgrade the agent to 0.14.0 or newer` };
  return { available: true, reason: null };
}
/** Does the agent of this machine speak the one-canon protocol (Antigravity target, MCP servers per tool)? */
export function canonAvailable(info: any): { available: boolean; reason: string | null } {
  if (!info) return { available: false, reason: 'machine is offline' };
  if (Number(info.protocol) >= CANON_PROTOCOL) return { available: true, reason: null };
  return { available: false, reason: `agent ${info.agentVersion || '(unknown version)'} does not support Antigravity and MCP servers from the armory - upgrade the agent to 0.12.0 or newer` };
}
/** Does the agent of this machine speak the tools protocol (Codex)? */
export function toolsAvailable(info: any): { available: boolean; reason: string | null } {
  if (!info) return { available: false, reason: 'machine is offline' };
  if (Number(info.protocol) >= TOOLS_PROTOCOL) return { available: true, reason: null };
  return { available: false, reason: `agent ${info.agentVersion || '(unknown version)'} does not support Codex - upgrade the agent to 0.11.0 or newer` };
}
/** Codex approval policies and sandboxes a service token may use (the others approve without the user or skip the sandbox). */
// 0.16.1: the dispatcher may also start and switch Codex threads with full access (danger-full-access) and approval
// policy never, as Codex Desktop does. 0.16.7: only after the user turned it on in the panel (dispatcher settings, off
// by default) - see codexFullAccessError.
export const SERVICE_CODEX_APPROVAL = ['untrusted', 'on-request', 'never'];
export const SERVICE_CODEX_SANDBOX = ['read-only', 'workspace-write', 'danger-full-access'];
/** 0.16.7: dispatcher settings the user changes in the panel only (kv key). */
export const DISPATCHER_SETTINGS_KEY = 'dispatcher.settings';
/**
 * 0.16.30: display settings of the panel, PWA and Android (kv key), changed by the user in the panel only. `names`: how
 * role and function names show - norse (default): the persona with the function ("Sindri · Builder"), english: the
 * function only ("Builder"). Role ids and the `jarl` alias never change.
 */
export const DISPLAY_SETTINGS_KEY = 'display.settings';
export const NAME_STYLES = ['norse', 'english'];
/** 0.18.5: `recent` - how many sessions the "Recent" section of the tree shows (RECENT_MIN-RECENT_LIMIT, default 10). */
export const RECENT_MIN = 3, RECENT_LIMIT = 30, RECENT_DEFAULT = 10;
export const isRecentCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= RECENT_MIN && (v as number) <= RECENT_LIMIT;
export interface DisplaySettings { names: 'norse' | 'english'; recent: number; changedAt: string | null; changedBy: string | null }
export function displaySettingsOf(v: Partial<DisplaySettings> | null): DisplaySettings {
  return { names: v?.names === 'english' ? 'english' : 'norse', recent: isRecentCount(v?.recent) ? v!.recent! : RECENT_DEFAULT, changedAt: v?.changedAt ?? null, changedBy: v?.changedBy ?? null };
}
export interface DispatcherSettings { codexFullAccess: boolean; defaultMode: string; agyAuto: boolean; manageRoutines: boolean; changedAt: string | null; changedBy: string | null }
/**
 * 0.16.26: the dispatcher may create, edit and delete Longhall routines (MCP routines create / update / delete) only
 * after the user turned it on in the panel - off by default. Skip-permissions stays the user's, and steps, allow rules
 * and environment written by the dispatcher wait for the user's approval in the panel (see RoutineService).
 */
export const MANAGE_ROUTINES_OFF = 'Managing routines is available to the dispatcher only after the user turns it on in the panel (Board, "Dispatcher: manage routines"); it is off now. Ask the user to turn it on, or to make the change in the panel (#/routines).';
/**
 * 0.16.13: agy's auto mode for the dispatcher's Antigravity sessions - the user's switch, off by default. agy auto edits
 * workspace files without asking, runs commands in its terminal sandbox, and a separate reviewer agent lets safe
 * commands leave the sandbox and asks the user about risky ones (like Claude Code auto); never
 * --dangerously-skip-permissions.
 */
export const AGY_AUTO_OFF = 'Antigravity auto mode is available to the dispatcher only after the user turns it on in the panel (Board, "Dispatcher: Antigravity auto mode"); it is off now. Use default, accept-edits or plan, or ask the user to turn it on.';
/** 0.16.9: the mode of orders and Claude sessions the dispatcher creates without one (the user's choice; manual by default). */
export const DISPATCHER_DEFAULT_MODES = ['default', 'acceptEdits', 'plan', 'auto'];
export const CODEX_FULL_ACCESS_OFF = 'Codex full access (sandbox danger-full-access or approval policy never) is available to the dispatcher only after the user turns it on in the panel (Board, "Dispatcher: Codex threads with full access"); it is off now. Use sandbox read-only/workspace-write and approval policy untrusted/on-request, or ask the user to turn it on.';
/** Is this Codex sandbox / approval policy full access (no sandbox, or no approvals)? */
/**
 * 0.26.7 (security review A): the fields of a session start (and restart changes) that the agent types into the shell
 * in tmux. Control characters there act as keys (Ctrl+U, CR), so they are refused here too - also for agents older
 * than 0.26.7 that do not check. The name is display text: control characters become spaces.
 */
const CTRL = /[\u0000-\u001f\u007f-\u009f]/;
export function guardCommandText(method: string, params: any) {
  const r = method === 'sessions.create' ? params?.recipe : method === 'sessions.restart' ? params?.changes : null;
  if (!r || typeof r !== 'object') return;
  if (typeof r.name === 'string') r.name = r.name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim();
  for (const k of ['cwd', 'model', 'effort', 'permissionMode', 'mode', 'sandbox', 'approvalPolicy', 'profile', 'role']) {
    if (typeof r[k] === 'string' && CTRL.test(r[k])) throw new HttpError(400, 'PARAMS', `${k}: no control characters`);
  }
  for (const k of ['extraArgs', 'addDirs']) {
    if (Array.isArray(r[k]) && r[k].some((a: any) => typeof a === 'string' && CTRL.test(a))) throw new HttpError(400, 'PARAMS', `${k}: no control characters`);
  }
}
/**
 * 0.26.7 (security review C): text a service (dispatcher, Jarl, a worker) sends into a session. A message starting
 * with "!" would run as a shell command in Claude Code without any permission prompt, and ESC and other control
 * characters act as keys (ESC [201~ ends a bracketed paste). Those are removed; "!" at the start is refused.
 */
export function serviceText(text: string): string {
  const clean = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
  if (clean.trimStart().startsWith('!')) throw new HttpError(403, 'FORBIDDEN', 'A message from a service token cannot start with "!" (Claude Code would run it as a shell command without asking). Nothing was sent.');
  return clean;
}
export const codexFull = (sandbox: unknown, approval: unknown) => sandbox === 'danger-full-access' || approval === 'never';
/** Does the agent of this machine speak the armory protocol? (0.9.x agents do not - armory features show as unavailable.) */
export function armoryAvailable(info: any): { available: boolean; reason: string | null } {
  if (!info) return { available: false, reason: 'machine is offline' };
  if (Number(info.protocol) >= ARMORY_PROTOCOL) return { available: true, reason: null };
  return { available: false, reason: `agent ${info.agentVersion || '(unknown version)'} does not support the armory - upgrade the agent to 0.10.0 or newer` };
}
/** Writing to a session: an unmanaged session requires an explicit confirm (the user's decision in a dialog). */
export const CONFIRM_UNMANAGED = new Set(['sessions.stopBackground', 'sessions.send', 'sessions.clearDraft', 'sessions.interrupt', 'sessions.set', 'sessions.restart', 'sessions.answerDialog', 'sessions.clear', 'sessions.rename']);
/** Methods writing to an existing session - a service token only for sessions created by Longhall (not adopted ones). */
export const SESSION_WRITE = new Set(['sessions.stopBackground', 'sessions.send', 'sessions.clearDraft', 'sessions.interrupt', 'sessions.set', 'sessions.restart', 'sessions.kill', 'worktree.remove', 'sessions.clear', 'sessions.rename']);
/** Never for a service token (the dispatcher does not decide permissions or TUI dialogs, does not change directory MCP and does not enroll nodes). */
export const SERVICE_FORBIDDEN = new Set(['sessions.stopBackground', 'permissions.respond', 'sessions.answerDialog', 'mcp.add', 'mcp.remove', 'armory.enroll', 'armory.unenroll', 'roles.overlay.write',
  // 0.23.30: a new folder and a git remote of a local project are the user's choice in the panel (Projects)
  'projects.mkdir', 'projects.addRemote']);
/**
 * Permission modes in which a service token may create and switch sessions. 0.16.1: the dispatcher may also start and switch sessions in auto; dontAsk and bypassPermissions
 * (and --dangerously-skip-permissions) stay forbidden.
 */
export const SERVICE_MODES = ['default', 'manual', 'acceptEdits', 'plan', 'auto'];
/** Antigravity modes a service token may start sessions in (auto runs tools without asking). */
export const SERVICE_AGY_MODES = ['default', 'accept-edits', 'plan'];
/** claude flags that change permissions, tools or configuration - forbidden in extraArgs from services (unless allowlisted). */
export const SERVICE_FORBIDDEN_FLAG = /^--(allowed-?tools|disallowed-?tools|tools|dangerously[\w-]*|allow-dangerously[\w-]*|permission-mode|permission-prompt-tool|settings|setting-sources|mcp-config|strict-mcp-config|add-dir|plugin-dir|agents?|append-system-prompt[\w-]*|system-prompt[\w-]*)(=.*)?$/i;
/** Internal hook methods - never from outside. */
const BLOCKED = new Set(['hook.event', 'hook.statusline']);
export const READ_METHODS = new Set(['profiles.list', 'antigravity.models', 'codex.status', 'codex.limits', 'codex.models', 'codex.usage', 'machine.info', 'claude.auth', 'engines.status', 'dirs.list', 'roles.list', 'roles.readFile', 'roles.skillFiles', 'roles.overlay.read', 'limits.latest', 'limits.readings', 'worktree.status', 'sessions.list', 'sessions.get', 'sessions.history', 'sessions.capture', 'sessions.usage', 'sessions.image', 'sessions.file', 'sessions.dialog', 'permissions.list', 'mcp.list', 'usage.report', 'ping',
  'inventory.get', 'armory.status', 'armory.preview', 'armory.nodeFiles', 'armory.fs.tree', 'armory.fs.read', 'armory.mcp.extract', 'armory.projectSkills.list', 'armory.projectSkills.read', 'armory.libraryRepo.status', 'armory.libraryRepo.read', 'armory.projectAgents.list', 'armory.projectAgents.read', 'projects.scan', 'projects.jobs', 'projects.dirs']);

const TIMEOUTS: Record<string, number> = {
  'sessions.create': 180e3, 'sessions.restart': 420e3, 'sessions.set': 60e3, 'permissions.respond': 120e3, 'sessions.clear': 60e3, 'sessions.rename': 60e3, 'mcp.list': 150e3, 'mcp.add': 60e3, 'mcp.remove': 60e3,
  'usage.report': 330e3, 'profiles.list': 90e3, 'profiles.login': 30e3, 'sessions.file': 200e3, 'sessions.history': 60e3, 'sessions.usage': 120e3,
  'codex.limits': 60e3, 'codex.models': 60e3, 'antigravity.models': 45e3, 'codex.usage': 120e3, 'codex.status': 30e3, 'engines.status': 60e3, 'limits.readings': 20e3, 'limits.probe': 75e3,
  'inventory.get': 120e3, 'armory.preview': 60e3, 'armory.apply': 120e3, 'armory.status': 30e3, 'armory.fs.tree': 60e3, 'armory.git': 60e3, 'armory.libraryRepo.status': 90e3, 'armory.libraryRepo.prepare': 180e3, 'armory.import.fetch': 150e3,
};

export function agentErrorToHttp(e: any): HttpError {
  if (e instanceof HttpError) return e;
  if (e instanceof AgentError) {
    const map: Record<number, [number, string]> = {
      [-32001]: [409, 'STATE'], [-32004]: [404, 'NOT_FOUND'], [-32010]: [409, 'NEEDS_CONFIRM'], [-32602]: [400, 'PARAMS'],
      [-32011]: [409, 'DIALOG_OPEN'], [-32012]: [409, 'INPUT'], [-32013]: [409, 'INTERRUPT_FAILED'], [-32014]: [502, 'ANSWER_NOT_SENT'],
      [-32601]: [400, 'NO_METHOD'], [-32008]: [504, 'TIMEOUT'], [-32098]: [503, 'OFFLINE'], [-32099]: [503, 'OFFLINE'], [-32097]: [502, 'UNCERTAIN'],
    };
    const [st, code] = map[e.code] || [500, 'AGENT_ERROR'];
    return new HttpError(st, code, e.message, e.data);
  }
  return new HttpError(500, 'INTERNAL', String(e?.message || e));
}

interface Sub { refs: number; lastLine: number | null; agentOk: boolean }

export interface MachineState {
  def: MachineDef;
  conn: AgentConnection;
  sessions: any[];
  sessionsAt: number | null;
  stale: boolean;
  dirs: any[];
  dirsAt: number;
  perms: Map<string, any>;
  subs: Map<string, Sub>;
  sessJson: Map<string, string>;
  snapshotJson: string;
  refreshing: Promise<void> | null;
  refreshAgain: boolean;
  /** 0.17.1: Claude Code login on the machine (ClaudeAuthService) */
  claudeAuth?: ClaudeAuthView | null;
  /** 0.29.8: token of the last applied sessions.list delta answer and the JSON of each listed session under it */
  sessDelta?: { token: string; json: Map<string, string> } | null;
}

/** service: a call from a service token (dispatcher) - stricter guard; by default derived from the "service:" actor prefix. */
export interface CallCtx { agyPanel?: typeof AGY_PANEL_DECISION; actor: string; service?: boolean; /** 0.15.0: set only by the routine scheduler */ scheduler?: typeof SCHEDULER }

export class Hub extends EventEmitter {
  /** 0.16.17: team MCP tokens (set by the HTTP server) */
  worker?: import('./workersvc.mjs').WorkerService;
  machines = new Map<string, MachineState>();
  private pollTimer: NodeJS.Timeout | null = null;

  /** 0.18.20: the limit on sessions services (Jarl, other sessions) start */
  limits: SessionLimits;
  constructor(public cfg: Pick<ServerConfig, 'machines' | 'pollMs'> & { serviceExtraArgsAllowlist?: string[]; dirAliases?: Record<string, string[]> }, public db: Db, private connOpts: ConnOpts = {}) {
    super();
    this.setMaxListeners(0);
    this.limits = new SessionLimits(db, () => this.tree().filter(m => m.status === 'online'));
  }

  start() {
    for (const def of this.cfg.machines) this.addMachine(def);
    // machines added in the panel (bootstrap) - from the database, unless they are in the config
    for (const r of this.db.panelMachines()) if (!this.machines.has(r.name)) this.addMachine({ ...r.config, name: r.name }, true);
    this.pollTimer = setInterval(() => { for (const m of this.machines.values()) if (m.conn.status === 'online') this.refresh(m.def.name).catch(() => {}); }, this.cfg.pollMs);
    this.pollTimer.unref?.();
  }

  stop() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    for (const m of this.machines.values()) m.conn.stop();
  }

  addMachine(def: MachineDef, panel = false) {
    if (panel) this.db.addPanelMachine(def.name, def.type, def); else this.db.upsertMachine(def.name, def.type, def);
    const conn = new AgentConnection(def, this.connOpts);
    const cached = this.db.cachedSessions(def.name, new Date(Date.now() - 24 * 3600e3).toISOString());
    const m: MachineState = { def, conn, sessions: cached, sessionsAt: null, stale: true, dirs: [], dirsAt: 0, perms: new Map(), subs: new Map(), sessJson: new Map(), snapshotJson: '', refreshing: null, refreshAgain: false };
    try { const row = this.db.machines().find(r => r.name === def.name); if (row?.last_info) conn.info = JSON.parse(row.last_info); } catch {}
    try { const d = this.db.kvGet(`dirs:${def.name}`); if (Array.isArray(d)) m.dirs = d; } catch {}
    this.machines.set(def.name, m);
    conn.on('status', () => { if (conn.status !== 'online') { m.perms.clear(); for (const s of m.subs.values()) s.agentOk = false; } this.emitMachine(m, true); });
    conn.on('online', info => this.onOnline(m, info));
    conn.on('notification', (method: string, params: any) => this.onNotification(m, method, params));
    conn.start();
  }

  /** Removes a machine from the registry (panel-added only): disconnect, delete from the database, event for the panel. */
  removeMachine(name: string) {
    const m = this.get(name);
    m.conn.stop();
    m.conn.removeAllListeners();
    if ((m as any)._soon) clearTimeout((m as any)._soon);
    this.machines.delete(name);
    this.db.deleteMachine(name);
    this.emit('event', { type: 'machine.removed', name });
  }

  isPanelMachine(name: string): boolean { return !this.cfg.machines.some(m => m.name === name) && this.db.panelMachines().some(r => r.name === name); }

  get(name: string): MachineState {
    const m = this.machines.get(name);
    if (!m) throw new HttpError(404, 'NO_MACHINE', `unknown machine ${name}`);
    return m;
  }

  private async onOnline(m: MachineState, info: any) {
    this.db.machineSeen(m.def.name, info);
    m.sessDelta = null; // 0.29.8: a new connection (maybe a restarted agent) starts with a full list
    try { await this.refresh(m.def.name, true); } catch {}
    this.emit('online', m.def.name);
    // resume transcript subscriptions from the last seen line
    for (const [sid, sub] of m.subs) {
      if (sub.refs <= 0) continue;
      void this.renew(m.def.name, sid);
    }
  }

  /** Refreshes sessions, requests and (every minute) directories of a machine; broadcasts a snapshot when something changed. */
  refresh(name: string, withDirs = false): Promise<void> {
    const m = this.get(name);
    if (m.refreshing) { m.refreshAgain = true; return m.refreshing; }
    m.refreshing = (async () => {
      try {
        do {
          m.refreshAgain = false;
          const needDirs = withDirs || Date.now() - m.dirsAt > 60e3;
          // tools: older agents ignore it and list Claude Code sessions only
          const [sessions, perms, dirs] = await Promise.all([
            this.listSessions(m),
            m.conn.call('permissions.list', {}),
            needDirs ? m.conn.call('dirs.list', {}) : Promise.resolve(null),
          ]);
          m.sessions = sessions; m.sessionsAt = Date.now(); m.stale = false;
          m.perms = new Map((perms as any[]).map(p => [p.id, p]));
          if (dirs) { m.dirs = dirs; m.dirsAt = Date.now(); this.db.kvSet(`dirs:${name}`, dirs); }
          this.reconcileLabels(m);
          this.persistSessions(m);
          this.trackUnseen(m);
          this.followPins(m);
          this.followCoordinator(m.def.name, m.sessions);
          this.worker?.followClear(m.def.name, m.sessions);
          this.emitMachine(m);
        } while (m.refreshAgain);
      } finally { m.refreshing = null; }
    })();
    return m.refreshing;
  }

  /**
   * 0.29.8: the poll's sessions.list as changes only: `{delta, token, ids, changed}` (agent/src/listdelta.mts) is rebuilt
   * into the full list in `ids` order. Every entry is a fresh object (changed ones as received, unchanged ones parsed
   * from the JSON kept under the token), as with a full answer. An old agent ignores `delta` and sends the array. An id
   * the hub does not hold (it lost the token's state) asks once more without `since`; a failed call keeps the token.
   */
  private async listSessions(m: MachineState): Promise<any[]> {
    const ask = async (since: string | null): Promise<any[] | null> => {
      const r: any = await m.conn.call('sessions.list', { tools: ['claude', 'codex', 'antigravity'], delta: true, ...(since ? { since } : {}) });
      if (Array.isArray(r)) { m.sessDelta = null; return r; }
      if (!r || r.delta !== true || !Array.isArray(r.ids) || typeof r.token !== 'string') throw new Error('sessions.list: unexpected answer');
      const prev = since && m.sessDelta?.token === since ? m.sessDelta.json : null;
      const changed = r.changed && typeof r.changed === 'object' ? r.changed : {};
      const json = new Map<string, string>();
      const list: any[] = [];
      for (const id of r.ids) {
        if (Object.prototype.hasOwnProperty.call(changed, id)) { json.set(id, JSON.stringify(changed[id])); list.push(changed[id]); continue; }
        const j = prev?.get(id);
        if (j === undefined) return null;
        json.set(id, j); list.push(JSON.parse(j));
      }
      m.sessDelta = { token: r.token, json };
      return list;
    };
    const since = m.sessDelta?.token ?? null;
    const list = await ask(since);
    if (list) return list;
    m.sessDelta = null;
    const full = await ask(null);
    if (!full) throw new Error('sessions.list: delta answer without the sessions it names');
    return full;
  }

  /** 0.23.32: sessions that finished and were not opened since (server/src/unseen.mts). */
  private unseenMarks(name: string): UnseenMarks { return this.db.kvGet<UnseenMarks>(`session-unseen:${name}`) || { busy: [], unseen: [] }; }
  private trackUnseen(m: MachineState) {
    const prev = this.unseenMarks(m.def.name);
    const next = trackUnseen(prev, m.sessions);
    if (next !== prev) this.db.kvSet(`session-unseen:${m.def.name}`, next);
  }
  /** 0.23.32: the user opened the session - its "finished" mark goes away in every browser. */
  markSeen(machine: string, sessionId: string): boolean {
    const m = this.get(machine);
    const cur = this.unseenMarks(machine);
    if (!cur.unseen.includes(sessionId)) return false;
    this.db.kvSet(`session-unseen:${machine}`, { ...cur, unseen: cur.unseen.filter(x => x !== sessionId) });
    this.emitMachine(m);
    return true;
  }

  /** 0.16.15: a pin follows /clear - the cleared session's key moves to its successor (same place in the pin order). */
  private followPins(m: MachineState, sessions = m.sessions) {
    const pins = this.db.kvGet<string[]>('pins');
    if (!pins?.length) return;
    const next = followPins(pins, m.def.name, sessions);
    if (next === pins) return;
    this.db.kvSet('pins', next);
    this.emit('event', { type: 'pins', pins: next });
  }

  private persistSessions(m: MachineState) {
    const unchanged: string[] = [];
    for (const s of m.sessions) {
      const j = JSON.stringify(s);
      if (m.sessJson.get(s.sessionId) === j) { unchanged.push(s.sessionId); continue; }
      m.sessJson.set(s.sessionId, j);
      this.db.cacheSession(m.def.name, s.sessionId, s);
    }
    // last_seen of unchanged sessions - less often (once a minute is enough for the offline tree)
    if (unchanged.length && Date.now() % 60000 < (this.cfg.pollMs || 3000)) this.db.touchSessions(m.def.name, unchanged);
  }

  /** 0.18.34: set by the server: the plan limits decide the reset time of a limit stop and whether it still holds */
  limitStopOf: ((stop: NonNullable<SessionNode['limitStop']>, model: string | null, machine: string, raw: any) => NonNullable<SessionNode['limitStop']> | null) | null = null;

  /** A panel label is hub metadata. The agent keeps its native name and ownership. */
  setSessionLabel(machine: string, id: string, name: unknown, actor: string) {
    const m = this.get(machine);
    const session = m.sessions.find(s => s.sessionId === id);
    if (!session) throw new HttpError(404, 'NOT_FOUND', 'Session not found');
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\x00-\x1f\x7f]/.test(name)) throw new HttpError(400, 'PARAMS', 'Enter a session name of 1 to 200 characters.');
    const key = `session-labels:${machine}`;
    const labels = this.db.kvGet<Record<string, { name: string; original: string | null }>>(key) || {};
    labels[id] = { name: name.trim(), original: session.name ?? null };
    this.db.kvSet(key, labels);
    this.db.audit({ actor, machine, method: 'sessions.label', sessionId: id, ok: true });
    this.emitMachine(m);
    return { name: name.trim(), verified: true };
  }

  private reconcileLabels(m: MachineState, renamed?: string) {
    const key = `session-labels:${m.def.name}`;
    const labels = this.db.kvGet<Record<string, { name: string; original: string | null }>>(key);
    if (!labels) return;
    let changed = false;
    for (const s of m.sessions) {
      const label = labels[s.sessionId];
      if (label && (s.sessionId === renamed || label.original !== (s.name ?? null))) {
        delete labels[s.sessionId];
        changed = true;
      }
    }
    if (changed) this.db.kvSet(key, labels);
  }

  machineNode(m: MachineState): MachineNode {
    const perms = [...m.perms.values()];
    const stale = m.conn.status !== 'online' || m.stale;
    const dirs = buildDirs(m.dirs, m.sessions, perms, stale, { aliases: this.cfg.dirAliases });
    const labels = this.db.kvGet<Record<string, { name: string; original: string | null }>>(`session-labels:${m.def.name}`);
    if (labels) for (const d of dirs) for (const s of d.sessions) {
      const label = labels[s.sessionId];
      if (label && label.original === s.name) s.name = label.name;
    }
    const seen = this.unseenMarks(m.def.name).unseen;
    if (seen.length) for (const d of dirs) for (const s of d.sessions) if (seen.includes(s.sessionId)) s.unseen = true;
    // 0.18.34: a limit stop with its reset time; gone once a newer reading shows the limit is free
    if (this.limitStopOf) for (const d of dirs) for (const s of d.sessions) if (s.limitStop) { const v = this.limitStopOf(s.limitStop, s.model, m.def.name, m.sessions.find((x: any) => x.sessionId === s.sessionId)); if (v) s.limitStop = v; else delete s.limitStop; }
    return {
      name: m.def.name, status: m.conn.status, since: m.conn.since, lastError: m.conn.lastError, info: m.conn.info, stale,
      dirs, permissions: perms, sessionsAt: m.sessionsAt,
      claudeAuth: m.claudeAuth ?? null,
    };
  }

  /** 0.17.1: the machine's Claude Code login as last checked (panel warning). */
  setClaudeAuth(name: string, v: ClaudeAuthView | null) {
    const m = this.machines.get(name);
    if (!m) return;
    m.claudeAuth = v;
    this.emitMachine(m);
  }

  tree(): MachineNode[] { return [...this.machines.values()].map(m => this.machineNode(m)); }

  /** 0.29.8: per machine the revision and base of the last node that went on the wire (deltas for the panel WebSocket);
   * keyed by the state object, so a removed and re-added machine starts without a base. Revisions are hub-wide. */
  private wire = new WeakMap<MachineState, { rev: number; base: WireBase }>();
  private wireSeq = 0;

  private emitMachine(m: MachineState, force = false) {
    const node = this.machineNode(m);
    const j = JSON.stringify(node, (k, v) => (k === 'since' || k === 'sessionsAt' ? undefined : v));
    if (!force && j === m.snapshotJson) return;
    m.snapshotJson = j;
    // 0.29.8: the delta is computed once per emit; listeners keep reading the full node, the WebSocket fan-out picks
    // per socket between the delta and the full node (ev.wire)
    const w = this.wire.get(m);
    const { delta, next } = machineDelta(w?.base ?? null, node, w?.rev ?? 0, ++this.wireSeq);
    this.wire.set(m, { rev: delta.rev, base: next });
    this.emit('event', { type: 'machine', machine: node, wire: delta });
  }

  /** 0.29.8: the tree for a WebSocket hello, with the revision a client holding it is at per machine (null: the fresh
   * node differs from the last one emitted - the next frame to that client is the full node). */
  wireTree(): { tree: MachineNode[]; revs: Record<string, number | null> } {
    const tree: MachineNode[] = [], revs: Record<string, number | null> = {};
    for (const m of this.machines.values()) {
      const node = this.machineNode(m), w = this.wire.get(m);
      tree.push(node);
      revs[node.name] = w && sameDirs(w.base, wireBase(node)) ? w.rev : null;
    }
    return { tree, revs };
  }

  /** 0.29.8: the node of the current wire revision (resync of a client that cannot apply a delta); a machine never
   * emitted gets its base now. */
  wireNode(name: string): { machine: MachineNode; rev: number } | null {
    const m = this.machines.get(name);
    if (!m) return null;
    let w = this.wire.get(m);
    if (!w) { w = { rev: ++this.wireSeq, base: wireBase(this.machineNode(m)) }; this.wire.set(m, w); }
    return { machine: nodeOfBase(w.base), rev: w.rev };
  }

  private refreshSoon(m: MachineState) {
    if ((m as any)._soon) return;
    (m as any)._soon = setTimeout(() => { (m as any)._soon = null; if (m.conn.status === 'online') this.refresh(m.def.name).catch(() => {}); }, 250);
  }

  private onNotification(m: MachineState, method: string, p: any) {
    const machine = m.def.name;
    switch (method) {
      case 'transcript.entry': {
        const sub = m.subs.get(p.sessionId);
        if (sub && (sub.lastLine === null || p.line > sub.lastLine)) sub.lastLine = p.line;
        this.emit('event', { type: 'transcript.entry', machine, sessionId: p.sessionId, line: p.line, entry: p.entry });
        break;
      }
      case 'session.ready':
        this.emit('event', { type: 'session.ready', machine, ...p });
        break;
      case 'session.state':
        this.emit('event', { type: 'session.state', machine, ...p });
        this.refreshSoon(m);
        break;
      case 'permission.request':
        m.perms.set(p.id, p);
        this.emit('event', { type: 'permission.request', machine, request: p });
        this.emitMachine(m);
        this.refreshSoon(m);
        break;
      case 'permission.resolved':
        m.perms.delete(p.id);
        // 0.26.21: an answered request's terminal dialog stays in the cached session until the next list: the tree had no
        // request but a dialog for a moment, and clients took it for a new terminal question (the phone asked again).
        // The agent's next list (it hides the just-answered dialog) overwrites the node; a dialog that stays comes back.
        if (['allow', 'allow_always', 'deny'].includes(p.decision) && p.sessionId && ![...m.perms.values()].some(r => r.sessionId === p.sessionId))
          m.sessions = m.sessions.map(s => s.sessionId === p.sessionId && s.dialog ? { ...s, dialog: null, expiredRequest: null, dialogLead: null } : s);
        this.emit('event', { type: 'permission.resolved', machine, ...p });
        this.emitMachine(m);
        this.refreshSoon(m);
        break;
    }
  }

  // ---------- transcript subscriptions (browser reference count) ----------

  async subscribe(machine: string, sessionId: string): Promise<{ ok: true }> {
    const m = this.get(machine);
    let sub = m.subs.get(sessionId);
    if (!sub) { sub = { refs: 0, lastLine: null, agentOk: false }; m.subs.set(sessionId, sub); }
    sub.refs++;
    if (!sub.agentOk && m.conn.status === 'online') {
      try { await m.conn.call('sessions.subscribe', { sessionId, fromLine: sub.lastLine ?? undefined }); sub.agentOk = true; }
      catch (e) { sub.refs--; if (sub.refs <= 0) m.subs.delete(sessionId); throw agentErrorToHttp(e); }
    }
    return { ok: true };
  }

  /**
   * Subscribes again on the agent for a conversation that is open in the panel: after a reconnect of the machine, and
   * (0.23.37) when the panel sees that its stream stopped. The agent takes a repeated subscription as the same one. A
   * failed try is repeated while the conversation is open (it used to stay without a stream).
   */
  async renew(machine: string, sessionId: string, tries = 5): Promise<void> {
    const m = this.machines.get(machine);
    const sub = m?.subs.get(sessionId);
    if (!m || !sub || sub.refs <= 0 || m.conn.status !== 'online') return; // offline: onOnline renews it
    try { await m.conn.call('sessions.subscribe', { sessionId, fromLine: sub.lastLine ?? undefined }); sub.agentOk = true; }
    catch {
      sub.agentOk = false;
      if (tries > 1) setTimeout(() => { if (m.subs.get(sessionId) === sub && !sub.agentOk) void this.renew(machine, sessionId, tries - 1); }, this.renewMs).unref?.();
    }
  }
  renewMs = 5000;

  unsubscribe(machine: string, sessionId: string) {
    const m = this.machines.get(machine);
    const sub = m?.subs.get(sessionId);
    if (!m || !sub) return;
    sub.refs--;
    if (sub.refs <= 0) {
      m.subs.delete(sessionId);
      if (m.conn.status === 'online' && sub.agentOk) m.conn.call('sessions.unsubscribe', { sessionId }).catch(() => {});
    }
  }

  // ---------- agent method calls: guard + audit log ----------

  /** 0.24.0: the account profile new sessions of a machine start on ("default" = the machine's own logins). */
  activeProfile(machine: string): string {
    const v = this.db.kvGet<string>(`profiles.active:${machine}`);
    return typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(v) ? v : DEFAULT_PROFILE;
  }
  setActiveProfile(machine: string, id: string, actor: string) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) throw new HttpError(400, 'PARAMS', 'id: a profile id');
    const was = this.activeProfile(machine);
    this.db.kvSet(`profiles.active:${machine}`, id);
    this.db.audit({ actor, machine, method: 'profiles.active', params: { was, now: id }, ok: true });
    this.emit('event', { type: 'settings', key: 'profiles.active', machine, id });
  }

  async call(ctx: CallCtx, machine: string, method: string, params: any = {}): Promise<any> {
    if (BLOCKED.has(method) || method.startsWith('hook.')) throw new HttpError(403, 'FORBIDDEN', `method ${method} is internal`);
    if (!READ_METHODS.has(method) && !WRITE_METHODS.has(method) && !['sessions.subscribe', 'sessions.unsubscribe'].includes(method)) {
      throw new HttpError(400, 'NO_METHOD', `unknown method ${method}`);
    }
    if (method === 'sessions.subscribe' || method === 'sessions.unsubscribe') throw new HttpError(400, 'USE_WS', 'subscriptions only via WebSocket');
    const m = this.get(machine);
    params = params && typeof params === 'object' ? { ...params } : {};
    // the team MCP config is the hub's own (workerFor) - never taken from a caller (it names a command to run)
    delete params.workerMcp;
    if (params.recipe && typeof params.recipe === 'object') { params.recipe = { ...params.recipe }; delete params.recipe.workerMcp; }
    // 0.24.0: account profiles - a new session without a profile starts on the machine's active profile; a routine run
    // brings its own (routinesvc). 0.27.8 (owner, 9.12.2026: a new Jarl started on his account while another account's was the
    // active one, and the panel could not name it): the coordinator follows the active profile too
    if (method === 'sessions.create' && params.recipe && typeof params.recipe === 'object') {
      if (params.recipe.profile == null || params.recipe.profile === '') {
        const active = this.activeProfile(machine);
        if (active !== DEFAULT_PROFILE && !params.recipe.routine) params.recipe.profile = active;
      }
      if (params.recipe.profile === DEFAULT_PROFILE) delete params.recipe.profile;
      if (params.recipe.profile && !(m.conn.status === 'online' && m.conn.info?.features?.includes('profiles'))) {
        throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${machine}: ${m.conn.status === 'online' ? `agent ${m.conn.info?.agentVersion || '(unknown version)'} has no account profiles - upgrade it to 0.24.0 or newer` : 'machine is offline'}`);
      }
    }
    if (ARMORY_METHODS.has(method)) {
      const av = armoryAvailable(m.conn.status === 'online' ? m.conn.info : null);
      if (!av.available) throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${machine}: ${av.reason}`);
    }
    // Codex: an older agent would ignore recipe.tool and start a Claude Code session instead - never send it there
    const codexCall = CODEX_METHODS.has(method) || (method === 'sessions.create' && params.recipe?.tool === 'codex') || (method.startsWith('armory.') && params.tool === 'codex');
    if (codexCall) {
      const av = toolsAvailable(m.conn.status === 'online' ? m.conn.info : null);
      if (!av.available) throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${machine}: ${av.reason}`);
    }
    // 0.18.6: a role for a Codex thread only on agents that keep it - an older agent dropped it without a word
    const codexRole = (method === 'sessions.create' && params.recipe?.tool === 'codex' && params.recipe?.role)
      || (method === 'sessions.set' && params.role)
      || (method === 'sessions.restart' && params.changes?.role && (m.sessions || []).some((s: any) => s.sessionId === params.sessionId && s.tool === 'codex'));
    if (codexRole && !(m.conn.status === 'online' && m.conn.info?.features?.includes('codex-role'))) {
      throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${machine}: ${m.conn.status === 'online' ? `agent ${m.conn.info?.agentVersion || '(unknown version)'} cannot give a role to a Codex thread (or set a role live) - upgrade the agent to 0.18.6 or newer` : 'machine is offline'}`);
    }
    // 0.18.29: a role for an Antigravity session only on agents that apply it - an older agent would drop it without a word
    const agyRole = (method === 'sessions.create' && params.recipe?.tool === 'antigravity' && params.recipe?.role)
      || (method === 'sessions.restart' && params.changes?.role && (m.sessions || []).some((s: any) => s.sessionId === params.sessionId && s.tool === 'antigravity'));
    if (agyRole && !(m.conn.status === 'online' && m.conn.info?.features?.includes('agy-role'))) {
      throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${machine}: ${m.conn.status === 'online' ? `agent ${m.conn.info?.agentVersion || '(unknown version)'} cannot give a role to an Antigravity session - update the agent` : 'offline'}`);
    }
    // one canon (0.12.0): newer methods, the Antigravity target and per-tool node files only on agents that know them
    const canonCall = CANON_METHODS.has(method) || (method.startsWith('armory.') && params.tool !== undefined && !['claude', 'codex'].includes(params.tool)) || (method === 'armory.nodeFiles' && (params.kind === 'toolSkill' || params.kind === 'toolRules'));
    if (canonCall) {
      const av = canonAvailable(m.conn.status === 'online' ? m.conn.info : null);
      if (!av.available) throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${machine}: ${av.reason}`);
    }
    // 0.14.0: an older agent would start a Claude Code session for an Antigravity recipe - never send it there
    if (SESSIONS6_METHODS.has(method) || method === 'antigravity.models' || (method === 'sessions.create' && params.recipe?.tool === 'antigravity')) {
      const av = agyAvailable(m.conn.status === 'online' ? m.conn.info : null);
      if (!av.available) throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${machine}: ${SESSIONS6_METHODS.has(method) && m.conn.status === 'online' ? `agent ${m.conn.info?.agentVersion || '(unknown version)'} does not support ${method === 'sessions.clear' ? '/clear' : 'renaming'} from the panel - upgrade the agent to 0.14.0 or newer` : av.reason}`);
    }
    if (LIMITS_METHODS.has(method) && !(m.conn.status === 'online' && Number(m.conn.info?.protocol) >= LIMITS_PROTOCOL)) {
      throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${machine}: ${m.conn.status === 'online' ? `agent ${m.conn.info?.agentVersion || '(unknown version)'} does not support plan-limit probes - upgrade the agent to 0.13.0 or newer` : 'machine is offline'}`);
    }
    // Machine-scoped coordinator alias, resolved afresh before the usual guards and audit.
    // Never route a report to an unrelated session named "jarl" or choose between two coordinators.
    let aliasRevision: number | undefined;
    if (params.sessionId === 'jarl') {
      let listed: any;
      // 0.18.6: Codex threads too - a Codex thread with role jarl coordinates like a Claude Code Jarl
      try { listed = await m.conn.call('sessions.list', { all: false, tools: ['claude', 'codex'] }); }
      catch (e) { throw agentErrorToHttp(e); }
      const sessions = Array.isArray(listed) ? listed : listed.sessions;
      // 0.23.1: a restarted coordinator (same name, the old session gone or ended) takes the selection over first
      this.followCoordinator(machine, sessions || []);
      const selection = this.coordinatorSelection();
      aliasRevision = selection?.revision ?? 0;
      if (selection && selection.machine !== machine) throw new HttpError(409, 'COORDINATOR_MACHINE', `the active Jarl is on ${selection.machine}; use that machine`, { machine: selection.machine });
      const candidates = (sessions || []).filter((s: any) => coordinatorEligible(s) && (!selection || s.sessionId === selection.sessionId));
      if (selection && !candidates.length) throw new HttpError(409, 'COORDINATOR_UNAVAILABLE', 'the selected Jarl is no longer available; choose another in the panel');
      if (!candidates.length) throw new HttpError(404, 'NOT_FOUND', `no active managed session with role jarl on ${machine}`);
      if (candidates.length > 1) throw new HttpError(409, 'AMBIGUOUS', `multiple active jarl sessions on ${machine}; use an explicit sessionId`, { sessionIds: candidates.map((s: any) => s.sessionId) });
      params = { ...params, sessionId: candidates[0].sessionId };
    }
    if (!WRITE_METHODS.has(method)) {
      try { return await m.conn.call(method, params, TIMEOUTS[method]); } catch (e) { throw agentErrorToHttp(e); }
    }
    // a routine step runs up to its own timeout (the agent kills it then); the call waits a minute longer
    const timeoutMs = method === 'routines.exec' ? (Number(params.timeoutSec) || 900) * 1000 + 60e3 : TIMEOUTS[method];
    const t0 = Date.now();
    let sessionId: string | null = params.sessionId ?? (method === 'permissions.respond' ? m.perms.get(params.id)?.sessionId ?? null : null);
    const audit = (ok: boolean, result?: any, error?: string) =>
      this.db.audit({ actor: ctx.actor, machine, method, sessionId, params: auditParams(method, params), ok, result: ok ? auditResult(result, method) : undefined, error, durationMs: Date.now() - t0 });
    const service = ctx.service ?? ctx.actor.startsWith('service:');
    try {
      sessionId = (await this.writeGuards(ctx, m, method, params, service)) ?? sessionId;
      if (aliasRevision !== undefined && aliasRevision !== (this.coordinatorSelection()?.revision ?? 0)) throw new HttpError(409, 'COORDINATOR_CHANGED', 'the active Jarl changed before delivery; no message was sent');
      // confirm is consumed here, except where the agent checks it itself (restart, armory apply / enroll)
      if (method !== 'sessions.restart' && method !== 'sessions.agyRespond' && !method.startsWith('armory.')) delete params.confirm;
      // 0.16.17: the team MCP of a Claude Code session Longhall starts - a token for that session only (never audited)
      // 0.18.20: a service (Jarl, another session, an order it starts) may not start more sessions than the limit allows
      if (method === 'sessions.create' && service) this.limits.check(m.def.name);
      const worker = this.workerFor(m, method, params, sessionId);
      let result: any;
      try { result = await m.conn.call(method, params, timeoutMs, { durable: true }); }
      catch (e) { if (worker) this.worker!.revoke(worker); throw e; }
      finally { delete params.workerMcp; }
      if (!sessionId && result?.sessionId) sessionId = result.sessionId;
      if (method === 'sessions.create' && service && result?.sessionId) this.limits.record(machine, result.sessionId);
      if (worker) { if (sessionId && result?.workerMcp) this.worker!.bind(worker, machine, sessionId); else this.worker!.revoke(worker); }
      if (method === 'sessions.rename' && params.name && !result?.queued && result?.verified !== false) this.reconcileLabels(m, sessionId ?? undefined);
      if (method === 'sessions.clear' && result?.sessionId && result?.newSessionId) { const moved = [{ sessionId: result.newSessionId, cleared: { from: result.sessionId } }]; this.followPins(m, moved); this.worker?.followClear(machine, moved); }
      audit(true, result);
      // 0.23.3: caches of what the machine has (library previews, project folders) are dropped on every write
      this.emit('write', { machine, method, ok: true });
      if (!SCHEDULER_METHODS.has(method)) this.refresh(machine).catch(() => {});
      // 0.16.14: a started, restarted or cleared session settles within a second or two (process, tmux pane, input box);
      // without extra reads the panel waited for the next poll (pollMs) - the new session's box stayed locked ~3 s
      if (FOLLOW_UP_METHODS.has(method)) for (const ms of [700, 1600]) setTimeout(() => { if (m.conn.status === 'online') this.refresh(machine).catch(() => {}); }, ms).unref?.();
      return result;
    } catch (e: any) {
      const he = agentErrorToHttp(e);
      audit(false, undefined, `${he.code}: ${he.message}`);
      // a failed write may have changed part of it (a deploy that stopped half way)
      this.emit('write', { machine, method, ok: false });
      // 0.23.29: a refused Antigravity decision means the panel's card is stale - the tree is read again at once
      if (method === 'sessions.agyRespond') this.refresh(machine).catch(() => {});
      throw he;
    }
  }

  /**
   * 0.16.17: a worker token for a Claude Code session Longhall starts (create) or restarts without one yet (sessions
   * started before 0.16.17) - not for routine runs, Codex or an Antigravity coordinator (it has the dispatcher MCP),
   * and only on agents that know `worker-mcp`. Bound to the session after the call; revoked when the call fails or the
   * agent did not take it.
   */
  private workerFor(m: MachineState, method: string, params: any, sessionId: string | null): string | null {
    if (!this.worker || !m.conn.info?.features?.includes('worker-mcp')) return null;
    const agyOk = !!m.conn.info?.features?.includes('agy-runtime'); // 0.18.29: Antigravity sessions get the team MCP too
    let recipe: any = null;
    if (method === 'sessions.create') recipe = params.recipe;
    else if (method === 'sessions.restart') {
      const s = m.sessions.find((x: any) => x.sessionId === (sessionId || params.sessionId));
      if (!s?.recipe || s.recipe.workerMcp || (s.tool && s.tool !== 'claude' && !(s.tool === 'antigravity' && agyOk))) return null;
      recipe = s.recipe;
    } else return null;
    // 0.23.9: a Claude Code coordinator gets its session token too - it is what lets the active Jarl relay a decision
    if (!recipe || (recipe.tool && recipe.tool !== 'claude' && !(recipe.tool === 'antigravity' && agyOk)) || (recipe.tool === 'antigravity' && (params.changes?.role ?? recipe.role) === 'jarl') || recipe.routine || recipe.adopted) return null;
    const { name, token } = this.worker.mint(m.def.name);
    params.workerMcp = { url: m.def.hubUrl || 'http://localhost:8740', token };
    return name;
  }

  /** The guards of a write call (also used by the session inbox before queueing); returns the resolved sessionId. */
  private async writeGuards(ctx: CallCtx, m: any, method: string, params: any, service: boolean): Promise<string | null> {
    let sid: string | null = null;
      if (method === 'sessions.agyRespond') {
        if (ctx.agyPanel !== AGY_PANEL_DECISION || service) throw new HttpError(403, 'FORBIDDEN', 'Antigravity decisions require the confirmed web panel action');
        if (params.confirm !== true || !['yes', 'no', 'session'].includes(params.decision) || typeof params.dialogId !== 'string' || !params.dialogId) throw new HttpError(400, 'PARAMS', 'confirmed yes/no and dialogId required');
        if (!m.conn.info?.features?.includes('agy-panel-decisions')) throw new HttpError(501, 'UNSUPPORTED', 'Upgrade the agent to answer Antigravity permissions in the panel');
      }
      if (method === 'sessions.send' && params.images !== undefined) {
        if (!Array.isArray(params.images) || params.images.length > 6 || params.images.some((x: any) => typeof x !== 'string' || !x || x.length > 4096)) throw new HttpError(400, 'PARAMS', 'images: up to six uploaded image paths');
        if (params.images.length) {
          if (!m.conn.info?.features?.includes('codex-images')) throw new HttpError(501, 'UNSUPPORTED', 'Upgrade the agent to send images to Codex');
          const s = await m.conn.call('sessions.get', { sessionId: params.sessionId });
          if (s.tool !== 'codex' || !s.managed || !s.writable || s.adopted || s.recipe?.adopted) throw new HttpError(403, 'READ_ONLY', 'Native images require a writable Longhall Codex thread');
        }
      }
      this.guard(method, params);
      guardCommandText(method, params);
      this.guardScheduler(ctx, m, method, params);
      if (service) this.guardService(method, params);
      if (service && SESSION_WRITE.has(method)) {
        // a service token never writes to the user's sessions (unmanaged or adopted by a restart) - not even with confirm
        if (!params.sessionId) throw new HttpError(400, 'PARAMS', 'sessionId is required');
        const s = await m.conn.call('sessions.get', { sessionId: params.sessionId });
        sid = s.sessionId;
        params.sessionId = s.sessionId;
        if (!s.managed || s.recipe?.adopted) {
          throw new HttpError(403, 'FORBIDDEN', `A service token does not write to session "${s.name || s.sessionId.slice(0, 8)}" - it is the user's session${s.tmux ? ` (tmux ${s.tmux.session})` : ''}, not created by Longhall. A confirm from a service is not enough: the user does this in the panel.`, { sessionId: s.sessionId, name: s.name, managed: !!s.managed, adopted: !!s.recipe?.adopted });
        }
        // 0.15.0: a routine run that skips permissions runs only its own prompt - a service never steers it (a message
        // would be executed without any permission prompt); ending it (kill) stays allowed
        if (s.recipe?.skipPermissions && method !== 'sessions.kill') {
          throw new HttpError(403, 'FORBIDDEN', `Session "${s.name || s.sessionId.slice(0, 8)}" is a routine run that skips permissions - a service token does not write to it. The user can end it or act in the panel.`, { sessionId: s.sessionId, routine: s.recipe.routine ?? null });
        }
        delete params.confirm;
      }
      if (CONFIRM_UNMANAGED.has(method) && !service) {
        if (!params.sessionId) throw new HttpError(400, 'PARAMS', 'sessionId is required');
        const s = await m.conn.call('sessions.get', { sessionId: params.sessionId });
        sid = s.sessionId;
        params.sessionId = s.sessionId;
        if (s.tool === 'codex' && !s.managed) {
          if (method !== 'sessions.restart' || params.takeover !== true) {
            throw new HttpError(409, 'READ_ONLY', `Codex thread "${s.name || s.sessionId.slice(0, 8)}" is read-only in Longhall (owner: ${s.codex?.owner || 'unknown'}).`, { sessionId: s.sessionId, tool: 'codex', owner: s.codex?.owner ?? null });
          }
          if (params.confirm !== true) throw new HttpError(409, 'NEEDS_CONFIRM', 'Confirm that the Codex thread is closed in its original client before taking it over.');
          if (!m.conn.info?.features?.includes('session-takeover')) throw new HttpError(501, 'UNSUPPORTED', 'Update the agent to take over a Codex thread.');
        }
        if (!s.managed && params.confirm !== true) {
          throw new HttpError(409, 'NEEDS_CONFIRM', `Session "${s.name || s.sessionId.slice(0, 8)}" is not managed by Longhall - it is your terminal session${s.tmux ? ` (tmux ${s.tmux.session})` : ''}. Confirmation required.`, { sessionId: s.sessionId, name: s.name, tmux: s.tmux, managed: false });
        }
      }
    return sid;
  }

  /** 0.16.3: the same checks as a write call, without calling the agent (the inbox queues only what could be sent). */
  async checkWrite(ctx: CallCtx, machine: string, method: string, params: any): Promise<string | null> {
    const m = this.get(machine);
    const p = params && typeof params === 'object' ? { ...params } : {};
    const service = ctx.service ?? ctx.actor.startsWith('service:');
    try { return await this.writeGuards(ctx, m, method, p, service); }
    catch (e: any) {
      const he = agentErrorToHttp(e);
      this.db.audit({ actor: ctx.actor, machine, method, sessionId: p.sessionId ?? null, params: auditParams(method, p), ok: false, error: `${he.code}: ${he.message}` });
      throw he;
    }
  }

  /**
   * Dispatcher limits enforced in the server (not only in the MCP tool description): no permission or TUI dialog
   * decisions, sessions and orders only in manual / acceptEdits / plan modes, no flags that change permissions or tools.
   */
  /** 0.16.7: the user's dispatcher settings (panel only); everything off by default. */
  dispatcherSettings(): DispatcherSettings {
    const v = this.db.kvGet<Partial<DispatcherSettings>>(DISPATCHER_SETTINGS_KEY) || {};
    return { codexFullAccess: v.codexFullAccess === true, defaultMode: DISPATCHER_DEFAULT_MODES.includes(String(v.defaultMode)) ? String(v.defaultMode) : 'default', agyAuto: v.agyAuto === true, manageRoutines: v.manageRoutines === true, changedAt: v.changedAt ?? null, changedBy: v.changedBy ?? null };
  }

  coordinatorSelection(): CoordinatorSelection | null { return this.db.kvGet<CoordinatorSelection>(COORDINATOR_KEY); }

  /**
   * 0.27.6: whether a Claude Code or Antigravity session Longhall started has the team tool (its longhall-team MCP, given
   * only when the session was started or restarted through the hub). null = not such a session (Codex, unmanaged,
   * adopted, unknown). A session started with the agent's local `longhall` CLI has none: it can receive messages from its
   * peers but cannot send any (9.12.2026: a resumed order session handed its work to the release session through Jarl).
   */
  teamTool(machine: string, sessionId: string): boolean | null {
    const s = this.machines.get(machine)?.sessions.find((x: any) => x.sessionId === sessionId);
    if (!s || !s.managed || !s.recipe || s.recipe.adopted || s.recipe.routine) return null;
    const tool = s.tool || s.recipe.tool || 'claude';
    if (tool !== 'claude' && tool !== 'antigravity') return null;
    return !!s.recipe.workerMcp;
  }

  /** Until the user chooses, retain legacy role-based peers. Selection never grants token scopes. */
  coordinatorMatches(machine: string, sessionId: string): boolean {
    const selected = this.coordinatorSelection();
    return !selected || (selected.machine === machine && selected.sessionId === sessionId);
  }

  /**
   * 0.23.1: the selection follows a restarted coordinator: when the selected session is gone from the machine's fresh
   * session list or ended, and exactly one eligible session there has the selection's exact name, the hub moves the
   * selection to it (revision + 1, changedBy auto:restart), audits it like a manual choice and emits the same event.
   * Never for an offline or stale machine (unknown is not ended). Once moved, the new session is present and not
   * ended, so it happens once per restart.
   */
  followCoordinator(machine: string, sessions: any[]): CoordinatorSelection | null {
    const previous = this.coordinatorSelection();
    if (!previous || previous.machine !== machine) return null;
    const m = this.machines.get(machine);
    if (!m || m.conn.status !== 'online' || m.stale) return null;
    const next = restartedCoordinator(previous, machine, sessions);
    if (!next) return null;
    const selection: CoordinatorSelection = { machine, sessionId: next.sessionId, name: previous.name,
      revision: previous.revision + 1, changedAt: new Date().toISOString(), changedBy: COORDINATOR_AUTO_RESTART };
    this.db.kvSet(COORDINATOR_KEY, selection);
    this.db.audit({ actor: COORDINATOR_AUTO_RESTART, method: 'settings.coordinator', machine, sessionId: selection.sessionId, params: { previous, selection, automatic: true }, ok: true });
    this.moveRelayTokens(previous, selection, COORDINATOR_AUTO_RESTART);
    this.emit('event', { type: 'settings', key: 'coordinator', selection });
    return selection;
  }

  /**
   * 0.23.9: a relay token belongs to the coordinator, not to one session id. When the selection moves (the user's
   * choice in the panel, or the hub following a restarted coordinator), the active relay tokens bound to the previous
   * coordinator are bound to the new one, so a restart no longer leaves them pointing at an ended session. Audited
   * with the token names only. The live checks of every relay call stay as they are.
   */
  private moveRelayTokens(previous: CoordinatorSelection | null, selection: CoordinatorSelection, actor: string) {
    if (!previous || (previous.machine === selection.machine && previous.sessionId === selection.sessionId)) return;
    const tokens = this.db.moveRelayTokens(previous, selection);
    if (tokens.length) this.db.audit({ actor, method: 'service-token.rebind', machine: selection.machine, sessionId: selection.sessionId, params: { tokens, from: { machine: previous.machine, sessionId: previous.sessionId }, to: { machine: selection.machine, sessionId: selection.sessionId } }, ok: true });
  }

  async chooseCoordinator(actor: string, body: any) {
    if (body?.confirm !== true || !Number.isSafeInteger(body?.expectedRevision) || body.expectedRevision < 0 ||
        typeof body?.machine !== 'string' || !body.machine || typeof body?.sessionId !== 'string' || !body.sessionId || body.sessionId === 'jarl') {
      throw new HttpError(400, 'PARAMS', 'machine, exact sessionId, expectedRevision and confirm:true are required');
    }
    const checkRevision = () => {
      if ((this.coordinatorSelection()?.revision ?? 0) !== body.expectedRevision) throw new HttpError(409, 'COORDINATOR_CHANGED', 'the active Jarl changed on another device; review the current selection');
    };
    checkRevision();
    const m = this.get(body.machine);
    if (m.conn.status !== 'online') throw new HttpError(503, 'OFFLINE', 'choose a session on an online machine');
    const target = await this.call({ actor }, body.machine, 'sessions.get', { sessionId: body.sessionId });
    if (target?.sessionId !== body.sessionId || !coordinatorEligible(target)) throw new HttpError(409, 'COORDINATOR_INELIGIBLE', 'choose an active, writable, managed, non-adopted Claude or Codex session with role jarl');
    // No await from the last comparison through persistence: two tabs cannot both win.
    checkRevision();
    const previous = this.coordinatorSelection();
    const selection: CoordinatorSelection = { machine: body.machine, sessionId: target.sessionId, name: target.name || target.sessionId,
      revision: body.expectedRevision + 1, changedAt: new Date().toISOString(), changedBy: actor };
    this.db.kvSet(COORDINATOR_KEY, selection);
    this.db.audit({ actor, method: 'settings.coordinator', machine: selection.machine, sessionId: selection.sessionId, params: { previous, selection }, ok: true });
    this.moveRelayTokens(previous, selection, actor);
    this.emit('event', { type: 'settings', key: 'coordinator', selection });
    return selection;
  }

  /** 0.16.30: the user's display settings (names); norse by default. */
  displaySettings(): DisplaySettings { return displaySettingsOf(this.db.kvGet<Partial<DisplaySettings>>(DISPLAY_SETTINGS_KEY)); }

  /** Codex approval policy and sandbox a service sets on a running thread (sessions.set, restart changes). */
  private checkCodexFields(p: any) {
    if (p.approvalPolicy !== undefined && p.approvalPolicy !== null && !SERVICE_CODEX_APPROVAL.includes(p.approvalPolicy)) throw new HttpError(403, 'FORBIDDEN', `a service token may set only approval policy ${SERVICE_CODEX_APPROVAL.join(' or ')} (${p.approvalPolicy} runs commands without asking)`);
    if (p.sandbox !== undefined && p.sandbox !== null && !SERVICE_CODEX_SANDBOX.includes(p.sandbox)) throw new HttpError(403, 'FORBIDDEN', `a service token may set only sandbox ${SERVICE_CODEX_SANDBOX.join(' or ')}`);
    if (codexFull(p.sandbox, p.approvalPolicy) && !this.dispatcherSettings().codexFullAccess) throw new HttpError(403, 'FORBIDDEN', CODEX_FULL_ACCESS_OFF);
  }

  guardService(method: string, p: any) {
    if (method === 'sessions.send' && typeof p.text === 'string') p.text = serviceText(p.text);
    if (SERVICE_FORBIDDEN.has(method)) throw new HttpError(403, 'FORBIDDEN', `a service token cannot call ${method} - that is the user's decision in the panel`);
    const mode = method === 'sessions.create' ? p.recipe?.permissionMode : method === 'sessions.restart' ? p.changes?.permissionMode : method === 'sessions.set' ? p.permissionMode : undefined;
    if (method === 'sessions.create' && p.recipe?.tool === 'antigravity') {
      // Antigravity: an asking mode (agy's own default asks before tool calls); auto only after the user's switch (0.16.13).
      // 0.23.29: with that switch on, a session started without a mode starts in auto (the least friction)
      const mode = p.recipe.mode || (this.dispatcherSettings().agyAuto ? 'auto' : 'default');
      if (!p.recipe.mode && mode === 'auto') p.recipe.mode = 'auto';
      if (mode === 'auto' && !this.dispatcherSettings().agyAuto) throw new HttpError(403, 'FORBIDDEN', AGY_AUTO_OFF);
      if (mode !== 'auto' && !SERVICE_AGY_MODES.includes(mode)) throw new HttpError(403, 'FORBIDDEN', `a service token may start Antigravity sessions only in modes ${SERVICE_AGY_MODES.join(', ')}, or auto after the user turned it on (mode ${mode})`);
      return;
    }
    if (method === 'sessions.create' && p.recipe?.tool === 'codex') {
      // Codex: explicit asking approval policy and a sandbox (defaults would be the user's config)
      if (!p.recipe.approvalPolicy) p.recipe.approvalPolicy = 'on-request';
      if (!p.recipe.sandbox) p.recipe.sandbox = 'workspace-write';
      if (!SERVICE_CODEX_APPROVAL.includes(p.recipe.approvalPolicy)) throw new HttpError(403, 'FORBIDDEN', `a service token may start Codex threads only with approval policy ${SERVICE_CODEX_APPROVAL.join(' or ')} (${p.recipe.approvalPolicy} runs commands without asking)`);
      if (!SERVICE_CODEX_SANDBOX.includes(p.recipe.sandbox)) throw new HttpError(403, 'FORBIDDEN', `a service token may start Codex threads only in sandbox ${SERVICE_CODEX_SANDBOX.join(' or ')}`);
      if (codexFull(p.recipe.sandbox, p.recipe.approvalPolicy) && !this.dispatcherSettings().codexFullAccess) throw new HttpError(403, 'FORBIDDEN', CODEX_FULL_ACCESS_OFF);
      return;
    }
    // 0.15.2: Codex settings of a running thread (sessions.set) - the same limits as when a service starts one.
    // 0.26.7 (security review B): a restart carries the same fields in `changes` (the agent applies them to the
    // resumed thread), so the same check - before, a restart could turn on full access with the switch off
    if (method === 'sessions.set') this.checkCodexFields(p);
    if (method === 'sessions.restart' && p.changes && typeof p.changes === 'object') this.checkCodexFields(p.changes);
    // Antigravity restart changes carry the agy mode as `mode`: only the asking modes, as on create
    if (method === 'sessions.restart' && p.changes && typeof p.changes === 'object' && p.changes.mode !== undefined && p.changes.mode !== null) {
      if (p.changes.mode === 'auto' && !this.dispatcherSettings().agyAuto) throw new HttpError(403, 'FORBIDDEN', AGY_AUTO_OFF);
      if (p.changes.mode !== 'auto' && !SERVICE_AGY_MODES.includes(p.changes.mode)) throw new HttpError(403, 'FORBIDDEN', `a service token may restart Antigravity sessions only in modes ${SERVICE_AGY_MODES.join(', ')}, or auto after the user turned it on (mode ${p.changes.mode})`);
    }
    if (method === 'sessions.create') {
      if (!p.recipe || typeof p.recipe !== 'object') throw new HttpError(400, 'PARAMS', 'recipe is required');
      // without a mode the session would start in the account default mode - from a service it is the user's default
      // for the dispatcher (0.16.9, Board > Dispatcher; manual unless the user chose another)
      if (!p.recipe.permissionMode) p.recipe.permissionMode = this.dispatcherSettings().defaultMode;
    }
    const m2 = method === 'sessions.create' ? p.recipe.permissionMode : mode;
    if (m2 !== undefined && m2 !== null && !SERVICE_MODES.includes(m2)) throw new HttpError(403, 'FORBIDDEN', `a service token may use only modes ${SERVICE_MODES.filter(x => x !== 'manual').join(', ')} (mode ${m2} approves without the user)`);
    const allow = new Set(this.cfg.serviceExtraArgsAllowlist || []);
    const extra: any[] = [...(p.recipe?.extraArgs || []), ...(p.changes?.extraArgs || [])];
    const bad = extra.find(a => { const f = String(a).split('=')[0]; return !allow.has(f) && SERVICE_FORBIDDEN_FLAG.test(String(a)); });
    if (bad !== undefined) throw new HttpError(403, 'FORBIDDEN', `a service token cannot pass flag ${bad} (it changes permissions, tools or session configuration)`);
    if (p.hooksSettings !== undefined) throw new HttpError(403, 'FORBIDDEN', 'a service token cannot replace session hooks');
  }

  /**
   * 0.15.0: routine marker, permission rules and skip-permissions in a recipe only from the routine scheduler (the
   * SCHEDULER symbol in the call context), and only to agents that report `routine-sessions` (an older agent would
   * silently ignore the rules). Never in restart changes (a restart is not a routine run).
   */
  private guardScheduler(ctx: CallCtx, m: MachineState, method: string, p: any) {
    // 0.15.1: routine steps (shell commands) only from the scheduler, only to agents that know them
    if (SCHEDULER_METHODS.has(method)) {
      if (ctx.scheduler !== SCHEDULER) throw new HttpError(403, 'FORBIDDEN', `${method} runs a routine's pre / post step - only the Longhall routine scheduler calls it`);
      const av = routineStepsAvailable(m.conn.status === 'online' ? m.conn.info : null);
      if (!av.available) throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${m.def.name}: ${av.reason}`);
      return;
    }
    const ch = p.changes && typeof p.changes === 'object' ? p.changes : {};
    const inChanges = SCHEDULER_RECIPE_FIELDS.filter(k => ch[k] !== undefined && ch[k] !== null && ch[k] !== false);
    if (inChanges.length) throw new HttpError(403, 'FORBIDDEN', `${inChanges.join(', ')} cannot be changed on a session (only routine runs started by the scheduler carry them)`);
    if (method !== 'sessions.create') return;
    const r = p.recipe && typeof p.recipe === 'object' ? p.recipe : {};
    const set = SCHEDULER_RECIPE_FIELDS.filter(k => r[k] !== undefined && r[k] !== null && r[k] !== false);
    if (!set.length) return;
    if (ctx.scheduler !== SCHEDULER) {
      throw new HttpError(403, 'FORBIDDEN', r.skipPermissions ? 'skipping permissions is only for Longhall routine runs started by the routine scheduler' : `${set.join(', ')} in a recipe are set only by the Longhall routine scheduler`);
    }
    if (r.tool && r.tool !== 'claude') throw new HttpError(400, 'PARAMS', 'routine sessions are Claude Code sessions');
    const av = routineSessionsAvailable(m.conn.status === 'online' ? m.conn.info : null);
    if (!av.available) throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${m.def.name}: ${av.reason}`);
    // an older agent would ignore recipe.env and start the run without it
    if (r.env && typeof r.env === 'object' && Object.keys(r.env).length) {
      const as = routineStepsAvailable(m.conn.info);
      if (!as.available) throw new HttpError(501, 'UNSUPPORTED', `${m.def.name}: ${as.reason}`);
    }
  }

  /** Hard rules independent of the agent (defense in depth). */
  private guard(method: string, p: any) {
    const modes = [p.permissionMode, p.recipe?.permissionMode, p.changes?.permissionMode];
    if (modes.includes('bypassPermissions')) throw new HttpError(400, 'FORBIDDEN', 'bypassPermissions is forbidden in Longhall');
    const extra = [...(p.recipe?.extraArgs || []), ...(p.changes?.extraArgs || [])];
    if (extra.some((a: any) => /dangerously|bypass/i.test(String(a)))) throw new HttpError(400, 'FORBIDDEN', 'forbidden flag in extraArgs');
    if (p.recipe?.dangerouslySkipPermissions || p.changes?.dangerouslySkipPermissions) throw new HttpError(400, 'FORBIDDEN', 'skipping permissions is forbidden in Longhall');
    // 0.16.1: Codex never + danger-full-access is allowed (the owner's decision: the same as Codex Desktop)
    if (method === 'permissions.respond') {
      if (!['allow', 'deny', 'allow_always'].includes(p.decision)) throw new HttpError(400, 'PARAMS', 'decision: allow | deny | allow_always');
      if (!p.id) throw new HttpError(400, 'PARAMS', 'request id is required');
    }
  }
}

function auditParams(method: string, p: any) {
  const c = { ...p };
  // armory payloads: never file contents or desired states in the audit log (sizes and items only)
  if (typeof c.content === 'string') c.content = `[${Buffer.byteLength(c.content)} bytes]`;
  if (c.desired && typeof c.desired === 'object') c.desired = { node: c.desired.node, armories: c.desired.armories, skills: (c.desired.skills || []).map((s: any) => s.name), settingsItems: (c.desired.settings || []).length, projects: (c.desired.projects || []).map((x: any) => x.glob), claudeMd: !!c.desired.claudeMd,
    tools: Object.fromEntries(Object.entries<any>(c.desired.tools || {}).map(([t, x]) => [t, { rules: !!x?.rules, skills: (x?.skills || []).map((s: any) => s.name), mcp: (x?.mcp || []).map((m: any) => m.name) }])) };
  if (c.hint && typeof c.hint === 'object') c.hint = '[canon]';
  // pasted images: size only, never the image
  if (typeof c.data === 'string') c.data = `[${Math.round(c.data.length * 3 / 4)} bytes]`;
  // 0.23.30: a password in a remote URL (https://user:secret@host/...) never goes to the audit log
  if (typeof c.url === 'string') c.url = maskUrl(c.url);
  if (typeof c.prompt === 'string' && c.prompt.length > 300) c.prompt = c.prompt.slice(0, 300) + `… [+${c.prompt.length - 300}]`;
  if (method === 'mcp.add' && c.config) c.config = { ...c.config, env: c.config.env ? '[hidden]' : undefined, headers: c.config.headers ? '[hidden]' : undefined };
  // 0.15.1 routine environment and steps: variable names only, never values; the step's commands clipped
  const envKeys = (e: any) => (e && typeof e === 'object' ? Object.keys(e) : e);
  if (c.recipe && typeof c.recipe === 'object' && c.recipe.env) c.recipe = { ...c.recipe, env: envKeys(c.recipe.env) };
  if (method === 'routines.exec') {
    c.env = envKeys(c.env);
    if (typeof c.command === 'string' && c.command.length > 500) c.command = c.command.slice(0, 500) + `… [+${c.command.length - 500}]`;
    if (typeof c.summary === 'string') c.summary = `[${Buffer.byteLength(c.summary)} bytes]`;
  }
  return c;
}

/** 0.23.30: https://user:secret@host/... -> https://user:***@host/... */
const maskUrl = (u: string) => u.replace(/^([a-z]+:\/\/[^:@/\s]+):[^@/\s]+@/i, '$1:***@');

function auditResult(r: any, method?: string) {
  if (!r || typeof r !== 'object') return r;
  // a routine step's output may carry anything the commands printed - its size only
  if (method === 'routines.exec') return { exitCode: r.exitCode, signal: r.signal, timedOut: r.timedOut, ms: r.ms, output: `[${Buffer.byteLength(String(r.output || ''))} bytes]`,
    // 0.29.0: the message file of a delivery - its path and size, never the text
    ...(r.deliver ? { deliver: { path: r.deliver.path ?? null, chars: typeof r.deliver.text === 'string' ? r.deliver.text.length : null, reason: r.deliver.reason ?? null, error: r.deliver.error ?? null } } : {}) };
  const { screen, raw, command, canon, overrides, others, ...rest } = r;
  if (typeof rest.url === 'string') rest.url = maskUrl(rest.url);
  // armory apply: only what changed, no file contents
  if (Array.isArray(rest.changes)) rest.changes = rest.changes.filter((c: any) => c.action !== 'none').map((c: any) => ({ item: c.item, action: c.action, path: c.path }));
  return rest;
}

/**
 * 0.16.15: pin keys ("machine/sessionId") of sessions that were cleared, replaced with the key of the session /clear
 * started (its cleared.from); chains (A cleared to B, B to C) end on the last one, duplicates keep the first place.
 * The same array comes back when nothing moves.
 */
export function followPins(pins: string[], machine: string, sessions: { sessionId: string; cleared?: { from?: string | null } | null }[]): string[] {
  const moves = new Map<string, string>();
  for (const s of sessions) if (s.cleared?.from && s.cleared.from !== s.sessionId) moves.set(`${machine}/${s.cleared.from}`, `${machine}/${s.sessionId}`);
  if (!moves.size || !pins.some(k => moves.has(k))) return pins;
  const out: string[] = [];
  for (const k of pins) {
    let n = k;
    for (let i = 0; i < 20 && moves.has(n); i++) n = moves.get(n)!;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}
