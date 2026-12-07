// Antigravity sessions as full Longhall sessions (0.18.29): role, team MCP, decision forms. agy has no per-session flag
// for hooks or MCP servers, and `--add-dir` moves its working directory to the added folder, so one plugin in agy's
// global customization root carries them and stays inert without a session's environment:
// - hooks run only with LONGHALL_AGY_SESSION set (any other agy on the machine exits at once in `sh`, without node);
// - the MCP entry serves the Longhall MCP only with LONGHALL_AGY_MCP set, otherwise an empty server with no tools;
// - the per-session part is the environment of the agy process and a `--settings` file (never saved by agy).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { shQuote } from '../recipe.mjs';
import { BLOCKING_HOOK_TIMEOUT_SEC } from '../hooksjson.mjs';

export const AGY_PLUGIN = 'longhall';
/** agy namespaces a plugin's MCP server as <plugin>_<server>. */
export const AGY_MCP_SERVER = 'longhall_team';
/** Tools the hook looks at: the question form and what a role's guard checks. */
export const AGY_HOOK_TOOLS = 'ask_question|run_command|write_file|edit_file|call_mcp_tool';

export interface AgyRuntime { settingsFile: string | null; env: Record<string, string> }

/** The plugin's files (name -> content). */
export function agyPluginFiles(o: { nodePath: string; hookPath: string; mcpPath: string; root: string }): Record<string, string> {
  const hook = (ev: string) => `[ -z "$LONGHALL_AGY_SESSION" ] || exec ${shQuote(o.nodePath)} ${shQuote(o.hookPath)} ${ev}`;
  const mcp = `// Longhall MCP for the Antigravity session Longhall started; any other agy process gets a server with no tools.
if (process.env.LONGHALL_AGY_MCP) await import(${JSON.stringify(o.mcpPath)});
else {
  const { createInterface } = await import('node:readline');
  const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
  createInterface({ input: process.stdin }).on('line', l => {
    let m; try { m = JSON.parse(l); } catch { return; }
    if (m.id === undefined) return;
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'longhall-idle', version: '1' } } });
    else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [] } });
    else send({ jsonrpc: '2.0', id: m.id, result: {} });
  });
}
`;
  return {
    'plugin.json': JSON.stringify({ name: AGY_PLUGIN, displayName: 'Longhall', version: '1.0.0', description: 'Roles, team messages and decision forms for Antigravity sessions started by Longhall. Inactive in other sessions.' }, null, 2) + '\n',
    'hooks.json': JSON.stringify({ longhall: {
      PreInvocation: [{ type: 'command', command: hook('AgyPreInvocation'), timeout: 5 }],
      PreToolUse: [{ matcher: AGY_HOOK_TOOLS, hooks: [{ type: 'command', command: hook('AgyPreToolUse'), timeout: BLOCKING_HOOK_TIMEOUT_SEC }] }],
    } }, null, 2) + '\n',
    'mcp_config.json': JSON.stringify({ mcpServers: { team: { command: o.nodePath, args: [join(o.root, 'agy-mcp.mjs')] } } }, null, 2) + '\n',
    'agy-mcp.mjs': mcp,
  };
}

/** Writes the plugin when a file differs (atomically; an unchanged plugin is not touched). Returns whether it changed. */
export function installAgyPlugin(root: string, o: { nodePath: string; hookPath: string; mcpPath: string }): boolean {
  mkdirSync(root, { recursive: true });
  let changed = false;
  for (const [name, text] of Object.entries(agyPluginFiles({ ...o, root }))) {
    const p = join(root, name);
    let cur: string | null = null;
    try { cur = readFileSync(p, 'utf8'); } catch { /* new */ }
    if (cur === text) continue;
    const tmp = `${p}.tmp`;
    writeFileSync(tmp, text, { mode: 0o644 });
    renameSync(tmp, p);
    changed = true;
  }
  return changed;
}

/**
 * The `--settings` file of a session: the user's permission rules plus the given allow rules. The rules are copied
 * whole, so a session setting never drops a deny or ask rule. Unreadable user settings: no file (agy asks as usual).
 */
