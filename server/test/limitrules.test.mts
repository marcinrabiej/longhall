// 0.22.0: several limit rules per routine (skip a start at / stop a running run at a % of each limit), the legacy
// single threshold kept as a rule and mirrored, the stop of a session run (turn interrupted, session left open) and
// of an order, and the one-time retry of a cron run skipped at a limit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { RoutineService } from '../src/routinesvc.mjs';
import { routineRow, limitRulesOf, evaluatePolicies, postDue, RESULT_LABEL, retryNextTry, tickLabel, RoutineError, resetUseDue, resetKey, type RuleReading } from '../src/routines.mjs';
import { DEFAULT_LIMIT_ID } from '../../agent/src/limits/model.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 5000, what = 'condition') { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); } throw new Error(`not met in time: ${what}`); }
const MIN = 60e3;
const tpl = { title: 't', brief: 'b', machine: 'fake', cwd: '/x' };
const base = { name: 'lr', cron: '0 3 * * *', template: tpl };

// ---------- pure functions ----------

test('limitRules validation: every error case is a PARAMS error with a clear message', () => {
  const bad = (limitRules: any, re: RegExp) => assert.throws(() => routineRow({ ...base, limitRules }), (e: any) => e instanceof RoutineError && e.code === 'PARAMS' && re.test(e.message), String(re));
  bad('x', /limitRules: a list of \{limitId, skipAtPct, stopAtPct\}/);
  bad(Array.from({ length: 7 }, (_, i) => ({ limitId: `anthropic:x${i}`, skipAtPct: 50 })), /limitRules: up to 6 rules/);
  bad([null], /limitRules\[0\]: \{limitId, skipAtPct, stopAtPct\}/);
  bad([{ limitId: 'Bad Id', skipAtPct: 50 }], /limitRules\[0\]\.limitId: a limit id/);
  bad([{ skipAtPct: 50 }], /limitRules\[0\]\.limitId/);
  for (const v of [0, -1, 101, '50', NaN]) bad([{ limitId: 'anthropic:session', skipAtPct: v }], /limitRules\[0\]\.skipAtPct: a % above 0 and up to 100, or null/);
  for (const v of [0, 100.5, true]) bad([{ limitId: 'anthropic:session', stopAtPct: v }], /limitRules\[0\]\.stopAtPct: a % above 0 and up to 100, or null/);
  bad([{ limitId: 'anthropic:session' }], /limitRules\[0\]: give skipAtPct, stopAtPct or both/);
  bad([{ limitId: 'anthropic:session', skipAtPct: null, stopAtPct: null }], /give skipAtPct, stopAtPct or both/);
  bad([{ limitId: 'anthropic:session', skipAtPct: 90, stopAtPct: 90 }], /limitRules\[0\]\.stopAtPct: must be greater than skipAtPct \(90 <= 90\)/);
  bad([{ limitId: 'anthropic:session', skipAtPct: 90, stopAtPct: 80 }], /must be greater than skipAtPct/);
  bad([{ limitId: 'anthropic:session', skipAtPct: 50 }, { limitId: 'anthropic:session', stopAtPct: 90 }], /limitRules\[1\]\.limitId: anthropic:session is used by another rule/);
  for (const v of [0, 169, 1.5, '3', -2]) assert.throws(() => routineRow({ ...base, limitRetryHours: v as any }), /limitRetryHours: whole hours 1-168, or null \(off\)/);
  assert.equal(routineRow({ ...base, limitRetryHours: 1 }).limit_retry_hours, 1);
  assert.equal(routineRow({ ...base, limitRetryHours: 168 }).limit_retry_hours, 168);
  assert.equal(routineRow({ ...base, limitRetryHours: null }).limit_retry_hours, null);
  assert.ok(!('limit_retry_hours' in routineRow(base)), 'absent = column default (off)');
  assert.ok(!('limit_rules' in routineRow(base)), 'a legacy create stays without rules');
  // valid: both thresholds, only one of them, 6 rules
  const ok = routineRow({ ...base, limitRules: [{ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: 90 }, { limitId: 'anthropic:week:fable', stopAtPct: 95 }, { limitId: 'openai:codex:primary', skipAtPct: 99.5 }] });
  assert.deepEqual(JSON.parse(ok.limit_rules), [{ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: 90 }, { limitId: 'anthropic:week:fable', skipAtPct: null, stopAtPct: 95 }, { limitId: 'openai:codex:primary', skipAtPct: 99.5, stopAtPct: null }]);
  assert.doesNotThrow(() => routineRow({ ...base, limitRules: Array.from({ length: 6 }, (_, i) => ({ limitId: `anthropic:x${i}`, skipAtPct: 50 })) }));
});

test('effective rules: limit_rules when set, else the legacy threshold as one skip rule; the legacy columns mirror the first rule', () => {
  assert.deepEqual(limitRulesOf({ limit_rules: null, limit_threshold: 85, limit_id: null }), [{ limitId: DEFAULT_LIMIT_ID, skipAtPct: 85, stopAtPct: null }]);
  assert.deepEqual(limitRulesOf({ limit_rules: null, limit_threshold: 70, limit_id: 'anthropic:week:fable' }), [{ limitId: 'anthropic:week:fable', skipAtPct: 70, stopAtPct: null }]);
  assert.deepEqual(limitRulesOf({ limit_rules: null, limit_threshold: null, limit_id: 'anthropic:week:fable' }), []);
  assert.deepEqual(limitRulesOf({ limit_rules: '[]', limit_threshold: 85, limit_id: null }), [], 'an empty list wins over the legacy columns');
  assert.deepEqual(limitRulesOf({ limit_rules: '[{"limitId":"anthropic:session","stopAtPct":90}]', limit_threshold: 85 }), [{ limitId: 'anthropic:session', skipAtPct: null, stopAtPct: 90 }]);
  // mirror: the first rule; the default limit as null; legacy fields of the same request ignored
  const m = routineRow({ ...base, limitThresholdPct: 40, limitId: 'openai:codex:primary', limitRules: [{ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: 90 }, { limitId: DEFAULT_LIMIT_ID, skipAtPct: 85 }] });
  assert.deepEqual([m.limit_threshold, m.limit_id], [70, 'anthropic:session']);
  const d = routineRow({ ...base, limitRules: [{ limitId: DEFAULT_LIMIT_ID, skipAtPct: 80 }] });
  assert.deepEqual([d.limit_threshold, d.limit_id], [80, null]);
  const s = routineRow({ ...base, limitRules: [{ limitId: 'anthropic:session', stopAtPct: 90 }] });
  assert.deepEqual([s.limit_threshold, s.limit_id], [null, 'anthropic:session'], 'a stop-only first rule: no legacy threshold');
  const e = routineRow({ ...base, limitRules: [] });
  assert.deepEqual([e.limit_rules, e.limit_threshold, e.limit_id], ['[]', null, null]);
  // null drops the rules; the legacy fields of that request apply
  const n = routineRow({ limitRules: null, limitThresholdPct: 60 }, true, 'lr', { limit_rules: '[]' });
  assert.deepEqual([n.limit_rules, n.limit_threshold, 'limit_id' in n], [null, 60, false]);
});

