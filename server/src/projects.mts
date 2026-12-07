// Projects registry (0.17.0): a project = a git repository, identified by its normalized remote. The hub keeps the
// registry (kv projects.registry), asks each machine's agent for the repositories it has (projects.scan), computes the
// state of every project on every machine, clones on request and writes each machine's folders (agent.json
// `directories`) from the registry. 0.23.30: local projects - a folder on one machine without a git remote (chosen or
// created from the panel), renamed, and turned into a project when it gets a remote. Docs: docs/projects.md.
import { posix } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Hub } from './hub.mjs';
import type { Db } from './db.mjs';
import { HttpError } from './hub.mjs';

export const REGISTRY_KEY = 'projects.registry';
export const DEFAULT_ROOTS = ['~/dev'];
const SCAN_TTL_MS = 30e3;
const FEATURE = 'projects-registry';
const LOCAL_FEATURE = 'local-projects';

/** Same rules as the agent (agent/src/repos.mts): host/path, lowercase host, no user, port, scheme or ".git". */
export function normalizeRemote(url: string | null | undefined): string | null {
  if (!url) return null;
  const u = String(url).trim();
  if (!u || u.startsWith('-')) return null;
  let host = '', path = '';
  const std = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/(.+)$/i.exec(u);
  const scp = /^(?:[^@/\s]+@)?([^:/\s]{2,}):([^:].*)$/.exec(u);
  if (std) { host = std[1]; path = std[2]; }
  else if (scp && !u.includes('://')) { host = scp[1]; path = scp[2]; }
  else return null;
  path = path.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/^\/+/, '').replace(/^~/, '');
  if (!host || !path || path.includes('..')) return null;
  return `${host.toLowerCase()}/${path}`;
}

export interface ProjectNode { path?: string; excluded?: boolean }
export interface Project { id: string; name: string; url: string; addedAt: string; nodes: Record<string, ProjectNode> }
export interface NodeSettings { roots: string[]; folders: string[] }
/** 0.23.30: a project without a git remote: one folder on one machine (path in ~ form). */
export interface LocalProject { id: string; name: string; node: string; path: string; addedAt: string }
export interface Registry { v: 1; projects: Project[]; nodes: Record<string, NodeSettings>; seededAt: string; locals?: LocalProject[] }

export interface RepoInfo { path: string; url: string | null; remote: string | null; branch: string | null; upstream: string | null; ahead: number; behind: number; changed: number; worktreeOf: string | null; error?: string }
export interface CloneJob { id: string; url: string; path: string; status: 'running' | 'ok' | 'failed'; startedAt: string; endedAt: string | null; error: string | null; progress: string | null }
interface Scan { at: number; repos: RepoInfo[]; roots: { path: string; exists: boolean }[]; jobs: CloneJob[]; home: string | null; error: string | null; local?: { path: string; exists: boolean }[] }
export type LocalState = 'ok' | 'missing' | 'offline' | 'old-agent';

export type CellState = 'ok' | 'missing' | 'cloning' | 'excluded' | 'moved' | 'offline' | 'old-agent';
export interface Cell { state: CellState; path: string | null; repo: RepoInfo | null; worktrees: RepoInfo[]; others: RepoInfo[]; job: CloneJob | null; chosen: boolean; note: string | null }

