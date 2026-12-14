// Waiting cards on the phone, one layout for every kind: hook permission, AskUserQuestion, plan approval, Codex approval,
// Codex (MCP) form, terminal dialog and async question forms. Every answer opens the confirmation sheet first.
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ShieldQuestion, HelpCircle, ClipboardList, TerminalSquare, FileQuestion, ImagePlus, X } from 'lucide-react';
import { imageFiles, joinImageRefs, splitImageRefs } from '../formFold';
import { sessPath } from '../api';
import { asyncAnswerText, asyncDenialText, type AsyncQuestion } from '../asyncQuestions';
import { LinkedText } from '../components/LinkedText';
import { Markdown } from '../components/Markdown';
import { MessageQuote } from '../components/MessageQuote';
import { parseMessage, quotedPreview } from '../messageQuote';
import { toolSummary } from '../components/ToolCall';
import type { PermissionRequest, TuiDialog } from '../types';
import { answeredEcho, forgetAnswered, noteAnswered, relTime, toolDetail, toolLine, type WaitItem } from './present';
import type { SessionNode } from '../types';
import type { Confirm } from './ui';

export type Ask = (c: Confirm) => void;
export interface CardEnv { enabled: boolean; canMessage: boolean; ask: Ask; post: (path: string, body: any) => Promise<any>; send: (machine: string, sessionId: string, text: string) => Promise<void>; onOpen?: () => void; sessionLabel: string;
  /** 0.26.1: uploads an image to the session's machine for a form's free-text answer (returns its path); absent: no images */
  upload?: (machine: string, sessionId: string, blob: Blob, mediaType: string) => Promise<string>; onError?: (message: string) => void }

/** 0.26.1: a form's free-text answer: grows with the text; an image is pasted or added with the small button in the
 * field's corner (it never narrows the field), uploaded to the session's machine and named in the answer. */
