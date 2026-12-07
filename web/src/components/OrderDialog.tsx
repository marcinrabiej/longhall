// New order: title, brief, machine, directory, role (description, default model and effort), overrides, task link.
import { useMemo, useState } from 'react';
import { Modal } from './Dialog';
import { useStore, toast, upsertOrder } from '../store';
import { api } from '../api';
import { go, href } from '../router';
import { MODELS, EFFORTS, MODES } from './SessionPanel';
import { MODE_LABEL, homeShort } from '../util';
import { useRoles, roleOrigin, roleName } from '../roles';
import type { Order } from '../types';
import { useNameStyle } from '../display';

export function OrderDialog({ onClose, machine: m0, dir: d0 }: { onClose: () => void; machine?: string; dir?: string }) {
  const tree = useStore(s => s.tree);
  const online = tree.filter(m => m.status === 'online');
  const [machine, setMachine] = useState(m0 && online.some(m => m.name === m0) ? m0 : online[0]?.name || '');
  const mnode = tree.find(m => m.name === machine);
  const dirs = useMemo(() => (mnode?.dirs || []).filter(d => d.path.startsWith('/') && d.configured), [mnode]);
  const [dir, setDir] = useState(d0 || '__custom');
  const [customDir, setCustomDir] = useState('');
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const { roles, loading: rolesLoading, error: rolesErr } = useRoles(machine);
  const [role, setRole] = useState<string>('builder');
  const ri = roles.find(r => r.name === role) || null;
  const nameStyle = useNameStyle();
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [mode, setMode] = useState('default');
  const [worktree, setWorktree] = useState<'' | 'yes' | 'no'>('');
  const [taskUrl, setTaskUrl] = useState('');
  const [test, setTest] = useState(false);
  const [busy, setBusy] = useState<'' | 'create' | 'start'>('');
  const [err, setErr] = useState<string | null>(null);

  const cwd = dir === '__custom' ? customDir.trim() : dir;
  const ok = machine && cwd.startsWith('/') && title.trim() && brief.trim() && !busy;
  const effRole = roles.length ? (roles.some(r => r.name === role) ? role : '') : role;

  const submit = async (start: boolean) => {
    if (!ok) return;
    setBusy(start ? 'start' : 'create'); setErr(null);
    try {
      const body: any = { title: title.trim(), brief: brief.trim(), machine, cwd, role: effRole || null, model: model || null, effort: effort || null, permissionMode: mode, test, start };
      if (worktree) body.worktree = worktree === 'yes';
      if (taskUrl.trim()) body.taskUrl = taskUrl.trim();
      const r = await api<{ order: Order; session?: any }>('/api/orders', { body });
      upsertOrder(r.order);
      toast(start ? `Order #${r.order.id} started (${r.order.statusLabel})` : `Created order #${r.order.id}`, 'ok');
      onClose();
      go(href.order(r.order.id));
    } catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  };

  return (
    <Modal title="New order" onClose={onClose} wide footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn" disabled={!ok} onClick={() => submit(false)} data-testid="order-create">{busy === 'create' ? <span className="spinner" /> : null} Create</button>
      <button className="btn primary" disabled={!ok} onClick={() => submit(true)} data-testid="order-create-start">{busy === 'start' ? <><span className="spinner" /> Starting…</> : 'Create and start'}</button>
    </>}>
      <label className="field"><span>Title</span>
        <input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Builder: email validation in the signup form" autoFocus data-testid="order-title" />
      </label>
      <label className="field"><span>Brief</span>
        <textarea className="input" rows={6} value={brief} onChange={e => setBrief(e.target.value)} placeholder="What should be done, definition of done, constraints. The session gets this as its first message." data-testid="order-brief" />
      </label>
      <div className="split" style={{ gap: 12 }}>
        <label className="field"><span>Machine</span>
          <select className="input" value={machine} onChange={e => { setMachine(e.target.value); setDir('__custom'); }} data-testid="order-machine">
            {online.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
          </select>
        </label>
        <label className="field"><span>Role</span>
          <select className="input" value={effRole} onChange={e => setRole(e.target.value)} data-testid="order-role">
            <option value="">no role</option>
            {roles.map(r => <option key={r.name} value={r.name} disabled={!!r.error} title={r.error || undefined}>{roleName(r, nameStyle)}{r.source === 'armory' ? ' (armory)' : ''}{r.error ? ' - cannot start' : ''}</option>)}
          </select>
          {rolesLoading && <span className="hint">loading roles…</span>}
          {rolesErr && <span className="hint err">{rolesErr}</span>}
        </label>
      </div>
      {ri && <div className="role-info" data-testid="order-role-info"><b>{ri.persona || ri.title ? roleName(ri, nameStyle) : ri.name}</b>{ri.persona || ri.title ? <span className="faint"> ({ri.name})</span> : null}: {ri.description} <span className="faint">Defaults: {ri.model || '?'}, effort {ri.effort || '?'}{ri.worktree ? ', separate git worktree' : ''}{roleOrigin(ri)}.</span></div>}
      <label className="field"><span>Directory</span>
        <select className="input" value={dir} onChange={e => setDir(e.target.value)} data-testid="order-dir">
          {dirs.map(d => <option key={d.path} value={d.path}>{d.name} - {homeShort(d.path)}</option>)}
          <option value="__custom">other directory…</option>
        </select>
        {dir === '__custom' && <input className="input" style={{ marginTop: 6 }} placeholder="/home/dev/..." value={customDir} onChange={e => setCustomDir(e.target.value)} data-testid="order-custom-dir" />}
      </label>
      <div className="split" style={{ gap: 12, gridTemplateColumns: '1fr 1fr 1fr 1fr' }}>
        <label className="field"><span>Model</span>
          <select className="input" value={model} onChange={e => setModel(e.target.value)} data-testid="order-model">
            <option value="">{ri?.model ? `from role (${ri.model})` : 'default'}</option>
            {MODELS.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        <label className="field"><span>Effort</span>
          <select className="input" value={effort} onChange={e => setEffort(e.target.value)} data-testid="order-effort">
            <option value="">{ri?.effort ? `from role (${ri.effort})` : 'default'}</option>
            {EFFORTS.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        <label className="field"><span>Permission mode</span>
          <select className="input" value={mode} onChange={e => setMode(e.target.value)} data-testid="order-mode">{MODES.map(x => <option key={x} value={x}>{MODE_LABEL[x]}</option>)}</select>
        </label>
        <label className="field"><span>Worktree</span>
          <select className="input" value={worktree} onChange={e => setWorktree(e.target.value as any)} data-testid="order-worktree">
            <option value="">{ri ? (ri.worktree ? 'from role (yes)' : 'from role (no)') : 'no'}</option>
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
      </div>
      <label className="field"><span>Task link (optional)</span>
        <input className="input" value={taskUrl} onChange={e => setTaskUrl(e.target.value)} placeholder="https://tracker.example.com/..." data-testid="order-task-url" />
      </label>
      <label className="check"><input type="checkbox" checked={test} onChange={e => setTest(e.target.checked)} data-testid="order-test" /> <span>Test order</span></label>
      {mode === 'plan' && <div className="hint">Plan mode: the session only reads and plans; no worktree is created.</div>}
      {err && <div className="warn"><div>{err}</div></div>}
    </Modal>
  );
}
