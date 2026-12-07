import { providerCost } from './provider-cost.mjs';
// Codex on the hub (0.11.0): the Codex weekly limit meter (live account reads through each machine's agent, with the
// newest rollout reading as a fallback), per-thread Codex token usage for the usage page and per-session usage.
// Codex tokens are never converted into Claude limit units: Codex has its own ChatGPT plan limit.
import type { Db } from './db.mjs';
import { Hub, toolsAvailable } from './hub.mjs';

/** A live reading older than this is shown as stale (the agent refreshes at most every 5 minutes on its own). */
export const STALE_MS = 15 * 60e3;

export interface LimitWindow { usedPercent: number; windowMinutes: number | null; resetsAt: string | null }
export interface CodexMeter {
  key: string;
  label: string;
  limitId: string | null;
  planType: string | null;
  primary: LimitWindow | null;
  secondary: LimitWindow | null;
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
  reached: string | null;
  source: 'live' | 'rollout';
  asOf: string;
  ageSec: number;
  stale: boolean;
  machines: string[];
  note: string | null;
}

/** Meters from per-machine readings: one per account (live reads, newest wins); rollout readings only as a fallback. */
export function buildMeters(rows: { machine: string; live: any | null; rollout: any | null }[], nowMs = Date.now()): CodexMeter[] {
  const byAccount = new Map<string, { reading: any; at: string; machines: string[] }>();
  for (const r of rows) {
    if (!r.live?.reading) continue;
    const k = r.live.accountKey || `machine:${r.machine}`;
    const cur = byAccount.get(k);
    if (!cur) byAccount.set(k, { reading: r.live.reading, at: r.live.at, machines: [r.machine] });
    else { cur.machines.push(r.machine); if (r.live.at > cur.at) { cur.reading = r.live.reading; cur.at = r.live.at; } }
  }
  const mk = (key: string, reading: any, at: string, source: 'live' | 'rollout', machines: string[], note: string | null): CodexMeter => {
    const age = Math.max(0, nowMs - Date.parse(at));
    return {
      key, label: `Codex weekly limit${reading.planType ? ` (${reading.planType})` : ''}`, limitId: reading.limitId ?? null, planType: reading.planType ?? null,
      primary: reading.primary ?? null, secondary: reading.secondary ?? null, credits: reading.credits ?? null, reached: reading.reached ?? null,
      source, asOf: at, ageSec: Math.round(age / 1000), stale: source === 'rollout' || age > STALE_MS, machines: machines.sort(), note,
    };
  };
  const out: CodexMeter[] = [...byAccount.entries()].map(([k, v]) => mk(k, v.reading, v.at, 'live', v.machines, null));
  const liveMachines = new Set(out.flatMap(m => m.machines));
  // machines without a live read: their newest rollout reading, only when no live meter exists at all (it may be the same account)
  if (!out.length) {
    const best = rows.filter(r => r.rollout?.reading && !liveMachines.has(r.machine)).sort((a, b) => (b.rollout.at || '').localeCompare(a.rollout.at || ''))[0];
    if (best) out.push(mk(`rollout:${best.machine}`, best.rollout.reading, best.rollout.at, 'rollout', [best.machine], 'from the newest Codex rollout on this machine (token_count) - the live account read was not available; the value may be old'));
  }
  return out;
}

export class CodexService {
  private cache: { at: number; data: any } | null = null;
  private pending: Promise<any> | null = null;
  private usageCache = new Map<number, { at: number; data: any }>();

  constructor(private hub: Hub, private db: Db, private log: (m: string) => void = () => {}) {
    const saved = this.db.kvGet<{ at: number; data: any }>('codex-limits');
    if (saved?.data) this.cache = saved;
  }

  private machines() {
    return [...this.hub.machines.values()].filter(m => m.conn.status === 'online' && toolsAvailable(m.conn.info).available && m.conn.info?.tools?.codex?.installed !== false);
  }

