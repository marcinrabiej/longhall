// Session routine (0.15.0, routines v2): definition, prompt file in the armory, permissions and the run log.
// A run is a normal Longhall session (tmux) on the routine's machine with the prompt as its first message; the server
// follows it to the end of its first turn and stores usage, the last answer and the prompt version.
// 0.15.1: the environment of the run and the pre / post shell steps around the session (with their results in the log).
// #/routines/<id> edits a routine, #/routines/new creates one.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowLeft, Ban, CalendarClock, FileText, Gauge, History, Menu, Pause, Play, RotateCcw, Save, ShieldAlert, ShieldCheck, Trash2, ExternalLink, ChevronDown, ChevronRight, Terminal, Variable } from 'lucide-react';
import { api } from '../api';
import { onEvent, toast, useStore } from '../store';
import { go, href } from '../router';
import type { RoutineDetail, RoutineRun, RoutinePrompt, RoutineSession, RoutineStep, RoutineDeliverRecord, PlanLimitsView } from '../types';
import { cls, fmtPct, fmtTime, fmtTok, fmtUsd, homeShort, MODE_LABEL, shortModel } from '../util';
import { MODELS, EFFORTS, MODE_SHORT } from './SessionPanel';
import { getTreeState, subscribeTree, isCollapsed, toggleNode } from '../treeState';
import { confirmDialog } from './Dialog';
import { Markdown } from './Markdown';
import { Tip } from './Tip';
import { limitOptions } from '../limits';
import { resetUseFormOf, resetUseIssues, resetUsePayload, resetUseSummary, scheduleOk, RESET_USE_HOURS_MAX, type ResetUseForm } from '../routineLimits';
import { DEFAULT_LIMIT_ID, limitsFormOf, limitsIssues, limitsPayload, limitsSummary, retryPendingText, ruleLimitOptions, runLimitsText, type LimitRuleForm } from '../routineLimits';
import { LimitRules, Num } from './LimitRules';
import { useProfiles } from '../profiles';
import { RUN_RESULT_CLS, RUN_RESULT_LABEL, RULE_EXAMPLES, badRules, defaultPromptPath, fmtDuration, luBars, parseRules, promptDirty, rulesText, runDurationMs, shortSha, parseEnv, envText, stepLabel,
  joinSummary, generalSummary, policiesSummary, permissionsSummary, envSummary, stepsSummary, approvalChanges, deliverIssues, deliverLabel } from '../routines';

/**
 * 0.16.26: the dispatcher changed what runs outside Claude Code's permission checks (steps, allow rules, environment);
 * every run is skipped until the user approves this version here.
 */
function ApprovalCard({ r, busy, onApprove }: { r: RoutineDetail; busy: string; onApprove: () => void }) {
  const a = r.approval!;
  const changes = approvalChanges(a.before, r.session!);
  const who = String(a.changedBy || '').replace(/^service:/, '');
  return (
    <div className="rt-approval" data-testid="routine-approval">
      <div className="rt-approval-head">
        <ShieldAlert size={16} />
        <div className="grow">
          <b>The dispatcher{who ? ` (${who})` : ''} changed this routine - it does not run until you approve</b>
          <div className="faint">{fmtTime(a.changedAt)} · {a.fields.join(', ')}. Every run (schedule and "Run now") is skipped until then. You can also edit the routine below first.</div>
        </div>
        <button className="btn sm primary" disabled={!!busy} onClick={onApprove} data-testid="routine-approve">{busy === 'approve' ? <span className="spinner" /> : <ShieldCheck size={13} />} Approve</button>
      </div>
      {changes.length > 0 && <div className="rt-approval-list">
        {changes.map(c => (
          <div key={c.key} className="rt-approval-item" data-testid={`routine-approval-${c.key}`}>
            <div className="rt-approval-label">{c.label}</div>
            {c.block ? <>
              {c.was !== null && <pre className="rt-approval-was" aria-label="before">{c.was}</pre>}
              {c.now !== null && <pre className="rt-approval-now" aria-label="now">{c.now}</pre>}
            </> : <div className="mono"><span className="rt-approval-was-i">{c.was ?? 'none'}</span> → <span className="rt-approval-now-i">{c.now ?? 'none'}</span></div>}
          </div>
        ))}
      </div>}
    </div>
  );
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,59}$/;
/** 0.15.1: the server's limits for a step (agent/src/routinesteps.mts, server/src/routines.mts) */
const STEP_MAX = 8000;
/** modes a routine session can start in (bypassPermissions never; skip-permissions is the separate switch) */
const SESSION_MODES = ['default', 'acceptEdits', 'plan', 'auto'];
const numOrNull = (v: string): number | null => (v.trim() === '' ? null : Number(v.trim()));
const sumTokens = (t: Record<string, number> | null | undefined) => (t ? Object.values(t).reduce((a, b) => a + (Number(b) || 0), 0) : null);

interface Form {
  name: string; cron: string; tz: string; enabled: boolean; machine: string; dir: string; customDir: string; model: string; effort: string;
  mode: string; skip: boolean; allow: string; deny: string; armory: string; path: string; profile: string;
  maxConc: string; skipRunning: boolean; maxRuntime: string; maxAge: string; closeSession: boolean;
  /** 0.22.0: usage limit rules and the retry of a skipped run (hours, '' = off) */
  limitRules: LimitRuleForm[]; limitRetry: string;
  /** 0.26.15: a run before the limit resets */
  ru: ResetUseForm;
  /** 0.15.1 */
  env: string; pre: string; post: string; postAlways: boolean; stepTimeout: string;
  /** 0.29.0: delivery of the post step's message to a session (empty session = none) */
  delMachine: string; delSession: string; delFile: string; delKind: string;
}

function formOf(r: RoutineDetail | null, firstMachine: string): Form {
  const s = r?.session;
  const lim = limitsFormOf(r);
  return {
    name: r?.name || '', cron: r?.cron || '', tz: r?.tz || '', enabled: r ? r.enabled : true,
    machine: s?.machine || firstMachine, dir: s?.cwd || '', customDir: s?.cwd || '', model: s?.model || '', effort: s?.effort || '',
    mode: s?.permissionMode && SESSION_MODES.includes(s.permissionMode) ? s.permissionMode : 'default', skip: !!s?.skipPermissions,
    profile: s?.profile || '',
    allow: rulesText(s?.allowedTools), deny: rulesText(s?.disallowedTools), armory: s?.prompt.armory || '', path: s?.prompt.path || '',
    maxConc: String(r?.maxConcurrent ?? 1), skipRunning: r ? r.skipIfRunning : true, limitRules: lim.rules, limitRetry: lim.retry, ru: resetUseFormOf(r),
    maxRuntime: r ? (r.maxRuntimeMin == null ? '' : String(r.maxRuntimeMin)) : '30', maxAge: r?.maxAgeHours == null ? '' : String(r.maxAgeHours),
    closeSession: r ? r.closeSession : true,
    env: envText(s?.env), pre: s?.pre || '', post: s?.post || '', postAlways: !!s?.postAlways, stepTimeout: String(s?.stepTimeoutMin ?? 15),
    delMachine: s?.deliver?.machine || '', delSession: s?.deliver?.sessionId || '', delFile: s?.deliver?.file || '', delKind: s?.deliver?.kind || 'result',
  };
}