test('legacy-only update of a routine with rules rewrites the first rule, keeps the others, mirrors, refuses conflicts', () => {
  const cur = { limit_rules: JSON.stringify([{ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: 90 }, { limitId: 'anthropic:week:fable', skipAtPct: null, stopAtPct: 95 }]) };
  const a = routineRow({ limitThresholdPct: 60 }, true, 'lr', cur);
  assert.deepEqual(JSON.parse(a.limit_rules), [{ limitId: 'anthropic:session', skipAtPct: 60, stopAtPct: 90 }, { limitId: 'anthropic:week:fable', skipAtPct: null, stopAtPct: 95 }]);
  assert.deepEqual([a.limit_threshold, a.limit_id], [60, 'anthropic:session']);
  const b = routineRow({ limitId: 'openai:codex:primary' }, true, 'lr', cur);
  assert.equal(JSON.parse(b.limit_rules)[0].limitId, 'openai:codex:primary');
  assert.deepEqual([b.limit_threshold, b.limit_id], [70, 'openai:codex:primary']);
  const c = routineRow({ limitId: null }, true, 'lr', cur);
  assert.equal(JSON.parse(c.limit_rules)[0].limitId, DEFAULT_LIMIT_ID, 'null = the default limit');
  assert.equal(c.limit_id, null);
  // the first rule keeps its stop threshold when the skip threshold is cleared; a rule with neither is removed
  assert.deepEqual(JSON.parse(routineRow({ limitThresholdPct: null }, true, 'lr', cur).limit_rules)[0], { limitId: 'anthropic:session', skipAtPct: null, stopAtPct: 90 });
  const only = { limit_rules: JSON.stringify([{ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: null }, { limitId: 'anthropic:week:fable', skipAtPct: 80, stopAtPct: null }]) };
  const r = routineRow({ limitThresholdPct: null }, true, 'lr', only);
  assert.deepEqual(JSON.parse(r.limit_rules), [{ limitId: 'anthropic:week:fable', skipAtPct: 80, stopAtPct: null }]);
  assert.deepEqual([r.limit_threshold, r.limit_id], [80, 'anthropic:week:fable'], 'the mirror follows the new first rule');
  // no rule yet: the legacy values create it
  const e = routineRow({ limitThresholdPct: 75 }, true, 'lr', { limit_rules: '[]' });
  assert.deepEqual(JSON.parse(e.limit_rules), [{ limitId: DEFAULT_LIMIT_ID, skipAtPct: 75, stopAtPct: null }]);
  // conflicts after the rewrite
  assert.throws(() => routineRow({ limitThresholdPct: 95 }, true, 'lr', cur), /stopAtPct: must be greater than skipAtPct \(90 <= 95\) \(after applying limitThresholdPct \/ limitId to the first rule\)/);
  assert.throws(() => routineRow({ limitId: 'anthropic:week:fable' }, true, 'lr', cur), /is used by another rule/);
  // a legacy routine (no rules) stays legacy
  const l = routineRow({ limitThresholdPct: 50 }, true, 'lr', { limit_rules: null, limit_threshold: 85 });
  assert.deepEqual([l.limit_threshold, 'limit_rules' in l], [50, false]);
});

