// 0.27.0 armory agents, contract A5, A7, A8: mode "repo" with kind agent (status, read, prepare on a throwaway
// repository with a local bare origin: the agent marker, the canon and derived files, one commit on a new branch in a
// new worktree, no push, the main checkout untouched, refusals), the project agents of registered checkouts
// (armory.projectAgents.list / .read) and armory.import.fetch with kind agent (one .md file or a folder with AGENT.md).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { repoStatus, repoPrepare, repoRead, REFUSALS, parseAgentMarker } from '../armory/librepo.mjs';
import { importFetch, IMPORT_REFUSALS } from '../armory/libimport.mjs';
import { listProjectAgents, readProjectAgent } from '../armory/projagents.mjs';
import { renderAgent, REPO_AGENT_MARKER, type RenderedAgent } from '../armory/agentfmt.mjs';
import { filesHash } from '../armory/model.mjs';
import { sha256 } from '../armory/util.mjs';
import { call } from '../armory/agentapi.mjs';
import type { NodeCtx } from '../armory/inventory.mjs';

const work = mkdtempSync(join(tmpdir(), 'longhall-agents-repo-'));
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const md = (name: string, body = `You review ${name}.`) => `---\nname: ${name}\ndescription: Reviews ${name}\n---\n\n${body}\n`;
const libHash = (text: string) => filesHash([{ path: 'AGENT.md', content: text, encoding: 'utf8' }]);
const r = (tool: 'codex' | 'antigravity', name: string, text: string) => (renderAgent(tool, name, text, null, `me/${name}`) as RenderedAgent).content;
/** the agent as the hub sends it to prepare: the canon and the files derived for the bound tools */
const lib = (name: string, text = md(name), tools: ('claude' | 'codex' | 'antigravity')[] = ['claude', 'codex', 'antigravity']) => ({
  name, section: 'me', hash: libHash(text),
  files: [
    ...(tools.includes('claude') ? [{ path: `.claude/agents/${name}.md`, content: text }] : []),
    ...(tools.includes('codex') ? [{ path: `.codex/agents/${name}.toml`, content: r('codex', name, text) }] : []),
    ...(tools.includes('antigravity') ? [{ path: `.agents/agents/${name}.md`, content: r('antigravity', name, text) }] : []),
  ],
});

