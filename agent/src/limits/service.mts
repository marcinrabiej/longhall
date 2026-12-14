// Plan limits on a machine (0.13.0): `limits.readings` (everything this machine knows, cheap: the statusline log tail,
// Codex rollouts and the cached app-server reading, the last good probe results) and `limits.probe {provider}` (runs
// one probe now: Claude Code `/usage`, agy `/usage`, or a live Codex account read). The server picks ONE machine per
// provider for probes; the guards here (one probe per provider at a time, at least 2 minutes between starts, a hard
// timeout, cleanup of leftover `lh-probe-*` sessions) hold even when several servers call the same agent.
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { LimitReading, compactReadings, markRepeats, statuslineReadings, validReading, PROVIDERS } from './model.mjs';
import { TmuxFn, Tty, ProbeEnv, ProbeOutcome, ProbeError, PROBE_PREFIX, openTmuxTty, cleanupProbeSessions } from './tui.mjs';
import { probeClaude } from './claude.mjs';
import { profileEnv, profileAgyArgs, ensureProfile, DEFAULT_PROFILE } from '../profiles.mjs';
import { profileAccount } from './model.mjs';
import { probeAntigravity } from './antigravity.mjs';

export type ProbeStatusName = 'ok' | 'error' | 'unavailable' | 'busy' | 'too-soon' | 'disabled';
export interface ProbeState {
  provider: string;
  machine: string;
  status: ProbeStatusName | null;
  error: string | null;
  lastRunAt: string | null;
  lastOkAt: string | null;
  durationMs: number | null;
  /** last good readings (kept when a later probe fails) */
  readings: LimitReading[];
  account: string | null;
  plan: string | null;
}
export interface ProbeResult extends ProbeState { ran: boolean; nextAllowedAt: string | null }

export interface LimitsAgentDeps {
  machine: string;
  stateDir: string;
  tmux: TmuxFn;
  claudePath: string;
  /** agy binary or null when not installed */
  agyPath: () => string | null;
  /** Codex: cached readings (app-server + rollouts) and a live account read (the "probe" for OpenAI) */
  codex: { readings(): LimitReading[]; probe(profile?: string | null): Promise<{ readings: LimitReading[]; error: string | null; installed: boolean }> };
  /** 0.24.0: ids of the machine's account profiles other than the default one (their probes run separately) */
  profiles?: () => string[];
  tz: string;
  log?: (m: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** probe drivers (tests replace them) */
  drivers?: Partial<Record<'anthropic' | 'google', (tty: Tty, env: ProbeEnv, machine: string) => Promise<ProbeOutcome>>>;
  /** opens the probe terminal (tests replace it) */
  openTty?: (name: string, cwd: string, argv: string[], cols: number, rows: number) => Promise<Tty>;
  minIntervalMs?: number;
  timeoutMs?: number;
}

const RAW_MAX = 16 * 1024;
/**
 * 0.24.4: the Claude probe runs without the user's statusline. The user-level one (an Armory copy, possibly older than
 * 0.24.0) appended the probe session's limits to rate-limits.jsonl without the profile, so a profile's week was read as
 * the owner's (owner's 98% shown as 0% with the profile's reset). The probe's own /usage reading is all it records.
 */
export const PROBE_SETTINGS = JSON.stringify({ statusLine: { type: 'command', command: 'true' } });
const STATUSLINE_DAYS = 8;

export class LimitsAgent {
  private running = new Map<string, Promise<ProbeResult>>();
  private lastStart = new Map<string, number>();
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  readonly minIntervalMs: number;
  readonly timeoutMs: number;

  constructor(private d: LimitsAgentDeps) {
    this.now = d.now || Date.now;
    this.sleep = d.sleep || (ms => new Promise(r => setTimeout(r, ms)));
    this.minIntervalMs = d.minIntervalMs ?? 120e3;
    this.timeoutMs = d.timeoutMs ?? 45e3;
  }

  dir() { return join(this.d.stateDir, 'limits'); }
  probeDir(tool: string) { return join(this.d.stateDir, 'probe', tool); }
  private statePath(p: string) { return join(this.dir(), `probe-${p}.json`); }
  failedPath(p: string) { return join(this.dir(), `probe-${p}-failed.txt`); }

  loadState(provider: string): ProbeState {
    try {
      const s = JSON.parse(readFileSync(this.statePath(provider), 'utf8'));
      return { ...emptyState(provider, this.d.machine), ...s, readings: (s.readings || []).filter(validReading) };
    } catch { return emptyState(provider, this.d.machine); }
  }
  private saveState(s: ProbeState) {
    mkdirSync(this.dir(), { recursive: true, mode: 0o700 });
    const p = this.statePath(s.provider);
    writeFileSync(p + '.tmp', JSON.stringify(s, null, 2), { mode: 0o600 });
    renameSync(p + '.tmp', p);
  }

