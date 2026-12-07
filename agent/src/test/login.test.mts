import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnvFile, hubRoute, localLink } from '../login.mjs';

test('parseEnvFile: quotes, $HOME, comments', () => {
  const e = parseEnvFile('# c\nLONGHALL_REMOTE=marcin@1.2.3.4\nLONGHALL_KEY=$HOME/.ssh/k\nLONGHALL_SERVER_SSH_OPTS="-i ~/.ssh/k"\nnoise\n');
  assert.equal(e.LONGHALL_REMOTE, 'marcin@1.2.3.4');
  assert.equal(e.LONGHALL_KEY, `${homedir()}/.ssh/k`);
  assert.equal(e.LONGHALL_SERVER_SSH_OPTS, `-i ${homedir()}/.ssh/k`);
});

test('hubRoute: local server first, then tunnel.env, then deploy.env, else null', () => {
  const root = mkdtempSync(join(tmpdir(), 'lh-login-'));
  const cfg = join(root, 'cfg'), share = join(root, 'share'); mkdirSync(cfg); mkdirSync(share);
  assert.equal(hubRoute(cfg, share), null);
  writeFileSync(join(cfg, 'deploy.env'), 'LONGHALL_SERVER_TARGET=u@h\nLONGHALL_SERVER_SSH_OPTS="-i /k -p 22"\n');
  assert.deepEqual(hubRoute(cfg, share), { kind: 'ssh', target: 'u@h', sshOpts: ['-i', '/k', '-p', '22'], port: 8740 });
  writeFileSync(join(cfg, 'tunnel.env'), 'LONGHALL_REMOTE=m@r\nLONGHALL_KEY=/key\nLONGHALL_LOCAL_PORT=9001\n');
  assert.deepEqual(hubRoute(cfg, share), { kind: 'ssh', target: 'm@r', sshOpts: ['-i', '/key'], port: 9001 });
  mkdirSync(join(share, 'server')); writeFileSync(join(share, 'server', 'server.mjs'), '');
  assert.equal(hubRoute(cfg, share)?.kind, 'local');
});

test('localLink: the hub link on this machine\'s panel port', () => {
  assert.equal(localLink('https://hub.example:8740/login?code=abc\n', 9001), 'http://localhost:9001/login?code=abc');
});
