// 0.25.0 phone UI helpers (web/src/mobile/present.ts): rows, sections, chips, waiting groups, tool rows, paging.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendHint, sentLabel, waitingInbox, OFFLINE_AFTER_MS, offlineNow, workingLabel, chipOf, clip, delayLabel, groupSummary, historyQuery, linkHost, mergeHistory, questionAnswer, relTime, rowOf, sectionsOf, sendBlock, toolDetail, toolLine, transcriptNodes, waitCount, waitGroups, requestKind } from '../src/mobile/present.ts';

const NOW = Date.parse('2026-12-02T12:00:00Z');
const at = (min: number) => new Date(NOW - min * 60e3).toISOString();
const sess = (o: any) => ({ sessionId: o.id, name: o.name ?? null, cwd: o.cwd ?? '/home/dev/proj', state: o.state ?? 'idle', pending: o.pending ?? 0, managed: true, role: o.role ?? null, lastActivity: o.at ?? at(5), ...o });
const machine = (name: string, sessions: any[], permissions: any[] = [], status = 'online') => ({ name, status, stale: false, permissions, dirs: [{ path: '/', sessions }] });
const perm = (id: string, sessionId: string, toolName: string, extra: any = {}) => ({ id, sessionId, event: 'PermissionRequest', toolName, toolInput: {}, createdAt: at(1), expiresAt: at(-30), ...extra });

test('relative time: now, minutes, hours, days; empty without a time', () => {
  assert.equal(relTime(at(0.2), NOW), 'now');
  assert.equal(relTime(at(5), NOW), '5 min');
  assert.equal(relTime(at(180), NOW), '3 h');
  assert.equal(relTime(at(60 * 50), NOW), '2 d');
  assert.equal(relTime(null, NOW), '');
  assert.equal(relTime('garbage', NOW), '');
});

test('one row shape for Claude, Codex and Antigravity: mark, name, meta (folder · machine · role · profile), chip, time', () => {
  const tree: any = [machine('mac', [
    sess({ id: 'c1', name: 'Claude work', cwd: '/home/dev/longhall-engine/', role: 'builder', rolePersona: 'Sindri', roleTitle: 'Builder', profile: 'work', at: at(3) }),
    sess({ id: 'x1', tool: 'codex', name: null, cwd: '/home/dev/acme', state: 'working', at: at(1) }),
    sess({ id: 'a1', tool: 'antigravity', name: null, agy: { title: 'Landing copy' }, profile: 'default', at: at(10) }),
  ])];
  const rows = tree[0].dirs[0].sessions.map((s: any) => rowOf({ machine: 'mac', online: true, session: s }, tree, 'norse', NOW));
  assert.deepEqual(rows.map((r: any) => r.tool), ['claude', 'codex', 'antigravity']);
  assert.deepEqual(rows[0].meta, ['longhall-engine', 'mac', 'Sindri · Builder', 'work']);
  assert.equal(rows[1].name, 'x1'.slice(0, 8));
  assert.equal(rows[2].name, 'Landing copy');
  assert.deepEqual(rows[2].meta, ['proj', 'mac']); // the default profile is not shown
  assert.equal(rows[1].chip, 'working');
  assert.equal(rows[0].time, '3 min');
  assert.deepEqual(rowOf({ machine: 'mac', online: true, session: tree[0].dirs[0].sessions[0] }, tree, 'english', NOW).meta[2], 'Builder');
});

test('chips: needs you (requests, forms, dialog, permission state), working, idle, ended, offline', () => {
  const x = (s: any, online = true) => ({ machine: 'm', online, session: sess(s) });
  assert.equal(chipOf(x({ id: '1' }), 1), 'needs');
  assert.equal(chipOf(x({ id: '1', state: 'permission' })), 'needs');
  assert.equal(chipOf(x({ id: '1', openFormIds: ['f'] })), 'needs');
  assert.equal(chipOf(x({ id: '1', dialog: { id: 'd' } })), 'needs');
  assert.equal(chipOf(x({ id: '1', state: 'restarting' })), 'working');
  assert.equal(chipOf(x({ id: '1', state: 'waiting' })), 'idle');
  assert.equal(chipOf(x({ id: '1', state: 'ended', dialog: { id: 'd' } })), 'ended');
  assert.equal(chipOf(x({ id: '1' }, false)), 'offline');
});

