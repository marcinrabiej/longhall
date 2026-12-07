// Inventory (read-only) of one node and the differences between nodes.
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Lock } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../store';
import { homeShort } from '../../util';
import { useApi, Loading, Overview, ErrBox, RefreshBtn, Seg } from './common';
import { confirmDialog } from '../Dialog';

function Fold({ title, children, open: open0 = false, testid }: { title: React.ReactNode; children: React.ReactNode; open?: boolean; testid?: string }) {
  const [open, setOpen] = useState(open0);
  return (
    <div className="inv-fold" data-testid={testid}>
      <button className="inv-fold-head" onClick={() => setOpen(!open)}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {title}</button>
      {open && <div className="inv-fold-body">{children}</div>}
    </div>
  );
}

const SCOPES = ['global', 'project', 'plugin', 'role', 'claude.ai'];

export async function adoptSkill(node: string, skill: string, armories: { name: string; kind: string | null }[], after?: () => void, tool: string = 'claude') {
  const personal = armories.filter(a => a.kind === 'personal');
  if (!personal.length) { toast('Register a personal armory first (Armory > Armories)', 'error'); return; }
  const dir = tool === 'claude' ? '~/.claude/skills' : tool === 'codex' ? '~/.codex/skills' : tool === 'antigravity' ? '~/.gemini/config/skills' : `${tool} skills`;
  const c = await confirmDialog({ title: `Adopt ${tool === 'claude' ? '' : `${tool} `}skill ${skill} into the armory?`, body: <>The files of <code>{dir}/{skill}</code> on {node} are copied into the armory (<code>skills/{skill}/</code>). Nothing changes on the node; the skill is delivered to {node} (with bindings.json: a binding in Armory &gt; Library, else the shared list of {node}) and reaches the machine on the next deploy (add <code>skills/{skill}/longhall.json</code> to exclude a tool).</>, confirmLabel: 'Adopt', input: { placeholder: 'armory name', initial: personal[0].name } });
  if (!c.ok) return;
  try {
    const r = await api('/api/armory/skills/adopt', { body: tool !== 'claude' ? { node, skill, armory: c.value || personal[0].name, tool } : { node, skill, armory: c.value || personal[0].name } });
    // 0.23.0: with bindings.json the hub writes a binding (r.binding) and says when it could not (r.notes)
    const extra = [r.binding?.summary, ...(r.notes || [])].filter(Boolean).join('. ');
    toast(`Adopted ${skill} (${r.files} files)${r.commit?.committed ? `, committed ${r.commit.head}` : ''}${extra ? `. ${extra}` : ''}`, r.notes?.length ? 'info' : 'ok', extra ? 9000 : undefined);
    after?.();
  } catch (e: any) { toast(e.message, 'error', 9000); }
}

export function InventoryTab({ ov }: { ov: Overview | null }) {
  const nodes = ov?.nodes || [];
  const [node, setNode] = useState<string>('');
  useEffect(() => { if (!node && nodes.length) setNode((nodes.find(n => n.available) || nodes[0]).name); }, [nodes.length]);
  const inv = useApi<any>(node ? `/api/inventory?node=${encodeURIComponent(node)}` : null, [node]);
  const d = inv.data?.nodes?.[node];
  return (
    <div data-testid="armory-inventory">
      <div className="row" style={{ marginBottom: 12 }}>
        <Seg value={node} options={nodes.map(n => ({ v: n.name, label: n.name, title: n.available ? '' : n.reason || '' }))} onChange={setNode} testid="inventory-node" />
        <span className="grow" />
        <span className="faint" style={{ fontSize: 12 }}><Lock size={12} style={{ verticalAlign: -2 }} /> read-only, secrets redacted</span>
        <RefreshBtn loading={inv.loading} onClick={() => inv.reload(true)} />
      </div>
      <ErrBox err={inv.err} />
      {d?.error && <ErrBox err={d.error} />}
      {inv.loading && !d && <div className="row muted"><span className="spinner" /> reading the node…</div>}
      {d && !d.error && <InventoryView inv={d} armories={ov?.armories || []} onAdopted={() => inv.reload(true)} />}
    </div>
  );
}

