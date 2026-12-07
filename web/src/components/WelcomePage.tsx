// 0.20.0: first-run setup (#/welcome). Five steps a new user clicks through after installing: coding tools on each
// machine (GET /api/machines/:m/engines), where sessions start (the Projects folders, read-only here), the phone, another
// computer (the join command from GET /api/onboarding) and a first session. Each step is marked done on the hub
// (POST /api/onboarding {step, done}); Finish / Skip end it ({finish:true}), "Run setup again" reopens it. A hub
// without /api/onboarding shows the steps without saving. Rules: ../onboarding.ts.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, CheckCircle2, Copy, ExternalLink, FolderGit2, Menu, Monitor, Plus, RefreshCw, RotateCcw, Smartphone, TriangleAlert } from 'lucide-react';
import { api, ApiError } from '../api';
import { useStore, toast } from '../store';
import { go } from '../router';
import { cls } from '../util';
import { AddMachineDialog } from './AddMachineDialog';
import { engineBadge, joinCommand, progress, readyCount, validTarget, MOVE_HUB_COMMAND, moveHubWhere, getOnboarding, onboardingLoaded, setOnboarding, subscribeOnboarding } from '../onboarding';
import type { EnginesView, EngineStatus, Onboarding, StepId } from '../onboarding';

/** The hub's setup state (null: not loaded yet, or a hub without onboarding). */
export function useOnboarding(): { ob: Onboarding | null; loaded: boolean } {
  const ob = useSyncExternalStore(subscribeOnboarding, getOnboarding);
  const loaded = useSyncExternalStore(subscribeOnboarding, onboardingLoaded);
  return { ob, loaded };
}

/** GET /api/onboarding into the shared state; a 404 (older hub) or any error = no onboarding. */
export function loadOnboarding(): Promise<void> {
  return api<Onboarding>('/api/onboarding').then(o => setOnboarding(o && typeof o === 'object' && o.steps ? o : null), () => setOnboarding(null));
}

// ---------- copy ----------

export function CopyBtn({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [st, setSt] = useState<'idle' | 'copied' | 'failed'>('idle');
  const t = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(t.current), []);
  const done = (s: 'copied' | 'failed') => { setSt(s); clearTimeout(t.current); t.current = setTimeout(() => setSt('idle'), s === 'copied' ? 1800 : 6000); };
  const copy = () => {
    if (!navigator.clipboard?.writeText) { done('failed'); return; }
    navigator.clipboard.writeText(text).then(() => done('copied'), () => done('failed'));
  };
  return <>
    <button type="button" className="btn sm wl-copy" onClick={copy} data-testid="wl-copy" aria-label={st === 'copied' ? 'Copied' : `${label}: ${text}`}>
      {st === 'copied' ? <Check size={13} /> : <Copy size={13} />}{st === 'copied' ? 'Copied' : label}
    </button>
    <span className="wl-copy-note" role="status">{st === 'failed' ? 'Could not copy here. Select the text and copy it yourself.' : ''}</span>
  </>;
}

function CmdLine({ cmd }: { cmd: string }) {
  return <div className="wl-cmd" data-testid="wl-cmd"><code>{cmd}</code><CopyBtn text={cmd} /></div>;
}

// ---------- one step ----------

function Step({ n, id, title, optional, done, canMark, busy, onMark, children }: {
  n: number; id: StepId; title: string; optional?: boolean; done: boolean; canMark: boolean; busy: boolean; onMark: (done: boolean) => void; children: ReactNode;
}) {
  return <section className={cls('wl-step', done && 'done')} data-testid={`step-${id}`} data-done={done ? '1' : '0'} aria-labelledby={`wl-h-${id}`}>
    <div className="wl-eyebrow"><span className="wl-num">{String(n).padStart(2, '0')}</span>{optional && <span className="wl-opt">optional</span>}{done && <span className="wl-done-tag"><CheckCircle2 size={13} /> done</span>}</div>
    <h2 id={`wl-h-${id}`}>{title}</h2>
    {children}
    {canMark && <div className="wl-step-foot">
      {done ? <><span className="wl-done-note"><CheckCircle2 size={15} /> Marked as done</span><button type="button" className="btn sm ghost" disabled={busy} onClick={() => onMark(false)} data-testid={`undo-${id}`}>Undo</button></>
        : <button type="button" className="btn sm" disabled={busy} onClick={() => onMark(true)} data-testid={`mark-${id}`}><Check size={13} /> Mark as done</button>}
    </div>}
  </section>;
}

// ---------- 1: coding tools ----------

