import { sessionWaiting } from './sessionPresentation.ts';
// "Recent" above the tree and quiet sessions in it (0.14.1): with dozens of sessions the tree shows what is actually
// being worked on. Recent = the N live sessions active most recently (0.16.27: no time window - it showed
// only the last 6 h, at most 8; needing you always counts), newest first, across machines. Codex threads Longhall did
// not start and that are quiet stay out (Codex Desktop lists them for 7 days). Quiet = live, idle and without activity for QUIET_HOURS - folded under "Older" in
// their directory. 0.18.5: N is the user's setting (Settings > Display, the same on every device): RECENT_MIN-RECENT_LIMIT,
// RECENT_DEFAULT until set. Pure functions (tests: web/test/recent.test.ts).
import type { MachineNode, SessionNode, DirNode } from './types';

export const RECENT_DEFAULT = 10, RECENT_MIN = 3, RECENT_LIMIT = 30;
/** The stored setting as a row count: a whole number in range, otherwise the default (also before it loads). */
export const recentCountOf = (v: unknown): number => Number.isInteger(v) && (v as number) >= RECENT_MIN && (v as number) <= RECENT_LIMIT ? v as number : RECENT_DEFAULT;
export const QUIET_HOURS = 24;

const at = (s: SessionNode) => (s.lastActivity ? Date.parse(s.lastActivity) || 0 : 0);

/** Working (also in the background), waiting for a permission, an open terminal dialog or a pending request: never hidden as old. */
export const needsAttention = (s: SessionNode) => s.state === 'restarting' || s.state === 'working' || s.state === 'permission' || sessionWaiting(s).count > 0 || (s.state !== 'ended' && !!s.background?.length);

export function isQuiet(s: SessionNode, now = Date.now()): boolean {
  if (s.state === 'ended' || needsAttention(s)) return false;
  const t = at(s);
  return !t || now - t > QUIET_HOURS * 3600e3;
}

/**
 * 0.18.12: a closed session - ended, or a Claude Code session whose process is gone (no pid, no tmux pane:
 * nothing left to talk to). Codex threads and Antigravity sessions have no pid of their own: only "ended" counts there.
 */
export function isClosed(s: SessionNode): boolean {
  if (s.state === 'ended') return true;
  const tool = s.tool || 'claude';
  // both reported as gone (null); a node without the fields (an older hub) does not count as closed
  return tool === 'claude' && s.pid === null && s.tmux === null;
}

export interface RecentItem { m: MachineNode; s: SessionNode; dir: DirNode }

/**
 * 0.18.12: the Pinned section - pinned sessions in the pin order, without closed ones (seen 19.11.2026: nine
 * closed Codex threads stood there). The pin stays: a session reopened with the same id shows again.
 */
export function pinnedSessions(tree: MachineNode[], pins: string[], skip: string | null = null): RecentItem[] {
  const out: RecentItem[] = [];
  for (const key of pins) {
    if (key === skip) continue;
    const i = key.indexOf('/');
    const m = tree.find(x => x.name === key.slice(0, i));
    for (const dir of m?.dirs || []) {
      const s = dir.sessions.find(x => x.sessionId === key.slice(i + 1));
      if (s) { if (!isClosed(s)) out.push({ m: m!, s, dir }); break; }
    }
  }
  return out;
}

export function recentSessions(tree: MachineNode[], keep: (s: SessionNode, m: MachineNode) => boolean = () => true, now = Date.now(), max = RECENT_DEFAULT): RecentItem[] {
  const out: RecentItem[] = [];
  for (const m of tree) {
    if (m.status !== 'online') continue;
    for (const dir of m.dirs) for (const s of dir.sessions) {
      if (isClosed(s) || (s.depth || 0) > 0 || !keep(s, m)) continue;
      if (needsAttention(s) || !(s.tool === 'codex' && s.writable === false && isQuiet(s, now))) out.push({ m, s, dir });
    }
  }
  // needing you first (never cut off by the limit), then by the last activity
  return out.sort((a, b) => Number(needsAttention(b.s)) - Number(needsAttention(a.s)) || at(b.s) - at(a.s)).slice(0, max);
}

/** Active right now: working, needing you, or a conversation entry in the last minute ("now" in the list). */
export const isHot = (s: SessionNode, now = Date.now()) => needsAttention(s) || now - at(s) < 45e3;

/**
 * Order of the Recent rows (0.14.2): sessions active right now on top, in a sticky order (a session entering that
 * group goes first, the others keep their places - sorting by the last activity swapped them all the time); below
 * them the rest by the last activity (it only changes when a session gets active again, i.e. moves up anyway).
 * Returns the rows and the new sticky order of the top group.
 */
export function orderRecent<T extends { s: SessionNode }>(fresh: T[], key: (x: T) => string, prevHot: string[], now = Date.now()): { items: T[]; hot: string[] } {
  const hot = fresh.filter(x => isHot(x.s, now));
  const known = new Set(prevHot);
  const byKey = new Map(hot.map(x => [key(x), x]));
  const top = [...hot.filter(x => !known.has(key(x))), ...prevHot.map(k => byKey.get(k)).filter((x): x is T => !!x)];
  const rest = fresh.filter(x => !isHot(x.s, now)).sort((a, b) => at(b.s) - at(a.s));
  return { items: [...top, ...rest], hot: top.map(key) };
}