test('policies: several rules, the combined skip reason, the unchanged legacy reason, a missing reading', () => {
  const r = { max_concurrent: 1, skip_if_running: 1, limit_threshold: 85 };
  const rule = (x: Partial<RuleReading>): RuleReading => ({ limitId: DEFAULT_LIMIT_ID, skipAtPct: null, stopAtPct: null, pct: null, label: null, source: null, ...x });
  const two = [rule({ limitId: 'anthropic:session', label: '5-hour limit', skipAtPct: 70, pct: 91, source: 'statusline mac' }), rule({ limitId: 'anthropic:week:fable', label: 'weekly limit (Fable)', skipAtPct: 85, pct: 88 })];
  assert.deepEqual(evaluatePolicies(r, { running: 0, limitPct: 91, rules: two }), { run: false, result: 'skipped_limit', reason: '5-hour limit 91% >= threshold 70% (statusline mac); weekly limit (Fable) 88% >= threshold 85%' });
  // the concurrency checks keep their order and wording
  assert.deepEqual(evaluatePolicies(r, { running: 1, limitPct: 91, rules: two }), { run: false, result: 'skipped_running', reason: 'previous routine order still running (1)' });
  // one rule blocks, the other is fine: only the blocking one is named
  assert.equal((evaluatePolicies(r, { running: 0, limitPct: 0, rules: [two[0], { ...two[1], pct: 10 }] }) as any).reason, '5-hour limit 91% >= threshold 70% (statusline mac)');
  // a stop threshold already reached blocks the start too (the run would be interrupted seconds later); below it the run starts
  assert.deepEqual(evaluatePolicies(r, { running: 0, limitPct: 99, rules: [rule({ limitId: 'anthropic:session', stopAtPct: 90, pct: 99 })] }), { run: false, result: 'skipped_limit', reason: 'anthropic:session 99% >= stop threshold 90%' });
  assert.deepEqual(evaluatePolicies(r, { running: 0, limitPct: 80, rules: [rule({ limitId: 'anthropic:session', stopAtPct: 90, pct: 80 })] }), { run: true, note: undefined });
  // skip and stop both reached: the skip threshold is the one named
  assert.equal((evaluatePolicies(r, { running: 0, limitPct: 99, rules: [rule({ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: 90, pct: 99 })] }) as any).reason, 'anthropic:session 99% >= threshold 70%');
  // the legacy single default rule: exactly the reason of the old call shape
  const old = evaluatePolicies(r, { running: 0, limitPct: 91, limitSource: 'statusline mac' }) as any;
  const now = evaluatePolicies(r, { running: 0, limitPct: 91, rules: [rule({ skipAtPct: 85, pct: 91, source: 'statusline mac', label: 'Current week (all models)' })] }) as any;
  assert.equal(old.reason, 'weekly limit 91% >= threshold 85% (statusline mac)');
  assert.equal(now.reason, old.reason);
  // no reading never blocks: the existing note, the limits named with several rules
  assert.deepEqual(evaluatePolicies(r, { running: 0, limitPct: null, rules: [rule({ skipAtPct: 85 })] }), { run: true, note: 'no limit reading - started without checking the threshold' });
  assert.deepEqual(evaluatePolicies(r, { running: 0, limitPct: null, rules: [{ ...two[0], pct: null }, { ...two[1], pct: 10 }] }), { run: true, note: 'no limit reading for 5-hour limit - started without checking the threshold' });
  assert.deepEqual(evaluatePolicies(r, { running: 0, limitPct: null, rules: [] }), { run: true, note: undefined }, 'no rules: no limit conditions');
});

test('stopped_limit: label, post step only with postAlways; the retry\'s next check', () => {
  assert.equal(RESULT_LABEL.stopped_limit, 'stopped (limit)');
  assert.equal(postDue({ post: 'send' }, {}, 'stopped_limit'), false, 'only after ok');
  assert.equal(postDue({ post: 'send', postAlways: true }, {}, 'stopped_limit'), true);
  const now = Date.parse('2026-11-23T10:00:00Z');
  assert.equal(retryNextTry(now, []), now + 5 * MIN);
  assert.equal(retryNextTry(now, [null, '2026-11-23T10:02:00Z']), now + 5 * MIN, 'a reset sooner than 5 minutes');
  assert.equal(retryNextTry(now, ['2026-11-23T11:00:00Z', '2026-11-23T12:00:00Z']), Date.parse('2026-11-23T12:01:00Z'), 'a minute after the latest reset');
});