function EngineCard({ e, machine }: { e: EngineStatus; machine: string }) {
  const b = engineBadge(e);
  const cmds = e.state === 'missing' ? e.install.commands : e.state === 'sign-in' || e.state === 'unknown' ? e.signIn.commands : [];
  // 'sign-in': the badge already says it, the detail would only repeat it; 'unknown': the detail says why the check failed
  const note = e.state === 'sign-in' ? e.signIn.note : e.state === 'unknown' ? [e.signIn.note, e.detail].filter(Boolean).join(' ') : e.state === 'disabled' ? e.detail : null;
  return <div className={cls('wl-engine', `is-${b.tone}`)} data-engine={e.id} data-state={e.state} data-testid="wl-engine">
    <div className="wl-engine-h"><b>{e.label}</b><span className={`wl-badge ${b.tone}`} data-testid="wl-badge">{b.text}</span></div>
    {e.installed && e.version && <div className="wl-ver">version {e.version}</div>}
    {cmds.length > 0 && <>
      <p className="wl-where">Run this in a terminal on <b>{machine}</b>:</p>
      {cmds.map(c => <CmdLine key={c} cmd={c} />)}
    </>}
    {note && <p className="wl-note">{note}</p>}
    {e.state === 'missing' && e.install.url && <a className="wl-ext" href={e.install.url} target="_blank" rel="noreferrer">How to install {e.label} <ExternalLink size={12} /></a>}
  </div>;
}

type EngLoad = { data: EnginesView | null; loading: boolean; error: string | null };

function EnginesStep({ onReady }: { onReady: (n: number | null) => void }) {
  const tree = useStore(s => s.tree);
  const [st, setSt] = useState<Record<string, EngLoad>>({});
  const online = tree.filter(m => m.status === 'online').map(m => m.name);
  const key = online.join('\0');
  const load = (m: string, fresh = false) => {
    setSt(s => ({ ...s, [m]: { data: s[m]?.data || null, loading: true, error: null } }));
    api<EnginesView>(`/api/machines/${encodeURIComponent(m)}/engines${fresh ? '?fresh=1' : ''}`)
      .then(d => setSt(s => ({ ...s, [m]: { data: d, loading: false, error: null } })),
        (e: any) => setSt(s => ({ ...s, [m]: { data: s[m]?.data || null, loading: false, error: e instanceof ApiError && e.status === 404 ? 'Longhall on this machine is too old to check its tools. Update it, then check again.' : e.message || 'Could not check.' } })));
  };
  useEffect(() => { for (const m of online) if (!st[m]) load(m); }, [key]);
  // null until a machine answered (no warning while checking)
  const ready = Object.values(st).some(x => x.data) ? readyCount(Object.values(st).map(x => x.data)) : null;
  useEffect(() => onReady(ready), [ready]);
  if (!tree.length) return <p className="faint"><span className="wait-dot" /> Connecting…</p>;
  return <div className="wl-machines">
    {tree.map(m => {
      const s = st[m.name];
      return <div key={m.name} className="wl-machine" data-machine={m.name}>
        <div className="wl-machine-h">
          <Monitor size={15} className="faint" /><b>{m.name}</b><span className={`conn-dot ${m.status}`} />
          {m.status === 'online' ? <button type="button" className="btn sm wl-recheck" disabled={!!s?.loading} onClick={() => load(m.name, true)} data-testid="wl-recheck">
            {s?.loading ? <span className="spinner" /> : <RefreshCw size={13} />} Check again</button>
            : <span className="faint">{m.status === 'connecting' ? 'connecting…' : 'offline'}</span>}
        </div>
        {m.status === 'online' && s?.error && <p className="wl-note warn-t" role="alert">{s.error}</p>}
        {m.status === 'online' && !s?.data && s?.loading && <p className="faint"><span className="spinner" /> Checking…</p>}
        {m.status === 'online' && s?.data && <div className="wl-engines">{s.data.engines.map(e => <EngineCard key={e.id} e={e} machine={m.name} />)}</div>}
      </div>;
    })}
  </div>;
}

// ---------- 2: project folders ----------

interface ProjMachine { name: string; status: string; unavailable: string | null; roots: string[]; rootsFound: { path: string; exists: boolean }[]; folders: string[] }
interface ProjOverview { machines: ProjMachine[]; projects: { id: string; cells: Record<string, { state: string }> }[] }

