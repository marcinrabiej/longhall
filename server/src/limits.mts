// Plan limits on the hub (0.13.0): readings from every machine (agent `limits.readings`: statusline log, Codex
// rollouts and app-server, the last good probe results; `limits.latest` for agents older than protocol 5) reconciled
// per provider, account and limit (agent/src/limits/model.mts), plus the probe scheduler: one machine per provider runs
// the probes (default the hub), every 15 minutes, on demand when the usage page is opened and a limit is older than
// 5 minutes, and before routine decisions; never two probes of one provider at once and at least 2 minutes apart.
// `current()` keeps the 0.9 contract for routine policies and notifications (default: the Anthropic weekly limit),
// with a test override (kv `limits:override`, admin only).
import type { Db } from './db.mjs';
import type { Hub } from './hub.mjs';
import type { ServerConfig } from './config.mjs';
import { localMachineName } from './config.mjs';
import { pickBestReading } from '../../collector/src/lib/calibration.mjs';
import { LimitReading as PlanReading, ReconciledLimit, reconcile, statuslineReadings, compactReadings, validReading, PROVIDERS, PROVIDER_META, DEFAULT_LIMIT_ID, displayLabel, isProfileAccount } from '../../agent/src/limits/model.mjs';

export interface LimitReading { pct: number | null; at: string | null; machine: string | null; resetsAt: string | null; source: 'statusline' | 'probe' | 'codex-rollout' | 'codex-appserver' | 'override' | 'none'; overrideUntil?: string | null; readings?: number; limitId?: string; label?: string | null; stale?: boolean }

/** Current week = readings with the latest reset; within it the highest %, on a tie the earliest (as in calibration). */
export function currentFromReadings(rs: { ts: string; seven_day_pct: number | null; seven_day_resets_at: number | null; machine?: string }[], nowMs = Date.now()): LimitReading {
  const valid = rs.filter(r => typeof r.seven_day_pct === 'number' && typeof r.seven_day_resets_at === 'number');
  if (!valid.length) return { pct: null, at: null, machine: null, resetsAt: null, source: 'none', readings: 0 };
  const reset = Math.max(...valid.map(r => r.seven_day_resets_at!));
  // the reset has passed = a new week without a reading; % unknown (routines are not blocked by an old value)
  if (reset * 1000 <= nowMs) return { pct: null, at: null, machine: null, resetsAt: new Date(reset * 1000).toISOString(), source: 'none', readings: valid.length };
  const best = pickBestReading(valid.filter(r => r.seven_day_resets_at === reset));
  return { pct: best.seven_day_pct, at: best.ts, machine: best.machine ?? null, resetsAt: new Date(reset * 1000).toISOString(), source: 'statusline', readings: valid.length };
}

/** The 0.9 summary of one reconciled limit (routine policies, notifications, GET /api/limits). */
export function summaryOf(l: ReconciledLimit | null, limitId = DEFAULT_LIMIT_ID): LimitReading {
  if (!l) return { pct: null, at: null, machine: null, resetsAt: null, source: 'none', readings: 0, limitId, label: null };
  if (l.usedPct === null || !l.value) return { pct: null, at: null, machine: null, resetsAt: l.resetsAt, source: 'none', readings: 0, limitId, label: displayLabel(l) };
  return { pct: l.usedPct, at: l.value.at, machine: l.value.source.machine, resetsAt: l.resetsAt, source: l.value.source.kind, readings: l.readings, limitId, label: displayLabel(l), stale: l.stale };
}

// ---------- probe scheduler ----------

