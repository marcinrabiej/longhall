// Results of the hub's write calls kept for a while (0.16.12). The hub sends a `cid` with every write call; when its
// connection to the agent breaks while the call runs (a stalled tunnel, a missed ping), it asks for the result after
// the reconnect (rpc.results) instead of reporting an error for something the agent carried out - an error made the
// dispatcher repeat it (a second order, 6.11.2026). Bounded: 15 minutes, 500 calls, results over 256 kB not kept.

export const CALL_KEEP_MS = 15 * 60_000;
const MAX_CALLS = 500;
const MAX_RESULT = 256 << 10;

type Entry = { method: string; state: 'running' | 'done'; at: number; result?: any; error?: { code: number; message: string; data?: any }; tooBig?: boolean };

export class CallLog {
  private m = new Map<string, Entry>();
  constructor(private now = () => Date.now()) {}

  start(cid: string, method: string) { this.prune(); this.m.set(cid, { method, state: 'running', at: this.now() }); }

  done(cid: string, out: { result?: any; error?: { code: number; message: string; data?: any } }) {
    const e = this.m.get(cid);
    if (!e) return;
    e.state = 'done';
    e.at = this.now();
    if (out.error) { e.error = out.error; return; }
    let size = 0;
    try { size = JSON.stringify(out.result ?? null).length; } catch { size = Infinity; }
    if (size > MAX_RESULT) e.tooBig = true; else e.result = out.result ?? null;
  }

  /** The known ones: running, or done with the result (an error, or a note that the result was too big to keep). */
  results(cids: string[]): Record<string, any> {
    this.prune();
    const out: Record<string, any> = {};
    for (const cid of cids.slice(0, 200)) {
      const e = this.m.get(cid);
      if (!e) continue;
      if (e.state === 'running') out[cid] = { state: 'running', method: e.method };
      else if (e.error) out[cid] = { state: 'done', method: e.method, error: e.error };
      else if (e.tooBig) out[cid] = { state: 'done', method: e.method, result: { ok: true, note: 'carried out; the result was too big to keep' } };
      else out[cid] = { state: 'done', method: e.method, result: e.result };
    }
    return out;
  }

  private prune() {
    const min = this.now() - CALL_KEEP_MS;
    for (const [k, e] of this.m) if (e.state === 'done' && e.at < min) this.m.delete(k);
    while (this.m.size > MAX_CALLS) this.m.delete(this.m.keys().next().value!);
  }
}

/**
 * Event loop watchdog: a timer every 500 ms; a tick later than `blockMs` means the loop was blocked - reported with
 * the RPC calls in flight (what may have blocked it). Returns a stop function.
 */
export function watchLoop(report: (blockedMs: number) => void, blockMs = 2000, everyMs = 500): () => void {
  let last = Date.now();
  const t = setInterval(() => {
    const now = Date.now();
    const lag = now - last - everyMs;
    last = now;
    if (lag >= blockMs) report(lag);
  }, everyMs);
  t.unref?.();
  return () => clearInterval(t);
}
