import { SessionSkills } from './SessionSkills';
import { MakeActiveJarl } from './CoordinatorChoice';
import { ReactNode, createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { X, RotateCcw, Trash2, Square, MonitorDot, RefreshCw, Copy, Eraser, ChevronRight, ScrollText, MoreHorizontal, Hand, Play } from 'lucide-react';
import { DecisionRelays } from './DecisionRelays';
import { sessionTakeover } from '../sessionPresentation';
import type { MachineNode, SessionNode } from '../types';
import { api, ApiError, sessPath } from '../api';
import { restartCodexThread, toast } from '../store';
import { confirmDialog, Modal } from './Dialog';
import { getTreeState, subscribeTree, isCollapsed, toggleNode } from '../treeState';
import { confirmUnmanaged, clearSession } from './Composer';
import { fmtTok, fmtUsd, fmtPct, fmtWindowShare, homeShort, shortModel, MODE_LABEL, copy, ago, fmtTime, cls, plural } from '../util';
import { Tip } from './Tip';
import { href, replaceRoute } from '../router';
import { isCodex, isAgy, codexOwner, tokTotal, SANDBOX_LABEL, AGY_MODE_LABEL } from '../codex';
import { canQueueSet } from '../meta';
import { canEnd, endSession, codexControl, agentHas } from './NamePrompt';
import { ProviderLimits } from './PlanLimits';
import { useNameStyle } from '../display';
import { sessionRoleName } from '../naming';
import { useRoles, roleName } from '../roles';

/** Short mode labels on the buttons (full description in the tooltip). */
export const MODE_SHORT: Record<string, string> = { default: 'manual', acceptEdits: 'edits', plan: 'plan', auto: 'auto', dontAsk: "don't ask" };

function SegBtn({ label, title, current, pending, disabled, onClick, testId }: { label: string; title?: string; current: boolean; pending: boolean; disabled: boolean; onClick: () => void; testId?: string }) {
  return <button type="button" className={cls('segbtn', current && 'cur', pending && 'pending')} aria-pressed={current} title={title || label} disabled={disabled && !current && !pending} onClick={onClick} data-testid={testId}>{pending ? <span className="spinner" /> : null}{label}</button>;
}

export const MODELS = ['haiku', 'sonnet', 'opus', 'fable'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'];

export const modelAlias = (m: string | null) => { if (!m) return ''; const x = m.toLowerCase(); return MODELS.find(a => x.includes(a)) || m; };

/**
 * 0.26.23: the panel's side reads (usage, plan limits, roles, session skills) wait until the conversation had its first
 * paint - the first idle moment at least 400 ms after the session opened (at most about 2.4 s) - instead of starting
 * together with the history. Once per session in this tab: closing and reopening the panel reads at once.
 */
const SideReady = createContext(true);
const sideReadyFor = new Set<string>();
function useSideReady(key: string): boolean {
  const [ready, setReady] = useState(() => sideReadyFor.has(key));
  useEffect(() => {
    if (sideReadyFor.has(key)) { setReady(true); return; }
    setReady(false);
    const w = window as any;
    let idle = 0;
    const go = () => { sideReadyFor.add(key); setReady(true); };
    const t = setTimeout(() => { if (w.requestIdleCallback) idle = w.requestIdleCallback(go, { timeout: 2000 }); else go(); }, 400);
    return () => { clearTimeout(t); if (idle) w.cancelIdleCallback?.(idle); };
  }, [key]);
  return ready;
}

/**
 * 0.17.3: one usage block for every tool - four tiles (the details of each in its tooltip, no extra lines), the
 * refresh in the section header, then the account's plan limits of the tool's provider as the same compact bars.
 */
function useSessionUsage(machine: string, s: SessionNode) {
  const [u, setU] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const load = () => { const id = ++request.current; setLoading(true); api(sessPath(machine, s.sessionId, '/usage')).then(r => { if (id === request.current) { setU(r); setErr(null); } }, e => { if (id === request.current) setErr(e.message); }).finally(() => { if (id === request.current) setLoading(false); }); };
  const ready = useContext(SideReady);
  useEffect(() => { setU(null); setErr(null); if (ready) load(); return () => { request.current++; }; }, [machine, s.sessionId, ready]); // eslint-disable-line
  useEffect(() => { if (s.state !== 'working' || !ready) return; const t = setInterval(load, 20000); return () => clearInterval(t); }, [s.state, machine, s.sessionId, ready]); // eslint-disable-line
  useEffect(() => { if (s.state === 'idle' && u) load(); }, [s.state]); // eslint-disable-line
  return { u, err, loading, load };
}

type TileDef = { k: string; v?: ReactNode; tip?: ReactNode; testId?: string };

function UsageSection({ tiles, loading, err, onRefresh, provider, profile, children }: { tiles: TileDef[] | null; loading: boolean; err: string | null; onRefresh: () => void; provider: string; profile?: string | null; children?: ReactNode }) {
  const ready = useContext(SideReady);
  const refresh = <button type="button" className="btn ghost icon sm psec-act" onClick={onRefresh} title="Refresh" aria-label="Refresh usage" data-testid="usage-refresh">{loading ? <span className="spinner" /> : <RefreshCw size={12} />}</button>;
  return (
    <Section id="usage" title="Usage" testId="usage" open action={refresh}>
      {err && <div className="err" style={{ fontSize: 12.5 }}>{err}</div>}
      {tiles && <div className="stat-grid" data-testid={tiles.some(t => t.v === undefined) ? 'usage-skeleton' : undefined}>
        {tiles.map(t => <div key={t.k} className="stat" data-testid={t.testId}>
          <div className={cls('v', t.v === undefined && 'skel-v')}>{t.v === undefined ? <span className="skel" /> : t.v}</div>
          <div className="k">{t.tip ? <Tip text={t.tip} wide testId={t.testId ? `tip-${t.testId}` : undefined}>{t.k}</Tip> : t.k}</div>
        </div>)}
      </div>}
      {children}
      {ready && <ProviderLimits provider={provider} profile={profile} />}
    </Section>
  );
}

const skelTiles = (keys: string[]): TileDef[] => keys.map(k => ({ k }));
/** Nothing counted yet: the same tiles with "-" (the reason in the tooltip) instead of a line of text. */
const emptyTiles = (keys: string[], why: string): TileDef[] => keys.map(k => ({ k, v: '-', tip: why }));

/** Token table for a tooltip: rows of [label, count, extra?, muted?]. */
function TokTable({ rows, extra }: { rows: [string, ReactNode, ReactNode?, boolean?][]; extra?: string }) {
  return (
    <table className="t tip-t">
      <thead><tr><th>Tokens</th><th className="num">count</th>{extra && <th className="num">{extra}</th>}</tr></thead>
      <tbody>{rows.map(([l, a, b, m]) => <tr key={l} className={m ? 'muted' : undefined}><td>{l}</td><td className="num">{a}</td>{extra && <td className="num">{b ?? ''}</td>}</tr>)}</tbody>
    </table>
  );
}

/** The same USD tile as Claude, with the provider's API-equivalent basis explicit. */
function providerUsd(cost: any): TileDef {
  return { k: 'USD', testId: 'usage-usd', v: cost?.usd == null ? '-' : <>{fmtUsd(cost.usd)}{cost.unknown || cost.estimatedModel || cost.cacheWriteEstimated ? '*' : ''}</>, tip: <>
    <div>Standard API price list equivalent of recorded tokens, including subagents where available. Not your subscription bill; paid tools, storage and speed tiers are excluded. Prices as of {cost?.priceDate || 'the current price list'}.</div>
    {cost?.usd == null && <div>No priced model usage available yet.</div>}
    {cost?.unknown > 0 && <div>* Partial total: {cost.unknown} requests have no known model or price.</div>}
    {cost?.estimatedModel && <div>* Estimated using the currently configured model: Antigravity does not record historical model names, so earlier model changes cannot be reconstructed.</div>}
    {cost?.cacheWriteEstimated && <div>* Cache writes use the 30-minute API rate; the log does not record cache lifetime.</div>}
    {cost?.models?.length > 0 && <table className="t tip-t"><thead><tr><th>Model</th><th className="num">USD</th></tr></thead><tbody>{cost.models.map((m: any) => <tr key={m.model}><td>{shortModel(m.model)}</td><td className="num">{fmtUsd(m.usd)}</td></tr>)}</tbody></table>}
  </> };
}

const usageKeys = ['tokens total', 'output', 'cache read', 'USD'];

function usageTiles(s: SessionNode, u: any): TileDef[] {
  if (isCodex(s)) {
    const c = u.codex;
    if (!c) return emptyTiles(usageKeys, 'No token counts in this session yet.');
    const t = c.total;
    return [
      { k: usageKeys[0], testId: 'codex-usage-total', v: fmtTok(tokTotal(t)), tip: <TokTable rows={[['input', fmtTok(t?.input)], ['of which cached', fmtTok(t?.cachedInput)], ['cache write', fmtTok(t?.cacheWriteInput)], ['output', fmtTok(t?.output)], ['of which reasoning', fmtTok(t?.reasoningOutput)]]} /> },
      { k: usageKeys[1], v: fmtTok(t?.output) }, { k: usageKeys[2], v: fmtTok(t?.cachedInput) }, providerUsd(c.cost),
      { k: 'this session · week', testId: 'codex-usage-week', v: c.week ? fmtTok(tokTotal(c.week.tokens)) : '-', tip: c.week ? `Since ${fmtTime(c.week.start)}, ${plural(c.week.requests || 0, 'request')}.` : 'No limit week known yet.' },
    ];
  }
  if (isAgy(s)) {
    const a = u.agy;
    if (!a) return emptyTiles(usageKeys, 'No token counts in this session yet.');
    return [
      { k: usageKeys[0], testId: 'agy-usage-total', v: fmtTok(a.tokens?.total), tip: `Input and output tokens of ${plural(a.modelSteps || 0, 'model step')}.` },
      { k: usageKeys[1], v: fmtTok(a.tokens?.output) }, { k: usageKeys[2], v: fmtTok(a.tokens?.cacheRead) }, providerUsd(a.cost),
    ];
  }
  const t = u.tokens;
  if (!t) return emptyTiles(usageKeys, 'No token counts in this session yet.');
  const keys = ['this session · week', 'this session · 5 h', 'LU total', 'USD'];
  // 0.24.4: a session of an account profile: its own account's week and 5 h window; 0.28.5: as % of that account's week
  // (calibrated from its own limit reading), in LU only while the account has no calibration
  const acct: string | null = u.profile || null;
  const pctNote = acct ? (u.calibration ? ` % of the ${acct} account's week, calibrated from that account's limit reading (1% = ${fmtTok(u.calibration.luPerPercent)} LU).` : noPct(acct)) : '';
  const models = [...u.main.models.map((m: any) => ({ ...m, sub: false })), ...u.subagents.models.map((m: any) => ({ ...m, sub: true }))];
  return [
    { k: usageKeys[0], v: fmtTok(t.in + t.out + t.cr + t.cw5 + t.cw1h) },
    { k: usageKeys[1], v: fmtTok(t.out) }, { k: usageKeys[2], v: fmtTok(t.cr) },
    { k: keys[3], testId: 'usage-usd', v: <>{fmtUsd(u.usd)}{u.usdUnknown ? '*' : ''}</>, tip: <><div style={{ marginBottom: models.length > 1 ? 6 : 0 }}>API price list equivalent of these tokens, for information only ({plural(u.messages, 'API message')}){u.usdUnknown ? '; * a model without a price' : ''}.</div>
      {models.length > 1 && <table className="t tip-t"><thead><tr><th>Model</th><th className="num">LU</th><th className="num">USD</th></tr></thead><tbody>{models.map((m: any, i: number) => <tr key={i}><td>{shortModel(m.model)}{m.sub ? ' (subagents)' : ''}</td><td className="num">{fmtTok(m.lu)}</td><td className="num">{fmtUsd(m.usd)}</td></tr>)}</tbody></table>}</> },
    { k: keys[0], testId: 'usage-week', v: fmtWindowShare(u.week), tip: <>This session in the current {acct ? <>limit week of the {acct} account</> : 'Max limit week'}{u.week ? <> (since the reset {fmtTime(u.week.since)}{u.weekEnd ? <> until {fmtTime(u.weekEnd)}</> : null})</> : null}: {u.week ? `${fmtTok(u.week.lu)} LU, ${plural(u.week.messages, 'API message')}` : 'no data'}.{pctNote}</> },
    { k: keys[1], testId: 'usage-5h', v: u.fiveHour ? fmtWindowShare(u.fiveHour) : u.fiveHourPending ? <span className="spinner" /> : '-', tip: u.fiveHour ? <>This session in the current 5-hour window ({fmtTime(u.fiveHour.start)} - {fmtTime(u.fiveHour.end)}): {fmtTok(u.fiveHour.lu)} LU, {plural(u.fiveHour.messages, 'message')}.{acct ? pctNote : ' Shown as % of the weekly limit.'}</> : u.fiveHourPending ? 'The 5-hour window is being computed.' : acct ? `No 5-hour window of the ${acct} account is known now.` : 'No 5-hour window is running now - the next one starts with the first API message on any machine.' },
    { k: keys[2], testId: 'usage-lifetime', v: fmtTok(u.lu), tip: <><div style={{ marginBottom: 6 }}>Limit units since the session started{u.pctWeekLu != null ? <> = {fmtPct(u.pctWeekLu)} of {acct ? <>the {acct} account's</> : 'the'} weekly limit</> : null} (earlier weeks included){u.subagents.lu > 0 ? <>; subagents {fmtTok(u.subagents.lu)} LU</> : null}.</div>
      <TokTable extra="LU" rows={[['input', fmtTok(u.tokens.in), fmtTok(u.luBy.input)], ['cache write', fmtTok((u.tokens.cw5 || 0) + (u.tokens.cw1h || 0)), fmtTok(u.luBy.cacheWrite)], ['cache read', fmtTok(u.tokens.cr), fmtTok(u.luBy.cacheRead)], ['output', fmtTok(u.tokens.out), fmtTok(u.luBy.output)], ['of which thinking', fmtTok(u.tokens.think), undefined, true]]} /></> },
  ];
}

const noPct = (acct: string) => ` The ${acct} account has no calibration yet (it needs a weekly limit reading of at least 5%), so this is shown in LU.`;

function Usage({ machine, s }: { machine: string; s: SessionNode }) {
  const { u, err, loading, load } = useSessionUsage(machine, s);
  useEffect(() => { if (!u?.fiveHourPending) return; const t = setTimeout(load, 12000); return () => clearTimeout(t); }, [u]);
  const provider = isCodex(s) ? 'openai' : isAgy(s) ? 'google' : 'anthropic';
  return <UsageSection tiles={u ? usageTiles(s, u) : err ? null : skelTiles(usageKeys)} loading={loading} err={err} onRefresh={load} provider={provider} profile={s.profile} />;
}

/**
 * Terminal screen of the session in a large popup (0.14.3; the narrow side panel cut it off): refreshed every 2 s while open.
 * Managed agy sessions accept guarded messages and slash commands.
 */
function TerminalModal({ machine, s, onClose, log = false }: { machine: string; s: SessionNode; onClose: () => void; log?: boolean }) {
  const [screen, setScreen] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const canType = isAgy(s) && s.managed && s.writable && !!s.pid;
  const blocked = s.state !== 'idle' || !!s.dialog;
  const send = async () => {
    if (!text.trim() || sending || blocked) return;
    setSending(true);
    try {
      const r: any = await api(sessPath(machine, s.sessionId, '/send'), { body: { text, queue: false } });
      setText('');
      if (r.draft) toast(`Previous terminal draft saved: ${r.draft}`, 'info', 8000);
      load();
    } catch (e: any) { toast(`Not sent: ${e.message}`, 'error'); }
    finally { setSending(false); }
  };
  const load = () => api(sessPath(machine, s.sessionId, '/capture?lines=200')).then((r: any) => setScreen(r.screen), (e: any) => setScreen(`error: ${e.message}`));
  useEffect(() => { load(); const t = setInterval(load, 2000); return () => clearInterval(t); }, [machine, s.sessionId]); // eslint-disable-line
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => { const el = box.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [screen]);
  return (
    <Modal title={log ? <>Event log <span className="faint" style={{ fontSize: 12 }}>Codex app-server, this thread</span></> : <>Terminal <span className="faint mono" style={{ fontSize: 12 }}>{s.tmux?.session}</span></>} onClose={onClose} cls={canType ? "term-modal term-input-modal" : "term-modal"}>
      <div ref={box} className="capture term" data-testid="terminal" onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30; }}>{screen ?? '…'}</div>
      {canType && <div style={{ paddingTop: 12 }} data-testid="agy-terminal-input">
        <label htmlFor="agy-terminal-text">Message or /command</label>
        <textarea id="agy-terminal-text" className="input" rows={2} value={text} onChange={e => setText(e.target.value)} disabled={sending || blocked} placeholder="Type a message or an agy /command…" />
        <div className="row" style={{ marginTop: 8 }}>
          <span className="faint">{s.dialog ? 'Answer the permission in the session panel first.' : blocked ? 'Wait until Antigravity is ready for input.' : 'Send submits the text to Antigravity.'}</span>
          <button className="btn primary" style={{ marginLeft: 'auto' }} onClick={send} disabled={!text.trim() || sending || blocked} data-testid="agy-terminal-send">{sending ? 'Sending…' : 'Send'}</button>
        </div>
      </div>}
    </Modal>
  );
}

/** Collapsible panel section (0.14.3): collapsed by default (Usage open), remembered in the browser per section. */
/** One entry of the session actions' "more" menu. */
type MoreItem = { label: string; icon: ReactNode; onClick: () => void; disabled?: boolean; title?: string; testId?: string };

/**
 * 0.16.15: the session actions - the main buttons (Clear, Close) big and side by side, the rest (Restart, Interrupt,
 * Terminal, Log) behind a "more" button; the menu closes on a pick, an outside click and Escape.
 */
function ActionBar({ main, more, moreBusy }: { main: ReactNode; more: (MoreItem | false | null | undefined | 0 | '')[]; moreBusy?: boolean }) {
  const items = more.filter(Boolean) as MoreItem[];
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', out); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', out); window.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <div className="sess-actions" data-testid="session-actions">
      {main}
      {items.length > 0 && <div className="more-wrap" ref={ref}>
        <button type="button" className={cls('btn big icon more-btn', open && 'active')} aria-haspopup="menu" aria-expanded={open} title={items.map(i => i.label).join(', ')} onClick={() => setOpen(v => !v)} data-testid="session-more">{moreBusy ? <span className="spinner" /> : <MoreHorizontal size={18} />}</button>
        {open && <div className="ctx-menu more-menu" role="menu" data-testid="session-more-menu">
          {items.map(i => <button key={i.label} role="menuitem" disabled={i.disabled} title={i.title} data-testid={i.testId} onClick={() => { setOpen(false); i.onClick(); }}>{i.icon} {i.label}</button>)}
        </div>}
      </div>}
    </div>
  );
}

