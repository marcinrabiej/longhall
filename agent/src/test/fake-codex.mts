// A fake `codex` binary for tests: `--version`, and `app-server` speaking the pinned subset of the app-server
// protocol over stdio. It writes synthetic rollouts under $CODEX_HOME/sessions like the real CLI. Prompts steer it:
// "APPROVAL" asks for a command approval, "HANG" keeps the turn running until turn/interrupt; FAKE_CODEX_ACTIVE_WRITER makes thread/resume fail like a
// thread whose writer lock another client holds. Every client decision
// is appended to $FAKE_CODEX_LOG. Synthetic content only.
import { appendFileSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('codex-cli 0.166.0-test\n'); process.exit(0); }
if (args[0] !== 'app-server') { process.stderr.write(`fake codex: unsupported ${args.join(' ')}\n`); process.exit(2); }

const HOME = process.env.CODEX_HOME!;
const LOG = process.env.FAKE_CODEX_LOG || join(HOME, 'fake.log');
const log = (x: any) => appendFileSync(LOG, JSON.stringify(x) + '\n');
const send = (m: any) => process.stdout.write(JSON.stringify(m) + '\n');
const notify = (method: string, params: any) => send({ jsonrpc: '2.0', method, params });
let reqSeq = 0;
const pendingServer = new Map<number, (r: any) => void>();
const unloading = new Map<string, NodeJS.Timeout>();
const threads = new Map<string, { path: string; cwd: string; model: string; turn: string | null; hang: boolean }>();
const ts = () => new Date().toISOString();
const line = (t: string, type: string, payload: any) => appendFileSync(threads.get(t)!.path, JSON.stringify({ timestamp: ts(), type, payload }) + '\n');
const limits = { limit_id: 'codex', primary: { used_percent: 42, window_minutes: 10080, resets_at: 1893456000 }, secondary: null, credits: { has_credits: false, unlimited: false, balance: '0' }, plan_type: 'plus' };

