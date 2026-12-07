// Library editing, the deploy bar and imports (slice B5) through the server API with two REAL agents
// (agent/dist/agent.mjs) on throwaway HOMEs and a third machine that is never online: refusals before bindings.json
// exists and for service tokens; every binding operation with the rollback mirror and the auto-commit, a stale
// expectHash answered with the current state; a skill's files edited with its metadata kept; a role's skill list;
// the pending list of every machine (an offline one reported, dot keys, a stable hash) and the deploy of all of them
// with one machine failing; adopting and promoting with bindings.json in use (a binding is written, the node lists
// cannot be edited by hand, a bound skill cannot be removed); imports from a project, a machine and a local git
// repository with the provenance record (not delivered), every refusal through the hub, an agent too old for git
// imports; "Connect to library" (import + a repo binding). Needs `npm run build` in agent/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { normalizeRemote, REGISTRY_KEY } from '../src/projects.mjs';
import { skillFilesHash, filesHash } from '../../agent/src/armory/model.mjs';
import { LICENCE_WARNINGS } from '../src/armory/libedit.mjs';
import { IMPORT_REFUSALS } from '../../agent/src/armory/libimport.mjs';
import { REPO_REASONS } from '../src/armory/librepo.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const collectorDir = join(repo, 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 10000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
const TOKEN = 'libedit-test-token';
const URL = 'https://example.com/acme/app.git';
const PID = normalizeRemote(URL)!;

interface Node { name: string; root: string; home: string; state: string; sock: string; proc: ChildProcess | null }
const nodes: Record<string, Node> = {};
let db: Db, hub: Hub, srv: LonghallServer, base: string;
const work = mkdtempSync(join(tmpdir(), 'longhall-libedit-int-'));
const PERSONAL = join(work, 'personal-armory');
const ORIGIN = join(work, 'origin.git'), SEED = join(work, 'seed');
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const commits = () => Number(git(PERSONAL, 'rev-list', '--count', 'HEAD').trim());
const bindingsFile = () => JSON.parse(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'));
const nodeList = (n: string) => JSON.parse(readFileSync(join(PERSONAL, 'nodes', `${n}.json`), 'utf8')).skills;
const APP = () => join(nodes.alpha.home, 'dev', 'app');

function mkNode(name: string): Node {
  const root = join(work, name), home = join(root, 'home'), state = join(root, 'state');
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
  mkdirSync(state, { recursive: true });
  const dirs = name === 'alpha' ? [join(home, 'dev', 'app')] : [];
  writeFileSync(join(root, 'agent.json'), JSON.stringify({ name, directories: dirs, claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(root, 'no-tmux') }));
  return { name, root, home, state, sock: join(state, 'agent.sock'), proc: null };
}
function startAgent(n: Node) {
  const env = { ...process.env, HOME: n.home, LONGHALL_STATE_DIR: n.state, LONGHALL_CONFIG: join(n.root, 'agent.json'), LONGHALL_SOCK: n.sock, LONGHALL_HOME: join(n.root, 'share') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'LONGHALL_PREFIX', 'LONGHALL_CONFIG_DIR', 'LONGHALL_SECRETS_FILE', 'CODEX_HOME']) delete (env as any)[k];
  n.proc = spawn(process.execPath, [AGENT, 'serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  n.proc.stderr!.on('data', () => {});
}
async function req(path: string, body?: any, token = TOKEN): Promise<{ status: number; j: any }> {
  const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null) };
}
async function J(path: string, body?: any): Promise<any> {
  const { status, j } = await req(path, body);
  if (status >= 400) { const e: any = new Error(`${status} ${j?.error?.code}: ${j?.error?.message}`); e.status = status; e.code = j?.error?.code; e.data = j?.error?.data; throw e; }
  return j;
}
/** the error of a request that must fail */
async function E(path: string, body?: any): Promise<{ status: number; code: string; message: string; data: any }> {
  const { status, j } = await req(path, body);
  assert.ok(status >= 400, `${path} should fail: ${JSON.stringify(j).slice(0, 300)}`);
  return { status, code: j?.error?.code, message: j?.error?.message, data: j?.error?.data };
}
const hashNow = async () => (await J('/api/armory/library')).bindingsFile.hash as string;
const ops = async (o: any[]) => J('/api/armory/library/bindings', { expectHash: await hashNow(), ops: o });
const NOTES = { section: 'me', kind: 'skill', name: 'notes' };
const RN = { section: 'me', kind: 'skill', name: 'release-notes' };
const ALL = { type: 'all' };

