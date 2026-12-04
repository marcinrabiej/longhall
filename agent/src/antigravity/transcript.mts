import { costBucket, type CostUsage } from '../costUsage.mjs';
// Antigravity CLI conversations normalized into Longhall's conversation model (0.14.0). Source: the JSONL step log
// agy writes per conversation, <home>/brain/<id>/.system_generated/logs/transcript_full.jsonl (transcript.jsonl is
// the same with long contents truncated). One line = one step: {step_index, source (USER_EXPLICIT | MODEL | SYSTEM
// ...), type (USER_INPUT, PLANNER_RESPONSE, GENERIC, ...), status, created_at, content, input_tokens,
// cache_read_tokens, output_tokens, tool_calls: [{name, args}]}. User steps wrap the typed text in <USER_REQUEST>
// with metadata after it. A model step's tool_calls are tool calls; the step that follows with the tool's output
// (type GENERIC on agy 1.4.12, "Command exited with code 0.\n\nCommand output:\nhi") carries no reference to the
// call, so results are paired in order with the open calls before them (pairing() scans the file, cached by size).
// Step types Longhall does not know become tool calls (name = the type, input = the other fields), so nothing is lost.
import { getIndex, type TranscriptEntry, type Block, TOOL_RESULT_MAX } from '../transcript.mjs';
import { AGY_ANSWER_MARK } from '../hookout.mjs';
import { agyQuestionInput } from './runtime.mjs';

const clip = (s: string, max = TOOL_RESULT_MAX) => (s.length > max ? s.slice(0, max) + `… [+${s.length - max} chars]` : s);
const n0 = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The typed text of a USER_INPUT step: the <USER_REQUEST> body, without the metadata agy appends. */
export function userText(content: string): string {
  const m = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content);
  return (m ? m[1] : content.replace(/<ADDITIONAL_METADATA>[\s\S]*$/, '')).trim();
}

/** "RUN_COMMAND" -> "run_command"; tool names stay recognizable and short. */
const toolName = (type: string) => type.toLowerCase();

const RESERVED = new Set(['step_index', 'source', 'type', 'status', 'created_at', 'content', 'input_tokens', 'cache_read_tokens', 'output_tokens', 'thinking', 'output', 'result', 'error', 'tool_calls']);

/** Id of the i-th tool call of the model step on `line`. */
export const callId = (line: number, i: number) => `agy-call-${line}-${i}`;
const isResultStep = (raw: any) => raw && raw.source !== 'USER_EXPLICIT' && raw.type !== 'USER_INPUT' && raw.type !== 'PLANNER_RESPONSE' && raw.source !== 'SYSTEM' && !(Array.isArray(raw.tool_calls) && raw.tool_calls.length);

/** Pairs result steps with the open tool calls before them, in order: line of the result -> call id. */
export function pairSteps(raws: { line: number; raw: any }[]): Map<number, string> {
  const open: string[] = [];
  const out = new Map<number, string>();
  for (const { line, raw } of raws) {
    if (raw?.type === 'USER_INPUT') { open.length = 0; continue; }
    if (Array.isArray(raw?.tool_calls)) raw.tool_calls.forEach((_: any, i: number) => open.push(callId(line, i)));
    else if (isResultStep(raw) && open.length) out.set(line, open.shift()!);
  }
  return out;
}

const pairCache = new Map<string, { count: number; map: Map<number, string> }>();
/** pairSteps over a whole step log, recomputed when the file grows. */
export function pairing(path: string): Map<number, string> {
  const ix = getIndex(path);
  const c = pairCache.get(path);
  if (c && c.count === ix.count) return c.map;
  const raws: { line: number; raw: any }[] = [];
  for (let ln = 1; ln <= ix.count; ln += 500) ix.readRaw(ln, Math.min(ix.count, ln + 499)).forEach((t, i) => { try { raws.push({ line: ln + i, raw: JSON.parse(t) }); } catch {} });
  const map = pairSteps(raws);
  pairCache.set(path, { count: ix.count, map });
  return map;
}

/**
 * One step (already parsed) as a TranscriptEntry; `line` = line number in the file (from 1); `resultOf` = the tool
 * call this step answers (from pairing()).
 */
