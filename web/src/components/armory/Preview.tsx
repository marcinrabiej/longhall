// Preview of what a deploy would change on one node (read-only), with Enroll / Deploy actions.
import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../store';
import { Diff } from '../Diff';
import { confirmDialog } from '../Dialog';
import { useApi, ErrBox, RefreshBtn, ActionBadge, ArmoryNode, DEFAULT_TOOLS, type Loaded, type ToolInfo } from './common';
import { armoryItemLabel } from '../../codex';

export async function enrollNode(n: ArmoryNode, after: () => void) {
  const c = await confirmDialog({
    title: `Enroll ${n.name} in armory management?`, warn: true, confirmLabel: 'Enroll',
    body: <>After enrolling, a deploy may write <code>~/.claude/CLAUDE.md</code>, the armory's skills in <code>~/.claude/skills</code>, Longhall's keys in <code>~/.claude/settings.json</code> and team settings in mapped projects on {n.name} (always with a backup copy). Nothing is written by enrolling itself.</>,
    requireCheck: `I want Longhall to manage the Claude Code setup of ${n.name}`,
  });
  if (!c.ok) return;
  try { await api(`/api/armory/nodes/${encodeURIComponent(n.name)}/enroll`, { body: { confirm: true } }); toast(`${n.name} enrolled`, 'ok'); after(); }
  catch (e: any) { toast(e.message, 'error', 9000); }
}

/** Enroll one more tool target of a node (Codex 0.11.0, any tool 0.12.0): later deploys may write that tool's files. */
export async function enrollTool(n: ArmoryNode, t: ToolInfo, after: () => void) {
  const c = await confirmDialog({
    title: `Enroll ${t.label} on ${n.name} in armory management?`, warn: true, confirmLabel: `Enroll ${t.label}`,
    body: <>After enrolling, a deploy may write {t.enrollNote} on {n.name} (always with a backup copy). Nothing is written by enrolling itself.</>,
    requireCheck: `I want Longhall to manage the ${t.label} setup of ${n.name}`,
  });
  if (!c.ok) return;
  try { await api(`/api/armory/nodes/${encodeURIComponent(n.name)}/enroll`, { body: { confirm: true, tool: t.id } }); toast(`${t.label} on ${n.name} enrolled`, 'ok'); after(); }
  catch (e: any) { toast(e.message, 'error', 9000); }
}

export async function unenrollTool(n: ArmoryNode, t: ToolInfo, after: () => void) {
  const c = await confirmDialog({ title: `Stop managing ${t.label} on ${n.name}?`, confirmLabel: `Unenroll ${t.label}`, body: <>Longhall stops writing the {t.label} setup of {n.name}. Files it already wrote stay on the node as they are.</> });
  if (!c.ok) return;
  try { await api(`/api/armory/nodes/${encodeURIComponent(n.name)}/unenroll`, { body: { tool: t.id } }); toast(`${t.label} on ${n.name} unenrolled`, 'ok'); after(); }
  catch (e: any) { toast(e.message, 'error', 9000); }
}

export async function deployNodes(nodes: string[], after: (r: any) => void, opts: { takeOver?: boolean } = {}) {
  const c = await confirmDialog({ title: `Deploy to ${nodes.join(', ')}?`, danger: false, confirmLabel: 'Deploy', body: <>Writes the changes shown in the preview. Every file is backed up first (<code>~/.local/state/longhall/armory/backups/</code> on the node). Items changed on the node since the last deploy (drift) are skipped.</>, optionCheck: 'Also take over user values in the way (conflicts)' });
  if (!c.ok) return;
  try {
    const r = await api('/api/armory/deploy', { body: { nodes, confirm: true, takeOver: c.option || !!opts.takeOver } });
    for (const x of r.results) toast(x.ok ? `${x.node}: ${x.applied} change(s) deployed` : `${x.node}: ${x.error}`, x.ok ? 'ok' : 'error', 9000);
    after(r);
  } catch (e: any) { toast(e.message, 'error', 9000); }
}

