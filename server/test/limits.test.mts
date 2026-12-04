// Synthetic account timeline: weekly reset on 9 Nov 2024 at 10:00 UTC.
// Plan limits on the hub (0.13.0): reconciliation of readings from all machines (cross-host max within a window,
// window rollover, an expired window, readings without a reset, staleness, accounts), the probe scheduler guards
// (never two probes of a provider at once, minimum interval, backoff after "unavailable", due rules) and the API on
// fake agents (protocol 5 readings + probes on the hub, an older agent through limits.latest, admin-only probes,
// routine policy on a named limit).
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
import { ProbeScheduler, summaryOf, type ProbeRun } from '../src/limits.mjs';
import { reconcile, sameWindowTolMs, compactReadings, type LimitReading } from '../../agent/src/limits/model.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); }
  throw new Error(`${what}: not met in time`);
}

const NOW = Date.parse('2024-11-05T12:00:00Z');
const RESET = '2024-11-09T10:00:00.000Z';
const iso = (minAgo: number) => new Date(NOW - minAgo * 60e3).toISOString();
function R(o: Partial<LimitReading> & { usedPct: number; at: string }): LimitReading {
  return { provider: 'anthropic', account: null, tool: 'claude', limitId: 'anthropic:week:all', label: 'Current week (all models)', group: null, models: [], window: { minutes: 10080, kind: 'week' }, resetsAt: RESET, source: { kind: 'statusline', machine: 'mac' }, ...o } as LimitReading;
}

// ---------- reconciliation ----------

test('reconcile: cross-host max within one window (exact and hour-precision resets), freshness = newest reading', () => {
  const ls = reconcile([
    R({ usedPct: 29, at: iso(120), source: { kind: 'statusline', machine: 'hub', sessionId: 's1' } }),
    R({ usedPct: 30, at: iso(30), source: { kind: 'statusline', machine: 'mac', sessionId: 's2' } }),
    // the probe shows "Resets Nov 9, 11am" - minute precision, here 20 min off: still the same window
    R({ usedPct: 31, at: iso(10), resetsAt: '2024-11-09T10:20:00.000Z', source: { kind: 'probe', machine: 'hub' } }),
    R({ usedPct: 30.5, at: iso(2), source: { kind: 'statusline', machine: 'mac', sessionId: 's2' } }),
    R({ limitId: 'anthropic:week:fable', label: 'Current week (Fable)', models: ['Fable'], usedPct: 5, at: iso(10), source: { kind: 'probe', machine: 'hub' } }),
  ], NOW);
  assert.equal(ls.length, 2);
  const w = ls.find(l => l.limitId === 'anthropic:week:all')!;
  assert.deepEqual([w.usedPct, w.state, w.resetsAt, w.value!.source.machine, w.value!.source.kind], [31, 'ok', RESET, 'hub', 'probe']);
  assert.deepEqual([w.fresh!.at, w.fresh!.source.machine, w.ageSec, w.stale, w.readings, w.machines], [iso(2), 'mac', 120, false, 4, ['hub', 'mac']]);
  assert.equal(w.label, 'Current week (all models)');
  const f = ls.find(l => l.limitId === 'anthropic:week:fable')!;
  assert.deepEqual([f.usedPct, f.models], [5, ['Fable']]);
  assert.deepEqual(summaryOf(w), { pct: 31, at: iso(10), machine: 'hub', resetsAt: RESET, source: 'probe', readings: 4, limitId: 'anthropic:week:all', label: 'Current week (all models)', stale: false });
  assert.equal(sameWindowTolMs(300), 75 * 60e3);
});

test('reconcile: window rollover (new week with a lower value wins), expired window = unknown, stale after 30 min', () => {
  const prev = '2024-11-02T10:00:00.000Z';
  const ls = reconcile([R({ usedPct: 97, at: iso(4000), resetsAt: prev }), R({ usedPct: 3, at: iso(40) })], NOW);
  assert.deepEqual([ls[0].usedPct, ls[0].resetsAt, ls[0].stale, ls[0].ageSec], [3, RESET, true, 2400]);
  // only the old week: its reset passed with no newer reading -> unknown (not the old 97%)
  const ex = reconcile([R({ usedPct: 97, at: iso(4000), resetsAt: prev })], NOW)[0];
  assert.deepEqual([ex.usedPct, ex.state, ex.value, ex.last!.usedPct, ex.last!.resetsAt], [null, 'expired', null, 97, prev]);
  assert.deepEqual(summaryOf(ex), { pct: null, at: null, machine: null, resetsAt: prev, source: 'none', readings: 0, limitId: 'anthropic:week:all', label: 'Current week (all models)' });
  assert.equal(summaryOf(null).source, 'none');
});

