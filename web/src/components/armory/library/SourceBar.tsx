// Top of the Library: where skills and roles come from (bindings.json or the node mappings) with the hub's notes, the
// check against what Longhall delivers, and "Use bindings.json": a preview from POST /api/armory/library/bindings/init
// (writes nothing), then the same call with {confirm: true}. A refusal (preview `refused`, or an API error) is shown as
// the hub words it. 0.23.3: the age of the view (cachedAt) as a faint "as of 3 min ago" once it is older than a minute.
import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Database, FileJson, Info } from 'lucide-react';
import { api } from '../../../api';
import { cls } from '../../../util';
import { ageText, checkText, commitText, diffLine, initPreviewModel, readableNote, sourceModel, sourceNotesModel, type InitPreview, type LibraryData, mappingsCompareText } from '../../../library';
import { ErrBox } from '../common';

export function SourceBar({ lib, onWritten }: { lib: LibraryData; onWritten: () => void }) {
  const m = sourceModel(lib);
  const sn = sourceNotesModel(lib);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 20000); return () => clearInterval(t); }, [lib]);
  const age = ageText(lib.cachedAt, now);
  const [preview, setPreview] = useState<InitPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const call = async (confirm: boolean) => {
    setBusy(true); setErr(null);
    try {
      const r = await api<InitPreview>('/api/armory/library/bindings/init', { body: confirm ? { confirm: true } : {} });
      if (confirm) { setPreview(null); setDone(`bindings.json written in ${r.armory}. ${commitText(r.commit)}`); onWritten(); }
      else { setPreview(r); setDone(null); }
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  const pv = preview ? initPreviewModel(preview) : null;
  const delivery = m.source === 'bindings' ? lib.check.delivery : null;
  const stored = m.source === 'bindings' ? lib.check.stored : null;
  return (
    <div className="lib-sourcebar" data-testid="lib-sourcebar">
      <div className="row lib-top">
        <span className={cls('lib-source', m.tone)} data-testid="lib-source">{m.source === 'bindings' ? <FileJson size={14} /> : <Database size={14} />} {m.label}</span>
        {lib.check.ok
          ? <span className="lib-check ok" data-testid="lib-check"><Check size={14} /> Matches what Longhall delivers: {lib.check.places} places</span>
          : <span className="lib-check bad" data-testid="lib-check"><AlertTriangle size={14} /> {lib.check.count} difference{lib.check.count === 1 ? '' : 's'} from what Longhall delivers</span>}
        {age && <span className="faint lib-age" data-testid="lib-age" title={lib.cachedAt ? `Read by the hub at ${new Date(lib.cachedAt).toLocaleString()}; Refresh reads it again` : undefined}>{age}</span>}
        {m.canInit && !preview && <button className="btn sm" onClick={() => call(false)} disabled={busy} data-testid="lib-init">{busy ? <span className="spinner" /> : <FileJson size={13} />} Use bindings.json</button>}
      </div>
      {m.note && <p className="lib-source-note faint" data-testid="lib-source-note"><Info size={13} /> {m.note}</p>}
      {m.initHidden && <p className="lib-source-note faint" data-testid="lib-init-hidden">{m.initHidden}</p>}
      {m.blocked && <div className="warn" data-testid="lib-blocked"><AlertTriangle size={16} /><div>{m.blocked}</div></div>}
      {m.errors.length > 0 && <ul className="lib-diffs bad" data-testid="lib-source-errors">{m.errors.map(e => <li key={e}>{e}</li>)}</ul>}
      {sn.summary && <details className="lib-source-notes" data-testid="lib-source-notes">
        <summary className="faint" data-testid="lib-source-notes-summary">{sn.summary}</summary>
        <ul className="lib-diffs">{sn.items.map(e => <li key={e}>{e}</li>)}</ul>
      </details>}
      {!lib.check.ok && <ul className="lib-diffs" data-testid="lib-diffs">{lib.check.differences.slice(0, 8).map(d => <li key={`${d.node}/${d.place}/${d.name}/${d.kind}`}>{diffLine(d, lib)}</li>)}</ul>}
      {delivery && delivery.ok && <p className="lib-source-note faint" data-testid="lib-check-delivery">{mappingsCompareText(delivery)}</p>}
      {delivery && !delivery.ok && <details className="lib-source-notes" data-testid="lib-check-delivery">
        <summary className="faint">{mappingsCompareText(delivery)}</summary>
        <ul className="lib-diffs">{delivery.differences.slice(0, 40).map(d => <li key={`${d.node}/${d.place}/${d.name}/${d.kind}`}>{diffLine(d, lib)}</li>)}</ul>
      </details>}
      {stored && <p className={cls('lib-source-note', stored.ok ? 'faint' : 'amber')} data-testid="lib-check-stored">{checkText(stored, 'bindings.json against the deploy')}</p>}
      <ErrBox err={err && !preview ? err : null} />
      {done && <div className="lib-done" data-testid="lib-init-done"><Check size={14} /> {done}</div>}
      {pv && preview && <div className="lib-init" data-testid="lib-init-preview">
        <div className="row"><b>Use bindings.json</b><span className="faint grow">Writes <code data-testid="lib-init-file">{pv.file}</code> with {pv.records} record{pv.records === 1 ? '' : 's'}. Skills and roles then follow this file.</span></div>
        <ul className="lib-checks" data-testid="lib-init-checks">{pv.lines.map(l => <li key={l.what} className={l.ok ? 'ok' : 'bad'}>{l.ok ? <Check size={13} /> : <AlertTriangle size={13} />} {l.text}
          {l.differences.length > 0 && <ul className="lib-diffs" data-testid="lib-init-diffs">{l.differences.slice(0, 20).map(d => <li key={`${d.node}/${d.place}/${d.name}/${d.kind}`}>{diffLine(d, lib)}</li>)}</ul>}
        </li>)}</ul>
        {pv.mirror.length > 0 && <div className="lib-block"><div className="lib-label">Node files rewritten for a rollback</div><ul className="lib-diffs">{pv.mirror.map(x => <li key={x}>{x}</li>)}</ul></div>}
        {pv.notes.length > 0 && <ul className="lib-diffs">{pv.notes.map(x => <li key={x}>{readableNote(lib, x)}</li>)}</ul>}
        {pv.errors.length > 0 && <ul className="lib-diffs bad">{pv.errors.map(x => <li key={x}>{readableNote(lib, x)}</li>)}</ul>}
        {pv.refused && <div className="warn" data-testid="lib-init-refused"><AlertTriangle size={16} /><div>{pv.refused}</div></div>}
        <details className="lib-file"><summary>File content</summary><pre className="pre" data-testid="lib-init-content">{preview.content}</pre></details>
        {err && <div className="warn" data-testid="lib-init-error"><AlertTriangle size={16} /><div>{err}</div></div>}
        <div className="row">
          <button className="btn primary sm" disabled={!pv.canConfirm || busy} onClick={() => call(true)} data-testid="lib-init-confirm">{busy && <span className="spinner" />} Write bindings.json</button>
          <button className="btn sm" onClick={() => { setPreview(null); setErr(null); }} disabled={busy} data-testid="lib-init-cancel">Cancel</button>
        </div>
      </div>}
    </div>
  );
}
