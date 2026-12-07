// Codex tool adapter (0.11.0): rollout normalization, history paging, tail state, usage, rate limits, thread
// inventory, binary resolution, and control through a fake app-server (synthetic data only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, readFileSync, existsSync, appendFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCodexHome, DESKTOP_ID, SUB_ID, CLI_ID } from './codex-fixtures.mjs';
import { fileCtx, normalizeCodex, readCodexImage, readCodexHistory, tailState, rolloutUsage, normalizeLimit, readMeta, keepCodex, TAIL_BYTES } from '../codex/rollout.mjs';
import { listRollouts, threadNames, findRollout } from '../codex/threads.mjs';
import { resolveCodexBinary } from '../codex/bin.mjs';
import { CodexAdapter, codexConfig, validateCodexRecipe, turnOverrides, sandboxPolicyOf, DEFAULT_LIST_HOURS } from '../codex/adapter.mjs';
import { PermissionQueue } from '../permissions.mjs';

const root = mkdtempSync(join(tmpdir(), 'longhall-codex-'));
const home = join(root, 'codex-home');
const cwd = join(root, 'proj');

test('native pasted images keep their ordinals and bytes after the upload expires', () => {
  const png = 'iVBORw0KGgo=';
  const content = [{ type: 'input_text', text: 'Compare the screenshots' },
    ...[1, 2, 3, 4].flatMap(n => [{ type: 'input_text', text: '<image name=[Image #' + n + '] path="/expired/screenshot.png">' },
      { type: 'input_image', image_url: 'data:image/png;base64,' + png }, { type: 'input_text', text: '</image>' }])];
  const raw = { type: 'response_item', payload: { role: 'user', type: 'message', content } };
  const path = join(root, 'images.jsonl');
  writeFileSync(path, JSON.stringify(raw) + '\n');
  const entry = normalizeCodex(raw, 1);
  assert.deepEqual(entry.blocks, [{ kind: 'text', text: 'Compare the screenshots' },
    ...[0, 1, 2, 3].map(n => ({ kind: 'image', n, mediaType: 'image/png' }))]);
  for (let n = 0; n < 4; n++) assert.deepEqual(readCodexImage(path, 1, n), { mediaType: 'image/png', data: png });
  assert.equal(readCodexImage(path, 1, 4), null);
  assert.equal(readCodexImage(path, 2, 0), null);
});

test('async AgentMessage questions survive normal history filtering; accepted is not an answer', () => {
  const q = { type: 'AgentMessage', id: 'call_synthetic_question', delivery: 'async', phase: 'final_answer', content: [{ type: 'Text', text: 'Which scope?' }], questions: [{ title: 'Which scope?', options: ['Local only', 'Defer'] }, { title: 'Any constraints?', options: null }] };
  const e = normalizeCodex({ type: 'event_msg', payload: { type: 'item_completed', item: q } }, 1);
  assert.equal(keepCodex(e), true);
  assert.equal(e.type, 'assistant');
  assert.deepEqual(e.blocks, [{ kind: 'async_question', id: q.id, questions: [{ title: 'Which scope?', options: ['Local only', 'Defer'] }, { title: 'Any constraints?', options: [] }] }]);
  const sync = normalizeCodex({ type: 'event_msg', payload: { type: 'item_completed', item: { ...q, delivery: null } } }, 2);
  assert.equal(keepCodex(sync), false, 'ordinary AgentMessage duplicate stays hidden');
  const plain = normalizeCodex({ type: 'event_msg', payload: { type: 'item_completed', item: { ...q, questions: null } } }, 3);
  assert.deepEqual(plain.blocks, [{ kind: 'text', text: 'Which scope?' }]);
  const bad = normalizeCodex({ type: 'event_msg', payload: { type: 'item_completed', item: { ...q, questions: [null, {}, { title: 'Safe?', options: [null, 1, 'Yes'] }] } } }, 4);
  assert.deepEqual(bad.blocks, [{ kind: 'async_question', id: q.id, questions: [{ title: 'Safe?', options: ['Yes'] }] }]);
});
test('session inventory counts outstanding asynchronous forms across turns and clears only the answered ID', () => {
  const path = join(root, 'question-index.jsonl');
  const append = (data: any) => appendFileSync(path, JSON.stringify(data) + '\n');
  const form = (id: string) => append({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id, delivery: 'async', questions: [{ title: 'Which scope?' }] } } });
  const answer = (id: string, role: string) => append({ type: 'response_item', payload: { type: 'message', role, content: [{ type: 'input_text', text: 'Answer to Codex question ' + JSON.stringify(id) + '\n\nDeclined' }] } });
  form('first'); form('first'); form('second');
  append({ type: 'event_msg', payload: { type: 'task_complete' } });
  answer('first', 'assistant');
  assert.deepEqual([...fileCtx(path).openQuestions.keys()], ['first', 'second']);
  answer('second', 'user');
  assert.deepEqual([...fileCtx(path).openQuestions.keys()], ['first']);
  const wrapped = (first: string) => append({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '[Longhall: 2 messages from other sessions, collected by the hub and delivered together - handle them in this one turn; 1 marked fyi need no action]\n\n--- 1/2 (message) ---\n' + first + '\n\n--- 2/2 (fyi) ---\nAnswer to Codex question "first"' }] } });
  wrapped('unrelated');
  assert.deepEqual([...fileCtx(path).openQuestions.keys()], ['first'], 'FYI text cannot close the question');
  wrapped('Answer to Codex question "first"\n\nAnswer: Done');
  const last = readCodexHistory(path, { limit: 1 }).entries[0];
  assert.equal(last.blocks.length, 3, 'the panel gets a standalone answer block and retains the FYI');
  assert.equal(fileCtx(path).openQuestions.size, 0);
});
test('Desktop answers resolve the corresponding form after every part is answered', () => {
  const path = join(root, 'desktop-answers.jsonl');
  const append = (data: unknown) => appendFileSync(path, JSON.stringify(data) + '\n');
  append({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'form', delivery: 'async', questions: [{ title: 'One?' }, { title: 'Two?' }] } } });
  const answer = (index: number, question: string, role = 'user') => {
    const row = { questionItemId: JSON.stringify(['request_user_input_async', 'form', index]), question, answer: 'Chosen' };
    append({ type: 'response_item', payload: { type: 'message', role, content: [{ type: 'input_text', text: '<send_user_message_question_reply>' + JSON.stringify([row]) + '</send_user_message_question_reply>' }] } });
  };
  answer(0, 'One?'); answer(0, 'One?'); answer(1, 'Wrong title'); answer(1, 'Two?', 'assistant');
  assert.ok(fileCtx(path).openQuestions.has('form'));
  answer(1, 'Two?');
  assert.equal(fileCtx(path).openQuestions.size, 0);
  assert.deepEqual(readCodexHistory(path, { limit: 1 }).entries[0].blocks, [{ kind: 'text', text: 'Two?\nAnswer: Chosen' }]);
});
mkdirSync(cwd, { recursive: true });
const files = writeCodexHome(home, cwd);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 5000) { const t0 = Date.now(); while (!pred()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await sleep(25); } }

