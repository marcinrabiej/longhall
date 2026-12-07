// bindings.json (0.23.0) through the server API with two REAL agents (agent/dist/agent.mjs) on throwaway HOMEs: the
// library's source, "Use bindings.json" (preview, write, refusals, admin only), the deploy preview unchanged after it,
// the rollback mirror and project targets on a write, an invalid file blocking skills and roles with a clear message,
// the fallback to the node mappings when the armory's agent does not announce armory-bindings, a proposal of
// bindings.json, and the skill visibility of two machines (one with ~/.agents/skills linked to ~/.claude/skills) with
// a stored snapshot and a comparison. Needs `npm run build` in agent/ first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { normalizeRemote, REGISTRY_KEY } from '../src/projects.mjs';
import { PROJECT_TARGET_NOTE } from '../../agent/src/armory/model.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const collectorDir = join(repo, 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 10000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
const TOKEN = 'bindings-test-token';
const URL = 'https://example.com/acme/app.git';
const PID = normalizeRemote(URL)!;

interface Node { name: string; root: string; home: string; state: string; sock: string; proc: ChildProcess | null }
const nodes: Record<string, Node> = {};
let db: Db, hub: Hub, srv: LonghallServer, base: string;
const work = mkdtempSync(join(tmpdir(), 'longhall-bindings-int-'));
const PERSONAL = join(work, 'personal-armory');
const TEAM = join(work, 'team-armory');
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const commits = (dir: string) => Number(git(dir, 'rev-list', '--count', 'HEAD').trim());

function mkNode(name: string, link: boolean): Node {
  const root = join(work, name), home = join(root, 'home'), state = join(root, 'state');
  put(join(home, '.claude', 'skills', 'notes', 'SKILL.md'), skillMd('notes'));
  mkdirSync(join(home, '.codex', 'skills'), { recursive: true });
  if (link) { mkdirSync(join(home, '.agents'), { recursive: true }); symlinkSync(join(home, '.claude', 'skills'), join(home, '.agents', 'skills')); }
  else put(join(home, '.codex', 'skills', 'notes', 'SKILL.md'), skillMd('notes', 'own copy'));
  // a project checkout with a project skill (.agents/skills linked to .claude/skills on one machine)
  const app = join(home, 'dev', 'app');
  put(join(app, '.claude', 'skills', 'local', 'SKILL.md'), skillMd('local'));
  if (link) { mkdirSync(join(app, '.agents'), { recursive: true }); symlinkSync('../.claude/skills', join(app, '.agents', 'skills')); }
  git(app, 'init', '-q'); git(app, 'remote', 'add', 'origin', URL);
  mkdirSync(state, { recursive: true });
  writeFileSync(join(root, 'agent.json'), JSON.stringify({ name, directories: [app], claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(root, 'no-tmux') }));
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
  if (status >= 400) { const e: any = new Error(`${status} ${j?.error?.code}: ${j?.error?.message}`); e.status = status; e.code = j?.error?.code; throw e; }
  return j;
}
const changesOf = (p: any) => p.changes.map((c: any) => `${c.item}:${c.action}`).sort();

