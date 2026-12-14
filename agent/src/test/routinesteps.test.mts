// 0.15.1 routine steps and restarts: `routines.exec` (bash -lc in the routine's directory, environment, exit codes,
// timeout killing the whole process group, output tail, summary file, marker required) and a restart that keeps
// skip-permissions and the environment of a routine run (fake tmux) but drops them for an adopted session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-steps-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
mkdirSync(join(dir, 'claude', 'sessions'), { recursive: true });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// fake tmux: records every call; the restart types the command with send-keys -l
const fake = join(dir, 'tmux.mjs');
writeFileSync(fake, `#!${process.execPath}
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(join(dir, 'log'))}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.exit(0);
`);
chmodSync(fake, 0o755);
const hooks = join(dir, 'hooks.json');
writeFileSync(hooks, JSON.stringify({ hooks: { Stop: [] } }));
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [], tmuxPath: fake, hooksSettings: hooks, claudePath: '/opt/claude' }));

const { Agent, FEATURES, AGENT_VERSION } = await import('../server.mjs');
const { execStep, stepParamsError, OutputTail } = await import('../routinesteps.mjs');
const marker = { id: 3, name: 'stability-weekly', runId: 41 };
const work = mkdtempSync(join(tmpdir(), 'longhall-steps-cwd-'));

test('feature routine-steps and version 0.15.4', () => {
  assert.ok(FEATURES.includes('routine-steps') && FEATURES.includes('routine-sessions'));
  assert.equal(AGENT_VERSION, '0.28.8');
});

test('step params: the routine marker is required, command and timeout bounded, environment validated', () => {
  const ok = { cwd: work, command: 'true', timeoutSec: 5, routine: marker, env: { A: '1', LONGHALL_RUN_ID: '41' } };
  assert.equal(stepParamsError(ok), null);
  assert.match(stepParamsError({ ...ok, routine: undefined })!, /only for Longhall routine runs/);
  assert.match(stepParamsError({ ...ok, routine: { id: 1, name: 'Bad Name', runId: 1 } })!, /routine/);
  assert.match(stepParamsError({ ...ok, cwd: 'rel' })!, /absolute/);
  assert.match(stepParamsError({ ...ok, command: '  ' })!, /command/);
  assert.match(stepParamsError({ ...ok, command: 'x'.repeat(8001) })!, /8000/);
  assert.match(stepParamsError({ ...ok, timeoutSec: 0 })!, /timeoutSec/);
  assert.match(stepParamsError({ ...ok, timeoutSec: 1.5 })!, /timeoutSec/);
  assert.match(stepParamsError({ ...ok, env: { PATH: '/x' } })!, /cannot be set/);
  assert.match(stepParamsError({ ...ok, env: { A: 'a\nb' } })!, /one line/);
});

test('exec: bash -lc in the directory, routine environment, ~/.local/bin first on PATH, exit codes, combined output', async () => {
  const r = await execStep({ cwd: work, command: 'pwd; echo "v=$EXAMPLEAPP_SCHEDULER_HOST d=$LONGHALL_DATE"; echo err >&2; case ":$PATH:" in *":$HOME/.local/bin:"*) echo local-bin;; esac; test -z "$CLAUDE_CODE_OAUTH_TOKEN" && echo no-token; exit 3', timeoutSec: 10, routine: marker, env: { EXAMPLEAPP_SCHEDULER_HOST: '0', LONGHALL_DATE: '2026-11-04' } });
  assert.equal(r.exitCode, 3);
  assert.equal(r.timedOut, false);
  assert.match(r.output, new RegExp(`^${work.replace(/[/.]/g, '\\$&')}|/private${work.replace(/[/.]/g, '\\$&')}`, 'm'));
  assert.match(r.output, /^v=0 d=2026-11-04$/m);
  assert.match(r.output, /^err$/m);
  assert.match(r.output, /^local-bin$/m);
  assert.match(r.output, /^no-token$/m);
  assert.ok(r.ms >= 0);
  assert.equal((await execStep({ cwd: work, command: 'true', timeoutSec: 5, routine: marker })).exitCode, 0);
  const missing = await execStep({ cwd: join(work, 'nope'), command: 'true', timeoutSec: 5, routine: marker });
  assert.equal(missing.exitCode, 127);
  assert.match(missing.output, /cannot start the step/);
});

