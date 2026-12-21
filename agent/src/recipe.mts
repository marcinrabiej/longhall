// Session recipe and building the start command (docs/architecture.md, "Session recipe").
import { roleArgs, ROLE_MODES, RoleMode, RoleSkillContext } from './roles.mjs';
import { profileEnv } from './profiles.mjs';
import type { WorktreeInfo } from './worktree.mjs';

export interface Recipe {
  skillLaunch?: string;
  machine?: string;
  cwd: string;
  role?: string | null;
  /** append (default, role text appended to the system prompt) | agent (--agent replaces the system prompt) */
  roleMode?: RoleMode | null;
  /** true/false = forced; missing = the role setting (longhall.json "worktree"), never in plan mode */
  worktree?: boolean | null;
  /** worktree created by the agent (the recipe cwd then points into the worktree) */
  worktreeInfo?: WorktreeInfo | null;
  /** directory the session was requested in (before moving into the worktree) */
  requestedCwd?: string | null;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  name: string;
  extraArgs?: string[];
  remoteControl?: boolean;
  sessionId?: string;
  orderId?: string | null;
  /** 0.16.17: the team MCP config written by the agent for this session (`--mcp-config`); never from a caller */
  workerMcp?: string | null;
  /** written by the agent */
  tmux?: { session: string; window: number | null; pane: string | null } | null;
  createdAt?: string;
  updatedAt?: string;
  adopted?: boolean;  // unmanaged session adopted by a restart with confirm
  /** 0.7.0: /clear in the same process starts a new conversation (new sessionId) - the recipe moves to it */
  clearedFrom?: string | null;
  supersededBy?: string | null;
  /** 0.14.0: when the /clear happened, and when the user named the session afterwards (or chose to keep the name) */
  clearedAt?: string | null;
  clearNamedAt?: string | null;
  /**
   * 0.15.0 (routine sessions): `--dangerously-skip-permissions`. Accepted only together with the `routine` marker,
   * which only the hub's routine scheduler sets (the server rejects both on every other path). 0.15.1: kept on a
   * restart of the agent's own recipe that carries a valid marker (a run would otherwise hang on the first prompt).
   */
  skipPermissions?: boolean | null;
  /** 0.15.0: permission rules merged into the per-session settings file (`permissions.allow` / `permissions.deny`) */
  permissions?: { allow?: string[]; deny?: string[] } | null;
  /** 0.15.0: marker of a run of a Longhall routine (set by the hub's scheduler only) */
  routine?: { id: number; name: string; runId: number } | null;
  /**
   * 0.15.1: environment of the claude process of a routine run (`env K=V ... claude`), e.g. a variable that keeps a
   * repo's SessionStart hook from starting other scheduled jobs inside the run. Only with the routine marker (set by
   * the scheduler only); kept on restart together with the marker.
   */
  env?: Record<string, string> | null;
  /** 0.24.0: account profile the session runs on (profiles.mts); none = the machine's default logins. Kept on restart. */
  profile?: string | null;
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/**
 * Modes accepted by --permission-mode in 2.1.31x. The classic "default" mode (ask about everything) is called "manual"
 * in the CLI (hooks still report permission_mode "default"); without the flag a session starts in the account default
 * mode, which can be "auto". So "default" in a recipe = an explicit --permission-mode manual.
 */
export const PERMISSION_MODES = ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk'];

/**
 * 0.26.7 (security review A): control characters (C0, DEL, C1). A start command is typed into the shell in tmux, where
 * they act as keys (Ctrl+U clears the line, CR runs it) - quoting does not help there, so they are refused.
 */
export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
export const noControl = (s: string) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim();

export function shQuote(s: string): string {
  // the last line of defence: nothing with a control character ever reaches a command typed into a shell
  if (CONTROL_CHARS.test(s)) throw new Error('a control character in a command argument (not allowed)');
  if (s === '') return "''";
  if (/^[A-Za-z0-9_\-.,:/=@%+]+$/.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function validateRecipe(r: any): Recipe {
  if (!r || typeof r !== 'object') throw new Error('recipe: object required');
  if (typeof r.cwd !== 'string' || !r.cwd.startsWith('/')) throw new Error('recipe.cwd: absolute path required');
  if (typeof r.name !== 'string' || !r.name.trim()) throw new Error('recipe.name: name required');
  // a name (e.g. "Order 12 - <title>") is display text: control characters become spaces
  r.name = noControl(r.name).slice(0, 200);
  if (!r.name) throw new Error('recipe.name: name required');
  if (CONTROL_CHARS.test(r.cwd)) throw new Error('recipe.cwd: no control characters');
  if (r.model !== undefined && r.model !== null && r.model !== '' && (typeof r.model !== 'string' || CONTROL_CHARS.test(r.model) || !/^[A-Za-z0-9][A-Za-z0-9._:\/\[\]@-]{0,127}$/.test(r.model))) throw new Error('recipe.model: a model id (letters, digits and . _ : / [ ] @ -)');
  if (r.effort && !EFFORTS.includes(r.effort)) throw new Error(`recipe.effort: one of ${EFFORTS.join(', ')}`);
  if (r.profile !== undefined && r.profile !== null && (typeof r.profile !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(r.profile))) throw new Error('recipe.profile: a profile id');
  if (r.permissionMode === 'bypassPermissions') throw new Error('recipe.permissionMode: bypassPermissions is forbidden in Longhall');
  if (r.permissionMode && !PERMISSION_MODES.includes(r.permissionMode)) throw new Error(`recipe.permissionMode: one of ${PERMISSION_MODES.join(', ')}`);
  if (r.extraArgs && (!Array.isArray(r.extraArgs) || r.extraArgs.some((a: any) => typeof a !== 'string'))) throw new Error('recipe.extraArgs: array of strings');
  if ((r.extraArgs || []).some((a: string) => CONTROL_CHARS.test(a))) throw new Error('recipe.extraArgs: no control characters');
  const bad = (r.extraArgs || []).find((a: string) => /dangerously|bypassPermissions/.test(a));
  if (bad) throw new Error(`recipe.extraArgs: forbidden flag ${bad}`);
  if (r.role && !/^[A-Za-z0-9_-]+$/.test(r.role)) throw new Error('recipe.role: only letters, digits, - and _');
  if (r.roleMode && !ROLE_MODES.includes(r.roleMode)) throw new Error(`recipe.roleMode: one of ${ROLE_MODES.join(', ')}`);
  if (r.worktree !== undefined && r.worktree !== null && typeof r.worktree !== 'boolean') throw new Error('recipe.worktree: true | false');
  if (r.routine !== undefined && r.routine !== null && !validRoutineMarker(r.routine)) throw new Error('recipe.routine: {id, name, runId}');
  if (r.skipPermissions !== undefined && r.skipPermissions !== null && typeof r.skipPermissions !== 'boolean') throw new Error('recipe.skipPermissions: true | false');
  // skipping permissions only for a routine run started by the hub's scheduler (the marker); never a recipe of its own
  if (r.skipPermissions && !validRoutineMarker(r.routine)) throw new Error('recipe.skipPermissions: only for Longhall routine runs (started by the routine scheduler)');
  if (r.env !== undefined && r.env !== null) {
    const e = envError(r.env, 'recipe.env', { max: 40 });
    if (e) throw new Error(e);
    // an environment changes what the claude process does - only routine runs started by the scheduler carry one
    if (Object.keys(r.env).length && !validRoutineMarker(r.routine)) throw new Error('recipe.env: only for Longhall routine runs (started by the routine scheduler)');
  }
  if (r.permissions !== undefined && r.permissions !== null) {
    if (typeof r.permissions !== 'object' || Array.isArray(r.permissions)) throw new Error('recipe.permissions: {allow?: string[], deny?: string[]}');
    for (const k of ['allow', 'deny'] as const) { const e = ruleListError(r.permissions[k], `recipe.permissions.${k}`); if (e) throw new Error(e); }
    const extra = Object.keys(r.permissions).filter(k => k !== 'allow' && k !== 'deny');
    if (extra.length) throw new Error(`recipe.permissions: unknown keys ${extra.join(', ')}`);
  }
  return r as Recipe;
}

export function validRoutineMarker(m: any): boolean {
  return !!m && typeof m === 'object' && Number.isInteger(m.id) && m.id > 0 && Number.isInteger(m.runId) && m.runId > 0 && typeof m.name === 'string' && /^[a-z0-9][a-z0-9_-]{1,59}$/.test(m.name);
}

/** 0.15.1: environment variable names a routine may set (shell-safe, upper case). */
export const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
/**
 * Keys a routine never sets: credentials Longhall deliberately keeps away from sessions (CLAUDE_CODE_OAUTH_TOKEN would
 * also cost Remote Control), and variables that would change which binaries or libraries run (PATH, HOME, LD_*, DYLD_*).
 */
export const ENV_FORBIDDEN = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'PATH', 'HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_SECURESTORAGE_CONFIG_DIR', 'CODEX_HOME', 'CODEX_SQLITE_HOME'];
export const ENV_FORBIDDEN_PREFIX = ['LD_', 'DYLD_'];

/**
 * Environment map of a routine (0.15.1): `{KEY: value}`, keys ENV_KEY_RE and not forbidden, values strings up to 2000
 * characters without newlines or other control characters (the agent types the command line into a tmux pane, where a
 * newline would end it). `reserved` = a key prefix only Longhall sets (LONGHALL_ in definitions).
 */
export function envError(v: any, label: string, o: { max?: number; reserved?: string } = {}): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) return `${label}: {KEY: value}`;
  const keys = Object.keys(v);
  const max = o.max ?? 30;
  if (keys.length > max) return `${label}: up to ${max} variables`;
  for (const k of keys) {
    if (!ENV_KEY_RE.test(k)) return `${label}: ${JSON.stringify(k.slice(0, 70))} is not a variable name (A-Z, 0-9 and _, not starting with a digit, up to 64 characters)`;
    if (ENV_FORBIDDEN.includes(k) || ENV_FORBIDDEN_PREFIX.some(p => k.startsWith(p))) return `${label}: ${k} cannot be set by a routine`;
    if (o.reserved && k.startsWith(o.reserved)) return `${label}: ${k} - ${o.reserved}* variables are set by Longhall`;
    const x = v[k];
    if (typeof x !== 'string') return `${label}.${k}: a string value`;
    if (x.length > 2000) return `${label}.${k}: up to 2000 characters`;
    if (/[\x00-\x08\x0a-\x1f\x7f]/.test(x)) return `${label}.${k}: one line without control characters`;
  }
  return null;
}