function InventoryView({ inv, armories, onAdopted }: { inv: any; armories: any[]; onAdopted: () => void }) {
  const cm = inv.claudeMd;
  const hs = (p: string | null) => (p ? p.replace(inv.home, '~') : '');
  return (
    <div className="inv" data-node={inv.node}>
      <h2>User instructions</h2>
      <div className="box" data-testid="inv-claudemd">
        <div className="row"><b className="mono">{hs(cm.path)}</b>{!cm.exists && <span className="badge">missing</span>}{cm.managed && <span className="badge idle">managed{cm.managed.drift ? ` - drift: ${cm.managed.drift}` : ''}</span>}<span className="grow" />{inv.cached && <span className="faint" style={{ fontSize: 12 }}>cached</span>}</div>
        {cm.imports.length > 0 && <div style={{ marginTop: 6 }}>{cm.imports.map((i: any) => <ImportRow key={i.ref} i={i} hs={hs} depth={0} />)}</div>}
        {cm.exists && <Fold title="File content" testid="inv-claudemd-raw"><pre className="pre">{cm.content}</pre></Fold>}
        {cm.exists && cm.imports.length > 0 && <Fold title="Effective content (with @imports resolved)" testid="inv-claudemd-effective"><pre className="pre">{cm.effective}</pre></Fold>}
        {!inv.codex && inv.codexAgentsMd && <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>Codex AGENTS.md: {inv.codexAgentsMd.exists ? <span className="mono">{hs(inv.codexAgentsMd.path)}</span> : 'none'} ({inv.codexAgentsMd.note})</div>}
      </div>

      <h2>Skills <span className="faint" style={{ fontWeight: 400, fontSize: 12.5 }}>{inv.skills.length}</span></h2>
      <div className="box" data-testid="inv-skills">
        <table className="t"><thead><tr><th>scope</th><th>name</th><th>where</th><th>description</th><th>hash</th><th></th></tr></thead>
          <tbody>{SCOPES.flatMap(sc => inv.skills.filter((s: any) => s.scope === sc)).map((s: any, i: number) => (
            <tr key={i} data-testid="inv-skill-row" data-scope={s.scope} data-skill={s.name}>
              <td><span className="badge">{s.scope}</span></td>
              <td className="mono">{s.name}</td>
              <td className="ellip" title={s.path || ''}>{s.project ? homeShort(s.project) : s.plugin || (s.scope === 'global' ? '~/.claude/skills' : '')}</td>
              <td className="ellip" title={s.description || ''}>{s.description || ''}</td>
              <td className="mono faint">{s.hash ? s.hash.slice(0, 8) : ''}</td>
              <td className="nowrap">{s.scope === 'global' && (s.managed ? <span className="badge idle">managed</span> : <button className="btn sm" data-testid="adopt-skill" onClick={() => adoptSkill(inv.node, s.name, armories, onAdopted)}>Adopt into armory</button>)}</td>
            </tr>))}</tbody>
        </table>
        <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>{inv.claudeAi.note}</div>
      </div>

      {inv.codex && <CodexInventory inv={inv} hs={hs} armories={armories} onAdopted={onAdopted} />}

      {inv.tools && <ToolsInventory inv={inv} hs={hs} armories={armories} onAdopted={onAdopted} />}

      <h2>MCP servers <span className="faint" style={{ fontWeight: 400, fontSize: 12.5 }}>{inv.mcp.length}</span></h2>
      <div className="box" data-testid="inv-mcp">
        {inv.mcp.length ? <table className="t"><thead><tr><th>scope</th><th>name</th><th>project</th><th>type</th><th>command / URL</th><th>env keys</th></tr></thead>
          <tbody>{inv.mcp.map((m: any, i: number) => <tr key={i} data-testid="inv-mcp-row"><td><span className="badge">{m.scope}</span></td><td className="mono">{m.name}</td><td>{m.project ? homeShort(m.project) : ''}</td><td>{m.type}</td><td className="mono ellip" title={[m.command, ...(m.args || [])].join(' ') || m.url}>{m.url || [m.command, ...(m.args || [])].filter(Boolean).join(' ')}</td><td className="mono faint">{[...m.envKeys, ...m.headerKeys.map((h: string) => `header:${h}`)].join(', ')}</td></tr>)}</tbody></table> : <div className="faint">No MCP servers.</div>}
      </div>

      <h2>Settings files</h2>
      <div className="box" data-testid="inv-settings">
        {inv.settings.filter((s: any) => s.exists).map((s: any, i: number) => (
          <Fold key={i} title={<><span className="badge">{s.scope}</span> <span className="mono">{hs(s.path)}</span>{s.error && <span className="err"> {s.error}</span>}</>}><pre className="pre">{JSON.stringify(s.data, null, 2)}</pre></Fold>
        ))}
      </div>

      <h2>Permission rules <span className="faint" style={{ fontWeight: 400, fontSize: 12.5 }}>{inv.permissions.length}</span></h2>
      <div className="box" data-testid="inv-permissions">
        <table className="t"><thead><tr><th>kind</th><th>rule</th><th>scope</th><th>project</th></tr></thead>
          <tbody>{inv.permissions.slice(0, 400).map((p: any, i: number) => <tr key={i}><td><span className={p.kind === 'deny' ? 'badge permission' : 'badge'}>{p.kind}</span></td><td className="mono" style={{ overflowWrap: 'anywhere' }}>{p.rule}</td><td>{p.scope}</td><td>{p.project ? homeShort(p.project) : ''}</td></tr>)}</tbody></table>
        {inv.permissions.length > 400 && <div className="faint">… {inv.permissions.length - 400} more (see Learned approvals)</div>}
      </div>
      <div className="faint" style={{ fontSize: 12, marginTop: 10 }}>Read in {inv.tookMs} ms at {inv.at}; {inv.projects.length} known projects. {inv.managed.enrolled ? `Enrolled since ${inv.managed.enrolledAt}.` : 'Not enrolled: Longhall writes nothing on this node.'}</div>
    </div>
  );
}

