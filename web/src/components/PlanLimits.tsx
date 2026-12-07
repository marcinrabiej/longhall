// Plan limits of every provider (0.13.0): GET /api/limits/all?probe=auto (reconciled readings from all machines; opening
// the page starts probes for limits older than 5 minutes) and POST /api/limits/probe (admin). One card per provider
// (Anthropic, OpenAI, Google), a bar per limit with the provider's label, %, reset time (the viewer's time zone), source and
// age; readings older than 30 minutes are faded; a failed probe shows a small warning next to the last good value.
import { useEffect, useRef, useState } from 'react';
import { RefreshCw, AlertTriangle, Clock, UserRound } from 'lucide-react';
import { api } from '../api';
import type { PlanLimitsView, PlanLimitsProvider, PlanLimit } from '../types';
import { ageText, resetText, sourceText, isFaded, groupLimits, titleCase, probeText, windowText, limitLabel, limitsOfSessionAccount } from '../limits';
import { cls } from '../util';
import { Tip } from './Tip';
import { accountLabel } from '../profiles';
import { toast } from '../store';

const T_LIMITS = 'Limits are account-wide and computed by each provider, so a reading on any machine includes usage from all machines. Longhall reconciles the readings of all machines and sessions (Claude Code status line, Codex rollouts and account reads, probes of the /usage screens) - within one window usage only grows, so the highest reading of the current window wins. Probes run on one machine per provider when a limit has no fresh reading.';
const pctTxt = (x: number | null) => (x == null ? '-' : `${Math.round(x * 10) / 10}%`);

/** Loads the view (with probe=auto once) and polls while probes run; refreshes every minute. */
export function usePlanLimits(probe = true) {
  const [data, setData] = useState<PlanLimitsView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const polls = useRef(0);
  const load = (q = '') => api<PlanLimitsView>(`/api/limits/all${q}`).then(d => { setData(d); setErr(null); return d; }, e => { setErr(e.message); return null; });
  useEffect(() => { load(probe ? '?probe=auto' : ''); const t = setInterval(() => load(), 60e3); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!data?.probing.length) { polls.current = 0; return; }
    if (polls.current++ > 40) return; // a probe takes at most ~45 s
    const t = setTimeout(() => load(), 2500);
    return () => clearTimeout(t);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, err, reload: load, setData };
}

/** `compact` (the session panel, 0.17.3): label, %, bar and the reset only - where the reading came from is in the tooltip. */
function LimitBar({ l, now, compact }: { l: PlanLimit; now: number; compact?: boolean }) {
  const faded = isFaded(l, now);
  const pct = l.usedPct;
  const tip = <>
    <div><b>{limitLabel(l)}</b>{l.label !== limitLabel(l) ? ` - ${l.label}` : ''}{l.models.length ? ` (${l.models.join(', ')})` : ''}</div>
    {l.value && <div>Highest reading of this window: {pctTxt(l.value.usedPct)} - {sourceText(l.value.source)}, {ageText(l.value.at, now)}</div>}
    {l.fresh && <div>Newest reading: {sourceText(l.fresh.source)}, {ageText(l.fresh.at, now)}</div>}
    {l.readings > 0 && <div>{l.readings} readings in this window from {l.machines.join(', ')}</div>}
    {l.state === 'expired' && l.last && <div>The window reset {resetText(l.last.resetsAt)} with no newer reading (last {pctTxt(l.last.usedPct)}).</div>}
    <div className="faint">id {l.limitId}</div>
  </>;
  return (
    <div className={cls('plan-limit', faded && 'faded')} data-testid="plan-limit" data-limit={l.limitId} data-pct={pct ?? ''} data-faded={faded ? '1' : '0'}>
      <div className="pl-top">
        <span className="pl-label"><Tip text={tip} wide icon={false}>{limitLabel(l)}</Tip>{!l.group && windowText(l.window) && !/week|hour|session/i.test(l.label) ? <span className="faint"> · {windowText(l.window)}</span> : null}</span>
        <span className="pbar-v" data-testid="plan-limit-pct">{l.state === 'expired' ? (compact ? '-' : '?') : pctTxt(pct)}</span>
      </div>
      <div className="pbar-track"><div className={cls('pbar-fill', (pct ?? 0) >= 80 && 'ahead')} style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }} /></div>
      {compact ? l.state !== 'expired' && l.resetsAt && <div className="pl-meta"><span>resets {resetText(l.resetsAt)}</span></div>
      : <div className="pl-meta">
        {l.state === 'expired' ? <span>reset {resetText(l.resetsAt)} - no reading since</span> : <span>{l.resetsAt ? `resets ${resetText(l.resetsAt)}` : 'no reset time shown'}</span>}
        {l.fresh && <span data-testid="plan-limit-source"><Clock size={11} style={{ verticalAlign: -1 }} /> {sourceText(l.fresh.source)} · {ageText(l.fresh.at, now)}</span>}
      </div>}
    </div>
  );
}

