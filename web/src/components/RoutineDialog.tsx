// Longhall routine: new or edit. Cron (server time zone) + order template (like "New order") + run policies
// (concurrency, skip while the previous order runs, usage limit rules (0.22.0: several limits, each with a skip and a
// stop threshold, and a retry of a skipped run), max runtime, end session).
import { useEffect, useMemo, useState } from 'react';
import { Modal } from './Dialog';
import { useStore, toast } from '../store';
import { api } from '../api';
import { MODELS, EFFORTS, MODES } from './SessionPanel';
import { MODE_LABEL, homeShort } from '../util';
import { useRoles, roleName } from '../roles';
import type { RoutineView, PlanLimitsView } from '../types';
import { limitOptions } from '../limits';
import { DEFAULT_LIMIT_ID, limitsFormOf, limitsIssues, limitsPayload, ruleLimitOptions, type LimitsForm } from '../routineLimits';
import { LimitRules } from './LimitRules';
import { useNameStyle } from '../display';

const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,59}$/;
const numOrNull = (v: string): number | null => (v.trim() === '' ? null : Number(v.trim()));

export function RoutineDialog({ routine, onClose, onSaved }: { routine?: RoutineView | null; onClose: () => void; onSaved: (r: RoutineView) => void }) {
  const t = routine?.template || null;
  const tree = useStore(s => s.tree);
  const online = tree.filter(m => m.status === 'online');
  const [machine, setMachine] = useState(t?.machine || online[0]?.name || '');
  const machineOpts = useMemo(() => {
    const xs = online.map(m => m.name);
    if (machine && !xs.includes(machine)) xs.push(machine); // editing a routine of an offline machine
    return xs;
  }, [online, machine]);
  const mnode = tree.find(m => m.name === machine);
  const dirs = useMemo(() => (mnode?.dirs || []).filter(d => d.path.startsWith('/') && d.configured), [mnode]);
  const [dir, setDir] = useState(() => (t?.cwd && tree.find(m => m.name === t.machine)?.dirs.some(d => d.configured && d.path === t.cwd) ? t.cwd : '__custom'));
  const [customDir, setCustomDir] = useState(t?.cwd || '');
  const [name, setName] = useState(routine?.name || '');
  const [cron, setCron] = useState(routine?.cron || '');
  const [title, setTitle] = useState(t?.title || '');
  const [brief, setBrief] = useState(t?.brief || '');
  const { roles, loading: rolesLoading, error: rolesErr } = useRoles(machine);
  const [role, setRole] = useState<string>(t ? t.role || '' : '');
  const ri = roles.find(r => r.name === role) || null;
  const nameStyle = useNameStyle();
  const effRole = roles.length ? (roles.some(r => r.name === role) ? role : '') : role;
  const [model, setModel] = useState(t?.model || '');
  const [effort, setEffort] = useState(t?.effort || '');
  const [mode, setMode] = useState(t?.permissionMode && MODES.includes(t.permissionMode) ? t.permissionMode : 'default');
  const [worktree, setWorktree] = useState<'' | 'yes' | 'no'>(t?.worktree === true ? 'yes' : t?.worktree === false ? 'no' : '');
  const [enabled, setEnabled] = useState(routine ? routine.enabled : true);
  const [maxConc, setMaxConc] = useState(String(routine?.maxConcurrent ?? 1));
  const [skipRunning, setSkipRunning] = useState(routine ? routine.skipIfRunning : true);
  const [limits, setLimits] = useState<LimitsForm>(() => limitsFormOf(routine));
  const [limitsView, setLimitsView] = useState<PlanLimitsView | null>(null);
  useEffect(() => { api<PlanLimitsView>('/api/limits/all').then(setLimitsView, () => {}); }, []);
  const defaultLimitId = limitsView?.defaultLimitId || DEFAULT_LIMIT_ID;
  const limitOpts = useMemo(() => ruleLimitOptions(limitsView ? limitOptions(limitsView.providers, defaultLimitId) : [], limits.rules, defaultLimitId), [limitsView, limits.rules, defaultLimitId]);
  const limitIssues = limitsIssues(limits, id => limitOpts.find(o => o.id === id)?.label || id);
  const [maxRuntime, setMaxRuntime] = useState(routine ? (routine.maxRuntimeMin == null ? '' : String(routine.maxRuntimeMin)) : '60');
  const [closeSession, setCloseSession] = useState(routine ? routine.closeSession : true);
  const [test, setTest] = useState(routine ? routine.test : false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const cwd = dir === '__custom' ? customDir.trim() : dir;
  const cronOk = cron.trim().split(/\s+/).length === 5;
  const ok = NAME_RE.test(name.trim()) && cronOk && title.trim() && brief.trim() && machine && cwd.startsWith('/') && !limitIssues.length && !busy;

  const submit = async () => {
    if (!ok) return;
    setBusy(true); setErr(null);
    try {
      const body = {
        name: name.trim(), cron: cron.trim(),
        template: { title: title.trim(), brief: brief.trim(), machine, cwd, role: effRole || null, model: model || null, effort: effort || null, permissionMode: mode, worktree: worktree ? worktree === 'yes' : null },
        enabled, maxConcurrent: Number(maxConc) || 1, skipIfRunning: skipRunning, ...limitsPayload(limits), maxRuntimeMin: numOrNull(maxRuntime), closeSession, test,
      };
      const r = await api<{ routine: RoutineView }>(routine ? `/api/routines/${routine.id}/update` : '/api/routines', { body });
      toast(routine ? `Saved routine ${r.routine.name}` : `Created routine ${r.routine.name}`, 'ok');
      onSaved(r.routine);
      onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <Modal title={routine ? `Edit routine ${routine.name}` : 'New routine'} onClose={onClose} wide footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!ok} onClick={submit} data-testid="routine-save">{busy ? <span className="spinner" /> : null} {routine ? 'Save' : 'Create routine'}</button>
    </>}>
      <div className="split" style={{ gap: 12 }}>
        <label className="field"><span>Name</span>
          <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. morning-report" autoFocus={!routine} data-testid="routine-name" />
          <span className={name && !NAME_RE.test(name.trim()) ? 'hint err' : 'hint'}>2-60 characters: lowercase letters, digits, _ and -</span>
        </label>
        <label className="field"><span>Schedule (cron)</span>
          <input className="input mono" value={cron} onChange={e => setCron(e.target.value)} placeholder="0 7 * * 1-5" data-testid="routine-cron" />
          <span className={cron && !cronOk ? 'hint err' : 'hint'}>5 fields, {routine?.tz ? `time zone ${routine.tz}` : 'server time zone'}{routine && routine.cron === cron.trim() ? ` - ${routine.schedule}` : ''}</span>
        </label>
      </div>
      <label className="field"><span>Order title</span>
        <input className="input" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Morning report: repository status" data-testid="routine-title" />
      </label>
      <label className="field"><span>Brief</span>
        <textarea className="input" rows={5} value={brief} onChange={e => setBrief(e.target.value)} placeholder="What should be done on every run. The session gets this as its first message." data-testid="routine-brief" />
      </label>
      <div className="split" style={{ gap: 12 }}>
        <label className="field"><span>Machine</span>
          <select className="input" value={machine} onChange={e => { setMachine(e.target.value); setDir('__custom'); }} data-testid="routine-machine">
            {machineOpts.map(m => <option key={m} value={m}>{m}{online.some(x => x.name === m) ? '' : ' (offline)'}</option>)}
          </select>
        </label>
        <label className="field"><span>Role</span>
          <select className="input" value={effRole} onChange={e => setRole(e.target.value)} data-testid="routine-role">
            <option value="">no role</option>
            {roles.map(r => <option key={r.name} value={r.name} disabled={!!r.error} title={r.error || undefined}>{roleName(r, nameStyle)}{r.source === 'armory' ? ' (armory)' : ''}{r.error ? ' - cannot start' : ''}</option>)}
            {!roles.length && role && <option value={role}>{role}</option>}
          </select>
          {rolesLoading && <span className="hint">loading roles…</span>}
          {rolesErr && <span className="hint err">{rolesErr}</span>}
        </label>
      </div>
      {ri && <div className="role-info"><b>{ri.persona || ri.title ? roleName(ri, nameStyle) : ri.name}</b>{ri.persona || ri.title ? <span className="faint"> ({ri.name})</span> : null}: {ri.description} <span className="faint">Defaults: {ri.model || '?'}, effort {ri.effort || '?'}{ri.worktree ? ', separate git worktree' : ''}.</span></div>}
      <label className="field"><span>Directory</span>
        <select className="input" value={dir} onChange={e => setDir(e.target.value)} data-testid="routine-dir">
          {dirs.map(d => <option key={d.path} value={d.path}>{d.name} - {homeShort(d.path)}</option>)}
          <option value="__custom">other directory…</option>
        </select>
        {dir === '__custom' && <input className="input" style={{ marginTop: 6 }} placeholder="/home/dev/..." value={customDir} onChange={e => setCustomDir(e.target.value)} data-testid="routine-custom-dir" />}
      </label>
      <div className="split" style={{ gap: 12, gridTemplateColumns: '1fr 1fr 1fr 1fr' }}>
        <label className="field"><span>Model</span>
          <select className="input" value={model} onChange={e => setModel(e.target.value)} data-testid="routine-model">
            <option value="">{ri?.model ? `from role (${ri.model})` : 'default'}</option>
            {MODELS.map(x => <option key={x} value={x}>{x}</option>)}
            {model && !MODELS.includes(model) && <option value={model}>{model}</option>}
          </select>
        </label>
        <label className="field"><span>Effort</span>
          <select className="input" value={effort} onChange={e => setEffort(e.target.value)} data-testid="routine-effort">
            <option value="">{ri?.effort ? `from role (${ri.effort})` : 'default'}</option>
            {EFFORTS.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
        </label>
        <label className="field"><span>Permission mode</span>
          <select className="input" value={mode} onChange={e => setMode(e.target.value)} data-testid="routine-mode">{MODES.map(x => <option key={x} value={x}>{MODE_LABEL[x]}</option>)}</select>
        </label>
        <label className="field"><span>Worktree</span>
          <select className="input" value={worktree} onChange={e => setWorktree(e.target.value as '' | 'yes' | 'no')} data-testid="routine-worktree">
            <option value="">{ri ? (ri.worktree ? 'from role (yes)' : 'from role (no)') : 'from role'}</option>
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
      </div>
      <h3 className="dlg-sub">Run policies</h3>
      <div className="split" style={{ gap: 12 }}>
        <label className="field"><span>Max concurrent orders</span>
          <input className="input" type="number" min={1} max={10} value={maxConc} onChange={e => setMaxConc(e.target.value)} data-testid="routine-max-concurrent" />
        </label>
        <label className="field"><span>Max runtime (min)</span>
          <input className="input" type="number" min={1} max={1440} value={maxRuntime} onChange={e => setMaxRuntime(e.target.value)} placeholder="no limit" data-testid="routine-max-runtime" />
          <span className="hint">empty = no limit</span>
        </label>
      </div>
      <div className="rt-limits-wrap rt-limits-dlg"><LimitRules value={limits} onChange={setLimits} options={limitOpts} issues={limitIssues} /></div>
      <label className="check"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} data-testid="routine-enabled" /> <span>Enabled (runs on schedule)</span></label>
      <label className="check"><input type="checkbox" checked={skipRunning} onChange={e => setSkipRunning(e.target.checked)} data-testid="routine-skip-running" /> <span>Skip while the routine's previous order is still running</span></label>
      <label className="check"><input type="checkbox" checked={closeSession} onChange={e => setCloseSession(e.target.checked)} data-testid="routine-close-session" /> <span>End the session after the report <span className="faint">(result and usage stay in the order)</span></span></label>
      <label className="check"><input type="checkbox" checked={test} onChange={e => setTest(e.target.checked)} data-testid="routine-test" /> <span>Test routine (orders marked as test)</span></label>
      {err && <div className="warn"><div>{err}</div></div>}
    </Modal>
  );
}
