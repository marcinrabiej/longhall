// Antigravity CLI sessions (0.14.0): command building, process and conversation detection, the TUI screen parser on
// sanitized agy 1.4.12 layouts with synthetic metadata (agent/test-fixtures/agy, capture-pane -e, anonymized), the step-log transcript, the
// conversation index, and the adapter's inventory and control on a scripted tmux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, appendFileSync, symlinkSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { validateAgyRecipe, agyModelEffort, buildAgyArgs, buildAgyCommand, isAgyArgs, parseAgyArgs, agyInTree, conversationFromLog, conversationOfPid, agyTranscriptPath, parseAgyVersion } from '../antigravity/session.mjs';
import { parseAgyScreen, parseAgyStatus, agyPermissionChoices, agyQueuedRow, agySurveyRow } from '../antigravity/screen.mjs';
import { normalizeAgyStep, readAgyHistory, agyUsage, userText, pairSteps } from '../antigravity/transcript.mjs';
import { rowToConversation, sqliteTime, workspaceOf, listAgyConversations } from '../antigravity/summaries.mjs';
import { AgyAdapter, agyConfig, AgyTmux, parseAgyModels, agySetupScreen } from '../antigravity/adapter.mjs';

// an empty account registry: the machine's own profiles (and their agy conversations) never leak into the adapter list
process.env.LONGHALL_CONFIG_DIR = mkdtempSync(join(tmpdir(), 'longhall-agy-cfg-'));
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-fixtures', 'agy');
const fx = (n: string) => readFileSync(join(FIX, n), 'utf8');
const CONV = '00000000-0000-4000-8000-000000000001';

// ---------- recipe and command ----------

test('agy recipe: defaults, refusals (free flags, skipping permissions, bad effort / mode)', () => {
  const r = validateAgyRecipe({ cwd: '/w/app/', name: '  App  ', model: 'gemini-3.8-flash-low', effort: 'low', mode: 'plan' });
  assert.equal(r.cwd, '/w/app');
  assert.equal(r.name, 'App');
  assert.equal(r.mode, 'plan');
  assert.equal(r.remoteControl, false);
  assert.equal(validateAgyRecipe({ cwd: '/w', name: 'x', mode: 'default' }).mode, null);
  assert.throws(() => validateAgyRecipe({ cwd: '/w', name: 'x', extraArgs: ['--dangerously-skip-permissions'] }), /extraArgs/);
  assert.throws(() => validateAgyRecipe({ cwd: '/w', name: 'x', dangerouslySkipPermissions: true }), /forbidden/);
  assert.throws(() => validateAgyRecipe({ cwd: '/w', name: 'x', effort: 'ultra' }), /effort/);
  assert.throws(() => validateAgyRecipe({ cwd: '/w', name: 'x', mode: 'yolo' }), /mode/);
  assert.throws(() => validateAgyRecipe({ cwd: 'w', name: 'x' }), /absolute/);
  assert.throws(() => validateAgyRecipe({ cwd: '/w', name: ' ' }), /name/);
  assert.throws(() => validateAgyRecipe({ cwd: '/w', name: 'x', model: 'a b' }), /model/);
});

test('agy config: a week of index conversations by default (0.15.2)', () => {
  assert.equal(agyConfig({}).listHours, 168);
  assert.equal(agyConfig({ listHours: 24 }).listHours, 24);
});

test('agy command: flags from the recipe, --conversation only on resume with a known id, never skipping permissions', () => {
  const r = { ...validateAgyRecipe({ cwd: '/w', name: 'x', model: 'gemini-3.8-flash-low', effort: 'low', mode: 'accept-edits', remoteControl: true }), sessionId: 's', logFile: '/st/agy/s.log' };
  // 0.23.29: an id that carries the effort gets no --effort (agy refuses it next to such an id)
  assert.deepEqual(buildAgyArgs(r, { resume: false }), ['--model', 'gemini-3.8-flash-low', '--mode', 'accept-edits', '--remote-control', '--log-file', '/st/agy/s.log']);
  assert.deepEqual(buildAgyArgs({ ...r, model: 'custom-model', effort: 'high', mode: null, remoteControl: false, logFile: null }, { resume: false }), ['--model', 'custom-model', '--effort', 'high']);
  assert.deepEqual(buildAgyArgs(r, { resume: true }).slice(0, 2), ['--model', 'gemini-3.8-flash-low'], 'no conversation yet: a fresh start');
  const withConv = { ...r, conversationId: CONV };
  assert.deepEqual(buildAgyArgs(withConv, { resume: true }).slice(0, 2), ['--conversation', CONV]);
  const cmd = buildAgyCommand(withConv, '/home/t/.local/bin/agy', { resume: true });
  assert.match(cmd, /^\/home\/t\/\.local\/bin\/agy --conversation 00000000/);
  assert.doesNotMatch(cmd, /dangerously/);
  assert.equal(buildAgyCommand({ ...r, name: "it's", mode: null, model: null, effort: null, remoteControl: false, logFile: null }, 'agy', { resume: false }), 'agy');
});

test('agy processes: interactive TUI vs subcommands and print mode; flags from ps; the topmost agy in a pane tree', () => {
  assert.equal(isAgyArgs('agy --model gemini-3.8-flash-low --effort low --mode plan'), true);
  assert.equal(isAgyArgs('/home/t/.local/bin/agy'), true);
  assert.equal(isAgyArgs('agy models'), false);
  assert.equal(isAgyArgs('agy -p hello'), false);
  assert.equal(isAgyArgs('agy --print=hi'), false);
  assert.equal(isAgyArgs('node agy.js'), false);
  const a = parseAgyArgs('agy --model=gemini-4-argon-high --effort max --conversation=' + CONV + ' --remote-control --log-file /x.log');
  assert.deepEqual(a, { model: 'gemini-4-argon-high', effort: 'max', mode: null, conversation: CONV, remoteControl: true, logFile: '/x.log', continue: false });
  const procs = new Map([
    [10, { pid: 10, ppid: 1, args: '-bash' }],
    [11, { pid: 11, ppid: 10, args: 'agy --mode plan' }],
    [12, { pid: 12, ppid: 11, args: 'node /x/mcp/index.js' }],
    [13, { pid: 13, ppid: 11, args: 'agy models' }],
    [20, { pid: 20, ppid: 1, args: '-bash' }],
  ]);
  assert.deepEqual(agyInTree(procs, 10).map(p => p.pid), [11]);
  assert.deepEqual(agyInTree(procs, 20), []);
});

test('agy conversation: from the CLI log, from the presence lock in /proc/<pid>/fd, transcript path, version', () => {
  assert.equal(conversationFromLog('I server.go:1241] Created conversation ' + CONV + ' (backend=X)\nI ... Streaming conversation ' + CONV), CONV);
  assert.equal(conversationFromLog('nothing here'), null);
  const root = mkdtempSync(join(tmpdir(), 'longhall-agy-proc-'));
  const fd = join(root, '4242', 'fd');
  mkdirSync(fd, { recursive: true });
  symlinkSync('/home/t/.gemini/antigravity-cli/log/cli-20250102_120000.log', join(fd, '1'));
  symlinkSync(`/home/t/.gemini/antigravity-cli/presence/${CONV}.lock`, join(fd, '18'));
  assert.deepEqual(conversationOfPid(4242, root), { conversationId: CONV, logFile: '/home/t/.gemini/antigravity-cli/log/cli-20250102_120000.log' });
  assert.deepEqual(conversationOfPid(9999, root), { conversationId: null, logFile: null });
  const home = mkdtempSync(join(tmpdir(), 'longhall-agy-home-'));
  assert.equal(agyTranscriptPath(home, CONV), null);
  const logs = join(home, 'brain', CONV, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'transcript.jsonl'), '');
  assert.equal(agyTranscriptPath(home, CONV), join(logs, 'transcript.jsonl'));
  writeFileSync(join(logs, 'transcript_full.jsonl'), '');
  assert.equal(agyTranscriptPath(home, CONV), join(logs, 'transcript_full.jsonl'));
  assert.equal(agyTranscriptPath(home, '../etc'), null);
  assert.equal(parseAgyVersion('1.4.12\n'), '1.4.12');
  // `agy models` output as captured on the hub
  assert.deepEqual(parseAgyModels('Fetching available models...\ngemini-4-argon-medium\tGemini 4 Argon (Medium)\ngemini-3.8-flash-low\tGemini 3.8 Flash (Low)\n'), [{ id: 'gemini-4-argon-medium', displayName: 'Gemini 4 Argon (Medium)' }, { id: 'gemini-3.8-flash-low', displayName: 'Gemini 3.8 Flash (Low)' }]);
});

// ---------- screen ----------

test('agy setup theme picker is a read-only dialog, not an unknown writable screen', () => {
  const s = parseAgyScreen(fx('setup-theme.txt'));
  assert.equal(s.input.present, false);
  assert.equal(s.working, false);
  assert.equal(s.dialog?.kind, 'menu');
  assert.equal(s.dialog?.question, 'Choose your color scheme');
  assert.equal(s.dialog?.options.length, 8);
  assert.equal(s.dialog?.options.find(o => o.selected)?.label, 'terminal');
  assert.ok(s.dialog?.options.every(o => o.needsText));
  assert.equal(parseAgyScreen(fx('setup-theme.txt').replace('  > terminal', '    terminal')).dialog, null);
  assert.equal(parseAgyScreen(fx('setup-theme.txt').replace('  ↑/↓ Navigate · enter Confirm', '')).dialog, null);
  assert.equal(parseAgyScreen(fx('setup-theme.txt') + '\n' + fx('permission.esc.txt')).dialog?.kind, 'permission', 'an old setup screen in scrollback must not hide the current permission dialog');
});

