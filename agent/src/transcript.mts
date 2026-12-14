// Reading and normalizing Claude Code transcripts (~/.claude/projects/<cwd>/<sessionId>.jsonl).
// Lines are split only on '\n' - content can contain literal U+2028/U+2029 (readline would split them).
import { limitStopKind } from './limitstop.mjs';
import { openSync, readSync, closeSync, statSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { encodeCwd, projectsRoot } from './paths.mjs';

export type Block =
  | { kind: 'async_question'; id: string; questions: { title: string; options: string[] }[] }
  | { kind: 'text'; text: string }
  /** shown: 0.16.21 - a thinking update Claude Code shows in the terminal as text (thinkingDisplay "updates") */
  | { kind: 'thinking'; text: string; shown?: boolean }
  | { kind: 'tool_use'; id: string; name: string; input: any }
  /** answers: 0.16.21 - the answers of an AskUserQuestion (toolUseResult.answers), question -> answer */
  | { kind: 'tool_result'; toolUseId: string; content: string; isError: boolean; images?: { n: number; mediaType: string | null }[]; answers?: Record<string, string>; files?: SentFile[] }
  | { kind: 'image'; mediaType: string | null; n?: number };

/**
 * 0.18.24: a file Claude delivered to the user (SendUserFile: toolUseResult.attachments). k = its index in that list,
 * which addresses it in `sessions.image` ({line, file: k}); images are served from disk, other files only listed.
 */
export interface SentFile { k: number; path: string; size: number | null; mediaType: string | null; isImage: boolean }

export interface TranscriptEntry {
  line: number;                 // line number in the file, from 1
  uuid: string | null;
  parentUuid: string | null;
  type: 'user' | 'assistant' | 'system' | 'attachment' | 'other';
  rawType: string | null;       // original "type" field (e.g. api-request, custom-title, mode)
  subtype?: string | null;      // system.subtype or attachment.type
  timestamp: string | null;
  isSidechain: boolean;
  isMeta?: boolean;
  /** 0.17.4: the compaction summary Claude Code injects as a user entry (isCompactSummary); the panel folds it */
  isCompactSummary?: boolean;
  messageId?: string | null;    // message.id - the web UI joins lines of one message by it
  blocks: Block[];
  usage?: any;
  model?: string | null;
  stopReason?: string | null;
  /** api-request: model and effort actually sent to the API (querySource repl_main_thread = main thread). */
  request?: { model: string | null; effort: string | null; querySource: string | null };
  /** short text for non-message lines (system, attachment, custom-title...). */
  text?: string | null;
  /** system compact_boundary (0.7.0): context size before and after compaction (compactMetadata), e.g. idle compaction */
  compact?: { trigger: string | null; preTokens: number | null; postTokens: number | null };
}

export const TOOL_RESULT_MAX = 4000;

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + `… [+${s.length - max} chars]` : s;
}

function toolResultText(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c: any) => {
      if (!c || typeof c !== 'object') return String(c);
      if (c.type === 'text') return c.text ?? '';
      if (c.type === 'image') return '[image]';
      if (c.type === 'tool_reference') return `[tool ${c.tool_name}]`;
      return `[${c.type}]`;
    }).join('\n');
  }
  if (content == null) return '';
  return JSON.stringify(content);
}

/**
 * Images of a message in content traversal order (top-level blocks first, inside tool results - their content).
 * The image number n (from 0) in this order addresses it in `sessions.image`; the same order as in normalizeBlocks.
 */
export function collectImages(content: any): { mediaType: string | null; data: string | null }[] {
  const out: { mediaType: string | null; data: string | null }[] = [];
  if (!Array.isArray(content)) return out;
  const img = (b: any) => out.push({ mediaType: b.source?.media_type ?? null, data: b.source?.type === 'base64' && typeof b.source.data === 'string' ? b.source.data : null });
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'image') img(b);
    else if ((b.type === 'tool_result' || (typeof b.type === 'string' && b.type.endsWith('_tool_result'))) && Array.isArray(b.content)) {
      for (const c of b.content) if (c && c.type === 'image') img(c);
    }
  }
  return out;
}

