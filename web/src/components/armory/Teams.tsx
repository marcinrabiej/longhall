// Teams: team armories, members and invitations (manual provider: instructions only, nothing is sent and no access
// is changed), directory mappings per node (the team layer reaches only sessions in those directories).
import { useState } from 'react';
import { Copy, Trash2, UserPlus } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../store';
import { copy } from '../../util';
import { confirmDialog, Modal } from '../Dialog';
import { useApi, Loading, Overview, ErrBox, RefreshBtn } from './common';
import { NodePreview } from './Preview';

export function TeamsTab({ ov, onChanged }: { ov: Overview | null; onChanged: () => void }) {
  const t = useApi<any>('/api/teams');
  return (
    <div data-testid="armory-teams">
      <div className="row" style={{ marginBottom: 10 }}><span className="faint">A team is a team armory, its members and directory mappings. The team layer is delivered as a Claude Code plugin enabled only in mapped projects (project-local settings).</span><span className="grow" /><RefreshBtn loading={t.loading} onClick={() => t.reload()} /></div>
      <ErrBox err={t.err} />
      {t.loading && !t.data && <Loading />}
      {(t.data?.teams || []).map((team: any) => <TeamCard key={team.name} team={team} ov={ov} onChanged={() => { t.reload(); onChanged(); }} />)}
      {t.data && !(t.data.teams || []).length && <div className="info-box">No team armory registered. Register one with kind "team" under Armory &gt; Armories.</div>}
    </div>
  );
}

