// Armory proposals (0.16.0): a session proposes a change of armory files (MCP armory action=propose, token scope
// "propose"); nothing is written until the user accepts it here. Accepting writes the files (auto-commit when on) and
// records it in the history; deploying to the nodes stays a separate step (Layers / Skills > Preview > Deploy).
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, FileText, X } from 'lucide-react';
import { api, ApiError } from '../../api';
import { onEvent, toast } from '../../store';
import { cls, fmtTime } from '../../util';
import { confirmDialog } from '../Dialog';
import { UnifiedDiff, AddedText } from '../Diff';
import { useApi, Loading, ErrBox, RefreshBtn, Seg } from './common';
import { acceptFailure, approveAllSummary, approvePlan, leftLine, newerOf, type ApproveOutcome, type ProposalRow } from '../../bulkActions';

const STATUS_CLS: Record<string, string> = { open: 'working', accepted: 'idle', rejected: 'permission', superseded: 'unknown' };
const ACTION_CLS: Record<string, string> = { add: 'idle', change: 'working', remove: 'permission' };
const StatusBadge = ({ s }: { s: string }) => <span className={cls('badge', STATUS_CLS[s] || '')} data-status={s}>{s}</span>;
const FileAction = ({ a }: { a: string }) => <span className={cls('badge', ACTION_CLS[a] || '')}>{a}</span>;

/** Open proposals - the count next to "Armory" in the sidebar and on the tab; refreshed on proposal events. */
export function useOpenProposals(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => api<any>('/api/armory/proposals?status=open&limit=100').then(r => { if (alive) setN((r.proposals || []).length); }, () => {});
    load();
    const off = onEvent(ev => { if (ev.type === 'proposal') load(); });
    const t = setInterval(load, 120e3);
    return () => { alive = false; off(); clearInterval(t); };
  }, []);
  return n;
}

export interface PendingDeploy { nodes: { node: string; count: number; auto?: number; items: { item: string; action: string; tool: string | null; auto?: boolean }[]; error?: string }[]; total: number; autoTotal?: number; autoDeploy?: { enabled: boolean; intervalSec: number }; at: string }
/** 0.23.13: the changes that wait for a Deploy click: without those the automatic deploy takes by itself. */
export const needsClick = (p: PendingDeploy | null | undefined, node?: string): number =>
  (p?.nodes || []).filter(x => !node || x.node === node).reduce((a, x) => a + Math.max(0, x.count - (x.auto || 0)), 0);
/** "two to four minutes": a change is deployed at the first tick after it stood unchanged for one interval. */
export const autoWindow = (p: PendingDeploy | null | undefined): string => {
  const m = Math.max(1, Math.round((p?.autoDeploy?.intervalSec || 120) / 60));
  return `${m} to ${2 * m} minutes`;
};
/**
 * 0.16.9: undeployed armory changes per enrolled node (what a deploy would write now). A layer can change without a
 * proposal (a session edits the armory directly), so Armory needs its own mark. Refreshed every minute, after an armory
 * event and on demand.
 */
export function usePendingDeploy(): [PendingDeploy | null, (refresh?: boolean) => void] {
  const [d, setD] = useState<PendingDeploy | null>(null);
  const load = useRef<(refresh?: boolean) => void>(() => {});
  useEffect(() => {
    let alive = true;
    load.current = (refresh = false) => { api<PendingDeploy>(`/api/armory/pending${refresh ? '?refresh=1' : ''}`).then(r => { if (alive) setD(r); }, () => {}); };
    load.current();
    const off = onEvent(ev => { if (ev.type === 'proposal' || ev.type === 'armory') load.current(); });
    // every minute: a change the automatic deploy takes is on this list for a few minutes only
    const t = setInterval(() => load.current(), 60e3);
    return () => { alive = false; off(); clearInterval(t); };
  }, []);
  return [d, (refresh?: boolean) => load.current(refresh)];
}

/** Accepts the given proposals one after another (no force: a conflict is left for its page). */
export async function acceptProposals(rows: ProposalRow[]): Promise<ApproveOutcome[]> {
  const outs: ApproveOutcome[] = [];
  for (const p of rows) {
    try { await api(`/api/armory/proposals/${p.id}/accept`, { body: {} }); outs.push({ id: p.id, title: p.title, ok: true }); }
    catch (e: any) { outs.push({ id: p.id, title: p.title, ok: false, reason: acceptFailure(e instanceof ApiError ? e : { message: e?.message }), message: e?.message, changedBy: e instanceof ApiError ? e.data?.changedBy : undefined }); }
  }
  return outs;
}