function resultImages(content: any, counter: { n: number }): { n: number; mediaType: string | null }[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const imgs = content.filter((c: any) => c && c.type === 'image').map((c: any) => ({ n: counter.n++, mediaType: c.source?.media_type ?? null }));
  return imgs.length ? imgs : undefined;
}

function normalizeBlocks(content: any): Block[] {
  if (typeof content === 'string') return content.length ? [{ kind: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: Block[] = [];
  const counter = { n: 0 };
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    switch (b.type) {
      case 'text': out.push({ kind: 'text', text: b.text ?? '' }); break;
      case 'thinking': out.push({ kind: 'thinking', text: b.thinking ?? b.text ?? '' }); break;
      case 'redacted_thinking': out.push({ kind: 'thinking', text: '[redacted thinking]' }); break;
      case 'tool_use': case 'server_tool_use':
        out.push({ kind: 'tool_use', id: b.id ?? '', name: b.name ?? '', input: b.input ?? {} }); break;
      case 'tool_result': {
        const tr: Block = { kind: 'tool_result', toolUseId: b.tool_use_id ?? '', content: clip(toolResultText(b.content), TOOL_RESULT_MAX), isError: !!b.is_error };
        const imgs = resultImages(b.content, counter);
        if (imgs) tr.images = imgs;
        out.push(tr); break;
      }
      case 'image': out.push({ kind: 'image', mediaType: b.source?.media_type ?? null, n: counter.n++ }); break;
      default:
        if (typeof b.type === 'string' && b.type.endsWith('_tool_result')) {
          const tr: Block = { kind: 'tool_result', toolUseId: b.tool_use_id ?? '', content: clip(toolResultText(b.content), TOOL_RESULT_MAX), isError: false };
          const imgs = resultImages(b.content, counter);
          if (imgs) tr.images = imgs;
          out.push(tr);
        }
    }
  }
  return out;
}

/** Normalizes one raw (already parsed) line to a TranscriptEntry. */
export function normalizeEntry(raw: any, line: number): TranscriptEntry {
  const t = typeof raw?.type === 'string' ? raw.type : null;
  const base: TranscriptEntry = {
    line,
    uuid: raw?.uuid ?? null,
    parentUuid: raw?.parentUuid ?? null,
    type: 'other',
    rawType: t,
    timestamp: raw?.timestamp ?? null,
    isSidechain: !!raw?.isSidechain,
    blocks: [],
  };
  if (raw?.isMeta) base.isMeta = true;
  if (raw?.isCompactSummary) base.isCompactSummary = true;
  if (t === 'user' || t === 'assistant') {
    const m = raw.message || {};
    base.type = t;
    base.blocks = normalizeBlocks(m.content);
    // 0.16.21: with thinkingDisplay "updates" Claude Code shows the (short) thinking text in the terminal as part of the
    // answer ("… · summary"); the panel folded it into the tool group and it vanished from view once the transcript
    // had the turn (seen 10.11.2026: the recommendation above a question). Marked to be shown as text.
    if (t === 'assistant' && raw.thinkingDisplay === 'updates') for (const b of base.blocks) if (b.kind === 'thinking' && b.text.trim()) b.shown = true;
    // 0.16.21: the answers of an AskUserQuestion, so the panel shows the question with what was picked
    const ans = raw.toolUseResult?.answers;
    if (t === 'user' && ans && typeof ans === 'object' && !Array.isArray(ans)) {
      const answers: Record<string, string> = {};
      for (const [q, a] of Object.entries(ans)) if (typeof a === 'string') answers[q] = a.length > 4000 ? `${a.slice(0, 4000)}…` : a;
      for (const b of base.blocks) if (b.kind === 'tool_result') b.answers = answers;
    }
    // 0.18.24: files delivered with SendUserFile - the panel shows the images instead of a bare "N files delivered"
    const files = t === 'user' ? sentFiles(raw.toolUseResult) : null;
    if (files) for (const b of base.blocks) if (b.kind === 'tool_result') b.files = files;
    if (t === 'assistant') {
      base.messageId = m.id ?? null;
      base.model = m.model ?? null;
      base.stopReason = m.stop_reason ?? null;
      if (m.usage) base.usage = m.usage;
    }
    return base;
  }
  if (t === 'system') {
    base.type = 'system';
    base.subtype = raw.subtype ?? null;
    base.text = typeof raw.content === 'string' ? clip(raw.content, TOOL_RESULT_MAX) : null;
    const cm = raw.compactMetadata;
    if (cm && typeof cm === 'object') base.compact = { trigger: typeof cm.trigger === 'string' ? cm.trigger : null, preTokens: typeof cm.preTokens === 'number' ? cm.preTokens : null, postTokens: typeof cm.postTokens === 'number' ? cm.postTokens : null };
    return base;
  }
  if (t === 'attachment') {
    base.type = 'attachment';
    const a = raw.attachment || {};
    base.subtype = a.type ?? null;
    if (a.type === 'queued_command' && typeof a.prompt === 'string') base.text = clip(a.prompt, TOOL_RESULT_MAX);
    else if (a.type === 'queued_command' && Array.isArray(a.prompt)) {
      // a message sent mid-turn with a pasted image: content blocks (image + text) instead of a string
      base.text = clip(a.prompt.filter((b: any) => b && b.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n'), TOOL_RESULT_MAX);
      let n = 0;
      base.blocks = a.prompt.filter((b: any) => b && b.type === 'image').map((b: any) => ({ kind: 'image' as const, mediaType: b.source?.media_type ?? null, n: n++ }));
    }
    else if (typeof a.text === 'string') base.text = clip(a.text, 1000);
    return base;
  }
  if (t === 'api-request') {
    const p = raw.params || {};
    base.request = { model: p.model ?? null, effort: p.output_config?.effort ?? null, querySource: raw.querySource ?? null };
    return base;
  }
  if (t === 'custom-title') base.text = raw.customTitle ?? null;
  else if (t === 'agent-name') base.text = raw.agentName ?? null;
  else if (t === 'mode') base.text = raw.mode ?? null;
  else if (t === 'last-prompt') base.text = raw.lastPrompt ?? null;
  return base;
}

/** Parses a line; a broken line gives an "other" entry with the error text instead of an exception. */
export function parseLine(text: string, line: number): TranscriptEntry {
  try {
    return normalizeEntry(JSON.parse(text), line);
  } catch (e: any) {
    return { line, uuid: null, parentUuid: null, type: 'other', rawType: 'parse-error', timestamp: null, isSidechain: false, blocks: [], text: String(e?.message || e) };
  }
}

/** Line types skipped in the history by default (technical noise, large blobs). */
export const NOISE_TYPES = new Set(['api-request-blob', 'api-request-shape', 'atis-latch', 'bridge-session', 'tools-used', 'file-history-snapshot', 'file-history-delta', 'queue-operation']);
/**
 * Technical entries outside the conversation (session metadata, plugin ledgers, cost snapshots): skipped in the history
 * by default so pages contain content; the panel shows them with a "show technical" toggle (includeNoise: 'tech').
 */
export const TECH_TYPES = new Set(['custom-title', 'agent-name', 'mode', 'last-prompt', 'permission-mode', 'frame-link', 'artifact-autoreact-ledger', 'artifact-comment-monitor', 'cost-state', 'tag', 'pr-link', 'worktree-state']);

/**
 * File line index: the start offset of every full line. Updated incrementally as the file grows;
 * rebuilt when the file shrinks.
 */
export class LineIndex {
  offsets: number[] = [];   // offsets[i] = start of line i+1
  scanned = 0;              // bytes scanned (up to the end of the last full line)
  constructor(public path: string) {}

  update(): number {
    let size: number;
    try { size = statSync(this.path).size; } catch { return this.offsets.length; }
    if (size < this.scanned) { this.offsets = []; this.scanned = 0; }
    if (size === this.scanned) return this.offsets.length;
    const fd = openSync(this.path, 'r');
    try {
      const buf = Buffer.allocUnsafe(1 << 20);
      let pos = this.scanned;
      let lineStart = this.scanned;
      while (pos < size) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
        if (n <= 0) break;
        for (let i = 0; i < n; i++) {
          if (buf[i] === 0x0a) { this.offsets.push(lineStart); lineStart = pos + i + 1; }
        }
        pos += n;
      }
      this.scanned = lineStart;
    } finally { closeSync(fd); }
    return this.offsets.length;
  }

  get count() { return this.offsets.length; }

  /** Raw lines [from, to] (numbered from 1, inclusive). */
  readRaw(from: number, to: number): string[] {
    if (from < 1) from = 1;
    if (to > this.offsets.length) to = this.offsets.length;
    if (from > to) return [];
    const start = this.offsets[from - 1];
    const end = to < this.offsets.length ? this.offsets[to] : this.scanned;
    const fd = openSync(this.path, 'r');
    try {
      const buf = Buffer.allocUnsafe(end - start);
      readSync(fd, buf, 0, end - start, start);
      const text = buf.toString('utf8');
      const lines = text.split('\n');
      if (lines.length && lines[lines.length - 1] === '') lines.pop();
      return lines;
    } finally { closeSync(fd); }
  }
}

const indexCache = new Map<string, LineIndex>();
export function getIndex(path: string): LineIndex {
  let ix = indexCache.get(path);
  if (!ix) { ix = new LineIndex(path); indexCache.set(path, ix); }
  ix.update();
  return ix;
}

/** includeNoise: true = everything (blobs too), 'tech' = conversation + technical entries (no blobs), missing = conversation only */
export interface HistoryOpts { afterLine?: number; beforeLine?: number; limit?: number; includeNoise?: boolean | 'tech' }

/**
 * History: without afterLine/beforeLine - the last `limit` entries; with afterLine - entries numbered > afterLine;
 * with beforeLine - the last `limit` entries before it. nextLine = number of the last returned line
 * (pass it as afterLine in the next call).
 */
export function readHistory(path: string, opts: HistoryOpts = {}): { entries: TranscriptEntry[]; nextLine: number; totalLines: number } {
  const ix = getIndex(path);
  const total = ix.count;
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 5000));
  const keep = (e: TranscriptEntry) => opts.includeNoise === true || (!NOISE_TYPES.has(e.rawType || '') && (opts.includeNoise === 'tech' || !TECH_TYPES.has(e.rawType || '')));
  const out: TranscriptEntry[] = [];
  if (opts.afterLine !== undefined && opts.afterLine !== null) {
    let ln = opts.afterLine + 1;
    let last = opts.afterLine;
    while (ln <= total && out.length < limit) {
      const chunkEnd = Math.min(total, ln + 499);
      const raws = ix.readRaw(ln, chunkEnd);
      for (let i = 0; i < raws.length && out.length < limit; i++) {
        const e = parseLine(raws[i], ln + i);
        last = ln + i;
        if (keep(e)) out.push(e);
      }
      ln = chunkEnd + 1;
    }
    return { entries: out, nextLine: last, totalLines: total };
  }
  let end = opts.beforeLine !== undefined && opts.beforeLine !== null ? Math.min(total, opts.beforeLine - 1) : total;
  const rev: TranscriptEntry[] = [];
  while (end >= 1 && rev.length < limit) {
    const start = Math.max(1, end - 499);
    const raws = ix.readRaw(start, end);
    for (let i = raws.length - 1; i >= 0 && rev.length < limit; i--) {
      const e = parseLine(raws[i], start + i);
      if (keep(e)) rev.push(e);
    }
    end = start - 1;
  }
  rev.reverse();
  return { entries: rev, nextLine: rev.length ? rev[rev.length - 1].line : total, totalLines: total };
}

