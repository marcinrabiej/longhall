// Codex thread inventory from the files Codex keeps in its home: rollouts under sessions/YYYY/MM/DD/ (one file per
// thread, the first line is session_meta) and session_index.jsonl (thread names, last write wins). Read-only.
import { readdirSync, statSync, readFileSync, existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMeta, idFromPath, ThreadMeta } from './rollout.mjs';

export interface ThreadFile { id: string; path: string; mtimeMs: number; size: number; meta: ThreadMeta | null }

// A parsed session_meta never changes, so it is kept for good. A file without one yet (Codex creates the rollout
// before the first line is complete, e.g. a subagent thread spawned a moment ago) is read again once it grows:
// caching that miss forever left the thread without cwd and parent, so a subagent showed as an untitled session.
const metaCache = new Map<string, ThreadMeta>();
const metaMiss = new Map<string, number>(); // path -> file size when session_meta could not be read

/** Day directories (YYYY/MM/DD) newest first. */
function dayDirs(root: string): string[] {
  const out: string[] = [];
  const num = (d: string) => readdirSync(d).filter(x => /^\d+$/.test(x)).sort().reverse();
  try {
    for (const y of num(root)) for (const m of num(join(root, y))) for (const d of num(join(root, y, m))) out.push(join(root, y, m, d));
  } catch {}
  return out;
}

/**
 * Rollout files modified after `sinceMs` (newest first). Day directories are walked newest first and the walk stops
 * at directories older than `sinceMs` minus `slackDays` (a thread created days ago can still be active, so old day
 * directories are checked by mtime only within the slack).
 */
export function listRollouts(home: string, sinceMs: number, opts: { slackDays?: number; max?: number } = {}): ThreadFile[] {
  const root = join(home, 'sessions');
  const slack = (opts.slackDays ?? 30) * 86400e3;
  const out: ThreadFile[] = [];
  for (const dir of dayDirs(root)) {
    const m = /(\d{4})\/(\d{2})\/(\d{2})$/.exec(dir);
    const dayMs = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : 0;
    if (dayMs && dayMs + 86400e3 < sinceMs - slack) break;
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const f of names) {
      if (!f.startsWith('rollout-') || !f.endsWith('.jsonl')) continue;
      const path = join(dir, f);
      let st: { mtimeMs: number; size: number };
      try { st = statSync(path); } catch { continue; }
      if (st.mtimeMs < sinceMs) continue;
      const id = idFromPath(path);
      if (!id) continue;
      let meta: ThreadMeta | null = metaCache.get(path) ?? null;
      if (!meta && metaMiss.get(path) !== st.size) {
        meta = readMeta(path);
        if (meta) { metaCache.set(path, meta); metaMiss.delete(path); } else metaMiss.set(path, st.size);
      }
      out.push({ id: meta?.id || id, path, mtimeMs: st.mtimeMs, size: st.size, meta });
    }
    if (opts.max && out.length >= opts.max) break;
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Finds the rollout of one thread id (searching day directories newest first). */
export function findRollout(home: string, id: string): string | null {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  for (const dir of dayDirs(join(home, 'sessions'))) {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    const f = names.find(n => n.endsWith(`-${id}.jsonl`));
    if (f) return join(dir, f);
  }
  return null;
}

let indexCache: { path: string; mtimeMs: number; size: number; names: Map<string, { name: string; at: string | null }> } | null = null;

/** Thread names from session_index.jsonl (the last entry of a thread wins). */
export function threadNames(home: string): Map<string, { name: string; at: string | null }> {
  const path = join(home, 'session_index.jsonl');
  let st: { mtimeMs: number; size: number };
  try { st = statSync(path); } catch { return new Map(); }
  if (indexCache && indexCache.path === path && indexCache.mtimeMs === st.mtimeMs && indexCache.size === st.size) return indexCache.names;
  const names = new Map<string, { name: string; at: string | null }>();
  try {
    for (const l of readFileSync(path, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try { const d = JSON.parse(l); if (d?.id && typeof d.thread_name === 'string') names.set(d.id, { name: d.thread_name, at: d.updated_at ?? null }); } catch {}
    }
  } catch {}
  indexCache = { path, mtimeMs: st.mtimeMs, size: st.size, names };
  return names;
}

/**
 * 0.17.3: names a thread the way Codex does - one more line in session_index.jsonl (the last entry of a thread wins),
 * for a thread the app-server does not have loaded. Small O_APPEND writes do not interleave with Codex's own.
 */
export function appendThreadName(home: string, id: string, name: string, now = new Date()) {
  appendFileSync(join(home, 'session_index.jsonl'), JSON.stringify({ id, thread_name: name, updated_at: now.toISOString() }) + '\n');
}

export const hasSessions = (home: string) => existsSync(join(home, 'sessions'));
