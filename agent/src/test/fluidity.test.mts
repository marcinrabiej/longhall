// 0.16.14: session list cost - cached transcript tails, a linear screen parse, shared process list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tailInfo } from '../transcript.mjs';
import { parseScreen } from '../screen.mjs';
import { listProcesses } from '../proc.mjs';

const line = (o: any) => JSON.stringify(o) + '\n';

test('tailInfo: cached while the file is unchanged, read again after it grows or is rewritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lh-tail-'));
  const f = join(dir, 's.jsonl');
  writeFileSync(f, line({ type: 'assistant', timestamp: '2026-11-08T10:00:00.000Z', message: { model: 'claude-a' } }));
  assert.equal(tailInfo(f).model, 'claude-a');
  assert.equal(tailInfo(f), tailInfo(f), 'same object from the cache');
  appendFileSync(f, line({ type: 'assistant', timestamp: '2026-11-08T10:01:00.000Z', message: { model: 'claude-b' } }));
  assert.equal(tailInfo(f).model, 'claude-b');
  // same size, other content, other mtime
  writeFileSync(f, line({ type: 'assistant', timestamp: '2026-11-08T10:01:00.000Z', message: { model: 'claude-c' } }) + line({ type: 'assistant', timestamp: '2026-11-08T10:01:00.000Z', message: { model: 'claude-a' } }));
  utimesSync(f, new Date(), new Date(Date.now() + 5000));
  assert.equal(tailInfo(f).model, 'claude-a');
});

test('parseScreen: a wide screen full of padded lines parses in linear time', () => {
  // tmux pads every row to the pane width; /\s+$/ on the whole screen was quadratic (seconds for a busy machine)
  // (\s also matches the newlines, so blank padded rows in a row are one long run - each start of it scanned to its end)
  const blank = Array.from({ length: 40 }, () => ' '.repeat(200)).join('\n');
  const screen = Array.from({ length: 6 }, (_, i) => `\x1b[38;5;246mline ${i}\x1b[0m\n${blank}`).join('\n') + '\nx';
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) parseScreen(screen);
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `20 parses took ${ms.toFixed(0)} ms`);
});

test('listProcesses: shared for a moment, fresh on request', () => {
  const a = listProcesses();
  assert.equal(listProcesses(), a, 'the same map within the share window');
  const b = listProcesses(true);
  assert.notEqual(b, a);
  assert.ok(b.has(process.pid));
  assert.equal(listProcesses(), b, 'a fresh list is shared from then on');
});

test('parseScreen: a wrapped question next to a preview is read whole, the TUI placeholder is not a preview', () => {
  const W = 110;
  const pad = (s: string) => s + ' '.repeat(Math.max(0, W - s.length));
  const screen = [
    pad('  Some conversation text above the dialog.'),
    pad(''),
    '─'.repeat(W),
    pad(' ☐ widget'),
    pad(''),
    pad('│ The widget on their site is their own build (own chat endpoint, no API keys, no calls to our bot since'),
    pad('│ 4.11). Send the draft to the customer unchanged?'),
    pad(''),
    pad('  1. Send                         ┌──────────────────────────────────────────┐'),
    pad('  2. Not yet                      │ No preview available                     │'),
    pad('❯ 3. Delete the draft             └──────────────────────────────────────────┘'),
    pad(''),
    pad('                                  Notes: press n to add notes'),
    pad(''),
    '─'.repeat(W),
    pad('  Chat about this'),
    pad(''),
    pad('Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel'),
  ].join('\n');
  const d = parseScreen(screen).dialog!;
  assert.ok(d, 'dialog found');
  assert.equal(d.question, 'The widget on their site is their own build (own chat endpoint, no API keys, no calls to our bot since 4.11). Send the draft to the customer unchanged?');
  assert.equal(d.text, '☐ widget');
  assert.deepEqual(d.options.map(o => o.label), ['Send', 'Not yet', 'Delete the draft']);
  assert.ok(d.options.every(o => !o.preview), 'no preview from the placeholder');
});

// 0.16.16: a permission request answered in the terminal (hook still waiting) must not keep the session in "permission"
import { requestGone } from '../server.mjs';
test('requestGone: registry or transcript moved on after the request, never in the first 5 s', () => {
  const at = '2026-11-09T05:57:21.000Z', t = Date.parse(at);
  assert.equal(requestGone(at, t + 3000, 'busy', t + 2500, null), false, 'too early');
  assert.equal(requestGone(at, t + 60e3, 'waiting', t + 2000, null), false, 'registry waits for the dialog');
  assert.equal(requestGone(at, t + 60e3, 'busy', t - 1000, null), false, 'registry not updated since the request');
  assert.equal(requestGone(at, t + 60e3, 'busy', t + 5000, null), true, 'registry back to busy');
  assert.equal(requestGone(at, t + 60e3, null, 0, t + 46e3), true, 'the tool result was written');
  assert.equal(requestGone(at, t + 60e3, null, 0, t + 500), false, 'the tool_use entry itself');
});

// 0.16.17: the team MCP config reaches the claude command (create and restart build it from the recipe)
import { buildClaudeArgs } from '../recipe.mjs';
test('buildClaudeArgs: --mcp-config with the recipe\'s team MCP config, nothing without it', () => {
  const o = { claudePath: 'claude', settingsPath: '/h.json', rolesDir: '/roles', resume: true };
  const a = buildClaudeArgs({ cwd: '/x', name: 'W', sessionId: 's1', workerMcp: '/state/worker-mcp/s1.json' }, o);
  assert.deepEqual(a.slice(a.indexOf('--mcp-config'), a.indexOf('--mcp-config') + 2), ['--mcp-config', '/state/worker-mcp/s1.json']);
  assert.equal(buildClaudeArgs({ cwd: '/x', name: 'W', sessionId: 's1' }, o).includes('--mcp-config'), false);
});
