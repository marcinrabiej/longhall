// Synthetic Codex rollouts for tests (shapes of codex-cli 0.166 rollouts; content is made up, nothing is copied from
// real conversations). writeCodexHome() builds a CODEX_HOME with three threads: a desktop thread with app-server
// items (code mode, a declined command, an MCP call, a file change, a subagent, compaction, an interrupted turn),
// its subagent thread and a CLI thread without items (plain function calls).
import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

export const DESKTOP_ID = '01a1d000-0000-7000-8000-000000000001';
export const SUB_ID = '01a1e000-0000-7000-8000-000000000002';
export const CLI_ID = '01a1f000-0000-7000-8000-000000000003';

const L = (timestamp: string, type: string, payload: any) => JSON.stringify({ timestamp, type, payload });
const usage = (input: number, output: number, total: number) => ({ input_tokens: input, cached_input_tokens: Math.floor(input / 2), cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 3, total_tokens: total });

export function desktopRollout(cwd: string): string[] {
  const t = (s: number) => new Date(Date.UTC(2026, 10, 2, 9, 0, s)).toISOString();
  return [
    L(t(0), 'session_meta', { id: DESKTOP_ID, session_id: DESKTOP_ID, timestamp: t(0), cwd, originator: 'Codex Desktop', cli_version: '0.166.0-alpha.5.1', source: 'vscode', thread_source: 'user', model_provider: 'openai', base_instructions: { text: 'synthetic base instructions' }, git: { branch: 'main', commit_hash: 'abc123' } }),
    L(t(1), 'event_msg', { type: 'task_started', turn_id: 'turn-1', collaboration_mode_kind: 'default' }),
    L(t(1), 'response_item', { type: 'additional_tools', id: 'at1', tools: [] }),
    L(t(1), 'response_item', { type: 'message', id: 'dev1', role: 'developer', content: [{ type: 'input_text', text: 'You are a synthetic agent.' }] }),
    L(t(1), 'response_item', { type: 'message', id: 'ctx1', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions\n<INSTRUCTIONS>synthetic</INSTRUCTIONS>' }], internal_chat_message_metadata_passthrough: { content_item_kinds: ['agents_md.instructions'] } }),
    L(t(1), 'world_state', { full: true, state: { big: 'x'.repeat(200) } }),
    L(t(1), 'turn_context', { turn_id: 'turn-1', model: 'gpt-test-1', effort: 'high', approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write' } }),
    L(t(2), 'response_item', { type: 'message', id: 'u1', role: 'user', content: [{ type: 'input_text', text: 'List the files please' }], internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] } }),
    L(t(2), 'event_msg', { type: 'item_completed', thread_id: DESKTOP_ID, item: { type: 'UserMessage', id: 'um1', content: [{ type: 'text', text: 'List the files please' }] } }),
    L(t(3), 'response_item', { type: 'reasoning', id: 'rs1', summary: [{ type: 'summary_text', text: '**Planning the listing**' }], encrypted_content: 'gAAAA-synthetic' }),
    L(t(3), 'response_item', { type: 'reasoning', id: 'rs2', summary: [], encrypted_content: 'gAAAA-synthetic' }),
    L(t(4), 'response_item', { type: 'custom_tool_call', id: 'ctc1', status: 'completed', call_id: 'call_a', name: 'exec', input: 'text(await tools.exec_command({cmd:"ls"}))' }),
    L(t(4), 'event_msg', { type: 'item_completed', item: { type: 'CommandExecution', id: 'exec-1', command: ['/bin/zsh', '-lc', 'ls'], cwd: `file://${cwd}`, status: 'completed', aggregated_output: 'a.txt\nb.txt\n', exit_code: 0 } }),
    L(t(4), 'event_msg', { type: 'item_completed', item: { type: 'CommandExecution', id: 'exec-2', command: ['/bin/zsh', '-lc', 'rm -rf build'], cwd: `file://${cwd}`, status: 'declined', aggregated_output: null, exit_code: null } }),
    L(t(5), 'response_item', { type: 'custom_tool_call_output', id: 'ctco1', call_id: 'call_a', output: [{ type: 'input_text', text: 'Script completed\nOutput:\n' }, { type: 'input_text', text: 'a.txt\nb.txt' }] }),
    L(t(5), 'response_item', { type: 'function_call', id: 'fc1', name: 'exec_command', arguments: '{"cmd":"cat a.txt"}', call_id: 'call_b' }),
    L(t(5), 'response_item', { type: 'function_call_output', id: 'fco1', call_id: 'call_b', output: 'synthetic' }),
    L(t(6), 'event_msg', { type: 'item_completed', item: { type: 'McpToolCall', id: 'mcp-1', server: 'drive', tool: 'list_recent', arguments: { limit: 1 }, status: 'completed', result: { content: [{ type: 'text', text: '[]' }] } } }),
    L(t(6), 'event_msg', { type: 'item_completed', item: { type: 'FileChange', id: 'fch-1', changes: { [`${cwd}/notes.md`]: { type: 'add', content: '# Notes\n' } }, status: 'completed', stdout: 'Success. Updated the following files:\nA notes.md\n', stderr: '' } }),
    L(t(7), 'response_item', { type: 'function_call', id: 'fc2', name: 'spawn_agent', namespace: 'collaboration', arguments: '{"task_name":"helper"}', call_id: 'call_c' }),
    L(t(7), 'response_item', { type: 'function_call_output', id: 'fco2', call_id: 'call_c', output: '{"task_name":"/root/helper"}' }),
    L(t(7), 'event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: 'call_c', kind: 'started', agent_thread_id: SUB_ID, agent_path: '/root/helper' } }),
    L(t(8), 'inter_agent_communication_metadata', { trigger_turn: false }),
    L(t(8), 'response_item', { type: 'agent_message', id: 'amsg1', author: '/root/helper', recipient: '/root', content: [{ type: 'input_text', text: 'Message Type: MESSAGE' }, { type: 'encrypted_content', encrypted_content: 'gAAAA' }] }),
    L(t(9), 'response_item', { type: 'message', id: 'a1', role: 'assistant', content: [{ type: 'output_text', text: 'There are two files: a.txt and b.txt.' }], phase: 'final_answer' }),
    L(t(9), 'event_msg', { type: 'item_completed', item: { type: 'AgentMessage', id: 'am1', content: [{ type: 'Text', text: 'There are two files: a.txt and b.txt.' }], phase: 'final_answer' } }),
    L(t(9), 'token_usage_record', { thread_id: DESKTOP_ID, usage: usage(1000, 50, 1050) }),
    L(t(9), 'event_msg', { type: 'token_count', info: { total_token_usage: usage(1000, 50, 1050), last_token_usage: usage(1000, 50, 1050), model_context_window: 258400 }, rate_limits: { limit_id: 'codex', primary: { used_percent: 74, window_minutes: 10080, resets_at: 1793890023 }, secondary: null, credits: { has_credits: false, unlimited: false, balance: '0' }, plan_type: 'prolite' } }),
    L(t(9), 'event_msg', { type: 'task_complete', turn_id: 'turn-1', duration_ms: 8000 }),
    L(t(20), 'compacted', { message: '', replacement_history: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'synthetic' }] }] }),
    L(t(20), 'event_msg', { type: 'item_completed', item: { type: 'ContextCompaction', id: 'cc1' } }),
    L(t(21), 'event_msg', { type: 'task_started', turn_id: 'turn-2' }),
    L(t(21), 'turn_context', { turn_id: 'turn-2', model: 'gpt-test-2', effort: 'low', approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' } }),
    L(t(22), 'response_item', { type: 'message', id: 'u2', role: 'user', content: [{ type: 'input_text', text: 'Stop' }], internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] } }),
    L(t(23), 'event_msg', { type: 'turn_aborted', turn_id: 'turn-2', reason: 'interrupted' }),
    L(t(30), 'event_msg', { type: 'task_started', turn_id: 'turn-3' }),
    L(t(31), 'event_msg', { type: 'token_count', info: { total_token_usage: usage(3000, 90, 3090), last_token_usage: usage(2000, 40, 2040), model_context_window: 258400 }, rate_limits: { limit_id: 'codex', primary: { used_percent: 75, window_minutes: 10080, resets_at: 1793890023 }, secondary: null, credits: null, plan_type: 'prolite' } }),
  ];
}