/** Permission rule list (Claude Code `permissions.allow` / `deny` entries such as `Bash(gh:*)`, `mcp__x__*`, `Read`). */
export function ruleListError(v: any, label: string): string | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v)) return `${label}: array of rules`;
  if (v.length > 200) return `${label}: up to 200 rules`;
  for (const x of v) {
    if (typeof x !== 'string' || !x.trim() || x.length > 300 || /[\n\r\0]/.test(x)) return `${label}: every rule is one non-empty line up to 300 characters (${JSON.stringify(String(x).slice(0, 40))})`;
    // a rule is a tool name, optionally with a specifier in parentheses: Read, Bash(gh:*), mcp__srv__tool, WebFetch(domain:x)
    if (!/^[A-Za-z_][A-Za-z0-9_*.-]*(\(.*\))?$/.test(x.trim())) return `${label}: not a permission rule: ${JSON.stringify(x.slice(0, 60))}`;
  }
  return null;
}

/**
 * Per-session settings (0.15.0): the hooks settings plus the recipe's permission rules (appended to any rules the
 * hooks file already has, without duplicates) and, for a skip-permissions routine run, the setting that suppresses the
 * one-time "Bypass Permissions mode" warning (a dialog nobody would answer). Returns null when nothing is added - the
 * session then uses the hooks file itself.
 */
