import { mobileFixture } from './mobile-fixture.mjs';
const port = Number(process.env.LONGHALL_MOBILE_TEST_PORT);
if (!Number.isInteger(port) || port < 1024) throw new Error('Run with the isolated mobile E2E runner.');
const f = await mobileFixture(port, { extra: ['studio-mac'] });
// 0.16.30: synthetic roles with personas for the names spec (e2e/mobile/names.spec.ts): the first session is a Builder,
// a second one the coordinator; the roles as the agent lists them.
const builder = { name: 'builder', persona: 'Sindri', title: 'Builder', label: 'Sindri · Builder', displayName: 'Longhall - Builder', description: 'Builder role', model: 'opus', effort: 'high', worktree: true, reportMarker: '## Report', hasRolePrompt: true, hasAgent: true, skills: ['task-start'], hasHooks: true, source: 'builtin' };
const jarl = { name: 'jarl', persona: 'Jarl', title: 'Chief of Staff', label: 'Jarl · Chief of Staff', displayName: 'Longhall - Jarl (Chief of Staff)', description: 'Chief of Staff', model: 'opus', effort: 'high', worktree: false, reportMarker: '## Report', hasRolePrompt: true, hasAgent: true, skills: ['release-review'], hasHooks: false, source: 'builtin' };
f.fa.roles = [builder, jarl];
Object.assign(f.fa.sessions[0], { recipe: { ...f.fa.sessions[0].recipe, role: 'builder' }, rolePersona: 'Sindri', roleTitle: 'Builder' });
f.fa.sessions.push({ ...f.fa.sessions[0], sessionId: 'cccccccc-0000-0000-0000-000000000003', name: 'coordinator', recipe: { name: 'coordinator', cwd: '/home/dev/longhall-test', role: 'jarl' }, tmux: { session: 'longhall-coordinator', window: 0, pane: '%3' }, pid: 103, rolePersona: 'Jarl', roleTitle: 'Chief of Staff', lastActivity: '2026-11-02T08:00:00Z' });

