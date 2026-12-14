import { memo, useEffect, useRef, useState } from 'react';
import { PanelRight, Menu, Radio, Lock, Pencil, ChevronDown, Check, AlertTriangle, X } from 'lucide-react';
import type { MachineNode, SessionNode, CodexModel } from '../types';
import { SessionInbox } from './SessionInbox';
import { Conversation, type QuestionState } from './Conversation';
import { Composer, DockedFoot } from './Composer';
import { PermissionDock, useDockFold } from './PermissionDock';
import { useStableDialog } from './DialogBanner';
import { dialogAnswered } from '../dialogAnswered';
import { SessionPanel, useSessionSettings, modelAlias, MODELS, EFFORTS, MODES, MODE_SHORT } from './SessionPanel';
import { StateBadge, LockIcon, ToolBadge, ProfileBadge } from './Badges';
import { isCodex, isAgy, sessionTool, codexReadOnly, codexOwner, SANDBOX_LABEL, APPROVAL_LABEL, AGY_MODE_LABEL, AGY_MODES, AGY_FALLBACK_MODELS, CODEX_SANDBOXES, CODEX_APPROVALS, codexSettable, agySettable, codexChips, codexEfforts, codexSetBody, visibleModels } from '../codex';
import { shortModel, homeShort, MODE_LABEL, sessionTitle, cls } from '../util';
import { shownName } from '../names';
import { sessionNaming } from '../sessionPresentation';
import { NamePrompt } from './NamePrompt';
import { setTitle, toast } from '../store';
import { api, sessPath } from '../api';
import { ConvWidthControl } from './ConvWidth';
import { settingView, pendingTitle } from '../meta';
import { answerOnModelOffered, pendingModelText, QUEUED_NOTE, type AnswerOnModel } from '../libc2';
import { RightPanel } from './RightPanel';
import { useFilePreview, showTab } from '../filePreview';

/** "haiku" vs "claude-haiku-5-5" - same model? (alias from the recipe or full name from the API) */
export const sameModel = (a: string, b: string) => { const n = (x: string) => x.toLowerCase().replace(/^claude-/, '').replace(/\[1m\]$/, ''); const x = n(a), y = n(b); return x === y || y.startsWith(x + '-') || x.startsWith(y + '-'); };

/**
 * 0.26.23: memoized - App passes the open session's slice of the tree (its session, its machine trimmed to that session,
 * the known context windows), the same objects while hub events touch only other sessions.
 */
