// Armory agents (0.27.0), the hub's pure part: library sections list agents with the fields of a skill plus errors,
// binding records of kind agent expand to the places the deploy renders (node|<tool>|agent:<name>) so the check stays
// exact, binding operations treat an agent like a skill (tool switches, project modes, longhall.json exclusions),
// pending keys agent:<section>/<name> for every agent item id and project place, and the automatic deploy takes agent
// changes. Armories are parsed from in-memory trees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArmory, computeDesired, LoadedArmory, TreeFile, filesHash } from '../../agent/src/armory/model.mjs';
import { buildLibrary, expandBindings, desiredPlaces, compareBindings, deliveryPlaces, mirrorEdits, agentPlaceKey } from '../src/armory/library.mjs';
import { applyBindingOps, defaultTools, libraryKeyOf, isAgentPlace, AGENT_PROJECT_DIRS } from '../src/armory/libedit.mjs';
import { autoEligible } from '../src/armory/armorysvc.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const agentMd = (name: string, extra = '') => `---\nname: ${name}\ndescription: Reviews ${name}\n${extra}---\n\nYou review code.\n`;
const load = (name: string, files: TreeFile[]) => parseArmory({ name, node: 'mac', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files });
const NODES = ['mac', 'remote'];
const personal = () => load('me', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: NODES })),
  file('skills/notes/SKILL.md', '---\nname: notes\ndescription: Notes\n---\n\nnotes\n'),
  file('agents/reviewer/AGENT.md', agentMd('reviewer', 'tools: Read, Grep\n')),
  file('agents/reviewer/longhall.json', JSON.stringify({ codex: { model: 'gpt-5.5' }, source: { type: 'project', hash: 'h', at: '2026-12-08T00:00:00Z', by: 'me', project: 'example.com/acme/app' } })),
  file('agents/claude-only/AGENT.md', agentMd('claude-only')),
  file('agents/claude-only/longhall.json', JSON.stringify({ tools: { only: ['claude'] } })),
  file('agents/browser/AGENT.md', agentMd('browser')),
  file('agents/broken/AGENT.md', 'no frontmatter\n'),
  file('nodes/mac.json', JSON.stringify({ skills: ['notes'] })),
  file('nodes/remote.json', JSON.stringify({ skills: [] })),
]);
const ALL = ['claude', 'codex', 'antigravity'];
const rec = (id: string, name: string, machines: string[], tools = ALL, target: any = { type: 'all' }) => ({ id, item: { section: 'me', kind: 'agent' as const, name }, target, machines, tools });
const skillRec = { id: 'b_00000009', item: { section: 'me', kind: 'skill' as const, name: 'notes' }, target: { type: 'all' as const }, machines: ['mac'], tools: ALL };