test('sections (0.25.3): Jarl, pinned in pin order, then the rest newest first; Working and Needs you as filters', () => {
  const tree: any = [machine('mac', [sess({ id: 'j', at: at(50) }), sess({ id: 'p1', at: at(40) }), sess({ id: 'p2', state: 'working' }), sess({ id: 'x', at: at(1) }), sess({ id: 'z', state: 'ended' })], [perm('q', 'x', 'Bash')])];
  const s = sectionsOf(tree, 'norse', null, NOW, ['mac/p2', 'mac/p1', 'mac/z', 'mac/gone'], 'mac/j');
  assert.deepEqual(s.jarl.map(r => r.sessionId), ['j']);
  assert.deepEqual(s.pinned.map(r => r.sessionId), ['p2', 'p1'], 'pin order; ended and missing pins left out');
  assert.deepEqual(s.recent.map(r => r.sessionId), ['x']);
  assert.deepEqual(s.working.map(r => r.sessionId), ['p2']);
  assert.deepEqual(s.needs.map(r => r.sessionId), ['x']);
  assert.deepEqual(s.ended.map(r => r.sessionId), ['z']);
});

test('sections: Needs you, Working, Recent (idle and offline, newest first), Ended; machine filter', () => {
  const tree: any = [
    machine('mac', [sess({ id: 'a', at: at(30) }), sess({ id: 'b', state: 'working' }), sess({ id: 'c', state: 'ended' }), sess({ id: 'd', at: at(2) })], [perm('p', 'a', 'Bash')]),
    machine('pc', [sess({ id: 'e', at: at(1) })], [], 'offline'),
  ];
  const s = sectionsOf(tree, 'norse', null, NOW);
  assert.deepEqual(s.needs.map(r => r.sessionId), ['a']);
  assert.deepEqual(s.working.map(r => r.sessionId), ['b']);
  assert.deepEqual(s.recent.map(r => r.sessionId), ['b', 'e', 'd', 'a'], 'every open session by activity');
  assert.deepEqual(s.ended.map(r => r.sessionId), ['c']);
  assert.equal(s.recent.find(r => r.sessionId === 'e')!.chip, 'offline');
  assert.deepEqual(sectionsOf(tree, 'norse', 'pc', NOW).recent.map(r => r.sessionId), ['e']);
});

test('sections (0.25.6): Unread lists the green-dot sessions (finished, not opened), newest first, never ended ones', () => {
  const tree: any = [machine('mac', [sess({ id: 'a', at: at(30), unseen: true }), sess({ id: 'b', at: at(5), unseen: true }), sess({ id: 'c', at: at(1) }), sess({ id: 'd', state: 'ended', unseen: true })])];
  assert.deepEqual(sectionsOf(tree, 'norse', null, NOW).unread.map(r => r.sessionId), ['b', 'a']);
});

test('waiting groups: requests by kind, forms and fallback dialogs per session, ended sessions skipped', () => {
  const tree: any = [machine('mac', [
    sess({ id: 's1' }), sess({ id: 's2', dialog: { id: 'd2' } }), sess({ id: 's3', tool: 'codex', openFormIds: ['f'] }), sess({ id: 's4', state: 'ended' }),
    sess({ id: 's5', dialog: { id: 'd5' } }),
  ], [
    perm('q', 's1', 'AskUserQuestion', { createdAt: at(2) }), perm('b', 's1', 'Bash', { createdAt: at(5) }), perm('plan', 's2', 'ExitPlanMode'),
    { ...perm('cx', 's3', 'Bash'), event: 'CodexApproval' }, { ...perm('el', 's3', 'form'), event: 'CodexElicitation' }, perm('gone', 's4', 'Bash'),
  ])];
  const g = waitGroups(tree);
  assert.deepEqual(g.map(x => x.sessionId), ['s1', 's2', 's3', 's5']);
  assert.deepEqual(g[0].items.map(i => i.kind), ['permission', 'question']); // oldest first
  assert.deepEqual(g[1].items.map(i => i.kind), ['plan']); // a live request hides the terminal fallback of the same session
  assert.deepEqual(g[2].items.map(i => i.kind), ['codex-approval', 'codex-form', 'form']);
  assert.deepEqual(g[3].items.map(i => i.kind), ['dialog']);
  assert.equal(waitCount(g), 7);
  assert.equal(requestKind(perm('x', 's', 'ExitPlanMode') as any), 'plan');
  // offline machine: requests and dialogs stay listed (read-only), forms need the live session
  const off: any = [machine('pc', [sess({ id: 'o', dialog: { id: 'd' }, openFormIds: ['f'] })], [], 'offline')];
  assert.deepEqual(waitGroups(off)[0].items.map(i => [i.kind, i.online]), [['dialog', false]]);
});