/** `action`: a small button at the right of the header (0.17.3: the usage refresh - before it took a line of its own). */
function Section({ id, title, testId, open = false, action, children }: { id: string; title: ReactNode; testId?: string; open?: boolean; action?: ReactNode; children: ReactNode }) {
  const st = useSyncExternalStore(subscribeTree, getTreeState);
  const key = `panel:${id}`;
  const closed = isCollapsed(st, key, !open);
  return (
    <div className={cls('psec', 'psec-c', closed && 'closed')} data-testid={testId} data-open={closed ? '0' : '1'}>
      <h3><button type="button" className="psec-t" aria-expanded={!closed} onClick={() => toggleNode(key, !open)}><ChevronRight size={13} className="chev" />{title}</button>{!closed && action}</h3>
      {!closed && children}
    </div>
  );
}

/**
 * Live settings changes and restarts of a session (shared by the session panel and the header's dropdown chips):
 * `/set` with the usual confirmations, a restart when the change can't be made live.
 */
/** Session details (recipe): one request for the callers of the same moment (0.16.14: the header and the side panel
 * both use useSessionSettings - every open of a session asked the agent twice). */
const detailsShared = new Map<string, { at: number; p: Promise<any> }>();
function sessionDetails(machine: string, sid: string, deps: string): Promise<any> {
  const key = `${machine}/${sid}/${deps}`;
  const hit = detailsShared.get(key);
  if (hit && Date.now() - hit.at < 2000) return hit.p;
  const p = api(sessPath(machine, sid));
  detailsShared.set(key, { at: Date.now(), p });
  if (detailsShared.size > 50) for (const k of detailsShared.keys()) { detailsShared.delete(k); if (detailsShared.size <= 50) break; }
  p.catch(() => detailsShared.delete(key));
  return p;
}

