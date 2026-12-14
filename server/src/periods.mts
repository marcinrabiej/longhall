// Usage in limit periods (since 0.7.0): limit weeks (from the reset anchor, 7 x 24 h steps in epoch time) with the top
// sessions, routines, directories and machines, and 5-hour windows reconstructed from the activity of all machines.
// Pure functions on collector records; splitting into periods: ../../collector/src/lib/periods.mts.
import { aggregate, newAcc, type Acc, type MachineCfg, type SuspectSession, type Aggregation } from '../../collector/src/lib/aggregate.mjs';
import { type Weights, computeLU, computeUSD, countsTowardWeekly } from '../../collector/src/lib/weights.mjs';
import { periodsBetween, bucketByPeriod, fiveHourWindows, currentWindow, periodLabel, fmtLocalShort, weeklyAnchor, WEEK_MS, type Period } from '../../collector/src/lib/periods.mjs';
import { pickBestReading, type RateRec } from '../../collector/src/lib/calibration.mjs';
import type { RoutineDef } from '../../collector/src/lib/routines.mjs';
import type { AnyRecord, MsgRecord, SessionRecord } from '../../collector/src/collect.mjs';
import { systemTimeZone } from './config.mjs';

export interface RateRec5 extends RateRec { five_hour_pct?: number | null; five_hour_resets_at?: number | null }

/** Usage (no %, % is computed on output with the calibration in use - history survives calibration changes). */
export interface Use { msgs: number; lu: number; luWeekly: number; usd: number; usdWeekly: number }
const useOf = (a: Acc): Use => ({ msgs: a.msgs, lu: a.lu, luWeekly: a.luWeekly, usd: a.usd, usdWeekly: a.usdWeekly });

export interface PeriodSession extends Use { machine: string; sessionId: string; label: string; project: string; routine: string | null; kind: string; subLu: number; last: string }
export interface SuspectRow { machine: string; sessionId: string; label: string; project: string; msgs: number; tokens: number; lu: number; subMsgs: number }
export interface Suspects {
  idle1h: { msgs: number; tokens: number; lu: number; sessions: SuspectRow[] };
  idle5m: { msgs: number; tokens: number; lu: number; sessions: SuspectRow[] };
  bigWrites: { msgs: number; tokens: number; lu: number; threshold: number; sessions: SuspectRow[] };
}

export interface PeriodSummary extends Use {
  start: number; end: number; label: string;
  /** data covers the whole period (from its start) and all machines answered */
  complete: boolean; dataFromMs: number; missing: string[];
  /** first "You've hit your weekly limit" message in this period */
  limitHit: { at: string; machine: string } | null;
  /** highest % reading from the Claude Code status line in this period (tie -> earliest) */
  statusline: { pct: number; at: string; machine: string | null } | null;
  sessions: PeriodSession[];
  routines: (Use & { name: string; runs: number })[];
  projects: (Use & { machine: string; project: string; sessions: number })[];
  machines: (Use & { machine: string; sessions: number })[];
  kinds: (Use & { kind: string })[];
  suspects?: Suspects;
  computedAt: string;
}

const TOP_SESSIONS = 15, TOP_PROJECTS = 12, TOP_SUSPECTS = 10;

function suspectRows(m: Map<string, SuspectSession>, agg: Aggregation, labels: Map<string, { label: string; project: string }>): SuspectRow[] {
  return [...m.entries()].sort((a, b) => b[1].lu - a[1].lu).slice(0, TOP_SUSPECTS).map(([key, v]) => {
    const [machine, sessionId] = key.split('|');
    const s = agg.sessions.get(key);
    const l = labels.get(key);
    return { machine, sessionId, label: s?.label ?? l?.label ?? sessionId.slice(0, 8), project: s?.project ?? l?.project ?? '?', ...v };
  });
}

export function suspectsOf(agg: Aggregation, labels = new Map<string, { label: string; project: string }>()): Suspects {
  return {
    idle1h: { msgs: agg.idle1h.msgs, tokens: agg.idle1h.cwTokens, lu: agg.idle1h.lu, sessions: suspectRows(agg.idle1h.bySession, agg, labels) },
    idle5m: { msgs: agg.idle5m.msgs, tokens: agg.idle5m.cw5Tokens, lu: agg.idle5m.lu, sessions: suspectRows(agg.idle5m.bySession, agg, labels) },
    bigWrites: { msgs: agg.bigWrites.msgs, tokens: agg.bigWrites.cwTokens, lu: agg.bigWrites.lu, threshold: agg.bigWrites.threshold, sessions: suspectRows(agg.bigWrites.bySession, agg, labels) },
  };
}

