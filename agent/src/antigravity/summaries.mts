// The Antigravity CLI conversation index, <home>/conversation_summaries.db (SQLite, table conversation_summaries:
// conversation_id, title, step_count, last_modified_time, workspace_uris (JSON list of file:// URIs), status
// (CASCADE_RUN_STATUS_IDLE / ..._RUNNING), killed, last_user_input_time). Opened read-only with the built-in
// node:sqlite; cached by the file's mtime. Any failure (old Node, locked or changed schema) gives an empty list.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export interface AgyConversation {
  id: string; title: string | null; workspace: string | null; status: string | null; running: boolean; killed: boolean;
  steps: number; lastModified: string | null; lastUserInput: string | null;
  /** 0.24.0: account profile whose data dir holds it (set by the adapter; none = default) */
  profile?: string;
}

const req = createRequire(import.meta.url);
let sqlite: any = null;
/** node:sqlite without its one-time ExperimentalWarning on Node 22 (the agent log stays clean). */
function loadSqlite(): any {
  if (sqlite) return sqlite;
  const orig = process.emitWarning;
  process.emitWarning = ((w: any, ...rest: any[]) => { if (/SQLite/i.test(String(w?.message ?? w))) return; return (orig as any).call(process, w, ...rest); }) as any;
  try { sqlite = req('node:sqlite'); } finally { process.emitWarning = orig; }
  return sqlite;
}
// 0.24.0: one entry per data dir (a profile has its own)
const cache = new Map<string, { key: string; at: number; rows: AgyConversation[] }>();

/** "2026-11-03 12:10:26.422600889+00:00" -> ISO; null when unparsable. */
export function sqliteTime(s: any): string | null {
  if (typeof s !== 'string' || !s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s.trim());
  if (!m) { const t = Date.parse(s); return Number.isFinite(t) ? new Date(t).toISOString() : null; }
  const ms = m[3] ? m[3].slice(0, 4) : '';
  const t = Date.parse(`${m[1]}T${m[2]}${ms}${m[4] ? (m[4] === 'Z' ? 'Z' : m[4]) : 'Z'}`);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** First workspace path of a summary row (file:// URI list). */
export function workspaceOf(uris: any): string | null {
  try {
    const arr = typeof uris === 'string' ? JSON.parse(uris) : uris;
    const u = Array.isArray(arr) ? arr.find((x: any) => typeof x === 'string' && x.startsWith('file://')) : null;
    return u ? fileURLToPath(u).replace(/\/+$/, '') || '/' : null;
  } catch { return null; }
}

export function rowToConversation(r: any): AgyConversation | null {
  if (!r || typeof r.conversation_id !== 'string' || !r.conversation_id) return null;
  const status = typeof r.status === 'string' && r.status ? r.status : null;
  return {
    id: r.conversation_id, title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : null, workspace: workspaceOf(r.workspace_uris),
    status, running: !!status && /RUNNING|ACTIVE|BUSY/.test(status), killed: !!Number(r.killed),
    steps: Number(r.step_count) || 0, lastModified: sqliteTime(r.last_modified_time), lastUserInput: sqliteTime(r.last_user_input_time),
  };
}

/** Conversations of the CLI home (newest first), at most `limit`. */
export function listAgyConversations(home: string, limit = 200): AgyConversation[] {
  const file = join(home, 'conversation_summaries.db');
  let key = '';
  try { key = `${file}:${statSync(file).mtimeMs}`; try { key += `:${statSync(file + '-wal').mtimeMs}`; } catch {} } catch { return []; }
  const hit = cache.get(file);
  if (hit && hit.key === key && Date.now() - hit.at < 30e3) return hit.rows;
  let rows: AgyConversation[] = [];
  try {
    const { DatabaseSync } = loadSqlite();
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const raw = db.prepare('select conversation_id, title, step_count, last_modified_time, workspace_uris, status, killed, last_user_input_time from conversation_summaries order by last_modified_time desc limit ?').all(limit);
      rows = (raw as any[]).map(rowToConversation).filter((x): x is AgyConversation => !!x);
    } finally { db.close(); }
  } catch { rows = []; }
  cache.set(file, { key, at: Date.now(), rows });
  return rows;
}
