// The Library's write path (0.23.0, slice W2; 0.23.3 C1: optimistic controls and a write queue): one object every
// control gets. Writes run one after another in a queue, each built from the newest library view when it is sent (the
// hash of an earlier write in the queue is already applied). The cheap, reversible controls (grid cells, tool switches,
// role rows) flip at once (`flip`): only that control is disabled while its request runs and it rolls back with the
// hub's message when the write is refused. Other writes (`write`, `bind`, `roleSkills`) show a spinner on the control
// that started them. A write's answer carries the new library view, which replaces the shown one (no second read); the
// pending list is read again once the queue is empty. A 409 STALE answer reloads the library and says "Changed
// elsewhere, reloaded" next to the control; any other refusal shows the hub's message there.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Info } from 'lucide-react';
import { api, ApiError } from '../../../api';
import { readableNote, type LibraryData, type LibRole } from '../../../library';
import { bindingsBody, bindingsEditable, isStale, roleSkillsBody, STALE_TEXT, type BindingOp, type Pending } from '../../../libedit';
import type { Loaded } from '../common';

export interface Msg { text: string; tone: 'bad' | 'info' | 'ok' }
export interface Editor {
  lib: LibraryData;
  /** the newest library view (what the last write answered): build bodies with it inside `write` */
  current: () => LibraryData;
  pending: Pending | null; pendingErr: string | null; pendingLoading: boolean;
  canBind: { ok: boolean; note: string | null };
  /** the key of the (non-optimistic) write or preview that runs now (null = none) */
  busy: string | null;
  msg: (key: string) => Msg | null;
  say: (key: string, m: Msg | null) => void;
  /** forget the messages of the controls (another item is shown); the import / connect result stays */
  clear: () => void;
  /** a write: the result's `library` (when there is one) becomes the view; STALE reloads; errors land next to `key` */
  write: <T = any>(key: string, fn: () => Promise<T>) => Promise<T | null>;
  /** a read-only call (previews): errors land next to `key`, nothing is reloaded */
  read: <T = any>(key: string, fn: () => Promise<T>) => Promise<T | null>;
  bind: (key: string, ops: BindingOp[]) => Promise<any>;
  roleSkills: (key: string, section: string, role: LibRole, change: { add?: string[]; remove?: string[] }) => Promise<any>;
  /**
   * An optimistic control: shows `value` at once (`shown`), is `flying` until its write is answered, then shows the
   * view the hub answered with, or rolls back with the message at `msgKey`. `req` builds the request from the newest
   * library view when the queue reaches it (null = nothing to send).
   */
  flip: (ctl: string, value: boolean, msgKey: string, req: (lib: LibraryData) => { path: string; body: any } | null) => void;
  shown: (ctl: string, value: boolean) => boolean;
  flying: (ctl: string) => boolean;
  /** some optimistic control whose key starts with `prefix` waits for its write */
  saving: (prefix: string) => boolean;
  reloadLib: (refresh?: boolean) => void;
  reloadPending: (fresh?: boolean) => void;
  setPending: (p: Pending) => void;
}

const without = <T,>(x: Record<string, T>, k: string) => { if (!(k in x)) return x; const y = { ...x }; delete y[k]; return y; };

