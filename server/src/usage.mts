// Usage: per session (tokens from the agent's `sessions.usage`, incremental) and the weekly report (collector records from
// `usage.report {raw}` of every machine + aggregation and calibration from ../collector). Weights: collector/weights.json
// defaults deep-merged with the optional <configDir>/weights.json.
import { join } from 'node:path';
import { type Weights, computeLU, computeUSD, luParts, pctFromLU, pctFromUSD, countsTowardWeekly } from '../../collector/src/lib/weights.mjs';
import { loadWeightsFile, loadRoutinesFile } from '../../collector/src/lib/userconfig.mjs';
import { aggregate, newAcc, type Acc, type MachineCfg } from '../../collector/src/lib/aggregate.mjs';
import { calibration, sumWindow, type RateRec, type CalPoint } from '../../collector/src/lib/calibration.mjs';
import { weekStartOf } from '../../collector/src/lib/weights.mjs';
import type { RoutineDef } from '../../collector/src/lib/routines.mjs';
import type { AnyRecord } from '../../collector/src/collect.mjs';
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

/**
 * Weekly report from raw collector records (many machines). The collector gets days+7 days so the calibration has the
 * full previous limit week (as in report.mts).
 */
export function buildUsageReport(input: { records: AnyRecord[]; rateLimits: RateRec[]; machines: string[]; errors: Record<string, string>; days: number; untilMs: number; tz?: string }, w: Weights, routines: RoutineDef[]) {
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
  };
}

export { computeLU, computeUSD };
