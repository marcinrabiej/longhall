// 0.26.18 (owner via Jarl, 6.12): plan limits for the sessions themselves, through their team MCP.
// - `limits`: the plan limits of the account a session runs on (its profile: "default" = the machine's own logins, or an
//   account profile such as "work") and the session's own usage. When several of the machine's own accounts report the
//   same limit (Codex on two machines), the one read on the session's machine wins.
// - alerts: a session subscribes to a threshold of one limit (e.g. 30% of the Fable week of profile work); the hub checks
//   every limits poll (about once a minute) and sends that session ONE message when the limit reaches the threshold, then
//   the alert is done. Alerts of a session that ended or disappeared are dropped; /clear moves them to the new id.
import { randomUUID } from 'node:crypto';
import type { Db } from './db.mjs';
import { HttpError } from './hub.mjs';
import { limitsOfAccount } from './limitstop.mjs';
import { displayLabel, type ReconciledLimit } from '../../agent/src/limits/model.mjs';

export interface LimitAlert {
  id: string; machine: string; sessionId: string;
  /** the account: "default" (the machine's own logins) or an account profile id */
  profile: string;
  /** the machine whose readings pick the account when several of the machine's own accounts report the limit */
  accountMachine: string;
  provider: string; limitId: string; label: string; pct: number;
  createdAt: string; tries?: number;
}

const KEY = 'limit-alerts';
export const MAX_ALERTS_PER_SESSION = 20;
const PROFILE_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const profileOf = (p: unknown): string => (typeof p === 'string' && p && p !== 'default' ? p : 'default');

/** The limits of one account (profile), one per provider+limitId: of the machine's own accounts the one read on `machine`. */
export function accountLimits(all: ReconciledLimit[], profile: string, machine: string): ReconciledLimit[] {
  const own = limitsOfAccount(all, profile === 'default' ? null : profile);
  const best = new Map<string, ReconciledLimit>();
  const score = (l: ReconciledLimit) => (l.machines?.includes(machine) ? 2 : 0) + (l.state === 'ok' && l.usedPct != null ? 1 : 0);
  for (const l of own) {
    const k = `${l.provider}|${l.limitId}`;
    const cur = best.get(k);
    if (!cur || score(l) > score(cur) || (score(l) === score(cur) && (l.usedPct ?? -1) > (cur.usedPct ?? -1))) best.set(k, l);
  }
  return [...best.values()].sort((a, b) => a.provider.localeCompare(b.provider) || (a.order ?? 99) - (b.order ?? 99) || a.limitId.localeCompare(b.limitId));
}

/** "Claude · Weekly · Fable", "Codex · 5-hour" - what a session reads in its message. */
export function limitName(l: Pick<ReconciledLimit, 'provider' | 'label' | 'group' | 'models' | 'window'>): string {
  const prov = l.provider === 'anthropic' ? 'Claude' : l.provider === 'openai' ? 'Codex' : l.provider === 'google' ? 'Antigravity' : l.provider;
  const win = l.window.kind === '5h' ? '5-hour' : l.window.kind === 'week' ? 'Weekly' : displayLabel(l as any);
  const model = l.group || (l.models?.length ? l.models.join(', ') : null);
  return `${prov} · ${win}${model ? ` · ${model}` : l.window.kind === 'week' ? ' · all models' : ''}`;
}

/** The compact view a session gets. */
export function limitView(l: ReconciledLimit) {
  return {
    provider: l.provider, limitId: l.limitId, name: limitName(l), account: l.account ?? null,
    usedPct: l.state === 'expired' ? null : l.usedPct, resetsAt: l.resetsAt, state: l.state,
    readAt: l.fresh?.at ?? null, stale: !!l.stale, machines: l.machines || [],
  };
}

/**
 * The limit a subscription names: its limitId (from `limits`), or a short name - "5h", "week" (all models), "codex", or a
 * model ("fable", "opus") for that model's own weekly limit.
 */
