// Antigravity adapter (Google Antigravity app / IDE / CLI), paths from the official docs:
// - global rules: ~/.gemini/GEMINI.md (always-on, no frontmatter; also ~/.gemini/AGENTS.md and ~/.gemini/config/*.md
//   in the app and CLI) - https://antigravity.google/docs/rules
// - global skills: ~/.gemini/config/skills/<skill>/SKILL.md, the same in the app, CLI and IDE (the IDE also reads the
//   legacy ~/.gemini/antigravity/skills/) - https://antigravity.google/docs/skills
// - MCP servers: ~/.gemini/config/mcp_config.json ({"mcpServers": {...}}, stdio `command`/`args`/`env`, remote
//   `serverUrl` + `headers`, streamable HTTP only); workspace servers in <workspace>/.agents/mcp_config.json; OAuth
//   tokens in ~/.gemini/antigravity/mcp_oauth_tokens.json (never read) - https://antigravity.google/docs/mcp
// The IDE's old ~/.gemini/antigravity/mcp_config.json is a symlink to the config file after Antigravity's own
// migration; the inventory reports it when it is a separate file. Built-in skills under
// ~/.gemini/antigravity/builtin/skills are never touched (their names are reserved).
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { toolMeta } from '../toolmeta.mjs';
import { NodeToolAdapter, jsonMcp, jsonMcpWrite, showJson, skillNames } from './adapter.mjs';
import type { NodeCtx } from '../inventory.mjs';

const home = (ctx: NodeCtx) => ctx.geminiDir || join(ctx.home, '.gemini');
const APPS = ['/Applications/Antigravity.app'];
// Antigravity CLI (`agy`, also on Linux servers): the official installer puts the binary in ~/.local/bin, and the CLI
// keeps its own settings in ~/.gemini/antigravity-cli - https://antigravity.google/docs/getting-started?tab=cli
const cliBins = (ctx: NodeCtx) => ctx.agyBins || [join(ctx.home, '.local', 'bin', 'agy')];

export const antigravity: NodeToolAdapter = {
  id: 'antigravity',
  meta: toolMeta('antigravity'),
  home,
  rulesPath: ctx => join(home(ctx), 'GEMINI.md'),
  rulesBackupRel: '.gemini/GEMINI.md',
  skillsDir: ctx => join(home(ctx), 'config', 'skills'),
  skillsBackupRel: '.gemini/config/skills',
  // 0.27.0: user-level agents go into Longhall's own Antigravity plugin (installAgyPlugin writes only its own files
  // there and never removes the agents/ folder)
  agentsDir: ctx => join(home(ctx), 'config', 'plugins', 'longhall', 'agents'),
  agentsBackupRel: '.gemini/config/plugins/longhall/agents',
  builtinSkills: ctx => skillNames(join(home(ctx), 'antigravity', 'builtin', 'skills')),
  detect(ctx) {
    const app = (ctx.antigravityApps || APPS).find(p => existsSync(p)) || null;
    const cli = cliBins(ctx).find(p => existsSync(p)) || null;
    const data = existsSync(join(home(ctx), 'antigravity')) || existsSync(join(home(ctx), 'antigravity-cli')) || existsSync(join(home(ctx), 'config'));
    const detail = app && cli ? `${app} + CLI ${cli}` : app ? app : cli ? `Antigravity CLI ${cli}` : data ? 'Antigravity data in ~/.gemini (no app bundle or agy binary found)' : 'Antigravity not found (no Antigravity.app, no agy CLI, no ~/.gemini/antigravity)';
    return { installed: !!app || !!cli || data, detail, home: home(ctx), homeExists: existsSync(home(ctx)) };
  },
  mcp: {
    path: ctx => join(home(ctx), 'config', 'mcp_config.json'),
    backupRel: '.gemini/config/mcp_config.json',
    read: jsonMcp,
    write: jsonMcpWrite,
    show: showJson,
  },
  projectMcp(_ctx, projects) {
    const out: { project: string; path: string; servers: Record<string, any>; error?: string }[] = [];
    for (const p of projects) {
      const path = join(p, '.agents', 'mcp_config.json');
      if (!existsSync(path)) continue;
      let t: string | null = null;
      try { t = readFileSync(path, 'utf8'); } catch {}
      const r = jsonMcp(t);
      out.push({ project: p, path, servers: r.servers, ...(r.ok ? {} : { error: r.error }) });
    }
    return out;
  },
  inventoryExtra(ctx) {
    const legacy = join(home(ctx), 'antigravity', 'mcp_config.json');
    let legacyMcp: any = { path: legacy, exists: false };
    try {
      const st = lstatSync(legacy);
      legacyMcp = st.isSymbolicLink() ? { path: legacy, exists: true, symlink: readlinkSync(legacy) } : { path: legacy, exists: true, symlink: null, servers: Object.keys(jsonMcp(readFileSync(legacy, 'utf8')).servers) };
    } catch {}
    const legacySkillsDir = join(home(ctx), 'antigravity', 'skills');
    return {
      legacyMcp,
      legacySkills: { path: legacySkillsDir, names: skillNames(legacySkillsDir) },
      builtinSkills: { path: join(home(ctx), 'antigravity', 'builtin', 'skills'), names: skillNames(join(home(ctx), 'antigravity', 'builtin', 'skills')) },
      note: 'Antigravity reads ~/.gemini/GEMINI.md (global rules), ~/.gemini/config/skills and ~/.gemini/config/mcp_config.json; OAuth token files in ~/.gemini are never read.',
    };
  },
};
