// Agent dispatch with the Codex adapter (protocol 3): sessions.list with tools, routing of session methods by tool,
// Codex approvals through permissions.*, methods not available for Codex threads, codex.* methods.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCodexHome, DESKTOP_ID, SUB_ID, CLI_ID } from './codex-fixtures.mjs';

const root = mkdtempSync(join(tmpdir(), 'longhall-codex-agent-'));
process.env.LONGHALL_STATE_DIR = join(root, 'state');
process.env.LONGHALL_CONFIG_DIR = join(root, 'config'); // no profiles of the machine running the test
process.env.LONGHALL_SOCK = join(root, 'state', 'agent.sock');
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.FAKE_CODEX_LOG = join(root, 'fake.log');
mkdirSync(join(root, 'claude', 'sessions'), { recursive: true });
const home = join(root, 'codex-home');
const cwd = join(root, 'proj');
mkdirSync(cwd, { recursive: true });
writeCodexHome(home, cwd);
const fakeBin = join(root, 'codex');
writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${join(dirname(fileURLToPath(import.meta.url)), 'fake-codex.mjs')}" "$@"\n`);
chmodSync(fakeBin, 0o755);

const { Agent, PROTOCOL_VERSION } = await import('../server.mjs');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const a = new Agent({ name: 'cx', directories: [], claudePath: '/bin/echo', tmuxPath: join(root, 'no-tmux'), nodePath: process.execPath, permissionWaitSec: 5, hooksSettings: '/x', rolesDir: '/x', roleMode: 'append', codex: { enabled: true, path: fakeBin, home, appServer: 'dedicated', listHours: 24, idleStopMin: 1 } });
const call = (m: string, p: any = {}) => a.dispatch(null, m, p);

test('machine.info reports protocol 7, the Codex tool, the Antigravity CLI and routine sessions', async () => {
  const i = await call('machine.info');
  assert.equal(PROTOCOL_VERSION, 7);
  assert.equal(i.protocol, 7);
  assert.ok(i.features.includes('codex') && i.features.includes('mcp') && i.features.includes('antigravity') && i.features.includes('agy-sessions') && i.features.includes('routine-sessions'));
  assert.equal(typeof i.tools.antigravity.installed, 'boolean');
  assert.equal(typeof i.tools.antigravity.cli.installed, 'boolean');
  assert.equal(i.tools.codex.installed, true);
  assert.equal(i.tools.codex.version, '0.166.0-test');
});

test('sessions.list: Codex threads only when asked for (older servers see Claude sessions only)', async () => {
  const plain = await call('sessions.list', {});
  assert.ok(!plain.some((s: any) => s.tool === 'codex'));
  const both = await call('sessions.list', { tools: ['claude', 'codex'] });
  const ids = both.filter((s: any) => s.tool === 'codex').map((s: any) => s.sessionId);
  assert.ok(ids.includes(DESKTOP_ID) && !ids.includes(SUB_ID), 'Codex subagent threads are not listed (0.15.4)');
  const only = await call('sessions.list', { tools: ['codex'] });
  assert.ok(only.every((s: any) => s.tool === 'codex'));
});

test('session methods route by tool; Codex-only limits', async () => {
  const s = await call('sessions.get', { sessionId: DESKTOP_ID });
  assert.equal(s.tool, 'codex');
  const byPrefix = await call('sessions.get', { sessionId: DESKTOP_ID.slice(0, 8) });
  assert.equal(byPrefix.sessionId, DESKTOP_ID);
  const byName = await call('sessions.get', { sessionId: 'Synthetic desktop thread' });
  assert.equal(byName.sessionId, DESKTOP_ID);
  const h = await call('sessions.history', { sessionId: DESKTOP_ID, limit: 5 });
  assert.equal(h.tool, 'codex');
  assert.equal(h.entries.length, 5);
  const u = await call('sessions.usage', { sessionId: DESKTOP_ID });
  assert.equal(u.tool, 'codex');
  assert.equal(u.codex.total.total, 3090);
  const d = await call('sessions.dialog', { sessionId: DESKTOP_ID });
  assert.equal(d.dialog, null);
  for (const [m, p] of [['sessions.set', { effort: 'low' }], ['sessions.restart', { confirm: true }], ['sessions.kill', {}], ['sessions.capture', {}], ['sessions.answerDialog', { dialogId: 'x', key: '1' }]] as [string, any][]) {
    await assert.rejects(call(m, { sessionId: DESKTOP_ID, ...p }), /Codex/, m);
  }
  await assert.rejects(call('sessions.send', { sessionId: DESKTOP_ID, text: 'hello' }), /not started by Longhall/);
});

