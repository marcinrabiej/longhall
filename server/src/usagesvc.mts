import { providerCost } from './provider-cost.mjs';
// Usage service: per session (agent `sessions.usage` + weights) and the weekly report (collector records from all machines).
import type { ServerConfig } from './config.mjs';
import type { Db } from './db.mjs';
import { Hub, HttpError } from './hub.mjs';
import { loadWeights, loadRoutines, priorCalib, sessionUsageSummary, buildUsageReport, windowSummary, profileWindows, Calib, type AccountLimit } from './usage.mjs';
export { profileWindows, type AccountLimit } from './usage.mjs';
import { withSeparatePool, weekStartOf } from '../../collector/src/lib/weights.mjs';
import { buildPeriods, mergePeriodStore, periodsView, type PeriodStore } from './periods.mjs';
import { cacheState } from './cachestate.mjs';
import { systemTimeZone } from './config.mjs';
import { codexSessionUsage } from './codexsvc.mjs';

/** Limit week history: 90 days of data (agent 0.7.0+ returns up to 120 days, older ones up to 60), then incremental from every computation. */
const HISTORY_DAYS = 90;
const HISTORY_MAX_AGE_MS = 24 * 3600e3;

/** 0.29.8: steps of a raw delta answer (agent/src/listdelta.mts encodeSeq): `[from, n]` copies, `[record]` adds; null = out of range. */
export function applySteps(prev: any[], steps: unknown): any[] | null {
  if (!Array.isArray(steps)) return null;
  const out: any[] = [];
  for (const s of steps) {
    if (!Array.isArray(s)) return null;
    if (s.length === 1) { out.push(s[0]); continue; }
    const [from, n] = s;
    if (s.length !== 2 || !Number.isInteger(from) || !Number.isInteger(n) || from < 0 || n < 1 || from + n > prev.length) return null;
    for (let i = from; i < from + n; i++) out.push(prev[i]);
  }
  return out;
}

/** 0.29.8: a delta answer applied to the cached answer it was made against (null without one, or when a step does not fit). */
export function applyRawDelta(base: { records: any[]; rateLimits: any[] } | null, r: any): { days: number; records: any[]; rateLimits: any[] } | null {
  if (!base || r?.delta !== true) return null;
  const records = applySteps(base.records, r.recordSteps), rateLimits = applySteps(base.rateLimits, r.rateLimitSteps);
  return records && rateLimits ? { days: r.days, records, rateLimits } : null;
}

export class UsageService {
  private reports = new Map<number, { at: number; data?: any; pending?: Promise<any> }>();
  private weights;
  private routines;
  private tz: string;

  constructor(private cfg: ServerConfig, private db: Db, private hub: Hub) {
    this.weights = loadWeights(cfg.dataDir, cfg.weightsOverride ?? null);
    if (typeof cfg.fableCountsTowardWeekly === 'boolean') this.weights = withSeparatePool(this.weights, cfg.fableCountsTowardWeekly);
    this.routines = loadRoutines(cfg.routinesFile);
    this.tz = cfg.timezone || systemTimeZone();
  }

  /** Prompt cache state of a session from transcript entries (calibration and weights as on the usage page). */
  cacheStateOf(entries: any[], nowMs = Date.now()) {
    return cacheState(entries, nowMs, this.weights, this.calib(), { suggestClearPct: typeof this.cfg.cacheClearSuggestPct === 'number' ? this.cfg.cacheClearSuggestPct : 0.3 });
  }

  calib(): Calib { return this.db.kvGet<Calib>('calibration') || priorCalib(this.weights); }

  /**
   * Start of the current limit week: anchor from the latest statusline reading (seven_day_resets_at, stored with the
   * report), otherwise from weights.json (weekly.resetAnchorUtc).
   */
  weekStartMs(nowMs = Date.now()): number {
    const anchor = this.db.kvGet<number>('week-reset-anchor') || Date.parse((this.weights.weekly as any).resetAnchorUtc || '');
    return weekStartOf(anchor, nowMs);
  }

