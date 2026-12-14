// Usage: per session (tokens from the agent's `sessions.usage`, incremental) and the weekly report (collector records from
// `usage.report {raw}` of every machine + aggregation and calibration from ../collector). Weights: collector/weights.json
// defaults deep-merged with the optional <configDir>/weights.json.
import { join } from 'node:path';
import { type Weights, computeLU, computeUSD, luParts, pctFromLU, pctFromUSD, countsTowardWeekly } from '../../collector/src/lib/weights.mjs';
import { loadWeightsFile, loadRoutinesFile } from '../../collector/src/lib/userconfig.mjs';
import { aggregate, newAcc, shortPath, sessionLabel, type Acc, type MachineCfg } from '../../collector/src/lib/aggregate.mjs';
import { calibration, sumWindow, type RateRec, type CalPoint } from '../../collector/src/lib/calibration.mjs';
import { weekStartOf } from '../../collector/src/lib/weights.mjs';
import type { RoutineDef } from '../../collector/src/lib/routines.mjs';
import type { AnyRecord, SessionRecord } from '../../collector/src/collect.mjs';
import { buildPeriods, buildFiveHour, suspectsOf, type RateRec5 } from './periods.mjs';
import { systemTimeZone } from './config.mjs';

export interface Tokens { msgs: number; in: number; cw5: number; cw1h: number; cr: number; out: number; think: number }
export interface Calib { luPerPercent: number; usdPerPercent: number; source: string; label: string; at: string | null }

export const zeroTokens = (): Tokens => ({ msgs: 0, in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0 });

/** Bundled defaults (<dataDir>/weights.json) deep-merged with an optional override file (null = defaults only). */
export function loadWeights(dataDir: string, overridePath: string | null = null): Weights { return loadWeightsFile(join(dataDir, 'weights.json'), overridePath); }
/** Headless routine registry for usage attribution (null or missing file = no routines). */
export function loadRoutines(path: string | null | undefined): RoutineDef[] { return path ? loadRoutinesFile(path) : []; }

export function priorCalib(w: Weights): Calib {
  return { luPerPercent: w.weekly.luPerPercent, usdPerPercent: w.weekly.usdPerPercent, source: 'prior', label: 'priors from weights.json', at: null };
}

/** Calibration in use: the first reliable collector measurement (weekly limit or statusline >= 5%), otherwise the priors. */
export function calibFromPoints(w: Weights, pts: CalPoint[], at: string): Calib {
  const p = pts[0];
  if (!p || !(p.luPer > 0)) return priorCalib(w);
  return { luPerPercent: p.luPer, usdPerPercent: p.usdPer > 0 ? p.usdPer : w.weekly.usdPerPercent, source: 'measured', label: p.label, at };
}

/** Usage of one session from the agent's `sessions.usage`: tokens by type and model, LU, USD, % of the week. */
export function sessionUsageSummary(raw: { main: Record<string, Tokens>; subagents: Record<string, Tokens>; messages: number; first?: string | null; last?: string | null; window?: { sinceMs: number; main: Record<string, Tokens>; subagents: Record<string, Tokens>; messages: number } | null }, w: Weights, cal: Calib) {
  const ignore = new Set(w.ignoreModels || []);
  const part = (byModel: Record<string, Tokens>) => {
    const tokens = zeroTokens();
    let lu = 0, usd = 0, usdUnknown = false, luWeekly = 0, usdWeekly = 0;
    const luBy = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    const models: any[] = [];
    for (const [model, t] of Object.entries(byModel || {})) {
      if (ignore.has(model)) continue;
      const tok = { ...t, model };
      const p = luParts(tok, w);
      const u = computeUSD(tok, w);
      lu += p.total; luBy.input += p.input; luBy.cacheWrite += p.cacheWrite; luBy.cacheRead += p.cacheRead; luBy.output += p.output;
      if (u === null) usdUnknown = true; else usd += u;
      if (countsTowardWeekly(model, w)) { luWeekly += p.total; usdWeekly += u ?? 0; }
      for (const k of Object.keys(tokens) as (keyof Tokens)[]) tokens[k] += t[k] || 0;
      models.push({ model, ...t, lu: p.total, usd: u });
    }
    models.sort((a, b) => b.lu - a.lu);
    return { tokens, lu, luBy, usd, usdUnknown, models, luWeekly, usdWeekly };
  };
  const main = part(raw.main);
  const sub = part(raw.subagents);
  const tokens = zeroTokens();
  for (const k of Object.keys(tokens) as (keyof Tokens)[]) tokens[k] = main.tokens[k] + sub.tokens[k];
  const lu = main.lu + sub.lu, usd = main.usd + sub.usd;
  return {
    tokens, lu, usd, usdUnknown: main.usdUnknown || sub.usdUnknown,
    luBy: { input: main.luBy.input + sub.luBy.input, cacheWrite: main.luBy.cacheWrite + sub.luBy.cacheWrite, cacheRead: main.luBy.cacheRead + sub.luBy.cacheRead, output: main.luBy.output + sub.luBy.output },
    pctWeekLu: (main.luWeekly + sub.luWeekly) / cal.luPerPercent, pctWeekUsd: (main.usdWeekly + sub.usdWeekly) / cal.usdPerPercent,
    main: { tokens: main.tokens, lu: main.lu, usd: main.usd, models: main.models },
    subagents: { tokens: sub.tokens, lu: sub.lu, usd: sub.usd, models: sub.models },
    messages: raw.messages, first: raw.first ?? null, last: raw.last ?? null,
    // this session in the current limit week (since the reset); pctWeekLu above = the whole session history
    week: raw.window ? windowSummary(raw.window, w, cal) : null,
    calibration: cal, computedAt: new Date().toISOString(),
  };
}

