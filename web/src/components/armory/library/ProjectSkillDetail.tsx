// Detail of a skill found only in a project repository ("in repo", not a library item yet): where it lives, whether the
// copies differ, and "Connect to library": one preview (POST /api/armory/library/connect) that imports the folder from
// one machine into a section and binds it back to the project in mode "Copy in repository"; confirm writes both. The
// files stay in the repository and the library becomes their source (then "Prepare branch" writes the marker).
// 0.23.3 (C1): ROLES lists the global roles and this project's roles, each with "in role" (reference repo:<project>/<name>).
import { Fragment, useState } from 'react';
import { AlertTriangle, FolderGit2, Link2 } from 'lucide-react';
import { api } from '../../../api';
import { repoSkillRoleRows, type InProject, type ProjectSkill } from '../../../library';
import { connectBody, connectMachines, connectPreviewModel, type ConnectPreview } from '../../../libedit';
import { Block } from './parts';
import { MsgLine, useReturnFocus, type Editor } from './editing';
import { PreviewBody } from './ImportPopover';
import { UseBindingsLine } from './SkillDetail';
import { RoleRowView } from './WhereGrid';

const DIR_LABEL = { claude: 'Claude Code folder', agents: 'Codex and Antigravity folder' } as const;

export function ProjectSkillDetail({ ed, s, p, onConnected }: { ed: Editor; s: ProjectSkill; p: InProject; onConnected: (section: string, name: string) => void }) {
  const hashes = new Set(s.copies.filter(c => !c.link).map(c => c.hash));
  const machines = connectMachines(s.copies);
  const sections = [...ed.lib.sections].sort((a, b) => (a.kind === 'private' ? 0 : 1) - (b.kind === 'private' ? 0 : 1));
  const [open, setOpen] = useState(false);
  const mark = useReturnFocus(open);
  const [f, setF] = useState({ section: sections[0]?.id || '', machine: machines[0] || '', as: s.name });
  const [pv, setPv] = useState<ConnectPreview | null>(null);
  const [replace, setReplace] = useState(false);
  const upd = (x: Partial<typeof f>) => { setF(o => ({ ...o, ...x })); setPv(null); setReplace(false); };
  const busy = !!ed.busy;
  const call = async (confirm: boolean) => {
    const run = () => api<ConnectPreview>('/api/armory/library/connect', { body: connectBody(ed.lib, { project: p.id, machine: f.machine, name: s.name, section: f.section, as: f.as }, { confirm, replace: confirm && replace }) });
    const r = confirm ? await ed.write('connect', run) : await ed.read('connect', run);
    if (!r) return;
    if (confirm) { ed.say('import-done', { text: `Connected ${s.name} to the library. Prepare a branch to write the marker into the repository.`, tone: 'ok' }); onConnected(f.section, (f.as || s.name).trim() || s.name); }
    else setPv(r);
  };
  const m = pv ? connectPreviewModel(pv, replace) : null;
  return <>
    <div className="lib-head"><h3>{s.name}</h3><span className="lib-sec-chip"><FolderGit2 size={12} /> {p.name}</span><span className="lib-chip info">in repo</span></div>
    {s.description && <p className="lib-desc">{s.description}</p>}
    <Block title="WHERE IT LIVES">
      <ul className="lib-copies" data-testid="lib-copies">{s.copies.map(c => <li key={`${c.node}/${c.dir}`}>
        <span>{c.node} <span className="faint">{DIR_LABEL[c.dir]}</span></span>
        <span className="lib-state">{c.link ? 'link' : c.git === 'clean' ? 'in git' : c.git || 'unknown'}</span>
      </li>)}</ul>
      {hashes.size > 1 && <div className="warn lib-warn"><AlertTriangle size={16} /><div>The copies differ between machines or folders.</div></div>}
    </Block>
    <RepoRoles ed={ed} s={s} p={p} />
    <p className="faint lib-empty">This skill is in the project only. It is not a library item yet. People without Longhall get it through git. Connecting it keeps these files in the repository and makes the library its source.</p>
    <UseBindingsLine ed={ed} />
    {<div><button className="btn sm" aria-expanded={open} disabled={!ed.canBind.ok || !machines.length || (busy && !open)} title={!machines.length ? 'No machine has it as a real folder in .claude/skills' : undefined} onClick={e => { mark(e.currentTarget); setOpen(x => !x); setPv(null); }} data-testid="lib-connect"><Link2 size={13} /> Connect to library</button></div>}
    {open && <div className="lib-pop" role="group" aria-label="Connect to library" data-testid="lib-connect-form" onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
      <b>Connect {s.name} to the library</b>
      <div className="lib-2">
        <label className="lib-field"><span>Section</span><select value={f.section} onChange={e => upd({ section: e.target.value })} data-testid="lib-connect-section" autoFocus>
          {sections.map(x => <option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
        <label className="lib-field"><span>Read from</span><select value={f.machine} onChange={e => upd({ machine: e.target.value })} data-testid="lib-connect-machine">
          {machines.map(x => <option key={x} value={x}>{x}</option>)}</select></label>
      </div>
      <label className="lib-field"><span>Name in the library</span><input className="input" value={f.as} onChange={e => upd({ as: e.target.value })} data-testid="lib-connect-name" /></label>
      {m && <>
        <PreviewBody m={m} testid="lib-connect-preview" />
        {m.binding && <div className="lib-note" data-testid="lib-connect-binding">Binding: {m.binding}</div>}
        {m.next && <div className="faint" data-testid="lib-connect-next">Next: {m.next}</div>}
        {m.needsReplace && <label className="check"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} /> <span>Replace the skill in the section</span></label>}
      </>}
      <MsgLine ed={ed} k="connect" />
      <div className="row">
        {!m && <button className="btn primary sm" disabled={busy || !f.section || !f.machine} onClick={() => call(false)} data-testid="lib-connect-preview-go">{ed.busy === 'connect' && <span className="spinner" />} Preview</button>}
        {m && <button className="btn primary sm" disabled={busy || !m.canConfirm} onClick={() => call(true)} data-testid="lib-connect-confirm">{ed.busy === 'connect' && <span className="spinner" />} Connect to library</button>}
        <button className="btn sm" onClick={() => { setOpen(false); setPv(null); }} data-testid="lib-connect-cancel">Cancel</button>
      </div>
    </div>}
  </>;
}

/** ROLES of a skill that lives only in a project repository: global roles, then the project's own roles. */
function RepoRoles({ ed, s, p }: { ed: Editor; s: ProjectSkill; p: InProject }) {
  const rows = repoSkillRoleRows(ed.lib, p.id, s.name);
  const all = [...rows.global.map(r => ({ r, group: 'Global roles' })), ...rows.project.map(r => ({ r, group: `Roles of ${p.name}` }))];
  if (!all.length) return null;
  const target = { kind: 'repo' as const, project: p.id, name: s.name };
  return <Block title="ROLES" testid="lib-repo-roles">
    <div className="lib-table"><table><tbody>
      {all.map(({ r, group }, i) => <Fragment key={r.key}>
        {group !== all[i - 1]?.group && <tr><td colSpan={2} className="lib-label">{group}</td></tr>}
        <RoleRowView ed={ed} rr={r} target={target} span={1} label={s.name} />
      </Fragment>)}
    </tbody></table></div>
    <MsgLine ed={ed} k="roles" />
  </Block>;
}
