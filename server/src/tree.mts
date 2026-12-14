// Tree for the panel: machines > directories (dirs.list + session cwd) > sub-projects > sessions. Pure function (tested).
import { createHash } from 'node:crypto';

export interface DirInfo {
  path: string; name: string; exists?: boolean; hasClaudeMd?: boolean; mcpServers?: { name: string; scope: string }[];
  /** display aliases (0.14.0): the basename plus configured ones; a leading alias is stripped from session names in the tree */
  aliases?: string[];
  /** project markers of the directory (CLAUDE.md, .claude, .mcp.json; agents 0.14.0+) */
  markers?: string[];
}

export interface SessionNode {
  /** 0.24.3: account profile the session runs on; absent = the machine's own logins */
  profile?: string;
  openFormIds?: string[];
  sessionId: string; name: string | null; cwd: string | null; kind: string; state: string; stateSource: string;
  managed: boolean; adopted: boolean; tmux: { session: string; window: number; pane: string } | null; pid: number | null;
  model: string | null; effort: string | null; permissionMode: string | null; lastActivity: string | null;
  remoteControl: boolean | null; claudeVersion: string | null; pending: number; writable: boolean; stale?: boolean;
  role: string | null; orderId: string | null;
  /** 0.16.30: persona and function of the role ("Sindri", "Builder"); null = not set (the UI shows the role id) */
  rolePersona: string | null; roleTitle: string | null;
  /** TUI dialog open (permission after the request expired, plan, question, menu) - from the pane capture */
  dialog: any | null;
  /** draft in the input box (e.g. an interrupted prompt restored after Escape) */
  draft: string | null;
  /** expired Longhall request of this session (the TUI dialog is still open) */
  expiredRequest: any | null;
  /** 0.16.3: Claude's text above a TUI dialog without a live request (from the terminal screen) */
  dialogLead?: string | null;
  lastEvent: string | null; eventAt: string | null;
  /** model from the recipe / start flags; `model` = model of the last API request */
  configuredModel: string | null;
  /** tool (0.11.0): claude | codex | antigravity (0.14.0) */
  tool: 'claude' | 'codex' | 'antigravity';
  /** Codex subagent thread: the parent thread (shown nested under it) */
  parentId: string | null;
  /** 0.23.32: finished working and not opened by the user since */
  unseen?: boolean;
  /** nesting depth in the directory (subagent threads under their parent) */
  depth?: number;
  /** Codex details (originator, owner, sandbox, approval policy, subagent path, CLI version) */
  codex?: {
    openQuestionCount?: number;
    originator: string | null; owner: string | null; sandbox: string | null; approvalPolicy: string | null; agentPath: string | null; agentNickname: string | null; loaded: boolean; version: string | null;
    /** 0.15.2: settings changed in Longhall (sessions.set) that apply with the thread's next turn */
    pending?: { model?: string; effort?: string; approvalPolicy?: string; sandbox?: string } | null;
  } | null;
  /** 0.18.34: stopped on a plan limit or credits (any tool); resetsAt from the plan limits */
  limitStop?: { kind: string; message: string; at: string | null; provider: string; resetsAt?: string | null; autoResume?: boolean };
  /** Antigravity details (0.14.0): agy conversation id, mode, index title */
  agy?: { permissionChoices?: { decision: 'yes' | 'no' | 'session'; key: string; label: string }[]; conversationId: string | null; mode: string | null; title: string | null } | null;
  /** directory the session is grouped by (process / recipe cwd; falls back to cwd) */
  groupCwd?: string | null;
  /** session directory relative to its tree node, e.g. "web/" (null = the node's directory itself) */
  relCwd?: string | null;
  /** /clear in this session (0.14.0): pending = the panel asks what the session will work on now */
  cleared?: { from: string | null; at: string | null; pending: boolean } | null;
  /** 0.15.3: model / effort / mode picked while the session worked - the agent applies them when it is idle again */
  pendingSet?: { changes: { model?: string; effort?: string; permissionMode?: string; name?: string }; at: string; waiting: string | null; failed: { changes: { model?: string; effort?: string; permissionMode?: string; name?: string }; reason: string; needsRestart: boolean; at: string } | null } | null;
  /** 0.15.3: context usage (Claude Code status line or the Codex rollout): tokens of the last request's context, window size */
  context?: { used: number | null; size: number | null; pct: number | null; source: string; at: string | null } | null;
  /** 0.15.3: agents still running in the background (TUI footer), also after the main turn ended; 0.23.35: shells, monitors, tasks too */
  background?: { kind: string; name: string; label: string; elapsed: string | null; elapsedSec: number | null; tokens: string | null }[];
}

