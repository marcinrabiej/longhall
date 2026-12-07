// Automatic resume after a limit reset (0.18.35).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LimitResume, RESUME_TEXT, CONFIRM_WAIT_MS, MIN_GAP_MS, resumeStep } from '../src/limitresume.mjs';

const T = (s: string) => Date.parse(`2026-11-21T${s}Z`);
const iso = (ms: number) => new Date(ms).toISOString();
const STOP_AT = '2026-11-21T17:04:49.000Z', RESET = '2026-11-21T21:40:00.000Z';
const claude = ['Claude Opus 5.5', 'GPT-OSS 120B'];
const full = (fresh = '17:10:16') => ({ provider: 'google', models: claude, usedPct: 100, resetsAt: RESET, state: 'ok', fresh: { at: `2026-11-21T${fresh}.000Z` } });
const free = (fresh: string) => ({ provider: 'google', models: claude, usedPct: 2, resetsAt: '2026-11-22T02:40:00.000Z', state: 'ok', fresh: { at: `2026-11-21T${fresh}.000Z` } });
const ended = () => ({ provider: 'google', models: claude, usedPct: null, resetsAt: null, state: 'expired', fresh: null, last: { resetsAt: RESET } });
const session = (patch: any = {}) => ({ sessionId: 's1', name: 'comparator', tool: 'antigravity', managed: true, state: 'idle', dialog: null, draft: null, tmux: { pane: '%1' }, pid: 9, model: 'Claude Opus 5.5', recipe: {}, limitStop: { kind: 'credits', message: 'Your AI credits balance is too low to continue.', at: STOP_AT, provider: 'google' }, ...patch });

function rig(sessions: any[], limits: any[]) {
  const st: any = { sessions, limits, perms: [], sent: [] as any[], probes: [] as string[], notes: [] as any[], saved: null, offline: false, fail: false };
  const mk = () => new LimitResume({
    machines: () => st.offline ? [] : [{ name: 'mac', sessions: st.sessions, perms: st.perms }], offline: () => st.offline, limits: () => st.limits,
    probe: p => st.probes.push(p), send: async (m, s, t) => { if (st.fail) throw new Error('no'); st.sent.push([m, s, t]); }, notify: n => st.notes.push(n),
    load: () => st.saved && JSON.parse(JSON.stringify(st.saved)), save: v => { st.saved = JSON.parse(JSON.stringify(v)); }, changed: () => {}, log: () => {},
  });
  return { st, r: mk(), mk };
}

test('the 5-hour window: waits, asks for a reading after the reset, resumes once with it', async () => {
  const { st, r } = rig([session()], [full()]);
  await r.tick(T('17:15:00'));
  await r.tick(T('21:39:00'));
  assert.deepEqual([st.sent.length, st.probes.length], [0, 0]);
  st.limits = [ended()];
  await r.tick(T('21:40:10'));
  assert.equal(st.sent.length, 0, 'not in the first seconds');
  await r.tick(T('21:40:45'));
  assert.deepEqual([st.sent.length, st.probes], [0, ['google']]);
  st.limits = [free('21:41:00')];
  await r.tick(T('21:41:05'));
  assert.deepEqual(st.sent, [['mac', 's1', RESUME_TEXT]]);
  assert.equal(st.notes.length, 1);
  await r.tick(T('21:41:20'));
  assert.equal(st.sent.length, 1, 'once');
});

test('with no reading after the reset the session gets one try after 10 minutes', async () => {
  const { st, r } = rig([session()], [full()]);
  await r.tick(T('17:15:00'));
  st.limits = [ended()];
  await r.tick(Date.parse(RESET) + CONFIRM_WAIT_MS - 1000);
  assert.equal(st.sent.length, 0);
  await r.tick(Date.parse(RESET) + CONFIRM_WAIT_MS + 1000);
  assert.equal(st.sent.length, 1);
});

test('the 5-hour window ended but the weekly one is full: it waits for the weekly reset', async () => {
  const weekly = { ...full(), resetsAt: '2026-11-28T16:40:00.000Z', fresh: { at: '2026-11-21T21:41:00.000Z' } };
  const { st, r } = rig([session()], [full(), weekly]);
  await r.tick(T('17:15:00'));
  st.limits = [ended(), weekly];
  await r.tick(T('21:42:00'));
  assert.equal(st.sent.length, 0);
  assert.equal(st.saved.tracks['mac\0s1'].resetsAt, '2026-11-28T16:40:00.000Z');
});