type RawWindow = { sinceMs: number; main: Record<string, Tokens>; subagents: Record<string, Tokens>; messages: number };

/** Session usage in the window since sinceMs (limit week or 5-hour window): LU, USD and % of the week from models counted toward the limit. */
export function windowSummary(win: RawWindow, w: Weights, cal: Calib) {
  const ignore = new Set(w.ignoreModels || []);
  let lu = 0, usd = 0, luWeekly = 0, usdWeekly = 0;
  for (const byModel of [win.main, win.subagents]) for (const [model, t] of Object.entries(byModel || {})) {
    if (ignore.has(model)) continue;
    const tok = { ...t, model };
    const j = luParts(tok, w).total, u = computeUSD(tok, w) ?? 0;
    lu += j; usd += u;
    if (countsTowardWeekly(model, w)) { luWeekly += j; usdWeekly += u; }
  }
  return { sinceMs: win.sinceMs, since: new Date(win.sinceMs).toISOString(), messages: win.messages, lu, usd, pctWeekLu: luWeekly / cal.luPerPercent, pctWeekUsd: usdWeekly / cal.usdPerPercent };
}

// % of the week from LU/USD counted toward the limit (Fable from a separate pool when weekly.separatePoolCounts = false)
const accOut = (a: Acc, w: Weights, cal: Calib) => ({ ...a, pctLu: (a.luWeekly ?? a.lu) / cal.luPerPercent, pctUsd: (a.usdWeekly ?? a.usd) / cal.usdPerPercent, pctLuPrior: pctFromLU(a.luWeekly ?? a.lu, w), pctUsdPrior: pctFromUSD(a.usdWeekly ?? a.usd, w) });

/** 0.28.5: a record of the machine owner's own login (records of an account profile's sessions carry `profile`). */
export const isOwnerRecord = (r: AnyRecord): boolean => !(r as any).profile;

/** 0.24.4: a reconciled limit as the session usage needs it (0.28.5: with its % and reading times for the calibration). */
export interface AccountLimit {
  provider: string; limitId: string; resetsAt: string | null;
  usedPct?: number | null; state?: string;
  value?: { usedPct: number; at: string } | null; fresh?: { at: string } | null; midReset?: string;
}

/**
 * 0.24.4: an account's Claude week and current 5-hour window from its own limit readings: the week runs for 7 days up to
 * the weekly reset, the 5-hour window for 5 hours up to its reset (only while it runs).
 */
export function profileWindows(limits: AccountLimit[], nowMs = Date.now()): { weekStartMs: number | null; weekEndMs: number | null; fiveHour: { start: number; end: number } | null } {
  const at = (id: string) => { const l = limits.find(x => x.provider === 'anthropic' && x.limitId === id); const t = l?.resetsAt ? Date.parse(l.resetsAt) : NaN; return Number.isFinite(t) ? t : null; };
  const week = at('anthropic:week:all');
  const fh = at('anthropic:5h');
  return {
    weekStartMs: week != null && week > nowMs ? week - 7 * 86400e3 : null,
    weekEndMs: week != null && week > nowMs ? week : null,
    fiveHour: fh != null && fh > nowMs && fh - 5 * 3600e3 <= nowMs ? { start: fh - 5 * 3600e3, end: fh } : null,
  };
}