// ---------- API on the fake agent ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, baseUrl: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const req = (path: string, body?: any) => fetch(baseUrl + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
async function J(path: string, body?: any) { const r = await req(path, body); const j: any = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${JSON.stringify(j)}`), { status: r.status, body: j }); return j; }
const execs: any[] = [];
/** fake limit readings: per limit id, or a function (called on every read) */
let readings: Record<string, any> = {};
const freshCalls: string[] = [];
const reading = (id: string) => {
  const x = typeof readings[id] === 'function' ? readings[id]() : readings[id];
  return { pct: null, at: x?.pct != null ? new Date().toISOString() : null, machine: null, resetsAt: null, source: 'none', readings: 0, limitId: id, label: null, ...(x || {}) };
};
const sess = { machine: 'fake', cwd: '/home/dev/longhall-test', model: 'haiku', permissionMode: 'default', prompt: { armory: 'rt' } };
const R = () => srv.routines as any;

before(async () => {
  fa = new FakeAgent();
  fa.handlers['routines.exec'] = async p => { execs.push(p); return { exitCode: 0, signal: null, timedOut: false, ms: 5, output: 'ok\n', truncated: false }; };
  await fa.start();
  db = new Db(':memory:');
  const armoryDir = mkdtempSync(join(tmpdir(), 'longhall-armory-lr-'));
  writeFileSync(join(armoryDir, 'armory.json'), JSON.stringify({ name: 'rt', kind: 'personal' }));
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'fake', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 100, routineTickMs: 1e9, agentBundleDir: mkdtempSync(join(tmpdir(), 'longhall-bundle-')), timezone: 'UTC', armories: [{ name: 'rt', node: null, path: armoryDir }] } as any;
  writeFileSync(join(cfg.webDir, 'index.html'), '<!doctype html><title>Longhall</title>');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub, { onlineWaitMs: 8000 });
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  baseUrl = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  srv.orders.watch();
  srv.startServices();
  await until(() => hub.get('fake').conn.status === 'online' && hub.get('fake').sessionsAt !== null);
  hub.get('fake').conn.info = { name: 'fake', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.330', agentVersion: '0.22.0', protocol: 7, features: ['routine-sessions', 'routine-steps'] };
  // the limits: fake readings (the test override applies to the default limit only)
  const L = srv.limits as any;
  L.current = (id = DEFAULT_LIMIT_ID) => reading(id);
  L.fresh = async (id = DEFAULT_LIMIT_ID) => { freshCalls.push(id); return reading(id); };
  R().catchUpAt = null;
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

async function mkSession(name: string, extra: any = {}, cron = '0 3 1 1 *') {
  const { routine } = await J('/api/routines', { name, cron, tz: 'UTC', session: { ...sess, ...(extra.session || {}) }, maxRuntimeMin: null, ...extra, ...(extra.session ? { session: { ...sess, ...extra.session } } : {}) });
  await J(`/api/routines/${routine.id}/prompt`, { content: '# Report\n\nWrite it and stop.' });
  return routine;
}
const S5 = { pct: 50, source: 'probe', machine: 'mac', label: '5-hour limit' };

test('view: limitRules (effective, legacy derived), limitRetryHours, limitRetry; legacy columns mirrored; the audit diff shows them', async () => {
  const legacy = (await J('/api/routines', { name: 'lr-legacy', cron: '0 3 1 1 *', template: tpl })).routine;
  assert.deepEqual([legacy.limitRules, legacy.limitRetryHours, legacy.limitRetry, legacy.limitThresholdPct, legacy.limitId], [[{ limitId: DEFAULT_LIMIT_ID, skipAtPct: 85, stopAtPct: null }], null, null, 85, null]);
  const rules = [{ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: 90 }, { limitId: 'anthropic:week:fable', stopAtPct: 95 }];
  const r = (await J('/api/routines', { name: 'lr-view', cron: '0 3 1 1 *', template: tpl, limitRules: rules, limitRetryHours: 6, limitThresholdPct: 10 })).routine;
  assert.deepEqual(r.limitRules, [{ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: 90 }, { limitId: 'anthropic:week:fable', skipAtPct: null, stopAtPct: 95 }]);
  assert.deepEqual([r.limitRetryHours, r.limitRetry, r.limitThresholdPct, r.limitId], [6, null, 70, 'anthropic:session']);
  // a legacy-only update rewrites the first rule
  const u = (await J(`/api/routines/${r.id}/update`, { limitThresholdPct: 60 })).routine;
  assert.deepEqual(u.limitRules[0], { limitId: 'anthropic:session', skipAtPct: 60, stopAtPct: 90 });
  assert.equal(u.limitRules.length, 2);
  assert.equal(u.limitThresholdPct, 60);
  const bad = await req(`/api/routines/${r.id}/update`, { limitThresholdPct: 95 });
  assert.equal(bad.status, 400);
  assert.match(((await bad.json()) as any).error.message, /must be greater than skipAtPct/);
  const bad2 = await req('/api/routines', { name: 'lr-bad', cron: '0 3 1 1 *', template: tpl, limitRules: [{ limitId: 'anthropic:session' }] });
  assert.equal(bad2.status, 400);
  // the audit diff of an update names the changed rule fields
  await J(`/api/routines/${r.id}/update`, { limitRules: [{ limitId: 'anthropic:session', stopAtPct: 80 }], limitRetryHours: null });
  const a = db.auditList(20).find(x => x.method === 'routines.update' && JSON.parse(String(x.params)).id === r.id && JSON.parse(String(x.params)).diff.limitRetryHours);
  const diff = JSON.parse(String(a!.params)).diff;
  assert.deepEqual(diff.limitRetryHours, { was: 6, now: null });
  assert.deepEqual(diff.limitRules.now, [{ limitId: 'anthropic:session', skipAtPct: null, stopAtPct: 80 }]);
  // null: back to the legacy columns (the mirror of the last rules)
  const back = (await J(`/api/routines/${r.id}/update`, { limitRules: null })).routine;
  assert.deepEqual(back.limitRules, [], 'the mirror had no skip threshold - no legacy rule');
  const back2 = (await J(`/api/routines/${r.id}/update`, { limitThresholdPct: 77 })).routine;
  assert.deepEqual(back2.limitRules, [{ limitId: 'anthropic:session', skipAtPct: 77, stopAtPct: null }]);
});

test('start: several rules skip with the combined reason and data.limits; the legacy reason unchanged; a missing reading starts with a note', async () => {
  readings = { 'anthropic:session': { pct: 91, source: 'statusline', machine: 'mac', label: '5-hour limit', resetsAt: '2026-12-01T10:00:00Z' }, 'anthropic:week:fable': { pct: 88, source: 'probe', machine: 'hub', label: 'weekly limit (Fable)' }, [DEFAULT_LIMIT_ID]: { pct: 91, source: 'statusline', machine: 'mac', label: 'Current week (all models)' } };
  const multi = await mkSession('lr-multi', { limitRules: [{ limitId: 'anthropic:session', skipAtPct: 70 }, { limitId: 'anthropic:week:fable', skipAtPct: 85, stopAtPct: 95 }] });
  const n0 = freshCalls.length;
  const x = (await J(`/api/routines/${multi.id}/run`, {})).run;
  assert.equal(x.result, 'skipped_limit');
  assert.equal(x.reason, '5-hour limit 91% >= threshold 70% (statusline mac); weekly limit (Fable) 88% >= threshold 85% (probe hub)');
  assert.deepEqual(freshCalls.slice(n0), ['anthropic:session', 'anthropic:week:fable'], 'every rule read fresh, in order');
  const data = JSON.parse(db.routineRun(x.runId).data);
  assert.equal(data.limit.limitId, 'anthropic:session', 'data.limit = the first rule');
  assert.equal(data.limits.length, 2);
  assert.deepEqual(Object.keys(data.limits[0]).sort(), ['at', 'label', 'limitId', 'pct', 'resetsAt', 'skipAtPct', 'source', 'stopAtPct']);
  assert.deepEqual([data.limits[0].limitId, data.limits[0].label, data.limits[0].pct, data.limits[0].skipAtPct, data.limits[0].stopAtPct, data.limits[0].source, data.limits[0].resetsAt], ['anthropic:session', '5-hour limit', 91, 70, null, 'statusline mac', '2026-12-01T10:00:00Z']);
  assert.deepEqual([data.limits[1].skipAtPct, data.limits[1].stopAtPct, data.limits[1].source], [85, 95, 'probe hub']);
  // the legacy single threshold on the default limit: the reason exactly as before
  const legacy = await mkSession('lr-legacy-s', { limitThresholdPct: 85 });
  const y = (await J(`/api/routines/${legacy.id}/run`, {})).run;
  assert.equal(y.reason, 'weekly limit 91% >= threshold 85% (statusline mac)');
  const yd = JSON.parse(db.routineRun(y.runId).data);
  assert.equal(yd.limit.pct, 91);
  assert.deepEqual([yd.limits[0].limitId, yd.limits[0].skipAtPct], [DEFAULT_LIMIT_ID, 85]);
  // no rules: data.limit from the default limit, data.limits empty, no limit check
  const none = await mkSession('lr-none', { limitRules: [] });
  const z = (await J(`/api/routines/${none.id}/run`, {})).run;
  assert.equal(z.result, 'running');
  const zd = JSON.parse(db.routineRun(z.runId).data);
  assert.deepEqual([zd.limit.limitId, zd.limits], [DEFAULT_LIMIT_ID, []]);
  // a rule without a reading never blocks: the run starts with the note naming it
  readings['anthropic:session'] = { label: '5-hour limit' };
  readings['anthropic:week:fable'] = { pct: 10, source: 'probe', machine: 'hub', label: 'weekly limit (Fable)' };
  const w = (await J(`/api/routines/${multi.id}/run`, {})).run;
  assert.equal(w.result, 'running');
  assert.equal(db.routineRun(w.runId).reason, 'no limit reading for 5-hour limit - started without checking the threshold');
  readings = {};
});

test('stop: a session run at a stop threshold - turn interrupted, session left open (closeSession on), stopped_limit, notification; the observer cannot make it ok', async () => {
  readings = { 'anthropic:session': { ...S5 } };
  const r = await mkSession('lr-stop', { limitRules: [{ limitId: 'anthropic:session', stopAtPct: 90 }], closeSession: true });
  const run = (await J(`/api/routines/${r.id}/run`, {})).run;
  assert.equal(run.result, 'running');
  const sid = run.sessionId;
  const interrupts = () => fa.calls.filter(c => c.method === 'sessions.interrupt' && c.params.sessionId === sid).length;
  // below the threshold, then no reading: nothing happens; a background refresh at most every 5 minutes
  const f0 = freshCalls.filter(x => x === 'anthropic:session').length;
  const T = Date.now();
  await R().tick(T);
  readings = { 'anthropic:session': { label: '5-hour limit' } };
  await R().tick(T + 1000);
  assert.equal(db.routineRun(run.runId).result, 'running', 'no reading never stops a run');
  assert.equal(interrupts(), 0);
  assert.equal(freshCalls.filter(x => x === 'anthropic:session').length - f0, 1, 'one background refresh within 5 minutes');
  await R().tick(T + 5 * MIN + 1000);
  assert.equal(freshCalls.filter(x => x === 'anthropic:session').length - f0, 2, 'refreshed again after 5 minutes');
  // the threshold reached: the stop starts; meanwhile the observer sees the turn ended and may not finish it as ok
  readings = { 'anthropic:session': { ...S5, pct: 96 } };
  const p = R().tick(Date.now());
  await until(() => R().limitStops.has(run.runId), 3000, 'stop in progress');
  await R().observeRun(run.runId, { state: 'idle', pending: 0, dialog: false, lastEvent: 'Stop', eventAt: new Date(Date.now() + 1000).toISOString() });
  await R().finishRun(run.runId, 'ok', null, { kill: true });
  assert.equal(db.routineRun(run.runId).result, 'running', 'not finished as ok while the stop is in progress');
  await p;
  const done = db.routineRun(run.runId);
  assert.equal(done.result, 'stopped_limit');
  assert.equal(done.reason, '5-hour limit 96% >= stop threshold 90% (probe mac) - turn interrupted, session left open');
  assert.equal(interrupts(), 1);
  assert.ok(!fa.calls.some(c => c.method === 'sessions.kill' && c.params.sessionId === sid), 'the session is never ended');
  const n = db.notifications(100).find(x => x.key === `routine-run:${run.runId}:stopped_limit`);
  assert.ok(n, 'failure notification');
  assert.equal(n!.title, 'Routine lr-stop: stopped (limit)');
  assert.equal(n!.url, `#/s/fake/${encodeURIComponent(sid)}`);
  const v = (await J(`/api/routines/${r.id}`)).routine;
  assert.deepEqual([v.lastResult, v.runs[0].resultLabel], ['stopped_limit', 'stopped (limit)']);
  // once per run: later ticks do nothing more
  await R().tick(Date.now());
  assert.equal(interrupts(), 1);
  readings = {};
});