/** 0.24.0: limits split by account; the machine's own (no profile) first, then each profile's account. */
function byAccount(limits: PlanLimit[]): [string | null, PlanLimit[]][] {
  const m = new Map<string | null, PlanLimit[]>();
  for (const l of limits) { const k = /^profile:/.test(l.account || '') ? l.account! : null; m.set(k, [...(m.get(k) || []), l]); }
  return [...m.entries()].sort((a, b) => (a[0] === null ? -1 : b[0] === null ? 1 : a[0].localeCompare(b[0])));
}

/** 0.25.6: limits per account with a heading each (`label` null when the provider has a single account). */
export function accountGroups(limits: PlanLimit[]): { key: string; label: string | null; limits: PlanLimit[] }[] {
  const groups = byAccount(limits);
  return groups.map(([acc, ls]) => ({ key: acc ?? 'default', label: groups.length > 1 ? accountLabel(acc) || acc || 'Default account' : null, limits: ls }));
}

function ProviderCard({ p, now, onProbe, probing }: { p: PlanLimitsProvider; now: number; onProbe: () => void; probing: boolean }) {
  const pt = probeText(p.probe, now);
  const plan = p.limits.find(l => l.plan)?.plan;
  const accounts = [...new Set(p.limits.map(l => l.account).filter(Boolean))];
  return (
    <div className="plan-card" data-testid={`plan-card-${p.provider}`}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <b className="grow">{p.label}</b>
        {plan && <span className="chip">plan {plan}</span>}
        {p.probe.enabled && <button className="btn ghost icon sm" onClick={onProbe} disabled={probing || p.probe.running} title={`Probe ${p.label} limits now on ${p.probe.machine}`} data-testid={`plan-probe-${p.provider}`}>{probing || p.probe.running ? <span className="spinner" /> : <RefreshCw size={12} />}</button>}
      </div>
      {/* 0.24.0: account profiles - limits of each profile's account under its own heading ("profile:<id>") */}
      {byAccount(p.limits).map(([acc, limits], i, all) => <div key={acc ?? '-'} className={cls(all.length > 1 && 'pl-account')} data-testid={all.length > 1 ? `plan-account-${acc ?? 'default'}` : undefined}>
        {all.length > 1 ? <div className="pl-account-h"><UserRound size={12} /> {accountLabel(acc) || acc || 'Default account'}</div>
          : accounts.length > 0 && <div className="faint" style={{ fontSize: 11.5 }}>{accounts.map(a => accountLabel(a) || a).join(', ')}</div>}
        {groupLimits(limits).map(g => (
          <div key={g.group || '-'} className="pl-group">
            {/* the group is part of each limit's label (0.14.0); the header keeps the group's models */}
            {g.group && g.models.length > 0 && <div className="pl-group-h faint" title={titleCase(g.group)}>{g.models.join(', ')}</div>}
            {g.limits.map(l => <LimitBar key={`${l.account}|${l.limitId}`} l={l} now={now} />)}
          </div>
        ))}
      </div>)}
      {!p.limits.length && <div className="faint" style={{ fontSize: 12.5 }}>No reading yet.</div>}
      {pt.text && <div className={cls('pl-probe', pt.warn && 'warn-text')} data-testid={`plan-probe-status-${p.provider}`}>{pt.warn && <AlertTriangle size={12} style={{ verticalAlign: -2 }} />} {pt.text}</div>}
    </div>
  );
}