/**
 * 0.28.5: below this weekly % an account profile's reading is too coarse to calibrate on (readings are whole percent, so
 * at 1% the LU per 1% could be off by half or more). The same floor as the owner's status line calibration (5%).
 */
export const PROFILE_CALIB_MIN_PCT = 5;

/**
 * 0.28.5: the LU (and USD) per 1% of an account profile's weekly limit: the LU of that profile's records (models counted
 * toward the weekly limit) from the start of its current week up to the time of its `anthropic:week:all` reading,
 * divided by that reading's %. The reading time is when the value was read (the highest reading of the window, earliest
 * on a tie), else its newest reading, else now. Null: no current week reading, the week unknown, the % below
 * PROFILE_CALIB_MIN_PCT, or no LU of that profile before the reading. The account's limit also counts claude.ai chat and
 * the app, which the collector does not see - as with the owner, LU per 1% comes out a little low.
 */
export function profileCalibration(profile: string, records: AnyRecord[], limits: AccountLimit[], w: Weights, nowMs = Date.now()): Calib | null {
  const wk = limits.find(l => l.provider === 'anthropic' && l.limitId === 'anthropic:week:all');
  const win = profileWindows(limits, nowMs);
  const pct = wk?.usedPct;
  if (!wk || win.weekStartMs == null || wk.state === 'expired' || typeof pct !== 'number' || !(pct >= PROFILE_CALIB_MIN_PCT)) return null;
  const readAt = Date.parse(wk.value?.at || wk.fresh?.at || '');
  const at = Number.isFinite(readAt) ? Math.min(readAt, nowMs) : nowMs;
  const mid = wk.midReset ? Date.parse(wk.midReset) : NaN;
  const from = Number.isFinite(mid) && mid > win.weekStartMs ? mid : win.weekStartMs;
  if (at <= from) return null;
  const own = records.filter(r => (r as any).profile === profile);
  const s = sumWindow(own, w, from, at);
  if (!(s.lu > 0)) return null;
  const usdPer = s.usd > 0 ? s.usd / pct : (s.lu / pct) * (w.weekly.usdPerPercent / w.weekly.luPerPercent);
  return { luPerPercent: s.lu / pct, usdPerPercent: usdPer, source: 'measured', label: `${profile} account: ${pct}% of the week at ${new Date(at).toISOString()}`, at: new Date(at).toISOString() };
}

/**
 * 0.28.5: per account profile with records: its current week (from its own limit reading), the calibration in use
 * (this computation's, else the last stored one) and its sessions in that week with LU and % of that account's week.
 * When the account's week is unknown the sessions of the report's rolling window are listed, without %.
 */