export function writeAgySettings(file: string, agyHome: string, allow: string[], o: { defaultMode?: boolean } = {}): string | null {
  if (!allow.length && !o.defaultMode) return null;
  // 0.18.31: agy without a saved mode starts in Auto (no `--mode default` exists); "" is its Default mode, for this session only
  const out: any = o.defaultMode ? { agentMode: '' } : {};
  if (allow.length) {
    let user: any = {}, readable = true;
    const p = join(agyHome, 'settings.json');
    if (existsSync(p)) { try { user = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch { readable = false; } }
    if (!readable && !o.defaultMode) return null;
    if (readable) {
      const perms = user?.permissions && typeof user.permissions === 'object' && !Array.isArray(user.permissions) ? user.permissions : {};
      out.permissions = { ...perms, allow: [...new Set([...(Array.isArray(perms.allow) ? perms.allow : []), ...allow])] };
    }
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(out, null, 2), { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

/** Environment and settings of one session: team MCP (worker config) or the coordinator's MCP (its token file). */
export function agyRuntimeFor(o: { sessionId: string; dir: string; agyHome: string; workerConfig?: string | null; dispatcherTokenFile?: string | null; defaultMode?: boolean }): AgyRuntime {
  const env: Record<string, string> = { LONGHALL_AGY_SESSION: o.sessionId };
  const allow: string[] = [];
  if (o.workerConfig) {
    const w = JSON.parse(readFileSync(o.workerConfig, 'utf8'))?.mcpServers?.['longhall-team']?.env || {};
    for (const k of ['LONGHALL_URL', 'LONGHALL_TOKEN_FILE', 'LONGHALL_MCP_PROFILE']) if (typeof w[k] === 'string') env[k] = w[k];
    env.LONGHALL_AGY_MCP = '1';
    allow.push(`mcp(${AGY_MCP_SERVER}/team)`);
  } else if (o.dispatcherTokenFile && existsSync(o.dispatcherTokenFile)) {
    env.LONGHALL_TOKEN_FILE = o.dispatcherTokenFile;
    env.LONGHALL_AGY_MCP = '1';
    allow.push(`mcp(${AGY_MCP_SERVER}/sessions)`); // what Claude Code's Jarl has allowed; other tools ask
  }
  return { env, settingsFile: writeAgySettings(join(o.dir, `${o.sessionId}.settings.json`), o.agyHome, allow, { defaultMode: o.defaultMode }) };
}

/** agy's ask_question arguments as the panel's question form; null when it is not a usable question. */
export function agyQuestionInput(args: any): { questions: { question: string; multiSelect: boolean; options: { label: string }[] }[] } | null {
  const qs = Array.isArray(args?.questions) ? args.questions : null;
  if (!qs?.length) return null;
  const questions = qs.filter((q: any) => typeof q?.question === 'string' && q.question.trim()).map((q: any) => ({
    question: q.question as string,
    multiSelect: q.is_multi_select === true,
    options: (Array.isArray(q.options) ? q.options : []).map((x: any) => ({ label: typeof x === 'string' ? x : String(x?.label ?? x?.text ?? '') })).filter((x: { label: string }) => x.label),
  }));
  return questions.length === qs.length ? { questions } : null;
}

/** An agy tool call in the shape Claude Code hooks get (what a role's guard reads); null for other tools. */
export function agyGuardCall(tool: string, args: any, cwd: string | null): { tool_name: string; tool_input: any; cwd: string | null } | null {
  const dir = typeof args?.Cwd === 'string' && args.Cwd ? args.Cwd : cwd;
  if (tool === 'run_command' && typeof args?.CommandLine === 'string') return { tool_name: 'Bash', tool_input: { command: args.CommandLine }, cwd: dir };
  if (tool === 'write_file' && typeof args?.Path === 'string') return { tool_name: 'Write', tool_input: { file_path: args.Path }, cwd };
  if (tool === 'edit_file' && typeof args?.Path === 'string') return { tool_name: 'Edit', tool_input: { file_path: args.Path }, cwd };
  if (tool === 'call_mcp_tool' && typeof args?.ServerName === 'string' && typeof args?.ToolName === 'string') return { tool_name: `mcp__${args.ServerName}__${args.ToolName}`, tool_input: args.Arguments ?? {}, cwd };
  return null;
}

export interface RoleToolHook { matcher: string; command: string; root: string; timeoutSec: number }

/**
 * Runs a role's PreToolUse hooks on a call. deny: the first refusal; failed: a hook could not run, so the caller makes
 * agy ask the user instead of letting the call through unchecked.
 */
export async function runRoleHooks(hooks: RoleToolHook[], call: { tool_name: string; tool_input: any; cwd: string | null }, nodePath: string): Promise<{ deny?: string; failed?: boolean }> {
  for (const h of hooks) {
    let re: RegExp;
    try { re = new RegExp(`^(?:${h.matcher || '.*'})$`); } catch { return { failed: true }; }
    if (!re.test(call.tool_name)) continue;
    const r = await new Promise<{ code: number | null; out: string }>(res => {
      const child = spawn('/bin/sh', ['-c', h.command], { cwd: call.cwd && existsSync(call.cwd) ? call.cwd : h.root, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, CLAUDE_PLUGIN_ROOT: h.root, PATH: `${dirname(nodePath)}${delimiter}${process.env.PATH || ''}` } });
      let out = '';
      const t = setTimeout(() => child.kill('SIGKILL'), h.timeoutSec * 1000);
      child.stdout.on('data', d => { out += d; });
      child.on('error', () => { clearTimeout(t); res({ code: -1, out: '' }); });
      child.on('close', code => { clearTimeout(t); res({ code, out }); });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', ...call }));
    });
    if (r.code !== 0) return { failed: true };
    if (!r.out.trim()) continue;
    try {
      const o = JSON.parse(r.out)?.hookSpecificOutput;
      if (o?.permissionDecision === 'deny') return { deny: String(o.permissionDecisionReason || 'The role does not allow this action.') };
    } catch { return { failed: true }; }
  }
  return {};
}