export const SessionView = memo(function SessionView({ machine, session, windows, onMenu }: { machine: MachineNode; session: SessionNode; windows: Map<string, number>; onMenu: () => void }) {
  const [panel, setPanel] = useState(() => window.innerWidth > 1180);
  // 0.23.43: a file of this session open in the right panel (the session panel shares it as a second tab)
  const fp = useFilePreview();
  const fileHere = !!fp.file && fp.file.machine === machine.name && fp.file.sessionId === session.sessionId;
  const togglePanel = () => { if (!panel) { setPanel(true); showTab('session'); } else if (fileHere && fp.tab === 'file') showTab('session'); else setPanel(false); };
  useEffect(() => { setTitle(`${sessionTitle(session)} - Longhall`); }, [session.name, session.sessionId]); // eslint-disable-line
  const perms = machine.permissions.filter(p => p.sessionId === session.sessionId);
  const state = machine.status !== 'online' ? 'unknown' : session.state;
  const restarting = state === 'restarting';
  const codex = isCodex(session);
  const agy = isAgy(session);
  const readOnly = machine.status === 'online' ? codexReadOnly(session) : null;
  // 0.14.0: the tree strips the directory from names; the header keeps the full name and offers naming
  const dir = machine.dirs.find(d => d.sessions.some(x => x.sessionId === session.sessionId));
  const shown = shownName(session, dir?.aliases);
  const online = machine.status === 'online';
  // 0.17.3: a Codex thread Longhall started is named in Codex too (agent feature codex-rename)
  const canName = sessionNaming(machine, session);
  const [naming, setNaming] = useState(false);
  // header chips are dropdowns: a pick changes the setting live (same path as the session panel's buttons)
  const curModel = modelAlias(session.configuredModel || session.model);
  const curMode = session.permissionMode === 'manual' ? 'default' : session.permissionMode || '';
  const set = useSessionSettings(machine.name, session, curModel, curMode, machine.info);
  const canSet = online && !codex && !agy && !!session.writable;
  // 0.15.2: Codex threads Longhall started (applied with the next turn) and Antigravity sessions (restart with changes)
  const cxSet = online && codexSettable(session, machine.info);
  const agySet = online && agySettable(session);
  const cx = codexChips(session);
  const [cxModels, loadCxModels] = useMachineModels<CodexModel>(machine.name, 'codex');
  const [agyModels, loadAgyModels] = useMachineModels<{ id: string; displayName: string }>(machine.name, 'antigravity');
  const [toolBusy, setToolBusy] = useState<string | null>(null);
  const setCodex = async (key: 'model' | 'effort' | 'sandbox' | 'approvalPolicy', value: string) => {
    const { body, error } = codexSetBody(cx, key, value, cxModels);
    if (!body) { toast(error || 'Not allowed', 'error', 9000); return; }
    setToolBusy(key);
    try {
      const res: any = await api(sessPath(machine.name, session.sessionId, '/set'), { body });
      toast(res.turnRunning ? 'Saved - Codex uses it from the next turn (a turn is running now)' : 'Saved - Codex uses it from the next message', 'ok', 4000);
    } catch (e: any) { toast(`Error: ${e.message}`, 'error'); }
    finally { setToolBusy(null); }
  };
  const setAgy = async (key: 'model' | 'effort' | 'mode', value: string) => {
    // 0.23.29: the pick is the decision - no confirmation (auto mode included); a working session restarts after its turn
    const ch = { [key]: value };
    if (set.busyState) { await set.restart(ch, 'The session is working - the restart waits until agy finishes its turn (same conversation).'); return; }
    setToolBusy(key);
    try { await set.restartNow(ch); } finally { setToolBusy(null); }
  };
  // the directory the session started in (recipe / registry / pane), not the shell's current one (cd during the work)
  const homeDir = session.groupCwd || session.cwd || '';
  // answered here: hidden right away (the tree reports the answer with the next poll)
  const [answered, setAnswered] = useState<string | null>(null);
  useEffect(() => { setNaming(false); }, [session.sessionId]);
  const clearedPending = online && !!session.cleared?.pending && canName === 'native' && answered !== session.sessionId;
  // 0.15.3: model / effort / mode under the composer (Claude Desktop style), queued picks marked with "*"
  const ps = session.pendingSet;
  const mv = settingView(session, 'model', curModel);
  const ev = settingView(session, 'effort', session.effort || '');
  const pv = settingView(session, 'permissionMode', curMode);
  const qTitle = (what: string) => pendingTitle(what, ps?.waiting);
  const failTitle = ps?.failed ? `Not applied live: ${ps.failed.reason}` : '';
  const modelLabel = mv.pending ? shortModel(mv.value) : shortModel(session.configuredModel || session.model);
  // 0.23.4 (C2): a question form of a Claude Code session on a machine with "answer-on-model": a model picked in the
  // status line while it waits is not queued; it is sent with the answers (the turn is interrupted, the model switched)
  const askPerm = perms.find(p => p.toolName === 'AskUserQuestion' && p.event !== 'CodexApproval') || null;
  const offerModel = !!askPerm && answerOnModelOffered({ tool: sessionTool(session), features: machine.info?.features, toolName: askPerm.toolName, event: askPerm.event, canSet });
  const [aomState, setAom] = useState<AnswerOnModel | null>(null);
  const aom = offerModel && aomState && aomState.reqId === askPerm!.id ? aomState : null;
  useEffect(() => { setAom(null); }, [session.sessionId]);
  const pickModel = (v: string) => {
    if (v === '__custom') { set.customModelPick(); return; }
    if (offerModel) { setAom(v === curModel ? null : { reqId: askPerm!.id, model: v }); return; }
    set.apply('model', v);
  };
  const lastTurn = session.configuredModel && session.model && !sameModel(session.configuredModel, session.model) ? ` (last turn: ${shortModel(session.model)}${session.permissionMode === 'plan' ? ', plan' : ''})` : '';
  const settings = canSet ? <>
    <ChipMenu label={modelLabel} pending={mv.pending} failed={mv.failed} testId="chip-model" title={offerModel ? 'Model - pick one to answer the question on it (the turn is interrupted and the model switched when you answer)' : mv.pending ? qTitle(`Model ${mv.value}`) : mv.failed ? failTitle : `Model${lastTurn} - pick to change it (live; while the session works it applies when the turn ends)`} current={aom?.model || mv.value} options={[...MODELS.map(v => ({ v, label: v })), { v: '__custom', label: 'other…' }]} onPick={pickModel} busy={set.pending?.k === 'model'} />
    {(session.effort || ev.pending) && <ChipMenu label={ev.value} pending={ev.pending} failed={ev.failed} testId="chip-effort" title={ev.pending ? qTitle(`Effort ${ev.value}`) : ev.failed ? failTitle : 'Effort - pick to change it'} current={ev.value} options={EFFORTS.map(v => ({ v, label: v }))} onPick={v => set.apply('effort', v)} busy={set.pending?.k === 'effort'} />}
    {(session.permissionMode || pv.pending) && <ChipMenu label={MODE_SHORT[pv.value] || pv.value} pending={pv.pending} failed={pv.failed} testId="chip-mode" title={pv.pending ? qTitle(`Mode ${MODE_LABEL[pv.value] || pv.value}`) : pv.failed ? failTitle : `Permission mode: ${MODE_LABEL[curMode] || curMode} - pick to change it`} current={pv.value} options={MODES.map(v => ({ v, label: MODE_SHORT[v] || v, title: MODE_LABEL[v] }))} onPick={v => set.apply('permissionMode', v)} busy={set.pending?.k === 'permissionMode'} />}
  </> : cxSet ? <>
    <ChipMenu label={shortModel(cx.model)} pending={cx.pending.has('model')} testId="chip-model" title={cx.pending.has('model') ? 'Model - changed in Longhall, used from the next turn' : 'Model - pick to change it (used from the next turn)'} current={cx.model} onOpen={loadCxModels} options={withCurrent(cxModels ? visibleModels(cxModels).map(m => ({ v: m.id, label: m.displayName || m.id, title: m.description || '' })) : [], cx.model, cxModels ? null : 'loading models…')} onPick={v => setCodex('model', v)} busy={toolBusy === 'model'} />
    <ChipMenu label={cx.effort || 'effort'} pending={cx.pending.has('effort')} testId="chip-effort" title="Effort - pick to change it (used from the next turn)" current={cx.effort} onOpen={loadCxModels} options={codexEfforts(cxModels, cx.model).map(v => ({ v, label: v }))} onPick={v => setCodex('effort', v)} busy={toolBusy === 'effort'} />
    <ChipMenu label={SANDBOX_LABEL[cx.sandbox] || cx.sandbox || 'sandbox'} pending={cx.pending.has('sandbox')} testId="chip-sandbox" title="Codex sandbox - pick to change it (used from the next turn)" current={cx.sandbox} options={CODEX_SANDBOXES.map(v => ({ v, label: SANDBOX_LABEL[v] || v }))} onPick={v => setCodex('sandbox', v)} busy={toolBusy === 'sandbox'} />
    <ChipMenu label={`approval: ${cx.approvalPolicy || '?'}`} pending={cx.pending.has('approvalPolicy')} testId="chip-approval" title="Codex approval policy - pick to change it (used from the next turn)" current={cx.approvalPolicy} options={CODEX_APPROVALS.map(v => ({ v, label: v, title: APPROVAL_LABEL[v] }))} onPick={v => setCodex('approvalPolicy', v)} busy={toolBusy === 'approvalPolicy'} />
  </> : agySet ? <>
    <ChipMenu label={session.configuredModel || session.model || 'model'} testId="chip-model" failed={!!session.agy?.modelMismatch} title={session.agy?.modelMismatch ? `agy runs ${session.agy.modelMismatch.running}, not ${session.agy.modelMismatch.configured} - it did not accept the model; pick a model to restart the session with it` : 'Model - pick to restart the session with it (same conversation)'} current={session.configuredModel || session.model || ''} onOpen={loadAgyModels} options={withCurrent((agyModels || AGY_FALLBACK_MODELS.map(id => ({ id, displayName: id }))).map(m => ({ v: m.id, label: m.id, title: m.displayName })), session.configuredModel || session.model || '', null)} onPick={v => setAgy('model', v)} busy={toolBusy === 'model'} />
    <ChipMenu label={session.effort || 'effort'} testId="chip-effort" title="Effort - pick to restart the session with it (same conversation)" current={session.effort || ''} options={EFFORTS.map(v => ({ v, label: v }))} onPick={v => setAgy('effort', v)} busy={toolBusy === 'effort'} />
    <ChipMenu label={(AGY_MODE_LABEL[session.permissionMode || 'default'] || session.permissionMode || 'default').replace(/ \(.*\)$/, '')} testId="chip-mode" title="Mode - pick to restart the session in it (same conversation)" current={session.permissionMode || 'default'} options={AGY_MODES.map(v => ({ v, label: (AGY_MODE_LABEL[v] || v).replace(/ \(.*\)$/, ''), title: AGY_MODE_LABEL[v] }))} onPick={v => setAgy('mode', v)} busy={toolBusy === 'mode'} />
  </> : <>
    {session.model && <button type="button" className="meta-dd plain" onClick={() => { setPanel(true); showTab('session'); }} data-testid="chip-model" title={`Model of the last API request${session.configuredModel && !sameModel(session.configuredModel, session.model) ? ` (session model: ${shortModel(session.configuredModel)})` : ''} - read-only here`}>{shortModel(session.model)}</button>}
    {session.effort && <button type="button" className="meta-dd plain" onClick={() => { setPanel(true); showTab('session'); }} data-testid="chip-effort" title="Effort - read-only here">{session.effort}</button>}
    {!codex && session.permissionMode && <button type="button" className="meta-dd plain" onClick={() => { setPanel(true); showTab('session'); }} data-testid="chip-mode" title="Mode - read-only here">{agy ? (AGY_MODE_LABEL[session.permissionMode] || session.permissionMode).replace(/ \(.*\)$/, '') : MODE_SHORT[session.permissionMode === 'manual' ? 'default' : session.permissionMode] || session.permissionMode}</button>}
    {codex && session.codex?.sandbox && <button type="button" className="meta-dd plain" onClick={() => { setPanel(true); showTab('session'); }} data-testid="chip-sandbox" title="Codex sandbox - read-only here">{SANDBOX_LABEL[session.codex.sandbox] || session.codex.sandbox}</button>}
    {codex && session.codex?.approvalPolicy && <button type="button" className="meta-dd plain" onClick={() => { setPanel(true); showTab('session'); }} data-testid="chip-approval" title="Codex approval policy - read-only here">approval: {session.codex.approvalPolicy}</button>}
  </>;
  const rc = !codex && !agy && (session.remoteControl
    ? <span className="meta-rc on" title="Remote Control is on - the session is in the Claude app" data-testid="chip-rc"><Radio size={11} /> RC</span>
    : canSet && session.tmux ? <button type="button" className="meta-dd meta-rc" title="Remote Control is off - the session is not in the Claude app. Click to restart it with Remote Control (same conversation)." onClick={() => set.restart({ remoteControl: true }, 'Turns on Remote Control (the session shows up in the Claude mobile app).')} data-testid="chip-rc-off"><Radio size={11} /> RC off</button> : null);
  // a queued change that could not be made live (e.g. a model outside the /model menu): restart offered, never automatic
  const failed = canSet && ps?.failed ? <span className="meta-fail" data-testid="pending-failed" title={`${Object.entries(ps.failed.changes).map(([k, v]) => `${k} ${v}`).join(', ')}: ${ps.failed.reason}`}><AlertTriangle size={11} /> {Object.keys(ps.failed.changes).map(k => (k === 'permissionMode' ? 'mode' : k)).join(', ')} not applied
    {ps.failed.needsRestart && <button type="button" className="meta-link" onClick={() => set.restart(ps.failed!.changes, `Not possible live: ${ps.failed!.reason}`)} data-testid="pending-restart">restart</button>}
    <button type="button" className="meta-link" aria-label="Dismiss" title="Dismiss" onClick={() => set.clearQueued()} data-testid="pending-dismiss"><X size={11} /></button></span> : null;
  const pendingModel = aom ? <span className="meta-pending-model" data-testid="form-model-pending">{pendingModelText(curModel, aom.model)}{' '}
    <button type="button" className="meta-link" onClick={() => setAom(null)} data-testid="form-model-pending-cancel">cancel</button></span> : null;
  const where = <span className="meta-where" title={homeDir !== session.cwd ? `started in ${homeDir}; the shell is now in ${session.cwd}` : homeDir}><span>{machine.name}</span><span className="sep">·</span><span className="mono" data-testid="session-dir">{homeShort(homeDir)}</span></span>;
  // 0.16.5: the answer form stands in the dock in place of the input box (a dialog only on the terminal screen counts
  // after 2.5 s of stability, and not right after it was answered here)
  const stableDialog = useStableDialog(session);
  const showDialog = !codex && stableDialog && !perms.length && !dialogAnswered(machine.name, session);
  const [questionState, setQuestionState] = useState<QuestionState | null>(null);
  const questions = questionState?.sessionId === session.sessionId && questionState.writable ? questionState : null;
  const docked = perms.length > 0 || showDialog || !!questions?.questions.length;
  const fold = useDockFold(docked ? [...perms.map(p => p.id), ...questions?.questions.map(q => q.id) || []].join(',') || `d:${session.dialog?.baseId || session.dialog?.id || ''}` : null);
  const [writeOpen, setWriteOpen] = useState(false);
  useEffect(() => { if (!docked) setWriteOpen(false); }, [docked]);
  useEffect(() => { setWriteOpen(false); }, [session.sessionId]);
  const knownSize = session.model ? windows.get(session.model.toLowerCase()) ?? null : null;
  // under a docked form a settings change waits for the turn (queued, a Codex next turn, an Antigravity restart)
  const busyTurn = session.state === 'working' || session.state === 'permission' || !!perms.length;
  const queuedNote = docked && busyTurn && (canSet || cxSet || agySet)
    ? <span className="meta-queued-note" data-testid="foot-queued-note">{offerModel ? `effort, mode: ${QUEUED_NOTE}` : `a change ${QUEUED_NOTE}`}</span> : null;
  const foot = { where, settings, extra: <>{pendingModel}{queuedNote}{failed}{rc}</>, knownSize };
  return (
    <div className="sv">
      <div className="conv-col">
        <header className="sv-head">
          <button className="btn ghost icon only-mobile" onClick={onMenu} aria-label="Menu"><Menu size={18} /></button>
          <div className="sv-title">
            <h1>{!session.managed && <LockIcon size={13} title={codex ? `Codex thread owned by ${codexOwner(session)} - read-only in Longhall` : undefined} />}<button type="button" className={cls('n title-name', shown.untitled && 'untitled')} data-testid="session-title" disabled={!canName || !!clearedPending} title={canName ? 'Rename session' : shown.full} data-pending={shown.pending ? '1' : undefined} onClick={() => setNaming(true)}>{shown.untitled ? `untitled · ${session.sessionId.slice(0, 8)}` : shown.text}</button>
              {canName && !clearedPending && <button className={cls('btn ghost sm name-btn', shown.untitled && 'emph')} onClick={() => setNaming(v => !v)} data-testid="rename-session" title={canName === 'label' ? 'Rename in Longhall' : agy ? 'Rename (Longhall name of this Antigravity session)' : codex ? 'Rename this Codex thread' : 'Name this session (/rename)'}><Pencil size={12} />{shown.untitled ? ' Name it' : ''}</button>}
              {' '}<StateBadge state={state} approx={!codex && !agy && session.stateSource !== 'hook' && session.state !== 'ended'} /><ToolBadge tool={sessionTool(session)} /><ProfileBadge machine={machine.name} profile={session.profile} /></h1>
          </div>
          <ConvWidthControl />
          <button className={`btn ghost icon${panel && (!fileHere || fp.tab === 'session') ? ' active' : ''}`} onClick={togglePanel} title="Session panel" data-testid="toggle-panel"><PanelRight size={18} /></button>
        </header>
        {readOnly && <div className="codex-readonly" data-testid="codex-readonly"><Lock size={13} /><span>{readOnly}</span></div>}
        {!restarting && (clearedPending || (naming && canName)) && <NamePrompt key={session.sessionId + (clearedPending ? ':c' : ':n')} machine={machine.name} session={session} aliases={dir?.aliases} cleared={clearedPending} onClose={() => { setNaming(false); if (clearedPending) setAnswered(session.sessionId); }} />}
        <Conversation onQuestions={setQuestionState} machine={machine.name} session={{ ...session, state, stale: session.stale || !online, writable: session.writable && online }} perms={perms} showDialog={showDialog} onUserScroll={docked ? fold.onScroll : undefined} />
        <SessionInbox machine={machine.name} sessionId={session.sessionId} />
        {restarting && <div className="restart-progress" role="status"><span className="spinner" /> Restarting Codex… Waiting for the conversation to reload.</div>}
        {docked && <div className="dock-wrap" style={restarting ? { display: 'none' } : undefined}><PermissionDock questions={questions} machine={machine.name} session={session} perms={perms} showDialog={showDialog} fold={fold} writeOpen={writeOpen} onWrite={setWriteOpen}
          answerOn={aom} onAnswerOnDone={() => setAom(null)} /></div>}
        {!restarting && docked && !writeOpen && <div className="composer-slot foot-only" data-testid="session-foot-docked"><DockedFoot machine={machine.name} session={machine.status === 'online' ? session : { ...session, writable: false, stale: true }} foot={foot} /></div>}
        {/* hidden, not unmounted, while the form stands: a draft typed before stays */}
        <div className="composer-slot" style={restarting || (docked && !writeOpen) ? { display: 'none' } : undefined} data-testid="composer-slot">
          <Composer machine={machine.name} session={machine.status === 'online' ? session : { ...session, writable: false, stale: true }} foot={foot} />
        </div>
      </div>
      {fileHere ? <RightPanel fp={fp} panel={panel} platform={machine.info?.platform} session={<SessionPanel node={machine} s={session} onClose={() => setPanel(false)} />} />
        : panel && <SessionPanel node={machine} s={session} onClose={() => setPanel(false)} />}
    </div>
  );
});

