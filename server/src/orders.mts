// Orders board: statuses, automatic transitions from session state, first-message template, report detection.
// Pure functions (tested in test/orders.test.mts). The service with the database and the hub: ordersvc.mts.
import { LEGACY_STATUS } from './db.mjs';

export const STATUSES = ['new', 'in_progress', 'waiting', 'review', 'done', 'cancelled'] as const;
export type OrderStatus = typeof STATUSES[number];
export const STATUS_LABEL: Record<OrderStatus, string> = {
  new: 'New', in_progress: 'In progress', waiting: 'Waiting for you', review: 'To review', done: 'Done', cancelled: 'Cancelled',
};
/** Statuses in which an order follows the state of its session. */
export const TRACKED: OrderStatus[] = ['in_progress', 'waiting', 'review'];
export const TERMINAL: OrderStatus[] = ['done', 'cancelled'];
export const CREATED_BY = ['user', 'dispatcher', 'routine'] as const;

/**
 * Status input: current values pass through, the Polish values from before 0.8.0 are accepted as aliases for one
 * version (0.8.x). Anything else is returned unchanged (and rejected by the caller's validation).
 */
export function normalizeStatus(s: string): string {
  const v = String(s ?? '').trim();
  return LEGACY_STATUS[v] ?? v;
}

/** createdBy input: one of CREATED_BY, otherwise null (callers default to `user`, which also covers the legacy personal name). */
export function normalizeCreatedBy(s: unknown): string | null {
  const v = String(s ?? '');
  return (CREATED_BY as readonly string[]).includes(v) ? v : null;
}

export interface SessionObs {
  /** session state from the tree: working | waiting | permission | idle | ended | unknown */
  state: string;
  /** pending permission requests of this session */
  pending: number;
  /** final report from the last turn (null = none) */
  report: string | null;
  /** whether the session has worked at least once since the order started (avoids "waiting" right after start, before the brief arrives) */
  seenWorking: boolean;
  /**
   * the turn after the brief ended (Stop hook after the order started, or an end_turn reply after the last user message
   * in the transcript) - proof of work even when a fast turn (a few seconds) fell between two state polls
   */
  turnEnded?: boolean;
  /** a TUI dialog is open without a Longhall card (e.g. the request expired) - waiting for the user */
  dialog?: boolean;
}

/**
 * Automatic status transition from the session state. null = no change.
 * - permission request (also AskUserQuestion) -> waiting
 * - session working -> in_progress (also after the user adds something to an order under review)
 * - turn ended with the role report -> review; without a report -> waiting (question in the text, interruption)
 * - session ended without a report -> waiting
 * new, done and cancelled never change on their own.
 */
export function autoTransition(status: OrderStatus, o: SessionObs): { status: OrderStatus; reason: string } | null {
  if (!TRACKED.includes(status)) return null;
  const to = (s: OrderStatus, reason: string) => (s === status ? null : { status: s, reason });
  if (o.pending > 0 || o.state === 'permission') return to('waiting', 'permission request');
  if (o.dialog && o.state !== 'ended') return to('waiting', 'TUI dialog open');
  if (o.state === 'working') return to('in_progress', 'session working');
  if (o.state === 'idle' || o.state === 'waiting') {
    // a report in the last turn is proof of work by itself (a fast turn may never have shown "working")
    if (o.report) return to('review', 'final report');
    if (!o.seenWorking && !o.turnEnded) return null;
    if (status === 'review') return null;
    return to('waiting', 'session waiting for a reply');
  }
  if (o.state === 'ended') {
    if (o.report) return to('review', 'final report');
    if (status === 'review') return null;
    return to('waiting', 'session ended without a report');
  }
  return null;
}

/** Manual move: any status, but in_progress and waiting only for an order that has a session. `to` must be normalized. */
export function checkMove(o: { status: string; session_id: string | null }, to: string): string | null {
  if (!(STATUSES as readonly string[]).includes(to)) return `status: one of ${STATUSES.join(', ')}`;
  if ((to === 'in_progress' || to === 'waiting') && !o.session_id) return 'order has no session - start it first';
  return null;
}

export interface PromptOrder { id: number; title: string; brief: string; role: string | null; machine: string; cwd: string; created_by: string; task_url?: string | null }

