// Codex threads on account profiles (0.24.0): one app-server per profile with the profile's CODEX_HOME, the thread's
// recipe keeps its profile across agent restarts, approvals answered through the asking profile's server, limits and
// usage per profile, idle stop and the persistent runtime of a profile. Synthetic data only (fake codex binary).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// paths.mts reads HOME when it is first imported: the modules are loaded after the test's own HOME is set
const root = mkdtempSync(join(tmpdir(), 'longhall-codex-profiles-'));
const home = join(root, 'home');
mkdirSync(join(home, '.codex'), { recursive: true });
process.env.HOME = home;
process.env.LONGHALL_HOME = join(root, 'share');
process.env.LONGHALL_CONFIG_DIR = join(root, 'config');
delete process.env.CODEX_HOME;
const { CodexAdapter, codexConfig, profileOfRecipe } = await import('../codex/adapter.mjs');
const { PermissionQueue } = await import('../permissions.mjs');
const { createProfile, codexProfileHome } = await import('../profiles.mjs');

const codexHome = join(home, '.codex');
const cwd = join(root, 'proj');
mkdirSync(cwd);
// every app-server logs its calls into its own CODEX_HOME: the default's into ~/.codex, a profile's into its own home
const fakeBin = join(root, 'codex');
writeFileSync(fakeBin, `#!/bin/sh\nexport FAKE_CODEX_LOG="$CODEX_HOME/calls.jsonl"\nexec "${process.execPath}" "${join(dirname(fileURLToPath(import.meta.url)), 'fake-codex.mjs')}" "$@"\n`);
chmodSync(fakeBin, 0o755);
const bea = createProfile('Bea').id;
const beaHome = codexProfileHome(bea)!;
const calls = (h: string) => (existsSync(join(h, 'calls.jsonl')) ? readFileSync(join(h, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 5000) { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('condition timed out'); await sleep(20); } }

function mkAdapter(o: { idleStopMin?: number; appServer?: string; stateDir?: string } = {}) {
  const queue = new PermissionQueue(() => {});
  const logs: string[] = [];
  const a = new CodexAdapter(codexConfig({ path: fakeBin, home: codexHome, idleStopMin: o.idleStopMin ?? 1, ...(o.appServer ? { appServer: o.appServer } : {}) }), {
    stateDir: o.stateDir ?? join(root, 'state'), queue, broadcast: () => {}, log: m => logs.push(m), agentVersion: '0.24.0-test', machine: 'testbox',
    ...(o.appServer === 'persistent' ? { runtimeEntry: fileURLToPath(new URL('../agent.mjs', import.meta.url)) } : {}),
  });
  return { a, queue, logs };
}

test('profileOfRecipe: absent, null, empty and "default" are the default profile', () => {
  for (const r of [null, undefined, {}, { profile: null }, { profile: '' }, { profile: 'default' }]) assert.equal(profileOfRecipe(r as any), 'default');
  assert.equal(profileOfRecipe({ profile: 'bea' }), 'bea');
});

test('two profiles: two app-servers with their own CODEX_HOME; the recipe keeps the profile; the default is unchanged', async () => {
  const { a } = mkAdapter();
  try {
    const d = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', name: 'Default thread' }, prompt: 'hello default' });
    const b = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', name: 'Bea thread', profile: bea }, prompt: 'hello bea' });
    assert.equal(d.profile, 'default');
    assert.equal(b.profile, bea);
    // the default app-server: the env of before profiles (CODEX_HOME only because codex.home is set)
    assert.deepEqual(a.server!.opts.env, { CODEX_HOME: codexHome });
    assert.equal(a.serverOf('default'), a.server);
    const bs = a.serverOf(bea)!;
    assert.notEqual(bs, a.server);
    assert.deepEqual(bs.opts.env, { CODEX_HOME: beaHome, CODEX_SQLITE_HOME: codexHome });
    assert.notEqual(bs.pid, a.server!.pid);
    // each thread was started in its profile's app-server
    assert.deepEqual(calls(codexHome).filter(l => l.method === 'thread/start').map(l => l.params.cwd), [cwd]);
    assert.deepEqual(calls(beaHome).filter(l => l.method === 'thread/start').map(l => l.params.cwd), [cwd]);
    assert.ok(calls(beaHome).some(l => l.method === 'turn/start' && l.params.threadId === b.sessionId));
    assert.ok(!calls(codexHome).some(l => l.method === 'turn/start' && l.params.threadId === b.sessionId));
    // recipes: the profile stored only for a non-default profile
    assert.equal(a.loadRecipe(b.sessionId)!.profile, bea);
    assert.equal('profile' in a.loadRecipe(d.sessionId)!, false);
    // the profile home links the shared thread store: both threads are listed from ~/.codex/sessions
    assert.ok(lstatSync(join(beaHome, 'sessions')).isSymbolicLink());
    await until(() => a.live.get(b.sessionId)?.status === 'idle' && a.live.get(d.sessionId)?.status === 'idle');
    const list = a.list({});
    assert.equal(list.find(s => s.sessionId === b.sessionId).profile, bea);
    assert.equal(list.find(s => s.sessionId === d.sessionId).profile, 'default');
    assert.equal(list.find(s => s.sessionId === b.sessionId).codex.loaded, true);
    // send, rename and interrupt go to the thread's profile server
    await a.send(a.get(b.sessionId)!, { text: 'HANG on bea' });
    await until(() => !!a.live.get(b.sessionId)?.turnId && a.live.get(b.sessionId)?.status === 'active');
    await a.interrupt(a.get(b.sessionId)!);
    await until(() => a.live.get(b.sessionId)?.status === 'idle');
    assert.ok(calls(beaHome).some(l => l.method === 'turn/interrupt' && l.params.threadId === b.sessionId));
    await a.rename(a.get(b.sessionId)!, 'Renamed on bea');
    assert.ok(calls(beaHome).some(l => l.method === 'thread/name/set' && l.params.name === 'Renamed on bea'));
    assert.ok(!calls(codexHome).some(l => l.method === 'turn/interrupt' || l.params?.name === 'Renamed on bea'));
    // status per profile
    const st = await a.status({ profile: bea });
    assert.equal(st.profile, bea);
    assert.equal(st.appServer.running, true);
    assert.equal(st.appServer.pid, bs.pid);
    assert.equal(st.ownedThreads, 1);
    assert.deepEqual(st.profileServers.map((x: any) => x.profile).sort(), ['bea', 'default']);
    assert.equal((await a.status()).appServer.pid, a.server!.pid);
  } finally { a.stop(); }
});

test('an unknown profile is refused before anything starts; "default" is not stored', async () => {
  const { a } = mkAdapter();
  try {
    await assert.rejects(a.create({ recipe: { tool: 'codex', cwd, profile: 'nobody' } }), /profile nobody does not exist/);
    await assert.rejects(a.create({ recipe: { tool: 'codex', cwd, profile: '../x' } }), /recipe.profile: a profile id/);
    assert.equal(a.serverOf('nobody'), null);
    const d = await a.create({ recipe: { tool: 'codex', cwd, profile: 'default' } });
    assert.equal('profile' in a.loadRecipe(d.sessionId)!, false);
    assert.equal(a.serverOf(bea), null, 'no app-server for a profile nobody used');
  } finally { a.stop(); }
});

test('approvals with the same request id on two profiles are answered through the server that asked', async () => {
  const { a, queue } = mkAdapter();
  try {
    const d = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only' }, prompt: 'APPROVAL default' });
    const b = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', profile: bea }, prompt: 'APPROVAL bea' });
    await until(() => queue.list().length === 2);
    const qb = queue.list().find(q => q.sessionId === b.sessionId)!;
    const qd = queue.list().find(q => q.sessionId === d.sessionId)!;
    assert.notEqual(qb.id, qd.id);
    await a.answer(qb.id, 'deny');
    await until(() => calls(beaHome).some(l => l.method === 'approval-response'));
    assert.equal(calls(beaHome).find(l => l.method === 'approval-response').result.decision, 'decline');
    assert.ok(!calls(codexHome).some(l => l.method === 'approval-response'), 'the default server still waits for its own answer');
    assert.ok(a.isCodexRequest(qd.id));
    await a.answer(qd.id, 'allow');
    await until(() => calls(codexHome).some(l => l.method === 'approval-response'));
    assert.equal(calls(codexHome).find(l => l.method === 'approval-response').result.decision, 'accept');
    // both answered turns end first: a message sent while one is still active would steer it, and on a slow machine
    // that turn can end in between ("no matching active turn")
    await until(() => a.live.get(b.sessionId)?.status === 'idle' && a.live.get(d.sessionId)?.status === 'idle');
    // the profile's server stops: only its approvals and threads are dropped
    await a.send(a.get(b.sessionId)!, { text: 'APPROVAL again' });
    await a.send(a.get(d.sessionId)!, { text: 'APPROVAL again' });
    await until(() => queue.list().length === 2);
    a.serverOf(bea)!.stop();
    await until(() => queue.list().length === 1);
    assert.equal(queue.list()[0].sessionId, d.sessionId);
    assert.equal(a.live.get(b.sessionId)?.status, 'notLoaded');
    assert.notEqual(a.live.get(d.sessionId)?.status, 'notLoaded');
  } finally { a.stop(); }
});

test('after an agent restart a profile thread is resumed and sent on its profile server (recipe)', async () => {
  const first = mkAdapter().a;
  let next: InstanceType<typeof CodexAdapter> | undefined;
  try {
    const b = await first.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', profile: bea }, prompt: 'first on bea' });
    await until(() => first.live.get(b.sessionId)?.status === 'idle');
    first.stop();
    next = mkAdapter().a;
    assert.equal(next.serverOf(bea), null);
    const beforeB = calls(beaHome).length, beforeD = calls(codexHome).length;
    await next.send(next.get(b.sessionId)!, { text: 'after the agent restart' });
    const addedB = calls(beaHome).slice(beforeB), addedD = calls(codexHome).slice(beforeD);
    assert.ok(addedB.some(l => l.method === 'thread/resume' && l.params.threadId === b.sessionId));
    assert.ok(addedB.some(l => l.method === 'turn/start' && l.params.threadId === b.sessionId));
    assert.equal(addedD.length, 0, 'nothing went to the default profile server');
    assert.equal(next.server, null, 'the default app-server was not even started');
    // restart and close use the profile server too
    await until(() => next!.live.get(b.sessionId)?.status === 'idle');
    await next.restart(next.get(b.sessionId)!);
    assert.ok(calls(beaHome).slice(beforeB).some(l => l.method === 'thread/unsubscribe' || l.method === 'thread/resume'));
    // clear: the successor thread runs on the same profile
    const cleared: any = await next.clear(next.get(b.sessionId)!);
    assert.equal(next.loadRecipe(cleared.newSessionId)!.profile, bea);
    assert.ok(calls(beaHome).some(l => l.method === 'thread/start' && calls(beaHome).length > beforeB));
  } finally { first.stop(); next?.stop(); }
});

test('restart with changes.profile moves a thread to another profile (same conversation)', async () => {
  const { a } = mkAdapter();
  try {
    const d = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only' }, prompt: 'on default' });
    await until(() => a.live.get(d.sessionId)?.status === 'idle');
    await assert.rejects(a.restart(a.get(d.sessionId)!, { changes: { profile: 'nobody' } }), /does not exist/);
    const res: any = await a.restart(a.get(d.sessionId)!, { changes: { profile: bea } });
    assert.equal(res.profile, bea);
    assert.equal(res.profileChanged, true);
    assert.equal(a.loadRecipe(d.sessionId)!.profile, bea);
    assert.ok(calls(codexHome).some(l => l.method === 'thread/unsubscribe' && l.params.threadId === d.sessionId));
    assert.ok(calls(beaHome).some(l => l.method === 'thread/resume' && l.params.threadId === d.sessionId));
    const before = calls(beaHome).length;
    await a.send(a.get(d.sessionId)!, { text: 'now on bea' });
    assert.ok(calls(beaHome).slice(before).some(l => l.method === 'turn/start' && l.params.threadId === d.sessionId));
    assert.equal(a.get(d.sessionId).profile, bea);
    // and back: the default profile is not stored
    await until(() => a.live.get(d.sessionId)?.status === 'idle');
    await a.restart(a.get(d.sessionId)!, { changes: { profile: 'default' } });
    assert.equal('profile' in a.loadRecipe(d.sessionId)!, false);
  } finally { a.stop(); }
});

test('limits, readings and usage per profile', async () => {
  const stateDir = join(root, 'state-limits');
  const { a } = mkAdapter({ stateDir });
  try {
    const lb = await a.limits({ profile: bea });
    assert.equal(lb.profile, bea);
    assert.equal(lb.live!.reading.primary!.usedPercent, 42);
    assert.ok(a.serverOf(bea)?.running);
    assert.equal(a.server, null, 'a profile read does not start the default server');
    assert.ok(calls(beaHome).length >= 0);
    // a rollout of a bea thread (recipe) written today, and one of another client (no recipe)
    const now = new Date();
    const dir = join(codexHome, 'sessions', String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), String(now.getUTCDate()).padStart(2, '0'));
    mkdirSync(dir, { recursive: true });
    const roll = (id: string, pct: number) => {
      const ts = new Date().toISOString();
      writeFileSync(join(dir, `rollout-x-${id}.jsonl`), [
        { timestamp: ts, type: 'session_meta', payload: { id, cwd, originator: 'codex_cli_rs', cli_version: '0.166.0-test', source: 'cli' } },
        { timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0, total_tokens: 110 }, last_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0, total_tokens: 110 }, model_context_window: 200000 }, rate_limits: { limit_id: 'codex', primary: { used_percent: pct, window_minutes: 10080, resets_at: 1893456000 }, secondary: null, plan_type: 'plus' } } },
      ].map(x => JSON.stringify(x)).join('\n') + '\n');
    };
    const beaThread = '0e0e0e0e-0000-4000-8000-00000000b0b0', otherThread = '0e0e0e0e-0000-4000-8000-0000000000aa';
    roll(beaThread, 77); roll(otherThread, 11);
    mkdirSync(join(stateDir, 'codex', 'threads'), { recursive: true });
    writeFileSync(join(stateDir, 'codex', 'threads', `${beaThread}.json`), JSON.stringify({ tool: 'codex', sessionId: beaThread, cwd, name: null, model: null, effort: null, approvalPolicy: 'on-request', sandbox: 'read-only', createdAt: new Date().toISOString(), profile: bea }));
    // rollout fallback per profile
    assert.equal(a.rolloutLimit(bea)!.threadId, beaThread);
    assert.equal(a.rolloutLimit()!.threadId, otherThread);
    // readings: the profile's own; without a profile the default's untagged plus bea's tagged with its account key
    const rb = a.limitReadings(8, bea);
    assert.ok(rb.length >= 2 && rb.every(r => r.profile === bea));
    const beaRoll = rb.find(r => r.source.kind === 'codex-rollout')!;
    assert.equal(beaRoll.source.sessionId, beaThread);
    assert.equal(beaRoll.usedPct, 77);
    assert.equal(beaRoll.account, lb.live!.accountKey, 'a profile rollout reading carries the profile account');
    const all = a.limitReadings();
    const dflt = all.filter(r => !r.profile);
    assert.deepEqual(dflt.map(r => [r.source.kind, r.source.sessionId]), [['codex-rollout', otherThread]]);
    assert.ok(all.some(r => r.profile === bea && r.source.kind === 'codex-appserver'));
    assert.ok(!all.some(r => !r.profile && r.source.sessionId === beaThread), 'a bea rollout never counts for the default account');
    // probe per profile
    const probe = await a.limitProbe({ profile: bea });
    assert.equal(probe.error, null);
    assert.ok(probe.readings.length && probe.readings.every(r => r.source.kind === 'codex-appserver'));
    // usage filter by the thread's recipe profile
    const ub = a.usageReport(7, bea);
    assert.equal(ub.profile, bea);
    assert.deepEqual(ub.threads.map((t: any) => t.sessionId), [beaThread]);
    const ud = a.usageReport(7, 'default');
    assert.ok(!ud.threads.some((t: any) => t.sessionId === beaThread) && ud.threads.some((t: any) => t.sessionId === otherThread));
    const uall = a.usageReport(7);
    assert.ok(uall.threads.some((t: any) => t.sessionId === beaThread && t.profile === bea));
    assert.equal(uall.profile, undefined);
  } finally { a.stop(); }
});