before(async () => {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  const gitcfg = join(work, 'gitconfig');
  writeFileSync(gitcfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  process.env.GIT_CONFIG_GLOBAL = gitcfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
  nodes.alpha = mkNode('alpha', true);
  nodes.beta = mkNode('beta', false);
  for (const [p, c] of Object.entries({
    'armory.json': JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha', 'beta'] }),
    'rules/common.md': '# Common rules\n',
    'skills/shared/SKILL.md': skillMd('shared'),
    'skills/alpha-tool/SKILL.md': skillMd('alpha-tool'),
    'skills/claude-only/SKILL.md': skillMd('claude-only'),
    'skills/claude-only/longhall.json': JSON.stringify({ tools: { only: ['claude'] } }),
    'roles/ops/ROLE.md': 'Run operations.\n',
    'nodes/alpha.json': JSON.stringify({ skills: '*' }) + '\n',
    'nodes/beta.json': JSON.stringify({ skills: ['shared', 'claude-only'], roles: ['ops'] }, null, 2) + '\n',
  })) put(join(PERSONAL, p), c);
  git(PERSONAL, 'init', '-q'); git(PERSONAL, 'add', '-A'); git(PERSONAL, 'commit', '-q', '-m', 'init');
  for (const [p, c] of Object.entries({
    'armory.json': JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] }),
    'rules/common.md': 'Acme: run the linter.\n',
    'skills/release-notes/SKILL.md': skillMd('release-notes'),
    'roles/release/ROLE.md': 'Release the app.\n',
    'nodes/alpha.json': JSON.stringify({ directories: ['~/dev/app/**'] }),
    'nodes/beta.json': JSON.stringify({ directories: ['~/dev/app/**'] }),
  })) put(join(TEAM, p), c);
  startAgent(nodes.alpha); startAgent(nodes.beta);
  await until(() => existsSync(nodes.alpha.sock) && existsSync(nodes.beta.sock));
  const web = mkdtempSync(join(work, 'web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'alpha', type: 'local', socket: nodes.alpha.sock }, { name: 'beta', type: 'local', socket: nodes.beta.sock }],
    armories: [{ name: 'me', node: 'alpha', path: PERSONAL, autoCommit: true }, { name: 'acme', node: null, path: TEAM, autoCommit: false }] };
  db = new Db(':memory:');
  db.kvSet(REGISTRY_KEY, { v: 1, projects: [{ id: PID, name: 'app', url: URL, addedAt: '2026-11-01T00:00:00.000Z', nodes: { alpha: { path: '~/dev/app' }, beta: { path: '~/dev/app' } } }], nodes: {}, seededAt: '2026-11-01T00:00:00.000Z' });
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => ['alpha', 'beta'].every(n => hub.get(n).conn.status === 'online'));
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  for (const n of Object.values(nodes)) n.proc?.kill('SIGTERM');
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

let snapshotId = '';
let previewBefore: Record<string, string[]> = {};

test('visibility: two machines, the shared ~/.agents/skills link counted once, project folders; a snapshot is stored', async () => {
  const v = await J('/api/armory/library/visibility?refresh=1');
  const at = (node: string, tool: string, project: string | null = null) => v.places.find((p: any) => p.node === node && p.tool === tool && p.project === project);
  assert.deepEqual(Object.keys(at('alpha', 'codex').skills), ['notes'], 'Codex reads the Claude folder through the link');
  assert.deepEqual(at('alpha', 'codex').duplicates, []);
  assert.equal(at('alpha', 'codex').skills.notes, at('alpha', 'claude').skills.notes);
  assert.notEqual(at('beta', 'codex').skills.notes, at('beta', 'claude').skills.notes, 'beta: Codex has its own copy');
  assert.deepEqual(Object.keys(at('alpha', 'claude', PID).skills), ['local', 'notes']);
  assert.deepEqual(Object.keys(at('alpha', 'codex', PID).skills), ['local', 'notes'], '.agents/skills of the project (a link to .claude/skills)');
  assert.deepEqual(Object.keys(at('beta', 'codex', PID).skills), ['notes'], 'beta: no .agents/skills in the project');
  const s = await J('/api/armory/library/visibility/snapshot', { note: 'before bindings' });
  assert.match(s.id, /^\d{8}T\d{6}Z/);
  assert.equal(s.readable, s.places);
  snapshotId = s.id;
  const list = await J('/api/armory/library/visibility/snapshots');
  assert.deepEqual(list.snapshots.map((x: any) => [x.id, x.note]), [[s.id, 'before bindings']]);
  assert.ok(db.kvGet(`library.visibility.${s.id}`).visibility.places.length > 0);
  // a service token reads it but cannot store one
  const tok = db.createServiceToken('reader', ['read']);
  assert.equal((await req('/api/armory/library/visibility', undefined, tok)).status, 200);
  assert.equal((await req('/api/armory/library/visibility/snapshot', {}, tok)).status, 403);
});

test('library without bindings.json: the node mappings decide; "Use bindings.json" preview writes nothing; admin only', async () => {
  const lib = await J('/api/armory/library');
  assert.equal(lib.source, 'mappings');
  assert.equal(lib.sourceReason, 'no-file');
  assert.equal(lib.check.ok, true);
  for (const n of ['alpha', 'beta']) previewBefore[n] = changesOf(await J(`/api/armory/nodes/${n}/preview`));
  const c0 = commits(PERSONAL);
  const p = await J('/api/armory/library/bindings/init', {});
  assert.equal(p.written, false);
  assert.equal(p.refused, null);
  assert.equal(p.armory, 'me');
  assert.deepEqual([p.check.mappings.ok, p.check.delivery.ok], [true, true]);
  assert.deepEqual(p.mirror, [], 'the derived file selects exactly what the node lists select');
  const f = JSON.parse(p.content);
  assert.equal(f.version, 1);
  assert.ok(f.bindings.some((b: any) => b.item.section === 'acme' && b.target.type === 'directories'));
  assert.ok(f.bindings.some((b: any) => b.item.name === 'claude-only' && b.tools.join() === 'claude'));
  assert.equal(existsSync(join(PERSONAL, 'bindings.json')), false);
  assert.equal(commits(PERSONAL), c0);
  const tok = db.createServiceToken('arm', ['read', 'armory', 'propose']);
  assert.equal((await req('/api/armory/library/bindings/init', { confirm: true }, tok)).status, 403);
  assert.equal(existsSync(join(PERSONAL, 'bindings.json')), false);
});

