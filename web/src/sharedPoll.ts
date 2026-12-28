// 0.29.8: one value fetched for every component that shows it - one fetch per interval and one per burst of events
// (debounced), whatever the number of mounted subscribers; the timer runs only while someone listens.

export interface SharedPoll<T> {
  /** Adds a listener (called with every new value, at once with the last one); returns the unsubscribe. */
  subscribe(fn: (v: T) => void): () => void;
  /** A burst of events (notify, routine changes): one fetch `debounceMs` after the last of them. */
  poke(): void;
  get(): T;
}

export interface SharedPollOpts<T> {
  initial: T; load: () => Promise<T>; intervalMs: number; debounceMs: number;
  /** listen to the events that call poke() while subscribed; returns the off */
  events?: (poke: () => void) => () => void;
  timers?: { setInterval: typeof setInterval; clearInterval: typeof clearInterval; setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
}

export function sharedPoll<T>(o: SharedPollOpts<T>): SharedPoll<T> {
  // the browser's timer functions must not be called as methods of another object ("Illegal invocation"): wrapped
  const t = o.timers ?? {
    setInterval: ((f: () => void, ms: number) => setInterval(f, ms)) as typeof setInterval, clearInterval: ((h: any) => clearInterval(h)) as typeof clearInterval,
    setTimeout: ((f: () => void, ms: number) => setTimeout(f, ms)) as typeof setTimeout, clearTimeout: ((h: any) => clearTimeout(h)) as typeof clearTimeout,
  };
  const subs = new Set<(v: T) => void>();
  let value = o.initial, timer: ReturnType<typeof setInterval> | null = null, soon: ReturnType<typeof setTimeout> | null = null;
  let offEvents: (() => void) | null = null, inFlight = false, again = false;
  const fetchNow = () => {
    if (inFlight) { again = true; return; }
    inFlight = true;
    o.load().then(v => { value = v; for (const fn of subs) fn(v); }, () => {}).finally(() => { inFlight = false; if (again && subs.size) { again = false; fetchNow(); } });
  };
  const poke = () => { if (!subs.size) return; if (soon) t.clearTimeout(soon); soon = t.setTimeout(() => { soon = null; fetchNow(); }, o.debounceMs); };
  return {
    get: () => value,
    poke,
    subscribe(fn) {
      subs.add(fn);
      fn(value);
      if (subs.size === 1) {
        fetchNow();
        timer = t.setInterval(fetchNow, o.intervalMs);
        offEvents = o.events ? o.events(poke) : null;
      }
      return () => {
        if (!subs.delete(fn) || subs.size) return;
        if (timer) t.clearInterval(timer);
        if (soon) t.clearTimeout(soon);
        timer = soon = null; again = false;
        offEvents?.(); offEvents = null;
      };
    },
  };
}
