// Codex on the server (0.11.0): protocol gating (an older agent answers 501 UNSUPPORTED and never gets a Codex
// create), the Codex limit meter (live reads de-duplicated per account, rollout fallback marked stale), tokens-only
// session usage, read-only foreign threads, service token limits for Codex, subagent threads nested in the tree.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { buildDirs, nestChildren } from '../src/tree.mjs';
import { buildMeters, codexSessionUsage, STALE_MS } from '../src/codexsvc.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); } throw new Error('condition not met in time'); }

const OWN = 'dddddddd-0000-7000-8000-000000000001', DESK = 'eeeeeeee-0000-7000-8000-000000000002', SUB = 'ffffffff-0000-7000-8000-000000000003';
const reading = (pct: number) => ({ limitId: 'codex', planType: 'prolite', primary: { usedPercent: pct, windowMinutes: 10080, resetsAt: '2026-11-07T10:00:00.000Z' }, secondary: null, credits: null, reached: null });
const codexThread = (id: string, extra: any = {}) => ({ sessionId: id, tool: 'codex', name: `thread ${id.slice(0, 4)}`, cwd: '/home/dev/acme-app', kind: 'interactive', managed: false, recipe: null, tmux: null, pid: null, state: 'idle', stateSource: 'transcript', model: 'gpt-test', effort: 'low', permissionMode: 'on-request', lastActivity: '2026-11-02T11:00:00Z', transcriptPath: `/c/${id}.jsonl`, parentId: null, writable: false, toolVersion: '0.166.0', codex: { owner: 'Codex Desktop', originator: 'Codex Desktop', sandbox: 'read-only', approvalPolicy: 'on-request', loaded: false }, ...extra });

let neu: FakeAgent, old: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const auth = { authorization: `Bearer ${TOKEN}` };
const api = (path: string, init: RequestInit & { headers?: any } = {}) => fetch(base + path, { ...init, headers: { ...auth, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) } });
const post = (path: string, body: any, headers: any = {}) => api(path, { method: 'POST', body: JSON.stringify(body), headers });

before(async () => {
  neu = new FakeAgent('neu');
  neu.info = { name: 'neu', host: 'h', platform: 'linux', claudeVersion: '2.1.316', agentVersion: '0.11.0', protocol: 3, features: ['inventory', 'armory', 'tools', 'codex', 'session-takeover'], tools: { claude: { installed: true }, codex: { installed: true, version: '0.166.0' } } };
  neu.sessions.push(codexThread(OWN, { managed: true, writable: true, recipe: { tool: 'codex', sessionId: OWN, cwd: '/home/dev/acme-app' }, codex: { owner: 'longhall', loaded: true } }), codexThread(DESK), codexThread(SUB, { parentId: DESK }));
  neu.handlers['sessions.list'] = (p: any) => (Array.isArray(p.tools) && p.tools.includes('codex') ? neu.sessions : neu.sessions.filter(s => s.tool !== 'codex'));
  neu.handlers['codex.limits'] = () => ({ machine: 'neu', at: new Date().toISOString(), installed: true, live: { reading: reading(93), at: new Date().toISOString(), accountKey: 'abc123abc123', source: 'app-server' }, rollout: { reading: reading(74), at: '2026-10-31T22:00:00Z', threadId: DESK }, error: null });
  neu.handlers['codex.usage'] = () => ({ machine: 'neu', days: 7, total: { total: 5000 }, requests: 3, threads: [{ sessionId: DESK, name: 'x', tokens: { total: 5000, input: 4000, output: 100 }, requests: 3 }] });
  neu.handlers['codex.status'] = () => ({ machine: 'neu', installed: true, version: '0.166.0' });
  neu.handlers['codex.models'] = () => ({ machine: 'neu', models: [{ id: 'gpt-small', efforts: ['low'] }] });
  neu.handlers['sessions.usage'] = (p: any) => (p.sessionId === DESK ? { sessionId: DESK, tool: 'codex', main: {}, subagents: {}, messages: 3, first: null, last: null, bytes: 1, codex: { total: { total: 5000, input: 4000, cachedInput: 2000, output: 100 }, requests: 3, contextWindow: 258400, subagents: { threads: 1, total: { total: 10 } }, window: p.sinceMs ? { sinceMs: p.sinceMs, tokens: { total: 2000 }, requests: 1, subagents: { total: 0 } } : null } } : { sessionId: p.sessionId, ...neu.usage });
  neu.handlers['sessions.create'] = (p: any) => {
    if (p.recipe?.tool !== 'codex') { const sid = 'cccccccc-0000-0000-0000-000000000001'; return { sessionId: sid, started: true }; }
    return { sessionId: 'aaaa0000-0000-7000-8000-00000000000a', tool: 'codex', started: true, promptSent: !!p.prompt };
  };
  old = new FakeAgent('old');
  for (const f of [neu, old]) await f.start();
  db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'neu', type: 'local', socket: neu.sock }, { name: 'old', type: 'local', socket: old.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 200 };
  writeFileSync(join(cfg.webDir, 'index.html'), '<!doctype html>');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => hub.get('neu').sessionsAt !== null && hub.get('old').sessionsAt !== null);
});