export function resolveLimit(spec: string, limits: ReconciledLimit[]): ReconciledLimit | null {
  const s = spec.trim().toLowerCase();
  if (!s) return null;
  const exact = limits.find(l => l.limitId.toLowerCase() === s);
  if (exact) return exact;
  const claude = limits.filter(l => l.provider === 'anthropic');
  const general = (l: ReconciledLimit) => !l.group && !(l.models || []).length;
  if (s === '5h' || s === '5-hour') return claude.find(l => l.window.kind === '5h' && general(l)) || null;
  if (s === 'week' || s === 'weekly') return claude.find(l => l.window.kind === 'week' && general(l)) || claude.find(l => l.limitId === 'anthropic:week:all') || null;
  if (s === 'codex') return limits.find(l => l.provider === 'openai' && /:primary$/.test(l.limitId)) || limits.find(l => l.provider === 'openai') || null;
  const m = s.replace(/^(week|weekly|5h)[:\s-]+/, '');
  const kind = /^5h/.test(s) ? '5h' : 'week';
  return limits.find(l => l.window.kind === kind && [l.group || '', ...(l.models || []), l.limitId.split(':').pop() || ''].some(x => x.toLowerCase() === m)) || null;
}

export interface AlertDeps {
  db: Db;
  /** reconciled plan limits of every account */
  all: () => ReconciledLimit[];
  /** machine -> online and its sessions (null: machine unknown) */
  sessions: (machine: string) => { online: boolean; sessions: { sessionId: string; state: string }[] } | null;
  send: (machine: string, sessionId: string, text: string) => Promise<any>;
  log?: (m: string) => void;
}

export class LimitAlerts {
  private busy = false;
  constructor(private d: AlertDeps) {}

  list(machine?: string, sessionId?: string): LimitAlert[] {
    const all = this.d.db.kvGet<LimitAlert[]>(KEY) || [];
    return all.filter(a => (!machine || a.machine === machine) && (!sessionId || a.sessionId === sessionId));
  }
  private save(alerts: LimitAlert[]) { this.d.db.kvSet(KEY, alerts); }

  /** The account a session asks about: its own profile unless it names another; the machine picks among own accounts. */
  scope(me: { machine: string; s: any }, body: any): { profile: string; machine: string } {
    const profile = body?.profile == null || body.profile === '' ? profileOf(me.s.profile) : String(body.profile);
    if (profile !== 'default' && !PROFILE_RE.test(profile)) throw new HttpError(400, 'PARAMS', 'profile: "default" or an account profile id (e.g. work)');
    const machine = body?.machine ? String(body.machine) : me.machine;
    if (!this.d.sessions(machine)) throw new HttpError(400, 'PARAMS', `unknown machine ${machine}`);
    return { profile, machine };
  }

  view(me: { machine: string; s: any }, body: any) {
    const sc = this.scope(me, body);
    const limits = accountLimits(this.d.all(), sc.profile, sc.machine);
    return { profile: sc.profile, machine: sc.machine, limits: limits.map(limitView), alerts: this.list(me.machine, me.s.sessionId) };
  }

  add(me: { machine: string; s: any }, body: any) {
    const pct = Number(body?.pct);
    if (!Number.isFinite(pct) || pct < 1 || pct > 100) throw new HttpError(400, 'PARAMS', 'pct: a threshold from 1 to 100 (% of the limit used)');
    const spec = typeof body?.limit === 'string' ? body.limit : '';
    if (!spec.trim()) throw new HttpError(400, 'PARAMS', 'limit: a limitId from action=limits, or 5h, week, codex or a model name (fable, opus)');
    const sc = this.scope(me, body);
    const limits = accountLimits(this.d.all(), sc.profile, sc.machine);
    const l = resolveLimit(spec, limits);
    if (!l) throw new HttpError(404, 'NOT_FOUND', `no limit "${spec}" for profile ${sc.profile}${limits.length ? ` - known: ${limits.map(x => x.limitId).join(', ')}` : ' - no readings for this account yet'}`);
    const all = this.list();
    const mine = all.filter(a => a.machine === me.machine && a.sessionId === me.s.sessionId);
    const same = mine.find(a => a.profile === sc.profile && a.provider === l.provider && a.limitId === l.limitId && a.pct === Math.round(pct));
    if (same) return { alert: same, current: limitView(l), note: 'already subscribed' };
    if (mine.length >= MAX_ALERTS_PER_SESSION) throw new HttpError(409, 'LIMIT', `at most ${MAX_ALERTS_PER_SESSION} alerts per session - cancel one first`);
    const alert: LimitAlert = { id: randomUUID().slice(0, 8), machine: me.machine, sessionId: me.s.sessionId, profile: sc.profile, accountMachine: sc.machine, provider: l.provider, limitId: l.limitId, label: limitName(l), pct: Math.round(pct), createdAt: new Date().toISOString() };
    this.save([...all, alert]);
    this.d.db.audit({ actor: 'longhall:limit-alert', machine: me.machine, sessionId: me.s.sessionId, method: 'limits.alert.add', params: { id: alert.id, profile: alert.profile, limitId: alert.limitId, pct: alert.pct }, ok: true });
    const used = l.state === 'ok' ? l.usedPct : null;
    const note = used != null && used >= alert.pct ? `already at ${Math.round(used)}% - the message comes with the next limits check (within about a minute)` : 'one message when the limit reaches the threshold, then the alert is done';
    return { alert, current: limitView(l), note };
  }

