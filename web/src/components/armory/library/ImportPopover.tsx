// Import into a section (0.23.0): a skill from a project folder, from a machine's own skills folder or from a git
// repository (https or ssh). The hub answers a preview first (POST /api/armory/library/import without confirm): files,
// size, hash, what differs from a library skill of that name, the licence warning, notes and a refusal. Import sends
// the same body with confirm (and replace when the user ticks it for a different existing skill). The import does not
// deliver the skill anywhere: tick machines in WHERE IT GOES afterwards.
// 0.27.0: the Agents tab imports an agent the same way (body kind "agent"): from a project's .claude/agents (GET
// /api/armory/library/project-agents) or from a git repository (the path names the .md file or a folder holding
// AGENT.md); the hub imports agents from no other source, so Machine is not offered.
import { useEffect, useState } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import { api } from '../../../api';
import { projectName, type ProjectAgent, type Section } from '../../../library';
import { emptyImportForm, importBody, importPreviewModel, IMPORT_SOURCES, machineImportChoices, projectAgentImportChoices, projectImportChoices, type ImportForm, type ImportPreview } from '../../../libedit';
import { Seg } from '../common';
import { MsgLine, type Editor } from './editing';

export function PreviewBody({ m, testid = 'lib-import-preview' }: { m: ReturnType<typeof importPreviewModel>; testid?: string }) {
  return <div className="lib-ipv" data-testid={testid}>
    <div><b>{m.title}</b> <span className="faint" data-testid="lib-import-summary">{m.summary}</span></div>
    {m.licence && <div className="warn lib-licence" role="alert" data-testid="lib-import-licence"><AlertTriangle size={16} /><div><b>Licence:</b> {m.licence}</div></div>}
    <ul className="lib-ifiles" data-testid="lib-import-files">{m.files.map(f => <li key={f.path}><span className="mono">{f.path}</span><span className="faint">{f.size}{f.binary ? ', binary' : ''}</span></li>)}</ul>
    {m.existing && <div className={m.needsReplace ? 'warn' : 'lib-note'} data-testid="lib-import-existing"><div>{m.existing}</div></div>}
    {m.notes.length > 0 && <ul className="lib-diffs">{m.notes.map(n => <li key={n}>{n}</li>)}</ul>}
    {m.refused && <div className="warn" data-testid="lib-import-refused"><AlertTriangle size={16} /><div>{m.refused}</div></div>}
  </div>;
}