/** Last model/effort sent to the API in the main thread and the last response model (from the end of the file). */
/** Conversation entries - the only ones that mean activity. Claude Code also appends bookkeeping lines without any
 * conversation (bridge-session with the Remote Control sequence number, cost-state, last-prompt, artifact ledgers,
 * mode, custom-title), so the file mtime moves while nobody works (0.14.2). */
const ACTIVITY_TYPES = new Set(['user', 'assistant', 'system', 'attachment']);

type TailInfo = { model: string | null; effort: string | null; title: string | null; mode: string | null; modelAt?: string | null; lastAt?: string | null; limitStop?: { message: string; at: string | null } | null };
/** tailInfo by path, valid while the file's size and mtime stay the same (0.16.14: every session list parsed the last
 * 400 lines of every transcript - most of a list's CPU on a machine with many sessions; ended ones never change). */
const tailCache = new Map<string, { size: number; mtimeMs: number; maxLines: number; info: TailInfo }>();

export function tailInfo(path: string, maxLines = 400): TailInfo {
  let st: { size: number; mtimeMs: number } | null = null;
  try { st = statSync(path); } catch {}
  const hit = st ? tailCache.get(path) : undefined;
  if (st && hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs && hit.maxLines === maxLines) return hit.info;
  const info = tailInfoRead(path, maxLines);
  if (st) tailCache.set(path, { size: st.size, mtimeMs: st.mtimeMs, maxLines, info });
  return info;
}

