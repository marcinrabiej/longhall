// 0.18.23: a message to an idle session with Longhall hooks counts as sent on UserPromptSubmit, not on an empty input
// box (seen 19.11.2026: the box looked empty for a moment, the text came back and stayed there). Fake tmux: the
// screen after an Enter follows a scenario written to the "mode" file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-sendverify-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
mkdirSync(join(dir, 'claude', 'sessions'), { recursive: true });

// modes: "bounce" - after the 1st Enter the box is empty on 3 readings, then the text is back; the 2nd Enter empties it
// and writes "submitted" (the test fires the hook); "silent" - every Enter empties the box, no hook ever;
// "late" - like silent, but the text comes back after 6 readings (and stays until the next Enter)
const fake = join(dir, 'tmux.mjs');
writeFileSync(fake, `#!${process.execPath}
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
const D = ${JSON.stringify(dir)};
const a = process.argv.slice(2);
const rd = f => existsSync(D + '/' + f) ? readFileSync(D + '/' + f, 'utf8') : '';
const rule = '─'.repeat(60);
const box = t => 'history\\n' + rule + ' session ─\\n❯\\u00a0' + t + '\\n' + rule + '\\n  ⏸ manual mode on';
if (a[0] === 'capture-pane') {
  const mode = rd('mode'); const n = Number(rd('caps') || 0) + 1; writeFileSync(D + '/caps', String(n));
  const enters = Number(rd('enters') || 0);
  let t = rd('box');
  if (enters && mode === 'bounce' && enters === 1) t = n <= 3 ? '' : rd('buf');
  if (enters && mode === 'late') t = n <= 6 || enters > 1 ? '' : rd('buf');
  process.stdout.write(box(t)); process.exit(0);
}
if (a[0] === 'list-panes') process.exit(0);
if (a[0] === 'load-buffer') { writeFileSync(D + '/buf', readFileSync(0, 'utf8')); process.exit(0); }
if (a[0] === 'paste-buffer') { writeFileSync(D + '/box', rd('buf')); process.exit(0); }
if (a[0] === 'send-keys') {
  const k = a[a.length - 1];
  appendFileSync(D + '/log', k + '\\n');
  if (k === 'C-k' || k === 'C-u') writeFileSync(D + '/box', '');
  if (k === 'Enter') {
    const e = Number(rd('enters') || 0) + 1; writeFileSync(D + '/enters', String(e)); writeFileSync(D + '/caps', '0');
    writeFileSync(D + '/box', '');
    if (rd('mode') === 'bounce' && e === 2) writeFileSync(D + '/submitted', '1');
  }
  process.exit(0);
}
process.exit(0);
`);
chmodSync(fake, 0o755);
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [], tmuxPath: fake }));

const { Agent } = await import('../server.mjs');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function setup(mode: string, hooked = true) {
  for (const f of ['log', 'buf', 'box', 'enters', 'caps', 'submitted']) writeFileSync(join(dir, f), '');
  writeFileSync(join(dir, 'mode'), mode);
  const a = new Agent();
  a.log = () => {};
  a.sendHookReadings = 15;
  a.unsentWatchMs = 4000;
  if (hooked) a.states.upsert('s-1', { state: 'idle', lastEvent: 'Stop' });
  const sess = { sessionId: 's-1', name: 'x', cwd: '/w/app', kind: 'interactive', managed: true, tmux: { session: 'longhall-x', window: 0, pane: '%1' }, pid: process.pid, state: 'idle', stateSource: 'hook', model: null, effort: null, permissionMode: 'default', lastActivity: null, transcriptPath: null, recipe: null, tool: 'claude' };
  (a as any).resolve = async () => sess;
  return a;
}
const enters = () => readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(k => k === 'Enter').length;

test('box empty for a moment, then the text is back: Enter again, sent on the UserPromptSubmit hook', async () => {
  const a = setup('bounce');
  const hook = (async () => {
    for (let i = 0; i < 100 && !readFileSync(join(dir, 'submitted'), 'utf8'); i++) await sleep(50);
    a.states.upsert('s-1', { state: 'working', lastEvent: 'UserPromptSubmit' });
  })();
  const r = await a.sessionsSend({ sessionId: 's-1', text: 'Is the country a problem?\n\n/Users/x/shot.png' });
  await hook;
  assert.equal(r.ok, true);
  assert.equal(enters(), 2);
});

test('box empty and no hook: counted as sent after the wait; text back later gets one more Enter', async () => {
  const a = setup('late');
  const t0 = Date.now();
  const r = await a.sessionsSend({ sessionId: 's-1', text: 'hello there' });
  assert.equal(r.ok, true);
  assert.ok(Date.now() - t0 >= 15 * 300, 'waited for the hook');
  for (let i = 0; i < 80 && enters() < 2; i++) await sleep(100);
  assert.equal(enters(), 2, 'the watch pressed Enter for the text that came back');
});

test('box empty and no hook, text never back: one Enter only', async () => {
  const a = setup('silent');
  const r = await a.sessionsSend({ sessionId: 's-1', text: 'hello there' });
  assert.equal(r.ok, true);
  await sleep(4500);
  assert.equal(enters(), 1);
});

test('a session without hook events and slash commands keep the empty-box rule (no wait)', async () => {
  for (const [hooked, text] of [[false, 'hello there'], [true, '/rename New name']] as const) {
    const a = setup('silent', hooked);
    const t0 = Date.now();
    await a.sessionsSend({ sessionId: 's-1', text });
    assert.ok(Date.now() - t0 < 4000, `${text} hooked=${hooked} returned at once`);
    assert.equal(enters(), 1);
  }
  assert.ok(existsSync(join(dir, 'log')));
});
