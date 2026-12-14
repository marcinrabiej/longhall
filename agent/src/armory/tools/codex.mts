// Codex adapter: ~/.codex/AGENTS.md, ~/.codex/skills (built-in skills never touched), MCP servers in
// ~/.codex/config.toml as [mcp_servers.<name>] tables, edited surgically (toml.mts); auth.json is never read.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { toolMeta } from '../toolmeta.mjs';
import { parseToml, editMcpServers, renderServer } from '../toml.mjs';
import { NodeToolAdapter, McpRead } from './adapter.mjs';
import type { NodeCtx } from '../inventory.mjs';

const home = (ctx: NodeCtx) => ctx.codexDir || join(ctx.home, '.codex');

/**
 * 0.19.1: ~/.agents/skills is a link to ~/.claude/skills, so Codex already reads every Claude Code skill there. A second
 * copy in ~/.codex/skills would be listed twice: Codex does not merge skills of the same name from different roots.
 */
export function codexReadsClaudeSkills(ctx: NodeCtx): boolean {
  try { return realpathSync(join(ctx.home, '.agents', 'skills')) === realpathSync(join(ctx.claudeDir, 'skills')); } catch { return false; }
}

export function tomlMcp(text: string | null): McpRead {
  if (text === null || !text.trim()) return { ok: true, servers: {} };
  try {
    const v = parseToml(text).value.mcp_servers;
    return { ok: true, servers: v && typeof v === 'object' && !Array.isArray(v) ? v : {} };
  } catch (e: any) { return { ok: false, error: e.message, servers: {} }; }
}

export const codex: NodeToolAdapter = {
  id: 'codex',
  meta: toolMeta('codex'),
  home,
  rulesPath: ctx => join(home(ctx), 'AGENTS.md'),
  rulesBackupRel: '.codex/AGENTS.md',
  skillsDir: ctx => join(home(ctx), 'skills'),
  skillsBackupRel: '.codex/skills',
  agentsDir: ctx => join(home(ctx), 'agents'),
  agentsBackupRel: '.codex/agents',
  builtinSkills: () => toolMeta('codex').builtinSkills,
  detect: ctx => ({ installed: existsSync(home(ctx)), detail: existsSync(home(ctx)) ? null : 'no ~/.codex on this node', home: home(ctx), homeExists: existsSync(home(ctx)) }),
  mcp: {
    path: ctx => join(home(ctx), 'config.toml'),
    backupRel: '.codex/config.toml',
    read: tomlMcp,
    write: editMcpServers,
    show: (name, native) => renderServer(name, native).join('\n') + '\n',
  },
  projectMcp(_ctx, projects) {
    const out: { project: string; path: string; servers: Record<string, any>; error?: string }[] = [];
    for (const p of projects) {
      const path = join(p, '.codex', 'config.toml');
      if (!existsSync(path)) continue;
      let t: string | null = null;
      try { t = readFileSync(path, 'utf8'); } catch {}
      const r = tomlMcp(t);
      if (Object.keys(r.servers).length || !r.ok) out.push({ project: p, path, servers: r.servers, ...(r.ok ? {} : { error: r.error }) });
    }
    return out;
  },
  // 0.23.0: whether ~/.agents/skills is the Claude Code skills folder (Codex then reads every Claude skill too)
  inventoryExtra: (ctx: NodeCtx) => ({ readsClaudeSkills: codexReadsClaudeSkills(ctx) }),
};
