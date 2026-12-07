// Role skill references (0.23.0) in the library view: every role reports its skills (library references, repo
// references, copies) with whether they exist, their hash, and per machine whether the deploy delivers the same skill
// globally there already ("loaded once") or the skill comes only with the role. Pure: armories from in-memory trees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArmory, computeDesired, LoadedArmory, TreeFile } from '../../agent/src/armory/model.mjs';
import { buildLibrary, deriveBindings } from '../src/armory/library.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skill = (name: string, body = 'text') => file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`);
const load = (name: string, files: TreeFile[]) => parseArmory({ name, node: 'alpha', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files });
const NODES = ['alpha', 'beta'];
const nodes = NODES.map(name => ({ name, status: 'online' }));
const desiredOf = (armories: LoadedArmory[]) => Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories)]));

const me = () => load('me', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: NODES })),
  skill('drafts'), skill('release-notes'), skill('only-role'),
  // drafts and release-notes are global skills on both machines; only-role is not global anywhere
  file('nodes/alpha.json', JSON.stringify({ skills: ['drafts', 'release-notes'], roles: ['ops', 'broken'] })),
  file('nodes/beta.json', JSON.stringify({ skills: ['drafts'], roles: ['ops'] })),
  file('roles/ops/ROLE.md', 'Run operations.'),
  file('roles/ops/longhall.json', JSON.stringify({ title: 'Ops', skills: ['private/drafts', 'me/release-notes', 'me/only-role', 'acme/checklist', 'repo:example.com/acme/app/app-guide', 'repo:example.com/acme/other/other-guide', 'me/copied'] })),
  file('roles/ops/skills/copied/SKILL.md', '---\nname: copied\n---\nrole copy'),
  file('roles/ops/skills/extra/SKILL.md', '---\nname: extra\n---\nonly a copy'),
  file('roles/broken/ROLE.md', 'Broken.'),
  file('roles/broken/longhall.json', JSON.stringify({ skills: ['me/nope'] })),
]);
const acme = () => load('acme', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] })),
  skill('checklist', 'team version'),
  // the team delivers its own "release-notes" globally on beta with other content
  skill('release-notes', 'team version'),
  file('nodes/beta.json', JSON.stringify({ global: true, skills: ['release-notes'] })),
]);
const projects = { projects: [
  { id: 'example.com/acme/app', name: 'app', cells: { alpha: { state: 'ok', skills: { 'app-guide': { hash: 'h1' } } }, beta: { state: 'missing' } } },
  { id: 'example.com/acme/other', name: 'other', cells: { alpha: { state: 'ok', skills: {} }, beta: { state: 'ok', skills: {} } } },
] };

test('library view: role skills with kind, existence, hash, per machine global state and a status for the chips', () => {
  const armories = [acme(), me()];
  const l = buildLibrary({ armories, desired: desiredOf(armories), nodes, projects });
  const roles = l.sections.find(s => s.id === 'me')!.roles;
  const ops = roles.find(r => r.name === 'ops')! as any;
  // existing fields unchanged: skills = the copies in the role folder
  assert.deepEqual(ops.skills, ['copied', 'extra']);
  assert.deepEqual(ops.errors, []);
  const by = Object.fromEntries(ops.skillRefs.map((k: any) => [k.name, k]));
  assert.deepEqual(ops.skillRefs.map((k: any) => [k.ref, k.kind, k.status]), [
    ['private/drafts', 'library', 'loaded-once'],
    ['me/release-notes', 'library', 'conflict'],
    ['me/only-role', 'library', 'with-role'],
    ['acme/checklist', 'library', 'with-role'],
    ['repo:example.com/acme/app/app-guide', 'repo', 'in-project'],
    ['repo:example.com/acme/other/other-guide', 'repo', 'in-project'],
    ['me/copied', 'copy', 'with-role'],
    [null, 'copy', 'with-role'],
  ]);
  const meA = armories[1];
  assert.deepEqual({ ...by.drafts, machines: undefined }, { ref: 'private/drafts', name: 'drafts', kind: 'library', section: 'me', exists: true, hash: meA.skills.drafts.hash, status: 'loaded-once', alreadyOn: ['alpha', 'beta'], conflictOn: [], machines: undefined });
  assert.deepEqual(by.drafts.machines[0], { node: 'alpha', role: true, global: 'same', tools: { claude: 'same', codex: 'same', antigravity: 'same' } });
  // personal release-notes on alpha, the team's other content on beta
  assert.deepEqual([by['release-notes'].alreadyOn, by['release-notes'].conflictOn], [['alpha'], ['beta']]);
  assert.equal(by.checklist.section, 'acme');
  assert.deepEqual(by['only-role'].alreadyOn, []);
  // repo references: the checkouts tell whether the skill is there
  assert.deepEqual(by['app-guide'].machines.map((m: any) => m.project), ['present', 'no-checkout']);
  assert.equal(by['app-guide'].exists, true);
  assert.equal(by['app-guide'].project, 'example.com/acme/app');
  assert.equal(by['other-guide'].exists, false);
  assert.equal(by['other-guide'].hash, null);
  assert.equal(by.copied.note, 'copy in role');
  assert.equal(by.extra.ref, null);
  // a role with a missing reference: its error in the view, never delivered, and not in the derived bindings
  const broken = roles.find(r => r.name === 'broken')! as any;
  assert.deepEqual(broken.errors, ['longhall.json: skills: me/nope: section me has no skill nope']);
  assert.deepEqual(broken.skillRefs.map((k: any) => [k.ref, k.exists, k.status]), [['me/nope', false, 'missing']]);
  assert.ok(!deriveBindings(armories, NODES).some(b => b.item.name === 'broken'));
  // the derived bindings still describe exactly what the deploy delivers (roles with references included)
  assert.equal(l.check.mappings.ok, true, JSON.stringify(l.check.mappings.differences));
});

test('library view: a role delivered nowhere is judged over all machines; a role without skills has an empty list', () => {
  const a = load('me', [
    file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: NODES })),
    skill('drafts'),
    file('nodes/alpha.json', JSON.stringify({ skills: ['drafts'], roles: [] })),
    file('nodes/beta.json', JSON.stringify({ skills: ['drafts'], roles: [] })),
    file('roles/ops/longhall.json', JSON.stringify({ skills: ['me/drafts'] })),
    file('roles/plain/ROLE.md', 'Plain.'),
  ]);
  const l = buildLibrary({ armories: [a], desired: desiredOf([a]), nodes });
  const roles = l.sections[0].roles as any[];
  const ops = roles.find(r => r.name === 'ops');
  assert.deepEqual(ops.skillRefs[0].machines.map((m: any) => m.role), [false, false]);
  assert.equal(ops.skillRefs[0].status, 'loaded-once');
  assert.deepEqual(roles.find(r => r.name === 'plain').skillRefs, []);
});
