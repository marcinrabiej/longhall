// The active Jarl in the panel, pure part (unit-tested): which session is the coordinator and what the sidebar says.
import type { MachineNode, SessionNode } from './types';
/** 0.23.1: changedBy of a selection the hub moved to a restarted coordinator (same name) by itself. */
export const COORDINATOR_AUTO_RESTART = 'auto:restart';
export interface CoordinatorSelection { machine: string; sessionId: string; name: string; revision: number; changedAt: string; changedBy: string }
export function eligibleJarl(s: SessionNode): boolean {
  return s.role === 'jarl' && s.managed && !s.adopted && !!s.writable && !s.stale &&
    ['idle', 'waiting', 'working', 'permission'].includes(s.state);
}
export function coordinatorView(tree: MachineNode[], selection: CoordinatorSelection | null) {
  const candidates = tree.filter(m => m.status === 'online' && !m.stale).flatMap(m => m.dirs.flatMap(d => d.sessions.filter(eligibleJarl).map(s => ({ m, s, dir: d }))));
  const active = selection ? candidates.find(x => x.m.name === selection.machine && x.s.sessionId === selection.sessionId) ?? null : candidates.length === 1 ? candidates[0] : null;
  // 0.23.1: the hub moved the selection to the restarted session itself (until the next manual choice)
  return { candidates, active, unavailable: !!selection && !active, followed: !!active && selection?.changedBy === COORDINATOR_AUTO_RESTART };
}