  /**
   * Current 5-hour window (from the latest report): {start, end} or null. When the stored window has ended and the
   * report is older than its end, the report is recomputed in the background (at most every 5 min) - a new window starts
   * with the first message after the previous one ended, which only the data from all machines shows.
   */
  fiveHourCurrent(nowMs = Date.now()): { start: number; end: number; anchored: boolean; pending: boolean } | null {
    const fh = this.db.kvGet<{ start: number; end: number; anchored: boolean; at: number } | null>('five-hour-current');
    if (fh && fh.start <= nowMs && nowMs < fh.end) return { start: fh.start, end: fh.end, anchored: fh.anchored, pending: false };
    const c = this.cached(7);
    const dataAt = c?.at ?? 0;
    const due = !fh || dataAt < fh.end;
    if (due && !c?.pending && nowMs - this.fhKick > 5 * 60e3) { this.fhKick = nowMs; this.recompute(7).catch(() => {}); }
    return null;
  }
  private fhKick = 0;

  /** Start of the current Codex limit week (set by the server from the Codex limit meter). */
  codexWeekStart: () => number | null = () => null;
  /** 0.24.4: the reconciled limits of an account profile (set by the server from the limits store). */
  profileLimits: (profile: string) => AccountLimit[] = () => [];

  /** 0.24.4: the account profile a session runs on (from the machine's session list), null for the machine's own logins. */
  private sessionProfile(machine: string, sessionId: string): string | null {
    const s = this.hub.machines?.get(machine)?.sessions?.find((x: any) => x.sessionId === sessionId);
    return typeof s?.profile === 'string' && s.profile && s.profile !== 'default' ? s.profile : null;
  }

  async session(machine: string, sessionId: string, actor: string) {
    const sinceMs = this.weekStartMs();
    let raw = await this.hub.call({ actor }, machine, 'sessions.usage', { sessionId, ...(Number.isFinite(sinceMs) ? { sinceMs } : {}) });
    if (raw?.tool === 'antigravity') {
      // Antigravity: tokens of the conversation's model steps only (Google plan limits are read from agy /usage)
      return { machine, sessionId: raw.sessionId, tool: 'antigravity', agy: raw.agy ? { ...raw.agy, costs: undefined, cost: providerCost(raw.agy.costs) } : null };
    }
    if (raw?.tool === 'codex') {
      // Codex: tokens only, the window is the Codex limit week (never Claude limit units)
      const cws = this.codexWeekStart();
      if (cws) raw = await this.hub.call({ actor }, machine, 'sessions.usage', { sessionId: raw.sessionId, sinceMs: cws });
      const out = codexSessionUsage(raw, cws);
      return { machine, ...out, sessionId: raw.sessionId };
    }
    const profile = this.sessionProfile(machine, raw?.sessionId || sessionId);
    if (profile) return this.profileSession(machine, raw, profile, actor);
    const cal = this.calib();
    const s = sessionUsageSummary(raw, this.weights, cal);
    // this session in the current 5-hour window (the second call is cheap: the agent counts incrementally and keeps messages in memory)
    let fiveHour: any = null;
    const fh = this.fiveHourCurrent();
    if (fh) {
      try {
        const r2 = await this.hub.call({ actor }, machine, 'sessions.usage', { sessionId: raw.sessionId, sinceMs: fh.start });
        if (r2.window) fiveHour = { ...windowSummary(r2.window, this.weights, cal), start: new Date(fh.start).toISOString(), end: new Date(fh.end).toISOString(), anchored: fh.anchored };
      } catch { /* no 5-hour window */ }
    }
    const out = { ...s, fiveHour, fiveHourPending: !fh && !!this.reports.get(7)?.pending, weekEnd: Number.isFinite(sinceMs) ? new Date(sinceMs + 7 * 86400e3).toISOString() : null };
    this.db.saveUsage(machine, raw.sessionId, out);
    return { machine, sessionId: raw.sessionId, ...out };
  }

  /**
   * 0.28.5: the calibration of an account profile's weekly limit (LU per 1% of that account's week), measured by the
   * usage report from the profile's own records and limit reading (usage.mts profileCalibration); the last measured one
   * stays in use until a newer one. Null: never measured.
   */
  profileCalib(profile: string): Calib | null {
    return this.db.kvGet<Record<string, Calib>>('profile-calibration')?.[profile] || null;
  }

