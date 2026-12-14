// 0.26.23: helpers that keep memoized components quiet when a hub event rebuilt their inputs with the same content.
import { useSyncExternalStore } from 'react';
import type { MachineNode, SessionNode, DirNode, PermissionRequest } from './types';
import { knownWindows } from './meta.ts';

/** Props equal when every value is identical; arrays are compared item by item (a list rebuilt with the same items). */
export function sameProps(a: Record<string, any>, b: Record<string, any>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const x = a[k], y = b[k];
    if (x === y) continue;
    if (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i])) continue;
    return false;
  }
  return true;
}

/** The previous map when the new one has the same entries (a derived map recomputed on every tree event). */
export function stableMap<K, V>(prev: Map<K, V> | null, next: Map<K, V>): Map<K, V> {
  if (!prev || prev.size !== next.size) return next;
  for (const [k, v] of next) if (prev.get(k) !== v || !prev.has(k)) return next;
  return prev;
}

// ---------- shared clock for relative times ----------

/** How often relative times ("now", "3 min") in memoized rows are refreshed. */
export const CLOCK_MS = 15e3;
let clockNow = Date.now();
let clockTimer: ReturnType<typeof setInterval> | null = null;
const clockSubs = new Set<() => void>();
export function subscribeClock(f: () => void): () => void {
  clockSubs.add(f);
  if (!clockTimer) { clockNow = Date.now(); clockTimer = setInterval(() => { clockNow = Date.now(); for (const s of clockSubs) s(); }, CLOCK_MS); }
  return () => { clockSubs.delete(f); if (!clockSubs.size && clockTimer) { clearInterval(clockTimer); clockTimer = null; } };
}
export const getClock = () => clockNow;
/** The time of the last clock tick (every CLOCK_MS while anything listens). */
export function useClock(): number { return useSyncExternalStore(subscribeClock, getClock); }

// ---------- the open session's view of the tree ----------

/** What the session view needs: its session, its machine trimmed to that session (its directory and permission requests)
 * and the context windows the machine's sessions reported. */
export interface SessionSlice { machine: MachineNode; session: SessionNode; windows: Map<string, number> }

const IGNORED = new Set(['dirs', 'permissions', 'sessionsAt', 'since']);
function sameMachineTop(a: MachineNode, b: MachineNode): boolean {
  const ka = Object.keys(a).filter(k => !IGNORED.has(k)), kb = Object.keys(b).filter(k => !IGNORED.has(k));
  return ka.length === kb.length && ka.every(k => (a as any)[k] === (b as any)[k]);
}
function sameDir(a: DirNode | undefined, b: DirNode): boolean {
  if (!a) return false;
  const ka = Object.keys(a).filter(k => k !== 'sessions'), kb = Object.keys(b).filter(k => k !== 'sessions');
  return ka.length === kb.length && ka.every(k => (a as any)[k] === (b as any)[k]);
}
const sameList = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const sameWindows = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...b].every(([k, v]) => a.get(k) === v);

/**
 * The slice of the tree a session view renders, or null when the session is not in the tree. Returns `prev` itself
 * while nothing in it changed, so a hub event about another session (a new tree, the same session objects thanks to
 * shareEqual) does not re-render the open conversation.
 */
export function sessionSlice(tree: MachineNode[], machine: string, sid: string, prev: SessionSlice | null): SessionSlice | null {
  const m = tree.find(x => x.name === machine);
  if (!m) return null;
  let dir: DirNode | undefined, session: SessionNode | undefined;
  for (const d of m.dirs) { const s = d.sessions.find(x => x.sessionId === sid); if (s) { dir = d; session = s; break; } }
  if (!dir || !session) return null;
  const perms: PermissionRequest[] = m.permissions.filter(p => p.sessionId === sid);
  const windows = knownWindows(m.dirs.flatMap(d => d.sessions));
  if (prev && prev.session === session && sameMachineTop(prev.machine, m) && sameDir(prev.machine.dirs[0], dir) && sameList(prev.machine.permissions, perms) && sameWindows(prev.windows, windows)) return prev;
  return {
    machine: { ...m, dirs: [{ ...dir, sessions: [session] }], permissions: prev && sameList(prev.machine.permissions, perms) ? prev.machine.permissions : perms },
    session,
    windows: prev && sameWindows(prev.windows, windows) ? prev.windows : windows,
  };
}
