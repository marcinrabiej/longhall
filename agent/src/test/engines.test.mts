// 0.20.0: engines.status - Codex `codex login status` and agy `agy models` answers, unknown output, engines not
// installed or disabled, Claude Code from the auth probe, and the cache of the probe (injected runners, no real CLI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexLogin, parseAgyLogin, EnginesProbe, EngineDeps, EngineInstall, CliResult, onPath } from '../engines.mjs';
import type { ClaudeAuthStatus } from '../claudeauth.mjs';

const r = (code: number, stdout: string, stderr = ''): CliResult => ({ code, stdout, stderr });

test('codex login status: ChatGPT, API key (masked key never passed on), not logged in', () => {
  assert.deepEqual(parseCodexLogin(r(0, '', 'Logged in using ChatGPT\n')), { signedIn: true, account: 'ChatGPT account', detail: 'Logged in using ChatGPT' });
  const k = parseCodexLogin(r(0, '', 'API key configured - sk-proj-***ABCD\nAuthentication is checked when you send a request.\n'));
  assert.equal(k.signedIn, true);
  assert.equal(k.account, 'API key');
  assert.doesNotMatch(JSON.stringify(k), /sk-/);
  assert.doesNotMatch(JSON.stringify(parseCodexLogin(r(0, '', 'Logged in using an API key - sk-***XYZ\n'))), /sk-/);
  assert.deepEqual(parseCodexLogin(r(1, '', 'Not logged in\n')), { signedIn: false, account: null, detail: 'Codex is not signed in' });
});

test('codex login status: unknown output, errors and an old CLI are "cannot tell", never "signed out"', () => {
  const e = parseCodexLogin(r(1, '', 'Error checking login status: permission denied\n'));
  assert.equal(e.signedIn, null);
  assert.match(e.detail!, /permission denied/);
  const old = parseCodexLogin(r(2, '', "error: unrecognized subcommand 'status'\n"));
  assert.equal(old.signedIn, null);
  assert.match(old.detail!, /unrecognized subcommand/);
  assert.equal(parseCodexLogin(r(0, 'something new\n')).signedIn, null);
  assert.equal(parseCodexLogin(r(1, '')).signedIn, null);
  // "Logged in" with a failing exit code is not trusted
  assert.equal(parseCodexLogin(r(1, '', 'Logged in using ChatGPT\n')).signedIn, null);
});

test('agy models: model list = signed in, "Please sign in" = signed out, anything else unknown', () => {
  assert.equal(parseAgyLogin(r(0, 'gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n', 'Fetching available models...\n')).signedIn, true);
  const out = parseAgyLogin(r(1, '', 'Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n'));
  assert.equal(out.signedIn, false);
  const net = parseAgyLogin(r(1, '', 'Fetching available models...\nError: dial tcp: lookup example: no such host\n'));
  assert.equal(net.signedIn, null);
  assert.match(net.detail!, /no such host/);
  assert.match(net.detail!, /run `agy` once/);
  assert.equal(parseAgyLogin(r(0, '')).signedIn, null);
});

const auth = (o: Partial<ClaudeAuthStatus> = {}): ClaudeAuthStatus => ({ loggedIn: true, expiresAt: null, email: 'me@example.test', method: 'claude.ai', subscription: 'max', checkedAt: '2026-11-23T00:00:00.000Z', error: null, ...o });
const inst = (o: Partial<EngineInstall> = {}): EngineInstall => ({ installed: true, enabled: true, version: '1.0.0', binary: '/bin/tool', ...o });