function FoldersStep() {
  const [data, setData] = useState<ProjOverview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<ProjOverview>('/api/projects').then(setData, e => setErr(e.message)); }, []);
  return <>
    {err && <p className="wl-note warn-t">{err}</p>}
    {!data && !err && <p className="faint"><span className="spinner" /> Loading…</p>}
    {data && <ul className="wl-list" data-testid="wl-folders">
      {data.machines.map(m => {
        const n = data.projects.filter(p => p.cells[m.name]?.state === 'ok').length;
        const roots = m.rootsFound?.length ? m.rootsFound : m.roots.map(p => ({ path: p, exists: true }));
        return <li key={m.name} data-machine={m.name}>
          <b>{m.name}</b>{m.unavailable && <span className="faint"> · {m.unavailable === 'offline' ? 'offline' : 'needs an update'}</span>}
          <div className="wl-chips">
            <span className="faint">Looks in</span>
            {roots.length ? roots.map(r => <span key={r.path} className={cls('chip mono', !r.exists && 'wl-gone')} title={r.exists ? undefined : 'This folder does not exist on the machine'}>{r.path}{!r.exists && ' (not found)'}</span>) : <span className="faint">no folders yet</span>}
          </div>
          <div className="faint wl-small">{n === 1 ? '1 project' : `${n} projects`} found{m.folders.length ? ` · ${m.folders.length} other ${m.folders.length === 1 ? 'folder' : 'folders'}` : ''}</div>
        </li>;
      })}
    </ul>}
  </>;
}

// ---------- 4: another computer ----------

