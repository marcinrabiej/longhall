// 0.27.1 (owner, 8.12.2026): what waits for you in the Armory, at the top of every section, with two separate buttons:
// "Deploy all" (every machine with changes, one reviewed list: GET /api/armory/library/pending, POST
// /api/armory/library/deploy with its hash) and "Approve all" (every open proposal that can be accepted without
// overwriting a newer armory change). Hidden while nothing waits.
import { useEffect, useRef, useState } from 'react';
import { Check, Clock, Inbox, UploadCloud } from 'lucide-react';
import { api } from '../../api';
import { onEvent, toast } from '../../store';
import { confirmDialog } from '../Dialog';
import { deployResultLines, deploySummary, isStale, type DeployResult, type Pending } from '../../libedit';
import { approveAllSummary, approvePlan, deployAllPlan, deployAllText, type ProposalRow } from '../../bulkActions';
import { needsClick, runApproveAll, type PendingDeploy } from './Proposals';

/** The library's pending list (what Deploy all deploys), read again on armory and proposal events and every minute. */
function useLibraryPending(): [Pending | null, () => void] {
  const [p, setP] = useState<Pending | null>(null);
  const load = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true;
    load.current = () => { api<Pending>('/api/armory/library/pending').then(r => { if (alive) setP(r); }, () => {}); };
    load.current();
    const off = onEvent(ev => { if (ev.type === 'armory' || ev.type === 'proposal') load.current(); });
    const t = setInterval(() => load.current(), 60e3);
    return () => { alive = false; off(); clearInterval(t); };
  }, []);
  return [p, () => load.current()];
}

/** Open proposals (the rows Approve all accepts), refreshed on proposal events. */
function useOpenProposalRows(): [ProposalRow[], () => void] {
  const [rows, setRows] = useState<ProposalRow[]>([]);
  const load = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true;
    load.current = () => { api<{ proposals: ProposalRow[] }>('/api/armory/proposals?status=open&limit=100').then(r => { if (alive) setRows(r.proposals || []); }, () => {}); };
    load.current();
    const off = onEvent(ev => { if (ev.type === 'proposal') load.current(); });
    const t = setInterval(() => load.current(), 120e3);
    return () => { alive = false; off(); clearInterval(t); };
  }, []);
  return [rows, () => load.current()];
}