test('tool rows: one label and target for Claude, Codex and Antigravity calls', () => {
  // a stand-in for the panel's toolSummary (components/ToolCall.tsx)
  const summary = (name: string, input: any) => (name === 'apply_patch' ? '2 files: a.ts, b.ts' : name === 'Bash' ? String(input.command) : name === 'Edit' ? input.file_path.replace(/^\/home\/[^/]+/, '~') : JSON.stringify(input));
  assert.deepEqual(toolLine('Bash', { command: 'npm test\nnpm run build' }, summary), { tool: 'Bash', target: 'npm test' });
  assert.deepEqual(toolLine('Edit', { file_path: '/home/dev/x/server/http.mts' }, summary), { tool: 'Edit', target: '~/x/server/http.mts' });
  assert.deepEqual(toolLine('apply_patch', { changes: [] }, summary), { tool: 'Edit', target: '2 files: a.ts, b.ts' });
  assert.deepEqual(toolLine('run_command', { CommandLine: 'npx lighthouse /pricing', Cwd: '/x' }, summary), { tool: 'Bash', target: 'npx lighthouse /pricing' });
  assert.deepEqual(toolLine('view_file', { AbsolutePath: '/Users/me/site/a.astro' }, summary), { tool: 'Read', target: '~/site/a.astro' });
  assert.equal(toolLine('mcp__github__create_issue', { title: 'x' }, summary).tool, 'create_issue');
  assert.equal(toolLine('some_new_step', {}, summary).tool, 'Some new step');
  assert.ok(toolLine('Bash', { command: 'x'.repeat(500) }, summary).target.length <= 160);
});

test('tool details: command, diff, patch files, JSON fallback; nothing for an empty input', () => {
  assert.deepEqual(toolDetail('Bash', { command: 'ls', description: 'List' }).map(p => p.label), ['Description', 'Command']);
  assert.equal(toolDetail('run_command', { CommandLine: 'ls', Cwd: '/home/dev/site' })[0].label, 'Command in ~/site');
  const edit = toolDetail('Edit', { file_path: '/a/b.ts', old_string: 'x\ny', new_string: 'z' });
  assert.equal(edit[0].text, '- x\n- y\n+ z'); assert.equal(edit[0].diff, true);
  const patch = toolDetail('apply_patch', { changes: [{ path: '/a/new.ts', type: 'add', content: 'hi' }, { path: '/a/old.ts', type: 'update', diff: '@@\n-a\n+b' }] });
  assert.deepEqual(patch.map(p => [p.label, p.diff]), [['/a/new.ts (add)', false], ['/a/old.ts (update)', true]]);
  assert.equal(toolDetail('mystery', { a: 1 })[0].text, '{\n  "a": 1\n}');
  assert.deepEqual(toolDetail('mystery', {}), []);
  assert.deepEqual(clip('abc', 5), { text: 'abc', clipped: false });
  assert.equal(clip('abcdef', 3).clipped, true);
});