/**
 * One provider's account-wide limits in compact form (the session panel): e.g. Claude weekly (all models), weekly
 * Fable and the 5-hour window - next to what the session itself used.
 */
const SKEL_KEY = 'longhall-limit-bars';
function skelCount(provider: string): number {
  try { const n = Number(JSON.parse(localStorage.getItem(SKEL_KEY) || '{}')[provider]); return n >= 0 && n <= 8 ? n : 2; } catch { return 2; }
}
function rememberCount(provider: string, n: number) {
  try { const o = JSON.parse(localStorage.getItem(SKEL_KEY) || '{}'); if (o[provider] !== n) { o[provider] = n; localStorage.setItem(SKEL_KEY, JSON.stringify(o)); } } catch { /* private window */ }
}

/** The plan behind each provider's limits, as the session panel names it. */
const PLAN_TITLE: Record<string, string> = { anthropic: 'Claude plan', openai: 'ChatGPT plan (Codex)', google: 'Google plan (Antigravity)' };

export function ProviderLimits({ provider, title, profile }: { provider: string; title?: string; profile?: string | null }) {
  const { data, err } = usePlanLimits(false);
  const now = Date.now();
  const p0 = data?.providers.find(x => x.provider === provider);
  // 0.24.3: only the account the session runs on (an account profile's own, or the machine's own logins)
  const p = p0 ? { ...p0, limits: limitsOfSessionAccount(p0.limits, profile) } : undefined;
  if (data) rememberCount(provider, p?.limits.length || 0);
  return (
    <div className="provider-limits" data-testid={`provider-limits-${provider}`}>
      <div className="pl-group-h faint">{title || `${PLAN_TITLE[provider] || `${p?.label || provider} plan`}${profile && profile !== 'default' ? ` · ${accountLabel(`profile:${profile}`)}` : ''} · whole account`} <Tip text={T_LIMITS} wide /></div>
      {err && <div className="err" style={{ fontSize: 12 }}>{err}</div>}
      {/* 0.16.1: as many placeholder bars as last time (remembered per provider) - no jump when the limits arrive */}
      {!data && !err && Array.from({ length: skelCount(provider) }, (_, i) => <div key={i} className="plan-limit" data-testid="plan-limit-skeleton"><div className="pl-top"><span className="pl-label"><span className="skel" style={{ width: 120 }} /></span><span className="pbar-v"><span className="skel" style={{ width: 28 }} /></span></div><div className="pbar-track" /><div className="pl-meta"><span><span className="skel" style={{ width: 150 }} /></span></div></div>)}
      {p && p.limits.map(l => <LimitBar key={`${l.account}|${l.limitId}`} l={l} now={now} compact />)}
      {data && (!p || !p.limits.length) && <div className="faint" style={{ fontSize: 12.5 }}>No reading yet - see Usage &gt; Plan limits.</div>}
    </div>
  );
}

export function PlanLimits() {
  const { data, err, reload, setData } = usePlanLimits();
  const [busy, setBusy] = useState<string | null>(null);
  const now = Date.now();
  const probe = async (provider: string) => {
    setBusy(provider);
    try {
      const r = await api<any>('/api/limits/probe', { body: { provider } });
      if (r.view) setData(r.view);
      if (!r.result) toast(r.reason || 'probe not started', 'error');
      else if (r.result.status !== 'ok') toast(`${provider} probe: ${r.result.status}${r.result.error ? ` - ${r.result.error}` : ''}`, 'error');
    } catch (e: any) { toast(e.message, 'error'); } finally { setBusy(null); reload(); }
  };
  return (
    <section data-testid="plan-limits">
      <h2>Plan limits <Tip text={T_LIMITS} wide />{data && data.probing.length > 0 && <span className="refreshing" style={{ marginLeft: 8 }}><span className="spinner" /> probing {data.probing.join(', ')}…</span>}</h2>
      {err && <div className="err" style={{ fontSize: 12.5 }}>{err}</div>}
      {!data && !err && <div className="row muted"><span className="spinner" /> reading plan limits…</div>}
      {data && <div className="plan-cards">{data.providers.map(p => <ProviderCard key={p.provider} p={p} now={now} onProbe={() => probe(p.provider)} probing={busy === p.provider} />)}</div>}
      {data && data.machines.some(m => m.online && (m.protocol ?? 0) < 5) && <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>Agents older than 0.13.0 report only the Claude Code weekly and 5-hour limits: {data.machines.filter(m => m.online && (m.protocol ?? 0) < 5).map(m => m.machine).join(', ')}.</div>}
    </section>
  );
}

