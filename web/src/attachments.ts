// Images attached in the composer, per session (0.15.4): pasted or dropped images survive switching to another session
// or page and coming back, like the text draft. The blobs live in a module-level store keyed by `machine/sessionId`
// (the same key as the text draft); an image's object URL is revoked only when the image is removed or sent, never
// when the composer unmounts. A copy goes to IndexedDB, so a page reload keeps them too (best effort: every access is
// wrapped in try/catch, a browser without IndexedDB or a private window just keeps them in memory).
// An image of a message on its way is marked `sending`: it leaves the input box at once, like the text, and stays in
// the store and in the stored copy until the send is acknowledged (a refused send shows it again; a reload during the
// send brings it back as a draft).
// Pure core with injected URL functions and storage backend (tests: web/test/attachments.test.ts).

/** Image attached in the composer (0.14.1): pasted or dropped; uploaded to the session's machine on send. */
export interface Att { id: number; blob: Blob; url: string; mediaType: string; /** part of a message on its way: kept, not shown in the input box */ sending?: boolean }

/** The images the input box shows and the next message takes: those not on their way with an earlier message. */
export const draftAtts = (atts: Att[]): Att[] => (atts.some(a => a.sending) ? atts.filter(a => !a.sending) : atts);

/** What the backend stores per key: the images in order, without ids and URLs (both are per page load). */
export interface StoredAtt { blob: Blob; mediaType: string }

/** Persistent copy of the attachments (IndexedDB in the browser, a Map in the tests). Every method may reject. */
export interface AttBackend {
  get(key: string): Promise<StoredAtt[] | null>;
  put(key: string, items: StoredAtt[]): Promise<void>;
  del(key: string): Promise<void>;
  /** drops copies older than `maxAgeMs` (a composer that was never opened again) */
  prune(maxAgeMs: number): Promise<void>;
}

export interface AttStoreOptions {
  createUrl: (b: Blob) => string;
  revokeUrl: (url: string) => void;
  backend?: AttBackend | null;
  /** at most this many images per session (the composer's limit) */
  max?: number;
  /** stored copies older than this are dropped on the first hydration (default 7 days) */
  maxAgeMs?: number;
}

export interface AttStore {
  /** current images of a key; the same array until it changes (useSyncExternalStore) */
  get(key: string): Att[];
  subscribe(fn: () => void): () => void;
  /** adds images (up to `max` in total); returns the new list */
  add(key: string, files: { blob: Blob; mediaType: string }[]): Att[];
  /** removes one image and revokes its URL */
  remove(key: string, id: number): Att[];
  /** a send started (`sending` true) or was refused (false): the images stay in the store and in the stored copy */
  mark(key: string, ids: number[], sending: boolean): Att[];
  /** sending: empties the key and hands the images over (URLs stay valid until `release` or `restore`) */
  take(key: string): Att[];
  /** a failed send: the images go back in front of anything added meanwhile */
  restore(key: string, atts: Att[]): Att[];
  /** a successful send: the URLs of the sent images are revoked */
  release(atts: Att[]): void;
  /** loads the stored copy of a key once per page load (merged in front of images added meanwhile) */
  hydrate(key: string): Promise<Att[]>;
}

const EMPTY: Att[] = [];