// 0.25.2: Antigravity tool_use names and input keys from a live session read like Claude's rows
test('Antigravity tool rows: path targets, MCP calls, tasks, steps and questions; never raw JSON', () => {
  const summary = (name: string, input: any) => { const k = Object.keys(input)[0]; return k ? `${k}: ${typeof input[k] === 'string' ? input[k] : JSON.stringify(input[k])}` : ''; };
  assert.deepEqual(toolLine('run_command', { CommandLine: 'npm test', BypassSandbox: false, WaitMsBeforeAsync: 500, toolSummary: 'Run the tests' }, summary), { tool: 'Bash', target: 'npm test' });
  assert.deepEqual(toolLine('read_file', { Path: '/home/dev/site/src/a.ts', StartLine: 10, EndLine: 160 }, summary), { tool: 'Read', target: '~/site/src/a.ts' });
  assert.deepEqual(toolLine('read_file', { Path: '/home/dev/site/src/a.ts' }, summary), { tool: 'Read', target: '~/site/src/a.ts' });
  assert.deepEqual(toolLine('write_file', { Path: '/home/dev/site/new.md', Content: '# x', Overwrite: true }, summary), { tool: 'Write', target: '~/site/new.md' });
  assert.deepEqual(toolLine('edit_file', { Path: '/home/dev/site/a.ts', Target: 'old', Replacement: 'new' }, summary), { tool: 'Edit', target: '~/site/a.ts' });
  assert.deepEqual(toolLine('call_mcp_tool', { ServerName: 'github', ToolName: 'create_issue', Arguments: { title: 'x' } }, summary), { tool: 'github', target: 'create_issue' });
  assert.deepEqual(toolLine('manage_task', { Action: 'complete', TaskId: 't-3' }, summary), { tool: 'Task', target: 'complete · t-3' });
  const steps = { steps: [{ status: 'done', title: 'Read' }, { status: 'done', title: 'Plan' }, { status: 'in_progress', title: 'Write the fix' }, { status: 'pending', title: 'Test' }, { status: 'pending', title: 'Ship' }] };
  assert.deepEqual(toolLine('update_steps', steps, summary), { tool: 'Plan', target: '2/5 done · Write the fix' });
  const todos = { todos: [{ status: 'completed', content: 'A', activeForm: 'Doing A' }, { status: 'in_progress', content: 'B', activeForm: 'Doing B' }] };
  assert.deepEqual(toolLine('TodoWrite', todos, summary), { tool: 'Todos', target: '1/2 done · B' });
  const ask = { questions: [{ question: 'Which colour should the pricing cards use?', header: 'Colour', options: [{ label: 'Blue' }, { label: 'Green' }] }] };
  assert.deepEqual(toolLine('AskUserQuestion', ask, summary), { tool: 'Question', target: 'Colour' });
  assert.deepEqual(toolLine('AskUserQuestion', { questions: [{ question: 'Ship it?' }] }, summary), { tool: 'Question', target: 'Ship it?' });
  // an unknown tool whose first input value is an object: no JSON in the row
  assert.deepEqual(toolLine('mystery_tool', { Spec: { a: 1 } }, summary), { tool: 'Mystery tool', target: '' });
  assert.equal(toolLine('mystery_tool', { Name: 'x' }, summary).target, 'Name: x');
});

test('Antigravity tool details: line range, write content, edit diff, MCP arguments, checklists', () => {
  assert.deepEqual(toolDetail('read_file', { Path: '/home/dev/site/a.ts', StartLine: 10, EndLine: 160 }), [{ label: 'File', text: '~/site/a.ts (lines 10-160)' }]);
  assert.deepEqual(toolDetail('read_file', { Path: '/home/dev/site/a.ts' }), [{ label: 'File', text: '~/site/a.ts' }]);
  assert.deepEqual(toolDetail('write_file', { Path: '/home/dev/site/n.md', Content: '# Hi', Overwrite: true }), [{ label: '~/site/n.md', text: '# Hi' }]);
  assert.deepEqual(toolDetail('edit_file', { Path: '/home/dev/site/a.ts', Target: 'a\nb', Replacement: 'c' }), [{ label: '~/site/a.ts', text: '- a\n- b\n+ c', diff: true }]);
  assert.deepEqual(toolDetail('call_mcp_tool', { ServerName: 'github', ToolName: 'create_issue', Arguments: '{"title":"x"}' }), [{ label: 'github · create_issue', text: '{\n  "title": "x"\n}' }]);
  assert.deepEqual(toolDetail('call_mcp_tool', { ServerName: 'github', ToolName: 'list', Arguments: {} }), []);
  assert.deepEqual(toolDetail('run_command', { CommandLine: 'npm test', toolSummary: 'Run the tests' }).map(p => p.label), ['Description', 'Command']);
  assert.deepEqual(toolDetail('update_steps', { steps: [{ status: 'done', title: 'A' }, { status: 'in_progress', title: 'B' }, { status: 'pending', title: 'C' }] }), [{ label: 'Plan', text: '[x] A\n[~] B\n[ ] C' }]);
  assert.deepEqual(toolDetail('TodoWrite', { todos: [{ status: 'completed', content: 'A' }, { status: 'pending', content: 'B' }] }), [{ label: 'Todos', text: '[x] A\n[ ] B' }]);
});

test('question answers from the tool result: Claude answers map, Claude text, declined, plain or JSON text', () => {
  assert.equal(questionAnswer({ content: '', isError: false, answers: { 'Which colour?': 'Blue' } }), 'Blue');
  assert.equal(questionAnswer({ content: 'User has answered your questions: "Which colour?"="Green". You can now continue.', isError: false }), 'Green');
  assert.equal(questionAnswer({ content: 'The user declined', isError: true }), 'Declined');
  assert.equal(questionAnswer({ content: 'Blue', isError: false }), 'Blue');
  assert.equal(questionAnswer({ content: '{"answers":{"Which colour?":"Blue"}}', isError: false }), 'Blue');
  assert.equal(questionAnswer({ content: '{"other":1}', isError: false }), '');
  assert.equal(questionAnswer(undefined), '');
});