export function sessionSettings(hooks: any, r: Pick<Recipe, 'permissions' | 'skipPermissions'> & { routine?: unknown; autoCompactWindow?: number | null }, projectMcp: string[] = []): any | null {
  const allow = (r.permissions?.allow || []).map(x => x.trim()).filter(Boolean);
  const deny = (r.permissions?.deny || []).map(x => x.trim()).filter(Boolean);
  const mcp = r.routine && projectMcp.length ? projectMcpChoice(projectMcp, allow, deny, !!r.skipPermissions) : null;
  if (!allow.length && !deny.length && !r.skipPermissions && !mcp && !r.autoCompactWindow) return null;
  const out: any = { ...(hooks && typeof hooks === 'object' ? hooks : {}) };
  const perm: any = { ...(out.permissions && typeof out.permissions === 'object' ? out.permissions : {}) };
  const merge = (a: any, b: string[]) => [...new Set([...(Array.isArray(a) ? a : []), ...b])];
  if (allow.length) perm.allow = merge(perm.allow, allow);
  if (deny.length) perm.deny = merge(perm.deny, deny);
  if (Object.keys(perm).length) out.permissions = perm;
  if (r.skipPermissions) out.skipDangerousModePermissionPrompt = true;
  if (mcp) { out.enabledMcpjsonServers = mcp.enabled; out.disabledMcpjsonServers = mcp.disabled; }
  // 0.18.17: the role's compaction window (e.g. Jarl compacts at 250k instead of near 1M)
  if (r.autoCompactWindow) out.autoCompactWindow = r.autoCompactWindow;
  return out;
}

