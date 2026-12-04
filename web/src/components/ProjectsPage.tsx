// Projects (0.17.0): git repositories the sessions work in, by remote, on every machine (docs/projects.md).
// A map (projects x machines) with one mark per cell, a workbench under it for the picked cell (checkout facts and the
// actions: clone, not needed here, another checkout, new session), repositories found on the machines, folders without
// git, Add project and Add machine. Same pattern as Armory > Rules and Skills. 0.23.30: local projects - a folder on one
// machine without a git remote (chosen or created in Add project), a row of the map with its own workbench (rename, add
// a git remote, which makes it a project).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Check, CircleHelp, CornerLeftUp, Folder, FolderGit2, FolderPlus, Pencil, GitBranch, Menu, Minus, Plus, RefreshCw, Server, TriangleAlert, X } from 'lucide-react';
import { api } from '../api';
import { onEvent, toast } from '../store';
import { cls } from '../util';
import { Modal, confirmDialog } from './Dialog';
import { AddMachineDialog } from './AddMachineDialog';
import { baseName, folderNameError, gitWords, joinPath, mapRows, type DirListing, type LocalV } from '../localProjects';

type State = 'ok' | 'missing' | 'cloning' | 'excluded' | 'moved' | 'offline' | 'old-agent';
interface Repo { path: string; url: string | null; remote: string | null; branch: string | null; upstream: string | null; ahead: number; behind: number; changed: number; worktreeOf: string | null; error?: string }
interface Job { id: string; url: string; path: string; status: 'running' | 'ok' | 'failed'; error: string | null; progress: string | null }
interface CellV { state: State; path: string | null; repo: Repo | null; worktrees: Repo[]; others: Repo[]; job: Job | null; chosen: boolean; note: string | null; sessions: number }
interface ProjectV { id: string; name: string; url: string; addedAt: string; cells: Record<string, CellV> }
interface MachineV { name: string; status: string; unavailable: 'offline' | 'old-agent' | null; home: string | null; roots: string[]; rootsFound: { path: string; exists: boolean }[]; folders: string[]; error: string | null; version: string | null; localProjects?: boolean }
interface Found { id: string; url: string; name: string; on: { node: string; path: string }[] }
interface Overview { ready: boolean; machines: MachineV[]; projects: ProjectV[]; found: Found[]; noRemote: { node: string; path: string }[]; locals?: LocalV[] }

/** Same identity rules as the hub and the agent: host/path, no scheme, user, port or ".git". */
export function normalizeRemote(url: string): string | null {
  const u = url.trim();
  if (!u || u.startsWith('-')) return null;
  const std = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/(.+)$/i.exec(u);
  const scp = /^(?:[^@/\s]+@)?([^:/\s]{2,}):([^:].*)$/.exec(u);
  let host = '', path = '';
  if (std) { host = std[1]; path = std[2]; } else if (scp && !u.includes('://')) { host = scp[1]; path = scp[2]; } else return null;
  path = path.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/^\/+/, '');
  return host && path && !path.includes('..') ? `${host.toLowerCase()}/${path}` : null;
}

const abs = (m: MachineV | undefined, p: string) => m?.home && (p === '~' || p.startsWith('~/')) ? m.home + p.slice(1) : p;
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const pct = (s: string | null | undefined) => { const m = /(\d{1,3})%/.exec(s || ''); return m ? Number(m[1]) : null; };
/** Where a clone goes by default (the hub computes the same): first scanned folder + the checkout's name elsewhere. */
function defaultPath(p: ProjectV, m: MachineV): string {
  const other = Object.values(p.cells).find(c => c.state === 'ok' && c.path)?.path;
  const name = other ? other.split('/').pop() : p.id.split('/').pop();
  return `${(m.roots[0] || '~/dev').replace(/\/+$/, '')}/${name}`;
}
const attention = (c: CellV) => c.state === 'moved' || (c.state === 'ok' && !!c.repo && (c.repo.ahead > 0 || c.repo.behind > 0));

function useOverview() {
  const [data, setData] = useState<Overview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const seq = useRef(0);
  const load = (refresh = false) => {
    const n = ++seq.current;
    setBusy(true);
    api<Overview>(`/api/projects${refresh ? '?refresh=1' : ''}`).then(d => { if (n === seq.current) { setData(d); setErr(null); } }, e => { if (n === seq.current) setErr(e.message); }).finally(() => { if (n === seq.current) setBusy(false); });
  };
  useEffect(() => { load(); return onEvent((ev: any) => { if (ev?.type === 'projects' || ev?.type === 'machine.removed' || ev?.type === 'machine.added') load(); }); }, []);
  // a clone in progress: follow it (the scans are refreshed)
  const cloning = !!data?.projects.some(p => Object.values(p.cells).some(c => c.state === 'cloning'));
  useEffect(() => { if (!cloning) return; const t = setInterval(() => load(true), 2500); return () => clearInterval(t); }, [cloning]);
  return { data, err, busy, load };
}

// ---------- the mark of one cell ----------

function CellMark({ c, m }: { c: CellV; m: MachineV }) {
  if (c.state === 'ok') {
    const r = c.repo;
    return <>
      <span className="pj-line"><Check size={13} className="pj-ok" /><span className="pj-path" title={c.path || ''}>{c.path}</span></span>
      {r && <span className="pj-facts">
        {r.branch && <span className="pj-branch" title={r.upstream ? `${r.branch} → ${r.upstream}` : `${r.branch} (no upstream)`}><GitBranch size={11} />{r.branch}</span>}
        {r.ahead > 0 && <span className="pj-n up" title={`${plural(r.ahead, 'commit')} not pushed`}><ArrowUp size={11} />{r.ahead}</span>}
        {r.behind > 0 && <span className="pj-n down" title={`${plural(r.behind, 'commit')} behind ${r.upstream || 'the upstream'} (as of the last fetch)`}><ArrowDown size={11} />{r.behind}</span>}
        {r.changed > 0 && <span className="pj-n dirty" title={`${plural(r.changed, 'changed file')} not committed`}><Pencil size={10} />{r.changed}</span>}
        {c.worktrees.length > 0 && <span className="pj-n wt" title={c.worktrees.map(w => `${w.path} (${w.branch || 'detached'})`).join('\n')}>+{c.worktrees.length} wt</span>}
      </span>}
    </>;
  }
  if (c.state === 'cloning') { const p = pct(c.job?.progress); return <span className="pj-line"><span className="spinner sm" /><span>Cloning{p !== null ? ` ${p}%` : '…'}</span></span>; }
  if (c.state === 'missing') return <span className="pj-line pj-add">{c.job?.status === 'failed' ? <><TriangleAlert size={13} className="pj-warn" /><span>Clone failed</span></> : m.unavailable ? <span>Not here</span> : <><Plus size={13} /><span>Clone</span></>}</span>;
  if (c.state === 'excluded') return <span className="pj-line"><Minus size={13} /><span>Not needed</span></span>;
  if (c.state === 'moved') return <span className="pj-line"><TriangleAlert size={13} className="pj-warn" /><span>Checkout moved</span></span>;
  if (c.state === 'old-agent') return <span className="pj-line">Agent too old</span>;
  return <span className="pj-line">Offline</span>;
}

