// Plan limits (0.13.0): one generic reading model for every provider (Anthropic, OpenAI, Google, ...), the conversion of
// the Claude Code statusline log into readings, tolerant reset-time parsing for scraped TUI screens and the server-side
// reconciliation of readings from all machines. Pure (no fs, no clock unless passed in): shared by the agent and the
// server (bundled from agent/src/limits/model.mts like the armory model).
//
// Limits are account-wide and computed by the provider, so a reading on any machine already includes usage from every
// machine; readings only differ in age. Within one window usage only grows and resets at `resetsAt`, so the current
// value of a limit is the highest reading of its newest window that has not reset yet - counted from the last reset in
// the middle of the window, when there was one (0.18.13, windowSegment: a weekly reset used in Claude Code keeps
// `resets_at`, only the percentage drops).

export type LimitProvider = 'anthropic' | 'openai' | 'google' | (string & {});
export type LimitSourceKind = 'statusline' | 'codex-rollout' | 'codex-appserver' | 'probe';
export type WindowKind = '5h' | 'week' | 'other';

export interface LimitReading {
  provider: LimitProvider;
  /** account e-mail or id (hashed for Codex) when the source shows it, else null */
  account: string | null;
  /** tool the reading came through: claude | codex | antigravity */
  tool: string;
  /** stable id derived from the provider's own labels / ids, e.g. anthropic:week:all, openai:codex:primary, google:gemini-models:5h */
  limitId: string;
  /** label as the provider shows it (e.g. "Current week (Fable)", "Weekly Limit") */
  label: string;
  /** provider-side group of limits (Antigravity: "GEMINI MODELS"), null when the provider has none */
  group?: string | null;
  /** models the limit applies to (may be empty = all / unknown) */
  models: string[];
  window: { minutes: number | null; kind: WindowKind };
  /** 0-100; "remaining" displays are converted to used */
  usedPct: number;
  /** end of the current window (ISO) or null when the source shows none */
  resetsAt: string | null;
  source: { kind: LimitSourceKind; machine: string; sessionId?: string | null };
  /** when the reading was taken (ISO) */
  at: string;
  /** plan name when the source shows it (Codex plan_type) */
  plan?: string | null;
  /**
   * 0.27.3: a statusline reading that only repeats the previous value of the same session (same limit and window):
   * an idle session's stale value, never evidence of a reset in the middle of the window
   */
  repeat?: boolean;
  /** position on the provider's screen (probes), for display order */
  order?: number | null;
  /**
   * Start of the part of the window after a reset in its middle that the source machine confirmed from its full log
   * (compactReadings marks the readings it keeps of that part). The hub takes such a reading as a confirmed drop.
   */
  since?: string | null;
}

export const WINDOW_MINUTES: Record<'5h' | 'week', number> = { '5h': 300, week: 10080 };
export const PROVIDER_META: Record<string, { label: string; tool: string }> = {
  anthropic: { label: 'Anthropic', tool: 'claude' },
  openai: { label: 'OpenAI', tool: 'codex' },
  google: { label: 'Google', tool: 'antigravity' },
};
export const PROVIDERS = Object.keys(PROVIDER_META);
/** The limit routine policies and the weekly notifications use when nothing else is named. */
export const DEFAULT_LIMIT_ID = 'anthropic:week:all';

/** Lowercase ASCII slug for ids: "Gemini 4 Argon" -> "gemini-4-argon". */
export function slug(s: string): string {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

export function windowKind(minutes: number | null | undefined, label = ''): WindowKind {
  if (minutes === 300 || /\b(five[\s-]*hour|5[\s-]*h(our)?|session)\b/i.test(label)) return '5h';
  if (minutes === 10080 || /\b(week|weekly|seven[\s_-]*day)\b/i.test(label)) return 'week';
  return 'other';
}

export const clampPct = (x: number) => Math.max(0, Math.min(100, Math.round(x * 100) / 100));

/** A well-formed reading (used before trusting anything that crossed a process boundary). */
export function validReading(r: any): r is LimitReading {
  return !!r && typeof r === 'object' && typeof r.provider === 'string' && typeof r.limitId === 'string' && /^[a-z0-9][a-z0-9:._-]{0,120}$/.test(r.limitId)
    && typeof r.usedPct === 'number' && Number.isFinite(r.usedPct) && r.usedPct >= 0 && r.usedPct <= 100
    && (r.resetsAt === null || (typeof r.resetsAt === 'string' && Number.isFinite(Date.parse(r.resetsAt))))
    && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) && !!r.source && typeof r.source.kind === 'string';
}