function deps(o: Partial<EngineDeps> & { calls?: string[][] } = {}): EngineDeps & { calls: string[][] } {
  const calls: string[][] = o.calls || [];
  return {
    claude: async () => inst({ binary: '/bin/claude', version: '2.1.400' }),
    claudeAuth: async () => auth(),
    codex: async () => inst({ binary: '/bin/codex', version: '0.130.0' }),
    agy: async () => inst({ binary: '/bin/agy', version: '1.5.14' }),
    run: async (cmd, args) => { calls.push([cmd, ...args]); return cmd.endsWith('codex') ? r(0, '', 'Logged in using ChatGPT\n') : r(0, 'gemini-x\tGemini X\n'); },
    ...o, calls,
  };
}

test('all three engines in order, ready', async () => {
  const d = deps();
  const s = await new EnginesProbe(d).status();
  assert.deepEqual(s.engines.map(e => e.id), ['claude', 'codex', 'antigravity']);
  assert.ok(Number.isFinite(Date.parse(s.checkedAt)));
  assert.deepEqual(s.engines[0], { id: 'claude', installed: true, enabled: true, version: '2.1.400', binary: '/bin/claude', signedIn: true, account: 'me@example.test', detail: null });
  assert.equal(s.engines[1].signedIn, true);
  assert.equal(s.engines[2].signedIn, true);
  assert.deepEqual(d.calls, [['/bin/codex', 'login', 'status'], ['/bin/agy', 'models']]);
});

test('not installed and disabled: no CLI call, signedIn null; Claude logged out keeps the CLI text', async () => {
  const d = deps({
    claude: async () => inst({ installed: false, version: null, binary: null }),
    codex: async () => inst({ installed: false, version: null, binary: null }),
    agy: async () => inst({ enabled: false, binary: '/bin/agy' }),
  });
  const s = await new EnginesProbe(d).status();
  assert.deepEqual(s.engines.map(e => [e.id, e.installed, e.enabled, e.signedIn]), [['claude', false, true, null], ['codex', false, true, null], ['antigravity', true, false, null]]);
  assert.match(s.engines[2].detail!, /disabled/);
  assert.deepEqual(d.calls, []);
  const out = await new EnginesProbe(deps({ claudeAuth: async () => auth({ loggedIn: false, email: null, error: 'Login reached its time limit' }) })).status();
  assert.equal(out.engines[0].signedIn, false);
  assert.match(out.engines[0].detail!, /time limit/);
});

test('a failing source or runner never throws out of the probe', async () => {
  const s = await new EnginesProbe(deps({
    codex: async () => { throw new Error('boom'); },
    run: async () => { throw new Error('spawn failed'); },
    claudeAuth: async () => { throw new Error('auth broke'); },
  })).status();
  assert.equal(s.engines.length, 3);
  assert.equal(s.engines[0].signedIn, null);
  assert.match(s.engines[0].detail!, /auth broke/);
  assert.equal(s.engines[1].signedIn, null);
  assert.match(s.engines[1].detail!, /boom/);
  assert.equal(s.engines[2].signedIn, null);
  assert.match(s.engines[2].detail!, /spawn failed/);
});

test('cache: one probe at a time, reused until it ages; fresh reuses only a few seconds', async () => {
  const d = deps();
  const p = new EnginesProbe(d, 60e3, 0);
  const [a, b] = await Promise.all([p.status(), p.status()]);
  assert.equal(a, b);
  assert.equal(d.calls.length, 2);
  await p.status();
  assert.equal(d.calls.length, 2);
  await p.status(true);
  assert.equal(d.calls.length, 4);
  const q = new EnginesProbe(deps({ calls: [] }), 60e3, 60e3);
  const x = await q.status();
  assert.equal(await q.status(true), x);
});

test('onPath: absolute paths and PATH lookup', () => {
  const have = new Set(['/usr/local/bin/claude', '/opt/x/claude']);
  assert.equal(onPath('claude', p => have.has(p), '/usr/bin:/usr/local/bin'), '/usr/local/bin/claude');
  assert.equal(onPath('/opt/x/claude', p => have.has(p)), '/opt/x/claude');
  assert.equal(onPath('codex', p => have.has(p), '/usr/bin'), null);
});
