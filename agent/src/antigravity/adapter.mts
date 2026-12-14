// Antigravity tool adapter of the agent (protocol 6, 0.14.0): agy TUI sessions in tmux next to Claude Code and Codex.
// Inventory (agy processes in tmux panes, Longhall's own recipes, recent conversations from the CLI index), the
// conversation from the CLI's step log (live tail), and control of sessions in tmux the same way as Claude Code
// sessions: a paste into the input box after checking it on the screen, Enter, Escape to interrupt, restart with
// `--conversation <id>`, ending only Longhall's own `longhall-*` tmux sessions. Dialogs on the agy screen (folder
// trust, unknown tool permissions) require the terminal; recognized one-time permissions use respond().
//
// Ids: a session Longhall starts gets its own UUID (stable from the start; the agy conversation id exists only after
// the first message and is stored in the recipe when found). Other live agy processes are listed under their
// conversation id when it is known at first sight, otherwise `agy-p<pid>` for the life of the process; ended
// conversations from the index under their conversation id.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { RpcError, ERR } from '../rpc.mjs';
import { limitStopKind } from '../limitstop.mjs';
import { tmuxNameFor } from '../recipe.mjs';
import type { Proc } from '../proc.mjs';
import type { Pane } from '../tmux.mjs';
import { PROBE_PREFIX } from '../limits/tui.mjs';
import { AgyRecipe, validateAgyRecipe, agyModelEffort, buildAgyCommand, agyInTree, parseAgyArgs, conversationOfPid, conversationFromLog, readTail, agyTranscriptPath, agyHome, parseAgyVersion, UUID_RE } from './session.mjs';
import { bareTask } from '../screen.mjs';
import { agyQueuedRow, agyFoldedPaste, parseAgyScreen, agyPermissionChoices, AgyScreen } from './screen.mjs';
import { readAgyHistory, AgyFollower, agyUsage, AgyHistoryOpts } from './transcript.mjs';
import { listAgyConversations, AgyConversation } from './summaries.mjs';
import { listProfiles, findProfile, ensureProfile, agyHomeOf, DEFAULT_PROFILE } from '../profiles.mjs';
import type { TranscriptEntry } from '../transcript.mjs';

export interface AgyAgentConfig {
  /** false = the adapter is off (no agy sessions listed or started) */
  enabled: boolean;
  /** CLI home (default ~/.gemini/antigravity-cli) */
  home: string | null;
  /** conversations of the CLI index modified within this many hours are listed (default 168 = 7 days since 0.15.2, before 24); `all` lists 30 days */
  listHours: number;
}

/** 0.15.2: a week of conversations, like Codex threads (Longhall's own ended sessions stay 24 h, like Claude Code ones). */
export const AGY_LIST_HOURS = 168;

export function agyConfig(raw: any): AgyAgentConfig {
  const c = raw && typeof raw === 'object' ? raw : {};
  return { enabled: c.enabled !== false, home: typeof c.home === 'string' && c.home ? c.home : null, listHours: Number(c.listHours) > 0 ? Number(c.listHours) : AGY_LIST_HOURS };
}

export interface AgyTmux {
  listPanes(): Promise<Pane[]>;
  hasSession(name: string): Promise<boolean>;
  newSession(name: string, cwd: string): Promise<string>;
  sendKeys(target: string, ...keys: string[]): Promise<unknown>;
  sendLiteral(target: string, text: string): Promise<unknown>;
  pasteText(target: string, text: string): Promise<void>;
  captureEsc(target: string, lines?: number): Promise<string>;
  killSession(name: string): Promise<unknown>;
}

export interface AgyDeps {
  stateDir: string;
  machine: string;
  log: (m: string) => void;
  tmux: AgyTmux;
  procs: () => Map<number, Proc>;
  alive: (pid: number) => boolean;
  /** path of the agy binary (null = not installed) */
  binary: () => string | null;
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  sleep?: (ms: number) => Promise<void>;
  /** /proc of the machine (tests point it elsewhere) */
  procRoot?: string;
  /** 0.18.29: role, team MCP and forms of a session (the agent's plugin, environment and settings); throws for a role agy cannot run */
  runtime?: (r: AgyRecipe, worker?: any, phase?: 'start' | 'resume') => Pick<AgyRecipe, 'workerMcp' | 'runtime' | 'skillLaunch'>;
  /** 0.18.29: a decision form of this session waits in the panel */
  hasPending?: (sessionId: string) => boolean;
  /** 0.18.30: the session's process was stopped: its open forms go away */
  endPending?: (sessionId: string) => void;
  /**
   * 0.28.2: is agy signed in on this account profile (`agy models`)? Asked before a start is refused for agy's sign-in
   * screen: true = do not refuse (agy may still be renewing an expired token), false / null = refuse.
   */
  signedIn?: (profile: string) => Promise<boolean | null>;
}

/** 0.28.2: agy shows its sign-in screen while it renews an expired token (2-3 s): it counts only after ~10 s. */
const LOGIN_HITS = 20;

/** A session as the agent lists it (the SessionInfo shape of server.mts). */
export type AgySession = Record<string, any> & { sessionId: string; tool: 'antigravity' };

const H = 3600e3;

export class AgyAdapter {
  private screens = new Map<string, { at: number; p: Promise<AgyScreen | null> }>();
  private dialogViews = new Map<string, { fingerprint: string; id: string }>();
  /** 0.18.34: when a limit warning was first seen on a pane (agy's screen has no time) */
  private limitSeen = new Map<string, { message: string; at: string }>();
  private decisions = new Set<string>();
  private answered = new Map<string, string>();
  /** 0.23.29: restarts waiting for the end of a turn (sessionId -> the changes and since when), shown on the session */
  private restartWaits = new Map<string, { changes: Record<string, unknown>; since: string }>();
  /** live unmanaged agy processes: pid -> the session id given at first sight (kept for the life of the process) */
  private pidIds = new Map<number, string>();
  private versionOf: { path: string; v: string | null } | null = null;
  private last: AgySession[] = [];
  private sleep: (ms: number) => Promise<void>;

  constructor(public cfg: AgyAgentConfig, private deps: AgyDeps) {
    this.sleep = deps.sleep || (ms => new Promise(r => setTimeout(r, ms)));
  }

  get home() { return agyHome(this.cfg.home); }
  /** 0.24.0: the CLI home of a profile (its conversations); the default profile = the configured home. */
  homeOf(profile: string | null | undefined) { return !profile || profile === DEFAULT_PROFILE ? this.home : agyHomeOf(profile); }
  /** 0.24.0: checks a recipe's profile and prepares its folders. */
  private profileFor(r: AgyRecipe) {
    if (!r.profile || r.profile === DEFAULT_PROFILE) { delete r.profile; return; }
    if (!findProfile(r.profile)) throw new RpcError(ERR.PARAMS, `no account profile ${r.profile} on this machine`);
    ensureProfile(r.profile);
  }
  private dir(...p: string[]) { return join(this.deps.stateDir, 'antigravity', ...p); }
  installed(): boolean { return this.cfg.enabled && !!this.deps.binary(); }