export type ProbeWhy = 'schedule' | 'demand' | 'routine' | 'force';
export interface ProbeRun { provider: string; machine: string; status: string; error: string | null; readings: PlanReading[]; lastOkAt: string | null; at: string }
export interface ProbeStatus {
  provider: string;
  machine: string | null;
  enabled: boolean;
  running: boolean;
  status: string | null;
  error: string | null;
  lastRunAt: string | null;
  lastOkAt: string | null;
  /** earliest next start (minimum interval / backoff after "unavailable") */
  nextAllowedAt: string | null;
  why: ProbeWhy | null;
}
export interface SchedulerOpts { minIntervalMs: number; everyMs: number; staleMs: number; unavailableBackoffMs: number }
export const SCHEDULER_DEFAULTS: SchedulerOpts = { minIntervalMs: 120e3, everyMs: 15 * 60e3, staleMs: 5 * 60e3, unavailableBackoffMs: 60 * 60e3 };

interface SchedState { running: Promise<ProbeRun> | null; lastStart: number; status: string | null; error: string | null; lastRunAt: string | null; lastOkAt: string | null; why: ProbeWhy | null }

/**
 * Probe guards, independent of where probes run: one probe per provider at a time (a second request joins the running
 * one), at least minIntervalMs between starts, and after "unavailable" (tool not installed / not logged in) a backoff
 * for scheduled and on-demand probes. `due()` says whether a provider needs a probe for a given staleness.
 */
export class ProbeScheduler {
  private st = new Map<string, SchedState>();
  constructor(private runFn: (provider: string, why: ProbeWhy) => Promise<ProbeRun>, private now: () => number = Date.now, public opts: SchedulerOpts = SCHEDULER_DEFAULTS) {}

  private s(p: string): SchedState {
    let x = this.st.get(p);
    if (!x) { x = { running: null, lastStart: 0, status: null, error: null, lastRunAt: null, lastOkAt: null, why: null }; this.st.set(p, x); }
    return x;
  }

  /** Restores the last outcome (from the database) so a restart does not probe at once. */
  restore(p: string, v: { lastRunAt?: string | null; lastOkAt?: string | null; status?: string | null; error?: string | null }) {
    const x = this.s(p);
    x.lastRunAt = v.lastRunAt ?? null; x.lastOkAt = v.lastOkAt ?? null; x.status = v.status ?? null; x.error = v.error ?? null;
    x.lastStart = v.lastRunAt ? Date.parse(v.lastRunAt) || 0 : 0;
  }

  running(p: string) { return !!this.s(p).running; }

  nextAllowedAt(p: string, why: ProbeWhy = 'demand'): number {
    const x = this.s(p);
    let t = x.lastStart + this.opts.minIntervalMs;
    if (why !== 'force' && x.status === 'unavailable') t = Math.max(t, x.lastStart + this.opts.unavailableBackoffMs);
    return t;
  }

  /** Whether a provider whose oldest probe-able limit is `stalenessMs` old needs a probe for this reason. */
  due(p: string, stalenessMs: number, why: ProbeWhy): boolean {
    if (this.running(p) || this.now() < this.nextAllowedAt(p, why)) return false;
    if (why === 'force') return true;
    if (why === 'schedule') return stalenessMs >= this.opts.everyMs && this.now() - this.s(p).lastStart >= this.opts.everyMs;
    return stalenessMs >= this.opts.staleMs;
  }

  /** Starts a probe (or joins the running one). null + reason when the guards refuse. */
  request(p: string, why: ProbeWhy): { promise: Promise<ProbeRun> | null; started: boolean; reason: string | null } {
    const x = this.s(p);
    if (x.running) return { promise: x.running, started: false, reason: null };
    const next = this.nextAllowedAt(p, why);
    if (this.now() < next) return { promise: null, started: false, reason: `next ${p} probe allowed at ${new Date(next).toISOString()}${x.status === 'unavailable' && why !== 'force' ? ` (last: unavailable - ${x.error || ''})` : ''}` };
    x.lastStart = this.now();
    x.why = why;
    x.running = this.runFn(p, why).then(r => {
      x.status = r.status; x.error = r.error; x.lastRunAt = r.at; if (r.lastOkAt) x.lastOkAt = r.lastOkAt; if (r.status === 'ok') x.lastOkAt = r.at;
      return r;
    }, e => {
      x.status = 'error'; x.error = String(e?.message || e); x.lastRunAt = new Date(this.now()).toISOString();
      return { provider: p, machine: '', status: 'error', error: x.error, readings: [], lastOkAt: x.lastOkAt, at: x.lastRunAt } as ProbeRun;
    }).finally(() => { x.running = null; });
    return { promise: x.running, started: true, reason: null };
  }

