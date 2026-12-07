// Tool metadata (0.12.0): every tool Longhall manages from the one armory canon - its user-level rules file, its global
// skills directory, its MCP config and the item ids / kinds its changes carry. Pure data (no node:fs), shared by the
// agent, the server and the panel (through the overview). The node-side behaviour of each tool lives in one adapter
// module under ./tools/ (paths on the node, MCP read / write / translation, inventory, detection).

export type ToolId = 'claude' | 'codex' | 'antigravity';

export interface ToolMeta {
  id: ToolId;
  label: string;
  /** user-level rules file on the node (display form) */
  rulesFile: string;
  /** item id and change kind of the rules file (claudeMd / codexMd / antigravityMd) */
  rulesItem: string;
  rulesKind: string;
  /** global skills directory (display form) */
  skillsDir: string;
  /** item prefix and change kind of one skill (skill: / codex-skill: / antigravity-skill:) */
  skillPrefix: string;
  skillKind: string;
  /** user-scope MCP config (display form) */
  mcpConfig: string;
  /** skill directory names of the tool itself: never written, adopted or removed (the node adds names it finds in builtin dirs) */
  builtinSkills: string[];
  /** agent protocol that supports this tool target */
  protocol: number;
  /** one line for the panel: what enrolling this tool lets Longhall write */
  enrollNote: string;
}

export const TOOL_META: ToolMeta[] = [
  {
    id: 'claude', label: 'Claude Code', rulesFile: '~/.claude/CLAUDE.md', rulesItem: 'claudeMd', rulesKind: 'claudeMd',
    skillsDir: '~/.claude/skills', skillPrefix: 'skill:', skillKind: 'skill', mcpConfig: '~/.claude.json (user scope, mcpServers)',
    builtinSkills: ['synced'], protocol: 2,
    enrollNote: '~/.claude/CLAUDE.md, the armory skills in ~/.claude/skills, Longhall keys in ~/.claude/settings.json, team settings in mapped projects and canon MCP servers in ~/.claude.json',
  },
  {
    id: 'codex', label: 'Codex', rulesFile: '~/.codex/AGENTS.md', rulesItem: 'codexMd', rulesKind: 'codexMd',
    skillsDir: '~/.codex/skills', skillPrefix: 'codex-skill:', skillKind: 'codexSkill', mcpConfig: '~/.codex/config.toml ([mcp_servers.*])',
    builtinSkills: ['.system', 'imagegen', 'openai-docs', 'review-agent', 'skill-creator', 'skill-installer'], protocol: 3,
    enrollNote: '~/.codex/AGENTS.md, the armory skills in ~/.codex/skills and canon MCP servers in ~/.codex/config.toml (everything else in config.toml, rules and auth are never written)',
  },
  {
    id: 'antigravity', label: 'Antigravity', rulesFile: '~/.gemini/GEMINI.md', rulesItem: 'antigravityMd', rulesKind: 'antigravityMd',
    skillsDir: '~/.gemini/config/skills', skillPrefix: 'antigravity-skill:', skillKind: 'antigravitySkill', mcpConfig: '~/.gemini/config/mcp_config.json',
    builtinSkills: [], protocol: 4,
    enrollNote: '~/.gemini/GEMINI.md (global rules), the armory skills in ~/.gemini/config/skills and canon MCP servers in ~/.gemini/config/mcp_config.json (Antigravity settings, plugins and OAuth tokens are never written)',
  },
];

export const TOOL_IDS: ToolId[] = TOOL_META.map(t => t.id);
export const TOOL_LABEL: Record<string, string> = Object.fromEntries(TOOL_META.map(t => [t.id, t.label]));
export const isToolId = (s: unknown): s is ToolId => typeof s === 'string' && (TOOL_IDS as string[]).includes(s);
export function toolMeta(id: string): ToolMeta {
  const t = TOOL_META.find(x => x.id === id);
  if (!t) throw new Error(`unknown tool ${id} (${TOOL_IDS.join(', ')})`);
  return t;
}

/** MCP item id of one server in one tool's config: mcp:<tool>:<name>. */
export const mcpItem = (tool: string, name: string) => `mcp:${tool}:${name}`;
export function parseMcpItem(item: string): { tool: ToolId; name: string } | null {
  const m = /^mcp:([a-z]+):(.+)$/.exec(item);
  return m && isToolId(m[1]) ? { tool: m[1], name: m[2] } : null;
}

/** Which tool and kind an item id belongs to (rules file, skill, MCP server, or a Claude Code-only item). */
export function itemTool(item: string): { tool: ToolId; kind: 'rules' | 'skill' | 'mcp' | 'other'; name?: string } {
  const mcp = parseMcpItem(item);
  if (mcp) return { tool: mcp.tool, kind: 'mcp', name: mcp.name };
  for (const t of TOOL_META) {
    if (item === t.rulesItem) return { tool: t.id, kind: 'rules' };
    if (t.id !== 'claude' && item.startsWith(t.skillPrefix)) return { tool: t.id, kind: 'skill', name: item.slice(t.skillPrefix.length) };
  }
  if (item.startsWith('skill:')) return { tool: 'claude', kind: 'skill', name: item.slice(6) };
  return { tool: 'claude', kind: 'other' };
}

/**
 * Per-item tool selection in armory metadata (skills/<name>/longhall.json, mcp/<name>.longhall.json):
 * `{"tools": {"only": ["claude"]}}` or `{"tools": {"except": ["codex", "antigravity"]}}`. No metadata = every tool.
 */
export function appliesTo(meta: any, tool: string): boolean {
  const t = meta?.tools;
  if (!t || typeof t !== 'object') return true;
  if (Array.isArray(t.only)) return t.only.includes(tool);
  if (Array.isArray(t.except)) return !t.except.includes(tool);
  return true;
}