test('stop: a failed interrupt is named in the reason; the max runtime keeps priority', async () => {
  readings = { 'anthropic:session': { ...S5, pct: 99 } };
  const r = await mkSession('lr-stop-fail', { limitRules: [{ limitId: 'anthropic:session', stopAtPct: 90 }] });
  readings = {};
  const run = (await J(`/api/routines/${r.id}/run`, {})).run;
  fa.handlers['sessions.interrupt'] = () => { throw Object.assign(new Error('tmux pane gone'), { code: -32001 }); };
  readings = { 'anthropic:session': { ...S5, pct: 99 } };
  try { await R().tick(Date.now()); } finally { delete fa.handlers['sessions.interrupt']; }
  assert.equal(db.routineRun(run.runId).result, 'stopped_limit');
  assert.match(db.routineRun(run.runId).reason, /5-hour limit 99% >= stop threshold 90% \(probe mac\) - interrupt failed: tmux pane gone, session left open/);
  // max runtime first
  const t = await mkSession('lr-stop-rt', { limitRules: [{ limitId: 'anthropic:session', stopAtPct: 90 }], maxRuntimeMin: 5 });
  readings = {};
  const run2 = (await J(`/api/routines/${t.id}/run`, {})).run;
  db.updateRoutineRun(run2.runId, { started_at: new Date(Date.now() - 10 * MIN).toISOString() });
  readings = { 'anthropic:session': { ...S5, pct: 99 } };
  await R().tick(Date.now());
  assert.equal(db.routineRun(run2.runId).result, 'timeout');
  readings = {};
});

