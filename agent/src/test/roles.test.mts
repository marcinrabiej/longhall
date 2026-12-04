import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { listRoles, readRole, parseFrontmatter, roleArgs } from '../roles.mjs';
import { createWorktree, removeWorktree, worktreeStatus, worktreeSlug } from '../worktree.mjs';

const here = dirname(fileURLToPath(import.meta.url));        // agent/build/test
const repoRoles = join(here, '..', '..', '..', 'roles');      // <repo>/roles

test('frontmatter: key-value pairs, quotes, body after the header', () => {
  const { data, body } = parseFrontmatter('---\nname: builder\ndescription: "Role: x - y"\nmodel: opus\n---\n\nBody');
  assert.deepEqual(data, { name: 'builder', description: 'Role: x - y', model: 'opus' });
  assert.equal(body.trim(), 'Body');
  assert.deepEqual(parseFrontmatter('no header').data, {});
});

test('roles.list: Builder from the repo (frontmatter, ROLE.md, skills, longhall.json), junk skipped', () => {
  const roles = listRoles(repoRoles);
  const b = roles.find(r => r.name === 'builder');
  assert.ok(b, 'no builder role');
  assert.equal(b!.model, 'opus');
  assert.equal(b!.effort, 'high');
  assert.match(b!.description!, /Builder/);
  assert.equal(b!.hasRolePrompt, true);
  assert.equal(b!.hasAgent, true);
  assert.equal(b!.hasHooks, true);
  assert.equal(b!.worktree, true);
  assert.equal(b!.reportMarker, '## Report');
  assert.deepEqual(b!.skills, ['diff-review', 'final-report', 'task-start', 'verification']);
  // a directory without plugin.json and AppleDouble files (._x) are not roles
  const d = mkdtempSync(join(tmpdir(), 'longhall-roles-'));
  mkdirSync(join(d, 'empty'));
  mkdirSync(join(d, '._builder'));
  mkdirSync(join(d, 'mini', '.claude-plugin'), { recursive: true });
  writeFileSync(join(d, 'mini', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mini', description: 'from plugin.json' }));
  const l = listRoles(d);
  assert.deepEqual(l.map(r => r.name), ['mini']);
  assert.equal(l[0].description, 'from plugin.json');
  assert.equal(l[0].worktree, false);
  assert.equal(readRole(d, '../etc'), null);
  assert.deepEqual(roleArgs('mini', d, 'append', l[0].hasRolePrompt), ['--plugin-dir', join(d, 'mini'), '--agent', 'mini:mini']);
  rmSync(d, { recursive: true, force: true });
});

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'longhall-wt-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: d, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(d, 'a.txt'), 'a\n');
  mkdirSync(join(d, 'sub'));
  writeFileSync(join(d, 'sub', 'b.txt'), 'b\n');
  g('add', '-A');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  return d;
}

test('worktree: create (detached HEAD, subdirectory, exclude), state, removing a clean one, a dirty one stays', async () => {
  const d = repo();
  const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
  const w = await createWorktree(join(d, 'sub'), 'order-7');
  assert.equal(worktreeSlug('Order 7 - cr\u00e8me \u017c\u00f3\u0142w'), 'order-7-creme-zolw');
  assert.ok(w.root.endsWith('/.longhall-worktrees/order-7'));
  assert.equal(w.cwd, join(w.root, 'sub'));
  assert.ok(existsSync(join(w.cwd, 'b.txt')));
  assert.match(readFileSync(join(d, '.git', 'info', 'exclude'), 'utf8'), /^\/\.longhall-worktrees\/$/m);
  assert.equal(g(d, 'status', '--porcelain'), '', 'the main repo has no trace of the worktree in git status');
  assert.equal(g(d, 'branch', '--show-current'), 'main', 'the main repo keeps its branch');
  // a second session with the same name gets its own directory; exclude is not duplicated
  const w2 = await createWorktree(d, 'order-7');
  assert.ok(w2.root.endsWith('-2'));
  assert.equal((readFileSync(join(d, '.git', 'info', 'exclude'), 'utf8').match(/longhall-worktrees/g) || []).length, 1);
  // work in the worktree: branch, commit, then a dirty file
  g(w.root, 'switch', '-qc', 'builder/x');
  writeFileSync(join(w.root, 'c.txt'), 'c\n');
  g(w.root, 'add', 'c.txt');
  g(w.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'c');
  writeFileSync(join(w.root, 'a.txt'), 'change\n');
  const st = await worktreeStatus(w);
  assert.equal(st.branch, 'builder/x');
  assert.equal(st.dirty.length, 1);
  const keep = await removeWorktree(w);
  assert.equal(keep.removed, false);
  assert.match(keep.reason!, /uncommitted/);
  g(w.root, 'checkout', '--', 'a.txt');
  const rm = await removeWorktree(w);
  assert.equal(rm.removed, true);
  assert.ok(!existsSync(w.root));
  assert.ok(g(d, 'branch', '--list', 'builder/x').includes('builder/x'), 'the worktree branch stays in the repo');
  // a commit on a detached HEAD (outside branches) - not removed without force
  writeFileSync(join(w2.root, 'd.txt'), 'd\n');
  g(w2.root, 'add', 'd.txt');
  g(w2.root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'd');
  const keep2 = await removeWorktree(w2);
  assert.equal(keep2.removed, false);
  assert.match(keep2.reason!, /detached HEAD/);
  assert.equal((await removeWorktree(w2, true)).removed, true);
  assert.equal(g(d, 'worktree', 'list').split('\n').length, 1);
  // a directory outside a git repo
  const nd = mkdtempSync(join(tmpdir(), 'longhall-nogit-'));
  await assert.rejects(createWorktree(nd, 'x'), /is not in a git repository/);
  rmSync(d, { recursive: true, force: true });
  rmSync(nd, { recursive: true, force: true });
});
