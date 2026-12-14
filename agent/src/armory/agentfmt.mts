// 0.27.0: armory agents (custom subagents). The canon is a Claude Code subagent file (agents/<name>/AGENT.md: YAML
// frontmatter name, description, optional tools, model, color; the body is the prompt). Longhall translates it for the
// other tools: Codex reads TOML agents (~/.codex/agents/<name>.toml, <repo>/.codex/agents/<name>.toml), Antigravity
// reads Markdown agents (plugin agents/<name>.md, <workspace>/.agents/agents/<name>.md) with its own tool names.
// Pure functions only: the hub renders (computeDesired, repo branches, previews), agents write what they are given.

import { frontmatter, sha256 } from './util.mjs';
import type { ToolId } from './toolmeta.mjs';

/** The canon file of an armory agent and its optional armory-side metadata (never distributed). */
export const AGENT_FILE = 'AGENT.md';
export const AGENT_META_FILE = 'longhall.json';
/** The agent flag (agent/src/server.mts FEATURES): agents in DesiredTool.agents, project places and repo branches. */
export const LIBRARY_AGENTS_FEATURE = 'library-agents';

/** Where each tool reads user-level agents (relative to the user's home) and project agents (relative to the checkout). */
export const AGENT_DIRS: Record<ToolId, { user: string; project: string; ext: '.md' | '.toml' }> = {
  claude: { user: '.claude/agents', project: '.claude/agents', ext: '.md' },
  codex: { user: '.codex/agents', project: '.codex/agents', ext: '.toml' },
  // Antigravity has no documented standalone user folder: user-level agents go into Longhall's own plugin
  antigravity: { user: '.gemini/config/plugins/longhall/agents', project: '.agents/agents', ext: '.md' },
};
export type ProjectAgentDir = '.claude/agents' | '.codex/agents' | '.agents/agents';
export const projectAgentDir = (tool: ToolId) => AGENT_DIRS[tool].project as ProjectAgentDir;
export const agentFileName = (tool: ToolId, name: string) => `${name}${AGENT_DIRS[tool].ext}`;

/** Deploy item ids of an agent in one tool (preview, drift, pending): agent:<n>, codex-agent:<n>, antigravity-agent:<n>. */
export const AGENT_ITEM_PREFIX: Record<ToolId, string> = { claude: 'agent:', codex: 'codex-agent:', antigravity: 'antigravity-agent:' };
export const AGENT_ITEM_KIND: Record<ToolId, string> = { claude: 'agent', codex: 'codexAgent', antigravity: 'antigravityAgent' };
export const agentItem = (tool: ToolId, name: string) => `${AGENT_ITEM_PREFIX[tool]}${name}`;
export function parseAgentItem(item: string): { tool: ToolId; name: string } | null {
  for (const [tool, p] of Object.entries(AGENT_ITEM_PREFIX) as [ToolId, string][]) if (item.startsWith(p) && item.length > p.length) return { tool, name: item.slice(p.length) };
  return null;
}

/** 0.27.0: the repo-mode marker for agents (next to the Claude Code agents): {version: 1, agents: {<name>: {section, name, hash}}}. */
export const REPO_AGENT_MARKER = '.claude/agents/.library.json';

/** Antigravity's own agents: an armory agent with one of these names is not delivered to Antigravity. */
export const ANTIGRAVITY_BUILTIN_AGENTS = ['self', 'browser', 'research', 'deepagent', 'review-agent'];
/** Claude Code tool -> Antigravity tools (agy's migrate-agent-settings recipe); unknown tools are dropped. */
export const ANTIGRAVITY_TOOL_MAP: Record<string, string[]> = {
  Read: ['read_file'], Glob: ['read_file'], Grep: ['read_file'], LS: ['read_file'],
  Edit: ['edit_file'], MultiEdit: ['edit_file'], NotebookEdit: ['edit_file'],
  Write: ['write_file'],
  Bash: ['run_command', 'manage_task'],
  WebSearch: ['search_web'], WebFetch: ['search_web'],
};
/** An agent without `tools` gets every tool in Claude Code; in Antigravity an omitted list is a small read-only set. */
export const ANTIGRAVITY_ALL_TOOLS = ['read_file', 'edit_file', 'write_file', 'run_command', 'manage_task', 'search_web'];
export const ANTIGRAVITY_MODELS = ['inherit', 'flash', 'pro'];

export interface ParsedAgent {
  name: string | null;
  description: string | null;
  /** Claude Code tool names (null = not set: every tool) */
  tools: string[] | null;
  model: string | null;
  color: string | null;
  /** the prompt (everything after the frontmatter), trimmed at both ends */
  body: string;
  errors: string[];
}

const fmBlock = (text: string) => /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);

/** Reads an AGENT.md (Claude Code subagent format). `errors` lists what makes it unusable. */
export function parseAgent(text: string): ParsedAgent {
  const errors: string[] = [];
  const m = fmBlock(text);
  if (!m) return { name: null, description: null, tools: null, model: null, color: null, body: text.trim(), errors: ['AGENT.md needs a frontmatter block (--- name, description ---)'] };
  const fm = frontmatter(text);
  const name = fm.name?.trim() || null;
  const description = fm.description?.trim() || null;
  if (!name) errors.push('AGENT.md: "name" is missing in the frontmatter');
  if (!description) errors.push('AGENT.md: "description" is missing in the frontmatter');
  let tools: string[] | null = null;
  if (fm.tools !== undefined && fm.tools.trim() !== '') {
    const raw = fm.tools.trim().replace(/^\[|\]$/g, '');
    tools = raw.split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  }
  const body = text.slice(m[0].length).trim();
  if (!body) errors.push('AGENT.md: the prompt (text after the frontmatter) is empty');
  return { name, description, tools, model: fm.model?.trim() || null, color: fm.color?.trim() || null, body, errors };
}