export function ArmoryActionBar({ pend, onChanged }: { pend: PendingDeploy | null; onChanged: () => void }) {
  const [lib, reloadLib] = useLibraryPending();
  const [rows, reloadRows] = useOpenProposalRows();
  const [busy, setBusy] = useState<'' | 'deploy' | 'approve'>('');
  const deployText = deployAllText(lib);
  // 0.23.13: changes the automatic deploy takes by itself are "on the way"; the button deploys them now
  const onTheWay = !!lib?.count && needsClick(pend) === 0 && !!pend?.autoDeploy?.enabled;
  if (!deployText && !rows.length) return null;

  const deployAll = async () => {
    if (!lib) return;
    const plan = deployAllPlan(lib);
    const c = await confirmDialog({
      title: `Deploy ${plan.count} change${plan.count === 1 ? '' : 's'} to ${plan.machines.map(m => m.node).join(', ')}?`, confirmLabel: 'Deploy all',
      body: <div data-testid="deploy-all-plan">
        {plan.blocked && <div className="warn"><div>{plan.blocked}</div></div>}
        {plan.machines.map(m => <div key={m.node} style={{ marginBottom: 6 }}><b>{m.node}</b> <span className="faint">{m.count} change{m.count === 1 ? '' : 's'}</span>
          <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>{m.lines.map((l, i) => <li key={i}>{l}</li>)}{m.more > 0 && <li className="faint">and {m.more} more</li>}</ul></div>)}
        {plan.skipped.length > 0 && <div className="faint">Not deployed: {plan.skipped.join('; ')}</div>}
        <div className="faint" style={{ marginTop: 6 }}>Every file is backed up first. Files changed on a machine since the last deploy (drift) are skipped.</div>
      </div>,
    });
    if (!c.ok) return;
    setBusy('deploy');
    try {
      const r = await api<DeployResult>('/api/armory/library/deploy', { body: { confirm: true, expectHash: lib.hash } });
      toast(deploySummary(r), r.ok ? 'ok' : 'error', 8000);
      for (const l of deployResultLines(r).filter(x => !x.ok)) toast(l.text, 'error', 10000);
    } catch (e: any) {
      toast(isStale(e) ? 'What a deploy would change is different from the list you reviewed - press Deploy all again to see the new list.' : `Not deployed: ${e.message}`, isStale(e) ? 'info' : 'error', 9000);
    } finally { setBusy(''); reloadLib(); onChanged(); }
  };

  const approveAll = async () => {
    // 0.27.2: of proposals of the same file only the newest is accepted; the older ones it replaces are closed
    const plan = approvePlan(rows);
    const line = (p: ProposalRow) => <><b>#{p.id}</b> {p.title} <span className="faint">({p.files.map(f => `${f.action} ${f.path}`).join(', ')})</span></>;
    const c = await confirmDialog({
      title: `Approve ${plan.accept.length} proposal${plan.accept.length === 1 ? '' : 's'}?`, confirmLabel: 'Approve all',
      body: <div data-testid="approve-all-plan">
        <ul style={{ margin: 0, paddingLeft: 18 }}>{plan.accept.map(p => <li key={p.id}>{line(p)}</li>)}</ul>
        {plan.replaced.length > 0 && <div style={{ marginTop: 8 }} data-testid="approve-all-replaced"><b>Closed as replaced</b> <span className="faint">(a newer proposal changes the same files; nothing of these is written)</span>
          <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>{plan.replaced.map(({ row, by }) => <li key={row.id}><b>#{row.id}</b> {row.title} <span className="faint">→ replaced by #{by.id}</span></li>)}</ul></div>}
        {plan.overlap.length > 0 && <div style={{ marginTop: 8 }} data-testid="approve-all-overlap"><b>Left for you</b> <span className="faint">(a newer proposal changes part of the same files)</span>
          <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>{plan.overlap.map(({ row, with: w }) => <li key={row.id}><b>#{row.id}</b> {row.title} <span className="faint">- overlaps #{w.id}</span></li>)}</ul></div>}
        <div className="faint" style={{ marginTop: 6 }}>Each is written into its armory, as with Accept on its page. A proposal whose files changed in the armory since it was made is left for you to review. Deploying is a separate step.</div>
      </div>,
    });
    if (!c.ok) return;
    setBusy('approve');
    try {
      const s = approveAllSummary(await runApproveAll(plan));
      toast(s.text, s.tone, 8000);
      for (const l of s.left) toast(l, 'info', 15000);
    } finally { setBusy(''); reloadRows(); reloadLib(); onChanged(); }
  };

  return (
    <div className="armory-actions" data-testid="armory-actions">
      {deployText && <div className="aa-item" data-testid="aa-deploy">
        {onTheWay ? <Clock size={15} /> : <UploadCloud size={15} />}
        <span className="grow"><b>{deployText}</b>{onTheWay && <span className="faint"> · on the way automatically</span>}</span>
        <button className={onTheWay ? 'btn sm' : 'btn sm primary'} disabled={!!busy || !lib?.count || !!lib?.blocked} onClick={deployAll} data-testid="deploy-all" title={lib?.blocked || 'Deploy every waiting change to every machine'}>
          {busy === 'deploy' ? <span className="spinner" /> : <UploadCloud size={13} />} {onTheWay ? 'Deploy now' : 'Deploy all'}</button>
      </div>}
      {rows.length > 0 && <div className="aa-item" data-testid="aa-proposals">
        <Inbox size={15} />
        <span className="grow"><b>{rows.length} proposal{rows.length === 1 ? '' : 's'}</b> waiting for your decision · <a href="#/armory/proposals">review</a></span>
        <button className="btn sm primary" disabled={!!busy} onClick={approveAll} data-testid="approve-all-proposals" title="Accept every open proposal (a conflicting one is left for you)">
          {busy === 'approve' ? <span className="spinner" /> : <Check size={13} />} Approve all</button>
      </div>}
    </div>
  );
}
