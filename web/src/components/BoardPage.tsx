// Order board: status columns, cards with role, machine, directory, session state, usage and age.
import { useEffect, useMemo, useState, type ReactNode } from 'react';

/** Narrow screen (phone): columns with cards first, empty ones last. */
function useNarrow(px = 860) {
  const q = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(`(max-width: ${px}px)`) : null;
  const [n, setN] = useState(() => !!q?.matches);
  useEffect(() => { if (!q) return; const f = () => setN(q.matches); q.addEventListener?.('change', f); return () => q.removeEventListener?.('change', f); }, []); // eslint-disable-line
  return n;
}
import { KanbanSquare, Menu, Plus, Bot, User, Clock, FlaskConical, ShieldAlert } from 'lucide-react';
import { useStore } from '../store';
import type { Order, OrderStatus, MachineNode } from '../types';
import { href } from '../router';
import { ago, cls, fmtPct, fmtTok, homeShort, findSession, STATE_LABEL } from '../util';
import { StateDot } from './Badges';
import { OrderDialog } from './OrderDialog';
import { api } from '../api';
import { toast } from '../store';
import { confirmDialog } from './Dialog';
import { RoleChip } from './RoleChip';
import { SetSection } from './SetSection';

export const COLUMNS: { status: OrderStatus; label: string; hint: string }[] = [
  { status: 'new', label: 'New', hint: 'waiting to start' },
  { status: 'in_progress', label: 'In progress', hint: 'session is working' },
  { status: 'waiting', label: 'Waiting for you', hint: 'permission, question or reply' },
  { status: 'review', label: 'To review', hint: 'report ready' },
  { status: 'done', label: 'Done', hint: 'closed by you, 7 days' },
  { status: 'cancelled', label: 'Cancelled', hint: '7 days' },
];

/** Order status labels (single source for the panel). */
export const STATUS_LABEL: Record<string, string> = Object.fromEntries(COLUMNS.map(c => [c.status, c.label]));

export const CREATED_BY_LABEL: Record<string, string> = { user: 'you', dispatcher: 'dispatcher', routine: 'routine' };

export function sessionOf(tree: MachineNode[], o: Order) {
  return o.sessionId ? findSession(tree, o.machine, o.sessionId)?.session ?? null : null;
}

export function OrderCard({ o, tree }: { o: Order; tree: MachineNode[] }) {
  const s = sessionOf(tree, o);
  const machineOnline = tree.find(m => m.name === o.machine)?.status === 'online';
  const state = s ? (machineOnline ? s.state : 'unknown') : null;
  const Who = o.createdBy === 'user' ? User : o.createdBy === 'dispatcher' ? Bot : Clock;
  return (
    <a className={cls('ocard', `st-${o.status}`)} href={href.order(o.id)} data-order={o.id} data-status={o.status}>
      <div className="ocard-top">
        <span className="oid">#{o.id}</span>
        {o.role && <RoleChip machine={o.machine} role={o.role} compact />}
        {o.test && <span className="chip" title="test order"><FlaskConical size={11} /> test</span>}
        <span className="grow" />
        <span className="faint" title={`created by: ${CREATED_BY_LABEL[o.createdBy] || o.createdBy}`}><Who size={13} /></span>
      </div>
      <div className="ocard-title">{o.title}</div>
      <div className="ocard-meta">
        <span>{o.machine}</span>
        <span className="mono" title={o.worktree || o.cwd}>{homeShort(o.cwd).split('/').slice(-2).join('/')}</span>
        {o.worktree && <span className="chip" title={o.worktree}>worktree</span>}
      </div>
      <div className="ocard-foot">
        {state ? <span className="row" style={{ gap: 5 }}><StateDot state={state} />{STATE_LABEL[state]}{s?.pending ? ` (${s.pending})` : ''}</span> : o.sessionId ? <span className="faint">session not visible</span> : <span className="faint">no session</span>}
        <span className="grow" />
        {o.usage && <span title={`${fmtTok(o.usage.lu)} LU`}>{fmtPct(o.usage.pctWeekLu)}</span>}
        <span className="faint ocard-age" title={`created ${o.createdAt}`}>{ago(o.startedAt || o.createdAt)}</span>
      </div>
    </a>
  );
}

