// Contract C1 (0.23.3) on the agent side, on throwaway directories and git repositories: the armory tree with a
// fingerprint (unchanged, delta and full answers, every kind of change noticed), `project` in a role's longhall.json
// (accepted, validated, never delivered), the project skills list with `tracked` and `symlink`, and moving a
// hand-made copy of a library skill out of a checkout (armory.libraryCopy.replace): the move into the backups and
// every refusal leaving everything as it was.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync, lstatSync, chmodSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { readTree, readTreeStamped } from '../armory/fsops.mjs';
import { replaceLibraryCopy, COPY_REFUSALS, ownershipPath, libraryCopyDir } from '../armory/libproj.mjs';
import { listProjectSkills } from '../armory/projskills.mjs';
import { parseArmory, resolveRoleSkills, roleErrors, TreeFile } from '../armory/model.mjs';
import { roleSettingsErrors, ROLE_SETTINGS_KEYS } from '../roles.mjs';
import type { NodeCtx } from '../armory/inventory.mjs';

const work = mkdtempSync(join(tmpdir(), 'longhall-libc1-'));
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const statusOf = (dir: string) => git(dir, 'status', '--porcelain', '--untracked-files=all').trim();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

before(() => {
  const cfg = join(work, 'gitconfig');
  writeFileSync(cfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  process.env.GIT_CONFIG_GLOBAL = cfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
});
after(() => rmSync(work, { recursive: true, force: true }));

test('armory tree with a stamp: unchanged, delta (changed, new, removed files, mode), full for an unknown stamp', async () => {
  const root = join(work, 'armory');
  put(join(root, 'armory.json'), JSON.stringify({ layout: 1, name: 'me', kind: 'personal' }));
  put(join(root, 'skills', 'notes', 'SKILL.md'), skillMd('notes'));
  put(join(root, 'skills', 'notes', 'ref.md'), 'ref\n');
  put(join(root, 'notes', 'private.md'), 'never read\n');
  const t0 = readTreeStamped(root);
  assert.ok(t0.stamp && !t0.unchanged && !t0.delta);
  assert.deepEqual(t0.files.map(f => f.path), readTree(root).files.map(f => f.path), 'the same files as before');
  assert.deepEqual(t0.files.map(f => f.path), ['armory.json', 'skills/notes/SKILL.md', 'skills/notes/ref.md']);
  const same = readTreeStamped(root, { since: t0.stamp });
  assert.deepEqual([same.unchanged, same.stamp, same.files.length], [true, t0.stamp, 0]);
  // outside the armory content: nothing changes
  put(join(root, 'notes', 'other.md'), 'x\n');
  assert.equal(readTreeStamped(root, { since: t0.stamp }).unchanged, true);
  // a changed file of the same size, a new file and a removed one
  await sleep(5);
  writeFileSync(join(root, 'skills', 'notes', 'ref.md'), 'REF\n');
  put(join(root, 'skills', 'notes', 'more.md'), 'more\n');
  const d = readTreeStamped(root, { since: t0.stamp });
  assert.equal(d.delta, true);
  assert.notEqual(d.stamp, t0.stamp);
  assert.deepEqual(d.files.map(f => [f.path, f.content]).sort(), [['skills/notes/more.md', 'more\n'], ['skills/notes/ref.md', 'REF\n']]);
  assert.deepEqual(d.removed, []);
  assert.deepEqual(d.paths, readTree(root).files.map(f => f.path), 'every path in the order of a full answer');
  rmSync(join(root, 'skills', 'notes', 'more.md'));
  chmodSync(join(root, 'skills', 'notes', 'ref.md'), 0o755);
  const d2 = readTreeStamped(root, { since: d.stamp });
  assert.deepEqual([d2.delta, d2.removed, d2.files.map(f => [f.path, f.mode])], [true, ['skills/notes/more.md'], [['skills/notes/ref.md', 0o755]]]);
  // a stamp this agent did not return last (a restarted agent, another caller): the whole tree
  const full = readTreeStamped(root, { since: t0.stamp });
  assert.ok(!full.delta && !full.unchanged);
  assert.deepEqual(full.files.map(f => f.path), ['armory.json', 'skills/notes/SKILL.md', 'skills/notes/ref.md']);
  assert.equal(full.stamp, d2.stamp);
  // a file replaced by another one with the same size and time is still noticed (inode / ctime)
  const p = join(root, 'skills', 'notes', 'SKILL.md');
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, skillMd('notez'));
  execFileSync('mv', [tmp, p]);
  assert.equal(readTreeStamped(root, { since: full.stamp }).delta, true);
});

