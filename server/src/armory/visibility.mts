// Skill visibility (0.23.0, read-only): for every machine, tool and registered project, the skills a session there sees
// (name -> content hash). Global skills come from each machine's inventory (one list per tool; Codex also reads the
// Claude Code skills through a ~/.agents/skills link, counted once), project skills from both project skill folders
// (.claude/skills for Claude Code, .agents/skills for Codex and Antigravity, plus Antigravity's extra folders).
// A snapshot stored before a change and compared after it is the gate of a library migration: every place must see
// the same skills. A machine that is offline or too old is reported as such, never as "sees nothing".
import { TOOL_META } from '../../../agent/src/armory/toolmeta.mjs';

export interface VisibilityPlace {
  node: string;
  tool: string;
  /** project id from the registry; null = a session outside every registered project (global skills only) */
  project: string | null;
  projectName: string | null;
  /** ok, or why the place could not be read: offline, old-agent, error, or the project cell state (missing, ...) */
  state: string;
  reason: string | null;
  /** name -> hash of every skill a session there sees (null when state is not ok) */
  skills: Record<string, string> | null;
  /** names a session there gets from two folders (for example a global and a project copy) */
  duplicates: string[];
}
export interface Visibility {
  at: string;
  machines: { node: string; state: string; reason: string | null }[];
  projects: { id: string; name: string }[];
  projectsError: string | null;
  places: VisibilityPlace[];
}

type Source = [string, string][];
const list = (xs: any[] | undefined, f: (s: any) => boolean = () => true): Source => (xs || []).filter(s => s && !s.builtin && f(s)).map(s => [String(s.name), String(s.hash ?? 'unknown')]);
const rec = (o: Record<string, any> | undefined): Source => Object.entries(o || {}).map(([n, s]) => [n, String((typeof s === 'string' ? s : s?.hash) ?? 'unknown')]);

/** The global skill folders a tool reads on a machine, from its inventory; null = this agent does not say. */
function globalSources(inv: any, tool: string): Source[] | null {
  const t = inv?.tools?.[tool];
  if (!t) {
    // agents older than 0.12.0: Claude Code and Codex only
    if (tool === 'claude' && Array.isArray(inv?.skills)) return [list(inv.skills, s => s.scope === 'global')];
    if (tool === 'codex' && inv?.codex) return [list(inv.codex.skills)];
    return null;
  }
  if (tool === 'codex' && typeof t.extra?.readsClaudeSkills === 'boolean') {
    // 0.23.0 agents say whether ~/.agents/skills is the Claude Code folder: then Codex reads both folders
    const own = list(t.skills, s => !s.via);
    return t.extra.readsClaudeSkills ? [own, list(inv.tools.claude?.skills)] : [own];
  }
  return [list(t.skills)];
}

/** The project folders a tool reads in one checkout (a cell of the project skills overview); null = not known. */
function projectSources(cell: any, tool: string): Source[] | null {
  if (tool === 'claude') return [rec(cell.skills)];
  if (!cell.agents) return null; // agent older than 0.18.2: .agents/skills is not read
  const out = [rec(cell.agents)];
  if (tool === 'antigravity') for (const x of cell.agy || []) out.push(rec(x.skills));
  return out;
}

function merge(sources: Source[]): { skills: Record<string, string>; duplicates: string[] } {
  const skills: Record<string, string> = {};
  const dup = new Set<string>();
  for (const s of sources) {
    const seen = new Set<string>();
    for (const [n, h] of s) { if (seen.has(n)) continue; seen.add(n); if (n in skills) dup.add(n); skills[n] = h; }
  }
  return { skills: Object.fromEntries(Object.entries(skills).sort(([a], [b]) => a.localeCompare(b))), duplicates: [...dup].sort() };
}

const invState = (inv: any): { state: string; reason: string | null } => !inv ? { state: 'offline', reason: 'no inventory' }
  : !inv.error ? { state: 'ok', reason: null }
  : inv.code === 'OFFLINE' ? { state: 'offline', reason: inv.error }
  : inv.code === 'UNSUPPORTED' ? { state: 'old-agent', reason: inv.error }
  : { state: 'error', reason: inv.error };

/**
 * Everything a session sees per machine, tool and project. `inventories` = ArmoryService.inventoryAll().nodes,
 * `projects` = ProjectSkillsService.overview() (null with `projectsError` when it failed).
 */
