import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { CodexRuntime, PersistentAppServer } from '../codex/runtime.mjs';
import { CodexAdapter, codexConfig } from '../codex/adapter.mjs';
import { PermissionQueue } from '../permissions.mjs';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000) { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw Error('condition timed out'); await sleep(10); } }
async function fixture(listen = true) {
  const root = mkdtempSync(join(tmpdir(), 'lh-runtime-'));
  const home = join(root, 'home'), state = join(root, 'state'), cwd = join(root, 'project'), bin = join(root, 'codex');
  mkdirSync(home); mkdirSync(cwd);
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${join(dirname(fileURLToPath(import.meta.url)), 'fake-codex.mjs')}" "$@"\n`); chmodSync(bin, 0o755);
  const socketPath = join(state, 'codex', 'runtime.sock');
  const runtime = new CodexRuntime({ socketPath, provider: { bin, args: ['app-server'], env: { CODEX_HOME: home, FAKE_CODEX_LOG: join(root, 'calls.jsonl') }, clientVersion: 'fixture' } });
  if (listen) await runtime.listen();
  const adapters: CodexAdapter[] = [];
  const entry = fileURLToPath(new URL('../agent.mjs', import.meta.url));
  const adapter = (o: { detached?: boolean } = {}) => {
    const events: { type: string; data: any }[] = [], states: any[] = [];
    const queue = new PermissionQueue((type: string, data: any) => events.push({ type, data }));
    const a = new CodexAdapter(codexConfig({ home, path: bin, appServer: 'persistent' }), { stateDir: state, queue, broadcast: (m, p) => { if (m === 'session.state') states.push(p); }, log: () => {}, machine: 'fixture', agentVersion: 'fixture', ...(o.detached ? { runtimeEntry: entry } : {}) });
    adapters.push(a); return { a, queue, events, states };
  };
  const calls = () => existsSync(join(root, 'calls.jsonl')) ? readFileSync(join(root, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  return { root, home, state, bin, socketPath, runtime, adapter, calls, cwd, close: async () => { for (const a of adapters) a.stop(); await runtime.close(); await sleep(40); rmSync(root, { recursive: true, force: true }); } };
}

test('independent runtime retains active turn, PID and writer when the agent disconnects', async () => {
  const f = await fixture();
  try {
    const { a } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd, sandbox: 'read-only', approvalPolicy: 'on-request' }, prompt: 'HANG durable turn' });
    const id = created.sessionId; await until(() => a.live.get(id)?.status === 'active');
    const turn = a.live.get(id)?.turnId, pid = a.server!.pid;
    a.stop(); await sleep(30);
    assert.equal(f.runtime.provider.pid, pid); assert.equal(f.runtime.provider.running, true);
    const { a: next } = f.adapter(); await next.reconnect();
    assert.equal(next.live.get(id)?.status, 'active'); assert.equal(next.live.get(id)?.turnId, turn);
    assert.equal(next.server!.pid, pid);
    const reply = await next.send(next.get(id), { text: 'Supplement to the same turn', force: true });
    assert.equal(reply.steered, true);
    assert.equal(f.calls().filter(x => x.method === 'turn/start').length, 1);
    assert.equal(f.calls().filter(x => x.method === 'thread/resume').length, 0);
    await next.server!.request('turn/interrupt', { threadId: id, turnId: turn });
    await until(() => next.live.get(id)?.status === 'idle');
  } finally { await f.close(); }
});

test('pending approval survives disconnect with the same card id and no manufactured answer', async () => {
  const f = await fixture();
  try {
    const { a, queue } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd, sandbox: 'read-only', approvalPolicy: 'on-request' }, prompt: 'APPROVAL durable question' });
    await until(() => queue.list().length === 1);
    const qid = queue.list()[0].id, pid = a.server!.pid;
    a.stop(); await sleep(30);
    const { a: next, queue: nextQueue } = f.adapter(); await next.reconnect();
    assert.equal(nextQueue.list().length, 1); assert.equal(nextQueue.list()[0].id, qid);
    assert.equal(next.server!.pid, pid);
    await assert.rejects(next.send(next.get(created.sessionId), { text: 'must not answer the question', force: true }), /waiting for the user/);
    assert.equal(f.calls().filter(x => x.method === 'approval-response').length, 0);
    await next.answer(qid, 'deny');
    await until(() => next.live.get(created.sessionId)?.status === 'idle');
    assert.equal(nextQueue.list().length, 0);
    assert.equal(f.calls().filter(x => x.method === 'approval-response').length, 1);
  } finally { await f.close(); }
});

