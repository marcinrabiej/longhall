// Aggregation of collector records (many machines) into report structures.
import type { AnyRecord, MsgRecord, SessionRecord, StatsRecord } from '../collect.mjs';
import { type Weights, canonicalModel, luParts, computeUSD, modelFactor, countsTowardWeekly } from './weights.mjs';
import { compileRoutines, matchRoutine, type RoutineDef, type RoutineMatch } from './routines.mjs';
import { localDate, systemTz } from './cron.mjs';

export type Kind = 'interactive' | 'headless' | 'subagent';

export interface Acc {
  msgs: number;
  in: number; cw5: number; cw1h: number; cr: number; out: number; think: number;
  lu: number; luIn: number; luCw: number; luCr: number; luOut: number;
  usd: number; usdUnknownMsgs: number;
  /** LU and USD that count toward the weekly limit (without separate-pool models when weekly.separatePoolCounts = false) */
  luWeekly: number; usdWeekly: number;
}
export const newAcc = (): Acc => ({ msgs: 0, in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, lu: 0, luIn: 0, luCw: 0, luCr: 0, luOut: 0, usd: 0, usdUnknownMsgs: 0, luWeekly: 0, usdWeekly: 0 });

export interface EnrichedMsg extends MsgRecord {
  kind: Kind;
  parentKind: Kind;
  model: string;
  day: string;
  project: string;
  sessionKey: string;
  routine: string | null;
  luP: ReturnType<typeof luParts>;
  usd: number | null;
  weekly: boolean;
}

export function addTo(a: Acc, m: EnrichedMsg) {
  if (m.iter === 0) a.msgs++;
  a.in += m.in; a.cw5 += m.cw5; a.cw1h += m.cw1h; a.cr += m.cr; a.out += m.out; a.think += m.think;
  a.lu += m.luP.total; a.luIn += m.luP.input; a.luCw += m.luP.cacheWrite; a.luCr += m.luP.cacheRead; a.luOut += m.luP.output;
  if (m.usd === null) a.usdUnknownMsgs++; else a.usd += m.usd;
  if (m.weekly) { a.luWeekly += m.luP.total; a.usdWeekly += m.usd ?? 0; }
}

export interface MachineCfg { name: string; type: 'local' | 'ssh'; tz: string; ssh?: string[]; node?: string; }

/** Machine selection from --machines (comma-separated). An unknown name is an error: otherwise the report is silently empty. */
export function selectMachines(all: MachineCfg[], only: string | undefined): MachineCfg[] {
  if (!only) return all;
  const names = only.split(',').map(s => s.trim()).filter(Boolean);
  const unknown = names.filter(n => !all.some(m => m.name === n));
  if (unknown.length) throw new Error(`Unknown machines in --machines: ${unknown.join(', ')} (known: ${all.map(m => m.name).join(', ')})`);
  return all.filter(m => names.includes(m.name));
}

export interface SessionAgg {
  key: string; machine: string; sid: string; project: string; label: string; kind: Kind;
  acc: Acc; subLu: number; first: number; last: number; modelsLu: Record<string, number>;
  routine: RoutineMatch | null; firstPrompt: string | null; title: string | null;
}

export interface RoutineAgg {
  name: string; acc: Acc; runs: Set<string>; sessions: number; by: Record<string, number>; firstStart: number; lastStart: number;
  /** runs blocked by the limit: a headless session with only the synthetic limit message, no real messages */
  blocked: Set<string>;
}

/** Session blocked by the limit (only the synthetic "You've hit your ... limit" message), with its matched routine, if any. */
export interface BlockedSession { machine: string; sid: string; cwd: string | null; start: string | null; ts: string; text: string; routine: string | null; runKey: string | null; kind: Kind }

/** Suspect cache writes attributed to a session (key = "machine|sessionId"): message count, tokens, write LU. */
export interface SuspectSession { msgs: number; tokens: number; lu: number; subMsgs: number }