/** Options of a model chip: the loaded list, the current value first when the list does not have it, a loading row. */
function withCurrent(opts: { v: string; label: string; title?: string }[], current: string, loading: string | null) {
  const out = current && !opts.some(o => o.v === current) ? [{ v: current, label: current }, ...opts] : opts;
  return loading ? [...out, { v: '__loading', label: loading, disabled: true }] : out;
}

/** Models of a machine for the header chips (codex.models / antigravity.models), loaded when a chip opens, cached 5 min. */
const modelCache = new Map<string, { at: number; models: any[] }>();
function useMachineModels<T>(machine: string, tool: 'codex' | 'antigravity'): [T[] | null, () => void] {
  const key = `${machine}/${tool}`;
  const [models, setModels] = useState<T[] | null>(() => { const c = modelCache.get(key); return c && Date.now() - c.at < 300e3 ? c.models : null; });
  useEffect(() => { const c = modelCache.get(key); setModels(c && Date.now() - c.at < 300e3 ? c.models : null); }, [key]);
  const load = () => {
    const c = modelCache.get(key);
    if (c && Date.now() - c.at < 300e3) { setModels(c.models); return; }
    api<any>(`/api/machines/${encodeURIComponent(machine)}/${tool}/models`).then(r => {
      const ms = (r.models || []).filter((x: any) => x && typeof x.id === 'string');
      if (ms.length) modelCache.set(key, { at: Date.now(), models: ms });
      setModels(ms);
    }, () => setModels([]));
  };
  return [models, load];
}

