// Database schema versioning: migration of a v0 database (schema and values from before 0.8.0) to v1 - backup with
// VACUUM INTO, column rename, status / createdBy values, usage keys JL -> LU, dropped caches, untouched history,
// idempotency; a fresh database starts at v1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, migrateV1, luKey, renameLuKeys, SCHEMA_VERSION } from '../src/db.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

// schema before 0.8.0 (server 0.7.0), including the columns added by the old column migrations
const OLD_SCHEMA = `
create table if not exists machines (
  name text primary key, type text not null, config text not null, enabled integer not null default 1,
  created_at text not null, last_seen text, last_info text, source text not null default 'config'
);
create table if not exists audit (
  id integer primary key autoincrement, at text not null, actor text not null, machine text, method text not null,
  session_id text, params text, ok integer not null, result text, error text, duration_ms integer
);
create index if not exists audit_at on audit(at);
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
create table if not exists orders (
  id integer primary key autoincrement, title text not null, brief text not null, role text, machine text not null, cwd text not null,
  model text, effort text, permission_mode text, worktree_mode integer, status text not null, session_id text, session_cwd text, worktree text,
  result text, result_at text, links text, legacy_task_url text, created_by text not null, actor text, test integer not null default 0,
  usage text, seen_working integer not null default 0, last_state text, error text,
  created_at text not null, updated_at text not null, started_at text, closed_at text, routine_id integer, timeout_at text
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
create table if not exists routines (
  id integer primary key autoincrement, name text not null unique, cron text not null, tz text not null default 'Europe/Warsaw',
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
`;

// Synthetic database timestamps and weekly reset anchor (9 Nov 2024 10:00 UTC).
const T = '2024-11-03T10:00:00.000Z';
const ORDER_USAGE = { jl: 114, usd: 0.00085, pctWeekJl: 0.01, pctWeekUsd: 0.02, messages: 2, tokens: { in: 1000 }, subagentsJl: 0, calibration: 'prior', at: T };
const SESSION_USAGE = { tokens: { in: 1000 }, jl: 114, jlBy: { input: 20, output: 50 }, pctWeekJl: 0.01, main: { jl: 114, models: [{ model: 'claude-haiku-5-5', jl: 114, usd: 0.1 }] }, subagents: { jl: 0, models: [] }, week: { jl: 10, pctWeekJl: 0.001 }, calibration: { jlPerPercent: 1400000, usdPerPercent: 20, source: 'prior', label: 'priors', at: null } };
const PERIODS = { periods: { '1': { start: 1, end: 2, jl: 9000, jlWeekly: 8000, usd: 1, usdWeekly: 1, sessions: [{ machine: 'hub', subJl: 5, jl: 10, jlWeekly: 10 }], routines: [], projects: [], machines: [], kinds: [] } }, historyAt: 5, historyFromMs: 1 };

