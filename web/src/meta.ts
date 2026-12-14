// Composer footer (0.15.3): queued live changes, context usage and background agents of a session.
// Pure functions without React and without value imports (tests: web/test/meta.test.ts, node --test).
import type { SessionNode, PendingChanges, BackgroundTask } from './types';

/** The machine's agent queues model / effort / mode picks on a working session (applied when the turn ends). */
export function canQueueSet(info: any): boolean {
  return Array.isArray(info?.features) && info.features.includes('set-queue');
}

/** 0.15.7: the machine's agent queues a rename of a working session too (typed with /rename when the turn ends). */
export function canQueueRename(info: any): boolean {
  return Array.isArray(info?.features) && info.features.includes('rename-queue');
}

/** Value of a setting as the panel shows it: the queued pick (marked `pending`) before the live value. */
export function settingView(s: Pick<SessionNode, 'pendingSet'>, key: keyof PendingChanges, live: string): { value: string; pending: boolean; failed: boolean } {
  const q = s.pendingSet?.changes?.[key];
  const f = s.pendingSet?.failed?.changes?.[key];
  if (q) return { value: q, pending: true, failed: false };
  return { value: live, pending: false, failed: !!f };
}

/** Tooltip of a queued setting: when it applies, and why it still waits when that is not the running turn. */
export function pendingTitle(what: string, waiting: string | null | undefined): string {
  const base = `${what} - applies when the current turn ends`;
  if (!waiting || /is (working|permission)/.test(waiting)) return base;
  return `${base} (waiting: ${waiting})`;
}

/** Number tokens, short: 182k, 1.2M, 950 */
export function kTok(n: number): string {
  if (n >= 1e6) { const m = n / 1e6; return `${m >= 10 || Number.isInteger(m) ? Math.round(m) : m.toFixed(1)}M`; }
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}

export interface ContextView { used: number; size: number; pct: number; exact: boolean; source: string; title: string }

/**
 * Context usage of a session for the ring next to the composer.
 * 1. exact: Claude Code's status line (`context_window`: tokens of the last request and the window size) or the Codex
 *    rollout's last token count against its `model_context_window`;
 * 2. otherwise the prompt-cache reading (input + cache read + cache write of the last main-thread request) against an
 *    assumed window: a size the status line reported for the same model elsewhere, 1M for a `[1m]` model or once the
 *    context is over 200k, else 200k - said in the tooltip.
 * null = unknown (the ring is hidden).
 */
export function contextView(s: Pick<SessionNode, 'context' | 'model' | 'configuredModel' | 'tool'>, cacheTokens: number | null | undefined, knownSize?: number | null): ContextView | null {
  const c = s.context;
  if (c && typeof c.used === 'number' && typeof c.size === 'number' && c.size > 0) {
    const pct = typeof c.pct === 'number' ? c.pct : (c.used / c.size) * 100;
    const src = c.source === 'codex' ? 'Codex token count' : 'Claude Code status line';
    return { used: c.used, size: c.size, pct, exact: true, source: c.source, title: `Context ${kTok(c.used)} / ${kTok(c.size)} (${Math.round(pct)}%) - from the ${src}` };
  }
  if (s.tool === 'codex' || s.tool === 'antigravity') return null;
  if (typeof cacheTokens !== 'number' || cacheTokens <= 0) return null;
  const model = `${s.configuredModel || ''} ${s.model || ''}`.toLowerCase();
  const size = (typeof c?.size === 'number' && c.size > 0 ? c.size : null) || (knownSize && knownSize > 0 ? knownSize : null)
    || (model.includes('[1m]') || cacheTokens > 200_000 ? 1_000_000 : 200_000);
  const assumed = !(typeof c?.size === 'number' && c.size > 0) && !(knownSize && knownSize > 0);
  const pct = (cacheTokens / size) * 100;
  return { used: cacheTokens, size, pct, exact: false, source: 'cache', title: `Context ${kTok(cacheTokens)} / ${kTok(size)} (${Math.round(pct)}%) - from the last request in the transcript${assumed ? `; window assumed (${kTok(size)})` : ''}` };
}

/**
 * 0.18.17: above this the coordinator (Jarl) re-reads a large context on every turn - the panel warns.
 * The Jarl role compacts at the same size (longhall.json autoCompactWindow) once its session is restarted.
 */
export const COORDINATOR_CONTEXT_WARN = 250_000;
export function coordinatorContextWarn(s: Pick<SessionNode, 'role'>, c: ContextView | null): boolean {
  return s.role === 'jarl' && !!c && c.used > COORDINATOR_CONTEXT_WARN;
}

/** Window sizes the status line reported per model (any session of the machine) - for sessions without a reading. */
export function knownWindows(sessions: Pick<SessionNode, 'context' | 'model'>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sessions) if (s.model && s.context && typeof s.context.size === 'number' && s.context.size > 0 && s.context.source === 'statusline') out.set(s.model.toLowerCase(), s.context.size);
  return out;
}

/** 0.23.35: "1 agent", "2 shells", "1 agent, 1 shell" - agents first, the rest in the order it is listed */
export function backgroundCount(bg: BackgroundTask[] | undefined): string {
  const n = new Map<string, number>();
  for (const b of bg ?? []) n.set(b.kind, (n.get(b.kind) ?? 0) + 1);
  return [...n].map(([k, c]) => `${c} ${k}${c === 1 ? '' : 's'}`).join(', ');
}

/**
 * 0.27.4: the panel offers "Stop background work" for a Claude Code session between turns that still runs shells,
 * tasks or agents in the background, when its agent can drive the task list (feature "stop-background"). During a
 * turn the Stop button (Escape) comes first; a dialog or a permission request is answered first.
 */
export function canStopBackground(s: { tool?: string | null; state: string; background?: BackgroundTask[] | null }, features: string[] | null | undefined): boolean {
  if (s.tool && s.tool !== 'claude') return false;
  if (s.state === 'working' || s.state === 'permission' || s.state === 'ended') return false;
  return !!s.background?.length && !!features?.includes('stop-background');
}

/** Synthetic example: "1 agent working · general-purpose: Reviewing fixture output · 2m" */
export function backgroundSummary(bg: BackgroundTask[] | undefined, max = 38): string | null {
  if (!bg?.length) return null;
  const first = bg[0];
  const label = first.label.length > max ? `${first.label.slice(0, max - 1).trimEnd()}…` : first.label;
  const t = first.elapsedSec != null ? durShort(first.elapsedSec) : first.elapsed;
  const head = `${backgroundCount(bg)} ${bg.every(b => b.kind === 'agent') ? 'working' : 'in the background'}`;
  if (first.kind !== 'agent') return head;
  return [head, label ? `${first.name}: ${label}` : first.name, t].filter(Boolean).join(' · ');
}

/** 505 s -> "8m", 3723 s -> "1h 2m", 40 s -> "40s" */
export function durShort(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