before(() => {
  const cfg = join(work, 'gitconfig');
  writeFileSync(cfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  process.env.GIT_CONFIG_GLOBAL = cfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
});
after(() => rmSync(work, { recursive: true, force: true }));

let n = 0;
function setup(files: Record<string, string> = {}) {
  const root = join(work, `n${++n}`);
  const home = join(root, 'home');
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  mkdirSync(home, { recursive: true });
  git(root, 'init', '-q', '--bare', origin);
  for (const [p, c] of Object.entries({ 'README.md': 'app\n', ...files })) put(join(seed, p), c);
  git(seed, 'init', '-q'); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', origin); git(seed, 'push', '-q', 'origin', 'main');
  mkdirSync(join(home, 'dev'), { recursive: true });
  git(join(home, 'dev'), 'clone', '-q', origin, 'app');
  const app = join(home, 'dev', 'app');
  const ctx: NodeCtx = { name: 'alpha', home, claudeDir: join(home, '.claude'), stateDir: join(root, 'state'), rolesDir: null, directories: [app] };
  return { root, home, origin, app, ctx };
}

test('repo mode, kind agent: status of the canon, the derived files and the marker in the default branch and the working tree', async () => {
  const text = md('reviewer');
  const { ctx, app } = setup({
    '.claude/agents/reviewer.md': text,
    '.codex/agents/reviewer.toml': r('codex', 'reviewer', text),
    [REPO_AGENT_MARKER]: JSON.stringify({ version: 1, agents: { reviewer: { section: 'me', name: 'reviewer', hash: libHash(text) } }, note: 'kept' }),
  });
  writeFileSync(join(app, '.claude', 'agents', 'reviewer.md'), md('reviewer', 'Local edit.'));
  const st = await repoStatus(ctx, { project: '~/dev/app', kind: 'agent', agents: ['other'] }) as any;
  assert.equal(st.ok, true); assert.equal(st.kind, 'agent'); assert.equal(st.base, 'origin/main');
  assert.equal(st.skills, undefined);
  const rv = st.agents.find((a: any) => a.name === 'reviewer');
  assert.deepEqual(rv.marker, { section: 'me', name: 'reviewer', hash: libHash(text) });
  assert.equal(rv.defaultHash, libHash(text));
  assert.equal(rv.worktreeHash, libHash(md('reviewer', 'Local edit.')));
  assert.deepEqual(rv.derived.codex, { path: '.codex/agents/reviewer.toml', defaultHash: sha256(r('codex', 'reviewer', text)), worktreeHash: sha256(r('codex', 'reviewer', text)) });
  assert.deepEqual(rv.derived.antigravity, { path: '.agents/agents/reviewer.md', defaultHash: null, worktreeHash: null });
  const other = st.agents.find((a: any) => a.name === 'other');
  assert.deepEqual([other.marker, other.defaultHash, other.worktreeHash], [null, null, null]);
  // read from the working tree and from origin/<default>
  const w = await repoRead(ctx, { project: '~/dev/app', kind: 'agent', name: 'reviewer', from: 'worktree' }) as any;
  assert.deepEqual(w.files.map((f: any) => [f.path, f.content]), [['AGENT.md', md('reviewer', 'Local edit.')]]);
  const d = await repoRead(ctx, { project: '~/dev/app', kind: 'agent', name: 'reviewer', from: 'default' }) as any;
  assert.equal(d.hash, libHash(text)); assert.equal(d.files[0].content, text);
  const none = await repoRead(ctx, { project: '~/dev/app', kind: 'agent', name: 'other', from: 'default' }) as any;
  assert.equal(none.ok, false); assert.equal(none.refused, 'no such agent');
  // a skill status without kind is unchanged (no agents field)
  const sk = await repoStatus(ctx, { project: '~/dev/app' }) as any;
  assert.ok(Array.isArray(sk.skills) && sk.agents === undefined);
  await assert.rejects(repoStatus(ctx, { project: '~/dev/app', kind: 'role' }), /kind: skill \| agent/);
});

test('repo mode, kind agent: prepare = a dry run, then one commit with the agent files and the marker on a new branch; no push, the checkout untouched', async () => {
  const { ctx, app, origin } = setup({ [REPO_AGENT_MARKER]: JSON.stringify({ version: 1, agents: {}, extra: 1 }) });
  put(join(app, 'local.txt'), 'untracked\n');
  const remoteBefore = git(dirname(origin), 'ls-remote', origin);
  const a = lib('reviewer');
  const dry = await repoPrepare(ctx, { project: '~/dev/app', kind: 'agent', agents: [a] }) as any;
  assert.equal(dry.ok, true); assert.equal(dry.dryRun, true); assert.equal(dry.kind, 'agent');
  assert.equal(dry.agents[0].change, 'add');
  assert.deepEqual(dry.agents[0].added, a.files.map(f => f.path));
  const res = await repoPrepare(ctx, { project: '~/dev/app', kind: 'agent', agents: [a], confirm: true }) as any;
  assert.equal(res.ok, true, JSON.stringify(res)); assert.equal(res.pushed, false);
  assert.deepEqual(res.files, [...a.files.map(f => f.path), REPO_AGENT_MARKER].sort());
  assert.match(res.message, /^Update library agents: reviewer$/);
  const wt = join(app, '.longhall-worktrees');
  const wtDir = realpathSync(join(wt, res.branch.split('/').pop()));
  for (const f of a.files) assert.equal(readFileSync(join(wtDir, f.path), 'utf8'), f.content);
  const mk = parseAgentMarker(readFileSync(join(wtDir, REPO_AGENT_MARKER), 'utf8')).marker!;
  assert.deepEqual(mk.agents.reviewer, { section: 'me', name: 'reviewer', hash: a.hash });
  assert.equal(mk.extra, 1, 'unknown marker keys kept');
  assert.equal(git(dirname(origin), 'ls-remote', origin), remoteBefore, 'nothing pushed');
  assert.equal(existsSync(join(app, '.claude', 'agents', 'reviewer.md')), false, 'the main checkout is never written');
  assert.equal(readFileSync(join(app, 'local.txt'), 'utf8'), 'untracked\n');
  // the status lists the prepared branch with the agent's hash; skills of that branch are empty
  const st = await repoStatus(ctx, { project: '~/dev/app', kind: 'agent', agents: ['reviewer'] }) as any;
  assert.deepEqual(st.agents[0].branches.map((b: any) => [b.branch, b.hash, b.merged]), [[res.branch, a.hash, false]]);
  const sk = await repoStatus(ctx, { project: '~/dev/app' }) as any;
  assert.deepEqual(sk.skills, []);
});

test('repo mode, kind agent: nothing to change, bad paths and hashes, a derived file that is a link in the base', async () => {
  const text = md('reviewer');
  const a = lib('reviewer', text, ['claude', 'codex']);
  const { ctx } = setup({ ...Object.fromEntries(a.files.map(f => [f.path, f.content])), [REPO_AGENT_MARKER]: JSON.stringify({ version: 1, agents: { reviewer: { section: 'me', name: 'reviewer', hash: a.hash } } }) });
  const same = await repoPrepare(ctx, { project: '~/dev/app', kind: 'agent', agents: [a] }) as any;
  assert.equal(same.ok, false); assert.equal(same.refused, REFUSALS.nothing);
  await assert.rejects(repoPrepare(ctx, { project: '~/dev/app', kind: 'agent', agents: [{ ...a, files: [{ path: '.claude/agents/other.md', content: text }] }] }), /bad file path/);
  await assert.rejects(repoPrepare(ctx, { project: '~/dev/app', kind: 'agent', agents: [{ ...a, hash: 'f'.repeat(64) }] }), /hash does not match/);
  await assert.rejects(repoPrepare(ctx, { project: '~/dev/app', kind: 'agent', agents: [{ name: 'x', section: 'me', files: [{ path: '.codex/agents/x.toml', content: 'x' }] }] }), /hash: the library hash/);
  await assert.rejects(repoPrepare(ctx, { project: '~/dev/app', kind: 'agent', agents: [] }), /agents: \[/);
  // only a derived file changes (Antigravity added): an update with the given hash
  const plus = lib('reviewer', text);
  const up = await repoPrepare(ctx, { project: '~/dev/app', kind: 'agent', agents: [plus] }) as any;
  assert.equal(up.agents[0].change, 'update'); assert.deepEqual(up.agents[0].added, ['.agents/agents/reviewer.md']);
  // a link in the base at a path Longhall writes: refused, the worktree and branch removed again
  const { ctx: c2, app: app2 } = setup({ 'elsewhere.md': 'x\n' });
  const seed2 = join(dirname(dirname(dirname(app2))), 'seed');
  mkdirSync(join(seed2, '.claude', 'agents'), { recursive: true });
  symlinkSync('../../elsewhere.md', join(seed2, '.claude', 'agents', 'reviewer.md'));
  git(seed2, 'add', '-A'); git(seed2, 'commit', '-q', '-m', 'link'); git(seed2, 'push', '-q', 'origin', 'main');
  git(app2, 'fetch', '-q', 'origin');
  const link = await repoPrepare(c2, { project: '~/dev/app', kind: 'agent', agents: [lib('reviewer')], confirm: true }) as any;
  assert.equal(link.ok, false); assert.equal(link.refused, REFUSALS.folderLink, JSON.stringify(link));
  assert.equal(link.cleanup.complete, true);
  assert.deepEqual(git(app2, 'for-each-ref', '--format=%(refname)', 'refs/heads').trim().split('\n'), ['refs/heads/main']);
});

test('project agents: list and read the .claude/agents of the registered checkouts, by path or by project id', async () => {
  const { ctx, app } = setup();
  git(app, 'remote', 'set-url', 'origin', 'git@example.com:acme/app.git');
  put(join(app, '.claude', 'agents', 'reviewer.md'), md('reviewer'));
  put(join(app, '.claude', 'agents', 'notes.txt'), 'not an agent\n');
  symlinkSync(join(app, 'README.md'), join(app, '.claude', 'agents', 'linked.md'));
  const all = listProjectAgents(ctx, {});
  assert.deepEqual(all.agents.map(a => [a.name, a.checkout, a.path, a.hash, a.description]), [['reviewer', '~/dev/app', '~/dev/app/.claude/agents/reviewer.md', libHash(md('reviewer')), 'Reviews reviewer']]);
  const pid = all.agents[0].project!;
  assert.equal(pid, 'example.com/acme/app', 'project = the remote id');
  assert.equal(listProjectAgents(ctx, { project: pid }).agents.length, 1);
  assert.equal(listProjectAgents(ctx, { project: '~/dev/app' }).agents.length, 1);
  const rd = readProjectAgent(ctx, { project: '~/dev/app', name: 'reviewer' });
  assert.deepEqual(rd.files.map(f => [f.path, f.content, f.encoding]), [['AGENT.md', md('reviewer'), 'utf8']]);
  assert.equal(rd.hash, libHash(md('reviewer')));
  assert.equal(readProjectAgent(ctx, { project: pid, name: 'reviewer' }).hash, rd.hash);
  assert.throws(() => readProjectAgent(ctx, { project: '~/dev/app', name: 'missing' }), /no agent missing/);
  assert.throws(() => readProjectAgent(ctx, { project: '~/dev/app', name: 'linked' }), /not a regular file/);
  assert.throws(() => readProjectAgent(ctx, { project: '~/dev/app', name: '../x' }), /name/);
  assert.throws(() => listProjectAgents(ctx, { project: 'example.com/none/repo' }), /no checkout/);
  const viaRpc = await call(ctx, 'armory.projectAgents.read', { project: '~/dev/app', name: 'reviewer' });
  assert.equal(viaRpc.hash, rd.hash);
});

test('import.fetch kind agent: one .md file, a folder with AGENT.md, refusals', async () => {
  const dir = join(work, 'imp');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  put(join(dir, '.claude', 'agents', 'reviewer.md'), md('reviewer'));
  put(join(dir, 'agents', 'helper', 'AGENT.md'), md('helper'));
  put(join(dir, 'agents', 'helper', 'extra.txt'), 'not imported\n');
  put(join(dir, 'notes.txt'), 'x\n');
  symlinkSync('../notes.txt', join(dir, 'agents', 'linked.md'));
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'init');
  const tmpRoot = join(work, 'imp-tmp');
  const o = { allowFile: true, tmpRoot };
  const f = await importFetch({ url: `file://${dir}`, path: '.claude/agents/reviewer.md', kind: 'agent' }, o) as any;
  assert.equal(f.ok, true, JSON.stringify(f));
  assert.deepEqual(f.files.map((x: any) => [x.path, x.content]), [['AGENT.md', md('reviewer')]]);
  assert.equal(f.name, 'reviewer'); assert.equal(f.hash, libHash(md('reviewer'))); assert.equal(f.description, 'Reviews reviewer');
  const g = await importFetch({ url: `file://${dir}`, path: 'agents/helper', kind: 'agent' }, o) as any;
  assert.deepEqual(g.files.map((x: any) => x.path), ['AGENT.md']); assert.equal(g.name, 'helper');
  const txt = await importFetch({ url: `file://${dir}`, path: 'notes.txt', kind: 'agent' }, o) as any;
  assert.equal(txt.refused, IMPORT_REFUSALS.noAgent);
  const nofile = await importFetch({ url: `file://${dir}`, path: 'agents', kind: 'agent' }, o) as any;
  assert.equal(nofile.refused, IMPORT_REFUSALS.noAgent);
  const ln = await importFetch({ url: `file://${dir}`, path: 'agents/linked.md', kind: 'agent' }, o) as any;
  assert.equal(ln.refused, IMPORT_REFUSALS.noAgent); assert.match(ln.detail, /symbolic link/);
  // a skill import of the same repository is unchanged (no SKILL.md)
  const sk = await importFetch({ url: `file://${dir}`, path: 'agents/helper' }, o) as any;
  assert.equal(sk.refused, IMPORT_REFUSALS.noSkill);
  await assert.rejects(importFetch({ url: `file://${dir}`, kind: 'role' }, o), /kind: skill \| agent/);
});
