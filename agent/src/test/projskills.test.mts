// Project skills (0.18.0): list with git state, read, write (one file / whole directory, expectHash, backups), remove
// and commit of one skill only, against a throwaway HOME with a real git repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, lstatSync, readlinkSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { NodeCtx } from '../armory/inventory.mjs';
import { listProjectSkills, readProjectSkill, writeProjectSkill, removeProjectSkill, commitProjectSkill, linkProjectSkill, projectDir } from '../armory/projskills.mjs';

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'longhall-projskills-')));
  const ctx: NodeCtx = { name: 'laptop', home, claudeDir: join(home, '.claude'), stateDir: join(home, '.local/state/longhall'), rolesDir: null, directories: [] };
  const repo = join(home, 'dev', 'app');
  mkdirSync(join(repo, '.claude', 'skills', 'deploy'), { recursive: true });
  writeFileSync(join(repo, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: deploy\ndescription: Deploys the app\n---\nSteps\n');
  writeFileSync(join(repo, 'README.md'), 'app\n');
  const g = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('add', '-A'); g('commit', '-qm', 'init');
  return { ctx, home, repo, g };
}

test('projectDir: only git checkouts inside HOME', () => {
  const { ctx, home } = setup();
  assert.equal(projectDir(ctx, '~/dev/app'), join(home, 'dev', 'app'));
  mkdirSync(join(home, 'plain'));
  assert.throws(() => projectDir(ctx, '~/plain'), /not a git checkout/);
  assert.throws(() => projectDir(ctx, '/'), /not inside the home/);
  assert.throws(() => projectDir(ctx, '~/nope'), /no directory/);
});

test('list: hash, description and git state per skill', async () => {
  const { ctx, repo } = setup();
  let r = await listProjectSkills(ctx, { paths: ['~/dev/app', '~/missing'] });
  assert.equal(r.projects[0].skills.length, 1);
  // 0.23.3: symlink and tracked per entry
  assert.deepEqual({ ...r.projects[0].skills[0], hash: 'h' }, { name: 'deploy', description: 'Deploys the app', hash: 'h', files: 1, git: 'clean', symlink: false, tracked: true });
  assert.ok((r.projects[1] as any).error);
  writeFileSync(join(repo, '.claude', 'skills', 'deploy', 'SKILL.md'), 'changed\n');
  mkdirSync(join(repo, '.claude', 'skills', 'fresh'));
  writeFileSync(join(repo, '.claude', 'skills', 'fresh', 'SKILL.md'), 'new\n');
  r = await listProjectSkills(ctx, { paths: ['~/dev/app'] });
  assert.deepEqual(r.projects[0].skills.map(s => [s.name, s.git, s.tracked]), [['deploy', 'modified', true], ['fresh', 'untracked', false]]);
});

test('write: one file, whole directory, expectHash guards, backups; remove; commit only the skill', async () => {
  const { ctx, home, repo, g } = setup();
  const r0 = readProjectSkill(ctx, { project: '~/dev/app', name: 'deploy' });
  assert.equal(r0.files.length, 1);
  // edit SKILL.md with the hash read: ok, previous version backed up
  const w1 = writeProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', file: 'SKILL.md', content: 'v2\n', expectHash: r0.hash });
  assert.equal(readFileSync(join(repo, '.claude/skills/deploy/SKILL.md'), 'utf8'), 'v2\n');
  assert.ok(w1.backup && existsSync(join(home, w1.backup.slice(2), 'SKILL.md')));
  // a stale hash is refused
  assert.throws(() => writeProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', file: 'SKILL.md', content: 'v3\n', expectHash: r0.hash }), /changed/);
  // expectHash '' = create only
  assert.throws(() => writeProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', file: 'SKILL.md', content: 'x', expectHash: '' }), /already exists/);
  const w2 = writeProjectSkill(ctx, { project: '~/dev/app', name: 'review', file: 'SKILL.md', content: '---\ndescription: R\n---\n', expectHash: '' });
  assert.equal(w2.created, true); assert.equal(w2.backup, null);
  // a whole directory replaces the files (a copy from another machine)
  writeProjectSkill(ctx, { project: '~/dev/app', name: 'review', files: [{ path: 'SKILL.md', content: 'copied\n', encoding: 'utf8' }, { path: 'scripts/run.sh', content: 'echo\n', encoding: 'utf8', mode: 0o755 }] });
  assert.equal(readFileSync(join(repo, '.claude/skills/review/scripts/run.sh'), 'utf8'), 'echo\n');
  assert.throws(() => writeProjectSkill(ctx, { project: '~/dev/app', name: 'review', files: [{ path: 'x.md', content: '', encoding: 'utf8' }] }), /SKILL.md/);
  assert.throws(() => writeProjectSkill(ctx, { project: '~/dev/app', name: '../x', file: 'SKILL.md', content: '' }), /name/);
  // commit only the skill: a staged README change stays staged and uncommitted
  writeFileSync(join(repo, 'README.md'), 'other\n'); g('add', 'README.md');
  const c = await commitProjectSkill(ctx, { project: '~/dev/app', name: 'review', message: 'Add review skill' });
  assert.equal(c.committed, true);
  assert.deepEqual((c.files || []).sort(), ['.claude/skills/review/SKILL.md', '.claude/skills/review/scripts/run.sh']);
  assert.match(g('status', '--porcelain'), /^M  README.md/m);
  assert.equal((await commitProjectSkill(ctx, { project: '~/dev/app', name: 'review' })).committed, false);
  // remove: needs confirm, keeps a backup
  // 0.23.4: without confirm a dry run that changes nothing
  const dry: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'review' });
  assert.equal(dry.dryRun, true);
  assert.ok(existsSync(join(repo, '.claude/skills/review')));
  const rm: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'review', confirm: true });
  assert.ok(!existsSync(join(repo, '.claude/skills/review')));
  assert.ok(existsSync(join(home, rm.backup!.slice(2), 'scripts', 'run.sh')));
});