export function buildProfileUsage(records: AnyRecord[], limitsOf: (profile: string) => AccountLimit[], stored: Record<string, Calib>, w: Weights, sinceMs: number, untilMs: number) {
  const names = [...new Set(records.map(r => (r as any).profile).filter((p): p is string => typeof p === 'string' && !!p))].sort();
  const ignore = new Set(w.ignoreModels || []);
  return names.map(profile => {
    const limits = limitsOf(profile);
    const win = profileWindows(limits, untilMs);
    const wk = limits.find(l => l.provider === 'anthropic' && l.limitId === 'anthropic:week:all');
    const measured = profileCalibration(profile, records, limits, w, untilMs);
    const cal = measured || stored[profile] || null;
    const from = win.weekStartMs ?? sinceMs;
    const meta = new Map<string, SessionRecord>();
    const by = new Map<string, { machine: string; sessionId: string; lu: number; usd: number; luWeekly: number; usdWeekly: number; msgs: number; first: number; last: number }>();
    let lu = 0, usd = 0, luWeekly = 0;
    for (const r of records) {
      if ((r as any).profile !== profile) continue;
      if (r.t === 'session' && r.file === 'main') { meta.set(`${r.machine}|${r.sid}`, r); continue; }
      if (r.t !== 'msg' || ignore.has(r.model)) continue;
      const t = Date.parse(r.ts);
      if (!(t >= from && t <= untilMs)) continue;
      const k = `${r.machine}|${r.sid}`;
      const x = by.get(k) || { machine: r.machine, sessionId: r.sid, lu: 0, usd: 0, luWeekly: 0, usdWeekly: 0, msgs: 0, first: t, last: t };
      const j = computeLU(r, w), u = computeUSD(r, w) ?? 0;
      x.lu += j; x.usd += u; x.msgs++; x.first = Math.min(x.first, t); x.last = Math.max(x.last, t);
      if (countsTowardWeekly(r.model, w)) { x.luWeekly += j; x.usdWeekly += u; luWeekly += j; }
      lu += j; usd += u;
      by.set(k, x);
    }
    const pctOf = (v: number) => (cal ? v / cal.luPerPercent : null);
    const sessions = [...by.values()].sort((a, b) => b.lu - a.lu).slice(0, 25).map(x => {
      const m = meta.get(`${x.machine}|${x.sessionId}`);
      return {
        machine: x.machine, sessionId: x.sessionId, label: sessionLabel(m), project: shortPath(m?.cwd ?? m?.projectDir ?? '?'),
        lu: x.lu, usd: x.usd, msgs: x.msgs, pctLu: pctOf(x.luWeekly), pctUsd: cal ? x.usdWeekly / cal.usdPerPercent : null,
        first: new Date(x.first).toISOString(), last: new Date(x.last).toISOString(),
      };
    });
    return {
      profile,
      weekStart: win.weekStartMs != null ? new Date(win.weekStartMs).toISOString() : null,
      weekEnd: win.weekEndMs != null ? new Date(win.weekEndMs).toISOString() : null,
      usedPct: wk && wk.state !== 'expired' && typeof wk.usedPct === 'number' ? wk.usedPct : null,
      readingAt: wk?.value?.at || wk?.fresh?.at || null,
      calibration: cal, measured: !!measured,
      lu, usd, pctLu: pctOf(luWeekly), sessionCount: by.size, sessions,
    };
  });
}

/**
 * Weekly report from raw collector records (many machines). The collector gets days+7 days so the calibration has the
 * full previous limit week (as in report.mts). 0.28.5: every owner table, period and calibration uses the owner's records
 * only; an account profile's records go to `profiles` (buildProfileUsage) with their own account's week and calibration.
 */