function ImportRow({ i, hs, depth }: { i: any; hs: (p: string) => string; depth: number }) {
  return <>
    <div className="mono" style={{ fontSize: 12, paddingLeft: depth * 16 }} data-testid="inv-import">@{i.ref} {i.exists ? <span className="faint">→ {hs(i.path)}{i.symlink ? ` (symlink to ${hs(i.symlink)})` : ''}</span> : <span className="err">missing</span>}{i.error ? <span className="err"> {i.error}</span> : null}</div>
    {(i.imports || []).map((x: any) => <ImportRow key={x.ref} i={x} hs={hs} depth={depth + 1} />)}
  </>;
}

export function DifferencesTab() {
  const d = useApi<any>('/api/inventory/diff');
  const [all, setAll] = useState(false);
  const rows = (d.data?.rows || []).filter((r: any) => all || r.status !== 'same');
  const nodes: string[] = d.data?.nodes || [];
  return (
    <div data-testid="armory-differences">
      <div className="row" style={{ marginBottom: 12 }}>
        <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> <span>show identical too</span></label>
        <span className="grow" />
        <RefreshBtn loading={d.loading} onClick={() => d.reload(true)} />
      </div>
      <ErrBox err={d.err} />
      {d.loading && !d.data && <Loading />}
      {(d.data?.unavailable || []).map((u: any) => <div key={u.node} className="info-box">{u.node}: {u.error}</div>)}
      {d.data && <div className="box"><table className="t">
        <thead><tr><th>what</th><th>name</th>{nodes.map(n => <th key={n}>{n}</th>)}<th>status</th></tr></thead>
        <tbody>{rows.map((r: any, i: number) => <tr key={i} data-testid="diff-row" data-status={r.status} data-category={r.category} data-name={r.name}>
          <td>{r.category}</td><td className="mono" style={{ overflowWrap: 'anywhere' }}>{r.name}</td>
          {nodes.map(n => <td key={n} className="mono faint">{r.values[n] === null ? <span className="err">missing</span> : r.values[n]}</td>)}
          <td><span className={r.status === 'same' ? 'badge idle' : r.status === 'missing' ? 'badge permission' : 'badge working'}>{r.status}</span></td>
        </tr>)}
          {!rows.length && <tr><td colSpan={nodes.length + 3} className="muted">No differences.</td></tr>}</tbody>
      </table></div>}
    </div>
  );
}

