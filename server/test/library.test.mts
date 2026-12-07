// Library view (0.19.0): sections, binding records derived from the node mappings, and the check that the records
// expand to exactly the places the deploy computes. Pure: armories are parsed from in-memory trees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArmory, computeDesired, LoadedArmory, TreeFile } from '../../agent/src/armory/model.mjs';
import { buildLibrary, deriveBindings, expandBindings, desiredPlaces, compareBindings } from '../src/armory/library.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skill = (name: string, body = 'text') => file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`);
const load = (name: string, files: TreeFile[]) => parseArmory({ name, node: 'mac', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files });
const NODES = ['mac', 'remote'];
const desiredOf = (armories: LoadedArmory[]) => Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories)]));
const nodes = NODES.map(name => ({ name, status: 'online' }));

const personal = () => load('me', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: NODES })),
  skill('both'), skill('mac-only'), skill('claude-only'), skill('no-codex-here'), skill('synced'),
  file('skills/claude-only/longhall.json', JSON.stringify({ tools: { only: ['claude'] } })),
  file('nodes/mac.json', JSON.stringify({ skills: ['both', 'mac-only', 'claude-only', 'no-codex-here', 'synced'] })),
  file('nodes/remote.json', JSON.stringify({ skills: ['both', 'no-codex-here'], tools: { codex: { skills: false } }, roles: ['ops'] })),
  file('roles/ops/ROLE.md', 'Run operations.'),
  file('roles/ops/longhall.json', JSON.stringify({ title: 'Ops', description: 'Runs operations', model: 'opus' })),
  file('roles/ops/skills/deploy-notes/SKILL.md', '---\nname: deploy-notes\ndescription: Notes\n---\n'),
]);
const team = () => load('acme', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] })),
  skill('team-skill'),
  file('nodes/mac.json', JSON.stringify({ directories: ['~/dev/acme/**'] })),
  file('nodes/remote.json', JSON.stringify({ directories: ['~/dev/acme/**'] })),
]);

test('bindings: one record per item, target and tool set, with its machines', () => {
  const b = deriveBindings([personal(), team()], NODES);
  const of = (name: string) => b.filter(x => x.item.name === name);
  assert.deepEqual(of('mac-only').map(x => x.machines), [['mac']]);
  assert.deepEqual(of('claude-only')[0].tools, ['claude']);
  // the same skill with different tools per machine is two records
  assert.deepEqual(of('both').map(x => [x.machines, x.tools]).sort((p, q) => String(p[0]).localeCompare(String(q[0]))), [[['mac'], ['claude', 'codex', 'antigravity']], [['remote'], ['claude', 'antigravity']]]);
  // a built-in skill name of a tool is not delivered to that tool
  assert.deepEqual(of('synced')[0].tools, ['codex', 'antigravity']);
  const t = of('team-skill')[0];
  assert.deepEqual(t.target, { type: 'directories', globs: ['~/dev/acme/**'] });
  assert.deepEqual(t.tools, ['claude']);
  assert.deepEqual(t.machines, ['mac', 'remote']);
  assert.deepEqual(of('ops').map(x => x.machines), [['mac', 'remote']]); // mac: no "roles" key = all
  assert.ok(b.every(x => /^b_[0-9a-f]{8}$/.test(x.id)));
  assert.equal(new Set(b.map(x => x.id)).size, b.length);
});

test('check: the records expand to exactly what the deploy computes', () => {
  const armories = [personal(), team()];
  const lib = buildLibrary({ armories, desired: desiredOf(armories), nodes });
  assert.deepEqual(lib.check.differences, []);
  assert.equal(lib.check.ok, true);
  assert.ok(lib.check.places > 10);
});

test('check: a record that is wrong in any direction is reported', () => {
  const armories = [personal()];
  const wanted = desiredPlaces(desiredOf(armories), armories);
  const b = deriveBindings(armories, NODES);
  const without = b.filter(x => x.item.name !== 'mac-only');
  const missing = compareBindings(expandBindings(without, armories), wanted);
  assert.equal(missing.ok, false);
  assert.ok(missing.differences.every(d => d.kind === 'missing' && d.name === 'mac-only'));
  const extra = b.map(x => x.item.name === 'mac-only' ? { ...x, machines: ['mac', 'remote'] } : x);
  assert.ok(compareBindings(expandBindings(extra, armories), wanted).differences.some(d => d.kind === 'extra' && d.node === 'remote'));
  const changed = expandBindings(b, armories);
  changed.set('mac|claude|both', 'me:other');
  assert.deepEqual(compareBindings(changed, wanted).differences, [{ node: 'mac', place: 'claude', name: 'both', kind: 'changed' }]);
});

test('sections: private first, roles with their skills, copies in project folders, project-only skills', () => {
  const armories = [team(), personal()];
  const hash = armories[1].skills.both.hash;
  const projects = { projects: [{ id: 'p1', name: 'App', cells: {
    mac: { state: 'ok', path: '~/dev/app', agentsFolder: null,
      skills: { both: { hash, git: 'clean' }, local: { hash: 'h1', description: 'Local one', git: 'untracked' } },
      agents: { both: { hash: 'other', git: 'clean' }, 'mac-only': { hash: 'x', git: 'clean', link: 'claude' } } },
    remote: { state: 'offline', path: '~/dev/app' },
  } }] };
  const lib = buildLibrary({ armories, desired: desiredOf(armories), nodes, projects });
  assert.deepEqual(lib.sections.map(s => [s.id, s.title, s.kind]), [['me', 'Private', 'private'], ['acme', 'acme', 'team']]);
  const me = lib.sections[0];
  assert.deepEqual(me.roles.map(r => [r.name, r.title, r.skills]), [['ops', 'Ops', ['deploy-notes']]]);
  const both = me.skills.find(s => s.name === 'both')!;
  assert.deepEqual(both.copies.map(c => [c.dir, c.state]), [['claude', 'same'], ['agents', 'differs']]);
  assert.equal(me.skills.find(s => s.name === 'mac-only')!.copies[0].state, 'link');
  assert.equal(both.bindings.length, 2);
  assert.deepEqual(lib.inProjects.map(p => [p.name, p.skills.map(s => s.name)]), [['App', ['local']]]);
  assert.equal(lib.inProjects[0].skills[0].description, 'Local one');
});

test('a link of the whole .agents/skills folder is not counted as a second copy', () => {
  const armories = [personal()];
  const hash = armories[0].skills.both.hash;
  const projects = { projects: [{ id: 'p1', name: 'App', cells: { mac: { state: 'ok', path: '~/dev/app', agentsFolder: 'claude', skills: { both: { hash, git: 'clean' } }, agents: { both: { hash, git: 'clean' } } } } }] };
  const lib = buildLibrary({ armories, desired: desiredOf(armories), nodes, projects });
  assert.deepEqual(lib.sections[0].skills.find(s => s.name === 'both')!.copies.map(c => c.dir), ['claude']);
});