export function buildUsageReport(input: { records: AnyRecord[]; rateLimits: RateRec[]; machines: string[]; errors: Record<string, string>; days: number; untilMs: number; tz?: string; profileLimits?: (profile: string) => AccountLimit[]; profileCalib?: Record<string, Calib> }, w: Weights, routines: RoutineDef[]) {
  const all = input.records;
  input = { ...input, records: all.filter(isOwnerRecord) };
  const tz = input.tz || systemTimeZone();
  const sinceMs = input.untilMs - input.days * 86400e3;
  const collectSinceMs = sinceMs - 7 * 86400e3;
  const machines: MachineCfg[] = input.machines.map(name => ({ name, type: 'local', tz }));
  const agg = aggregate(input.records, { weights: w, routines, machines, sinceMs, untilMs: input.untilMs, days: input.days });
  const cal = calibration(input.rateLimits, input.records, w, collectSinceMs, tz, Object.keys(input.errors));
  const inUse = calibFromPoints(w, cal.pts, new Date(input.untilMs).toISOString());
  const byMachine = new Map<string, { machine: string; acc: Acc; sessions: number }>();
  for (const v of agg.byMachineProject.values()) {
    const m = byMachine.get(v.machine) || { machine: v.machine, acc: newAcc(), sessions: 0 };
    for (const k of Object.keys(m.acc) as (keyof Acc)[]) m.acc[k] += v.acc[k];
    m.sessions += v.sessions.size;
    byMachine.set(v.machine, m);
  }
  const A = (a: Acc) => accOut(a, w, inUse);
  // current limit week: from the last reset until now (anchor from the statusline log, otherwise from weights.json)
  const valid = input.rateLimits.filter(r => typeof r.seven_day_resets_at === 'number');
  const anchor = valid.length ? Math.max(...valid.map(r => r.seven_day_resets_at!)) * 1000 : Date.parse((w.weekly as any).resetAnchorUtc || '');
  const wkStart = weekStartOf(anchor, input.untilMs);
  const wk = Number.isFinite(wkStart) ? sumWindow(input.records, w, wkStart, input.untilMs) : null;
  const latestHere = cal.latest && cal.latest.weekStartMs === wkStart ? cal.latest : null;
  const currentWeek = wk ? {
    weekStartMs: wkStart, resetMs: wkStart + 7 * 86400e3, weekStart: new Date(wkStart).toISOString(), resetsAt: new Date(wkStart + 7 * 86400e3).toISOString(),
    lu: wk.lu, usd: wk.usd, msgs: wk.n, pctLuEst: wk.lu / inUse.luPerPercent, pctUsdEst: wk.usd / inUse.usdPerPercent,
    /** reading from the Claude Code status line (highest this week) - the number from Claude Code itself */
    statusline: latestHere ? { pct: latestHere.pct, at: latestHere.at, machine: latestHere.machine } : null,
    /** the collector sees only machine files; claude.ai chat and the app use the same limit */
    partial: Object.keys(input.errors).length > 0 || wkStart < collectSinceMs,
  } : null;
  return {
    currentWeek,
    generatedAt: new Date(input.untilMs).toISOString(), sinceMs, untilMs: input.untilMs, days: input.days,
    machines: input.machines, errors: input.errors,
    total: A(agg.total),
    byDay: [...agg.byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, acc]) => ({ day, ...A(acc) })),
    byMachine: [...byMachine.values()].map(m => ({ machine: m.machine, sessions: m.sessions, ...A(m.acc) })).sort((a, b) => b.lu - a.lu),
    byProject: [...agg.byMachineProject.values()].map(v => ({ machine: v.machine, project: v.project, sessions: v.sessions.size, ...A(v.acc) })).sort((a, b) => b.lu - a.lu).slice(0, 30),
    byKind: [...agg.byKind.entries()].map(([kind, acc]) => ({ kind, ...A(acc) })).sort((a, b) => b.lu - a.lu),
    byModel: [...agg.byModel.entries()].map(([model, v]) => ({ model, factorKnown: v.factorKnown, priceKnown: v.priceKnown, ...A(v.acc) })).sort((a, b) => b.lu - a.lu),
    topSessions: [...agg.sessions.values()].sort((a, b) => b.acc.lu - a.acc.lu).slice(0, 40).map(s => ({
      machine: s.machine, sessionId: s.sid, project: s.project, label: s.label, kind: s.kind, routine: s.routine?.routine ?? null,
      subLu: s.subLu, first: new Date(s.first).toISOString(), last: new Date(s.last).toISOString(), modelsLu: s.modelsLu, ...A(s.acc),
    })),
    routines: [...agg.routines.values()].sort((a, b) => b.acc.lu - a.acc.lu).map(r => ({ name: r.name, machine: routines.find(d => d.name === r.name)?.machine ?? null, runs: r.runs.size, blockedRuns: r.blocked.size, sessions: r.sessions, firstStart: Number.isFinite(r.firstStart) ? new Date(r.firstStart).toISOString() : null, lastStart: Number.isFinite(r.lastStart) ? new Date(r.lastStart).toISOString() : null, ...A(r.acc) })),
    blockedSessions: agg.blockedSessions.filter(b => b.kind === 'headless').slice(-300),
    unmatchedHeadless: [...agg.unmatchedHeadless.entries()].map(([k, v]) => ({ key: k, machine: v.machine, cwd: v.cwd, sessions: v.sessions.size, ...A(v.acc) })).sort((a, b) => b.lu - a.lu).slice(0, 15),
    // suspects in the rolling window, attributed to sessions (top)
    suspects: suspectsOf(agg),
    // limit periods (since 0.7.0): limit weeks from this computation's data (no %, % added on output) and 5-hour windows from 7 days
    periods: buildPeriods({ records: input.records, rateLimits: input.rateLimits, machines: input.machines, errors: input.errors, dataFromMs: collectSinceMs, untilMs: input.untilMs, tz }, w, routines),
    fiveHour: buildFiveHour({ records: input.records, rateLimits: input.rateLimits as RateRec5[], untilMs: input.untilMs, sinceMs: input.untilMs - 7 * 86400e3, tz }, w),
    unknownModels: [...agg.unknownModels],
    calibration: { inUse, prior: priorCalib(w), points: cal.pts, latest: cal.latest, markdown: cal.md, separatePool: { models: w.weekly.separatePoolModels || [], counts: w.weekly.separatePoolCounts !== false, variants: cal.variants } },
    profiles: buildProfileUsage(all, input.profileLimits || (() => []), input.profileCalib || {}, w, sinceMs, input.untilMs),
  };
}

export { computeLU, computeUSD };