/** A header chip that opens a small list under it; picking an option calls onPick. */
function ChipMenu({ label, options, current, onPick, title, testId, busy, onOpen, pending, failed }: { label: string; options: { v: string; label: string; title?: string; disabled?: boolean }[]; current: string; onPick: (v: string) => void; title?: string; testId?: string; busy?: boolean; onOpen?: () => void; pending?: boolean; failed?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close, true); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', key); };
  }, [open]);
  return (
    <span className="chip-menu" ref={ref}>
      <button type="button" className={cls('meta-dd', open && 'open', pending && 'pending', failed && 'failed')} onClick={() => { if (!open) onOpen?.(); setOpen(o => !o); }} title={title} data-testid={testId} data-pending={pending ? '1' : undefined} aria-haspopup="menu" aria-expanded={open}>
        {busy ? <span className="spinner" style={{ width: 10, height: 10, borderWidth: 1.5 }} /> : null}{label}{pending ? <span className="pend-mark" aria-label="queued">*</span> : null}<ChevronDown size={11} />
      </button>
      {open && <div className="ctx-menu chip-dd-menu up" role="menu">
        {options.map(o => <button key={o.v} role="menuitemradio" aria-checked={o.v === current} title={o.title || ''} disabled={o.disabled} onClick={() => { setOpen(false); if (o.v !== current && !o.disabled) onPick(o.v); }} data-testid={testId ? `${testId}-${o.v}` : undefined}>
          <span style={{ width: 14, display: 'inline-flex' }}>{o.v === current ? <Check size={13} /> : null}</span>{o.label}
        </button>)}
      </div>}
    </span>
  );
}
