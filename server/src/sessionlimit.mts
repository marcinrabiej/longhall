// 0.18.20: a limit on sessions that Jarl and other sessions start. The hub refuses `sessions.create` from a
// service token (the dispatcher MCP of Jarl or of another session, an order started through it) when `max` sessions
// started that way worked in the last `windowMin` minutes. Sessions the user starts in the panel and routine runs are
// not limited and do not count; neither do coordinator (role jarl) sessions and the sessions named in `exempt`.
// The refusal lists the counted sessions, so the caller can close finished ones or ask the user to raise the limit
// (Settings > Dispatcher).
// 0.26.20 (owner, 7.12): the limit is per machine - a new session is refused only when `max` counted sessions run on the
// machine it would start on; sessions on other machines do not count against it.
import type { Db } from './db.mjs';
import { HttpError } from './hub.mjs';

export const SESSION_LIMIT_KEY = 'sessionLimit';
const STARTED_KEY = 'serviceStartedSessions';
const KEEP_DAYS = 14;

export interface SessionLimit { max: number; windowMin: number; exempt: string[]; changedAt: string | null; changedBy: string | null }
export const LIMIT_DEFAULTS: SessionLimit = { max: 8, windowMin: 60, exempt: ['LONGHALL'], changedAt: null, changedBy: null };
export const LIMIT_MAX = { min: 1, max: 50 };
export const WINDOW_MIN = { min: 10, max: 1440 };

export function limitOf(v: Partial<SessionLimit> | null): SessionLimit {
  const x = { ...LIMIT_DEFAULTS, ...(v || {}) };
  return {
    max: Number.isInteger(x.max) && x.max >= LIMIT_MAX.min && x.max <= LIMIT_MAX.max ? x.max : LIMIT_DEFAULTS.max,
    windowMin: Number.isInteger(x.windowMin) && x.windowMin >= WINDOW_MIN.min && x.windowMin <= WINDOW_MIN.max ? x.windowMin : LIMIT_DEFAULTS.windowMin,
    exempt: Array.isArray(x.exempt) ? x.exempt.filter(n => typeof n === 'string' && n.trim()).map(n => n.trim()).slice(0, 20) : LIMIT_DEFAULTS.exempt,
    changedAt: x.changedAt ?? null, changedBy: x.changedBy ?? null,
  };
}

/** Errors of a change from the panel (null = valid). */
export function limitErrors(b: any): string | null {
  if (!b || typeof b !== 'object') return 'max, windowMin or exempt';
  if (b.max === undefined && b.windowMin === undefined && b.exempt === undefined) return 'max, windowMin or exempt';
  if (b.max !== undefined && !(Number.isInteger(b.max) && b.max >= LIMIT_MAX.min && b.max <= LIMIT_MAX.max)) return `max: a whole number ${LIMIT_MAX.min}-${LIMIT_MAX.max}`;
  if (b.windowMin !== undefined && !(Number.isInteger(b.windowMin) && b.windowMin >= WINDOW_MIN.min && b.windowMin <= WINDOW_MIN.max)) return `windowMin: whole minutes ${WINDOW_MIN.min}-${WINDOW_MIN.max}`;
  if (b.exempt !== undefined && (!Array.isArray(b.exempt) || b.exempt.length > 20 || b.exempt.some((n: any) => typeof n !== 'string' || n.length > 100))) return 'exempt: up to 20 session names';
  return null;
}

export interface CountedSession { machine: string; sessionId: string; name: string | null; state: string; lastActivity: string | null }

export class SessionLimits {
  constructor(private db: Db, private tree: () => any[]) {}

  settings(): SessionLimit { return limitOf(this.db.kvGet<Partial<SessionLimit>>(SESSION_LIMIT_KEY)); }

  private started(): Record<string, string> { return this.db.kvGet<Record<string, string>>(STARTED_KEY) || {}; }

  /** A session a service token started (after a successful sessions.create). */
  record(machine: string, sessionId: string) {
    const cut = Date.now() - KEEP_DAYS * 864e5;
    const next = Object.fromEntries(Object.entries(this.started()).filter(([, at]) => Date.parse(at) >= cut));
    next[`${machine}/${sessionId}`] = new Date().toISOString();
    this.db.kvSet(STARTED_KEY, next);
  }

  /** The sessions that count now. */
  counted(now = Date.now()): CountedSession[] {
    const st = this.settings();
    const started = this.started();
    const exempt = new Set(st.exempt.map(n => n.toLowerCase()));
    const since = now - st.windowMin * 60e3;
    const out: CountedSession[] = [];
    for (const m of this.tree()) {
      for (const d of m.dirs || []) for (const s of d.sessions || []) {
        const mine = started[`${m.name}/${s.sessionId}`] || (s.cleared?.from && started[`${m.name}/${s.cleared.from}`]);
        if (!mine || s.state === 'ended' || s.role === 'jarl' || (s.name && exempt.has(String(s.name).toLowerCase()))) continue;
        const last = Date.parse(s.lastActivity || '') || 0;
        if (s.state !== 'working' && last < since) continue;
        out.push({ machine: m.name, sessionId: s.sessionId, name: s.name ?? null, state: s.state, lastActivity: s.lastActivity ?? null });
      }
    }
    return out;
  }

  /** Counted sessions per machine (the busiest first). */
  perMachine(now = Date.now()): { machine: string; count: number }[] {
    const by = new Map<string, number>();
    for (const s of this.counted(now)) by.set(s.machine, (by.get(s.machine) || 0) + 1);
    return [...by.entries()].map(([machine, count]) => ({ machine, count })).sort((a, b) => b.count - a.count || a.machine.localeCompare(b.machine));
  }

  /** Throws 409 SESSION_LIMIT when a service may not start another session on `machine` (0.26.20: per machine). */
  check(machine: string) {
    const st = this.settings();
    const c = this.counted().filter(s => s.machine === machine);
    if (c.length < st.max) return;
    const list = c.map(s => `${s.name || s.sessionId.slice(0, 8)} (${s.state})`).join('; ');
    throw new HttpError(409, 'SESSION_LIMIT', `${c.length} sessions started by Jarl or other sessions worked on ${machine} in the last ${st.windowMin} min (limit ${st.max} per machine): ${list}. Do the work in an existing session, close finished ones (sessions kill), or ask the user to raise the limit (Settings > Dispatcher). Nothing was started.`, { limit: st.max, windowMin: st.windowMin, sessions: c });
  }
}
