// Answer form in the session's dock (0.16.5): a pending permission / question / plan card, a Codex approval or a dialog
// that is only on the terminal screen stands at the bottom of the session view in place of the input box, not at the
// end of the conversation. The conversation scrolls above it, so the drafts Claude printed before asking can be read
// while the options are picked (before, scrolling up to them pushed the card off the screen and the input box stayed,
// so a reply got typed instead of a choice).
// - Unpinned, the form folds to one line (the question and how many answers are picked) when the conversation is
//   scrolled up, and opens again on a tap or back at the bottom. Pinned, it always stands at full height. The pin is
//   remembered by the browser. Folding only hides the card: picked answers stay.
// - The input box is hidden while the form stands (a message never answers the dialog); "Write a message" shows it.
import { useEffect, useRef, useState } from 'react';
import { foldOnScroll } from '../dockFold';
import { Pin, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, HelpCircle, ShieldQuestion, ClipboardList, MonitorDot, MessageSquare } from 'lucide-react';
import type { PermissionRequest, SessionNode } from '../types';
import { PermissionCard } from './PermissionCard';
import { DialogBanner, dialogKindLabel } from './DialogBanner';
import { mcpName, toolSummary } from './ToolCall';
import { AsyncQuestion, AsyncQuestionContext } from './AsyncQuestion';
import type { QuestionState } from './Conversation';
import { cls } from '../util';
import type { AnswerOnModel } from '../libc2';

const PIN_KEY = 'longhall-dock-pin';
export const readPin = () => { try { return localStorage.getItem(PIN_KEY) === '1'; } catch { return false; } };
const writePin = (v: boolean) => { try { localStorage.setItem(PIN_KEY, v ? '1' : '0'); } catch {} };

/** One line for the folded form. */
export function dockTitle(req: PermissionRequest | null, session: SessionNode): string {
  if (!req) {
    const d = session.dialog;
    return (d?.question || '').trim() || `Waiting in the terminal: ${d ? dialogKindLabel(d) : 'dialog'}`;
  }
  const tool = req.toolName || req.event || '';
  if (req.event === 'CodexApproval') return `Codex approval: ${tool === 'apply_patch' ? 'file changes' : tool === 'Bash' ? String(req.toolInput?.command ?? 'run a command') : tool}`;
  if (tool === 'AskUserQuestion') {
    const qs: any[] = Array.isArray(req.toolInput?.questions) ? req.toolInput.questions : [];
    const q = String(qs[0]?.question || 'Question from Claude');
    return qs.length > 1 ? `${q} (+${qs.length - 1} more)` : q;
  }
  if (tool === 'ExitPlanMode') return 'Plan to approve';
  const sum = toolSummary(tool, req.toolInput);
  return `Permission: ${mcpName(tool) || tool}${sum ? ` ${sum}` : ''}`;
}

export type DockFold = { collapsed: boolean; setCollapsed: (v: boolean) => void; pinned: boolean; setPinned: (v: boolean) => void };

/**
 * Fold state of the dock: folds on scrolling up (unless pinned), opens at the bottom, on a tap or for a new request.
 * 0.25.5: folded by hand (the fold button) it stays folded at the bottom too - only a tap or a new request opens it.
 */
export function useDockFold(requestKey: string | null): DockFold & { onScroll: (delta: number, atBottom: boolean) => void } {
  const [pinned, setPinnedState] = useState(readPin);
  const [collapsed, setCollapsedState] = useState(false);
  const up = useRef(0);
  const byHand = useRef(false);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  useEffect(() => { setCollapsedState(false); up.current = 0; byHand.current = false; }, [requestKey]);
  const setCollapsed = (v: boolean) => { up.current = 0; byHand.current = v; setCollapsedState(v); };
  const setPinned = (v: boolean) => { writePin(v); setPinnedState(v); if (v) setCollapsed(false); };
  const onScroll = (delta: number, atBottom: boolean) => {
    const r = foldOnScroll({ up: up.current, byHand: byHand.current, pinned: pinnedRef.current }, delta, atBottom);
    up.current = r.up;
    if (r.collapse !== undefined) setCollapsedState(r.collapse);
  };
  return { collapsed: collapsed && !pinned, setCollapsed, pinned, setPinned, onScroll };
}

