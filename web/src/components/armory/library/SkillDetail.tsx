// Detail of a library skill (0.23.4: "View files" opens the large viewer, the editor is large too): section and status chips ("waiting for deploy" / "up to date" from the pending list),
// Edit SKILL.md (the skill's files, saved with its hash), WHERE IT GOES (the editable grid), the repository places,
// TOOLS and the copies found in project folders with their actions (./Copies.tsx). 0.23.3: the roles are rows of WHERE IT
// GOES (global roles under All projects, project roles under their project), so the separate IN ROLES block is gone.
// With the node mappings as the source the grid, tools and project rows are locked with one line pointing to "Use
// bindings.json"; role rows stay editable (role skill lists do not need bindings.json).
import { useState } from 'react';
import { Check, FilePen, FolderOpen, Info } from 'lucide-react';
import { cls } from '../../../util';
import type { LibSkill, Section } from '../../../library';
import { allowedTools, libKey, pendingChip, type SkillRead } from '../../../libedit';
import { Block, SectionChip } from './parts';
import { FileViewer } from './FileViewer';
import { viewerFiles } from '../../../libc2';
import { useReturnFocus, type Editor } from './editing';
import { Copies } from './Copies';
import { RepoPlaces } from './RepoPlaces';
import { SkillEditor } from './SkillEditor';
import { ToolSwitches, WhereGrid } from './WhereGrid';
import { useApi } from '../common';

export function PendingChip({ ed, k }: { ed: Editor; k: string }) {
  const c = pendingChip(ed.pending, k);
  if (!c) return null;
  return <span className={cls('lib-chip', c.waiting ? 'wait' : 'ok')} title={c.title} data-testid="lib-status">{c.text}</span>;
}

export function UseBindingsLine({ ed }: { ed: Editor }) {
  if (ed.canBind.ok || !ed.canBind.note) return null;
  return <p className="lib-source-note faint" data-testid="lib-use-bindings"><Info size={13} /> {ed.canBind.note}</p>;
}

export function SkillDetail({ ed, s, sec }: { ed: Editor; s: LibSkill; sec: Section }) {
  const lib = ed.lib;
  const read = useApi<SkillRead>(`/api/armory/library/skill?section=${encodeURIComponent(sec.id)}&name=${encodeURIComponent(s.name)}`);
  const [editing, setEditing] = useState<string | false>(false);
  const [viewing, setViewing] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const mark = useReturnFocus(!!editing || viewing);
  const allowed = read.data ? allowedTools(read.data.meta, lib.tools.map(t => t.id)) : null;
  const busy = !!ed.busy;
  return <>
    <div className="lib-head">
      <h3>{s.name}</h3><SectionChip sec={sec} /><PendingChip ed={ed} k={libKey(sec.id, 'skill', s.name)} />
      <span className="lib-chip">{s.files} file{s.files === 1 ? '' : 's'}</span>
      {s.source?.type && <span className="lib-chip info" title={JSON.stringify(s.source)}>imported from {s.source.type === 'node' ? 'a machine' : s.source.type === 'project' ? 'a project' : s.source.type}</span>}
    </div>
    {s.description && <p className="lib-desc">{s.description}</p>}
    <div className="lib-actions">
      <button className="btn sm" disabled={!read.data || busy} title={read.err || undefined} onClick={e => { mark(e.currentTarget); setSaved(null); setEditing('SKILL.md'); }} data-testid="lib-edit"><FilePen size={13} /> Edit SKILL.md</button>
      <button className="btn sm" disabled={!read.data} title={read.err || undefined} onClick={e => { mark(e.currentTarget); setViewing(true); }} data-testid="lib-files-view"><FolderOpen size={13} /> View files</button>
      {saved && <span className="lib-done" data-testid="lib-edit-saved"><Check size={14} /> {saved}</span>}
    </div>
    {viewing && read.data && <FileViewer title={<>Files of <span className="mono">{s.name}</span></>} files={viewerFiles(read.data.files)} initial="SKILL.md"
      onEdit={busy ? null : path => { setViewing(false); setSaved(null); setEditing(path || 'SKILL.md'); }} onClose={() => setViewing(false)} />}
    {editing && read.data && <SkillEditor ed={ed} read={read.data} initial={editing} onClose={() => setEditing(false)} onSaved={t => { setEditing(false); setSaved(t); read.reload(); }} />}
    <UseBindingsLine ed={ed} />
    <Block title="WHERE IT GOES"><WhereGrid ed={ed} section={sec.id} kind="skill" name={s.name} ids={s.bindings} /></Block>
    <RepoPlaces ed={ed} section={sec.id} name={s.name} />
    <Block title="TOOLS"><ToolSwitches ed={ed} section={sec.id} name={s.name} ids={s.bindings} allowed={allowed} /></Block>
    <Block title="COPIES IN PROJECT FOLDERS"><Copies ed={ed} s={s} sec={sec} /></Block>
  </>;
}