test('reconcile: readings without a reset (newest wins, also over an older window), accounts, display order', () => {
  const g = (o: Partial<LimitReading> & { usedPct: number; at: string }) => R({ provider: 'google', tool: 'antigravity', account: 'me@x', limitId: 'google:gemini-models:5h', label: 'Five Hour Limit', group: 'GEMINI MODELS', window: { minutes: 300, kind: '5h' }, resetsAt: null, source: { kind: 'probe', machine: 'hub' }, ...o });
  // quota available (0%, no reset) after a window with a reset = the newest reading
  let ls = reconcile([g({ usedPct: 40, at: iso(300), resetsAt: '2024-11-05T13:00:00.000Z' }), g({ usedPct: 0, at: iso(5) })], NOW);
  assert.deepEqual([ls[0].usedPct, ls[0].resetsAt, ls[0].fresh!.at], [0, null, iso(5)]);
  // a newer window reading beats an older untimed one
  ls = reconcile([g({ usedPct: 0, at: iso(60) }), g({ usedPct: 12, at: iso(5), resetsAt: '2024-11-05T15:00:00.000Z' })], NOW);
  assert.deepEqual([ls[0].usedPct, ls[0].resetsAt], [12, '2024-11-05T15:00:00.000Z']);
  // Codex: rollout readings carry no account, the app-server read does - one limit
  const o = (acc: string | null, pct: number, at: string, kind: any) => R({ provider: 'openai', tool: 'codex', account: acc, limitId: 'openai:codex:primary', label: 'Codex weekly limit', usedPct: pct, at, source: { kind, machine: 'mac' }, plan: 'prolite' });
  ls = reconcile([o(null, 94, iso(3), 'codex-rollout'), o('abc', 93, iso(20), 'codex-appserver')], NOW);
  assert.deepEqual([ls.length, ls[0].account, ls[0].usedPct, ls[0].plan], [1, 'abc', 94, 'prolite']);
  // two accounts stay apart
  assert.equal(reconcile([o('a', 1, iso(3), 'codex-appserver'), o('b', 2, iso(3), 'codex-appserver')], NOW).length, 2);
  // order: provider, group in screen order, kind
  const mix = reconcile([
    g({ usedPct: 0, at: iso(5), limitId: 'google:claude-and-gpt-models:week', group: 'CLAUDE AND GPT MODELS', label: 'Weekly Limit', window: { minutes: 10080, kind: 'week' }, order: 2 }),
    g({ usedPct: 0, at: iso(5), order: 1 }),
    g({ usedPct: 0, at: iso(5), limitId: 'google:gemini-models:week', label: 'Weekly Limit', window: { minutes: 10080, kind: 'week' }, order: 0 }),
    o(null, 94, iso(3), 'codex-rollout'),
    R({ usedPct: 31, at: iso(3) }),
  ], NOW);
  assert.deepEqual(mix.map(l => l.limitId), ['anthropic:week:all', 'openai:codex:primary', 'google:gemini-models:5h', 'google:gemini-models:week', 'google:claude-and-gpt-models:week']);
  // invalid readings are ignored
  assert.equal(reconcile([R({ usedPct: 140, at: iso(1) }), { bogus: true } as any], NOW).length, 0);
});

// ---------- probe scheduler ----------

