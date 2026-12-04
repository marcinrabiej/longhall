import { SessionForm, FormHeading, FormBody, FormActions, FormDecision } from './SessionForm';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useKeepScroll } from '../keepScroll';
import { api, ApiError, sessPath } from '../api';
import { asyncAnswerText, asyncDenialText, type AsyncQuestion as Question } from '../asyncQuestions';
import { DictInput } from './DictInput';
import { QuestionFields, formAttach } from './QuestionFields';
import type { ToolCtx } from './ToolCall';
import { FoldedForm } from './FoldedForm';
import { foldSummary } from '../formFold';

export const AsyncQuestionContext = createContext({ writable: false, answered: new Set<string>(), docked: false });
type Receipt = { status: string; answers: string[]; inboxId?: number };

export function AsyncQuestion({ question, ctx, headExtra, onSelCount }: { question: Question; ctx: ToolCtx; headExtra?: ReactNode; onSelCount?: (count: number) => void }) {
  const { writable, answered } = useContext(AsyncQuestionContext);
  const key = `longhall-async-answer:${JSON.stringify([ctx.machine, ctx.sessionId, question.id])}`;
  const read = (): Receipt | null => {
    try { const r = JSON.parse(localStorage.getItem(key) || 'null'); return r && typeof r.status === 'string' && Array.isArray(r.answers) ? r : null; } catch { return null; }
  };
  const [receipt, setReceipt] = useState(read);
  const [answers, setAnswers] = useState<string[]>(() => receipt?.answers ?? question.questions.map(() => ''));
  const [error, setError] = useState('');
  const [denyOpen, setDenyOpen] = useState(false);
  const [reason, setReason] = useState('');
  const picked = answers.filter(a => a.trim()).length;
  useEffect(() => { onSelCount?.(picked); }, [picked, onSelCount]);
  const sending = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  useKeepScroll(bodyRef, `${ctx.machine}/${question.id}`);
  const delivered = answered.has(question.id);
  const locked = !writable || delivered || !!receipt;
  const save = (r: Receipt | null, requireStorage = false) => {
    // Persist before the request: a reload after a lost response must not silently resend.
    try { if (r) localStorage.setItem(key, JSON.stringify(r)); else localStorage.removeItem(key); }
    catch (e) { if (requireStorage) throw e; }
    setReceipt(r);
  };
  const inboxId = receipt?.inboxId;
  useEffect(() => {
    if (!inboxId || delivered) return;
    let alive = true;
    const refresh = async () => {
      try {
        const { messages } = await api(sessPath(ctx.machine, ctx.sessionId, '/inbox'));
        const row = messages.find((m: { id: number }) => m.id === inboxId);
        if (!alive || !row) return;
        if (row.status === 'cancelled' || row.status === 'failed') {
          save(null); setError(row.status === 'cancelled' ? 'Delivery cancelled. You can answer again.' : 'Not delivered. You can answer again.');
        } else if (row.status === 'delivered' || row.status === 'uncertain') {
          save({ answers, status: row.status === 'delivered' ? 'Delivered to Codex.' : 'Delivery not confirmed. Check the conversation before trying again.' });
        }
      } catch { /* keep the receipt until the hub confirms the outcome */ }
    };
    void refresh();
    const timer = setInterval(refresh, 3000);
    return () => { alive = false; clearInterval(timer); };
  }, [ctx.machine, ctx.sessionId, inboxId, delivered]);
  const send = async (denied = false) => {
    if (locked || sending.current) return;
    const existing = read();
    if (existing) { setReceipt(existing); return; }
    let text: string;
    try { text = denied ? asyncDenialText(question, reason) : asyncAnswerText(question, answers); } catch (e: any) { setError(e.message); return; }
    sending.current = true;
    setError('');
    try { save({ status: 'pending', answers }, true); } catch {
      setError('Could not save delivery status in this browser. Send your answer using the message box instead.');
      sending.current = false;
      return;
    }
    try {
      const r = await api(sessPath(ctx.machine, ctx.sessionId, '/send'), { body: { text, force: true, queue: true } });
      const status = r?.queued ? 'Queued on the hub. Delivery and cancellation are shown in the session inbox.' : r?.steered ? 'Added to the running Codex turn.' : 'Accepted for a new Codex turn.';
      save({ status, answers, ...(r?.queued && r.inboxId ? { inboxId: r.inboxId } : {}) });
    } catch (e: any) {
      // Retry only when the server proves that nothing was delivered. A transport
      // error is ambiguous: keep the answers and require checking history/inbox.
      if (e instanceof ApiError && (e.data?.notSent === true || ['READ_ONLY', 'FORBIDDEN', 'BAD_PARAMS', 'OFFLINE'].includes(e.code))) {
        save(null); setError(`Not sent: ${e.message}`);
      } else {
        save({ status: 'Delivery not confirmed. Check the conversation and inbox before sending another answer through the message box.', answers });
      }
    } finally { sending.current = false; }
  };
  const qs = question.questions.map(q => ({ question: q.title, options: q.options.map(label => ({ label })) }));
  const form = <SessionForm className="async-question" tabIndex={-1} onKeyDown={e => { const t = e.target as HTMLElement; if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing && (t.matches('.opt, .opt-hit, [data-other-answer]')) && answers.every(a => a.trim()) && !locked && !denyOpen) { e.preventDefault(); void send(); } }} data-testid="async-question" data-question={question.id}>
    <FormHeading kind="question" title="Question from Codex" controls={headExtra} />
    <FormBody ref={bodyRef}>
      <QuestionFields questions={qs} answers={question.questions.map((q, i) => q.options.includes(answers[i]) ? [answers[i]] : [])}
        other={question.questions.map((q, i) => q.options.includes(answers[i]) ? '' : answers[i])} disabled={locked}
        onPick={(i, value) => setAnswers(a => a.map((v, n) => n === i ? v === value ? '' : value : v))}
        onOther={(i, value) => setAnswers(a => a.map((v, n) => n === i ? value : v))} attach={writable ? formAttach(ctx.machine, ctx.sessionId) : undefined} />
    {error && <p role="alert" className="err">{error}</p>}
    <p role="status">{delivered ? 'Answer recorded in the conversation.' : receipt ? receipt.status === 'pending' ? 'Sending or delivery not confirmed. Check the conversation and inbox before sending again.' : receipt.status : !writable ? 'Read-only session. Answer in the client that owns it.' : ''}</p>
    </FormBody>
    {!locked && !denyOpen && <FormActions><FormDecision action="answer" disabled={answers.some(a => !a.trim())} onClick={() => void send()} data-testid="ask-send" /><FormDecision action="deny" onClick={() => setDenyOpen(true)} data-testid="perm-deny-open" /></FormActions>}
    {!locked && denyOpen && <FormActions>
      <DictInput multiline className="input deny-reason" autoFocus placeholder="Reason for denial (optional)" value={reason} onValue={setReason} data-testid="deny-reason" />
      <button type="button" className="btn danger" onClick={() => void send(true)} data-testid="deny-confirm">Deny</button>
      <button type="button" className="btn ghost" onClick={() => setDenyOpen(false)}>Cancel</button>
    </FormActions>}
  </SessionForm>;
  // 0.26.1: answered (the conversation has the answer): one line, a tap opens the form as it was sent
  if (!delivered) return form;
  const titles = question.questions.map(q => ({ question: q.title }));
  const summary = answers.some(a => a.trim()) ? foldSummary(titles, answers) : titles.map(q => q.question).join(' · ');
  return <FoldedForm testId="async-question-folded" state="answered" summary={summary}>{form}</FoldedForm>;
}
