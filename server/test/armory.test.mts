// Armory (0.10.0): invitations without outbound actions, auto-commit on/off, and integration through the server API
// with two REAL agents (agent/dist/agent.mjs) on throwaway HOMEs plus a 0.9-style agent: enroll, preview, deploy,
// manual edit -> drift -> accept into canon / overwrite with canon, skills per node, fragment removal, an
// un-enrolled node left untouched, learned approvals, teams. Needs `npm run build` in agent/ first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { FakeAgent } from './fakeagent.mjs';
import { MANUAL_PROVIDER, newMember, detectHost } from '../src/armory/invite.mjs';

const here = dirname(fileURLToPath(import.meta.url));                  // server/build/server/test
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const collectorDir = join(repo, 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
const TOKEN = 'armory-test-token';

// ---------- invitations ----------

test('invitations: member record + instructions, manual provider, no outbound action at all', async () => {
  const src = readFileSync(join(repo, 'server', 'src', 'armory', 'invite.mts'), 'utf8');
  for (const mod of ['node:child_process', 'node:http', 'node:https', 'node:net', 'node:dns', 'node:tls']) assert.equal(src.includes(`'${mod}'`), false, `invite module must not import ${mod}`);
  assert.equal(/\bfetch\(/.test(src), false, 'invite module never calls fetch');
  const realFetch = globalThis.fetch;
  let fetched = 0;
  (globalThis as any).fetch = async () => { fetched++; throw new Error('no network in invitations'); };
  try {
    const m = newMember({ name: 'Test Person', email: 'test.person@example.com', role: 'member' }, 'web:abc', []);
    assert.match(m.id, /^m_[0-9a-f]{12}$/);
    assert.equal(m.status, 'invited');
    const inv = MANUAL_PROVIDER.instructions({ team: 'acme', member: m, cloneUrl: 'codecommit::eu-central-1://acme-armory', host: detectHost('codecommit::eu-central-1://acme-armory'), inviter: 'web:abc' });
    assert.equal(inv.outbound, 'nothing');
    assert.equal(inv.automatic, false);
    assert.ok(inv.forInviter.some(s => /codecommit:GitPull/.test(s)));
    assert.ok(inv.withoutLonghall.some(s => s.includes('enabledPlugins') && s.includes('acme@longhall-acme')));
    assert.ok(inv.text.includes('Test Person') && inv.text.includes('git clone codecommit::eu-central-1://acme-armory'));
    assert.throws(() => newMember({ name: 'x', email: 'not-an-email' }, 'a', []), /email/);
    assert.throws(() => newMember({ name: 'x', email: 'test.person@example.com' }, 'a', [m]), /already a member/);
    assert.throws(() => newMember({ name: 'x', email: 'y@example.com', provider: 'github' }, 'a', []), /only "manual"/);
    assert.equal(detectHost('git@github.com:acme/armory.git'), 'github');
    assert.equal(detectHost(null), 'none');
  } finally { globalThis.fetch = realFetch; }
  assert.equal(fetched, 0);
});

// ---------- integration ----------

interface Node { name: string; root: string; home: string; state: string; sock: string; proc: ChildProcess | null }
const nodes: Record<string, Node> = {};
let db: Db, hub: Hub, srv: LonghallServer, base: string, old: FakeAgent;
const work = mkdtempSync(join(tmpdir(), 'longhall-armory-int-'));

function mkNode(name: string): Node {
  const root = join(work, name);
  const home = join(root, 'home');
  const state = join(root, 'state');
  mkdirSync(join(home, '.claude', 'skills', 'own-skill'), { recursive: true });
  writeFileSync(join(home, '.claude', 'skills', 'own-skill', 'SKILL.md'), `---\ndescription: ${name} own skill\n---\nmine\n`);
  writeFileSync(join(home, '.claude', 'CLAUDE.md'), `# ${name} rules\n`);
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus', env: { PRIVATE_TOKEN: `secret-${name}-123456` }, permissions: { allow: ['Bash(ls)'] } }, null, 2) + '\n');
  for (const p of ['acme', 'webshop']) mkdirSync(join(home, 'dev', p, '.claude'), { recursive: true });
  writeFileSync(join(home, 'dev', 'acme', '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash(npm test:*)'] } }, null, 2) + '\n');
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { tracker: { command: 'npx', args: ['tracker'], env: { TRACKER_KEY: `mcp-secret-${name}` } } }, projects: {} }));
  mkdirSync(state, { recursive: true });
  const cfg = join(root, 'agent.json');
  writeFileSync(cfg, JSON.stringify({ name, directories: [join(home, 'dev', 'acme'), join(home, 'dev', 'webshop')], claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(root, 'no-tmux') }));
  return { name, root, home, state, sock: join(state, 'agent.sock'), proc: null };
}