/** One limit week from a ready aggregation (aggregate with sinceMs = start, untilMs = end - 1 ms). */
function summarize(p: Period, agg: Aggregation, o: { tz: string; dataFromMs: number; missing: string[]; limits: { ts: string; machine: string; text: string }[]; readings: RateRec[]; withSuspects: boolean }): PeriodSummary {
  const byMachine = new Map<string, { acc: Acc; sessions: number }>();
  for (const v of agg.byMachineProject.values()) {
    const m = byMachine.get(v.machine) || { acc: newAcc(), sessions: 0 };
    for (const k of Object.keys(m.acc) as (keyof Acc)[]) m.acc[k] += v.acc[k];
    m.sessions += v.sessions.size;
    byMachine.set(v.machine, m);
  }
  const hit = o.limits.filter(l => /weekly limit/i.test(l.text)).map(l => ({ ...l, t: Date.parse(l.ts) })).filter(l => l.t >= p.start && l.t < p.end).sort((a, b) => a.t - b.t)[0];
  const rs = o.readings.filter(r => typeof r.seven_day_pct === 'number' && typeof r.seven_day_resets_at === 'number' && r.seven_day_resets_at * 1000 === p.end);
  const best = rs.length ? pickBestReading(rs) : null;
  return {
    start: p.start, end: p.end, label: periodLabel(p, o.tz),
    complete: o.dataFromMs <= p.start && !o.missing.length, dataFromMs: o.dataFromMs, missing: o.missing,
    ...useOf(agg.total),
    limitHit: hit ? { at: new Date(hit.t).toISOString(), machine: hit.machine } : null,
    statusline: best ? { pct: best.seven_day_pct!, at: best.ts, machine: best.machine ?? null } : null,
    sessions: [...agg.sessions.values()].sort((a, b) => b.acc.lu - a.acc.lu).slice(0, TOP_SESSIONS).map(s => ({
      machine: s.machine, sessionId: s.sid, label: s.label, project: s.project, routine: s.routine?.routine ?? null, kind: s.kind, subLu: s.subLu, last: new Date(s.last).toISOString(), ...useOf(s.acc),
    })),
    routines: [...agg.routines.values()].sort((a, b) => b.acc.lu - a.acc.lu).map(r => ({ name: r.name, runs: r.runs.size, ...useOf(r.acc) })),
    projects: [...agg.byMachineProject.values()].sort((a, b) => b.acc.lu - a.acc.lu).slice(0, TOP_PROJECTS).map(v => ({ machine: v.machine, project: v.project, sessions: v.sessions.size, ...useOf(v.acc) })),
    machines: [...byMachine.entries()].sort((a, b) => b[1].acc.lu - a[1].acc.lu).map(([machine, v]) => ({ machine, sessions: v.sessions, ...useOf(v.acc) })),
    kinds: [...agg.byKind.entries()].sort((a, b) => b[1].lu - a[1].lu).map(([kind, acc]) => ({ kind, ...useOf(acc) })),
    ...(o.withSuspects ? { suspects: suspectsOf(agg) } : {}),
    computedAt: new Date().toISOString(),
  };
}

/**
 * Limit weeks in the data range [dataFromMs, untilMs] (newest first). Messages are split by time from the reset anchor
 * (the reset instant belongs to the new week). A period that started before dataFromMs or lacks data from a machine
 * has `complete: false`. Suspects (cache writes after breaks, per session) only for the current period.
 */
