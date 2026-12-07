import { useEffect, useState } from 'react';
import { Plug, Trash2, Plus, RefreshCw, Menu } from 'lucide-react';
import { api } from '../api';
import { toast } from '../store';
import { confirmDialog } from './Dialog';
import { homeShort } from '../util';

export function McpPanel({ machine, dir, onMenu }: { machine: string; dir: string; onMenu: () => void }) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState('project');
  const [kind, setKind] = useState<'stdio' | 'http'>('stdio');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [url, setUrl] = useState('');
  const [env, setEnv] = useState('');
  const [busy, setBusy] = useState(false);
  const base = `/api/machines/${encodeURIComponent(machine)}/mcp`;
  const load = () => { setLoading(true); setErr(null); api(`${base}?dir=${encodeURIComponent(dir)}`).then(setData, e => setErr(e.message)).finally(() => setLoading(false)); };
  useEffect(() => { setData(null); load(); }, [machine, dir]); // eslint-disable-line

  const scopes: { name: string; scope: string }[] = data?.dirInfo?.mcpServers || [];
  const scopeOf = (n: string) => scopes.find(s => s.name === n)?.scope;

  const add = async () => {
    let config: any;
    try {
      config = kind === 'stdio' ? { type: 'stdio', command: command.trim(), args: args.trim() ? args.trim().split(/\s+/) : [] } : { type: 'http', url: url.trim() };
      if (env.trim()) config.env = JSON.parse(env);
    } catch { toast('env: invalid JSON', 'error'); return; }
    setBusy(true);
    try { await api(base, { body: { dir, scope, name: name.trim(), config } }); toast(`Added ${name}`, 'ok'); setName(''); setCommand(''); setArgs(''); setUrl(''); setEnv(''); load(); }
    catch (e: any) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const remove = async (n: string) => {
    const sc = scopeOf(n);
    if (!sc) { toast(`Unknown scope for server ${n} (defined outside the directory / by a plugin?)`, 'error'); return; }
    const r = await confirmDialog({ title: `Remove ${n}?`, body: <>MCP server <b>{n}</b> (scope <code>{sc}</code>) will be removed with <code>claude mcp remove</code>. Running sessions see the change after <code>/mcp</code> or a restart.</>, confirmLabel: 'Remove', danger: true });
    if (!r.ok) return;
    try { await api(`${base}/remove`, { body: { dir, scope: sc, name: n } }); toast(`Removed ${n}`, 'ok'); load(); } catch (e: any) { toast(e.message, 'error'); }
  };

  return (
    <div className="page"><div className="page-inner">
      <div className="row"><button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button><h1><Plug size={18} style={{ verticalAlign: -3 }} /> MCP servers</h1></div>
      <p className="lead">{machine} · <span className="mono">{homeShort(dir)}</span></p>
      <div className="box">
        <div className="row" style={{ marginBottom: 8 }}><b>List</b> <span className="muted" style={{ fontSize: 12 }}>(claude mcp list - checks connections, may take a while)</span><button className="btn sm ghost" style={{ marginLeft: 'auto' }} onClick={load}>{loading ? <span className="spinner" /> : <RefreshCw size={13} />} Refresh</button></div>
        {err && <div className="err">{err}</div>}
        {loading && !data && <div className="row muted"><span className="spinner" /> asking claude mcp list…</div>}
        {data && <table className="t">
          <thead><tr><th>Name</th><th>Scope</th><th>Target</th><th>Status</th><th /></tr></thead>
          <tbody>{data.servers.map((s: any) => <tr key={s.name}><td><b>{s.name}</b></td><td>{scopeOf(s.name) || <span className="faint">?</span>}</td><td className="mono" style={{ wordBreak: 'break-all' }}>{s.target}</td><td>{s.status}</td><td className="num">{scopeOf(s.name) && <button className="btn ghost icon sm" title="Remove" onClick={() => remove(s.name)}><Trash2 size={13} /></button>}</td></tr>)}
            {!data.servers.length && <tr><td colSpan={5} className="muted">No MCP servers.</td></tr>}</tbody>
        </table>}
      </div>
      <h2>Add server</h2>
      <div className="box">
        <div className="split" style={{ gap: 12 }}>
          <label className="field"><span>Name</span><input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. playwright" /></label>
          <label className="field"><span>Scope</span><select className="input" value={scope} onChange={e => setScope(e.target.value)}><option value="project">project (.mcp.json in the directory)</option><option value="local">local (this directory only, ~/.claude.json)</option><option value="user">user (all directories, ~/.claude.json)</option></select></label>
        </div>
        <label className="field"><span>Type</span><select className="input" value={kind} onChange={e => setKind(e.target.value as any)}><option value="stdio">stdio (command)</option><option value="http">http (URL)</option></select></label>
        {kind === 'stdio' ? <div className="split" style={{ gap: 12 }}>
          <label className="field"><span>Command</span><input className="input" value={command} onChange={e => setCommand(e.target.value)} placeholder="npx" /></label>
          <label className="field"><span>Arguments (space-separated)</span><input className="input" value={args} onChange={e => setArgs(e.target.value)} placeholder="-y @playwright/mcp@latest" /></label>
        </div> : <label className="field"><span>URL</span><input className="input" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://..." /></label>}
        <label className="field"><span>Environment variables (JSON, optional)</span><textarea className="input" rows={2} value={env} onChange={e => setEnv(e.target.value)} placeholder='{"API_KEY": "..."}' /></label>
        <button className="btn primary" disabled={busy || !/^[A-Za-z0-9_.-]+$/.test(name) || (kind === 'stdio' ? !command.trim() : !url.trim())} onClick={add}>{busy ? <span className="spinner" /> : <Plus size={14} />} Add</button>
      </div>
    </div></div>
  );
}