  /**
   * 0.24.4: a Claude session of an account profile. Its week and 5-hour window are that account's (from the profile's
   * own limit readings), never the machine owner's: before, a profile session was counted from the owner's reset and
   * shown as % of the owner's calibrated Max week. 0.28.5: the % is of that account's week, by its own calibration
   * (profileCalib); empty only while the account has none.
   */
  private async profileSession(machine: string, raw: any, profile: string, actor: string) {
    const win = profileWindows(this.profileLimits(profile));
    // the first read counted from the owner's week: read again from the account's own week, or drop that window
    raw = win.weekStartMs != null ? await this.hub.call({ actor }, machine, 'sessions.usage', { sessionId: raw.sessionId, sinceMs: win.weekStartMs }) : { ...raw, window: null };
    const pc = this.profileCalib(profile);
    const cal = pc || this.calib(); // without the profile's calibration the owner's only feeds LU math; its % is dropped
    const noPct = (x: any) => (pc ? x : { ...x, pctWeekLu: null, pctWeekUsd: null });
    const s = sessionUsageSummary(raw, this.weights, cal);
    let fiveHour: any = null;
    if (win.fiveHour) {
      try {
        const r2 = await this.hub.call({ actor }, machine, 'sessions.usage', { sessionId: raw.sessionId, sinceMs: win.fiveHour.start });
        if (r2.window) fiveHour = { ...noPct(windowSummary(r2.window, this.weights, cal)), start: new Date(win.fiveHour.start).toISOString(), end: new Date(win.fiveHour.end).toISOString(), anchored: true };
      } catch { /* no 5-hour window */ }
    }
    const out = {
      ...noPct(s), week: s.week ? noPct(s.week) : null, fiveHour, fiveHourPending: false, profile, calibration: pc,
      weekEnd: win.weekEndMs != null ? new Date(win.weekEndMs).toISOString() : null,
    };
    this.db.saveUsage(machine, raw.sessionId, out);
    return { machine, sessionId: raw.sessionId, ...out };
  }

  /** Limit week history store (kv `usage-periods`): closed periods without %, with the time of the last history computation. */
  private periodStore(): { periods: PeriodStore; historyAt: number; historyFromMs: number | null } {
    return this.db.kvGet('usage-periods') || { periods: {}, historyAt: 0, historyFromMs: null };
  }
  private historyPending: Promise<any> | null = null;
  historyRunning(): boolean { return !!this.historyPending; }

  /** History: a 90-day report from all machines, closed periods go to the store (complete ones replace incomplete ones). */
  history(): Promise<{ periods: number; durationMs: number; fromMs: number }> {
    if (this.historyPending) return this.historyPending;
    const t0 = Date.now();
    this.historyPending = this.fetchRaw(HISTORY_DAYS).then(({ records, rateLimits, errors, machines, days }) => {
      const now = Date.now();
      const fromMs = now - days * 86400e3;
      const { periods } = buildPeriods({ records, rateLimits, machines, errors, dataFromMs: fromMs, untilMs: now, tz: this.tz }, this.weights, this.routines);
      const st = this.periodStore();
      const merged = mergePeriodStore(st.periods, periods, now);
      this.db.kvSet('usage-periods', { periods: merged, historyAt: Object.keys(errors).length ? st.historyAt : now, historyFromMs: Math.min(st.historyFromMs ?? fromMs, fromMs) });
      return { periods: periods.filter(p => p.end <= now).length, durationMs: Date.now() - t0, fromMs };
    }).finally(() => { this.historyPending = null; });
    return this.historyPending;
  }

  /** Limit periods for output: the current one from the latest computation + history from the store, with % by the calibration in use. */
  private withPeriods(data: any) {
    if (!data?.periods) return data;
    const st = this.periodStore();
    const cal = data.calibration?.inUse || this.calib();
    const v = periodsView(data.periods.periods || [], st.periods, cal, Date.now());
    return { ...data, periods: { anchorMs: data.periods.anchorMs, ...v, historyAt: st.historyAt ? new Date(st.historyAt).toISOString() : null, historyFromMs: st.historyFromMs, historyPending: !!this.historyPending } };
  }