/** First message of an order session: number, title, brief and a request for the role's final report with a marker heading. */
export function orderPrompt(o: PromptOrder, opts: { reportMarker?: string; worktree?: boolean } = {}): string {
  const marker = opts.reportMarker || '## Report';
  const who = o.created_by === 'dispatcher' ? 'the dispatcher on behalf of the user' : o.created_by === 'routine' ? 'a Longhall routine' : 'the user';
  const lines = [
    `# Longhall order #${o.id}: ${o.title}`,
    '',
    `Requested by: ${who}. Machine: ${o.machine}. Directory: \`${o.cwd}\`.${o.role ? ` Role: ${o.role}.` : ''}`,
  ];
  if (opts.worktree) lines.push('You are working in a separate git worktree created by Longhall (the session\'s current directory under `.longhall-worktrees/`, detached HEAD - create your own branch). Leave the main repo directory alone: other sessions may be working in it.');
  if (o.task_url) lines.push(`External task this order came from: ${o.task_url} (for reference only).`);
  lines.push('', '## Brief', '', o.brief.trim(), '', '## Order rules', '',
    '- This is an order from the Longhall board. The user follows it in the panel and answers permission requests and questions from there.',
    '- Do the work in this session, with subagents where useful. Do not ask for more sessions or orders and do not hand the work to another session unless the brief says so.',
    '- When the outcome depends on a decision, ask with the AskUserQuestion tool (one question, concrete options). Make minor decisions yourself and list them in the report.',
    `- At the end, write the final report${o.role ? ' of your role' : ''} as your last message. Start it with the heading \`${marker}\` - Longhall uses it to recognize that the order is ready for review.`);
  return lines.join('\n');
}

/** Transcript entry as returned by the agent (TranscriptEntry, docs/architecture.md). */
interface Entry { type: string; isSidechain?: boolean; isMeta?: boolean; model?: string | null; stopReason?: string | null; blocks?: { kind: string; text?: string }[] }

/**
 * Report from the last turn: assistant texts (main thread) after the last real user message; returns the text from the
 * marker (e.g. "## Report") in the last block that contains it, or null. lastText = the last assistant text.
 */
export function findReport(entries: Entry[], marker = '## Report'): { report: string | null; lastText: string | null; ended: boolean } {
  const texts: string[] = [];
  // ended: the last main-thread assistant message after the last user message has stop_reason end_turn
  let ended = false, sawAssistant = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.isSidechain) continue;
    const blocks = e.blocks || [];
    if (e.type === 'user' && !e.isMeta && blocks.some(b => b.kind === 'text' && (b.text || '').trim())) break;
    if (e.type === 'assistant' && e.model !== '<synthetic>') {
      if (!sawAssistant) { sawAssistant = true; ended = e.stopReason === 'end_turn'; }
      for (let j = blocks.length - 1; j >= 0; j--) if (blocks[j].kind === 'text' && blocks[j].text?.trim()) texts.push(blocks[j].text!);
    }
  }
  const lastText = texts[0] ?? null;
  for (const t of texts) {
    const i = t.indexOf(marker);
    if (i >= 0) return { report: t.slice(i).trim(), lastText, ended };
  }
  return { report: null, lastText, ended };
}

/** Name of an order session (the agent derives the tmux session longhall-order-<id>-... from this name). */
export function orderSessionName(o: { id: number; title: string }, attempt = 1): string {
  const base = `Order ${o.id}${attempt > 1 ? `.${attempt}` : ''} - ${o.title}`;
  return base.length > 60 ? base.slice(0, 59).trimEnd() + '…' : base;
}

export function orderView(row: any) {
  if (!row) return null;
  const j = (s: string | null) => { if (!s) return null; try { return JSON.parse(s); } catch { return null; } };
  return {
    id: row.id, title: row.title, brief: row.brief, role: row.role, machine: row.machine, cwd: row.cwd,
    model: row.model, effort: row.effort, permissionMode: row.permission_mode,
    worktreeMode: row.worktree_mode === null || row.worktree_mode === undefined ? null : !!row.worktree_mode,
    profile: row.profile ?? null,
    status: row.status as OrderStatus, statusLabel: STATUS_LABEL[row.status as OrderStatus] || row.status,
    sessionId: row.session_id, sessionCwd: row.session_cwd, worktree: row.worktree,
    result: row.result, resultAt: row.result_at, links: j(row.links) || [], taskUrl: row.task_url ?? null,
    createdBy: row.created_by, actor: row.actor, test: !!row.test, usage: j(row.usage), lastState: row.last_state, error: row.error,
    routineId: row.routine_id ?? null, timeoutAt: row.timeout_at ?? null,
    createdAt: row.created_at, updatedAt: row.updated_at, startedAt: row.started_at, closedAt: row.closed_at,
  };
}
export type OrderView = NonNullable<ReturnType<typeof orderView>>;
