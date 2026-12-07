import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineBadge, progress, joinCommand, validTarget, shouldRedirect, readyCount, STEPS, MOVE_HUB_COMMAND, moveHubWhere } from '../src/onboarding.ts';

test('engine badge: plain words per state, the account when known', () => {
  assert.deepEqual(engineBadge({ state: 'ready', account: 'ann@example.com' }), { text: 'Ready · ann@example.com', tone: 'ok' });
  assert.deepEqual(engineBadge({ state: 'ready', account: null }), { text: 'Ready', tone: 'ok' });
  assert.equal(engineBadge({ state: 'sign-in', account: null }).text, 'Sign in needed');
  assert.equal(engineBadge({ state: 'missing', account: null }).text, 'Not installed');
  assert.equal(engineBadge({ state: 'disabled', account: null }).text, 'Turned off');
  assert.equal(engineBadge({ state: 'unknown', account: null }).text, 'Could not check');
  assert.equal(engineBadge({ state: 'weird' as any, account: null }).text, 'Could not check', 'an unknown state from a newer hub');
});

test('progress: done steps out of five', () => {
  assert.equal(STEPS.length, 5);
  assert.deepEqual(progress(null), { done: 0, total: 5, text: '0 of 5 done' });
  assert.equal(progress({ engines: true, folders: false, phone: true, machines: false, session: false }).text, '2 of 5 done');
  assert.equal(progress({ engines: true, folders: true, phone: true, machines: true, session: true }).done, 5);
});

test('join command: the typed user@host replaces the hub default everywhere', () => {
  const hub = { user: 'user', host: 'host.local' };
  const cmd = "curl -fsSL http://host.local:8740/install.sh | sh -s -- join user@host.local --port 8740";
  assert.equal(joinCommand(cmd, hub, 'user@host.local'), cmd);
  assert.equal(joinCommand(cmd, hub, ' dev@10.0.0.5 '), "curl -fsSL http://host.local:8740/install.sh | sh -s -- join dev@10.0.0.5 --port 8740");
  assert.equal(joinCommand('a user@host.local b user@host.local', hub, 'x@y'), 'a x@y b x@y');
  // no literal default: the first user@host word
  assert.equal(joinCommand("longhall join 'old@host.lan' --yes", hub, 'x@y.lan'), "longhall join 'x@y.lan' --yes");
  // invalid input: unchanged
  assert.equal(joinCommand(cmd, hub, 'dev@host; rm -rf ~'), cmd);
  assert.equal(joinCommand(cmd, hub, ''), cmd);
  assert.equal(joinCommand(cmd, hub, 'nohost'), cmd);
});

test('valid target: user@address without spaces or shell characters', () => {
  for (const v of ['a@b', 'dev.user@host-1.example.com', 'me@10.0.0.5', 'me@[fe80::1]']) assert.equal(validTarget(v), true, v);
  for (const v of ['', 'host', '@host', 'user@', 'a b@c', 'a@b c', 'a@b;c', 'a@$(x)', 'a@b|c']) assert.equal(validTarget(v), false, v);
});

test('redirect: only from home, only while pending, only once', () => {
  assert.equal(shouldRedirect('home', { pending: true }, false), true);
  assert.equal(shouldRedirect('home', { pending: true }, true), false);
  assert.equal(shouldRedirect('home', { pending: false }, false), false);
  assert.equal(shouldRedirect('home', null, false), false, 'older hub (404)');
  assert.equal(shouldRedirect('session', { pending: true }, false), false);
  assert.equal(shouldRedirect('welcome', { pending: true }, false), false);
});

test('ready count across machines', () => {
  const v = (...st: string[]) => ({ machine: 'm', platform: 'darwin', checkedAt: '', engines: st.map(s => ({ state: s })) as any });
  assert.equal(readyCount([v('ready', 'missing', 'sign-in'), null, v('ready', 'ready')]), 3);
  assert.equal(readyCount([v('missing')]), 0);
});

test('moving the hub: the command and where to run it, also without a known hub machine', () => {
  assert.equal(MOVE_HUB_COMMAND, 'longhall hub move user@server');
  assert.equal(moveHubWhere('studio'), 'Run this in a terminal on studio, where the hub runs now:');
  assert.equal(moveHubWhere(null), 'Run this in a terminal on the computer where the hub runs now:');
});
