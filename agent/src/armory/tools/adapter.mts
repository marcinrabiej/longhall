// The common interface of a tool adapter (0.12.0). Adding a tool = one module implementing NodeToolAdapter plus its
// entry in TOOL_META (toolmeta.mts): where its rules file, skills and MCP config live on a node, how its MCP config is
// read, written and translated from the canon, what the read-only inventory shows, and how the tool is detected.
import { existsSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ToolMeta, ToolId } from '../toolmeta.mjs';
import { serializeJson } from '../util.mjs';
import type { NodeCtx } from '../inventory.mjs';

export interface ToolDetection { installed: boolean; detail: string | null; home: string; homeExists: boolean }

export interface McpRead { ok: boolean; error?: string; servers: Record<string, any> }

export interface NodeToolAdapter {
  meta: ToolMeta;
  id: ToolId;
  /** the tool's own home directory on the node (~/.claude, ~/.codex, ~/.gemini) */
  home(ctx: NodeCtx): string;
  /** user-level rules file Longhall generates from the layers */
  rulesPath(ctx: NodeCtx): string;
  rulesBackupRel: string;
  /** global skills directory */
  skillsDir(ctx: NodeCtx): string;
  skillsBackupRel: string;
  /** 0.27.0: user-level agents (custom subagents) folder: one file per agent (agentfmt.AGENT_DIRS) */
  agentsDir(ctx: NodeCtx): string;
  agentsBackupRel: string;
  /** skill names that belong to the tool itself (static + found on the node): never written, adopted or removed */
  builtinSkills(ctx: NodeCtx): string[];
  detect(ctx: NodeCtx): ToolDetection;
  mcp: {
    /** the user-scope MCP config file Longhall edits */
    path(ctx: NodeCtx): string;
    backupRel: string;
    read(text: string | null): McpRead;
    /** applies edits (native object = set, null = remove) to the file text; everything else in the file stays */
    write(text: string | null, edits: { name: string; native: any | null }[]): { text: string; errors: string[] };
    /** display text of one server object (already redacted) the way the file shows it */
    show(name: string, native: any): string;
  };
  /** project-scoped MCP configs this tool reads (inventory only, read-only) */
  projectMcp(ctx: NodeCtx, projects: string[]): { project: string; path: string; servers: Record<string, any>; error?: string }[];
  /** extra read-only facts for the inventory (legacy paths, notes) */
  inventoryExtra(ctx: NodeCtx): Record<string, any>;
}

/** JSON config with a top-level `mcpServers` object (Claude Code ~/.claude.json, Antigravity mcp_config.json). */
export function jsonMcp(text: string | null): McpRead {
  if (text === null || !text.trim()) return { ok: true, servers: {} };
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, error: 'not a JSON object', servers: {} };
    const s = j.mcpServers;
    return { ok: true, servers: s && typeof s === 'object' && !Array.isArray(s) ? s : {} };
  } catch (e: any) { return { ok: false, error: `invalid JSON: ${e.message}`, servers: {} }; }
}

/** Surgical edit of `mcpServers.<name>` in a JSON file: other keys, key order and indentation stay. */
export function jsonMcpWrite(text: string | null, edits: { name: string; native: any | null }[]): { text: string; errors: string[] } {
  let j: any = {};
  if (text !== null && text.trim()) j = JSON.parse(text);
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('not a JSON object');
  if (edits.some(e => e.native) && (!j.mcpServers || typeof j.mcpServers !== 'object')) j.mcpServers = {};
  for (const e of edits) {
    if (e.native) j.mcpServers[e.name] = e.native;
    else if (j.mcpServers && typeof j.mcpServers === 'object') delete j.mcpServers[e.name];
  }
  return { text: serializeJson(j, text && text.trim() ? text : null), errors: [] };
}

export const showJson = (name: string, native: any) => JSON.stringify({ [name]: native }, null, 2) + '\n';

/** Skill directory names in a directory (with SKILL.md). */
export function skillNames(dir: string): string[] {
  try { return readdirSync(dir).filter(n => { try { return statSync(join(dir, n)).isDirectory() && existsSync(join(dir, n, 'SKILL.md')); } catch { return false; } }).sort(); } catch { return []; }
}

/** Real path of an existing file (so a symlinked config stays a symlink when Longhall writes it). */
export function realFile(p: string): string { try { return realpathSync(p); } catch { return p; } }