// 0.25.0: the phone UI fixture - Claude, Codex and Antigravity sessions with long names, every kind of waiting card
// (permission, AskUserQuestion, plan approval, terminal dialog, Codex approval, Codex form) and realistic transcripts.
// Everything is synthetic: made-up projects, commands and output.
const ago = (min: number) => new Date(Date.now() - min * 60e3).toISOString();
const later = (min: number) => new Date(Date.now() + min * 60e3).toISOString();
const ids = { hub: 'dddddddd-0000-0000-0000-000000000004', codex: 'eeeeeeee-0000-0000-0000-000000000005', agy: 'ffffffff-0000-0000-0000-000000000006', plan: '99999999-0000-0000-0000-000000000007', ended: '88888888-0000-0000-0000-000000000008', laptop: '77777777-0000-0000-0000-000000000009' };
const base = { kind: 'interactive', managed: true, stateSource: 'hook', permissionMode: 'default', transcriptPath: '/t/x.jsonl' };
f.fa.sessions[0].lastActivity = ago(3);
f.fa.sessions[1].lastActivity = ago(55);
f.fa.sessions.push(
  { ...base, sessionId: ids.hub, name: 'Refactor the hub attention long-poll and the notification delivery for Android phones', cwd: '/home/dev/longhall-engine', recipe: { name: 'hub-attention', cwd: '/home/dev/longhall-engine' }, tmux: { session: 'longhall-hub', window: 0, pane: '%4' }, pid: 104, state: 'working', model: 'claude-opus-5-5', effort: 'high', lastActivity: ago(0.2), profile: 'work' },
  { ...base, tool: 'codex', sessionId: ids.codex, name: 'Migrate billing exports to streaming CSV with back-pressure and resumable cursors', cwd: '/home/dev/acme-billing', recipe: { name: 'billing-csv', cwd: '/home/dev/acme-billing' }, tmux: null, pid: null, writable: true, state: 'waiting', model: 'gpt-5.5-codex', effort: 'high', lastActivity: ago(6), openFormIds: ['form-csv-1'], codex: { originator: 'longhall', owner: 'longhall', sandbox: 'workspace-write', approvalPolicy: 'on-request', loaded: true, openQuestionCount: 1 } },
  { ...base, tool: 'antigravity', sessionId: ids.agy, name: 'Landing page copy review and accessibility pass for the pricing section', cwd: '/home/dev/acme-site', recipe: { name: 'site-copy', cwd: '/home/dev/acme-site' }, tmux: { session: 'agy-site', window: 0, pane: '%6' }, pid: 106, state: 'waiting', model: 'gemini-3.8-flash-medium', lastActivity: ago(12), agy: { conversationId: 'conv-1', mode: 'default', title: 'Landing page copy' },
    dialog: { id: 'agy-dialog-1', kind: 'permission', question: 'Run this command?', text: 'npx lighthouse http://localhost:4321/pricing --only-categories=accessibility --output=json --quiet', options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: "Yes, and don't ask again for npx", selected: false }, { key: '3', label: 'No, tell the agent what to do instead', selected: false, needsText: true }], footer: null } },
  { ...base, sessionId: ids.plan, name: 'Split the mobile UI into components', cwd: '/home/dev/longhall-engine/web', groupCwd: '/home/dev/longhall-engine', recipe: { name: 'mobile-split', cwd: '/home/dev/longhall-engine/web' }, tmux: { session: 'longhall-plan', window: 0, pane: '%7' }, pid: 107, state: 'permission', permissionMode: 'plan', model: 'claude-opus-5-5', lastActivity: ago(2) },
  { ...base, sessionId: ids.ended, name: 'Old experiment: sqlite WAL checkpoint tuning', cwd: '/home/dev/scratch', recipe: { name: 'wal', cwd: '/home/dev/scratch' }, tmux: null, pid: null, state: 'ended', lastActivity: ago(60 * 30) },
);
const laptop = f.extra.get('studio-mac')!;
laptop.sessions = [{ ...base, sessionId: ids.laptop, name: 'Release notes for 0.25.0', cwd: '/Users/dev/longhall-website', recipe: { name: 'notes', cwd: '/Users/dev/longhall-website' }, tmux: { session: 'notes', window: 0, pane: '%1' }, pid: 201, state: 'idle', model: 'claude-sonnet-5', lastActivity: ago(40) }];

f.fa.perms.forEach(p => { p.createdAt = ago(4); p.expiresAt = later(55); });
f.fa.perms[1].toolInput.questions[0].header = 'Theme colour';
f.fa.perms.push(
  { id: 'plan-test', sessionId: ids.plan, event: 'PermissionRequest', toolName: 'ExitPlanMode', createdAt: ago(2), expiresAt: later(58), toolInput: { plan: '# Split the mobile UI\n\n1. Move pure helpers to `web/src/mobile/present.ts` and test them.\n2. One component per screen: `SessionList`, `SessionView`, `NeedsYou`, `Settings`, `Pairing`.\n3. Waiting cards share one layout; every answer goes through the confirmation sheet.\n\n```sh\nnpm --prefix web test && npm --prefix web run build && npm --prefix e2e run test:mobile -- --grep phone\n```\n\n| Step | Risk |\n| --- | --- |\n| helpers | low |\n| screens | medium |' } },
  { id: 'codex-approval-test', sessionId: ids.codex, event: 'CodexApproval', toolName: 'Bash', createdAt: ago(6), expiresAt: later(54), toolInput: { command: 'psql "$BILLING_DB" -c "\\copy (select * from invoices where issued_at >= now() - interval \'90 days\' order by id) to stdout with csv header" | gzip > /tmp/invoices-90d.csv.gz', cwd: '/home/dev/acme-billing', reason: 'Export a 90-day sample to compare the streaming writer with the old batch export.' } },
);