/** Codex section of a node's inventory (0.11.0): ~/.codex/AGENTS.md, skills, config.toml (redacted), rules files. */
function CodexInventory({ inv, hs, armories, onAdopted }: { inv: any; hs: (p: string | null) => string; armories: any[]; onAdopted: () => void }) {
  const cx = inv.codex;
  const am = inv.codexAgentsMd;
  const skills: any[] = cx.skills || [];
  const authPresent = cx.authFile === true || !!(cx.authFile && typeof cx.authFile === 'object' && cx.authFile.exists);
  return <>
    <h2>Codex <span className="faint" style={{ fontWeight: 400, fontSize: 12.5 }}>{cx.exists ? hs(cx.home) : 'not set up'}</span></h2>
    <div className="box" data-testid="inv-codex">
      <div className="row" style={{ gap: 6 }}>
        <b className="mono">{hs(cx.home) || '~/.codex'}</b>
        {!cx.exists && <span className="badge">missing</span>}
        {cx.enrolled ? <span className="badge idle" title={cx.enrolledAt ? `since ${cx.enrolledAt}` : ''}>Codex enrolled</span> : <span className="badge" title="inventory only - nothing is written to ~/.codex until Codex is enrolled">Codex not enrolled</span>}
        {cx.sessions != null && cx.sessions !== false && <span className="faint" style={{ fontSize: 12 }}>{typeof cx.sessions === 'number' ? `${cx.sessions} rollouts` : 'thread store present'}</span>}
        {authPresent && <span className="faint" style={{ fontSize: 12 }} data-testid="inv-codex-auth">auth.json: present</span>}
      </div>
      {am && <div style={{ marginTop: 8 }} data-testid="inv-codex-agentsmd">
        <div className="row" style={{ gap: 6 }}><span className="box-t" style={{ margin: 0 }}>AGENTS.md</span><span className="mono" style={{ fontSize: 12 }}>{hs(am.path)}</span>{!am.exists && <span className="badge">missing</span>}{am.managed && <span className="badge idle">managed{am.managed.drift ? ` - drift: ${am.managed.drift}` : ''}</span>}{am.hash && <span className="mono faint" style={{ fontSize: 11.5 }}>{String(am.hash).slice(0, 8)}</span>}</div>
        {am.exists && am.content != null && <Fold title="File content" testid="inv-codex-agentsmd-raw"><pre className="pre">{am.content}</pre></Fold>}
        {am.note && <div className="faint" style={{ fontSize: 12 }}>{am.note}</div>}
      </div>}
      <div style={{ marginTop: 10 }}>
        <span className="box-t">Skills <span className="faint" style={{ fontWeight: 400 }}>{skills.length}</span></span>
        {skills.length ? <table className="t" data-testid="inv-codex-skills"><thead><tr><th>name</th><th>description</th><th>hash</th><th></th></tr></thead>
          <tbody>{skills.map((s: any) => (
            <tr key={s.name} data-testid="inv-codex-skill-row" data-skill={s.name}>
              <td className="mono" title={s.path || ''}>{s.name}</td>
              <td className="ellip" title={s.description || ''}>{s.description || ''}</td>
              <td className="mono faint">{s.hash ? String(s.hash).slice(0, 8) : ''}</td>
              <td className="nowrap">
                {s.builtin ? <span className="badge" title="ships with Codex">built-in</span> : s.managed ? <span className="badge idle">managed</span> : <span className="badge">unmanaged</span>}
                {!s.builtin && !s.managed && s.adoptable && <button className="btn sm" style={{ marginLeft: 6 }} data-testid="adopt-codex-skill" onClick={() => adoptSkill(inv.node, s.name, armories, onAdopted, 'codex')}>Adopt into armory</button>}
              </td>
            </tr>))}</tbody></table> : <div className="faint" style={{ fontSize: 12.5 }}>No Codex skills.</div>}
      </div>
      {cx.config && <div style={{ marginTop: 10 }} data-testid="inv-codex-config">
        <div className="row" style={{ gap: 6 }}><span className="box-t" style={{ margin: 0 }}>config.toml</span><span className="mono" style={{ fontSize: 12 }}>{hs(cx.config.path)}</span>{!cx.config.exists && <span className="badge">missing</span>}{cx.config.exists && <span className="faint" style={{ fontSize: 12 }}>{Array.isArray(cx.config.sections) ? cx.config.sections.length : cx.config.sections ?? 0} sections, {Array.isArray(cx.config.keys) ? cx.config.keys.length : cx.config.keys ?? 0} keys</span>}</div>
        {cx.config.exists && cx.config.redacted != null && <Fold title="Content (secrets redacted)" testid="inv-codex-config-raw"><pre className="pre mono">{cx.config.redacted}</pre></Fold>}
      </div>}
      {Array.isArray(cx.rules) && cx.rules.length > 0 && <div style={{ marginTop: 10 }} data-testid="inv-codex-rules">
        <span className="box-t">Rules files</span>
        {cx.rules.map((r: any) => <div key={r.path} className="mono" style={{ fontSize: 12 }}>{hs(r.path)} <span className="faint">({r.lines} lines)</span></div>)}
      </div>}
      {cx.note && <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>{cx.note}</div>}
    </div>
  </>;
}