  /** 0.18.29: before the process is touched, so a role agy cannot run leaves the session as it was. */
  private prepare(r: AgyRecipe, worker: any, phase: 'start' | 'resume') {
    if (!this.deps.runtime) return;
    try { Object.assign(r, this.deps.runtime(r, worker, phase)); } catch (e: any) { throw new RpcError(ERR.PARAMS, String(e?.message || e)); }
  }

  /** The live session of an id from a process's environment: /clear moves the recipe to a new id in the same process. */
  currentRecipe(id: string | null | undefined): AgyRecipe | null {
    if (!id || !UUID_RE.test(id)) return null;
    let r = this.loadRecipe(id);
    for (let i = 0; r?.supersededBy && i < 50; i++) {
      if (!UUID_RE.test(r.supersededBy)) return null;
      r = this.loadRecipe(r.supersededBy);
    }
    return r;
  }

  /** `agy --version` (cached per binary path). */
  async version(): Promise<string | null> {
    const b = this.deps.binary();
    if (!b) return null;
    if (this.versionOf?.path === b) return this.versionOf.v;
    const out = await new Promise<string>(res => execFile(b, ['--version'], { timeout: 15000, encoding: 'utf8' }, (_e, so) => res(so || '')));
    this.versionOf = { path: b, v: parseAgyVersion(out) };
    return this.versionOf.v;
  }

  private modelsCache: { at: number; models: { id: string; displayName: string }[] } | null = null;
  /** Models from `agy models` ("<id>\t<display name>" lines), cached for 10 minutes; nothing is sent to a model. */
  async models(): Promise<{ installed: boolean; models: { id: string; displayName: string }[]; error: string | null }> {
    const b = this.deps.binary();
    if (!b || !this.cfg.enabled) return { installed: false, models: [], error: b ? 'Antigravity sessions are disabled in the agent config' : 'agy is not installed' };
    if (this.modelsCache && Date.now() - this.modelsCache.at < 10 * 60e3) return { installed: true, models: this.modelsCache.models, error: null };
    const out = await new Promise<{ so: string; err: string | null }>(res => execFile(b, ['models'], { timeout: 30000, encoding: 'utf8' }, (e, so, se) => res({ so: so || '', err: e ? (se || e.message || '').trim().split('\n').pop() || 'agy models failed' : null })));
    const models = parseAgyModels(out.so);
    if (models.length) this.modelsCache = { at: Date.now(), models };
    return { installed: true, models, error: models.length ? null : out.err || 'no models listed (is agy logged in?)' };
  }

  /**
   * 0.23.29: whether agy's footer ("Gemini 3.8 Flash" + "low") shows the model id of the recipe: by the display name from
   * `agy models` when it is cached ("Gemini 3.8 Flash (Low)"), otherwise by the id's words ("gemini-3.8-flash-low").
   */
  runsModel(id: string, shown: string, effort: string | null): boolean {
    const known = this.modelsCache?.models.find(m => m.id === id);
    const label = `${shown}${effort ? ` (${effort})` : ''}`.toLowerCase();
    if (known && known.displayName.toLowerCase() === label) return true;
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const own = agyModelEffort(id);
    const base = own ? norm(id).slice(0, -(own.length + 1)) : norm(id);
    return base === norm(shown) && (!own || !effort || own === effort.toLowerCase());
  }

  // ---------- recipes ----------

  recipePath(id: string) { return this.dir('sessions', `${id}.json`); }
  loadRecipe(id: string): AgyRecipe | null { try { return JSON.parse(readFileSync(this.recipePath(id), 'utf8')); } catch { return null; } }
  saveRecipe(r: AgyRecipe) {
    mkdirSync(this.dir('sessions'), { recursive: true });
    r.updatedAt = new Date().toISOString();
    const tmp = this.recipePath(r.sessionId) + '.tmp';
    writeFileSync(tmp, JSON.stringify(r, null, 2));
    renameSync(tmp, this.recipePath(r.sessionId));
  }
  recipes(): AgyRecipe[] {
    const out: AgyRecipe[] = [];
    try { for (const f of readdirSync(this.dir('sessions'))) if (f.endsWith('.json')) { const r = this.loadRecipe(f.slice(0, -5)); if (r?.sessionId) out.push(r); } } catch {}
    return out;
  }

  // ---------- inventory ----------

  /** Pane capture parsed as an agy screen; reused for 1.5 s (lists poll every 3 s). */
  screenOf(pane: string, fresh = false): Promise<AgyScreen | null> {
    const c = this.screens.get(pane);
    if (!fresh && c && Date.now() - c.at < 1500) return c.p;
    const p = this.deps.tmux.captureEsc(pane, 60).then(t => {
      const sc = parseAgyScreen(t);
      if (sc.dialog) {
        const fingerprint = sc.dialog.id;
        const old = this.dialogViews.get(pane);
        const id = old?.fingerprint === fingerprint ? old.id : randomUUID();
        this.dialogViews.set(pane, { fingerprint, id });
        sc.dialog = { ...sc.dialog, id, baseId: id };
      } else this.dialogViews.delete(pane);
      return sc;
    }, () => null);
    this.screens.set(pane, { at: Date.now(), p });
    if (this.screens.size > 100) for (const k of [...this.screens.keys()].slice(0, 50)) this.screens.delete(k);
    return p;
  }

  private conversationOf(pid: number, r: AgyRecipe | null): string | null {
    const fromFds = conversationOfPid(pid, this.deps.procRoot).conversationId;
    if (fromFds) return fromFds;
    if (r?.logFile) return conversationFromLog(readTail(r.logFile));
    return null;
  }

  private mtime(p: string | null): number | null { if (!p) return null; try { return statSync(p).mtimeMs; } catch { return null; } }

  private info(base: { sessionId: string; recipe: AgyRecipe | null; conv: AgyConversation | null; conversationId: string | null; pane: Pane | null; pid: number | null; args?: string | null }): AgySession {
    const { recipe: r, conv, pane, pid } = base;
    const a = base.args ? parseAgyArgs(base.args) : null;
    const profile = r?.profile || base.conv?.profile || DEFAULT_PROFILE;
    const transcriptPath = agyTranscriptPath(this.homeOf(profile), base.conversationId);
    const mt = this.mtime(transcriptPath);
    const lastActivity = mt ? new Date(mt).toISOString() : conv?.lastModified || r?.updatedAt || r?.createdAt || null;
    return {
      sessionId: base.sessionId, tool: 'antigravity',
      name: r?.name || conv?.title || (pane && !pane.session.startsWith('longhall-') ? pane.session : null) || null,
      cwd: r?.cwd || pane?.path || conv?.workspace || null,
      kind: 'interactive', managed: !!r, recipe: r, role: r?.role ?? null,
      cleared: r?.clearedFrom ? { from: r.clearedFrom, at: r.clearedAt ?? null, pending: false } : null,
      tmux: pane && pid ? { session: pane.session, window: pane.window, pane: pane.paneId } : null,
      pid: pid && this.deps.alive(pid) ? pid : null,
      state: pid ? 'unknown' : 'ended', stateSource: pid ? 'none' : conv ? 'summary' : 'none',
      model: r?.model || a?.model || null, configuredModel: r?.model || a?.model || null,
      effort: r?.effort || a?.effort || null, permissionMode: r?.mode || a?.mode || null,
      lastActivity, transcriptPath, remoteControl: r?.remoteControl ?? a?.remoteControl ?? undefined,
      writable: !!(pid && pane), profile,
      agy: { conversationId: base.conversationId, title: conv?.title ?? null, status: conv?.status ?? null, logFile: r?.logFile ?? a?.logFile ?? null, mode: r?.mode || a?.mode || null },
    };
  }