export interface DirNode extends DirInfo {
  configured: boolean; sessions: SessionNode[];
  /** sub-project node (0.14.0): the configured directory it is nested under (listed right after it) */
  parent?: string | null;
  aliases: string[];
}

export interface MachineNode {
  name: string; status: string; since: number; lastError: string | null; info: any; stale: boolean;
  dirs: DirNode[]; permissions: any[]; sessionsAt: number | null;
  /** 0.17.1: Claude Code login (null = not checked / old agent) */
  claudeAuth?: any;
}

const STATE_ORDER: Record<string, number> = { permission: 0, waiting: 1, working: 2, idle: 3, unknown: 4, ended: 9 };

export function sessionNode(s: any, pendingCount: number, stale = false): SessionNode {
  const tool: SessionNode['tool'] = s.tool === 'codex' ? 'codex' : s.tool === 'antigravity' ? 'antigravity' : 'claude';
  // a Codex thread has no process of its own and never ends (its state comes from the app-server or the rollout tail):
  // an old idle thread is a quiet session in the panel ("Older"), like a long idle Claude Code session
  const live = tool === 'codex' ? true : !!s.pid && s.state !== 'ended';
  const cx = tool === 'codex' ? s.codex || {} : null;
  return {
    tool, parentId: s.parentId ?? null,
    ...(Array.isArray(s.openFormIds) ? { openFormIds: stale ? [] : s.openFormIds } : {}),
    codex: cx ? { ...(cx.restarting ? { restarting: true } : {}), ...(cx.restartedAt ? { restartedAt: cx.restartedAt } : {}), ...(cx.openQuestionCount > 0 ? { openQuestionCount: cx.openQuestionCount } : {}), originator: cx.originator ?? null, owner: cx.owner ?? null, sandbox: cx.sandbox ?? null, approvalPolicy: cx.approvalPolicy ?? null, agentPath: cx.agentPath ?? null, agentNickname: cx.agentNickname ?? null, loaded: !!cx.loaded, version: s.toolVersion ?? null, pending: cx.pending && typeof cx.pending === 'object' ? cx.pending : null } : null,
    sessionId: s.sessionId, name: s.name ?? null, cwd: s.cwd ?? null, kind: s.kind || 'interactive', state: stale ? 'unknown' : (s.state || 'unknown'),
    stateSource: s.stateSource || 'none', managed: !!s.managed, adopted: !!s.recipe?.adopted, tmux: s.tmux ?? null, pid: s.pid ?? null,
    model: s.model ?? null, effort: s.effort ?? null, permissionMode: s.permissionMode ?? null, lastActivity: s.lastActivity ?? null,
    remoteControl: s.remoteControl ?? null, claudeVersion: s.claudeVersion ?? null, pending: pendingCount,
    writable: tool === 'codex' ? !stale && !!s.writable : !stale && live && !!s.tmux, stale: stale || undefined, role: s.recipe?.role ?? null, rolePersona: s.recipe?.role && typeof s.rolePersona === 'string' ? s.rolePersona : null, roleTitle: s.recipe?.role && typeof s.roleTitle === 'string' ? s.roleTitle : null, orderId: s.recipe?.orderId ?? null,
    dialog: !stale && live ? s.dialog ?? null : null, draft: !stale && live ? s.draft ?? null : null,
    expiredRequest: !stale && live && s.dialog ? s.expiredRequest ?? null : null,
    dialogLead: !stale && live && s.dialog ? s.dialogLead ?? null : null,
    lastEvent: s.lastEvent ?? null, eventAt: s.eventAt ?? null, configuredModel: s.configuredModel ?? null,
    // 0.24.3: the account profile the session runs on (the agent's sessions.list) - without it the panel showed no
    // profile badge and the machine owner's limits for a session of a profile
    ...(typeof s.profile === 'string' && s.profile && s.profile !== 'default' ? { profile: s.profile } : {}),
    ...(s.limitStop && s.state !== 'ended' ? { limitStop: s.limitStop } : {}),
    agy: tool === 'antigravity' ? { permissionChoices: s.agy?.permissionChoices || [], conversationId: s.agy?.conversationId ?? null, mode: s.agy?.mode ?? s.permissionMode ?? null, title: s.agy?.title ?? null } : null,
    groupCwd: s.groupCwd ?? null, relCwd: null, cleared: s.cleared ?? null,
    pendingSet: !stale ? pendingSetOf(s.pendingSet) : null,
    context: s.context && typeof s.context === 'object' ? { used: num(s.context.used), size: num(s.context.size), pct: num(s.context.pct), source: String(s.context.source || ''), at: s.context.at ?? null } : null,
    background: !stale && live && Array.isArray(s.background) && s.background.length ? s.background.slice(0, 20).map((b: any) => ({ kind: String(b.kind || 'agent'), name: String(b.name || ''), label: String(b.label || ''), elapsed: b.elapsed ?? null, elapsedSec: num(b.elapsedSec), tokens: b.tokens ?? null })) : undefined,
  };
}

