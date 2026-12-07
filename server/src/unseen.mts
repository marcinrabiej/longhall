// 0.23.32: "finished, not seen yet" marks of the sidebar dots, kept on the hub so every browser shows the same.
// A session that stops working gets the mark; opening it (POST /api/seen) or new work takes it away.

export interface UnseenMarks { busy: string[]; unseen: string[] }

/**
 * The marks after a new session list of a machine; the same object when nothing changes (no write). Work = a running turn
 * or background agents; finished = idle or waiting for the next message. A permission prompt and an unknown state (an
 * agent restart) are in between: they change nothing. Subagent threads, ended and vanished sessions have no mark.
 */
export function trackUnseen(prev: UnseenMarks, sessions: { sessionId: string; state?: string; parentId?: string | null; background?: unknown }[]): UnseenMarks {
  const busy: string[] = [], unseen: string[] = [];
  for (const s of sessions) {
    const id = s.sessionId;
    if (s.parentId || s.state === 'ended') continue;
    const wasBusy = prev.busy.includes(id);
    if (s.state === 'working' || (Array.isArray(s.background) && s.background.length > 0)) busy.push(id);
    else if (s.state === 'idle' || s.state === 'waiting') { if (wasBusy || prev.unseen.includes(id)) unseen.push(id); }
    else { if (wasBusy) busy.push(id); if (prev.unseen.includes(id)) unseen.push(id); }
  }
  const same = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));
  return same(busy, prev.busy) && same(unseen, prev.unseen) ? prev : { busy, unseen };
}
