// 0.14.0 on the server: Antigravity sessions and sub-projects in the tree (nested nodes, relative directories, display
// aliases), protocol gating (an older agent never gets an Antigravity create, /clear or rename), /clear and rename
// through the guard (unmanaged sessions need a confirm), service token limits for Antigravity.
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
import { Devices } from '../src/devices.mjs';
import { buildDirs, aliasesFor } from '../src/tree.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); } throw new Error('condition not met in time'); }

const live = (id: string, cwd: string, extra: any = {}) => ({ sessionId: id, name: id, cwd, state: 'idle', pid: 5, tmux: { session: `t-${id}`, window: 0, pane: '%1' }, lastActivity: '2026-11-03T10:00:00Z', ...extra });

test('tree: sub-projects nested right after their directory, relative directories, grouping by the process directory', () => {
  const dirs = buildDirs([{ path: '/h/dev/exampleapp', name: 'exampleapp' }, { path: '/h/dev/notes', name: 'notes' }], [
    live('a', '/h/dev/exampleapp/support/scripts', { project: { base: '/h/dev/exampleapp', root: '/h/dev/exampleapp/support', markers: ['CLAUDE.md', '.mcp.json'], rel: 'scripts' } }),
    live('b', '/h/dev/exampleapp/support', { project: { base: '/h/dev/exampleapp', root: '/h/dev/exampleapp/support', markers: ['CLAUDE.md'], rel: '' } }),
    live('c', '/h/dev/exampleapp/web', { project: { base: '/h/dev/exampleapp', root: null, markers: [], rel: 'web' } }),
    // the transcript cwd wandered off; the process started in exampleapp
    live('d', '/h/dev/notes/server', { groupCwd: '/h/dev/exampleapp', project: { base: '/h/dev/exampleapp', root: null, markers: [], rel: '' } }),
    live('e', '/h/dev/exampleapp/analytics', { project: { base: '/h/dev/exampleapp', root: '/h/dev/exampleapp/analytics', markers: ['.claude'], rel: '' } }),
    live('f', '/tmp/x'),
  ], [], false, { aliases: { exampleapp: ['EA', 'ExampleApp'] } });
  assert.deepEqual(dirs.map(d => [d.name, d.parent ?? null, d.configured]), [['exampleapp', null, true], ['analytics', '/h/dev/exampleapp', false], ['support', '/h/dev/exampleapp', false], ['notes', null, true], ['x', null, false]]);
  const cl = dirs[0], sup = dirs[2];
  assert.deepEqual(cl.sessions.map(s => [s.sessionId, s.relCwd]).sort(), [['c', 'web/'], ['d', null]]);
  assert.deepEqual(sup.sessions.map(s => [s.sessionId, s.relCwd]).sort(), [['a', 'scripts/'], ['b', null]]);
  assert.deepEqual(sup.markers, ['CLAUDE.md', '.mcp.json']);
  assert.deepEqual(cl.aliases, ['exampleapp', 'EA', 'ExampleApp']);
  assert.deepEqual(sup.aliases, ['support', 'exampleapp', 'EA', 'ExampleApp']);
  assert.equal(dirs[3].sessions.length, 0, 'session d is grouped by its process directory, not the transcript cwd');
  assert.deepEqual(aliasesFor('/h/dev/notes', ['NB'], { '/h/dev/notes': ['Notebook'] }), ['notes', 'NB', 'Notebook']);
});