test('agy GPT-OSS footer with parenthesized effort preserves working state and mode', () => {
  assert.deepEqual(parseAgyStatus('GPT-OSS 120B (Medium)'), { mode: 'default', model: 'GPT-OSS 120B', effort: 'medium' });
  assert.deepEqual(parseAgyStatus('accept-edits · GPT-OSS 120B (Medium)'), { mode: 'accept-edits', model: 'GPT-OSS 120B', effort: 'medium' });
  const screen = ['────────────────────', '>', '────────────────────', 'esc to cancel    plan · GPT-OSS 120B (Medium)'].join('\n');
  const s = parseAgyScreen(screen);
  assert.equal(s.working, true, 'a running turn stays working even between spinner frames');
  assert.equal(s.status?.mode, 'plan');
  assert.equal(s.status?.effort, 'medium');
  assert.equal(parseAgyStatus('GPT-OSS 120B (unknown)'), null);
});

test('agy screen: idle in plan mode - placeholder is not a draft, footer status', () => {
  const s = parseAgyScreen(fx('idle-start.esc.txt'));
  assert.equal(s.input.present, true);
  assert.equal(s.input.draft, null);
  assert.equal(s.working, false);
  assert.equal(s.dialog, null);
  assert.deepEqual(s.status, { mode: 'plan', model: 'Gemini 3.8 Flash', effort: 'low' });
});

test('agy screen: typed draft, a running turn, the answer, default mode', () => {
  assert.equal(parseAgyScreen(fx('typed.esc.txt')).input.draft, 'Reply with the single word: pong');
  const w = parseAgyScreen(fx('working.esc.txt'));
  assert.equal(w.working, true);
  assert.equal(w.input.present, true);
  assert.equal(w.input.draft, null);
  const a = parseAgyScreen(fx('answered.esc.txt'));
  assert.equal(a.working, false);
  assert.equal(a.input.present, true);
  assert.equal(a.input.draft, null, 'the history echo "> /plan …" above is not the input box');
  assert.deepEqual(parseAgyScreen(fx('idle-default-mode.esc.txt')).status, { mode: 'default', model: 'Gemini 3.8 Flash', effort: 'low' });
});

test('agy screen: slash menu below the box is not a dialog; trust prompt is a dialog; a shell after exit has no box', () => {
  const m = parseAgyScreen(fx('slash-menu.txt'));
  assert.equal(m.dialog, null);
  assert.equal(m.input.present, true);
  assert.equal(m.input.draft, '/');
  assert.equal(m.working, false, 'esc to cancel with an open menu is not a running turn');
  const t = parseAgyScreen(fx('trust.txt'));
  assert.equal(t.input.present, false);
  assert.equal(t.dialog?.kind, 'trust');
  assert.equal(t.dialog?.question, 'Do you trust the contents of this project?');
  assert.deepEqual(t.dialog?.options.map(o => [o.label, o.selected, o.needsText]), [['Yes, I trust this folder', true, true], ['No, exit', false, true]]);
  assert.match(t.dialog?.text || '', /requires permission to read/);
  const e = parseAgyScreen(fx('exited.txt'));
  assert.equal(e.dialog, null);
  assert.equal(e.working, false);
  assert.equal(parseAgyStatus('auto · Claude Opus 5.5 · high')?.mode, 'auto');
  assert.equal(parseAgyStatus('? for shortcuts'), null);
});

test('agy screen: a tool permission dialog (numbered options, request text) and the screen after the answer', () => {
  const p = parseAgyScreen(fx('permission.esc.txt'));
  assert.equal(p.input.present, false, 'the history echo below a short rule is not the input box');
  assert.equal(p.working, false);
  assert.equal(p.dialog?.kind, 'permission');
  assert.equal(p.dialog?.question, 'Run this command?');
  assert.match(p.dialog?.text || '', /Requesting permission for:\n\s+echo hi/);
  assert.deepEqual(p.dialog?.options.map(o => [o.key, o.label.slice(0, 32), o.selected]), [['1', 'Yes, run command', true], ['2', 'Yes, and always allow in this co', false], ['3', 'Yes, and always allow for comman', false], ['4', 'No, cancel', false]]);
  assert.ok(p.dialog?.options.every(o => o.needsText), 'answered in the terminal');
  const a = parseAgyScreen(fx('after-tool.esc.txt'));
  assert.equal(a.dialog, null);
  assert.equal(a.input.present, true);
  assert.equal(a.input.draft, null);
  assert.deepEqual(a.status, { mode: 'default', model: 'Gemini 3.8 Flash', effort: 'low' });
});

test('0.25.7: a permission dialog whose "always allow" options wrap a multi-line command over lines at column 0', () => {
  const p = parseAgyScreen(fx('permission-multiline.txt'));
  assert.equal(p.dialog?.kind, 'permission');
  assert.equal(p.dialog?.question, 'Run this command?');
  assert.match(p.dialog?.text || '', /^Reason: .*\nRequesting permission for:\n\s+python3 -c/);
  assert.deepEqual(p.dialog?.options.map(o => [o.key, o.label.slice(0, 40), o.selected]), [
    ['1', 'Yes, run command', true], ['2', 'Yes, and always allow in this conversati', false],
    ['3', 'Yes, and always allow for commands that ', false], ['4', 'No, cancel', false]]);
  assert.match(p.dialog!.options[2].label, /\(Persist to settings\.json\)$/, 'continuation lines belong to their option');
  assert.deepEqual(agyPermissionChoices(p.dialog).map(c => [c.decision, c.key]), [['yes', '1'], ['session', '2'], ['no', '4']]);
});

// ---------- transcript ----------

test('agy transcript: user request without metadata, model answer with tokens, unknown step types as tool calls', () => {
  const lines = fx('transcript_full-plan.jsonl').trim().split('\n').map(l => JSON.parse(l));
  const u = normalizeAgyStep(lines[0], 1);
  assert.equal(u.type, 'user');
  assert.deepEqual(u.blocks, [{ kind: 'text', text: '/plan Reply with the single word: pong' }]);
  assert.equal(u.timestamp, '2025-01-02T12:00:00Z');
  const a = normalizeAgyStep(lines[1], 2);
  assert.equal(a.type, 'assistant');
  assert.deepEqual(a.blocks, [{ kind: 'text', text: 'pong' }]);
  assert.deepEqual(a.usage, { input_tokens: 1000, cache_read_input_tokens: 0, output_tokens: 1 });
  assert.equal(userText('plain text<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>'), 'plain text');
  // synthetic step of a type Longhall does not know (shape like the documented steps)
  const t = normalizeAgyStep({ step_index: 3, source: 'MODEL', type: 'RUN_COMMAND', status: 'DONE', created_at: 'x', command_line: 'echo hi', output: 'hi\n' }, 4);
  assert.equal(t.type, 'assistant');
  assert.equal(t.blocks[0].kind, 'tool_use');
  assert.deepEqual((t.blocks[0] as any).input, { command_line: 'echo hi' });
  assert.equal((t.blocks[0] as any).name, 'run_command');
  assert.deepEqual(t.blocks[1], { kind: 'tool_result', toolUseId: 'agy-step-3', content: 'hi\n', isError: false });
  assert.equal(normalizeAgyStep({ source: 'SYSTEM', type: 'ERROR', content: 'quota' }, 5).type, 'system');
});

test('agy transcript: a model step with tool_calls, the GENERIC output step paired as its result, the answer', () => {
  const p = join(FIX, 'transcript_full-tool.jsonl');
  const h = readAgyHistory(p, { limit: 10 });
  assert.deepEqual(h.entries.map(e => e.type), ['user', 'assistant', 'user', 'assistant']);
  const call = h.entries[1].blocks[0] as any;
  assert.deepEqual([call.kind, call.name, call.input.CommandLine, call.id], ['tool_use', 'run_command', 'echo hi', 'agy-call-2-0']);
  const res = h.entries[2].blocks[0] as any;
  assert.deepEqual([res.kind, res.toolUseId, res.isError], ['tool_result', 'agy-call-2-0', false]);
  assert.match(res.content, /Command output:\nhi/);
  assert.match((h.entries[3].blocks[0] as any).text, /The output of the command is/);
  // paging from the end still pairs (the pairing scans the whole file)
  assert.equal((readAgyHistory(p, { limit: 2 }).entries[0].blocks[0] as any).toolUseId, 'agy-call-2-0');
  assert.deepEqual(pairSteps([{ line: 1, raw: { type: 'PLANNER_RESPONSE', tool_calls: [{}, {}] } }, { line: 2, raw: { type: 'GENERIC', source: 'MODEL' } }, { line: 3, raw: { type: 'GENERIC', source: 'MODEL' } }, { line: 4, raw: { type: 'GENERIC', source: 'MODEL' } }]), new Map([[2, 'agy-call-1-0'], [3, 'agy-call-1-1']]));
  assert.deepEqual(agyUsage(p).tokens, { input: 2100, cacheRead: 0, output: 30, total: 2130 });
});