export function buildVisibility(input: { nodes: string[]; inventories: Record<string, any>; projects: any | null; projectsError?: string | null; at?: string }): Visibility {
  const projects: any[] = input.projects?.projects || [];
  const places: VisibilityPlace[] = [];
  const machines: Visibility['machines'] = [];
  for (const node of input.nodes) {
    const inv = input.inventories[node];
    const ms = invState(inv);
    machines.push({ node, ...ms });
    for (const t of TOOL_META) {
      const g = ms.state === 'ok' ? globalSources(inv, t.id) : null;
      const gs = ms.state !== 'ok' ? ms : g ? { state: 'ok', reason: null } : { state: 'old-agent', reason: `the agent of ${node} does not report ${t.label} skills` };
      const base = { node, tool: t.id };
      if (gs.state === 'ok') places.push({ ...base, project: null, projectName: null, state: 'ok', reason: null, ...merge(g!) });
      else places.push({ ...base, project: null, projectName: null, ...gs, skills: null, duplicates: [] });
      for (const p of projects) {
        const pb = { ...base, project: String(p.id), projectName: p.name ?? null };
        if (gs.state !== 'ok') { places.push({ ...pb, ...gs, skills: null, duplicates: [] }); continue; }
        const cell = p.cells?.[node];
        if (!cell || cell.state !== 'ok') { places.push({ ...pb, state: cell?.state || 'missing', reason: cell?.error ?? null, skills: null, duplicates: [] }); continue; }
        const ps = projectSources(cell, t.id);
        if (!ps) { places.push({ ...pb, state: 'old-agent', reason: `the agent of ${node} does not read .agents/skills (project skills of ${t.label})`, skills: null, duplicates: [] }); continue; }
        places.push({ ...pb, state: 'ok', reason: null, ...merge([...g!, ...ps]) });
      }
    }
    if (input.projectsError) for (const t of TOOL_META) places.push({ node, tool: t.id, project: '*', projectName: null, state: 'error', reason: `project skills could not be read: ${input.projectsError}`, skills: null, duplicates: [] });
  }
  return { at: input.at || new Date().toISOString(), machines, projects: projects.map(p => ({ id: String(p.id), name: p.name })), projectsError: input.projectsError || null, places };
}

export interface VisibilityDifference { node: string; tool: string; project: string | null; name: string; kind: 'added' | 'removed' | 'changed' | 'duplicate-added' | 'duplicate-removed'; before: string | null; after: string | null }

/**
 * Differences between a snapshot and now. Places that cannot be compared (offline, old agent, no checkout, gone or
 * new) are listed in `incomparable`, never as skills that appeared or disappeared.
 */
export function compareVisibility(before: Visibility, now: Visibility) {
  const key = (p: VisibilityPlace) => `${p.node}|${p.tool}|${p.project ?? ''}`;
  const b = new Map(before.places.map(p => [key(p), p]));
  const n = new Map(now.places.map(p => [key(p), p]));
  const differences: VisibilityDifference[] = [];
  const incomparable: { node: string; tool: string; project: string | null; before: string; now: string; reason: string | null }[] = [];
  for (const k of [...new Set([...b.keys(), ...n.keys()])].sort()) {
    const x = b.get(k), y = n.get(k);
    const at = { node: (x || y)!.node, tool: (x || y)!.tool, project: (x || y)!.project };
    if (!x || !y || x.state !== 'ok' || y.state !== 'ok') {
      // a place missing on both sides in the same way (no checkout then and now) is not a difference worth listing
      if (x && y && x.state === y.state) continue;
      incomparable.push({ ...at, before: x?.state ?? 'absent', now: y?.state ?? 'absent', reason: y?.reason ?? x?.reason ?? null });
      continue;
    }
    const xs = x.skills!, ys = y.skills!;
    for (const name of [...new Set([...Object.keys(xs), ...Object.keys(ys)])].sort()) {
      if (!(name in ys)) differences.push({ ...at, name, kind: 'removed', before: xs[name], after: null });
      else if (!(name in xs)) differences.push({ ...at, name, kind: 'added', before: null, after: ys[name] });
      else if (xs[name] !== ys[name]) differences.push({ ...at, name, kind: 'changed', before: xs[name], after: ys[name] });
    }
    for (const name of y.duplicates) if (!x.duplicates.includes(name)) differences.push({ ...at, name, kind: 'duplicate-added', before: null, after: ys[name] ?? null });
    for (const name of x.duplicates) if (!y.duplicates.includes(name)) differences.push({ ...at, name, kind: 'duplicate-removed', before: xs[name] ?? null, after: null });
  }
  return { ok: !differences.length && !incomparable.length, count: differences.length, differences: differences.slice(0, 500), incomparable };
}

/** kv key of a stored snapshot (the id is a UTC time stamp, e.g. 20261123T101500Z). */
export const VISIBILITY_KV_PREFIX = 'library.visibility.';
export const visibilityId = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
