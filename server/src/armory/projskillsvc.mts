// Project skills (0.18.0): the skills in <project>/.claude/skills of every project in the registry, compared across the
// machines that have a checkout of the project. The repository on each machine is the source; Longhall reads and
// writes the checkouts through the agents (armory.projectSkills.*) and copies a skill from one machine to others
// without git, or commits it on one machine so git carries it. Reads for every reader; writes are panel-only (admin).
// 0.18.2: per tool - .claude/skills (Claude Code) and .agents/skills (Codex and Antigravity; Antigravity also reads the
// folders in .agents/skills.json). A skill can be linked or copied from one folder to the other, copied into another
// project, and moved into a library (a personal or team armory) - then it is a top-level skill delivered by Longhall.
import type { Hub } from '../hub.mjs';
import { HttpError } from '../hub.mjs';
import type { ProjectsService } from '../projects.mjs';
import { Swr } from './libcache.mjs';

const FEATURE = 'project-skills';
/** agents 0.18.2: .agents/skills, skills.json, link */
const TOOLS_FEATURE = 'project-skills-tools';
/** 0.23.4: the agent checks a removal first (dry run), refuses folders Longhall delivered and commits a removal on request */
export const REMOVE_PLAN_FEATURE = 'project-skills-remove-plan';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const bad = (m: string) => new HttpError(400, 'BAD_REQUEST', m);
type Dir = 'claude' | 'agents';
const DIRS: Record<Dir, string> = { claude: '.claude/skills', agents: '.agents/skills' };

type History = (actor: string, action: string, h: { node?: string | null; armory?: string | null; summary: string; data?: any }) => void;
/** Writes a skill into a library (ArmoryService.addSkill). */
export type Library = (armory: string, skill: string, files: any[], o: { replace?: boolean; nodes?: string[]; bind?: { machine: string; tools: string[] }; message: string; action: string; summary: string; node?: string | null }, actor: string) => Promise<any>;

export interface NodeSkill { hash: string; description: string | null; files: number; git: string; link?: string | null; symlink?: boolean; tracked?: boolean }
export interface ProjectCell {
  state: string; path: string | null; error?: string | null; skills?: Record<string, NodeSkill>;
  /** 0.18.2: .agents/skills (Codex, Antigravity); absent = the agent is older (Claude only) */
  agents?: Record<string, NodeSkill>;
  /** 0.18.2: folders from .agents/skills.json that Antigravity also reads, with their skills (name -> hash) */
  agy?: { path: string; skills: Record<string, string>; error?: string | null }[];
  /** 0.18.2: 'claude' = the whole .agents/skills is a link to .claude/skills (every Claude skill is a Codex one) */
  agentsFolder?: string | null;
}

/** Agent calls after which the project folders on that machine are read again (0.23.3). */
const FOLDER_WRITES = new Set(['armory.apply', 'armory.projectSkills.write', 'armory.projectSkills.remove', 'armory.projectSkills.commit', 'armory.projectSkills.link', 'armory.libraryRepo.prepare', 'armory.libraryCopy.replace', 'projects.clone', 'projects.mkdir', 'projects.addRemote']);

export class ProjectSkillsService {
  /** 0.23.3: the last overview (library views serve it for 30 s and refresh it in the background) */
  private cache = new Swr<any>(30e3, 150, 4);
  constructor(private hub: Hub, private projects: ProjectsService, private history: History, private library?: Library) {
    hub.on?.('write', (w: { method: string }) => { if (FOLDER_WRITES.has(w.method)) this.invalidate(); });
  }

  /** Forgets the cached overview (a project folder changed through the hub). */
  invalidate() { this.cache.invalidate(); }

  /** null = the machine can answer project-skill calls; else why not. */
  unavailable(node: string): 'offline' | 'old-agent' | null {
    const m = this.hub.machines.get(node);
    if (!m || m.conn.status !== 'online') return 'offline';
    return (m.conn.info?.features || []).includes(FEATURE) ? null : 'old-agent';
  }
  private tools(node: string): boolean { return (this.hub.machines.get(node)?.conn.info?.features || []).includes(TOOLS_FEATURE); }