test('agy transcript: history paging and token totals on the synthetic step log', () => {
  const p = join(FIX, 'transcript_full-plan.jsonl');
  const h = readAgyHistory(p, { limit: 10 });
  assert.equal(h.totalLines, 2);
  assert.deepEqual(h.entries.map(e => e.type), ['user', 'assistant']);
  assert.deepEqual(readAgyHistory(p, { afterLine: 1 }).entries.map(e => e.line), [2]);
  const u = agyUsage(p);
  assert.deepEqual(u.tokens, { input: 1000, cacheRead: 0, output: 1, total: 1001 });
  assert.equal(u.modelSteps, 1);
});

// ---------- conversation index ----------

test('agy index: rows, times, workspaces; a real SQLite file read-only', () => {
  assert.equal(sqliteTime('2025-01-02 12:00:03.123000000+00:00'), '2025-01-02T12:00:03.123Z');
  assert.equal(workspaceOf('["file:///home/t/.cache/x"]'), '/home/t/.cache/x');
  assert.equal(workspaceOf('garbage'), null);
  const c = rowToConversation({ conversation_id: CONV, title: 'Testing', step_count: 2, last_modified_time: '2025-01-02 12:00:03+00:00', workspace_uris: '["file:///w/app"]', status: 'CASCADE_RUN_STATUS_IDLE', killed: 0, last_user_input_time: '2025-01-02 12:00:00+00:00' });
  assert.deepEqual(c, { id: CONV, title: 'Testing', workspace: '/w/app', status: 'CASCADE_RUN_STATUS_IDLE', running: false, killed: false, steps: 2, lastModified: '2025-01-02T12:00:03.000Z', lastUserInput: '2025-01-02T12:00:00.000Z' });
  const home = mkdtempSync(join(tmpdir(), 'longhall-agy-db-'));
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(join(home, 'conversation_summaries.db'));
  db.exec('create table conversation_summaries (conversation_id text primary key, title text not null default "", preview text not null default "", step_count integer not null default 0, last_modified_time datetime not null, workspace_uris text not null, status text not null default "", killed numeric not null default false, last_user_input_time datetime not null)');
  db.prepare('insert into conversation_summaries (conversation_id, title, step_count, last_modified_time, workspace_uris, status, last_user_input_time) values (?, ?, ?, ?, ?, ?, ?)').run(CONV, 'Testing', 2, '2025-01-02 12:00:03+00:00', '["file:///w/app"]', 'CASCADE_RUN_STATUS_RUNNING', '2025-01-02 12:00:00+00:00');
  db.close();
  const rows = listAgyConversations(home);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].running, true);
  assert.deepEqual(listAgyConversations(join(home, 'missing')), []);
});

// ---------- adapter on a scripted tmux ----------

const box = (draft: string, footer = '? for shortcuts', status = 'Gemini 3.8 Flash · low') => `history\n${'─'.repeat(80)}\n\x1b[94m>\x1b[39m ${draft}\n${'─'.repeat(80)}\n${footer}${' '.repeat(40)}${status}`;

function scripted(screen: string) {
  const st = { screen, log: [] as any[][], buf: '', stuck: false, onEnter: null as null | (() => void), sessions: new Set<string>(['longhall-agy-app']) };
  const tmux: AgyTmux = {
    listPanes: async () => [
      { paneId: '%5', session: 'longhall-agy-app', window: 0, windowId: '@1', windowName: 'w', pane: 0, panePid: 100, path: '/w/app', command: 'agy' },
      { paneId: '%6', session: 'agy-login', window: 0, windowId: '@2', windowName: 'w', pane: 0, panePid: 200, path: '/w/other', command: 'agy' },
      { paneId: '%7', session: 'lh-probe-agy-1', window: 0, windowId: '@3', windowName: 'w', pane: 0, panePid: 300, path: '/st/probe/antigravity', command: 'agy' },
    ],
    hasSession: async n => st.sessions.has(n),
    newSession: async (n) => { st.sessions.add(n); st.log.push(['new-session', n]); return '%9'; },
    sendKeys: async (_t, ...k) => {
      st.log.push(['keys', ...k]);
      if ((k[0] === 'C-u' || k[0] === 'C-k') && !st.stuck) st.screen = box('');
      if (k[0] === 'Enter' && st.onEnter) st.onEnter();
    },
    sendLiteral: async (_t, text) => { st.log.push(['literal', text]); },
    pasteText: async (_t, text) => { st.log.push(['paste', text]); st.screen = box(text); },
    captureEsc: async () => st.screen,
    killSession: async n => { st.sessions.delete(n); st.log.push(['kill-session', n]); },
  };
  return { st, tmux };
}

function adapter(screen: string) {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-agy-st-'));
  const home = mkdtempSync(join(tmpdir(), 'longhall-agy-cli-'));
  const { st, tmux } = scripted(screen);
  const procs = new Map([
    [100, { pid: 100, ppid: 1, args: '-bash' }], [101, { pid: 101, ppid: 100, args: 'agy --model gemini-3.8-flash-low --effort low' }], [102, { pid: 102, ppid: 101, args: 'node mcp.js' }],
    [200, { pid: 200, ppid: 1, args: '-bash' }], [201, { pid: 201, ppid: 200, args: 'agy' }],
    [300, { pid: 300, ppid: 1, args: 'agy' }],
  ]);
  const a = new AgyAdapter(agyConfig({ home }), { stateDir: dir, machine: 'hub', log: () => {}, tmux, procs: () => procs, alive: pid => procs.has(pid), binary: () => '/bin/agy', sleep: async () => {}, procRoot: join(dir, 'noproc'), kill: () => {} });
  return { a, st, dir, home, procs };
}