function tailInfoRead(path: string, maxLines: number): TailInfo {
  const ix = getIndex(path);
  const total = ix.count;
  const raws = ix.readRaw(Math.max(1, total - maxLines + 1), total);
  let model: string | null = null, effort: string | null = null, title: string | null = null, mode: string | null = null, modelAt: string | null = null;
  // last activity: the newest timestamp among the last few conversation entries (their order jitters by milliseconds)
  let lastAt: string | null = null, seen = 0;
  for (let i = raws.length - 1; i >= 0 && seen < 8; i--) {
    const s = raws[i];
    if (!s.includes('"timestamp":"')) continue;
    try {
      const d = JSON.parse(s);
      if (!ACTIVITY_TYPES.has(d.type) || typeof d.timestamp !== 'string') continue;
      seen++;
      if (!lastAt || d.timestamp > lastAt) lastAt = d.timestamp;
    } catch {}
  }
  // 0.18.34: the conversation ends on Claude Code's own "You've hit your limit" / "out of credits" message
  let limitStop: TailInfo['limitStop'] = null;
  for (let i = raws.length - 1; i >= Math.max(0, raws.length - 40); i--) {
    if (!raws[i].includes('"type":"user"') && !raws[i].includes('"type":"assistant"')) continue;
    try {
      const d = JSON.parse(raws[i]);
      if ((d.type !== 'user' && d.type !== 'assistant') || d.isSidechain || d.isMeta) continue;
      if (d.type === 'assistant' && d.isApiErrorMessage) {
        const c = d.message?.content;
        const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => b?.text || '').join(' ') : '';
        if (limitStopKind(text)) limitStop = { message: text.trim().slice(0, 300), at: d.timestamp ?? null };
      }
      break;
    } catch {}
  }
  for (let i = raws.length - 1; i >= 0; i--) {
    const s = raws[i];
    if (!model || !effort) {
      if (s.includes('"type":"api-request"') && s.includes('repl_main_thread')) {
        try { const d = JSON.parse(s); if (!model && d.params?.model) { model = d.params.model; modelAt = d.timestamp || null; } effort = effort || d.params?.output_config?.effort || null; } catch {}
      } else if (!model && s.includes('"type":"assistant"') && !s.includes('"isSidechain":true')) {
        try { const d = JSON.parse(s); const m = d.message?.model; if (m && m !== '<synthetic>') { model = m; modelAt = d.timestamp || null; } } catch {}
      }
    }
    if (!title && s.includes('"type":"custom-title"')) { try { title = JSON.parse(s).customTitle ?? null; } catch {} }
    if (!mode && s.startsWith('{"type":"mode"')) { try { mode = JSON.parse(s).mode ?? null; } catch {} }
    if (model && effort && title && mode) break;
  }
  return { model, effort, title, mode, modelAt, lastAt, ...(limitStop ? { limitStop } : {}) };
}