export function ChangeView({ c }: { c: any }) {
  const [open, setOpen] = useState(/Md$/.test(c.kind) || c.kind === 'settings' || c.kind === 'project' || c.kind === 'mcp');
  const has = c.diff || (c.files && c.files.some((f: any) => f.action !== 'none'));
  return (
    <div className="chg" data-testid="preview-change" data-item={c.item} data-action={c.action} data-kind={c.kind} data-tool={c.tool || 'claude'}>
      <div className="row chg-head" onClick={() => has && setOpen(!open)} style={{ cursor: has ? 'pointer' : 'default' }}>
        <ActionBadge a={c.action} />
        <b className="mono" style={{ fontSize: 12.5 }} title={c.item}>{armoryItemLabel(c.item)}</b>
        <span className="mono faint" style={{ fontSize: 12 }}>{c.path}</span>
        {c.team && <span className="chip">team {c.team}</span>}
        {c.stats && <span className="faint" style={{ fontSize: 12 }}>+{c.stats.added} -{c.stats.removed}</span>}
      </div>
      {(c.conflicts || []).map((x: any, i: number) => <div key={i} className="warn" style={{ margin: '4px 0' }}><AlertTriangle size={14} /><div>conflict: {typeof x === 'string' ? x : `${x.path}: ${x.reason}`}</div></div>)}
      {(c.drift || []).map((x: any, i: number) => <div key={i} className="warn" style={{ margin: '4px 0' }} data-testid="preview-drift"><AlertTriangle size={14} /><div>drift: {typeof x === 'string' ? x : `${x.path} ${x.kind} on the node`}</div></div>)}
      {(c.notes || []).map((x: string, i: number) => <div key={i} className="faint" style={{ fontSize: 12 }}>{x}</div>)}
      {open && c.before !== undefined && c.after !== undefined && (c.before !== null || c.after !== null) && c.action !== 'none' && <Diff oldText={c.before || ''} newText={c.after || ''} moves />}
      {open && c.files && <div style={{ marginTop: 4 }}>{c.files.filter((f: any) => f.action !== 'none').map((f: any) => <div key={f.path} className="mono" style={{ fontSize: 12 }}><ActionBadge a={f.action} /> {f.path}</div>)}</div>}
    </div>
  );
}

/** The node-level notes of a preview, folded (explanations, not changes); errors stay visible above them. */
export function PreviewNotes({ notes }: { notes?: string[] }) {
  if (!notes?.length) return null;
  return (
    <details data-testid="preview-notes" style={{ margin: '4px 0 6px' }}>
      <summary className="faint" style={{ fontSize: 12.5, cursor: 'pointer' }}>{notes.length} note{notes.length === 1 ? '' : 's'}</summary>
      {notes.map((e, i) => <div key={i} className="faint" style={{ fontSize: 12 }}>{e}</div>)}
    </details>
  );
}

export function NodePreview({ node, n, onChanged, filter, tool = 'claude', tools = DEFAULT_TOOLS, loaded }: { node: string; n: ArmoryNode | undefined; onChanged: () => void; filter?: (c: any) => boolean; tool?: string; tools?: ToolInfo[]; loaded?: Loaded<any> }) {
  // 0.17.0: Armory > Rules passes the preview it already loaded (one request per node)
  const own = useApi<any>(loaded ? null : `/api/armory/nodes/${encodeURIComponent(node)}/preview`, [node]);
  const p = loaded || own;
  const [showAll, setShowAll] = useState(false);
  const d = p.data;
  const other = tool !== 'claude';
  const changes = (d?.changes || []).filter((c: any) => (other ? c.tool === tool : true) && (!filter || filter(c)));
  const t = tools.find(x => x.id === tool) || { ...DEFAULT_TOOLS[1], id: tool, label: tool };
  if (other) return <ToolPreview node={node} n={n} t={t} onChanged={onChanged} p={p} changes={changes} showAll={showAll} setShowAll={setShowAll} />;
  const visible = showAll ? changes : changes.filter((c: any) => c.action !== 'none');
  return (
    <div className="box" data-testid="node-preview" data-node={node}>
      <div className="row" style={{ marginBottom: 8 }}>
        <b>Preview for {node}</b>
        {d && <span className="faint" style={{ fontSize: 12 }}>armories: {(d.armories || []).join(', ') || 'none'}</span>}
        <span className="grow" />
        <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} /> <span>unchanged too</span></label>
        <RefreshBtn loading={p.loading} onClick={() => p.reload()} />
        {n && !n.enrolled && n.available && <button className="btn sm" data-testid="enroll-node" onClick={() => enrollNode(n, () => { onChanged(); p.reload(); })}>Enroll node…</button>}
        {n?.enrolled && <button className="btn sm primary" data-testid="deploy-node" disabled={!changes.some((c: any) => !['none', 'skip'].includes(c.action))} onClick={() => deployNodes([node], () => { onChanged(); p.reload(); })}>Deploy…</button>}
      </div>
      <ErrBox err={p.err} />
      {d && !d.enrolled && <div className="info-box" data-testid="preview-not-enrolled">{node} is not enrolled: this is only a preview, a deploy writes nothing until the node is enrolled.</div>}
      {(d?.errors || []).map((e: string, i: number) => <div key={i} className="warn"><AlertTriangle size={14} /><div>{e}</div></div>)}
      <PreviewNotes notes={d?.notes} />
      {p.loading && !d && <div className="row muted"><span className="spinner" /> computing…</div>}
      {visible.map((c: any) => <ChangeView key={c.item} c={c} />)}
      {d && !visible.length && <div className="faint">Nothing would change.</div>}
      {d?.semantic && !filter?.({ kind: 'settings' }) && d.semantic.diff !== undefined && (
        <details style={{ marginTop: 8 }} data-testid="preview-semantic"><summary className="faint" style={{ fontSize: 12.5, cursor: 'pointer' }}>Semantic check: what the node loads now (with @imports) vs the armory {d.semantic.equal ? '- equivalent' : '- differs'}</summary>
          {d.semantic.diff ? <Diff oldText={d.semantic.before} newText={d.semantic.after} /> : <div className="faint">identical</div>}</details>
      )}
    </div>
  );
}

