import { backgroundCount } from '../meta';
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, ChevronDown, Brain, ArrowDown, Sparkle, Terminal, Layers, XCircle, Bot, MessagesSquare, AlertTriangle, HelpCircle } from 'lucide-react';
import type { Entry, Block, PermissionRequest, SessionNode } from '../types';
import { api, sessPath } from '../api';
import { subscribeEntries, resubscribe, toast, useStore } from '../store';
import { behind, newestAt, FOLLOW_CHECK_MS } from '../follow';
import { Markdown } from './Markdown';
import { ToolCall, ImageThumb, Collapsible, ToolCtx, toolSummary } from './ToolCall';
import { LinkedText } from './LinkedText';
import { QuestionFields, type PanelQuestion } from './QuestionFields';
import { askedAnswer } from '../askedAnswer';
import { FoldedForm } from './FoldedForm';
import { foldSummary } from '../formFold';
import { fmtTime, shortModel, cls, homeShort } from '../util';
import { parseCrossSession, senderLabel, bodyPreview, relayIndex, relayedOf, type CrossSessionMsg, type Relayed } from '../crossSession';

/** 0.16.11: what non-panel senders (the dispatcher's sessions send) put into this session - folded like cross-session messages */
const RelayCtx = createContext<Map<string, Relayed> | null>(null);
import { href } from '../router';
import { isCodex, isAgy } from '../codex';
import { same, groupSummary, groupStatus, errorsLabel, runningCall, fmtElapsed, toolDisplayName, SEND_FILE, type Row, type Seg } from '../fold';
import { windowStart, revealEarlier, newWindow, REVEAL } from '../convWindow';
import { buildConversation, type ConvBuild } from '../convBuild';

// ---------- turning entries into view items (src/items.ts) ----------

import { buildItems, type Item } from '../items';
import { removePending, setSessionBusy, usePending, unmatched } from '../pending';
import { getConv, putConv } from '../convCache';
import { leadInTranscript, leadMarkdown } from '../screenLead';
import { AsyncQuestion, AsyncQuestionContext } from './AsyncQuestion';
import { answeredAsyncQuestions, type AsyncQuestion as Question } from '../asyncQuestions';
export { buildItems, harnessNotice, TECH_TYPES } from '../items';
export type { Item } from '../items';
type ToolResultB = Extract<Block, { kind: 'tool_result' }>;

// ---------- item views ----------

function Thinking({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="thinking">
      <button className="thinking-head" onClick={() => setOpen(!open)}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<Brain size={13} /> Thinking{!open && text ? ` (${text.length} chars)` : ''}</button>
      {open && <div className="thinking-body">{text || '(thinking content not available)'}</div>}
    </div>
  );
}

function Summary({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="thinking" style={{ margin: '10px 0 16px' }}>
      <div className="divider" style={{ margin: '6px 0' }}><button className="thinking-head" onClick={() => setOpen(!open)}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Summary of the earlier conversation (after compaction)</button></div>
      {open && <div className="thinking-body"><Markdown text={text} /></div>}
    </div>
  );
}

type Results = Map<string, { b: ToolResultB; line: number }>;

/**
 * 0.26.23: every rebuild makes a new results Map; a row (or a tool group) re-renders only when one of its own calls got
 * a different result - not every row of the conversation on every new entry.
 */
const callIds = new WeakMap<object, string[]>();
function idsOf(x: Row | Seg): string[] {
  let ids = callIds.get(x);
  if (ids) return ids;
  const segs = x.kind === 'turn' ? x.segs : x.kind === 'tools' || x.kind === 'part' ? [x] : [];
  ids = [];
  for (const s of segs) {
    if (s.kind === 'tools') for (const c of s.calls) ids.push(c.b.id);
    else if (s.part.b.kind === 'tool_use') ids.push(s.part.b.id);
  }
  callIds.set(x, ids);
  return ids;
}
const sameResults = (ids: string[], a: Results, b: Results) => a === b || ids.every(id => { const x = a.get(id), y = b.get(id); return x === y || (!!x && !!y && x.b === y.b && x.line === y.line); });

/** 0.29.6: running time since `since`, ticking every second. */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const at = Date.parse(since);
  return Number.isFinite(at) ? <span className="tgtime" data-testid="tool-group-elapsed">{fmtElapsed(now - at)}</span> : null;
}

/**
 * Tool call group (0.7.0): one collapsed line "7 tool calls: Bash ×5, Read ×2" with the error count and a working
 * marker; expanded it shows the individual (still collapsed) calls and the thinking between them.
 * Group key = id of the first call, so new live calls join an open group without collapsing it.
 */
const ToolGroup = memo(function ToolGroup({ seg, results, ctx, running }: { seg: Extract<Seg, { kind: 'tools' }>; results: Results; ctx: ToolCtx; running: boolean }) {
  const [open, setOpen] = useState(false);
  const st = groupStatus(seg.calls, results);
  // 0.29.6: the call in progress stands in the folded line from its start, with its running time
  const now = running && st.pending > 0 ? runningCall(seg.calls, results) : null;
  const nowSum = now ? toolSummary(now.b.name, now.b.input) : '';
  return (
    <div className={`tgroup${open ? ' open' : ''}`} data-testid="tool-group" data-calls={seg.calls.length} data-errors={st.errors}>
      <div className="tgroup-head" onClick={() => setOpen(!open)} role="button" aria-expanded={open}>
        {open ? <ChevronDown size={14} className="ticon" /> : <ChevronRight size={14} className="ticon" />}
        <Layers size={14} className="ticon" />
        <span className="tgsum">{groupSummary(seg.calls)}</span>
        {st.errors > 0 && <span className="tgerr" data-testid="tool-group-errors"><XCircle size={12} /> {errorsLabel(st.errors)}</span>}
        {now && <span className="tgnow" data-testid="tool-group-now" title={nowSum}>{toolDisplayName(now.b.name)}{nowSum ? `: ${nowSum}` : ''}</span>}
        {now?.time && <Elapsed since={now.time} />}
        {running && st.pending > 0 && <span className="spinner" />}
      </div>
      {open && <div className="tgroup-body">
        {seg.entries.map((p, i) => {
          const b = p.b;
          if (b.kind === 'thinking') return <Thinking key={`t${i}`} text={b.text} />;
          if (b.kind !== 'tool_use') return null;
          const r = results.get(b.id);
          return <ToolCall key={b.id || i} use={b} result={r?.b} resultLine={r?.line} running={running && !r} ctx={ctx} />;
        })}
      </div>}
    </div>
  );
}, (p, n) => p.seg === n.seg && p.ctx === n.ctx && p.running === n.running && sameResults(idsOf(n.seg), p.results, n.results));

