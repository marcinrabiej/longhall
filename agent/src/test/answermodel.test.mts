// 0.23.4 (contract C2 section 5): answer an AskUserQuestion form on another model - interrupt the waiting turn,
// wait for idle, switch the model for this session, send the answers as one message. The TUI, the screen and the
// session lookup are stubs; the hook is a real queue entry (PreToolUse through onHookEvent, or PermissionRequest).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-answermodel-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [], tmuxPath: '/nonexistent/tmux', preToolUseQueue: ['AskUserQuestion'] }));

const { Agent, FEATURES, composeAnswerMessage } = await import('../server.mjs');
const { ERR } = await import('../rpc.mjs');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const ASK = {
  questions: [
    { question: 'Which database should the app use?', header: 'DB', multiSelect: false, options: [{ label: 'Postgres', description: 'a server' }, { label: 'SQLite', description: 'a file' }] },
    { question: 'Which checks should run?', header: 'Checks', multiSelect: true, options: [{ label: 'Lint', description: '' }, { label: 'Unit tests', description: '' }, { label: 'E2E', description: '' }] },
    { question: 'What should the release be called?', header: 'Name', multiSelect: false, options: [{ label: 'acme-1', description: '' }, { label: 'acme-2', description: '' }] },
  ],
};
const IDLE = { input: { present: true, draft: null, lines: 1 }, dialog: null };
const BUSY = { input: { present: false, draft: null, lines: 0 }, dialog: null };
const qDialog = { kind: 'question', id: 'd1', baseId: 'd1', question: 'Which database should the app use?', text: '', options: [{ key: '1', label: 'Postgres' }], rows: [], keys: [], footer: null };

type Opts = { hookEndsOnInterrupt?: boolean; dialogClosesOnInterrupt?: boolean; idleAfterMs?: number; modelResult?: any; sendFails?: boolean; tool?: string; draft?: string | null };

/** An agent with a stubbed session/TUI; `calls` records the keyboard actions in order. */
function setup(sid: string, o: Opts = {}) {
  const a: any = new Agent();
  a.answerInterruptMs = 400; a.answerIdleMs = 600; a.answerPollMs = 20;
  const sess: any = { sessionId: sid, name: 't', cwd: '/tmp', kind: 'interactive', managed: true, tool: o.tool || 'claude', tmux: { session: 'longhall-t', window: 0, pane: '%1' }, pid: process.pid, state: 'permission', stateSource: 'hook', model: 'claude-opus-5-5', configuredModel: 'opus', effort: 'medium', permissionMode: 'default', lastActivity: null, transcriptPath: null, recipe: null };
  const calls: string[] = [];
  let screen: any = BUSY;
  let hookEnd: (() => void) | null = null;
  a.resolve = async () => sess;
  a.screenOf = async () => screen;
  a.leadOf = async () => 'lead';
  a.prepareInput = async () => { calls.push('clear-draft'); screen = IDLE; return { draft: o.draft ?? null }; };
  a.pressInterrupt = async () => {
    calls.push('escape');
    if (o.hookEndsOnInterrupt !== false && o.dialogClosesOnInterrupt === undefined) setTimeout(() => hookEnd?.(), 10);
    if (o.dialogClosesOnInterrupt) setTimeout(() => { screen = BUSY; }, 10);
    if (o.hookEndsOnInterrupt === false && !o.dialogClosesOnInterrupt) return;
    setTimeout(() => { sess.state = 'idle'; screen = o.draft ? { input: { present: true, draft: o.draft, lines: 1 }, dialog: null } : IDLE; }, o.idleAfterMs ?? 30);
  };
  a.setModelSessionOnly = async (_s: any, _p: string, model: string) => { calls.push(`model:${model}`); return o.modelResult || { requested: model, label: 'Sonnet 5.5', verified: true, sessionOnly: true }; };
  a.sessionsSendNow = async (p: any) => { calls.push(`send:${p.text}`); if (o.sendFails) throw new Error('The message stayed in the terminal input box (Enter not accepted) - it was not sent.'); return { ok: true }; };
  /** a PreToolUse AskUserQuestion hook through the real hook path; the fake client's end = Claude Code killed the hook */
  const preToolUse = async () => {
    const c: any = { hook: false };
    const out = a.onHookEvent(c, { event: 'PreToolUse', payload: { session_id: sid, hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: ASK, cwd: '/tmp' } });
    for (let i = 0; i < 50 && !a.queue.list().length; i++) await sleep(5);
    hookEnd = () => c.onClose?.();
    return { id: a.queue.list()[0].id, out, end: () => c.onClose?.() };
  };
  /** a PermissionRequest AskUserQuestion: the dialog shows in the terminal at the same time */
  const permissionRequest = () => {
    screen = { input: { present: false, draft: null, lines: 0 }, dialog: qDialog };
    const r = a.queue.add({ event: 'PermissionRequest', sessionId: sid, cwd: '/tmp', toolName: 'AskUserQuestion', toolInput: ASK, suggestions: null, permissionMode: 'default' }, 60_000);
    return r;
  };
  const resolved: any[] = [];
  const bc = a.broadcast.bind(a);
  a.broadcast = (m: string, p: any) => { if (m === 'permission.resolved') resolved.push(p); return bc(m, p); };
  return { a, sess, calls, preToolUse, permissionRequest, resolved, setScreen: (s: any) => { screen = s; } };
}