/** Transcript path: first the directory of the encoded cwd, then a search of all projects. */
/** 0.16.14: where a transcript was found (a file does not move). */
const foundAt = new Map<string, string>();
/**
 * 0.26.23: the transcripts of every project directory (sessionId set per directory), for the search outside the cwd's
 * directory. Before, each search did one existsSync per project directory and a miss was kept for 10 s: an `all` list
 * of 700 recipes - 560 of them without a transcript any more - did ~40 000 existsSync every 10 s. Now the directories
 * are stat-ed at most once per INDEX_CHECK_MS and one is read again only when its mtime changed (a new file) or is
 * younger than 2 s (a file created in the same instant as the last read); a new transcript is found within a second.
 */
const INDEX_CHECK_MS = 1000;
let tIndex: { root: string; at: number; dirs: Map<string, { mtimeMs: number; ids: Set<string> }> } | null = null;
function transcriptIndex(root: string) {
  const now = Date.now();
  if (tIndex && tIndex.root === root && now - tIndex.at < INDEX_CHECK_MS) return tIndex;
  const prev = tIndex?.root === root ? tIndex.dirs : new Map<string, { mtimeMs: number; ids: Set<string> }>();
  const dirs = new Map<string, { mtimeMs: number; ids: Set<string> }>();
  let names: string[] = [];
  try { names = readdirSync(root); } catch {}
  for (const d of names) {
    let mtimeMs: number;
    try { mtimeMs = statSync(join(root, d)).mtimeMs; } catch { continue; }
    const old = prev.get(d);
    if (old && old.mtimeMs === mtimeMs && now - mtimeMs > 2000) { dirs.set(d, old); continue; }
    const ids = new Set<string>();
    try { for (const f of readdirSync(join(root, d))) if (f.endsWith('.jsonl')) ids.add(f.slice(0, -6)); } catch { continue; }
    dirs.set(d, { mtimeMs, ids });
  }
  return (tIndex = { root, at: now, dirs });
}