test('tree: Antigravity sessions - tool, writable only live in tmux, agy details; /clear state passed through', () => {
  const [d] = buildDirs([{ path: '/w', name: 'w' }], [
    live('g', '/w', { tool: 'antigravity', agy: { permissionChoices: [{ decision: 'yes', key: '1', label: 'Yes, run command' }, { decision: 'no', key: '4', label: 'No, cancel' }], conversationId: 'c-1', mode: 'plan', title: 'Testing' }, permissionMode: 'plan' }),
    { sessionId: 'h', tool: 'antigravity', cwd: '/w', state: 'ended', pid: null, tmux: null, agy: { conversationId: 'h' } },
    live('i', '/w', { cleared: { from: 'old', at: '2026-11-03T10:00:00Z', pending: true } }),
  ], []);
  const g = d.sessions.find(s => s.sessionId === 'g')!, h = d.sessions.find(s => s.sessionId === 'h')!;
  assert.equal(g.tool, 'antigravity');
  assert.equal(g.writable, true);
  assert.deepEqual(g.agy, { permissionChoices: [{ decision: 'yes', key: '1', label: 'Yes, run command' }, { decision: 'no', key: '4', label: 'No, cancel' }], conversationId: 'c-1', mode: 'plan', title: 'Testing' });
  assert.equal(h.writable, false);
  assert.deepEqual(d.sessions.find(s => s.sessionId === 'i')!.cleared, { from: 'old', at: '2026-11-03T10:00:00Z', pending: true });
  assert.equal(d.sessions.find(s => s.sessionId === 'i')!.agy, null);
});

let neu: FakeAgent, old: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const auth = { authorization: `Bearer ${TOKEN}` };
const api = (path: string, init: RequestInit & { headers?: any } = {}) => fetch(base + path, { ...init, headers: { ...auth, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) } });
const post = (path: string, body: any, headers: any = {}) => api(path, { method: 'POST', body: JSON.stringify(body), headers });
const MANAGED = 'aaaaaaaa-0000-0000-0000-000000000001', UNMANAGED = 'bbbbbbbb-0000-0000-0000-000000000002';

