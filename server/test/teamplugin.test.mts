// Team plugin and bindings.json (0.23.0): a team skill with a binding of target "all" or "project" (mode link or
// repo) on a node is delivered by its bindings and never also through the team plugin of a team mapped to
// directories. 0.23.1: the plugin carries a team skill or role only when a stored "directories" record of it lists the
// node; an unbound one is not delivered (one summarising note per team and node). The library checks agree with that.
// Pure: in-memory armories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArmory, computeDesired, LoadedArmory, TreeFile, Binding } from '../../agent/src/armory/model.mjs';
import { buildLibrary, deriveBindings, BindingsSource } from '../src/armory/library.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skill = (name: string, body = 'text') => file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`);
const load = (name: string, files: TreeFile[]) => parseArmory({ name, node: 'alpha', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files });
const NODES = ['alpha', 'beta'];
const nodes = NODES.map(name => ({ name, status: 'online' }));
const PID = 'example.com/acme/app';

const me = () => load('me', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: NODES })),
  skill('notes'),
  file('nodes/alpha.json', JSON.stringify({ skills: ['notes'] })),
  file('nodes/beta.json', JSON.stringify({ skills: [] })),
]);
const acme = (extra: string[] = []) => load('acme', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] })),
  skill('code-review'),
  ...extra.map(n => skill(n)),
  file('nodes/alpha.json', JSON.stringify({ directories: ['~/dev/acme-only/**'] })),
]);
const plugin = (d: ReturnType<typeof computeDesired>) => {
  const dir = d.dirs.find(x => x.rel === 'marketplaces/acme');
  return !dir ? [] : [...new Set(dir.files.map(f => f.path.match(/^plugins\/acme\/skills\/([^/]+)\/SKILL\.md$/)?.[1]).filter(Boolean) as string[])].sort();
};
const bind = (id: string, name: string, target: any, machines = ['alpha']): Binding => ({ id, item: { section: 'acme', kind: 'skill', name }, target, machines, tools: ['claude', 'codex', 'antigravity'] });

test('a team skill added after "Use bindings.json" with only a repo-mode project binding: zero differences, not in the team plugin', () => {
  // init: the file derived from the mappings (code-review reaches the team plugin: a stored "directories" record)
  const records: Binding[] = deriveBindings([me(), acme()], NODES);
  assert.ok(records.some(b => b.item.name === 'code-review' && b.target.type === 'directories'));
  // Connect to library: legacy is added to the team section with only a project binding in mode repo
  records.push(bind('b_0000000d', 'legacy', { type: 'project', project: PID, mode: 'repo' }));
  const armories = [me(), acme(['legacy'])];
  const desired = Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories, { bindings: records })]));
  assert.deepEqual(plugin(desired.alpha), ['code-review'], 'a skill kept in a repository is not delivered through the team plugin');
  const src: BindingsSource = { source: 'bindings', reason: null, armory: 'me', present: true, records, errors: [], notes: [] };
  const desiredMappings = Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories)]));
  const lib = buildLibrary({ armories, desired, desiredMappings, bindings: src, nodes });
  assert.deepEqual(lib.check.differences, []);
  assert.equal(lib.check.ok, true);
  assert.equal(lib.check.stored!.ok, true);
});

test('what the team plugin delivers with bindings.json: (a) no binding, (b) all, (c) project link, (d) project repo; per node', () => {
  const DIRS = { type: 'directories', globs: ['~/dev/acme-only/**'] };
  const records: Binding[] = [
    // 0.23.1: the plugin carries only skills with a "directories" record for the node (as the init writes them)
    bind('b_000000a1', 'code-review', DIRS),
    bind('b_000000a2', 'b-all', DIRS), bind('b_000000a3', 'c-link', DIRS), bind('b_000000a4', 'e-beta', DIRS),
    bind('b_000000b1', 'b-all', { type: 'all' }),
    bind('b_000000c1', 'c-link', { type: 'project', project: PID, mode: 'link' }),
    bind('b_000000d1', 'd-repo', { type: 'project', project: PID, mode: 'repo' }),
    // a binding of another machine does not take the skill out of the plugin on alpha
    bind('b_000000e1', 'e-beta', { type: 'project', project: PID, mode: 'link' }, ['beta']),
  ];
  const armories = [me(), acme(['a-none', 'b-all', 'c-link', 'd-repo', 'e-beta'])];
  const d = computeDesired('alpha', armories, { bindings: records });
  assert.deepEqual(plugin(d), ['code-review', 'e-beta']);
  assert.ok(d.notes.includes('team skill acme/a-none is not bound to this machine: not delivered (bind it in Armory > Library)'), d.notes.join('\n'));
  // (b) is a global skill now, the others are not
  assert.deepEqual(d.tools!.claude.skills.map(s => s.name).filter(n => n !== 'notes'), ['b-all']);
  // without bindings.json the plugin carries every team skill, as before
  assert.deepEqual(plugin(computeDesired('alpha', armories)), ['a-none', 'b-all', 'c-link', 'code-review', 'd-repo', 'e-beta']);
  // the library check agrees with that deploy (a-none has no record at all: no place, not missing)
  const desired = Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories, { bindings: records })]));
  const src: BindingsSource = { source: 'bindings', reason: null, armory: 'me', present: true, records, errors: [], notes: [] };
  const lib = buildLibrary({ armories, desired, desiredMappings: Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories)])), bindings: src, nodes });
  assert.deepEqual(lib.check.differences, []);
  // compared with the node mappings the plugin's content changes (b, c, d left it): reported by the delivery check only
  assert.deepEqual(lib.check.delivery!.differences.filter(x => x.place === 'dir'), [{ node: 'alpha', place: 'dir', name: 'marketplaces/acme', kind: 'changed' }]);
});

