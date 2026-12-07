// Library skills in project checkouts (0.24.0, slice B3), pure: what the hub computes per node from bindings.json and
// the projects registry (DesiredNode.libraryProjects) - folders per tool, "loaded once" with the note, a different
// global skill as a conflict, two bindings with different content, unknown project and no checkout (notes, path
// null), repo mode and roles reported as not delivered, no field without the registry, an empty list without bindings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArmory, computeDesired, bindingsErrors, TreeFile, Binding, PROJECT_TARGET_NOTE, PROJECT_ROLE_NOTE, LOADED_ONCE_NOTE, GLOBAL_CLASH_REASON, NAME_CLASH_REASON } from '../../agent/src/armory/model.mjs';
import { checkoutsOf } from '../src/armory/armorysvc.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skill = (name: string, body = 'text') => file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`);
const load = (name: string, kind: string, files: TreeFile[]) => parseArmory({ name, node: 'alpha', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files: [file('armory.json', JSON.stringify({ layout: 1, name, kind, nodes: ['alpha', 'beta'] })), ...files] });
const me = () => load('me', 'personal', [skill('release-notes'), skill('notes'), skill('claude-only'), file('skills/claude-only/longhall.json', JSON.stringify({ tools: { only: ['claude'] } })), file('roles/ops/ROLE.md', 'Ops.')]);
const acme = () => load('acme', 'team', [skill('release-notes', 'the team version')]);
const APP = 'example.com/acme/app', WEB = 'example.com/acme/web';
let i = 0;
const bind = (section: string, name: string, project: string, machines: string[], tools: string[], extra: any = {}): Binding => ({ id: `b_0000${String(++i).padStart(4, '0')}`, item: { section, kind: 'skill', name }, target: { type: 'project', project, mode: 'link' }, machines, tools, ...extra });
const all = (section: string, name: string, machines: string[], tools: string[]): Binding => ({ id: `b_1000${String(++i).padStart(4, '0')}`, item: { section, kind: 'skill', name }, target: { type: 'all' }, machines, tools });
const reg = { [APP]: { path: '~/dev/app', state: 'ok' }, [WEB]: { path: null, state: 'missing' } };

test('a project binding: one entry per project with the skill, its tools and files; validation unchanged', () => {
  const armories = [me()];
  const b = bind('me', 'release-notes', APP, ['alpha'], ['claude', 'codex', 'antigravity']);
  assert.deepEqual(bindingsErrors({ version: 1, bindings: [b] }, armories, ['alpha', 'beta']), []);
  const d = computeDesired('alpha', armories, { bindings: [b], projects: reg });
  assert.equal(d.libraryProjects!.length, 1);
  const e = d.libraryProjects![0];
  assert.deepEqual([e.project, e.path, e.tools, e.held], [APP, '~/dev/app', ['claude', 'codex', 'antigravity'], []]);
  assert.deepEqual(e.skills.map(s => [s.name, s.section, s.armory, s.hash, s.tools, s.files.map(f => f.path)]), [['release-notes', 'me', 'me', armories[0].skills['release-notes'].hash, ['claude', 'codex', 'antigravity'], ['SKILL.md']]]);
  assert.equal(d.tools!.claude.skills.length, 0, 'not a global skill');
  assert.equal(d.notes.some(n => n.includes(PROJECT_TARGET_NOTE)), false, 'mode link is delivered');
  // beta is not bound: an empty list (the agent removes what it owns there)
  assert.deepEqual(computeDesired('beta', armories, { bindings: [b], projects: reg }).libraryProjects, []);
  // no registry view (older hub path, registry unreadable): no field at all
  assert.equal('libraryProjects' in computeDesired('alpha', armories, { bindings: [b] }), false);
  assert.equal('libraryProjects' in computeDesired('alpha', armories, { projects: reg }), false, 'node mappings: never');
});

test('loaded once: the same skill delivered through All projects gives no second copy, with the note', () => {
  const armories = [me()];
  const recs = [all('me', 'notes', ['alpha'], ['claude', 'codex']), bind('me', 'notes', APP, ['alpha'], ['claude', 'codex', 'antigravity'])];
  const d = computeDesired('alpha', armories, { bindings: recs, projects: reg });
  const e = d.libraryProjects![0];
  assert.deepEqual(e.skills.map(s => [s.name, s.tools]), [['notes', ['antigravity']]], 'only Antigravity still needs the project copy');
  assert.deepEqual(e.held.map(h => [h.dir, h.state, h.reason]), [['.claude/skills', 'skipped', LOADED_ONCE_NOTE]]);
  assert.ok(d.notes.includes(`project ${APP}: notes (Claude Code): ${LOADED_ONCE_NOTE}`));
  assert.ok(d.notes.some(n => n.includes('codex already get it through All projects')));
  const d2 = computeDesired('alpha', armories, { bindings: [all('me', 'notes', ['alpha'], ['claude', 'codex', 'antigravity']), recs[1]], projects: reg });
  assert.deepEqual(d2.libraryProjects![0].skills, []);
  assert.deepEqual(d2.libraryProjects![0].held.map(h => [h.dir, h.state, h.tools]), [['.claude/skills', 'skipped', ['claude']], ['.agents/skills', 'skipped', ['codex', 'antigravity']]]);
});

