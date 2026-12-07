// Codex in the panel (0.11.0): tool filter, read-only rule, availability, new-thread options, limit meter, labels.
// Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sessionTool, filterByTool, readToolFilter, writeToolFilter, TOOL_FILTER_KEY, codexReadOnly, codexAvailability, agyAvailability, isAgy, TOOL_FILTERS,
  defaultModel, defaultEffort, visibleModels, tokTotal, windowLabel, meterView, patchChanges, codexToolSummary, armoryItemLabel, keepModel, withSelected,
} from '../src/codex.ts';

function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => { m.set(k, v); }, m };
}

test('tool of a session and the tree filter (subagent threads stay after their parent)', () => {
  assert.equal(sessionTool({}), 'claude');
  assert.equal(sessionTool({ tool: 'codex' }), 'codex');
  const list = [{ id: 'a', tool: 'claude' }, { id: 'p', tool: 'codex' }, { id: 'k', tool: 'codex', depth: 1 }, { id: 'b' }] as any[];
  assert.deepEqual(filterByTool(list, 'all').map(s => s.id), ['a', 'p', 'k', 'b']);
  assert.deepEqual(filterByTool(list, 'codex').map(s => s.id), ['p', 'k']);
  assert.deepEqual(filterByTool(list, 'claude').map(s => s.id), ['a', 'b']);
});

test('tool filter is remembered; a broken store gives "all"', () => {
  const s = mem();
  assert.equal(readToolFilter(s), 'all');
  assert.equal(writeToolFilter(s, 'codex'), true);
  assert.equal(s.m.get(TOOL_FILTER_KEY), 'codex');
  assert.equal(readToolFilter(s), 'codex');
  assert.equal(readToolFilter(mem({ [TOOL_FILTER_KEY]: 'nonsense' })), 'all');
  const bad = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('Quota'); } };
  assert.equal(readToolFilter(bad), 'all');
  assert.equal(writeToolFilter(bad, 'claude'), false);
  assert.equal(readToolFilter(null), 'all');
});

test('read-only banner only for Codex threads another client owns', () => {
  const foreign = { tool: 'codex', writable: false, codex: { owner: 'Codex Desktop' } } as any;
  assert.match(codexReadOnly(foreign)!, /^This Codex thread was started by Codex Desktop\. Longhall shows it read-only/);
  assert.equal(codexReadOnly({ ...foreign, writable: true }), null);
  assert.equal(codexReadOnly({ ...foreign, codex: { owner: 'longhall' } }), null, 'own thread without codex available is not "foreign"');
  assert.equal(codexReadOnly({ ...foreign, stale: true }), null, 'offline machine: offline note instead');
  assert.equal(codexReadOnly({ tool: 'claude', writable: false } as any), null);
  assert.match(codexReadOnly({ tool: 'codex', writable: false, codex: { owner: null, originator: 'codex_vscode' } } as any)!, /started by codex_vscode/);
});

test('Codex availability from machine info', () => {
  assert.deepEqual(codexAvailability(null), { ok: false, reason: 'machine is offline' });
  assert.deepEqual(codexAvailability({ protocol: 2, tools: { codex: { installed: true } } }), { ok: false, reason: 'agent older than 0.11.0' });
  assert.deepEqual(codexAvailability({ protocol: 3, tools: { codex: { installed: false } } }), { ok: false, reason: 'codex not installed' });
  assert.deepEqual(codexAvailability({ protocol: 3 }), { ok: false, reason: 'codex not installed' });
  assert.deepEqual(codexAvailability({ protocol: 3, tools: { codex: { enabled: false, installed: true } } }), { ok: false, reason: 'codex disabled in the agent config' });
  assert.deepEqual(codexAvailability({ protocol: 3, tools: { codex: { enabled: true, installed: true } } }), { ok: true, reason: null });
});

