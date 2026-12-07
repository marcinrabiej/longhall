// Antigravity sessions with a role, team MCP and decision forms (0.18.29).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agyGuardCall, agyPluginFiles, agyQuestionInput, agyRuntimeFor, installAgyPlugin, runRoleHooks, writeAgySettings } from '../antigravity/runtime.mjs';
import { buildAgyCommand, validateAgyRecipe } from '../antigravity/session.mjs';
import { normalizeAgyStep } from '../antigravity/transcript.mjs';
import { buildHookOutput, askUserQuestionInput } from '../hookout.mjs';
import { codexRoleInstructions, rolePreToolHooks } from '../roles.mjs';
import { limitStopKind } from '../limitstop.mjs';
import { parseAgyScreen } from '../antigravity/screen.mjs';
import { tailInfo } from '../transcript.mjs';
import { tailState } from '../codex/rollout.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'lh-agy-'));
const noLocal = { overlays: '/nonexistent' };
const ROLES = join(import.meta.dirname, '..', '..', '..', 'roles');

test('recipe: role is kept; runtime, worker config and other internals never come from the caller', () => {
  const r = validateAgyRecipe({ cwd: '/w', name: 'x', role: 'builder', workerMcp: '/evil.json', runtime: { settingsFile: '/evil', env: { PATH: '/evil' } } });
  assert.equal(r.role, 'builder');
  assert.equal(r.workerMcp, undefined);
  assert.equal(r.runtime, undefined);
  assert.throws(() => validateAgyRecipe({ cwd: '/w', name: 'x', role: '../x' }), /role/);
});

test('command: the session environment and settings file, nothing without a runtime', () => {
  const r: any = { ...validateAgyRecipe({ cwd: '/w', name: 'x' }), runtime: { settingsFile: '/s/a.json', env: { LONGHALL_AGY_SESSION: 'abc' } } };
  const cmd = buildAgyCommand(r, '/bin/agy', { resume: false });
  assert.ok(cmd.startsWith('env LONGHALL_AGY_SESSION=abc /bin/agy') || cmd.startsWith("'env'") || cmd.startsWith('env '), cmd);
  assert.match(cmd, /--settings/);
  assert.doesNotMatch(buildAgyCommand({ ...r, runtime: null }, '/bin/agy', { resume: false }), /env|--settings/);
});

test('plugin: inert without a session, idempotent install', () => {
  const root = join(tmp(), 'longhall');
  const o = { nodePath: '/n/node', hookPath: '/h/hook.mjs', mcpPath: '/h/mcp.mjs' };
  assert.equal(installAgyPlugin(root, o), true);
  assert.equal(installAgyPlugin(root, o), false);
  const hooks = JSON.parse(readFileSync(join(root, 'hooks.json'), 'utf8')).longhall;
  const cmd = hooks.PreToolUse[0].hooks[0].command;
  // another agy on the machine: the hook ends in sh, before node, with no output
  assert.equal(execFileSync('/bin/sh', ['-c', cmd], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' }), '');
  assert.match(agyPluginFiles({ ...o, root })['hooks.json'], /ask_question/);
});

test('plugin MCP: an agy process without a Longhall session gets a server with no tools', () => {
  const root = join(tmp(), 'longhall');
  installAgyPlugin(root, { nodePath: process.execPath, hookPath: '/h/hook.mjs', mcpPath: '/nonexistent/mcp.mjs' });
  const input = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }].map(x => JSON.stringify(x)).join('\n') + '\n';
  const env = { ...process.env }; delete env.LONGHALL_AGY_MCP;
  const out = execFileSync(process.execPath, [join(root, 'agy-mcp.mjs')], { input, env, encoding: 'utf8' }).trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(out[1].result.tools, []);
});

test('settings: the user rules stay whole, allow rule added, unreadable settings give no file', () => {
  const h = tmp();
  writeFileSync(join(h, 'settings.json'), JSON.stringify({ permissions: { allow: ['command(ls)'], deny: ['command(rm)'], ask: ['command(git push)'] } }));
  const f = writeAgySettings(join(h, 'r', 'a.json'), h, ['mcp(longhall_team/team)'])!;
  assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).permissions, { allow: ['command(ls)', 'mcp(longhall_team/team)'], deny: ['command(rm)'], ask: ['command(git push)'] });
  assert.equal(statSync(f).mode & 0o777, 0o600);
  writeFileSync(join(h, 'settings.json'), '{broken');
  assert.equal(writeAgySettings(join(h, 'r', 'b.json'), h, ['x']), null);
});