/** Problems of an armory agent folder (files, frontmatter, metadata); [] = deliverable. */
export function agentErrors(folder: string, files: { path: string; content: string }[], meta: any): string[] {
  const errs: string[] = [];
  for (const f of files) if (f.path !== AGENT_FILE && f.path !== AGENT_META_FILE) errs.push(`agents/${folder}/${f.path}: an agent holds only ${AGENT_FILE} and ${AGENT_META_FILE}`);
  const md = files.find(f => f.path === AGENT_FILE);
  if (!md) return [...errs, `agents/${folder}: no ${AGENT_FILE}`];
  const p = parseAgent(md.content);
  errs.push(...p.errors.map(e => `agents/${folder}/${e}`));
  if (p.name && p.name !== folder) errs.push(`agents/${folder}/AGENT.md: name "${p.name}" must be the folder name "${folder}"`);
  if (meta && typeof meta === 'object') {
    const ag = meta.antigravity;
    if (ag?.model !== undefined && !ANTIGRAVITY_MODELS.includes(ag.model)) errs.push(`agents/${folder}/longhall.json: antigravity.model must be one of ${ANTIGRAVITY_MODELS.join(', ')}`);
    if (ag?.tools !== undefined && (!Array.isArray(ag.tools) || ag.tools.some((t: any) => typeof t !== 'string' || !t))) errs.push(`agents/${folder}/longhall.json: antigravity.tools must be a list of Antigravity tool names`);
    const cx = meta.codex;
    for (const k of ['model', 'model_reasoning_effort']) if (cx?.[k] !== undefined && (typeof cx[k] !== 'string' || !cx[k])) errs.push(`agents/${folder}/longhall.json: codex.${k} must be a non-empty string`);
  }
  return errs;
}

/** Text of a TOML basic multi-line string with every character that needs it escaped. */
function tomlMultiline(s: string): string {
  const esc = s.replace(/\\/g, '\\\\').replace(/"""/g, '""\\"').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  // a closing quote right before the delimiter would merge with it
  return `"""\n${esc.endsWith('"') ? esc.slice(0, -1) + '\\"' : esc}"""`;
}
const tomlString = (s: string) => JSON.stringify(s);
const yamlString = (s: string) => JSON.stringify(s);

export interface RenderedAgent { tool: ToolId; file: string; content: string; contentHash: string }
export type RenderResult = RenderedAgent | { tool: ToolId; error: string };

/**
 * One armory agent as one tool reads it. `source` names the origin in the generated header ("<section>/<name>").
 * Claude Code gets AGENT.md unchanged; Codex a TOML agent; Antigravity a Markdown agent with mapped tools.
 */
export function renderAgent(tool: ToolId, name: string, agentMd: string, meta: any, source: string): RenderResult {
  const p = parseAgent(agentMd);
  if (p.errors.length) return { tool, error: p.errors.join('; ') };
  const file = agentFileName(tool, name);
  const done = (content: string): RenderedAgent => ({ tool, file, content, contentHash: sha256(content) });
  if (tool === 'claude') return done(agentMd);
  const header = `Generated by Longhall from the armory agent ${source} - edit it there (Armory > Library), not here.`;
  if (tool === 'codex') {
    const lines = [`# ${header}`, `name = ${tomlString(name)}`, `description = ${tomlString(p.description!)}`];
    if (meta?.codex?.model) lines.push(`model = ${tomlString(meta.codex.model)}`);
    if (meta?.codex?.model_reasoning_effort) lines.push(`model_reasoning_effort = ${tomlString(meta.codex.model_reasoning_effort)}`);
    lines.push(`developer_instructions = ${tomlMultiline(p.body + '\n')}`);
    return done(lines.join('\n') + '\n');
  }
  // antigravity
  if (ANTIGRAVITY_BUILTIN_AGENTS.includes(name)) return { tool, error: `"${name}" is an Antigravity built-in agent name - rename the agent to deliver it to Antigravity` };
  let tools: string[];
  if (Array.isArray(meta?.antigravity?.tools)) tools = meta.antigravity.tools;
  else if (p.tools === null) tools = ANTIGRAVITY_ALL_TOOLS;
  else tools = [...new Set(p.tools.flatMap(t => ANTIGRAVITY_TOOL_MAP[t] || []))];
  const fm = [`# ${header}`, `name: ${yamlString(name)}`, `description: ${yamlString(p.description!)}`, 'subagent: true', 'mainAgent: false', `tools: [${tools.join(', ')}]`];
  if (meta?.antigravity?.model) fm.push(`model: ${meta.antigravity.model}`);
  const body = /^#\s/.test(p.body) ? p.body : `# ${name}\n\n${p.body}`;
  return done(`---\n${fm.join('\n')}\n---\n\n${body}\n`);
}

/** The canon hash of an agent as the library computes it (filesHash of AGENT.md alone), from the file text. */
export function agentCanonFiles(agentMd: string) { return [{ path: AGENT_FILE, content: agentMd, encoding: 'utf8' as const }]; }