/** epoch seconds / epoch ms / ISO string -> ISO, else null */
export function toIso(v: any): string | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === 'string' && v.trim()) { const t = Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; }
  return null;
}

// ---------- Claude Code statusline log ----------

/** Window of a statusline `rate_limits` key: five_hour / seven_day known, seven_day_<scope> / five_hour_<scope> generic. */
export function claudeWindowOfKey(key: string): { limitId: string; label: string; minutes: number | null; kind: WindowKind; models: string[] } {
  if (key === 'five_hour') return { limitId: 'anthropic:5h', label: 'Current session', minutes: 300, kind: '5h', models: [] };
  if (key === 'seven_day') return { limitId: 'anthropic:week:all', label: 'Current week (all models)', minutes: 10080, kind: 'week', models: [] };
  let m = /^seven_day_(.+)$/.exec(key);
  if (m) return { limitId: `anthropic:week:${slug(m[1])}`, label: `Current week (${m[1].replace(/_/g, ' ')})`, minutes: 10080, kind: 'week', models: [m[1].replace(/_/g, ' ')] };
  m = /^five_hour_(.+)$/.exec(key);
  if (m) return { limitId: `anthropic:5h:${slug(m[1])}`, label: `Current session (${m[1].replace(/_/g, ' ')})`, minutes: 300, kind: '5h', models: [m[1].replace(/_/g, ' ')] };
  return { limitId: `anthropic:${slug(key)}`, label: key.replace(/_/g, ' '), minutes: null, kind: 'other', models: [] };
}

/**
 * Readings from one line of rate-limits.jsonl: the generic `limits` map (0.13.0 statusline: every `rate_limits` key
 * whose value has `used_percentage`) or, for older lines, the five_hour_* / seven_day_* fields.
 */
/** 0.24.3: an account profile's readings (account "profile:<id>"), apart from the machine's own logins. */
export const isProfileAccount = (account: unknown): boolean => typeof account === 'string' && account.startsWith('profile:');
/** 0.24.0: the account key of a non-default profile's readings; null for the default profile (as before). */
export const profileAccount = (profile: unknown): string | null => (typeof profile === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(profile) && profile !== 'default' ? `profile:${profile}` : null);

export function statuslineReadings(rec: any, machine: string): LimitReading[] {
  if (!rec || typeof rec !== 'object' || typeof rec.ts !== 'string' || !Number.isFinite(Date.parse(rec.ts))) return [];
  const windows: Record<string, { pct: any; resetsAt: any }> = {};
  if (rec.limits && typeof rec.limits === 'object') {
    for (const [k, v] of Object.entries<any>(rec.limits)) if (v && typeof v === 'object') windows[k] = { pct: v.used_percentage ?? v.pct, resetsAt: v.resets_at };
  } else {
    windows.five_hour = { pct: rec.five_hour_pct, resetsAt: rec.five_hour_resets_at };
    windows.seven_day = { pct: rec.seven_day_pct, resetsAt: rec.seven_day_resets_at };
  }
  const out: LimitReading[] = [];
  for (const [k, w] of Object.entries(windows)) {
    if (typeof w.pct !== 'number' || !Number.isFinite(w.pct) || w.pct < 0 || w.pct > 100) continue;
    const cw = claudeWindowOfKey(k);
    out.push({
      // 0.24.0: a session of an account profile reads that account's limits: kept apart as account "profile:<id>"
      provider: 'anthropic', account: profileAccount(rec.profile), tool: 'claude', limitId: cw.limitId, label: cw.label, group: null, models: cw.models,
      window: { minutes: cw.minutes, kind: cw.kind }, usedPct: clampPct(w.pct), resetsAt: toIso(w.resetsAt),
      source: { kind: 'statusline', machine, sessionId: rec.session_id ?? null }, at: new Date(Date.parse(rec.ts)).toISOString(),
    });
  }
  return out;
}