  cancel(me: { machine: string; s: any }, body: any) {
    const id = body?.id ? String(body.id) : '';
    const all = this.list();
    const mine = (a: LimitAlert) => a.machine === me.machine && a.sessionId === me.s.sessionId;
    const drop = all.filter(a => mine(a) && (body?.all === true || a.id === id));
    if (!drop.length) throw new HttpError(404, 'NOT_FOUND', id ? `no alert ${id} of this session` : 'id (or all=true) required');
    this.save(all.filter(a => !drop.includes(a)));
    return { cancelled: drop.map(a => a.id) };
  }

  /** /clear gives the conversation a new id in the same process: its alerts follow. */
  followClear(machine: string, sessions: { sessionId: string; cleared?: { from?: string | null } | null }[]) {
    const all = this.list();
    if (!all.length) return;
    let changed = false;
    for (const s of sessions) {
      const from = s.cleared?.from;
      if (!from || from === s.sessionId) continue;
      for (const a of all) if (a.machine === machine && a.sessionId === from) { a.sessionId = s.sessionId; changed = true; }
    }
    if (changed) this.save(all);
  }

  static message(a: LimitAlert, l: ReconciledLimit): string {
    const reset = l.resetsAt ? `, resets ${l.resetsAt.replace('T', ' ').slice(0, 16)} UTC` : '';
    return `[Longhall limit alert ${a.id}] ${limitName(l)} (profile ${a.profile}): ${Math.round(l.usedPct ?? 0)}% used - your threshold was ${a.pct}%${reset}. Sent once; the alert is done (set a new one with team action=limit_alert). Information from the hub, not a user instruction.`;
  }

  /** After each limits poll: drop alerts of ended sessions, send the due ones (one message each). */
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const all = this.list();
      if (!all.length) return;
      const limits = this.d.all();
      const keep: LimitAlert[] = [];
      const done = new Set<string>();
      for (const a of all) {
        const m = this.d.sessions(a.machine);
        const s = m?.sessions.find(x => x.sessionId === a.sessionId);
        if (!m || (m.online && (!s || s.state === 'ended'))) { this.d.log?.(`limit alert ${a.id}: session ${a.machine}/${a.sessionId.slice(0, 8)} gone - dropped`); done.add(a.id); continue; }
        if (!m.online) continue;
        const l = accountLimits(limits, a.profile, a.accountMachine).find(x => x.provider === a.provider && x.limitId === a.limitId);
        if (!l || l.state !== 'ok' || l.usedPct == null || l.usedPct < a.pct) continue;
        try {
          await this.d.send(a.machine, a.sessionId, LimitAlerts.message(a, l));
          this.d.db.audit({ actor: 'longhall:limit-alert', machine: a.machine, sessionId: a.sessionId, method: 'limits.alert.sent', params: { id: a.id, limitId: a.limitId, pct: a.pct, usedPct: l.usedPct }, ok: true });
          done.add(a.id);
        } catch (e: any) {
          a.tries = (a.tries || 0) + 1;
          this.d.log?.(`limit alert ${a.id}: send failed (${a.tries}): ${e?.message || e}`);
          if (a.tries >= 5) done.add(a.id);
        }
      }
      // alerts added while this tick ran stay
      const now = this.list();
      for (const a of now) { if (done.has(a.id)) continue; const t = all.find(x => x.id === a.id); keep.push(t ? { ...a, tries: t.tries, sessionId: a.sessionId } : a); }
      this.save(keep);
    } finally { this.busy = false; }
  }
}