export function buildPeriods(input: { records: AnyRecord[]; rateLimits: RateRec[]; machines: string[]; errors: Record<string, string>; dataFromMs: number; untilMs: number; tz?: string }, w: Weights, routines: RoutineDef[]): { anchorMs: number; periods: PeriodSummary[] } {
  const tz = input.tz || systemTimeZone();
  const anchorMs = weeklyAnchor(input.rateLimits, (w.weekly as any).resetAnchorUtc);
  if (!Number.isFinite(anchorMs)) return { anchorMs, periods: [] };
  const machines: MachineCfg[] = input.machines.map(name => ({ name, type: 'local', tz }));
  const shared: AnyRecord[] = [];
  const msgs: MsgRecord[] = [];
  const limits: { ts: string; machine: string; text: string }[] = [];
  for (const r of input.records) {
    if ((r as any).profile) continue; // 0.28.5: an account profile's records are not the owner's limit periods
    if (r.t === 'msg') msgs.push(r);
    else { shared.push(r); if (r.t === 'limit') limits.push(r); }
  }
  const buckets = bucketByPeriod(msgs, m => Date.parse(m.ts), anchorMs);
  const missing = Object.keys(input.errors);
  const cur = periodsBetween(anchorMs, input.untilMs, input.untilMs)[0];
  const out: PeriodSummary[] = [];
  for (const p of periodsBetween(anchorMs, input.dataFromMs, input.untilMs)) {
    const pm = buckets.get(p.start) || [];
    const isCur = p.start === cur?.start;
    if (!pm.length && !isCur && !limits.some(l => { const t = Date.parse(l.ts); return t >= p.start && t < p.end; })) continue;
    const agg = aggregate([...shared, ...pm], { weights: w, routines, machines, sinceMs: p.start, untilMs: p.end - 1, days: 7 });
    out.push(summarize(p, agg, { tz, dataFromMs: input.dataFromMs, missing, limits, readings: input.rateLimits, withSuspects: isCur }));
  }
  return { anchorMs, periods: out };
}

/** "Sun 01 Nov 08:00 - 13:00" (same day) or "Sun 01 Nov 22:00 - 02 Nov 03:00" (fmtLocalShort = "<weekday> <date> <HH:MM>"). */
export function windowLabel(start: number, end: number, tz: string): string {
  const split = (s: string) => { const p = s.trim().split(/\s+/); return { date: p.slice(1, -1).join(' '), time: p[p.length - 1] }; };
  const a = fmtLocalShort(start, tz), b = split(fmtLocalShort(end, tz));
  return split(a).date === b.date ? `${a} - ${b.time}` : `${a} - ${b.date} ${b.time}`;
}

export interface FiveHourView {
  start: number; end: number; label: string; anchored: boolean; truncated: boolean; active: boolean;
  msgs: number; lu: number; usd: number; first: string; last: string;
  sessions: { machine: string; sessionId: string; label: string; lu: number; msgs: number }[];
  machines: { machine: string; lu: number }[];
}

/**
 * 5-hour windows from messages counted toward the limit on all machines (estimate: the collector does not see claude.ai
 * chat or the app). Real `five_hour_resets_at` values from the status line anchor the windows. Returns windows ending
 * after `sinceMs` (newest first) and the current window (active at untilMs) or null.
 */