test('new thread default model and effort', () => {
  const models = [
    { id: 'old', hidden: true, isDefault: false, efforts: [], defaultEffort: null },
    { id: 'gpt-a', hidden: false, isDefault: false, efforts: ['low', 'high'], defaultEffort: 'high' },
    { id: 'gpt-b', hidden: false, isDefault: true, efforts: ['minimal', 'medium'], defaultEffort: 'xhigh' },
  ] as any[];
  assert.deepEqual(visibleModels(models).map(m => m.id), ['gpt-a', 'gpt-b']);
  assert.equal(defaultModel(models), 'gpt-b');
  assert.equal(defaultModel(models.slice(0, 2)), 'gpt-a', 'no default: first visible');
  assert.equal(defaultModel([]), '');
  assert.equal(defaultEffort(models[1]), 'high');
  assert.equal(defaultEffort(models[2]), 'minimal', 'default effort not offered: first offered');
  assert.equal(defaultEffort({ efforts: [], defaultEffort: 'medium' } as any), 'medium');
  assert.equal(defaultEffort(null), '');
});

test('tokens and the limit meter view', () => {
  assert.equal(tokTotal({ input: 10, output: 5, total: 20 }), 20);
  assert.equal(tokTotal({ input: 10, output: 5 }), 15);
  assert.equal(tokTotal(7), 7);
  assert.equal(tokTotal(null), 0);
  assert.equal(windowLabel(10080), 'weekly');
  assert.equal(windowLabel(300), '5-hour');
  assert.equal(windowLabel(2880), '2-day');
  assert.equal(windowLabel(null), 'window');
  const m: any = { key: 'a', label: 'Codex weekly limit (plus)', primary: { usedPercent: 42.5, windowMinutes: 10080, resetsAt: '2026-11-05T10:00:00Z' }, secondary: { usedPercent: 3, windowMinutes: 300, resetsAt: null }, source: 'rollout', stale: true };
  const v = meterView(m);
  assert.equal(v.pct, 42.5);
  assert.equal(v.stale, true);
  assert.equal(v.rollout, true);
  assert.equal(v.window, 'weekly');
  assert.deepEqual(v.second, { pct: 3, window: '5-hour', resetsAt: null });
  assert.equal(meterView({ ...m, primary: null, secondary: null, source: 'live', stale: false }).pct, null);
});

test('apply_patch changes as array or map; Codex tool summaries', () => {
  assert.deepEqual(patchChanges([{ path: '/a.ts', type: 'update', diff: '@@' }, { bad: 1 }]), [{ path: '/a.ts', type: 'update', content: undefined, diff: '@@' }]);
  assert.deepEqual(patchChanges({ '/b.ts': { add: { content: 'x' } }, '/c.ts': { type: 'delete' } }), [
    { path: '/b.ts', type: 'add', content: 'x', diff: undefined },
    { path: '/c.ts', type: 'delete', content: undefined, diff: undefined },
  ]);
  assert.deepEqual(patchChanges(null), []);
  assert.equal(codexToolSummary('apply_patch', { changes: [{ path: '/w/src/a.ts' }, { path: '/w/b.md' }] }), '2 files: a.ts, b.md');
  assert.equal(codexToolSummary('apply_patch', { changes: null, reason: 'write outside workspace' }), 'write outside workspace');
  assert.equal(codexToolSummary('exec', { code: '\n  const r = await tools.shell("ls");\nreturn r' }), 'const r = await tools.shell("ls");');
  assert.equal(codexToolSummary('view_image', { path: '/tmp/x.png' }), '/tmp/x.png');
  assert.equal(codexToolSummary('Bash', { command: 'ls' }), null);
});

test('armory item labels', () => {
  assert.equal(armoryItemLabel('codexMd'), 'Codex AGENTS.md');
  assert.equal(armoryItemLabel('codex-skill:review'), 'Codex skill review');
  assert.equal(armoryItemLabel('claudeMd'), 'claudeMd');
  assert.equal(armoryItemLabel('skill:x'), 'skill:x');
  // 0.12.0: every tool target and MCP servers
  assert.equal(armoryItemLabel('antigravityMd'), 'Antigravity GEMINI.md');
  assert.equal(armoryItemLabel('antigravity-skill:frontend'), 'Antigravity skill frontend');
  assert.equal(armoryItemLabel('mcp:codex:drive-exampleapp'), 'Codex MCP server drive-exampleapp');
  assert.equal(armoryItemLabel('mcp:claude:tracker'), 'Claude Code MCP server tracker');
});