test('tool groups: summary by kind, N steps fallback; runs across assistant entries, broken by text, users, notes and standalone calls', () => {
  assert.equal(groupSummary(['Bash', 'run_command', 'Read', 'view_file', 'read_file', 'Edit', 'edit_file']), 'Ran 2 commands, read 3 files, edited 2 files');
  assert.equal(groupSummary(['Grep', 'mcp__github__get', 'call_mcp_tool', 'mystery']), 'Ran a search, made 2 MCP calls, 1 other step');
  assert.equal(groupSummary(['mystery', 'other_thing']), '2 steps');
  assert.equal(groupSummary(['Write']), 'Wrote a file');
  const use = (id: string, name = 'Bash') => ({ kind: 'tool_use' as const, id, name, input: {} });
  const a = (key: string, ...parts: any[]) => ({ kind: 'assistant', key, parts: parts.map(b => ({ b, line: 1 })) });
  const items: any[] = [
    { kind: 'user', key: 'u1' },
    a('a1', { kind: 'text', text: 'Looking.' }, use('1'), { kind: 'thinking', text: 'hidden' }, use('2', 'Read')),
    a('a2', use('3', 'Edit')),
    { kind: 'note', key: 'n0', style: 'tech' },
    a('a3', use('4', 'Grep'), use('5', 'TodoWrite'), use('6')),
    a('a4', { kind: 'text', text: 'Done.' }, use('7', 'AskUserQuestion'), use('8', 'update_steps'), use('9')),
    { kind: 'note', key: 'n1', style: 'system' },
    a('a5', use('10'), use('11')),
  ];
  const nodes = transcriptNodes(items);
  assert.deepEqual(nodes.map(n => n.kind === 'tools' ? `tools:${n.uses.map(u => u.id).join(',')}` : n.kind === 'part' ? `part:${(n.b as any).name || (n.b as any).text}` : `item:${n.key}`),
    ['item:u1', 'part:Looking.', 'tools:1,2,3,4', 'part:TodoWrite', 'tools:6', 'part:Done.', 'part:AskUserQuestion', 'part:update_steps', 'tools:9', 'item:n1', 'tools:10,11']);
  // stable key from the first call (open state survives new calls appended to the group)
  assert.equal(nodes[2].key, 'g:1');
});

test('history paging: limit capped at 400, beforeLine only when set; earlier pages merge under the latest', () => {
  assert.equal(historyQuery(120), '?limit=120');
  assert.equal(historyQuery(1000, 55), '?limit=400&beforeLine=55');
  assert.equal(historyQuery(0, null), '?limit=1');
  const e = (line: number, t = '') => ({ line, t }) as any;
  assert.deepEqual(mergeHistory([e(1), e(2), e(3)], [e(3, 'new'), e(4)]).map((x: any) => `${x.line}${x.t}`), ['1', '2', '3new', '4']);
  assert.deepEqual(mergeHistory([e(1)], []).map((x: any) => x.line), [1]);
});

test('composer: why sending is blocked', () => {
  const x = (s: any, online = true) => ({ machine: 'm', online, session: sess({ id: 's', ...s }) });
  assert.equal(sendBlock(x({}), true), '');
  assert.equal(sendBlock(x({ state: 'waiting' }), true), '');
  assert.equal(sendBlock(x({}), false), 'Offline');
  assert.equal(sendBlock(null, true), 'Session not available');
  assert.equal(sendBlock(x({}, false), true), 'Machine offline');
  assert.equal(sendBlock(x({ state: 'ended' }), true), 'Session ended');
  // 0.25.8: a working session or an open decision no longer blocks the composer (as in the panel)
  assert.equal(sendBlock(x({ state: 'working' }), true), '');
  assert.equal(sendBlock(x({ dialog: { id: 'd' } }), true), '');
  assert.equal(sendBlock(x({ state: 'restarting' }), true), 'Restarting…');
});