/** A v0 database file with the old schema and old values. */
function makeV0(path: string) {
  const d = new DatabaseSync(path);
  d.exec(OLD_SCHEMA);
  const ins = (sql: string, ...v: any[]) => d.prepare(sql).run(...v);
  const statuses = ['nowe', 'w_toku', 'czeka_na_ciebie', 'do_przegladu', 'gotowe', 'anulowane'];
  statuses.forEach((st, i) => ins(`insert into orders(title, brief, machine, cwd, status, legacy_task_url, created_by, usage, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)`,
    `order ${i}`, 'b', 'hub', '/home/dev/acme-app', st, i === 0 ? 'https://tasks.example.com/t/1' : null, i === 1 ? 'dispatcher' : 'alice', i === 4 ? JSON.stringify(ORDER_USAGE) : null, T, T));
  ins(`insert into order_events(order_id, at, type, from_status, to_status, actor, data) values (1, ?, 'created', null, 'nowe', 'web:abc', ?)`, T, JSON.stringify({ createdBy: 'alice', test: false }));
  ins(`insert into order_events(order_id, at, type, from_status, to_status, actor, data) values (2, ?, 'auto', 'w_toku', 'czeka_na_ciebie', 'longhall', ?)`, T, JSON.stringify({ reason: 'old reason', status: 'w_toku', nested: { to: 'do_przegladu' } }));
  ins(`insert into order_events(order_id, at, type, from_status, to_status, actor, data) values (5, ?, 'closed', 'do_przegladu', 'gotowe', 'web:abc', null)`, T);
  ins(`insert into routines(name, cron, template, created_by, created_at, updated_at) values ('r1', '* * * * *', '{}', 'alice', ?, ?)`, T, T);
  ins(`insert into routines(name, cron, template, created_by, created_at, updated_at) values ('r2', '* * * * *', '{}', 'service:dispatcher', ?, ?)`, T, T);
  ins(`insert into routines(name, cron, template, created_by, created_at, updated_at) values ('r3', '* * * * *', '{}', 'token', ?, ?)`, T, T);
  ins(`insert into routine_runs(routine_id, at, trigger, result, order_id, outcome) values (1, ?, 'cron', 'started', 4, 'do_przegladu')`, T);
  ins(`insert into routine_runs(routine_id, at, trigger, result, order_id, outcome) values (1, ?, 'cron', 'started', 5, 'timeout')`, T);
  ins(`insert into notifications(at, kind, key, title, body) values (?, 'review', 'order-review:4:x', 'old title', ?)`, T, JSON.stringify({ status: 'do_przegladu' }));
  ins(`insert into audit(at, actor, method, params, ok) values (?, 'web:abc', 'orders.move', ?, 1)`, T, JSON.stringify({ to: 'gotowe', jl: 1 }));
  ins(`insert into service_tokens(name, token_hash, scopes, created_at) values ('dispatcher', 'h', '["read"]', ?)`, T);
  ins(`insert into machines(name, type, config, created_at) values ('hub', 'local', '{}', ?)`, T);
  ins(`insert into sessions_cache(machine, session_id, data, first_seen, last_seen) values ('hub', 's1', '{"jl":1}', ?, ?)`, T, T);
  ins(`insert into session_usage(machine, session_id, data, updated_at) values ('hub', 's1', ?, ?)`, JSON.stringify(SESSION_USAGE), T);
  for (const [k, v] of Object.entries({
    calibration: { jlPerPercent: 2e6, usdPerPercent: 25, source: 'measured', label: 'limit', at: T },
    'usage-periods': PERIODS,
    'usage-report:7': { at: 1, data: { total: { jl: 1 } } },
    'usage-report:14': { at: 1, data: {} },
    'five-hour-current': { start: 1, end: 2 },
    'week-reset-anchor': 1731146400000,
    'dirs:hub': [{ path: '/home/dev/acme-app', name: 'acme-app' }],
    'limits:override': null,
  })) ins('insert into kv(k, v, updated_at) values (?,?,?)', k, JSON.stringify(v), T);
  d.close();
}

const count = (d: any, t: string) => Number(d.prepare(`select count(*) as n from ${t}`).get().n);
const TABLES = ['orders', 'order_events', 'routines', 'routine_runs', 'notifications', 'audit', 'service_tokens', 'machines', 'sessions_cache', 'session_usage'];
const snapshot = (d: any) => JSON.stringify(Object.fromEntries([...TABLES, 'kv'].map(t => [t, d.prepare(`select * from ${t} order by rowid`).all()])));

test('luKey / renameLuKeys: generic JL -> LU key rename, values kept, idempotent', () => {
  assert.deepEqual(['jl', 'jlBy', 'jlPerPercent', 'pctWeekJl', 'pctJlEst', 'subJl', 'subagentsJl', 'JL', 'lu', 'job', 'jlx', 'usd'].map(luKey),
    ['lu', 'luBy', 'luPerPercent', 'pctWeekLu', 'pctLuEst', 'subLu', 'subagentsLu', 'LU', 'lu', 'job', 'jlx', 'usd']);
  const v = renameLuKeys({ jl: 1, a: [{ jlWeekly: 2, label: 'jl stays in values' }], b: null });
  assert.deepEqual(v, { lu: 1, a: [{ luWeekly: 2, label: 'jl stays in values' }], b: null });
  assert.deepEqual(renameLuKeys(v), v);
});

