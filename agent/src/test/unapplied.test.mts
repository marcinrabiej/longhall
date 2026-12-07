// 0.18.12: a decision delivered to the hook that Claude Code did not take. After permissions.respond the
// agent reads the terminal screen for a few seconds; when the request's dialog is still there, the request is kept as
// "unapplied" with the decision (the panel's dialog banner warns and shows the user's text).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-unapplied-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [], tmuxPath: '/nonexistent/tmux' }));

const { Agent } = await import('../server.mjs');
const { PermissionQueue } = await import('../permissions.mjs');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const ASK = { questions: [{ question: 'Send the win-back mail to Example Ltd?', header: 'Mail', multiSelect: false, options: [{ label: 'Send', description: 'now' }, { label: 'Not yet', description: 'later' }] }] };
const dialog = (q = 'Send the win-back mail to Example Ltd?') => ({ kind: 'question', id: 'd1', baseId: 'd1', question: q, text: '☐ Mail', options: [{ key: '1', label: 'Send' }, { key: '2', label: 'Not yet' }], rows: [], keys: [], footer: null });

function setup() {
  const a: any = new Agent();
  a.verifyDelaysMs = [20, 20, 20];
  const sess: any = { sessionId: 'u-1', name: 't', cwd: '/tmp', kind: 'interactive', managed: true, tmux: { session: 'longhall-t', window: 0, pane: '%1' }, pid: process.pid, state: 'permission', tool: 'claude' };
  let screen: any = { input: { present: false, draft: null, lines: 0 }, dialog: dialog() };
  a.resolve = async () => sess;
  a.screenOf = async () => screen;
  const sent: any[] = [];
  const bc = a.broadcast.bind(a);
  a.broadcast = (m: string, p: any) => { sent.push([m, p]); return bc(m, p); };
  const add = () => a.queue.add({ event: 'PermissionRequest', sessionId: 'u-1', cwd: '/tmp', toolName: 'AskUserQuestion', toolInput: ASK, suggestions: null, permissionMode: 'default' }, 60_000);
  return { a, sent, add, setScreen: (s: any) => { screen = s; } };
}

test('the dialog stays after the decision: kept as unapplied with the reason, the panel is told', async () => {
  const { a, sent, add } = setup();
  const { id, result } = add();
  const r = await a.permissionsRespond({ id, decision: 'deny', message: 'Explain first why the integration helps.' });
  assert.equal(r.ok, true);
  assert.equal((await result).hookSpecificOutput.decision.behavior, 'deny'); // the hook got it
  await sleep(150);
  const e = a.queue.expiredFor('u-1');
  assert.equal(e?.id, id);
  assert.equal(e?.by, 'unapplied');
  assert.deepEqual({ ...e.unapplied, at: undefined }, { decision: 'deny', message: 'Explain first why the integration helps.', answers: null, at: undefined });
  // the session list shows it with the terminal dialog (the banner's full form and warning)
  assert.equal(a.queue.expiredForDialog('u-1', dialog())?.unapplied?.decision, 'deny');
  assert.ok(sent.some(([m, p]) => m === 'session.state' && p.event === 'unapplied' && p.sessionId === 'u-1'));
});

test('the dialog goes away after the decision: nothing kept', async () => {
  const { a, add, setScreen } = setup();
  const { id } = add();
  await a.permissionsRespond({ id, decision: 'allow', answers: ['Send'] });
  setScreen({ input: { present: true, draft: null, lines: 1 }, dialog: null });
  await sleep(150);
  assert.equal(a.queue.expiredFor('u-1'), null);
});

test('a new request of the session (Claude asked again): the dialog on the screen is the new one, nothing kept', async () => {
  const { a, add } = setup();
  const { id } = add();
  await a.permissionsRespond({ id, decision: 'deny', message: 'no' });
  add(); // the same question again, a new hook
  await sleep(150);
  assert.equal(a.queue.expiredFor('u-1'), null);
});

test('no matching dialog when answering (no pane, another dialog): no check', async () => {
  const { a, add, setScreen } = setup();
  setScreen({ input: { present: false, draft: null, lines: 0 }, dialog: dialog('Something else entirely?') });
  const { id } = add();
  await a.permissionsRespond({ id, decision: 'deny', message: 'no' });
  setScreen({ input: { present: false, draft: null, lines: 0 }, dialog: dialog() });
  await sleep(150);
  assert.equal(a.queue.expiredFor('u-1'), null);
});

test('queue: markUnapplied keeps the decision on disk, a newer request or Stop drops it', () => {
  const file = join(dir, 'expired.json');
  const q = new PermissionQueue(() => {}, file);
  const req = { id: 'r1', event: 'PermissionRequest', sessionId: 's9', cwd: null, toolName: 'Bash', toolInput: { command: 'date' }, suggestions: null, permissionMode: 'default', createdAt: new Date().toISOString(), expiresAt: new Date().toISOString() };
  assert.equal(q.markUnapplied(req, { decision: 'deny', message: 'not now', answers: null }), true);
  const again = new PermissionQueue(() => {}, file);
  assert.equal(again.expiredFor('s9')?.unapplied?.message, 'not now');
  again.cancelForSession('s9', 'stop');
  assert.equal(again.expiredFor('s9'), null);
  const live = q.add({ event: 'PermissionRequest', sessionId: 's8', cwd: null, toolName: 'Bash', toolInput: { command: 'ls' }, suggestions: null, permissionMode: 'default' }, 60_000);
  assert.equal(q.markUnapplied({ ...req, sessionId: 's8' }, { decision: 'allow', message: null, answers: null }), false);
  q.cancel(live.id, 'test');
});