export function normalizeAgyStep(raw: any, line: number, resultOf?: string | null): TranscriptEntry {
  const type = typeof raw?.type === 'string' ? raw.type : null;
  const base: TranscriptEntry = { line, uuid: raw?.step_index != null ? `agy-step-${raw.step_index}` : null, parentUuid: null, type: 'other', rawType: type, timestamp: raw?.created_at ?? null, isSidechain: false, blocks: [] };
  const content = typeof raw?.content === 'string' ? raw.content : raw?.content != null ? JSON.stringify(raw.content) : '';
  if (type === 'USER_INPUT') {
    base.type = 'user';
    base.blocks = [{ kind: 'text', text: userText(content) }];
    return base;
  }
  if (type === 'PLANNER_RESPONSE' || (raw?.source === 'MODEL' && !type)) {
    base.type = 'assistant';
    base.messageId = base.uuid;
    const blocks: Block[] = [];
    if (typeof raw.thinking === 'string' && raw.thinking) blocks.push({ kind: 'thinking', text: raw.thinking });
    if (content) blocks.push({ kind: 'text', text: content });
    if (Array.isArray(raw.tool_calls)) raw.tool_calls.forEach((c: any, i: number) => {
      const args = c?.args ?? c?.arguments ?? {};
      // 0.18.29: a question shows like Claude's, with the answer given in the panel
      const ask = c?.name === 'ask_question' ? agyQuestionInput(args) : null;
      blocks.push({ kind: 'tool_use', id: callId(line, i), name: ask ? 'AskUserQuestion' : typeof c?.name === 'string' ? c.name : 'tool', input: ask ?? args });
    });
    base.blocks = blocks;
    if (raw.input_tokens != null || raw.output_tokens != null) base.usage = { input_tokens: n0(raw.input_tokens), cache_read_input_tokens: n0(raw.cache_read_tokens), output_tokens: n0(raw.output_tokens) };
    return base;
  }
  if (raw?.source === 'SYSTEM' || type === 'SYSTEM_MESSAGE' || type === 'ERROR') {
    base.type = 'system';
    base.subtype = type ? type.toLowerCase() : null;
    base.text = clip(content || raw?.error || '', 2000) || type;
    return base;
  }
  if (!type) return base;
  // the output of an earlier tool call: a tool result (in a user entry, as Claude Code transcripts keep them)
  if (resultOf) {
    base.type = 'user';
    const HOOK_DENY = 'tool call denied by pre-tool hook: ';
    if (typeof raw.error === 'string' && raw.error.startsWith(HOOK_DENY)) {
      const reason = raw.error.slice(HOOK_DENY.length);
      const at = reason.indexOf(AGY_ANSWER_MARK);
      let answers: Record<string, string> | null = null;
      if (at >= 0) { try { answers = JSON.parse(reason.slice(at + AGY_ANSWER_MARK.length)); } catch { /* shown as text */ } }
      base.blocks = [answers ? { kind: 'tool_result', toolUseId: resultOf, content: '', isError: false, answers } : { kind: 'tool_result', toolUseId: resultOf, content: clip(reason), isError: true }];
      return base;
    }
    const failed = /exited with code [1-9]/i.test(content) || /ERROR|FAILED|CANCEL/.test(String(raw.status || '')) || !!raw.error;
    base.blocks = [{ kind: 'tool_result', toolUseId: resultOf, content: clip(content || (raw.error ? String(raw.error) : '')), isError: failed }];
    return base;
  }
  // a tool step: call + (when the step carries one) its result in the same entry
  base.type = 'assistant';
  base.messageId = base.uuid;
  const input: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw || {})) if (!RESERVED.has(k)) input[k] = v;
  const id = base.uuid || `agy-${line}`;
  const out = raw.output ?? raw.result ?? (content || null);
  base.blocks = [{ kind: 'tool_use', id, name: toolName(type), input }];
  if (out != null || raw.error || raw.status === 'DONE' || raw.status === 'ERROR' || raw.status === 'CANCELED') {
    const text = typeof out === 'string' ? out : out != null ? JSON.stringify(out) : raw.error ? String(raw.error) : '';
    base.blocks.push({ kind: 'tool_result', toolUseId: id, content: clip(text), isError: !!raw.error || /ERROR|FAILED/.test(String(raw.status || '')) });
  }
  if (raw.input_tokens != null || raw.output_tokens != null) base.usage = { input_tokens: n0(raw.input_tokens), cache_read_input_tokens: n0(raw.cache_read_tokens), output_tokens: n0(raw.output_tokens) };
  return base;
}

export function parseAgyLine(text: string, line: number, resultOf?: string | null): TranscriptEntry {
  try { return normalizeAgyStep(JSON.parse(text), line, resultOf); } catch (e: any) {
    return { line, uuid: null, parentUuid: null, type: 'other', rawType: 'parse-error', timestamp: null, isSidechain: false, blocks: [], text: String(e?.message || e) };
  }
}