test('0.18.2: .agents/skills for Codex and Antigravity - list with links, skills.json sources, link, copy over a link', async () => {
  const { ctx, home, repo, g } = setup();
  // a real Codex/Antigravity copy, and a project that lets Antigravity read .claude/skills through skills.json
  mkdirSync(join(repo, '.agents', 'skills', 'lint'), { recursive: true });
  writeFileSync(join(repo, '.agents', 'skills', 'lint', 'SKILL.md'), '---\nname: lint\ndescription: Lints\n---\n');
  writeFileSync(join(repo, '.agents', 'skills.json'), JSON.stringify({ entries: [{ path: '.claude/skills' }] }));
  let p = (await listProjectSkills(ctx, { paths: ['~/dev/app'] })).projects[0] as any;
  assert.deepEqual(p.skills.map((s: any) => s.name), ['deploy']);
  assert.deepEqual(p.agents.map((s: any) => [s.name, s.link, s.git]), [['lint', null, 'untracked']]);
  assert.deepEqual(p.agySources, [{ path: '.claude/skills', skills: [{ name: 'deploy', hash: p.skills[0].hash }] }]);
  // link: .agents/skills/deploy -> ../../.claude/skills/deploy (relative), the same hash, listed as a link to claude
  const l = linkProjectSkill(ctx, { project: '~/dev/app', name: 'deploy' });
  assert.equal(l.linked, true);
  assert.equal(readlinkSync(join(repo, '.agents/skills/deploy')), '../../.claude/skills/deploy');
  assert.equal(linkProjectSkill(ctx, { project: '~/dev/app', name: 'deploy' }).linked, false);
  assert.throws(() => linkProjectSkill(ctx, { project: '~/dev/app', name: 'nope' }), /no skill nope/);
  p = (await listProjectSkills(ctx, { paths: ['~/dev/app'] })).projects[0] as any;
  const d = p.agents.find((s: any) => s.name === 'deploy');
  assert.equal(d.link, 'claude');
  assert.equal(d.hash, p.skills[0].hash);
  assert.equal(readProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', dir: 'agents' }).link, '~/dev/app/.claude/skills/deploy');
  // an edit through the link is refused; a whole copy replaces the link with a real directory, the Claude copy stays
  assert.throws(() => writeProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', dir: 'agents', file: 'SKILL.md', content: 'x' }), /is a link to/);
  const w = writeProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', dir: 'agents', files: [{ path: 'SKILL.md', content: '---\nname: deploy\ndescription: Codex version\n---\n' }] });
  assert.equal((w as any).unlinked, '~/dev/app/.claude/skills/deploy');
  assert.ok(!lstatSync(join(repo, '.agents/skills/deploy')).isSymbolicLink());
  assert.match(readFileSync(join(repo, '.claude/skills/deploy/SKILL.md'), 'utf8'), /Deploys the app/);
  // linking again backs the real directory up first
  const l2 = linkProjectSkill(ctx, { project: '~/dev/app', name: 'deploy' });
  assert.ok(l2.backup && existsSync(join(home, l2.backup.slice(2), 'SKILL.md')));
  // removing a link removes the link only
  const rm: any = await removeProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', dir: 'agents', confirm: true });
  assert.equal(rm.backup, null);
  assert.ok(!existsSync(join(repo, '.agents/skills/deploy')));
  assert.ok(existsSync(join(repo, '.claude/skills/deploy/SKILL.md')));
  // commit of an .agents skill commits that folder only
  const c = await commitProjectSkill(ctx, { project: '~/dev/app', name: 'lint', dir: 'agents' });
  assert.deepEqual(c.files, ['.agents/skills/lint/SKILL.md']);
  assert.match(g('status', '--porcelain'), /\?\? \.agents\/skills\.json/);
  assert.throws(() => readProjectSkill(ctx, { project: '~/dev/app', name: 'lint', dir: 'codex' }), /dir: claude/);
});

test('0.18.2: .agents/skills that is itself a link to ../.claude/skills - every skill linked, writes through it refused', async () => {
  const { ctx, repo } = setup();
  mkdirSync(join(repo, '.agents'), { recursive: true });
  symlinkSync('../.claude/skills', join(repo, '.agents', 'skills'));
  const p = (await listProjectSkills(ctx, { paths: ['~/dev/app'] })).projects[0] as any;
  assert.equal(p.agentsFolder, 'claude');
  assert.deepEqual(p.agents.map((s: any) => [s.name, s.link]), [['deploy', 'claude']]);
  assert.throws(() => writeProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', dir: 'agents', files: [{ path: 'SKILL.md', content: 'x' }] }), /is a link to .claude\/skills/);
  await assert.rejects(removeProjectSkill(ctx, { project: '~/dev/app', name: 'deploy', dir: 'agents', confirm: true }), /is a link to .claude\/skills/);
  assert.equal(linkProjectSkill(ctx, { project: '~/dev/app', name: 'deploy' }).linked, false);
  assert.match(readFileSync(join(repo, '.claude/skills/deploy/SKILL.md'), 'utf8'), /Deploys the app/);
});