test('exec: a timeout kills the whole process group (also children that ignore SIGTERM)', async () => {
  const pidFile = join(work, 'child.pid');
  const t0 = Date.now();
  const r = await execStep({ cwd: work, command: `(trap '' TERM; sleep 30) & echo $! > ${pidFile}; echo started; wait`, timeoutSec: 1, routine: marker }, { killGraceMs: 300 });
  assert.equal(r.timedOut, true);
  assert.ok(Date.now() - t0 < 6000, 'returned soon after the timeout');
  assert.match(r.output, /started/);
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  await sleep(500);
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  assert.equal(alive, false, 'the background child of the step is gone');
});

test('exec: output keeps the last 8 KB; the summary file exists during the step only (0600)', async () => {
  const r = await execStep({ cwd: work, command: 'for i in $(seq 1 3000); do echo "line $i"; done', timeoutSec: 10, routine: marker });
  assert.equal(r.truncated, true);
  assert.ok(Buffer.byteLength(r.output) <= 8192);
  assert.match(r.output, /line 3000\n$/);
  assert.doesNotMatch(r.output, /^line 1$/m);
  const s = await execStep({ cwd: work, command: 'cat "$LONGHALL_SUMMARY_FILE"; stat -c %a "$LONGHALL_SUMMARY_FILE" 2>/dev/null || stat -f %Lp "$LONGHALL_SUMMARY_FILE"', timeoutSec: 10, routine: marker, summary: 'Report written: 3 P1 findings.' });
  assert.equal(s.exitCode, 0);
  assert.match(s.output, /^Report written: 3 P1 findings\.600$/m);
  assert.deepEqual(readdirSync(join(dir, 'routine-steps')), [], 'removed after the step');
  const t = new OutputTail(4);
  t.push(Buffer.from('ab')); t.push(Buffer.from('cdef'));
  assert.deepEqual([t.text(), t.truncated], ['cdef', true]);
});

test('routines.exec through the agent dispatch: refused without the marker', async () => {
  const a = new Agent();
  a.log = () => {};
  await assert.rejects(a.dispatch(null, 'routines.exec', { cwd: work, command: 'true', timeoutSec: 5 }), /only for Longhall routine runs/);
  const r = await a.dispatch(null, 'routines.exec', { cwd: work, command: 'echo hi', timeoutSec: 5, routine: marker });
  assert.deepEqual([r.exitCode, r.output], [0, 'hi\n']);
});

// ---------- restart ----------

function setup(recipe: any) {
  writeFileSync(join(dir, 'log'), '');
  const a = new Agent();
  a.log = () => {};
  a.saveRecipe(recipe);
  const sess = { sessionId: 's-1', name: recipe.name, cwd: '/w/app', kind: 'interactive', managed: !recipe.adopted, tmux: { session: 'longhall-r', window: 0, pane: '%1' }, pid: null, state: 'idle', stateSource: 'hook', model: null, effort: null, permissionMode: 'default', lastActivity: null, transcriptPath: null, recipe: a.loadRecipe('s-1'), tool: 'claude' };
  (a as any).resolve = async () => sess;
  return a;
}
async function restart(a: any, changes: any = {}) {
  let done = false;
  const p = a.sessionsRestart({ sessionId: 's-1', changes }).finally(() => { done = true; });
  // the fake claude "starts" once the command was typed (SessionStart repeated until the restart sees it)
  for (let i = 0; i < 100 && !readFileSync(join(dir, 'log'), 'utf8').includes('"Enter"'); i++) await sleep(50);
  for (let i = 0; i < 100 && !done; i++) { a.setState('s-1', { state: 'idle' }, 'SessionStart'); await sleep(100); }
  return p;
}
const base = { cwd: work, name: 'stability-weekly · 06:00', sessionId: 's-1', permissionMode: 'default', tmux: { session: 'longhall-r', window: 0, pane: '%1' } };