test('reconcile (0.18.13): an early weekly reset keeps resets_at; the hub counts from the confirmed drop across machines', () => {
  const S = (pct: number, minAgo: number, session: string, machine = 'mac') => R({ usedPct: pct, at: iso(minAgo), source: { kind: 'statusline', machine, sessionId: session } });
  // mac: the week at 100% yesterday; after the reset a new session shows 0%, an old one first its stale 100% then 1%
  const mac = compactReadings([S(99, 900, 'a'), S(100, 840, 'b'), S(0, 30, 'c'), S(100, 20, 'b'), S(1, 20 - 0.03, 'b'), S(2, 5, 'c')]);
  assert.ok(mac.some(r => r.since), 'the agent marks the readings after the drop');
  // laptop: an agent that only saw the old week (no mark), and a stale 100% after the reset
  const laptop = [S(100, 800, 'x', 'laptop'), S(100, 25, 'y', 'laptop')];
  const all = reconcile([...mac, ...laptop], NOW);
  const week = all.find(l => l.limitId === 'anthropic:week:all')!;
  assert.equal(week.usedPct, 2);
  assert.equal(week.resetsAt, RESET);
  assert.ok(week.midReset);
  const sum = summaryOf(week);
  assert.equal(sum.pct, 2);
  assert.equal(sum.machine, 'mac');
  // a single low statusline reading on the hub is not enough (a stale session); a probe is
  const one = [S(100, 840, 'b'), S(3, 10, 'c')];
  assert.equal(reconcile(one, NOW)[0].usedPct, 100);
  assert.equal(reconcile([...one, R({ usedPct: 3, at: iso(5), source: { kind: 'probe', machine: 'hub' } })], NOW)[0].usedPct, 3);
});

test('ProbeScheduler: never two probes of a provider at once, minimum interval, due rules, backoff after unavailable', async () => {
  let t = NOW;
  let calls = 0;
  let release: (r: ProbeRun) => void = () => {};
  const sch = new ProbeScheduler(p => { calls++; return new Promise<ProbeRun>(r => { release = r; }); }, () => t);
  const run = (status: string): ProbeRun => ({ provider: 'anthropic', machine: 'hub', status, error: status === 'ok' ? null : 'x', readings: [], lastOkAt: null, at: new Date(t).toISOString() });
  assert.equal(sch.due('anthropic', Infinity, 'schedule'), true, 'never probed: due');
  const a = sch.request('anthropic', 'demand');
  const b = sch.request('anthropic', 'force');
  assert.deepEqual([a.started, b.started, calls], [true, false, 1]);
  assert.equal(b.promise, a.promise, 'the second request joins the running probe');
  assert.equal(sch.due('anthropic', Infinity, 'demand'), false, 'not due while running');
  release(run('ok'));
  await a.promise;
  // inside the minimum interval: refused, also for force
  t += 60e3;
  const c = sch.request('anthropic', 'force');
  assert.deepEqual([c.started, c.promise, calls], [false, null, 1]);
  assert.match(c.reason!, /next anthropic probe allowed at/);
  // demand: stale > 5 min; schedule: stale > 15 min and the last start 15 min ago
  t += 70e3;
  assert.equal(sch.due('anthropic', 4 * 60e3, 'demand'), false);
  assert.equal(sch.due('anthropic', 6 * 60e3, 'demand'), true);
  assert.equal(sch.due('anthropic', 20 * 60e3, 'schedule'), false, 'last start only 130 s ago');
  t += 15 * 60e3;
  assert.equal(sch.due('anthropic', 20 * 60e3, 'schedule'), true);
  assert.equal(sch.due('anthropic', 10 * 60e3, 'schedule'), false, 'fresh enough for the schedule');
  // unavailable: backoff for schedule/demand, force still possible after the minimum interval
  const d = sch.request('google', 'schedule');
  release({ ...run('unavailable'), provider: 'google' });
  await d.promise;
  t += 5 * 60e3;
  assert.equal(sch.due('google', Infinity, 'demand'), false);
  assert.equal(sch.due('google', Infinity, 'force'), true);
  assert.equal(sch.view('google', 'hub').status, 'unavailable');
  t += 60 * 60e3;
  assert.equal(sch.due('google', Infinity, 'demand'), true);
  // a failing run function is recorded as an error
  const sch2 = new ProbeScheduler(async () => { throw new Error('boom'); }, () => t);
  const e = await sch2.request('openai', 'force').promise!;
  assert.deepEqual([e.status, sch2.view('openai', 'hub').error], ['error', 'boom']);
});

