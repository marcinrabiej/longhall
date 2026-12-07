// Event log of Longhall's Codex threads (0.16.3): one-line summaries of app-server notifications, day headers, cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexEventLog, describeNotification, describeItem, oneLine } from '../codex/eventlog.mjs';

test('codex event log: notifications and items as one line each, the rest skipped', () => {
  assert.equal(describeNotification('turn/started', { turn: { id: 'abcdef123456' } }), '── turn started (abcdef12)');
  assert.equal(describeNotification('turn/completed', { turn: { status: 'failed', durationMs: 2500, error: { message: 'usage limit\nreached' } } }), '── turn failed · 2.5 s - usage limit reached');
  assert.equal(describeNotification('item/started', { item: { type: 'commandExecution', command: 'npm test', cwd: '/w' } }), '$ npm test   (in /w)');
  assert.equal(describeNotification('item/completed', { item: { type: 'commandExecution', exitCode: 1, durationMs: 40, status: 'failed' } }), '  exit 1 · 40 ms [failed]');
  assert.equal(describeItem('completed', { type: 'fileChange', changes: [{ path: 'a.ts', kind: { type: 'update' } }, { path: 'b.ts', kind: 'add' }], status: 'completed' }), 'files: update a.ts, add b.ts');
  assert.equal(describeItem('started', { type: 'mcpToolCall', server: 'longhall', tool: 'sessions' }), 'tool longhall.sessions');
  assert.equal(describeItem('completed', { type: 'agentMessage', text: 'Done.' }), 'answer: Done.');
  assert.equal(describeItem('started', { type: 'agentMessage', text: '' }), null);
  assert.equal(describeItem('completed', { type: 'reasoning' }), null);
  assert.equal(describeItem('started', { type: 'userMessage' }), null);
  assert.equal(describeNotification('error', { error: { message: 'stream disconnected' }, willRetry: true }), 'error (retrying): stream disconnected');
  assert.equal(describeNotification('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnApproval'] } }), 'waiting for approval in the panel');
  assert.equal(describeNotification('thread/status/changed', { status: { type: 'idle' } }), null);
  assert.equal(describeNotification('account/rateLimits/updated', {}), null);
  assert.equal(oneLine('x'.repeat(10), 5), 'xxxx…');
});

test('codex event log: lines with time, a header per day, tail with the day header, cap drops the oldest part', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-codex-log-'));
  let now = new Date('2026-11-05T21:00:00Z');
  const log = new CodexEventLog(dir, () => now);
  const id = '019a1ac7-0000-7000-8000-000000000001';
  log.add(id, 'first');
  log.add(id, 'second\nmore');
  now = new Date('2026-11-06T08:00:00Z');
  log.add(id, 'next day');
  assert.equal(log.tail(id), '[2026-11-05]\n21:00:00  first\n21:00:00  second\n          more\n[2026-11-06]\n08:00:00  next day');
  assert.equal(log.tail(id, 2), '[2026-11-06]\n08:00:00  next day');
  assert.equal(log.tail(id, 1), '[2026-11-06]\n08:00:00  next day');
  // a new instance (agent restart) continues the same day without a second header
  new CodexEventLog(dir, () => now).add(id, 'after restart');
  assert.equal(readFileSync(join(dir, `${id}.log`), 'utf8').match(/\[2026-11-06\]/g)!.length, 1);
  assert.equal(log.tail('missing-thread'), '');
  log.add('../escape', 'x');
  assert.equal(log.tail('../escape'), '');
  for (let i = 0; i < 4000; i++) log.add(id, `line ${i} ${'y'.repeat(150)}`);
  const size = statSync(join(dir, `${id}.log`)).size;
  assert.ok(size <= 512 << 10, `capped (${size})`);
  assert.match(log.tail(id, 1), /line 3999/);
  assert.match(readFileSync(join(dir, `${id}.log`), 'utf8'), /^\[older entries dropped\]/);
});
