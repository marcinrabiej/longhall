// Disposable UI fixture: no real coding tools, accounts, sessions or configuration.
import { mobileFixture } from './mobile-fixture.mjs';
import { normalizeCodex } from '../../agent/src/codex/rollout.mjs';
const port = Number(process.env.LONGHALL_MOBILE_TEST_PORT);
if (!Number.isInteger(port) || port < 1024) throw new Error('Use the isolated follow-up runner.');
const f = await mobileFixture(port);
f.fa.perms = [];
f.fa.info = { name: 'test-node', protocol: 7, agentVersion: '0.18.6', features: ['codex', 'codex-role', 'codex-set', 'codex-control', 'codex-images'], tools: { codex: { installed: true, enabled: true } } };
f.hub.get('test-node').conn.info = f.fa.info;
f.fa.roles = ['jarl', 'worker'].map(name => ({ name, displayName: name, description: name, hasRolePrompt: true, skills: [], source: 'builtin' }));
const template = f.fa.sessions[0];
f.fa.sessions = [
  { id: 'cx-working', tool: 'codex', state: 'working' },
  { id: 'jarl-first', tool: 'codex', state: 'working', role: 'jarl' },
  { id: 'jarl-next', tool: 'codex', state: 'idle', role: 'jarl' },
  { id: 'cx-approval', tool: 'codex', state: 'permission', dialog: { kind: 'permission', question: 'Synthetic approval' } },
  { id: 'agy-idle', tool: 'antigravity', state: 'idle' },
  { id: 'agy-permission', tool: 'antigravity', state: 'permission', dialog: { id: 'synthetic-agy-permission', kind: 'permission', question: 'Read the attached image?', text: 'Read the attached image?', options: [{ key: '1', label: 'Allow once' }, { key: '2', label: 'Deny' }] }, agy: { permissionChoices: [{ decision: 'yes', key: '1', label: 'Allow once' }, { decision: 'no', key: '2', label: 'Deny' }] } },
  { id: 'agy-working', tool: 'antigravity', state: 'working' },
  { id: 'cx-foreign', tool: 'codex', state: 'working', managed: false, writable: false },
  { id: 'claude-managed', tool: 'claude', state: 'idle' },
  { id: 'claude-adopted', tool: 'claude', state: 'idle', adopted: true },
  ...[1440, 320].flatMap(width => [
    { id: `cx-questions-${width}`, tool: 'codex', state: 'working' },
    { id: `cx-unknown-${width}`, tool: 'codex', state: 'working' },
    { id: `cx-queued-${width}`, tool: 'codex', state: 'permission', dialog: { kind: 'permission', question: 'Synthetic approval' } },
  ]),
].map(o => ({ ...template, ...o, sessionId: o.id, name: o.id, lastActivity: new Date().toISOString(), writable: o.writable ?? true, managed: o.managed ?? true, recipe: o.managed === false ? null : { tool: o.tool, cwd: template.cwd, name: o.id, adopted: o.adopted || false, role: 'role' in o ? o.role : undefined }, ...(o.tool === 'codex' ? { tmux: null, codex: { owner: o.managed === false ? 'desktop' : 'longhall', loaded: true } } : {}) }));
f.db.kvSet('pins', ['test-node/cx-working', 'test-node/jarl-first']);
const histories = new Map<string, any[]>();
const history = (sid: string) => {
  if (!histories.has(sid)) histories.set(sid, sid.startsWith('cx-') ? [
    normalizeCodex({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: `call_scope_${sid}`, delivery: 'async', phase: 'final_answer', content: [{ type: 'Text', text: 'Which scope?' }], questions: [{ title: 'Which scope? Choose the work to perform on this disposable example.', options: ['Local checks only. Keep services running.', 'Defer all changes.'] }, { title: 'Any constraints?', options: null }] } } }, 1),
    normalizeCodex({ type: 'response_item', payload: { type: 'function_call_output', call_id: `call_scope_${sid}`, output: '{"accepted":true}' } }, 2),
    { line: 3, type: 'assistant', blocks: [{ kind: 'text', text: 'Synthetic answer with references.\n\n<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[example context]\n</citation_entries>\n<rollout_ids>\nsynthetic-rollout\n</rollout_ids>\n</oai-mem-citation>' }] },
  ] : []);
  return histories.get(sid)!;
};
f.fa.handlers['sessions.history'] = p => {
  const entries = history(p.sessionId).filter(e => !p.afterLine || e.line > p.afterLine);
  return { sessionId: p.sessionId, entries, nextLine: history(p.sessionId).length + 1, totalLines: history(p.sessionId).length };
};
f.fa.handlers['sessions.usage'] = p => {
  if (p.sessionId.startsWith('claude-')) return { sessionId: p.sessionId, ...f.fa.usage };
  const agy = p.sessionId.startsWith('agy-');
  const costs = [{ model: agy ? 'gemini-4-argon-high' : 'gpt-6-astra', input: 300000, cached: 250000, write: 0, output: 1000, prompt: 300000, requests: 1, estimatedModel: agy }];
  return { sessionId: p.sessionId, tool: agy ? 'antigravity' : 'codex', ...(agy ? { agy: { tokens: { input: 300000, cacheRead: 250000, output: 1000, total: 301000 }, modelSteps: 1, costs } } : { codex: { total: { input: 300000, cachedInput: 250000, output: 1000, total: 301000 }, requests: 1, costs } }) };
};
f.fa.handlers['sessions.upload'] = p => ({ ok: true, path: `/synthetic/uploads/${p.sessionId}.png` });
f.fa.handlers['sessions.send'] = p => {
  const s = f.fa.sessions.find(x => x.sessionId === p.sessionId)!;
  if (s.dialog) throw Object.assign(new Error('Waiting for a decision'), { code: -32011 });
  if (p.text === 'REJECT_STEER') throw Object.assign(new Error('Codex rejected the follow-up: turn ended'), { code: -32001 });
  if (p.text === 'UNKNOWN_STEER') throw Object.assign(new Error('unknown delivery outcome'), { code: -32008 });
  if (p.text.startsWith('Answer to Codex question ')) {
    const entries = history(p.sessionId);
    entries.push({ line: entries.length + 1, type: 'user', blocks: [{ kind: 'text', text: p.text }] });
  }
  return { ok: true, ...(s.tool === 'codex' && s.state === 'working' ? { steered: true } : { turnId: 'synthetic-turn' }) };
};
f.fa.handlers['sessions.set'] = p => {
  const s = f.fa.sessions.find(x => x.sessionId === p.sessionId)!;
  s.recipe.role = p.role;
  f.fa.notify('session.state', { sessionId: s.sessionId });
  return { changed: { role: p.role }, needsRestart: true, note: 'Role saved. Routing changes now; instructions accompany the next new turn. Restart separately to retain them through compaction.' };
};
f.fa.handlers['sessions.restart'] = p => ({ started: true, changes: p.changes });
console.log('Disposable follow-up hub ready');
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, async () => { await f.close(); process.exit(0); });
