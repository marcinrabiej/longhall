// Account profiles (0.24.0): registry, folders with links to the shared homes, the profile's .claude.json, environment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, lstatSync, readlinkSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const H = realpathSync(mkdtempSync(join(tmpdir(), 'lh-profiles-')));
process.env.HOME = H;
process.env.LONGHALL_CONFIG_DIR = join(H, '.config', 'longhall');
process.env.LONGHALL_HOME = join(H, '.local', 'share', 'longhall');
mkdirSync(join(H, '.claude', 'skills'), { recursive: true });
mkdirSync(join(H, '.claude', 'projects'), { recursive: true });
writeFileSync(join(H, '.claude', 'settings.json'), '{"model":"opus"}');
writeFileSync(join(H, '.claude', 'CLAUDE.md'), '# rules');
mkdirSync(join(H, '.codex', 'sessions'), { recursive: true });
writeFileSync(join(H, '.codex', 'config.toml'), 'model = "x"\n');
writeFileSync(join(H, '.codex', 'auth.json'), '{"secret":1}');
writeFileSync(join(H, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'marcin@example.com' }, mcpServers: { longhall: { command: 'node' } }, diffSidebarOpen: false, projects: { '/w/app': { hasTrustDialogAccepted: true, allowedTools: ['x'] }, '/w/other': {} } }));

const P = await import('../profiles.mjs');

test('the default profile is always there and sets nothing; a new profile gets an id from its name', () => {
  assert.deepEqual(P.listProfiles().map(p => [p.id, p.isDefault]), [['default', true]]);
  assert.deepEqual(P.profileEnv('default', 'claude'), {});
  assert.deepEqual(P.profileEnv(null, 'codex'), {});
  assert.deepEqual(P.profileAgyArgs('default'), []);
  const a = P.createProfile('Anna Łąkowska');
  assert.equal(a.id, 'anna-lakowska');
  assert.throws(() => P.createProfile('anna łąkowska'), /exists/);
  assert.throws(() => P.createProfile(''), /name/);
  assert.equal(P.slugFor('Default', new Set()), 'profile', 'never the default id');
  assert.throws(() => P.createProfile('default'), /exists/);
  P.renameProfile('default', 'Marcin');
  assert.equal(P.listProfiles()[0].name, 'Marcin');
});

