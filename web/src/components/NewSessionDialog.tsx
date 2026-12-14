import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './Dialog';
import { useStore, toast } from '../store';
import { api, ApiError } from '../api';
import type { CodexModel, SessionTool } from '../types';
import { codexAvailability, visibleModels, defaultModel, defaultEffort, CODEX_SANDBOXES, CODEX_APPROVALS, DEFAULT_SANDBOX, DEFAULT_APPROVAL, SANDBOX_LABEL, APPROVAL_LABEL, agyAvailability, AGY_MODES, AGY_MODE_LABEL, AGY_FALLBACK_MODELS, keepModel, withSelected, agyModelEffort } from '../codex';
import { suggestTitle, defaultTitle, initialDir, rememberChoice, coordinatorDirChoice } from '../names';
import { go, href } from '../router';
import { MODELS, EFFORTS, MODES, MODE_SHORT } from './SessionPanel';
import { MODE_LABEL, homeShort } from '../util';
import { useRoles, roleOrigin, roleName } from '../roles';
import { useProfiles } from '../profiles';
import { useNameStyle } from '../display';

/** Last choices of the dialog (0.14.1), remembered in the browser: the next session starts with them. */
interface NsPrefs { machine?: string; tool?: SessionTool; model?: string; agyModel?: string; agyMode?: string; effort?: string; mode?: string; rc?: boolean; trust?: boolean; dirs?: Record<string, string> }
const NS_KEY = 'longhall-new-session';
const readPrefs = (): NsPrefs => { try { return JSON.parse(localStorage.getItem(NS_KEY) || '{}') || {}; } catch { return {}; } };
const writePrefs = (p: NsPrefs) => { try { localStorage.setItem(NS_KEY, JSON.stringify(p)); } catch {} };

function Seg({ value, options, onChange, label, testId }: { value: string; options: { v: string; label: string; title?: string }[]; onChange: (v: string) => void; label: string; testId: string }) {
  return (
    <div className="ns-seg"><span className="ns-seg-l">{label}</span>
      <div className="seg" role="group" aria-label={label} data-testid={testId}>
        {options.map(o => <button key={o.v} type="button" className={`segbtn${value === o.v ? ' cur' : ''}`} aria-pressed={value === o.v} title={o.title || o.label} onClick={() => onChange(o.v)} data-testid={`${testId}-${o.v}`}>{o.label}</button>)}
      </div>
    </div>
  );
}

