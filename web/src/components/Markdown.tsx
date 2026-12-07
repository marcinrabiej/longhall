import { fileCitations } from '../fileCitations';
import { memo, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Play } from 'lucide-react';
import { fixNumberedLists, shellCommand } from '../mdfix';
import { api, ApiError, sessPath } from '../api';
import { getState, toast } from '../store';
import { findSession } from '../util';
import { sessionTool } from '../codex';
import { confirmDialog } from './Dialog';
import { addPending, markSent, removePending } from '../pending';
import { confirmUnmanaged } from './Composer';
import { messageMetadata } from '../messageMetadata';
import type { ToolCtx } from './ToolCall';
import { FileRef } from './FileRef';
import { filePathOf, relativeTo, fileUrl, openFromElement } from '../filePreview';

/** 0.23.43: a Markdown file shown in the preview: its relative links and images point into its folder. */
export interface FileBase { machine: string; sessionId: string; dir: string; v?: number }

/** Plain text of a hast node (the code inside a fenced block). */
function hastText(n: any): string {
  if (!n) return '';
  if (n.type === 'text') return n.value || '';
  return (n.children || []).map(hastText).join('');
}

function RunButton({ ctx, line }: { ctx: ToolCtx; line: string }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const found = findSession(getState().tree, ctx.machine, ctx.sessionId);
    const s = found?.session;
    if (!s || found.machine.status !== 'online' || !s.writable || s.state === 'ended') { toast('Cannot run: the session is not writable from Longhall (ended, offline or read-only).', 'error', 6000); return; }
    // waiting for the user (turn ended) or idle - both take a message; working or a permission request does not
    if (s.state === 'working' || s.state === 'permission') { toast(`The session is ${s.state === 'permission' ? 'waiting for a permission decision' : 'working'} - Run works when the turn has ended.`, 'error', 6000); return; }
    const r = await confirmDialog({ title: 'Run in the session terminal?', body: <>Longhall types this line in the session ({ctx.machine}); Claude Code runs it as a shell command in the session directory:<pre className="run-cmd">{line}</pre></>, confirmLabel: 'Run', warn: true });
    if (!r.ok) return;
    if (!(await confirmUnmanaged(ctx.machine, s, `The command ${line}`))) return;
    // 0.15.8: feedback at once - spinner on the button and the line in the conversation like a sent message (the send
    // itself takes 1-3 s: paste, check, Enter, check); a failure takes the line out again
    setBusy(true);
    const pid = addPending(`${ctx.machine}/${s.sessionId}`, line);
    let ok = false;
    try {
      await api(sessPath(ctx.machine, s.sessionId, '/send'), { body: { text: line, confirm: !s.managed } });
      ok = true; markSent(pid);
      toast('Sent - the command runs in the terminal', 'ok', 2500);
    } catch (e: any) {
      toast(e instanceof ApiError && e.code === 'DIALOG_OPEN' ? 'Not run: a TUI dialog is open in the terminal.' : `Not run: ${e.message}`, 'error', 7000);
    } finally { if (!ok) removePending(pid); setBusy(false); }
  };
  return <button type="button" className="btn sm run-btn" onClick={run} disabled={busy} data-testid="md-run" title="Run this command in the session terminal">{busy ? <span className="spinner" /> : <Play size={12} />} {busy ? 'Running…' : 'Run'}</button>;
}

export const Markdown = memo(function Markdown({ text, run, files }: { text: string; run?: ToolCtx; files?: FileBase }) {
  const metadata = useMemo(() => messageMetadata(text), [text]);
  const src = useMemo(() => fixNumberedLists(fileCitations(metadata.text)), [metadata.text]);
  const ses = run ? findSession(getState().tree, run.machine, run.sessionId)?.session : undefined;
  const canRun = !!ses && sessionTool(ses) === 'claude';
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
        // 0.23.43: a link to a file opens it in the side panel; a web address opens in a new tab (Longhall.app: the
        // default browser)
        a: ({ node, href, children, ...p }) => {
          const at = files || run;
          const path = at && href ? (files ? relativeTo(files.dir, href) : filePathOf(href)) : null;
          if (at && path) return <FileRef machine={at.machine} sessionId={at.sessionId} path={path} code={false}>{children}</FileRef>;
          return <a {...p} href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
        },
        code: ({ node, className, children, ...p }) => {
          const at = files || run;
          const raw = typeof children === 'string' ? children : Array.isArray(children) && children.every(c => typeof c === 'string') ? children.join('') : null;
          const path = at && !className && raw !== null ? filePathOf(raw) : null;
          if (at && path) return <FileRef machine={at.machine} sessionId={at.sessionId} path={files && !path.startsWith('/') && !path.startsWith('~/') ? relativeTo(files.dir, path) || path : path}>{children}</FileRef>;
          return <code className={className} {...p}>{children}</code>;
        },
        img: ({ node, src, alt, ...p }) => {
          const path = files && src ? relativeTo(files.dir, src) : null;
          if (!files || !path) return <img {...p} src={src} alt={alt} />;
          return <img {...p} alt={alt} src={fileUrl(files.machine, files.sessionId, path, { v: files.v })} data-file-path={path} className="fp-md-img" loading="lazy" onClick={e => openFromElement(e.currentTarget, files.machine, files.sessionId, path)} />;
        },
        pre: ({ node, ...p }) => {
          const line = canRun ? shellCommand(hastText(node)) : null;
          if (!line) return <pre {...p} />;
          return <div className="run-wrap"><pre {...p} /><RunButton ctx={run!} line={line} /></div>;
        },
      }}>{src}</ReactMarkdown>
      {!!metadata.references.length && <details className="message-references" data-testid="message-references"><summary>Memory references</summary><ul>{metadata.references.map((r, i) => <li key={i}>{r}</li>)}</ul></details>}
    </div>
  );
});
