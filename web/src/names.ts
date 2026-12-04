// Session names in the tree. Since 0.14.3 the tree shows a session's name exactly as given (the 0.14.0 alias
// stripping is gone - stripAlias stays only as a helper); a session without a name is a muted "untitled". Real
// sessions are never renamed.
// Pure functions without React (tests: web/test/names.test.ts).
import type { SessionNode, DirNode, MachineNode } from './types';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The name without one leading alias followed by " - ", ": " or whitespace (or nothing). Longest alias first. A
 * numbered name ("Assistant 2 - vendor") keeps its alias: "2 - vendor" alone would read as noise.
 */
export function stripAlias(name: string, aliases: string[] | null | undefined): string {
  const n = name.trim();
  for (const a of [...new Set((aliases || []).map(x => x.trim()).filter(Boolean))].sort((x, y) => y.length - x.length)) {
    const m = new RegExp(`^${esc(a)}(?:\\s+[-–—]\\s+|\\s*:\\s+|\\s*[-–—:]?\\s*$|\\s+)`, 'i').exec(n);
    if (!m) continue;
    const rest = n.slice(m[0].length).trim();
    if (/^\d+\b/.test(rest)) continue;
    return rest;
  }
  return n;
}

export interface ShownName {
  /** what the row shows */
  text: string;
  /** the full name (tooltip, header) */
  full: string;
  /** nothing left after stripping, or no name at all - show muted "untitled" and offer naming */
  untitled: boolean;
  /** short session id (shown next to "untitled") */
  shortId: string;
  /** 0.15.7: a rename queued while the session works - `text` is the new name with " *", `name` the new name alone */
  pending?: boolean;
  /** the name without the pending mark (prefill of the name field) */
  name?: string;
}

/**
 * Display name of a session (0.14.3): exactly the name the user gave - no aliases stripped, no shortening. Only a
 * session without any name is "untitled" (with its short id in the tooltip). `aliases` is accepted and ignored.
 */
export function shownName(s: Pick<SessionNode, 'name' | 'sessionId'> & { pendingSet?: SessionNode['pendingSet'] }, _aliases?: string[] | null): ShownName {
  const shortId = s.sessionId.slice(0, 8);
  const full = (s.name || '').trim();
  // 0.15.7: a queued rename shows at once, marked like the queued model / effort / mode
  const q = (s.pendingSet?.changes?.name || '').trim();
  if (q && q !== full) return { text: `${q} *`, full: `${q} - renames when the current turn ends${full ? ` (now: ${full})` : ''}`, untitled: false, shortId, pending: true, name: q };
  if (!full) return { text: 'untitled', full: shortId, untitled: true, shortId };
  return { text: full, full, untitled: false, shortId, name: full };
}

/**
 * Secondary row label: the session's relative directory ("web/"). Rows with the same shown text get a number instead
 * (0.14.3: "(2)" after the name, see duplicates) - no short ids or tmux names in the row; the id stays in the tooltip.
 */
export function secondaryLabel(s: Pick<SessionNode, 'relCwd'>): string | null {
  return s.relCwd || null;
}

/**
 * Per machine: `machine/sessionId` of rows whose shown text repeats in the same directory node -> their number
 * (1, 2, 3 ... in a stable order: by session id).
 */
export function duplicates(tree: MachineNode[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of tree) for (const d of m.dirs) {
    const by = new Map<string, SessionNode[]>();
    // 0.16.11: an ended session does not make a live one a duplicate ("Aboutcars (2)" after the first one was closed)
    for (const s of d.sessions) { if (s.state === 'ended') continue; const k = shownName(s, d.aliases).text.toLowerCase(); by.set(k, [...(by.get(k) || []), s]); }
    for (const arr of by.values()) if (arr.length > 1) [...arr].sort((x, y) => x.sessionId.localeCompare(y.sessionId)).forEach((s, i) => out.set(`${m.name}/${s.sessionId}`, i + 1));
  }
  return out;
}

/** Top-level directory nodes and the sub-project nodes nested under each (servers older than 0.14.0 send no `parent`). */
export function dirTree(dirs: DirNode[]): { dir: DirNode; children: DirNode[] }[] {
  const paths = new Set(dirs.map(d => d.path));
  return dirs.filter(d => !d.parent || !paths.has(d.parent)).map(d => ({ dir: d, children: dirs.filter(x => x.parent === d.path) }));
}

/** Title suggestion for a new session: role and directory, e.g. "Builder - support"; '' without either. */
export function suggestTitle(dirPath: string, role?: string | null, roleLabel?: string | null): string {
  const base = (dirPath || '').replace(/\/+$/, '').split('/').pop() || '';
  const r = (roleLabel || role || '').trim();
  return [r, base].filter(Boolean).join(' - ');
}

/**
 * Default name when the title is left empty: the directory name. Under its directory the tree shows such a session as
 * "untitled" with the naming action; the agent makes the tmux session name unique (longhall-<dir>-2, ...).
 */
/**
 * Directory preselected in the New session dialog (0.15.2): the directory node the dialog was opened from always wins
 * (for every tool), then the directory last used on that machine, then the machine's first directory.
 */
export function initialDir(fromTree: string | null | undefined, lastUsed: string | null | undefined, dirs: { path: string }[]): string {
  if (fromTree) return fromTree;
  if (lastUsed && dirs.some(d => d.path === lastUsed)) return lastUsed;
  return dirs[0]?.path || '';
}

/** Choices the New session dialog remembers after a start - for every tool (0.15.2: Codex and Antigravity too). */
export function rememberChoice<P extends { machine?: string; tool?: string; dirs?: Record<string, string> }>(prefs: P, machine: string, tool: string, dir: string, extra: Partial<P> = {}): P {
  return { ...prefs, ...extra, machine, tool, dirs: { ...(prefs.dirs || {}), ...(dir && dir !== '__custom' ? { [machine]: dir } : {}) } };
}

export function defaultTitle(dirPath: string): string {
  return (dirPath || '').replace(/\/+$/, '').split('/').pop() || 'session';
}

/** First line of a text cut to `max` characters at a word boundary (a name suggestion from a message). */
export function nameFromText(text: string | null | undefined, max = 48): string {
  const l = String(text || '').split('\n').map(x => x.trim()).find(Boolean) || '';
  const t = l.replace(/^\/\S+\s*/, '').replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return (cut.slice(0, cut.lastIndexOf(' ') > 20 ? cut.lastIndexOf(' ') : max)).replace(/[\s,.;:-]+$/, '') + '…';
}

/**
 * 0.23.14: the directory after a role was picked in the new session dialog. Picking the coordinator role moves it to
 * the coordinator's home of that machine and remembers where it was; picking another role while still in the home goes
 * back there. A directory the user chose meanwhile is kept. Without a home (older agent) nothing changes.
 */
export function coordinatorDirChoice(role: string, dir: string, home: string | null, before: string | null): { dir: string; before: string | null } {
  if (!home) return { dir, before };
  if (role === 'jarl') return dir === home ? { dir, before } : { dir: home, before: dir };
  return dir === home && before ? { dir: before, before: null } : { dir, before };
}
