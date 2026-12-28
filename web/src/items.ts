// Turning transcript entries (Claude Code and Codex, same TranscriptEntry shape) into conversation view items.
// Pure functions without React (tests: web/test/items.test.ts, node --test).
import type { Entry, Block } from './types';
import { unescape } from './crossSession.ts';

type ToolResultB = Extract<Block, { kind: 'tool_result' }>;
export type Item =
  | { kind: 'user'; key: string; line: number; text: string; images: { n: number; mediaType: string | null }[]; uploads?: string[]; time: string | null; queued?: boolean; withdrawn?: boolean }
  | { kind: 'assistant'; key: string; messageId: string; model: string | null; time: string | null; parts: { b: Block; line: number; time?: string | null }[] }
  | { kind: 'note'; key: string; text: string; style: 'cmd' | 'pre' | 'plain' | 'error' | 'system' | 'tech'; label?: string; shell?: { output: string | null }; time?: string | null }
  | { kind: 'divider'; key: string; text: string }
  | { kind: 'summary'; key: string; text: string }
  /** Codex: a subagent thread was spawned (link to the thread when its id is known) */
  | { kind: 'subagent'; key: string; text: string; threadId: string | null; path: string | null };

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const tag = (s: string, t: string) => { const m = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(s); return m ? m[1] : null; };

/** Technical entries (session metadata, plugin ledgers, cost snapshots) - shown only with the "show technical" toggle. */
/** agy's system step without the wrapper it adds for the model. */
export const agySystemText = (t: string) => t.replace(/^\s*The following is a <SYSTEM_MESSAGE>[^.]*\.[^.]*\.\s*/, '').replace(/<\/?SYSTEM_MESSAGE>/g, '').trim();

export const TECH_TYPES = new Set(['custom-title', 'agent-name', 'mode', 'last-prompt', 'permission-mode', 'frame-link', 'artifact-autoreact-ledger', 'artifact-comment-monitor', 'cost-state', 'tag', 'pr-link', 'worktree-state']);

/**
 * A "user" message made entirely of harness XML (<task-notification>, <system-notification> etc.) - not typed by the
 * user but a Claude Code notification (e.g. a background task finished). Returns a short note or null.
 */
export function harnessNotice(raw: string): { label: string; text: string } | null {
  let t = raw.trim().replace(/^Another Claude session sent a message:\s*\n/, '');
  // 0.29.4: the agent cuts a long entry ("… [+3884 chars]"), so a long report loses its closing tag
  const CLIP = /…\s*\[\+\d+ chars\]$/;
  const clipped = CLIP.test(t);
  if (clipped) t = t.replace(CLIP, '').trimEnd();
  // 0.29.3: the opening tag may carry attributes (<agent-message from="…">)
  const m = (clipped ? /^<([a-z][a-z0-9-]*)(?:\s[^>]*)?>([\s\S]*?)(?:<\/\1>)?$/ : /^<([a-z][a-z0-9-]*)(?:\s[^>]*)?>([\s\S]*)<\/\1>$/).exec(t);
  if (!m || ['command-name', 'local-command-stdout', 'local-command-stderr', 'bash-input', 'bash-stdout', 'bash-stderr', 'local-command-caveat'].includes(m[1])) return null;
  const inner = m[2];
  if (m[1] === 'agent-message') return agentMessageNotice(inner);
  const pick = (k: string) => { const x = new RegExp(`<${k}>([\\s\\S]*?)</${k}>`).exec(inner); return x ? x[1].trim() : null; };
  const summary = pick('summary') || pick('description') || pick('message') || pick('status');
  const status = pick('status');
  const LABEL: Record<string, string> = { 'task-notification': 'background task', 'system-notification': 'system notification', 'user-prompt-submit-hook': 'hook' };
  // 0.23.36: Claude Code escapes & < > in the tags; decoded before the cut, so no entity is cut in half
  const text = unescape(summary || inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 240);
  return { label: LABEL[m[1]] || m[1], text: status && summary && status !== summary ? `${text} (${status})` : text };
}

/**
 * 0.29.3: the report of a subagent the session started (Claude Code's "[Subagent hand-back]" frame) or a message from
 * another agent of the session, as Claude Code queues it while the session works: an <agent-message from="…"> prompt.
 * The panel showed it as a message from the user; now it is a quiet line with the first line of the report.
 */