export function BoardPage({ onMenu }: { onMenu: () => void }) {
  const orders = useStore(s => s.orders);
  const loaded = useStore(s => s.ordersLoaded);
  const tree = useStore(s => s.tree);
  const [dlg, setDlg] = useState(false);
  const [showTests, setShowTests] = useState(true);
  const narrow = useNarrow();
  const byStatus = useMemo(() => {
    const m = new Map<OrderStatus, Order[]>();
    for (const c of COLUMNS) m.set(c.status, []);
    for (const o of orders) if (showTests || !o.test) m.get(o.status)?.push(o);
    return m;
  }, [orders, showTests]);
  return (
    <div className="page board-page" data-testid="board-page">
      <div className="board-head">
        <button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button>
        <h1 className="grow"><KanbanSquare size={18} style={{ verticalAlign: -3 }} /> Board</h1>
        <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={showTests} onChange={e => setShowTests(e.target.checked)} /> <span>test orders</span></label>
        <button className="btn primary" onClick={() => setDlg(true)} data-testid="new-order"><Plus size={14} /> New order</button>
      </div>
      <p className="lead board-lead">Work for Claude sessions: brief, role, directory, state and usage. Statuses follow the session state on their own; you close finished orders.</p>
      <div className="board">
        {(narrow ? [...COLUMNS].sort((a, b) => Number((byStatus.get(b.status) || []).length > 0) - Number((byStatus.get(a.status) || []).length > 0)) : COLUMNS).map(c => {
          const list = byStatus.get(c.status) || [];
          return (
            <section key={c.status} className={cls('bcol', `col-${c.status}`, loaded && !list.length && 'is-empty')} data-column={c.status}>
              <div className="bcol-head"><span className={`sdot s-${c.status}`} /> {c.label} <span className="count">{list.length}</span></div>
              <div className="bcol-hint">{c.hint}</div>
              <div className="bcol-list">
                {list.map(o => <OrderCard key={o.id} o={o} tree={tree} />)}
                {!list.length && <div className="bcol-empty">{loaded ? 'empty' : <span className="spinner" />}</div>}
              </div>
            </section>
          );
        })}
      </div>
      {dlg && <OrderDialog onClose={() => setDlg(false)} />}
    </div>
  );
}

/**
 * 0.16.7: the user's dispatcher settings. "Codex threads with full access": the dispatcher (MCP, service tokens) may
 * start and switch Codex threads with sandbox danger-full-access and approval policy never. Off by default; only the
 * user here can change it (the hub refuses any token), and every change is in the audit log.
 */
const DISP_MODE_LABEL: Record<string, string> = { default: 'manual (asks)', acceptEdits: 'accept edits', plan: 'plan', auto: 'auto (classifier approves)' };

/** What agy's auto mode does (agy 1.5.2, its help and changelog) - shown next to the switch and in its confirmation. */
const AGY_AUTO_DESC = 'In auto mode agy edits files in the workspace without asking and runs commands in its terminal sandbox; a command that would leave the sandbox is reviewed by a separate agent, which lets safe ones run and asks you about risky ones (destructive git or file commands, uploading sensitive data) - like Claude Code auto mode. It is not --dangerously-skip-permissions, which Longhall never uses. Files outside the workspace still need your approval unless the session was given those directories (addDirs).';

/** 0.16.26: what the dispatcher may do with routines once the user lets it - next to the switch and in its confirmation. */
const ROUTINES_DESC = 'The dispatcher (the Longhall MCP, e.g. Jarl) may then create, edit and delete routines: schedule, machine, directory, prompt, model and mode (never dontAsk or skip-permissions). Pre / post steps, allow rules and environment values it adds or changes run outside Claude Code\'s permission checks, so such a routine does not run until you approve the change on its page. A routine you created changes only after you agreed (confirm), and a routine that skips permissions stays yours. Every change is in the audit log.';

// 0.18.2: a row per switch (label, state, what it means, the switch on the right); an elevated switch that is on is
// marked on its own row instead of turning the whole box red
function Row({ on, busy, testId, title, status, desc, onChange }: { on: boolean; busy: boolean; testId: string; title: string; status: ReactNode; desc: string; onChange: (on: boolean) => void }) {
  return (
    <label className={cls('set-row', on && 'risk-on')}>
      <span className="disp-t">
        <span className="set-title"><b>{title}</b><span className={cls('set-state', on && 'on')}>{on ? <><ShieldAlert size={11} /> Elevated</> : 'Off'}</span></span>
        <span className="disp-d" data-testid={`${testId}-desc`}><span className="set-status">{status}</span>{desc ? ' ' + desc : ''}</span>
      </span>
      <span className="rt-switch-wrap"><input type="checkbox" role="switch" checked={on} disabled={busy} onChange={e => onChange(e.target.checked)} data-testid={testId} /><span className="rt-switch" aria-hidden /></span>
    </label>
  );
}

