// The hook script as a process: no agent, agent with a decision, agent without a decision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LineSplitter } from '../rpc.mjs';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'hook.mjs');

function runHook(sock: string, event: string, payload: any, extra: string[] = []): Promise<{ code: number; out: string; ms: number }> {
  return new Promise(res => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [HOOK, event, ...extra], { env: { ...process.env, LONGHALL_SOCK: sock } });
    let out = '';
    p.stdout.on('data', d => out += d);
    p.on('close', code => res({ code: code ?? -1, out, ms: Date.now() - t0 }));
    p.stdin.end(JSON.stringify(payload));
  });
}

function fakeAgent(sock: string, reply: (params: any) => any): Promise<() => void> {
  return new Promise(res => {
    const srv = createServer(s => {
      const sp = new LineSplitter();
      s.on('data', d => { for (const l of sp.push(d)) { const m = JSON.parse(l); Promise.resolve(reply(m.params)).then(r => s.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: r }) + '\n')); } });
    });
    srv.listen(sock, () => res(() => srv.close()));
  });
}

test('hook without an agent: exit 0, no output, fast', async () => {
  const sock = join(mkdtempSync(join(tmpdir(), 'yh-')), 'none.sock');
  const r = await runHook(sock, 'PermissionRequest', { session_id: 's', tool_name: 'Bash' });
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.ok(r.ms < 2000, `took ${r.ms} ms`);
});

test('hook with an agent decision: prints exactly the output JSON', async () => {
  const sock = join(mkdtempSync(join(tmpdir(), 'yh-')), 'a.sock');
  const output = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  let seen: any = null;
  const close = await fakeAgent(sock, p => { seen = p; return { output }; });
  const r = await runHook(sock, 'PermissionRequest', { session_id: 's', tool_name: 'Bash', tool_input: { command: 'date' } }, ['--wait', '10']);
  close();
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), output);
  assert.equal(seen.event, 'PermissionRequest');
  assert.equal(seen.waitSec, 10);
  assert.equal(seen.payload.tool_input.command, 'date');
});

test('hook without a decision (agent returns null): exit 0 without output', async () => {
  const sock = join(mkdtempSync(join(tmpdir(), 'yh-')), 'b.sock');
  const close = await fakeAgent(sock, () => ({ output: null }));
  const r = await runHook(sock, 'Stop', { session_id: 's' });
  close();
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
});

test('hook: its own timeout when the agent is silent', async () => {
  const sock = join(mkdtempSync(join(tmpdir(), 'yh-')), 'c.sock');
  const close = await fakeAgent(sock, () => new Promise(() => {}));
  const r = await runHook(sock, 'PermissionRequest', { session_id: 's' }, ['--wait', '1']);
  close();
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.ok(r.ms >= 5500 && r.ms < 9000, `took ${r.ms} ms`);
});

/** An agent that takes the request and then goes away without an answer (a restart), closing its connections. */
function vanishingAgent(sock: string): Promise<{ seen: Promise<any>; stop: () => Promise<void> }> {
  return new Promise(res => {
    const conns = new Set<any>();
    let got!: (p: any) => void;
    const seen = new Promise<any>(r => { got = r; });
    const srv = createServer(s => {
      conns.add(s);
      const sp = new LineSplitter();
      s.on('data', d => { for (const l of sp.push(d)) got(JSON.parse(l).params); });
    });
    srv.listen(sock, () => res({ seen, stop: () => new Promise(r => { for (const c of conns) c.destroy(); srv.close(() => r()); }) }));
  });
}

test('0.16.9: a blocking hook survives an agent restart - reconnects and sends the same request key and start', async () => {
  const sock = join(mkdtempSync(join(tmpdir(), 'yh-')), 'r.sock');
  const a = await vanishingAgent(sock);
  const output = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  const run = runHook(sock, 'PermissionRequest', { session_id: 's', tool_name: 'Bash', tool_input: { command: 'date' } }, ['--wait', '30']);
  const first = await a.seen;
  assert.match(first.requestKey, /^[0-9a-f]{16}$/);
  assert.equal(first.resumed, false);
  await a.stop(); // the old agent is gone
  await new Promise(r => setTimeout(r, 1500));
  let second: any = null;
  const close = await fakeAgent(sock, p => { second = p; return { output }; });
  const r = await run;
  close();
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), output, 'the answer of the new agent');
  assert.equal(second.requestKey, first.requestKey);
  assert.equal(second.startedAt, first.startedAt);
  assert.equal(second.resumed, true);
  assert.equal(second.payload.tool_input.command, 'date');
});

test('0.16.9: the reconnect gives up after its time - exit 0 without output; a non-blocking hook never retries', async () => {
  const sock = join(mkdtempSync(join(tmpdir(), 'yh-')), 'g.sock');
  const a = await vanishingAgent(sock);
  const t0 = Date.now();
  const run = new Promise<{ code: number; out: string }>(res => {
    const p = spawn(process.execPath, [HOOK, 'PermissionRequest', '--wait', '30'], { env: { ...process.env, LONGHALL_SOCK: sock, LONGHALL_HOOK_RECONNECT_MS: '1500' } });
    let out = ''; p.stdout.on('data', d => out += d);
    p.on('close', code => res({ code: code ?? -1, out }));
    p.stdin.end(JSON.stringify({ session_id: 's', tool_name: 'Bash' }));
  });
  await a.seen;
  await a.stop();
  const r = await run;
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.ok(Date.now() - t0 < 8000, `took ${Date.now() - t0} ms`);
  const b = await vanishingAgent(sock);
  const t1 = Date.now();
  const run2 = runHook(sock, 'Stop', { session_id: 's' });
  await b.seen;
  await b.stop();
  const r2 = await run2;
  assert.equal(r2.out, '');
  assert.ok(Date.now() - t1 < 2500, `a non-blocking hook ended at once (${Date.now() - t1} ms)`);
});