function startAgent(n: Node) {
  const env = { ...process.env, HOME: n.home, LONGHALL_STATE_DIR: n.state, LONGHALL_CONFIG: join(n.root, 'agent.json'), LONGHALL_SOCK: n.sock, LONGHALL_HOME: join(n.root, 'share') };
  delete (env as any).CLAUDE_CONFIG_DIR;
  delete (env as any).LONGHALL_PREFIX;
  delete (env as any).LONGHALL_CONFIG_DIR;
  delete (env as any).LONGHALL_SECRETS_FILE;
  n.proc = spawn(process.execPath, [AGENT, 'serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  n.proc.stderr!.on('data', () => {});
}

function snapshot(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => { for (const x of readdirSync(d).sort()) { const p = join(d, x); const st = statSync(p); if (st.isDirectory()) walk(p); else if (st.isFile()) out.push(`${p.slice(dir.length)}\n${readFileSync(p, 'utf8')}`); } };
  walk(dir);
  return out.join('\n---\n');
}

async function J(path: string, body?: any, method?: string): Promise<any> {
  const r = await fetch(base + path, { method: method || (body !== undefined ? 'POST' : 'GET'), headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j: any = await r.json().catch(() => null);
  if (!r.ok) { const e: any = new Error(`${r.status} ${j?.error?.code}: ${j?.error?.message}`); e.status = r.status; e.code = j?.error?.code; throw e; }
  return j;
}

function makeArmory(dir: string, files: Record<string, string>, gitInit: boolean) {
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  if (gitInit) {
    execFileSync('git', ['init', '-q', dir]);
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'add', '-A']);
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init']);
  }
}
const commits = (dir: string) => Number(execFileSync('git', ['-C', dir, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim());

const PERSONAL = join(work, 'personal-armory');
const TEAM = join(work, 'team-armory');
const PLAIN = join(work, 'plain-armory');

before(async () => {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  nodes.a = mkNode('node-a');
  nodes.b = mkNode('node-b');
  startAgent(nodes.a); startAgent(nodes.b);
  await until(() => existsSync(nodes.a.sock) && existsSync(nodes.b.sock));
  old = new FakeAgent('old-node');
  await old.start();
  makeArmory(PERSONAL, {
    'armory.json': JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['node-a', 'node-b'] }),
    'rules/common.md': '# Common rules\nAlways answer in English.\n',
    'rules/nodes/node-a.md': '## node-a\nThis node has a browser.\n',
    'rules/nodes/node-b.md': '## node-b\nNo browser here.\n',
    'skills/shared-skill/SKILL.md': '---\ndescription: on every node\n---\nshared\n',
    'skills/browser-skill/SKILL.md': '---\ndescription: needs a browser\n---\nbrowser\n',
    'skills/browser-skill/scripts/open.sh': '#!/bin/sh\necho open\n',
    'settings/statusline.json': JSON.stringify({ statusLine: { type: 'command', command: 'node ~/.local/share/longhall/statusline.mjs' } }, null, 2) + '\n',
    'settings/extra.json': JSON.stringify({ env: { LONGHALL_TEST_FLAG: 'on' }, permissions: { deny: ['Read(./.env)'] } }, null, 2) + '\n',
    'nodes/node-a.json': JSON.stringify({ skills: ['shared-skill', 'browser-skill'] }) + '\n',
    'nodes/node-b.json': JSON.stringify({ skills: ['shared-skill'] }) + '\n',
    'longhall/config/agent.json': '{"private": true}\n',
  }, true);
  makeArmory(TEAM, {
    'armory.json': JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] }),
    'rules/common.md': 'Acme team: run the linter before committing.\n',
    'skills/acme-release/SKILL.md': '---\ndescription: acme release steps\n---\nrelease\n',
    'settings/team.json': JSON.stringify({ permissions: { allow: ['Bash(make test)'] } }) + '\n',
    'members.json': JSON.stringify({ members: [] }) + '\n',
  }, true);
  makeArmory(PLAIN, { 'armory.json': JSON.stringify({ layout: 1, name: 'plain', kind: 'personal', nodes: [] }), 'rules/common.md': 'x\n' }, true);
  const web = mkdtempSync(join(tmpdir(), 'longhall-web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'node-a', type: 'local', socket: nodes.a.sock }, { name: 'node-b', type: 'local', socket: nodes.b.sock }, { name: 'old-node', type: 'local', socket: old.sock }],
    armories: [{ name: 'acme', node: null, path: TEAM, autoCommit: false }] };
  db = new Db(':memory:');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => ['node-a', 'node-b', 'old-node'].every(n => hub.get(n).conn.status === 'online'));
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  for (const n of Object.values(nodes)) n.proc?.kill('SIGTERM');
  await old?.stop(); old?.cleanup();
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

test('integration: inventory of real agents (read-only, redacted), differences, 0.9 agent unavailable', async () => {
  const before = snapshot(nodes.a.root);
  const inv = await J('/api/inventory?refresh=1');
  assert.equal(inv.nodes['old-node'].code, 'UNSUPPORTED');
  assert.match(inv.nodes['old-node'].error, /upgrade the agent to 0\.10\.0/);
  const a = inv.nodes['node-a'];
  assert.equal(a.node, 'node-a');
  assert.ok(a.skills.some((s: any) => s.scope === 'global' && s.name === 'own-skill' && s.adoptable));
  assert.ok(a.permissions.some((p: any) => p.rule === 'Bash(npm test:*)' && p.scope === 'local'));
  const all = JSON.stringify(inv);
  for (const s of ['secret-node-a-123456', 'mcp-secret-node-a', 'secret-node-b-123456']) assert.equal(all.includes(s), false, `${s} leaked`);
  assert.equal(snapshot(nodes.a.root), before, 'inventory wrote nothing on the node');
  const diff = await J('/api/inventory/diff');
  assert.deepEqual(diff.nodes.sort(), ['node-a', 'node-b']);
  const own = diff.rows.find((r: any) => r.category === 'skill' && r.name === 'own-skill');
  assert.equal(own.status, 'different', 'same skill name, different content');
  const st = (await J('/api/armory/nodes')).nodes;
  assert.equal(st.find((n: any) => n.name === 'old-node').available, false);
  assert.equal(st.find((n: any) => n.name === 'node-a').available, true);
});

test('integration: register an armory through a node agent, auto-commit on vs off, writes confined to armory paths', async () => {
  const r = await J('/api/armory/armories', { name: 'me', node: 'node-a', path: PERSONAL, autoCommit: true });
  assert.equal(r.armory.kind, 'personal');
  await assert.rejects(J('/api/armory/armories', { name: 'bad', node: 'node-a', path: join(work, 'nope') }), /404|NOT_FOUND|no directory/);
  await J('/api/armory/armories', { name: 'plain', node: null, path: PLAIN, autoCommit: false });
  const c0 = commits(PERSONAL), p0 = commits(PLAIN);
  await J('/api/armory/armories/me/file', { path: 'rules/tools/claude.md', content: 'Use subagents for broad searches.\n' });
  assert.equal(commits(PERSONAL), c0 + 1, 'auto-commit on: one commit');
  assert.match(execFileSync('git', ['-C', PERSONAL, 'log', '-1', '--format=%B'], { encoding: 'utf8' }), /Edit rules\/tools\/claude.md[\s\S]*By token through Longhall/);
  await J('/api/armory/armories/plain/file', { path: 'rules/common.md', content: 'y\n' });
  assert.equal(commits(PLAIN), p0, 'auto-commit off: no commit');
  assert.equal(readFileSync(join(PLAIN, 'rules', 'common.md'), 'utf8'), 'y\n');
  await assert.rejects(J('/api/armory/armories/me/file', { path: 'longhall/config/agent.json', content: '{}' }), /not a writable armory path/);
  await assert.rejects(J('/api/armory/armories/me/file', { path: 'settings/bad.json', content: '{"model":"x"}' }), /not a supported fragment type/);
  assert.equal(readFileSync(join(PERSONAL, 'longhall', 'config', 'agent.json'), 'utf8'), '{"private": true}\n');
  await J('/api/armory/armories/plain/remove', {});
  const hist = (await J('/api/armory/history')).rows;
  assert.ok(hist.some((h: any) => h.action === 'edit' && h.armory === 'me' && h.actor === 'token'));
});

test('integration: preview is read-only and works before enrolling; deploy refuses un-enrolled nodes', async () => {
  const before = snapshot(nodes.b.root);
  const p = await J('/api/armory/nodes/node-b/preview');
  assert.equal(p.enrolled, false);
  const cm = p.changes.find((c: any) => c.item === 'claudeMd');
  assert.equal(cm.action, 'update');
  assert.ok(cm.after.includes('No browser here.') && !cm.after.includes('This node has a browser.'));
  assert.ok(cm.diff.includes('+# Common rules'));
  assert.deepEqual(p.changes.filter((c: any) => c.kind === 'skill').map((c: any) => `${c.item}:${c.action}`), ['skill:shared-skill:create']);
  const st = p.changes.find((c: any) => c.item === 'settings');
  assert.ok(st.diff.includes('statusLine'));
  assert.equal(JSON.stringify(p).includes('secret-node-b-123456'), false, 'preview redacts env values');
  assert.ok(p.semantic && p.semantic.diff.includes('No browser here.'));
  const d = await J('/api/armory/deploy', { nodes: ['node-b'], confirm: true });
  assert.equal(d.results[0].ok, false);
  assert.match(d.results[0].error, /not enrolled/);
  await assert.rejects(J('/api/armory/deploy', { nodes: ['node-b'] }), /NEEDS_CONFIRM/);
  assert.equal(snapshot(nodes.b.root), before, 'un-enrolled node untouched');
});

test('integration: enroll, deploy, skills per node, idempotent, drift -> accept into canon and overwrite with canon', async () => {
  await assert.rejects(J('/api/armory/nodes/node-a/enroll', {}), /NEEDS_CONFIRM/);
  await J('/api/armory/nodes/node-a/enroll', { confirm: true });
  // 0.16.9: undeployed changes of the enrolled node (node-b is not enrolled: not listed)
  const pend0 = await J('/api/armory/pending');
  assert.deepEqual(pend0.nodes.map((n: any) => n.node), ['node-a']);
  assert.ok(pend0.nodes[0].count > 0 && pend0.total === pend0.nodes[0].count);
  assert.ok(pend0.nodes[0].items.some((x: any) => x.item === 'claudeMd'));
  const bBefore = snapshot(nodes.b.root);
  const d = await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  assert.ok(d.results[0].ok, d.results[0].error);
  assert.ok(d.results[0].backupDir && existsSync(d.results[0].backupDir));
  const ha = join(nodes.a.home, '.claude');
  assert.ok(readFileSync(join(ha, 'CLAUDE.md'), 'utf8').startsWith('<!-- Generated by Longhall'));
  assert.ok(readFileSync(join(ha, 'CLAUDE.md'), 'utf8').includes('Use subagents for broad searches.'), 'tool layer included');
  assert.ok(existsSync(join(ha, 'skills', 'browser-skill', 'scripts', 'open.sh')), 'node-a gets the browser skill');
  assert.ok(existsSync(join(ha, 'skills', 'own-skill', 'SKILL.md')), 'unmanaged skill untouched');
  const s = JSON.parse(readFileSync(join(ha, 'settings.json'), 'utf8'));
  assert.equal(s.env.PRIVATE_TOKEN, 'secret-node-a-123456');
  assert.equal(s.env.LONGHALL_TEST_FLAG, 'on');
  assert.deepEqual(s.permissions.deny, ['Read(./.env)']);
  assert.equal(snapshot(nodes.b.root), bBefore, 'node-b (not enrolled) untouched by a deploy to node-a');
  // idempotent
  const again = await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  assert.equal(again.results[0].applied, 0);
  // manual edit of the node layer -> drift -> accept into canon writes the node layer in the armory (through the agent)
  const cmPath = join(ha, 'CLAUDE.md');
  writeFileSync(cmPath, readFileSync(cmPath, 'utf8').replace('This node has a browser.\n', 'This node has a browser.\nIt also has a printer.\n'));
  const drift = await J('/api/armory/drift');
  const na = drift.nodes.find((n: any) => n.node === 'node-a');
  assert.deepEqual(na.drift.map((x: any) => x.item), ['claudeMd']);
  assert.ok(na.drift[0].diff.includes('+It also has a printer.'));
  const c0 = commits(PERSONAL);
  const acc = await J('/api/armory/nodes/node-a/drift/accept', { item: 'claudeMd' });
  assert.ok(acc.ok);
  assert.deepEqual(acc.written, ['me:rules/nodes/node-a.md']);
  assert.equal(readFileSync(join(PERSONAL, 'rules', 'nodes', 'node-a.md'), 'utf8'), '## node-a\nThis node has a browser.\nIt also has a printer.\n');
  assert.equal(commits(PERSONAL), c0 + 1, 'accepted change committed (auto-commit on)');
  assert.deepEqual((await J('/api/armory/drift')).nodes.find((n: any) => n.node === 'node-a').drift, []);
  // drift on a skill and a settings key -> overwrite with canon restores the armory version
  writeFileSync(join(ha, 'skills', 'shared-skill', 'SKILL.md'), 'edited on the node\n');
  const st = JSON.parse(readFileSync(join(ha, 'settings.json'), 'utf8'));
  st.env.LONGHALL_TEST_FLAG = 'off';
  writeFileSync(join(ha, 'settings.json'), JSON.stringify(st, null, 2) + '\n');
  const d2 = (await J('/api/armory/drift')).nodes.find((n: any) => n.node === 'node-a').drift;
  assert.deepEqual(d2.map((x: any) => x.item).sort(), ['settings', 'skill:shared-skill']);
  await J('/api/armory/nodes/node-a/drift/overwrite', { item: 'skill:shared-skill', confirm: true });
  assert.equal(readFileSync(join(ha, 'skills', 'shared-skill', 'SKILL.md'), 'utf8'), '---\ndescription: on every node\n---\nshared\n');
  // settings drift accepted: the fragment gets the node's value
  const acc2 = await J('/api/armory/nodes/node-a/drift/accept', { item: 'settings' });
  assert.ok(acc2.ok);
  assert.equal(JSON.parse(readFileSync(join(PERSONAL, 'settings', 'extra.json'), 'utf8')).env.LONGHALL_TEST_FLAG, 'off');
  assert.deepEqual((await J('/api/armory/drift')).nodes.find((n: any) => n.node === 'node-a').drift, []);
  // 0.16.9: nothing left to deploy; a layer edited directly in the armory (no proposal) shows up as undeployed
  const pz = await J('/api/armory/pending?refresh=1');
  assert.equal(pz.total, 0, JSON.stringify(pz.nodes));
  const layer = join(PERSONAL, 'rules', 'nodes', 'node-a.md');
  const keep = readFileSync(layer, 'utf8');
  const gitc = (msg: string) => { execFileSync('git', ['-C', PERSONAL, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', msg]); };
  writeFileSync(layer, keep + 'Edited directly in the armory.\n');
  gitc('direct edit');
  const pend1 = await J('/api/armory/pending?refresh=1');
  assert.deepEqual(pend1.nodes[0].items.map((x: any) => x.item), ['claudeMd']);
  writeFileSync(layer, keep);
  gitc('revert');
  assert.equal((await J('/api/armory/pending?refresh=1')).total, 0);
});

test('integration: removing a fragment removes only what Longhall added; adopting an unmanaged skill', async () => {
  const ha = join(nodes.a.home, '.claude');
  await J('/api/armory/armories/me/file/remove', { path: 'settings/extra.json' });
  await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  const s = JSON.parse(readFileSync(join(ha, 'settings.json'), 'utf8'));
  assert.equal(s.env.LONGHALL_TEST_FLAG, undefined);
  assert.equal(s.env.PRIVATE_TOKEN, 'secret-node-a-123456');
  assert.equal(s.permissions.deny, undefined, 'deny array created by Longhall removed again');
  assert.deepEqual(s.permissions.allow, ['Bash(ls)']);
  assert.ok(s.statusLine, 'the other fragment stays');
  // adopt the node's own skill into the armory; the next deploy tracks it without changing it
  const ad = await J('/api/armory/skills/adopt', { node: 'node-a', skill: 'own-skill', armory: 'me' });
  assert.ok(ad.ok);
  assert.equal(readFileSync(join(PERSONAL, 'skills', 'own-skill', 'SKILL.md'), 'utf8'), '---\ndescription: node-a own skill\n---\nmine\n');
  assert.deepEqual(JSON.parse(readFileSync(join(PERSONAL, 'nodes', 'node-a.json'), 'utf8')).skills, ['shared-skill', 'browser-skill', 'own-skill']);
  const p = await J('/api/armory/nodes/node-a/preview');
  assert.equal(p.changes.find((c: any) => c.item === 'skill:own-skill').action, 'none');
  await assert.rejects(J('/api/armory/skills/adopt', { node: 'node-a', skill: 'own-skill', armory: 'me' }), /EXISTS|already has/);
});

test('integration: learned approvals collected across nodes and promoted to the armory', async () => {
  const ap = await J('/api/armory/approvals?refresh=1');
  const npm = ap.approvals.find((a: any) => a.rule === 'Bash(npm test:*)');
  assert.deepEqual(npm.nodes.sort(), ['node-a', 'node-b']);
  assert.ok(npm.occurrences.every((o: any) => o.scope === 'local' && o.project.endsWith('/dev/acme')));
  const r = await J('/api/armory/approvals/promote', { rule: 'Bash(npm test:*)', kind: 'allow', armory: 'me' });
  assert.ok(r.added);
  assert.deepEqual(JSON.parse(readFileSync(join(PERSONAL, 'settings', 'learned-approvals.json'), 'utf8')).permissions.allow, ['Bash(npm test:*)']);
  const prov = JSON.parse(readFileSync(join(PERSONAL, 'policies', 'learned-approvals.json'), 'utf8')).approvals[0];
  assert.equal(prov.rule, 'Bash(npm test:*)');
  assert.deepEqual(prov.from.map((o: any) => o.node).sort(), ['node-a', 'node-b']);
  const ap2 = await J('/api/armory/approvals');
  assert.deepEqual(ap2.approvals.find((a: any) => a.rule === 'Bash(npm test:*)').promoted, [{ armory: 'me', fragment: 'learned-approvals' }]);
  // promoted rule goes to the node as a fragment on the next deploy
  await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  assert.ok(JSON.parse(readFileSync(join(nodes.a.home, '.claude', 'settings.json'), 'utf8')).permissions.allow.includes('Bash(npm test:*)'));
});

test('integration: team mapped to a directory reaches only that project; members and invitations; unmapping cleans up', async () => {
  const ha = nodes.a.home;
  const teams = (await J('/api/teams')).teams;
  assert.deepEqual(teams.map((t: any) => t.name), ['acme']);
  await assert.rejects(J('/api/teams/acme/mappings', { node: 'node-a', directories: ['~/**'] }), /directory glob/);
  await J('/api/teams/acme/mappings', { node: 'node-a', directories: [`${ha}/dev/acme/**`] });
  const userBefore = readFileSync(join(ha, '.claude', 'settings.json'), 'utf8');
  const cmBefore = readFileSync(join(ha, '.claude', 'CLAUDE.md'), 'utf8');
  const p = await J('/api/armory/nodes/node-a/preview');
  const proj = p.changes.find((c: any) => c.kind === 'project');
  assert.ok(proj.path.endsWith('dev/acme/.claude/settings.local.json'));
  assert.ok(!p.changes.some((c: any) => c.kind === 'project' && c.path.includes('webshop')));
  await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  const local = JSON.parse(readFileSync(join(ha, 'dev', 'acme', '.claude', 'settings.local.json'), 'utf8'));
  assert.equal(local.enabledPlugins['acme@longhall-acme'], true);
  assert.deepEqual(local.permissions.allow, ['Bash(npm test:*)', 'Bash(make test)']);
  assert.ok(existsSync(join(nodes.a.state, 'armory', 'marketplaces', 'acme', 'plugins', 'acme', 'rules.md')));
  assert.equal(existsSync(join(ha, 'dev', 'webshop', '.claude', 'settings.local.json')), false, 'no leak into another project');
  assert.equal(readFileSync(join(ha, '.claude', 'settings.json'), 'utf8'), userBefore, 'team never in user settings');
  assert.equal(readFileSync(join(ha, '.claude', 'CLAUDE.md'), 'utf8'), cmBefore, 'team rules never in the user CLAUDE.md');
  // members: invitation without outbound actions, then removed
  const inv = await J('/api/teams/acme/members', { name: 'Test Member', email: 'test.member@example.com', role: 'member' });
  assert.equal(inv.invitation.outbound, 'nothing');
  assert.ok(JSON.parse(readFileSync(join(TEAM, 'members.json'), 'utf8')).members.some((m: any) => m.email === 'test.member@example.com'));
  await J(`/api/teams/acme/members/${inv.member.id}/remove`, {});
  assert.deepEqual(JSON.parse(readFileSync(join(TEAM, 'members.json'), 'utf8')).members, []);
  // unmap -> the project file goes back to what it was, the marketplace dir is removed
  await J('/api/teams/acme/mappings', { node: 'node-a', directories: [] });
  await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  assert.deepEqual(JSON.parse(readFileSync(join(ha, 'dev', 'acme', '.claude', 'settings.local.json'), 'utf8')), { permissions: { allow: ['Bash(npm test:*)'] } });
  assert.equal(existsSync(join(nodes.a.state, 'armory', 'marketplaces', 'acme')), false);
});

test('integration: the library view (0.19.0) describes exactly what the deploy computes', async () => {
  const lib = await J('/api/armory/library');
  assert.equal(lib.check.ok, true, JSON.stringify(lib.check.differences));
  assert.ok(lib.check.places > 0);
  assert.ok(lib.sections.some((x: any) => x.kind === 'private' && x.skills.length > 0));
  assert.ok(lib.bindings.every((b: any) => b.machines.length > 0 && b.tools.length > 0));
});

test('integration: unenroll leaves files, service tokens cannot enroll, armory scope needed to deploy', async () => {
  const tok = db.createServiceToken('disp', ['read', 'sessions', 'orders']);
  const call = async (path: string, body?: any) => { const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return r.status; };
  assert.equal(await call('/api/inventory?node=node-a'), 200, 'read scope: inventory');
  assert.equal(await call('/api/armory/deploy', { nodes: ['node-a'], confirm: true }), 403);
  assert.equal(await call('/api/armory/nodes/node-b/enroll', { confirm: true }), 403);
  const armTok = db.createServiceToken('arm', ['read', 'armory']);
  const r = await fetch(base + '/api/armory/nodes/node-b/enroll', { method: 'POST', headers: { authorization: `Bearer ${armTok}`, 'content-type': 'application/json' }, body: JSON.stringify({ confirm: true }) });
  assert.equal(r.status, 403, 'enrolling is the user\'s decision (admin only)');
  const cm = readFileSync(join(nodes.a.home, '.claude', 'CLAUDE.md'), 'utf8');
  await J('/api/armory/nodes/node-a/unenroll', {});
  assert.equal(readFileSync(join(nodes.a.home, '.claude', 'CLAUDE.md'), 'utf8'), cm);
  const d = await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  assert.equal(d.results[0].ok, false);
  const audit = db.auditList(200).filter(x => x.method === 'armory.fs.write');
  assert.ok(audit.length > 0 && audit.every(x => !String(x.params).includes('Use subagents')), 'audit log keeps sizes, never file contents');
});

test('integration: Codex target - separate enrollment, AGENTS.md from the codex layers, opted-in skill, drift accepted into the codex layer', async () => {
  const hb = nodes.b.home;
  mkdirSync(join(hb, '.codex', 'skills', '.system', 'imagegen'), { recursive: true });
  writeFileSync(join(hb, '.codex', 'skills', '.system', 'imagegen', 'SKILL.md'), '---\ndescription: built-in\n---\n');
  writeFileSync(join(hb, '.codex', 'AGENTS.md'), '# old codex notes\n');
  await J('/api/armory/armories/me/file', { path: 'rules/tools/codex.md', content: '# Codex\nKeep Codex files under ~/.codex.\n' });
  await J('/api/armory/armories/me/file', { path: 'rules/nodes/node-b/claude.md', content: 'Claude Code on node-b only.\n' });
  await J('/api/armory/armories/me/file', { path: 'nodes/node-b.json', content: JSON.stringify({ skills: ['shared-skill'], codex: { skills: ['shared-skill'] } }) + '\n' });
  const nodesView = (await J('/api/armory/nodes')).nodes;
  assert.equal(nodesView.find((n: any) => n.name === 'node-b').tools.codex.available, true);
  const pv = await J('/api/armory/nodes/node-b/preview');
  const cm = pv.changes.find((c: any) => c.item === 'codexMd');
  assert.equal(cm.tool, 'codex');
  assert.ok(pv.codexMd.content.includes('Keep Codex files') && !pv.codexMd.content.includes('Claude Code on node-b'), 'no Claude-only layer in AGENTS.md');
  assert.ok(pv.semanticCodex && pv.semanticCodex.diff.includes('+Keep Codex files'));
  // a deploy without the Codex enrollment never writes ~/.codex
  const before = snapshot(join(hb, '.codex'));
  await assert.rejects(J('/api/armory/nodes/node-b/enroll', { tool: 'codex' }), /NEEDS_CONFIRM/);
  await J('/api/armory/nodes/node-b/enroll', { tool: 'codex', confirm: true });
  const d = await J('/api/armory/deploy', { nodes: ['node-b'], confirm: true });
  assert.ok(d.results[0].ok, d.results[0].error);
  assert.notEqual(snapshot(join(hb, '.codex')), before);
  const ag = readFileSync(join(hb, '.codex', 'AGENTS.md'), 'utf8');
  assert.ok(ag.startsWith('<!-- Generated by Longhall') && ag.includes('for Codex.') && ag.includes('Keep Codex files'));
  assert.ok(existsSync(join(hb, '.codex', 'skills', 'shared-skill', 'SKILL.md')));
  assert.ok(existsSync(join(hb, '.codex', 'skills', '.system', 'imagegen', 'SKILL.md')), 'built-in skills untouched');
  // drift on AGENTS.md -> accept into canon writes rules/tools/codex.md
  writeFileSync(join(hb, '.codex', 'AGENTS.md'), ag.replace('Keep Codex files under ~/.codex.\n', 'Keep Codex files under ~/.codex.\nPrefer small diffs.\n'));
  const dr = (await J('/api/armory/drift')).nodes.find((n: any) => n.node === 'node-b');
  assert.ok(dr.drift.some((x: any) => x.item === 'codexMd' && x.diff.includes('+Prefer small diffs.')));
  const acc = await J('/api/armory/nodes/node-b/drift/accept', { item: 'codexMd' });
  assert.ok(acc.ok, acc.reason);
  assert.deepEqual(acc.written, ['me:rules/tools/codex.md']);
  assert.equal(readFileSync(join(PERSONAL, 'rules', 'tools', 'codex.md'), 'utf8'), '# Codex\nKeep Codex files under ~/.codex.\nPrefer small diffs.\n');
  // the inventory shows the Codex home read-only
  const inv = (await J('/api/inventory?node=node-b&refresh=1')).nodes['node-b'];
  assert.ok(inv.codex.skills.some((s: any) => s.name === 'shared-skill' && s.managed));
  assert.ok(inv.codex.skills.some((s: any) => s.name === 'imagegen' && s.builtin));
  // unenrolling the Codex target leaves the files
  const ag2 = readFileSync(join(hb, '.codex', 'AGENTS.md'), 'utf8');
  await J('/api/armory/nodes/node-b/unenroll', { tool: 'codex' });
  assert.equal(readFileSync(join(hb, '.codex', 'AGENTS.md'), 'utf8'), ag2);
  assert.equal((await J('/api/armory/nodes')).nodes.find((n: any) => n.name === 'node-b').tools.codex.enrolled, false);
});

test('integration: one canon (0.12.0) - Antigravity target, inline blocks, shared skills, MCP adopt / deploy / take over / drift, migration, old agents 501', async () => {
  const ha = nodes.a.home, hb = nodes.b.home;
  const SECRET_A = 'mcp-secret-node-a', SECRET_B = 'mcp-secret-node-b';
  // overview: tool metadata for the panel, Antigravity needs a 0.12 agent
  const ov = await J('/api/armory');
  assert.deepEqual(ov.tools.map((t: any) => t.id), ['claude', 'codex', 'antigravity']);
  const nv = ov.nodes;
  assert.equal(nv.find((n: any) => n.name === 'node-a').tools.antigravity.available, true);
  assert.equal(nv.find((n: any) => n.name === 'old-node').tools.antigravity.available, false);
  await assert.rejects(J('/api/armory/nodes/old-node/enroll', { tool: 'antigravity', confirm: true }), /501|UNSUPPORTED/);
  // the canon: Claude-only paragraph inline, a Claude-only skill excluded by its metadata
  await J('/api/armory/armories/me/file', { path: 'rules/common.md', content: '# Common rules\nAlways answer in English.\n\n<!-- longhall:only claude -->\n## Claude only\nDelegate to subagents.\n<!-- longhall:end -->\n' });
  await J('/api/armory/armories/me/file', { path: 'skills/browser-skill/longhall.json', content: JSON.stringify({ tools: { only: ['claude'] } }) + '\n' });
  await assert.rejects(J('/api/armory/armories/me/file', { path: 'skills/browser-skill/longhall.json', content: JSON.stringify({ tools: { only: ['cursor'] } }) }), /BAD_META/);
  await assert.rejects(J('/api/armory/armories/me/file', { path: 'mcp/leaky.json', content: JSON.stringify({ command: 'npx', env: { API_TOKEN: 'sk-test-00000000000000000000fake' } }) }), /BAD_MCP/);
  // adopt tracker from Claude on node-a: dry run first (names only), then for real (value into the node's store)
  await assert.rejects(J('/api/armory/mcp/adopt', { node: 'old-node', tool: 'claude', name: 'tracker', armory: 'me' }), /501|UNSUPPORTED/);
  const dry = await J('/api/armory/mcp/adopt', { node: 'node-a', tool: 'claude', name: 'tracker', armory: 'me' });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.canon, { command: 'npx', args: ['tracker'], env: { TRACKER_KEY: '${secret:TRACKER_TRACKER_KEY}' } });
  assert.deepEqual(dry.secrets.map((x: any) => `${x.name}:${x.status}`), ['TRACKER_TRACKER_KEY:new']);
  assert.equal(JSON.stringify(dry).includes(SECRET_A), false);
  assert.equal(existsSync(join(ha, '.config', 'longhall', 'secrets.env')), false, 'a dry run writes nothing');
  const ad = await J('/api/armory/mcp/adopt', { node: 'node-a', tool: 'claude', name: 'tracker', armory: 'me', confirm: true });
  assert.ok(ad.ok && ad.paths.includes('mcp/tracker.json') && ad.paths.includes('nodes/node-a.json'));
  assert.equal(readFileSync(join(PERSONAL, 'mcp', 'tracker.json'), 'utf8').includes(SECRET_A), false);
  const store = join(ha, '.config', 'longhall', 'secrets.env');
  assert.equal(statSync(store).mode & 0o777, 0o600);
  assert.ok(readFileSync(store, 'utf8').includes(`TRACKER_TRACKER_KEY=${SECRET_A}`));
  assert.deepEqual(JSON.parse(readFileSync(join(PERSONAL, 'nodes', 'node-a.json'), 'utf8')).mcp, ['tracker']);
  // enroll Codex and Antigravity on node-a, deploy: every tool gets rules, skills and the server
  mkdirSync(join(ha, '.gemini', 'config'), { recursive: true });
  mkdirSync(join(ha, '.codex'), { recursive: true });
  writeFileSync(join(ha, '.codex', 'config.toml'), '# mine\nmodel = "gpt-test"\n\n[mcp_servers.node_repl]\ncommand = "/x/node_repl"\n');
  await J('/api/armory/nodes/node-a/enroll', { confirm: true });
  await J('/api/armory/nodes/node-a/enroll', { tool: 'codex', confirm: true });
  await J('/api/armory/nodes/node-a/enroll', { tool: 'antigravity', confirm: true });
  const pv = await J('/api/armory/nodes/node-a/preview');
  assert.equal(JSON.stringify(pv).includes(SECRET_A), false, 'previews never contain secret values');
  assert.deepEqual(pv.enrolledTools, { claude: true, codex: true, antigravity: true });
  assert.ok(pv.toolFiles.antigravity.content.includes('Always answer in English.') && !pv.toolFiles.antigravity.content.includes('Delegate'));
  assert.ok(pv.semanticTools.antigravity && pv.semanticTools.antigravity.diff.includes('+Always answer in English.'));
  assert.equal(pv.changes.find((c: any) => c.item === 'mcp:claude:tracker').action, 'none', 'the adopted server is the one already configured');
  const dep = await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  assert.ok(dep.results[0].ok, dep.results[0].error);
  const gem = readFileSync(join(ha, '.gemini', 'GEMINI.md'), 'utf8');
  assert.ok(gem.includes('for Antigravity.') && gem.includes('Always answer in English.') && !gem.includes('Delegate') && !gem.includes('longhall:'));
  assert.ok(readFileSync(join(ha, '.claude', 'CLAUDE.md'), 'utf8').includes('Delegate to subagents.'));
  assert.ok(existsSync(join(ha, '.gemini', 'config', 'skills', 'shared-skill', 'SKILL.md')) && !existsSync(join(ha, '.gemini', 'config', 'skills', 'browser-skill')));
  assert.ok(existsSync(join(ha, '.codex', 'skills', 'shared-skill', 'SKILL.md')) && !existsSync(join(ha, '.codex', 'skills', 'browser-skill')));
  const toml = readFileSync(join(ha, '.codex', 'config.toml'), 'utf8');
  assert.ok(toml.startsWith('# mine\nmodel = "gpt-test"\n\n[mcp_servers.node_repl]\ncommand = "/x/node_repl"\n'), 'config.toml kept as it was');
  assert.ok(toml.includes(`[mcp_servers.tracker.env]\nTRACKER_KEY = "${SECRET_A}"`));
  assert.equal(JSON.parse(readFileSync(join(ha, '.gemini', 'config', 'mcp_config.json'), 'utf8')).mcpServers.tracker.env.TRACKER_KEY, SECRET_A);
  // MCP overview: canon, per node and tool, adoptable servers (node_repl only in Codex)
  const mo = await J('/api/armory/mcp?refresh=1');
  assert.ok(mo.canon.some((c: any) => c.name === 'tracker' && c.nodes.includes('node-a')));
  const na = mo.nodes.find((n: any) => n.node === 'node-a');
  assert.ok(na.adoptable.some((x: any) => x.name === 'node_repl' && x.tools.join() === 'codex'));
  assert.ok(na.tools.codex.servers.some((x: any) => x.name === 'tracker' && x.managed && x.inCanon));
  assert.equal(mo.nodes.find((n: any) => n.node === 'old-node').available, false);
  assert.equal(JSON.stringify(mo).includes(SECRET_A) || JSON.stringify(mo).includes(SECRET_B), false);
  // node-b selects tracker: missing secret -> skipped; with its own value in the store -> conflict -> take over
  await J('/api/armory/armories/me/file', { path: 'nodes/node-b.json', content: JSON.stringify({ skills: ['shared-skill'], mcp: ['tracker'] }) + '\n' });
  const pb = await J('/api/armory/nodes/node-b/preview');
  assert.match(pb.changes.find((c: any) => c.item === 'mcp:claude:tracker').notes.join(' '), /secret:TRACKER_TRACKER_KEY/);
  mkdirSync(join(hb, '.config', 'longhall'), { recursive: true });
  writeFileSync(join(hb, '.config', 'longhall', 'secrets.env'), 'TRACKER_TRACKER_KEY=another-value-123\n', { mode: 0o600 });
  const pb2 = await J('/api/armory/nodes/node-b/preview');
  const conf = pb2.changes.find((c: any) => c.item === 'mcp:claude:tracker');
  assert.equal(conf.action, 'skip');
  assert.ok(conf.mcp.takeOver && conf.diff && !JSON.stringify(conf).includes(SECRET_B) && !JSON.stringify(conf).includes('another-value-123'));
  await assert.rejects(J('/api/armory/mcp/takeover', { node: 'node-b', tool: 'claude', name: 'tracker' }), /NEEDS_CONFIRM/);
  await J('/api/armory/nodes/node-b/enroll', { confirm: true });
  const tk = await J('/api/armory/mcp/takeover', { node: 'node-b', tool: 'claude', name: 'tracker', confirm: true });
  assert.ok(tk.ok, tk.error);
  assert.equal(JSON.parse(readFileSync(join(hb, '.claude.json'), 'utf8')).mcpServers.tracker.env.TRACKER_KEY, 'another-value-123');
  // drift in Codex on node-a -> accept into canon: the change goes back into mcp/tracker.json, secrets stay placeholders
  writeFileSync(join(ha, '.codex', 'config.toml'), readFileSync(join(ha, '.codex', 'config.toml'), 'utf8').replace('args = ["tracker"]', 'args = ["tracker", "--fast"]'));
  const dr = (await J('/api/armory/drift')).nodes.find((n: any) => n.node === 'node-a');
  assert.ok(dr.drift.some((x: any) => x.item === 'mcp:codex:tracker' && x.state === 'modified'));
  const acc = await J('/api/armory/nodes/node-a/drift/accept', { item: 'mcp:codex:tracker' });
  assert.ok(acc.ok, acc.reason);
  const canon = JSON.parse(readFileSync(join(PERSONAL, 'mcp', 'tracker.json'), 'utf8'));
  assert.deepEqual(canon.args, ['tracker', '--fast']);
  assert.equal(canon.env.TRACKER_KEY, '${secret:TRACKER_TRACKER_KEY}');
  // migration of the 0.11 codex.skills key
  await J('/api/armory/armories/me/file', { path: 'nodes/node-b.json', content: JSON.stringify({ skills: ['shared-skill'], mcp: ['tracker'], codex: { skills: [], layers: false } }) + '\n' });
  const mg = await J('/api/armory/armories/me/migrate', {});
  assert.equal(mg.dryRun, true);
  assert.ok(mg.edits[0].notes.some((x: string) => /codex.skills/.test(x)));
  await J('/api/armory/armories/me/migrate', { confirm: true });
  assert.deepEqual(JSON.parse(readFileSync(join(PERSONAL, 'nodes', 'node-b.json'), 'utf8')), { skills: ['shared-skill'], mcp: ['tracker'], tools: { codex: { layers: false } } });
  // nothing secret in the audit log or the armory history
  const audit = JSON.stringify(db.auditList(1000));
  const hist = JSON.stringify((await J('/api/armory/history?limit=500')).rows);
  for (const v of [SECRET_A, SECRET_B, 'another-value-123']) { assert.equal(audit.includes(v), false, `audit has ${v}`); assert.equal(hist.includes(v), false, `history has ${v}`); }
  await J('/api/armory/nodes/node-a/unenroll', { tool: 'antigravity' });
  await J('/api/armory/nodes/node-a/unenroll', { tool: 'codex' });
});

test('proposals (0.16.0): a session proposes, nothing is written until the user accepts; conflicts need force; tokens never decide', async () => {
  const tok = db.createServiceToken('disp-prop', ['read', 'sessions', 'orders', 'propose']);
  const S = async (path: string, body?: any) => { const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json().catch(() => null) as any }; };
  const rulePath = join(PERSONAL, 'rules', 'common.md');
  const before = readFileSync(rulePath, 'utf8');
  // the session token cannot write the armory directly
  assert.equal((await S('/api/armory/armories/me/file', { path: 'rules/common.md', content: 'x\n' })).status, 403);
  // propose: a rule change plus a new skill (two files)
  const skill = '---\nname: proposed-skill\ndescription: test\n---\nDo the thing.\n';
  const r = await S('/api/armory/proposals', { armory: 'me', title: 'Rule and skill', reason: 'User requested this change', source: 'test-session (laptop)', files: [{ path: 'rules/common.md', content: before + '\n## Proposed\nNew rule.\n' }, { path: 'skills/proposed-skill/SKILL.md', content: skill }] });
  assert.equal(r.status, 200, JSON.stringify(r.j));
  const id = r.j.id;
  assert.deepEqual(r.j.files.map((f: any) => f.action), ['change', 'add']);
  assert.equal(readFileSync(rulePath, 'utf8'), before, 'nothing written on propose');
  assert.equal(existsSync(join(PERSONAL, 'skills', 'proposed-skill')), false);
  // validation: bad path, invalid JSON, no change
  assert.equal((await S('/api/armory/proposals', { armory: 'me', title: 't', files: [{ path: 'longhall/x.json', content: '{}' }] })).status, 400);
  assert.equal((await S('/api/armory/proposals', { armory: 'me', title: 't', files: [{ path: 'settings/x.json', content: '{' }] })).status, 400);
  assert.equal((await S('/api/armory/proposals', { armory: 'me', title: 't', files: [{ path: 'rules/common.md', content: before }] })).j.error.code, 'NO_CHANGE');
  // 0.16.29: roles of a personal armory - only ROLE.md, longhall.json and skills/, settings never above the dispatcher
  assert.equal((await S('/api/armory/proposals', { armory: 'me', title: 't', files: [{ path: 'roles/loose/longhall.json', content: JSON.stringify({ permissionMode: 'dontAsk' }) }] })).j.error.code, 'BAD_ROLE');
  assert.equal((await S('/api/armory/proposals', { armory: 'me', title: 't', files: [{ path: 'roles/loose/longhall.json', content: JSON.stringify({ permissions: { allow: ['Bash(*)'] } }) }] })).j.error.code, 'BAD_ROLE');
  assert.equal((await S('/api/armory/proposals', { armory: 'me', title: 't', files: [{ path: 'roles/loose/hooks/hooks.json', content: '{}' }] })).j.error.code, 'BAD_ROLE');
  const rp = await S('/api/armory/proposals', { armory: 'me', title: 'Role support', source: 'test-session', files: [{ path: 'roles/support/ROLE.md', content: 'Support\n' }, { path: 'roles/support/longhall.json', content: JSON.stringify({ extends: 'assistant', permissionMode: 'auto', permissions: { allow: ['Bash(python3 tools/hd_api.py get:*)'] } }) }, { path: 'roles/support/skills/helpdesk/SKILL.md', content: '---\nname: helpdesk\ndescription: x\n---\nx\n' }] });
  assert.equal(rp.status, 200, JSON.stringify(rp.j));
  // the token reads, never decides
  const list = await S('/api/armory/proposals?status=open');
  assert.ok(list.j.proposals.some((p: any) => p.id === id && p.status === 'open'));
  assert.equal((await S(`/api/armory/proposals/${id}/accept`, {})).status, 403);
  assert.equal((await S(`/api/armory/proposals/${id}/reject`, {})).status, 403);
  // detail: a diff per file, no conflict yet
  const d = await J(`/api/armory/proposals/${id}`);
  assert.equal(d.files.length, 2);
  assert.ok(d.files[0].diff.includes('+New rule.'));
  assert.equal(d.files.some((f: any) => f.conflict), false);
  // the file changes meanwhile -> conflict, accept refused without force
  await J('/api/armory/armories/me/file', { path: 'rules/common.md', content: before + '\nEdited meanwhile.\n' });
  assert.equal((await J(`/api/armory/proposals/${id}`)).files[0].conflict, true);
  await assert.rejects(J(`/api/armory/proposals/${id}/accept`, {}), (e: any) => e.status === 409 && e.code === 'CONFLICT');
  // accept with force writes both files and records it
  const acc = await J(`/api/armory/proposals/${id}/accept`, { force: true, note: 'ok' });
  assert.deepEqual(acc.overwritten, ['rules/common.md']);
  assert.ok(readFileSync(rulePath, 'utf8').includes('New rule.'));
  assert.equal(readFileSync(join(PERSONAL, 'skills', 'proposed-skill', 'SKILL.md'), 'utf8'), skill);
  assert.equal((await J(`/api/armory/proposals/${id}`)).status, 'accepted');
  await assert.rejects(J(`/api/armory/proposals/${id}/accept`, {}), (e: any) => e.status === 409);
  assert.ok(db.armoryHistory(20).some(h => h.action === 'proposal.accept' && h.data?.id === id));
  // reject: nothing written, note kept
  const r2 = await S('/api/armory/proposals', { armory: 'me', title: 'Remove the skill', files: [{ path: 'skills/proposed-skill/SKILL.md', remove: true }] });
  assert.equal(r2.j.files[0].action, 'remove');
  await J(`/api/armory/proposals/${r2.j.id}/reject`, { note: 'keep it' });
  assert.ok(existsSync(join(PERSONAL, 'skills', 'proposed-skill', 'SKILL.md')));
  const rej = await J(`/api/armory/proposals/${r2.j.id}`);
  assert.equal(rej.status, 'rejected'); assert.equal(rej.note, 'keep it');
  // clean up the armory for later tests
  await J('/api/armory/armories/me/file', { path: 'rules/common.md', content: before });
  await J('/api/armory/armories/me/file/remove', { path: 'skills/proposed-skill/SKILL.md' });
});

test('0.27.2 proposals of the same file: a conflict names the accepted proposal it would undo; supersede; supersedes on propose', async () => {
  const tok = db.createServiceToken('disp-prop2', ['read', 'propose']);
  const tok2 = db.createServiceToken('disp-prop3', ['read', 'propose']);
  const S = async (path: string, body?: any, t = tok) => { const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, j: await r.json().catch(() => null) as any }; };
  const rulePath = join(PERSONAL, 'rules', 'common.md');
  const before = readFileSync(rulePath, 'utf8');
  // the case of 8.12.2026: #A, then its corrected version #B of the same file; #B is accepted first
  const a = (await S('/api/armory/proposals', { armory: 'me', title: 'v1', files: [{ path: 'rules/common.md', content: before + '\nv1\n' }] })).j.id;
  const b = (await S('/api/armory/proposals', { armory: 'me', title: 'v2', files: [{ path: 'rules/common.md', content: before + '\nv2\n' }] })).j.id;
  const da = await J(`/api/armory/proposals/${a}`);
  assert.deepEqual(da.newer.map((n: any) => [n.id, n.status, n.paths]), [[b, 'open', ['rules/common.md']]]);
  assert.deepEqual((await J(`/api/armory/proposals/${b}`)).newer, []);
  await J(`/api/armory/proposals/${b}/accept`, {});
  const da2 = await J(`/api/armory/proposals/${a}`);
  assert.equal(da2.files[0].conflict, true);
  assert.equal(da2.files[0].changedBy.id, b);
  assert.equal(da2.newer[0].status, 'accepted');
  await assert.rejects(J(`/api/armory/proposals/${a}/accept`, {}), (e: any) => e.status === 409 && e.code === 'CONFLICT' && new RegExp(`changed by proposal #${b}, accepted after #${a} was made - accepting #${a} would undo it`).test(e.message));
  const raw: any = await (await fetch(base + `/api/armory/proposals/${a}/accept`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: '{}' })).json();
  assert.equal(raw.error.data.changedBy[0].id, b);
  // supersede: the token cannot, an older or partial "by" is refused, then closed without writing
  assert.equal((await S(`/api/armory/proposals/${a}/supersede`, { by: b })).status, 403);
  await assert.rejects(J(`/api/armory/proposals/${b}/supersede`, { by: a }), (e: any) => e.status === 409);
  const c = (await S('/api/armory/proposals', { armory: 'me', title: 'two files', files: [{ path: 'rules/common.md', content: before + '\nv3\n' }, { path: 'skills/two-files/SKILL.md', content: '---\nname: two-files\ndescription: t\n---\nx\n' }] })).j.id;
  const d = (await S('/api/armory/proposals', { armory: 'me', title: 'one file', files: [{ path: 'rules/common.md', content: before + '\nv4\n' }] })).j.id;
  await assert.rejects(J(`/api/armory/proposals/${c}/supersede`, { by: d }), (e: any) => e.code === 'PARTIAL');
  await J(`/api/armory/proposals/${a}/supersede`, { by: b });
  const sa = await J(`/api/armory/proposals/${a}`);
  assert.equal(sa.status, 'superseded'); assert.equal(sa.note, `replaced by #${b}`); assert.deepEqual(sa.newer, []);
  assert.ok(readFileSync(rulePath, 'utf8').includes('v2'), 'superseding writes nothing');
  assert.ok(db.armoryHistory(20).some(h => h.action === 'proposal.supersede' && h.data?.id === a && h.data?.by === b));
  // forcing an older proposal over a newer accepted one is recorded as undoing it
  const x1 = (await S('/api/armory/proposals', { armory: 'me', title: 'x1', files: [{ path: 'rules/common.md', content: before + '\nx1\n' }] })).j.id;
  await J(`/api/armory/proposals/${d}/accept`, {});
  const acc = await J(`/api/armory/proposals/${x1}/accept`, { force: true });
  assert.deepEqual(acc.overwritten, ['rules/common.md']);
  assert.ok(db.armoryHistory(20).some(h => h.action === 'proposal.accept' && h.data?.id === x1 && h.data?.undid?.[0] === d));
  // propose with supersedes: only the proposer's own open proposals of the same armory
  const e1 = (await S('/api/armory/proposals', { armory: 'me', title: 'e1', files: [{ path: 'rules/common.md', content: before + '\ne1\n' }] })).j.id;
  const other = (await S('/api/armory/proposals', { armory: 'me', title: 'other', files: [{ path: 'rules/common.md', content: before + '\nother\n' }] }, tok2)).j.id;
  assert.equal((await S('/api/armory/proposals', { armory: 'me', title: 'x', supersedes: [other], files: [{ path: 'rules/common.md', content: before + '\nx\n' }] })).status, 400);
  assert.equal((await S('/api/armory/proposals', { armory: 'me', title: 'x', supersedes: [a], files: [{ path: 'rules/common.md', content: before + '\nx\n' }] })).j.error.code, 'STATE');
  const e2 = await S('/api/armory/proposals', { armory: 'me', title: 'e2', supersedes: [e1], files: [{ path: 'rules/common.md', content: before + '\ne2\n' }] });
  assert.equal(e2.status, 200, JSON.stringify(e2.j));
  assert.deepEqual(e2.j.superseded, [e1]);
  const se = await J(`/api/armory/proposals/${e1}`);
  assert.equal(se.status, 'superseded'); assert.equal(se.note, `replaced by #${e2.j.id}`);
  // clean up
  for (const x of [c, other, e2.j.id]) await J(`/api/armory/proposals/${x}/reject`, {});
  await J('/api/armory/armories/me/file', { path: 'rules/common.md', content: before });
});