type E = Record<string, any>;
const histories = new Map<string, E[]>();
const L = (list: E[]) => list.map((e, i) => ({ uuid: null, parentUuid: null, rawType: null, timestamp: ago(30 - i * 0.2), isSidechain: false, ...e, line: i + 1 }));
const longLine = 'const exportUrl = `${process.env.BILLING_EXPORT_BASE_URL}/v2/exports/${encodeURIComponent(accountId)}/invoices.csv?from=${from.toISOString()}&to=${to.toISOString()}&cursor=${cursor ?? ""}&limit=5000`;';
const hubTurns: E[] = [];
for (let n = 1; n <= 70; n++) {
  hubTurns.push({ type: 'user', blocks: [{ kind: 'text', text: `Earlier step ${n}: check notices batch ${n}` }] });
  hubTurns.push({ type: 'assistant', messageId: `m-old-${n}`, blocks: [{ kind: 'text', text: `Checked batch ${n}: no duplicates.` }] });
}
histories.set(ids.hub, L([
  ...hubTurns,
  { type: 'user', blocks: [{ kind: 'text', text: 'The phone should get one alert per waiting item, never one per poll. Make the attention long-poll return only changes, and add tests. Paths: server/src/attention.mts, server/src/http.mts.' }] },
  { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'thinking', text: 'Hidden reasoning that the phone never shows.' }, { kind: 'text', text: 'I will start by reading the current long-poll handler and its tests.' }, { kind: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/home/dev/longhall-engine/server/src/attention.mts' } }] },
  { type: 'user', blocks: [{ kind: 'tool_result', toolUseId: 't1', content: '1\texport class Attention {\n2\t  private waiting = new Map<string, Item>();\n3\t  constructor(private hub: Hub) {}\n…', isError: false }] },
  { type: 'assistant', messageId: 'm2', blocks: [{ kind: 'tool_use', id: 't2', name: 'Grep', input: { pattern: 'attention\\?after=', path: '/home/dev/longhall-engine/server', output_mode: 'files_with_matches' } }] },
  { type: 'user', blocks: [{ kind: 'tool_result', toolUseId: 't2', content: 'server/src/http.mts\nserver/test/attention.test.mts', isError: false }] },
  { type: 'assistant', messageId: 'm3', blocks: [{ kind: 'tool_use', id: 't3', name: 'Edit', input: { file_path: '/home/dev/longhall-engine/server/src/http.mts', old_string: "    const items = this.attention.list();\n    return { items };", new_string: "    const { items, state } = await this.attention.wait(after, hash, waitSec);\n    return { items, state, notices: this.notifier.after(after) };" } }] },
  { type: 'user', blocks: [{ kind: 'tool_result', toolUseId: 't3', content: 'The file /home/dev/longhall-engine/server/src/http.mts has been updated.', isError: false }] },
  { type: 'assistant', messageId: 'm4', blocks: [{ kind: 'tool_use', id: 't4', name: 'Bash', input: { command: 'npm --prefix server test -- --test-name-pattern "attention long-poll"', description: 'Run the attention tests' } }] },
  { type: 'user', blocks: [{ kind: 'tool_result', toolUseId: 't4', content: '> longhall-server@0.25.0 test\n> npm run build && node --test build/server/test/attention.test.mjs\n\n▶ attention long-poll\n  ✔ returns at once when the state hash differs (12.4ms)\n  ✔ waits up to 50 s and returns the same state on timeout (3.1ms)\n  ✖ cancels the wait when the device is revoked (5003.2ms)\n    AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n    401 !== 200\n        at TestContext.<anonymous> (file:///home/dev/longhall-engine/server/build/server/test/attention.test.mjs:88:16)\nℹ tests 3\nℹ pass 2\nℹ fail 1', isError: true }] },
  { type: 'assistant', messageId: 'm5', blocks: [{ kind: 'text', text: 'One test fails: a revoked device keeps its wait open. The fix is to resolve pending waits on revoke:\n\n```ts\n' + longLine + '\nrevoke(id: string) {\n  for (const w of this.waits.get(id) ?? []) w.resolve({ status: 401 });\n  this.waits.delete(id);\n}\n```\n\n| Case | Before | After |\n| --- | --- | --- |\n| revoke during wait | hangs 50 s | 401 at once |\n| state unchanged | 200 after 50 s | 200 after 50 s |\n\nA very long path for wrapping checks: `/home/dev/longhall-engine/server/src/some/deeply/nested/folder/structure/that/keeps/going/attention-long-poll-implementation.mts`.' }, { kind: 'tool_use', id: 't5', name: 'Bash', input: { command: 'npm --prefix server test' } }] },
]));
histories.set(ids.codex, L([
  { type: 'user', blocks: [{ kind: 'text', text: 'Switch the invoice export to a streaming CSV writer. Keep the cursor so an interrupted export resumes.' }] },
  { type: 'assistant', messageId: 'c1', blocks: [{ kind: 'text', text: 'Looking at the current batch exporter first.' }, { kind: 'tool_use', id: 'c-t1', name: 'Bash', input: { command: 'rg -n "toCsv\\(" src --type ts', workdir: '/home/dev/acme-billing' } }, { kind: 'tool_result', toolUseId: 'c-t1', content: 'src/export/batch.ts:41:  const csv = toCsv(rows);\nsrc/export/batch.ts:77:export function toCsv(rows: Invoice[]): string {', isError: false }] },
  { type: 'assistant', messageId: 'c2', blocks: [{ kind: 'tool_use', id: 'c-t2', name: 'apply_patch', input: { changes: [{ path: '/home/dev/acme-billing/src/export/stream.ts', type: 'add', content: "import { Transform } from 'node:stream';\nexport class CsvStream extends Transform { /* … */ }\n" }, { path: '/home/dev/acme-billing/src/export/batch.ts', type: 'update', diff: "@@ -38,7 +38,7 @@\n-  const csv = toCsv(rows);\n-  await upload(csv);\n+  await pipeline(rowsStream(cursor), new CsvStream(), gzip(), uploadStream(key));\n" }] } }, { kind: 'tool_result', toolUseId: 'c-t2', content: 'Success. Updated the following files:\nA src/export/stream.ts\nM src/export/batch.ts', isError: false }] },
  { type: 'assistant', messageId: 'c3', blocks: [{ kind: 'text', text: 'The writer streams now. Before I continue I need a decision on the delimiter, see the form.' }, { kind: 'async_question', id: 'form-csv-1', questions: [{ title: 'Which delimiter should the export use?', options: ['Comma (RFC 4180)', 'Semicolon (Excel in PL/DE)', 'Tab'] }] }] },
]));
histories.set(ids.agy, L([
  { type: 'user', blocks: [{ kind: 'text', text: 'Review the pricing section copy and run an accessibility check.' }] },
  { type: 'assistant', messageId: 'g1', blocks: [{ kind: 'text', text: 'I will read the pricing component and then run Lighthouse for accessibility.' }, { kind: 'tool_use', id: 'g-t1', name: 'view_file', input: { AbsolutePath: '/home/dev/acme-site/src/components/Pricing.astro' } }, { kind: 'tool_result', toolUseId: 'g-t1', content: '<section class="pricing">\n  <h2>Simple pricing</h2>\n  …', isError: false }] },
  { type: 'assistant', messageId: 'g2', blocks: [{ kind: 'tool_use', id: 'g-t2', name: 'grep_search', input: { Query: 'aria-label', SearchPath: '/home/dev/acme-site/src' } }, { kind: 'tool_result', toolUseId: 'g-t2', content: 'src/components/Nav.astro:12: aria-label="Main"', isError: false }] },
  { type: 'assistant', messageId: 'g3', blocks: [{ kind: 'text', text: 'The plan cards have no accessible names. Next: run Lighthouse (waiting for your approval in the terminal).' }, { kind: 'tool_use', id: 'g-t3', name: 'run_command', input: { CommandLine: 'npx lighthouse http://localhost:4321/pricing --only-categories=accessibility --output=json --quiet', Cwd: '/home/dev/acme-site' } }] },
]));
histories.set(ids.plan, L([
  { type: 'user', blocks: [{ kind: 'text', text: 'Plan how to split MobileApp.tsx. Do not edit yet.' }] },
  { type: 'assistant', messageId: 'p1', blocks: [{ kind: 'text', text: 'Here is the plan; approve it to start.' }, { kind: 'tool_use', id: 'p-t1', name: 'ExitPlanMode', input: { plan: '# Split the mobile UI' } }] },
]));
histories.set('bbbbbbbb-0000-0000-0000-000000000002', L([{ type: 'user', blocks: [{ kind: 'text', text: 'Review the open pull request.' }] }, { type: 'assistant', messageId: 'r1', blocks: [{ kind: 'text', text: 'Two comments: the retry loop never backs off, and the test name is misleading.' }] }]));
histories.set(ids.ended, L([{ type: 'user', blocks: [{ kind: 'text', text: 'Try a larger WAL checkpoint.' }] }, { type: 'assistant', messageId: 'e1', blocks: [{ kind: 'text', text: 'Done: checkpoint every 4000 pages cut write stalls by half.' }] }]));
laptop.history = L([{ type: 'user', blocks: [{ kind: 'text', text: 'Draft the 0.25.0 release notes.' }] }, { type: 'assistant', messageId: 'l1', blocks: [{ kind: 'text', text: 'Draft ready in `notes/0.25.0.md`.' }] }]);
const forms = new Map<string, any[]>([[ids.codex, [{ kind: 'async_question', id: 'form-csv-1', questions: [{ title: 'Which delimiter should the export use?', options: ['Comma (RFC 4180)', 'Semicolon (Excel in PL/DE)', 'Tab'] }] }]]]);

// paging like the agent: the last `limit` entries, or the last `limit` before `beforeLine`
const page = (all: E[], p: any) => {
  const limit = Math.max(1, Math.min(Number(p.limit) || 80, 5000));
  // 0.26.23: like the agent, afterLine gives the entries after that line, oldest first
  if (Number.isFinite(p.afterLine)) return { entries: all.filter(e => e.line > p.afterLine).slice(0, limit), nextLine: (all.at(-1)?.line ?? 0) + 1, totalLines: all.length };
  const before = Number.isFinite(p.beforeLine) ? all.filter(e => e.line < p.beforeLine) : all;
  return { entries: before.slice(-limit), nextLine: (all.at(-1)?.line ?? 0) + 1, totalLines: all.length };
};
const historyOf = (sid: string) => (sid === f.sid ? f.fa.history! : histories.get(sid));
f.fa.handlers['sessions.history'] = p => {
  const all = historyOf(p.sessionId) ?? [];
  return { sessionId: p.sessionId, ...page(all, p), ...(forms.get(p.sessionId)?.length ? { openQuestions: forms.get(p.sessionId) } : {}) };
};
f.fa.handlers['sessions.send'] = p => {
  const all = historyOf(p.sessionId);
  if (!all) { const e: any = new Error('not found'); e.code = -32004; throw e; }
  // like the agent: a working session takes a message only with force (0.25.8: the hub sets it for phone messages)
  if (f.fa.sessions.find(x => x.sessionId === p.sessionId)?.state === 'working' && !p.force) { const e: any = new Error('session is working - not injecting mid-turn (use force)'); e.code = -32001; throw e; }
  all.push({ line: all.length + 1, type: 'user', uuid: null, parentUuid: null, rawType: null, timestamp: new Date().toISOString(), isSidechain: false, blocks: [{ kind: 'text', text: p.text }] });
  if (String(p.text).startsWith('Answer to Codex question "form-csv-1"')) { forms.delete(p.sessionId); const s = f.fa.sessions.find(x => x.sessionId === p.sessionId); if (s) { s.openFormIds = []; s.codex = { ...s.codex, openQuestionCount: 0 }; } }
  return { ok: true, sessionId: p.sessionId };
};
f.fa.handlers['sessions.dialog'] = p => ({ dialog: f.fa.sessions.find(x => x.sessionId === p.sessionId)?.dialog ?? null });
f.fa.handlers['sessions.answerDialog'] = p => { const s = f.fa.sessions.find(x => x.sessionId === p.sessionId); if (s) { s.dialog = null; s.state = 'working'; } return { ok: true, ...p }; };
console.log('Disposable mobile hub ready');
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, async () => { await f.close(); process.exit(0); });
