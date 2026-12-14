// Routines: Longhall routines - session routines (0.15.0: cron -> a Longhall session with an armory prompt file, details
// on RoutinePage) and order routines (cron -> order from a template, policies, run now, history).
// 0.15.4: external routines (crontab, scheduler plugins) are gone - Longhall manages only its own routines.
import { useEffect, useState } from 'react';
import { CalendarClock, Check, Gauge, Menu, Plus, Play, Pause, Pencil, Trash2, ChevronDown, ChevronRight, FlaskConical, ShieldAlert, FileText } from 'lucide-react';
import { api } from '../api';
import { onEvent, toast } from '../store';
import { href } from '../router';
import type { RoutineView, RoutineDetail, LimitReading } from '../types';
import { cls, fmtPct, fmtTime, fmtTok, homeShort, shortModel } from '../util';
import { confirmDialog } from './Dialog';
import { RoutineDialog } from './RoutineDialog';
import { MODE_SHORT } from './SessionPanel';
import { STATUS_LABEL } from './BoardPage';
import { RUN_RESULT_CLS, RUN_RESULT_LABEL } from '../routines';
import { viewLimitsSummary } from '../routineLimits';
import { RoleChip } from './RoleChip';
import { awaitingFirst, routineApprovalLine, approveAllSummary, type ApproveOutcome } from '../bulkActions';

export const RESULT_LABEL: Record<string, string> = RUN_RESULT_LABEL;
const RESULT_CLS: Record<string, string> = RUN_RESULT_CLS;
const OUTCOME_LABEL: Record<string, string> = { timeout: 'timed out', start_failed: 'start failed', auth_expired: 'Claude login expired' };
const outcomeLabel = (o: string | null) => (o ? OUTCOME_LABEL[o] || STATUS_LABEL[o] || o : '');

type ListResp = { routines: RoutineView[]; limit: LimitReading; tz: string };

function limitText(l: LimitReading | undefined): string {
  if (!l || l.pct === null) return 'Weekly limit: no reading (routines start without checking the threshold)';
  if (l.source === 'override') return `Weekly limit: ${l.pct}% - test override until ${fmtTime(l.overrideUntil)}`;
  return `Weekly limit: ${l.pct}% (${l.source}${l.machine ? `, ${l.machine}` : ''}${l.at ? `, read ${fmtTime(l.at)}` : ''})${l.resetsAt ? ` · resets ${fmtTime(l.resetsAt)}` : ''}`;
}