test('stop: the post step runs after a stop only with postAlways', async () => {
  readings = {};
  const a = await mkSession('lr-post-always', { limitRules: [{ limitId: 'anthropic:session', stopAtPct: 90 }], session: { post: 'echo delivered', postAlways: true } });
  const b = await mkSession('lr-post-ok', { limitRules: [{ limitId: 'anthropic:session', stopAtPct: 90 }], session: { post: 'echo delivered' } });
  const ra = (await J(`/api/routines/${a.id}/run`, {})).run;
  const rb = (await J(`/api/routines/${b.id}/run`, {})).run;
  assert.deepEqual([ra.result, rb.result], ['running', 'running']);
  readings = { 'anthropic:session': { ...S5, pct: 95 } };
  await R().tick(Date.now());
  await until(() => db.routineRun(ra.runId).result === 'stopped_limit', 5000, 'postAlways run settled');
  assert.equal(db.routineRun(rb.runId).result, 'stopped_limit');
  const posts = (id: number) => execs.filter(x => x.routine?.runId === id);
  assert.equal(posts(ra.runId).length, 1, 'post after the stop with postAlways');
  assert.equal(posts(ra.runId)[0].env.LONGHALL_RESULT, 'stopped_limit');
  assert.equal(posts(rb.runId).length, 0, 'no post after a stop without postAlways');
  readings = {};
});

test('stop: an order routine - markLimitStop interrupts once, the order waits with the reason, run outcome stopped_limit, notification', async () => {
  readings = {};
  const { routine } = await J('/api/routines', { name: 'lr-order', cron: '0 3 1 1 *', template: { ...tpl, cwd: '/home/dev/longhall-test' }, limitRules: [{ limitId: 'anthropic:session', stopAtPct: 90 }], maxRuntimeMin: 60, test: true });
  const rn = (await J(`/api/routines/${routine.id}/run`, {})).run;
  assert.equal(rn.result, 'started');
  const o = await J(`/api/orders/${rn.orderId}`);
  assert.equal(o.status, 'in_progress');
  const interrupts = () => fa.calls.filter(c => c.method === 'sessions.interrupt' && c.params.sessionId === o.sessionId).length;
  await R().tick(Date.now());
  assert.equal(interrupts(), 0, 'no reading: no stop');
  readings = { 'anthropic:session': { ...S5, pct: 93 } };
  await R().tick(Date.now());
  const after = await J(`/api/orders/${o.id}`);
  assert.equal(after.status, 'waiting');
  assert.equal(after.error, '5-hour limit 93% >= stop threshold 90% (probe mac) - turn interrupted, session left open');
  assert.equal(after.timeoutAt, null);
  assert.ok(db.orderEvents(o.id).some(e => e.type === 'limit_stop'));
  assert.ok(db.auditList(50).some(a => a.method === 'orders.limit_stop'));
  assert.equal(interrupts(), 1);
  assert.ok(!fa.calls.some(c => c.method === 'sessions.kill' && c.params.sessionId === o.sessionId));
  assert.equal(db.runByOrder(o.id).outcome, 'stopped_limit');
  assert.ok(db.notifications(100).some(n => n.key === `order-limit-stop:${o.id}` && n.url === `#/o/${o.id}`));
  // once per order: the next tick, a direct call and a new service on the same database do nothing
  await R().tick(Date.now());
  assert.deepEqual(await srv.orders.markLimitStop(o.id, 'routine:lr-order', 'x'), { interrupted: false, already: true });
  db.updateOrder(o.id, { status: 'in_progress' });
  const svc2 = new RoutineService(db, hub, srv.orders, srv.limits, null, 1e9, 'UTC');
  await svc2.tick(Date.now());
  assert.equal(interrupts(), 1);
  db.updateOrder(o.id, { status: 'done' });
  readings = {};
});

// ---------- retry after a limit skip ----------

/** a daily routine with its tick at `tickMs` (minutes ahead, so the tick never precedes its creation) */
const T0 = Math.ceil((Date.now() + 5 * MIN) / MIN) * MIN;
let slot = 0;
async function mkRetry(name: string, extra: any = {}) {
  const tickMs = T0 + (slot++) * 5 * MIN;
  const d = new Date(tickMs);
  const r = await mkSession(name, { limitRules: [{ limitId: 'anthropic:session', skipAtPct: 80 }], limitRetryHours: 2, ...extra }, `${d.getUTCMinutes()} ${d.getUTCHours()} * * *`);
  return { r, tickMs };
}
const runs = (id: number) => db.routineRuns(id, 50);
const pending = (id: number) => (db.routine(id).limit_retry ? JSON.parse(db.routine(id).limit_retry) : null);
const RESET = Date.parse('2026-12-31T10:00:00Z');

test('retry: stored only for a cron skip with limitRetryHours (not manual); not before nextTryMs; fires once with the note when the limit allows it', async () => {
  readings = { 'anthropic:session': { ...S5, pct: 95 } };
  const { r, tickMs } = await mkRetry('lr-retry');
  // a manual skip never stores a retry
  assert.equal((await J(`/api/routines/${r.id}/run`, {})).run.result, 'skipped_limit');
  assert.equal(pending(r.id), null);
  // without limitRetryHours a cron skip stores nothing
  const { r: off, tickMs: offTick } = await mkRetry('lr-retry-off', { limitRetryHours: null });
  await R().tick(offTick + 5e3);
  assert.equal(runs(off.id)[0].result, 'skipped_limit');
  assert.equal(pending(off.id), null);
  // the cron skip: pending, a minute after the latest reset of the blocking limits (the reset is far away here: soon instead)
  readings = { 'anthropic:session': { ...S5, pct: 95, resetsAt: new Date(tickMs + 30 * MIN).toISOString() } };
  const updatedBefore = db.routine(r.id).updated_at;
  await R().tick(tickMs + 5e3);
  assert.equal(runs(r.id)[0].result, 'skipped_limit');
  const p = pending(r.id);
  assert.deepEqual([p.tickMs, p.until, p.nextTryMs], [tickMs, tickMs + 2 * 3600e3, tickMs + 31 * MIN]);
  assert.equal(db.routine(r.id).updated_at, updatedBefore, 'storing the retry is not an edit');
  const v = (await J(`/api/routines/${r.id}`)).routine;
  assert.deepEqual(v.limitRetry, { tickAt: new Date(tickMs).toISOString(), until: new Date(tickMs + 2 * 3600e3).toISOString(), nextTryAt: new Date(tickMs + 31 * MIN).toISOString() });
  // the limit allows it, but nextTryMs has not come: nothing
  readings = { 'anthropic:session': { ...S5, pct: 10 } };
  const n0 = runs(r.id).length;
  await R().tick(tickMs + 20 * MIN);
  assert.equal(runs(r.id).length, n0);
  // still blocked at nextTryMs: no run row, the next check moves on
  readings = { 'anthropic:session': { ...S5, pct: 95 } };
  await R().tick(tickMs + 31 * MIN);
  assert.equal(runs(r.id).length, n0);
  assert.equal(pending(r.id).nextTryMs, tickMs + 36 * MIN);
  // allowed: one retry run (cron) with the note, the pending retry cleared
  readings = { 'anthropic:session': { ...S5, pct: 10 } };
  await R().tick(tickMs + 36 * MIN);
  assert.equal(runs(r.id).length, n0 + 1);
  const x = runs(r.id)[0];
  assert.deepEqual([x.trigger, x.result], ['cron', 'running']);
  assert.match(x.reason, new RegExp(`^retry of the ${tickLabel(tickMs, 'UTC')} run skipped at the limit`));
  assert.equal(pending(r.id), null);
  await R().tick(tickMs + 50 * MIN);
  assert.equal(runs(r.id).length, n0 + 1, 'at most one retry per skipped tick');
  readings = {};
});