for (const [name, patch, perm] of [
  ['an open dialog', { dialog: { kind: 'permission' } }, false], ['a draft in the input', { draft: 'half a sentence' }, false], ['an open form', {}, true],
  ['a routine run', { recipe: { routine: 1 } }, false], ['a session Longhall did not start', { managed: false }, false], ['an adopted session', { recipe: { adopted: true } }, false],
] as [string, any, boolean][]) {
  test(`never typed into ${name}`, async () => {
    const { st, r } = rig([session()], [full()]);
    await r.tick(T('17:15:00'));
    st.sessions = [session(patch)];
    if (perm) st.perms = [{ sessionId: 's1' }];
    st.limits = [free('21:41:00')];
    await r.tick(T('21:41:05'));
    assert.equal(st.sent.length, 0);
  });
}

test('it goes when the dialog closes; a session that went on by itself is left alone', async () => {
  const { st, r } = rig([session()], [full()]);
  await r.tick(T('17:15:00'));
  st.sessions = [session({ dialog: { kind: 'permission' } })];
  st.limits = [free('21:41:00')];
  await r.tick(T('21:41:05'));
  st.sessions = [session()];
  await r.tick(T('21:41:20'));
  assert.equal(st.sent.length, 1);
  const b = rig([session()], [full()]);
  await b.r.tick(T('17:15:00'));
  b.st.sessions = [session({ limitStop: undefined, state: 'working' })];
  await b.r.tick(T('18:00:00'));
  b.st.sessions = [session({ limitStop: undefined })];
  b.st.limits = [free('21:41:00')];
  await b.r.tick(T('21:41:05'));
  assert.equal(b.st.sent.length, 0);
  assert.deepEqual(b.st.saved.tracks, {});
});

test('an old limit message in a quiet session, already free when first seen, starts nothing', async () => {
  const { st, r } = rig([session()], [free('20:00:00')]);
  await r.tick(T('21:00:00'));
  assert.equal(st.sent.length, 0);
  assert.deepEqual(st.saved, null);
});

test('the panel switch stops it for this stop; a machine offline keeps the stop tracked', async () => {
  const { st, r } = rig([session()], [full()]);
  await r.tick(T('17:15:00'));
  assert.equal(r.autoResume('mac', st.sessions[0]), true);
  assert.equal(r.setEnabled('mac', 's1', false), true);
  assert.equal(r.autoResume('mac', st.sessions[0]), false);
  st.offline = true;
  await r.tick(T('18:00:00'));
  assert.ok(st.saved.tracks['mac\0s1']);
  st.offline = false;
  st.limits = [free('21:41:00')];
  await r.tick(T('21:41:05'));
  assert.equal(st.sent.length, 0);
  r.setEnabled('mac', 's1', true);
  await r.tick(T('21:41:20'));
  assert.equal(st.sent.length, 1);
});

test('a limit that is still full after a resume does not make a loop: 30 minutes apart, 3 a day', async () => {
  const { st, r } = rig([session()], [full()]);
  let now = T('10:00:00');
  await r.tick(now);
  for (let i = 0; i < 6; i++) {
    st.limits = [{ ...free(new Date(now + 60e3).toISOString().slice(11, 19)) }];
    now += 120e3;
    await r.tick(now);
    now += MIN_GAP_MS / 2;
    st.sessions = [session({ limitStop: { ...session().limitStop, at: iso(now) } })];
    st.limits = [full(new Date(now).toISOString().slice(11, 19))].map(l => ({ ...l, resetsAt: iso(now + 3600e3) }));
    await r.tick(now);
  }
  assert.ok(st.sent.length <= 3, `${st.sent.length} resumes`);
  assert.equal(r.autoResume('mac', st.sessions[0]), st.sent.length < 3);
});

test('several stopped sessions go one per tick; the state survives a hub restart', async () => {
  const a = session(), b = session({ sessionId: 's2' });
  const { st, r, mk } = rig([a, b], [full()]);
  await r.tick(T('17:15:00'));
  const again = mk();
  st.limits = [free('21:41:00')];
  await again.tick(T('21:41:05'));
  assert.equal(st.sent.length, 1);
  await again.tick(T('21:41:20'));
  assert.deepEqual(st.sent.map((x: any) => x[1]).sort(), ['s1', 's2']);
});

test('a failed send is tried again', async () => {
  const { st, r } = rig([session()], [full()]);
  await r.tick(T('17:15:00'));
  st.limits = [free('21:41:00')];
  st.fail = true;
  await r.tick(T('21:41:05'));
  st.fail = false;
  await r.tick(T('21:41:20'));
  assert.equal(st.sent.length, 1);
});

test('resumeStep: a known reset still ahead waits', () => {
  assert.equal(resumeStep({ resetsAt: RESET }, session().limitStop, 'Claude Opus 5.5', [full()], T('18:00:00')), 'wait');
});