  /** agy sessions: live processes in tmux panes, Longhall recipes without a process, recent ended conversations. */
  async list(p: { all?: boolean } = {}, panesIn?: Pane[], procsIn?: Map<number, Proc>): Promise<AgySession[]> {
    if (!this.cfg.enabled) return [];
    const procs = procsIn || this.deps.procs();
    const panes = panesIn || await this.deps.tmux.listPanes();
    const recipes = this.recipes();
    // 0.24.0: conversations of every profile's data dir, each marked with its profile
    const convs: (AgyConversation & { profile?: string })[] = [...listAgyConversations(this.home), ...listProfiles().filter(x => !x.isDefault).flatMap(x => listAgyConversations(agyHomeOf(x.id)).map(c => ({ ...c, profile: x.id })))];
    const convById = new Map(convs.map(c => [c.id, c]));
    const out = new Map<string, AgySession>();
    const claimed = new Set<string>();
    const probeRoot = join(this.deps.stateDir, 'probe') + '/';
    const livePids = new Set<number>();
    // 1. live agy processes in tmux panes
    for (const pane of panes) {
      if (pane.session.startsWith(PROBE_PREFIX) || (pane.path + '/').startsWith(probeRoot)) continue;
      for (const pr of agyInTree(procs, pane.panePid)) {
        livePids.add(pr.pid);
        const r = recipes.find(x => x.tmux?.pane === pane.paneId && x.tmux?.session === pane.session) || recipes.find(x => x.tmux?.session === pane.session && !out.has(x.sessionId)) || null;
        let conversationId = this.conversationOf(pr.pid, r) || parseAgyArgs(pr.args).conversation || r?.conversationId || null;
        if (conversationId && !UUID_RE.test(conversationId)) conversationId = null;
        if (r && conversationId && r.conversationId !== conversationId) { r.conversationId = conversationId; try { this.saveRecipe(r); } catch {} }
        let sid = r?.sessionId || this.pidIds.get(pr.pid) || conversationId || `agy-p${pr.pid}`;
        if (!r) this.pidIds.set(pr.pid, sid);
        if (out.has(sid)) sid = `agy-p${pr.pid}`;
        if (conversationId) claimed.add(conversationId);
        out.set(sid, this.info({ sessionId: sid, recipe: r, conv: conversationId ? convById.get(conversationId) || null : null, conversationId, pane, pid: pr.pid, args: pr.args }));
      }
    }
    for (const pid of [...this.pidIds.keys()]) if (!livePids.has(pid)) this.pidIds.delete(pid);
    // 2. Longhall recipes without a live process (ended managed sessions)
    for (const r of recipes) {
      if (out.has(r.sessionId)) continue;
      const age = Date.now() - Date.parse(r.updatedAt || r.createdAt || '1970');
      if (!p.all && age > 24 * H) continue;
      if (r.conversationId) claimed.add(r.conversationId);
      out.set(r.sessionId, this.info({ sessionId: r.sessionId, recipe: r, conv: r.conversationId ? convById.get(r.conversationId) || null : null, conversationId: r.conversationId, pane: null, pid: null }));
    }
    // 3. conversations from the CLI index not running in tmux (read-only)
    const maxAge = (p.all ? 30 * 24 : this.cfg.listHours) * H;
    for (const c of convs) {
      if (claimed.has(c.id) || out.has(c.id)) continue;
      const t = Date.parse(c.lastModified || c.lastUserInput || '');
      if (!Number.isFinite(t) || Date.now() - t > maxAge) continue;
      if (c.workspace && (c.workspace + '/').startsWith(probeRoot)) continue;
      out.set(c.id, this.info({ sessionId: c.id, recipe: null, conv: c, conversationId: c.id, pane: null, pid: null }));
    }
    // screen of live sessions: state, dialog, draft, footer status (read-only, at most one capture per 1.5 s)
    await Promise.all([...out.values()].map(async s => {
      if (!s.tmux || !s.pid) return;
      const sc = await this.screenOf(s.tmux.pane);
      if (!sc) return;
      s.state = sc.dialog || this.deps.hasPending?.(s.sessionId) ? 'permission' : sc.working ? 'working' : sc.input.present || sc.survey ? 'idle' : 'unknown';
      s.stateSource = 'screen';
      s.dialog = sc.dialog;
      if (sc.tasks) s.background = Array.from({ length: Math.min(sc.tasks, 20) }, (_, i) => ({ ...bareTask('task'), label: sc.taskLabels?.[i] || '' }));
      s.agy.permissionChoices = s.managed ? agyPermissionChoices(sc.dialog) : [];
      // 0.23.29: Enter was sent for this dialog and agy still shows it: the card must not offer a decision that can only
      // be refused as "already answered" - it says the terminal has to answer it
      if (sc.dialog && this.answered.get(s.tmux.pane) === sc.dialog.id) { s.agy.permissionChoices = []; s.agy.answerNotTaken = true; }
      const wait = this.restartWaits.get(s.sessionId);
      if (wait) s.agy.restartPending = wait;
      s.draft = sc.input.present ? sc.input.draft : null;
      const pane = s.tmux.pane;
      if (sc.limitStop && s.state === 'idle') {
        let seen = this.limitSeen.get(pane);
        if (seen?.message !== sc.limitStop) { seen = { message: sc.limitStop, at: new Date().toISOString() }; this.limitSeen.set(pane, seen); }
        s.limitStop = { kind: limitStopKind(sc.limitStop)!, message: sc.limitStop, at: seen.at, provider: 'google' };
      } else if (!sc.limitStop) this.limitSeen.delete(pane);
      if (sc.status) {
        if (sc.status.model) s.model = sc.status.model;
        if (sc.status.effort) s.effort = sc.status.effort;
        // 0.23.29: agy runs another model than the recipe says (it dropped the --model flag): the panel shows both
        const r = s.recipe as AgyRecipe | null;
        const settled = !r || Date.now() - Date.parse(r.updatedAt || r.createdAt || '1970') > 20e3; // agy shows its default model until signed in
        if (s.configuredModel && sc.status.model && settled && !this.runsModel(s.configuredModel, sc.status.model, sc.status.effort)) {
          s.agy.modelMismatch = { configured: s.configuredModel, running: `${sc.status.model}${sc.status.effort ? ` · ${sc.status.effort}` : ''}` };
        }
        if (sc.status.mode) { s.permissionMode = sc.status.mode; s.agy.mode = sc.status.mode; }
      }
    }));
    this.last = [...out.values()].sort((a, b) => (b.lastActivity || '').localeCompare(a.lastActivity || ''));
    return this.last;
  }