test('0.25.8: the composer hint says when the session gets the message; the reply says what the hub did', () => {
  const x = (s: any) => ({ machine: 'm', online: true, session: sess({ id: 's', managed: true, ...s }) });
  assert.equal(sendHint(x({}), 'Hub', false), 'Message Hub');
  assert.equal(sendHint(x({ state: 'working' }), 'Hub', false), 'Read during this turn');
  assert.equal(sendHint(x({ state: 'working', tool: 'codex' }), 'Hub', false), 'Added to the running turn');
  assert.equal(sendHint(x({ state: 'working', tool: 'antigravity' }), 'Hub', true), 'Delivered after the current step');
  assert.equal(sendHint(x({ state: 'working', tool: 'antigravity' }), 'Hub', false), 'Delivered when the turn ends');
  assert.equal(sendHint(x({ state: 'permission' }), 'Hub', false), 'Delivered after the decision');
  assert.equal(sendHint(null, 'Hub', false), 'Message Hub');
  assert.match(sentLabel({ queued: true, inboxId: 3 }, 0), /^Queued/);
  assert.equal(sentLabel({ steered: true }, 0), 'Added to the running turn.');
  assert.equal(sentLabel({ ok: true }, 2), 'Message sent with 2 images.');
  assert.deepEqual(waitingInbox([{ id: 5, status: 'queued' }, { id: 2, status: 'delivering' }, { id: 1, status: 'delivered' }, { id: 3, status: 'cancelled' }] as any).map(r => r.id), [2, 5]);
});

test('settings and pairing labels', () => {
  assert.deepEqual([0, 30, 120].map(delayLabel), ['At once', '30 s', '2 min']);
  assert.equal(linkHost('longhall://pair?url=https%3A%2F%2Fhub.tail.ts.net&code=x'), 'hub.tail.ts.net');
  assert.equal(linkHost('https://hub.example.com/pair#code=x'), 'hub.example.com');
  assert.equal(linkHost('rawcode'), '');
});

test('0.25.8: one failed poll is not Offline; the working row names the tool', () => {
  assert.equal(offlineNow(0, 1_000_000), false);
  assert.equal(offlineNow(1_000_000, 1_000_000 + 4_000), false);
  assert.equal(offlineNow(1_000_000, 1_000_000 + OFFLINE_AFTER_MS), true);
  assert.equal(workingLabel('claude', false), 'Claude is working…');
  assert.equal(workingLabel('codex', true), 'Codex is starting…');
  assert.equal(workingLabel(undefined, false), 'Claude is working…');
});

test('0.26.1: hub notices for "Needs you": no permission notices, newest first, 48 hours; the session they link to', async () => {
  const { recentUpdates, noticeTarget } = await import('../src/mobile/present.ts');
  const now = Date.parse('2026-12-04T08:00:00Z');
  const n = (id: number, kind: string, hoursAgo: number) => ({ id, kind, at: new Date(now - hoursAgo * 3600_000).toISOString() });
  assert.deepEqual(recentUpdates([n(1, 'review', 50), n(2, 'done', 2), n(3, 'permission', 1), n(4, 'proposal', 1)], now).map(x => x.id), [4, 2]);
  assert.deepEqual(noticeTarget('#/s/mac/1bc82cb7-326d'), { machine: 'mac', sessionId: '1bc82cb7-326d' });
  assert.deepEqual(noticeTarget('#/s/my%20box/a%2Fb'), { machine: 'my box', sessionId: 'a/b' });
  assert.equal(noticeTarget('#/usage'), null);
  assert.equal(noticeTarget(null), null);
});

// 0.26.9: the phone keeps what it read; a busy turn no longer pushes the user's message out of a replaced window
test('extendLatest keeps earlier lines, closes over noise lines and starts anew after a real gap', async () => {
  const { extendLatest, historyGap } = await import('../src/mobile/present.ts');
  const e = (line: number) => ({ line, type: 'user', text: `m${line}` }) as any;
  const prev = [e(1), e(2), e(5)];
  assert.deepEqual(extendLatest(prev, [e(5), e(6)]).map(x => x.line), [1, 2, 5, 6]);
  assert.deepEqual(extendLatest(prev, [e(6), e(7)]).map(x => x.line), [1, 2, 5, 6, 7]);
  assert.deepEqual(extendLatest(prev, [e(40), e(41)]).map(x => x.line), [40, 41]);
  assert.deepEqual(extendLatest([], [e(3)]).map(x => x.line), [3]);
  assert.deepEqual(extendLatest(prev, []).map(x => x.line), [1, 2, 5]);
  assert.equal(extendLatest(Array.from({ length: 10 }, (_, i) => e(i + 1)), [e(11)], 4).length, 4);
  assert.equal(historyGap(prev, [e(40)], true), true);
  assert.equal(historyGap(prev, [e(40)], false), false);
  assert.equal(historyGap(prev, [e(6)], true), false);
});