test('a second agent cannot replace the active connection or start another provider', async () => {
  const f = await fixture();
  try {
    const first = f.adapter().a; await first.reconnect(); const pid = first.server!.pid;
    const second = f.adapter().a; await assert.rejects(second.reconnect(), /Another Longhall agent/);
    assert.equal(f.runtime.provider.pid, pid); assert.ok(await first.models());
  } finally { await f.close(); }
});

test('a lost steer ACK remains uncertain and is never replayed during reconnect', async () => {
  const f = await fixture();
  try {
    const a = f.adapter().a; const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'HANG lost ack' });
    await until(() => a.live.get(created.sessionId)?.status === 'active');
    const original = f.runtime.provider.request.bind(f.runtime.provider);
    let accepted = false, release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    f.runtime.provider.request = async (method: string, params: any, timeout?: number): Promise<any> => {
      const result = await original(method, params, timeout);
      if (method === 'turn/steer') { accepted = true; await gate; }
      return result;
    };
    const result = a.send(a.get(created.sessionId), { text: 'delivered once', force: true });
    const rejected = assert.rejects(result, /uncertain|closed/);
    await until(() => accepted); a.stop(); await rejected; release(); await sleep(30);
    const next = f.adapter().a; await next.reconnect();
    assert.equal(next.live.get(created.sessionId)?.status, 'active');
    assert.equal(f.calls().filter(x => x.method === 'turn/steer').length, 1);
    assert.ok(next.server instanceof PersistentAppServer);
  } finally { await f.close(); }
});

for (const prompt of ['HANG process survival', 'APPROVAL process survival']) test(`a detached runtime survives SIGKILL of its agent process: ${prompt}`, async () => {
  const f = await fixture(false);
  let child: ChildProcess | undefined, runtimePid: number | undefined;
  const helper = join(f.root, 'client.mjs');
  writeFileSync(helper, `
    import { CodexAdapter, codexConfig } from ${JSON.stringify(new URL('../codex/adapter.mjs', import.meta.url).href)};
    import { PermissionQueue } from ${JSON.stringify(new URL('../permissions.mjs', import.meta.url).href)};
    const cfg = JSON.parse(process.argv[2]);
    const queue = new PermissionQueue(() => {});
    const a = new CodexAdapter(codexConfig(cfg), { stateDir: cfg.state, queue, broadcast: () => {}, log: () => {}, machine: 'fixture', agentVersion: 'fixture', runtimeEntry: cfg.entry });
    const created = await a.create({ recipe: { cwd: cfg.cwd }, prompt: cfg.prompt });
    const deadline = Date.now() + 4000;
    while (cfg.prompt.startsWith('APPROVAL') ? !queue.list().length : a.live.get(created.sessionId)?.status !== 'active') {
      if (Date.now() > deadline) throw Error('fixture did not start');
      await new Promise(r => setTimeout(r, 10));
    }
    process.send({ id: created.sessionId, providerPid: a.server.pid, runtimePid: a.server.runtimePid, turn: a.live.get(created.sessionId).turnId, questionId: queue.list()[0]?.id });
  `);
  try {
    child = spawn(process.execPath, [helper, JSON.stringify({ home: f.home, path: f.bin, appServer: 'persistent', state: f.state, cwd: f.cwd, prompt, entry: fileURLToPath(new URL('../agent.mjs', import.meta.url)) })], {
      detached: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, CODEX_HOME: f.home, FAKE_CODEX_LOG: join(f.root, 'calls.jsonl') },
    });
    let stderr = ''; child.stderr!.on('data', x => { stderr += x; });
    const info: any = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('disposable client timed out: ' + stderr)), 12000);
      child!.once('message', m => { clearTimeout(timeout); resolve(m); });
      child!.once('exit', code => { clearTimeout(timeout); reject(Error(`disposable client exited ${code}: ${stderr}`)); });
    });
    runtimePid = info.runtimePid;
    assert.ok(runtimePid && runtimePid !== child.pid);
    const exited = once(child, 'exit'); process.kill(-child.pid!, 'SIGKILL'); await exited;
    await sleep(40);
    process.kill(runtimePid!, 0); process.kill(info.providerPid, 0);
    const { a, queue } = f.adapter(); await a.reconnect();
    assert.equal(a.server!.pid, info.providerPid);
    assert.equal(a.live.get(info.id)?.turnId, info.turn);
    if (info.questionId) {
      assert.equal(queue.list()[0]?.id, info.questionId);
      assert.equal(f.calls().filter(x => x.method === 'approval-response').length, 0);
      await a.answer(info.questionId, 'deny');
    } else {
      assert.equal((await a.send(a.get(info.id), { text: 'continue original turn', force: true })).steered, true);
      await a.server!.request('turn/interrupt', { threadId: info.id, turnId: info.turn });
    }
    await until(() => a.live.get(info.id)?.status === 'idle');
    assert.equal(f.calls().filter(x => x.method === 'approval-response').length, info.questionId ? 1 : 0);
    assert.equal(f.calls().filter(x => x.method === 'turn/start').length, 1);
    assert.equal(f.calls().filter(x => x.method === 'thread/resume').length, 0);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (runtimePid) { try { process.kill(runtimePid, 'SIGTERM'); } catch {} await until(() => !existsSync(f.socketPath)); }
    await f.close();
  }
});