function OtherField({ value, onChange, label, placeholder, disabled, machine, sessionId, env }: { value: string; onChange: (v: string) => void; label: string; placeholder: string; disabled?: boolean; machine: string; sessionId: string; env: CardEnv }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const latest = useRef(value);
  latest.current = value;
  const [thumbs, setThumbs] = useState<{ path: string; url: string }[]>([]);
  const [busy, setBusy] = useState(0);
  const upload = env.upload && sessionId ? env.upload : null;
  // the field shows the typed text; the image references stay in the answer (after the text) and show as thumbnails
  const parts = splitImageRefs(value);
  useLayoutEffect(() => { const el = ref.current; if (!el) return; el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight + 2, 200)}px`; }, [parts.text]);
  const add = async (files: File[]) => {
    if (!upload || !files.length) return;
    setBusy(n => n + files.length);
    for (const f of files) {
      try { const path = await upload(machine, sessionId, f, f.type); const cur = splitImageRefs(latest.current); onChange(joinImageRefs(cur.text, [...cur.paths, path])); setThumbs(t => [...t, { path, url: URL.createObjectURL(f) }]); }
      catch (e: any) { env.onError?.(`Image not attached: ${e.message}`); }
      finally { setBusy(n => n - 1); }
    }
  };
  const drop = (path: string) => { const cur = splitImageRefs(latest.current); onChange(joinImageRefs(cur.text, cur.paths.filter(p => p !== path))); setThumbs(t => t.filter(x => { if (x.path === path) URL.revokeObjectURL(x.url); return x.path !== path; })); };
  return <div className="m-other">
    <div className={`m-other-box${upload ? ' with-img' : ''}`}>
      <textarea ref={ref} rows={1} className="m-input m-other-input" aria-label={label} placeholder={upload ? `${placeholder} (or an image)` : placeholder} value={parts.text} disabled={disabled}
        onChange={e => onChange(joinImageRefs(e.target.value, parts.paths))} onPaste={e => { if (!upload) return; const files = imageFiles(e.clipboardData?.files); if (files.length) { e.preventDefault(); void add(files); } }} />
      {upload && !disabled && <button type="button" className="m-other-img" data-testid="other-image" aria-label="Attach an image to this answer" onClick={() => picker.current?.click()}>{busy ? <span className="m-spin" /> : <ImagePlus size={17} />}</button>}
      {upload && <input ref={picker} type="file" accept="image/*" multiple hidden onChange={e => { void add(imageFiles(e.target.files)); e.target.value = ''; }} />}
    </div>
    {thumbs.length > 0 && <div className="m-attachments m-other-thumbs">{thumbs.map(t => <span key={t.path} className="m-thumb"><img src={t.url} alt="Attached image" />{!disabled && <button type="button" className="m-thumb-x" aria-label="Remove image" onClick={() => drop(t.path)}><X size={14} /></button>}</span>)}</div>}
  </div>;
}

const KIND_ICON = { permission: ShieldQuestion, question: HelpCircle, plan: ClipboardList, 'codex-approval': ShieldQuestion, 'codex-form': FileQuestion, dialog: TerminalSquare, form: FileQuestion } as const;

function Card({ kind, eyebrow, title, time, children, actions, testId }: { kind: keyof typeof KIND_ICON; eyebrow: string; title?: string; time?: string; children?: ReactNode; actions?: ReactNode; testId?: string }) {
  const Icon = KIND_ICON[kind];
  return <article className={`m-card m-card-${kind}`} data-kind={kind} data-testid={testId}>
    <div className="m-card-eyebrow"><Icon size={14} aria-hidden="true" /><span>{eyebrow}</span>{time && <time>{time}</time>}</div>
    {title && <h2 className="m-card-title">{title}</h2>}
    {children && <div className="m-card-body">{children}</div>}
    {actions && <div className="m-card-actions">{actions}</div>}
  </article>;
}

const respondPath = (machine: string, id: string) => `/api/machines/${encodeURIComponent(machine)}/permissions/${encodeURIComponent(id)}/respond`;
const expires = (iso: string | undefined) => { const t = iso ? Date.parse(iso) - Date.now() : NaN; return Number.isFinite(t) && t > 0 ? `${relTime(new Date(Date.now() - t).toISOString())} left` : ''; };

/** 0.26.9: an answered card hides at once and the answer goes in the background; when the hub refuses it (or
 * Antigravity kept its dialog open) the card comes back and the error shows. 0.26.12 (owner, 6.12): it collapses at
 * once to one line with the answer (instead of vanishing) until the hub drops the request. 0.26.21: the answer is
 * also remembered for the session (`mark`), so the card the hub shows for a few seconds after it drops the request
 * (the terminal dialog of the same question, or the form the tree still lists) stays this one line. */
function useAnswered(env: CardEnv, mark?: { machine: string; sessionId: string; session?: SessionNode | null; form?: string }): [string | null, CardEnv] {
  const [answered, setAnswered] = useState<string | null>(null);
  return [answered, { ...env, ask: c => {
    const text = c.summary || c.title.replace(/\?$/, '');
    setAnswered(text);
    if (mark) noteAnswered(mark.machine, mark.sessionId, text, mark.session, mark.form ?? null);
    const back = () => { setAnswered(null); if (mark) forgetAnswered(mark.machine, mark.sessionId, text); };
    env.ask({ ...c, run: async () => {
      try { const r: any = await c.run(); if (r?.closed === false) back(); } catch (e) { back(); throw e; }
    } });
  } }];
}

function Answered({ text }: { text: string }) {
  return <div className="m-card m-card-answered" data-testid="answered-card"><Check size={15} aria-hidden="true" /><span>{text}</span></div>;
}

export function WaitCard({ item, env: outer }: { item: WaitItem; env: CardEnv }) {
  // only an answered request leaves an echo: a terminal dialog answered here keeps its own card (and its line)
  const [answered, env] = useAnswered(outer, item.req ? { machine: item.machine, sessionId: item.sessionId, session: item.session } : undefined);
  if (answered != null) return <Answered text={answered} />;
  const echo = answeredEcho(item);
  if (echo != null) return <Answered text={echo} />;
  if (item.req) {
    switch (item.kind) {
      case 'question': return <QuestionCard machine={item.machine} req={item.req} env={env} />;
      case 'plan': return <PlanCard machine={item.machine} req={item.req} env={env} />;
      case 'codex-form': return <ElicitationCard machine={item.machine} req={item.req} env={env} />;
      default: return <PermissionCard machine={item.machine} req={item.req} env={env} codex={item.kind === 'codex-approval'} />;
    }
  }
  if (item.kind === 'dialog' && item.session?.dialog) return <DialogCard machine={item.machine} sessionId={item.sessionId} dialog={item.session.dialog} lead={item.session.dialogLead} env={env}
    agy={item.session.tool === 'antigravity' ? item.session.agy?.permissionChoices ?? [] : null} />;
  return <Card kind="form" eyebrow="Form" title="A form waits for your answer" testId="wait-form" actions={env.onOpen && <button type="button" className="m-btn m-btn-primary" onClick={env.onOpen}>Open session</button>}><p className="m-muted">Open the session to read and answer it.</p></Card>;
}

function Detail({ name, input }: { name: string; input: any }) {
  const parts = toolDetail(name, input);
  return <>{parts.map((p, i) => <div key={i} className="m-tool-sec"><div className="m-tool-label">{p.label}</div><pre className={`m-pre${p.diff ? ' m-diff' : ''}`}>{p.text.length > 3000 ? `${p.text.slice(0, 3000)}\n…` : p.text}</pre></div>)}</>;
}

function PermissionCard({ machine, req, env, codex }: { machine: string; req: PermissionRequest; env: CardEnv; codex: boolean }) {
  const tool = req.toolName || 'Permission request';
  const line = toolLine(tool, req.toolInput, toolSummary);
  const reason = codex && typeof req.toolInput?.reason === 'string' ? req.toolInput.reason : null;
  const title = codex ? (tool === 'apply_patch' ? 'Codex: file changes' : tool === 'Bash' ? 'Codex: run a command' : `Codex: ${tool}`) : tool;
  return <Card kind={codex ? 'codex-approval' : 'permission'} eyebrow={codex ? 'Codex approval' : 'Permission'} title={title} time={expires(req.expiresAt)} testId="wait-permission"
    actions={<>
      <button type="button" className="m-btn m-btn-primary" disabled={!env.enabled} onClick={() => env.ask({ title: 'Allow once?', detail: `${env.sessionLabel} · ${machine}\n${line.tool}${line.target ? ` · ${line.target}` : ''}\n\nAllow this request once.`, run: () => env.post(respondPath(machine, req.id), { decision: 'allow' }) })}>Allow once</button>
      <button type="button" className="m-btn m-btn-danger-outline" disabled={!env.enabled} onClick={() => env.ask({ title: 'Deny this request?', detail: `${env.sessionLabel} · ${machine}\n${line.tool}${line.target ? ` · ${line.target}` : ''}\n\nDeny this request.`, danger: true, run: () => env.post(respondPath(machine, req.id), { decision: 'deny' }) })}>Deny</button>
    </>}>
    {req.lead && <p className="m-lead"><LinkedText text={req.lead.length > 500 ? `${req.lead.slice(0, 500)}…` : req.lead} /></p>}
    {reason && <p className="m-lead">{reason}</p>}
    <Detail name={tool} input={req.toolInput} />
  </Card>;
}

type Q = { question: string; header?: string; multiSelect?: boolean; options?: { label: string; description?: string; preview?: string }[] };
function QuestionCard({ machine, req, env }: { machine: string; req: PermissionRequest; env: CardEnv }) {
  const questions: Q[] = Array.isArray(req.toolInput?.questions) ? req.toolInput.questions : [];
  const [answers, setAnswers] = useState<Record<number, string[]>>({});
  const [other, setOther] = useState<Record<number, string>>({});
  const choices = questions.map((_, i) => [...(answers[i] || []), other[i] || ''].filter(Boolean).join(', '));
  const ready = questions.length > 0 && choices.every(c => c.trim());
  const label = env.sessionLabel;
  const send = (picks: string[]) => env.ask({ title: 'Send this answer?', summary: questions.map((q, i) => `${q.header || q.question} → ${picks[i]}`).join(' · '),
    detail: `${label} · ${machine}\n${questions.map((q, i) => `${q.header || q.question}\n→ ${picks[i]}`).join('\n\n')}`, run: () => env.post(respondPath(machine, req.id), { decision: 'allow', answers: picks }) });
  // 0.26.12 (owner, 6.12): one question with one choice - a tap on an option is the answer, like Claude Code itself
  // 0.28.0 (owner, 9.12.2026, #10240: a mail was approved with one tap, its text never shown): a form whose options
  // carry a text to read (a preview) shows it and is never answered with one tap
  const hasPreview = questions.some(q => q.options?.some(o => o.preview?.trim()));
  const oneTap = questions.length === 1 && !questions[0].multiSelect && !hasPreview;
  // 0.26.14 (owner, 6.12): long option notes show one line until "Show all"; the options stay in view.
  // 0.26.19 (owner, 7.12): the question itself is always shown whole - never clamped.
  const [full, setFull] = useState(false);
  const long = questions.some(q => q.options?.some(o => (o.description || '').length > 60));
  const decline = () => env.ask({ title: 'Decline the question?', detail: `${label} · ${machine}\nDecline: ${questions.map(q => q.question).join(' / ')}`, danger: true, run: () => env.post(respondPath(machine, req.id), { decision: 'deny' }) });
  // 0.26.14 (owner, 6.12): compact on the phone - one tap: the header in the eyebrow, no title line, and Decline as a
  // link next to "Show all"; Send answer only once an answer of your own is typed
  const typed = Object.values(other).some(v => v.trim());
  const compact = oneTap && !typed;
  return <Card kind="question" eyebrow={questions.length === 1 && questions[0].header ? `Question · ${questions[0].header}` : questions.length > 1 ? `${questions.length} questions` : 'Question'} time={expires(req.expiresAt)} testId="wait-question"
    actions={compact ? undefined : <>
      <button type="button" className="m-btn m-btn-primary" disabled={!env.enabled || !ready} onClick={() => send(choices)}>Send answer</button>
      <button type="button" className="m-btn m-btn-danger-outline" disabled={!env.enabled} onClick={decline}>Decline</button>
    </>}>
    {questions.map((q, i) => { const quote = quotedPreview(q.options); return <fieldset key={i} className={`m-q${long && !full ? ' m-q-compact' : ''}`} disabled={!env.enabled}>
      <legend><LinkedText text={q.question} /></legend>
      {quote && <MessageQuote msg={quote.msg} />}
      {(long || compact) && i === 0 && <div className="m-q-links">
        {long && <button type="button" className="m-link-btn m-q-more" data-testid="question-more" onClick={() => setFull(!full)}>{full ? 'Show less' : 'Show all'}</button>}
        {compact && <button type="button" className="m-link-btn m-q-decline" data-testid="question-decline" disabled={!env.enabled} onClick={decline}>Decline</button>}
      </div>}
      {q.options?.map(o => <label className="m-option" key={o.label}>
        <input type={q.multiSelect ? 'checkbox' : 'radio'} name={`${req.id}-${i}`} checked={(answers[i] || []).includes(o.label)} onChange={() => oneTap ? send([o.label]) : setAnswers(a => ({ ...a, [i]: q.multiSelect ? (a[i] || []).includes(o.label) ? a[i].filter(v => v !== o.label) : [...(a[i] || []), o.label] : [o.label] }))} />
        <span><span className="m-option-label">{o.label}</span>{o.description && <span className="m-option-desc"><LinkedText text={o.description} /></span>}<PhonePreview text={o.preview} quoted={quote?.text} earlier={q.options!.slice(0, q.options!.indexOf(o)).map(x => x.preview?.trim())} /></span>
      </label>)}
      <OtherField label={`Other answer${questions.length > 1 ? ` ${i + 1}` : ''}`} placeholder="Other answer" value={other[i] || ''} disabled={!env.enabled} machine={machine} sessionId={req.sessionId || ''} env={env}
        onChange={v => { setOther(o => ({ ...o, [i]: v })); if (!q.multiSelect && v) setAnswers(a => ({ ...a, [i]: [] })); }} />
    </fieldset>; })}
  </Card>;
}

/** 0.28.0: an option's preview on the phone - the quoted message is referred to, a repeated text too. */
function PhonePreview({ text, quoted, earlier }: { text?: string; quoted?: string | null; earlier: (string | undefined)[] }) {
  const t = text?.trim();
  if (!t) return null;
  if (t === quoted) return <span className="m-option-desc" data-testid="opt-preview-quoted">Sends the message quoted above.</span>;
  const same = earlier.indexOf(t);
  if (same >= 0) return <span className="m-option-desc" data-testid="opt-preview-same">Same content as option {same + 1}.</span>;
  const msg = parseMessage(t);
  return msg ? <MessageQuote msg={msg} testId="opt-preview-msg" /> : <pre className="m-pre" data-testid="opt-preview">{t}</pre>;
}

function PlanCard({ machine, req, env }: { machine: string; req: PermissionRequest; env: CardEnv }) {
  const plan = String(req.toolInput?.plan || '');
  return <Card kind="plan" eyebrow="Plan approval" title="Approve the plan?" time={expires(req.expiresAt)} testId="wait-plan"
    actions={<>
      <button type="button" className="m-btn m-btn-primary" disabled={!env.enabled} onClick={() => env.ask({ title: 'Approve this plan?', detail: `${env.sessionLabel} · ${machine}\n${plan.split('\n').find(l => l.trim())?.replace(/^#+\s*/, '') || 'Plan'}\n\nThe session starts working. Plan approvals from the phone keep manual permissions.`, run: () => env.post(respondPath(machine, req.id), { decision: 'allow' }) })}>Approve plan</button>
      <button type="button" className="m-btn m-btn-danger-outline" disabled={!env.enabled} onClick={() => env.ask({ title: 'Keep planning?', detail: `${env.sessionLabel} · ${machine}\nReject this plan; the session keeps planning.`, danger: true, run: () => env.post(respondPath(machine, req.id), { decision: 'deny' }) })}>Keep planning</button>
    </>}>
    <div className="m-plan m-md"><Markdown text={plan} /></div>
  </Card>;
}

function ElicitationCard({ machine, req, env }: { machine: string; req: PermissionRequest; env: CardEnv }) {
  const input = req.toolInput || {};
  const fields = Object.entries(input.requested_schema?.properties || {}) as [string, any][];
  return <Card kind="codex-form" eyebrow="Codex form" title={req.toolName || 'Codex form'} time={expires(req.expiresAt)} testId="wait-codex-form"
    actions={<button type="button" className="m-btn m-btn-danger-outline" disabled={!env.enabled} onClick={() => env.ask({ title: 'Decline this form?', detail: `${env.sessionLabel} · ${machine}\n${String(input.message || req.toolName || 'Codex form')}\n\nDecline without answering.`, danger: true, run: () => env.post(respondPath(machine, req.id), { decision: 'deny' }) })}>Decline</button>}>
    <p className="m-lead"><LinkedText text={String(input.message || 'An MCP server asks for your input.')} /></p>
    {fields.length > 0 && <ul className="m-fields">{fields.map(([k, f]) => <li key={k}>{f?.title || k}{input.requested_schema?.required?.includes(k) ? ' *' : ''}</li>)}</ul>}
    <p className="m-muted">Fill in this form in the Longhall panel on your computer; the phone can only decline it.</p>
  </Card>;
}

type AgyChoice = { decision: 'yes' | 'no' | 'session'; label: string };

/** Terminal dialog; for Antigravity with permission choices: Allow once / Allow in this conversation / Deny, sent as
 * an agy-decision (like the panel's DialogBanner), each confirmed in the sheet first. */
function DialogCard({ machine, sessionId, dialog, lead, env, agy }: { machine: string; sessionId: string; dialog: TuiDialog; lead?: string | null; env: CardEnv; agy: AgyChoice[] | null }) {
  const answerable = ['question', 'permission', 'plan'].includes(dialog.kind);
  const usable = dialog.options.filter(o => !o.needsText);
  const choices = agy ?? [];
  const what = [dialog.question, dialog.text && dialog.text !== dialog.question ? dialog.text.split('\n').find(l => l.trim())?.trim().slice(0, 300) : ''].filter(Boolean).join('\n');
  const decide = (decision: AgyChoice['decision'], title: string, outcome: string, danger?: boolean) => env.ask({
    title, danger, detail: `${env.sessionLabel} · ${machine}\n${what || 'Antigravity permission'}\n\n${outcome}`,
    // a reply with closed === false (agy still shows the dialog) is reported by the app's post helper (AGY_STILL_OPEN)
    run: () => env.post(sessPath(machine, sessionId, '/agy-decision'), { dialogId: dialog.id, decision, confirm: true }),
  });
  const session = choices.find(o => o.decision === 'session');
  const agyActions = choices.length > 0 && <>
    <button type="button" className="m-btn m-btn-primary" data-testid="agy-allow-once" disabled={!env.enabled} onClick={() => decide('yes', 'Allow once?', 'Allow this request once.')}>Allow once</button>
    {session && <button type="button" className="m-btn" data-testid="agy-allow-session" disabled={!env.enabled} onClick={() => decide('session', 'Allow in this conversation?', `${session.label}\n\nAllow this kind of request for the rest of this conversation.`)}>Allow in this conversation</button>}
    <button type="button" className="m-btn m-btn-danger-outline" data-testid="agy-deny" disabled={!env.enabled} onClick={() => decide('no', 'Deny this request?', 'Deny this request.', true)}>Deny</button>
  </>;
  // dialogs without Antigravity decision choices are answered with the terminal's own options (through /dialog)
  const terminalOptions = !choices.length && answerable && usable.length > 0 && <div className="m-options">{usable.map(o => <button type="button" key={o.key} className="m-btn m-btn-option" disabled={!env.enabled} onClick={() => env.ask({ title: 'Answer the terminal?', detail: `${env.sessionLabel} · ${machine}\n${dialog.question || dialog.kind}\n→ ${o.label}`, run: () => env.post(sessPath(machine, sessionId, '/dialog'), { dialogId: dialog.id, key: o.key }) })}><span className="m-key">{o.key}</span>{o.label}</button>)}</div>;
  const terminalOnly = !choices.length && (!answerable || usable.length < dialog.options.length || !dialog.options.length);
  return <Card kind="dialog" eyebrow={agy ? `Antigravity ${dialog.kind}` : `Terminal ${dialog.kind}`} title={dialog.question || (agy ? 'Antigravity decision' : 'Terminal dialog')} testId="wait-dialog"
    actions={agyActions || terminalOptions || undefined}>
    {lead && <p className="m-lead"><LinkedText text={lead.length > 400 ? `${lead.slice(0, 400)}…` : lead} /></p>}
    {dialog.text && dialog.text !== dialog.question && <pre className="m-pre">{dialog.text.length > 2500 ? `${dialog.text.slice(0, 2500)}\n…` : dialog.text}</pre>}
    {terminalOnly && <p className="m-muted">Text input, settings and trust dialogs must be answered in the terminal.</p>}
  </Card>;
}

/** Async question form (Codex request_user_input, Claude forms): answered with a confirmed message to the session. */
export function AsyncFormCard({ machine, sessionId, form, env: outer }: { machine: string; sessionId: string; form: AsyncQuestion; env: CardEnv }) {
  const [answered, env] = useAnswered(outer, { machine, sessionId, form: form.id });
  const [picked, setPicked] = useState<Record<number, string>>({});
  const sendForm = (list: string[]) => { let text = ''; try { text = asyncAnswerText(form, list); } catch { return; }
    env.ask({ title: 'Send this answer?', summary: form.questions.map((q, i) => `${q.title} → ${list[i]}`).join(' · '), detail: `${env.sessionLabel} · ${machine}\n${form.questions.map((q, i) => `${q.title}\n→ ${list[i]}`).join('\n\n')}`, run: () => env.send(machine, sessionId, text) }); };
  const [other, setOther] = useState<Record<number, string>>({});
  const answers = form.questions.map((_, i) => (other[i] || picked[i] || '').trim());
  const ready = answers.every(Boolean);
  const enabled = env.enabled && env.canMessage;
  if (answered != null) return <Answered text={answered} />;
  return <Card kind="form" eyebrow="Form" title={form.questions.length === 1 ? 'Question' : `${form.questions.length} questions`} testId="wait-async-form"
    actions={env.canMessage ? <>
      <button type="button" className="m-btn m-btn-primary" disabled={!enabled || !ready} onClick={() => sendForm(answers)}>Send answer</button>
      <button type="button" className="m-btn m-btn-danger-outline" disabled={!enabled} onClick={() => env.ask({ title: 'Decline this form?', detail: `${env.sessionLabel} · ${machine}\nDecline: ${form.questions.map(q => q.title).join(' / ')}`, danger: true, run: () => env.send(machine, sessionId, asyncDenialText(form, '')) })}>Decline</button>
    </> : undefined}>
    {form.questions.map((q, i) => <fieldset key={i} className="m-q" disabled={!enabled}>
      <legend><LinkedText text={q.title} /></legend>
      {q.options.map(o => <label key={o} className="m-option"><input type="radio" name={`${form.id}-${i}`} checked={picked[i] === o && !other[i]} onChange={() => { if (form.questions.length === 1) { sendForm([o]); return; } setPicked(p => ({ ...p, [i]: o })); setOther(v => ({ ...v, [i]: '' })); }} /><span className="m-option-label">{o}</span></label>)}
      <OtherField label="Other answer" placeholder="Other answer" value={other[i] || ''} disabled={!enabled} machine={machine} sessionId={sessionId} env={env} onChange={v => setOther(o => ({ ...o, [i]: v }))} />
    </fieldset>)}
    {!env.canMessage && <p className="m-muted">This device cannot send messages; answer this form in the panel.</p>}
  </Card>;
}