// ---------- API on fake agents ----------

let hubA: FakeAgent, oldA: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const req = (path: string, body?: any, tok = TOKEN) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const J = async (path: string, body?: any, tok?: string) => { const r = await req(path, body, tok); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${JSON.stringify(j)}`), { status: r.status, body: j }); return j; };
const nowIso = (minAgo = 0) => new Date(Date.now() - minAgo * 60e3).toISOString();
const future = new Date(Date.now() + 3 * 86400e3).toISOString();
let probeCalls: string[] = [];

before(async () => {
  hubA = new FakeAgent('hub');
  hubA.info = { name: 'hub', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.317', agentVersion: '0.13.0', protocol: 5, features: ['limits'], tools: {} };
  hubA.handlers['limits.readings'] = () => ({
    machine: 'hub', at: nowIso(),
    readings: [
      R({ usedPct: 30, at: nowIso(40), resetsAt: future, source: { kind: 'statusline', machine: 'hub' } }),
      R({ provider: 'openai', tool: 'codex', account: 'k1', limitId: 'openai:codex:primary', label: 'Codex weekly limit', usedPct: 94, at: nowIso(1), resetsAt: future, source: { kind: 'codex-appserver', machine: 'hub' } }),
    ],
    probes: { anthropic: { status: null }, google: { status: null }, openai: { status: null } },
  });
  hubA.handlers['limits.probe'] = (p: any) => {
    probeCalls.push(p.provider);
    if (p.provider === 'google') return { provider: 'google', machine: 'hub', status: 'unavailable', error: 'agy (Antigravity CLI) is not installed on this machine', readings: [], lastRunAt: nowIso(), lastOkAt: null, ran: true };
    if (p.provider === 'openai') return { provider: 'openai', machine: 'hub', status: 'ok', error: null, readings: [R({ provider: 'openai', tool: 'codex', account: 'k1', limitId: 'openai:codex:primary', label: 'Codex weekly limit', usedPct: 95, at: nowIso(), resetsAt: future, source: { kind: 'codex-appserver', machine: 'hub' } })], lastRunAt: nowIso(), lastOkAt: nowIso(), ran: true };
    return {
      provider: 'anthropic', machine: 'hub', status: 'ok', error: null, lastRunAt: nowIso(), lastOkAt: nowIso(), ran: true,
      readings: [
        R({ usedPct: 31, at: nowIso(), resetsAt: future, source: { kind: 'probe', machine: 'whatever' }, order: 0 }),
        R({ limitId: 'anthropic:week:fable', label: 'Current week (Fable)', models: ['Fable'], usedPct: 91, at: nowIso(), resetsAt: future, source: { kind: 'probe', machine: 'whatever' }, order: 1 }),
      ],
    };
  };
  oldA = new FakeAgent('laptop');
  oldA.readings = [{ ts: nowIso(10), seven_day_pct: 29, seven_day_resets_at: Math.floor(Date.parse(future) / 1000), session_id: 'x' }];
  await hubA.start(); await oldA.start();
  db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'hub', type: 'local', socket: hubA.sock }, { name: 'laptop', type: 'local', socket: oldA.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 100, routineTickMs: 1e9, timezone: 'Europe/Warsaw', limits: { probeMachine: 'hub', probeMachines: { openai: null } } };
  writeFileSync(join(cfg.webDir, 'index.html'), '<!doctype html><title>Longhall</title>');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub, { onlineWaitMs: 8000 });
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => hub.get('hub').conn.status === 'online' && hub.get('laptop').conn.status === 'online' && hub.get('hub').conn.info?.protocol === 5);
});
after(async () => { hub.stop(); srv.close(); await hubA.stop(); await oldA.stop(); hubA.cleanup(); oldA.cleanup(); db.close(); });

test('API: /api/limits/all reconciles every machine, probe=auto probes stale providers on the probe machine, admin-only force', async () => {
  let v = await J('/api/limits/all?refresh=1');
  assert.deepEqual(v.providers.map((p: any) => p.provider), ['anthropic', 'openai', 'google']);
  const an = v.providers[0];
  // hub statusline 30% (40 min old) vs laptop (0.12 agent, limits.latest) 29% (10 min old): max 30, fresh from the laptop
  assert.deepEqual([an.limits[0].limitId, an.limits[0].usedPct, an.limits[0].fresh.source.machine, an.limits[0].machines], ['anthropic:week:all', 30, 'laptop', ['hub', 'laptop']]);
  assert.equal(v.providers[1].limits[0].usedPct, 94);
  assert.deepEqual([an.probe.machine, an.probe.enabled, v.providers[1].probe.enabled], ['hub', true, false]);
  assert.deepEqual(v.machines.map((m: any) => [m.machine, m.protocol]), [['hub', 5], ['laptop', null]]);
  // the page opens: Anthropic and Google were never probed -> both start (OpenAI has no probe machine)
  v = await J('/api/limits/all?probe=auto');
  assert.deepEqual(v.probing.sort(), ['anthropic', 'google']);
  await until(async () => (await J('/api/limits/all')).probing.length === 0, 5000, 'probes finished');
  assert.deepEqual(probeCalls.sort(), ['anthropic', 'google']);
  v = await J('/api/limits/all');
  const fable = v.providers[0].limits.find((l: any) => l.limitId === 'anthropic:week:fable');
  assert.deepEqual([fable.usedPct, fable.value.source.kind, fable.value.source.machine], [91, 'probe', 'hub']);
  assert.equal(v.providers[0].limits.find((l: any) => l.limitId === 'anthropic:week:all').usedPct, 31);
  assert.deepEqual([v.providers[2].probe.status, /not installed/.test(v.providers[2].probe.error)], ['unavailable', true]);
  // opening the page again right away: nothing is probed (fresh, and the minimum interval)
  probeCalls = [];
  v = await J('/api/limits/all?probe=auto');
  assert.deepEqual([v.probing, probeCalls], [[], []]);
  // force: inside the minimum interval it is refused with a reason (never two probes close together)
  const f = await J('/api/limits/probe', { provider: 'anthropic' });
  assert.deepEqual([f.started, f.result], [false, null]);
  assert.match(f.reason, /next anthropic probe allowed/);
  await assert.rejects(J('/api/limits/probe', { provider: 'nope' }), (e: any) => e.status === 400);
  // a service token may read but never force a probe
  const st = db.createServiceToken('lim-reader', ['read']);
  assert.equal((await req('/api/limits/all', undefined, st)).status, 200);
  assert.equal((await req('/api/limits/probe', { provider: 'anthropic' }, st)).status, 403);
  // the 0.9 summary keeps working and can name a limit
  const cur = await J('/api/limits');
  assert.deepEqual([cur.pct, cur.source, cur.limitId], [31, 'probe', 'anthropic:week:all']);
  assert.equal((await J('/api/limits?limit=anthropic:week:fable')).pct, 91);
  // raw RPC to a 0.12 agent: limits.probe is refused as unsupported
  assert.equal((await req('/api/machines/laptop/rpc', { method: 'limits.probe', params: { provider: 'anthropic' } })).status, 501);
});

test('routines: a threshold on a named limit (Fable 91% >= 85%) skips the run with that limit in the reason', async () => {
  const tpl = { title: 'Routine on Fable', brief: 'Do something small.', machine: 'hub', cwd: '/home/dev/x', model: 'haiku', effort: 'low', permissionMode: 'default', worktree: false };
  const { routine } = await J('/api/routines', { name: 'fable-guard', cron: '0 3 * * *', template: tpl, limitId: 'anthropic:week:fable', test: true });
  assert.equal(routine.limitId, 'anthropic:week:fable');
  const rn = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(rn.run.result, 'skipped_limit');
  assert.match(rn.run.reason, /^Current week \(Fable\) 91% >= threshold 85% \(probe hub\)/);
  await assert.rejects(J('/api/routines', { name: 'bad-limit', cron: '0 3 * * *', template: tpl, limitId: 'Not An Id!' }), (e: any) => e.status === 400);
  // back to the default weekly limit (31% < 85%): runs
  const up = await J(`/api/routines/${routine.id}/update`, { limitId: null });
  assert.equal(up.routine.limitId, null);
});