  view(p: string, machine: string | null): ProbeStatus {
    const x = this.s(p);
    const next = this.nextAllowedAt(p);
    return { provider: p, machine, enabled: !!machine, running: !!x.running, status: x.status, error: x.error, lastRunAt: x.lastRunAt, lastOkAt: x.lastOkAt, nextAllowedAt: x.lastStart ? new Date(next).toISOString() : null, why: x.why };
  }
}

// ---------- service ----------

const LIMITS_PROTOCOL = 5;
const dedupe = (rs: PlanReading[]) => {
  const seen = new Set<string>();
  return rs.filter(r => { const k = `${r.provider}|${r.limitId}|${r.source.kind}|${r.source.machine}|${r.at}|${r.usedPct}|${r.resetsAt}`; if (seen.has(k)) return false; seen.add(k); return true; });
};

export class LimitsService {
  /** per machine: readings of its last successful poll (kept while it is offline) */
  private byMachine = new Map<string, PlanReading[]>();
  /** per provider: readings of the last successful probe (also arrive through the probe machine's limits.readings) */
  private byProbe = new Map<string, PlanReading[]>();
  private pollErrors = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private lastPoll = 0;
  private polling: Promise<LimitReading> | null = null;
  scheduler: ProbeScheduler;
  /** 0.24.0: account profiles' probes (key "<provider>@<machine>/<profile>"), learnt from the agents' probe states */
  private profileProbes = new Map<string, { provider: string; machine: string; profile: string }>();
  onChange: ((r: LimitReading) => void) | null = null;
  log: (m: string) => void = () => {};

  constructor(private db: Db, private hub: Hub, private pollMs = 60e3, private cfg: Pick<ServerConfig, 'limits' | 'machines'> | null = null, now: () => number = Date.now) {
    this.scheduler = new ProbeScheduler((p, why) => this.runProbe(p, why), now, { ...SCHEDULER_DEFAULTS, ...(cfg?.limits?.probeEveryMin ? { everyMs: cfg.limits.probeEveryMin * 60e3 } : {}) });
    const saved = this.db.kvGet<{ machines?: Record<string, PlanReading[]>; probes?: Record<string, PlanReading[]>; status?: Record<string, any> }>('limits:readings');
    for (const [m, rs] of Object.entries(saved?.machines || {})) this.byMachine.set(m, (rs || []).filter(validReading));
    for (const [p, rs] of Object.entries(saved?.probes || {})) this.byProbe.set(p, (rs || []).filter(validReading));
    for (const [p, s] of Object.entries(saved?.status || {})) this.scheduler.restore(p, s || {});
  }