export function useEditor(q: Loaded<LibraryData>): Editor | null {
  const [pending, setPending] = useState<Pending | null>(null);
  const [pendingErr, setPendingErr] = useState<string | null>(null);
  const [pendingLoading, setPendingLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Record<string, Msg>>({});
  const [over, setOver] = useState<Record<string, boolean>>({});
  const seq = useRef(0);
  const reloadPending = useCallback((fresh = false) => {
    const n = ++seq.current;
    setPendingLoading(true);
    api<Pending>(`/api/armory/library/pending${fresh ? '?fresh=1' : ''}`).then(
      p => { if (n === seq.current) { setPending(p); setPendingErr(null); } },
      (e: ApiError) => { if (n === seq.current) { setPendingErr(e.status === 404 ? null : e.message); } },
    ).finally(() => { if (n === seq.current) setPendingLoading(false); });
  }, []);
  // the pending list is read at once, next to the library view: neither waits for the other
  useEffect(() => { reloadPending(); }, [reloadPending]);
  const say = useCallback((key: string, m: Msg | null) => setMsgs(x => { const y = { ...x }; if (m) y[key] = m; else delete y[key]; return y; }), []);
  // the newest library view: what the last write answered, or what was read
  const libRef = useRef<LibraryData | null>(null);
  const seen = useRef<LibraryData | null>(null);
  if (q.data && q.data !== seen.current) { seen.current = q.data; libRef.current = q.data; }
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const queued = useRef(0);
  const dirty = useRef(false);
  const lib = q.data;
  if (!lib) return null;

  /** runs `job` after every earlier write; once the queue is empty, the pending list is read again (if a write went through) */
  const enqueue = <T,>(job: () => Promise<T>): Promise<T> => {
    queued.current++;
    const p = chain.current.then(job);
    chain.current = p.catch(() => undefined);
    return p.finally(() => { if (--queued.current === 0 && dirty.current) { dirty.current = false; reloadPending(); } });
  };
  const applied = (r: any) => {
    dirty.current = true;
    if (r && typeof r === 'object' && r.library && Array.isArray(r.library.sections)) { libRef.current = r.library; q.set?.(r.library); }
    else q.reload();
  };
  const refused = (key: string, e: any) => {
    if (isStale(e)) { dirty.current = true; q.reload(); say(key, { text: STALE_TEXT, tone: 'info' }); }
    // any other refusal (409 BOUND, a code this panel does not know, ...) is shown as the hub words it, ids in words
    else say(key, { text: readableNote(libRef.current || lib, e?.message || String(e)), tone: 'bad' });
  };
  const run = <T,>(key: string, fn: () => Promise<T>, isWrite: boolean): Promise<T | null> => {
    setBusy(key); say(key, null);
    const go = async (): Promise<T | null> => {
      try {
        const r: any = await fn();
        if (isWrite) applied(r);
        return r;
      } catch (e: any) { refused(key, e); return null; }
      finally { setBusy(b => (b === key ? null : b)); }
    };
    return isWrite ? enqueue(go) : go();
  };
  const latest = () => libRef.current || lib;
  return {
    lib, current: latest, pending, pendingErr, pendingLoading, canBind: bindingsEditable(lib), busy,
    msg: key => msgs[key] || null, say,
    clear: () => setMsgs((x): Record<string, Msg> => (x['import-done'] ? { 'import-done': x['import-done'] } : {})),
    write: (key, fn) => run(key, fn, true),
    read: (key, fn) => run(key, fn, false),
    bind: (key, ops) => run(key, () => api('/api/armory/library/bindings', { body: bindingsBody(latest(), ops) }), true),
    roleSkills: (key, section, role, change) => run(key, () => {
      const now = latest().sections.find(s => s.id === section)?.roles.find(r => r.name === role.name) || role;
      return api('/api/armory/library/role-skills', { body: roleSkillsBody(section, now, change) });
    }, true),
    flip: (ctl, value, msgKey, req) => {
      setOver(o => ({ ...o, [ctl]: value })); say(msgKey, null);
      enqueue(async () => {
        try {
          const r = req(latest());
          if (r) applied(await api(r.path, { body: r.body }));
        } catch (e: any) { refused(msgKey, e); }
        finally { setOver(o => without(o, ctl)); }
      });
    },
    shown: (ctl, value) => (ctl in over ? over[ctl] : value),
    flying: ctl => ctl in over,
    saving: prefix => Object.keys(over).some(k => k.startsWith(prefix)),
    reloadLib: refresh => q.reload(refresh), reloadPending, setPending,
  };
}

/** Registered projects (GET /api/projects), read once per page and shared by Add project and the role's Project control. */
let projectsRead: Promise<{ id: string; name: string }[]> | null = null;
export const forgetProjects = () => { projectsRead = null; };
export function useProjects(): { projects: { id: string; name: string }[] | null; err: string | null } {
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!projectsRead) projectsRead = api<{ projects: { id: string; name: string }[] }>('/api/projects').then(r => (r.projects || []).map(p => ({ id: p.id, name: p.name })));
    const mine = projectsRead;
    mine.then(x => { if (live) setProjects(x); }, e => { if (projectsRead === mine) projectsRead = null; if (live) setErr(e.message); });
    return () => { live = false; };
  }, []);
  return { projects, err };
}

/** The message of one control (a refusal, or "Changed elsewhere, reloaded"), shown next to it. */
export function MsgLine({ ed, k, testid }: { ed: Editor; k: string; testid?: string }) {
  const m = ed.msg(k);
  if (!m) return null;
  return <div className={m.tone === 'bad' ? 'warn lib-msg' : 'lib-msg info'} role={m.tone === 'bad' ? 'alert' : 'status'} data-testid={testid || `lib-msg-${k}`}>
    {m.tone === 'bad' ? <AlertTriangle size={15} /> : <Info size={14} />}<div>{m.text}</div>
  </div>;
}

/**
 * Gives focus back to the control that opened something (a dialog, a popover) when it closes. Call the returned
 * function with that control in its click handler; without it the element focused when it opened is used.
 */
export function useReturnFocus(open: boolean) {
  const opener = useRef<HTMLElement | null>(null);
  const was = useRef(open);
  useEffect(() => {
    if (open && !was.current && !opener.current) opener.current = document.activeElement as HTMLElement | null;
    if (!open && was.current) {
      const el = opener.current;
      opener.current = null;
      if (el && document.contains(el)) el.focus();
    }
    was.current = open;
  }, [open]);
  return (el: HTMLElement | null) => { opener.current = el; };
}
