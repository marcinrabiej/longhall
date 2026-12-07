import { ReactNode, useEffect, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Terminal, FilePen, FilePlus, FileText, Search, FolderSearch, ListTodo, Bot, Globe, HelpCircle, ClipboardList, Plug, Wrench, Check, XCircle, ChevronRight, ChevronDown, Circle, CircleDot, CheckCircle2, Image as ImageIcon, BookOpen, Code2, X, ExternalLink } from 'lucide-react';
import * as S from './toolSchemas';
import { Diff, AddedText, UnifiedDiff } from './Diff';
import { codexToolSummary, patchChanges, type PatchChange } from '../codex';
import { Markdown } from './Markdown';
import { homeShort, plural } from '../util';
import { sessPath } from '../api';
import { IN_MAC_APP } from '../linkify';
import { askedAnswer } from '../askedAnswer';
import { FileRef } from './FileRef';

type ToolUse = { kind: 'tool_use'; id: string; name: string; input: any };
type ToolResult = { kind: 'tool_result'; toolUseId: string; content: string; isError: boolean; images?: { n: number; mediaType: string | null }[] };

export interface ToolCtx { machine: string; sessionId: string }

const ICONS: Record<string, any> = {
  Bash: Terminal, BashOutput: Terminal, Edit: FilePen, MultiEdit: FilePen, Write: FilePlus, Read: FileText, NotebookEdit: BookOpen,
  Grep: Search, Glob: FolderSearch, TodoWrite: ListTodo, Task: Bot, Agent: Bot, WebFetch: Globe, WebSearch: Globe,
  AskUserQuestion: HelpCircle, ExitPlanMode: ClipboardList,
  // Codex (0.11.0)
  apply_patch: FilePen, exec: Code2, view_image: ImageIcon,
};

export function toolIcon(name: string) { return name.startsWith('mcp__') ? Plug : ICONS[name] || Wrench; }

