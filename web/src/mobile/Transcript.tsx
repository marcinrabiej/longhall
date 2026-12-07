// Session transcript on the phone, like the Claude Code app: user bubbles on the right, assistant text as markdown,
// tool calls without text between them collapsed into one summary row ("Ran 5 commands, read 3 files") that expands
// to one-line rows, each expandable; questions, plans and checklists keep their own compact row; thinking and
// technical entries hidden. Same items for Claude, Codex and
// Antigravity (web/src/items.ts builds them from every tool's entries).
import { createContext, memo, useContext, useEffect, useMemo, useState } from 'react';
import { removePending, takenWhileAway, unmatched, type PendingMsg } from '../pending';
import { Terminal, FilePen, FilePlus, FileText, Search, FolderSearch, ListTodo, Bot, Globe, HelpCircle, ClipboardList, Plug, Wrench, Check, X, Image as ImageIcon, Code2, ChevronRight, Layers } from 'lucide-react';
import { buildItems, type Item } from '../items';
import type { Block, Entry } from '../types';
import { Markdown } from '../components/Markdown';
import { LinkedText } from '../components/LinkedText';
import { toolSummary } from '../components/ToolCall';
import { askedAnswer } from '../askedAnswer';
import { clip, groupSummary, isMcpTool, questionAnswer, questionTitle, toolDetail, toolLine, transcriptNodes, type TNode } from './present';

const ICONS: Record<string, any> = {
  Bash: Terminal, Edit: FilePen, MultiEdit: FilePen, Write: FilePlus, Read: FileText, Grep: Search, Glob: FolderSearch, List: FolderSearch,
  TodoWrite: ListTodo, Task: Bot, Agent: Bot, WebFetch: Globe, WebSearch: Globe, AskUserQuestion: HelpCircle, ExitPlanMode: ClipboardList,
  Image: ImageIcon, Code: Code2, Browser: Globe, update_steps: ListTodo, Plan: ListTodo, Todos: ListTodo, manage_task: ListTodo,
};
type ToolUse = Extract<Block, { kind: 'tool_use' }>;
type ToolResult = Extract<Block, { kind: 'tool_result' }>;