test('sessions.create with tool codex, approval through permissions.respond, codex.* methods', async () => {
  const r = await call('sessions.create', { recipe: { tool: 'codex', cwd, model: 'fake-small', effort: 'low', sandbox: 'read-only', approvalPolicy: 'untrusted' }, prompt: 'APPROVAL please' });
  assert.equal(r.tool, 'codex');
  let req: any = null;
  for (let i = 0; i < 100 && !req; i++) { req = (await call('permissions.list')).find((x: any) => x.sessionId === r.sessionId); if (!req) await sleep(30); }
  assert.ok(req, 'Codex approval listed as a permission request');
  assert.equal(req.event, 'CodexApproval');
  const out = await call('permissions.respond', { id: req.id, decision: 'allow_always' });
  assert.deepEqual(out.output, { decision: 'acceptForSession' });
  // 0.15.2: sessions.set on a thread Longhall started (feature codex-set): stored, applied with the next turn
  assert.ok((await call('machine.info')).features.includes('codex-set'));
  const set = await call('sessions.set', { sessionId: r.sessionId, sandbox: 'workspace-write', approvalPolicy: 'on-request' });
  assert.deepEqual([set.tool, set.appliesOnNextTurn, set.settings.sandbox, set.settings.approvalPolicy], ['codex', true, 'workspace-write', 'on-request']);
  assert.deepEqual((await call('sessions.get', { sessionId: r.sessionId })).codex.pending, { sandbox: 'workspace-write', approvalPolicy: 'on-request' });
  // 0.16.1: full access without asking is allowed (as in Codex Desktop)
  const full = await call('sessions.set', { sessionId: r.sessionId, approvalPolicy: 'never', sandbox: 'danger-full-access' });
  assert.deepEqual([full.settings.approvalPolicy, full.settings.sandbox], ['never', 'danger-full-access']);
  await call('sessions.set', { sessionId: r.sessionId, approvalPolicy: 'on-request', sandbox: 'workspace-write' });
  const st = await call('codex.status');
  assert.equal(st.installed, true);
  assert.equal(st.ownedThreads, 1);
  const lim = await call('codex.limits', {});
  assert.equal(lim.live.reading.primary.usedPercent >= 42, true);
  const models = await call('codex.models');
  assert.equal(models.models.length, 3);
  assert.ok(models.models.some((m: any) => m.id === 'gpt-6.2-astra'));
  // the rollout fixture is dated 2026-11-02: read the 7-day report as of a fixed day after it, not today
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-11-04T12:00:00Z');
  let rep: any;
  try { rep = await call('codex.usage', { days: 7 }); } finally { Date.now = realNow; }
  assert.ok(rep.threads.length >= 1);
  // plan limits (0.13.0): the live account read and the rollout token_count readings as generic readings
  // the rollout fixture is dated 2026-11-02 and readings look back at most 30 days: read as of a fixed day after it,
  // so the test does not depend on today's date
  (a as any).limits.now = () => Date.parse('2026-11-10T12:00:00Z');
  const lr = await call('limits.readings', { days: 30 });
  (a as any).limits.now = Date.now;
  const cx = lr.readings.filter((x: any) => x.provider === 'openai');
  assert.ok(cx.some((x: any) => x.source.kind === 'codex-appserver' && x.limitId === 'openai:codex:primary' && x.usedPct >= 42 && x.account), 'app-server reading with the hashed account');
  assert.ok(cx.some((x: any) => x.source.kind === 'codex-rollout' && x.usedPct === 75 && x.source.sessionId === DESKTOP_ID), 'rollout reading with its thread');
  assert.deepEqual(Object.keys(lr.probes).sort(), ['anthropic', 'google', 'openai']);
  const pr = await call('limits.probe', { provider: 'openai' });
  assert.deepEqual([pr.status, pr.ran], ['ok', true]);
  assert.ok(pr.readings.every((x: any) => x.source.kind === 'codex-appserver'));
  assert.equal((await call('limits.probe', { provider: 'openai' })).status, 'too-soon');
  await assert.rejects(call('limits.probe', {}), /provider/);
});

