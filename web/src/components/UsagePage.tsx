import { ReactNode, useEffect, useState } from 'react';
import { BarChart3, RefreshCw, Menu, ChevronRight, ChevronDown, AlertTriangle, Clock } from 'lucide-react';
import { api } from '../api';
import { useStore } from '../store';
import { go, href } from '../router';
import { fmtTok, fmtUsd, fmtPct, shortModel, homeShort, fmtTime, fmtRemaining, plural, LOCALE } from '../util';
import { Tip } from './Tip';
import { CodexLimitMeters } from './CodexLimits';
import { PlanLimits } from './PlanLimits';
import { tokTotal } from '../codex';
import type { CodexUsageView } from '../types';

const KIND: Record<string, string> = { interactive: 'interactive', headless: 'headless (claude -p)', subagent: 'subagents' };

// ---------- explanations (tooltips instead of text lines) ----------
const T_LU = 'LU (limit units) = tokens weighted the way the Max limit counts them: input and cache write x1, cache read x0.02, output x5, times the model factor (e.g. Opus 5.5 x0.6).';
const T_EST = 'Estimated % of the weekly limit: LU counted toward the limit / LU per 1% from the calibration (limit-reached message or a status line reading). The collector does not see claude.ai chat or the mobile app, so the estimate can be lower than the real %.';
const T_REAL = 'Real % from the Claude Code status line (rate_limits.seven_day) - the highest reading in this period, recorded by the Longhall statusline on every machine.';
const T_5H = 'The 5-hour limit window starts with the first API message after the previous window ended and lasts 5 h. Claude Code usually does not report it in the status line, so windows are reconstructed from activity on all machines (an estimate; claude.ai chat and the app open windows too, and the collector does not see them). A window from a real status line reading is marked.';
const T_PERIOD = 'The weekly Max limit resets at a fixed time every 7 x 24 h (anchor: seven_day_resets_at from the status line). Periods are computed by time arithmetic from the anchor, so across a DST change older periods start an hour off in local time - it is the same UTC instant.';
const T_ROLL = 'The last N days regardless of the limit reset: may include the previous period, so the % can exceed 100%.';
const T_IDLE1H = <><p><b>Cache write after a break &gt; 1 h.</b> Main sessions keep the context in the prompt cache for 1 h. After a longer break the cache expires, so the next message writes the whole conversation context again - with large contexts that is hundreds of thousands of tokens at once.</p><p>How to reduce it: when returning to a session with a large context after a break, consider /clear or /compact; end sessions you won't come back to.</p></>;
const T_IDLE5M = <><p><b>5-min cache write after a 5-60 min break.</b> Subagents (Task/Agent tool) and headless calls use the 5-minute cache. When a subagent waits longer than 5 min (e.g. for a long Bash command or a reply), its cache expires and the next message writes the context again.</p><p>How to reduce it: shorter subagent tasks, long commands in the background instead of waiting.</p></>;
const T_BIG = <><p><b>Large cache writes</b> (one message writes more than the token threshold): starting or resuming a session with a large context, compaction, model change, expired cache.</p></>;

function pctOf(lu: number, cal: any) { return cal?.inUse?.luPerPercent ? lu / cal.inUse.luPerPercent : 0; }

function Expander({ title, children, testId, defaultOpen = false, right }: { title: ReactNode; children: ReactNode; testId?: string; defaultOpen?: boolean; right?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`expander${open ? ' open' : ''}`} data-testid={testId}>
      <button className="expander-head" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} <span className="grow">{title}</span>{right}</button>
      {open && <div className="expander-body">{children}</div>}
    </div>
  );
}