const EXPECTED = [
  'Answers to your questions (the turn was interrupted to switch the model; continue from here):',
  '1. Which database should the app use?',
  '   Answer: SQLite',
  '   Note: keep it simple for now',
  '2. Which checks should run?',
  '   Answer: Lint, E2E',
  '3. What should the release be called?',
  '   Answer: release-notes edition',
].join('\n');

test('the feature is announced', () => {
  assert.ok(FEATURES.includes('answer-on-model'));
});

test('composeAnswerMessage: single choice, multiple choice, typed "Other" text and notes', () => {
  assert.equal(composeAnswerMessage(ASK, ['2', '1,3', 'release-notes edition'], ['keep it simple for now', null, '  ']), EXPECTED);
  // labels instead of numbers, a question left without an answer
  assert.equal(composeAnswerMessage(ASK, ['Postgres', 'Unit tests']).split('\n').slice(1).join('\n'), '1. Which database should the app use?\n   Answer: Postgres\n2. Which checks should run?\n   Answer: Unit tests\n3. What should the release be called?\n   Answer: (no answer)');
});

test('happy path (PreToolUse hook): interrupt, idle, model, message - in this order; the form leaves the queue without an expired card', async () => {
  const { a, calls, preToolUse, resolved } = setup('m-1');
  const { id, out } = await preToolUse();
  const r = await a.permissionsRespond({ id, decision: 'allow', answers: ['2', '1,3', 'release-notes edition'], notes: ['keep it simple for now'], model: 'sonnet' });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'resent');
  assert.equal(r.model, 'sonnet');
  assert.deepEqual(r.steps.map((x: any) => [x.step, x.ok]), [['interrupt', true], ['idle', true], ['model', true], ['message', true]]);
  assert.deepEqual(calls, ['escape', 'model:sonnet', `send:${EXPECTED}`]);
  assert.equal((await out).output, null, 'the hook got no decision: the turn did not continue');
  assert.equal(a.queue.get(id), undefined);
  assert.equal(a.queue.expiredFor('m-1'), null, 'no "answer in the terminal" card');
  assert.equal(resolved.find(x => x.id === id)?.by, 'answer-on-model');
  await assert.rejects(a.permissionsRespond({ id, decision: 'allow', answers: ['1'] }), (e: any) => e.code === ERR.NOT_FOUND, 'not answerable twice');
});

