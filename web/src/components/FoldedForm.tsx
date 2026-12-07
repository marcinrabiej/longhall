// 0.26.1: an answered or denied form in the conversation, folded to one line (question and answer); a tap opens the
// whole form as it was sent. Same in every session, for Claude, Codex and Antigravity questions.
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, HelpCircle } from 'lucide-react';
import { cls } from '../util';

export function FoldedForm({ state, summary, children, testId, label }: { state: 'answered' | 'denied'; summary: string; children: ReactNode; testId: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return <div className={cls('form-fold', state === 'denied' && 'denied', open && 'open')} data-testid={testId} data-state={state} data-open={open ? '1' : '0'}>
    <button type="button" className="form-fold-bar" aria-expanded={open} onClick={() => setOpen(o => !o)} data-testid="form-fold-bar" title={open ? 'Fold the form' : 'Show the whole form'}>
      <HelpCircle size={14} className="form-fold-ic" />
      <span className="form-fold-kind">{label || (state === 'denied' ? 'Denied' : 'Answered')}</span>
      <span className="form-fold-sum">{summary}</span>
      {open ? <ChevronDown size={14} className="form-fold-chev" /> : <ChevronRight size={14} className="form-fold-chev" />}
    </button>
    {open && <div className="form-fold-body">{children}</div>}
  </div>;
}