test('normalize: messages, context, reasoning summaries, tool calls and outputs', () => {
  const h = readCodexHistory(files.desktop, { limit: 500 });
  const kinds = h.entries.map(e => `${e.type}:${e.rawType}`);
  // developer prompt, AGENTS.md context and world_state are hidden by default
  assert.ok(!h.entries.some(e => e.rawType === 'world_state' || e.rawType === 'response_item:message:developer'));
  const ctx = h.entries.find(e => e.type === 'user' && e.blocks.some(b => b.kind === 'text' && b.text.startsWith('# AGENTS.md')));
  assert.equal(ctx?.isMeta, true, 'harness context is a meta user entry');
  const user = h.entries.find(e => e.type === 'user' && !e.isMeta && e.blocks[0]?.kind === 'text');
  assert.equal((user!.blocks[0] as any).text, 'List the files please');
  const think = h.entries.find(e => e.blocks.some(b => b.kind === 'thinking'));
  assert.equal((think!.blocks[0] as any).text, '**Planning the listing**');
  assert.equal(think!.model, 'gpt-test-1', 'model from the preceding turn_context');
  // empty reasoning (encrypted only) is noise
  assert.equal(h.entries.filter(e => e.blocks.some(b => b.kind === 'thinking')).length, 1);
  // code mode call + its output as a tool result in a user entry
  const exec = h.entries.find(e => e.blocks.some(b => b.kind === 'tool_use' && b.name === 'exec'));
  assert.deepEqual((exec!.blocks[0] as any).input, { code: 'text(await tools.exec_command({cmd:"ls"}))' });
  const out = h.entries.find(e => e.type === 'user' && e.blocks[0]?.kind === 'tool_result' && (e.blocks[0] as any).toolUseId === 'call_a');
  assert.match((out!.blocks[0] as any).content, /a\.txt/);
  // app-server items: commands with output, a declined command marked as an error
  const cmds = h.entries.filter(e => e.blocks.some(b => b.kind === 'tool_use' && b.name === 'Bash'));
  assert.equal(cmds.length, 2, 'items carry the shell commands; exec_command function calls are duplicates when items exist');
  assert.deepEqual(cmds.map(e => (e.blocks[0] as any).input.command), ['ls', 'rm -rf build']);
  const declined = cmds[1].blocks[1] as any;
  assert.equal(declined.kind, 'tool_result');
  assert.equal(declined.isError, true);
  assert.match(declined.content, /declined/);
  assert.ok(h.entries.some(e => e.blocks.some(b => b.kind === 'tool_use' && b.name === 'mcp__drive__list_recent')));
  const patch = h.entries.find(e => e.blocks.some(b => b.kind === 'tool_use' && b.name === 'apply_patch'));
  assert.equal((patch!.blocks[0] as any).input.changes[0].path, `${cwd}/notes.md`);
  assert.ok(h.entries.some(e => e.blocks.some(b => b.kind === 'tool_use' && b.name === 'collaboration.spawn_agent')));
  const sub = h.entries.find(e => e.subtype === 'subagent');
  assert.equal((sub as any).subagent.threadId, SUB_ID);
  assert.ok(h.entries.some(e => e.type === 'system' && e.subtype === 'agent_message' && /\/root\/helper/.test(e.text || '')));
  const final = h.entries.find(e => e.type === 'assistant' && e.blocks.some(b => b.kind === 'text' && /two files/.test((b as any).text)));
  assert.ok(final, 'assistant message');
  assert.equal(h.entries.filter(e => e.type === 'assistant' && e.blocks.some(b => b.kind === 'text' && /two files/.test((b as any).text))).length, 1, 'AgentMessage item is a duplicate (technical)');
  // compaction and interruption markers
  assert.ok(h.entries.some(e => e.type === 'system' && e.subtype === 'compact_boundary'));
  assert.ok(h.entries.some(e => e.type === 'system' && e.subtype === 'turn_aborted' && e.text === 'Turn interrupted'));
  assert.ok(!kinds.includes('other:token_usage_record'));
});

