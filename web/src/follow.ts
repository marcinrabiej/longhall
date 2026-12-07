// 0.23.37: does the shown conversation keep up with the session? The session list (a separate message of the hub) carries
// the time of the newest entry in the transcript; a conversation whose own newest entry stays older has lost its stream.

/** How long the conversation may stay behind before it asks (the stream normally delivers within half a second). */
export const FOLLOW_CHECK_MS = 3000;

/** Time of the newest entry (ms), 0 when none has one. */
export function newestAt(entries: Iterable<{ timestamp?: string | null }>): number {
  let max = 0;
  for (const e of entries) { const t = e.timestamp ? Date.parse(e.timestamp) : NaN; if (t > max) max = t; }
  return max;
}

/** The session wrote something newer than the newest entry shown. */
export function behind(lastActivity: string | null | undefined, newest: number): boolean {
  const t = lastActivity ? Date.parse(lastActivity) : NaN;
  return Number.isFinite(t) && newest > 0 && t > newest;
}