test('0.16.1: close, restart and clear a Longhall Codex thread (feature codex-control)', async () => {
  assert.ok((await call('machine.info')).features.includes('codex-control'));
  const r = await call('sessions.create', { recipe: { tool: 'codex', cwd, name: 'ctl', model: 'fake-small', effort: 'low', sandbox: 'workspace-write', approvalPolicy: 'on-request' } });
  // close: unloaded (thread/unsubscribe), state ended, recipe kept
  const k = await call('sessions.kill', { sessionId: r.sessionId });
  assert.equal(k.closed, true);
  assert.equal((await call('sessions.get', { sessionId: r.sessionId })).state, 'ended');
  // restart: resumed with the recipe settings, no longer ended
  const rs = await call('sessions.restart', { sessionId: r.sessionId, changes: { effort: 'high' } });
  assert.equal(rs.restarted, true);
  assert.equal(rs.settings.effort, 'high');
  const firstRestart = (await call('sessions.get', { sessionId: r.sessionId })).codex.restartedAt;
  assert.ok(firstRestart);
  const nextRestart = call('sessions.restart', { sessionId: r.sessionId });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await call('sessions.get', { sessionId: r.sessionId })).codex.restarting, true);
  await assert.rejects(call('sessions.send', { sessionId: r.sessionId, text: 'during restart' }), /restarting/);
  await nextRestart;
  const ready = await call('sessions.get', { sessionId: r.sessionId });
  assert.ok(ready.codex.restartedAt > firstRestart);
  assert.equal(ready.codex.restarting, false);
  assert.equal(ready.codex.loaded, true);
  assert.notEqual((await call('sessions.get', { sessionId: r.sessionId })).state, 'ended');
  // clear: a new thread with the same settings and name, the old one closed
  const c = await call('sessions.clear', { sessionId: r.sessionId });
  assert.ok(c.newSessionId && c.newSessionId !== r.sessionId);
  const n = await call('sessions.get', { sessionId: c.newSessionId });
  assert.equal(n.cleared.from, r.sessionId);
  assert.deepEqual([n.recipe.cwd, n.recipe.name, n.recipe.sandbox, n.recipe.effort], [r.cwd || n.recipe.cwd, 'ctl', 'workspace-write', 'high']);
  assert.equal((await call('sessions.get', { sessionId: r.sessionId })).state, 'ended');
  await call('sessions.kill', { sessionId: c.newSessionId });
});

