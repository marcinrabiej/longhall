// Usage limits of a routine (0.22.0): several limit rules, each with its own plan limit, a "skip at" threshold (a run
// does not start) and a "stop at" threshold (a running run is interrupted, the session stays open), and an optional
// one-time retry of a run skipped at a limit. View <-> form mapping, validation and the payload the editors send.
// Pure functions without React and without value imports (tests: web/test/routineLimits.test.ts, node --test).
import type { RoutineLimitRule, RoutineView, RoutineRunLimit, RoutineResetUse } from './types';

/** The default limit (agent/src/limits/model.mts DEFAULT_LIMIT_ID): the Anthropic weekly limit of all models. */
export const DEFAULT_LIMIT_ID = 'anthropic:week:all';
export const DEFAULT_LIMIT_LABEL = 'Anthropic weekly limit (all models)';
/** The default threshold of a new routine (server/src/routines.mts DEFAULT_LIMIT_THRESHOLD). */
export const DEFAULT_SKIP_PCT = 85;
export const MAX_LIMIT_RULES = 6;
export const RETRY_MIN_H = 1;
export const RETRY_MAX_H = 168;

/** One rule in the editor: the inputs as typed ('' = none). */
export interface LimitRuleForm { limitId: string; skip: string; stop: string }
export interface LimitsForm { rules: LimitRuleForm[]; retry: string }
/** A problem to fix before saving: `row` is the rule's index (null = the whole block or the retry field). */
export interface LimitIssue { row: number | null; field: 'limit' | 'skip' | 'stop' | 'retry' | 'rules'; text: string }

type LimitsOfView = Pick<RoutineView, 'limitThresholdPct'> & Partial<Pick<RoutineView, 'limitId' | 'limitRules' | 'limitRetryHours'>>;

/**
 * The effective rules of a routine view. A new hub always sends `limitRules`; for older data the rule is made from the
 * legacy threshold (`limitId` null = the default limit), or none without a threshold.
 */
export function rulesOfView(v: LimitsOfView, defaultId = DEFAULT_LIMIT_ID): RoutineLimitRule[] {
  if (Array.isArray(v.limitRules)) return v.limitRules.map(r => ({ limitId: r.limitId, skipAtPct: r.skipAtPct ?? null, stopAtPct: r.stopAtPct ?? null }));
  return v.limitThresholdPct != null ? [{ limitId: v.limitId || defaultId, skipAtPct: v.limitThresholdPct, stopAtPct: null }] : [];
}

const str = (n: number | null | undefined) => (n == null ? '' : String(n));

/** The editor's state for a routine (null = a new routine: one rule, the default limit, skip at 85, no stop, retry off). */
export function limitsFormOf(v: LimitsOfView | null | undefined, defaultId = DEFAULT_LIMIT_ID): LimitsForm {
  if (!v) return { rules: [{ limitId: defaultId, skip: String(DEFAULT_SKIP_PCT), stop: '' }], retry: '' };
  return { rules: rulesOfView(v, defaultId).map(r => ({ limitId: r.limitId, skip: str(r.skipAtPct), stop: str(r.stopAtPct) })), retry: str(v.limitRetryHours) };
}

const num = (s: string): number | null => (s.trim() === '' ? null : Number(s.trim()));
const pctOk = (n: number | null) => n === null || (Number.isFinite(n) && n > 0 && n <= 100);