/** Every tool through its adapter (0.12.0): rules file, skills, user-scope MCP servers (redacted, with sameAs), project MCP configs (read-only), the node's secret store (names only). */
function ToolsInventory({ inv, hs, armories, onAdopted }: { inv: any; hs: (p: string | null) => string; armories: any[]; onAdopted: () => void }) {
  const tools = Object.values<any>(inv.tools);
  return <>
    <h2>Tools <span className="faint" style={{ fontWeight: 400, fontSize: 12.5 }}>one canon, per tool</span></h2>
    <div className="box" data-testid="inv-tools">
      <table className="t"><thead><tr><th>tool</th><th>detected</th><th>rules file</th><th>skills</th><th>MCP config</th><th>MCP servers</th></tr></thead>
        <tbody>{tools.map(t => (
          <tr key={t.id} data-testid="inv-tool-row" data-tool={t.id}>
            <td><b>{t.label}</b> {t.enrolled ? <span className="badge idle" title={t.enrolledAt || ''}>enrolled</span> : <span className="badge">not enrolled</span>}</td>
            <td className="faint" style={{ fontSize: 12 }}>{t.detected?.installed ? 'yes' : 'no'}{t.detected?.detail ? ` (${hs(t.detected.detail)})` : ''}</td>
            <td className="mono" style={{ fontSize: 12 }}>{hs(t.rules.path)}{!t.rules.exists && <span className="faint"> missing</span>}{t.rules.managed && <span className="badge idle" style={{ marginLeft: 4 }}>managed{t.rules.managed.drift ? ` - drift: ${t.rules.managed.drift}` : ''}</span>}</td>
            <td className="faint" style={{ fontSize: 12 }}>{t.skills.filter((s: any) => !s.builtin).length} in <span className="mono">{hs(t.skillsDir)}</span>{t.skills.some((s: any) => s.builtin) ? `, ${t.skills.filter((s: any) => s.builtin).length} built-in` : ''}</td>
            <td className="mono" style={{ fontSize: 12 }}>{hs(t.mcp.path)}{!t.mcp.exists && <span className="faint"> missing</span>}{!t.mcp.ok && <span className="err"> {t.mcp.error}</span>}</td>
            <td>{t.mcp.servers.length}</td>
          </tr>))}</tbody></table>
      {tools.filter(t => t.id !== 'claude' && t.id !== 'codex').map(t => (
        <div key={t.id} style={{ marginTop: 10 }} data-testid="inv-tool" data-tool={t.id}>
          <span className="box-t">{t.label} skills</span>
          {t.skills.length ? <table className="t"><tbody>{t.skills.map((s: any) => <tr key={s.name} data-testid="inv-tool-skill-row" data-tool={t.id} data-skill={s.name}><td className="mono">{s.name}</td><td className="ellip" title={s.description || ''}>{s.description || ''}</td><td className="nowrap">{s.builtin ? <span className="badge">built-in</span> : s.managed ? <span className="badge idle">managed</span> : <button className="btn sm" data-testid="adopt-tool-skill" onClick={() => adoptSkill(inv.node, s.name, armories, onAdopted, t.id)}>Adopt into armory</button>}</td></tr>)}</tbody></table> : <div className="faint" style={{ fontSize: 12.5 }}>No skills in {hs(t.skillsDir)}.</div>}
          {t.extra?.builtinSkills?.names?.length > 0 && <div className="faint" style={{ fontSize: 12 }}>Built-in (never touched): {t.extra.builtinSkills.names.join(', ')} in <span className="mono">{hs(t.extra.builtinSkills.path)}</span></div>}
          {t.extra?.legacySkills?.names?.length > 0 && <div className="faint" style={{ fontSize: 12 }}>Legacy IDE skills (read-only): {t.extra.legacySkills.names.join(', ')}</div>}
          {t.extra?.legacyMcp?.exists && <div className="faint" style={{ fontSize: 12 }}>Legacy IDE MCP path <span className="mono">{hs(t.extra.legacyMcp.path)}</span>: {t.extra.legacyMcp.symlink ? `symlink to ${hs(t.extra.legacyMcp.symlink)}` : `a separate file (${(t.extra.legacyMcp.servers || []).join(', ')}) - not managed`}</div>}
          {t.extra?.note && <div className="faint" style={{ fontSize: 12 }}>{t.extra.note}</div>}
        </div>))}
      {tools.map(t => t.mcp.servers.length > 0 && (
        <Fold key={`mcp-${t.id}`} title={<>{t.label} MCP servers <span className="faint">({t.mcp.servers.length})</span></>} testid={`inv-tool-mcp-${t.id}`}>
          <table className="t"><thead><tr><th>name</th><th>type</th><th>command / URL</th><th>env / headers</th><th>other tools</th><th></th></tr></thead>
            <tbody>{t.mcp.servers.map((m: any) => <tr key={m.name} data-testid="inv-tool-mcp-row" data-tool={t.id} data-server={m.name}><td className="mono">{m.name}</td><td>{m.type}</td><td className="mono ellip" title={m.url || [m.command, ...(m.args || [])].join(' ')}>{m.url || [m.command, ...(m.args || [])].filter(Boolean).join(' ')}</td><td className="mono faint">{[...m.envKeys, ...m.headerKeys.map((h: string) => `header:${h}`)].join(', ')}</td>
              <td>{Object.entries<boolean>(m.sameAs || {}).map(([o, same]) => <span key={o} className={same ? 'badge idle' : 'badge working'} style={{ marginRight: 3 }}>{o} {same ? '=' : '≠'}</span>)}</td>
              <td>{m.managed ? <span className="badge idle">managed</span> : <a href="#/armory/mcp" className="faint" style={{ fontSize: 12 }}>adopt in MCP</a>}</td></tr>)}</tbody></table>
        </Fold>))}
      {tools.some(t => t.projectMcp?.length) && <Fold title="Project-scoped MCP configs (read-only, not managed)" testid="inv-project-mcp">
        {tools.flatMap(t => (t.projectMcp || []).map((p: any) => <div key={`${t.id}:${p.path}`} className="mono" style={{ fontSize: 12 }}>{t.label}: {hs(p.path)} - {p.servers.map((s: any) => s.name).join(', ') || 'none'}{p.error ? <span className="err"> {p.error}</span> : null}</div>))}
      </Fold>}
      {inv.secrets && <div className="faint" style={{ fontSize: 12, marginTop: 8 }} data-testid="inv-secrets">Secret store <span className="mono">{hs(inv.secrets.path)}</span>: {inv.secrets.exists ? (inv.secrets.ok ? `${inv.secrets.names.length} name(s): ${inv.secrets.names.join(', ') || 'none'}` : inv.secrets.error) : 'not created yet'}. {inv.secrets.note}</div>}
    </div>
  </>;
}