/**
 * 0.27.2: Approve all as planned (approvePlan): accept the newest proposal of each file, then close the older ones it
 * replaces (only when that newer one was accepted), leave partial overlaps for the user.
 */
export async function runApproveAll(plan: ReturnType<typeof approvePlan<ProposalRow>>): Promise<ApproveOutcome[]> {
  const outs = await acceptProposals(plan.accept);
  const accepted = new Set(outs.filter(o => o.ok).map(o => o.id));
  for (const { row, by } of plan.replaced) {
    if (!accepted.has(by.id)) { outs.push({ id: row.id, title: row.title, ok: false, reason: 'overlap', with: by.id }); continue; }
    try { await api(`/api/armory/proposals/${row.id}/supersede`, { body: { by: by.id } }); outs.push({ id: row.id, title: row.title, ok: true, replacedBy: by.id }); }
    catch (e: any) { outs.push({ id: row.id, title: row.title, ok: false, reason: 'error', message: e?.message }); }
  }
  for (const { row, with: w } of plan.overlap) outs.push({ id: row.id, title: row.title, ok: false, reason: 'overlap', with: w.id });
  return outs;
}

export function ProposalsTab({ id }: { id?: number }) {
  return id ? <ProposalDetail id={id} /> : <ProposalList />;
}

function ProposalList() {
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const l = useApi<any>(`/api/armory/proposals?limit=200${filter === 'open' ? '&status=open' : ''}`, [filter]);
  useEffect(() => onEvent(ev => { if (ev.type === 'proposal') l.reload(); }), []); // eslint-disable-line react-hooks/exhaustive-deps
  const rows: any[] = l.data?.proposals || [];
  // 0.27.1: Accept from the list (a proposal that would overwrite a newer armory change opens its page instead)
  const [accepting, setAccepting] = useState<number | null>(null);
  const acceptRow = async (e: React.MouseEvent, p: ProposalRow) => {
    e.preventDefault(); e.stopPropagation();
    setAccepting(p.id);
    try {
      const [o] = await acceptProposals([p]);
      if (o.reason === 'conflict') { location.hash = `#/armory/proposals/${p.id}`; toast(leftLine(o), 'info', 10000); return; }
      const s = approveAllSummary([o]);
      toast(o.ok ? `Proposal #${p.id} accepted` : s.left[0] || s.text, o.ok ? 'ok' : 'error', 8000);
    } finally { setAccepting(null); l.reload(); }
  };
  return (
    <div data-testid="armory-proposals">
      <p className="muted" style={{ marginTop: 0 }}>Changes of rules and skills proposed by sessions (MCP <code>armory</code>, action <code>propose</code>). Nothing reaches the armory until you accept it; deploying to the nodes is a separate step after that.</p>
      <div className="row" style={{ marginBottom: 10 }}>
        <Seg value={filter} onChange={setFilter} testid="proposals-filter" options={[{ v: 'open', label: 'Open' }, { v: 'all', label: 'All' }]} />
        <span className="grow" /><RefreshBtn loading={l.loading} onClick={() => l.reload()} />
      </div>
      <ErrBox err={l.err} />
      {l.loading && !l.data && <Loading />}
      {rows.map(p => (
        <a key={p.id} className="box proposal-card" href={`#/armory/proposals/${p.id}`} data-testid="proposal-row" data-id={p.id} data-status={p.status}>
          <div className="row"><FileText size={14} /><b>#{p.id} {p.title}</b><StatusBadge s={p.status} /><span className="grow" /><span className="faint">{fmtTime(p.at)}</span>
            {p.status === 'open' && <button className="btn sm" disabled={accepting !== null} onClick={e => acceptRow(e, p)} data-testid="proposal-row-accept" title="Write the files into the armory (no deploy)">{accepting === p.id ? <span className="spinner" /> : <Check size={13} />} Accept</button>}</div>
          <div className="faint proposal-meta">{p.source || p.actor} · {p.armory} · {p.files.map((f: any) => `${f.action} ${f.path}`).join(', ')}{p.decidedBy ? ` · ${p.status} by ${p.decidedBy}` : ''}{p.status === 'superseded' && p.note ? ` · ${p.note}` : ''}</div>
          {p.status === 'open' && newerOf(p, rows).length > 0 && <div className="faint" data-testid="proposal-row-newer"><AlertTriangle size={12} /> newer proposal of the same file: {newerOf(p, rows).map(n => `#${n.id}`).join(', ')}</div>}
        </a>
      ))}
      {l.data && !rows.length && <div className="box muted">{filter === 'open' ? 'No open proposals.' : 'No proposals yet.'}</div>}
    </div>
  );
}

