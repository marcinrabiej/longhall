// longhall-agent: the daemon on a machine. Unix socket, JSON-RPC 2.0 (one message per line).
// Methods and notifications: docs/architecture.md, "Agent protocol".
import { BLOCKING_HOOK_TIMEOUT_SEC } from './hooksjson.mjs';
import { createServer, Socket } from 'node:net';
import { mkdirSync, chmodSync, existsSync, unlinkSync, readFileSync, writeFileSync, readdirSync, statSync, renameSync, openSync, readSync, closeSync } from 'node:fs';
import { hostname, platform } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { LineSplitter, parseMessage, response, errorResponse, notification, RpcError, ERR } from './rpc.mjs';
import { AgentConfig, loadConfig } from './config.mjs';
import { stateDir, sockPath, recipesDir, sessionsRegistryDir, installDir, prefixDir, configPath, HOME, projectsRoot, encodeCwd, claudeDir, configDir } from './paths.mjs';
import { listProcesses, listProcessesAsync, claudeInTree, claudeAncestor, parseClaudeArgs, alive, isClaudeArgs, Proc } from './proc.mjs';
import * as tm from './tmux.mjs';
import { readSkillLaunch, saveSkillLaunch, sessionSkills, skillInstructions, skillReads } from './sessionSkills.mjs';
import { Recipe, validateRecipe, validRoutineMarker, buildCommand, tmuxNameFor, sessionSettings, EFFORTS, PERMISSION_MODES } from './recipe.mjs';
import { execStep, stepParamsError } from './routinesteps.mjs';
import { PermissionQueue, PendingRequest, expiredMatches } from './permissions.mjs';
import { askUserQuestionInput, Decision, PLAN_EXIT_MODES } from './hookout.mjs';
import { parseScreen, parseInput, ParsedDialog, ScreenState, DIALOG_LABEL, NAV_KEYS, BackgroundTask, bareTask, pasteComplete, turnLead, turnLeadInfo, DIALOG_FOOTER, parseDialog, pickLead, withoutDiffPanel } from './screen.mjs';
import { stopBackground } from './bgstop.mjs';
import { StateStore, logEvent, HookState, SessionStateName, PendingSet, PendingChanges, StatuslineContext } from './state.mjs';
import { readHistory, findTranscript, newestTranscript, tailInfo, TranscriptFollower, readImage, readSentFile, sessionUsage } from './transcript.mjs';
import { listRoles, resolveRole, findRole, rolePermissions, roleAutoCompactWindow, armoryRolesDir, RoleSources, codexRoleInstructions, rolePreToolHooks, roleSkillContext, RoleSkillContext, RoleSkillTool, bundledRoleFacts, readBundledRoleFile, bundledSkillFiles, readRoleOverlay, writeRoleOverlay } from './roles.mjs';
import type { AgyRecipe } from './antigravity/session.mjs';
import { limitStopKind, type LimitStop } from './limitstop.mjs';
import { AGY_PLUGIN, agyGuardCall, agyQuestionInput, agyRuntimeFor, installAgyPlugin, runRoleHooks } from './antigravity/runtime.mjs';
import { createWorktree, removeWorktree, worktreeStatus } from './worktree.mjs';
import * as armory from './armory/agentapi.mjs';
import { libraryWorktree } from './armory/libproj.mjs';
import { LIBRARY_AGENTS_FEATURE } from './armory/agentfmt.mjs';
import { codexImages } from './codex/images.mjs';
import { readSessionFile, previewFile, type FileRoots } from './files.mjs';
import { listProfiles, findProfile, ensureProfile, claudeConfigDir, DEFAULT_PROFILE, createProfile, renameProfile, removeProfile, profileDrift, type ProfileTool } from './profiles.mjs';
import { profileLogins, openLogin, toolLogin, signedInProfiles, notSignedInMessage, type LoginDeps } from './profileops.mjs';
import { ProfileSessionIndex, profileSessionMap, ownProfileRoots } from './profilesessions.mjs';
import { SessionsDeltaState, RawDeltaState } from './listdelta.mjs';
import { readCodexImage } from './codex/rollout.mjs';
import { CodexAdapter, codexConfig } from './codex/adapter.mjs';
import { LimitsAgent } from './limits/service.mjs';
import { AgyAdapter, agyConfig, AgySession } from './antigravity/adapter.mjs';
import { ProjectMarkers, dirAliases } from './projects.mjs';
import { scanRepos, CloneJobs, writeDirectories, listDirs, makeLocalDir, addRemote, folderFacts } from './repos.mjs';
import { ClaudeAuthProbe } from './claudeauth.mjs';
import { EnginesProbe, onPath } from './engines.mjs';
import { PROBE_PREFIX } from './limits/tui.mjs';
import { CallLog, watchLoop } from './calls.mjs';
import { ensureClaudePrefs, DEFAULT_CLAUDE_PREFS } from './claudeprefs.mjs';

export const AGENT_VERSION = '0.29.9';
/**
 * Agent protocol version. 1 = 0.9.x (sessions, permissions, routines, usage); 2 = 0.10.0 adds the armory methods
 * (inventory.get, armory.*); 3 = 0.11.0 adds the Codex tool adapter (codex.* methods, `tools` in sessions.list,
 * `recipe.tool: "codex"` in sessions.create, Codex approvals in permissions.*, per-tool armory targets); 4 = 0.12.0
 * adds one canon for all tools (Antigravity target, `desired.tools`, MCP servers per tool, armory.mcp.extract /
 * armory.mcp.adopt, the node-local secret store); 5 = 0.13.0 adds generic plan limits (limits.readings, limits.probe);
 * 6 = 0.14.0 adds Antigravity CLI sessions (`tools: ["antigravity"]` in sessions.list, `recipe.tool: "antigravity"` in
 * sessions.create, antigravity.models), sessions.clear and sessions.rename, and per-session `project`, `groupCwd` and `cleared`;
 * 7 = 0.15.0 adds routine sessions (feature `routine-sessions`): `recipe.routine` (the scheduler's marker),
 * `recipe.permissions` {allow, deny} in a per-session settings file and `recipe.skipPermissions` (only with the marker);
 * 0.15.1 adds (feature `routine-steps`, same protocol) `recipe.env` (only with the marker) and `routines.exec` (pre and
 * post steps of a routine run, only with the marker; the hub sends it only from its routine scheduler).
 * 0.15.2 adds (feature `codex-set`, same protocol) `sessions.set` for Codex threads Longhall started (model, effort,
 * approvalPolicy, sandbox; applied with the next turn) and `codex.pending` in their session info.
 * 0.15.3 adds (feature `set-queue`, same protocol) queued live changes: `sessions.set` on a working Claude Code session
 * stores the change as `pendingSet` (in the hook state file) and applies it when the session is idle again; `clearPending`
 * drops it. Session info also gets `context` (status line / Codex context usage) and `background` (agents still running).
 * The server checks it before calling newer methods, so older agents answer "unsupported" (HTTP 501).
 */
export const PROTOCOL_VERSION = 7;
/** 0.16.12: RPC calls slower than this are logged (diagnosis of the hub's missed pings); long-running ones are not */
const SLOW_RPC_MS = 5000;
/** The coordinator role and the name of the Longhall MCP server (dispatcher profile) in a tool's configuration. */
const COORDINATOR_ROLE = 'jarl';
const DISPATCHER_MCP = 'longhall';
const COORDINATOR_README = `# Longhall coordinator home

Longhall made this directory. A coordinator session (role "jarl") starts here when no other directory is chosen, so its
conversations and its memory stay in one place whatever project it is working on.

Longhall writes nothing else here. You may keep notes or a CLAUDE.md for the coordinator in it. Another directory can be
set with "coordinatorDir" in the agent's configuration file.
`;
const LONG_RPC = new Set(['profiles.list', 'routines.exec', 'codex.usage', 'codex.limits', 'projects.scan', 'claude.auth', 'engines.status']);
/** 0.16.14: calls that never change a session - they may share one session list (resolve) from the last LIST_SHARE_MS;
 * any other call drops the shared list when it ends, so a write is never followed by a stale lookup. */
const READ_ONLY_RPC = new Set(['machine.info', 'claude.auth', 'engines.status', 'dirs.list', 'projects.scan', 'projects.jobs', 'projects.dirs', 'roles.list', 'roles.readFile', 'roles.skillFiles', 'roles.overlay.read', 'worktree.status', 'sessions.list', 'sessions.get', 'sessions.history',
  'sessions.subscribe', 'sessions.unsubscribe', 'sessions.dialog', 'sessions.usage', 'sessions.image', 'sessions.file', 'sessions.capture', 'permissions.list',
  'usage.report', 'hook.event', 'rpc.results', 'codex.limits', 'codex.usage', 'limits.readings']);
const LIST_SHARE_MS = 1000;
/** 0.26.23: how old a shared list (any key, the hub's poll included) may be for calls that only need where a session's
 * files are (history, usage, images, files, subscribe, capture) - not its live state (resolveRead). */
const READ_SHARE_MS = 3000;
export const FEATURES = ['resume-ended', 'limit-stop', 'agy-steer', 'agy-runtime', 'agy-role', 'inventory', 'armory', 'tools', 'codex', 'antigravity', 'mcp', 'limits', 'agy-sessions', 'projects', 'rename', 'dialog-keys', 'upload', 'clear-draft', 'upload-image', 'takeover', 'routine-sessions', 'routine-steps', 'codex-set', 'set-queue', 'rename-queue', 'codex-control', 'agy-clear', 'codex-log', 'agy-panel-decisions', 'call-results', 'worker-mcp', 'armory-roles', 'projects-registry', 'claude-auth', 'codex-rename', 'session-takeover', 'project-skills', 'project-skills-tools', 'codex-role', 'codex-images', 'engines', 'armory-bindings', 'role-skill-refs', 'library-projects', 'library-repo-copy', 'library-import', 'library-copy-replace', 'answer-on-model', 'project-skills-remove-plan', 'roles-read', 'role-overlay-rw', 'role-replace-prompt', 'coordinator-home', 'session-skills', 'local-projects', 'file-preview', 'profiles', 'office-preview', 'page-assets', LIBRARY_AGENTS_FEATURE, 'stop-background', 'media-stream', 'routine-deliver'];
/** Tools whose sessions the agent can list (sessions.list `tools`). */
export const TOOLS = ['claude', 'codex', 'antigravity'];

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** `context_window` of Claude Code's status line JSON (2.1.31x): `current_usage` = the last request's tokens. */
export function parseStatuslineContext(cw: any): StatuslineContext | null {
  if (!cw || typeof cw !== 'object') return null;
  const num = (x: any) => (typeof x === 'number' && isFinite(x) && x >= 0 ? x : null);
  const size = num(cw.context_window_size);
  const cu = cw.current_usage && typeof cw.current_usage === 'object' ? cw.current_usage : null;
  const used = cu ? (num(cu.input_tokens) ?? 0) + (num(cu.cache_creation_input_tokens) ?? 0) + (num(cu.cache_read_input_tokens) ?? 0) : null;
  const pct = num(cw.used_percentage) ?? (used !== null && size ? Math.round((used / size) * 1000) / 10 : null);
  if (size === null && used === null && pct === null) return null;
  return { used, size, pct };
}

/** Context usage of a Claude Code session from its last status line reading (null: no Longhall status line). */
function statuslineContext(hs: HookState | undefined, isAlive: boolean): SessionInfo['context'] {
  const sl = hs?.statusline;
  if (!sl?.context || !isAlive) return null;
  // a reading from before the process (re)started belongs to the previous run
  if (hs?.startedAt && sl.at < hs.startedAt) return null;
  return { ...sl.context, source: 'statusline', at: sl.at };
}

/** Same model? ("opus" vs "claude-opus-5-5", "[1m]" suffix ignored) */
function sameModelName(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const n = (x: string) => x.toLowerCase().replace(/\[1m\]$/, '').replace(/^claude-/, '');
  const x = n(a), y = n(b);
  return x === y || y.startsWith(x + '-') || x.startsWith(y + '-');
}
const normMode = (m: string | null | undefined) => (m === 'manual' ? 'default' : m || null);
/** How often an unconfirmed queued change is tried again before it is reported as failed. */
const PENDING_TRIES = 3;

function run(cmd: string, args: string[], opts: { cwd?: string; timeout?: number; input?: string } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const env = { ...process.env };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    const child = execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeout ?? 60000, encoding: 'utf8', maxBuffer: 256 << 20, env }, (err: any, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || '', stderr: stderr || (err && !stdout ? String(err.message) : '') });
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

export interface SessionInfo {
  sessionId: string;
  name: string | null;
  cwd: string | null;
  kind: 'interactive' | 'headless';
  managed: boolean;
  tmux: { session: string; window: number; pane: string } | null;
  pid: number | null;
  state: SessionStateName;
  stateSource: 'hook' | 'registry' | 'transcript' | 'screen' | 'summary' | 'none';
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  lastActivity: string | null;
  transcriptPath: string | null;
  recipe: Recipe | null;
  /** 0.16.30: persona and function of the session's role (longhall.json "persona"/"title"); the UI composes the name */
  rolePersona?: string | null;
  roleTitle?: string | null;
  claudeVersion?: string | null;
  remoteControl?: boolean;
  /** 0.24.0: account profile (profiles.mts); "default" = the machine's own logins */
  profile?: string;
  /** TUI dialog open in the session (from a tmux pane capture), independent of the hook state */
  dialog?: ParsedDialog | null;
  /** draft in the input box (e.g. an interrupted prompt restored after Escape) */
  draft?: string | null;
  /** last Longhall request of this session that expired while the TUI dialog is still open */
  expiredRequest?: any | null;
  /** 0.16.3: Claude's text of the turn above a TUI dialog without a live Longhall request (read from the screen) */
  dialogLead?: string | null;
  /** last hook event and its time (for order transitions on fast turns) */
  lastEvent?: string | null;
  eventAt?: string | null;
  /** model from the recipe / start flags (the "pinned" model); `model` = model of the last API request */
  configuredModel?: string | null;
  /** tool of the session (0.11.0): claude (default), codex or (0.14.0) antigravity */
  tool?: 'claude' | 'codex' | 'antigravity';
  /** Codex: parent thread of a subagent thread */
  parentId?: string | null;
  /** Codex: CLI version that created the thread */
  toolVersion?: string | null;
  /** Codex: whether Longhall can write to the thread (started by Longhall) */
  writable?: boolean;
  /** Codex details: originator, owner, sandbox, approval policy, subagent path, loaded in Longhall's app-server */
  codex?: any;
  /** Antigravity details (0.14.0): conversation id, index title and status, log file, mode */
  agy?: any;
  /** directory the session is grouped by (0.14.0): recipe / registry / process cwd before the transcript cwd */
  groupCwd?: string | null;
  /** sub-project of the session below a configured directory (0.14.0, see projects.mts) */
  project?: { base: string; root: string | null; markers: string[]; rel: string } | null;
  /** /clear in this session (0.14.0): from which conversation, when, and whether the panel should ask for a new name */
  cleared?: { from: string | null; at: string | null; pending: boolean } | null;
  /** 0.18.34: stopped because the plan limit or credits ran out */
  limitStop?: LimitStop;
  /** 0.15.3: model / effort / mode picked while the session worked - applied live when it is idle again */
  pendingSet?: PendingSet | null;
  /** 0.15.3: context usage - Claude Code's status line (`context_window`) or the Codex rollout's last token count */
  context?: { used: number | null; size: number | null; pct: number | null; source: 'statusline' | 'codex'; at: string | null } | null;
  /** 0.15.3: agents still running in the background (the TUI footer below the input box); 0.23.35: also shells, monitors, tasks */
  background?: BackgroundTask[];
}

interface Client { sock: Socket; subs: Set<string>; id: number; hook: boolean }

/** An image file path in a message (the panel appends uploaded images as paths). */
const IMAGE_PATH = /(^|\s)\/\S+\.(png|jpe?g|gif|webp)(\s|$)/i;

/**
 * 0.26.22: the first prompt cannot have gone in: a dialog is open, or the text still sits in the input box after the
 * second Enter. An empty box alone proves nothing (pasteComplete: Claude Code once showed an empty box for a moment),
 * so a clean screen means "wait for the hook" and never "sent".
 */
export function firstPromptStuck(sc: { dialog?: unknown; input: { present: boolean; draft: string | null } } | null | undefined): boolean {
  return !!sc && (!!sc.dialog || (sc.input.present && !!sc.input.draft));
}

export class Agent {
  cfg: AgentConfig;
  states = new StateStore();
  queue: PermissionQueue;
  clients = new Set<Client>();
  /** 0.16.12: results of the hub's write calls (rpc.results) and the calls in flight (for the loop watchdog) */
  calls = new CallLog();
  inflight = new Set<{ method: string; at: number }>();
  followers = new Map<string, { f: { start(): void; stop(): void }; subs: Set<Client> }>();
  private clientSeq = 0;
  private screens = new Map<string, { at: number; p: Promise<ScreenState | null> }>();
  /** 0.18.23: readings (300 ms) a send to an idle hooked session waits for UserPromptSubmit; the watch after it (tests shorten both) */
  sendHookReadings = 40;
  unsentWatchMs = 30_000;
  private claudeVersion: string | null = null;
  private startedAt = Date.now();
  codex: CodexAdapter;
  limits: LimitsAgent;
  agy: AgyAdapter;
  projects = new ProjectMarkers();
  /** 0.17.0: clone jobs of the projects registry */
  cloneJobs = new CloneJobs(s => this.log(s));
  /** 0.17.1: is Claude Code logged in here (routines ask before they start a session) */
  claudeAuth = new ClaudeAuthProbe(() => this.cfg.claudePath);
  /** 0.20.0: installed / signed in per engine (the panel's setup page) */
  engines = new EnginesProbe({
    claude: async () => { const v = await this.claudeVer(); return { installed: !!v, enabled: true, version: v, binary: v ? onPath(this.cfg.claudePath, existsSync) : null }; },
    claudeAuth: fresh => this.claudeAuth.status(fresh),
    codex: async () => { const b = this.codex.binary().path; return { installed: !!b, enabled: this.codex.cfg.enabled, version: b ? await this.codex.cliVersion() : null, binary: b }; },
    codexEnv: () => ({ CODEX_HOME: this.codex.home }),
    agy: async () => { const b = agyBinary(this.cfg.limits?.agyPath); return { installed: !!b, enabled: this.agy.cfg.enabled, version: b ? await this.agy.version() : null, binary: b }; },
  });

  constructor(cfg?: AgentConfig) {
    this.cfg = cfg || loadConfig();
    tm.setTmuxPath(this.cfg.tmuxPath);
    tm.setExpandMarkerDir(join(stateDir(), 'expanded'));
    this.queue = new PermissionQueue((kind, data) => {
      if (kind === 'request') this.broadcast('permission.request', data);
      else {
        this.broadcast('permission.resolved', data);
        // Codex approvals: the adapter tracks the thread state itself (from app-server notifications)
        if (data.sessionId && this.codex?.isOwned(data.sessionId)) return;
        if (data.sessionId && (data.decision === 'allow' || data.decision === 'allow_always' || data.decision === 'deny')) {
          this.setState(data.sessionId, { state: 'working' }, 'permission.resolved');
        }
      }
    }, join(stateDir(), 'expired-requests.json'));
    this.codex = new CodexAdapter(codexConfig(this.cfg.codex), {
      stateDir: stateDir(), queue: this.queue, broadcast: (m, p) => this.broadcast(m, p), log: m => this.log(m), agentVersion: AGENT_VERSION, machine: this.cfg.name, runtimeEntry: process.argv[1],
      // 0.18.6: the role of a Codex thread as its instructions (role text, local overlay, skills)
      // 0.23.0: the role's skills filtered for the thread's directory (a skill the thread sees already is not pasted again)
      prepareSkills: (r, phase, roleText, delivery) => this.prepareSkills('codex', r, phase, roleText, { delivery }),
      roleInstructions: (role, cwd, notes, onDelivery) => codexRoleInstructions(this.roleSources(), role, undefined, 'Codex', { ...this.roleSkillCtx('codex', cwd ?? null, notes), onDelivery }),
    });
    this.limits = new LimitsAgent({
      machine: this.cfg.name, stateDir: stateDir(), tmux: args => tm.tmux(args), claudePath: this.cfg.claudePath, agyPath: () => agyBinary(this.cfg.limits?.agyPath),
      codex: { readings: () => this.codex.limitReadings(), probe: (profile?: string | null) => this.codex.limitProbe({ profile: profile || null }) },
      profiles: () => listProfiles().filter(x => !x.isDefault).map(x => x.id),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', log: m => this.log(m),
    });
    this.agy = new AgyAdapter(agyConfig(this.cfg.antigravity), {
      stateDir: stateDir(), machine: this.cfg.name, log: m => this.log(m), procs: () => listProcesses(), alive,
      binary: () => agyBinary(this.cfg.limits?.agyPath),
      runtime: (r, worker, phase) => this.agyRuntime(r, worker, phase),
      hasPending: sid => this.queue.list().some((q: any) => q.sessionId === sid),
      endPending: sid => this.queue.cancelForSession(sid, 'session-end'),
      signedIn: async profile => (await toolLogin(profile, 'antigravity', this.loginDeps())).signedIn,
      tmux: { listPanes: tm.listPanes, hasSession: tm.hasSession, newSession: tm.newSession, sendKeys: tm.sendKeys, sendLiteral: tm.sendLiteral, pasteText: tm.pasteText, captureEsc: tm.captureEsc, killSession: tm.killSession },
    });
  }

  // ---------- server ----------

  async listen(): Promise<void> {
    mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
    mkdirSync(recipesDir(), { recursive: true });
    this.states.load();
    for (const w of this.cfg.warnings || []) this.log(`config: ${w}`);
    const sp = sockPath();
    if (existsSync(sp)) {
      // live agent? then do not take over the socket
      const live = await new Promise<boolean>(res => {
        const s = new Socket();
        s.once('connect', () => { s.destroy(); res(true); });
        s.once('error', () => res(false));
        s.connect(sp);
      });
      if (live) throw new Error(`agent is already running (${sp})`);
      unlinkSync(sp);
    }
    // allowHalfOpen: a client (e.g. `connect` over SSH with closed stdin) may finish sending before the response
    const srv = createServer({ allowHalfOpen: true }, sock => this.onClient(sock));
    await new Promise<void>((res, rej) => { srv.once('error', rej); srv.listen(sp, () => res()); });
    chmodSync(sp, 0o600);
    const cleanup = () => { try { unlinkSync(sp); } catch {} this.codex.stop(); process.exit(0); };
    process.on('SIGTERM', cleanup);
    process.on('SIGINT', cleanup);
    this.codex.reconnect().catch(e => this.log(`codex runtime reconnect: ${e.message}`));
    this.log(`longhall-agent ${AGENT_VERSION} listening on ${sp} (machine ${this.cfg.name})`);
    // 0.16.10: windows a stopped agent left enlarged (captureExpanded interrupted by a restart) get their size back
    tm.restoreExpanded().then(r => { if (r.length) this.log(`tmux: restored ${r.length} window(s) left enlarged by a stopped agent: ${r.join(', ')}`); }).catch(() => {});
    // leftover plan-limit probe sessions (lh-probe-*, older than 2 minutes) from a crashed or killed agent
    this.limits.cleanup().catch(() => {});
    // 0.15.3: queued live changes - after an agent restart, a blocked attempt or a session without hooks (no Stop event)
    const sweep = setInterval(() => { this.sweepPending().catch(() => {}); }, 10e3);
    sweep.unref?.();
    setTimeout(() => { this.sweepPending().catch(() => {}); }, 3000).unref?.();
    // 0.16.20: Claude Code preferences Longhall keeps (diffSidebarOpen: false - no diff panel in the terminal view)
    const prefs = () => { const fixed = ensureClaudePrefs(this.cfg.claudePrefs ?? DEFAULT_CLAUDE_PREFS); if (fixed.length) this.log(`claude prefs: set ${fixed.join(', ')} in the Claude Code global config`); };
    setTimeout(() => { try { prefs(); } catch {} }, 2000).unref?.();
    setInterval(() => { try { prefs(); } catch {} }, 5 * 60e3).unref?.();
    // 0.16.12: a blocked event loop (the hub's ping goes unanswered meanwhile) is logged with what was running
    watchLoop(ms => {
      const now = Date.now();
      const running = [...this.inflight].map(t => `${t.method} (${((now - t.at) / 1000).toFixed(1)} s)`).join(', ');
      this.log(`event loop blocked (or the machine slept) for ${(ms / 1000).toFixed(1)} s${running ? `; calls in flight: ${running}` : ''}`);
    });
  }

  log(msg: string) { process.stderr.write(`${new Date().toISOString()} ${msg}\n`); }

  private onClient(sock: Socket) {
    const c: Client = { sock, subs: new Set(), id: ++this.clientSeq, hook: false };
    this.clients.add(c);
    const sp = new LineSplitter();
    let inflight = 0, ended = false;
    const maybeEnd = () => { if (ended && inflight === 0 && !c.subs.size && !sock.destroyed) sock.end(); };
    sock.on('data', d => { for (const l of sp.push(d)) { inflight++; this.onLine(c, l).finally(() => { inflight--; maybeEnd(); }); } });
    // 0.18.30: a hook writes nothing more and never half-closes while it waits, so its end means the hook is gone (the
    // socket is half-open: 'close' would wait for the answer) - its request must not stay on the panel
    sock.on('end', () => { ended = true; if (c.hook) (c as any).onClose?.(); maybeEnd(); });
    sock.on('error', () => {});
    sock.on('close', () => {
      this.clients.delete(c);
      for (const sid of c.subs) this.unsubscribe(c, sid);
      (c as any).onClose?.();
    });
  }

  private send(c: Client, s: string) { if (!c.sock.destroyed) c.sock.write(s); }

  broadcast(method: string, params: any) {
    const s = notification(method, params);
    for (const c of this.clients) if (!c.hook) this.send(c, s);
  }

  private async onLine(c: Client, line: string) {
    const p = parseMessage(line);
    if (!p.ok) { if (p.error !== 'empty') this.send(c, errorResponse(null, ERR.PARSE, p.error)); return; }
    const m = p.msg;
    if (typeof m.method !== 'string') { this.send(c, errorResponse(m.id ?? null, ERR.INVALID, 'missing method')); return; }
    const isNotif = m.id === undefined || m.id === null;
    // 0.16.12: a write call of the hub carries `cid`: its result is kept, so a hub whose connection broke meanwhile can
    // ask for it after the reconnect (rpc.results) instead of reporting an error for something that was carried out
    const cid = typeof m.cid === 'string' && m.cid.length <= 64 ? m.cid : null;
    if (cid) this.calls.start(cid, m.method);
    const t0 = Date.now();
    const tag = { method: m.method, at: t0 };
    this.inflight.add(tag);
    try {
      const result = await this.dispatch(c, m.method, m.params || {});
      if (!READ_ONLY_RPC.has(m.method)) this.sharedLists.clear();
      if (cid) this.calls.done(cid, { result: result ?? null });
      if (!isNotif) this.send(c, response(m.id, result ?? null));
    } catch (e: any) {
      if (!READ_ONLY_RPC.has(m.method)) this.sharedLists.clear();
      const err = { code: e instanceof RpcError ? e.code : ERR.INTERNAL, message: String(e?.message || e), data: e?.data };
      if (cid) this.calls.done(cid, { error: err });
      if (!isNotif) this.send(c, errorResponse(m.id, err.code, err.message, err.data));
    } finally {
      this.inflight.delete(tag);
      const ms = Date.now() - t0;
      if (ms > SLOW_RPC_MS && !LONG_RPC.has(m.method)) this.log(`rpc: ${m.method} took ${(ms / 1000).toFixed(1)} s`);
    }
  }

