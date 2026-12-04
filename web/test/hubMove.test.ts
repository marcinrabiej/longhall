import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeCommand, checkView, moveOutcome, rehomeCommand, validMoveTarget } from '../src/hubMove.ts';

const pl = (o: any = {}) => ({ version: '0.26.0', machine: 'laptop', host: 'laptop.local', user: 'dev', platform: 'darwin', movable: true, reason: null, prefix: '/p', service: 'auto', importedFrom: null, log: [], started: null, ...o });

test('0.26.0 hub move: each answer of the check has its own view', () => {
  assert.deepEqual(checkView({ ok: true, plan: { target: 'dev@server.example', blockers: [{ kind: 'armory', name: 'a', text: 't' }] } }, 'dev@server.example'), { kind: 'plan', plan: { target: 'dev@server.example', blockers: [{ kind: 'armory', name: 'a', text: 't' }] }, blockers: 1 });
  assert.deepEqual(checkView({ ok: false, need: 'host-key', fingerprints: ['SHA256:abc'] }, 'dev@server.example'), { kind: 'host-key', fingerprints: ['SHA256:abc'], host: 'server.example' });
  const k = checkView({ ok: false, need: 'key-login', publicKey: 'ssh-ed25519 AAAAC3 longhall-laptop' }, 'dev@server.example');
  assert.equal(k.kind, 'key-login');
  assert.equal((k as any).user, 'dev');
  assert.match((k as any).command, />> ~\/\.ssh\/authorized_keys/);
  assert.deepEqual(checkView({ ok: false, error: 'Server already has Longhall' }, 'dev@server.example'), { kind: 'error', text: 'Server already has Longhall' });
  assert.equal(checkView(null, 'a@b').kind, 'error');
});

test('0.26.0 hub move: commands and targets', () => {
  assert.equal(authorizeCommand("ssh-ed25519 AAA x'y"), "mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo 'ssh-ed25519 AAA xy' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys");
  assert.equal(rehomeCommand('dev@server.example'), '"$HOME/.local/share/longhall-managed/bin/longhall" rehome dev@server.example');
  assert.equal(rehomeCommand('dev@server.example', 2222), '"$HOME/.local/share/longhall-managed/bin/longhall" rehome dev@server.example --ssh-port 2222');
  assert.equal(validMoveTarget('dev@server.example'), true);
  assert.equal(validMoveTarget('-oProxyCommand=x@y'), false);
  assert.equal(validMoveTarget('dev@'), false);
});

test('0.26.0 hub move: after the page reconnects it tells a moved hub from the old one back', () => {
  const before = pl();
  assert.equal(moveOutcome(before, pl({ host: 'server', machine: 'server', importedFrom: { name: 'laptop', version: '0.26.0', at: 'x' } })), 'moved');
  assert.equal(moveOutcome(before, pl()), 'back');
  assert.equal(moveOutcome(before, null), 'unknown');
});