after(async () => { hub.stop(); srv.close(); for (const f of [neu, old]) { await f.stop(); f.cleanup(); } db.close(); });

test('tree: Codex threads with a tool badge, subagents nested under their parent, foreign threads read-only', async () => {
  assert.ok(neu.calls.some(c => c.method === 'sessions.list' && c.params?.tools?.includes('codex')), 'the hub asks for Codex threads');
  const tree = await (await api('/api/tree')).json();
  const m = tree.machines.find((x: any) => x.name === 'neu');
  const all = m.dirs.flatMap((d: any) => d.sessions);
  const own = all.find((s: any) => s.sessionId === OWN);
  assert.equal(own.tool, 'codex');
  assert.equal(own.writable, true);
  const desk = all.find((s: any) => s.sessionId === DESK);
  assert.equal(desk.writable, false);
  assert.equal(desk.codex.owner, 'Codex Desktop');
  const ids = m.dirs.find((d: any) => d.sessions.some((s: any) => s.sessionId === DESK)).sessions.map((s: any) => s.sessionId);
  assert.equal(ids.indexOf(SUB), ids.indexOf(DESK) + 1, 'subagent right after its parent');
  assert.equal(all.find((s: any) => s.sessionId === SUB).depth, 1);
  assert.ok(all.filter((s: any) => s.tool === 'claude').length >= 2);
});

test('older agent: Codex methods are 501 UNSUPPORTED, a Codex create never reaches it', async () => {
  const r = await api('/api/machines/old/codex/status');
  assert.equal(r.status, 501);
  assert.equal((await r.json()).error.code, 'UNSUPPORTED');
  const c = await post('/api/machines/old/sessions', { recipe: { tool: 'codex', cwd: '/home/dev/acme-app' }, prompt: 'hi' });
  assert.equal(c.status, 501);
  assert.ok(!old.calls.some(x => x.method === 'sessions.create'), 'nothing was created on the old agent');
  assert.equal((await api('/api/machines/neu/codex/status')).status, 200);
});

