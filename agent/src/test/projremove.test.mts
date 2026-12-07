// 0.23.4 (contract C2 section 4): removing a skill folder from a project checkout - dry run, tracked / link / dirty /
// branch, the MANAGED refusal for folders Longhall delivered, and the local commit of only that folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { NodeCtx } from '../armory/inventory.mjs';
import { removeProjectSkill, MANAGED_REFUSAL } from '../armory/projskills.mjs';

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'longhall-projremove-')));
  const ctx: NodeCtx = { name: 'alpha', home, claudeDir: join(home, '.claude'), stateDir: join(home, '.local/state/longhall'), rolesDir: null, directories: [] };
  const repo = join(home, 'dev', 'app');
  const remote = join(home, 'remote.git');
  mkdirSync(join(repo, '.claude', 'skills', 'release-notes', 'scripts'), { recursive: true });
  writeFileSync(join(repo, '.claude', 'skills', 'release-notes', 'SKILL.md'), '---\nname: release-notes\ndescription: Writes release notes\n---\nSteps\n');
  writeFileSync(join(repo, '.claude', 'skills', 'release-notes', 'scripts', 'run.sh'), 'echo hi\n');
  writeFileSync(join(repo, 'README.md'), 'app\n');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  writeFileSync(join(repo, 'b.txt'), 'b\n');
  const g = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '--bare', remote]);
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'T'); g('config', 'user.email', 't@example.com');
  g('add', '-A'); g('commit', '-qm', 'init');
  g('remote', 'add', 'origin', remote); g('push', '-q', 'origin', 'main');
  return { ctx, home, repo, remote, g };
}

/** porcelain v2 lines of every path except those under `skip` */
const statusOthers = (g: (...a: string[]) => string, skip: string) => g('status', '--porcelain=v2', '--untracked-files=all').split('\n').filter(Boolean).filter(l => !l.includes(skip)).sort();

test('dry run: tracked folder in a clean checkout, nothing changes', async () => {
  const { ctx, repo } = setup();
  const r: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'release-notes' });
  assert.equal(r.dryRun, true);
  assert.equal(r.path, '~/dev/app/.claude/skills/release-notes');
  assert.equal(r.tracked, true);
  assert.equal(r.link, false);
  assert.equal(r.files, 2);
  assert.equal(r.branch, 'main');
  assert.equal(r.dirty, false);
  assert.match(r.backup, /^~\/\.local\/state\/longhall\/armory\/backups\/.+\/projects\/dev__app\/release-notes$/);
  assert.ok(existsSync(join(repo, '.claude/skills/release-notes/SKILL.md')));
});

test('commit: the local commit holds only the deletion of that folder; other staged and unstaged changes stay exactly; nothing is pushed', async () => {
  const { ctx, home, repo, remote, g } = setup();
  // other changes: one staged, one unstaged, one staged-then-changed, one untracked
  writeFileSync(join(repo, 'a.txt'), 'a staged\n'); g('add', 'a.txt');
  writeFileSync(join(repo, 'b.txt'), 'b unstaged\n');
  writeFileSync(join(repo, 'README.md'), 'readme staged\n'); g('add', 'README.md'); writeFileSync(join(repo, 'README.md'), 'readme staged then changed\n');
  writeFileSync(join(repo, 'new.txt'), 'untracked\n');
  const before = statusOthers(g, '.claude/skills/release-notes');
  const headBefore = g('rev-parse', 'HEAD').trim();
  const remoteBefore = execFileSync('git', ['-C', remote, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  const dry: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'release-notes' });
  assert.equal(dry.dirty, true);
  const r: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'release-notes', confirm: true, commit: true });
  assert.equal(r.removed, true);
  assert.equal(r.tracked, true);
  assert.ok(r.backup && existsSync(join(home, r.backup.slice(2), 'scripts', 'run.sh')), 'a backup of the folder');
  assert.ok(!existsSync(join(repo, '.claude/skills/release-notes')));
  assert.match(r.committed, /^[0-9a-f]{40}$/);
  assert.equal(g('rev-parse', 'HEAD').trim(), r.committed);
  assert.equal(g('rev-parse', 'HEAD~1').trim(), headBefore);
  assert.equal(g('log', '-1', '--format=%s').trim(), 'Remove skill release-notes');
  assert.deepEqual(g('show', '--name-status', '--format=', 'HEAD').split('\n').filter(Boolean).sort(), ['D\t.claude/skills/release-notes/SKILL.md', 'D\t.claude/skills/release-notes/scripts/run.sh']);
  assert.deepEqual(statusOthers(g, '.claude/skills/release-notes'), before, 'the other paths are exactly as they were');
  assert.equal(g('status', '--porcelain=v1', '--', '.claude/skills/release-notes').trim(), '', 'nothing left of the folder in the status');
  assert.equal(execFileSync('git', ['-C', remote, 'rev-parse', 'main'], { encoding: 'utf8' }).trim(), remoteBefore, 'not pushed');
  assert.ok(r.notes.some((n: string) => /not pushed/.test(n)));
});