/**
 * 0.27.3: marks statusline readings that repeat their session's previous value of the same limit and window
 * (`repeat: true`). Statusline 0.27.3 no longer logs them; older lines and older copies of the statusline still do.
 */
export function markRepeats(rs: LimitReading[]): LimitReading[] {
  const last = new Map<string, string>();
  return [...rs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map(r => {
    if (r.source.kind !== 'statusline' || !r.source.sessionId) return r;
    const k = `${r.source.machine}|${r.source.sessionId}|${r.account ?? ''}|${r.limitId}`;
    const v = `${r.usedPct}|${r.resetsAt ?? ''}`;
    const rep = last.get(k) === v;
    last.set(k, v);
    return rep ? { ...r, repeat: true } : r;
  });
}

/**
 * Fewer readings with the same information: per (provider, account, limit, window) only the highest reading (earliest
 * on a tie - the moment the value was first seen) and the newest one (freshness). After a reset in the middle of the
 * window (windowSegment) the same pair of the part before it and of the part after it, the latter marked with `since`
 * so that the hub, which sees only these readings, still knows the drop was confirmed.
 */
export function compactReadings(rs: LimitReading[]): LimitReading[] {
  const groups = new Map<string, LimitReading[]>();
  for (const r of rs) {
    const k = `${r.provider}|${r.account ?? ''}|${r.limitId}|${r.resetsAt ? Math.round(Date.parse(r.resetsAt) / 60e3) : 'none'}|${r.source.kind}|${r.source.machine}`;
    const g = groups.get(k);
    if (g) g.push(r); else groups.set(k, [r]);
  }
  const out: LimitReading[] = [];
  const pair = (xs: LimitReading[]) => { const max = xs.reduce(better), newest = newestOf(xs); return newest === max ? [max] : [max, newest]; };
  for (const g of groups.values()) {
    const seg = g[0].resetsAt ? windowSegment(g) : null;
    if (!seg?.since) { out.push(...pair(g)); continue; }
    // the rest (before the drop, and unconfirmed low readings at the end) unmarked
    const cur = new Set(seg.current);
    const rest = g.filter(r => !cur.has(r));
    if (rest.length) out.push(...pair(rest));
    out.push(...pair(seg.current).map(r => ({ ...r, since: seg.since })));
  }
  return out;
}

// ---------- reset in the middle of a window ----------

/** A reading at least this many points below the window's value is a drop (a reset in the middle of the window). */
export const RESET_DROP_PCT = 20;

/**
 * The part of one window's readings (one limit, one resetsAt) after its last reset in the middle of the window.
 * Claude Code keeps `resets_at` when the weekly limit is reset early; only the percentage drops. Statusline readings
 * can be stale (a session that has not called the API for a while shows its old value - after a reset its old high
 * one, any time a resumed idle session its old low one - and the log is written on every change, so stale and fresh
 * sessions alternate), so a drop of RESET_DROP_PCT or more points counts once it is confirmed by: two low readings in
 * a row (from any sessions, nothing higher in between), a session whose own earlier reading in the window was that much
 * higher, a reading marked `since` by its machine, or one reading of a source that is never stale (a probe, Codex). One
 * low statusline reading, or low readings of different sessions with higher ones in between, do not count. The part
 * after the drop starts at its first low reading; a later high reading joins it (usage grows, and a stale high reading
 * followed by a confirmed drop starts a new part again), so a false drop lasts only until the next real reading.
 */
export function windowSegment(rs: LimitReading[]): { current: LimitReading[]; pending: LimitReading[]; since: string | null } {
  const sorted = [...rs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  let seg: LimitReading[] = [];
  let level = -Infinity;
  /** low readings in a row, not yet confirmed */
  let run: LimitReading[] = [];
  let since: string | null = null;
  const sid = (r: LimitReading) => (r.source.sessionId ? `${r.source.machine}|${r.source.sessionId}` : null);
  for (const r of sorted) {
    // 0.18.26: a reading its machine marked `since` (that machine confirmed a reset at that moment) ends the part before
    // it at any level - also when usage after the reset has grown back to within RESET_DROP_PCT of the old maximum,
    // which the hub (only the compacted highest and newest readings of each part) could not tell from a small drop
    if (r.since) {
      const keep = (x: LimitReading) => !!x.since || x.at >= r.since!;
      if (seg.some(x => !keep(x)) || run.some(x => !keep(x))) {
        seg = seg.filter(keep); run = run.filter(keep);
        level = seg.length ? Math.max(...seg.map(x => x.usedPct)) : -Infinity;
        since = [r.since, ...seg.map(x => x.since).filter((x): x is string => !!x)].sort()[0];
      }
    }
    // 0.27.3: an idle session repeating its stale value neither starts nor confirms a reset
    if (r.repeat && seg.length && r.usedPct <= level - RESET_DROP_PCT) continue;
    if (seg.length && r.usedPct <= level - RESET_DROP_PCT) {
      const s = sid(r);
      const confirmed = run.length > 0 || !!r.since || r.source.kind !== 'statusline'
        || (s !== null && seg.some(x => sid(x) === s && x.usedPct >= r.usedPct + RESET_DROP_PCT));
      run.push(r);
      if (confirmed) {
        seg = run; run = [];
        level = Math.max(...seg.map(x => x.usedPct));
        since = seg[0].at;
      }
    } else {
      seg.push(...run, r);
      run = [];
      level = Math.max(level, r.usedPct);
    }
  }
  // `pending`: low readings at the end, not confirmed yet (they cannot raise the value)
  return { current: seg, pending: run, since };
}

// ---------- time zones and reset texts ----------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function validTz(tz: string | null | undefined): boolean {
  if (!tz) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** Wall clock parts of an instant in an IANA time zone. */
export function wallParts(ms: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const p: Record<string, string> = {};
  for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

/** Wall clock time in an IANA time zone -> epoch ms (DST aware; a time in a spring-forward gap moves forward). */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const off = (ms: number) => { const w = wallParts(ms, tz); return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000; };
  const o1 = off(guess);
  let t = guess - o1;
  const o2 = off(t);
  if (o2 !== o1) t = guess - o2;
  return t;
}

/**
 * Reset time from a TUI text. The examples use invented dates (November 2024), not account readings.
 * Tolerant: "Resets Nov 9, 11am (Europe/Berlin)", "Resets 9:30am (Europe/Berlin)",
 * "Resets Nov 9 at 11:00", "resets in 2h 15m", "Refreshes in 3 days", an ISO timestamp. The time zone in parentheses
 * wins over `defaultTz`. A date without a year is the next occurrence (year rollover); a time without a date is the
 * next occurrence of that wall time. Returns ISO or null when nothing usable is found (never a guess).
 */
export function parseResetText(text: string, nowMs: number, defaultTz = 'UTC'): string | null {
  if (!text) return null;
  const t = text.replace(/\s+/g, ' ').trim();
  const iso = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/.exec(t);
  if (iso) { const ms = Date.parse(iso[0]); if (Number.isFinite(ms)) return new Date(ms).toISOString(); }
  const rel = /\bin\s+(?:(\d+)\s*d(?:ays?)?\b\s*,?\s*)?(?:(\d+)\s*h(?:ours?|rs?)?\b\s*,?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?\b)?/i.exec(t);
  if (rel && (rel[1] || rel[2] || rel[3])) {
    const ms = ((+(rel[1] || 0) * 24 + +(rel[2] || 0)) * 60 + +(rel[3] || 0)) * 60e3;
    return new Date(Math.round((nowMs + ms) / 60e3) * 60e3).toISOString();
  }
  const tzm = /\(([A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+|UTC|GMT)\)/.exec(t);
  const tz = tzm && validTz(tzm[1]) ? tzm[1] : validTz(defaultTz) ? defaultTz : 'UTC';
  const body = tzm ? t.replace(tzm[0], ' ') : t;
  let mo: number | null = null, d: number | null = null, y: number | null = null;
  const md = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(20\d{2})\b)?/i.exec(body);
  const dm = md ? null : /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:,?\s+(20\d{2})\b)?/i.exec(body);
  if (md) { mo = MONTHS.indexOf(md[1].toLowerCase().slice(0, 3)) + 1; d = +md[2]; y = md[3] ? +md[3] : null; }
  else if (dm) { mo = MONTHS.indexOf(dm[2].toLowerCase().slice(0, 3)) + 1; d = +dm[1]; y = dm[3] ? +dm[3] : null; }
  const rest = md ? body.replace(md[0], ' ') : dm ? body.replace(dm[0], ' ') : body;
  let h: number | null = null, mi = 0;
  const ap = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])/i.exec(rest);
  const h24 = ap ? null : /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(rest);
  if (ap) {
    const hh = +ap[1];
    if (hh < 1 || hh > 12) return null;
    h = (hh % 12) + (ap[3].toLowerCase() === 'p' ? 12 : 0);
    mi = ap[2] ? +ap[2] : 0;
  } else if (h24) { h = +h24[1]; mi = +h24[2]; }
  if (mi > 59) return null;
  if (mo === null && h === null) return null;
  if (d !== null && (d < 1 || d > 31)) return null;
  const now = wallParts(nowMs, tz);
  if (mo !== null && d !== null) {
    let year = y ?? now.y;
    let ms = zonedToUtc(year, mo, d, h ?? 0, mi, tz);
    // no year shown: the next occurrence (a date more than 2 days in the past belongs to next year)
    if (y === null && ms < nowMs - 2 * 86400e3) { year++; ms = zonedToUtc(year, mo, d, h ?? 0, mi, tz); }
    return new Date(ms).toISOString();
  }
  // a time only: today, or tomorrow when that wall time has already passed
  let ms = zonedToUtc(now.y, now.mo, now.d, h!, mi, tz);
  if (ms < nowMs - 5 * 60e3) { const n = wallParts(nowMs + 86400e3, tz); ms = zonedToUtc(n.y, n.mo, n.d, h!, mi, tz); }
  return new Date(ms).toISOString();
}