before(async () => {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  const gitcfg = join(work, 'gitconfig');
  writeFileSync(gitcfg, `[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[url "${ORIGIN}"]\n\tinsteadOf = ${URL}\n`);
  process.env.GIT_CONFIG_GLOBAL = gitcfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
  // git imports from local repositories in this test only (the agents inherit it; never a request parameter)
  process.env.LONGHALL_IMPORT_ALLOW_FILE = '1';
  nodes.alpha = mkNode('alpha'); nodes.beta = mkNode('beta');
  // a project with two skills only in the repository (one to promote, one to connect), cloned from a local origin
  git(work, 'init', '-q', '--bare', ORIGIN);
  put(join(SEED, 'README.md'), 'app\n');
  put(join(SEED, '.claude', 'skills', 'local', 'SKILL.md'), skillMd('local'));
  put(join(SEED, '.claude', 'skills', 'connected', 'SKILL.md'), skillMd('connected'));
  put(join(SEED, '.claude', 'skills', 'connected', 'guide.md'), '# Guide\n');
  git(SEED, 'init', '-q'); git(SEED, 'add', '-A'); git(SEED, 'commit', '-q', '-m', 'init'); git(SEED, 'remote', 'add', 'origin', URL); git(SEED, 'push', '-q', 'origin', 'main');
  mkdirSync(join(nodes.alpha.home, 'dev'), { recursive: true });
  git(join(nodes.alpha.home, 'dev'), 'clone', '-q', URL, 'app');
  // skills made by hand on the machines (to adopt / import)
  put(join(nodes.alpha.home, '.claude', 'skills', 'adopted', 'SKILL.md'), skillMd('adopted'));
  put(join(nodes.beta.home, '.claude', 'skills', 'beta-own', 'SKILL.md'), skillMd('beta-own'));
  put(join(nodes.beta.home, '.claude', 'skills', 'beta-own', 'LICENSE'), 'Permission is hereby granted, free of charge, to any person obtaining a copy\nTHE SOFTWARE IS PROVIDED "AS IS"\n');
  for (const [p, c] of Object.entries({
    'armory.json': JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha', 'beta'] }),
    'skills/notes/SKILL.md': skillMd('notes'),
    'skills/release-notes/SKILL.md': skillMd('release-notes'),
    'skills/claude-only/SKILL.md': skillMd('claude-only'),
    'skills/claude-only/longhall.json': JSON.stringify({ tools: { only: ['claude'] } }, null, 2) + '\n',
    'roles/ops/ROLE.md': 'Run operations.\n',
    'roles/ops/longhall.json': JSON.stringify({ title: 'Ops' }, null, 2) + '\n',
    'nodes/alpha.json': JSON.stringify({ skills: ['notes'], roles: ['ops'] }, null, 2) + '\n',
    'nodes/beta.json': JSON.stringify({ skills: [], roles: [] }, null, 2) + '\n',
  })) put(join(PERSONAL, p), c);
  git(PERSONAL, 'init', '-q'); git(PERSONAL, 'add', '-A'); git(PERSONAL, 'commit', '-q', '-m', 'init');
  startAgent(nodes.alpha); startAgent(nodes.beta);
  await until(() => existsSync(nodes.alpha.sock) && existsSync(nodes.beta.sock));
  const web = mkdtempSync(join(work, 'web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'alpha', type: 'local', socket: nodes.alpha.sock }, { name: 'beta', type: 'local', socket: nodes.beta.sock }, { name: 'gamma', type: 'local', socket: join(work, 'gamma.sock') }],
    armories: [{ name: 'me', node: 'alpha', path: PERSONAL, autoCommit: true }] };
  db = new Db(':memory:');
  db.kvSet(REGISTRY_KEY, { v: 1, projects: [{ id: PID, name: 'app', url: URL, addedAt: '2026-11-01T00:00:00.000Z', nodes: { alpha: { path: '~/dev/app' } } }], nodes: {}, seededAt: '2026-11-01T00:00:00.000Z' });
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => ['alpha', 'beta'].every(n => hub.get(n).conn.status === 'online'));
  for (const n of ['alpha', 'beta']) await J(`/api/armory/nodes/${n}/enroll`, { confirm: true, tool: 'claude' });
  db.setEnrollment('gamma', 'test', 'claude'); // enrolled once, never online here
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  for (const n of Object.values(nodes)) { try { chmodSync(join(n.home, '.claude', 'skills'), 0o755); } catch {} n.proc?.kill('SIGTERM'); }
  delete process.env.LONGHALL_IMPORT_ALLOW_FILE;
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

test('before bindings.json: library edits refused (switch the source first); writes are the panel user\'s only', async () => {
  for (const [path, body] of [['/api/armory/library/bindings', { expectHash: 'x', ops: [{ op: 'remove', id: 'b_00000000' }] }], ['/api/armory/library/connect', { expectHash: 'x', project: PID, machine: 'alpha', name: 'connected', section: 'me' }]] as const) {
    const e = await E(path, body);
    assert.deepEqual([e.status, e.code], [409, 'NO_BINDINGS']);
    assert.equal(e.message, 'me has no bindings.json yet: switch the source first (Armory > Library: Use bindings.json), then edit where skills and roles go');
  }
  const tok = db.createServiceToken('arm', ['read', 'armory', 'propose']);
  for (const p of ['bindings', 'skill', 'role-skills', 'deploy', 'import', 'connect']) {
    const r = await req(`/api/armory/library/${p}`, { confirm: true, expectHash: 'x' }, tok);
    assert.equal(r.status, 403, p);
    assert.match(r.j.error.message, /admin only, in the panel/);
  }
  assert.equal((await req('/api/armory/library/pending', undefined, tok)).status, 200);
  assert.equal((await req('/api/armory/library/skill?section=me&name=notes', undefined, tok)).status, 200);
  await J('/api/armory/library/bindings/init', { confirm: true });
});

test('binding operations: extend, create, tool, mode, remove by id, shrink, remove on the last machine; mirror and commit each time; stale hash', async () => {
  const lib0 = await J('/api/armory/library');
  const h0 = lib0.bindingsFile.hash;
  assert.match(h0, /^[0-9a-f]{64}$/);
  const notes0 = lib0.bindings.find((b: any) => b.item.name === 'notes');
  assert.deepEqual([notes0.machines, notes0.target], [['alpha'], ALL]);
  let c = commits();
  // tick beta for notes: the record is extended, nodes/beta.json mirrored, one commit
  let r = await J('/api/armory/library/bindings', { expectHash: h0, ops: [{ op: 'set', item: NOTES, target: ALL, machine: 'beta', on: true }] });
  assert.deepEqual([r.ok, r.changed, r.applied[0].result, r.applied[0].ids], [true, true, 'extended', [notes0.id]]);
  assert.equal(r.hash, (await J('/api/armory/library')).bindingsFile.hash);
  assert.equal(r.library.bindingsFile.hash, r.hash, 'the response carries the new library view');
  assert.deepEqual(bindingsFile().bindings.find((b: any) => b.id === notes0.id).machines, ['alpha', 'beta']);
  assert.deepEqual(nodeList('beta'), ['notes'], 'rollback mirror');
  assert.equal(commits(), ++c);
  assert.deepEqual(r.mirror, [{ path: 'nodes/beta.json', skills: ['notes'], roles: [] }]);
  // the same request again with the old hash: 409 with the current state, nothing written
  const st = await E('/api/armory/library/bindings', { expectHash: h0, ops: [{ op: 'set', item: NOTES, target: ALL, machine: 'beta', on: false }] });
  assert.deepEqual([st.status, st.code], [409, 'STALE']);
  assert.equal(st.data.hash, r.hash);
  assert.deepEqual(st.data.bindings, bindingsFile().bindings);
  assert.equal(commits(), c);
  // release-notes on beta: a new record (default tools), then codex switched off for every binding of the item
  r = await ops([{ op: 'set', item: RN, target: ALL, machine: 'beta', on: true }]);
  assert.equal(r.applied[0].result, 'created');
  const rnId = r.applied[0].ids[0];
  assert.deepEqual(bindingsFile().bindings.find((b: any) => b.id === rnId), { id: rnId, item: RN, target: ALL, machines: ['beta'], tools: ['claude', 'codex', 'antigravity'] });
  assert.deepEqual(nodeList('beta'), ['notes', 'release-notes']);
  r = await ops([{ op: 'tool', item: RN, tool: 'codex', on: false }]);
  assert.deepEqual([r.applied[0].result, bindingsFile().bindings.find((b: any) => b.id === rnId).tools], ['changed', ['claude', 'antigravity']]);
  // a project row (mode link), switched to repo, then removed by id
  r = await ops([{ op: 'set', item: RN, target: { type: 'project', project: PID }, machine: 'alpha', on: true }]);
  const pId = r.applied[0].ids[0];
  assert.deepEqual(bindingsFile().bindings.find((b: any) => b.id === pId).target, { type: 'project', project: PID, mode: 'link' });
  r = await ops([{ op: 'mode', item: RN, project: PID, mode: 'repo' }]);
  assert.deepEqual(bindingsFile().bindings.find((b: any) => b.id === pId).target, { type: 'project', project: PID, mode: 'repo' });
  assert.ok(r.library.projectPlaces.some((x: any) => x.binding === pId && x.mode === 'repo'));
  r = await ops([{ op: 'remove', id: pId }]);
  assert.deepEqual([r.applied[0].result, bindingsFile().bindings.some((b: any) => b.id === pId)], ['removed', false]);
  // untick: shrink, then the last machine removes the record (and the mirror follows)
  c = commits();
  r = await ops([{ op: 'set', item: NOTES, target: ALL, machine: 'beta', on: false }]);
  assert.deepEqual([r.applied[0].result, nodeList('beta')], ['shrunk', ['release-notes']]);
  r = await ops([{ op: 'set', item: RN, target: ALL, machine: 'beta', on: false }]);
  assert.deepEqual([r.applied[0].result, nodeList('beta'), bindingsFile().bindings.some((b: any) => b.id === rnId)], ['removed', [], false]);
  assert.equal(commits(), c + 2);
  // nothing to change: no write, no commit
  r = await ops([{ op: 'set', item: RN, target: ALL, machine: 'beta', on: false }]);
  assert.deepEqual([r.changed, r.applied[0].result, r.commit], [false, 'unchanged', null]);
  assert.equal(commits(), c + 2);
  // refusals: an unknown machine, an unknown project, no whole-file replacement
  let e = await E('/api/armory/library/bindings', { expectHash: await hashNow(), ops: [{ op: 'set', item: NOTES, target: ALL, machine: 'delta', on: true }] });
  assert.deepEqual([e.status, e.code, e.message], [400, 'BAD_OP', 'ops[0]: machine: one of alpha, beta, gamma']);
  e = await E('/api/armory/library/bindings', { expectHash: await hashNow(), ops: [{ op: 'set', item: NOTES, target: { type: 'project', project: 'example.com/acme/ghost' }, machine: 'alpha', on: true }] });
  assert.deepEqual([e.code, e.message], ['BAD_OP', 'ops[0]: unknown project example.com/acme/ghost (not in the projects registry)']);
  e = await E('/api/armory/library/bindings', { expectHash: await hashNow(), bindings: [] });
  assert.equal(e.code, 'BAD_OP');
  e = await E('/api/armory/library/bindings', { ops: [] });
  assert.deepEqual([e.status, e.code], [400, 'PARAMS']);
  assert.equal(commits(), c + 2);
});

test('a skill\'s files: read with its hashes, edited with the metadata kept, stale and invalid writes refused', async () => {
  const s = await J('/api/armory/library/skill?section=me&name=claude-only');
  assert.deepEqual(s.files.map((f: any) => f.path), ['longhall.json', 'SKILL.md']);
  assert.deepEqual([s.libraryHash, s.meta, s.source], [(await J('/api/armory/library')).sections[0].skills.find((x: any) => x.name === 'claude-only').hash, { tools: { only: ['claude'] } }, null]);
  const c = commits();
  const next = skillMd('claude-only', 'edited in the panel');
  const r = await J('/api/armory/library/skill', { section: 'me', name: 'claude-only', files: [{ path: 'SKILL.md', content: next }, { path: 'ref/extra.md', content: '# Extra\n' }], expectHash: s.libraryHash });
  assert.deepEqual([r.ok, r.changed, r.paths], [true, true, ['skills/claude-only']]);
  assert.equal(readFileSync(join(PERSONAL, 'skills/claude-only/SKILL.md'), 'utf8'), next);
  assert.equal(readFileSync(join(PERSONAL, 'skills/claude-only/longhall.json'), 'utf8'), JSON.stringify({ tools: { only: ['claude'] } }, null, 2) + '\n', 'metadata kept');
  assert.equal(r.libraryHash, skillFilesHash([{ path: 'SKILL.md', content: next, encoding: 'utf8' }, { path: 'ref/extra.md', content: '# Extra\n', encoding: 'utf8' }]));
  assert.equal(commits(), c + 1);
  // the old hash: 409 with the current skill
  let e = await E('/api/armory/library/skill', { section: 'me', name: 'claude-only', files: [{ path: 'SKILL.md', content: 'x' }], expectHash: s.hash });
  assert.deepEqual([e.status, e.code, e.data.current.hash, e.data.current.files.length], [409, 'STALE', r.hash, 3]);
  // a file removed (ref/extra.md), the metadata replaced with a provenance record
  const meta = { tools: { only: ['claude'] }, source: { type: 'project', project: PID, node: 'alpha', path: '.claude/skills/claude-only', hash: 'h', at: '2026-11-23T10:00:00.000Z', by: 'web' } };
  const r2 = await J('/api/armory/library/skill', { section: 'me', name: 'claude-only', files: [{ path: 'SKILL.md', content: next }, { path: 'longhall.json', content: JSON.stringify(meta, null, 2) + '\n' }], expectHash: r.hash });
  assert.equal(existsSync(join(PERSONAL, 'skills/claude-only/ref/extra.md')), false);
  assert.deepEqual((await J('/api/armory/library/skill?section=me&name=claude-only')).source, meta.source);
  assert.equal(r2.libraryHash, skillFilesHash([{ path: 'SKILL.md', content: next, encoding: 'utf8' }]), 'the source record is not in the hash');
  // with longhall.json in the request only the full hash is accepted
  e = await E('/api/armory/library/skill', { section: 'me', name: 'claude-only', files: [{ path: 'SKILL.md', content: next }, { path: 'longhall.json', content: '{}' }], expectHash: r2.libraryHash });
  assert.equal(e.code, 'STALE');
  e = await E('/api/armory/library/skill', { section: 'me', name: 'claude-only', files: [{ path: 'SKILL.md', content: next }, { path: 'longhall.json', content: JSON.stringify({ source: { type: 'ftp' } }) }], expectHash: r2.hash });
  assert.deepEqual([e.status, e.code], [400, 'BAD_META']);
  e = await E('/api/armory/library/skill', { section: 'me', name: 'claude-only', files: [{ path: '../escape.md', content: 'x' }, { path: 'SKILL.md', content: 'x' }], expectHash: r2.hash });
  assert.deepEqual([e.status, e.code], [400, 'PARAMS']);
  e = await E('/api/armory/library/skill', { section: 'me', name: 'claude-only', files: [{ path: 'README.md', content: 'x' }], expectHash: r2.hash });
  assert.equal(e.message, 'files: a skill needs SKILL.md');
  e = await E('/api/armory/library/skill', { section: 'me', name: 'ghost', files: [{ path: 'SKILL.md', content: 'x' }], expectHash: 'x' });
  assert.deepEqual([e.status, e.code], [404, 'NOT_FOUND']);
  const same = await J('/api/armory/library/skill', { section: 'me', name: 'claude-only', files: [{ path: 'SKILL.md', content: next }], expectHash: r2.hash });
  assert.deepEqual([same.changed, same.commit], [false, null]);
});

test('a role\'s skill list: add and remove references, validation, stale hash', async () => {
  const role = () => J('/api/armory/library').then(l => l.sections[0].roles.find((x: any) => x.name === 'ops'));
  const r0 = await role();
  assert.deepEqual(r0.skillList, []);
  let r = await J('/api/armory/library/role-skills', { section: 'me', role: 'ops', add: ['me/notes', `repo:${PID}/local`], expectHash: r0.settingsHash });
  assert.deepEqual([r.changed, r.skills], [true, ['me/notes', `repo:${PID}/local`]]);
  assert.deepEqual(JSON.parse(readFileSync(join(PERSONAL, 'roles/ops/longhall.json'), 'utf8')), { title: 'Ops', skills: ['me/notes', `repo:${PID}/local`] });
  assert.deepEqual(r.library.sections[0].roles.find((x: any) => x.name === 'ops').skillRefs.map((x: any) => x.ref), ['me/notes', `repo:${PID}/local`]);
  const st = await E('/api/armory/library/role-skills', { section: 'me', role: 'ops', remove: ['me/notes'], expectHash: r0.settingsHash });
  assert.deepEqual([st.status, st.code, st.data.current.skills], [409, 'STALE', ['me/notes', `repo:${PID}/local`]]);
  r = await J('/api/armory/library/role-skills', { section: 'me', role: 'ops', remove: ['me/notes'], expectHash: r.settingsHash });
  assert.deepEqual(r.skills, [`repo:${PID}/local`]);
  const h = r.settingsHash;
  for (const [body, msg] of [
    [{ add: ['me/ghost'] }, 'skills: me/ghost: section me has no skill ghost'],
    [{ add: ['ghost/notes'] }, 'skills: ghost/notes: unknown section ghost (armories: me)'],
    [{ add: ['not a ref'] }, 'skills: "not a ref" is not a skill reference ("<section>/<name>" or "repo:<projectId>/<name>")'],
    [{ add: ['repo:example.com/acme/ghost/x'] }, 'skills: repo:example.com/acme/ghost/x: unknown project example.com/acme/ghost (not in the projects registry)'],
    [{ add: ['private/local'] }, 'skills: private/local: section me has no skill local'],
    [{ add: ['me/claude-only', 'private/claude-only'] }, 'skills: claude-only is listed twice (a session has one skill per name)'],
    [{ remove: ['me/notes'] }, 'skills: "me/notes" is not in the role'],
  ] as const) {
    const e = await E('/api/armory/library/role-skills', { section: 'me', role: 'ops', ...body, expectHash: h });
    assert.deepEqual([e.status, e.code, e.message], [400, 'BAD_REF', msg]);
  }
  r = await J('/api/armory/library/role-skills', { section: 'me', role: 'ops', remove: [`repo:${PID}/local`], expectHash: h });
  assert.deepEqual(JSON.parse(readFileSync(join(PERSONAL, 'roles/ops/longhall.json'), 'utf8')), { title: 'Ops' }, 'an empty list leaves no key');
  assert.equal((await E('/api/armory/library/role-skills', { section: 'me', role: 'nobody', add: ['me/notes'], expectHash: 'x' })).status, 404);
});

test('pending: every machine (one offline), library row keys, a stable hash; deploy of all: stale refused, one machine failing, the other deployed', async () => {
  await ops([{ op: 'set', item: RN, target: ALL, machine: 'beta', on: true }, { op: 'set', item: RN, target: ALL, machine: 'alpha', on: true }]);
  const p = await J('/api/armory/library/pending');
  assert.equal((await J('/api/armory/library/pending')).hash, p.hash, 'stable');
  assert.match(p.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(p.nodes.map((n: any) => [n.node, n.state]), [['alpha', 'ok'], ['beta', 'ok'], ['gamma', 'offline']]);
  assert.ok(p.notes.includes('gamma is offline: what a deploy would change there is not known, and it is not deployed'));
  const key = (node: string, item: string) => p.items.find((i: any) => i.node === node && i.item === item);
  assert.deepEqual([key('alpha', 'skill:release-notes').action, key('alpha', 'skill:release-notes').libraryKey], ['create', 'skill:me/release-notes']);
  assert.deepEqual([key('beta', 'skill:release-notes').action, key('beta', 'skill:release-notes').libraryKey], ['create', 'skill:me/release-notes']);
  assert.equal(key('alpha', 'dir:roles/ops').libraryKey, 'role:me/ops');
  assert.equal(key('alpha', 'claudeMd')?.libraryKey ?? null, null);
  const k = p.keys.find((x: any) => x.key === 'skill:me/release-notes');
  assert.deepEqual([k.nodes.sort(), k.actions], [['alpha', 'beta'], ['create']]);
  assert.equal(p.count, p.items.length);
  assert.equal(p.count, p.nodes.reduce((a: number, n: any) => a + n.count, 0));
  // a stale hash: nothing deployed, the current list in the answer
  let e = await E('/api/armory/library/deploy', { confirm: true, expectHash: 'stale' });
  assert.deepEqual([e.status, e.code, e.data.pending.hash], [409, 'STALE', p.hash]);
  e = await E('/api/armory/library/deploy', { expectHash: p.hash });
  assert.deepEqual([e.status, e.code], [409, 'NEEDS_CONFIRM']);
  // beta cannot write its skills folder: its deploy fails, alpha's goes on
  chmodSync(join(nodes.beta.home, '.claude', 'skills'), 0o555);
  let d;
  try { d = await J('/api/armory/library/deploy', { confirm: true, expectHash: p.hash }); }
  finally { chmodSync(join(nodes.beta.home, '.claude', 'skills'), 0o755); }
  assert.equal(d.ok, false);
  assert.deepEqual(d.results.map((x: any) => [x.node, x.ok]), [['alpha', true], ['beta', false]]);
  assert.ok(d.results[0].changes.some((c: any) => c.item === 'skill:release-notes' && c.action === 'create'));
  assert.ok(d.results[1].error);
  assert.deepEqual(d.skipped, [{ node: 'gamma', state: 'offline', reason: 'gamma is offline: what a deploy would change there is not known, and it is not deployed' }]);
  assert.ok(existsSync(join(nodes.alpha.home, '.claude', 'skills', 'release-notes', 'SKILL.md')));
  assert.equal(existsSync(join(nodes.beta.home, '.claude', 'skills', 'release-notes')), false);
  const p2 = await J('/api/armory/library/pending');
  assert.deepEqual(p2.nodes.map((n: any) => [n.node, n.count > 0]), [['alpha', false], ['beta', true], ['gamma', false]]);
  const d2 = await J('/api/armory/library/deploy', { confirm: true, expectHash: p2.hash });
  assert.deepEqual(d2.results.map((x: any) => [x.node, x.ok]), [['beta', true]]);
  assert.equal((await J('/api/armory/library/pending')).count, 0);
});

test('bindings.json in use: adopt and promote write a binding; node lists and bound skills are protected', async () => {
  const c = commits();
  const a = await J('/api/armory/skills/adopt', { node: 'alpha', skill: 'adopted', armory: 'me' });
  assert.equal(a.binding.result, 'created');
  const rec = bindingsFile().bindings.find((b: any) => b.item.name === 'adopted');
  assert.deepEqual([rec.target, rec.machines, rec.tools], [ALL, ['alpha'], ['claude']]);
  assert.ok(nodeList('alpha').includes('adopted'), 'the mirror lists it for an older hub');
  assert.equal(commits(), c + 2, 'the skill, then bindings.json with the mirror');
  const pr = await J('/api/armory/project-skills/promote', { project: PID, node: 'alpha', skill: 'local', armory: 'me' });
  assert.equal(pr.library.binding.result, 'created');
  assert.deepEqual(bindingsFile().bindings.filter((b: any) => b.item.name === 'local').map((b: any) => [b.target.type, b.machines, b.tools]), [['all', ['alpha'], ['claude']]]);
  // the deploy keeps delivering the adopted skill (now managed)
  const pv = await J('/api/armory/nodes/alpha/preview');
  assert.ok(pv.changes.some((ch: any) => ch.item === 'skill:adopted'));
  // a nodes file write that changes its skills list is refused; other keys are fine
  const cur = readFileSync(join(PERSONAL, 'nodes/alpha.json'), 'utf8');
  const e = await E('/api/armory/armories/me/file', { path: 'nodes/alpha.json', content: JSON.stringify({ ...JSON.parse(cur), skills: ['notes'] }) });
  assert.deepEqual([e.status, e.code], [409, 'USE_BINDINGS']);
  assert.match(e.message, /^me:nodes\/alpha\.json: bindings\.json decides which machine gets which skill and role now, so the skills list here is only a generated rollback copy - change it in Armory > Library \(WHERE IT GOES\); nothing was written$/);
  assert.equal(readFileSync(join(PERSONAL, 'nodes/alpha.json'), 'utf8'), cur);
  await J('/api/armory/armories/me/file', { path: 'nodes/alpha.json', content: JSON.stringify({ ...JSON.parse(cur), mcp: [] }, null, 2) + '\n' });
  // a proposal doing the same is refused when proposed
  const pe = await E('/api/armory/proposals', { armory: 'me', title: 'drop notes', files: [{ path: 'nodes/alpha.json', content: JSON.stringify({ ...JSON.parse(cur), roles: [] }) }] });
  assert.equal(pe.code, 'USE_BINDINGS');
  // a bound skill cannot be removed (bindings.json would block every deploy)
  const be = await E('/api/armory/armories/me/file/remove', { path: 'skills/notes' });
  assert.deepEqual([be.status, be.code], [409, 'BOUND']);
  assert.ok(existsSync(join(PERSONAL, 'skills/notes/SKILL.md')));
});

test('import: from a project, a machine and a git repository, with provenance (never delivered); refusals; an older agent', async () => {
  // from the project checkout on alpha
  let p = await J('/api/armory/library/import', { from: { type: 'project', project: PID, machine: 'alpha', name: 'connected' }, section: 'me', name: 'from-project' });
  assert.deepEqual([p.dryRun, p.written, p.name, p.exists, p.refused, p.count], [true, false, 'from-project', false, null, 2]);
  assert.deepEqual(p.files.map((f: any) => f.path), ['guide.md', 'SKILL.md']);
  assert.deepEqual(p.licence, { files: [], kinds: [], kind: 'none', warning: LICENCE_WARNINGS.none });
  assert.deepEqual([p.source.type, p.source.project, p.source.node, p.source.path, p.source.hash, p.source.by], ['project', PID, 'alpha', '.claude/skills/connected', p.hash, 'token']);
  assert.equal(existsSync(join(PERSONAL, 'skills/from-project')), false, 'a preview writes nothing');
  let w = await J('/api/armory/library/import', { from: { type: 'project', project: PID, machine: 'alpha', name: 'connected' }, section: 'me', name: 'from-project', confirm: true });
  assert.deepEqual([w.written, w.paths], [true, ['skills/from-project']]);
  const meta = JSON.parse(readFileSync(join(PERSONAL, 'skills/from-project/longhall.json'), 'utf8'));
  assert.deepEqual(meta.source, { ...p.source, at: meta.source.at });
  assert.equal((await J('/api/armory/library/skill?section=me&name=from-project')).libraryHash, p.hash, 'the library hash is the files only');
  assert.deepEqual(w.library.sections[0].skills.find((x: any) => x.name === 'from-project').source.type, 'project');
  // a name that exists with other files: refused without replace
  p = await J('/api/armory/library/import', { from: { type: 'project', project: PID, machine: 'alpha', name: 'connected' }, section: 'me', name: 'notes' });
  assert.equal(p.refused, 'me already has a skill notes with other files: import it under another name, or replace it');
  assert.deepEqual(p.diff, { added: ['guide.md'], removed: [], changed: ['SKILL.md'] });
  let e = await E('/api/armory/library/import', { from: { type: 'project', project: PID, machine: 'alpha', name: 'connected' }, section: 'me', name: 'notes', confirm: true });
  assert.deepEqual([e.status, e.code], [409, 'EXISTS']);
  assert.equal((await J('/api/armory/library/import', { from: { type: 'project', project: PID, machine: 'alpha', name: 'connected' }, section: 'me', name: 'notes', replace: true })).refused, null);
  // from a machine's tool folder (with an MIT licence)
  p = await J('/api/armory/library/import', { from: { type: 'node', machine: 'beta', tool: 'claude', name: 'beta-own' }, section: 'me' });
  assert.deepEqual([p.name, p.licence.kind, p.licence.warning, p.source.type, p.source.node, p.source.tool, p.source.path], ['beta-own', 'MIT', null, 'node', 'beta', 'claude', '~/.claude/skills/beta-own']);
  // from a git repository (a local one for the test): a path, an AGPL licence warned about
  const src = join(work, 'skills-repo');
  put(join(src, 'skills', 'release-tool', 'SKILL.md'), skillMd('release-tool'));
  put(join(src, 'skills', 'release-tool', 'LICENSE'), 'GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3\n');
  put(join(src, 'skills', 'release-tool', 'longhall.json'), '{"tools":{"only":["codex"]}}\n');
  git(src, 'init', '-q'); git(src, 'add', '-A'); git(src, 'commit', '-q', '-m', 'skills');
  const head = git(src, 'rev-parse', 'HEAD').trim();
  const gfrom = { type: 'git', url: `file://${src}`, path: 'skills/release-tool' };
  p = await J('/api/armory/library/import', { from: gfrom, section: 'me' });
  assert.deepEqual([p.name, p.files.map((f: any) => f.path), p.licence.kind, p.licence.warning], ['release-tool', ['LICENSE', 'SKILL.md'], 'other', LICENCE_WARNINGS.other(['LICENSE'])]);
  assert.ok(p.notes.some((x: string) => x.startsWith('longhall.json:')), 'the repository\'s longhall.json is not imported');
  assert.deepEqual([p.source.type, p.source.url, p.source.path, p.source.commit], ['git', `file://${src}`, 'skills/release-tool', head]);
  w = await J('/api/armory/library/import', { from: gfrom, section: 'me', confirm: true });
  assert.equal(w.written, true);
  assert.deepEqual(readdirSync(join(nodes.alpha.state, 'armory', 'import-tmp')), [], 'the clone on the armory machine is gone');
  // git refusals through the hub
  e = await E('/api/armory/library/import', { from: { type: 'git', url: 'https://user:secret@example.com/acme/skills.git' }, section: 'me' });
  assert.deepEqual([e.status, e.code, e.data.refused], [400, 'BAD_URL', IMPORT_REFUSALS.credentials]);
  e = await E('/api/armory/library/import', { from: { type: 'git', url: 'http://example.com/acme/skills.git' }, section: 'me' });
  assert.deepEqual([e.status, e.code, e.data.refused], [400, 'BAD_URL', IMPORT_REFUSALS.protocol]);
  e = await E('/api/armory/library/import', { from: { ...gfrom, path: '../x' }, section: 'me' });
  assert.deepEqual([e.status, e.code, e.data.refused], [409, 'REFUSED', IMPORT_REFUSALS.badPath]);
  e = await E('/api/armory/library/import', { from: { type: 'url', url: 'https://example.com/SKILL.md' }, section: 'me' });
  assert.deepEqual([e.status, e.code], [400, 'PARAMS']);
  // the armory machine's agent without library-import
  const m = hub.get('alpha') as any;
  const features = m.conn.info.features;
  try {
    m.conn.info = { ...m.conn.info, features: features.filter((f: string) => f !== 'library-import') };
    e = await E('/api/armory/library/import', { from: gfrom, section: 'me' });
    assert.deepEqual([e.status, e.code, e.message], [501, 'UNSUPPORTED', 'alpha: the agent does not import skills from git (it does not announce library-import) - upgrade it']);
  } finally { m.conn.info = { ...m.conn.info, features }; }
  // delivered without its metadata: the provenance never reaches a machine
  await ops([{ op: 'set', item: { section: 'me', kind: 'skill', name: 'release-tool' }, target: ALL, machine: 'alpha', on: true }]);
  const pend = await J('/api/armory/library/pending');
  await J('/api/armory/library/deploy', { confirm: true, expectHash: pend.hash });
  const dir = join(nodes.alpha.home, '.claude', 'skills', 'release-tool');
  assert.deepEqual(readdirSync(dir).sort(), ['LICENSE', 'SKILL.md']);
  assert.equal(filesHash(readdirSync(dir).map(f => ({ path: f, content: readFileSync(join(dir, f), 'utf8'), encoding: 'utf8' }))), (await J('/api/armory/library/skill?section=me&name=release-tool')).libraryHash);
});

test('Connect to library: one preview, then the import and a repo binding together; the repository place needs a branch', async () => {
  const h = await hashNow();
  const body = { project: PID, machine: 'alpha', name: 'connected', section: 'me', expectHash: h };
  const p = await J('/api/armory/library/connect', body);
  assert.deepEqual([p.dryRun, p.import.name, p.import.exists, p.refused, p.bindingsHash], [true, 'connected', false, null, h]);
  assert.deepEqual([p.binding.result.result, p.binding.record.target, p.binding.record.machines], ['created', { type: 'project', project: PID, mode: 'repo' }, ['alpha']]);
  assert.equal(existsSync(join(PERSONAL, 'skills/connected')), false);
  assert.equal(await hashNow(), h, 'a preview writes nothing');
  const w = await J('/api/armory/library/connect', { ...body, confirm: true });
  assert.deepEqual([w.written, w.import.paths], [true, ['skills/connected']]);
  assert.ok(bindingsFile().bindings.some((b: any) => b.item.name === 'connected' && b.target.type === 'project' && b.target.mode === 'repo'));
  assert.equal(JSON.parse(readFileSync(join(PERSONAL, 'skills/connected/longhall.json'), 'utf8')).source.type, 'project');
  const row = w.library.projectPlaces.find((x: any) => x.name === 'connected');
  assert.deepEqual([row.mode, row.state, row.reason], ['repo', 'not in repo', REPO_REASONS.notInRepoFiles('origin/main')]);
  const pend = await J('/api/armory/library/pending');
  assert.deepEqual(pend.branches.map((b: any) => [b.name, b.node, b.state, b.libraryKey]), [['connected', 'alpha', 'not in repo', 'skill:me/connected']]);
  const e = await E('/api/armory/library/connect', { ...body, confirm: true });
  assert.deepEqual([e.status, e.code], [409, 'STALE']);
});
