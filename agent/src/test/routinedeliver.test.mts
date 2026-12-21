// 0.29.0 routine delivery on the agent: the post step of a routine with a delivery gets LONGHALL_DELIVER_FILE; after a
// successful step the agent reads the message file (the path the step wrote there, else the newest file matching the
// routine's pattern changed since the run started) and returns its text; the path file is removed; failures and limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-deliver-'));
process.env.LONGHALL_STATE_DIR = join(dir, 'state');
const { execStep, stepParamsError, readDeliver, globFiles, deliverPattern, DELIVER_TEXT_MAX } = await import('../routinesteps.mjs');
const { FEATURES } = await import('../server.mjs');

const cwd = join(dir, 'repo');
mkdirSync(join(cwd, 'out', 'handoff'), { recursive: true });
const routine = { id: 7, name: 'blog', runId: 41 };
const env = { LONGHALL_DATE: '2026-11-04', LONGHALL_RUN_ID: '41' };
const base = (command: string, deliver: any, sinceMs = Date.now() - 1000) => ({ cwd, command, env, timeoutSec: 30, routine, ...(deliver === undefined ? {} : { deliver: deliver && { sinceMs, maxChars: 800, ...deliver } }) });
const old = (f: string) => { const t = (Date.now() - 3600e3) / 1000; utimesSync(f, t, t); };

test('the feature flag and the parameter checks', () => {
  assert.ok(FEATURES.includes('routine-deliver'));
  assert.equal(DELIVER_TEXT_MAX, 20000);
  assert.equal(stepParamsError(base('true', { file: 'out/*.txt' })), null);
  assert.equal(stepParamsError(base('true', null)), null);
  assert.match(stepParamsError(base('true', { file: '../x' }))!, /deliver.file/);
  assert.match(stepParamsError(base('true', { file: 'a\nb' }))!, /deliver.file/);
  assert.match(stepParamsError({ ...base('true', {}), deliver: { sinceMs: 'x', maxChars: 10 } })!, /sinceMs/);
  assert.match(stepParamsError({ ...base('true', {}), deliver: { sinceMs: 1, maxChars: 20001 } })!, /maxChars/);
  assert.equal(deliverPattern('out/{date}-*/r{run}.txt', env), 'out/2026-11-04-*/r41.txt');
});

test('glob: wildcards per segment, never hidden entries, files only', () => {
  const g = join(dir, 'glob');
  for (const d of ['2026-11-04-a', '2026-11-04-b', '2026-11-03-a', '.2026-11-04-h']) { mkdirSync(join(g, d), { recursive: true }); writeFileSync(join(g, d, 'message.txt'), d); }
  mkdirSync(join(g, '2026-11-04-c', 'message.txt'), { recursive: true });
  assert.deepEqual(globFiles(join(g, '2026-11-04-*', 'message.txt')).map(f => f.slice(g.length + 1)).sort(), ['2026-11-04-a/message.txt', '2026-11-04-b/message.txt']);
  assert.deepEqual(globFiles(join(g, '2026-11-0?-a', 'message.txt')).length, 2);
  assert.deepEqual(globFiles(join(g, 'nope-*', 'message.txt')), []);
  assert.deepEqual(globFiles(join(g, '2026-11-03-a', 'message.txt')), [join(g, '2026-11-03-a', 'message.txt')]);
});

test('the path the post step wrote into LONGHALL_DELIVER_FILE wins; the path file is removed afterwards', async () => {
  const r = await execStep(base('mkdir -p out/handoff/x && printf "Branch ready.\\n" > out/handoff/x/message.txt && echo out/handoff/x/message.txt > "$LONGHALL_DELIVER_FILE" && echo "$LONGHALL_DELIVER_FILE" > out/pathfile', { file: 'nothing/*.txt' }));
  assert.equal(r.exitCode, 0, r.output);
  assert.deepEqual(r.deliver, { path: join(cwd, 'out/handoff/x/message.txt'), text: 'Branch ready.' });
  assert.ok(!readdirSync(join(dir, 'state', 'routine-steps')).some(f => f.startsWith('deliver-')), 'path file removed');
});

test('the pattern: the newest match changed since the run started; an older one is not sent again', async () => {
  const a = join(cwd, 'out', 'handoff', '2026-11-04-a1'); mkdirSync(a, { recursive: true });
  writeFileSync(join(a, 'message.txt'), 'Yesterday\'s message.'); old(join(a, 'message.txt'));
  const none = await execStep(base('true', { file: 'out/handoff/{date}-*/message.txt' }));
  assert.equal(none.deliver!.text, null);
  assert.match(none.deliver!.reason!, /no file matching out\/handoff\/2026-11-04-\*\/message.txt changed during this run/);
  const r = await execStep(base('mkdir -p out/handoff/2026-11-04-b2 && printf "Today.\\r\\n" > out/handoff/2026-11-04-b2/message.txt', { file: 'out/handoff/{date}-*/message.txt' }));
  assert.deepEqual(r.deliver, { path: join(cwd, 'out/handoff/2026-11-04-b2/message.txt'), text: 'Today.' });
  // an absolute pattern
  const abs = await execStep(base('true', { file: join(cwd, 'out/handoff/{date}-b*/message.txt') }));
  assert.equal(abs.deliver!.text, 'Today.');
});

test('nothing read after a failed step; an empty file, a missing named file, a text over the limit', async () => {
  const failed = await execStep(base('mkdir -p out/f && echo x > out/f/m.txt && echo out/f/m.txt > "$LONGHALL_DELIVER_FILE"; exit 2', { file: null }));
  assert.equal(failed.exitCode, 2);
  assert.deepEqual(failed.deliver, { path: null, text: null, reason: 'the post step did not succeed' });
  const nopath = await execStep(base('true', { file: null }));
  assert.match(nopath.deliver!.reason!, /wrote no path into LONGHALL_DELIVER_FILE/);
  const empty = await execStep(base(': > out/empty.txt && echo out/empty.txt > "$LONGHALL_DELIVER_FILE"', {}));
  assert.equal(empty.deliver!.reason, 'the message file is empty');
  const missing = await execStep(base('echo out/missing.txt > "$LONGHALL_DELIVER_FILE"', {}));
  assert.match(missing.deliver!.error!, /named out\/missing.txt in LONGHALL_DELIVER_FILE, but there is no such file/);
  writeFileSync(join(cwd, 'out', 'long.txt'), 'x'.repeat(801));
  const long = readDeliver(cwd, { file: 'out/long.txt', sinceMs: 0, maxChars: 800 }, env, null);
  assert.match(long.error!, /801 characters - at most 800/);
  writeFileSync(join(cwd, 'out', 'huge.txt'), 'x'.repeat(4000));
  assert.match(readDeliver(cwd, { file: 'out/huge.txt', sinceMs: 0, maxChars: 800 }, env, null).error!, /4000 bytes/);
});

test('a step without a delivery gets no LONGHALL_DELIVER_FILE and returns no deliver field', async () => {
  const r = await execStep(base('echo "[$LONGHALL_DELIVER_FILE]"', undefined));
  assert.equal(r.output.trim(), '[]');
  assert.equal('deliver' in r, false);
  assert.ok(existsSync(cwd));
});
