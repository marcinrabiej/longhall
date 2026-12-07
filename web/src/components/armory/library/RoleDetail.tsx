// Detail of a role: PROMPT (description and ROLE.md on demand), settings, SKILLS IN THIS ROLE (the role's references
// with what each machine gets, remove, "Add skill" from the library or a project repository), the machines that offer the role and the note
// that roles are picked per session. Role skill lists are written through POST /api/armory/library/role-skills with the
// role's settingsHash; they do not need bindings.json. 0.23.3 (C1): PROJECT, the project the role belongs to (or global),
// saved through POST /api/armory/library/role-project: a project role is listed under its project in every skill's table.
// 0.23.4 (C2): PROMPT opens ROLE.md in the large viewer and editor, a layer of a built-in role gets "Replace the base
// prompt" and a link to the Built-in entry, SETTINGS edits title, description, model and effort, and the skills the role
// carries itself are listed with view and edit (./RoleFiles.tsx).
// 0.23.5 (C3): SKILLS IN THIS ROLE is one table (roleSkillTable): a row per skill, a column per machine the role is
// bound to, one short state per cell (on the machine, with the role, differs, not available, missing) and a legend.
import { useEffect, useState } from 'react';
import { AlertTriangle, Boxes, X } from 'lucide-react';
import { ROLE_SKILLS_LEGEND, ROLE_UNBOUND_NOTE, roleSkillTable, type LibRole, type RoleSkillState, type Section } from '../../../library';
import { libKey, ROLE_PROJECT_HELP, roleProjectBody, roleProjectChoices, skillChoices } from '../../../libedit';
import { api } from '../../../api';
import { Block, SectionChip } from './parts';
import { RoleOwnSkillsBlock, RolePromptBlock, RoleSettingsBlock, useRoleRead } from './RoleFiles';
import { extendsBuiltin, type LibraryC2, type RoleRead } from '../../../libc2';
import { MsgLine, useProjects, type Editor } from './editing';
import { PendingChip, UseBindingsLine } from './SkillDetail';
import { WhereGrid } from './WhereGrid';

