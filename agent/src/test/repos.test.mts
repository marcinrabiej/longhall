// Projects registry on the agent (0.17.0): remote normalization, scan of real repositories (ahead, changes, worktree),
// clone jobs (through a url.insteadOf to a local bare repository) and agent.json folders - all on a throwaway HOME.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lh-repos-')));
const home = join(root, 'home');
mkdirSync(join(home, 'dev'), { recursive: true });
process.env.HOME = home;
const gitcfg = join(root, 'gitconfig');
const origin = join(root, 'origin.git');
writeFileSync(gitcfg, `[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[url "${origin}"]\n\tinsteadOf = https://github.com/Acme/App.git\n`);
process.env.GIT_CONFIG_GLOBAL = gitcfg;
process.env.GIT_CONFIG_NOSYSTEM = '1';
const R = await import('../repos.mjs');
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// an origin with one commit
git(root, 'init', '-q', '--bare', origin);
const seed = join(root, 'seed'); git(root, 'clone', '-q', origin, seed);
writeFileSync(join(seed, 'README.md'), 'app\n'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'one'); git(seed, 'push', '-q', 'origin', 'HEAD:main');

test('normalizeRemote: one identity for ssh, scp-like and https forms; null for local paths and helpers', () => {
  for (const u of ['git@github.com:Acme/App.git', 'ssh://git@github.com:22/Acme/App', 'https://github.com/Acme/App/', 'https://user@GitHub.com/Acme/App.git'])
    assert.equal(R.normalizeRemote(u), 'github.com/Acme/App', u);
  assert.equal(R.normalizeRemote('https://git-codecommit.eu-central-1.amazonaws.com/v1/repos/assistant'), 'git-codecommit.eu-central-1.amazonaws.com/v1/repos/assistant');
  for (const u of ['/srv/git/app.git', './app', 'file:///srv/app.git', 'C:foo', 'codecommit::eu-central-1://assistant', '-uhack', '', null]) assert.equal(R.normalizeRemote(u as any), null, String(u));
  assert.equal(R.cloneableUrl('git@github.com:a/b.git'), true);
  assert.equal(R.cloneableUrl('https://github.com/a/b; rm -rf ~'), false);
  assert.equal(R.cloneableUrl('ext::sh -c touch% /tmp/x'), false);
});

test('scan: repositories under a root and extra paths - remote, branch, ahead, changes, worktree; no-remote and plain folders', async () => {
  const app = join(home, 'dev', 'app');
  git(home, 'clone', '-q', 'https://github.com/Acme/App.git', app);
  git(app, 'remote', 'set-url', 'origin', 'git@github.com:Acme/App.git');
  writeFileSync(join(app, 'a.txt'), 'a\n'); git(app, 'add', '.'); git(app, 'commit', '-qm', 'local');
  writeFileSync(join(app, 'untracked.txt'), 'x\n');
  git(app, 'worktree', 'add', '-q', join(home, 'dev', 'app-wt'), '-b', 'feature');
  const local = join(home, 'dev', 'local-only'); mkdirSync(local); git(local, 'init', '-q');
  mkdirSync(join(home, 'dev', 'plain'));
  const elsewhere = join(home, 'work', 'other'); mkdirSync(elsewhere, { recursive: true }); git(elsewhere, 'init', '-q');
  const r = await R.scanRepos(['~/dev', '~/missing'], [elsewhere]);
  assert.deepEqual(r.roots.map(x => x.exists), [true, false]);
  const by = Object.fromEntries(r.repos.map(x => [x.path, x]));
  assert.deepEqual(Object.keys(by).sort(), [app, join(home, 'dev', 'app-wt'), local, elsewhere].sort());
  assert.equal(by[app].remote, 'github.com/Acme/App');
  assert.equal(by[app].branch, 'main');
  assert.equal(by[app].ahead, 1);
  assert.equal(by[app].changed, 1);
  assert.equal(by[app].worktreeOf, null);
  assert.equal(by[join(home, 'dev', 'app-wt')].worktreeOf, app);
  assert.equal(by[join(home, 'dev', 'app-wt')].branch, 'feature');
  assert.equal(by[local].remote, null);
});

test('clone: a background job into a new folder inside HOME; a failing remote reports git\'s message; bad targets refused', async () => {
  const jobs = new R.CloneJobs();
  const target = join(home, 'dev', 'cloned');
  const j = jobs.start({ url: 'https://github.com/Acme/App.git', path: '~/dev/cloned' });
  assert.equal(j.status, 'running');
  // a second clone into the same folder is refused: still running, or (a fast local clone) already finished
  assert.throws(() => jobs.start({ url: 'https://github.com/Acme/App.git', path: '~/dev/cloned' }), /already running|already exists/);
  for (let i = 0; i < 200 && jobs.list()[0].status === 'running'; i++) await new Promise(r => setTimeout(r, 25));
  assert.equal(jobs.list()[0].status, 'ok', jobs.list()[0].error || '');
  assert.ok(existsSync(join(target, 'README.md')));
  const bad = jobs.start({ url: 'https://example.invalid/none/repo.git', path: '~/dev/never' });
  for (let i = 0; i < 400 && jobs.list().find(x => x.id === bad.id)!.status === 'running'; i++) await new Promise(r => setTimeout(r, 25));
  const b = jobs.list().find(x => x.id === bad.id)!;
  assert.equal(b.status, 'failed');
  assert.ok(b.error && b.error.length > 0);
  assert.throws(() => R.cloneTarget('~/dev/cloned'), /already exists/);
  assert.throws(() => R.cloneTarget(join(root, 'outside')), /inside/);
  assert.throws(() => R.cloneTarget('~/dev/../../x'), /inside|\.\./);
  assert.throws(() => jobs.start({ url: '/srv/app.git', path: '~/dev/z' }), /url/);
});

test('folders: written to agent.json in ~ form, other keys kept, bad entries refused', () => {
  const file = join(root, 'agent.json');
  writeFileSync(file, JSON.stringify({ name: 'laptop', directories: ['~/old'], codex: { x: 1 } }));
  const out = R.writeDirectories([join(home, 'dev', 'app'), '~/dev/app/', '/srv/data'], file);
  assert.deepEqual(out, [join(home, 'dev', 'app'), '/srv/data']);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(raw, { name: 'laptop', directories: ['~/dev/app', '/srv/data'], codex: { x: 1 } });
  assert.throws(() => R.writeDirectories(['relative/x'], file), /absolute/);
  assert.throws(() => R.writeDirectories(['~/a/../b'], file), /absolute/);
});
