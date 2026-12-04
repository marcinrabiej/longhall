// Manual, opt-in live launchd QA. Never use the default agent, tmux server,
// tool homes, MCP registrations or enrollment. No logout/reboot of the machine.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { paths, readJson, json, write, quote, run, retry, api } from '../core.mjs';
import { start, stop, serviceFile } from '../services.mjs';
import { hubOperation } from '../pairing.mjs';

assert.equal(process.platform, 'darwin', 'This harness requires macOS');
assert.equal(process.argv[2], '--disposable', 'usage: node mac-launchd.mjs --disposable ABSOLUTE_EMPTY_PREFIX');
const p = paths(process.argv[3]);
assert.ok(!existsSync(p.root), 'Use a new, dedicated prefix');
const source = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const existingAgents = () => run('launchctl', ['list']).split('\n').filter(s => /longhall/i.test(s) && !s.includes(p.id)).sort();
const baseline = existingAgents();
const listener = createServer();
await new Promise(r => listener.listen(0, '127.0.0.1', r));
const port = listener.address().port;
await new Promise(r => listener.close(r));
const cli = join(p.bin, 'longhall');
let manifest;
let cleaned = false;
try {
  run('bash', [join(source, 'install.sh'), 'hub', '--yes', '--name', 'test-launchd', '--prefix', p.root, '--port', String(port), '--service', 'none'], { cwd: source, timeout: 600_000 });
  console.log('PASS: isolated installation staged without starting a daemon');
  // An explicit, empty tmux server prevents probe cleanup from reaching real sessions.
  const tmux = run('/bin/sh', ['-c', 'command -v tmux']);
  const wrapper = join(p.root, 'test-tmux');
  write(wrapper, `#!/bin/sh\nexec ${quote(tmux)} -L ${quote(p.id + '-qa')} "$@"\n`, 0o755);
  const toolHome = join(p.root, 'empty-tools'); mkdirSync(toolHome, { recursive: true });
  json(join(p.config, 'agent.json'), {
    name: 'test-launchd', directories: [], tmuxPath: wrapper, claudePath: '/usr/bin/false',
    codex: { enabled: false, home: join(toolHome, 'codex') },
    antigravity: { enabled: false, home: join(toolHome, 'agy') }, limits: { agyPath: '/usr/bin/false' },
  });
  manifest = readJson(p.manifest);
  manifest.service = 'auto'; json(p.manifest, manifest);
  for (const role of ['agent', 'hub']) {
    // Use the real service renderer/manager, with empty Claude data for this test.
    start(p, role, ['/usr/bin/env', `CLAUDE_CONFIG_DIR=${join(toolHome, 'claude')}`, process.execPath,
      join(p.share, 'installer/wizard.mjs'), '--prefix', p.root, 'run', role], 'auto');
    run('plutil', ['-lint', serviceFile(p, role)]);
  }
  await retry(() => api(p, 'GET', '/api/machines'), 'Test hub startup');
  run(cli, ['finish']);
  run(cli, ['doctor']);
  assert.deepEqual(existingAgents(), baseline, 'Existing Longhall service PIDs/status must stay unchanged');
  console.log('PASS: real launchd bootstrap, agent RPC, hub registration, doctor; existing services unchanged');

  // Exercise the shipped server CLI and shared host code exchange, not a stub.
  const pairRequest = { name: 'test-paired', installId: '11111111-1111-1111-1111-111111111111', localPort: port, mcp: true };
  const pair = await hubOperation(p, manifest, 'provision', pairRequest);
  const db = new DatabaseSync(join(p.state, 'server.db'), { readOnly: true });
  try {
    assert.equal(db.prepare("select count(*) as n from pairing_codes where purpose='host'").get().n, 0);
    assert.equal(db.prepare("select count(*) as n from audit where method='host.pairing.exchange'").get().n, 1);
  } finally { db.close(); }
  const res = await fetch(`http://127.0.0.1:${port}/api/machines`, { headers: { authorization: `Bearer ${pair.token}` } });
  assert.equal(res.status, 200);
  await hubOperation(p, manifest, 'remove', pairRequest);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/machines`, { headers: { authorization: `Bearer ${pair.token}` } })).status, 401);
  console.log('PASS: installed host grant consumed once, audited, authorized read, revoked to HTTP 401');

  for (const role of ['agent', 'hub']) {
    const target = `gui/${process.getuid()}/${p.id}.${role}`;
    const before = run('launchctl', ['print', target]).match(/\bpid = (\d+)/)?.[1];
    assert.ok(before);
    run('launchctl', ['kickstart', '-k', target]);
    await retry(async () => {
      const after = run('launchctl', ['print', target]).match(/\bpid = (\d+)/)?.[1];
      assert.ok(after && after !== before);
    }, `Restart ${role}`);
  }
  await retry(() => api(p, 'GET', '/api/machines'), 'Hub restart');
  await retry(async () => run(cli, ['doctor']), 'Doctor after restart');
  assert.deepEqual(existingAgents(), baseline);
  console.log('PASS: launchd restarts both test services with new PIDs; doctor passes afterwards');
  run(cli, ['uninstall', '--purge']);
  cleaned = true;
  assert.ok(!existsSync(p.root));
  for (const role of ['hub', 'agent']) {
    assert.ok(!existsSync(serviceFile(p, role)));
    assert.throws(() => run('launchctl', ['print', `gui/${process.getuid()}/${p.id}.${role}`]));
  }
  assert.deepEqual(existingAgents(), baseline);
  console.log('PASS: uninstall booted out test services and removed their plists/prefix; original services unchanged');
} finally {
  if (!cleaned && manifest) {
    for (const role of ['hub', 'agent']) stop(p, role, 'auto', true);
    rmSync(p.root, { recursive: true, force: true });
  }
}