  /** Result from memory or the database (the report survives a server restart, so the first visit does not start from scratch). */
  private cached(days: number) {
    let c = this.reports.get(days);
    if (!c) {
      const p = this.db.kvGet<{ at: number; data: any }>(`usage-report:${days}`);
      if (p?.data) { c = { at: p.at, data: p.data }; this.reports.set(days, c); }
    }
    return c;
  }

  /** Background computation (parallel requests wait for the same computation); result in memory and in the database. */
  recompute(days: number): Promise<any> {
    const c = this.cached(days);
    if (c?.pending) return c.pending;
    const pending = this.compute(days).then(data => {
      this.reports.set(days, { at: Date.now(), data });
      try { this.db.kvSet(`usage-report:${days}`, { at: Date.now(), data }); } catch {}
      return data;
    }, e => { const cur = this.reports.get(days); if (cur) cur.pending = undefined; throw e; });
    this.reports.set(days, { at: c?.at || 0, data: c?.data, pending });
    return pending;
  }

  /**
   * Report: the latest result right away (with its date and "refreshing" while a new one is computed in the background);
   * a cold computation only when there is no result yet. refresh = recompute in the background; wait = wait for the new result (CLI, tests).
   */
  async report(days: number, refresh = false, wait = false): Promise<any> {
    const c = this.cached(days);
    const stale = !c?.data || Date.now() - c.at > 2 * 60e3;
    if (!c?.data || wait) {
      const data = await (refresh || !c?.data || stale ? this.recompute(days) : Promise.resolve(c.data));
      return this.withPeriods({ ...data, cached: false, refreshing: false });
    }
    if (refresh || stale) this.recompute(days).catch(() => {});
    const now = this.reports.get(days)!;
    return this.withPeriods({ ...now.data, cached: true, cachedAt: new Date(now.at).toISOString(), refreshing: !!now.pending });
  }

  /** Warm-up: a 7-day report right after start and every 10 min in the background (the usage page opens with a ready result). */
  warm(log: (m: string) => void = () => {}) {
    const run = () => this.recompute(7).then(r => {
      log(`usage: 7-day report ready (${r.records} records, ${r.durationMs} ms, calibration: ${r.calibration.inUse.label})`);
      // limit week history: once a day (closed periods do not change; every computation adds the previous period)
      if (Date.now() - this.periodStore().historyAt > HISTORY_MAX_AGE_MS && !this.historyPending) {
        this.history().then(h => log(`usage: limit week history (${h.periods} periods, ${h.durationMs} ms)`), e => log(`usage: history: ${e.message}`));
      }
    }, e => log(`usage: ${e.message}`));
    const t0 = setTimeout(run, 3000); t0.unref?.();
    const t = setInterval(run, 10 * 60e3); t.unref?.();
    return () => { clearTimeout(t0); clearInterval(t); };
  }

  /**
   * 0.29.8: per machine, the last raw answer of the periodic range (the 7-day report's days + 7) as the agent sent it
   * (records without the hub's `machine`) with its token: the next call of that range asks for steps over it only.
   */
  private rawCache = new Map<string, { days: number; token: string; records: any[]; rateLimits: any[] }>();

