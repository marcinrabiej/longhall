// Armory automatic deploy of skill and role changes (0.23.11): the setting (kv armory.autoDeploy, admin only), the
// tick (ArmoryService.autoDeployTick, called directly here; the timer is tested once at the end), eligibility (skills
// and roles only: rules, MCP, settings and guards wait for Deploy), the stability rule (a signature deployed only when
// it is the one seen at the previous tick), a failed signature not retried until it changes, a drifted skill never
// overwritten. One REAL agent (agent/dist/agent.mjs) on a throwaway HOME. Needs `npm run build` in agent/ first.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, ChildProcess } from 'node:child_process';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { AUTO_DEPLOY_ACTOR, autoEligible } from '../src/armory/armorysvc.mjs';

const here = dirname(fileURLToPath(import.meta.url));                  // server/build/server/test
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const collectorDir = join(repo, 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 8000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
const TOKEN = 'autodeploy-test-token';

const work = mkdtempSync(join(tmpdir(), 'longhall-autodeploy-'));
const ARMORY = join(work, 'armory');
const root = join(work, 'node-a');
const home = join(root, 'home');
const state = join(root, 'state');
const sock = join(state, 'agent.sock');
let proc: ChildProcess | null = null;
let db: Db, hub: Hub, srv: LonghallServer, base: string;
const events: any[] = [];
/** armory.apply calls seen by the hub (params without the desired state), and an optional failure */
const applies: any[] = [];
let failApply: string | null = null;

function put(rel: string, content: string) { mkdirSync(dirname(join(ARMORY, rel)), { recursive: true }); writeFileSync(join(ARMORY, rel), content); srv?.armory.touchAll(); }
const skill = (desc: string, body: string) => `---\ndescription: ${desc}\n---\n${body}\n`;
const nodeSkill = (n: string) => readFileSync(join(home, '.claude', 'skills', n, 'SKILL.md'), 'utf8');
const nodeRole = (n: string) => readFileSync(join(state, 'armory', 'roles', n, 'ROLE.md'), 'utf8');
const nodeRules = () => readFileSync(join(home, '.claude', 'CLAUDE.md'), 'utf8');

async function req(path: string, body?: any, token = TOKEN): Promise<{ status: number; j: any }> {
  const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null) };
}
async function J(path: string, body?: any): Promise<any> {
  const r = await req(path, body);
  if (r.status >= 400) throw new Error(`${r.status} ${r.j?.error?.code}: ${r.j?.error?.message}`);
  return r.j;
}
const tick = () => srv.armory.autoDeployTick();

