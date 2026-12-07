// Project skills per tool (0.18.2): what the map shows for one skill on one machine for one tool, and the plan that fills
// the gaps. Claude Code reads <project>/.claude/skills; Codex and Antigravity read <project>/.agents/skills (one folder
// for both); Antigravity also reads the folders listed in .agents/skills.json. Pure functions (unit tests).

export type Tool = 'claude' | 'codex' | 'antigravity';
export type Dir = 'claude' | 'agents';
export const TOOLS: { id: Tool; label: string; short: string; dir: Dir }[] = [
  { id: 'claude', label: 'Claude Code', short: 'Claude', dir: 'claude' },
  { id: 'codex', label: 'Codex', short: 'Codex', dir: 'agents' },
  { id: 'antigravity', label: 'Antigravity', short: 'Antigravity', dir: 'agents' },
];
export const DIR_PATH: Record<Dir, string> = { claude: '.claude/skills', agents: '.agents/skills' };
export const DIR_LABEL: Record<Dir, string> = { claude: 'Claude Code', agents: 'Codex & Antigravity' };

export interface PSkill { hash: string; description: string | null; files: number; git: string; link?: string | null }
export interface PCell {
  state: string; path: string | null; error?: string | null; skills?: Record<string, PSkill>;
  agents?: Record<string, PSkill>; agy?: { path: string; skills: Record<string, string>; error?: string | null }[];
  /** 'claude' = the whole .agents/skills is a link to .claude/skills */
  agentsFolder?: string | null;
}
/** the whole .agents/skills of that checkout is a link to .claude/skills (nothing to link, copy or remove there) */
export const folderLinked = (p: PProject, node: string) => p.cells[node]?.agentsFolder === 'claude';
export interface PProject { id: string; name: string; url: string; cells: Record<string, PCell>; skills: string[] }
export interface PMachine { name: string; status: string; unavailable: string | null; tools?: boolean }
export interface PSOverview { machines: PMachine[]; projects: PProject[] }

export const NA: Record<string, string> = { missing: 'no checkout', excluded: 'not needed here', cloning: 'cloning', moved: 'checkout moved', offline: 'offline', 'old-agent': 'needs agent 0.18', 'old agent': 'needs agent 0.18', error: 'not read' };

/** The copy of a skill in one folder of one checkout (null = not there or not readable). */
export function copyOf(p: PProject, node: string, dir: Dir, skill: string): PSkill | null {
  const c = p.cells[node];
  if (!c || c.state !== 'ok') return null;
  return (dir === 'claude' ? c.skills : c.agents)?.[skill] || null;
}

/** The version most copies of one folder have across the machines (a tie: the first machine). */
export function referenceHash(p: PProject, skill: string, machines: string[], dir: Dir = 'claude'): string | null {
  const n = new Map<string, number>();
  for (const m of machines) { const h = copyOf(p, m, dir, skill)?.hash; if (h) n.set(h, (n.get(h) || 0) + 1); }
  let best: string | null = null, max = 0;
  for (const m of machines) { const h = copyOf(p, m, dir, skill)?.hash; if (h && n.get(h)! > max) { best = h; max = n.get(h)!; } }
  return best;
}

export type CellK = 'same' | 'linked' | 'via' | 'own' | 'differs' | 'missing' | 'na';
export interface CellState { k: CellK; title: string; git?: string; dir: Dir }

/**
 * One cell of the map: the skill for one tool on one machine.
 * - same: the folder has it, the same as on the other machines
 * - linked: .agents/skills/<name> is a link to the Claude copy (one version for every tool)
 * - via: Antigravity reads it from a folder in .agents/skills.json (e.g. .claude/skills)
 * - own: Codex / Antigravity have their own copy that differs from Claude's on that machine (on purpose), the same
 *   everywhere
 * - differs: not the same as the other machines' copies of that folder
 * - missing: a gap
 * - na: no checkout, offline, or the agent cannot read .agents/skills yet
 */