export interface Aggregation {
  sinceMs: number; untilMs: number; days: number;
  machines: string[];
  stats: StatsRecord[];
  total: Acc;
  byDay: Map<string, Acc>;
  byMachineProject: Map<string, { machine: string; project: string; acc: Acc; sessions: Set<string> }>;
  byKind: Map<Kind, Acc>;
  subagentByParentKind: Map<Kind, Acc>;
  byModel: Map<string, { acc: Acc; factorKnown: boolean; priceKnown: boolean }>;
  sessions: Map<string, SessionAgg>;
  routines: Map<string, RoutineAgg>;
  blockedSessions: BlockedSession[];
  unmatchedHeadless: Map<string, { acc: Acc; sessions: Set<string>; machine: string; cwd: string }>;
  subagents: Map<string, { machine: string; sid: string; agentId: string; label: string; agentType: string | null; acc: Acc; parentLabel: string }>;
  idle1h: { msgs: number; cwTokens: number; lu: number; bySession: Map<string, SuspectSession> };
  idle5m: { msgs: number; cw5Tokens: number; lu: number; bySession: Map<string, SuspectSession> };
  bigWrites: { msgs: number; cwTokens: number; lu: number; threshold: number; bySession: Map<string, SuspectSession> };
  unknownModels: Set<string>;
}

const HOME_RE = /^(\/Users\/[^/]+|\/home\/[^/]+)(?=\/|$)/;
export function shortPath(p: string | null | undefined): string {
  if (!p) return '?';
  return p.replace(HOME_RE, '~');
}

export function kindOf(entrypoint: string | null, isSub: boolean): Kind {
  if (isSub) return 'subagent';
  if (entrypoint && entrypoint.startsWith('sdk')) return 'headless'; // claude -p / Agent SDK: "sdk-cli", "sdk-ts", "sdk-py"
  return 'interactive';
}

export function sessionLabel(s: SessionRecord | undefined): string {
  if (!s) return '(no metadata)';
  if (s.title) return s.title;
  if (s.firstPrompt) return s.firstPrompt;
  return '(no prompt)';
}