export function mcpName(name: string): string | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[1]} · ${m[2]}` : null;
}

/** Short description of a call for its header (and for the "Waiting for you" list). */
export function toolSummary(name: string, input: any): string {
  const i = input || {};
  const cx = codexToolSummary(name, i);
  if (cx !== null) return cx;
  switch (name) {
    case 'Bash': return String(i.command || '').split('\n')[0];
    case 'Edit': case 'MultiEdit': case 'Write': case 'Read': return homeShort(i.file_path);
    case 'NotebookEdit': return homeShort(i.notebook_path);
    case 'Grep': return `${i.pattern ?? ''}${i.path ? `  in ${homeShort(i.path)}` : ''}${i.glob ? `  (${i.glob})` : ''}`;
    case 'Glob': return `${i.pattern ?? ''}${i.path ? `  in ${homeShort(i.path)}` : ''}`;
    case 'TodoWrite': { const t = Array.isArray(i.todos) ? i.todos : []; return `${t.length} todos, ${t.filter((x: any) => x.status === 'completed').length} completed`; }
    case 'Task': case 'Agent': return `${i.subagent_type ? i.subagent_type + ': ' : ''}${i.description || ''}`;
    case 'WebFetch': return i.url || '';
    case 'WebSearch': return i.query || '';
    case 'AskUserQuestion': return i.questions?.[0]?.question || '';
    case 'ExitPlanMode': return String(i.plan || '').split('\n').find((l: string) => l.trim()) || 'plan';
    default: {
      const keys = Object.keys(i);
      if (!keys.length) return '';
      const first = i[keys[0]];
      return `${keys[0]}: ${typeof first === 'string' ? first : JSON.stringify(first)}`.slice(0, 200);
    }
  }
}

export function Collapsible({ text, lines = 14, err, cls, maxChars = 4000 }: { text: string; lines?: number; err?: boolean; cls?: string; maxChars?: number }) {
  const all = text.split('\n');
  // long single lines (a heredoc, a one-line script) wrap into dozens of rows: clip by characters too
  const long = all.length > lines || text.length > maxChars;
  const [open, setOpen] = useState(!long);
  const clipped = all.slice(0, lines).join('\n');
  return (
    <>
      <pre className={`pre${err ? ' err' : ''}${cls ? ` ${cls}` : ''}`}>{open ? text : clipped.length > maxChars ? `${clipped.slice(0, maxChars)}…` : `${clipped}${all.length > lines ? '\n…' : ''}`}</pre>
      {long && <button className="raw-toggle" style={{ marginLeft: 0, marginTop: 4 }} onClick={() => setOpen(!open)}>{open ? 'collapse' : `show all (${all.length} ${all.length === 1 ? 'line' : 'lines'}, ${text.length} chars)`}</button>}
    </>
  );
}

export function ImageThumb({ ctx, line, n, mediaType, upload, file, name, className }: { ctx: ToolCtx; line: number; n: number; mediaType: string | null; upload?: string; file?: number; name?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  // upload: an image pasted in the panel, by its file name in the agent's uploads folder (0.14.3)
  // file: 0.18.24 - an image Claude sent with SendUserFile (number in that result), read by the agent from disk
  const src = sessPath(ctx.machine, ctx.sessionId, upload ? `/image?upload=${encodeURIComponent(upload)}` : file !== undefined ? `/image?line=${line}&file=${file}` : `/image?line=${line}&n=${n}`);
  if (failed) return <span className="img-ph"><ImageIcon size={13} /> {name || `image ${mediaType || ''}`} (unavailable)</span>;
  const alt = name || `image ${n + 1}`;
  // 0.18.25: a click opens the image over the conversation (Escape, the X or a click beside it closes it);
  // in Longhall.app and the installed panel a new-tab link replaced the panel with no way back. Cmd/Ctrl/middle click still opens a tab.
  const click = (e: MouseEvent) => { if (!IN_MAC_APP && (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0)) return; e.preventDefault(); e.stopPropagation(); setOpen(true); };
  return <>
    <a href={src} target="_blank" rel="noreferrer" title={name} onClick={click} onAuxClick={IN_MAC_APP ? e => e.preventDefault() : undefined}><img className={className || 'img-thumb'} src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} /></a>
    {open && <Lightbox src={src} alt={alt} name={name} onClose={() => setOpen(false)} />}
  </>;
}

export function Lightbox({ src, alt, name, onClose }: { src: string; alt: string; name?: string; onClose: () => void }) {
  useEffect(() => {
    // capture phase and stopped: Escape closes only the preview, not a menu or dialog under it
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={alt} data-testid="lightbox" onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) onClose(); }} onMouseDown={e => e.stopPropagation()}>
      <div className="lightbox-bar">
        {name && <span className="lightbox-name" title={name}>{name}</span>}
        {!IN_MAC_APP && <a className="lightbox-btn" href={src} target="_blank" rel="noreferrer" title="Open in a new tab" aria-label="Open in a new tab"><ExternalLink size={17} /></a>}
        <button className="lightbox-btn" onClick={onClose} title="Close (Esc)" aria-label="Close" data-testid="lightbox-close" autoFocus><X size={20} /></button>
      </div>
      <img src={src} alt={alt} onClick={onClose} />
    </div>,
    document.body,
  );
}

export function TodoList({ todos }: { todos: { content: string; status: string; activeForm?: string }[] }) {
  return (
    <ul className="todo">
      {todos.map((t, i) => (
        <li key={i} className={t.status}>
          <span className="ti">{t.status === 'completed' ? <CheckCircle2 size={14} className="ok-ic" /> : t.status === 'in_progress' ? <CircleDot size={14} className="run-ic" /> : <Circle size={14} className="faint" />}</span>
          <span>{t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content}</span>
        </li>
      ))}
    </ul>
  );
}

/** Tool input rendered by tool type (also used in permission cards). */
export function ToolInputView({ name, input, ctx }: { name: string; input: any; ctx?: ToolCtx }): ReactNode {
  // 0.23.43: the file of Read / Write / Edit opens in the side panel (in the conversation, not in permission cards)
  const fp = (p: string) => (ctx ? <FileRef machine={ctx.machine} sessionId={ctx.sessionId} path={p} code={false} title={`Open ${p} in the side panel`}>{homeShort(p)}</FileRef> : homeShort(p));
  switch (name) {
    case 'Bash': { const v = S.parse(S.BashInput, input); if (!v) break; const wd = typeof (v as any).workdir === 'string' ? (v as any).workdir : null; return <div className="sec">{v.description && <div className="lbl bash-desc" data-testid="bash-desc">{v.description}</div>}{wd && <div className="lbl mono" data-testid="bash-workdir">in {homeShort(wd)}</div>}<Collapsible text={`$ ${v.command}`} lines={8} maxChars={600} cls="cmd" /></div>; }
    case 'apply_patch': { const ch = patchChanges(input?.changes); if (!ch.length && input?.changes != null) break; return <div className="sec">{ch.length ? <PatchFiles changes={ch} /> : <div className="muted">(file list not available)</div>}</div>; }
    case 'exec': { if (typeof input?.code !== 'string') break; return <div className="sec"><div className="lbl">JavaScript (Codex code mode)</div><Collapsible text={input.code} lines={20} /></div>; }
    case 'view_image': { if (typeof input?.path !== 'string') break; return <div className="sec mono">{fp(input.path)}</div>; }
    case 'Edit': { const v = S.parse(S.EditInput, input); if (!v) break; return <div className="sec"><div className="lbl mono">{fp(v.file_path)}{v.replace_all ? ' (all occurrences)' : ''}</div><Diff oldText={v.old_string} newText={v.new_string} path={v.file_path} /></div>; }
    case 'MultiEdit': { const v = S.parse(S.MultiEditInput, input); if (!v) break; return <div className="sec"><div className="lbl mono">{fp(v.file_path)} - {plural(v.edits.length, 'edit')}</div>{v.edits.map((e, i) => <div key={i} style={{ marginBottom: 6 }}><Diff oldText={e.old_string} newText={e.new_string} /></div>)}</div>; }
    case 'Write': { const v = S.parse(S.WriteInput, input); if (!v) break; return <div className="sec"><div className="lbl mono">{fp(v.file_path)} ({plural(v.content.split('\n').length, 'line')})</div><AddedText text={v.content} /></div>; }
    case 'Read': { const v = S.parse(S.ReadInput, input); if (!v) break; return <div className="sec mono">{fp(v.file_path)}{v.offset ? ` from line ${v.offset}` : ''}{v.limit ? `, ${plural(v.limit, 'line')}` : ''}{v.pages ? `, pages ${v.pages}` : ''}</div>; }
    case 'Grep': { const v = S.parse(S.GrepInput, input); if (!v) break; return <div className="sec mono">/{v.pattern}/{v.path ? ` in ${homeShort(v.path)}` : ''}{v.glob ? ` files ${v.glob}` : ''}{v.type ? ` type ${v.type}` : ''}{v.output_mode ? ` (${v.output_mode})` : ''}</div>; }
    case 'Glob': { const v = S.parse(S.GlobInput, input); if (!v) break; return <div className="sec mono">{v.pattern}{v.path ? ` in ${homeShort(v.path)}` : ''}</div>; }
    case 'TodoWrite': { const v = S.parse(S.TodoWriteInput, input); if (!v) break; return <div className="sec"><TodoList todos={v.todos} /></div>; }
    case 'Task': case 'Agent': { const v = S.parse(S.TaskInput, input); if (!v) break; return <div className="sec"><div className="lbl">{v.subagent_type || 'subagent'}{v.model ? ` · ${v.model}` : ''}</div><div style={{ fontWeight: 600, marginBottom: 4 }}>{v.description}</div>{v.prompt && <Collapsible text={v.prompt} lines={6} />}</div>; }
    case 'WebFetch': { const v = S.parse(S.WebFetchInput, input); if (!v) break; return <div className="sec"><a href={v.url} target="_blank" rel="noreferrer" className="mono">{v.url}</a>{v.prompt && <div className="muted" style={{ marginTop: 4 }}>{v.prompt}</div>}</div>; }
    case 'WebSearch': { const v = S.parse(S.WebSearchInput, input); if (!v) break; return <div className="sec mono">{v.query}</div>; }
    case 'ExitPlanMode': { const v = S.parse(S.ExitPlanModeInput, input); if (!v) break; return <div className="sec plan"><Markdown text={v.plan} /></div>; }
    case 'AskUserQuestion': {
      const v = S.parse(S.AskUserQuestionInput, input); if (!v) break;
      return <div className="sec">{v.questions.map((q, i) => { const picked = askedAnswer(q, v.answers?.[q.question]).picked; return (
        <div key={i} className="q"><div className="q-title">{q.question}</div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>{q.options.map((o, j) => <li key={j}><b>{o.label}</b>{o.description ? <span className="muted"> - {o.description}</span> : null}{picked.includes(o.label) ? <Check size={13} className="ok-ic" style={{ marginLeft: 4 }} /> : null}</li>)}</ul>
          {v.answers?.[q.question] && <div className="muted" style={{ marginTop: 4 }}>Answer: <b>{v.answers[q.question]}</b></div>}
        </div>); })}</div>;
    }
    case 'NotebookEdit': { const v = S.parse(S.NotebookEditInput, input); if (!v) break; return <div className="sec"><div className="lbl mono">{homeShort(v.notebook_path)} {v.edit_mode || ''} {v.cell_id || ''}</div>{v.new_source && <AddedText text={v.new_source} />}</div>; }
  }
  return <div className="sec"><pre className="pre">{JSON.stringify(input, null, 2)}</pre></div>;
}

const PATCH_TYPE: Record<string, string> = { add: 'added', create: 'added', delete: 'deleted', remove: 'deleted', update: 'modified', modify: 'modified', move: 'moved' };

/** Files changed by a Codex apply_patch; the diff or content of each file is collapsible. */
export function PatchFiles({ changes }: { changes: PatchChange[] }) {
  return <div className="patch-files" data-testid="patch-files">{changes.map((c, i) => <PatchFile key={c.path + i} c={c} />)}</div>;
}

function PatchFile({ c }: { c: PatchChange }) {
  const [open, setOpen] = useState(false);
  const has = !!(c.diff || c.content);
  const t = c.type ? PATCH_TYPE[c.type.toLowerCase()] || c.type : null;
  return (
    <div className="patch-file" data-path={c.path}>
      <div className="row" style={{ gap: 6, cursor: has ? 'pointer' : 'default' }} onClick={() => has && setOpen(!open)}>
        {has ? (open ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : <span style={{ width: 13 }} />}
        {t && <span className={`badge${t === 'added' ? ' idle' : t === 'deleted' ? ' permission' : ''}`}>{t}</span>}
        <span className="mono" style={{ fontSize: 12.5, overflowWrap: 'anywhere' }}>{homeShort(c.path)}</span>
      </div>
      {open && (c.diff ? <UnifiedDiff text={c.diff} /> : c.content ? <AddedText text={c.content} /> : null)}
    </div>
  );
}

/**
 * Tool call: since 0.7.0 always collapsed to one line (tool + short description such as the command or file, state);
 * clicking expands it to show input and result by tool type.
 */
export function ToolCall({ use, result, resultLine, running, ctx, defaultOpen = false }: { use: ToolUse; result?: ToolResult; resultLine?: number; running?: boolean; ctx: ToolCtx; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [raw, setRaw] = useState(false);
  const Icon = toolIcon(use.name);
  const label = mcpName(use.name) || use.name;
  const summary = toolSummary(use.name, use.input);
  const isTask = use.name === 'Task' || use.name === 'Agent';
  return (
    <div className={`tool${open ? ' open' : ''}${result?.isError ? ' is-err' : ''}`} data-tool={use.name} data-open={open ? '1' : '0'}>
      <div className="tool-head" onClick={() => setOpen(!open)} role="button" aria-expanded={open}>
        {open ? <ChevronDown size={14} className="ticon" /> : <ChevronRight size={14} className="ticon" />}
        <Icon size={14} className="ticon" />
        <span className="tname">{label}</span>
        <span className="tsum">{summary}</span>
        <span className="tstat">{result ? (result.isError ? <><span className="terr">error</span><XCircle size={14} className="err-ic" /></> : <Check size={14} className="ok-ic" />) : running ? <span className="spinner" /> : null}</span>
      </div>
      {open && (
        <div className="tool-body">
          <div className="row" style={{ marginBottom: 4 }}><button className="raw-toggle" onClick={() => setRaw(!raw)}>{raw ? 'view' : 'raw'}</button></div>
          {raw ? <pre className="pre">{JSON.stringify({ name: use.name, input: use.input, result: result ? { isError: result.isError, content: result.content } : null }, null, 2)}</pre> : (
            <>
              <ToolInputView name={use.name} input={use.input} ctx={ctx} />
              {result && use.name !== 'TodoWrite' && (
                <div className="sec">
                  <div className="lbl">{result.isError ? 'Error' : isTask ? 'Subagent result' : 'Result'}</div>
                  {isTask && !result.isError ? <div className="plan"><Markdown text={result.content} /></div>
                    : result.content.trim() ? <Collapsible text={result.content} lines={use.name === 'Bash' ? 14 : 8} err={result.isError} /> : <div className="muted">(empty result)</div>}
                  {result.images?.map(im => resultLine ? <ImageThumb key={im.n} ctx={ctx} line={resultLine} n={im.n} mediaType={im.mediaType} /> : null)}
                </div>
              )}
              {!result && running && <div className="muted" style={{ fontSize: 12 }}>waiting for result…</div>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