test('a different skill of that name delivered globally is a conflict; two bindings with different content too', () => {
  const armories = [acme(), me()];
  const d = computeDesired('alpha', armories, { bindings: [all('acme', 'release-notes', ['alpha'], ['claude']), bind('me', 'release-notes', APP, ['alpha'], ['claude', 'codex'])], projects: reg });
  const e = d.libraryProjects![0];
  assert.deepEqual(e.skills.map(s => [s.name, s.tools]), [['release-notes', ['codex']]]);
  assert.deepEqual(e.held.map(h => [h.dir, h.state, h.reason]), [['.claude/skills', 'conflict', GLOBAL_CLASH_REASON]]);
  assert.ok(d.notes.some(n => n.includes(GLOBAL_CLASH_REASON) && n.includes('the project place is skipped')));
  const d2 = computeDesired('alpha', armories, { bindings: [bind('me', 'release-notes', APP, ['alpha'], ['claude']), bind('acme', 'release-notes', APP, ['alpha'], ['codex'])], projects: reg });
  assert.deepEqual(d2.libraryProjects![0].skills, []);
  assert.deepEqual(d2.libraryProjects![0].held.map(h => [h.dir, h.state, h.reason]), [['.claude/skills', 'conflict', NAME_CLASH_REASON], ['.agents/skills', 'conflict', NAME_CLASH_REASON]]);
});

test('unknown project and no checkout are notes (path null: nothing changes there); repo mode, roles and excluded tools are not delivered', () => {
  const armories = [me()];
  const recs: Binding[] = [
    bind('me', 'notes', 'example.com/acme/ghost', ['alpha'], ['claude']),
    bind('me', 'notes', WEB, ['alpha'], ['claude']),
    { ...bind('me', 'release-notes', APP, ['alpha'], ['claude']), target: { type: 'project', project: APP, mode: 'repo' } },
    { id: 'b_2000aaaa', item: { section: 'me', kind: 'role', name: 'ops' }, target: { type: 'project', project: APP, mode: 'link' }, machines: ['alpha'], tools: ['claude'] },
    bind('me', 'claude-only', APP, ['alpha'], ['claude', 'codex']),
  ];
  assert.deepEqual(bindingsErrors({ version: 1, bindings: recs }, armories, ['alpha', 'beta']), [], 'an unregistered project is not a file error');
  const d = computeDesired('alpha', armories, { bindings: recs, projects: reg });
  assert.deepEqual(d.libraryProjects!.map(e => [e.project, e.path, e.skills.map(s => [s.name, s.tools])]), [[APP, '~/dev/app', [['claude-only', ['claude']]]], ['example.com/acme/ghost', null, []], [WEB, null, []]]);
  assert.ok(d.notes.some(n => n.includes('unknown project example.com/acme/ghost (not in the projects registry) - nothing is delivered')));
  assert.ok(d.notes.some(n => n.includes(`project ${WEB} has no checkout on alpha (missing) - nothing is delivered there`)));
  assert.ok(d.notes.some(n => n.includes(PROJECT_TARGET_NOTE) && n.includes('release-notes')));
  assert.ok(d.notes.some(n => n.includes(PROJECT_ROLE_NOTE) && n.includes('ops')));
  assert.ok(d.notes.some(n => n.includes('skills/claude-only/longhall.json excludes codex')));
});

test('checkoutsOf: the registry cells of one node, a path only for a checkout in state ok', () => {
  const po = { projects: [{ id: APP, cells: { alpha: { state: 'ok', path: '~/dev/app' }, beta: { state: 'moved', path: '~/old' } } }, { id: WEB, cells: {} }] };
  assert.deepEqual(checkoutsOf(po, 'alpha'), { [APP]: { path: '~/dev/app', state: 'ok' }, [WEB]: { path: null, state: 'missing' } });
  assert.deepEqual(checkoutsOf(po, 'beta')[APP], { path: null, state: 'moved' });
  assert.deepEqual(checkoutsOf(null, 'alpha'), {});
});