test('library sections: agents with the fields of a skill plus errors; bindings named per agent', () => {
  const me = personal();
  const records = [skillRec, rec('b_00000001', 'reviewer', ['mac']), rec('b_00000002', 'reviewer', ['remote'], ['claude'], { type: 'project', project: 'example.com/acme/app', mode: 'repo' })];
  const desired = Object.fromEntries(NODES.map(n => [n, computeDesired(n, [me], { bindings: records })]));
  const l = buildLibrary({ armories: [me], desired, desiredMappings: Object.fromEntries(NODES.map(n => [n, computeDesired(n, [me])])), nodes: NODES.map(name => ({ name, status: 'online' })),
    bindings: { source: 'bindings', reason: null, armory: 'me', present: true, records, errors: [], notes: [] } });
  const agents = l.sections[0].agents;
  assert.deepEqual(agents.map((a: any) => a.name), ['broken', 'browser', 'claude-only', 'reviewer']);
  const r = agents.find((a: any) => a.name === 'reviewer')!;
  assert.deepEqual(Object.keys(r).sort(), ['bindings', 'copies', 'description', 'errors', 'files', 'hash', 'name', 'source']);
  assert.deepEqual([r.description, r.files, r.bindings, r.copies, r.errors], ['Reviews reviewer', 1, ['b_00000001', 'b_00000002'], [], []]);
  assert.equal(r.hash, filesHash([file('AGENT.md', agentMd('reviewer', 'tools: Read, Grep\n'))]));
  assert.equal(r.source.project, 'example.com/acme/app');
  assert.ok(agents.find((a: any) => a.name === 'broken')!.errors.length, 'an agent without frontmatter lists why it is not delivered');
  // the skill entry keeps its shape (agents add a key to the section, nothing else)
  assert.deepEqual(Object.keys(l.sections[0].skills[0]).sort(), ['bindings', 'copies', 'description', 'files', 'hash', 'name', 'source']);
  // the stored records expand to exactly what the deploy renders: the check is exact with agents
  assert.equal(l.check.ok, true, JSON.stringify(l.check.differences));
  // between the two sources the agent places are what changes (the node mappings never deliver agents)
  const miss = l.check.delivery!.differences.filter((d: any) => d.name.startsWith('agent:'));
  assert.deepEqual(miss.map((d: any) => `${d.node}|${d.place}|${d.name}|${d.kind}`).sort(), ['mac|antigravity|agent:reviewer|extra', 'mac|claude|agent:reviewer|extra', 'mac|codex|agent:reviewer|extra']);
});

test('places: node|<tool>|agent:<name> only for the tools the deploy renders an agent for', () => {
  const me = personal();
  const records = [rec('b_00000001', 'claude-only', ['mac']), rec('b_00000002', 'browser', ['mac']), rec('b_00000003', 'broken', ['mac']), rec('b_00000004', 'reviewer', ['remote'], ['codex'])];
  const exp = expandBindings(records, [me]);
  assert.deepEqual([...exp.keys()].sort(), ['mac|claude|agent:browser', 'mac|claude|agent:claude-only', 'mac|codex|agent:browser', 'remote|codex|agent:reviewer']);
  assert.equal(exp.get(agentPlaceKey('remote', 'codex', 'reviewer')), `me:${me.agents.reviewer.hash}`);
  const desired = Object.fromEntries(NODES.map(n => [n, computeDesired(n, [me], { bindings: records })]));
  assert.equal(compareBindings(exp, desiredPlaces(desired, [me])).ok, true);
  const dp = deliveryPlaces(desired);
  assert.equal(dp.get('remote|codex|agent:reviewer'), `me:${desired.remote.tools!.codex.agents!.find(x => x.name === 'reviewer')!.contentHash}`);
  // a project target is delivered into checkouts, not into these places
  assert.equal(expandBindings([rec('b_00000005', 'reviewer', ['mac'], ALL, { type: 'project', project: 'p', mode: 'link' })], [me]).size, 0);
});

test('rollback mirror: a note that an older hub refuses agent bindings', () => {
  const me = personal();
  const r = mirrorEdits(me, [skillRec, rec('b_00000001', 'reviewer', ['mac'])], NODES);
  assert.ok(r.notes.some(n => /agents have no node list - a hub before 0\.27\.0 refuses this bindings\.json \(BAD_BINDINGS\)/.test(n)), r.notes.join('\n'));
  assert.ok(!mirrorEdits(me, [skillRec], NODES).notes.some(n => /agents/.test(n)));
});