export function aggregate(records: AnyRecord[], opts: { weights: Weights; routines: RoutineDef[]; machines: MachineCfg[]; sinceMs: number; untilMs: number; days: number; bigWriteThreshold?: number }): Aggregation {
  const { weights: w } = opts;
  const tzOf = (m: string) => opts.machines.find(x => x.name === m)?.tz || systemTz();
  const routines = compileRoutines(opts.routines);
  const ignore = new Set(w.ignoreModels || []);

  const mains = new Map<string, SessionRecord>();
  const subs = new Map<string, SessionRecord>();
  const stats: StatsRecord[] = [];
  const msgs: MsgRecord[] = [];
  const limits: Extract<AnyRecord, { t: 'limit' }>[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (r.t === 'session') {
      if (r.file === 'main') mains.set(`${r.machine}|${r.sid}`, r);
      else subs.set(`${r.machine}|${r.sid}|${r.agentId}`, r);
    } else if (r.t === 'stats') stats.push(r);
    else if (r.t === 'limit') limits.push(r);
    else if (r.t === 'msg') {
      const k = `${r.machine}|${r.id}|${r.iter}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const ts = Date.parse(r.ts);
      if (ts < opts.sinceMs || ts > opts.untilMs) continue;
      if (ignore.has(r.model)) continue;
      msgs.push(r);
    }
  }

  // Routines: matched at the level of the main headless session.
  const routineOf = new Map<string, RoutineMatch | null>();
  for (const [key, s] of mains) {
    if (kindOf(s.entrypoint, false) !== 'headless' || !s.start) { routineOf.set(key, null); continue; }
    routineOf.set(key, matchRoutine({ machine: s.machine, cwd: s.cwd, start: Date.parse(s.start), firstPrompt: s.firstPrompt }, routines, tzOf(s.machine)));
  }

  const agg: Aggregation = {
    sinceMs: opts.sinceMs, untilMs: opts.untilMs, days: opts.days,
    machines: opts.machines.map(m => m.name), stats,
    total: newAcc(), byDay: new Map(), byMachineProject: new Map(), byKind: new Map(), subagentByParentKind: new Map(),
    byModel: new Map(), sessions: new Map(), routines: new Map(), blockedSessions: [], unmatchedHeadless: new Map(), subagents: new Map(),
    idle1h: { msgs: 0, cwTokens: 0, lu: 0, bySession: new Map() }, idle5m: { msgs: 0, cw5Tokens: 0, lu: 0, bySession: new Map() },
    bigWrites: { msgs: 0, cwTokens: 0, lu: 0, threshold: opts.bigWriteThreshold ?? 100000, bySession: new Map() },
    unknownModels: new Set(),
  };
  const get = <K, V>(m: Map<K, V>, k: K, mk: () => V): V => { let v = m.get(k); if (!v) { v = mk(); m.set(k, v); } return v; };
  const tw = w.lu.tokenWeights;

  for (const r of msgs) {
    const sessionKey = `${r.machine}|${r.sid}`;
    const main = mains.get(sessionKey);
    const sub = r.agentId ? subs.get(`${sessionKey}|${r.agentId}`) : undefined;
    const isSub = r.file === 'subagent' || r.sidechain;
    const parentKind = kindOf(main?.entrypoint ?? r.entrypoint, false);
    const kind: Kind = isSub ? 'subagent' : parentKind;
    const model = canonicalModel(r.model, w);
    const cwd = main?.cwd ?? sub?.cwd ?? null;
    const project = shortPath(cwd ?? (main?.projectDir || sub?.projectDir || '?'));
    const rm = routineOf.get(sessionKey) ?? null;
    const e: EnrichedMsg = {
      ...r, model, kind, parentKind, day: localDate(Date.parse(r.ts), tzOf(r.machine)), project, sessionKey,
      routine: rm?.routine ?? null, luP: luParts(r, w), usd: computeUSD(r, w), weekly: countsTowardWeekly(r.model, w),
    };
    if (!modelFactor(r.model, w).known || e.usd === null) agg.unknownModels.add(model);

    addTo(agg.total, e);
    addTo(get(agg.byDay, e.day, newAcc), e);
    const mp = get(agg.byMachineProject, `${r.machine}|${project}`, () => ({ machine: r.machine, project, acc: newAcc(), sessions: new Set<string>() }));
    addTo(mp.acc, e); mp.sessions.add(sessionKey);
    addTo(get(agg.byKind, kind, newAcc), e);
    if (kind === 'subagent') addTo(get(agg.subagentByParentKind, parentKind, newAcc), e);
    const bm = get(agg.byModel, model, () => ({ acc: newAcc(), factorKnown: modelFactor(r.model, w).known, priceKnown: e.usd !== null }));
    addTo(bm.acc, e);

    const s = get(agg.sessions, sessionKey, (): SessionAgg => ({
      key: sessionKey, machine: r.machine, sid: r.sid, project, label: sessionLabel(main), kind: parentKind,
      acc: newAcc(), subLu: 0, first: Infinity, last: -Infinity, modelsLu: {}, routine: rm,
      firstPrompt: main?.firstPrompt ?? null, title: main?.title ?? null,
    }));
    addTo(s.acc, e);
    if (isSub) s.subLu += e.luP.total;
    const t = Date.parse(r.ts);
    s.first = Math.min(s.first, t); s.last = Math.max(s.last, t);
    s.modelsLu[model] = (s.modelsLu[model] || 0) + e.luP.total;

    if (rm) {
      const ra = get(agg.routines, rm.routine, (): RoutineAgg => ({ name: rm.routine, acc: newAcc(), runs: new Set<string>(), sessions: 0, by: {}, firstStart: Infinity, lastStart: -Infinity, blocked: new Set<string>() }));
      addTo(ra.acc, e);
    } else if (parentKind === 'headless') {
      const fp = (main?.firstPrompt || '(no prompt)').slice(0, 50);
      const g = get(agg.unmatchedHeadless, `${r.machine}|${shortPath(cwd)}|${fp}`, () => ({ acc: newAcc(), sessions: new Set<string>(), machine: r.machine, cwd: shortPath(cwd) }));
      addTo(g.acc, e); g.sessions.add(sessionKey);
    }

    if (isSub && r.agentId) {
      const sa = get(agg.subagents, `${sessionKey}|${r.agentId}`, () => ({
        machine: r.machine, sid: r.sid, agentId: r.agentId!, label: sub?.agentDesc || sub?.firstPrompt || r.agentId!,
        agentType: sub?.agentType ?? null, acc: newAcc(), parentLabel: sessionLabel(main),
      }));
      addTo(sa.acc, e);
    }

    // Suspects: cache writes after idle gaps.
    const cw = r.cw5 + r.cw1h;
    const { factor } = modelFactor(r.model, w);
    const blame = (m: Map<string, SuspectSession>, tokens: number, lu: number) => {
      const x = get(m, sessionKey, (): SuspectSession => ({ msgs: 0, tokens: 0, lu: 0, subMsgs: 0 }));
      x.msgs++; x.tokens += tokens; x.lu += lu; if (isSub) x.subMsgs++;
    };
    if (r.gapSec !== null && r.gapSec > 3600 && cw > 0) {
      agg.idle1h.msgs++; agg.idle1h.cwTokens += cw; agg.idle1h.lu += e.luP.cacheWrite;
      blame(agg.idle1h.bySession, cw, e.luP.cacheWrite);
    } else if (r.gapSec !== null && r.gapSec > 300 && r.gapSec <= 3600 && r.cw5 > 0) {
      const lu5 = r.cw5 * tw.cacheWrite5m * factor;
      agg.idle5m.msgs++; agg.idle5m.cw5Tokens += r.cw5; agg.idle5m.lu += lu5;
      blame(agg.idle5m.bySession, r.cw5, lu5);
    }
    if (cw >= agg.bigWrites.threshold) { agg.bigWrites.msgs++; agg.bigWrites.cwTokens += cw; agg.bigWrites.lu += e.luP.cacheWrite; blame(agg.bigWrites.bySession, cw, e.luP.cacheWrite); }
  }

  // Routine runs (from main sessions with activity in the window).
  for (const s of agg.sessions.values()) {
    if (!s.routine) continue;
    const ra = agg.routines.get(s.routine.routine);
    if (!ra) continue;
    ra.runs.add(s.routine.runKey); ra.sessions++;
    ra.by[s.routine.by] = (ra.by[s.routine.by] || 0) + 1;
    const main = mains.get(s.key);
    const st = main?.start ? Date.parse(main.start) : s.first;
    ra.firstStart = Math.min(ra.firstStart, st); ra.lastStart = Math.max(ra.lastStart, st);
  }

  // Runs blocked by the limit: a main session with a limit message in the window and no real message.
  // The collector emits no msg records for them (synthetic messages are ignored), so they are counted separately.
  const seenBlocked = new Set<string>();
  for (const l of limits) {
    const key = `${l.machine}|${l.sid}`;
    const ts = Date.parse(l.ts);
    if (ts < opts.sinceMs || ts > opts.untilMs || seenBlocked.has(key) || agg.sessions.has(key)) continue;
    seenBlocked.add(key);
    const main = mains.get(key);
    const rm = routineOf.get(key) ?? null;
    agg.blockedSessions.push({ machine: l.machine, sid: l.sid, cwd: main?.cwd ?? null, start: main?.start ?? null, ts: l.ts, text: l.text, routine: rm?.routine ?? null, runKey: rm?.runKey ?? null, kind: kindOf(main?.entrypoint ?? null, false) });
    if (rm) {
      const ra = get(agg.routines, rm.routine, (): RoutineAgg => ({ name: rm.routine, acc: newAcc(), runs: new Set<string>(), sessions: 0, by: {}, firstStart: Infinity, lastStart: -Infinity, blocked: new Set<string>() }));
      ra.blocked.add(rm.runKey);
    }
  }
  agg.blockedSessions.sort((a, b) => a.ts.localeCompare(b.ts));
  return agg;
}