  /**
   * Every project's skill folders on every machine. 0.23.3: with `budgetMs` (the library view) the last overview is
   * served while it is younger than 30 s, and an older one when a new one takes longer than the budget (it is read in
   * the background); `age` notes when it was read. Without it (the Project skills page) it is read now, as before.
   */
  async overview(refresh = false, actor = 'web', o: { budgetMs?: number; age?: { note(at: number | null | undefined): void } } = {}) {
    if (o.budgetMs === undefined) return (await this.cache.get('all', () => this.readOverview(refresh, actor), { fresh: true })).value;
    const c = await this.cache.get('all', () => this.readOverview(refresh, actor, o.budgetMs), { fresh: refresh, budgetMs: o.budgetMs });
    o.age?.note(c.at);
    o.age?.note(c.value?.scannedAt ? Date.parse(c.value.scannedAt) : null);
    return c.value;
  }

  private async readOverview(refresh: boolean, actor: string, budgetMs?: number) {
    const po: any = await this.projects.overview(refresh, { budgetMs });
    const nodes: string[] = (po.machines || []).map((m: any) => m.name);
    // one call per machine with the paths of every project present there
    const lists: Record<string, Map<string, any>> = {};
    await Promise.all(nodes.map(async n => {
      lists[n] = new Map();
      if (this.unavailable(n)) return;
      const paths = (po.projects || []).map((p: any) => p.cells?.[n]).filter((c: any) => c?.state === 'ok' && c.path).map((c: any) => c.path);
      if (!paths.length) return;
      try {
        const r = await this.hub.call({ actor }, n, 'armory.projectSkills.list', { paths });
        for (const x of r.projects || []) lists[n].set(x.path, x);
      } catch (e: any) { for (const p of paths) lists[n].set(p, { error: e.message || String(e), skills: [] }); }
    }));
    const one = (s: any): NodeSkill => ({ hash: s.hash, description: s.description, files: s.files, git: s.git, ...(s.link !== undefined ? { link: s.link } : {}), ...(typeof s.symlink === 'boolean' ? { symlink: s.symlink } : {}), ...(typeof s.tracked === 'boolean' ? { tracked: s.tracked } : {}) });
    const scanned = (po.machines || []).map((m: any) => Date.parse(m.scannedAt)).filter((x: number) => Number.isFinite(x));
    return {
      scannedAt: scanned.length ? new Date(Math.min(...scanned)).toISOString() : null,
      machines: (po.machines || []).map((m: any) => ({ name: m.name, status: m.status, unavailable: this.unavailable(m.name), tools: this.tools(m.name) })),
      projects: (po.projects || []).map((p: any) => {
        const names = new Set<string>();
        const cells: Record<string, ProjectCell> = {};
        for (const n of nodes) {
          const c = p.cells?.[n];
          if (!c || c.state !== 'ok' || !c.path) { cells[n] = { state: c?.state || 'missing', path: c?.path || null }; continue; }
          const why = this.unavailable(n);
          if (why) { cells[n] = { state: why, path: c.path }; continue; }
          const l = lists[n].get(c.path);
          if (!l || l.error) { cells[n] = { state: 'error', path: c.path, error: l?.error || 'not read' }; continue; }
          const skills: Record<string, NodeSkill> = {};
          for (const s of l.skills || []) { skills[s.name] = one(s); names.add(s.name); }
          const cell: ProjectCell = { state: 'ok', path: c.path, skills };
          if (Array.isArray(l.agents)) {
            cell.agents = {};
            for (const s of l.agents) { cell.agents[s.name] = one(s); names.add(s.name); }
            cell.agy = (l.agySources || []).map((x: any) => ({ path: x.path, skills: Object.fromEntries((x.skills || []).map((s: any) => [s.name, s.hash])), error: x.error || null }));
            cell.agentsFolder = l.agentsFolder ?? null;
          }
          cells[n] = cell;
        }
        return { id: p.id, name: p.name, url: p.url, cells, skills: [...names].sort() };
      }),
    };
  }

