// Library caches (0.23.3, contract C1 section 3). A value that needs agent calls (a node preview, the skills of the
// project checkouts, the repository status of a project) is kept with the time its computation started:
// - younger than its lifetime: served as it is;
// - older: a refresh starts in the background (one per key) and the read waits for it at most `budgetMs`, then serves
//   the older value (its age shows in the view's cachedAt);
// - never computed, or `fresh`: computed now (fresh never joins a computation that started before it).
// Concurrent reads of one key share one computation. `invalidate` forgets values (a write through the hub that
// changes what they depend on); a computation that started before the invalidation is not joined by later reads.

const sleep = (ms: number) => new Promise<void>(r => { const t = setTimeout(r, ms); (t as any).unref?.(); });

export interface Cached<T> { value: T; at: number }

let seq = 0;

export class Swr<T> {
  private values = new Map<string, Cached<T> & { seq: number }>();
  private flights = new Map<string, { p: Promise<Cached<T>>; seq: number }>();
  /** values and computations started at or before these sequence numbers are forgotten (all keys / one key) */
  private cutAll = 0;
  private cuts = new Map<string, number>();
  constructor(public ttlMs: number, public budgetMs: number, private max = 200) {}

  private cutOf(key: string) { return Math.max(this.cutAll, this.cuts.get(key) ?? 0); }

  async get(key: string, compute: () => Promise<T>, o: { fresh?: boolean; ttlMs?: number; budgetMs?: number } = {}): Promise<Cached<T>> {
    const e = this.peek(key);
    if (!o.fresh && e && Date.now() - e.at < (o.ttlMs ?? this.ttlMs)) return e;
    const run = this.run(key, compute, o.fresh ? ++seq : this.cutOf(key));
    if (o.fresh || !e) return run;
    const done = await Promise.race([run.then(x => x, () => null), sleep(o.budgetMs ?? this.budgetMs).then(() => null)]);
    return done || e;
  }

  /** The value stored for a key (any age), without computing anything. */
  peek(key: string): Cached<T> | undefined {
    const e = this.values.get(key);
    return e && e.seq > this.cutOf(key) ? { value: e.value, at: e.at } : undefined;
  }

  /** `after`: join a running computation only when it started after this sequence number */
  private run(key: string, compute: () => Promise<T>, after: number): Promise<Cached<T>> {
    const f = this.flights.get(key);
    if (f && f.seq > after) return f.p;
    const mine = ++seq;
    const at = Date.now();
    let p!: Promise<Cached<T>>;
    p = (async () => {
      try {
        const value = await Promise.resolve().then(compute);
        const cur = this.values.get(key);
        if (mine > this.cutOf(key) && (!cur || cur.seq < mine)) this.store(key, { value, at, seq: mine });
        return { value, at };
      } finally { if (this.flights.get(key)?.p === p) this.flights.delete(key); }
    })();
    p.catch(() => {});
    this.flights.set(key, { p, seq: mine });
    return p;
  }

  private store(key: string, c: Cached<T> & { seq: number }) {
    this.values.delete(key);
    this.values.set(key, c);
    while (this.values.size > this.max) this.values.delete(this.values.keys().next().value as string);
  }

  /** Forgets the values (all, or those whose key matches); computations already running are not joined or kept. */
  invalidate(match?: (key: string) => boolean) {
    const now = ++seq;
    if (!match) { this.cutAll = now; this.cuts.clear(); this.values.clear(); return; }
    for (const k of new Set([...this.values.keys(), ...this.flights.keys()])) if (match(k)) { this.cuts.set(k, now); this.values.delete(k); }
    if (this.cuts.size > this.max * 4) for (const k of [...this.cuts.keys()]) if (!this.values.has(k) && !this.flights.has(k)) this.cuts.delete(k);
  }
}

/** The oldest read time among the parts of one view (cachedAt). */
export class Age {
  oldest = Date.now();
  note(at: number | null | undefined) { if (typeof at === 'number' && Number.isFinite(at) && at < this.oldest) this.oldest = at; }
  iso() { return new Date(this.oldest).toISOString(); }
}

/** One computation per key at a time: concurrent identical requests share it. */
export class Single<T> {
  private m = new Map<string, Promise<T>>();
  run(key: string, f: () => Promise<T>): Promise<T> {
    const cur = this.m.get(key);
    if (cur) return cur;
    const p = f().finally(() => { if (this.m.get(key) === p) this.m.delete(key); });
    this.m.set(key, p);
    return p;
  }
}
