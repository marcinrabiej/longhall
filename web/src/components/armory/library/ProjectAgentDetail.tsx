// Detail of an agent found in a project repository (0.27.0): .claude/agents/<name>.md in the checkouts (GET
// /api/armory/library/project-agents), where it lives and whether the copies differ, and "Connect to library": one
// preview (POST /api/armory/library/connect with kind "agent") that imports the file from one machine into a section and
// binds it back to the project in mode "Copy in repository"; confirm writes both. An agent already connected names its
// section and opens there.
import { useState } from 'react';
import { AlertTriangle, FolderGit2, Link2 } from 'lucide-react';
import { api } from '../../../api';
import type { AgentProject, ProjectAgent } from '../../../library';
import { agentConnectMachines, connectBody, connectPreviewModel, type ConnectPreview } from '../../../libedit';
import { Block } from './parts';
import { MsgLine, useReturnFocus, type Editor } from './editing';
import { PreviewBody } from './ImportPopover';
import { UseBindingsLine } from './SkillDetail';

export function ProjectAgentDetail({ ed, a, p, onConnected }: { ed: Editor; a: ProjectAgent; p: AgentProject; onConnected: (section: string, name: string) => void }) {
  const hashes = new Set(a.copies.map(c => c.hash));
  const machines = agentConnectMachines(a);
  const sections = [...ed.lib.sections].sort((x, y) => (x.kind === 'private' ? 0 : 1) - (y.kind === 'private' ? 0 : 1));
  const [open, setOpen] = useState(false);
  const mark = useReturnFocus(open);
  const [f, setF] = useState({ section: a.section || sections[0]?.id || '', machine: machines[0] || '', as: a.name });
  const [pv, setPv] = useState<ConnectPreview | null>(null);
  const [replace, setReplace] = useState(false);
  const upd = (x: Partial<typeof f>) => { setF(o => ({ ...o, ...x })); setPv(null); setReplace(false); };
  const busy = !!ed.busy;
  const call = async (confirm: boolean) => {
    const run = () => api<ConnectPreview>('/api/armory/library/connect', { body: connectBody(ed.lib, { project: p.id, machine: f.machine, name: a.name, section: f.section, as: f.as }, { confirm, replace: confirm && replace, kind: 'agent' }) });
    const r = confirm ? await ed.write('connect', run) : await ed.read('connect', run);
    if (!r) return;
    if (confirm) { ed.say('import-done', { text: `Connected the agent ${a.name} to the library. Prepare a branch to write the marker into the repository.`, tone: 'ok' }); onConnected(f.section, (f.as || a.name).trim() || a.name); }
    else setPv(r);
  };
  const m = pv ? connectPreviewModel(pv, replace, 'agent') : null;
  const home = a.section ? ed.lib.sections.find(s => s.id === a.section) || null : null;
  return <>
    <div className="lib-head"><h3>{a.name}</h3><span className="lib-sec-chip"><FolderGit2 size={12} /> {p.name}</span><span className="lib-chip">agent</span><span className="lib-chip info">{home ? 'in library' : 'in repo'}</span></div>
    {a.description && <p className="lib-desc">{a.description}</p>}
    <Block title="WHERE IT LIVES">
      <ul className="lib-copies" data-testid="lib-copies">{a.copies.map(c => <li key={`${c.machine}/${c.path}`}>
        <span>{c.machine} <span className="faint mono">{c.path}</span></span>
      </li>)}</ul>
      {hashes.size > 1 && <div className="warn lib-warn"><AlertTriangle size={16} /><div>The copies differ between machines.</div></div>}
    </Block>
    {home
      ? <p className="faint lib-empty" data-testid="lib-agent-connected">This agent is connected to the library: {home.title} is its source. <button className="btn sm" onClick={() => onConnected(home.id, a.name)} data-testid="lib-agent-open">Open in {home.title}</button></p>
      : <p className="faint lib-empty">This agent is in the project only. It is not a library item yet. People without Longhall get it through git. Connecting it keeps the file in the repository, makes the library its source and delivers it to Codex and Antigravity as well.</p>}
    <UseBindingsLine ed={ed} />
    {!home && <div><button className="btn sm" aria-expanded={open} disabled={!ed.canBind.ok || !machines.length || (busy && !open)} onClick={e => { mark(e.currentTarget); setOpen(x => !x); setPv(null); }} data-testid="lib-connect"><Link2 size={13} /> Connect to library</button></div>}
    {open && !home && <div className="lib-pop" role="group" aria-label="Connect to library" data-testid="lib-connect-form" onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
      <b>Connect the agent {a.name} to the library</b>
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
        {m.needsReplace && <label className="check"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} /> <span>Replace the agent in the section</span></label>}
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
