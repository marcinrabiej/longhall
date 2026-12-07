// 0.26.17 (owner via Jarl, 6.12): restarting a Longhall session that ended (killed, its tmux session gone) resumes its
// conversation with --resume in a new longhall-* tmux session, without moveToTmux. Real tmux on its own server
// (TMUX_TMPDIR), a stand-in `claude` that records its arguments.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
// 0.26.20: CI without tmux (the public repo's runner) skips these, like expand.test.mts
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

const work = mkdtempSync(join('/tmp', 'lh-re-'));
const share = join(work, 'share'), cfgDir = join(work, 'config'), state = join(work, 'state'), sock = join(work, 'tmux'), dir = join(work, 'proj');
const out = join(work, 'args.txt');
const keep: Record<string, string | undefined> = {};
let Agent: any, FEATURES: string[];
const SID = '22222222-2222-4222-8222-222222222222';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function agent() {
  const fake = join(work, 'claude');
  writeFileSync(fake, `#!/bin/sh\necho "$@" > ${out}\nsleep 30\n`); chmodSync(fake, 0o755);
  const a = new Agent({ name: 't', directories: [], claudePath: fake, tmuxPath: 'tmux', nodePath: process.execPath, permissionWaitSec: 5, hooksSettings: join(work, 'hooks.json'), rolesDir: join(work, 'roles'), roleMode: 'append', coordinatorDir: join(work, 'home') });
  a.log = () => {};
  a.readClaudeJson = () => ({});
  a.waitForStart = async () => ({ started: true, ms: 1 });
  return a;
}
const ended = (x: any = {}) => ({
  sessionId: SID, tool: 'claude', pid: null, tmux: null, state: 'ended', dialog: null, cwd: dir, name: 'Order 223', transcriptPath: join(work, 't.jsonl'),
  recipe: { sessionId: SID, cwd: dir, name: 'Order 223', machine: 't', model: null, effort: null, permissionMode: null, tmux: { session: 'longhall-order-223', window: 0, pane: '%9' }, createdAt: new Date().toISOString() },
  ...x,
});
const tmuxLs = () => { try { return execFileSync('tmux', ['ls', '-F', '#{session_name}'], { env: { ...process.env } }).toString().trim().split('\n'); } catch { return []; } };

before(async () => {
  for (const [k, v] of Object.entries({ LONGHALL_HOME: share, LONGHALL_CONFIG_DIR: cfgDir, LONGHALL_STATE_DIR: state, TMUX_TMPDIR: sock })) { keep[k] = process.env[k]; process.env[k] = v; }
  for (const k of ['LONGHALL_PREFIX', 'TMUX']) { keep[k] = process.env[k]; delete process.env[k]; }
  for (const d of [share, cfgDir, state, sock, dir]) mkdirSync(d, { recursive: true });
  writeFileSync(join(work, 't.jsonl'), '{}\n');
  ({ Agent, FEATURES } = await import('../server.mjs'));
});
after(() => {
  try { execFileSync('tmux', ['kill-server'], { env: { ...process.env }, stdio: 'ignore' }); } catch {}
  for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(work, { recursive: true, force: true });
});

test('resume-ended: announced; an ended session resumes with --resume in its old longhall-* tmux name, no moveToTmux', { skip: !hasTmux && 'no tmux' }, async () => {
  assert.ok(FEATURES.includes('resume-ended'));
  const a = agent();
  const s = ended();
  a.resolve = async () => s;
  const r = await a.sessionsRestart({ sessionId: SID, changes: {} });
  assert.equal(r.resumed, true);
  assert.equal(r.movedToTmux, false);
  assert.equal(r.tmux.session, 'longhall-order-223');
  assert.ok(tmuxLs().includes('longhall-order-223'));
  for (let i = 0; i < 60 && !existsSync(out); i++) await sleep(100);
  assert.match(readFileSync(out, 'utf8'), new RegExp(`--resume ${SID}`));
  assert.match(r.command, /--resume/);
});

test('resume-ended: the old name taken - a new unique name; no transcript, a gone directory and an adopted session are refused', { skip: !hasTmux && 'no tmux' }, async () => {
  const a = agent();
  a.resolve = async () => ended();
  const r = await a.sessionsRestart({ sessionId: SID, changes: {} });
  assert.notEqual(r.tmux.session, 'longhall-order-223', 'the first test left it running');
  assert.match(r.tmux.session, /^longhall-/);
  a.resolve = async () => ended({ transcriptPath: null });
  await assert.rejects(a.sessionsRestart({ sessionId: SID, changes: {} }), /no transcript - nothing to resume/);
  a.resolve = async () => ended({ recipe: { ...ended().recipe, cwd: join(work, 'gone') } });
  await assert.rejects(a.sessionsRestart({ sessionId: SID, changes: {} }), /is gone .* nothing to resume/);
  a.resolve = async () => ended({ recipe: { ...ended().recipe, adopted: true } });
  await assert.rejects(a.sessionsRestart({ sessionId: SID, changes: {} }), /does not run in tmux/);
});