test('normalize: technical entries only with includeNoise=tech, everything with true', () => {
  const tech = readCodexHistory(files.desktop, { limit: 500, includeNoise: 'tech' });
  assert.ok(tech.entries.some(e => e.rawType === 'session_meta' && /Codex Desktop/.test(e.text || '')));
  assert.ok(tech.entries.some(e => e.rawType === 'turn_context' && /gpt-test-1/.test(e.text || '')));
  assert.ok(tech.entries.some(e => e.rawType === 'event_msg:token_count' && e.usage));
  assert.ok(!tech.entries.some(e => e.rawType === 'world_state'));
  const all = readCodexHistory(files.desktop, { limit: 500, includeNoise: true });
  assert.ok(all.entries.some(e => e.rawType === 'world_state'));
  assert.equal(all.entries.length, all.totalLines);
});

test('history paging: last N, beforeLine, afterLine', () => {
  const last = readCodexHistory(files.desktop, { limit: 3 });
  assert.equal(last.entries.length, 3);
  const older = readCodexHistory(files.desktop, { limit: 3, beforeLine: last.entries[0].line });
  assert.ok(older.entries.every(e => e.line < last.entries[0].line));
  const after = readCodexHistory(files.desktop, { afterLine: 30, limit: 100 });
  assert.ok(after.entries.every(e => e.line > 30));
  assert.equal(after.nextLine, after.totalLines);
});

test('CLI rollout without app-server items: plain function calls are shown', () => {
  const h = readCodexHistory(files.cli, { limit: 100 });
  const sh = h.entries.find(e => e.blocks.some(b => b.kind === 'tool_use'));
  assert.equal((sh!.blocks[0] as any).name, 'Bash');
  assert.equal((sh!.blocks[0] as any).input.command, 'date');
  const res = h.entries.find(e => e.type === 'user' && e.blocks[0]?.kind === 'tool_result');
  assert.match((res!.blocks[0] as any).content, /Mon Nov/);
  const env = h.entries.find(e => e.type === 'user' && (e.blocks[0] as any)?.text?.startsWith('<environment_context>'));
  assert.equal(env?.isMeta, true);
});

test('tail state: open turn, model, usage and rate limit of the last token_count', () => {
  const t = tailState(files.desktop);
  assert.equal(t.turnOpen, true, 'turn-3 started without completion');
  assert.equal(t.model, 'gpt-test-2');
  assert.equal(t.effort, 'low');
  assert.equal(t.approvalPolicy, 'never');
  assert.equal(t.sandbox, 'danger-full-access');
  assert.equal(t.usage!.total.total, 3090);
  assert.equal(t.limit!.reading.primary!.usedPercent, 75);
  assert.equal(t.limit!.reading.planType, 'prolite');
  assert.equal(t.limit!.reading.primary!.resetsAt, new Date(1793890023 * 1000).toISOString());
  assert.equal(tailState(files.cli).turnOpen, false);
});

test('rollout usage: thread total and a time window (never mixed with Claude units)', () => {
  const all = rolloutUsage(files.desktop);
  assert.equal(all.total.total, 3090);
  assert.equal(all.requests, 2);
  const win = rolloutUsage(files.desktop, Date.UTC(2026, 10, 2, 9, 0, 30));
  assert.equal(win.window!.requests, 1);
  assert.equal(win.window!.tokens.total, 2040);
  assert.equal(win.window!.tokens.input, 2000);
});

test('limits: app-server camelCase and rollout snake_case normalize to the same shape', () => {
  const a = normalizeLimit({ limit_id: 'codex', primary: { used_percent: 93, window_minutes: 10080, resets_at: 1793890023 }, plan_type: 'prolite', credits: { has_credits: false, unlimited: false, balance: '0' } });
  const b = normalizeLimit({ limitId: 'codex', primary: { usedPercent: 93, windowDurationMins: 10080, resetsAt: 1793890023 }, planType: 'prolite', credits: { hasCredits: false, unlimited: false, balance: '0' } });
  assert.deepEqual(a, b);
  assert.equal(normalizeLimit(null), null);
});

test('threads: listing by mtime, names from session_index (last wins), subagent parent, meta without base instructions', () => {
  const recent = listRollouts(home, Date.now() - 3600e3);
  assert.deepEqual(recent.map(f => f.id).sort(), [DESKTOP_ID, SUB_ID].sort());
  const day = listRollouts(home, Date.now() - 24 * 3600e3);
  assert.equal(day.length, 3);
  assert.equal(threadNames(home).get(DESKTOP_ID)?.name, 'Synthetic desktop thread');
  const m = readMeta(files.sub)!;
  assert.equal(m.parentThreadId, DESKTOP_ID);
  assert.equal(m.agentPath, '/root/helper');
  assert.equal(m.source, 'subagent');
  assert.ok(!('base_instructions' in (m as any)));
  assert.equal(findRollout(home, CLI_ID), files.cli);
  assert.equal(findRollout(home, 'not-an-id'), null);
});

