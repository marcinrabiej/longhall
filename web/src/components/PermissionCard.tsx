import { SessionForm, FormHeading, FormBody, FormActions, FormDecision } from './SessionForm';
import { CodexElicitationCard } from './CodexElicitationCard';
import { useEffect, useRef, useState, type ReactNode, type KeyboardEvent } from 'react';
import { Check, X, ShieldCheck, ExternalLink, FolderOpen } from 'lucide-react';
import type { PermissionRequest } from '../types';
import { api, ApiError } from '../api';
import { toast } from '../store';
import { ToolInputView, mcpName, PatchFiles } from './ToolCall';
import { patchChanges } from '../codex';
import { homeShort, fmtRemaining } from '../util';
import { Markdown } from './Markdown';
import { DictInput } from './DictInput';
import { QuestionFields, formAttach } from './QuestionFields';
import { markAnswered } from '../dialogAnswered';
import * as S from './toolSchemas';
import { pickedNote, denyMessage, respondUi, CLOSE_FORM_MSG, NOT_ANSWERED } from '../denyNote';
import { loadDraft, saveDraft, clearDraft } from '../cardDraft';
import { useKeepScroll } from '../keepScroll';
import { ANSWER_ON_MODEL_HELP, answerBody, answerLabel, answerPhase, answerResult } from '../libc2';

const DEST: Record<string, string> = {
  session: 'this session only (until it ends)',
  localSettings: "project's .claude/settings.local.json",
  projectSettings: "project's .claude/settings.json (in the repo)",
  userSettings: '~/.claude/settings.json (GLOBAL)',
  cliArg: 'CLI argument',
};

const ruleStr = (r: { toolName: string; ruleContent?: string }) => (r.ruleContent !== undefined ? `${r.toolName}(${r.ruleContent})` : r.toolName);

/** "Exactly this call" rule - same as exactRule in the agent (agent/src/hookout.mts). */
function exactRule(toolName: string | null, input: any): { toolName: string; ruleContent?: string } | null {
  if (!toolName) return null;
  if (toolName === 'Bash' && typeof input?.command === 'string') return { toolName, ruleContent: input.command };
  if (['Edit', 'Write', 'Read', 'NotebookEdit'].includes(toolName) && typeof input?.file_path === 'string') return { toolName, ruleContent: input.file_path };
  if (toolName === 'WebFetch' && typeof input?.url === 'string') { try { return { toolName, ruleContent: `domain:${new URL(input.url).hostname}` }; } catch {} }
  if (toolName.startsWith('mcp__')) return { toolName };
  return null;
}

/** What "Always allow" will add - same rules as buildPermissionRequestOutput in the agent. */
export function alwaysPreview(req: PermissionRequest): { lines: string[]; possible: boolean } {
  const s: any[] = Array.isArray(req.suggestions) ? [...req.suggestions] : [];
  if (!s.some(x => x?.type === 'addRules' && x?.behavior === 'allow')) {
    const r = exactRule(req.toolName, req.toolInput);
    if (r) s.push({ type: 'addRules', rules: [r], behavior: 'allow', destination: 'session' });
  }
  const lines = s.map(x => {
    const d = DEST[x.destination] || x.destination || '?';
    if (x.type === 'addRules') return `${x.behavior === 'deny' ? 'deny' : 'allow'} rule ${(x.rules || []).map(ruleStr).join(', ')} → ${d}`;
    if (x.type === 'addDirectories') return `allowed directory ${(x.directories || []).join(', ')} → ${d}`;
    if (x.type === 'setMode') return `mode ${x.mode} → ${d}`;
    return `${x.type} → ${d}`;
  });
  return { lines, possible: s.length > 0 };
}

