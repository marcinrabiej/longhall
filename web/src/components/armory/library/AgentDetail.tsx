// Detail of a library agent (0.27.0, a custom subagent: agents/<name>/AGENT.md in the armory). Mirrors the skill detail:
// section and status chips, description and the hub's errors (an agent with errors is not delivered), Edit (AGENT.md and
// the armory-side longhall.json, POST /api/armory/library/agent with the read's hash), HOW EACH TOOL SEES IT (the file
// the hub renders for Claude Code, Codex and Antigravity from GET /api/armory/library/agent, or why a tool gets none),
// WHERE IT GOES (the same grid as a skill: All projects and project rows with the modes local link and in repo), the
// repository places, TOOLS and the copies found in project folders. Agents are not part of roles.
import { useRef, useState } from 'react';
import { AlertTriangle, Check, FilePen, FileText } from 'lucide-react';
import { api, ApiError } from '../../../api';
import { cls } from '../../../util';
import type { LibAgent, Section } from '../../../library';
import { agentChangedPaths, agentEditorFiles, agentMetaError, agentSaveBody, allowedTools, isStale, libKey, renderedRows, type AgentRead } from '../../../libedit';
import { confirmDialog, Modal } from '../../Dialog';
import { useApi } from '../common';
import { Block, SectionChip } from './parts';
import { MsgLine, useReturnFocus, type Editor } from './editing';
import { Copies } from './Copies';
import { RepoPlaces } from './RepoPlaces';
import { PendingChip, UseBindingsLine } from './SkillDetail';
import { ToolSwitches, WhereGrid } from './WhereGrid';

export const agentUrl = (section: string, name: string) => `/api/armory/library/agent?section=${encodeURIComponent(section)}&name=${encodeURIComponent(name)}`;

export function AgentDetail({ ed, a, sec }: { ed: Editor; a: LibAgent; sec: Section }) {
  const lib = ed.lib;
  const read = useApi<AgentRead>(agentUrl(sec.id, a.name));
  const [editing, setEditing] = useState<string | false>(false);
  const [saved, setSaved] = useState<string | null>(null);
  const mark = useReturnFocus(!!editing);
  const allowed = read.data ? allowedTools(read.data.meta, lib.tools.map(t => t.id)) : null;
  const errors = [...new Set([...(a.errors || []), ...(read.data?.errors || [])])];
  const busy = !!ed.busy;
  return <>
    <div className="lib-head">
      <h3>{a.name}</h3><SectionChip sec={sec} /><span className="lib-chip">agent</span><PendingChip ed={ed} k={libKey(sec.id, 'agent', a.name)} />
      {errors.length > 0 && <span className="lib-chip bad" data-testid="lib-agent-blocked">not delivered</span>}
      {a.source?.type && <span className="lib-chip info" title={JSON.stringify(a.source)}>imported from {a.source.type === 'node' ? 'a machine' : a.source.type === 'project' ? 'a project' : a.source.type}</span>}
    </div>
    {a.description && <p className="lib-desc">{a.description}</p>}
    {errors.length > 0 && <div className="warn" data-testid="lib-agent-errors"><AlertTriangle size={16} /><div>
      <b>This agent is not delivered until these are fixed:</b>
      <ul className="lib-diffs">{errors.map(e => <li key={e}>{e}</li>)}</ul>
    </div></div>}
    <div className="lib-actions">
      <button className="btn sm" disabled={!read.data || busy} title={read.err || undefined} onClick={e => { mark(e.currentTarget); setSaved(null); setEditing('AGENT.md'); }} data-testid="lib-agent-edit"><FilePen size={13} /> Edit AGENT.md</button>
      <button className="btn sm" disabled={!read.data || busy} title={read.err || undefined} onClick={e => { mark(e.currentTarget); setSaved(null); setEditing('longhall.json'); }} data-testid="lib-agent-edit-meta"><FilePen size={13} /> Edit longhall.json</button>
      {saved && <span className="lib-done" data-testid="lib-edit-saved"><Check size={14} /> {saved}</span>}
    </div>
    {read.err && <div className="warn"><AlertTriangle size={16} /><div>The agent was not read: {read.err}</div></div>}
    {editing && read.data && <AgentEditor ed={ed} read={read.data} initial={editing} onClose={() => setEditing(false)} onSaved={t => { setEditing(false); setSaved(t); read.reload(); }} />}
    <Block title="HOW EACH TOOL SEES IT" testid="lib-agent-rendered"><Rendered ed={ed} read={read.data} loading={read.loading} /></Block>
    <UseBindingsLine ed={ed} />
    <Block title="WHERE IT GOES"><WhereGrid ed={ed} section={sec.id} kind="agent" name={a.name} ids={a.bindings} /></Block>
    <RepoPlaces ed={ed} section={sec.id} name={a.name} kind="agent" />
    <Block title="TOOLS"><ToolSwitches ed={ed} section={sec.id} name={a.name} ids={a.bindings} allowed={allowed} kind="agent" /></Block>
    <Block title="COPIES IN PROJECT FOLDERS"><Copies ed={ed} s={a} sec={sec} kind="agent" /></Block>
  </>;
}