  async dispatch(c: Client | null, method: string, p: any): Promise<any> {
    switch (method) {
      case 'machine.info': return this.machineInfo();
      case 'dirs.list': return this.dirsList();
      // 0.17.0 projects registry: repositories under the scanned folders, clone jobs, the folders written by the hub
      case 'projects.scan': return { ...await scanRepos(Array.isArray(p?.roots) ? p.roots.map(String) : ['~/dev'], Array.isArray(p?.paths) ? p.paths.map(String) : []), home: HOME, ...(Array.isArray(p?.local) ? { local: folderFacts(p.local) } : {}) };
      // 0.23.30 local projects: the panel's folder picker (read only), a new folder, a remote for a folder without one
      case 'projects.dirs': return listDirs(p?.path, { hidden: p?.hidden === true });
      case 'projects.mkdir': { const r = await makeLocalDir(p?.path, { gitInit: p?.gitInit === true }); this.log(`projects: local folder ${r.path}${r.created ? ' created' : ''}${r.gitInit ? ' (git init)' : ''}`); return r; }
      case 'projects.addRemote': { const r = await addRemote(p?.path, p?.url); this.log(`projects: ${r.path} origin ${r.url}${r.initialized ? ' (git init)' : ''}${r.already ? ' (already set)' : ''}`); return r; }
      case 'projects.jobs': return { jobs: this.cloneJobs.list() };
      case 'claude.auth': return this.claudeAuth.status(p.fresh === true);
      // 0.24.0: account profiles (profiles.mts, profileops.mts)
      case 'profiles.list': {
        const ps = listProfiles();
        const deps = this.loginDeps();
        const out = await Promise.all(ps.map(async x => ({ ...x, drift: profileDrift(x.id), ...(p?.logins ? { logins: await profileLogins(x.id, deps) } : {}) })));
        return { profiles: out, platform: platform() };
      }
      case 'profiles.create': { try { const x = createProfile(p?.name); this.log(`profiles: ${x.id} created`); return x; } catch (e: any) { throw new RpcError(ERR.PARAMS, e.message); } }
      case 'profiles.rename': { try { return renameProfile(String(p?.id || ''), p?.name); } catch (e: any) { throw new RpcError(ERR.PARAMS, e.message); } }
      case 'profiles.remove': {
        const id = String(p?.id || '');
        if (p?.confirm !== true) throw new RpcError(ERR.NEEDS_CONFIRM, 'removing a profile deletes its logins - confirm');
        const live = (await this.listShared({})).filter((s: any) => (s.profile || DEFAULT_PROFILE) === id && s.state !== 'ended');
        if (live.length) throw new RpcError(ERR.STATE, `${live.length} running session(s) use this profile - end them first`, { sessions: live.map((s: any) => s.sessionId) });
        try { removeProfile(id); } catch (e: any) { throw new RpcError(ERR.PARAMS, e.message); }
        this.log(`profiles: ${id} removed`);
        return { ok: true, id };
      }
      case 'profiles.login': {
        const tool = String(p?.tool || '') as ProfileTool;
        if (!['claude', 'codex', 'antigravity'].includes(tool)) throw new RpcError(ERR.PARAMS, 'tool: claude, codex or antigravity');
        try { const r = await openLogin(String(p?.id || ''), tool, this.loginDeps()); this.log(`profiles: ${tool} login opened for ${p?.id}`); return r; } catch (e: any) { throw new RpcError(ERR.PARAMS, e.message); }
      }
      case 'engines.status': return this.engines.status(p.fresh === true);
      case 'projects.clone': return this.cloneJobs.start({ url: String(p?.url || ''), path: String(p?.path || '') });
      case 'projects.setDirectories': {
        this.cfg.directories = writeDirectories(p?.directories);
        this.log(`projects: folders set by the hub (${this.cfg.directories.length})`);
        return { ok: true, directories: this.cfg.directories };
      }
      case 'roles.list': return { rolesDir: this.cfg.rolesDir, armoryRolesDir: armoryRolesDir(), roleMode: this.cfg.roleMode, roles: listRoles(this.roleSources()), ...(p?.builtin === true ? { builtin: bundledRoleFacts(this.cfg.rolesDir, join(configDir(), 'roles')) } : {}) };
      // 0.23.4 (contract C2 sections 1 and 3): files of the bundled roles, and the machine's local additions to a role
      case 'roles.readFile': return roleCall(() => readBundledRoleFile(this.cfg.rolesDir, p?.role, p?.path));
      case 'roles.skillFiles': return roleCall(() => bundledSkillFiles(this.cfg.rolesDir, p?.role, p?.skill));
      case 'roles.overlay.read': return roleCall(() => ({ machine: this.cfg.name, ...readRoleOverlay(join(configDir(), 'roles'), p?.role) }));
      case 'roles.overlay.write': return roleCall(() => ({ machine: this.cfg.name, ...writeRoleOverlay(join(configDir(), 'roles'), join(stateDir(), 'armory', 'backups'), p?.role, p?.content, p?.expectHash) }));
      case 'worktree.status': return this.worktreeStatusFor(p);
      case 'worktree.remove': await this.notForTools(p.sessionId, 'worktrees'); return this.worktreeRemove(p);
      // 0.29.8: `delta: true` (the hub's poll) = only sessions that changed since the answer under `since` (listdelta.mts)
      case 'sessions.list': { const list = await this.listShared(p); return p?.delta === true ? this.sessionsDelta.answer(list, JSON.stringify([!!p.all, p.tools ?? null]), p.since) : list; }
      case 'sessions.get': {
        const s = await this.resolveRead(p.sessionId); // 0.26.23: live state (the hub's write guard): 1 s, any list key
        if (!p.skills) return s;
        const snapshot = readSkillLaunch(stateDir(), s.recipe?.skillLaunch);
        if (!snapshot) return { snapshot: null, evidence: [] };
        const opts = { limit: 400 };
        const history = s.tool === 'codex' ? this.codex.history(s, opts) : s.tool === 'antigravity' ? this.agy.history(s as AgySession, opts) : s.transcriptPath ? readHistory(s.transcriptPath, opts) : null;
        return { snapshot, evidence: skillReads(snapshot, history?.entries || []), inspected: history?.entries.length || 0 };
      }
      case 'sessions.history': {
        const s = await this.resolveRead(p.sessionId, READ_SHARE_MS);
        if (s.tool === 'codex') return { sessionId: s.sessionId, tool: 'codex', ...this.codex.history(s, p) };
        if (s.tool === 'antigravity') return { sessionId: s.sessionId, tool: 'antigravity', ...this.agy.history(s as AgySession, p) };
        if (!s.transcriptPath) throw new RpcError(ERR.NOT_FOUND, 'no transcript file');
        return { sessionId: s.sessionId, ...readHistory(s.transcriptPath, p) };
      }
      case 'sessions.subscribe': return this.subscribe(c!, p.sessionId, p.fromLine);
      case 'sessions.unsubscribe': { const s = await this.resolveRead(p.sessionId, READ_SHARE_MS); this.unsubscribe(c!, s.sessionId); return { ok: true }; }
      case 'sessions.send': { const s = await this.resolve(p.sessionId); if (s.tool === 'codex') return this.codex.send(s, p); if (s.tool === 'antigravity') return this.agy.send(s as AgySession, p); return this.sessionsSend(p); }
      case 'sessions.clearDraft': return this.sessionsClearDraft(p);
      case 'sessions.stopBackground': return this.sessionsStopBackground(p);
      case 'sessions.interrupt': { const s = await this.resolve(p.sessionId); if (s.tool === 'codex') return this.codex.interrupt(s); if (s.tool === 'antigravity') return this.agy.interrupt(s as AgySession); return this.sessionsInterrupt(p); }
      case 'sessions.dialog': {
        const s = await this.resolveRead(p.sessionId);
        if (s.tool === 'codex') return { sessionId: s.sessionId, dialog: null, draft: null, expiredRequest: null, readOnly: !s.writable };
        if (s.tool === 'antigravity') return { sessionId: s.sessionId, dialog: s.dialog ?? null, draft: s.draft ?? null, expiredRequest: null, readOnly: true };
        return this.sessionsDialog(p);
      }
      case 'sessions.agyRespond': { const s = await this.resolve(p.sessionId); return this.agy.respond(s as AgySession, p); }
      case 'sessions.answerDialog': await this.notForTools(p.sessionId, 'answering terminal dialogs (answer Antigravity dialogs in the terminal)'); return this.sessionsAnswerDialog(p);
      case 'sessions.usage': { const s = await this.resolveRead(p.sessionId, READ_SHARE_MS); if (s.tool === 'codex') return this.codex.usage(s, typeof p.sinceMs === 'number' ? p.sinceMs : undefined); if (s.tool === 'antigravity') return this.agy.usage(s as AgySession); if (!s.transcriptPath || !existsSync(s.transcriptPath)) return { sessionId: s.sessionId, main: {}, subagents: {}, messages: 0, subagentFiles: 0, first: null, last: null, bytes: 0, window: null }; return { sessionId: s.sessionId, ...sessionUsage(s.transcriptPath, typeof p.sinceMs === 'number' ? p.sinceMs : undefined) }; }
      case 'sessions.upload': return this.sessionsUpload(p);
      // 0.23.43: a file the session names, for the panel's preview (read-only, working folders only - files.mts)
      case 'sessions.file': { const s = await this.resolveRead(p.sessionId, READ_SHARE_MS); return previewFile(p.path, this.fileRoots(s), { content: p.content === true, notes: p.notes === true, prepare: p.prepare === true, asset: p.asset === true, ...(p.range && typeof p.range === 'object' ? { range: { start: p.range.start, end: p.range.end } } : {}) }); }
      case 'sessions.reveal': {
        const s = await this.resolve(p.sessionId);
        if (platform() !== 'darwin') throw new RpcError(ERR.STATE, 'opening files works on a Mac only');
        const f = readSessionFile(p.path, this.fileRoots(s), false);
        await new Promise<void>((ok, fail) => execFile('open', p.mode === 'open' ? [f.path] : ['-R', f.path], e => (e ? fail(new RpcError(ERR.STATE, `open: ${e.message}`)) : ok())));
        return { ok: true, path: f.path, mode: p.mode === 'open' ? 'open' : 'reveal' };
      }
      case 'sessions.image': {
        const s = await this.resolveRead(p.sessionId, READ_SHARE_MS);
        if (p.upload !== undefined) return readUpload(p.upload);
        if (!s.transcriptPath) throw new RpcError(ERR.NOT_FOUND, 'no transcript file');
        let img;
        if (s.tool === 'codex' && p.file === undefined) img = readCodexImage(s.transcriptPath, Number(p.line), Number(p.n ?? 0), path => {
          const [verified] = codexImages(stateDir(), s.sessionId, [path]);
          return readUpload(basename(verified));
        });
        else if (s.tool !== 'codex' && s.tool !== 'antigravity') img = p.file !== undefined ? readSentFile(s.transcriptPath, Number(p.line), Number(p.file)) : readImage(s.transcriptPath, Number(p.line), Number(p.n) || 0);
        if (!img) throw new RpcError(ERR.NOT_FOUND, 'no image');
        return img;
      }
      case 'sessions.capture': { const s = await this.resolveRead(p.sessionId, READ_SHARE_MS); if (s.tool === 'codex') return { sessionId: s.sessionId, screen: this.codex.logText(s, p.lines ?? 200), kind: 'codex-log' }; if (!s.tmux) throw new RpcError(ERR.STATE, 'session is not in tmux'); return { sessionId: s.sessionId, screen: withoutDiffPanel(await tm.capture(s.tmux.pane, p.lines ?? 50)) }; }
      case 'sessions.create':
        if (p?.recipe) p.recipe = this.coordinatorRecipe(p.recipe);
        if (p?.recipe?.tool === 'codex') { await this.requireSignedIn('codex', p.recipe.profile); return this.codex.create({ recipe: p.recipe, prompt: p.prompt, actor: p.actor }); }
        if (p?.recipe?.tool === 'antigravity') {
          try { return await this.agy.create({ recipe: p.recipe, prompt: p.prompt, trust: p.trust, actor: p.actor, workerMcp: p.workerMcp }); }
          catch (e: any) { if (e instanceof RpcError && e.data?.notSignedIn) throw await this.notSignedIn('antigravity', e.data.profile); throw e; }
        }
        return this.sessionsCreate(p);
      // 0.15.2: Codex threads Longhall started take model / effort / approval policy / sandbox for their next turn
      case 'sessions.set': { const s = await this.resolve(p.sessionId); if (s.tool === 'codex') return this.codex.set(s, p); if (p.role !== undefined && p.role !== null && p.role !== '') throw new RpcError(ERR.PARAMS, 'role: set live only for Codex threads - a Claude Code session gets a role from its recipe (create)'); await this.notForTools(p.sessionId, 'live model / effort / mode changes (Antigravity: restart with changes)', ['antigravity']); return this.sessionsSet(p); }
      case 'sessions.restart': { const s = await this.resolve(p.sessionId); if (s.tool === 'codex') return this.codex.restart(s, p); if (s.tool === 'antigravity') return this.agy.restart(s as AgySession, p); return this.sessionsRestart(p); }
      case 'sessions.kill': { const s = await this.resolve(p.sessionId); if (s.tool === 'codex') return this.codex.kill(s); if (s.tool === 'antigravity') return this.agy.kill(s as AgySession); return this.sessionsKill(p); }
      case 'sessions.clear': { const s = await this.resolve(p.sessionId); if (s.tool === 'codex') return this.codex.clear(s); if (s.tool === 'antigravity') return this.agy.clear(s as AgySession); return this.sessionsClear(p); }
      case 'sessions.rename': return this.sessionsRename(p);
      case 'permissions.list': return this.queue.list();
      case 'permissions.respond': if (this.codex.isCodexRequest(p.id)) { if (p.model !== undefined && p.model !== null) throw new RpcError(ERR.PARAMS, ANSWER_ON_MODEL_ONLY); if (!['allow', 'deny', 'allow_always'].includes(p.decision)) throw new RpcError(ERR.PARAMS, 'decision: allow | deny | allow_always'); return this.codex.answer(p.id, p.decision, p.message, p.updatedInput, p.answers); } return this.permissionsRespond(p);
      case 'antigravity.models': return { machine: this.cfg.name, ...(await this.agy.models()) };
      case 'codex.status': return { machine: this.cfg.name, ...(await this.codex.status({ profile: p?.profile ?? null })) };
      case 'codex.limits': return { machine: this.cfg.name, at: new Date().toISOString(), ...(await this.codex.limits(p)) };
      case 'codex.models': return { machine: this.cfg.name, ...(await this.codex.models({ profile: p?.profile ?? null })) };
      case 'codex.usage': return { machine: this.cfg.name, ...this.codex.usageReport(p.days, p?.profile ?? null) };
      case 'mcp.list': return this.mcpList(p);
      case 'mcp.add': return this.mcpAdd(p);
      case 'mcp.remove': return this.mcpRemove(p);
      case 'usage.report': return this.usageReport(p);
      case 'limits.latest': return this.limitsLatest(p);
      case 'limits.readings': return this.limits.readings(p);
      case 'limits.probe': {
        if (typeof p.provider !== 'string' || !p.provider) throw new RpcError(ERR.PARAMS, 'provider: anthropic | openai | google');
        if (p.profile != null && (typeof p.profile !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(p.profile))) throw new RpcError(ERR.PARAMS, 'profile: a profile id');
        const r = await this.limits.probe(p.provider, p.profile || null);
        return r;
      }
      case 'routines.exec': return this.routinesExec(p);
      case 'inventory.get': case 'armory.status': case 'armory.preview': case 'armory.apply': case 'armory.enroll': case 'armory.unenroll':
      case 'armory.nodeFiles': case 'armory.fs.tree': case 'armory.fs.read': case 'armory.fs.write': case 'armory.fs.remove': case 'armory.git':
      case 'armory.mcp.extract': case 'armory.mcp.adopt': case 'armory.skill.remove':
      case 'armory.projectSkills.list': case 'armory.projectSkills.read': case 'armory.projectSkills.write': case 'armory.projectSkills.remove': case 'armory.projectSkills.commit': case 'armory.projectSkills.link':
      case 'armory.libraryRepo.status': case 'armory.libraryRepo.read': case 'armory.libraryRepo.prepare': case 'armory.import.fetch': case 'armory.libraryCopy.replace':
      case 'armory.projectAgents.list': case 'armory.projectAgents.read':
        return armory.call(this.armoryCtx(), method, p);
      case 'hook.event': if (c) c.hook = true; return this.onHookEvent(c, p);
      case 'hook.statusline': if (c) c.hook = true; this.onStatusline(p); return null;
      case 'ping': return { pong: true, at: new Date().toISOString() };
      case 'rpc.results': return { results: this.calls.results(Array.isArray(p.cids) ? p.cids.map(String) : []) };
      default: throw new RpcError(ERR.NO_METHOD, `unknown method ${method}`);
    }
  }

  // ---------- machine / dirs ----------

  /** `claude --version` (cached once known) */
  private async claudeVer(): Promise<string | null> {
    if (!this.claudeVersion) {
      const r = await run(this.cfg.claudePath, ['--version'], { timeout: 15000 });
      this.claudeVersion = r.stdout.trim().split(/\s/)[0] || null;
    }
    return this.claudeVersion;
  }

  async machineInfo() {
    await this.claudeVer();
    const codexOk = this.codex.installed();
    const agyOk = this.agy.installed();
    return { name: this.cfg.name, host: hostname(), platform: platform(), claudeVersion: this.claudeVersion, agentVersion: AGENT_VERSION, protocol: PROTOCOL_VERSION, features: this.codex.cfg.appServer === 'persistent' ? [...FEATURES, 'codex-independent-runtime'] : FEATURES, coordinatorDir: this.coordDir,
      tools: { claude: { installed: !!this.claudeVersion, version: this.claudeVersion }, codex: { enabled: this.codex.cfg.enabled, installed: codexOk, version: codexOk ? await this.codex.cliVersion() : null }, antigravity: { ...armory.detectTool(this.armoryCtx(), 'antigravity'), cli: { enabled: this.agy.cfg.enabled, installed: agyOk, version: agyOk ? await this.agy.version() : null } } }, roleMode: this.cfg.roleMode, rolesDir: this.cfg.rolesDir, node: process.version, pid: process.pid, uptimeSec: Math.round((Date.now() - this.startedAt) / 1000), installDir: installDir(), stateDir: stateDir(), prefix: prefixDir(), tmux: this.cfg.tmuxPath };
  }

  /** Node context for the armory methods: where Claude Code keeps its user files on this machine. */
  armoryCtx(): armory.NodeCtx {
    return { name: this.cfg.name, home: HOME, claudeDir: claudeDir(), stateDir: stateDir(), rolesDir: this.cfg.rolesDir, directories: this.cfg.directories, codexDir: this.codex.home, secretsFile: process.env.LONGHALL_SECRETS_FILE || join(configDir(), 'secrets.env') };
  }

  private readClaudeJson(): any {
    try { return JSON.parse(readFileSync(join(HOME, '.claude.json'), 'utf8')); } catch { return {}; }
  }

  dirsList() {
    const cj = this.readClaudeJson();
    const userMcp = Object.keys(cj.mcpServers || {});
    return this.cfg.directories.map(path => {
      let projectMcp: string[] = [];
      try { projectMcp = Object.keys(JSON.parse(readFileSync(join(path, '.mcp.json'), 'utf8')).mcpServers || {}); } catch {}
      const localMcp = Object.keys(cj.projects?.[path]?.mcpServers || {});
      const mcpServers = [
        ...projectMcp.map(name => ({ name, scope: 'project' })),
        ...localMcp.map(name => ({ name, scope: 'local' })),
        ...userMcp.map(name => ({ name, scope: 'user' })),
      ];
      return { path, name: basename(path), exists: existsSync(path), hasClaudeMd: existsSync(join(path, 'CLAUDE.md')) || existsSync(join(path, '.claude', 'CLAUDE.md')), mcpServers, aliases: dirAliases(path, this.cfg.dirAliases), markers: this.projects.markers(path) };
    });
  }

  // ---------- recipes ----------