/** Cron input preview: the description and the next 5 runs (server-side, the routine's time zone). */
function useCronPreview(cron: string, tz: string) {
  const [p, setP] = useState<{ ok: boolean; schedule: string | null; next: string[]; error: string | null; tz: string } | null>(null);
  useEffect(() => {
    const c = cron.trim();
    if (!c) { setP(null); return; }
    let alive = true;
    const t = setTimeout(() => {
      api<any>(`/api/routines/cron?cron=${encodeURIComponent(c)}${tz.trim() ? `&tz=${encodeURIComponent(tz.trim())}` : ''}`).then(x => alive && setP(x), e => alive && setP({ ok: false, schedule: null, next: [], error: e.message, tz }));
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [cron, tz]);
  return p;
}

function LuChart({ runs }: { runs: RoutineRun[] }) {
  const H = 64, W = 8, GAP = 3;
  const { bars, maxLu } = luBars(runs, H);
  if (!bars.length) return <div className="faint">No runs with usage yet.</div>;
  const width = bars.length * (W + GAP);
  return (
    <div className="rt-chart" data-testid="routine-lu-chart">
      <div className="rt-chart-axis"><span>{fmtTok(maxLu)} LU</span><span>0</span></div>
      <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label="LU per run">
        {bars.map((b, i) => <rect key={b.id} x={i * (W + GAP)} y={H - b.h} width={W} height={b.h} rx={2} className={cls('rt-bar', RUN_RESULT_CLS[b.result])}><title>{`${fmtTime(b.at)}: ${fmtTok(b.lu)} LU (${RUN_RESULT_LABEL[b.result] || b.result})`}</title></rect>)}
      </svg>
    </div>
  );
}

/** 0.29.0: the chip of a run's delivery to a session. */
function DeliverChip({ x }: { x: RoutineDeliverRecord | null | undefined }) {
  const l = deliverLabel(x);
  if (!l) return null;
  return <span className={cls('rres', l.cls)} title={x?.error || x?.note || `to ${x?.target}`} data-testid="routine-run-deliver">deliver {l.text}</span>;
}

function DeliverOutput({ x }: { x: RoutineDeliverRecord | null | undefined }) {
  if (!x) return null;
  const l = deliverLabel(x);
  return (
    <div className="rt-step-out" data-testid="routine-run-deliver-output">
      <div className="muted">delivery · {l?.text} · {x.target} ({x.kind}){x.chars != null ? ` · ${x.chars} characters` : ''}</div>
      {x.path && <div className="mono">{x.path}</div>}
      {x.error && <div className="err">{x.error}</div>}
      {x.note && <div className="faint">{x.note}</div>}
    </div>
  );
}

/** One step's chip in the run log (exit code and duration; colour by the outcome). */
function StepChip({ name, x }: { name: string; x: RoutineStep | null | undefined }) {
  const l = stepLabel(x);
  if (!l) return null;
  return <span className={cls('rres', l.cls)} title={x?.error || `${name} step${x?.startedAt ? ` started ${fmtTime(x.startedAt)}` : ''}`}>{name} {l.text}</span>;
}

function StepOutput({ name, x }: { name: string; x: RoutineStep | null | undefined }) {
  if (!x) return null;
  const l = stepLabel(x);
  return (
    <div className="rt-step-out" data-testid={`routine-run-${name}-output`}>
      <div className="muted">{name} step · {l?.text}{x.truncated ? ' · last 8 KB' : ''}</div>
      {x.error && <div className="err">{x.error}</div>}
      {x.output ? <pre className="mono">{x.output}</pre> : !x.error && <div className="faint">no output</div>}
    </div>
  );
}

function RunRow({ x }: { x: RoutineRun }) {
  const [open, setOpen] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const hasSteps = !!(x.steps?.pre || x.steps?.post);
  const u = x.usage;
  const tok = sumTokens(u?.tokens as any);
  return (
    <>
      <tr data-testid="routine-run-row" data-result={x.result}>
        <td title={x.at}>{fmtTime(x.startedAt || x.at)}</td>
        <td>{x.trigger === 'reset' ? 'before reset' : x.trigger}</td>
        <td><span className={cls('rres', RUN_RESULT_CLS[x.result])}>{RUN_RESULT_LABEL[x.result] || x.resultLabel || x.result}</span>{x.reason || x.data?.limits?.length ? <Tip text={[x.reason, runLimitsText(x.data?.limits)].filter(Boolean).join(' · ')} /> : null}</td>
        <td className="num">{x.result === 'running' ? <span className="spinner" /> : fmtDuration(runDurationMs(x))}</td>
        <td className="num">{u ? <span title={u.model ? shortModel(u.model) : ''}>{fmtTok(tok)} · {fmtTok(u.lu)} LU · {fmtPct(u.pctWeekLu)}</span> : '-'}{u && u.usd ? <span className="faint"> · {fmtUsd(u.usd)}</span> : null}</td>
        <td className="mono">{x.promptSha ? <span title={x.promptSha}>{shortSha(x.promptSha)}</span> : '-'}{x.promptSource ? <span className={cls('faint', x.promptSource === 'snapshot' && 'rt-snap')}> {x.promptSource}</span> : null}</td>
        <td>{hasSteps ? <button className="btn ghost sm rt-steps-btn" onClick={() => setStepsOpen(!stepsOpen)} aria-expanded={stepsOpen} title="Show the steps' output" data-testid="routine-run-steps">{stepsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<StepChip name="pre" x={x.steps?.pre} /><StepChip name="post" x={x.steps?.post} /><DeliverChip x={x.steps?.deliver} /></button> : <span className="faint">-</span>}</td>
        <td>{x.summary ? <button className="btn ghost sm" onClick={() => setOpen(!open)} aria-expanded={open} data-testid="routine-run-summary">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} summary</button> : <span className="faint">-</span>}</td>
        <td>{x.sessionId && x.machine ? <a href={href.session(x.machine, x.sessionId)} title={`${x.machine} · ${x.sessionId}`}><ExternalLink size={13} /> session</a> : x.orderId ? <a href={href.order(x.orderId)}>#{x.orderId}</a> : ''}</td>
      </tr>
      {stepsOpen && hasSteps && <tr className="rt-summary-row"><td colSpan={9}><div className="rt-steps-out"><StepOutput name="pre" x={x.steps?.pre} /><StepOutput name="post" x={x.steps?.post} /><DeliverOutput x={x.steps?.deliver} /></div></td></tr>}
      {open && x.summary && <tr className="rt-summary-row"><td colSpan={9}><div className="rt-summary"><Markdown text={x.summary} /></div></td></tr>}
    </>
  );
}

/**
 * Collapsible section of the routine editor (0.15.4, the session panel's Section pattern): a named header with a
 * one-line summary of its values while collapsed, a dot for unsaved changes and a count of problems to fix. The open
 * state is remembered in the browser (treeState, key `routine:<id>`, shared by all routines); a new routine keeps it
 * locally (`local`) so the remembered layout of existing routines is not changed by filling in a new one.
 */
function RtSection({ id, icon, title, summary, open = false, local = false, dirty = false, errors = 0, danger = false, actions, testId, children }: {
  id: string; icon: ReactNode; title: string; summary: string; open?: boolean; local?: boolean; dirty?: boolean; errors?: number; danger?: boolean;
  actions?: ReactNode; testId: string; children: ReactNode;
}) {
  const st = useSyncExternalStore(subscribeTree, getTreeState);
  const [localOpen, setLocalOpen] = useState(open);
  const key = `routine:${id}`;
  const closed = local ? !localOpen : isCollapsed(st, key, !open);
  const toggle = () => (local ? setLocalOpen(o => !o) : toggleNode(key, !open));
  return (
    <section className={cls('rt-sec', closed && 'closed', danger && 'danger')} data-testid={testId} data-open={closed ? '0' : '1'}>
      <div className="rt-sec-head">
        <button type="button" className="rt-sec-t" aria-expanded={!closed} aria-controls={`rt-sec-${id}`} onClick={toggle} data-testid={`${testId}-toggle`}>
          <ChevronRight size={15} className="chev" />
          <span className="rt-sec-ic">{icon}</span>
          <span className="rt-sec-name">{title}</span>
          {dirty && <span className="rt-dot" title="unsaved changes" />}
          <span className="rt-sec-sum" title={summary}>{summary}</span>
        </button>
        {errors > 0 && <span className="rt-sec-err" data-testid={`${testId}-errors`}>{errors} to fix</span>}
        {actions && <div className="rt-sec-actions">{actions}</div>}
      </div>
      {!closed && <div className="rt-sec-body" id={`rt-sec-${id}`}>{children}</div>}
    </section>
  );
}

/** A switch row: title and a one-line explanation (the checkbox keeps its test id). */
function Toggle({ checked, onChange, title, desc, disabled, testId }: { checked: boolean; onChange: (v: boolean) => void; title: string; desc?: string; disabled?: boolean; testId: string }) {
  return (
    <label className={cls('rt-opt', checked && 'on', disabled && 'dis')}>
      <span className="rt-switch-wrap"><input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} data-testid={testId} /><span className="rt-switch" aria-hidden /></span>
      <span className="rt-opt-t"><b>{title}</b>{desc && <span className="rt-opt-d">{desc}</span>}</span>
    </label>
  );
}

export function RoutinePage({ id, onMenu }: { id: number | 'new'; onMenu: () => void }) {
  const isNew = id === 'new';
  const tree = useStore(s => s.tree);
  const online = tree.filter(m => m.status === 'online');
  const [r, setR] = useState<RoutineDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [f, setF] = useState<Form>(() => formOf(null, online[0]?.name || ''));
  const pfs = useProfiles(); // 0.24.0: account profiles of the routine's machine
  const [base, setBase] = useState<string>(''); // JSON of the form as loaded / saved (dirty check)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF(x => ({ ...x, [k]: v }));
  const [busy, setBusy] = useState('');
  /** 0.16.28: the last refused save, shown in the save bar until the form changes (a 10 s toast was easy to miss) */
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<RoutinePrompt | null>(null);
  const [promptErr, setPromptErr] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [savedText, setSavedText] = useState<string | null>(isNew ? '' : null);
  const [armories, setArmories] = useState<{ name: string; node: string | null; autoCommit: boolean }[] | null>(null);
  const [limitsView, setLimitsView] = useState<PlanLimitsView | null>(null);
  const loaded = useRef(false);

  const load = () => {
    if (isNew) return;
    api<{ routine: RoutineDetail }>(`/api/routines/${id}`).then(x => {
      setR(x.routine); setErr(null);
      if (!loaded.current) { loaded.current = true; const fo = formOf(x.routine, ''); setF(fo); setBase(JSON.stringify(fo)); }
    }, e => setErr(e.message));
  };
  const loadPrompt = () => {
    if (isNew) return;
    api<RoutinePrompt>(`/api/routines/${id}/prompt`).then(p => { setPrompt(p); setPromptErr(null); setText(p.content || ''); setSavedText(p.content || ''); }, e => setPromptErr(e.message));
  };
  useEffect(() => {
    load(); loadPrompt();
    api<{ armories: any[] }>('/api/armory').then(x => setArmories((x.armories || []).map(a => ({ name: a.name, node: a.node ?? null, autoCommit: !!a.autoCommit }))), () => setArmories([]));
    api<PlanLimitsView>('/api/limits/all').then(setLimitsView, () => {});
    if (isNew) setBase(JSON.stringify(formOf(null, online[0]?.name || '')));
    const off = onEvent(ev => { if (ev.type === 'routine' && ev.routine?.id === id) load(); else if (ev.type === 'routine.removed' && ev.id === id) go('#/routines'); });
    return () => { off(); };
  }, [id]); // eslint-disable-line
  // a running run: refresh the log until it ends (the routine event comes at the end anyway)
  useEffect(() => {
    if (!r?.runs.some(x => x.result === 'running')) return;
    const t = setInterval(load, 15e3);
    return () => clearInterval(t);
  }, [r?.runs]); // eslint-disable-line
  // new routine: armory defaults to the first one (the personal armory usually), machine to the first online one
  useEffect(() => { if (isNew && armories?.length && !f.armory) set('armory', armories[0].name); }, [armories]); // eslint-disable-line
  useEffect(() => { if (isNew && !f.machine && online[0]) set('machine', online[0].name); }, [online.length]); // eslint-disable-line

  const preview = useCronPreview(f.cron, f.tz);
  const mnode = tree.find(m => m.name === f.machine);
  const dirs = useMemo(() => (mnode?.dirs || []).filter(d => d.path.startsWith('/')), [mnode]);
  const machineOpts = useMemo(() => { const xs = online.map(m => m.name); if (f.machine && !xs.includes(f.machine)) xs.push(f.machine); return xs; }, [online, f.machine]);
  const dirSel = dirs.some(d => d.path === f.dir) ? f.dir : '__custom';
  const cwd = dirSel === '__custom' ? f.customDir.trim() : f.dir;
  const allow = parseRules(f.allow), deny = parseRules(f.deny);
  const bad = [...badRules(allow), ...badRules(deny)];
  const envP = parseEnv(f.env);
  const stepTimeout = Number(f.stepTimeout);
  const stepsBad = [f.pre.length > STEP_MAX && `Pre: up to ${STEP_MAX} characters`, f.post.length > STEP_MAX && `Post: up to ${STEP_MAX} characters`,
    !(Number.isInteger(stepTimeout) && stepTimeout >= 1 && stepTimeout <= 240) && 'Step timeout: 1-240 minutes',
    ...deliverIssues({ machine: f.delMachine, session: f.delSession, file: f.delFile, post: f.post })].filter(Boolean) as string[];
  // 0.29.0: running Longhall sessions of the delivery's machine, offered by name and id
  const delSessions = useMemo(() => (tree.find(m => m.name === f.delMachine)?.dirs || []).flatMap(d => d.sessions).filter((x: any) => x.managed && !x.adopted && x.state !== 'ended'), [tree, f.delMachine]);
  const defaultLimitId = limitsView?.defaultLimitId || DEFAULT_LIMIT_ID;
  const limitOpts = useMemo(() => ruleLimitOptions(limitsView ? limitOptions(limitsView.providers, defaultLimitId) : [], [...f.limitRules, { limitId: f.ru.limitId }], defaultLimitId), [limitsView, f.limitRules, f.ru.limitId, defaultLimitId]);
  const limitsF = { rules: f.limitRules, retry: f.limitRetry };
  const limitIssues = limitsIssues(limitsF, id => limitOpts.find(o => o.id === id)?.label || id);
  const ruIssues = resetUseIssues(f.ru);

  const defDirty = JSON.stringify(f) !== base;
  const baseF = useMemo<Form | null>(() => { try { return base ? JSON.parse(base) : null; } catch { return null; } }, [base]);
  const pDirty = promptDirty(text, savedText);
  const ok = NAME_RE.test(f.name.trim()) && preview?.ok !== false && scheduleOk(f.cron, f.ru) && !ruIssues.length && !!f.machine && cwd.startsWith('/') && !!f.armory && !bad.length && !envP.errors.length && !stepsBad.length && !limitIssues.length && (!isNew || !!text.trim());
  /** 0.16.28: why "Create routine" / "Save routine" is greyed out - a disabled button said nothing */
  const missing = [
    !NAME_RE.test(f.name.trim()) && 'name (2-60 characters: a-z, 0-9, _ and -)',
    !scheduleOk(f.cron, f.ru) ? (f.cron.trim() ? 'schedule (5 cron fields)' : 'schedule (5 cron fields, or Use what\'s left before the reset)') : preview?.ok === false && 'a valid schedule',
    ruIssues.length > 0 && 'valid Before the reset values',
    !f.machine && 'machine',
    !cwd.startsWith('/') && 'directory (an absolute path)',
    !f.armory && 'armory for the prompt',
    isNew && !text.trim() && 'prompt text',
    bad.length > 0 && 'valid permission rules',
    envP.errors.length > 0 && 'valid environment variables',
    stepsBad.length > 0 && 'valid steps',
    limitIssues.length > 0 && 'valid usage limits',
  ].filter(Boolean) as string[];
  useEffect(() => { setSaveErr(null); }, [JSON.stringify(f), text]); // eslint-disable-line

  // unsaved changes: leaving the page (reload, close) asks the browser; Back asks here
  useEffect(() => {
    if (!defDirty && !pDirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [defDirty, pDirty]);
  const back = async () => {
    if (defDirty || pDirty) {
      const c = await confirmDialog({ title: 'Leave without saving?', body: `${pDirty ? 'The prompt' : 'The routine'}${pDirty && defDirty ? ' and the routine settings have' : ' has'} unsaved changes.`, confirmLabel: 'Leave', danger: true });
      if (!c.ok) return;
    }
    go('#/routines');
  };

  const body = () => ({
    name: f.name.trim(), cron: f.cron.trim(), tz: f.tz.trim() || null, enabled: f.enabled,
    session: {
      machine: f.machine, cwd, model: f.model || null, effort: f.effort || null, permissionMode: f.mode, skipPermissions: f.skip, profile: f.profile || null,
      allowedTools: allow, disallowedTools: deny, prompt: { armory: f.armory, ...(f.path.trim() ? { path: f.path.trim() } : {}) },
      env: envP.env, pre: f.pre.trim() ? f.pre : null, post: f.post.trim() ? f.post : null, postAlways: f.postAlways, stepTimeoutMin: stepTimeout,
      deliver: f.delSession.trim() && f.post.trim() ? { machine: f.delMachine.trim(), sessionId: f.delSession.trim(), file: f.delFile.trim() || null, kind: f.delKind || 'result' } : null,
    },
    maxConcurrent: Number(f.maxConc) || 1, skipIfRunning: f.skipRunning, ...limitsPayload(limitsF), ...resetUsePayload(f.ru), maxRuntimeMin: numOrNull(f.maxRuntime), maxAgeHours: numOrNull(f.maxAge), closeSession: f.closeSession,
  });

  const save = async () => {
    if (!ok) return;
    setBusy('save');
    try {
      const x = await api<{ routine: RoutineDetail }>(isNew ? '/api/routines' : `/api/routines/${id}/update`, { body: body() });
      if (isNew) {
        // the prompt file goes to the armory right after the routine exists
        try { await api(`/api/routines/${x.routine.id}/prompt`, { body: { content: text } }); }
        catch (e: any) { toast(`Routine created, but the prompt was not saved: ${e.message}`, 'error', 12000); }
        setBase(JSON.stringify(f)); setSavedText(text);
        toast(`Created routine ${x.routine.name}`, 'ok');
        go(href.routine(x.routine.id));
        return;
      }
      setR(x.routine);
      const fo = formOf(x.routine, '');
      setF(fo); setBase(JSON.stringify(fo));
      toast(`Saved routine ${x.routine.name}`, 'ok');
    } catch (e: any) { setSaveErr(e.message); toast(e.message, 'error', 10000); } finally { setBusy(''); }
  };

  const savePrompt = async () => {
    if (isNew || !text.trim()) return;
    setBusy('prompt');
    try {
      const x = await api<{ sha: string; readAt: string; commit: any; routine: RoutineDetail }>(`/api/routines/${id}/prompt`, { body: { content: text } });
      setSavedText(text);
      setPrompt(p => (p ? { ...p, content: text, sha: x.sha, readAt: x.readAt, source: 'file', exists: true } : p));
      setR(x.routine);
      toast(`Prompt saved (${shortSha(x.sha)})${x.commit?.committed ? ', committed' : ''}`, 'ok');
    } catch (e: any) { toast(e.message, 'error', 10000); } finally { setBusy(''); }
  };

  const toggleSkip = async (on: boolean) => {
    if (!on) { set('skip', false); return; }
    const c = await confirmDialog({
      title: 'Skip all permission checks?', danger: true, confirmLabel: 'Skip permissions',
      body: <>Every run of <b>{f.name || 'this routine'}</b> will start with <code>--dangerously-skip-permissions</code>: Claude runs any tool and command without asking, including deleting files and network calls, as your user on {f.machine || 'the machine'}. Only the scheduler can start such a session; the dispatcher cannot write to it.</>,
      requireCheck: 'I understand that this routine runs without any permission prompt',
    });
    if (c.ok) set('skip', true);
  };

  const run = async () => {
    if (isNew) return;
    setBusy('run');
    try {
      const x = await api<{ run: { result: string; reason: string | null; sessionId?: string | null; machine?: string }; routine: RoutineDetail }>(`/api/routines/${id}/run`, { body: {} });
      setR(x.routine);
      const label = RUN_RESULT_LABEL[x.run.result] || x.run.result;
      toast(`Routine ${f.name}: ${label}${x.run.reason ? ` - ${x.run.reason}` : ''}`, x.run.result === 'running' ? 'ok' : x.run.result.includes('fail') ? 'error' : 'info', 8000);
    } catch (e: any) { toast(e.message, 'error', 9000); } finally { setBusy(''); }
  };
  const toggle = async () => {
    if (!r) return;
    setBusy('toggle');
    try { const x = await api<{ routine: RoutineDetail }>(`/api/routines/${id}/${r.enabled ? 'disable' : 'enable'}`, { body: {} }); load(); set('enabled', x.routine.enabled); setBase(b => { try { return JSON.stringify({ ...JSON.parse(b), enabled: x.routine.enabled }); } catch { return b; } }); toast(`Routine ${r.name} ${x.routine.enabled ? 'enabled' : 'disabled'}`, 'ok'); }
    catch (e: any) { toast(e.message, 'error', 9000); } finally { setBusy(''); }
  };
  // 0.16.26: approve the dispatcher's steps, allow rules and environment (the version on screen - a newer change is refused)
  const approve = async () => {
    if (!r?.approval) return;
    const c = await confirmDialog({ title: `Approve the dispatcher's changes of ${r.name}?`, warn: true, confirmLabel: 'Approve',
      body: <>The routine will run these steps, allow rules and environment on <b>{r.session?.machine}</b> as your user, without asking - on its schedule and on "Run now".</> });
    if (!c.ok) return;
    setBusy('approve');
    try { const x = await api<{ routine: RoutineDetail }>(`/api/routines/${id}/approve`, { body: { changedAt: r.approval.changedAt } }); setR(x.routine); toast(`Approved: routine ${r.name} runs again`, 'ok'); }
    catch (e: any) { toast(e.message, 'error', 10000); load(); } finally { setBusy(''); }
  };
  const remove = async () => {
    if (!r) return;
    const c = await confirmDialog({ title: `Delete routine ${r.name}?`, body: <>The routine stops running and its run log is deleted. The prompt file <span className="mono">{r.prompt?.armory}:{r.prompt?.path}</span> and the sessions' conversations stay.</>, confirmLabel: 'Delete routine', danger: true });
    if (!c.ok) return;
    setBusy('delete');
    try { await api(`/api/routines/${id}/delete`, { body: {} }); setBase(JSON.stringify(f)); setSavedText(text); toast(`Routine ${r.name} deleted`, 'ok'); go('#/routines'); }
    catch (e: any) { toast(e.message, 'error', 9000); setBusy(''); }
  };

  if (err) return <div className="page"><div className="page-inner"><div className="warn"><div>{err}</div></div><a href="#/routines">Back to routines</a></div></div>;
  if (!isNew && !r) return <div className="page"><div className="page-inner"><span className="spinner" /></div></div>;
  if (r && r.kind !== 'session') return <div className="page"><div className="page-inner"><div className="warn"><div>Routine {r.name} creates orders - edit it on the routines page.</div></div><a href="#/routines">Back to routines</a></div></div>;
  const armory = armories?.find(a => a.name === f.armory);
  const running = r?.runs.filter(x => x.result === 'running').length || 0;
  const promptPath = f.path.trim() || r?.prompt?.path || defaultPromptPath(f.name.trim());
  const sha = prompt?.sha || r?.prompt?.sha || null;

  // 0.15.4: what each collapsed section shows in one line, which ones have unsaved changes and what needs fixing
  const secDirty = (keys: (keyof Form)[]) => !isNew && !!baseF && keys.some(k => JSON.stringify(f[k]) !== JSON.stringify(baseF[k]));
  const cronBad = !!f.cron.trim() && (f.cron.trim().split(/\s+/).length !== 5 || preview?.ok === false);
  const dirBad = !!f.machine && !cwd.startsWith('/') && (!isNew || dirSel !== '__custom' || !!f.customDir.trim());
  const generalErr = [!!f.name.trim() && !NAME_RE.test(f.name.trim()), cronBad, !isNew && !f.machine, dirBad].filter(Boolean).length + ruIssues.length;
  const cronSched = f.cron.trim() && preview?.ok ? preview.schedule : (f.cron.trim() === r?.cron ? r?.schedule : null);
  const ruSum = f.ru.on ? resetUseSummary({ limitId: f.ru.limitId, hours: f.ru.hours, below: f.ru.below }, defaultLimitId) : '';
  const promptErr0 = !isNew && !!prompt && !prompt.exists ? 1 : 0;
  const sum = {
    general: generalSummary({ schedule: !f.cron.trim() && f.ru.on ? `only ${ruSum}` : [cronSched || f.cron.trim() || null, ruSum].filter(Boolean).join(' + ') || null, cron: f.cron, machine: f.machine, dir: homeShort(cwd), model: f.model, effort: f.effort }),
    policies: policiesSummary({ ...f, limits: limitsSummary(f.limitRules, f.limitRetry, defaultLimitId) }),
    permissions: permissionsSummary({ modeLabel: MODE_SHORT[f.mode] || f.mode, skip: f.skip, allowed: allow.length, denied: deny.length }),
    environment: envSummary(Object.keys(envP.env)),
    steps: stepsSummary({ pre: f.pre, post: f.post, postAlways: f.postAlways, timeoutMin: f.stepTimeout, deliverTo: f.delSession.trim() ? (delSessions.find((x: any) => x.sessionId === f.delSession.trim())?.name || f.delSession.trim().slice(0, 36)) : '' }),
    prompt: joinSummary([`${f.armory || 'no armory'}:${promptPath}`, sha && shortSha(sha), !isNew && text.trim() ? `${text.split('\n').length} lines` : null]),
    runs: r ? joinSummary([running ? `${running} running now` : null, r.nextRunAt ? `next ${fmtTime(r.nextRunAt)}` : r.enabled ? 'no next run' : 'not on schedule', `last ok ${r.lastOkAt ? fmtTime(r.lastOkAt) : 'never'}`, r.usage7d?.runs ? `7 days: ${r.usage7d.runs} run${r.usage7d.runs === 1 ? '' : 's'}, ${fmtTok(r.usage7d.lu)} LU` : '7 days: no runs']) : '',
  };

  return (
    <div className="page" data-testid="routine-page"><div className="page-inner rt-page">
      <div className="row rt-head">
        <button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button>
        <button className="btn ghost icon sm" onClick={back} title="Back to routines" data-testid="routine-back"><ArrowLeft size={16} /></button>
        <div className="grow rt-title">
          <div className="rt-eyebrow"><a href="#/routines" onClick={e => { e.preventDefault(); back(); }}>Routines</a> / session routine</div>
          <h1>{isNew ? 'New routine' : r!.name}</h1>
        </div>
        {r && <div className="rcard-actions rt-actions">
          <button className="btn sm" disabled={!!busy || defDirty} onClick={run} title={defDirty ? 'Save the routine first' : 'Start a run now (the same policies as the schedule)'} data-testid="routine-run">{busy === 'run' ? <span className="spinner" /> : <Play size={13} />} Run now</button>
          <button className="btn sm" disabled={!!busy} onClick={toggle} data-testid="routine-toggle">{busy === 'toggle' ? <span className="spinner" /> : r.enabled ? <Pause size={13} /> : <Play size={13} />} {r.enabled ? 'Disable' : 'Enable'}</button>
          <button className="btn sm danger" disabled={!!busy} onClick={remove} data-testid="routine-delete"><Trash2 size={13} /> Delete</button>
        </div>}
      </div>
      <div className="rt-sub">
        {r && <span className={cls('chip', r.enabled ? 'on' : 'off')}>{r.enabled ? 'enabled' : 'disabled'}</span>}
        {r?.session?.skipPermissions && <span className="chip bad"><ShieldAlert size={11} /> skips permissions</span>}
        {r?.approval && <span className="chip warn" data-testid="routine-approval-chip"><ShieldAlert size={11} /> awaiting your approval</span>}
        {r && String(r.createdBy || '').startsWith('service:') && <span className="chip">created by the dispatcher</span>}
        {running > 0 && <span className="chip run"><span className="spinner" /> running</span>}
        <span className="rt-lead">Every run is a Longhall session{f.machine ? <> on <b>{f.machine}</b></> : null}: the prompt is its first message; when Claude ends the first turn, usage and the last answer are stored{f.closeSession ? ' and the session is ended' : ''}.</span>
      </div>

      {r?.limitRetry && <div className="rt-retry" data-testid="routine-retry-pending"><RotateCcw size={14} /><span>{retryPendingText(r.limitRetry, fmtTime)}</span></div>}

      {r?.approval && r.session && <ApprovalCard r={r} busy={busy} onApprove={approve} />}

      <RtSection id="general" local={isNew} open={isNew} icon={<CalendarClock size={15} />} title="Schedule & session" summary={sum.general} dirty={secDirty(['name', 'cron', 'tz', 'ru', 'machine', 'dir', 'customDir', 'model', 'effort'])} errors={generalErr} testId="routine-general">
        <div className="rt-grid rt-grid-name">
          <label className="field"><span>Name</span>
            <input className="input" value={f.name} onChange={e => set('name', e.target.value)} placeholder="e.g. support-round" autoFocus={isNew} data-testid="routine-name" />
            <span className={f.name && !NAME_RE.test(f.name.trim()) ? 'hint err' : 'hint'}>2-60 characters: a-z, 0-9, _ and -</span>
          </label>
          <label className="field"><span>Schedule (cron)</span>
            <input className="input mono" value={f.cron} onChange={e => set('cron', e.target.value)} placeholder="*/30 7-18 * * 1-5" data-testid="routine-cron" />
            <span className="hint">minute, hour, day of month, month, day of week</span>
          </label>
          <label className="field"><span>Time zone</span>
            <input className="input" value={f.tz} onChange={e => set('tz', e.target.value)} placeholder={r?.tz || preview?.tz || 'server'} data-testid="routine-tz" />
            <span className="hint">empty: the server's</span>
          </label>
        </div>
        <div className={cls('rt-cron', preview && !preview.ok && 'bad')} data-testid="routine-cron-preview">
          <CalendarClock size={14} />
          <div>
            {!f.cron.trim() ? <span className="faint">{f.ru.on ? 'No schedule: the routine runs only before the reset.' : 'Type a cron expression to see when the routine runs.'}</span>
              : !preview ? <span className="spinner" />
              : !preview.ok ? <span className="err">{preview.error}</span>
              : <><b>{preview.schedule}</b> <span className="faint">({preview.tz})</span>{preview.next.length ? <div className="rt-next">{preview.next.map(x => <span key={x}>{fmtTime(x)}</span>)}</div> : <span className="muted"> · never runs</span>}</>}
          </div>
        </div>
        {/* 0.26.15 (owner, 6.12): use what is left of a limit before it resets */}
        <div className="rt-reset" data-testid="routine-reset-use">
          <div className="rt-opts">
            <Toggle checked={f.ru.on} onChange={v => set('ru', { ...f.ru, on: v })} title="Use what's left before the reset" desc="One extra run in each limit window, when the limit resets soon and is still below the %. Leave the schedule empty to run only then." testId="routine-reset-toggle" />
          </div>
          {f.ru.on && <div className="rt-grid rt-grid-3">
            <label className="field"><span>Limit</span>
              <select className="input" value={f.ru.limitId} onChange={e => set('ru', { ...f.ru, limitId: e.target.value })} data-testid="routine-reset-limit">
                {limitOpts.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <span className="hint">the limit whose reset counts</span>
            </label>
            <label className="field"><span>Resets within</span>
              <Num value={f.ru.hours} onChange={v => set('ru', { ...f.ru, hours: v })} min={1} max={RESET_USE_HOURS_MAX} step={1} unit="h" testId="routine-reset-hours" />
              <span className="hint">start this long before the reset</span>
            </label>
            <label className="field"><span>Used below</span>
              <Num value={f.ru.below} onChange={v => set('ru', { ...f.ru, below: v })} min={1} max={99} step={1} unit="%" testId="routine-reset-below" />
              <span className="hint">only while this much is unused</span>
            </label>
          </div>}
          {ruIssues.length > 0 && <div className="rt-limit-errs" role="alert" data-testid="routine-reset-errors">{ruIssues.map(x => <div key={x}>{x}</div>)}</div>}
          {f.ru.on && r?.resetUseLast && <span className="hint" data-testid="routine-reset-last">Last run before the reset at {fmtTime(r.resetUseLast)}</span>}
        </div>
        <div className="rt-grid">
          <label className="field"><span>Machine</span>
            <select className="input" value={f.machine} onChange={e => setF(x => ({ ...x, machine: e.target.value, dir: '', customDir: x.customDir }))} data-testid="routine-machine">
              {!f.machine && <option value="">choose a machine</option>}
              {machineOpts.map(m => <option key={m} value={m}>{m}{online.some(x => x.name === m) ? '' : ' (offline)'}</option>)}
            </select>
          </label>
          {(pfs.byMachine[f.machine] || []).length > 1 && <label className="field"><span>Account</span>
            <select className="input" value={f.profile} onChange={e => setF(x => ({ ...x, profile: e.target.value }))} data-testid="routine-account">
              {(pfs.byMachine[f.machine] || []).map(p => <option key={p.id} value={p.isDefault ? '' : p.id}>{p.name}{p.isDefault ? ' (this machine\'s own logins)' : ''}</option>)}
            </select>
          </label>}
          <label className="field"><span>Directory</span>
            <select className="input" value={dirSel} onChange={e => set('dir', e.target.value === '__custom' ? '' : e.target.value)} data-testid="routine-dir">
              {dirs.map(d => <option key={d.path} value={d.path}>{d.name} - {homeShort(d.path)}{d.configured ? '' : ' (from sessions)'}</option>)}
              <option value="__custom">other directory…</option>
            </select>
            {dirSel === '__custom' && <input className="input mono" style={{ marginTop: 6 }} placeholder="/home/dev/..." value={f.customDir} onChange={e => set('customDir', e.target.value)} data-testid="routine-custom-dir" />}
          </label>
          <label className="field"><span>Model</span>
            <select className="input" value={f.model} onChange={e => set('model', e.target.value)} data-testid="routine-model">
              <option value="">default</option>
              {MODELS.map(x => <option key={x} value={x}>{x}</option>)}
              {f.model && !MODELS.includes(f.model) && <option value={f.model}>{f.model}</option>}
            </select>
          </label>
          <label className="field"><span>Effort</span>
            <select className="input" value={f.effort} onChange={e => set('effort', e.target.value)} data-testid="routine-effort">
              <option value="">default</option>
              {EFFORTS.map(x => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
        </div>
      </RtSection>

      <RtSection id="prompt" local={isNew} open icon={<FileText size={15} />} title="Prompt" summary={sum.prompt} dirty={pDirty} errors={promptErr0} testId="routine-prompt"
        actions={<>
          {prompt?.source && <span className={cls('chip', prompt.source === 'snapshot' && 'off')} title={prompt.error || ''}>{prompt.source === 'file' ? 'armory file' : `snapshot${prompt.readAt ? ` of ${fmtTime(prompt.readAt)}` : ''} - armory offline`}</span>}
          {sha && <span className="chip mono" title={sha}>{shortSha(sha)}</span>}
          {pDirty && <span className="chip run" data-testid="routine-prompt-dirty">unsaved</span>}
          {!isNew && <button className="btn primary sm" disabled={!pDirty || !text.trim() || !!busy || (prompt ? !prompt.online : false)} onClick={savePrompt} title={prompt && !prompt.online ? `armory node ${prompt.node} is offline` : ''} data-testid="routine-prompt-save">{busy === 'prompt' ? <span className="spinner" /> : <Save size={13} />} Save prompt</button>}
        </>}>
        {isNew ? <div className="rt-grid">
          <label className="field"><span>Armory</span>
            {armories && armories.length ? <select className="input" value={f.armory} onChange={e => set('armory', e.target.value)} data-testid="routine-armory">
              {!f.armory && <option value="">choose an armory</option>}
              {armories.map(a => <option key={a.name} value={a.name}>{a.name} ({a.node || 'server'})</option>)}
              {f.armory && !armories.some(a => a.name === f.armory) && <option value={f.armory}>{f.armory}</option>}
            </select> : <input className="input" value={f.armory} onChange={e => set('armory', e.target.value)} placeholder="armory name" data-testid="routine-armory" />}
            <span className="hint">{armory ? `on ${armory.node || 'the server'}${armory.autoCommit ? ', saves are committed' : ', saves are not committed (auto-commit off)'}` : 'where the prompt file lives'}</span>
          </label>
          <label className="field"><span>File</span>
            <input className="input mono" value={f.path} onChange={e => set('path', e.target.value)} placeholder={defaultPromptPath(f.name.trim())} data-testid="routine-prompt-path" />
            <span className="hint">markdown under routines/ in the armory; fixed after creation</span>
          </label>
        </div> : <div className="rt-src" title="The armory and the file are fixed after creation">
          <span className="mono" data-testid="routine-prompt-path">{f.armory}:{promptPath}</span>
          {armory && <span className="faint">on {armory.node || 'the server'} · {armory.autoCommit ? 'saves are committed' : 'saves are not committed (auto-commit off)'}</span>}
        </div>}
        {promptErr && <div className="warn"><div>{promptErr}</div></div>}
        {prompt && !prompt.exists && <div className="warn"><div>{prompt.error || 'The prompt file does not exist yet.'} Write the prompt and save it.</div></div>}
        {prompt && prompt.exists && prompt.source === 'snapshot' && <div className="warn"><div>Showing the last snapshot: {prompt.error}. Runs use this snapshot until the armory is reachable; saving needs the armory node online.</div></div>}
        <div className="rt-editor">
          <div className="rt-pane">
            <div className="rt-pane-h"><span>Markdown</span><span className="faint">{text.length ? `${text.length} characters` : ''}</span></div>
            <textarea className="input mono rt-md" value={text} onChange={e => setText(e.target.value)} spellCheck={false} placeholder={'# What this routine does\n\nWrite the instructions Claude gets as the first message of every run.'} data-testid="routine-prompt-editor" />
          </div>
          <div className="rt-pane">
            <div className="rt-pane-h"><span>Preview</span></div>
            <div className="rt-preview" data-testid="routine-prompt-preview">{text.trim() ? <Markdown text={text} /> : <span className="faint">The rendered prompt shows here.</span>}</div>
          </div>
        </div>
      </RtSection>

      <RtSection id="policies" local={isNew} icon={<Gauge size={15} />} title="Run policies" summary={sum.policies} dirty={secDirty(['enabled', 'maxRuntime', 'maxAge', 'limitRules', 'limitRetry', 'maxConc', 'skipRunning', 'closeSession'])} errors={limitIssues.length} testId="routine-policies">
        <div className="rt-grid rt-grid-3 rt-policies">
          <label className="field"><span>Max runtime</span>
            <Num value={f.maxRuntime} onChange={v => set('maxRuntime', v)} min={1} max={1440} unit="min" placeholder="no limit" testId="routine-max-runtime" />
            <span className="hint">then interrupted and ended (timed out)</span>
          </label>
          <label className="field"><span>Alarm after</span>
            <Num value={f.maxAge} onChange={v => set('maxAge', v)} min={1} max={2160} unit="h" placeholder="no alarm" testId="routine-max-age" />
            <span className="hint">without a successful run</span>
          </label>
          <label className="field"><span>Concurrent runs</span>
            <Num value={f.maxConc} onChange={v => set('maxConc', v)} min={1} max={10} unit="max" testId="routine-max-concurrent" />
            <span className="hint">runs of this routine at the same time</span>
          </label>
        </div>
        <div className="rt-limits-wrap">
          <LimitRules value={limitsF} onChange={v => setF(x => ({ ...x, limitRules: v.rules, limitRetry: v.retry }))} options={limitOpts} issues={limitIssues} />
        </div>
        <div className="rt-opts">
          <Toggle checked={f.enabled} onChange={v => set('enabled', v)} title="Run on schedule" desc="Off: the routine runs only with Run now." testId="routine-enabled" />
          <Toggle checked={f.skipRunning} onChange={v => set('skipRunning', v)} title="Skip while the previous run is still running" desc="A cron tick during a run is recorded as skipped." testId="routine-skip-running" />
          <Toggle checked={f.closeSession} onChange={v => set('closeSession', v)} title="End the session after the run" desc="The conversation stays readable in the run log." testId="routine-close-session" />
        </div>
      </RtSection>

      <RtSection id="permissions" local={isNew} icon={f.skip ? <ShieldAlert size={15} /> : <ShieldCheck size={15} />} title="Permissions" summary={sum.permissions} danger={f.skip} dirty={secDirty(['mode', 'skip', 'allow', 'deny'])} errors={bad.length} testId="routine-permissions">
        <div className="rt-grid">
          <label className="field"><span>Permission mode</span>
            <select className="input" value={f.mode} disabled={f.skip} onChange={e => set('mode', e.target.value)} data-testid="routine-mode">{SESSION_MODES.map(x => <option key={x} value={x}>{MODE_LABEL[x] || x}</option>)}</select>
            <span className="hint">{f.skip ? 'ignored while permissions are skipped' : 'a request the rules do not cover waits for you in "Waiting for you"; the run waits until its max runtime'}</span>
          </label>
        </div>
        <div className="rt-grid rt-rulesets">
          <label className="field rt-ruleset allow"><span><ShieldCheck size={13} /> Allowed tools <em>{allow.length}</em></span>
            <textarea className="input mono rt-rules" rows={8} value={f.allow} onChange={e => set('allow', e.target.value)} placeholder={RULE_EXAMPLES.join('\n')} spellCheck={false} data-testid="routine-allowed" />
            <span className="hint">one rule per line; used without asking</span>
          </label>
          <label className="field rt-ruleset deny"><span><Ban size={13} /> Denied tools <em>{deny.length}</em></span>
            <textarea className="input mono rt-rules" rows={8} value={f.deny} onChange={e => set('deny', e.target.value)} placeholder={'Bash(rm:*)\nBash(git push:*)\nWebFetch'} spellCheck={false} data-testid="routine-denied" />
            <span className="hint">one rule per line; never allowed, also when skipping permissions</span>
          </label>
        </div>
        <div className="rt-syntax">Claude Code's rule syntax, e.g. {RULE_EXAMPLES.map(x => <code key={x}>{x}</code>)} Lines starting with # are ignored.</div>
        {bad.length > 0 && <div className="warn" data-testid="routine-bad-rules"><div>Not a permission rule: <span className="mono">{bad.join(', ')}</span></div></div>}
        <label className={cls('rt-skip', f.skip && 'on')} data-testid="routine-skip-permissions">
          <span className="rt-switch-wrap"><input type="checkbox" role="switch" checked={f.skip} onChange={e => toggleSkip(e.target.checked)} /><span className="rt-switch" aria-hidden /></span>
          <span className="rt-opt-t"><b>Dangerously skip permissions</b><span className="rt-opt-d mono">--dangerously-skip-permissions</span></span>
        </label>
        {f.skip && <div className="rt-danger" data-testid="routine-skip-warning"><ShieldAlert size={16} /><div>Runs of this routine never ask: Claude may run any command, edit or delete any file and call any MCP server as your user on <b>{f.machine || 'the machine'}</b>. Keep the prompt narrow and the denied list explicit. Only the routine scheduler starts such sessions; the dispatcher and service tokens cannot write to them.</div></div>}
      </RtSection>

      <RtSection id="environment" local={isNew} icon={<Variable size={15} />} title="Environment" summary={sum.environment} dirty={secDirty(['env'])} errors={envP.errors.length} testId="routine-env">
        <label className="field"><span>Variables</span>
          <textarea className="input mono rt-rules" rows={4} value={f.env} onChange={e => set('env', e.target.value)} placeholder={'EXAMPLEAPP_SCHEDULER_HOST=0\nREPORT_TO=ops@example.com'} spellCheck={false} data-testid="routine-env-editor" />
          <span className="hint">KEY=VALUE, one per line, for the session's claude process and the steps. The value is everything after the first "=", as typed: no quotes needed, no $ expansion. Lines starting with # are ignored.</span>
        </label>
        {envP.errors.length > 0 && <div className="warn" data-testid="routine-env-errors"><div>{envP.errors.map(e => <div key={e}>{e}</div>)}</div></div>}
      </RtSection>

      <RtSection id="steps" local={isNew} icon={<Terminal size={15} />} title="Steps" summary={sum.steps} dirty={secDirty(['pre', 'post', 'postAlways', 'stepTimeout', 'delMachine', 'delSession', 'delFile', 'delKind'])} errors={stepsBad.length} testId="routine-steps">
        <p className="rt-intro">Shell commands run with <code>bash -lc</code> on {f.machine || 'the machine'} in the routine's directory, outside Claude - for what must not depend on the model: a due check or a lock before; rendering, e-mail, a state stamp or a commit after.</p>
        <dl className="rt-help">
          <div><dt>Pre</dt><dd>Exit 0 starts the session, <b>exit 3</b> skips the run as "not due" (no notification), any other exit fails it.</dd></div>
          <div><dt>Post</dt><dd>Runs after a successful run; a non-zero exit marks it "post step failed" (usage and summary stay). Never repeated, even after a server restart.</dd></div>
          <div><dt>Variables</dt><dd><code>LONGHALL_ROUTINE</code> <code>LONGHALL_RUN_ID</code> <code>LONGHALL_DATE</code> <code>LONGHALL_STARTED_AT</code>; in post also <code>LONGHALL_RESULT</code> <code>LONGHALL_SESSION_ID</code> <code>LONGHALL_SUMMARY_FILE</code> (Claude's last answer) and, with a delivery, <code>LONGHALL_DELIVER_FILE</code>.</dd></div>
          <div><dt>Delivery</dt><dd>After a successful post step the hub sends a message file to a Longhall session on any machine, like a team message. The file is the path post writes into <code>$LONGHALL_DELIVER_FILE</code>, else the newest file matching the pattern changed during the run. No file = nothing is sent.</dd></div>
        </dl>
        <div className="rt-grid">
          <label className="field"><span>Pre</span>
            <textarea className="input mono rt-rules" rows={5} value={f.pre} onChange={e => set('pre', e.target.value)} placeholder={'bash tools/due.sh || exit 3'} spellCheck={false} data-testid="routine-pre" />
            <span className={f.pre.length > STEP_MAX ? 'hint err' : 'hint'}>{f.pre.trim() ? `${f.pre.length} / ${STEP_MAX} characters` : 'none - the session starts right away'}</span>
          </label>
          <label className="field"><span>Post</span>
            <textarea className="input mono rt-rules" rows={5} value={f.post} onChange={e => set('post', e.target.value)} placeholder={'node tools/md-to-pdf.js "tmp/report-$LONGHALL_DATE.md"\nnode tools/send.js --abstract "$LONGHALL_SUMMARY_FILE"'} spellCheck={false} data-testid="routine-post" />
            <span className={f.post.length > STEP_MAX ? 'hint err' : 'hint'}>{f.post.trim() ? `${f.post.length} / ${STEP_MAX} characters` : 'none'}</span>
          </label>
        </div>
        <div className="rt-grid rt-grid-steps">
          <label className="field"><span>Step timeout</span>
            <Num value={f.stepTimeout} onChange={v => set('stepTimeout', v)} min={1} max={240} unit="min" testId="routine-step-timeout" />
            <span className="hint">per step; then the step and everything it started is killed</span>
          </label>
          <div className="rt-opts">
            <Toggle checked={f.postAlways} onChange={v => set('postAlways', v)} disabled={!f.post.trim()} title="Run post after every result" desc="Also after timeouts and failures, once pre passed - e.g. to release a lock; LONGHALL_RESULT says which." testId="routine-post-always" />
          </div>
        </div>
        <div className="rt-grid" data-testid="routine-deliver">
          <label className="field"><span>Deliver to machine</span>
            <select className="input" value={f.delMachine} onChange={e => set('delMachine', e.target.value)} data-testid="routine-deliver-machine">
              <option value="">-</option>
              {[...new Set([...tree.map(m => m.name), ...(f.delMachine ? [f.delMachine] : [])])].map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label className="field"><span>Session</span>
            <input className="input mono" list="rt-deliver-sessions" value={f.delSession} onChange={e => set('delSession', e.target.value)} placeholder="full session id or exact name - empty = no delivery" spellCheck={false} data-testid="routine-deliver-session" />
            <datalist id="rt-deliver-sessions">{delSessions.map((x: any) => <option key={x.sessionId} value={x.sessionId}>{x.name || x.sessionId}</option>)}</datalist>
          </label>
          <label className="field"><span>Message file</span>
            <input className="input mono" value={f.delFile} onChange={e => set('delFile', e.target.value)} placeholder="out/handoff/{date}-*/message.txt (optional with $LONGHALL_DELIVER_FILE)" spellCheck={false} data-testid="routine-deliver-file" />
            <span className="hint">relative to the routine's directory; <code>{'{date}'}</code> <code>{'{run}'}</code> <code>*</code> <code>?</code>; up to 20000 characters</span>
          </label>
          <label className="field"><span>Type</span>
            <select className="input" value={f.delKind} onChange={e => set('delKind', e.target.value)} data-testid="routine-deliver-kind">
              {['result', 'blocker', 'question', 'fyi'].map(k => <option key={k} value={k}>{k}</option>)}
            </select>
          </label>
        </div>
        {stepsBad.length > 0 && <div className="warn" data-testid="routine-steps-errors"><div>{stepsBad.map(e => <div key={e}>{e}</div>)}</div></div>}
      </RtSection>

      <div className={cls('row rt-savebar', (defDirty || isNew) && 'dirty')}>
        {(defDirty || isNew) ? <span className="grow rt-savebar-t">{isNew ? 'The prompt is written to the armory when the routine is created.' : <><span className="rt-dot" /> Routine settings have unsaved changes.</>}</span> : <span className="grow faint">All settings saved.</span>}
        {saveErr && <div className="rt-save-err" role="alert" data-testid="routine-save-error"><b>{isNew ? 'Not created' : 'Not saved'}:</b> {saveErr}</div>}
        {!saveErr && (defDirty || isNew) && !ok && missing.length > 0 && <div className="rt-save-missing" data-testid="routine-missing">Still needed: {missing.join(', ')}</div>}
        <button className="btn" onClick={back}>{defDirty || pDirty ? 'Cancel' : 'Back'}</button>
        <button className="btn primary" title={!ok && missing.length ? `Still needed: ${missing.join(', ')}` : undefined} disabled={!ok || !!busy || (!isNew && !defDirty)} onClick={save} data-testid="routine-save">{busy === 'save' ? <span className="spinner" /> : null} {isNew ? 'Create routine' : 'Save routine'}</button>
      </div>

      {r && <RtSection id="runs" icon={<History size={15} />} title="Runs" summary={sum.runs} testId="routine-runs">
        <div className="rt-stats muted">
          {r.schedule} · next {r.nextRunAt ? fmtTime(r.nextRunAt) : (r.enabled ? '-' : 'disabled')} · last ok {r.lastOkAt ? fmtTime(r.lastOkAt) : 'never'}
          {r.usage7d?.runs ? ` · 7 days: ${r.usage7d.runs} runs, ${fmtTok(r.usage7d.lu)} LU, ${fmtPct(r.usage7d.pctWeek)} of week` : ''}
        </div>
        <LuChart runs={r.runs} />
        {r.runs.length ? <div className="tscroll"><table className="t rt-runs">
          <thead><tr><th>start</th><th>trigger</th><th>result</th><th className="num">duration</th><th className="num">tokens · LU · % week</th><th>prompt</th><th>steps</th><th>summary</th><th>conversation</th></tr></thead>
          <tbody>{r.runs.map(x => <RunRow key={x.id} x={x} />)}</tbody>
        </table></div> : <div className="faint">The routine has not run yet.</div>}
      </RtSection>}
    </div></div>
  );
}

export type { RoutineSession };
