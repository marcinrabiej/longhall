// A session stopped on a plan limit or credits (0.18.34): the reset time from the reconciled limits, and whether the stop
// still holds. The pool is the limits of the session's model (Antigravity groups name their models), else the provider's
// limits for all models. A reading newer than the stop with no full window means the limit is free again.
const FULL_PCT = 99.5;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, ' ').replace(/\b(low|medium|high|xhigh|max)\b/g, '').trim();

export interface StopLimit { provider: string; account?: string | null; models: string[]; usedPct: number | null; resetsAt: string | null; state: string; fresh?: { at: string } | null; last?: { resetsAt: string | null } | null }
export interface SessionStop { kind: string; message: string; at: string | null; provider: string; resetsAt?: string | null; autoResume?: boolean }

/**
 * 0.24.3: the limits of the account a session runs on - an account profile's own ("profile:<id>"), or for the
 * machine's own logins every account but the profiles'. A reading of another person's account must not free or keep a
 * session's limit stop (before, a fresh 0% of a new profile freed the owner's session stopped on a full week).
 */
export function limitsOfAccount<L extends { account?: string | null }>(limits: L[], profile: string | null | undefined): L[] {
  const own = profile && profile !== 'default' ? `profile:${profile}` : null;
  return limits.filter(l => (own ? l.account === own : !(typeof l.account === 'string' && l.account.startsWith('profile:'))));
}

export function limitPool<L extends StopLimit>(stop: Pick<SessionStop, 'provider'>, model: string | null | undefined, limits: L[]): L[] {
  const of = limits.filter(l => l.provider === stop.provider);
  const m = norm(model || '');
  const scoped = m ? of.filter(l => l.models.some(x => { const n = norm(x); return !!n && (m.includes(n) || n.includes(m)); })) : [];
  return scoped.length ? scoped : of.filter(l => !l.models.length);
}

/** The stop with its reset time, or null when the limit has been free again since the stop. */
export function resolveLimitStop<S extends SessionStop>(stop: S, model: string | null | undefined, limits: StopLimit[], nowMs = Date.now()): S | null {
  const pool = limitPool(stop, model, limits);
  if (!pool.length) return { ...stop, resetsAt: stop.resetsAt ?? null };
  const at = stop.at ? Date.parse(stop.at) : 0;
  // 0.18.35: a window still full comes first: the 5-hour window ending frees nothing while the weekly one is full
  const full = pool.filter(l => l.state === 'ok' && (l.usedPct ?? 0) >= FULL_PCT && l.resetsAt && Date.parse(l.resetsAt) > nowMs);
  if (full.length) return { ...stop, resetsAt: full.map(l => l.resetsAt!).sort().pop()! };
  // a window that was running at the stop has ended since
  if (pool.some(l => l.state === 'expired' && l.last?.resetsAt && Date.parse(l.last.resetsAt) > at && Date.parse(l.last.resetsAt) <= nowMs)) return null;
  const newer = pool.filter(l => l.state === 'ok' && l.fresh && Date.parse(l.fresh.at) > at);
  return newer.length ? null : { ...stop, resetsAt: null };
}

/** Whether the limits already have a reading taken after the stop (otherwise a probe is worth asking for). */
export function readingAfterStop(stop: SessionStop, model: string | null | undefined, limits: StopLimit[]): boolean {
  const at = stop.at ? Date.parse(stop.at) : 0;
  return limitPool(stop, model, limits).some(l => l.fresh && Date.parse(l.fresh.at) > at);
}