/** The same rules as the hub: at most 6, each limit once, thresholds in (0, 100], at least one per rule, stop above skip; retry 1-168 whole hours. */
export function limitsIssues(f: LimitsForm, labelOf: (id: string) => string = id => id): LimitIssue[] {
  const out: LimitIssue[] = [];
  if (f.rules.length > MAX_LIMIT_RULES) out.push({ row: null, field: 'rules', text: `Up to ${MAX_LIMIT_RULES} limits` });
  const seen = new Set<string>();
  f.rules.forEach((r, i) => {
    const n = `Limit ${i + 1}`;
    if (!r.limitId) out.push({ row: i, field: 'limit', text: `${n}: choose a limit` });
    else if (seen.has(r.limitId)) out.push({ row: i, field: 'limit', text: `${n}: ${labelOf(r.limitId)} is already used above` });
    seen.add(r.limitId);
    const skip = num(r.skip), stop = num(r.stop);
    const skipOk = pctOk(skip), stopOk = pctOk(stop);
    if (!skipOk) out.push({ row: i, field: 'skip', text: `${n}: skip at must be above 0 and at most 100` });
    if (!stopOk) out.push({ row: i, field: 'stop', text: `${n}: stop at must be above 0 and at most 100` });
    if (skipOk && stopOk) {
      if (skip === null && stop === null) out.push({ row: i, field: 'skip', text: `${n}: set skip at, stop at or both` });
      else if (skip !== null && stop !== null && !(stop > skip)) out.push({ row: i, field: 'stop', text: `${n}: stop at must be above skip at (${skip}%)` });
    }
  });
  const h = num(f.retry);
  if (h !== null && !(Number.isInteger(h) && h >= RETRY_MIN_H && h <= RETRY_MAX_H)) out.push({ row: null, field: 'retry', text: `Retry: whole hours from ${RETRY_MIN_H} to ${RETRY_MAX_H}` });
  return out;
}

/** What the editors send on create and update. Never the legacy `limitThresholdPct` / `limitId`: the hub mirrors them. */
export function limitsPayload(f: LimitsForm): { limitRules: RoutineLimitRule[]; limitRetryHours: number | null } {
  return { limitRules: f.rules.map(r => ({ limitId: r.limitId, skipAtPct: num(r.skip), stopAtPct: num(r.stop) })), limitRetryHours: num(f.retry) };
}

/** A rule added with "Add limit": the first limit no other rule uses (null = none left or already 6). */
export function nextRule(f: LimitsForm, options: { id: string }[]): LimitRuleForm | null {
  if (f.rules.length >= MAX_LIMIT_RULES) return null;
  const used = new Set(f.rules.map(r => r.limitId));
  const o = options.find(x => !used.has(x.id));
  return o ? { limitId: o.id, skip: '', stop: '' } : null;
}

/**
 * The options of the limit selects: every known limit (default first, from limitOptions), the default even without a
 * reading, and a limit a rule uses but no reading has now (shown by its id).
 */
export function ruleLimitOptions(known: { id: string; label: string }[], rules: { limitId: string }[], defaultId = DEFAULT_LIMIT_ID): { id: string; label: string }[] {
  const out = known.slice();
  if (!out.some(x => x.id === defaultId)) out.unshift({ id: defaultId, label: DEFAULT_LIMIT_LABEL });
  for (const r of rules) if (r.limitId && !out.some(x => x.id === r.limitId)) out.push({ id: r.limitId, label: r.limitId });
  return out;
}

const pct = (s: string | number | null) => `${String(s).trim()}%`;

/**
 * One line for the collapsed section and the routines list: "no limit threshold", "limit 85%", "limit 85%, stop 95%",
 * "2 limits"; with a retry " · retry within 6 h". A single rule on another limit than the default names it.
 */
export function limitsSummary(rules: { limitId: string; skip: string | number | null; stop: string | number | null }[], retry: string | number | null, defaultId = DEFAULT_LIMIT_ID): string {
  const set = (v: string | number | null) => v !== null && String(v).trim() !== '';
  let s: string;
  if (!rules.length) s = 'no limit threshold';
  else if (rules.length > 1) s = `${rules.length} limits`;
  else {
    const r = rules[0];
    const parts = [set(r.skip) && `limit ${pct(r.skip)}`, set(r.stop) && `stop ${pct(r.stop)}`].filter(Boolean).join(', ') || 'limit';
    s = r.limitId && r.limitId !== defaultId ? `${parts} (${r.limitId})` : parts;
  }
  return set(retry) ? `${s} · retry within ${String(retry).trim()} h` : s;
}