test('0.17.3: renaming a Longhall Codex thread (thread/name/set when loaded, session_index otherwise); other threads stay read-only', async () => {
  assert.ok((await call('machine.info')).features.includes('codex-rename'));
  const r = await call('sessions.create', { recipe: { tool: 'codex', cwd, name: 'before', model: 'fake-small', effort: 'low', sandbox: 'workspace-write', approvalPolicy: 'on-request' } });
  const x = await call('sessions.rename', { sessionId: r.sessionId, name: 'after the rename' });
  assert.deepEqual([x.name, x.verified, x.applied], ['after the rename', true, 'app-server']);
  assert.match(readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8'), /"thread\/name\/set".*after the rename/);
  let s = await call('sessions.get', { sessionId: r.sessionId });
  assert.deepEqual([s.name, s.recipe.name], ['after the rename', 'after the rename']);
  // closed (not loaded): the name goes to session_index.jsonl like Codex writes it
  await call('sessions.kill', { sessionId: r.sessionId });
  const y = await call('sessions.rename', { sessionId: r.sessionId, name: 'closed one' });
  assert.equal(y.applied, 'index');
  assert.match(readFileSync(join(home, 'session_index.jsonl'), 'utf8').trim().split('\n').pop()!, new RegExp(`"id":"${r.sessionId}","thread_name":"closed one"`));
  s = await call('sessions.get', { sessionId: r.sessionId });
  assert.deepEqual([s.name, s.state], ['closed one', 'ended']);
  assert.equal((await call('sessions.rename', { sessionId: r.sessionId, dismiss: true })).dismissed, true);
  await assert.rejects(call('sessions.rename', { sessionId: DESKTOP_ID, name: 'nope' }), /not started by Longhall/);
});

test('0.16.3: the event log of a Longhall thread in place of a terminal (sessions.capture, feature codex-log)', async () => {
  assert.ok((await call('machine.info')).features.includes('codex-log'));
  const r = await call('sessions.create', { recipe: { tool: 'codex', cwd, name: 'log', model: 'fake-small', effort: 'low', sandbox: 'workspace-write', approvalPolicy: 'untrusted' }, prompt: 'APPROVAL for the log' });
  let req: any = null;
  for (let i = 0; i < 100 && !req; i++) { req = (await call('permissions.list')).find((x: any) => x.sessionId === r.sessionId); if (!req) await sleep(30); }
  assert.ok(req);
  await call('permissions.respond', { id: req.id, decision: 'allow' });
  let screen = '';
  for (let i = 0; i < 100 && !/turn completed/.test(screen); i++) { screen = (await call('sessions.capture', { sessionId: r.sessionId })).screen; if (!/turn completed/.test(screen)) await sleep(30); }
  for (const re of [/^\[\d{4}-\d{2}-\d{2}\]$/m, /thread started by Longhall/, /message sent: APPROVAL for the log/, /turn started/, /approval asked: \$ touch x - May I create x\?/, /approval answered in the panel: allowed/, /turn completed/]) assert.match(screen, re);
  await call('sessions.kill', { sessionId: r.sessionId });
  assert.match((await call('sessions.capture', { sessionId: r.sessionId })).screen, /closed in Longhall/);
});

// the dedicated Codex app-server of the agent under test is stopped once, after every test (its idle timer kept the
// runner alive, and stopping it between tests raced the next test's start)
after(() => { a.codex.stop(); });

test('0.17.4: taking over a thread of another client (confirm): resumed in the Longhall app-server with its own settings, then a Longhall thread', async () => {
  assert.ok((await call('machine.info')).features.includes('session-takeover'));
  await assert.rejects(call('sessions.restart', { sessionId: DESKTOP_ID, takeover: true }), /confirm/);
  await assert.rejects(call('sessions.restart', { sessionId: DESKTOP_ID, takeover: true, confirm: true }), /working in Codex Desktop/);
  await assert.rejects(call('sessions.restart', { sessionId: SUB_ID, takeover: true, confirm: true }), /subagent/);
  const before = await call('sessions.get', { sessionId: CLI_ID });
  assert.equal(before.managed, false);
  const r = await call('sessions.restart', { sessionId: CLI_ID, takeover: true, confirm: true });
  assert.deepEqual([r.takenOver, r.from], [true, before.codex.owner]);
  assert.match(readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8'), new RegExp(`"thread/resume".*${CLI_ID}`));
  const s = await call('sessions.get', { sessionId: CLI_ID });
  assert.deepEqual([s.managed, s.writable, s.codex.owner, s.recipe.takenOver.from], [true, true, 'longhall', before.codex.owner]);
  assert.deepEqual([s.recipe.sandbox, s.recipe.approvalPolicy, s.recipe.model], ['read-only', 'never', 'gpt-old']);
  // now the panel actions work on it; a second takeover is a plain restart
  assert.equal((await call('sessions.restart', { sessionId: CLI_ID, takeover: true, confirm: true })).restarted, true);
  assert.equal((await call('sessions.kill', { sessionId: CLI_ID })).closed, true);
});


test('follow-ups steer once, protect approvals, and never replay a completion race or unknown outcome', async () => {
  const made = await call('sessions.create', { recipe: { tool: 'codex', cwd, name: 'Follow-up test', sandbox: 'read-only', approvalPolicy: 'on-request' }, prompt: 'HANG' });
  const sessionId = made.sessionId;
  const entries = () => readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(x => x.params?.threadId === sessionId);
  await sleep(100);
  const live = (a.codex as any).live.get(sessionId);
  const activeTurnId = live.turnId; live.turnId = null;
  await assert.rejects(call('sessions.send', { sessionId, text: 'missing turn id', force: true }), /turn id is not available/);
  assert.equal(entries().filter(x => x.method === 'turn/start').length, 1);
  live.turnId = activeTurnId;
  const steered = await call('sessions.send', { sessionId, text: 'one follow-up' });
  assert.equal(steered.steered, true);
  assert.equal(entries().filter(x => x.method === 'turn/steer').length, 1);
  assert.equal(entries().filter(x => x.method === 'turn/start').length, 1);
  await assert.rejects(call('sessions.send', { sessionId, text: 'STEER_UNKNOWN', force: true }), /unknown/);
  assert.equal(entries().filter(x => x.method === 'turn/start').length, 1);
  await assert.rejects(call('sessions.send', { sessionId, text: 'FINISH_BEFORE_STEER', force: true }), /rejected the follow-up/);
  assert.equal(entries().filter(x => x.method === 'turn/start').length, 1, 'completion race never replays');
  await sleep(50);
  const next = await call('sessions.send', { sessionId, text: 'APPROVAL', force: true });
  assert.ok(next.turnId);
  await sleep(100);
  const count = entries().length;
  await assert.rejects(call('sessions.send', { sessionId, text: 'not an approval answer', force: true }), /waiting for the user/);
  assert.equal(entries().length, count, 'no steer or turn reaches an approval');
  await call('sessions.kill', { sessionId });
});


test('native Codex images: upload ownership, start, steer and decision protection', async () => {
  const r = await call('sessions.create', { recipe: { tool: 'codex', cwd, sandbox: 'read-only', approvalPolicy: 'on-request' } });
  const sessionId = r.sessionId;
  const image = await call('sessions.upload', { sessionId, mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVv0AAAAASUVORK5CYII=' });
  const entries = () => readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(x => x.params?.threadId === sessionId && ['turn/start', 'turn/steer'].includes(x.method));
  await call('sessions.send', { sessionId, text: 'HANG inspect', images: [image.path] });
  await sleep(100);
  assert.deepEqual(entries().at(-1).params.input, [{ type: 'text', text: 'HANG inspect', text_elements: [] }, { type: 'localImage', path: image.path }]);
  assert.equal((await call('sessions.send', { sessionId, text: '', images: [image.path], force: true })).steered, true);
  assert.deepEqual(entries().at(-1).params.input, [{ type: 'localImage', path: image.path }]);
  const count = entries().length;
  await assert.rejects(call('sessions.send', { sessionId, text: 'bad path', images: [join(root, 'fake.log')], force: true }), /not uploaded/);
  const other = await call('sessions.create', { recipe: { tool: 'codex', cwd, sandbox: 'read-only', approvalPolicy: 'on-request' } });
  await assert.rejects(call('sessions.send', { sessionId: other.sessionId, text: '', images: [image.path] }), /not uploaded/);
  await assert.rejects(call('sessions.upload', { sessionId: DESKTOP_ID, mediaType: 'image/png', data: 'AA==' }), /Only writable/);
  (a.codex as any).live.get(sessionId).flags = ['waitingOnUserInput'];
  await assert.rejects(call('sessions.send', { sessionId, text: '', images: [image.path], force: true }), /waiting for the user/);
  assert.equal(entries().length, count);
  (a.codex as any).live.get(sessionId).flags = [];
  const adapter = a.codex as any;
  const ensure = adapter.ensureLoaded;
  adapter.ensureLoaded = async () => { throw new Error('offline'); };
  try { await assert.rejects(call('sessions.send', { sessionId, text: 'image must not fall back', images: [image.path], force: true }), /images not sent/); }
  finally { adapter.ensureLoaded = ensure; }
  unlinkSync(image.path); symlinkSync(join(root, 'fake.log'), image.path);
  await assert.rejects(call('sessions.send', { sessionId, text: '', images: [image.path], force: true }), /not uploaded/);
  unlinkSync(image.path);
  await assert.rejects(call('sessions.send', { sessionId, text: '', images: [image.path], force: true }), /attach it again/);
  assert.equal(entries().length, count);
  await call('sessions.kill', { sessionId });
  await call('sessions.kill', { sessionId: other.sessionId });
});

for (const kind of ['ELICITATION', 'USER_INPUT']) test(`Codex ${kind} stays pending until answered in the panel`, async () => {
  const r = await call('sessions.create', { recipe: { tool: 'codex', cwd }, prompt: kind });
  await sleep(150);
  const req = (await call('permissions.list')).find((q: any) => q.sessionId === r.sessionId)!;
  assert.ok(req);
  assert.equal(req.event, kind === 'ELICITATION' ? 'CodexElicitation' : 'CodexInput');
  await assert.rejects(call('sessions.send', { sessionId: r.sessionId, text: 'not an answer' }), /waiting for the user/);
  await assert.rejects(call('permissions.respond', { id: req.id, decision: 'allow' }), /JSON object|Answer every/);
  await call('permissions.respond', { id: req.id, decision: 'allow', ...(kind === 'ELICITATION' ? { updatedInput: { confirmed: true } } : { answers: ['Proceed'] }) });
  await sleep(150);
  const rows = readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const answer = rows.filter(x => x.method === kind + '-response').pop().result;
  assert.deepEqual(answer, kind === 'ELICITATION' ? { action: 'accept', content: { confirmed: true } } : { answers: { choice: { answers: ['Proceed'] } } });
  await call('sessions.kill', { sessionId: r.sessionId });
});

for (const kind of ['ELICITATION', 'USER_INPUT']) test(`Codex ${kind} can be denied without choosing an answer`, async () => {
  const r = await call('sessions.create', { recipe: { tool: 'codex', cwd }, prompt: kind });
  await sleep(150);
  const req = (await call('permissions.list')).find((q: any) => q.sessionId === r.sessionId)!;
  await call('permissions.respond', { id: req.id, decision: 'deny', message: 'Change the scope first' });
  await sleep(150);
  const rows = readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const answer = rows.filter(x => x.method === kind + '-response').pop().result;
  if (kind === 'ELICITATION') assert.deepEqual(answer, { action: 'decline', content: null });
  else assert.deepEqual(answer, { answers: { choice: { answers: ['The user declined this form. Change the scope first'] } } });
  await call('sessions.kill', { sessionId: r.sessionId });
});
