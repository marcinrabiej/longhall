// Codex weekly limit meter (0.11.0): GET /api/codex/limits[?refresh=1]. Codex has its own ChatGPT plan limit, so it is
// shown next to (never inside) the Claude limit; every reading says when it was taken, and a rollout fallback or an old
// live reading is marked stale.
import { useEffect, useState } from 'react';
import { RefreshCw, Clock } from 'lucide-react';
import type { CodexLimits, CodexMeter } from '../types';
import { api } from '../api';
import { meterView } from '../codex';
import { fmtTime, LOCALE } from '../util';
import { Tip } from './Tip';

export const CODEX_LIMIT_NOTE = 'Codex has its own ChatGPT plan limit; Codex tokens are not counted in Claude limit units.';

const fmtReset = (iso: string | null) => (iso ? new Date(iso).toLocaleString(LOCALE, { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '?');
const pctTxt = (x: number | null) => (x == null ? '-' : `${Math.round(x * 10) / 10}%`);

/** Loads the meters once (and on refresh); shared by the usage page and the Codex session panel. */
export function useCodexLimits(): { data: CodexLimits | null; err: string | null; loading: boolean; reload: (refresh?: boolean) => void } {
  const [data, setData] = useState<CodexLimits | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const reload = (refresh = false) => {
    setLoading(true);
    api<CodexLimits>(`/api/codex/limits${refresh ? '?refresh=1' : ''}`).then(d => { setData(d); setErr(null); }, e => setErr(e.message)).finally(() => setLoading(false));
  };
  useEffect(() => { reload(false); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, err, loading, reload };
}

export function CodexMeterView({ m, compact }: { m: CodexMeter; compact?: boolean }) {
  const v = meterView(m);
  return (
    <div className={`codex-limit${compact ? ' compact' : ''}`} data-testid="codex-limit" data-pct={v.pct ?? ''} data-stale={v.stale ? '1' : '0'} data-source={m.source}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <b className="cl-label">{m.label}</b>
        {m.planType && <span className="chip" data-testid="codex-limit-plan">plan {m.planType}</span>}
        {v.stale && <span className="badge permission" data-testid="codex-limit-stale" title={v.rollout ? 'from the newest Codex rollout - the live account read was not available' : 'the last live reading is old'}>stale</span>}
        {m.reached && <span className="badge permission">limit reached</span>}
      </div>
      <div className="pbar">
        <span className="pbar-k">{v.window}</span>
        <div className="pbar-track"><div className={`pbar-fill codex${(v.pct ?? 0) >= 80 ? ' ahead' : ''}`} style={{ width: `${Math.min(100, Math.max(0, v.pct ?? 0))}%` }} /></div>
        <span className="pbar-v" data-testid="codex-limit-pct">{pctTxt(v.pct)}</span>
      </div>
      {v.second && <div className="pbar">
        <span className="pbar-k">{v.second.window}</span>
        <div className="pbar-track"><div className="pbar-fill codex" style={{ width: `${Math.min(100, Math.max(0, v.second.pct))}%` }} /></div>
        <span className="pbar-v">{pctTxt(v.second.pct)}</span>
      </div>}
      <div className="cl-meta">
        <span>{pctTxt(v.pct)} used, resets {fmtReset(v.resetsAt)}{v.second ? ` (${v.second.window}: resets ${fmtReset(v.second.resetsAt)})` : ''}</span>
        <span data-testid="codex-limit-asof"><Clock size={11} style={{ verticalAlign: -1 }} /> as of {fmtTime(m.asOf)}{m.machines.length ? ` · ${m.machines.join(', ')}` : ''}</span>
      </div>
      {v.rollout && <div className="cl-note">From the newest Codex rollout (token count line) - the live account read was not available, so the value may be old.</div>}
      {m.note && !v.rollout && <div className="cl-note">{m.note}</div>}
      {m.credits && (m.credits.unlimited || m.credits.hasCredits) && <div className="cl-note">credits: {m.credits.unlimited ? 'unlimited' : m.credits.balance ?? 'yes'}</div>}
    </div>
  );
}

/** All Codex limit meters with a refresh button and the explanation. */
export function CodexLimitMeters({ compact }: { compact?: boolean }) {
  const { data, err, loading, reload } = useCodexLimits();
  const meters = data?.meters || [];
  return (
    <div className="codex-limits" data-testid="codex-limits">
      <div className="row" style={{ gap: 6, marginBottom: 6 }}>
        <span className="faint" style={{ fontSize: 12, flex: 1 }}>{CODEX_LIMIT_NOTE}</span>
        <button className="btn ghost icon sm" onClick={() => reload(true)} disabled={loading} title="Read the Codex limit again" data-testid="codex-limit-refresh">{loading ? <span className="spinner" /> : <RefreshCw size={12} />}</button>
      </div>
      {err && <div className="err" style={{ fontSize: 12.5 }}>{err}</div>}
      {!data && !err && <div className="row muted"><span className="spinner" /> reading the Codex limit…</div>}
      {meters.map(m => <CodexMeterView key={m.key} m={m} compact={compact} />)}
      {data && !meters.length && <div className="faint" style={{ fontSize: 12.5 }} data-testid="codex-limit-none">No Codex limit reading: Codex is not installed on any machine, or no agent is 0.11.0 or newer.{data.note ? ` ${data.note}` : ''}</div>}
      {!compact && data && data.unsupported.length > 0 && <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>Not read from: {data.unsupported.map(u => `${u.machine} (${u.reason})`).join('; ')}.</div>}
      {!compact && data && data.machines.some(x => x.error) && <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>Errors: {data.machines.filter(x => x.error).map(x => `${x.machine}: ${x.error}`).join('; ')}.</div>}
      {data && <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}><Tip text="The panel server reads the account limit through each machine's agent (codex app-server) every few minutes; without a live read it falls back to the newest rollout on a machine." icon={false}>checked {fmtTime(data.at)}</Tip></div>}
    </div>
  );
}