export function useSessionSettings(machine: string, s: SessionNode, curModel: string, curMode: string, info?: any) {
  const [busy, setBusy] = useState<string | null>(null);
  /** a /set in flight (the state above lags a render behind a quick second pick) */
  const setBusyRef = useRef(false);
  /** change in progress: which button (highlighted with a spinner, the rest disabled) */
  const [pending, setPending] = useState<{ k: string; v: string } | null>(null);
  const [last, setLast] = useState<string | null>(null);
  /** "change via restart": clicking a button restarts the session with that change instead of a live change */
  const [viaRestart, setViaRestart] = useState(false);
  const [recipe, setRecipe] = useState<any>(null);
  useEffect(() => { setLast(null); setPending(null); }, [s.sessionId]);
  useEffect(() => { sessionDetails(machine, s.sessionId, `${s.managed}/${s.model}/${s.effort}/${s.permissionMode}/${s.role}`).then((r: any) => setRecipe(r.recipe), () => setRecipe(null)); }, [machine, s.sessionId, s.managed, s.model, s.effort, s.permissionMode, s.role]);

  const live = s.writable;
  const busyState = s.state === 'working' || s.state === 'permission';

  /** The restart call itself (0.15.2: also used without the dialog by the Antigravity header chips on an idle session). */
  const restartNow = async (ch: any, restoreDraft = false) => {
    setBusy('restart');
    try {
      const res: any = await api(sessPath(machine, s.sessionId, '/restart'), { body: { changes: ch, confirm: true, restoreDraft } });
      const started = res.started || (res.tool === 'codex' && res.restarted === true);
      setLast(started ? `Restart OK (${Math.round((res.ms || 0) / 100) / 10} s)${res.draft ? ', draft kept' : ''}` : `Restart: the session did not confirm the start${res.needsTrust ? ' (trust prompt)' : ''}`);
      toast(started ? 'Session restarted' : 'Restart without start confirmation', started ? 'ok' : 'error');
    } catch (e: any) { toast(`Restart failed: ${e.message}`, 'error'); setLast(`error: ${e.message}`); }
    finally { setBusy(null); }
  };

  const restart = async (ch: any, reason?: string) => {
    // 0.23.29: a change picked in a menu (model, effort, mode, Remote Control) of a Longhall session is the decision -
    // no second confirmation; the restart waits for the turn as before. Only the Restart button and sessions Longhall
    // did not start still ask.
    if (s.managed && Object.keys(ch).length) {
      if (busyState) toast(`${reason ? `${reason} ` : ''}Restarting when the turn ends.`, 'info', 5000);
      await restartNow(ch);
      return;
    }
    const r = await confirmDialog({
      title: 'Restart session', warn: !s.managed,
      body: <>{reason && <p style={{ marginTop: 0 }}>{reason}</p>}The session will be stopped and started again from its recipe with <code>{isAgy(s) ? '--conversation' : '--resume'}</code> (same conversation){Object.keys(ch).length ? <>, changes: <b>{Object.entries(ch).map(([k, v]) => `${k} = ${v}`).join(', ')}</b></> : null}. Longhall waits until the session is idle.{!s.managed && <><br /><br />This is your terminal session{s.tmux ? ` (tmux ${s.tmux.session})` : ''} and it may be in use from your phone. Longhall opens a new window with a shell and adopts it as a managed session.</>}</>,
      confirmLabel: 'Restart', danger: !s.managed,
      requireCheck: !s.managed ? 'I understand I am restarting my own session that Longhall did not start' : undefined,
      optionCheck: 'Paste the input draft back afterwards',
    });
    if (!r.ok) return;
    await restartNow(ch, !!r.option);
  };

  /**
   * Clicking a setting button = one live change (`/set`) with the usual confirmations: unmanaged session -> confirmation,
   * model not in the menu -> restart dialog, session working -> restart offered instead.
   */
  // 0.16.11: a pick made while another change is still being applied waits for it (the last pick per setting wins);
  // before it was dropped without a word
  const waiting = useRef(new Map<'model' | 'effort' | 'permissionMode', string>());
  const applyRef = useRef<(k: 'model' | 'effort' | 'permissionMode', v: string) => Promise<void>>(async () => {});
  const runWaiting = () => {
    const next = waiting.current.entries().next();
    if (next.done) return;
    const [k, v] = next.value;
    waiting.current.delete(k);
    setTimeout(() => { void applyRef.current(k, v); }, 0);
  };
  const apply = async (k: 'model' | 'effort' | 'permissionMode', v: string) => {
    if (busy || setBusyRef.current) {
      waiting.current.delete(k);
      waiting.current.set(k, v);
      toast(`${k === 'permissionMode' ? 'Mode' : k === 'model' ? 'Model' : 'Effort'} ${v} - applies when the current change is done`, 'info', 3000);
      return;
    }
    const live = k === 'model' ? curModel : k === 'effort' ? (s.effort || '') : curMode;
    // 0.15.3: the queued pick counts as the current value; picking the live value again cancels the queued one
    const queued = s.pendingSet?.changes?.[k];
    const cur = queued || live;
    if (v === cur) { runWaiting(); return; }
    const changes = { [k]: v };
    if (viaRestart) { await restart(changes); return; }
    const queueing = busyState && canQueueSet(info);
    // agents before 0.15.3 change only at rest: a working session is restarted with the change (after a confirmation)
    if (busyState && !queueing) { await restart(changes, 'The session is working and the agent on this machine (before 0.15.3) changes settings only when idle. The restart waits until the session finishes its turn.'); return; }
    if (!(await confirmUnmanaged(machine, s, 'The settings change (/model, /effort, Shift+Tab)'))) { runWaiting(); return; }
    setBusy('set'); setPending({ k, v }); setBusyRef.current = true;
    try {
      const res: any = await api(sessPath(machine, s.sessionId, '/set'), { body: { ...changes, confirm: !s.managed } });
      if (res.queued) {
        setLast(res.pendingSet ? `queued: ${Object.entries(res.pendingSet.changes || {}).map(([a, b]) => `${a} ${b}`).join(', ') || 'nothing (back to the live value)'}` : 'queued change cancelled');
        if (res.pendingSet && Object.keys(res.pendingSet.changes || {}).length) toast(res.dialog ? 'Queued - applies when the dialog in the terminal is closed' : 'Queued - applies when the current turn ends', 'info', 3000);
        return;
      }
      const parts: string[] = [];
      if (res.model) parts.push(`model ${res.model.verified ? 'OK' : 'unconfirmed'}`);
      if (res.effort) parts.push(`effort ${res.effort.verified ? 'OK' : `unconfirmed (${res.effort.observed ?? '?'})`}`);
      if (res.permissionMode) parts.push(`mode ${res.permissionMode.verified ? 'OK' : `unconfirmed (${res.permissionMode.observed ?? '?'})`}`);
      setLast(parts.join(', '));
      if (res.needsRestart) { setBusy(null); setPending(null); await restart(changes, k === 'model' ? `Model "${v}" can't be switched live (it is not in the /model menu).` : `This change (${k} = ${v}) can't be made live.`); }
      else toast(res.model?.reread ? 'Model changed - the next reply reads the whole conversation again with it (slower, more tokens)' : 'Settings changed', 'ok', res.model?.reread ? 6000 : 2500);
    } catch (e: any) {
      if (e instanceof ApiError && e.code === 'STATE') toast(`Not changed: ${e.message}`, 'error');
      else toast(`Error: ${e.message}`, 'error');
      setLast(`error: ${e.message}`);
    } finally { setBusy(null); setPending(null); setBusyRef.current = false; runWaiting(); }
  };
  applyRef.current = apply;
  // a pick waiting for another action (a restart in progress) runs when it is done
  useEffect(() => { if (!busy && !setBusyRef.current) runWaiting(); }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const customModelPick = async () => {
    const r = await confirmDialog({ title: 'Other model', body: 'Full model name (e.g. claude-sonnet-5-5). A model not in the /model menu requires a session restart - Longhall will ask for confirmation.', input: { placeholder: 'claude-…', initial: '' }, confirmLabel: 'Change' });
    const v = String(r.value || '').trim();
    if (r.ok && v) apply('model', v);
  };
  /** Drops the queued changes and a "needs a restart" note (0.15.3). */
  const clearQueued = async () => {
    try { await api(sessPath(machine, s.sessionId, '/set'), { body: { clearPending: true, confirm: !s.managed } }); }
    catch (e: any) { toast(`Error: ${e.message}`, 'error'); }
  };
  return { busy, setBusy, pending, last, setLast, viaRestart, setViaRestart, recipe, live, busyState, restart, restartNow, apply, customModelPick, clearQueued };
}

/** Uses the existing recipe/role routes; assigning a coordinator never closes another session. */
function SessionRoleSettings({ machine, s }: { machine: string; s: SessionNode }) {
  const codex = isCodex(s);
  const editable = s.managed && !s.adopted && s.writable && !s.stale && s.state !== 'restarting' && s.state !== 'ended' && (!isAgy(s) || agentHas(s, 'agy-role')) && (!codex || agentHas(s, 'codex-role'));
  const ready = useContext(SideReady);
  const { roles, loading: rolesLoading, error } = useRoles(editable && ready ? machine : null);
  const loading = rolesLoading || (editable && !ready);
  const style = useNameStyle();
  const [value, setValue] = useState(s.role || '');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const inFlight = useRef(false);
  useEffect(() => { setValue(s.role || ''); }, [machine, s.sessionId, s.role]);
  useEffect(() => { setResult(''); }, [machine, s.sessionId]);
  const apply = async () => {
    if (!editable || !value || value === s.role || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const choice = await confirmDialog({ title: 'Change session role', confirmLabel: codex ? 'Set role' : 'Restart with role',
        body: <><p>Set this session's role to <b>{value}</b>. {codex ? 'Routing changes immediately. Role instructions accompany the next new turn; a separate, confirmed restart is needed to keep them through context compaction in an already loaded thread.' : 'The session restarts with the same conversation after its turn finishes. The selected role supplies its instructions and any configured permission rules.'}</p><p>The selected active Jarl receives coordinator reports. Assigning this role does not replace that selection. Until a coordinator is chosen, the jarl alias requires a single managed Jarl on the machine. With no Jarl the alias fails; with several it reports a conflict. Choosing a coordinator never grants a relay token or answers approvals.</p></> });
      if (!choice.ok) return;
      const res: any = await api(sessPath(machine, s.sessionId, codex ? '/set' : '/restart'), { body: codex ? { role: value } : { changes: { role: value }, confirm: true } });
      setResult(codex ? res.note || `Role set to ${value}.` : res.started ? `Restarted with role ${value}.` : 'Restart returned without start confirmation; check the session.');
      toast(codex ? 'Role saved' : res.started ? 'Role applied by restart' : 'Restart without start confirmation', codex || res.started ? 'ok' : 'error');
    } catch (e: any) { setResult(`Not changed: ${e.message}`); toast(`Role change failed: ${e.message}`, 'error'); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return <Section id="role-settings" title="Role" testId="role-settings">
    {editable ? <><label htmlFor="session-role-choice">Session role</label><select id="session-role-choice" className="input" data-testid="session-role-choice" value={value} disabled={busy || loading} onChange={e => setValue(e.target.value)}>
      <option value="" disabled>Select a role</option>
      {s.role && !roles.some(r => r.name === s.role) && <option value={s.role}>{s.role}</option>}
      {roles.map(r => <option key={r.name} value={r.name} disabled={!!r.error || (isAgy(s) && !!r.permissions)} title={isAgy(s) && r.permissions ? 'This role sets permission rules, which Antigravity sessions do not apply' : undefined}>{roleName(r, style)} ({r.name})</option>)}
    </select><p className="hint">The role supplies Jarl instructions. Use Make active Jarl to choose the main coordinator; other sessions can keep the same role.</p>
      <button className="btn sm" data-testid="session-role-apply" disabled={busy || !value || value === s.role || loading || !!error} onClick={apply}>{busy ? 'Saving…' : codex ? 'Set role' : 'Restart with role…'}</button>
      {error && <p className="hint err">{error}</p>}</> : <p className="hint">{isAgy(s) && s.managed && !agentHas(s, 'agy-role') ? 'Role changes require an agent with Antigravity role support (0.18.29 or later).' : codex && s.managed && !agentHas(s, 'codex-role') ? 'Role changes require an agent with codex-role support (0.18.6 or later).' : 'Role changes are available for active, writable sessions created by Longhall.'}</p>}
    <MakeActiveJarl machine={machine} session={s} />
    {result && <p className="hint" role="status" data-testid="session-role-result">{result}</p>}
  </Section>;
}

export function SessionPanel({ node, s, onClose }: { node: MachineNode; s: SessionNode; onClose: () => void }) {
  const machine = node.name;
  const sideReady = useSideReady(`${machine}/${s.sessionId}`);
  // the "persistent" model (recipe / start flags), not the last turn's model (in plan mode Claude Code plans on Sonnet)
  const baseModel = s.configuredModel || s.model;
  const roleText = sessionRoleName(s, useNameStyle()).text;
  const curModel = modelAlias(baseModel);
  const curMode = s.permissionMode === 'manual' ? 'default' : s.permissionMode || '';
  const { busy: localBusy, setBusy, pending, last, setLast, viaRestart, setViaRestart, recipe, live, busyState, restart, restartNow, apply, customModelPick } = useSessionSettings(machine, s, curModel, curMode);

  const busy = s.state === 'restarting' ? 'restart' : localBusy;
  const [term, setTerm] = useState(false);
  const kill = async () => { setBusy('kill'); try { await endSession(machine, s); } finally { setBusy(null); } };

  const canKill = canEnd(s);
  // a second /clear right after the first (an Enter on the still focused button) multiplied the session (0.14.2)
  const justCleared = !!(s.cleared?.pending && s.cleared.at && Date.now() - Date.parse(s.cleared.at) < 60e3);
  const codex = isCodex(s);
  const agy = isAgy(s);
  const reopen = s.state === 'ended';
  const restartLabel = reopen ? 'Reopen' : 'Restart';
  const restartThread = async () => {
    const choice = await confirmDialog({
      title: `${restartLabel} Codex thread`, confirmLabel: restartLabel,
      body: reopen ? "Longhall reloads this conversation with its current settings." : `Codex releases the thread, then reloads this conversation with its current settings. This can take about a minute.${busyState ? ' The running turn is interrupted.' : ''}`,
    });
    if (!choice.ok) return;
    setLast(null);
    try {
      await restartCodexThread(machine, s.sessionId);
      toast(reopen ? 'Codex thread reopened' : 'Codex thread restarted', 'ok');
      setLast(`${restartLabel} OK`);
    } catch (e: any) {
      toast(`${restartLabel} failed: ${e.message}`, 'error');
      setLast(`error: ${e.message}`);
    }
  };
  const clearBtn = (off: boolean, title: string) => <button className="btn big primary" disabled={!!busy || off} title={title} onClick={async e => { e.currentTarget.blur(); setBusy('clear'); try { await clearSession(machine, s); } finally { setBusy(null); } }} data-testid="clear">{busy === 'clear' ? <span className="spinner" /> : <Eraser size={16} />} Clear</button>;
  const closeBtn = canKill && <button className="btn big danger strong" disabled={!!busy} onClick={kill} data-testid="kill">{busy === 'kill' ? <span className="spinner" /> : <Trash2 size={16} />} Close</button>;
  const interruptItem: MoreItem = { label: 'Interrupt', icon: <Square size={13} />, title: 'Send Escape to the running turn', testId: 'interrupt', onClick: async () => { if (await confirmUnmanaged(machine, s, 'The interrupt (Escape)')) api(sessPath(machine, s.sessionId, '/interrupt'), { body: { confirm: !s.managed } }).catch(e => toast(e.message, 'error')); } };
  // 0.17.4: a session Longhall did not start (a Codex Desktop thread, agy or claude in your own terminal) is taken over
  // after a confirmation - from then it is a Longhall session with every action of the panel
  const takeKind = sessionTakeover(node, s);
  const takeover = async () => {
    const where = s.tmux ? <> (tmux <code>{s.tmux.session}</code>)</> : null;
    const owner = codexOwner(s);
    const r = await confirmDialog(takeKind === 'codex' ? {
      title: 'Take over this Codex thread?', warn: true, confirmLabel: 'Take over',
      body: <>Longhall continues this thread in its own Codex app-server with the thread's settings ({s.model || 'default model'}, approvals {s.codex?.approvalPolicy || '-'}, sandbox {s.codex?.sandbox ? SANDBOX_LABEL[s.codex.sandbox] || s.codex.sandbox : '-'}). Close it in {owner} first and do not continue it there afterwards: one thread must not be driven by two apps at once, both would write to the same conversation.<br /><br />Then it is a Longhall thread: messages, Clear, Close, Restart, rename and settings work here.</>,
      requireCheck: `The thread is closed in ${owner}`,
    } : takeKind === 'agy' ? {
      title: 'Take over this Antigravity session?', warn: true, confirmLabel: 'Take over',
      body: <>agy in your terminal{where} is stopped (the terminal keeps its shell) and started again in Longhall's own tmux session with the same conversation (<code>--conversation</code>), model, effort and mode. A draft typed in that terminal is lost.<br /><br />Then it is a Longhall session: Clear, Close, Restart, settings and permission decisions work here.</>,
      requireCheck: 'I am not using agy in that terminal now',
    } : {
      title: 'Take over this session?', warn: true, confirmLabel: 'Take over', danger: true,
      body: <>The session moves into its own Longhall tmux session with the same conversation (<code>--resume</code>); the pane in your terminal{where} is closed. Longhall waits until it is idle. It may be in use from your phone - Remote Control stays as it was.<br /><br />Then it is a Longhall session: Close works here too.</>,
      requireCheck: 'I understand I am taking over my own session that Longhall did not start',
    });
    if (!r.ok) return;
    setBusy('takeover');
    try {
      const res: any = await api(sessPath(machine, s.sessionId, '/restart'), { body: { changes: {}, confirm: true, takeover: true } });
      toast(res.takenOver === false ? 'Already a Longhall session' : "Taken over - it is a Longhall session now", 'ok', 4000);
      if (res.newSessionId && res.newSessionId !== s.sessionId) replaceRoute(href.session(machine, res.newSessionId));
    } catch (e: any) { toast(`Not taken over: ${e.message}`, 'error', 9000); }
    finally { setBusy(null); }
  };
  const takeBtn = takeKind && <button className="btn big primary" disabled={!!busy || (takeKind !== 'claude' && busyState)} title={busyState && takeKind !== 'claude' ? 'Take over when it is idle' : 'Make it a Longhall session (after a confirmation)'} onClick={takeover} data-testid="takeover">{busy === 'takeover' ? <span className="spinner" /> : <Hand size={16} />} Take over</button>;
  const terminalItem: MoreItem = { label: 'Terminal', icon: <MonitorDot size={14} />, testId: 'terminal-open', title: agy && s.managed ? 'Terminal screen and guarded input' : "The session's terminal screen (view only)", onClick: () => setTerm(true) };

  return (
    <aside className="panel" data-testid="session-panel">
      <div className="panel-head"><h2>Session</h2><button className="btn ghost icon sm" onClick={onClose} aria-label="Close panel"><X size={16} /></button></div>
      {/* 0.16.15: Clear and Close are the two big buttons; restart, interrupt, terminal and the Codex log sit in the "more" menu */}
      {codex && ((s.writable && (busyState || (s.managed && codexControl(s)))) || takeKind) && <div className="psec actions-sec" data-testid="codex-actions">
        <ActionBar moreBusy={busy === 'restart'} main={<>
          {takeBtn}
          {s.managed && codexControl(s) && s.state !== 'ended' && clearBtn(busyState, busyState ? 'Clear works when the thread is idle' : 'A new Codex thread in the same directory with the same settings and name; this one is closed')}
          {closeBtn}
        </>} more={[
          s.managed && codexControl(s) && { label: restartLabel, icon: <RotateCcw size={14} />, testId: 'restart', disabled: !!busy, title: reopen ? 'Open the closed thread again with its settings (same conversation)' : 'Unload the thread and resume it with its settings (same conversation)', onClick: restartThread },
          busyState && { label: 'Interrupt', icon: <Square size={13} />, testId: 'codex-panel-interrupt', title: 'Interrupt the running turn', onClick: () => { api(sessPath(machine, s.sessionId, '/interrupt'), { body: {} }).then(() => toast('Interrupt sent', 'info', 2000), e => toast(e.message, 'error')); } },
          // 0.16.3: a Codex thread has no terminal - its event log (turns, commands, approvals, errors, Longhall actions)
          s.managed && agentHas(s, 'codex-log') && { label: 'Log', icon: <ScrollText size={14} />, testId: 'codex-log-open', title: 'What the app-server reported for this thread (view only)', onClick: () => setTerm(true) },
        ]} />
        {(busy === 'restart' || s.codex?.restarting) ? <div role="status" className="result muted">Restarting Codex… Waiting for the thread to reload.</div>
          : s.codex?.restartedAt && <div className="result muted">Last restarted {fmtTime(s.codex.restartedAt)}</div>}
        {last && <div className="result muted" data-testid="set-result">{last}</div>}</div>}
      {agy && (s.managed || s.state === 'working' || takeKind) && <div className="psec actions-sec" data-testid="agy-actions">
        <ActionBar moreBusy={busy === 'restart'} main={<>
          {takeBtn}
          {/* 0.16.3: /clear in the agy terminal - a new conversation in the same process; the panel moves to it */}
          {s.managed && s.writable && s.pid && agentHas(s, 'agy-clear') && clearBtn(busyState, busyState ? 'Clear works when the session is idle' : 'Clear the context (/clear in agy): a new conversation in the same terminal; this one stays in the history')}
          {closeBtn}
        </>} more={[
          s.managed && { label: 'Restart', icon: <RotateCcw size={14} />, testId: 'restart', disabled: !!busy, title: 'agy is stopped and started again with --conversation <id> (same conversation)', onClick: () => restart({}, 'agy is stopped and started again with --conversation <id> (same conversation).') },
          s.state === 'working' && s.writable && interruptItem,
          !!(s.tmux && s.pid) && terminalItem,
        ]} />
        {last && <div className="result muted" data-testid="set-result">{last}</div>}</div>}
      {/* 0.26.17 (owner via Jarl, 6.12): an ended session Longhall started resumes its conversation in a new tmux session */}
      {!codex && !agy && !s.tmux && !s.pid && s.managed && !s.adopted && agentHas(s, 'resume-ended') && <div className="psec actions-sec" data-testid="resume-sec">
        <button className="btn primary" data-testid="resume" disabled={!!busy} title="Start claude with --resume in a new tmux session: the same conversation and settings" onClick={() => void restartNow({})}><Play size={14} /> {busy === 'restart' ? 'Resuming…' : 'Resume'}</button>
        <div className="result muted">The session ended. Resume continues the same conversation in a new tmux session.</div>
        {last && <div className="result muted" data-testid="set-result">{last}</div>}
      </div>}
      {!codex && !agy && !s.tmux && s.pid && <div className="psec" data-testid="no-tmux-note"><div className="result muted">Session in Terminal.app (outside tmux) - view only; to control it (settings, restart, messages), run it in tmux.</div></div>}
      {!codex && !agy && s.tmux && <div className="psec actions-sec">
        <ActionBar moreBusy={busy === 'restart'} main={<>
          {s.writable && clearBtn(busyState || justCleared, busyState ? '/clear works when the session is idle' : justCleared ? 'Just cleared - name the session first' : 'Clear the context (/clear) - then name the session or close it')}
          {closeBtn}
          {takeBtn}
          {!canKill && !takeKind && <Tip text={s.managed ? 'Adopted session - only sessions started by Longhall can be closed here.' : 'Only sessions started by Longhall can be closed here (this one runs in your own terminal or tmux session).'} testId="kill-info" />}
        </>} more={[
          { label: 'Restart', icon: <RotateCcw size={14} />, testId: 'restart', disabled: !!busy, title: 'Stop claude and resume the same conversation', onClick: () => restart({}) },
          s.state === 'working' && interruptItem,
          !!s.pid && terminalItem,
        ]} />
        {/* model / effort / mode are changed with the dropdown chips in the session header (0.14.1) */}
        {last && <div className="result muted" data-testid="set-result">{last}</div>}
      </div>}
      <SideReady.Provider value={sideReady}>
      <SessionRoleSettings key={`${machine}/${s.sessionId}`} machine={machine} s={s} />
      <Usage key={machine + s.sessionId} machine={machine} s={s} />
      {node.info?.features?.includes('session-skills') && <Section id="skills" title="Session skills" testId="session-skills">{sideReady && <SessionSkills machine={machine} sessionId={s.sessionId} />}</Section>}
      </SideReady.Provider>
      <Section id="relays" title="Decision relays" testId="decision-relays-sec"><DecisionRelays machine={machine} sessionId={s.sessionId} bare /></Section>
      <Section id="info" title="Info">
        <div className="kv">
          <div>machine</div><div>{machine}</div>
          <div>directory</div><div className="mono">{homeShort(s.groupCwd || s.cwd)}</div>
          {s.groupCwd && s.cwd && s.groupCwd !== s.cwd && <><div>shell now in</div><div className="mono faint">{homeShort(s.cwd)}</div></>}
          <div>sessionId</div><div className="mono">{s.sessionId.slice(0, 18)}… <button className="btn ghost icon sm" onClick={() => copy(s.sessionId)} title="Copy"><Copy size={11} /></button></div>
          {codex ? <>
          <div>tool</div><div>Codex{s.codex?.version ? ` ${s.codex.version}` : ''}</div>
          <div>owner</div><div data-testid="codex-owner">{s.codex?.owner === 'longhall' ? 'Longhall' : codexOwner(s)}{s.writable ? '' : ' (read-only here)'}</div>
          {s.codex?.originator && <><div>originator</div><div>{s.codex.originator}</div></>}
          <div>sandbox</div><div>{s.codex?.sandbox ? SANDBOX_LABEL[s.codex.sandbox] || s.codex.sandbox : '-'}</div>
          <div>approval</div><div>{s.codex?.approvalPolicy || '-'}</div>
          {(s.codex?.agentPath || s.codex?.agentNickname) && <><div>subagent</div><div className="mono">{[s.codex?.agentNickname, s.codex?.agentPath].filter(Boolean).join(' ')}</div></>}
          {s.parentId && <><div>parent thread</div><div><a className="mono" href={href.session(machine, s.parentId)} data-testid="codex-parent-link">{s.parentId.slice(0, 13)}…</a></div></>}
          <div>loaded</div><div>{s.codex?.loaded ? 'yes (in the app-server)' : 'no'}</div>
          <div>state from</div><div>{s.stateSource}</div>
          </> : agy ? <>
          <div>tool</div><div>Antigravity (agy)</div>
          <div>started by</div><div>{s.managed ? 'Longhall' : 'your terminal (unmanaged)'}</div>
          <div>conversation</div><div className="mono">{s.agy?.conversationId ? <>{s.agy.conversationId.slice(0, 13)}… <button className="btn ghost icon sm" onClick={() => copy(s.agy!.conversationId!)} title="Copy (agy --conversation <id>)"><Copy size={11} /></button></> : <span className="faint">none yet</span>}</div>
          {s.agy?.title && <><div>title (agy)</div><div>{s.agy.title}</div></>}
          <div>tmux</div><div className="mono">{s.tmux ? `${s.tmux.session}:${s.tmux.window} ${s.tmux.pane}` : '-'}</div>
          <div>process</div><div>{s.pid ?? '-'}</div>
          <div>state from</div><div>{s.stateSource === 'screen' ? 'terminal screen' : s.stateSource === 'summary' ? 'agy conversation index' : s.stateSource}</div>
          </> : <>
          <div>tmux</div><div className="mono">{s.tmux ? `${s.tmux.session}:${s.tmux.window} ${s.tmux.pane}` : '-'}</div>
          <div>process</div><div>{s.pid ?? '-'}</div>
          <div>managed</div><div>{s.managed ? (s.adopted ? 'yes (adopted by restart)' : 'yes (Longhall)') : 'no (your session)'}</div>
          <div>state from</div><div>{s.stateSource === 'hook' ? 'Longhall hooks' : s.stateSource === 'registry' ? 'Claude Code registry' : s.stateSource}</div>
          <div>Remote Control</div><div>{s.remoteControl ? 'yes' : 'no'}</div>
          <div>Claude Code</div><div>{s.claudeVersion || '-'}</div>
          </>}
          <div>model</div><div>{s.configuredModel || s.model || '-'}</div>
          <div>effort</div><div>{s.effort || '-'}</div>
          {!codex && <><div>mode</div><div>{s.permissionMode ? (agy ? AGY_MODE_LABEL[s.permissionMode] || s.permissionMode : MODE_LABEL[s.permissionMode === 'manual' ? 'default' : s.permissionMode] || s.permissionMode) : '-'}</div></>}
          <div>activity</div><div>{ago(s.lastActivity)}</div>
          <div>role</div><div className="faint" data-testid="session-role">{s.role ? roleText !== s.role ? <>{roleText} <span className="mono">({s.role})</span></> : s.role : '-'}</div>
        </div>
      </Section>
      {recipe && <Section id="recipe" title="Recipe"><pre className="pre" style={{ fontSize: 11 }}>{JSON.stringify(recipe, null, 2)}</pre></Section>}
      {term && <TerminalModal machine={machine} s={s} log={codex} onClose={() => setTerm(false)} />}
    </aside>
  );
}