export function NewSessionDialog({ machine: m0, dir: d0, onClose }: { machine?: string; dir?: string; onClose: () => void }) {
  const tree = useStore(s => s.tree);
  const online = tree.filter(m => m.status === 'online');
  const prefs = useMemo(readPrefs, []);
  const [machine, setMachine] = useState(m0 && online.some(m => m.name === m0) ? m0 : prefs.machine && online.some(m => m.name === prefs.machine) ? prefs.machine : online[0]?.name || '');
  const mnode = tree.find(m => m.name === machine);
  const dirs = useMemo(() => (mnode?.dirs || []).filter(d => d.path.startsWith('/')), [mnode]);
  const lastDir = (m: string) => { const d = prefs.dirs?.[m]; return d && tree.find(x => x.name === m)?.dirs.some(y => y.path === d) ? d : null; };
  // opened from a directory node: that directory, whatever the tool (0.15.2: Codex and agy starts are remembered too,
  // so a later dialog opened without a directory no longer falls back to the last Claude Code directory)
  const [dir, setDir] = useState(() => initialDir(d0 && dirs.some(x => x.path === d0) ? d0 : null, lastDir(machine), dirs));
  const remember = (extra: Partial<NsPrefs> = {}) => writePrefs(rememberChoice(readPrefs(), machine, tool, dir, extra));
  const [customDir, setCustomDir] = useState('');
  const [name, setName] = useState('');
  // defaults: opus / high / auto, then whatever was used last
  const [model, setModel] = useState(prefs.model && MODELS.includes(prefs.model) ? prefs.model : 'opus');
  const [customModel, setCustomModel] = useState('');
  const [effort, setEffort] = useState(prefs.effort && EFFORTS.includes(prefs.effort) ? prefs.effort : 'high');
  const [mode, setMode] = useState(prefs.mode && MODES.includes(prefs.mode) ? prefs.mode : 'auto');
  const [rc, setRc] = useState(prefs.rc ?? true);
  const [trust, setTrust] = useState(prefs.trust ?? true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [screen, setScreen] = useState<string | null>(null);
  const { roles, roleMode, loading: rolesLoading, error: rolesErr } = useRoles(machine);
  const [role, setRole] = useState('');
  const ri = roles.find(r => r.name === role) || null;
  const nameStyle = useNameStyle();
  const [worktree, setWorktree] = useState<'' | 'yes' | 'no'>('');
  // ---------- tool (0.11.0): Claude Code, Codex or (0.14.0) Antigravity ----------
  const [tool, setTool] = useState<SessionTool>(prefs.tool || 'claude');
  // 0.24.0: the account profile (default: the machine's active one; the hub puts it when the field is left alone).
  // 0.27.8: any account can be picked, the active one too - then it is sent by name
  const pr = useProfiles();
  const pfList = pr.byMachine[machine] || [];
  const pfActive = pr.active[machine] || 'default';
  const [account, setAccount] = useState('');
  useEffect(() => { setAccount(''); }, [machine]);
  const withAccount = (recipe: any) => { if (account) recipe.profile = account; return recipe; };
  const cav = codexAvailability(mnode?.status === 'online' ? mnode.info : null);
  const aav = agyAvailability(mnode?.status === 'online' ? mnode.info : null);
  const agyRoles = !!mnode?.info?.features?.includes('agy-role'); // 0.18.29
  // 0.23.28: only a machine that is online and lacks the tool switches it back to Claude; a machine that blinks offline
  // (an agent restart) keeps the choice
  useEffect(() => { if (mnode?.status === 'online' && ((tool === 'codex' && !cav.ok) || (tool === 'antigravity' && !aav.ok))) setTool('claude'); }, [machine, cav.ok, aav.ok]); // eslint-disable-line react-hooks/exhaustive-deps
  // ---------- Antigravity (0.14.0): models from `agy models` on the machine ----------
  const [agyModels, setAgyModels] = useState<{ id: string; displayName: string }[] | null>(null);
  const [agyLoading, setAgyLoading] = useState(false);
  const [agyErr, setAgyErr] = useState<string | null>(null);
  // 0.23.28: starts from the last model picked here; a model the user picks is never replaced by a list refresh
  const [agyModel, setAgyModel] = useState(prefs.agyModel || AGY_FALLBACK_MODELS[0]);
  const agyPicked = useRef(false);
  const pickAgyModel = (id: string) => { agyPicked.current = true; setAgyModel(id); };
  const [agyEffort, setAgyEffort] = useState('');
  // 0.23.29: auto by default (the least friction, like Claude Code auto); the last mode picked here wins
  const [agyMode, setAgyMode] = useState(prefs.agyMode && AGY_MODES.includes(prefs.agyMode) ? prefs.agyMode : 'auto');
  useEffect(() => {
    if (tool !== 'antigravity' || !machine || !aav.ok) return;
    let alive = true;
    setAgyLoading(true); setAgyErr(null);
    api<any>(`/api/machines/${encodeURIComponent(machine)}/antigravity/models`).then(r => {
      if (!alive) return;
      setAgyLoading(false);
      const ms: { id: string; displayName: string }[] = (r.models || []).filter((x: any) => x && typeof x.id === 'string');
      if (ms.length) setAgyModels(ms); // a failed refresh keeps the list already shown
      if (r.error) setAgyErr(r.error);
      setAgyModel(cur => keepModel(cur, ms.map(x => x.id), agyPicked.current, () => (ms.find(x => /flash-low/.test(x.id)) || ms[0]).id));
    }, e => { if (alive) { setAgyLoading(false); setAgyErr(e.message); } });
    return () => { alive = false; };
  }, [tool, machine, aav.ok]); // eslint-disable-line react-hooks/exhaustive-deps
  const [cxModels, setCxModels] = useState<{ models: CodexModel[]; sandboxModes: string[]; approvalPolicies: string[] } | null>(null);
  const [cxErr, setCxErr] = useState<string | null>(null);
  const [cxModel, setCxModel] = useState('');
  const cxPicked = useRef(false); // 0.23.28: a model or effort the user picked survives a list refresh
  const [cxEffort, setCxEffort] = useState('');
  const [sandbox, setSandbox] = useState(DEFAULT_SANDBOX);
  const [approval, setApproval] = useState(DEFAULT_APPROVAL);
  const [prompt, setPrompt] = useState('');
  useEffect(() => {
    if (tool !== 'codex' || !machine || !cav.ok) return;
    let alive = true;
    setCxModels(null); setCxErr(null);
    api<any>(`/api/machines/${encodeURIComponent(machine)}/codex/models`).then(r => {
      if (!alive) return;
      const models: CodexModel[] = r.models || [];
      const sandboxModes: string[] = (r.sandboxModes || []).filter((x: any) => typeof x === 'string');
      const approvalPolicies: string[] = (r.approvalPolicies || []).filter((x: any) => typeof x === 'string');
      setCxModels({ models, sandboxModes, approvalPolicies });
      if (sandboxModes.length) setSandbox(value => sandboxModes.includes(value) ? value : sandboxModes[0]);
      if (approvalPolicies.length) setApproval(value => approvalPolicies.includes(value) ? value : approvalPolicies[0]);
      const id = defaultModel(models);
      if (!cxPicked.current) { setCxModel(id); setCxEffort(defaultEffort(models.find(m => m.id === id))); }
    }, e => { if (alive) setCxErr(e instanceof ApiError && e.code === 'UNSUPPORTED' ? 'The agent on this machine is older than 0.11.0 - no Codex.' : e.message); });
    return () => { alive = false; };
  }, [tool, machine, cav.ok]);
  const cxModelInfo = cxModels?.models.find(m => m.id === cxModel) || null;
  const pickCxModel = (id: string) => { cxPicked.current = true; setCxModel(id); setCxEffort(defaultEffort(cxModels?.models.find(m => m.id === id))); };
  const sandboxes = cxModels?.sandboxModes.length ? cxModels.sandboxModes : CODEX_SANDBOXES;
  const approvals = cxModels?.approvalPolicies.length ? cxModels.approvalPolicies : CODEX_APPROVALS;
  // 0.23.14: the coordinator's home directory of this machine (agents with "coordinator-home"). Picking the
  // coordinator role moves the directory there; another directory can still be chosen afterwards.
  const coordHome: string | null = typeof mnode?.info?.coordinatorDir === 'string' && mnode.info.coordinatorDir.startsWith('/') ? mnode.info.coordinatorDir : null;
  const beforeHome = useRef<string | null>(null);
  const roleDir = (r: string) => {
    const next = coordinatorDirChoice(r, dir, coordHome, beforeHome.current);
    beforeHome.current = next.before;
    if (next.dir !== dir) setDir(next.dir);
  };
  const pickRole = (r: string) => {
    setRole(r);
    roleDir(r);
    const info = roles.find(x => x.name === r);
    // role's default model and effort (can be changed by hand)
    if (info?.model) {
      if (MODELS.includes(info.model)) setModel(info.model);
      else { setModel('__custom'); setCustomModel(info.model); }
    }
    if (info?.effort && EFFORTS.includes(info.effort)) setEffort(info.effort);
  };

  const cwd = dir === '__custom' ? customDir.trim() : dir;
  const mdl = model === '__custom' ? customModel.trim() : model;
  // 0.14.0: the title is optional - a suggestion from the role and directory, and the directory name when left empty
  const suggestion = suggestTitle(cwd, tool === 'claude' || (tool === 'antigravity' && agyRoles) ? role : null, tool === 'claude' || (tool === 'antigravity' && agyRoles) ? ri?.displayName : null);
  const title = name.trim() || defaultTitle(cwd);
  const ok = tool === 'codex'
    ? !!(machine && cwd.startsWith('/') && cav.ok)
    : tool === 'antigravity' ? !!(machine && cwd.startsWith('/') && aav.ok && agyModel)
    : machine && cwd.startsWith('/') && mdl;

  const submitAgy = async () => {
    setBusy(true); setErr(null); setScreen(null);
    remember({ rc, trust, agyModel, agyMode });
    try {
      const recipe: any = { tool: 'antigravity', cwd, name: title, model: agyModel, mode: agyMode, remoteControl: rc };
      if (agyEffort && !agyModelEffort(agyModel)) recipe.effort = agyEffort;
      if (agyRoles && role) recipe.role = role;
      const body: any = { recipe: withAccount(recipe), trust };
      if (prompt.trim()) body.prompt = prompt.trim();
      const res: any = await api(`/api/machines/${encodeURIComponent(machine)}/sessions`, { body });
      if (!res.started) { setScreen(res.screen || null); setErr(res.needsTrust ? 'agy is asking whether to trust the directory - tick the trust confirmation or answer in the terminal.' : res.reason || 'Session created, but agy did not show its input line within 30 s.'); }
      toast(res.started
        ? `Started Antigravity session ${res.tmux?.session || ''}${res.promptSent ? ' and sent the first message' : ''}`
        : 'Antigravity session created, but not ready - check the terminal.', res.started ? 'ok' : 'error');
      go(href.session(machine, res.sessionId));
      if (res.started) onClose();
    } catch (e: any) {
      setErr(e instanceof ApiError && e.code === 'UNSUPPORTED' ? `The agent on ${machine} is older than 0.14.0 and cannot start Antigravity sessions - upgrade the agent. (${e.message})` : e.message);
    } finally { setBusy(false); }
  };

  const submitCodex = async () => {
    setBusy(true); setErr(null); setScreen(null);
    remember();
    try {
      const recipe: any = { tool: 'codex', cwd, sandbox, approvalPolicy: approval };
      if (name.trim()) recipe.name = name.trim();
      if (cxModel) recipe.model = cxModel;
      if (cxEffort) recipe.effort = cxEffort;
      const body: any = { recipe: withAccount(recipe) };
      if (prompt.trim()) body.prompt = prompt.trim();
      const res: any = await api(`/api/machines/${encodeURIComponent(machine)}/sessions`, { body });
      toast(`Started Codex thread${res.promptSent ? ' and sent the first message' : ''}`, 'ok');
      for (const n of res.notes || []) toast(String(n), 'info', 8000);
      go(href.session(machine, res.sessionId));
      onClose();
    } catch (e: any) {
      setErr(e instanceof ApiError && e.code === 'UNSUPPORTED' ? `The agent on ${machine} is older than 0.11.0 and cannot start Codex threads - upgrade the agent. (${e.message})` : e.message);
    } finally { setBusy(false); }
  };

  const submit = async () => {
    if (!ok) return;
    if (tool === 'codex') return submitCodex();
    if (tool === 'antigravity') return submitAgy();
    setBusy(true); setErr(null); setScreen(null);
    remember({ model: model === '__custom' ? undefined : model, effort, mode, rc, trust });
    try {
      const recipe: any = { cwd, name: title, model: mdl, effort, permissionMode: mode, remoteControl: rc, role: role || null };
      if (role && worktree) recipe.worktree = worktree === 'yes';
      const res: any = await api(`/api/machines/${encodeURIComponent(machine)}/sessions`, { body: { recipe: withAccount(recipe), trust } });
      if (!res.started) { setScreen(res.screen || null); setErr(res.needsTrust ? 'Claude is asking whether to trust the directory - tick the trust confirmation or answer in the terminal.' : 'Session created, but the start was not confirmed within 30 s.'); }
      toast(`Created session ${res.tmux?.session || ''}`, 'ok');
      go(href.session(machine, res.sessionId));
      if (res.started) onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Modal title="New session" onClose={onClose} wide footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!ok || busy} onClick={submit} data-testid="create-session">{busy ? <><span className="spinner" /> Starting…</> : tool === 'codex' ? 'Start Codex thread' : tool === 'antigravity' ? 'Start Antigravity session' : 'Create session'}</button>
    </>}>
      <label className="field"><span>Title <span className="faint">- what will this session work on?</span></span>
          <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. checkout manual tests" autoFocus data-testid="ns-name" />
          <span className="hint ns-title-hint">
            {!name.trim() && suggestion && suggestion !== title && <button type="button" className="chip clickable" onClick={() => setName(suggestion)} data-testid="ns-title-suggest" title="Use this title">{suggestion}</button>}
            <span>{name.trim() ? (tool === 'codex' ? 'thread name shown in the tree' : <>tmux session: longhall-{tmuxSlug(title)}</>) : tool === 'codex' ? 'optional - Codex names the thread' : <>optional - empty names it <b>{title}</b>, rename later</>}</span>
          </span>
      </label>
      <div className="split" style={{ gap: 12 }}>
      <label className="field"><span>Machine</span>
        <select className="input" value={machine} onChange={e => { const m = e.target.value; setMachine(m); setDir(lastDir(m) || tree.find(x => x.name === m)?.dirs[0]?.path || ''); }} data-testid="ns-machine">
          {online.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
        </select>
      </label>
      <label className="field"><span>Tool</span>
        <select className="input" value={tool} onChange={e => setTool(e.target.value as SessionTool)} data-testid="ns-tool">
          <option value="claude">Claude Code</option>
          <option value="codex" disabled={!cav.ok}>{cav.ok ? 'Codex' : `Codex (${cav.reason})`}</option>
          <option value="antigravity" disabled={!aav.ok} data-testid="ns-tool-agy">{aav.ok ? 'Antigravity (agy)' : `Antigravity (${aav.reason})`}</option>
        </select>
        {!cav.ok && tool !== 'antigravity' && <span className="hint" data-testid="ns-codex-unavailable">Codex is not available on {machine || 'this machine'}: {cav.reason}.</span>}
        {!aav.ok && tool === 'antigravity' && <span className="hint" data-testid="ns-agy-unavailable">Antigravity is not available on {machine || 'this machine'}: {aav.reason}.</span>}
      </label>
      {pfList.length > 1 && <label className="field"><span>Account</span>
        {/* 0.27.8: every account by its own value, the active one too (before it was "" and could not be named) */}
        <select className="input" value={account || pfActive} onChange={e => setAccount(e.target.value)} data-testid="ns-account">
          {[...pfList.filter(p => p.id === pfActive), ...pfList.filter(p => p.id !== pfActive)].map(p => <option key={p.id} value={p.id}>{p.name}{p.id === pfActive ? ' (active)' : ''}</option>)}
          {!pfList.some(p => p.id === pfActive) && <option value={pfActive}>{pfActive} (active)</option>}
        </select>
      </label>}
      </div>
      <label className="field"><span>Directory</span>
        <select className="input" value={dir} onChange={e => setDir(e.target.value)} data-testid="ns-dir">
          {dirs.map(d => <option key={d.path} value={d.path}>{d.name} - {homeShort(d.path)}{d.configured ? '' : ' (from sessions)'}</option>)}
          {coordHome && !dirs.some(d => d.path === coordHome) && <option value={coordHome} data-testid="ns-dir-coordinator">coordinator home - {homeShort(coordHome)}</option>}
          <option value="__custom">other directory…</option>
        </select>
        {dir === '__custom' && <input className="input" style={{ marginTop: 6 }} placeholder="/home/dev/..." value={customDir} onChange={e => setCustomDir(e.target.value)} data-testid="ns-custom-dir" />}
        {coordHome && role === 'jarl' && dir === coordHome && <span className="hint" data-testid="ns-coordinator-home">The coordinator's own directory, kept by Longhall: its conversations and memory stay in one place. Another directory can be chosen.</span>}
      </label>
      {tool === 'codex' && <>
        <div className="split" style={{ gap: 12 }}>
          <label className="field"><span>Model</span>
            <select className="input" value={cxModel} onChange={e => pickCxModel(e.target.value)} disabled={!cxModels} data-testid="ns-codex-model">
              {!cxModels && <option value="">{cxErr ? 'models not available' : 'loading models…'}</option>}
              {cxModels && visibleModels(cxModels.models).map(m => <option key={m.id} value={m.id} title={m.description || ''}>{m.displayName || m.id}{m.isDefault ? ' (default)' : ''}</option>)}
              {cxModels && !visibleModels(cxModels.models).length && <option value="">Codex default</option>}
            </select>
            {cxModelInfo?.description && <span className="hint">{cxModelInfo.description}</span>}
            {cxErr && <span className="hint err">{cxErr}</span>}
          </label>
          <label className="field"><span>Effort</span>
            <select className="input" value={cxEffort} onChange={e => { cxPicked.current = true; setCxEffort(e.target.value); }} disabled={!cxModelInfo || !cxModelInfo.efforts.length} data-testid="ns-codex-effort">
              {(!cxModelInfo || !cxModelInfo.efforts.length) && <option value="">model default</option>}
              {cxModelInfo?.efforts.map(x => <option key={x} value={x}>{x}{x === cxModelInfo.defaultEffort ? ' (default)' : ''}</option>)}
            </select>
          </label>
        </div>
        <div className="split" style={{ gap: 12 }}>
          <label className="field"><span>Sandbox</span>
            <select className="input" value={sandbox} onChange={e => setSandbox(e.target.value)} data-testid="ns-codex-sandbox">{sandboxes.map(x => <option key={x} value={x}>{SANDBOX_LABEL[x] || x}</option>)}</select>
          </label>
          <label className="field"><span>Approval policy</span>
            <select className="input" value={approval} onChange={e => setApproval(e.target.value)} data-testid="ns-codex-approval">{approvals.map(x => <option key={x} value={x}>{APPROVAL_LABEL[x] || x}</option>)}</select>
          </label>
        </div>
        <label className="field"><span>First message (optional)</span>
          <textarea className="input" rows={3} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="What should Codex do? Leave empty to start an empty thread." data-testid="ns-prompt" />
        </label>
        <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>Longhall starts the thread through the Codex app-server on {machine || 'the machine'}; approvals show up as cards in the panel. Codex uses its own ChatGPT plan limit.</div>
      </>}
      {tool === 'antigravity' && <>
        <div className="split split-3">
          <label className="field"><span>Model</span>
            <select className="input" value={agyModel} onChange={e => pickAgyModel(e.target.value)} data-testid="ns-agy-model">
              {withSelected(agyModels?.length ? agyModels : AGY_FALLBACK_MODELS.map(id => ({ id, displayName: id })), agyModel).map(m => <option key={m.id} value={m.id}>{m.displayName !== m.id ? `${m.displayName} - ${m.id}` : m.id}</option>)}
            </select>
            {agyLoading && !agyErr && <span className="hint">loading models (agy models)…</span>}
            {agyErr && <span className="hint err">{agyErr}</span>}
          </label>
          <label className="field"><span>Effort</span>
            <select className="input" value={agyModelEffort(agyModel) ? '' : agyEffort} onChange={e => setAgyEffort(e.target.value)} disabled={!!agyModelEffort(agyModel)} title={agyModelEffort(agyModel) ? 'This model id sets the effort itself - pick the model with the effort you want' : undefined} data-testid="ns-agy-effort">
              <option value="">{agyModelEffort(agyModel) ? `${agyModelEffort(agyModel)} (set by the model)` : 'model default'}</option>
              {EFFORTS.map(x => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
          <label className="field"><span>Mode</span>
            <select className="input" value={agyMode} onChange={e => setAgyMode(e.target.value)} data-testid="ns-agy-mode">{AGY_MODES.map(x => <option key={x} value={x}>{AGY_MODE_LABEL[x] || x}</option>)}</select>
          </label>
        </div>
        {agyMode === 'auto' && <div className="warn" data-testid="ns-agy-auto"><div>In auto mode agy edits workspace files without asking and runs commands in its terminal sandbox; a separate reviewer agent lets safe commands leave the sandbox and asks you about risky ones (like Claude Code auto). Files outside the workspace still ask.</div></div>}
        {agyRoles && <label className="field"><span>Role</span>
          <select className="input" value={role} onChange={e => { setRole(e.target.value); roleDir(e.target.value); }} data-testid="ns-agy-role">
            <option value="">no role</option>
            {roles.map(r => <option key={r.name} value={r.name} disabled={!!r.error || !!r.permissions} title={r.error || (r.permissions ? 'This role sets permission rules, which Antigravity sessions do not apply' : undefined)}>{roleName(r, nameStyle)}{r.source === 'armory' ? ' (armory)' : ''}{r.error ? ' - cannot start' : r.permissions ? ' - Claude Code only' : ''}</option>)}
          </select>
          {rolesLoading && <span className="hint">loading roles…</span>}
          {rolesErr && <span className="hint err">{rolesErr}</span>}
        </label>}
        <label className="field"><span>First message (optional)</span>
          <textarea className="input" rows={3} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="What should Antigravity do? Leave empty to start with an empty conversation." data-testid="ns-prompt" />
        </label>
        <label className="check"><input type="checkbox" checked={rc} onChange={e => setRc(e.target.checked)} data-testid="ns-rc" /> <span>Remote Control (agy --remote-control)</span></label>
        <label className="check"><input type="checkbox" checked={trust} onChange={e => setTrust(e.target.checked)} /> <span>If agy asks whether to trust the directory, answer "Yes"</span></label>
        <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>Longhall starts <code>agy</code> in a <code>longhall-*</code> tmux session on {machine || 'the machine'}; its tool permission dialogs are answered in the terminal. Antigravity uses the Google plan limits.</div>
      </>}
      {tool === 'claude' && <>
      <div className="ns-segs">
        <Seg label="Model" value={model} onChange={setModel} testId="ns-model" options={[...MODELS.map(x => ({ v: x, label: x })), { v: '__custom', label: 'other…', title: 'full model name' }]} />
        {model === '__custom' && <input className="input ns-seg-extra" placeholder="claude-sonnet-5-5" value={customModel} onChange={e => setCustomModel(e.target.value)} autoFocus />}
        <Seg label="Effort" value={effort} onChange={setEffort} testId="ns-effort" options={EFFORTS.map(x => ({ v: x, label: x }))} />
        <Seg label="Mode" value={mode} onChange={setMode} testId="ns-mode" options={MODES.map(x => ({ v: x, label: MODE_SHORT[x] || x, title: MODE_LABEL[x] }))} />
      </div>
      <div className="split" style={{ gap: 12, gridTemplateColumns: role ? '2fr 1fr' : '1fr' }}>
        <label className="field"><span>Role</span>
          <select className="input" value={role} onChange={e => pickRole(e.target.value)} data-testid="ns-role">
            <option value="">no role</option>
            {roles.map(r => <option key={r.name} value={r.name} disabled={!!r.error} title={r.error || undefined}>{roleName(r, nameStyle)}{r.source === 'armory' ? ' (armory)' : ''}{r.error ? ' - cannot start' : ''}</option>)}
          </select>
          {rolesLoading && <span className="hint">loading roles…</span>}
          {rolesErr && <span className="hint err">{rolesErr}</span>}
        </label>
        {role && <label className="field"><span>Git worktree</span>
          <select className="input" value={worktree} onChange={e => setWorktree(e.target.value as any)} disabled={!role} data-testid="ns-worktree">
            <option value="">{ri ? (ri.worktree ? 'from role (yes)' : 'from role (no)') : '-'}</option>
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>}
      </div>
      {ri && <div className="role-info" data-testid="ns-role-info"><b>{ri.persona || ri.title ? roleName(ri, nameStyle) : ri.name}</b>{ri.persona || ri.title ? <span className="faint"> ({ri.name})</span> : null}: {ri.description} <span className="faint">Defaults: {ri.model || '?'}, effort {ri.effort || '?'}; role text {roleMode === 'agent' || !ri.hasRolePrompt ? 'replaces the system prompt (--agent)' : 'is appended to the Claude Code system prompt (ROLE.md)'}; skills: {ri.skills.join(', ') || 'none'}{ri.worktree && mode !== 'plan' ? '; separate git worktree in .longhall-worktrees/' : ''}{roleOrigin(ri)}.</span></div>}
      <label className="check"><input type="checkbox" checked={rc} onChange={e => setRc(e.target.checked)} data-testid="ns-rc" /> <span>Remote Control (session visible in the Claude mobile app)</span></label>
      <label className="check"><input type="checkbox" checked={trust} onChange={e => setTrust(e.target.checked)} /> <span>If Claude asks whether to trust the directory, answer "Yes"</span></label>
      </>}
      {err && <div className="warn"><div>{err}</div></div>}
      {screen && <div className="capture">{screen}</div>}
    </Modal>
  );
}

/** tmux session name the agent derives from a title (recipe.mts tmuxNameFor, without the longhall- prefix). */
function tmuxSlug(name: string): string {
  return name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0142/g, 'l').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/^longhall-/, '') || 'session';
}