/**
 * Project MCP servers (`<cwd>/.mcp.json`) of a routine run (0.15.5): an interactive Claude Code session asks once per
 * project whether to use them - a dialog nobody answers in an unattended run (the old `claude -p` runs never asked). The
 * per-session settings decide instead: a server is enabled when an allow rule names its tools (`mcp__<name>__...`, or
 * every server with skip-permissions) and no deny rule blocks it as a whole (`mcp__<name>` / `mcp__<name>__*`); all
 * others are disabled, so an unused server (e.g. one that can send e-mail) never even starts.
 */
export function projectMcpChoice(servers: string[], allow: string[], deny: string[], all = false): { enabled: string[]; disabled: string[] } {
  const enabled: string[] = [], disabled: string[] = [];
  for (const n of servers) {
    const p = `mcp__${n}`;
    const blocked = deny.some(d => d === p || d === `${p}__*`);
    const named = all || allow.some(a => a === p || a.startsWith(`${p}__`));
    (named && !blocked ? enabled : disabled).push(n);
  }
  return { enabled, disabled };
}

export interface BuildOpts {
  prepareSkills?: (recipe: Recipe, args: string[]) => void;
  claudePath: string; settingsPath: string; rolesDir: string; resume: boolean;
  /** 0.16.29: armory roles delivered to the node (<stateDir>/armory/roles); missing = built-in roles only */
  armoryRolesDir?: string | null;
  /** default role mode when the recipe has none (agent.json "roleMode", default append) */
  roleMode?: RoleMode;
  /** whether the role has ROLE.md (append mode); missing = assume it has */
  hasRolePrompt?: (role: string) => boolean;
  /** 0.23.0 (feature role-skill-refs): what the session in `cwd` sees already, so a role skill is loaded only once */
  roleSkills?: (cwd: string) => RoleSkillContext | null;
}