test('role project: accepted and validated in longhall.json, never delivered', () => {
  assert.ok(ROLE_SETTINGS_KEYS.includes('project'));
  assert.deepEqual(roleSettingsErrors({ project: 'example.com/acme/app' }), []);
  assert.deepEqual(roleSettingsErrors({ project: null }), []);
  for (const bad of ['', 'app', 'example.com/acme app', 42, ['x'], 'a/'.repeat(200)]) assert.match(roleSettingsErrors({ project: bad }).join(), /project: a project id/, String(bad));
  const f = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
  const lj = '{\n    "title": "Ops",\n    "project": "example.com/acme/app"\n}\n';
  const a = parseArmory({ name: 'me', node: null, path: '/x', autoCommit: false }, { root: '/x', files: [
    f('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal' })), f('skills/notes/SKILL.md', skillMd('notes')),
    f('roles/ops/ROLE.md', 'Run.\n'), f('roles/ops/longhall.json', lj),
    f('roles/rel/ROLE.md', 'Release.\n'), f('roles/rel/longhall.json', '{\n  "project": "example.com/acme/app",\n  "skills": ["me/notes"]\n}\n'),
    f('roles/plain/ROLE.md', 'Plain.\n'), f('roles/plain/longhall.json', '{ "title": "Plain" }\n'),
  ] });
  assert.deepEqual(roleErrors(a, 'ops'), []);
  const ops = resolveRoleSkills(a, 'ops', [a]);
  assert.equal(ops.files.find(x => x.path === 'longhall.json')!.content, '{\n    "title": "Ops"\n}\n', 'project left out, indentation kept');
  const rel = resolveRoleSkills(a, 'rel', [a]);
  assert.deepEqual(JSON.parse(rel.files.find(x => x.path === 'longhall.json')!.content), {});
  assert.ok(rel.files.some(x => x.path === 'skills/notes/SKILL.md'));
  const plain = resolveRoleSkills(a, 'plain', [a]);
  assert.equal(plain.files.find(x => x.path === 'longhall.json')!.content, '{ "title": "Plain" }\n', 'a role without project is delivered as before');
});

let n = 0;
function setup() {
  const root = join(work, `n${++n}`);
  const home = join(root, 'home');
  const app = join(home, 'dev', 'app');
  put(join(app, 'README.md'), 'app\n');
  put(join(app, '.claude', 'skills', 'kept', 'SKILL.md'), skillMd('kept'));
  git(app, 'init', '-q'); git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'init');
  const ctx: NodeCtx = { name: 'alpha', home, claudeDir: join(home, '.claude'), stateDir: join(root, 'state'), rolesDir: null, directories: [], codexDir: join(home, '.codex') };
  return { root, home, app, ctx };
}
const snapshot = (dir: string): string[] => { const out: string[] = []; const walk = (d: string, rel: string) => { for (const x of readdirSync(d).sort()) { if (x === '.git') continue; const p = join(d, x); const st = lstatSync(p); out.push(`${rel}${x}${st.isSymbolicLink() ? '@' : st.isDirectory() ? '/' : ''}`); if (st.isDirectory() && !st.isSymbolicLink()) walk(p, `${rel}${x}/`); } }; walk(dir, ''); return out; };

test('project skills list: tracked and symlink per entry', async () => {
  const { app, ctx } = setup();
  put(join(app, '.claude', 'skills', 'local', 'SKILL.md'), skillMd('local'));
  put(join(app, '.claude', 'skills', 'kept', 'new.md'), 'untracked file in a tracked skill\n');
  const target = join(app, '..', 'shared-skill');
  put(join(target, 'SKILL.md'), skillMd('shared'));
  symlinkSync(target, join(app, '.claude', 'skills', 'shared'));
  put(join(app, '.agents', 'skills', 'agent-only', 'SKILL.md'), skillMd('agent-only'));
  const r = await listProjectSkills(ctx, { paths: ['~/dev/app'] });
  const by = Object.fromEntries(r.projects[0].skills.map((s: any) => [s.name, [s.tracked, s.symlink]]));
  assert.deepEqual(by, { kept: [true, false], local: [false, false], shared: [false, true] });
  assert.deepEqual(r.projects[0].agents.map((s: any) => [s.name, s.tracked, s.symlink]), [['agent-only', false, false]]);
});

