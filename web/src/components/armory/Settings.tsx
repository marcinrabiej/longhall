// settings.json fragments (settings/*.json): statusLine, hooks, env, permissions.allow, permissions.deny. Longhall owns
// only the keys and entries that come from fragments; preview shows the settings diff per node.
import { useEffect, useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../store';
import { confirmDialog } from '../Dialog';
import { useApi, Loading, Overview, ErrBox, Seg } from './common';
import { NodePreview } from './Preview';

const TEMPLATE = '{\n  "permissions": {\n    "allow": []\n  }\n}\n';

export function SettingsTab({ ov }: { ov: Overview | null }) {
  const armories = (ov?.armories || []).filter(a => !a.error);
  const nodes = ov?.nodes || [];
  const [armory, setArmory] = useState('');
  useEffect(() => { if (!armory && armories.length) setArmory(armories[0].name); }, [armories.length]);
  const det = useApi<any>(armory ? `/api/armory/armories/${encodeURIComponent(armory)}` : null, [armory]);
  const [sel, setSel] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [node, setNode] = useState('');
  const [ver, setVer] = useState(0);
  useEffect(() => { if (!node && nodes.length) setNode((nodes.find(n => n.available) || nodes[0]).name); }, [nodes.length]);
  const frags: any[] = det.data?.fragments || [];
  useEffect(() => { const f = frags.find(x => x.name === sel); setText(f ? (f.data ? JSON.stringify(f.data, null, 2) + '\n' : '') : sel ? TEMPLATE : ''); }, [sel, det.data]);
  const save = async () => {
    try { await api(`/api/armory/armories/${encodeURIComponent(armory)}/file`, { body: { path: `settings/${sel}.json`, content: text } }); toast(`Saved settings/${sel}.json`, 'ok'); det.reload(); setVer(v => v + 1); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  const remove = async () => {
    const c = await confirmDialog({ title: `Remove fragment ${sel}?`, danger: true, confirmLabel: 'Remove', body: <>On the next deploy Longhall removes from each node only the keys and entries this fragment added; everything else in settings.json stays.</> });
    if (!c.ok) return;
    try { await api(`/api/armory/armories/${encodeURIComponent(armory)}/file/remove`, { body: { path: `settings/${sel}.json` } }); toast(`Removed settings/${sel}.json`, 'ok'); setSel(null); det.reload(); setVer(v => v + 1); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  const add = async () => {
    const c = await confirmDialog({ title: 'New settings fragment', confirmLabel: 'Create', body: 'Name of the fragment file (settings/<name>.json):', input: { placeholder: 'e.g. statusline' } });
    if (!c.ok || !c.value) return;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(c.value)) { toast('letters, digits, . _ -', 'error'); return; }
    setSel(c.value);
  };
  const n = nodes.find(x => x.name === node);
  return (
    <div data-testid="armory-settings">
      {armories.length > 0 && <div className="row" style={{ marginBottom: 10 }}><span className="faint">Armory</span><Seg value={armory} options={armories.map(a => ({ v: a.name, label: a.name }))} onChange={v => { setArmory(v); setSel(null); }} testid="settings-armory" /></div>}
      <ErrBox err={det.err} />
      {det.loading && !det.data && <Loading />}
      <div className="layers-grid">
        <div className="layers-list" data-testid="fragment-list">
          <div className="box-t">Fragments</div>
          {frags.map(f => <button key={f.name} className={`layer-item${f.name === sel ? ' cur' : ''}`} onClick={() => setSel(f.name)} data-fragment={f.name}><span className="mono">{f.name}.json</span>{f.error && <span className="err"> invalid</span>}</button>)}
          {sel && !frags.some(f => f.name === sel) && <button className="layer-item cur"><span className="mono">{sel}.json</span> <span className="faint">(new)</span></button>}
          <button className="btn sm" style={{ marginTop: 8 }} onClick={add} disabled={!armory} data-testid="fragment-add"><Plus size={13} /> New fragment</button>
          <div className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>Supported: statusLine, hooks, env, permissions.allow, permissions.deny. Never put secrets in env.</div>
        </div>
        <div className="layers-edit">
          {sel ? <>
            <div className="row" style={{ marginBottom: 6 }}><b className="mono">{armory}:settings/{sel}.json</b><span className="grow" />
              {frags.some(f => f.name === sel) && <button className="btn sm danger" onClick={remove} data-testid="fragment-remove"><Trash2 size={13} /> Remove</button>}
              <button className="btn sm primary" onClick={save} data-testid="fragment-save"><Save size={13} /> Save</button></div>
            <textarea className="input mono layer-text" value={text} onChange={e => setText(e.target.value)} spellCheck={false} data-testid="fragment-editor" />
          </> : <div className="faint">Pick a fragment or create one.</div>}
        </div>
      </div>
      <h2>settings.json diff per node</h2>
      <div className="row" style={{ marginBottom: 8 }}><Seg value={node} options={nodes.map(x => ({ v: x.name, label: x.name, disabled: !x.available }))} onChange={setNode} testid="settings-node" /></div>
      {node && n?.available && <NodePreview key={`${node}:${ver}`} node={node} n={n} onChanged={() => setVer(v => v + 1)} filter={c => c.kind === 'settings'} />}
    </div>
  );
}