export function findTranscript(sessionId: string, cwd?: string | null): string | null {
  const root = projectsRoot();
  if (cwd) {
    const p = join(root, encodeCwd(cwd), `${sessionId}.jsonl`);
    if (existsSync(p)) return p;
  }
  const known = foundAt.get(sessionId);
  if (known && existsSync(known)) return known;
  for (const [d, e] of transcriptIndex(root).dirs) {
    if (!e.ids.has(sessionId)) continue;
    const p = join(root, d, `${sessionId}.jsonl`);
    if (existsSync(p)) { foundAt.set(sessionId, p); return p; }
  }
  return null;
}

/** Newest transcript in the project directory of cwd (fallback when the sessionId is unknown). */
export function newestTranscript(cwd: string): { sessionId: string; path: string; mtimeMs: number } | null {
  const dir = join(projectsRoot(), encodeCwd(cwd));
  let best: { sessionId: string; path: string; mtimeMs: number } | null = null;
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.jsonl')) continue;
      const p = join(dir, f);
      const m = statSync(p).mtimeMs;
      if (!best || m > best.mtimeMs) best = { sessionId: f.slice(0, -6), path: p, mtimeMs: m };
    }
  } catch {}
  return best;
}

/**
 * File follower: every `intervalMs` checks the size and emits new full lines.
 * Starts from the given line (default: the end of the file).
 */