function agentMessageNotice(inner: string): { label: string; text: string } {
  // 0.29.5: Claude Code may put notices before the frame (<artifact-content-authored-by-others/>)
  inner = inner.replace(/^(\s*<[a-z][a-z0-9-]*(?:\s[^>]*)?\/>)+/, '');
  // the frame may follow a notice paragraph ("This agent read Artifact content…")
  const handback = /\[Subagent hand-back\]/.test(inner);
  const at = inner.indexOf('The report follows:');
  const body = handback && at >= 0 ? inner.slice(at + 'The report follows:'.length) : inner.replace(/^\s*\[[^\]\n]{1,40}\]\s*/, '');
  const line = body.split('\n').map(l => l.trim().replace(/^[-*#>\s]+/, '').replace(/\*\*/g, '')).find(Boolean) || '';
  return { label: handback ? 'subagent report' : 'agent message', text: line.replace(/\s+/g, ' ').slice(0, 240) };
}

/** Codex technical lines (thread metadata, turn context, turn start/end, token counts) - shown with "show technical". */
const CODEX_TECH = /^(session_meta|turn_context|event_msg|response_item)/;

/** "Subagent started: /root/explorer" (kind from the Codex item: spawned / started / other). */
export function subagentText(sa: { path: string | null; threadId: string | null; kind: string | null } | null | undefined, fallback?: string | null): string {
  const who = sa?.path || sa?.threadId || '';
  if (!sa) return fallback || 'Subagent';
  const k = sa.kind || '';
  const verb = !k || /spawn|start|creat/i.test(k) ? 'started' : k;
  return `Subagent ${verb}${who ? `: ${who}` : ''}`;
}

/**
 * 0.15.7: a /model or /effort result (typed by hand or by Longhall applying a pick from the panel) becomes one quiet
 * line - "effort → high (this session only)" - instead of the command chip plus Claude Code's long description.
 */
export function settingChange(out: string): string | null {
  const t = out.replace(ANSI, '').trim();
  let m = /^Set effort level to (\w+)( \(this session only\))?/.exec(t);
  if (m) return `effort → ${m[1]}${m[2] ? ' (this session only)' : ''}`;
  m = /^Set model to `?([^`\n]+?)`?( for this session only)?\s*$/.exec(t);
  if (m) return `model → ${m[1]}${m[2] ? ' (this session only)' : ''}`;
  m = /^Kept model as `?([^`\n]+?)`?\s*$/.exec(t);
  if (m) return `model unchanged (${m[1]})`;
  return null;
}

/** Pushes a quiet setting line, replacing the /model or /effort chip right before it. */
function pushSetting(items: Item[], key: string, text: string) {
  const prev = items[items.length - 1];
  if (prev && prev.kind === 'note' && prev.style === 'cmd' && /^\/(model|effort)\b/.test(prev.text)) items.pop();
  items.push({ kind: 'note', key, text, style: 'plain' });
}

const isPrompt = (e: Entry) => e.type === 'user' && !e.isMeta && !e.isSidechain && !(e.blocks.length && e.blocks.every(b => b.kind === 'tool_result'));

/**
 * 0.18.1: prompts Claude never answered because the turn was interrupted right away - Claude Code puts such a prompt
 * back into the input box and the panel showed it as a normal sent message (16.11.2026). Two shapes in the
 * transcript: the next prompt takes its place (same parentUuid, nothing hangs off the first one), or the next prompt
 * hangs off the first one's attachments with no assistant entry between them. Returns their transcript lines.
 */
export function withdrawnPrompts(entries: Entry[]): Set<number> {
  const ix = new PromptIndex();
  ix.sync(entries);
  return ix.withdrawn();
}

/**
 * 0.26.23: what withdrawnPrompts needs, kept up to date as entries are appended (a long conversation built these maps
 * from every entry on every new one). `sync` adds the entries past the ones it has; they must be the same in front.
 */
export class PromptIndex {
  n = 0;
  private byUuid = new Map<string, Entry>();
  private children = new Set<string>();
  private later = new Map<string, number>(); // parentUuid -> line of the last prompt with that parent
  private prompts: Entry[] = [];
  sync(entries: Entry[]) {
    for (; this.n < entries.length; this.n++) {
      const e = entries[this.n];
      if (e.uuid) this.byUuid.set(e.uuid, e);
      if (e.parentUuid) this.children.add(e.parentUuid);
      if (isPrompt(e)) { this.prompts.push(e); if (e.parentUuid) this.later.set(e.parentUuid, e.line); }
    }
  }
  withdrawn(): Set<number> {
    const out = new Set<number>();
    const { byUuid, children, later } = this;
    for (const e of this.prompts) {
      // a sibling that came later
      if (e.uuid && e.parentUuid && !children.has(e.uuid)) { const last = later.get(e.parentUuid); if (last !== undefined && last > e.line) out.add(e.line); }
      // up the chain from this prompt through entries that are not an answer (attachments, system lines, meta) - the
      // first user entry reached without an assistant entry on the way was not answered (a command, an "interrupted"
      // marker or a summary reached this way is never a bubble, so marking it changes nothing)
      let p = e.parentUuid ? byUuid.get(e.parentUuid) : undefined;
      for (let i = 0; p && i < 200; i++) {
        if (p.type === 'assistant' || p.isSidechain) break;
        if (isPrompt(p)) { out.add(p.line); break; }
        p = p.parentUuid ? byUuid.get(p.parentUuid) : undefined;
      }
    }
    return out;
  }
}

/** opts.withdrawn: withdrawnPrompts of the whole conversation, when `entries` is only its end (0.26.23, convBuild.ts) */
export function buildItems(entries: Entry[], opts: { showTech?: boolean; withdrawn?: Set<number> } = {}): { items: Item[]; results: Map<string, { b: ToolResultB; line: number }> } {
  const results = new Map<string, { b: ToolResultB; line: number }>();
  // tool results from entries of any type: Claude Code puts them into user entries, a Codex app-server item carries
  // its call and its result in one assistant entry
  for (const e of entries) for (const b of e.blocks) if (b.kind === 'tool_result') results.set(b.toolUseId, { b, line: e.line });
  const items: Item[] = [];
  const byMsg = new Map<string, Extract<Item, { kind: 'assistant' }>>();
  const withdrawn = opts.withdrawn ?? withdrawnPrompts(entries);
  for (const e of entries) {
    if (e.isSidechain) continue;
    if (e.type === 'assistant') {
      if (e.model === '<synthetic>') {
        const t = e.blocks.map(b => (b.kind === 'text' ? b.text : '')).join(' ').trim();
        if (t) items.push({ kind: 'note', key: `n${e.line}`, text: t, style: 'error' });
        continue;
      }
      const id = e.messageId || `l${e.line}`;
      let it = byMsg.get(id);
      if (!it) { it = { kind: 'assistant', key: `a${id}`, messageId: id, model: e.model ?? null, time: e.timestamp, parts: [] }; byMsg.set(id, it); items.push(it); }
      for (const b of e.blocks) {
        // a result inside an assistant entry (Codex) is shown with its call, never as a part (it would split tool groups)
        if (b.kind === 'tool_result') continue;
        if (b.kind === 'text' && !b.text.trim()) continue;
        // empty thinking blocks (2.1.31x writes most of them without content) - no "Thinking" toggle
        if (b.kind === 'thinking' && !(b.text || '').trim()) continue;
        if (b.kind === 'tool_use' && it.parts.some(p => p.b.kind === 'tool_use' && p.b.id === b.id)) continue;
        if (b.kind === 'async_question' && it.parts.some(p => p.b.kind === 'async_question' && p.b.id === b.id)) continue;
        if ((b.kind === 'text' || b.kind === 'thinking') && it.parts.some(p => p.b.kind === b.kind && (p.b as any).text === b.text)) continue;
        it.parts.push(b.kind === 'tool_use' ? { b, line: e.line, time: e.timestamp ?? null } : { b, line: e.line });
      }
      continue;
    }
    if (e.type === 'user') {
      if (e.isMeta) continue;
      if (e.blocks.length && e.blocks.every(b => b.kind === 'tool_result')) continue;
      const raw = e.blocks.map(b => (b.kind === 'text' ? b.text : '')).join('\n');
      const images = e.blocks.filter((b): b is Extract<Block, { kind: 'image' }> => b.kind === 'image').map(b => ({ n: b.n ?? 0, mediaType: b.mediaType }));
      const cmd = tag(raw, 'command-name');
      if (cmd) { const args = tag(raw, 'command-args'); items.push({ kind: 'note', key: `n${e.line}`, text: `${cmd.startsWith('/') ? '' : '/'}${cmd}${args ? ' ' + args.trim() : ''}`, style: 'cmd' }); continue; }
      const out = tag(raw, 'local-command-stdout') ?? tag(raw, 'local-command-stderr');
      if (out !== null) { const sc = settingChange(out); if (sc) { pushSetting(items, `n${e.line}`, sc); continue; } const t = out.replace(ANSI, '').trim(); if (t) items.push({ kind: 'note', key: `n${e.line}`, text: t, style: 'pre' }); continue; }
      if (/^\s*<local-command-caveat>/.test(raw)) continue;
      const bin = tag(raw, 'bash-input');
      // 0.18.28: a "!" command and its output are one block (shell.output: null until the output is in the transcript)
      if (bin !== null) { items.push({ kind: 'note', key: `n${e.line}`, text: `! ${bin.trim()}`, style: 'cmd', shell: { output: null }, time: e.timestamp }); continue; }
      const bout = tag(raw, 'bash-stdout') ?? tag(raw, 'bash-stderr');
      if (bout !== null) { const t = [tag(raw, 'bash-stdout'), tag(raw, 'bash-stderr')].filter(Boolean).join('\n').replace(ANSI, '').replace(/\r\n?/g, '\n').trim(); const prev = items[items.length - 1]; if (prev?.kind === 'note' && prev.shell?.output === null) { prev.shell = { output: t }; continue; } if (t) items.push({ kind: 'note', key: `n${e.line}`, text: t, style: 'pre' }); continue; }
      const text = stripPasted(raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')).trim();
      const hn = harnessNotice(text);
      if (hn) { items.push({ kind: 'note', key: `n${e.line}`, text: hn.text, label: hn.label, style: 'system' }); continue; }
      if (/^\[Request interrupted by user/.test(text)) { items.push({ kind: 'note', key: `n${e.line}`, text: 'Interrupted', style: 'plain' }); continue; }
      if (!text && !images.length) continue;
      // the compaction summary: by the flag (0.17.4), or by its opening sentence - Claude Code 2.1.33x puts notices before it
      // (<artifact-content-authored-by-others/> …), and the panel showed the whole summary as a message from the user (16.11)
      const sumAt = text.search(SUMMARY_START), notices = sumAt > 0 && text.startsWith('<');
      if (e.isCompactSummary || sumAt === 0 || notices) { items.push({ kind: 'summary', key: `s${e.line}`, text: sumAt > 0 ? text.slice(sumAt) : text }); continue; }
      const up = splitUploads(text);
      items.push({ kind: 'user', key: `u${e.line}`, line: e.line, text: up.text, images, ...(up.uploads.length ? { uploads: up.uploads } : {}), ...(withdrawn.has(e.line) ? { withdrawn: true } : {}), time: e.timestamp });
      continue;
    }
    if (e.type === 'system') {
      // Claude Code 2.1.31x writes a local command's output as a system entry (subtype local_command) with the same
      // <local-command-stdout> tags as the older user entries: the text in a "pre" note, nothing when it is empty
      if (e.subtype === 'local_command') {
        const raw = e.text || '';
        const out = tag(raw, 'local-command-stdout') ?? tag(raw, 'local-command-stderr');
        const t = (out ?? (/^\s*<command-name>/.test(raw) ? '' : raw)).replace(ANSI, '').trim();
        const sc = t ? settingChange(t) : null;
        if (sc) pushSetting(items, `n${e.line}`, sc);
        else if (t) items.push({ kind: 'note', key: `n${e.line}`, text: t, style: 'pre' });
        continue;
      }
      if (e.subtype === 'compact_boundary') items.push({ kind: 'divider', key: `d${e.line}`, text: 'Conversation compacted' });
      else if (e.subtype === 'turn_aborted') { const t = (e.text || '').trim(); items.push({ kind: 'note', key: `n${e.line}`, text: !t || /^turn interrupted$/i.test(t) ? 'Interrupted' : t, style: 'plain' }); }
      else if (e.subtype === 'agent_message') items.push({ kind: 'note', key: `n${e.line}`, text: (e.text || 'Message between agents').trim(), label: 'agents', style: 'system' });
      else if (e.subtype === 'subagent') items.push({ kind: 'subagent', key: `sa${e.line}`, text: subagentText(e.subagent, e.text), threadId: e.subagent?.threadId ?? null, path: e.subagent?.path ?? null });
      else if (e.subtype === 'turn_duration' || e.subtype === 'stop_hook_summary') continue;
      // 0.18.31: what agy tells its model (reminders, finished background tasks, a role): not part of the conversation
      else if (e.subtype === 'system_message') { if (opts.showTech && e.text?.trim()) items.push({ kind: 'note', key: `n${e.line}`, text: agySystemText(e.text), style: 'tech' }); continue; }
      else if (e.text && e.text.trim()) items.push({ kind: 'note', key: `n${e.line}`, text: e.text.replace(ANSI, '').trim(), style: e.subtype === 'api_error' ? 'error' : 'plain' });
      continue;
    }
    if (e.type === 'attachment' && e.subtype === 'queued_command' && (e.text || e.blocks?.some(b => b.kind === 'image'))) {
      const hn = harnessNotice(e.text || '');
      if (hn) { items.push({ kind: 'note', key: `q${e.line}`, text: hn.text, label: hn.label, style: 'system' }); continue; }
      const qup = splitUploads(stripPasted(e.text || '').trim());
      items.push({ kind: 'user', key: `q${e.line}`, line: e.line, text: qup.text, ...(qup.uploads.length ? { uploads: qup.uploads } : {}), images: (e.blocks || []).filter((b): b is Extract<Block, { kind: 'image' }> => b.kind === 'image').map(b => ({ n: b.n ?? 0, mediaType: b.mediaType })), time: e.timestamp, queued: true });
      continue;
    }
    if (e.rawType && TECH_TYPES.has(e.rawType)) {
      if (opts.showTech) items.push({ kind: 'note', key: `t${e.line}`, text: `${e.rawType}${e.text ? `: ${String(e.text).slice(0, 160)}` : ''}`, style: 'tech' });
      continue;
    }
    if (e.rawType && CODEX_TECH.test(e.rawType)) {
      if (opts.showTech && e.text) items.push({ kind: 'note', key: `t${e.line}`, text: `${e.rawType}: ${String(e.text).slice(0, 160)}`, style: 'tech' });
      continue;
    }
    if (e.rawType === 'parse-error') items.push({ kind: 'note', key: `n${e.line}`, text: `unreadable line ${e.line}: ${e.text}`, style: 'error' });
  }
  return { items, results };
}

const SUMMARY_START = /^This session is being continued from a previous conversation/m;

/** Claude Code wraps a long paste (or dictation) in <pasted_content id="…"> tags; the terminal hides them, so does the panel. */
export function stripPasted(t: string): string {
  return t.replace(/<pasted_content\b[^>]*>\n?/g, '').replace(/\n?<\/pasted_content\b[^>]*>/g, '');
}

/**
 * Images pasted in the panel reach Claude as a path on its own line (<stateDir>/uploads/<name>, see sessionsUpload in
 * the agent). The panel shows them as thumbnails instead of the path (0.14.3): the lines go away, the names come back.
 */
const UPLOAD_LINE = /^[ \t]*(?:\/|[A-Za-z]:\\)\S*[\/\\]longhall[\/\\]uploads[\/\\]([0-9TZ-]+-[0-9A-Za-z]{1,8}-[0-9a-f]{6}\.(?:png|jpg|gif|webp))[ \t]*$/gm;
export function splitUploads(t: string): { text: string; uploads: string[] } {
  const uploads: string[] = [];
  const text = t.replace(UPLOAD_LINE, (_m, name: string) => { uploads.push(name); return ''; });
  // 0.26.9 sends an image without text as "Attached image:" and the path: the thumbnail says it, the words go
  return uploads.length ? { text: text.replace(/\n{3,}/g, '\n\n').trim().replace(/^Attached images?:$/, ''), uploads } : { text: t, uploads };
}