  start() {
    const tick = () => this.poll().then(() => this.scheduleProbes('schedule')).catch(e => this.log(`limits: ${e.message}`));
    this.timer = setInterval(tick, this.pollMs);
    this.timer.unref?.();
    setTimeout(tick, 2000).unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); }

  /** Machine that runs the probes of a provider: server.json limits.probeMachines[provider] / limits.probeMachine, default the hub. null = disabled. */
  probeMachine(provider: string): string | null {
    const l = this.cfg?.limits;
    if (l?.probes === false) return null;
    if (l?.probeMachines && provider in l.probeMachines) return l.probeMachines[provider] || null;
    if (l && 'probeMachine' in l) return l.probeMachine || null;
    const names = [...this.hub.machines.keys()];
    const local = localMachineName();
    return names.includes(local) ? local : names[0] ?? null;
  }

  async poll(): Promise<LimitReading> {
    if (this.polling) return this.polling;
    this.polling = (async () => {
      await Promise.all([...this.hub.machines.values()].map(async m => {
        if (m.conn.status !== 'online') return;
        const name = m.def.name;
        try {
          if (Number(m.conn.info?.protocol) >= LIMITS_PROTOCOL) {
            const r = await m.conn.call('limits.readings', {}, 20000);
            this.byMachine.set(name, (r.readings || []).filter(validReading).map((x: PlanReading) => ({ ...x, source: { ...x.source, machine: name } })));
            // probe outcomes the probe machine knows that this server has not seen (a restart, a probe from elsewhere)
            // 0.24.0: a profile's probe runs on the profile's machine (keys "<provider>@<profile>" in the agent)
            for (const k of Object.keys(r.probes || {})) {
              const mm = /^([a-z]+)@([a-z0-9][a-z0-9-]{0,31})$/.exec(k);
              if (!mm || !PROVIDERS.includes(mm[1]) || mm[1] === 'openai') continue; // Codex limits come with the app-server readings
              const key = `${mm[1]}@${name}/${mm[2]}`;
              this.profileProbes.set(key, { provider: mm[1], machine: name, profile: mm[2] });
              const ps = r.probes[k];
              if (ps?.lastRunAt && !this.scheduler.running(key)) { const v = this.scheduler.view(key, name); if (!v.lastRunAt || ps.lastRunAt > v.lastRunAt) this.scheduler.restore(key, ps); }
            }
            for (const key of [...this.profileProbes.keys()]) if (this.profileProbes.get(key)!.machine === name && !r.probes?.[`${this.profileProbes.get(key)!.provider}@${this.profileProbes.get(key)!.profile}`]) this.profileProbes.delete(key);
            for (const p of PROVIDERS) {
              const ps = r.probes?.[p];
              if (!ps?.lastRunAt || this.probeMachine(p) !== name || this.scheduler.running(p)) continue;
              const v = this.scheduler.view(p, name);
              if (!v.lastRunAt || ps.lastRunAt > v.lastRunAt) this.scheduler.restore(p, ps);
            }
          } else {
            const r = await m.conn.call('limits.latest', { n: 200 }, 15000);
            this.byMachine.set(name, compactReadings((r.readings || []).flatMap((x: any) => statuslineReadings(x, name))));
          }
          this.pollErrors.delete(name);
        } catch (e: any) { this.pollErrors.set(name, String(e?.message || e)); /* agent older than 0.5.0 or offline */ }
      }));
      this.lastPoll = Date.now();
      this.save();
      const cur = this.current();
      this.onChange?.(cur);
      return cur;
    })().finally(() => { this.polling = null; });
    return this.polling;
  }

  private save() {
    const status: Record<string, any> = {};
    for (const p of PROVIDERS) { const v = this.scheduler.view(p, null); status[p] = { lastRunAt: v.lastRunAt, lastOkAt: v.lastOkAt, status: v.status, error: v.error }; }
    try { this.db.kvSet('limits:readings', { machines: Object.fromEntries(this.byMachine), probes: Object.fromEntries(this.byProbe), status }); } catch {}
  }

  polledAt(): number { return this.lastPoll; }
  readings(): PlanReading[] { return dedupe([...[...this.byMachine.values()].flat(), ...[...this.byProbe.values()].flat()]); }
  all(nowMs = Date.now()): ReconciledLimit[] { return reconcile(this.readings(), nowMs); }

  /** How old the oldest probe-able limit of a provider is (Infinity: never probed successfully or a limit has no current reading). */
  staleness(provider: string, nowMs = Date.now(), all = this.all(nowMs)): number {
    let ids = new Set((this.byProbe.get(provider) || []).map(r => r.limitId));
    // after a restart without saved probe results: the probe readings the probe machine still reports
    if (!ids.size) ids = new Set([...this.byMachine.values()].flat().filter(r => r.provider === provider && (r.source.kind === 'probe' || (provider === 'openai' && r.source.kind === 'codex-appserver'))).map(r => r.limitId));
    if (!ids.size) return Infinity;
    let worst = 0;
    for (const id of ids) {
      const l = all.find(x => x.provider === provider && x.limitId === id && !isProfileAccount(x.account)); // 0.24.3: the machine's own account
      const age = l?.fresh ? nowMs - Date.parse(l.fresh.at) : Infinity;
      worst = Math.max(worst, age);
    }
    return worst;
  }

  /** Starts the probes the providers need for this reason (not awaited); returns the providers probing now. */
  scheduleProbes(why: ProbeWhy): string[] {
    const started: string[] = [];
    const all = this.all();
    for (const p of PROVIDERS) {
      if (!this.probeMachine(p)) continue;
      if (this.scheduler.running(p)) { started.push(p); continue; }
      if (!this.scheduler.due(p, this.staleness(p, Date.now(), all), why)) continue;
      const r = this.scheduler.request(p, why);
      if (r.promise) { r.promise.catch(() => {}); started.push(p); }
    }
    // 0.24.0: account profiles - stale = no good probe for the scheduler's interval
    for (const [key] of this.profileProbes) {
      if (this.scheduler.running(key)) { started.push(key); continue; }
      const ok = this.scheduler.view(key, null).lastOkAt;
      if (!this.scheduler.due(key, ok ? Date.now() - Date.parse(ok) : Infinity, why)) continue;
      const r = this.scheduler.request(key, why);
      if (r.promise) { r.promise.catch(() => {}); started.push(key); }
    }
    return started;
  }

  /** Runs (or joins) a probe now and waits for it; refusals come back as a status without readings. */
  async probe(provider: string, why: ProbeWhy = 'force'): Promise<{ started: boolean; reason: string | null; run: ProbeRun | null; status: ProbeStatus }> {
    if (!this.probeMachine(provider)) return { started: false, reason: `no probe machine for ${provider} (server.json limits)`, run: null, status: this.scheduler.view(provider, null) };
    const r = this.scheduler.request(provider, why);
    const run = r.promise ? await r.promise : null;
    return { started: r.started, reason: r.reason, run, status: this.scheduler.view(provider, this.probeMachine(provider)) };
  }

  private async runProbe(provider: string, why: ProbeWhy): Promise<ProbeRun> {
    const pp = this.profileProbes.get(provider);
    if (pp) return this.runProfileProbe(provider, pp, why);
    const name = this.probeMachine(provider);
    const at = () => new Date().toISOString();
    const m = name ? this.hub.machines.get(name) : undefined;
    if (!m) return { provider, machine: name || '', status: 'unavailable', error: `probe machine ${name} is not configured`, readings: [], lastOkAt: null, at: at() };
    if (m.conn.status !== 'online') return { provider, machine: name!, status: 'error', error: `${name} is offline`, readings: [], lastOkAt: null, at: at() };
    if (!(Number(m.conn.info?.protocol) >= LIMITS_PROTOCOL)) return { provider, machine: name!, status: 'unavailable', error: `agent ${m.conn.info?.agentVersion || '(unknown version)'} on ${name} does not run limit probes - upgrade it to 0.13.0 or newer`, readings: [], lastOkAt: null, at: at() };
    this.log(`limits: ${provider} probe on ${name} (${why})`);
    const r = await m.conn.call('limits.probe', { provider }, 75e3);
    const readings = (r.readings || []).filter(validReading).map((x: PlanReading) => ({ ...x, source: { ...x.source, machine: name! } }));
    if (r.status === 'ok' || readings.length) this.byProbe.set(provider, readings);
    this.save();
    if (r.status !== 'ok') this.log(`limits: ${provider} probe on ${name}: ${r.status} ${r.error || ''}`);
    return { provider, machine: name!, status: r.status, error: r.error ?? null, readings, lastOkAt: r.lastOkAt ?? null, at: r.lastRunAt || at() };
  }

  /** 0.24.0: an account profile's probe on its own machine; its readings come back through that machine's poll. */
  private async runProfileProbe(key: string, pp: { provider: string; machine: string; profile: string }, why: ProbeWhy): Promise<ProbeRun> {
    const at = () => new Date().toISOString();
    const m = this.hub.machines.get(pp.machine);
    if (!m || m.conn.status !== 'online') return { provider: key, machine: pp.machine, status: 'error', error: `${pp.machine} is offline`, readings: [], lastOkAt: null, at: at() };
    this.log(`limits: ${pp.provider} probe of profile ${pp.profile} on ${pp.machine} (${why})`);
    const r = await m.conn.call('limits.probe', { provider: pp.provider, profile: pp.profile }, 75e3);
    const readings = (r.readings || []).filter(validReading).map((x: PlanReading) => ({ ...x, source: { ...x.source, machine: pp.machine } }));
    if (r.status === 'ok' || readings.length) this.byProbe.set(key, readings);
    this.save();
    return { provider: key, machine: pp.machine, status: r.status, error: r.error ?? null, readings, lastOkAt: r.lastOkAt ?? null, at: r.lastRunAt || at() };
  }

  /** All limits grouped by provider with each provider's probe status (GET /api/limits/all). */
  view(nowMs = Date.now(), probing: string[] = []) {
    const all = this.all(nowMs);
    const provs = [...new Set([...PROVIDERS, ...all.map(l => l.provider)])];
    return {
      at: new Date(nowMs).toISOString(),
      providers: provs.map(p => ({
        provider: p, label: PROVIDER_META[p]?.label || p, tool: PROVIDER_META[p]?.tool || null,
        limits: all.filter(l => l.provider === p),
        probe: this.scheduler.view(p, this.probeMachine(p)),
      })),
      probing: [...new Set([...probing, ...PROVIDERS.filter(p => this.scheduler.running(p))])],
      machines: [...this.hub.machines.values()].map(m => ({ machine: m.def.name, online: m.conn.status === 'online', protocol: m.conn.info?.protocol ?? null, readings: this.byMachine.get(m.def.name)?.length ?? 0, error: this.pollErrors.get(m.def.name) ?? null })),
      polledAt: this.lastPoll ? new Date(this.lastPoll).toISOString() : null,
      defaultLimitId: DEFAULT_LIMIT_ID,
    };
  }

  override(): { pct: number; until: string } | null {
    const o = this.db.kvGet<{ pct: number; until: string }>('limits:override');
    if (!o || Date.parse(o.until) <= Date.now()) return null;
    return o;
  }

  setOverride(pct: number | null, minutes = 10) {
    if (pct === null) { this.db.kvSet('limits:override', null); return null; }
    const until = new Date(Date.now() + Math.max(1, Math.min(minutes, 240)) * 60e3).toISOString();
    this.db.kvSet('limits:override', { pct, until });
    return { pct, until };
  }

  /** Current value of one limit (default the Anthropic weekly limit); the test override applies to the default limit only. */
  current(limitId = DEFAULT_LIMIT_ID): LimitReading {
    // 0.24.3: routine policies and notifications mean the machine's own account, never an account profile's
    const base = summaryOf(this.all().find(l => l.limitId === limitId && !isProfileAccount(l.account)) || null, limitId);
    const o = limitId === DEFAULT_LIMIT_ID ? this.override() : null;
    if (o) return { ...base, pct: o.pct, source: 'override', overrideUntil: o.until };
    return base;
  }

  /**
   * Fresh value before a routine decision: a poll at most every 20 s, and a probe (awaited, bounded by the probe
   * timeout) when the limit's provider has a probe machine and its probe-able limits are older than 5 minutes.
   */
  async fresh(limitId = DEFAULT_LIMIT_ID): Promise<LimitReading> {
    if (Date.now() - this.lastPoll > 20e3) { try { await this.poll(); } catch {} }
    const provider = limitId.split(':')[0];
    if (this.probeMachine(provider) && this.scheduler.due(provider, this.staleness(provider), 'routine')) {
      const r = this.scheduler.request(provider, 'routine');
      if (r.promise) { try { await r.promise; } catch {} }
    }
    return this.current(limitId);
  }
}
