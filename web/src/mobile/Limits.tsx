// 0.26.12 (owner, 6.12): plan limits on the phone - the Usage screen (opened from Settings) shows every provider and
// account, the session menu the limits of the session's own provider and account. Read-only: the phone shows
// what the hub last read and never starts a probe.
import { useEffect, useState } from 'react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import type { PlanLimit, PlanLimitsView } from '../types';
import { ageText, isFaded, limitsOfSessionAccount, resetText } from '../limits';

type Api = <T = any>(path: string, opts?: any) => Promise<T>;

// one read shared by Settings and every session menu, at most once a minute
let cache: { at: number; data: PlanLimitsView | null; p: Promise<PlanLimitsView | null> | null } = { at: 0, data: null, p: null };
function readLimits(api: Api, force = false): Promise<PlanLimitsView | null> {
  if (!force && cache.data && Date.now() - cache.at < 60e3) return Promise.resolve(cache.data);
  if (!cache.p) cache.p = api<PlanLimitsView>('/api/limits/all').then(d => { cache = { at: Date.now(), data: d, p: null }; return d; }, e => { cache.p = null; if (cache.data) return cache.data; throw e; });
  return cache.p;
}

export function useLimits(api: Api) {
  const [data, setData] = useState<PlanLimitsView | null>(cache.data);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const load = (force = false) => { setLoading(true); return readLimits(api, force).then(d => { setData(d); setErr(''); }, e => setErr(e?.message || String(e))).finally(() => setLoading(false)); };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, err, loading, reload: () => load(true) };
}

const pctTxt = (x: number | null) => (x == null ? '?' : `${Math.round(x)}%`);
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

/** 0.26.12: "5-hour", "Weekly · Opus", "Weekly · all models" - the window first, then the model it counts. */
export function limitName(l: Pick<PlanLimit, 'label' | 'group' | 'models' | 'window'>): string {
  const base = l.window.kind === '5h' ? '5-hour' : l.window.kind === 'week' ? 'Weekly' : l.label;
  const model = l.group || (l.models.length ? l.models.join(', ') : null);
  if (model) return `${base} · ${cap(model)}`;
  return l.window.kind === 'week' ? `${base} · all models` : base;
}

/** "in 2 h 14 min", "in 3 d 4 h", "now". */
export function untilText(iso: string | null | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) - now : NaN;
  if (!Number.isFinite(t)) return '';
  if (t <= 60e3) return 'now';
  const m = Math.round(t / 60e3), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d >= 1) return `in ${d} d${h % 24 ? ` ${h % 24} h` : ''}`;
  if (h >= 1) return `in ${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  return `in ${m} min`;
}

const level = (pct: number | null) => (pct == null ? '' : pct >= 80 ? ' hi' : pct >= 50 ? ' mid' : ' lo');

/** One bar per limit: name and a large %, the bar, when it resets; faded when the reading is old. */
export function LimitBars({ limits, now = Date.now() }: { limits: PlanLimit[]; now?: number }) {
  return <div className="m-limits">{limits.map(l => {
    const pct = l.state === 'expired' ? null : l.usedPct;
    return <div key={`${l.account}|${l.limitId}`} className={`m-limit${isFaded(l, now) ? ' faded' : ''}`} data-testid="limit-row">
      <div className="m-limit-top"><span className="m-limit-name">{limitName(l)}</span><b className={`m-limit-pct${level(pct)}`}>{pctTxt(pct)}</b></div>
      <div className="m-limit-track"><div className={`m-limit-fill${level(pct)}`} style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }} /></div>
      <div className="m-limit-meta">{l.state === 'expired' ? 'Reset, no reading since' : l.resetsAt ? <>Resets {untilText(l.resetsAt, now)} <span>· {resetText(l.resetsAt)}</span></> : 'No reset time'}</div>
    </div>;
  })}</div>;
}

function byAccount(limits: PlanLimit[]): [string | null, PlanLimit[]][] {
  const m = new Map<string | null, PlanLimit[]>();
  for (const l of limits) { const k = /^profile:/.test(l.account || '') ? l.account! : null; m.set(k, [...(m.get(k) || []), l]); }
  return [...m.entries()].sort((a, b) => (a[0] === null ? -1 : b[0] === null ? 1 : a[0].localeCompare(b[0])));
}

/** 0.26.12 (owner, 6.12): its own screen, opened from Settings - a card per provider, each account under its name. */
export function UsageScreen({ api, onBack }: { api: Api; onBack: () => void }) {
  const { data, err, loading, reload } = useLimits(api);
  useEffect(() => {
    // Android Back returns to Settings (MobileApp asks this before anything else)
    (window as any).__longhallSheet = () => { onBack(); return true; };
    return () => { delete (window as any).__longhallSheet; };
  }, [onBack]);
  const now = Date.now();
  const providers = (data?.providers || []).filter(p => p.limits.length);
  const newest = providers.flatMap(p => p.limits).map(l => l.fresh?.at).filter(Boolean).sort().at(-1);
  return <div className="m-page m-usage" data-testid="usage-screen">
    <div className="m-subhead">
      <button type="button" className="m-icon-btn" aria-label="Back to settings" onClick={onBack}><ArrowLeft size={22} /></button>
      <div><h1>Usage</h1><div className="m-head-sub">{newest ? `Plan limits · read ${ageText(newest, now)}` : 'Plan limits'}</div></div>
      <button type="button" className="m-icon-btn" aria-label="Read again" disabled={loading} onClick={() => void reload()}><RefreshCw size={20} className={loading ? 'm-spin' : undefined} /></button>
    </div>
    {err && <p className="m-set-hint" role="alert">{err}</p>}
    {!data && !err && <p className="m-empty">Reading the limits…</p>}
    {data && !providers.length && <p className="m-empty">No limit readings yet. They appear once a session of the tool has run on a machine.</p>}
    {providers.map(p => {
      const groups = byAccount(p.limits);
      const plan = p.limits.find(l => l.plan)?.plan;
      return <section key={p.provider} className="m-set m-usage-card" aria-label={p.label} data-testid={`limits-${p.provider}`}>
        <h2>{p.label}{plan && <span className="m-plan-chip">{plan}</span>}</h2>
        {groups.map(([acc, ls]) => <div key={acc ?? 'default'} className="m-usage-acc">
          {groups.length > 1 && <div className="m-limit-acc">{acc ? acc.replace(/^profile:/, '') : 'Machine login'}</div>}
          <LimitBars limits={ls} now={now} />
        </div>)}
      </section>;
    })}
  </div>;
}

/** The session menu: the limits of the session's provider and account (the panel's ProviderLimits). */
export function SessionLimits({ api, provider, profile }: { api: Api; provider: string; profile?: string | null }) {
  const { data } = useLimits(api);
  const p = data?.providers.find(x => x.provider === provider);
  const limits = p ? limitsOfSessionAccount(p.limits, profile) : [];
  if (!limits.length) return null;
  return <div data-testid="session-limits"><div className="m-menu-sub">{p!.label} plan limits</div><LimitBars limits={limits} /></div>;
}
