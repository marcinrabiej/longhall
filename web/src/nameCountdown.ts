// The countdown of the naming prompt after a /clear ("Keep name (9s)"). It runs on the wall clock from the moment the
// prompt is first shown for that clear, outside the component: leaving the session, hiding the window or the app, and
// coming back do not restart it, and when it ends while the prompt is not on the screen, the "keep name" still goes out.
// Typing a name or clicking a button of the prompt stops it for good (for that clear).

/** How long the suggestion after a /clear stays before it dismisses itself (keeps the name). */
export const AUTO_KEEP_MS = 9000;

type Entry = { deadline: number; stopped: boolean; fired: boolean; timer: ReturnType<typeof setTimeout> | null; onExpire: () => void };
const entries = new Map<string, Entry>();

/** One countdown per clear: a new /clear (a new `cleared.at`) starts a new one. */
export const countdownKey = (machine: string, sessionId: string, clearedAt?: string | null) => `${machine}\n${sessionId}\n${clearedAt || ''}`;

/**
 * Starts the countdown of a clear (only the first call per key does; later calls, e.g. after the view is opened again,
 * keep the original deadline) and returns its state. `onExpire` runs once at the deadline, mounted or not.
 */
export function startCountdown(key: string, onExpire: () => void, now = Date.now(), ms = AUTO_KEEP_MS): { deadline: number; stopped: boolean } {
  let e = entries.get(key);
  if (!e) {
    for (const [k, old] of entries) if (now - old.deadline > 3600e3) entries.delete(k);
    e = { deadline: now + ms, stopped: false, fired: false, timer: null, onExpire };
    entries.set(key, e);
    const entry = e;
    entry.timer = setTimeout(() => expire(key), Math.max(0, entry.deadline - now));
  }
  return { deadline: e.deadline, stopped: e.stopped };
}

/** Whole seconds left (rounded up), 0 once the deadline passed. */
export function secondsLeft(deadline: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/** Runs the expiry of a countdown now, once (the timer, or the view noticing a passed deadline first). */
export function expire(key: string): void {
  const e = entries.get(key);
  if (!e || e.stopped || e.fired) return;
  e.fired = true;
  if (e.timer) { clearTimeout(e.timer); e.timer = null; }
  e.onExpire();
}

/** The user took over the prompt (typed, clicked): no automatic dismiss for this clear any more. */
export function stopCountdown(key: string): void {
  const e = entries.get(key);
  if (!e) return;
  e.stopped = true;
  if (e.timer) { clearTimeout(e.timer); e.timer = null; }
}

/** Tests: forget every countdown. */
export function resetCountdowns(): void {
  for (const e of entries.values()) if (e.timer) clearTimeout(e.timer);
  entries.clear();
}