  /** Everything this machine knows about plan limits right now (no probe is started). */
  readings(p: { days?: number } = {}) {
    const sinceMs = this.now() - Math.max(1, Math.min(Number(p.days) || STATUSLINE_DAYS, 30)) * 86400e3;
    const all: LimitReading[] = markRepeats(this.statuslineReadings(sinceMs));
    try { all.push(...this.d.codex.readings().filter(r => Date.parse(r.at) >= sinceMs)); } catch (e: any) { this.d.log?.(`limits: codex readings: ${e.message}`); }
    const probes: Record<string, ProbeState & { running: boolean }> = {};
    for (const prov of PROVIDERS) {
      // 0.24.0: and every account profile's probe (key "<provider>@<profile>")
      for (const key of [prov, ...(this.d.profiles?.() || []).map(id => probeKey(prov, id))]) {
        const st = this.loadState(key);
        all.push(...st.readings);
        probes[key] = { ...st, readings: [], running: this.running.has(key) } as any;
      }
    }
    return { machine: this.d.machine, at: new Date(this.now()).toISOString(), readings: compactReadings(all.filter(validReading)), probes };
  }

  /** Statusline readings from the tail of rate-limits.jsonl (newer than sinceMs). */
  statuslineReadings(sinceMs: number): LimitReading[] {
    const f = join(this.d.stateDir, 'rate-limits.jsonl');
    let text = '';
    try {
      const size = statSync(f).size;
      const buf = readFileSync(f);
      text = buf.subarray(Math.max(0, size - 256 * 1024)).toString('utf8');
    } catch { return []; }
    const out: LimitReading[] = [];
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      let rec: any;
      try { rec = JSON.parse(l); } catch { continue; }
      if (typeof rec.ts !== 'string' || Date.parse(rec.ts) < sinceMs) continue;
      out.push(...statuslineReadings(rec, this.d.machine));
    }
    return out;
  }

  /** Kills leftover probe sessions (older than 2 minutes); only `lh-probe-*`. */
  async cleanup(): Promise<string[]> {
    const killed = await cleanupProbeSessions(this.d.tmux, this.now());
    if (killed.length) this.d.log?.(`limits: killed leftover probe sessions ${killed.join(', ')}`);
    return killed;
  }

  /**
   * One probe of `provider` now, unless one is running (returns that one's result: never two at once) or the last
   * one started less than minIntervalMs ago (status too-soon with the last good readings).
   */
  probe(provider: string, profile?: string | null): Promise<ProbeResult> {
    if (!PROVIDERS.includes(provider)) return Promise.resolve({ ...emptyState(provider, this.d.machine), status: 'unavailable', error: `unknown provider ${provider}`, ran: false, nextAllowedAt: null });
    const pf = profile && profile !== DEFAULT_PROFILE ? profile : null;
    if (pf && !(this.d.profiles?.() || []).includes(pf)) return Promise.resolve({ ...emptyState(provider, this.d.machine), status: 'unavailable', error: `no account profile ${pf}`, ran: false, nextAllowedAt: null });
    const key = probeKey(provider, pf);
    const cur = this.running.get(key);
    if (cur) return cur.then(r => ({ ...r, ran: false }));
    const last = this.lastStart.get(key) ?? 0;
    if (this.now() - last < this.minIntervalMs) {
      const st = this.loadState(key);
      return Promise.resolve({ ...st, status: 'too-soon', error: `the last ${provider} probe started ${Math.round((this.now() - last) / 1000)} s ago (minimum interval ${Math.round(this.minIntervalMs / 1000)} s)`, ran: false, nextAllowedAt: new Date(last + this.minIntervalMs).toISOString() });
    }
    this.lastStart.set(key, this.now());
    const p = this.runProbe(provider, pf).finally(() => this.running.delete(key));
    this.running.set(key, p);
    return p;
  }