test('copy replace: an untracked copy is moved into the backups (dry run first), nothing is deleted', () => {
  const { app, ctx, root } = setup();
  put(join(app, '.claude', 'skills', 'notes', 'SKILL.md'), skillMd('notes', 'hand-made'));
  put(join(app, '.claude', 'skills', 'notes', 'ref', 'a.md'), 'a\n');
  const dry = replaceLibraryCopy(ctx, { project: '~/dev/app', name: 'notes', dir: 'claude' });
  assert.deepEqual([dry.refused, dry.written, dry.tracked, dry.link, dry.path], [null, false, false, false, '~/dev/app/.claude/skills/notes']);
  assert.match(dry.backup, /\/state\/armory\/backups\/[^/]+\/projects\/dev__app\/claude\/notes$/);
  assert.ok(existsSync(join(app, '.claude', 'skills', 'notes', 'SKILL.md')), 'the dry run moves nothing');
  const r = replaceLibraryCopy(ctx, { project: '~/dev/app', name: 'notes', dir: 'claude', confirm: true });
  assert.equal(r.written, true);
  assert.equal(existsSync(join(app, '.claude', 'skills', 'notes')), false);
  assert.equal(readFileSync(join(r.backup, 'ref', 'a.md'), 'utf8'), 'a\n', 'the folder is in the backups');
  assert.ok(realpathSync(r.backup).startsWith(join(realpathSync(root), 'state', 'armory', 'backups')));
  assert.equal(statusOf(app), '');
  // a link into Longhall's own library copies (not owned) is moved as a link
  const lib = libraryCopyDir(ctx, 'me', 'notes');
  put(join(lib, 'SKILL.md'), skillMd('notes'));
  mkdirSync(join(app, '.agents', 'skills'), { recursive: true });
  symlinkSync(lib, join(app, '.agents', 'skills', 'notes'));
  const l = replaceLibraryCopy(ctx, { project: '~/dev/app', name: 'notes', dir: 'agents', confirm: true });
  assert.deepEqual([l.refused, l.link, l.written], [null, true, true]);
  assert.ok(lstatSync(l.backup).isSymbolicLink());
  assert.ok(existsSync(join(lib, 'SKILL.md')), 'the link target stays');
});

test('copy replace refusals leave everything as it was', () => {
  const { app, ctx, home } = setup();
  const check = (name: string, dir: string, refused: string) => {
    const before0 = snapshot(app);
    for (const confirm of [false, true]) {
      const r = replaceLibraryCopy(ctx, { project: '~/dev/app', name, dir, confirm });
      assert.equal(r.refused, refused, name);
      assert.equal(r.written, false);
    }
    assert.deepEqual(snapshot(app), before0, `${name}: untouched`);
    assert.equal(existsSync(join(ctx.stateDir, 'armory', 'backups')), false, `${name}: no backup written`);
  };
  check('kept', 'claude', COPY_REFUSALS.tracked);
  // a foreign link (outside Longhall's library copies)
  const target = join(home, 'elsewhere', 'foreign');
  put(join(target, 'SKILL.md'), skillMd('foreign'));
  symlinkSync(target, join(app, '.claude', 'skills', 'foreign'));
  check('foreign', 'claude', COPY_REFUSALS.foreignLink);
  // the skills folder itself is a link
  const shared = join(home, 'shared-agents');
  put(join(shared, 'tool', 'SKILL.md'), skillMd('tool'));
  symlinkSync(shared, join(app, '.agents'));
  check('tool', 'agents', COPY_REFUSALS.folderLink);
  check('missing', 'claude', COPY_REFUSALS.missing);
  // an entry Longhall owns already
  put(join(app, '.claude', 'skills', 'owned', 'SKILL.md'), skillMd('owned'));
  put(ownershipPath(ctx), JSON.stringify({ [realpathSync(app)]: { '.claude/skills/owned': { hash: 'x', section: 'me', kind: 'copy', at: 'now' } } }));
  check('owned', 'claude', COPY_REFUSALS.owned);
  assert.throws(() => replaceLibraryCopy(ctx, { project: '~/dev/app', name: '../x', dir: 'claude' }), /name/);
  assert.throws(() => replaceLibraryCopy(ctx, { project: '/etc', name: 'x', dir: 'claude' }), /not a git checkout inside the home directory/);
});
