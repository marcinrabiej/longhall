// 0.23.0: a delivered role that the armory still has and binds but cannot deliver (a skill reference that does not
// resolve, an invalid longhall.json) is an error in the preview and stays on the machine as it is (desired.keepDirs);
// it is removed only when it is no longer bound or no longer in the armory.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plan, apply, enroll, readManifest, KEEP_DIR_NOTE } from '../armory/node.mjs';
import { parseArmory, computeDesired, TreeFile, Binding } from '../armory/model.mjs';
import type { NodeCtx } from '../armory/inventory.mjs';

const work = mkdtempSync(join(tmpdir(), 'longhall-role-keep-'));
after(() => rmSync(work, { recursive: true, force: true }));
const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skill = (name: string) => file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${name}\n`);
const me = (o: { skill?: boolean; roles?: string[]; role?: boolean; settings?: string } = {}) => parseArmory({ name: 'me', node: 'alpha', path: '~/dev/me', autoCommit: false }, { root: '/x', files: [
  file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha'] })),
  ...(o.skill === false ? [] : [skill('code-review')]),
  file('nodes/alpha.json', JSON.stringify({ skills: [], roles: o.roles ?? ['ops'] })),
  ...(o.role === false ? [] : [file('roles/ops/ROLE.md', 'Run operations.\n'), file('roles/ops/longhall.json', o.settings ?? JSON.stringify({ title: 'Ops', skills: ['private/code-review'] }))]),
] });
const dirItem = (r: { changes: any[] }) => r.changes.find(c => c.item === 'dir:roles/ops');

test('a role whose skill reference does not resolve: a preview error, left on the machine; removed only when unbound or gone', () => {
  const home = join(work, 'home');
  const ctx: NodeCtx = { name: 'alpha', home, claudeDir: join(home, '.claude'), stateDir: join(work, 'state'), rolesDir: null, directories: [], codexDir: join(home, '.codex') };
  enroll(ctx, 'test', 'claude');
  const roleDir = join(ctx.stateDir, 'armory', 'roles', 'ops');
  apply(ctx, computeDesired('alpha', [me()]), { actor: 't' });
  assert.ok(existsSync(join(roleDir, 'skills', 'code-review', 'SKILL.md')));
  const delivered = readFileSync(join(roleDir, 'library.json'), 'utf8');
  const rec = readManifest(ctx).dirs['roles/ops'];
  assert.ok(rec);

  // the referenced skill is gone from the armory: an error, not a delete
  const broken = computeDesired('alpha', [me({ skill: false })]);
  assert.deepEqual(broken.errors, ['me: roles/ops: longhall.json: skills: private/code-review: section me has no skill code-review - the role is not delivered']);
  assert.deepEqual(broken.keepDirs, ['roles/ops']);
  assert.equal(broken.dirs.some(d => d.rel === 'roles/ops'), false);
  const pv = plan(ctx, broken);
  assert.equal(dirItem(pv).action, 'none');
  assert.deepEqual(dirItem(pv).notes, [KEEP_DIR_NOTE]);
  apply(ctx, broken, { actor: 't' });
  assert.equal(readFileSync(join(roleDir, 'library.json'), 'utf8'), delivered, 'left exactly as it was');
  assert.deepEqual(readManifest(ctx).dirs['roles/ops'], rec, 'the record stays');

  // the same with the source bindings.json (a role binding "all")
  const bindings: Binding[] = [{ id: 'b_00000001', item: { section: 'me', kind: 'role', name: 'ops' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude', 'codex', 'antigravity'] }];
  assert.deepEqual(computeDesired('alpha', [me({ skill: false })], { bindings }).keepDirs, ['roles/ops']);
  // an invalid longhall.json is kept the same way
  const invalid = computeDesired('alpha', [me({ settings: '{ not json' })]);
  assert.deepEqual(invalid.keepDirs, ['roles/ops']);
  assert.equal(dirItem(plan(ctx, invalid)).action, 'none');

  // unbound (not in the node's roles any more, or no binding): removed
  assert.equal(computeDesired('alpha', [me({ skill: false, roles: [] })]).keepDirs, undefined);
  assert.equal(dirItem(plan(ctx, computeDesired('alpha', [me({ skill: false, roles: [] })]))).action, 'delete');
  assert.equal(dirItem(plan(ctx, computeDesired('alpha', [me({ skill: false })], { bindings: [] }))).action, 'delete');
  // no longer in the armory: removed
  const gone = computeDesired('alpha', [me({ skill: false, role: false })], { bindings });
  assert.equal(gone.keepDirs, undefined);
  assert.equal(dirItem(plan(ctx, gone)).action, 'delete');
  apply(ctx, gone, { actor: 't' });
  assert.equal(existsSync(roleDir), false);
  assert.equal(readManifest(ctx).dirs['roles/ops'], undefined);
});
