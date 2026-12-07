// MCP servers (0.12.0): one canon (mcp/<name>.json, Claude .mcp.json server objects, secrets as ${secret:NAME}) for
// every tool. The tab shows the canon, the state of each server per node and tool (what a deploy would add, change or
// take over, redacted), servers a tool has that the canon does not ("adopt"), and the read-only project-scoped configs.
import { Fragment, useState } from 'react';
import { AlertTriangle, KeyRound, Lock } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../store';
import { Diff } from '../Diff';
import { confirmDialog, Modal } from '../Dialog';
import { useApi, Overview, ErrBox, RefreshBtn, ActionBadge, toolsOf, Seg } from './common';
import { deployNodes } from './Preview';
import { homeShort } from '../../util';

const STATE_LABEL = (c: any) => {
  if (!c) return { label: 'not in canon', cls: 'unknown' };
  if (c.action === 'skip' && c.mcp?.takeOver) return { label: 'conflict', cls: 'permission' };
  if (c.action === 'skip' && c.drift?.length) return { label: 'drift', cls: 'permission' };
  if (c.action === 'skip' && (c.notes || []).some((n: string) => /missing on this node/.test(n))) return { label: 'secret missing', cls: 'permission' };
  if (c.action === 'none') return { label: 'in sync', cls: 'idle' };
  return { label: c.action, cls: c.action === 'delete' || c.action === 'skip' ? 'permission' : 'working' };
};