test('Default mode: agentMode "" for this session, with or without readable user rules; other modes leave it alone (0.18.31)', () => {
  const h = tmp();
  const only = JSON.parse(readFileSync(writeAgySettings(join(h, 'r', 'a.json'), h, [], { defaultMode: true })!, 'utf8'));
  assert.deepEqual(only, { agentMode: '' }, 'no permissions key: the user rules stay in force');
  writeFileSync(join(h, 'settings.json'), JSON.stringify({ permissions: { deny: ['command(rm)'] } }));
  assert.deepEqual(JSON.parse(readFileSync(writeAgySettings(join(h, 'r', 'b.json'), h, ['mcp(x/y)'], { defaultMode: true })!, 'utf8')), { agentMode: '', permissions: { deny: ['command(rm)'], allow: ['mcp(x/y)'] } });
  writeFileSync(join(h, 'settings.json'), '{broken');
  assert.deepEqual(JSON.parse(readFileSync(writeAgySettings(join(h, 'r', 'c.json'), h, ['mcp(x/y)'], { defaultMode: true })!, 'utf8')), { agentMode: '' }, 'Default holds even when the user rules cannot be read');
  assert.equal(writeAgySettings(join(h, 'r', 'd.json'), h, [], { defaultMode: false }), null);
  const rt = agyRuntimeFor({ sessionId: 'd', dir: join(h, 'r'), agyHome: h, defaultMode: true });
  assert.equal(JSON.parse(readFileSync(rt.settingsFile!, 'utf8')).agentMode, '');
});

test('runtime: worker MCP environment, coordinator token, or the session marker alone', () => {
  const h = tmp();
  const w = join(h, 'w.json'), tok = join(h, 'tok');
  writeFileSync(w, JSON.stringify({ mcpServers: { 'longhall-team': { env: { LONGHALL_URL: 'http://h', LONGHALL_TOKEN_FILE: '/t', LONGHALL_MCP_PROFILE: 'worker' } } } }));
  writeFileSync(tok, 'x');
  const a = agyRuntimeFor({ sessionId: 's', dir: join(h, 'r'), agyHome: h, workerConfig: w });
  assert.deepEqual(a.env, { LONGHALL_AGY_SESSION: 's', LONGHALL_URL: 'http://h', LONGHALL_TOKEN_FILE: '/t', LONGHALL_MCP_PROFILE: 'worker', LONGHALL_AGY_MCP: '1' });
  assert.deepEqual(JSON.parse(readFileSync(a.settingsFile!, 'utf8')).permissions.allow, ['mcp(longhall_team/team)']);
  const j = agyRuntimeFor({ sessionId: 'j', dir: join(h, 'r'), agyHome: h, dispatcherTokenFile: tok });
  assert.equal(j.env.LONGHALL_TOKEN_FILE, tok);
  assert.equal(j.env.LONGHALL_MCP_PROFILE, undefined);
  assert.deepEqual(JSON.parse(readFileSync(j.settingsFile!, 'utf8')).permissions.allow, ['mcp(longhall_team/sessions)']);
  assert.deepEqual(agyRuntimeFor({ sessionId: 'n', dir: join(h, 'r'), agyHome: h }), { env: { LONGHALL_AGY_SESSION: 'n' }, settingsFile: null });
});