export function PermissionDock({ machine, session, perms, showDialog, fold, writeOpen, onWrite, questions, answerOn, onAnswerOnDone }: {
  questions?: QuestionState | null; machine: string; session: SessionNode; perms: PermissionRequest[]; showDialog: boolean; fold: DockFold; writeOpen: boolean; onWrite: (v: boolean) => void;
  /** 0.23.4: the model picked in the status line for the question form `reqId` (answered on that model) */
  answerOn?: AnswerOnModel | null; onAnswerOnDone?: () => void;
}) {
  const [idx, setIdx] = useState(0);
  const [sel, setSel] = useState<Record<string, number>>({});
  const qs = questions?.questions || [];
  const n = perms.length + qs.length;
  const i = Math.min(idx, Math.max(0, n - 1));
  useEffect(() => { if (idx > i) setIdx(i); }, [idx, i]);
  const cur = perms[i] || null;
  const question = qs[i - perms.length];
  if (!cur && !question && !showDialog) return null;
  const isAsk = !!question || cur?.toolName === 'AskUserQuestion';
  const picked = sel[cur?.id || question?.id || ''] || 0;
  const Icon = question ? HelpCircle : !cur ? MonitorDot : isAsk ? HelpCircle : cur.toolName === 'ExitPlanMode' ? ClipboardList : ShieldQuestion;
  const counter = n > 1 && <span className="dock-count" data-testid="dock-count">
    <button type="button" className="btn ghost icon sm" disabled={i === 0} onClick={() => setIdx(i - 1)} aria-label="previous request"><ChevronLeft size={13} /></button>
    {i + 1} of {n}
    <button type="button" className="btn ghost icon sm" disabled={i === n - 1} onClick={() => setIdx(i + 1)} aria-label="next request"><ChevronRight size={13} /></button>
  </span>;
  const pin = <button type="button" className={cls('btn ghost icon sm dock-pin', fold.pinned && 'on')} onClick={e => { e.stopPropagation(); fold.setPinned(!fold.pinned); }} data-testid="dock-pin" aria-pressed={fold.pinned}
    title={fold.pinned ? 'Pinned: the form stays at full height while you scroll. Click to unpin.' : 'Pin the form: it stays at full height while you scroll the conversation'}>
    <Pin size={13} /></button>;
  const fold1 = !fold.pinned && <button type="button" className="btn ghost icon sm" onClick={() => fold.setCollapsed(true)} data-testid="dock-fold" aria-label="fold the form" title="Fold the form to one line"><ChevronDown size={13} /></button>;
  const head = <span className="dock-ctl">{counter}{fold1}{pin}</span>;
  return (
    <div className={cls('perm-dock', fold.collapsed && 'folded', fold.pinned && 'pinned')} data-testid="perm-dock" data-folded={fold.collapsed ? '1' : '0'}>
      {fold.collapsed && <div className="dock-mini" data-testid="dock-mini">
        <button type="button" className="dock-mini-main" onClick={() => fold.setCollapsed(false)} title="Open the form">
          <Icon size={15} className="dock-mini-ic" />
          <span className="dock-mini-t">{question?.questions[0]?.title || dockTitle(cur, session)}</span>
          {isAsk && <span className="dock-mini-n" data-testid="dock-picked">{picked ? `${picked} picked` : 'nothing picked'}</span>}
          {n > 1 && <span className="dock-mini-n">{i + 1} of {n}</span>}
          <ChevronUp size={15} />
        </button>
        {pin}
      </div>}
      {/* the cards stay mounted while folded (picked answers, a typed reason are kept) */}
      <div className="dock-cards" style={fold.collapsed ? { display: 'none' } : undefined}>
        {perms.map((p, k) => (
          <div key={p.id} className="dock-card" style={k === i ? undefined : { display: 'none' }}>
            <PermissionCard machine={machine} req={p} headExtra={k === i ? head : undefined} onSelCount={c => setSel(s => (s[p.id] === c ? s : { ...s, [p.id]: c }))}
              answerOn={answerOn?.reqId === p.id ? answerOn.model : null} onAnswerOnDone={onAnswerOnDone} onCompose={() => onWrite(true)} />
          </div>
        ))}
        {questions && <AsyncQuestionContext.Provider value={{ ...questions, docked: false }}>{qs.map((q, k) => <div key={q.id} className="dock-card" style={k + perms.length === i ? undefined : { display: 'none' }}><AsyncQuestion onSelCount={c => setSel(s => s[q.id] === c ? s : { ...s, [q.id]: c })} question={q} ctx={{ machine, sessionId: session.sessionId }} headExtra={head} /></div>)}</AsyncQuestionContext.Provider>}
        {!n && showDialog && <div className="dock-card"><DialogBanner machine={machine} session={session} headExtra={head} /></div>}
      </div>
      {!fold.collapsed && <div className="dock-foot">
        <button type="button" className="meta-link" onClick={() => onWrite(!writeOpen)} data-testid="dock-write"><MessageSquare size={12} /> {writeOpen ? 'Hide the input box' : 'Write a message instead'}</button>
      </div>}
    </div>
  );
}
