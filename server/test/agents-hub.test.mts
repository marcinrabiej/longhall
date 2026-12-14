// Armory agents (0.27.0) through the server API, with a personal armory on the hub's own disk and FAKE agents that
// answer the machine-side RPCs as the contract describes them (Part A): alpha announces library-agents, beta does not.
// The library view with agents, their places (link, repo) and the old-agent state; GET/POST library/agent with the file
// per tool; binding operations of kind agent; the desired state per machine (agents only to library-agents); pending
// keys; refused removal of a bound agent; repo status / prepare (rendered paths) / accept; project agents; import and
// "Connect to library" of an agent; accepting drift of an agent file; panel-only writes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { normalizeRemote, REGISTRY_KEY } from '../src/projects.mjs';
import { FakeAgent } from './fakeagent.mjs';
import { LIBRARY_PROJECTS_FEATURE, LIBRARY_REPO_FEATURE, filesHash } from '../../agent/src/armory/model.mjs';
import { LIBRARY_AGENTS_FEATURE, renderAgent } from '../../agent/src/armory/agentfmt.mjs';
import { sha256 } from '../../agent/src/armory/util.mjs';
import { REPO_REASONS } from '../src/armory/librepo.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
const collectorDir = join(repo, 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
const TOKEN = 'agents-hub-token';
const URL = 'https://example.com/acme/app.git';
const PID = normalizeRemote(URL)!;
const ALL = ['claude', 'codex', 'antigravity'];

const work = mkdtempSync(join(tmpdir(), 'longhall-agents-hub-'));
const PERSONAL = join(work, 'personal');
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const agentMd = (name: string, body = 'You review code.', extra = '') => `---\nname: ${name}\ndescription: About ${name}\n${extra}---\n\n${body}\n`;
const REVIEWER = agentMd('reviewer', 'You review code.', 'tools: Read, Grep, Bash\nmodel: sonnet\n');
const REVIEWER_META = JSON.stringify({ codex: { model: 'gpt-5.5', model_reasoning_effort: 'high' } }, null, 2) + '\n';
const libHash = (md: string) => filesHash([{ path: 'AGENT.md', content: md, encoding: 'utf8', size: Buffer.byteLength(md) } as any]);
const render = (tool: any, name: string, md: string, meta: any) => renderAgent(tool, name, md, meta, `me/${name}`) as any;
const PROJECT_AGENTS: Record<string, string> = { 'ai-code-reviewer': agentMd('ai-code-reviewer', 'Review the Acme diff.'), helper: agentMd('helper', 'Help.') };

let db: Db, hub: Hub, srv: LonghallServer, base: string;
let alpha: FakeAgent, beta: FakeAgent;
const calls = (a: FakeAgent, method: string) => a.calls.filter(c => c.method === method).map(c => c.params);

function fake(name: string, features: string[]) {
  const a = new FakeAgent(name);
  const home = `/home/${name}`;
  a.info = { name, host: name, platform: 'linux', claudeVersion: '2.1.316', agentVersion: '0.27.0', protocol: 7, features };
  a.handlers = {
    'projects.scan': () => ({ repos: [{ path: `${home}/dev/app`, remote: PID, worktreeOf: null, branch: 'main' }], roots: [], home }),
    'projects.jobs': () => ({ jobs: [] }),
    'projects.setDirectories': (p: any) => ({ directories: p.directories }),
    'inventory.get': () => ({ tools: {} }),
    'armory.projectSkills.list': (p: any) => ({ projects: (p.paths || []).map((path: string) => ({ path, skills: [], agents: [] })) }),
    'armory.projectAgents.list': (p: any) => ({ agents: Object.entries(PROJECT_AGENTS).map(([n, md]) => ({ project: p.project, checkout: '~/dev/app', name: n, description: `About ${n}`, path: `~/dev/app/.claude/agents/${n}.md`, hash: libHash(md) })) }),
    'armory.projectAgents.read': (p: any) => { const md = PROJECT_AGENTS[p.name]; if (!md) throw Object.assign(new Error(`no agent ${p.name}`), { code: -32004 }); return { project: p.project, name: p.name, files: [{ path: 'AGENT.md', content: md, encoding: 'utf8' }], hash: libHash(md) }; },
    'armory.preview': () => ({ changes: (a as any).previewChanges || [], notes: [] }),
    'armory.apply': () => ({ ok: true, applied: 0, changes: [], notes: [] }),
    'armory.libraryRepo.status': (p: any) => (a as any).repoStatus(p),
    'armory.libraryRepo.prepare': (p: any) => p.confirm ? { ok: true, project: '~/dev/app', branch: 'longhall/library-20261208-abc123', worktree: '~/dev/app/.longhall-worktrees/library-20261208-abc123', commit: 'c'.repeat(40), base: 'origin/main', baseCommit: 'b'.repeat(40), files: p.agents.flatMap((x: any) => x.files.map((f: any) => f.path)) } : { ok: true, project: '~/dev/app', base: 'origin/main', baseCommit: 'b'.repeat(40) },
    'armory.libraryRepo.read': (p: any) => ({ project: '~/dev/app', base: 'origin/main', baseCommit: 'b'.repeat(40), hash: libHash((a as any).repoMd), files: [{ path: 'AGENT.md', content: (a as any).repoMd, encoding: 'utf8' }] }),
    'armory.status': () => (a as any).statusResult || { drift: [], tools: {}, managed: {} },
  };
  (a as any).repoStatus = (p: any) => p.kind === 'agent'
    ? { project: '~/dev/app', base: 'origin/main', baseCommit: 'b'.repeat(40), agents: (p.agents || []).map((n: string) => ({ name: n, marker: null, worktreeMarker: null, defaultHash: null, worktreeHash: null, derived: { codex: { path: `.codex/agents/${n}.toml`, defaultHash: null, worktreeHash: null }, antigravity: { path: `.agents/agents/${n}.md`, defaultHash: null, worktreeHash: null } }, branches: [] })), notes: [] }
    : { project: '~/dev/app', base: 'origin/main', baseCommit: 'b'.repeat(40), skills: (p.skills || []).map((n: string) => ({ name: n, marker: null, worktreeMarker: null, defaultHash: null, worktreeHash: null, branches: [] })), notes: [] };
  return a;
}

async function req(path: string, body?: any, token = TOKEN): Promise<{ status: number; j: any }> {
  const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null) };
}
async function J(path: string, body?: any): Promise<any> {
  const { status, j } = await req(path, body);
  if (status >= 400) throw new Error(`${status} ${j?.error?.code}: ${j?.error?.message}`);
  return j;
}
async function E(path: string, body?: any) { const r = await req(path, body); assert.ok(r.status >= 400, `${path}: ${r.status} ${JSON.stringify(r.j).slice(0, 300)}`); return { status: r.status, code: r.j?.error?.code, message: r.j?.error?.message as string, data: r.j?.error?.data }; }