export function RoleDetail({ ed, r, sec, onBuiltin }: { ed: Editor; r: LibRole; sec: Section; onBuiltin?: (name: string) => void }) {
  const lib = ed.lib;
  const rq = useRoleRead(sec.id, r.name);
  const [read, setRead] = useState<RoleRead | null>(null);
  useEffect(() => { setRead(rq.data); }, [rq.data]);
  const base = extendsBuiltin(lib as LibraryC2, r);
  const [pick, setPick] = useState('');
  const facts = [['Model', r.model], ['Effort', r.effort], ['Permission mode', r.permissionMode], ['Extends', r.extends]].filter(([, v]) => v) as [string, string][];
  const canEdit = !!r.settingsHash;
  const busy = !!ed.busy;
  const choices = canEdit ? skillChoices(lib, r) : [];
  const add = async () => { if (pick && await ed.roleSkills('role-skills', sec.id, r, { add: [pick] })) setPick(''); };
  return <>
    <div className="lib-head"><h3>{r.name}</h3><SectionChip sec={sec} />{r.title && <span className="lib-chip">{r.title}</span>}<PendingChip ed={ed} k={libKey(sec.id, 'role', r.name)} /></div>
    {r.errors.map(e => <div className="warn" key={e}><AlertTriangle size={16} /><div>{e}</div></div>)}
    {r.extends && <div className="lib-note lib-extends" data-testid="lib-role-extends"><Boxes size={13} /> Extends {base ? 'the built-in role' : 'the role'}{' '}
      {base && onBuiltin ? <button type="button" className="meta-link" onClick={() => onBuiltin(base.name)} data-testid="lib-role-extends-link">{r.extends}</button> : <code>{r.extends}</code>}</div>}
    <Block title="PROMPT" testid="lib-role-prompt">
      <RolePromptBlock ed={ed} r={r} section={sec.id} read={read} onRead={setRead} />
    </Block>
    <RoleProject ed={ed} r={r} sec={sec} />
    {facts.length > 0 && <dl className="lib-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
    {read && <Block title="SETTINGS" testid="lib-role-settings-block"><RoleSettingsBlock ed={ed} r={r} section={sec.id} read={read} onRead={setRead} /></Block>}
    <Block title="SKILLS IN THIS ROLE" testid="lib-role-skills-block">
      <RoleSkillsTable ed={ed} r={r} sec={sec} />
      {canEdit && <div className="lib-addrow">
        <select aria-label="Add skill" value={pick} onChange={e => setPick(e.target.value)} data-testid="lib-add-skill-pick">
          <option value="">Choose a skill</option>
          <optgroup label="Library">{choices.filter(c => c.group === 'library').map(c => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup>
          {choices.some(c => c.group === 'project') && <optgroup label="In a project repository">{choices.filter(c => c.group === 'project').map(c => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup>}
        </select>
        <button className="btn sm" disabled={!pick || busy} onClick={add} data-testid="lib-add-skill">{ed.busy === 'role-skills' && <span className="spinner" />} Add skill</button>
      </div>}
      <MsgLine ed={ed} k="role-skills" />
      <RoleOwnSkillsBlock ed={ed} r={r} section={sec.id} read={read} />
    </Block>
    <Block title="WHERE IT IS OFFERED"><UseBindingsLine ed={ed} /><WhereGrid ed={ed} section={sec.id} kind="role" name={r.name} ids={r.bindings} /></Block>
    <div className="lib-note" data-testid="lib-role-note">Picked per session in New session. Its skills are never written into project folders.</div>
  </>;
}

const STATE_TONE: Record<RoleSkillState, string> = { 'on-machine': 'lib-chip sm ok', 'with-role': 'lib-chip sm', differs: 'lib-chip sm wait', unavailable: 'faint lib-rst-na', missing: 'lib-chip sm bad' };

/** SKILLS IN THIS ROLE: skill, one column per machine, remove. */
function RoleSkillsTable({ ed, r, sec }: { ed: Editor; r: LibRole; sec: Section }) {
  const t = roleSkillTable(ed.lib, sec.id, r);
  const canEdit = !!r.settingsHash;
  const busy = !!ed.busy;
  if (!t.rows.length) return <p className="faint lib-empty">{r.skillRefs ? 'No skills yet.' : 'None of its own.'}</p>;
  return <>
    {!t.bound && <span className="faint lib-help" data-testid="lib-role-skills-unbound">{ROLE_UNBOUND_NOTE}</span>}
    <div className="lib-table lib-rst" data-testid="lib-role-skills"><table>
      <thead><tr>
        <th><span className="sr-only">Skill</span></th>
        {t.columns.map(c => <th key={c.name}>{c.name}{c.offline && <span className="lib-off"> {c.status}</span>}</th>)}
        <th className="lib-rst-x"><span className="sr-only">Remove</span></th>
      </tr></thead>
      <tbody>{t.rows.map(row => <tr key={row.key} data-testid={`lib-role-skill-${row.key}`}>
        <td className="lib-rst-skill">
          <div className="lib-rst-head">
            <code title={row.ref || undefined}>{row.name}</code>
            {row.section && <SectionChip sec={row.section} />}
            {row.repo && <span className="lib-sec-chip">{row.repo}</span>}
            {row.copy && <span className="lib-sec-chip">copy in role</span>}
          </div>
          {row.error && <div className="lib-rst-err">{row.error}</div>}
        </td>
        {t.columns.map(c => { const cell = row.cells[c.name]; return <td key={c.name} data-testid={`lib-role-skill-${row.key}-${c.name}`} data-state={cell.state}>
          <span className={STATE_TONE[cell.state]} title={cell.title}>{cell.text}</span>
        </td>; })}
        <td className="lib-rst-x">{row.ref && <button className="lib-x" aria-label={`Remove ${row.ref} from ${r.name}`} disabled={busy || !canEdit} onClick={() => ed.roleSkills('role-skills', sec.id, r, { remove: [row.ref!] })} data-testid={`lib-role-skill-remove-${row.key}`}><X size={14} /></button>}</td>
      </tr>)}</tbody>
    </table></div>
    <span className="faint lib-help" data-testid="lib-role-skills-legend">{ROLE_SKILLS_LEGEND}</span>
  </>;
}

/** PROJECT of a role: Global or one registered project; grouping in the panel only, never where the role is delivered. */
function RoleProject({ ed, r, sec }: { ed: Editor; r: LibRole; sec: Section }) {
  const { projects, err } = useProjects();
  const choices = roleProjectChoices(projects, r.project, r.projectName);
  const unknown = choices.find(c => c.unknown);
  const save = (v: string) => ed.write('role-project', () => {
    const now = ed.current().sections.find(s => s.id === sec.id)?.roles.find(x => x.name === r.name) || r;
    return api('/api/armory/library/role-project', { body: roleProjectBody(sec.id, now, v || null) });
  });
  return <Block title="PROJECT" testid="lib-role-project-block">
    <div className="lib-addrow">
      <select aria-label={`Project of the role ${r.name}`} value={r.project || ''} disabled={!r.settingsHash || !!ed.busy} onChange={e => save(e.target.value)} data-testid="lib-role-project"
        title={r.settingsHash ? undefined : 'This hub does not edit roles yet.'}>
        {choices.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
      {ed.busy === 'role-project' && <span className="spinner" aria-label="Saving" />}
      {!projects && !err && <span className="faint"><span className="spinner" /> Reading the projects…</span>}
    </div>
    <span className="faint lib-help" data-testid="lib-role-project-help">{ROLE_PROJECT_HELP}</span>
    {unknown && <span className="faint" data-testid="lib-role-project-unknown">{unknown.value} is not in the projects registry: the role is listed under it anyway.</span>}
    {err && <span className="faint">Projects were not read: {err}</span>}
    <MsgLine ed={ed} k="role-project" />
  </Block>;
}