test('binding operations: kind agent like a skill (set, tool, mode, add), its longhall.json and missing agents refused', () => {
  const me = personal();
  const env = { armories: [me], machines: NODES, projects: new Set(['example.com/acme/app']) };
  const it = { section: 'me', kind: 'agent', name: 'reviewer' };
  const r1 = applyBindingOps({ version: 1, bindings: [] }, [{ op: 'set', item: it, target: { type: 'all' }, machine: 'mac', on: true }], env);
  assert.deepEqual(r1.errors, []);
  assert.deepEqual(r1.data.bindings.map((b: any) => [b.item.kind, b.item.name, b.target.type, b.machines, b.tools]), [['agent', 'reviewer', 'all', ['mac'], ALL]]);
  const r2 = applyBindingOps(r1.data, [{ op: 'tool', item: it, tool: 'antigravity', on: false }, { op: 'set', item: it, target: { type: 'project', project: 'example.com/acme/app', mode: 'repo' }, machine: 'remote', on: true }, { op: 'mode', item: it, project: 'example.com/acme/app', mode: 'link' }], env);
  assert.deepEqual(r2.errors, []);
  assert.deepEqual(r2.data.bindings.map((b: any) => [b.target.type, b.target.mode ?? null, b.machines, b.tools]), [['all', null, ['mac'], ['claude', 'codex']], ['project', 'link', ['remote'], ['claude', 'codex']]]);
  const co = { section: 'me', kind: 'agent', name: 'claude-only' };
  assert.deepEqual(defaultTools(co as any, [me]), ['claude']);
  assert.deepEqual(defaultTools({ section: 'me', kind: 'agent', name: 'reviewer' }, [me]), ALL);
  const r3 = applyBindingOps({ version: 1, bindings: [] }, [{ op: 'set', item: co, target: { type: 'all' }, machine: 'mac', on: true }], env);
  assert.deepEqual(r3.data.bindings[0].tools, ['claude']);
  const r4 = applyBindingOps(r3.data, [{ op: 'tool', item: co, tool: 'codex', on: true }], env);
  assert.deepEqual(r4.errors, ['ops[0]: agents/claude-only/longhall.json excludes codex - change the agent\'s tools there first']);
  const r5 = applyBindingOps({ version: 1, bindings: [] }, [{ op: 'add', binding: { item: { section: 'me', kind: 'agent', name: 'ghost' }, target: { type: 'all' }, machines: ['mac'], tools: ['claude'] } }], env);
  assert.deepEqual(r5.errors, ['ops[0]: section me has no agent "ghost"']);
  const r6 = applyBindingOps({ version: 1, bindings: [] }, [{ op: 'set', item: { section: 'me', kind: 'agents', name: 'x' }, target: { type: 'all' }, machine: 'mac', on: true }], env);
  assert.deepEqual(r6.errors, ['ops[0]: item.kind: "skill", "role" or "agent"']);
});

test('pending keys: agent:<section>/<name> for agent item ids and agent project places; automatic deploy takes agents', () => {
  const sec = (tool: string, name: string) => (name === 'reviewer' ? 'me' : null);
  const none = () => null;
  for (const item of ['agent:reviewer', 'codex-agent:reviewer', 'antigravity-agent:reviewer']) assert.equal(libraryKeyOf({ item }, none, none, sec), 'agent:me/reviewer', item);
  assert.equal(libraryKeyOf({ item: 'agent:ghost' }, none, none, sec), null);
  assert.deepEqual(AGENT_PROJECT_DIRS, ['.claude/agents', '.codex/agents', '.agents/agents']);
  for (const dir of AGENT_PROJECT_DIRS) assert.equal(libraryKeyOf({ item: `project:p|${dir}/reviewer.md|main`, kind: 'library-project', place: { section: 'me', name: 'reviewer', dir } }, none, none), 'agent:me/reviewer');
  // a skill of the same name in .agents/skills stays a skill
  assert.equal(libraryKeyOf({ item: 'project:p|.agents/skills/reviewer|main', kind: 'library-project', place: { section: 'me', name: 'reviewer', dir: '.agents/skills' } }, none, none), 'skill:me/reviewer');
  assert.equal(isAgentPlace({ dir: '.claude/skills', kind: 'agent' }), true);
  assert.equal(isAgentPlace({ dir: '.claude/skills', kind: 'link' }), false);
  for (const kind of ['agent', 'codexAgent', 'antigravityAgent']) assert.equal(autoEligible({ item: 'x', kind, action: 'update' }), true, kind);
  assert.equal(autoEligible({ item: 'agent:x', kind: 'agent', action: 'drift' }), false);
});