test('Antigravity (0.14.0): tool of a session, filter, availability per machine (CLI vs desktop app only)', () => {
  assert.equal(sessionTool({ tool: 'antigravity' } as any), 'antigravity');
  assert.equal(isAgy({ tool: 'antigravity' } as any), true);
  assert.ok(TOOL_FILTERS.includes('antigravity'));
  const mem = (o: Record<string, string>) => ({ getItem: (k: string) => o[k] ?? null, setItem: (k: string, v: string) => { o[k] = v; } });
  assert.equal(readToolFilter(mem({ [TOOL_FILTER_KEY]: 'antigravity' })), 'antigravity');
  assert.deepEqual(filterByTool([{ tool: 'antigravity' }, { tool: 'claude' }, {}] as any, 'antigravity'), [{ tool: 'antigravity' }]);
  assert.deepEqual(agyAvailability(null), { ok: false, reason: 'machine is offline' });
  assert.deepEqual(agyAvailability({ protocol: 5, tools: { antigravity: { installed: true } } }), { ok: false, reason: 'agent older than 0.14.0' });
  assert.deepEqual(agyAvailability({ protocol: 6, tools: { antigravity: { installed: true, cli: { installed: false } } } }), { ok: false, reason: 'agy CLI not installed (only the Antigravity app)' });
  assert.deepEqual(agyAvailability({ protocol: 6, tools: { antigravity: { installed: false, cli: { installed: false } } } }), { ok: false, reason: 'agy CLI not installed' });
  assert.deepEqual(agyAvailability({ protocol: 6, tools: { antigravity: { cli: { enabled: false, installed: true } } } }), { ok: false, reason: 'Antigravity sessions disabled in the agent config' });
  assert.deepEqual(agyAvailability({ protocol: 6, tools: { antigravity: { installed: true, cli: { enabled: true, installed: true, version: '1.4.12' } } } }), { ok: true, reason: null });
});

test('0.15.2: a tool badge on every session - claude, codex, gemini', async () => {
  const { TOOL_BADGE, TOOL_TITLE } = await import('../src/codex.ts');
  assert.deepEqual(TOOL_BADGE, { claude: 'claude', codex: 'codex', antigravity: 'gemini' });
  assert.equal(TOOL_TITLE.antigravity, 'Antigravity CLI (agy) session');
  assert.equal(TOOL_BADGE[sessionTool({})], 'claude', 'a session without a tool is Claude Code');
});