  /** The checkout of a project on a machine that answers project-skill calls (else a clear error). */
  private async checkout(projectId: unknown, node: unknown, dir: Dir = 'claude'): Promise<{ id: string; name: string; node: string; path: string }> {
    if (typeof projectId !== 'string' || !projectId) throw bad('project: a project id (Projects)');
    if (typeof node !== 'string' || !node) throw bad('node: a machine');
    const po: any = await this.projects.overview(false);
    const p = (po.projects || []).find((x: any) => x.id === projectId);
    if (!p) throw new HttpError(404, 'NO_PROJECT', `unknown project ${projectId}`);
    const c = p.cells?.[node];
    if (!c || c.state !== 'ok' || !c.path) throw new HttpError(409, 'NO_CHECKOUT', `${p.name} has no checkout on ${node} (Projects)`);
    const why = this.unavailable(node);
    if (why) throw new HttpError(why === 'offline' ? 503 : 501, why === 'offline' ? 'OFFLINE' : 'UNSUPPORTED', why === 'offline' ? `${node} is offline` : `${node} needs the newer agent (project skills)`);
    if (dir !== 'claude' && !this.tools(node)) throw new HttpError(501, 'UNSUPPORTED', `${node} needs agent 0.18.2 for .agents/skills (Codex, Antigravity)`);
    return { id: p.id, name: p.name, node, path: c.path };
  }

  private skill(s: unknown): string { if (typeof s !== 'string' || !NAME.test(s)) throw bad('skill: a skill directory name (letters, digits, . _ -)'); return s; }
  private dir(d: unknown): Dir {
    if (d === undefined || d === null || d === '' || d === 'claude') return 'claude';
    if (d === 'agents') return 'agents';
    throw bad('dir: claude (.claude/skills) or agents (.agents/skills, Codex and Antigravity)');
  }
  /** dir only when it is not the default, so older agents get the call they know */
  private dp(d: Dir) { return d === 'claude' ? {} : { dir: d }; }
  private where(c: { name: string; node: string; path: string }, d: Dir, name: string) { return `${c.name} on ${c.node} (${c.path}/${DIRS[d]}/${name})`; }

  /** Every file of one project skill on one machine. */
  async read(q: { project?: unknown; node?: unknown; skill?: unknown; dir?: unknown }, actor = 'web') {
    const d = this.dir(q.dir);
    const c = await this.checkout(q.project, q.node, d);
    return this.hub.call({ actor }, c.node, 'armory.projectSkills.read', { project: c.path, name: this.skill(q.skill), ...this.dp(d) });
  }

  /**
   * Saves SKILL.md (or creates the skill) on one machine and, with `to`, copies the saved skill to those machines.
   * `expectHash` = the hash the panel read ('' = the skill must not exist yet).
   */
  async save(body: any, actor = 'web') {
    const d = this.dir(body?.dir);
    const c = await this.checkout(body?.project, body?.node, d);
    const name = this.skill(body?.skill);
    if (typeof body?.content !== 'string') throw bad('content: the SKILL.md text');
    const w = await this.hub.call({ actor }, c.node, 'armory.projectSkills.write', { project: c.path, name, file: String(body.file || 'SKILL.md'), content: body.content, ...(typeof body.expectHash === 'string' ? { expectHash: body.expectHash } : {}), ...this.dp(d) });
    this.history(actor, 'projectSkill.save', { node: c.node, summary: `${w.created ? 'created' : 'saved'} project skill ${name} in ${this.where(c, d, name)}${w.backup ? `, backup ${w.backup}` : ''}`, data: { project: c.id, dir: d, ...w } });
    const copies = Array.isArray(body?.to) && body.to.length ? await this.copy({ project: c.id, skill: name, from: c.node, fromDir: d, to: body.to }, actor) : null;
    return { ...w, copies };
  }

