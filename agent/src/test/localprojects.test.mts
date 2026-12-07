// Local projects (0.23.30): the folder picker (projects.dirs), a new folder (projects.mkdir, mkdir -p inside HOME,
// optional git init) and a remote for a folder without one (projects.addRemote: git init when needed, then
// `git remote add origin`) - on a throwaway HOME, through the agent's own dispatch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lh-local-')));
const home = join(root, 'home');
const outside = join(root, 'outside');
mkdirSync(join(home, 'dev', 'app', '.git'), { recursive: true });
mkdirSync(join(home, 'dev', 'Notes'), { recursive: true });
mkdirSync(join(home, 'dev', '.hidden'), { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(join(home, 'dev', 'file.txt'), 'x');
symlinkSync(outside, join(home, 'dev', 'escape'));
process.env.HOME = home;
const gitcfg = join(root, 'gitconfig');
writeFileSync(gitcfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = gitcfg;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.LONGHALL_STATE_DIR = join(root, 'state');
process.env.LONGHALL_CONFIG = join(root, 'agent.json');
process.env.LONGHALL_SOCK = join(root, 'state', 'agent.sock');
const R = await import('../repos.mjs');
const { Agent, FEATURES } = await import('../server.mjs');
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('the agent announces local-projects', () => { assert.ok(FEATURES.includes('local-projects')); });

test('projects.dirs: folders of a home folder in ~ form, git marked, hidden only on request, nothing outside HOME', () => {
  const l = R.listDirs('~/dev');
  assert.equal(l.path, '~/dev');
  assert.equal(l.parent, '~');
  assert.equal(l.home, home);
  // a link to a folder outside HOME is listed (it is a folder) but cannot be opened
  assert.deepEqual(l.dirs.map(d => d.name), ['app', 'escape', 'Notes']);
  assert.equal(l.dirs.find(d => d.name === 'app')!.git, true);
  assert.equal(l.dirs.find(d => d.name === 'Notes')!.path, '~/dev/Notes');
  assert.ok(R.listDirs('~/dev', { hidden: true }).dirs.some(d => d.name === '.hidden'));
  const top = R.listDirs();
  assert.equal(top.path, '~'); assert.equal(top.parent, null);
  assert.throws(() => R.listDirs('~/dev/escape'), /inside/);
  assert.throws(() => R.listDirs(outside), /inside/);
  assert.throws(() => R.listDirs('/'), /inside/);
  assert.throws(() => R.listDirs('~/dev/../..'), /\.\./);
  assert.throws(() => R.listDirs('~/dev/nope'), /does not exist/);
  assert.throws(() => R.listDirs('~/dev/file.txt'), /not a folder/);
});

test('projects.mkdir: mkdir -p inside HOME, an empty folder accepted, a non-empty one, a file and outside HOME refused; git init', async () => {
  const a = await R.makeLocalDir('~/work/new/notes');
  assert.equal(a.path, join(home, 'work', 'new', 'notes')); assert.equal(a.created, true); assert.equal(a.gitInit, false);
  assert.ok(existsSync(a.path)); assert.ok(!existsSync(join(a.path, '.git')));
  const again = await R.makeLocalDir('~/work/new/notes');
  assert.equal(again.created, false, 'an existing empty folder is used');
  const g = await R.makeLocalDir('~/work/withgit', { gitInit: true });
  assert.ok(existsSync(join(g.path, '.git', 'HEAD')));
  assert.equal(git(g.path, 'remote'), '', 'no remote');
  await assert.rejects(R.makeLocalDir('~/dev'), /not empty/);
  await assert.rejects(R.makeLocalDir('~/dev/file.txt'), /not a folder/);
  await assert.rejects(R.makeLocalDir(join(outside, 'x')), /inside/);
  await assert.rejects(R.makeLocalDir('~/dev/escape/x'), /inside/);
  await assert.rejects(R.makeLocalDir('~'), /home directory itself/);
  await assert.rejects(R.makeLocalDir('~/a/../../x'), /\.\./);
  await assert.rejects(R.makeLocalDir(''), /folder/);
  assert.ok(!existsSync(join(outside, 'x')));
});

test('projects.addRemote: git init when needed, origin added (nothing pushed); the same remote kept, another refused, bad URLs refused', async () => {
  const d = (await R.makeLocalDir('~/work/plain')).path;
  writeFileSync(join(d, 'a.txt'), 'a');
  const r = await R.addRemote('~/work/plain', 'git@github.com:Acme/Plain.git');
  assert.deepEqual({ ...r }, { path: d, url: 'git@github.com:Acme/Plain.git', remote: 'github.com/Acme/Plain', initialized: true, already: false });
  assert.equal(git(d, 'config', '--get', 'remote.origin.url'), 'git@github.com:Acme/Plain.git');
  assert.equal(git(d, 'status', '--porcelain'), '?? a.txt', 'nothing committed');
  const same = await R.addRemote(d, 'https://GitHub.com/Acme/Plain');
  assert.equal(same.already, true); assert.equal(same.initialized, false); assert.equal(same.url, 'git@github.com:Acme/Plain.git');
  await assert.rejects(R.addRemote(d, 'git@github.com:Acme/Other.git'), /already git@github.com:Acme\/Plain.git/);
  // a repository without a remote: no second init
  const g = (await R.makeLocalDir('~/work/repo', { gitInit: true })).path;
  const r2 = await R.addRemote(g, 'https://example.com/team/repo.git');
  assert.equal(r2.initialized, false);
  for (const u of ['/srv/git/x.git', 'file:///tmp/x', 'ext::sh -c x', '-uhack', 'https://h/a b', 'https://h/a;rm']) await assert.rejects(R.addRemote(g, u), /url/, u);
  await assert.rejects(R.addRemote(outside, 'git@github.com:a/b.git'), /inside/);
  await assert.rejects(R.addRemote('~/work/none', 'git@github.com:a/b.git'), /does not exist/);
});

test('dispatch: projects.dirs / mkdir / addRemote and scan reports whether local folders exist', async () => {
  const agent: any = Object.create(Agent.prototype);
  agent.log = () => {};
  const l = await agent.dispatch(null, 'projects.dirs', { path: '~/dev' });
  assert.equal(l.path, '~/dev');
  const m = await agent.dispatch(null, 'projects.mkdir', { path: '~/work/viarpc', gitInit: true });
  assert.ok(existsSync(join(m.path, '.git')));
  const a = await agent.dispatch(null, 'projects.addRemote', { path: '~/work/viarpc', url: 'git@github.com:Acme/Via.git' });
  assert.equal(a.remote, 'github.com/Acme/Via');
  const sc = await agent.dispatch(null, 'projects.scan', { roots: ['~/work'], paths: [], local: ['~/work/plain', '~/work/gone'] });
  assert.deepEqual(sc.local, [{ path: join(home, 'work', 'plain'), exists: true }, { path: join(home, 'work', 'gone'), exists: false }]);
  assert.ok(sc.repos.some((x: any) => x.path === join(home, 'work', 'viarpc') && x.remote === 'github.com/Acme/Via'));
});
