// The full form of a Longhall request that expired while its terminal dialog still waits (0.16.10, "C"). The terminal
// screen shows a question cut to its width, without the options' descriptions and previews (and a plan cut to the
// screen), so the panel shows what Claude asked - kept by the agent, also across its restart - above the options read
// from the screen. The answer still goes to the terminal as keys, checked against the dialog's fingerprint:
// - one question with a single answer: the options here are the answer (each one sends its key from the screen);
// - several questions or multiple choice: keys are fragile there, so this is the content to read, and the answer is
//   given with the screen's options below (one at a time) or in the terminal.
import type { PermissionRequest, TuiDialog } from '../types';
import * as S from './toolSchemas';
import { Markdown } from './Markdown';
import { LinkedText, OptButton, hasLinks } from './LinkedText';
import { OptPreview } from './QuestionFields';
import { MessageQuote } from './MessageQuote';
import { quotedPreview } from '../messageQuote';

const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();

/** Whether this expired request gets a full form (questions and plans; a permission's command is on the screen already). */
export const hasExpiredForm = (exp: PermissionRequest | null | undefined) => !!exp && (exp.toolName === 'AskUserQuestion' || exp.toolName === 'ExitPlanMode');

/** The screen option (key) with the same label as a question's option, if the dialog shows it. */
export function screenKey(d: TuiDialog, label: string): string | null {
  const l = norm(label);
  const o = d.options.find(x => !x.needsText && norm(x.label) === l);
  return o ? o.key : null;
}

export function ExpiredForm({ exp, dialog, busy, onChoose }: { exp: PermissionRequest; dialog: TuiDialog; busy: string | null; onChoose: (key: string, label: string) => void }) {
  if (exp.toolName === 'ExitPlanMode') {
    return <div className="expired-form" data-testid="expired-form">
      <div className="q-head">Plan from Claude (full text)</div>
      <div className="plan expired-plan"><Markdown text={String(exp.toolInput?.plan || '')} /></div>
    </div>;
  }
  const ask = S.parse(S.AskUserQuestionInput, exp.toolInput);
  if (!ask) return null;
  const single = ask.questions.length === 1 && !ask.questions[0].multiSelect;
  return (
    <div className="expired-form" data-testid="expired-form">
      {ask.questions.map((q, qi) => { const quote = quotedPreview(q.options); return (
        <div key={qi} className="q">
          {q.header && <div className="q-head">{q.header}</div>}
          <div className="q-title"><LinkedText text={q.question} />{q.multiSelect ? <span className="muted" style={{ fontWeight: 400 }}> (multiple choice)</span> : null}</div>
          {quote && <MessageQuote msg={quote.msg} />}
          <div className="opts">
            {q.options.map((o, oi) => {
              const key = single ? screenKey(dialog, o.label) : null;
              const body = <>
                <span className="n">{key || oi + 1}</span>
                <span className="opt-main"><div>{o.label}</div>{o.description && <div className="d"><LinkedText text={o.description} /></div>}<OptPreview options={q.options} i={oi} quoted={quote?.text} /></span>
              </>;
              return key
                ? <OptButton key={oi} linked={hasLinks(o.description) || (o.preview?.trim() !== quote?.text && hasLinks(o.preview))} label={o.label} data-testid="expired-opt" data-key={key} disabled={!!busy} onPick={() => onChoose(key, o.label)} title="Choose this answer (sent to the terminal)">{busy === key ? <span className="spinner" /> : null}{body}</OptButton>
                : <div key={oi} className="opt static" data-testid="expired-opt-static">{body}</div>;
            })}
          </div>
        </div>
      ); })}
      {!single && <div className="faint expired-note" data-testid="expired-note">{ask.questions.length > 1 ? 'Several questions' : 'Multiple choice'}: answer in the terminal, or with the options from the screen below (they answer the question the terminal shows now).</div>}
    </div>
  );
}
