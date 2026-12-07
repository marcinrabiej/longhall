// Learned approvals: "allow always" rules accumulated in user, project and local settings on every node, grouped by
// rule, with an action to promote a rule to a policy in an armory (distributed as a settings fragment).
import { useState } from 'react';
import { api } from '../../api';
import { toast } from '../../store';
import { homeShort } from '../../util';
import { confirmDialog } from '../Dialog';
import { useApi, Loading, Overview, ErrBox, RefreshBtn } from './common';

export function ApprovalsTab({ ov }: { ov: Overview | null }) {
  const ap = useApi<any>('/api/armory/approvals');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'allow' | 'deny' | 'all'>('allow');
  const armories = (ov?.armories || []).filter(a => !a.error);
  const list = (ap.data?.approvals || []).filter((a: any) => (kind === 'all' || a.kind === kind) && (!q || a.rule.toLowerCase().includes(q.toLowerCase())));
  const tools = [...new Set<string>(list.map((a: any) => a.tool))];
  const promote = async (a: any) => {
    if (!armories.length) { toast('Register an armory first', 'error'); return; }
    const c = await confirmDialog({ title: 'Promote to a policy', confirmLabel: 'Promote', body: <>Adds <code>{a.rule}</code> to <code>settings/{a.kind === 'deny' ? 'deny-rules' : 'learned-approvals'}.json</code> of the armory below (and its origin to <code>policies/learned-approvals.json</code>). A personal armory distributes it to its nodes' user settings; a team armory only to the team's mapped projects. Armories: {armories.map(x => `${x.name} (${x.kind})`).join(', ')}.</>, input: { placeholder: 'armory name', initial: (armories.find(x => x.kind === 'personal') || armories[0]).name } });
    if (!c.ok) return;
    try { const r = await api('/api/armory/approvals/promote', { body: { rule: a.rule, kind: a.kind === 'deny' ? 'deny' : 'allow', armory: c.value } }); toast(r.added ? `Promoted to ${r.armory}:${r.fragment}` : `Already in ${r.armory}:${r.fragment}`, 'ok'); ap.reload(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  return (
    <div data-testid="armory-approvals">
      <div className="row" style={{ marginBottom: 10 }}>
        <input className="input" style={{ maxWidth: 280 }} placeholder="filter rules" value={q} onChange={e => setQ(e.target.value)} data-testid="approvals-filter" />
        <select className="input" style={{ width: 120 }} value={kind} onChange={e => setKind(e.target.value as any)}><option value="allow">allow</option><option value="deny">deny</option><option value="all">all</option></select>
        <span className="faint" style={{ fontSize: 12 }}>{list.length} rule(s) from {(ap.data?.nodes || []).join(', ')}</span>
        <span className="grow" /><RefreshBtn loading={ap.loading} onClick={() => ap.reload(true)} />
      </div>
      <ErrBox err={ap.err} />
      {ap.loading && !ap.data && <Loading />}
      {(ap.data?.unavailable || []).map((u: any, i: number) => <div key={i} className="info-box">{u.node}: {u.error}</div>)}
      {tools.map(t => (
        <div key={t} className="box" style={{ marginBottom: 10 }} data-testid="approvals-group" data-tool={t}>
          <div className="box-t">{t}</div>
          <table className="t"><thead><tr><th>rule</th><th>where (node, scope, project)</th><th>policy</th><th></th></tr></thead>
            <tbody>{list.filter((a: any) => a.tool === t).map((a: any) => <tr key={a.kind + a.rule} data-testid="approval-row" data-rule={a.rule}>
              <td className="mono" style={{ overflowWrap: 'anywhere', maxWidth: 420 }}>{a.kind !== 'allow' && <span className="badge permission">{a.kind}</span>} {a.rule}</td>
              <td style={{ fontSize: 12 }}>{a.occurrences.slice(0, 6).map((o: any, i: number) => <div key={i}>{o.node} · {o.scope}{o.project ? ` · ${homeShort(o.project)}` : ''}</div>)}{a.occurrences.length > 6 && <div className="faint">+{a.occurrences.length - 6} more</div>}</td>
              <td>{a.promoted.map((p: any) => <span key={p.armory + p.fragment} className="badge idle">{p.armory}:{p.fragment}</span>)}</td>
              <td>{a.redacted ? <span className="faint" style={{ fontSize: 11.5 }} title="the rule contains a credential">contains a secret</span> : a.kind !== 'ask' && !a.promoted.length && <button className="btn sm" onClick={() => promote(a)} data-testid="approval-promote">Promote…</button>}</td>
            </tr>)}</tbody></table>
        </div>
      ))}
      {ap.data && !list.length && <div className="faint">No rules.</div>}
    </div>
  );
}