  /** Limit meters (cached; refresh = a live read on every machine now). */
  async limits(refresh = false): Promise<any> {
    if (!refresh && this.cache && Date.now() - this.cache.at < 60e3) return this.view(this.cache);
    if (this.pending) return this.view({ at: Date.now(), data: await this.pending });
    this.pending = (async () => {
      const rows: any[] = [];
      const unsupported: { machine: string; reason: string }[] = [];
      for (const m of this.hub.machines.values()) {
        if (m.conn.status !== 'online') continue;
        const av = toolsAvailable(m.conn.info);
        if (!av.available) unsupported.push({ machine: m.def.name, reason: av.reason! });
      }
      await Promise.all(this.machines().map(async m => {
        try {
          const r = await m.conn.call('codex.limits', { refresh, maxAgeSec: 300 }, 60e3);
          rows.push({ machine: m.def.name, installed: r.installed, live: r.live, rollout: r.rollout, error: r.error || null, at: r.at });
        } catch (e: any) { rows.push({ machine: m.def.name, installed: null, live: null, rollout: null, error: String(e?.message || e) }); }
      }));
      rows.sort((a, b) => a.machine.localeCompare(b.machine));
      const data = { machines: rows.map(r => ({ ...r, live: r.live ? { ...r.live, accountKey: undefined } : null })), raw: rows, unsupported };
      return data;
    })().finally(() => { this.pending = null; });
    const data = await this.pending;
    this.cache = { at: Date.now(), data };
    try { this.db.kvSet('codex-limits', this.cache); } catch {}
    return this.view(this.cache);
  }

  private view(c: { at: number; data: any }) {
    const meters = buildMeters(c.data.raw || [], Date.now());
    return { meters, machines: c.data.machines || [], unsupported: c.data.unsupported || [], at: new Date(c.at).toISOString(), note: 'Codex has its own ChatGPT plan limit; Codex tokens are never counted in Claude limit units.' };
  }

  /** Start of the current Codex limit week (from the newest live meter), for per-session windows. */
  weekStartMs(): number | null {
    const m = this.cache ? buildMeters(this.cache.data.raw || [])[0] : null;
    if (!m?.primary?.resetsAt || !m.primary.windowMinutes) return null;
    return Date.parse(m.primary.resetsAt) - m.primary.windowMinutes * 60e3;
  }

  /** Per-thread Codex tokens of all machines (top threads and sums per machine), cached for 5 minutes. */
  async usage(days = 7, refresh = false) {
    const d = Math.max(1, Math.min(Number(days) || 7, 60));
    const c = this.usageCache.get(d);
    if (!refresh && c && Date.now() - c.at < 5 * 60e3) return { ...c.data, cached: true };
    const machines: any[] = [];
    await Promise.all(this.machines().map(async m => {
      try { const r = await m.conn.call('codex.usage', { days: d }, 120e3); machines.push({ machine: m.def.name, total: r.total, requests: r.requests, threads: (r.threads || []).slice(0, 50).map((t: any) => ({ ...t, machine: m.def.name })) }); }
      catch (e: any) { machines.push({ machine: m.def.name, error: String(e?.message || e), threads: [] }); }
    }));
    machines.sort((a, b) => a.machine.localeCompare(b.machine));
    const threads = machines.flatMap(m => m.threads).sort((a, b) => b.tokens.total - a.tokens.total).slice(0, 50);
    const data = { days: d, machines, threads, at: new Date().toISOString() };
    this.usageCache.set(d, { at: Date.now(), data });
    return data;
  }

  /** Background refresh of the limit meters (every 10 minutes; the agent reads live at most every 5 minutes). */
  warm(onMeters: (meters: CodexMeter[]) => void = () => {}) {
    const run = () => this.limits(false).then(v => onMeters(v.meters), e => this.log(`codex limits: ${e.message}`));
    const t0 = setTimeout(run, 5000); t0.unref?.();
    const t = setInterval(run, 10 * 60e3); t.unref?.();
    return () => { clearTimeout(t0); clearInterval(t); };
  }
}

/** Session panel usage of a Codex thread: tokens only (never LU or % of the Claude limit). */
export function codexSessionUsage(raw: any, weekStartMs: number | null) {
  const c = raw.codex || null;
  return {
    tool: 'codex', sessionId: raw.sessionId, messages: raw.messages ?? 0, first: raw.first ?? null, last: raw.last ?? null, bytes: raw.bytes ?? 0,
    codex: c ? { cost: providerCost(c.costs), total: c.total, requests: c.requests, contextWindow: c.contextWindow, subagents: c.subagents, week: c.window && weekStartMs ? { sinceMs: c.window.sinceMs, start: new Date(c.window.sinceMs).toISOString(), tokens: c.window.tokens, requests: c.window.requests, subagents: c.window.subagents } : null } : null,
    note: 'Codex tokens; Codex has its own ChatGPT plan limit (see the Codex weekly limit meter).',
  };
}