/** Strips ANSI escapes and trailing spaces; keeps the text layout. */
export function plainLines(screen: string): string[] {
  return String(screen || '').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r/g, '').split('\n').map(l => l.replace(/\s+$/, ''));
}

// ---------- reconciliation (server) ----------

export interface ReconciledLimit {
  provider: string;
  account: string | null;
  tool: string;
  limitId: string;
  label: string;
  group: string | null;
  models: string[];
  window: { minutes: number | null; kind: WindowKind };
  plan: string | null;
  order: number | null;
  /** current % used; null = unknown (no reading, or the window reset with no newer reading) */
  usedPct: number | null;
  resetsAt: string | null;
  /** ok = a reading of the current window; expired = its reset passed with no newer reading; */
  state: 'ok' | 'expired';
  /** the reading that carries the value (highest in the window, earliest on a tie) */
  value: { usedPct: number; at: string; source: LimitReading['source'] } | null;
  /** the newest reading of the current window: freshness and where it came from */
  fresh: { at: string; source: LimitReading['source'] } | null;
  ageSec: number | null;
  /** fresh reading older than `staleMs` (default 30 min) */
  stale: boolean;
  /** readings in the current window and the machines they came from */
  readings: number;
  machines: string[];
  /** last known value of an expired window */
  last: { usedPct: number; resetsAt: string | null; at: string } | null;
  /** start of the part of the current window after a reset in its middle (the value counts from here); absent when none */
  midReset?: string;
}

