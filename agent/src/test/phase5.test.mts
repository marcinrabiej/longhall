// Isolated install prefix (LONGHALL_PREFIX), log tails, latest limit readings, the --prefix guard in install.sh,
// agent.json compatibility (a leftover externalRoutines key, removed in 0.15.4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { stateDir, configPath, configDir, installDir, sockPath } from '../paths.mjs';
import { tailFile } from '../server.mjs';
import { EXTERNAL_ROUTINES_IGNORED } from '../config.mjs';
import { hooksSettings } from '../hooksjson.mjs';

const here = dirname(fileURLToPath(import.meta.url));

test('LONGHALL_PREFIX: files, config, state and socket in a separate dir; single variables take precedence', () => {
  const keep = { ...process.env };
  try {
    for (const k of ['LONGHALL_STATE_DIR', 'LONGHALL_SOCK', 'LONGHALL_CONFIG', 'LONGHALL_CONFIG_DIR', 'LONGHALL_HOME']) delete process.env[k];
    process.env.LONGHALL_PREFIX = '/x/pre';
    assert.equal(stateDir(), '/x/pre/state');
    assert.equal(sockPath(), '/x/pre/state/agent.sock');
    assert.equal(configPath(), '/x/pre/config/agent.json');
    assert.equal(installDir(), '/x/pre/share');
    process.env.LONGHALL_PREFIX = '~/.longhall-test-p';
    assert.equal(installDir(), join(homedir(), '.longhall-test-p', 'share'));
    process.env.LONGHALL_SOCK = '/s.sock';
    assert.equal(sockPath(), '/s.sock');
    delete process.env.LONGHALL_PREFIX; delete process.env.LONGHALL_SOCK;
    assert.equal(stateDir(), join(homedir(), '.local', 'state', 'longhall'));
    assert.equal(configPath(), join(homedir(), '.config', 'longhall', 'agent.json'));
    process.env.LONGHALL_CONFIG_DIR = '/etc/yv';
    assert.equal(configDir(), '/etc/yv');
    assert.equal(configPath(), '/etc/yv/agent.json');
  } finally { process.env = keep; }
});

test('hooks.json with an env prefix (LONGHALL_PREFIX for the hooks of an isolated install)', () => {
  const h = hooksSettings('/p/share', { node: '/usr/bin/node', env: 'LONGHALL_PREFIX=/p ' });
  assert.equal(h.hooks.Stop[0].hooks[0].command, 'LONGHALL_PREFIX=/p /usr/bin/node /p/share/hook.mjs Stop');
  assert.equal(h.statusLine.command, 'LONGHALL_PREFIX=/p /usr/bin/node /p/share/hook.mjs Statusline');
  assert.equal(hooksSettings('/h', { node: 'node' }).hooks.Stop[0].hooks[0].command, 'node /h/hook.mjs Stop');
});