test('threads: a rollout listed before its session_meta was complete is read again once it grows', () => {
  const h = join(root, 'late-meta-home');
  const dir = join(h, 'sessions', '2026', '11', '27');
  mkdirSync(dir, { recursive: true });
  const id = '01a21c9c-1c1a-7ac3-9180-6372355fafec';
  const path = join(dir, `rollout-2026-11-27T11-45-22-${id}.jsonl`);
  const line = JSON.stringify({ type: 'session_meta', payload: { id, cwd: '/w/analytics', originator: 'longhall', parent_thread_id: DESKTOP_ID,
    source: { subagent: { thread_spawn: { parent_thread_id: DESKTOP_ID, depth: 1, agent_path: '/root/sum', agent_nickname: 'Ptolemy' } } } } });
  writeFileSync(path, line.slice(0, 40)); // the first line half written
  const before = listRollouts(h, 0).find(f => f.id === id)!;
  assert.equal(before.meta, null);
  writeFileSync(path, line + '\n');
  const after = listRollouts(h, 0).find(f => f.id === id)!;
  assert.equal(after.meta?.parentThreadId, DESKTOP_ID);
  assert.equal(after.meta?.cwd, '/w/analytics');
  assert.equal(after.meta?.agentNickname, 'Ptolemy');
});

test('binary resolution: configured path, PATH, known locations, not installed', () => {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const fake = join(bin, 'codex');
  writeFileSync(fake, '#!/bin/sh\necho codex-cli 0\n');
  chmodSync(fake, 0o755);
  assert.equal(resolveCodexBinary({ configured: fake, envPath: '', home: join(root, 'nohome') }).source, 'config');
  assert.equal(resolveCodexBinary({ envPath: bin, home: join(root, 'nohome') }).path, fake);
  const h2 = join(root, 'home2');
  mkdirSync(join(h2, '.local', 'bin'), { recursive: true });
  writeFileSync(join(h2, '.local', 'bin', 'codex'), '#!/bin/sh\n');
  chmodSync(join(h2, '.local', 'bin', 'codex'), 0o755);
  const r = resolveCodexBinary({ envPath: '/nonexistent', home: h2 });
  assert.ok(r.path === join(h2, '.local', 'bin', 'codex') || r.source === 'known', 'npm --prefix ~/.local install is found without PATH');
  const none = resolveCodexBinary({ envPath: '/nonexistent', home: join(root, 'nohome'), configured: join(root, 'missing') });
  if (!knownInstalled()) assert.equal(none.path, null);
});
const knownInstalled = () => ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/usr/bin/codex'].some(p => existsSync(p));

test('recipe validation: never + danger-full-access allowed (0.16.1), defaults ask', () => {
  assert.equal(validateCodexRecipe({ cwd: '/tmp', approvalPolicy: 'never', sandbox: 'danger-full-access' }).sandbox, 'danger-full-access');
  assert.throws(() => validateCodexRecipe({ cwd: 'rel' }), /absolute/);
  assert.throws(() => validateCodexRecipe({ cwd: '/tmp', effort: 'turbo' }), /effort/);
  const r = validateCodexRecipe({ cwd: '/tmp/' });
  assert.equal(r.approvalPolicy, 'on-request');
  assert.equal(r.sandbox, 'workspace-write');
  assert.equal(r.cwd, '/tmp');
});

// ---------- adapter with a fake app-server ----------