const num = (x: any): number | null => (typeof x === 'number' && isFinite(x) ? x : null);
const pickChanges = (c: any) => { const o: Record<string, string> = {}; for (const k of ['model', 'effort', 'permissionMode', 'name']) if (c && typeof c[k] === 'string') o[k] = c[k]; return o; };

/** Queued live changes of a session (0.15.3); null when nothing is queued and nothing failed. */
export function pendingSetOf(ps: any): SessionNode['pendingSet'] {
  if (!ps || typeof ps !== 'object') return null;
  const changes = pickChanges(ps.changes);
  const failed = ps.failed && typeof ps.failed === 'object' && Object.keys(pickChanges(ps.failed.changes)).length
    ? { changes: pickChanges(ps.failed.changes), reason: String(ps.failed.reason || ''), needsRestart: !!ps.failed.needsRestart, at: String(ps.failed.at || '') } : null;
  if (!Object.keys(changes).length && !failed) return null;
  return { changes, at: String(ps.at || ''), waiting: typeof ps.waiting === 'string' ? ps.waiting : null, failed };
}

const baseName = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;
const strip = (p: string) => p.replace(/\/+$/, '') || '/';
const under = (p: string, dir: string) => p === dir || p.startsWith(dir === '/' ? '/' : dir + '/');

/** Aliases of a directory: its basename, the agent's aliases, then the server's `dirAliases` (by path or basename). */
export function aliasesFor(path: string, own: string[] | undefined, config: Record<string, string[]> | undefined): string[] {
  const out = [baseName(path), ...(own || [])];
  for (const [k, v] of Object.entries(config || {})) if (Array.isArray(v) && (strip(k) === strip(path) || k === baseName(path))) out.push(...v.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()));
  return [...new Set(out)];
}

export interface BuildOpts {
  /** server.json `dirAliases` (0.14.0): directory path or basename -> aliases stripped from session names in the tree */
  aliases?: Record<string, string[]>;
}

/**
 * Directory nodes of a machine: configured directories (longest prefix of the session's grouping directory), each
 * followed by its sub-projects (0.14.0: a subdirectory with its own CLAUDE.md / .claude / .mcp.json, reported by the
 * agent as `project.root`), then directories known only from sessions. A session elsewhere below a node gets its
 * relative directory as `relCwd` ("web/").
 */
export function buildDirs(dirs: DirInfo[], sessions: any[], perms: any[], stale = false, opts: BuildOpts = {}): DirNode[] {
  const pendingBy = new Map<string, number>();
  for (const p of perms) if (p.sessionId) pendingBy.set(p.sessionId, (pendingBy.get(p.sessionId) || 0) + 1);
  const nodes: DirNode[] = dirs.map(d => ({ ...d, configured: true, sessions: [], aliases: aliasesFor(d.path, d.aliases, opts.aliases) }));
  const byLen = [...nodes].sort((a, b) => b.path.length - a.path.length);
  const adhoc = new Map<string, DirNode>();
  const subs = new Map<string, DirNode>();
  for (const s of sessions) {
    const node = sessionNode(s, pendingBy.get(s.sessionId) || 0, stale);
    // grouping directory: process / recipe cwd before the transcript cwd; sessions in Longhall worktrees
    // (<repo>/.longhall-worktrees/<name>) are grouped under the repo directory
    const raw: string | null = s.groupCwd || s.cwd || null;
    const cwd: string | null = raw ? strip(raw.replace(/\/\.longhall-worktrees\/[^/]+(\/.*)?$/, '')) : null;
    let target = cwd ? byLen.find(d => under(cwd, strip(d.path))) : undefined;
    if (target && cwd) {
      const base = strip(target.path);
      const root: string | null = s.project?.root && typeof s.project.root === 'string' ? strip(s.project.root) : null;
      if (root && root !== base && under(root, base) && under(cwd, root)) {
        let sub = subs.get(root);
        if (!sub) {
          sub = { path: root, name: root.slice(base.length + 1), configured: false, parent: target.path, sessions: [], markers: Array.isArray(s.project.markers) ? s.project.markers : [], aliases: [...new Set([baseName(root), ...aliasesFor(root, [], opts.aliases).slice(1), ...target.aliases])] };
          subs.set(root, sub);
        }
        target = sub;
        node.relCwd = cwd === root ? null : `${cwd.slice(root.length + 1)}/`;
      } else node.relCwd = cwd === base ? null : `${cwd.slice(base.length + 1)}/`;
    }
    if (!target) {
      const key = cwd || '(unknown directory)';
      target = adhoc.get(key);
      if (!target) { target = { path: key, name: cwd ? baseName(cwd) : '(unknown directory)', configured: false, sessions: [], aliases: cwd ? aliasesFor(cwd, [], opts.aliases) : [] }; adhoc.set(key, target); }
    }
    target.sessions.push(node);
  }
  for (const d of [...nodes, ...subs.values(), ...adhoc.values()]) {
    d.sessions.sort((a, b) => {
      const ea = a.state === 'ended' ? 1 : 0, eb = b.state === 'ended' ? 1 : 0;
      if (ea !== eb) return ea - eb;
      return (b.lastActivity || '').localeCompare(a.lastActivity || '');
    });
    d.sessions = nestChildren(d.sessions);
  }
  const out: DirNode[] = [];
  for (const n of nodes) out.push(n, ...[...subs.values()].filter(x => x.parent === n.path).sort((a, b) => a.name.localeCompare(b.name)));
  return [...out, ...[...adhoc.values()].sort((a, b) => a.path.localeCompare(b.path))];
}