export function createAttStore(o: AttStoreOptions): AttStore {
  const max = o.max ?? 6;
  const maxAgeMs = o.maxAgeMs ?? 7 * 86400e3;
  const backend = o.backend || null;
  const lists = new Map<string, Att[]>();
  const subs = new Set<() => void>();
  /** keys whose stored copy was read (or is being read): writes of such a key wait for the read, so they never overwrite it */
  const hydrating = new Map<string, Promise<Att[]>>();
  let pruned = false;
  let seq = 0;

  const emit = () => { for (const f of subs) { try { f(); } catch { /* a listener's problem */ } } };
  const get = (key: string) => lists.get(key) || EMPTY;
  const make = (blob: Blob, mediaType: string): Att => ({ id: ++seq, blob, url: o.createUrl(blob), mediaType });

  const persist = (key: string) => {
    if (!backend) return;
    const write = () => {
      const cur = get(key);
      try { return (cur.length ? backend.put(key, cur.map(a => ({ blob: a.blob, mediaType: a.mediaType }))) : backend.del(key)).catch(() => {}); }
      catch { return Promise.resolve(); }
    };
    const h = hydrating.get(key);
    if (h) h.then(write, write); else write();
  };
  const setList = (key: string, next: Att[]) => {
    if (next.length) lists.set(key, next); else lists.delete(key);
    emit();
    persist(key);
    return get(key);
  };

  return {
    get,
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    add(key, files) {
      const cur = get(key);
      const room = Math.max(0, max - cur.length);
      if (!room || !files.length) return cur;
      return setList(key, [...cur, ...files.slice(0, room).map(f => make(f.blob, f.mediaType))]);
    },
    remove(key, id) {
      const cur = get(key);
      const x = cur.find(a => a.id === id);
      if (!x) return cur;
      try { o.revokeUrl(x.url); } catch { /* already gone */ }
      return setList(key, cur.filter(a => a.id !== id));
    },
    mark(key, ids, sending) {
      const cur = get(key);
      if (!cur.some(a => ids.includes(a.id) && !!a.sending !== sending)) return cur;
      lists.set(key, cur.map(a => (ids.includes(a.id) ? { ...a, sending } : a)));
      emit();
      return get(key);
    },
    take(key) {
      const cur = get(key);
      if (cur.length) setList(key, []);
      return cur;
    },
    restore(key, atts) {
      if (!atts.length) return get(key);
      const cur = get(key).filter(a => !atts.some(b => b.id === a.id));
      return setList(key, [...atts, ...cur]);
    },
    release(atts) { for (const a of atts) { try { o.revokeUrl(a.url); } catch { /* already gone */ } } },
    hydrate(key) {
      const known = hydrating.get(key);
      if (known) return known;
      if (!backend) { const p = Promise.resolve(get(key)); hydrating.set(key, p); return p; }
      const p = (async () => {
        if (!pruned) { pruned = true; try { await backend.prune(maxAgeMs); } catch { /* best effort */ } }
        let stored: StoredAtt[] | null = null;
        try { stored = await backend.get(key); } catch { stored = null; }
        const valid = (stored || []).filter(s => s && s.blob && typeof s.mediaType === 'string');
        if (!valid.length) return get(key);
        const cur = get(key);
        const room = Math.max(0, max - cur.length);
        const back = valid.slice(0, room).map(s => make(s.blob, s.mediaType));
        if (!back.length) return cur;
        lists.set(key, [...back, ...cur]);
        emit();
        return get(key);
      })();
      hydrating.set(key, p);
      // writes queued during the read run after it (persist chains on the promise); one more write stores the merge
      p.then(() => persist(key), () => {});
      return p;
    },
  };
}

// ---------- IndexedDB backend (browser) ----------

const DB = 'longhall-composer';
const STORE = 'attachments';

function openDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    try {
      const rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => { try { rq.result.createObjectStore(STORE); } catch { /* exists */ } };
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error || new Error('indexedDB open failed'));
      rq.onblocked = () => rej(new Error('indexedDB blocked'));
    } catch (e) { rej(e); }
  });
}

/** IndexedDB copy of the attachments: one record per key `{items, at}`; null when IndexedDB is not available. */
export function idbBackend(): AttBackend | null {
  try { if (typeof indexedDB === 'undefined' || !indexedDB) return null; } catch { return null; }
  let db: Promise<IDBDatabase> | null = null;
  const conn = () => (db ||= openDb().catch(e => { db = null; throw e; }));
  const tx = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T> => {
    const d = await conn();
    return new Promise<T>((res, rej) => {
      try {
        const t = d.transaction(STORE, mode);
        const rq = fn(t.objectStore(STORE));
        t.oncomplete = () => res((rq ? rq.result : undefined) as T);
        t.onerror = () => rej(t.error || new Error('indexedDB transaction failed'));
        t.onabort = () => rej(t.error || new Error('indexedDB transaction aborted'));
      } catch (e) { rej(e); }
    });
  };
  return {
    async get(key) {
      const v: any = await tx('readonly', s => s.get(key));
      return v && Array.isArray(v.items) ? v.items : null;
    },
    async put(key, items) { await tx('readwrite', s => s.put({ items, at: Date.now() }, key)); },
    async del(key) { await tx('readwrite', s => s.delete(key)); },
    async prune(maxAgeMs) {
      const limit = Date.now() - maxAgeMs;
      await tx('readwrite', s => {
        const rq = s.openCursor();
        rq.onsuccess = () => {
          const c = rq.result;
          if (!c) return;
          const v: any = c.value;
          if (!v || typeof v.at !== 'number' || v.at < limit) c.delete();
          c.continue();
        };
      });
    },
  };
}

// ---------- the panel's store ----------

let shared: AttStore | null = null;
/** The composer's attachment store (one per page load). */
export function attStore(): AttStore {
  if (!shared) {
    shared = createAttStore({
      createUrl: b => { try { return URL.createObjectURL(b); } catch { return ''; } },
      revokeUrl: u => { try { if (u) URL.revokeObjectURL(u); } catch { /* ignore */ } },
      backend: idbBackend(),
    });
  }
  return shared;
}
