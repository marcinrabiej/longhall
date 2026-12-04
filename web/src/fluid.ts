// Panel fluidity helpers (0.16.14): structural sharing of snapshots and following a session across a /clear.
import type { MachineNode, SessionNode } from './types';

/**
 * 0.16.14: structural sharing - parts of a new snapshot equal to the previous one keep the previous objects. The hub
 * sends a whole machine (every session) whenever any session changes (activity every few seconds); with new objects for
 * all of them every row of the tree and the open session view rendered again.
 */
export function shareEqual<T>(prev: T, next: T): T {
  if (prev === next) return prev;
  if (Array.isArray(prev) && Array.isArray(next)) {
    let same = prev.length === next.length;
    const out = next.map((v, i) => { const r = i < prev.length ? shareEqual(prev[i], v) : v; if (r !== prev[i]) same = false; return r; });
    return (same ? prev : out) as T;
  }
  if (prev && next && typeof prev === 'object' && typeof next === 'object' && !Array.isArray(prev) && !Array.isArray(next)) {
    const pk = Object.keys(prev as any), nk = Object.keys(next as any);
    let same = pk.length === nk.length;
    const out: any = {};
    for (const k of nk) { const r = shareEqual((prev as any)[k], (next as any)[k]); out[k] = r; if (r !== (prev as any)[k] || !(k in (prev as any))) same = false; }
    return (same ? prev : out) as T;
  }
  return next;
}

/**
 * The conversation a session went on in after a /clear (0.16.14): Claude Code gives the same process a new sessionId and
 * the old one leaves the tree. The agent moves a managed session's recipe (`cleared.from` = the old id); an unmanaged one
 * is matched by the same live process or tmux pane as the last time the old id was seen.
 */
export function findSuccessor(tree: MachineNode[], machine: string, sid: string, last: SessionNode | null): SessionNode | null {
  const m = tree.find(x => x.name === machine);
  if (!m) return null;
  const all = m.dirs.flatMap(d => d.sessions);
  const byFrom = all.find(x => x.cleared?.from === sid && x.sessionId !== sid);
  if (byFrom) return byFrom;
  if (!last) return null;
  return all.find(x => x.sessionId !== sid && x.state !== 'ended' && ((!!last.pid && x.pid === last.pid) || (!!last.tmux && !!x.tmux && x.tmux.pane === last.tmux.pane && x.tmux.session === last.tmux.session))) || null;
}