  /** Session by id, conversation id or recipe name (from a fresh list). */
  async get(ref: string): Promise<AgySession | null> {
    if (!this.cfg.enabled || !ref) return null;
    const list = await this.list({ all: true });
    return list.find(s => s.sessionId === ref) || list.find(s => s.agy?.conversationId === ref) || list.find(s => s.tmux?.session === ref)
      || (ref.length >= 6 ? list.filter(s => s.sessionId.startsWith(ref)).length === 1 ? list.find(s => s.sessionId.startsWith(ref))! : null : null);
  }

  // ---------- conversation ----------

  history(s: AgySession, opts: AgyHistoryOpts) {
    if (!s.transcriptPath) return { entries: [], nextLine: 0, totalLines: 0, note: 'no conversation yet (agy creates it with the first message)' };
    return readAgyHistory(s.transcriptPath, opts);
  }

  /** Follower of a session's step log; a session without a conversation yet starts following once it has one. */
  follower(s: AgySession, emit: (e: TranscriptEntry) => void, fromLine?: number) {
    const sid = s.sessionId;
    let path: string | null = s.transcriptPath;
    let checked = 0;
    const resolvePath = () => {
      if (path) return path;
      if (Date.now() - checked < 3000) return null;
      checked = Date.now();
      const cur = this.last.find(x => x.sessionId === sid);
      const r = this.loadRecipe(sid);
      path = agyTranscriptPath(this.homeOf(r?.profile || cur?.profile), cur?.agy?.conversationId || r?.conversationId) || null;
      return path;
    };
    return new AgyFollower(resolvePath, emit, path ? fromLine : (fromLine ?? 0));
  }

  usage(s: AgySession) {
    if (!s.transcriptPath || !existsSync(s.transcriptPath)) return { sessionId: s.sessionId, tool: 'antigravity', agy: null };
    return { sessionId: s.sessionId, tool: 'antigravity', agy: agyUsage(s.transcriptPath, s.configuredModel || s.model) };
  }

  // ---------- control ----------

  private requirePane(s: AgySession): string {
    if (!s.tmux) throw new RpcError(ERR.STATE, `session ${s.sessionId} does not run in tmux (read-only)`);
    if (s.state === 'ended' || !s.pid) throw new RpcError(ERR.STATE, `session ${s.sessionId} has no running agy process`);
    return s.tmux.pane;
  }

  private dialogError(s: AgySession, d: any): RpcError {
    return new RpcError(ERR.DIALOG_OPEN, `The agy terminal has an open ${d.kind === 'trust' ? 'folder trust prompt' : d.kind === 'permission' ? 'permission dialog' : 'dialog'}${d.question ? `: "${d.question}"` : ''}. The message was not sent - Enter would pick an option. Answer it in the terminal.`, { sessionId: s.sessionId, dialog: d, state: s.state });
  }

  /** Clears a draft in the agy input box (Ctrl+U / Ctrl+K until the box is empty, checked after each step). */
  private async clearInput(s: AgySession, pane: string, sc: AgyScreen): Promise<string | null> {
    const draft = sc.input.draft;
    if (!draft) return null;
    const max = Math.min(60, sc.input.lines * 3 + 6);
    for (let i = 0; i < max; i++) {
      await this.deps.tmux.sendKeys(pane, 'C-u');
      await this.deps.tmux.sendKeys(pane, 'C-k');
      await this.sleep(120);
      const now = await this.screenOf(pane, true);
      if (now?.dialog) throw this.dialogError(s, now.dialog);
      if (now?.input.present && !now.input.draft) return draft;
    }
    throw new RpcError(ERR.INPUT, 'Could not clear the draft in the agy input box - the message was not sent, so it is not glued to the draft.', { sessionId: s.sessionId, draft });
  }

  /**
   * 0.23.42: agy's feedback survey in place of the input box: "0" (Skip) closes it without an answer. A survey that
   * closed by itself in between leaves the "0" in the box; the box is cleared before the paste anyway, and that "0" is
   * not a draft of the user.
   */
  private async skipSurvey(s: AgySession, pane: string): Promise<AgyScreen | null> {
    await this.deps.tmux.sendKeys(pane, '0');
    let sc: AgyScreen | null = null;
    for (let i = 0; i < 8; i++) {
      await this.sleep(250);
      sc = await this.screenOf(pane, true);
      if (sc?.dialog || sc?.input.present) break;
    }
    if (sc?.input.present) this.deps.log(`agy: ${s.sessionId.slice(0, 8)} feedback survey skipped before a message`);
    return sc;
  }

  /** Paste into the input box after checking it (no dialog, idle unless force, draft saved and cleared), then Enter. */
  async send(s: AgySession, p: { text: string; force?: boolean; submit?: boolean }) {
    if (typeof p.text !== 'string' || !p.text.trim()) throw new RpcError(ERR.PARAMS, 'text required');
    const pane = this.requirePane(s);
    let sc = await this.screenOf(pane, true);
    const survey = !!sc?.survey && (p.force || !sc.working);
    if (survey) sc = await this.skipSurvey(s, pane);
    if (!sc) throw new RpcError(ERR.INPUT, 'could not read the session screen (tmux capture-pane)');
    if (sc.dialog) throw this.dialogError(s, sc.dialog);
    if (!p.force && sc.working) throw new RpcError(ERR.STATE, 'session is working - not injecting mid-turn (use force)', { state: 'working' });
    if (!sc.input.present) throw new RpcError(ERR.INPUT, 'No agy input box on the session screen (still starting, a view is open or the TUI layout changed) - the message was not sent.', { sessionId: s.sessionId });
    const cleared = await this.clearInput(s, pane, sc);
    const draft = survey && cleared === '0' ? null : cleared;
    await this.deps.tmux.pasteText(pane, p.text);
    if (p.submit === false) return { ok: true, sessionId: s.sessionId, pane, draft };
    // the box was empty before the paste, so agy's folded form of a long paste can only be this text (Enter sends it in full)
    const head = (x: string) => x.replace(/\s+/g, ' ').trim().slice(0, 24);
    const start = head(p.text).slice(0, Math.min(12, head(p.text).length));
    let seen: string | null = null;
    let shown = false;
    for (let i = 0; i < 8 && !shown; i++) {
      await this.sleep(300);
      const after = await this.screenOf(pane, true);
      if (after?.dialog) throw this.dialogError(s, after.dialog);
      seen = after?.input.present ? after.input.draft : null;
      shown = !!seen && (agyFoldedPaste(seen) || head(seen).startsWith(start));
    }
    if (!shown) throw new RpcError(ERR.INPUT, 'the pasted text did not show up in the agy input box - Enter was not sent', { sessionId: s.sessionId, seen });
    await this.deps.tmux.sendKeys(pane, 'Enter');
    this.screens.delete(pane);
    // 0.18.33: during a turn agy holds the message for the end of it; alt+m makes it join the turn after the current step
    let steered = false;
    if (sc.working) {
      for (let i = 0; i < 10 && !steered; i++) {
        await this.sleep(150);
        if (agyQueuedRow(await this.deps.tmux.captureEsc(pane, 40).catch(() => ''))) { await this.deps.tmux.sendKeys(pane, 'M-m'); steered = true; }
      }
      this.screens.delete(pane);
    }
    return { ok: true, sessionId: s.sessionId, pane, draft, ...(sc.working ? { steered } : {}) };
  }

