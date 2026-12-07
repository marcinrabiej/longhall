import { limitStopKind } from '../limitstop.mjs';
import { costBucket, type CostUsage } from '../costUsage.mjs';
// Codex rollouts (~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<threadId>.jsonl): normalization into Longhall's
// conversation model (TranscriptEntry, the same shape as Claude Code transcripts), thread metadata from the first
// line (session_meta), the last turn state, token usage (event_msg token_count) and rate-limit readings.
//
// A rollout line is {timestamp, type, payload}. What is shown:
// - response_item message (user / assistant; developer and harness context are technical), reasoning summaries,
//   tool calls (function_call, custom_tool_call, local_shell_call, web_search_call) with their outputs;
// - event_msg item_completed for the app-server items that describe what a tool call did (CommandExecution,
//   FileChange, McpToolCall, ImageView, SubAgentActivity, CollabAgentToolCall, Plan); user / agent messages, reasoning
//   and compaction items duplicate response items and are technical;
// - compacted (compaction marker), event_msg turn_aborted (interruption).
// Everything else (session_meta, turn_context, token_count, world_state, ...) is technical or noise.
import { getIndex } from '../transcript.mjs';
import type { Block, TranscriptEntry } from '../transcript.mjs';
import { openSync, readSync, closeSync, statSync } from 'node:fs';

export const TOOL_OUTPUT_MAX = 4000;
const clip = (s: string, max = TOOL_OUTPUT_MAX) => (s.length > max ? s.slice(0, max) + `… [+${s.length - max} chars]` : s);

/** Raw types skipped by default (large blobs without conversation content). */
export const CODEX_NOISE = new Set(['world_state', 'token_usage_record', 'response_item:additional_tools', 'response_item:configuration_update', 'event_msg:thread_settings_applied', 'inter_agent_communication_metadata', 'retained_context', 'response_item:reasoning:empty', 'event_msg:item_completed:noise', 'event_msg:agent_message_delta', 'event_msg:agent_reasoning_delta']);
/** Raw types shown only with "show technical". */
export const CODEX_TECH = new Set(['session_meta', 'turn_context', 'event_msg:token_count', 'event_msg:task_started', 'event_msg:task_complete', 'response_item:message:developer', 'event_msg:item_completed:dup', 'event_msg']);

export interface ThreadMeta {
  id: string;
  sessionId: string | null;
  cwd: string | null;
  originator: string | null;
  cliVersion: string | null;
  source: string | null;
  threadSource: string | null;
  parentThreadId: string | null;
  agentNickname: string | null;
  agentPath: string | null;
  modelProvider: string | null;
  createdAt: string | null;
  git: { branch: string | null; commit: string | null } | null;
}

/** Thread metadata from a session_meta payload (base_instructions and other large fields are never kept). */
export function threadMeta(p: any, fallbackId?: string): ThreadMeta {
  const sub = p?.source && typeof p.source === 'object' ? p.source.subagent?.thread_spawn || null : null;
  return {
    id: String(p?.id || fallbackId || ''),
    sessionId: p?.session_id ?? null,
    cwd: typeof p?.cwd === 'string' ? p.cwd : null,
    originator: p?.originator ?? null,
    cliVersion: p?.cli_version ?? null,
    source: typeof p?.source === 'string' ? p.source : sub ? 'subagent' : null,
    threadSource: p?.thread_source ?? null,
    parentThreadId: p?.parent_thread_id ?? sub?.parent_thread_id ?? null,
    agentNickname: p?.agent_nickname ?? sub?.agent_nickname ?? null,
    agentPath: p?.agent_path ?? sub?.agent_path ?? null,
    modelProvider: p?.model_provider ?? null,
    createdAt: p?.timestamp ?? null,
    git: p?.git ? { branch: p.git.branch ?? null, commit: p.git.commit_hash ?? null } : null,
  };
}

/** Reads the first line of a rollout (session_meta) without reading the whole file. */
export function readMeta(path: string): ThreadMeta | null {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return null; }
  try {
    // session_meta carries base_instructions (tens of KB); read up to 1 MB to find the end of the first line
    const buf = Buffer.allocUnsafe(1 << 20);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const end = buf.subarray(0, n).indexOf(0x0a);
    const line = buf.toString('utf8', 0, end >= 0 ? end : n);
    const d = JSON.parse(line);
    if (d?.type !== 'session_meta') return null;
    return threadMeta(d.payload, idFromPath(path) || undefined);
  } catch { return null; } finally { closeSync(fd); }
}

export const idFromPath = (p: string): string | null => /rollout-[^/]*?-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(p)?.[1] ?? null;

const textOf = (content: any): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content);
  return content.map((c: any) => {
    if (!c || typeof c !== 'object') return String(c);
    if (typeof c.text === 'string') return c.text;
    if (c.type === 'input_image' || c.type === 'image' || c.type === 'localImage') return '[image]';
    if (c.type === 'encrypted_content') return '[encrypted]';
    return `[${c.type}]`;
  }).join('\n');
};

const parseJson = (s: any) => { if (typeof s !== 'string') return s ?? {}; try { return JSON.parse(s); } catch { return { arguments: s }; } };