export function ImportPopover({ ed, sec, onClose, onDone, kind = 'skill', projectAgents = null }: {
  ed: Editor; sec: Section; onClose: () => void; onDone: (name: string) => void;
  /** 0.27.0: import an agent; `projectAgents` = the agents in project folders (null = not read) */
  kind?: 'skill' | 'agent'; projectAgents?: ProjectAgent[] | null;
}) {
  const agent = kind === 'agent';
  const [f, setF] = useState<ImportForm>(emptyImportForm((agent ? projectAgents?.length : ed.lib.inProjects.length) ? 'project' : 'git'));
  const [inv, setInv] = useState<any>(null);
  const [invErr, setInvErr] = useState<string | null>(null);
  const [pv, setPv] = useState<ImportPreview | null>(null);
  const [replace, setReplace] = useState(false);
  useEffect(() => {
    if (f.kind !== 'node' || inv || invErr) return;
    let live = true;
    api<any>('/api/inventory').then(r => { if (live) setInv(r); }, e => { if (live) setInvErr(e.message); });
    return () => { live = false; };
  }, [f.kind, inv, invErr]);
  const upd = (x: Partial<ImportForm>) => { setF(o => ({ ...o, ...x })); setPv(null); setReplace(false); ed.say('import', null); };
  const call = async (confirm: boolean) => {
    const b = importBody(f, sec.id, { confirm, replace: confirm && replace, kind });
    if ('error' in b) { ed.say('import', { text: b.error, tone: 'bad' }); return; }
    const run = () => api<ImportPreview>('/api/armory/library/import', { body: b.body });
    const r = confirm ? await ed.write('import', run) : await ed.read('import', run);
    if (!r) return;
    if (confirm) { ed.say('import-done', { text: `Imported ${agent ? 'the agent ' : ''}${r.name} into ${sec.title}. Tick machines in WHERE IT GOES to deliver it.`, tone: 'ok' }); onDone(r.name); }
    else setPv(r);
  };
  const m = pv ? importPreviewModel(pv, replace, kind) : null;
  const projects = agent ? projectAgentImportChoices(projectAgents || [], id => projectName(ed.lib, id)) : projectImportChoices(ed.lib);
  const machines = inv ? machineImportChoices(inv, ed.lib.tools.map(t => t.id)) : [];
  const busy = !!ed.busy;
  return (
    <div className="lib-pop lib-import" role="dialog" aria-label={`Import into ${sec.title}`} data-testid="lib-import-pop" onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
      <b>Import {agent ? 'an agent ' : ''}into {sec.title}</b>
      <span className="faint">{agent ? 'From a project folder or a catalog (git repository).' : 'From a project folder, a machine or a catalog (git repository).'}</span>
      <Seg value={f.kind} onChange={v => upd({ ...emptyImportForm(v), name: f.name })} testid="lib-import-source" options={IMPORT_SOURCES.filter(s => !agent || s.v !== 'node').map(s => ({ v: s.v, label: s.label }))} />
      {f.kind === 'project' && agent && !projectAgents && <span className="faint"><span className="spinner" /> Reading the project folders…</span>}
      {f.kind === 'project' && (!agent || projectAgents) && (projects.length
        ? <label className="lib-field"><span>{agent ? 'Agent in a project folder' : 'Skill in a project folder'}</span><select value={f.pick} onChange={e => upd({ pick: e.target.value })} data-testid="lib-import-pick" autoFocus>
          <option value="">{agent ? 'Choose an agent' : 'Choose a skill'}</option>{projects.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}</select></label>
        : <span className="faint">{agent ? 'No agents in project folders.' : 'No skills in project folders.'}</span>)}
      {f.kind === 'node' && <>
        {!inv && !invErr && <span className="faint"><span className="spinner" /> Reading the machines…</span>}
        {invErr && <div className="warn"><div>The machines were not read: {invErr}</div></div>}
        {inv && (machines.length
          ? <label className="lib-field"><span>Skill on a machine (not delivered by Longhall)</span><select value={f.pick} onChange={e => upd({ pick: e.target.value })} data-testid="lib-import-pick">
            <option value="">Choose a skill</option>{machines.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}</select></label>
          : <span className="faint">No skill on the machines that Longhall does not deliver already.</span>)}
      </>}
      {f.kind === 'git' && <>
        <label className="lib-field"><span>Repository URL (https or ssh)</span><input className="input" value={f.url} onChange={e => upd({ url: e.target.value })} placeholder={agent ? 'https://example.com/team/agents.git' : 'https://example.com/team/skills.git'} data-testid="lib-import-url" autoFocus /></label>
        <div className="lib-2">
          <label className="lib-field"><span>Branch or tag (optional)</span><input className="input" value={f.ref} onChange={e => upd({ ref: e.target.value })} data-testid="lib-import-ref" /></label>
          <label className="lib-field"><span>{agent ? 'File or folder in the repository (optional)' : 'Folder in the repository (optional)'}</span><input className="input" value={f.path} onChange={e => upd({ path: e.target.value })} placeholder={agent ? '.claude/agents/code-reviewer.md' : 'skills/release-notes'} data-testid="lib-import-path" /></label>
        </div>
      </>}
      <label className="lib-field"><span>Name in the library (optional)</span><input className="input" value={f.name} onChange={e => upd({ name: e.target.value })} data-testid="lib-import-name" /></label>
      {m && <PreviewBody m={m} />}
      {m?.needsReplace && <label className="check"><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} data-testid="lib-import-replace" /> <span>{agent ? `Replace the agent in ${sec.title}` : `Replace the skill in ${sec.title} (its files not in the import are removed)`}</span></label>}
      <MsgLine ed={ed} k="import" />
      <div className="row">
        {!m && <button className="btn primary sm" disabled={busy} onClick={() => call(false)} data-testid="lib-import-preview-go">{ed.busy === 'import' && <span className="spinner" />} Preview</button>}
        {m && <button className="btn primary sm" disabled={busy || !m.canConfirm} onClick={() => call(true)} data-testid="lib-import-confirm">{ed.busy === 'import' ? <span className="spinner" /> : <Check size={13} />} {m.confirmLabel}</button>}
        <button className="btn sm" onClick={onClose} data-testid="lib-import-cancel">Cancel</button>
      </div>
    </div>
  );
}