  async interrupt(s: AgySession) {
    const pane = this.requirePane(s);
    await this.deps.tmux.sendKeys(pane, 'Escape');
    this.screens.delete(pane);
    return { ok: true, sessionId: s.sessionId };
  }

  /** Confirmed panel decision only. Never accepts arbitrary keys or a persistent permission choice. */
  async respond(s: AgySession, p: { dialogId?: string; decision?: string; confirm?: boolean }) {
    if (!s.managed || !s.recipe || s.tool !== 'antigravity') throw new RpcError(ERR.STATE, 'only Longhall Antigravity sessions accept panel decisions');
    if (p.confirm !== true || !p.dialogId || !['yes', 'no', 'session'].includes(p.decision || '')) throw new RpcError(ERR.PARAMS, 'a confirmed yes, session or no decision with dialogId is required');
    const pane = this.requirePane(s);
    if (this.decisions.has(pane)) throw new RpcError(ERR.STATE, 'a decision is already being sent');
    this.decisions.add(pane);
    try {
      const current = async () => {
        const sc = await this.screenOf(pane, true);
        // 0.23.29: the refusal carries the dialog now on the screen (null when none, or the answered one is still there)
        if (!sc?.dialog || sc.dialog.id !== p.dialogId || this.answered.get(pane) === p.dialogId) throw new RpcError(ERR.STATE, 'the permission dialog changed, closed or was already answered - refresh it', { sessionId: s.sessionId, dialog: sc?.dialog && this.answered.get(pane) !== sc.dialog.id ? sc.dialog : null });
        const choice = agyPermissionChoices(sc.dialog).find(o => o.decision === p.decision);
        if (!choice) throw new RpcError(ERR.STATE, 'this dialog requires the terminal; only known one-time permissions are supported');
        return { dialog: sc.dialog, choice };
      };
      let cur = await current();
      // Move one row at a time and re-read, so Enter never targets an always-allow option.
      for (let i = 0; i < 12; i++) {
        const from = cur.dialog.options.findIndex(o => o.selected);
        const to = cur.dialog.options.findIndex(o => o.key === cur.choice.key);
        if (from < 0 || to < 0) throw new RpcError(ERR.STATE, 'cannot verify the selected permission option');
        if (from === to) break;
        await this.deps.tmux.sendKeys(pane, from < to ? 'Down' : 'Up');
        await this.sleep(120);
        cur = await current();
      }
      cur = await current();
      if (!cur.dialog.options.some(o => o.selected && o.key === cur.choice.key)) throw new RpcError(ERR.STATE, 'the one-time option is not selected - Enter was not sent');
      this.answered.set(pane, p.dialogId);
      await this.deps.tmux.sendKeys(pane, 'Enter');
      this.screens.delete(pane);
      // 0.23.29: agy may take a moment to close the dialog; "closed: false" only when it still shows it after ~2 s
      let after: AgyScreen | null = null;
      for (let i = 0; i < 8; i++) {
        await this.sleep(i ? 250 : 150);
        after = await this.screenOf(pane, true);
        if (!after?.dialog || after.dialog.id !== p.dialogId) break;
      }
      const closed = !after?.dialog || after.dialog.id !== p.dialogId;
      if (!closed) this.deps.log(`agy: ${s.sessionId.slice(0, 8)} still shows the permission dialog after the panel answer (${p.decision}) - left to the terminal`);
      return { ok: true, sessionId: s.sessionId, decision: p.decision, label: cur.choice.label, closed };
    } finally { this.decisions.delete(pane); }
  }

  /**
   * Clear (0.16.3): `/clear` in the agy TUI ("Clear conversation and start a new one") starts a new conversation in the
   * same process - the CLI log says "Created conversation <id>" and the presence lock moves to it (checked on agy
   * 1.5.1). Sent through send() (no dialog, idle, draft saved and cleared). The recipe then moves to a new Longhall
   * sessionId with the new conversation, like a /clear in Claude Code or Clear of a Codex thread; the old recipe keeps
   * the old conversation without a pane, so it stays in the tree as an ended session with its history.
   */
  async clear(s: AgySession) {
    const r0 = s.recipe as AgyRecipe | null;
    if (!r0) throw new RpcError(ERR.STATE, 'clear works only for Antigravity sessions created by Longhall');
    if (!s.pid) throw new RpcError(ERR.STATE, 'the agy session is not running - nothing to clear');
    const pane = this.requirePane(s);
    const old = s.agy?.conversationId || r0.conversationId || null;
    const sent = await this.send(s, { text: '/clear' });
    let conv: string | null = null;
    let reEnter = false;
    for (let i = 0; i < 60 && !conv; i++) {
      await this.sleep(250);
      const c = this.conversationOf(s.pid, r0);
      if (c && c !== old && UUID_RE.test(c)) { conv = c; break; }
      // the slash menu normally runs /clear on the first Enter; still "/clear" in the box after 2 s = one more Enter
      if (i === 8 && !reEnter) {
        const sc = await this.screenOf(pane, true);
        if (sc?.input.present && sc.input.draft?.trim() === '/clear') { await this.deps.tmux.sendKeys(pane, 'Enter'); reEnter = true; }
      }
    }
    this.screens.delete(pane);
    if (!conv) throw new RpcError(ERR.TIMEOUT, '/clear was sent, but agy did not report a new conversation within 15 s - check the terminal.', { sessionId: s.sessionId });
    const now = new Date().toISOString();
    const nid = randomUUID();
    // the old recipe first loses its pane, so a list() in between never matches two recipes to the same pane
    const cur = this.loadRecipe(r0.sessionId) || r0;
    this.saveRecipe({ ...cur, conversationId: old, tmux: null, supersededBy: nid });
    this.saveRecipe({ ...cur, sessionId: nid, conversationId: conv, tmux: r0.tmux, clearedFrom: r0.sessionId, clearedAt: now, supersededBy: null, createdAt: now });
    this.deps.log(`agy: /clear in ${r0.sessionId.slice(0, 8)} - conversation ${old ? old.slice(0, 8) : '-'} -> ${conv.slice(0, 8)}, session ${nid.slice(0, 8)}`);
    return { ok: true, sessionId: r0.sessionId, newSessionId: nid, tool: 'antigravity', conversationId: conv, cleared: true, draft: sent.draft };
  }

