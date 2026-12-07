// A session stopped because its plan limit or credits ran out (0.18.34), in one shape for every tool: Claude Code writes
// it to the transcript, Codex to the rollout, Antigravity only to its terminal screen. The hub adds the reset time from
// the plan limits and takes the stop away once a newer reading shows the limit is free again.
export type LimitStopKind = 'credits' | 'limit';
export interface LimitStop { kind: LimitStopKind; message: string; at: string | null; provider: 'anthropic' | 'openai' | 'google'; resetsAt?: string | null }

const CREDITS = /credits? balance is too low|out of (?:[a-z]+ )?credits|insufficient[_ ]quota/i;
const LIMIT = /you(?:'|\u2019)?ve hit your\b.*\blimit|usage limit (?:reached|exceeded)|quota (?:exceeded|exhausted)|resource has been exhausted|out of extra usage/i;

export function limitStopKind(text: string | null | undefined): LimitStopKind | null {
  const t = String(text || '');
  return CREDITS.test(t) ? 'credits' : LIMIT.test(t) ? 'limit' : null;
}
