// Top bar of the Library (above the three columns, so it is seen without scrolling): "N changes waiting for deploy" (GET /api/armory/library/pending) with "Review and deploy"
// and the drawer "Review before deploy": the changes grouped by machine, machines that are not deployed and why, the
// repository places that need a branch (information only), the hub's notes, the note about running sessions, and
// "Deploy to all linked places" (POST /api/armory/library/deploy with the pending hash). A list that changed meanwhile
// (409 STALE) replaces the drawer's content and asks to review again; after a deploy each machine's result is listed,
// failures included. The bar is hidden while nothing waits.
import { useState } from 'react';
import { AlertTriangle, Check, UploadCloud } from 'lucide-react';
import { api } from '../../../api';
import { cls } from '../../../util';
import { barText, deployBody, deployResultLines, deploySummary, drawerModel, DRAWER_NOTE, isStale, type DeployResult, type Pending } from '../../../libedit';
import { MsgLine, useReturnFocus, type Editor } from './editing';

export function DeployBar({ ed }: { ed: Editor }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<DeployResult | null>(null);
  const mark = useReturnFocus(open);
  const p = ed.pending;
  const text = barText(p);
  if (!text && !result && !ed.pendingErr) return null;
  const d = p ? drawerModel(p, ed.lib) : null;
  const deploy = async () => {
    if (!p) return;
    setResult(null);
    const r = await ed.read<DeployResult | { stale: Pending }>('deploy', async () => {
      try { return await api<DeployResult>('/api/armory/library/deploy', { body: deployBody(p) }); }
      catch (e: any) { if (isStale(e) && e.data?.pending) return { stale: e.data.pending as Pending }; throw e; }
    });
    if (!r) return;
    if ('stale' in r) { ed.setPending(r.stale); ed.say('deploy', { text: 'What a deploy would change is different from the list you reviewed: the list below is the new one, review it again.', tone: 'info' }); return; }
    setResult(r);
    ed.reloadPending(); ed.reloadLib();
  };
  const lines = result ? deployResultLines(result, ed.lib) : [];
  return <>
    <div className={cls('lib-deploybar', (p?.count || 0) > 0 && 'has')} data-testid="lib-deploybar">
      <span data-testid="lib-deploy-count">{text ? <><b>{text.replace(/ waiting for deploy$/, '')}</b>{/waiting for deploy$/.test(text) ? ' waiting for deploy' : ''}</> : result ? deploySummary(result) : ''}</span>
      {ed.pendingErr && <span className="faint" data-testid="lib-pending-error">Pending changes were not read: {ed.pendingErr}</span>}
      {ed.pendingLoading && <span className="spinner" aria-label="Reading what waits for deploy" />}
      <span className="grow" />
      {(text || result) && <button className="btn sm" aria-expanded={open} onClick={e => { mark(e.currentTarget); setOpen(!open); }} data-testid="lib-deploy-review">{open ? 'Hide' : 'Review and deploy'}</button>}
    </div>
    {open && <div className="lib-drawer" data-testid="lib-deploy-drawer" role="region" aria-label="Review before deploy">
      <b>Review before deploy</b>
      {d?.blocked && <div className="warn" data-testid="lib-drawer-blocked"><AlertTriangle size={16} /><div>{d.blocked}</div></div>}
      {d && d.machines.map(m => <div key={m.node} className="lib-dmachine" data-testid={`lib-drawer-machine-${m.node}`}>
        <div className="lib-dm-head">{m.node} <span className="faint">{m.count} change{m.count === 1 ? '' : 's'}</span></div>
        <ul>{m.items.map(i => <li key={i.key} title={i.path}>{i.text} <span className="faint mono lib-dpath">{i.path}</span></li>)}</ul>
        {m.notes.length > 0 && <ul className="lib-diffs">{m.notes.map(n => <li key={n}>{n}</li>)}</ul>}
      </div>)}
      {d && d.skipped.length > 0 && <div data-testid="lib-drawer-skipped"><div className="lib-label">NOT DEPLOYED</div><ul>{d.skipped.map(x => <li key={x.node}>{x.text}</li>)}</ul></div>}
      {d && d.branches.length > 0 && <div data-testid="lib-drawer-branches"><div className="lib-label">NEED A BRANCH (NOT PART OF THE DEPLOY)</div>
        <ul>{d.branches.map(b => <li key={b.key}>{b.text}{b.reason && <span className="faint"> ({b.reason})</span>}</li>)}</ul></div>}
      {d && d.notes.length > 0 && <ul className="lib-diffs" data-testid="lib-drawer-notes">{d.notes.map(n => <li key={n}>{n}</li>)}</ul>}
      <span className="faint" data-testid="lib-drawer-note">{DRAWER_NOTE}</span>
      <MsgLine ed={ed} k="deploy" />
      {result && <div className="lib-results" data-testid="lib-deploy-results">
        <span className={cls('lib-check', result.ok ? 'ok' : 'bad')}>{result.ok ? <Check size={14} /> : <AlertTriangle size={14} />} {deploySummary(result)}</span>
        <ul>{lines.map(l => <li key={l.node} className={l.ok ? 'ok' : 'bad'}>{l.text}{l.notes.map(n => <div key={n} className="faint">{n}</div>)}</li>)}</ul>
      </div>}
      <div className="row">
        <button className="btn primary sm" disabled={!d?.canDeploy || !!ed.busy} onClick={deploy} data-testid="lib-deploy-go">{ed.busy === 'deploy' ? <span className="spinner" /> : <UploadCloud size={13} />} Deploy to all linked places</button>
      </div>
    </div>}
  </>;
}