  private async runProbe(provider: string, profile: string | null = null): Promise<ProbeResult> {
    const t0 = this.now();
    const key = probeKey(provider, profile);
    const prev = this.loadState(key);
    let out: ProbeOutcome;
    try {
      out = provider === 'openai' ? await this.probeCodex(profile) : await this.probeTui(provider as 'anthropic' | 'google', profile);
      // 0.24.0: a profile's limits are its own account's: kept apart as "profile:<id>" (the probe's e-mail stays in `account` of the state)
      if (profile) out = { ...out, readings: out.readings.map(x => ({ ...x, account: profileAccount(profile) })) };
    } catch (e: any) {
      out = e instanceof ProbeError ? { status: e.status, readings: [], error: e.message, raw: e.raw } : { status: 'error', readings: [], error: String(e?.message || e) };
    }
    const at = new Date(this.now()).toISOString();
    const st: ProbeState = {
      ...prev, provider: key, machine: this.d.machine, status: out.status, error: out.status === 'ok' ? null : (out.error || 'failed'), lastRunAt: at, durationMs: this.now() - t0,
      ...(out.status === 'ok' ? { lastOkAt: at, readings: out.readings, account: out.account ?? prev.account ?? null, plan: out.plan ?? prev.plan ?? null } : {}),
    };
    try { this.saveState(st); } catch (e: any) { this.d.log?.(`limits: cannot save probe state: ${e.message}`); }
    if (out.status !== 'ok' && out.raw) {
      // last failed screen for debugging (truncated; TUI usage screens carry no secrets)
      try { mkdirSync(this.dir(), { recursive: true, mode: 0o700 }); writeFileSync(this.failedPath(key), `${at} ${provider} probe failed: ${st.error}\n\n${String(out.raw).slice(0, RAW_MAX)}\n`, { mode: 0o600 }); } catch {}
    }
    if (out.status !== 'ok') this.d.log?.(`limits: ${provider} probe ${out.status}: ${st.error}`);
    return { ...st, ran: true, nextAllowedAt: new Date(t0 + this.minIntervalMs).toISOString() };
  }

  private async withTimeout<T>(p: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | null = null;
    const t = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new ProbeError(`probe timed out after ${Math.round(this.timeoutMs / 1000)} s`)), this.timeoutMs + 5000); });
    try { return await Promise.race([p, t]); } finally { if (timer) clearTimeout(timer); }
  }

  private async probeCodex(profile: string | null = null): Promise<ProbeOutcome> {
    const r = await this.d.codex.probe(profile);
    if (!r.installed) return { status: 'unavailable', readings: [], error: r.error || 'codex not installed' };
    // a Codex that is not logged in on this machine is "unavailable" (backoff), not an error retried every 15 minutes
    if (!r.readings.length) return { status: /not logged in|log ?in|auth|401|unauthori[sz]ed/i.test(r.error || '') ? 'unavailable' : 'error', readings: [], error: r.error || 'no rate limits in the account read' };
    return { status: 'ok', readings: r.readings };
  }

  private async probeTui(provider: 'anthropic' | 'google', profile: string | null = null): Promise<ProbeOutcome> {
    const tool = provider === 'anthropic' ? 'claude' : 'antigravity';
    let argv: string[];
    if (provider === 'anthropic') {
      if (this.d.claudePath.startsWith('/') && !existsSync(this.d.claudePath)) return { status: 'unavailable', readings: [], error: `claude not found (${this.d.claudePath})` };
      argv = ['env', '-u', 'CLAUDE_CODE_OAUTH_TOKEN', '-u', 'CLAUDE_CONFIG_DIR', ...Object.entries(profileEnv(profile, 'claude')).map(([k, v]) => `${k}=${v}`), this.d.claudePath, '--model', 'haiku', '--settings', PROBE_SETTINGS];
    } else {
      const agy = this.d.agyPath();
      if (!agy) return { status: 'unavailable', readings: [], error: 'agy (Antigravity CLI) is not installed on this machine' };
      const env = Object.entries(profileEnv(profile, 'antigravity')).map(([k, v]) => `${k}=${v}`);
      argv = [...(env.length ? ['env', ...env] : []), agy, ...profileAgyArgs(profile)];
    }
    const dir = this.probeDir(tool);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    await this.cleanup();
    if (profile) ensureProfile(profile);
    const name = `${PROBE_PREFIX}${provider === 'anthropic' ? 'claude' : 'agy'}-${profile ? `${profile}-` : ''}${Math.floor(this.now() / 1000)}-${process.pid}`;
    const open = this.d.openTty || ((n, c, a, w, h) => openTmuxTty(this.d.tmux, n, c, a, w, h));
    const tty = await open(name, dir, argv, 160, provider === 'anthropic' ? 150 : 80);
    const env: ProbeEnv = { now: this.now, sleep: this.sleep, tz: this.d.tz, deadline: this.now() + this.timeoutMs, log: this.d.log };
    const driver = this.d.drivers?.[provider] || (provider === 'anthropic' ? probeClaude : probeAntigravity);
    // hard timeout: the session is killed even when a driver step hangs (its later tmux calls then fail and are ignored)
    const run = driver(tty, env, this.d.machine);
    run.catch(() => {});
    try { return await this.withTimeout(run); } finally { await tty.kill(); }
  }
}

function emptyState(provider: string, machine: string): ProbeState {
  return { provider, machine, status: null, error: null, lastRunAt: null, lastOkAt: null, durationMs: null, readings: [], account: null, plan: null };
}

/** 0.24.0: probe state key of a provider for an account profile (the provider alone for the default profile). */
export const probeKey = (provider: string, profile?: string | null) => (profile && profile !== DEFAULT_PROFILE ? `${provider}@${profile}` : provider);