before(async () => {
  neu = new FakeAgent('neu');
  neu.info = { name: 'neu', host: 'h', platform: 'linux', claudeVersion: '2.1.317', agentVersion: '0.14.0', protocol: 6, features: ['tools', 'codex', 'agy-sessions'], tools: { claude: { installed: true }, antigravity: { installed: true, cli: { enabled: true, installed: true, version: '1.4.12' } } } };
  neu.handlers['sessions.create'] = (p: any) => ({ sessionId: 'agy-0000', tool: p.recipe?.tool || 'claude', started: true });
  neu.handlers['sessions.clear'] = (p: any) => ({ ok: true, sessionId: p.sessionId, newSessionId: 'new-1' });
  neu.handlers['sessions.rename'] = (p: any) => ({ ok: true, sessionId: p.sessionId, name: p.name, verified: true });
  neu.handlers['antigravity.models'] = () => ({ machine: 'neu', installed: true, models: [{ id: 'gemini-3.8-flash-low', displayName: 'Gemini 3.8 Flash (Low)' }], error: null });
  old = new FakeAgent('old');
  old.info = { name: 'old', host: 'h', platform: 'linux', claudeVersion: '2.1.316', agentVersion: '0.13.1', protocol: 5 };
  for (const f of [neu, old]) await f.start();
  db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'neu', type: 'local', socket: neu.sock }, { name: 'old', type: 'local', socket: old.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 200, dirAliases: { 'acme-app': ['AA'] } };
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

test('server asks agents for Antigravity sessions too; server dirAliases reach the tree', async () => {
  assert.deepEqual(neu.calls.find(c => c.method === 'sessions.list')?.params.tools, ['claude', 'codex', 'antigravity']);
  const t = await (await api('/api/tree')).json();
  const d = t.machines.find((m: any) => m.name === 'neu').dirs.find((x: any) => x.path === '/home/dev/acme-app');
  assert.deepEqual(d.aliases, ['acme-app', 'AA']);
});

test('older agent: Antigravity create, /clear, rename and agy models are 501 and never reach it', async () => {
  const n = old.calls.length;
  for (const [path, body] of [['/api/machines/old/sessions', { recipe: { tool: 'antigravity', cwd: '/x', name: 'x' } }], [`/api/machines/old/sessions/${MANAGED}/clear`, {}], [`/api/machines/old/sessions/${MANAGED}/rename`, { name: 'x' }]] as const) {
    const r = await post(path, body);
    assert.equal(r.status, 501, path);
    assert.equal((await r.json()).error.code, 'UNSUPPORTED');
  }
  assert.equal((await api('/api/machines/old/antigravity/models')).status, 501);
  assert.ok(!old.calls.slice(n).some(c => ['sessions.create', 'sessions.clear', 'sessions.rename', 'antigravity.models'].includes(c.method)));
});

test('/clear and rename: routed and audited; an unmanaged session needs a confirm; models read-only', async () => {
  db.kvSet('pins', ['neu/before', 'neu/' + MANAGED, 'other/' + MANAGED, 'neu/after']);
  const c = await post(`/api/machines/neu/sessions/${MANAGED}/clear`, {});
  assert.equal(c.status, 200);
  assert.equal((await c.json()).newSessionId, 'new-1');
  assert.deepEqual((await (await api('/api/pins')).json()).pins, ['neu/before', 'neu/new-1', 'other/' + MANAGED, 'neu/after']);
  const r = await post(`/api/machines/neu/sessions/${MANAGED}/rename`, { name: 'Support tickets' });
  assert.equal((await r.json()).name, 'Support tickets');
  const u = await post(`/api/machines/neu/sessions/${UNMANAGED}/rename`, { name: 'x' });
  assert.equal(u.status, 409);
  assert.equal((await u.json()).error.code, 'NEEDS_CONFIRM');
  assert.equal((await post(`/api/machines/neu/sessions/${UNMANAGED}/clear`, { confirm: true })).status, 200);
  const audit = db.auditList(20).map((x: any) => x.method);
  assert.ok(audit.includes('sessions.clear') && audit.includes('sessions.rename'));
  const m = await (await api('/api/machines/neu/antigravity/models')).json();
  assert.equal(m.models[0].id, 'gemini-3.8-flash-low');
});

test('Antigravity create: panel ok; skipping permissions refused; a service token only in asking modes', async () => {
  const ok = await post('/api/machines/neu/sessions', { recipe: { tool: 'antigravity', cwd: '/w', name: 'x', mode: 'plan' }, trust: true });
  assert.equal(ok.status, 200);
  assert.equal(neu.calls.filter(c => c.method === 'sessions.create').pop()?.params.recipe.tool, 'antigravity');
  assert.equal((await post('/api/machines/neu/sessions', { recipe: { tool: 'antigravity', cwd: '/w', name: 'x', dangerouslySkipPermissions: true } })).status, 400);
  assert.equal((await post('/api/machines/neu/sessions', { recipe: { tool: 'antigravity', cwd: '/w', name: 'x', extraArgs: ['--dangerously-skip-permissions'] } })).status, 400);
  const tok = db.createServiceToken('disp', ['read', 'sessions']);
  const sh = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
  const s1 = await fetch(base + '/api/machines/neu/sessions', { method: 'POST', headers: sh, body: JSON.stringify({ recipe: { tool: 'antigravity', cwd: '/w', name: 'x', mode: 'auto' } }) });
  assert.equal(s1.status, 403);
  const s2 = await fetch(base + '/api/machines/neu/sessions', { method: 'POST', headers: sh, body: JSON.stringify({ recipe: { tool: 'antigravity', cwd: '/w', name: 'x', mode: 'accept-edits' } }) });
  assert.equal(s2.status, 200);
});

test('0.15.2: header chips restart an Antigravity session with changes; a service token only into asking modes', async () => {
  const ok = await post(`/api/machines/neu/sessions/${MANAGED}/restart`, { changes: { model: 'gemini-3.8-flash-low', mode: 'auto' }, confirm: true });
  assert.equal(ok.status, 200);
  assert.deepEqual(neu.calls.filter(c => c.method === 'sessions.restart').pop()?.params.changes, { model: 'gemini-3.8-flash-low', mode: 'auto' });
  const tok = db.createServiceToken('disp-r', ['read', 'sessions']);
  const sh = { authorization: `Bearer ${tok}`, 'content-type': 'application/json' };
  const n = neu.calls.filter(c => c.method === 'sessions.restart').length;
  const bad = await fetch(`${base}/api/machines/neu/sessions/${MANAGED}/restart`, { method: 'POST', headers: sh, body: JSON.stringify({ changes: { mode: 'auto' }, confirm: true }) });
  assert.equal(bad.status, 403);
  assert.equal(neu.calls.filter(c => c.method === 'sessions.restart').length, n, 'never reached the agent');
  const fine = await fetch(`${base}/api/machines/neu/sessions/${MANAGED}/restart`, { method: 'POST', headers: sh, body: JSON.stringify({ changes: { mode: 'plan' }, confirm: true }) });
  assert.equal(fine.status, 200);
});

test('Antigravity permission decisions require a web session, explicit confirmation and dedicated capability', async () => {
  const path = `/api/machines/neu/sessions/${MANAGED}/agy-decision`;
  const cookie = `longhall_sid=${db.createWebSession('synthetic agy panel')}`;
  const web = (url: string, body: any) => fetch(base + url, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const payload = { dialogId: 'fixture-dialog', decision: 'yes', confirm: true };
  const before = neu.calls.filter(c => c.method === 'sessions.agyRespond').length;
  assert.equal((await post(path, payload)).status, 403, 'admin bearer token is not a human panel session');
  const service = db.createServiceToken('agy-decider', ['read', 'sessions']);
  assert.equal((await post(path, payload, { authorization: `Bearer ${service}` })).status, 403);
  assert.equal((await web('/api/machines/neu/rpc', { method: 'sessions.agyRespond', params: { ...payload, sessionId: MANAGED, agyPanel: true } })).status, 403, 'raw RPC cannot forge the capability');
  assert.equal((await web(path, { ...payload, confirm: false })).status, 400);
  assert.equal((await web(path, { ...payload, decision: 'always' })).status, 400);
  assert.equal((await web(path, payload)).status, 501, 'old agent stays read-only');
  assert.equal(neu.calls.filter(c => c.method === 'sessions.agyRespond').length, before);
  const info = hub.get('neu').conn.info!;
  const previous = info.features;
  info.features = [...(info.features || []), 'agy-panel-decisions'];
  neu.handlers['sessions.agyRespond'] = (p: any) => ({ ok: true, decision: p.decision });
  try {
    assert.equal((await web(path, { ...payload, keys: ['Enter'], key: '3' })).status, 200);
    assert.deepEqual(neu.calls.filter(c => c.method === 'sessions.agyRespond').pop()?.params, { sessionId: MANAGED, dialogId: 'fixture-dialog', decision: 'yes', confirm: true }, 'arbitrary keys never forwarded');
    assert.equal((await web(path, { ...payload, decision: 'no' })).status, 200);
    assert.ok(db.auditList(100).some(x => x.method === 'sessions.agyRespond' && x.ok === 1));
    // 0.25.2: a paired phone answers too - only with the respond scope and only confirmed
    const dev = (scopes: string[]) => { const d = new Devices(db); const g = d.issue(!scopes.includes('respond'), 'test'); return d.exchange({ code: g.code, name: 'Phone' }).token; };
    const phone = (tok: string, body: any) => fetch(base + path, { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const full = dev(['read', 'message', 'respond']);
    assert.equal((await phone(full, { ...payload, confirm: undefined })).status, 409, 'device must confirm');
    assert.equal((await phone(full, payload)).status, 200);
    assert.ok(db.auditList(100).some(x => x.method === 'sessions.agyRespond' && x.ok === 1 && String(x.actor).startsWith('device:')));
    assert.equal((await phone(dev(['read']), payload)).status, 403, 'read-only device');
  } finally { info.features = previous; }
});