const BINDINGS = [
  { id: 'b_00000001', item: { section: 'me', kind: 'agent', name: 'reviewer' }, target: { type: 'all' }, machines: ['alpha', 'beta'], tools: ALL },
  { id: 'b_00000002', item: { section: 'me', kind: 'agent', name: 'planner' }, target: { type: 'project', project: PID, mode: 'link' }, machines: ['alpha', 'beta'], tools: ['claude', 'codex'] },
  { id: 'b_00000003', item: { section: 'me', kind: 'agent', name: 'reviewer' }, target: { type: 'project', project: PID, mode: 'repo' }, machines: ['alpha'], tools: ALL },
  { id: 'b_00000004', item: { section: 'me', kind: 'skill', name: 'notes' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude'] },
];
const bindingsHash = async () => (await J('/api/armory/library')).bindingsFile.hash;

before(async () => {
  for (const [p, c] of Object.entries({
    'armory.json': JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha', 'beta'] }),
    'skills/notes/SKILL.md': '---\nname: notes\ndescription: Notes\n---\n\nnotes\n',
    'agents/reviewer/AGENT.md': REVIEWER,
    'agents/reviewer/longhall.json': REVIEWER_META,
    'agents/planner/AGENT.md': agentMd('planner', 'Plan the work.'),
    'agents/spare/AGENT.md': agentMd('spare'),
    'agents/browser/AGENT.md': agentMd('browser'),
    'agents/broken/AGENT.md': 'no frontmatter\n',
    'nodes/alpha.json': JSON.stringify({ skills: [] }) + '\n',
    'nodes/beta.json': JSON.stringify({ skills: [] }) + '\n',
    'bindings.json': JSON.stringify({ version: 1, bindings: BINDINGS }, null, 2) + '\n',
  })) put(join(PERSONAL, p), c);
  const common = ['projects-registry', 'project-skills', 'project-skills-tools', LIBRARY_PROJECTS_FEATURE, LIBRARY_REPO_FEATURE, 'armory-bindings'];
  alpha = fake('alpha', [...common, LIBRARY_AGENTS_FEATURE]);
  beta = fake('beta', common);
  await alpha.start(); await beta.start();
  const web = mkdtempSync(join(work, 'web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'alpha', type: 'local', socket: alpha.sock }, { name: 'beta', type: 'local', socket: beta.sock }],
    armories: [{ name: 'me', node: null, path: PERSONAL, autoCommit: false }] };
  db = new Db(':memory:');
  db.kvSet(REGISTRY_KEY, { v: 1, projects: [{ id: PID, name: 'app', url: URL, addedAt: '2026-11-01T00:00:00.000Z', nodes: { alpha: { path: '~/dev/app' }, beta: { path: '~/dev/app' } } }], nodes: {}, seededAt: '2026-11-01T00:00:00.000Z' });
  for (const t of ['claude', 'codex', 'antigravity']) { db.setEnrollment('alpha', 'test', t); db.setEnrollment('beta', 'test', t); }
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => ['alpha', 'beta'].every(n => hub.get(n).conn.status === 'online' && (hub.get(n).conn.info?.features || []).includes('armory-bindings')));
  (alpha as any).previewChanges = [
    { item: 'agent:reviewer', kind: 'agent', tool: 'claude', action: 'create', path: '~/.claude/agents/reviewer.md' },
    { item: 'codex-agent:reviewer', kind: 'codexAgent', tool: 'codex', action: 'create', path: '~/.codex/agents/reviewer.toml' },
    { item: `project:${PID}|.claude/agents/planner.md|main`, kind: 'library-project', tool: 'claude', action: 'create', state: 'create', path: '~/dev/app/.claude/agents/planner.md', reason: null, notes: [], place: { project: PID, dir: '.claude/agents', name: 'planner', worktree: 'main', section: 'me', kind: 'agent' } },
    // a skill place with the same name: never counted for the agent's row
    { item: `project:${PID}|.claude/skills/planner|main`, kind: 'library-project', tool: 'claude', action: 'skip', state: 'conflict', path: '~/dev/app/.claude/skills/planner', reason: 'not ours', notes: [], place: { project: PID, dir: '.claude/skills', name: 'planner', worktree: 'main', section: 'me', kind: 'link' } },
  ];
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  await alpha?.stop(); await beta?.stop(); alpha?.cleanup(); beta?.cleanup();
  await sleep(50);
  rmSync(work, { recursive: true, force: true });
});

test('library view: agents per section, their project places (link, repo, old agent), the check with agent places', async () => {
  const l = await J('/api/armory/library?fresh=1');
  assert.equal(l.source, 'bindings', JSON.stringify(l.bindingsFile.errors));
  const ags = l.sections[0].agents;
  assert.deepEqual(ags.map((a: any) => a.name), ['broken', 'browser', 'planner', 'reviewer', 'spare']);
  const r = ags.find((a: any) => a.name === 'reviewer');
  assert.deepEqual(r, { name: 'reviewer', description: 'About reviewer', hash: libHash(REVIEWER), files: 1, source: null, bindings: ['b_00000001', 'b_00000003'], copies: [], errors: [] });
  assert.match(ags.find((a: any) => a.name === 'broken').errors.join(), /frontmatter/);
  assert.equal(l.check.ok, true, JSON.stringify(l.check.differences));
  const rows = l.projectPlaces.map((x: any) => [x.binding, x.kind, x.name, x.mode, x.node, x.state]);
  assert.deepEqual(rows, [
    ['b_00000002', 'agent', 'planner', 'link', 'alpha', 'pending'],
    ['b_00000002', 'agent', 'planner', 'link', 'beta', 'old agent'],
    ['b_00000003', 'agent', 'reviewer', 'repo', 'alpha', 'not in repo'],
  ]);
  const link = l.projectPlaces[0];
  assert.deepEqual(link.places.map((p: any) => [p.dir, p.state]), [['.claude/agents', 'create']]);
  assert.match(l.projectPlaces[1].reason, /too old for library agents \(it does not announce library-agents\)/);
  const rp = l.projectPlaces[2];
  assert.equal(rp.reason, REPO_REASONS.notInRepo('origin/main'));
  assert.deepEqual(Object.keys(rp.repo.derived), ['codex', 'antigravity']);
  assert.equal(rp.repo.derived.codex.libraryHash, sha256(render('codex', 'reviewer', REVIEWER, JSON.parse(REVIEWER_META)).content));
  // the repo status asked for agents separately (kind agent), the skill call keeps its shape
  const st = calls(alpha, 'armory.libraryRepo.status');
  assert.ok(st.some(p => p.kind === 'agent' && JSON.stringify(p.agents) === '["reviewer"]' && p.project === '~/dev/app'), JSON.stringify(st));
  assert.ok(!calls(beta, 'armory.libraryRepo.status').some(p => p.kind === 'agent'), 'never asks an agent without library-agents');
});

test('desired: agents rendered per tool for library-agents machines only; the older one gets none and a note', async () => {
  const a = (await J('/api/armory/nodes/alpha/desired')).desired;
  assert.deepEqual(a.tools.claude.agents.map((x: any) => [x.name, x.file, x.content]), [['reviewer', 'reviewer.md', REVIEWER]]);
  assert.match(a.tools.codex.agents[0].content, /model = "gpt-5\.5"\nmodel_reasoning_effort = "high"/);
  assert.equal(a.tools.antigravity.agents[0].file, 'reviewer.md');
  const lp = a.libraryProjects.find((e: any) => e.project === PID);
  assert.deepEqual(lp.agents.map((x: any) => [x.name, x.tool, x.dir, x.file]), [['planner', 'claude', '.claude/agents', 'planner.md'], ['planner', 'codex', '.codex/agents', 'planner.toml']]);
  const b = (await J('/api/armory/nodes/beta/desired')).desired;
  for (const t of ALL) assert.equal('agents' in b.tools[t], false, t);
  assert.ok(b.libraryProjects.every((e: any) => !('agents' in e) && !('heldAgents' in e)));
  assert.ok(b.notes.some((n: string) => n === 'beta: the agent is too old for library agents (it does not announce library-agents; upgrade it to 0.27.0) - agents are skipped there until it is upgraded'), b.notes.join('\n'));
  // the preview sent to alpha carries them
  await J('/api/armory/nodes/alpha/preview');
  const sent = calls(alpha, 'armory.preview').at(-1).desired;
  assert.equal(sent.tools.claude.agents[0].contentHash, sha256(REVIEWER));
});

test('pending: agent changes under agent:<section>/<name>; agent kinds are taken by the automatic deploy', async () => {
  const p = await J('/api/armory/library/pending?fresh=1');
  const alphaItems = p.items.filter((i: any) => i.node === 'alpha');
  assert.deepEqual(alphaItems.map((i: any) => [i.item, i.libraryKey]), [
    ['agent:reviewer', 'agent:me/reviewer'], ['codex-agent:reviewer', 'agent:me/reviewer'],
    [`project:${PID}|.claude/agents/planner.md|main`, 'agent:me/planner'],
  ]);
  assert.ok(p.keys.some((k: any) => k.key === 'agent:me/reviewer' && k.count === 2));
  const pend = await J('/api/armory/pending?refresh=1');
  const n = pend.nodes.find((x: any) => x.node === 'alpha');
  assert.equal(pend.autoDeploy.enabled, false);
  assert.equal(n.count, 3);
});

test('GET library/agent: files, hashes, metadata, errors and the file each tool reads', async () => {
  const g = await J('/api/armory/library/agent?section=me&name=reviewer');
  assert.deepEqual([g.section, g.name, g.description, g.libraryHash, g.errors, g.meta.codex.model], ['me', 'reviewer', 'About reviewer', libHash(REVIEWER), [], 'gpt-5.5']);
  assert.deepEqual(g.files.map((f: any) => [f.path, f.content]), [['AGENT.md', REVIEWER], ['longhall.json', REVIEWER_META]]);
  assert.deepEqual(Object.keys(g.rendered), ALL);
  assert.deepEqual([g.rendered.claude.file, g.rendered.claude.content, g.rendered.claude.dir, g.rendered.claude.projectDir], ['reviewer.md', REVIEWER, '.claude/agents', '.claude/agents']);
  assert.equal(g.rendered.codex.file, 'reviewer.toml');
  assert.equal(g.rendered.codex.content, render('codex', 'reviewer', REVIEWER, JSON.parse(REVIEWER_META)).content);
  assert.match(g.rendered.antigravity.content, /tools: \[read_file, run_command, manage_task\]/);
  const br = await J('/api/armory/library/agent?section=me&name=browser');
  assert.match(br.rendered.antigravity.error, /Antigravity built-in agent name/);
  assert.ok(br.rendered.codex.content);
  const bk = await J('/api/armory/library/agent?section=me&name=broken');
  assert.ok(bk.errors.length && bk.rendered.claude.error);
  assert.equal((await E('/api/armory/library/agent?section=me&name=ghost')).status, 404);
  assert.equal((await E('/api/armory/library/agent?section=me&name=..')).status, 400);
});

test('POST library/agent: create, edit with the hash check, longhall.json kept or replaced, validation, panel only', async () => {
  const md = agentMd('writer', 'Write docs.');
  const c = await J('/api/armory/library/agent', { section: 'me', name: 'writer', create: true, files: [{ path: 'AGENT.md', content: md }] });
  assert.deepEqual([c.ok, c.changed, c.created, c.libraryHash, c.paths], [true, true, true, libHash(md), ['agents/writer']]);
  assert.equal(readFileSync(join(PERSONAL, 'agents/writer/AGENT.md'), 'utf8'), md);
  assert.equal((await E('/api/armory/library/agent', { section: 'me', name: 'writer', create: true, files: [{ path: 'AGENT.md', content: md }] })).code, 'EXISTS');
  assert.equal((await E('/api/armory/library/agent', { section: 'me', name: 'nobody', expectHash: 'x', files: [{ path: 'AGENT.md', content: agentMd('nobody') }] })).status, 404);
  assert.equal((await E('/api/armory/library/agent', { section: 'me', name: 'writer', expectHash: 'old', files: [{ path: 'AGENT.md', content: agentMd('writer', 'v2') }] })).code, 'STALE');
  const bad1 = await E('/api/armory/library/agent', { section: 'me', name: 'writer', expectHash: c.hash, files: [{ path: 'AGENT.md', content: agentMd('other') }] });
  assert.deepEqual([bad1.status, bad1.code], [400, 'BAD_AGENT']);
  assert.match(bad1.message, /name "other" must be the folder name "writer"/);
  assert.equal((await E('/api/armory/library/agent', { section: 'me', name: 'writer', expectHash: c.hash, files: [{ path: 'AGENT.md', content: md }, { path: 'notes.md', content: 'x' }] })).status, 400);
  assert.equal((await E('/api/armory/library/agent', { section: 'me', name: 'writer', expectHash: c.hash, files: [{ path: 'AGENT.md', content: md }, { path: 'longhall.json', content: '{' }] })).code, 'BAD_META');
  assert.equal((await E('/api/armory/library/agent', { section: 'me', name: 'writer', expectHash: c.hash, files: [{ path: 'AGENT.md', content: md }, { path: 'longhall.json', content: '{"antigravity": {"model": "huge"}}' }] })).code, 'BAD_AGENT');
  const same = await J('/api/armory/library/agent', { section: 'me', name: 'writer', expectHash: c.hash, files: [{ path: 'AGENT.md', content: md }] });
  assert.equal(same.changed, false);
  const meta = '{"tools": {"only": ["claude", "codex"]}}\n';
  const e1 = await J('/api/armory/library/agent', { section: 'me', name: 'writer', expectHash: c.hash, files: [{ path: 'AGENT.md', content: agentMd('writer', 'v2') }, { path: 'longhall.json', content: meta }] });
  assert.equal(readFileSync(join(PERSONAL, 'agents/writer/longhall.json'), 'utf8'), meta);
  // AGENT.md alone keeps longhall.json; the library hash (AGENT.md only) is accepted as expectHash then
  const e2 = await J('/api/armory/library/agent', { section: 'me', name: 'writer', expectHash: e1.libraryHash, files: [{ path: 'AGENT.md', content: agentMd('writer', 'v3') }] });
  assert.equal(e2.changed, true);
  assert.equal(readFileSync(join(PERSONAL, 'agents/writer/longhall.json'), 'utf8'), meta);
  assert.equal((await J('/api/armory/library/agent?section=me&name=writer')).rendered.antigravity.error, 'agents/writer/longhall.json excludes Antigravity');
  // the armory file route keeps agent folders to AGENT.md and longhall.json
  assert.equal((await E('/api/armory/armories/me/file', { path: 'agents/writer/extra.md', content: 'x' })).code, 'BAD_AGENT');
  assert.equal((await E('/api/armory/armories/me/file', { path: 'agents/writer/longhall.json', content: '{"tools": {"only": ["vim"]}}' })).code, 'BAD_META');
  const tok = db.createServiceToken('arm', ['read', 'armory', 'propose']);
  const r = await req('/api/armory/library/agent', { section: 'me', name: 'writer', create: true, files: [] }, tok);
  assert.equal(r.status, 403);
  assert.match(r.j.error.message, /admin only, in the panel/);
  assert.equal((await req('/api/armory/library/agent?section=me&name=writer', undefined, tok)).status, 200);
  assert.equal((await req(`/api/armory/library/project-agents?project=${encodeURIComponent(PID)}`, undefined, tok)).status, 200);
});

test('bindings operations of kind agent; a bound agent cannot be removed from the armory, an unbound one can', async () => {
  const h = await bindingsHash();
  const w = await J('/api/armory/library/bindings', { expectHash: h, ops: [
    { op: 'set', item: { section: 'me', kind: 'agent', name: 'writer' }, target: { type: 'all' }, machine: 'alpha', on: true },
    { op: 'tool', item: { section: 'me', kind: 'agent', name: 'reviewer' }, tool: 'antigravity', on: false },
  ] });
  assert.deepEqual(w.applied.map((x: any) => x.result), ['created', 'changed']);
  const rec = w.library.bindings.find((b: any) => b.item.name === 'writer');
  assert.deepEqual([rec.item.kind, rec.machines, rec.tools], ['agent', ['alpha'], ['claude', 'codex']]);
  assert.ok(w.library.sections[0].agents.find((a: any) => a.name === 'writer').bindings.includes(rec.id));
  const bad = await E('/api/armory/library/bindings', { expectHash: w.hash, ops: [{ op: 'tool', item: { section: 'me', kind: 'agent', name: 'writer' }, tool: 'antigravity', on: true }] });
  assert.equal(bad.code, 'BAD_OP');
  assert.match(bad.message, /agents\/writer\/longhall\.json excludes antigravity/);
  for (const path of ['agents/writer', 'agents/writer/AGENT.md']) {
    const e = await E('/api/armory/armories/me/file/remove', { path });
    assert.deepEqual([e.status, e.code], [409, 'BOUND'], path);
    assert.match(e.message, /^agent me\/writer has bindings \(b_[0-9a-f]{8}\)/);
  }
  assert.equal((await J('/api/armory/armories/me/file/remove', { path: 'agents/spare' })).removed, true);
  assert.equal(existsSync(join(PERSONAL, 'agents/spare')), false);
});

test('repo mode: status with the rendered files, prepare sends the rendered paths, accept takes AGENT.md back', async () => {
  const meta = JSON.parse(REVIEWER_META);
  // the reviewer binding has claude and codex now (antigravity switched off above)
  const pre = await J('/api/armory/library/repo/prepare', { kind: 'agent', project: PID, machine: 'alpha' });
  assert.deepEqual([pre.kind, pre.dryRun, pre.written, pre.refused], ['agent', true, false, null]);
  const sent = calls(alpha, 'armory.libraryRepo.prepare').at(-1);
  assert.deepEqual([sent.project, sent.kind, sent.confirm], ['~/dev/app', 'agent', false]);
  assert.deepEqual(sent.agents.map((x: any) => [x.name, x.section, x.hash]), [['reviewer', 'me', libHash(REVIEWER)]]);
  assert.deepEqual(sent.agents[0].files, [
    { path: '.claude/agents/reviewer.md', content: REVIEWER },
    { path: '.codex/agents/reviewer.toml', content: render('codex', 'reviewer', REVIEWER, meta).content },
  ]);
  const done = await J('/api/armory/library/repo/prepare', { kind: 'agent', project: PID, machine: 'alpha', agents: ['reviewer'], confirm: true });
  assert.deepEqual([done.written, done.pushed, done.branch], [true, false, 'longhall/library-20261208-abc123']);
  assert.match(done.instruction, /^Longhall prepared a branch with library agents for app/);
  assert.match(done.instruction, /\nAgents: reviewer \(me\)\n/);
  assert.equal((await E('/api/armory/library/repo/prepare', { kind: 'agent', project: PID, machine: 'alpha', agents: ['planner'] })).code, 'NOT_BOUND');
  assert.equal((await E('/api/armory/library/repo/prepare', { kind: 'agent', project: PID, machine: 'beta' })).code, 'NOT_BOUND');
  assert.equal((await E('/api/armory/library/repo/prepare', { kind: 'role', project: PID, machine: 'alpha' })).status, 400);
  // in sync only when the rendered files in the default branch are the library's too
  const marker = { section: 'me', name: 'reviewer', hash: libHash(REVIEWER) };
  const codexHash = sha256(render('codex', 'reviewer', REVIEWER, meta).content);
  const status = (codexDefault: string | null) => (p: any) => ({ project: '~/dev/app', base: 'origin/main', baseCommit: 'b'.repeat(40), notes: [], agents: p.kind === 'agent' ? [{ name: 'reviewer', marker, worktreeMarker: marker, defaultHash: marker.hash, worktreeHash: marker.hash, derived: { codex: { path: '.codex/agents/reviewer.toml', defaultHash: codexDefault, worktreeHash: codexDefault }, antigravity: { path: '.agents/agents/reviewer.md', defaultHash: null, worktreeHash: null } }, branches: [] }] : undefined, skills: [] });
  (alpha as any).repoStatus = status('stale');
  const r1 = (await J(`/api/armory/library/repo/status?project=${encodeURIComponent(PID)}&machine=alpha`)).rows.find((x: any) => x.kind === 'agent');
  assert.deepEqual([r1.state, r1.reason], ['library newer', REPO_REASONS.newerFiles]);
  (alpha as any).repoStatus = status(codexHash);
  const r2 = (await J(`/api/armory/library/repo/status?project=${encodeURIComponent(PID)}&machine=alpha`)).rows.find((x: any) => x.kind === 'agent');
  assert.deepEqual([r2.state, r2.repo.derived.codex.wanted, r2.repo.derived.antigravity.wanted], ['in sync', true, false]);
  // accept: the repository's .claude/agents/reviewer.md into AGENT.md (longhall.json kept)
  const changed = agentMd('reviewer', 'You review code carefully.', 'tools: Read, Grep, Bash\nmodel: sonnet\n');
  (alpha as any).repoMd = changed;
  const pv = await J('/api/armory/library/repo/accept', { kind: 'agent', project: PID, machine: 'alpha', name: 'reviewer', section: 'me' });
  assert.deepEqual([pv.kind, pv.same, pv.changed, pv.written], ['agent', false, ['AGENT.md'], false]);
  assert.deepEqual(calls(alpha, 'armory.libraryRepo.read').at(-1), { project: '~/dev/app', kind: 'agent', name: 'reviewer', from: 'worktree' });
  const ok = await J('/api/armory/library/repo/accept', { kind: 'agent', project: PID, machine: 'alpha', name: 'reviewer', section: 'me', confirm: true });
  assert.deepEqual([ok.written, ok.paths], [true, ['agents/reviewer']]);
  assert.equal(readFileSync(join(PERSONAL, 'agents/reviewer/AGENT.md'), 'utf8'), changed);
  assert.equal(readFileSync(join(PERSONAL, 'agents/reviewer/longhall.json'), 'utf8'), REVIEWER_META);
  (alpha as any).repoMd = agentMd('intruder');
  assert.equal((await E('/api/armory/library/repo/accept', { kind: 'agent', project: PID, machine: 'alpha', name: 'reviewer', section: 'me', confirm: true })).code, 'BAD_AGENT');
});

test('project agents: every library-agents machine, the checkout path as project, older machines named', async () => {
  const before = calls(alpha, 'armory.projectAgents.list').length;
  const r = await J(`/api/armory/library/project-agents?project=${encodeURIComponent(PID)}`);
  assert.deepEqual(r.agents.map((x: any) => [x.machine, x.project, x.projectName, x.name, x.checkout, x.path, x.hash, x.section ?? null]), [
    ['alpha', PID, 'app', 'ai-code-reviewer', '~/dev/app', '~/dev/app/.claude/agents/ai-code-reviewer.md', libHash(PROJECT_AGENTS['ai-code-reviewer']), null],
    ['alpha', PID, 'app', 'helper', '~/dev/app', '~/dev/app/.claude/agents/helper.md', libHash(PROJECT_AGENTS.helper), null],
  ]);
  assert.deepEqual(r.machines.map((m: any) => [m.machine, m.state]), [['alpha', 'ok'], ['beta', 'old agent']]);
  assert.deepEqual(calls(alpha, 'armory.projectAgents.list').slice(before), [{ project: '~/dev/app' }]);
  assert.equal(calls(beta, 'armory.projectAgents.list').length, 0);
  assert.equal((await E('/api/armory/library/project-agents?project=nope')).code, 'UNKNOWN_PROJECT');
  assert.equal((await J('/api/armory/library/project-agents')).agents.length, 2);
});

test('import and Connect to library with kind agent: preview, write with provenance, a repo binding; older machine refused', async () => {
  const from = { type: 'project', project: PID, machine: 'alpha', name: 'ai-code-reviewer' };
  const pv = await J('/api/armory/library/import', { kind: 'agent', from, section: 'me' });
  assert.deepEqual([pv.kind, pv.dryRun, pv.name, pv.count, pv.exists, pv.refused, pv.errors], ['agent', true, 'ai-code-reviewer', 1, false, null, []]);
  assert.deepEqual(pv.files.map((f: any) => f.path), ['AGENT.md']);
  assert.deepEqual([pv.source.type, pv.source.project, pv.source.node, pv.source.path], ['project', PID, 'alpha', '.claude/agents/ai-code-reviewer.md']);
  assert.deepEqual(calls(alpha, 'armory.projectAgents.read').at(-1), { project: '~/dev/app', name: 'ai-code-reviewer' });
  const w = await J('/api/armory/library/import', { kind: 'agent', from, section: 'me', confirm: true });
  assert.deepEqual([w.written, w.paths], [true, ['agents/ai-code-reviewer']]);
  assert.equal(readFileSync(join(PERSONAL, 'agents/ai-code-reviewer/AGENT.md'), 'utf8'), PROJECT_AGENTS['ai-code-reviewer']);
  assert.equal(JSON.parse(readFileSync(join(PERSONAL, 'agents/ai-code-reviewer/longhall.json'), 'utf8')).source.path, '.claude/agents/ai-code-reviewer.md');
  assert.ok(w.library.sections[0].agents.some((a: any) => a.name === 'ai-code-reviewer' && a.source?.type === 'project'));
  // under another name the frontmatter name no longer matches: refused in the preview
  const other = await J('/api/armory/library/import', { kind: 'agent', from, section: 'me', name: 'renamed' });
  assert.match(other.refused, /name "ai-code-reviewer" must be the folder name "renamed"/);
  assert.equal((await E('/api/armory/library/import', { kind: 'agent', from, section: 'me', name: 'renamed', confirm: true })).code, 'BAD_AGENT');
  assert.equal((await E('/api/armory/library/import', { kind: 'agent', from: { ...from, machine: 'beta' }, section: 'me' })).code, 'UNSUPPORTED');
  assert.equal((await E('/api/armory/library/import', { kind: 'agent', from: { type: 'node', machine: 'alpha', tool: 'claude', name: 'x' }, section: 'me' })).status, 400);
  // Connect to library: import + a binding to the project in mode repo on that machine, one preview
  const h = await bindingsHash();
  const cp = await J('/api/armory/library/connect', { kind: 'agent', project: PID, machine: 'alpha', name: 'helper', section: 'me', expectHash: h });
  assert.deepEqual([cp.dryRun, cp.import.kind, cp.binding.record.item, cp.binding.record.target], [true, 'agent', { section: 'me', kind: 'agent', name: 'helper' }, { type: 'project', project: PID, mode: 'repo' }]);
  assert.match(cp.next, /\.claude\/agents\/\.library\.json/);
  const c = await J('/api/armory/library/connect', { kind: 'agent', project: PID, machine: 'alpha', name: 'helper', section: 'me', expectHash: h, confirm: true });
  assert.equal(c.written, true);
  assert.ok(existsSync(join(PERSONAL, 'agents/helper/AGENT.md')));
  const rec = c.library.bindings.find((b: any) => b.item.kind === 'agent' && b.item.name === 'helper');
  assert.deepEqual([rec.machines, rec.tools, rec.target.mode], [['alpha'], ALL, 'repo']);
  // the project agents now name the section they are connected to
  const pa = await J(`/api/armory/library/project-agents?project=${encodeURIComponent(PID)}`);
  assert.equal(pa.agents.find((x: any) => x.name === 'helper').section, 'me');
});

test('drift of an agent file: Claude Code\'s file goes back into AGENT.md, a rendered one is manual', async () => {
  const edited = agentMd('reviewer', 'Edited on the machine.', 'tools: Read\n');
  (alpha as any).statusResult = { drift: [
    { item: 'agent:reviewer', kind: 'agent', tool: 'claude', state: 'modified', current: edited, detail: { armory: 'me' } },
    { item: 'codex-agent:reviewer', kind: 'codexAgent', tool: 'codex', state: 'modified', detail: { armory: 'me' } },
  ], tools: { claude: { agents: { reviewer: { armory: 'me' } } } }, managed: {} };
  const m = await J('/api/armory/nodes/alpha/drift/accept', { item: 'codex-agent:reviewer' });
  assert.deepEqual([m.ok, m.manual], [false, true]);
  assert.match(m.reason, /^Codex reads a file Longhall renders from agents\/reviewer\/AGENT\.md/);
  const a = await J('/api/armory/nodes/alpha/drift/accept', { item: 'agent:reviewer' });
  assert.deepEqual([a.ok, a.written], [true, ['me:agents/reviewer/AGENT.md']]);
  assert.equal(readFileSync(join(PERSONAL, 'agents/reviewer/AGENT.md'), 'utf8'), edited);
  assert.deepEqual(calls(alpha, 'armory.apply').at(-1).only, ['agent:reviewer']);
});
