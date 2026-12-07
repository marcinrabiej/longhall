// 0.23.0: roles list skills by reference ("<section>/<name>", "repo:<projectId>/<name>"). Hub side: the library skills
// are copied into the delivered role with library.json. Agent side (feature role-skill-refs): a role skill the session
// sees already is not loaded again, repo references come from the project's checkout, and the Codex / Antigravity
// instructions apply the same filtering. Without the context (an older agent) or without library.json: as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { roleArgs, roleSettingsErrors, roleSkillRefsErrors, parseRoleSkillRef, roleSkillSet, codexRoleInstructions, readRoleLibrary, skillDirHash, roleSkillContext, RoleSkillContext } from '../roles.mjs';
import { buildClaudeArgs } from '../recipe.mjs';
import { parseArmory, computeDesired, filesHash, TreeFile, LoadedArmory, resolveRoleSkills, roleDeliveryErrors } from '../armory/model.mjs';
import { remoteIdSync, repoRootSync } from '../repos.mjs';
import { FEATURES } from '../server.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const load = (name: string, files: TreeFile[]) => parseArmory({ name, node: 'alpha', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files });
function put(p: string, text: string) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); }

// ---------- hub side: the desired state ----------

const me = (roleSkills: any, extra: TreeFile[] = []) => load('me', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha'] })),
  file('skills/release-notes/SKILL.md', skillMd('release-notes')),
  file('skills/release-notes/template.md', 'template'),
  file('skills/release-notes/longhall.json', JSON.stringify({ tools: { only: ['claude', 'codex'] } })),
  file('skills/drafts/SKILL.md', skillMd('drafts')),
  file('roles/ops/ROLE.md', 'Run operations.'),
  file('roles/ops/longhall.json', JSON.stringify({ title: 'Ops', ...(roleSkills === undefined ? {} : { skills: roleSkills }) }, null, 2) + '\n'),
  file('roles/plain/ROLE.md', 'Plain role.'),
  file('roles/plain/skills/own/SKILL.md', skillMd('own')),
  ...extra,
]);
const acme = () => load('acme', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] })),
  file('skills/checklist/SKILL.md', skillMd('checklist')),
]);
const dir = (d: ReturnType<typeof computeDesired>, rel: string) => d.dirs.find(x => x.rel === rel);
const fileOf = (x: { files: TreeFile[] } | undefined, p: string) => x?.files.find(f => f.path === p)?.content;

