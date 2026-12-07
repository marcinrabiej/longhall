// Event log of Codex threads Longhall runs (0.16.3): the counterpart of the terminal screen of Claude Code and
// Antigravity sessions. A Codex thread has no terminal (it lives in Longhall's app-server), so the panel shows what
// the app-server reported for it instead - turns, commands with exit codes, file changes, tool calls, approvals,
// errors - plus Longhall's own actions on it (message sent, interrupt, settings, restart, close, clear). One text file
// per thread under <stateDir>/codex/logs, capped (the oldest part is dropped), so it survives agent restarts.
// Only short summaries are logged: no command output, no diffs, no message texts beyond a one-line preview.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 512 << 10;
const KEEP_BYTES = 256 << 10;
const ID_RE = /^[0-9a-zA-Z_-]{6,80}$/;

/** One line, at most `n` characters ("…" when cut). */
export function oneLine(v: unknown, n = 160): string {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

const dur = (ms: unknown) => typeof ms === 'number' && Number.isFinite(ms) ? ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s` : null;
const cmdText = (c: unknown) => Array.isArray(c) ? c.join(' ') : c;

/** A thread item (item/started, item/completed) as one log line; null for items not worth a line. */
export function describeItem(phase: 'started' | 'completed', it: any): string | null {
  if (!it || typeof it !== 'object') return null;
  const st = it.status && it.status !== 'completed' && it.status !== 'inProgress' ? ` [${it.status}]` : '';
  switch (it.type) {
    case 'commandExecution':
      if (phase === 'started') return `$ ${oneLine(cmdText(it.command), 200)}${it.cwd ? `   (in ${it.cwd})` : ''}`;
      return `  exit ${it.exitCode ?? '?'}${dur(it.durationMs) ? ` · ${dur(it.durationMs)}` : ''}${st}`;
    case 'fileChange': {
      if (phase === 'started') return null;
      const ch: any[] = Array.isArray(it.changes) ? it.changes : [];
      const kind = (k: any) => typeof k === 'string' ? k : k?.type || '?';
      return `files: ${ch.slice(0, 8).map(c => `${kind(c.kind)} ${c.path}`).join(', ') || '(none)'}${ch.length > 8 ? ` +${ch.length - 8} more` : ''}${st}`;
    }
    case 'mcpToolCall':
      if (phase === 'started') return `tool ${it.server}.${it.tool}`;
      return `  tool ${it.server}.${it.tool} ${it.error ? `error: ${oneLine(it.error?.message ?? it.error, 120)}` : 'done'}${dur(it.durationMs) ? ` · ${dur(it.durationMs)}` : ''}`;
    case 'dynamicToolCall':
      if (phase === 'started') return `tool ${it.namespace ? `${it.namespace}.` : ''}${it.tool}`;
      return `  tool ${it.tool} ${it.success === false ? 'failed' : 'done'}${dur(it.durationMs) ? ` · ${dur(it.durationMs)}` : ''}`;
    case 'collabAgentToolCall': return phase === 'started' ? `subagent ${it.tool}${it.model ? ` (${it.model})` : ''}` : null;
    case 'webSearch': return phase === 'started' ? `web search${it.query ? `: ${oneLine(it.query, 120)}` : ''}` : null;
    case 'imageView': return phase === 'started' ? `image ${it.path ?? ''}` : null;
    case 'agentMessage': return phase === 'completed' && it.text ? `answer: ${oneLine(it.text, 140)}` : null;
    case 'plan': return phase === 'completed' && it.text ? `plan: ${oneLine(it.text, 140)}` : null;
    case 'contextCompaction': return phase === 'completed' ? 'context compacted' : null;
    case 'enteredReviewMode': return 'review mode on';
    case 'exitedReviewMode': return 'review mode off';
    default: return null; // userMessage (logged as "message sent"), reasoning, hook prompts, function outputs
  }
}

/** An app-server notification for a thread as one log line; null for the ones not logged. */
export function describeNotification(method: string, p: any): string | null {
  switch (method) {
    case 'turn/started': return `── turn started${p?.turn?.id ? ` (${String(p.turn.id).slice(0, 8)})` : ''}`;
    case 'turn/completed': {
      const t = p?.turn || {};
      const err = t.error?.message ? ` - ${oneLine(t.error.message, 160)}` : '';
      return `── turn ${t.status || 'completed'}${dur(t.durationMs) ? ` · ${dur(t.durationMs)}` : ''}${err}`;
    }
    case 'item/started': return describeItem('started', p?.item);
    case 'item/completed': return describeItem('completed', p?.item);
    case 'error': return `error${p?.willRetry ? ' (retrying)' : ''}: ${oneLine(p?.error?.message ?? p?.message ?? 'unknown', 200)}`;
    case 'thread/compacted': return 'context compacted';
    case 'thread/status/changed': {
      const s = p?.status;
      if (s?.type === 'systemError') return 'thread status: systemError';
      if (s?.type === 'active' && (s.activeFlags || []).includes('waitingOnApproval')) return 'waiting for approval in the panel';
      return null;
    }
    default: return null;
  }
}

export class CodexEventLog {
  constructor(private dir: string, private now: () => Date = () => new Date()) {}

  private path(threadId: string): string | null { return ID_RE.test(threadId) ? join(this.dir, `${threadId}.log`) : null; }

  private lastDay = new Map<string, string>();
  private dayOfTail(p: string): string {
    try { const m = [...readFileSync(p, 'utf8').slice(-KEEP_BYTES).matchAll(/^\[(\d{4}-\d{2}-\d{2})\]$/gm)].pop(); return m ? m[1] : ''; } catch { return ''; }
  }

  /** Appends a line ("HH:MM:SS  text"; a "[YYYY-MM-DD]" header when the day changes); never throws. */
  add(threadId: string, text: string) {
    const p = this.path(threadId);
    if (!p || !text) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      const d = this.now();
      const day = d.toISOString().slice(0, 10);
      if (!this.lastDay.has(threadId)) this.lastDay.set(threadId, this.dayOfTail(p));
      const prefix = this.lastDay.get(threadId) !== day ? `[${day}]\n` : '';
      this.lastDay.set(threadId, day);
      const t = d.toISOString().slice(11, 19);
      appendFileSync(p, prefix + text.split('\n').map((l, i) => `${i ? '          ' : `${t}  `}${l}`).join('\n') + '\n');
      if (statSync(p).size > MAX_BYTES) {
        const buf = readFileSync(p);
        const cut = buf.indexOf(10, buf.length - KEEP_BYTES);
        writeFileSync(p, '[older entries dropped]\n' + buf.subarray(cut + 1).toString('utf8'));
      }
    } catch {}
  }

  /** The last `lines` lines (with the day header above them), '' when nothing was logged. */
  tail(threadId: string, lines = 200): string {
    const p = this.path(threadId);
    if (!p || !existsSync(p)) return '';
    let text = '';
    try { text = readFileSync(p, 'utf8'); } catch { return ''; }
    const all = text.replace(/\n$/, '').split('\n');
    const n = Math.max(1, Math.min(2000, lines | 0 || 200));
    const out = all.slice(-n);
    if (all.length > n && !/^\[\d{4}-\d{2}-\d{2}\]$/.test(out[0])) {
      for (let i = all.length - n - 1; i >= 0; i--) if (/^\[\d{4}-\d{2}-\d{2}\]$/.test(all[i])) { out.unshift(all[i]); break; }
    }
    return out.join('\n');
  }
}
