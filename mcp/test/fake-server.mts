// Weekly reset and calibration examples use a synthetic November 2024 schedule.
// Fake longhall-server for tests: node:http on 127.0.0.1 (random port), checks the Bearer token, records requests,
// answers with canned data (API shapes of server 0.8.0). 403 for writes to unmanaged sessions and for everything not listed.
import { createServer, IncomingMessage, Server } from 'node:http';

export const TOKEN = 'lhs_test_token_123';
export const MANAGED = 'aaaaaaaa-1111-2222-3333-444444444444';
export const UNMANAGED = 'bbbbbbbb-1111-2222-3333-444444444444';
export const ADOPTED = 'cccccccc-1111-2222-3333-444444444444';
export const DIALOG = 'ffffffff-1111-2222-3333-444444444444';
const DLG = { kind: 'permission', id: 'abc123', question: 'Do you want to proceed?', text: 'Bash command\ndate >> x.log', options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }], footer: 'Esc to cancel' };
export const ENDED = 'dddddddd-1111-2222-3333-444444444444';

export interface Rec { method: string; path: string; query: Record<string, string>; body: any; auth: string | undefined; contentType: string | undefined; host: string | undefined }

const STATUS_LABEL: Record<string, string> = { new: 'New', in_progress: 'In progress', waiting: 'Waiting for you', review: 'To review', done: 'Done', cancelled: 'Cancelled' };

const node = (sessionId: string, extra: any) => ({
  sessionId, name: null, cwd: '/home/dev/acme-app', kind: 'interactive', state: 'idle', stateSource: 'hook', managed: false, adopted: false,
  tmux: { session: 'x', window: 0, pane: '%1' }, pid: 123, model: 'opus', effort: 'high', permissionMode: 'default', lastActivity: '2026-11-02T10:00:00.000Z',
  remoteControl: false, claudeVersion: '2.1.316', pending: 0, writable: true, role: null, orderId: null, ...extra,
});

export const TREE = {
  machines: [
    {
      name: 'hub', status: 'online', since: 1, lastError: null, info: {}, stale: false, sessionsAt: 1, permissions: [],
      dirs: [
        { path: '/home/dev/acme-app', name: 'acme-app', configured: true, sessions: [
          node(MANAGED, { name: 'Builder acme-app', managed: true, state: 'working', role: 'builder', orderId: '7', tmux: { session: 'longhall-builder', window: 0, pane: '%2' } }),
          node(UNMANAGED, { name: 'main-session', managed: false, state: 'idle', pending: 1, tmux: { session: 'main', window: 0, pane: '%3' } }),
          node(DIALOG, { name: 'test-dialog', managed: true, state: 'waiting', dialog: DLG, tmux: { session: 'longhall-test-dialog', window: 0, pane: '%4' } }),
          node(ENDED, { name: 'old', managed: true, state: 'ended', pid: null }),
        ] },
      ],
    },
    {
      name: 'laptop', status: 'offline', since: 1, lastError: 'no tunnel', info: {}, stale: true, sessionsAt: null, permissions: [],
      dirs: [{ path: '/Users/dev/webshop', name: 'webshop', configured: true, sessions: [node(ADOPTED, { name: 'adopted', managed: true, adopted: true, state: 'unknown' })] }],
    },
  ],
  at: '2026-11-02T10:00:00.000Z',
};

const RAW: Record<string, any> = {
  [MANAGED]: { sessionId: MANAGED, name: 'Builder acme-app', managed: true, state: 'working', recipe: { cwd: '/home/dev/acme-app', name: 'Builder acme-app', role: 'builder' }, tmux: { session: 'longhall-builder' } },
  [UNMANAGED]: { sessionId: UNMANAGED, name: 'main-session', managed: false, state: 'idle', recipe: null, tmux: { session: 'main' } },
  [ADOPTED]: { sessionId: ADOPTED, name: 'adopted', managed: true, state: 'idle', recipe: { cwd: '/x', name: 'adopted', adopted: true }, tmux: { session: 'main2' } },
  [DIALOG]: { sessionId: DIALOG, name: 'test-dialog', managed: true, state: 'waiting', recipe: { cwd: '/x', name: 'test-dialog' }, tmux: { session: 'longhall-test-dialog' }, dialog: DLG },
};