function TeamCard({ team, ov, onChanged }: { team: any; ov: Overview | null; onChanged: () => void }) {
  const [form, setForm] = useState({ name: '', email: '', role: 'member' });
  const [busy, setBusy] = useState(false);
  const [inv, setInv] = useState<any>(null);
  const [maps, setMaps] = useState<Record<string, string>>(() => Object.fromEntries((ov?.nodes || []).map(n => [n.name, (team.mappings.find((m: any) => m.node === n.name)?.directories || []).join('\n')])));
  const [previewNode, setPreviewNode] = useState<string | null>(null);
  const invite = async () => {
    setBusy(true);
    try { const r = await api(`/api/teams/${encodeURIComponent(team.name)}/members`, { body: { ...form, provider: 'manual' } }); setInv(r); setForm({ name: '', email: '', role: 'member' }); onChanged(); }
    catch (e: any) { toast(e.message, 'error', 9000); } finally { setBusy(false); }
  };
  const removeMember = async (m: any) => {
    const c = await confirmDialog({ title: `Remove ${m.name} from ${team.name}?`, danger: true, confirmLabel: 'Remove', body: 'The member record is removed from the team armory. Repository access is not changed by Longhall - revoke it in your git host yourself.' });
    if (!c.ok) return;
    try { await api(`/api/teams/${encodeURIComponent(team.name)}/members/${encodeURIComponent(m.id)}/remove`, { body: {} }); toast(`Removed ${m.name}`, 'ok'); onChanged(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  const saveMap = async (node: string) => {
    try { await api(`/api/teams/${encodeURIComponent(team.name)}/mappings`, { body: { node, directories: (maps[node] || '').split('\n').map(x => x.trim()).filter(Boolean) } }); toast(`Mapping of ${team.name} on ${node} saved (deploy to apply)`, 'ok'); onChanged(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  return (
    <div className="box" style={{ marginBottom: 14 }} data-testid="team-card" data-team={team.name}>
      <div className="row"><b style={{ fontSize: 15 }}>{team.name}</b><span className="mono faint" style={{ fontSize: 12 }}>{team.armory.node || 'server'}:{team.armory.path}</span><span className="grow" /><span className="faint" style={{ fontSize: 12 }}>repo: {team.origin || 'no remote'}</span></div>
      {team.error && <ErrBox err={team.error} />}
      <div className="faint" style={{ fontSize: 12, margin: '4px 0 8px' }}>Shares: {team.layers.length} layer(s), {team.skills.length} skill(s), {team.roles.length} role(s), {team.guards.length} guard(s), {team.fragments.length} settings fragment(s). MCP sharing, team routines and shared sessions are future work.</div>

      <div className="box-t">Members</div>
      <table className="t" data-testid="team-members"><thead><tr><th>name</th><th>email</th><th>role</th><th>status</th><th>added</th><th></th></tr></thead>
        <tbody>{team.members.map((m: any) => <tr key={m.id} data-testid="team-member" data-email={m.email}><td>{m.name}</td><td className="mono">{m.email}</td><td>{m.role}</td><td>{m.status}</td><td className="faint">{(m.addedAt || '').slice(0, 10)} by {m.addedBy}</td><td><button className="btn ghost icon sm" title="Remove member" onClick={() => removeMember(m)} data-testid="member-remove"><Trash2 size={13} /></button></td></tr>)}
          {!team.members.length && <tr><td colSpan={6} className="muted">No members yet.</td></tr>}</tbody></table>

      <div className="invite-form" data-testid="invite-form">
        <div className="box-t" style={{ marginTop: 10 }}>Invite a member</div>
        <div className="row">
          <input className="input" style={{ maxWidth: 200 }} placeholder="name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} data-testid="invite-name" />
          <input className="input" style={{ maxWidth: 240 }} placeholder="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} data-testid="invite-email" />
          <select className="input" style={{ width: 130 }} value={form.role} onChange={e => setForm({ ...form, role: e.target.value })} data-testid="invite-role"><option>member</option><option>maintainer</option><option>owner</option></select>
          <select className="input" style={{ width: 230 }} value="manual" disabled title="Automatic GitHub / CodeCommit providers are not implemented"><option value="manual">Manual (instructions only)</option></select>
          <button className="btn primary" onClick={invite} disabled={busy || !form.name || !form.email} data-testid="invite-submit"><UserPlus size={14} /> Create invitation</button>
        </div>
        <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>Creates the member record in the team armory and shows instructions. Longhall sends nothing and changes no permissions.</div>
      </div>

      <div className="box-t" style={{ marginTop: 12 }}>Directory mappings</div>
      <div className="maps">{(ov?.nodes || []).map(n => (
        <div key={n.name} className="map-node" data-testid="team-mapping" data-node={n.name}>
          <div className="row"><b>{n.name}</b><span className="grow" /><button className="btn sm" onClick={() => saveMap(n.name)} data-testid="mapping-save">Save</button>{n.available && <button className="btn sm" onClick={() => setPreviewNode(previewNode === n.name ? null : n.name)} data-testid="mapping-preview">Preview</button>}</div>
          <textarea className="input mono" rows={2} placeholder="~/dev/acme/**" value={maps[n.name] || ''} onChange={e => setMaps({ ...maps, [n.name]: e.target.value })} data-testid="mapping-dirs" />
        </div>
      ))}</div>
      {previewNode && <NodePreview node={previewNode} n={ov?.nodes.find(x => x.name === previewNode)} onChanged={onChanged} filter={c => c.kind === 'project' || (c.kind === 'dir' && c.item.startsWith(`dir:marketplaces/${team.name}`))} />}

      {inv && <Modal title={`Invitation: ${inv.member.name}`} onClose={() => setInv(null)} wide footer={<><button className="btn" onClick={() => { copy(inv.invitation.text); toast('Copied', 'ok'); }}><Copy size={13} /> Copy</button><button className="btn primary" onClick={() => setInv(null)}>Done</button></>}>
        <div className="info-box" data-testid="invite-outbound">Provider: {inv.invitation.provider}. Sent: {inv.invitation.outbound}. Do the inviter steps yourself and pass the member part on.</div>
        <pre className="pre" data-testid="invite-text">{inv.invitation.text}</pre>
      </Modal>}
    </div>
  );
}
