// "Edit SKILL.md" (0.23.0): the files of a library skill from GET /api/armory/library/skill, SKILL.md first. Text files
// are editable, binary and large files are listed as not editable (they are sent back unchanged). Save posts every file
// (longhall.json stays on the hub) with the skill's hash; 0.23.4: the large modal, opened on the file the viewer showed; a 409 STALE keeps the edits, shows the version stored now as
// the new base and asks to check and save again. Closing with unsaved changes asks first.
import { useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { api, ApiError } from '../../../api';
import { cls } from '../../../util';
import { changedPaths, editorFiles, isStale, skillSaveBody, type SkillRead } from '../../../libedit';
import { confirmDialog, Modal } from '../../Dialog';
import { MsgLine, type Editor } from './editing';

export function SkillEditor({ ed, read, initial, onClose, onSaved }: { ed: Editor; read: SkillRead; initial?: string | null; onClose: () => void; onSaved: (text: string) => void }) {
  const [base, setBase] = useState<SkillRead>(read);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const files = editorFiles(base.files);
  const [cur, setCur] = useState<string>((initial && files.some(f => f.path === initial) ? initial : null) || files.find(f => f.editable)?.path || files[0]?.path || 'SKILL.md');
  const closing = useRef(false);
  const changed = changedPaths(base, drafts);
  const file = base.files.find(f => f.path === cur);
  const meta = files.find(f => f.path === cur);
  const text = cur in drafts ? drafts[cur] : file?.encoding === 'utf8' ? file.content : '';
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
  const save = async () => {
    const box: { stale: SkillRead | null } = { stale: null };
    const r = await ed.write('editor', async () => {
      try { return await api<any>('/api/armory/library/skill', { body: skillSaveBody(base, drafts) }); }
      catch (e) { if (isStale(e) && (e as ApiError).data?.current) box.stale = (e as ApiError).data.current; throw e; }
    });
    if (box.stale) { setBase(box.stale); ed.say('editor', { text: 'Changed elsewhere, reloaded: your edits are kept. Check them against the version stored now and save again.', tone: 'info' }); return; }
    if (!r) return;
    onSaved(r.changed ? `Saved ${base.section}/${base.name}${r.commit?.committed ? `, committed ${r.commit.head}` : ''}. The machines get it on deploy.` : 'Nothing changed.');
  };
  return (
    <Modal size="xl" cls="lib-editor-modal" testid="lib-editor-modal" onClose={close} title={<span className="lib-ed-title"><FileText size={15} /> Edit <span className="mono">{base.name}</span></span>}
      footer={<>
        <span className="faint grow lib-ed-state" data-testid="lib-editor-state">{changed.length ? `Changed: ${changed.join(', ')}` : 'No changes'}</span>
        <button className="btn" onClick={close} data-testid="lib-editor-cancel">Cancel</button>
        <button className="btn primary" disabled={!changed.length || !!ed.busy} onClick={save} data-testid="lib-editor-save">{ed.busy === 'editor' && <span className="spinner" />} Save</button>
      </>}>
      <div className="lib-editor" data-testid="lib-editor">
        <ul className="lib-ed-files" aria-label="Files of the skill">
          {files.map(f => <li key={f.path}>
            <button type="button" className={cls('lib-ed-file', cur === f.path && 'cur', !f.editable && 'ro')} aria-current={cur === f.path ? 'true' : undefined} onClick={() => setCur(f.path)} data-testid={`lib-editor-file-${f.path}`}>
              <span className="mono">{f.path}{changed.includes(f.path) ? ' *' : ''}</span><span className="faint">{f.size}{f.why ? `, ${f.why}` : ''}</span>
            </button>
          </li>)}
        </ul>
        <div className="lib-ed-main">
          {meta?.editable
            ? <textarea className="input mono lib-ed-text" aria-label={`Text of ${cur}`} value={text} spellCheck={false} autoFocus
                onChange={e => { const v = e.target.value; setDrafts(d => ({ ...d, [cur]: v })); }} data-testid="lib-editor-text" />
            : <p className="faint lib-empty" data-testid="lib-editor-readonly">{cur}: {meta?.why || 'not editable here'}. It is kept as it is when you save.</p>}
          {base.metaError && <div className="warn"><div>longhall.json: {base.metaError}</div></div>}
          <MsgLine ed={ed} k="editor" />
        </div>
      </div>
    </Modal>
  );
}
