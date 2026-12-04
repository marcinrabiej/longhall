// Registered armories ({node, path}, kind, auto-commit) and the armory history.
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../store';
import { fmtTime } from '../../util';
import { confirmDialog } from '../Dialog';
import { useApi, Loading, Overview, ErrBox, RefreshBtn, where } from './common';

export function ArmoriesTab({ ov, onChanged }: { ov: Overview | null; onChanged: () => void }) {
  const [f, setF] = useState({ name: '', node: '', path: '', autoCommit: false });
  const [busy, setBusy] = useState(false);
  const register = async () => {
    setBusy(true);
    try { await api('/api/armory/armories', { body: { ...f, node: f.node || null } }); toast(`Registered ${f.name}`, 'ok'); setF({ name: '', node: '', path: '', autoCommit: false }); onChanged(); }
    catch (e: any) { toast(e.message, 'error', 9000); } finally { setBusy(false); }
  };
  const setAuto = async (name: string, on: boolean) => {
    try { await api(`/api/armory/armories/${encodeURIComponent(name)}/update`, { body: { autoCommit: on } }); onChanged(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  const remove = async (name: string) => {
    const c = await confirmDialog({ title: `Unregister armory ${name}?`, danger: true, confirmLabel: 'Unregister', body: 'Longhall forgets the armory. The checkout and the nodes stay as they are.' });
    if (!c.ok) return;
    try { await api(`/api/armory/armories/${encodeURIComponent(name)}/remove`, { body: {} }); toast(`Unregistered ${name}`, 'ok'); onChanged(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  return (
    <div data-testid="armory-armories">
      <div className="box">
        <table className="t"><thead><tr><th>name</th><th>kind</th><th>where</th><th>contents</th><th>auto-commit</th><th></th></tr></thead>
          <tbody>{(ov?.armories || []).map(a => <tr key={a.name} data-testid="armory-row" data-armory={a.name}>
            <td><b>{a.name}</b>{a.source === 'config' && <span className="faint"> (server.json)</span>}</td>
            <td>{a.kind || '?'}</td>
            <td className="mono" style={{ fontSize: 12 }}>{where(a)}</td>
            <td style={{ fontSize: 12 }}>{a.error ? <span className="err">{a.error}</span> : a.counts ? `${a.counts.layers} layers, ${a.counts.skills} skills, ${a.counts.fragments} fragments, ${a.counts.nodes} node maps${a.counts.members ? `, ${a.counts.members} members` : ''}` : ''}{a.errors?.length ? <div className="err">{a.errors.join('; ')}</div> : null}</td>
            <td><label className="check" style={{ margin: 0 }}><input type="checkbox" checked={a.autoCommit} disabled={a.source === 'config'} onChange={e => setAuto(a.name, e.target.checked)} data-testid="armory-autocommit" /> <span>{a.autoCommit ? 'on' : 'off'}</span></label></td>
            <td>{a.source === 'panel' && <button className="btn ghost icon sm" title="Unregister" onClick={() => remove(a.name)} data-testid="armory-remove"><Trash2 size={13} /></button>}</td>
          </tr>)}
            {!(ov?.armories || []).length && <tr><td colSpan={6} className="muted">No armories yet.</td></tr>}</tbody></table>
      </div>
      <h2>Register an armory</h2>
      <div className="box" data-testid="armory-register">
        <div className="row">
          <input className="input" style={{ maxWidth: 160 }} placeholder="name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} data-testid="register-name" />
          <select className="input" style={{ width: 170 }} value={f.node} onChange={e => setF({ ...f, node: e.target.value })} data-testid="register-node"><option value="">server's own disk</option>{(ov?.nodes || []).map(n => <option key={n.name} value={n.name}>{n.name}</option>)}</select>
          <input className="input grow" placeholder="~/dev/my-armory (checkout with armory.json)" value={f.path} onChange={e => setF({ ...f, path: e.target.value })} data-testid="register-path" />
          <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={f.autoCommit} onChange={e => setF({ ...f, autoCommit: e.target.checked })} /> <span>auto-commit</span></label>
          <button className="btn primary" onClick={register} disabled={busy || !f.name || !f.path} data-testid="register-submit"><Plus size={14} /> Register</button>
        </div>
        <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>The armory is read and written through the agent of the chosen machine (it never needs to be pushed anywhere). Auto-commit commits each change made through Longhall; it is off by default and never pushes.</div>
      </div>
    </div>
  );
}

export function HistoryTab() {
  const h = useApi<any>('/api/armory/history?limit=200');
  return (
    <div data-testid="armory-history">
      <div className="row" style={{ marginBottom: 10 }}><span className="grow" /><RefreshBtn loading={h.loading} onClick={() => h.reload()} /></div>
      <ErrBox err={h.err} />
      {h.loading && !h.data && <Loading />}
      <div className="box"><table className="t"><thead><tr><th>when</th><th>who</th><th>action</th><th>node</th><th>armory</th><th>what</th></tr></thead>
        <tbody>{(h.data?.rows || []).map((r: any) => <tr key={r.id} data-testid="history-row" data-action={r.action}><td className="nowrap">{fmtTime(r.at)}</td><td className="mono">{r.actor}</td><td>{r.action}</td><td>{r.node || ''}</td><td>{r.armory || ''}</td><td style={{ overflowWrap: 'anywhere' }}>{r.ok ? r.summary : <span className="err">{r.summary}</span>}</td></tr>)}
          {h.data && !(h.data.rows || []).length && <tr><td colSpan={6} className="muted">Nothing yet.</td></tr>}</tbody></table></div>
    </div>
  );
}