test('machines: attach a running local agent by socket (panel machine), refuse uninstall, remove', async () => {
  await assert.rejects(J('/api/machines/attach', { name: 'x1', socket: join(work, 'nope.sock') }), /no socket/);
  await assert.rejects(J('/api/machines/attach', { name: 'node-a', socket: nodes.a.sock }), /already exists/);
  const r = await J('/api/machines/attach', { name: 'attached-old', socket: old.sock });
  assert.ok(r.ok);
  await until(() => hub.get('attached-old').conn.status === 'online');
  const m = (await J('/api/machines')).machines.find((x: any) => x.name === 'attached-old');
  assert.equal(m.removable, true);
  await assert.rejects(J('/api/machines/attached-old/remove', { uninstall: true }), /nothing Longhall installed/);
  await J('/api/machines/attached-old/remove', {});
  assert.equal(hub.machines.has('attached-old'), false);
});

test('integration: an unmanaged skill on a node is read and removed through the hub (0.16.31 allowlist fix)', async () => {
  const dir = join(nodes.a.home, '.claude', 'skills', 'stray-skill');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: stray-skill\ndescription: put there by hand\n---\nbody\n');
  const seen = await J(`/api/armory/nodes/node-a/skill?path=${encodeURIComponent(dir)}`);
  assert.ok(String(seen.skillMd).includes('put there by hand'));
  await assert.rejects(J('/api/armory/skills/remove', { node: 'node-a', tool: 'claude', skill: 'stray-skill' }), /confirm/);
  const r = await J('/api/armory/skills/remove', { node: 'node-a', tool: 'claude', skill: 'stray-skill', confirm: true });
  assert.ok(r.backup);
  assert.equal(existsSync(dir), false);
});