test('retry: a retry skipped again re-arms with the same window; dropped after the window, on edit, on disable and when the next tick is due', async () => {
  readings = { 'anthropic:session': { ...S5, pct: 95 } };
  const { r, tickMs } = await mkRetry('lr-retry-again');
  await R().tick(tickMs + 5e3);
  const p0 = pending(r.id);
  // the check sees room, the start a moment later does not (the limit moved): the retry is skipped and re-armed
  let n = 0;
  readings = { 'anthropic:session': () => (n++ === 0 ? { ...S5, pct: 10 } : { ...S5, pct: 97, resetsAt: new Date(tickMs + 60 * MIN).toISOString() }) };
  await R().tick(p0.nextTryMs);
  assert.equal(runs(r.id)[0].result, 'skipped_limit');
  assert.match(runs(r.id)[0].reason, /^retry of the \d\d:\d\d run skipped at the limit; 5-hour limit 97% >= threshold 80%/);
  const p1 = pending(r.id);
  assert.deepEqual([p1.tickMs, p1.until, p1.nextTryMs], [tickMs, p0.until, tickMs + 61 * MIN]);
  // the window ends: dropped without a run
  readings = { 'anthropic:session': { ...S5, pct: 10 } };
  const c = runs(r.id).length;
  await R().tick(p1.until + 1000);
  assert.equal(pending(r.id), null);
  assert.equal(runs(r.id).length, c);

  // an edit drops it
  readings = { 'anthropic:session': { ...S5, pct: 95 } };
  const e = await mkRetry('lr-retry-edit');
  await R().tick(e.tickMs + 5e3);
  assert.ok(pending(e.r.id));
  await sleep(5);
  await J(`/api/routines/${e.r.id}/update`, { maxAgeHours: 48 });
  readings = { 'anthropic:session': { ...S5, pct: 10 } };
  const ce = runs(e.r.id).length;
  await R().tick(pending(e.r.id).nextTryMs);
  assert.equal(pending(e.r.id), null);
  assert.equal(runs(e.r.id).length, ce);

  // disabling drops it
  readings = { 'anthropic:session': { ...S5, pct: 95 } };
  const d = await mkRetry('lr-retry-disable');
  await R().tick(d.tickMs + 5e3);
  assert.ok(pending(d.r.id));
  await J(`/api/routines/${d.r.id}/disable`, {});
  const pd = db.routine(d.r.id).limit_retry;
  readings = { 'anthropic:session': { ...S5, pct: 10 } };
  await R().tick(JSON.parse(pd).nextTryMs);
  assert.equal(pending(d.r.id), null);
  assert.equal(runs(d.r.id)[0].result, 'skipped_limit');

  // the next due tick replaces it: cleared before the tick fires (a new skip stores the new tick)
  readings = { 'anthropic:session': { ...S5, pct: 95 } };
  const t = await mkRetry('lr-retry-tick');
  await R().tick(t.tickMs + 5e3);
  const next = t.tickMs + 86400e3;
  db.updateRoutine(t.r.id, { limit_retry: JSON.stringify({ ...pending(t.r.id), until: next + 3600e3, nextTryMs: next + 30 * MIN }) }, false);
  await R().tick(next + 5e3);
  assert.equal(runs(t.r.id)[0].result, 'skipped_limit');
  assert.doesNotMatch(runs(t.r.id)[0].reason, /retry of/);
  assert.equal(pending(t.r.id).tickMs, next, 'the new tick replaced the old pending retry');
  readings = { 'anthropic:session': { ...S5, pct: 10 } };
  db.updateRoutine(t.r.id, { limit_retry: JSON.stringify({ ...pending(t.r.id), tickMs: t.tickMs }) }, false);
  await R().tick(next + 86400e3 + 5e3);
  assert.equal(runs(t.r.id)[0].result, 'running');
  assert.doesNotMatch(runs(t.r.id)[0].reason || '', /retry of/);
  assert.equal(pending(t.r.id), null, 'cleared by the due tick');
  readings = {};
});

test('retry: the pending retry survives a restart (a new RoutineService on the same database)', async () => {
  readings = { 'anthropic:session': { ...S5, pct: 95 } };
  const { r, tickMs } = await mkRetry('lr-retry-restart');
  await R().tick(tickMs + 5e3);
  const p = pending(r.id);
  assert.ok(p);
  const svc2 = new RoutineService(db, hub, srv.orders, srv.limits, null, 1e9, 'UTC');
  svc2.armory = R().armory;
  readings = { 'anthropic:session': { ...S5, pct: 10 } };
  await svc2.tick(p.nextTryMs);
  assert.equal(runs(r.id)[0].trigger, 'cron');
  assert.match(runs(r.id)[0].reason, /^retry of the \d\d:\d\d run skipped at the limit/);
  assert.equal(pending(r.id), null);
  readings = {};
});