/** Assistant turn: adjacent API messages together, tools in groups, one meta line (model and time of the last one). */
const TurnView = memo(function TurnView({ row, results, ctx, running }: { row: Extract<Row, { kind: 'turn' }>; results: Results; ctx: ToolCtx; running: boolean }) {
  const questions = useContext(AsyncQuestionContext);
  const onlyQuestions = row.segs.every(seg => seg.kind !== 'tools' && seg.part.b.kind === 'async_question');
  if (onlyQuestions && questions.docked && row.segs.every(seg => seg.kind !== 'tools' && seg.part.b.kind === 'async_question' && !questions.answered.has(seg.part.b.id))) return null;
  return (
    <div className="msg msg-assistant" data-msg={row.messageIds[0]} data-msgs={row.messageIds.length}>
      {row.segs.map(seg => {
        if (seg.kind === 'tools') {
          // a single call is a (collapsed) group too: the next call in the run only changes the summary line, the
          // content does not jump from an expanded call to a collapsed group while the session works
          return <ToolGroup key={seg.key} seg={seg} results={results} ctx={ctx} running={running} />;
        }
        const b = seg.part.b;
        if (b.kind === 'async_question') return questions.docked && !questions.answered.has(b.id) ? null : <AsyncQuestion key={b.id} question={b} ctx={ctx} />;
        if (b.kind === 'text') return <Markdown key={seg.key} text={b.text} run={ctx} />;
        // 0.16.21: a thinking update the terminal shows as text (… · summary) - shown the same way here
        if (b.kind === 'thinking' && b.shown) return <div key={seg.key} className="narration" data-testid="narration"><Markdown text={b.text} run={ctx} /></div>;
        if (b.kind === 'thinking') return <Thinking key={seg.key} text={b.text} />;
        if (b.kind === 'tool_use' && b.name === 'AskUserQuestion') { const r = results.get(b.id); return <AskedQuestion key={seg.key} input={b.input} result={r?.b} running={running && !r} />; }
        if (b.kind === 'tool_use' && b.name === SEND_FILE) { const r = results.get(b.id); return <SentFiles key={seg.key} input={b.input} result={r?.b} resultLine={r?.line} ctx={ctx} />; }
        if (b.kind === 'image') return <ImageThumb key={seg.key} ctx={ctx} line={seg.part.line} n={b.n ?? 0} mediaType={b.mediaType} />;
        return null;
      })}
      {!onlyQuestions && (row.model || row.time) && <div className="msg-meta" style={{ textAlign: 'left' }} title={row.model || ''}>{[row.model && shortModel(row.model), row.time && fmtTime(row.time)].filter(Boolean).join(' · ')}</div>}
    </div>
  );
}, (p, n) => p.row === n.row && p.ctx === n.ctx && p.running === n.running && sameResults(idsOf(n.row), p.results, n.results));

const fileName = (p: string) => p.split('/').pop() || p;
const fmtSize = (n: number | null) => n == null ? '' : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

/**
 * 0.18.24: files Claude sent to the user (SendUserFile): the caption as a message and the images themselves (read by
 * the agent from disk, click opens the full size); other files as a name and size. Before, only "SendUserFile" in a
 * collapsed tool group - the user did not see what was sent.
 */
function SentFiles({ input, result, resultLine, ctx }: { input: any; result?: Block; resultLine?: number; ctx: ToolCtx }) {
  const res = result && result.kind === 'tool_result' ? result : null;
  const caption = typeof input?.caption === 'string' ? input.caption : '';
  const paths: string[] = Array.isArray(input?.files) ? input.files.filter((f: unknown) => typeof f === 'string') : [];
  const files = res?.files;
  return (
    <div className="sent-files" data-testid="sent-files">
      {caption && <Markdown text={caption} run={ctx} />}
      {res?.isError ? <div className="note error">Sending the files failed: {res.content.replace(/^Error:\s*/, '')}</div>
        : files && resultLine ? <div className="sent-grid">{files.map(f => f.isImage
          ? <figure key={f.k} className="sent-file" data-testid="sent-image"><ImageThumb ctx={ctx} line={resultLine} n={f.k} file={f.k} mediaType={f.mediaType} name={fileName(f.path)} className="sent-img" /><figcaption title={f.path}>{fileName(f.path)}{f.size != null ? ` · ${fmtSize(f.size)}` : ''}</figcaption></figure>
          : <div key={f.k} className="sent-other mono" title={f.path} data-testid="sent-other">{homeShort(f.path)}{f.size != null ? ` · ${fmtSize(f.size)}` : ''}</div>)}</div>
        : <div className="sent-grid">{paths.map((p, i) => <div key={i} className="sent-other mono" title={p}>{homeShort(p)}{!res ? ' · sending…' : ''}</div>)}</div>}
    </div>
  );
}

/**
 * 0.16.21: a question Claude asked (AskUserQuestion) as it stands in the terminal: each question with its options, the
 * picked ones marked, and the answer - or that it was denied, with the reason. Before, it hid in a collapsed tool group
 * and the user lost sight of what was asked and answered once the card was gone.
 * 0.23.9: once answered or denied it is the form card itself, locked, with the picked options, the previews and the
 * typed answer - what a Codex question already left in the conversation. Claude Code and Antigravity (whose
 * ask_question arrives as the same block). While it waits for the answer the short block stays: the live card is below.
 */