  /**
   * Copies one project skill (the whole directory, without git) from one checkout and folder to others:
   * `to` = machines of the same project and folder (0.18.0), `targets` = [{node, project?, dir?, name?}] (0.18.2) for
   * the other tool's folder, another project, or a new name there.
   */
  async copy(body: any, actor = 'web') {
    const fromDir = this.dir(body?.fromDir);
    const src = await this.checkout(body?.project, body?.from, fromDir);
    const name = this.skill(body?.skill);
    const raw: any[] = Array.isArray(body?.targets) ? body.targets : Array.isArray(body?.to) ? body.to.map((n: unknown) => ({ node: n })) : [];
    const targets = raw.map(t => ({ node: String(t?.node || ''), project: t?.project ? String(t.project) : src.id, dir: this.dir(t?.dir ?? fromDir), name: t?.name ? this.skill(t.name) : name }))
      .filter(t => t.node && !(t.node === src.node && t.project === src.id && t.dir === fromDir && t.name === name));
    const seen = new Set<string>();
    const uniq = targets.filter(t => { const k = `${t.project}\0${t.node}\0${t.dir}\0${t.name}`; if (seen.has(k)) return false; seen.add(k); return true; });
    if (!uniq.length) throw bad('to / targets: where to copy the skill (another machine, folder or project)');
    if (uniq.length > 50) throw bad('targets: at most 50');
    const r = await this.hub.call({ actor }, src.node, 'armory.projectSkills.read', { project: src.path, name, ...this.dp(fromDir) });
    const out: any[] = [];
    for (const t of uniq) {
      try {
        const dst = await this.checkout(t.project, t.node, t.dir);
        const w = await this.hub.call({ actor }, t.node, 'armory.projectSkills.write', { project: dst.path, name: t.name, files: r.files, ...this.dp(t.dir) });
        this.history(actor, 'projectSkill.copy', { node: t.node, summary: `copied project skill ${name} from ${this.where(src, fromDir, name)} to ${this.where(dst, t.dir, t.name)}${w.backup ? `, backup ${w.backup}` : ''}`, data: { project: src.id, from: src.node, fromDir, to: { project: dst.id, dir: t.dir }, ...w } });
        out.push({ node: t.node, project: dst.id, projectName: dst.name, dir: t.dir, name: t.name, ok: true, created: w.created, backup: w.backup, hash: w.hash, unlinked: w.unlinked || null });
      } catch (e: any) { out.push({ node: t.node, project: t.project, dir: t.dir, name: t.name, ok: false, error: e.message || String(e) }); }
    }
    return { skill: name, from: src.node, fromDir, hash: r.hash, results: out };
  }

  /** 0.18.2: .agents/skills/<name> becomes a symlink to .claude/skills/<name> on each machine (one copy for every tool). */
  async link(body: any, actor = 'web') {
    const name = this.skill(body?.skill);
    const nodes: string[] = Array.isArray(body?.nodes) ? [...new Set<string>(body.nodes.map(String))] : body?.node ? [String(body.node)] : [];
    if (!nodes.length) throw bad('nodes: the machines to link the skill on');
    const out: any[] = [];
    for (const n of nodes) {
      try {
        const c = await this.checkout(body?.project, n, 'agents');
        const r = await this.hub.call({ actor }, n, 'armory.projectSkills.link', { project: c.path, name });
        if (r.linked) this.history(actor, 'projectSkill.link', { node: n, summary: `linked ${c.path}/.agents/skills/${name} to .claude/skills/${name} in ${c.name} on ${n} (Codex, Antigravity)${r.backup ? `, backup ${r.backup}` : ''}`, data: { project: c.id, ...r } });
        out.push({ node: n, ok: true, linked: r.linked, backup: r.backup || null });
      } catch (e: any) { out.push({ node: n, ok: false, error: e.message || String(e) }); }
    }
    return { skill: name, results: out };
  }

  /**
   * Removes a skill folder from a checkout on one machine (a backup of a real folder stays there). 0.23.4 (contract C2
   * section 4): without confirm a dry run (path, tracked, link, files, backup, branch, dirty); `commit: true` commits the
   * removal of a tracked folder locally in that checkout (that path only, never pushed); a folder Longhall delivered (a
   * library link or copy) is refused with 409 MANAGED.
   */
  async remove(body: any, actor = 'web') {
    const d = this.dir(body?.dir);
    const c = await this.checkout(body?.project, body?.node, d);
    const name = this.skill(body?.skill);
    const confirm = body?.confirm === true, commit = body?.commit === true;
    const plan = (this.hub.machines.get(c.node)?.conn.info?.features || []).includes(REMOVE_PLAN_FEATURE);
    if (!plan) {
      // an agent before 0.23.4: no dry run, no commit, no MANAGED check - only the plain removal
      if (!confirm) throw new HttpError(501, 'UNSUPPORTED', `${c.node}: the agent is too old to check a removal first (it does not announce ${REMOVE_PLAN_FEATURE}) - upgrade it, or remove with confirm: true`);
      if (commit) throw new HttpError(501, 'UNSUPPORTED', `${c.node}: the agent is too old to commit a removal (it does not announce ${REMOVE_PLAN_FEATURE}) - upgrade it`);
      const r = await this.hub.call({ actor }, c.node, 'armory.projectSkills.remove', { project: c.path, name, confirm: true, ...this.dp(d) });
      this.history(actor, 'projectSkill.remove', { node: c.node, summary: `removed project skill ${name} from ${this.where(c, d, name)} (${r.backup ? `backup ${r.backup}` : r.unlinked ? `a link to ${r.unlinked}` : 'no backup'})`, data: { project: c.id, dir: d, ...r } });
      return { ...r, removed: true, path: r.path ?? null, tracked: null, backup: r.backup ?? null, committed: null, notes: [`the agent of ${c.node} is older than 0.23.4: git was not checked`] };
    }
    const r = await this.hub.call({ actor }, c.node, 'armory.projectSkills.remove', { project: c.path, name, confirm, commit, ...this.dp(d) });
    if (r?.refused === 'MANAGED') throw new HttpError(409, 'MANAGED', r.message || 'delivered by Longhall: untick the project in Where it goes instead', { path: r.path ?? null });
    if (!confirm) return r;
    this.history(actor, 'projectSkill.remove', { node: c.node, summary: `removed project skill ${name} from ${this.where(c, d, name)} (${r.backup ? `backup ${r.backup}` : r.unlinked ? `a link to ${r.unlinked}` : 'no backup'}${r.committed ? `; committed ${String(r.committed).slice(0, 12)} locally` : ''})`, data: { project: c.id, dir: d, ...r } });
    return r;
  }

