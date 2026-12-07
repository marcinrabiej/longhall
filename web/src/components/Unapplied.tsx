// 0.18.12: a decision sent from the panel reached Claude Code's hook, but the terminal dialog stayed
// (seen 19.11.2026: a Deny with a reason was not taken; Esc in the terminal then sent Claude only a bare
// "rejected" and the reason was lost). The agent keeps the request as "unapplied" with what was sent; the dialog banner
// warns and shows it, and offers to deliver it another way: Esc in the terminal, then the reason as a message.
import { useState } from 'react';
import { AlertTriangle, Copy, Send } from 'lucide-react';
import type { SessionNode, TuiDialog, UnappliedDecision } from '../types';
import { api, ApiError, sessPath } from '../api';
import { toast } from '../store';
import { fmtTime } from '../util';
import { markAnswered } from '../dialogAnswered';
import { confirmUnmanaged } from './Composer';

/** What the user sent, as text to read, copy or send as a message. */
export function unappliedText(u: UnappliedDecision, questions: { question: string }[] = []): string {
  if (u.message?.trim()) return u.message.trim();
  if (u.answers?.length) return u.answers.map((a, i) => (questions[i]?.question ? `${questions[i].question}: ${a}` : a)).join('\n');
  return '';
}

export const decisionLabel = (d: string) => (d === 'deny' ? 'Deny' : d === 'allow_always' ? 'Always allow' : 'Allow');

/** Puts text into the session's input box (Composer listens), e.g. a reason that could not be sent. */
export function composeInto(machine: string, sessionId: string, text: string) {
  window.dispatchEvent(new CustomEvent('longhall:compose', { detail: { machine, sessionId, text } }));
}

export function UnappliedNote({ machine, session, dialog, u, questions }: { machine: string; session: SessionNode; dialog: TuiDialog; u: UnappliedDecision; questions?: { question: string }[] }) {
  const [busy, setBusy] = useState(false);
  const text = unappliedText(u, questions);
  const copy = () => { navigator.clipboard?.writeText(text).then(() => toast('Copied', 'ok', 1500), () => toast('Copy failed - select the text', 'error')); };
  const rejectAndSend = async () => {
    if (busy || !(await confirmUnmanaged(machine, session, 'Rejecting the terminal dialog'))) return;
    setBusy(true);
    try {
      const r: any = await api(sessPath(machine, session.sessionId, '/dialog'), { body: { dialogId: dialog.id, keys: ['Escape'], confirm: !session.managed } });
      if (!r.closed) { toast('Esc sent, but the dialog is still in the terminal - nothing else was sent', 'error', 8000); return; }
      markAnswered(machine, session.sessionId);
      if (!text) { toast('Rejected in the terminal', 'info', 3000); return; }
      // the session ends the interrupted turn a moment later: a few tries while the screen settles
      let err: any = null;
      for (let i = 0; i < 6; i++) {
        try { await api(sessPath(machine, session.sessionId, '/send'), { body: { text, force: true, confirm: !session.managed } }); err = null; break; }
        catch (e: any) { err = e; if (!(e instanceof ApiError) || !['DIALOG_OPEN', 'STATE', 'INPUT'].includes(e.code)) break; await new Promise(res => setTimeout(res, 800)); }
      }
      if (err) { composeInto(machine, session.sessionId, text); toast(`Rejected, but the reason was not sent (${err.message}) - it is in the input box`, 'error', 10000); }
      else toast('Rejected in the terminal and sent the reason as a message', 'ok', 4000);
    } catch (e: any) {
      toast(e instanceof ApiError && e.code === 'STATE' ? `The terminal dialog changed - refresh the view (${e.message})` : `Not sent: ${e.message}`, 'error', 8000);
    } finally { setBusy(false); }
  };
  return (
    <div className="warn tui-unapplied" data-testid="unapplied" role="alert">
      <div className="tui-unapplied-head"><AlertTriangle size={14} /> <b>Claude Code did not take the decision sent from Longhall</b> ({decisionLabel(u.decision)}, {fmtTime(u.at)}) - the dialog in the terminal still waits.</div>
      {text ? <>
        <div className="faint" style={{ fontSize: 12 }}>What you sent{u.decision === 'deny' ? ' (the reason for Deny)' : ''}:</div>
        <pre className="tui-unapplied-text" data-testid="unapplied-text">{text}</pre>
      </> : null}
      <div className="row tui-unapplied-actions">
        {text && <button type="button" className="btn sm" onClick={copy} data-testid="unapplied-copy"><Copy size={13} /> Copy</button>}
        {u.decision === 'deny' && <button type="button" className="btn sm danger solid" disabled={busy} onClick={() => void rejectAndSend()} data-testid="unapplied-reject"
          title="Esc in the terminal (Claude gets a plain rejection), then the reason as the next message">{busy ? <span className="spinner" /> : <Send size={13} />} {text ? 'Reject in the terminal and send the reason' : 'Reject in the terminal (Esc)'}</button>}
        {u.decision !== 'deny' && <span className="faint" style={{ fontSize: 12 }}>Pick the answer again below (the options on the terminal screen) or in the terminal.</span>}
      </div>
    </div>
  );
}