test('a pending file approval restores its full change preview after reconnect', async () => {
  const f = await fixture();
  try {
    const { a, queue } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'HANG file preview' });
    await until(() => a.live.get(created.sessionId)?.status === 'active');
    const changes = [{ path: 'example.txt', diff: '+synthetic text', kind: 'add' }];
    f.runtime.provider.emit('notification', 'item/started', { threadId: created.sessionId, item: { id: 'patch-preview', type: 'fileChange', changes } });
    f.runtime.provider.emit('request', 'file-preview', 'item/fileChange/requestApproval', { threadId: created.sessionId, itemId: 'patch-preview', reason: 'Review this patch' });
    await until(() => queue.list().length === 1);
    const id = queue.list()[0].id;
    assert.deepEqual(queue.list()[0].toolInput.changes, changes);
    // Other threads can outlive the adapter's bounded recent-item cache.
    for (let i = 0; i < 201; i++) f.runtime.provider.emit('notification', 'item/started', { threadId: 'other-thread', item: { id: `other-${i}`, type: 'commandExecution' } });
    a.stop(); await sleep(30);
    const next = f.adapter(); await next.a.reconnect();
    assert.equal(next.queue.list()[0].id, id);
    assert.deepEqual(next.queue.list()[0].toolInput.changes, changes);
    assert.equal(f.calls().filter(x => x.method === 'approval-response').length, 0);
  } finally { await f.close(); }
});

test('snapshot preserves event order when completion follows the last active status', async () => {
  const f = await fixture();
  try {
    const { a } = f.adapter();
    const active = new Promise<void>(resolve => {
      const onEvent = (method: string, p: any) => {
        if (method === 'thread/status/changed' && p.status?.type === 'active') { f.runtime.provider.off('notification', onEvent); resolve(); }
      };
      f.runtime.provider.on('notification', onEvent);
    });
    const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'HANG ordering' });
    await active;
    await until(() => a.live.get(created.sessionId)?.status === 'active');
    f.runtime.provider.emit('notification', 'turn/completed', { threadId: created.sessionId, turn: { id: a.live.get(created.sessionId)?.turnId, status: 'completed' } });
    await until(() => a.live.get(created.sessionId)?.status === 'idle');
    a.stop(); await sleep(30);
    const next = f.adapter().a; await next.reconnect();
    assert.equal(next.live.get(created.sessionId)?.status, 'idle');
    assert.equal(next.live.get(created.sessionId)?.turnId, null);
  } finally { await f.close(); }
});

test('provider replacement invalidates old approvals and starts a new generation', async () => {
  const f = await fixture();
  try {
    const { a, queue } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'APPROVAL before crash' });
    await until(() => queue.list().length === 1);
    const oldId = queue.list()[0].id, generation = (a.server as PersistentAppServer).generation;
    f.runtime.provider.stop();
    await until(() => queue.list().length === 0);
    assert.equal(a.live.get(created.sessionId)?.status, 'notLoaded');
    await a.reconnect();
    assert.notEqual((a.server as PersistentAppServer).generation, generation);
    await assert.rejects(a.answer(oldId, 'allow'), /no pending Codex approval/);
    assert.equal(f.calls().filter(x => x.method === 'approval-response').length, 0);
  } finally { await f.close(); }
});

test('an event arriving with the attach snapshot is applied after that snapshot', async () => {
  const f = await fixture();
  try {
    const { a } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'HANG snapshot race' });
    await until(() => a.live.get(created.sessionId)?.status === 'active');
    const turnId = a.live.get(created.sessionId)?.turnId;
    a.stop(); await sleep(30);
    const runtime = f.runtime as any;
    const send = runtime.send.bind(runtime);
    runtime.send = (s: any, value: any) => {
      if (value.result?.notifications) {
        // One socket write makes the client parse the reply and event in the
        // same callback, before a Promise continuation can restore the snapshot.
        s.write(JSON.stringify(value) + '\n' + JSON.stringify({ kind: 'notification', method: 'turn/completed', params: { threadId: created.sessionId, turn: { id: turnId, status: 'completed' } } }) + '\n');
      } else send(s, value);
    };
    const next = f.adapter().a; await next.reconnect();
    assert.equal(next.live.get(created.sessionId)?.status, 'idle');
  } finally { await f.close(); }
});


