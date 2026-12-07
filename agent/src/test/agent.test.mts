// Agent on a real socket: hook.mjs -> permission queue -> answer from the CLI client; wait timeout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'longhall-agent-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [] }));

const { Agent } = await import('../server.mjs');
const { RpcClient } = await import('../cli.mjs');
const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'hook.mjs');

function runHook(event: string, payload: any, extra: string[] = []): Promise<{ code: number; out: string; ms: number }> {
  return new Promise(res => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [HOOK, event, ...extra], { env: { ...process.env } });
    let out = '';
    p.stdout.on('data', d => out += d);
    p.on('close', code => res({ code: code ?? -1, out, ms: Date.now() - t0 }));
    p.stdin.end(JSON.stringify(payload));
  });
}

const agent = new Agent();
await agent.listen();
const client = await new RpcClient().open();
const notes: any[] = [];
client.onNotification = (m, p) => notes.push([m, p]);
await client.call('ping');

const req = { session_id: 'sess-1', cwd: '/tmp', permission_mode: 'default', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'curl -sI https://example.com' }, permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'curl -sI https://example.com' }], behavior: 'allow', destination: 'localSettings' }] };

test('permission request: the hook waits, allow_always from the CLI comes back as the exact JSON', async () => {
  const hook = runHook('PermissionRequest', req, ['--wait', '20']);
  let list: any[] = [];
  for (let i = 0; i < 50 && !list.length; i++) { await new Promise(r => setTimeout(r, 50)); list = await client.call('permissions.list'); }
  assert.equal(list.length, 1);
  assert.equal(list[0].toolName, 'Bash');
  assert.ok(notes.some(([m, p]) => m === 'permission.request' && p.id === list[0].id));
  const sessions = agent.states.get('sess-1');
  assert.equal(sessions?.state, 'permission');
  await client.call('permissions.respond', { id: list[0].id, decision: 'allow_always' });
  const r = await hook;
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow', updatedPermissions: req.permission_suggestions } } });
  assert.ok(notes.some(([m, p]) => m === 'permission.resolved' && p.decision === 'allow_always' && p.by === 'cli'));
  assert.equal(agent.states.get('sess-1')?.state, 'working');
});

test('a hook killed while it waits: its request leaves the panel at once (0.18.30)', async () => {
  const p = spawn(process.execPath, [HOOK, 'PermissionRequest', '--wait', '30'], { env: { ...process.env }, stdio: ['pipe', 'ignore', 'ignore'] });
  p.stdin!.end(JSON.stringify({ ...req, session_id: 'sess-killed' }));
  const mine = async () => (await client.call('permissions.list')).filter((x: any) => x.sessionId === 'sess-killed');
  let list: any[] = [];
  for (let i = 0; i < 60 && !list.length; i++) { await new Promise(r => setTimeout(r, 50)); list = await mine(); }
  assert.equal(list.length, 1);
  p.kill('SIGKILL');
  for (let i = 0; i < 60 && list.length; i++) { await new Promise(r => setTimeout(r, 50)); list = await mine(); }
  assert.equal(list.length, 0);
});

test('no decision: after --wait the hook exits without output (the normal dialog)', async () => {
  const r = await runHook('PermissionRequest', req, ['--wait', '1']);
  assert.equal(r.code, 0);
  assert.equal(r.out, '');
  assert.ok(r.ms >= 900 && r.ms < 4000, `took ${r.ms} ms`);
  assert.equal((await client.call('permissions.list')).length, 0);
  assert.ok(notes.some(([m, p]) => m === 'permission.resolved' && p.decision === 'timeout'));
});

test('state events: UserPromptSubmit -> working, Stop -> idle, payload log', async () => {
  await runHook('UserPromptSubmit', { session_id: 'sess-2', cwd: '/tmp', permission_mode: 'default' });
  assert.equal(agent.states.get('sess-2')?.state, 'working');
  await runHook('Stop', { session_id: 'sess-2', effort: { level: 'low' } });
  assert.equal(agent.states.get('sess-2')?.state, 'idle');
  assert.equal(agent.states.get('sess-2')?.effort, 'low');
  const log = readFileSync(join(dir, 'hook-events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.ok(log.some(e => e.event === 'Stop' && e.payload.session_id === 'sess-2'));
});

test('unknown method and bad parameters', async () => {
  await assert.rejects(client.call('no.such'), /unknown method/);
  await assert.rejects(client.call('permissions.respond', { id: 'x', decision: 'yes' }), /decision/);
  client.close();
  setTimeout(() => process.exit(0), 50); // the agent keeps listening - end the test process
});
