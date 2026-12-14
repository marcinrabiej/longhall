// Account profiles (0.24.0): who is signed in where, and opening a login for a profile's tool.
// Status: the same CLI checks as the engine probe (engines.mts), run with the profile's environment. Login: a terminal
// window on the machine (macOS Terminal) running the tool's own login with that environment - the person signs in
// there themselves; Longhall never sees a password, a code or a token.
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { platform } from 'node:os';
import { defaultEngineRunner, parseCodexLogin, parseAgyLogin, type EngineRunner } from './engines.mjs';
import { parseAuthStatus } from './claudeauth.mjs';
import { profileEnv, profileAgyArgs, codexProfileHome, ensureProfile, findProfile, listProfiles, DEFAULT_PROFILE, type ProfileTool } from './profiles.mjs';
import { stateDir } from './paths.mjs';

export interface ToolLogin { tool: ProfileTool; installed: boolean; signedIn: boolean | null; account: string | null; detail: string | null; expiresAt?: string | null; plan?: string | null }
export interface LoginDeps { claudePath: string; codexBin: string | null; codexHome: string; agyBin: string | null; run?: EngineRunner }

/** Email in the profile's Codex login (the id token's claims); nothing else of auth.json is read out. */
export function codexEmail(home: string): string | null {
  try {
    const a = JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8'));
    const part = String(a?.tokens?.id_token || '').split('.')[1];
    if (!part) return null;
    const c = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    const e = c?.email || c?.['https://api.openai.com/profile']?.email;
    return typeof e === 'string' && /^[^\s@]+@[^\s@]+$/.test(e) ? e : null;
  } catch { return null; }
}

/** The three logins of a profile. The default profile is checked with the machine's own homes (no variables). */
export async function profileLogins(id: string, d: LoginDeps): Promise<ToolLogin[]> {
  return Promise.all((['claude', 'codex', 'antigravity'] as ProfileTool[]).map(t => toolLogin(id, t, d)));
}

/** 0.28.1: the login of one tool in a profile (the same check as Settings > Accounts). */
export async function toolLogin(id: string, tool: ProfileTool, d: LoginDeps): Promise<ToolLogin> {
  const run = d.run || defaultEngineRunner;
  const isDefault = !id || id === DEFAULT_PROFILE;
  if (!isDefault) ensureProfile(id);
  if (tool === 'claude') {
    const r = await run(d.claudePath, ['auth', 'status', '--json'], { ...profileEnv(id, 'claude'), CLAUDE_CODE_OAUTH_TOKEN: '' });
    if (r.code === 127 || /ENOENT/.test(r.stderr)) return { tool: 'claude', installed: false, signedIn: null, account: null, detail: 'Claude Code is not installed' };
    const s = parseAuthStatus(r.stdout, r.stderr, r.code);
    return { tool: 'claude', installed: true, signedIn: s.loggedIn, account: s.email, detail: s.loggedIn ? null : s.error, expiresAt: s.expiresAt, plan: s.subscription };
  }
  if (tool === 'codex') {
    if (!d.codexBin) return { tool: 'codex', installed: false, signedIn: null, account: null, detail: 'Codex is not installed' };
    const home = isDefault ? d.codexHome : codexProfileHome(id)!;
    const l = parseCodexLogin(await run(d.codexBin, ['login', 'status'], isDefault ? { CODEX_HOME: d.codexHome } : profileEnv(id, 'codex')));
    return { tool: 'codex', installed: true, signedIn: l.signedIn, account: l.signedIn ? codexEmail(home) || l.account : null, detail: l.signedIn ? null : l.detail };
  }
  if (!d.agyBin) return { tool: 'antigravity', installed: false, signedIn: null, account: null, detail: 'Antigravity CLI is not installed' };
  const l = parseAgyLogin(await run(d.agyBin, [...profileAgyArgs(id), 'models'], profileEnv(id, 'antigravity')));
  return { tool: 'antigravity', installed: true, signedIn: l.signedIn, account: l.account, detail: l.signedIn ? null : l.detail };
}

export const TOOL_LABEL: Record<ProfileTool, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