  /** Waits until the agy input box shows; answers the folder trust prompt for this directory when `trust`. */
  private async waitReady(pane: string, trust: boolean, timeoutMs: number, profile: string = DEFAULT_PROFILE) {
    const t0 = Date.now();
    let trusted = false;
    let setupHits = 0;
    let confirmedIn = false; // 0.28.2: `agy models` said signed in while the sign-in screen showed - never refused then
    const loginConfirmed = async () => {
      if (confirmedIn) return false;
      const v = this.deps.signedIn ? await this.deps.signedIn(profile).catch(() => null) : null;
      if (v === true) { confirmedIn = true; this.deps.log(`agy: the sign-in screen stays on profile ${profile}, but agy models says signed in - waiting on`); return false; }
      return true;
    };
    let slept = 0; // also bounds the wait where sleep does not take real time (tests)
    while (Date.now() - t0 < timeoutMs && slept < timeoutMs) {
      await this.sleep(500);
      slept += 500;
      const sc = await this.screenOf(pane, true);
      if (!sc) continue;
      if (sc.dialog?.kind === 'trust') {
        if (!trust) return { started: false, needsTrust: true, screen: await this.plain(pane) };
        if (!trusted) {
          // "> Yes, I trust this folder" is preselected; never press Enter on anything else
          if (!sc.dialog.options.find(o => o.selected && /^Yes\b/i.test(o.label))) return { started: false, needsTrust: true, screen: await this.plain(pane) };
          await this.deps.tmux.sendKeys(pane, 'Enter');
          trusted = true;
        }
        continue;
      }
      if (sc.input.present) return { started: true, trustAccepted: trusted, ms: Date.now() - t0 };
      // 0.16.13: the first start of agy on a machine stops in its setup (theme, sign-in) - nothing to answer for the user
      const scr = await this.plain(pane);
      const setup = agySetupScreen(scr);
      setupHits = setup ? setupHits + 1 : 0;
      if (setup?.kind === 'onboarding' && setupHits >= 4) return { started: false, trustAccepted: trusted, needsSetup: setup.kind, reason: setup.reason, screen: scr };
      if (setup?.kind === 'login' && setupHits >= LOGIN_HITS && !confirmedIn) {
        if (await loginConfirmed()) return { started: false, trustAccepted: trusted, needsSetup: setup.kind, reason: setup.reason, screen: scr };
      }
    }
    const screen = await this.plain(pane);
    let setup = agySetupScreen(screen);
    if (setup?.kind === 'login' && (confirmedIn || !(await loginConfirmed()))) setup = null;
    return { started: false, trustAccepted: trusted, ...(setup ? { needsSetup: setup.kind, reason: setup.reason } : { reason: 'agy did not show its input box in time - look at the session\'s terminal' }), screen };
  }

  /**
   * 0.16.13: agy 1.5.2 ignores `--mode auto` at start ("auto mode is unavailable, falling back to default" - logged
   * before it knows the account), although Shift+Tab reaches auto a moment later. After the start the mode on the status
   * line is checked and Shift+Tab pressed (at most 4 times, the cycle default -> accept-edits -> auto -> plan) until it
   * is the requested one. Only with an empty input box and no dialog.
   */
  private async ensureMode(pane: string, want: string | null): Promise<{ modeApplied: boolean; mode: string | null }> {
    const target = want || 'default';
    let cur: string | null = null;
    for (let i = 0; i <= 4; i++) {
      const sc = await this.screenOf(pane, true);
      cur = sc?.status?.mode ?? null;
      if (cur === target) return { modeApplied: true, mode: cur };
      if (!sc || !sc.input.present || sc.input.draft || sc.dialog || i === 4) break;
      if (cur === null) { await this.sleep(900); continue; } // 0.18.31: no status line yet: a blind Shift+Tab could leave the right mode
      await this.deps.tmux.sendKeys(pane, 'BTab');
      await this.sleep(900);
    }
    return { modeApplied: false, mode: cur };
  }

