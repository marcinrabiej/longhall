// 0.18.20: the limit on sessions Jarl and other sessions start - service tokens are refused at the limit,
// the user is not; idle, ended, coordinator and exempt sessions do not count; the setting is the panel's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer, SCOPE_PRESETS } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';

test('session limit: services refused at the limit with the list; the user is not; what counts; settings', async () => {
  const fa = new FakeAgent('node-a');
  let n = 0;
  fa.handlers['sessions.create'] = (p: any) => {
    const sid = `cccccccc-0000-0000-0000-${String(++n).padStart(12, '0')}`;
    fa.sessions.push({ sessionId: sid, name: p.recipe.name, cwd: p.recipe.cwd, kind: 'interactive', managed: true, recipe: { ...p.recipe, sessionId: sid }, tmux: { session: `longhall-${n}`, window: 0, pane: `%${n}` }, pid: 5000 + n, state: 'working', stateSource: 'hook', lastActivity: new Date().toISOString() } as any);
    return { sessionId: sid, started: true };
  };
  const db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: 'admin-fixture', publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'node-a', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: fa.dir, dataDir: fileURLToPath(new URL('../../../../collector', import.meta.url)), pollMs: 60000 };
  await fa.start();
  const hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  const srv = new LonghallServer(cfg, db, hub);
  await srv.listen(); cfg.port = (srv.http.address() as any).port;
  hub.start();
  const call = async (token: string, method: string, path: string, body?: any) => {
    const res = await fetch(`http://127.0.0.1:${cfg.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  const dispatcher = db.createServiceToken('dispatcher', SCOPE_PRESETS.dispatcher);
  const create = (token: string, name: string) => call(token, 'POST', '/api/machines/node-a/sessions', { recipe: { cwd: '/home/dev/acme-app', name, permissionMode: 'auto' } });
  try {
    for (let i = 0; hub.get('node-a').conn.status !== 'online' && i < 100; i++) await new Promise(r => setTimeout(r, 20));
    // defaults: 8 in 60 min, LONGHALL exempt
    const s0 = await call(cfg.token, 'GET', '/api/settings/sessions');
    assert.deepEqual([s0.body.max, s0.body.windowMin, s0.body.exempt, s0.body.counted], [8, 60, ['LONGHALL'], []]);
    db.kvSet('sessionLimit', { max: 2, windowMin: 60, exempt: ['LONGHALL'] });

    const a = await create(dispatcher, 'Worker A');
    assert.equal(a.status, 200, JSON.stringify(a.body));
    await hub.refresh('node-a');
    assert.equal((await create(dispatcher, 'Worker B')).status, 200);
    await hub.refresh('node-a');
    const c = await create(dispatcher, 'Worker C');
    assert.equal(c.status, 409);
    assert.equal(c.body.error.code, 'SESSION_LIMIT');
    assert.match(c.body.error.message, /^2 sessions started by Jarl or other sessions worked on node-a in the last 60 min \(limit 2 per machine\): .*Nothing was started\.$/);
    assert.match(c.body.error.message, /Worker A \(working\)/);
    assert.match(c.body.error.message, /Worker B \(working\)/);
    assert.deepEqual((await call(cfg.token, 'GET', '/api/settings/sessions')).body.perMachine, [{ machine: 'node-a', count: 2 }]);
    assert.equal(n, 2, 'the agent was never asked');
    // the user (admin token, the panel) is not limited, and its sessions do not count
    assert.equal((await create(cfg.token, 'Mine')).status, 200);
    await hub.refresh('node-a');
    assert.equal((await call(cfg.token, 'GET', '/api/settings/sessions')).body.counted.length, 2);

    // what does not count: idle for longer than the window, ended, the coordinator, an exempt name
    const [A, B] = fa.sessions.filter((s: any) => /^Worker/.test(s.name)) as any[];
    A.state = 'idle'; A.lastActivity = new Date(Date.now() - 2 * 3600e3).toISOString();
    await hub.refresh('node-a');
    assert.equal((await create(dispatcher, 'Worker D')).status, 200, 'one slot free again');
    await hub.refresh('node-a');
    B.state = 'ended';
    const D = fa.sessions.find((s: any) => s.name === 'Worker D') as any;
    D.name = 'LONGHALL';
    await hub.refresh('node-a');
    assert.equal((await call(cfg.token, 'GET', '/api/settings/sessions')).body.counted.length, 0);

    // the setting: only the web panel changes it, validated
    assert.equal((await call(cfg.token, 'POST', '/api/settings/sessions', { max: 5 })).status, 403);
    const v = srv.hub.limits.settings();
    assert.equal(v.max, 2);
  } finally { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); }
});

test('session limit: validation of a change', async () => {
  const { limitErrors, limitOf } = await import('../src/sessionlimit.mjs');
  assert.equal(limitErrors({ max: 8 }), null);
  assert.match(limitErrors({ max: 0 })!, /max/);
  assert.match(limitErrors({ windowMin: 5 })!, /windowMin/);
  assert.match(limitErrors({ exempt: 'LONGHALL' })!, /exempt/);
  assert.match(limitErrors({})!, /max, windowMin or exempt/);
  assert.deepEqual(limitOf({ max: 99 } as any).max, 8, 'an invalid stored value falls back to the default');
});

test('0.26.20: the limit is per machine - sessions on another machine do not count against it', async () => {
  const { SessionLimits } = await import('../src/sessionlimit.mjs');
  const db = new Db(':memory:');
  const now = new Date().toISOString();
  const sess = (id: string) => ({ sessionId: id, name: `W ${id}`, state: 'working', lastActivity: now });
  const tree = [{ name: 'mac', dirs: [{ sessions: [sess('m1'), sess('m2')] }] }, { name: 'remote', dirs: [{ sessions: [sess('r1')] }] }];
  const lim = new SessionLimits(db, () => tree);
  db.kvSet('sessionLimit', { max: 2, windowMin: 60, exempt: [] });
  for (const [m, id] of [['mac', 'm1'], ['mac', 'm2'], ['remote', 'r1']]) lim.record(m, id);
  assert.throws(() => lim.check('mac'), /2 sessions .* on mac .*limit 2 per machine/);
  lim.check('remote');
  lim.check('elsewhere');
  assert.deepEqual(lim.perMachine(), [{ machine: 'mac', count: 2 }, { machine: 'remote', count: 1 }]);
  db.close();
});
