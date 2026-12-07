// "Visibility" (collapsed): what a session sees on each machine, per tool, outside projects and in each project, from
// GET /api/armory/library/visibility. "Save snapshot" stores the current state on the hub; "Compare" lists what changed
// since a snapshot. Machines that are offline or run an older agent are shown as such, never as "sees nothing".
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Camera, Check, GitCompare } from 'lucide-react';
import { api } from '../../../api';
import { cls } from '../../../util';
import { compareModel, snapshotText, toolLabel, visibilityModel, type LibraryData, type Snapshot, type Visibility } from '../../../library';
import { ErrBox, Loading, RefreshBtn } from '../common';

const when = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? iso : d.toLocaleString(); };

export function VisibilityBlock({ lib }: { lib: LibraryData }) {
  const [open, setOpen] = useState(false);
  const [vis, setVis] = useState<Visibility | null>(null);
  const [snaps, setSnaps] = useState<Snapshot[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Snapshot | null>(null);
  const [cmp, setCmp] = useState<Visibility | null>(null);
  const [cmpBusy, setCmpBusy] = useState<string | null>(null);
  const load = useCallback(async (refresh = false) => {
    setLoading(true); setErr(null);
    try {
      const [v, s] = await Promise.all([
        api<Visibility>(`/api/armory/library/visibility${refresh ? '?refresh=1' : ''}`),
        api<{ snapshots: Snapshot[] }>('/api/armory/library/visibility/snapshots'),
      ]);
      setVis(v); setSnaps(s.snapshots);
    } catch (e: any) { setErr(e.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (open && !vis && !loading && !err) load(false); }, [open, vis, loading, err, load]);
  const save = async () => {
    setSaving(true); setErr(null);
    try {
      const r = await api<Snapshot>('/api/armory/library/visibility/snapshot', { body: note.trim() ? { note: note.trim() } : {} });
      setSaved(r); setNote('');
      const s = await api<{ snapshots: Snapshot[] }>('/api/armory/library/visibility/snapshots');
      setSnaps(s.snapshots);
    } catch (e: any) { setErr(e.message); }
    finally { setSaving(false); }
  };
  const compare = async (id: string) => {
    setCmpBusy(id); setErr(null);
    try { const v = await api<Visibility>(`/api/armory/library/visibility?compare=${encodeURIComponent(id)}`); setCmp(v); setVis(v); }
    catch (e: any) { setErr(e.message); }
    finally { setCmpBusy(null); }
  };
  const order = lib.tools.map(t => t.id);
  const machines = vis ? visibilityModel(vis, order.length ? order : undefined) : [];
  const c = cmp ? compareModel(cmp, lib) : null;
  return (
    <details className="lib-vis" data-testid="lib-vis" open={open} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary><b>Visibility</b> <span className="faint">what a session sees on each machine, per tool and project</span></summary>
      {open && <div className="lib-vis-body">
        <div className="row">
          <span className="faint grow">{vis ? `Read ${when(vis.at)}.` : ''} Save a snapshot before a change and compare after it.</span>
          <RefreshBtn loading={loading} onClick={() => load(true)} />
        </div>
        <ErrBox err={err} />
        {!vis && loading && <Loading text="Reading what each machine sees…" />}
        {vis?.projectsError && <div className="warn"><AlertTriangle size={16} /><div>Projects were not read: {vis.projectsError}</div></div>}
        {machines.map(m => (
          <div className="lib-vis-machine" key={m.node} data-testid={`lib-vis-machine-${m.node}`} data-state={m.state}>
            <div className="row"><b>{m.node}</b><span className={cls('lib-chip', m.state === 'ok' ? 'ok' : 'wait')} data-testid="lib-vis-state">{m.stateText}</span>{m.reason && <span className="faint">{m.reason}</span>}</div>
            {m.state !== 'ok' ? <p className="faint lib-empty">Not read: the machine is {m.stateText}. Its skills are unknown, not empty.</p>
              : <div className="lib-table"><table>
                <thead><tr><th><span className="sr-only">Place</span></th>{m.tools.map(t => <th key={t}>{toolLabel(lib, t)}</th>)}</tr></thead>
                <tbody>{m.rows.map(r => <tr key={r.project ?? '-'}><td className="lib-scope">{r.label}</td>{m.tools.map(t => { const cell = r.cells[t];
                  return <td key={t} className={cls(cell && cell.state !== 'ok' && 'faint')} title={cell?.reason || undefined}>
                    {cell ? cell.text : '-'}
                    {cell && cell.duplicates.length > 0 && <div className="lib-dup" data-testid="lib-vis-dup">seen twice: {cell.duplicates.join(', ')}</div>}
                  </td>; })}</tr>)}</tbody>
              </table></div>}
          </div>
        ))}
        <div className="lib-block">
          <div className="lib-label">SNAPSHOTS</div>
          <div className="row">
            <input className="input lib-input" placeholder="Note (optional)" maxLength={200} value={note} onChange={e => setNote(e.target.value)} aria-label="Snapshot note" data-testid="lib-vis-note" />
            <button className="btn sm" onClick={save} disabled={saving} data-testid="lib-vis-save">{saving ? <span className="spinner" /> : <Camera size={13} />} Save snapshot</button>
          </div>
          {saved && <div className="lib-done" data-testid="lib-vis-saved"><Check size={14} /> Saved {saved.id}: {snapshotText(saved)}</div>}
          {snaps && !snaps.length && <p className="faint lib-empty">No snapshots yet.</p>}
          {snaps && snaps.length > 0 && <ul className="lib-snaps" data-testid="lib-vis-snapshots">{snaps.map(s => (
            <li key={s.id}>
              <span className="grow"><code>{s.id}</code>{s.note && <> {s.note}</>} <span className="faint">{when(s.at)}, {snapshotText(s)}</span></span>
              <button className="btn sm" onClick={() => compare(s.id)} disabled={!!cmpBusy} data-testid={`lib-vis-compare-${s.id}`}>{cmpBusy === s.id ? <span className="spinner" /> : <GitCompare size={13} />} Compare with snapshot</button>
            </li>
          ))}</ul>}
        </div>
        {c && <div className="lib-block" data-testid="lib-vis-compare">
          <div className="lib-label">COMPARED WITH {c.id}{c.note ? ` (${c.note})` : ''}</div>
          <span className={cls('lib-check', c.ok ? 'ok' : 'bad')} data-testid="lib-vis-summary">{c.ok ? <Check size={14} /> : <AlertTriangle size={14} />} {c.summary}</span>
          {c.groups.length > 0 && <div className="lib-vis-diffs" data-testid="lib-vis-diffs">{c.groups.map(g => (
            <div key={g.place}><div className="lib-vis-place">{g.place}</div><ul className="lib-diffs">{g.items.map(i => <li key={i.text} className={cls('k-' + i.kind)}>{i.text}</li>)}</ul></div>
          ))}</div>}
          {c.incomparable.length > 0 && <ul className="lib-diffs" data-testid="lib-vis-incomparable">{c.incomparable.map(i => <li key={i.text}>{i.text}</li>)}</ul>}
        </div>}
      </div>}
    </details>
  );
}