export function subagentRollout(cwd: string): string[] {
  const t = (s: number) => new Date(Date.UTC(2026, 10, 2, 9, 0, 7 + s)).toISOString();
  return [
    L(t(0), 'session_meta', { id: SUB_ID, session_id: DESKTOP_ID, forked_from_id: DESKTOP_ID, parent_thread_id: DESKTOP_ID, timestamp: t(0), cwd, originator: 'Codex Desktop', cli_version: '0.166.0-alpha.5.1', source: { subagent: { thread_spawn: { parent_thread_id: DESKTOP_ID, depth: 1, agent_path: '/root/helper', agent_nickname: 'Euler', agent_role: null } } }, thread_source: 'subagent', agent_nickname: 'Euler', agent_path: '/root/helper', model_provider: 'openai' }),
    L(t(1), 'turn_context', { turn_id: 'sturn-1', model: 'gpt-test-1', effort: 'medium', approval_policy: 'on-request', sandbox_policy: { type: 'read-only' } }),
    L(t(2), 'response_item', { type: 'message', id: 'sa1', role: 'assistant', content: [{ type: 'output_text', text: 'Helper done.' }] }),
    L(t(2), 'event_msg', { type: 'token_count', info: { total_token_usage: usage(500, 20, 520), last_token_usage: usage(500, 20, 520), model_context_window: 258400 }, rate_limits: null }),
  ];
}

