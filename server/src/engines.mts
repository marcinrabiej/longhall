// 0.20.0: the engines of a machine for the panel's setup page (GET /api/machines/:m/engines): installed, enabled,
// signed in (agent `engines.status`, feature `engines`) plus how to install and sign in on that machine's platform.
// Agents without `engines` get the same shape from machine.info (`tools`) and the hub's Claude Code login check, with
// "cannot tell" (signedIn null) for Codex and Antigravity. Pure functions; the route is in http.mts.
//
// Install commands (verified 23.11.2026), run in order in a terminal on the machine:
// - Claude Code: `curl -fsSL https://claude.ai/install.sh | bash` (code.claude.com/docs/en/setup; also bootstrap.mts)
// - Codex: `npm install -g @openai/codex` (github.com/openai/codex README; node is there - the agent needs it; macOS
//   also `brew install --cask codex`, not listed so the steps stay one way)
// - Antigravity CLI: `curl -fsSL https://antigravity.google/cli/install.sh | bash` (the installer puts agy in
//   ~/.local/bin, where the agent looks first; macOS and Linux, amd64 and arm64)
import type { ClaudeAuthView } from './claudeauth.mjs';

export type EngineId = 'claude' | 'codex' | 'antigravity';
export const ENGINE_IDS: EngineId[] = ['claude', 'codex', 'antigravity'];
export const ENGINE_LABEL: Record<EngineId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

/** One engine as the agent reports it (`engines.status`). */
export interface EngineProbe {
  id: EngineId; installed: boolean; enabled: boolean; version: string | null; binary: string | null;
  signedIn: boolean | null; account: string | null; detail: string | null;
}
export type EngineState = 'ready' | 'sign-in' | 'missing' | 'disabled' | 'unknown';
export interface EngineStatus extends EngineProbe {
  label: string;
  state: EngineState;
  install: { commands: string[]; url: string };
  signIn: { commands: string[]; note: string | null };
}
export interface EnginesResponse { machine: string; platform: string; checkedAt: string; engines: EngineStatus[] }

export function engineState(p: Pick<EngineProbe, 'installed' | 'enabled' | 'signedIn'>): EngineState {
  if (!p.installed) return 'missing';
  if (!p.enabled) return 'disabled';
  return p.signedIn === true ? 'ready' : p.signedIn === false ? 'sign-in' : 'unknown';
}

const INSTALL: Record<EngineId, { darwin: string[]; linux: string[]; url: string }> = {
  claude: { darwin: ['curl -fsSL https://claude.ai/install.sh | bash'], linux: ['curl -fsSL https://claude.ai/install.sh | bash'], url: 'https://code.claude.com/docs/en/setup' },
  codex: { darwin: ['npm install -g @openai/codex'], linux: ['npm install -g @openai/codex'], url: 'https://developers.openai.com/codex' },
  antigravity: { darwin: ['curl -fsSL https://antigravity.google/cli/install.sh | bash'], linux: ['curl -fsSL https://antigravity.google/cli/install.sh | bash'], url: 'https://antigravity.google/docs/getting-started?tab=cli' },
};

const SIGN_IN: Record<EngineId, { commands: string[]; note: string | null }> = {
  claude: { commands: ['claude'], note: 'In Claude Code type /login and finish the sign-in in the browser (or run `claude auth login`). Claude Code needs a Pro, Max, Team or Enterprise plan or a Console account.' },
  codex: { commands: ['codex login'], note: 'Sign in with your ChatGPT account in the browser it opens (or the link it prints).' },
  antigravity: { commands: ['agy'], note: 'agy asks you to sign in on its first start; finish the sign-in, then quit agy.' },
};

/** How to install an engine on a platform (darwin | linux; anything else gets the Linux commands). */
export function installFor(id: EngineId, platform: string): { commands: string[]; url: string } {
  const t = INSTALL[id];
  return { commands: [...(platform === 'darwin' ? t.darwin : t.linux)], url: t.url };
}
export function signInFor(id: EngineId): { commands: string[]; note: string | null } { return { commands: [...SIGN_IN[id].commands], note: SIGN_IN[id].note }; }

export function engineView(p: EngineProbe, platform: string): EngineStatus {
  return {
    id: p.id, label: ENGINE_LABEL[p.id], installed: !!p.installed, enabled: !!p.enabled, version: p.version ?? null, binary: p.binary ?? null,
    signedIn: typeof p.signedIn === 'boolean' ? p.signedIn : null, account: p.account ?? null, detail: p.detail ?? null,
    state: engineState(p), install: installFor(p.id, platform), signIn: signInFor(p.id),
  };
}

/** The response: always the three engines in order (a missing one from the agent counts as not installed). */
export function enginesResponse(machine: string, platform: string, checkedAt: string, probes: EngineProbe[]): EnginesResponse {
  const engines = ENGINE_IDS.map(id => engineView(probes.find(p => p?.id === id) || { id, installed: false, enabled: id === 'claude', version: null, binary: null, signedIn: null, account: null, detail: null }, platform));
  return { machine, platform, checkedAt, engines };
}

/**
 * An agent without `engines`: installation from machine.info (`tools` since 0.13, else only claudeVersion) and Claude
 * Code's login from the hub's check (ClaudeAuthService); Codex and Antigravity sign-in cannot be told.
 */
export function enginesFromInfo(info: any, claudeAuth: ClaudeAuthView | null): EngineProbe[] {
  const t = info?.tools || {};
  const old = `this agent${info?.agentVersion ? ` (${info.agentVersion})` : ''} cannot check the sign-in - update the agent`;
  const cv = t.claude?.version ?? info?.claudeVersion ?? null;
  const claudeOk = typeof t.claude?.installed === 'boolean' ? t.claude.installed : !!info?.claudeVersion;
  const signedIn = !claudeOk || !claudeAuth ? null : claudeAuth.state === 'expired' ? false : claudeAuth.loggedIn;
  const claude: EngineProbe = { id: 'claude', installed: claudeOk, enabled: true, version: cv, binary: null, signedIn,
    account: claudeOk ? claudeAuth?.email ?? null : null,
    detail: !claudeOk ? null : !claudeAuth ? 'the Claude Code login has not been checked on this machine yet' : signedIn === true ? null : claudeAuth.error || (signedIn === false ? 'Claude Code is not signed in' : null) };
  const tool = (id: 'codex' | 'antigravity', x: any): EngineProbe => {
    const enabled = x?.enabled !== false;
    const installed = !!x?.installed;
    return { id, installed, enabled, version: x?.version ?? null, binary: null, signedIn: null, account: null,
      detail: installed ? old : !enabled ? `disabled in the agent config; ${old.replace(' cannot check the sign-in', ' does not say whether it is installed')}` : null };
  };
  return [claude, tool('codex', t.codex), tool('antigravity', t.antigravity?.cli)];
}