function finishTurn(t: string, text: string) {
  const th = threads.get(t)!;
  line(t, 'response_item', { type: 'message', id: `msg_${randomUUID()}`, role: 'assistant', content: [{ type: 'output_text', text }], phase: 'final_answer' });
  line(t, 'event_msg', { type: 'item_completed', thread_id: t, item: { type: 'AgentMessage', id: 'am', content: [{ type: 'Text', text }] } });
  line(t, 'event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 1200, cached_input_tokens: 400, cache_write_input_tokens: 0, output_tokens: 30, reasoning_output_tokens: 5, total_tokens: 1230 }, last_token_usage: { input_tokens: 1200, cached_input_tokens: 400, cache_write_input_tokens: 0, output_tokens: 30, reasoning_output_tokens: 5, total_tokens: 1230 }, model_context_window: 200000 }, rate_limits: limits });
  line(t, 'event_msg', { type: 'task_complete', turn_id: th.turn });
  notify('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent: 43, windowDurationMins: 10080, resetsAt: 1893456000 }, secondary: null, credits: null, planType: 'plus', rateLimitReachedType: null } });
  notify('turn/completed', { threadId: t, turn: { id: th.turn, status: 'completed', items: [] } });
  notify('thread/status/changed', { threadId: t, status: { type: 'idle' } });
  th.turn = null;
}

function handle(m: any) {
  if (m.id !== undefined && m.method === undefined) { const r = pendingServer.get(m.id); if (r) { pendingServer.delete(m.id); r(m.result ?? m.error); } return; }
  const reply = (result: any) => send({ jsonrpc: '2.0', id: m.id, result });
  const p = m.params || {};
  switch (m.method) {
    case 'initialize': return reply({ userAgent: 'fake', codexHome: HOME, platformFamily: 'unix', platformOs: 'test' });
    case 'initialized': return;
    case 'thread/start': {
      const id = randomUUID();
      const dir = join(HOME, 'sessions', '2026', '11', '02');
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `rollout-2026-11-02T10-00-00-${id}.jsonl`);
      writeFileSync(path, JSON.stringify({ timestamp: ts(), type: 'session_meta', payload: { id, session_id: id, cwd: p.cwd, originator: 'longhall', cli_version: '0.166.0-test', source: 'vscode', model_provider: 'openai', base_instructions: { text: 'synthetic' } } }) + '\n');
      threads.set(id, { path, cwd: p.cwd, model: p.model || 'fake-model', turn: null, hang: false });
      log({ method: 'thread/start', params: p });
      const thread = { id, sessionId: id, parentThreadId: null, preview: '', model: p.model, reasoningEffort: null, createdAt: 0, updatedAt: 0, status: { type: 'idle' }, path, cwd: p.cwd, cliVersion: '0.166.0-test', originator: 'longhall', name: null };
      reply({ thread, model: p.model || 'fake-model', cwd: p.cwd, approvalPolicy: p.approvalPolicy, sandbox: { type: 'readOnly' }, reasoningEffort: null });
      notify('thread/started', { thread });
      return;
    }
    case 'thread/resume': {
      // Rejoining during the eviction grace period keeps the resident thread alive.
      clearTimeout(unloading.get(p.threadId)); unloading.delete(p.threadId);
      log({ method: 'thread/resume', params: p });
      // another client (Codex Desktop) holds the thread's writer lock: "*" or a comma-separated list of thread ids
      const locked = (process.env.FAKE_CODEX_ACTIVE_WRITER || '').split(',');
      if (locked.includes('*') || locked.includes(p.threadId)) return send({ jsonrpc: '2.0', id: m.id, error: { code: -32600, message: `thread ${p.threadId} already has an active writer` } });
      const dir = join(HOME, 'sessions', '2026', '11', '02');
      const f = readdirSync(dir).find(n => n.endsWith(`-${p.threadId}.jsonl`));
      if (f) { const meta = JSON.parse(readFileSync(join(dir, f), 'utf8').split('\n')[0]).payload; threads.set(p.threadId, { path: join(dir, f), cwd: meta.cwd, model: 'fake-model', turn: null, hang: false }); }
    }
      return reply({ thread: { id: p.threadId, status: { type: 'idle' } }, model: 'fake-model', reasoningEffort: 'low' });
    case 'thread/inject_items': log({ method: m.method, params: p }); return reply({});
    case 'thread/name/set': log({ method: 'thread/name/set', params: p }); return reply({});
    case 'thread/loaded/list': return reply({ data: [...threads.keys()], nextCursor: null });
    case 'thread/unsubscribe': {
      log({ method: m.method, params: p });
      if (!threads.has(p.threadId)) return reply({ status: 'notLoaded' });
      if (unloading.has(p.threadId)) return reply({ status: 'notSubscribed' });
      unloading.set(p.threadId, setTimeout(() => {
        threads.delete(p.threadId);
        unloading.delete(p.threadId);
        notify('thread/closed', { threadId: p.threadId });
      }, 50));
      return reply({ status: 'unsubscribed' });
    }
    case 'turn/start': {
      const t = p.threadId;
      const th = threads.get(t);
      if (!th) return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'thread not loaded' } });
      const turn = randomUUID();
      th.turn = turn;
      const text = p.input?.[0]?.text || '';
      if (p.model) th.model = p.model;
      log({ method: 'turn/start', params: { threadId: t, input: p.input, text, texts: (p.input || []).map((x: any) => x.text), effort: p.effort ?? null, model: p.model ?? null, approvalPolicy: p.approvalPolicy ?? null, sandboxPolicy: p.sandboxPolicy ?? null } });
      reply({ turn: { id: turn, status: 'inProgress', items: [] } });
      line(t, 'event_msg', { type: 'task_started', turn_id: turn });
      line(t, 'turn_context', { turn_id: turn, model: th.model, effort: p.effort || 'medium', approval_policy: 'on-request', sandbox_policy: { type: 'read-only' } });
      line(t, 'response_item', { type: 'message', id: `msg_${randomUUID()}`, role: 'user', content: [{ type: 'input_text', text }], internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.text'] } });
      notify('turn/started', { threadId: t, turn: { id: turn, status: 'inProgress', items: [] } });
      notify('thread/status/changed', { threadId: t, status: { type: 'active', activeFlags: [] } });
      if (['ELICITATION', 'USER_INPUT'].includes(text)) {
        const rid = reqSeq++;
        pendingServer.set(rid, (r: any) => { log({ method: text + '-response', result: r }); finishTurn(t, 'Answered'); });
        send({ jsonrpc: '2.0', id: rid, method: text === 'ELICITATION' ? 'mcpServer/elicitation/request' : 'item/tool/requestUserInput', params: { threadId: t, turnId: turn, ...(text === 'ELICITATION' ? { serverName: 'drive', mode: 'form', message: 'Confirm the request', requestedSchema: { type: 'object', properties: { confirmed: { type: 'boolean' } }, required: ['confirmed'] } } : { itemId: 'question', isBlocking: true, questions: [{ id: 'choice', header: 'Choice', question: 'Proceed?', options: [{ label: 'Proceed', description: 'Continue' }, { label: 'Wait', description: 'Wait' }] }] }) } });
        return;
      }
      if (text.includes('HANG')) { th.hang = true; return; }
      if (text.includes('APPROVAL')) {
        const rid = reqSeq++;
        notify('thread/status/changed', { threadId: t, status: { type: 'active', activeFlags: ['waitingOnApproval'] } });
        pendingServer.set(rid, (r: any) => {
          log({ method: 'approval-response', result: r });
          notify('serverRequest/resolved', { threadId: t, requestId: rid });
          const declined = r?.decision !== 'accept' && r?.decision !== 'acceptForSession';
          line(t, 'response_item', { type: 'custom_tool_call', id: 'ctc1', call_id: 'call_1', name: 'exec', input: 'text(await tools.exec_command({cmd:"touch x"}))' });
          line(t, 'response_item', { type: 'custom_tool_call_output', id: 'ctco1', call_id: 'call_1', output: [{ type: 'input_text', text: declined ? 'rejected by user' : 'ok' }] });
          finishTurn(t, declined ? 'The command was declined.' : 'Done.');
        });
        send({ jsonrpc: '2.0', id: rid, method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: t, turnId: turn, itemId: 'exec-1', startedAtMs: Date.now(), reason: 'May I create x?', command: 'touch x', cwd: th.cwd } });
        return;
      }
      setTimeout(() => finishTurn(t, 'OK'), 50);
      return;
    }
    case 'turn/steer': {
      const th = threads.get(p.threadId);
      const text = p.input?.[0]?.text || '';
      log({ method: 'turn/steer', params: p });
      if (text === 'FINISH_BEFORE_STEER' && th?.turn) finishTurn(p.threadId, 'Finished before follow-up');
      if (!th?.turn || th.turn !== p.expectedTurnId) return send({ jsonrpc: '2.0', id: m.id, error: { code: -32600, message: 'no matching active turn' } });
      if (text === 'STEER_UNKNOWN') return send({ jsonrpc: '2.0', id: m.id, error: { code: -32008, message: 'delivery outcome unknown' } });
      line(p.threadId, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
      return reply({ turnId: th.turn });
    }
    case 'turn/interrupt': {
      const th = threads.get(p.threadId);
      log({ method: 'turn/interrupt', params: p });
      reply({});
      if (th?.turn) {
        line(p.threadId, 'event_msg', { type: 'turn_aborted', turn_id: th.turn, reason: 'interrupted' });
        notify('turn/completed', { threadId: p.threadId, turn: { id: th.turn, status: 'interrupted', items: [] } });
        notify('thread/status/changed', { threadId: p.threadId, status: { type: 'idle' } });
        th.turn = null;
      }
      return;
    }
    case 'account/rateLimits/read':
      return reply({ ordinaryUsageAllowed: true, rateLimits: { limitId: 'codex', limitName: null, primary: { usedPercent: 42, windowDurationMins: 10080, resetsAt: 1893456000 }, secondary: null, credits: { hasCredits: false, unlimited: false, balance: '0' }, planType: 'plus', rateLimitReachedType: null }, rateLimitsByLimitId: null, accountId: 'acct-test' });
    case 'model/list': return reply({ data: [{ id: 'fake-small', displayName: 'Fake Small', description: 'cheap', isDefault: false, hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }] }, { id: 'fake-big', displayName: 'Fake Big', description: 'big', isDefault: true, hidden: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }], nextCursor: null });
  }
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `fake: unknown method ${m.method}` } });
}

let buf = '';
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) handle(JSON.parse(l)); } });
const delayedExit = process.env.FAKE_CODEX_DELAY_EXIT === '1';
const exit = () => delayedExit ? setTimeout(() => process.exit(0), 1200) : process.exit(0);
process.stdin.on('end', exit);
if (delayedExit) process.on('SIGTERM', exit);