test('question: agy arguments become the panel form, the answer goes back as the reason', () => {
  const input = agyQuestionInput({ questions: [{ is_multi_select: true, options: ['(Recommended) Red', 'Blue'], question: 'Pick' }] })!;
  assert.deepEqual(input, { questions: [{ question: 'Pick', multiSelect: true, options: [{ label: '(Recommended) Red' }, { label: 'Blue' }] }] });
  assert.equal(agyQuestionInput({ questions: [] }), null);
  const out = buildHookOutput('AgyPreToolUse', 'allow', { updatedInput: askUserQuestionInput(input, ['2']) });
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /Not an error/);
  // the conversation shows the question with its answer, not a failed tool
  const step = normalizeAgyStep({ step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'ERROR', error: `tool call denied by pre-tool hook: ${out.reason}` }, 4, 'call-1');
  assert.deepEqual(step.blocks, [{ kind: 'tool_result', toolUseId: 'call-1', content: '', isError: false, answers: { Pick: 'Blue' } }]);
  const no = buildHookOutput('AgyPreToolUse', 'deny', { message: 'not now' });
  assert.deepEqual(no, { decision: 'deny', reason: 'not now' });
  const denied = normalizeAgyStep({ step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'ERROR', error: 'tool call denied by pre-tool hook: not now' }, 4, 'call-1');
  assert.deepEqual(denied.blocks, [{ kind: 'tool_result', toolUseId: 'call-1', content: 'not now', isError: true }]);
  const call = normalizeAgyStep({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'ask_question', args: { questions: [{ is_multi_select: false, options: ['A'], question: 'Q' }] } }] }, 3);
  assert.equal((call.blocks[0] as any).name, 'AskUserQuestion');
});

test('guard mapping: agy tools as Claude Code hook input', () => {
  assert.deepEqual(agyGuardCall('run_command', { CommandLine: 'git push' }, '/w'), { tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: '/w' });
  assert.equal(agyGuardCall('run_command', { CommandLine: 'ls', Cwd: '/x' }, '/w')!.cwd, '/x');
  assert.deepEqual(agyGuardCall('edit_file', { Path: '/w/a', Target: 'x', Replacement: 'y' }, '/w'), { tool_name: 'Edit', tool_input: { file_path: '/w/a' }, cwd: '/w' });
  assert.equal(agyGuardCall('write_file', { Path: '/w/a', Content: 'x' }, '/w')!.tool_name, 'Write');
  assert.equal(agyGuardCall('call_mcp_tool', { ServerName: 'gmail', ToolName: 'send_email', Arguments: {} }, '/w')!.tool_name, 'mcp__gmail__send_email');
  assert.equal(agyGuardCall('read_file', { Path: '/w/a' }, '/w'), null);
});

test('Builder role in Antigravity: its real guard refuses push and external sending, passes ordinary work', async () => {
  const hooks = rolePreToolHooks(ROLES, 'builder');
  assert.ok(hooks.length);
  const d = tmp();
  execFileSync('git', ['init', '-q', '-b', 'feature/x', d]);
  const run = (tool: string, args: any) => runRoleHooks(hooks, agyGuardCall(tool, args, d)!, process.execPath);
  assert.match((await run('run_command', { CommandLine: 'git push origin HEAD' })).deny || '', /Builder/);
  assert.match((await run('call_mcp_tool', { ServerName: 'gmail-work', ToolName: 'send_email', Arguments: {} })).deny || '', /Builder/);
  assert.deepEqual(await run('run_command', { CommandLine: 'git status' }), {});
  assert.deepEqual(await run('write_file', { Path: join(d, 'a.txt'), Content: 'x' }), {});
});

test('a role hook that cannot run is reported, so agy asks instead of letting the call through', async () => {
  const r = await runRoleHooks([{ matcher: 'Bash', command: 'exit 3', root: tmp(), timeoutSec: 5 }], { tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: null }, process.execPath);
  assert.deepEqual(r, { failed: true });
});

test('role text for Antigravity: names ask_question and the team server; other hook events and permissions are refused', () => {
  const t = codexRoleInstructions(ROLES, 'builder', noLocal, 'Antigravity');
  assert.match(t, /Antigravity session/);
  assert.match(t, /ask_question/);
  assert.match(t, /longhall_team/);
  assert.throws(() => codexRoleInstructions(ROLES, 'builder', noLocal), /Codex/, 'Codex still refuses a role with hooks');
  const base = tmp();
  mkdirSync(join(base, 'r1', 'hooks'), { recursive: true });
  writeFileSync(join(base, 'r1', 'ROLE.md'), 'x');
  writeFileSync(join(base, 'r1', 'longhall.json'), '{}');
  writeFileSync(join(base, 'r1', 'hooks', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] } }));
  assert.throws(() => rolePreToolHooks({ builtin: tmp(), armory: base }, 'r1'), /Stop/);
});