function AskedQuestion({ input, result, running }: { input: any; result?: Block; running: boolean }) {
  const qs: PanelQuestion[] = (Array.isArray(input?.questions) ? input.questions : []).filter((q: any) => typeof q?.question === 'string').map((q: any) => ({ ...q, options: Array.isArray(q.options) ? q.options : [] }));
  const res = result && result.kind === 'tool_result' ? result : null;
  const answers: Record<string, string> = res?.answers || input?.answers || {};
  const denied = !!res?.isError;
  if (res) {
    const given = qs.map(q => askedAnswer(q, answers[q.question]));
    const none = !denied && given.every(g => !g.picked.length && !g.other);
    // 0.26.1: folded to one line (question: answer); a tap shows the whole form as it was sent
    return (
      <FoldedForm testId="asked-question" state={denied ? 'denied' : 'answered'} summary={foldSummary(qs, qs.map(q => answers[q.question] ?? ''), denied)}>
      <div className={cls('perm async-question asked-form', denied && 'denied')}>
        <div className="perm-head"><HelpCircle size={16} /><span>{denied ? 'Question denied' : 'Question answered'}</span></div>
        <div className="perm-body">
          <QuestionFields questions={qs} answers={given.map(g => g.picked)} other={given.map(g => g.other)} disabled onPick={() => {}} onOther={() => {}} />
          {denied
            ? <p role="status" className="err" data-testid="asked-denied">Denied{res.content ? `: ${res.content.replace(/^Error:\s*/, '')}` : ''}</p>
            : <p role="status" data-testid="asked-answer">{none ? 'Answered; the answer is not in the conversation record.' : 'Answer recorded in the conversation.'}</p>}
        </div>
      </div>
      </FoldedForm>
    );
  }
  return (
    <div className="asked" data-testid="asked-question" data-state="open">
      {qs.map((q, i) => (
        <div key={i} className="asked-q">
          {q.header && <div className="asked-head">{q.header}</div>}
          <div className="asked-title"><LinkedText text={q.question} /></div>
          {!!q.options.length && <ul className="asked-opts">{q.options.map((o, j) => <li key={j}><b>{o.label}</b>{o.description ? <span className="muted"> - <LinkedText text={o.description} /></span> : null}</li>)}</ul>}
        </div>
      ))}
      {!running && <div className="asked-answer muted">No answer yet</div>}
    </div>
  );
}

/** 0.16.7: a message from another Claude session - folded to the sender and the start of the text, a tap shows it all. */
function CrossSessionCard({ m, meta, testId = 'cross-session' }: { m: CrossSessionMsg; meta: string; testId?: string }) {
  const [open, setOpen] = useState(false);
  const who = senderLabel(m);
  return (
    <div className="msg xs-msg" data-testid={testId} data-open={open ? '1' : '0'}>
      <div className="msg-user">
        <div className={cls('xs-card', open && 'open')}>
          <button type="button" className="xs-head" onClick={() => setOpen(o => !o)} aria-expanded={open} title={open ? 'Fold the message' : 'Show the whole message'}>
            <MessagesSquare size={13} className="xs-ic" />
            <span className="xs-from" title={m.from || undefined}>{who}</span>
            {!open && <span className="xs-prev">{bodyPreview(m.body)}</span>}
            {open ? <ChevronDown size={13} className="xs-chev" /> : <ChevronRight size={13} className="xs-chev" />}
          </button>
          {open && <div className="xs-body" data-testid="cross-session-body">{m.body}</div>}
        </div>
      </div>
      <div className="msg-meta">{meta}</div>
    </div>
  );
}