function Clipped({ text, err, max = 4000 }: { text: string; err?: boolean; max?: number }) {
  const [all, setAll] = useState(false);
  const c = clip(text, max);
  return <>
    <pre className={`m-pre${err ? ' m-pre-err' : ''}`}>{all ? text : c.text}</pre>
    {c.clipped && <button type="button" className="m-link-btn" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show all (${text.length.toLocaleString('en-GB')} chars)`}</button>}
  </>;
}

function DiffText({ text }: { text: string }) {
  const c = clip(text, 6000);
  return <pre className="m-pre m-diff">{c.text.split('\n').map((l, i) => <span key={i} className={l.startsWith('+') ? 'm-add' : l.startsWith('-') ? 'm-del' : l.startsWith('@@') ? 'm-hunk' : undefined}>{l}{'\n'}</span>)}</pre>;
}

export function ToolRow({ use, result, running }: { use: ToolUse; result?: ToolResult; running?: boolean }) {
  const [open, setOpen] = useState(false);
  const line = toolLine(use.name, use.input, toolSummary);
  const Icon = isMcpTool(use.name) ? Plug : ICONS[use.name] || ICONS[line.tool] || Wrench;
  const parts = open ? toolDetail(use.name, use.input) : [];
  return <div className={`m-tool${open ? ' m-tool-open' : ''}${result?.isError ? ' m-tool-err' : ''}`} data-tool={use.name}>
    <button type="button" className="m-tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon size={15} className="m-tool-icon" aria-hidden="true" />
      <span className="m-tool-text"><span className="m-tool-name">{line.tool}</span>{line.target && <span className="m-tool-target"> · {line.target}</span>}</span>
      <span className="m-tool-state" aria-label={result ? (result.isError ? 'failed' : 'done') : running ? 'running' : 'no result'}>{result ? (result.isError ? <X size={14} /> : <Check size={14} />) : running ? <span className="m-spin" /> : null}</span>
      <ChevronRight size={14} className="m-tool-caret" aria-hidden="true" />
    </button>
    {open && <div className="m-tool-body">
      {parts.map((p, i) => <div key={i} className="m-tool-sec"><div className="m-tool-label">{p.label}</div>{p.diff ? <DiffText text={p.text} /> : <Clipped text={p.text} max={2000} />}</div>)}
      {result && use.name !== 'TodoWrite' && use.name !== 'update_steps' && <div className="m-tool-sec"><div className="m-tool-label">{result.isError ? 'Error' : 'Result'}</div>{result.content.trim() ? <Clipped text={result.content} err={result.isError} /> : result.answers ? <pre className="m-pre">{Object.entries(result.answers).map(([q, a]) => `${q}\n→ ${a}`).join('\n\n')}</pre> : <div className="m-muted">(empty result)</div>}</div>}
      {!result && running && <div className="m-muted">Waiting for the result…</div>}
    </div>}
  </div>;
}

/** AskUserQuestion in history (Claude or Antigravity): one row with the question and the chosen answer, never the raw
 * input; 0.26.1: a tap opens the whole form (every question, its options with the picked ones marked, typed text). */
function QuestionRow({ use, result, running }: { use: ToolUse; result?: ToolResult; running?: boolean }) {
  const [open, setOpen] = useState(false);
  const answer = questionAnswer(result);
  const qs: any[] = Array.isArray(use.input?.questions) ? use.input.questions.filter((q: any) => typeof q?.question === 'string') : [];
  const more = qs.length > 1 ? ` (+${qs.length - 1})` : '';
  const answers: Record<string, string> = result?.answers || use.input?.answers || {};
  const canOpen = qs.length > 0;
  return <div className={`m-tool m-qrow${open ? ' m-tool-open' : ''}${result?.isError ? ' m-tool-err' : ''}`} data-tool={use.name} data-testid="question-row" data-open={open ? '1' : '0'}>
    <button type="button" className="m-tool-head" aria-expanded={open} disabled={!canOpen} onClick={() => setOpen(!open)}>
      <HelpCircle size={15} className="m-tool-icon" aria-hidden="true" />
      <span className="m-tool-text m-qrow-text">
        <span className="m-qrow-line"><span className="m-tool-name">Question</span><span className="m-qrow-q"> · {questionTitle(use.input) || 'Question'}{more}</span></span>
        {answer ? <span className="m-qrow-answer">→ {answer}</span> : !result && running ? <span className="m-qrow-answer m-muted">Waiting for the answer…</span> : null}
      </span>
      {canOpen && <ChevronRight size={14} className="m-tool-caret" aria-hidden="true" />}
    </button>
    {open && <div className="m-tool-body m-qform" data-testid="question-form">{qs.map((q, i) => {
      const options: { label: string; description?: string }[] = Array.isArray(q.options) ? q.options : [];
      const given = askedAnswer({ options, multiSelect: q.multiSelect }, answers[q.question]);
      return <div key={i} className="m-qform-q">
        {q.header && <div className="m-tool-label">{q.header}</div>}
        <div className="m-qform-title"><LinkedText text={q.question} /></div>
        {options.length > 0 && <ul className="m-qform-opts">{options.map(o => { const on = given.picked.includes(o.label); return <li key={o.label} className={on ? 'on' : undefined}>
          <span className="m-qform-mark" aria-label={on ? 'picked' : undefined}>{on ? <Check size={13} /> : null}</span>
          <span><b>{o.label}</b>{o.description && <span className="m-muted"> · <LinkedText text={o.description} /></span>}</span></li>; })}</ul>}
        {given.other && <div className="m-qform-other"><span className="m-tool-label">Other answer</span><LinkedText text={given.other} /></div>}
      </div>;
    })}
      {result?.isError && <div className="m-qform-other"><span className="m-tool-label">Declined</span>{result.content ? <LinkedText text={result.content.replace(/^Error:\s*/, '')} /> : null}</div>}
    </div>}
  </div>;
}

type Results = Map<string, { b: ToolResult; line: number }>;
/** Consecutive tool calls in one row; `step`: the current call line while the session works on this group. */
function ToolGroup({ uses, results, running, step }: { uses: ToolUse[]; results: Results; running: string | null; step: boolean }) {
  const [open, setOpen] = useState(false);
  const failed = uses.filter(u => results.get(u.id)?.b.isError).length;
  const last = uses[uses.length - 1];
  const spin = running === last.id;
  const now = step ? toolLine(last.name, last.input, toolSummary) : null;
  return <div className={`m-tool m-tgroup${open ? ' m-tool-open' : ''}`} data-testid="tool-group" data-count={uses.length}>
    <button type="button" className="m-tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Layers size={15} className="m-tool-icon" aria-hidden="true" />
      <span className="m-tgroup-text">
        <span className="m-tgroup-sum">{groupSummary(uses.map(u => u.name))}</span>
        {now && <span className="m-tgroup-step" data-testid="tool-group-step">{now.tool}{now.target ? ` · ${now.target}` : ''}</span>}
      </span>
      {failed > 0 && <span className="m-tgroup-fail" aria-label={`${failed} failed`} title={`${failed} failed`}><X size={12} aria-hidden="true" />{failed}</span>}
      {spin && <span className="m-tool-state" aria-label="running"><span className="m-spin" /></span>}
      <ChevronRight size={14} className="m-tool-caret" aria-hidden="true" />
    </button>
    {open && <div className="m-tgroup-body">{uses.map(u => <ToolRow key={u.id} use={u} result={results.get(u.id)?.b} running={u.id === running} />)}</div>}
  </div>;
}

function PartView({ b, results, running }: { b: Block; results: Results; running: string | null }) {
  if (b.kind === 'text') return <div className="m-msg-assistant"><div className="m-md"><Markdown text={b.text} /></div></div>;
  if (b.kind === 'tool_use') return <div className="m-msg-assistant">{b.name === 'AskUserQuestion'
    ? <QuestionRow use={b} result={results.get(b.id)?.b} running={b.id === running} />
    : <ToolRow use={b} result={results.get(b.id)?.b} running={b.id === running} />}</div>;
  if (b.kind === 'async_question') return <div className="m-msg-assistant"><div className="m-note m-note-form"><b>Form</b> {b.questions.map(q => q.title).join(' · ')}</div></div>;
  if (b.kind === 'image') return <div className="m-msg-assistant"><div className="m-muted">[image]</div></div>;
  return null;
}

function ItemView({ it }: { it: Item }) {
  switch (it.kind) {
    case 'user': return <div className={`m-msg-user${it.queued ? ' queued' : ''}`}><div className="m-bubble">{(it.text || (!it.images.length && !it.uploads?.length)) && <LinkedText text={it.text || '(empty)'} />}{!!it.uploads?.length && <div className="m-pending-imgs">{it.uploads.map(u => <UploadThumb key={u} name={u} />)}</div>}{it.images.length > 0 && <div className="m-muted">{it.images.length === 1 ? '1 image' : `${it.images.length} images`}</div>}{it.queued && <div className="m-muted">queued</div>}</div></div>;
    case 'assistant': return null; // split into parts and tool groups by transcriptNodes
    case 'note':
      if (it.style === 'tech') return null;
      if (it.style === 'cmd') return <div className="m-note m-note-cmd"><code>{it.text}</code>{it.shell?.output ? <Clipped text={it.shell.output} max={1500} /> : null}</div>;
      if (it.style === 'pre') return <div className="m-note"><Clipped text={it.text} max={1500} /></div>;
      return <div className={`m-note m-note-${it.style}`}>{it.label && <b>{it.label} </b>}<LinkedText text={it.text.length > 600 ? `${it.text.slice(0, 600)}…` : it.text} /></div>;
    case 'divider': return <div className="m-divider"><span>{it.text}</span></div>;
    case 'summary': return <details className="m-note m-summary"><summary>Conversation summary</summary><div className="m-md"><Markdown text={it.text} /></div></details>;
    case 'subagent': return <div className="m-note m-note-plain">{it.text}</div>;
  }
}

/** 0.26.10: loads an image uploaded to the session (data URL); SessionView provides it, the transcript shows thumbnails */
export const UploadLoader = createContext<((name: string) => Promise<string>) | null>(null);
function UploadThumb({ name }: { name: string }) {
  const load = useContext(UploadLoader);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { let alive = true; if (load) load(name).then(u => { if (alive) setSrc(u); }, () => { if (alive) setFailed(true); }); return () => { alive = false; }; }, [load, name]);
  if (!load || failed) return <span className="m-muted">Image</span>;
  return src ? <img src={src} alt="Sent image" data-testid="sent-image" /> : <span className="m-thumb-wait" aria-label="Loading the image" />;
}

/** `working`: the session is in a turn - the last call without a result shows a spinner, and the last group shows its
 * current step. */
export const Transcript = memo(function Transcript({ entries, working, idle = false, pending = NONE, onPending }: { entries: Entry[]; working: boolean; idle?: boolean; pending?: PendingMsg[];
  /** 0.26.14: Retry or Edit of a message whose send failed */ onPending?: (m: PendingMsg, action: 'retry' | 'edit') => void }) {
  const { items, results } = useMemo(() => buildItems(entries), [entries]);
  // 0.26.1: messages sent from the phone that the transcript does not have yet (waiting in Claude Code's queue)
  const lastEntryAt = useMemo(() => { for (let i = entries.length - 1; i >= 0; i--) { const t = Date.parse(entries[i].timestamp || ''); if (Number.isFinite(t)) return t; } return null; }, [entries]);
  const waiting = useMemo(() => unmatched(pending, items.flatMap(i => i.kind === 'user' ? [i] : i.kind === 'note' && i.shell ? [{ text: i.text, time: i.time ?? null }] : []))
    .filter(p => !takenWhileAway(p, idle, lastEntryAt)), [pending, items, idle, lastEntryAt]);
  useEffect(() => { for (const m of pending) if (!waiting.includes(m)) removePending(m.id); }, [pending, waiting]);
  const nodes = useMemo(() => transcriptNodes<Item, ToolUse>(items), [items]);
  let running: string | null = null;
  if (working) {
    const last = nodes.at(-1);
    const use = last?.kind === 'tools' ? last.uses.at(-1) : last?.kind === 'part' && last.b.kind === 'tool_use' ? last.b : null;
    if (use && !results.has(use.id)) running = use.id;
  }
  // the current step only on a group that ends the transcript (text after it means the group is done)
  const lastGroup = working && nodes.at(-1)?.kind === 'tools' ? nodes.length - 1 : -1;
  return <div className="m-transcript">{nodes.map((node: TNode<Item, ToolUse>, n) => {
    if (node.kind === 'item') return <ItemView key={node.key} it={node.it} />;
    if (node.kind === 'part') return <PartView key={node.key} b={node.b as Block} results={results} running={running} />;
    if (node.uses.length === 1) return <div key={node.key} className="m-msg-assistant"><ToolRow use={node.uses[0]} result={results.get(node.uses[0].id)?.b} running={node.uses[0].id === running} /></div>;
    return <div key={node.key} className="m-msg-assistant"><ToolGroup uses={node.uses} results={results} running={running} step={n === lastGroup} /></div>;
  })}
  {waiting.map(m => <div key={`p${m.id}`} className={`m-msg-user queued${m.status === 'failed' ? ' failed' : ''}`} data-testid="pending-msg" data-status={m.status}><div className="m-bubble">{m.text && <LinkedText text={m.text} />}
    {!!m.previews?.length && <div className="m-pending-imgs">{m.previews.map(src => <img key={src} src={src} alt="Attached image" />)}</div>}
    {m.status === 'failed'
      ? <div className="m-inbox-meta m-failed-meta"><span>Not sent: {m.error}</span>{onPending && <span className="m-failed-acts">
          <button type="button" className="m-link-btn" data-testid="pending-retry" onClick={() => onPending(m, 'retry')}>Retry</button>
          <button type="button" className="m-link-btn" data-testid="pending-edit" onClick={() => onPending(m, 'edit')}>Edit</button></span>}</div>
      : <div className="m-inbox-meta"><span>{m.status === 'sending' ? m.waiting || 'Sending…' : m.status === 'steered' ? 'Added to the running turn' : working ? 'Queued in the session: sent when the current step ends' : 'Sent'}</span></div>}</div></div>)}
  </div>;
});
const NONE: PendingMsg[] = [];