/** A user message made of harness context (AGENTS.md, environment context, ...) rather than typed by the user. */
function isContextMessage(p: any): boolean {
  const kinds: string[] = p?.internal_chat_message_metadata_passthrough?.content_item_kinds || [];
  if (kinds.length && !kinds.includes('user.text') && !kinds.includes('user.image')) return true;
  const t = textOf(p?.content).trimStart();
  return /^(# AGENTS\.md instructions|<environment_context>|<user_instructions>|<INSTRUCTIONS>|<turn_aborted>|<user_shell_command>)/.test(t);
}

function desktopFormAnswers(text: string): { id: string; index: number; question: string; answer: string }[] {
  const match = /^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/.exec(text.trim());
  if (!match) return [];
  try {
    const rows = JSON.parse(match[1]);
    return rows.flatMap((row: any) => {
      const [tool, id, index] = JSON.parse(row.questionItemId);
      return tool === 'request_user_input_async' && typeof id === 'string' && Number.isInteger(index) && index >= 0 && typeof row.question === 'string' && typeof row.answer === 'string'
        ? [{ id, index, question: row.question, answer: row.answer }] : [];
    });
  } catch { return []; }
}

// Releases through 0.23.16 sometimes delivered a panel form answer as the first
// plain message in a batch of FYIs. Preserve the envelope and FYIs as text,
// but give the actual answer its own block, just like a standalone user reply.
function userMessageBlocks(text: string): Block[] {
  const replies = desktopFormAnswers(text);
  if (replies.length) return replies.map(r => ({ kind: 'text', text: `${r.question}\nAnswer: ${r.answer}` }));
  const header = /^\[Longhall: (\d+) messages from other sessions, collected by the hub and delivered together - handle them in this one turn; (\d+) marked fyi need no action\]\n\n--- 1\/\1 \(message\) ---\n/.exec(text);
  if (header && Number(header[1]) === Number(header[2]) + 1) {
    const body = text.slice(header[0].length);
    const boundary = body.indexOf(`\n\n--- 2/${header[1]} (fyi) ---\n`);
    if (body.startsWith('Answer to Codex question ') && boundary > 0) {
      return [header[0].trimEnd(), body.slice(0, boundary), body.slice(boundary).trimStart()].map(value => ({ kind: 'text', text: value }));
    }
  }
  return text ? [{ kind: 'text', text }] : [];
}

const isImage = (part: any) => ['input_image', 'image', 'localImage'].includes(part?.type);
const imageUrl = (part: any): string => typeof part.image_url === 'string' ? part.image_url : typeof part.image_url?.url === 'string' ? part.image_url.url : '';
const inlineType = /^data:(image\/(?:png|jpeg|gif|webp));base64,/i;

function codexUserBlocks(content: any): Block[] {
  if (!Array.isArray(content) || !content.some(isImage)) return userMessageBlocks(textOf(content));
  const texts = [], images: Block[] = [];
  for (let i = 0; i < content.length; i++) {
    const part = content[i];
    if (isImage(part)) {
      images.push({ kind: 'image', n: images.length, mediaType: inlineType.exec(imageUrl(part))?.[1].toLowerCase() ?? null });
      continue;
    }
    // Only strip a wrapper that actually encloses a native image block.
    if (/^<image(?:\s[^>\n]*)?>$/.test(part?.text?.trim()) && isImage(content[i + 1]) && content[i + 2]?.text?.trim() === '</image>') continue;
    if (part?.text?.trim() === '</image>' && isImage(content[i - 1]) && /^<image(?:\s[^>\n]*)?>$/.test(content[i - 2]?.text?.trim())) continue;
    texts.push(part);
  }
  return [...userMessageBlocks(textOf(texts)), ...images];
}

/** Read the embedded image from the same user message the panel rendered. Never open a path supplied in message text. */
export function readCodexImage(path: string, line: number, n: number, readLocal?: (path: string) => { mediaType: string; data: string } | null) {
  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(n) || n < 0) return null;
  const index = getIndex(path);
  if (line > index.count) return null;
  let raw;
  try { raw = JSON.parse(index.readRaw(line, line)[0]); } catch { return null; }
  const msg = raw?.payload;
  if (raw?.type !== 'response_item' || msg?.type !== 'message' || msg.role !== 'user' || !Array.isArray(msg.content)) return null;
  const part = msg.content.filter(isImage)[n];
  if (!part) return null;
  if (part.type === 'localImage' && typeof part.path === 'string') return readLocal?.(part.path) ?? null;
  const url = imageUrl(part);
  const header = inlineType.exec(url);
  if (!header || url.length === header[0].length) return null;
  return { mediaType: header[1].toLowerCase(), data: url.slice(header[0].length) };
}

/** Per-file parse context: the model in effect (from turn_context) and whether the file has app-server items. */
export interface ParseCtx { model: string | null; usesItems: boolean }