/** Preview of one non-Claude tool target (Codex, Antigravity, ...): its rules file from the layers, skills and MCP servers; enroll / unenroll the tool, deploy. */
function ToolPreview({ node, n, t, onChanged, p, changes, showAll, setShowAll }: { node: string; n: ArmoryNode | undefined; t: ToolInfo; onChanged: () => void; p: Loaded<any>; changes: any[]; showAll: boolean; setShowAll: (v: boolean) => void }) {
  const d = p.data;
  const id = t.id;
  const visible = showAll ? changes : changes.filter((c: any) => c.action !== 'none');
  const enrolled = d?.enrolledTools ? !!d.enrolledTools[id] : !!n?.tools?.[id]?.enrolled;
  const av = n?.tools?.[id];
  const sem = id === 'codex' ? (d?.semanticCodex ?? d?.semanticTools?.codex) : d?.semanticTools?.[id];
  const file = id === 'codex' ? (d?.toolFiles?.codex ?? d?.codexMd) : d?.toolFiles?.[id];
  return (
    <div className="box" data-testid="node-preview" data-node={node} data-tool={id}>
      <div className="row" style={{ marginBottom: 8 }}>
        <b>{t.label} preview for {node}</b>
        {av?.version && <span className="faint" style={{ fontSize: 12 }}>{id} {av.version}</span>}
        <span className="grow" />
        <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} /> <span>unchanged too</span></label>
        <RefreshBtn loading={p.loading} onClick={() => p.reload()} />
        {n && !enrolled && <button className="btn sm" data-testid={`enroll-${id}`} disabled={!av?.available} title={av?.available ? '' : av?.reason || `${t.label} is not available on this node`} onClick={() => enrollTool(n, t, () => { onChanged(); p.reload(); })}>Enroll {t.label}…</button>}
        {n && enrolled && <button className="btn sm" data-testid={`unenroll-${id}`} onClick={() => unenrollTool(n, t, () => { onChanged(); p.reload(); })}>Unenroll {t.label}</button>}
        {enrolled && <button className="btn sm primary" data-testid="deploy-node" disabled={!changes.some((c: any) => !['none', 'skip'].includes(c.action))} onClick={() => deployNodes([node], () => { onChanged(); p.reload(); })}>Deploy…</button>}
      </div>
      <ErrBox err={p.err} />
      {av && !av.available && <div className="warn" data-testid={`${id}-unavailable`}><AlertTriangle size={14} /><div>{av.reason || `${t.label} is not available on this node.`}</div></div>}
      {av?.available && av.installed === false && <div className="info-box">{t.label} is not installed on {node}; a deploy can still write its files for a later install.</div>}
      {d && !enrolled && <div className="info-box" data-testid={`preview-${id}-not-enrolled`}>{t.label} on {node} is not enrolled: this is only a preview, a deploy writes nothing for {t.label} until it is enrolled.</div>}
      {(d?.errors || []).map((e: string, i: number) => <div key={i} className="warn"><AlertTriangle size={14} /><div>{e}</div></div>)}
      {p.loading && !d && <div className="row muted"><span className="spinner" /> computing…</div>}
      {file?.layers?.length > 0 && <div className="faint" style={{ fontSize: 12, marginBottom: 4 }} data-testid={`${id}-md-layers`}>{t.rulesFile} from: {file.layers.map((l: any) => (typeof l === 'string' ? l : l.path || l.name || JSON.stringify(l))).join(' -> ')}</div>}
      {d && !file && <div className="faint" style={{ fontSize: 12, marginBottom: 4 }}>No {t.rulesFile} content for {node}: all layers are empty for {t.label}.</div>}
      {visible.map((c: any) => <ChangeView key={c.item} c={c} />)}
      {d && !visible.length && <div className="faint">Nothing would change for {t.label}.</div>}
      {sem && sem.error && <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>Semantic check: {sem.error}</div>}
      {sem && !sem.error && sem.diff !== undefined && (
        <details style={{ marginTop: 8 }} data-testid={`preview-semantic-${id}`}><summary className="faint" style={{ fontSize: 12.5, cursor: 'pointer' }}>Semantic check: {t.rulesFile} on the node now vs the armory {sem.equal ? '- equivalent' : '- differs'}</summary>
          {sem.diff ? <Diff oldText={sem.before || ''} newText={sem.after || ''} /> : <div className="faint">identical</div>}</details>
      )}
      {file?.content && <details style={{ marginTop: 8 }} data-testid={`${id}-md-content`}><summary className="faint" style={{ fontSize: 12.5, cursor: 'pointer' }}>Resulting {t.rulesFile}</summary><pre className="pre">{file.content}</pre></details>}
    </div>
  );
}