test('hub: referenced library skills are copied into the role with library.json; the delivered longhall.json has no skills key', () => {
  const armories = [acme(), me(['me/release-notes', 'acme/checklist', 'repo:example.com/acme/app/app-guide'])];
  const d = computeDesired('alpha', armories);
  const ops = dir(d, 'roles/ops')!;
  assert.ok(ops, JSON.stringify(d.errors));
  const paths = ops.files.map(f => f.path).sort();
  assert.deepEqual(paths, ['ROLE.md', 'library.json', 'longhall.json', 'skills/checklist/SKILL.md', 'skills/release-notes/SKILL.md', 'skills/release-notes/template.md']);
  // the skill's armory metadata (longhall.json of the skill) is never delivered
  assert.ok(!paths.includes('skills/release-notes/longhall.json'));
  const lib = JSON.parse(fileOf(ops, 'library.json')!);
  const rn = armories[1].skills['release-notes'];
  assert.deepEqual(lib, {
    skills: {
      'release-notes': { section: 'me', hash: rn.hash, ref: 'me/release-notes' },
      checklist: { section: 'acme', hash: armories[0].skills.checklist.hash, ref: 'acme/checklist' },
    },
    repo: [{ project: 'example.com/acme/app', name: 'app-guide' }],
  });
  // the hash is the one of the delivered files (what the agent compares with a global copy)
  assert.equal(rn.hash, filesHash(ops.files.filter(f => f.path.startsWith('skills/release-notes/')).map(f => ({ ...f, path: f.path.slice('skills/release-notes/'.length) }))));
  assert.deepEqual(JSON.parse(fileOf(ops, 'longhall.json')!), { title: 'Ops' });
  assert.equal(ops.hash, filesHash(ops.files));
  assert.deepEqual(d.errors, []);
  // the same with bindings.json as the source
  const b = computeDesired('alpha', armories, { bindings: [{ id: 'b_00000001', item: { section: 'me', kind: 'role', name: 'ops' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude'] }] });
  assert.equal(dir(b, 'roles/ops')!.hash, ops.hash);
});

test('hub: a role without references is delivered exactly as before (no library.json, same files and hash)', () => {
  const a = me(undefined);
  const d = computeDesired('alpha', [a]);
  for (const r of ['ops', 'plain']) {
    const x = dir(d, `roles/${r}`)!;
    assert.deepEqual(x.files, a.roles[r]);
    assert.equal(x.hash, filesHash(a.roles[r]));
    assert.ok(!x.files.some(f => f.path === 'library.json'));
  }
});

test('hub: "private" is the personal armory (an armory really named private wins)', () => {
  const d = computeDesired('alpha', [acme(), me(['private/drafts'])]);
  const lib = JSON.parse(fileOf(dir(d, 'roles/ops'), 'library.json')!);
  assert.deepEqual(Object.keys(lib.skills), ['drafts']);
  assert.equal(lib.skills.drafts.section, 'me');
  assert.equal(lib.skills.drafts.ref, 'private/drafts');
  const priv = load('private', [file('armory.json', JSON.stringify({ layout: 1, name: 'private', kind: 'team', nodes: [] })), file('skills/drafts/SKILL.md', skillMd('drafts', 'team version'))]);
  const d2 = computeDesired('alpha', [priv, me(['private/drafts'])]);
  assert.equal(JSON.parse(fileOf(dir(d2, 'roles/ops'), 'library.json')!).skills.drafts.section, 'private');
});

test('hub: a reference to a missing skill or section is a role error; only that role is left out', () => {
  const a = me(['me/nope', 'ghost/drafts']);
  const d = computeDesired('alpha', [a]);
  assert.equal(dir(d, 'roles/ops'), undefined);
  assert.ok(dir(d, 'roles/plain'), 'the other role is still delivered');
  assert.deepEqual(d.errors, [
    'me: roles/ops: longhall.json: skills: me/nope: section me has no skill nope - the role is not delivered',
    'me: roles/ops: longhall.json: skills: ghost/drafts: unknown section ghost (armories: me) - the role is not delivered',
  ]);
  assert.equal(roleDeliveryErrors(a, 'ops', [a]).length, 2);
  // skills are still delivered
  assert.ok(d.tools!.claude.skills.some(s => s.name === 'drafts'));
});

test('hub: a copy in the role wins over a reference of the same name, with a note', () => {
  const a = me(['me/drafts', 'me/release-notes'], [file('roles/ops/skills/drafts/SKILL.md', skillMd('drafts', 'role copy'))]);
  const d = computeDesired('alpha', [a]);
  const ops = dir(d, 'roles/ops')!;
  assert.equal(fileOf(ops, 'skills/drafts/SKILL.md'), skillMd('drafts', 'role copy'));
  assert.deepEqual(Object.keys(JSON.parse(fileOf(ops, 'library.json')!).skills), ['release-notes']);
  assert.ok(d.notes.includes('me: roles/ops: skills: me/drafts: copy in role (roles/ops/skills/drafts is used instead)'), d.notes.join('\n'));
  const items = resolveRoleSkills(a, 'ops', [a]).items;
  assert.deepEqual(items.map(i => [i.ref, i.name, i.kind, i.note ?? null]), [['me/drafts', 'drafts', 'copy', 'copy in role'], ['me/release-notes', 'release-notes', 'library', null]]);
});

test('role settings: the skills list is validated (shape, duplicates); the existence is the hub\'s check', () => {
  assert.deepEqual(roleSettingsErrors({ skills: ['me/a', 'repo:example.com/acme/app/b'] }), []);
  assert.deepEqual(roleSkillRefsErrors('me/a'), ['skills: a list of up to 100 skill references ("<section>/<name>" or "repo:<projectId>/<name>")']);
  assert.deepEqual(roleSkillRefsErrors(['me/a/b', 'a', 'repo:app', 'me/../x', 7]), [
    'skills: "me/a/b" is not a skill reference ("<section>/<name>" or "repo:<projectId>/<name>")',
    'skills: "a" is not a skill reference ("<section>/<name>" or "repo:<projectId>/<name>")',
    'skills: "repo:app" is not a skill reference ("<section>/<name>" or "repo:<projectId>/<name>")',
    'skills: "me/../x" is not a skill reference ("<section>/<name>" or "repo:<projectId>/<name>")',
    'skills: 7 is not a skill reference ("<section>/<name>" or "repo:<projectId>/<name>")',
  ]);
  assert.deepEqual(roleSkillRefsErrors(['me/a', 'acme/a']), ['skills: a is listed twice (a session has one skill per name)']);
  assert.deepEqual(parseRoleSkillRef('repo:example.com/acme/app/b'), { kind: 'repo', project: 'example.com/acme/app', name: 'b', ref: 'repo:example.com/acme/app/b' });
  assert.deepEqual(parseRoleSkillRef('private/x'), { kind: 'library', section: 'private', name: 'x', ref: 'private/x' });
  // a bad list is a role error on the hub
  const d = computeDesired('alpha', [me(['bad'])]);
  assert.equal(dir(d, 'roles/ops'), undefined);
  assert.ok(d.errors.some(e => e.startsWith('me: roles/ops: longhall.json: skills: "bad" is not a skill reference')), d.errors.join('\n'));
});

test('the agent announces role-skill-refs', () => {
  assert.ok(FEATURES.includes('role-skill-refs'));
});

// ---------- agent side: the session ----------

/** A machine: built-in roles, delivered armory roles (as the deploy writes them), global skills, a project checkout. */
function machine() {
  const root = mkdtempSync(join(tmpdir(), 'longhall-role-refs-'));
  const builtin = join(root, 'share', 'roles'), armory = join(root, 'state', 'armory', 'roles');
  const local = { overlays: join(root, 'config', 'roles'), prompts: join(root, 'state', 'role-prompts'), plugins: join(root, 'state', 'role-plugins') };
  const globalSkills = join(root, 'home', '.claude', 'skills');
  mkdirSync(builtin, { recursive: true });
  // the role as a deploy delivers it from: ops with library skills "same", "differs", "fresh", a copy "own" and two repo references
  const a = load('me', [
    file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha'] })),
    file('skills/same/SKILL.md', skillMd('same')),
    file('skills/differs/SKILL.md', skillMd('differs', 'library version')),
    file('skills/fresh/SKILL.md', skillMd('fresh')),
    file('skills/fresh/ref.md', 'more'),
    file('roles/ops/ROLE.md', 'Run operations.'),
    file('roles/ops/longhall.json', JSON.stringify({ skills: ['me/same', 'me/differs', 'private/fresh', 'repo:example.com/acme/app/app-guide', 'repo:example.com/acme/other/other-guide'] })),
    file('roles/ops/skills/own/SKILL.md', skillMd('own')),
  ]);
  const d = computeDesired('alpha', [a]);
  const ops = dir(d, 'roles/ops')!;
  for (const f of ops.files) put(join(armory, 'ops', f.path), f.content);
  // global: "same" with the same content, "differs" with other content
  put(join(globalSkills, 'same', 'SKILL.md'), skillMd('same'));
  put(join(globalSkills, 'differs', 'SKILL.md'), skillMd('differs', 'my own version'));
  // a checkout of example.com/acme/app with its project skill (remote read from .git/config, no git needed)
  const app = join(root, 'dev', 'app');
  put(join(app, '.git', 'config'), '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://example.com/fork/app.git\n[remote "origin"]\n\turl = git@example.com:acme/app.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n');
  put(join(app, '.claude', 'skills', 'app-guide', 'SKILL.md'), skillMd('app-guide'));
  // an unrelated working directory with its own .claude/skills
  const elsewhere = join(root, 'dev', 'elsewhere');
  mkdirSync(join(elsewhere, '.git'), { recursive: true });
  writeFileSync(join(elsewhere, '.git', 'config'), '[core]\n');
  const ctx = (cwd: string | null, notes?: string[]): RoleSkillContext => ({ cwd, globalDirs: [globalSkills], projectDir: join('.claude', 'skills'), directories: [app, elsewhere], notes });
  return { root, src: { builtin, armory }, local, globalSkills, app, elsewhere, ctx, done: () => rmSync(root, { recursive: true, force: true }) };
}
const pluginSkills = (args: string[]) => readdirSync(join(args[args.indexOf('--plugin-dir') + 1], 'skills')).sort();

test('agent: a library skill the session sees globally with the same content is not added; other content is not added and noted; repo references from the checkout', () => {
  const m = machine();
  try {
    assert.equal(remoteIdSync(m.app), 'example.com/acme/app');
    assert.equal(repoRootSync(join(m.app, 'src', 'deep')), m.app);
    const notes: string[] = [];
    const args = roleArgs('ops', m.src, 'append', true, m.local, m.ctx(m.elsewhere, notes));
    assert.deepEqual(pluginSkills(args), ['app-guide', 'fresh', 'own']);
    const dirOf = args[args.indexOf('--plugin-dir') + 1];
    assert.equal(readFileSync(join(dirOf, 'skills', 'fresh', 'ref.md'), 'utf8'), 'more');
    assert.equal(readFileSync(join(dirOf, 'skills', 'app-guide', 'SKILL.md'), 'utf8'), skillMd('app-guide'));
    assert.ok(!existsSync(join(dirOf, 'library.json')));
    assert.deepEqual(notes, [
      `role ops: skill differs (library me/differs) not added - the session already has a different differs in ${join(m.globalSkills, 'differs')}, which it keeps`,
      'role ops: skill repo:example.com/acme/other/other-guide not added - project example.com/acme/other has no checkout on this machine',
    ]);
    const set = roleSkillSet([{ kind: 'armory', name: 'ops', path: join(m.src.armory, 'ops') }], m.ctx(m.elsewhere));
    assert.deepEqual(set.skipped.map(s => [s.name, s.reason]), [['differs', 'differs'], ['same', 'same'], ['other-guide', 'no-checkout']]);
  } finally { m.done(); }
});

test('agent: a library skill in .claude/skills of the session directory (or its worktree) is not added', () => {
  const m = machine();
  try {
    put(join(m.elsewhere, '.claude', 'skills', 'fresh', 'SKILL.md'), skillMd('fresh'));
    put(join(m.elsewhere, '.claude', 'skills', 'fresh', 'ref.md'), 'more');
    const notes: string[] = [];
    // a subdirectory of the checkout: the project's skills still count
    const args = roleArgs('ops', m.src, 'append', true, m.local, m.ctx(join(m.elsewhere, 'sub'), notes));
    assert.deepEqual(pluginSkills(args), ['app-guide', 'own']);
    // the same name with other content in the project: kept by the session, noted
    writeFileSync(join(m.elsewhere, '.claude', 'skills', 'fresh', 'ref.md'), 'changed');
    const n2: string[] = [];
    assert.deepEqual(pluginSkills(roleArgs('ops', m.src, 'append', true, m.local, m.ctx(m.elsewhere, n2))), ['app-guide', 'own']);
    assert.ok(n2.some(x => x.startsWith('role ops: skill fresh (library private/fresh) not added - the session already has a different fresh in')), n2.join('\n'));
  } finally { m.done(); }
});

test('agent: a repo reference inside its own project is the project skill already (not added); a linked worktree counts as the project', () => {
  const m = machine();
  try {
    const notes: string[] = [];
    assert.deepEqual(pluginSkills(roleArgs('ops', m.src, 'append', true, m.local, m.ctx(m.app, notes))), ['fresh', 'own']);
    assert.ok(!notes.some(n => n.includes('app-guide')));
    // a linked worktree: .git is a file pointing into the main checkout's git dir
    const wt = join(m.root, 'dev', 'app-wt');
    put(join(m.app, '.git', 'worktrees', 'app-wt', 'commondir'), '../..\n');
    put(join(wt, '.git'), `gitdir: ${join(m.app, '.git', 'worktrees', 'app-wt')}\n`);
    assert.equal(remoteIdSync(wt), 'example.com/acme/app');
    assert.deepEqual(pluginSkills(roleArgs('ops', m.src, 'append', true, m.local, m.ctx(wt))), ['fresh', 'own']);
  } finally { m.done(); }
});

test('agent: a repo reference whose checkout lacks the skill is skipped with a note', () => {
  const m = machine();
  try {
    rmSync(join(m.app, '.claude', 'skills', 'app-guide'), { recursive: true });
    const notes: string[] = [];
    assert.deepEqual(pluginSkills(roleArgs('ops', m.src, 'append', true, m.local, m.ctx(m.elsewhere, notes))), ['fresh', 'own']);
    assert.ok(notes.includes(`role ops: skill repo:example.com/acme/app/app-guide not added - ${join(m.app, '.claude', 'skills', 'app-guide')} has no SKILL.md`), notes.join('\n'));
  } finally { m.done(); }
});

test('agent without the feature (no context) or a role without library.json: every role copy as before', () => {
  const m = machine();
  try {
    // no context = an agent before 0.23.0: library.json is ignored, the full copies load (a possible duplicate, as today)
    const args = roleArgs('ops', m.src, 'append', true, m.local);
    assert.deepEqual(pluginSkills(args), ['differs', 'fresh', 'own', 'same']);
    // buildClaudeArgs without roleSkills: the same
    const r = { sessionId: '00000000-0000-4000-8000-000000000001', name: 'x', cwd: m.elsewhere, role: 'ops' } as any;
    assert.deepEqual(pluginSkills(buildClaudeArgs(r, { claudePath: 'claude', settingsPath: '/s.json', rolesDir: m.src.builtin, armoryRolesDir: m.src.armory, resume: false })), ['differs', 'fresh', 'own', 'same']);
    // with roleSkills: filtered for the recipe's directory, notes collected
    const notes: string[] = [];
    assert.deepEqual(pluginSkills(buildClaudeArgs(r, { claudePath: 'claude', settingsPath: '/s.json', rolesDir: m.src.builtin, armoryRolesDir: m.src.armory, resume: false, roleSkills: cwd => m.ctx(cwd, notes) })), ['app-guide', 'fresh', 'own']);
    assert.equal(notes.length, 2);
    // a role without library.json with the context: all its copies, nothing filtered (even when a global copy exists)
    rmSync(join(m.src.armory, 'ops', 'library.json'));
    assert.deepEqual(pluginSkills(roleArgs('ops', m.src, 'append', true, m.local, m.ctx(m.elsewhere))), ['differs', 'fresh', 'own', 'same']);
    assert.equal(readRoleLibrary(join(m.src.armory, 'ops')), null);
  } finally { m.done(); }
});

test('Codex and Antigravity role instructions apply the same filtering', () => {
  const m = machine();
  try {
    const skillsIn = (t: string) => [...t.matchAll(/^## Skill ops:([a-z-]+)$/gm)].map(x => x[1]).sort();
    assert.deepEqual(skillsIn(codexRoleInstructions(m.src, 'ops', m.local)), ['differs', 'fresh', 'own', 'same']);
    const notes: string[] = [];
    const codex = codexRoleInstructions(m.src, 'ops', m.local, 'Codex', m.ctx(m.elsewhere, notes));
    assert.deepEqual(skillsIn(codex), ['app-guide', 'fresh', 'own']);
    assert.equal(notes.length, 2);
    const agy = codexRoleInstructions(m.src, 'ops', m.local, 'Antigravity', m.ctx(m.app));
    assert.deepEqual(skillsIn(agy), ['fresh', 'own']);
    // the default contexts look where each tool loads skills from
    const c = roleSkillContext('codex', '/w', [], { codexHome: '/h/.codex' });
    assert.deepEqual([c.globalDirs[0], c.projectDir], ['/h/.codex/skills', join('.agents', 'skills')]);
    assert.equal(roleSkillContext('claude', '/w', []).projectDir, join('.claude', 'skills'));
    assert.ok(roleSkillContext('antigravity', null, []).globalDirs[0].endsWith(join('.gemini', 'config', 'skills')));
  } finally { m.done(); }
});

test('skillDirHash equals the armory filesHash of the same files', () => {
  const root = mkdtempSync(join(tmpdir(), 'longhall-role-refs-hash-'));
  try {
    const files = [file('SKILL.md', skillMd('x')), file('sub/a.md', 'a')];
    for (const f of files) put(join(root, f.path), f.content);
    put(join(root, '.DS_Store'), 'junk');
    assert.equal(skillDirHash(root), filesHash(files));
    assert.equal(skillDirHash(join(root, 'sub')), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