  /** Commits only <folder>/<name> in the checkout on one machine (never pushes). */
  async commit(body: any, actor = 'web') {
    const d = this.dir(body?.dir);
    const c = await this.checkout(body?.project, body?.node, d);
    const name = this.skill(body?.skill);
    const r = await this.hub.call({ actor }, c.node, 'armory.projectSkills.commit', { project: c.path, name, message: typeof body?.message === 'string' ? body.message : undefined, ...this.dp(d) });
    if (r.committed) this.history(actor, 'projectSkill.commit', { node: c.node, summary: `committed project skill ${name} of ${this.where(c, d, name)} (${r.branch} ${r.head})`, data: { project: c.id, dir: d, ...r } });
    return r;
  }

  /**
   * 0.18.2: a project skill goes up into a library - a personal armory (delivered to the machines like every armory
   * skill, after a deploy) or a team armory (the team plugin). `remove` = [{node, dir}] copies to take out of the
   * project afterwards (a move; backups stay on the machines). The library copy is written first: a failed removal
   * leaves the skill in both places, never in neither.
   */
  async promote(body: any, actor = 'web') {
    if (!this.library) throw new HttpError(501, 'UNSUPPORTED', 'libraries are not available');
    const d = this.dir(body?.dir);
    const src = await this.checkout(body?.project, body?.node, d);
    const name = this.skill(body?.skill);
    const as = body?.name ? this.skill(body.name) : name;
    const armory = typeof body?.armory === 'string' && body.armory ? body.armory : (() => { throw bad('armory: the library to add the skill to'); })();
    const r = await this.hub.call({ actor }, src.node, 'armory.projectSkills.read', { project: src.path, name, ...this.dp(d) });
    const nodes = (this.hub.machines ? [...this.hub.machines.keys()] : []) as string[];
    const lib = await this.library(armory, as, r.files, {
      // 0.25.x: with bindings.json as the source: a binding (All projects, this machine, the tools of the folder) instead of the node lists
      replace: body?.replace === true, nodes, bind: { machine: src.node, tools: d === 'claude' ? ['claude'] : ['codex', 'antigravity'] }, node: src.node, action: 'projectSkill.promote',
      message: `Skill ${as} from project ${src.name}`,
      summary: `added project skill ${name} of ${this.where(src, d, name)} to library ${armory}${as !== name ? ` as ${as}` : ''} (${r.files.length} files)`,
    }, actor);
    const removed: any[] = [];
    for (const x of Array.isArray(body?.remove) ? body.remove.slice(0, 20) : []) {
      try { const rr = await this.remove({ project: src.id, node: x?.node, dir: x?.dir, skill: name, confirm: true }, actor); removed.push({ node: x?.node, dir: this.dir(x?.dir), ok: true, backup: rr.backup ?? null }); }
      catch (e: any) { removed.push({ node: x?.node, dir: x?.dir, ok: false, error: e.message || String(e) }); }
    }
    return { ok: true, skill: as, armory, library: lib, removed };
  }
}
