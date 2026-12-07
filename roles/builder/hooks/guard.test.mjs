// node --test roles/builder/hooks/guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeBash, decide, segments } from './guard.mjs';

const onBranch = (g) => ({ branch: () => g, protectedBranches: () => new Set(['main', 'master']) });
const blocked = (cmd, g = 'builder/x') => analyzeBash(cmd, '/repo', onBranch(g));

test('tokenizer: quotes, operators, substitutions', () => {
  const { segs, nested } = segments(`git commit -m "fix: a && b" && echo $(git push) ; ls 'x y'`);
  assert.deepEqual(segs[0], ['git', 'commit', '-m', 'fix: a && b']);
  assert.deepEqual(nested, ['git push']);
  assert.deepEqual(segs.at(-1), ['ls', 'x y']);
});

test('push is blocked in every form', () => {
  for (const c of [
    'git push', 'git push -u origin builder/x', 'git -C /repo push', 'git -c core.x=1 push --force',
    'npm test && git push', 'FOO=1 git push', 'env -u X git push', 'bash -c "git push origin HEAD"',
    'sh -lc \'cd /repo && git push\'', 'eval git push', 'echo $(git push)', 'sudo git push', '/usr/bin/git push',
    'gh pr create --fill', 'gh pr merge 12', 'timeout 30 git push',
  ]) assert.ok(blocked(c), `should block: ${c}`);
});

test('ordinary git and other commands pass', () => {
  for (const c of [
    'git status', 'git log --grep push', 'git commit -m "I do not git push"', 'git diff main...HEAD',
    'npm test', 'git switch -c builder/new', 'echo push', 'gh pr view 12', 'git fetch origin', 'grep -r "git push" docs',
  ]) assert.equal(blocked(c), null, `should not block: ${c}`);
});

test('commit/merge on main and master blocked, on own branch not', () => {
  assert.ok(blocked('git commit -m x', 'main'));
  assert.ok(blocked('git commit -am x', 'master'));
  assert.ok(blocked('git merge builder/x', 'main'));
  assert.ok(blocked('git cherry-pick abc', 'main'));
  assert.equal(blocked('git commit -m x', 'builder/x'), null);
  assert.equal(blocked('git rebase --abort', 'main'), null);
});

test('branch switch within the same command', () => {
  assert.ok(blocked('git checkout main && git commit -m x', 'builder/x'));
  assert.equal(blocked('git switch -c builder/y && git commit -m x', 'main'), null);
});

test('mcp: external communication blocked, reads allowed', () => {
  for (const t of ['mcp__gmail__send_email', 'mcp__gmail-drafts__send_draft', 'mcp__drive__share_file', 'mcp__claude-in-chrome__navigate', 'mcp__computer-use__screenshot', 'mcp__slack__post_message'])
    assert.ok(decide({ tool_name: t, tool_input: {} }), t);
  for (const t of ['mcp__gmail__search_emails', 'mcp__drive__read_file', 'mcp__tasks__query_tasks', 'mcp__playwright__browser_navigate'])
    assert.equal(decide({ tool_name: t, tool_input: {} }), null, t);
});

test('real repo: edit and commit on main blocked, on a branch not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a');
  assert.ok(decide({ tool_name: 'Write', tool_input: { file_path: join(dir, 'a.txt') }, cwd: dir }));
  assert.ok(decide({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: dir }));
  assert.ok(decide({ tool_name: 'Bash', tool_input: { command: `cd ${dir} && git commit -m x` }, cwd: '/' }));
  g('switch', '-q', '-c', 'builder/test');
  assert.equal(decide({ tool_name: 'Write', tool_input: { file_path: join(dir, 'a.txt') }, cwd: dir }), null);
  assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: dir }), null);
  assert.ok(decide({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: dir }));
  // file outside the repo
  assert.equal(decide({ tool_name: 'Write', tool_input: { file_path: join(tmpdir(), 'outside-repo-xyz.txt') }, cwd: dir }), null);
});

test('indirect push: variable, ${}, export, alias, eval, set --, unknown variable, git alias, function, xargs', () => {
  const o = { ...onBranch('builder/x'), gitAlias: () => null };
  for (const c of [
    'g=git; $g push', 'G=git; ${G} push', 'export G=git && $G push origin x', 'declare -x G=git; "$G" push',
    'alias g=git; g push', "alias gp='git push'; gp", 'g=git; eval "$g push"', 'set -- git push; "$@"',
    '$UNKNOWN push', '${CMD} push origin HEAD', 'g="git push"; $g', 'git -c alias.p=push p', 'git config alias.p push',
    'f(){ git "$@"; }; f push', 'function f { git "$@"; }; f push', 'echo push | xargs git',
  ]) assert.ok(analyzeBash(c, '/repo', o), `should block: ${c}`);
  for (const c of ['g=git; $g status', 'G=git; ${G} log --grep push', 'alias ll="ls -la"; ll', 'echo $HOME', 'X=1; echo $X', 'npm run build && $EDITOR notes.md'])
    assert.equal(analyzeBash(c, '/repo', o), null, `should not block: ${c}`);
});

test('git identity: Builder does not set it (-c user.*, --author, GIT_AUTHOR_*, git config user.*), reading allowed', () => {
  for (const c of ['git -c user.name=X -c user.email=x@y commit -m y', 'git commit --author="X <x@y>" -m z', 'GIT_AUTHOR_NAME=X git commit -m y',
    'export GIT_COMMITTER_EMAIL=a@b', 'git config user.email a@b', 'git config --local user.name "Alice Example"', 'env GIT_AUTHOR_EMAIL=a@b git commit -m x'])
    assert.match(blocked(c) || '', /git identity/, c);
  for (const c of ['git config --get user.name', 'git config user.name', 'git config --list', 'git log --format=%an'])
    assert.equal(blocked(c), null, c);
});

test('real repo: git alias pointing at push (git config alias.*) blocked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-alias-'));
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  g('init', '-q', '-b', 'builder/x');
  g('config', 'alias.shove', 'push origin HEAD');
  g('config', 'alias.st', 'status');
  assert.ok(decide({ tool_name: 'Bash', tool_input: { command: 'git shove' }, cwd: dir }));
  assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 'git st' }, cwd: dir }), null);
});