function ProposalDetail({ id }: { id: number }) {
  const d = useApi<any>(`/api/armory/proposals/${id}`, [id]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const p = d.data;
  const conflicts: string[] = (p?.files || []).filter((f: any) => f.conflict).map((f: any) => f.path);
  // 0.27.2: accepted proposals this accept would undo, and newer proposals of the same files (usually its new version)
  const undoes: any[] = [...new Map((p?.files || []).filter((f: any) => f.changedBy).map((f: any) => [f.changedBy.id, f.changedBy])).values()];
  const newer: any[] = p?.newer || [];
  const mine: string[] = (p?.files || []).map((f: any) => f.path);
  const replacer = [...newer].reverse().find((n: any) => mine.every(x => n.paths.includes(x)));
  const supersede = async (by: any) => {
    const r = await confirmDialog({ title: `Close #${id} as replaced by #${by.id}?`, body: <>#{by.id} <b>{by.title}</b> ({by.status}) changes the same file{mine.length === 1 ? '' : 's'}. #{id} is closed without writing anything; its content stays readable here.</>, confirmLabel: `Close as replaced by #${by.id}` });
    if (!r.ok) return;
    setBusy('supersede');
    try { await api(`/api/armory/proposals/${id}/supersede`, { body: { by: by.id } }); toast(`Proposal #${id} closed as replaced by #${by.id}`, 'ok', 6000); }
    catch (e: any) { toast(`Not done: ${e.message}`, 'error', 8000); }
    finally { setBusy(''); d.reload(); }
  };
  const decide = async (what: 'accept' | 'reject') => {
    let force = false;
    if (what === 'accept' && conflicts.length) {
      const r = undoes.length
        ? await confirmDialog({ title: `Undo proposal ${undoes.map(u => `#${u.id}`).join(', ')}?`, body: <><code>{conflicts.join(', ')}</code> now hold{conflicts.length === 1 ? 's' : ''} the content of {undoes.map(u => <span key={u.id}>#{u.id} <b>{u.title}</b>, accepted {fmtTime(u.decidedAt)}; </span>)}it was accepted after #{id} was made. Accepting #{id} puts this older version back and the changes of {undoes.map(u => `#${u.id}`).join(', ')} are lost (lines marked - in the diff above). If {undoes.map(u => `#${u.id}`).join(', ')} is the newer version of this proposal, close this one as replaced instead.</>, confirmLabel: `Undo ${undoes.map(u => `#${u.id}`).join(', ')} and accept`, danger: true })
        : await confirmDialog({ title: 'Overwrite newer changes?', body: <>These files changed in the armory after the proposal was made: <code>{conflicts.join(', ')}</code>. Accepting replaces them with the proposed content (the diff above shows what is lost).</>, confirmLabel: 'Accept and overwrite', danger: true });
      if (!r.ok) return;
      force = true;
    }
    setBusy(what);
    try {
      const r = await api<any>(`/api/armory/proposals/${id}/${what}`, { body: { note: note.trim() || undefined, force: force || undefined } });
      toast(what === 'accept' ? `Proposal #${id} accepted: ${r.paths.length} file${r.paths.length === 1 ? '' : 's'} written${r.commit?.committed ? ` (commit ${String(r.commit.head).slice(0, 7)})` : ''} - deploy from Layers / Skills` : `Proposal #${id} rejected`, 'ok', 6000);
      d.reload();
    } catch (e: any) {
      toast(e instanceof ApiError && e.code === 'CONFLICT' ? `${e.message}` : `Not done: ${e.message}`, 'error', 8000);
      d.reload();
    } finally { setBusy(''); }
  };
  return (
    <div data-testid="proposal-detail" data-id={id}>
      <div className="row" style={{ marginBottom: 10 }}><a href="#/armory/proposals" className="btn sm ghost">← Proposals</a><span className="grow" /><RefreshBtn loading={d.loading} onClick={() => d.reload()} /></div>
      <ErrBox err={d.err} />
      {d.loading && !d.data && <Loading />}
      {p && <>
        <div className="box">
          <div className="row"><h2 className="grow" style={{ margin: 0 }}>#{p.id} {p.title}</h2><StatusBadge s={p.status} /></div>
          <div className="faint proposal-meta">{p.source ? `${p.source} · ` : ''}{p.actor} · {fmtTime(p.at)} · armory <b>{p.armory}</b>{p.decidedBy ? ` · ${p.status} by ${p.decidedBy} ${fmtTime(p.decidedAt)}` : ''}</div>
          {p.reason && <div className="proposal-reason">{p.reason}</div>}
          {p.note && <div className="proposal-reason"><b>Decision note:</b> {p.note}</div>}
        </div>
        {p.status === 'open' && newer.length > 0 && <div className="warn" data-testid="proposal-newer">
          <AlertTriangle size={14} />
          <div className="grow">Newer proposal{newer.length === 1 ? '' : 's'} of the same file: {newer.map((n: any) => <span key={n.id}><a href={`#/armory/proposals/${n.id}`}>#{n.id} {n.title}</a> ({n.status}{n.decidedAt ? ` ${fmtTime(n.decidedAt)}` : ''}); </span>)}
            {replacer ? <>if #{replacer.id} is the new version of this one, close this one instead of accepting it.</> : <>each changes only part of these files - compare before accepting.</>}</div>
          {replacer && <button className="btn sm" disabled={!!busy} onClick={() => supersede(replacer)} data-testid="proposal-supersede">{busy === 'supersede' ? <span className="spinner" /> : <X size={13} />} Close as replaced by #{replacer.id}</button>}
        </div>}
        {p.files.map((f: any) => (
          <div key={f.path} className="box" data-testid="proposal-file" data-path={f.path} data-conflict={f.conflict ? '1' : '0'}>
            <div className="row"><FileAction a={f.action} /><span className="mono">{f.path}</span></div>
            {f.conflict && <div className="warn" style={{ marginTop: 6 }} data-testid="proposal-file-conflict"><AlertTriangle size={14} /><div>{f.changedBy
              ? <>Proposal <a href={`#/armory/proposals/${f.changedBy.id}`}>#{f.changedBy.id} {f.changedBy.title}</a> changed this file (accepted {fmtTime(f.changedBy.decidedAt)}) after this one was made. The diff is against #{f.changedBy.id}'s version: accepting this one undoes it (lines marked - are lost).</>
              : <>Changed in the armory since the proposal - the diff is against the current file; accepting overwrites that change.</>}</div></div>}
            <div style={{ marginTop: 6 }}>{f.diff ? <UnifiedDiff text={f.diff} /> : f.content ? <AddedText text={f.content} /> : <span className="muted">no difference to the current file</span>}</div>
          </div>
        ))}
        {p.status === 'open' && <div className="box">
          <input className="input" placeholder="Note (optional) - e.g. why it is rejected" value={note} onChange={e => setNote(e.target.value)} data-testid="proposal-note" />
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary" disabled={!!busy || !p.available} onClick={() => decide('accept')} data-testid="proposal-accept" title={p.available ? 'Write the files into the armory (no deploy)' : 'The armory is not reachable now (its node is offline)'}>{busy === 'accept' ? <span className="spinner" /> : <Check size={14} />} Accept{undoes.length ? ` (undo ${undoes.map(u => `#${u.id}`).join(', ')})` : conflicts.length ? ' (overwrite)' : ''}</button>
            <button className="btn" disabled={!!busy} onClick={() => decide('reject')} data-testid="proposal-reject">{busy === 'reject' ? <span className="spinner" /> : <X size={14} />} Reject</button>
            <span className="faint">Accepting writes the armory only; deploy to the nodes afterwards from Layers or Skills.</span>
          </div>
        </div>}
      </>}
    </div>
  );
}