export function cliRollout(cwd: string): string[] {
  const t = (s: number) => new Date(Date.UTC(2026, 10, 1, 12, 0, s)).toISOString();
  return [
    L(t(0), 'session_meta', { id: CLI_ID, timestamp: t(0), cwd, originator: 'codex_exec', cli_version: '0.150.0', source: 'exec', model_provider: 'openai' }),
    L(t(1), 'turn_context', { model: 'gpt-old', effort: 'medium', approval_policy: 'never', sandbox_policy: { type: 'read-only' } }),
    L(t(1), 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/x</cwd>\n</environment_context>' }] }),
    L(t(2), 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Show the date' }] }),
    L(t(3), 'response_item', { type: 'function_call', name: 'shell', arguments: '{"command":["bash","-lc","date"]}', call_id: 'call_x' }),
    L(t(4), 'response_item', { type: 'function_call_output', call_id: 'call_x', output: '{"output":"Mon Nov  2 12:00:00 UTC 2026\\n","metadata":{"exit_code":0}}' }),
    L(t(5), 'response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'It is Monday.' }] }),
    L(t(5), 'event_msg', { type: 'task_complete' }),
  ];
}

/** CODEX_HOME with the three synthetic threads (rollout mtimes set to `now` minus a few minutes) and a session index. */
export function writeCodexHome(home: string, cwd: string, nowMs = Date.now()) {
  // Keep fixture directories inside the inventory window as the test date advances.
  const dayDir = (ms: number) => join(home, 'sessions', ...new Date(ms).toISOString().slice(0, 10).split('-'));
  const day = dayDir(nowMs);
  const day1 = dayDir(nowMs - 86400e3);
  mkdirSync(day, { recursive: true });
  mkdirSync(day1, { recursive: true });
  const files = {
    desktop: join(day, `rollout-2026-11-02T10-00-00-${DESKTOP_ID}.jsonl`),
    sub: join(day, `rollout-2026-11-02T10-00-07-${SUB_ID}.jsonl`),
    cli: join(day1, `rollout-2026-11-01T13-00-00-${CLI_ID}.jsonl`),
  };
  writeFileSync(files.desktop, desktopRollout(cwd).join('\n') + '\n');
  writeFileSync(files.sub, subagentRollout(cwd).join('\n') + '\n');
  writeFileSync(files.cli, cliRollout(cwd).join('\n') + '\n');
  const sec = (ms: number) => ms / 1000;
  utimesSync(files.desktop, sec(nowMs - 60e3), sec(nowMs - 60e3));
  utimesSync(files.sub, sec(nowMs - 120e3), sec(nowMs - 120e3));
  utimesSync(files.cli, sec(nowMs - 3 * 3600e3), sec(nowMs - 3 * 3600e3));
  writeFileSync(join(home, 'session_index.jsonl'), [
    JSON.stringify({ id: DESKTOP_ID, thread_name: 'Old name', updated_at: '2026-11-02T08:00:00Z' }),
    JSON.stringify({ id: DESKTOP_ID, thread_name: 'Synthetic desktop thread', updated_at: '2026-11-02T09:00:00Z' }),
    JSON.stringify({ id: CLI_ID, thread_name: 'Date check', updated_at: '2026-11-01T12:00:00Z' }),
  ].join('\n') + '\n');
  return files;
}