test('Codex create from the panel and the guards', async () => {
  const ok = await post('/api/machines/neu/sessions', { recipe: { tool: 'codex', cwd: '/home/dev/acme-app', model: 'gpt-small', effort: 'low', sandbox: 'read-only', approvalPolicy: 'on-request' }, prompt: 'hi' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).tool, 'codex');
  // 0.16.1: never + danger-full-access allowed (the owner's decision, as in Codex Desktop)
  assert.equal((await post('/api/machines/neu/sessions', { recipe: { tool: 'codex', cwd: '/x', approvalPolicy: 'never', sandbox: 'danger-full-access' } })).status, 200);
  // a service token: never and danger-full-access only after the user turned it on in the panel (0.16.7, off by
  // default); unknown values are refused
  const tok = db.createServiceToken('disp', ['read', 'sessions']);
  const sh = { authorization: `Bearer ${tok}` };
  const screate = (recipe: any) => fetch(base + '/api/machines/neu/sessions', { method: 'POST', headers: { ...sh, 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { tool: 'codex', cwd: '/x', ...recipe } }) });
  const off1 = await screate({ approvalPolicy: 'never', sandbox: 'read-only' });
  assert.equal(off1.status, 403);
  assert.match((await off1.json()).error.message, /only after the user turns it on in the panel/);
  assert.equal((await screate({ sandbox: 'danger-full-access' })).status, 403);
  assert.equal((await screate({ approvalPolicy: 'sometimes', sandbox: 'read-only' })).status, 403);
  // the setting: read by anyone, changed only by a web panel session (not the admin bearer, not a service token)
  const settings = '/api/settings/dispatcher';
  assert.deepEqual(await (await fetch(base + settings, { headers: sh })).json(), { codexFullAccess: false, defaultMode: 'default', agyAuto: false, manageRoutines: false, changedAt: null, changedBy: null });
  assert.equal((await post(settings, { codexFullAccess: true })).status, 403, 'admin bearer token is not the user in the panel');
  assert.equal((await fetch(base + settings, { method: 'POST', headers: { ...sh, 'content-type': 'application/json' }, body: JSON.stringify({ codexFullAccess: true }) })).status, 403);
  const cookie = `longhall_sid=${db.createWebSession('synthetic panel')}`;
  const web = (body: any) => fetch(base + settings, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await web({ codexFullAccess: 'yes' })).status, 400);
  const on = await (await web({ codexFullAccess: true })).json();
  assert.equal(on.codexFullAccess, true);
  assert.match(on.changedBy, /^web:/);
  assert.ok(db.auditList(50).some(a => a.method === 'settings.dispatcher' && JSON.parse(String(a.params)).codexFullAccess === true), 'audited');
  assert.equal((await screate({ approvalPolicy: 'never', sandbox: 'read-only' })).status, 200);
  assert.equal((await screate({ sandbox: 'danger-full-access' })).status, 200);
  assert.equal((await screate({ sandbox: 'danger-full-access', approvalPolicy: 'never' })).status, 200, 'dispatcher switch permits the full combination');
  // turned off again: refused again
  assert.equal((await (await web({ codexFullAccess: false })).json()).codexFullAccess, false);
  assert.equal((await screate({ approvalPolicy: 'never', sandbox: 'danger-full-access' })).status, 403);
  // 0.26.7 (security review B): a restart with the same fields in `changes` is held to the same switch
  const srestart = (changes: any) => fetch(base + `/api/machines/neu/sessions/${OWN}/restart`, { method: 'POST', headers: { ...sh, 'content-type': 'application/json' }, body: JSON.stringify({ changes }) });
  const before = neu.calls.filter(c => c.method === 'sessions.restart').length;
  const r1 = await srestart({ sandbox: 'danger-full-access' });
  assert.equal(r1.status, 403); assert.match((await r1.json()).error.message, /only after the user turns it on in the panel/);
  assert.equal((await srestart({ approvalPolicy: 'never' })).status, 403);
  assert.equal((await srestart({ approvalPolicy: 'sometimes' })).status, 403);
  assert.equal(neu.calls.filter(c => c.method === 'sessions.restart').length, before, 'a refused restart never reaches the agent');
  // 0.16.9: the dispatcher's default mode for sessions and orders without one - manual until the user chooses another
  const claude = (recipe: any = {}) => fetch(base + '/api/machines/neu/sessions', { method: 'POST', headers: { ...sh, 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { cwd: '/x', ...recipe } }) });
  const lastRecipe = () => neu.calls.filter(c => c.method === 'sessions.create').pop()!.params.recipe;
  assert.equal((await claude()).status, 200);
  assert.equal(lastRecipe().permissionMode, 'default');
  assert.equal((await web({ defaultMode: 'bypassPermissions' })).status, 400);
  assert.equal((await post(settings, { defaultMode: 'auto' })).status, 403, 'not by the admin bearer');
  const dm = await (await web({ defaultMode: 'auto' })).json();
  assert.deepEqual([dm.defaultMode, dm.codexFullAccess], ['auto', false], 'the other setting kept');
  assert.equal((await claude()).status, 200);
  assert.equal(lastRecipe().permissionMode, 'auto');
  assert.equal((await claude({ permissionMode: 'plan' })).status, 200);
  assert.equal(lastRecipe().permissionMode, 'plan', 'an explicit mode wins');
  const otok = db.createServiceToken('disp-orders', ['read', 'orders']);
  const ord = await (await fetch(base + '/api/orders', { method: 'POST', headers: { authorization: `Bearer ${otok}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Mode test', brief: 'b', machine: 'neu', cwd: '/x', test: true }) })).json();
  assert.equal((ord.order ?? ord).permissionMode, 'auto', 'an order from the dispatcher without a mode');
  const ordUser = await (await post('/api/orders', { title: 'Mode test 2', brief: 'b', machine: 'neu', cwd: '/x', test: true })).json();
  assert.equal((ordUser.order ?? ordUser).permissionMode ?? null, null, 'not for orders the user creates');
  assert.ok(db.auditList(80).some(a => a.method === 'settings.dispatcher' && /"defaultMode":\{"was":"default","now":"auto"\}/.test(String(a.params))));
  await web({ defaultMode: 'default' });
  const n = neu.calls.filter(c => c.method === 'sessions.create').length;
  const s3 = await fetch(base + '/api/machines/neu/sessions', { method: 'POST', headers: { ...sh, 'content-type': 'application/json' }, body: JSON.stringify({ recipe: { tool: 'codex', cwd: '/x' } }) });
  assert.equal(s3.status, 200);
  const sent = neu.calls.filter(c => c.method === 'sessions.create')[n].params.recipe;
  assert.equal(sent.approvalPolicy, 'on-request');
  assert.equal(sent.sandbox, 'workspace-write');
});

test('a foreign Codex thread is read-only (no confirm dialog: Longhall never writes to it)', async () => {
  const r = await post(`/api/machines/neu/sessions/${DESK}/send`, { text: 'hello', confirm: true });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error.code, 'READ_ONLY');
  assert.ok(!neu.calls.some(c => c.method === 'sessions.send' && c.params.sessionId === DESK));
});

test('only an explicit confirmed takeover reaches the agent for a foreign Codex thread', async () => {
  const path = `/api/machines/neu/sessions/${DESK}/restart`;
  const cookie = `longhall_sid=${db.createWebSession('takeover panel')}`;
  const restart = (body: any) => fetch(base + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const calls = () => neu.calls.filter(c => c.method === 'sessions.restart' && c.params.sessionId === DESK);
  const before = calls().length;

  assert.equal((await (await restart({ confirm: true })).json()).error.code, 'READ_ONLY');
  assert.equal((await (await restart({ takeover: true })).json()).error.code, 'NEEDS_CONFIRM');
  assert.equal((await (await restart({ takeover: true, confirm: 'true' })).json()).error.code, 'NEEDS_CONFIRM');
  assert.equal((await (await restart({ takeover: 'true', confirm: true })).json()).error.code, 'READ_ONLY');
  const service = db.createServiceToken('takeover-dispatcher', ['read', 'sessions']);
  const denied = await post(path, { takeover: true, confirm: true }, { authorization: `Bearer ${service}` });
  assert.equal(denied.status, 403);
  assert.equal(calls().length, before);

  const res = await restart({ changes: {}, takeover: true, confirm: true });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).sessionId, DESK);
  assert.equal(calls().length, before + 1);
  assert.equal(calls().at(-1)!.params.takeover, true);
  assert.equal(calls().at(-1)!.params.confirm, true);
});

test('0.15.2: Codex header chips - sessions.set reaches the agent for a Longhall thread; foreign read-only; never + full access from the panel (0.16.1), for a service only with the setting on (0.16.7); service limits', async () => {
  const r = await post(`/api/machines/neu/sessions/${OWN}/set`, { model: 'gpt-small', effort: 'low', approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
  assert.equal(r.status, 200);
  const sent = neu.calls.filter(c => c.method === 'sessions.set').pop()!.params;
  assert.deepEqual([sent.sessionId, sent.model, sent.effort, sent.approvalPolicy, sent.sandbox], [OWN, 'gpt-small', 'low', 'untrusted', 'workspace-write']);
  const n = () => neu.calls.filter(c => c.method === 'sessions.set').length;
  const n0 = n();
  const f = await post(`/api/machines/neu/sessions/${DESK}/set`, { effort: 'high', confirm: true });
  assert.equal(f.status, 409);
  assert.equal((await f.json()).error.code, 'READ_ONLY');
  assert.equal((await post(`/api/machines/neu/sessions/${OWN}/set`, { approvalPolicy: 'never', sandbox: 'danger-full-access' })).status, 200);
  const tok = db.createServiceToken('disp-set', ['read', 'sessions']);
  const sh = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
  const sset = (body: any) => fetch(`${base}/api/machines/neu/sessions/${OWN}/set`, { method: 'POST', headers: sh, body: JSON.stringify(body) });
  assert.equal((await sset({ approvalPolicy: 'sometimes' })).status, 403);
  assert.equal((await sset({ sandbox: 'everything' })).status, 403);
  // 0.16.7: full access only with the user's setting on (off here)
  assert.equal((await sset({ approvalPolicy: 'never' })).status, 403);
  assert.equal((await sset({ sandbox: 'danger-full-access' })).status, 403);
  assert.equal(n(), n0 + 1, 'refused calls never reach the agent (only the allowed never + full access one did)');
  assert.equal((await sset({ approvalPolicy: 'on-request', sandbox: 'read-only', effort: 'low' })).status, 200);
});

test('0.15.2: tree passes the pending Codex settings through', () => {
  const dirs = buildDirs([{ path: '/home/dev/acme-app', name: 'acme-app' }], [codexThread(OWN, { managed: true, writable: true, codex: { owner: 'longhall', loaded: true, pending: { sandbox: 'read-only' } } }), codexThread(DESK, { lastActivity: '2026-10-28T10:00:00Z' })], []);
  const all = dirs[0].sessions;
  assert.deepEqual(all.find(s => s.sessionId === OWN)!.codex!.pending, { sandbox: 'read-only' });
  const old = all.find(s => s.sessionId === DESK)!;
  assert.deepEqual([old.state, old.writable, old.codex!.pending], ['idle', false, null], 'an old foreign thread: idle (folds under Older in the panel), read-only');
});

test('Codex limit meter: live read first, as-of timestamp, rollout fallback stale; per-session usage is tokens only', async () => {
  const lim = await (await api('/api/codex/limits?refresh=1')).json();
  assert.equal(lim.meters.length, 1);
  const m = lim.meters[0];
  assert.equal(m.source, 'live');
  assert.equal(m.primary.usedPercent, 93);
  assert.equal(m.stale, false);
  assert.ok(m.asOf);
  assert.deepEqual(m.machines, ['neu']);
  assert.ok(!JSON.stringify(lim.machines).includes('abc123abc123'), 'account keys stay on the server');
  assert.ok(lim.unsupported.some((u: any) => u.machine === 'old'));
  const u = await (await api(`/api/machines/neu/sessions/${DESK}/usage`)).json();
  assert.equal(u.tool, 'codex');
  assert.equal(u.codex.total.total, 5000);
  assert.ok(u.codex.week && u.codex.week.tokens.total === 2000, 'window = the Codex limit week');
  assert.equal(u.lu, undefined, 'no Claude limit units for Codex');
  const cu = await (await api('/api/codex/usage?days=7')).json();
  assert.equal(cu.threads[0].sessionId, DESK);
  assert.equal(cu.threads[0].machine, 'neu');
});

test('buildMeters: one meter per account, newest wins, rollout only as a stale fallback', () => {
  const now = Date.parse('2026-11-02T12:00:00Z');
  const live = (at: string, pct: number, k = 'acc') => ({ reading: reading(pct), at, accountKey: k });
  const ms = buildMeters([{ machine: 'a', live: live('2026-11-02T11:59:00Z', 90), rollout: null }, { machine: 'b', live: live('2026-11-02T11:00:00Z', 80), rollout: null }], now);
  assert.equal(ms.length, 1);
  assert.equal(ms[0].primary!.usedPercent, 90);
  assert.deepEqual(ms[0].machines, ['a', 'b']);
  assert.equal(ms[0].stale, false);
  const old = buildMeters([{ machine: 'a', live: live(new Date(now - STALE_MS - 1000).toISOString(), 50), rollout: null }], now);
  assert.equal(old[0].stale, true);
  const fb = buildMeters([{ machine: 'a', live: null, rollout: { reading: reading(74), at: '2026-10-31T22:00:00Z' } }], now);
  assert.equal(fb[0].source, 'rollout');
  assert.equal(fb[0].stale, true);
  assert.match(fb[0].note!, /may be old/);
  assert.equal(buildMeters([], now).length, 0);
  assert.equal(codexSessionUsage({ sessionId: 'x', codex: null }, null).codex, null);
});

test('nestChildren: deeper subagents and orphans', () => {
  const s = (id: string, parentId: string | null = null) => ({ sessionId: id, parentId } as any);
  const out = nestChildren([s('c', 'b'), s('a'), s('b', 'a'), s('x', 'missing')]);
  assert.deepEqual(out.map(x => [x.sessionId, x.depth || 0]), [['a', 0], ['b', 1], ['c', 2], ['x', 0]]);
  const d = buildDirs([], [{ sessionId: 'p', tool: 'codex', cwd: '/w', state: 'idle', writable: true }, { sessionId: 'k', tool: 'codex', parentId: 'p', cwd: '/w', state: 'idle' }], []);
  assert.deepEqual(d[0].sessions.map(x => x.sessionId), ['p', 'k']);
  assert.equal(d[0].sessions[0].writable, true);
});

test('0.16.13: Antigravity auto mode for the dispatcher only after the user turns it on (create and restart), audited; extra directories pass through', async () => {
  const settings = '/api/settings/dispatcher';
  const cookie = `longhall_sid=${db.createWebSession('synthetic panel agy')}`;
  const web = (body: any) => fetch(base + settings, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const create = (mode: string) => () => hub.guardService('sessions.create', { recipe: { tool: 'antigravity', cwd: '/x', name: 'Argon', mode, addDirs: ['/home/dev/acme-worktrees'] } });
  const restart = (mode: string) => () => hub.guardService('sessions.restart', { sessionId: 'x', changes: { mode, addDirs: ['/home/dev/acme-worktrees'] } });
  assert.throws(create('auto'), /Antigravity auto mode is available to the dispatcher only after the user turns it on/);
  assert.throws(restart('auto'), /only after the user turns it on/);
  assert.doesNotThrow(create('accept-edits'));
  assert.throws(create('yolo'), /only in modes default, accept-edits, plan, or auto after the user turned it on/);
  assert.equal((await post(settings, { agyAuto: true })).status, 403, 'not by the admin bearer');
  assert.equal((await web({ agyAuto: 'on' })).status, 400);
  const on = await (await web({ agyAuto: true })).json();
  assert.deepEqual([on.agyAuto, on.codexFullAccess], [true, false], 'the other settings kept');
  assert.ok(db.auditList(50).some(a => a.method === 'settings.dispatcher' && /"agyAuto":\{"was":false,"now":true\}/.test(String(a.params))), 'audited');
  assert.doesNotThrow(create('auto'));
  assert.doesNotThrow(restart('auto'));
  // 0.23.29: with the switch on, a session without a mode starts in auto; with it off, in agy's asking default
  const bare: any = { recipe: { tool: 'antigravity', cwd: '/x', name: 'Bare' } };
  hub.guardService('sessions.create', bare);
  assert.equal(bare.recipe.mode, 'auto');
  assert.equal((await (await web({ agyAuto: false })).json()).agyAuto, false);
  const bareOff: any = { recipe: { tool: 'antigravity', cwd: '/x', name: 'Bare' } };
  hub.guardService('sessions.create', bareOff);
  assert.equal(bareOff.recipe.mode, undefined);
  assert.throws(create('auto'), /only after the user turns it on/);
});

test('0.23.32: a session that finished is unseen for every browser until the panel opens it; a service token cannot mark it', async () => {
  const raw = neu.sessions.find(s => s.sessionId === DESK)!;
  const was = raw.state;
  const shown = () => hub.machineNode(hub.get('neu')).dirs.flatMap(d => d.sessions).find(s => s.sessionId === DESK)!;
  const sh = { authorization: `Bearer ${db.createServiceToken('disp-unseen', ['read', 'sessions'])}` };
  const cookie = `longhall_sid=${db.createWebSession('unseen')}`;
  const seen = (headers: any, body: any = { machine: 'neu', sessionId: DESK }) => fetch(base + '/api/seen', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    raw.state = 'working'; await hub.refresh('neu');
    assert.equal(shown().unseen, undefined);
    raw.state = 'idle'; await hub.refresh('neu');
    assert.equal(shown().unseen, true);
    assert.equal((await seen(sh)).status, 403);
    assert.equal((await seen({ cookie }, {})).status, 400);
    assert.equal(shown().unseen, true);
    assert.deepEqual(await (await seen({ cookie })).json(), { changed: true });
    assert.equal(shown().unseen, undefined);
    await hub.refresh('neu');
    assert.equal(shown().unseen, undefined, 'it stays seen until new work');
  } finally { raw.state = was; await hub.refresh('neu'); }
});

test('panel names survive refresh without writing to an external session and yield to a native rename', async () => {
  const path = `/api/machines/neu/sessions/${DESK}/label`;
  const cookie = `longhall_sid=${db.createWebSession('panel name')}`;
  const label = (name: string) => fetch(base + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  const shown = () => hub.machineNode(hub.get('neu')).dirs.flatMap(d => d.sessions).find(s => s.sessionId === DESK)!;
  const raw = neu.sessions.find(s => s.sessionId === DESK)!;
  const original = raw.name;
  assert.equal((await post(path, { name: 'forbidden' })).status, 403);
  assert.equal((await label('  ')).status, 400);
  assert.equal((await label('Panel only')).status, 200);
  await hub.refresh('neu');
  assert.equal(shown().name, 'Panel only');
  assert.equal(shown().writable, false);
  assert.equal(raw.name, original);
  raw.name = 'Desktop renamed';
  await hub.refresh('neu');
  assert.equal(shown().name, raw.name);
  raw.name = original;
  await hub.refresh('neu');
  assert.equal(shown().name, original);
});
