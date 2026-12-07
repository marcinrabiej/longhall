// Order details: brief, result (report), live session, usage, events; start, restart, close, cancel, move.
import { useEffect, useState } from 'react';
import { Menu, Play, RotateCcw, CheckCircle2, XCircle, ExternalLink, RefreshCw, KanbanSquare, FlaskConical, CalendarClock, Pencil } from 'lucide-react';
import { api } from '../api';
import { useStore, toast, upsertOrder, setTitle } from '../store';
import type { Order, OrderEvent } from '../types';
import { href } from '../router';
import { ago, fmtTime, fmtPct, fmtTok, fmtUsd, homeShort, shortModel, MODE_LABEL, STATE_LABEL } from '../util';
import { Markdown } from './Markdown';
import { StateBadge } from './Badges';
import { confirmDialog } from './Dialog';
import { COLUMNS, STATUS_LABEL, CREATED_BY_LABEL, sessionOf } from './BoardPage';
import { RoleChip } from './RoleChip';

const EVENT_LABEL: Record<string, string> = {
  created: 'created', started: 'started', restarted: 'new session', session_restarted: 'session restart', new_session: 'new session',
  start_failed: 'start failed', auto: 'automatic', moved: 'moved manually', closed: 'closed', cancelled: 'cancelled', updated: 'updated',
};
const statusLabel = (s: string | null) => (s && STATUS_LABEL[s]) || s || '';

function eventText(e: OrderEvent): string {
  const d = e.data || {};
  const parts: string[] = [];
  if (d.reason) parts.push(d.reason);
  if (d.note) parts.push(`"${d.note}"`);
  if (e.type === 'started' || e.type === 'restarted') parts.push(`session ${String(d.sessionId || '').slice(0, 8)}${d.tmux ? ` (tmux ${d.tmux})` : ''}${d.model ? `, ${d.model}` : ''}${d.effort ? `/${d.effort}` : ''}${d.roleMode ? `, role: ${d.roleMode}` : ''}${d.worktree ? ', worktree' : ''}`);
  if (d.error) parts.push(d.error);
  if (d.kill?.worktree) parts.push(d.kill.worktree.removed ? 'worktree removed' : `worktree kept: ${d.kill.worktree.reason}`);
  if (d.lastText) parts.push(`last message: ${String(d.lastText).slice(0, 160)}`);
  if (d.fields) parts.push(`fields: ${d.fields.join(', ')}`);
  return parts.join(' · ');
}