  recipePath(id: string) { return join(recipesDir(), `${id}.json`); }
  /** 0.26.23: parsed recipes by file identity (inode, size, mtime): a list read and parsed every recipe file twice
   * (allRecipes, then build) - 700 files, 100-300 ms of a blocked event loop per list. A rewritten file (saveRecipe
   * renames a new one in place) or a removed one is noticed at the next read; the cached object is never handed out. */
  private recipeCache = new Map<string, { ino: number; size: number; mtimeMs: number; r: Recipe }>();
  /** 0.28.7: sessions seen on an account profile (usage records of those sessions are tagged with the profile) */
  private profileSessions = new ProfileSessionIndex(join(stateDir(), 'profile-sessions.json'));
  private cachedRecipe(id: string): Recipe | null {
    const path = this.recipePath(id);
    let st;
    try { st = statSync(path); } catch { this.recipeCache.delete(id); return null; }
    const c = this.recipeCache.get(id);
    if (c && c.ino === st.ino && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.r;
    let r: Recipe;
    try { r = JSON.parse(readFileSync(path, 'utf8')); } catch { this.recipeCache.delete(id); return null; }
    if (!r || typeof r !== 'object') { this.recipeCache.delete(id); return r ?? null; }
    this.recipeCache.set(id, { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, r });
    return r;
  }
  /** A recipe the caller may change (and save): a copy of the cached one. */
  loadRecipe(id: string): Recipe | null { const r = this.cachedRecipe(id); return r && typeof r === 'object' ? structuredClone(r) : r; }
  saveRecipe(r: Recipe) {
    mkdirSync(recipesDir(), { recursive: true });
    r.updatedAt = new Date().toISOString();
    const tmp = this.recipePath(r.sessionId!) + '.tmp';
    writeFileSync(tmp, JSON.stringify(r, null, 2));
    renameSync(tmp, this.recipePath(r.sessionId!));
  }
  /**
   * /clear in a managed session: the same process (pid) has a new sessionId in the Claude Code registry while the
   * recipe is stored under the old one. The recipe moves to the new conversation (clearedFrom), the old one gets
   * supersededBy - the session stays managed (restart, kill, changes without confirmation as before /clear). The only
   * proof is a sessionId change of the same pid between registry reads (tmux pane ids are reused after a tmux server
   * restart, so they are not enough).
   */
  private pidSid = new Map<number, string>();
  followClear(sessionId: string, prevSessionId: string | undefined) {
    if (!prevSessionId || prevSessionId === sessionId || existsSync(this.recipePath(sessionId))) return;
    const old = this.loadRecipe(prevSessionId);
    if (!old || old.supersededBy) return;
    this.saveRecipe({ ...old, sessionId, clearedFrom: prevSessionId, supersededBy: null, clearedAt: new Date().toISOString(), clearNamedAt: null });
    this.saveRecipe({ ...old, supersededBy: sessionId });
    this.log(`recipe ${prevSessionId} -> ${sessionId} (/clear in the process)`);
  }

  allRecipes(): Recipe[] {
    const out: Recipe[] = [];
    const seen = new Set<string>();
    try { for (const f of readdirSync(recipesDir())) if (f.endsWith('.json')) { const id = f.slice(0, -5); seen.add(id); const r = this.loadRecipe(id); if (r) out.push(r); } } catch {}
    for (const id of this.recipeCache.keys()) if (!seen.has(id)) this.recipeCache.delete(id); // 0.26.23: removed files
    return out;
  }

  // ---------- inventory ----------

  /** Claude Code's live-process registry: the default home and (0.24.0) every account profile's (`profile` added). */
  private readRegistry(): any[] {
    const out: any[] = [];
    const dirs: [string, string][] = [[sessionsRegistryDir(), DEFAULT_PROFILE], ...listProfiles().filter(p => !p.isDefault).map(p => [join(claudeConfigDir(p.id)!, 'sessions'), p.id] as [string, string])];
    for (const [dir, profile] of dirs) {
      try {
        for (const f of readdirSync(dir)) {
          if (!/^\d+\.json$/.test(f)) continue;
          try { out.push({ ...JSON.parse(readFileSync(join(dir, f), 'utf8')), profile }); } catch {}
        }
      } catch {}
    }
    return out;
  }

  /** 0.24.0: binaries and homes the profile login checks use. */
  private loginDeps(): LoginDeps {
    return { claudePath: onPath(this.cfg.claudePath, existsSync) || this.cfg.claudePath, codexBin: this.codex.binary().path, codexHome: this.codex.home, agyBin: agyBinary(this.cfg.limits?.agyPath) };
  }

  /**
   * 0.28.1: a Codex thread on a profile whose Codex is not signed in would start and then fail on its first turn:
   * `codex login status` (about 0.1 s) is checked first and create refused. Unknown (no answer) lets create go on.
   */
  private async requireSignedIn(tool: 'codex', profile: unknown) {
    const id = typeof profile === 'string' && profile ? profile : DEFAULT_PROFILE;
    if (!findProfile(id)) return; // the adapter refuses an unknown profile with its own message
    let l;
    try { l = await toolLogin(id, tool, this.loginDeps()); } catch { return; }
    if (l.installed && l.signedIn === false) throw await this.notSignedIn(tool, id);
  }

  /** 0.28.1: the "account not signed in" refusal with the accounts on which the tool works. */
  private async notSignedIn(tool: 'codex' | 'antigravity', profile: string | null | undefined): Promise<RpcError> {
    const id = profile || DEFAULT_PROFILE;
    const ok = (await signedInProfiles(tool, this.loginDeps()).catch(() => [])).filter(x => x.id !== id);
    this.log(`sessions.create: ${tool} is not signed in on profile ${id} - refused (signed in on: ${ok.map(x => x.id).join(', ') || 'none'})`);
    return new RpcError(ERR.STATE, notSignedInMessage(tool, id, this.cfg.name, ok), { notSignedIn: true, tool, profile: id, signedInProfiles: ok.map(x => x.id) });
  }

  /** 0.24.0: checks the profile of a new or restarted recipe and prepares its folders (links, MCP list). */
  private profileFor(r: { profile?: string | null }) {
    if (!r.profile || r.profile === DEFAULT_PROFILE) { r.profile = null; return; }
    if (!findProfile(r.profile)) throw new RpcError(ERR.PARAMS, `no account profile ${r.profile} on this machine`);
    ensureProfile(r.profile);
  }

  /** Session list: Claude Code registry (~/.claude/sessions/<pid>.json) + tmux panes + processes + hook state + recipes. */
  async listSessions(p: { all?: boolean; tools?: string[] } = {}): Promise<SessionInfo[]> {
    // tools: older servers send none (Claude Code only) or ["claude", "codex"]; 0.14.0 adds "antigravity"
    const tools = Array.isArray(p.tools) ? p.tools : null;
    const want = (t: string) => (tools ? tools.includes(t) : t === 'claude');
    const procs = await listProcessesAsync(); // 0.26.23: ps without blocking the event loop
    const panes = await tm.listPanes();
    let out: SessionInfo[] = want('claude') || !tools?.some(t => TOOLS.includes(t)) ? await this.listClaudeSessions(p, { procs, panes }) : [];
    if (want('codex')) { try { out = [...out, ...this.codex.list({ all: p.all })]; } catch (e: any) { this.log(`codex: list failed: ${e.message}`); } }
    if (want('antigravity')) { try { out = [...out, ...(await this.agy.list({ all: p.all }, panes, procs)) as any[]]; } catch (e: any) { this.log(`antigravity: list failed: ${e.message}`); } }
    // grouping directory and sub-project (cheap cached stats); Claude sessions set groupCwd themselves
    const names = new Map<string, { persona: string | null; title: string | null }>();
    for (const s of out) {
      if (s.groupCwd === undefined) s.groupCwd = s.cwd;
      // 0.16.30: persona and function of the role ("Sindri", "Builder"), resolved once per role and list
      const role = s.recipe?.role;
      if (role) {
        if (!names.has(role)) { const r = findRole(this.roleSources(), role); names.set(role, { persona: r?.persona ?? null, title: r?.title ?? null }); }
        const n = names.get(role)!;
        s.rolePersona = n.persona; s.roleTitle = n.title;
      }
      s.project = this.projects.projectOf(s.groupCwd || s.cwd, this.cfg.directories);
    }
    return out.sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''));
  }

  /** Writing methods that Codex threads (no terminal, recipe restarts or worktrees) or Antigravity sessions do not support. */
  private async notForTools(ref: string, what: string, tools: string[] = ['codex', 'antigravity']) {
    if (!ref) return;
    let s: SessionInfo | null = null;
    try { s = await this.resolve(ref); } catch { return; }
    if (s.tool && tools.includes(s.tool)) throw new RpcError(ERR.STATE, `${what}: not available for ${s.tool === 'codex' ? 'Codex threads' : 'Antigravity sessions'}`, { sessionId: s.sessionId, tool: s.tool });
  }

  /** Claude Code sessions: registry + tmux panes + processes + hook state + recipes. */
  async listClaudeSessions(p: { all?: boolean } = {}, pre?: { procs: Map<number, Proc>; panes: tm.Pane[] }): Promise<SessionInfo[]> {
    const procs = pre?.procs || listProcesses();
    const panes = pre?.panes || await tm.listPanes();
    const pidToPane = new Map<number, tm.Pane>();
    for (const pane of panes) for (const cp of claudeInTree(procs, pane.panePid)) pidToPane.set(cp.pid, pane);
    const paneById = new Map(panes.map(x => [x.paneId, x]));
    const result = new Map<string, SessionInfo>();
    const pidSeen = new Set<number>();
    /** registry status per session, for stale permission requests (0.16.16) */
    const regSeen = new Map<string, { status: string | null; at: number }>();

    const build = (sessionId: string, pid: number | null, reg: any | null, proc: Proc | undefined, own?: Recipe): SessionInfo => {
      const recipe = own || this.loadRecipe(sessionId); // 0.26.23: an ended session's recipe from allRecipes, not read again
      const hs = this.states.get(sessionId);
      const args = proc ? parseClaudeArgs(proc.args) : null;
      let pane = pid ? pidToPane.get(pid) : undefined;
      if (!pane && reg?.tmux) { const m = /%\d+$/.exec(reg.tmux); if (m) pane = paneById.get(m[0]); }
      const cwd = hs?.cwd || reg?.cwd || recipe?.cwd || pane?.path || null;
      // a new session without its first message has no file yet - return the expected path (following waits for the file)
      const transcriptPath = (hs?.transcriptPath && existsSync(hs.transcriptPath) ? hs.transcriptPath : null) || findTranscript(sessionId, cwd)
        || hs?.transcriptPath || (cwd ? join(projectsRoot(), encodeCwd(cwd), `${sessionId}.jsonl`) : null);
      let mtime: number | null = null;
      if (transcriptPath) { try { mtime = statSync(transcriptPath).mtimeMs; } catch {} }
      const ti: ReturnType<typeof tailInfo> = transcriptPath && mtime ? tailInfo(transcriptPath) : { model: null, effort: null, title: null, mode: null };
      // activity = the last conversation entry; the mtime only when the tail has none (bookkeeping lines move it alone)
      const activityAt = ti.lastAt ? Date.parse(ti.lastAt) || mtime : mtime;
      // state: hooks > Claude Code registry > transcript freshness
      let state: SessionStateName = 'unknown';
      let stateSource: SessionInfo['stateSource'] = 'none';
      const isAlive = pid ? alive(pid) : false;
      // Hook vs registry: the fresher one wins. Exceptions: a pending request in the queue = always "permission";
      // "permission" from a hook without a queued request (answered in the terminal, Escape, agent restart) is not binding.
      const pendingHere = this.queue.list().some(r => r.sessionId === sessionId);
      const regAt = Number(reg?.statusUpdatedAt || reg?.updatedAt || 0);
      if (reg) regSeen.set(sessionId, { status: reg.status ?? null, at: regAt });
      const hookAt = hs?.eventAt ? Date.parse(hs.eventAt) : 0;
      const hookUsable = hs && hs.state !== 'unknown' && (isAlive || hs.state === 'ended') && !(hs.state === 'permission' && !pendingHere);
      if (pendingHere) { state = 'permission'; stateSource = 'hook'; }
      else if (hookUsable && (!reg?.status || hookAt >= regAt)) { state = hs!.state; stateSource = 'hook'; }
      else if (reg?.status) { state = mapRegistryStatus(reg.status); stateSource = 'registry'; }
      else if (activityAt && Date.now() - activityAt < 5000) { state = 'working'; stateSource = 'transcript'; }
      else if (activityAt) { state = isAlive ? 'idle' : 'ended'; stateSource = 'transcript'; }
      if (!isAlive && pid !== null && state !== 'ended') { state = 'ended'; }
      const cleared = clearedInfo(recipe, hs, isAlive, Date.now());
      return {
        sessionId,
        name: reg?.name || recipe?.name || args?.name || ti.title || null,
        cwd,
        kind: reg?.kind === 'background' ? 'headless' : 'interactive',
        managed: !!recipe,
        tmux: pane ? { session: pane.session, window: pane.window, pane: pane.paneId } : null,
        pid: isAlive ? pid : null,
        state, stateSource,
        // model of the last main-thread API request (api-request) - the status line can be stale after plan mode;
        // after a process start (restart with a model change) the flag / recipe model applies until the first request
        model: (ti.model && !(hs?.startedAt && ti.modelAt && Date.parse(hs.startedAt) > Date.parse(ti.modelAt)) ? ti.model : null)
          || hs?.statusline?.model || hs?.model || recipe?.model || args?.model || ti.model || null,
        configuredModel: recipe?.model || args?.model || null,
        profile: recipe?.profile || reg?.profile || DEFAULT_PROFILE,
        lastEvent: hs?.lastEvent ?? null,
        eventAt: hs?.eventAt ?? null,
        effort: hs?.statusline?.effort || hs?.effort || ti.effort || recipe?.effort || args?.effort || null,
        permissionMode: hs?.permissionMode || recipe?.permissionMode || args?.permissionMode || null,
        lastActivity: activityAt ? new Date(activityAt).toISOString() : null,
        transcriptPath,
        recipe,
        claudeVersion: reg?.version || null,
        remoteControl: args?.remoteControl ?? recipe?.remoteControl ?? undefined,
        tool: 'claude',
        // grouping: the directory the process was started in (recipe, registry, pane = process cwd) before the hook /
        // transcript cwd, which follows the session around when it cds elsewhere
        groupCwd: recipe?.cwd || reg?.cwd || pane?.path || cwd,
        cleared,
        pendingSet: hs?.pendingSet ?? null,
        ...(ti.limitStop && isAlive && state !== 'working' ? { limitStop: { kind: limitStopKind(ti.limitStop.message)!, message: ti.limitStop.message, at: ti.limitStop.at, provider: 'anthropic' as const } } : {}),
        context: statuslineContext(hs, isAlive),
      };
    };

    // 1. Claude Code registry (live processes)
    for (const reg of this.readRegistry()) {
      if (!reg?.pid || !reg?.sessionId || !alive(reg.pid)) continue;
      const proc = procs.get(reg.pid);
      if (!proc || !isClaudeArgs(proc.args)) continue; // pid reused by another process
      pidSeen.add(reg.pid);
      this.followClear(reg.sessionId, this.pidSid.get(reg.pid));
      this.pidSid.set(reg.pid, reg.sessionId);
      result.set(reg.sessionId, build(reg.sessionId, reg.pid, reg, proc));
    }
    // 2. claude processes in tmux panes outside the registry (older versions)
    for (const [pid, pane] of pidToPane) {
      if (pidSeen.has(pid)) continue;
      const proc = procs.get(pid)!;
      const a = parseClaudeArgs(proc.args);
      const hs = this.states.byPid(pid);
      let sid = hs?.sessionId || a.sessionId || a.resume;
      if (!sid) sid = newestTranscript(pane.path)?.sessionId || null;
      if (!sid || result.has(sid)) continue;
      pidSeen.add(pid);
      result.set(sid, build(sid, pid, null, proc));
    }
    // 3. recipes without a live process (ended managed sessions)
    for (const r of this.allRecipes()) {
      if (!r.sessionId || result.has(r.sessionId)) continue;
      // the conversation before a /clear: the session lives on under the new sessionId (its recipe moved there), so
      // the old one is not listed as a separate ended session (0.14.2) - it stays reachable by id (resolve) and in `all`
      if (r.supersededBy && !p.all) continue;
      const age = Date.now() - Date.parse(r.updatedAt || r.createdAt || '1970');
      if (!p.all && age > 24 * 3600e3) continue;
      const info = build(r.sessionId, null, null, undefined, r);
      info.state = 'ended';
      if (r.tmux?.session) {
        const pane = panes.find(x => x.session === r.tmux!.session);
        if (pane) info.tmux = { session: pane.session, window: pane.window, pane: pane.paneId };
      }
      result.set(r.sessionId, info);
    }
    for (const s of result.values()) s.managed = !!s.recipe;
    this.profileSessions.note(result.values());
    // plan-limit probes (hidden lh-probe-* sessions in the Longhall probe dir) are not user sessions
    const probeRoot = join(stateDir(), 'probe') + '/';
    for (const [sid, s] of result) if (s.tmux?.session.startsWith(PROBE_PREFIX) || (s.cwd && (s.cwd + '/').startsWith(probeRoot))) result.delete(sid);
    // 0.23.35: the registry says the turn ended and a shell still runs; the footer below gives the exact count
    for (const x of result.values()) if (x.pid && x.state !== 'ended' && regSeen.get(x.sessionId)?.status === 'shell') x.background = [bareTask('shell')];
    // TUI screen of live tmux sessions: open dialog and input draft (read-only, at most one capture per 1.5 s)
    await Promise.all([...result.values()].map(async s => {
      if (!s.tmux || !s.pid || s.state === 'ended') return;
      const sc = await this.screenOf(s.tmux.pane);
      if (!sc) return;
      // 0.16.16: a permission request answered in the terminal (or by the auto-mode classifier) leaves its hook
      // waiting - Claude Code does not stop it - and the session showed "permission" while it worked. No dialog on the
      // screen and the session moved on (registry status, a new transcript entry) = the request is gone.
      if (s.state === 'permission' && !sc.dialog) {
        const reg = regSeen.get(s.sessionId);
        const act = s.lastActivity ? Date.parse(s.lastActivity) : null;
        const gone = this.queue.list().filter(r => r.sessionId === s.sessionId && requestGone(r.createdAt, Date.now(), reg?.status ?? null, reg?.at ?? 0, act));
        for (const r of gone) { this.queue.cancel(r.id, 'answered-elsewhere'); this.log(`permission: ${s.sessionId.slice(0, 8)} request ${r.id} gone from the terminal - dropped`); }
        if (gone.length && !this.queue.list().some(r => r.sessionId === s.sessionId)) {
          s.state = reg?.status ? mapRegistryStatus(reg.status) : 'working';
          if (s.state === 'unknown' || s.state === 'permission') s.state = 'working';
          s.stateSource = reg?.status ? 'registry' : 'transcript';
          this.setState(s.sessionId, { state: s.state }, 'permission-gone');
        }
      }
      // 0.26.21: the dialog just answered from the panel/phone still sits on the (cached) screen for a moment: not a new one
      const dialog = this.answeredDialog(s.sessionId, sc.dialog) ? null : sc.dialog;
      s.dialog = dialog;
      s.draft = sc.input.present ? sc.input.draft : null;
      s.expiredRequest = dialog ? this.queue.expiredForDialog(s.sessionId, dialog) : null;
      s.dialogLead = dialog ? this.dialogLeadFor(s.sessionId, s.tmux.pane, dialog) : (this.dialogLeads.delete(s.sessionId), null);
      if (sc.background?.length) s.background = sc.background;
      if (sc.diffPanel) this.closeDiffPanel(s, sc);
    }));
    return [...result.values()].sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''));
  }

  /**
   * 0.16.20: closes Claude Code's diff panel in a session that opened it (a session started before the agent set
   * diffSidebarOpen: false, or someone ran /diff): "/diff" toggles it. Only when nothing can be hit by the keys - the
   * session is idle, the input box is on the screen and empty, no dialog, nobody is attached to the tmux session - and
   * at most once per 3 minutes per session; Claude Code then also stores diffSidebarOpen: false. Not a message to
   * Claude: /diff is a local command of the TUI, no turn starts.
   */
  private diffClosedAt = new Map<string, number>();
  private closeDiffPanel(s: SessionInfo, sc: ScreenState) {
    if (!s.tmux || (s.state !== 'idle' && s.state !== 'waiting') || sc.dialog || !sc.input.present || (sc.input.draft || '').trim()) return;
    if ((this.cfg.claudePrefs ?? DEFAULT_CLAUDE_PREFS).diffSidebarOpen !== false) return;
    const last = this.diffClosedAt.get(s.sessionId) || 0;
    if (Date.now() - last < 3 * 60e3) return;
    this.diffClosedAt.set(s.sessionId, Date.now());
    const pane = s.tmux.pane;
    void (async () => {
      const g = await tm.paneGeometry(pane);
      if (!g || g.attached > 0) return;
      const now = await this.screenOf(pane, true);
      if (!now?.diffPanel || now.dialog || !now.input.present || (now.input.draft || '').trim()) return;
      await tm.sendLiteral(pane, '/diff');
      await sleep(400);
      const typed = await this.screenOf(pane, true);
      // the box must hold exactly "/diff" (a menu of commands may show below it): anything else - clear it, do nothing
      if ((typed?.input.draft || '').trim() !== '/diff') { await tm.sendKeys(pane, 'C-u'); this.log(`diff panel: ${s.sessionId.slice(0, 8)} input did not show /diff - left alone`); return; }
      await tm.sendKeys(pane, 'Enter');
      this.log(`diff panel: closed in ${s.sessionId.slice(0, 8)} (${s.name || s.tmux!.session})`);
    })().catch(() => {});
  }

  /**
   * One full session list shared by the calls of the last LIST_SHARE_MS (0.16.14). Opening a session in the panel sends
   * get, history, usage, dialog, subscribe and list at once; each resolve built the whole inventory (every recipe,
   * transcript tail and pane screen) on its own - 6 inventories in a row, seconds of a blocked event loop.
   */
  private sharedLists = new Map<string, { at: number; p: Promise<SessionInfo[]>; list?: SessionInfo[] }>();
  listShared(p: { all?: boolean; tools?: string[] } = {}): Promise<SessionInfo[]> {
    const key = JSON.stringify([!!p.all, p.tools ?? null]);
    const hit = this.sharedLists.get(key);
    if (hit && Date.now() - hit.at < LIST_SHARE_MS) return hit.p;
    const entry: { at: number; p: Promise<SessionInfo[]>; list?: SessionInfo[] } = { at: Date.now(), p: this.listSessions(p) };
    this.sharedLists.set(key, entry);
    // a failed list is not shared; the age counts from when the list was ready, not when it was asked for
    entry.p.then(list => { entry.at = Date.now(); entry.list = list; }, () => { if (this.sharedLists.get(key) === entry) this.sharedLists.delete(key); });
    return entry.p;
  }

  /**
   * 0.26.23: a read-only call's session by its exact sessionId from any shared list ready within maxAgeMs - the hub's
   * 3-second poll (tools key) included, which resolve's all:true list never reused, so every history / usage read
   * older than LIST_SHARE_MS built the whole inventory (every recipe ever) again. A list of any other key holds the
   * same per-session data; only the exact id is taken from it (a name or prefix may match differently in a shorter
   * list). Not found: resolve as before. Every write drops the shared lists (READ_ONLY_RPC), so none outlives one.
   */
  async resolveRead(ref: string, maxAgeMs = LIST_SHARE_MS): Promise<SessionInfo> {
    const now = Date.now();
    const ready = [...this.sharedLists.values()].filter(e => e.list && now - e.at < maxAgeMs).sort((a, b) => b.at - a.at);
    for (const e of ready) { const hit = e.list!.find(s => s.sessionId === ref); if (hit) return { ...hit }; }
    return this.resolve(ref);
  }

  /** Session by full sessionId, prefix (>= 6 chars), tmux session name or display name. */
  async resolve(ref: string, fresh = false): Promise<SessionInfo> {
    if (!ref || typeof ref !== 'string') throw new RpcError(ERR.PARAMS, 'sessionId required');
    if (!fresh) {
      // the shared list first; a ref it does not know (a session started or /cleared a moment ago) gets a fresh list
      try { return await this.resolveIn(ref, await this.listShared({ all: true })); }
      catch (e: any) { if (!(e instanceof RpcError && e.code === ERR.NOT_FOUND)) throw e; }
    }
    return this.resolveIn(ref, await this.listSessions({ all: true }));
  }

  private async resolveIn(ref: string, list: SessionInfo[]): Promise<SessionInfo> {
    const exact = list.find(s => s.sessionId === ref);
    if (exact) return { ...exact }; // a copy: the list may be shared with other calls
    const live = (arr: SessionInfo[]) => arr.length > 1 ? arr.filter(s => s.state !== 'ended') : arr;
    for (const pred of [
      (s: SessionInfo) => s.tmux?.session === ref || s.recipe?.tmux?.session === ref,
      (s: SessionInfo) => s.name === ref,
      (s: SessionInfo) => ref.length >= 6 && s.sessionId.startsWith(ref),
    ]) {
      const m = live(list.filter(pred));
      if (m.length === 1) return { ...m[0] };
      if (m.length > 1) throw new RpcError(ERR.PARAMS, `ambiguous: ${ref} matches ${m.map(s => s.sessionId).join(', ')}`);
    }
    // Codex threads (0.11.0): exact id (also older than the list window), then name / prefix among listed threads
    const cx = this.codex.get(ref);
    if (cx) return cx;
    // Antigravity sessions (0.14.0): Longhall id, conversation id, tmux session name
    const ag = await this.agy.get(ref).catch(() => null);
    if (ag) return ag as any;
    if (this.codex.cfg.enabled) {
      let listed: SessionInfo[] = [];
      try { listed = this.codex.list({}); } catch {}
      for (const pred of [(s: SessionInfo) => s.name === ref, (s: SessionInfo) => ref.length >= 6 && s.sessionId.startsWith(ref)]) {
        const m = listed.filter(pred);
        if (m.length === 1) return m[0];
        if (m.length > 1) throw new RpcError(ERR.PARAMS, `ambiguous: ${ref} matches ${m.map(s => s.sessionId).join(', ')}`);
      }
    }
    // session known only from its file (e.g. ended, no recipe)
    if (/^[0-9a-f-]{36}$/.test(ref)) {
      const t = findTranscript(ref);
      if (t) return { sessionId: ref, name: null, cwd: null, kind: 'interactive', managed: false, tmux: null, pid: null, state: 'ended', stateSource: 'transcript', model: null, effort: null, permissionMode: null, lastActivity: null, transcriptPath: t, recipe: null };
    }
    throw new RpcError(ERR.NOT_FOUND, `unknown session ${ref}`);
  }

  // ---------- conversation ----------

  async subscribe(c: Client, ref: string, fromLine?: number) {
    const s = await this.resolveRead(ref, READ_SHARE_MS); // 0.26.23: needs only the transcript path
    if (!s.transcriptPath && s.tool !== 'antigravity') throw new RpcError(ERR.NOT_FOUND, 'no transcript file');
    let fl = this.followers.get(s.sessionId);
    if (!fl) {
      const subs = new Set<Client>();
      const emit = (e: any) => {
        const msg = notification('transcript.entry', { sessionId: s.sessionId, line: e.line, entry: e });
        for (const sc of subs) this.send(sc, msg);
      };
      const f = s.tool === 'codex' ? this.codex.follower(s, emit, fromLine) : s.tool === 'antigravity' ? this.agy.follower(s as AgySession, emit, fromLine) : new TranscriptFollower(s.transcriptPath!, emit, fromLine);
      fl = { f, subs };
      this.followers.set(s.sessionId, fl);
      f.start();
    }
    fl.subs.add(c);
    c.subs.add(s.sessionId);
    return { sessionId: s.sessionId, transcriptPath: s.transcriptPath };
  }

  unsubscribe(c: Client, sid: string) {
    c.subs.delete(sid);
    const fl = this.followers.get(sid);
    if (!fl) return;
    fl.subs.delete(c);
    if (!fl.subs.size) { fl.f.stop(); this.followers.delete(sid); }
  }

  /** Pane capture (with SGR) and its parse; a result from the last 1.5 s is reused (lists poll every 3 s). */
  screenOf(pane: string, fresh = false): Promise<ScreenState | null> {
    const c = this.screens.get(pane);
    if (!fresh && c && Date.now() - c.at < 1500) return c.p;
    const p = tm.captureEsc(pane, 60).then(t => parseScreen(t), () => null);
    this.screens.set(pane, { at: Date.now(), p });
    if (this.screens.size > 200) for (const k of [...this.screens.keys()].slice(0, 100)) this.screens.delete(k);
    return p;
  }

  private requirePane(s: SessionInfo): string {
    if (!s.tmux) throw new RpcError(ERR.STATE, `session ${s.sessionId} does not run in tmux (read-only)`);
    if (s.state === 'ended' || !s.pid) throw new RpcError(ERR.STATE, `session ${s.sessionId} has no running claude process`);
    return s.tmux.pane;
  }

  /** "Dialog open" error with the dialog text and options (the panel shows a banner with buttons). */
  private dialogError(s: SessionInfo, d: ParsedDialog): RpcError {
    const opts = d.options.map(o => `${o.key}. ${o.label}`).join(' | ');
    return new RpcError(ERR.DIALOG_OPEN, `The session terminal has an open ${DIALOG_LABEL[d.kind] || 'dialog'}${d.question ? `: "${d.question}"` : ''}${opts ? ` (${opts})` : ''}. The message was not sent - pasting it with Enter would pick an option. Answer the dialog in the panel or in the terminal.`, { sessionId: s.sessionId, dialog: d, state: s.state });
  }

  /**
   * Prepares the input box before pasting: pane capture, refusal when a dialog is open (DIALOG_OPEN), a draft in
   * the box (e.g. an interrupted prompt restored after Escape) is saved and cleared (Ctrl+K / Ctrl+U until the box
   * is empty, checked after each step). Returns the saved draft or null.
   */
  private async prepareInput(s: SessionInfo, pane: string): Promise<{ draft: string | null }> {
    const sc = await this.screenOf(pane, true);
    if (!sc) throw new RpcError(ERR.INPUT, 'could not read the session screen (tmux capture-pane)');
    if (sc.dialog) throw this.dialogError(s, sc.dialog);
    if (!sc.input.present) throw new RpcError(ERR.INPUT, 'No Claude Code input box on the session screen (e.g. still starting, another window open or the TUI layout changed) - the message was not sent.', { sessionId: s.sessionId });
    const draft = sc.input.draft;
    let shell = !!sc.input.shell;
    if (draft) {
      // Ctrl+K deletes to the end of the line (or joins the next one), Ctrl+U to the start (or joins the previous one) -
      // repeated, they clear a multi-line draft regardless of the cursor position. Not Ctrl+C: twice on an empty box exits.
      const max = Math.min(80, sc.input.lines * 3 + 6);
      let cleared = false;
      for (let i = 0; i < max && !cleared; i++) {
        await tm.sendKeys(pane, 'C-k');
        await tm.sendKeys(pane, 'C-u');
        await sleep(120);
        const now = await this.screenOf(pane, true);
        if (now?.dialog) throw this.dialogError(s, now.dialog);
        if (now?.input.present && !now.input.draft) { cleared = true; shell = !!now.input.shell; }
      }
      if (!cleared) throw new RpcError(ERR.INPUT, 'Could not clear the draft in the input box - the message was not sent, so it is not glued to the draft.', { sessionId: s.sessionId, draft });
    }
    // an empty box still in shell mode ("!" prompt, 0.15.2): Backspace leaves it - otherwise the next message would
    // run as a shell command (a message that itself starts with "!" enters shell mode again when pasted)
    for (let i = 0; shell && i < 3; i++) {
      await tm.sendKeys(pane, 'BSpace');
      await sleep(150);
      const now = await this.screenOf(pane, true);
      if (now?.dialog) throw this.dialogError(s, now.dialog);
      if (now?.input.present && !now.input.shell) shell = false;
    }
    if (shell) throw new RpcError(ERR.INPUT, 'The input box stays in shell mode ("!") - the message was not sent.', { sessionId: s.sessionId, draft });
    return { draft };
  }

  /** Clears the terminal input box (0.14.2: the panel's × on "draft in terminal"); returns the removed draft. */
  async sessionsClearDraft(p: { sessionId: string }) {
    const s = await this.resolve(p.sessionId);
    if (s.tool && s.tool !== 'claude') throw new RpcError(ERR.STATE, 'clearing the input box: Claude Code sessions only');
    const pane = this.requirePane(s);
    const { draft } = await this.prepareInput(s, pane);
    return { ok: true, sessionId: s.sessionId, draft };
  }

  async sessionsSend(p: { sessionId: string; text: string; force?: boolean; submit?: boolean }) {
    if (typeof p.text !== 'string' || !p.text.length) throw new RpcError(ERR.PARAMS, 'text required');
    const s0 = await this.resolve(p.sessionId);
    // 0.15.3: a message waits for a queued live change that is being applied, and an idle session first gets its
    // queued changes (so the next prompt already runs with them); mid-turn messages go to Claude Code's own queue
    return this.withSessionLock(s0.sessionId, async () => {
      const ps = this.states.get(s0.sessionId)?.pendingSet;
      let applied: any = null;
      if (ps && Object.keys(ps.changes).length && s0.state !== 'working' && s0.state !== 'permission') {
        applied = await this.applyPendingNow(s0.sessionId).catch((e: any) => ({ applied: false, error: String(e?.message || e) }));
      }
      const res = await this.sessionsSendNow(applied?.applied ? { ...p, sessionId: s0.sessionId } : p, applied?.applied ? null : s0);
      return applied ? { ...res, pendingApplied: applied } : res;
    });
  }

  private async sessionsSendNow(p: { sessionId: string; text: string; force?: boolean; submit?: boolean }, known: SessionInfo | null) {
    const s = known || await this.resolve(p.sessionId);
    const pane = this.requirePane(s);
    // a TUI dialog always blocks (also with force and regardless of the hook state): Enter would answer it
    const sc0 = await this.screenOf(pane, true);
    if (sc0?.dialog) throw this.dialogError(s, sc0.dialog);
    if (!p.force && (s.state === 'working' || s.state === 'permission')) {
      throw new RpcError(ERR.STATE, `session is ${s.state} - not injecting mid-turn (use force)`, { state: s.state });
    }
    const { draft } = await this.prepareInput(s, pane);
    const t0 = Date.now();
    const wasIdle = s.state !== 'working' && s.state !== 'permission';
    const settle = IMAGE_PATH.test(p.text) ? 1500 : 250;
    // 0.15.8: an incomplete paste must not be submitted - clear the box and refuse (the panel gives the text back)
    const incomplete = async (when: string, box: string | null | undefined): Promise<never> => {
      this.log(`send: ${when} the input box holds an incomplete text (${s.sessionId.slice(0, 8)}; sent ${p.text.length} chars, box ${box?.length ?? 0}: ${JSON.stringify((box || '').slice(-60))}) - cleared, not sent`);
      await this.prepareInput(s, pane).catch(() => {});
      throw new RpcError(ERR.INPUT, `The text in the terminal input box was incomplete ${when} - the message was not sent and the box was cleared.`, { sessionId: s.sessionId });
    };
    await tm.pasteText(pane, p.text);
    if (p.submit !== false) {
      // Claude Code 2.1.31x checks a pasted image path (reads the file) for a moment and drops an Enter that comes
      // meanwhile - the message stayed in the input box, idle or mid-turn (3.11.2026); 1.5 s was enough in tests
      await sleep(settle);
      // second capture right before Enter: a dialog that appeared meanwhile (e.g. a permission request mid-turn)
      // must not receive the Enter
      const sc = await this.screenOf(pane, true);
      if (sc?.dialog) throw this.dialogError(s, sc.dialog);
      if (sc && !sc.input.present) throw new RpcError(ERR.INPUT, 'no input box after pasting - Enter was not sent', { sessionId: s.sessionId });
      // 0.15.8 (fixed the same day): no completeness check before the Enter - in a long session the screen shows a
      // pasted text up to seconds later than Claude Code takes it, and the Enter is handled after the whole paste
      // anyway (input order); checking the screen here refused correct messages
      await tm.sendKeys(pane, 'Enter');
      // verification (0.15.8): submitted = the UserPromptSubmit hook since the paste (an idle session), or the box empty
      // (or replaced by a dialog) on two readings in a row - one empty reading is not enough: the box once looked empty
      // and got the text back a moment later. Text still there = the Enter was dropped - press it again, at most twice
      // (an Enter on an empty box does nothing, so no double send); text back incomplete = cleared and refused.
      // A text in the box is judged only when it is stable (the same on two readings in a row - the screen lags behind
      // the input in long sessions): complete -> Enter again, incomplete -> cleared and refused.
      let submitted = false;
      let empty = 0;
      let enters = 1;
      let prev: string | null = null;
      let same = 0;
      // 0.18.23: an idle session with Longhall hooks proves a prompt by UserPromptSubmit - an empty box is not enough.
      // Seen with a 500k context and a screenshot path (19.11.2026): the box looked empty for a moment after the Enter, the
      // send counted as done, then Claude Code put the text back and it stayed there for minutes. Such a send waits up
      // to 12 s for the hook and presses Enter again when the text comes back; slash commands (/clear, /rename) fire no
      // hook and keep the empty-box rule.
      const slash = p.text.trimStart().startsWith('/');
      const hooked = wasIdle && !slash && !!this.states.get(s.sessionId)?.eventAt;
      const proven = () => {
        const hs = this.states.get(s.sessionId);
        return !!(wasIdle && hs?.eventAt && Date.parse(hs.eventAt) >= t0 && (hs.state === 'working' || hs.lastEvent === 'UserPromptSubmit'));
      };
      // 0.16.1: readings every 300 ms (a rename took ~4 s with 700 ms), up to 6 s (12 s waiting for the hook)
      for (let i = 0; i < (hooked ? this.sendHookReadings : 20) && !submitted; i++) {
        await sleep(300);
        if (proven()) { submitted = true; break; }
        const now = await this.screenOf(pane, true);
        if (!now || now.dialog || !now.input.present || !now.input.draft) { prev = null; same = 0; if (++empty >= 2 && !hooked) submitted = true; continue; }
        empty = 0;
        const d = now.input.draft;
        if (d !== prev) { prev = d; same = 1; continue; }
        same++;
        // complete text still there: Enter again after 2 equal readings; incomplete: refuse only after 3 (rendering lag)
        if (!pasteComplete(p.text, d)) { if (same >= 3) await incomplete('after the Enter', d); continue; }
        // 0.23.12: a slash command may open a menu (/mcp, /model, /config). On a loaded machine the screen showed the
        // command in the box for over a second after the Enter was taken; the second and third Enter then landed in
        // the menu that had opened meanwhile and picked its first row. A slash command gets one more Enter at most,
        // and only after the text stood unchanged for 3 s (10 readings).
        if (slash && (same < 10 || enters >= 2)) continue;
        prev = null; same = 0;
        if (enters < 3) { this.log(`send: text still in the input box after Enter (${s.sessionId.slice(0, 8)}) - Enter again`); await tm.sendKeys(pane, 'Enter'); enters++; }
      }
      // no hook in 12 s but the box stayed empty (a lost hook, a slow machine): counted as sent as before, and the box is
      // watched for 30 s more - text back in an idle session gets one more Enter
      if (!submitted && hooked && empty >= 2) {
        submitted = true;
        this.log(`send: no UserPromptSubmit within 12 s, the input box is empty (${s.sessionId.slice(0, 8)}) - counted as sent, box watched`);
        void this.watchUnsent(s.sessionId, pane, p.text, t0, proven, this.unsentWatchMs);
      }
      if (!submitted) throw new RpcError(ERR.INPUT, 'The message stayed in the terminal input box (Enter not accepted) - it was not sent.', { sessionId: s.sessionId });
    }
    return { ok: true, sessionId: s.sessionId, pane, draft };
  }

  /**
   * 0.18.23: after a send counted by an empty box only (no UserPromptSubmit hook), the box is read every second for
   * 30 s. The same complete text back on two readings in a row, no dialog and no prompt since the send = Claude Code
   * gave the message back: one more Enter. A dialog, a new prompt or a different text ends the watch.
   */
  async watchUnsent(sessionId: string, pane: string, text: string, t0: number, proven: () => boolean, ms = 30_000, every = 1000) {
    let seen = 0;
    for (const end = Date.now() + ms; Date.now() < end;) {
      await sleep(every);
      if (proven()) return false;
      const sc = await this.screenOf(pane, true).catch(() => null);
      if (!sc || sc.dialog) return false;
      const d = sc.input.present ? sc.input.draft : null;
      if (!d) { seen = 0; continue; }
      if (!pasteComplete(text, d)) return false;
      if (++seen < 2) continue;
      const hs = this.states.get(sessionId);
      if (hs?.state === 'working' || hs?.state === 'permission' || (hs?.eventAt && Date.parse(hs.eventAt) >= t0 && hs.lastEvent === 'UserPromptSubmit')) return false;
      this.log(`send: the message came back to the input box after it was counted as sent (${sessionId.slice(0, 8)}) - Enter again`);
      await tm.sendKeys(pane, 'Enter');
      return true;
    }
    return false;
  }

  /** TUI dialog open in the session (read-only). */
  async sessionsDialog(p: { sessionId: string }) {
    const s = await this.resolveRead(p.sessionId); // 0.26.23: 1 s as before, any list key; the screen is read fresh
    if (!s.tmux || !s.pid) return { sessionId: s.sessionId, dialog: null, draft: null, expiredRequest: null, readOnly: true };
    const sc = await this.screenOf(s.tmux.pane, true);
    // 0.26.21: as in the session list, the dialog just answered (Claude Code closes it a moment later) is not shown again
    const dialog = sc?.dialog && !this.answeredDialog(s.sessionId, sc.dialog) ? sc.dialog : null;
    return { sessionId: s.sessionId, dialog, draft: sc?.input.present ? sc.input.draft : null, expiredRequest: dialog ? this.queue.expiredForDialog(s.sessionId, dialog) : null };
  }

  /**
   * Answers a TUI dialog with a single option key. Requires the dialog fingerprint (dialogId) the user saw - refused
   * when another dialog is on screen or the option needs text. Never from a service token (guard in the server).
   */
  async sessionsAnswerDialog(p: { sessionId: string; dialogId: string; key?: string; keys?: string[]; text?: string; submit?: boolean }) {
    const s = await this.resolve(p.sessionId);
    const pane = this.requirePane(s);
    const typing = p.text !== undefined;
    const nav = p.keys !== undefined;
    if (typing) {
      // 0.16.23: text for a field of a settings screen (/permissions: a rule, a directory, the search box)
      if (nav || p.key !== undefined) throw new RpcError(ERR.PARAMS, 'text goes alone (no key or keys)');
      if (typeof p.text !== 'string' || !p.text.trim() || p.text.length > 1000 || /[\x00-\x1f\x7f]/.test(p.text)) throw new RpcError(ERR.PARAMS, 'text: 1-1000 characters on one line');
    } else if (nav) {
      // navigation keys (↑/↓/←/→, Enter, Esc, Tab, Space) for dialogs without numbered options (settings, pickers)
      // 0.16.28: or a single lowercase letter - only one the screen's footer names (checked below: "s" in /model)
      if (!Array.isArray(p.keys) || !p.keys.length || p.keys.length > 20 || !p.keys.every(k => (NAV_KEYS as readonly string[]).includes(k) || /^[a-z]$/.test(k)))
        throw new RpcError(ERR.PARAMS, `keys: 1-20 of ${NAV_KEYS.join(', ')}`);
    } else if (typeof p.key !== 'string' || !/^\d{1,2}$/.test(p.key)) throw new RpcError(ERR.PARAMS, 'key: option number (or keys: navigation keys)');
    const sc = await this.screenOf(pane, true);
    const d = sc?.dialog;
    if (!d) throw new RpcError(ERR.STATE, 'the terminal no longer has an open dialog', { sessionId: s.sessionId });
    if (!p.dialogId || d.id !== p.dialogId) throw new RpcError(ERR.STATE, 'the terminal dialog changed since it was shown - refresh and pick again', { sessionId: s.sessionId, dialog: d });
    // 0.16.23: only a settings screen with a text field takes typed text - never a permission request, a question or a
    // plan, and not "Recently blocked" (its letters are commands: r = retry a blocked command)
    if (typing && (d.kind !== 'settings' || !d.input || d.tabs?.find(t => t.selected)?.label === 'Recently blocked'))
      throw new RpcError(ERR.PARAMS, 'this terminal screen has no text field the panel may type into', { dialog: d });
    // 0.16.23: a settings screen is moved around with keys; its numbered rows are never picked with a digit
    if (nav && p.keys!.some(k => /^[a-z]$/.test(k) && !d.keys.some(x => x.key === k))) throw new RpcError(ERR.PARAMS, 'a letter key goes only to a screen whose footer names it', { dialog: d });
    if (!nav && !typing && d.kind === 'settings') throw new RpcError(ERR.PARAMS, 'a settings screen takes navigation keys, not an option number', { dialog: d });
    if (nav || typing) {
      const keys = typing ? (p.submit ? ['Enter'] : []) : p.keys!;
      // the /permissions search box gets the focus with "/" (typed letters do nothing in the tabs or the list)
      if (typing && d.input?.kind === 'search' && !d.input.focused) { await tm.sendLiteral(pane, '/'); await sleep(150); }
      if (typing) await tm.sendLiteral(pane, p.text!);
      for (const [i, k] of keys.entries()) { if (i || typing) await sleep(typing ? 150 : 60); await tm.sendKeys(pane, k); }
      // the new screen goes back to the panel right away (the next poll is up to 3 s away)
      let now: ScreenState | null | undefined = null;
      for (let i = 0; i < 6; i++) { await sleep(150); now = await this.screenOf(pane, true); if (!now?.dialog || now.dialog.id !== d.id) break; }
      const closed = !now?.dialog || now.dialog.baseId !== d.baseId;
      if (closed) this.queue.clearExpired(s.sessionId);
      return { ok: true, sessionId: s.sessionId, keys, dialogKind: d.kind, closed, dialog: now?.dialog ?? null };
    }
    const opt = d.options.find(o => o.key === p.key);
    if (!opt) throw new RpcError(ERR.PARAMS, `the dialog has no option ${p.key}`, { dialog: d });
    if (opt.needsText) throw new RpcError(ERR.PARAMS, `option "${opt.label}" needs typed text - answer in the terminal`, { dialog: d });
    await tm.sendKeys(pane, p.key!);
    // verification: the dialog with this fingerprint disappears (some dialogs move on to the next question)
    let gone = false;
    let entered = false;
    if (d.kind !== 'question') {
      for (let i = 0; i < 12 && !gone; i++) { await sleep(250); const now = await this.screenOf(pane, true); gone = !now?.dialog || now.dialog.id !== d.id; }
    } else {
      // 0.23.11: a question whose options have previews is drawn side by side, and there the option number only
      // moves the cursor - "Enter to select" confirms it (Claude Code 2.1.332). An ordinary question closes at once.
      // When the same question still stands 1.5 s later with the cursor on the picked option, Enter is sent; the
      // screen is read right before it, so the Enter never lands on another dialog or in the input box.
      const same = (sc: ScreenState | null | undefined) => !!sc?.dialog && sc.dialog.baseId === d.baseId;
      let now: ScreenState | null | undefined = null;
      for (let i = 0; i < 6 && !gone; i++) { await sleep(250); now = await this.screenOf(pane, true); gone = !same(now); }
      if (!gone && /Enter to select/i.test(now?.dialog?.footer || '') && now!.dialog!.options.find(o => o.key === p.key)?.selected) {
        await tm.sendKeys(pane, 'Enter');
        entered = true;
        for (let i = 0; i < 12 && !gone; i++) { await sleep(250); now = await this.screenOf(pane, true); gone = !same(now); }
      }
    }
    if (gone) this.queue.clearExpired(s.sessionId);
    return { ok: true, sessionId: s.sessionId, key: p.key, label: opt.label, dialogKind: d.kind, closed: gone, entered };
  }

  /** Folders a file preview may read from for this session (files.mts). */
  private fileRoots(s: { cwd?: string | null }): FileRoots { return { home: HOME, cwd: s.cwd || null, uploads: join(stateDir(), 'uploads') }; }

  /**
   * An image pasted in the panel (0.14.1): saved under <stateDir>/uploads on this machine (0600, removed after 7 days);
   * the panel puts the path into the message and Claude reads the file (a pasted image path is read as an image).
   */
  async sessionsUpload(p: { sessionId: string; mediaType: string; data: string }) {
    const s = await this.resolve(p.sessionId);
    if (s.tool === 'codex' && (!s.managed || !s.writable || s.recipe?.adopted)) throw new RpcError(ERR.STATE, 'Only writable Longhall Codex threads accept uploads');
    const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
    const ext = EXT[p?.mediaType];
    if (!ext) throw new RpcError(ERR.PARAMS, `mediaType: ${Object.keys(EXT).join(', ')}`);
    if (typeof p.data !== 'string' || !p.data.length) throw new RpcError(ERR.PARAMS, 'data: base64');
    const buf = Buffer.from(p.data, 'base64');
    if (!buf.length || buf.length > 12 << 20) throw new RpcError(ERR.PARAMS, 'image empty or larger than 12 MB');
    const dir = join(stateDir(), 'uploads');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const now = Date.now();
    for (const f of readdirSync(dir)) { try { const fp = join(dir, f); if (now - statSync(fp).mtimeMs > 7 * 864e5) unlinkSync(fp); } catch {} }
    const path = join(dir, `${new Date(now).toISOString().replace(/[:.]/g, '-')}-${s.sessionId.slice(0, 8)}-${randomUUID().slice(0, 6)}.${ext}`);
    writeFileSync(path, buf, { mode: 0o600 });
    if (s.tool === 'codex') writeFileSync(`${path}.json`, JSON.stringify({ sessionId: s.sessionId }), { mode: 0o600 });
    return { ok: true, sessionId: s.sessionId, path, bytes: buf.length };
  }

  /**
   * 0.27.4: stops the background shells, tasks and agents of an idle Claude Code session through its own task list and
   * agent selector (bgstop.mts). Only between turns: a running turn or an open dialog is refused, so no key ever lands
   * in a dialog or the conversation.
   */
  async sessionsStopBackground(p: { sessionId: string; confirm?: boolean }) {
    const s = await this.resolve(p.sessionId);
    if (s.tool && s.tool !== 'claude') throw new RpcError(ERR.STATE, 'stopping background work is available for Claude Code sessions');
    const pane = this.requirePane(s);
    if (!s.recipe && !p.confirm) throw new RpcError(ERR.NEEDS_CONFIRM, 'unmanaged session - stopping background work requires confirm (a user decision)');
    if (s.state === 'working' || s.state === 'permission') throw new RpcError(ERR.STATE, `session is ${s.state} - stop the turn first (Stop), then the background work`, { state: s.state });
    const tty = {
      capture: () => tm.capture(pane, 60),
      captureEsc: () => tm.captureEsc(pane, 60),
      keys: async (...k: string[]) => { await tm.sendKeys(pane, ...k); },
    };
    const r = await stopBackground(tty, { now: Date.now, sleep: async (ms: number) => { await sleep(ms); } });
    this.log(`stop-background ${s.sessionId.slice(0, 8)}: stopped ${r.stopped.length}${r.error ? ` (${r.error})` : ''}`);
    return { ok: !r.error, sessionId: s.sessionId, ...r };
  }

  async sessionsInterrupt(p: { sessionId: string }) {
    const s = await this.resolve(p.sessionId);
    const pane = this.requirePane(s);
    await tm.sendKeys(pane, 'Escape');
    // Escape ends the turn without a Stop hook: set the hook state to "idle" so the panel allows typing right away
    // (the Claude Code registry can lag); further work arrives via the UserPromptSubmit hook anyway
    if (s.recipe && (s.state === 'working' || s.state === 'permission')) { await sleep(400); this.setState(s.sessionId, { state: 'idle' }, 'interrupt'); }
    return { ok: true, sessionId: s.sessionId };
  }

  /**
   * /clear from the panel (0.14.0): only when idle, through the send path (dialog check, draft saved and cleared,
   * input box checked before Enter). Waits for the new conversation of the same process (the registry sessionId
   * changes) and moves the recipe to it right away, so the panel can follow and ask for a new name.
   */
  async sessionsClear(p: { sessionId: string }) {
    const s = await this.resolve(p.sessionId);
    this.requirePane(s);
    if (s.state === 'working' || s.state === 'permission') throw new RpcError(ERR.STATE, `session is ${s.state} - /clear only when idle`, { state: s.state });
    const res = await this.sessionsSend({ sessionId: s.sessionId, text: '/clear' });
    let newSessionId: string | null = null;
    for (let i = 0; i < 30 && !newSessionId && s.pid; i++) {
      await sleep(500);
      const reg = this.readRegistry().find(r => r.pid === s.pid);
      if (reg?.sessionId && reg.sessionId !== s.sessionId) newSessionId = reg.sessionId;
    }
    if (newSessionId && s.pid) {
      this.followClear(newSessionId, s.sessionId);
      this.pidSid.set(s.pid, newSessionId);
      // without a recipe (unmanaged) or hooks: remember the clear so the panel still asks for a name
      if (!this.loadRecipe(newSessionId)) this.states.upsert(newSessionId, { source: 'clear', clearedAt: new Date().toISOString(), pid: s.pid, cwd: s.cwd });
    }
    return { ok: true, sessionId: s.sessionId, newSessionId, draft: res.draft };
  }

  /**
   * Names a session (0.14.0), e.g. after /clear. A live Claude Code session in tmux gets `/rename <name>` (Claude Code
   * 2.1.31x: renames the conversation and updates the session registry; typed through the send path, only when idle);
   * the recipe name follows (restarts pass it as --name). `dismiss` (or an empty name) only answers the "name this
   * session" prompt after a /clear and keeps the current name. Antigravity sessions: the Longhall recipe name.
   */
  async sessionsRename(p: { sessionId: string; name?: string | null; dismiss?: boolean }): Promise<any> {
    const s = await this.resolve(p.sessionId);
    const now = new Date().toISOString();
    const name = typeof p.name === 'string' ? sanitizeName(p.name) : '';
    // 0.17.3: a Codex thread Longhall started gets the name in Codex too (session_index / thread/name/set)
    if (s.tool === 'codex') {
      if (p.dismiss || !name) return { ok: true, sessionId: s.sessionId, name: s.name, dismissed: true };
      return this.codex.rename(s, name);
    }
    if (s.tool === 'antigravity') {
      const r = s.recipe as any;
      if (!r) throw new RpcError(ERR.STATE, 'only Antigravity sessions started by Longhall can be renamed here');
      if (p.dismiss || !name) return { ok: true, sessionId: s.sessionId, name: r.name, dismissed: true };
      r.name = name; this.agy.saveRecipe(r);
      return { ok: true, sessionId: s.sessionId, name, verified: true, applied: 'recipe' };
    }
    // answers the "name this session" prompt; the recipe name changes only once the rename is done (or not live)
    const answer = (withName: boolean) => {
      if (s.recipe) { const r = this.loadRecipe(s.sessionId) || s.recipe; r.clearNamedAt = now; if (name && withName) r.name = name; this.saveRecipe(r); }
      this.states.upsert(s.sessionId, { clearAck: now });
    };
    if (p.dismiss || !name) { answer(false); return { ok: true, sessionId: s.sessionId, name: s.name, dismissed: true }; }
    const live = !!(s.tmux && s.pid && s.state !== 'ended');
    if (!live && !s.recipe) throw new RpcError(ERR.STATE, 'session is not running - only a running session (or one started by Longhall) can be renamed');
    if (!live) { answer(true); return { ok: true, sessionId: s.sessionId, name, verified: true, applied: 'recipe' }; }
    // 0.15.7: a working session (or one with a TUI dialog open) takes the rename for later, like model / effort / mode:
    // the panel shows the new name with "*" at once, /rename is typed when the turn ends (applyPendingNow)
    const queue = (waiting?: string) => {
      answer(false);
      let pendingSet = this.queuePending(s, { name });
      if (pendingSet && waiting) pendingSet = this.states.setPending(s.sessionId, { ...pendingSet, waiting });
      if (waiting) this.notifyPending(s.sessionId);
      return { ok: true, sessionId: s.sessionId, name, verified: false, applied: 'queued', queued: true, state: s.state, pendingSet: this.states.get(s.sessionId)?.pendingSet ?? null, note: waiting ? 'applies when the dialog in the terminal is closed' : 'applies when the current turn ends' };
    };
    if (s.state === 'working' || s.state === 'permission') return queue();
    if (s.tmux) { const sc = await this.screenOf(s.tmux.pane, true).catch(() => null); if (sc?.dialog) return queue('a dialog is open in the terminal'); }
    await this.sessionsSend({ sessionId: s.sessionId, text: `/rename ${name}` });
    const verified = await this.waitRenamed(s, name);
    // a live rename replaces a queued one (the latest pick wins)
    this.dropPending(s.sessionId, ['name']);
    answer(true);
    return { ok: true, sessionId: s.sessionId, name, verified, applied: 'rename' };
  }

  /** After `/rename <name>`: the session registry (or Claude Code's confirmation on the screen) shows the new name. */
  private async waitRenamed(s: SessionInfo, name: string): Promise<boolean> {
    for (let i = 0; i < 26; i++) {
      await sleep(250);
      const reg = this.readRegistry().find(r => r.pid === s.pid);
      if (reg?.name && String(reg.name).trim() === name) return true;
      if (s.tmux) { try { if ((await tm.capture(s.tmux.pane, 30)).includes(`Session renamed to: ${name}`)) return true; } catch {} }
    }
    return false;
  }

  /** Queued rename (0.15.7): `/rename <name>` through the send checks (idle, no dialog, no draft), then the recipe name. */
  private async renameLive(s: SessionInfo, name: string) {
    try { await this.sessionsSendNow({ sessionId: s.sessionId, text: `/rename ${name}` }, s); }
    catch (e: any) { return { verified: false, reason: String(e?.message || e) }; }
    const verified = await this.waitRenamed(s, name);
    if (verified && s.recipe) { const r = this.loadRecipe(s.sessionId) || s.recipe; r.name = name; if (!r.clearNamedAt) r.clearNamedAt = new Date().toISOString(); this.saveRecipe(r); }
    return { verified, ...(verified ? {} : { reason: `the name ${name} was not confirmed` }) };
  }

  // ---------- creating ----------

  /** 0.16.28: built-in roles and the armory roles a deploy delivered to this node. */
  roleSources(): RoleSources { return { builtin: this.cfg.rolesDir, armory: armoryRolesDir() }; }

  /**
   * 0.23.0 (feature role-skill-refs): what a session of this tool in `cwd` sees already (global skills, the project's
   * skills, the checkouts of this machine), so a role skill from the library is loaded once. Notes go to `notes`.
   */
  roleSkillCtx(tool: RoleSkillTool, cwd: string | null, notes?: string[]): RoleSkillContext {
    return roleSkillContext(tool, cwd, this.cfg.directories || [], { codexHome: tool === 'codex' ? this.codex?.home : null, agyHome: this.agy?.home, notes });
  }

  private prepareSkills(tool: RoleSkillTool, r: { role?: string | null; cwd: string }, phase: 'start' | 'resume', roleText: string, options: { plugin?: string; delivery?: 'inline' | 'file' }) {
    const snapshot = sessionSkills({ tool, role: r.role, ctx: this.roleSkillCtx(tool, r.cwd), sources: this.roleSources(), state: stateDir(), phase, ...options });
    const mapping = skillInstructions(snapshot);
    const prompt = [roleText, mapping].filter(Boolean).join('\n\n');
    return { ...saveSkillLaunch(stateDir(), snapshot, prompt), mapping, prompt };
  }

  buildOpts(resume: boolean, notes?: string[]) {
    const src = this.roleSources();
    return {
      claudePath: this.cfg.claudePath, settingsPath: this.cfg.hooksSettings, rolesDir: this.cfg.rolesDir, armoryRolesDir: src.armory, resume,
      roleMode: this.cfg.roleMode, hasRolePrompt: (role: string) => findRole(src, role)?.hasRolePrompt ?? existsSync(join(this.cfg.rolesDir, role, 'ROLE.md')),
      prepareSkills: (r: Recipe, args: string[]) => {
        const plugin = args.indexOf('--plugin-dir'), append = args.indexOf('--append-system-prompt-file');
        const roleText = append >= 0 ? readFileSync(args[append + 1], 'utf8') : '';
        const launch = this.prepareSkills('claude', r, resume ? 'resume' : 'start', roleText, { plugin: plugin >= 0 ? args[plugin + 1] : undefined });
        r.skillLaunch = launch.key;
        if (!launch.mapping) return;
        if (append >= 0) args[append + 1] = launch.promptPath;
        else args.push('--append-system-prompt-file', launch.promptPath);
      },
      roleSkills: (cwd: string) => this.roleSkillCtx('claude', cwd, notes),
    };
  }

  /**
   * 0.16.17: the team MCP of a session Longhall starts - the hub's token for this session in a 0600 file and an MCP
   * config naming the installed mcp.mjs in its worker profile (state dir worker-mcp/<sessionId>.json, 0600).
   */
  writeWorkerMcp(sessionId: string, w: any): string | null {
    if (!w || typeof w.url !== 'string' || !/^https?:\/\//.test(w.url) || typeof w.token !== 'string' || !/^lhs_[A-Za-z0-9_-]+$/.test(w.token)) return null;
    const mcp = join(installDir(), 'mcp.mjs');
    if (!existsSync(mcp)) return null;
    const dir = join(stateDir(), 'worker-mcp');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tokenFile = join(dir, `${sessionId}.token`), cfgFile = join(dir, `${sessionId}.json`);
    writeFileSync(tokenFile, w.token + '\n', { mode: 0o600 }); chmodSync(tokenFile, 0o600);
    const cfg = { mcpServers: { 'longhall-team': { type: 'stdio', command: this.cfg.nodePath, args: [mcp], env: { LONGHALL_URL: w.url, LONGHALL_TOKEN_FILE: tokenFile, LONGHALL_MCP_PROFILE: 'worker' } } } };
    writeFileSync(cfgFile, JSON.stringify(cfg, null, 2), { mode: 0o600 }); chmodSync(cfgFile, 0o600);
    return cfgFile;
  }

  /**
   * 0.23.15: the coordinator's home directory, made on first use with a short note about what it is. Never touches a
   * directory that exists (the user may keep notes or a CLAUDE.md there).
   */
  private get coordDir(): string { return this.cfg.coordinatorDir || join(HOME, 'longhall'); }
  coordinatorHome(): string {
    const dir = this.coordDir;
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
      try { writeFileSync(join(dir, 'README.md'), COORDINATOR_README, { flag: 'wx' }); } catch {}
      this.log(`coordinator home created: ${dir}`);
    }
    return dir;
  }
  private isCoordinatorHome(r: { role?: string | null; cwd?: string }) { return r.role === COORDINATOR_ROLE && !!r.cwd && r.cwd === this.coordDir; }
  /** A coordinator recipe without a directory starts in the coordinator's home; every other recipe is returned as it is. */
  private coordinatorRecipe(recipe: any): any {
    if (recipe?.role !== COORDINATOR_ROLE) return recipe;
    const named = typeof recipe.cwd === 'string' && recipe.cwd.trim() ? recipe.cwd.trim() : null;
    // named explicitly: made too when it is the home itself (the panel offers it before it exists)
    if (named) { if (named === this.coordDir) this.coordinatorHome(); return recipe; }
    return { ...recipe, cwd: this.coordinatorHome() };
  }

  /** Whether Claude Code in `cwd` already has an MCP server named `longhall` (user scope, this project's local scope or its .mcp.json). */
  private hasDispatcherMcp(cwd: string): boolean {
    const cj = this.readClaudeJson();
    if (cj.mcpServers?.[DISPATCHER_MCP] || cj.projects?.[cwd]?.mcpServers?.[DISPATCHER_MCP]) return true;
    try { return !!JSON.parse(readFileSync(join(cwd, '.mcp.json'), 'utf8'))?.mcpServers?.[DISPATCHER_MCP]; } catch { return false; }
  }

  /**
   * 0.23.15: a Claude Code coordinator has the Longhall MCP server (sessions, orders) in every directory. Until now
   * it came only from Claude Code's own configuration, so a coordinator started in a directory without that entry had
   * no way to start or reach sessions (the Antigravity coordinator has had it from the agent since 0.18.29). The server
   * joins the session's MCP config file (the one with the team server) with the machine's dispatcher token file; it is
   * left out when Claude Code already has a server of that name here, and removed when the role changes.
   */
  private syncCoordinatorMcp(r: Recipe, hubUrl?: string): 'added' | 'removed' | null {
    const file = r.workerMcp && existsSync(r.workerMcp) ? r.workerMcp : null;
    let cfg: any = { mcpServers: {} };
    if (file) { try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } }
    if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object') cfg.mcpServers = {};
    const had = !!cfg.mcpServers[DISPATCHER_MCP];
    const mcp = join(installDir(), 'mcp.mjs'), tokenFile = join(configDir(), 'mcp-token');
    const want = r.role === COORDINATOR_ROLE && (!(r as any).tool || (r as any).tool === 'claude') && existsSync(mcp) && existsSync(tokenFile) && !this.hasDispatcherMcp(r.cwd);
    if (!want && !had) return null;
    if (want) {
      const url = [hubUrl, cfg.mcpServers['longhall-team']?.env?.LONGHALL_URL].find(u => typeof u === 'string' && /^https?:\/\//.test(u));
      cfg.mcpServers[DISPATCHER_MCP] = { type: 'stdio', command: this.cfg.nodePath, args: [mcp], env: { ...(url ? { LONGHALL_URL: url } : {}), LONGHALL_TOKEN_FILE: tokenFile } };
    } else delete cfg.mcpServers[DISPATCHER_MCP];
    if (!Object.keys(cfg.mcpServers).length) { r.workerMcp = null; return 'removed'; }
    const dir = join(stateDir(), 'worker-mcp');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const out = file || join(dir, `${r.sessionId}.json`);
    writeFileSync(out, JSON.stringify(cfg, null, 2), { mode: 0o600 }); chmodSync(out, 0o600);
    r.workerMcp = out;
    return want ? (had ? null : 'added') : 'removed';
  }

  /**
   * 0.18.29: what makes an Antigravity session a full Longhall session: the plugin (installed once per machine, inert
   * elsewhere), the role checked before anything starts, and the team MCP - or, for a Jarl, the coordinator's MCP.
   */
  private agyRuntime(r: AgyRecipe, worker: any, phase: 'start' | 'resume' = 'start'): Pick<AgyRecipe, 'workerMcp' | 'runtime' | 'skillLaunch'> {
    let delivery: 'inline' | 'file' | undefined;
    const roleText = r.role ? codexRoleInstructions(this.roleSources(), r.role, undefined, 'Antigravity', { ...this.roleSkillCtx('antigravity', r.cwd), onDelivery: mode => { delivery = mode; } }) : '';
    const launch = this.prepareSkills('antigravity', r, phase, roleText, { delivery });
    installAgyPlugin(join(dirname(this.agy.home), 'config', 'plugins', AGY_PLUGIN), { nodePath: this.cfg.nodePath, hookPath: join(installDir(), 'hook.mjs'), mcpPath: join(installDir(), 'mcp.mjs') });
    const jarl = r.role === COORDINATOR_ROLE;
    const workerMcp = jarl ? null : r.workerMcp && existsSync(r.workerMcp) ? r.workerMcp : worker ? this.writeWorkerMcp(r.sessionId, worker) : null;
    return { workerMcp, skillLaunch: launch.key, runtime: agyRuntimeFor({ sessionId: r.sessionId, dir: join(stateDir(), 'antigravity', 'runtime'), agyHome: this.agy.home, workerConfig: workerMcp, dispatcherTokenFile: jarl ? join(configDir(), 'mcp-token') : null, defaultMode: !r.mode }) };
  }

  /** The role text goes in once per process, and again when a compaction shrank the conversation. */
  private agyRoleSeen = new Map<string, { ppid: number | null; role: string; steps: number }>();

  /** 0.18.29: hooks of the Longhall plugin in an Antigravity session: role text, the role's guard, question forms. */
  private async onAgyHook(c: Client | null, p: { event: string; payload: any; ppid?: number; waitSec?: number | null; requestKey?: string; startedAt?: number; resumed?: boolean; agySession?: string | null }) {
    const r = this.agy.currentRecipe(p.agySession);
    if (!r) return { output: null };
    const sid = r.sessionId, d = p.payload || {};
    if (p.event === 'AgyPreInvocation') {
      if (!r.role && !r.skillLaunch) return { output: null };
      const seen = this.agyRoleSeen.get(sid), steps = Number(d.initialNumSteps) || 0, ppid = p.ppid ?? null;
      const again = !seen || seen.ppid !== ppid || seen.role !== (r.skillLaunch || r.role) || steps < seen.steps;
      this.agyRoleSeen.set(sid, { ppid, role: r.skillLaunch || r.role || '', steps });
      if (!again) return { output: null };
      try {
        const notes: string[] = [];
        const text = r.skillLaunch && /^[0-9a-f-]{36}$/.test(r.skillLaunch)
          ? readFileSync(join(stateDir(), 'skill-launches', r.skillLaunch, 'instructions.md'), 'utf8')
          : r.role ? codexRoleInstructions(this.roleSources(), r.role, undefined, 'Antigravity', this.roleSkillCtx('antigravity', r.cwd, notes)) : '';
        if (!text) return { output: null };
        for (const n of notes) this.log(`agy: ${sid.slice(0, 8)}: ${n}`);
        return { output: { injectSteps: [{ systemMessage: { systemMessage: text } }] } };
      }
      catch (e: any) { this.log(`agy: role ${r.role} of ${sid.slice(0, 8)}: ${e.message}`); return { output: null }; }
    }
    const tool = typeof d.toolCall?.name === 'string' ? d.toolCall.name : '';
    const args = d.toolCall?.args;
    if (r.role) {
      const call = agyGuardCall(tool, args, typeof d.cwd === 'string' ? d.cwd : r.cwd);
      if (call) {
        let g: { deny?: string; failed?: boolean };
        try { g = await runRoleHooks(rolePreToolHooks(this.roleSources(), r.role), call, this.cfg.nodePath); } catch { g = { failed: true }; }
        if (g.deny) return { output: { decision: 'deny', reason: g.deny } };
        if (g.failed) return { output: { decision: 'force_ask', reason: `The guard of role ${r.role} could not check this action.` } };
      }
    }
    const input = tool === 'ask_question' ? agyQuestionInput(args) : null;
    if (!input) return { output: null };
    this.queue.cancelForSession(sid, 'superseded');
    let waitMs = Math.min(BLOCKING_HOOK_TIMEOUT_SEC - 60, Math.max(1, p.waitSec ?? this.cfg.permissionWaitSec)) * 1000;
    const resumed = typeof p.requestKey === 'string' && Number.isFinite(p.startedAt);
    if (resumed) waitMs = Math.max(1000, waitMs - Math.max(0, Date.now() - Number(p.startedAt)));
    const { id, result } = this.queue.add({ event: 'AgyPreToolUse', sessionId: sid, cwd: d.cwd ?? r.cwd, toolName: 'AskUserQuestion', toolInput: input, suggestions: null, permissionMode: null, lead: null, raw: d }, waitMs, resumed ? { id: p.requestKey, createdAt: Number(p.startedAt) } : {});
    if (c) (c as any).onClose = () => this.queue.cancel(id, 'hook-closed');
    const out = await result; // no decision: no output, and agy shows its own question in the terminal
    if (c) (c as any).onClose = null;
    logEvent({ at: new Date().toISOString(), event: 'AgyPreToolUse.result', id, output: out });
    return { output: out };
  }

  async sessionsCreate(p: { recipe: any; trust?: boolean; hooksSettings?: string; prompt?: string; workerMcp?: any }) {
    const r = validateRecipe({ ...p.recipe });
    delete (r as any).workerMcp; // only the agent writes it (it names a command to run)
    this.profileFor(r);
    if (!existsSync(r.cwd)) throw new RpcError(ERR.PARAMS, `directory does not exist: ${r.cwd}`);
    if (p.prompt !== undefined && (typeof p.prompt !== 'string' || !p.prompt.trim())) throw new RpcError(ERR.PARAMS, 'prompt: non-empty text');
    r.sessionId = randomUUID();
    r.machine = this.cfg.name;
    r.createdAt = new Date().toISOString();
    const notes: string[] = [];
    // role: default model and effort from the frontmatter when the recipe has none (agent frontmatter effort does NOT
    // apply to the main thread, so --effort is always explicit), role mode from the machine config
    if (r.role) {
      let role;
      try { role = resolveRole(this.roleSources(), r.role); }
      catch (e: any) { throw new RpcError(ERR.PARAMS, /^unknown role/.test(e.message) ? `unknown role ${r.role} (${this.cfg.rolesDir}, armory roles: ${armoryRolesDir()})` : e.message); }
      if (!r.model && role.model) r.model = role.model;
      if (!r.effort && role.effort) r.effort = role.effort;
      if (!r.permissionMode && role.defaultPermissionMode) r.permissionMode = role.defaultPermissionMode;
      r.roleMode = r.roleMode || this.cfg.roleMode;
      if (r.roleMode === 'append' && !role.hasRolePrompt) { r.roleMode = 'agent'; notes.push(`role ${r.role} has no ROLE.md - agent mode`); }
      if (r.roleMode === 'agent' && role.source === 'armory' && !role.hasAgent) { r.roleMode = 'append'; notes.push(`role ${r.role} has no agent to run (armory role without a built-in base) - append mode`); }
      if (role.chain && role.chain.length > 1) notes.push(`role ${r.role}: ${role.chain.join(' + ')}`);
      if (role.permissions) notes.push(`role ${r.role} adds permission rules: ${role.permissions.allow.length} allow, ${role.permissions.deny.length} deny`);
      // worktree: a role with worktree (Builder) outside plan mode (read-only), unless the recipe says otherwise
      const wantWt = r.worktree ?? (role.worktree && r.permissionMode !== 'plan');
      if (wantWt) {
        try {
          const wt = await createWorktree(r.cwd, r.orderId ? `order-${r.orderId}` : r.name);
          // 0.24.0: the library skills Longhall keeps in the checkout go into the new worktree too
          notes.push(...libraryWorktree(this.armoryCtx(), wt.repo, wt.root));
          r.requestedCwd = r.cwd;
          r.cwd = wt.cwd;
          r.worktreeInfo = wt;
        } catch (e: any) {
          if (r.worktree === true) throw new RpcError(ERR.STATE, `worktree: ${e.message}`);
          notes.push(`no worktree: ${e.message}`);
        }
      }
    }
    // 0.14.0: a name already used by a tmux session gets a suffix (longhall-<name>-2, ...) - an empty title in the
    // panel defaults to the directory name, so several sessions can share a name
    const stem = tmuxNameFor(r.name);
    let tname = stem;
    for (let i = 2; await tm.hasSession(tname); i++) tname = `${stem}-${i}`;
    const pane = await tm.newSession(tname, r.cwd);
    r.tmux = { session: tname, window: 0, pane };
    if (p.workerMcp) r.workerMcp = this.writeWorkerMcp(r.sessionId, p.workerMcp);
    if (this.syncCoordinatorMcp(r, p.workerMcp?.url) === 'added') notes.push(`role ${r.role}: the Longhall MCP server (sessions, orders) is given to this session by the agent`);
    const opts = this.buildOpts(false, notes);
    if (p.hooksSettings) { opts.settingsPath = p.hooksSettings; r.extraArgs = r.extraArgs || []; (r as any).hooksSettings = p.hooksSettings; }
    opts.settingsPath = this.sessionSettingsFile(r, opts.settingsPath);
    const cmd = buildCommand(r, opts);
    this.saveRecipe(r);
    await sleep(400); // let the shell start
    await tm.sendLiteral(pane, cmd);
    await tm.sendKeys(pane, 'Enter');
    // a worktree is a new directory - Claude asks about trust (order sessions always use trust)
    // the coordinator's home is a directory Longhall made itself: its trust question is answered too
    const started = await this.waitForStart(r.sessionId, pane, !!p.trust || this.isCoordinatorHome(r), 30000, !!r.skipPermissions);
    let promptSent: boolean | undefined;
    if (p.prompt !== undefined) promptSent = started.started ? await this.sendFirstPrompt(r.sessionId, pane, p.prompt) : false;
    return { sessionId: r.sessionId, tmux: r.tmux, command: cmd.replace(/--mcp-config \S+ /, ''), workerMcp: !!r.workerMcp, cwd: r.cwd, worktree: r.worktreeInfo ?? null, roleMode: r.roleMode ?? null, model: r.model ?? null, effort: r.effort ?? null, notes, promptSent, ...started };
  }

  /**
   * 0.15.0: the settings file a session starts with. Without permission rules and skip-permissions it is the hooks file
   * itself; otherwise a per-session copy (agent state dir, 0600) with the rules merged in (`sessionSettings`). The
   * hooks file is read fresh, so a reinstall that changes the hooks reaches the next (re)start.
   */
  sessionSettingsFile(r: Recipe, hooksPath: string): string {
    const dir = join(stateDir(), 'settings');
    const file = join(dir, `${r.sessionId}.json`);
    let hooks: any = {};
    try { hooks = JSON.parse(readFileSync(hooksPath, 'utf8')); } catch (e: any) { if (r.permissions || r.skipPermissions || (r.role && rolePermissions(this.roleSources(), r.role))) throw new RpcError(ERR.STATE, `hooks settings ${hooksPath}: ${e.message}`); }
    // routine runs: the project's .mcp.json servers are decided in the settings (no "new MCP servers" dialog; 0.15.5)
    let projectMcp: string[] = [];
    if ((r as any).routine && r.cwd) { try { projectMcp = Object.keys(JSON.parse(readFileSync(join(r.cwd, '.mcp.json'), 'utf8'))?.mcpServers || {}); } catch {} }
    // 0.16.28: the role's own permission rules (from its longhall.json, along the extends chain) join the recipe's
    const rp = r.role ? rolePermissions(this.roleSources(), r.role) : null;
    const withRole: any = rp ? { ...r, permissions: { allow: [...(r.permissions?.allow || []), ...rp.allow], deny: [...(r.permissions?.deny || []), ...rp.deny] } } : { ...r };
    // 0.18.22: the role's autoCompactWindow (longhall.json) goes into the session's settings
    const acw = r.role ? roleAutoCompactWindow(this.roleSources(), r.role) : null;
    if (acw) withRole.autoCompactWindow = acw;
    const merged = sessionSettings(hooks, withRole, projectMcp);
    if (!merged) { try { unlinkSync(file); } catch {} return hooksPath; }
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(merged, null, 2) + '\n', { mode: 0o600 });
    chmodSync(file, 0o600);
    // older per-session files (ended sessions) go after 30 days
    try { const now = Date.now(); for (const f of readdirSync(dir)) { const fp = join(dir, f); if (fp !== file && now - statSync(fp).mtimeMs > 30 * 864e5) unlinkSync(fp); } } catch {}
    return file;
  }

  /** First message of a session (order brief): pasted after the TUI starts, confirmed by the UserPromptSubmit hook. */
  /**
   * 0.26.22: how long the first prompt waits for its submit to show (UserPromptSubmit / working). On a loaded Mac the
   * hook events reached the agent 30-96 s late (a routine run ended "start_failed" and its session closed unused).
   * Past the first 20 s the wait goes on only while nothing shows the prompt stuck (see firstPromptStuck).
   */
  firstPromptWaitMs = 60_000;
  /** 0.26.22: how long the first prompt waits for the TUI's input box (drawn late on a loaded machine). */
  firstPromptBoxMs = 20_000;
  private async sendFirstPrompt(sessionId: string, pane: string, text: string): Promise<boolean> {
    await sleep(1500); // after SessionStart the TUI needs a moment before it accepts a paste
    const t0 = Date.now();
    // a dialog (e.g. trust shown after the start) must not receive the Enter with the brief
    let sc0 = await this.screenOf(pane, true);
    // 0.26.22: the input box may come late on a loaded machine - wait for it (a dialog still stops the send)
    for (const until = Date.now() + this.firstPromptBoxMs; sc0 && !sc0.dialog && !sc0.input.present && Date.now() < until;) {
      await sleep(500);
      sc0 = await this.screenOf(pane, true);
    }
    if (sc0?.dialog || (sc0 && !sc0.input.present)) return false;
    await tm.pasteText(pane, text);
    await sleep(400);
    const sc1 = await this.screenOf(pane, true);
    if (sc1?.dialog) return false;
    await tm.sendKeys(pane, 'Enter');
    const until = Date.now() + this.firstPromptWaitMs;
    for (let i = 0; Date.now() < until; i++) {
      const hs = this.states.get(sessionId);
      if (hs?.eventAt && Date.parse(hs.eventAt) >= t0 && (hs.state === 'working' || hs.lastEvent === 'UserPromptSubmit')) return true;
      if (i === 16) {
        // Enter lost during the paste - the text is still in the box; a second Enter only when no dialog is open
        const sc = await this.screenOf(pane, true);
        if (sc?.input.present && sc.input.draft) await tm.sendKeys(pane, 'Enter');
      }
      // 0.26.22: after 20 s keep waiting for the (late) hook only while the prompt is not visibly stuck
      if (i >= 40 && i % 6 === 0 && firstPromptStuck(await this.screenOf(pane, true))) return false;
      await sleep(500);
    }
    return false;
  }

  /** Worktree state of a session (from the recipe). */
  async worktreeStatusFor(p: { sessionId: string }) {
    const s = await this.resolve(p.sessionId);
    const w = s.recipe?.worktreeInfo;
    if (!w) return { sessionId: s.sessionId, worktree: null };
    return { sessionId: s.sessionId, worktree: w, status: await worktreeStatus(w) };
  }

  /** Removes the worktree of a managed (not running) session. Without force only a clean one. */
  async worktreeRemove(p: { sessionId: string; force?: boolean }) {
    const s = await this.resolve(p.sessionId);
    const w = s.recipe?.worktreeInfo;
    if (!s.recipe || !w) throw new RpcError(ERR.STATE, 'session has no Longhall worktree');
    if (s.pid && s.state !== 'ended') throw new RpcError(ERR.STATE, 'session is running - end it first');
    const res = await removeWorktree(w, !!p.force);
    if (res.removed) { s.recipe.worktreeInfo = { ...w, removedAt: new Date().toISOString() } as any; this.saveRecipe(s.recipe); }
    return { sessionId: s.sessionId, ...res };
  }

  /** Waits for SessionStart from the hook; on request handles the folder trust prompt on the way. */
  private async waitForStart(sessionId: string, pane: string, trust: boolean, timeoutMs: number, acceptBypass = false) {
    const t0 = Date.now();
    let trusted = false, bypassAccepted = false, importsAnswered = false;
    while (Date.now() - t0 < timeoutMs) {
      const hs = this.states.get(sessionId);
      if (hs && hs.eventAt && Date.parse(hs.eventAt) >= t0 && ['SessionStart', 'UserPromptSubmit', 'Notification', 'Stop'].includes(hs.lastEvent || '')) {
        return { started: true, trustAccepted: trusted, ms: Date.now() - t0, via: hs.lastEvent };
      }
      await sleep(500);
      let screen = '';
      try { screen = await tm.capture(pane, 40); } catch {}
      if (/trust (this|the files in this) folder|Do you trust|one you trust/i.test(screen)) {
        if (!trust) return { started: false, needsTrust: true, screen: lastLines(screen, 20) };
        if (!trusted) {
          // "No, exit" is highlighted by default - move the cursor to "Yes" and check before Enter
          for (let k = 0; k < 3 && !/❯\s*(\d\.\s*)?Yes/.test(await tm.capture(pane, 20)); k++) { await tm.sendKeys(pane, 'Down'); await sleep(300); }
          if (!/❯\s*(\d\.\s*)?Yes/.test(await tm.capture(pane, 20))) return { started: false, needsTrust: true, screen: lastLines(await tm.capture(pane, 40), 20) };
          await tm.sendKeys(pane, 'Enter');
          trusted = true;
        }
      }
      // 0.15.5: "Allow external CLAUDE.md file imports?" (a project CLAUDE.md importing files outside its directory, asked
      // once per project). With trust: allowed only when every listed import lies inside a directory configured for
      // this machine (agent.json `directories`), else declined ("No, disable external imports" is the default) - the
      // run then starts without those files instead of waiting on a dialog nobody answers
      if (trust && !importsAnswered && /Allow external CLAUDE\.md file imports/i.test(screen)) {
        const full = await tm.capture(pane, 200).catch(() => screen);
        const ok = externalImportsInside(full, this.cfg.directories);
        const want = ok ? /❯\s*Yes, allow external imports/i : /❯\s*No, disable external imports/i;
        for (let k = 0; k < 3 && !want.test(await tm.capture(pane, 20)); k++) { await tm.sendKeys(pane, ok ? 'Down' : 'Up'); await sleep(300); }
        if (!want.test(await tm.capture(pane, 20))) return { started: false, importsPrompt: true, screen: lastLines(await tm.capture(pane, 40), 20) };
        await tm.sendKeys(pane, 'Enter');
        importsAnswered = true;
        this.log(`session ${sessionId.slice(0, 8)}: external CLAUDE.md imports ${ok ? 'allowed (inside configured directories)' : 'declined'}`);
        continue;
      }
      // 0.15.0: the one-time "Bypass Permissions mode" warning of a skip-permissions routine run (normally suppressed by
      // skipDangerousModePermissionPrompt in the per-session settings): "No, exit" is the default - move to "Yes, I
      // accept" and check before Enter; only for recipes that carry skipPermissions (set by the routine scheduler)
      if (acceptBypass && !bypassAccepted && /Bypass Permissions mode/i.test(screen) && /Yes, I accept/i.test(screen)) {
        for (let k = 0; k < 3 && !/❯\s*(\d\.\s*)?Yes, I accept/i.test(await tm.capture(pane, 20)); k++) { await tm.sendKeys(pane, 'Down'); await sleep(300); }
        if (!/❯\s*(\d\.\s*)?Yes, I accept/i.test(await tm.capture(pane, 20))) return { started: false, bypassPrompt: true, screen: lastLines(await tm.capture(pane, 40), 20) };
        await tm.sendKeys(pane, 'Enter');
        bypassAccepted = true;
      }
    }
    let screen = '';
    try { screen = await tm.capture(pane, 40); } catch {}
    return { started: false, trustAccepted: trusted, screen: lastLines(screen, 20) };
  }

  // ---------- live changes ----------

  async sessionsSet(p: { sessionId: string; effort?: string; permissionMode?: string; model?: string; force?: boolean; clearPending?: boolean }) {
    const s = await this.resolve(p.sessionId);
    // cancel the queued changes (and a "needs a restart" note) of a session
    if (p.clearPending) {
      this.states.setPending(s.sessionId, null);
      this.notifyPending(s.sessionId);
      if (!p.model && !p.effort && !p.permissionMode) return { sessionId: s.sessionId, pendingSet: null, cleared: true };
    }
    const pane = this.requirePane(s);
    if (p.effort && !EFFORTS.includes(p.effort)) throw new RpcError(ERR.PARAMS, `effort: one of ${EFFORTS.join(', ')}`);
    if (p.permissionMode === 'bypassPermissions') throw new RpcError(ERR.PARAMS, 'bypassPermissions is forbidden');
    if (p.permissionMode && !PERMISSION_MODES.includes(p.permissionMode)) throw new RpcError(ERR.PARAMS, `permissionMode: one of ${PERMISSION_MODES.join(', ')}`);
    const changes: PendingChanges = {};
    if (p.model) changes.model = p.model;
    if (p.effort) changes.effort = p.effort;
    if (p.permissionMode) changes.permissionMode = p.permissionMode;
    // 0.15.3: a working session takes the change for later - it is applied live as soon as the turn ends (no restart)
    if (!p.force && (s.state === 'working' || s.state === 'permission')) {
      const pendingSet = this.queuePending(s, changes);
      return { sessionId: s.sessionId, queued: true, state: s.state, pendingSet, note: 'applies when the current turn ends' };
    }
    return this.withSessionLock(s.sessionId, async () => {
      // never keys into an open TUI dialog: the change waits until the dialog is closed (like after a turn)
      const sc = await this.screenOf(pane, true);
      if (!p.force && sc?.dialog) {
        const pendingSet = this.queuePending(s, changes);
        if (pendingSet) this.states.setPending(s.sessionId, { ...pendingSet, waiting: 'a dialog is open in the terminal' });
        return { sessionId: s.sessionId, queued: true, state: s.state, dialog: sc.dialog.kind, pendingSet: this.states.get(s.sessionId)?.pendingSet ?? null, note: 'applies when the dialog in the terminal is closed' };
      }
      const res = await this.applyLive(s, pane, changes);
      // a live pick replaces what was queued for the same field (the latest pick wins)
      this.dropPending(s.sessionId, Object.keys(changes) as (keyof PendingChanges)[]);
      return res;
    });
  }

  /** The live change itself (idle session, keys into its TUI): model menu, effort slider, Shift+Tab for the mode. */
  private async applyLive(s: SessionInfo, pane: string, changes: PendingChanges) {
    const res: any = { sessionId: s.sessionId };
    if (changes.model) {
      // `/model <x>` typed in a session saves the model as the DEFAULT in settings.json ("saved as your default for new
      // sessions", verified on 2.1.310). So only the `/model` menu with the "s" key ("use this session only").
      // A model outside the menu (full name) -> restart with --model.
      res.model = await this.setModelSessionOnly(s, pane, changes.model);
      if (!res.model.verified) res.needsRestart = true;
    }
    if (changes.effort) {
      // `/effort <level>` typed in a session SAVES the model's default effort in ~/.claude/settings.json
      // (modelSettings.<model>.effortLevel, verified on 2.1.316). So only the `/effort` slider and the "s" key
      // ("this session only"); without that option - restart with --effort.
      res.effort = await this.setEffortSessionOnly(s, pane, changes.effort);
      if (!res.effort.verified && res.effort.needsRestart) res.needsRestart = true;
      if (s.recipe && res.effort.verified) { s.recipe.effort = changes.effort; this.saveRecipe(s.recipe); }
    }
    if (changes.permissionMode) {
      res.permissionMode = await this.cyclePermissionMode(s, pane, changes.permissionMode);
      if (s.recipe && res.permissionMode.verified) { s.recipe.permissionMode = changes.permissionMode; this.saveRecipe(s.recipe); }
    }
    if (changes.name) res.name = await this.renameLive(s, changes.name);
    return res;
  }

  // ---------- queued live changes (0.15.3) ----------

  private sessionLocks = new Map<string, Promise<unknown>>();
  private pendingTimers = new Map<string, NodeJS.Timeout>();

  /** Runs fn after every earlier keyboard action on this session (live change, queued change, message) has finished. */
  async withSessionLock<T>(sid: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.sessionLocks.get(sid) || Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>(r => { release = r; });
    const chain = prev.then(() => mine);
    this.sessionLocks.set(sid, chain);
    await prev.catch(() => {});
    try { return await fn(); }
    finally { release(); if (this.sessionLocks.get(sid) === chain) this.sessionLocks.delete(sid); }
  }

  /** Stores a change for the end of the turn: one value per field, the latest pick wins; a pick of the current value cancels it. */
  queuePending(s: SessionInfo, changes: PendingChanges): PendingSet | null {
    const prev = this.states.get(s.sessionId)?.pendingSet;
    const next: PendingChanges = { ...(prev?.changes || {}) };
    for (const [k, v] of Object.entries(changes) as [keyof PendingChanges, string][]) {
      const same = k === 'model' ? sameModelName(s.configuredModel || s.model, v) && !!(s.configuredModel || s.model)
        : k === 'effort' ? s.effort === v : k === 'name' ? (s.name || '').trim() === v : normMode(s.permissionMode) === normMode(v);
      if (same) delete next[k]; else next[k] = v;
    }
    // a new pick replaces an earlier failure of the same field
    let failed = prev?.failed ?? null;
    if (failed) {
      const fc = { ...failed.changes };
      for (const k of Object.keys(changes) as (keyof PendingChanges)[]) delete fc[k];
      failed = Object.keys(fc).length ? { ...failed, changes: fc } : null;
    }
    const ps = this.states.setPending(s.sessionId, { changes: next, at: new Date().toISOString(), tries: 0, lastTryAt: null, waiting: `session is ${s.state}`, failed });
    this.notifyPending(s.sessionId);
    return ps;
  }

  private dropPending(sid: string, keys: (keyof PendingChanges)[]) {
    const ps = this.states.get(sid)?.pendingSet;
    if (!ps) return;
    const changes = { ...ps.changes };
    const failed = ps.failed ? { ...ps.failed, changes: { ...ps.failed.changes } } : null;
    for (const k of keys) { delete changes[k]; if (failed) delete failed.changes[k]; }
    this.states.setPending(sid, { ...ps, changes, failed: failed && Object.keys(failed.changes).length ? failed : null });
    this.notifyPending(sid);
  }

  /** The panel learns about the queued change with the next listing; a session.state notification brings it sooner. */
  private notifyPending(sid: string) {
    const st = this.states.get(sid);
    this.broadcast('session.state', { sessionId: sid, state: st?.state ?? 'unknown', permissionMode: st?.permissionMode ?? null, model: st?.model ?? null, effort: st?.effort ?? null, event: 'pendingSet', at: new Date().toISOString(), pendingSet: st?.pendingSet ?? null });
  }

  /** After a Stop (or an idle notification) the TUI needs a moment before it takes keys again. */
  schedulePending(sid: string, delayMs = 1500) {
    if (!this.states.get(sid)?.pendingSet || !Object.keys(this.states.get(sid)!.pendingSet!.changes).length) return;
    const t0 = this.pendingTimers.get(sid);
    if (t0) clearTimeout(t0);
    const t = setTimeout(() => { this.pendingTimers.delete(sid); this.applyPending(sid).catch(e => this.log(`pending set ${sid.slice(0, 8)}: ${e?.message || e}`)); }, delayMs);
    t.unref?.();
    this.pendingTimers.set(sid, t);
  }

  /** Every queued change once (the periodic sweep: after an agent restart, a dialog or a draft that blocked it). */
  async sweepPending() {
    for (const st of this.states.withPending()) {
      // a fresh "working" from the hooks: no listing needed (the Stop hook schedules the attempt)
      if ((st.state === 'working' || st.state === 'permission') && st.eventAt && Date.now() - Date.parse(st.eventAt) < 120e3) continue;
      await this.applyPending(st.sessionId).catch(e => this.log(`pending set ${st.sessionId.slice(0, 8)}: ${e?.message || e}`));
    }
  }

  /** Applies the queued changes of an idle session (locked against messages and other live changes). */
  applyPending(sid: string) { return this.withSessionLock(sid, () => this.applyPendingNow(sid)); }

  /**
   * One attempt: only when the session is idle, its screen shows the input box and no dialog, and the box is empty
   * (a draft in the terminal is never touched by a background change). Otherwise the change stays queued with the
   * reason in `waiting`. Confirmed fields are removed; a change that needs a restart (model outside the menu, no
   * "this session only" option) moves to `failed` and is never retried - the panel offers the restart.
   */
  async applyPendingNow(sid: string): Promise<any> {
    const ps = this.states.get(sid)?.pendingSet;
    if (!ps || !Object.keys(ps.changes).length) return null;
    const wait = (why: string) => { if (ps.waiting !== why) { this.states.setPending(sid, { ...ps, waiting: why }); this.notifyPending(sid); } return { applied: false, waiting: why }; };
    let s: SessionInfo;
    try { s = await this.resolve(sid); } catch { return wait('session not found'); }
    if (s.tool && s.tool !== 'claude') { this.states.setPending(sid, null); return { applied: false, dropped: 'not a Claude Code session' }; }
    if (s.state === 'ended' || !s.pid) {
      // ended: a Longhall session keeps the change in its recipe (a restart starts with it); otherwise it is dropped
      if (s.recipe && !s.recipe.adopted) {
        if (ps.changes.model) s.recipe.model = ps.changes.model;
        if (ps.changes.effort) s.recipe.effort = ps.changes.effort;
        if (ps.changes.permissionMode) s.recipe.permissionMode = ps.changes.permissionMode;
        if (ps.changes.name) s.recipe.name = ps.changes.name;
        this.saveRecipe(s.recipe);
      }
      this.states.setPending(sid, null); this.notifyPending(sid);
      return { applied: false, dropped: 'session ended', recipe: !!s.recipe };
    }
    if (s.state === 'working' || s.state === 'permission') return wait(`session is ${s.state}`);
    if (!s.tmux) return wait('session does not run in tmux');
    const sc = await this.screenOf(s.tmux.pane, true);
    if (!sc) return wait('could not read the session screen');
    if (sc.dialog) return wait('a dialog is open in the terminal');
    if (!sc.input.present) return wait('no input box on the session screen');
    if (sc.input.draft || sc.input.shell) return wait('a draft is in the terminal input box');
    const changes = { ...ps.changes };
    const res = await this.applyLive(s, s.tmux.pane, changes);
    const left: PendingChanges = {};
    const failed: PendingChanges = { ...(ps.failed?.changes || {}) };
    const reasons: string[] = [];
    let needsRestart = !!ps.failed?.needsRestart;
    const tries = (ps.tries || 0) + 1;
    for (const k of Object.keys(changes) as (keyof PendingChanges)[]) {
      const r = res[k];
      if (r?.verified) { delete failed[k]; continue; }
      if (r?.needsRestart) { failed[k] = changes[k]; needsRestart = true; reasons.push(r.reason || `${k} needs a restart`); continue; }
      if (tries >= PENDING_TRIES) { failed[k] = changes[k]; reasons.push(`${k} ${changes[k]} not confirmed after ${tries} attempts${r?.observed ? ` (shows ${r.observed})` : ''}`); continue; }
      left[k] = changes[k]!;
    }
    // a pick that arrived while the keys were going (latest wins) stays queued
    const now = this.states.get(sid)?.pendingSet;
    if (now && now.at !== ps.at) for (const [k, v] of Object.entries(now.changes) as [keyof PendingChanges, string][]) if (v !== changes[k]) left[k] = v;
    const f = Object.keys(failed).length ? { changes: failed, reason: reasons.join('; ') || ps.failed?.reason || 'not applied', needsRestart, at: new Date().toISOString() } : null;
    this.states.setPending(sid, { changes: left, at: now?.at || ps.at, tries: Object.keys(left).length ? tries : 0, lastTryAt: new Date().toISOString(), waiting: null, failed: f });
    this.notifyPending(sid);
    this.log(`pending set ${sid.slice(0, 8)}: ${JSON.stringify(changes)} -> ${JSON.stringify({ model: res.model?.verified, effort: res.effort?.verified, permissionMode: res.permissionMode?.verified, name: res.name?.verified })}`);
    return { applied: true, result: res, left, failed: f };
  }

  /** `/effort` slider: all the way left, then right to the level, check the marker and press "s" (this session only). */
  async setEffortSessionOnly(s: SessionInfo, pane: string, level: string) {
    const idx = EFFORTS.indexOf(level);
    const fail = async (reason: string) => { await tm.sendKeys(pane, 'Escape'); return { requested: level, observed: null, verified: false, needsRestart: true, reason }; };
    const lineBefore = s.transcriptPath && existsSync(s.transcriptPath) ? readHistory(s.transcriptPath, { limit: 1 }).totalLines : 0;
    const before = this.states.get(s.sessionId)?.statusline?.at || '';
    await tm.pasteText(pane, '/effort');
    await sleep(300);
    await tm.sendKeys(pane, 'Enter');
    let screen = '';
    for (let i = 0; i < 12; i++) { await sleep(250); screen = await tm.capture(pane, 30); if (/this session only/.test(screen) && /low\s+medium\s+high/.test(screen)) break; }
    if (!/this session only/.test(screen)) return fail('the /effort slider has no "this session only" option in this Claude Code version - restart with --effort');
    for (let k = 0; k < EFFORTS.length; k++) { await tm.sendKeys(pane, 'Left'); await sleep(80); }
    for (let k = 0; k < idx; k++) { await tm.sendKeys(pane, 'Right'); await sleep(120); }
    await sleep(300);
    const pos = parseEffortSlider(await tm.capture(pane, 30));
    if (pos !== level) return fail(`the /effort slider shows ${pos ?? '?'} instead of ${level}`);
    await tm.sendKeys(pane, 's');
    let confirmed = false, observed: string | null = null, message: string | null = null;
    for (let i = 0; i < 20 && !(confirmed && observed === level); i++) {
      await sleep(300);
      if (!confirmed && s.transcriptPath && existsSync(s.transcriptPath)) {
        for (const e of readHistory(s.transcriptPath, { afterLine: lineBefore, limit: 50 }).entries) {
          const t = e.blocks.map(b => (b.kind === 'text' ? b.text : '')).join(' ') + (e.text || '');
          const m = /Set effort level to (\w+) \(this session only\)/.exec(t);
          if (m) { confirmed = m[1] === level; message = m[0]; }
        }
      }
      const sl = this.states.get(s.sessionId)?.statusline;
      if (sl && sl.at > before) observed = sl.effort;
      if (confirmed && i > 8) break;
    }
    await sleep(500);
    return { requested: level, observed, message, verified: confirmed || observed === level, sessionOnly: true };
  }

  /** `/model` menu: cursor on the row with the model label and "s" (this session only). Does not save the default model. */
  async setModelSessionOnly(s: SessionInfo, pane: string, model: string) {
    // "sonnet" | "Sonnet 5.5" | "claude-sonnet-5-5" -> compared with the menu label
    let want = model.toLowerCase().replace(/\[1m\]$/, '').replace(/^claude-/, '');
    const mm = /^([a-z]+)-(\d+)(?:-(\d+))?$/.exec(want);
    if (mm) want = mm[3] ? `${mm[1]} ${mm[2]}.${mm[3]}` : `${mm[1]} ${mm[2]}`;
    const fail = async (reason: string) => { await tm.sendKeys(pane, 'Escape'); return { requested: model, verified: false, needsRestart: true, reason }; };
    await tm.pasteText(pane, '/model');
    await sleep(300);
    await tm.sendKeys(pane, 'Enter');
    let screen = '';
    for (let i = 0; i < 10; i++) { await sleep(300); screen = await tm.capture(pane, 40); if (/Select model/.test(screen) && /use this session only/.test(screen)) break; }
    if (!/use this session only/.test(screen)) return fail('the /model menu has no "this session only" option in this Claude Code version');
    const rows = parseModelMenu(screen);
    const target = rows.find(r => r.label.toLowerCase() === want)
      || rows.find(r => r.label.toLowerCase() !== 'default' && r.label.toLowerCase().startsWith(want + ' '))
      || rows.find(r => r.desc.toLowerCase().startsWith(want + ' '));
    if (!target) return fail(`model ${model} is not in the menu (${rows.map(r => r.label).join(', ')}) - restart with --model`);
    for (let k = 0; k < 12; k++) {
      const cur = parseModelMenu(await tm.capture(pane, 40)).find(r => r.selected);
      if (!cur) return fail('no cursor in the /model menu');
      if (cur.n === target.n) break;
      await tm.sendKeys(pane, cur.n < target.n ? 'Down' : 'Up');
      await sleep(250);
    }
    const cur = parseModelMenu(await tm.capture(pane, 40)).find(r => r.selected);
    if (cur?.n !== target.n) return fail('could not move the cursor in the /model menu');
    const before = this.states.get(s.sessionId)?.statusline?.at || '';
    const lineBefore = s.transcriptPath ? readHistory(s.transcriptPath, { limit: 1 }).totalLines : 0;
    await tm.sendKeys(pane, 's');
    // confirmation from the transcript (local-command-stdout "Set model to X for this session only") or the screen
    let confirmed = false, observed: string | null = null, message: string | null = null, reread = false;
    for (let i = 0; i < 30 && !(confirmed && observed); i++) {
      await sleep(300);
      const scr = await tm.capture(pane, 30);
      // 0.16.11: Claude Code 2.1.319 asks "Switch model? … the full history gets re-read" when the conversation is
      // cached - the user picked the model, so yes (a restart with it would re-read the history too). Unanswered, the
      // dialog stayed open in the session and the change looked failed (a restart was offered).
      if (MODEL_SWITCH_ASK.test(scr)) { if (!reread) { reread = true; await tm.sendKeys(pane, '1'); } continue; }
      if (!confirmed && s.transcriptPath) {
        for (const e of readHistory(s.transcriptPath, { afterLine: lineBefore, limit: 50 }).entries) {
          const t = e.blocks.map(b => (b.kind === 'text' ? b.text : '')).join(' ') + (e.text || '');
          const m = /Set model to `?([^`]+?)`? for this session only/.exec(t);
          if (m) { confirmed = true; message = m[0]; }
        }
      }
      // the screen counts only when its last "Set model to …" names this model (a line of an earlier switch stays on
      // the screen - it confirmed a change that did not happen, 0.16.11)
      if (!confirmed && screenSetModel(scr) === target.label.toLowerCase()) confirmed = true;
      const sl = this.states.get(s.sessionId)?.statusline;
      if (sl && sl.at > before) observed = sl.model;
      if (confirmed && i > 10) break; // the status line refreshes with a delay - do not wait forever
    }
    if (!confirmed) {
      // leave nothing open: the switch question and the menu
      for (let k = 0; k < 3; k++) { const scr = await tm.capture(pane, 30); if (!MODEL_SWITCH_ASK.test(scr) && !/Select model/.test(scr)) break; await tm.sendKeys(pane, 'Escape'); await sleep(300); }
    }
    await sleep(800); // the TUI finishes the local command before it accepts more input
    if (confirmed && s.recipe) { s.recipe.model = model; this.saveRecipe(s.recipe); }
    return { requested: model, label: target.label, observed, message, verified: confirmed, sessionOnly: true, ...(reread ? { reread: true } : {}) };
  }

  /** Shift+Tab (BTab) until the mode on screen / in the status line is the requested one; max 8 tries. */
  async cyclePermissionMode(s: SessionInfo, pane: string, target: string) {
    if (target === 'bypassPermissions') throw new RpcError(ERR.PARAMS, 'bypassPermissions is forbidden');
    if (!PERMISSION_MODES.includes(target)) throw new RpcError(ERR.PARAMS, `permissionMode: one of ${PERMISSION_MODES.join(', ')}`);
    const norm = (m: string | null) => (m === 'manual' ? 'default' : m);
    const want = norm(target);
    const seen: string[] = [];
    let mode = detectModeFromScreen(await tm.capture(pane, 8));
    seen.push(mode || '?');
    for (let i = 0; i < 8 && norm(mode) !== want; i++) {
      await tm.sendKeys(pane, 'BTab');
      await sleep(700);
      mode = detectModeFromScreen(await tm.capture(pane, 8));
      seen.push(mode || '?');
      if (mode === 'bypassPermissions') { /* never stay in bypass - the next BTab moves on */ }
    }
    const ok = norm(mode) === want;
    if (ok) this.setState(s.sessionId, { permissionMode: target }, 'sessions.set');
    return { requested: target, observed: mode, verified: ok, sequence: seen };
  }

  // ---------- restart ----------

  async sessionsRestart(p: { sessionId: string; changes?: any; confirm?: boolean; timeoutSec?: number; restoreDraft?: boolean; moveToTmux?: boolean; takeover?: boolean; workerMcp?: any }) {
    const s = await this.resolve(p.sessionId);
    if (!s.recipe && !p.confirm) throw new RpcError(ERR.NEEDS_CONFIRM, 'unmanaged session - restart requires confirm (a user decision)');
    // 0.14.3 takeover (confirm): the session moves into its own longhall-* tmux session, the old pane is closed and the
    // session counts as created by Longhall from then on (it can be ended from the panel)
    const takeover = !!(p.takeover && p.confirm) && !(s.recipe && !s.recipe.adopted && (s.recipe.tmux?.session || '').startsWith('longhall-'));
    if (p.takeover && !p.confirm) throw new RpcError(ERR.NEEDS_CONFIRM, 'takeover requires confirm (a user decision)');
    // already alone in its own longhall-* tmux session (an earlier adoption): no restart needed - the recipe just stops
    // being "adopted", so the session can be ended from the panel
    if (takeover && s.recipe && s.tmux && s.tmux.session.startsWith('longhall-')) {
      const panes = (await tm.listPanes()).filter(x => x.session === s.tmux!.session);
      if (panes.length === 1 && panes[0].paneId === s.tmux.pane) {
        const r: Recipe = { ...s.recipe, tmux: { session: s.tmux.session, window: panes[0].window ?? null, pane: s.tmux.pane } };
        delete (r as any).adopted;
        this.saveRecipe(r);
        return { sessionId: s.sessionId, tmux: r.tmux, takenOver: true, restarted: false };
      }
    }
    // 0.26.17 (owner via Jarl, 6.12): a Longhall session that ended (closed, killed, its tmux session gone) resumes its
    // conversation (--resume) in a new longhall-* tmux session - no moveToTmux needed; without a transcript there is
    // nothing to resume
    const resumeEnded = !s.pid && !s.tmux && !!s.recipe && !s.recipe.adopted && !takeover;
    if (resumeEnded && !s.transcriptPath) throw new RpcError(ERR.STATE, 'the ended session has no transcript - nothing to resume');
    // 0.13.1: a session outside tmux (e.g. Terminal.app) can be moved into its own longhall-* tmux session (confirm + moveToTmux)
    const moving = !s.tmux || takeover;
    const takePane = takeover && s.tmux ? s.tmux.pane : null;
    const oldTmux = takeover && s.tmux ? s.tmux.session : null;
    if (moving && !takeover && !resumeEnded && !(p.moveToTmux && p.confirm)) throw new RpcError(ERR.STATE, 'session does not run in tmux - restart impossible (moveToTmux + confirm moves it into tmux)');
    if (moving && !s.pid && !resumeEnded) throw new RpcError(ERR.STATE, 'session outside tmux has no live process - nothing to move');
    const ch = p.changes || {};
    if (ch.permissionMode === 'bypassPermissions') throw new RpcError(ERR.PARAMS, 'bypassPermissions is forbidden');
    // 1. idle
    // 0.18.22: a session waiting for the user (a question, a permission or a plan, or any dialog on its screen) is
    // refused at once - waiting here held the caller until its HTTP client gave up (UND_ERR_HEADERS_TIMEOUT), and a
    // restart would drop the open question. A working session is waited for up to 240 s by default, under the 300 s
    // a client (Node fetch) waits for the answer's headers.
    if (s.pid && (s.state === 'permission' || s.dialog)) {
      throw new RpcError(ERR.DIALOG_OPEN, `The session is waiting for the user (${s.dialog ? DIALOG_LABEL[s.dialog.kind] || 'dialog' : 'question or permission'}${s.dialog?.question ? `: "${s.dialog.question}"` : ''}). Nothing was restarted - restart it after the user answers.`, { sessionId: s.sessionId, dialog: s.dialog ?? null, state: s.state });
    }
    const t0 = Date.now();
    const waitSec = p.timeoutSec ?? 240;
    const timeout = waitSec * 1000;
    let cur = s;
    while (cur.pid && (cur.state === 'working' || cur.state === 'permission')) {
      if (Date.now() - t0 > timeout) throw new RpcError(ERR.TIMEOUT, `session did not become idle within ${waitSec} s (state ${cur.state}) - nothing was restarted; try again after its turn`);
      await sleep(1000);
      cur = await this.resolve(s.sessionId);
    }
    // 2. draft from the input box
    let draft: { text: string | null } = { text: null };
    if (cur.pid && cur.tmux) { try { const sc = await this.screenOf(cur.tmux!.pane, true); draft = { text: sc?.input.present ? sc.input.draft : null }; } catch {} }
    // 3. recipe
    const base: Recipe = cur.recipe ? { ...cur.recipe } : {
      cwd: cur.cwd || HOME, name: cur.name || cur.sessionId.slice(0, 8), sessionId: cur.sessionId, machine: this.cfg.name,
      remoteControl: !!cur.remoteControl, model: null, effort: null, permissionMode: null, adopted: true, createdAt: new Date().toISOString(),
    };
    for (const k of ['model', 'effort', 'permissionMode', 'name', 'remoteControl', 'extraArgs', 'role', 'roleMode'] as const) if (ch[k] !== undefined) (base as any)[k] = ch[k];
    if (resumeEnded && !existsSync(base.cwd)) throw new RpcError(ERR.STATE, `the session's directory ${base.cwd} is gone (a removed worktree?) - nothing to resume`);
    if (takeover) delete (base as any).adopted;
    // 0.15.1: a routine run keeps skip-permissions and its environment across a restart when the agent's own recipe
    // carries a valid routine marker (written by a scheduler create; `changes` can never add these fields - neither
    // here nor in the hub); otherwise, e.g. an adopted session, they are dropped (0.15.0 always dropped skip, and the
    // run then hung on the first permission prompt until its timeout)
    const routineRecipe = !!cur.recipe && !cur.recipe.adopted && validRoutineMarker(base.routine);
    const droppedSkip = !!base.skipPermissions && !routineRecipe;
    if (droppedSkip) { base.skipPermissions = false; }
    if (!routineRecipe && base.env) delete base.env;
    validateRecipe(base);
    // 0.24.0: a restart stays on the account the session started on (the recipe's profile)
    if (base.profile) this.profileFor(base);
    // 0.16.17: a session started before the team MCP gets it on its restart (the hub sends a token only then)
    let workerAdded = false;
    if (p.workerMcp && cur.recipe && !cur.recipe.adopted && !(base.workerMcp && existsSync(base.workerMcp))) { base.workerMcp = this.writeWorkerMcp(cur.sessionId, p.workerMcp); workerAdded = !!base.workerMcp; }
    // 0.23.15: a coordinator started before the agent gave it the Longhall MCP server gets it on its restart; a
    // session that is no coordinator any more loses it
    if (cur.recipe && !cur.recipe.adopted) this.syncCoordinatorMcp(base, p.workerMcp?.url);
    const roleNotes: string[] = [];
    const opts = this.buildOpts(true, roleNotes);
    if ((base as any).hooksSettings) opts.settingsPath = (base as any).hooksSettings;
    opts.settingsPath = this.sessionSettingsFile(base, opts.settingsPath);
    const cmd = buildCommand(base, opts);
    // 4. stop the process
    let pane: string;
    let tmuxSession: string;
    if (moving) {
      // a new longhall-* tmux session with a shell in the session directory (unique name)
      // an ended session gets its old tmux name back when it is free
      const old = resumeEnded ? s.recipe!.tmux?.session || '' : '';
      const stem = old.startsWith('longhall-') && !(await tm.hasSession(old)) ? old : tmuxNameFor(base.name);
      tmuxSession = stem;
      for (let i = 2; await tm.hasSession(tmuxSession); i++) tmuxSession = `${stem}-${i}`;
      pane = await tm.newSession(tmuxSession, base.cwd);
    } else {
      const procs = listProcesses();
      const oldPane = (await tm.listPanes()).find(x => x.paneId === cur.tmux!.pane);
      pane = cur.tmux!.pane;
      tmuxSession = cur.tmux!.session;
      const panePidIsClaude = oldPane ? isClaudeArgs(procs.get(oldPane.panePid)?.args || '') : false;
      if (!cur.recipe || panePidIsClaude) {
        // unmanaged session or claude without a shell: first a new window with a shell
        pane = await tm.newWindow(cur.tmux!.session, base.cwd, 'cc');
      }
    }
    if (cur.pid) await this.stopProcess(cur.pid);
    // takeover: the old pane (shell or the dead claude pane) goes away; a session it was the last pane of ends with it
    if (takePane && oldTmux !== tmuxSession) await tm.killPane(takePane);
    // one conversation = one process: make sure nobody else holds this conversation
    for (let i = 0; i < 20; i++) {
      const other = this.readRegistry().find(r => r.sessionId === cur.sessionId && alive(r.pid) && isClaudeArgs(listProcesses().get(r.pid)?.args || ''));
      if (!other) break;
      if (i === 19) throw new RpcError(ERR.STATE, `conversation ${cur.sessionId} still runs in process ${other.pid}`);
      await sleep(500);
    }
    // 5. start with --resume
    await sleep(500);
    const panes = await tm.listPanes();
    const np = panes.find(x => x.paneId === pane);
    base.tmux = { session: tmuxSession, window: np?.window ?? null, pane };
    this.saveRecipe(base);
    this.setState(cur.sessionId, { state: 'unknown' }, 'restart');
    // the old status line and mode from the previous process are stale
    const st = this.states.get(cur.sessionId);
    if (st) { st.statusline = null; st.startedAt = new Date().toISOString(); st.model = base.model ?? null; st.effort = base.effort ?? null; st.permissionMode = base.permissionMode ?? null; }
    const tStart = Date.now();
    await tm.sendLiteral(pane, cmd);
    await tm.sendKeys(pane, 'Enter');
    const started = await this.waitForStart(cur.sessionId, pane, false, 45000, !!base.skipPermissions);
    if (started.started && p.restoreDraft && draft.text) {
      await sleep(800);
      const sc = await this.screenOf(pane, true);
      if (sc?.input.present && !sc.dialog) await tm.pasteText(pane, draft.text);
    }
    return { sessionId: cur.sessionId, tmux: base.tmux, command: cmd, ...(workerAdded ? { workerMcp: true } : {}), draft: draft.text, waitedIdleMs: tStart - t0, movedToTmux: moving && !resumeEnded, resumed: resumeEnded, takenOver: takeover, ...(droppedSkip || roleNotes.length ? { notes: [...(droppedSkip ? ['skip-permissions dropped on restart (only routine runs started by the scheduler skip permissions)'] : []), ...roleNotes] } : {}), ...(base.skipPermissions ? { skipPermissions: true } : {}), ...started };
  }

  private async stopProcess(pid: number) {
    try { process.kill(pid, 'SIGTERM'); } catch {}
    for (let i = 0; i < 40; i++) { if (!alive(pid)) return; await sleep(250); }
    try { process.kill(pid, 'SIGKILL'); } catch {}
    for (let i = 0; i < 20; i++) { if (!alive(pid)) return; await sleep(250); }
    throw new RpcError(ERR.STATE, `process ${pid} did not exit`);
  }

  /** Kills a managed session (the whole longhall-* tmux session). Never touches unmanaged ones. */
  async sessionsKill(p: { sessionId: string; removeWorktree?: boolean }) {
    const s = await this.resolve(p.sessionId);
    if (!s.recipe || s.recipe.adopted) throw new RpcError(ERR.STATE, 'kill only works for sessions created by Longhall');
    const tname = s.recipe.tmux?.session;
    if (!tname || !tname.startsWith('longhall-')) throw new RpcError(ERR.STATE, 'tmux session outside the longhall-* namespace');
    if (s.pid) await this.stopProcess(s.pid).catch(() => {});
    if (await tm.hasSession(tname)) await tm.killSession(tname);
    this.setState(s.sessionId, { state: 'ended' }, 'sessions.kill');
    try { unlinkSync(join(stateDir(), 'settings', `${s.sessionId}.json`)); } catch {}
    // worktree: removed only when clean (a branch with commits stays in the repo); a dirty one stays for the user to decide
    let worktree: any = null;
    const w = s.recipe.worktreeInfo;
    if (w && !(w as any).removedAt && p.removeWorktree !== false) {
      worktree = await removeWorktree(w, false).catch((e: any) => ({ removed: false, reason: String(e?.message || e) }));
      if (worktree.removed) { s.recipe.worktreeInfo = { ...w, removedAt: new Date().toISOString() } as any; this.saveRecipe(s.recipe); }
    }
    return { ok: true, sessionId: s.sessionId, tmux: tname, worktree };
  }

  // ---------- hooks ----------

  setState(sessionId: string, patch: Partial<HookState>, event: string) {
    const { state, changed } = this.states.upsert(sessionId, { ...patch, lastEvent: event });
    if (changed) this.broadcast('session.state', { sessionId, state: state.state, permissionMode: state.permissionMode, model: state.model, effort: state.effort, event, at: state.stateAt });
    return state;
  }

  async onHookEvent(c: Client | null, p: { event: string; payload: any; ppid?: number; waitSec?: number | null; requestKey?: string; startedAt?: number; resumed?: boolean; agySession?: string | null }) {
    const ev = p.event;
    if (ev === 'AgyPreToolUse' || ev === 'AgyPreInvocation') return this.onAgyHook(c, p);
    const d = p.payload || {};
    const sid: string | null = d.session_id || null;
    let pid: number | null = null;
    // a process started after the shared `ps` (a new session's first hooks) is not in it - then a fresh one
    if (p.ppid) { try { let procs = listProcesses(); if (!procs.has(p.ppid)) procs = listProcesses(true); pid = claudeAncestor(procs, p.ppid); } catch {} }
    logEvent({ at: new Date().toISOString(), event: ev, pid, payload: clipPayload(d) });
    if (!sid) return { output: null };
    const common: Partial<HookState> = { cwd: d.cwd, transcriptPath: d.transcript_path, permissionMode: d.permission_mode, pid: pid ?? undefined, model: typeof d.model === 'string' ? d.model : d.model?.id, effort: typeof d.effort === 'string' ? d.effort : d.effort?.level };
    switch (ev) {
      case 'SessionStart': {
        // 0.29.6: a compaction (source "compact", often in the middle of a turn) shrinks the context of the same process:
        // the session keeps its state and start time. Before, it became idle until the Stop of that turn, and the panel
        // showed neither the working marker nor the command in progress.
        if (d.source === 'compact') { this.setState(sid, { ...common, source: d.source }, ev); return { output: null }; }
        this.setState(sid, { ...common, state: 'idle', source: d.source, startedAt: new Date().toISOString(), ...(d.source === 'clear' ? { clearedAt: new Date().toISOString() } : {}) }, ev);
        // Claude can restore its original appended system prompt even when --resume supplied a new prompt file.
        if (d.source === 'resume' && /^[0-9a-f-]{36}$/i.test(sid)) {
          const snapshot = readSkillLaunch(stateDir(), this.loadRecipe(sid)?.skillLaunch);
          if (snapshot) {
            const additionalContext = 'Use the following current skill mapping for this resumed session. It replaces all earlier Longhall skill mappings.\n' +
              (skillInstructions(snapshot) || 'There are no mapped library skills in this session.');
            return { output: { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } } };
          }
        }
        return { output: null };
      }
      case 'UserPromptSubmit': this.queue.cancelForSession(sid, 'new-prompt'); this.setState(sid, { ...common, state: 'working' }, ev); return { output: null };
      case 'Stop': this.queue.cancelForSession(sid, 'stop'); this.setState(sid, { ...common, state: 'idle' }, ev); this.schedulePending(sid); return { output: null };
      case 'SessionEnd': this.queue.cancelForSession(sid, 'session-end'); this.setState(sid, { ...common, state: 'ended' }, ev); return { output: null };
      case 'Notification': {
        const nt = d.notification_type;
        const st: SessionStateName | undefined = nt === 'idle_prompt' ? 'waiting' : nt === 'permission_prompt' ? 'permission' : undefined;
        this.setState(sid, { ...common, state: st }, ev);
        if (st === 'waiting') this.schedulePending(sid);
        return { output: null };
      }
      case 'PermissionRequest':
      case 'Elicitation':
      case 'PreToolUse': {
        if (ev === 'PreToolUse' && !this.queuePreToolUse(d)) { this.setState(sid, { ...common }, ev); return { output: null }; }
        // a session has at most one permission dialog at a time: older requests of this session are stale
        // (answered in the terminal - the hook is not killed then, it waits until Stop or its limit)
        this.queue.cancelForSession(sid, 'superseded');
        // 0.16.9: up to the hooks' Claude Code timeout (24 h + 2 min) minus a minute; was 590 s
        let waitMs = Math.min(BLOCKING_HOOK_TIMEOUT_SEC - 60, Math.max(1, p.waitSec ?? this.cfg.permissionWaitSec)) * 1000;
        // 0.16.9: a hook reconnected after an agent restart: the same request (key = id), only the time left
        const resumed = typeof p.requestKey === 'string' && Number.isFinite(p.startedAt);
        if (resumed) waitMs = Math.max(1000, waitMs - Math.max(0, Date.now() - Number(p.startedAt)));
        this.setState(sid, { ...common, state: 'permission' }, ev);
        // 0.16.1: the text Claude wrote in this turn before asking, from the screen (not in the transcript yet); the
        // hook often comes before the terminal shows it, so it is read again (up to ~35 s) and added to the request
        const lead = ev === 'Elicitation' ? null : await this.leadOf(sid);
        const { id, result } = this.queue.add({
          event: ev, sessionId: sid, cwd: d.cwd ?? null,
          toolName: ev === 'Elicitation' ? (d.mcp_server_name ? `mcp:${d.mcp_server_name}` : 'elicitation') : (d.tool_name ?? null),
          toolInput: ev === 'Elicitation' ? { message: d.message, requested_schema: d.requested_schema, mode: d.mode, url: d.url } : (d.tool_input ?? null),
          suggestions: Array.isArray(d.permission_suggestions) ? d.permission_suggestions : null,
          permissionMode: d.permission_mode ?? null,
          lead,
          raw: d,
        }, waitMs, resumed ? { id: p.requestKey, createdAt: Number(p.startedAt) } : {});
        if (resumed && p.resumed) this.log(`hook: ${sid.slice(0, 8)} request ${id} resumed after the agent restarted`);
        // 0.16.20: after the quick retries a few slower ones (the window may be enlarged again only after 15 s): a card
        // must not stay without the text Claude wrote above the question
        if (ev !== 'Elicitation' && !lead) void (async () => {
          for (const wait of [...Array(10).fill(300), 2000, 5000, 9000, 16000]) {
            await sleep(wait);
            if (!this.queue.get(id)) return;
            const l = await this.leadOf(sid);
            if (l) { this.queue.setLead(id, l); return; }
          }
        })();
        // 0.23.4: a hook killed by the interrupt of "answer on another model" leaves no expired card behind
        if (c) (c as any).onClose = () => this.queue.cancel(id, this.answeringOnModel.has(id) ? 'answer-on-model' : 'hook-closed');
        const out = await result;
        if (c) (c as any).onClose = null;
        logEvent({ at: new Date().toISOString(), event: `${ev}.result`, id, output: out });
        return { output: out };
      }
      default:
        this.setState(sid, common, ev);
        return { output: null };
    }
  }

  /**
   * Claude's text of the current turn on the session screen (turnLead); null without a tmux pane. 0.16.3: in the
   * fullscreen TUI (alternate screen, no scrollback) a long text above the dialog is cut at the top of the screen, so
   * the window is enlarged for a moment and read again (tm.captureExpanded) - when the text is cut, or always for a
   * session nobody has attached in tmux (wider = paragraphs not wrapped). Only once the dialog is on the screen.
   */
  private leadExpandedAt = new Map<string, number>();
  /** 0.16.3: the turn text above a TUI dialog with no live Longhall request, per session and dialog (computed once) */
  private dialogLeads = new Map<string, { key: string; lead: string | null; retryAt: number }>();
  private dialogLeadBusy = new Set<string>();

  /**
   * The text above a TUI dialog that has no live Longhall request (it expired, or the session has no hooks): the
   * panel shows the dialog as a banner, and the text Claude wrote before it - not in the transcript until the answer -
   * above it. Read in the background (never blocks the session list), once per dialog; an empty read is retried.
   */
  private dialogLeadFor(sid: string, pane: string, d: ParsedDialog): string | null {
    const key = d.baseId || d.id;
    const c = this.dialogLeads.get(sid);
    if (c && c.key === key && (c.lead || Date.now() < c.retryAt)) return c.lead;
    if (this.queue.list().some((q: any) => q.sessionId === sid)) return null; // a live request: the card has it
    if (!this.dialogLeadBusy.has(sid)) {
      this.dialogLeadBusy.add(sid);
      void this.leadOfPane(sid, pane).then(lead => {
        this.dialogLeads.set(sid, { key, lead, retryAt: Date.now() + 10e3 });
        if (this.dialogLeads.size > 200) this.dialogLeads.delete(this.dialogLeads.keys().next().value!);
      }, () => {}).finally(() => this.dialogLeadBusy.delete(sid));
    }
    return c && c.key === key ? c.lead : null;
  }
  private async leadOf(sid: string | null): Promise<string | null> {
    if (!sid) return null;
    try {
      const s = await Promise.race([this.resolve(sid), sleep(800).then(() => null)]);
      if (!s?.tmux) return null;
      return await this.leadOfPane(sid, s.tmux.pane);
    } catch { return null; }
  }

  /**
   * 0.16.20: one screen read per session at a time, and its text kept for a moment. The session list (dialogLeadFor)
   * and the hook of the request read the same screen within milliseconds; the first enlarged the window, the second
   * got the 15-second "already enlarged" guard and the bare visible screen, where the text was cut off - the question
   * card came without the text Claude wrote before it (seen with a list of six options above
   * a question, 10.11.2026: the panel showed only the question). Now the second reader waits for the first one's result.
   */
  private leadInflight = new Map<string, Promise<string | null>>();
  /** the last lead read per session, with the dialog it stood above (dialog fingerprint) */
  private leadRecent = new Map<string, { at: number; dialog: string; text: string }>();
  private leadOfPane(sid: string, pane: string): Promise<string | null> {
    const running = this.leadInflight.get(sid);
    if (running) return running;
    const p = this.readLeadOfPane(sid, pane).finally(() => this.leadInflight.delete(sid));
    this.leadInflight.set(sid, p);
    return p;
  }

  private async readLeadOfPane(sid: string, pane: string): Promise<string | null> {
    try {
      const plain = await Promise.race([tm.capture(pane, 3000), sleep(800).then(() => '')]);
      if (!plain) return null;
      const first = turnLeadInfo(plain);
      if (!DIALOG_FOOTER.test(plain.trimEnd().split('\n').slice(-12).join('\n'))) return first.text; // dialog not drawn yet: the caller retries
      const dlg = parseDialog(plain);
      const dialog = dlg ? (dlg.baseId || dlg.id) : '';
      const keep = (text: string | null) => {
        if (text && dialog) { this.leadRecent.set(sid, { at: Date.now(), dialog, text }); if (this.leadRecent.size > 200) this.leadRecent.delete(this.leadRecent.keys().next().value!); }
        return text;
      };
      // a lead read for this same dialog a moment ago (only the same dialog: never the text above an earlier question)
      const recent = () => { const r = this.leadRecent.get(sid); return r && dialog && r.dialog === dialog && Date.now() - r.at < 10 * 60e3 ? r.text : null; };
      const g = await tm.paneGeometry(pane);
      if (!g?.alt || (first.complete && g.attached > 0)) return keep(first.complete ? first.text : pickLead(first.text, recent()));
      // once per dialog: the retries after an empty lead must not resize the window again and again
      const last = this.leadExpandedAt.get(sid) || 0;
      if (Date.now() - last < 15000) return keep(pickLead(first.text, recent()));
      this.leadExpandedAt.set(sid, Date.now());
      if (this.leadExpandedAt.size > 200) this.leadExpandedAt.clear();
      const big = await tm.captureExpanded(pane, { done: x => turnLeadInfo(x).complete });
      // null = another expansion of this pane runs (or the pane is gone): what was read for this dialog is better
      if (!big) return keep(pickLead(first.text, recent()));
      const second = turnLeadInfo(big);
      if (second.text && (second.complete || !first.text || second.text.length >= first.text.length)) {
        if (!first.complete) this.log(`lead: ${sid.slice(0, 8)} read from an enlarged screen (${second.text.length} chars, ${second.complete ? 'complete' : 'still cut'}; the visible screen had ${first.text?.length ?? 0})`);
        return keep(second.text);
      }
      return keep(pickLead(first.text, recent()));
    } catch { return null; }
  }

  /** PreToolUse is queued only for AskUserQuestion/ExitPlanMode and only when enabled in the config. */
  private queuePreToolUse(d: any): boolean {
    const raw = (() => { try { return JSON.parse(readFileSync(configPath(), 'utf8')); } catch { return {}; } })();
    const list: string[] = raw.preToolUseQueue || [];
    return list.includes(d.tool_name);
  }

  onStatusline(p: { payload: any; ppid?: number }) {
    const d = p.payload || {};
    const sid = d.session_id;
    if (!sid) return;
    const model = d.model?.id ?? null;
    const effort = d.effort?.level ?? null;
    const prev = this.states.get(sid)?.statusline;
    const extra: any = {};
    for (const k of ['permission_mode', 'permissionMode', 'mode', 'output_style', 'version']) if (d[k] !== undefined) extra[k] = d[k];
    if (!prev || prev.model !== model || prev.effort !== effort || JSON.stringify(prev.extra || {}) !== JSON.stringify(extra)) {
      logEvent({ at: new Date().toISOString(), event: 'Statusline', payload: clipPayload(d) });
    }
    const patch: Partial<HookState> = { statusline: { model, effort, at: new Date().toISOString(), extra, context: parseStatuslineContext(d.context_window) }, cwd: d.cwd, transcriptPath: d.transcript_path };
    if (typeof d.permission_mode === 'string') patch.permissionMode = d.permission_mode;
    const { state, changed } = this.states.upsert(sid, patch);
    if (changed || !prev || prev.model !== model || prev.effort !== effort) this.broadcast('session.state', { sessionId: sid, state: state.state, model, effort, permissionMode: state.permissionMode, event: 'Statusline', at: new Date().toISOString() });
  }

  async permissionsRespond(p: { id: string; decision: Decision; message?: string; updatedInput?: any; answers?: string[]; destination?: string; rules?: string[]; mode?: string; model?: string | null; notes?: (string | null)[] }) {
    if (p.mode !== undefined && !PLAN_EXIT_MODES.includes(p.mode)) throw new RpcError(ERR.PARAMS, `mode: one of ${PLAN_EXIT_MODES.join(', ')} (bypassPermissions forbidden)`);
    if (!['allow', 'deny', 'allow_always'].includes(p.decision)) throw new RpcError(ERR.PARAMS, 'decision: allow | deny | allow_always');
    const req = this.queue.get(p.id);
    if (!req) throw new RpcError(ERR.NOT_FOUND, `no pending request ${p.id}`);
    // 0.23.4: the form is being answered on another model (its turn is being interrupted): never a second answer
    if (this.answeringOnModel.has(p.id)) throw new RpcError(ERR.STATE, `request ${p.id} is being answered on another model`);
    if (p.model !== undefined && p.model !== null) return this.answerOnModel(req, p);
    let updatedInput = p.updatedInput;
    if (p.answers && req.toolName === 'AskUserQuestion') updatedInput = askUserQuestionInput(req.toolInput, p.answers);
    // 0.18.12: the terminal dialog of this request before the answer (checked afterwards: it must go away)
    const before = await this.requestDialog(req);
    let output: any;
    try {
      output = this.queue.respond(p.id, p.decision, { message: p.message, updatedInput, destination: p.destination, rules: p.rules, mode: p.mode }, 'cli');
      if (req.toolName === 'ExitPlanMode' && p.decision !== 'deny' && req.sessionId) this.setState(req.sessionId, { permissionMode: p.mode || 'default' }, 'permissions.respond');
    } catch (e: any) { throw new RpcError(ERR.PARAMS, String(e?.message || e)); }
    // 0.26.21: until Claude Code closes it (or verifyApplied finds it stayed), the answered dialog is not reported as a
    // new one; the pane's cached capture (taken by requestDialog above, still with the dialog) is dropped
    if (req.sessionId) {
      this.answered.set(req.sessionId, { req, baseId: before?.dialog.baseId ?? null, until: Date.now() + this.verifyDelaysMs.reduce((a, b) => a + b, 0) + 1500 });
      if (this.answered.size > 200) this.answered.delete(this.answered.keys().next().value!);
      if (before) this.screens.delete(before.pane);
    }
    if (before) void this.verifyApplied(req, before, { decision: p.decision, message: p.message ?? null, answers: Array.isArray(p.answers) ? p.answers : null });
    return { ok: true, id: p.id, output };
  }

  // ---------- answer a question on another model (0.23.4, contract C2 section 5) ----------

  /** ids of question forms being answered on another model: their hook's end is not an expired card, no second answer */
  answeringOnModel = new Set<string>();
  /** how long the interrupt may take to end the waiting hook or close the terminal dialog */
  answerInterruptMs = 6000;
  /** how long the session may take to become idle after the interrupt */
  answerIdleMs = 20_000;
  answerPollMs = 250;

  /** Escape into the session's TUI (the same key as sessions.interrupt). */
  async pressInterrupt(pane: string) { await tm.sendKeys(pane, 'Escape'); }

  /**
   * 0.23.4: POST .../permissions/:id/respond with `model`: an AskUserQuestion form of a Claude Code session answered on
   * another model. The waiting turn does not continue; in one operation under the session's keyboard lock (no queued
   * change and no message types into the TUI meanwhile):
   *  1. interrupt: Escape. Confirmed when the waiting hook ends (Claude Code kills a PreToolUse hook with the turn) or
   *     the request's terminal dialog closes (PermissionRequest: Escape rejects it and ends the turn); the request then
   *     leaves the queue without an expired card. Not confirmed: nothing else is done, the form stays answerable.
   *  2. idle: the input box on the screen, no dialog (at most answerIdleMs); a draft is cleared and returned.
   *  3. model: the /model menu, "this session only" (as for an idle session from the status line). A queued model
   *     change is replaced by this one; the rest of the queue stays as it is.
   *  4. message: one user message with the answers (composeAnswerMessage), through the normal send path.
   * A failed model step still sends the answers on the current model (mode resent-same-model).
   */
  async answerOnModel(req: PendingRequest, p: { id: string; decision: string; answers?: string[]; notes?: (string | null)[]; model?: string | null }) {
    const model = typeof p.model === 'string' ? p.model.trim() : '';
    if (req.toolName !== 'AskUserQuestion' || (req.event !== 'PreToolUse' && req.event !== 'PermissionRequest') || !req.sessionId) throw new RpcError(ERR.PARAMS, ANSWER_ON_MODEL_ONLY);
    if (!model || model.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9 ._:\[\]()-]*$/.test(model)) throw new RpcError(ERR.PARAMS, 'model: a model as the session\'s /model menu offers it (e.g. sonnet, opus, claude-sonnet-5-5)');
    if (p.decision !== 'allow') throw new RpcError(ERR.PARAMS, 'model: only with the answers (decision allow)');
    if (!Array.isArray(p.answers) || !p.answers.length || !p.answers.some(a => typeof a === 'string' && a.trim())) throw new RpcError(ERR.PARAMS, 'answers: the answers to the questions (one entry per question)');
    if (p.notes !== undefined && (!Array.isArray(p.notes) || p.notes.some(n => n !== null && typeof n !== 'string'))) throw new RpcError(ERR.PARAMS, 'notes: one note (or null) per question');
    let message: string;
    try { message = composeAnswerMessage(req.toolInput, p.answers.map(a => String(a ?? '')), p.notes || []); }
    catch (e: any) { throw new RpcError(ERR.PARAMS, String(e?.message || e)); }
    const s0 = await this.resolve(req.sessionId);
    if ((s0.tool && s0.tool !== 'claude') || this.codex.isOwned(s0.sessionId)) throw new RpcError(ERR.PARAMS, ANSWER_ON_MODEL_ONLY);
    const pane = this.requirePane(s0);
    const sid = s0.sessionId;
    this.answeringOnModel.add(req.id);
    let released = false;
    const release = () => { if (!released) { released = true; this.answeringOnModel.delete(req.id); } };
    try {
      return await this.withSessionLock(sid, async () => {
        const steps: { step: 'interrupt' | 'idle' | 'model' | 'message'; ok: boolean; detail?: string }[] = [];
        // 1. interrupt
        const before = await this.requestDialog(req);
        await this.pressInterrupt(pane);
        let interrupted = false;
        for (const end = Date.now() + this.answerInterruptMs; Date.now() < end;) {
          if (!this.queue.get(req.id)) { interrupted = true; break; }
          if (before) {
            const sc = await this.screenOf(pane, true).catch(() => null);
            if (sc && (!sc.dialog || sc.dialog.baseId !== before.dialog.baseId)) { interrupted = true; break; }
          }
          await sleep(this.answerPollMs);
        }
        if (!interrupted) {
          release();
          steps.push({ step: 'interrupt', ok: false, detail: `the turn did not stop within ${this.answerInterruptMs / 1000} s (the question is still waiting)` });
          this.log(`answer on model: ${sid.slice(0, 8)} request ${req.id} - interrupt not confirmed, form left open`);
          throw new RpcError(ERR.INTERRUPT_FAILED, 'The turn could not be interrupted: nothing else was done and the question is still open.', { steps });
        }
        // the request leaves the queue without a decision and without an expired card (the dialog is gone)
        if (this.queue.get(req.id)) this.queue.cancel(req.id, 'answer-on-model');
        this.queue.clearExpired(sid);
        release();
        this.setState(sid, { state: 'idle' }, 'interrupt');
        steps.push({ step: 'interrupt', ok: true, detail: before ? 'the terminal dialog was closed' : 'the waiting hook ended' });
        // 2. idle
        let idle = false, draft: string | null = null, why = 'no screen';
        for (const end = Date.now() + this.answerIdleMs; ;) {
          const s = await this.resolve(sid).catch(() => null);
          const sc = s ? await this.screenOf(pane, true).catch(() => null) : null;
          why = !s ? 'session not found' : s.state === 'working' || s.state === 'permission' ? `session is ${s.state}` : !sc ? 'could not read the session screen' : sc.dialog ? 'a dialog is open in the terminal' : !sc.input.present ? 'no input box on the session screen' : '';
          if (!why) { idle = true; draft = sc!.input.draft || null; break; }
          if (Date.now() >= end) break;
          await sleep(this.answerPollMs);
        }
        steps.push(idle ? { step: 'idle', ok: true } : { step: 'idle', ok: false, detail: `not idle within ${this.answerIdleMs / 1000} s: ${why}` });
        // 3. model (only on an idle screen: keys never go into a dialog or a running turn)
        let modelOk = false;
        if (idle) {
          try {
            const s = await this.resolve(sid);
            if (draft) await this.prepareInput(s, pane); // a draft in the box would garble /model; it is returned
            const r: any = await this.setModelSessionOnly(s, pane, model);
            modelOk = !!r?.verified;
            steps.push(modelOk ? { step: 'model', ok: true, detail: r.label ? `switched to ${r.label} for this session` : 'switched for this session' } : { step: 'model', ok: false, detail: r?.reason || `${model} was not confirmed` });
            // this request's model replaces a queued model change; the rest of the queue stays as it is
            if (modelOk) this.dropPending(sid, ['model']);
          } catch (e: any) { steps.push({ step: 'model', ok: false, detail: String(e?.message || e) }); }
        } else steps.push({ step: 'model', ok: false, detail: 'skipped: the session did not become idle' });
        // 4. the answers as one message (on the current model when the switch failed)
        try {
          await this.sessionsSendNow({ sessionId: sid, text: message }, null);
          steps.push({ step: 'message', ok: true });
        } catch (e: any) {
          steps.push({ step: 'message', ok: false, detail: String(e?.message || e) });
          this.log(`answer on model: ${sid.slice(0, 8)} request ${req.id} - interrupted, but the answers were not sent: ${e?.message || e}`);
          throw new RpcError(ERR.ANSWER_NOT_SENT, 'The turn was interrupted, but the message with the answers was not sent: put it into the session yourself.', { message, steps, model: modelOk ? model : null, ...(draft ? { draft } : {}) });
        }
        this.log(`answer on model: ${sid.slice(0, 8)} request ${req.id} -> ${model} (${modelOk ? 'switched' : 'not switched'}), answers sent`);
        return { ok: true, id: req.id, mode: modelOk ? 'resent' : 'resent-same-model', model, steps, ...(draft ? { draft } : {}) };
      });
    } finally { release(); }
  }

  /**
   * 0.26.21: requests answered through the hub, per session, until Claude Code closes their terminal dialog. The session
   * list's screen (cached 1.5 s, the list shared 1 s) still showed the answered question for a few seconds and every
   * client took it for a new terminal dialog (the phone showed the question again and could notify twice).
   */
  private answered = new Map<string, { req: PendingRequest; baseId: string | null; until: number }>();
  /** The dialog on the session's screen is the one just answered (not reported): no new request of the session owns it and it is not kept as unapplied/expired. */
  private answeredDialog(sid: string, d: ParsedDialog | null | undefined): boolean {
    const e = this.answered.get(sid);
    if (!e || !d) return false;
    if (Date.now() > e.until) { this.answered.delete(sid); return false; }
    if (this.queue.list().some(r => r.sessionId === sid) || this.queue.expiredForDialog(sid, d)) return false;
    return e.baseId ? d.baseId === e.baseId : expiredMatches(e.req, d);
  }

  /** The request's dialog on its session's terminal screen right now (null: no pane, no dialog or another one). */
  private async requestDialog(req: PendingRequest): Promise<{ pane: string; dialog: ParsedDialog } | null> {
    if (!req.sessionId || req.event === 'Elicitation') return null;
    try {
      const s = await Promise.race([this.resolve(req.sessionId), sleep(800).then(() => null)]);
      if (!s?.tmux || s.tool === 'codex' || s.tool === 'antigravity') return null;
      const sc = await Promise.race([this.screenOf(s.tmux.pane, true), sleep(1500).then(() => null)]);
      return sc?.dialog && expiredMatches(req, sc.dialog) ? { pane: s.tmux.pane, dialog: sc.dialog } : null;
    } catch { return null; }
  }

  /**
   * 0.18.12: Claude Code may not take a decision the hook delivered (seen 19.11.2026: a Deny with a
   * reason after 2 h of waiting - the dialog stayed in the terminal and the reason was lost). For ~8 s after the
   * answer the screen is read again; when the same dialog is still there (and no new request of the session explains
   * it), the request is kept as "unapplied" with the decision: the panel shows the terminal dialog with a warning and
   * the user's text instead of quietly dropping the card.
   */
  verifyDelaysMs = [1500, 1500, 2000, 3000];
  private async verifyApplied(req: PendingRequest, before: { pane: string; dialog: ParsedDialog }, u: { decision: string; message: string | null; answers: string[] | null }) {
    const sid = req.sessionId!;
    // 0.26.21: the answered-dialog entry ends with the check (only the entry of this request: a later answer has its own)
    const done = () => { if (this.answered.get(sid)?.req.id === req.id) this.answered.delete(sid); };
    for (const ms of this.verifyDelaysMs) {
      await sleep(ms);
      if (this.queue.list().some(r => r.sessionId === sid)) return done(); // a new request: the dialog on the screen is its
      const sc = await this.screenOf(before.pane, true).catch(() => null);
      const d = sc?.dialog;
      if (!d || d.baseId !== before.dialog.baseId || !expiredMatches(req, d)) return done(); // closed (or another dialog)
    }
    done(); // the dialog stayed: shown again, with the unapplied decision
    if (!this.queue.markUnapplied(req, u)) return;
    this.log(`permission: ${sid.slice(0, 8)} request ${req.id} - Claude Code did not take the ${u.decision} (the terminal dialog still waits ${this.verifyDelaysMs.reduce((a, b) => a + b, 0) / 1000} s later)`);
    logEvent({ at: new Date().toISOString(), event: 'PermissionRequest.unapplied', id: req.id, sessionId: sid, decision: u.decision });
    this.broadcast('session.state', { sessionId: sid, state: 'permission', event: 'unapplied', at: new Date().toISOString() });
  }

  // ---------- MCP ----------

  private mcpDir(dir: string) {
    if (!dir || !dir.startsWith('/')) throw new RpcError(ERR.PARAMS, 'dir: absolute path');
    if (!existsSync(dir)) throw new RpcError(ERR.PARAMS, `directory does not exist: ${dir}`);
    return dir;
  }

  async mcpList(p: { dir: string }) {
    const dir = this.mcpDir(p.dir);
    const r = await run(this.cfg.claudePath, ['mcp', 'list'], { cwd: dir, timeout: 120000 });
    const servers: any[] = [];
    for (const l of r.stdout.split('\n')) {
      const m = /^(\S[^:]*?):\s+(.*?)\s+-\s+(.*)$/.exec(l.trim());
      if (m) servers.push({ name: m[1], target: m[2], status: m[3] });
    }
    return { dir, servers, raw: r.stdout, stderr: r.stderr, code: r.code, dirInfo: this.dirsList().find(x => x.path === dir) || null };
  }

  async mcpAdd(p: { dir: string; scope: string; name: string; config: any }) {
    const dir = this.mcpDir(p.dir);
    if (!['local', 'user', 'project'].includes(p.scope)) throw new RpcError(ERR.PARAMS, 'scope: local | user | project');
    if (!p.name || !/^[A-Za-z0-9_.-]+$/.test(p.name)) throw new RpcError(ERR.PARAMS, 'name: letters, digits, . _ -');
    if (!p.config || typeof p.config !== 'object') throw new RpcError(ERR.PARAMS, 'config: an object as in .mcp.json');
    const r = await run(this.cfg.claudePath, ['mcp', 'add-json', '--scope', p.scope, p.name, JSON.stringify(p.config)], { cwd: dir });
    if (r.code !== 0) throw new RpcError(ERR.INTERNAL, `claude mcp add-json: ${(r.stderr || r.stdout).trim()}`);
    return { ok: true, out: r.stdout.trim() };
  }

  async mcpRemove(p: { dir: string; scope: string; name: string }) {
    const dir = this.mcpDir(p.dir);
    if (!['local', 'user', 'project'].includes(p.scope)) throw new RpcError(ERR.PARAMS, 'scope: local | user | project');
    const r = await run(this.cfg.claudePath, ['mcp', 'remove', '--scope', p.scope, p.name], { cwd: dir });
    if (r.code !== 0) throw new RpcError(ERR.INTERNAL, `claude mcp remove: ${(r.stderr || r.stdout).trim()}`);
    return { ok: true, out: r.stdout.trim() };
  }

  // ---------- usage ----------

  /** Latest limit % readings from this machine's status line (tail of rate-limits.jsonl) - a cheap read for the routine scheduler. */
  limitsLatest(p: { n?: number }) {
    const n = Math.max(1, Math.min(Number(p.n) || 20, 500));
    const t = tailFile(join(stateDir(), 'rate-limits.jsonl'), 65536);
    const readings: any[] = [];
    // 0.24.0: only the default profile's lines (routine policies and calibration mean the machine's own account)
    if (t) for (const l of t.tail.split('\n')) { if (l.trim()) { try { const x = JSON.parse(l); if (!x.profile) readings.push(x); } catch {} } }
    return { machine: this.cfg.name, readings: readings.slice(-n), at: new Date().toISOString() };
  }

  /**
   * 0.15.1: one pre / post step of a Longhall routine run (routinesteps.mts). Arbitrary command execution, so only with
   * the scheduler's routine marker; the hub accepts the method only from its in-process routine scheduler (never HTTP,
   * raw RPC, service tokens or MCP). The log line names the routine and the command size, never the environment.
   */
  async routinesExec(p: any) {
    const e = stepParamsError(p);
    if (e) throw new RpcError(ERR.PARAMS, e);
    if (!existsSync(p.cwd)) throw new RpcError(ERR.PARAMS, `directory does not exist: ${p.cwd}`);
    const r = await execStep(p);
    this.log(`routine ${p.routine.name} run #${p.routine.runId}: step (${p.command.length} chars) in ${p.cwd} -> ${r.timedOut ? 'timed out' : r.signal ? `signal ${r.signal}` : `exit ${r.exitCode}`} after ${r.ms} ms`);
    return r;
  }

  /** 0.29.8: what the last delta answers of sessions.list and usage.report {raw} sent, per token (listdelta.mts) */
  private sessionsDelta = new SessionsDeltaState();
  private rawDelta = new RawDeltaState();

  async usageReport(p: { days?: number; raw?: boolean; delta?: boolean; since?: string }) {
    const days = Math.max(1, Math.min(Number(p.days) || 7, 120)); // 0.7.0: 120 days for the limit week history
    const collect = join(installDir(), 'collect.mjs');
    if (!existsSync(collect)) throw new RpcError(ERR.INTERNAL, `missing ${collect}`);
    let rateLog = '';
    try { rateLog = readFileSync(join(stateDir(), 'rate-limits.jsonl'), 'utf8'); } catch {}
    // 0.28.7: account profiles share ~/.claude/projects - the collector tags their sessions from a sessionId -> profile
    // map; a profile with its own projects directory is scanned separately and tagged whole
    const mapFile = join(stateDir(), 'usage-profile-map.json');
    let mapArgs: string[] = [];
    try {
      const map = profileSessionMap(this.profileSessions.entries(), this.allRecipes(), rateLog);
      if (Object.keys(map).length) { mkdirSync(stateDir(), { recursive: true }); writeFileSync(mapFile, JSON.stringify(map)); mapArgs = ['--profile-map', mapFile]; }
    } catch (e: any) { this.log(`usage: profile session map: ${e?.message || e}`); }
    const base = [collect, '--emit', '--since', `${days}d`, '--machine', this.cfg.name];
    const runs = [run(process.execPath, [...base, ...mapArgs], { timeout: 300000 })];
    const extra = ownProfileRoots(listProfiles().filter(x => !x.isDefault).map(x => ({ id: x.id, claudeDir: claudeConfigDir(x.id) })), join(HOME, '.claude', 'projects'));
    for (const x of extra) runs.push(run(process.execPath, [...base, '--root', x.root, '--profile', x.profile], { timeout: 300000 }));
    const rs = await Promise.all(runs);
    if (rs[0].code !== 0) throw new RpcError(ERR.INTERNAL, `collector: ${rs[0].stderr.trim()}`);
    const recs: any[] = [];
    rs.forEach((r, i) => {
      if (r.code !== 0) { this.log(`usage: collector for profile ${extra[i - 1].profile}: ${r.stderr.trim().slice(0, 200)}`); return; }
      for (const l of r.stdout.split('\n')) { if (!l) continue; try { recs.push(JSON.parse(l)); } catch {} }
    });
    if (p.raw) {
      // limit % log from this machine's status line (for calibration in longhall-server); only the owner's account
      const rateLimits: any[] = [];
      for (const l of rateLog.split('\n')) { if (l.trim()) { try { const x = JSON.parse(l); if (!x.profile) rateLimits.push(x); } catch {} } }
      // 0.29.8: `delta: true` = steps over the answer under `since` (same days), or a full answer with a token (listdelta.mts)
      if (p.delta === true) return { machine: this.cfg.name, ...this.rawDelta.answer(days, recs, rateLimits, p.since) };
      return { machine: this.cfg.name, days, records: recs, rateLimits };
    }
    const sessions = new Map<string, any>();
    const meta = new Map<string, any>();
    let stats: any = null;
    const limits: any[] = [];
    for (const x of recs) {
      if (x.t === 'session' && !x.agentId) meta.set(x.sid, x);
      else if (x.t === 'stats') { if (!x.profile) stats = x; }
      else if (x.t === 'limit') limits.push(x);
      else if (x.t === 'msg') {
        let s = sessions.get(x.sid);
        if (!s) { s = { sid: x.sid, ...(x.profile ? { profile: x.profile } : {}), msgs: 0, in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, subagentMsgs: 0, models: {} as Record<string, number>, entrypoint: x.entrypoint, first: x.ts, last: x.ts }; sessions.set(x.sid, s); }
        s.msgs++; s.in += x.in; s.cw5 += x.cw5; s.cw1h += x.cw1h; s.cr += x.cr; s.out += x.out;
        if (x.agentId) s.subagentMsgs++;
        s.models[x.model] = (s.models[x.model] || 0) + 1;
        if (x.ts < s.first) s.first = x.ts;
        if (x.ts > s.last) s.last = x.ts;
      }
    }
    const list = [...sessions.values()].map(s => ({ ...s, cwd: meta.get(s.sid)?.cwd ?? null, title: meta.get(s.sid)?.title ?? meta.get(s.sid)?.firstPrompt ?? null })).sort((a, b) => (b.out * 5 + b.in + b.cw5 + b.cw1h) - (a.out * 5 + a.in + a.cw5 + a.cw1h));
    return { machine: this.cfg.name, days, sessions: list, limits, stats };
  }
}