export function buildFiveHour(input: { records: AnyRecord[]; rateLimits: RateRec5[]; untilMs: number; sinceMs: number; tz?: string }, w: Weights): { current: FiveHourView | null; windows: FiveHourView[]; anchors: number; lastEnd: number | null } {
  const tz = input.tz || systemTimeZone();
  const ignore = new Set(w.ignoreModels || []);
  const seen = new Set<string>();
  const labels = new Map<string, string>();
  const msgs: MsgRecord[] = [];
  for (const r of input.records) {
    if ((r as any).profile) continue; // 0.28.5: the owner's 5-hour windows only
    if (r.t === 'session' && r.file === 'main') labels.set(`${r.machine}|${r.sid}`, (r as SessionRecord).title || (r as SessionRecord).firstPrompt || r.sid.slice(0, 8));
    if (r.t !== 'msg') continue;
    const k = `${r.machine}|${r.id}|${r.iter}`;
    if (seen.has(k) || ignore.has(r.model) || !countsTowardWeekly(r.model, w)) continue;
    const t = Date.parse(r.ts);
    if (!(t <= input.untilMs)) continue;
    seen.add(k);
    msgs.push(r);
  }
  const anchors = input.rateLimits.map(r => r.five_hour_resets_at).filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).map(x => x * 1000);
  const ws = fiveHourWindows(msgs, m => Date.parse(m.ts), anchors);
  const cur = currentWindow(ws, input.untilMs);
  const view = (x: typeof ws[number]): FiveHourView => {
    let lu = 0, usd = 0;
    const bySess = new Map<string, { lu: number; msgs: number }>();
    const byMachine = new Map<string, number>();
    for (const m of x.items) {
      const j = computeLU(m, w);
      lu += j; usd += computeUSD(m, w) ?? 0;
      const sk = `${m.machine}|${m.sid}`;
      const s = bySess.get(sk) || { lu: 0, msgs: 0 };
      s.lu += j; if (m.iter === 0) s.msgs++;
      bySess.set(sk, s);
      byMachine.set(m.machine, (byMachine.get(m.machine) || 0) + j);
    }
    return {
      start: x.start, end: x.end, label: windowLabel(x.start, x.end, tz), anchored: x.anchored, truncated: x.truncated, active: x === cur,
      msgs: x.items.filter(m => m.iter === 0).length, lu, usd, first: new Date(x.first).toISOString(), last: new Date(x.last).toISOString(),
      sessions: [...bySess.entries()].sort((a, b) => b[1].lu - a[1].lu).slice(0, 8).map(([k, v]) => { const [machine, sessionId] = k.split('|'); return { machine, sessionId, label: labels.get(k) || sessionId.slice(0, 8), ...v }; }),
      machines: [...byMachine.entries()].sort((a, b) => b[1] - a[1]).map(([machine, lu]) => ({ machine, lu })),
    };
  };
  const windows = ws.filter(x => x.end > input.sinceMs).map(view).reverse();
  return { current: windows.find(x => x.active) || null, windows, anchors: anchors.length, lastEnd: ws.length ? ws[ws.length - 1].end : null };
}

// ---------- period history (database) and output with % ----------

export type PeriodStore = Record<string, PeriodSummary>;

/**
 * Adds closed periods (end <= now) to the history store. A complete period replaces any entry, an incomplete one only
 * an incomplete entry with a smaller total or a missing entry (e.g. the oldest period from truncated data).
 */
export function mergePeriodStore(store: PeriodStore, periods: PeriodSummary[], now: number): PeriodStore {
  const out: PeriodStore = { ...store };
  for (const p of periods) {
    if (p.end > now) continue;
    const k = String(p.start);
    const old = out[k];
    const { suspects: _s, ...rest } = p;
    void _s;
    if (!old || p.complete || (!old.complete && p.lu >= old.lu)) out[k] = rest;
  }
  return out;
}

const pct = (u: Use, cal: { luPerPercent: number; usdPerPercent: number }) => ({ pctLu: u.luWeekly / cal.luPerPercent, pctUsd: u.usdWeekly / cal.usdPerPercent });

/** Period with % of the week (from LU counted toward the limit) by the calibration in use, also for the top lists. */
export function periodWithPct(p: PeriodSummary, cal: { luPerPercent: number; usdPerPercent: number }, now = Date.now()) {
  const add = <T extends Use>(x: T) => ({ ...x, ...pct(x, cal) });
  const sus = p.suspects ? Object.fromEntries(Object.entries(p.suspects).map(([k, v]) => [k, { ...v, pct: v.lu / cal.luPerPercent, sessions: v.sessions.map((s: SuspectRow) => ({ ...s, pct: s.lu / cal.luPerPercent })) }])) : undefined;
  return {
    ...p, ...pct(p, cal), current: p.start <= now && now < p.end, remainingMs: Math.max(0, p.end - now), elapsedFrac: Math.min(1, Math.max(0, (now - p.start) / WEEK_MS)),
    sessions: p.sessions.map(add), routines: p.routines.map(add), projects: p.projects.map(add), machines: p.machines.map(add), kinds: p.kinds.map(add),
    ...(sus ? { suspects: sus } : {}),
  };
}

/** History (store) + periods from the current computation: the fresher complete one wins; newest first. */
export function periodsView(fresh: PeriodSummary[], store: PeriodStore, cal: { luPerPercent: number; usdPerPercent: number }, now = Date.now()) {
  const merged = mergePeriodStore(store, fresh.filter(p => p.end <= now), now);
  const cur = fresh.find(p => p.start <= now && now < p.end) || null;
  const previous = Object.values(merged).filter(p => p.end <= now).sort((a, b) => b.start - a.start);
  return { current: cur ? periodWithPct(cur, cal, now) : null, previous: previous.map(p => periodWithPct(p, cal, now)) };
}