/** claude arguments (without env) from a recipe. resume=true -> --resume <id>, otherwise --session-id <id>. */
export function buildClaudeArgs(r: Recipe, o: BuildOpts): string[] {
  if (!r.sessionId) throw new Error('recipe.sessionId required');
  const a: string[] = [];
  if (o.resume) a.push('--resume', r.sessionId); else a.push('--session-id', r.sessionId);
  a.push('--settings', o.settingsPath);
  if (r.role) a.push(...roleArgs(r.role, { builtin: o.rolesDir, armory: o.armoryRolesDir ?? null }, r.roleMode || o.roleMode || 'append', o.hasRolePrompt ? o.hasRolePrompt(r.role) : true, undefined, o.roleSkills ? o.roleSkills(r.cwd) : null));
  o.prepareSkills?.(r, a);
  if (r.model) a.push('--model', r.model);
  if (r.effort) a.push('--effort', r.effort);
  // a skip-permissions routine run: the flag alone (it is the bypass mode; a --permission-mode next to it would compete)
  if (r.skipPermissions) a.push('--dangerously-skip-permissions');
  else if (r.permissionMode) a.push('--permission-mode', r.permissionMode === 'default' ? 'manual' : r.permissionMode);
  if (r.workerMcp) a.push('--mcp-config', r.workerMcp);
  a.push('--name', r.name);
  if (r.remoteControl) a.push('--remote-control');
  for (const x of o.resume ? withoutSessionFlags(r.extraArgs || []) : r.extraArgs || []) a.push(x);
  return a;
}

/**
 * 0.18.22: flags that pick the conversation (`--resume X`, `--continue`, `--fork-session`, `--session-id X`) belong to
 * the start that created the session (e.g. `create -- --resume X --fork-session` forks X into the new session). A
 * restart resumes the session's own id; with the old flags left in the recipe the command had two --resume and the
 * session ended instead of resuming (19.11.2026). Dropped when resuming.
 */
export function withoutSessionFlags(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (/^(--resume|-r|--session-id)=/.test(x) || x === '--fork-session' || x === '--continue' || x === '-c') continue;
    if (x === '--resume' || x === '-r' || x === '--session-id') { if (i + 1 < args.length && !args[i + 1].startsWith('-')) i++; continue; }
    out.push(x);
  }
  return out;
}

/**
 * Full line typed into the pane shell: always without CLAUDE_CODE_OAUTH_TOKEN (otherwise Remote Control is lost); a
 * routine run's environment (0.15.1) follows as `K=V` operands of env(1) - each one shell-quoted as a whole, so values
 * with spaces, quotes or `$` reach the process literally (no expansion).
 */
/**
 * environment every Claude Code session gets before the recipe's own (0.28.3); empty since 0.28.9: the
 * `CLAUDE_CODE_THINKING_DISPLAY_UPDATES=0` it set did not stop the API from replacing text between tool calls with an
 * encrypted `narration` block, it only dropped the one-line summary that block carries in the "updates" display
 */
export const SESSION_ENV: Readonly<Record<string, string>> = Object.freeze({});

export function buildCommand(r: Recipe, o: BuildOpts): string {
  // 0.24.0: the profile's config dir (its own login); the default profile never sets one (its Keychain item is keyed by
  // the variable's absence) and drops one the agent may have inherited
  // 0.28.9: no CLAUDE_CODE_THINKING_DISPLAY_UPDATES=0 any more. The API decides by itself which text between tool calls
  // becomes a `narration` thinking block (full text neither on the screen nor in the transcript), with or without a
  // thinking display in the request; in Claude Code's default "updates" display that block at least carries a one-line
  // summary, with the variable set it is empty. A recipe's env may still set it.
  const env = Object.entries({ ...SESSION_ENV, ...(r.env || {}), ...profileEnv(r.profile, 'claude') }).map(([k, v]) => `${k}=${v}`);
  return ['env', '-u', 'CLAUDE_CODE_OAUTH_TOKEN', '-u', 'CLAUDE_CONFIG_DIR', ...env, o.claudePath, ...buildClaudeArgs(r, o)].map(shQuote).join(' ');
}

export function tmuxNameFor(name: string): string {
  const slug = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0142/g, 'l')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'session';
  return slug.startsWith('longhall-') ? slug : `longhall-${slug}`;
}