function JoinStep({ ob }: { ob: Onboarding | null }) {
  const tree = useStore(s => s.tree);
  const def = ob ? `${ob.hub.user}@${ob.hub.host}` : '';
  const [target, setTarget] = useState(def);
  const [dlg, setDlg] = useState(false);
  useEffect(() => setTarget(def), [def]);
  const ok = validTarget(target);
  const cmd = ob ? joinCommand(ob.join.command, ob.hub, target) : '';
  return <>
    {ob ? <>
      <label className="wl-field"><span>Address of this hub, as the other computer reaches it</span>
        <input className="input mono" value={target} onChange={e => setTarget(e.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-invalid={!ok} data-testid="wl-target" placeholder="user@address" />
        {!ok && <span className="wl-note warn-t" role="alert">Use the form user@address, without spaces.</span>}
      </label>
      <p className="wl-where">Run this on the other computer. It asks for nothing else and adds that computer to this hub.</p>
      <div className="wl-cmd big" data-testid="wl-join"><code>{cmd}</code><CopyBtn text={cmd} /></div>
    </> : <p className="faint">This hub cannot show a command for this yet. Use "Add over SSH from here" instead.</p>}
    <div className="wl-actions"><button type="button" className="btn" onClick={() => setDlg(true)} data-testid="wl-add-ssh"><Plus size={14} /> Add over SSH from here</button></div>
    <ul className="wl-list compact" data-testid="wl-attached" aria-label="Computers on this hub">
      {tree.map(m => <li key={m.name}><span className={`conn-dot ${m.status}`} /> <b>{m.name}</b> <span className="faint">{m.status === 'online' ? 'online' : m.status === 'connecting' ? 'connecting…' : 'offline'}{ob?.hub.machine === m.name ? ' · this hub' : ''}</span></li>)}
    </ul>
    <details className="wl-more" data-testid="wl-move-hub"><summary>Moving the hub to an always-on server later</summary>
      <p className="wl-note">The hub can move to a server that is always on, with everything it keeps: orders, routines, history, sign-ins and paired phones and computers. {ob?.hub.machine || "The hub's own computer"} stays in the panel under its name, and each other computer needs one command afterwards, which the move prints.</p>
      <p className="wl-note"><a href="#/settings/hub" data-testid="wl-move-hub-link">Settings › Hub</a> checks the server and moves the hub from the panel. Or in a terminal:</p>
      <p className="wl-where">{moveHubWhere(ob?.hub.machine)}</p>
      <div className="wl-cmd"><code>{MOVE_HUB_COMMAND}</code><CopyBtn text={MOVE_HUB_COMMAND} /></div>
    </details>
    {dlg && createPortal(<AddMachineDialog onClose={() => setDlg(false)} />, document.body)}
  </>;
}

// ---------- page ----------

export function WelcomePage({ onMenu, onNew }: { onMenu: () => void; onNew: (machine?: string) => void }) {
  const { ob, loaded } = useOnboarding();
  const tree = useStore(s => s.tree);
  const [busy, setBusy] = useState<string | null>(null);
  const [ready, setReady] = useState<number | null>(null);
  useEffect(() => { if (!loaded) loadOnboarding(); }, [loaded]);
  const post = async (body: any, what: string) => {
    setBusy(what);
    try { const o = await api<Onboarding>('/api/onboarding', { body }); setOnboarding(o); return true; }
    catch (e: any) { toast(e.message, 'error', 8000); return false; }
    finally { setBusy(null); }
  };
  const mark = (step: StepId) => (done: boolean) => post({ step, done }, step);
  const finish = async () => { if (await post({ finish: true }, 'finish')) go('#/'); };
  const saves = !!ob;
  const p = progress(ob?.steps);
  const done = (s: StepId) => !!ob?.steps[s];
  const online = tree.filter(m => m.status === 'online');
  const sessMachine = online.find(m => m.name === ob?.hub.machine)?.name || online[0]?.name;
  const finished = !!ob && !ob.pending;
  const stepProps = (id: StepId) => ({ id, done: done(id), canMark: saves, busy: busy === id, onMark: mark(id) });

  return <div className="page welcome-page" data-testid="welcome"><div className="page-inner wl-inner">
    <div className="row"><button className="btn ghost icon only-mobile" aria-label="Open menu" onClick={onMenu}><Menu size={18} /></button><h1 className="grow">Set up Longhall</h1>
      {saves && <span className="wl-progress" data-testid="wl-progress" aria-label={`Setup progress: ${p.text}`}><span className="wl-bar" aria-hidden><span style={{ width: `${(p.done / p.total) * 100}%` }} /></span>{p.text}</span>}</div>
    <p className="lead">A few short steps to get your first session going. Do them in any order. You can come back to this page from Settings.</p>
    {loaded && !ob && <p className="wl-banner" role="status">This hub does not keep track of setup, so steps cannot be marked as done here. Everything else works.</p>}
    {finished && <div className="wl-banner ok" role="status" data-testid="wl-finished"><CheckCircle2 size={16} /><span className="grow">Setup finished{ob.finishedAt ? ` on ${new Date(ob.finishedAt).toLocaleDateString()}` : ''}.</span>
      <button type="button" className="btn sm" disabled={busy === 'reopen'} onClick={() => post({ reopen: true }, 'reopen')} data-testid="wl-reopen"><RotateCcw size={13} /> Run setup again</button></div>}

    <Step n={1} title="Coding tools" {...stepProps('engines')}>
      <p>Longhall runs Claude Code, Codex and Antigravity on your computers. Each one needs to be installed and signed in on the computer where sessions run. One ready tool is enough to start.</p>
      <EnginesStep onReady={setReady} />
      {ready === 0 && online.length > 0 && <p className="wl-note warn-t" data-testid="wl-none-ready"><TriangleAlert size={14} /> No tool is ready yet. Sessions cannot start until at least one is installed and signed in.</p>}
    </Step>

    <Step n={2} title="Project folders" {...stepProps('folders')}>
      <p>Sessions start in your project folders. Longhall looks for projects in the folders below on each computer.</p>
      <FoldersStep />
      <div className="wl-actions"><a className="btn" href="#/projects" data-testid="wl-projects"><FolderGit2 size={14} /> Change on the Projects page</a></div>
    </Step>

    <Step n={3} title="Your phone" optional {...stepProps('phone')}>
      <p>Answer questions and follow your sessions from your phone. Pairing takes a minute with a QR code.</p>
      <div className="wl-actions"><a className="btn" href="#/phone" data-testid="wl-phone"><Smartphone size={14} /> Pair a phone</a></div>
    </Step>

    <Step n={4} title="Another computer" optional {...stepProps('machines')}>
      <p>Add a laptop or a server so its sessions show up here too.</p>
      <JoinStep ob={ob} />
    </Step>

    <Step n={5} title="First session" {...stepProps('session')}>
      <p>Start a session and give it a first task. {sessMachine ? <>It opens on <b>{sessMachine}</b>; you can pick another computer and folder.</> : 'A computer must be online first.'}</p>
      <div className="wl-actions"><button type="button" className="btn primary" disabled={!sessMachine} onClick={() => onNew(sessMachine)} data-testid="wl-new"><Plus size={14} /> Start a session</button></div>
    </Step>

    {saves && !finished && <div className="wl-finish">
      <button type="button" className="btn primary" disabled={busy === 'finish'} onClick={finish} data-testid="wl-finish">Finish setup</button>
      <button type="button" className="linkish wl-skip" disabled={busy === 'finish'} onClick={finish} data-testid="wl-skip">Skip for now</button>
    </div>}
  </div></div>;
}
