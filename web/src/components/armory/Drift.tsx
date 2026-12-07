// Drift: managed files changed on enrolled nodes since Longhall wrote them. Two actions per item: accept into canon
// (the change goes back into the right layer / skill / fragment of the armory) or overwrite with canon.
import { useState } from 'react';
import { api } from '../../api';
import { toast } from '../../store';
import { confirmDialog, Modal } from '../Dialog';
import { useApi, Loading, Overview, ErrBox, RefreshBtn } from './common';
import { armoryItemLabel } from '../../codex';

const DiffText = ({ text }: { text: string }) => (
  <div className="diff">{text.split('\n').map((l, i) => <div key={i} className={`ln ${l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}`}><span className="g" /><span>{l || ' '}</span></div>)}</div>
);

export function DriftTab({ ov }: { ov: Overview | null }) {
  const d = useApi<any>('/api/armory/drift');
  const [manual, setManual] = useState<any>(null);
  const accept = async (node: string, item: string) => {
    const c = await confirmDialog({ title: `Accept ${armoryItemLabel(item)} from ${node} into the armory?`, body: <>The change made on {node} is written into the armory (the layer, skill or fragment it came from). Other nodes get it on their next deploy.</>, confirmLabel: 'Accept into canon' });
    if (!c.ok) return;
    try {
      const r = await api(`/api/armory/nodes/${encodeURIComponent(node)}/drift/accept`, { body: { item } });
      if (r.ok) toast(`Accepted into ${r.written.join(', ')}`, 'ok'); else setManual({ node, item, ...r });
      d.reload();
    } catch (e: any) { toast(e.message, 'error', 9000); }
  };
  const overwrite = async (node: string, item: string) => {
    const c = await confirmDialog({ title: `Overwrite ${armoryItemLabel(item)} on ${node} with the armory?`, danger: true, body: <>The change made on {node} is replaced by the armory version (a backup copy is kept on the node).</>, confirmLabel: 'Overwrite with canon' });
    if (!c.ok) return;
    try { const r = await api(`/api/armory/nodes/${encodeURIComponent(node)}/drift/overwrite`, { body: { item, confirm: true } }); toast(r.ok ? `${item} restored on ${node}` : r.error, r.ok ? 'ok' : 'error', 9000); d.reload(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  return (
    <div data-testid="armory-drift">
      <div className="row" style={{ marginBottom: 12 }}><span className="faint">Only enrolled nodes have drift; un-enrolled nodes are never written.</span><span className="grow" /><RefreshBtn loading={d.loading} onClick={() => d.reload()} /></div>
      <ErrBox err={d.err} />
      {d.loading && !d.data && <Loading />}
      {(d.data?.nodes || []).map((n: any) => (
        <div key={n.node} className="box" style={{ marginBottom: 10 }} data-testid="drift-node" data-node={n.node}>
          <div className="row"><b>{n.node}</b>{!n.enrolled ? <span className="badge">not enrolled</span> : n.error ? <span className="err">{n.error}</span> : n.drift.length ? <span className="badge permission">{n.drift.length} drifted</span> : <span className="badge idle">no drift</span>}</div>
          {n.drift.map((x: any) => (
            <div key={x.item} className="chg" data-testid="drift-item" data-item={x.item}>
              <div className="row"><span className="badge permission">{x.state}</span><b className="mono" title={x.item}>{armoryItemLabel(x.item)}</b><span className="mono faint" style={{ fontSize: 12 }}>{x.path}</span><span className="grow" />
                <button className="btn sm" onClick={() => accept(n.node, x.item)} data-testid="drift-accept">Accept into canon</button>
                <button className="btn sm danger" onClick={() => overwrite(n.node, x.item)} data-testid="drift-overwrite">Overwrite with canon</button></div>
              {x.diff && <DiffText text={x.diff} />}
              {x.detail?.items && <ul className="faint" style={{ fontSize: 12, margin: '4px 0' }}>{x.detail.items.map((i: any, k: number) => <li key={k} className="mono">{i.path} {i.kind}{i.kind === 'modified' ? `: ${JSON.stringify(i.expected)} -> ${JSON.stringify(i.actual)}` : ''} ({i.from})</li>)}</ul>}
            </div>
          ))}
        </div>
      ))}
      {d.data && !(d.data.nodes || []).some((n: any) => n.enrolled) && <div className="faint" data-testid="drift-none-enrolled">No node is enrolled yet.</div>}
      {manual && <Modal title={`Manual merge needed: ${manual.item} on ${manual.node}`} onClose={() => setManual(null)} wide footer={<button className="btn" onClick={() => setManual(null)}>Close</button>}>
        <div className="warn">{manual.reason}</div>
        {manual.diff && <DiffText text={manual.diff} />}
        {manual.current && <><div className="box-t" style={{ marginTop: 10 }}>File on the node</div><pre className="pre">{manual.current}</pre></>}
        <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>Copy what you want to keep into the right layer (Armory &gt; Layers), then overwrite the node with canon.</div>
      </Modal>}
    </div>
  );
}