// ---------- 0.23.1: unbound team skills and roles are not delivered by the team plugin ----------

const DIRS = { type: 'directories' as const, globs: ['~/dev/acme-only/**'] };
const acmeR = (skills: string[], roles: string[]) => load('acme', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] })),
  file('rules/common.md', 'Team rule.'),
  ...skills.map(n => skill(n)),
  ...roles.flatMap(r => [file(`roles/${r}/ROLE.md`, `Role ${r}.`), file(`roles/${r}/skills/kit/SKILL.md`, `---\nname: kit\ndescription: Kit of ${r}\n---\n\nKit.\n`)]),
  file('nodes/alpha.json', JSON.stringify({ directories: ['~/dev/acme-only/**'] })),
  file('nodes/beta.json', JSON.stringify({ directories: ['~/dev/acme-only/**'] })),
]);
const rec = (id: string, kind: 'skill' | 'role', name: string, target: any, machines = ['alpha']): Binding => ({ id, item: { section: 'acme', kind, name }, target, machines, tools: kind === 'role' ? ['claude', 'codex', 'antigravity'] : ['claude'] });
const teamSkills = (d: ReturnType<typeof computeDesired>) => plugin(d).filter(n => !n.endsWith('-kit'));
const pluginRoles = (d: ReturnType<typeof computeDesired>) => {
  const dir = d.dirs.find(x => x.rel === 'marketplaces/acme');
  // a role's skill copies sit in the plugin as skills/<role>-<skill>
  return !dir ? [] : dir.files.map(f => f.path.match(/^plugins\/acme\/skills\/([^/]+)-kit\/SKILL\.md$/)?.[1]).filter(Boolean).sort() as string[];
};
const libFor = (armories: LoadedArmory[], team: Binding[]) => {
  // the personal skill as the mappings deliver it (so the delivery check compares the team plugin only)
  const records = [...team, { id: 'b_000001ff', item: { section: 'me', kind: 'skill' as const, name: 'notes' }, target: { type: 'all' as const }, machines: ['alpha'], tools: ['claude', 'codex', 'antigravity'] }];
  const desired = Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories, { bindings: records })]));
  const src: BindingsSource = { source: 'bindings', reason: null, armory: 'me', present: true, records, errors: [], notes: [] };
  return { desired, lib: buildLibrary({ armories, desired, desiredMappings: Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories)])), bindings: src, nodes }) };
};

test('0.23.1: bound for the node (all): not in the plugin, delivered by the binding (skill and role)', () => {
  const armories = [me(), acmeR(['release-notes'], ['reviewer'])];
  const records = [
    rec('b_00000101', 'skill', 'release-notes', DIRS), rec('b_00000102', 'role', 'reviewer', DIRS),
    rec('b_00000103', 'skill', 'release-notes', { type: 'all' }), rec('b_00000104', 'role', 'reviewer', { type: 'all' }),
  ];
  const { desired, lib } = libFor(armories, records);
  assert.deepEqual(teamSkills(desired.alpha), []);
  assert.deepEqual(pluginRoles(desired.alpha), []);
  assert.ok(desired.alpha.tools!.claude.skills.some(s => s.name === 'release-notes' && s.armory === 'acme'));
  assert.ok(desired.alpha.dirs.some(x => x.rel === 'roles/reviewer' && x.armory === 'acme'));
  assert.ok(!desired.alpha.notes.some(n => n.includes('not bound to this machine')));
  assert.equal(lib.check.stored!.count, 0, JSON.stringify(lib.check.stored));
  assert.equal(lib.check.mappings!.count, 0);
});