/** 0.28.1: the profiles of this machine on which a tool is signed in (checked in parallel). */
export async function signedInProfiles(tool: ProfileTool, d: LoginDeps): Promise<{ id: string; name: string; account: string | null }[]> {
  const all = await Promise.all(listProfiles().map(async p => {
    try { const l = await toolLogin(p.id, tool, d); return l.signedIn === true ? { id: p.id, name: p.name, account: l.account } : null; } catch { return null; }
  }));
  return all.filter((x): x is { id: string; name: string; account: string | null } => !!x);
}

/**
 * 0.28.1: sessions.create on a profile whose tool is not signed in is refused with this text (no session is left
 * waiting at the tool's login screen): which account, which tool, where it does work, and how to sign in.
 */
export function notSignedInMessage(tool: ProfileTool, profile: string | null | undefined, machine: string, ok: { id: string; name: string; account: string | null }[]): string {
  const p = findProfile(profile);
  const who = p ? `${p.name} (${p.id})` : String(profile || DEFAULT_PROFILE);
  const label = TOOL_LABEL[tool];
  const where = ok.length
    ? `${label} works on ${machine} on: ${ok.map(x => `${x.name} (${x.id})${x.account ? ` - ${x.account}` : ''}`).join(', ')}. Pick one of these accounts`
    : `${label} is not signed in on any account of ${machine}`;
  return `Account ${who} is not signed in to ${label} on ${machine} - no session was started. ${where}, or sign this account in first: Settings > Accounts > ${p ? p.name : who} > ${label} > Sign in.`;
}

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The login command of a tool for a profile, as typed in a terminal (with the profile's variables). */
export function loginCommand(id: string, tool: ProfileTool, d: LoginDeps): string {
  const env = Object.entries(tool === 'codex' && (!id || id === DEFAULT_PROFILE) ? { CODEX_HOME: d.codexHome } : profileEnv(id, tool)).map(([k, v]) => `${k}=${sh(v)}`);
  const pre = ['env', '-u', 'CLAUDE_CODE_OAUTH_TOKEN', ...((!id || id === DEFAULT_PROFILE) ? ['-u', 'CLAUDE_CONFIG_DIR'] : []), ...env];
  if (tool === 'claude') return [...pre, sh(d.claudePath), 'auth', 'login'].join(' ');
  if (tool === 'codex') return [...pre, sh(d.codexBin || 'codex'), 'login', '--device-auth'].join(' ');
  // agy has no login command: its TUI asks to sign in on the first start; /exit after signing in
  return [...pre, sh(d.agyBin || 'agy'), ...profileAgyArgs(id).map(sh)].join(' ');
}

/**
 * Opens a Terminal window on this Mac with the tool's login for the profile. The script is written into the agent's
 * state (0700 folder) and shows whose login it is before it starts; it holds no secret.
 */
export async function openLogin(id: string, tool: ProfileTool, d: LoginDeps): Promise<{ ok: true; command: string; opened: boolean }> {
  const p = findProfile(id);
  if (!p) throw new Error(`no account profile ${id}`);
  if (!p.isDefault) ensureProfile(p.id);
  const command = loginCommand(p.id, tool, d);
  if (platform() !== 'darwin') return { ok: true, command, opened: false };
  const dir = join(stateDir(), 'profile-login');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${p.id}-${tool}.command`);
  const label = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }[tool];
  const after = tool === 'antigravity' ? 'After signing in, type /exit.' : tool === 'codex' ? 'Open the address it prints in YOUR browser and enter the code there.' : 'Sign in with YOUR account in the browser that opens (or paste the code here).';
  writeFileSync(file, `#!/bin/bash\nclear\necho "Longhall: ${label} login for the profile \\"${p.name.replace(/["\\$`]/g, '')}\\""\necho "${after}"\necho\ncd ~\n${command}\necho\necho "Done. You can close this window; Longhall checks the login again in the panel."\n`, { mode: 0o700 });
  chmodSync(file, 0o700);
  await new Promise<void>((ok, fail) => execFile('open', ['-a', 'Terminal', file], e => (e ? fail(e) : ok())));
  return { ok: true, command, opened: true };
}