function useCountdown(iso: string) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.round((Date.parse(iso) - now) / 1000));
  if (s >= 3600) return fmtRemaining(s * 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

/**
 * headExtra: controls on the right of the card head (the session's dock: counter, pin, collapse - 0.16.5);
 * onSelCount: how many answers are picked in a question card (shown when the docked card is folded).
 */
type CardProps = {
  machine: string; req: PermissionRequest; sessionName?: string; onOpen?: () => void; leadInCard?: boolean; headExtra?: ReactNode; onSelCount?: (n: number) => void;
  /** 0.23.4 (C2): answer this question form on another model (picked in the session's status line) */
  answerOn?: string | null; onAnswerOnDone?: () => void; onCompose?: () => void;
};

/** Permission / question card: Claude Code hook requests, or Codex approvals (event CodexApproval, 0.11.0). */
export function PermissionCard(props: CardProps) {
  if (props.req.event === 'CodexElicitation') return <CodexElicitationCard {...props} />;
  return props.req.event === 'CodexApproval' ? <CodexApprovalCard {...props} /> : <RequestForm {...props} />;
}

async function respondTo(machine: string, req: PermissionRequest, decision: 'allow' | 'deny' | 'allow_always', extra: any = {}) {
  await api(`/api/machines/${encodeURIComponent(machine)}/permissions/${encodeURIComponent(req.id)}/respond`, { body: { decision, ...extra } });
  markAnswered(machine, req.sessionId);
}

/**
 * Codex approval (command or file changes): allow once (accept), allow for this session (acceptForSession) or deny
 * (decline). No rules, destinations or modes - Codex keeps session approvals itself.
 */
function CodexApprovalCard({ machine, req, sessionName, onOpen, headExtra }: CardProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const left = useCountdown(req.expiresAt);
  const i = req.toolInput || {};
  const isPatch = req.toolName === 'apply_patch';
  const changes = isPatch ? patchChanges(i.changes) : [];
  const respond = async (decision: 'allow' | 'deny' | 'allow_always') => {
    setBusy(decision);
    try {
      await respondTo(machine, req, decision);
      toast(decision === 'deny' ? 'Declined' : decision === 'allow_always' ? 'Allowed for this session' : 'Allowed once', decision === 'deny' ? 'info' : 'ok', 2500);
    } catch (e: any) {
      toast(e instanceof ApiError && e.code === 'NOT_FOUND' ? 'Approval no longer pending (answered elsewhere or the turn ended)' : `Error: ${e.message}`, 'error');
    } finally { setBusy(null); }
  };
  return (
    <SessionForm className="codex-perm" data-perm={req.id} data-codex="1">
      <FormHeading kind="permission" title={<>Codex approval: {isPatch ? 'file changes' : req.toolName === 'Bash' ? 'run a command' : req.toolName || 'request'}</>} detail={<>{sessionName ? `${sessionName} · ` : ''}{machine} · {left} left</>} controls={headExtra} />
      <FormBody>
        {i.reason && <div className="codex-reason" data-testid="perm-reason">{String(i.reason)}</div>}
        {req.toolName === 'Bash' && <div className="tool-body" style={{ border: 0, padding: 0 }}>
          <div className="sec">
            {(i.cwd || req.cwd) && <div className="lbl mono"><FolderOpen size={12} style={{ verticalAlign: -2 }} /> {homeShort(i.cwd || req.cwd)}</div>}
            <pre className="pre cmd">$ {String(i.command ?? '')}</pre>
            {i.kind && <div className="faint" style={{ fontSize: 12 }}>{String(i.kind)}</div>}
          </div>
        </div>}
        {isPatch && <div className="tool-body" style={{ border: 0, padding: 0 }}>
          {i.grantRoot && <div className="warn" style={{ margin: '4px 0' }}><div>Also grants write access to <code>{homeShort(i.grantRoot)}</code> for the rest of the session.</div></div>}
          <div className="sec">{changes.length ? <PatchFiles changes={changes} /> : <div className="muted">Codex did not send the file list with this request.</div>}</div>
        </div>}
        {!isPatch && req.toolName !== 'Bash' && <div className="tool-body" style={{ border: 0, padding: 0 }}><ToolInputView name={req.toolName || ''} input={req.toolInput} /></div>}
      </FormBody>
      <FormActions>
        <FormDecision action="allow" disabled={!!busy} busy={busy === 'allow'} onClick={() => respond('allow')} data-testid="perm-allow" />
        <button className="btn ok" disabled={!!busy} onClick={() => respond('allow_always')} data-testid="perm-allow-session" title={isPatch ? 'Codex accepts further changes like this for the rest of this session' : 'Codex accepts this command for the rest of this session'}>{busy === 'allow_always' ? <span className="spinner" /> : <ShieldCheck size={14} />} Allow for this session</button>
        <FormDecision action="deny" disabled={!!busy} busy={busy === 'deny'} onClick={() => respond('deny')} data-testid="perm-deny" />
        {onOpen && <button className="btn ghost sm" onClick={onOpen} style={{ marginLeft: 'auto' }}><ExternalLink size={13} /> session</button>}
      </FormActions>
    </SessionForm>
  );
}

function RequestForm({ machine, req, sessionName, onOpen, leadInCard, headExtra, onSelCount, answerOn, onAnswerOnDone, onCompose }: CardProps) {
  const [busy, setBusy] = useState<string | null>(null);
  // 0.18.12: picks and typed text come back from this browser's draft (a reload, the card shown again)
  const [draft0] = useState(() => loadDraft(machine, req.id));
  const [denyOpen, setDenyOpen] = useState(draft0?.denyOpen ?? false);
  const [msg, setMsg] = useState(draft0?.msg ?? '');
  const left = useCountdown(req.expiresAt);
  const tool = req.toolName || req.event;
  const isAsk = tool === 'AskUserQuestion';
  const isPlan = tool === 'ExitPlanMode';
  const ask = isAsk ? S.parse(S.AskUserQuestionInput, req.toolInput) : null;
  const [answers, setAnswers] = useState<string[][]>(draft0?.answers ?? []);
  // ExitPlanMode: mode after plan approval (like the terminal options: auto / manual, plus accept edits)
  const [planMode, setPlanMode] = useState<'default' | 'acceptEdits' | 'auto'>('default');
  const [other, setOther] = useState<string[]>(draft0?.other ?? []);
  const always = alwaysPreview(req);
  const sent = useRef(false);
  useEffect(() => { if (!sent.current) saveDraft(machine, req.id, { answers, other, msg, denyOpen }); }, [machine, req.id, answers, other, msg, denyOpen]);
  const cardRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useKeepScroll(bodyRef, `${machine}/${req.id}`);

  const respond = async (decision: 'allow' | 'deny' | 'allow_always', extra: any = {}) => {
    setBusy(decision);
    try {
      await api(`/api/machines/${encodeURIComponent(machine)}/permissions/${encodeURIComponent(req.id)}/respond`, { body: { decision, ...extra } });
      // the hub confirmed: the draft goes (the card goes with the hub's next snapshot, never before it)
      sent.current = true;
      clearDraft(machine, req.id);
      markAnswered(machine, req.sessionId);
      toast(decision === 'deny' ? 'Denied' : 'Allowed', decision === 'deny' ? 'info' : 'ok', 2500);
    } catch (e: any) {
      toast(e instanceof ApiError && e.code === 'NOT_FOUND' ? 'Request no longer pending (answered in the terminal or timed out)' : `Error: ${e.message}`, 'error');
    } finally { setBusy(null); }
  };

  const toggle = (qi: number, label: string, multi: boolean) => {
    const a = answers.map(x => [...(x || [])]);
    const cur = a[qi] || [];
    a[qi] = multi ? (cur.includes(label) ? cur.filter(x => x !== label) : [...cur, label]) : [label];
    setAnswers(a);
  };
  const askChoices = ask ? ask.questions.map((q, i) => { const sel = [...(answers[i] || [])]; if (other[i]?.trim()) sel.push(other[i].trim()); return sel.join(', '); }) : [];
  const selCount = answers.reduce((n, a) => n + (a?.length || 0), 0) + other.filter(o => o?.trim()).length;
  // 0.27.9 (owner, 9.12.2026: "Send reply" sent his words as a denial and sat next to "Send answer"): one way to answer.
  // Text in a question's own field is an answer; the form goes as soon as anything is answered - a question left open
  // goes as "(not answered)". Enter on an option still waits for every question (a stray Enter must not send half).
  const askComplete = ask ? askChoices.every(c => c.length > 0) : false;
  const askReady = selCount > 0;
  const unanswered = ask ? askChoices.map((c, i) => (c ? 0 : i + 1)).filter(Boolean) : [];
  const askToSend = askChoices.map(c => c || NOT_ANSWERED);
  useEffect(() => { onSelCount?.(selCount); }, [selCount]); // eslint-disable-line react-hooks/exhaustive-deps
  // 0.23.4 (C2): with a model picked in the status line the answers go with `model`: the agent interrupts the turn,
  // switches the model and sends the answers as a message; the steps come back in the answer
  const onModel = isAsk ? answerOn || null : null;
  const [phase, setPhase] = useState<string | null>(null);
  const [aomErr, setAomErr] = useState<string | null>(null);
  useEffect(() => { if (onModel) setAomErr(null); }, [onModel]);
  const respondOnModel = async (model: string, via: 'button' | 'enter') => {
    setBusy('allow'); setAomErr(null);
    const t0 = Date.now();
    setPhase(answerPhase(0));
    const timer = setInterval(() => setPhase(answerPhase(Date.now() - t0)), 300);
    try {
      const r: any = await api(`/api/machines/${encodeURIComponent(machine)}/permissions/${encodeURIComponent(req.id)}/respond`, { body: answerBody(askToSend, respondUi(via, selCount, other), model) });
      sent.current = true;
      clearDraft(machine, req.id);
      markAnswered(machine, req.sessionId);
      const res = answerResult(r || {}, model);
      toast(res.tone === 'ok' ? res.text : `${res.text} ${res.steps.join('; ')}`, res.tone === 'ok' ? 'ok' : 'error', res.tone === 'ok' ? 5000 : 15000);
      onAnswerOnDone?.();
    } catch (e: any) {
      if (e instanceof ApiError && e.code === 'INTERRUPT_FAILED') setAomErr(`The turn was not interrupted, nothing was sent: ${e.message}. The form stays open: answer again, or cancel the model change.`);
      else if (e instanceof ApiError && e.code === 'ANSWER_NOT_SENT') {
        const text = typeof e.data?.message === 'string' ? e.data.message : askChoices.map((c, i) => `${i + 1}. ${ask?.questions[i]?.question || ''}\n   Answer: ${c}`).join('\n');
        window.dispatchEvent(new CustomEvent('longhall:compose', { detail: { machine, sessionId: req.sessionId, text } }));
        onCompose?.();
        sent.current = true;
        clearDraft(machine, req.id);
        setAomErr(`The turn was interrupted but the answers were not sent: ${e.message}. They are in the input box below: check them and send.`);
        toast('The answers were not sent: they are in the input box, ready to send', 'error', 12000);
        onAnswerOnDone?.();
      } else {
        setAomErr(`Not answered: ${e.message}`);
        toast(e instanceof ApiError && e.code === 'NOT_FOUND' ? 'Request no longer pending (answered in the terminal or timed out)' : `Error: ${e.message}`, 'error');
      }
    } finally { clearInterval(timer); setPhase(null); setBusy(null); }
  };
  const sendAnswer = (via: 'button' | 'enter' = 'button') => {
    if (!askReady || busy) return;
    if (onModel) { void respondOnModel(onModel, via); return; }
    void respond('allow', { answers: askToSend, ui: respondUi(via, selCount, other) });
  };
  // 0.16.19: a Deny never drops what was picked in a question card - the picked answers and the "Other" text go to
  // Claude in the denial message; Enter in an empty reason field sends nothing (a stray click on Deny followed by Enter
  // used to deny at once, 9.11.2026)
  const note = ask ? pickedNote(ask.questions, askChoices) : null;
  const sendDeny = (reason: string, via: 'button' | 'enter') => { if (!busy) void respond('deny', { message: denyMessage(reason, note), ...(isAsk ? { ui: respondUi(via, selCount, other) } : {}) }); };

  // 0.18.12: Deny opens its reason field and moves the focus there. A field of this card still composing (dictation
  // not committed; Safari does not focus a clicked button, so the field kept the focus) is left first: its text is
  // committed - or put back by DictInput - before the focus moves (seen 19.11.2026: the dictated answer vanished).
  const openDeny = () => {
    const a = document.activeElement as HTMLElement | null;
    if (a && a !== cardRef.current && cardRef.current?.contains(a) && /^(TEXTAREA|INPUT)$/.test(a.tagName)) a.blur();
    setDenyOpen(true);
  };
  const reason = msg.trim();
  // 0.16.10: Enter sends the answer of a question card once every question has one (multiSelect: the picked ones).
  // Only from inside the card - a picked option (the card itself on Safari, which does not focus a clicked button) or
  // the "Other answer" field (Shift+Enter: a new line there); Enter in the session's input box or anywhere else never
  // reaches it. With nothing picked or typed it sends nothing; on an option it then picks that option.
  const onCardKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!isAsk || e.key !== 'Enter' || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target as HTMLElement;
    const inOther = t.matches('[data-other-answer]');
    const onOpt = t.matches('.opt, .opt-hit');
    if (!(inOther || onOpt || t === e.currentTarget)) return; // header controls, links: their own Enter
    if (inOther && e.shiftKey) return;
    if (inOther ? !askReady : !askComplete) { if (!onOpt) e.preventDefault(); return; }
    e.preventDefault();
    sendAnswer('enter');
  };

  return (
    <SessionForm ref={cardRef} data-perm={req.id} tabIndex={isAsk ? -1 : undefined} onKeyDown={onCardKey}>
      <FormHeading kind={isAsk ? 'question' : 'permission'} title={<>{isAsk ? req.event === 'CodexInput' ? 'Question from Codex' : 'Question from Claude' : isPlan ? 'Plan to approve' : `Permission request: ${mcpName(tool || '') || tool}`}</>} detail={<>{sessionName ? `${sessionName} · ` : ''}{machine} · {left} left</>} controls={headExtra} />
      <FormBody ref={bodyRef}>
        {/* what Claude wrote in this turn before asking (from the terminal screen): 0.16.3 shows it in the session's
            conversation above the card; only the Waiting page, which has no conversation, keeps it here, folded */}
        {leadInCard && req.lead && <details className="perm-lead" data-testid="perm-lead"><summary className="q-head">Claude wrote before asking ({req.lead.length} chars)</summary><div className="perm-lead-text">{req.lead}</div></details>}
        {isAsk && ask ? <QuestionFields questions={ask.questions} answers={answers} other={other} disabled={!!busy} onPick={toggle} attach={req.sessionId ? formAttach(machine, req.sessionId) : undefined}
          onOther={(qi, v) => { setOther(o => { const n = [...o]; n[qi] = v; return n; }); if (!ask.questions[qi].multiSelect && v) setAnswers(a => { const n = [...a]; n[qi] = []; return n; }); }} /> : isPlan ? <div className="plan"><Markdown text={String(req.toolInput?.plan || '')} /></div>
          : <div className="tool-body" style={{ border: 0, padding: 0 }}><ToolInputView name={tool || ''} input={req.toolInput} /></div>}
      </FormBody>
      {denyOpen && !isAsk && (
        <FormActions>
          {/* 0.18.12: the reason wraps and grows like "Other answer" (Shift+Enter: a new line); with a reason typed Deny
              is the default button - Enter sends it (a question card needs a reason for Enter) */}
          <DictInput multiline className="input other-ans deny-reason" data-testid="deny-reason" autoFocus title="Enter sends the denial, Shift+Enter starts a new line"
            placeholder={isAsk ? 'Reason for denial (sent to the session; Enter sends only with a reason)' : 'Reason for denial (sent to the session, optional)'} value={msg} onValue={setMsg}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); const v = e.currentTarget.value.trim() ? e.currentTarget.value : msg; if (isAsk && !v.trim()) return; sendDeny(v, 'enter'); } }} />
          {isAsk && askReady && <button className={reason ? 'btn' : 'btn primary'} disabled={!!busy} onClick={() => sendAnswer('button')} data-testid="deny-send-answer"><Check size={14} /> Send answer</button>}
          <button className={reason ? 'btn danger solid' : 'btn danger'} data-default={reason ? '1' : undefined} disabled={!!busy} onClick={() => sendDeny(msg, 'button')} data-testid="deny-confirm" title={reason ? 'Enter' : undefined}>{busy === 'deny' ? <span className="spinner" /> : <X size={14} />} {isAsk && selCount > 0 ? 'Deny anyway' : 'Deny'}</button>
          <button className="btn ghost" onClick={() => setDenyOpen(false)}>Cancel</button>
        </FormActions>
      )}
      {(!denyOpen || isAsk) && (
        <FormActions>
          {isAsk ? <>
              <FormDecision action="answer" busy={!!busy} disabled={!askReady} onClick={() => sendAnswer('button')} data-testid="ask-send" title="Enter">{phase || answerLabel(onModel)}</FormDecision>
              <button className="btn ghost" disabled={!!busy} onClick={() => sendDeny(CLOSE_FORM_MSG, 'button')} data-testid="ask-close" title="Close the form without answering (Claude waits for your next message)"><X size={14} /> Close form</button>
              {askReady && unanswered.length > 0 && ask && ask.questions.length > 1 && <span className="hint" data-testid="ask-partial">{unanswered.length === 1 ? `Question ${unanswered[0]} is` : `Questions ${unanswered.join(', ')} are`} not answered: {unanswered.length === 1 ? 'it goes' : 'they go'} as "{NOT_ANSWERED}"</span>}
            </>
            : isPlan ? <>
              <select className="input" style={{ width: 'auto' }} value={planMode} onChange={e => setPlanMode(e.target.value as any)} data-testid="plan-mode" title="Session mode after approving the plan">
                <option value="default">then: ask before edits (manual)</option>
                <option value="acceptEdits">then: accept edits</option>
                <option value="auto">then: auto (classifier approves)</option>
              </select>
              <button className="btn ok solid" disabled={!!busy} onClick={() => respond('allow', { mode: planMode })} data-testid="approve-plan">{busy === 'allow' ? <span className="spinner" /> : <Check size={14} />} Approve plan</button>
            </>
            : <>
              <FormDecision action="allow" disabled={!!busy} busy={busy === 'allow'} onClick={() => respond('allow')} />
              <button className="btn ok" disabled={!!busy || !always.possible} title={always.possible ? always.lines.join('\n') : 'no rule to add'} onClick={() => respond('allow_always')}>{busy === 'allow_always' ? <span className="spinner" /> : <ShieldCheck size={14} />} Always allow</button>
            </>}
          {!isAsk && <button className="btn danger" disabled={!!busy} onClick={openDeny} data-testid="perm-deny-open"><X size={14} /> {isPlan ? 'Reject' : 'Deny'}</button>}
          {onOpen && <button className="btn ghost sm" onClick={onOpen} style={{ marginLeft: 'auto' }}><ExternalLink size={13} /> session</button>}
          {(onModel || aomErr) && <div className="answer-on-model" data-testid="form-answer-on-model" role="status">
            {onModel && <span>{ANSWER_ON_MODEL_HELP}</span>}
            {phase && <span data-testid="form-answer-progress">{phase}</span>}
            {aomErr && <div className="warn" role="alert" data-testid="form-answer-error"><div>{aomErr}</div></div>}
          </div>}
        </FormActions>
      )}
      {!isAsk && !isPlan && always.possible && !denyOpen && (
        <RulePreview lines={always.lines} />
      )}
    </SessionForm>
  );
}

/** What "Always allow" adds: one clipped line (a rule with a whole script in it was unreadable), the full rule on click. */
function RulePreview({ lines }: { lines: string[] }) {
  const [open, setOpen] = useState(false);
  const long = lines.length > 1 || lines.some(l => l.length > 140);
  return (
    <div className={`perm-rule${open ? ' open' : ''}`} data-testid="perm-rule">
      "Always allow" will add: {open || !long ? lines.map((l, i) => <div key={i}><code>{l}</code></div>) : <div className="rule-1"><code>{lines[0]}</code></div>}
      {long && <button className="raw-toggle" style={{ marginLeft: 0 }} onClick={() => setOpen(!open)}>{open ? 'collapse' : 'show the full rule'}</button>}
    </div>
  );
}