const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a socket left by a dead runtime is replaced automatically; a live runtime is never replaced', async () => {
  const f = await fixture(false);
  const pids: number[] = [];
  try {
    const { a } = f.adapter({ detached: true });
    await a.reconnect();
    const first = (a.server as PersistentAppServer).runtimePid!; pids.push(first);
    assert.ok(existsSync(f.socketPath + '.pid'));
    // the runtime dies without cleanup (crash, kill -9, reboot): its socket file stays behind
    process.kill(first, 'SIGKILL'); await until(() => !alive(first));
    assert.ok(existsSync(f.socketPath));
    // the connected agent notices the loss and starts a fresh runtime by itself, without any request
    await until(() => !!a.server?.running && (a.server as PersistentAppServer).runtimePid !== first, 15000);
    const second = (a.server as PersistentAppServer).runtimePid!; pids.push(second);
    assert.ok(await a.models());
    a.stop(); await sleep(30);
    // a live runtime whose socket vanished is not duplicated (that would mean a second provider and writer)
    rmSync(f.socketPath);
    const { a: next } = f.adapter({ detached: true });
    await assert.rejects(next.reconnect(), /left running/);
    next.stop();
    assert.ok(alive(second));
    assert.equal(JSON.parse(readFileSync(f.socketPath + '.pid', 'utf8')).pid, second);
  } finally {
    for (const pid of pids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
    await until(() => pids.every(p => !alive(p))).catch(() => {});
    await f.close();
  }
});

test('the agent reconnects by itself after a lost runtime connection; an open question keeps its card', async () => {
  const f = await fixture();
  try {
    const { a, queue, events } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'APPROVAL reconnect' });
    await until(() => queue.list().length === 1);
    const qid = queue.list()[0].id;
    (f.runtime as any).owner.destroy();
    await until(() => !a.server!.running);
    await until(() => !!a.server!.running, 5000);
    assert.equal(queue.list().length, 1); assert.equal(queue.list()[0].id, qid);
    assert.equal(events.filter(e => e.type === 'resolved').length, 0, 'the card is neither withdrawn nor answered');
    assert.equal(events.filter(e => e.type === 'request').length, 1, 'no second card');
    assert.equal(a.live.get(created.sessionId)?.flags.includes('waitingOnApproval'), true);
    await a.answer(qid, 'deny');
    await until(() => a.live.get(created.sessionId)?.status === 'idle');
    assert.equal(f.calls().filter(x => x.method === 'approval-response').length, 1);
  } finally { await f.close(); }
});

test('a new agent keeps retrying while the previous agent still holds the runtime', async () => {
  const f = await fixture();
  try {
    const { a: old } = f.adapter();
    const created = await old.create({ recipe: { cwd: f.cwd }, prompt: 'APPROVAL handover' });
    await until(() => old.live.get(created.sessionId)?.flags.includes('waitingOnApproval') === true);
    const { a: next, queue } = f.adapter();
    await assert.rejects(next.reconnect(), /Another Longhall agent/);
    old.stop();
    await until(() => queue.list().length === 1, 5000);
    assert.equal(next.live.get(created.sessionId)?.flags.includes('waitingOnApproval'), true);
  } finally { await f.close(); }
});

test('a thread closed in Longhall is not taken as loaded after a reconnect', async () => {
  const f = await fixture();
  try {
    const { a } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'first' });
    await until(() => a.live.get(created.sessionId)?.status === 'idle' && f.calls().some(x => x.method === 'turn/start'));
    await sleep(100);
    await a.kill(a.get(created.sessionId));
    a.stop(); await sleep(30);
    const { a: next } = f.adapter(); await next.reconnect();
    assert.equal(next.live.has(created.sessionId), false);
    const sent = await next.send(next.get(created.sessionId), { text: 'after close' });
    assert.ok(sent.turnId);
    assert.equal(f.calls().filter(x => x.method === 'thread/resume').length, 1);
  } finally { await f.close(); }
});

