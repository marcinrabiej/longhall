// 0.27.0: the agents a project repository carries for Claude Code (<checkout>/.claude/agents/<name>.md), for
// "Import from a project" and "Connect to library" (contract A7). Read-only: armory.projectAgents.list {project?, paths?}
// lists them with the canon library hash (filesHash of AGENT.md), armory.projectAgents.read {project, name} returns the
// file as AGENT.md. `project` is a checkout path (~/... or absolute) or a project id (the normalized origin remote, as
// the hub's registry names it); without it every known checkout of this machine is listed (the configured folders and
// the projects Claude Code knows that are git checkouts inside the home directory).
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { homeShort, frontmatter, validName } from './util.mjs';
import { readText } from './fsops.mjs';
import { filesHash } from './model.mjs';
import { agentCanonFiles, projectAgentDir } from './agentfmt.mjs';
import { projectDir } from './projskills.mjs';
import { knownProjects, type NodeCtx } from './inventory.mjs';
import { remoteIdSync } from '../repos.mjs';

export const PROJECT_AGENTS_REL = projectAgentDir('claude');
const MAX_AGENT_FILE = 1 << 20;
/** ~/... for a path under HOME (also under its real path: checkouts are real paths) */
const hs = (ctx: NodeCtx, p: string) => { let h = ctx.home; try { h = realpathSync(ctx.home); } catch {} return homeShort(h, homeShort(ctx.home, p)); };

export interface ProjectAgent { project: string | null; checkout: string; name: string; description: string | null; path: string; hash: string }

/** Real paths of the git checkouts this machine knows (configured folders, Claude Code projects), inside HOME. */
function knownCheckouts(ctx: NodeCtx): string[] {
  let cj: any = {};
  try { cj = JSON.parse(readFileSync(ctx.claudeJson || join(ctx.home, '.claude.json'), 'utf8')); } catch {}
  const out: string[] = [];
  for (const p of knownProjects(ctx, cj)) {
    try { const r = projectDir(ctx, p.path); if (!out.includes(r)) out.push(r); } catch { /* not a checkout */ }
  }
  return out;
}

/** The checkouts a `project` names: a path (one checkout) or a project id (every known checkout of it). */
function checkoutsOf(ctx: NodeCtx, project: unknown): string[] {
  if (project === undefined || project === null || project === '') return knownCheckouts(ctx);
  if (typeof project !== 'string') throw new Error('project: a checkout path or a project id');
  if (project.startsWith('/') || project.startsWith('~')) return [projectDir(ctx, project)];
  const all = knownCheckouts(ctx).filter(d => remoteIdSync(d) === project);
  if (!all.length) throw new Error(`project: no checkout of ${project} on this machine`);
  return all;
}

/** An agent file of a checkout as text: a real file (not a link) of at most 1 MiB, null otherwise. */
function agentText(file: string): string | null {
  try { const st = lstatSync(file); if (!st.isFile() || st.size > MAX_AGENT_FILE) return null; } catch { return null; }
  return readText(file);
}

function listIn(ctx: NodeCtx, dir: string): ProjectAgent[] {
  const folder = join(dir, PROJECT_AGENTS_REL);
  let names: string[] = [];
  try { if (!lstatSync(folder).isDirectory()) return []; names = readdirSync(folder).sort(); } catch { return []; }
  const project = remoteIdSync(dir);
  const out: ProjectAgent[] = [];
  for (const f of names) {
    if (!f.endsWith('.md')) continue;
    const name = f.slice(0, -3);
    if (!validName(name)) continue;
    const text = agentText(join(folder, f));
    if (text === null) continue;
    const fm = frontmatter(text);
    out.push({ project, checkout: hs(ctx, dir), name, description: fm.description ? fm.description.slice(0, 400) : null, path: hs(ctx, join(folder, f)), hash: filesHash(agentCanonFiles(text)) });
  }
  return out;
}

/** armory.projectAgents.list {project?, paths?}: the Claude Code agents of the checkouts (read-only). */
export function listProjectAgents(ctx: NodeCtx, p: { project?: unknown; paths?: unknown }) {
  const dirs = Array.isArray(p?.paths) ? p.paths.map(String).slice(0, 200).flatMap(x => { try { return [projectDir(ctx, x)]; } catch { return []; } }) : checkoutsOf(ctx, p?.project);
  const agents: ProjectAgent[] = [];
  for (const d of [...new Set(dirs)]) agents.push(...listIn(ctx, d));
  return { node: ctx.name, agents };
}

/** armory.projectAgents.read {project, name}: one agent of a checkout as the library canon (AGENT.md). */
export function readProjectAgent(ctx: NodeCtx, p: { project?: unknown; name?: unknown }) {
  if (!validName(p?.name)) throw new Error('name: an agent name (letters, digits, . _ -)');
  const name = p.name;
  if (p.project === undefined || p.project === null || p.project === '') throw new Error('project: a checkout path or a project id');
  const dirs = checkoutsOf(ctx, p.project);
  for (const dir of dirs) {
    const file = join(dir, PROJECT_AGENTS_REL, `${name}.md`);
    if (!existsSync(file)) continue;
    const text = agentText(file);
    if (text === null) throw new Error(`${hs(ctx, file)} is not a regular file of at most 1 MiB`);
    const files = agentCanonFiles(text).map(f => ({ ...f, size: Buffer.byteLength(f.content) }));
    return { node: ctx.name, project: remoteIdSync(dir), checkout: hs(ctx, dir), name, path: hs(ctx, file), files, hash: filesHash(files) };
  }
  throw new Error(`no agent ${name} in ${dirs.map(d => `${hs(ctx, d)}/${PROJECT_AGENTS_REL}`).join(', ')}`);
}