test('happy path (PermissionRequest with the dialog in the terminal): the closed dialog confirms the interrupt', async () => {
  const { a, calls, permissionRequest } = setup('m-2', { dialogClosesOnInterrupt: true });
  const { id, result } = permissionRequest();
  const r = await a.permissionsRespond({ id, decision: 'allow', answers: ['1'], model: 'claude-sonnet-5-5' });
  assert.equal(r.mode, 'resent');
  assert.equal(calls[0], 'escape');
  assert.equal(calls[1], 'model:claude-sonnet-5-5');
  assert.match(calls[2], /^send:Answers to your questions[\s\S]*Answer: Postgres/);
  assert.equal(await result, null, 'the hook ends without a decision');
  assert.equal(a.queue.expiredFor('m-2'), null);
});

test('interrupt fails: nothing else is done, the form stays open and answerable', async () => {
  const { a, calls, preToolUse } = setup('m-3', { hookEndsOnInterrupt: false });
  const { id, out } = await preToolUse();
  await assert.rejects(a.permissionsRespond({ id, decision: 'allow', answers: ['1'], model: 'sonnet' }), (e: any) => e.code === ERR.INTERRUPT_FAILED && e.data.steps[0].step === 'interrupt' && e.data.steps[0].ok === false);
  assert.deepEqual(calls, ['escape']);
  assert.ok(a.queue.get(id), 'still pending');
  assert.equal(a.answeringOnModel.has(id), false);
  // the usual answer still works afterwards
  const r = await a.permissionsRespond({ id, decision: 'allow', answers: ['1'] });
  assert.equal(r.ok, true);
  assert.equal((await out).output.hookSpecificOutput.permissionDecision, 'allow');
});

test('a second answer while the form is being answered on another model is refused', async () => {
  const { a, preToolUse } = setup('m-4', { idleAfterMs: 150 });
  const { id } = await preToolUse();
  const first = a.permissionsRespond({ id, decision: 'allow', answers: ['1'], model: 'sonnet' });
  await sleep(1);
  await assert.rejects(a.permissionsRespond({ id, decision: 'allow', answers: ['2'] }), (e: any) => e.code === ERR.STATE || e.code === ERR.NOT_FOUND);
  assert.equal((await first).mode, 'resent');
});

test('model not in the menu: the answers go on the current model (resent-same-model)', async () => {
  const { a, calls, preToolUse } = setup('m-5', { modelResult: { requested: 'claude-x-9', verified: false, needsRestart: true, reason: 'model claude-x-9 is not in the menu (Default, Opus, Sonnet) - restart with --model' } });
  const { id } = await preToolUse();
  const r = await a.permissionsRespond({ id, decision: 'allow', answers: ['1'], model: 'claude-x-9' });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'resent-same-model');
  const m = r.steps.find((x: any) => x.step === 'model');
  assert.equal(m.ok, false);
  assert.match(m.detail, /not in the menu/);
  assert.equal(r.steps.find((x: any) => x.step === 'message').ok, true);
  assert.equal(calls.length, 3);
});

test('idle timeout: no keys for the model, the answers are still tried on the current model', async () => {
  const { a, calls, preToolUse } = setup('m-6', { idleAfterMs: 5000 });
  const { id } = await preToolUse();
  const r = await a.permissionsRespond({ id, decision: 'allow', answers: ['1'], model: 'sonnet' });
  assert.equal(r.mode, 'resent-same-model');
  assert.deepEqual(r.steps.map((x: any) => [x.step, x.ok]), [['interrupt', true], ['idle', false], ['model', false], ['message', true]]);
  assert.match(r.steps[1].detail, /not idle within/);
  assert.deepEqual(calls.map(c => c.split(':')[0]), ['escape', 'send'], 'no /model typed into a busy screen');
});

test('message send fails after the interrupt: ANSWER_NOT_SENT with the composed text', async () => {
  const { a, preToolUse } = setup('m-7', { sendFails: true });
  const { id } = await preToolUse();
  await assert.rejects(a.permissionsRespond({ id, decision: 'allow', answers: ['2', '1,3', 'release-notes edition'], notes: ['keep it simple for now'], model: 'sonnet' }),
    (e: any) => e.code === ERR.ANSWER_NOT_SENT && e.data.message === EXPECTED && e.data.steps.at(-1).step === 'message' && e.data.steps.at(-1).ok === false);
  assert.equal(a.queue.get(id), undefined, 'the form is gone (the turn was interrupted)');
});

