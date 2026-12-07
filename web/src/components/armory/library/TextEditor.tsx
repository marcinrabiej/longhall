// The large text editor of the Library (0.23.4, C2) for a role's files (ROLE.md and skills/<x>/...) and a machine's local
// addition to a role. Same layout and test ids as the skill editor: the file list on the left, the text on the right.
// `save` gets the changed files; it answers the new files when the hub said "changed elsewhere" (the edits are kept and
// the stored version becomes the base), true when saved, null when refused (the message is shown next to the editor).
// Closing with unsaved changes asks first.
import { useRef, useState, type ReactNode } from 'react';
import { FilePen } from 'lucide-react';
import { cls } from '../../../util';
import { bytesText } from '../../../libedit';
import { confirmDialog, Modal } from '../../Dialog';
import { MsgLine, type Editor } from './editing';

export interface EditFile { path: string; size: number; text: string | null }
export type SaveAnswer = true | null | { stale: EditFile[] };

export function TextEditor({ ed, msgKey, title, files, initial, editable, note, save, onClose }: {
  ed: Editor; msgKey: string; title: ReactNode; files: EditFile[]; initial?: string | null; editable: (path: string) => boolean; note?: ReactNode;
  save: (changed: { path: string; content: string }[]) => Promise<SaveAnswer>; onClose: () => void;
}) {
  const [base, setBase] = useState<EditFile[]>(files);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const listed = base.filter(f => f.path !== 'longhall.json');
  const [cur, setCur] = useState<string>(() => (initial && listed.some(f => f.path === initial) ? initial : listed.find(f => editable(f.path))?.path || listed[0]?.path || ''));
  const closing = useRef(false);
  const changed = Object.keys(drafts).filter(p => (base.find(f => f.path === p)?.text ?? '') !== drafts[p]);
  const file = listed.find(f => f.path === cur);
  const canEdit = !!file && file.text !== null && editable(cur);
  const text = cur in drafts ? drafts[cur] : file?.text ?? '';
  const close = async () => {
    if (closing.current) return;
    if (changed.length) {
      closing.current = true;
      const c = await confirmDialog({ title: 'Discard the changes?', body: `Not saved: ${changed.join(', ')}.`, confirmLabel: 'Discard', danger: true });
      closing.current = false;
      if (!c.ok) return;
    }
    onClose();
  };
  const doSave = async () => {
    const r = await save(changed.map(path => ({ path, content: drafts[path] })));
    if (r && typeof r === 'object') { setBase(r.stale); ed.say(msgKey, { text: 'Changed elsewhere, reloaded: your edits are kept. Check them against the version stored now and save again.', tone: 'info' }); }
  };
  return (
    <Modal size="xl" cls="lib-editor-modal" testid="lib-editor-modal" onClose={close} title={<span className="lib-ed-title"><FilePen size={15} /> {title}</span>}
      footer={<>
        <span className="faint grow lib-ed-state" data-testid="lib-editor-state">{changed.length ? `Changed: ${changed.join(', ')}` : 'No changes'}</span>
        <button className="btn" onClick={close} data-testid="lib-editor-cancel">Cancel</button>
        <button className="btn primary" disabled={!changed.length || !!ed.busy} onClick={doSave} data-testid="lib-editor-save">{ed.busy === msgKey && <span className="spinner" />} Save</button>
      </>}>
      {note && <div className="lib-viewer-note" data-testid="lib-editor-note">{note}</div>}
      <div className="lib-editor" data-testid="lib-editor">
        <ul className="lib-ed-files" aria-label="Files">
          {listed.map(f => <li key={f.path}>
            <button type="button" className={cls('lib-ed-file', cur === f.path && 'cur', !(f.text !== null && editable(f.path)) && 'ro')} aria-current={cur === f.path ? 'true' : undefined} onClick={() => setCur(f.path)} data-testid={`lib-editor-file-${f.path}`}>
              <span className="mono">{f.path}{changed.includes(f.path) ? ' *' : ''}</span><span className="faint">{bytesText(f.size)}{f.text === null ? ', not editable here' : ''}</span>
            </button>
          </li>)}
        </ul>
        <div className="lib-ed-main">
          {canEdit
            ? <textarea className="input mono lib-ed-text" aria-label={`Text of ${cur}`} value={text} spellCheck={false} autoFocus
                onChange={e => { const v = e.target.value; setDrafts(d => ({ ...d, [cur]: v })); }} data-testid="lib-editor-text" />
            : <p className="faint lib-empty" data-testid="lib-editor-readonly">{cur}: not editable here.</p>}
          <MsgLine ed={ed} k={msgKey} testid="lib-msg-editor" />
        </div>
      </div>
    </Modal>
  );
}