test('0.15.2: header chips - which sessions get dropdowns, shown values with pending changes, the sessions.set body', async () => {
  const { codexSettable, agySettable, codexChips, codexEfforts, codexSetBody, CODEX_FALLBACK_EFFORTS } = await import('../src/codex.ts');
  const info = { features: ['codex', 'codex-set'] };
  const own = { tool: 'codex', writable: true, managed: true } as any;
  assert.equal(codexSettable(own, info), true);
  assert.equal(codexSettable(own, { features: ['codex'] }), false, 'an older agent: plain chips');
  assert.equal(codexSettable({ ...own, managed: false, writable: false }, info), false, 'a foreign thread stays read-only');
  assert.equal(codexSettable({ ...own, stale: true }, info), false);
  assert.equal(codexSettable({ tool: 'claude', writable: true, managed: true } as any, info), false);
  assert.equal(agySettable({ tool: 'antigravity', writable: true, managed: true } as any), true);
  assert.equal(agySettable({ tool: 'antigravity', writable: true, managed: false } as any), false);
  assert.equal(agySettable({ tool: 'antigravity', writable: false, managed: true } as any), false);
  const c = codexChips({ model: 'gpt-a', configuredModel: 'gpt-a', effort: 'low', codex: { sandbox: 'read-only', approvalPolicy: 'on-request', pending: { sandbox: 'workspace-write' } } } as any);
  assert.deepEqual([c.model, c.effort, c.sandbox, c.approvalPolicy, [...c.pending]], ['gpt-a', 'low', 'workspace-write', 'on-request', ['sandbox']]);
  const models = [{ id: 'gpt-a', displayName: 'A', description: null, isDefault: true, hidden: false, defaultEffort: 'low', efforts: ['low', 'medium'] }, { id: 'gpt-b', displayName: 'B', description: null, isDefault: false, hidden: false, defaultEffort: 'high', efforts: ['high', 'xhigh'] }];
  assert.deepEqual(codexEfforts(models, 'gpt-b'), ['high', 'xhigh']);
  assert.deepEqual(codexEfforts(null, 'gpt-b'), CODEX_FALLBACK_EFFORTS);
  assert.deepEqual(codexSetBody(c, 'model', 'gpt-b', models).body, { model: 'gpt-b', effort: 'high' }, 'an unsupported effort moves to the new model default');
  assert.deepEqual(codexSetBody(c, 'model', 'gpt-a', models).body, { model: 'gpt-a' });
  assert.deepEqual(codexSetBody(c, 'approvalPolicy', 'never', models).body, { approvalPolicy: 'never' });
  const full = { ...c, sandbox: 'danger-full-access' };
  assert.deepEqual(codexSetBody(full, 'approvalPolicy', 'never', models).body, { approvalPolicy: 'never' });
  assert.deepEqual(codexSetBody({ ...c, approvalPolicy: 'never' }, 'sandbox', 'danger-full-access', models).body, { sandbox: 'danger-full-access' });
});

test('new Codex sessions prefer Astra 6.2 high over the provider low default', () => {
  const astra = { id: 'gpt-6.2-astra', displayName: 'Astra 6.2', description: '', hidden: false, isDefault: false, defaultEffort: 'low', efforts: ['low', 'high'] };
  assert.equal(defaultModel([{ ...astra, id: 'old', isDefault: true }, astra]), astra.id);
  assert.equal(defaultEffort(astra), 'high');
});

test('model and effort changes preserve existing full-access never-ask settings', async () => {
  const { codexSetBody } = await import('../src/codex.ts');
  const cur = { model: 'gpt-6-astra', effort: 'high', approvalPolicy: 'never', sandbox: 'danger-full-access', pending: new Set<string>() };
  assert.deepEqual(codexSetBody(cur, 'model', 'gpt-6.2-astra', null), { body: { model: 'gpt-6.2-astra' }, error: null });
  assert.deepEqual(codexSetBody(cur, 'effort', 'medium', null), { body: { effort: 'medium' }, error: null });
});

test('0.23.28: a picked model survives a model list refresh; only an untouched default follows the list', () => {
  const ids = ['gemini-4-neon-high', 'gemini-3.8-flash-low'];
  const def = () => 'gemini-3.8-flash-low';
  assert.equal(keepModel('gemini-4-neon-high', ['gemini-3.8-flash-low'], true, def), 'gemini-4-neon-high', 'picked, missing from a short list: kept');
  assert.equal(keepModel('gemini-4-neon-high', ids, false, def), 'gemini-4-neon-high', 'still listed: kept');
  assert.equal(keepModel('gemini-4-gone-low', ids, false, def), 'gemini-3.8-flash-low', 'remembered default that is gone: the list default');
  assert.equal(keepModel('gemini-4-neon-high', [], false, def), 'gemini-4-neon-high', 'a failed refresh changes nothing');
  assert.deepEqual(withSelected([{ id: 'a', displayName: 'A' }], 'x').map(m => m.id), ['x', 'a']);
  assert.deepEqual(withSelected([{ id: 'a', displayName: 'A' }], 'a').map(m => m.id), ['a']);
});