before(async () => {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(state, { recursive: true });
  writeFileSync(join(home, '.claude', 'CLAUDE.md'), '# node-a rules\n');
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }, null, 2) + '\n');
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: {}, projects: {} }));
  writeFileSync(join(root, 'agent.json'), JSON.stringify({ name: 'node-a', directories: [], claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(root, 'no-tmux') }));
  const env = { ...process.env, HOME: home, LONGHALL_STATE_DIR: state, LONGHALL_CONFIG: join(root, 'agent.json'), LONGHALL_SOCK: sock, LONGHALL_HOME: join(root, 'share') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'LONGHALL_PREFIX', 'LONGHALL_CONFIG_DIR', 'LONGHALL_SECRETS_FILE']) delete (env as any)[k];
  proc = spawn(process.execPath, [AGENT, 'serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr!.on('data', () => {});
  await until(() => existsSync(sock));
  put('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['node-a'] }));
  put('rules/common.md', '# Common rules\nRun the tests first.\n');
  put('skills/deploy-check/SKILL.md', skill('checks a deploy', 'v1'));
  put('skills/lint-check/SKILL.md', skill('runs the linter', 'v1'));
  put('roles/reviewer/ROLE.md', 'Reviewer v1\n');
  put('settings/extra.json', JSON.stringify({ env: { ACME_FLAG: 'on' } }, null, 2) + '\n');
  put('policies/guards/no-rm.json', JSON.stringify({ event: 'PreToolUse', matcher: 'Bash', script: 'no-rm.mjs' }));
  put('policies/guards/no-rm.mjs', 'process.exit(0)\n');
  const web = mkdtempSync(join(tmpdir(), 'longhall-web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'node-a', type: 'local', socket: sock }],
    armories: [{ name: 'me', node: null, path: ARMORY, autoCommit: false }] };
  db = new Db(':memory:');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.on('event', (ev: any) => { if (ev.type === 'armory' || ev.type === 'settings') events.push(ev); });
  const call = hub.call.bind(hub);
  (hub as any).call = async (ctx: any, machine: string, method: string, params: any) => {
    if (method === 'armory.apply') {
      const { desired, ...rest } = params || {};
      applies.push({ machine, actor: ctx?.actor, ...rest });
      if (failApply) throw new Error(failApply);
    }
    return call(ctx, machine, method, params);
  };
  hub.start();
  await until(() => hub.get('node-a').conn.status === 'online');
  await J('/api/armory/nodes/node-a/enroll', { confirm: true });
  // everything deployed once by hand: the tests start from a machine that has what the armory builds
  const d = await J('/api/armory/deploy', { nodes: ['node-a'], confirm: true });
  assert.ok(d.results[0].ok, d.results[0].error);
  assert.equal(nodeSkill('deploy-check').includes('v1'), true);
  assert.equal(nodeRole('reviewer'), 'Reviewer v1\n');
  applies.length = 0;
});

after(async () => {
  srv?.armory.stopAutoDeploy();
  hub?.stop(); srv?.close(); db?.close();
  proc?.kill('SIGTERM');
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

test('eligibility: skills of every tool, roles and library skills in projects; never rules, MCP, settings, guards, marketplaces, team project settings or skip', () => {
  const ok = (item: string, kind: string | null, action = 'update') => autoEligible({ item, kind, action });
  assert.equal(ok('skill:deploy-check', 'skill'), true);
  assert.equal(ok('codex-skill:deploy-check', 'codexSkill', 'create'), true);
  assert.equal(ok('antigravity-skill:deploy-check', 'antigravitySkill', 'delete'), true);
  assert.equal(ok('dir:roles/reviewer', 'dir'), true);
  assert.equal(ok('project:acme-app|.claude/skills/deploy-check|claude', 'library-project'), true);
  for (const [item, kind] of [['claudeMd', 'claudeMd'], ['mcp:tracker', 'mcp'], ['settings', 'settings'], ['dir:guards/me', 'dir'], ['dir:marketplaces/acme', 'dir'], ['project:/home/x/dev/acme-app', 'project']]) assert.equal(ok(item, kind), false, item);
  assert.equal(ok('skill:deploy-check', 'skill', 'skip'), false);
  assert.equal(ok('skill:deploy-check', 'skill', 'none'), false);
  assert.equal(ok('project:acme-app|.claude/skills/deploy-check|claude', 'library-project', 'unmanage'), false);
});

test('setting off (the default): a changed skill is not deployed', async () => {
  const v = await J('/api/armory/auto-deploy');
  assert.equal(v.enabled, false);
  assert.equal(v.intervalSec, 120);
  assert.deepEqual(v.last, []);
  put('skills/deploy-check/SKILL.md', skill('checks a deploy', 'v2'));
  for (let i = 0; i < 3; i++) assert.deepEqual((await tick()).deployed, []);
  assert.equal(applies.length, 0);
  assert.ok(nodeSkill('deploy-check').includes('v1'));
  // 0.23.13: with the switch off nothing in the pending list is marked as taken by the automatic deploy
  const pend = await J('/api/armory/pending?refresh=1');
  assert.deepEqual(pend.autoDeploy, { enabled: false, intervalSec: 120 });
  assert.equal(pend.autoTotal, 0);
  assert.equal(pend.nodes[0].auto, 0);
  assert.ok(pend.nodes[0].items.some((x: any) => x.item === 'skill:deploy-check') && pend.nodes[0].items.every((x: any) => !x.auto));
});

test('the setting: a service token gets 403, the admin token switches it, audited, settings event', async () => {
  const svc = db.createServiceToken('disp', ['read', 'armory']);
  assert.equal((await req('/api/armory/auto-deploy', undefined, svc)).status, 200, 'any reader sees it');
  assert.equal((await req('/api/armory/auto-deploy', { enabled: true }, svc)).status, 403);
  assert.equal((await J('/api/armory/auto-deploy')).enabled, false);
  assert.equal((await req('/api/armory/auto-deploy', { enabled: 'yes' })).status, 400);
  events.length = 0;
  const r = await J('/api/armory/auto-deploy', { enabled: true });
  assert.equal(r.enabled, true);
  assert.equal(r.changedBy, 'token');
  assert.ok(r.changedAt);
  const a = db.auditList(200).find(x => x.method === 'settings.armory.autoDeploy');
  assert.ok(a, 'audit row');
  assert.deepEqual(JSON.parse(String(a!.params)), { was: false, now: true });
  assert.ok(events.some(e => e.type === 'settings' && e.key === 'armory.autoDeploy'));
});

test('first tick records, second deploys exactly the skill and role items; rules, MCP, settings and guards wait', async () => {
  put('roles/reviewer/ROLE.md', 'Reviewer v2\n');
  put('rules/common.md', '# Common rules\nRun the tests first.\nThen lint.\n');
  put('settings/extra.json', JSON.stringify({ env: { ACME_FLAG: 'off' } }, null, 2) + '\n');
  put('policies/guards/no-rm.mjs', 'process.exit(0) // v2\n');
  put('mcp/tracker.json', JSON.stringify({ command: 'npx', args: ['tracker'] }, null, 2) + '\n');
  put('nodes/node-a.json', JSON.stringify({ mcp: ['tracker'] }) + '\n');
  const pend = await J('/api/armory/pending?refresh=1');
  const items = pend.nodes[0].items.map((x: any) => x.item);
  for (const i of ['skill:deploy-check', 'dir:roles/reviewer', 'claudeMd', 'settings', 'dir:guards/me']) assert.ok(items.includes(i), `${i} pending (${items.join(', ')})`);
  assert.ok(items.some((i: string) => i.startsWith('mcp:')), `an MCP server pending (${items.join(', ')})`);
  // 0.23.13: the pending list says which of them need no click
  assert.deepEqual(pend.nodes[0].items.filter((x: any) => x.auto).map((x: any) => x.item).sort(), ['dir:roles/reviewer', 'skill:deploy-check']);
  assert.equal(pend.nodes[0].auto, 2);
  assert.equal(pend.autoTotal, 2);
  assert.equal(pend.total, items.length, 'the total still counts every change');
  assert.deepEqual(pend.autoDeploy, { enabled: true, intervalSec: 120 });
  events.length = 0;
  assert.deepEqual((await tick()).deployed, [], 'first tick: recorded only');
  assert.equal(applies.length, 0);
  const t2 = await tick();
  assert.equal(t2.deployed.length, 1);
  assert.equal(applies.length, 1);
  const ap = applies[0];
  assert.equal(ap.actor, AUTO_DEPLOY_ACTOR);
  assert.deepEqual([...ap.only].sort(), ['dir:roles/reviewer', 'skill:deploy-check']);
  assert.equal(ap.overwriteDrift, false);
  assert.equal(ap.takeOver, false);
  assert.ok(nodeSkill('deploy-check').includes('v2'));
  assert.equal(nodeRole('reviewer'), 'Reviewer v2\n');
  assert.equal(nodeRules().includes('Then lint.'), false, 'rules wait for Deploy');
  assert.equal(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).env.ACME_FLAG, 'on', 'settings wait for Deploy');
  const v = await J('/api/armory/auto-deploy');
  assert.equal(v.last.length, 1);
  assert.deepEqual({ ...v.last[0], at: undefined }, { at: undefined, node: 'node-a', items: ['dir:roles/reviewer', 'skill:deploy-check'], ok: true });
  assert.ok(events.some(e => e.type === 'armory' && e.reason === 'auto-deploy' && e.node === 'node-a'));
  const h = db.armoryHistory(20).find((x: any) => x.action === 'deploy' && x.actor === AUTO_DEPLOY_ACTOR) as any;
  assert.ok(h, 'the normal deploy history row, by auto:armory');
  assert.equal((typeof h.data === 'string' ? JSON.parse(h.data) : h.data).auto, true);
  // what is left is not eligible: nothing more is deployed
  for (let i = 0; i < 2; i++) assert.deepEqual((await tick()).deployed, []);
  assert.equal(applies.length, 1);
  const left = (await J('/api/armory/pending?refresh=1')).nodes[0].items.map((x: any) => x.item);
  assert.ok(left.includes('claudeMd') && left.includes('settings') && !left.includes('skill:deploy-check'));
});

test('a change between ticks postpones the deploy until one interval without changes', async () => {
  applies.length = 0;
  put('skills/lint-check/SKILL.md', skill('runs the linter', 'v2'));
  assert.deepEqual((await tick()).deployed, []);
  put('skills/lint-check/SKILL.md', skill('runs the linter', 'v3'));
  assert.deepEqual((await tick()).deployed, [], 'changed since the last tick: waits');
  assert.equal(applies.length, 0);
  assert.ok(nodeSkill('lint-check').includes('v1'));
  const t = await tick();
  assert.equal(t.deployed.length, 1);
  assert.deepEqual(applies[0].only, ['skill:lint-check']);
  assert.ok(nodeSkill('lint-check').includes('v3'));
});

test('a failed automatic deploy is not retried until the content changes', async () => {
  applies.length = 0;
  put('skills/lint-check/SKILL.md', skill('runs the linter', 'v4'));
  failApply = 'disk full (test)';
  try {
    await tick();
    const t = await tick();
    assert.equal(t.deployed.length, 1);
    assert.equal(t.deployed[0].ok, false);
    assert.match(t.deployed[0].error || '', /disk full/);
    const v = await J('/api/armory/auto-deploy');
    assert.equal(v.last[0].ok, false);
    assert.match(v.last[0].error, /disk full/);
    assert.equal(applies.length, 1);
    for (let i = 0; i < 3; i++) assert.deepEqual((await tick()).deployed, []);
    assert.equal(applies.length, 1, 'the same signature is not tried again');
    // 0.23.13: a change the automatic deploy tried and could not write is shown as waiting for a click again
    const stuck = (await J('/api/armory/pending?refresh=1')).nodes[0];
    assert.ok(stuck.items.some((x: any) => x.item === 'skill:lint-check'));
    assert.equal(stuck.auto, 0);
    assert.ok(stuck.items.every((x: any) => !x.auto));
  } finally { failApply = null; }
  assert.ok(nodeSkill('lint-check').includes('v3'));
  put('skills/lint-check/SKILL.md', skill('runs the linter', 'v5'));
  assert.deepEqual((await tick()).deployed, []);
  assert.equal((await J('/api/armory/pending?refresh=1')).nodes[0].items.find((x: any) => x.item === 'skill:lint-check')?.auto, true, 'a new version is on the way again');
  const t = await tick();
  assert.equal(t.deployed.length, 1);
  assert.equal(t.deployed[0].ok, true);
  assert.ok(nodeSkill('lint-check').includes('v5'));
});

test('a skill changed on the machine (drift) is never deployed automatically; the others are', async () => {
  applies.length = 0;
  const local = skill('checks a deploy', 'edited on node-a');
  writeFileSync(join(home, '.claude', 'skills', 'deploy-check', 'SKILL.md'), local);
  put('skills/deploy-check/SKILL.md', skill('checks a deploy', 'v3'));
  put('skills/lint-check/SKILL.md', skill('runs the linter', 'v6'));
  await tick();
  const t = await tick();
  assert.equal(t.deployed.length, 1);
  assert.deepEqual(applies[0].only, ['skill:lint-check'], 'the drifted skill is not in the list');
  assert.equal(applies[0].overwriteDrift, false);
  assert.equal(nodeSkill('deploy-check'), local, 'the change on the machine stays');
  assert.ok(nodeSkill('lint-check').includes('v6'));
  // only the drifted skill is left: nothing to deploy automatically, ever
  for (let i = 0; i < 2; i++) assert.deepEqual((await tick()).deployed, []);
  assert.equal(applies.length, 1);
  assert.ok(applies.every(a => a.overwriteDrift === false && a.takeOver === false));
});

test('switched off: a stable change is not deployed; the timer deploys once switched on', async () => {
  applies.length = 0;
  await J('/api/armory/auto-deploy', { enabled: false });
  put('roles/reviewer/ROLE.md', 'Reviewer v3\n');
  for (let i = 0; i < 2; i++) assert.deepEqual((await tick()).deployed, []);
  assert.equal(applies.length, 0);
  await J('/api/armory/auto-deploy', { enabled: true });
  srv.armory.startAutoDeploy(100);
  try { await until(() => existsSync(join(state, 'armory', 'roles', 'reviewer', 'ROLE.md')) && nodeRole('reviewer') === 'Reviewer v3\n', 15000); }
  finally { srv.armory.stopAutoDeploy(); }
  assert.deepEqual(applies.map(a => a.only), [['dir:roles/reviewer']]);
});