test('migration v0 -> v1: backup, task_url, statuses, createdBy, LU keys, dropped caches, history intact, idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-db-'));
  try {
    const path = join(dir, 'server.db');
    const backups = join(dir, 'backups');
    makeV0(path);
    const before = new DatabaseSync(path);
    const counts = Object.fromEntries(TABLES.map(t => [t, count(before, t)]));
    const kvBefore = count(before, 'kv');
    const auditBefore = before.prepare('select * from audit').all();
    const notifBefore = before.prepare('select * from notifications').all();
    assert.equal(Number((before.prepare('pragma user_version').get() as any).user_version), 0);
    before.close();

    const logs: string[] = [];
    const db = new Db(path, { backupDir: backups, log: m => logs.push(m) });
    assert.equal(db.schemaVersion(), SCHEMA_VERSION);
    // backup made with VACUUM INTO before the migration, still at v0 with the old column
    assert.ok(db.backupPath && existsSync(db.backupPath), 'backup file');
    assert.match(db.backupPath!, new RegExp(`backups/server-\\d{8}T\\d{6}Z-pre-v${SCHEMA_VERSION}\\.db$`));
    const bk = new DatabaseSync(db.backupPath!);
    assert.equal(Number((bk.prepare('pragma user_version').get() as any).user_version), 0);
    assert.ok((bk.prepare('pragma table_info(orders)').all() as any[]).some(c => c.name === 'legacy_task_url'));
    assert.deepEqual((bk.prepare('select status from orders order by id').all() as any[]).map(r => r.status), ['nowe', 'w_toku', 'czeka_na_ciebie', 'do_przegladu', 'gotowe', 'anulowane']);
    bk.close();
    assert.ok(logs.some(l => /backup/.test(l)) && logs.some(l => /migrated/.test(l)));

    const d = db.db as any;
    // row counts unchanged (kv: two computed caches dropped)
    for (const t of TABLES) assert.equal(count(d, t), counts[t], t);
    assert.equal(count(d, 'kv'), kvBefore - 3, 'usage-report:7, usage-report:14 and five-hour-current dropped');
    // column rename
    const cols = (d.prepare('pragma table_info(orders)').all() as any[]).map(c => c.name);
    assert.ok(cols.includes('task_url') && !cols.includes('legacy_task_url'));
    assert.equal(db.order(1).task_url, 'https://tasks.example.com/t/1');
    // statuses and createdBy
    assert.deepEqual((d.prepare('select status from orders order by id').all() as any[]).map((r: any) => r.status), ['new', 'in_progress', 'waiting', 'review', 'done', 'cancelled']);
    assert.deepEqual((d.prepare('select created_by from orders order by id').all() as any[]).map((r: any) => r.created_by), ['user', 'dispatcher', 'user', 'user', 'user', 'user']);
    assert.deepEqual((d.prepare('select created_by from routines order by id').all() as any[]).map((r: any) => r.created_by), ['user', 'service:dispatcher', 'token']);
    const ev = db.orderEvents(2)[0];
    assert.deepEqual([ev.from_status, ev.to_status], ['in_progress', 'waiting']);
    assert.deepEqual(JSON.parse(ev.data), { reason: 'old reason', status: 'in_progress', nested: { to: 'review' } });
    assert.equal(db.orderEvents(1)[0].to_status, 'new');
    assert.deepEqual([db.orderEvents(5)[0].from_status, db.orderEvents(5)[0].to_status], ['review', 'done']);
    assert.deepEqual(db.routineRuns(1).map(r => r.outcome).sort(), ['review', 'timeout']);
    // active orders query works with the new values
    assert.deepEqual(db.orders({ sinceIso: '2100-01-01' }).map(o => o.status).sort(), ['in_progress', 'new', 'review', 'waiting']);
    assert.equal(db.orders({ status: 'review' }).length, 1);
    // usage keys
    assert.deepEqual(JSON.parse(db.order(5).usage), { lu: 114, usd: 0.00085, pctWeekLu: 0.01, pctWeekUsd: 0.02, messages: 2, tokens: { in: 1000 }, subagentsLu: 0, calibration: 'prior', at: T });
    const su = db.usage('hub', 's1');
    assert.equal(su.lu, 114);
    assert.deepEqual(su.luBy, { input: 20, output: 50 });
    assert.equal(su.main.models[0].lu, 114);
    assert.equal(su.calibration.luPerPercent, 1400000);
    assert.equal(su.week.pctWeekLu, 0.001);
    assert.ok(!JSON.stringify(su).match(/"jl|Jl"/), 'no jl keys left');
    assert.deepEqual(db.kvGet('calibration'), { luPerPercent: 2e6, usdPerPercent: 25, source: 'measured', label: 'limit', at: T });
    const per = db.kvGet('usage-periods');
    assert.deepEqual([per.periods['1'].lu, per.periods['1'].luWeekly, per.periods['1'].sessions[0].subLu, per.historyAt], [9000, 8000, 5, 5]);
    assert.equal(db.kvGet('usage-report:7'), null);
    assert.equal(db.kvGet('five-hour-current'), null);
    assert.equal(db.kvGet('week-reset-anchor'), 1731146400000);
    assert.deepEqual(db.kvGet('dirs:hub'), [{ path: '/home/dev/acme-app', name: 'acme-app' }]);
    // history is not rewritten
    assert.deepEqual(d.prepare('select * from audit').all(), auditBefore);
    assert.deepEqual(d.prepare('select * from notifications').all(), notifBefore);
    assert.equal(JSON.parse(d.prepare("select data from sessions_cache").get().data).jl, 1, 'sessions_cache untouched');

    // idempotent: running the migration again changes nothing
    const snap = snapshot(d);
    migrateV1(d);
    assert.equal(snapshot(d), snap);
    db.close();
    // reopening a v1 database: no new backup, no changes
    const db2 = new Db(path, { backupDir: backups });
    assert.equal(db2.backupPath, null);
    assert.equal(db2.schemaVersion(), SCHEMA_VERSION);
    assert.equal(snapshot(db2.db), snap);
    assert.equal(readdirSync(backups).filter(f => f.endsWith('.db')).length, 1);
    db2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('legacy task URL prefixes: discover the column, preserve values and backup, quote identifiers', () => {
  for (const column of ['tracker_task_url', 'custom"_task_url']) {
    const dir = mkdtempSync(join(tmpdir(), 'longhall-db-prefix-'));
    try {
      const path = join(dir, 'server.db');
      makeV0(path);
      const old = new DatabaseSync(path);
      old.exec(`alter table orders rename column legacy_task_url to "${column.replace(/"/g, '""')}"`);
      old.close();
      const db = new Db(path);
      try {
        assert.equal(db.order(1).task_url, 'https://tasks.example.com/t/1');
        assert.ok(!(db.db.prepare('pragma table_info(orders)').all() as any[]).some(c => c.name === column));
        const backup = new DatabaseSync(db.backupPath!);
        try { assert.ok((backup.prepare('pragma table_info(orders)').all() as any[]).some(c => c.name === column)); }
        finally { backup.close(); }
        const before = snapshot(db.db);
        migrateV1(db.db);
        assert.equal(snapshot(db.db), before);
      } finally { db.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('ambiguous legacy task URL columns: refuse without changing data, schema or version', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-db-ambiguous-'));
  try {
    const path = join(dir, 'server.db');
    makeV0(path);
    const db = new DatabaseSync(path);
    try {
      db.exec('alter table orders add column alternate_task_url text');
      const before = snapshot(db);
      assert.throws(() => migrateV1(db), /Ambiguous legacy task URL columns/);
      assert.equal(snapshot(db), before);
      assert.equal(Number((db.prepare('pragma user_version').get() as any).user_version), 0);
      assert.ok((db.prepare('pragma table_info(orders)').all() as any[]).some(c => c.name === 'legacy_task_url'));
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fresh database: created with the new schema at the current version, no backup, writes work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-db-'));
  try {
    const db = new Db(join(dir, 'state', 'server.db'));
    assert.equal(db.schemaVersion(), SCHEMA_VERSION);
    assert.equal(db.backupPath, null);
    assert.ok(!existsSync(join(dir, 'state', 'backups')));
    const cols = (db.db.prepare('pragma table_info(orders)').all() as any[]).map(c => c.name);
    assert.ok(cols.includes('task_url') && cols.includes('routine_id') && cols.includes('timeout_at') && !cols.includes('legacy_task_url'));
    const id = db.insertOrder({ title: 't', brief: 'b', machine: 'hub', cwd: '/x', status: 'new', created_by: 'user', task_url: 'https://tasks.example.com/1' });
    assert.equal(db.order(id).task_url, 'https://tasks.example.com/1');
    db.close();
    const mem = new Db(':memory:');
    assert.equal(mem.schemaVersion(), SCHEMA_VERSION);
    mem.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration v1 -> v2 (0.10.0): backup, armory tables created, existing data kept, armory helpers work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-db-'));
  try {
    const path = join(dir, 'server.db');
    const v1 = new Db(path);
    const id = v1.insertOrder({ title: 'kept', brief: 'b', machine: 'hub', cwd: '/x', status: 'new', created_by: 'user' });
    for (const t of ['armories', 'armory_enrollments', 'armory_history', 'team_invitations']) v1.db.exec(`drop table ${t}`);
    v1.db.exec('pragma user_version = 1');
    v1.close();
    const db = new Db(path, { backupDir: join(dir, 'backups') });
    assert.equal(db.schemaVersion(), SCHEMA_VERSION);
    assert.match(db.backupPath!, new RegExp(`pre-v${SCHEMA_VERSION}\\.db$`));
    assert.equal(db.order(id).title, 'kept');
    db.upsertArmory({ name: 'team-x', node: 'hub', path: '/srv/team-x', autoCommit: true }, 'web:abc');
    assert.deepEqual(db.armories().map(a => [a.name, a.node, a.autoCommit]), [['team-x', 'hub', true]]);
    db.setEnrollment('hub', 'web:abc');
    db.setEnrollment('hub', 'web:other');
    assert.equal(db.enrollment('hub')!.actor, 'web:abc', 'first enrollment kept');
    db.setEnrollment('hub', null);
    assert.equal(db.enrollment('hub'), null);
    db.addArmoryHistory({ actor: 'web:abc', action: 'deploy', node: 'hub', summary: 'update claudeMd', data: { changes: 1 } });
    assert.equal(db.armoryHistory(10, { node: 'hub' })[0].data.changes, 1);
    assert.ok(db.deleteArmory('team-x'));
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration v2 -> v3 (0.11.0): per-tool enrollment table, Claude Code enrollment kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-db-'));
  try {
    const path = join(dir, 'server.db');
    const v2 = new Db(path);
    v2.setEnrollment('hub', 'web:abc');
    v2.db.exec('drop table armory_tool_enrollments');
    v2.db.exec('pragma user_version = 2');
    v2.close();
    const db = new Db(path, { backupDir: join(dir, 'backups') });
    assert.equal(db.schemaVersion(), SCHEMA_VERSION);
    assert.match(db.backupPath!, new RegExp(`pre-v${SCHEMA_VERSION}\\.db$`));
    assert.equal(db.enrollment('hub')!.actor, 'web:abc');
    assert.equal(db.enrollment('hub', 'codex'), null);
    db.setEnrollment('hub', 'web:x', 'codex');
    assert.equal(db.enrollment('hub', 'codex')!.actor, 'web:x');
    db.setEnrollment('hub', null);
    assert.equal(db.enrollment('hub'), null);
    assert.ok(db.enrollment('hub', 'codex'), 'unenrolling Claude Code keeps the Codex target');
    db.setEnrollment('hub', null, 'codex');
    assert.equal(db.enrollment('hub', 'codex'), null);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('0.16.11: relayedSends - successful sends of non-panel actors to one session, newest first, with the full text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lh-relayed-'));
  try {
    const db = new Db(join(dir, 'h.db'));
    const send = (actor: string, sid: string, text: string, ok = true) => db.audit({ actor, machine: 'mac', method: 'sessions.send', sessionId: sid, params: { sessionId: sid, text }, ok });
    send('service:dispatcher', 's1', 'From the dispatcher: first');
    send('web:abc', 's1', 'typed by the user');
    send('service:dispatcher (inbox #3)', 's1', 'From the dispatcher: queued, delivered later');
    send('service:dispatcher', 's1', 'refused', false);
    send('service:dispatcher', 's2', 'another session');
    db.audit({ actor: 'service:dispatcher', machine: 'mac', method: 'sessions.set', sessionId: 's1', params: { sessionId: 's1', text: 'not a send' }, ok: true });
    const r = db.relayedSends('mac', 's1', new Date(Date.now() - 3600e3).toISOString());
    assert.deepEqual(r.map(x => [x.actor, x.text]), [['service:dispatcher (inbox #3)', 'From the dispatcher: queued, delivered later'], ['service:dispatcher', 'From the dispatcher: first']]);
    assert.equal(db.relayedSends('mac', 's1', new Date(Date.now() + 3600e3).toISOString()).length, 0, 'older than the window');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
