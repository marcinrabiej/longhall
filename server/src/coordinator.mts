/** A role describes a session; an explicit selection chooses the hub's coordinator. */
export const COORDINATOR_KEY = 'coordinator.selection';
export interface CoordinatorSelection {
  machine: string;
  sessionId: string;
  name: string;
  revision: number;
  changedAt: string;
  changedBy: string;
}
export function coordinatorEligible(s: any): boolean {
  return !!s && s.managed === true && s.writable !== false && !s.stale && !s.adopted && !s.recipe?.adopted &&
    (s.recipe?.role ?? s.role) === 'jarl' && ['claude', 'codex', 'antigravity'].includes(s.tool || 'claude') &&
    ['idle', 'waiting', 'working', 'permission'].includes(s.state);
}
/** 0.23.1: the changedBy marker (and audit actor) of a selection the hub moved to the restarted coordinator itself. */
export const COORDINATOR_AUTO_RESTART = 'auto:restart';
/**
 * 0.23.1: the session the selection follows after a restart of the coordinator, or null. Only when the selected session
 * is gone from `sessions` (a complete, fresh list of the selection's machine) or ended, and exactly one eligible
 * session there has the exact (non-empty) name stored in the selection. A role alone never takes the selection over.
 */
export function restartedCoordinator(selection: CoordinatorSelection | null, machine: string, sessions: any[]): any | null {
  if (!selection || selection.machine !== machine || !Array.isArray(sessions)) return null;
  const name = selection.name;
  if (typeof name !== 'string' || !name || name === selection.sessionId) return null;
  const old = sessions.find(s => s?.sessionId === selection.sessionId);
  if (old && old.state !== 'ended') return null;
  const same = sessions.filter(s => s?.sessionId !== selection.sessionId && s?.name === name && coordinatorEligible(s));
  return same.length === 1 ? same[0] : null;
}