export function McpTab({ ov }: { ov: Overview | null }) {
  const d = useApi<any>('/api/armory/mcp');
  const [adopt, setAdopt] = useState<any>(null);
  const tools = toolsOf(ov);
  const label = (t: string) => tools.find(x => x.id === t)?.label || t;
  const personal = (ov?.armories || []).filter(a => !a.error && a.kind === 'personal');
  const [armory, setArmory] = useState('');
  const target = armory || personal[0]?.name || '';
  const reload = () => d.reload(true);

  const startAdopt = async (node: string, tool: string, name: string) => {
    if (!personal.length) { toast('Register a personal armory first (Armory > Armories)', 'error'); return; }
    try {
      const r = await api(`/api/armory/mcp/adopt`, { body: { node, tool, name, armory: target } });
      setAdopt({ ...r, armory: target });
    } catch (e: any) { toast(e.message, 'error', 9000); }
  };
  const confirmAdopt = async (replace: boolean) => {
    const a = adopt;
    try {
      const r = await api(`/api/armory/mcp/adopt`, { body: { node: a.node, tool: a.tool, name: a.name, armory: a.armory, confirm: true, replace } });
      toast(`Adopted ${a.name} into ${a.armory} (${r.paths.join(', ') || 'no file changes'})${r.secrets?.length ? `; secrets kept on ${a.node}: ${r.secrets.map((x: any) => x.name).join(', ')}` : ''}`, 'ok', 9000);
      setAdopt(null); reload();
    } catch (e: any) { toast(e.message, 'error', 9000); }
  };
  const takeOver = async (node: string, tool: string, name: string) => {
    const c = await confirmDialog({ title: `Take over ${name} in ${label(tool)} on ${node}?`, danger: true, confirmLabel: 'Take over', body: <>The server configured by hand in {label(tool)} on {node} is replaced by the canon version (a backup copy of the config file is kept on the node). Removing it from the canon later leaves it in place.</> });
    if (!c.ok) return;
    try { const r = await api('/api/armory/mcp/takeover', { body: { node, tool, name, confirm: true } }); toast(r.ok ? `${name} taken over in ${label(tool)} on ${node}` : r.error, r.ok ? 'ok' : 'error', 9000); reload(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };

  const data = d.data;
  return (
    <div data-testid="armory-mcp">
      <div className="row" style={{ marginBottom: 10 }}>
        <span className="faint">One canon: <span className="mono">mcp/&lt;name&gt;.json</span> (a Claude <span className="mono">.mcp.json</span> server object) for every enrolled tool; secrets stay on each node as <span className="mono">{'${secret:NAME}'}</span>.</span>
        <span className="grow" />
        {personal.length > 1 && <><span className="faint" style={{ fontSize: 12 }}>adopt into</span><Seg value={target} options={personal.map(a => ({ v: a.name, label: a.name }))} onChange={setArmory} testid="mcp-armory" /></>}
        <span className="faint" style={{ fontSize: 12 }}><Lock size={12} style={{ verticalAlign: -2 }} /> secrets redacted</span>
        <RefreshBtn loading={d.loading} onClick={reload} />
      </div>
      <ErrBox err={d.err} />
      {d.loading && !data && <div className="row muted"><span className="spinner" /> reading the nodes…</div>}
      {data && <>
        <h2>Canon <span className="faint" style={{ fontWeight: 400, fontSize: 12.5 }}>{data.canon.length}</span></h2>
        <div className="box" data-testid="mcp-canon">
          {data.canon.length ? <table className="t"><thead><tr><th>server</th><th>armory</th><th>type</th><th>command / URL</th><th>secrets</th><th>tools</th><th>nodes</th></tr></thead>
            <tbody>{data.canon.map((c: any) => {
              const s = c.server || {};
              const sec = JSON.stringify(s).match(/\$\{secret:[A-Za-z0-9_]+\}/g) || [];
              const t = c.meta?.tools;
              return <tr key={`${c.armory}/${c.name}`} data-testid="mcp-canon-row" data-server={c.name}>
                <td className="mono">{c.name}{c.errors?.length > 0 && <span className="err" title={c.errors.join('\n')}> error</span>}</td>
                <td>{c.armory}</td>
                <td>{s.type || (s.url ? 'http' : 'stdio')}</td>
                <td className="mono ellip" title={s.url || [s.command, ...(s.args || [])].join(' ')}>{s.url || [s.command, ...(s.args || [])].filter(Boolean).join(' ')}</td>
                <td className="mono faint">{[...new Set(sec.map((x: string) => x.slice(9, -1)))].join(', ')}</td>
                <td>{t?.only ? `only ${t.only.join(', ')}` : t?.except ? `all but ${t.except.join(', ')}` : 'all'}{c.meta?.overrides ? <span className="faint" title={JSON.stringify(c.meta.overrides, null, 2)}> (+ overrides: {Object.keys(c.meta.overrides).join(', ')})</span> : null}</td>
                <td>{c.nodes.join(', ') || <span className="faint">none</span>}</td>
              </tr>;
            })}</tbody></table> : <div className="faint">No MCP servers in the canon yet. Adopt them from a tool below.</div>}
          {(data.errors || []).map((e: string, i: number) => <div key={i} className="warn"><AlertTriangle size={14} /><div>{e}</div></div>)}
        </div>

        {data.nodes.map((n: any) => <McpNode key={n.node} n={n} tools={tools} label={label} onAdopt={startAdopt} onTakeOver={takeOver} onDeployed={reload} />)}
      </>}

      {adopt && <Modal title={`Adopt ${adopt.name} from ${label(adopt.tool)} on ${adopt.node}`} onClose={() => setAdopt(null)} wide footer={<>
        <button className="btn" onClick={() => setAdopt(null)}>Cancel</button>
        {adopt.existing && !adopt.same && !adopt.unchanged && <button className="btn danger" data-testid="mcp-adopt-replace" onClick={() => confirmAdopt(true)}>Replace the canon version</button>}
        {(!adopt.existing || adopt.same || adopt.unchanged) && <button className="btn primary" data-testid="mcp-adopt-confirm" onClick={() => confirmAdopt(false)}>Adopt into {adopt.armory}</button>}
      </>}>
        <div data-testid="mcp-adopt-preview">
          <div className="faint" style={{ fontSize: 12.5 }}>This is what goes into the armory (git). Values that look like credentials are moved into the node's secret store <span className="mono">{homeShort(adopt.storePath || '~/.config/longhall/secrets.env')}</span> and replaced by placeholders; nothing secret is written to the armory, the database or the logs.</div>
          <div className="box-t" style={{ marginTop: 8 }}>mcp/{adopt.name}.json</div>
          <pre className="pre">{JSON.stringify(adopt.canon, null, 2)}</pre>
          {Object.keys(adopt.overrides || {}).length > 0 && <><div className="box-t">{label(adopt.tool)}-only settings (mcp/{adopt.name}.longhall.json overrides.{adopt.tool})</div><pre className="pre">{JSON.stringify(adopt.overrides, null, 2)}</pre></>}
          {Object.entries<any>(adopt.others || {}).map(([t, x]) => <div key={t} className="faint" style={{ fontSize: 12.5 }} data-testid="mcp-adopt-other" data-tool={t}>{label(t)}: {x.same ? `same definition${Object.keys(x.overrides || {}).length ? `; its own settings (${Object.keys(x.overrides).join(', ')}) are kept as overrides.${t}` : ''}` : 'a DIFFERENT definition - it shows as a conflict after adoption (take over or keep it unmanaged)'}</div>)}
          {adopt.secrets?.length > 0 && <><div className="box-t" style={{ marginTop: 8 }}><KeyRound size={13} style={{ verticalAlign: -2 }} /> Secrets kept on {adopt.node}</div>
            <table className="t"><thead><tr><th>name</th><th>from</th><th>store</th></tr></thead><tbody>{adopt.secrets.map((x: any) => <tr key={x.name}><td className="mono">{x.name}</td><td className="mono">{x.from}</td><td>{x.status === 'existing' ? 'already stored' : x.status === 'renamed' ? 'new (name taken by another value)' : 'new'}</td></tr>)}</tbody></table></>}
          {adopt.secrets?.length === 0 && <div className="faint" style={{ fontSize: 12.5, marginTop: 6 }}>No credentials found. Check the values above; a value that should be secret can be forced with <span className="mono">secretEnv</span> through the API.</div>}
          {(adopt.notes || []).map((x: string, i: number) => <div key={i} className="warn" style={{ marginTop: 6 }}><AlertTriangle size={14} /><div>{x}</div></div>)}
          {adopt.existing && <div style={{ marginTop: 8 }}>{adopt.same || adopt.unchanged ? <div className="info-box">The canon already has the same {adopt.name}; adopting adds it to {adopt.node} and keeps the definition.</div> : <><div className="warn"><AlertTriangle size={14} /><div>The canon already has a different {adopt.name}.</div></div><Diff oldText={JSON.stringify(adopt.existing, null, 2) + '\n'} newText={JSON.stringify(adopt.canon, null, 2) + '\n'} /></>}</div>}
          <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>After adopting, {adopt.node} selects the server in <span className="mono">nodes/{adopt.node}.json</span>; every enrolled tool gets it on the next deploy.</div>
        </div>
      </Modal>}
    </div>
  );
}

function McpNode({ n, tools, label, onAdopt, onTakeOver, onDeployed }: { n: any; tools: { id: string; label: string }[]; label: (t: string) => string; onAdopt: (node: string, tool: string, name: string) => void; onTakeOver: (node: string, tool: string, name: string) => void; onDeployed: () => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!n.available) return <div className="box" style={{ marginTop: 12 }} data-testid="mcp-node" data-node={n.node}><div className="row"><b>{n.node}</b><span className="badge unknown">unavailable</span><span className="faint" style={{ fontSize: 12.5 }}>{n.reason}</span></div></div>;
  const pending = Object.values<any>(n.tools).some((t: any) => t.enrolled && t.changes.some((c: any) => !['none', 'skip', 'unmanage'].includes(c.action)));
  return (
    <div className="box" style={{ marginTop: 12 }} data-testid="mcp-node" data-node={n.node}>
      <div className="row" style={{ marginBottom: 6 }}>
        <b>{n.node}</b>
        {n.secrets && <span className="faint" style={{ fontSize: 12 }} title={n.secrets.error || n.secrets.note}><KeyRound size={12} style={{ verticalAlign: -2 }} /> {homeShort(n.secrets.path)}: {n.secrets.exists ? (n.secrets.ok ? `${n.secrets.names.length} secret(s)` : n.secrets.error) : 'not created yet'}</span>}
        <span className="grow" />
        <button className="btn sm primary" data-testid="mcp-deploy" disabled={!pending} onClick={() => deployNodes([n.node], onDeployed)}>Deploy…</button>
      </div>
      {tools.map(t => {
        const x = n.tools[t.id];
        if (!x) return null;
        const byName = new Map<string, { server?: any; change?: any }>();
        for (const s of x.servers) byName.set(s.name, { ...(byName.get(s.name) || {}), server: s });
        for (const c of x.changes) byName.set(c.mcp?.name || c.item.split(':').slice(2).join(':'), { ...(byName.get(c.mcp?.name) || {}), change: c, server: byName.get(c.mcp?.name)?.server });
        const rows = [...byName.entries()].sort((a, b) => a[0].localeCompare(b[0]));
        return (
          <div key={t.id} className="mcp-tool" data-testid="mcp-tool" data-tool={t.id} style={{ marginTop: 8 }}>
            <div className="row" style={{ gap: 6 }}>
              <span className="box-t" style={{ margin: 0 }}>{t.label}</span>
              {x.enrolled ? <span className="badge idle">enrolled</span> : <span className="badge" title="inventory only - nothing is written for this tool until it is enrolled (Armory > Layers)">not enrolled</span>}
              {x.config && <span className="mono faint" style={{ fontSize: 12 }}>{homeShort(x.config.path)}{!x.config.exists ? ' (missing)' : ''}</span>}
              {x.detected && !x.detected.installed && <span className="faint" style={{ fontSize: 12 }}>{x.detected.detail}</span>}
              {x.config && !x.config.ok && <span className="err" style={{ fontSize: 12 }}>{x.config.error}</span>}
            </div>
            {rows.length ? <table className="t"><thead><tr><th>server</th><th>state</th><th>type</th><th>command / URL</th><th>env / headers</th><th></th></tr></thead>
              <tbody>{rows.map(([name, r]) => {
                const st = STATE_LABEL(r.change);
                const s = r.server;
                const key = `${t.id}:${name}`;
                const sameAs = s?.sameAs ? Object.entries<boolean>(s.sameAs) : [];
                return <Fragment key={key}>
                  <tr data-testid="mcp-row" data-server={name} data-tool={t.id} data-state={st.label}>
                    <td className="mono">{name}{s?.managed && <span className="badge idle" style={{ marginLeft: 4 }}>managed</span>}</td>
                    <td><span className={`badge ${st.cls}`}>{st.label}</span>{r.change && r.change.action !== 'none' && r.change.action !== st.label && <> <ActionBadge a={r.change.action} /></>}</td>
                    <td>{s?.type || ''}</td>
                    <td className="mono ellip" title={s ? (s.url || [s.command, ...(s.args || [])].join(' ')) : ''}>{s ? (s.url || [s.command, ...(s.args || [])].filter(Boolean).join(' ')) : <span className="faint">not configured</span>}</td>
                    <td className="mono faint">{s ? [...(s.envKeys || []), ...(s.headerKeys || []).map((h: string) => `header:${h}`)].join(', ') : ''}{sameAs.length > 0 && <div style={{ fontSize: 11 }}>{sameAs.map(([o, same]) => <span key={o} className={same ? 'badge idle' : 'badge working'} style={{ marginRight: 3 }} title={same ? `same definition in ${label(o)}` : `different definition in ${label(o)}`}>{label(o)} {same ? '=' : '≠'}</span>)}</div>}</td>
                    <td className="nowrap">
                      {r.change?.diff && <button className="btn sm" data-testid="mcp-diff" onClick={() => setOpen({ ...open, [key]: !open[key] })}>{open[key] ? 'Hide diff' : 'Diff'}</button>}
                      {r.change?.mcp?.takeOver && <button className="btn sm danger" style={{ marginLeft: 4 }} data-testid="mcp-takeover" onClick={() => onTakeOver(n.node, t.id, name)}>Take over…</button>}
                      {s && !s.inCanon && <button className="btn sm" style={{ marginLeft: 4 }} data-testid="mcp-adopt" onClick={() => onAdopt(n.node, t.id, name)}>Adopt into canon…</button>}
                    </td>
                  </tr>
                  {(open[key] || (r.change?.action !== 'none' && (r.change?.notes || []).length > 0) || (r.change?.conflicts || []).length > 0) && <tr><td colSpan={6}>
                    {(r.change?.conflicts || []).map((c: any, i: number) => <div key={i} className="warn" style={{ margin: '2px 0' }}><AlertTriangle size={14} /><div>{typeof c === 'string' ? c : c.reason}</div></div>)}
                    {(r.change?.drift || []).map((c: any, i: number) => <div key={i} className="warn" style={{ margin: '2px 0' }}><AlertTriangle size={14} /><div>{typeof c === 'string' ? c : c.path}</div></div>)}
                    {r.change?.action !== 'none' && (r.change?.notes || []).map((c: string, i: number) => <div key={i} className="faint" style={{ fontSize: 12 }}>{c}</div>)}
                    {open[key] && <Diff oldText={r.change.before || ''} newText={r.change.after || ''} />}
                  </td></tr>}
                </Fragment>;
              })}</tbody></table> : <div className="faint" style={{ fontSize: 12.5 }}>No MCP servers.</div>}
            {x.projectMcp?.length > 0 && <details style={{ marginTop: 4 }} data-testid="mcp-project"><summary className="faint" style={{ fontSize: 12, cursor: 'pointer' }}>Project-scoped configs ({x.projectMcp.length}) - read-only, not managed</summary>
              {x.projectMcp.map((p: any) => <div key={p.path} className="mono" style={{ fontSize: 12 }}>{homeShort(p.path)}: {p.servers.map((s: any) => s.name).join(', ') || 'none'}{p.error ? <span className="err"> {p.error}</span> : null}</div>)}
            </details>}
          </div>
        );
      })}
      {n.adoptable?.length > 0 && <div style={{ marginTop: 10 }} data-testid="mcp-adoptable">
        <span className="box-t">Not in the canon yet</span>
        {n.adoptable.map((a: any) => <div key={a.name} className="row" style={{ gap: 6, padding: '3px 0' }} data-testid="mcp-adoptable-row" data-server={a.name}>
          <span className="mono">{a.name}</span>
          <span className="faint" style={{ fontSize: 12 }}>in {a.tools.map(label).join(', ')}</span>
          {a.tools.map((t: string) => <button key={t} className="btn sm" onClick={() => onAdopt(n.node, t, a.name)}>Adopt from {label(t)}…</button>)}
        </div>)}
      </div>}
      {(n.notes || []).map((x: string, i: number) => <div key={i} className="faint" style={{ fontSize: 12 }}>{x}</div>)}
    </div>
  );
}