/** Top consumers of a period: sessions, routines, directories, machines (LU and % of week). */
function Consumers({ p, known, compact }: { p: any; known: (m: string, sid: string) => boolean; compact?: boolean }) {
  const n = compact ? 8 : 12;
  return (
    <div className="consumers">
      <div className="box">
        <div className="box-t">Sessions</div>
        <table className="t">
          <thead><tr><th>session</th><th>machine</th><th className="num">LU</th><th className="num">% week</th></tr></thead>
          <tbody>{p.sessions.slice(0, n).map((s: any) => { const k = known(s.machine, s.sessionId); return (
            <tr key={s.machine + s.sessionId} className={k ? 'click' : ''} onClick={() => k && go(href.session(s.machine, s.sessionId))}>
              <td className="ellip" title={`${s.label} (${homeShort(s.project)})`}>{s.routine ? <span className="chip" style={{ marginRight: 4 }}>{s.routine}</span> : null}{s.label}</td>
              <td>{s.machine}</td><td className="num">{fmtTok(s.lu)}</td><td className="num">{fmtPct(s.pctLu)}</td>
            </tr>); })}
            {!p.sessions.length && <tr><td colSpan={4} className="faint">none</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="box">
        <div className="box-t">Directories</div>
        <table className="t"><thead><tr><th>directory</th><th className="num">LU</th><th className="num">% week</th></tr></thead>
          <tbody>{p.projects.slice(0, n).map((r: any) => <tr key={r.machine + r.project}><td className="ellip"><span className="faint">{r.machine}</span> <span className="mono">{homeShort(r.project)}</span></td><td className="num">{fmtTok(r.lu)}</td><td className="num">{fmtPct(r.pctLu)}</td></tr>)}</tbody></table>
      </div>
      <div className="box">
        <div className="box-t">Routines</div>
        <table className="t"><thead><tr><th>routine</th><th className="num">runs</th><th className="num">LU</th><th className="num">% week</th></tr></thead>
          <tbody>{p.routines.map((r: any) => <tr key={r.name}><td>{r.name}</td><td className="num">{r.runs}</td><td className="num">{fmtTok(r.lu)}</td><td className="num">{fmtPct(r.pctLu)}</td></tr>)}
            {!p.routines.length && <tr><td colSpan={4} className="faint">no recognized routines</td></tr>}</tbody></table>
      </div>
      <div className="box">
        <div className="box-t">Machines and kind of work</div>
        <table className="t"><tbody>
          {p.machines.map((r: any) => <tr key={r.machine}><td>{r.machine} <span className="faint">({plural(r.sessions, 'session')})</span></td><td className="num">{fmtTok(r.lu)}</td><td className="num">{fmtPct(r.pctLu)}</td></tr>)}
          {p.kinds.map((r: any) => <tr key={r.kind} className="muted"><td>{KIND[r.kind] || r.kind}</td><td className="num">{fmtTok(r.lu)}</td><td className="num">{fmtPct(r.pctLu)}</td></tr>)}
        </tbody></table>
      </div>
    </div>
  );
}

function SuspectBlock({ label, tip, s, testId, known }: { label: ReactNode; tip: ReactNode; s: any; testId: string; known: (m: string, sid: string) => boolean }) {
  return (
    <div className="suspect" data-testid={testId}>
      <div className="row" style={{ gap: 6 }}><Tip text={tip} wide testId={`${testId}-tip`}>{label}</Tip>
        <span className="muted">{s.msgs} msgs, {fmtTok(s.tokens)} tokens, {fmtTok(s.lu)} LU ({fmtPct(s.pct)} of week)</span></div>
      {s.sessions?.length > 0 && <Expander title={`which sessions (${s.sessions.length})`} testId={`${testId}-sessions`}>
        <table className="t">
          <thead><tr><th>session</th><th>machine</th><th className="num">msgs</th><th className="num">LU</th><th className="num">% week</th></tr></thead>
          <tbody>{s.sessions.map((x: any) => { const k = known(x.machine, x.sessionId); return (
            <tr key={x.machine + x.sessionId} className={k ? 'click' : ''} onClick={() => k && go(href.session(x.machine, x.sessionId))}>
              <td className="ellip" title={homeShort(x.project)}>{x.label}{x.subMsgs ? <span className="faint"> ({x.subMsgs} from subagents)</span> : null}</td><td>{x.machine}</td><td className="num">{x.msgs}</td><td className="num">{fmtTok(x.lu)}</td><td className="num">{fmtPct(x.pct)}</td>
            </tr>); })}</tbody>
        </table>
      </Expander>}
    </div>
  );
}

export function UsagePage({ onMenu }: { onMenu: () => void }) {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [rolling, setRolling] = useState(() => { try { return localStorage.getItem('longhall-usage-rolling') === '1'; } catch { return false; } });
  const tree = useStore(s => s.tree);
  // the server returns the last computed report right away (with its date) and computes a fresh one in the background ("refreshing") - poll until it is there
  const load = (refresh = false) => { setLoading(true); setErr(null); api(`/api/usage?days=${days}${refresh ? '&refresh=1' : ''}`).then(setData, e => setErr(e.message)).finally(() => setLoading(false)); };
  useEffect(() => { load(); }, [days]); // eslint-disable-line
  useEffect(() => {
    if (!data?.refreshing && !data?.periods?.historyPending) return;
    const t = setTimeout(() => api(`/api/usage?days=${days}`).then(setData, () => {}), 3000);
    return () => clearTimeout(t);
  }, [data, days]);
  const toggleRolling = () => { const v = !rolling; setRolling(v); try { localStorage.setItem('longhall-usage-rolling', v ? '1' : '0'); } catch {} };
  const known = (m: string, sid: string) => tree.some(x => x.name === m && x.dirs.some(d => d.sessions.some(s => s.sessionId === sid)));
  const T = data?.total;
  const cal = data?.calibration;
  const P = data?.periods;
  const cur = P?.current;
  const sl = cur?.statusline || data?.currentWeek?.statusline;
  const FH = data?.fiveHour;
  const maxDay = data ? Math.max(1, ...data.byDay.map((d: any) => d.lu)) : 1;
  const maxPrev = P ? Math.max(1, ...P.previous.map((p: any) => p.lu), cur?.lu || 0) : 1;
  const max5 = FH ? Math.max(1, ...FH.windows.map((w: any) => w.lu)) : 1;
  return (
    <div className="page" data-testid="usage-page"><div className="page-inner">
      <div className="row">
        <button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button>
        <h1 className="grow"><BarChart3 size={18} style={{ verticalAlign: -3 }} /> Usage <Tip text={<>Collector across all machines: limit-weighted tokens (LU), API equivalent in USD and the estimated % of the weekly Max limit.{data && <> As of {fmtTime(data.generatedAt)}{data.cached ? ' (last computed result)' : ''}, {data.records} records, computed in {Math.round(data.durationMs / 100) / 10} s.</>}</>} /></h1>
        {data?.refreshing && <span className="refreshing" data-testid="usage-refreshing"><span className="spinner" /> recomputing…</span>}
        <button className="btn" onClick={() => load(true)} disabled={loading || data?.refreshing}>{loading || data?.refreshing ? <span className="spinner" /> : <RefreshCw size={14} />} Recompute</button>
      </div>
      {err && <div className="warn"><div>{err}</div></div>}
      {loading && !data && <div className="row muted"><span className="spinner" /> Computing usage across machines (10-20 seconds)…</div>}
      {data && Object.keys(data.errors).length > 0 && <div className="warn"><div>No data from: {Object.entries(data.errors).map(([k, v]) => `${k} (${v})`).join('; ')}. Totals are incomplete.</div></div>}

      {/* ---------- plan limits of every provider (0.13.0) ---------- */}
      <PlanLimits />

      {/* ---------- current limit week ---------- */}
      {cur && <section className="period-card" data-testid="current-week">
        <div className="period-head">
          <span className="k">Current period <Tip text={T_PERIOD} /></span>
          <span className="period-label" data-testid="current-period-label">{cur.label}</span>
          <span className="remaining" data-testid="current-period-remaining"><Clock size={13} /> {fmtRemaining(cur.end - Date.now())} left</span>
        </div>
        <div className="period-stats">
          <div className="pstat main"><div className="v big" data-testid="current-real-pct">{sl ? `${sl.pct}%` : '-'}</div><div className="k"><Tip text={<>{T_REAL}{sl ? <> Reading: {fmtTime(sl.at)}{sl.machine ? `, ${sl.machine}` : ''}.</> : ' No reading in this period.'}</>}>per Claude Code</Tip></div></div>
          <div className="pstat"><div className="v" data-testid="current-lu">{fmtTok(cur.lu)}</div><div className="k"><Tip text={T_LU}>LU in this period</Tip></div></div>
          <div className="pstat"><div className="v" data-testid="current-est-pct">{fmtPct(cur.pctLu)}</div><div className="k"><Tip text={T_EST}>estimate from LU</Tip></div></div>
          <div className="pstat"><div className="v">{fmtUsd(cur.usd)}</div><div className="k"><Tip text="API price list equivalent, for information only.">USD</Tip> · {cur.msgs} msgs</div></div>
        </div>
        <div className="period-bars">
          <div className="pbar"><span className="pbar-k">time</span><div className="pbar-track"><div className="pbar-fill time" style={{ width: `${cur.elapsedFrac * 100}%` }} /></div><span className="pbar-v">{Math.round(cur.elapsedFrac * 100)}%</span></div>
          <div className="pbar"><span className="pbar-k">limit</span><div className="pbar-track"><div className={`pbar-fill${(sl?.pct ?? cur.pctLu) > cur.elapsedFrac * 100 ? ' ahead' : ''}`} style={{ width: `${Math.min(100, sl?.pct ?? cur.pctLu)}%` }} /></div><span className="pbar-v">{sl ? `${sl.pct}%` : fmtPct(cur.pctLu)}</span></div>
        </div>
        {cur.limitHit && <div className="limit-hit"><AlertTriangle size={13} /> Weekly limit reached {fmtTime(cur.limitHit.at)} ({cur.limitHit.machine})</div>}
        <Consumers p={cur} known={known} />
      </section>}

      {/* ---------- Codex (0.11.0): own limit meter and threads, tokens only ---------- */}
      <section data-testid="codex-usage">
        <h2>Codex <Tip text="Codex threads on all machines with agent 0.11.0+. Codex counts against its own ChatGPT plan limit, so its tokens are shown as tokens - never as Claude limit units, USD or % of the Claude limit." /></h2>
        <div className="box"><CodexLimitMeters /></div>
        <CodexThreads days={days} />
      </section>

      {/* ---------- 5-hour windows ---------- */}
      {FH && <section data-testid="five-hour">
        <h2>5-hour windows <span className="est">estimate</span> <Tip text={T_5H} wide /></h2>
        <div className="cards">
          <div className="card main-pct" data-testid="five-hour-current"><div className="k">Current 5-hour window</div>
            {FH.current ? <>
              <div className="v">{fmtTok(FH.current.lu)} LU</div>
              <div className="s">{FH.current.label} · {fmtRemaining(FH.current.end - Date.now())} left · {fmtPct(pctOf(FH.current.lu, cal))} of week{FH.current.anchored ? ' · from the status line' : ''}</div>
              <div className="s">{FH.current.sessions.slice(0, 3).map((s: any) => `${s.label} (${s.machine}) ${fmtTok(s.lu)}`).join(' · ')}</div>
            </> : <><div className="v faint">-</div><div className="s">no window is running now; the next one starts with the first API message</div></>}
          </div>
        </div>
        <div className="box" style={{ marginTop: 10 }}>
          <table className="t" data-testid="five-hour-list">
            <thead><tr><th>window</th><th className="num">msgs</th><th className="num">LU</th><th>&nbsp;</th><th className="num">% week</th><th>top</th></tr></thead>
            <tbody>{FH.windows.map((w: any) => <FiveHourRow key={w.start} w={w} max={max5} cal={cal} known={known} />)}</tbody>
          </table>
        </div>
      </section>}

      {/* ---------- previous limit weeks ---------- */}
      {P && <section data-testid="periods">
        <h2>Previous limit periods <Tip text={<>{T_PERIOD} History from the server database: periods from the last {P.historyFromMs ? Math.round((Date.now() - P.historyFromMs) / 86400e3) : 90} days of transcripts, extended on every computation.{P.historyAt ? ` History computed ${fmtTime(P.historyAt)}.` : ''}</>} wide />{P.historyPending && <span className="refreshing" style={{ marginLeft: 8 }}><span className="spinner" /> computing history…</span>}</h2>
        <div className="box">
          <table className="t periods-t">
            <thead><tr><th>period</th><th className="num">LU</th><th>&nbsp;</th><th className="num"><Tip text={T_EST}>% week (est.)</Tip></th><th className="num">per CC</th><th>notes</th></tr></thead>
            <tbody>{P.previous.map((p: any) => <PeriodRow key={p.start} p={p} max={maxPrev} known={known} />)}
              {!P.previous.length && <tr><td colSpan={6} className="faint">{P.historyPending ? 'computing history from transcripts…' : 'no data about previous periods'}</td></tr>}</tbody>
          </table>
        </div>
      </section>}

      {/* ---------- suspects (current period) ---------- */}
      {cur?.suspects && <section data-testid="suspects">
        <h2>Suspects in the current period <Tip text={'Cache writes that habits can reduce. Click "which sessions" to see where they come from.'} /></h2>
        <div className="box suspects">
          <SuspectBlock label="Cache write after a break > 1 h" tip={T_IDLE1H} s={cur.suspects.idle1h} testId="suspect-idle1h" known={known} />
          <SuspectBlock label="5-min cache write after a 5-60 min break" tip={T_IDLE5M} s={cur.suspects.idle5m} testId="suspect-idle5m" known={known} />
          <SuspectBlock label={`Large writes (> ${fmtTok(cur.suspects.bigWrites.threshold)} tokens)`} tip={T_BIG} s={cur.suspects.bigWrites} testId="suspect-big" known={known} />
        </div>
      </section>}

      {/* ---------- rolling window (secondary) ---------- */}
      {T && <section className="rolling">
        <button className="expander-head big" onClick={toggleRolling} aria-expanded={rolling} data-testid="rolling-toggle">{rolling ? <ChevronDown size={15} /> : <ChevronRight size={15} />} Rolling window and details <Tip text={T_ROLL} /></button>
        {rolling && <div className="rolling-body">
          <div className="row" style={{ margin: '8px 0 10px' }}>
            <select className="input" style={{ width: 'auto' }} value={days} onChange={e => setDays(Number(e.target.value))}>{[1, 3, 7, 14].map(d => <option key={d} value={d}>last {plural(d, 'day')}</option>)}</select>
          </div>
          <div className="cards">
            <div className="card" data-testid="rolling-window"><div className="k">Rolling window: last {plural(days, 'day')} <Tip text={T_ROLL} /></div><div className="v">{fmtPct(T.pctLu)}</div><div className="s">% of limit by LU (by USD: {fmtPct(T.pctUsd)})</div></div>
            <div className="card"><div className="k">Limit units ({days} d)</div><div className="v">{fmtTok(T.lu)}</div><div className="s">{plural(T.msgs, 'API message')}</div></div>
            <div className="card"><div className="k">USD (API equivalent, {days} d)</div><div className="v">{fmtUsd(T.usd)}</div></div>
          </div>
          <h2>Tokens</h2>
          <div className="box">
            <table className="t"><thead><tr><th>input</th><th>cache write 5 min</th><th>cache write 1 h</th><th>cache read</th><th>output</th><th>of which thinking</th></tr></thead>
              <tbody><tr><td>{fmtTok(T.in)}</td><td>{fmtTok(T.cw5)}</td><td>{fmtTok(T.cw1h)}</td><td>{fmtTok(T.cr)}</td><td>{fmtTok(T.out)}</td><td>{fmtTok(T.think)}</td></tr>
                <tr className="muted"><td>{fmtTok(T.luIn)} LU</td><td colSpan={2}>{fmtTok(T.luCw)} LU</td><td>{fmtTok(T.luCr)} LU</td><td>{fmtTok(T.luOut)} LU</td><td /></tr></tbody></table>
          </div>
          <h2>Day by day</h2>
          <div className="box"><div className="bars">
            {data.byDay.map((d: any) => <div key={d.day} className="bar-row" title={`${d.day}: ${fmtTok(d.lu)} LU, ${fmtPct(d.pctLu)} of week, ${fmtUsd(d.usd)}, ${plural(d.msgs, 'message')}`}>
              <span className="muted">{new Date(`${d.day}T12:00:00`).toLocaleDateString(LOCALE, { day: '2-digit', month: 'short' })}</span>
              <div className="bar-track"><div className="bar-fill" style={{ width: `${(d.lu / maxDay) * 100}%` }} /></div>
              <span>{fmtPct(d.pctLu)} · {fmtTok(d.lu)} LU</span>
            </div>)}
          </div></div>
          <div className="split">
            <div><h2>Machines</h2><div className="box"><AccTable label="machine" rows={data.byMachine} first={r => r.machine} /></div></div>
            <div><h2>Kind of work</h2><div className="box"><AccTable label="kind" rows={data.byKind} first={r => KIND[r.kind] || r.kind} /></div></div>
          </div>
          <div className="split">
            <div><h2>Models</h2><div className="box"><AccTable label="model" rows={data.byModel} first={r => <>{shortModel(r.model)}{!r.factorKnown ? <span className="faint"> (factor?)</span> : null}</>} /></div></div>
            <div><h2>Directories</h2><div className="box"><AccTable label="directory" rows={data.byProject.slice(0, 12)} first={r => <><span className="faint">{r.machine}</span> <span className="mono">{homeShort(r.project)}</span></>} /></div></div>
          </div>
          <h2>Most expensive sessions ({days} d)</h2>
          <div className="box">
            <table className="t">
              <thead><tr><th>session</th><th>machine</th><th>directory</th><th className="num">LU</th><th className="num">% week</th><th className="num">subag.</th><th className="num">USD</th><th>last</th></tr></thead>
              <tbody>{data.topSessions.slice(0, 25).map((s: any) => {
                const k = known(s.machine, s.sessionId);
                return <tr key={s.machine + s.sessionId} className={k ? 'click' : ''} onClick={() => k && go(href.session(s.machine, s.sessionId))}>
                  <td style={{ maxWidth: 320 }}>{s.routine ? <span className="chip" style={{ marginRight: 4 }}>{s.routine}</span> : null}{s.label}</td>
                  <td>{s.machine}</td><td className="mono">{homeShort(s.project)}</td>
                  <td className="num">{fmtTok(s.lu)}</td><td className="num">{fmtPct(s.pctLu)}</td><td className="num">{s.subLu ? fmtTok(s.subLu) : ''}</td><td className="num">{fmtUsd(s.usd)}</td><td>{fmtTime(s.last)}</td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          {data.routines.length > 0 && <><h2>Routines ({days} d)</h2><div className="box">
            <table className="t"><thead><tr><th>routine</th><th className="num">runs</th><th className="num">LU</th><th className="num">% week</th><th className="num">per run</th><th className="num">USD</th></tr></thead>
              <tbody>{data.routines.map((r: any) => <tr key={r.name}><td>{r.name}</td><td className="num">{r.runs}</td><td className="num">{fmtTok(r.lu)}</td><td className="num">{fmtPct(r.pctLu)}</td><td className="num">{fmtPct(r.runs ? r.pctLu / r.runs : 0)}</td><td className="num">{fmtUsd(r.usd)}</td></tr>)}</tbody></table>
          </div></>}
          {(data.profiles || []).filter((p: any) => p.sessions?.length).map((p: any) => <ProfileSessions key={p.profile} p={p} days={days} known={known} />)}
        </div>}
      </section>}

      {cal && <section>
        <h2>Calibration <Tip text="The limit is shared with claude.ai chat and the mobile app, which the collector does not see - so LU per 1% comes out too low." /></h2>
        <div className="box" style={{ fontSize: 13 }}>
          <div><b>In use:</b> 1% of week = {fmtTok(cal.inUse.luPerPercent)} LU / {fmtUsd(cal.inUse.usdPerPercent)} ({cal.inUse.source === 'measured' ? `measured: ${cal.inUse.label}` : 'priors from weights.json'}).</div>
          <div className="muted">Priors: {fmtTok(cal.prior.luPerPercent)} LU / {fmtUsd(cal.prior.usdPerPercent)}. Measurements: {cal.points.length ? cal.points.map((p: any) => `${p.label}: ${fmtTok(p.luPer)} LU / ${fmtUsd(p.usdPer)}`).join('; ') : 'none reliable'}.</div>
          {cal.latest && <div className="muted">Statusline: {cal.latest.pct}% ({fmtTime(cal.latest.at)}, {cal.latest.machine}); since the week started {fmtTok(cal.latest.lu)} LU / {fmtUsd(cal.latest.usd)} visible to Claude Code.</div>}
        </div>
      </section>}
    </div></div>
  );
}

/**
 * 0.28.5: the sessions of an account profile (its own login on a machine) in that account's current week, with % of that
 * account's week by its own calibration. The owner's tables above never include them.
 */
function ProfileSessions({ p, days, known }: { p: any; days: number; known: (m: string, sid: string) => boolean }) {
  const cal = p.calibration;
  const tip = <>Sessions that ran on the {p.profile} account profile. They count against that account's own limit, so they are left out of every table above.{' '}
    {p.weekStart ? <>Its current week: {fmtTime(p.weekStart)} - {fmtTime(p.weekEnd)}{p.usedPct != null ? <>, {p.usedPct}% used{p.readingAt ? <> (reading {fmtTime(p.readingAt)})</> : null}</> : null}.</> : <>Its week is unknown (no current limit reading), so the last {plural(days, 'day')} are listed.</>}{' '}
    {cal ? <>% of that account's week from its own calibration: 1% = {fmtTok(cal.luPerPercent)} LU{p.measured ? '' : ' (from an earlier reading)'}.</> : <>No calibration yet (it needs a weekly limit reading of at least 5%), so no %.</>}</>;
  return <>
    <h2 data-testid={`profile-sessions-${p.profile}`}>Sessions · account {p.profile} <Tip text={tip} wide /></h2>
    <div className="box">
      <div className="muted" style={{ fontSize: 13, marginBottom: 6 }}>{p.weekStart ? <>Week since {fmtTime(p.weekStart)}</> : <>Last {plural(days, 'day')}</>}: {fmtTok(p.lu)} LU{p.pctLu != null ? <> = {fmtPct(p.pctLu)} of the account's week</> : null}{p.usedPct != null ? <> · limit reading {p.usedPct}%</> : null} · {plural(p.sessionCount, 'session')}</div>
      <table className="t">
        <thead><tr><th>session</th><th>machine</th><th>directory</th><th className="num">LU</th><th className="num">% week</th><th className="num">USD</th><th>last</th></tr></thead>
        <tbody>{p.sessions.map((s: any) => {
          const k = known(s.machine, s.sessionId);
          return <tr key={s.machine + s.sessionId} className={k ? 'click' : ''} onClick={() => k && go(href.session(s.machine, s.sessionId))}>
            <td style={{ maxWidth: 320 }}>{s.label}</td><td>{s.machine}</td><td className="mono">{homeShort(s.project)}</td>
            <td className="num">{fmtTok(s.lu)}</td><td className="num">{fmtPct(s.pctLu)}</td><td className="num">{fmtUsd(s.usd)}</td><td>{fmtTime(s.last)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </>;
}

function FiveHourRow({ w, max, cal, known }: { w: any; max: number; cal: any; known: (m: string, sid: string) => boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <tr className={`click${w.active ? ' active-row' : ''}`} onClick={() => setOpen(!open)} data-testid="five-hour-row">
      <td className="nowrap">{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {w.label}{w.active ? <span className="chip run" style={{ marginLeft: 6 }}>now</span> : null}{w.anchored ? <span className="chip on" style={{ marginLeft: 6 }} title="window from the Claude Code status line">CC</span> : null}</td>
      <td className="num">{w.msgs}</td><td className="num">{fmtTok(w.lu)}</td>
      <td style={{ width: '22%' }}><div className="mini-track"><div className="mini-fill" style={{ width: `${(w.lu / max) * 100}%` }} /></div></td>
      <td className="num">{fmtPct(pctOf(w.lu, cal))}</td>
      <td className="ellip muted">{w.sessions[0] ? `${w.sessions[0].label} (${w.sessions[0].machine})` : ''}</td>
    </tr>
    {open && <tr className="sub-row"><td colSpan={6}>
      <table className="t"><tbody>{w.sessions.map((s: any) => { const k = known(s.machine, s.sessionId); return <tr key={s.machine + s.sessionId} className={k ? 'click' : ''} onClick={e => { e.stopPropagation(); if (k) go(href.session(s.machine, s.sessionId)); }}><td className="ellip">{s.label}</td><td>{s.machine}</td><td className="num">{s.msgs} msgs</td><td className="num">{fmtTok(s.lu)} LU</td><td className="num">{fmtPct(pctOf(s.lu, cal))}</td></tr>; })}</tbody></table>
      <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>first and last message: {fmtTime(w.first)} - {fmtTime(w.last)}{w.truncated ? '; window cut short by the next status line window' : ''}</div>
    </td></tr>}
  </>;
}

function PeriodRow({ p, max, known }: { p: any; max: number; known: (m: string, sid: string) => boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <tr className="click" onClick={() => setOpen(!open)} data-testid="period-row" data-start={p.start}>
      <td className="nowrap">{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {p.label}</td>
      <td className="num">{fmtTok(p.lu)}</td>
      <td style={{ width: '22%' }}><div className="mini-track"><div className={`mini-fill${p.limitHit ? ' hit' : ''}`} style={{ width: `${(p.lu / max) * 100}%` }} /></div></td>
      <td className="num">{fmtPct(p.pctLu)}</td>
      <td className="num">{p.statusline ? `${p.statusline.pct}%` : ''}</td>
      <td>{p.limitHit && <span className="chip bad" data-testid="limit-hit" title={`"You've hit your weekly limit" message (${p.limitHit.machine})`}>limit reached {fmtTime(p.limitHit.at)}</span>}{!p.complete && <Tip text={`Incomplete period: data from ${fmtTime(new Date(p.dataFromMs).toISOString())}${p.missing?.length ? `, missing machines: ${p.missing.join(', ')}` : ''}.`} icon={false}><span className="chip off">incomplete</span></Tip>}</td>
    </tr>
    {open && <tr className="sub-row"><td colSpan={6}><Consumers p={p} known={known} compact /></td></tr>}
  </>;
}

function AccTable({ rows, first, label }: { rows: any[]; first: (r: any) => ReactNode; label: string }) {
  return (
    <table className="t">
      <thead><tr><th>{label}</th><th className="num">msgs</th><th className="num">LU</th><th className="num">% week</th><th className="num">USD</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}><td>{first(r)}</td><td className="num">{r.msgs}</td><td className="num">{fmtTok(r.lu)}</td><td className="num">{fmtPct(r.pctLu)}</td><td className="num">{fmtUsd(r.usd)}</td></tr>)}</tbody>
    </table>
  );
}

/** Codex threads with tokens in the last N days (GET /api/codex/usage?days=N). */
function CodexThreads({ days }: { days: number }) {
  const [d, setD] = useState<CodexUsageView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = (refresh = false) => { setLoading(true); api<CodexUsageView>(`/api/codex/usage?days=${days}${refresh ? '&refresh=1' : ''}`).then(r => { setD(r); setErr(null); }, e => setErr(e.message)).finally(() => setLoading(false)); };
  useEffect(() => { load(); }, [days]); // eslint-disable-line
  const threads = d?.threads || [];
  const total = threads.reduce((a, t) => a + tokTotal(t.tokens), 0);
  return (
    <div className="box" style={{ marginTop: 10 }}>
      <div className="row" style={{ marginBottom: 4 }}>
        <span className="box-t" style={{ margin: 0 }}>Codex threads, last {plural(d?.days || days, 'day')}</span>
        <span className="faint" style={{ fontSize: 12 }}>{threads.length ? `${fmtTok(total)} tokens in ${plural(threads.length, 'thread')}` : ''}</span>
        <span className="grow" />
        <button className="btn ghost icon sm" onClick={() => load(true)} disabled={loading} title="Read again">{loading ? <span className="spinner" /> : <RefreshCw size={12} />}</button>
      </div>
      {err && <div className="err" style={{ fontSize: 12.5 }}>{err}</div>}
      <table className="t" data-testid="codex-threads">
        <thead><tr><th>thread</th><th>machine</th><th>directory</th><th>model</th><th>client</th><th className="num">tokens</th><th className="num">input</th><th className="num">cached</th><th className="num">output</th><th className="num">requests</th><th>last</th></tr></thead>
        <tbody>
          {threads.map(t => (
            <tr key={t.machine + t.sessionId} data-testid="codex-thread-row" data-session={t.sessionId}>
              <td className="ellip" title={t.sessionId}><a href={href.session(t.machine, t.sessionId)}>{t.name || t.sessionId.slice(0, 8)}</a>{t.parentId ? <span className="chip" style={{ marginLeft: 4 }} title={`subagent of ${t.parentId}`}>subagent</span> : null}</td>
              <td>{t.machine}</td>
              <td className="mono ellip" title={t.cwd || ''}>{homeShort(t.cwd)}</td>
              <td>{t.model || '-'}</td>
              <td className="faint">{t.originator || '-'}</td>
              <td className="num">{fmtTok(tokTotal(t.tokens))}</td>
              <td className="num">{fmtTok(t.tokens?.input)}</td>
              <td className="num muted">{fmtTok(t.tokens?.cachedInput)}</td>
              <td className="num">{fmtTok(t.tokens?.output)}</td>
              <td className="num">{t.requests}</td>
              <td className="nowrap">{fmtTime(t.last)}</td>
            </tr>
          ))}
          {d && !threads.length && <tr><td colSpan={11} className="faint">No Codex threads with tokens in this period.</td></tr>}
          {!d && !err && <tr><td colSpan={11} className="muted"><span className="spinner" /> reading Codex threads…</td></tr>}
        </tbody>
      </table>
      {d && <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>As of {fmtTime(d.at)}. The period follows the rolling window selector below.</div>}
    </div>
  );
}