function runsSummary(r: Record<string, number> | undefined): string {
  const parts = Object.entries(r || {}).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${RESULT_LABEL[k] || k}`);
  return parts.length ? parts.join(', ') : 'no runs';
}

function policies(r: RoutineView): string {
  return [
    `max ${r.maxConcurrent} at once`,
    r.skipIfRunning ? 'skips while the previous one runs' : "doesn't wait for the previous one",
    viewLimitsSummary(r),
    r.maxRuntimeMin != null ? `max ${r.maxRuntimeMin} min` : 'no time limit',
    r.closeSession ? 'ends the session after the report' : 'session stays after the report',
  ].join(' · ');
}

function RoutineDetails({ id, version }: { id: number; version: string }) {
  const [d, setD] = useState<RoutineDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ routine: RoutineDetail }>(`/api/routines/${id}`).then(r => { if (alive) { setD(r.routine); setErr(null); } }, e => alive && setErr(e.message));
    return () => { alive = false; };
  }, [id, version]);
  if (err) return <div className="warn"><div>{err}</div></div>;
  if (!d) return <div className="row muted"><span className="spinner" /> loading history…</div>;
  return (
    <div className="rdetails" data-testid="routine-details-body">
      <div className="k">Brief</div>
      <pre className="pre rbrief">{d.template?.brief || ''}</pre>
      <div className="k">Recent runs</div>
      {d.runs.length ? <div className="tscroll"><table className="t">
        <thead><tr><th>when</th><th>trigger</th><th>result</th><th>reason</th><th>order</th><th>order outcome</th></tr></thead>
        <tbody>{d.runs.slice(0, 20).map(x => <tr key={x.id} data-testid="routine-run-row" data-result={x.result}>
          <td title={x.at}>{fmtTime(x.at)}</td>
          <td>{x.trigger === 'reset' ? 'before reset' : x.trigger}</td>
          <td><span className={cls('rres', RESULT_CLS[x.result])}>{RESULT_LABEL[x.result] || x.resultLabel}</span></td>
          <td className="muted">{x.reason || ''}</td>
          <td>{x.orderId ? <a href={href.order(x.orderId)}>#{x.orderId}</a> : ''}</td>
          <td>{outcomeLabel(x.outcome)}{x.outcomeAt ? <span className="faint"> · {fmtTime(x.outcomeAt)}</span> : ''}</td>
        </tr>)}</tbody>
      </table></div> : <div className="faint">The routine has not run yet.</div>}
      {d.orders.length > 0 && <>
        <div className="k">Routine orders</div>
        <div className="tscroll"><table className="t">
          <thead><tr><th>order</th><th>status</th><th>created</th><th className="num">% week</th><th className="num">LU</th><th>error</th></tr></thead>
          <tbody>{d.orders.slice(0, 10).map(o => <tr key={o.id}>
            <td><a href={href.order(o.id)}>#{o.id}</a> {o.title}</td>
            <td>{STATUS_LABEL[o.status] || o.status}</td>
            <td>{fmtTime(o.createdAt)}</td>
            <td className="num">{o.usage ? fmtPct(o.usage.pctWeekLu) : '-'}</td>
            <td className="num">{o.usage ? fmtTok(o.usage.lu) : '-'}</td>
            <td className="err">{o.error || ''}</td>
          </tr>)}</tbody>
        </table></div>
      </>}
    </div>
  );
}

function RoutineCard({ r, onChange, onRemoved, onEdit }: { r: RoutineView; onChange: (r: RoutineView) => void; onRemoved: (id: number) => void; onEdit: (r: RoutineView) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [lastRun, setLastRun] = useState<{ result: string; reason: string | null; orderId: number | null } | null>(null);
  const t = r.template;
  // open details also refresh when this routine's orders change (run outcome)
  const [bump, setBump] = useState(0);
  useEffect(() => {
    if (!open) return;
    const off = onEvent(ev => { if (ev.type === 'order' && ev.order?.routineId === r.id) setBump(b => b + 1); });
    return () => { off(); };
  }, [open, r.id]);

  const run = async () => {
    setBusy('run');
    try {
      const x = await api<{ run: { result: string; reason: string | null; orderId: number | null }; routine: RoutineView }>(`/api/routines/${r.id}/run`, { body: {} });
      setLastRun(x.run);
      onChange(x.routine);
      const label = RESULT_LABEL[x.run.result] || x.run.result;
      const msg = `Routine ${r.name}: ${label}${x.run.orderId ? `, order #${x.run.orderId}` : ''}${x.run.reason ? ` - ${x.run.reason}` : ''}`;
      toast(msg, x.run.result === 'started' ? 'ok' : x.run.result === 'failed' ? 'error' : 'info', 8000);
    } catch (e: any) { toast(e.message, 'error', 9000); } finally { setBusy(''); }
  };
  const toggle = async () => {
    setBusy('toggle');
    try { const x = await api<{ routine: RoutineView }>(`/api/routines/${r.id}/${r.enabled ? 'disable' : 'enable'}`, { body: {} }); onChange(x.routine); toast(`Routine ${r.name} ${x.routine.enabled ? 'enabled' : 'disabled'}`, 'ok'); }
    catch (e: any) { toast(e.message, 'error', 9000); } finally { setBusy(''); }
  };
  const remove = async () => {
    const c = await confirmDialog({ title: `Delete routine ${r.name}?`, body: 'The routine stops running. Orders it created stay on the board.', confirmLabel: 'Delete routine', danger: true });
    if (!c.ok) return;
    setBusy('delete');
    try { await api(`/api/routines/${r.id}/delete`, { body: {} }); onRemoved(r.id); toast(`Routine ${r.name} deleted`, 'ok'); }
    catch (e: any) { toast(e.message, 'error', 9000); setBusy(''); }
  };

  const version = `${bump}|${r.updatedAt}|${r.lastRunAt}|${r.lastResult}|${r.running}|${JSON.stringify(r.runs7d)}`;
  return (
    <div className={cls('box rcard', !r.enabled && 'off')} data-testid="longhall-routine" data-routine={r.name} data-enabled={r.enabled ? '1' : '0'}>
      <div className="rcard-head">
        <button className="btn ghost icon sm" onClick={() => setOpen(!open)} title="Details" data-testid="routine-details" aria-expanded={open}>{open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button>
        <span className="rname">{r.name}</span>
        <span className={cls('chip', r.enabled ? 'on' : 'off')}>{r.enabled ? 'enabled' : 'disabled'}</span>
        {r.test && <span className="chip"><FlaskConical size={11} /> test</span>}
        {r.running > 0 && <span className="chip run">running: {r.running}</span>}
        <span className="grow" />
        <div className="rcard-actions">
          <button className="btn sm" disabled={!!busy} onClick={run} data-testid="routine-run">{busy === 'run' ? <span className="spinner" /> : <Play size={13} />} Run now</button>
          <button className="btn sm" disabled={!!busy} onClick={toggle} data-testid="routine-toggle">{busy === 'toggle' ? <span className="spinner" /> : r.enabled ? <Pause size={13} /> : <Play size={13} />} {r.enabled ? 'Disable' : 'Enable'}</button>
          <button className="btn sm" disabled={!!busy} onClick={() => onEdit(r)} data-testid="routine-edit"><Pencil size={13} /> Edit</button>
          <button className="btn sm danger" disabled={!!busy} onClick={remove} data-testid="routine-delete"><Trash2 size={13} /> Delete</button>
        </div>
      </div>
      <div className="rcard-body" onClick={() => setOpen(!open)}>
        {t && <div className="rcard-title">{t.title}</div>}
        <div className="rgrid">
          <div><div className="k">schedule</div><div>{r.schedule} <span className="rcron">{r.cron}</span></div></div>
          <div><div className="k">next</div><div>{r.nextRunAt ? fmtTime(r.nextRunAt) : <span className="faint">{r.enabled ? '-' : 'disabled'}</span>}</div></div>
          <div><div className="k">last</div><div>{r.lastRunAt ? <>{fmtTime(r.lastRunAt)} <span className={cls('rres', RESULT_CLS[r.lastResult || ''])}>{RESULT_LABEL[r.lastResult || ''] || r.lastResult}</span>{r.lastOrderId ? <> · <a href={href.order(r.lastOrderId)} onClick={e => e.stopPropagation()}>#{r.lastOrderId}</a></> : null}</> : <span className="faint">not yet</span>}</div></div>
          <div><div className="k">template</div><div>{t ? <>{t.machine} · <span className="mono" title={t.cwd}>{homeShort(t.cwd)}</span>{t.role ? <> · <RoleChip machine={t.machine} role={t.role} /></> : ' · no role'}{t.model ? ` · ${shortModel(t.model)}` : ''}{t.effort ? `/${t.effort}` : ''}</> : <span className="err">broken</span>}</div></div>
          <div><div className="k">7 days</div><div>{runsSummary(r.runs7d)}{r.usage7d?.orders ? ` · ${fmtPct(r.usage7d.pctWeek)} of week (${fmtTok(r.usage7d.lu)} LU)` : ''}</div></div>
          <div className="wide"><div className="k">policies</div><div className="muted">{policies(r)}</div></div>
        </div>
      </div>
      {lastRun && <div className="rlast" data-testid="routine-run-result" data-result={lastRun.result}>
        Run now: <span className={cls('rres', RESULT_CLS[lastRun.result])}>{RESULT_LABEL[lastRun.result] || lastRun.result}</span>
        {lastRun.orderId && <> - <a href={href.order(lastRun.orderId)}>order #{lastRun.orderId}</a></>}
        {lastRun.reason && <span className="muted"> - {lastRun.reason}</span>}
      </div>}
      {open && <RoutineDetails id={r.id} version={version} />}
    </div>
  );
}

/** 0.15.0: a session routine in the list - schedule in words + next run, machine, last run, 7-day usage; details on its page. */
function SessionRoutineCard({ r, onChange }: { r: RoutineView; onChange: (r: RoutineView) => void }) {
  const [busy, setBusy] = useState('');
  const s = r.session!;
  const run = async (e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    setBusy('run');
    try {
      const x = await api<{ run: { result: string; reason: string | null }; routine: RoutineView }>(`/api/routines/${r.id}/run`, { body: {} });
      onChange(x.routine);
      toast(`Routine ${r.name}: ${RESULT_LABEL[x.run.result] || x.run.result}${x.run.reason ? ` - ${x.run.reason}` : ''}`, x.run.result === 'running' ? 'ok' : x.run.result.includes('fail') ? 'error' : 'info', 8000);
    } catch (e: any) { toast(e.message, 'error', 9000); } finally { setBusy(''); }
  };
  return (
    <a className={cls('box rcard rcard-link', !r.enabled && 'off')} href={href.routine(r.id)} data-testid="session-routine" data-routine={r.name} data-enabled={r.enabled ? '1' : '0'}>
      <div className="rcard-head">
        <span className="rcard-ic"><FileText size={14} /></span>
        <span className="rname">{r.name}</span>
        <span className={cls('chip', r.enabled ? 'on' : 'off')}>{r.enabled ? 'enabled' : 'disabled'}</span>
        {s.skipPermissions && <span className="chip bad"><ShieldAlert size={11} /> skips permissions</span>}
        {r.approval && <span className="chip warn" data-testid="routine-approval-chip"><ShieldAlert size={11} /> awaiting your approval</span>}
        {r.running > 0 && <span className="chip run">running</span>}
        <span className="grow" />
        <button className="btn sm" disabled={!!busy} onClick={run} data-testid="routine-run">{busy === 'run' ? <span className="spinner" /> : <Play size={13} />} Run now</button>
      </div>
      <div className="rgrid">
        <div><div className="k">schedule</div><div>{r.schedule} <span className="rcron">{r.cron}</span></div></div>
        <div><div className="k">next</div><div>{r.nextRunAt ? fmtTime(r.nextRunAt) : <span className="faint">{r.enabled ? '-' : 'disabled'}</span>}</div></div>
        <div><div className="k">last run</div><div>{r.lastRunAt ? <>{fmtTime(r.lastRunAt)} <span className={cls('rres', RESULT_CLS[r.lastResult || ''])}>{RESULT_LABEL[r.lastResult || ''] || r.lastResult}</span></> : <span className="faint">not yet</span>}</div></div>
        <div><div className="k">7 days</div><div>{runsSummary(r.runs7d)}{r.usage7d?.runs ? ` · ${fmtTok(r.usage7d.lu)} LU, ${fmtPct(r.usage7d.pctWeek)} of week` : ''}</div></div>
        <div><div className="k">machine</div><div>{s.machine} · <span className="mono" title={s.cwd}>{homeShort(s.cwd)}</span></div></div>
        {/* 0.15.8: how the run session works - model and effort, permission mode, skip / allowed / denied tools */}
        <div><div className="k">model · effort</div><div data-testid="routine-model">{s.model ? shortModel(s.model) : <span className="faint">default</span>} · {s.effort || <span className="faint">default</span>}</div></div>
        <div><div className="k">mode</div><div data-testid="routine-mode">{MODE_SHORT[s.permissionMode || 'default'] || s.permissionMode}</div></div>
        <div className="rperm-cell"><div className="k">permissions</div><div data-testid="routine-perms">{s.skipPermissions
          ? <span className="rperm-skip" title="The run session starts with --dangerously-skip-permissions: every tool runs without asking"><ShieldAlert size={12} /> skips all checks (dangerously-skip-permissions)</span>
          : <><span title={s.allowedTools.length ? `Allowed:\n${s.allowedTools.join('\n')}` : 'No allow rules'}>{s.allowedTools.length} allowed</span> · <span title={s.disallowedTools.length ? `Denied:\n${s.disallowedTools.join('\n')}` : 'No deny rules'}>{s.disallowedTools.length} denied</span></>}</div></div>
        <div className="wide"><div className="k">prompt</div><div className="mono">{r.prompt ? `${r.prompt.armory}:${r.prompt.path}` : '-'}</div></div>
      </div>
    </a>
  );
}

function LonghallRoutines({ onMenu }: { onMenu: () => void }) {
  const [data, setData] = useState<ListResp | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [dlg, setDlg] = useState<{ routine: RoutineView | null } | null>(null);
  const load = () => api<ListResp>('/api/routines').then(r => { setData(r); setErr(null); }, e => setErr(e.message));
  const merge = (r: RoutineView) => setData(d => {
    if (!d) return d;
    const i = d.routines.findIndex(x => x.id === r.id);
    const routines = [...d.routines];
    if (i >= 0) routines[i] = { ...routines[i], ...r }; else routines.push(r);
    return { ...d, routines };
  });
  const drop = (id: number) => setData(d => (d ? { ...d, routines: d.routines.filter(x => x.id !== id) } : d));

  useEffect(() => {
    load();
    const t = setInterval(load, 30e3);
    const off = onEvent(ev => {
      if (ev.type === 'routine' && ev.routine) merge(ev.routine);
      else if (ev.type === 'routine.removed') drop(ev.id);
    });
    return () => { clearInterval(t); off(); };
  }, []); // eslint-disable-line

  const list = data ? [...data.routines].sort((a, b) => a.name.localeCompare(b.name)) : [];
  // 0.27.1 (owner, 8.12): routines awaiting approval on top, with Approve all
  const { awaiting, rest } = awaitingFirst(list);
  const sessionRoutines = rest.filter(r => r.kind === 'session' && r.session);
  const orderRoutines = rest.filter(r => !(r.kind === 'session' && r.session));
  const [approving, setApproving] = useState(false);
  const approveAll = async () => {
    const todo = awaiting.filter(r => r.approval);
    const c = await confirmDialog({ title: `Approve the dispatcher's changes of ${todo.length} routine${todo.length === 1 ? '' : 's'}?`, warn: true, confirmLabel: 'Approve all',
      body: <div data-testid="routines-approve-all-plan">
        <ul style={{ margin: 0, paddingLeft: 18 }}>{todo.map(r => <li key={r.id}>{routineApprovalLine(r)}</li>)}</ul>
        <div style={{ marginTop: 6 }}>Each routine will run its steps, allow rules and environment on its machine as your user, without asking - on its schedule and on "Run now". The changes are listed on each routine's page.</div>
      </div> });
    if (!c.ok) return;
    setApproving(true);
    const outs: ApproveOutcome[] = [];
    try {
      for (const r of todo) {
        try { const x = await api<{ routine: RoutineView }>(`/api/routines/${r.id}/approve`, { body: { changedAt: r.approval!.changedAt } }); merge(x.routine); outs.push({ id: r.id, title: r.name, ok: true }); }
        catch (e: any) { outs.push({ id: r.id, title: r.name, ok: false, reason: 'error', message: e.message }); }
      }
      const s = approveAllSummary(outs, 'routine');
      toast(s.text, s.tone, 8000);
      for (const l of s.left) toast(l, 'error', 12000);
    } finally { setApproving(false); load(); }
  };
  return (
    <section data-testid="longhall-routines">
      <div className="row rl-head">
        <button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button>
        <h1 className="grow"><CalendarClock size={18} style={{ verticalAlign: -3 }} /> Routines</h1>
        <button className="btn sm" onClick={() => setDlg({ routine: null })} data-testid="new-routine" title="A routine that puts an order from a template on the board"><Plus size={14} /> New order routine</button>
        <a className="btn primary sm" href={href.routine('new')} data-testid="new-session-routine"><Plus size={14} /> New routine</a>
      </div>
      <p className="lead rl-lead">Cron{data?.tz ? <> (time zone <b>{data.tz}</b>)</> : null} starts a Longhall session with the routine's prompt file from the armory; order routines put an order from a template on the board instead. Before every run Longhall checks concurrency, a previous run still going and the usage limits.</p>
      <div className={cls('limit-line', data?.limit?.source === 'override' && 'override')} data-testid="routines-limit" data-source={data?.limit?.source || ''}><Gauge size={14} /> {data ? limitText(data.limit) : <span className="spinner" />}</div>
      {err && <div className="warn"><div>{err}</div></div>}
      {awaiting.length > 0 && <div className="rl-await" data-testid="routines-awaiting">
        <div className="rl-await-head"><ShieldAlert size={15} /><span className="grow"><b>{awaiting.length} routine{awaiting.length === 1 ? '' : 's'} awaiting your approval</b> <span className="faint">the dispatcher changed their steps, allow rules or environment; they are skipped until approved</span></span>
          <button className="btn sm primary" disabled={approving} onClick={approveAll} data-testid="routines-approve-all">{approving ? <span className="spinner" /> : <Check size={13} />} Approve all</button></div>
        <div className="rlist">
          {awaiting.map(r => r.kind === 'session' && r.session ? <SessionRoutineCard key={r.id} r={r} onChange={merge} /> : <RoutineCard key={r.id} r={r} onChange={merge} onRemoved={drop} onEdit={x => setDlg({ routine: x })} />)}
        </div>
      </div>}
      <div className="rlist">
        {sessionRoutines.map(r => <SessionRoutineCard key={r.id} r={r} onChange={merge} />)}
        {orderRoutines.length > 0 && <h2 className="rl-sub">Order routines <span className="faint">put an order on the board</span></h2>}
        {orderRoutines.map(r => <RoutineCard key={r.id} r={r} onChange={merge} onRemoved={drop} onEdit={x => setDlg({ routine: x })} />)}
        {data && !list.length && <div className="rl-empty"><CalendarClock size={20} /><div><b>No routines yet.</b><div className="muted">A routine runs a prompt on a schedule as a Longhall session - start with New routine.</div></div></div>}
      </div>
      {dlg && <RoutineDialog routine={dlg.routine} onClose={() => setDlg(null)} onSaved={merge} />}
    </section>
  );
}

export function RoutinesPage({ onMenu }: { onMenu: () => void }) {
  return (
    <div className="page" data-testid="routines-page"><div className="page-inner">
      <LonghallRoutines onMenu={onMenu} />
    </div></div>
  );
}

// 0.26.23: useRoutinesAwaiting moved to ../routinesAwaiting (the sidebar needs it; this page loads on first use)
export { useRoutinesAwaiting } from '../routinesAwaiting';