test('a queued model change is replaced by this one; the rest of the queue stays', async () => {
  const { a, sess, preToolUse } = setup('m-8');
  const { id } = await preToolUse();
  await a.sessionsSet({ sessionId: 'm-8', model: 'haiku', effort: 'high' }); // queued: the session waits on the form
  assert.deepEqual(a.states.get('m-8').pendingSet.changes, { model: 'haiku', effort: 'high' });
  const r = await a.permissionsRespond({ id, decision: 'allow', answers: ['1'], model: 'sonnet' });
  assert.equal(r.mode, 'resent');
  assert.deepEqual(a.states.get('m-8').pendingSet.changes, { effort: 'high' });
  assert.equal(sess.state, 'idle');
});

test('a draft in the input box is cleared before /model and returned', async () => {
  const { a, calls, preToolUse } = setup('m-9', { draft: 'half a thought' });
  const { id } = await preToolUse();
  const r = await a.permissionsRespond({ id, decision: 'allow', answers: ['1'], model: 'sonnet' });
  assert.equal(r.draft, 'half a thought');
  assert.deepEqual(calls.slice(0, 3), ['escape', 'clear-draft', 'model:sonnet']);
});

test('model on a non-form permission request, a deny, or a session of another tool is refused (400 PARAMS), nothing typed', async () => {
  const { a, calls } = setup('m-10');
  const { id } = a.queue.add({ event: 'PermissionRequest', sessionId: 'm-10', cwd: '/tmp', toolName: 'Bash', toolInput: { command: 'ls' }, suggestions: null, permissionMode: 'default' }, 60_000);
  await assert.rejects(a.permissionsRespond({ id, decision: 'allow', model: 'sonnet' }), (e: any) => e.code === ERR.PARAMS && /only with a question form of a Claude Code session/.test(e.message));
  const q = a.queue.add({ event: 'PermissionRequest', sessionId: 'm-10', cwd: '/tmp', toolName: 'AskUserQuestion', toolInput: ASK, suggestions: null, permissionMode: 'default' }, 60_000);
  await assert.rejects(a.permissionsRespond({ id: q.id, decision: 'deny', message: 'no', model: 'sonnet' }), (e: any) => e.code === ERR.PARAMS);
  await assert.rejects(a.permissionsRespond({ id: q.id, decision: 'allow', answers: ['1'], model: 'bad;model' }), (e: any) => e.code === ERR.PARAMS);
  const other = setup('m-11', { tool: 'antigravity' });
  const q2 = other.a.queue.add({ event: 'PermissionRequest', sessionId: 'm-11', cwd: '/tmp', toolName: 'AskUserQuestion', toolInput: ASK, suggestions: null, permissionMode: 'default' }, 60_000);
  await assert.rejects(other.a.permissionsRespond({ id: q2.id, decision: 'allow', answers: ['1'], model: 'sonnet' }), (e: any) => e.code === ERR.PARAMS);
  assert.deepEqual(calls, []);
  assert.deepEqual(other.calls, []);
  assert.ok(a.queue.get(q.id) && other.a.queue.get(q2.id), 'still pending');
});

test('without model nothing changes: the hook gets the answers, no keys', async () => {
  const { a, calls, preToolUse } = setup('m-12');
  const { id, out } = await preToolUse();
  const r = await a.permissionsRespond({ id, decision: 'allow', answers: ['2'] });
  assert.equal(r.ok, true);
  const o = (await out).output;
  assert.equal(o.hookSpecificOutput.permissionDecision, 'allow');
  assert.equal(o.hookSpecificOutput.updatedInput.answers['Which database should the app use?'], 'SQLite');
  assert.deepEqual(calls, []);
});

test('a hook that ends on its own (not during an answer on another model) still leaves the expired card', async () => {
  const { a, preToolUse } = setup('m-13');
  const { id, end } = await preToolUse();
  end();
  assert.equal(a.queue.get(id), undefined);
  assert.equal(a.queue.expiredFor('m-13')?.id, id);
});
