// WHERE IT GOES (0.23.0): rows = All projects and every project the item is bound to, columns = machines. Ticking a
// cell posts one `set` op to POST /api/armory/library/bindings with bindingsFile.hash; a project row has its mode
// ("Local link" / "Copy in repository", the `mode` op) and can be removed (one `remove` op per record); "Add project"
// creates a row from the registered projects (GET /api/projects). Project cells carry their place state (B3 link places,
// B4 repository places) as small chips with the reason as tooltip; states the user has to act on (a conflict, drift, an
// unknown project, an error, a change in the repository) get a line with the reason under the grid. Cells that All
// projects already covers say so instead of showing a second tick. Directories rows (team mappings) are read-only.
// 0.23.3 (C1): a skill's table also lists the roles: global roles under All projects, a project's roles under its row
// (a project with roles but no binding gets a row with empty cells). A role row has one "in role" checkbox spanning
// the machine columns (POST /api/armory/library/role-skills). Cells, tool switches and role rows flip at once and roll
// back when the hub refuses (Editor.flip); only the control that waits is disabled.
import { Fragment, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { cls } from '../../../util';
import { skillGrid, toolLabel, toolSwitches, whereGrid, type GridRow, type ItemKind, type RoleRow, type RoleSkillTarget, type SkillGridRow } from '../../../library';
import {
  addProjectOps, bindingsBody, cellModel, cellOps, itemRef, loudPlaces, modeOps, modeText, placeNotes, projectChoices, removeRowOps, roleRowBody, rowMode, toolOps, toolSwitchModels, type Mode,
} from '../../../libedit';
import { MsgLine, useProjects, useReturnFocus, type Editor } from './editing';
import { SectionChip } from './parts';

export const SECOND_COPY_NOTE = 'Already delivered through All projects on that machine, so the project gets no second copy.';
const B = '/api/armory/library/bindings', RS = '/api/armory/library/role-skills';

/** One role as a row of the table: "role <name>" and one "in role" checkbox over the machine columns. */
export function RoleRowView({ ed, rr, target, span, label }: { ed: Editor; rr: RoleRow; target: RoleSkillTarget; span: number; label: string }) {
  const ctl = `role:${rr.key}|${target.kind === 'library' ? `${target.section}/${target.name}` : `repo:${target.project}/${target.name}`}`;
  const on = ed.shown(ctl, rr.inRole);
  const flying = ed.flying(ctl);
  return <tr className="lib-rolerow" data-testid={`lib-role-row-${rr.testKey}`}>
    <td className="lib-scope lib-rolehead">
      <span className="lib-role-tag">role</span> <code>{rr.role.name}</code>
      {rr.otherSection && <SectionChip sec={{ kind: rr.sectionKind, title: rr.sectionTitle }} />}
    </td>
    <td colSpan={span}>
      <label className="lib-cell lib-inrole" title={rr.why || undefined}>
        <input type="checkbox" checked={on} disabled={!rr.editable || flying} aria-label={`${label} in role ${rr.role.name}${rr.copy ? ' (copy in role)' : ''}`} data-testid={`lib-role-in-${rr.testKey}`}
          onChange={e => { const v = e.target.checked; ed.flip(ctl, v, 'roles', l => { const body = roleRowBody(l, rr.section, rr.role.name, target, v); return body ? { path: RS, body } : null; }); }} />
        <span className={rr.copy ? 'faint' : undefined}>{rr.copy ? 'copy in role' : 'in role'}</span>
        {flying && <span className="spinner" aria-label="Saving" />}
      </label>
    </td>
  </tr>;
}

export function WhereGrid({ ed, section, kind, name, ids, testid = 'lib-where' }: { ed: Editor; section: string; kind: ItemKind; name: string; ids: string[]; testid?: string }) {
  const lib = ed.lib;
  const item = itemRef(section, kind, name);
  const g = kind === 'skill' ? skillGrid(lib, section, name, ids) : { ...whereGrid(lib, ids), roleCount: 0 };
  const rows: SkillGridRow[] = g.rows.map(r => ({ roles: [], ...r }));
  const can = ed.canBind.ok;
  const busy = !!ed.busy;
  const [adding, setAdding] = useState(false);
  const mark = useReturnFocus(adding);
  if (g.empty && !can && !g.roleCount) return <p className="faint lib-empty" data-testid={testid}>Not delivered to any machine.</p>;
  const union = new Set(toolSwitches(lib, ids).filter(t => t.on).map(t => t.id));
  // 0.27.0: an agent goes into projects like a skill (modes, places, Add project), without role rows
  const placed = kind !== 'role';
  const MODE_TEXT = modeText(kind);
  const loud = placed ? loudPlaces(lib, section, name, kind) : [];
  const pnotes = placed ? placeNotes(lib, section, name, kind) : [];
  const target: RoleSkillTarget = { kind: 'library', section, name };
  const cellKey = `cell:${section}/${kind}/${name}|`;
  const rowHead = (r: SkillGridRow) => {
    if (r.type !== 'project' || !r.project) return <td className="lib-scope">{r.label}</td>;
    if (r.placeholder) return <td className="lib-scope"><div className="lib-rowhead"><span>{r.label}</span><span className="faint lib-via" title={`This project has roles but this ${kind} is not delivered to it`}>not delivered</span></div></td>;
    const mode = rowMode(lib, r.ids);
    return <td className="lib-scope">
      <div className="lib-rowhead">
        <span>{r.label}</span>
        {placed && (can ? <select className="lib-mode" aria-label={`Mode of ${r.label}`} value={mode || 'link'} disabled={busy} data-testid={`lib-mode-${r.project}`}
          onChange={e => ed.bind('grid', modeOps(item, r.project!, e.target.value as Mode))}>
          {mode === 'mixed' && <option value="mixed" disabled>mixed</option>}
          <option value="link">{MODE_TEXT.link.chip}</option><option value="repo">{MODE_TEXT.repo.chip}</option>
        </select> : <span className="lib-chip" data-testid={`lib-mode-${r.project}`}>{mode === 'mixed' ? 'mixed' : MODE_TEXT[mode || 'link'].chip}</span>)}
        {can && <button className="lib-x" aria-label={`Remove ${r.label} from where ${name} goes`} title="Remove this project row" disabled={busy} onClick={() => ed.bind('grid', removeRowOps(r))} data-testid={`lib-row-remove-${r.project}`}><X size={13} /></button>}
      </div>
    </td>;
  };
  return <>
    <div className="lib-table" data-testid={testid}><table>
      <thead><tr><th><span className="sr-only">Target</span></th>{g.columns.map(c => <th key={c.name}>{c.name}{c.offline && <span className="lib-off"> {c.status}</span>}</th>)}</tr></thead>
      <tbody>{rows.map(r => <Fragment key={r.key}>
        <tr data-row={r.key} className={cls(r.roles.length > 0 && 'lib-hasroles')}>
          {rowHead(r)}
          {g.columns.map(c => {
            const cell = r.cells[c.name];
            const m = cellModel(lib, item, r, c.name, cell, can && (placed || r.type === 'all'));
            const ctl = `${cellKey}${r.key}|${c.name}`;
            const checked = ed.shown(ctl, m.checked);
            const odd = cell.bound && (cell.tools.length !== union.size || cell.tools.some(t => !union.has(t)));
            return <td key={c.name} data-testid={`lib-cell-${r.key}-${c.name}`} data-state={m.state} data-covered={m.covered ? '1' : undefined}>
              <span className="lib-cell">
                <input type="checkbox" checked={checked} disabled={!m.editable || ed.flying(ctl)} readOnly={!m.editable} aria-label={m.label}
                  onChange={e => { const v = e.target.checked; const ops = cellOps(item, r, c.name, v); ed.flip(ctl, v, 'grid', l => ({ path: B, body: bindingsBody(l, ops) })); }} />
                {m.covered && r.type !== 'all' && <span className="faint lib-via">via All projects</span>}
                {m.chips.map(ch => <span key={ch.state + ch.mode} className={cls('lib-chip sm', ch.tone)} title={ch.reason || undefined} data-testid="lib-place">{ch.label}</span>)}
                {odd && <span className="lib-tools">{cell.tools.map(t => <span className="lib-tool" key={t} title={`Delivered to ${toolLabel(lib, t)}`}>{toolLabel(lib, t)}</span>)}</span>}
              </span>
            </td>;
          })}
        </tr>
        {r.roles.map(rr => <RoleRowView key={rr.key} ed={ed} rr={rr} target={target} span={g.columns.length} label={name} />)}
      </Fragment>)}</tbody>
    </table></div>
    {(ed.busy === 'grid' || ed.saving(cellKey)) && <span className="faint lib-saving"><span className="spinner" /> Saving…</span>}
    <MsgLine ed={ed} k="grid" />
    <MsgLine ed={ed} k="roles" />
    {g.secondCopy && <div className="lib-note" data-testid="lib-where-note">{SECOND_COPY_NOTE}</div>}
    {loud.length > 0 && <ul className="lib-loud" data-testid="lib-place-problems">{loud.map(l => <li key={l.key} className={l.tone}>{l.text}</li>)}</ul>}
    {pnotes.length > 0 && <ul className="lib-loud lib-place-notes" data-testid="lib-place-notes">{pnotes.map(l => <li key={l.key}>{l.text}</li>)}</ul>}
    {placed && can && <div><button className="btn sm" onClick={e => { mark(e.currentTarget); setAdding(x => !x); }} aria-expanded={adding} disabled={busy && !adding} data-testid="lib-add-project"><Plus size={13} /> Add project</button></div>}
    {placed && adding && <AddProject ed={ed} item={item} rows={rows.filter(r => !r.placeholder)} onClose={() => setAdding(false)} />}
  </>;
}

function AddProject({ ed, item, rows, onClose }: { ed: Editor; item: ReturnType<typeof itemRef>; rows: GridRow[]; onClose: () => void }) {
  const { projects, err } = useProjects();
  const [project, setProject] = useState('');
  const [mode, setMode] = useState<Mode>('link');
  const [machines, setMachines] = useState<string[]>([]);
  const MODE_TEXT = modeText(item.kind);
  const choices = projects ? projectChoices(projects, rows) : [];
  const add = async () => {
    const r = await ed.bind('addproject', addProjectOps(item, project, mode, machines));
    if (r) onClose();
  };
  return (
    <div className="lib-pop" role="group" aria-label="Add project" data-testid="lib-add-project-form" onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
      <b>Add project</b>
      {err && <div className="warn"><div>Projects were not read: {err}</div></div>}
      {!projects && !err && <span className="faint"><span className="spinner" /> Reading the projects…</span>}
      {projects && !choices.length && <span className="faint">Every registered project is a row already (Projects registers more).</span>}
      {choices.length > 0 && <label className="lib-field"><span>Project</span>
        <select value={project} onChange={e => setProject(e.target.value)} data-testid="lib-add-project-pick" autoFocus>
          <option value="">Choose a project</option>{choices.map(p => <option key={p.id} value={p.id}>{p.name} ({p.id})</option>)}
        </select></label>}
      <fieldset className="lib-modes"><legend>How the {item.kind} goes into the project</legend>
        {(['link', 'repo'] as Mode[]).map(m => <label key={m} className="lib-radio"><input type="radio" name="lib-add-mode" checked={mode === m} onChange={() => setMode(m)} data-testid={`lib-add-mode-${m}`} />
          <span><b>{MODE_TEXT[m].label}</b><span className="faint"> {MODE_TEXT[m].line}</span></span></label>)}
      </fieldset>
      <fieldset className="lib-machines"><legend>Machines</legend>
        {ed.lib.nodes.map(n => <label key={n.name} className="lib-radio"><input type="checkbox" checked={machines.includes(n.name)} onChange={e => setMachines(x => e.target.checked ? [...x, n.name] : x.filter(y => y !== n.name))} data-testid={`lib-add-machine-${n.name}`} /> {n.name}</label>)}
      </fieldset>
      <MsgLine ed={ed} k="addproject" />
      <div className="row">
        <button className="btn primary sm" disabled={!project || !machines.length || !!ed.busy} onClick={add} data-testid="lib-add-project-go">{ed.busy === 'addproject' && <span className="spinner" />} Add</button>
        <button className="btn sm" onClick={onClose} data-testid="lib-add-project-cancel">Cancel</button>
      </div>
    </div>
  );
}

/** TOOLS of a skill or agent: one switch per tool, the `tool` op; a tool the item's longhall.json leaves out stays off. */
export function ToolSwitches({ ed, section, name, ids, allowed, kind = 'skill' }: { ed: Editor; section: string; name: string; ids: string[]; allowed: string[] | null; kind?: 'skill' | 'agent' }) {
  const models = toolSwitchModels(toolSwitches(ed.lib, ids), allowed, ids.length > 0, ed.canBind.ok, kind);
  const key = kind === 'agent' ? `tool:agent:${section}/${name}|` : `tool:${section}/${name}|`;
  return <>
    <div className="lib-toggles" data-testid="lib-tools">
      {models.map(t => {
        const ctl = `${key}${t.id}`;
        const on = ed.shown(ctl, t.on);
        return <button key={t.id} type="button" className={cls('lib-tog', on && 'on')} role="switch" aria-checked={on} disabled={t.disabled || ed.flying(ctl)} title={t.why}
          onClick={() => { const ops = toolOps(itemRef(section, kind, name), t.id, !t.on); ed.flip(ctl, !t.on, 'tools', l => ({ path: B, body: bindingsBody(l, ops) })); }} data-testid={`lib-tool-${t.id}`}>{t.label}</button>;
      })}
      {ed.saving(key) && <span className="spinner" aria-label="Saving" />}
    </div>
    <MsgLine ed={ed} k="tools" />
  </>;
}