export const HISTORY = {
  totalLines: 120, nextLine: 120,
  entries: [
    { line: 101, type: 'user', isSidechain: false, blocks: [{ kind: 'text', text: 'Review the PR' }] },
    { line: 102, type: 'assistant', isSidechain: false, blocks: [{ kind: 'thinking', text: 'SECRET THINKING' }] },
    { line: 103, type: 'assistant', isSidechain: false, blocks: [{ kind: 'text', text: 'Checking.' }, { kind: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git diff main', description: 'diff' } }] },
    { line: 104, type: 'user', isSidechain: false, blocks: [{ kind: 'tool_result', toolUseId: 't1', content: 'x'.repeat(1000), isError: false }] },
    { line: 105, type: 'assistant', isSidechain: false, blocks: [{ kind: 'text', text: '## Report\nAll good.' }] },
  ],
};

const order = (id: number, status = 'new', extra: any = {}) => ({
  id, title: `Test order ${id}`, brief: 'Test brief', role: 'builder', machine: 'hub', cwd: '/home/dev/acme-app',
  model: null, effort: null, permissionMode: null, worktreeMode: null, status, statusLabel: STATUS_LABEL[status] || status, sessionId: status === 'new' ? null : MANAGED,
  sessionCwd: null, worktree: null, result: null, resultAt: null, links: [], taskUrl: null, createdBy: 'dispatcher', actor: 'service:dispatcher',
  test: false, usage: null, lastState: null, error: null, createdAt: '2026-11-02T09:00:00.000Z', updatedAt: '2026-11-02T09:00:00.000Z', startedAt: null, closedAt: null, ...extra,
});

/** Large weekly report (like buildUsageReport): the MCP must return a summary, not the whole thing. */
export function bigUsageReport(days: number) {
  const acc = (lu: number) => ({ msgs: 10, in: 1, cw5: 1, cw1h: 1, cr: 1, out: 1, think: 0, lu, luIn: 1, luCw: 1, luCr: 1, luOut: 1, usd: lu / 100, usdUnknownMsgs: 0, pctLu: lu / 1000, pctUsd: lu / 2000, pctLuPrior: 0, pctUsdPrior: 0 });
  return {
    generatedAt: '2024-11-04T10:00:00.000Z', sinceMs: 0, untilMs: 1, days, machines: ['hub', 'laptop'], errors: {},
    currentWeek: { weekStart: '2024-11-02T10:00:00.000Z', resetsAt: '2024-11-09T10:00:00.000Z', lu: 21000.4, usd: 210, msgs: 30, pctLuEst: 10.52, pctUsdEst: 9, statusline: { pct: 10, at: '2024-11-04T09:00:00.000Z', machine: 'laptop' }, partial: false },
    total: acc(54321.4),
    byDay: Array.from({ length: days }, (_, i) => ({ day: `2024-10-${10 + i}`, ...acc(100 * i) })),
    byMachine: [{ machine: 'hub', sessions: 30, ...acc(40000) }, { machine: 'laptop', sessions: 12, ...acc(14321) }],
    byProject: Array.from({ length: 30 }, (_, i) => ({ machine: 'laptop', project: `p${i}`, sessions: 1, ...acc(i) })),
    byKind: [], byModel: [],
    topSessions: Array.from({ length: 40 }, (_, i) => ({ machine: 'hub', sessionId: `sess-${i}`, project: 'acme-app', label: `Session ${i}`, kind: 'interactive', routine: null, subLu: 0, first: '', last: '', modelsLu: { opus: 1 }, ...acc(5000 - i) })),
    routines: [{ name: 'nightly-check', runs: 5, ...acc(1200) }],
    unmatchedHeadless: [], suspects: { idle1h: [], idle5m: [], bigWrites: Array.from({ length: 200 }, (_, i) => ({ i, pad: 'y'.repeat(200) })) }, unknownModels: [],
    calibration: { inUse: { luPerPercent: 1000, usdPerPercent: 2, source: 'measured', label: 'synthetic weekly limit 2 Nov', at: null }, prior: {}, points: [], latest: null, markdown: 'z'.repeat(5000) },
  };
}

export interface Fake { url: string; requests: Rec[]; close(): Promise<void>; reset(): void }

export async function startFake(): Promise<Fake> {
  const requests: Rec[] = [];
  const srv: Server = createServer(async (req: IncomingMessage, res) => {
    const u = new URL(req.url || '/', 'http://x');
    let raw = '';
    for await (const c of req) raw += c;
    let body: any = undefined;
    if (raw) { try { body = JSON.parse(raw); } catch { body = raw; } }
    const rec: Rec = { method: req.method!, path: u.pathname, query: Object.fromEntries(u.searchParams), body, auth: req.headers.authorization, contentType: req.headers['content-type'], host: req.headers.host };
    requests.push(rec);
    const send = (st: number, b: any) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    const err = (st: number, code: string, message: string, data?: any) => send(st, { error: { code, message, data } });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return err(401, 'UNAUTHORIZED', 'log in with a link from the server (node server.mjs login-link)');
    if (raw && !String(req.headers['content-type'] || '').includes('application/json')) return err(415, 'JSON_ONLY', 'Content-Type: application/json required');
    const M = req.method, p = u.pathname;
    let m: RegExpExecArray | null;
    if (M === 'GET' && p === '/api/tree') return send(200, TREE);
    if (M === 'GET' && p === '/api/limits/all') return send(200, { at: '2024-11-05T10:00:00.000Z', providers: [{ provider: 'anthropic', label: 'Anthropic', limits: [{ limitId: 'anthropic:week:fable', label: 'Current week (Fable)', group: null, usedPct: 5, resetsAt: '2024-11-09T10:00:00.000Z', state: 'ok', fresh: { at: '2024-11-05T09:58:00.000Z', source: { kind: 'probe', machine: 'hub' } }, stale: false }], probe: { machine: 'hub', status: 'ok', error: null, lastRunAt: '2024-11-05T09:58:00.000Z' } }, { provider: 'google', label: 'Google', limits: [{ limitId: 'google:gemini-4-argon:week', label: 'Gemini 4 Argon Weekly Limit', group: 'GEMINI 4 ARGON', usedPct: 0, resetsAt: null, state: 'ok', fresh: { at: '2024-11-05T09:00:00.000Z', source: { kind: 'probe', machine: 'hub' } }, stale: true }], probe: { machine: 'hub', status: 'error', error: 'parse failed', lastRunAt: '2024-11-05T09:50:00.000Z' } }], probing: [] });
    if (M === 'GET' && p === '/api/codex/limits') return send(200, { meters: [{ key: 'k', label: 'Codex weekly limit (prolite)', planType: 'prolite', primary: { usedPercent: 93, windowMinutes: 10080, resetsAt: '2026-11-07T10:00:00.000Z' }, source: 'live', asOf: '2026-11-02T10:00:00.000Z', stale: false, machines: ['hub'] }], machines: [], unsupported: [], at: '2026-11-02T10:00:00.000Z' });
    if (M === 'GET' && p === '/api/codex/usage') return send(200, { days: 7, machines: [], threads: [{ machine: 'hub', sessionId: 'eeee0000-0000-7000-8000-000000000001', name: 'codex thread', tokens: { total: 1234 }, requests: 2 }] });
    if (M === 'GET' && p === '/api/roles') return send(200, { machines: {
      hub: { rolesDir: '/home/dev/.local/share/longhall/roles', roleMode: 'append', roles: [{ name: 'builder', displayName: 'Builder', description: 'Builds', model: 'opus', effort: 'high', version: '1', path: '/x', hasRolePrompt: true, hasAgent: false, skills: ['tdd'], hasHooks: false, worktree: true, reportMarker: '## Report', defaultPermissionMode: null },
        { name: 'support', displayName: null, description: 'Support', model: 'opus', effort: 'high', version: null, path: '/s', hasRolePrompt: true, hasAgent: false, skills: ['helpdesk'], hasHooks: false, worktree: false, reportMarker: '## Report', defaultPermissionMode: 'auto', source: 'armory', armory: 'personal', extends: 'assistant', chain: ['armory:assistant', 'armory:support'], permissions: { allow: ['Bash(python3 tools/hd_api.py get:*)'], deny: [] } },
        { name: 'loose', displayName: null, description: null, model: null, effort: null, version: null, path: '/l', hasRolePrompt: false, hasAgent: false, skills: [], hasHooks: false, worktree: false, reportMarker: '## Report', defaultPermissionMode: null, source: 'armory', error: 'role loose: permissionMode: one of default, manual, acceptEdits, plan, auto' }] },
      laptop: { error: 'offline', roles: [] },
    } });
    if (M === 'GET' && p === '/api/permissions') return send(200, { requests: [{ machine: 'hub', id: 'perm-1', sessionId: UNMANAGED, event: 'PermissionRequest', toolName: 'Bash', toolInput: { command: 'rm -rf build' }, suggestions: [], createdAt: '2026-11-02T10:00:00.000Z', expiresAt: '2026-11-02T10:09:00.000Z' }] });
    if (M === 'GET' && p === '/api/usage') return send(200, bigUsageReport(Number(u.searchParams.get('days') || 7)));
    if (M === 'GET' && p === '/api/orders') return send(200, { orders: [order(7, 'in_progress'), order(8, 'new'), order(9, 'review')] });
    if (M === 'POST' && p === '/api/orders') {
      const o = order(10, body?.start ? 'in_progress' : 'new', { title: body?.title, machine: body?.machine, taskUrl: body?.taskUrl ?? null });
      return send(200, body?.start ? { order: o, session: { sessionId: MANAGED, started: true, promptSent: true } } : { order: o });
    }
    if ((m = /^\/api\/orders\/(\d+)$/.exec(p)) && M === 'GET') {
      if (m[1] === '404') return err(404, 'NOT_FOUND', 'no order #404');
      return send(200, { ...order(Number(m[1]), 'review', { result: '## Report\nDone.', usage: { lu: 1234.5, pctWeekLu: 1.23 }, taskUrl: 'https://tracker.example/tasks/1' }),
        events: [{ id: 1, at: '2026-11-02T09:00:00.000Z', type: 'created', from: null, to: 'new', actor: 'service:dispatcher', data: { createdBy: 'dispatcher' } },
          { id: 2, at: '2026-11-02T09:30:00.000Z', type: 'auto', from: 'in_progress', to: 'review', actor: 'longhall', data: { reason: 'final report' } }],
        session: { state: 'idle', pending: 0, managed: true, name: 'Order 7' } });
    }
    if ((m = /^\/api\/orders\/(\d+)\/usage$/.exec(p)) && M === 'GET') return send(200, { orderId: Number(m[1]), sessionId: MANAGED, usage: { lu: 1234.5, usd: 3.2, pctWeekLu: 1.23 } });
    if ((m = /^\/api\/orders\/(\d+)\/(start|restart|update|move|cancel|close)$/.exec(p)) && M === 'POST') {
      const id = Number(m[1]);
      const st = { start: 'in_progress', restart: 'in_progress', update: 'new', move: body?.status, cancel: 'cancelled', close: 'done' }[m[2]]!;
      const out: any = { order: order(id, st) };
      if (m[2] === 'start' || m[2] === 'restart') out.session = { sessionId: MANAGED, started: true, promptSent: true };
      if (m[2] === 'cancel' || m[2] === 'close') out.kill = body?.killSession === false ? null : { ok: true };
      return send(200, out);
    }
    const ROUTINE = { id: 3, name: 'test-list', enabled: true, cron: '* * * * *', schedule: 'every minute', nextRunAt: '2026-11-02T10:01:00.000Z', lastRunAt: '2026-11-02T10:00:01.000Z', lastResult: 'started', lastOrderId: 21, template: { title: 'List', brief: 'b', machine: 'hub', cwd: '/home/dev/longhall-test', role: null, model: 'haiku' }, maxConcurrent: 1, skipIfRunning: true, limitThresholdPct: 85, maxRuntimeMin: 10, runs7d: { started: 2 }, usage7d: { pctWeek: 0.01 } };
    if (M === 'GET' && p === '/api/routines') return send(200, { routines: [ROUTINE], limit: { pct: 9, source: 'statusline' } });
    // 0.15.0 session routine
    if ((m = /^\/api\/routines\/([^/]+)$/.exec(p)) && M === 'GET' && (m[1] === '7' || m[1] === 'support-round')) return send(200, { routine: { id: 7, name: 'support-round', kind: 'session', enabled: true, cron: '*/30 * * * *', tz: 'Europe/Warsaw', schedule: 'every 30 min', nextRunAt: '2026-11-04T08:00:00.000Z', lastRunAt: '2026-11-04T07:30:00.000Z', lastResult: 'ok', lastOkAt: '2026-11-04T07:34:00.000Z', template: null, session: { machine: 'hub', cwd: '/home/dev/acme', model: 'sonnet', effort: 'low', permissionMode: 'default', skipPermissions: true, allowedTools: ['Read'], disallowedTools: ['Bash(rm:*)'], prompt: { armory: 'personal', path: 'routines/support-round.md' }, env: { EXAMPLEAPP_SCHEDULER_HOST: '[hidden]' }, pre: '[hidden]', post: '[hidden]', postAlways: false, stepTimeoutMin: 15 }, prompt: { armory: 'personal', path: 'routines/support-round.md', sha: 'abcdef1234567', readAt: null, bytes: 10 }, maxAgeHours: 2, maxConcurrent: 1, skipIfRunning: true, limitThresholdPct: 85, maxRuntimeMin: 20, runs7d: { ok: 1 }, usage7d: { pctWeek: 0.2 }, runs: [{ id: 9, at: '2026-11-04T07:30:00.000Z', trigger: 'cron', result: 'ok', machine: 'hub', sessionId: 'cccc-1', promptSha: 'abcdef1234567', promptSource: 'file', usage: { lu: 1000, pctWeekLu: 0.2, model: 'claude-sonnet-5' }, summary: 'Answered 3 tickets.', steps: { pre: { startedAt: '2026-11-04T07:30:00.000Z', endedAt: '2026-11-04T07:30:01.000Z', exitCode: 0, ms: 20, output: 'DUE\n' }, post: { startedAt: '2026-11-04T07:34:00.000Z', endedAt: '2026-11-04T07:34:02.000Z', exitCode: 2, ms: 1500, output: 'brevo: 401 unauthorized\n' } } }] } });
    if ((m = /^\/api\/routines\/([^/]+)$/.exec(p)) && M === 'GET') return m[1] === '3' || m[1] === 'test-list' ? send(200, { routine: { ...ROUTINE, runs: [{ id: 1, result: 'started', resultLabel: 'started', orderId: 21, outcome: 'review' }], orders: [{ id: 21, status: 'review' }] } }) : err(404, 'NOT_FOUND', `no routine ${m[1]}`);
    // 0.16.26: create / update / delete / preview by the dispatcher (the real server enforces the rules)
    if (M === 'POST' && p === '/api/routines') {
      if (body?.name === 'off-routine') return err(403, 'FORBIDDEN', 'Managing routines is available to the dispatcher only after the user turns it on in the panel (Board, "Dispatcher: manage routines"); it is off now.');
      const sess = body.session ? { ...body.session, env: Object.fromEntries(Object.keys(body.session.env || {}).map(k => [k, '[hidden]'])), prompt: { path: `routines/${body.name}.md`, ...body.session.prompt } } : null;
      const approval = sess && (sess.pre || sess.post || sess.allowedTools?.length || Object.keys(sess.env).length) ? { pending: true, changedAt: '2026-11-12T10:00:00.000Z', changedBy: 'service:disp', fields: ['pre step', 'allowed tools', 'environment'].filter(f => f !== 'pre step' || sess.pre) } : null;
      const r = { id: 12, name: body.name, kind: sess ? 'session' : 'order', enabled: body.enabled !== false, cron: body.cron, tz: 'Europe/Warsaw', schedule: 'at minute 0 past every hour from 10 through 14 on Monday through Friday', nextRunAt: '2026-11-13T09:00:00.000Z', session: sess, template: body.template || null, approval, createdBy: 'service:disp', maxConcurrent: 1, skipIfRunning: true, limitThresholdPct: 85, maxRuntimeMin: body.maxRuntimeMin ?? 60, prompt: sess ? { armory: sess.prompt.armory, path: sess.prompt.path, sha: null } : null };
      if (body.dryRun) return send(200, { preview: true, routine: r, diff: { name: { was: null, now: body.name } }, schedule: { schedule: r.schedule, next: ['2026-11-13T09:00:00.000Z', '2026-11-13T10:00:00.000Z'] }, approvalNeeded: approval?.fields || [], needsConfirm: false });
      return send(200, { routine: r, ...(body.promptContent ? { prompt: { ok: true, armory: sess.prompt.armory, path: sess.prompt.path, commit: 'abc1234def' } } : {}) });
    }
    if ((m = /^\/api\/routines\/([^/]+)\/(update|delete)$/.exec(p)) && M === 'POST') {
      if ((m[1] === '7' || m[1] === 'support-round') && m[2] === 'update' && !body.dryRun) return err(403, 'FORBIDDEN', 'routine support-round skips permissions - only the user changes it, in the panel');
      if ((m[1] === '3' || m[1] === 'test-list') && body.confirm !== true && !body.dryRun) return err(409, 'NEEDS_CONFIRM', m[2] === 'delete' ? 'deleting routine test-list (and its run history) needs the user\'s explicit agreement - then repeat with confirm=true' : 'routine test-list was created by the user: change it only after the user explicitly agreed to this change, then repeat the call with confirm=true');
      if (m[2] === 'delete') return send(200, { ok: true, id: 3, name: 'test-list', runningOrders: 0 });
      if (body.dryRun) return send(200, { preview: true, routine: { ...ROUTINE, cron: body.cron || ROUTINE.cron }, diff: body.cron ? { cron: { was: ROUTINE.cron, now: body.cron } } : {}, schedule: { schedule: 'every minute', next: [] }, approvalNeeded: [], needsConfirm: body.confirm !== true });
      return send(200, { routine: { ...ROUTINE, cron: body.cron || ROUTINE.cron } });
    }
    if ((m = /^\/api\/routines\/([^/]+)\/(run|enable|disable)$/.exec(p)) && M === 'POST') {
      if (m[2] === 'run') return send(200, { run: { runId: 5, result: 'skipped_limit', reason: 'weekly limit 90% >= threshold 85%', orderId: null }, routine: ROUTINE });
      return send(200, { routine: { ...ROUTINE, enabled: m[2] === 'enable', nextRunAt: m[2] === 'enable' ? ROUTINE.nextRunAt : null } });
    }
    // armory (0.10.0)
    const INV = { node: 'hub', home: '/home/dev', claudeMd: { path: '/home/dev/.claude/CLAUDE.md', exists: true, managed: null, imports: [{ ref: '~/.claude/shared.md', path: '/home/dev/.claude/shared.md', exists: true, symlink: null }], effective: '# Rules\nshared' }, codexAgentsMd: { path: '/home/dev/.codex/AGENTS.md', exists: false },
      skills: [{ name: 'alpha', scope: 'global', hash: 'abcdef1234567', description: 'Alpha' }, { name: 'pdf', scope: 'claude.ai', hash: null }], claudeAi: { note: 'synced' }, mcp: [{ name: 'tracker', scope: 'user', envKeys: ['TRACKER_KEY'] }],
      settings: [{ scope: 'user', project: null, path: '/home/dev/.claude/settings.json', exists: true, data: { model: 'opus', env: { X: '[redacted]' } } }], permissions: [{ rule: 'Bash(ls)', kind: 'allow', scope: 'user', project: null }], managed: { enrolled: false } };
    if (M === 'GET' && p === '/api/inventory') return send(200, { nodes: u.searchParams.get('node') ? { [u.searchParams.get('node')!]: INV } : { hub: INV, laptop: { node: 'laptop', error: 'laptop: agent 0.9.0 does not support the armory', code: 'UNSUPPORTED' } } });
    if (M === 'GET' && p === '/api/inventory/diff') return send(200, { nodes: ['hub', 'laptop'], unavailable: [], rows: [{ category: 'skill', name: 'alpha', values: { hub: 'abc', laptop: null }, status: 'missing' }, { category: 'skill', name: 'same', values: { hub: 'x', laptop: 'x' }, status: 'same' }] });
    if (M === 'GET' && p === '/api/armory') return send(200, { armories: [{ name: 'me', kind: 'personal', node: 'laptop', path: '~/dev/armory', autoCommit: false, counts: { skills: 3 } }], nodes: [{ name: 'hub', available: true, enrolled: false }, { name: 'laptop', available: true, enrolled: true }] });
    if (M === 'GET' && p === '/api/armory/mcp') return send(200, { canon: [{ name: 'tracker', armory: 'me', server: { command: 'npx', env: { TRACKER_TOKEN: '${secret:TRACKER_TOKEN}' } }, meta: null, nodes: ['laptop'], errors: [] }], nodes: [{ node: 'laptop', available: true, adoptable: [{ name: 'drive', tools: ['codex'] }], tools: { codex: { enrolled: true, config: { path: '~/.codex/config.toml' }, servers: [{ name: 'tracker', inCanon: true, managed: true }, { name: 'drive', inCanon: false }], changes: [{ item: 'mcp:codex:tracker', action: 'skip', mcp: { takeOver: true } }] } } }, { node: 'hub', available: false, reason: 'agent older than 0.12.0', tools: {} }] });
    // 0.23.0: the library with its source of skills and roles
    if (M === 'GET' && p === '/api/armory/library/pending') return send(200, { at: '2026-11-23T10:00:00.000Z', count: 3, hash: 'p1', items: [], keys: [{ key: 'skill:me/notes', count: 2, nodes: ['laptop'], actions: ['update'] }],
      nodes: [{ node: 'laptop', state: 'ok', count: 3, reason: null, notes: [] }, { node: 'server', state: 'offline', count: 0, reason: 'server is offline', notes: [] }], branches: [{ name: 'release-notes' }], notes: ['server is offline'], source: 'bindings', blocked: null });
    if (M === 'GET' && p === '/api/armory/library') return send(200, {
      sections: [{ id: 'me', title: 'Private', kind: 'private', errors: [], skills: [{ name: 'notes', description: 'Notes', hash: 'h1', bindings: ['b_00000001'] }], roles: [{ name: 'ops', description: null, skills: [], bindings: ['b_00000002'], errors: [], skillRefs: [
        { ref: 'private/notes', name: 'notes', kind: 'library', section: 'me', exists: true, hash: 'h1', status: 'loaded-once', alreadyOn: ['laptop'], conflictOn: [], machines: [{ node: 'laptop', role: true, global: 'same', tools: { claude: 'same', codex: null, antigravity: null } }] },
        { ref: 'repo:example.com/acme/app/app-guide', name: 'app-guide', kind: 'repo', project: 'example.com/acme/app', exists: null, hash: null, status: 'in-project', alreadyOn: [], conflictOn: [], machines: [] }] }],
        // 0.27.0: agents (custom subagents)
        agents: [{ name: 'reviewer', description: 'Reviews code', hash: 'a1', files: 1, source: null, bindings: ['b_00000005'], copies: [], errors: [] }, { name: 'broken', description: null, hash: 'a2', files: 1, source: null, bindings: [], copies: [], errors: ['agents/broken/AGENT.md needs a frontmatter block (--- name, description ---)'] }] }],
      bindings: [{ id: 'b_00000001', item: { section: 'me', kind: 'skill', name: 'notes' }, target: { type: 'all' }, machines: ['laptop'], tools: ['claude'] }, { id: 'b_00000002', item: { section: 'me', kind: 'role', name: 'ops' }, target: { type: 'all' }, machines: ['laptop'], tools: ['claude', 'codex', 'antigravity'] }],
      source: 'bindings', sourceReason: null, sourceNote: null, deployBlocked: null,
      bindingsFile: { armory: 'me', path: 'bindings.json', present: true, valid: true, errors: [], notes: [], records: [] },
      projectPlaces: [{ binding: 'b_00000003', project: 'example.com/acme/app', projectName: 'app', mode: 'link', section: 'me', kind: 'skill', name: 'notes', tools: ['claude'], node: 'laptop', state: 'linked', reason: null, places: [{ key: 'project:example.com/acme/app|.claude/skills/notes|main', dir: '.claude/skills', worktree: 'main', path: '~/dev/app/.claude/skills/notes', state: 'none', reason: 'linked and up to date' }] },
        { binding: 'b_00000004', project: 'example.com/acme/app', projectName: 'app', mode: 'repo', section: 'me', kind: 'skill', name: 'release-notes', tools: ['claude'], node: 'laptop', state: 'branch ready', reason: 'branch longhall/library-20261123-abc123 is ready to merge (~/dev/app/.longhall-worktrees/library-20261123-abc123)', places: [],
          repo: { path: '~/dev/app', base: 'origin/main', baseCommit: 'b0', libraryHash: 'h2', defaultHash: 'h1', worktreeHash: 'h1', marker: { section: 'me', name: 'release-notes', hash: 'h1' }, worktreeMarker: null, branch: { branch: 'longhall/library-20261123-abc123', worktree: '~/dev/app/.longhall-worktrees/library-20261123-abc123', commit: 'c1', merged: false }, branches: [], notes: [] } },
        { binding: 'b_00000006', project: 'example.com/acme/app', projectName: 'app', mode: 'link', section: 'me', kind: 'agent', name: 'reviewer', tools: ['claude', 'codex'], node: 'laptop', state: 'pending', reason: 'waiting for deploy', places: [] },
        { binding: 'b_00000007', project: 'example.com/acme/app', projectName: 'app', mode: 'repo', section: 'me', kind: 'agent', name: 'reviewer', tools: ['claude'], node: 'laptop', state: 'not in repo', reason: 'no .library.json entry in origin/main yet: prepare a branch to put the skill into the repository', places: [], repo: { path: '~/dev/app', base: 'origin/main', branch: null } }],
      builtin: { roles: [{ name: 'builder', layer: null, same: true }, { name: 'jarl', layer: { section: 'me', role: 'jarl', replacePrompt: false, settingsHash: 's1', skills: [] }, same: false }], notes: [] },
      check: { ok: true, places: 2, count: 0, differences: [], source: 'bindings', stored: { ok: true, places: 2, count: 0, differences: [] }, mappings: { ok: true, places: 2, count: 0, differences: [] }, delivery: { ok: true, places: 4, count: 0, differences: [] } },
    });
    if (M === 'GET' && p === '/api/armory/drift') return send(200, { nodes: [{ node: 'hub', enrolled: false, drift: [] }, { node: 'laptop', enrolled: true, drift: [{ item: 'claudeMd', path: '~/.claude/CLAUDE.md', state: 'modified', diff: '+x' }] }] });
    if ((m = /^\/api\/armory\/armories\/([^/]+)\/file$/.exec(p))) {
      if (M === 'GET') return send(200, { path: u.searchParams.get('path'), encoding: 'utf8', content: '# Common\n', size: 9 });
      return send(200, { ok: true, path: body?.path, commit: null });
    }
    if ((m = /^\/api\/armory\/nodes\/([^/]+)\/preview$/.exec(p)) && M === 'GET') return send(200, { node: m[1], enrolled: false, armories: ['me'], notes: [], errors: [], changes: [{ item: 'claudeMd', action: 'update', path: '~/.claude/CLAUDE.md', stats: { added: 2, removed: 1 }, diff: '--- a\n+++ b\n' }, { item: 'skill:alpha', action: 'none', path: '~/.claude/skills/alpha' }] });
    // proposals (0.16.0)
    if (M === 'POST' && p === '/api/armory/proposals') return send(200, { ok: true, id: 7, status: 'open', files: (body?.files || []).map((f: any) => ({ path: f.path, action: f.remove ? 'remove' : 'change' })) });
    if (M === 'GET' && p === '/api/armory/proposals') return send(200, { proposals: [{ id: 7, status: 'open', title: 'T', armory: 'me', source: 'test-session (laptop)', at: '2026-11-05T10:00:00.000Z', files: [{ path: 'rules/common.md', action: 'change', size: 3 }] }] });
    if (M === 'GET' && p === '/api/armory/proposals/7') return send(200, { id: 7, status: 'accepted', decidedBy: 'web:x', note: null, title: 'T', files: [{ path: 'rules/common.md', action: 'change', conflict: false, diff: '+x' }] });
    if (M === 'POST' && p === '/api/armory/deploy') return send(200, { results: (body?.nodes || []).map((n: string) => ({ node: n, ok: n !== 'hub', error: n === 'hub' ? 'hub is not enrolled in the armory - nothing was written' : undefined, applied: 1, changes: [{ item: 'claudeMd', action: 'update' }] })) });
    if ((m = /^\/api\/machines\/([^/]+)\/sessions$/.exec(p)) && M === 'POST') {
      return send(200, { sessionId: 'eeeeeeee-0000-0000-0000-000000000000', tmux: { session: 'longhall-x' }, started: true, promptSent: !!body?.prompt, cwd: body?.recipe?.cwd });
    }
    if ((m = /^\/api\/machines\/([^/]+)\/sessions\/([^/]+)(?:\/(history|usage|send|set|restart|kill))?$/.exec(p))) {
      const machine = decodeURIComponent(m[1]), sid = decodeURIComponent(m[2]), sub = m[3];
      if (machine !== 'hub' && machine !== 'laptop') return err(404, 'NO_MACHINE', `unknown machine ${machine}`);
      const s = RAW[sid];
      if (!s) return err(404, 'NOT_FOUND', `no session ${sid}`);
      if (M === 'GET' && !sub) return send(200, s);
      if (M === 'GET' && sub === 'history') return send(200, HISTORY);
      if (M === 'GET' && sub === 'usage') return send(200, { machine, sessionId: sid, week: { since: '2024-11-02T10:00:00.000Z', lu: 800.2, pctWeekLu: 0.8, messages: 9 }, lu: 2500.4, usd: 4.5, pctWeekLu: 2.5, pctWeekUsd: 2.25, messages: 40, tokens: { msgs: 40 }, main: { models: [{ model: 'opus', lu: 2400, usd: 4.4 }] }, subagents: { lu: 100.4 }, calibration: { label: 'priors' } });
      if (M === 'POST' && ['send', 'set', 'restart'].includes(sub!)) {
        // like longhall-server: a service token does not write to the user's sessions, not even with confirm
        if (!s.managed || s.recipe?.adopted) return err(403, 'FORBIDDEN', `A service token does not write to session "${s.name}" - it is the user's session (tmux ${s.tmux.session}), not created by Longhall.`, { sessionId: sid, name: s.name, managed: !!s.managed });
        // 0.16.3 hub: queue: true -> queued on the hub instead of DIALOG_OPEN (an older hub ignores queue)
        if (sub === 'send' && s.dialog && body?.queue && !(globalThis as any).__oldHub) return send(200, { ok: true, queued: true, inboxId: 7, position: 1, sessionId: sid, reason: 'the session has an open dialog', dialog: { kind: s.dialog.kind ?? null, question: s.dialog.question ?? null } });
        if (sub === 'send' && s.dialog) return err(409, 'DIALOG_OPEN', `A permission dialog is open in the session's terminal: "${s.dialog.question}" (1. Yes | 2. No). The message was not sent.`, { sessionId: sid, dialog: s.dialog });
        if (sub === 'set') return send(200, { ok: true, applied: body });
        if (sub === 'restart') return send(200, { ok: true, started: true });
        return send(200, { ok: true });
      }
      if (M === 'POST' && sub === 'kill') return send(200, { ok: true, worktree: null });
    }
    return err(403, 'FORBIDDEN', `service token "dispatcher" has no scope for this operation (admin only, in the panel) (${M} ${p})`);
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as any).port;
  return {
    url: `http://127.0.0.1:${port}`, requests,
    reset() { requests.length = 0; },
    close: () => new Promise<void>(r => { srv.close(() => r()); srv.closeAllConnections?.(); }),
  };
}