/** Provider of each tool filter tab (0.14.3): the hover card of a tab shows that provider's limits, "All" every provider. */
const TAB_PROVIDERS: Record<string, string[]> = { all: ['anthropic', 'openai', 'google'], claude: ['anthropic'], codex: ['openai'], antigravity: ['google'] };

// one read (no probe) shared by all tabs, at most once a minute
let tabCache: { at: number; data: PlanLimitsView | null; p: Promise<PlanLimitsView | null> | null } = { at: 0, data: null, p: null };
function readTabLimits(): Promise<PlanLimitsView | null> {
  if (tabCache.data && Date.now() - tabCache.at < 60e3) return Promise.resolve(tabCache.data);
  if (!tabCache.p) tabCache.p = api<PlanLimitsView>('/api/limits/all').then(d => { tabCache = { at: Date.now(), data: d, p: null }; return d; }, () => { tabCache.p = null; return tabCache.data; });
  return tabCache.p;
}

/** Compact limits of a tool filter tab: label, %, bar and reset per limit, faded when old. */
export function TabLimits({ tab }: { tab: string }) {
  const [data, setData] = useState<PlanLimitsView | null>(tabCache.data);
  const [loading, setLoading] = useState(!tabCache.data);
  useEffect(() => { let alive = true; readTabLimits().then(d => { if (alive) { setData(d); setLoading(false); } }); return () => { alive = false; }; }, []);
  const now = Date.now();
  const providers = (data?.providers || []).filter(p => (TAB_PROVIDERS[tab] || []).includes(p.provider));
  const many = providers.length > 1;
  return (
    <div className="tab-limits" data-testid={`tab-limits-${tab}`}>
      {loading && !data && <div className="row" style={{ gap: 6 }}><span className="spinner" /> reading limits…</div>}
      {data && !providers.some(p => p.limits.length) && <div>No limit readings yet.</div>}
      {providers.filter(p => p.limits.length).map(p => (
        <div key={p.provider} className="tl-prov">
          {many && <div className="tl-h">{p.label}</div>}
          {/* 0.25.6: each account profile under its own name: a limit used up on one account says nothing of the others */}
          {accountGroups(p.limits).map(g => <div key={g.key} className="tl-acc" data-testid={g.label ? `tab-limits-account-${g.key}` : undefined}>
          {g.label && <div className="tl-acc-h"><UserRound size={11} /> {g.label}</div>}
          {g.limits.map(l => {
            const pct = l.state === 'expired' ? null : l.usedPct;
            return (
              <div key={`${l.account}|${l.limitId}`} className={cls('tl-row', isFaded(l, now) && 'faded')}>
                <div className="tl-top"><span className="tl-l">{limitLabel(l)}</span><b>{pct == null ? '?' : pctTxt(pct)}</b></div>
                <div className="tl-track"><div className={cls('tl-fill', (pct ?? 0) >= 80 && 'hi')} style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }} /></div>
                <div className="tl-meta">{l.resetsAt ? `resets ${resetText(l.resetsAt)}` : 'no reset time'}{l.fresh ? ` · ${ageText(l.fresh.at, now)}` : ''}</div>
              </div>
            );
          })}
          </div>)}
        </div>
      ))}
    </div>
  );
}
