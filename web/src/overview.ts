import { sessionWaiting } from './sessionPresentation.ts';
// Home overview (no session selected): pure summaries of the machine tree and plan limits, shared by the Overview
// component and its tests.
import type { MachineNode, SessionNode, SessionState, PlanLimitsProvider, PlanLimit, ClaudeAuthView } from './types';

export interface MachineSummary { name: string; status: MachineNode['status']; platform: string | null; agentVersion: string | null; live: number; working: number; attention: number; auth: AuthNote | null }
export interface RecentSession { machine: string; dir: string; aliases: string[]; session: SessionNode; state: SessionState }

/** Per machine: live (not ended) sessions, how many are working, how many need you (permission card or TUI dialog). */
export function machineSummaries(tree: MachineNode[]): MachineSummary[] {
  return tree.map(m => {
    const live = m.dirs.flatMap(d => d.sessions).filter(s => s.state !== 'ended');
    const online = m.status === 'online';
    return {
      name: m.name, status: m.status, platform: m.info?.platform ?? null, agentVersion: m.info?.agentVersion ?? null,
      live: live.length,
      working: online ? live.filter(s => s.state === 'working').length : 0,
      attention: online ? live.filter(s => s.state === 'permission' || sessionWaiting(s).count > 0).length : 0,
      auth: authNote(m.claudeAuth),
    };
  });
}

/** The most recently active live sessions across machines (sub-threads left out), newest first. */
export function recentSessions(tree: MachineNode[], n = 8): RecentSession[] {
  const out: RecentSession[] = [];
  for (const m of tree) for (const d of m.dirs) for (const s of d.sessions) {
    if (s.state === 'ended' || (s.depth || 0) > 0) continue;
    out.push({ machine: m.name, dir: d.name, aliases: d.aliases || [d.name], session: s, state: m.status === 'online' ? (s.dialog ? 'permission' : s.state) : 'unknown' });
  }
  const t = (x: RecentSession) => (x.session.lastActivity ? Date.parse(x.session.lastActivity) || 0 : 0);
  return out.sort((a, b) => t(b) - t(a)).slice(0, n);
}

/**
 * The limits worth a glance per provider: current readings only, the most used first; on a tie the fresher reading,
 * then the shorter window (it runs out first), then the provider's order. At most `n`.
 */
export function topLimits(p: PlanLimitsProvider, n = 2): PlanLimit[] {
  const win = (l: PlanLimit) => (l.window.kind === '5h' ? 0 : l.window.kind === 'week' ? 2 : 1);
  return p.limits.map((l, i) => ({ l, i })).filter(({ l }) => l.state === 'ok' && l.usedPct != null)
    .sort((a, b) => (b.l.usedPct ?? 0) - (a.l.usedPct ?? 0) || Number(!!a.l.stale) - Number(!!b.l.stale) || win(a.l) - win(b.l) || a.i - b.i)
    .slice(0, n).map(x => x.l);
}

/** 0.17.1: a warning about the machine's Claude Code login - logged out (routines do not start) or ending within 7 days. */
export interface AuthNote { tone: 'bad' | 'warn'; short: string; long: string }

export function authNote(a: ClaudeAuthView | null | undefined, nowMs = Date.now()): AuthNote | null {
  if (!a) return null;
  const how = 'Log in again on the machine: run claude, then /login.';
  if (a.state === 'expired') return { tone: 'bad', short: 'Claude logged out', long: `Claude Code is not logged in here${a.error ? ` (${a.error})` : ''}. Routines on this machine do not start until you log in. ${how}` };
  if (a.state !== 'expiring' || !a.expiresAt) return null;
  const ms = Date.parse(a.expiresAt) - nowMs;
  const d = Math.floor(ms / 86400e3), h = Math.max(1, Math.round(ms / 3600e3));
  const left = d >= 1 ? `${d} d` : `${h} h`;
  const when = new Date(a.expiresAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return { tone: 'warn', short: `login ends in ${left}`, long: `The Claude Code login on this machine ends ${when}; after that routines here stop starting. ${how}` };
}