test('tailFile: last bytes from a full line', () => {
  const d = mkdtempSync(join(tmpdir(), 'longhall-tail-'));
  const p = join(d, 'l.log');
  writeFileSync(p, Array.from({ length: 100 }, (_, i) => `[2026-11-02 10:${String(i % 60).padStart(2, '0')}:00] line ${i}`).join('\n') + '\n');
  const t = tailFile(p, 200)!;
  assert.equal(t.truncated, true);
  assert.match(t.tail, /^\[2026/);
  assert.match(t.tail, /line 99\n$/);
  assert.equal(tailFile(join(d, 'missing.log'), 10), null);
});

// Synthetic reset schedule: 9 Nov 2024 10:00 UTC; readings are invented.
test('limits.latest: latest readings from rate-limits.jsonl, broken lines skipped', async () => {
  const d = mkdtempSync(join(tmpdir(), 'longhall-lim-'));
  const st = join(d, 'state'); mkdirSync(st);
  writeFileSync(join(st, 'rate-limits.jsonl'), ['{"ts":"2024-11-04T09:00:00Z","seven_day_pct":7,"seven_day_resets_at":1731146400}', 'broken', '{"ts":"2024-11-04T10:00:00Z","seven_day_pct":8,"seven_day_resets_at":1731146400}'].join('\n') + '\n');
  const keep = process.env.LONGHALL_STATE_DIR;
  process.env.LONGHALL_STATE_DIR = st;
  try {
    const { Agent } = await import('../server.mjs');
    const a = new Agent({ name: 't', directories: [], claudePath: 'claude', tmuxPath: 'tmux', nodePath: process.execPath, permissionWaitSec: 5, hooksSettings: '/x', rolesDir: '/x', roleMode: 'append' });
    const lim = await a.dispatch(null, 'limits.latest', {});
    assert.deepEqual(lim.readings.map((x: any) => x.seven_day_pct), [7, 8]);
  } finally { if (keep === undefined) delete process.env.LONGHALL_STATE_DIR; else process.env.LONGHALL_STATE_DIR = keep; }
});

test('agent.json: a leftover externalRoutines key (removed in 0.15.4) is accepted and ignored with one warning', async () => {
  const d = mkdtempSync(join(tmpdir(), 'longhall-cfg-'));
  const cfg = join(d, 'agent.json');
  writeFileSync(cfg, JSON.stringify({ name: 'laptop', directories: ['/srv/acme'], externalRoutines: { crontab: true, tailBytes: 262144, plugins: [{ path: '~/.config/longhall/plugins/acme.mjs', options: { root: '~/dev/acme' } }] } }));
  const keep = process.env.LONGHALL_CONFIG;
  process.env.LONGHALL_CONFIG = cfg;
  try {
    const { loadConfig } = await import('../config.mjs');
    const c = loadConfig();
    assert.equal(c.name, 'laptop');
    assert.deepEqual(c.directories, ['/srv/acme']);
    assert.equal('externalRoutines' in c, false);
    assert.deepEqual(c.warnings, [EXTERNAL_ROUTINES_IGNORED]);
    assert.equal(EXTERNAL_ROUTINES_IGNORED, 'externalRoutines is no longer supported and is ignored (removed in 0.15.4)');
    // without the key: no warning
    writeFileSync(cfg, JSON.stringify({ name: 'laptop' }));
    assert.deepEqual(loadConfig().warnings, []);
    // the agent no longer answers the removed ext.* methods (unknown method)
    const { Agent } = await import('../server.mjs');
    const a = new Agent({ name: c.name, directories: [], claudePath: 'claude', tmuxPath: 'tmux', nodePath: process.execPath, permissionWaitSec: 5, hooksSettings: '/x', rolesDir: '/x', roleMode: 'append' });
    a.log = () => {};
    for (const m of ['ext.routines', 'ext.log']) await assert.rejects(a.dispatch(null, m, {}), (e: any) => e.code === -32601, m);
  } finally { if (keep === undefined) delete process.env.LONGHALL_CONFIG; else process.env.LONGHALL_CONFIG = keep; }
});

test('install.sh: --prefix only as a separate dir inside $HOME (guard against overwriting the default install)', () => {
  const sh = join(here, '..', '..', 'install.sh');
  for (const bad of [homedir(), join(homedir(), '.local', 'share', 'longhall'), '/tmp/longhall-x', 'relative']) {
    const r = spawnSync('bash', [sh, 'local', '--prefix', bad], { encoding: 'utf8' });
    assert.equal(r.status, 2, `${bad}: ${r.stderr}`);
  }
  const u = spawnSync('bash', [sh, 'uninstall', '--prefix', join(homedir(), '.config')], { encoding: 'utf8' });
  assert.equal(u.status, 2);
});

test('install.sh: launchd label from LONGHALL_LAUNCHD_LABEL or install.env, default dev.longhall.agent (print-label, no side effects)', () => {
  const sh = join(here, '..', '..', 'install.sh');
  const cfg = mkdtempSync(join(tmpdir(), 'longhall-inst-'));
  const env: Record<string, string | undefined> = { ...process.env, LONGHALL_CONFIG_DIR: cfg };
  delete env.LONGHALL_LAUNCHD_LABEL;
  const label = (args: string[], e: Record<string, string | undefined> = env) => spawnSync('bash', [sh, 'print-label', ...args], { encoding: 'utf8', env: e }).stdout.trim();
  assert.equal(label([]), 'dev.longhall.agent');
  assert.equal(label(['--prefix', join(homedir(), '.longhall-x'), '--agent-name', 'x 1']), 'dev.longhall.agent.x-1');
  writeFileSync(join(cfg, 'install.env'), 'LONGHALL_LAUNCHD_LABEL=com.example.longhall-agent\n');
  assert.equal(label([]), 'com.example.longhall-agent');
  assert.equal(label(['--prefix', join(homedir(), '.longhall-x'), '--agent-name', 'x']), 'com.example.longhall-agent.x');
  assert.equal(label([], { ...env, LONGHALL_LAUNCHD_LABEL: 'org.test.agent' }), 'org.test.agent', 'the environment wins over install.env');
});

test('0.16.9: permissionWaitSec - 24 h by default, the old default 540 read as the new one, another value kept (capped)', async () => {
  const d = mkdtempSync(join(tmpdir(), 'longhall-cfg-'));
  const cfg = join(d, 'agent.json');
  const keep = process.env.LONGHALL_CONFIG;
  process.env.LONGHALL_CONFIG = cfg;
  try {
    const { loadConfig } = await import('../config.mjs');
    const wait = (v: any) => { writeFileSync(cfg, JSON.stringify(v === undefined ? { name: 'x' } : { name: 'x', permissionWaitSec: v })); return loadConfig().permissionWaitSec; };
    assert.equal(wait(undefined), 86_400);
    assert.equal(wait(540), 86_400);
    assert.equal(wait(1800), 1800);
    assert.equal(wait(10_000_000), 86_460, 'capped below the hook timeout');
  } finally { if (keep === undefined) delete process.env.LONGHALL_CONFIG; else process.env.LONGHALL_CONFIG = keep; }
});
