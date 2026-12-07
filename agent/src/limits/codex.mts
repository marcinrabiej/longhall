// OpenAI plan limits through Codex (0.13.0): every rate-limit snapshot - the app-server's `account/rateLimits/read`
// (`rateLimitsByLimitId`, fallback `rateLimits`) and `account/rateLimits/updated`, and the `rate_limits` of rollout
// `token_count` events on every host - becomes one reading per window (primary, secondary). Reading these never starts
// a model turn.
import { LimitReading, slug, windowKind, clampPct } from './model.mjs';
import { normalizeLimit, CodexLimit } from '../codex/rollout.mjs';

/** "weekly" / "5-hour" / "N-minute" for a window length. */
export function windowWord(minutes: number | null): string {
  if (minutes === 10080) return 'weekly';
  if (minutes === 300) return '5-hour';
  if (!minutes) return '';
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

/**
 * Readings of one Codex snapshot (raw snake_case / camelCase or already normalized). `key` = the map key of
 * rateLimitsByLimitId (else the snapshot's limitId, else "codex"); ids `openai:<key>:primary|secondary`.
 */
export function codexSnapshotReadings(snap: any, key: string | null, ctx: { kind: 'codex-rollout' | 'codex-appserver'; machine: string; at: string; account?: string | null; sessionId?: string | null }): LimitReading[] {
  // normalized readings (CodexLimit) carry `reached`; raw snapshots carry rate_limit_reached_type / rateLimitReachedType
  const n: CodexLimit | null = snap && typeof snap === 'object' && 'reached' in snap ? snap : normalizeLimit(snap);
  if (!n) return [];
  const id = key || n.limitId || 'codex';
  const name = (snap?.limit_name ?? snap?.limitName ?? n.limitName ?? null) || (id === 'codex' ? 'Codex' : id);
  const out: LimitReading[] = [];
  for (const [slot, w] of [['primary', n.primary], ['secondary', n.secondary]] as const) {
    if (!w || typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) continue;
    const word = windowWord(w.windowMinutes);
    out.push({
      provider: 'openai', account: ctx.account ?? null, tool: 'codex', limitId: `openai:${slug(id) || 'codex'}:${slot}`,
      label: `${name}${word ? ` ${word}` : ''} limit`, group: null, models: [],
      window: { minutes: w.windowMinutes ?? null, kind: windowKind(w.windowMinutes ?? null) }, usedPct: clampPct(w.usedPercent), resetsAt: w.resetsAt,
      source: { kind: ctx.kind, machine: ctx.machine, sessionId: ctx.sessionId ?? null }, at: ctx.at, plan: n.planType ?? null,
    });
  }
  return out;
}

/** Readings of an app-server `account/rateLimits/read` response: every entry of rateLimitsByLimitId, else rateLimits. */
export function codexAppServerReadings(resp: { rateLimits?: any; rateLimitsByLimitId?: Record<string, any> | null }, ctx: { machine: string; at: string; account?: string | null }): LimitReading[] {
  const by = resp?.rateLimitsByLimitId && typeof resp.rateLimitsByLimitId === 'object' ? Object.entries(resp.rateLimitsByLimitId) : [];
  const out: LimitReading[] = [];
  if (by.length) for (const [k, v] of by) out.push(...codexSnapshotReadings(v, k, { kind: 'codex-appserver', ...ctx }));
  else if (resp?.rateLimits) out.push(...codexSnapshotReadings(resp.rateLimits, null, { kind: 'codex-appserver', ...ctx }));
  return out;
}