const RESET_FMT = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** 0.18.34: the session stopped because its plan limit or credits ran out (Claude, Codex or Antigravity); 0.18.35: it resumes by itself. */
function LimitStopBanner({ stop, ctx, canResume }: { stop: NonNullable<SessionNode['limitStop']>; ctx: ToolCtx; canResume: boolean }) {
  const reset = stop.resetsAt ? RESET_FMT.format(new Date(stop.resetsAt)) : null;
  const [busy, setBusy] = useState(false);
  const toggle = async (enabled: boolean) => {
    setBusy(true);
    try { await api(sessPath(ctx.machine, ctx.sessionId, '/limit-resume'), { body: { enabled } }); toast(enabled ? 'The session will resume after the reset' : 'Automatic resume is off for this stop', 'ok', 3000); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  return (
    <div className="limit-stop" role="status" data-testid="limit-stop" data-kind={stop.kind}>
      <AlertTriangle size={16} />
      <div>
        <div className="limit-stop-title">{stop.kind === 'credits' ? 'Out of credits' : 'Usage limit reached'}{reset ? <span data-testid="limit-stop-reset"> · resets {reset}</span> : null}</div>
        <div className="limit-stop-msg">{stop.message}</div>
        {canResume && stop.autoResume
          ? <div className="limit-stop-hint" data-testid="limit-resume-on">Longhall resumes this session automatically {reset ? 'after the reset' : 'when the limit is free again'}. <button type="button" className="raw-toggle limit-stop-btn" disabled={busy} onClick={() => toggle(false)} data-testid="limit-resume-off-btn">Don't resume</button></div>
          : <div className="limit-stop-hint">This session is stopped. {reset ? 'Send a message after the reset, or switch to a model with a free limit.' : 'Switch to a model with a free limit, or send a message once it is available again.'}{canResume && <> <button type="button" className="raw-toggle limit-stop-btn" disabled={busy} onClick={() => toggle(true)} data-testid="limit-resume-on-btn">Resume automatically</button></>}</div>}
      </div>
    </div>
  );
}

/** 0.18.28: a "!" command run in the session and what it printed, as one block within the conversation column. */
function ShellRun({ command, output }: { command: string; output: string | null }) {
  return (
    <div className="shell-run" data-testid="shell-run">
      <div className="shell-cmd"><Terminal size={13} /><div className="shell-text"><Collapsible text={command} lines={8} maxChars={700} /></div></div>
      {output ? <div className="shell-out" data-testid="shell-output"><Collapsible text={output} lines={14} /></div>
        : output === '' ? <div className="shell-none">no output</div> : null}
    </div>
  );
}

// 0.26.23: no results / running props - an item never shows them, and they re-rendered every item on every change
const ItemView = memo(function ItemView({ it, ctx }: { it: Item; ctx: ToolCtx }) {
  const relays = useContext(RelayCtx);
  const xs = it.kind === 'user' ? parseCrossSession(it.text) : null;
  const rel = it.kind === 'user' && !xs && !it.images.length && !it.uploads?.length ? relayedOf(it.text, relays) : null;
  if (it.kind === 'user' && rel) return <CrossSessionCard m={rel} testId="relayed" meta={`sent through Longhall${rel.via ? ` by ${rel.via}` : ''} · ${it.queued ? 'queued · ' : ''}${fmtTime(it.time)}`} />;
  if (it.kind === 'user' && xs) return <>
    {xs.messages.map((m, i) => <CrossSessionCard key={i} m={m} meta={`from another session · ${it.queued ? 'queued · ' : ''}${fmtTime(it.time)}`} />)}
    {(xs.rest || it.images.length > 0) && <div className="msg"><div className="msg-user"><div className="bubble">{xs.rest}{it.images.map(im => <ImageThumb key={im.n} ctx={ctx} line={it.line} n={im.n} mediaType={im.mediaType} />)}</div></div></div>}
  </>;
  if (it.kind === 'user') return (
    <div className="msg">
      <div className="msg-user"><div className={`bubble${it.queued ? ' queued' : ''}${it.withdrawn ? ' withdrawn' : ''}`} {...(it.withdrawn ? { 'data-testid': 'withdrawn-msg', title: 'The turn was interrupted before Claude answered - Claude Code put this message back into the input box and it is not part of the conversation' } : {})}>{it.text}{it.images.map(im => <ImageThumb key={im.n} ctx={ctx} line={it.line} n={im.n} mediaType={im.mediaType} />)}{it.uploads?.map(u => <ImageThumb key={u} ctx={ctx} line={0} n={0} mediaType={null} upload={u} />)}</div></div>
      <div className="msg-meta">{it.withdrawn ? 'interrupted - Claude did not get it · ' : it.queued ? 'queued · ' : ''}{fmtTime(it.time)}</div>
    </div>
  );
  if (it.kind === 'note' && it.style === 'system') return <div className="note system" data-notice={it.label}><span className="chip">{it.label}</span><span>{it.text}</span></div>;
  if (it.kind === 'note' && it.style === 'tech') return <div className="note tech" data-tech>{it.text}</div>;
  if (it.kind === 'note' && it.shell) return <ShellRun command={it.text.replace(/^!\s*/, '')} output={it.shell.output} />;
  if (it.kind === 'note') return <div className={`note ${it.style}`}>{it.style === 'cmd' ? <><Terminal size={13} /><span className="chip">{it.text}</span></> : it.style === 'pre' ? <pre>{it.text}</pre> : <span className={it.style === 'error' ? 'err' : ''}>{it.text}</span>}</div>;
  if (it.kind === 'divider') return <div className="divider">{it.text}</div>;
  if (it.kind === 'summary') return <Summary text={it.text} />;
  if (it.kind === 'subagent') return <div className="note system subagent-note" data-notice="subagent"><Bot size={13} /><span>{it.text}</span>{it.threadId && <a href={href.session(ctx.machine, it.threadId)} data-testid="subagent-link">open thread</a>}</div>;
  // assistant messages are rendered by TurnView (foldItems merges them into turns with tool groups)
  return null;
});

// ---------- conversation: history, live updates, scrolling ----------

/**
 * showDialog: a terminal-only dialog stands in the dock (computed by the session view, 0.16.5); onUserScroll: every
 * scroll movement (delta in px, at the bottom) - the dock folds the answer form when the conversation is scrolled up.
 */
export type QuestionState = { sessionId: string; questions: Question[]; answered: Set<string>; writable: boolean };
export function Conversation({ machine, session, perms, showDialog, onUserScroll, onQuestions }: { machine: string; session: SessionNode; perms: PermissionRequest[]; showDialog: boolean; onUserScroll?: (delta: number, atBottom: boolean) => void; onQuestions?: (state: QuestionState) => void }) {
  const sid = session.sessionId;
  const store = useRef(new Map<number, Entry>());
  // stable row keys: expanded groups survive older history being prepended (and live entries being appended)
  const keyMemo = useRef(new Map<string, string>());
  // 0.26.23: the previous build (convBuild.ts) and the window of mounted rows (convWindow.ts)
  const build = useRef<ConvBuild | null>(null);
  const win = useRef(newWindow());
  const shownRef = useRef<number | null>(null);
  const [winTick, setWinTick] = useState(0);
  const [version, setVersion] = useState(0);
  const [first, setFirst] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  // mirrors for the cache snapshot taken on unmount (state in a cleanup closure would be stale)
  const firstRef = useRef<number | null>(null); firstRef.current = first;
  const hasMoreRef = useRef(false); hasMoreRef.current = hasMore;
  const restoreTop = useRef<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef(true);
  const restore = useRef<{ h: number; t: number } | null>(null);
  // where the user stands: the last scroll position (onScroll, resize observer) and the view's height
  const lastTop = useRef(0);
  const lastH = useRef(0);
  // 0.16.22: the position read when the view unmounts (switching sessions), before React detaches the element
  const leaveTop = useRef<number | null>(null);
  const initial = useRef(true);
  const raf = useRef<number | null>(null);
  const wsEpoch = useStore(s => s.wsEpoch);
  const [showTech, setShowTech] = useState(() => { try { return localStorage.getItem('longhall-show-tech') === '1'; } catch { return false; } });
  const noise = showTech ? '&noise=tech' : '';
  const ctx = useMemo(() => ({ machine, sessionId: sid }), [machine, sid]);

  const questionIndex = useRef<{ through: number; questions: Question[] } | null>(null);
  const readQuestionIndex = useCallback((page: { totalLines: number; openQuestions?: Question[] }) => {
    if (page.openQuestions && page.totalLines >= (questionIndex.current?.through ?? 0)) {
      questionIndex.current = { through: page.totalLines, questions: page.openQuestions };
    }
  }, []);
  // 0.23.37: a scheduled frame can be lost (the display slept); it must not block every later update, so a timer does
  // the same work. A hidden page draws nothing: it is brought up to date when it is shown again.
  const late = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    if (raf.current === null) return;
    cancelAnimationFrame(raf.current); raf.current = null;
    if (late.current) { clearTimeout(late.current); late.current = null; }
    setVersion(v => v + 1);
  }, []);
  const bump = useCallback(() => {
    if (raf.current === null) raf.current = requestAnimationFrame(flush);
    if (!late.current && !document.hidden) late.current = setTimeout(() => { late.current = null; flush(); }, 400);
  }, [flush]);
  useEffect(() => {
    const onShow = () => { if (!document.hidden) flush(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { document.removeEventListener('visibilitychange', onShow); if (raf.current !== null) cancelAnimationFrame(raf.current); raf.current = null; if (late.current) clearTimeout(late.current); late.current = null; };
  }, [flush]);
  const newest = useRef(0);
  // 0.26.23: an entry delivered again (live stream and catch-up) keeps the object already stored when it is equal: its
  // blocks are what unchanged rows are recognised by
  const add = useCallback((es: Entry[]) => { for (const e of es) { const had = store.current.get(e.line); if (!had || !same(had, e)) store.current.set(e.line, e); } newest.current = Math.max(newest.current, newestAt(es)); bump(); }, [bump]);

  // 0.23.37: entries written while the live stream was away. Asked for until they arrive: a failed or never answered
  // request used to leave the conversation standing, with nothing on the page saying so.
  const gen = useRef(0);
  const gapFrom = useRef<number | null>(null);
  const catching = useRef(false);
  const catchAgain = useRef(false);
  const catchRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Remembers where the gap starts: entries streamed later must not hide it. */
  const markGap = useCallback(() => { if (store.current.size) { const last = Math.max(...store.current.keys()); gapFrom.current = gapFrom.current === null ? last : Math.min(gapFrom.current, last); } }, []);
  const catchUp = useCallback(async (): Promise<number> => {
    markGap();
    if (gapFrom.current === null) return 0;
    if (catching.current) { catchAgain.current = true; return 0; }
    if (catchRetry.current) { clearTimeout(catchRetry.current); catchRetry.current = null; }
    const g = gen.current;
    let found = 0;
    catching.current = true;
    try {
      for (let delay = 1500; g === gen.current; delay = Math.min(20e3, delay * 2)) {
        const from: number = gapFrom.current ?? 0;
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 12e3);
        try {
          const h: any = await api(sessPath(machine, sid, `/history?afterLine=${from}&limit=1000${noise}`), { signal: ctl.signal });
          if (g !== gen.current) return found;
          found += h.entries.filter((e: Entry) => !store.current.has(e.line)).length;
          readQuestionIndex(h);
          if (h.entries.length) add(h.entries);
          const full = h.entries.length >= 1000;
          if (full) { gapFrom.current = h.entries[h.entries.length - 1].line; delay = 750; continue; }
          gapFrom.current = null;
          if (!catchAgain.current) return found;
          catchAgain.current = false;
          markGap();
          delay = 750;
        } catch {
          await new Promise<void>(r => { catchRetry.current = setTimeout(() => { catchRetry.current = null; r(); }, delay); });
        } finally { clearTimeout(t); }
      }
      return found;
    } finally { if (g === gen.current) catching.current = false; }
  }, [machine, sid, noise, add, markGap, readQuestionIndex]);

  useEffect(() => {
    questionIndex.current = null;
    keyMemo.current = new Map();
    build.current = null;
    setError(null);
    let alive = true;
    const ckey = `${machine}/${sid}${noise}`;
    // a catch-up of the conversation shown before this one ends here
    gen.current++; gapFrom.current = null; catching.current = false; catchAgain.current = false; newest.current = 0;
    const leave = () => { gen.current++; catching.current = false; gapFrom.current = null; if (catchRetry.current) { clearTimeout(catchRetry.current); catchRetry.current = null; } };
    // 0.16.22: on an unmount (switching to another session) React detaches the scroll element and removes it from the
    // page before this cleanup runs: reading it here gave 0, and a conversation scrolled up even a little came back at
    // the very top. The position comes from the layout cleanup below (still attached) or the last scroll event.
    const save = () => {
      const el = scrollRef.current;
      const top = el && el.isConnected && el.clientHeight ? el.scrollTop : (leaveTop.current ?? lastTop.current);
      putConv(ckey, { entries: store.current, first: firstRef.current, hasMore: hasMoreRef.current, scrollTop: top, atBottom: bottomRef.current, shown: shownRef.current });
    };
    // 0.15.6: a conversation seen earlier in this tab - shown at once where it was, then only the entries since
    const cached = getConv<Entry>(ckey);
    win.current = newWindow(cached?.shown ?? null); shownRef.current = null;
    if (cached) {
      store.current = cached.entries;
      initial.current = false;
      bottomRef.current = cached.atBottom;
      restoreTop.current = cached.atBottom ? null : cached.scrollTop;
      setFirst(cached.first); setHasMore(cached.hasMore); setAtBottom(cached.atBottom); setVersion(v => v + 1);
      const unsub = subscribeEntries(machine, sid, e => add([e]));
      newest.current = newestAt(cached.entries.values());
      void catchUp();
      return () => { alive = false; leave(); unsub(); save(); };
    }
    store.current = new Map();
    initial.current = true;
    bottomRef.current = true;
    setFirst(null); setHasMore(false); setVersion(v => v + 1);
    const unsub = subscribeEntries(machine, sid, e => add([e]));
    setLoading(true);
    // first screen in one go: pages are fetched until there is enough to fill the view (tool results and technical
    // entries take most of a page), then shown at once already scrolled to the bottom - no growing and jumping
    (async () => {
      const h: any = await api(sessPath(machine, sid, `/history?limit=150${noise}`));
      let all: Entry[] = h.entries;
      let f = all.length ? all[0].line : h.totalLines + 1;
      // 0.16.14: fewer entries than asked for = the agent read back to the first line (the lines before are technical
      // ones it skips) - no more pages; a short session made two more round trips that returned nothing
      let atStart = h.entries.length < 150;
      for (let pages = 1; alive && f > 1 && !atStart && pages < 5 && buildItems(all, { showTech }).items.length < 30; pages++) {
        const o: any = await api(sessPath(machine, sid, `/history?beforeLine=${f}&limit=200${noise}`));
        if (!o.entries.length) { atStart = true; break; }
        all = [...o.entries, ...all];
        f = o.entries[0].line;
        if (o.entries.length < 200) atStart = true;
      }
      if (!alive) return;
      readQuestionIndex(h);
      add(all);
      setFirst(f); setHasMore(f > 1 && !atStart);
    })().catch(e => alive && setError(e.message)).finally(() => alive && setLoading(false));
    return () => { alive = false; leave(); unsub(); save(); };
  }, [machine, sid, add, noise, readQuestionIndex, catchUp]);

  // after a WebSocket reconnect, fetch whatever may have been missed
  const epochSeen = useRef(wsEpoch);
  useEffect(() => {
    if (epochSeen.current === wsEpoch) return;
    epochSeen.current = wsEpoch;
    void catchUp();
  }, [wsEpoch, catchUp]);

  // 0.23.37: the hub lost the machine for a while - the stream continues after it, without the entries in between
  const away = !!session.stale;
  const wasAway = useRef(away);
  useEffect(() => {
    if (away) { if (!wasAway.current) markGap(); wasAway.current = true; return; }
    if (!wasAway.current) return;
    wasAway.current = false;
    void catchUp();
  }, [away, catchUp, markGap]);

  // 0.23.37: the session list says the session wrote something newer than what is shown: the live stream is gone
  // (whatever the reason). Catch up and, when something really was missing, renew the subscription down to the agent.
  const activity = useRef<string | null>(null); activity.current = session.lastActivity;
  const ready = useRef(false); ready.current = first !== null && !loading && !away;
  useEffect(() => {
    let since: number | null = null, checked: string | null = null, wait = 0, next = 0;
    const t = setInterval(() => {
      const act = activity.current;
      if (!ready.current || !behind(act, newest.current)) { since = null; return; }
      const now = Date.now();
      if (since === null) { since = now; return; }
      if (now - since < FOLLOW_CHECK_MS || act === checked || now < next || catching.current) return;
      checked = act;
      void catchUp().then(found => {
        // nothing was missing (activity that is not an entry of the conversation): ask less and less often
        if (!found) { wait = Math.min(60e3, Math.max(5e3, wait * 2)); next = Date.now() + wait; return; }
        wait = 0; since = null;
        resubscribe(machine, sid);
      });
    }, 1000);
    return () => clearInterval(t);
  }, [machine, sid, catchUp]);

  const loadOlder = useCallback(async () => {
    if (loading || !hasMore || first === null) return;
    setLoading(true);
    const el = scrollRef.current;
    try {
      const h: any = await api(sessPath(machine, sid, `/history?beforeLine=${first}&limit=80${noise}`));
      // 0.26.23: no anchor left waiting when nothing came (it held back the window and "Show earlier messages")
      if (!h.entries.length) { setHasMore(false); return; }
      if (el) restore.current = { h: el.scrollHeight, t: el.scrollTop };
      add(h.entries);
      setFirst(h.entries[0].line);
      setHasMore(h.entries[0].line > 1 && h.entries.length >= 80);
    } catch (e: any) { setError(e.message); } finally { setLoading(false); }
  }, [loading, hasMore, first, machine, sid, add, noise]);

  // 0.26.23: scrolling to the top first reveals loaded rows above the window, then fetches an older page (set below)
  const olderRef = useRef<() => void>(loadOlder);

  useEffect(() => {
    const el = scrollRef.current, top = topRef.current;
    if (!el || !top) return;
    const io = new IntersectionObserver(es => { if (es[0].isIntersecting && !initial.current) olderRef.current(); }, { root: el, rootMargin: '300px 0px 0px 0px' });
    io.observe(top);
    return () => io.disconnect();
  }, []);

  const entries = useMemo(() => [...store.current.values()].sort((a, b) => a.line - b.line), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const writableQuestions = isCodex(session) && !!session.writable && !!session.managed && !session.adopted && !session.stale && session.state !== 'ended';
  const questionsRef = useRef<{ writable: boolean; answered: Set<string>; docked: boolean; questions: Question[] } | null>(null);
  const asyncQuestions = useMemo(() => {
    const index = questionIndex.current;
    const open = new Map(index?.questions.map(q => [q.id, q]));
    const answered = answeredAsyncQuestions(entries);
    for (const e of entries) for (const b of e.blocks) {
      if (b.kind !== 'async_question') continue;
      if (!index || e.line > index.through) open.set(b.id, b);
      else if (!open.has(b.id)) answered.add(b.id);
    }
    for (const id of answered) open.delete(id);
    const next = { writable: writableQuestions, answered, docked: !!onQuestions && writableQuestions, questions: [...open.values()] };
    // 0.26.23: the same value while nothing in it changed - every turn reads this context, a new value re-rendered them all
    const p = questionsRef.current;
    if (p && p.writable === next.writable && p.docked === next.docked && p.answered.size === answered.size && [...answered].every(id => p.answered.has(id)) && p.questions.length === next.questions.length && p.questions.every((q, i) => q === next.questions[i])) return p;
    return (questionsRef.current = next);
  }, [writableQuestions, entries, onQuestions]);
  useEffect(() => { onQuestions?.({ sessionId: sid, ...asyncQuestions }); }, [sid, asyncQuestions, onQuestions]);
  // 0.26.23: rebuilt from the last cut when entries were only appended (convBuild.ts); unchanged rows keep their objects
  const built = useMemo(() => (build.current = buildConversation(entries, showTech, keyMemo.current, build.current)), [entries, showTech]); // eslint-disable-line react-hooks/exhaustive-deps
  const { items, results, rows } = built;
  // 0.26.23: only a window of the newest rows is mounted (convWindow.ts); following at the bottom it shrinks back,
  // never while an anchored change (older rows revealed or fetched) is waiting to keep the reader's place
  const start = useMemo(() => windowStart(rows, win.current, bottomRef.current && !restore.current), [rows, winTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => (start ? rows.slice(start) : rows), [rows, start]);
  shownRef.current = first !== null && rows.length ? rows.length - start : null;
  const showEarlier = () => {
    const el = scrollRef.current;
    if (restore.current || !el) return;
    restore.current = { h: el.scrollHeight, t: el.scrollTop };
    revealEarlier(rows, win.current, REVEAL);
    setWinTick(t => t + 1);
  };
  olderRef.current = () => (start > 0 ? showEarlier() : loadOlder());
  // 0.16.11: the messages the hub knows were sent by others (reloaded when a user entry arrives)
  const userCount = useMemo(() => items.filter(i => i.kind === 'user').length, [items]);
  const [relays, setRelays] = useState<Map<string, Relayed> | null>(null);
  useEffect(() => {
    let alive = true;
    api<{ messages: Relayed[] }>(sessPath(machine, sid, '/relayed')).then(r => { if (alive) setRelays(relayIndex(r.messages || [])); }, () => {});
    return () => { alive = false; };
  }, [machine, sid, userCount]);
  // assistant texts of the last turns: a screen lead already in the transcript is not shown twice
  const lastTexts = useMemo(() => {
    const out: string[] = [];
    for (let i = rows.length - 1; i >= 0 && out.length < 12; i--) {
      const r = rows[i];
      if (r.kind !== 'turn') { if ((r.it as Item).kind === 'user') break; continue; }
      for (const seg of r.segs) {
        if (seg.kind === 'tools') continue;
        const b = seg.part.b;
        if (b.kind === 'text' || (b.kind === 'thinking' && b.shown)) out.push(b.text);
        else if (b.kind === 'tool_use' && b.name === SEND_FILE && typeof b.input?.caption === 'string') out.push(b.input.caption);
      }
    }
    return out;
  }, [rows]);
  const working = session.state === 'working';
  const codex = isCodex(session);
  // messages sent from the panel that the transcript does not show yet
  const pendingAll = usePending(`${machine}/${session.sessionId}`);
  // 0.19.2: a message waiting in Claude Code's queue stays visible for as long as the session is busy
  useEffect(() => { setSessionBusy(`${machine}/${session.sessionId}`, ['working', 'waiting', 'permission'].includes(session.state)); }, [machine, session.sessionId, session.state]);
  const pending = useMemo(() => unmatched(pendingAll, items.flatMap(i => i.kind === 'user' ? [i] : i.kind === 'note' && i.shell ? [{ text: i.text, time: i.time ?? null }] : [])), [pendingAll, items]);
  useEffect(() => {
    for (const message of pendingAll) if (!pending.includes(message)) removePending(message.id);
  }, [pendingAll, pending]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (restoreTop.current !== null && entries.length) { el.scrollTop = restoreTop.current; restoreTop.current = null; return; }
    if (restore.current) { el.scrollTop = el.scrollHeight - restore.current.h + restore.current.t; restore.current = null; return; }
    if (bottomRef.current) el.scrollTop = el.scrollHeight;
    if (initial.current && entries.length) setTimeout(() => {
      initial.current = false;
      // content shorter than the viewport or scrolled to the top while loading - fetch older entries
      const e2 = scrollRef.current;
      if (e2 && e2.scrollTop < 250) olderRef.current();
    }, 300);
  }, [items, shown, perms.length, working, pending.length]);
  // a message just sent from the panel: jump to the bottom so it is visible
  const sentCount = useRef(pendingAll.length);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && pendingAll.length > sentCount.current) { el.scrollTop = el.scrollHeight; bottomRef.current = true; setAtBottom(true); }
    sentCount.current = pendingAll.length;
  }, [pendingAll.length]);

  // a terminal dialog needs an answer: bring it fully into view when it shows up (it appears 2.5 s after the screen
  // settles, after the scroll-to-bottom of the history, so it would otherwise be cut off at the bottom edge)
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !showDialog) return;
    el.scrollTop = el.scrollHeight;
    bottomRef.current = true;
    setAtBottom(true);
  }, [showDialog, session.dialog?.baseId]); // eslint-disable-line react-hooks/exhaustive-deps

  const onScroll = () => {
    const el = scrollRef.current!;
    const b = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    // 0.16.10: a move caused by the view changing height (the input box shown or hidden under a docked form: the
    // browser pulls the scroll position up) is not the user scrolling - it folded the form. The resize observer below
    // takes the new position as the start; this catches a scroll event that comes before it.
    const resized = el.clientHeight !== lastH.current;
    lastH.current = el.clientHeight;
    onUserScroll?.(resized ? 0 : el.scrollTop - lastTop.current, b);
    lastTop.current = el.scrollTop;
    bottomRef.current = b;
    if (b !== atBottom) setAtBottom(b);
    if (el.scrollTop < 250 && !initial.current) olderRef.current();
  };
  // stuck to the bottom: stays there whenever the view or the content changes size (the input grows, an image or a
  // code block finishes layout, a note appears) - not only when new entries arrive
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      // 0.16.22: a removed or hidden view (size 0) is not a resize - it zeroed the remembered position
      if (!el.isConnected || !el.clientHeight) return;
      if (bottomRef.current) el.scrollTop = el.scrollHeight;
      // 0.16.18: scrolled up a bit, the view keeps its bottom edge when it changes height - the input box growing while
      // you type no longer covers the lines you were reading (and shrinking after a send does not jump them down)
      else if (lastH.current && el.clientHeight !== lastH.current) el.scrollTop += lastH.current - el.clientHeight;
      // the position after a resize is where the next user scroll starts from (0.16.10)
      lastTop.current = el.scrollTop;
      lastH.current = el.clientHeight;
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  // 0.16.22: layout cleanups run while the element is still on the page (passive ones only after it was removed)
  useLayoutEffect(() => () => {
    const el = scrollRef.current;
    if (el && el.isConnected && el.clientHeight) leaveTop.current = el.scrollTop;
  }, []);

  const toBottom = () => { const el = scrollRef.current; if (el) { el.scrollTop = el.scrollHeight; bottomRef.current = true; setAtBottom(true); } };

  return (
    <div className="conv-scroll" ref={scrollRef} onScroll={onScroll}>
      <div className="conv">
        <div ref={topRef} />
        {start > 0 ? <div className="load-older"><button className="btn sm ghost" onClick={showEarlier} data-testid="show-earlier">Show earlier messages</button></div>
          : hasMore ? <div className="load-older">{loading ? <span className="row" style={{ justifyContent: 'center' }}><span className="spinner" /> loading older…</span> : <button className="btn sm ghost" onClick={loadOlder}>Load older</button>}</div>
          : first !== null && <div className="conv-start">Start of the conversation</div>}
        <div className="tech-toggle"><label className="check" style={{ margin: 0 }}><input type="checkbox" checked={showTech} data-testid="show-tech" onChange={e => { const v = e.target.checked; setShowTech(v); try { localStorage.setItem('longhall-show-tech', v ? '1' : '0'); } catch {} }} /> <span>show technical</span></label></div>
        {error && <div className="note error">Could not load the history: {error}</div>}
        {first === null && !error && <div className="conv-loading" data-testid="conv-loading"><span className="spinner lg" /><span>Loading the conversation…</span></div>}
        {!loading && first !== null && !items.length && <div className="empty" style={{ padding: 30 }}>No messages. {session.writable ? 'Write the first one below.' : ''}</div>}
        <AsyncQuestionContext.Provider value={asyncQuestions}><RelayCtx.Provider value={relays}>{first !== null && shown.map(r => r.kind === 'turn' ? <TurnView key={r.key} row={r} results={results} ctx={ctx} running={working} /> : <ItemView key={r.key} it={r.it as Item} ctx={ctx} />)}</RelayCtx.Provider></AsyncQuestionContext.Provider>
        {pending.map(m => (
          <div className="msg pending-msg" key={`p${m.id}`} data-testid="pending-msg">
            {m.match.trim().startsWith('!') ? <ShellRun command={m.match.trim().replace(/^!\s*/, '')} output={null} /> : <div className="msg-user"><div className="bubble pending">{m.text}{m.previews?.map((src, i) => <img className="img-thumb" key={src} src={src} alt={`image ${i + 1}`} />)}</div></div>}
            <div className="msg-meta">{m.status === 'sending' ? 'sending…' : m.status === 'steered' ? 'added to the running turn' : m.status === 'accepted' ? 'accepted as a new turn' : 'sent'}</div>
          </div>
        ))}
        {/* 0.15.6: cards only once the conversation is there - not floating in the middle of the empty loading page */}
        {/* 0.16.3: Claude's text before the question / permission request, from the terminal screen, as a regular
            message above the card (not in the transcript until the answer); hidden once the transcript has it */}
        {first !== null && perms.map(p => p.lead && !leadInTranscript(p.lead, lastTexts) ? (
          <div className="msg msg-assistant screen-lead" key={`lead-${p.id}`} data-testid="screen-lead" data-perm={p.id}>
            <Markdown text={leadMarkdown(p.lead)} run={ctx} />
            <div className="msg-meta" style={{ textAlign: 'left' }} title="Claude Code writes this text to the transcript only after the answer - read from the terminal screen">from the terminal · {fmtTime(p.createdAt)}</div>
          </div>
        ) : null)}
        {/* 0.16.5: the cards themselves stand in the dock under the conversation (PermissionDock) */}
        {/* 0.16.3: the same for a dialog that is only in the terminal (its Longhall request expired) */}
        {first !== null && showDialog && session.dialogLead && !leadInTranscript(session.dialogLead, lastTexts) && (
          <div className="msg msg-assistant screen-lead" data-testid="screen-lead" data-dialog="1">
            <Markdown text={leadMarkdown(session.dialogLead)} run={ctx} />
            <div className="msg-meta" style={{ textAlign: 'left' }} title="Claude Code writes this text to the transcript only after the answer - read from the terminal screen">from the terminal</div>
          </div>
        )}
        {first !== null && !working && !perms.length && !showDialog && session.limitStop && <LimitStopBanner stop={session.limitStop} ctx={ctx} canResume={!!session.managed && !session.adopted && typeof session.limitStop.autoResume === 'boolean'} />}
        {working && first !== null && !perms.length && !showDialog && <div className="working-row"><Sparkle className="spark" /> {codex ? 'Codex' : isAgy(session) ? 'Antigravity' : 'Claude'} is working…</div>}
        {!working && first !== null && !perms.length && !showDialog && session.state !== 'ended' && !!session.background?.length && <div className="working-row" data-testid="background-row"><Sparkle className="spark" /> Running in the background: {backgroundCount(session.background)}</div>}
        {!atBottom && <div className="jump"><button className="btn sm" onClick={toBottom}><ArrowDown size={13} /> To bottom</button></div>}
      </div>
    </div>
  );
}
