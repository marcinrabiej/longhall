import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync, spawn } from 'node:child_process';

const script = resolve('install.sh');
for (const managed of [true, false]) test(`installer stages files without service changes (${managed ? 'app marker' : 'explicit --no-restart'})`, async () => {
  const home = mkdtempSync(join(tmpdir(), 'longhall-install-stage-'));
  const src = join(home, 'incoming'), bin = join(home, 'bin');
  const config = join(home, '.config/longhall'), state = join(home, '.local/state/longhall');
  for (const dir of [src, bin, config, state]) mkdirSync(dir, { recursive: true });
  for (const file of ['agent.mjs', 'hook.mjs', 'statusline.mjs', 'collect.mjs']) writeFileSync(join(src, file), '// synthetic bundle\n');
  for (const file of ['hooks.json', 'hooks-test.json', 'hooks-test-short.json']) writeFileSync(join(src, file), '{}');
  writeFileSync(join(bin, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 });
  writeFileSync(join(bin, 'launchctl'), `#!/bin/sh\necho called >> '${join(home, 'service-called')}'\nexit 1\n`, { mode: 0o755 });
  if (managed) writeFileSync(join(config, 'mac-app.managed'), '{}');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(join(state, 'app-agent.pid'), String(child.pid));
  try {
    const env = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, LONGHALL_CONFIG_DIR: config };
    const r = spawnSync('/bin/bash', [script, 'local', '--from', src, ...(managed ? [] : ['--no-restart'])], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT restarted/);
    assert.equal(readFileSync(join(home, '.local/share/longhall/agent.mjs'), 'utf8'), '// synthetic bundle\n');
    assert.ok(existsSync(join(state, 'agent-update.pending')));
    assert.equal(existsSync(join(home, 'service-called')), false);
    assert.equal(existsSync(join(home, 'Library/LaunchAgents')), false);
    assert.doesNotThrow(() => process.kill(child.pid!, 0), 'the PID from the app file must not be signalled');
    if (managed) {
      const uninstall = spawnSync('/bin/bash', [script, 'uninstall'], { env, encoding: 'utf8', timeout: 5000 });
      assert.equal(uninstall.status, 2);
      assert.ok(existsSync(join(home, '.local/share/longhall/agent.mjs')));
    }
  } finally { child.kill(); await new Promise<void>(r => child.once('exit', () => r())); rmSync(home, { recursive: true, force: true }); }
});