function cmdText(c: any): string {
  if (Array.isArray(c)) {
    // ["/bin/zsh", "-lc", "<script>"] -> the script
    if (c.length >= 3 && /(^|\/)(ba|z|da|fi)?sh$/.test(String(c[0])) && /^-l?c$/.test(String(c[1]))) return String(c[c.length - 1]);
    return c.map(String).join(' ');
  }
  const s = String(c ?? '');
  const m = /^\/bin\/(?:ba|z)?sh -lc "([\s\S]*)"$/.exec(s);
  return m ? m[1].replace(/\\"/g, '"') : s;
}

const pathOf = (p: any) => (typeof p === 'string' ? p.replace(/^file:\/\//, '') : null);

/**
 * Normalizes one parsed rollout line. Tool results are put into `user` entries (as Claude Code does), so the panel
 * pairs them with their tool_use by id; an app-server item carries both its call and its result in one entry.
 */
export function normalizeCodex(raw: any, line: number, ctx: ParseCtx = { model: null, usesItems: false }): TranscriptEntry {
  const t = typeof raw?.type === 'string' ? raw.type : null;
  const p = raw?.payload || {};
  const pt = typeof p.type === 'string' ? p.type : null;
  const e: TranscriptEntry = { line, uuid: null, parentUuid: null, type: 'other', rawType: t, timestamp: raw?.timestamp ?? null, isSidechain: false, blocks: [] };
  const sys = (subtype: string, text: string) => { e.type = 'system'; e.subtype = subtype; e.text = text; return e; };
  const assistant = (blocks: Block[], id?: string | null) => { e.type = 'assistant'; e.blocks = blocks; e.messageId = id || `l${line}`; e.model = ctx.model; return e; };
  const toolResult = (callId: string, content: string, isError = false) => { e.type = 'user'; e.blocks = [{ kind: 'tool_result', toolUseId: callId, content: clip(content), isError }]; return e; };

  if (t === 'session_meta') {
    const m = threadMeta(p);
    e.rawType = 'session_meta';
    e.text = `${m.originator || 'codex'} ${m.cliVersion || ''} in ${m.cwd || '?'}${m.parentThreadId ? ` (subagent ${m.agentPath || m.agentNickname || ''} of ${m.parentThreadId})` : ''}`.trim();
    return e;
  }
  if (t === 'turn_context') {
    if (typeof p.model === 'string') ctx.model = p.model;
    e.rawType = 'turn_context';
    e.text = `model ${p.model ?? '?'}, effort ${p.effort ?? p.collaboration_mode?.settings?.reasoning_effort ?? '?'}, approval ${typeof p.approval_policy === 'string' ? p.approval_policy : JSON.stringify(p.approval_policy)}, sandbox ${p.sandbox_policy?.type ?? p.sandbox_policy ?? '?'}`;
    return e;
  }
  if (t === 'compacted') {
    e.rawType = 'compacted';
    sys('compact_boundary', 'Conversation compacted');
    e.compact = { trigger: null, preTokens: null, postTokens: null };
    return e;
  }
  if (t === 'event_msg') {
    e.rawType = `event_msg:${pt}`;
    switch (pt) {
      case 'turn_aborted': return sys('turn_aborted', `Turn ${p.reason === 'interrupted' ? 'interrupted' : `aborted (${p.reason ?? 'unknown reason'})`}`);
      case 'task_started': e.text = `turn started${p.collaboration_mode_kind ? ` (${p.collaboration_mode_kind} mode)` : ''}`; return e;
      case 'task_complete': e.text = `turn complete${typeof p.duration_ms === 'number' ? ` in ${Math.round(p.duration_ms / 1000)} s` : ''}`; return e;
      case 'token_count': {
        const u = p.info?.total_token_usage;
        if (u) e.usage = { total: p.info.total_token_usage, last: p.info.last_token_usage ?? null, contextWindow: p.info.model_context_window ?? null };
        e.text = u ? `tokens: ${u.total_tokens ?? '?'} total in the thread` : 'token count';
        return e;
      }
      case 'item_completed': return normalizeItem(p.item || {}, e, ctx);
      case 'error': return sys('api_error', String(p.message || 'error'));
    }
    if (!pt || !CODEX_NOISE.has(`event_msg:${pt}`)) e.rawType = 'event_msg';
    return e;
  }
  if (t === 'response_item') {
    e.rawType = `response_item:${pt}`;
    switch (pt) {
      case 'message': {
        const text = textOf(p.content);
        if (p.role === 'assistant') { const b: Block[] = text.trim() ? [{ kind: 'text', text }] : []; return assistant(b, p.id); }
        if (p.role === 'developer' || p.role === 'system') { e.rawType = 'response_item:message:developer'; e.text = clip(text, 300); return e; }
        e.type = 'user';
        e.blocks = p.role === 'user' ? codexUserBlocks(p.content) : text ? [{ kind: 'text', text }] : [];
        if (isContextMessage(p)) e.isMeta = true;
        return e;
      }
      case 'reasoning': {
        const summary = (Array.isArray(p.summary) ? p.summary : []).map((s: any) => s?.text || '').filter(Boolean).join('\n\n');
        const content = (Array.isArray(p.content) ? p.content : []).map((s: any) => s?.text || '').filter(Boolean).join('\n\n');
        const text = summary || content;
        if (!text) { e.rawType = 'response_item:reasoning:empty'; return e; }
        return assistant([{ kind: 'thinking', text }], p.id);
      }
      case 'function_call': {
        const name = String(p.name || 'function');
        const args = parseJson(p.arguments);
        // with app-server items in the file, shell / patch / MCP calls are shown from the items (they carry the output)
        if (ctx.usesItems && /^(exec_command|shell|shell_command|container\.exec|apply_patch|view_image|write_stdin)$/.test(name)) { e.rawType = 'event_msg:item_completed:dup'; e.text = `${name} call`; return e; }
        if (name === 'exec_command' || name === 'shell' || name === 'shell_command') return assistant([{ kind: 'tool_use', id: String(p.call_id || p.id || line), name: 'Bash', input: { command: cmdText(args.cmd ?? args.command), workdir: args.workdir } }], p.id);
        return assistant([{ kind: 'tool_use', id: String(p.call_id || p.id || line), name: p.namespace ? `${p.namespace}.${name}` : name, input: args }], p.id);
      }
      case 'custom_tool_call': {
        const name = String(p.name || 'tool');
        const input = name === 'exec' ? { code: String(p.input ?? '') } : { input: p.input };
        return assistant([{ kind: 'tool_use', id: String(p.call_id || p.id || line), name, input }], p.id);
      }
      case 'local_shell_call': return assistant([{ kind: 'tool_use', id: String(p.call_id || p.id || line), name: 'Bash', input: { command: cmdText(p.action?.command) } }], p.id);
      case 'web_search_call': return assistant([{ kind: 'tool_use', id: String(p.call_id || p.id || line), name: 'WebSearch', input: { query: p.action?.query ?? p.query ?? '' } }], p.id);
      case 'function_call_output': case 'custom_tool_call_output': case 'local_shell_call_output': {
        const out = p.output;
        let text: string;
        let isError = false;
        if (typeof out === 'string') { const j = parseJson(out); text = typeof j?.output === 'string' ? j.output : out; if (j?.metadata?.exit_code) isError = j.metadata.exit_code !== 0; }
        else if (out && typeof out === 'object' && !Array.isArray(out)) { text = typeof out.content === 'string' ? out.content : textOf(out.content ?? out); isError = out.success === false; }
        else text = textOf(out);
        return toolResult(String(p.call_id || ''), text, isError);
      }
      case 'agent_message': {
        e.rawType = 'response_item:agent_message';
        return sys('agent_message', `Message from ${p.author || '?'} to ${p.recipient || '?'}`);
      }
    }
    if (pt && CODEX_NOISE.has(`response_item:${pt}`)) return e;
    e.rawType = 'event_msg';
    e.text = `response item ${pt}`;
    return e;
  }
  if (t && CODEX_NOISE.has(t)) return e;
  e.rawType = 'event_msg';
  e.text = t || 'unknown line';
  return e;
}

/** event_msg item_completed: app-server items. */
function normalizeItem(it: any, e: TranscriptEntry, ctx: ParseCtx): TranscriptEntry {
  const id = String(it.id || `item${e.line}`);
  const both = (name: string, input: any, result: string | null, isError = false): TranscriptEntry => {
    e.type = 'assistant';
    e.messageId = `l${e.line}`;
    e.model = ctx.model;
    e.blocks = [{ kind: 'tool_use', id, name, input }];
    if (result !== null) e.blocks.push({ kind: 'tool_result', toolUseId: id, content: clip(result), isError });
    return e;
  };
  e.rawType = `event_msg:item_completed`;
  switch (it.type) {
    case 'CommandExecution': {
      const status = String(it.status || '');
      const out = typeof it.aggregated_output === 'string' ? it.aggregated_output : '';
      const exit = typeof it.exit_code === 'number' ? it.exit_code : null;
      const note = status === 'declined' ? '(declined)' : exit !== null && exit !== 0 ? `\n[exit code ${exit}]` : '';
      return both('Bash', { command: cmdText(it.command), workdir: pathOf(it.cwd) }, (out + note).trim(), status === 'declined' || status === 'failed' || (exit !== null && exit !== 0));
    }
    case 'FileChange': {
      const changes = it.changes && typeof it.changes === 'object' ? Object.entries<any>(it.changes).map(([path, c]) => ({ path, type: c?.type ?? null, content: typeof c?.content === 'string' ? clip(c.content, 2000) : undefined, diff: typeof c?.unified_diff === 'string' ? clip(c.unified_diff, 4000) : undefined })) : [];
      const st = String(it.status || '');
      return both('apply_patch', { changes }, [it.stdout, it.stderr].filter(Boolean).join('\n').trim() || (st === 'declined' ? '(declined)' : st), st === 'declined' || st === 'failed');
    }
    case 'McpToolCall': {
      const r = it.result;
      const text = r?.content ? textOf(r.content) : it.error ? String(it.error?.message || it.error) : '';
      return both(`mcp__${it.server || 'mcp'}__${it.tool || 'tool'}`, it.arguments ?? {}, text, !!it.error || it.status === 'failed');
    }
    case 'ImageView': return both('view_image', { path: pathOf(it.path) }, '');
    case 'CollabAgentToolCall': return both(`collab.${it.tool || 'call'}`, { receivers: it.receiver_thread_ids || [], agents: it.receiver_agents || [] }, it.status ? String(it.status) : '');
    case 'Extension': return both(`ext.${it.kind || 'extension'}`, Object.fromEntries(Object.entries(it).filter(([k]) => !['type', 'id', 'kind'].includes(k))), '');
    case 'WebSearch': return both('WebSearch', { query: it.query ?? it.action?.query ?? '' }, '');
    case 'SubAgentActivity': {
      e.type = 'system';
      e.subtype = 'subagent';
      e.text = `Subagent ${it.kind || 'activity'}: ${it.agent_path || it.agent_thread_id || ''}`.trim();
      (e as any).subagent = { threadId: it.agent_thread_id ?? null, path: it.agent_path ?? null, kind: it.kind ?? null };
      return e;
    }
    case 'Plan': {
      e.type = 'assistant';
      e.messageId = `l${e.line}`;
      e.model = ctx.model;
      e.blocks = typeof it.text === 'string' && it.text.trim() ? [{ kind: 'text', text: it.text }] : [];
      return e;
    }
    case 'AgentMessage': {
      // Async tool questions have no response_item message counterpart. The tool's
      // accepted:true only acknowledges publishing this item, not a human answer.
      if (it.delivery === 'async') {
        e.type = 'assistant';
        e.messageId = String(it.id || `l${e.line}`);
        e.model = ctx.model;
        const questions = Array.isArray(it.questions) ? it.questions.filter((q: any) => q && typeof q.title === 'string' && q.title.trim()).map((q: any) => ({ title: q.title, options: Array.isArray(q.options) ? q.options.filter((o: any) => typeof o === 'string') : [] })) : [];
        e.blocks = questions.length && typeof it.id === 'string' && it.id
          ? [{ kind: 'async_question', id: it.id, questions }]
          : [{ kind: 'text', text: textOf(it.content) }];
        return e;
      }
      e.rawType = 'event_msg:item_completed:dup';
      e.text = `${it.type} item`;
      return e;
    }
    case 'UserMessage': case 'Reasoning': case 'ContextCompaction':
      e.rawType = 'event_msg:item_completed:dup';
      e.text = `${it.type} item`;
      return e;
  }
  e.rawType = 'event_msg:item_completed:noise';
  return e;
}

// ---------- reading a rollout ----------

interface FileCtx { answeredParts: Map<string, Set<number>>; openQuestions: Map<string, Extract<Block, { kind: 'async_question' }>>; scanned: number; models: { line: number; model: string }[]; usesItems: boolean }
const ctxCache = new Map<string, FileCtx>();

/** Model checkpoints (turn_context) and app-server item presence of a rollout, computed incrementally. */
export function fileCtx(path: string): FileCtx {
  const ix = getIndex(path);
  let fc = ctxCache.get(path);
  if (!fc || ix.count < fc.scanned) { fc = { answeredParts: new Map(), openQuestions: new Map(), scanned: 0, models: [], usesItems: false }; ctxCache.set(path, fc); }
  if (ix.count > fc.scanned) {
    for (let from = fc.scanned + 1; from <= ix.count; from += 500) {
      const raws = ix.readRaw(from, Math.min(ix.count, from + 499));
      raws.forEach((r, i) => {
        // Use the same normalized blocks as the conversation. A tool receipt or end of turn
        // leaves the form open; only the user reply carrying its question ID resolves it.
        if (r.includes('<send_user_message_question_reply>')) {
          try {
            const raw = JSON.parse(r);
            if (raw.type === 'response_item' && raw.payload?.type === 'message' && raw.payload.role === 'user' && !isContextMessage(raw.payload)) {
              for (const reply of desktopFormAnswers(textOf(raw.payload.content))) {
                const form = fc!.openQuestions.get(reply.id);
                if (!form || form.questions[reply.index]?.title !== reply.question) continue;
                const done = fc!.answeredParts.get(reply.id) ?? new Set<number>();
                done.add(reply.index);
                if (done.size === form.questions.length) { fc!.openQuestions.delete(reply.id); fc!.answeredParts.delete(reply.id); }
                else fc!.answeredParts.set(reply.id, done);
              }
            }
          } catch { /* incomplete rollout line */ }
        }
        if ((r.includes('"delivery"') && r.includes('"async"')) || r.includes('Answer to Codex question ')) {
          const entry = parseCodexLine(r, from + i, { model: null, usesItems: true });
          for (const block of entry.blocks) {
            if (block.kind === 'async_question') fc!.openQuestions.set(block.id, block);
            if (entry.type !== 'user' || entry.isMeta || block.kind !== 'text') continue;
            const prefix = 'Answer to Codex question ';
            if (block.text.startsWith(prefix)) {
              try { fc!.openQuestions.delete(JSON.parse(block.text.split('\n', 1)[0].slice(prefix.length))); } catch { /* ordinary user message */ }
            }
          }
        }
        if (r.includes('"type":"turn_context"') || r.includes('"item_completed"')) {
          if (!fc!.usesItems && r.includes('"type":"item_completed"')) fc!.usesItems = true;
          if (r.includes('"type":"turn_context"')) { try { const d = JSON.parse(r); if (d.type === 'turn_context' && typeof d.payload?.model === 'string') fc!.models.push({ line: from + i, model: d.payload.model }); } catch {} }
        }
      });
    }
    fc.scanned = ix.count;
  }
  return fc;
}

function ctxAt(fc: FileCtx, line: number): ParseCtx {
  let model: string | null = null;
  for (const m of fc.models) { if (m.line <= line) model = m.model; else break; }
  return { model, usesItems: fc.usesItems };
}

export function parseCodexLine(text: string, line: number, ctx: ParseCtx): TranscriptEntry {
  try { return normalizeCodex(JSON.parse(text), line, ctx); }
  catch (e: any) { return { line, uuid: null, parentUuid: null, type: 'other', rawType: 'parse-error', timestamp: null, isSidechain: false, blocks: [], text: String(e?.message || e) }; }
}

export interface CodexHistoryOpts { afterLine?: number; beforeLine?: number; limit?: number; includeNoise?: boolean | 'tech' }

export const keepCodex = (e: TranscriptEntry, noise?: boolean | 'tech') => noise === true || (!CODEX_NOISE.has(e.rawType || '') && (noise === 'tech' || !CODEX_TECH.has(e.rawType || '')));

/** History of a rollout, with the same paging contract as Claude transcripts (readHistory). */
export function readCodexHistory(path: string, opts: CodexHistoryOpts = {}): { entries: TranscriptEntry[]; nextLine: number; totalLines: number } {
  const ix = getIndex(path);
  const fc = fileCtx(path);
  const total = ix.count;
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 5000));
  const out: TranscriptEntry[] = [];
  if (opts.afterLine !== undefined && opts.afterLine !== null) {
    let ln = opts.afterLine + 1, last = opts.afterLine;
    while (ln <= total && out.length < limit) {
      const end = Math.min(total, ln + 499);
      const raws = ix.readRaw(ln, end);
      for (let i = 0; i < raws.length && out.length < limit; i++) {
        const e = parseCodexLine(raws[i], ln + i, ctxAt(fc, ln + i));
        last = ln + i;
        if (keepCodex(e, opts.includeNoise)) out.push(e);
      }
      ln = end + 1;
    }
    return { entries: out, nextLine: last, totalLines: total };
  }
  let end = opts.beforeLine !== undefined && opts.beforeLine !== null ? Math.min(total, opts.beforeLine - 1) : total;
  const rev: TranscriptEntry[] = [];
  while (end >= 1 && rev.length < limit) {
    const start = Math.max(1, end - 499);
    const raws = ix.readRaw(start, end);
    for (let i = raws.length - 1; i >= 0 && rev.length < limit; i--) {
      const e = parseCodexLine(raws[i], start + i, ctxAt(fc, start + i));
      if (keepCodex(e, opts.includeNoise)) rev.push(e);
    }
    end = start - 1;
  }
  rev.reverse();
  return { entries: rev, nextLine: rev.length ? rev[rev.length - 1].line : total, totalLines: total };
}

/** Follows a rollout like TranscriptFollower (new full lines every intervalMs), emitting normalized entries. */
export class CodexFollower {
  private timer: NodeJS.Timeout | null = null;
  private lastLine: number;
  constructor(public path: string, private onEntry: (e: TranscriptEntry) => void, fromLine?: number, private intervalMs = 400) {
    this.lastLine = fromLine ?? getIndex(path).count;
  }
  start() { if (!this.timer) { this.timer = setInterval(() => this.poll(), this.intervalMs); this.timer.unref?.(); } }
  poll() {
    const ix = getIndex(this.path);
    if (ix.count < this.lastLine) this.lastLine = 0;
    if (ix.count === this.lastLine) return;
    const fc = fileCtx(this.path);
    const first = this.lastLine + 1;
    const raws = ix.readRaw(first, ix.count);
    this.lastLine = ix.count;
    raws.forEach((r, i) => { const e = parseCodexLine(r, first + i, ctxAt(fc, first + i)); if (!CODEX_NOISE.has(e.rawType || '')) this.onEntry(e); });
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

// ---------- tail state, usage and rate limits ----------

export interface CodexTokens { input: number; cachedInput: number; cacheWriteInput: number; output: number; reasoningOutput: number; total: number }
export const zeroTokens = (): CodexTokens => ({ input: 0, cachedInput: 0, cacheWriteInput: 0, output: 0, reasoningOutput: 0, total: 0 });
const n0 = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** token_count / app-server token usage (snake_case or camelCase) -> CodexTokens. */
export function tokensOf(u: any): CodexTokens {
  return {
    input: n0(u?.input_tokens ?? u?.inputTokens), cachedInput: n0(u?.cached_input_tokens ?? u?.cachedInputTokens), cacheWriteInput: n0(u?.cache_write_input_tokens ?? u?.cacheWriteInputTokens),
    output: n0(u?.output_tokens ?? u?.outputTokens), reasoningOutput: n0(u?.reasoning_output_tokens ?? u?.reasoningOutputTokens), total: n0(u?.total_tokens ?? u?.totalTokens),
  };
}
export function addTokens(a: CodexTokens, b: CodexTokens): CodexTokens {
  return { input: a.input + b.input, cachedInput: a.cachedInput + b.cachedInput, cacheWriteInput: a.cacheWriteInput + b.cacheWriteInput, output: a.output + b.output, reasoningOutput: a.reasoningOutput + b.reasoningOutput, total: a.total + b.total };
}

/** A Codex rate-limit reading, normalized from the rollout (snake_case) or the app-server (camelCase). */
export interface CodexLimit {
  limitId: string | null;
  /** limit_name / limitName (0.13.0) */
  limitName?: string | null;
  planType: string | null;
  primary: { usedPercent: number; windowMinutes: number | null; resetsAt: string | null } | null;
  secondary: { usedPercent: number; windowMinutes: number | null; resetsAt: string | null } | null;
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null;
  reached: string | null;
}
const win = (w: any) => (w && typeof (w.used_percent ?? w.usedPercent) === 'number' ? {
  usedPercent: Number(w.used_percent ?? w.usedPercent),
  windowMinutes: (w.window_minutes ?? w.windowDurationMins) ?? null,
  resetsAt: typeof (w.resets_at ?? w.resetsAt) === 'number' ? new Date(Number(w.resets_at ?? w.resetsAt) * 1000).toISOString() : null,
} : null);
export function normalizeLimit(r: any): CodexLimit | null {
  if (!r || typeof r !== 'object') return null;
  const c = r.credits;
  return {
    limitId: r.limit_id ?? r.limitId ?? null, limitName: r.limit_name ?? r.limitName ?? null, planType: r.plan_type ?? r.planType ?? null,
    primary: win(r.primary), secondary: win(r.secondary),
    credits: c ? { hasCredits: !!(c.has_credits ?? c.hasCredits), unlimited: !!c.unlimited, balance: c.balance ?? null } : null,
    reached: r.rate_limit_reached_type ?? r.rateLimitReachedType ?? null,
  };
}

export interface TailState {
  model: string | null;
  effort: string | null;
  approvalPolicy: string | null;
  sandbox: string | null;
  /** last turn: started and not completed / aborted */
  turnOpen: boolean;
  lastEventAt: string | null;
  lastTurnEndedAt: string | null;
  usage: { total: CodexTokens; last: CodexTokens | null; contextWindow: number | null; at: string | null } | null;
  limit: { reading: CodexLimit; at: string } | null;
  /** 0.18.34: the last turn ended on a usage limit or credits error */
  limitStop?: { message: string; at: string | null } | null;
}

/** Rollouts larger than this are read from their last TAIL_BYTES first (0.15.2: 7 days of threads are listed). */
export const TAIL_BYTES = 2 << 20;

/** Full lines in the last `bytes` of a file (the partial first line and an unfinished last line left out). */
function tailLines(path: string, size: number, bytes: number): string[] {
  const fd = openSync(path, 'r');
  try {
    const n = Math.min(size, bytes);
    const buf = Buffer.allocUnsafe(n);
    const got = readSync(fd, buf, 0, n, size - n);
    const text = buf.toString('utf8', 0, got);
    const lines = text.split('\n');
    lines.pop(); // after the last newline: '' or an unfinished line
    if (size > n) lines.shift(); // cut in the middle of a line
    return lines;
  } finally { closeSync(fd); }
}

/**
 * State from the end of a rollout (last turn_context, open turn, last token_count with its rate limits). A large
 * rollout is read from its last TAIL_BYTES (listing a week of Codex Desktop threads must not index every file in
 * full); when that tail holds no turn_context or no turn event, the whole-file line index decides as before.
 */
export function tailState(path: string, maxLines = 600): TailState {
  let size = 0;
  try { size = statSync(path).size; } catch {}
  if (size > TAIL_BYTES) {
    try {
      const st = scanTail(tailLines(path, size, TAIL_BYTES).slice(-maxLines));
      if (st.model && st.turnDecided) return st.state;
    } catch {}
  }
  const ix = getIndex(path);
  return scanTail(ix.readRaw(Math.max(1, ix.count - maxLines + 1), ix.count)).state;
}

function scanTail(raws: string[]): { state: TailState; model: boolean; turnDecided: boolean } {
  const st: TailState = { model: null, effort: null, approvalPolicy: null, sandbox: null, turnOpen: false, lastEventAt: null, lastTurnEndedAt: null, usage: null, limit: null };
  let turnDecided = false;
  // 0.18.34: an error event after the last turn start, and no newer turn: the thread stopped on it
  for (let i = raws.length - 1; i >= Math.max(0, raws.length - 60); i--) {
    const s = raws[i];
    if (s.includes('"type":"task_started"') || s.includes('"type":"user_message"')) break;
    if (!s.includes('"type":"error"')) continue;
    try {
      const d = JSON.parse(s);
      if (d.type === 'event_msg' && d.payload?.type === 'error' && limitStopKind(d.payload.message)) { st.limitStop = { message: String(d.payload.message).slice(0, 300), at: d.timestamp ?? null }; break; }
    } catch {}
  }
  for (let i = raws.length - 1; i >= 0; i--) {
    const s = raws[i];
    if (!st.lastEventAt) { const m = /^\{"timestamp":"([^"]+)"/.exec(s); if (m) st.lastEventAt = m[1]; }
    const isTc = s.includes('"type":"turn_context"');
    const isTok = s.includes('"type":"token_count"');
    const isTurn = s.includes('"type":"task_started"') || s.includes('"type":"task_complete"') || s.includes('"type":"turn_aborted"');
    if (!(isTc && !st.model) && !(isTok && !st.usage) && !(isTurn && !turnDecided)) continue;
    let d: any;
    try { d = JSON.parse(s); } catch { continue; }
    const p = d.payload || {};
    if (d.type === 'turn_context' && !st.model) {
      st.model = p.model ?? null;
      st.effort = p.effort ?? p.collaboration_mode?.settings?.reasoning_effort ?? null;
      st.approvalPolicy = typeof p.approval_policy === 'string' ? p.approval_policy : p.approval_policy ? 'granular' : null;
      st.sandbox = p.sandbox_policy?.type ?? null;
    } else if (d.type === 'event_msg' && p.type === 'token_count' && !st.usage) {
      if (p.info?.total_token_usage) st.usage = { total: tokensOf(p.info.total_token_usage), last: p.info.last_token_usage ? tokensOf(p.info.last_token_usage) : null, contextWindow: p.info.model_context_window ?? null, at: d.timestamp ?? null };
      const lim = normalizeLimit(p.rate_limits);
      if (lim && !st.limit) st.limit = { reading: lim, at: d.timestamp };
    } else if (d.type === 'event_msg' && !turnDecided && (p.type === 'task_started' || p.type === 'task_complete' || p.type === 'turn_aborted')) {
      turnDecided = true;
      st.turnOpen = p.type === 'task_started';
      if (!st.turnOpen) st.lastTurnEndedAt = d.timestamp ?? null;
    }
    if (st.model && st.usage && turnDecided) break;
  }
  return { state: st, model: !!st.model, turnDecided };
}

/**
 * Token usage of one rollout: the thread total (last cumulative token_count) and, with sinceMs, the sum of the
 * per-request usage (last_token_usage) after that moment. Incremental like the Claude transcript usage.
 */
interface UsageScan { model: string | null; costs: CostUsage[]; scanned: number; total: CodexTokens; contextWindow: number | null; points: { ts: number; last: CodexTokens }[]; first: string | null; last: string | null; requests: number }
const usageCache = new Map<string, UsageScan>();

export function rolloutUsage(path: string, sinceMs?: number) {
  let size = 0;
  try { size = statSync(path).size; } catch { return { costs: [] as CostUsage[], total: zeroTokens(), requests: 0, contextWindow: null, first: null, last: null, window: sinceMs !== undefined ? { sinceMs, tokens: zeroTokens(), requests: 0 } : null }; }
  let u = usageCache.get(path);
  if (!u || size < u.scanned) { u = { model: null, costs: [], scanned: 0, total: zeroTokens(), contextWindow: null, points: [], first: null, last: null, requests: 0 }; usageCache.set(path, u); }
  if (size > u.scanned) {
    const fd = openSync(path, 'r');
    try {
      const CH = 4 << 20;
      const buf = Buffer.allocUnsafe(CH);
      let pos = u.scanned;
      let carry: Buffer = Buffer.alloc(0);
      while (pos < size) {
        const n = readSync(fd, buf, 0, Math.min(CH, size - pos), pos);
        if (n <= 0) break;
        pos += n;
        const chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : Buffer.from(buf.subarray(0, n));
        let start = 0, i: number;
        while ((i = chunk.indexOf(0x0a, start)) !== -1) {
          const line = chunk.toString('utf8', start, i);
          start = i + 1;
          if (!line.includes('token_count') && !line.includes('turn_context')) continue;
          let d: any;
          try { d = JSON.parse(line); } catch { continue; }
          if (d.type === 'turn_context') { u.model = typeof d.payload?.model === 'string' ? d.payload.model : null; continue; }
          const info = d?.payload?.info;
          if (d?.payload?.type !== 'token_count' || !info?.total_token_usage) continue;
          const next = tokensOf(info.total_token_usage);
          const previous = u.total;
          const reset = next.input < previous.input || next.output < previous.output;
          const delta = Object.fromEntries(Object.keys(next).map(k => [k, Math.max(0, next[k as keyof CodexTokens] - (reset ? 0 : previous[k as keyof CodexTokens]))])) as unknown as CodexTokens;
          u.total = next;
          if (delta.input || delta.output) {
            const last = tokensOf(info.last_token_usage);
            // A gap cannot safely be assigned to the current model or context band.
            const known = delta.input === last.input && delta.output === last.output;
            costBucket(u.costs, { model: known ? u.model : null, input: delta.input, cached: delta.cachedInput, write: delta.cacheWriteInput, output: delta.output, prompt: last.input, requests: 1 });
            u.points.push({ ts: Date.parse(d.timestamp || '') || 0, last: delta }); u.requests++;
          }
          u.contextWindow = info.model_context_window ?? u.contextWindow;
          if (typeof d.timestamp === 'string') { if (!u.first) u.first = d.timestamp; u.last = d.timestamp; }
        }
        carry = Buffer.from(chunk.subarray(start));
        u.scanned = pos - carry.length;
      }
    } finally { closeSync(fd); }
  }
  let window: { sinceMs: number; tokens: CodexTokens; requests: number } | null = null;
  if (sinceMs !== undefined) {
    let tokens = zeroTokens(), requests = 0;
    for (const pt of u.points) if (pt.ts >= sinceMs) { tokens = addTokens(tokens, pt.last); requests++; }
    window = { sinceMs, tokens, requests };
  }
  return { costs: u.costs, total: u.total, requests: u.requests, contextWindow: u.contextWindow, first: u.first, last: u.last, window };
}
