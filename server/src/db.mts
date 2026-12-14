// Persistent server state: SQLite (built-in node:sqlite, Node 22.5+; no flags, with an ExperimentalWarning).
// Schema versioning with `pragma user_version` (0 = before 0.8.0, 1 = 0.8.0: English values, task_url, LU keys,
// 2 = 0.10.0: armory registry, node enrollment, armory history, team invitations, 3 = 0.11.0: per-tool enrollment,
// 4 = 0.16.0: armory proposals).
import type { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';

// node:sqlite is loaded only when a database is opened (after the warning filter in main.mts)
const req = createRequire(import.meta.url);
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const SCHEMA = `
create table if not exists machines (
  name text primary key, type text not null, config text not null, enabled integer not null default 1,
  created_at text not null, last_seen text, last_info text
);
-- audit log of every write action (who, what, when, result)
create table if not exists audit (
  id integer primary key autoincrement, at text not null, actor text not null, machine text, method text not null,
  session_id text, params text, ok integer not null, result text, error text, duration_ms integer
);
create index if not exists audit_at on audit(at);
-- 0.26.23: relayedSends (every conversation opened in the panel) - only sessions.send rows, newest first per session
create index if not exists audit_sends on audit(machine, session_id) where method = 'sessions.send';
-- last seen session metadata (tree of an offline machine, session history)
create table if not exists sessions_cache (
  machine text not null, session_id text not null, data text not null, first_seen text not null, last_seen text not null,
  primary key (machine, session_id)
);
create table if not exists session_usage (
  machine text not null, session_id text not null, data text not null, updated_at text not null,
  primary key (machine, session_id)
);
create table if not exists login_codes (code_hash text primary key, created_at text not null, expires_at text not null, used_at text, used_by text);
create table if not exists web_sessions (id_hash text primary key, created_at text not null, last_seen text not null, user_agent text);
create table if not exists kv (k text primary key, v text not null, updated_at text not null);
-- orders board (state lives in Longhall) and service tokens (dispatcher MCP)
create table if not exists orders (
  id integer primary key autoincrement, title text not null, brief text not null, role text, machine text not null, cwd text not null,
  model text, effort text, permission_mode text, worktree_mode integer, status text not null, session_id text, session_cwd text, worktree text,
  result text, result_at text, links text, task_url text, created_by text not null, actor text, test integer not null default 0,
  usage text, seen_working integer not null default 0, last_state text, error text,
  created_at text not null, updated_at text not null, started_at text, closed_at text
);
create index if not exists orders_status on orders(status);
create table if not exists order_events (
  id integer primary key autoincrement, order_id integer not null, at text not null, type text not null,
  from_status text, to_status text, actor text not null, data text
);
create index if not exists order_events_order on order_events(order_id, id);
create table if not exists service_tokens (
  id integer primary key autoincrement, name text not null unique, token_hash text not null unique, scopes text not null,
  created_at text not null, last_used_at text, revoked_at text
);
-- Decision relay: full immutable payload (the generic audit log clips large text).
create table if not exists decision_relays (
  id text primary key, actor text not null, request_id text not null, machine text not null, session_id text not null,
  payload text not null, delivery text not null, error text, revoked_at text, revoked_by text, reason text,
  unique(actor, request_id)
);
-- Longhall routines (cron in the server time zone + order template + policies), their runs, notifications
create table if not exists routines (
  id integer primary key autoincrement, name text not null unique, cron text not null, tz text not null default 'UTC',
  template text not null, enabled integer not null default 1, max_concurrent integer not null default 1, skip_if_running integer not null default 1,
  limit_threshold real, max_runtime_min integer, close_session integer not null default 1, test integer not null default 0,
  last_tick_key text, last_run_at text, last_result text, last_order_id integer, created_by text, actor text,
  created_at text not null, updated_at text not null
);
create table if not exists routine_runs (
  id integer primary key autoincrement, routine_id integer not null, at text not null, trigger text not null, result text not null,
  reason text, order_id integer, outcome text, outcome_at text, data text
);
create index if not exists routine_runs_routine on routine_runs(routine_id, id);
create table if not exists notifications (
  id integer primary key autoincrement, at text not null, kind text not null, key text not null unique, title text not null,
  body text, url text, data text, sent text
);
-- armories (schema v2, 0.10.0): registered in the panel (armories from server.json are not stored), where they live
-- ({node, path}; node null = the server's own disk), auto-commit switch
create table if not exists armories (
  name text primary key, node text, path text not null, auto_commit integer not null default 0, created_at text not null, updated_at text not null, actor text
);
-- explicit opt-in of a node into armory management (before it: inventory only)
create table if not exists armory_enrollments (node text primary key, enrolled_at text not null, actor text not null);
-- enrollment of further tool targets of a node (schema v3, 0.11.0: Codex); the Claude Code target stays in armory_enrollments
create table if not exists armory_tool_enrollments (node text not null, tool text not null, enrolled_at text not null, actor text not null, primary key (node, tool));
-- every armory change and deployment: who, when, what
create table if not exists armory_history (
  id integer primary key autoincrement, at text not null, actor text not null, action text not null, node text, armory text,
  summary text not null, data text, ok integer not null default 1, error text
);
create index if not exists armory_history_at on armory_history(at);
-- armory proposals (schema v4, 0.16.0): a change of armory files proposed by a session (service token scope "propose");
-- it reaches the armory only when the user accepts it in the panel; files = [{path, content|null, encoding, baseHash}]
create table if not exists armory_proposals (
  id integer primary key autoincrement, at text not null, actor text not null, source text, armory text not null,
  title text not null, reason text, files text not null, status text not null default 'open',
  decided_at text, decided_by text, note text, result text
);
create index if not exists armory_proposals_status on armory_proposals(status);
-- 0.16.3: messages for a session with an open dialog, delivered once the dialog is closed (inboxsvc.mts)
create table if not exists session_inbox (
  id integer primary key autoincrement, machine text not null, session_id text not null, text text not null,
  force integer not null default 0, submit integer not null default 1, confirm integer not null default 0,
  actor text not null, service integer not null default 0, reason text, status text not null,
  attempts integer not null default 0, error text, draft text, created_at text not null, updated_at text not null, delivered_at text
);
create index if not exists session_inbox_session on session_inbox(machine, session_id, status, id);
-- team invitations: the member record lives in the team armory (members.json), this is the event with its instructions
create table if not exists team_invitations (
  id integer primary key autoincrement, team text not null, member_id text not null, at text not null, actor text not null,
  provider text not null, data text, removed_at text
);
`;

/** Columns added later to existing tables (create table if not exists does not add them). */
const MIGRATIONS: [string, string, string][] = [
  ['session_inbox', 'images', "text not null default '[]'"],
  // 0.18.16: messages for the coordinator are collected and delivered as one turn; `kind` =
  // result/blocker/question/fyi, `batch` = the collection group (null = a plain queued message), `not_before` = held until
  ['session_inbox', 'kind', 'text'],
  ['session_inbox', 'batch', 'text'],
  ['session_inbox', 'not_before', 'text'],
  ['service_tokens', 'relay_binding', 'text'],
  ['orders', 'routine_id', 'integer'],
  ['orders', 'timeout_at', 'text'],
  ['machines', 'source', "text not null default 'config'"],
  ['orders', 'task_url', 'text'],
  // 0.13.0: the limit a routine's threshold applies to (null = the Anthropic weekly limit); additive, no schema bump
  ['routines', 'limit_id', 'text'],
  // 0.15.0 routines v2 (recurring Longhall sessions); additive, no schema bump. `session` = JSON of the session
  // definition (machine, cwd, model, effort, mode, skip-permissions, tool rules, prompt source); null = order routine
  ['routines', 'session', 'text'],
  ['routines', 'max_age_hours', 'real'],
  ['routines', 'prompt_content', 'text'],
  ['routines', 'prompt_sha', 'text'],
  ['routines', 'prompt_read_at', 'text'],
  ['routines', 'last_ok_at', 'text'],
  ['routine_runs', 'machine', 'text'],
  ['routine_runs', 'session_id', 'text'],
  ['routine_runs', 'started_at', 'text'],
  ['routine_runs', 'ended_at', 'text'],
  ['routine_runs', 'prompt_sha', 'text'],
  ['routine_runs', 'prompt_source', 'text'],
  ['routine_runs', 'usage', 'text'],
  ['routine_runs', 'summary', 'text'],
  // 0.15.1: pre / post steps of a session run (exit code, signal, timeout, duration, last 8 KB of output) and, while
  // the post step runs, the session's result; JSON, additive, no schema bump
  ['routine_runs', 'steps', 'text'],
  // 0.16.26: dispatcher changes of a routine awaiting the user's approval (JSON, see RoutineApproval); additive
  ['routines', 'approval', 'text'],
  // 0.22.0: limit rules (JSON list of {limitId, skipAtPct, stopAtPct}; null = the legacy limit_threshold / limit_id),
  // the retry window after a limit skip (hours) and the pending retry (JSON, see LimitRetry); additive
  ['routines', 'limit_rules', 'text'],
  ['routines', 'limit_retry_hours', 'integer'],
  ['routines', 'limit_retry', 'text'],
  // 0.26.15: the run before a limit resets (JSON, see ResetUse) and the window it last ran in (reset time to the hour)
  ['routines', 'reset_use', 'text'],
  ['routines', 'reset_use_key', 'text'],
  // 0.24.0: account profile the order's session starts on (null = the machine's active profile at the start)
  ['orders', 'profile', 'text'],
];

export const SCHEMA_VERSION = 4;

/** Order status values before 0.8.0 -> current values. */
export const LEGACY_STATUS: Record<string, string> = {
  nowe: 'new', w_toku: 'in_progress', czeka_na_ciebie: 'waiting', do_przegladu: 'review', gotowe: 'done', anulowane: 'cancelled',
};

/** Usage key rename JL -> LU: `jl` -> `lu`, `jlX` -> `luX`, `xJl` / `xJlY` -> `xLu` / `xLuY`, `JL` -> `LU`. */
export function luKey(k: string): string {
  if (k === 'JL') return 'LU';
  return k.replace(/^jl(?=[A-Z0-9_]|$)/, 'lu').replace(/Jl(?=[A-Z0-9_]|$)/g, 'Lu').replace(/JL(?=[A-Z0-9_]|$)/g, 'LU');
}

/** Recursive key rename (arrays and plain objects); values are kept. */
export function renameLuKeys(v: any): any {
  if (Array.isArray(v)) return v.map(renameLuKeys);
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, any> = {};
  for (const [k, x] of Object.entries(v)) out[luKey(k)] = renameLuKeys(x);
  return out;
}

/** Maps legacy status values stored under `status`, `from` and `to` keys (recursively). */
function mapStatusKeys(v: any): any {
  if (Array.isArray(v)) return v.map(mapStatusKeys);
  if (!v || typeof v !== 'object') return v;
  const out: Record<string, any> = {};
  for (const [k, x] of Object.entries(v)) out[k] = (k === 'status' || k === 'from' || k === 'to') && typeof x === 'string' && LEGACY_STATUS[x] ? LEGACY_STATUS[x] : mapStatusKeys(x);
  return out;
}

/**
 * Migration to schema v1 (0.8.0), in one transaction and idempotent: legacy task URL column -> task_url, Polish order
 * status values -> English (orders, order_events incl. JSON data, routine_runs.outcome), legacy created_by user names -> user,
 * usage JSON keys jl* -> lu* (orders.usage, session_usage.data, kv). Computed kv caches are dropped (recomputed on
 * start); audit and notifications are historical and stay as they are.
 */
export function migrateV1(db: DatabaseSync) {
  const cols = (t: string) => (db.prepare(`pragma table_info(${t})`).all() as any[]).map(r => r.name as string);
  const json = (s: string | null) => { if (s == null) return undefined; try { return JSON.parse(s); } catch { return undefined; } };
  db.exec('begin immediate');
  try {
    const oc = cols('orders');
    if (!oc.includes('task_url')) {
      // Older installations used an integration-specific prefix. Discover it from the schema instead of
      // embedding a private integration name. Refuse ambiguous schemas rather than choosing a column.
      const legacy = oc.filter(name => name.endsWith('_task_url'));
      if (legacy.length > 1) throw new Error('Ambiguous legacy task URL columns; migration requires manual review');
      if (legacy.length === 1) {
        const quoted = '"' + legacy[0].replace(/"/g, '""') + '"';
        db.exec(`alter table orders rename column ${quoted} to task_url`);
      }
    }
    for (const [from, to] of Object.entries(LEGACY_STATUS)) {
      db.prepare('update orders set status = ? where status = ?').run(to, from);
      db.prepare('update order_events set from_status = ? where from_status = ?').run(to, from);
      db.prepare('update order_events set to_status = ? where to_status = ?').run(to, from);
      db.prepare('update routine_runs set outcome = ? where outcome = ?').run(to, from);
    }
    // before 0.8.0 the human user was stored under a personal name; actors (token, service:x, web:x) stay
    db.exec("update orders set created_by = 'user' where created_by not in ('user', 'dispatcher', 'routine')");
    db.exec("update routines set created_by = 'user' where created_by not in ('user', 'dispatcher', 'routine', 'token') and created_by not like '%:%'");
    const rewrite = (select: string, update: string, f: (v: any) => any) => {
      for (const r of db.prepare(select).all() as any[]) {
        const v = json(r.data);
        if (v === undefined) continue;
        const nv = JSON.stringify(f(v));
        if (nv !== r.data) db.prepare(update).run(nv, ...(r.k2 !== undefined ? [r.k1, r.k2] : [r.k1]));
      }
    };
    rewrite('select id as k1, data from order_events where data is not null', 'update order_events set data = ? where id = ?', mapStatusKeys);
    rewrite('select id as k1, usage as data from orders where usage is not null', 'update orders set usage = ? where id = ?', renameLuKeys);
    rewrite('select machine as k1, session_id as k2, data from session_usage', 'update session_usage set data = ? where machine = ? and session_id = ?', renameLuKeys);
    db.prepare("delete from kv where k like 'usage-report:%' or k = 'five-hour-current'").run();
    rewrite('select k as k1, v as data from kv', 'update kv set v = ? where k = ?', renameLuKeys);
    // never lowers the version (the migration can run again on a newer database)
    if ((Number((db.prepare('pragma user_version').get() as any).user_version) || 0) < 1) db.exec(`pragma user_version = 1`);
    db.exec('commit');
  } catch (e) {
    db.exec('rollback');
    throw e;
  }
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const now = () => new Date().toISOString();
const clip = (s: string | null | undefined, n = 4000) => (s == null ? null : s.length > n ? s.slice(0, n) + `… [+${s.length - n}]` : s);

export interface AuditRow { id: number; at: string; actor: string; machine: string | null; method: string; session_id: string | null; params: string | null; ok: number; result: string | null; error: string | null; duration_ms: number | null }

export interface DbOpts {
  /** where the pre-migration backup goes (default <db dir>/backups) */
  backupDir?: string;
  log?: (m: string) => void;
}

export class Db {
  db: DatabaseSync;
  /** path of the backup made before a schema migration in this process (null = none) */
  backupPath: string | null = null;
  constructor(path: string, opts: DbOpts = {}) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    const { DatabaseSync: D } = req('node:sqlite') as typeof import('node:sqlite');
    this.db = new D(path);
    this.db.exec('pragma journal_mode = wal; pragma busy_timeout = 3000;');
    const version = Number((this.db.prepare('pragma user_version').get() as any).user_version) || 0;
    const fresh = Number((this.db.prepare("select count(*) as n from sqlite_master where type = 'table'").get() as any).n) === 0;
    if (!fresh && version < SCHEMA_VERSION && path !== ':memory:') {
      const dir = opts.backupDir || join(dirname(path), 'backups');
      mkdirSync(dir, { recursive: true });
      const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
      this.backupPath = join(dir, `server-${ts}-pre-v${SCHEMA_VERSION}.db`);
      for (let i = 2; existsSync(this.backupPath); i++) this.backupPath = join(dir, `server-${ts}-pre-v${SCHEMA_VERSION}-${i}.db`);
      this.db.exec(`vacuum into '${this.backupPath.replace(/'/g, "''")}'`);
      opts.log?.(`db: backup before migration to v${SCHEMA_VERSION}: ${this.backupPath}`);
    }
    this.db.exec(SCHEMA);
    if (!fresh && version < 1) { migrateV1(this.db); opts.log?.('db: migrated to schema v1'); }
    for (const [table, col, type] of MIGRATIONS) {
      const cols = (this.db.prepare(`pragma table_info(${table})`).all() as any[]).map(r => r.name);
      if (!cols.includes(col)) this.db.exec(`alter table ${table} add column ${col} ${type}`);
    }
    if (version < SCHEMA_VERSION) this.db.exec(`pragma user_version = ${SCHEMA_VERSION}`);
  }
  schemaVersion(): number { return Number((this.db.prepare('pragma user_version').get() as any).user_version) || 0; }
  close() { this.db.close(); }

  // ---------- machines ----------
  upsertMachine(name: string, type: string, config: any) {
    this.db.prepare(`insert into machines(name, type, config, created_at) values (?, ?, ?, ?)
      on conflict(name) do update set type = excluded.type, config = excluded.config`).run(name, type, JSON.stringify(config), now());
  }
  /** Machine added in the panel (bootstrap): stored with source = 'panel', loaded at start next to the configured machines. */
  addPanelMachine(name: string, type: string, config: any) {
    this.db.prepare(`insert into machines(name, type, config, created_at, source) values (?, ?, ?, ?, 'panel')
      on conflict(name) do update set type = excluded.type, config = excluded.config, source = 'panel'`).run(name, type, JSON.stringify(config), now());
  }
  panelMachines(): any[] { return (this.db.prepare(`select * from machines where source = 'panel' and enabled = 1 order by name`).all() as any[]).map(r => ({ ...r, config: JSON.parse(r.config) })); }
  deleteMachine(name: string) { this.db.prepare('delete from machines where name = ?').run(name); this.db.prepare('delete from kv where k = ?').run(`dirs:${name}`); }
  machineSeen(name: string, info: any) {
    this.db.prepare('update machines set last_seen = ?, last_info = ? where name = ?').run(now(), JSON.stringify(info ?? null), name);
  }
  machines(): any[] { return this.db.prepare('select * from machines order by name').all() as any[]; }

  // ---------- audit log ----------
  audit(r: { actor: string; machine?: string | null; method: string; sessionId?: string | null; params?: any; ok: boolean; result?: any; error?: string | null; durationMs?: number }) {
    this.db.prepare('insert into audit(at, actor, machine, method, session_id, params, ok, result, error, duration_ms) values (?,?,?,?,?,?,?,?,?,?)').run(
      now(), r.actor, r.machine ?? null, r.method, r.sessionId ?? null,
      clip(r.params === undefined ? null : JSON.stringify(r.params), 4000), r.ok ? 1 : 0,
      clip(r.result === undefined ? null : JSON.stringify(r.result), 4000), clip(r.error ?? null, 2000), r.durationMs ?? null);
  }
  auditList(limit = 100, machine?: string): AuditRow[] {
    const l = Math.max(1, Math.min(limit, 1000));
    return (machine
      ? this.db.prepare('select * from audit where machine = ? order by id desc limit ?').all(machine, l)
      : this.db.prepare('select * from audit order by id desc limit ?').all(l)) as any[];
  }

  /**
   * 0.16.11: messages sent to a session by someone other than the user in the panel (the dispatcher's MCP
   * sessions send, the inbox delivering it) - the panel folds them in the conversation like messages from other
   * sessions. From the audit: successful sessions.send of non-web actors, newest first.
   */
  relayedSends(machine: string, sessionId: string, sinceIso: string, limit = 200): { at: string; actor: string; text: string }[] {
    const rows = this.db.prepare("select at, actor, params from audit where machine = ? and session_id = ? and method = 'sessions.send' and ok = 1 and actor not like 'web:%' and at >= ? order by id desc limit ?").all(machine, sessionId, sinceIso, Math.max(1, Math.min(limit, 500))) as any[];
    const out: { at: string; actor: string; text: string }[] = [];
    for (const r of rows) {
      let p: any = null;
      try { p = typeof r.params === 'string' ? JSON.parse(r.params) : r.params; } catch { continue; }
      if (typeof p?.text === 'string' && p.text.trim()) out.push({ at: r.at, actor: r.actor, text: p.text });
    }
    return out;
  }

  // ---------- sessions ----------
  cacheSession(machine: string, sessionId: string, data: any) {
    const t = now();
    this.db.prepare(`insert into sessions_cache(machine, session_id, data, first_seen, last_seen) values (?,?,?,?,?)
      on conflict(machine, session_id) do update set data = excluded.data, last_seen = excluded.last_seen`).run(machine, sessionId, JSON.stringify(data), t, t);
  }
  touchSessions(machine: string, ids: string[]) {
    if (!ids.length) return;
    const st = this.db.prepare('update sessions_cache set last_seen = ? where machine = ? and session_id = ?');
    const t = now();
    for (const id of ids) st.run(t, machine, id);
  }
  cachedSessions(machine: string, sinceIso: string): any[] {
    return (this.db.prepare('select data from sessions_cache where machine = ? and last_seen >= ? order by last_seen desc').all(machine, sinceIso) as any[]).map(r => JSON.parse(r.data));
  }
  saveUsage(machine: string, sessionId: string, data: any) {
    this.db.prepare(`insert into session_usage(machine, session_id, data, updated_at) values (?,?,?,?)
      on conflict(machine, session_id) do update set data = excluded.data, updated_at = excluded.updated_at`).run(machine, sessionId, JSON.stringify(data), now());
  }
  usage(machine: string, sessionId: string): any | null {
    const r = this.db.prepare('select data from session_usage where machine = ? and session_id = ?').get(machine, sessionId) as any;
    return r ? JSON.parse(r.data) : null;
  }

  // ---------- login ----------
  /** One-time login code (only its hash is stored). */
  createLoginCode(ttlHours = 168): string {
    const code = randomBytes(18).toString('base64url');
    const t = Date.now();
    this.db.prepare('insert into login_codes(code_hash, created_at, expires_at) values (?,?,?)').run(sha256(code), new Date(t).toISOString(), new Date(t + ttlHours * 3600e3).toISOString());
    return code;
  }
  /** Consumes a code; returns true when it was valid and unused. */
  useLoginCode(code: string, by: string): boolean {
    const r = this.db.prepare('select * from login_codes where code_hash = ?').get(sha256(code)) as any;
    if (!r || r.used_at || Date.parse(r.expires_at) < Date.now()) return false;
    const res = this.db.prepare('update login_codes set used_at = ?, used_by = ? where code_hash = ? and used_at is null').run(now(), by, sha256(code));
    return Number(res.changes) === 1;
  }
  createWebSession(userAgent: string | null): string {
    const id = randomBytes(24).toString('base64url');
    this.db.prepare('insert into web_sessions(id_hash, created_at, last_seen, user_agent) values (?,?,?,?)').run(sha256(id), now(), now(), userAgent);
    return id;
  }
  webSession(id: string): { id_hash: string; created_at: string; last_seen: string } | null {
    const r = this.db.prepare('select * from web_sessions where id_hash = ?').get(sha256(id)) as any;
    if (!r) return null;
    if (Date.now() - Date.parse(r.last_seen) > 60e3) this.db.prepare('update web_sessions set last_seen = ? where id_hash = ?').run(now(), r.id_hash);
    return r;
  }
  deleteWebSession(id: string) { this.db.prepare('delete from web_sessions where id_hash = ?').run(sha256(id)); }

  // ---------- orders ----------
  insertOrder(o: Record<string, any>): number {
    const t = now();
    const cols = Object.keys(o);
    const r = this.db.prepare(`insert into orders(${[...cols, 'created_at', 'updated_at'].join(', ')}) values (${[...cols, 'a', 'b'].map(() => '?').join(', ')})`).run(...cols.map(c => o[c] as any), t, t);
    return Number(r.lastInsertRowid);
  }
  updateOrder(id: number, patch: Record<string, any>) {
    const cols = Object.keys(patch);
    if (!cols.length) return;
    this.db.prepare(`update orders set ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = ? where id = ?`).run(...cols.map(c => patch[c] as any), now(), id);
  }
  order(id: number): any | null { return (this.db.prepare('select * from orders where id = ?').get(id) as any) || null; }
  orders(opts: { status?: string; sinceIso?: string; all?: boolean } = {}): any[] {
    if (opts.status) return this.db.prepare('select * from orders where status = ? order by id desc').all(opts.status) as any[];
    if (opts.all) return this.db.prepare('select * from orders order by id desc limit 1000').all() as any[];
    return this.db.prepare(`select * from orders where status not in ('done', 'cancelled') or coalesce(closed_at, updated_at) >= ? order by id desc`).all(opts.sinceIso || '1970') as any[];
  }
  /** 0.16.11: orders not started yet (no session) - a start that reached the agent after an error is attached to them */
  unstartedOrders(): any[] { return this.db.prepare(`select * from orders where status = 'new' and session_id is null`).all() as any[]; }
  activeOrders(): any[] { return this.db.prepare(`select * from orders where status in ('in_progress', 'waiting', 'review') and session_id is not null`).all() as any[]; }
  addOrderEvent(e: { orderId: number; type: string; from?: string | null; to?: string | null; actor: string; data?: any }) {
    this.db.prepare('insert into order_events(order_id, at, type, from_status, to_status, actor, data) values (?,?,?,?,?,?,?)').run(
      e.orderId, now(), e.type, e.from ?? null, e.to ?? null, e.actor, e.data === undefined ? null : clip(JSON.stringify(e.data), 8000));
  }
  orderEvents(orderId: number): any[] { return this.db.prepare('select * from order_events where order_id = ? order by id').all(orderId) as any[]; }

  routineOrders(routineId: number, statuses?: string[]): any[] {
    if (statuses?.length) return this.db.prepare(`select * from orders where routine_id = ? and status in (${statuses.map(() => '?').join(',')}) order by id desc`).all(routineId, ...statuses) as any[];
    return this.db.prepare('select * from orders where routine_id = ? order by id desc limit 50').all(routineId) as any[];
  }

  // ---------- routines ----------
  insertRoutine(r: Record<string, any>): number {
    const t = now();
    const cols = Object.keys(r);
    const res = this.db.prepare(`insert into routines(${[...cols, 'created_at', 'updated_at'].join(', ')}) values (${[...cols, 'a', 'b'].map(() => '?').join(', ')})`).run(...cols.map(c => r[c] as any), t, t);
    return Number(res.lastInsertRowid);
  }
  updateRoutine(id: number, patch: Record<string, any>, touch = true) {
    const cols = Object.keys(patch);
    if (!cols.length) return;
    this.db.prepare(`update routines set ${cols.map(c => `${c} = ?`).join(', ')}${touch ? ', updated_at = ?' : ''} where id = ?`).run(...cols.map(c => patch[c] as any), ...(touch ? [now()] : []), id);
  }
  routine(id: number): any | null { return (this.db.prepare('select * from routines where id = ?').get(id) as any) || null; }
  routineByName(name: string): any | null { return (this.db.prepare('select * from routines where name = ?').get(name) as any) || null; }
  routines(): any[] { return this.db.prepare('select * from routines order by name').all() as any[]; }
  deleteRoutine(id: number) { this.db.prepare('delete from routines where id = ?').run(id); this.db.prepare('delete from routine_runs where routine_id = ?').run(id); }
  addRoutineRun(r: { routineId: number; trigger: string; result: string; reason?: string | null; orderId?: number | null; data?: any }): number {
    const res = this.db.prepare('insert into routine_runs(routine_id, at, trigger, result, reason, order_id, data) values (?,?,?,?,?,?,?)').run(
      r.routineId, now(), r.trigger, r.result, r.reason ?? null, r.orderId ?? null, r.data === undefined ? null : clip(JSON.stringify(r.data), 4000));
    return Number(res.lastInsertRowid);
  }
  /** 0.15.0: session runs - fields of one run (result, session, usage, summary, ...). */
  updateRoutineRun(runId: number, patch: Record<string, any>) {
    const cols = Object.keys(patch);
    if (!cols.length) return;
    this.db.prepare(`update routine_runs set ${cols.map(c => `${c} = ?`).join(', ')} where id = ?`).run(...cols.map(c => patch[c] as any), runId);
  }
  routineRun(runId: number): any | null { return (this.db.prepare('select * from routine_runs where id = ?').get(runId) as any) || null; }
  /** session runs still in progress (result `running`), all routines or one */
  runningRoutineRuns(routineId?: number): any[] {
    return routineId === undefined ? this.db.prepare("select * from routine_runs where result = 'running' order by id").all() as any[] : this.db.prepare("select * from routine_runs where result = 'running' and routine_id = ? order by id").all(routineId) as any[];
  }
  routineRunsSince(routineId: number, sinceIso: string): any[] { return this.db.prepare('select * from routine_runs where routine_id = ? and at >= ? order by id desc').all(routineId, sinceIso) as any[]; }
  setRunOutcome(runId: number, outcome: string) { this.db.prepare('update routine_runs set outcome = ?, outcome_at = ? where id = ?').run(outcome, now(), runId); }
  runByOrder(orderId: number): any | null { return (this.db.prepare('select * from routine_runs where order_id = ? order by id desc limit 1').get(orderId) as any) || null; }
  routineRuns(routineId: number, limit = 50): any[] { return this.db.prepare('select * from routine_runs where routine_id = ? order by id desc limit ?').all(routineId, Math.max(1, Math.min(limit, 500))) as any[]; }
  routineRunStats(routineId: number, sinceIso: string): { result: string; n: number }[] { return this.db.prepare('select result, count(*) as n from routine_runs where routine_id = ? and at >= ? group by result').all(routineId, sinceIso) as any[]; }

  // ---------- notifications ----------
  /** New notification; the same key a second time returns null (deduplication). */
  addNotification(n: { kind: string; key: string; title: string; body?: string | null; url?: string | null; data?: any }): any | null {
    const t = now();
    const r = this.db.prepare('insert or ignore into notifications(at, kind, key, title, body, url, data) values (?,?,?,?,?,?,?)').run(t, n.kind, n.key, n.title, n.body ?? null, n.url ?? null, n.data === undefined ? null : clip(JSON.stringify(n.data), 4000));
    if (Number(r.changes) !== 1) return null;
    return { id: Number(r.lastInsertRowid), at: t, kind: n.kind, key: n.key, title: n.title, body: n.body ?? null, url: n.url ?? null };
  }
  markNotificationSent(id: number, info: string) { this.db.prepare('update notifications set sent = ? where id = ?').run(info, id); }
  notifications(limit = 50): any[] { return this.db.prepare('select id, at, kind, key, title, body, url, sent from notifications order by id desc limit ?').all(Math.max(1, Math.min(limit, 500))) as any[]; }

  // ---------- session inbox (0.16.3) ----------
  private inboxRow(r: any) {
    return r ? { id: r.id, machine: r.machine, sessionId: r.session_id, text: r.text, images: JSON.parse(r.images || '[]'), force: !!r.force, submit: !!r.submit, confirm: !!r.confirm, actor: r.actor, service: !!r.service, reason: r.reason, status: r.status, attempts: r.attempts, error: r.error, draft: r.draft, createdAt: r.created_at, updatedAt: r.updated_at, deliveredAt: r.delivered_at, kind: r.kind ?? null, batch: r.batch ?? null, notBefore: r.not_before ?? null } : null;
  }
  inboxAdd(m: { machine: string; sessionId: string; text: string; images?: string[]; force: boolean; submit: boolean; confirm: boolean; actor: string; service: boolean; reason: string; kind?: string | null; batch?: string | null; notBefore?: string | null }): number {
    const t = now();
    const r = this.db.prepare(`insert into session_inbox(machine, session_id, text, force, submit, confirm, actor, service, reason, status, created_at, updated_at, images, kind, batch, not_before) values (?,?,?,?,?,?,?,?,?,'queued',?,?,?,?,?,?)`)
      .run(m.machine, m.sessionId, m.text, m.force ? 1 : 0, m.submit ? 1 : 0, m.confirm ? 1 : 0, m.actor, m.service ? 1 : 0, m.reason, t, t, JSON.stringify(m.images || []), m.kind ?? null, m.batch ?? null, m.notBefore ?? null);
    return Number(r.lastInsertRowid);
  }
  inboxGet(id: number): any | null { return this.inboxRow(this.db.prepare('select * from session_inbox where id = ?').get(id)); }
  /** Queued messages of a session, oldest first (a message being delivered blocks the ones after it). */
  inboxOpen(machine: string, sessionId: string): any[] {
    const rows = this.db.prepare(`select * from session_inbox where machine = ? and session_id = ? and status in ('queued', 'delivering') order by id`).all(machine, sessionId) as any[];
    const out: any[] = [];
    for (const r of rows) { if (r.status === 'delivering') return []; out.push(this.inboxRow(r)); }
    return out;
  }
  /** Messages of a session still waiting or being delivered, up to and including `uptoId` (FIFO and positions). */
  inboxPending(machine: string, sessionId: string, uptoId = Number.MAX_SAFE_INTEGER, plainOnly = false): number {
    return Number((this.db.prepare(`select count(*) as n from session_inbox where machine = ? and session_id = ? and status in ('queued', 'delivering') and id <= ?${plainOnly ? ' and batch is null' : ''}`).get(machine, sessionId, uptoId) as any).n);
  }
  /** The same text from the same sender, still waiting or delivered since `since` (duplicate check, 0.18.16). */
  inboxDuplicate(machine: string, sessionId: string, actor: string, text: string, since: string): any | null {
    return this.inboxRow(this.db.prepare(`select * from session_inbox where machine = ? and session_id = ? and actor = ? and text = ? and (status in ('queued', 'delivering') or (status = 'delivered' and delivered_at >= ?)) order by id desc limit 1`).get(machine, sessionId, actor, text, since));
  }
  /** A waiting message goes to another session (collected reports follow the coordinator, 0.18.16). */
  inboxMove(id: number, machine: string, sessionId: string, note: string) {
    this.db.prepare(`update session_inbox set machine = ?, session_id = ?, error = ?, updated_at = ? where id = ? and status = 'queued'`).run(machine, sessionId, note, now(), id);
  }
  /** 0.28.6: waiting messages of a session that /clear replaced move to its successor (same order). */
  inboxRename(machine: string, from: string, to: string, note: string): number {
    return Number(this.db.prepare(`update session_inbox set session_id = ?, error = ?, updated_at = ? where machine = ? and session_id = ? and status = 'queued'`).run(to, note, now(), machine, from).changes);
  }
  /** Sessions with queued messages. */
  inboxSessions(): { machine: string; sessionId: string }[] {
    return (this.db.prepare(`select distinct machine, session_id from session_inbox where status = 'queued'`).all() as any[]).map(r => ({ machine: r.machine, sessionId: r.session_id }));
  }
  /** Waiting messages and the last day's outcomes of a session (newest last). */
  inboxList(machine: string, sessionId: string): any[] {
    const since = new Date(Date.now() - 24 * 3600e3).toISOString();
    return (this.db.prepare(`select * from session_inbox where machine = ? and session_id = ? and (status in ('queued', 'delivering') or updated_at >= ?) order by id desc limit 100`).all(machine, sessionId, since) as any[]).map(r => this.inboxRow(r)).reverse();
  }
  inboxSet(id: number, p: { status?: string; attempts?: number; error?: string | null; deliveredAt?: string; draft?: string | null }) {
    const cur = this.db.prepare('select * from session_inbox where id = ?').get(id) as any;
    if (!cur) return;
    this.db.prepare('update session_inbox set status = ?, attempts = ?, error = ?, delivered_at = ?, draft = ?, updated_at = ? where id = ?')
      .run(p.status ?? cur.status, p.attempts ?? cur.attempts, p.error === undefined ? cur.error : p.error, p.deliveredAt ?? cur.delivered_at, p.draft === undefined ? cur.draft : p.draft, now(), id);
  }
  /** After a hub restart: a delivery in progress has an unknown outcome - never resent automatically. */
  inboxRecover(): number {
    const r = this.db.prepare(`update session_inbox set status = 'uncertain', error = 'the hub stopped during delivery - the message may have reached the session', updated_at = ? where status = 'delivering'`).run(now());
    return Number(r.changes);
  }

  // ---------- decision relay ----------
  relay(id: string): any | null {
    const r = this.db.prepare('select * from decision_relays where id = ?').get(id) as any;
    return r ? { ...JSON.parse(r.payload), delivery: r.delivery, error: r.error, revokedAt: r.revoked_at, revokedBy: r.revoked_by, reason: r.reason } : null;
  }
  relayRequest(actor: string, requestId: string): any | null {
    const r = this.db.prepare('select id from decision_relays where actor = ? and request_id = ?').get(actor, requestId) as any;
    return r ? this.relay(r.id) : null;
  }
  relays(machine?: string, sessionId?: string): any[] {
    const rows = machine && sessionId
      ? this.db.prepare('select id from decision_relays where machine = ? and session_id = ? order by rowid desc limit 200').all(machine, sessionId)
      : this.db.prepare('select id from decision_relays order by rowid desc limit 200').all();
    return (rows as any[]).map(r => this.relay(r.id));
  }
  createRelay(r: any) {
    this.db.prepare('insert into decision_relays(id, actor, request_id, machine, session_id, payload, delivery) values (?,?,?,?,?,?,?)')
      .run(r.id, r.actor, r.requestId, r.machine, r.sessionId, JSON.stringify(r), 'pending');
  }
  relayDelivery(id: string, delivery: string, error: string | null = null) {
    this.db.prepare('update decision_relays set delivery = ?, error = ? where id = ?').run(delivery, error, id);
  }
  revokeRelay(id: string, actor: string, reason: string) {
    this.db.prepare('update decision_relays set revoked_at = ?, revoked_by = ?, reason = ? where id = ? and revoked_at is null').run(now(), actor, reason, id);
    return this.relay(id);
  }

  // ---------- service tokens ----------
  /** New service token (only its sha256 is stored); an existing name gets a new token (rotation) and the old one stops working. */
  createServiceToken(name: string, scopes: string[], relayBinding?: { machine: string; sessionId: string }): string {
    if (scopes.includes('relay') && (!relayBinding?.machine || !relayBinding?.sessionId || relayBinding.sessionId === 'jarl')) throw new Error('relay requires an explicit machine and session UUID binding');
    const token = `lhs_${randomBytes(24).toString('base64url')}`;
    this.db.prepare(`insert into service_tokens(name, token_hash, scopes, created_at, relay_binding) values (?,?,?,?,?)
      on conflict(name) do update set token_hash = excluded.token_hash, scopes = excluded.scopes, created_at = excluded.created_at, revoked_at = null, last_used_at = null, relay_binding = excluded.relay_binding`)
      .run(name, sha256(token), JSON.stringify(scopes), now(), relayBinding ? JSON.stringify(relayBinding) : null);
    return token;
  }
  serviceToken(token: string): { name: string; scopes: string[]; relayBinding?: { machine: string; sessionId: string } } | null {
    const r = this.db.prepare('select * from service_tokens where token_hash = ? and revoked_at is null').get(sha256(token)) as any;
    if (!r) return null;
    if (!r.last_used_at || Date.now() - Date.parse(r.last_used_at) > 60e3) this.db.prepare('update service_tokens set last_used_at = ? where id = ?').run(now(), r.id);
    return { name: r.name, scopes: JSON.parse(r.scopes), ...(r.relay_binding ? { relayBinding: JSON.parse(r.relay_binding) } : {}) };
  }
  serviceTokens(): any[] { return (this.db.prepare('select name, scopes, relay_binding, created_at, last_used_at, revoked_at from service_tokens order by name').all() as any[]).map(r => ({ ...r, scopes: JSON.parse(r.scopes) })); }
  /** 0.16.0: adds scopes to an active token without rotating it (e.g. propose for the existing dispatcher token) */
  addServiceTokenScopes(name: string, add: string[]): string[] | null {
    if (add.includes('relay')) throw new Error('relay cannot be added to shared tokens; create a dedicated session-bound token');
    const r = this.db.prepare('select scopes from service_tokens where name = ? and revoked_at is null').get(name) as any;
    if (!r) return null;
    const scopes = [...new Set([...JSON.parse(r.scopes), ...add])];
    this.db.prepare('update service_tokens set scopes = ? where name = ? and revoked_at is null').run(JSON.stringify(scopes), name);
    return scopes;
  }
  /** 0.16.17: the session a worker token belongs to (set after the session started; moved by /clear). */
  setServiceTokenBinding(name: string, binding: { machine: string; sessionId: string }) {
    this.db.prepare('update service_tokens set relay_binding = ? where name = ? and revoked_at is null').run(JSON.stringify(binding), name);
  }
  /** 0.16.17: active worker tokens bound to a session (normally one). */
  workerTokensFor(machine: string, sessionId: string): string[] {
    return (this.db.prepare("select name, scopes, relay_binding from service_tokens where revoked_at is null and relay_binding is not null").all() as any[])
      .filter(r => JSON.parse(r.scopes).includes('worker')).filter(r => { const b = JSON.parse(r.relay_binding); return b.machine === machine && b.sessionId === sessionId; }).map(r => r.name);
  }
  /** 0.23.9: active relay tokens bound to `from` are bound to `to` (the coordinator selection moved); returns their names. */
  moveRelayTokens(from: { machine: string; sessionId: string }, to: { machine: string; sessionId: string }): string[] {
    const names = (this.db.prepare('select name, scopes, relay_binding from service_tokens where revoked_at is null and relay_binding is not null').all() as any[])
      .filter(r => JSON.parse(r.scopes).includes('relay')).filter(r => { const b = JSON.parse(r.relay_binding); return b.machine === from.machine && b.sessionId === from.sessionId; }).map(r => r.name as string);
    for (const name of names) this.setServiceTokenBinding(name, { machine: to.machine, sessionId: to.sessionId });
    return names;
  }
  revokeServiceToken(name: string): boolean { return Number(this.db.prepare('update service_tokens set revoked_at = ? where name = ? and revoked_at is null').run(now(), name).changes) === 1; }

  // ---------- armory ----------
  armories(): { name: string; node: string | null; path: string; autoCommit: boolean; createdAt: string; updatedAt: string; actor: string | null }[] {
    return (this.db.prepare('select * from armories order by created_at, name').all() as any[]).map(r => ({ name: r.name, node: r.node, path: r.path, autoCommit: !!r.auto_commit, createdAt: r.created_at, updatedAt: r.updated_at, actor: r.actor }));
  }
  upsertArmory(a: { name: string; node: string | null; path: string; autoCommit: boolean }, actor: string) {
    const t = now();
    this.db.prepare(`insert into armories(name, node, path, auto_commit, created_at, updated_at, actor) values (?,?,?,?,?,?,?)
      on conflict(name) do update set node = excluded.node, path = excluded.path, auto_commit = excluded.auto_commit, updated_at = excluded.updated_at, actor = excluded.actor`).run(a.name, a.node, a.path, a.autoCommit ? 1 : 0, t, t, actor);
  }
  deleteArmory(name: string): boolean { return Number(this.db.prepare('delete from armories where name = ?').run(name).changes) === 1; }
  enrollments(): { node: string; enrolledAt: string; actor: string }[] { return (this.db.prepare('select * from armory_enrollments order by node').all() as any[]).map(r => ({ node: r.node, enrolledAt: r.enrolled_at, actor: r.actor })); }
  /** Enrollment of a node's tool target: claude (the original node enrollment) or codex. */
  enrollment(node: string, tool = 'claude'): { node: string; enrolledAt: string; actor: string } | null {
    const r = (tool === 'claude' ? this.db.prepare('select * from armory_enrollments where node = ?').get(node) : this.db.prepare('select * from armory_tool_enrollments where node = ? and tool = ?').get(node, tool)) as any;
    return r ? { node: r.node, enrolledAt: r.enrolled_at, actor: r.actor } : null;
  }
  setEnrollment(node: string, actor: string | null, tool = 'claude') {
    if (tool !== 'claude') {
      if (actor === null) this.db.prepare('delete from armory_tool_enrollments where node = ? and tool = ?').run(node, tool);
      else this.db.prepare('insert into armory_tool_enrollments(node, tool, enrolled_at, actor) values (?,?,?,?) on conflict(node, tool) do nothing').run(node, tool, now(), actor);
      return;
    }
    if (actor === null) this.db.prepare('delete from armory_enrollments where node = ?').run(node);
    else this.db.prepare('insert into armory_enrollments(node, enrolled_at, actor) values (?,?,?) on conflict(node) do nothing').run(node, now(), actor);
  }
  addArmoryHistory(h: { actor: string; action: string; node?: string | null; armory?: string | null; summary: string; data?: any; ok?: boolean; error?: string | null }): number {
    const r = this.db.prepare('insert into armory_history(at, actor, action, node, armory, summary, data, ok, error) values (?,?,?,?,?,?,?,?,?)').run(
      now(), h.actor, h.action, h.node ?? null, h.armory ?? null, clip(h.summary, 2000)!, h.data === undefined ? null : clip(JSON.stringify(h.data), 64000), h.ok === false ? 0 : 1, clip(h.error ?? null, 2000));
    return Number(r.lastInsertRowid);
  }
  armoryHistory(limit = 100, filter: { node?: string; armory?: string } = {}): any[] {
    const l = Math.max(1, Math.min(limit, 1000));
    const where: string[] = [], args: any[] = [];
    if (filter.node) { where.push('node = ?'); args.push(filter.node); }
    if (filter.armory) { where.push('armory = ?'); args.push(filter.armory); }
    return (this.db.prepare(`select * from armory_history ${where.length ? 'where ' + where.join(' and ') : ''} order by id desc limit ?`).all(...args, l) as any[])
      .map(r => ({ id: r.id, at: r.at, actor: r.actor, action: r.action, node: r.node, armory: r.armory, summary: r.summary, data: r.data ? JSON.parse(r.data) : null, ok: !!r.ok, error: r.error }));
  }
  addProposal(p: { actor: string; source: string | null; armory: string; title: string; reason: string | null; files: any[] }): number {
    return Number(this.db.prepare('insert into armory_proposals(at, actor, source, armory, title, reason, files) values (?,?,?,?,?,?,?)').run(
      now(), p.actor, p.source, p.armory, p.title, p.reason, JSON.stringify(p.files)).lastInsertRowid);
  }
  private proposalRow(r: any) {
    return r ? { id: r.id, at: r.at, actor: r.actor, source: r.source, armory: r.armory, title: r.title, reason: r.reason, files: JSON.parse(r.files), status: r.status, decidedAt: r.decided_at, decidedBy: r.decided_by, note: r.note, result: r.result ? JSON.parse(r.result) : null } : null;
  }
  proposal(id: number): any | null { return this.proposalRow(this.db.prepare('select * from armory_proposals where id = ?').get(id)); }
  proposals(filter: { status?: string; limit?: number } = {}): any[] {
    const l = Math.max(1, Math.min(filter.limit || 100, 500));
    const rows = filter.status ? this.db.prepare('select * from armory_proposals where status = ? order by id desc limit ?').all(filter.status, l) : this.db.prepare('select * from armory_proposals order by id desc limit ?').all(l);
    return (rows as any[]).map(r => this.proposalRow(r));
  }
  /** open -> accepted / rejected / superseded, once (false = the proposal was no longer open) */
  decideProposal(id: number, status: 'accepted' | 'rejected' | 'superseded', by: string, note: string | null, result: any = null): boolean {
    const r = this.db.prepare("update armory_proposals set status = ?, decided_at = ?, decided_by = ?, note = ?, result = ? where id = ? and status = 'open'").run(status, now(), by, note, result === null ? null : JSON.stringify(result), id);
    return Number(r.changes) === 1;
  }
  addInvitation(i: { team: string; memberId: string; actor: string; provider: string; data: any }): number {
    return Number(this.db.prepare('insert into team_invitations(team, member_id, at, actor, provider, data) values (?,?,?,?,?,?)').run(i.team, i.memberId, now(), i.actor, i.provider, JSON.stringify(i.data)).lastInsertRowid);
  }
  invitations(team?: string): any[] {
    return ((team ? this.db.prepare('select * from team_invitations where team = ? order by id desc').all(team) : this.db.prepare('select * from team_invitations order by id desc').all()) as any[])
      .map(r => ({ id: r.id, team: r.team, memberId: r.member_id, at: r.at, actor: r.actor, provider: r.provider, data: r.data ? JSON.parse(r.data) : null, removedAt: r.removed_at }));
  }
  markInvitationRemoved(team: string, memberId: string) { this.db.prepare('update team_invitations set removed_at = ? where team = ? and member_id = ? and removed_at is null').run(now(), team, memberId); }

  // ---------- kv ----------
  kvGet<T = any>(k: string): T | null { const r = this.db.prepare('select v from kv where k = ?').get(k) as any; return r ? JSON.parse(r.v) : null; }
  kvSet(k: string, v: any) { this.db.prepare('insert into kv(k, v, updated_at) values (?,?,?) on conflict(k) do update set v = excluded.v, updated_at = excluded.updated_at').run(k, JSON.stringify(v), now()); }
  /** 0.23.0: keys with a prefix (newest first by key), without their values */
  kvKeys(prefix: string): { k: string; updatedAt: string }[] {
    return (this.db.prepare("select k, updated_at from kv where substr(k, 1, ?) = ? order by k desc").all(prefix.length, prefix) as any[]).map(r => ({ k: r.k, updatedAt: r.updated_at }));
  }
}
