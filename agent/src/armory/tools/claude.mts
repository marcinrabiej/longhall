// Claude Code adapter: ~/.claude/CLAUDE.md, ~/.claude/skills, user-scope MCP servers in ~/.claude.json (mcpServers).
// ~/.claude.json is large and written live by Claude Code: Longhall changes only mcpServers.<name> entries it owns.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolMeta } from '../toolmeta.mjs';
import { NodeToolAdapter, jsonMcp, jsonMcpWrite, showJson } from './adapter.mjs';

export const claude: NodeToolAdapter = {
  id: 'claude',
  meta: toolMeta('claude'),
  home: ctx => ctx.claudeDir,
  rulesPath: ctx => join(ctx.claudeDir, 'CLAUDE.md'),
  rulesBackupRel: '.claude/CLAUDE.md',
  skillsDir: ctx => join(ctx.claudeDir, 'skills'),
  skillsBackupRel: '.claude/skills',
  agentsDir: ctx => join(ctx.claudeDir, 'agents'),
  agentsBackupRel: '.claude/agents',
  builtinSkills: () => ['synced'],
  detect: ctx => ({ installed: existsSync(ctx.claudeDir), detail: existsSync(ctx.claudeDir) ? null : 'no ~/.claude on this node', home: ctx.claudeDir, homeExists: existsSync(ctx.claudeDir) }),
  mcp: {
    path: ctx => ctx.claudeJson || join(ctx.home, '.claude.json'),
    backupRel: '.claude.json',
    read: jsonMcp,
    write: jsonMcpWrite,
    show: showJson,
  },
  projectMcp(ctx, projects) {
    const out: { project: string; path: string; servers: Record<string, any>; error?: string }[] = [];
    let cj: any = null;
    try { cj = JSON.parse(readFileSync(ctx.claudeJson || join(ctx.home, '.claude.json'), 'utf8')); } catch {}
    for (const p of projects) {
      const path = join(p, '.mcp.json');
      if (existsSync(path)) { const r = jsonMcp((() => { try { return readFileSync(path, 'utf8'); } catch { return null; } })()); out.push({ project: p, path, servers: r.servers, ...(r.ok ? {} : { error: r.error }) }); }
      const local = cj?.projects?.[p]?.mcpServers;
      if (local && Object.keys(local).length) out.push({ project: p, path: `~/.claude.json (local scope of ${p})`, servers: local });
    }
    return out;
  },
  inventoryExtra: () => ({}),
};
