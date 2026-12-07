import { sessionWaiting } from '../../shared/session.mts';
export { sessionWaiting };
import type { MachineNode, PermissionRequest, SessionNode } from './types';

/** Keep turn state and pending decisions in the original snapshot so they can return after the restart. */
export function presentRestarts(machine: MachineNode, local?: ReadonlySet<string>): MachineNode {
  if (machine.status !== 'online' || machine.stale) return machine;
  const restarting = new Set<string>();
  const dirs = machine.dirs.map(dir => {
    const sessions = dir.sessions.map(session => {
      if (session.tool !== 'codex' || session.stale || !(session.codex?.restarting || local?.has(`${machine.name}/${session.sessionId}`))) return session;
      restarting.add(session.sessionId);
      return { ...session, state: 'restarting' as const, dialog: null, limitStop: undefined, background: undefined };
    });
    return sessions.some((s, i) => s !== dir.sessions[i]) ? { ...dir, sessions } : dir;
  });
  if (!restarting.size) return machine;
  return { ...machine, dirs, permissions: machine.permissions.filter(p => !p.sessionId || !restarting.has(p.sessionId)) };
}

export function sessionNaming(machine: MachineNode, session: SessionNode): 'native' | 'label' | null {
  if (machine.status !== 'online' || machine.stale || session.state === 'restarting' || session.state === 'ended') return null;
  switch (session.tool) {
    case 'codex': return session.managed && machine.info?.features?.includes('codex-rename') ? 'native' : 'label';
    case 'antigravity': return session.managed ? 'native' : 'label';
    default: return session.writable ? 'native' : 'label';
  }
}

export function sessionTakeover(machine: MachineNode, session: SessionNode) {
  if (machine.status !== 'online' || machine.stale || session.stale || session.state === 'ended') return null;
  const features = machine.info?.features ?? [];
  if (session.tool === 'codex') {
    return !session.managed && !session.parentId && !session.codex?.agentPath && features.includes('session-takeover') ? 'codex' : null;
  }
  if (!session.pid || !session.tmux) return null;
  if (session.tool === 'antigravity') return !session.managed && features.includes('session-takeover') ? 'agy' : null;
  return (!session.managed || session.adopted) && features.includes('takeover') ? 'claude' : null;
}

export interface WaitingItem {
  machine: string; session: SessionNode | null; sessionId: string;
  perm?: PermissionRequest; asyncForm?: boolean; dialog?: boolean;
}

export function waitingItems(tree: MachineNode[]): WaitingItem[] {
  const out: WaitingItem[] = [];
  for (const m of tree) {
    if (m.status !== 'online' || m.stale) continue;
    const all = m.dirs.flatMap(d => d.sessions);
    const withRequest = new Set(m.permissions.map(p => p.sessionId));
    for (const perm of m.permissions) {
      const session = all.find(s => s.sessionId === perm.sessionId) ?? null;
      if (session?.state !== 'ended') out.push({ machine: m.name, session, perm, sessionId: perm.sessionId || '' });
    }
    for (const session of all) {
      const item = { machine: m.name, session, sessionId: session.sessionId };
      const waiting = sessionWaiting(session);
      if (waiting.forms) out.push({ ...item, asyncForm: true });
      if (waiting.dialog && !withRequest.has(session.sessionId)) out.push({ ...item, dialog: true });
    }
  }
  return out;
}