  /**
   * Raw collector records and the limit % log from all online machines (`usage.report {raw}`, agent 0.7.0+: max 120 days).
   * 0.29.8: `delta` (the periodic range) asks with the cached token; `{delta: true, recordSteps, rateLimitSteps}` is
   * applied to the cache in the agent's order (the report sums floats and keeps the last session record in list order,
   * so the merged list equals a full answer). A full answer with a token replaces the cache; an old agent's answer
   * (no token), a failure or an offline machine drops it, so the next call is full.
   */
  private async fetchRaw(days: number, delta = false) {
    const records: any[] = [];
    const rateLimits: any[] = [];
    const errors: Record<string, string> = {};
    const machines: string[] = [];
    let gotDays = days;
    await Promise.all([...this.hub.machines.values()].map(async m => {
      const name = m.def.name;
      machines.push(name);
      if (m.conn.status !== 'online') { if (delta) this.rawCache.delete(name); errors[name] = `offline${m.conn.lastError ? ` (${m.conn.lastError})` : ''}`; return; }
      try {
        const c = delta ? this.rawCache.get(name) : undefined;
        const since = c && c.days === days ? c.token : null;
        let r = await m.conn.call('usage.report', { days, raw: true, ...(delta ? { delta: true, ...(since ? { since } : {}) } : {}) }, 330e3);
        if (delta) {
          let full = r?.delta === true ? applyRawDelta(c && since && r.since === since ? c : null, r) : r;
          if (!full) {
            // steps the hub cannot apply (no such base, a step out of range): once more without a token = a full answer
            this.rawCache.delete(name);
            r = await m.conn.call('usage.report', { days, raw: true, delta: true }, 330e3);
            if (r?.delta === true) throw new Error('usage.report: delta answer without a base');
            full = r;
          }
          if (typeof r.token === 'string') this.rawCache.set(name, { days, token: r.token, records: full!.records || [], rateLimits: full!.rateLimits || [] });
          else this.rawCache.delete(name);
          r = { days: full!.days, records: full!.records, rateLimits: full!.rateLimits };
        }
        // the agent may truncate the range (0.6.0: max 60 days, 0.7.0: 120) - data starts at the shortest range
        if (typeof r.days === 'number' && r.days > 0) gotDays = Math.min(gotDays, r.days);
        // machine name from the server config (the agent may use another one, e.g. the hostname); 0.29.8: copies with a
        // delta, the cached records stay as the agent sent them
        if (delta) for (const x of r.records || []) records.push({ ...x, machine: name });
        else for (const x of r.records || []) { x.machine = name; records.push(x); }
        for (const x of r.rateLimits || []) rateLimits.push({ ...x, machine: name });
      } catch (e: any) { if (delta) this.rawCache.delete(name); errors[name] = String(e?.message || e); }
    }));
    if (delta) for (const k of [...this.rawCache.keys()]) if (!machines.includes(k)) this.rawCache.delete(k); // removed machines
    if (!records.length && Object.keys(errors).length === machines.length) throw new HttpError(503, 'OFFLINE', `no data: ${Object.entries(errors).map(([k, v]) => `${k}: ${v}`).join('; ')}`);
    return { records, rateLimits, errors, machines: machines.sort(), days: gotDays };
  }

  private async compute(days: number) {
    const t0 = Date.now();
    const { records, rateLimits, errors, machines } = await this.fetchRaw(days + 7, days === 7); // 0.29.8: the warm range as a delta
    const stored = this.db.kvGet<Record<string, Calib>>('profile-calibration') || {};
    const rep = buildUsageReport({ records, rateLimits, machines, errors, days, untilMs: Date.now(), tz: this.tz, profileLimits: p => this.profileLimits(p), profileCalib: stored }, this.weights, this.routines);
    if (!Object.keys(errors).length) this.db.kvSet('calibration', rep.calibration.inUse);
    // 0.28.5: account profiles' calibrations measured now (from complete data) replace the stored ones
    const measured = rep.profiles.filter(p => p.measured && p.calibration);
    if (measured.length && !Object.keys(errors).length) this.db.kvSet('profile-calibration', { ...stored, ...Object.fromEntries(measured.map(p => [p.profile, p.calibration])) });
    if (rep.currentWeek && Number.isFinite(rep.currentWeek.resetMs)) this.db.kvSet('week-reset-anchor', rep.currentWeek.resetMs);
    // current 5-hour window (session panel) and closed weeks from complete data into history (the previous week is always whole)
    const fc = rep.fiveHour.current;
    this.db.kvSet('five-hour-current', fc ? { start: fc.start, end: fc.end, anchored: fc.anchored, at: Date.now() } : null);
    if (!Object.keys(errors).length) {
      const st = this.periodStore();
      this.db.kvSet('usage-periods', { ...st, periods: mergePeriodStore(st.periods, rep.periods.periods.filter(p => p.complete), Date.now()) });
    }
    return { ...rep, durationMs: Date.now() - t0, records: records.length };
  }
}