test('agy adapter: live sessions in tmux (managed by recipe, unmanaged by pid), probes hidden, state from the screen', async () => {
  const { a, home } = adapter(box('', 'esc to cancel', 'plan · Gemini 3.8 Flash · low'));
  a.saveRecipe({ ...validateAgyRecipe({ cwd: '/w/app', name: 'App work', model: 'gemini-3.8-flash-low', effort: 'low' }), sessionId: 'lh-1', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' }, conversationId: CONV });
  const logs = join(home, 'brain', CONV, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  copyFileSync(join(FIX, 'transcript_full-plan.jsonl'), join(logs, 'transcript_full.jsonl'));
  const list = await a.list();
  assert.deepEqual(list.map(s => s.sessionId).sort(), ['agy-p201', 'lh-1']);
  const m = list.find(s => s.sessionId === 'lh-1')!;
  assert.equal(m.managed, true);
  assert.equal(m.tool, 'antigravity');
  assert.equal(m.name, 'App work');
  assert.equal(m.pid, 101);
  assert.equal(m.state, 'working');
  assert.equal(m.stateSource, 'screen');
  assert.equal(m.permissionMode, 'plan');
  assert.equal(m.model, 'Gemini 3.8 Flash');
  assert.equal(m.agy.conversationId, CONV);
  assert.equal(m.transcriptPath, join(logs, 'transcript_full.jsonl'));
  assert.equal(a.history(m, { limit: 5 }).entries.length, 2);
  assert.deepEqual(a.usage(m).agy?.tokens, { input: 1000, cacheRead: 0, output: 1, total: 1001 });
  const u = list.find(s => s.sessionId === 'agy-p201')!;
  assert.equal(u.managed, false);
  assert.equal(u.name, 'agy-login');
  assert.equal((await a.get('agy-login'))?.sessionId, 'agy-p201');
});

// 0.23.42: agy 1.5.21 after a turn, capture-pane -e: the survey stands where the input box was
const survey = (footer = '? for shortcuts', status = 'auto · Gemini 4 Neon · high') => `  The answer.\n\n \x1b[1mHow's the CLI experience so far? Help us improve:\n\x1b[0m \x1b[94m[1] Good  [2] Fine  [3] Bad  [0] Skip\x1b[39m\n\n\x1b[90m${footer}\x1b[39m${' '.repeat(40)}\x1b[33mauto\x1b[2m\x1b[39m${status.slice(4)}`;

test('agy screen: the feedback survey is recognized only in place of the input box', () => {
  const sc = parseAgyScreen(survey());
  assert.equal(sc.survey, true);
  assert.equal(sc.input.present, false);
  assert.equal(sc.dialog, null);
  assert.equal(sc.working, false);
  assert.deepEqual(sc.status, { mode: 'auto', model: 'Gemini 4 Neon', effort: 'high' });
  assert.equal(parseAgyScreen(survey('? for shortcuts', 'auto · Gemini 4 Neon · high · 1 task(s) · /tasks')).tasks, 1);
  assert.equal(parseAgyScreen(survey('esc to cancel')).working, true);
  // quoted in the conversation: above the input box, or with more text below
  assert.equal(parseAgyScreen(`${survey()}\n${box('')}`).survey, undefined);
  assert.equal(parseAgyScreen(`${survey()}\n${box('')}`).input.present, true);
  assert.equal(agySurveyRow(`${survey().split('\n').slice(0, 4).join('\n')}\nmore\nand more\n? for shortcuts`), -1);
  assert.equal(agySurveyRow('[1] Good  [2] Fine  [3] Bad  [0] Skip\n? for shortcuts'), -1);
});

test('agy adapter: a message closes the feedback survey with Skip and is sent', async () => {
  const { a, st } = adapter(survey());
  a.saveRecipe({ ...validateAgyRecipe({ cwd: '/w/app', name: 'App' }), sessionId: 'lh-1', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' } });
  const s = (await a.get('lh-1'))!;
  assert.equal(s.state, 'idle');
  const t = (a as any).deps.tmux, keys0 = t.sendKeys;
  let after = box('');
  t.sendKeys = async (pane: string, ...k: string[]) => { await keys0(pane, ...k); if (k[0] === '0') st.screen = after; };
  assert.equal((await a.send(s, { text: 'next article?' })).draft, null);
  assert.deepEqual(st.log, [['keys', '0'], ['paste', 'next article?'], ['keys', 'Enter']]);
  // it closed by itself just before: the "0" landed in the box and is cleared, not given back as a draft
  st.log = []; st.screen = survey(); after = box('0');
  assert.equal((await a.send(s, { text: 'next article?' })).draft, null);
  assert.deepEqual(st.log, [['keys', '0'], ['keys', 'C-u'], ['keys', 'C-k'], ['paste', 'next article?'], ['keys', 'Enter']]);
  // a text of the user behind it is still given back
  st.log = []; st.screen = survey(); after = box('half a thought');
  assert.equal((await a.send(s, { text: 'next article?' })).draft, 'half a thought');
  // the survey stays: nothing is pasted
  st.log = []; st.screen = survey(); after = survey();
  await assert.rejects(a.send(s, { text: 'next article?' }), /No agy input box/);
  assert.deepEqual(st.log, [['keys', '0']]);
  // a running turn: no key at all
  st.log = []; st.screen = survey('esc to cancel');
  await assert.rejects(a.send(s, { text: 'next article?' }), /working/);
  assert.deepEqual(st.log, []);
});

test('agy adapter: send checks the box (draft cleared, paste verified, then Enter); dialogs and running turns refuse', async () => {
  const { a, st } = adapter(box('old draft'));
  a.saveRecipe({ ...validateAgyRecipe({ cwd: '/w/app', name: 'App' }), sessionId: 'lh-1', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' } });
  const s = (await a.get('lh-1'))!;
  const r = await a.send(s, { text: 'Reply with the single word: pong' });
  assert.equal(r.draft, 'old draft');
  const kinds = st.log.map(x => x[0] === 'keys' ? x[1] : x[0]);
  assert.deepEqual(kinds.slice(-2), ['paste', 'Enter']);
  assert.ok(kinds.indexOf('C-u') < kinds.indexOf('paste'));
  // 0.23.39: a long paste is folded by agy ("[Pasted text #2 2951 chars]") - it counts as shown; a slow screen is read again
  const paste0 = (a as any).deps.tmux.pasteText;
  for (const folded of ['[Pasted text #2 2951 chars]', '[Pasted text #1 +30 lines]']) {
    st.log = []; st.screen = box('[Pasted text #1 1114 chars]');
    (a as any).deps.tmux.pasteText = async (_t: string, text: string) => { st.log.push(['paste', text]); st.screen = box(folded); };
    const long = 'dictated text '.repeat(211);
    assert.equal((await a.send(s, { text: long })).draft, '[Pasted text #1 1114 chars]');
    assert.deepEqual(st.log.slice(-2), [['paste', long], ['keys', 'Enter']]);
  }
  for (const other of ['[Pasted text #2 2951 chars] and more', 'something else']) {
    st.log = []; st.screen = box('');
    (a as any).deps.tmux.pasteText = async () => { st.screen = box(other); };
    await assert.rejects(a.send(s, { text: 'dictated text '.repeat(211) }), /did not show up/);
    assert.ok(!st.log.some(x => x[1] === 'Enter'));
  }
  let reads = 0;
  st.log = []; st.screen = box('');
  (a as any).deps.tmux.pasteText = async () => { reads = 0; const c = (a as any).deps.tmux.captureEsc; (a as any).deps.tmux.captureEsc = async () => (++reads < 3 ? box('') : ((a as any).deps.tmux.captureEsc = c, box('slow screen'))); };
  await a.send(s, { text: 'slow screen' });
  assert.ok(st.log.some(x => x[1] === 'Enter'));
  (a as any).deps.tmux.pasteText = paste0;
  // a paste that does not show up: no Enter
  st.log = []; st.screen = box('');
  const orig = st.screen;
  (a as any).deps.tmux.pasteText = async () => { st.screen = orig; };
  await assert.rejects(a.send(s, { text: 'hello there' }), /did not show up/);
  assert.ok(!st.log.some(x => x[1] === 'Enter'));
  st.screen = fx('trust.txt');
  await assert.rejects(a.send(s, { text: 'x' }), /folder trust prompt/);
  st.screen = box('', 'esc to cancel');
  await assert.rejects(a.send(s, { text: 'x' }), /working/);
  st.screen = box('stuck draft'); st.stuck = true;
  await assert.rejects(a.send(s, { text: 'x', force: true }), /Could not clear/);
});

test('agy adapter: clear sends /clear, moves the recipe to a new session with the new conversation, the old one ends', async () => {
  const { a, st, dir } = adapter(box(''));
  const NEW = '0a1b2c3d-1111-4222-8333-444455556666';
  const logFile = join(dir, 'cli.log');
  writeFileSync(logFile, `Created conversation ${CONV}\nStreaming conversation ${CONV}\n`);
  a.saveRecipe({ ...validateAgyRecipe({ cwd: '/w/app', name: 'App' }), sessionId: 'lh-1', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' }, conversationId: CONV, logFile, orderId: '7' });
  const s = (await a.get('lh-1'))!;
  assert.equal(s.agy.conversationId, CONV);
  st.onEnter = () => { appendFileSync(logFile, `Created conversation ${NEW}\ncleared project permissions\nStreaming conversation ${NEW}\n`); st.screen = box(''); };
  const r = await a.clear(s);
  assert.equal(r.sessionId, 'lh-1');
  assert.equal(r.conversationId, NEW);
  assert.notEqual(String(r.newSessionId), 'lh-1');
  assert.ok(st.log.some(x => x[0] === 'paste' && x[1] === '/clear'));
  const nr = a.loadRecipe(r.newSessionId)!;
  assert.equal(nr.conversationId, NEW);
  assert.equal(nr.clearedFrom, 'lh-1');
  assert.equal(nr.tmux?.pane, '%5');
  assert.equal(nr.orderId, '7');
  assert.equal(nr.name, 'App');
  const or = a.loadRecipe('lh-1')!;
  assert.equal(or.conversationId, CONV);
  assert.equal(or.tmux, null);
  assert.equal(or.supersededBy, r.newSessionId);
  const list = await a.list();
  const live = list.find(x => x.sessionId === r.newSessionId)!;
  assert.equal(live.cleared.from, s.sessionId);
  assert.equal(live.pid, 101);
  assert.equal(live.agy.conversationId, NEW);
  const ended = list.find(x => x.sessionId === 'lh-1')!;
  assert.equal(ended.state, 'ended');
  assert.equal(ended.agy.conversationId, CONV);
  // refusals: not Longhall's, an open dialog, no new conversation
  await assert.rejects(a.clear({ sessionId: 'x', tool: 'antigravity', recipe: null }), /created by Longhall/);
  const s2 = (await a.get(r.newSessionId))!;
  st.screen = fx('trust.txt');
  await assert.rejects(a.clear(s2), /folder trust prompt/);
  st.screen = box(''); st.onEnter = null;
  await assert.rejects(a.clear(s2), /did not report a new conversation/);
});

test('agy adapter: a Default session that came up in Auto is switched and checked; no key before the status line (0.18.31)', async () => {
  const { a, st } = adapter(box('', '? for shortcuts', 'auto · Gemini 3.8 Flash · low'));
  (a as any).deps.runtime = () => ({ workerMcp: null, runtime: { settingsFile: '/s.json', env: { LONGHALL_AGY_SESSION: 'x' } } });
  let tabs = 0;
  const orig = (a as any).deps.tmux.sendKeys;
  (a as any).deps.tmux.sendKeys = async (p: string, ...k: string[]) => { await orig(p, ...k); if (k.flat().includes('BTab')) { tabs++; st.screen = box('', '? for shortcuts', 'Gemini 3.8 Flash · low'); (a as any).screens.clear(); } };
  const res: any = await a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy default' } });
  assert.equal(res.started, true);
  assert.equal(tabs, 1);
  assert.equal(res.modeApplied, true, 'ended in Default');
  assert.equal(res.mode, 'default');
  const b = adapter(`history\n${'─'.repeat(80)}\n\x1b[94m>\x1b[39m \n${'─'.repeat(80)}\n? for shortcuts\n`);
  let pressed = 0;
  const o2 = (b.a as any).deps.tmux.sendKeys;
  (b.a as any).deps.tmux.sendKeys = async (p: string, ...k: string[]) => { if (k.flat().includes('BTab')) pressed++; await o2(p, ...k); };
  (b.a as any).deps.runtime = () => ({ workerMcp: null, runtime: { settingsFile: '/s.json', env: {} } });
  const r2: any = await b.a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy nostatus' } });
  assert.equal(pressed, 0, 'no Shift+Tab without a status line');
  assert.equal(r2.modeApplied, false);
  assert.match(r2.notes.join(' '), /mode default/);
});

test('agy adapter: background tasks after the turn = an idle session with background work; a restart still waits for them (0.23.41)', async () => {
  const R = '─'.repeat(80);
  const screen = (footer: string) => `history\n${R}\n\x1b[94m>\x1b[39m \n${R}\n  ● [12:43:31] npx gatsby develop running\n${R}\n${footer}${' '.repeat(40)}auto · Gemini 4 Neon · high · 2 task(s) · /tasks\n`;
  const { a, st } = adapter(screen('? for shortcuts'));
  a.saveRecipe({ ...validateAgyRecipe({ cwd: '/w/app', name: 'App' }), sessionId: 'lh-1', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' } });
  const s = (await a.get('lh-1'))! as any;
  assert.equal(s.state, 'idle');
  assert.deepEqual(s.background.map((b: any) => [b.kind, b.label]), [['task', 'npx gatsby develop'], ['task', '']]);
  await assert.rejects((a as any).waitTurnEnd(s, 'lh-1', {}, 0), /background tasks within/);
  st.screen = screen('esc to cancel'); (a as any).screens.clear();
  const w = (await a.get('lh-1'))! as any;
  assert.deepEqual([w.state, w.background.length], ['working', 2]);
  st.screen = box(''); (a as any).screens.clear();
  const n = (await a.get('lh-1'))! as any;
  assert.deepEqual([n.state, n.background], ['idle', undefined]);
  assert.equal(await (a as any).waitTurnEnd(n, 'lh-1', {}, 0), n);
});

test('screen: agy subagents running after the turn keep the session working (0.23.30)', () => {
  const R = '─'.repeat(80);
  const rows = ['  ● Agent(self: Competitor Researcher Batch 6) · Gemini 4 Neon  Validating feature completeness across the full key set. · 6m59s',
    '  ● Agent(self: Competitor Researcher Batch 2) · Gemini 4 Neon  Searching web · 7m3s', '  ↓ 1 more'];
  const screen = `history\n${R}\n\x1b[94m>\x1b[39m \n${R}\n${rows.join('\n')}\n${R}\n? for shortcuts${' '.repeat(40)}auto · Gemini 4 Neon · high · 6 subagent(s)\n`;
  const s = parseAgyScreen(screen);
  assert.deepEqual([s.input.present, s.working, s.subagents, s.status?.mode, s.status?.model, s.status?.effort], [true, true, 6, 'auto', 'Gemini 4 Neon', 'high']);
  const idle = parseAgyScreen(`history\n${R}\n\x1b[94m>\x1b[39m \n${R}\n? for shortcuts${' '.repeat(40)}auto · Gemini 4 Neon · high\n`);
  assert.deepEqual([idle.input.present, idle.working, idle.subagents], [true, false, undefined]);
});

test('screen: background tasks under the input box do not hide the box, the status or a running turn (0.18.31)', () => {
  const R = '─'.repeat(80);
  const screen = (footer: string, rows: string[]) => `history\n${R}\n\x1b[94m>\x1b[39m \n${R}\n${rows.join('\n')}\n${R}\n${footer}${' '.repeat(40)}auto · Gemini 4 Hydrogen · high · ${rows.length} task(s) · /tasks\n`;
  assert.deepEqual(parseAgyStatus('Gemini 3.8 Flash · low · 1 task(s) · /tasks'), { mode: 'default', model: 'Gemini 3.8 Flash', effort: 'low' });
  const task = '  ● [16:08:05] grep -rn "x" /tmp/a';
  const busy = parseAgyScreen(screen('esc to cancel', [task]));
  assert.deepEqual([busy.input.present, busy.working, busy.status?.mode, busy.status?.model], [true, true, 'auto', 'Gemini 4 Hydrogen']);
  // a task in the background while the turn has ended: 0.23.41 idle, the task listed as background work
  const after = parseAgyScreen(screen('? for shortcuts', [task, '  ● [16:08:09] npm test', '  +2 more']));
  assert.deepEqual([after.input.present, after.working, after.tasks, after.status?.mode], [true, false, 3, 'auto']);
  assert.deepEqual(after.taskLabels, ['grep -rn "x" /tmp/a', 'npm test']);
  // the real screen of 30.11.2026: six translation jobs, "↓ 1 more"
  const R2 = '─'.repeat(80);
  const six = parseAgyScreen(`history\n${R2}\n\x1b[94m>\x1b[39m \n${R2}\n  ● [09:17:16] python3 tools/i18n/translate.py --project website --lang lt,lv,et running\n  ↓ 1 more\n${R2}\n? for shortcuts${' '.repeat(40)}auto · Gemini 4 Neon · high · 6 task(s) · /tasks\n`);
  assert.deepEqual([six.input.present, six.working, six.tasks, six.status?.model], [true, false, 6, 'Gemini 4 Neon']);
  assert.deepEqual(six.taskLabels, ['python3 tools/i18n/translate.py --project website --lang lt,lv,et']);
  // no task, no subagent: idle
  const idle = parseAgyScreen(`history\n${R2}\n\x1b[94m>\x1b[39m \n${R2}\n? for shortcuts${' '.repeat(40)}auto · Gemini 4 Neon · high\n`);
  assert.deepEqual([idle.input.present, idle.working], [true, false]);
  // other text between two rules is not a task list: no input box is made up
  assert.equal(parseAgyScreen(screen('? for shortcuts', ['Allow calling this tool?'])).input.present, false);
});

test('panel decisions: real agy dialogs get one-time Allow and Deny; "always" and unnamed requests stay in the terminal (0.18.32)', () => {
  const R = '─'.repeat(80);
  const dlg = (body: string[], opts: string[], status = 'auto · Gemini 4 Hydrogen · high') => parseAgyScreen(`history\n${R}\n${body.join('\n')}\n> ${opts[0]}\n${opts.slice(1).map(o => `  ${o}`).join('\n')}\n  ↑/↓ Navigate · tab Amend\nesc to cancel${' '.repeat(50)}${status}\n`);
  const labels = (x: any) => agyPermissionChoices(x.dialog).map(o => [o.decision, o.label]);
  const auto = dlg(['Reason: Because the slot has no marker, up will drop its database.', 'Requesting permission for:', '   bash tools/local-stack.sh up /w', 'Run this command?'],
    ['1. Yes, run command', "2. Yes, and always allow in this conversation for commands that start with 'bash'", "3. Yes, and always allow for commands that start with 'bash' (Persist to settings.json)", '4. No, cancel']);
  assert.deepEqual(labels(auto), [['yes', 'Yes, run command'], ['session', "Yes, and always allow in this conversation for commands that start with 'bash'"], ['no', 'No, cancel']], '0.23.30: the conversation grant, never the settings.json one');
  assert.equal(auto.status?.mode, 'auto', 'the mode stays known while a dialog is open');
  const file = dlg(['work/new.txt  +1', '  1  +  x', 'Allow creation of this file?'], ['Yes, allow creation', 'No, deny creation'], 'Gemini 3.8 Flash · low');
  assert.deepEqual(labels(file), [['yes', 'Yes, allow creation'], ['no', 'No, deny creation']]);
  const edit = dlg(['/Users/u/.gemini/config/mcp_config.json  +7', '   6  +      },', '   7  +      "ga4": {', 'Accept this file edit?'], ['1. Yes, accept this change', '2. No, reject this change'], 'auto · Gemini 4 Neon · high');
  assert.deepEqual(labels(edit), [['yes', 'Yes, accept this change'], ['no', 'No, reject this change']], '0.28.7: an edit of an existing file');
  assert.deepEqual(labels(dlg(['Accept this file edit?'], ['1. Yes, accept this change', '2. No, reject this change'])), [], 'no file and diff on the card: no buttons');
  assert.equal(file.status?.mode, 'default');
  const mcp = dlg(['server/tool', 'Allow calling this tool?'], ['1. Yes, allow tool call', "2. Yes, and always allow tool 'server/tool' in this conversation", '3. No, deny tool call', "4. No, and always deny tool 'server/tool' in this conversation"]);
  assert.deepEqual(labels(mcp), [['yes', 'Yes, allow tool call'], ['session', "Yes, and always allow tool 'server/tool' in this conversation"], ['no', 'No, deny tool call']]);
  // nothing says what would be approved, or only "always" answers: no buttons
  assert.deepEqual(labels(dlg(['Allow creation of this file?'], ['Yes, allow creation', 'No, deny creation'])), []);
  assert.deepEqual(labels(dlg(['some clipped text', 'Run this command?'], ['1. Yes, run command', '2. No, cancel'])), []);
  assert.deepEqual(labels(dlg(['Requesting permission for:', '  ls', 'Run this command?'], ['1. Yes, and always allow', '2. No, cancel'])), []);
});

test('a message during a turn: agy holds it, alt+m makes it join the turn; an idle session gets no extra key (0.18.33)', async () => {
  const R = '─'.repeat(80);
  const running = (draft: string) => `⡿  Running command...\n${R}\n\x1b[94m>\x1b[39m ${draft}\n${R}\nesc to cancel${' '.repeat(40)}auto · Gemini 3.8 Flash · low\n`;
  const held = `⡿  Running command...\n└ Tip: x\n▸ note (alt+m to send immediately)\n${R}\n\x1b[94m>\x1b[39m \n${R}\n  Press up to edit queued messages${' '.repeat(40)}auto · Gemini 3.8 Flash · low\n`;
  assert.equal(agyQueuedRow(held), true);
  assert.equal(agyQueuedRow(running('')), false);
  assert.equal(parseAgyScreen(held).working, true, 'still working with a queued message');
  const { a, st } = adapter(running(''));
  const keys: string[] = [];
  const t = (a as any).deps.tmux;
  const k0 = t.sendKeys, p0 = t.pasteText;
  t.pasteText = async (pane: string, text: string) => { await p0(pane, text); st.screen = running(text); (a as any).screens.clear(); };
  t.sendKeys = async (pane: string, ...k: string[]) => { keys.push(...k.flat()); await k0(pane, ...k); if (k.flat().includes('Enter')) st.screen = held; };
  const s = { sessionId: 'x', tool: 'antigravity', managed: true, recipe: { sessionId: 'x' }, tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' }, pid: 101 } as any;
  await assert.rejects(a.send(s, { text: 'note' }), /working/, 'without force it is not typed into the turn');
  const r: any = await a.send(s, { text: 'note', force: true });
  assert.equal(r.steered, true);
  assert.deepEqual(keys.slice(-2), ['Enter', 'M-m']);
  const b = adapter(box(''));
  const bk: string[] = [];
  const bt = (b.a as any).deps.tmux, bk0 = bt.sendKeys, bp0 = bt.pasteText;
  bt.pasteText = async (pane: string, text: string) => { await bp0(pane, text); b.st.screen = box(text); (b.a as any).screens.clear(); };
  bt.sendKeys = async (pane: string, ...k: string[]) => { bk.push(...k.flat()); await bk0(pane, ...k); };
  const r2: any = await b.a.send(s, { text: 'hello' });
  assert.equal(r2.steered, undefined);
  assert.ok(!bk.includes('M-m'));
});

test('agy adapter: closing a session ends its open forms (0.18.30)', async () => {
  const { a, st } = adapter(fx('trust.txt'));
  let enters = 0;
  st.onEnter = () => { if (++enters === 2) st.screen = box(''); };
  const res = await a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy forms' } });
  const ended: string[] = [];
  (a as any).deps.endPending = (id: string) => ended.push(id);
  const s = (await a.list({ all: true })).find(x => x.sessionId === res.sessionId)!;
  await a.kill(s);
  assert.deepEqual(ended, [res.sessionId]);
});

test('agy adapter: create types the command (trust answered only on "Yes"), kill only longhall-* recipes', async () => {
  const { a, st } = adapter(fx('trust.txt'));
  let enters = 0;
  st.onEnter = () => { if (++enters === 2) st.screen = box(''); }; // 1st Enter runs the command, 2nd answers the trust prompt
  const res = await a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy test', model: 'gemini-3.8-flash-low', effort: 'low', mode: 'plan' } });
  assert.equal(res.started, true);
  assert.equal((res as any).trustAccepted, true);
  assert.equal(res.tmux?.session, 'longhall-agy-test');
  const lit = st.log.find(x => x[0] === 'literal')![1];
  assert.match(lit, /^\/bin\/agy --model gemini-3\.8-flash-low --mode plan --log-file \S+\.log$/);
  assert.doesNotMatch(lit, /dangerously/);
  const rec = a.loadRecipe(res.sessionId)!;
  assert.equal(rec.tool, 'antigravity');
  // no trust answer without consent
  const b = adapter(fx('trust.txt'));
  const r2 = await b.a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy two' }, trust: false });
  assert.equal(r2.started, false);
  assert.equal((r2 as any).needsTrust, true);
  assert.ok(!b.st.log.some(x => x[0] === 'keys' && x[1] === 'Enter' && b.st.log.indexOf(x) > b.st.log.findIndex(y => y[0] === 'literal') + 1));
  // kill: recipes only, longhall-* only
  await assert.rejects(a.kill({ sessionId: 'x', tool: 'antigravity', recipe: null }), /created by Longhall/);
  await assert.rejects(a.kill({ sessionId: 'x', tool: 'antigravity', recipe: { ...rec, tmux: { session: 'agy-login', window: 0, pane: '%6' } } }), /longhall-\*/);
  const k = await a.kill({ sessionId: rec.sessionId, tool: 'antigravity', recipe: rec, pid: null });
  assert.equal(k.tmux, 'longhall-agy-test');
  assert.ok(st.log.some(x => x[0] === 'kill-session' && x[1] === 'longhall-agy-test'));
  await assert.rejects(a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'x', extraArgs: ['--dangerously-skip-permissions'] } }), /extraArgs/);
});

const permissionScreen = (selected = 0, command = 'printf fixture > fixture.txt') => [
  'Requesting permission for:', `   ${command}`, 'Run this command?', '',
  ...['1. Yes, run command', '2. Yes, and always allow in this conversation', '3. Yes, and always allow (Persist to settings.json)', '4. No, cancel'].map((x, i) => `  ${i === selected ? '>' : ' '} ${x}`),
  '', '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command',
].join('\n');

async function permissionAdapter() {
  const ctx = adapter(permissionScreen());
  ctx.a.saveRecipe({ ...validateAgyRecipe({ cwd: '/w/app', name: 'Fixture' }), sessionId: 'lh-1', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' } });
  let selected = 0;
  (ctx.a as any).deps.tmux.sendKeys = async (_pane: string, key: string) => {
    ctx.st.log.push(['keys', key]);
    if (key === 'Down') selected++;
    if (key === 'Up') selected--;
    ctx.st.screen = key === 'Enter' ? box('') : permissionScreen(selected);
  };
  return { ...ctx, session: (await ctx.a.get('lh-1'))! };
}

test('agy decisions: only confirmed one-time yes/no, permission content bound to fingerprint', async () => {
  assert.deepEqual(agyPermissionChoices(parseAgyScreen(permissionScreen().replace('Yes, run command', 'Yes, run command  (always allow)')).dialog), [], 'do not discard persistent permission annotations');
  assert.deepEqual(agyPermissionChoices(parseAgyScreen(permissionScreen().replace('Requesting permission for:', '')).dialog), [], 'clipped requests stay in the terminal');
  const longCommand = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  assert.notEqual(parseAgyScreen(permissionScreen(0, 'first\n' + longCommand)).dialog?.id, parseAgyScreen(permissionScreen(0, 'second\n' + longCommand)).dialog?.id, 'fingerprint includes the beginning of a long request');
  assert.notEqual(parseAgyScreen(permissionScreen(0, 'first')).dialog?.id, parseAgyScreen(permissionScreen(0, 'second')).dialog?.id);
  for (const decision of ['yes', 'no', 'session']) {
    const { a, st, session } = await permissionAdapter();
    assert.deepEqual(session.agy.permissionChoices.map((c: any) => c.decision), ['yes', 'session', 'no']);
    const dialogId = session.dialog.id;
    for (const params of [{ decision, dialogId }, { decision: 'always', dialogId, confirm: true }, { decision, dialogId: 'stale', confirm: true }]) {
      await assert.rejects(a.respond(session, params));
      assert.equal(st.log.length, 0);
    }
    const r = await a.respond(session, { decision, dialogId, confirm: true });
    assert.equal(r.closed, true);
    assert.deepEqual(st.log, decision === 'yes' ? [['keys', 'Enter']] : decision === 'session' ? [['keys', 'Down'], ['keys', 'Enter']] : [['keys', 'Down'], ['keys', 'Down'], ['keys', 'Down'], ['keys', 'Enter']]);
    await assert.rejects(a.respond(session, { decision, dialogId, confirm: true }), /changed|closed|answered/);
    st.screen = permissionScreen();
    const next = await a.screenOf('%5', true);
    assert.notEqual(next?.dialog?.id, dialogId, 'an identical later prompt has a fresh incarnation');
    await assert.rejects(a.respond(session, { decision, dialogId, confirm: true }), /changed/);
  }
});

test('agy decisions: no Enter after changed command, stuck selection, trust/setup, unmanaged or duplicate action', async () => {
  {
    const { a, st, session } = await permissionAdapter();
    (a as any).deps.tmux.sendKeys = async (_p: string, key: string) => { st.log.push(['keys', key]); st.screen = permissionScreen(1, 'different command'); };
    await assert.rejects(a.respond(session, { decision: 'no', dialogId: session.dialog.id, confirm: true }), /changed/);
    assert.ok(!st.log.some(k => k[1] === 'Enter'));
  }
  {
    const { a, st, session } = await permissionAdapter();
    (a as any).deps.tmux.sendKeys = async (_p: string, key: string) => { st.log.push(['keys', key]); };
    await assert.rejects(a.respond(session, { decision: 'no', dialogId: session.dialog.id, confirm: true }), /not selected/);
    assert.ok(!st.log.some(k => k[1] === 'Enter'));
  }
  for (const screen of [fx('trust.txt'), fx('setup-theme.txt')]) {
    const { a, st, session } = await permissionAdapter(); st.screen = screen;
    const d = (await a.screenOf('%5', true))!.dialog!;
    await assert.rejects(a.respond(session, { decision: 'yes', dialogId: d.id, confirm: true }), /requires the terminal/);
    assert.equal(st.log.length, 0);
  }
  {
    const { a, st, session } = await permissionAdapter();
    await assert.rejects(a.respond({ ...session, managed: false }, { decision: 'yes', dialogId: session.dialog.id, confirm: true }), /only Longhall/);
    const results = await Promise.allSettled([1, 2].map(() => a.respond(session, { decision: 'yes', dialogId: session.dialog.id, confirm: true })));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(st.log.filter(k => k[1] === 'Enter').length, 1);
  }
});

test('0.16.13: extra workspace directories (--add-dir) - validated, deduplicated, kept by the recipe; the first-run setup is recognized', () => {
  const r = validateAgyRecipe({ cwd: '/home/dev/acme', name: 'Argon', mode: 'auto', addDirs: ['/home/dev/acme-worktrees/', '/home/dev/acme-worktrees', '/tmp/x'] });
  assert.equal(r.mode, 'auto');
  assert.deepEqual(r.addDirs, ['/home/dev/acme-worktrees', '/tmp/x']);
  assert.deepEqual(buildAgyArgs({ ...r, logFile: null }, { resume: false }), ['--mode', 'auto', '--add-dir', '/home/dev/acme-worktrees', '--add-dir', '/tmp/x']);
  assert.equal(validateAgyRecipe({ cwd: '/x', name: 'n' }).addDirs, undefined, 'none by default');
  for (const bad of [['relative'], ['/a/../b'], ['/'], 'not-a-list', Array(21).fill('/a')]) assert.throws(() => validateAgyRecipe({ cwd: '/x', name: 'n', addDirs: bad }), /addDirs/);
  // first-run setup and sign-in screens; the normal start screen is not one
  assert.equal(agySetupScreen('Welcome to Antigravity\n\nChoose a theme\n❯ Dark\n  Light')?.kind, 'onboarding');
  assert.equal(agySetupScreen('Sign in to continue\n  1. Google account')?.kind, 'login');
  assert.match(agySetupScreen('Select your color theme')!.reason, /run `agy` once in a terminal/);
  assert.equal(agySetupScreen('  ▄▀▀      ▀▀▄\n────────\n> Read the file TASK.md\n● Used ReadFile'), null);
});

// agy 1.5 on a profile without a login (captured 2026-12-10, profile without a token)
const AGY_LOGIN = '     ▄▀▀▄\n    ▀▀▀▀▀▀\n   ▀▀▀▀▀▀▀▀\n  ▄▀▀    ▀▀▄\n ▄▀▀      ▀▀▄\n Welcome to the Antigravity CLI. You are currently not signed in.\n Select login method:\n > 1. Google OAuth\n   2. Use a Google Cloud project\n   ↑/↓ Navigate · enter Select';

test('0.28.1: a profile without an agy login - the sign-in screen is recognized, the session is not left waiting, create is refused', async () => {
  assert.equal(agySetupScreen(AGY_LOGIN)?.kind, 'login');
  const { a, st, dir } = adapter(AGY_LOGIN);
  await assert.rejects(a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy signed out' } }), (e: any) => {
    assert.match(e.message, /not signed in on account default - no session was started/);
    assert.deepEqual([e.data.notSignedIn, e.data.tool, e.data.profile], [true, 'antigravity', 'default']);
    return true;
  });
  assert.ok(st.log.some(x => x[0] === 'kill-session' && x[1] === 'longhall-agy-signed-out'), 'its tmux session is closed');
  assert.ok(!st.sessions.has('longhall-agy-signed-out'));
  const left = readdirSync(join(dir, 'antigravity', 'sessions')).filter(f => f.endsWith('.json'));
  assert.deepEqual(left, [], 'no recipe is left behind');
  assert.ok(!(await a.list()).some(s => s.name === 'Agy signed out'));
});

test('0.28.2: the sign-in screen while agy renews an expired token is not a missing login; agy models decides before a refusal', async () => {
  // a) the screen shows for a few reads (token renewal), then the input box: the session starts
  {
    const { a, st } = adapter(AGY_LOGIN);
    let reads = 0;
    const cap = (a as any).deps.tmux.captureEsc;
    (a as any).deps.tmux.captureEsc = async (...x: any[]) => (++reads > 12 ? box('') : cap(...x));
    const res: any = await a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy renewing' } });
    assert.equal(res.started, true);
    assert.ok(!st.log.some(x => x[0] === 'kill-session'));
  }
  // b) the screen stays, but agy models says signed in: not refused, the session is kept for the terminal
  {
    const { a, st } = adapter(AGY_LOGIN);
    const asked: string[] = [];
    (a as any).deps.signedIn = async (p: string) => { asked.push(p); return true; };
    const res: any = await a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy stuck' } });
    assert.equal(res.started, false);
    assert.equal(res.needsSetup, undefined);
    assert.deepEqual(asked, ['default'], 'asked once');
    assert.ok(!st.log.some(x => x[0] === 'kill-session'));
  }
  // c) the screen stays and agy models says not signed in: refused
  {
    const { a } = adapter(AGY_LOGIN);
    (a as any).deps.signedIn = async () => false;
    await assert.rejects(a.create({ recipe: { tool: 'antigravity', cwd: tmpdir(), name: 'Agy out' } }), /not signed in/);
  }
});

test('0.16.13: a status line with a notice at the end ("AI: Out of credits") still gives the mode', () => {
  assert.deepEqual(parseAgyStatus('Gemini 4 Argon · medium · AI: Out of credits'), { mode: 'default', model: 'Gemini 4 Argon', effort: 'medium' });
  assert.deepEqual(parseAgyStatus('auto · Gemini 4 Argon · medium'), { mode: 'auto', model: 'Gemini 4 Argon', effort: 'medium' });
});

test('0.17.4: taking over an agy session from the user terminal - stopped there, resumed in longhall-* with --conversation', async () => {
  const { a, st, dir, procs } = adapter(box(''));
  // no conversation known yet: nothing to take over
  const u0 = (await a.get('agy-p201'))!;
  assert.equal(u0.managed, false);
  await assert.rejects(a.restart(u0, { takeover: true, confirm: true }), /no conversation yet/);
  await assert.rejects(a.restart(u0, { takeover: true }), /confirm/);
  // agy holds the conversation's presence lock (as on Linux: /proc/<pid>/fd)
  mkdirSync(join(dir, 'noproc', '201', 'fd'), { recursive: true });
  symlinkSync(`/home/x/.gemini/antigravity-cli/presence/${CONV}.lock`, join(dir, 'noproc', '201', 'fd', '7'));
  (a as any).deps.kill = (pid: number) => { procs.delete(pid); st.log.push(['kill', String(pid)]); };
  const panes = (a as any).deps.tmux.listPanes;
  (a as any).deps.tmux.listPanes = async () => (await panes()).map((x: any) => (x.paneId === '%6' ? { ...x, path: dir } : x));
  const u = (await a.get('agy-p201'))!;
  assert.equal(u.agy.conversationId, CONV);
  const r: any = await a.restart(u, { takeover: true, confirm: true });
  assert.equal(r.takenOver, true);
  assert.equal(r.previousSessionId, 'agy-p201');
  assert.ok(st.log.some(x => x[0] === 'kill' && x[1] === '201'), 'agy stopped in the user terminal');
  assert.ok(!st.log.some(x => x[0] === 'kill-session' && x[1] === 'agy-login'), 'the user terminal itself stays');
  const ns = st.log.find(x => x[0] === 'new-session')!;
  assert.match(ns[1], /^longhall-/);
  assert.match(st.log.filter(x => x[0] === 'literal').pop()![1], new RegExp(`--conversation ${CONV}`));
  const rec = a.loadRecipe(r.newSessionId)!;
  assert.deepEqual([rec.conversationId, rec.cwd, rec.tmux?.session], [CONV, dir, ns[1]]);
  // a session that is already Longhall's is left as it is
  assert.equal((await a.takeover({ ...u, recipe: rec } as any)).takenOver, false);
});



test('agy image reference keeps the guarded input path and never answers an open dialog', async () => {
  const { a, st } = adapter(box(''));
  a.saveRecipe({ ...validateAgyRecipe({ cwd: '/w/app', name: 'Image fixture' }), sessionId: 'image-fixture', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' } });
  const s = (await a.get('image-fixture'))!;
  const text = 'Attached image: "/synthetic/uploads/example.png" (open with the image viewer).';
  await a.send(s, { text });
  assert.deepEqual(st.log.slice(-2), [['paste', text], ['keys', 'Enter']]);
  st.screen = fx('permission.esc.txt'); st.log = [];
  await assert.rejects(a.send(s, { text, force: true }), /dialog|permission/i);
  assert.equal(st.log.length, 0);
});

test('agy cost telemetry identifies configured-model estimates separately from recorded models', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-agy-cost-'));
  const path = join(dir, 'usage.jsonl');
  writeFileSync(path, [
    { step_index: 1, input_tokens: 1000, cache_read_tokens: 800, output_tokens: 20 },
    { step_index: 2, model: 'gemini-3.8-flash', input_tokens: 2000, cache_read_tokens: 1000, output_tokens: 30 },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  const u = agyUsage(path, 'gemini-4-argon-high');
  assert.equal(u.costs[0].estimatedModel, true); assert.equal(u.costs[0].model, 'gemini-4-argon-high');
  assert.equal(u.costs[1].estimatedModel, false); assert.equal(u.costs[1].model, 'gemini-3.8-flash');
  assert.equal(agyUsage(path).costs[0].model, null);
});

// ---------- 0.23.29: restart during a permission dialog, stale decision cards, a model agy did not take ----------

const tick = () => new Promise<void>(r => setImmediate(r));

function restartFixture(screen: string) {
  const ctx = adapter(screen);
  ctx.a.saveRecipe({ ...validateAgyRecipe({ cwd: '/w/app', name: 'Fixture' }), sessionId: 'lh-1', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' } });
  (ctx.a as any).sleep = () => tick(); // real turns of the event loop: the restart waits while the panel acts
  (ctx.a as any).deps.kill = (pid: number) => { ctx.procs.delete(pid); ctx.st.log.push(['kill', String(pid)]); };
  return ctx;
}

test('0.23.29: a restart picked during an agy permission dialog waits for the turn; the panel decision goes through first', async () => {
  const { a, st } = restartFixture(permissionScreen());
  let phase: 'dialog' | 'working' | 'restart' = 'dialog';
  (a as any).deps.tmux.sendKeys = async (_p: string, key: string) => {
    st.log.push(['keys', key]);
    if (key !== 'Enter') return;
    if (phase === 'dialog') { phase = 'working'; st.screen = box('', 'esc to cancel', 'Gemini 3.8 Flash · low'); }
    else if (phase === 'restart') st.screen = box('', '? for shortcuts', 'auto · Gemini 3.8 Flash · low');
  };
  const s = (await a.get('lh-1'))!;
  assert.equal(s.state, 'permission');
  const restarting = a.restart(s, { changes: { mode: 'auto' } });
  for (let i = 0; i < 30; i++) await tick();
  assert.ok(!st.log.some(x => x[0] === 'kill'), 'agy is not stopped while its permission dialog is open');
  const waiting = (await a.list()).find(x => x.sessionId === 'lh-1')!;
  assert.deepEqual(waiting.agy.restartPending?.changes, { mode: 'auto' });
  assert.deepEqual(waiting.agy.permissionChoices.map((c: any) => c.decision), ['yes', 'session', 'no'], 'the card keeps its buttons while the restart waits');
  const r = await a.respond(waiting, { decision: 'yes', dialogId: waiting.dialog.id, confirm: true });
  assert.equal(r.closed, true);
  for (let i = 0; i < 30; i++) await tick();
  assert.ok(!st.log.some(x => x[0] === 'kill'), 'the answered turn still runs - no stop yet');
  // the turn ends: now the restart stops agy and starts it again in auto mode
  phase = 'restart';
  st.screen = box('');
  const res = await restarting;
  const kill = st.log.findIndex(x => x[0] === 'kill');
  assert.ok(kill > st.log.findIndex(x => x[0] === 'keys' && x[1] === 'Enter'), 'stopped only after the decision');
  assert.match(st.log.filter(x => x[0] === 'literal').pop()![1], /--mode auto/);
  assert.equal(res.started, true);
  assert.equal(res.modeApplied, true);
  assert.equal((a as any).restartWaits.size, 0);
});

test('0.23.29: an unanswered permission dialog never lets the restart kill agy; it ends in a timeout, nothing stopped', async () => {
  const { a, st } = restartFixture(permissionScreen());
  const s = (await a.get('lh-1'))!;
  await assert.rejects(a.restart(s, { changes: { mode: 'auto' }, timeoutSec: 0 }), /did not finish its turn.*decision.*not restarted/);
  assert.ok(!st.log.some(x => x[0] === 'kill' || x[0] === 'literal'));
  assert.equal((await a.get('lh-1'))!.agy.restartPending, undefined);
  // a dialog that opens just before the stop: the fresh screen holds the restart too
  const b = restartFixture(box(''));
  const idle = (await b.a.get('lh-1'))!;
  b.st.screen = permissionScreen();
  await assert.rejects(b.a.restart(idle, { changes: { mode: 'auto' }, timeoutSec: 0 }), /did not finish its turn/);
  assert.ok(!b.st.log.some(x => x[0] === 'kill'));
});

test('0.23.29: a dialog agy keeps after the panel answer loses its buttons; a stale card gets the current dialog back', async () => {
  const { a, st, session } = await permissionAdapter();
  // Enter does not close it (agy shows the same request again)
  (a as any).deps.tmux.sendKeys = async (_p: string, key: string) => { st.log.push(['keys', key]); };
  const r = await a.respond(session, { decision: 'yes', dialogId: session.dialog.id, confirm: true });
  assert.equal(r.closed, false);
  const after = (await a.list()).find(x => x.sessionId === 'lh-1')!;
  assert.equal(after.dialog.id, session.dialog.id);
  assert.deepEqual(after.agy.permissionChoices, [], 'no second Allow on a dialog already answered');
  assert.equal(after.agy.answerNotTaken, true);
  await assert.rejects(a.respond(after, { decision: 'no', dialogId: session.dialog.id, confirm: true }), (e: any) => /already answered/.test(e.message) && e.data?.dialog === null);
  assert.equal(st.log.filter(x => x[1] === 'Enter').length, 1);
  // a card for a dialog that was replaced: the refusal carries the dialog now on the screen
  const b = await permissionAdapter();
  b.st.screen = permissionScreen(0, 'another command');
  await assert.rejects(b.a.respond(b.session, { decision: 'yes', dialogId: b.session.dialog.id, confirm: true }), (e: any) => /changed/.test(e.message) && !!e.data?.dialog?.id && e.data.dialog.id !== b.session.dialog.id);
});

test('0.23.29: a model id with an effort gets no --effort; a conflicting one is refused; agy running another model is shown', async () => {
  assert.equal(agyModelEffort('gemini-3.8-flash-low'), 'low');
  assert.equal(agyModelEffort('gemini-4-neon-high'), 'high');
  assert.equal(agyModelEffort('custom-model'), null);
  const r = validateAgyRecipe({ cwd: '/w', name: 'x', model: 'gemini-4-neon-high', effort: 'high' });
  assert.equal(r.effort, 'high');
  assert.ok(!buildAgyArgs(r, { resume: false }).includes('--effort'));
  assert.equal(validateAgyRecipe({ cwd: '/w', name: 'x', model: 'gemini-4-neon-high' }).effort, 'high');
  // the 07:08 case: flash-low with effort high made agy drop --model and run its last-used model (Neon High)
  assert.throws(() => validateAgyRecipe({ cwd: '/w', name: 'x', model: 'gemini-3.8-flash-low', effort: 'high' }), /already sets effort low/);
  // a restart of such a recipe (saved before 0.23.29) repairs it; a new model brings its own effort
  const { a, st, procs } = adapter(box('', '? for shortcuts', 'Gemini 4 Neon · high'));
  (a as any).deps.kill = (pid: number) => { procs.delete(pid); };
  st.onEnter = () => { st.screen = box(''); };
  const old = { ...validateAgyRecipe({ cwd: '/w/app', name: 'Comparator' }), model: 'gemini-3.8-flash-low', effort: 'high', sessionId: 'lh-1', tmux: { session: 'longhall-agy-app', window: 0, pane: '%5' }, createdAt: '2026-11-30T07:08:15.263Z' };
  a.saveRecipe(old);
  const rec = JSON.parse(readFileSync(a.recipePath('lh-1'), 'utf8'));
  rec.updatedAt = '2026-11-30T07:08:27.872Z';
  writeFileSync(a.recipePath('lh-1'), JSON.stringify(rec));
  const s = (await a.get('lh-1'))!;
  assert.equal(s.configuredModel, 'gemini-3.8-flash-low');
  assert.deepEqual(s.agy.modelMismatch, { configured: 'gemini-3.8-flash-low', running: 'Gemini 4 Neon · high' }, 'agy runs another model than the recipe');
  const res: any = await a.restart(s, {});
  assert.doesNotMatch(res.command, /--effort/);
  assert.equal(a.loadRecipe('lh-1')!.effort, 'low');
  // the same model shown by agy: no warning (also before it is signed in: the first 20 s are not judged)
  assert.equal(a.runsModel('gemini-3.8-flash-low', 'Gemini 3.8 Flash', 'low'), true);
  assert.equal(a.runsModel('claude-opus-5-5-medium', 'Claude Opus 5.5', 'medium'), true);
  assert.equal(a.runsModel('gpt-oss-120b-medium', 'GPT-OSS 120B', 'medium'), true);
  assert.equal(a.runsModel('gemini-3.8-flash-low', 'Gemini 4 Neon', 'high'), false);
  st.screen = box('', '? for shortcuts', 'Gemini 4 Neon · high');
  (a as any).screens.clear();
  assert.equal((await a.get('lh-1'))!.agy.modelMismatch, undefined, 'a recipe saved a moment ago is not judged yet');
  // 0.23.30: an effort picked in the header for an id that carries one switches the id instead of being refused
  st.screen = box('');
  const r2: any = await a.restart((await a.get('lh-1'))!, { changes: { effort: 'high' } });
  assert.match(r2.command, /--model gemini-3\.8-flash-high/);
  assert.doesNotMatch(r2.command, /--effort/);
  assert.equal(a.loadRecipe('lh-1')!.model, 'gemini-3.8-flash-high');
});