/** 0.16.27: shown in Settings (tab Dispatcher), no longer above the board. */
export function DispatcherSettings() {
  const [st, setSt] = useState<{ codexFullAccess: boolean; defaultMode?: string; agyAuto?: boolean; manageRoutines?: boolean; changedAt: string | null; changedBy: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<any>('/api/settings/dispatcher').then(setSt, () => setSt(null)); }, []);
  if (!st) return null;
  const change = async (on: boolean) => {
    if (on) {
      const c = await confirmDialog({ title: 'Codex threads with full access for the dispatcher?', warn: true, confirmLabel: 'Turn on',
        body: 'The dispatcher (the Longhall MCP, e.g. Jarl) may then start and switch Codex threads with sandbox danger-full-access and approval policy never: Codex runs any command without a sandbox and without asking you, like Codex Desktop. You can turn it off here at any time; threads already running keep their settings.' });
      if (!c.ok) return;
    }
    setBusy(true);
    try { setSt(await api<any>('/api/settings/dispatcher', { body: { codexFullAccess: on } })); toast(on ? 'The dispatcher may now use Codex full access' : 'Codex full access for the dispatcher is off', 'ok', 4000); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  // 0.16.13: agy's auto mode for the dispatcher's Antigravity sessions
  const changeAgy = async (on: boolean) => {
    if (on) {
      const c = await confirmDialog({ title: 'Antigravity auto mode for the dispatcher?', warn: true, confirmLabel: 'Turn on',
        body: AGY_AUTO_DESC + ' You can turn it off here at any time; sessions already running keep their mode until they are restarted.' });
      if (!c.ok) return;
    }
    setBusy(true);
    try { setSt(await api<any>('/api/settings/dispatcher', { body: { agyAuto: on } })); toast(on ? 'The dispatcher may now start Antigravity sessions in auto mode' : 'Antigravity auto mode for the dispatcher is off', 'ok', 4000); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  // 0.16.26: the dispatcher may create, edit and delete routines (MCP routines create / update / delete)
  const changeRoutines = async (on: boolean) => {
    if (on) {
      const c = await confirmDialog({ title: 'Let the dispatcher manage routines?', warn: true, confirmLabel: 'Turn on', body: ROUTINES_DESC + ' You can turn it off here at any time; routines already created stay.' });
      if (!c.ok) return;
    }
    setBusy(true);
    try { setSt(await api<any>('/api/settings/dispatcher', { body: { manageRoutines: on } })); toast(on ? 'The dispatcher may now create and edit routines' : 'Managing routines by the dispatcher is off', 'ok', 4000); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  // 0.16.9: the mode of orders and sessions the dispatcher creates without one
  const setMode = async (m: string) => {
    setBusy(true);
    try { setSt(await api<any>('/api/settings/dispatcher', { body: { defaultMode: m } })); toast(`Dispatcher's default mode: ${DISP_MODE_LABEL[m] || m}`, 'ok', 3500); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  const last = st.changedAt ? `Last changed ${ago(st.changedAt) === 'now' ? 'just now' : `${ago(st.changedAt)} ago`}.` : null;
  const risky = [st.codexFullAccess, st.agyAuto, st.manageRoutines].filter(Boolean).length;
  return (
    <div className="disp-settings" data-testid="dispatcher-settings">
      <SetSection title="Defaults" note="Orders and sessions">
        <div className="set-card">
          <label className="set-row set-row-ctl">
            <span className="disp-t"><b>Default mode</b>
              <span className="disp-d">Orders and Claude sessions the dispatcher creates without a mode start in this mode. An explicit mode in the request wins.</span></span>
            <select className="input" value={st.defaultMode || 'default'} disabled={busy} onChange={e => setMode(e.target.value)} data-testid="disp-default-mode">
              {Object.entries(DISP_MODE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
        </div>
      </SetSection>
      <SessionLimitSettings />
      <SetSection title="Elevated permissions" note={risky ? <span className="set-risk-count"><ShieldAlert size={12} /> {risky} of 3 on</span> : 'All off'}
        intro="Off by default. Each one asks you to confirm before it turns on, turns off at once, and every change is in the audit log.">
        <div className="set-card">
          <Row busy={busy} on={st.codexFullAccess} testId="disp-codex-full" title="Codex threads with full access" onChange={change} desc=""
            status={<>{st.codexFullAccess ? 'On: the dispatcher may start and switch Codex threads with sandbox danger-full-access and approval policy never.' : 'Off: the dispatcher may start Codex threads only with a sandbox (read-only, workspace-write) and an asking approval policy.'}{last ? ` ${last}` : ''}</>} />
          <Row busy={busy} on={!!st.agyAuto} testId="disp-agy-auto" title="Antigravity auto mode" onChange={changeAgy} desc={AGY_AUTO_DESC}
            status={st.agyAuto ? 'On: the dispatcher may start and restart Antigravity (agy) sessions in auto mode.' : 'Off: the dispatcher starts Antigravity sessions only in modes that ask (default, accept edits, plan).'} />
          <Row busy={busy} on={!!st.manageRoutines} testId="disp-routines" title="Manage routines" onChange={changeRoutines} desc={ROUTINES_DESC}
            status={st.manageRoutines ? 'On: the dispatcher may create, edit and delete routines.' : 'Off: the dispatcher may only list, run, enable and disable routines.'} />
        </div>
      </SetSection>
    </div>
  );
}

/**
 * 0.18.20: the limit on sessions Jarl and other sessions start. Counted: sessions a service started that worked in
 * the window; the user's own sessions, routine runs, the coordinator and the exempt names never count.
 */
function SessionLimitSettings() {
  const [st, setSt] = useState<{ max: number; windowMin: number; exempt: string[]; counted: { machine: string; sessionId: string; name: string | null; state: string }[]; perMachine?: { machine: string; count: number }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [exempt, setExempt] = useState('');
  useEffect(() => { api<any>('/api/settings/sessions').then(r => { setSt(r); setExempt((r.exempt || []).join(', ')); }, () => setSt(null)); }, []);
  if (!st) return null;
  const save = async (patch: any, msg: string) => {
    setBusy(true);
    try { const r = await api<any>('/api/settings/sessions', { body: patch }); setSt(r); setExempt((r.exempt || []).join(', ')); toast(msg, 'ok', 3000); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  const num = (v: string) => { const n = Number(v); return Number.isInteger(n) ? n : null; };
  return (
    <SetSection title="Session limit" note={st.perMachine?.length ? st.perMachine.map(p => `${p.machine}: ${p.count} of ${st.max}`).join(' · ') : `0 of ${st.max} per machine`} testId="session-limit"
      intro="Per machine: Jarl and other sessions cannot start a new session on a machine while this many sessions they started there worked in the window. Your own sessions, routine runs and the coordinator never count.">
      <div className="set-card">
        <label className="set-row set-row-ctl">
          <span className="disp-t"><b>At most per machine</b><span className="disp-d">Sessions started by Jarl or other sessions that may work at the same time on one machine.</span></span>
          <input className="input" type="number" min={1} max={50} style={{ width: 80 }} defaultValue={st.max} disabled={busy} data-testid="limit-max"
            onBlur={e => { const n = num(e.target.value); if (n !== null && n !== st.max) void save({ max: n }, `Session limit: ${n}`); }} />
        </label>
        <label className="set-row set-row-ctl">
          <span className="disp-t"><b>Window (minutes)</b><span className="disp-d">A session counts while it is working or worked within this time.</span></span>
          <input className="input" type="number" min={10} max={1440} style={{ width: 80 }} defaultValue={st.windowMin} disabled={busy} data-testid="limit-window"
            onBlur={e => { const n = num(e.target.value); if (n !== null && n !== st.windowMin) void save({ windowMin: n }, `Window: ${n} min`); }} />
        </label>
        <label className="set-row set-row-ctl">
          <span className="disp-t"><b>Never counted</b><span className="disp-d">Session names, separated by commas.</span></span>
          <input className="input" style={{ width: 220 }} value={exempt} disabled={busy} onChange={e => setExempt(e.target.value)} data-testid="limit-exempt"
            onBlur={() => { const list = exempt.split(',').map(x => x.trim()).filter(Boolean); if (list.join(',') !== st.exempt.join(',')) void save({ exempt: list }, 'Exempt sessions saved'); }} />
        </label>
        {!!st.counted.length && <div className="set-row disp-d" data-testid="limit-counted">Counted now: {st.counted.map(s => `${s.name || s.sessionId.slice(0, 8)} (${s.machine}, ${s.state})`).join(', ')}</div>}
      </div>
    </SetSection>
  );
}