test('a resumed idle thread is not resumed again after a reconnect', async () => {
  const f = await fixture();
  try {
    const { a } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'first' });
    await until(() => a.live.get(created.sessionId)?.status === 'idle'); await sleep(100);
    f.runtime.provider.stop();
    await until(() => a.live.get(created.sessionId)?.status === 'notLoaded');
    await a.restart(a.get(created.sessionId));
    assert.equal(f.calls().filter(x => x.method === 'thread/resume').length, 1);
    a.stop(); await sleep(30);
    const { a: next } = f.adapter(); await next.reconnect();
    assert.equal(next.live.get(created.sessionId)?.status, 'idle');
    await next.send(next.get(created.sessionId), { text: 'no second resume' });
    assert.equal(f.calls().filter(x => x.method === 'thread/resume').length, 1);
  } finally { await f.close(); }
});

test('reattaching does not copy the runtime snapshot into the thread log again', async () => {
  const f = await fixture();
  try {
    const { a } = f.adapter();
    const created = await a.create({ recipe: { cwd: f.cwd }, prompt: 'HANG log' });
    await until(() => a.live.get(created.sessionId)?.status === 'active');
    const lines = (t: string) => t.trim().split('\n').filter(l => !l.startsWith('['));
    const before = lines(a.logText(a.get(created.sessionId)));
    a.stop(); await sleep(30);
    const { a: next, states } = f.adapter(); await next.reconnect();
    const after = lines(next.logText(next.get(created.sessionId)));
    assert.equal(after.length, before.length + 1, after.join('\n'));
    assert.match(after.at(-1)!, /reconnected to the Codex runtime: the turn is still running/);
    assert.ok(states.some(s => s.sessionId === created.sessionId && s.state === 'working'), 'the panel learns the thread is working');
  } finally { await f.close(); }
});

test('a writer lock held by another client blocks only that thread: honest notSent, no turn, runtime keeps serving', async () => {
  const f = await fixture();
  try {
    const { a } = f.adapter();
    const locked = await a.create({ recipe: { cwd: f.cwd }, prompt: 'first' });
    await until(() => a.live.get(locked.sessionId)?.status === 'idle'); await sleep(100);
    // the provider restarts and Codex Desktop now owns the thread
    f.runtime.provider.opts.env = { ...f.runtime.provider.opts.env, FAKE_CODEX_ACTIVE_WRITER: locked.sessionId };
    f.runtime.provider.stop();
    await until(() => a.live.get(locked.sessionId)?.status === 'notLoaded');
    await a.reconnect();
    await assert.rejects(a.send(a.get(locked.sessionId), { text: 'must not start a turn' }), (e: any) => e.data?.notSent === true && e.data?.stage === 'thread/resume' && /active writer/.test(e.message));
    assert.equal(f.calls().filter(x => x.method === 'turn/start').length, 1);
    assert.equal(a.live.get(locked.sessionId)?.status ?? 'notLoaded', 'notLoaded');
    const other = await a.create({ recipe: { cwd: f.cwd }, prompt: 'other thread works' });
    assert.equal(other.promptSent, true);
    a.stop(); await sleep(30);
    const { a: next } = f.adapter(); await next.reconnect();
    assert.equal(next.live.has(locked.sessionId), false, 'a failed resume is not reported as loaded');
  } finally { await f.close(); }
});

test('a stalled Codex request does not block other threads, listing or the agent restart', async () => {
  const f = await fixture();
  try {
    const { a } = f.adapter();
    const stalled = await a.create({ recipe: { cwd: f.cwd } });
    const original = f.runtime.provider.request.bind(f.runtime.provider);
    f.runtime.provider.request = (method: string, params: any, timeout?: number): Promise<any> =>
      method === 'turn/start' && params.threadId === stalled.sessionId ? new Promise(() => {}) : original(method, params, timeout);
    const pending = a.send(a.get(stalled.sessionId), { text: 'never answered' });
    const outcome = pending.then(() => 'sent', (e: any) => e.message);
    const t0 = Date.now();
    const other = await a.create({ recipe: { cwd: f.cwd }, prompt: 'other thread' });
    assert.equal(other.promptSent, true);
    assert.ok(a.list().some((t: any) => t.sessionId === stalled.sessionId));
    assert.ok(await a.models());
    assert.ok(Date.now() - t0 < 2000);
    // the agent restarts while the request is still open: the outcome is uncertain and nothing is resent
    a.stop();
    assert.match(await outcome, /uncertain|closed/);
    const { a: next } = f.adapter(); await next.reconnect();
    assert.equal(f.calls().filter(x => x.method === 'turn/start' && x.params.threadId === stalled.sessionId).length, 0);
  } finally { await f.close(); }
});