test('restart of a routine run keeps skip-permissions, its rules and environment (the agent\'s own recipe)', async () => {
  const a = setup({ ...base, routine: marker, skipPermissions: true, permissions: { allow: ['Read'], deny: ['Bash(rm:*)'] }, env: { EXAMPLEAPP_SCHEDULER_HOST: '0' } });
  const r = await restart(a, { model: 'opus' });
  assert.equal(r.started, true);
  assert.equal(r.skipPermissions, true);
  assert.equal(r.notes, undefined);
  assert.match(r.command, /^env -u CLAUDE_CODE_OAUTH_TOKEN -u CLAUDE_CONFIG_DIR CLAUDE_CODE_THINKING_DISPLAY_UPDATES=0 EXAMPLEAPP_SCHEDULER_HOST=0 \/opt\/claude --resume s-1 /);
  assert.match(r.command, /--dangerously-skip-permissions/);
  assert.match(r.command, /--model opus/);
  const rec = a.loadRecipe('s-1')!;
  assert.deepEqual([rec.skipPermissions, rec.env, rec.routine], [true, { EXAMPLEAPP_SCHEDULER_HOST: '0' }, marker]);
  const settings = JSON.parse(readFileSync(join(dir, 'settings', 's-1.json'), 'utf8'));
  assert.deepEqual([settings.permissions.deny, settings.skipDangerousModePermissionPrompt], [['Bash(rm:*)'], true]);
});

test('restart without a valid marker (adopted, broken marker) drops skip-permissions and the environment', async () => {
  // an adopted recipe never counts as a routine run, whatever it carries
  const a = setup({ ...base, adopted: true, routine: marker, skipPermissions: true, env: { A: '1' } });
  const r = await restart(a);
  assert.match(r.notes[0], /skip-permissions dropped/);
  assert.doesNotMatch(r.command, /dangerously|A=1/);
  const rec = a.loadRecipe('s-1')!;
  assert.equal(rec.skipPermissions, false);
  assert.equal(rec.env, undefined);
  assert.ok(existsSync(join(dir, 'recipes')));
});

// 0.18.22: a session created as a fork (`create -- --resume X --fork-session`) keeps those flags in its recipe; a
// restart resumed with two --resume and the session ended. Resuming drops the flags that pick the conversation.
test('restart of a forked session resumes its own id only (no second --resume, no --fork-session)', async () => {
  const a = setup({ ...base, extraArgs: ['--resume', 'de4d552b-f863-4b8e-93f5-3e1dea1accd7', '--fork-session', '--add-dir', '/y'] });
  const r = await restart(a);
  assert.equal(r.started, true);
  assert.equal((r.command.match(/--resume/g) || []).length, 1, r.command);
  assert.match(r.command, /--resume s-1 /);
  assert.doesNotMatch(r.command, /fork-session|de4d552b/);
  assert.match(r.command, /--add-dir \/y/, 'other extra flags stay');
});

// 0.18.22: a session waiting for the user is refused at once (it held the caller until its HTTP client gave up)
test('restart of a session with an open question or dialog is refused at once with DIALOG_OPEN', async () => {
  const a: any = setup({ ...base });
  const sess = await a.resolve('s-1');
  sess.pid = 4242; sess.state = 'permission';
  const t0 = Date.now();
  await assert.rejects(a.sessionsRestart({ sessionId: 's-1' }), (e: any) => e.code === -32011 && /waiting for the user/.test(e.message));
  assert.ok(Date.now() - t0 < 1000, 'no waiting');
  sess.state = 'idle'; sess.dialog = { kind: 'question', question: 'Push now?' };
  await assert.rejects(a.sessionsRestart({ sessionId: 's-1' }), (e: any) => e.code === -32011 && /Push now\?/.test(e.message));
});