/** Readings of one limit belong to the same window when their resets differ by less than this (probes show minutes or hours). */
export function sameWindowTolMs(minutes: number | null): number {
  return Math.min(90 * 60e3, minutes ? (minutes * 60e3) / 4 : 90 * 60e3);
}

const EXACT: Record<string, boolean> = { statusline: true, 'codex-rollout': true, 'codex-appserver': true };
const KIND_ORDER: Record<string, number> = { '5h': 0, week: 1, other: 2 };

function better(a: LimitReading, b: LimitReading) { return b.usedPct > a.usedPct || (b.usedPct === a.usedPct && b.at < a.at) ? b : a; }
function newestOf(rs: LimitReading[]) { return rs.reduce((a, b) => (b.at > a.at ? b : a)); }

/**
 * Reconciles readings from all machines and sources into one current value per (provider, account, limitId).
 * Readings without an account join the provider's only known account (several accounts: they stay apart).
 * Windows: readings grouped by resetsAt with a tolerance (sameWindowTolMs); the current window is the newest one, its
 * value the highest reading since its last reset in the middle of the window (windowSegment), its freshness the newest
 * reading. A window whose reset has passed is unknown until a
 * newer reading arrives. Readings without resetsAt: the newest wins, also over a window whose newest reading is older.
 */