const BUILD_TEST = dirname(fileURLToPath(import.meta.url));
const fakeBin = join(root, 'fakebin', 'codex');
mkdirSync(dirname(fakeBin), { recursive: true });
writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${join(BUILD_TEST, 'fake-codex.mjs')}" "$@"\n`);
chmodSync(fakeBin, 0o755);
const fakeLog = join(root, 'fake.log');
process.env.FAKE_CODEX_LOG = fakeLog;
const fakeLines = () => (existsSync(fakeLog) ? readFileSync(fakeLog, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

function mkAdapter() {
  const notes: any[] = [];
  const queue = new PermissionQueue((kind, data) => notes.push([kind, data]));
  const a = new CodexAdapter(codexConfig({ path: fakeBin, home, idleStopMin: 1 }), { stateDir: join(root, 'state'), queue, broadcast: (m, p) => notes.push([m, p]), log: () => {}, agentVersion: '0.11.0-test', machine: 'testbox' });
  return { a, queue, notes };
}

test('adapter: status, inventory of foreign threads (read-only), live limits and models', async () => {
  const { a } = mkAdapter();
  try {
    const st = await a.status();
    assert.equal(st.installed, true);
    assert.equal(st.version, '0.166.0-test');
    assert.equal(st.binarySource, 'config');
    const list = a.list({});
    const desk = list.find(s => s.sessionId === DESKTOP_ID);
    assert.equal(desk.tool, 'codex');
    assert.equal(desk.name, 'Synthetic desktop thread');
    assert.equal(desk.managed, false);
    assert.equal(desk.writable, false);
    assert.equal(desk.codex.owner, 'Codex Desktop');
    assert.equal(desk.state, 'working', 'an open turn in a recently written rollout');
    assert.equal(desk.model, 'gpt-test-2');
    // a Codex subagent thread is the parent's internal work: not listed (0.15.4), only with `all`, still by id
    assert.equal(list.find(s => s.sessionId === SUB_ID), undefined);
    const sub = a.list({ all: true }).find(s => s.sessionId === SUB_ID);
    assert.equal(sub.parentId, DESKTOP_ID);
    assert.equal(a.get(SUB_ID)?.parentId, DESKTOP_ID);
    await assert.rejects(a.send(desk, { text: 'hi' }), /not started by Longhall/);
    await assert.rejects(a.interrupt(desk), /read-only/);
    const lim: any = await a.limits({});
    assert.equal(lim.live.reading.primary.usedPercent, 42);
    assert.equal(lim.live.source, 'app-server');
    assert.match(lim.live.accountKey, /^[0-9a-f]{12}$/);
    assert.ok(!JSON.stringify(lim).includes('acct-test'), 'the account id itself is never returned');
    assert.equal(lim.rollout.reading.primary.usedPercent, 75, 'rollout fallback reading');
    const models = await a.models();
    assert.deepEqual(models.models.map((m: any) => m.id), ['gpt-6.2-astra', 'fake-small', 'fake-big']);
    assert.deepEqual(models.models.find((m: any) => m.id === 'fake-small')!.efforts, ['low', 'medium']);
    assert.equal(models.models.find((m: any) => m.isDefault)!.id, 'gpt-6.2-astra');
    const usage = a.usage(desk, Date.UTC(2026, 10, 2, 9, 0, 30));
    assert.equal(usage.codex.total.total, 3090);
    assert.equal(usage.codex.subagents.threads, 1);
    assert.equal(usage.codex.subagents.total.total, 520);
    // the fixture threads are dated 2.11.2026: a window reaching back to them (a fixed 7 days expired on 9.11 09:00 UTC)
    const rep = a.usageReport(Math.ceil((Date.now() - Date.UTC(2026, 10, 1)) / 864e5) + 1);
    assert.ok(rep.threads.some((t: any) => t.sessionId === DESKTOP_ID));
  } finally { a.stop(); }
});

test('adapter: new thread, first prompt, approval card denied, send, interrupt', async () => {
  const { a, queue } = mkAdapter();
  try {
    const created = await a.create({ recipe: { tool: 'codex', cwd, model: 'fake-small', effort: 'low', sandbox: 'read-only', approvalPolicy: 'on-request', name: 'Test thread' }, prompt: 'please APPROVAL' });
    assert.equal(created.via, 'app-server');
    assert.equal(created.promptSent, true);
    const id = created.sessionId;
    assert.ok(a.isOwned(id));
    const start = fakeLines().find(l => l.method === 'thread/start');
    assert.deepEqual({ m: start.params.model, s: start.params.sandbox, a: start.params.approvalPolicy }, { m: 'fake-small', s: 'read-only', a: 'on-request' });
    assert.ok(fakeLines().some(l => l.method === 'thread/name/set' && l.params.name === 'Test thread'));
    // the approval request becomes a Longhall permission request; nothing is answered automatically
    await until(() => queue.list().length === 1);
    const req = queue.list()[0];
    assert.equal(req.event, 'CodexApproval');
    assert.equal(req.sessionId, id);
    assert.equal(req.toolName, 'Bash');
    assert.equal(req.toolInput.command, 'touch x');
    await sleep(200);
    assert.ok(!fakeLines().some(l => l.method === 'approval-response'), 'no automatic answer');
    const s1 = a.list({}).find(s => s.sessionId === id);
    assert.equal(s1.state, 'permission');
    assert.equal(s1.managed, true);
    assert.equal(s1.writable, true);
    const beforeRelay = fakeLines().length;
    await assert.rejects(a.send(s1, { text: '[USER DECISION; audit #fixture] Approved', force: true }), (e: any) => e.code === -32011);
    assert.equal(fakeLines().length, beforeRelay, 'relay cannot steer or answer a pending approval');
    const ans = await a.answer(req.id, 'deny');
    assert.deepEqual(ans.output, { decision: 'decline' });
    await until(() => fakeLines().some(l => l.method === 'approval-response'));
    assert.equal(fakeLines().find(l => l.method === 'approval-response').result.decision, 'decline');
    await until(() => a.list({}).find(s => s.sessionId === id).state === 'idle');
    // the conversation is read from the rollout the app-server wrote
    const s2 = a.get(id);
    const h = a.history(s2, { limit: 50 });
    assert.ok(h.entries.some(e => e.type === 'user' && (e.blocks[0] as any)?.text === 'please APPROVAL'));
    assert.ok(h.entries.some(e => e.type === 'assistant' && (e.blocks[0] as any)?.text === 'The command was declined.'));
    // send another message, then interrupt a hanging turn
    await a.send(s2, { text: 'second' });
    await until(() => a.list({}).find(s => s.sessionId === id).state === 'idle');
    await a.send(s2, { text: 'HANG now' });
    await until(() => a.live.get(id)?.status === 'active' && !!a.live.get(id)?.turnId);
    await assert.rejects(a.send(s2, { text: 'mid-turn', force: false }), /working/);
    await a.interrupt(s2);
    await until(() => a.live.get(id)?.status === 'idle');
    assert.ok(fakeLines().some(l => l.method === 'turn/interrupt' && l.params.threadId === id));
    assert.ok(readCodexHistory(s2.transcriptPath, { limit: 100 }).entries.some(e => e.subtype === 'turn_aborted'));
    // after an app-server restart the owned thread is resumed before the next turn
    a.server!.stop();
    await sleep(300);
    await a.send(a.get(id), { text: 'after restart' });
    assert.ok(fakeLines().some(l => l.method === 'thread/resume' && l.params.threadId === id));
  } finally { a.stop(); }
});

test('adapter: not installed and disabled', async () => {
  const q = new PermissionQueue(() => {});
  const a = new CodexAdapter(codexConfig({ path: join(root, 'nope'), home: join(root, 'empty-home') }), { stateDir: join(root, 'st2'), queue: q, broadcast: () => {}, log: () => {}, agentVersion: 'x', machine: 'm' });
  if (!knownInstalled() && !process.env.PATH?.split(':').some(d => existsSync(join(d, 'codex')))) {
    const st = await a.status();
    assert.equal(st.installed, false);
    assert.match(st.note || '', /not installed/);
    const lim: any = await a.limits({});
    assert.equal(lim.installed, false);
    assert.equal(lim.live, null);
    await assert.rejects(a.create({ recipe: { cwd } }), /not installed/);
  }
  const off = new CodexAdapter(codexConfig({ enabled: false }), { stateDir: join(root, 'st3'), queue: q, broadcast: () => {}, log: () => {}, agentVersion: 'x', machine: 'm' });
  assert.deepEqual(off.list({}), []);
  assert.equal((await off.status()).installed, false);
});

test('0.15.2: a week of threads by default, an old thread listed, a large rollout read from its tail', () => {
  assert.equal(DEFAULT_LIST_HOURS, 168);
  assert.equal(codexConfig({}).listHours, 168);
  assert.equal(codexConfig({ listHours: 24 }).listHours, 24);
  // a thread last written 3 days ago: listed with the default window, not with 24 h
  const h2 = join(root, 'old-home');
  const f2 = writeCodexHome(h2, cwd);
  const old = Date.now() / 1000 - 3 * 86400;
  utimesSync(f2.cli, old, old);
  const mk = (cfg: any) => new CodexAdapter(codexConfig({ path: fakeBin, home: h2, ...cfg }), { stateDir: join(root, 'st-old'), queue: new PermissionQueue(() => {}), broadcast: () => {}, log: () => {}, agentVersion: 'x', machine: 'm' });
  assert.ok(mk({}).list({}).some(s => s.sessionId === CLI_ID && s.state === 'idle' && s.writable === false), 'a 3-day-old foreign thread is listed (idle, read-only)');
  assert.ok(!mk({ listHours: 24 }).list({}).some(s => s.sessionId === CLI_ID));
  // a rollout above TAIL_BYTES: the same tail state from the last bytes as from the whole file
  const big = join(h2, 'sessions', 'big.jsonl');
  const lines = readFileSync(files.desktop, 'utf8').split('\n').filter(Boolean);
  const pad = JSON.stringify({ timestamp: '2026-11-02T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'x'.repeat(4000) }] } });
  writeFileSync(big, [lines[0], ...Array(Math.ceil(TAIL_BYTES / pad.length) + 10).fill(pad), ...lines.slice(1)].join('\n') + '\n');
  const t = tailState(big);
  assert.deepEqual([t.model, t.turnOpen, t.usage?.total.total, t.sandbox], ['gpt-test-2', true, 3090, 'danger-full-access']);
});

test('0.15.2: turn/start overrides - effort always, model / approval policy / sandbox policy only when changed', () => {
  assert.deepEqual(turnOverrides({ effort: 'low', pending: undefined }), { effort: 'low' });
  assert.deepEqual(turnOverrides({ effort: null, pending: { model: 'm2', approvalPolicy: 'untrusted', sandbox: 'workspace-write' } }), { model: 'm2', approvalPolicy: 'untrusted', sandboxPolicy: { type: 'workspaceWrite' } });
  assert.deepEqual(['read-only', 'workspace-write', 'danger-full-access'].map(m => sandboxPolicyOf(m as any).type), ['readOnly', 'workspaceWrite', 'dangerFullAccess']);
});

test('0.15.2: sessions.set on an owned thread - validated, saved, sent with the next turn (also after a running turn)', async () => {
  const { a } = mkAdapter();
  try {
    const created = await a.create({ recipe: { tool: 'codex', cwd, model: 'fake-small', effort: 'low', sandbox: 'read-only', approvalPolicy: 'on-request', name: 'Set thread' } });
    const id = created.sessionId;
    const s = () => a.get(id);
    // foreign threads stay read-only
    await assert.rejects(async () => a.set(a.get(DESKTOP_ID), { effort: 'high' }), /not started by Longhall/);
    assert.throws(() => a.set(s(), {}), /nothing to change/);
    assert.throws(() => a.set(s(), { permissionMode: 'plan' }), /approvalPolicy/);
    assert.throws(() => a.set(s(), { effort: 'huge' }), /effort/);
    assert.throws(() => a.set(s(), { sandbox: 'everything' }), /sandbox/);
    assert.throws(() => a.set(s(), { approvalPolicy: 'sometimes' }), /approvalPolicy/);
    assert.throws(() => a.set(s(), { model: 'bad model!' }), /model/);
    // 0.16.1: never + danger-full-access allowed (one field at a time too)
    a.set(s(), { approvalPolicy: 'never' });
    assert.equal(a.set(s(), { sandbox: 'danger-full-access' }).settings.sandbox, 'danger-full-access');
    const r1 = a.set(s(), { model: 'fake-big', effort: 'medium', approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    assert.equal(r1.appliesOnNextTurn, true);
    assert.equal(r1.turnRunning, false);
    assert.deepEqual(r1.settings, { model: 'fake-big', effort: 'medium', approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    assert.deepEqual(r1.pending, { approvalPolicy: 'untrusted', model: 'fake-big', effort: 'medium', sandbox: 'workspace-write' });
    assert.deepEqual(s().codex.pending, r1.pending, 'pending settings in the session info');
    assert.equal(s().configuredModel, 'fake-big');
    // unchanged values are not pending
    assert.deepEqual(a.set(s(), { effort: 'medium' }).changed, {});
    await a.send(s(), { text: 'go' });
    const turn = fakeLines().filter(l => l.method === 'turn/start' && l.params.threadId === id).pop();
    assert.deepEqual({ m: turn.params.model, e: turn.params.effort, a: turn.params.approvalPolicy, s: turn.params.sandboxPolicy }, { m: 'fake-big', e: 'medium', a: 'untrusted', s: { type: 'workspaceWrite' } });
    assert.equal(a.loadRecipe(id)!.pending, undefined, 'applied = no longer pending');
    assert.equal(s().codex.pending, null);
    await until(() => a.live.get(id)?.status === 'idle');
    // the next turn: only the effort again
    await a.send(s(), { text: 'again' });
    const t2 = fakeLines().filter(l => l.method === 'turn/start' && l.params.threadId === id).pop();
    assert.deepEqual({ m: t2.params.model, e: t2.params.effort, a: t2.params.approvalPolicy, s: t2.params.sandboxPolicy }, { m: null, e: 'medium', a: null, s: null });
    await until(() => a.live.get(id)?.status === 'idle');
    // during a running turn: stored, flagged, sent with the turn after it
    await a.send(s(), { text: 'HANG please' });
    await until(() => a.live.get(id)?.status === 'active' && !!a.live.get(id)?.turnId);
    const r2 = a.set(s(), { sandbox: 'read-only' });
    assert.equal(r2.turnRunning, true);
    await a.interrupt(s());
    await until(() => a.live.get(id)?.status === 'idle');
    // after an app-server restart the thread is resumed with the recipe's settings, then the turn carries the change
    a.server!.stop();
    await sleep(300);
    await a.send(s(), { text: 'after' });
    const res = fakeLines().filter(l => l.method === 'thread/resume' && l.params.threadId === id).pop();
    assert.deepEqual({ m: res.params.model, s: res.params.sandbox, a: res.params.approvalPolicy }, { m: 'fake-big', s: 'read-only', a: 'untrusted' });
    const t3 = fakeLines().filter(l => l.method === 'turn/start' && l.params.threadId === id).pop();
    assert.deepEqual(t3.params.sandboxPolicy, { type: 'readOnly' });
  } finally { a.stop(); }
});

test('keepCodex: noise sets', () => {
  const e = normalizeCodex({ type: 'world_state', payload: {} }, 1);
  assert.equal(keepCodex(e), false);
  assert.equal(keepCodex(e, true), true);
  void appendFileSync;
});


test('relay text reaches a Codex thread as a user message unchanged', async () => {
  const { a } = mkAdapter();
  try {
    const created = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', approvalPolicy: 'on-request', name: 'Relay fixture' } });
    const text = '[USER DECISION relayed by coordinator; audit #fixture]\nScope: fixture release\nVerbatim user quote: "Proceed with fixture version 2."';
    await a.send(a.get(created.sessionId), { text });
    await until(() => a.live.get(created.sessionId)?.status === 'idle');
    const h = a.history(a.get(created.sessionId), { limit: 50 });
    assert.ok(h.entries.some(e => e.type === 'user' && (e.blocks[0] as any)?.text === text));
  } finally { a.stop(); }
});

test('agent restart loses an active Codex turn but next send resumes the same persisted thread', async () => {
  const { a } = mkAdapter();
  let next: CodexAdapter | undefined;
  try {
    const created = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', approvalPolicy: 'on-request', name: 'Restart fixture' }, prompt: 'HANG restart fixture' });
    const id = created.sessionId;
    await until(() => a.live.get(id)?.status === 'active');
    a.stop();
    assert.equal(a.server?.running, false, 'stop terminates the app-server, not just the panel connection');
    next = mkAdapter().a;
    assert.ok(next.isOwned(id)); assert.ok(next.get(id).transcriptPath);
    assert.equal(next.live.has(id), false, 'no active turn is restored automatically');
    const before = fakeLines().length;
    await next.send(next.get(id), { text: 'Continue from the persisted state; inspect partial effects first.' });
    const added = fakeLines().slice(before);
    assert.ok(added.some(l => l.method === 'thread/resume' && l.params.threadId === id));
    assert.ok(added.some(l => l.method === 'turn/start' && l.params.threadId === id));
    assert.ok(!added.some(l => l.method === 'thread/start'), 'resumes the same conversation, no replacement thread');
    await until(() => next!.live.get(id)?.status === 'idle');
  } finally { a.stop(); next?.stop(); }
});


test('incident: replaced app-server resumes previously loaded threads even if old exit arrives late', async () => {
  process.env.FAKE_CODEX_DELAY_EXIT = '1';
  const { a } = mkAdapter();
  try {
    const created = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', approvalPolicy: 'on-request' }, prompt: 'initial' });
    const id = created.sessionId;
    await until(() => a.live.get(id)?.status === 'idle');
    const old = a.server!.proc!;
    a.server!.stop();
    delete process.env.FAKE_CODEX_DELAY_EXIT;
    await a.models(); // The limits/model path can restart the process before old exit.
    assert.notEqual(a.server!.pid, old.pid);
    old.stdout!.emit('data', Buffer.from(JSON.stringify({ method: 'thread/status/changed', params: { threadId: id, status: { type: 'active', activeFlags: [] } } }) + '\n'));
    assert.equal(a.live.get(id)?.status, 'notLoaded', 'buffered events from the retired process cannot revive its state');
    await until(() => old.exitCode !== null, 2500);
    const start = fakeLines().length;
    await a.send(a.get(id), { text: 'after replacement' });
    await until(() => a.live.get(id)?.status === 'idle');
    const calls = fakeLines().slice(start);
    assert.equal(calls.filter(l => l.method === 'thread/resume' && l.params.threadId === id).length, 1);
    assert.equal(calls.filter(l => l.method === 'turn/start' && l.params.text === 'after replacement').length, 1);
  } finally { delete process.env.FAKE_CODEX_DELAY_EXIT; a.stop(); }
});

test('incident: resume conflict or timeout cannot trigger exec fallback or claim delivery', async () => {
  const { a } = mkAdapter();
  try {
    const created = await a.create({ recipe: { tool: 'codex', cwd, sandbox: 'read-only', approvalPolicy: 'on-request' }, prompt: 'initial' });
    const id = created.sessionId;
    await until(() => a.live.get(id)?.status === 'idle');
    let executions = 0;
    (a as any).spawnExec = async () => { executions++; return null; };
    for (const message of ['thread-store conflict: thread fixture already has an active writer', 'codex app-server: thread/resume timed out']) {
      (a as any).ensureLoaded = async () => { throw new Error(message); };
      await assert.rejects(a.send(a.get(id), { text: 'must not be replayed' }), /active writer|timed out/);
    }
    assert.equal(executions, 0);
  } finally { a.stop(); }
});

test('cost buckets deduplicate usage notifications, retain models and incremental context bands', () => {
  const path = join(root, 'cost-usage.jsonl');
  const stamp = '2026-11-18T12:00:00Z';
  const context = (model: string) => ({ type: 'turn_context', payload: { model } });
  const count = (input: number, cached: number, output: number, lastInput = input, lastCached = cached, lastOutput = output) => ({ type: 'event_msg', timestamp: stamp, payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output }, last_token_usage: { input_tokens: lastInput, cached_input_tokens: lastCached, output_tokens: lastOutput, total_tokens: lastInput + lastOutput } } } });
  writeFileSync(path, [context('gpt-6-astra'), count(300000, 250000, 1000), count(300000, 250000, 1000)].map(x => JSON.stringify(x)).join('\n') + '\n');
  const first = rolloutUsage(path, 0);
  assert.equal(first.requests, 1); assert.equal(first.window!.tokens.input, 300000);
  assert.deepEqual(first.costs, [{ model: 'gpt-6-astra', input: 300000, cached: 250000, write: 0, output: 1000, prompt: 300000, requests: 1 }]);
  appendFileSync(path, [context('gpt-6.1-sol'), count(310000, 255000, 2000, 10000, 5000, 1000)].map(x => JSON.stringify(x)).join('\n') + '\n');
  const second = rolloutUsage(path);
  assert.equal(second.costs.length, 2); assert.equal(second.costs[1].model, 'gpt-6.1-sol'); assert.equal(second.costs[1].input, 10000);
  assert.equal(rolloutUsage(path).requests, 2);
});


test('existing Codex threads get concise coordination once; new defaults and completion notifications', async () => {
  const { a, notes } = mkAdapter();
  try {
    const created = await a.create({ recipe: { tool: 'codex', cwd } });
    assert.equal(created.model, 'gpt-6.2-astra');
    assert.equal(created.effort, 'high');
    const id = created.sessionId;
    assert.equal(notes.filter(n => n[0] === 'session.ready').length, 0, 'creation is not a completed turn');
    const recipe = a.loadRecipe(id)!; recipe.collaborationVersion = 2; a.saveRecipe(recipe);
    const entries = () => fakeLines().filter(x => x.params?.threadId === id);
    const startCount = entries().filter(x => x.method === 'turn/start').length;
    await a.send(a.get(id), { text: 'first actual input' });
    await until(() => a.live.get(id)?.status === 'idle');
    const policy = entries().filter(x => x.method === 'thread/inject_items');
    assert.equal(policy.length, 1);
    assert.match(policy[0].params.items[0].content[0].text, /Keep direct conversations with the user/);
    assert.match(policy[0].params.items[0].content[0].text, /self-contained report in the working session's final reply/);
    assert.equal(a.loadRecipe(id)?.collaborationVersion, 3);
    assert.equal(policy[0].params.items[0].role, 'developer');
    assert.match(policy[0].params.items[0].content[0].text, /No.*extra reports\/files/);
    assert.equal(entries().filter(x => x.method === 'turn/start').length, startCount + 1, 'policy does not start a turn');
    await a.send(a.get(id), { text: 'second actual input' });
    await until(() => a.live.get(id)?.status === 'idle');
    assert.equal(entries().filter(x => x.method === 'thread/inject_items').length, 1);
    assert.equal(notes.filter(n => n[0] === 'session.ready').length, 2);
  } finally { a.stop(); }
});
