// The large file viewer of the Library (0.23.4, C2): a skill's files, a role's prompt, a built-in role's files. The file
// list on the left, the content on the right in monospace (Markdown wraps its lines, other files scroll sideways); files
// listed without their text are read when picked (`load`). "Edit" switches to the editor when editing is possible.
import { useEffect, useState, type ReactNode } from 'react';
import { FilePen, FileText } from 'lucide-react';
import { cls } from '../../../util';
import { firstFile, type ViewerFile } from '../../../libc2';
import { Modal } from '../../Dialog';
import { ErrBox } from '../common';

export function FileViewer({ title, files, initial, load, onEdit, editLabel = 'Edit', note, onClose }: {
  title: ReactNode; files: ViewerFile[]; initial?: string | null; load?: (path: string) => Promise<string | null>;
  onEdit?: ((path: string) => void) | null; editLabel?: string; note?: ReactNode; onClose: () => void;
}) {
  const [cur, setCur] = useState<string | null>(() => firstFile(files, initial));
  const [texts, setTexts] = useState<Record<string, string | null>>({});
  const [err, setErr] = useState<string | null>(null);
  const f = files.find(x => x.path === cur) || null;
  const known = f ? (f.text !== null ? f.text : cur! in texts ? texts[cur!] : f.loaded ? null : undefined) : undefined;
  useEffect(() => {
    if (!f || f.loaded || !load || cur! in texts) return;
    let live = true;
    setErr(null);
    load(f.path).then(t => { if (live) setTexts(x => ({ ...x, [f.path]: t })); }, e => { if (live) setErr(e?.message || String(e)); });
    return () => { live = false; };
  }, [cur]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal size="xl" testid="lib-viewer" onClose={onClose} title={<span className="lib-ed-title"><FileText size={15} /> {title}</span>}
      footer={<>
        <span className="faint grow lib-ed-state">{f ? `${f.path}, ${f.size}` : ''}</span>
        {onEdit && <button className="btn" onClick={() => onEdit(cur || '')} data-testid="lib-viewer-edit"><FilePen size={14} /> {editLabel}</button>}
        <button className="btn primary" onClick={onClose} data-testid="lib-viewer-close">Close</button>
      </>}>
      {note && <div className="lib-viewer-note">{note}</div>}
      <div className="lib-editor lib-viewer" data-testid="lib-viewer-body">
        <ul className="lib-ed-files" aria-label="Files">
          {files.map(x => <li key={x.path}>
            <button type="button" className={cls('lib-ed-file', cur === x.path && 'cur')} aria-current={cur === x.path ? 'true' : undefined} onClick={() => setCur(x.path)} data-testid={`lib-viewer-file-${x.path}`}>
              <span className="mono">{x.path}</span><span className="faint">{x.size}{x.why ? `, ${x.why}` : ''}</span>
            </button>
          </li>)}
          {!files.length && <li className="faint lib-empty">No files.</li>}
        </ul>
        <div className="lib-ed-main">
          <ErrBox err={err} />
          {f && (known === undefined && !err ? <div className="faint" role="status"><span className="spinner" /> Reading {f.path}…</div>
            : typeof known === 'string' ? <pre className={cls('lib-viewer-text', f.markdown && 'wrap')} tabIndex={0} aria-label={`Text of ${f.path}`} data-testid="lib-viewer-text">{known}</pre>
              : !err && <p className="faint lib-empty" data-testid="lib-viewer-none">{f.path}: {f.why || 'not shown'}.</p>)}
        </div>
      </div>
    </Modal>
  );
}