export function OrderPage({ id, onMenu }: { id: number; onMenu: () => void }) {
  const fromStore = useStore(s => s.orders.find(o => o.id === id));
  const tree = useStore(s => s.tree);
  const [d, setD] = useState<(Order & { events: OrderEvent[] }) | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [usageBusy, setUsageBusy] = useState(false);
  const load = () => api<Order & { events: OrderEvent[] }>(`/api/orders/${id}`).then(r => { setD(r); setErr(null); }, e => setErr(e.message));
  useEffect(() => { setD(null); load(); }, [id]); // eslint-disable-line
  useEffect(() => { if (fromStore && d && fromStore.updatedAt !== d.updatedAt) load(); }, [fromStore?.updatedAt]); // eslint-disable-line
  useEffect(() => { setTitle(d ? `#${d.id} ${d.title} - Longhall` : 'Longhall'); }, [d?.title]); // eslint-disable-line

  if (err && !d) return <div className="page"><div className="page-inner"><button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button><div className="empty"><h2>No order #{id}</h2><div>{err}</div><a href="#/board">Back to the board</a></div></div></div>;
  if (!d) return <div className="page"><div className="page-inner"><span className="spinner" /></div></div>;
  const o = { ...d, ...(fromStore || {}) } as Order & { events: OrderEvent[] };
  const s = sessionOf(tree, o);
  const machineOnline = tree.find(m => m.name === o.machine)?.status === 'online';

  const act = async (name: string, path: string, body: any = {}, okMsg?: string) => {
    setBusy(name);
    try { const r: any = await api(`/api/orders/${o.id}/${path}`, { body }); if (r.order) upsertOrder(r.order); toast(okMsg || 'Done', 'ok'); await load(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
    finally { setBusy(''); }
  };
  const close = async () => {
    const c = await confirmDialog({ title: `Close order #${o.id} as done?`, body: <>The order moves to the Done column. {o.sessionId ? 'By default its session is ended too (only sessions started by Longhall); a clean worktree is removed, the branch with its commits stays in the repo.' : ''}</>, confirmLabel: 'Close order', optionCheck: o.sessionId ? 'Keep the session running' : undefined });
    if (c.ok) act('close', 'close', { killSession: !c.option }, `Order #${o.id} closed`);
  };
  const cancel = async () => {
    const c = await confirmDialog({ title: `Cancel order #${o.id}?`, body: <>The order moves to the Cancelled column{o.sessionId ? ' and its session is ended (a worktree with uncommitted changes is kept)' : ''}.</>, confirmLabel: 'Cancel order', cancelLabel: 'Back', danger: true, optionCheck: o.sessionId ? 'Keep the session running' : undefined });
    if (c.ok) act('cancel', 'cancel', { killSession: !c.option }, `Order #${o.id} cancelled`);
  };
  const restart = async () => {
    const live = s && s.pid && s.state !== 'ended';
    const c = await confirmDialog({ title: `Restart order #${o.id}`, body: live ? "The order's session will be restarted from its recipe (same conversation, after the current turn ends)." : "The order's session is not running - a new session will be started with the same brief.", confirmLabel: 'Restart' });
    if (c.ok) act('restart', 'restart', {}, 'Order restarted');
  };
  // 0.16.10: the order's title (only the board's name of the order; its session keeps its own name)
  const rename = async () => {
    const c = await confirmDialog({ title: `Rename order #${o.id}`, body: 'The title of the order on the board. Its session keeps its own name.', input: { placeholder: 'order title', initial: o.title }, confirmLabel: 'Rename' });
    const t = (c.value || '').trim();
    if (c.ok && t && t !== o.title) act('rename', 'update', { title: t }, 'Order renamed');
  };
  const loadUsage = async () => { setUsageBusy(true); try { await api(`/api/orders/${o.id}/usage`); await load(); } catch (e: any) { toast(e.message, 'error'); } finally { setUsageBusy(false); } };
  const active = ['in_progress', 'waiting', 'review'].includes(o.status);

  return (
    <div className="page" data-testid="order-page"><div className="page-inner order-page">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="faint" style={{ fontSize: 12.5 }}><a href="#/board"><KanbanSquare size={12} style={{ verticalAlign: -2 }} /> Board</a> / order #{o.id}</div>
          <h1 data-testid="order-title-h">{o.title} <button className="btn ghost icon sm" onClick={rename} disabled={!!busy} data-testid="order-rename" aria-label="rename the order" title="Rename the order"><Pencil size={13} /></button></h1>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
            <span className={`ostatus s-${o.status}`} data-testid="order-status">{statusLabel(o.status)}</span>
            {o.role && <RoleChip machine={o.machine} role={o.role} />}
            <span className="chip">{o.machine}</span>
            <span className="chip mono" title={o.cwd}>{homeShort(o.cwd)}</span>
            {o.test && <span className="chip"><FlaskConical size={11} /> test</span>}
            <span className="faint" style={{ fontSize: 12.5 }}>created by: {CREATED_BY_LABEL[o.createdBy] || o.createdBy} · {fmtTime(o.createdAt)}</span>
            {o.routineId != null && <a className="chip" href="#/routines" data-testid="order-routine" title="order created by a Longhall routine"><CalendarClock size={11} /> routine</a>}
          </div>
        </div>
      </div>
      <div className="order-actions">
        {o.status === 'new' && <button className="btn primary" disabled={!!busy || !machineOnline} onClick={() => act('start', 'start', {}, `Order #${o.id} started`)} data-testid="order-start">{busy === 'start' ? <span className="spinner" /> : <Play size={14} />} Start</button>}
        {o.sessionId && s && <a className="btn" href={href.session(o.machine, o.sessionId)} data-testid="order-open-session"><ExternalLink size={14} /> Live session</a>}
        {o.status !== 'new' && !['done', 'cancelled'].includes(o.status) && <button className="btn" disabled={!!busy || !machineOnline} onClick={restart}>{busy === 'restart' ? <span className="spinner" /> : <RotateCcw size={14} />} Restart</button>}
        {active && <button className="btn primary" disabled={!!busy} onClick={close} data-testid="order-close">{busy === 'close' ? <span className="spinner" /> : <CheckCircle2 size={14} />} Close as done</button>}
        {!['done', 'cancelled'].includes(o.status) && <button className="btn" disabled={!!busy} onClick={cancel} data-testid="order-cancel">{busy === 'cancel' ? <span className="spinner" /> : <XCircle size={14} />} Cancel</button>}
        <span className="grow" />
        <label className="row faint" style={{ gap: 6, fontSize: 12.5 }}>move to
          <select className="input sm" value="" onChange={e => { if (e.target.value) act('move', 'move', { status: e.target.value }, `Moved to: ${statusLabel(e.target.value)}`); }} data-testid="order-move">
            <option value="">…</option>
            {COLUMNS.filter(c => c.status !== o.status && (o.sessionId || !['in_progress', 'waiting'].includes(c.status))).map(c => <option key={c.status} value={c.status}>{c.label}</option>)}
          </select>
        </label>
      </div>
      {o.error && <div className="warn"><div>Last error: {o.error}</div></div>}
      {o.timeoutAt && <div className="faint" style={{ fontSize: 12.5, margin: '-6px 0 12px' }}>Routine max runtime exceeded: {fmtTime(o.timeoutAt)}.</div>}
      <div className="order-grid">
        <div className="order-main">
          {o.result && <section className="box osec" data-testid="order-result"><h3>Result {o.resultAt && <span className="faint" style={{ fontWeight: 400 }}>· {fmtTime(o.resultAt)}</span>}</h3><Markdown text={o.result} /></section>}
          <section className="box osec"><h3>Brief</h3><Markdown text={o.brief} /></section>
          <section className="box osec" data-testid="order-events"><h3>Events</h3>
            <ol className="timeline">{[...o.events].reverse().map(e => <li key={e.id}>
              <span className="when">{fmtTime(e.at)}</span>
              <span className="what">{EVENT_LABEL[e.type] || e.type}{e.to && e.from !== e.to ? <> → <b>{statusLabel(e.to)}</b></> : ''}</span>
              <span className="who faint">{e.actor}</span>
              {eventText(e) && <div className="det">{eventText(e)}</div>}
            </li>)}</ol>
          </section>
        </div>
        <aside className="order-side">
          <section className="box osec"><h3>Session</h3>
            {o.sessionId ? <div className="kv">
              <div>state</div><div>{s ? <StateBadge state={machineOnline ? s.state : 'unknown'} approx={s.stateSource !== 'hook' && s.state !== 'ended'} /> : <span className="faint">not visible ({o.lastState ? STATE_LABEL[o.lastState as keyof typeof STATE_LABEL] || o.lastState : 'no data'})</span>}</div>
              <div>session</div><div className="mono">{s ? <a href={href.session(o.machine, o.sessionId)}>{o.sessionId.slice(0, 8)}</a> : o.sessionId.slice(0, 8)}</div>
              <div>model</div><div>{shortModel(s?.model || o.model)}{(s?.effort || o.effort) ? ` · ${s?.effort || o.effort}` : ''}</div>
              <div>mode</div><div>{MODE_LABEL[s?.permissionMode || o.permissionMode || 'default'] || o.permissionMode}</div>
              {o.worktree && <><div>worktree</div><div className="mono" title={o.worktree}>{homeShort(o.worktree)}</div></>}
              {s && s.pending > 0 && <><div>requests</div><div><a href="#/waiting">{s.pending} waiting for you</a></div></>}
              <div>start</div><div>{o.startedAt ? `${fmtTime(o.startedAt)} (${ago(o.startedAt)})` : '-'}</div>
            </div> : <div className="faint">The order has no session yet. "Start" creates a session {o.role ? `with role ${o.role} ` : ''}in {homeShort(o.cwd)} on {o.machine} and sends the brief as the first message.</div>}
          </section>
          <section className="box osec" data-testid="order-usage"><h3>Usage {o.sessionId && <button className="btn ghost icon sm" style={{ marginLeft: 'auto' }} onClick={loadUsage} title="Refresh">{usageBusy ? <span className="spinner" /> : <RefreshCw size={12} />}</button>}</h3>
            {o.usage ? <div className="stat-grid">
              <div className="stat"><div className="v">{fmtPct(o.usage.pctWeekLu)}</div><div className="k">of week (by LU)</div></div>
              <div className="stat"><div className="v">{fmtTok(o.usage.lu)}</div><div className="k">LU</div></div>
              <div className="stat"><div className="v">{fmtUsd(o.usage.usd)}</div><div className="k">USD (equivalent)</div></div>
              <div className="stat"><div className="v">{o.usage.messages}</div><div className="k">API messages</div></div>
            </div> : <div className="faint">{o.sessionId ? 'Click refresh to compute.' : 'No session.'}</div>}
            {o.usage && <div className="faint" style={{ fontSize: 11.5 }}>As of {fmtTime(o.usage.at)}{o.usage.subagentsLu ? `, subagents ${fmtTok(o.usage.subagentsLu)} LU` : ''}.</div>}
          </section>
          {(o.links.length > 0 || o.taskUrl) && <section className="box osec"><h3>Links</h3>
            {o.taskUrl && <div><a href={o.taskUrl} target="_blank" rel="noreferrer" data-testid="order-task-link">Task link</a></div>}
            {o.links.map((l, i) => <div key={i}><a href={l.url} target="_blank" rel="noreferrer">{l.label || l.url}</a></div>)}
          </section>}
        </aside>
      </div>
    </div></div>
  );
}