test('0.26.21: a card that only echoes a question answered a moment ago stays the answer line', async () => {
  const { ANSWER_GRACE_MS, answeredEcho, clearAnswered, forgetAnswered, noteAnswered } = await import('../src/mobile/present.ts');
  clearAnswered();
  const dialog = (id: string) => ({ id, baseId: id, kind: 'question', question: 'Deploy now?', text: 'Deploy now?', options: [] });
  const waiting = sess({ id: 's1', state: 'permission', pending: 1, dialog: dialog('d1') });
  // the request is open: the terminal dialog of the same question is not a card of its own
  const before: any = [machine('mac', [waiting], [perm('p1', 's1', 'AskUserQuestion')])];
  const item = waitGroups(before)[0].items[0];
  assert.deepEqual(waitGroups(before)[0].items.map(i => i.kind), ['question']);
  assert.equal(answeredEcho(item, NOW), null);
  noteAnswered('mac', 's1', 'Deploy → Yes', item.session, null, NOW);
  // the hub dropped the request and still reports the dialog: it is the answered question, not a new one
  const after = (s: any, perms: any[] = []) => waitGroups([machine('mac', [sess({ id: 's1', state: 'permission', ...s })], perms)] as any)[0].items;
  const echo = after({ dialog: dialog('d1') });
  assert.deepEqual(echo.map(i => i.kind), ['dialog']);
  assert.equal(answeredEcho(echo[0], NOW + 500), 'Deploy → Yes');
  assert.equal(answeredEcho(echo[0], NOW + ANSWER_GRACE_MS - 1), 'Deploy → Yes');
  // shown as a card: after the grace, when the agent says Claude Code did not take the answer, another dialog, a new request
  assert.equal(answeredEcho(echo[0], NOW + ANSWER_GRACE_MS), null);
  assert.equal(answeredEcho(after({ dialog: dialog('d1'), expiredRequest: { id: 'p1', by: 'unapplied' } })[0], NOW + 500), null);
  assert.equal(answeredEcho(after({ dialog: dialog('d2') })[0], NOW + 500), null);
  assert.equal(answeredEcho(after({ dialog: dialog('d1'), pending: 1 }, [perm('p2', 's1', 'AskUserQuestion')])[0], NOW + 500), null);
  // another session is never affected; a refused answer brings the card back
  assert.equal(answeredEcho(waitGroups([machine('mac', [sess({ id: 's2', state: 'permission', dialog: dialog('d1') })])] as any)[0].items[0], NOW + 500), null);
  forgetAnswered('mac', 's1', 'Deploy → Yes');
  assert.equal(answeredEcho(echo[0], NOW + 500), null);
  // an answer given before the tree had the dialog matches the dialog seen after it
  noteAnswered('mac', 's1', 'Deploy → No', sess({ id: 's1' }), null, NOW);
  assert.equal(answeredEcho(echo[0], NOW + 500), 'Deploy → No');
  clearAnswered();
  // a Codex form the tree still lists after its answer; a new form is a card
  noteAnswered('mac', 'x1', 'Scope → All', null, 'form-1', NOW);
  const form = (ids: string[]) => waitGroups([machine('mac', [sess({ id: 'x1', tool: 'codex', state: 'waiting', openFormIds: ids })])] as any)[0].items[0];
  assert.equal(form(['form-1']).kind, 'form');
  assert.equal(answeredEcho(form(['form-1']), NOW + 500), 'Scope → All');
  assert.equal(answeredEcho(form(['form-2']), NOW + 500), null);
  // the answered form does not hide a terminal dialog
  assert.equal(answeredEcho(waitGroups([machine('mac', [sess({ id: 'x1', state: 'waiting', dialog: dialog('d9') })])] as any)[0].items[0], NOW + 500), null);
  clearAnswered();
});

test('0.26.21: a poll that brought nothing new keeps the list the view shows', async () => {
  const { keepIfSame } = await import('../src/mobile/present.ts');
  const e = (line: number, text = `t${line}`): any => ({ line, type: 'user', blocks: [{ kind: 'text', text }] });
  const prev = [e(1), e(2), e(3)];
  assert.equal(keepIfSame(prev, [e(1), e(2), e(3)], 2), prev);
  const grown = [e(1), e(2), e(3), e(4)];
  assert.equal(keepIfSame(prev, grown, 2), grown);
  const changed = [e(1), e(2), e(3, 'edited')];
  assert.equal(keepIfSame(prev, changed, 2), changed);
  const shifted = [e(2), e(3), e(4)];
  assert.equal(keepIfSame(prev, shifted, 3), shifted);
  const first: any[] = [];
  assert.equal(keepIfSame(first, prev, 3), prev);
});

