import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PermissionQueue, expiredMatches, EXPIRED_KEEP_MS } from '../permissions.mjs';

const req = { event: 'PermissionRequest', sessionId: 's1', cwd: '/x', toolName: 'Bash', toolInput: { command: 'date' }, suggestions: null, permissionMode: 'default' };

test('queue: no decision -> null after the timeout and a timeout event', async () => {
  const ev: any[] = [];
  const q = new PermissionQueue((k, d) => ev.push([k, d]));
  const { id, result } = q.add(req, 50);
  assert.equal(q.list().length, 1);
  const t0 = Date.now();
  assert.equal(await result, null);
  assert.ok(Date.now() - t0 >= 45);
  assert.equal(q.list().length, 0);
  assert.deepEqual(ev.map(e => e[0]), ['request', 'resolved']);
  assert.deepEqual(ev[1][1], { id, decision: 'timeout', by: 'timeout', sessionId: 's1' });
});

test('queue: a decision before the timeout returns the hook output', async () => {
  const q = new PermissionQueue(() => {});
  const { id, result } = q.add(req, 5000);
  const out = q.respond(id, 'deny', { message: 'no' });
  assert.deepEqual(await result, out);
  assert.equal(out.hookSpecificOutput.decision.behavior, 'deny');
  assert.throws(() => q.respond(id, 'allow'), /no pending request/);
});

test('queue: dropping a request (the hook disconnected, the session moved on)', async () => {
  const ev: any[] = [];
  const q = new PermissionQueue((k, d) => ev.push(d));
  const a = q.add(req, 5000), b = q.add({ ...req, sessionId: 's2' }, 5000);
  q.cancelForSession('s1', 'stop');
  assert.equal(await a.result, null);
  assert.equal(q.list().length, 1);
  q.cancel(b.id, 'hook-closed');
  assert.equal(await b.result, null);
  assert.equal(ev.filter(e => e.decision === 'cancelled').length, 2);
});

test('queue: an expired request (timeout / killed hook) stays as "expired" until Stop, a new request or a decision', async () => {
  const q = new PermissionQueue(() => {});
  const a = q.add(req, 20);
  await a.result;
  assert.equal(q.expiredFor('s1')?.toolName, 'Bash');
  assert.equal(q.expiredFor('s1')?.by, 'timeout');
  q.cancelForSession('s1', 'stop');
  assert.equal(q.expiredFor('s1'), null);
  const b = q.add(req, 1000);
  q.cancel(b.id, 'hook-closed');
  assert.equal(q.expiredFor('s1')?.by, 'hook-closed');
  const c = q.add(req, 1000);
  assert.equal(q.expiredFor('s1'), null, 'a new request replaces the expired one');
  q.respond(c.id, 'deny');
});

test('0.16.9: a request resumed after an agent restart keeps its id and start; a bad or taken key gets a new id', () => {
  const ev: any[] = [];
  const q = new PermissionQueue((k, d) => ev.push([k, d]));
  const f = { event: 'PermissionRequest', sessionId: 's1', cwd: null, toolName: 'Bash', toolInput: { command: 'date' }, suggestions: null, permissionMode: null };
  const started = Date.now() - 60_000;
  const a = q.add(f, 5000, { id: '0123456789abcdef', createdAt: started });
  assert.equal(a.id, '0123456789abcdef');
  assert.equal(q.get(a.id)!.createdAt, new Date(started).toISOString());
  assert.equal(ev[0][1].id, '0123456789abcdef');
  assert.notEqual(q.add({ ...f, sessionId: 's2' }, 5000, { id: '0123456789abcdef' }).id, '0123456789abcdef', 'taken');
  assert.match(q.add({ ...f, sessionId: 's3' }, 5000, { id: '../x' }).id, /^[0-9a-f]{8}$/, 'bad key');
  const fut = q.add({ ...f, sessionId: 's4' }, 5000, { createdAt: Date.now() + 1e6 });
  assert.ok(Date.parse(q.get(fut.id)!.createdAt) <= Date.now() + 5, 'no start in the future');
  for (const r of q.list()) q.cancel(r.id, 'test');
});

test('0.16.10: expired requests are kept on disk - a new queue (agent restart) has them; a decision or a new request removes them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lh-expired-'));
  try {
    const file = join(dir, 'expired-requests.json');
    const ask = { ...req, toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which drafts should I send?', header: 'Drafts', multiSelect: true, options: [{ label: 'A', description: 'Draft A', preview: 'Hello A' }] }] }, raw: { secret: 1 } };
    const q = new PermissionQueue(() => {}, file);
    await q.add(ask as any, 20).result;
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].toolInput.questions[0].options[0].preview, 'Hello A');
    assert.equal(saved[0].raw, undefined, 'the raw hook input is not written');
    const q2 = new PermissionQueue(() => {}, file);
    assert.equal(q2.expiredFor('s1')?.toolInput.questions[0].options[0].description, 'Draft A');
    assert.equal(q2.expiredFor('s1')?.by, 'timeout');
    const b = q2.add(req, 1000);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).length, 0, 'a new request of the session removes it from the file');
    q2.respond(b.id, 'deny');
    // older than 48 h: dropped when read
    writeFileSync(file, JSON.stringify([{ ...saved[0], expiredAt: new Date(Date.now() - EXPIRED_KEEP_MS - 60_000).toISOString() }]));
    assert.equal(new PermissionQueue(() => {}, file).expiredFor('s1'), null);
    // an unreadable file: an empty queue
    writeFileSync(file, '{oops');
    assert.equal(new PermissionQueue(() => {}, file).expiredFor('s1'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('0.16.10: the expired request goes with the terminal dialog only when it is the one it asked', () => {
  const ask = { toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which drafts should I send?', options: [] }, { question: 'When?', options: [] }] } };
  assert.equal(expiredMatches(ask, { kind: 'question', question: 'Which drafts should I send?', text: '☐ Drafts' }), true);
  assert.equal(expiredMatches(ask, { kind: 'question', question: 'When?', text: '' }), true, 'the second question (another tab)');
  assert.equal(expiredMatches(ask, { kind: 'question', question: 'Which colour do you prefer?', text: '' }), false, 'another question');
  assert.equal(expiredMatches(ask, { kind: 'permission', question: 'Do you want to proceed?', text: 'Which drafts should I send?' }), false, 'another kind');
  assert.equal(expiredMatches(ask, null), false);
  const bash = { toolName: 'Bash', toolInput: { command: 'git commit -m "x"\nsecond line' } };
  assert.equal(expiredMatches(bash, { kind: 'permission', question: 'Do you want to proceed?', text: 'Bash command\n\n│ git commit -m "x"\n│ second line' }), true);
  assert.equal(expiredMatches(bash, { kind: 'permission', question: 'Do you want to proceed?', text: 'Bash command\n\n  npm test' }), false, 'another command');
  const edit = { toolName: 'Edit', toolInput: { file_path: '/repo/src/a.ts' } };
  assert.equal(expiredMatches(edit, { kind: 'permission', question: 'Do you want to make this edit to a.ts?', text: 'Edit file /repo/src/a.ts' }), true);
  assert.equal(expiredMatches({ toolName: 'ExitPlanMode', toolInput: { plan: 'x' } }, { kind: 'plan', question: 'Would you like to proceed?', text: '' }), true);
  assert.equal(expiredMatches({ toolName: 'mcp__x__y', toolInput: {} }, { kind: 'permission', question: 'Do you want to proceed?', text: 'x - y (MCP)' }), true);
});