export interface AgyHistoryOpts { afterLine?: number; beforeLine?: number; limit?: number; includeNoise?: boolean | 'tech' }
const keep = (e: TranscriptEntry, noise?: boolean | 'tech') => noise ? true : e.type !== 'other';

/** History of a step log (same paging as readHistory: last `limit`, afterLine, beforeLine). */
export function readAgyHistory(path: string, opts: AgyHistoryOpts = {}): { entries: TranscriptEntry[]; nextLine: number; totalLines: number } {
  const ix = getIndex(path);
  const total = ix.count;
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 5000));
  const pr = pairing(path);
  if (opts.afterLine !== undefined && opts.afterLine !== null) {
    const out: TranscriptEntry[] = [];
    let ln = opts.afterLine + 1, last = opts.afterLine;
    while (ln <= total && out.length < limit) {
      const end = Math.min(total, ln + 499);
      const raws = ix.readRaw(ln, end);
      for (let i = 0; i < raws.length && out.length < limit; i++) { const e = parseAgyLine(raws[i], ln + i, pr.get(ln + i)); last = ln + i; if (keep(e, opts.includeNoise)) out.push(e); }
      ln = end + 1;
    }
    return { entries: out, nextLine: last, totalLines: total };
  }
  let end = opts.beforeLine !== undefined && opts.beforeLine !== null ? Math.min(total, opts.beforeLine - 1) : total;
  const rev: TranscriptEntry[] = [];
  while (end >= 1 && rev.length < limit) {
    const start = Math.max(1, end - 499);
    const raws = ix.readRaw(start, end);
    for (let i = raws.length - 1; i >= 0 && rev.length < limit; i--) { const e = parseAgyLine(raws[i], start + i, pr.get(start + i)); if (keep(e, opts.includeNoise)) rev.push(e); }
    end = start - 1;
  }
  rev.reverse();
  return { entries: rev, nextLine: rev.length ? rev[rev.length - 1].line : total, totalLines: total };
}

/** Live tail of a step log (new full lines every intervalMs). A missing file is waited for (new conversation). */
export class AgyFollower {
  private timer: NodeJS.Timeout | null = null;
  private lastLine: number;
  constructor(private path: () => string | null, private onEntry: (e: TranscriptEntry) => void, fromLine?: number, private intervalMs = 500) {
    const p = path();
    this.lastLine = fromLine ?? (p ? getIndex(p).count : 0);
  }
  start() { if (!this.timer) { this.timer = setInterval(() => this.poll(), this.intervalMs); this.timer.unref?.(); } }
  poll() {
    const p = this.path();
    if (!p) return;
    const ix = getIndex(p);
    if (ix.count < this.lastLine) this.lastLine = 0;
    if (ix.count === this.lastLine) return;
    const first = this.lastLine + 1;
    const raws = ix.readRaw(first, ix.count);
    this.lastLine = ix.count;
    const pr = pairing(p);
    raws.forEach((r, i) => { const e = parseAgyLine(r, first + i, pr.get(first + i)); if (e.type !== 'other') this.onEntry(e); });
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}

export interface AgyTokens { input: number; cacheRead: number; output: number; total: number }

/** Token totals of a conversation (model steps) and its first / last step time. */
export function agyUsage(path: string, fallbackModel?: string | null) {
  const costs: CostUsage[] = [];
  const ix = getIndex(path);
  const t: AgyTokens = { input: 0, cacheRead: 0, output: 0, total: 0 };
  let modelSteps = 0, first: string | null = null, last: string | null = null;
  for (let ln = 1; ln <= ix.count; ln += 500) {
    for (const r of ix.readRaw(ln, Math.min(ix.count, ln + 499))) {
      let d: any;
      try { d = JSON.parse(r); } catch { continue; }
      if (typeof d.created_at === 'string') { first = first || d.created_at; last = d.created_at; }
      if (d.input_tokens == null && d.output_tokens == null) continue;
      modelSteps++;
      const model = typeof d.model === 'string' ? d.model : typeof d.model_name === 'string' ? d.model_name : null;
      costBucket(costs, { model: model || fallbackModel || null, estimatedModel: !model && !!fallbackModel, input: n0(d.input_tokens), cached: n0(d.cache_read_tokens), write: 0, output: n0(d.output_tokens), prompt: n0(d.input_tokens), requests: 1 });
      t.input += n0(d.input_tokens); t.cacheRead += n0(d.cache_read_tokens); t.output += n0(d.output_tokens);
    }
  }
  t.total = t.input + t.output;
  return { costs, tokens: t, steps: ix.count, modelSteps, first, last };
}