  private async plain(pane: string): Promise<string> {
    try { const t = await this.deps.tmux.captureEsc(pane, 40); return t.replace(/\x1b\[[0-9;:]*m/g, '').trimEnd().split('\n').slice(-20).join('\n'); } catch { return ''; }
  }

  private async uniqueTmuxName(name: string): Promise<string> {
    const stem = tmuxNameFor(name);
    let t = stem;
    for (let i = 2; await this.deps.tmux.hasSession(t); i++) t = `${stem}-${i}`;
    return t;
  }

  /** New agy session in a `longhall-*` tmux session; optional first message after the TUI is ready. */
  async create(p: { recipe: any; prompt?: string; trust?: boolean; actor?: string; workerMcp?: any }) {
    const bin = this.deps.binary();
    if (!this.cfg.enabled) throw new RpcError(ERR.STATE, 'Antigravity sessions are disabled in the agent config (antigravity.enabled)');
    if (!bin) throw new RpcError(ERR.STATE, 'agy (Antigravity CLI) is not installed on this machine');
    let r: AgyRecipe;
    try { r = validateAgyRecipe(p.recipe); } catch (e: any) { throw new RpcError(ERR.PARAMS, e.message); }
    this.profileFor(r);
    if (!existsSync(r.cwd)) throw new RpcError(ERR.PARAMS, `directory does not exist: ${r.cwd}`);
    for (const d of r.addDirs || []) if (!existsSync(d)) throw new RpcError(ERR.PARAMS, `addDirs: directory does not exist: ${d}`);
    if (p.prompt !== undefined && (typeof p.prompt !== 'string' || !p.prompt.trim())) throw new RpcError(ERR.PARAMS, 'prompt: non-empty text');
    r.sessionId = randomUUID();
    r.machine = this.deps.machine;
    r.createdAt = new Date().toISOString();
    if (p.actor) r.createdBy = p.actor;
    mkdirSync(this.dir('logs'), { recursive: true });
    r.logFile = this.dir('logs', `${r.sessionId}.log`);
    this.prepare(r, p.workerMcp, 'start');
    const tname = await this.uniqueTmuxName(r.name);
    const pane = await this.deps.tmux.newSession(tname, r.cwd);
    r.tmux = { session: tname, window: 0, pane };
    const cmd = buildAgyCommand(r, bin, { resume: false });
    this.saveRecipe(r);
    await this.sleep(400); // let the shell start
    await this.deps.tmux.sendLiteral(pane, cmd);
    await this.deps.tmux.sendKeys(pane, 'Enter');
    const started: any = await this.waitReady(pane, p.trust !== false, 30000, r.profile || DEFAULT_PROFILE);
    // 0.28.1: a profile without a login stops at agy's sign-in screen: nobody answers it there, so the session is not
    // left waiting - its tmux session and recipe go away and create is refused (the agent adds where agy is signed in)
    if (!started.started && started.needsSetup === 'login') {
      await this.deps.tmux.killSession(tname).catch(() => {});
      try { unlinkSync(this.recipePath(r.sessionId)); } catch { /* gone */ }
      this.deps.log(`agy: create on profile ${r.profile || DEFAULT_PROFILE} refused - agy is not signed in there (tmux ${tname} closed)`);
      throw new RpcError(ERR.STATE, `Antigravity is not signed in on account ${r.profile || DEFAULT_PROFILE} - no session was started`, { notSignedIn: true, tool: 'antigravity', profile: r.profile || DEFAULT_PROFILE, screen: started.screen });
    }
    const notes: string[] = [];
    // 0.18.31: Default is checked too: agy's own default is Auto, and a session started as "asks first" must not run without asking
    if (started.started && (r.mode || r.runtime)) {
      await this.sleep(1500); // the account and models load first; auto becomes available then
      const m = await this.ensureMode(pane, r.mode);
      started.modeApplied = m.modeApplied;
      if (!m.modeApplied) notes.push(`agy did not switch to mode ${r.mode ?? 'default'} (now ${m.mode ?? 'unknown'})${r.mode === 'auto' ? ' - auto mode may be unavailable for this account; the session runs in the mode shown' : ''}`);
    }
    let promptSent: boolean | undefined;
    if (p.prompt !== undefined) {
      promptSent = false;
      if (started.started) {
        await this.sleep(800);
        const s = (await this.list({}, undefined, undefined)).find(x => x.sessionId === r.sessionId);
        if (s) { try { await this.send(s, { text: p.prompt }); promptSent = true; } catch (e: any) { this.deps.log(`agy: first message not sent: ${e.message}`); } }
      }
    }
    return { sessionId: r.sessionId, tool: 'antigravity', tmux: r.tmux, command: cmd, workerMcp: !!r.workerMcp, role: r.role ?? null, cwd: r.cwd, model: r.model, effort: r.effort, mode: r.mode ?? 'default', addDirs: r.addDirs ?? [], notes, promptSent, ...started };
  }

  private async stopProcess(pid: number) {
    const kill = this.deps.kill || ((p: number, sig: NodeJS.Signals) => process.kill(p, sig));
    try { kill(pid, 'SIGTERM'); } catch {}
    for (let i = 0; i < 40; i++) { if (!this.deps.alive(pid)) return; await this.sleep(250); }
    try { kill(pid, 'SIGKILL'); } catch {}
    for (let i = 0; i < 20; i++) { if (!this.deps.alive(pid)) return; await this.sleep(250); }
    throw new RpcError(ERR.STATE, `process ${pid} did not exit`);
  }

  /** Ends a session Longhall started (its whole longhall-* tmux session). Never touches other sessions. */
  async kill(s: AgySession) {
    const r = s.recipe as AgyRecipe | null;
    if (!r) throw new RpcError(ERR.STATE, 'kill only works for sessions created by Longhall');
    const tname = r.tmux?.session;
    if (!tname || !tname.startsWith('longhall-')) throw new RpcError(ERR.STATE, 'tmux session outside the longhall-* namespace');
    if (s.pid) await this.stopProcess(s.pid).catch(() => {});
    if (await this.deps.tmux.hasSession(tname)) await this.deps.tmux.killSession(tname);
    this.deps.endPending?.(s.sessionId);
    return { ok: true, sessionId: s.sessionId, tmux: tname };
  }

  /**
   * 0.17.4: takes over an agy session started in the user's own terminal (after a confirmation): agy is stopped there
   * (the terminal keeps its shell) and started again in a longhall-* tmux session with --conversation <id>, from a new
   * recipe with the session's model, effort and mode - from then a Longhall session (Clear, Close, Restart, settings,
   * decisions in the panel). A session without a conversation yet, or one that is working, is refused.
   */
  async takeover(s: AgySession, p: { timeoutSec?: number; actor?: string } = {}): Promise<any> {
    if (s.recipe) return { sessionId: s.sessionId, tool: 'antigravity', takenOver: false, note: 'already a Longhall session' };
    if (!this.deps.binary()) throw new RpcError(ERR.STATE, 'agy (Antigravity CLI) is not installed on this machine');
    const conv = s.agy?.conversationId;
    if (!conv) throw new RpcError(ERR.STATE, 'this agy session has no conversation yet - nothing to take over (start a new Antigravity session in Longhall instead)');
    if (s.state === 'working' || s.state === 'permission' || s.background?.length) throw new RpcError(ERR.STATE, 'agy is working (or runs background tasks) - take it over when it is idle', { state: s.state });
    if (!s.cwd || !existsSync(s.cwd)) throw new RpcError(ERR.STATE, `the session's directory does not exist: ${s.cwd || '(none)'}`);
    const base = { cwd: s.cwd, name: s.name || s.agy?.title || 'Antigravity', conversationId: conv };
    // the model and mode as agy was started (flags) when they are valid ids; otherwise agy's defaults
    let r: AgyRecipe;
    try { r = validateAgyRecipe({ ...base, model: s.configuredModel, effort: s.effort, mode: s.permissionMode }); }
    catch { r = validateAgyRecipe(base); }
    r.sessionId = randomUUID();
    r.machine = this.deps.machine;
    r.createdAt = new Date().toISOString();
    if (p.actor) r.createdBy = p.actor;
    mkdirSync(this.dir('logs'), { recursive: true });
    r.logFile = this.dir('logs', `${r.sessionId}.log`);
    (r as any).tmux = null;
    this.saveRecipe(r);
    this.deps.log(`agy: taking over ${s.sessionId} (${s.tmux?.session || 'terminal'}, conversation ${conv}) as ${r.sessionId}`);
    try {
      const res: any = await this.restart({ ...s, recipe: r } as AgySession, { timeoutSec: p.timeoutSec });
      return { ...res, takenOver: true, previousSessionId: s.sessionId, newSessionId: r.sessionId, from: s.tmux?.session || null };
    } catch (e) { try { unlinkSync(this.recipePath(r.sessionId)); } catch { /* gone */ } throw e; }
  }

  /**
   * 0.23.29: waits until the session's turn has ended before a restart stops agy. A turn waiting for a decision (agy's
   * permission dialog, a Longhall form) is part of the turn: before, only "working" was waited for, so a restart picked
   * during an open permission dialog killed agy at once - the command was interrupted and the panel's card pointed at a
   * dialog that no longer existed. Panel decisions go through while this waits (nothing here holds the pane); the
   * screen is read once more right before the stop, so a dialog that opened a moment ago still holds the restart.
   * Background tasks hold it too (0.23.31): stopping agy would kill them.
   */
  private async waitTurnEnd(s: AgySession, sid: string, changes: Record<string, unknown>, timeoutSec: number): Promise<AgySession> {
    const t0 = Date.now();
    const midTurn = (x: AgySession, sc?: AgyScreen | null) => !!x.pid && (sc
      ? sc.working || !!sc.tasks || sc.dialog?.kind === 'permission' || !!this.deps.hasPending?.(x.sessionId)
      : x.state === 'working' || !!x.background?.length || (x.state === 'permission' && (!x.dialog || x.dialog.kind === 'permission')));
    let cur = s;
    this.restartWaits.set(sid, { changes, since: new Date().toISOString() });
    try {
      for (;;) {
        let busy = midTurn(cur);
        if (!busy && cur.pid && cur.tmux) busy = midTurn(cur, await this.screenOf(cur.tmux.pane, true));
        if (!busy) return cur;
        if (Date.now() - t0 > timeoutSec * 1000) {
          throw new RpcError(ERR.TIMEOUT, `the session did not finish its turn or background tasks within ${timeoutSec} s${cur.state === 'permission' ? ' (it still waits for a decision)' : ''} - it was not restarted`, { sessionId: sid, state: cur.state });
        }
        await this.sleep(1000);
        cur = (await this.get(s.sessionId)) || cur;
      }
    } finally { this.restartWaits.delete(sid); }
  }

  /** Restart of a Longhall session: waits until its turn ends (decisions included), stops agy, starts it again with --conversation <id>. */
  async restart(s: AgySession, p: { timeoutSec?: number; changes?: any; takeover?: boolean; confirm?: boolean; actor?: string; workerMcp?: any } = {}): Promise<any> {
    if (p.takeover && !s.recipe) {
      if (!p.confirm) throw new RpcError(ERR.NEEDS_CONFIRM, 'takeover requires confirm (a user decision)');
      return this.takeover(s, { timeoutSec: p.timeoutSec, actor: p.actor });
    }
    const r0 = s.recipe as AgyRecipe | null;
    if (!r0) throw new RpcError(ERR.STATE, 'restart works only for Antigravity sessions created by Longhall');
    const bin = this.deps.binary();
    if (!bin) throw new RpcError(ERR.STATE, 'agy (Antigravity CLI) is not installed on this machine');
    const ch = p.changes || {};
    let r: AgyRecipe;
    // 0.23.29: the effort of an id that carries one follows the id (a new model drops the old effort; a recipe saved
    // before 0.23.29 with a conflicting effort is repaired instead of refused)
    const merged = { ...r0, ...pick(ch, ['model', 'effort', 'mode', 'remoteControl', 'name', 'addDirs', 'role']) };
    if (ch.effort === undefined && agyModelEffort(merged.model)) merged.effort = null;
    // 0.23.30: an effort picked for an id that carries one switches the id ("gemini-4-neon-low" + high -> "-high")
    else if (ch.effort && ch.model === undefined && agyModelEffort(merged.model)) { merged.model = String(merged.model).replace(/-(low|medium|high|xhigh|max)$/i, `-${String(ch.effort).toLowerCase()}`); merged.effort = null; }
    try { r = { ...validateAgyRecipe(merged), sessionId: r0.sessionId, tmux: r0.tmux, createdAt: r0.createdAt, clearedFrom: r0.clearedFrom, clearedAt: r0.clearedAt, machine: r0.machine, logFile: r0.logFile, conversationId: s.agy?.conversationId || r0.conversationId, workerMcp: r0.workerMcp ?? null, ...(r0.profile ? { profile: r0.profile } : {}) }; if (r.profile) this.profileFor(r); }
    catch (e: any) { throw new RpcError(ERR.PARAMS, e.message); }
    this.prepare(r, p.workerMcp, 'resume');
    const cur = await this.waitTurnEnd(s, r0.sessionId, pick(ch, ['model', 'effort', 'mode', 'remoteControl', 'name', 'addDirs', 'role']), p.timeoutSec ?? 300);
    if (cur.pid) await this.stopProcess(cur.pid);
    this.deps.endPending?.(r.sessionId);
    let pane = r.tmux?.pane || null;
    const panes = await this.deps.tmux.listPanes();
    if (!pane || !panes.some(x => x.paneId === pane)) {
      const tname = r.tmux?.session && !(await this.deps.tmux.hasSession(r.tmux.session)) ? r.tmux.session : await this.uniqueTmuxName(r.name);
      pane = await this.deps.tmux.newSession(tname, r.cwd);
      r.tmux = { session: tname, window: 0, pane };
      await this.sleep(400);
    }
    this.saveRecipe(r);
    const cmd = buildAgyCommand(r, bin, { resume: true });
    await this.deps.tmux.sendLiteral(pane, cmd);
    await this.deps.tmux.sendKeys(pane, 'Enter');
    const started: any = await this.waitReady(pane, false, 45000, r.profile || DEFAULT_PROFILE);
    const notes: string[] = r.conversationId ? [] : ['no agy conversation yet - started a new one'];
    if (started.started && (r.mode || r.runtime)) {
      await this.sleep(1500);
      const m = await this.ensureMode(pane, r.mode);
      started.modeApplied = m.modeApplied;
      if (!m.modeApplied) notes.push(`agy did not switch to mode ${r.mode ?? 'default'} (now ${m.mode ?? 'unknown'})`);
    }
    return { sessionId: r.sessionId, tool: 'antigravity', tmux: r.tmux, command: cmd, ...(p.workerMcp && r.workerMcp ? { workerMcp: true } : {}), role: r.role ?? null, resumed: !!r.conversationId, mode: r.mode ?? 'default', addDirs: r.addDirs ?? [], notes, ...started };
  }
}

/** `agy models` output: "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)" per line (header lines skipped). */
export function parseAgyModels(out: string): { id: string; displayName: string }[] {
  const res: { id: string; displayName: string }[] = [];
  for (const l of String(out || '').split('\n')) { const m = /^([A-Za-z0-9._:-]+)\t+(.+?)\s*$/.exec(l); if (m) res.push({ id: m[1], displayName: m[2] }); }
  return res;
}

function pick(o: any, keys: string[]) { const out: any = {}; for (const k of keys) if (o && o[k] !== undefined) out[k] = o[k]; return out; }

/**
 * 0.16.13: agy's first-run setup on a machine (the theme picker and the rest of onboarding) or a sign-in screen: the
 * session waits for someone at the terminal. A readable reason for create instead of "did not start".
 */
export function agySetupScreen(screen: string): { kind: 'onboarding' | 'login'; reason: string } | null {
  const t = String(screen || '');
  // 0.28.1: agy 1.5 on a profile without a login: "Welcome to the Antigravity CLI. You are currently not signed in. /
  // Select login method: > 1. Google OAuth  2. Use a Google Cloud project"
  if (/sign in|not signed in|log ?in to|select (a )?log ?in method|authenticate|login required|choose an? (account|sign-in)/i.test(t) && !/❯\s*$/m.test(t)) {
    return { kind: 'login', reason: 'agy on this machine is not signed in - run `agy` once in a terminal on it and sign in, then create the session again' };
  }
  if (/(choose|select|pick)\s+(a\s+|your\s+)?(color\s+)?theme|theme:|welcome to (google )?antigravity|get started|onboarding|setup wizard/i.test(t)) {
    return { kind: 'onboarding', reason: 'agy on this machine is waiting for its first-run setup (theme and the rest of onboarding) - run `agy` once in a terminal on it and finish the setup, then create the session again' };
  }
  return null;
}