// ---------- 0.26.15: use what is left before the reset ----------

const RU = { limitId: 'anthropic:week:all', hours: 12, belowPct: 60 };

test('resetUse validation: limit id, whole hours 1-72, % 1-99; an empty schedule only with resetUse', () => {
  const bad = (resetUse: any, re: RegExp) => assert.throws(() => routineRow({ ...base, resetUse }), (e: any) => e instanceof RoutineError && e.code === 'PARAMS' && re.test(e.message), String(re));
  bad('x', /resetUse: \{limitId, hours, belowPct\}/);
  bad({ ...RU, limitId: 'Bad Id' }, /resetUse\.limitId/);
  for (const h of [0, 73, 1.5, '6']) bad({ ...RU, hours: h }, /resetUse\.hours: whole hours 1-72/);
  for (const p of [0, 100, 50.5]) bad({ ...RU, belowPct: p }, /resetUse\.belowPct/);
  assert.deepEqual(JSON.parse(routineRow({ ...base, resetUse: RU }).reset_use), RU);
  assert.equal(routineRow({ ...base, resetUse: null }).reset_use, null);
  assert.ok(!('reset_use' in routineRow(base)));
  // the schedule may be empty only when the routine runs before the reset
  assert.throws(() => routineRow({ ...base, cron: '' }), /an empty schedule only with resetUse/);
  assert.equal(routineRow({ ...base, cron: ' ', resetUse: RU }).cron, '');
  const cur = { cron: '', reset_use: JSON.stringify(RU) };
  assert.throws(() => routineRow({ resetUse: null }, true, 'lr', cur), /an empty schedule only with resetUse/);
  assert.equal(routineRow({ resetUse: null, cron: '0 3 * * *' }, true, 'lr', cur).reset_use, null);
  assert.deepEqual(routineRow({ name: 'lr2' }, true, 'lr', cur), { name: 'lr2' });
});

test('resetUseDue: inside the window, below the %, not in the last 10 minutes, once per window', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const at = (h: number) => new Date(now + h * 3600e3).toISOString();
  const due = (pct: number | null, h: number, last: string | null = null) => resetUseDue(RU, { pct, resetsAt: at(h), label: 'weekly limit' }, now, last);
  assert.equal(due(30, 13), null, 'too early');
  assert.equal(due(30, 0.1), null, 'too late');
  assert.equal(due(60, 6), null, 'at the threshold');
  assert.equal(due(null, 6), null, 'no reading');
  assert.equal(resetUseDue(RU, { pct: 30, resetsAt: null }, now, null), null);
  const d = due(30.4, 6.5)!;
  assert.deepEqual(d, { key: resetKey(at(6.5)), note: 'before the reset: weekly limit at 30% (below 60%), resets in 6 h 30 min' });
  assert.equal(due(30, 6.5, d.key), null, 'this window already ran');
  assert.equal(resetKey('2026-12-10T08:59:41Z'), resetKey('2026-12-10T09:00:12Z'), 'readings of one window share the key');
});

test('resetUse: a routine without a schedule runs once per window before the reset; a fresh reading confirms first', async () => {
  const r = await mkSession('lr-reset', { resetUse: RU }, '');
  // the routines of the earlier tests stay out of this one's ticks
  for (const x of db.routines()) if (x.id !== r.id) db.updateRoutine(x.id, { enabled: 0 }, false);
  const ownFresh = () => freshCalls.filter(x => x === RU.limitId).length;
  const v = (await J(`/api/routines/${r.id}`)).routine;
  assert.deepEqual([v.cron, v.schedule, v.nextRunAt, v.resetUse, v.resetUseLast], ['', 'only before the reset', null, RU, null]);
  const now = Date.parse('2027-01-07T00:00:00Z');
  const W = (pct: number, h: number) => ({ pct, label: 'weekly limit', source: 'probe', resetsAt: new Date(now + h * 3600e3).toISOString() });
  // outside the window or above the %: nothing, and no fresh read
  readings = { [RU.limitId]: W(30, 20) };
  freshCalls.length = 0;
  await R().tick(now);
  readings = { [RU.limitId]: W(75, 6) };
  await R().tick(now + MIN);
  assert.equal(runs(r.id).length, 0);
  assert.equal(ownFresh(), 0);
  // the cached reading says yes, the fresh one says no: no run, and no second fresh read within 5 minutes
  let calls = 0;
  readings = { [RU.limitId]: () => (calls++ === 0 ? W(30, 6) : W(75, 6)) };
  await R().tick(now + 2 * MIN);
  await R().tick(now + 3 * MIN);
  assert.equal(runs(r.id).length, 0);
  assert.equal(ownFresh(), 1);
  // below the %: one run with the trigger "reset" and the note; never twice in one window
  readings = { [RU.limitId]: W(30, 6) };
  await R().tick(now + 10 * MIN);
  assert.equal(runs(r.id).length, 1);
  const x = runs(r.id)[0];
  assert.equal(x.trigger, 'reset');
  assert.match(x.reason, /^before the reset: weekly limit at 30% \(below 60%\), resets in 5 h 50 min/);
  assert.equal(db.routine(r.id).reset_use_key, resetKey(W(30, 6).resetsAt));
  await R().finishRun(x.id, 'ok', null, { kill: false });
  await R().tick(now + 40 * MIN);
  assert.equal(runs(r.id).length, 1, 'once per window');
  // the next window runs again
  readings = { [RU.limitId]: W(20, 7 * 24 + 6) };
  await R().tick(now + 7 * 24 * 3600e3 + 30 * MIN);
  assert.equal(runs(r.id).length, 2);
  readings = {};
});