/** The same summary from a routine view (the routines list). */
export const viewLimitsSummary = (v: LimitsOfView, defaultId = DEFAULT_LIMIT_ID) =>
  limitsSummary(rulesOfView(v, defaultId).map(r => ({ limitId: r.limitId, skip: r.skipAtPct, stop: r.stopAtPct })), v.limitRetryHours ?? null, defaultId);

/** "Retry pending: the 07:30 run was skipped at the limit; next check 09:30, until 13:30" (`fmt` = the page's time format). */
export function retryPendingText(x: { tickAt: string; until: string; nextTryAt: string } | null | undefined, fmt: (iso: string) => string): string | null {
  if (!x) return null;
  return `Retry pending: the ${fmt(x.tickAt)} run was skipped at the limit; next check ${fmt(x.nextTryAt)}, until ${fmt(x.until)}`;
}

/** The limit readings of a run, for its tooltip: "weekly limit (Fable) 96% (skip 85%, stop 95%)". */
export function runLimitsText(ls: RoutineRunLimit[] | null | undefined): string {
  if (!Array.isArray(ls) || !ls.length) return '';
  return ls.map(l => {
    const th = [l.skipAtPct != null && `skip ${l.skipAtPct}%`, l.stopAtPct != null && `stop ${l.stopAtPct}%`].filter(Boolean).join(', ');
    return `${l.label || l.limitId} ${l.pct == null ? 'no reading' : `${l.pct}%`}${th ? ` (${th})` : ''}`;
  }).join('; ');
}

// ---------- 0.26.15 (owner, 6.12): use what is left before the reset ----------

export const RESET_USE_HOURS_MAX = 72;
/** The editor's state: off, or the limit, the hours before its reset and the % it must be below ('' = not typed). */
export interface ResetUseForm { on: boolean; limitId: string; hours: string; below: string }

/** A new routine or one without it: off, ready with the default limit, 12 h and 60% when turned on. */
export function resetUseFormOf(v: { resetUse?: RoutineResetUse | null } | null | undefined, defaultId = DEFAULT_LIMIT_ID): ResetUseForm {
  const x = v?.resetUse;
  return x ? { on: true, limitId: x.limitId, hours: String(x.hours), below: String(x.belowPct) } : { on: false, limitId: defaultId, hours: '12', below: '60' };
}

/** The hub's rules: a limit, whole hours 1-72, a whole % 1-99. Off = nothing to check. */
export function resetUseIssues(f: ResetUseForm): string[] {
  if (!f.on) return [];
  const out: string[] = [];
  const h = num(f.hours), p = num(f.below);
  if (!f.limitId) out.push('Before the reset: choose a limit');
  if (h === null || !(Number.isInteger(h) && h >= 1 && h <= RESET_USE_HOURS_MAX)) out.push(`Before the reset: whole hours from 1 to ${RESET_USE_HOURS_MAX}`);
  if (p === null || !(Number.isInteger(p) && p >= 1 && p <= 99)) out.push('Before the reset: a whole % from 1 to 99');
  return out;
}

export const resetUsePayload = (f: ResetUseForm): { resetUse: RoutineResetUse | null } =>
  ({ resetUse: f.on ? { limitId: f.limitId, hours: Number(f.hours), belowPct: Number(f.below) } : null });

/** "before the reset: 12 h, below 60%" (+ the limit when it is not the default one); '' when off. */
export function resetUseSummary(x: { limitId: string; hours: string | number; below: string | number } | null, defaultId = DEFAULT_LIMIT_ID): string {
  if (!x) return '';
  return `before the reset: ${x.hours} h, below ${x.below}%${x.limitId !== defaultId ? ` (${x.limitId})` : ''}`;
}

/** The cron field may stay empty only when the routine runs before the reset. */
export const scheduleOk = (cron: string, ru: ResetUseForm) => (cron.trim() === '' ? ru.on : cron.trim().split(/\s+/).length === 5);