test('0.23.1: unbound with a stored "directories" record for the node: in the plugin (skill and role)', () => {
  const armories = [me(), acmeR(['release-notes'], ['reviewer'])];
  const records = [rec('b_00000201', 'skill', 'release-notes', DIRS, ['alpha', 'beta']), rec('b_00000202', 'role', 'reviewer', DIRS, ['alpha', 'beta'])];
  const { desired, lib } = libFor(armories, records);
  for (const n of NODES) {
    assert.deepEqual(teamSkills(desired[n]), ['release-notes']);
    assert.deepEqual(pluginRoles(desired[n]), ['reviewer']);
    assert.ok(!desired[n].notes.some(x => x.includes('not bound to this machine')));
  }
  assert.equal(lib.check.stored!.count, 0);
  assert.equal(lib.check.mappings!.count, 0);
  // the same content as the node mappings deliver: nothing changes on the machines
  assert.equal(lib.check.delivery!.count, 0, JSON.stringify(lib.check.delivery));
});

test('0.23.1: unbound without a record for the node: not delivered, one note per team and node, checks at zero', () => {
  const armories = [me(), acmeR(['release-notes', 's2', 's3', 's4', 's5', 's6'], ['reviewer'])];
  // only beta has records (release-notes, reviewer); alpha has none at all
  const records = [rec('b_00000301', 'skill', 'release-notes', DIRS, ['beta']), rec('b_00000302', 'role', 'reviewer', DIRS, ['beta'])];
  const { desired, lib } = libFor(armories, records);
  assert.deepEqual(teamSkills(desired.alpha), []);
  assert.deepEqual(pluginRoles(desired.alpha), []);
  // the plugin still carries the team's rules on alpha
  assert.ok(desired.alpha.dirs.find(x => x.rel === 'marketplaces/acme')!.files.some(f => f.path === 'plugins/acme/rules.md'));
  const held = desired.alpha.notes.filter(n => n.includes('not bound to this machine'));
  assert.deepEqual(held, ['7 team skills and roles of acme are not bound to this machine: not delivered (skill release-notes, skill s2, skill s3, skill s4, skill s5 and 2 more; bind them in Armory > Library)']);
  // beta: the bound ones are in the plugin, the rest is summed up in one note
  assert.deepEqual(teamSkills(desired.beta), ['release-notes']);
  assert.deepEqual(pluginRoles(desired.beta), ['reviewer']);
  assert.deepEqual(desired.beta.notes.filter(n => n.includes('not bound to this machine')), ['5 team skills and roles of acme are not bound to this machine: not delivered (skill s2, skill s3, skill s4, skill s5, skill s6; bind them in Armory > Library)']);
  // a team section item delivered nowhere has no places and no bindings; no check counts it as missing
  assert.equal(lib.check.stored!.count, 0, JSON.stringify(lib.check.stored));
  assert.equal(lib.check.mappings!.count, 0);
  assert.deepEqual(lib.check.differences, []);
  const sec = lib.sections.find(s => s.id === 'acme')!;
  assert.deepEqual(sec.skills.find(s => s.name === 's6')!.bindings, []);
  // compared with the node mappings, the team plugin's content changes (the mappings would hand them out)
  assert.ok(lib.check.delivery!.differences.every(x => x.place === 'dir' && x.name === 'marketplaces/acme'));
});

test('0.23.1: one unbound team role alone gets the single-item note', () => {
  const armories = [me(), acmeR(['release-notes'], ['reviewer'])];
  const d = computeDesired('alpha', armories, { bindings: [rec('b_00000401', 'skill', 'release-notes', DIRS)] });
  assert.deepEqual(teamSkills(d), ['release-notes']);
  assert.deepEqual(pluginRoles(d), []);
  assert.ok(d.notes.includes('team role acme/reviewer is not bound to this machine: not delivered (bind it in Armory > Library)'), d.notes.join('\n'));
});

test('0.23.1: node mappings as the source: every team skill and role in the plugin, no note', () => {
  const armories = [me(), acmeR(['release-notes', 's2'], ['reviewer'])];
  const d = computeDesired('alpha', armories);
  assert.deepEqual(teamSkills(d), ['release-notes', 's2']);
  assert.deepEqual(pluginRoles(d), ['reviewer']);
  assert.ok(!d.notes.some(n => n.includes('not bound to this machine')));
});

test('0.23.1: "Use bindings.json" keeps what the plugin delivered (derived "directories" records) with zero differences', () => {
  const armories = [me(), acmeR(['release-notes'], ['reviewer'])];
  const records = deriveBindings(armories, NODES);
  assert.ok(records.some(b => b.item.kind === 'role' && b.item.name === 'reviewer' && b.target.type === 'directories' && b.machines.join() === 'alpha,beta'));
  const { desired, lib } = libFor(armories, records);
  assert.deepEqual(teamSkills(desired.alpha), ['release-notes']);
  assert.deepEqual(pluginRoles(desired.alpha), ['reviewer']);
  assert.equal(lib.check.stored!.count, 0);
  assert.equal(lib.check.delivery!.count, 0);
});