test('a profile app-server stops when idle and starts again on demand', async () => {
  const { a, logs } = mkAdapter({ idleStopMin: 0.01, stateDir: join(root, 'state-idle') });
  try {
    const b = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', profile: bea }, prompt: 'short' });
    await until(() => a.live.get(b.sessionId)?.status === 'idle');
    await until(() => a.serverOf(bea)?.running === false, 4000);
    assert.ok(logs.some(l => /stopping the idle app-server of profile bea/.test(l)));
    assert.equal(a.live.get(b.sessionId)?.status, 'notLoaded');
    const before = calls(beaHome).length;
    await a.send(a.get(b.sessionId)!, { text: 'again' });
    assert.ok(calls(beaHome).slice(before).some(l => l.method === 'thread/resume' && l.params.threadId === b.sessionId));
  } finally { a.stop(); }
});

test('persistent mode: a profile gets its own runtime socket and env; idle, its runtime is shut down', async () => {
  // a short state dir: a unix socket path must stay under 104 bytes on macOS
  const stateDir = mkdtempSync(join(tmpdir(), 'lhp-'));
  const { a, logs } = mkAdapter({ appServer: 'persistent', idleStopMin: 0.02, stateDir });
  let runtimePid: number | null = null;
  try {
    const b = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', profile: bea }, prompt: 'persistent bea' });
    const srv: any = a.serverOf(bea);
    runtimePid = srv.runtimePid;
    assert.equal(srv.persistentOpts.socketPath, join(stateDir, 'codex', `runtime-${bea}.sock`));
    assert.deepEqual(srv.persistentOpts.env, { CODEX_HOME: beaHome, CODEX_SQLITE_HOME: codexHome });
    assert.ok(existsSync(join(stateDir, 'codex', `runtime-${bea}.sock`)));
    assert.ok(!existsSync(join(stateDir, 'codex', 'runtime.sock')), 'the default runtime was not started');
    assert.ok(calls(beaHome).some(l => l.method === 'thread/start'));
    await until(() => a.live.get(b.sessionId)?.status === 'idle');
    // idle: the profile runtime is shut down (not just disconnected) and nothing reconnects to it
    await until(() => logs.some(l => /stopping the idle Codex runtime of profile bea/.test(l)), 6000);
    await until(() => { try { process.kill(runtimePid!, 0); return false; } catch { return true; } }, 6000);
    assert.equal(a.live.get(b.sessionId)?.status, 'notLoaded');
    await sleep(400);
    assert.ok(!logs.some(l => /reconnect/.test(l)), 'an idle stop is not a lost connection');
    // used again: a new runtime for the profile, the thread resumed there
    await a.send(a.get(b.sessionId)!, { text: 'back' });
    const again: any = a.serverOf(bea);
    assert.ok(again.running);
    assert.notEqual(again.runtimePid, runtimePid);
    runtimePid = again.runtimePid;
    assert.ok(calls(beaHome).some(l => l.method === 'thread/resume' && l.params.threadId === b.sessionId));
  } finally {
    a.stop();
    if (runtimePid) { try { process.kill(runtimePid, 'SIGTERM'); } catch { /* gone */ } }
    await sleep(100);
  }
});