const CELL_TIP: Record<State, string> = {
  ok: 'Checked out on this machine', missing: 'Not on this machine - click to clone it', cloning: 'Being cloned', excluded: 'Marked as not needed on this machine',
  moved: 'The chosen checkout is gone or is another repository', offline: 'The machine is offline', 'old-agent': 'The agent on this machine is older than 0.17.0 - update it',
};

// ---------- page ----------

export function ProjectsPage({ onMenu, onNew }: { onMenu: () => void; onNew: (machine: string, dir: string) => void }) {
  const { data, err, busy, load } = useOverview();
  const [sel, setSel] = useState<{ id: string; node: string } | null>(null);
  const [help, setHelp] = useState(false);
  const [addDlg, setAddDlg] = useState<string | null>(null);
  const [machineDlg, setMachineDlg] = useState(false);
  const machines = data?.machines || [];
  const projects = data?.projects || [];
  const locals = data?.locals || [];
  const rows = useMemo(() => mapRows(projects, locals), [data]);
  const missing = (node: string) => projects.filter(p => p.cells[node]?.state === 'missing');
  const toClone = machines.filter(m => !m.unavailable).reduce((n, m) => n + missing(m.name).length, 0);
  const cur = sel ? projects.find(p => p.id === sel.id) : null;
  const curM = sel ? machines.find(m => m.name === sel.node) : undefined;
  const curC = cur && sel ? cur.cells[sel.node] : null;
  const curL = sel ? locals.find(l => l.id === sel.id && l.node === sel.node) || null : null;

  // workbench caret under the picked cell
  const mapRef = useRef<HTMLDivElement>(null);
  const wbRef = useRef<HTMLDivElement>(null);
  const [caret, setCaret] = useState<number | null>(null);
  useLayoutEffect(() => {
    const td = sel && mapRef.current?.querySelector(`[data-cell="${CSS.escape(sel.id)}|${CSS.escape(sel.node)}"]`);
    const wb = wbRef.current;
    if (!td || !wb) { setCaret(null); return; }
    const x = td.getBoundingClientRect(), w = wb.getBoundingClientRect();
    setCaret(Math.max(18, Math.min(w.width - 18, x.left + x.width / 2 - w.left)));
  }, [sel?.id, sel?.node, projects.length, locals.length, machines.length]);
  const pick = (id: string, node: string) => {
    setSel(s => s && s.id === id && s.node === node ? null : { id, node });
    requestAnimationFrame(() => { const wb = wbRef.current; if (!wb) return; const top = wb.getBoundingClientRect().top; if (top > window.innerHeight - 200) wb.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
  };

  const act = async (fn: () => Promise<any>, ok?: string) => {
    try { await fn(); if (ok) toast(ok, 'ok'); load(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
  };
  const clone = (p: ProjectV, m: MachineV, path?: string) => act(() => api('/api/projects/clone', { body: { id: p.id, node: m.name, path } }), `Cloning ${p.name} on ${m.name}`);
  const cloneAll = async (m: MachineV) => {
    const list = missing(m.name);
    const c = await confirmDialog({ title: `Clone ${plural(list.length, 'project')} on ${m.name}?`, confirmLabel: `Clone ${list.length}`,
      body: <><p style={{ marginTop: 0 }}>Each project is cloned with {m.name}'s own git credentials and ssh keys, into:</p><ul className="pj-list">{list.map(p => <li key={p.id}><b>{p.name}</b> <span className="mono faint">{defaultPath(p, m)}</span></li>)}</ul><p className="faint" style={{ marginBottom: 0 }}>A project you do not want there: open its cell and choose "Not needed on {m.name}".</p></> });
    if (!c.ok) return;
    let failed = 0;
    for (const p of list) { try { await api('/api/projects/clone', { body: { id: p.id, node: m.name } }); } catch (e: any) { failed++; toast(`${p.name}: ${e.message}`, 'error', 9000); } }
    if (failed < list.length) toast(`Cloning ${plural(list.length - failed, 'project')} on ${m.name}`, 'ok');
    load(true);
  };
  const editRoots = async (m: MachineV) => {
    const c = await confirmDialog({ title: `Folders scanned on ${m.name}`, confirmLabel: 'Save',
      body: <>Longhall looks for git repositories directly inside these folders (comma-separated). New clones go to the first one.</>,
      input: { initial: m.roots.join(', '), placeholder: '~/dev' } });
    if (!c.ok || !c.value) return;
    act(() => api('/api/projects/roots', { body: { node: m.name, roots: c.value!.split(',').map(s => s.trim()).filter(Boolean) } }), `${m.name}: scanned folders saved`);
  };

  return (
    <div className="page" data-testid="projects-page"><div className="page-inner pj-inner">
      <div className="row"><button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button><h1 className="grow"><FolderGit2 size={18} style={{ verticalAlign: -3 }} /> Projects</h1></div>
      <p className="lead">The git repositories and folders your sessions work in. A project is its remote; every machine has its own checkout of it, or none. A local project is a folder on one machine, until it gets a remote.</p>

      <div className="row pj-bar">
        <span className="faint">{data ? <>{plural(projects.length, 'project')}{locals.length > 0 && <> · {locals.length} local</>} · {plural(machines.length, 'machine')}</> : ' '}</span>
        {toClone > 0 && <span className="chip warn" title="Projects missing on machines that can clone them">{toClone} to clone</span>}
        <button type="button" className={cls('btn ghost sm', help && 'on')} onClick={() => setHelp(!help)} aria-expanded={help} title="How projects work" aria-label="How projects work"><CircleHelp size={15} /></button>
        <span className="grow" />
        <button className="btn ghost sm" onClick={() => load(true)} disabled={busy} title="Scan the machines again">{busy ? <span className="spinner" /> : <RefreshCw size={14} />}</button>
        <button className="btn sm" onClick={() => setMachineDlg(true)} data-testid="projects-add-machine"><Server size={14} /> Add machine</button>
        <button className="btn sm primary" onClick={() => setAddDlg('')} data-testid="projects-add" disabled={!data?.ready}><Plus size={14} /> Add project</button>
      </div>
      {help && <div className="pj-help" data-testid="projects-help">
        <p><b>A project is a git remote.</b> <span className="mono">git@github.com:acme/app.git</span> and <span className="mono">https://github.com/acme/app</span> are the same project. Each machine keeps its own checkout, at its own path.</p>
        <p><b>Longhall finds the checkouts</b> in the folders it scans on each machine (default <span className="mono">~/dev</span>, change it in the machine's column). A checkout's folder is where sessions of that project start, and it groups them in the sidebar.</p>
        <p><b>Clone</b> runs <span className="mono">git clone</span> on that machine with its own keys. <b>Not needed</b> keeps a project off a machine. Removing a project from Longhall never deletes files.</p>
        <p><b>A local project</b> is a folder on one machine without a git remote, maybe without git at all: choose an existing folder or create a new one in <b>Add project</b>. Its sessions are grouped in the sidebar like any project. When it is ready for git, open its cell and <b>Add git remote</b>: it becomes a regular project and the other machines can clone it.</p>
      </div>}

      {err && <div className="warn"><div>{err}</div></div>}
      {!data && !err && <div className="arm-loading" role="status"><span className="spinner" /> Reading the repositories on your machines…</div>}
      {data && !data.ready && <div className="info-box">No machine with agent 0.17.0 or newer is online yet. Projects need it to see the repositories; update the agents and come back.</div>}

      {data?.ready && <>
        {rows.length === 0 ? (
          <div className="pj-empty" data-testid="projects-empty">
            <FolderGit2 size={28} />
            <h3>No projects yet</h3>
            <p>Add a git repository by its URL or a local folder{data.found.length ? ', or add one of the repositories found on your machines below' : ''}.</p>
            <button className="btn primary" onClick={() => setAddDlg('')}><Plus size={14} /> Add project</button>
          </div>
        ) : (
          <div className="pj-map" ref={mapRef}>
            <table className="pj-table" data-testid="projects-map">
              <thead><tr>
                <th className="pj-proj">Project</th>
                {machines.map(m => {
                  const miss = m.unavailable ? 0 : missing(m.name).length;
                  return <th key={m.name} className="pj-mach" data-node={m.name}>
                    <div className="pj-mname"><span className={cls('pj-dot', m.status === 'online' ? 'on' : 'off')} />{m.name}</div>
                    <div className="pj-msub">
                      {m.unavailable === 'offline' ? <span>offline</span> : m.unavailable === 'old-agent' ? <span title={`agent ${m.version || '?'}`}>agent too old</span>
                        : <button type="button" className="linkish" onClick={() => editRoots(m)} title="Folders where Longhall looks for repositories">scans {m.roots.join(', ')}</button>}
                    </div>
                    {miss > 0 && <button className="btn sm pj-cloneall" onClick={() => cloneAll(m)} data-testid="clone-all" data-node={m.name}>Clone {miss} missing</button>}
                  </th>;
                })}
              </tr></thead>
              <tbody>
                {rows.map((row, i) => {
                  if (row.kind === 'local') return <LocalRow key={row.l.id} l={row.l} i={i} machines={machines} sel={sel} onPick={pick} />;
                  const p = row.p;
                  const live = Object.values(p.cells).reduce((n, c) => n + (c.sessions || 0), 0);
                  return <tr key={p.id} data-testid="project-row" data-id={p.id} style={{ ['--i' as any]: Math.min(i, 12) }}>
                    <th className="pj-proj" scope="row">
                      <div className="pj-pname">{p.name}{live > 0 && <span className="pj-live" title={`${plural(live, 'session')} working in it now`}>{live} live</span>}</div>
                      <div className="pj-remote" title={p.url}>{p.id}</div>
                    </th>
                    {machines.map(m => {
                      const c = p.cells[m.name];
                      if (!c) return <td key={m.name} />;
                      const on = sel?.id === p.id && sel?.node === m.name;
                      return <td key={m.name} className="pj-td">
                        <button type="button" className={cls('pj-cell', `s-${c.state}`, attention(c) && 'attn', on && 'picked')} data-cell={`${p.id}|${m.name}`} data-state={c.state} data-testid="project-cell"
                          onClick={() => pick(p.id, m.name)} title={c.note || CELL_TIP[c.state]} aria-pressed={on}>
                          <CellMark c={c} m={m} />
                        </button>
                      </td>;
                    })}
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        )}

        {curL && <div ref={wbRef} className="wb pj-wb" data-testid="local-workbench" style={caret !== null ? { ['--caret-x' as any]: `${caret}px` } : undefined}>
          <LocalWorkbench l={curL} m={curM} projects={projects} onClose={() => setSel(null)} act={act} onNew={dir => onNew(curL.node, abs(curM, dir))} onMadeProject={id => { setSel({ id, node: curL.node }); load(); }} />
        </div>}

        {cur && curC && curM && <div ref={wbRef} className="wb pj-wb" data-testid="project-workbench" style={caret !== null ? { ['--caret-x' as any]: `${caret}px` } : undefined}>
          <Workbench p={cur} c={curC} m={curM} onClose={() => setSel(null)} onClone={path => clone(cur, curM, path)} act={act} onNew={dir => onNew(curM.name, abs(curM, dir))} />
        </div>}

        {data.found.length > 0 && <FoundList found={data.found} onAdd={f => setAddDlg(f.url)} onAddAll={async () => {
          for (const f of data.found) { try { await api('/api/projects/add', { body: { url: f.url, name: f.name } }); } catch (e: any) { toast(`${f.name}: ${e.message}`, 'error', 9000); } }
          toast(`Added ${plural(data.found.length, 'project')}`, 'ok'); load(true);
        }} />}

        <Folders machines={machines} noRemote={data.noRemote} act={act} />
      </>}

      {addDlg !== null && data && createPortal(<AddProject initial={addDlg} data={data} onClose={() => setAddDlg(null)} onDone={id => { setAddDlg(null); load(true); if (id) setSel(null); }} />, document.body)}
      {machineDlg && createPortal(<AddMachineDialog onClose={() => { setMachineDlg(false); load(true); }} />, document.body)}
    </div></div>
  );
}

// ---------- workbench ----------

function Workbench({ p, c, m, onClose, onClone, act, onNew }: { p: ProjectV; c: CellV; m: MachineV; onClose: () => void; onClone: (path: string) => void; act: (fn: () => Promise<any>, ok?: string) => void; onNew: (dir: string) => void }) {
  const [path, setPath] = useState(defaultPath(p, m));
  const [url, setUrl] = useState(p.url);
  useEffect(() => { setPath(defaultPath(p, m)); setUrl(p.url); }, [p.id, m.name]);
  const r = c.repo;
  const setNode = (body: any, ok: string) => act(() => api('/api/projects/node', { body: { id: p.id, node: m.name, ...body } }), ok);
  const rename = async () => {
    const x = await confirmDialog({ title: 'Rename project', confirmLabel: 'Rename', body: <>The name shown in Longhall. The remote stays <span className="mono">{p.id}</span>.</>, input: { initial: p.name } });
    if (x.ok && x.value) act(() => api('/api/projects/update', { body: { id: p.id, name: x.value } }), 'Renamed');
  };
  const remove = async () => {
    const x = await confirmDialog({ title: `Remove ${p.name} from Longhall?`, danger: true, confirmLabel: 'Remove', body: <>Longhall stops tracking it: its folders leave the machines' session lists. <b>No checkout is deleted</b>; the repository stays on disk everywhere and shows up again under "Found on your machines".</> });
    if (x.ok) { onClose(); act(() => api('/api/projects/remove', { body: { id: p.id } }), `${p.name} removed from Longhall`); }
  };
  const status: string[] = [];
  if (r) {
    if (r.ahead) status.push(`${plural(r.ahead, 'commit')} not pushed to ${r.upstream || 'the upstream'}`);
    if (r.behind) status.push(`${plural(r.behind, 'commit')} behind ${r.upstream || 'the upstream'} (as of the last fetch)`);
    if (r.changed) status.push(`${plural(r.changed, 'changed file')} in the working tree`);
    if (!r.upstream) status.push('the branch has no upstream');
    if (!status.length) status.push(`in sync with ${r.upstream} (as of the last fetch)`);
  }
  return <>
    <div className="wb-head">
      <div className="wb-what"><b>{p.name}</b><span className="faint">on</span><b>{m.name}</b><span className={cls('chip', c.state === 'ok' ? 'on' : c.state === 'moved' || c.state === 'missing' && c.job?.status === 'failed' ? 'warn' : c.state === 'cloning' ? 'run' : 'off')}>{c.state === 'ok' ? 'checked out' : c.state === 'old-agent' ? 'agent too old' : c.state === 'excluded' ? 'not needed' : c.state}</span></div>
      <button className="btn ghost sm icon" onClick={onClose} aria-label="Close"><X size={15} /></button>
    </div>
    <div className="wb-grid">
      <div>
        <div className="wb-k">Checkout on {m.name}</div>
        {c.state === 'ok' && r && <dl className="pj-dl">
          <dt>Folder</dt><dd className="mono">{c.path}{c.chosen && c.others.length > 0 && <span className="faint"> · chosen by you</span>}</dd>
          <dt>Branch</dt><dd><span className="mono">{r.branch || 'detached HEAD'}</span>{r.upstream && <span className="faint"> → {r.upstream}</span>}</dd>
          <dt>Status</dt><dd>{status.map((s, i) => <div key={i}>{s}</div>)}</dd>
          {c.worktrees.length > 0 && <><dt>Worktrees</dt><dd>{c.worktrees.map(w => <div key={w.path} className="mono">{w.path.split('/').pop()} <span className="faint">{w.branch}</span></div>)}</dd></>}
          {c.sessions > 0 && <><dt>Sessions</dt><dd>{plural(c.sessions, 'session')} working in it now</dd></>}
        </dl>}
        {c.state === 'cloning' && <div className="pj-progress"><div className="pj-bar-track"><div className="pj-bar-fill" style={{ width: `${pct(c.job?.progress) ?? 8}%` }} /></div><div className="faint mono">{c.job?.progress || 'starting…'}</div></div>}
        {c.state === 'missing' && <>
          {c.job?.status === 'failed' && <div className="warn" style={{ marginBottom: 10 }}><div><b>The last clone failed:</b> {c.job.error}</div></div>}
          {m.unavailable ? <p className="faint">{m.name} is {m.unavailable === 'offline' ? 'offline' : 'running an agent older than 0.17.0'}; it cannot clone now.</p> : <>
            <p className="pj-p">Not on {m.name}. Clone it with {m.name}'s own git credentials:</p>
            <label className="field"><span>Into</span><input className="input mono" value={path} onChange={e => setPath(e.target.value)} spellCheck={false} data-testid="clone-path" /></label>
          </>}
        </>}
        {c.state === 'excluded' && <p className="pj-p faint">Marked as not needed on {m.name}: no clone is offered and its folder is not one of {m.name}'s session folders. Files already there are untouched.</p>}
        {c.state === 'moved' && <p className="pj-p">{c.note}. {c.others.length ? 'Another checkout of it was found below.' : 'Clone it again or forget the chosen folder.'}</p>}
        {(c.state === 'offline' || c.state === 'old-agent') && <p className="pj-p faint">{CELL_TIP[c.state]}.</p>}
        {c.others.length > 0 && <div className="pj-others">
          <div className="wb-k" style={{ marginTop: 12 }}>Other checkouts of it on {m.name}</div>
          {c.others.map(o => <div key={o.path} className="row"><span className="mono grow">{o.path}</span><button className="btn sm" onClick={() => setNode({ path: o.path }, `${p.name} on ${m.name}: ${o.path}`)}>Use this one</button></div>)}
        </div>}
      </div>
      <div>
        <div className="wb-k">Actions</div>
        <div className="pj-actions">
          {c.state === 'ok' && c.path && <button className="btn primary" onClick={() => onNew(c.path!)} data-testid="project-new-session"><Plus size={14} /> New session here</button>}
          {c.state === 'missing' && !m.unavailable && <button className="btn primary" onClick={() => onClone(path)} data-testid="project-clone">Clone to {m.name}</button>}
          {c.state === 'moved' && <>
            {!m.unavailable && <button className="btn primary" onClick={() => onClone(path)}>Clone again</button>}
            <button className="btn" onClick={() => setNode({ path: null }, 'The chosen folder is forgotten')}>Forget the chosen folder</button>
          </>}
          {c.chosen && c.state === 'ok' && c.others.length > 0 && <button className="btn" onClick={() => setNode({ path: null }, 'Longhall picks the checkout again')}>Let Longhall pick the checkout</button>}
          {c.state === 'excluded'
            ? <button className="btn" onClick={() => setNode({ excluded: false }, `${p.name} is needed on ${m.name}`)} data-testid="project-needed">Needed on {m.name}</button>
            : c.state !== 'cloning' && <button className="btn ghost" onClick={() => setNode({ excluded: true }, `${p.name} is not needed on ${m.name}`)} data-testid="project-not-needed">Not needed on {m.name}</button>}
        </div>
        <div className="wb-k" style={{ marginTop: 16 }}>Project</div>
        <dl className="pj-dl">
          <dt>Remote</dt><dd className="mono">{p.id}</dd>
          <dt>Clone URL</dt><dd>
            <div className="row" style={{ gap: 6 }}><input className="input mono sm grow" value={url} onChange={e => setUrl(e.target.value)} spellCheck={false} />
              {url !== p.url && <button className="btn sm" onClick={() => act(() => api('/api/projects/update', { body: { id: p.id, url } }), 'Clone URL saved')} disabled={normalizeRemote(url) !== p.id}>Save</button>}</div>
            <div className="faint pj-small">{normalizeRemote(url) !== p.id ? `Must stay the same remote (${p.id}).` : 'Used for new clones. The ssh form needs a key on the machine, https a credential helper.'}</div>
          </dd>
        </dl>
        <div className="pj-actions">
          <button className="btn ghost sm" onClick={rename}>Rename</button>
          <button className="btn ghost sm danger" onClick={remove} data-testid="project-remove">Remove from Longhall…</button>
        </div>
      </div>
    </div>
  </>;
}

// ---------- local projects (0.23.30) ----------

const LOCAL_TIP: Record<LocalV['state'], string> = {
  ok: 'A local project: this folder, without a git remote yet', missing: 'The folder is gone from this machine',
  offline: 'The machine is offline', 'old-agent': 'The agent on this machine is too old for local projects - update it',
};

function LocalRow({ l, i, machines, sel, onPick }: { l: LocalV; i: number; machines: MachineV[]; sel: { id: string; node: string } | null; onPick: (id: string, node: string) => void }) {
  const on = sel?.id === l.id && sel?.node === l.node;
  return <tr data-testid="local-row" data-id={l.id} style={{ ['--i' as any]: Math.min(i, 12) }}>
    <th className="pj-proj" scope="row">
      <div className="pj-pname">{l.name}<span className="chip pj-localchip" title="A folder on one machine, without a git remote">local</span>{l.sessions > 0 && <span className="pj-live" title={`${plural(l.sessions, 'session')} working in it now`}>{l.sessions} live</span>}</div>
      <div className="pj-remote" title={gitWords(l.repo)}>{l.repo?.remote ? `has remote ${l.repo.remote}` : l.repo ? 'git, no remote yet' : 'no git yet'}</div>
    </th>
    {machines.map(m => {
      if (m.name !== l.node) return <td key={m.name} className="pj-td pj-td-none"><span className="pj-lnone" title={`A local project lives on ${l.node} only`}>–</span></td>;
      return <td key={m.name} className="pj-td">
        <button type="button" className={cls('pj-cell', `s-${l.state === 'ok' ? 'ok' : l.state === 'missing' ? 'moved' : l.state}`, 'pj-lcell', on && 'picked')} data-cell={`${l.id}|${l.node}`} data-state={l.state} data-testid="local-cell"
          onClick={() => onPick(l.id, l.node)} title={LOCAL_TIP[l.state]} aria-pressed={on}>
          {l.state === 'ok' ? <>
            <span className="pj-line"><Folder size={13} className="pj-ok" /><span className="pj-path" title={l.path}>{l.path}</span></span>
            <span className="pj-facts">
              {l.repo?.branch && <span className="pj-branch"><GitBranch size={11} />{l.repo.branch}</span>}
              {l.repo && l.repo.changed > 0 && <span className="pj-n dirty" title={`${plural(l.repo.changed, 'changed file')} not committed`}><Pencil size={10} />{l.repo.changed}</span>}
              <span className="pj-n wt">{l.repo?.remote ? 'remote set' : l.repo ? 'no remote' : 'no git'}</span>
            </span>
          </> : l.state === 'missing' ? <span className="pj-line"><TriangleAlert size={13} className="pj-warn" /><span>Folder gone</span></span>
            : <span className="pj-line">{l.state === 'old-agent' ? 'Agent too old' : 'Offline'}</span>}
        </button>
      </td>;
    })}
  </tr>;
}

function LocalWorkbench({ l, m, projects, onClose, act, onNew, onMadeProject }: { l: LocalV; m: MachineV | undefined; projects: ProjectV[]; onClose: () => void; act: (fn: () => Promise<any>, ok?: string) => Promise<void>; onNew: (dir: string) => void; onMadeProject: (id: string) => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setUrl(''); }, [l.id]);
  const id = normalizeRemote(url);
  const existing = id ? projects.find(p => p.id === id) : undefined;
  const can = l.state === 'ok' && !!m?.localProjects;
  const rename = async () => {
    const x = await confirmDialog({ title: 'Rename local project', confirmLabel: 'Rename', body: <>The name shown in Longhall. The folder stays <span className="mono">{l.path}</span> on {l.node}.</>, input: { initial: l.name } });
    if (x.ok && x.value) act(() => api('/api/projects/local/update', { body: { id: l.id, name: x.value } }), 'Renamed');
  };
  const remove = async () => {
    const x = await confirmDialog({ title: `Remove ${l.name} from Longhall?`, danger: true, confirmLabel: 'Remove', body: <>Longhall stops tracking it: the folder leaves {l.node}'s session list. <b>Nothing is deleted</b>; <span className="mono">{l.path}</span> stays on disk as it is.</> });
    if (x.ok) { onClose(); act(() => api('/api/projects/local/remove', { body: { id: l.id } }), `${l.name} removed from Longhall`); }
  };
  const addRemote = async (withUrl: boolean) => {
    if (withUrl && !id) return;
    setBusy(true);
    try {
      const r = await api<{ project: ProjectV; created: boolean }>('/api/projects/local/remote', { body: { id: l.id, ...(withUrl ? { url: url.trim() } : {}) } });
      toast(r.created ? `${l.name} is a project now: ${r.project.id}` : `${l.path} on ${l.node} is now the checkout of ${r.project.name}`, 'ok');
      onMadeProject(r.project.id);
    } catch (e: any) { toast(e.message, 'error', 9000); }
    finally { setBusy(false); }
  };
  return <>
    <div className="wb-head">
      <div className="wb-what"><b>{l.name}</b><span className="faint">on</span><b>{l.node}</b><span className={cls('chip', l.state === 'ok' ? 'on' : l.state === 'missing' ? 'warn' : 'off')}>{l.state === 'ok' ? 'local' : l.state === 'missing' ? 'folder gone' : l.state === 'old-agent' ? 'agent too old' : 'offline'}</span></div>
      <button className="btn ghost sm icon" onClick={onClose} aria-label="Close"><X size={15} /></button>
    </div>
    <div className="wb-grid">
      <div>
        <div className="wb-k">Folder on {l.node}</div>
        <dl className="pj-dl">
          <dt>Folder</dt><dd className="mono">{l.path}</dd>
          <dt>Git</dt><dd>{gitWords(l.repo)}{l.repo && l.repo.changed > 0 && <span className="faint"> · {plural(l.repo.changed, 'changed file')}</span>}</dd>
          {l.sessions > 0 && <><dt>Sessions</dt><dd>{plural(l.sessions, 'session')} working in it now</dd></>}
        </dl>
        {l.state === 'missing' && <p className="pj-p">The folder is gone from {l.node}. Remove it from Longhall, or create the folder again.</p>}
        {(l.state === 'offline' || l.state === 'old-agent') && <p className="pj-p faint">{LOCAL_TIP[l.state]}.</p>}
        <div className="pj-actions">
          {l.state === 'ok' && <button className="btn primary" onClick={() => onNew(l.path)} data-testid="local-new-session"><Plus size={14} /> New session here</button>}
          <button className="btn ghost sm" onClick={rename} data-testid="local-rename">Rename</button>
          <button className="btn ghost sm danger" onClick={remove} data-testid="local-remove">Remove from Longhall…</button>
        </div>
      </div>
      <div>
        <div className="wb-k">Git remote</div>
        {l.repo?.remote ? <>
          <p className="pj-p">Its repository already has the remote <span className="mono">{l.repo.remote}</span>. Make it a project keyed by that remote, with this folder as its checkout on {l.node}.</p>
          <button className="btn primary" disabled={!can || busy} onClick={() => addRemote(false)} data-testid="local-make-project">{busy ? <span className="spinner" /> : null} Make it a project</button>
        </> : <>
          <p className="pj-p">When the folder is ready for git, give it a remote. Longhall runs {l.repo ? '' : <><span className="mono">git init</span> and </>}<span className="mono">git remote add origin</span> in it on {l.node}. Nothing is committed or pushed.</p>
          <label className="field"><span>Remote URL</span>
            <input className="input mono" value={url} onChange={e => setUrl(e.target.value)} placeholder="git@github.com:acme/notes.git" spellCheck={false} disabled={!can} data-testid="local-remote-url" onKeyDown={e => { if (e.key === 'Enter' && id) addRemote(true); }} /></label>
          <div className="pj-small" style={{ minHeight: 18, marginTop: -6, marginBottom: 8 }}>
            {!url.trim() ? <span className="faint">https://…, ssh://… or git@host:owner/repo. The repository on the server can be created later; push when you are ready.</span>
              : !id ? <span className="pj-warn-t">Not a git remote Longhall can name.</span>
              : existing ? <span className="faint"><span className="mono">{id}</span> is already the project {existing.name}: this folder becomes its checkout on {l.node}.</span>
              : <span className="faint">It becomes the project <span className="mono">{id}</span>; the other machines can clone it once it is pushed.</span>}
          </div>
          <button className="btn primary" disabled={!can || !id || busy} onClick={() => addRemote(true)} data-testid="local-add-remote">{busy ? <span className="spinner" /> : null} Add git remote</button>
          {!m?.localProjects && l.state === 'ok' && <p className="faint pj-small">{l.node} runs an agent older than 0.23.30; update it to add a remote from here.</p>}
        </>}
      </div>
    </div>
  </>;
}

/** Folders of a machine's home directory, one level at a time (the agent lists them; nothing is written). */
function DirPicker({ node, path, onPath, testid }: { node: string; path: string; onPath: (p: string) => void; testid: string }) {
  const [list, setList] = useState<DirListing | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [typed, setTyped] = useState(path);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    setErr(null);
    api<DirListing>(`/api/projects/dirs?node=${encodeURIComponent(node)}&path=${encodeURIComponent(path)}`).then(d => { if (n === seq.current) { setList(d); setTyped(d.path); } }, e => { if (n === seq.current) { setErr(e.message); setList(null); } });
  }, [node, path]);
  return <div className="pj-picker" data-testid={testid}>
    <form className="pj-pickbar" onSubmit={e => { e.preventDefault(); if (typed.trim()) onPath(typed.trim()); }}>
      <button type="button" className="btn ghost sm icon" disabled={!list?.parent} onClick={() => list?.parent && onPath(list.parent)} title="Up one folder" aria-label="Up one folder" data-testid={`${testid}-up`}><CornerLeftUp size={14} /></button>
      <input className="input mono sm grow" value={typed} onChange={e => setTyped(e.target.value)} spellCheck={false} aria-label="Folder" data-testid={`${testid}-path`} />
      <button type="submit" className="btn sm">Go</button>
    </form>
    <div className="pj-picklist" role="listbox" aria-label={`Folders in ${list?.path || path}`}>
      {err ? <div className="pj-warn-t pj-small" style={{ padding: 8 }}>{err}</div>
        : !list ? <div className="faint pj-small" style={{ padding: 8 }}><span className="spinner" /> Reading the folders on {node}…</div>
        : list.dirs.length === 0 ? <div className="faint pj-small" style={{ padding: 8 }}>No folders inside {list.path}.</div>
        : list.dirs.map(d => <button key={d.path} type="button" role="option" aria-selected={false} className="pj-pickitem" onClick={() => onPath(d.path)} data-testid="dir-item" data-path={d.path}>
          {d.git ? <FolderGit2 size={14} /> : <Folder size={14} />}<span className="grow">{d.name}</span>{d.git && <span className="faint pj-small">git</span>}
        </button>)}
      {list?.truncated && <div className="faint pj-small" style={{ padding: 8 }}>More folders than shown; type the path above.</div>}
    </div>
  </div>;
}

// ---------- found on the machines ----------

function FoundList({ found, onAdd, onAddAll }: { found: Found[]; onAdd: (f: Found) => void; onAddAll: () => void }) {
  return <section className="pj-sec" data-testid="projects-found">
    <div className="pj-sec-head"><h3>Found on your machines</h3><span className="faint">git repositories with a remote that are not projects yet</span><span className="grow" />{found.length > 1 && <button className="btn sm" onClick={onAddAll}>Add all {found.length}</button>}</div>
    <div className="pj-found">
      {found.map(f => <div key={f.id} className="pj-fcard" data-testid="found-row" data-id={f.id}>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="pj-pname">{f.name}</div>
          <div className="pj-remote">{f.id}</div>
          <div className="pj-where">{f.on.map(o => <span key={o.node + o.path}><b>{o.node}</b> <span className="mono">{o.path}</span></span>)}</div>
        </div>
        <button className="btn sm" onClick={() => onAdd(f)}><Plus size={13} /> Add</button>
      </div>)}
    </div>
  </section>;
}

// ---------- folders without git ----------

function Folders({ machines, noRemote, act }: { machines: MachineV[]; noRemote: { node: string; path: string }[]; act: (fn: () => Promise<any>, ok?: string) => void }) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const set = (m: MachineV, folders: string[], ok: string) => act(() => api('/api/projects/folders', { body: { node: m.name, folders } }), ok);
  // 0.23.30: a folder (or a repository without a remote) becomes a local project: named, with Add git remote later
  const promote = (node: string, path: string) => act(() => api('/api/projects/local/add', { body: { node, path } }), `${path} on ${node} is a local project`);
  const can = (node: string) => !!machines.find(m => m.name === node)?.localProjects;
  const any = machines.some(m => m.folders.length) || noRemote.length > 0;
  return <section className="pj-sec" data-testid="projects-folders">
    <details open={machines.some(m => m.folders.length) || undefined}>
      <summary className="pj-sec-head"><h3>Folders without git</h3><span className="faint">{any ? 'session folders that are not projects' : 'none'}</span></summary>
      <p className="faint pj-small" style={{ marginTop: 6 }}>Sessions in these folders are grouped in the sidebar like projects, but nothing can be cloned or checked. <FolderPlus size={11} style={{ verticalAlign: -1 }} /> makes one a local project: it gets a name and, when it is ready, a git remote.</p>
      {machines.map(m => <div key={m.name} className="pj-frow">
        <b className="pj-fnode">{m.name}</b>
        <div className="pj-chips">
          {m.folders.map(f => <span key={f} className="chip mono">{f}{m.localProjects && <button type="button" className="chip-x pj-promote" title="Make it a local project (a name, and a git remote later)" aria-label={`Make ${f} a local project`} onClick={() => promote(m.name, f)} data-testid="folder-promote"><FolderPlus size={11} /></button>}<button type="button" className="chip-x" aria-label={`Remove ${f}`} onClick={() => set(m, m.folders.filter(x => x !== f), `${f} removed on ${m.name}`)}><X size={11} /></button></span>)}
          <form className="pj-fadd" onSubmit={e => { e.preventDefault(); const v = (draft[m.name] || '').trim(); if (!v) return; set(m, [...m.folders, v], `${v} added on ${m.name}`); setDraft({ ...draft, [m.name]: '' }); }}>
            <input className="input mono sm" placeholder="+ add a folder" value={draft[m.name] || ''} onChange={e => setDraft({ ...draft, [m.name]: e.target.value })} disabled={!!m.unavailable} aria-label={`Add a folder on ${m.name}`} />
          </form>
        </div>
      </div>)}
      {noRemote.length > 0 && <div className="pj-small faint pj-noremote" style={{ marginTop: 8 }}>Repositories without a remote: {noRemote.map(x => <span key={x.node + x.path} className="pj-nr"><span className="mono">{x.path}</span> ({x.node}){can(x.node) && <button type="button" className="linkish" onClick={() => promote(x.node, x.path)} data-testid="noremote-promote">add as a local project</button>}</span>)}. A local project gets its remote with <b>Add git remote</b> and becomes a project.</div>}
    </details>
  </section>;
}

// ---------- add project ----------

function AddProject({ initial, data, onClose, onDone }: { initial: string; data: Overview; onClose: () => void; onDone: (id: string | null) => void }) {
  // 0.23.30: from a git remote (as before) or a local folder on one machine (existing or new, git later)
  const [kind, setKind] = useState<'remote' | 'local'>('remote');
  const [url, setUrl] = useState(initial);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const id = normalizeRemote(url);
  const exists = !!id && data.projects.some(p => p.id === id);
  const found = id ? data.found.find(f => f.id === id) : undefined;
  const auto = found?.name || (id ? id.split('/').pop()! : '');
  const where = useMemo(() => Object.fromEntries((found?.on || []).map(o => [o.node, o.path])), [found]);
  const canClone = data.machines.filter(m => !m.unavailable && !where[m.name]);
  const [cloneTo, setCloneTo] = useState<Record<string, boolean>>({});
  useEffect(() => { setCloneTo(Object.fromEntries(canClone.map(m => [m.name, true]))); }, [id]);
  // local folder
  const localMachines = data.machines.filter(m => m.localProjects);
  const [node, setNode] = useState(localMachines[0]?.name || '');
  const [mode, setMode] = useState<'existing' | 'new'>('existing');
  const [dir, setDir] = useState('~');
  const [folder, setFolder] = useState('');
  const [gitInit, setGitInit] = useState(false);
  const nodeM = data.machines.find(m => m.name === node);
  useEffect(() => { setDir(mode === 'new' ? (nodeM?.roots[0] || '~/dev') : '~'); }, [node, mode]);
  const nameErr = mode === 'new' ? folderNameError(folder) : null;
  const target = mode === 'new' ? (nameErr ? null : joinPath(dir, folder)) : dir === '~' ? null : dir;
  const localAuto = target ? baseName(target) : '';

  const submitRemote = async () => {
    if (!id || exists) return;
    setBusy(true);
    try {
      await api('/api/projects/add', { body: { url: url.trim(), name: name.trim() || undefined } });
      const targets = canClone.filter(m => cloneTo[m.name]);
      for (const m of targets) { try { await api('/api/projects/clone', { body: { id, node: m.name } }); } catch (e: any) { toast(`${m.name}: ${e.message}`, 'error', 9000); } }
      toast(targets.length ? `${name.trim() || auto} added, cloning on ${targets.map(m => m.name).join(', ')}` : `${name.trim() || auto} added`, 'ok');
      onDone(id);
    } catch (e: any) { toast(e.message, 'error', 9000); setBusy(false); }
  };
  const submitLocal = async () => {
    if (!node || !target) return;
    setBusy(true);
    try {
      const r = await api<{ local: LocalV }>('/api/projects/local/add', { body: { node, path: target, name: name.trim() || undefined, ...(mode === 'new' ? { create: true, gitInit } : {}) } });
      toast(mode === 'new' ? `${r.local.name}: ${r.local.path} created on ${node}` : `${r.local.name} added (${r.local.path} on ${node})`, 'ok');
      onDone(r.local.id);
    } catch (e: any) { toast(e.message, 'error', 9000); setBusy(false); }
  };
  const submit = kind === 'remote' ? submitRemote : submitLocal;
  const ready = kind === 'remote' ? !!id && !exists : !!node && !!target;
  return <Modal title="Add project" onClose={onClose} testid="add-project" footer={<>
    <button className="btn ghost" onClick={onClose}>Cancel</button>
    <button className="btn primary" onClick={submit} disabled={!ready || busy} data-testid="add-project-submit">{busy ? <span className="spinner" /> : null} {kind === 'local' && mode === 'new' ? 'Create folder and add' : 'Add project'}</button>
  </>}>
    <div className="seg pj-kind" role="group" aria-label="Kind of project" data-testid="add-kind">
      <button type="button" className={cls('segbtn', kind === 'remote' && 'cur')} aria-pressed={kind === 'remote'} onClick={() => setKind('remote')} data-testid="add-kind-remote"><FolderGit2 size={13} /> From a git remote</button>
      <button type="button" className={cls('segbtn', kind === 'local' && 'cur')} aria-pressed={kind === 'local'} onClick={() => setKind('local')} data-testid="add-kind-local"><Folder size={13} /> Local folder</button>
    </div>
    {kind === 'remote' ? <>
      <label className="field"><span>Git remote</span>
        <input className="input mono" autoFocus value={url} onChange={e => setUrl(e.target.value)} placeholder="git@github.com:acme/app.git" spellCheck={false} data-testid="add-project-url" onKeyDown={e => { if (e.key === 'Enter') submit(); }} /></label>
      <div className="pj-small" style={{ minHeight: 18, marginTop: -4 }}>
        {!url.trim() ? <span className="faint">https://…, ssh://… or git@host:owner/repo</span>
          : !id ? <span className="pj-warn-t">Not a git remote Longhall can name.</span>
          : exists ? <span className="pj-warn-t">{id} is already a project.</span>
          : <span className="faint">Project <span className="mono">{id}</span></span>}
      </div>
      <label className="field" style={{ marginTop: 10 }}><span>Name</span><input className="input" value={name} onChange={e => setName(e.target.value)} placeholder={auto || 'app'} /></label>
      {id && !exists && <div className="pj-addto">
        {data.machines.map(m => <div key={m.name} className="pj-addrow">
          <span className={cls('pj-dot', m.status === 'online' ? 'on' : 'off')} /><b>{m.name}</b>
          {where[m.name] ? <span className="faint">already there · <span className="mono">{where[m.name]}</span></span>
            : m.unavailable ? <span className="faint">{m.unavailable === 'offline' ? 'offline' : 'agent too old'} - clone later</span>
            : <label className="check" style={{ margin: 0 }}><input type="checkbox" checked={!!cloneTo[m.name]} onChange={e => setCloneTo({ ...cloneTo, [m.name]: e.target.checked })} /><span>clone into <span className="mono">{(m.roots[0] || '~/dev')}/{(where && Object.values(where)[0]?.split('/').pop()) || auto}</span></span></label>}
        </div>)}
      </div>}
    </> : !localMachines.length ? <div className="info-box" data-testid="add-local-none">No machine can do it now: a local project needs an online machine with agent 0.23.30 or newer.</div> : <>
      <p className="faint pj-small" style={{ marginTop: 0 }}>A folder on one machine, with or without git. Its sessions are grouped like a project; add a git remote later from its cell.</p>
      <label className="field"><span>Machine</span>
        <select className="input" value={node} onChange={e => setNode(e.target.value)} data-testid="add-local-node">{localMachines.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}</select></label>
      <div className="seg pj-kind" role="group" aria-label="Folder" data-testid="add-local-mode">
        <button type="button" className={cls('segbtn', mode === 'existing' && 'cur')} aria-pressed={mode === 'existing'} onClick={() => setMode('existing')} data-testid="add-local-existing">Choose an existing folder</button>
        <button type="button" className={cls('segbtn', mode === 'new' && 'cur')} aria-pressed={mode === 'new'} onClick={() => setMode('new')} data-testid="add-local-new"><FolderPlus size={13} /> Create a new folder</button>
      </div>
      <div className="field"><span>{mode === 'new' ? `Inside (on ${node})` : `Folder (on ${node})`}</span>
        <DirPicker node={node} path={dir} onPath={setDir} testid="add-local-picker" /></div>
      {mode === 'new' && <>
        <label className="field"><span>New folder name</span>
          <input className="input mono" value={folder} onChange={e => setFolder(e.target.value)} placeholder="notes" spellCheck={false} data-testid="add-local-folder" /></label>
        <label className="check" style={{ marginTop: -4 }}><input type="checkbox" checked={gitInit} onChange={e => setGitInit(e.target.checked)} data-testid="add-local-gitinit" /><span>Run <span className="mono">git init</span> in it (no remote yet)</span></label>
      </>}
      <div className="pj-small" style={{ minHeight: 18 }} data-testid="add-local-target">
        {target ? <span className="faint">{mode === 'new' ? 'Creates' : 'Adds'} <span className="mono">{target}</span> on {node}</span>
          : mode === 'new' ? <span className={folder.trim() ? 'pj-warn-t' : 'faint'}>{nameErr}</span>
          : <span className="faint">Open the folder of the project above (not the home folder itself).</span>}
      </div>
      <label className="field" style={{ marginTop: 10 }}><span>Name</span><input className="input" value={name} onChange={e => setName(e.target.value)} placeholder={localAuto || 'notes'} data-testid="add-local-name" /></label>
    </>}
  </Modal>;
}