/** Codex subagent threads right after their parent (recursively, depth + 1) when the parent is in the same list. */
export function nestChildren(list: SessionNode[]): SessionNode[] {
  const ids = new Set(list.map(s => s.sessionId));
  const kids = new Map<string, SessionNode[]>();
  const roots: SessionNode[] = [];
  for (const s of list) {
    if (s.parentId && ids.has(s.parentId) && s.parentId !== s.sessionId) (kids.get(s.parentId) || kids.set(s.parentId, []).get(s.parentId)!).push(s);
    else roots.push(s);
  }
  const out: SessionNode[] = [];
  const walk = (s: SessionNode, depth: number, seen: Set<string>) => {
    if (seen.has(s.sessionId)) return;
    seen.add(s.sessionId);
    out.push(depth ? { ...s, depth } : s);
    for (const k of kids.get(s.sessionId) || []) walk(k, depth + 1, seen);
  };
  const seen = new Set<string>();
  for (const r of roots) walk(r, 0, seen);
  for (const s of list) if (!seen.has(s.sessionId)) out.push(s);
  return out;
}

export function stateRank(s: string) { return STATE_ORDER[s] ?? 5; }

/**
 * 0.26.23: the tree with the fields removed that change on nearly every agent poll without changing a session card:
 * activity times (lastActivity, eventAt, the hook event name lastEvent), context counters, what background tasks are
 * called and how long they run (the first task appearing or the last one ending still counts), the terminal draft, the machine's sessionsAt
 * and its login check's time; sessions in a directory by id (their display order follows lastActivity). State, dialogs, requests, forms,
 * names, pins and everything else a waiting card is built from stay.
 */
export function significantTree(machines: MachineNode[]): unknown {
  return machines.map(m => ({
    ...m, sessionsAt: undefined,
    claudeAuth: m.claudeAuth && typeof m.claudeAuth === 'object' ? { ...m.claudeAuth, checkedAt: undefined, daysLeft: undefined } : m.claudeAuth,
    dirs: m.dirs.map(d => ({
      ...d,
      sessions: [...d.sessions].sort((a, b) => (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0)).map(s => ({
        ...s, lastActivity: undefined, eventAt: undefined, lastEvent: undefined, context: undefined,
        // measured on a hub with 52 sessions: with only the fields above removed, two of three polls still "changed" -
        // background task labels, the text typed into a terminal (draft), where the state was read from, and the
        // working directory of a session that has its own group directory. A card shows none of them; whether any
        // background task runs stays (the chip shows "working" for it), how many does not
        draft: undefined, stateSource: undefined, relCwd: undefined, cwd: s.groupCwd ? undefined : s.cwd,
        background: (s.background?.length ?? 0) > 0,
      })),
    })),
  }));
}

const hash12 = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

/**
 * 0.26.23: `<sig>-<full>` of the tree (see significantTree) and the serialized machines it was computed from. `full`
 * leaves out only the machine's sessionsAt (the time of the agent's last list, new on every poll even when nothing in it
 * changed - the hub's own change detection in emitMachine ignores it too); otherwise every tree would be "changed".
 */
export function treeVersion(machines: MachineNode[]): { json: string; sig: string; full: string; version: string } {
  const json = JSON.stringify(machines);
  const sig = hash12(JSON.stringify(significantTree(machines)));
  // a key in JSON text is never inside a string value (quotes there are escaped)
  const full = hash12(json.replace(/"sessionsAt":(?:-?\d+(?:\.\d+)?|null),?/g, ''));
  return { json, sig, full, version: `${sig}-${full}` };
}