const slugOf = (id: string) => id.split('/').pop() || id;
const BAD_URL = 'url: a git remote (https://..., git@host:owner/repo or ssh://...)';
/** A remote URL Longhall passes to git: one it can name, no shell characters, no helpers or local paths. */
const validRemote = (url: string) => !!normalizeRemote(url) && url.length <= 500 && !/[\s'"`$;&|<>\\]/.test(url) && !/^ext::|^file:/i.test(url);
const validFolder = (p: unknown) => typeof p === 'string' && /^[~/]/.test(p.trim()) && !/[\n\0]/.test(p) && !p.split('/').includes('..') && p.length < 400;
/** Paths in one form for comparisons: ~ expanded with the node's home, no trailing slash. */
const norm = (p: string, home: string | null) => { let x = p.trim(); if (home && (x === '~' || x.startsWith('~/'))) x = home + x.slice(1); return x.replace(/\/+$/, '') || '/'; };
const short = (p: string, home: string | null) => home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p;

export class ProjectsService {
  private scans = new Map<string, Scan>();
  private scanning = new Map<string, Promise<Scan>>();
  constructor(private hub: Hub, private db: Db, private log: (s: string) => void = () => {}) {}

  // ---------- registry ----------

  private load(): Registry | null { return this.db.kvGet<Registry>(REGISTRY_KEY); }
  private save(r: Registry) { this.db.kvSet(REGISTRY_KEY, r); this.hub.emit('event', { type: 'projects' }); }
  private settings(r: Registry | null, node: string): NodeSettings {
    const s = r?.nodes[node];
    return { roots: s?.roots?.length ? s.roots : DEFAULT_ROOTS, folders: s?.folders || [] };
  }
  /** The registry for a change: seeded first (as GET /api/projects does) when nothing has read it on this hub yet. */
  private async registry(): Promise<Registry> {
    if (!this.load()) await this.overview();
    return this.need(this.load());
  }
  private need(r: Registry | null): Registry { if (!r) throw new HttpError(409, 'NOT_READY', 'the projects registry is not set up yet - open Projects once'); return r; }
  private local(r: Registry, id: string): LocalProject {
    const l = (r.locals || []).find(x => x.id === id);
    if (!l) throw new HttpError(404, 'NO_PROJECT', `unknown local project ${id}`);
    return l;
  }
  private project(r: Registry, id: string): Project {
    const p = r.projects.find(x => x.id === id);
    if (!p) throw new HttpError(404, 'NO_PROJECT', `unknown project ${id}`);
    return p;
  }

  // ---------- machines ----------

  /** null = the machine can answer; else why not (offline / an agent without the projects registry). */
  unavailable(node: string): 'offline' | 'old-agent' | null {
    const m = this.hub.machines.get(node);
    if (!m || m.conn.status !== 'online') return 'offline';
    return (m.conn.info?.features || []).includes(FEATURE) ? null : 'old-agent';
  }
  /** 0.23.30: the machine can list, create and give a remote to local project folders (else an HttpError). */
  private needLocal(node: string) {
    this.hub.get(node);
    const why = this.unavailable(node);
    const old = !why && !(this.hub.machines.get(node)!.conn.info?.features || []).includes(LOCAL_FEATURE);
    if (why === 'offline') throw new HttpError(503, 'OFFLINE', `${node} is offline`);
    if (why || old) throw new HttpError(501, 'UNSUPPORTED', `${node}: the agent is older than 0.23.30 - update it for local projects`);
  }

  /**
   * A machine's repositories, read again when the last scan is older than 30 s. 0.23.3: with `budgetMs` (library
   * views) an older scan is served when the new one takes longer than that (it goes on in the background).
   */
  private async scan(node: string, force = false, budgetMs?: number): Promise<Scan> {
    const cached = this.scans.get(node);
    if (!force && cached && Date.now() - cached.at < SCAN_TTL_MS) return cached;
    const p = this.scanNow(node);
    if (force || !cached || budgetMs === undefined) return p;
    let timer: any;
    const late = new Promise<null>(r => { timer = setTimeout(() => r(null), budgetMs); timer.unref?.(); });
    const done = await Promise.race([p, late]);
    clearTimeout(timer);
    return done && !done.error ? done : cached;
  }

  private scanNow(node: string): Promise<Scan> {
    const running = this.scanning.get(node);
    if (running) return running;
    const why = this.unavailable(node);
    if (why) return Promise.resolve({ at: Date.now(), repos: [], roots: [], jobs: [], home: null, error: why });
    const r = this.load();
    const s = this.settings(r, node);
    const local = (r?.locals || []).filter(l => l.node === node).map(l => l.path);
    const paths = [...(r?.projects || []).map(p => p.nodes[node]?.path).filter((x): x is string => !!x), ...local];
    const ctx = { actor: 'longhall:projects' };
    const p = (async () => {
      try {
        const [sc, jb] = await Promise.all([
          this.hub.call(ctx, node, 'projects.scan', { roots: s.roots, paths, local }),
          this.hub.call(ctx, node, 'projects.jobs', {}),
        ]);
        const out: Scan = { at: Date.now(), repos: sc.repos || [], roots: sc.roots || [], jobs: jb.jobs || [], home: sc.home || null, error: null, local: Array.isArray(sc.local) ? sc.local : undefined };
        this.scans.set(node, out);
        return out;
      } catch (e: any) {
        return { at: Date.now(), repos: [], roots: [], jobs: [], home: null, error: e.message || String(e) } as Scan;
      } finally { this.scanning.delete(node); }
    })();
    this.scanning.set(node, p);
    return p;
  }

  private nodes(): string[] { return [...this.hub.machines.keys()]; }
  /** The folders the machine's agent has now (its dirs.list, refreshed every minute by the hub). */
  private current(node: string): string[] { return ((this.hub.machines.get(node)?.dirs || []) as any[]).map(d => String(d.path)).filter(Boolean); }

  // ---------- state ----------

  cell(p: Project, node: string, sc: Scan): Cell {
    const base: Cell = { state: 'missing', path: null, repo: null, worktrees: [], others: [], job: null, chosen: !!p.nodes[node]?.path, note: null };
    if (p.nodes[node]?.excluded) return { ...base, state: 'excluded' };
    if (sc.error) return { ...base, state: sc.error === 'old-agent' ? 'old-agent' : 'offline', path: p.nodes[node]?.path || null, note: sc.error === 'offline' || sc.error === 'old-agent' ? null : sc.error };
    const mine = sc.repos.filter(x => x.remote === p.id);
    const mains = mine.filter(x => !x.worktreeOf);
    const want = p.nodes[node]?.path ? norm(p.nodes[node]!.path!, sc.home) : null;
    let repo: RepoInfo | null = null;
    if (want) {
      repo = mine.find(x => x.path === want) || null;
      if (!repo) {
        const there = sc.repos.find(x => x.path === want);
        return { ...base, state: 'moved', path: want, others: mains, note: there ? `${short(want, sc.home)} is another repository (${there.remote || 'no remote'})` : `${short(want, sc.home)} is gone` };
      }
    } else {
      // the checkout named like the project on other machines first, then the shortest path
      repo = [...mains].sort((a, b) => a.path.length - b.path.length)[0] || null;
    }
    const job = [...sc.jobs].reverse().find(j => normalizeRemote(j.url) === p.id && (j.status === 'running' || (!repo && j.status === 'failed'))) || null;
    // a clone creates the folder (with .git) at once: until the job ends the checkout is not there yet
    if (job?.status === 'running' && (!repo || repo.path === job.path)) return { ...base, state: 'cloning', path: job.path, job };
    if (!repo) return { ...base, state: job?.status === 'running' ? 'cloning' : 'missing', job, note: job?.status === 'failed' ? job.error : null };
    const worktrees = mine.filter(x => x.worktreeOf === repo!.path);
    return { ...base, state: 'ok', path: repo.path, repo, worktrees, others: mains.filter(x => x.path !== repo!.path), job };
  }

  /** 0.23.30: a local project on its machine: there, its folder gone, or the machine cannot say. */
  localState(l: LocalProject, sc: Scan | undefined): LocalState {
    if (!sc || sc.error) return sc?.error === 'old-agent' ? 'old-agent' : 'offline';
    const f = sc.local?.find(x => x.path === norm(l.path, sc.home));
    return f && !f.exists ? 'missing' : 'ok';
  }

  /** The folders a machine's agent should have: present projects + local projects + folders without git (in ~ form). */
  private desired(r: Registry, node: string, sc: Scan): string[] {
    const out: string[] = [];
    for (const p of r.projects) { const c = this.cell(p, node, sc); if (c.state === 'ok' && c.path) out.push(short(c.path, sc.home)); }
    for (const l of r.locals || []) if (l.node === node && this.localState(l, sc) === 'ok') out.push(short(norm(l.path, sc.home), sc.home));
    for (const f of this.settings(r, node).folders) out.push(short(norm(f, sc.home), sc.home));
    return [...new Set(out)];
  }

  /** Writes the machine's folders when they differ from what its agent has (never with a failed scan). */
  private async sync(r: Registry, node: string, sc: Scan) {
    if (sc.error) return;
    const m = this.hub.machines.get(node);
    if (!m) return;
    const want = this.desired(r, node, sc);
    const have = this.current(node).map(d => short(norm(d, sc.home), sc.home));
    if (want.length === have.length && want.every((d, i) => d === have[i])) return;
    try {
      const res = await this.hub.call({ actor: 'longhall:projects' }, node, 'projects.setDirectories', { directories: want });
      m.dirs = (res.directories as string[]).map(path => ({ path }));
      this.log(`projects: ${node} folders ${have.length} -> ${want.length}`);
      this.hub.refresh(node, true).catch(() => {});
    } catch (e: any) { this.log(`projects: ${node} folders not written: ${e.message}`); }
  }

  /** First start: every current folder of every scanned machine with a remote becomes a project, the rest stays a folder. */
  private seed(scans: Record<string, Scan>): Registry {
    const r: Registry = { v: 1, projects: [], nodes: {}, seededAt: new Date().toISOString() };
    for (const node of this.nodes()) {
      const sc = scans[node];
      const m = this.hub.machines.get(node);
      const dirs = this.current(node);
      const home = sc?.home || null;
      if (!sc || sc.error) { if (dirs.length) r.nodes[node] = { roots: DEFAULT_ROOTS, folders: dirs }; continue; }
      const folders: string[] = [];
      for (const d of dirs) {
        const abs = norm(d, home);
        const repo = sc?.repos.find(x => x.path === abs);
        if (!repo?.remote || !repo.url) { folders.push(short(abs, home)); continue; }
        let p = r.projects.find(x => x.id === repo.remote);
        if (!p) { p = { id: repo.remote, name: posix.basename(abs), url: repo.url, addedAt: r.seededAt, nodes: {} }; r.projects.push(p); }
        p.nodes[node] = { path: short(abs, home) };
      }
      r.nodes[node] = { roots: DEFAULT_ROOTS, folders };
    }
    r.projects.sort((a, b) => a.name.localeCompare(b.name));
    return r;
  }

  async overview(refresh = false, o: { budgetMs?: number } = {}) {
    const nodes = this.nodes();
    const scans: Record<string, Scan> = Object.fromEntries(await Promise.all(nodes.map(async n => [n, await this.scan(n, refresh, o.budgetMs)] as const)));
    let r = this.load();
    if (!r && nodes.some(n => !scans[n].error)) { r = this.seed(scans); this.save(r); this.log(`projects: registry seeded (${r.projects.length} projects)`); }
    if (r) for (const n of nodes) await this.sync(r, n, scans[n]);
    const known = new Set((r?.projects || []).map(p => p.id));
    const localAt = new Set((r?.locals || []).filter(l => scans[l.node]).map(l => `${l.node}\u0000${norm(l.path, scans[l.node].home)}`));
    // repositories with a remote that is not a project yet (main checkouts), grouped by remote
    const found = new Map<string, { id: string; url: string; name: string; on: { node: string; path: string }[] }>();
    const noRemote: { node: string; path: string }[] = [];
    for (const n of nodes) for (const x of scans[n].repos) {
      if (x.worktreeOf || localAt.has(`${n}\u0000${x.path}`)) continue;
      if (!x.remote || !x.url) { noRemote.push({ node: n, path: short(x.path, scans[n].home) }); continue; }
      if (known.has(x.remote)) continue;
      const f = found.get(x.remote) || { id: x.remote, url: x.url, name: posix.basename(x.path), on: [] };
      f.on.push({ node: n, path: short(x.path, scans[n].home) });
      found.set(x.remote, f);
    }
    const sessions = this.sessionCounts(r, scans);
    return {
      ready: !!r,
      machines: nodes.map(n => {
        const m = this.hub.machines.get(n)!;
        const s = this.settings(r, n);
        return { name: n, status: m.conn.status, unavailable: this.unavailable(n), home: scans[n].home, roots: s.roots, rootsFound: scans[n].roots, folders: s.folders, error: scans[n].error && !['offline', 'old-agent'].includes(scans[n].error!) ? scans[n].error : null, scannedAt: new Date(scans[n].at).toISOString(), version: m.conn.info?.agentVersion || null, localProjects: !this.unavailable(n) && (m.conn.info?.features || []).includes(LOCAL_FEATURE) };
      }),
      projects: (r?.projects || []).map(p => ({
        id: p.id, name: p.name, url: p.url, addedAt: p.addedAt,
        cells: Object.fromEntries(nodes.map(n => { const c = this.cell(p, n, scans[n]); return [n, { ...c, path: c.path ? short(c.path, scans[n].home) : null, sessions: sessions[`${n}\u0000${c.path || ''}`] || 0 }]; })),
      })),
      locals: (r?.locals || []).map(l => {
        const sc = scans[l.node];
        const state = this.localState(l, sc);
        const repo = state === 'ok' ? sc.repos.find(x => x.path === norm(l.path, sc.home)) || null : null;
        return { ...l, state, repo, sessions: state === 'ok' ? this.localSessions(l, sc) : 0 };
      }),
      found: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)),
      noRemote,
    };
  }

  /** Live sessions per machine and project checkout (a session in a subfolder or a worktree of it counts too). */
  private sessionCounts(r: Registry | null, scans: Record<string, Scan>): Record<string, number> {
    const out: Record<string, number> = {};
    if (!r) return out;
    for (const n of this.nodes()) {
      const m = this.hub.machines.get(n)!;
      const sc = scans[n];
      const roots = r.projects.map(p => this.cell(p, n, sc)).filter(c => c.state === 'ok' && c.path).map(c => ({ path: c.path!, all: [c.path!, ...c.worktrees.map(w => w.path)] }));
      for (const s of m.sessions || []) {
        if (s.ended || s.state === 'ended') continue;
        const cwd = String(s.groupCwd || s.cwd || '');
        const hit = roots.find(x => x.all.some(p => cwd === p || cwd.startsWith(p + '/')));
        if (hit) out[`${n}\u0000${hit.path}`] = (out[`${n}\u0000${hit.path}`] || 0) + 1;
      }
    }
    return out;
  }

  /** Live sessions in a local project's folder (or below it). */
  private localSessions(l: LocalProject, sc: Scan): number {
    const m = this.hub.machines.get(l.node);
    const path = norm(l.path, sc.home);
    return (m?.sessions || []).filter((s: any) => !s.ended && s.state !== 'ended').filter((s: any) => { const cwd = String(s.groupCwd || s.cwd || ''); return cwd === path || cwd.startsWith(path + '/'); }).length;
  }

  // ---------- changes (panel only) ----------

  async add(body: any) {
    const r = await this.registry();
    const url = String(body?.url || '').trim();
    const id = normalizeRemote(url);
    if (!id || /[\s'"`$;&|<>\\]/.test(url) || /^ext::|^file:/i.test(url)) throw new HttpError(400, 'BAD_URL', 'url: a git remote (https://..., git@host:owner/repo or ssh://...)');
    if (r.projects.some(p => p.id === id)) throw new HttpError(409, 'EXISTS', `${id} is already a project`);
    const seen = [...this.scans.values()].flatMap(s => s.repos).find(x => x.remote === id && !x.worktreeOf);
    const name = String(body?.name || '').trim() || (seen ? posix.basename(seen.path) : slugOf(id));
    if (name.length > 80) throw new HttpError(400, 'BAD_NAME', 'name: at most 80 characters');
    const p: Project = { id, name, url, addedAt: new Date().toISOString(), nodes: {} };
    r.projects.push(p); r.projects.sort((a, b) => a.name.localeCompare(b.name));
    this.save(r);
    await this.resync(r);
    return { ok: true, project: p };
  }

  async update(body: any) {
    const r = await this.registry();
    const p = this.project(r, String(body?.id || ''));
    if (body?.name !== undefined) { const n = String(body.name).trim(); if (!n || n.length > 80) throw new HttpError(400, 'BAD_NAME', 'name: 1-80 characters'); p.name = n; }
    if (body?.url !== undefined) {
      const u = String(body.url).trim();
      if (normalizeRemote(u) !== p.id) throw new HttpError(400, 'BAD_URL', `url: must be the same remote (${p.id})`);
      p.url = u;
    }
    this.save(r);
    return { ok: true, project: p };
  }

  async remove(body: any) {
    const r = await this.registry();
    const p = this.project(r, String(body?.id || ''));
    r.projects = r.projects.filter(x => x !== p);
    this.save(r);
    await this.resync(r);
    return { ok: true };
  }

  /** A project on one machine: needed or not (excluded), or which checkout to use (path; null = the one found). */
  async setNode(body: any) {
    const r = await this.registry();
    const p = this.project(r, String(body?.id || ''));
    const node = String(body?.node || '');
    this.hub.get(node);
    const cur = p.nodes[node] || {};
    if (body?.excluded !== undefined) { if (body.excluded) p.nodes[node] = { excluded: true }; else { const { excluded: _e, ...rest } = cur; p.nodes[node] = rest; } }
    if (body?.path !== undefined) {
      if (body.path === null) { const { path: _p, ...rest } = p.nodes[node] || {}; p.nodes[node] = rest; }
      else {
        const sc = await this.scan(node, true);
        const want = norm(String(body.path), sc.home);
        if (!sc.repos.some(x => x.path === want && x.remote === p.id)) throw new HttpError(400, 'BAD_PATH', `${body.path} on ${node} is not a checkout of ${p.id}`);
        p.nodes[node] = { path: short(want, sc.home) };
      }
    }
    if (!Object.keys(p.nodes[node] || {}).length) delete p.nodes[node];
    this.save(r);
    await this.resync(r, [node]);
    return { ok: true };
  }

  /** Where a clone goes by default: the first scanned folder + the name the checkout has elsewhere (else the repo name). */
  defaultClonePath(r: Registry, p: Project, node: string): string {
    const root = this.settings(r, node).roots[0] || DEFAULT_ROOTS[0];
    const other = [...this.scans.values()].flatMap(s => s.repos).find(x => x.remote === p.id && !x.worktreeOf);
    return `${root.replace(/\/+$/, '')}/${other ? posix.basename(other.path) : slugOf(p.id)}`;
  }

  async clone(body: any, actor = 'web') {
    const r = await this.registry();
    const p = this.project(r, String(body?.id || ''));
    const node = String(body?.node || '');
    this.hub.get(node);
    const why = this.unavailable(node);
    if (why) throw new HttpError(why === 'offline' ? 503 : 501, why === 'offline' ? 'OFFLINE' : 'UNSUPPORTED', why === 'offline' ? `${node} is offline` : `${node}: the agent is older than 0.17.0 - update it to clone from the panel`);
    const path = String(body?.path || '').trim() || this.defaultClonePath(r, p, node);
    if (!validFolder(path)) throw new HttpError(400, 'BAD_PATH', 'path: a folder like ~/dev/app');
    const job = await this.hub.call({ actor }, node, 'projects.clone', { url: p.url, path });
    if (p.nodes[node]?.excluded) { delete p.nodes[node]; this.save(r); }
    this.scans.delete(node);
    return { ok: true, job, path };
  }

  async setRoots(body: any) {
    const r = await this.registry();
    const node = String(body?.node || '');
    this.hub.get(node);
    const roots = (Array.isArray(body?.roots) ? body.roots : []).map((x: any) => String(x).trim().replace(/\/+$/, '')).filter(Boolean);
    if (!roots.length || roots.length > 10 || !roots.every(validFolder)) throw new HttpError(400, 'BAD_ROOTS', 'roots: 1-10 folders like ~/dev');
    r.nodes[node] = { ...this.settings(r, node), roots: [...new Set<string>(roots)] };
    this.save(r);
    await this.resync(r, [node]);
    return { ok: true };
  }

  async setFolders(body: any) {
    const r = await this.registry();
    const node = String(body?.node || '');
    this.hub.get(node);
    const folders = (Array.isArray(body?.folders) ? body.folders : []).map((x: any) => String(x).trim().replace(/\/+$/, '')).filter(Boolean);
    if (folders.length > 100 || !folders.every(validFolder)) throw new HttpError(400, 'BAD_FOLDERS', 'folders: absolute folders like ~/notes');
    r.nodes[node] = { ...this.settings(r, node), folders: [...new Set<string>(folders)] };
    this.save(r);
    await this.resync(r, [node]);
    return { ok: true };
  }

  // ---------- local projects (0.23.30, panel only) ----------

  /** The folders inside a folder of a machine's home directory, for the folder picker. */
  async dirs(node: string, path: string | null, hidden = false) {
    this.needLocal(node);
    return this.hub.call({ actor: 'longhall:projects' }, node, 'projects.dirs', { path: path || '~', hidden });
  }

  /**
   * A local project: an existing folder (`path`) or a new one (`create`: mkdir -p, optionally `gitInit`) on a machine.
   * The folder leaves the machine's folders without git (it is a project now) and groups sessions in the sidebar.
   */
  async localAdd(body: any, actor = 'web') {
    const r = await this.registry();
    const node = String(body?.node || '');
    this.needLocal(node);
    const raw = String(body?.path || '').trim().replace(/\/+$/, '');
    if (!validFolder(raw)) throw new HttpError(400, 'BAD_PATH', 'path: a folder like ~/dev/notes');
    const name = String(body?.name || '').trim() || posix.basename(raw);
    if (!name || name.length > 80) throw new HttpError(400, 'BAD_NAME', 'name: 1-80 characters');
    const sc0 = await this.scan(node, true);
    const home = sc0.home;
    const want = norm(raw, home);
    const clash = (r.locals || []).find(l => l.node === node && norm(l.path, home) === want);
    if (clash) throw new HttpError(409, 'EXISTS', `${short(want, home)} on ${node} is already the local project ${clash.name}`);
    const owner = r.projects.find(p => { const c = this.cell(p, node, sc0); return c.state === 'ok' && c.path === want; });
    if (owner) throw new HttpError(409, 'EXISTS', `${short(want, home)} on ${node} is the checkout of the project ${owner.name}`);
    let path: string;
    if (body?.create) {
      const res = await this.hub.call({ actor }, node, 'projects.mkdir', { path: raw, gitInit: body?.gitInit === true });
      path = short(String(res.path), home);
    } else {
      const res = await this.hub.call({ actor: 'longhall:projects' }, node, 'projects.dirs', { path: raw });
      path = String(res.path);
    }
    const l: LocalProject = { id: `local:${randomUUID().slice(0, 8)}`, name, node, path, addedAt: new Date().toISOString() };
    r.locals = [...(r.locals || []), l].sort((a, b) => a.name.localeCompare(b.name));
    const s = r.nodes[node];
    if (s?.folders?.some(f => norm(f, home) === want)) r.nodes[node] = { ...this.settings(r, node), folders: s.folders.filter(f => norm(f, home) !== want) };
    this.save(r);
    this.scans.delete(node);
    await this.resync(r, [node]);
    return { ok: true, local: l };
  }

  async localUpdate(body: any) {
    const r = await this.registry();
    const l = this.local(r, String(body?.id || ''));
    const n = String(body?.name ?? '').trim();
    if (!n || n.length > 80) throw new HttpError(400, 'BAD_NAME', 'name: 1-80 characters');
    l.name = n;
    r.locals!.sort((a, b) => a.name.localeCompare(b.name));
    this.save(r);
    return { ok: true, local: l };
  }

  /** Longhall forgets a local project; its folder stays on disk as it is. */
  async localRemove(body: any) {
    const r = await this.registry();
    const l = this.local(r, String(body?.id || ''));
    r.locals = (r.locals || []).filter(x => x !== l);
    this.save(r);
    if (this.hub.machines.has(l.node)) await this.resync(r, [l.node]);
    return { ok: true };
  }

  /**
   * A local project gets its git remote: on its machine `git init` when needed and `git remote add origin <url>`
   * (nothing pushed). Without `url`, the remote its repository already has. It becomes a project (keyed by the remote)
   * with this folder as the checkout on that machine; a project with that remote already gets this checkout.
   */
  async localRemote(body: any, actor = 'web') {
    const r = await this.registry();
    const l = this.local(r, String(body?.id || ''));
    this.needLocal(l.node);
    let url = String(body?.url || '').trim();
    if (url) {
      if (!validRemote(url)) throw new HttpError(400, 'BAD_URL', BAD_URL);
      const res = await this.hub.call({ actor }, l.node, 'projects.addRemote', { path: l.path, url });
      url = String(res.url || url);
    } else {
      const sc = await this.scan(l.node, true);
      const repo = sc.repos.find(x => x.path === norm(l.path, sc.home));
      if (!repo?.url || !repo.remote) throw new HttpError(400, 'BAD_URL', `${BAD_URL} - ${l.path} has none yet`);
      url = repo.url;
    }
    const id = normalizeRemote(url);
    if (!id) throw new HttpError(400, 'BAD_URL', BAD_URL);
    // the registry as it is now (the agent call took a while)
    const r2 = await this.registry();
    let p = r2.projects.find(x => x.id === id);
    const created = !p;
    if (!p) { p = { id, name: l.name, url, addedAt: new Date().toISOString(), nodes: {} }; r2.projects.push(p); r2.projects.sort((a, b) => a.name.localeCompare(b.name)); }
    p.nodes[l.node] = { path: l.path };
    r2.locals = (r2.locals || []).filter(x => x.id !== l.id);
    this.save(r2);
    this.scans.delete(l.node);
    await this.resync(r2);
    return { ok: true, project: p, created };
  }

  private async resync(r: Registry, nodes = this.nodes()) {
    for (const n of nodes) { const sc = await this.scan(n, true); await this.sync(r, n, sc); }
  }
}