test('limit stop: the messages of all three tools; ordinary text about limits is not one (0.18.34)', () => {
  assert.equal(limitStopKind('Your AI credits balance is too low to continue.'), 'credits');
  assert.equal(limitStopKind("You're out of usage credits. Run /usage-credits to keep using Fable 5.1 or /model to switch models."), 'credits');
  assert.equal(limitStopKind("You've hit your weekly limit · resets Nov 21 at 9pm (Europe/Warsaw)"), 'limit');
  assert.equal(limitStopKind("You've hit your usage limit. Upgrade to Pro or try again later."), 'limit');
  assert.equal(limitStopKind('RESOURCE_EXHAUSTED: Resource has been exhausted (e.g. check quota).'), 'limit');
  assert.equal(limitStopKind('The weekly limit indicator shows 100% in the panel'), null);
});

test('limit stop on the agy screen: while it is the last thing above the input box (0.18.34)', () => {
  const R = '─'.repeat(80);
  const screen = (above: string[], footer = '? for shortcuts') => `history\n${above.join('\n')}\n${R}\n\x1b[94m>\x1b[39m \n${R}\n${footer}${' '.repeat(40)}auto · Claude Opus 5.5 · medium\n`;
  const warn = ['⚠ Your AI credits balance is too low to continue.', 'Error ID: 27378012-67-2008'];
  assert.equal(parseAgyScreen(screen(warn)).limitStop, 'Your AI credits balance is too low to continue.');
  assert.equal(parseAgyScreen(screen([...warn, '● Ran 1 command (ls)', '  Done.'])).limitStop, null, 'the session went on after it');
  assert.equal(parseAgyScreen(screen(warn, 'esc to cancel')).limitStop, null, 'a running turn is not stopped');
  assert.equal(parseAgyScreen(screen(['⚠ Could not read the file.'])).limitStop, null, 'another warning');
});

test('limit stop in a Claude transcript: only while it is the last message (0.18.34)', () => {
  const f = join(tmp(), 't.jsonl');
  const stop = { type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', timestamp: '2026-11-18T16:12:34Z', message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your weekly limit · resets Nov 21 at 9pm (Europe/Warsaw)" }] } };
  const user = { type: 'user', timestamp: '2026-11-18T16:12:00Z', message: { role: 'user', content: 'go' } };
  writeFileSync(f, [user, stop, { type: 'system', subtype: 'turn_duration', timestamp: '2026-11-18T16:12:35Z' }].map(x => JSON.stringify(x)).join('\n') + '\n');
  assert.equal(tailInfo(f).limitStop?.at, '2026-11-18T16:12:34Z');
  const g = join(tmp(), 't.jsonl');
  writeFileSync(g, [user, stop, { ...user, timestamp: '2026-11-21T20:00:00Z' }].map(x => JSON.stringify(x)).join('\n') + '\n');
  assert.equal(tailInfo(g).limitStop ?? null, null, 'a newer message: the session went on');
});

test('limit stop in a Codex rollout: an error after the last turn start (0.18.34)', () => {
  const ev = (timestamp: string, payload: any) => JSON.stringify({ timestamp, type: 'event_msg', payload });
  const f = join(tmp(), 'r.jsonl');
  writeFileSync(f, [ev('2026-11-21T10:00:00Z', { type: 'task_started' }), ev('2026-11-21T10:00:05Z', { type: 'error', message: "You've hit your usage limit. Try again later." })].join('\n') + '\n');
  assert.equal(tailState(f).limitStop?.at, '2026-11-21T10:00:05Z');
  const g = join(tmp(), 'r.jsonl');
  writeFileSync(g, [ev('2026-11-21T10:00:05Z', { type: 'error', message: "You've hit your usage limit." }), ev('2026-11-21T12:00:00Z', { type: 'task_started' })].join('\n') + '\n');
  assert.equal(tailState(g).limitStop ?? null, null);
});