test('without commit a tracked folder is only removed (the deletion shows as a change); commit on an untracked folder is ignored', async () => {
  const { ctx, repo, g } = setup();
  const head = g('rev-parse', 'HEAD').trim();
  const r: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'release-notes', confirm: true });
  assert.equal(r.committed, null);
  assert.equal(g('rev-parse', 'HEAD').trim(), head);
  assert.match(g('status', '--porcelain=v1'), /D \.claude\/skills\/release-notes\/SKILL\.md/);
  mkdirSync(join(repo, '.claude/skills/scratch'), { recursive: true });
  writeFileSync(join(repo, '.claude/skills/scratch/SKILL.md'), 'x\n');
  const dry: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'scratch' });
  assert.equal(dry.tracked, false);
  const u: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'scratch', confirm: true, commit: true });
  assert.equal(u.committed, null);
  assert.ok(u.notes.some((n: string) => /does not track/.test(n)));
  assert.equal(g('rev-parse', 'HEAD').trim(), head);
});

test('a link: link true, no backup, the target stays', async () => {
  const { ctx, home, repo } = setup();
  const other = join(home, 'shared', 'lint');
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'SKILL.md'), 'lint\n');
  symlinkSync(other, join(repo, '.claude/skills/lint'));
  const dry: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'lint' });
  assert.equal(dry.link, true);
  assert.equal(dry.tracked, false);
  assert.equal(dry.backup, null);
  const r: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'lint', confirm: true });
  assert.equal(r.backup, null);
  assert.ok(!existsSync(join(repo, '.claude/skills/lint')));
  assert.ok(existsSync(join(other, 'SKILL.md')));
});

test('a folder Longhall delivered (ownership file, or a link into the library copies) is refused with MANAGED', async () => {
  const { ctx, repo } = setup();
  const lib = join(ctx.stateDir, 'armory', 'library', 'acme', 'release-check');
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, 'SKILL.md'), 'x\n');
  symlinkSync(lib, join(repo, '.claude/skills/release-check'));
  const r: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'release-check', confirm: true });
  assert.equal(r.refused, 'MANAGED');
  assert.equal(r.message, MANAGED_REFUSAL);
  assert.ok(existsSync(join(repo, '.claude/skills/release-check/SKILL.md')), 'nothing removed');
  // a copy recorded in the ownership file
  mkdirSync(join(repo, '.agents/skills/release-check'), { recursive: true });
  writeFileSync(join(repo, '.agents/skills/release-check/SKILL.md'), 'x\n');
  writeFileSync(join(ctx.stateDir, 'armory', 'projects-library.json'), JSON.stringify({ [repo]: { '.agents/skills/release-check': { hash: 'h', section: 'acme', kind: 'copy', at: 'now' } } }));
  const r2: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'release-check', dir: 'agents' });
  assert.equal(r2.refused, 'MANAGED');
  assert.ok(existsSync(join(repo, '.agents/skills/release-check/SKILL.md')));
});