// ---------- helpers (exported for tests) ----------

/** Paths listed by Claude Code's "Allow external CLAUDE.md file imports?" dialog all lie inside one of `dirs` (0.15.5). */
export function externalImportsInside(screen: string, dirs: string[]): boolean {
  const lines = screen.split('\n');
  const i = lines.findIndex(l => /External imports:/i.test(l));
  if (i < 0) return false;
  const paths: string[] = [];
  for (const l of lines.slice(i + 1)) { const t = l.replace(/\x1b\[[0-9;]*m/g, '').trim(); if (!t) continue; if (!t.startsWith('/')) break; paths.push(t); }
  const roots = dirs.map(d => d.replace(/\/+$/, ''));
  return paths.length > 0 && paths.every(p => !p.split('/').includes('..') && roots.some(r => p === r || p.startsWith(r + '/')));
}

/** The Antigravity CLI binary: agent.json limits.agyPath, ~/.local/bin/agy, Homebrew, /usr/local, then PATH; null = not installed. */
export function agyBinary(configured?: string | null): string | null {
  const cands = [configured, join(HOME, '.local', 'bin', 'agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy', ...String(process.env.PATH || '').split(':').filter(Boolean).map(d => join(d, 'agy'))];
  for (const c of cands) if (c && existsSync(c)) return c;
  return null;
}

/**
 * 0.16.16: a pending permission request whose dialog is not on the screen (checked by the caller) is gone when, at
 * least 5 s after it came, Claude Code's registry left the waiting status after the request or the transcript got a
 * new entry after it (the tool ran). A dialog is never on screen before its hook, hence the 5 s; while a dialog is
 * open nothing is written, and a parallel tool's output with a dialog still open is excluded by the screen check.
 */
export function requestGone(createdAt: string, now: number, regStatus: string | null, regAt: number, activityAt: number | null): boolean {
  const at = Date.parse(createdAt);
  if (!Number.isFinite(at) || now - at < 5000) return false;
  const waiting = ['waiting', 'permission', 'needs_permission', 'needs_input', 'input'];
  if (regStatus && !waiting.includes(regStatus) && regAt > at + 1000) return true;
  return !!activityAt && activityAt > at + 2000;
}

export function mapRegistryStatus(s: string): SessionStateName {
  switch (s) {
    // 0.23.35: "shell" = the turn ended, a background shell still runs (before: an unknown state)
    case 'idle': case 'shell': return 'idle';
    case 'busy': case 'working': case 'running': case 'thinking': return 'working';
    case 'waiting': case 'needs_input': case 'input': return 'waiting';
    case 'permission': case 'needs_permission': return 'permission';
    case 'exited': case 'ended': case 'done': return 'ended';
    default: return 'unknown';
  }
}

/**
 * /clear state of a Claude Code session (0.14.0): a recipe moved by followClear, or SessionStart with source "clear"
 * from the hooks. `pending` = the panel asks for a new name, until it is answered (named or dismissed), for a day at
 * most, and only while the process runs. Only clears recorded by a 0.14 agent (`clearedAt`) ask - sessions cleared
 * before the upgrade do not all start asking at once.
 */
export function clearedInfo(recipe: Recipe | null, hs: HookState | undefined, isAlive: boolean, nowMs: number): SessionInfo['cleared'] {
  const at = recipe?.clearedFrom ? recipe.clearedAt || null : hs?.clearedAt || null;
  if (!at && !recipe?.clearedFrom) return null;
  const answered = !!(recipe?.clearedFrom ? recipe.clearNamedAt : hs?.clearAck);
  return { from: recipe?.clearedFrom ?? null, at, pending: isAlive && !answered && !!at && nowMs - Date.parse(at) < 24 * 3600e3 };
}

/** A session name: one line, no control characters, at most 100 characters. */
export function sanitizeName(s: string): string {
  return String(s).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).trim();
}

/** Last maxBytes of a file as text, starting at the first full line (null: no such file). */
export function tailFile(path: string, maxBytes: number): { size: number; mtime: string; tail: string; truncated: boolean } | null {
  let st;
  try { st = statSync(path); } catch { return null; }
  if (!st.isFile()) return null;
  const size = st.size;
  const len = Math.min(size, maxBytes);
  const buf = Buffer.alloc(len);
  const fd = openSync(path, 'r');
  try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
  let text = buf.toString('utf8');
  const truncated = len < size;
  if (truncated) { const i = text.indexOf('\n'); text = i >= 0 ? text.slice(i + 1) : ''; }
  return { size, mtime: st.mtime.toISOString(), tail: text, truncated };
}

export function lastLines(s: string, n: number) { return s.trimEnd().split('\n').slice(-n).join('\n'); }

/** Permission mode from the bottom of the TUI screen. null = not recognized (usually the default mode). */
export function detectModeFromScreen(screen: string): string | null {
  const t = screen.split('\n').slice(-8).join('\n');
  if (/accept edits on/i.test(t)) return 'acceptEdits';
  if (/plan mode on/i.test(t)) return 'plan';
  if (/bypass permissions on/i.test(t)) return 'bypassPermissions';
  if (/auto mode on/i.test(t)) return 'auto';
  if (/manual mode on/i.test(t)) return 'default';
  if (/don'?t ask (mode )?on/i.test(t)) return 'dontAsk';
  return 'default';
}

/** Level pointed at by the ▲ marker on the `/effort` slider (nearest label under the marker). */
export function parseEffortSlider(screen: string): string | null {
  const lines = screen.split('\n');
  for (let i = 1; i < lines.length; i++) {
    if (!/low\s+medium\s+high/.test(lines[i])) continue;
    const marker = lines.slice(Math.max(0, i - 2), i).map(l => [...l].indexOf('▲')).find(c => c >= 0);
    if (marker === undefined) return null;
    const chars = [...lines[i]];
    const text = chars.join('');
    let best: string | null = null, bestD = Infinity;
    for (const lv of ['low', 'medium', 'high', 'xhigh', 'max']) {
      const re = new RegExp(`(^|\\s)${lv}(\\s|$)`);
      const m = re.exec(text);
      if (!m) continue;
      const start = [...text.slice(0, m.index + m[1].length)].length;
      const d = Math.abs(marker - (start + lv.length / 2));
      if (d < bestD) { bestD = d; best = lv; }
    }
    return best;
  }
  return null;
}

/** `/model` menu rows: "❯ 2. Sonnet ✔   Sonnet 5.5 · ..." */
/** 0.16.11: Claude Code's question before switching the model of a cached conversation. */
/** 0.23.4: the refusal for `model` on anything but a question form of a Claude Code session. */
/** 0.23.4: errors of the role file calls as RPC errors (not found, or bad parameters). */
function roleCall<T>(f: () => T): T {
  try { return f(); } catch (e: any) { throw new RpcError(e?.notFound ? ERR.NOT_FOUND : ERR.PARAMS, String(e?.message || e)); }
}

export const ANSWER_ON_MODEL_ONLY = 'model: only with a question form of a Claude Code session';

/**
 * 0.23.4: the user message that carries the answers of an AskUserQuestion form whose turn was interrupted to switch
 * the model (contract C2 section 5). `answers` as permissions.respond takes them (per question: option numbers or
 * labels separated by commas, or typed text); `notes` one per question (empty = none).
 */
export function composeAnswerMessage(toolInput: any, answers: string[], notes: (string | null)[] = []): string {
  const qs: any[] = Array.isArray(toolInput?.questions) ? toolInput.questions : [];
  const labels = askUserQuestionInput(toolInput, answers).answers as Record<string, string>;
  const one = (t: string) => t.replace(/\r\n?/g, '\n').trim().replace(/\n/g, '\n   ');
  const lines = ['Answers to your questions (the turn was interrupted to switch the model; continue from here):'];
  qs.forEach((q, i) => {
    const a = labels[q.question];
    lines.push(`${i + 1}. ${one(String(q.question ?? ''))}`);
    lines.push(`   Answer: ${a !== undefined && a !== '' ? one(a) : '(no answer)'}`);
    const n = notes[i];
    if (typeof n === 'string' && n.trim()) lines.push(`   Note: ${one(n)}`);
  });
  return lines.join('\n');
}

export const MODEL_SWITCH_ASK = /Switch model\?[\s\S]*Yes, switch to/;

/** The model named by the last "Set model to X for this session only" on the screen (lowercase), or null. */
export function screenSetModel(screen: string): string | null {
  const all = [...screen.matchAll(/Set model to `?([^`\n]+?)`? for this session only/g)];
  return all.length ? all[all.length - 1][1].trim().toLowerCase() : null;
}

export function parseModelMenu(screen: string): { n: number; label: string; desc: string; selected: boolean }[] {
  const out: { n: number; label: string; desc: string; selected: boolean }[] = [];
  for (const l of screen.split('\n')) {
    const m = /^\s*(❯|↓|↑)?\s*(\d+)\.\s+(.+?)(?:\s+✔)?\s{2,}(\S.*?)\s*$/.exec(l);
    if (m) out.push({ n: +m[2], label: m[3].replace(/\s*✔$/, '').replace(/\s*\(.*\)$/, '').trim(), desc: m[4], selected: m[1] === '❯' });
  }
  return out;
}

/** Draft from the input box (backward compatibility; new code uses parseInput from screen.mts, which detects placeholders). */
export function extractDraft(screen: string): { text: string | null; screen: string } {
  const pi = parseInput(screen);
  if (pi.present) return { text: pi.draft, screen: screen.trimEnd().split('\n').slice(-12).join('\n') };
  return extractDraftLegacy(screen);
}

function extractDraftLegacy(screen: string): { text: string | null; screen: string } {
  const lines = screen.trimEnd().split('\n');
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 15); i--) {
    const m = /^[\s│|]*(?:❯|>)\s?(.*?)[\s│|]*$/.exec(lines[i]);
    if (m) {
      const parts = [m[1]];
      // further lines of a multi-line draft (in the frame, without the prompt sign)
      for (let j = i + 1; j < lines.length; j++) {
        const mm = /^[\s│|]+(.*?)[\s│|]*$/.exec(lines[j]);
        if (!mm || /^[─╰╭]/.test(lines[j].trim()) || !mm[1]) break;
        parts.push(mm[1]);
      }
      const text = parts.join('\n').trim();
      return { text: text.length ? text : null, screen: lines.slice(-12).join('\n') };
    }
  }
  return { text: null, screen: lines.slice(-12).join('\n') };
}

function clipPayload(d: any): any {
  try {
    const s = JSON.stringify(d);
    if (s.length <= 20000) return d;
    const c: any = { ...d };
    for (const k of Object.keys(c)) { const v = JSON.stringify(c[k]); if (v && v.length > 4000) c[k] = `[truncated ${v.length} chars] ` + v.slice(0, 2000); }
    return c;
  } catch { return { _unserializable: true }; }
}

export async function serve() {
  const a = new Agent();
  await a.listen();
}

/** Upload file names (sessionsUpload): only these are served back, only from <stateDir>/uploads, never other paths. */
export const UPLOAD_NAME = /^[0-9TZ-]+-[0-9A-Za-z]{1,8}-[0-9a-f]{6}\.(png|jpg|gif|webp)$/;

/**
 * A pasted image by its upload name (0.14.3): the panel shows a thumbnail instead of the path in the message.
 * The name must match UPLOAD_NAME (no directories, no other files).
 */
export function readUpload(name: unknown): { mediaType: string; data: string } {
  if (typeof name !== 'string' || !UPLOAD_NAME.test(name)) throw new RpcError(ERR.PARAMS, 'upload: an upload file name');
  const MT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
  try { return { mediaType: MT[name.split('.').pop()!], data: readFileSync(join(stateDir(), 'uploads', name)).toString('base64') }; }
  catch { throw new RpcError(ERR.NOT_FOUND, 'upload not found (removed after 7 days)'); }
}