export function cellState(p: PProject, skill: string, node: string, tool: Tool, machines: string[]): CellState {
  const t = TOOLS.find(x => x.id === tool)!;
  const c = p.cells[node];
  const where = `${t.label} on ${node}`;
  if (!c || c.state !== 'ok') return { k: 'na', dir: t.dir, title: `${where}: ${NA[c?.state || 'missing'] || c?.state}${c?.error ? ` (${c.error})` : ''}` };
  if (t.dir === 'agents' && !c.agents) return { k: 'na', dir: t.dir, title: `${where}: the agent there reads only .claude/skills - update it (0.18.2) to see .agents/skills` };
  const s = copyOf(p, node, t.dir, skill);
  if (!s) {
    if (tool === 'antigravity') {
      const via = (c.agy || []).find(x => x.skills[skill]);
      if (via) return { k: 'via', dir: t.dir, title: `${where}: reads it from ${via.path} (listed in .agents/skills.json)` };
    }
    return { k: 'missing', dir: t.dir, title: `${where}: not in ${c.path}/${DIR_PATH[t.dir]} - a gap` };
  }
  if (s.link === 'claude') return { k: 'linked', dir: t.dir, git: s.git, title: c.agentsFolder === 'claude' ? `${where}: the whole ${DIR_PATH.agents} is a link to ${DIR_PATH.claude} - the same version as Claude Code` : `${where}: ${DIR_PATH.agents}/${skill} is a link to ${DIR_PATH.claude}/${skill} - the same version as Claude Code` };
  const ref = referenceHash(p, skill, machines, t.dir);
  if (ref && s.hash !== ref) return { k: 'differs', dir: t.dir, git: s.git, title: `${where}: a different version than on the other machines (${c.path}/${DIR_PATH[t.dir]}/${skill})` };
  if (t.dir === 'agents') {
    const cl = copyOf(p, node, 'claude', skill);
    if (cl && cl.hash !== s.hash) return { k: 'own', dir: t.dir, git: s.git, title: `${where}: its own version in ${DIR_PATH.agents}/${skill}, different from Claude Code's` };
  }
  return { k: 'same', dir: t.dir, git: s.git, title: `${where}: ${c.path}/${DIR_PATH[t.dir]}/${skill}` };
}

/** Machines where the project is checked out and readable (and, for .agents/skills, the agent is new enough). */
export function readyOn(p: PProject, machines: string[], dir: Dir = 'claude'): string[] {
  return machines.filter(m => p.cells[m]?.state === 'ok' && (dir === 'claude' || !!p.cells[m]?.agents));
}

export type Step =
  | { kind: 'copy'; skill: string; from: string; fromDir: Dir; node: string; dir: Dir }
  | { kind: 'link'; skill: string; node: string };

/**
 * What "Fill the gaps" does for one skill: every machine with a checkout gets
 * 1. the Claude copy (copied from the machine with the most common Claude version; when no machine has a Claude copy,
 *    from a Codex/Antigravity copy), then
 * 2. Codex and Antigravity: a link to the Claude copy when .agents/skills has nothing (one link serves both; Antigravity
 *    reading it through skills.json does not cover Codex).
 * Copies that differ are left alone (that needs a choice of version: the dialog's Sync).
 */
export function fillPlan(p: PProject, skill: string, machines: string[]): Step[] {
  const out: Step[] = [];
  const ok = readyOn(p, machines);
  const ref = referenceHash(p, skill, machines, 'claude');
  const claudeSrc = ref ? ok.find(m => copyOf(p, m, 'claude', skill)?.hash === ref) : undefined;
  const agentsRef = referenceHash(p, skill, machines, 'agents');
  const agentsSrc = agentsRef ? readyOn(p, machines, 'agents').find(m => { const s = copyOf(p, m, 'agents', skill); return s?.hash === agentsRef && s.link !== 'claude'; }) : undefined;
  for (const m of ok) {
    let hasClaude = !!copyOf(p, m, 'claude', skill);
    if (!hasClaude) {
      if (claudeSrc) out.push({ kind: 'copy', skill, from: claudeSrc, fromDir: 'claude', node: m, dir: 'claude' });
      else if (agentsSrc) out.push({ kind: 'copy', skill, from: agentsSrc, fromDir: 'agents', node: m, dir: 'claude' });
      else continue;
      hasClaude = true;
    }
    // a checkout whose whole .agents/skills is a link to .claude/skills gets the skill there with the Claude copy
    if (p.cells[m]?.agents && !copyOf(p, m, 'agents', skill) && p.cells[m]?.agentsFolder !== 'claude') out.push({ kind: 'link', skill, node: m });
  }
  return out;
}

/** The gaps of one skill: cells that are missing (Antigravity through skills.json is not a gap). */
export function gapCount(p: PProject, skill: string, machines: string[]): number {
  let n = 0;
  for (const m of machines) for (const t of TOOLS) if (cellState(p, skill, m, t.id, machines).k === 'missing') n++;
  return n;
}

export const stepText = (s: Step) => s.kind === 'link'
  ? `${s.node}: link ${DIR_PATH.agents}/${s.skill} to the Claude copy (Codex, Antigravity)`
  : `${s.node}: copy into ${DIR_PATH[s.dir]} from ${s.from}${s.fromDir !== s.dir ? ` (${DIR_PATH[s.fromDir]})` : ''}`;