export function reconcile(readings: LimitReading[], nowMs = Date.now(), opts: { staleMs?: number } = {}): ReconciledLimit[] {
  const staleMs = opts.staleMs ?? 30 * 60e3;
  const rs = readings.filter(validReading);
  // accounts per provider + limit
  const accounts = new Map<string, Set<string>>();
  // 0.24.3: an account profile's readings ("profile:<id>") never take in readings without an account - those are the
  // machine's own logins (before, the owner's weekly limit joined the only profile's account and showed its 0%)
  for (const r of rs) if (r.account && !isProfileAccount(r.account)) { const k = `${r.provider}|${r.limitId}`; if (!accounts.has(k)) accounts.set(k, new Set()); accounts.get(k)!.add(r.account); }
  const groups = new Map<string, LimitReading[]>();
  for (const r of rs) {
    const acc = accounts.get(`${r.provider}|${r.limitId}`);
    const account = r.account ?? (acc && acc.size === 1 ? [...acc][0] : null);
    const k = `${r.provider}|${account ?? ''}|${r.limitId}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(account === r.account ? r : { ...r, account });
  }
  const out: ReconciledLimit[] = [];
  for (const g of groups.values()) {
    const newest = newestOf(g);
    const meta = g.filter(r => r.source.kind === 'probe').length ? newestOf(g.filter(r => r.source.kind === 'probe')) : newest;
    const minutes = g.reduce<number | null>((m, r) => (r.window.minutes && (!m || r.window.minutes > m) ? r.window.minutes : m), null);
    const kind = meta.window.kind !== 'other' ? meta.window.kind : windowKind(minutes, meta.label);
    const tol = sameWindowTolMs(minutes);
    // windows by reset
    const timed = g.filter(r => r.resetsAt).sort((a, b) => Date.parse(a.resetsAt!) - Date.parse(b.resetsAt!));
    const clusters: LimitReading[][] = [];
    for (const r of timed) {
      const c = clusters[clusters.length - 1];
      if (c && Date.parse(r.resetsAt!) - Date.parse(c[0].resetsAt!) < tol) c.push(r); else clusters.push([r]);
    }
    const cur = clusters[clusters.length - 1] || null;
    const resetOf = (c: LimitReading[]) => { const ex = c.filter(r => EXACT[r.source.kind]); return Math.max(...(ex.length ? ex : c).map(r => Date.parse(r.resetsAt!))); };
    const untimed = g.filter(r => !r.resetsAt);
    const newestUntimed = untimed.length ? newestOf(untimed) : null;
    const plan = (g.filter(r => r.plan).length ? newestOf(g.filter(r => r.plan)).plan : null) ?? null;
    const base = {
      provider: meta.provider, account: meta.account, tool: meta.tool, limitId: meta.limitId, label: meta.label, group: meta.group ?? null, models: meta.models || [],
      window: { minutes, kind }, plan, order: typeof meta.order === 'number' ? meta.order : null,
    };
    let pick: { value: LimitReading; fresh: LimitReading; resetsAt: string | null; n: LimitReading[] } | null = null;
    let expired: ReconciledLimit['last'] = null;
    let midReset: string | null = null;
    const curNewest = cur ? newestOf(cur) : null;
    if (newestUntimed && (!curNewest || newestUntimed.at > curNewest.at)) {
      pick = { value: newestUntimed, fresh: newestUntimed, resetsAt: null, n: [newestUntimed] };
    } else if (cur) {
      const reset = resetOf(cur);
      const seg = windowSegment(cur);
      const v = seg.current.reduce(better);
      if (reset > nowMs) { pick = { value: v, fresh: curNewest!, resetsAt: new Date(reset).toISOString(), n: cur }; midReset = seg.since; }
      else expired = { usedPct: v.usedPct, resetsAt: new Date(reset).toISOString(), at: curNewest!.at };
    }
    if (pick) {
      const age = Math.max(0, nowMs - Date.parse(pick.fresh.at));
      out.push({
        ...base, usedPct: pick.value.usedPct, resetsAt: pick.resetsAt, state: 'ok',
        value: { usedPct: pick.value.usedPct, at: pick.value.at, source: pick.value.source }, fresh: { at: pick.fresh.at, source: pick.fresh.source },
        ageSec: Math.round(age / 1000), stale: age > staleMs, readings: pick.n.length, machines: [...new Set(pick.n.map(r => r.source.machine))].sort(), last: null,
        ...(midReset ? { midReset } : {}),
      });
    } else {
      out.push({ ...base, usedPct: null, resetsAt: expired?.resetsAt ?? null, state: 'expired', value: null, fresh: null, ageSec: null, stale: true, readings: 0, machines: [], last: expired });
    }
  }
  return sortLimits(out);
}

/** Display order: provider, account, provider-side group (in screen order), window kind (5h, week, other), screen order, label. */
const PROPER = new Set(['gemini', 'claude', 'argon', 'carbon', 'neon', 'hydrogen', 'flash', 'pro', 'opus', 'sonnet', 'haiku', 'fable', 'imagen', 'veo', 'nano', 'banana', 'lite', 'codex', 'spark']);
const ACRONYM = new Set(['gpt', 'oss', 'ai', 'gpt-oss']);

/**
 * Display label of a limit (0.14.0; the panel has the same rule in web/src/limits.ts): a provider group joins its
 * window - "Gemini models · 5 h", "Claude and GPT · week", "Gemini 4 Argon · week" - instead of the bare "Five Hour
 * Limit"; limits without a group keep their label.
 */
export function displayLabel(l: { label: string; group?: string | null; window: { kind: string; minutes?: number | null } }): string {
  if (!l.group) return l.label;
  let g = l.group.trim();
  if (g === g.toUpperCase()) {
    let w = g.toLowerCase().split(/\s+/).filter(Boolean);
    if (w.length > 2 && /^models?$/.test(w[w.length - 1])) w = w.slice(0, -1);
    g = w.map((x, i) => (ACRONYM.has(x) ? x.toUpperCase() : i === 0 || PROPER.has(x) ? x.charAt(0).toUpperCase() + x.slice(1) : x)).join(' ');
  }
  if (l.window.kind === '5h') return `${g} · 5 h`;
  if (l.window.kind === 'week') return `${g} · week`;
  const gw = new Set(l.group.toLowerCase().split(/\s+/));
  const rest = l.label.split(/\s+/).filter(x => !gw.has(x.toLowerCase()) && !/^(limit|remaining)$/i.test(x)).join(' ').toLowerCase();
  return `${g} · ${rest || l.label}`;
}

export function sortLimits<T extends { provider: string; group?: string | null; window: { kind: string }; label: string; account?: string | null; order?: number | null }>(ls: T[]): T[] {
  const po = (p: string) => { const i = PROVIDERS.indexOf(p); return i < 0 ? 99 : i; };
  const groupOrder = new Map<string, number>();
  for (const l of ls) {
    if (!l.group) continue;
    const k = `${l.provider}|${l.group}`;
    const o = typeof l.order === 'number' ? l.order : 999;
    groupOrder.set(k, Math.min(groupOrder.get(k) ?? 999, o));
  }
  const go = (l: T) => (l.group ? groupOrder.get(`${l.provider}|${l.group}`) ?? 999 : -1);
  return ls.sort((a, b) => po(a.provider) - po(b.provider) || a.provider.localeCompare(b.provider) || (a.account || '').localeCompare(b.account || '')
    || go(a) - go(b) || (a.group || '').localeCompare(b.group || '') || (KIND_ORDER[a.window.kind] ?? 9) - (KIND_ORDER[b.window.kind] ?? 9)
    || (a.order ?? 999) - (b.order ?? 999) || a.label.localeCompare(b.label));
}