test('a profile folder shares settings, skills, transcripts and Codex config by links; logins stay its own', () => {
  const id = 'anna-lakowska';
  const c = P.claudeConfigDir(id)!, x = P.codexProfileHome(id)!;
  for (const n of ['settings.json', 'CLAUDE.md', 'skills', 'projects']) {
    assert.ok(lstatSync(join(c, n)).isSymbolicLink(), n);
    assert.equal(readlinkSync(join(c, n)), join(H, '.claude', n));
  }
  assert.ok(existsSync(join(H, '.claude', 'agents')), 'a missing shared folder is created in the main home and linked');
  assert.ok(!existsSync(join(c, 'settings.local.json')), 'a missing shared file is not created');
  assert.ok(lstatSync(join(x, 'config.toml')).isSymbolicLink());
  assert.ok(lstatSync(join(x, 'sessions')).isSymbolicLink());
  assert.ok(!existsSync(join(x, 'auth.json')), 'the Codex login is not shared');
  const own = JSON.parse(readFileSync(join(c, '.claude.json'), 'utf8'));
  assert.deepEqual(own.mcpServers, { longhall: { command: 'node' } });
  assert.equal(own.oauthAccount, undefined, 'never the other account');
  assert.deepEqual(own.projects, { '/w/app': { hasTrustDialogAccepted: true } });
  assert.equal(own.hasCompletedOnboarding, true);
  assert.deepEqual(P.profileEnv(id, 'claude'), { CLAUDE_CONFIG_DIR: c });
  assert.deepEqual(P.profileEnv(id, 'codex'), { CODEX_HOME: x, CODEX_SQLITE_HOME: join(H, '.codex') });
  assert.deepEqual(P.profileAgyArgs(id), ['--app_data_dir=antigravity-cli-anna-lakowska']);
  assert.equal(P.profileEnv(id, 'antigravity').AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
  assert.deepEqual(P.profileDrift(id), []);
});

test('the MCP list follows ~/.claude.json at the next start; an own file in place of a link is reported, not replaced', () => {
  const id = 'anna-lakowska';
  const main = JSON.parse(readFileSync(join(H, '.claude.json'), 'utf8'));
  main.mcpServers.extra = { command: 'x' };
  writeFileSync(join(H, '.claude.json'), JSON.stringify(main));
  P.ensureProfile(id);
  assert.ok(JSON.parse(readFileSync(join(P.claudeConfigDir(id)!, '.claude.json'), 'utf8')).mcpServers.extra);
  writeFileSync(join(H, '.claude', 'settings.local.json'), '{}');
  writeFileSync(join(P.claudeConfigDir(id)!, 'settings.local.json'), '{"own":1}');
  P.ensureProfile(id);
  assert.equal(readFileSync(join(P.claudeConfigDir(id)!, 'settings.local.json'), 'utf8'), '{"own":1}');
  assert.deepEqual(P.profileDrift(id), ['claude/settings.local.json']);
});

test('removing: never the default; a profile goes with its folder', () => {
  assert.throws(() => P.removeProfile('default'), /cannot/);
  P.removeProfile('anna-lakowska');
  assert.ok(!existsSync(P.profileRoot('anna-lakowska')));
  assert.ok(existsSync(join(H, '.claude', 'settings.json')), 'the shared files stay');
  assert.ok(existsSync(join(H, '.codex', 'auth.json')));
  assert.ok(!P.listProfiles().some(p => p.id === 'anna-lakowska'));
});

test('own MCP servers of a profile (0.25.1): kept on every sync, win over the shared list, secrets stay in the env file', () => {
  const id = 'mcp-owner';
  const secrets = join(H, '.config', 'longhall', 'profiles-secrets');
  mkdirSync(secrets, { recursive: true });
  writeFileSync(join(secrets, 'chrome-prywatny.env'), 'PLAYWRIGHT_MCP_EXTENSION_TOKEN=secret-token\n', { mode: 0o600 });
  mkdirSync(join(H, '.config', 'longhall', 'profiles', id), { recursive: true });
  writeFileSync(P.profileMcpPath(id), JSON.stringify({ mcpServers: {
    chrome_prywatny: { command: 'npx', args: ['--yes', '@playwright/mcp@0.0.86', '--extension', '--profile-dir-name', 'Default'], envFile: '~/.config/longhall/profiles-secrets/chrome-prywatny.env' },
    chrome_work: { command: 'npx', args: ['--yes', '@playwright/mcp@0.0.86'], envFile: '~/.config/longhall/profiles-secrets/chrome-work.env' },
    plain: { command: 'node', args: ['x.mjs'], env: { A: '1' } },
    longhall: { command: 'own-longhall' },
  } }));
  const read = () => JSON.parse(readFileSync(join(P.claudeConfigDir(id)!, '.claude.json'), 'utf8')).mcpServers;
  P.ensureProfile(id);
  let m = read();
  assert.equal(m.longhall.command, 'own-longhall', 'the profile\'s own entry wins');
  assert.ok(m.extra, 'shared servers stay');
  assert.deepEqual(m.plain, { command: 'node', args: ['x.mjs'], env: { A: '1' } });
  assert.equal(m.chrome_prywatny.command, '/bin/sh');
  assert.deepEqual(m.chrome_prywatny.args.slice(2), ['sh', join(secrets, 'chrome-prywatny.env'), 'npx', '--yes', '@playwright/mcp@0.0.86', '--extension', '--profile-dir-name', 'Default']);
  assert.ok(!JSON.stringify(m).includes('secret-token'), 'the token never lands in .claude.json');
  assert.equal(m.chrome_work, undefined, 'missing env file: left out');
  assert.deepEqual(P.profileDrift(id).filter((x: string) => x.startsWith('own MCP')), [`own MCP chrome_work: ${join(secrets, 'chrome-work.env')} is missing (server left out)`]);
  // a later sync with a changed ~/.claude.json keeps them (before 0.25.1 they were wiped)
  const main = JSON.parse(readFileSync(join(H, '.claude.json'), 'utf8'));
  main.mcpServers.another = { command: 'y' };
  writeFileSync(join(H, '.claude.json'), JSON.stringify(main));
  P.ensureProfile(id);
  m = read();
  assert.ok(m.another && m.chrome_prywatny && m.plain);
  // the token file appears: the server joins; the overlay is removed: its servers go
  writeFileSync(join(secrets, 'chrome-work.env'), 'PLAYWRIGHT_MCP_EXTENSION_TOKEN=t2\n');
  P.ensureProfile(id);
  assert.ok(read().chrome_work);
  writeFileSync(P.profileMcpPath(id), '{"mcpServers":{}}');
  P.ensureProfile(id);
  m = read();
  assert.equal(m.chrome_prywatny, undefined); assert.equal(m.longhall.command, 'node');
  // the other profile is untouched
  P.ensureProfile('anna-lakowska');
  assert.equal(JSON.parse(readFileSync(join(P.claudeConfigDir('anna-lakowska')!, '.claude.json'), 'utf8')).mcpServers.chrome_prywatny, undefined);
});

test('own MCP loader: sh loads the env file and runs the command with its arguments', async () => {
  const { execFileSync } = await import('node:child_process');
  const env = join(H, 'loader.env');
  writeFileSync(env, 'PLAYWRIGHT_MCP_EXTENSION_TOKEN=abc_def-1\n');
  const out = execFileSync('/bin/sh', ['-c', 'set -a; . "$1"; set +a; shift; exec "$@"', 'sh', env, '/bin/sh', '-c', 'printf "%s|%s" "$PLAYWRIGHT_MCP_EXTENSION_TOKEN" "$0"', 'arg zero'], { encoding: 'utf8' });
  assert.equal(out, 'abc_def-1|arg zero');
});

test('0.28.1: a tool not signed in on a profile - which accounts have it signed in, and the refusal text', async () => {
  const O = await import('../profileops.mjs');
  if (!P.findProfile('guest-x')) P.createProfile('Guest X');
  const calls: string[][] = [];
  // the default profile is signed in to Antigravity and Codex; the new profile to neither
  const run = async (_cmd: string, args: string[], env?: Record<string, string>) => {
    calls.push(args);
    const own = args.some(a => a.startsWith('--app_data_dir=')) || !!env?.CODEX_HOME?.includes('/profiles/');
    if (args.includes('models')) return own ? { code: 1, stdout: 'Fetching available models...\n', stderr: 'Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n' } : { code: 0, stdout: 'gemini-x\tGemini X\n', stderr: '' };
    return own ? { code: 1, stdout: '', stderr: 'Not logged in\n' } : { code: 0, stdout: '', stderr: 'Logged in using ChatGPT\n' };
  };
  const d = { claudePath: '/bin/claude', codexBin: '/bin/codex', codexHome: join(H, '.codex'), agyBin: '/bin/agy', run };
  assert.equal((await O.toolLogin('guest-x', 'antigravity', d)).signedIn, false);
  assert.equal((await O.toolLogin('default', 'antigravity', d)).signedIn, true);
  assert.equal((await O.toolLogin('guest-x', 'codex', d)).signedIn, false);
  const ok = await O.signedInProfiles('antigravity', d);
  assert.deepEqual(ok.map(x => x.id), ['default']);
  assert.ok(!calls.some(a => a.includes('auth')), 'only the asked tool is checked');
  const msg = O.notSignedInMessage('antigravity', 'guest-x', 'mac', ok);
  assert.match(msg, /^Account Guest X \(guest-x\) is not signed in to Antigravity on mac - no session was started\./);
  assert.match(msg, /Antigravity works on mac on: \S.* \(default\)\. Pick one of these accounts, or sign this account in first: Settings > Accounts > Guest X > Antigravity > Sign in\./);
  assert.match(O.notSignedInMessage('codex', 'guest-x', 'mac', []), /Codex is not signed in on any account of mac, or sign this account in first/);
  // a profile list of the default one: the same three checks as before (Settings > Accounts)
  assert.deepEqual((await O.profileLogins('default', { ...d, run: async () => ({ code: 127, stdout: '', stderr: 'ENOENT' }) })).map(l => l.tool), ['claude', 'codex', 'antigravity']);
});