export class TranscriptFollower {
  private timer: NodeJS.Timeout | null = null;
  private lastLine: number;
  constructor(public path: string, private onEntry: (e: TranscriptEntry) => void, fromLine?: number, private intervalMs = 400) {
    const ix = getIndex(path);
    this.lastLine = fromLine ?? ix.count;
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), this.intervalMs);
    this.timer.unref?.();
  }
  poll() {
    const ix = getIndex(this.path);
    if (ix.count < this.lastLine) this.lastLine = 0; // file rewritten
    if (ix.count === this.lastLine) return;
    const raws = ix.readRaw(this.lastLine + 1, ix.count);
    const first = this.lastLine + 1;
    this.lastLine = ix.count;
    raws.forEach((r, i) => {
      const e = parseLine(r, first + i);
      if (!NOISE_TYPES.has(e.rawType || '')) this.onEntry(e);
    });
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

/** Files of a SendUserFile result (toolUseResult.attachments), at most 50; null when there are none. */
export function sentFiles(tur: any): SentFile[] | null {
  const a = tur?.attachments;
  if (!Array.isArray(a) || !a.length) return null;
  const out: SentFile[] = [];
  a.slice(0, 50).forEach((f: any, k: number) => {
    if (!f || typeof f.path !== 'string' || !f.path) return;
    out.push({ k, path: f.path, size: typeof f.size === 'number' ? f.size : null, mediaType: typeof f.media_type === 'string' ? f.media_type : null, isImage: f.isImage === true });
  });
  return out.length ? out : null;
}

/** Image types served from disk, recognized by their first bytes (not by name or by what the transcript says). */
function sniffImage(b: Buffer): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

export const SENT_FILE_MAX = 25 * 1024 * 1024;

/**
 * 0.18.24: an image Claude sent with SendUserFile, read from disk. Only a path recorded in that transcript line's
 * SendUserFile result (file number k) is read, only an absolute path, at most SENT_FILE_MAX, and only when its
 * bytes are a PNG / JPEG / GIF / WebP image - never any other file the agent could read.
 */
export function readSentFile(path: string, line: number, k: number): { mediaType: string; data: string } | null {
  const ix = getIndex(path);
  if (line < 1 || line > ix.count || !Number.isInteger(k) || k < 0) return null;
  let d: any;
  try { d = JSON.parse(ix.readRaw(line, line)[0]); } catch { return null; }
  if (d?.type !== 'user') return null;
  const f = sentFiles(d.toolUseResult)?.find(x => x.k === k);
  if (!f || !isAbsolute(f.path)) return null;
  try {
    const st = statSync(f.path);
    if (!st.isFile() || st.size > SENT_FILE_MAX) return null;
    const buf = readFileSync(f.path);
    const mediaType = sniffImage(buf);
    return mediaType ? { mediaType, data: buf.toString('base64') } : null;
  } catch { return null; }
}

/** One image from a transcript line (base64), number n as in collectImages. */
export function readImage(path: string, line: number, n: number): { mediaType: string | null; data: string } | null {
  const ix = getIndex(path);
  if (line < 1 || line > ix.count) return null;
  const raw = ix.readRaw(line, line)[0];
  let d: any;
  try { d = JSON.parse(raw); } catch { return null; }
  const img = collectImages(d?.message?.content ?? d?.attachment?.prompt)[n];
  return img && img.data ? { mediaType: img.mediaType, data: img.data } : null;
}

// ---------- usage of one session (incremental) ----------

export interface UsageTokens { msgs: number; in: number; cw5: number; cw1h: number; cr: number; out: number; think: number }
type MsgTok = { model: string; in: number; cw5: number; cw1h: number; cr: number; out: number; think: number; ts?: number };

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Like splitUsage in the collector: cache writes from the TTL split, the rest without a split counted as 5 min. */
export function splitUsage(u: any): Omit<MsgTok, 'model'> {
  const total = num(u?.cache_creation_input_tokens);
  const cc = u?.cache_creation || {};
  let cw5 = num(cc.ephemeral_5m_input_tokens);
  const cw1h = num(cc.ephemeral_1h_input_tokens);
  if (cw5 + cw1h < total) cw5 += total - cw5 - cw1h;
  return { in: num(u?.input_tokens), cw5, cw1h, cr: num(u?.cache_read_input_tokens), out: num(u?.output_tokens), think: num(u?.output_tokens_details?.thinking_tokens) };
}

interface FileUsage { scanned: number; size: number; byId: Map<string, MsgTok[]>; first: string | null; last: string | null }
const usageCache = new Map<string, FileUsage>();

/**
 * Tokens from assistant messages of one file, deduplicated by message.id (the line with the largest output_tokens wins,
 * usage iterations counted separately - as in the collector). Incremental: later calls read only appended bytes.
 */
export function fileUsage(path: string): FileUsage {
  let st: { size: number };
  try { st = statSync(path); } catch { return { scanned: 0, size: 0, byId: new Map(), first: null, last: null }; }
  let fu = usageCache.get(path);
  if (!fu || st.size < fu.scanned) { fu = { scanned: 0, size: 0, byId: new Map(), first: null, last: null }; usageCache.set(path, fu); }
  if (st.size === fu.scanned) return fu;
  const fd = openSync(path, 'r');
  try {
    const CH = 4 << 20;
    const buf = Buffer.allocUnsafe(CH);
    let pos = fu.scanned;
    let carry: Buffer = Buffer.alloc(0);
    while (pos < st.size) {
      const n = readSync(fd, buf, 0, Math.min(CH, st.size - pos), pos);
      if (n <= 0) break;
      pos += n;
      const chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : Buffer.from(buf.subarray(0, n));
      let start = 0, i: number;
      while ((i = chunk.indexOf(0x0a, start)) !== -1) {
        const line = chunk.toString('utf8', start, i);
        start = i + 1;
        if (!line.includes('"type":"assistant"') || !line.includes('"usage"')) continue;
        let d: any;
        try { d = JSON.parse(line); } catch { continue; }
        const m = d?.message;
        if (d?.type !== 'assistant' || !m?.usage || typeof m.id !== 'string' || m.model === '<synthetic>') continue;
        if (typeof d.timestamp === 'string') { if (!fu.first) fu.first = d.timestamp; fu.last = d.timestamp; }
        const its = Array.isArray(m.usage.iterations) ? m.usage.iterations : [];
        const ts = typeof d.timestamp === 'string' ? Date.parse(d.timestamp) : undefined;
        const recs: MsgTok[] = its.length > 1
          ? its.map((it: any) => ({ model: String(it.model || m.model || 'unknown'), ...splitUsage(it), ts }))
          : [{ model: String(m.model || 'unknown'), ...splitUsage(m.usage), ts }];
        const prev = fu.byId.get(m.id);
        if (!prev || recs.reduce((a, r) => a + r.out, 0) > prev.reduce((a, r) => a + r.out, 0)) fu.byId.set(m.id, recs);
      }
      carry = Buffer.from(chunk.subarray(start));
      fu.scanned = pos - carry.length;
    }
  } finally { closeSync(fd); }
  fu.size = st.size;
  return fu;
}

/**
 * Session usage: main thread + subagents (<dir>/<sessionId>/subagents/*.jsonl), tokens by model, for the whole
 * history (main, subagents) and - with sinceMs - the window since that moment (e.g. the limit week reset), computed
 * from message times (`window`).
 */
export function sessionUsage(transcriptPath: string, sinceMs?: number) {
  const sid = transcriptPath.replace(/^.*\//, '').replace(/\.jsonl$/, '');
  const subDir = join(transcriptPath.replace(/\/[^/]+$/, ''), sid, 'subagents');
  const seen = new Set<string>();
  const add = (acc: Record<string, UsageTokens>, recs: MsgTok[]) => {
    recs.forEach((r, i) => {
      const t = acc[r.model] || (acc[r.model] = { msgs: 0, in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0 });
      if (i === 0) t.msgs++;
      t.in += r.in; t.cw5 += r.cw5; t.cw1h += r.cw1h; t.cr += r.cr; t.out += r.out; t.think += r.think;
    });
  };
  const main: Record<string, UsageTokens> = {};
  const subagents: Record<string, UsageTokens> = {};
  const wMain: Record<string, UsageTokens> = {};
  const wSub: Record<string, UsageTokens> = {};
  let wMsgs = 0;
  const inWin = (recs: MsgTok[]) => sinceMs !== undefined && (recs[0]?.ts ?? 0) >= sinceMs;
  const fm = fileUsage(transcriptPath);
  for (const [id, recs] of fm.byId) { seen.add(id); add(main, recs); if (inWin(recs)) { add(wMain, recs); wMsgs++; } }
  let subFiles = 0;
  try {
    for (const f of readdirSync(subDir)) {
      if (!f.endsWith('.jsonl')) continue;
      subFiles++;
      for (const [id, recs] of fileUsage(join(subDir, f)).byId) { if (seen.has(id)) continue; seen.add(id); add(subagents, recs); if (inWin(recs)) { add(wSub, recs); wMsgs++; } }
    }
  } catch {}
  return { main, subagents, messages: seen.size, subagentFiles: subFiles, first: fm.first, last: fm.last, bytes: fm.size,
    window: sinceMs !== undefined ? { sinceMs, main: wMain, subagents: wSub, messages: wMsgs } : null };
}