/** One line per tool: the file it gets (opens to show the text), or the reason it gets none. */
function Rendered({ ed, read, loading }: { ed: Editor; read: AgentRead | null; loading: boolean }) {
  if (!read) return loading ? <span className="faint"><span className="spinner" /> Rendering…</span> : <p className="faint lib-empty">Not read.</p>;
  const rows = renderedRows(read, ed.lib.tools);
  return <ul className="lib-copies lib-agent-tools" data-testid="lib-agent-tools">{rows.map(r => <li key={r.tool} data-testid={`lib-agent-tool-${r.tool}`}>
    {r.error
      ? <div><b>{r.label}</b> <span className="lib-chip sm bad">not delivered</span><div className="faint" data-testid="lib-agent-tool-error">{r.error}</div></div>
      : <details className="lib-file">
        <summary>{r.label} <span className="faint mono" title={r.where || undefined}>{r.file}</span>{r.where && <span className="faint"> to {r.where}</span>}</summary>
        <pre className="pre" data-testid="lib-agent-tool-text">{r.content}</pre>
      </details>}
  </li>)}</ul>;
}

/**
 * The agent editor: AGENT.md and longhall.json (a new longhall.json is created when it gets text). Save posts AGENT.md
 * and a changed longhall.json with the read's hash; a 409 STALE keeps the edits and makes the stored version the base.
 */
function AgentEditor({ ed, read, initial, onClose, onSaved }: { ed: Editor; read: AgentRead; initial: string; onClose: () => void; onSaved: (text: string) => void }) {
  const [base, setBase] = useState<AgentRead>(read);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const files = agentEditorFiles(base);
  const [cur, setCur] = useState<string>(files.some(f => f.path === initial) ? initial : 'AGENT.md');
  const closing = useRef(false);
  const changed = agentChangedPaths(base, drafts);
  const file = files.find(f => f.path === cur)!;
  const text = cur in drafts ? drafts[cur] : file.text;
  const metaErr = 'longhall.json' in drafts ? agentMetaError(drafts['longhall.json']) : null;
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
    const box: { stale: AgentRead | null } = { stale: null };
    const r = await ed.write('agent-editor', async () => {
      try { return await api<any>('/api/armory/library/agent', { body: agentSaveBody(base, drafts) }); }
      catch (e) { if (isStale(e) && (e as ApiError).data?.current) box.stale = (e as ApiError).data.current; throw e; }
    });
    if (box.stale) { setBase(box.stale); ed.say('agent-editor', { text: 'Changed elsewhere, reloaded: your edits are kept. Check them against the version stored now and save again.', tone: 'info' }); return; }
    if (!r) return;
    onSaved(r.changed === false ? 'Nothing changed.' : `Saved ${base.section}/${base.name}${r.commit?.committed ? `, committed ${r.commit.head}` : ''}. The machines get it on deploy.`);
  };
  return (
    <Modal size="xl" cls="lib-editor-modal" testid="lib-editor-modal" onClose={close} title={<span className="lib-ed-title"><FileText size={15} /> Edit the agent <span className="mono">{base.name}</span></span>}
      footer={<>
        <span className="faint grow lib-ed-state" data-testid="lib-editor-state">{changed.length ? `Changed: ${changed.join(', ')}` : 'No changes'}</span>
        <button className="btn" onClick={close} data-testid="lib-editor-cancel">Cancel</button>
        <button className="btn primary" disabled={!changed.length || !!metaErr || !!ed.busy} onClick={save} data-testid="lib-editor-save">{ed.busy === 'agent-editor' && <span className="spinner" />} Save</button>
      </>}>
      <div className="lib-editor" data-testid="lib-editor">
        <ul className="lib-ed-files" aria-label="Files of the agent">
          {files.map(f => <li key={f.path}>
            <button type="button" className={cls('lib-ed-file', cur === f.path && 'cur')} aria-current={cur === f.path ? 'true' : undefined} onClick={() => setCur(f.path)} data-testid={`lib-editor-file-${f.path}`}>
              <span className="mono">{f.path}{changed.includes(f.path) ? ' *' : ''}</span><span className="faint">{f.exists ? '' : 'not created yet'}</span>
            </button>
          </li>)}
        </ul>
        <div className="lib-ed-main">
          <p className="faint" data-testid="lib-editor-note">{file.why}</p>
          <textarea className="input mono lib-ed-text" aria-label={`Text of ${cur}`} value={text} spellCheck={false} autoFocus
            placeholder={cur === 'longhall.json' ? '{\n  "codex": { "model": "gpt-5-codex" },\n  "antigravity": { "model": "inherit" }\n}' : undefined}
            onChange={e => { const v = e.target.value; setDrafts(d => ({ ...d, [cur]: v })); }} data-testid="lib-editor-text" />
          {metaErr && <div className="warn" data-testid="lib-editor-meta-error"><div>{metaErr}</div></div>}
          {base.metaError && <div className="warn"><div>longhall.json: {base.metaError}</div></div>}
          <MsgLine ed={ed} k="agent-editor" />
        </div>
      </div>
    </Modal>
  );
}
