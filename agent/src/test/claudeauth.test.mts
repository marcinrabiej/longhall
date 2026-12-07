// 0.17.1: `claude auth status --json` as the hub sees it (claude.auth) - logged in with an end date, logged out,
// an answer without JSON, and the cache of the probe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuthStatus, ClaudeAuthProbe } from '../claudeauth.mjs';

const NOW = new Date('2026-11-15T22:00:00Z');

test('logged in: end of the login, account and plan', () => {
  const out = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', loginExpiresAt: '2026-12-14T21:18:34.979Z', email: 'me@example.test', subscriptionType: 'max' }, null, 2);
  const s = parseAuthStatus(out, '', 0, NOW);
  assert.equal(s.loggedIn, true);
  assert.equal(s.expiresAt, '2026-12-14T21:18:34.979Z');
  assert.equal(s.email, 'me@example.test');
  assert.equal(s.method, 'claude.ai');
  assert.equal(s.subscription, 'max');
  assert.equal(s.error, null);
  assert.equal(s.checkedAt, NOW.toISOString());
});

test('logged out: loggedIn false (exit 1) keeps what the CLI said', () => {
  const s = parseAuthStatus('{"loggedIn": false, "authMethod": "none"}', 'Login reached its time limit · Please run /login\n', 1, NOW);
  assert.equal(s.loggedIn, false);
  assert.equal(s.expiresAt, null);
  assert.match(s.error!, /time limit/);
});

test('no JSON (an old Claude Code without auth status): unknown, never "logged out"', () => {
  const s = parseAuthStatus('', 'error: unknown command \'auth\'\n', 1, NOW);
  assert.equal(s.loggedIn, null);
  assert.match(s.error!, /unknown command/);
  assert.equal(parseAuthStatus('garbage', '', 2, NOW).loggedIn, null);
  assert.equal(parseAuthStatus('{"other": 1}', '', 0, NOW).loggedIn, null);
});

test('the probe runs the CLI once for callers together and reuses a recent answer', async () => {
  let calls = 0; const seen: string[][] = [];
  const runner = async (cmd: string, args: string[]) => { calls++; seen.push([cmd, ...args]); await new Promise(r => setTimeout(r, 20)); return { code: 0, stdout: '{"loggedIn": true, "loginExpiresAt": "2026-12-14T21:18:34.979Z"}', stderr: '' }; };
  const p = new ClaudeAuthProbe(() => '/opt/claude', runner, 60e3);
  const [a, b] = await Promise.all([p.status(true), p.status()]);
  assert.equal(calls, 1);
  assert.deepEqual(seen[0], ['/opt/claude', 'auth', 'status', '--json']);
  assert.equal(a, b);
  await p.status();
  await p.status(true); // younger than 15 s: reused even when fresh
  assert.equal(calls, 1);
  const q = new ClaudeAuthProbe(() => 'claude', async () => { throw new Error('spawn ENOENT'); });
  const e = await q.status();
  assert.equal(e.loggedIn, null);
  assert.match(e.error!, /ENOENT/);
});