// 0.26.23: the phone reads less and shows a window of a long conversation
import { AFTER_PAGE, SHOW_ENTRIES, afterUsable, appendAfter, nextReadIn, showFrom, treeVersionOf, treeWait } from '../src/mobile/present.ts';
const lines = (from: number, to: number, step = 1) => { const out: any[] = []; for (let l = from; l <= to; l += step) out.push({ line: l, type: 'assistant', blocks: [] }); return out; };

test('0.26.23: an incremental read adds only what is newer and keeps the list when nothing came', () => {
  const prev = lines(10, 20, 2); // 10, 12 ... 20: hidden technical lines leave gaps in the numbering
  assert.equal(appendAfter(prev, []), prev);
  assert.equal(appendAfter(prev, lines(18, 20, 2)), prev, 'lines it already has change nothing');
  const more = appendAfter(prev, lines(23, 27, 2));
  assert.deepEqual(more.map(e => e.line), [10, 12, 14, 16, 18, 20, 23, 25, 27]);
  assert.deepEqual(appendAfter(prev, lines(20, 24, 2)).map(e => e.line).slice(-3), [20, 22, 24], 'an overlapping answer is not doubled');
  assert.deepEqual(appendAfter(lines(1, 5), lines(6, 9), 6).map(e => e.line), [4, 5, 6, 7, 8, 9], 'the kept list stays bounded');
  assert.deepEqual(appendAfter([], lines(3, 4)).map(e => e.line), [3, 4]);
  assert.equal(historyQuery(AFTER_PAGE, null, 1234), '?limit=400&afterLine=1234');
  assert.equal(historyQuery(120, 55), '?limit=120&beforeLine=55');
});

test('0.26.23: an incremental answer is used only when it is not a full page and the transcript did not restart', () => {
  assert.equal(afterUsable(500, { entries: lines(501, 510), totalLines: 510 }), true);
  assert.equal(afterUsable(500, { entries: [], totalLines: 500 }), true);
  assert.equal(afterUsable(500, { entries: [] }), true, 'an agent that gives no total');
  assert.equal(afterUsable(500, { entries: lines(501, 500 + AFTER_PAGE), totalLines: 5000 }), false, 'too far behind: the last page is read instead');
  assert.equal(afterUsable(500, { entries: [], totalLines: 40 }), false, 'a transcript shorter than what the phone has');
  assert.equal(afterUsable(500, {} as any), false);
});

test('0.26.23: a long conversation shows its newest entries; the window follows the end only at the bottom', () => {
  const e = lines(1, 1000);
  assert.equal(showFrom(lines(1, SHOW_ENTRIES), null, true), 0, 'a short conversation is shown whole');
  assert.equal(showFrom(e, null, true), 1000 - SHOW_ENTRIES);
  const first = e[1000 - SHOW_ENTRIES].line;
  // at the bottom the window grows by up to a third, then is cut back
  assert.equal(showFrom(lines(1, 1050), first, true), 1000 - SHOW_ENTRIES);
  assert.equal(showFrom(lines(1, 1101), first, true), 1101 - SHOW_ENTRIES);
  // scrolled up it only grows: nothing moves under the reader
  assert.equal(showFrom(lines(1, 2000), first, false), 1000 - SHOW_ENTRIES);
  // "Load earlier" moved the start back; the kept list lost its oldest lines
  assert.equal(showFrom(e, 401, false), 400);
  assert.equal(showFrom(lines(500, 1500), 401, false), 0);
  assert.equal(showFrom(lines(500, 1500), 99999, false), 1001 - SHOW_ENTRIES, 'a start line that no longer exists');
});

test('0.26.23: the list waits on the hub only with a version the request policy lets through', () => {
  assert.equal(treeVersionOf('0a1b2c3d4e5f-6a7b8c9d0e1f'), '0a1b2c3d4e5f-6a7b8c9d0e1f');
  for (const bad of [undefined, null, '', '12', 'abc-def', '0a1b2c-0a1b2c&wait=99', 'ZZZZZZ-000000']) assert.equal(treeVersionOf(bad), null);
  assert.equal(treeWait('0a1b2c-0a1b2d'), '?version=0a1b2c-0a1b2d&wait=15');
  assert.equal(treeWait(null), '');
  assert.equal(nextReadIn(true, 15000), 0, 'a held request that ran out is asked again at once');
  assert.equal(nextReadIn(true, 100), 1400, 'a burst of changes is not a burst of reads');
  assert.equal(nextReadIn(false, 100), 5000, 'an older hub is polled as before');
});