test('"Use bindings.json" with confirm: written (auto-commit as the armory has it), same deploy, refused a second time', async () => {
  const c0 = commits(PERSONAL);
  const nodesBefore = ['alpha', 'beta'].map(n => readFileSync(join(PERSONAL, 'nodes', `${n}.json`), 'utf8'));
  const r = await J('/api/armory/library/bindings/init', { confirm: true });
  assert.equal(r.written, true);
  assert.equal(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'), r.content);
  assert.equal(commits(PERSONAL), c0 + 1, 'one commit: auto-commit is on for this armory');
  assert.deepEqual(['alpha', 'beta'].map(n => readFileSync(join(PERSONAL, 'nodes', `${n}.json`), 'utf8')), nodesBefore);
  const lib = await J('/api/armory/library');
  assert.equal(lib.source, 'bindings');
  assert.equal(lib.bindingsFile.valid, true);
  assert.equal(lib.check.ok, true);
  assert.equal(lib.check.stored.ok, true);
  assert.equal(lib.check.delivery.count, 0);
  for (const n of ['alpha', 'beta']) assert.deepEqual(changesOf(await J(`/api/armory/nodes/${n}/preview`)), previewBefore[n], `preview of ${n} unchanged`);
  await assert.rejects(J('/api/armory/library/bindings/init', {}), (e: any) => e.code === 'EXISTS');
  const hist = (await J('/api/armory/history')).rows;
  assert.ok(hist.some((h: any) => h.action === 'bindings.write' && h.armory === 'me'));
});

test('a write of bindings.json: kept byte for byte with a project target, the rollback mirror rewritten and committed with it', async () => {
  const cur = JSON.parse(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'));
  // beta no longer gets "shared"; a project target is added (kept, not delivered)
  cur.bindings = cur.bindings.map((b: any) => b.item.name === 'shared' ? { ...b, machines: b.machines.filter((m: string) => m !== 'beta') } : b).filter((b: any) => b.machines.length);
  cur.bindings.push({ id: 'b_0a0b0c0d', item: { section: 'me', kind: 'skill', name: 'alpha-tool' }, target: { type: 'project', project: PID, mode: 'repo' }, machines: ['beta'], tools: ['claude'], comment: 'later' });
  const text = JSON.stringify(cur, null, 4) + '\n';
  const c0 = commits(PERSONAL);
  const w = await J('/api/armory/armories/me/file', { path: 'bindings.json', content: text });
  assert.equal(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'), text, 'written as given');
  assert.deepEqual(w.mirror.map((e: any) => e.path), ['nodes/beta.json']);
  const beta = JSON.parse(readFileSync(join(PERSONAL, 'nodes', 'beta.json'), 'utf8'));
  assert.deepEqual([beta.skills, beta.roles], [['claude-only'], ['ops']]);
  assert.equal(commits(PERSONAL), c0 + 1);
  assert.deepEqual(git(PERSONAL, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort(), ['bindings.json', 'nodes/beta.json']);
  const lib = await J('/api/armory/library');
  assert.ok(lib.bindingsFile.notes.some((n: string) => n.includes('b_0a0b0c0d') && n.includes(PROJECT_TARGET_NOTE)));
  assert.deepEqual(lib.bindings.find((b: any) => b.id === 'b_0a0b0c0d').comment, 'later');
  const p = await J('/api/armory/nodes/beta/preview');
  assert.ok(p.notes.some((n: string) => n.includes(PROJECT_TARGET_NOTE)));
  assert.equal(changesOf(p).some((c: string) => c.startsWith('skill:shared:')), false, 'beta: shared is not delivered any more');
  assert.equal(changesOf(p).some((c: string) => c.startsWith('skill:alpha-tool:')), false, 'the project target delivers nothing');
  // the same content again: written as is, nothing in the mirror changes
  const again = await J('/api/armory/armories/me/file', { path: 'bindings.json', content: text });
  assert.deepEqual(again.mirror, []);
  assert.equal(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'), text);
});

test('an invalid bindings.json: refused on write; on disk it blocks the preview and deploy of the nodes with a clear message', async () => {
  const good = readFileSync(join(PERSONAL, 'bindings.json'), 'utf8');
  const bad = JSON.parse(good);
  bad.bindings[0].machines = ['gamma'];
  await assert.rejects(J('/api/armory/armories/me/file', { path: 'bindings.json', content: JSON.stringify(bad) }), (e: any) => e.code === 'BAD_BINDINGS' && /unknown machine "gamma"/.test(e.message));
  await assert.rejects(J('/api/armory/armories/acme/file', { path: 'bindings.json', content: good }), (e: any) => e.code === 'BAD_BINDINGS' && /belongs in the personal armory me/.test(e.message));
  assert.equal(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'), good);
  writeFileSync(join(PERSONAL, 'bindings.json'), JSON.stringify(bad));
  await sleep(3100); // the armory cache
  await assert.rejects(J('/api/armory/nodes/alpha/preview'), (e: any) => e.status === 409 && e.code === 'BAD_BINDINGS' && /bindings\.json is invalid/.test(e.message) && /unknown machine "gamma"/.test(e.message));
  await J('/api/armory/nodes/alpha/enroll', { confirm: true });
  const d = await J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.equal(d.results[0].ok, false);
  assert.match(d.results[0].error, /bindings\.json is invalid/);
  assert.equal(existsSync(join(nodes.alpha.home, '.claude', 'skills', 'shared')), false, 'nothing was written');
  const lib = await J('/api/armory/library');
  assert.equal(lib.bindingsFile.valid, false);
  assert.match(lib.deployBlocked, /invalid/);
  assert.ok(lib.bindingsFile.errors.some((e: string) => /unknown machine "gamma"/.test(e)));
  // the rest of the armory works as before
  assert.ok((await J('/api/armory')).armories.length === 2);
  writeFileSync(join(PERSONAL, 'bindings.json'), '{ not json');
  await sleep(3100);
  await assert.rejects(J('/api/armory/nodes/beta/preview'), (e: any) => e.code === 'BAD_BINDINGS' && /invalid JSON/.test(e.message));
  writeFileSync(join(PERSONAL, 'bindings.json'), good);
  await sleep(3100);
  assert.ok((await J('/api/armory/nodes/alpha/preview')).changes.length > 0);
});

test('fallback: the armory agent without armory-bindings - the node mappings decide and the library says so', async () => {
  const m = hub.get('alpha');
  const features = m.conn.info.features;
  // the file removes "shared" from beta (and the mirror says so too): make the mappings differ to see who decides
  writeFileSync(join(PERSONAL, 'nodes', 'beta.json'), JSON.stringify({ skills: ['shared', 'claude-only'], roles: ['ops'] }, null, 2) + '\n');
  try {
    m.conn.info = { ...m.conn.info, features: features.filter((f: string) => f !== 'armory-bindings') };
    await sleep(3100);
    const lib = await J('/api/armory/library');
    assert.equal(lib.source, 'mappings');
    assert.equal(lib.sourceReason, 'agent-too-old');
    assert.match(lib.sourceNote, /does not read bindings\.json/);
    const p = await J('/api/armory/nodes/beta/preview');
    assert.ok(changesOf(p).some((c: string) => c.startsWith('skill:shared:')), 'mappings: beta gets shared');
    assert.ok(p.notes.some((n: string) => /does not read bindings\.json/.test(n)));
    await assert.rejects(J('/api/armory/library/bindings/init', {}), (e: any) => e.code === 'UNSUPPORTED');
    await assert.rejects(J('/api/armory/armories/me/file', { path: 'bindings.json', content: readFileSync(join(PERSONAL, 'bindings.json'), 'utf8') }), (e: any) => e.code === 'UNSUPPORTED');
  } finally { m.conn.info = { ...m.conn.info, features }; }
  await sleep(3100);
  const p = await J('/api/armory/nodes/beta/preview');
  assert.equal(changesOf(p).some((c: string) => c.startsWith('skill:shared:')), false, 'bindings.json decides again');
  assert.equal((await J('/api/armory/library')).source, 'bindings');
});

test('bindings.json is proposable (path-based proposals); accepting it rewrites the mirror in the same commit', async () => {
  const cur = JSON.parse(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'));
  cur.bindings = cur.bindings.filter((b: any) => !(b.item.kind === 'role' && b.item.name === 'ops'));
  const tok = db.createServiceToken('session', ['read', 'propose']);
  const { status, j } = await req('/api/armory/proposals', { armory: 'me', title: 'No ops role', files: [{ path: 'bindings.json', content: JSON.stringify(cur, null, 2) + '\n' }] }, tok);
  assert.equal(status, 200, JSON.stringify(j));
  const c0 = commits(PERSONAL);
  const a = await J(`/api/armory/proposals/${j.id}/accept`, {});
  // "ops" was on both machines: alpha had no roles key (= every role), beta listed it
  assert.deepEqual(a.paths.sort(), ['bindings.json', 'nodes/alpha.json', 'nodes/beta.json']);
  assert.equal(commits(PERSONAL), c0 + 1);
  for (const n of ['alpha', 'beta']) assert.deepEqual(JSON.parse(readFileSync(join(PERSONAL, 'nodes', `${n}.json`), 'utf8')).roles, []);
  assert.equal(JSON.parse(readFileSync(join(PERSONAL, 'nodes', 'alpha.json'), 'utf8')).skills.length, 3, 'alpha: "*" became the explicit list of its bound skills');
});

test('0.23.1: a proposal is checked with its own files: a new skill and its binding, then removing both, accepted', async () => {
  const tok = db.createServiceToken('session', ['read', 'propose']);
  const cur = JSON.parse(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'));
  const withFresh = { ...cur, bindings: [...cur.bindings, { id: 'b_0f0f0f0f', item: { section: 'me', kind: 'skill', name: 'fresh' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude'] }] };
  const add = await req('/api/armory/proposals', { armory: 'me', title: 'Add fresh', files: [{ path: 'skills/fresh/SKILL.md', content: skillMd('fresh') }, { path: 'bindings.json', content: JSON.stringify(withFresh, null, 2) + '\n' }] }, tok);
  assert.equal(add.status, 200, JSON.stringify(add.j));
  const a = await J(`/api/armory/proposals/${add.j.id}/accept`, {});
  assert.ok(a.paths.includes('skills/fresh/SKILL.md') && a.paths.includes('bindings.json'));
  assert.ok(JSON.parse(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8')).bindings.some((b: any) => b.id === 'b_0f0f0f0f'));
  // removing the skill and its binding together
  const rm = await req('/api/armory/proposals', { armory: 'me', title: 'Drop fresh', files: [{ path: 'skills/fresh/SKILL.md', remove: true }, { path: 'bindings.json', content: JSON.stringify(cur, null, 2) + '\n' }] }, tok);
  assert.equal(rm.status, 200, JSON.stringify(rm.j));
  await J(`/api/armory/proposals/${rm.j.id}/accept`, {});
  assert.equal(existsSync(join(PERSONAL, 'skills', 'fresh', 'SKILL.md')), false);
  assert.equal(JSON.parse(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8')).bindings.some((b: any) => b.id === 'b_0f0f0f0f'), false);
  // a binding to a skill that neither exists nor is added is still refused with the same message
  const ghost = { ...cur, bindings: [...cur.bindings, { id: 'b_0e0e0e0e', item: { section: 'me', kind: 'skill', name: 'ghost' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude'] }] };
  const bad = await req('/api/armory/proposals', { armory: 'me', title: 'Ghost', files: [{ path: 'skills/other/SKILL.md', content: skillMd('other') }, { path: 'bindings.json', content: JSON.stringify(ghost, null, 2) + '\n' }] }, tok);
  assert.equal(bad.status, 400);
  assert.equal(bad.j.error.code, 'BAD_BINDINGS');
  assert.match(bad.j.error.message, /section me has no skill "ghost"/);
});

test('visibility compare: a new global skill on one machine is listed for Claude and (through the link) Codex only there', async () => {
  put(join(nodes.alpha.home, '.claude', 'skills', 'drafts', 'SKILL.md'), skillMd('drafts'));
  const v = await J(`/api/armory/library/visibility?compare=${encodeURIComponent(snapshotId)}`);
  assert.equal(v.compare.id, snapshotId);
  assert.equal(v.compare.ok, false);
  const got = v.compare.differences.map((d: any) => `${d.node}|${d.tool}|${d.project ?? ''}|${d.name}|${d.kind}`).sort();
  assert.deepEqual(got, [`alpha|claude||drafts|added`, `alpha|claude|${PID}|drafts|added`, `alpha|codex||drafts|added`, `alpha|codex|${PID}|drafts|added`].sort());
  assert.deepEqual(v.compare.incomparable, []);
  await assert.rejects(J('/api/armory/library/visibility?compare=nope'), (e: any) => e.status === 404);
});

test('role skill references (0.23.0): previewed with library.json, shown in the library, a note for an agent without role-skill-refs, a missing one blocks only the role', async () => {
  const cur = JSON.parse(readFileSync(join(PERSONAL, 'bindings.json'), 'utf8'));
  cur.bindings.push({ id: 'b_0e0e0e0e', item: { section: 'me', kind: 'role', name: 'ops' }, target: { type: 'all' }, machines: ['beta'], tools: ['claude', 'codex', 'antigravity'] });
  await J('/api/armory/armories/me/file', { path: 'bindings.json', content: JSON.stringify(cur, null, 2) + '\n' });
  // a skill list with an invalid entry is refused on write (role settings are validated)
  await assert.rejects(J('/api/armory/armories/me/file', { path: 'roles/ops/longhall.json', content: JSON.stringify({ skills: ['nope'] }) }), (e: any) => e.status === 400 && /is not a skill reference/.test(e.message));
  await J('/api/armory/armories/me/file', { path: 'roles/ops/longhall.json', content: JSON.stringify({ skills: ['private/shared', `repo:${PID}/local`] }) });
  const p = await J('/api/armory/nodes/beta/preview');
  const ops = p.changes.find((c: any) => c.item === 'dir:roles/ops');
  assert.ok(ops && ops.action === 'create', JSON.stringify(p.changes.map((c: any) => `${c.item}:${c.action}`)));
  assert.deepEqual(ops.files.map((f: any) => f.path).sort(), ['ROLE.md', 'library.json', 'longhall.json', 'skills/shared/SKILL.md']);
  assert.equal(p.notes.some((n: string) => /does not read library\.json/.test(n)), false, 'the agent has role-skill-refs');
  const lib = await J('/api/armory/library');
  const role = lib.sections.find((s: any) => s.id === 'me').roles.find((r: any) => r.name === 'ops');
  assert.deepEqual(role.skillRefs.map((k: any) => [k.ref, k.kind, k.exists, k.status]), [['private/shared', 'library', true, 'with-role'], [`repo:${PID}/local`, 'repo', true, 'in-project']]);
  // the bindings deliver "shared" globally on alpha only, and the role goes to beta: it comes with the role there
  assert.deepEqual(role.skillRefs[0].alreadyOn, ['alpha']);
  assert.deepEqual(role.skillRefs[1].machines.map((m: any) => [m.node, m.role, m.project]), [['alpha', false, 'present'], ['beta', true, 'present']]);
  // an agent without role-skill-refs: the role still comes (full copies), the preview says what it does not do
  const m = hub.get('beta');
  const features = m.conn.info.features;
  try {
    m.conn.info = { ...m.conn.info, features: features.filter((f: string) => f !== 'role-skill-refs') };
    const p2 = await J('/api/armory/nodes/beta/preview');
    assert.ok(p2.notes.includes('roles/ops: the agent on beta does not read library.json (upgrade it to 0.23.0) - the role\'s library skills load as role copies even where the session has them already, and its 1 project skill reference(s) are not loaded'), p2.notes.join('\n'));
  } finally { m.conn.info = { ...m.conn.info, features }; }
  // a reference to a skill that does not exist: the role is an error, the rest of the preview is unchanged
  await J('/api/armory/armories/me/file', { path: 'roles/ops/longhall.json', content: JSON.stringify({ skills: ['private/gone'] }) });
  const p3 = await J('/api/armory/nodes/beta/preview');
  assert.equal(p3.changes.some((c: any) => c.item === 'dir:roles/ops'), false);
  assert.ok(p3.errors.includes('me: roles/ops: longhall.json: skills: private/gone: section me has no skill gone - the role is not delivered'), JSON.stringify(p3.errors));
  assert.deepEqual(changesOf(p3), changesOf(p).filter((c: string) => !c.startsWith('dir:roles/ops:')), 'everything else as before');
});
