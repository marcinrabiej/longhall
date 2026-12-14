// Armory service (0.10.0): registered armories ({node, path} read and written through that node's agent, or the
// server's own disk), the read-only inventory of every node, desired state, preview, deploy to enrolled nodes, drift
// with "accept into canon" / "overwrite with canon", skills adoption, settings fragments, learned approvals, teams
// (members, invitations, directory mappings) and history. Every write goes to armory_history; auto-commit of armory
// changes is per armory and off by default.
import { HttpError, Hub, armoryAvailable, toolsAvailable, canonAvailable } from '../hub.mjs';
import type { Db } from '../db.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as fsops from '../../../agent/src/armory/fsops.mjs';
import { roleDeliveryErrors, roleErrors } from '../../../agent/src/armory/model.mjs';
import { parseArmory, computeDesired, LoadedArmory, ArmoryRef, ArmoryTree, TreeFile, writablePath, teamMarketplace, DesiredNode, NodeMapping, BINDINGS_FILE, PROJECT_TARGET_NOTE, bindingsErrors, Binding, LIBRARY_PROJECTS_FEATURE, ProjectCheckout, PROJECT_ROLE_NOTE, LOADED_ONCE_NOTE, LIBRARY_REPO_FEATURE, META_FILE, REPO_KEPT_REASON } from '../../../agent/src/armory/model.mjs';
import { mapBack, stripHeader, renderLayer, normLayer } from '../../../agent/src/armory/layers.mjs';
import { TOOL_META, TOOL_IDS, toolMeta, isToolId, itemTool, mcpItem, ToolId } from '../../../agent/src/armory/toolmeta.mjs';
import { validateCanon, canonKey } from '../../../agent/src/armory/mcpcanon.mjs';
import { collectApprovals, addRuleToFragment, addProvenance, LearnedApproval } from '../../../agent/src/armory/approvals.mjs';
import { validName, deepEqual, stableStringify, serializeJson, sha256 } from '../../../agent/src/armory/util.mjs';
import { parseRoleSkillRef, roleSkillRefsErrors, roleSettingsErrors, roleFileErrors } from '../../../agent/src/roles.mjs';
import { validGlob } from '../../../agent/src/armory/teams.mjs';
import { unifiedDiff } from '../../../agent/src/armory/diff.mjs';
import { PROVIDERS, detectHost, newMember } from './invite.mjs';
import { buildLibrary, deriveBindings, expandBindings, desiredPlaces, compareBindings, deliveryPlaces, mirrorEdits, bindingsText, BindingsSource, buildBuiltin, BuiltinMachineFacts, roleSettingsHash } from './library.mjs';
import { buildVisibility, compareVisibility, Visibility, VISIBILITY_KV_PREFIX, visibilityId } from './visibility.mjs';
import { repoSkillState, repoInstruction, filesDiff, REPO_REASONS, RepoPlaceState } from './librepo.mjs';
import { applyBindingOps, bindingsJson, OpResult, sourceErrors, licenceOf, libraryKeyOf, pendingHash, desiredDigest, isAgentPlace } from './libedit.mjs';
import { renderAgent, agentErrors, parseAgentItem, AGENT_FILE, AGENT_META_FILE, LIBRARY_AGENTS_FEATURE, AGENT_DIRS, agentFileName } from '../../../agent/src/armory/agentfmt.mjs';
import { agentReaches } from './library.mjs';
import { importFetch, checkImportUrl, LIBRARY_IMPORT_FEATURE, IMPORT_LIMITS, IMPORT_REFUSALS, normPath } from '../../../agent/src/armory/libimport.mjs';
import { filesHash, skillFilesHash, resolveSection } from '../../../agent/src/armory/model.mjs';
import { appliesTo } from '../../../agent/src/armory/toolmeta.mjs';
import { tmpdir } from 'node:os';
import { Swr, Age, Single } from './libcache.mjs';

/** 0.23.0: the agent of the machine holding the personal armory returns and writes bindings.json. */
export const BINDINGS_FEATURE = 'armory-bindings';
/** 0.23.3: the agent moves a hand-made copy of a library skill out of a checkout (armory.libraryCopy.replace). */
export const COPY_REPLACE_FEATURE = 'library-copy-replace';
/** 0.23.0: the agent loads a role's library skills once (library.json) and its repo: references. */
export const ROLE_SKILL_REFS_FEATURE = 'role-skill-refs';
/** 0.23.4 (contract C2): the agent returns its bundled roles' content and files (roles.list {builtin}, roles.readFile, roles.skillFiles). */
export const ROLES_READ_FEATURE = 'roles-read';
/** 0.23.4: the agent reads and writes <role>.local.md (roles.overlay.read / roles.overlay.write). */
export const ROLE_OVERLAY_FEATURE = 'role-overlay-rw';
/** 0.23.4: the agent applies "replacePrompt" of a role's longhall.json (an older one refuses the key: it is left out). */
export const ROLE_REPLACE_PROMPT_FEATURE = 'role-replace-prompt';
/** 0.23.4: role names (the agent's role-name rule). */
const ROLE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** 0.23.4: the text of a role file is returned up to this size. */
const ROLE_TEXT_MAX = 256 * 1024;
/** 0.23.4: the keys POST /api/armory/library/role-settings may change. */
const ROLE_SETTINGS_SET = ['replacePrompt', 'model', 'effort', 'title', 'description'];
type ProjectSkillsOverview = { overview(refresh: boolean, actor: string, o?: { budgetMs?: number; age?: Age }): Promise<any> };
/** 0.24.0: the projects registry (ProjectsService): per project `cells[node]` = { state, path }. */
type ProjectsSource = { overview(refresh?: boolean, o?: { budgetMs?: number }): Promise<any> };
/** 0.27.0: the item kinds a project binding delivers (skills and agents; a role in a project is a note only). */
const PROJECT_KINDS = ['skill', 'agent'];
/** Project bindings in mode link (delivered by agents with library-projects), optionally only those covering `node`. 0.27.0: agents too. */
const linkBindings = (records: Binding[] | null | undefined, node?: string) => (records || []).filter(b => b?.target?.type === 'project' && (b.target as any).mode === 'link' && PROJECT_KINDS.includes(b.item?.kind) && Array.isArray(b.machines) && (!node || b.machines.includes(node)));
/** 0.24.1: project bindings of skills in mode repo (kept as files in the repository), optionally only those covering `node`. 0.27.0: agents too. */
const repoBindings = (records: Binding[] | null | undefined, node?: string) => (records || []).filter(b => b?.target?.type === 'project' && (b.target as any).mode === 'repo' && PROJECT_KINDS.includes(b.item?.kind) && Array.isArray(b.machines) && (!node || b.machines.includes(node)));
/** The key of one armory.libraryRepo.status answer (node, project; agents separately since 0.27.0). */
const repoStatusKey = (node: string, pid: string, kind: string) => kind === 'agent' ? `${node}\0${pid}\0agent` : `${node}\0${pid}`;
/** 0.27.0: `kind` of a repo route body: skill (default) or agent. */
const repoKind = (k: unknown): 'skill' | 'agent' => k === undefined || k === null || k === 'skill' ? 'skill' : k === 'agent' ? 'agent' : (() => { throw new HttpError(400, 'PARAMS', 'kind: skill or agent'); })();
/** 0.27.0: the library item a project place row or a repo status belongs to (an agent and a skill may share a name). */
const placeKind = (c: any): 'skill' | 'agent' => isAgentPlace(c?.place) ? 'agent' : 'skill';
/** The registry's checkout of every project on one node (path only for a checkout in state ok). */
export function checkoutsOf(po: any, node: string): Record<string, ProjectCheckout> {
  return Object.fromEntries((po?.projects || []).map((p: any) => { const c = p.cells?.[node]; return [p.id, { path: c?.state === 'ok' && c.path ? c.path : null, state: c?.state || 'missing' }]; }));
}
/** The state of one project binding on one machine for the library view (0.24.0). */
export type ProjectPlaceState = 'linked' | 'pending' | 'conflict' | 'drift' | 'loaded once' | 'old agent' | 'no checkout' | 'unknown project' | 'offline' | 'not delivered' | 'error' | RepoPlaceState;

/** 0.23.3: an armory tree with its fingerprint (armory.fs.tree with `since`; older agents answer without a stamp). */
export type StampedTree = ArmoryTree & { stamp?: string; unchanged?: boolean; delta?: boolean; removed?: string[]; paths?: string[] };

export interface ArmoryStore {
  tree(since?: string | null): Promise<StampedTree>;
  read(path: string): Promise<TreeFile | null>;
  write(path: string, content: string, encoding?: 'utf8' | 'base64', mode?: number): Promise<void>;
  remove(path: string): Promise<boolean>;
  git(action: string, p?: any): Promise<any>;
}

/** One file change of a proposal: content null = removal. */
type ProposalFile = { path: string; content: string | null; encoding?: string };
/** 0.23.1: the armory as it would be with a proposal's file changes applied (only for checks; nothing is written). */
function withFiles(a: LoadedArmory, changes: ProposalFile[]): LoadedArmory {
  const files = new Map(a.files);
  for (const f of changes) {
    // a removal of a directory (skills/<name>) takes everything under it
    if (f.content === null) { for (const k of [...files.keys()]) if (k === f.path || k.startsWith(`${f.path}/`)) files.delete(k); }
    else { const encoding = f.encoding === 'base64' ? 'base64' : 'utf8'; files.set(f.path, { path: f.path, encoding, content: f.content, size: encoding === 'base64' ? Buffer.byteLength(f.content, 'base64') : Buffer.byteLength(f.content) }); }
  }
  return parseArmory(a.ref, { root: '', files: [...files.values()] });
}

/** 0.23.0: what a proposal changes that the removal guard must see: bindings.json records, role reference lists. */
function proposalPending(armory: string, files: { path: string; content: string | null; encoding?: string }[]): { records?: Binding[]; roleSkills: Map<string, unknown[] | null> } {
  const out: { records?: Binding[]; roleSkills: Map<string, unknown[] | null> } = { roleSkills: new Map() };
  const json = (f: { content: string | null; encoding?: string }) => { try { return JSON.parse(f.encoding === 'base64' ? Buffer.from(f.content!, 'base64').toString('utf8') : f.content!); } catch { return null; } };
  for (const f of files) {
    if (f.path === BINDINGS_FILE) { const j = f.content === null ? null : json(f); out.records = Array.isArray(j?.bindings) ? j.bindings : []; continue; }
    const m = /^roles\/([^/]+)(\/longhall\.json)?$/.exec(f.path);
    if (!m) continue;
    const j = f.content === null ? null : json(f);
    out.roleSkills.set(`${armory}/${m[1]}`, Array.isArray(j?.skills) ? j.skills : null);
  }
  return out;
}

/**
 * 0.23.0: the roles (`<armory>/<role>`) whose longhall.json "skills" list references the library skill
 * `<section>/<name>` ("private" resolved) and have no copy of it in the role. `override` replaces the list of a role.
 */
export function roleRefsTo(armories: LoadedArmory[], section: string, name: string, override?: Map<string, unknown[] | null>): string[] {
  const out: string[] = [];
  for (const a of armories) {
    for (const r of Object.keys(a.roles).sort()) {
      const key = `${a.name}/${r}`;
      let list: unknown;
      if (override?.has(key)) list = override.get(key);
      else {
        const lj = a.roles[r].find(f => f.path === 'longhall.json');
        try { list = lj ? JSON.parse(lj.encoding === 'utf8' ? lj.content : Buffer.from(lj.content, 'base64').toString('utf8'))?.skills : null; } catch { list = null; }
      }
      if (!Array.isArray(list)) continue;
      if (a.roles[r].some(f => f.path.startsWith(`skills/${name}/`))) continue; // the copy in the role is used
      const hit = list.some(x => { const p = parseRoleSkillRef(x); return typeof p !== 'string' && p.kind === 'library' && p.name === name && resolveSection(p.section, armories)?.name === section; });
      if (hit) out.push(key);
    }
  }
  return out.sort();
}

/** An armory on a node, through that node's agent (armory.fs.*, armory.git). */
export class AgentStore implements ArmoryStore {
  constructor(private hub: Hub, private ref: ArmoryRef, private actor: string) {}
  private call(method: string, p: any) { return this.hub.call({ actor: this.actor }, this.ref.node!, method, { root: this.ref.path, ...p }); }
  tree(since?: string | null) { return this.call('armory.fs.tree', since ? { since } : {}); }
  async read(path: string) { try { return await this.call('armory.fs.read', { path }); } catch (e: any) { if (e instanceof HttpError && e.code === 'NOT_FOUND') return null; throw e; } }
  async write(path: string, content: string, encoding: 'utf8' | 'base64' = 'utf8', mode?: number) { await this.call('armory.fs.write', { path, content, encoding, mode }); }
  async remove(path: string) { return !!(await this.call('armory.fs.remove', { path }))?.removed; }
  git(action: string, p: any = {}) { return this.call('armory.git', { action, ...p }); }
}

/** An armory on the server's own disk. */
export class LocalStore implements ArmoryStore {
  constructor(private ref: ArmoryRef) {}
  private root() { return this.ref.path.startsWith('~/') ? join(homedir(), this.ref.path.slice(2)) : this.ref.path; }
  private wrap<T>(f: () => T): T { try { return f(); } catch (e: any) { if (e instanceof fsops.ArmoryFsError) throw new HttpError(e.code === 'NOT_FOUND' ? 404 : e.code === 'FORBIDDEN' ? 403 : 400, e.code, e.message); throw e; } }
  async tree(since?: string | null) { return this.wrap(() => fsops.readTreeStamped(this.root(), { since: since ?? null })); }
  async read(path: string) {
    return this.wrap(() => {
      const { abs } = fsops.safeArmoryPath(this.root(), path);
      const t = fsops.readText(abs);
      if (t === null) return null;
      return fsops.toTreeFile(path, require0('node:fs').readFileSync(abs));
    });
  }
  async write(path: string, content: string, encoding: 'utf8' | 'base64' = 'utf8', mode?: number) { this.wrap(() => fsops.writeArmoryFile(this.root(), path, content, encoding, mode)); }
  async remove(path: string) { return this.wrap(() => fsops.removeArmoryPath(this.root(), path).removed); }
  async git(action: string, p: any = {}) { try { return await fsops.armoryGit(this.root(), action, p); } catch (e: any) { if (e instanceof fsops.ArmoryFsError) throw new HttpError(400, e.code, e.message); throw e; } }
}
import { createRequire } from 'node:module';
const require0 = createRequire(import.meta.url);

const bad = (msg: string, code = 'PARAMS', status = 400) => new HttpError(status, code, msg);
/**
 * 0.23.3: how a read gets its parts: exact = what is on disk now (deploys), view = cached parts within their
 * lifetimes and a small budget (library views), fresh = everything read again (?fresh=1).
 */
export type ViewMode = 'exact' | 'view' | 'fresh';
/** Agent calls that change what a machine's previews, project folders and repository statuses show. */
const MACHINE_WRITES = new Set(['roles.overlay.write', 'armory.apply', 'armory.enroll', 'armory.unenroll', 'armory.skill.remove', 'armory.mcp.adopt', 'armory.projectSkills.write', 'armory.projectSkills.remove', 'armory.projectSkills.commit', 'armory.projectSkills.link', 'armory.libraryRepo.prepare', 'armory.libraryCopy.replace', 'projects.clone', 'projects.addRemote']);
/** 0.24.1: the preview note when repo-mode places are listed (information only). */
export const REPO_PREVIEW_NOTE = 'library skills kept in repositories (mode "repo") are listed for information: a deploy never prepares branches (Armory > Library: prepare a branch)';
/** 0.23.11: automatic deploy of skill and role changes (kv setting, tick interval, actor of its deploys). */
export const AUTO_DEPLOY_KEY = 'armory.autoDeploy';
export const AUTO_DEPLOY_MS = 120_000;
export const AUTO_DEPLOY_ACTOR = 'auto:armory';
const AUTO_DEPLOY_LAST = 20;
/** change kinds an automatic deploy writes (plus roles: dir:roles/<name>); rules, MCP, settings, guards, marketplaces, team project settings wait for Deploy */
// 0.27.0: library agents (agent, codexAgent, antigravityAgent) are deployed automatically like skills
const AUTO_KINDS = new Set(['skill', 'codexSkill', 'antigravitySkill', 'library-project', 'agent', 'codexAgent', 'antigravityAgent']);
const AUTO_ACTIONS = new Set(['create', 'update', 'delete']);
export const autoEligible = (c: { item: string; kind?: string | null; action: string }) => AUTO_ACTIONS.has(c.action) && (AUTO_KINDS.has(String(c.kind)) || c.item.startsWith('dir:roles/'));
export interface AutoDeploySettings { enabled: boolean; changedAt: string | null; changedBy: string | null }
export interface AutoDeployResult { at: string; node: string; items: string[]; ok: boolean; error?: string }
const text = (f: TreeFile | null) => (f ? (f.encoding === 'utf8' ? f.content : Buffer.from(f.content, 'base64').toString('utf8')) : null);

export interface ArmoryCfg { armories?: { name: string; node?: string | null; path: string; autoCommit?: boolean }[] }

export class ArmoryService {
  /** 0.23.3: per armory the parsed tree, its files and fingerprint, when it was last confirmed and a content version */
  private cache = new Map<string, { a: LoadedArmory; files: TreeFile[]; stamp: string | null; checkedAt: number; dirty?: boolean; ver: number }>();
  private loading = new Single<LoadedArmory>();
  private armoryGen = new Map<string, number>();
  private verSeq = 0;
  /** how long a confirmed armory tree is used without asking the agent again (a write through the hub always asks) */
  static CHECK_MS = 1000;
  /** 0.24.0: the projects registry (set by the server): the checkout of a bound project on each machine */
  projectsSource: ProjectsSource | null = null;
  private inv = new Map<string, { at: number; data: any }>();
  private invRefresh = new Map<string, Promise<any>>();
  log: (m: string) => void = () => {};
  // ---------- 0.23.3: caches of the library views (contract C1 section 3) ----------
  /** how long a library view waits for a part that is being read again before it serves the older one */
  static BUDGET_MS = 150;
  /** a node's preview (what a deploy would change there), per node and desired state */
  static PREVIEW_MS = 20e3;
  private previews = new Swr<any>(ArmoryService.PREVIEW_MS, ArmoryService.BUDGET_MS, 50);
  /** armory.libraryRepo.status per node, project and skills */
  private repoCache = new Swr<any>(30e3, ArmoryService.BUDGET_MS);
  /** 0.23.4: the bundled roles of each machine (roles.list {builtin: true}) */
  private builtinCache = new Swr<BuiltinMachineFacts>(60e3, ArmoryService.BUDGET_MS, 50);
  /** the library view and the pending list: one computation per request kind at a time */
  private views = new Single<any>();
  private desiredMemo: { key: string; value: { desired: Record<string, DesiredNode>; desiredMappings: Record<string, DesiredNode> } } | null = null;
  /** changes with every write through the hub (a view computed after a write never joins one started before it) */
  private gen = 0;

  constructor(private cfg: ArmoryCfg, private db: Db, private hub: Hub) {
    // a write to a machine (a deploy, project skill folders, enrollment, a prepared branch) changes what its previews,
    // repository statuses and inventory say
    hub.on?.('write', (w: { machine: string; method: string }) => { if (MACHINE_WRITES.has(w.method)) this.machineChanged(w.machine); });
  }

  /** Something in an armory changed through the hub: views computed from now on are new computations. */
  changed() { this.gen++; this.pendingCache = null; }
  /** Something on a machine changed through the hub: its previews, repository statuses and inventory are read again. */
  machineChanged(node: string) {
    this.gen++;
    this.pendingCache = null;
    this.previews.invalidate(k => k.startsWith(`${node}\0`));
    this.repoCache.invalidate(k => k.startsWith(`${node}\0`));
    this.builtinCache.invalidate(k => k === node);
    this.inv.delete(node);
  }

  // ---------- registry ----------

  refs(): ArmoryRef[] {
    const out: ArmoryRef[] = [];
    for (const a of this.cfg.armories || []) if (validName(a.name)) out.push({ name: a.name, node: a.node ?? null, path: a.path, autoCommit: a.autoCommit === true, source: 'config' });
    for (const a of this.db.armories()) if (!out.some(x => x.name === a.name)) out.push({ name: a.name, node: a.node, path: a.path, autoCommit: a.autoCommit, source: 'panel' });
    return out;
  }

  ref(name: string): ArmoryRef {
    const r = this.refs().find(x => x.name === name);
    if (!r) throw new HttpError(404, 'NOT_FOUND', `no armory ${name}`);
    return r;
  }

  store(ref: ArmoryRef, actor: string): ArmoryStore {
    const st: ArmoryStore = ref.node ? (this.ensureAvailable(ref.node), new AgentStore(this.hub, ref, actor)) : new LocalStore(ref);
    // 0.23.3: anything written through the hub makes the next read of that armory check its fingerprint at once
    const touch = () => { this.touch(ref.name); this.changed(); };
    return {
      tree: since => st.tree(since),
      read: path => st.read(path),
      write: async (path, content, encoding, mode) => { try { await st.write(path, content, encoding, mode); } finally { touch(); } },
      remove: async path => { try { return await st.remove(path); } finally { touch(); } },
      git: async (action, p) => { try { return await st.git(action, p); } finally { if (action === 'commit') touch(); } },
    };
  }

  async register(body: any, actor: string) {
    const name = String(body?.name || '').trim();
    if (!validName(name)) throw bad('name: letters, digits, . _ - (up to 64)');
    if (this.refs().some(r => r.name === name)) throw bad(`armory ${name} is already registered`, 'EXISTS', 409);
    const node = body?.node ? String(body.node) : null;
    if (node) this.hub.get(node);
    const path = String(body?.path || '').trim();
    if (!(path.startsWith('/') || path.startsWith('~/')) || path.includes('\0')) throw bad('path: an absolute path or ~/... on that machine');
    const ref: ArmoryRef = { name, node, path, autoCommit: body?.autoCommit === true, source: 'panel' };
    const a = parseArmory(ref, await this.store(ref, actor).tree());
    if (!a.manifest) throw bad(`${path} on ${node || 'the server'} has no armory.json`, 'NOT_ARMORY');
    this.db.upsertArmory({ name, node, path, autoCommit: ref.autoCommit }, actor);
    this.history(actor, 'armory.register', { armory: name, node, summary: `registered armory ${name} (${a.kind}) at ${node || 'server'}:${path}, auto-commit ${ref.autoCommit ? 'on' : 'off'}` });
    this.drop(name);
    return { armory: this.summary(ref, a) };
  }

  update(name: string, body: any, actor: string) {
    const ref = this.ref(name);
    if (ref.source === 'config') throw bad(`armory ${name} comes from server.json - change it there`, 'CONFIG');
    const autoCommit = body?.autoCommit === undefined ? ref.autoCommit : body.autoCommit === true;
    this.db.upsertArmory({ name, node: ref.node, path: ref.path, autoCommit }, actor);
    this.history(actor, 'armory.update', { armory: name, summary: `auto-commit ${autoCommit ? 'on' : 'off'}` });
    this.drop(name);
    return { armory: { ...ref, autoCommit } };
  }

  remove(name: string, actor: string) {
    const ref = this.ref(name);
    if (ref.source === 'config') throw bad(`armory ${name} comes from server.json - remove it there`, 'CONFIG');
    this.db.deleteArmory(name);
    this.drop(name);
    this.history(actor, 'armory.remove', { armory: name, summary: `unregistered armory ${name} (the checkout is not touched)` });
    return { ok: true };
  }

  /**
   * One armory, parsed. 0.23.3: the tree is kept per armory with its fingerprint (stamp, computed by the agent from
   * the stat data of every file); a read asks the agent whether the stamp changed (`since`) and gets nothing, only the
   * changed files, or the whole tree. `fresh`:
   * - false: within CHECK_MS of the last check the kept tree is used as it is (a write through the hub always makes
   *   the next read check), else the stamp is checked;
   * - true: the stamp is checked now (exact: what the agent has on disk now);
   * - 'full': the whole tree is read again (GET ?fresh=1).
   * An agent that answers without a stamp (before 0.23.3) is read in full each time, kept for 3 s as before.
   */
  async load(name: string, actor = 'system', fresh: boolean | 'full' = false): Promise<LoadedArmory> {
    const c = this.cache.get(name);
    if (c && !fresh && !c.dirty && Date.now() - c.checkedAt < (c.stamp ? ArmoryService.CHECK_MS : 3000)) return c.a;
    // an exact read (true) never joins a check that started before it; cached reads share one
    const key = `${name}\0${fresh === 'full' ? 'full' : fresh ? `exact\0${++this.verSeq}` : 'check'}`;
    return this.loading.run(key, async () => {
      const ref = this.ref(name);
      const cur = this.cache.get(name);
      const since = fresh !== 'full' && cur?.stamp ? cur.stamp : null;
      const started = Date.now();
      const gen = this.armoryGen.get(name) ?? 0;
      const t = await this.store(ref, actor).tree(since);
      // a write through the hub while the tree was read: this answer may not include it, check again next time
      const dirty = (this.armoryGen.get(name) ?? 0) !== gen;
      if (t.unchanged && cur && cur.stamp === t.stamp) { this.cache.set(name, { ...cur, checkedAt: started, dirty }); return cur.a; }
      let files: TreeFile[];
      if (t.delta && cur && cur.stamp === since) {
        const m = new Map(cur.files.map(f => [f.path, f]));
        for (const p of t.removed || []) m.delete(p);
        for (const f of t.files || []) m.set(f.path, f);
        files = (t.paths || [...m.keys()]).map(p => m.get(p)).filter((f): f is TreeFile => !!f);
        if (files.length !== m.size) return this.load(name, actor, 'full');
      } else if (t.unchanged || t.delta) {
        // an answer for a state this hub does not hold (should not happen): read the whole tree
        return this.load(name, actor, 'full');
      } else files = t.files;
      const a = parseArmory(ref, { root: t.root, files, skipped: t.skipped });
      this.cache.set(name, { a, files, stamp: t.stamp ?? null, checkedAt: started, dirty, ver: ++this.verSeq });
      return a;
    });
  }

  /** Every registered armory (read in parallel), in registry order, with the ones that failed to load. */
  async loadAll(actor = 'system', fresh: boolean | 'full' = false): Promise<{ armories: LoadedArmory[]; errors: { name: string; error: string }[] }> {
    const refs = this.refs();
    const got = await Promise.all(refs.map(r => this.load(r.name, actor, fresh).then(a => ({ a }), (e: any) => ({ e }))));
    const armories: LoadedArmory[] = [];
    const errors: { name: string; error: string }[] = [];
    got.forEach((g: any, i) => { if (g.a) armories.push(g.a); else errors.push({ name: refs[i].name, error: g.e?.message || String(g.e) }); });
    return { armories, errors };
  }

  /** The next read of the armory checks its fingerprint (a write through the hub, or anything that may have changed it). */
  touch(name: string) {
    this.armoryGen.set(name, (this.armoryGen.get(name) ?? 0) + 1);
    const c = this.cache.get(name);
    if (c) c.dirty = true;
  }
  touchAll() { for (const r of this.refs()) this.touch(r.name); }
  /** Forgets an armory completely (registered, changed or removed). */
  private drop(name: string) { this.touch(name); this.touch(name); }
  /** When each armory's content was last confirmed, and a version that changes with its content (derived caches). */
  private armoryVersions(names: string[]): { key: string; oldest: number } {
    let oldest = Date.now();
    const key = names.map(n => { const c = this.cache.get(n); if (c) oldest = Math.min(oldest, c.checkedAt); return `${n}:${c?.ver ?? 'x'}`; }).join(',');
    return { key, oldest };
  }

  summary(ref: ArmoryRef, a: LoadedArmory | null, error?: string) {
    return {
      name: ref.name, node: ref.node, path: ref.path, autoCommit: ref.autoCommit, source: ref.source,
      kind: a?.kind ?? null, title: a?.manifest?.name ?? null, error: error || null,
      counts: a ? { layers: Object.keys(a.layers).length, skills: Object.keys(a.skills).length, fragments: Object.keys(a.fragments).length, nodes: Object.keys(a.nodes).length, guards: Object.keys(a.guards).length, members: a.members.length } : null,
      errors: a?.errors || [],
    };
  }

  // ---------- nodes ----------

  ensureAvailable(node: string) {
    const m = this.hub.get(node);
    const av = armoryAvailable(m.conn.status === 'online' ? m.conn.info : null);
    if (!av.available) throw new HttpError(m.conn.status === 'online' ? 501 : 503, m.conn.status === 'online' ? 'UNSUPPORTED' : 'OFFLINE', `${node}: ${av.reason}`);
  }

  nodes() {
    return [...this.hub.machines.values()].map(m => {
      const online = m.conn.status === 'online';
      const av = armoryAvailable(online ? m.conn.info : null);
      const e = this.db.enrollment(m.def.name);
      const info = online ? m.conn.info : null;
      const tools: Record<string, any> = {};
      for (const t of TOOL_META) {
        const en = this.db.enrollment(m.def.name, t.id);
        const tav = t.id === 'claude' ? av : t.id === 'codex' ? toolsAvailable(info) : canonAvailable(info);
        const ti = m.conn.info?.tools?.[t.id] || null;
        tools[t.id] = { enrolled: !!en, enrolledAt: en?.enrolledAt ?? null, enrolledBy: en?.actor ?? null, available: av.available && tav.available, reason: av.available ? tav.reason : av.reason, installed: ti ? !!ti.installed : null, version: ti?.version ?? null, detail: ti?.detail ?? null };
      }
      return {
        name: m.def.name, status: m.conn.status, agentVersion: m.conn.info?.agentVersion ?? null, protocol: m.conn.info?.protocol ?? 1, platform: m.conn.info?.platform ?? null, available: av.available, reason: av.reason, enrolled: !!e, enrolledAt: e?.enrolledAt ?? null, enrolledBy: e?.actor ?? null,
        canon: canonAvailable(info).available,
        tools,
      };
    });
  }

  async overview(actor: string) {
    const out: any[] = [];
    for (const r of this.refs()) {
      try { out.push(this.summary(r, await this.load(r.name, actor))); } catch (e: any) { out.push(this.summary(r, null, e.message)); }
    }
    return { armories: out, nodes: this.nodes(), tools: TOOL_META.map(t => ({ id: t.id, label: t.label, rulesFile: t.rulesFile, rulesItem: t.rulesItem, skillsDir: t.skillsDir, skillPrefix: t.skillPrefix, mcpConfig: t.mcpConfig, protocol: t.protocol, enrollNote: t.enrollNote })) };
  }

  async detail(name: string, actor: string) {
    const ref = this.ref(name);
    const a = await this.load(name, actor, true);
    let git: any = null;
    try { git = await this.store(ref, actor).git('status'); } catch (e: any) { git = { error: e.message }; }
    return {
      ...this.summary(ref, a), manifest: a.manifest,
      layers: Object.entries(a.layers).map(([path, content]) => ({ path, content })).sort((x, y) => x.path.localeCompare(y.path)),
      skills: Object.entries(a.skills).map(([n, s]) => ({ name: n, description: s.description, hash: s.hash, files: s.files.map(f => f.path), tools: TOOL_IDS.filter(t => !s.meta?.tools || (Array.isArray(s.meta.tools.only) ? s.meta.tools.only.includes(t) : !(s.meta.tools.except || []).includes(t))), meta: s.meta ?? null })),
      mcp: Object.entries(a.mcp).map(([n, c]) => ({ name: n, server: c.server, meta: c.meta, errors: c.errors })),
      fragments: Object.entries(a.fragments).map(([n, f]) => ({ name: n, data: f.data, error: f.error || null })),
      nodes: a.nodes, guards: Object.values(a.guards), roles: Object.keys(a.roles), members: a.members, learned: a.learned, git,
    };
  }

  // ---------- inventory (read-only) ----------

  async inventory(node: string, refresh = false, actor = 'system') {
    const c = this.inv.get(node);
    if (c && !refresh && Date.now() - c.at < 120e3) return { ...c.data, cached: true };
    this.ensureAvailable(node);
    const data = await this.hub.call({ actor }, node, 'inventory.get', {});
    this.inv.set(node, { at: Date.now(), data });
    return data;
  }

  async inventoryAll(refresh = false, actor = 'system') {
    const nodes: Record<string, any> = {};
    await Promise.all([...this.hub.machines.keys()].map(async n => {
      try { nodes[n] = await this.inventory(n, refresh, actor); } catch (e: any) { nodes[n] = { node: n, error: e.message, code: e.code || null }; }
    }));
    return { nodes, at: new Date().toISOString() };
  }

  /** Differences between nodes: global skills, effective CLAUDE.md, user MCP servers, user settings keys, user permission rules. */
  async differences(refresh = false, actor = 'system') {
    const { nodes } = await this.inventoryAll(refresh, actor);
    const ok = Object.entries(nodes).filter(([, v]) => !v.error);
    const names = ok.map(([n]) => n);
    const rows: { category: string; name: string; values: Record<string, string | null>; status: 'same' | 'different' | 'missing' }[] = [];
    const add = (category: string, perNode: Map<string, Map<string, string>>) => {
      const keys = new Set<string>();
      for (const m of perNode.values()) for (const k of m.keys()) keys.add(k);
      for (const k of [...keys].sort()) {
        const values: Record<string, string | null> = {};
        for (const n of names) values[n] = perNode.get(n)?.get(k) ?? null;
        const vs = Object.values(values);
        const status = vs.some(v => v === null) ? 'missing' : new Set(vs).size === 1 ? 'same' : 'different';
        rows.push({ category, name: k, values, status });
      }
    };
    const short = (h: string | null) => (h ? h.slice(0, 10) : 'present');
    const per = (f: (inv: any) => [string, string][]) => new Map(ok.map(([n, inv]) => [n, new Map(f(inv))]));
    add('skill', per(inv => inv.skills.filter((s: any) => s.scope === 'global').map((s: any) => [s.name, short(s.hash)])));
    add('claude.ai skill', per(inv => inv.skills.filter((s: any) => s.scope === 'claude.ai').map((s: any) => [s.name, 'present'])));
    add('CLAUDE.md', per(inv => (inv.claudeMd.exists ? [['effective user CLAUDE.md', short(inv.claudeMd.effectiveHash)]] : [])));
    add('Codex AGENTS.md', per(inv => (inv.codexAgentsMd?.exists ? [['~/.codex/AGENTS.md', short(inv.codexAgentsMd.hash)]] : [])));
    add('Codex skill', per(inv => (inv.codex?.skills || []).filter((s: any) => !s.builtin).map((s: any) => [s.name, short(s.hash)])));
    add('Antigravity GEMINI.md', per(inv => (inv.tools?.antigravity?.rules?.exists ? [['~/.gemini/GEMINI.md', short(inv.tools.antigravity.rules.hash)]] : [])));
    add('Antigravity skill', per(inv => (inv.tools?.antigravity?.skills || []).filter((s: any) => !s.builtin).map((s: any) => [s.name, short(s.hash)])));
    const h = (v: any) => short(sha256(stableStringify(v)));
    add('MCP server', per(inv => inv.mcp.filter((m: any) => m.scope === 'user').map((m: any) => [m.name, h({ t: m.type, c: m.command, a: m.args, u: m.url, e: m.envKeys })])));
    for (const t of ['codex', 'antigravity']) add(`${toolMeta(t).label} MCP server`, per(inv => (inv.tools?.[t]?.mcp?.servers || []).map((m: any) => [m.name, h({ t: m.type, c: m.command, a: m.args, u: m.url, e: m.envKeys })])));
    add('user setting', per(inv => { const s = inv.settings.find((x: any) => x.scope === 'user'); return Object.entries<any>(s?.data || {}).filter(([k]) => k !== 'permissions').map(([k, v]) => [k, h(v)]); }));
    add('user permission', per(inv => inv.permissions.filter((p: any) => p.scope === 'user').map((p: any) => [`${p.kind} ${p.rule}`, 'present'])));
    return { nodes: names, unavailable: Object.entries(nodes).filter(([, v]) => v.error).map(([n, v]) => ({ node: n, error: v.error })), rows };
  }

  /**
   * 0.19.0: the armories as one library with binding records derived from the node mappings (read-only).
   * 0.23.0: with the source of skills and roles (bindings.json or the node mappings) and both variants checked.
   */
  async library(projects: ProjectSkillsOverview, refresh = false, actor = 'system') {
    // 0.23.3: concurrent identical reads share one computation; a read after a write never joins one started before it
    return this.views.run(`library\0${this.gen}\0${refresh ? 'fresh' : ''}`, () => this.libraryView(projects, refresh, actor));
  }

  private async libraryView(projects: ProjectSkillsOverview, fresh: boolean, actor: string) {
    const age = new Age();
    const { armories, errors } = await this.loadAll(actor, fresh ? 'full' : false);
    age.note(this.armoryVersions(this.refs().map(r => r.name)).oldest);
    const nodes = this.nodes();
    const st = this.bindingsState(armories, errors);
    const { desired, desiredMappings, usable } = this.desiredMaps(armories, errors, st, nodes.map(n => n.name));
    const mode: ViewMode = fresh ? 'fresh' : 'view';
    // the project skill folders and the places of the project bindings are read at the same time
    const [pso, projectPlaces, builtin] = await Promise.all([
      projects.overview(fresh, actor, { budgetMs: ArmoryService.BUDGET_MS, age }).then((po: any) => ({ po, error: null as string | null }), (e: any) => ({ po: null, error: (e.message || String(e)) as string })),
      this.projectPlaces(armories, st, null, actor, { mode, age }),
      this.builtinView(armories, actor, { mode, age }),
    ]);
    const po = pso.po, projectsError = pso.error;
    // 0.24.0: project bindings whose project is not registered (a note; the file stays valid)
    if (po && usable) {
      const ids = new Set((po.projects || []).map((p: any) => p.id));
      for (const b of st.records || []) if (b?.target?.type === 'project' && !ids.has((b.target as any).project)) st.notes.push(`bindings.json: ${b.id} (${b.item?.kind} ${b.item?.section}/${b.item?.name} -> project ${(b.target as any).project}): unknown project (not in the projects registry) - nothing is delivered`);
    }
    return { ...buildLibrary({ armories, desired, desiredMappings, bindings: st, nodes, projects: po, projectsError, loadErrors: errors }), builtin, projectPlaces, cachedAt: age.iso() };
  }

  /**
   * 0.23.3: the desired state of every machine from the bindings (when they are the source) and from the node
   * mappings, for the library view and its checks - computed once per version of the armories and machine list.
   */
  private desiredMaps(armories: LoadedArmory[], errors: { name: string; error: string }[], st: BindingsSource, names: string[]) {
    const usable = !!(st.source === 'bindings' && !st.errors.length && st.records);
    const key = `${this.armoryVersions(armories.map(a => a.ref.name)).key}|${errors.map(e => e.name).join(',')}|${names.join(',')}|${usable}`;
    if (this.desiredMemo?.key === key) return { ...this.desiredMemo.value, usable };
    const desiredMappings = Object.fromEntries(names.map(n => [n, computeDesired(n, armories)]));
    const desired = usable ? Object.fromEntries(names.map(n => [n, computeDesired(n, armories, { bindings: st.records! })])) : desiredMappings;
    this.desiredMemo = { key, value: { desired, desiredMappings } };
    return { desired, desiredMappings, usable };
  }

  // ---------- bindings.json (0.23.0) ----------

  /** The personal armory that holds bindings.json: the first registered personal armory that loaded. */
  bindingsHome(armories: LoadedArmory[]): LoadedArmory | null {
    for (const r of this.refs()) { const a = armories.find(x => x.name === r.name); if (a?.kind === 'personal') return a; }
    return null;
  }

  /** Does the agent holding this armory return and write bindings.json? (an armory on the hub's own disk: always) */
  bindingsSupported(ref: ArmoryRef): boolean {
    if (!ref.node) return true;
    const m = this.hub.machines.get(ref.node);
    return !!m && m.conn.status === 'online' && (m.conn.info?.features || []).includes(BINDINGS_FEATURE);
  }

  /** Where skills and roles come from now, with the file's records and problems (never throws). */
  bindingsState(armories: LoadedArmory[], loadErrors: { name: string; error: string }[] = []): BindingsSource {
    const notes: string[] = [];
    const home = this.bindingsHome(armories);
    for (const a of armories) if (a !== home && a.bindingsFile) notes.push(`${a.name}: bindings.json is ignored - only ${home ? `the personal armory ${home.name} (the first registered one)` : 'a personal armory'} holds the bindings`);
    if (!home) return { source: 'mappings', reason: 'no-personal', armory: null, present: false, records: null, errors: [], notes };
    if (!this.bindingsSupported(home.ref)) return { source: 'mappings', reason: 'agent-too-old', armory: home.name, present: !!home.bindingsFile, records: null, errors: [], notes };
    const f = home.bindingsFile;
    if (!f) return { source: 'mappings', reason: 'no-file', armory: home.name, present: false, records: null, errors: [], notes, hash: null };
    const errors = f.error ? [`bindings.json: ${f.error}`] : bindingsErrors(f.data, armories, [...this.hub.machines.keys()], loadErrors);
    const records: Binding[] | null = f.data && typeof f.data === 'object' && Array.isArray(f.data.bindings) ? f.data.bindings : null;
    for (const b of records || []) {
      if (b?.target?.type !== 'project') continue;
      const label = `bindings.json: ${b.id} (${b.item?.kind} ${b.item?.section}/${b.item?.name} -> project ${(b.target as any).project})`;
      if ((b.target as any).mode !== 'link') notes.push(`${label}: ${PROJECT_TARGET_NOTE}`);
      else if (!PROJECT_KINDS.includes(b.item?.kind)) notes.push(`${label}: ${PROJECT_ROLE_NOTE}`);
    }
    return { source: 'bindings', reason: null, armory: home.name, present: true, records, errors, notes, hash: sha256(f.text ?? '') };
  }

  /** The desired state of a node from the current source; an invalid bindings.json refuses (no silent change of skills and roles). */
  private computeFor(node: string, armories: LoadedArmory[], loadErrors: { name: string; error: string }[], pr: { checkouts: Record<string, ProjectCheckout> | null; error: string | null; codexReadsClaude?: boolean } = { checkouts: null, error: null }): DesiredNode {
    const st = this.bindingsState(armories, loadErrors);
    if (st.source === 'bindings') {
      if (st.errors.length || !st.records) throw new HttpError(409, 'BAD_BINDINGS', `${st.armory}: bindings.json is invalid, so skills and roles cannot be previewed or deployed until it is fixed (Armory > Library): ${st.errors.slice(0, 5).join('; ')}${st.errors.length > 5 ? ` (and ${st.errors.length - 5} more)` : ''}`);
      return this.replacePromptGate(node, this.agentsGate(node, st.records, this.libraryGate(node, st.records, pr.error, this.roleRefsNote(node, computeDesired(node, armories, { bindings: st.records, projects: pr.checkouts, codexReadsClaude: pr.codexReadsClaude })))));
    }
    const d = computeDesired(node, armories);
    if (st.reason === 'agent-too-old') d.notes.push(`${st.armory}: the agent holding it does not read bindings.json (upgrade it to 0.23.0) - skills and roles follow the node mappings`);
    return this.replacePromptGate(node, this.roleRefsNote(node, d));
  }

  /** 0.24.0: does the node's agent write library skills into project checkouts? */
  libraryProjectsSupported(node: string): boolean {
    const m = this.hub.machines.get(node);
    return !!m && m.conn.status === 'online' && (m.conn.info?.features || []).includes(LIBRARY_PROJECTS_FEATURE);
  }

  /**
   * 0.24.0: `libraryProjects` goes only to an agent with library-projects (an older one is told about in the preview);
   * without the registry the field is left out, so the agent leaves the checkouts as they are.
   */
  private libraryGate(node: string, records: Binding[], registryError: string | null, d: DesiredNode): DesiredNode {
    const linked = linkBindings(records, node).length;
    if (registryError && linked) d.notes.push(`project skills on ${node} are left as they are: the projects registry could not be read (${registryError})`);
    if (d.libraryProjects && !this.libraryProjectsSupported(node)) {
      delete d.libraryProjects;
      if (linked) d.notes.push(`${node}: the agent is too old for library skills in projects (it does not announce ${LIBRARY_PROJECTS_FEATURE}) - project skills are skipped until it is upgraded`);
    }
    return d;
  }

  /** 0.27.0: does the node's agent write library agents (DesiredTool.agents, project agent places, repo branches)? */
  libraryAgentsSupported(node: string): boolean {
    const m = this.hub.machines.get(node);
    return !!m && m.conn.status === 'online' && (m.conn.info?.features || []).includes(LIBRARY_AGENTS_FEATURE);
  }

  /**
   * 0.27.0: agents go only to an agent that announces library-agents. For an older (or offline) one the fields are left
   * out (absent = leave agents alone, never "remove them") and, when agent bindings cover the node, the preview says so.
   */
  private agentsGate(node: string, records: Binding[], d: DesiredNode): DesiredNode {
    if (this.libraryAgentsSupported(node)) return d;
    let had = false;
    for (const t of Object.values(d.tools || {})) if (t && 'agents' in t) { had = had || !!t.agents?.length; delete t.agents; }
    for (const e of d.libraryProjects || []) { had = had || !!e.agents?.length || !!e.heldAgents?.length; delete e.agents; delete e.heldAgents; }
    const bound = records.some(b => b?.item?.kind === 'agent' && Array.isArray(b.machines) && b.machines.includes(node));
    if (had || bound) d.notes.push(`${node}: the agent is too old for library agents (it does not announce ${LIBRARY_AGENTS_FEATURE}; upgrade it to 0.27.0) - agents are skipped there until it is upgraded`);
    return d;
  }

  /**
   * 0.24.0: the registry's checkouts for a node, needed only when a project binding in mode link covers it (no such
   * binding: an empty map, so the agent removes what it owns). null = not computed (mappings, invalid file, registry
   * unreadable: the field is left out and nothing in any checkout changes).
   */
  private async projectCheckouts(node: string, armories: LoadedArmory[], loadErrors: { name: string; error: string }[], actor = 'system', mode: ViewMode = 'exact'): Promise<{ checkouts: Record<string, ProjectCheckout> | null; error: string | null; codexReadsClaude?: boolean }> {
    const st = this.bindingsState(armories, loadErrors);
    if (st.source !== 'bindings' || st.errors.length || !st.records) return { checkouts: null, error: null };
    if (!linkBindings(st.records, node).length) return { checkouts: {}, error: null };
    if (!this.projectsSource) return { checkouts: null, error: 'this hub has no projects registry' };
    const [codexReadsClaude, reg] = await Promise.all([this.codexReadsClaude(node, actor, mode), this.registry(mode).then(r => ({ r }), (e: any) => ({ e }))]);
    if ('e' in reg) return { checkouts: null, error: (reg as any).e?.message || String((reg as any).e) };
    return { checkouts: checkoutsOf(reg.r, node), error: null, codexReadsClaude };
  }

  /**
   * 0.23.3: the projects registry with the machines' scans: exact = as before (a scan older than 30 s is read again
   * first), view = an older scan is served when the new one takes longer than the budget, fresh = scanned now.
   */
  private registry(mode: ViewMode = 'exact', age?: Age): Promise<any> {
    if (!this.projectsSource) return Promise.resolve(null);
    // one new scan for all the parts of a fresh view (they ask within a moment of each other)
    if (mode === 'fresh' && this.freshReg && Date.now() - this.freshReg.at < 2000) return this.freshReg.p;
    const p = this.projectsSource.overview(mode === 'fresh', mode === 'view' ? { budgetMs: ArmoryService.BUDGET_MS } : {}).then((r: any) => {
      for (const m of r?.machines || []) age?.note(m.scannedAt ? Date.parse(m.scannedAt) : null);
      return r;
    });
    if (mode === 'fresh') { this.freshReg = { at: Date.now(), p }; p.catch(() => { this.freshReg = null; }); }
    return p;
  }
  private freshReg: { at: number; p: Promise<any> } | null = null;

  /**
   * 0.24.1: does Codex on the node read the user's Claude Code skills through the shared ~/.agents/skills link (the
   * inventory's tools.codex.extra.readsClaudeSkills, cached up to 2 minutes)? false when unknown.
   */
  async codexReadsClaude(node: string, actor = 'system', mode: ViewMode = 'exact'): Promise<boolean> {
    const of = (inv: any) => inv?.tools?.codex?.extra?.readsClaudeSkills === true;
    try {
      // 0.23.3: a view serves an older inventory at once and reads a new one in the background
      const c = this.inv.get(node);
      if (mode === 'view' && c) {
        if (Date.now() - c.at >= 120e3 && !this.invRefresh.has(node)) {
          const p = this.inventory(node, true, actor).catch(() => null).finally(() => this.invRefresh.delete(node));
          this.invRefresh.set(node, p);
        }
        return of(c.data);
      }
      return of(await this.inventory(node, mode === 'fresh', actor));
    } catch { return false; }
  }

  /**
   * 0.24.0: per project binding and machine, the state of its places as the node's agent sees them now (a preview of
   * only that project's items): linked, pending, conflict, drift, loaded once, or why there is nothing to ask.
   */
  private async projectPlaces(armories: LoadedArmory[], st: BindingsSource, po: any, actor: string, o: { mode?: ViewMode; age?: Age } = {}) {
    if (st.source !== 'bindings' || st.errors.length || !st.records) return [];
    const recs = st.records.filter(b => b?.target?.type === 'project');
    if (!recs.length) return [];
    const mode = o.mode ?? 'exact';
    let reg: any = po;
    if (this.projectsSource) { try { reg = await this.registry(mode, o.age); } catch {} }
    const known = new Map<string, any>((reg?.projects || []).map((p: any) => [p.id, p]));
    const previews = new Map<string, { changes: any[] } | { error: string }>();
    // 0.23.3: the places come from the same (cached) preview of the whole node as the pending list; machines in parallel
    const statusesP = this.repoStatuses(recs, reg, actor, { mode, age: o.age });
    await Promise.all([...this.hub.machines.keys()].map(async node => {
      if (!linkBindings(recs, node).length || !this.libraryProjectsSupported(node)) return;
      const checkouts = checkoutsOf(reg, node);
      const pids = [...new Set(linkBindings(recs, node).map(b => (b.target as any).project as string))].filter(pid => checkouts[pid]?.path);
      if (!pids.length) return;
      try {
        const { r } = await this.nodePreview(node, actor, { mode, age: o.age });
        previews.set(node, { changes: (r.changes || []).filter((c: any) => c.kind === 'library-project' && pids.includes(c.place?.project)) });
      } catch (e: any) { previews.set(node, { error: e.message || String(e) }); }
    }));
    const statuses = await statusesP;
    const out: any[] = [];
    for (const b of recs) {
      const t = b.target as any;
      const p = known.get(t.project);
      for (const node of b.machines || []) {
        if (!this.hub.machines.has(node)) continue;
        const row: any = { binding: b.id, project: t.project, projectName: p?.name ?? null, mode: t.mode, section: b.item?.section, kind: b.item?.kind, name: b.item?.name, tools: b.tools, node, state: 'pending' as ProjectPlaceState, reason: null as string | null, places: [] as any[] };
        out.push(row);
        const m = this.hub.machines.get(node)!;
        const cell = p?.cells?.[node];
        if (!PROJECT_KINDS.includes(b.item?.kind)) { row.state = 'not delivered'; row.reason = PROJECT_ROLE_NOTE; continue; }
        if (t.mode === 'repo') { this.fillRepoRow(row, b, armories, p, statuses); continue; }
        const isAgent = b.item.kind === 'agent';
        if (t.mode !== 'link') { row.state = 'not delivered'; row.reason = PROJECT_TARGET_NOTE; continue; }
        if (!p) { row.state = 'unknown project'; row.reason = `${t.project} is not in the projects registry - nothing is delivered`; continue; }
        if (m.conn.status !== 'online') { row.state = 'offline'; row.reason = `${node} is offline`; continue; }
        if (!this.libraryProjectsSupported(node)) { row.state = 'old agent'; row.reason = `the agent on ${node} is too old for library skills in projects - project skills are skipped`; continue; }
        if (isAgent && !this.libraryAgentsSupported(node)) { row.state = 'old agent'; row.reason = `the agent on ${node} is too old for library agents (it does not announce ${LIBRARY_AGENTS_FEATURE}) - project agents are skipped`; continue; }
        if (cell?.state !== 'ok' || !cell.path) { row.state = 'no checkout'; row.reason = `no checkout of ${t.project} on ${node}${cell?.state ? ` (${cell.state})` : ''}`; continue; }
        const pv = previews.get(node);
        if (!pv || 'error' in pv) { row.state = 'error'; row.reason = pv && 'error' in pv ? pv.error : 'not read'; continue; }
        row.places = pv.changes.filter((c: any) => c.place?.project === t.project && c.place?.name === b.item.name && placeKind(c) === b.item.kind).map((c: any) => ({ key: c.item, dir: c.place.dir, worktree: c.place.worktree, path: c.path, state: c.state, reason: c.reason ?? null, notes: (c.notes || []).filter((n: string) => n !== c.reason) }));
        const has = (s: string) => row.places.find((x: any) => x.state === s);
        const pick = has('conflict') || has('drift') || has('create') || has('update') || has('remove');
        if (!row.places.length) { row.state = 'not delivered'; row.reason = 'nothing to deliver for these tools'; }
        else if (pick?.state === 'conflict') { row.state = 'conflict'; row.reason = pick.reason; }
        else if (pick?.state === 'drift') { row.state = 'drift'; row.reason = pick.reason; }
        else if (pick) { row.state = 'pending'; row.reason = 'waiting for deploy'; }
        else if (row.places.every((x: any) => x.state === 'skipped' && x.reason === REPO_KEPT_REASON)) { row.state = 'not delivered'; row.reason = REPO_KEPT_REASON; }
        else if (row.places.every((x: any) => x.state === 'skipped')) {
          row.state = 'loaded once'; row.reason = row.places[0].reason || LOADED_ONCE_NOTE;
          // M1: the agent found an entry it does not own at a held place (the session sees two skills of that name)
          const extra = [...new Set(row.places.flatMap((x: any) => x.notes))];
          if (extra.length) row.note = extra.join('; ');
        }
        else { row.state = 'linked'; row.reason = null; }
      }
    }
    return out;
  }

  // ---------- mode repo (0.24.1) ----------

  /** 0.24.1: does the node's agent keep library skills in project repositories (armory.libraryRepo.*)? */
  libraryRepoSupported(node: string): boolean {
    const m = this.hub.machines.get(node);
    return !!m && m.conn.status === 'online' && (m.conn.info?.features || []).includes(LIBRARY_REPO_FEATURE);
  }

  /** 0.24.1: armory.libraryRepo.status per (node, project) of the repo bindings, where the agent can be asked. */
  private async repoStatuses(recs: Binding[], reg: any, actor: string, o: { node?: string; project?: string; fetch?: boolean; mode?: ViewMode; age?: Age } = {}) {
    const out = new Map<string, any>();
    const jobs: Promise<void>[] = [];
    for (const node of this.hub.machines.keys()) {
      if (o.node && node !== o.node) continue;
      const bs = repoBindings(recs, node).filter(b => !o.project || (b.target as any).project === o.project);
      if (!bs.length || !this.libraryRepoSupported(node)) continue;
      const checkouts = checkoutsOf(reg, node);
      // 0.27.0: skills and agents are asked separately (kind agent: an agent with library-agents only)
      for (const kind of ['skill', 'agent'] as const) {
        const kb = bs.filter(b => b.item.kind === kind);
        if (!kb.length || (kind === 'agent' && !this.libraryAgentsSupported(node))) continue;
        for (const pid of new Set(kb.map(b => (b.target as any).project as string))) {
          const path = checkouts[pid]?.path;
          if (!path) continue;
          const names = [...new Set(kb.filter(b => (b.target as any).project === pid).map(b => b.item.name))].sort();
          const params = kind === 'skill' ? { project: path, skills: names, fetch: o.fetch === true } : { project: path, kind: 'agent', agents: names, fetch: o.fetch === true };
          const call = () => this.hub.call({ actor }, node, 'armory.libraryRepo.status', params);
          const key = repoStatusKey(node, pid, kind);
          // 0.23.3: a view takes the repository status from the cache (a short lifetime, refreshed in the background);
          // fetch, the routes that act on a repository and every other caller ask the agent now
          jobs.push((async () => {
            try {
              if ((o.mode === 'view' || o.mode === 'fresh') && !o.fetch) {
                const c = await this.repoCache.get(`${key}\0${path}\0${names.join(',')}`, call, { fresh: o.mode === 'fresh' });
                o.age?.note(c.at);
                out.set(key, c.value);
              } else out.set(key, await call());
            } catch (e: any) { out.set(key, { error: e.message || String(e) }); }
          })());
        }
      }
    }
    await Promise.all(jobs);
    return out;
  }

  /** 0.24.1: state, reason and repository details of one repo binding on one machine (a library view row). */
  private fillRepoRow(row: any, b: Binding, armories: LoadedArmory[], p: any, statuses: Map<string, any>) {
    const node = row.node as string, pid = (b.target as any).project as string;
    const m = this.hub.machines.get(node)!;
    const cell = p?.cells?.[node];
    row.repo = null;
    const set = (state: ProjectPlaceState, reason: string) => { row.state = state; row.reason = reason; };
    if (!p) return set('unknown project', `${pid} is not in the projects registry - nothing is delivered`);
    if (m.conn.status !== 'online') return set('offline', `${node} is offline`);
    if (!this.libraryRepoSupported(node)) return set('old agent', `the agent on ${node} is too old for library skills kept in repositories (it does not announce ${LIBRARY_REPO_FEATURE})`);
    const isAgent = b.item.kind === 'agent';
    if (isAgent && !this.libraryAgentsSupported(node)) return set('old agent', `the agent on ${node} is too old for library agents kept in repositories (it does not announce ${LIBRARY_AGENTS_FEATURE})`);
    if (cell?.state !== 'ok' || !cell.path) return set('no checkout', `no checkout of ${pid} on ${node}${cell?.state ? ` (${cell.state})` : ''}`);
    const st = statuses.get(repoStatusKey(node, pid, b.item.kind));
    if (!st) return set('error', 'not read');
    if (st.error) return set('error', st.error);
    if (st.ok === false) return set('error', `${st.refused}: ${st.detail}`);
    if (!st.base) return set('error', REPO_REASONS.noBase(st.project));
    const a = armories.find(x => x.name === b.item.section);
    const lib = isAgent ? a?.agents?.[b.item.name] : a?.skills[b.item.name];
    if (!lib) return set('error', `section ${b.item.section} has no ${b.item.kind} "${b.item.name}"`);
    const s = ((isAgent ? st.agents : st.skills) || []).find((x: any) => x.name === b.item.name);
    let r = repoSkillState({ hash: lib.hash, section: b.item.section }, s, st.base);
    // 0.27.0: an agent is in sync only when the files rendered for Codex and Antigravity are what the library renders now
    let derived: any = null;
    const extra: string[] = [];
    if (isAgent) {
      const want = this.repoAgentFiles(a!, b.item.name, b.tools || []);
      derived = Object.fromEntries((['codex', 'antigravity'] as const).map(t => {
        const w = want.files.find(f => f.tool === t);
        const d = s?.derived?.[t];
        return [t, { path: d?.path ?? `${AGENT_DIRS[t].project}/${agentFileName(t, b.item.name)}`, wanted: !!w, libraryHash: w ? sha256(w.content) : null, defaultHash: d?.defaultHash ?? null, worktreeHash: d?.worktreeHash ?? null }];
      }));
      const stale = Object.values<any>(derived).some(x => x.wanted && x.defaultHash !== x.libraryHash);
      if (r.state === 'in sync' && stale) r = { state: 'library newer', reason: REPO_REASONS.newerFiles, branch: null };
      extra.push(...want.errors);
    }
    set(r.state, r.reason);
    row.repo = {
      ...(derived ? { derived } : {}),
      path: st.project, base: st.base, baseCommit: st.baseCommit, checkoutBranch: st.checkoutBranch ?? null, fetched: st.fetched ?? null,
      libraryHash: lib.hash, defaultHash: s?.defaultHash ?? null, worktreeHash: s?.worktreeHash ?? null, marker: s?.marker ?? null, worktreeMarker: s?.worktreeMarker ?? null,
      branch: r.branch ? { branch: r.branch.branch, worktree: r.branch.worktree, commit: r.branch.commit, merged: r.branch.merged } : null,
      branches: (s?.branches || []).map((x: any) => ({ branch: x.branch, worktree: x.worktree, commit: x.commit, merged: x.merged, current: x.hash === lib.hash })),
      notes: [...(st.notes || []), ...extra],
    };
  }

  /**
   * 0.27.0: the files a prepared branch puts into a repository for one library agent: the canon
   * .claude/agents/<name>.md always (the marker .claude/agents/.library.json and the status hashes follow it), plus
   * the Codex and Antigravity renderings for the binding's tools the agent reaches. Paths as armory.libraryRepo.prepare
   * takes them. `errors` = tools it cannot be rendered for (left out).
   */
  repoAgentFiles(a: LoadedArmory, name: string, tools: string[]): { files: { tool: ToolId; path: string; content: string }[]; errors: string[] } {
    const ag = a.agents?.[name];
    const out: { tool: ToolId; path: string; content: string }[] = [];
    const errors: string[] = [];
    if (!ag) return { files: out, errors: [`section ${a.name} has no agent "${name}"`] };
    const md = text(ag.files.find(f => f.path === AGENT_FILE) || null) || '';
    for (const t of TOOL_IDS) {
      if (t !== 'claude' && (!tools.includes(t) || !agentReaches(ag, t, name))) continue;
      const r = renderAgent(t, name, md, ag.meta, `${a.name}/${name}`);
      if ('error' in r) { errors.push(`agent ${name} is not rendered for ${toolMeta(t).label}: ${r.error}`); continue; }
      out.push({ tool: t, path: `${AGENT_DIRS[t].project}/${r.file}`, content: r.content });
    }
    return { files: out, errors };
  }

  /** 0.24.1: library view rows of the repo bindings (optionally one node / one project), asking the agents now. */
  private async repoRows(armories: LoadedArmory[], st: BindingsSource, reg: any, actor: string, o: { node?: string; project?: string; fetch?: boolean; mode?: ViewMode; age?: Age } = {}) {
    if (st.source !== 'bindings' || st.errors.length || !st.records) return [];
    const recs = repoBindings(st.records).filter(b => !o.project || (b.target as any).project === o.project);
    if (!recs.length) return [];
    const statuses = await this.repoStatuses(recs, reg, actor, o);
    const known = new Map<string, any>((reg?.projects || []).map((p: any) => [p.id, p]));
    const out: any[] = [];
    for (const b of recs) {
      const t = b.target as any;
      const p = known.get(t.project);
      for (const node of b.machines || []) {
        if (!this.hub.machines.has(node) || (o.node && node !== o.node)) continue;
        const row: any = { binding: b.id, project: t.project, projectName: p?.name ?? null, mode: 'repo', section: b.item.section, kind: b.item.kind, name: b.item.name, tools: b.tools, node, state: 'error', reason: null, places: [] };
        this.fillRepoRow(row, b, armories, p, statuses);
        out.push(row);
      }
    }
    return out;
  }

  /** The armories, a valid bindings.json as the source and the registry, for the repo routes (else 409). */
  private async repoContext(actor: string) {
    const { armories, errors } = await this.loadAll(actor);
    const st = this.bindingsState(armories, errors);
    if (st.source !== 'bindings') throw bad(`bindings.json is not the source of skills now (${st.reason}): library skills kept in repositories need it`, 'NO_BINDINGS', 409);
    if (st.errors.length || !st.records) throw bad(`${st.armory}: bindings.json is invalid: ${st.errors.slice(0, 5).join('; ')}`, 'BAD_BINDINGS', 409);
    if (!this.projectsSource) throw bad('this hub has no projects registry', 'NO_REGISTRY', 501);
    const reg = await this.projectsSource.overview(false);
    return { armories, st, reg, records: st.records };
  }

  /** GET /api/armory/library/repo/status: the repo-mode rows of one project (optionally one machine; fetch on request). */
  async repoStatusView(q: { project?: string | null; machine?: string | null; fetch?: boolean }, actor = 'system') {
    const project = String(q.project || '');
    if (!project) throw bad('project: a project id');
    if (q.machine) this.hub.get(q.machine);
    const { armories, st, reg } = await this.repoContext(actor);
    const p = (reg?.projects || []).find((x: any) => x.id === project);
    const rows = await this.repoRows(armories, st, reg, actor, { project, node: q.machine || undefined, fetch: q.fetch === true });
    return { project, projectName: p?.name ?? null, known: !!p, rows, at: new Date().toISOString() };
  }

  /** The machine, its checkout and the repo bindings of a project for prepare / accept (refusals as HTTP errors). */
  private repoTarget(records: Binding[], reg: any, project: unknown, machine: unknown, kind: 'skill' | 'agent' = 'skill') {
    const pid = String(project || ''), node = String(machine || '');
    if (!pid) throw bad('project: a project id');
    if (!node) throw bad('machine: the machine whose checkout is used');
    const m = this.hub.get(node);
    const bound = repoBindings(records, node).filter(b => (b.target as any).project === pid && b.item.kind === kind);
    if (!bound.length) throw bad(`no ${kind} is bound to ${pid} in mode "repo" on ${node}`, 'NOT_BOUND', 404);
    const p = (reg?.projects || []).find((x: any) => x.id === pid);
    if (!p) throw bad(`${pid} is not in the projects registry`, 'UNKNOWN_PROJECT', 404);
    if (m.conn.status !== 'online') throw bad(`${node} is offline`, 'OFFLINE', 503);
    if (!this.libraryRepoSupported(node)) throw bad(`${node}: the agent is too old for library skills kept in repositories (it does not announce ${LIBRARY_REPO_FEATURE}) - upgrade it`, 'UNSUPPORTED', 501);
    if (kind === 'agent' && !this.libraryAgentsSupported(node)) throw bad(`${node}: the agent is too old for library agents (it does not announce ${LIBRARY_AGENTS_FEATURE}) - upgrade it`, 'UNSUPPORTED', 501);
    const cell = checkoutsOf(reg, node)[pid];
    if (!cell?.path) throw bad(`no checkout of ${pid} on ${node} (${cell?.state || 'missing'})`, 'NO_CHECKOUT', 409);
    return { pid, node, p, path: cell.path, bound };
  }

  /**
   * POST /api/armory/library/repo/prepare {project, machine, skills?, branch?, confirm?}: without confirm what would be
   * written (a dry run of the agent, same checks); with confirm a new branch in a new worktree with one commit. Never
   * pushes, merges or messages anyone; the response carries the instruction text for whoever merges it.
   */
  async repoPrepare(body: any, actor: string) {
    const kind = repoKind(body?.kind);
    if (kind === 'agent') return this.repoPrepareAgents(body, actor);
    const { armories, records, reg } = await this.repoContext(actor);
    const { pid, node, p, path, bound } = this.repoTarget(records, reg, body?.project, body?.machine);
    const want: string[] | null = body?.skills === undefined || body?.skills === null ? null : Array.isArray(body.skills) ? body.skills.map(String) : (() => { throw bad('skills: a list of skill names'); })();
    if (body?.branch !== undefined && body?.branch !== null && typeof body.branch !== 'string') throw bad('branch: a branch name');
    const byName = new Map<string, Binding>();
    for (const b of bound) {
      const cur = byName.get(b.item.name);
      if (cur && cur.item.section !== b.item.section) throw bad(`two repo bindings put different skills named ${b.item.name} into ${pid} (${cur.item.section}, ${b.item.section})`, 'CONFLICT', 409);
      byName.set(b.item.name, b);
    }
    for (const n of want || []) if (!byName.has(n)) throw bad(`${n} is not bound to ${pid} in mode "repo" on ${node}`, 'NOT_BOUND', 404);
    const names = (want || [...byName.keys()]).filter((n, i, a) => a.indexOf(n) === i).sort();
    if (!names.length) throw bad('skills: at least one skill');
    const skills = names.map(n => {
      const b = byName.get(n)!;
      const s = armories.find(a => a.name === b.item.section)?.skills[n];
      if (!s) throw bad(`section ${b.item.section} has no skill "${n}"`, 'NOT_FOUND', 404);
      return { name: n, section: b.item.section, hash: s.hash, files: s.files.filter(f => f.path !== META_FILE).map(f => ({ path: f.path, content: f.content, encoding: f.encoding, ...(f.mode ? { mode: f.mode } : {}) })) };
    });
    const confirm = body?.confirm === true;
    const r = await this.hub.call({ actor }, node, 'armory.libraryRepo.prepare', { project: path, skills, ...(body?.branch ? { branch: body.branch } : {}), confirm });
    const base = { project: pid, projectName: p?.name ?? null, machine: node, path: r.project ?? path, dryRun: !confirm, refused: r.ok === false ? r.refused : null, detail: r.ok === false ? r.detail : null,
      branch: r.branch ?? null, worktree: r.worktree ?? null, base: r.base ?? null, baseCommit: r.baseCommit ?? null, skills: r.skills ?? skills.map(s => ({ name: s.name, section: s.section, hash: s.hash, files: s.files.length })) };
    if (!confirm) return { ...base, written: false };
    if (r.ok === false) {
      this.history(actor, 'library.repo.prepare', { node, summary: `refused to prepare a branch in ${pid}: ${r.refused}`, ok: false, error: `${r.refused}: ${r.detail}`, data: { project: pid, skills: names, cleanup: r.cleanup ?? null } });
      throw new HttpError(409, 'REFUSED', `${r.refused}: ${r.detail}`, { refused: r.refused, detail: r.detail, cleanup: r.cleanup ?? null });
    }
    const instruction = repoInstruction({ projectName: p?.name ?? null, project: pid, machine: node, branch: r.branch, worktree: r.worktree, commit: r.commit, base: r.base, baseCommit: r.baseCommit, skills: skills.map(s => ({ name: s.name, section: s.section })) });
    this.history(actor, 'library.repo.prepare', { node, summary: `prepared branch ${r.branch} in ${pid} on ${node} (${names.join(', ')}); not pushed`, data: { project: pid, branch: r.branch, worktree: r.worktree, commit: r.commit, skills: names } });
    return { ...base, written: true, commit: r.commit, files: r.files ?? [], pushed: false, instruction };
  }

  /**
   * 0.27.0: POST /api/armory/library/repo/prepare {kind: "agent", project, machine, agents?, branch?, confirm?}: the
   * same for library agents. The hub renders the files (repoAgentFiles) and sends them with the paths the agent accepts
   * (.claude/agents/<n>.md, .codex/agents/<n>.toml, .agents/agents/<n>.md); every refusal of the skill prepare applies.
   */
  private async repoPrepareAgents(body: any, actor: string) {
    const { armories, records, reg } = await this.repoContext(actor);
    const { pid, node, p, path, bound } = this.repoTarget(records, reg, body?.project, body?.machine, 'agent');
    const want: string[] | null = body?.agents === undefined || body?.agents === null ? null : Array.isArray(body.agents) ? body.agents.map(String) : (() => { throw bad('agents: a list of agent names'); })();
    if (body?.branch !== undefined && body?.branch !== null && typeof body.branch !== 'string') throw bad('branch: a branch name');
    const byName = new Map<string, { section: string; tools: Set<string> }>();
    for (const b of bound) {
      const cur = byName.get(b.item.name);
      if (cur && cur.section !== b.item.section) throw bad(`two repo bindings put different agents named ${b.item.name} into ${pid} (${cur.section}, ${b.item.section})`, 'CONFLICT', 409);
      if (cur) for (const t of b.tools || []) cur.tools.add(t); else byName.set(b.item.name, { section: b.item.section, tools: new Set(b.tools || []) });
    }
    for (const n of want || []) if (!byName.has(n)) throw bad(`${n} is not bound to ${pid} in mode "repo" on ${node}`, 'NOT_BOUND', 404);
    const names = (want || [...byName.keys()]).filter((n, i, a) => a.indexOf(n) === i).sort();
    if (!names.length) throw bad('agents: at least one agent');
    const notes: string[] = [];
    const agents = names.map(n => {
      const b = byName.get(n)!;
      const a = armories.find(x => x.name === b.section);
      const ag = a?.agents?.[n];
      if (!a || !ag) throw bad(`section ${b.section} has no agent "${n}"`, 'NOT_FOUND', 404);
      if (ag.errors.length) throw bad(`${b.section}/${n}: the agent has errors - fix it first (${ag.errors.join('; ')})`, 'BAD_AGENT', 409);
      const r = this.repoAgentFiles(a, n, [...b.tools]);
      notes.push(...r.errors);
      return { name: n, section: b.section, hash: ag.hash, files: r.files.map(f => ({ path: f.path, content: f.content })) };
    });
    const confirm = body?.confirm === true;
    const r = await this.hub.call({ actor }, node, 'armory.libraryRepo.prepare', { project: path, kind: 'agent', agents, ...(body?.branch ? { branch: body.branch } : {}), confirm });
    const base = { kind: 'agent', project: pid, projectName: p?.name ?? null, machine: node, path: r.project ?? path, dryRun: !confirm, refused: r.ok === false ? r.refused : null, detail: r.ok === false ? r.detail : null,
      branch: r.branch ?? null, worktree: r.worktree ?? null, base: r.base ?? null, baseCommit: r.baseCommit ?? null, agents: r.agents ?? agents.map(x => ({ name: x.name, section: x.section, hash: x.hash, files: x.files.map(f => f.path) })), notes };
    if (!confirm) return { ...base, written: false };
    if (r.ok === false) {
      this.history(actor, 'library.repo.prepare', { node, summary: `refused to prepare a branch with agents in ${pid}: ${r.refused}`, ok: false, error: `${r.refused}: ${r.detail}`, data: { project: pid, agents: names, cleanup: r.cleanup ?? null } });
      throw new HttpError(409, 'REFUSED', `${r.refused}: ${r.detail}`, { refused: r.refused, detail: r.detail, cleanup: r.cleanup ?? null });
    }
    const instruction = repoInstruction({ projectName: p?.name ?? null, project: pid, machine: node, branch: r.branch, worktree: r.worktree, commit: r.commit, base: r.base, baseCommit: r.baseCommit, skills: agents.map(x => ({ name: x.name, section: x.section })) }).replace('with library skills', 'with library agents').replace('\nSkills: ', '\nAgents: ');
    this.history(actor, 'library.repo.prepare', { node, summary: `prepared branch ${r.branch} in ${pid} on ${node} (agents ${names.join(', ')}); not pushed`, data: { project: pid, branch: r.branch, worktree: r.worktree, commit: r.commit, agents: names } });
    return { ...base, written: true, commit: r.commit, files: r.files ?? [], pushed: false, instruction };
  }

  /**
   * POST /api/armory/library/repo/accept {project, machine, name, section, from?, confirm?}: the skill's files from the
   * repository (working tree or default branch) into the library section, replacing the library skill through the
   * same write path as addSkill with replace. Without confirm the diff summary only.
   */
  async repoAccept(body: any, actor: string) {
    const kind = repoKind(body?.kind);
    if (kind === 'agent') return this.repoAcceptAgent(body, actor);
    const { armories, records, reg } = await this.repoContext(actor);
    const { pid, node, p, path, bound } = this.repoTarget(records, reg, body?.project, body?.machine);
    const name = String(body?.name || ''), section = String(body?.section || '');
    if (!validName(name)) throw bad('name: a skill name');
    if (!bound.some(b => b.item.name === name && b.item.section === section)) throw bad(`${section}/${name} is not bound to ${pid} in mode "repo" on ${node}`, 'NOT_BOUND', 404);
    const from = body?.from === undefined || body?.from === null || body?.from === 'worktree' ? 'worktree' : body?.from === 'default' ? 'default' : (() => { throw bad('from: worktree | default'); })();
    const a = armories.find(x => x.name === section);
    const cur = a?.skills[name];
    if (!a || !cur) throw bad(`section ${section} has no skill "${name}"`, 'NOT_FOUND', 404);
    const r = await this.hub.call({ actor }, node, 'armory.libraryRepo.read', { project: path, name, from });
    if (r.ok === false) throw new HttpError(409, 'REFUSED', `${r.refused}: ${r.detail}`, { refused: r.refused, detail: r.detail });
    const files: TreeFile[] = (r.files || []).filter((f: TreeFile) => f.path !== META_FILE);
    const d = filesDiff(cur.files, files);
    const same = !d.added.length && !d.removed.length && !d.changed.length;
    const out = { project: pid, projectName: p?.name ?? null, machine: node, name, section, from, path: r.project, base: r.base ?? null, baseCommit: r.baseCommit ?? null, hash: r.hash, libraryHash: cur.hash, same, ...d };
    if (body?.confirm !== true || same) return { ...out, written: false, commit: null };
    const w = await this.addSkill(section, name, files, { replace: true, message: `Accept skill ${name} from ${pid}`, action: 'library.repo.accept', summary: `accepted ${section}/${name} from ${pid} on ${node} (${from}: ${d.added.length} added, ${d.removed.length} removed, ${d.changed.length} changed)`, node }, actor);
    this.pendingCache = null;
    return { ...out, written: true, paths: w.paths, commit: w.commit };
  }

  /**
   * 0.27.0: POST /api/armory/library/repo/accept {kind: "agent", project, machine, name, section, from?, confirm?}:
   * .claude/agents/<name>.md from the repository into agents/<name>/AGENT.md (longhall.json kept). The Codex and
   * Antigravity files in the repository are renderings: they are never read back.
   */
  private async repoAcceptAgent(body: any, actor: string) {
    const { armories, records, reg } = await this.repoContext(actor);
    const { pid, node, p, path, bound } = this.repoTarget(records, reg, body?.project, body?.machine, 'agent');
    const name = String(body?.name || ''), section = String(body?.section || '');
    if (!validName(name)) throw bad('name: an agent name');
    if (!bound.some(b => b.item.name === name && b.item.section === section)) throw bad(`${section}/${name} is not bound to ${pid} in mode "repo" on ${node}`, 'NOT_BOUND', 404);
    const from = body?.from === undefined || body?.from === null || body?.from === 'worktree' ? 'worktree' : body?.from === 'default' ? 'default' : (() => { throw bad('from: worktree | default'); })();
    const a = armories.find(x => x.name === section);
    const cur = a?.agents?.[name];
    if (!a || !cur) throw bad(`section ${section} has no agent "${name}"`, 'NOT_FOUND', 404);
    const r = await this.hub.call({ actor }, node, 'armory.libraryRepo.read', { project: path, kind: 'agent', name, from });
    if (r.ok === false) throw new HttpError(409, 'REFUSED', `${r.refused}: ${r.detail}`, { refused: r.refused, detail: r.detail });
    const files: TreeFile[] = (r.files || []).filter((f: TreeFile) => f.path === AGENT_FILE).map((f: any) => ({ path: AGENT_FILE, content: f.content, encoding: f.encoding === 'base64' ? 'base64' : 'utf8', size: f.size ?? Buffer.byteLength(f.content) }));
    if (!files.length) throw bad(`${pid} on ${node} has no .claude/agents/${name}.md (${from})`, 'NOT_FOUND', 404);
    const d = filesDiff(cur.files, files);
    const same = !d.added.length && !d.removed.length && !d.changed.length;
    const out = { kind: 'agent', project: pid, projectName: p?.name ?? null, machine: node, name, section, from, path: r.project, base: r.base ?? null, baseCommit: r.baseCommit ?? null, hash: r.hash ?? filesHash(files), libraryHash: cur.hash, same, ...d };
    if (body?.confirm !== true || same) return { ...out, written: false, commit: null };
    const md = text(files[0])!;
    const errs = agentErrors(name, [{ path: AGENT_FILE, content: md }], cur.meta);
    if (errs.length) throw bad(`the repository's agent cannot be accepted: ${errs.join('; ')}`, 'BAD_AGENT');
    const w = await this.addAgent(section, name, md, undefined, { replace: true, message: `Accept agent ${name} from ${pid}`, action: 'library.repo.accept', summary: `accepted agent ${section}/${name} from ${pid} on ${node} (${from})`, node }, actor);
    this.pendingCache = null;
    return { ...out, written: true, paths: w.paths, commit: w.commit };
  }

  /**
   * 0.23.0: a role with skill references works on every agent (the library skills are copied into the role), but only
   * an agent with role-skill-refs loads them once and loads repo references: say so for an older (or offline) agent.
   */
  /**
   * 0.23.4: "replacePrompt" in a delivered role's longhall.json goes only to an agent that announces role-replace-prompt
   * (an older agent refuses unknown keys, so the whole role would stop working): for an older one the key is left out
   * (the role text is appended as before) and the preview says so.
   */
  private replacePromptGate(node: string, d: DesiredNode): DesiredNode {
    const m = this.hub.machines.get(node);
    if (!m || m.conn.status !== 'online' || (m.conn.info?.features || []).includes(ROLE_REPLACE_PROMPT_FEATURE)) return d;
    for (const x of d.dirs) {
      if (!x.rel.startsWith('roles/')) continue;
      const lj = x.files.find(f => f.path === 'longhall.json');
      if (!lj) continue;
      let y: any;
      try { y = JSON.parse(lj.encoding === 'utf8' ? lj.content : Buffer.from(lj.content, 'base64').toString('utf8')); } catch { continue; }
      if (!y || typeof y !== 'object' || Array.isArray(y) || !('replacePrompt' in y)) continue;
      const { replacePrompt, ...rest } = y;
      const content = serializeJson(rest, lj.encoding === 'utf8' ? lj.content : null);
      x.files = x.files.map(f => f === lj ? { ...lj, encoding: 'utf8' as const, content, size: Buffer.byteLength(content) } : f);
      x.hash = filesHash(x.files);
      if (replacePrompt === true) d.notes.push(`${x.rel}: the agent on ${node} does not apply replacePrompt (it does not announce ${ROLE_REPLACE_PROMPT_FEATURE}; upgrade it to 0.23.4) - the role text of the roles it extends is still included there`);
    }
    return d;
  }

  private roleRefsNote(node: string, d: DesiredNode): DesiredNode {
    const m = this.hub.machines.get(node);
    if (!m || m.conn.status !== 'online' || (m.conn.info?.features || []).includes(ROLE_SKILL_REFS_FEATURE)) return d;
    for (const x of d.dirs) {
      if (!x.rel.startsWith('roles/')) continue;
      const lib = x.files.find(f => f.path === 'library.json');
      if (!lib) continue;
      let repo = 0;
      try { repo = (JSON.parse(lib.content).repo || []).length; } catch {}
      d.notes.push(`${x.rel}: the agent on ${node} does not read library.json (upgrade it to 0.23.0) - the role's library skills load as role copies even where the session has them already${repo ? `, and its ${repo} project skill reference(s) are not loaded` : ''}`);
    }
    return d;
  }

  /**
   * "Use bindings.json": the file derived from the node mappings (deriveBindings, stable ids) and the checks that it
   * describes exactly what the deploy delivers now. Without confirm a preview; with confirm it is written (refused
   * when the file exists, an armory did not load, or any check shows a difference).
   */
  async initBindings(body: any, actor: string) {
    this.touchAll();
    const { armories, errors } = await this.loadAll(actor);
    const home = this.bindingsHome(armories);
    if (!home) throw new HttpError(409, 'NO_PERSONAL', 'no personal armory is registered (or it could not be loaded) - bindings.json lives in the personal armory');
    if (!this.bindingsSupported(home.ref)) throw new HttpError(501, 'UNSUPPORTED', `${home.ref.node}: the agent holding ${home.name} does not read bindings.json - upgrade it to 0.23.0 first`);
    if (home.bindingsFile) throw new HttpError(409, 'EXISTS', `${home.name} has a bindings.json already - change it instead (it is the source of skills and roles now)`);
    const machines = [...this.hub.machines.keys()];
    const derived = deriveBindings(armories, machines);
    const fromMappings = Object.fromEntries(machines.map(n => [n, computeDesired(n, armories)]));
    const fromFile = Object.fromEntries(machines.map(n => [n, computeDesired(n, armories, { bindings: derived })]));
    const check = {
      // the records describe exactly what the deploy computes now (the 0.19.0 check)
      mappings: compareBindings(expandBindings(derived, armories), desiredPlaces(fromMappings, armories)),
      // the deploy computed from the file delivers exactly what it delivers now (skills per tool, roles, guards, team plugins)
      delivery: compareBindings(deliveryPlaces(fromFile), deliveryPlaces(fromMappings)),
    };
    const content = bindingsText(derived);
    const invalid = bindingsErrors(JSON.parse(content), armories, machines, errors);
    const mirror = mirrorEdits(home, derived, machines);
    const refused = errors.length ? `not every armory could be loaded (${errors.map(e => `${e.name}: ${e.error}`).join('; ')}) - the file would leave its skills and roles out`
      : !check.mappings.ok ? `the bindings derived from the node mappings differ from what the deploy delivers now in ${check.mappings.count} place(s)`
      : !check.delivery.ok ? `a deploy from the derived bindings.json would change ${check.delivery.count} place(s)`
      : invalid.length ? invalid.join('; ') : null;
    const out = { armory: home.name, path: BINDINGS_FILE, content, bindings: derived, check, errors: invalid, mirror: mirror.edits.map(e => ({ path: e.path, skills: e.skills, roles: e.roles })), notes: mirror.notes, refused, written: false, commit: null as any };
    if (body?.confirm !== true) return out;
    if (refused) throw new HttpError(409, 'CHECK_FAILED', `bindings.json was not written: ${refused}`);
    const w = await this.writeBindings(home.name, content, actor, 'Use bindings.json (derived from the node mappings)');
    return { ...out, written: true, commit: w.commit, mirror: w.mirror, notes: w.notes };
  }

  /**
   * Content checks of bindings.json before a write or a proposal: the right armory, an agent that reads it, valid records.
   * 0.23.1: `overlay` = the file changes of a proposal (in armory `name`, removals with content null): the records are
   * checked against that armory with them applied, so a proposal may add a skill and its binding together.
   */
  private async validateBindings(name: string, content: string, overlay?: ProposalFile[]) {
    // checks before a write read what is on disk now (the armories' fingerprints)
    const loaded = await this.loadAll('system', true);
    const errors = loaded.errors;
    const armories = overlay?.length ? loaded.armories.map(a => a.name === name ? withFiles(a, overlay) : a) : loaded.armories;
    const home = this.bindingsHome(armories);
    if (!home || home.name !== name) throw bad(`bindings.json belongs in the personal armory ${home?.name ?? '(none registered)'} - it is ignored anywhere else`, 'BAD_BINDINGS');
    if (!this.bindingsSupported(home.ref)) throw new HttpError(501, 'UNSUPPORTED', `${home.ref.node}: the agent holding ${home.name} does not read bindings.json - upgrade it to 0.23.0 first`);
    const errs = bindingsErrors(JSON.parse(content), armories, [...this.hub.machines.keys()], errors);
    if (errs.length) throw bad(errs.join('; '), 'BAD_BINDINGS');
  }

  /**
   * Writes bindings.json (as given, byte for byte) and the rollback mirror in nodes/<node>.json, then auto-commits all
   * of it in one commit when the armory has auto-commit on.
   */
  async writeBindings(name: string, content: string, actor: string, summary?: string, extraPaths: string[] = []) {
    await this.validateBindings(name, content);
    const ref = this.ref(name);
    const store = this.store(ref, actor);
    await store.write(BINDINGS_FILE, content, 'utf8');
    this.touch(name);
    const m = await this.applyMirror(name, actor);
    // 0.23.4: files written together with the bindings (a built-in role's new layer) go into the same commit
    const commit = await this.autoCommit(ref, [...extraPaths, BINDINGS_FILE, ...m.paths], summary || `Edit ${BINDINGS_FILE}`, actor);
    this.history(actor, 'bindings.write', { armory: name, summary: `${summary || `edited ${BINDINGS_FILE}`}${m.paths.length ? `; rollback mirror in ${m.paths.join(', ')}` : ''}`, data: { path: BINDINGS_FILE, mirror: m.paths, commit } });
    return { ok: true, path: BINDINGS_FILE, commit, mirror: m.edits, notes: m.notes };
  }

  /** Rewrites the skills and roles lists of the home armory's nodes files from its bindings.json (no commit, no history). */
  private async applyMirror(name: string, actor: string) {
    const home = await this.load(name, actor, true);
    const records: Binding[] = Array.isArray(home.bindingsFile?.data?.bindings) ? home.bindingsFile!.data.bindings : [];
    const r = mirrorEdits(home, records, [...this.hub.machines.keys()]);
    const store = this.store(home.ref, actor);
    for (const e of r.edits) await store.write(e.path, e.content, 'utf8');
    if (r.edits.length) this.touch(name);
    return { paths: r.edits.map(e => e.path), edits: r.edits.map(e => ({ path: e.path, skills: e.skills, roles: e.roles })), notes: r.notes };
  }

  // ---------- library editing, deploy bar, import (0.25.x, slice B5) ----------

  /** set by the server: the project skills service (the library view's copies; reading a project skill for an import) */
  projectSkills: { overview(refresh: boolean, actor: string): Promise<any>; read(q: any, actor: string): Promise<any> } | null = null;
  private libLock: Promise<unknown> = Promise.resolve();
  /** library writes one at a time (each checks its expectHash against what is stored right before writing) */
  private serial<T>(f: () => Promise<T>): Promise<T> { const r = this.libLock.then(f, f); this.libLock = r.catch(() => {}); return r; }
  private projectsView(): ProjectSkillsOverview { return this.projectSkills || { overview: async () => { throw new Error('project skills are not available'); } }; }
  private async registryIds(): Promise<Set<string> | null> {
    if (!this.projectsSource) return null;
    try { return new Set(((await this.projectsSource.overview(false))?.projects || []).map((p: any) => p.id)); } catch { return null; }
  }

  /** The stored bindings.json for an edit (fresh read); refuses when it is not the source yet. */
  private async bindingsForEdit(actor: string) {
    this.touchAll();
    const { armories, errors } = await this.loadAll(actor);
    const st = this.bindingsState(armories, errors);
    const home = this.bindingsHome(armories);
    if (st.source !== 'bindings' || !home?.bindingsFile) {
      throw new HttpError(409, 'NO_BINDINGS', st.reason === 'no-personal' ? 'no personal armory is registered (or it could not be loaded): bindings.json lives in the personal armory'
        : st.reason === 'agent-too-old' ? `the agent holding ${st.armory} does not read bindings.json (upgrade it to 0.23.0): the library cannot be edited yet`
        : `${st.armory} has no bindings.json yet: switch the source first (Armory > Library: Use bindings.json), then edit where skills and roles go`);
    }
    const f = home.bindingsFile;
    if (f.error || !f.data || typeof f.data !== 'object') throw new HttpError(409, 'BAD_BINDINGS', `bindings.json in ${home.name} cannot be read (${f.error || 'not a JSON object'}): fix the file first`);
    return { armories, errors, home, data: f.data, hash: sha256(f.text) };
  }

  /** Applies binding operations and writes the result through writeBindings (mirror, auto-commit). No lock, no expectHash: callers hold it. */
  private async bindingsOps(ops: unknown, actor: string, summary: string | null, expectHash?: string, armoriesOverride?: (a: LoadedArmory[]) => LoadedArmory[], extraPaths: string[] = []) {
    const cur = await this.bindingsForEdit(actor);
    if (expectHash !== undefined && expectHash !== cur.hash) throw new HttpError(409, 'STALE', `bindings.json changed since it was read: reload the library and make the change again`, { hash: cur.hash, bindings: cur.data.bindings ?? null });
    const machines = [...this.hub.machines.keys()];
    const armories = armoriesOverride ? armoriesOverride(cur.armories) : cur.armories;
    const r = applyBindingOps(cur.data, ops, { armories, machines, projects: await this.registryIds() });
    if (r.errors.length) throw new HttpError(400, 'BAD_OP', r.errors.join('; '), { errors: r.errors });
    const errs = bindingsErrors(r.data, armories, machines, cur.errors);
    if (errs.length) throw new HttpError(400, 'BAD_BINDINGS', errs.join('; '), { errors: errs });
    if (!r.changed) return { changed: false, hash: cur.hash, results: r.results, commit: null as any, mirror: [] as any[], notes: [] as string[], data: r.data, cur };
    if (armoriesOverride) return { changed: true, hash: sha256(bindingsJson(r.data)), results: r.results, commit: null as any, mirror: [] as any[], notes: [] as string[], data: r.data, cur, pending: true };
    const text = bindingsJson(r.data);
    const w = await this.writeBindings(cur.home.name, text, actor, summary || `Library: ${r.results.filter(x => x.result !== 'unchanged').map(x => x.summary).join('; ')}`, extraPaths);
    this.pendingCache = null;
    return { changed: true, hash: sha256(text), results: r.results, commit: w.commit, mirror: w.mirror, notes: w.notes, data: r.data, cur };
  }

  /** POST /api/armory/library/bindings {expectHash, ops}: the WHERE IT GOES grid, tool switches, mode chips, removal. */
  async editBindings(body: any, actor: string) {
    return this.serial(async () => {
      if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: bindingsFile.hash from GET /api/armory/library (or hash from the last write)');
      const w = await this.bindingsOps(body?.ops, actor, null, body.expectHash);
      return { ok: true, changed: w.changed, hash: w.hash, applied: w.results, commit: w.commit, mirror: w.mirror, notes: w.notes, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /** A library skill with every file (its armory-side longhall.json too) and the hashes an edit checks. */
  private skillState(a: LoadedArmory, section: string, name: string) {
    const s = a.skills[name];
    if (!s) throw new HttpError(404, 'NOT_FOUND', `section ${section} has no skill "${name}"`);
    const mf = a.files.get(`skills/${name}/${META_FILE}`) || null;
    const meta = mf ? { ...mf, path: META_FILE } : null;
    const all = [...s.files, ...(meta ? [meta] : [])].sort((x, y) => x.path.localeCompare(y.path));
    return { section, kind: a.kind, name, description: s.description, hash: filesHash(all), libraryHash: s.hash, files: all.map(f => ({ path: f.path, encoding: f.encoding, content: f.content, size: f.size, ...(f.mode ? { mode: f.mode } : {}) })), meta: s.meta ?? null, metaError: s.metaError ?? null, source: s.meta?.source ?? null };
  }

  /** GET /api/armory/library/skill?section=&name= */
  async librarySkill(q: { section?: string | null; name?: string | null }, actor = 'system') {
    const section = String(q.section || ''), name = String(q.name || '');
    if (!validName(section)) throw bad('section: an armory name');
    if (!validName(name)) throw bad('name: a skill name');
    this.ref(section);
    return this.skillState(await this.load(section, actor, true), section, name);
  }

  /**
   * POST /api/armory/library/skill {section, name, files, expectHash}: replaces the files of an existing library skill
   * (files not listed are removed; skills/<name>/longhall.json is kept unless it is in `files`), through addSkill.
   */
  async editSkill(body: any, actor: string) {
    return this.serial(async () => {
      const section = String(body?.section || ''), name = String(body?.name || '');
      if (!validName(section)) throw bad('section: an armory name');
      if (!validName(name)) throw bad('name: a skill name');
      this.ref(section);
      const raw = body?.files;
      if (!Array.isArray(raw) || !raw.length || raw.length > IMPORT_LIMITS.files) throw bad(`files: 1 to ${IMPORT_LIMITS.files} entries {path, content, encoding?, mode?}`);
      const files: TreeFile[] = [];
      let total = 0;
      for (const f of raw) {
        const path = normPath(f?.path);
        if (!path || !writablePath(`skills/${name}/${path}`)) throw bad(`files: ${JSON.stringify(f?.path ?? null)} is not a file path inside the skill`);
        if (files.some(x => x.path === path)) throw bad(`files: ${path} twice`);
        if (typeof f.content !== 'string') throw bad(`files: ${path}: content must be a string`);
        const encoding = f.encoding === 'base64' ? 'base64' : 'utf8';
        const size = encoding === 'base64' ? Buffer.from(f.content, 'base64').length : Buffer.byteLength(f.content);
        if (size > IMPORT_LIMITS.fileBytes) throw bad(`files: ${path} has ${size} bytes (at most ${IMPORT_LIMITS.fileBytes})`, 'LIMITS');
        total += size;
        files.push({ path, content: f.content, encoding, size, ...(f.mode === 0o755 ? { mode: 0o755 } : {}) });
      }
      if (total > IMPORT_LIMITS.totalBytes) throw bad(`files: ${total} bytes in all (at most ${IMPORT_LIMITS.totalBytes})`, 'LIMITS');
      if (!files.some(f => f.path === 'SKILL.md')) throw bad('files: a skill needs SKILL.md');
      const metaIn = files.find(f => f.path === META_FILE);
      if (metaIn) {
        let m: any;
        try { m = JSON.parse(metaIn.encoding === 'utf8' ? metaIn.content : Buffer.from(metaIn.content, 'base64').toString('utf8')); } catch (e: any) { throw bad(`${META_FILE}: invalid JSON (${e.message})`, 'BAD_META'); }
        const errs = metaErrors(m);
        if (errs.length) throw bad(`skills/${name}/${META_FILE}: ${errs.join('; ')}`, 'BAD_META');
      }
      const cur = this.skillState(await this.load(section, actor, true), section, name);
      if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: hash from GET /api/armory/library/skill');
      const fresh = body.expectHash === cur.hash || (!metaIn && body.expectHash === cur.libraryHash);
      if (!fresh) throw new HttpError(409, 'STALE', `${section}/${name} changed since it was read: reload it and make the change again`, { current: cur });
      const metaNow = cur.files.find(f => f.path === META_FILE);
      const nextAll = [...files.filter(f => f.path !== META_FILE), ...(metaIn ? [metaIn] : metaNow ? [metaNow as TreeFile] : [])];
      if (filesHash(nextAll) === cur.hash) return { ok: true, changed: false, section, name, hash: cur.hash, libraryHash: cur.libraryHash, paths: [], commit: null };
      const w = await this.addSkill(section, name, files, { replace: true, message: `Edit skill ${name}`, action: 'library.skill.edit', summary: `edited ${section}/${name} (${files.length} file(s))` }, actor);
      this.pendingCache = null;
      const after = this.skillState(await this.load(section, actor, true), section, name);
      return { ok: true, changed: true, section, name, hash: after.hash, libraryHash: after.libraryHash, paths: w.paths, commit: w.commit };
    });
  }

  // ---------- library agents (0.27.0) ----------

  /** A library agent with AGENT.md and its armory-side longhall.json, the hashes an edit checks and the file per tool. */
  private agentState(a: LoadedArmory, section: string, name: string) {
    const g = a.agents?.[name];
    if (!g) throw new HttpError(404, 'NOT_FOUND', `section ${section} has no agent "${name}"`);
    const mf = a.files.get(`agents/${name}/${AGENT_META_FILE}`) || null;
    const meta = mf ? { ...mf, path: AGENT_META_FILE } : null;
    const all = [...g.files, ...(meta ? [meta] : [])].sort((x, y) => x.path.localeCompare(y.path));
    const md = text(g.files.find(f => f.path === AGENT_FILE) || null) || '';
    const rendered: Record<string, any> = {};
    for (const t of TOOL_META) {
      if (!appliesTo(g.meta, t.id)) { rendered[t.id] = { error: `agents/${name}/${AGENT_META_FILE} excludes ${t.label}` }; continue; }
      const r = renderAgent(t.id, name, md, g.meta, `${section}/${name}`);
      rendered[t.id] = 'error' in r ? { error: r.error } : { file: r.file, dir: AGENT_DIRS[t.id].user, projectDir: AGENT_DIRS[t.id].project, content: r.content, contentHash: r.contentHash };
    }
    return { section, kind: a.kind, name, description: g.description, hash: filesHash(all), libraryHash: g.hash, files: all.map(f => ({ path: f.path, encoding: f.encoding, content: f.content, size: f.size })), meta: g.meta ?? null, metaError: g.metaError ?? null, errors: g.errors, source: g.meta?.source ?? null, rendered };
  }

  /** GET /api/armory/library/agent?section=&name= */
  async libraryAgent(q: { section?: string | null; name?: string | null }, actor = 'system') {
    const section = String(q.section || ''), name = String(q.name || '');
    if (!validName(section)) throw bad('section: an armory name');
    if (!validName(name)) throw bad('name: an agent name');
    this.ref(section);
    return this.agentState(await this.load(section, actor, true), section, name);
  }

  /**
   * POST /api/armory/library/agent {section, name, files: [{path: "AGENT.md", content}, {path: "longhall.json", content}?],
   * expectHash | create: true}: replaces AGENT.md (and longhall.json when it is listed; else it is kept) of a library
   * agent, or creates a new one with create. An AGENT.md or longhall.json that would make the agent undeliverable is
   * refused (BAD_AGENT). Removing an agent goes through the armory file removal (refused while bindings name it).
   */
  async editAgent(body: any, actor: string) {
    return this.serial(async () => {
      const section = String(body?.section || ''), name = String(body?.name || '');
      if (!validName(section)) throw bad('section: an armory name');
      if (!validName(name)) throw bad('name: an agent name (letters, digits, . _ -)');
      this.ref(section);
      const raw = body?.files;
      if (!Array.isArray(raw) || !raw.length || raw.length > 2) throw bad(`files: ${AGENT_FILE} and optionally ${AGENT_META_FILE}, as {path, content}`);
      let md: string | null = null, metaText: string | null = null;
      for (const f of raw) {
        if (f?.path !== AGENT_FILE && f?.path !== AGENT_META_FILE) throw bad(`files: ${JSON.stringify(f?.path ?? null)} - an agent holds only ${AGENT_FILE} and ${AGENT_META_FILE}`);
        if (typeof f.content !== 'string') throw bad(`files: ${f.path}: content must be a string`);
        if (f.encoding !== undefined && f.encoding !== 'utf8') throw bad(`files: ${f.path}: text only (encoding utf8)`);
        if (Buffer.byteLength(f.content) > IMPORT_LIMITS.fileBytes) throw bad(`files: ${f.path} has ${Buffer.byteLength(f.content)} bytes (at most ${IMPORT_LIMITS.fileBytes})`, 'LIMITS');
        if (f.path === AGENT_FILE) { if (md !== null) throw bad(`files: ${AGENT_FILE} twice`); md = f.content; }
        else { if (metaText !== null) throw bad(`files: ${AGENT_META_FILE} twice`); metaText = f.content; }
      }
      if (md === null) throw bad(`files: an agent needs ${AGENT_FILE}`);
      const a = await this.load(section, actor, true);
      const exists = !!a.agents?.[name];
      const create = body?.create === true;
      if (create && exists) throw bad(`${section} already has an agent ${name}`, 'EXISTS', 409);
      if (!create && !exists) throw new HttpError(404, 'NOT_FOUND', `section ${section} has no agent "${name}" (create: true makes a new one)`);
      let meta: any;
      const metaNow = exists ? a.files.get(`agents/${name}/${AGENT_META_FILE}`) : undefined;
      const metaSrc = metaText ?? (metaNow ? text(metaNow) : null);
      if (metaSrc !== null) { try { meta = JSON.parse(metaSrc); } catch (e: any) { throw bad(`agents/${name}/${AGENT_META_FILE}: invalid JSON (${e.message})`, 'BAD_META'); } }
      if (metaText !== null) { const errs = metaErrors(meta); if (errs.length) throw bad(`agents/${name}/${AGENT_META_FILE}: ${errs.join('; ')}`, 'BAD_META'); }
      const errs = agentErrors(name, [{ path: AGENT_FILE, content: md }, ...(metaSrc !== null ? [{ path: AGENT_META_FILE, content: metaSrc }] : [])], meta);
      if (errs.length) throw new HttpError(400, 'BAD_AGENT', errs.join('; '), { errors: errs });
      if (!create) {
        const cur = this.agentState(a, section, name);
        if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: hash from GET /api/armory/library/agent');
        const fresh = body.expectHash === cur.hash || (metaText === null && body.expectHash === cur.libraryHash);
        if (!fresh) throw new HttpError(409, 'STALE', `${section}/${name} changed since it was read: reload it and make the change again`, { current: cur });
        const next = filesHash([{ path: AGENT_FILE, content: md, encoding: 'utf8', size: Buffer.byteLength(md) }, ...(metaSrc !== null ? [{ path: AGENT_META_FILE, content: metaSrc, encoding: 'utf8' as const, size: Buffer.byteLength(metaSrc) }] : [])].sort((x, y) => x.path.localeCompare(y.path)));
        if (next === cur.hash) return { ok: true, changed: false, created: false, section, name, hash: cur.hash, libraryHash: cur.libraryHash, paths: [], commit: null };
      }
      const w = await this.addAgent(section, name, md, metaText ?? undefined, { replace: exists, message: `${create ? 'Add' : 'Edit'} agent ${name}`, action: create ? 'library.agent.add' : 'library.agent.edit', summary: `${create ? 'added' : 'edited'} agent ${section}/${name}` }, actor);
      this.pendingCache = null;
      const after = this.agentState(await this.load(section, actor, true), section, name);
      return { ok: true, changed: true, created: create, section, name, hash: after.hash, libraryHash: after.libraryHash, paths: w.paths, commit: w.commit };
    });
  }

  /** 0.27.0: writes agents/<name>/AGENT.md (and longhall.json when given; else it is kept) into an armory, with auto-commit. */
  async addAgent(armory: string, name: string, agentMd: string, metaText: string | undefined, o: { replace?: boolean; message: string; action: string; summary: string; node?: string | null }, actor: string) {
    if (!validName(name)) throw bad('name: an agent name');
    const ref = this.ref(armory);
    const a = await this.load(armory, actor, true);
    if (a.agents?.[name] && o.replace !== true) throw bad(`armory ${armory} already has an agent ${name} (replace: true overwrites it)`, 'EXISTS', 409);
    const store = this.store(ref, actor);
    await store.write(`agents/${name}/${AGENT_FILE}`, agentMd, 'utf8');
    if (metaText !== undefined) await store.write(`agents/${name}/${AGENT_META_FILE}`, metaText, 'utf8');
    const paths = [`agents/${name}`];
    this.touch(armory);
    const commit = await this.autoCommit(ref, paths, o.message, actor);
    this.history(actor, o.action, { node: o.node ?? null, armory, summary: o.summary, data: { paths, commit } });
    return { ok: true, armory, kind: a.kind ?? null, paths, commit };
  }

  /** 0.27.0: the checkout of a registered project on a machine whose agent reads project agents (refusals as HTTP errors). */
  private async agentCheckout(project: unknown, machine: unknown) {
    const pid = String(project || ''), node = String(machine || '');
    if (!pid) throw bad('project: a project id (Projects)');
    if (!node) throw bad('machine: a machine');
    const m = this.hub.get(node);
    if (!this.projectsSource) throw bad('this hub has no projects registry', 'NO_REGISTRY', 501);
    const reg = await this.projectsSource.overview(false);
    const p = (reg?.projects || []).find((x: any) => x.id === pid);
    if (!p) throw bad(`${pid} is not in the projects registry`, 'UNKNOWN_PROJECT', 404);
    if (m.conn.status !== 'online') throw bad(`${node} is offline`, 'OFFLINE', 503);
    if (!this.libraryAgentsSupported(node)) throw bad(`${node}: the agent is too old for library agents (it does not announce ${LIBRARY_AGENTS_FEATURE}) - upgrade it`, 'UNSUPPORTED', 501);
    const cell = checkoutsOf(reg, node)[pid];
    if (!cell?.path) throw bad(`no checkout of ${pid} on ${node} (${cell?.state || 'missing'})`, 'NO_CHECKOUT', 409);
    return { pid, name: p.name as string, node, path: cell.path };
  }

  /**
   * GET /api/armory/library/project-agents?project=: the agents in .claude/agents of the registered projects' checkouts
   * on every online machine with library-agents (armory.projectAgents.list per checkout, project = its path), merged:
   * `section` names the library section when a binding connects the agent to that project. Machines that cannot be
   * asked are listed with the reason.
   */
  async projectAgentsView(q: { project?: string | null }, actor = 'system') {
    if (!this.projectsSource) throw bad('this hub has no projects registry', 'NO_REGISTRY', 501);
    const reg = await this.projectsSource.overview(false);
    const want = q.project ? String(q.project) : null;
    const projects: any[] = (reg?.projects || []).filter((p: any) => !want || p.id === want);
    if (want && !projects.length) throw bad(`${want} is not in the projects registry`, 'UNKNOWN_PROJECT', 404);
    let records: Binding[] = [];
    try { const { armories, errors } = await this.loadAll(actor); records = this.bindingsState(armories, errors).records || []; } catch {}
    const sectionOf = (pid: string, name: string) => records.find(b => b?.item?.kind === 'agent' && b.item.name === name && b.target?.type === 'project' && (b.target as any).project === pid)?.item.section ?? null;
    const agents: any[] = [], machines: any[] = [], errors: any[] = [];
    await Promise.all([...this.hub.machines.keys()].map(async node => {
      const m = this.hub.machines.get(node)!;
      if (m.conn.status !== 'online') { machines.push({ machine: node, state: 'offline', reason: `${node} is offline` }); return; }
      if (!this.libraryAgentsSupported(node)) { machines.push({ machine: node, state: 'old agent', reason: `the agent on ${node} does not announce ${LIBRARY_AGENTS_FEATURE} (upgrade it to 0.27.0)` }); return; }
      const checkouts = checkoutsOf(reg, node);
      machines.push({ machine: node, state: 'ok', reason: null });
      await Promise.all(projects.filter(p => checkouts[p.id]?.path).map(async p => {
        const path = checkouts[p.id].path!;
        try {
          const r = await this.hub.call({ actor }, node, 'armory.projectAgents.list', { project: path });
          for (const x of r?.agents || []) {
            if (!x || !validName(String(x.name || ''))) continue;
            const section = sectionOf(p.id, x.name);
            agents.push({ machine: node, project: p.id, projectName: p.name ?? null, checkout: x.checkout ?? path, name: x.name, description: x.description ?? null, path: x.path ?? null, hash: x.hash ?? null, ...(section ? { section } : {}) });
          }
        } catch (e: any) { errors.push({ machine: node, project: p.id, error: e.message || String(e) }); }
      }));
    }));
    const by = (x: any, y: any) => String(x.project).localeCompare(String(y.project)) || String(x.name).localeCompare(String(y.name)) || String(x.machine).localeCompare(String(y.machine));
    return { agents: agents.sort(by), machines: machines.sort((x, y) => x.machine.localeCompare(y.machine)), errors: errors.sort(by), at: new Date().toISOString() };
  }

  /** POST /api/armory/library/role-skills {section, role, add?, remove?, expectHash}: the role's skill reference list. */
  async editRoleSkills(body: any, actor: string) {
    return this.serial(async () => {
      const section = String(body?.section || ''), role = String(body?.role || '');
      if (!validName(section)) throw bad('section: an armory name');
      if (!validName(role)) throw bad('role: a role name');
      this.ref(section);
      this.touchAll();
      const { armories } = await this.loadAll(actor);
      const a = armories.find(x => x.name === section);
      if (!a) throw new HttpError(404, 'NOT_FOUND', `armory ${section} could not be loaded`);
      if (!a.roles[role]) throw new HttpError(404, 'NOT_FOUND', `section ${section} has no role "${role}"`);
      const path = `roles/${role}/longhall.json`;
      const tf = a.roles[role].find(f => f.path === 'longhall.json');
      const old = tf ? (tf.encoding === 'utf8' ? tf.content : Buffer.from(tf.content, 'base64').toString('utf8')) : null;
      const settingsHash = sha256(old ?? '');
      let obj: any = {};
      if (old !== null) { try { obj = JSON.parse(old); } catch (e: any) { throw bad(`${path}: invalid JSON (${e.message}) - fix the file first`, 'BAD_ROLE', 409); } }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw bad(`${path}: not a JSON object - fix the file first`, 'BAD_ROLE', 409);
      const list: string[] = Array.isArray(obj.skills) ? [...obj.skills] : [];
      if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: settingsHash of the role from GET /api/armory/library');
      if (body.expectHash !== settingsHash) throw new HttpError(409, 'STALE', `${section}/${role} changed since it was read: reload the library and make the change again`, { current: { section, role, skills: list, settingsHash } });
      const add = body?.add === undefined ? [] : body.add, remove = body?.remove === undefined ? [] : body.remove;
      if (!Array.isArray(add) || !Array.isArray(remove) || add.length + remove.length === 0 || add.length + remove.length > 100) throw bad('add / remove: lists of skill references ("<section>/<name>" or "repo:<projectId>/<name>"), at least one entry');
      const errs: string[] = [];
      const reg = add.some((x: any) => typeof x === 'string' && x.startsWith('repo:')) ? await this.registryIds() : null;
      let next = [...list];
      for (const x of remove) {
        if (typeof x !== 'string' || !next.includes(x)) { errs.push(`skills: ${JSON.stringify(x)} is not in the role`); continue; }
        next = next.filter(y => y !== x);
      }
      for (const x of add) {
        const r = parseRoleSkillRef(x);
        if (typeof r === 'string') { errs.push(r); continue; }
        if (r.kind === 'library') {
          const sec = resolveSection(r.section, armories);
          if (!sec) errs.push(`skills: ${x}: unknown section ${r.section} (armories: ${armories.map(y => y.name).join(', ')})`);
          else if (!sec.skills[r.name]) errs.push(`skills: ${x}: section ${sec.name} has no skill ${r.name}`);
        } else if (reg && !reg.has(r.project)) errs.push(`skills: ${x}: unknown project ${r.project} (not in the projects registry)`);
        if (!next.includes(x)) next.push(x);
      }
      if (!errs.length) errs.push(...roleSkillRefsErrors(next));
      if (errs.length) throw new HttpError(400, 'BAD_REF', errs.join('; '), { errors: errs });
      if (next.length === list.length && next.every((x, i) => x === list[i])) return { ok: true, changed: false, section, role, skills: next, settingsHash, commit: null };
      if (next.length) obj.skills = next; else delete obj.skills;
      const rerrs = roleSettingsErrors(obj);
      if (rerrs.length) throw new HttpError(400, 'BAD_ROLE', `${path}: ${rerrs.join('; ')}`, { errors: rerrs });
      const content = serializeJson(obj, old);
      const w = await this.writeFile(section, path, content, actor, { summary: `Role ${role}: skills ${[...add.map((x: string) => `+${x}`), ...remove.map((x: string) => `-${x}`)].join(', ')}` });
      this.pendingCache = null;
      return { ok: true, changed: true, section, role, skills: next, settingsHash: sha256(content), commit: w.commit, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /** 0.23.3: section, name, project, machine and dir of a copy route (copy-diff, copy-replace). */
  private copyParams(q: any) {
    const section = String(q?.section || ''), name = String(q?.name || ''), project = String(q?.project || ''), machine = String(q?.machine || '');
    if (!validName(section)) throw bad('section: the library section (armory) of the skill');
    if (!validName(name)) throw bad('name: the skill name');
    if (!project) throw bad('project: a project id');
    if (!machine) throw bad('machine: the machine with the checkout');
    const dir = q?.dir === undefined || q?.dir === null || q?.dir === '' || q?.dir === 'claude' ? 'claude' as const : q?.dir === 'agents' ? 'agents' as const : (() => { throw bad('dir: claude (.claude/skills) or agents (.agents/skills)'); })();
    this.ref(section);
    this.hub.get(machine);
    return { section, name, project, machine, dir };
  }

  /**
   * 0.23.3: GET /api/armory/library/copy-diff?section=&name=&project=&machine=&dir=: the library skill against a copy
   * of it in a project folder, file by file. Contents only for text files up to 64 KB each and 400 KB in all
   * (`truncated` when a changed file's content was left out); files that are the same carry none.
   */
  async copyDiff(q: any, actor = 'system') {
    const { section, name, project, machine, dir } = this.copyParams(q);
    const a = await this.load(section, actor, true);
    const lib = a.skills[name];
    if (!lib) throw new HttpError(404, 'NOT_FOUND', `section ${section} has no skill "${name}"`);
    if (!this.projectSkills) throw new HttpError(501, 'UNSUPPORTED', 'project skills are not available on this hub');
    const r = await this.projectSkills.read({ project, node: machine, skill: name, dir }, actor);
    // tracked: asked now (one checkout, one folder)
    let tracked = false;
    try {
      const l = await this.hub.call({ actor }, machine, 'armory.projectSkills.list', { paths: [r.project] });
      const e = (l.projects?.[0]?.[dir === 'claude' ? 'skills' : 'agents'] || []).find((x: any) => x.name === name);
      tracked = typeof e?.tracked === 'boolean' ? e.tracked : e?.git === 'clean' || e?.git === 'modified';
    } catch {}
    const libFiles = new Map(lib.files.map(f => [f.path, f]));
    const copyFiles = new Map<string, TreeFile>((r.files || []).map((f: TreeFile) => [f.path, f]));
    const FILE_MAX = 64 * 1024, TOTAL_MAX = 400 * 1024;
    let total = 0, truncated = false;
    const size = (f: TreeFile) => f.size ?? (f.encoding === 'base64' ? Buffer.from(f.content, 'base64').length : Buffer.byteLength(f.content));
    const files: any[] = [];
    for (const path of [...new Set([...libFiles.keys(), ...copyFiles.keys()])].sort()) {
      const l = libFiles.get(path), c = copyFiles.get(path);
      const state = !c ? 'only-library' : !l ? 'only-copy' : filesHash([l]) === filesHash([{ ...c, path }]) ? 'same' : 'changed';
      const text = [l, c].filter(Boolean).every(f => f!.encoding === 'utf8');
      const row: any = { path, state, text };
      if (state !== 'same' && text) {
        const parts = [l, c].filter(Boolean) as TreeFile[];
        const need = parts.reduce((x, f) => x + size(f), 0);
        if (parts.some(f => size(f) > FILE_MAX) || total + need > TOTAL_MAX) truncated = true;
        else { total += need; if (l) row.library = l.content; if (c) row.copy = c.content; }
      }
      files.push(row);
    }
    return { section, name, project, machine, dir, library: { hash: lib.hash, files: libFiles.size }, copy: { hash: r.hash, files: copyFiles.size, tracked, path: r.path, link: r.link ?? null }, same: lib.hash === r.hash, files, truncated };
  }

  /**
   * 0.23.3: POST /api/armory/library/copy-replace {section, name, project, machine, dir, confirm?, expectHash}: a
   * hand-made copy of a library skill in a project folder is replaced by the library version Longhall delivers. Without
   * confirm the checks and what would happen; refused (200, nothing written) for a copy tracked in git, a link Longhall
   * does not own pointing outside the library, a skills folder that is a link, or an entry Longhall manages already.
   * With confirm: the machine is added to a link-mode binding of the skill to the project (through the bindings write,
   * with the rollback mirror and the auto-commit), then the agent moves the folder into its backups (never deletes).
   * The library version appears there at the next deploy.
   */
  async copyReplace(body: any, actor: string) {
    return this.serial(async () => {
      const { section, name, project, machine, dir } = this.copyParams(body);
      if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: bindingsFile.hash from GET /api/armory/library');
      const cur = await this.bindingsForEdit(actor);
      if (body.expectHash !== cur.hash) throw new HttpError(409, 'STALE', 'bindings.json changed since it was read: reload the library and make the change again', { hash: cur.hash, bindings: cur.data.bindings ?? null });
      const lib = cur.armories.find(x => x.name === section)?.skills[name];
      if (!lib) throw new HttpError(404, 'NOT_FOUND', `section ${section} has no skill "${name}"`);
      const m = this.hub.get(machine);
      if (m.conn.status !== 'online') throw new HttpError(503, 'OFFLINE', `${machine} is offline`);
      if (!(m.conn.info?.features || []).includes(COPY_REPLACE_FEATURE)) throw new HttpError(501, 'UNSUPPORTED', `${machine}: the agent is too old to replace a copy in a project folder (it does not announce ${COPY_REPLACE_FEATURE}) - upgrade it`);
      const reg = await this.registry('exact');
      if (!(reg?.projects || []).some((p: any) => p.id === project)) throw bad(`project: unknown project ${project} (not in the projects registry)`, 'UNKNOWN_PROJECT', 404);
      const path = checkoutsOf(reg, machine)[project]?.path;
      if (!path) throw bad(`no checkout of ${project} on ${machine}`, 'NO_CHECKOUT', 409);
      const tools = (dir === 'claude' ? ['claude'] : ['codex', 'antigravity']).filter(t => appliesTo(lib.meta, t));
      if (!tools.length) throw bad(`skills/${name}/longhall.json excludes ${dir === 'claude' ? 'Claude Code' : 'Codex and Antigravity'}: the library version would not be delivered to this folder`, 'TOOLS');
      const op = { op: 'set', item: { section, kind: 'skill', name }, target: { type: 'project', project, mode: 'link' }, machine, on: true, tools };
      const dry = await this.bindingsOps([op], actor, null, body.expectHash, x => x);
      const insp = await this.hub.call({ actor }, machine, 'armory.libraryCopy.replace', { project: path, name, dir });
      const where = dir === 'claude' ? `.claude/skills/${name} becomes a link to Longhall's copy of the library skill` : `.agents/skills/${name} gets the library skill's files`;
      // a skill the machine has as a global skill already is loaded once: nothing goes into the project folder
      let global = false;
      try { const d = computeDesired(machine, cur.armories, { bindings: cur.data.bindings }); global = tools.every(t => (d.tools?.[t]?.skills || []).some(x => x.name === name && x.armory === section)); } catch {}
      const next = global ? `${name} is a global skill on ${machine} already (${tools.join(', ')}): sessions there load it once from there, so the next deploy puts nothing into the project folder`
        : `the next deploy of ${machine} puts the library version there: ${where} (it shows in the pending list)`;
      const binding = { result: dry.results[0]?.result ?? 'unchanged', summary: dry.results[0]?.summary ?? '' };
      const preview = { dryRun: true, refused: insp.refused ?? null, copy: { path: insp.path, tracked: !!insp.tracked, hash: insp.hash ?? null }, backup: insp.backup, binding, next };
      if (body?.confirm !== true || preview.refused) return preview;
      const b = await this.bindingsOps([op], actor, `Library: replace the copy of ${section}/${name} in ${project} on ${machine} (${dir}) with a link-mode binding`, body.expectHash);
      let mv: any;
      try { mv = await this.hub.call({ actor }, machine, 'armory.libraryCopy.replace', { project: path, name, dir, confirm: true }); }
      catch (e: any) { mv = { refused: e.message || String(e) }; }
      if (mv.refused || !mv.written) {
        this.history(actor, 'library.copy.replace', { node: machine, ok: false, summary: `bound ${section}/${name} to ${project} on ${machine}, but the copy was not moved: ${mv.refused || 'not written'}`, error: mv.refused || 'not written' });
        throw new HttpError(409, 'PARTIAL', `the binding was written, but the copy in ${preview.copy.path} was not moved: ${mv.refused || 'not written'} - the next deploy shows a conflict there until the folder is moved away`, { hash: b.hash, binding: { result: b.results[0]?.result, summary: b.results[0]?.summary } });
      }
      this.history(actor, 'library.copy.replace', { node: machine, summary: `replaced the copy of ${section}/${name} in ${project} on ${machine} (${dir}): moved to ${mv.backup}, bound in mode link`, data: { section, name, project, dir, backup: mv.backup, hash: mv.hash, binding: b.results[0] ?? null } });
      return { written: true, backup: mv.backup, binding: { result: b.results[0]?.result ?? 'unchanged', summary: b.results[0]?.summary ?? '' }, hash: b.hash, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /**
   * 0.23.3: POST /api/armory/library/role-project {section, role, project, expectHash}: the project a role belongs to
   * (`project` in its longhall.json; null removes the key). Armory-side metadata for grouping in the panel: it is not
   * delivered. Other keys and the file's indentation are kept.
   */
  async editRoleProject(body: any, actor: string) {
    return this.serial(async () => {
      const section = String(body?.section || ''), role = String(body?.role || '');
      if (!validName(section)) throw bad('section: an armory name');
      if (!validName(role)) throw bad('role: a role name');
      if (!body || !('project' in body) || (body.project !== null && typeof body.project !== 'string')) throw bad('project: a project id from the projects registry, or null for a global role');
      const project: string | null = body.project === null || body.project === '' ? null : body.project;
      this.ref(section);
      const a = await this.load(section, actor, true);
      if (!a.roles[role]) throw new HttpError(404, 'NOT_FOUND', `section ${section} has no role "${role}"`);
      const path = `roles/${role}/longhall.json`;
      const tf = a.roles[role].find(f => f.path === 'longhall.json');
      const old = tf ? (tf.encoding === 'utf8' ? tf.content : Buffer.from(tf.content, 'base64').toString('utf8')) : null;
      const settingsHash = sha256(old ?? '');
      let obj: any = {};
      if (old !== null) { try { obj = JSON.parse(old); } catch (e: any) { throw bad(`${path}: invalid JSON (${e.message}) - fix the file first`, 'BAD_ROLE', 409); } }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw bad(`${path}: not a JSON object - fix the file first`, 'BAD_ROLE', 409);
      const cur = typeof obj.project === 'string' ? obj.project : null;
      if (typeof body?.expectHash !== 'string') throw bad('expectHash: settingsHash of the role from GET /api/armory/library');
      if (body.expectHash !== settingsHash) throw new HttpError(409, 'STALE', `${section}/${role} changed since it was read: reload the library and make the change again`, { current: { section, role, project: cur, settingsHash } });
      const notes: string[] = [];
      if (project !== null) {
        const { roleProjectError } = await import('../../../agent/src/roles.mjs');
        const pe = roleProjectError(project);
        if (pe) throw bad(pe);
        const ids = await this.registryIds();
        if (ids && !ids.has(project)) throw bad(`project: unknown project ${project} (not in the projects registry)`);
        if (!ids) notes.push(`the projects registry could not be read: ${project} was not checked`);
      }
      const done = (changed: boolean, hash: string, commit: any) => ({ ok: true, changed, role: { section, name: role, project, settingsHash: hash }, commit, notes });
      if (cur === project && (project !== null || !('project' in obj))) return { ...done(false, settingsHash, null), library: await this.library(this.projectsView(), false, actor) };
      if (project === null) delete obj.project; else obj.project = project;
      const { roleSettingsErrors } = await import('../../../agent/src/roles.mjs');
      const rerrs = roleSettingsErrors(obj);
      if (rerrs.length) throw new HttpError(400, 'BAD_ROLE', `${path}: ${rerrs.join('; ')}`, { errors: rerrs });
      const content = serializeJson(obj, old);
      const w = await this.writeFile(section, path, content, actor, { summary: project ? `Role ${role}: project ${project}` : `Role ${role}: global (no project)` });
      return { ...done(true, sha256(content), w.commit), library: await this.library(this.projectsView(), false, actor) };
    });
  }

  // ---------- built-in roles, role files and settings, local additions (0.23.4, contract C2 sections 1 to 3) ----------

  private featureOn(node: string, feature: string) {
    const m = this.hub.get(node);
    if (m.conn.status !== 'online') throw new HttpError(503, 'OFFLINE', `${node} is offline`);
    if (!(m.conn.info?.features || []).includes(feature)) throw new HttpError(501, 'UNSUPPORTED', `${node}: the agent is too old for this (it does not announce ${feature}) - upgrade it to 0.23.4`);
  }

  /** One machine's bundled roles (cached per machine; fresh = asked now). */
  private async builtinFacts(node: string, actor: string, o: { mode?: ViewMode; age?: Age } = {}): Promise<BuiltinMachineFacts> {
    const m = this.hub.machines.get(node);
    if (!m || m.conn.status !== 'online') return { node, status: 'offline' };
    const read = async (): Promise<BuiltinMachineFacts> => {
      const r = await this.hub.call({ actor }, node, 'roles.list', { builtin: true });
      return Array.isArray(r?.builtin) ? { node, status: 'ok', builtin: r.builtin } : { node, status: 'old', roles: Array.isArray(r?.roles) ? r.roles : [] };
    };
    try {
      const c = await this.builtinCache.get(node, read, { fresh: o.mode === 'fresh' || o.mode === 'exact' });
      o.age?.note(c.at);
      return c.value;
    } catch (e: any) { return { node, status: 'error', error: e?.message || String(e) }; }
  }

  /** The `builtin` section of the library view: the built-in roles on every machine, their layers and local additions. */
  async builtinView(armories: LoadedArmory[], actor: string, o: { mode?: ViewMode; age?: Age } = {}) {
    const facts = await Promise.all([...this.hub.machines.keys()].sort().map(n => this.builtinFacts(n, actor, o)));
    return buildBuiltin(facts, this.bindingsHome(armories) || armories.find(a => a.kind === 'personal') || null);
  }

  private roleNameParam(v: unknown, what = 'role') {
    if (typeof v !== 'string' || !ROLE_NAME.test(v)) throw bad(`${what}: a role name (letters, digits, - and _)`);
    return v;
  }

  /** GET /api/armory/library/builtin-file?role=&path=&machine=: one file of a built-in role as a machine has it. */
  async builtinFile(q: { role?: string | null; path?: string | null; machine?: string | null }, actor = 'system') {
    const role = this.roleNameParam(q.role);
    const path = String(q.path || '');
    if (!path) throw bad('path: ROLE.md, longhall.json, agents/<file> or a file under skills/<skill>/');
    let machine = q.machine ? String(q.machine) : '';
    if (!machine) {
      const { armories } = await this.loadAll(actor);
      const v = await this.builtinView(armories, actor, { mode: 'view' });
      machine = v.roles.find(r => r.name === role)?.machines.find(m => m.present && this.hub.machines.get(m.node)?.conn.status === 'online')?.node || '';
      if (!machine) throw new HttpError(404, 'NOT_FOUND', `no online machine has the built-in role ${role}`);
    }
    this.featureOn(machine, ROLES_READ_FEATURE);
    const r = await this.hub.call({ actor }, machine, 'roles.readFile', { role, path });
    return { role, path: r.path, machine, text: r.text ?? null, size: r.size, hash: r.hash };
  }

  /** The layer of a built-in role in the personal armory that holds bindings.json (null when it has no role of that name). */
  private layerOf(home: LoadedArmory, role: string) { return home.roles[role] ? { section: home.name, role, settingsHash: roleSettingsHash(home, role) } : null; }

  /**
   * POST /api/armory/library/builtin-customize {role, expectHash}: the layer of a built-in role in the personal armory
   * (roles/<role>/longhall.json {"extends": "<role>"} and a ROLE.md with a one-line comment) and an `all` binding of it
   * for every machine where the built-in role is, through the bindings write (rollback mirror, one auto-commit).
   */
  async builtinCustomize(body: any, actor: string) {
    return this.serial(async () => {
      const role = this.roleNameParam(body?.role);
      if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: bindingsFile.hash from GET /api/armory/library');
      const cur = await this.bindingsForEdit(actor);
      if (body.expectHash !== cur.hash) throw new HttpError(409, 'STALE', 'bindings.json changed since it was read: reload the library and make the change again', { hash: cur.hash, bindings: cur.data.bindings ?? null });
      if (cur.home.roles[role]) throw new HttpError(409, 'EXISTS', `${cur.home.name} already has a role ${role}: edit it there`, { role: { section: cur.home.name, name: role } });
      const v = await this.builtinView(cur.armories, actor, { mode: 'fresh' });
      const b = v.roles.find(r => r.name === role);
      if (!b) throw new HttpError(404, 'NOT_FOUND', `${role} is not a built-in role on any machine that answered`);
      const machines = b.machines.filter(m => m.present).map(m => m.node).sort();
      if (!machines.length) throw new HttpError(409, 'NO_MACHINE', `no machine with the built-in role ${role} answered: it cannot be bound now`);
      const files: ProposalFile[] = [
        { path: `roles/${role}/longhall.json`, content: JSON.stringify({ extends: role }, null, 2) + '\n' },
        { path: `roles/${role}/ROLE.md`, content: `<!-- Additions to the built-in role ${role}: this text comes after the built-in role text (with "replacePrompt": true in longhall.json it replaces it). -->\n` },
      ];
      for (const f of files) await this.validateFile(cur.home.name, f.path, f.content);
      const store = this.store(cur.home.ref, actor);
      for (const f of files) await store.write(f.path, f.content!, 'utf8');
      this.touch(cur.home.name);
      let w: any;
      try {
        w = await this.bindingsOps([{ op: 'add', binding: { item: { section: cur.home.name, kind: 'role', name: role }, target: { type: 'all' }, machines, tools: [...TOOL_IDS] } }], actor, `Library: customise the built-in role ${role} (layer in ${cur.home.name}, bound on ${machines.join(', ')})`, body.expectHash, undefined, files.map(f => f.path));
      } catch (e) {
        // the binding was refused: the layer files go again (nothing half-done stays in the armory)
        for (const f of files) await store.remove(f.path).catch(() => false);
        this.touch(cur.home.name);
        throw e;
      }
      this.history(actor, 'library.builtin.customize', { armory: cur.home.name, summary: `customised the built-in role ${role}: roles/${role} in ${cur.home.name}, bound on ${machines.join(', ')}`, data: { role, machines, commit: w.commit } });
      this.pendingCache = null;
      return { ok: true, role: { section: cur.home.name, name: role }, hash: w.hash, commit: w.commit, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /**
   * POST /api/armory/library/builtin-skill-copy {role, skill, machine, expectHash}: the bundled skill's files copied
   * into the layer as roles/<role>/skills/<skill>/ (it then replaces the base skill of that name whole), to be edited.
   */
  async builtinSkillCopy(body: any, actor: string) {
    return this.serial(async () => {
      const role = this.roleNameParam(body?.role);
      const skill = String(body?.skill || '');
      if (!validName(skill)) throw bad('skill: a skill name');
      const machine = String(body?.machine || '');
      if (!machine) throw bad('machine: the machine to copy the built-in skill from');
      if (typeof body?.expectHash !== 'string') throw bad('expectHash: builtin.roles[].layer.settingsHash from GET /api/armory/library');
      this.touchAll();
      const { armories } = await this.loadAll(actor);
      const home = this.bindingsHome(armories) || armories.find(a => a.kind === 'personal');
      const layer = home ? this.layerOf(home, role) : null;
      if (!home || !layer) throw new HttpError(409, 'NO_LAYER', `the built-in role ${role} has no layer in the personal armory yet: customise it first`);
      if (body.expectHash !== layer.settingsHash) throw new HttpError(409, 'STALE', `${home.name}/${role} changed since it was read: reload the library and make the change again`, { current: layer });
      if (home.roles[role].some(f => f.path.startsWith(`skills/${skill}/`))) throw new HttpError(409, 'EXISTS', `roles/${role} in ${home.name} has its own skill ${skill} already`);
      this.featureOn(machine, ROLES_READ_FEATURE);
      const r = await this.hub.call({ actor }, machine, 'roles.skillFiles', { role, skill });
      const files: TreeFile[] = Array.isArray(r?.files) ? r.files : [];
      if (!files.some(f => f.path === 'SKILL.md')) throw new HttpError(404, 'NOT_FOUND', `built-in role ${role} on ${machine} has no skill ${skill}`);
      if (files.length > IMPORT_LIMITS.files) throw bad(`the skill has ${files.length} files (at most ${IMPORT_LIMITS.files})`, 'LIMITS');
      const total = files.reduce((n, f) => n + (f.encoding === 'base64' ? Buffer.from(f.content, 'base64').length : Buffer.byteLength(f.content)), 0);
      if (total > IMPORT_LIMITS.totalBytes) throw bad(`the skill has ${total} bytes (at most ${IMPORT_LIMITS.totalBytes})`, 'LIMITS');
      const paths = files.map(f => `roles/${role}/skills/${skill}/${f.path}`);
      for (const [i, f] of files.entries()) { if (!normPath(f.path) || !writablePath(paths[i])) throw bad(`${f.path}: not a file path inside the skill`); await this.validateFile(home.name, paths[i], f.content, f.encoding); }
      const store = this.store(home.ref, actor);
      for (const [i, f] of files.entries()) await store.write(paths[i], f.content, f.encoding, f.mode === 0o755 ? 0o755 : undefined);
      this.touch(home.name);
      const commit = await this.autoCommit(home.ref, [`roles/${role}/skills/${skill}`], `Role ${role}: copy of the built-in skill ${skill}`, actor);
      this.history(actor, 'library.builtin.skillCopy', { armory: home.name, node: machine, summary: `copied the built-in skill ${skill} of ${role} from ${machine} into roles/${role}/skills/${skill} (${files.length} file(s))`, data: { role, skill, paths: [`roles/${role}/skills/${skill}`], commit } });
      this.pendingCache = null;
      const after = await this.load(home.name, actor, true);
      return { ok: true, paths: [`roles/${role}/skills/${skill}`], hash: this.roleState(after, home.name, role).hash, commit, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /** A role of an armory with its files and the hashes the role edits check (`hash`: every file but longhall.json). */
  private roleState(a: LoadedArmory, section: string, role: string) {
    const files = a.roles[role];
    if (!files) throw new HttpError(404, 'NOT_FOUND', `section ${section} has no role "${role}"`);
    const lj = files.find(f => f.path === 'longhall.json');
    const ljText = lj ? text(lj) : null;
    let settings: any = {};
    try { settings = ljText ? JSON.parse(ljText) : {}; } catch { settings = null; }
    const size = (f: TreeFile) => f.size ?? (f.encoding === 'base64' ? Buffer.from(f.content, 'base64').length : Buffer.byteLength(f.content));
    return {
      section, role,
      hash: filesHash(files.filter(f => f.path !== 'longhall.json')),
      settingsHash: sha256(ljText ?? ''),
      settings,
      files: [...files].sort((x, y) => x.path.localeCompare(y.path)).map(f => ({ path: f.path, size: size(f), text: f.encoding === 'utf8' && size(f) <= ROLE_TEXT_MAX ? f.content : null })),
    };
  }

  private roleParams(q: any) {
    const section = String(q?.section || '');
    if (!validName(section)) throw bad('section: an armory name');
    const role = this.roleNameParam(q?.role);
    this.ref(section);
    return { section, role };
  }

  /** GET /api/armory/library/role?section=&role= */
  async libraryRole(q: { section?: string | null; role?: string | null }, actor = 'system') {
    const { section, role } = this.roleParams(q);
    return this.roleState(await this.load(section, actor, true), section, role);
  }

  /** Errors of a role as it would be with `changes` applied (nothing is written): the armory's role validation. */
  private roleErrorsWith(armories: LoadedArmory[], section: string, role: string, changes: ProposalFile[]): string[] {
    const next = armories.map(a => a.name === section ? withFiles(a, changes) : a);
    const a = next.find(x => x.name === section)!;
    const files = a.roles[role] || [];
    const errs: string[] = [];
    const skillDirs = new Set(files.filter(f => f.path.startsWith('skills/')).map(f => f.path.split('/')[1]));
    for (const sk of [...skillDirs].sort()) if (!files.some(f => f.path === `skills/${sk}/SKILL.md`)) errs.push(`skills/${sk}: a skill needs SKILL.md`);
    errs.push(...(a.kind === 'personal' ? roleDeliveryErrors(a, role, next) : roleErrors(a, role)));
    return errs;
  }

  /**
   * POST /api/armory/library/role {section, role, files, expectHash}: ROLE.md, README.md and files under skills/<skill>/
   * of a role ({path, content, encoding?} or {path, remove: true}; `skills/<skill>` with remove takes the whole skill).
   * longhall.json goes through role-settings. A change that would make the role invalid is refused and nothing is
   * written; the rest is written and auto-committed in one commit.
   */
  async editRole(body: any, actor: string) {
    return this.serial(async () => {
      const { section, role } = this.roleParams(body);
      const raw = body?.files;
      if (!Array.isArray(raw) || !raw.length || raw.length > IMPORT_LIMITS.files) throw bad(`files: 1 to ${IMPORT_LIMITS.files} entries {path, content} or {path, remove: true}`);
      if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: hash from GET /api/armory/library/role');
      this.touchAll();
      const { armories } = await this.loadAll(actor);
      const a = armories.find(x => x.name === section);
      if (!a) throw new HttpError(404, 'NOT_FOUND', `armory ${section} could not be loaded`);
      const cur = this.roleState(a, section, role);
      if (body.expectHash !== cur.hash) throw new HttpError(409, 'STALE', `${section}/${role} changed since it was read: reload it and make the change again`, { current: cur });
      const changes: ProposalFile[] = [];
      let total = 0;
      for (const f of raw) {
        const path = normPath(f?.path);
        if (!path) throw bad(`files: ${JSON.stringify(f?.path ?? null)} is not a path inside the role`);
        if (changes.some(x => x.path === `roles/${role}/${path}`)) throw bad(`files: ${path} twice`);
        if (path === 'longhall.json') throw bad('longhall.json: change the settings through POST /api/armory/library/role-settings', 'BAD_ROLE');
        const wholeSkill = f?.remove === true && /^skills\/[^/]+$/.test(path);
        if (!wholeSkill) { const fe = roleFileErrors(path); if (fe) throw bad(`roles/${role}/${fe}`, 'BAD_ROLE'); }
        if (!writablePath(`roles/${role}/${path}`)) throw bad(`files: ${path} is not a writable path`);
        if (f?.remove === true) {
          if (!a.roles[role].some(x => x.path === path || x.path.startsWith(`${path}/`))) throw bad(`files: ${path} is not in the role`, 'NOT_FOUND');
          changes.push({ path: `roles/${role}/${path}`, content: null });
          continue;
        }
        if (typeof f?.content !== 'string') throw bad(`files: ${path}: content must be a string (or remove: true)`);
        const encoding = f.encoding === 'base64' ? 'base64' : 'utf8';
        const size = encoding === 'base64' ? Buffer.from(f.content, 'base64').length : Buffer.byteLength(f.content);
        if (size > IMPORT_LIMITS.fileBytes) throw bad(`files: ${path} has ${size} bytes (at most ${IMPORT_LIMITS.fileBytes})`, 'LIMITS');
        total += size;
        changes.push({ path: `roles/${role}/${path}`, content: f.content, encoding });
      }
      if (total > IMPORT_LIMITS.totalBytes) throw bad(`files: ${total} bytes in all (at most ${IMPORT_LIMITS.totalBytes})`, 'LIMITS');
      const errs = this.roleErrorsWith(armories, section, role, changes);
      if (errs.length) throw new HttpError(400, 'BAD_ROLE', `roles/${role}: ${errs.join('; ')}`, { errors: errs });
      for (const c of changes) if (c.content !== null) await this.validateFile(section, c.path, c.content, (c.encoding as any) || 'utf8', changes);
      // the role itself stays (roleErrorsWith: ROLE.md or longhall.json is left), so its bindings stay valid
      const ref = this.ref(section);
      const store = this.store(ref, actor);
      for (const c of changes) { if (c.content === null) await store.remove(c.path); else await store.write(c.path, c.content, (c.encoding as any) || 'utf8'); }
      this.touch(section);
      const paths = changes.map(c => c.path);
      const commit = await this.autoCommit(ref, paths, `Role ${role}: ${changes.length === 1 ? (changes[0].content === null ? `remove ${changes[0].path.slice(`roles/${role}/`.length)}` : `edit ${changes[0].path.slice(`roles/${role}/`.length)}`) : `${changes.length} files`}`, actor);
      this.history(actor, 'library.role.edit', { armory: section, summary: `edited role ${role} in ${section}: ${changes.map(c => `${c.content === null ? '-' : ''}${c.path.slice(`roles/${role}/`.length)}`).join(', ')}`, data: { role, paths, commit } });
      this.pendingCache = null;
      const after = this.roleState(await this.load(section, actor, true), section, role);
      return { ok: true, hash: after.hash, settingsHash: after.settingsHash, commit, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /**
   * POST /api/armory/library/role-settings {section, role, set, expectHash}: replacePrompt, model, effort, title and
   * description of a role's longhall.json (null removes a key; replacePrompt false removes it too, as it is the
   * default). Other keys and the file's indentation are kept.
   */
  async editRoleSettings(body: any, actor: string) {
    return this.serial(async () => {
      const { section, role } = this.roleParams(body);
      const set = body?.set;
      if (!set || typeof set !== 'object' || Array.isArray(set) || !Object.keys(set).length) throw bad(`set: an object with some of ${ROLE_SETTINGS_SET.join(', ')}`);
      for (const k of Object.keys(set)) if (!ROLE_SETTINGS_SET.includes(k)) throw bad(`set: ${k} cannot be changed here (only ${ROLE_SETTINGS_SET.join(', ')})`);
      if ('replacePrompt' in set && set.replacePrompt !== null && typeof set.replacePrompt !== 'boolean') throw bad('set.replacePrompt: true, false or null');
      for (const k of ['model', 'effort', 'title', 'description']) if (k in set && set[k] !== null && typeof set[k] !== 'string') throw bad(`set.${k}: a string or null`);
      if (typeof body?.expectHash !== 'string') throw bad('expectHash: settingsHash of the role from GET /api/armory/library/role');
      this.touchAll();
      const { armories } = await this.loadAll(actor);
      const a = armories.find(x => x.name === section);
      if (!a) throw new HttpError(404, 'NOT_FOUND', `armory ${section} could not be loaded`);
      const cur = this.roleState(a, section, role);
      if (body.expectHash !== cur.settingsHash) throw new HttpError(409, 'STALE', `${section}/${role} changed since it was read: reload it and make the change again`, { current: { section, role, settings: cur.settings, settingsHash: cur.settingsHash } });
      const path = `roles/${role}/longhall.json`;
      const lj = a.roles[role].find(f => f.path === 'longhall.json');
      const old = lj ? text(lj) : null;
      if (cur.settings === null || typeof cur.settings !== 'object' || Array.isArray(cur.settings)) throw bad(`${path}: not a JSON object - fix the file first`, 'BAD_ROLE', 409);
      const obj: any = { ...cur.settings };
      for (const [k, v] of Object.entries<any>(set)) {
        if (v === null || (k === 'replacePrompt' && v === false) || (typeof v === 'string' && k !== 'replacePrompt' && !v.trim())) delete obj[k];
        else obj[k] = typeof v === 'string' ? v.trim() : v;
      }
      if (obj.replacePrompt === true && !obj.extends) throw bad('replacePrompt: only for a role that extends another ("extends" in longhall.json)', 'BAD_ROLE');
      const rerrs = roleSettingsErrors(obj);
      if (rerrs.length) throw new HttpError(400, 'BAD_ROLE', `${path}: ${rerrs.join('; ')}`, { errors: rerrs });
      const content = serializeJson(obj, old);
      if (content === (old ?? '')) return { ok: true, changed: false, settingsHash: cur.settingsHash, settings: cur.settings, commit: null, library: await this.library(this.projectsView(), false, actor) };
      const errs = this.roleErrorsWith(armories, section, role, [{ path, content }]);
      if (errs.length) throw new HttpError(400, 'BAD_ROLE', `roles/${role}: ${errs.join('; ')}`, { errors: errs });
      const w = await this.writeFile(section, path, content, actor, { summary: `Role ${role}: ${Object.keys(set).map(k => `${k} ${set[k] === null ? 'removed' : JSON.stringify(set[k])}`).join(', ')}` });
      this.pendingCache = null;
      return { ok: true, changed: true, settingsHash: sha256(content), settings: obj, commit: w.commit, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /** GET /api/armory/library/role-overlay?role=&machine=: the machine's local addition to a role. */
  async roleOverlay(q: { role?: string | null; machine?: string | null }, actor = 'system') {
    const role = this.roleNameParam(q.role);
    const machine = String(q.machine || '');
    if (!machine) throw bad('machine: the machine whose local addition to read');
    this.featureOn(machine, ROLE_OVERLAY_FEATURE);
    const r = await this.hub.call({ actor }, machine, 'roles.overlay.read', { role });
    return { role, machine, exists: !!r.exists, text: r.text ?? null, hash: r.hash ?? null, bytes: r.bytes ?? 0 };
  }

  /** POST /api/armory/library/role-overlay {role, machine, text, expectHash}: writes it (empty text removes the file; the agent keeps a backup). */
  async writeRoleOverlay(body: any, actor: string) {
    const role = this.roleNameParam(body?.role);
    const machine = String(body?.machine || '');
    if (!machine) throw bad('machine: the machine whose local addition to write');
    if (typeof body?.text !== 'string') throw bad('text: the text of <role>.local.md (an empty text removes the file)');
    if (Buffer.byteLength(body.text) > ROLE_TEXT_MAX) throw bad(`text: at most ${ROLE_TEXT_MAX} bytes`, 'LIMITS');
    if (!('expectHash' in (body || {})) || (body.expectHash !== null && typeof body.expectHash !== 'string')) throw bad('expectHash: hash from GET /api/armory/library/role-overlay (null when there was no file)');
    this.featureOn(machine, ROLE_OVERLAY_FEATURE);
    const r = await this.hub.call({ actor }, machine, 'roles.overlay.write', { role, content: body.text, expectHash: body.expectHash });
    if (r?.stale) throw new HttpError(409, 'STALE', `${role}.local.md on ${machine} changed since it was read: reload it and make the change again`, { current: { role, machine, exists: !!r.current?.exists, text: r.current?.text ?? null, hash: r.current?.hash ?? null, bytes: r.current?.bytes ?? 0 } });
    this.history(actor, 'library.role.overlay', { node: machine, summary: r.exists ? `wrote ${role}.local.md on ${machine} (${r.bytes} bytes)` : `removed ${role}.local.md on ${machine}`, data: { role, exists: !!r.exists, hash: r.hash ?? null, backup: r.backup ?? null } });
    return { ok: true, exists: !!r.exists, hash: r.hash ?? null, backup: r.backup ?? null };
  }

  /**
   * GET /api/armory/library/pending: everything a deploy of every enrolled node would change now (from each node's
   * preview), the library row each change belongs to, the repo-mode places that need a branch (information), why a
   * node could not be read, and a stable hash for the deploy-all check. Always read fresh.
   */
  async libraryPending(actor = 'system', o: { fresh?: boolean; exact?: boolean } = {}) {
    // 0.23.3: concurrent identical reads share one computation (never one that started before a write)
    const mode: ViewMode = o.fresh ? 'fresh' : o.exact ? 'exact' : 'view';
    return this.views.run(`pending\0${this.gen}\0${mode}`, () => this.pendingView(actor, mode));
  }

  private async pendingView(actor: string, mode: ViewMode) {
    const age = new Age();
    const { armories, errors } = await this.loadAll(actor, mode === 'fresh' ? 'full' : mode === 'exact');
    age.note(this.armoryVersions(this.refs().map(r => r.name)).oldest);
    const st = this.bindingsState(armories, errors);
    const items: any[] = [], nodes: any[] = [], notes: string[] = [];
    const digests: Record<string, string> = {};
    const anySection = (kind: 'skill' | 'role' | 'agent', n: string) => { const order = [...armories.filter(a => a.kind === 'personal'), ...armories.filter(a => a.kind === 'team')]; return order.find(a => (kind === 'skill' ? a.skills : kind === 'role' ? a.roles : (a.agents || {}))[n])?.name ?? null; };
    // repo-mode places that need a branch (never part of a deploy), read while the machines are previewed
    const branchesP = (async () => {
      if (st.source !== 'bindings' || st.errors.length || !repoBindings(st.records).length) return [] as any[];
      const reg = this.projectsSource ? await this.registry(mode, age) : null;
      return (await this.repoRows(armories, st, reg, actor, { mode, age })).filter(x => x.state === 'library newer' || x.state === 'not in repo')
        .map(x => ({ binding: x.binding, project: x.project, projectName: x.projectName, node: x.node, kind: x.kind, section: x.section, name: x.name, libraryKey: `${x.kind === 'agent' ? 'agent' : 'skill'}:${x.section}/${x.name}`, state: x.state, reason: x.reason, path: x.repo?.path ?? null }));
    })().then(b => ({ b }), (e: any) => ({ e }));
    const per = await Promise.all(this.nodes().map(async n => {
      const enrolled = TOOL_IDS.filter(t => n.tools[t]?.enrolled);
      if (!enrolled.length) return { node: { node: n.name, state: 'not-enrolled', count: 0, reason: `${n.name} is not enrolled in the armory: a deploy writes nothing there`, notes: [] } };
      if (n.status !== 'online') { const reason = `${n.name} is offline: what a deploy would change there is not known, and it is not deployed`; return { node: { node: n.name, state: 'offline', count: 0, reason, notes: [] }, note: reason }; }
      if (!n.available) { const reason = `${n.name}: ${n.reason || 'the armory is not available on this agent'} - not previewed, not deployed`; return { node: { node: n.name, state: 'unavailable', count: 0, reason, notes: [] }, note: reason }; }
      try {
        const { desired, r } = await this.nodePreview(n.name, actor, { mode, age });
        const ch = (r.changes || []).filter((c: any) => !['none', 'skip'].includes(c.action) && !!n.tools[c.tool || 'claude']?.enrolled);
        const skillSection = (tool: string, name: string) => (desired.tools?.[tool]?.skills || []).find(x => x.name === name)?.armory ?? anySection('skill', name);
        const roleSection = (name: string) => desired.dirs.find(x => x.rel === `roles/${name}`)?.armory ?? anySection('role', name);
        const agentSection = (tool: string, name: string) => (desired.tools?.[tool]?.agents || []).find(x => x.name === name)?.armory ?? anySection('agent', name);
        const its = ch.map((c: any) => ({ key: `${n.name}|${c.item}`, node: n.name, item: c.item, kind: c.kind ?? null, tool: c.tool ?? 'claude', action: c.action, path: c.path ?? null, libraryKey: libraryKeyOf(c, skillSection, roleSection, agentSection), ...(c.reason ? { reason: c.reason } : {}) }));
        return { items: its, digest: desiredDigest(desired), node: { node: n.name, state: 'ok', count: ch.length, reason: null, notes: r.notes || [] } };
      } catch (e: any) {
        const reason = `${n.name} could not be previewed: ${e.message || e}`;
        return { node: { node: n.name, state: 'error', count: 0, reason, notes: [] }, note: reason };
      }
    }));
    for (const x of per as any[]) {
      nodes.push(x.node);
      if (x.note) notes.push(x.note);
      if (x.items) items.push(...x.items);
      if (x.digest) digests[x.node.node] = x.digest;
    }
    let branches: any[] = [];
    const br: any = await branchesP;
    if (br.e) notes.push(`library skills kept in repositories could not be read: ${br.e.message || br.e}`); else branches = br.b;
    const keys = new Map<string, { key: string; count: number; nodes: string[]; actions: string[] }>();
    for (const i of items) {
      if (!i.libraryKey) continue;
      const k = keys.get(i.libraryKey) || { key: i.libraryKey as string, count: 0, nodes: [] as string[], actions: [] as string[] };
      k.count++; if (!k.nodes.includes(i.node)) k.nodes.push(i.node); if (!k.actions.includes(i.action)) k.actions.push(i.action);
      keys.set(i.libraryKey, k);
    }
    return {
      at: new Date().toISOString(), cachedAt: age.iso(), count: items.length, hash: pendingHash(items, nodes, digests),
      items, keys: [...keys.values()].sort((x, y) => x.key.localeCompare(y.key)), nodes, branches, notes,
      source: st.source, blocked: st.source === 'bindings' && st.errors.length ? `bindings.json in ${st.armory} is invalid: skills and roles are not deployed until it is fixed` : null,
    };
  }

  /** POST /api/armory/library/deploy {confirm, expectHash}: every node with pending changes, one after another. */
  async libraryDeploy(body: any, actor: string) {
    if (body?.confirm !== true) throw bad('deploy writes managed files on the machines - confirm: true is required', 'NEEDS_CONFIRM', 409);
    if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: hash from GET /api/armory/library/pending');
    return this.serial(async () => {
      // 0.23.3: the list is computed again from what is on the machines now (no cached preview), so a deploy never acts
      // on what an older view showed
      const p = await this.libraryPending(actor, { exact: true });
      if (p.hash !== body.expectHash) throw new HttpError(409, 'STALE', 'what a deploy would change is different from the list you reviewed: review it again', { pending: p });
      const results: any[] = [];
      for (const n of p.nodes.filter((x: any) => x.state === 'ok' && x.count > 0)) {
        const r = (await this.deploy({ nodes: [n.node], confirm: true }, actor)).results[0];
        results.push({ node: n.node, ok: r.ok, applied: r.applied ?? 0, error: r.error ?? null, backupDir: r.backupDir ?? null, changes: (r.changes || []).filter((c: any) => !['none', 'skip'].includes(c.action)).map((c: any) => ({ item: c.item, kind: c.kind ?? null, tool: c.tool ?? 'claude', action: c.action, path: c.path ?? null })), notes: r.notes || [] });
      }
      const skipped = p.nodes.filter((x: any) => x.state !== 'ok').map((x: any) => ({ node: x.node, state: x.state, reason: x.reason }));
      this.history(actor, 'library.deploy', { summary: results.length ? `deployed ${results.map(r => `${r.node} ${r.ok ? `(${r.applied})` : 'FAILED'}`).join(', ')}` : 'nothing to deploy', ok: results.every(r => r.ok), data: { hash: p.hash, nodes: results.map(r => ({ node: r.node, ok: r.ok, error: r.error })), skipped } });
      return { ok: results.every(r => r.ok), hash: p.hash, count: p.count, results, skipped, branches: p.branches, notes: p.notes };
    });
  }

  /** Reads the skill to import (project checkout, a machine's tool folder, or a git repository) - no write. */
  private async importRead(from: any, sectionRef: ArmoryRef, actor: string, kind: 'skill' | 'agent' = 'skill') {
    if (!from || typeof from !== 'object') throw bad(kind === 'agent' ? 'from: {type: "project", project, machine, name} | {type: "git", url, ref?, path?}' : 'from: {type: "project", project, machine, dir?, name} | {type: "node", machine, tool, name} | {type: "git", url, ref?, path?}');
    // 0.27.0: an agent from a project checkout (.claude/agents/<name>.md, armory.projectAgents.read) or from git
    if (kind === 'agent' && from.type === 'project') {
      const name = String(from.name || '');
      if (!validName(name)) throw bad('from.name: the agent name (.claude/agents/<name>.md)');
      const c = await this.agentCheckout(from.project, from.machine);
      const r = await this.hub.call({ actor }, c.node, 'armory.projectAgents.read', { project: c.path, name });
      if (r?.ok === false) throw new HttpError(409, 'REFUSED', `${r.refused}: ${r.detail}`, { refused: r.refused, detail: r.detail });
      return { files: (r.files || []) as TreeFile[], name, from: { type: 'project', project: c.pid, machine: c.node, name }, source: { type: 'project', project: c.pid, node: c.node, path: `${AGENT_DIRS.claude.project}/${name}.md` }, label: `${c.pid} on ${c.node}`, notes: [] as string[] };
    }
    if (kind === 'agent' && from.type !== 'git') throw bad('from.type: project or git for an agent');
    if (from.type === 'project') {
      const name = String(from.name || ''), machine = String(from.machine || ''), project = String(from.project || '');
      if (!validName(name)) throw bad('from.name: the skill folder name');
      if (!this.projectSkills) throw new HttpError(501, 'UNSUPPORTED', 'project skills are not available on this hub');
      const dir = from.dir === 'agents' ? 'agents' : 'claude';
      const r = await this.projectSkills.read({ project, node: machine, skill: name, dir }, actor);
      return { files: r.files as TreeFile[], name, from: { type: 'project', project, machine, dir, name }, source: { type: 'project', project, node: machine, path: `${dir === 'agents' ? '.agents/skills' : '.claude/skills'}/${name}` }, label: `${project} on ${machine}`, notes: r.link ? [`${r.path} is a link to ${r.link}: its files were read`] : [] as string[] };
    }
    if (from.type === 'node') {
      const name = String(from.name || ''), machine = String(from.machine || '');
      if (!validName(name)) throw bad('from.name: the skill folder name');
      const tool = toolParam(from.tool);
      this.ensureAvailable(machine);
      const nf = await this.hub.call({ actor }, machine, 'armory.nodeFiles', skillFilesParams(tool, name));
      return { files: nf.files as TreeFile[], name, from: { type: 'node', machine, tool, name }, source: { type: 'node', node: machine, tool, path: nf.path }, label: `${toolMeta(tool).label} on ${machine}`, notes: [] as string[] };
    }
    if (from.type === 'git') {
      const allowFile = process.env.LONGHALL_IMPORT_ALLOW_FILE === '1';
      const chk = checkImportUrl(from.url, allowFile);
      if (!chk.ok) throw new HttpError(400, 'BAD_URL', `${chk.refused}: ${chk.detail}`, { refused: chk.refused, detail: chk.detail });
      const p: any = { url: String(from.url).trim(), ref: from.ref ? String(from.ref) : null, path: from.path ? String(from.path) : null, ...(kind === 'agent' ? { kind: 'agent' } : {}) };
      let r: any;
      if (!sectionRef.node) r = await importFetch(p, { allowFile, tmpRoot: tmpdir() });
      else {
        this.ensureAvailable(sectionRef.node);
        const m = this.hub.machines.get(sectionRef.node);
        if (!(m?.conn.info?.features || []).includes(LIBRARY_IMPORT_FEATURE)) throw new HttpError(501, 'UNSUPPORTED', `${sectionRef.node}: the agent does not import skills from git (it does not announce ${LIBRARY_IMPORT_FEATURE}) - upgrade it`);
        if (kind === 'agent' && !this.libraryAgentsSupported(sectionRef.node)) throw new HttpError(501, 'UNSUPPORTED', `${sectionRef.node}: the agent does not import agents from git (it does not announce ${LIBRARY_AGENTS_FEATURE}) - upgrade it`);
        r = await this.hub.call({ actor }, sectionRef.node, 'armory.import.fetch', p);
      }
      if (r.ok === false) throw new HttpError(409, 'REFUSED', `${r.refused}: ${r.detail}`, { refused: r.refused, detail: r.detail });
      return { files: r.files as TreeFile[], name: r.name as string | null, from: { type: 'git', url: r.url, ref: r.ref, path: r.path }, source: { type: 'git', url: r.url, ...(r.ref ? { ref: r.ref } : {}), ...(r.path ? { path: r.path } : {}), commit: r.commit }, label: r.url, notes: r.notes || [] };
    }
    throw bad('from.type: project, node or git (a plain URL of one SKILL.md is not supported)');
  }

  /** The import preview (and, with confirm, the write): files, limits, licence, collision, provenance. */
  private async importPlan(body: any, actor: string) {
    const kind = repoKind(body?.kind);
    const section = String(body?.section || '');
    if (!validName(section)) throw bad('section: the library section (armory) to import into');
    const ref = this.ref(section);
    if (kind === 'agent') return this.importAgentPlan(body, section, ref, actor);
    const read = await this.importRead(body?.from, ref, actor);
    const notes = [...read.notes];
    let files = (read.files || []).map(f => ({ ...f, size: f.size ?? (f.encoding === 'base64' ? Buffer.from(f.content, 'base64').length : Buffer.byteLength(f.content)) }));
    if (files.some(f => f.path === META_FILE)) { notes.push(`${META_FILE}: Longhall's own metadata file - not imported`); files = files.filter(f => f.path !== META_FILE); }
    const name = body?.name ? String(body.name) : read.name;
    if (!validName(name)) throw bad('name: the skill name in the library (letters, digits, . _ -)');
    const refuseWith = (refused: string, detail: string) => new HttpError(409, 'REFUSED', `${refused}: ${detail}`, { refused, detail });
    if (files.length > IMPORT_LIMITS.files) throw refuseWith(IMPORT_REFUSALS.limits, `${files.length} files (at most ${IMPORT_LIMITS.files})`);
    const big = files.find(f => f.size > IMPORT_LIMITS.fileBytes);
    if (big) throw refuseWith(IMPORT_REFUSALS.limits, `${big.path} has ${big.size} bytes (at most ${IMPORT_LIMITS.fileBytes} per file)`);
    const bytes = files.reduce((x, f) => x + f.size, 0);
    if (bytes > IMPORT_LIMITS.totalBytes) throw refuseWith(IMPORT_REFUSALS.limits, `${bytes} bytes in all (at most ${IMPORT_LIMITS.totalBytes})`);
    const badPath = files.find(f => !writablePath(`skills/${name}/${f.path}`));
    if (badPath) throw refuseWith(IMPORT_REFUSALS.badPath, `${badPath.path} cannot be written into a skill`);
    if (!files.some(f => f.path === 'SKILL.md')) throw refuseWith(IMPORT_REFUSALS.noSkill, `the folder has no SKILL.md`);
    files.sort((x, y) => x.path.localeCompare(y.path));
    const a = await this.load(section, actor, true);
    const cur = a.skills[name] || null;
    const hash = skillFilesHash(files);
    const diff = cur ? filesDiff(cur.files, files) : null;
    const same = !!diff && !diff.added.length && !diff.removed.length && !diff.changed.length;
    const replace = body?.replace === true;
    const refused = cur && !same && !replace ? `${section} already has a skill ${name} with other files: import it under another name, or replace it` : null;
    const md = files.find(f => f.path === 'SKILL.md')!;
    const description = (await import('../../../agent/src/armory/util.mjs')).frontmatter(md.encoding === 'utf8' ? md.content : '').description || null;
    const source = { ...read.source, hash, at: new Date().toISOString(), by: actor };
    return {
      kind: 'skill' as 'skill' | 'agent', section, name, ref, a, files, cur: cur as { files: TreeFile[]; hash: string; meta?: any; metaError?: string } | null, hash, source, read,
      preview: { kind: 'skill', dryRun: true, written: false, section, name, from: read.from, description, files: files.map(f => ({ path: f.path, size: f.size, encoding: f.encoding, ...(f.mode ? { mode: f.mode } : {}) })), count: files.length, bytes, hash,
        exists: !!cur, same, diff, licence: licenceOf(files), source, refused, notes, errors: [] as string[] },
    };
  }

  /**
   * 0.27.0: the import preview of an agent: exactly AGENT.md (longhall.json from the source is not imported), the name
   * from `name`, else the frontmatter name, else the file name; an agent that could not be delivered is refused.
   */
  private async importAgentPlan(body: any, section: string, ref: ArmoryRef, actor: string) {
    const read = await this.importRead(body?.from, ref, actor, 'agent');
    const notes = [...read.notes];
    let files = (read.files || []).map(f => ({ ...f, size: f.size ?? (f.encoding === 'base64' ? Buffer.from(f.content, 'base64').length : Buffer.byteLength(f.content)) }));
    if (files.some(f => f.path === AGENT_META_FILE)) { notes.push(`${AGENT_META_FILE}: Longhall's own metadata file - not imported`); files = files.filter(f => f.path !== AGENT_META_FILE); }
    const refuseWith = (refused: string, detail: string) => new HttpError(409, 'REFUSED', `${refused}: ${detail}`, { refused, detail });
    const md = files.find(f => f.path === AGENT_FILE);
    if (!md) throw refuseWith((IMPORT_REFUSALS as any).noAgent || `no ${AGENT_FILE} in the folder`, `the source has no agent file (${AGENT_FILE}, or .claude/agents/<name>.md in a project)`);
    const other = files.find(f => f.path !== AGENT_FILE);
    if (other) throw refuseWith(IMPORT_REFUSALS.badPath, `${other.path}: an agent is one file (${AGENT_FILE})`);
    if (md.size > IMPORT_LIMITS.fileBytes) throw refuseWith(IMPORT_REFUSALS.limits, `${AGENT_FILE} has ${md.size} bytes (at most ${IMPORT_LIMITS.fileBytes})`);
    const mdText = md.encoding === 'base64' ? Buffer.from(md.content, 'base64').toString('utf8') : md.content;
    const fmName = (await import('../../../agent/src/armory/util.mjs')).frontmatter(mdText).name?.trim() || null;
    const name = body?.name ? String(body.name) : fmName || read.name;
    if (!validName(name)) throw bad('name: the agent name in the library (letters, digits, . _ -)');
    files = [{ path: AGENT_FILE, content: mdText, encoding: 'utf8', size: Buffer.byteLength(mdText) }];
    const a = await this.load(section, actor, true);
    const cur = a.agents?.[name] || null;
    const errors = agentErrors(name, [{ path: AGENT_FILE, content: mdText }], cur?.meta);
    const hash = filesHash(files);
    const diff = cur ? filesDiff(cur.files, files) : null;
    const same = !!diff && !diff.added.length && !diff.removed.length && !diff.changed.length;
    const replace = body?.replace === true;
    const refused = errors.length ? `the agent cannot be delivered as it is: ${errors.join('; ')}`
      : cur && !same && !replace ? `${section} already has an agent ${name} with another ${AGENT_FILE}: import it under another name, or replace it` : null;
    const description = (await import('../../../agent/src/armory/util.mjs')).frontmatter(mdText).description || null;
    const source = { ...read.source, hash, at: new Date().toISOString(), by: actor };
    return {
      kind: 'agent' as 'skill' | 'agent', section, name, ref, a, files: files as (TreeFile & { size: number })[], cur: cur as { files: TreeFile[]; hash: string; meta?: any; metaError?: string } | null, hash, source, read,
      preview: { kind: 'agent', dryRun: true, written: false, section, name, from: read.from, description, files: files.map(f => ({ path: f.path, size: f.size, encoding: f.encoding })), count: 1, bytes: files[0].size, hash,
        exists: !!cur, same, diff, licence: licenceOf(files), source, refused, notes, errors },
    };
  }

  /** Writes a planned import: the files plus longhall.json with the source record (other metadata kept). */
  private async importWrite(pl: Awaited<ReturnType<ArmoryService['importPlan']>>, actor: string) {
    const meta = pl.cur?.meta && typeof pl.cur.meta === 'object' && !pl.cur.metaError ? { ...pl.cur.meta } : {};
    meta.source = pl.source;
    const mtext = JSON.stringify(meta, null, 2) + '\n';
    if (pl.kind === 'agent') {
      const w = await this.addAgent(pl.section, pl.name, text(pl.files[0])!, mtext, { replace: !!pl.cur, message: `Import agent ${pl.name} from ${pl.read.label}`, action: 'library.import', summary: `imported agent ${pl.section}/${pl.name} from ${pl.read.label}${pl.cur ? ' (replacing the library agent)' : ''}` }, actor);
      this.pendingCache = null;
      return w;
    }
    const files: TreeFile[] = [...pl.files, { path: META_FILE, content: mtext, encoding: 'utf8', size: Buffer.byteLength(mtext) }];
    const w = await this.addSkill(pl.section, pl.name, files, { replace: !!pl.cur, message: `Import skill ${pl.name} from ${pl.read.label}`, action: 'library.import', summary: `imported ${pl.section}/${pl.name} from ${pl.read.label} (${pl.files.length} files${pl.cur ? ', replacing the library skill' : ''})` }, actor);
    this.pendingCache = null;
    return w;
  }

  /** POST /api/armory/library/import {from, section, name?, replace?, confirm?} */
  async importSkill(body: any, actor: string) {
    return this.serial(async () => {
      const pl = await this.importPlan(body, actor);
      if (body?.confirm !== true) return pl.preview;
      if (pl.preview.refused) throw new HttpError(409, pl.preview.errors.length ? 'BAD_AGENT' : 'EXISTS', pl.preview.refused);
      const w = await this.importWrite(pl, actor);
      return { ...pl.preview, dryRun: false, written: true, paths: w.paths, commit: w.commit, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /**
   * POST /api/armory/library/connect {project, machine, name, section, as?, tools?, replace?, confirm?, expectHash}:
   * "Connect to library" for a skill that lives only in a project repository: imports .claude/skills/<name> from that
   * machine's checkout into the section (provenance: project) and binds it to the project in mode repo on that machine,
   * in one action with one preview. The repository copy has no .library.json entry until a prepared branch is merged.
   */
  async connectSkill(body: any, actor: string) {
    return this.serial(async () => {
      if (typeof body?.expectHash !== 'string' || !body.expectHash) throw bad('expectHash: bindingsFile.hash from GET /api/armory/library');
      const cur = await this.bindingsForEdit(actor);
      if (body.expectHash !== cur.hash) throw new HttpError(409, 'STALE', 'bindings.json changed since it was read: reload the library and make the change again', { hash: cur.hash, bindings: cur.data.bindings ?? null });
      const project = String(body?.project || ''), machine = String(body?.machine || ''), skill = String(body?.name || '');
      if (!project) throw bad('project: a project id');
      // 0.27.0: kind agent connects .claude/agents/<name>.md the same way (an agent binding in mode repo)
      const kind = repoKind(body?.kind);
      const pl = await this.importPlan({ kind, from: kind === 'agent' ? { type: 'project', project, machine, name: skill } : { type: 'project', project, machine, dir: 'claude', name: skill }, section: body?.section, name: body?.as || skill, replace: body?.replace === true }, actor);
      const op = { op: 'set', item: { section: pl.section, kind, name: pl.name }, target: { type: 'project', project, mode: 'repo' }, machine, on: true, ...(body?.tools !== undefined ? { tools: body.tools } : {}) };
      // the binding is checked against the library as it will be (the item may not exist yet)
      const shadow = (list: LoadedArmory[]) => list.map(x => {
        if (x.name !== pl.section) return x;
        if (kind === 'agent') return x.agents?.[pl.name] ? x : { ...x, agents: { ...(x.agents || {}), [pl.name]: { files: pl.files, hash: pl.hash, description: pl.preview.description, errors: [] } } };
        return x.skills[pl.name] ? x : { ...x, skills: { ...x.skills, [pl.name]: { files: pl.files, hash: pl.hash, description: pl.preview.description } } };
      });
      const dry = await this.bindingsOps([op], actor, null, body.expectHash, shadow);
      const binding = { op, result: dry.results[0], record: (dry.data.bindings as Binding[]).find(b => dry.results[0].ids.includes(b.id)) ?? null };
      const next = kind === 'agent' ? 'the repository copy has no .claude/agents/.library.json entry yet: Prepare branch (Armory > Library) writes it; until that branch is merged the place shows "not in repo"'
        : 'the repository copy has no .library.json entry yet: Prepare branch (Armory > Library) writes it; until that branch is merged the place shows "not in repo"';
      const preview = { dryRun: true, written: false, import: pl.preview, binding, bindingsHash: cur.hash, refused: pl.preview.refused, next };
      if (body?.confirm !== true) return preview;
      if (pl.preview.refused) throw new HttpError(409, pl.preview.errors.length ? 'BAD_AGENT' : 'EXISTS', pl.preview.refused);
      const w = await this.importWrite(pl, actor);
      let b;
      try { b = await this.bindingsOps([op], actor, `Connect ${pl.section}/${pl.name} to ${project} (mode repo) on ${machine}`); }
      catch (e: any) { throw new HttpError(409, 'PARTIAL', `the ${kind} was imported into ${pl.section} (${w.paths.join(', ')}), but the binding was not written: ${e.message} - tick ${machine} for the project in WHERE IT GOES`, { imported: { paths: w.paths, commit: w.commit } }); }
      return { ...preview, dryRun: false, written: true, import: { ...pl.preview, dryRun: false, written: true, paths: w.paths, commit: w.commit }, binding: { ...binding, result: b.results[0], record: (b.data.bindings as Binding[]).find(x => b.results[0].ids.includes(x.id)) ?? null }, hash: b.hash, commit: b.commit, library: await this.library(this.projectsView(), false, actor) };
    });
  }

  /** 0.25.x: with bindings.json as the source, a write of a personal nodes file may not change its skills or roles lists. */
  private async refuseNodeLists(name: string, path: string, content: string) {
    let next: any;
    try { next = JSON.parse(content); } catch { return; }
    const { armories, errors } = await this.loadAll('system', true);
    const a = armories.find(x => x.name === name);
    if (!a || a.kind !== 'personal' || this.bindingsState(armories, errors).source !== 'bindings') return;
    let cur: any = {};
    const f = a.files.get(path);
    if (f) { try { cur = JSON.parse(f.encoding === 'utf8' ? f.content : Buffer.from(f.content, 'base64').toString('utf8')) || {}; } catch {} }
    const changed = ['skills', 'roles'].filter(k => !deepEqual(cur?.[k] ?? null, next?.[k] ?? null));
    if (changed.length) throw new HttpError(409, 'USE_BINDINGS', `${name}:${path}: bindings.json decides which machine gets which skill and role now, so the ${changed.join(' and ')} list${changed.length > 1 ? 's' : ''} here ${changed.length > 1 ? 'are' : 'is'} only a generated rollback copy - change it in Armory > Library (WHERE IT GOES); nothing was written`);
  }

  /**
   * 0.25.x: a skill or role that bindings.json names cannot be removed from its armory (every deploy would stop).
   * 0.23.0: nor a skill a role references in its longhall.json "skills" (any armory, "private" resolved): the role
   * would not be delivered. `pending` = what a proposal changes at the same time (its bindings.json records, and the
   * reference lists of the roles it rewrites or removes: null = no list).
   */
  private async refuseBoundRemoval(name: string, path: string, pending?: { records?: Binding[]; roleSkills?: Map<string, unknown[] | null> }) {
    // 0.27.0: agents/<name> and agents/<name>/AGENT.md too
    const m = /^(skills|roles|agents)\/([^/]+)(\/(SKILL\.md|ROLE\.md|AGENT\.md))?$/.exec(path);
    if (!m || (m[4] && m[4] !== (m[1] === 'skills' ? 'SKILL.md' : m[1] === 'roles' ? 'ROLE.md' : AGENT_FILE))) return;
    const kind = m[1] === 'skills' ? 'skill' : m[1] === 'roles' ? 'role' : 'agent';
    let armories: LoadedArmory[], errors: { name: string; error: string }[];
    try { ({ armories, errors } = await this.loadAll('system', true)); } catch { return; }
    const st = this.bindingsState(armories, errors);
    if (st.source === 'bindings') {
      const ids = ((pending?.records ?? st.records) || []).filter(b => b?.item?.section === name && b.item.kind === kind && b.item.name === m[2]).map(b => b.id);
      if (ids.length) throw new HttpError(409, 'BOUND', `${kind} ${name}/${m[2]} has bindings (${ids.join(', ')}): remove them in Armory > Library first - bindings.json would name a missing ${kind} and stop every deploy; nothing was removed`);
    }
    if (kind !== 'skill') return;
    const roles = roleRefsTo(armories, name, m[2], pending?.roleSkills);
    if (roles.length) throw new HttpError(409, 'IN_ROLES', `skill ${name}/${m[2]} is in the skills of role${roles.length > 1 ? 's' : ''} ${roles.join(', ')}: take it out of ${roles.length > 1 ? 'those roles' : 'that role'} in Armory > Library first - ${roles.length > 1 ? 'they' : 'it'} would not be delivered; nothing was removed`);
  }

  // ---------- skill visibility (0.23.0) ----------

  /** What a session sees per machine, tool and registered project (read-only). */
  async visibility(projects: ProjectSkillsOverview, refresh = false, actor = 'system'): Promise<Visibility> {
    const { nodes } = await this.inventoryAll(refresh, actor);
    let po: any = null, projectsError: string | null = null;
    try { po = await projects.overview(refresh, actor); } catch (e: any) { projectsError = e.message || String(e); }
    return buildVisibility({ nodes: [...this.hub.machines.keys()], inventories: nodes, projects: po, projectsError });
  }

  /** Stores the visibility now (fresh inventories) under kv library.visibility.<id>. */
  async visibilitySnapshot(projects: ProjectSkillsOverview, body: any, actor: string) {
    const v = await this.visibility(projects, true, actor);
    let id = visibilityId(new Date(v.at));
    for (let i = 2; this.db.kvGet(VISIBILITY_KV_PREFIX + id); i++) id = `${visibilityId(new Date(v.at))}-${i}`;
    const note = body?.note == null ? null : String(body.note).trim().slice(0, 200) || null;
    this.db.kvSet(VISIBILITY_KV_PREFIX + id, { id, at: v.at, actor, note, visibility: v });
    this.history(actor, 'visibility.snapshot', { summary: `stored skill visibility snapshot ${id}${note ? ` (${note})` : ''}`, data: { id } });
    return { id, at: v.at, note, ...this.snapshotSummary(v) };
  }

  private snapshotSummary(v: Visibility) {
    return { places: v.places.length, readable: v.places.filter(p => p.state === 'ok').length, unavailable: v.machines.filter(m => m.state !== 'ok') };
  }

  visibilitySnapshots() {
    return { snapshots: this.db.kvKeys(VISIBILITY_KV_PREFIX).map(k => { const s = this.db.kvGet(k.k); return { id: s?.id ?? k.k.slice(VISIBILITY_KV_PREFIX.length), at: s?.at ?? k.updatedAt, actor: s?.actor ?? null, note: s?.note ?? null, ...(s?.visibility ? this.snapshotSummary(s.visibility) : {}) }; }) };
  }

  /** The visibility now; with `compare` (a snapshot id) also the differences from that snapshot (inventories read fresh). */
  async visibilityView(projects: ProjectSkillsOverview, q: { refresh?: boolean; compare?: string | null }, actor = 'system') {
    let snap: any = null;
    if (q.compare) {
      snap = this.db.kvGet(VISIBILITY_KV_PREFIX + q.compare);
      if (!snap?.visibility) throw new HttpError(404, 'NOT_FOUND', `no visibility snapshot ${q.compare}`);
    }
    const v = await this.visibility(projects, q.refresh || !!snap, actor);
    return snap ? { ...v, compare: { id: snap.id, at: snap.at, note: snap.note ?? null, ...compareVisibility(snap.visibility, v) } } : v;
  }

  // ---------- desired state, preview, deploy ----------

  /**
   * The desired state of one node. 0.23.3: `mode` exact (the default: deploys, drift overwrite) checks every armory's
   * fingerprint now and reads the registry as before; view (library views, previews) may use what was confirmed in the
   * last second and an older registry scan or inventory while a new one is read; fresh reads everything again.
   */
  async desired(node: string, actor = 'system', mode: ViewMode = 'exact'): Promise<{ desired: DesiredNode; loadErrors: { name: string; error: string }[] }> {
    // a fresh view has read every armory in full right before (libraryView, pendingView)
    const { armories, errors } = await this.loadAll(actor, mode === 'exact');
    const pr = await this.projectCheckouts(node, armories, errors, actor, mode);
    return { desired: this.computeFor(node, armories, errors, pr), loadErrors: errors };
  }

  /**
   * 0.23.3: the preview of everything a deploy of the node would change (armory.preview of its whole desired state),
   * shared by the pending list, the library view's project places and the deploy bar. Kept per node and desired state
   * for PREVIEW_MS (the machine's files can change outside the hub; a write through the hub to that machine forgets
   * it); exact and fresh ask the agent now.
   */
  private async nodePreview(node: string, actor: string, o: { mode?: ViewMode; age?: Age } = {}): Promise<{ desired: DesiredNode; r: any; loadErrors: { name: string; error: string }[] }> {
    const mode = o.mode ?? 'exact';
    const { desired, loadErrors } = await this.desired(node, actor, mode);
    const call = () => this.hub.call({ actor }, node, 'armory.preview', { desired });
    if (mode === 'exact') return { desired, r: await call(), loadErrors };
    const c = await this.previews.get(`${node}\0${sha256(stableStringify(desired))}`, call, { fresh: mode === 'fresh' });
    o.age?.note(c.at);
    return { desired, r: c.value, loadErrors };
  }

  /**
   * 0.16.9: undeployed changes per enrolled node - what a deploy would write now (the preview without "none" and
   * "skip"). A change can reach a layer without a proposal (a session edits the armory directly), so the panel needs
   * this count for a mark on Armory. Cached 60 s; any armory change made through Longhall clears the cache.
   */
  private pendingCache: { at: number; data: any } | null = null;
  async pending(actor = 'system', refresh = false) {
    if (!refresh && this.pendingCache && Date.now() - this.pendingCache.at < 60_000) return this.pendingCache.data;
    if (refresh) this.touchAll(); // check the armories again too
    const auto = this.autoDeploySettings();
    // 0.23.3: the machines in parallel, from the same cached previews as the library's pending list
    const nodes: any[] = (await Promise.all(this.nodes().map(async n => {
      if (!TOOL_IDS.some(t => n.tools[t]?.enrolled)) return null;
      if (!n.available) return { node: n.name, count: 0, auto: 0, items: [], error: n.reason || 'not available' };
      try {
        const { r, loadErrors } = await this.nodePreview(n.name, actor, { mode: refresh ? 'fresh' : 'view' });
        // only the tools enrolled on this node: a deploy writes nothing for the others
        const ch = (r.changes || []).filter((c: any) => !['none', 'skip'].includes(c.action) && !!n.tools[c.tool || 'claude']?.enrolled);
        // 0.23.13: the changes the automatic deploy takes by itself are marked, so the panel does not ask for a click.
        // Not marked: the switch is off, the machine is offline, an armory could not be read, or the automatic deploy
        // of exactly these changes was tried already and they are still here (it failed: the click is needed).
        const tried = this.autoDone.has(n.name) && this.autoDone.get(n.name) === this.autoSeen.get(n.name);
        const takes = auto.enabled && n.status === 'online' && !loadErrors.length && !tried;
        const items = ch.map((c: any) => ({ item: c.item, action: c.action, tool: c.tool ?? null, kind: c.kind ?? null, ...(takes && autoEligible(c) ? { auto: true } : {}) }));
        return { node: n.name, count: ch.length, auto: items.filter((i: any) => i.auto).length, items };
      } catch (e: any) { return { node: n.name, count: 0, auto: 0, items: [], error: e.message }; }
    }))).filter(Boolean);
    const data = { nodes, total: nodes.reduce((a, x) => a + x.count, 0), autoTotal: nodes.reduce((a, x) => a + (x.auto || 0), 0), autoDeploy: { enabled: auto.enabled, intervalSec: Math.round(this.autoDeployMs / 1000) }, at: new Date().toISOString() };
    this.pendingCache = { at: Date.now(), data };
    return data;
  }

  async preview(node: string, opts: { only?: string[]; takeOver?: boolean; overwriteDrift?: boolean } = {}, actor = 'system') {
    this.ensureAvailable(node);
    const { desired, loadErrors } = await this.desired(node, actor, 'view');
    const r = await this.hub.call({ actor }, node, 'armory.preview', { desired, ...opts });
    let semantic: any = null;
    if (desired.claudeMd) {
      try {
        const inv = await this.inventory(node, true, actor);
        const before = inv.claudeMd?.effective ?? '';
        const after = stripHeader(desired.claudeMd.content);
        semantic = { before, after, diff: unifiedDiff(before, after, 'effective now (with @imports)', 'armory (without header)'), equal: before.replace(/\s+$/, '') === after.replace(/\s+$/, '') };
      } catch (e: any) { semantic = { error: e.message }; }
    }
    let semanticCodex: any = null;
    if (desired.codexMd) {
      try {
        const inv = await this.inventory(node, false, actor);
        const before = inv.codexAgentsMd?.content ?? '';
        const after = stripHeader(desired.codexMd.content);
        semanticCodex = { before, after, diff: unifiedDiff(stripHeader(before), after, '~/.codex/AGENTS.md now', 'armory (without header)'), equal: stripHeader(before).replace(/\s+$/, '') === after.replace(/\s+$/, '') };
      } catch (e: any) { semanticCodex = { error: e.message }; }
    }
    // other tools (0.12.0): the rules file on the node now vs the armory, without the header
    const semanticTools: Record<string, any> = { codex: semanticCodex };
    const toolFiles: Record<string, any> = {};
    for (const t of TOOL_META) {
      const want = desired.tools?.[t.id]?.rules ?? null;
      toolFiles[t.id] = want ? { content: want.content, layers: want.layers.map(l => ({ armory: l.armory, path: l.path, start: l.start, end: l.end })) } : null;
      if (t.id === 'claude' || t.id === 'codex' || !want) continue;
      try {
        const inv = await this.inventory(node, false, actor);
        const path = inv.tools?.[t.id]?.rules?.path;
        const nf = path ? await this.hub.call({ actor }, node, 'armory.nodeFiles', { kind: 'toolRules', tool: t.id }) : null;
        const before = stripHeader(nf?.content ?? '');
        const after = stripHeader(want.content);
        semanticTools[t.id] = { before, after, diff: unifiedDiff(before, after, `${t.rulesFile} now`, 'armory (without header)'), equal: before.replace(/\s+$/, '') === after.replace(/\s+$/, '') };
      } catch (e: any) { semanticTools[t.id] = { error: e.message }; }
    }
    // 0.24.1: library skills kept in repositories, for information (a deploy never prepares branches)
    let libraryRepo: any[] = [];
    const repoNotes: string[] = [];
    try {
      const { armories, errors } = await this.loadAll(actor);
      const st = this.bindingsState(armories, errors);
      if (st.source === 'bindings' && !st.errors.length && repoBindings(st.records, node).length) {
        const reg = this.projectsSource ? await this.projectsSource.overview(false) : null;
        libraryRepo = await this.repoRows(armories, st, reg, actor, { node });
        if (libraryRepo.length) repoNotes.push(REPO_PREVIEW_NOTE, ...libraryRepo.map(x => `project ${x.project}: ${x.kind === 'agent' ? `agent ${x.name}` : x.name} (mode repo): ${x.state} - ${x.reason}`));
      }
    } catch (e2: any) { repoNotes.push(`library skills kept in repositories could not be read: ${e2.message || e2}`); }
    const e = this.db.enrollment(node);
    const enrolledTools = Object.fromEntries(TOOL_IDS.map(t => [t, !!this.db.enrollment(node, t)]));
    return { node, libraryRepo, enrolled: !!e, enrolledAt: e?.enrolledAt ?? null, enrolledTools, codexMd: desired.codexMd ? { content: desired.codexMd.content, layers: desired.codexMd.layers } : null, toolFiles, armories: desired.armories, notes: [...(r.notes || []), ...repoNotes], errors: [...desired.errors, ...loadErrors.map(x => `${x.name}: ${x.error}`)], changes: r.changes, semantic, semanticCodex, semanticTools, at: new Date().toISOString() };
  }

  async deploy(body: any, actor: string) {
    if (body?.confirm !== true) throw bad('deploy writes managed files on the nodes - confirm: true is required', 'NEEDS_CONFIRM', 409);
    const nodes: string[] = Array.isArray(body?.nodes) ? body.nodes.map(String) : [];
    if (!nodes.length) throw bad('nodes: at least one node');
    const opts = { only: Array.isArray(body?.only) ? body.only.map(String) : undefined, takeOver: body?.takeOver === true, overwriteDrift: body?.overwriteDrift === true };
    // an automatic deploy (autoDeployTick) is marked in the history row
    const auto = actor === AUTO_DEPLOY_ACTOR;
    const results: any[] = [];
    for (const node of nodes) {
      try {
        this.hub.get(node);
        if (!this.enrolledAny(node)) { results.push({ node, ok: false, error: `${node} is not enrolled in the armory - nothing was written` }); continue; }
        this.ensureAvailable(node);
        const { desired } = await this.desired(node, actor);
        const r = await this.hub.call({ actor }, node, 'armory.apply', { desired, ...opts, confirm: true, actor });
        const changed = (r.changes || []).filter((c: any) => c.action !== 'none');
        this.history(actor, 'deploy', { node, armory: desired.armories.join(',') || null, summary: changed.length ? changed.map((c: any) => `${c.action} ${c.item}`).join(', ') : 'no changes', data: { changes: changed.map((c: any) => ({ item: c.item, action: c.action, path: c.path, stats: c.stats || null })), backupDir: r.backupDir, opts, ...(auto ? { auto: true } : {}) } });
        this.inv.delete(node);
        results.push({ node, ok: true, applied: r.applied, backupDir: r.backupDir, changes: r.changes, notes: r.notes });
      } catch (e: any) {
        this.history(actor, 'deploy', { node, summary: `failed: ${e.message}`, ok: false, error: e.message, ...(auto ? { data: { opts, auto: true } } : {}) });
        results.push({ node, ok: false, error: e.message });
      }
    }
    return { results };
  }

  // ---------- 0.23.11: automatic deploy of skill and role changes ----------

  private autoTimer: ReturnType<typeof setInterval> | null = null;
  private autoRunning = false;
  /** per node: the signature of its eligible changes seen at the previous tick */
  private autoSeen = new Map<string, string>();
  /** per node: the signature last deployed automatically (ok or failed): not deployed again until it changes */
  private autoDone = new Map<string, string>();
  private autoLast: AutoDeployResult[] = [];
  autoDeployMs = AUTO_DEPLOY_MS;

  autoDeploySettings(): AutoDeploySettings {
    const v = this.db.kvGet<Partial<AutoDeploySettings>>(AUTO_DEPLOY_KEY) || {};
    return { enabled: v.enabled === true, changedAt: v.changedAt ?? null, changedBy: v.changedBy ?? null };
  }

  /** GET /api/armory/auto-deploy */
  autoDeployView() { return { ...this.autoDeploySettings(), intervalSec: Math.round(this.autoDeployMs / 1000), last: this.autoLast.slice() }; }

  /** POST /api/armory/auto-deploy {enabled} (the route admits the panel and the admin token only): audited, event `settings`. */
  setAutoDeploy(body: any, actor: string) {
    if (typeof body?.enabled !== 'boolean') throw bad('enabled: true | false');
    const prev = this.autoDeploySettings();
    const next: AutoDeploySettings = { enabled: body.enabled, changedAt: new Date().toISOString(), changedBy: actor };
    this.db.kvSet(AUTO_DEPLOY_KEY, next);
    // a new start: nothing seen before the switch counts as stable
    this.autoSeen.clear();
    this.autoDone.clear();
    this.pendingCache = null;
    this.db.audit({ actor, method: 'settings.armory.autoDeploy', params: { was: prev.enabled, now: next.enabled }, ok: true });
    this.hub.emit('event', { type: 'settings', key: AUTO_DEPLOY_KEY });
    return this.autoDeployView();
  }

  startAutoDeploy(ms = this.autoDeployMs) {
    this.stopAutoDeploy();
    this.autoDeployMs = ms;
    this.autoTimer = setInterval(() => { void this.autoDeployTick().catch(e => this.log(`armory auto-deploy: ${e?.message || e}`)); }, ms);
    this.autoTimer.unref?.();
  }
  stopAutoDeploy() { if (this.autoTimer) clearInterval(this.autoTimer); this.autoTimer = null; }

  /**
   * The eligible changes of one node now and their signature: item ids, actions and the content hash of what the
   * armory delivers for each (desired state), so any further edit of those items changes it. null = the node is not
   * deployed automatically now (not enrolled, offline, unavailable, not previewed, an armory not readable).
   */
  private async autoCandidates(n: ReturnType<ArmoryService['nodes']>[number], mode: ViewMode): Promise<{ items: string[]; sig: string } | null> {
    if (!TOOL_IDS.some(t => n.tools[t]?.enrolled)) return null;
    if (n.status !== 'online' || !n.available) return null;
    const { desired, r, loadErrors } = await this.nodePreview(n.name, AUTO_DEPLOY_ACTOR, { mode });
    // an armory that could not be read would look like removed skills and roles: never deployed automatically
    if (loadErrors.length) return null;
    const ch = (r.changes || []).filter((c: any) => autoEligible(c) && !!n.tools[c.tool || 'claude']?.enrolled);
    const skillHash = (item: string) => {
      const it = itemTool(item);
      const list = desired.tools?.[it.tool]?.skills ?? (it.tool === 'claude' ? desired.skills : it.tool === 'codex' ? desired.codexSkills : undefined) ?? [];
      return list.find(x => x.name === it.name)?.hash ?? null;
    };
    const hashOf = (c: any): string | null => {
      if (c.item.startsWith('dir:')) return desired.dirs.find(d => `dir:${d.rel}` === c.item)?.hash ?? null;
      // 0.27.0: a library agent in a project checkout or a tool's agents folder: the content written there
      if (c.kind === 'library-project' && isAgentPlace(c.place)) return (desired.libraryProjects || []).flatMap(e => e.agents || []).find(x => x.section === c.place?.section && x.name === c.place?.name && x.dir === c.place?.dir)?.contentHash ?? null;
      if (c.kind === 'library-project') return (desired.libraryProjects || []).flatMap(e => e.skills).find(x => x.section === c.place?.section && x.name === c.place?.name)?.hash ?? null;
      const ag = parseAgentItem(c.item);
      if (ag) return (desired.tools?.[ag.tool]?.agents || []).find(x => x.name === ag.name)?.contentHash ?? null;
      return skillHash(c.item);
    };
    const rows = ch.map((c: any) => `${c.item}\0${c.action}\0${hashOf(c) ?? ''}`).sort();
    return { items: [...new Set<string>(ch.map((c: any) => c.item))].sort(), sig: rows.length ? sha256(rows.join('\n')) : '' };
  }

  /**
   * One tick of the automatic deploy: per node the eligible changes (skills, roles, library skills in projects;
   * create / update / delete, never a change made on the machine) and their signature. A node is deployed when its
   * signature is the one seen at the previous tick (nothing changed for one interval); a signature deployed
   * automatically before (ok or failed) waits until it changes. Never throws.
   */
  async autoDeployTick(): Promise<{ deployed: AutoDeployResult[] }> {
    const out: AutoDeployResult[] = [];
    if (this.autoRunning || !this.autoDeploySettings().enabled) return { deployed: out };
    this.autoRunning = true;
    try {
      for (const n of this.nodes()) {
        try {
          const c = await this.autoCandidates(n, 'view');
          if (!c || !c.items.length) { this.autoSeen.delete(n.name); if (c) this.autoDone.delete(n.name); continue; }
          const prev = this.autoSeen.get(n.name);
          this.autoSeen.set(n.name, c.sig);
          if (prev !== c.sig || this.autoDone.get(n.name) === c.sig) continue;
          const res = await this.autoDeployNode(n.name);
          if (res) out.push(res);
        } catch (e: any) {
          this.autoSeen.delete(n.name);
          this.log(`armory auto-deploy: ${n.name}: ${e?.message || e}`);
        }
      }
    } catch (e: any) {
      this.log(`armory auto-deploy: ${e?.message || e}`);
    } finally { this.autoRunning = false; }
    return { deployed: out };
  }

  /**
   * Deploys the eligible changes of one node, under the library lock (never between a library edit's read and write,
   * never during a Library deploy). The list is computed again from what is on disk now; when its signature is not the
   * stable one any more, the change is recorded and waits for the next tick.
   */
  private autoDeployNode(node: string): Promise<AutoDeployResult | null> {
    return this.serial(async () => {
      if (!this.autoDeploySettings().enabled) return null;
      const n = this.nodes().find(x => x.name === node);
      const c = n ? await this.autoCandidates(n, 'exact') : null;
      if (!c || !c.items.length) { this.autoSeen.delete(node); return null; }
      if (c.sig !== this.autoSeen.get(node)) { this.autoSeen.set(node, c.sig); return null; }
      this.autoDone.set(node, c.sig);
      const at = new Date().toISOString();
      let res: AutoDeployResult;
      try {
        const r = (await this.deploy({ nodes: [node], confirm: true, only: c.items }, AUTO_DEPLOY_ACTOR)).results[0];
        res = { at, node, items: c.items, ok: !!r?.ok, ...(r?.ok ? {} : { error: String(r?.error || 'the deploy failed') }) };
      } catch (e: any) {
        res = { at, node, items: c.items, ok: false, error: e?.message || String(e) };
      }
      this.autoLast.unshift(res);
      this.autoLast.splice(AUTO_DEPLOY_LAST);
      this.pendingCache = null;
      this.machineChanged(node);
      this.hub.emit('event', { type: 'armory', reason: 'auto-deploy', node });
      return res;
    });
  }

  enrolledAny(node: string) { return TOOL_IDS.some(t => !!this.db.enrollment(node, t)); }

  async enroll(node: string, body: any, actor: string) {
    const tool = toolParam(body?.tool);
    const t = toolMeta(tool);
    if (body?.confirm !== true) throw bad(`enrolling the ${t.label} target lets Longhall manage ${t.enrollNote} on this node - confirm: true is required`, 'NEEDS_CONFIRM', 409);
    this.ensureAvailable(node);
    await this.hub.call({ actor }, node, 'armory.enroll', { confirm: true, actor, ...(tool !== 'claude' ? { tool } : {}) });
    this.db.setEnrollment(node, actor, tool);
    this.history(actor, 'enroll', { node, summary: tool !== 'claude' ? `enrolled the ${t.label} target of ${node} in armory management` : `enrolled ${node} in armory management` });
    return { node, tool, enrolled: true };
  }

  async unenroll(node: string, actor: string, body: any = {}) {
    const tool = toolParam(body?.tool);
    this.ensureAvailable(node);
    const r = await this.hub.call({ actor }, node, 'armory.unenroll', { actor, ...(tool !== 'claude' ? { tool } : {}) });
    this.db.setEnrollment(node, null, tool);
    this.history(actor, 'unenroll', { node, summary: `unenrolled ${tool !== 'claude' ? `the ${toolMeta(tool).label} target of ` : ''}${node} (managed files left as they are)`, data: r });
    return { node, tool, enrolled: false };
  }

  async status(node: string, actor = 'system') {
    this.ensureAvailable(node);
    const s = await this.hub.call({ actor }, node, 'armory.status', {});
    return { ...s, serverEnrolled: !!this.db.enrollment(node), serverEnrolledTools: Object.fromEntries(TOOL_IDS.map(t => [t, !!this.db.enrollment(node, t)])) };
  }

  async drift(actor = 'system') {
    const out: any[] = [];
    for (const n of this.nodes()) {
      if (!TOOL_IDS.some(t => n.tools[t]?.enrolled)) { out.push({ node: n.name, enrolled: false, drift: [] }); continue; }
      if (!n.available) { out.push({ node: n.name, enrolled: true, error: n.reason, drift: [] }); continue; }
      try { const s = await this.status(n.name, actor); out.push({ node: n.name, enrolled: true, drift: s.drift.map((d: any) => ({ ...d, current: undefined, written: undefined, diff: isRulesKind(d.kind) && d.current !== undefined ? unifiedDiff(d.written || '', d.current || '', 'written by Longhall', 'on the node') : undefined })), managed: s.managed }); }
      catch (e: any) { out.push({ node: n.name, enrolled: true, error: e.message, drift: [] }); }
    }
    return { nodes: out };
  }

  /** "Overwrite with canon": deploy only this item, overwriting the change made on the node. */
  async overwrite(node: string, item: string, body: any, actor: string) {
    if (body?.confirm !== true) throw bad('confirm: true is required', 'NEEDS_CONFIRM', 409);
    const r = await this.deploy({ nodes: [node], only: [item], overwriteDrift: true, confirm: true }, actor);
    this.history(actor, 'drift.overwrite', { node, summary: `overwrote ${item} on ${node} with the armory` });
    return r.results[0];
  }

  /** "Accept into canon": pull the node's change back into the armory (the right layer, skill or fragment). */
  async accept(node: string, item: string, actor: string) {
    if (!this.enrolledAny(node)) throw bad(`${node} is not enrolled`, 'STATE', 409);
    const st = await this.status(node, actor);
    const d = st.drift.find((x: any) => x.item === item);
    if (!d) throw bad(`no drift for ${item} on ${node}`, 'NO_DRIFT', 409);
    const written: string[] = [];
    const byArmory = new Map<string, string[]>();
    const note = (armory: string, path: string) => { written.push(`${armory}:${path}`); byArmory.set(armory, [...(byArmory.get(armory) || []), path]); };
    const it = itemTool(item);
    // 0.24.0: a library skill in a project checkout changed there: no automatic way back into the library
    if (d.kind === 'library-project') return { ok: false, manual: true, reason: 'a library skill in a project checkout is not accepted from there automatically: copy the change into the skill in the library by hand (Armory > Library), or overwrite the checkout with the library' };
    if (isRulesKind(d.kind)) {
      if (d.state === 'deleted' || d.current === null) return { ok: false, manual: true, reason: 'the file was deleted on the node - nothing to accept; overwrite with canon to restore it' };
      const mb = mapBack(d.written, d.layers, d.current);
      if (!mb.ok) return { ok: false, manual: true, reason: mb.reason, written: d.written, current: d.current, diff: unifiedDiff(d.written, d.current, 'written by Longhall', `on ${node}`) };
      // the layer must still be what Longhall rendered at the deploy - otherwise a write would drop armory changes
      for (const l of mb.layers.filter(x => x.changed)) {
        const rng = (d.layers || []).find((r: any) => r.armory === l.armory && r.path === l.path);
        const a = await this.load(l.armory, actor, true);
        const now = a.layers[l.path] ?? '';
        const same = rng?.source !== undefined ? normLayer(now) === normLayer(rng.source) : renderLayer(now, it.tool).text === (d.written as string).split('\n').slice(rng.start, rng.end).join('\n');
        if (!same) return { ok: false, manual: true, reason: `${l.armory}:${l.path} changed in the armory since the last deploy - merge the node's change by hand`, written: d.written, current: d.current, diff: unifiedDiff(d.written, d.current, 'written by Longhall', `on ${node}`) };
      }
      for (const l of mb.layers.filter(x => x.changed)) {
        const ref = this.ref(l.armory);
        await this.store(ref, actor).write(l.path, l.content);
        note(l.armory, l.path);
      }
    } else if (parseAgentItem(item)) {
      // 0.27.0: a library agent changed in a tool's agents folder: Claude Code's file is AGENT.md itself; the Codex and
      // Antigravity files are renderings with no way back
      const ag = parseAgentItem(item)!;
      if (ag.tool !== 'claude') return { ok: false, manual: true, reason: `${toolMeta(ag.tool).label} reads a file Longhall renders from agents/${ag.name}/${AGENT_FILE}: a change there is not taken back into the library automatically - copy it into ${AGENT_FILE} by hand (Armory > Library), or overwrite it with the library` };
      const armory = d.detail?.armory || st.tools?.[ag.tool]?.agents?.[ag.name]?.armory;
      const ref = this.ref(armory);
      if (d.state === 'deleted') {
        await this.refuseBoundRemoval(ref.name, `agents/${ag.name}`);
        await this.store(ref, actor).remove(`agents/${ag.name}`);
        note(ref.name, `agents/${ag.name}`);
      } else {
        let current: string | null = typeof d.current === 'string' ? d.current : null;
        if (current === null) {
          const nf = await this.hub.call({ actor }, node, 'armory.nodeFiles', { kind: 'agent', tool: ag.tool, name: ag.name });
          current = typeof nf?.content === 'string' ? nf.content : (nf?.files || []).map((f: TreeFile) => text(f)).find((x: string | null) => typeof x === 'string') ?? null;
        }
        if (current === null) return { ok: false, manual: true, reason: `the agent file on ${node} could not be read - overwrite it with the library, or copy the change by hand` };
        const a = await this.load(ref.name, actor, true);
        const errs = agentErrors(ag.name, [{ path: AGENT_FILE, content: current }], a.agents?.[ag.name]?.meta);
        if (errs.length) return { ok: false, manual: true, reason: `the agent file on ${node} cannot be delivered as it is (${errs.join('; ')}) - fix it there or overwrite it with the library` };
        await this.store(ref, actor).write(`agents/${ag.name}/${AGENT_FILE}`, current, 'utf8');
        note(ref.name, `agents/${ag.name}/${AGENT_FILE}`);
      }
    } else if (it.kind === 'skill') {
      const name = it.name!;
      const armory = d.detail?.armory || st.tools?.[it.tool]?.skills?.[name]?.armory || (it.tool === 'claude' ? st.managed?.skills?.[name]?.armory : undefined);
      const ref = this.ref(armory);
      const store = this.store(ref, actor);
      const a = await this.load(ref.name, actor, true);
      if (d.state === 'deleted') {
        await this.refuseBoundRemoval(ref.name, `skills/${name}`);
        await store.remove(`skills/${name}`);
        note(ref.name, `skills/${name}`);
      } else {
        const nf = await this.hub.call({ actor }, node, 'armory.nodeFiles', skillFilesParams(it.tool, name));
        const want = new Set(nf.files.map((f: TreeFile) => f.path));
        for (const f of a.skills[name]?.files || []) if (!want.has(f.path)) await store.remove(`skills/${name}/${f.path}`);
        for (const f of nf.files as TreeFile[]) await store.write(`skills/${name}/${f.path}`, f.content, f.encoding, f.mode);
        note(ref.name, `skills/${name}`);
      }
    } else if (it.kind === 'mcp') {
      const name = it.name!;
      const armory = d.detail?.armory || st.tools?.[it.tool]?.mcp?.[name]?.armory;
      const ref = this.ref(armory);
      if (d.state === 'deleted') return { ok: false, manual: true, reason: `the server was removed from ${toolMeta(it.tool).mcpConfig} on ${node} - remove it from the canon (mcp/${name}.json or nodes/${node}.json) yourself, or overwrite with canon to restore it` };
      const written2 = await this.writeMcpCanon(ref, node, it.tool, name, actor, { replace: true, addToNode: false });
      for (const pth of written2.paths) note(ref.name, pth);
    } else if (d.kind === 'settings' || d.kind === 'project') {
      const nf = await this.hub.call({ actor }, node, 'armory.nodeFiles', { kind: 'settingsDrift' });
      const entry = (nf.drift || []).find((x: any) => x.item === item);
      const manual: string[] = [];
      const edits = new Map<string, any>();
      for (const dr of entry?.items || []) {
        const m = /^([^:]+):(settings\/[^/]+\.json)$/.exec(dr.from || '');
        if (!m) { manual.push(`${dr.path} (from ${dr.from}) is generated by Longhall - overwrite it with canon`); continue; }
        const key = `${m[1]}\0${m[2]}`;
        if (!edits.has(key)) {
          const ref = this.ref(m[1]);
          const f = await this.store(ref, actor).read(m[2]);
          edits.set(key, JSON.parse(text(f) || '{}'));
        }
        const data = edits.get(key);
        if (dr.id.startsWith('key:')) {
          const path = dr.id.slice(4).split('.');
          let o = data;
          for (const k of path.slice(0, -1)) o = (o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {});
          if (dr.kind === 'removed') delete o[path[path.length - 1]]; else o[path[path.length - 1]] = dr.actual;
        } else {
          const rest = dr.id.slice(5);
          const i = rest.indexOf(':');
          const path = rest.slice(0, i).split('.');
          let o = data;
          for (const k of path.slice(0, -1)) o = o?.[k];
          const arr = o?.[path[path.length - 1]];
          if (Array.isArray(arr)) { const j = arr.findIndex((x: any) => deepEqual(x, dr.expected)); if (j >= 0) arr.splice(j, 1); }
        }
      }
      for (const [key, data] of edits) {
        const [armory, path] = key.split('\0');
        const ref = this.ref(armory);
        const store = this.store(ref, actor);
        const old = text(await store.read(path));
        await store.write(path, serializeJson(data, old));
        note(armory, path);
      }
      if (manual.length && !edits.size) return { ok: false, manual: true, reason: manual.join('; ') };
    } else {
      throw bad(`accept is not supported for ${item}`);
    }
    for (const [armory, paths] of byArmory) { this.touch(armory); await this.autoCommit(this.ref(armory), paths, `Accept ${item} from ${node} into canon`, actor); }
    // re-sync the node's ownership record with the armory (writes nothing when the armory now matches the node)
    const sync = await this.deploy({ nodes: [node], only: [item], overwriteDrift: true, confirm: true }, actor);
    this.history(actor, 'drift.accept', { node, summary: `accepted ${item} from ${node} into ${written.join(', ')}`, data: { written } });
    return { ok: true, written, sync: sync.results[0] };
  }

  // ---------- armory files (layers, fragments, mappings) ----------

  async readFile(name: string, path: string, actor: string) {
    if (!writablePath(path) && path !== 'README.md') throw bad(`path ${path} is not an armory content path`);
    const f = await this.store(this.ref(name), actor).read(path);
    if (!f) throw new HttpError(404, 'NOT_FOUND', `no file ${path} in ${name}`);
    return f;
  }

  /** Content checks of one armory file (writes and proposals): path, JSON, settings fragments, canon MCP, metadata. */
  private async validateFile(name: string, path: string, content: unknown, encoding: 'utf8' | 'base64' = 'utf8', overlay?: ProposalFile[]) {
    if (typeof content !== 'string') throw bad('content: string');
    if (!writablePath(path)) throw bad(`path ${path} is not a writable armory path (rules/, skills/, agents/, settings/, policies/, nodes/, roles/, mcp/, routines/*.md, armory.json, members.json, bindings.json)`);
    if (path.endsWith('.json') && encoding === 'utf8') { try { JSON.parse(content); } catch (e: any) { throw bad(`${path}: invalid JSON (${e.message})`, 'BAD_JSON'); } }
    if (path === BINDINGS_FILE) { if (encoding !== 'utf8') throw bad(`${path}: a text file`); await this.validateBindings(name, content, overlay); }
    // 0.25.x: with bindings.json as the source, the skills and roles lists of a personal armory's nodes files are the
    // generated rollback mirror - a change there would be ignored and overwritten, so it is refused
    if (/^nodes\/[^/]+\.json$/.test(path) && encoding === 'utf8') await this.refuseNodeLists(name, path, content);
    if (path.startsWith('settings/') && path.endsWith('.json')) {
      const { fragmentItems } = await import('../../../agent/src/armory/settings.mjs');
      const r = fragmentItems(JSON.parse(content), `${name}:${path}`);
      if (r.errors.length) throw bad(r.errors.join('; '), 'BAD_FRAGMENT');
    }
    // canon MCP servers: one server object, never a literal credential; metadata: known tools only
    const mm = /^mcp\/([^/]+?)(\.longhall)?\.json$/.exec(path);
    if (mm && !mm[2]) { const errs = validateCanon(mm[1], JSON.parse(content)); if (errs.length) throw bad(errs.join('; '), 'BAD_MCP'); }
    // 0.27.0: an agent folder holds only AGENT.md and longhall.json
    const am = /^agents\/([^/]+)\/(.+)$/.exec(path);
    if (am && am[2] !== AGENT_FILE && am[2] !== AGENT_META_FILE) throw bad(`${path}: an agent holds only ${AGENT_FILE} and ${AGENT_META_FILE}`, 'BAD_AGENT');
    if ((mm && mm[2]) || /^(skills|agents)\/[^/]+\/longhall\.json$/.test(path)) { const errs = metaErrors(JSON.parse(content)); if (errs.length) throw bad(`${path}: ${errs.join('; ')}`, 'BAD_META'); }
    // 0.16.29: roles of a personal armory - only ROLE.md, longhall.json and skills/; settings never above the dispatcher
    const rm = /^roles\/([^/]+)\/(.+)$/.exec(path);
    if (rm && (await this.load(name).then(x => x.kind, () => 'personal')) === 'personal') {
      const { roleFileErrors, roleSettingsErrors } = await import('../../../agent/src/roles.mjs');
      const fe = roleFileErrors(rm[2]);
      if (fe) throw bad(`roles/${rm[1]}/${fe}`, 'BAD_ROLE');
      if (rm[2] === 'longhall.json') { const errs = roleSettingsErrors(JSON.parse(content)); if (errs.length) throw bad(`${path}: ${errs.join('; ')}`, 'BAD_ROLE'); }
    }
  }

  async writeFile(name: string, path: string, content: unknown, actor: string, opts: { encoding?: 'utf8' | 'base64'; summary?: string } = {}) {
    // 0.23.0: bindings.json is checked against every armory and the machines, and rewrites the rollback mirror
    if (path === BINDINGS_FILE && typeof content === 'string' && (opts.encoding || 'utf8') === 'utf8') {
      try { JSON.parse(content); } catch (e: any) { throw bad(`${path}: invalid JSON (${e.message})`, 'BAD_JSON'); }
      return this.writeBindings(name, content, actor, opts.summary);
    }
    await this.validateFile(name, path, content, opts.encoding || 'utf8');
    if (typeof content !== 'string') throw bad('content: string');
    const ref = this.ref(name);
    await this.store(ref, actor).write(path, content, opts.encoding || 'utf8');
    this.touch(name);
    const commit = await this.autoCommit(ref, [path], opts.summary || `Edit ${path}`, actor);
    this.history(actor, 'edit', { armory: name, summary: opts.summary || `edited ${path} (${Buffer.byteLength(content)} bytes)`, data: { path, commit } });
    return { ok: true, path, commit };
  }

  // ---------- proposals (0.16.0) ----------
  // A session proposes a change of armory files (service token scope "propose"); nothing is written until the user
  // accepts it in the panel. Each file remembers the hash of what was there when proposed (baseHash, null = no file):
  // a file changed since then is a conflict - the panel shows it and accepting needs force.

  /** set by the server: a notice for every new proposal */
  notify: (n: { kind: 'proposal'; key: string; title: string; body?: string; url?: string }) => void = () => {};

  async propose(body: any, actor: string) {
    const armory = String(body?.armory || '').trim();
    const ref = this.ref(armory);
    const title = String(body?.title || '').trim();
    if (!title || title.length > 200) throw bad('title: 1-200 characters - what the change does');
    const reason = body?.reason == null ? null : String(body.reason).trim().slice(0, 4000) || null;
    const source = body?.source == null ? null : String(body.source).trim().slice(0, 200) || null;
    const raw = Array.isArray(body?.files) ? body.files : [];
    if (!raw.length || raw.length > 50) throw bad('files: 1-50 entries {path, content} or {path, remove: true}');
    const seen = new Set<string>();
    const store = this.store(ref, actor);
    const files: any[] = [];
    let total = 0;
    // 0.23.1: the proposal's own file changes, for checking a proposed bindings.json against the armory they produce
    const overlay: ProposalFile[] = raw.map((f: any) => ({ path: String(f?.path || '').replace(/^\/+/, ''), content: f?.remove === true ? null : typeof f?.content === 'string' ? f.content : null, encoding: f?.encoding === 'base64' ? 'base64' : 'utf8' }));
    for (const f of raw) {
      const path = String(f?.path || '').replace(/^\/+/, '');
      if (seen.has(path)) throw bad(`files: ${path} twice`);
      seen.add(path);
      const encoding = f?.encoding === 'base64' ? 'base64' : 'utf8';
      const remove = f?.remove === true;
      if (remove) { if (!writablePath(path)) throw bad(`path ${path} is not a writable armory path`); }
      else await this.validateFile(armory, path, f?.content, encoding, overlay);
      total += remove ? 0 : Buffer.byteLength(String(f.content));
      if (total > 2 << 20) throw bad('files: at most 2 MB in one proposal');
      const cur = await store.read(path);
      if (remove && !cur) throw bad(`${path}: no such file to remove`);
      if (!remove && cur && cur.content === f.content && cur.encoding === encoding) continue;
      files.push({ path, content: remove ? null : String(f.content), encoding, baseHash: cur ? sha256(cur.content) : null });
    }
    if (!files.length) throw bad('nothing to propose: every file is already exactly like that in the armory', 'NO_CHANGE');
    // 0.27.2: "replaces #62" as data - only the proposer's own open proposals of the same armory, checked before writing
    const supersedes: number[] = Array.isArray(body?.supersedes) ? [...new Set<number>(body.supersedes.map(Number))] : [];
    for (const old of supersedes) {
      const o = Number.isInteger(old) ? this.db.proposal(old) : null;
      if (!o) throw bad(`supersedes: no proposal #${old}`);
      if (o.armory !== armory) throw bad(`supersedes: #${old} is a proposal of the armory ${o.armory}, not ${armory}`);
      if (o.actor !== actor) throw bad(`supersedes: #${old} was proposed by someone else - only your own proposals can be replaced`);
      if (o.status !== 'open') throw bad(`supersedes: #${old} is ${o.status} already`, 'STATE');
    }
    const id = this.db.addProposal({ actor, source, armory, title, reason, files });
    this.history(actor, 'proposal.open', { armory, summary: `proposal #${id}: ${title} (${files.length} file${files.length === 1 ? '' : 's'}${source ? `, from ${source}` : ''})${supersedes.length ? ` - replaces ${supersedes.map(x => `#${x}`).join(', ')}` : ''}`, data: { id, paths: files.map(f => f.path), supersedes: supersedes.length ? supersedes : undefined } });
    for (const old of supersedes) if (this.db.decideProposal(old, 'superseded', actor, `replaced by #${id}`, { by: id })) this.hub.emit('event', { type: 'proposal', id: old, status: 'superseded' });
    this.hub.emit('event', { type: 'proposal', id, status: 'open' });
    this.notify({ kind: 'proposal', key: `proposal:${id}`, title: `Armory proposal #${id}: ${title}`, body: `${source || actor} proposes a change of ${files.map(f => f.path).join(', ')} in ${armory}`, url: `#/armory/proposals/${id}` });
    return { ok: true, id, status: 'open', superseded: supersedes, files: files.map(f => ({ path: f.path, action: f.content === null ? 'remove' : f.baseHash ? 'change' : 'add' })) };
  }

  /**
   * 0.27.2 (owner, 8.12.2026: Approve all accepted #63, then the hand-forced older #62 undid it): other proposals of
   * the same armory that touch the files of `p`. `newer` - later proposals still open or accepted (a newer proposal of
   * the same file usually replaces this one); `changedBy(path, curHash)` - the accepted proposal whose content is in
   * the armory now, accepted after `p` was made: accepting `p` would undo it.
   */
  private proposalRelations(p: any) {
    const paths = new Set<string>(p.files.map((f: any) => f.path));
    const others = this.db.proposals({ limit: 500 }).filter(o => o.id !== p.id && o.armory === p.armory && o.files.some((f: any) => paths.has(f.path)));
    const brief = (o: any) => ({ id: o.id, title: o.title, status: o.status, at: o.at, decidedAt: o.decidedAt, paths: o.files.map((f: any) => f.path).filter((x: string) => paths.has(x)) });
    const newer = others.filter(o => o.id > p.id && (o.status === 'open' || o.status === 'accepted')).map(brief);
    const changedBy = (path: string, curHash: string | null) => {
      const o = others.find(o => o.status === 'accepted' && o.decidedAt && o.decidedAt > p.at
        && o.files.some((f: any) => f.path === path && (f.content === null ? curHash === null : sha256(f.content) === curHash)));
      return o ? brief(o) : null;
    };
    return { newer, changedBy };
  }

  proposals(filter: { status?: string; limit?: number } = {}) {
    return this.db.proposals(filter).map(p => ({ ...p, files: p.files.map((f: any) => ({ path: f.path, action: f.content === null ? 'remove' : f.baseHash ? 'change' : 'add', size: f.content === null ? 0 : Buffer.byteLength(f.content) })) }));
  }

  /** One proposal with a diff per file against the armory as it is now, and conflicts (changed since proposed). */
  async proposalDetail(id: number, actor: string) {
    const p = this.db.proposal(id);
    if (!p) throw new HttpError(404, 'NOT_FOUND', `no proposal #${id}`);
    let store: ArmoryStore | null = null;
    try { store = this.store(this.ref(p.armory), actor); } catch { store = null; }
    const files = [];
    const rel = this.proposalRelations(p);
    for (const f of p.files) {
      const cur = store ? await store.read(f.path).catch(() => null) : null;
      const curHash = cur ? sha256(cur.content) : null;
      const text = (x: TreeFile | null) => (x && x.encoding === 'utf8' ? x.content : x ? `(binary, ${x.size} bytes)` : '');
      const next = f.content === null ? '' : f.encoding === 'utf8' ? f.content : `(binary, ${Buffer.byteLength(f.content, 'base64')} bytes)`;
      const conflict = p.status === 'open' && !!store && curHash !== f.baseHash;
      files.push({ path: f.path, action: f.content === null ? 'remove' : f.baseHash ? 'change' : 'add', conflict, changedBy: conflict ? rel.changedBy(f.path, curHash) : null, diff: unifiedDiff(text(cur), next, `${p.armory}:${f.path} (now)`, `proposal #${id}`), content: f.encoding === 'utf8' ? f.content : null });
    }
    return { ...p, files, newer: p.status === 'open' ? rel.newer : [], available: !!store };
  }

  async acceptProposal(id: number, body: any, actor: string) {
    const p = this.db.proposal(id);
    if (!p) throw new HttpError(404, 'NOT_FOUND', `no proposal #${id}`);
    if (p.status !== 'open') throw new HttpError(409, 'STATE', `proposal #${id} is ${p.status}`);
    const ref = this.ref(p.armory);
    const store = this.store(ref, actor);
    const conflicts: string[] = [];
    const rel = this.proposalRelations(p);
    const undoes: { path: string; id: number; title: string; decidedAt: string }[] = [];
    for (const f of p.files) {
      const cur = await store.read(f.path);
      const curHash = cur ? sha256(cur.content) : null;
      if (curHash === f.baseHash) continue;
      conflicts.push(f.path);
      const by = rel.changedBy(f.path, curHash);
      if (by) undoes.push({ path: f.path, id: by.id, title: by.title, decidedAt: by.decidedAt });
    }
    if (conflicts.length && body?.force !== true) {
      // 0.27.2: say which accepted proposal would be undone - an older proposal of the same file is usually replaced by it
      const ids = [...new Set(undoes.map(u => u.id))];
      throw new HttpError(409, 'CONFLICT', ids.length
        ? `${undoes.map(u => u.path).join(', ')} ${undoes.length === 1 ? 'was' : 'were'} changed by proposal ${ids.map(x => `#${x}`).join(', ')}, accepted after #${id} was made - accepting #${id} would undo it; if ${ids.map(x => `#${x}`).join(', ')} replaces it, close #${id} as replaced`
        : `changed in the armory since the proposal: ${conflicts.join(', ')} - review the diff and accept with force to overwrite`, { conflicts, changedBy: undoes });
    }
    for (const f of p.files) if (f.content !== null) await this.validateFile(p.armory, f.path, f.content, f.encoding, p.files);
    // 0.23.0: removals are refused like a direct removal (bindings, role references), seen with the rest of the proposal applied
    if (p.files.some((f: any) => f.content === null)) {
      const pending = proposalPending(p.armory, p.files);
      for (const f of p.files) if (f.content === null) await this.refuseBoundRemoval(p.armory, f.path, pending);
    }
    for (const f of p.files) { if (f.content === null) await store.remove(f.path); else await store.write(f.path, f.content, f.encoding); }
    this.touch(p.armory);
    const paths = p.files.map((f: any) => f.path);
    // 0.23.0: a proposed bindings.json rewrites the rollback mirror too (committed with the proposal)
    if (p.files.some((f: any) => f.path === BINDINGS_FILE && f.content !== null)) for (const x of (await this.applyMirror(p.armory, actor)).paths) if (!paths.includes(x)) paths.push(x);
    const commit = await this.autoCommit(ref, paths, `Proposal #${id}: ${p.title}`, actor);
    const note = body?.note == null ? null : String(body.note).trim().slice(0, 2000) || null;
    const undid = [...new Set(undoes.map(u => u.id))];
    if (!this.db.decideProposal(id, 'accepted', actor, note, { paths, commit, forced: conflicts.length ? conflicts : undefined, undid: undid.length ? undid : undefined })) throw new HttpError(409, 'STATE', `proposal #${id} was decided meanwhile`);
    this.history(actor, 'proposal.accept', { armory: p.armory, summary: `accepted proposal #${id}: ${p.title} (${paths.join(', ')})${conflicts.length ? ` - overwrote changes in ${conflicts.join(', ')}` : ''}${undid.length ? ` (undid proposal ${undid.map(x => `#${x}`).join(', ')})` : ''}`, data: { id, paths, commit, undid: undid.length ? undid : undefined } });
    this.hub.emit('event', { type: 'proposal', id, status: 'accepted' });
    return { ok: true, id, status: 'accepted', paths, commit, overwritten: conflicts };
  }

  /** 0.27.2: close an open proposal as replaced by a newer proposal of the same armory and files (nothing written). */
  async supersedeProposal(id: number, body: any, actor: string) {
    const p = this.db.proposal(id);
    if (!p) throw new HttpError(404, 'NOT_FOUND', `no proposal #${id}`);
    if (p.status !== 'open') throw new HttpError(409, 'STATE', `proposal #${id} is ${p.status}`);
    const byId = Number(body?.by);
    const by = Number.isInteger(byId) ? this.db.proposal(byId) : null;
    if (!by || by.id === id) throw bad('by: the id of the newer proposal that replaces this one');
    if (by.armory !== p.armory) throw bad(`by: #${by.id} is a proposal of the armory ${by.armory}, not ${p.armory}`);
    if (by.id < id) throw bad(`by: #${by.id} is older than #${id}`);
    if (by.status !== 'open' && by.status !== 'accepted') throw bad(`by: #${by.id} is ${by.status}`, 'STATE');
    const theirs = new Set<string>(by.files.map((f: any) => f.path));
    const missing = p.files.map((f: any) => f.path).filter((x: string) => !theirs.has(x));
    if (missing.length) throw bad(`by: #${by.id} does not change ${missing.join(', ')} - it does not replace all of #${id}`, 'PARTIAL');
    const note = `replaced by #${by.id}${body?.note ? ` - ${String(body.note).trim().slice(0, 1900)}` : ''}`;
    if (!this.db.decideProposal(id, 'superseded', actor, note, { by: by.id })) throw new HttpError(409, 'STATE', `proposal #${id} was decided meanwhile`);
    this.history(actor, 'proposal.supersede', { armory: p.armory, summary: `closed proposal #${id}: ${p.title} - replaced by #${by.id}`, data: { id, by: by.id } });
    this.hub.emit('event', { type: 'proposal', id, status: 'superseded' });
    return { ok: true, id, status: 'superseded', by: by.id };
  }

  async rejectProposal(id: number, body: any, actor: string) {
    const p = this.db.proposal(id);
    if (!p) throw new HttpError(404, 'NOT_FOUND', `no proposal #${id}`);
    const note = body?.note == null ? null : String(body.note).trim().slice(0, 2000) || null;
    if (!this.db.decideProposal(id, 'rejected', actor, note)) throw new HttpError(409, 'STATE', `proposal #${id} is ${p.status}`);
    this.history(actor, 'proposal.reject', { armory: p.armory, summary: `rejected proposal #${id}: ${p.title}${note ? ` - ${note}` : ''}`, data: { id } });
    this.hub.emit('event', { type: 'proposal', id, status: 'rejected' });
    return { ok: true, id, status: 'rejected' };
  }

  async removeFile(name: string, path: string, actor: string) {
    if (!writablePath(path)) throw bad(`path ${path} is not a writable armory path`);
    await this.refuseBoundRemoval(name, path);
    const ref = this.ref(name);
    const removed = await this.store(ref, actor).remove(path);
    this.touch(name);
    const commit = removed ? await this.autoCommit(ref, [path], `Remove ${path}`, actor) : null;
    this.history(actor, 'remove', { armory: name, summary: `removed ${path}${removed ? '' : ' (was not there)'}`, data: { path, commit } });
    return { ok: true, removed, commit };
  }

  /** Hidden git layer: commit the changed armory paths when the armory has auto-commit on (off by default). */
  async autoCommit(ref: ArmoryRef, paths: string[], message: string, actor: string) {
    if (!ref.autoCommit) return null;
    try { return await this.store(ref, actor).git('commit', { paths, message: `${message}\n\nBy ${actor} through Longhall.` }); }
    catch (e: any) { this.log(`armory ${ref.name}: auto-commit failed: ${e.message}`); return { committed: false, error: e.message }; }
  }

  // ---------- skills ----------

  async adoptSkill(body: any, actor: string) {
    const node = String(body?.node || ''), skill = String(body?.skill || ''), armory = String(body?.armory || '');
    if (!validName(skill)) throw bad('skill: a skill directory name');
    this.ensureAvailable(node);
    const tool = toolParam(body?.tool);
    this.ref(armory);
    const a = await this.load(armory, actor, true);
    if (a.skills[skill] && body?.replace !== true) throw bad(`armory ${armory} already has a skill ${skill} (replace: true overwrites it)`, 'EXISTS', 409);
    const nf = await this.hub.call({ actor }, node, 'armory.nodeFiles', skillFilesParams(tool, skill));
    const r = await this.addSkill(armory, skill, nf.files, { replace: body?.replace === true, nodes: [node], bind: { machine: node, tools: [tool] }, message: `Adopt skill ${skill} from ${node}`, action: 'skill.adopt', summary: `adopted skill ${skill} from ${node} into ${armory} (${nf.files.length} files)`, node }, actor);
    return { ok: true, files: nf.files.length, paths: r.paths, commit: r.commit, binding: r.binding, notes: r.notes };
  }

  /**
   * Writes a skill's files into an armory (skills/<name>/...) and auto-commits: adopting a node's skill, or (0.18.2)
   * moving a project skill into a library. `nodes` = machines whose explicit skill list (nodes/<node>.json `skills`)
   * gets the skill, so it is delivered there; a node mapped with "*" gets it anyway. Deploying stays the user's step.
   */
  async addSkill(armory: string, skill: string, files: TreeFile[], o: { replace?: boolean; nodes?: string[]; bind?: { machine: string; tools: string[] }; message: string; action: string; summary: string; node?: string | null }, actor: string) {
    if (!validName(skill)) throw bad('skill: a skill directory name');
    if (!Array.isArray(files) || !files.some(f => f.path === 'SKILL.md')) throw bad('a skill needs SKILL.md');
    const ref = this.ref(armory);
    const a = await this.load(armory, actor, true);
    if (a.skills[skill] && o.replace !== true) throw bad(`armory ${armory} already has a skill ${skill} (replace: true overwrites it)`, 'EXISTS', 409);
    // 0.25.x: with bindings.json as the source the node lists are not read (they are the rollback mirror): a binding
    // delivers the skill instead (o.bind: target all, that machine, the tool it came from; personal armories only)
    let viaBindings = false;
    if (o.nodes?.length || o.bind) { try { const all = await this.loadAll(actor); viaBindings = this.bindingsState(all.armories, all.errors).source === 'bindings'; } catch {} }
    const store = this.store(ref, actor);
    if (a.skills[skill]) for (const f of a.skills[skill].files) if (!files.some((x: TreeFile) => x.path === f.path)) await store.remove(`skills/${skill}/${f.path}`);
    for (const f of files) await store.write(`skills/${skill}/${f.path}`, f.content, f.encoding, f.mode);
    const paths = [`skills/${skill}`];
    // keep the node mapping consistent: an explicit skill list gets the skill (one list for every tool since 0.12.0 -
    // the skill then reaches every enrolled tool unless skills/<name>/longhall.json says otherwise)
    for (const node of viaBindings ? [] : o.nodes || []) {
      const map: NodeMapping | undefined = a.nodes[node];
      if (map && Array.isArray(map.skills) && !map.skills.includes(skill)) {
        await store.write(`nodes/${node}.json`, JSON.stringify({ ...map, skills: [...map.skills, skill] }, null, 2) + '\n');
        paths.push(`nodes/${node}.json`);
      }
    }
    this.touch(armory);
    const commit = await this.autoCommit(ref, paths, o.message, actor);
    this.history(actor, o.action, { node: o.node ?? null, armory, summary: o.summary, data: { paths, commit } });
    let binding: any = null;
    const notes: string[] = [];
    if (viaBindings && o.bind) {
      if (a.kind !== 'personal') notes.push(`${armory} is a team armory: the skill reaches machines through the team mapping, or a binding added in Armory > Library`);
      else {
        const meta = (await this.load(armory, actor, true)).skills[skill]?.meta;
        const tools = o.bind.tools.filter(t => appliesTo(meta, t));
        if (!tools.length) notes.push(`skills/${skill}/longhall.json excludes ${o.bind.tools.join(', ')}: no binding was added`);
        else {
          try {
            const w = await this.bindingsOps([{ op: 'set', item: { section: armory, kind: 'skill', name: skill }, target: { type: 'all' }, machine: o.bind.machine, on: true, tools }], actor, `${o.message}: binding`);
            binding = { ...w.results[0], hash: w.hash, commit: w.commit };
          } catch (e: any) { notes.push(`the skill was added, but no binding was written (${e.message}) - tick ${o.bind.machine} under All projects in Armory > Library to deliver it`); }
        }
      }
    }
    return { ok: true, armory, kind: a.kind ?? null, paths, commit, binding, notes };
  }

  /** 0.17.0: read-only view of a skill the node's inventory lists (project, plugin, tool dir): SKILL.md and file names. */
  async nodeSkill(node: string, path: string, actor: string) {
    if (!path) throw bad('path: the skill directory from the inventory');
    this.ensureAvailable(node);
    return this.hub.call({ actor }, node, 'armory.nodeFiles', { kind: 'skillAt', path });
  }

  /** 0.17.0: removes an unmanaged skill of one tool from a node (moved into the node's armory backups). */
  async removeNodeSkill(body: any, actor: string) {
    const node = String(body?.node || ''), skill = String(body?.skill || '');
    if (!validName(skill)) throw bad('skill: a skill directory name');
    if (body?.confirm !== true) throw bad('confirm: true - removes the skill from the node (a backup stays on the node)');
    this.ensureAvailable(node);
    const tool = toolParam(body?.tool);
    const r = await this.hub.call({ actor }, node, 'armory.skill.remove', { tool, name: skill, actor });
    this.history(actor, 'skill.remove', { node, summary: `removed unmanaged ${tool} skill ${skill} from ${node} (backup ${r.backup})`, data: r });
    return r;
  }

  // ---------- MCP servers (0.12.0) ----------

  /**
   * Canon MCP servers and their state on every node and tool: which canon servers each node selects, what a deploy
   * would do per tool (from the node's preview, redacted), the servers each tool has that the canon does not
   * ("adopt?"), with per-tool `sameAs`, and the read-only project-scoped configs.
   */
  async mcpOverview(actor = 'system', refresh = false) {
    const { armories, errors } = await this.loadAll(actor);
    const canon = armories.filter(a => a.kind === 'personal').flatMap(a => Object.entries(a.mcp).map(([name, c]) => ({
      armory: a.name, name, server: c.server, meta: c.meta, errors: c.errors,
      nodes: [...this.hub.machines.keys()].filter(n => { const m = a.nodes[n] ?? (Array.isArray(a.manifest?.nodes) && a.manifest.nodes.includes(n) ? {} : null); return !!m && (m.mcp === '*' || (Array.isArray(m.mcp) && m.mcp.includes(name))); }),
    })));
    const canonNames = new Set(canon.map(c => c.name));
    const nodes: any[] = [];
    for (const n of this.nodes()) {
      if (!n.available || !n.canon) { nodes.push({ node: n.name, available: false, reason: n.available ? `agent ${n.agentVersion || ''} is older than 0.12.0 - upgrade it to manage MCP servers` : n.reason, tools: {} }); continue; }
      try {
        const inv = await this.inventory(n.name, refresh, actor);
        const { desired } = await this.desired(n.name, actor);
        const pv = await this.hub.call({ actor }, n.name, 'armory.preview', { desired, only: ['mcp:*'] });
        const tools: Record<string, any> = {};
        const adoptable = new Map<string, { name: string; tools: string[]; sameAs: Record<string, any> }>();
        for (const t of TOOL_META) {
          const ti = inv.tools?.[t.id];
          const servers = (ti?.mcp?.servers || []).map((x: any) => ({ ...x, inCanon: canonNames.has(x.name) }));
          for (const x of servers) if (!x.inCanon) { const e = adoptable.get(x.name) || { name: x.name, tools: [] as string[], sameAs: {} as Record<string, any> }; e.tools.push(t.id); e.sameAs[t.id] = x.sameAs || {}; adoptable.set(x.name, e); }
          tools[t.id] = { enrolled: !!n.tools[t.id]?.enrolled, detected: ti?.detected || null, config: ti?.mcp ? { path: ti.mcp.path, exists: ti.mcp.exists, ok: ti.mcp.ok, error: ti.mcp.error } : null, servers, changes: (pv.changes || []).filter((c: any) => c.kind === 'mcp' && c.tool === t.id), projectMcp: ti?.projectMcp || [] };
        }
        nodes.push({ node: n.name, available: true, tools, adoptable: [...adoptable.values()].sort((a, b) => a.name.localeCompare(b.name)), secrets: inv.secrets || null, notes: (pv.notes || []).filter((x: string) => /mcp|MCP|secret/.test(x)) });
      } catch (e: any) { nodes.push({ node: n.name, available: false, reason: e.message, tools: {} }); }
    }
    return { canon, nodes, tools: TOOL_META.map(t => ({ id: t.id, label: t.label, mcpConfig: t.mcpConfig })), errors: errors.map(x => `${x.name}: ${x.error}`) };
  }

  /**
   * Adopt a server from one tool on one node into the canon. Without confirm: a dry run (the canon as it would be
   * written, secret names, notes). With confirm: the node stores the secret values in its local secret store, the
   * armory gets mcp/<name>.json (+ that tool's overrides in mcp/<name>.longhall.json) and the node selects it.
   */
  async adoptMcp(body: any, actor: string) {
    const node = String(body?.node || ''), name = String(body?.name || ''), armory = String(body?.armory || '');
    const tool = toolParam(body?.tool);
    if (!validName(name)) throw bad('name: an MCP server name');
    this.ensureAvailable(node);
    const ref = this.ref(armory);
    const a = await this.load(armory, actor, true);
    if (a.kind !== 'personal') throw bad(`${armory} is a team armory - MCP servers are adopted into a personal armory`, 'NOT_PERSONAL');
    const existing = a.mcp[name] || null;
    const opts = { secretEnv: Array.isArray(body?.secretEnv) ? body.secretEnv.map(String) : undefined, allEnv: body?.allEnv === true };
    if (body?.confirm !== true) {
      const r = await this.hub.call({ actor }, node, 'armory.mcp.extract', { tool, name, ...opts, ...(existing?.server ? { hint: { server: existing.server, meta: existing.meta } } : {}) });
      const same = existing?.server ? canonKey(existing.server) === canonKey(r.canon) : null;
      return { dryRun: true, node, tool, name, armory, canon: r.canon, overrides: r.overrides, others: r.others || {}, secrets: r.secrets, notes: r.notes, unchanged: !!r.unchanged, existing: existing?.server ?? null, same, diff: existing?.server ? unifiedDiff(JSON.stringify(existing.server, null, 2) + '\n', JSON.stringify(r.canon, null, 2) + '\n', `${armory}:mcp/${name}.json`, `${tool} on ${node}`) : null, storePath: r.storePath };
    }
    if (existing && body?.replace !== true) {
      const r = await this.hub.call({ actor }, node, 'armory.mcp.extract', { tool, name, ...opts, hint: { server: existing.server, meta: existing.meta } });
      if (!r.unchanged && canonKey(existing.server) !== canonKey(r.canon)) throw bad(`armory ${armory} already has an MCP server ${name} with a different definition (replace: true overwrites it with the ${toolMeta(tool).label} one)`, 'EXISTS', 409);
    }
    const w = await this.writeMcpCanon(ref, node, tool, name, actor, { replace: true, addToNode: true, ...opts });
    this.history(actor, 'mcp.adopt', { node, armory, summary: `adopted MCP server ${name} from ${toolMeta(tool).label} on ${node} into ${armory}${w.secrets.length ? ` (secrets on the node: ${w.secrets.map(x => x.name).join(', ')})` : ''}`, data: { paths: w.paths, secrets: w.secrets.map(x => ({ name: x.name, status: x.status })), commit: w.commit } });
    return { ok: true, ...w };
  }

  /** Writes a server taken from a node's tool into the canon (secret values stay on the node). */
  async writeMcpCanon(ref: ArmoryRef, node: string, tool: ToolId, name: string, actor: string, o: { replace: boolean; addToNode: boolean; secretEnv?: string[]; allEnv?: boolean }) {
    const a = await this.load(ref.name, actor, true);
    const existing = a.mcp[name] || null;
    const r = await this.hub.call({ actor }, node, 'armory.mcp.adopt', { tool, name, confirm: true, secretEnv: o.secretEnv, allEnv: o.allEnv, ...(existing?.server ? { hint: { server: existing.server, meta: existing.meta } } : {}) });
    const store = this.store(ref, actor);
    const paths: string[] = [];
    const errs = validateCanon(name, r.canon);
    if (errs.length) throw bad(`the extracted server still has literal credentials: ${errs.join('; ')} - adopt with secretEnv / allEnv`, 'BAD_MCP');
    const spath = `mcp/${name}.json`, mpath = `mcp/${name}.longhall.json`;
    if (!existing || canonKey(existing.server) !== canonKey(r.canon)) { await store.write(spath, JSON.stringify(r.canon, null, 2) + '\n'); paths.push(spath); }
    const meta: any = existing?.meta && typeof existing.meta === 'object' ? JSON.parse(JSON.stringify(existing.meta)) : {};
    const before = JSON.stringify(meta);
    meta.overrides = meta.overrides && typeof meta.overrides === 'object' ? meta.overrides : {};
    if (r.overrides && Object.keys(r.overrides).length) meta.overrides[tool] = r.overrides; else delete meta.overrides[tool];
    // the other tools' own keys of the same server (only where its definition is the same) - on adoption, not on accept
    if (o.addToNode) for (const [t, x] of Object.entries<any>(r.others || {})) if (x.same && x.overrides && Object.keys(x.overrides).length && meta.overrides[t] === undefined) meta.overrides[t] = x.overrides;
    if (!Object.keys(meta.overrides).length) delete meta.overrides;
    if (JSON.stringify(meta) !== before) {
      if (Object.keys(meta).length) await store.write(mpath, JSON.stringify(meta, null, 2) + '\n'); else await store.remove(mpath);
      paths.push(mpath);
    }
    if (o.addToNode) {
      const map: NodeMapping = a.nodes[node] || {};
      const cur = map.mcp;
      if (cur !== '*' && !(Array.isArray(cur) && cur.includes(name))) {
        const old = text(await store.read(`nodes/${node}.json`));
        await store.write(`nodes/${node}.json`, serializeJson({ ...map, mcp: [...(Array.isArray(cur) ? cur : []), name] }, old));
        paths.push(`nodes/${node}.json`);
      }
    }
    this.touch(ref.name);
    const commit = paths.length ? await this.autoCommit(ref, paths, `Adopt MCP server ${name} from ${toolMeta(tool).label} on ${node}`, actor) : null;
    return { paths, secrets: (r.secrets || []) as { name: string; from: string; status: string }[], notes: r.notes || [], canon: r.canon, commit };
  }

  /** "Take over": replace a hand-made server of one tool on one node with the canon one (a deploy of just that item). */
  async takeOverMcp(body: any, actor: string) {
    if (body?.confirm !== true) throw bad('take over replaces the server configured on the node - confirm: true is required', 'NEEDS_CONFIRM', 409);
    const tool = toolParam(body?.tool);
    const name = String(body?.name || '');
    const node = String(body?.node || '');
    const r = await this.deploy({ nodes: [node], only: [mcpItem(tool, name)], takeOver: true, confirm: true }, actor);
    this.history(actor, 'mcp.takeover', { node, summary: `took over MCP server ${name} in ${toolMeta(tool).label} on ${node}` });
    return r.results[0];
  }

  /**
   * 0.11 -> 0.12 migration of nodes/<node>.json: `codex.skills` is replaced by the one shared `skills` list (removed),
   * `codex.layers: false` becomes `tools.codex.layers: false`. Without confirm: the planned edits only.
   */
  async migrate(name: string, body: any, actor: string) {
    const ref = this.ref(name);
    const a = await this.load(name, actor, true);
    const store = this.store(ref, actor);
    const edits: { path: string; before: string; after: string; notes: string[] }[] = [];
    for (const [node, m] of Object.entries(a.nodes)) {
      if (!m.codex) continue;
      const path = `nodes/${node}.json`;
      const old = text(await store.read(path)) || '{}';
      const next: any = JSON.parse(old);
      const notes: string[] = [];
      if (next.codex?.skills !== undefined) {
        const cx = next.codex.skills;
        notes.push(`codex.skills ${JSON.stringify(cx)} removed: Codex now gets the shared skills list${Array.isArray(next.skills) ? ` (${next.skills.join(', ')})` : ' (all skills)'} minus the skills whose skills/<name>/longhall.json excludes it`);
        delete next.codex.skills;
      }
      if (next.codex?.layers === false) { next.tools = { ...(next.tools || {}), codex: { ...(next.tools?.codex || {}), layers: false } }; notes.push('codex.layers: false -> tools.codex.layers: false'); }
      delete next.codex?.layers;
      if (next.codex && !Object.keys(next.codex).length) delete next.codex;
      const after = serializeJson(next, old);
      if (after !== old) edits.push({ path, before: old, after, notes });
    }
    if (body?.confirm !== true) return { dryRun: true, armory: name, edits: edits.map(e => ({ ...e, diff: unifiedDiff(e.before, e.after, `${name}:${e.path}`, 'migrated') })) };
    for (const e of edits) await store.write(e.path, e.after);
    this.touch(name);
    const commit = edits.length ? await this.autoCommit(ref, edits.map(e => e.path), 'Migrate node mappings to one skill list (Longhall 0.12.0)', actor) : null;
    this.history(actor, 'migrate', { armory: name, summary: edits.length ? `migrated ${edits.map(e => e.path).join(', ')} to the 0.12.0 node mapping` : 'nothing to migrate', data: { paths: edits.map(e => e.path), commit } });
    return { ok: true, armory: name, paths: edits.map(e => e.path), commit };
  }

  // ---------- learned approvals ----------

  async approvals(refresh = false, actor = 'system'): Promise<{ approvals: LearnedApproval[]; nodes: string[]; unavailable: any[] }> {
    const { nodes } = await this.inventoryAll(refresh, actor);
    const invs = Object.values(nodes).filter((v: any) => !v.error) as any[];
    const { armories } = await this.loadAll(actor);
    const fragments = armories.flatMap(a => Object.entries(a.fragments).filter(([, f]) => f.data?.permissions).map(([n, f]) => ({ armory: a.name, fragment: n, allow: f.data.permissions.allow || [], deny: f.data.permissions.deny || [] })));
    return { approvals: collectApprovals(invs, fragments), nodes: invs.map(i => i.node), unavailable: Object.values(nodes).filter((v: any) => v.error) };
  }

  async promote(body: any, actor: string) {
    const rule = typeof body?.rule === 'string' ? body.rule.trim() : '';
    const kind = body?.kind === 'deny' ? 'deny' : 'allow';
    if (!rule || rule.length > 1000) throw bad('rule: a permission rule');
    if (rule.includes('[redacted]')) throw bad('this rule contains a credential (shown redacted) - it cannot be promoted into an armory; write a narrower rule without the secret', 'SECRET');
    const ref = this.ref(String(body?.armory || ''));
    const fragment = typeof body?.fragment === 'string' && validName(body.fragment) ? body.fragment : kind === 'allow' ? 'learned-approvals' : 'deny-rules';
    const store = this.store(ref, actor);
    const fpath = `settings/${fragment}.json`;
    const cur = text(await store.read(fpath));
    const next = addRuleToFragment(cur, kind, rule);
    const paths: string[] = [];
    if (next !== null) { await store.write(fpath, next); paths.push(fpath); }
    const { approvals } = await this.approvals(false, actor).catch(() => ({ approvals: [] as LearnedApproval[] }));
    const occ = approvals.find(a => a.rule === rule && (a.kind === kind || a.kind === 'allow'))?.occurrences || [];
    const ppath = 'policies/learned-approvals.json';
    await store.write(ppath, addProvenance(text(await store.read(ppath)), { rule, kind, fragment, from: occ, at: new Date().toISOString(), by: actor }));
    paths.push(ppath);
    this.touch(ref.name);
    const commit = await this.autoCommit(ref, paths, `Promote ${kind} rule ${rule}`, actor);
    this.history(actor, 'approval.promote', { armory: ref.name, summary: `promoted ${kind} rule ${rule} to ${ref.name}:${fpath}${next === null ? ' (already there)' : ''}`, data: { rule, kind, fragment, commit } });
    return { ok: true, armory: ref.name, fragment: fpath, added: next !== null, commit };
  }

  // ---------- teams ----------

  async teams(actor = 'system') {
    const out: any[] = [];
    for (const r of this.refs()) {
      let a: LoadedArmory;
      try { a = await this.load(r.name, actor); } catch (e: any) { out.push({ name: r.name, armory: r, error: e.message }); continue; }
      if (a.kind !== 'team') continue;
      let origin: string | null = null;
      try { origin = (await this.store(r, actor).git('remote'))?.origin ?? null; } catch {}
      out.push({
        name: a.name, armory: r, origin, host: detectHost(origin), members: a.members,
        mappings: Object.entries(a.nodes).map(([node, m]) => ({ node, directories: m.directories || [], global: !!m.global })),
        skills: Object.keys(a.skills), layers: Object.keys(a.layers), guards: Object.keys(a.guards), fragments: Object.keys(a.fragments), roles: Object.keys(a.roles),
        invitations: this.db.invitations(r.name).map(i => ({ ...i, data: { ...i.data, text: undefined } })), errors: a.errors,
        providers: Object.values(PROVIDERS).map(p => ({ id: p.id, label: p.label, automatic: p.automatic })),
      });
    }
    return { teams: out };
  }

  private async teamArmory(team: string, actor: string) {
    const ref = this.ref(team);
    const a = await this.load(team, actor, true);
    if (a.kind !== 'team') throw bad(`${team} is not a team armory (kind: ${a.kind})`, 'NOT_TEAM');
    return { ref, a, store: this.store(ref, actor) };
  }

  async addMember(team: string, body: any, actor: string) {
    const { ref, a, store } = await this.teamArmory(team, actor);
    let member;
    try { member = newMember(body, actor, a.members); } catch (e: any) { throw bad(e.message, e.code || 'PARAMS', e.code === 'EXISTS' ? 409 : 400); }
    const cur = text(await store.read('members.json'));
    const data = cur ? JSON.parse(cur) : { members: [] };
    data.members = [...(data.members || []), member];
    await store.write('members.json', serializeJson(data, cur));
    let origin: string | null = null;
    try { origin = (await store.git('remote'))?.origin ?? null; } catch {}
    const invitation = PROVIDERS[member.provider || 'manual'].instructions({ team: a.name, member, cloneUrl: origin, host: detectHost(origin), inviter: actor });
    this.db.addInvitation({ team: ref.name, memberId: member.id, actor, provider: invitation.provider, data: { member: { name: member.name, email: member.email, role: member.role }, outbound: invitation.outbound, repo: invitation.repo } });
    this.touch(ref.name);
    const commit = await this.autoCommit(ref, ['members.json'], `Invite ${member.name} to ${a.name}`, actor);
    this.history(actor, 'team.member.add', { armory: ref.name, summary: `added member ${member.name} <${member.email}> (${member.role}) to ${a.name}; manual provider, nothing sent`, data: { memberId: member.id, commit } });
    return { member, invitation, commit };
  }

  async removeMember(team: string, id: string, actor: string) {
    const { ref, a, store } = await this.teamArmory(team, actor);
    const cur = text(await store.read('members.json'));
    const data = cur ? JSON.parse(cur) : { members: [] };
    const m = (data.members || []).find((x: any) => x.id === id);
    if (!m) throw new HttpError(404, 'NOT_FOUND', `no member ${id} in ${team}`);
    data.members = data.members.filter((x: any) => x.id !== id);
    await store.write('members.json', serializeJson(data, cur));
    this.db.markInvitationRemoved(ref.name, id);
    this.touch(ref.name);
    const commit = await this.autoCommit(ref, ['members.json'], `Remove ${m.name} from ${a.name}`, actor);
    this.history(actor, 'team.member.remove', { armory: ref.name, summary: `removed member ${m.name} from ${a.name} (repository access is not changed by Longhall)`, data: { memberId: id, commit } });
    return { ok: true, removed: id };
  }

  async setMapping(team: string, body: any, actor: string) {
    const { ref, a, store } = await this.teamArmory(team, actor);
    const node = String(body?.node || '');
    if (!validName(node)) throw bad('node: a machine name');
    const dirs: string[] = Array.isArray(body?.directories) ? body.directories.map((x: any) => String(x).trim()).filter(Boolean) : [];
    const badGlob = dirs.find(g => !validGlob(g));
    if (badGlob) throw bad(`directory glob ${JSON.stringify(badGlob)}: an absolute path or ~/... naming a project, optionally ending with /** (e.g. ~/dev/acme/**)`);
    const path = `nodes/${node}.json`;
    const prev = a.nodes[node] || {};
    const next: NodeMapping = { ...prev, directories: dirs };
    if (body?.global === true) next.global = true; else delete next.global;
    if (!dirs.length && !next.global) {
      const rest = { ...next }; delete rest.directories;
      if (!Object.keys(rest).length) { await store.remove(path); }
      else await store.write(path, JSON.stringify(rest, null, 2) + '\n');
    } else await store.write(path, JSON.stringify(next, null, 2) + '\n');
    this.touch(ref.name);
    const commit = await this.autoCommit(ref, [path], `Map ${a.name} on ${node}`, actor);
    this.history(actor, 'team.mapping', { armory: ref.name, node, summary: `${a.name} on ${node}: ${next.global ? 'global' : dirs.length ? dirs.join(', ') : 'no directories'}`, data: { commit } });
    return { ok: true, node, directories: dirs, global: !!next.global, commit };
  }

  /** Writes the team's plugin marketplace into the team armory (for members without Longhall: claude plugin marketplace add <repo>). */
  async buildMarketplace(team: string, actor: string, dryRun = false) {
    const { ref, a, store } = await this.teamArmory(team, actor);
    const files = teamMarketplace(a, null);
    if (dryRun) return { files: files.map(f => ({ path: f.path, size: f.size, content: f.encoding === 'utf8' ? f.content : null })) };
    const all = ref.node ? await this.hub.call({ actor }, ref.node, 'armory.fs.tree', { root: ref.path, all: true }) : fsops.readTree(ref.path.startsWith('~/') ? join(homedir(), ref.path.slice(2)) : ref.path, { all: true });
    const want = new Set(files.map(f => f.path));
    for (const f of all.files as TreeFile[]) if ((f.path.startsWith(`plugins/${a.name}/`) || f.path.startsWith('.claude-plugin/')) && !want.has(f.path)) await store.remove(f.path);
    for (const f of files) await store.write(f.path, f.content, f.encoding, f.mode);
    this.touch(ref.name);
    const commit = await this.autoCommit(ref, ['.claude-plugin', `plugins/${a.name}`], `Build the ${a.name} team marketplace`, actor);
    this.history(actor, 'team.marketplace', { armory: ref.name, summary: `built the team marketplace (${files.length} files)`, data: { commit } });
    return { ok: true, files: files.map(f => f.path), commit };
  }

  // ---------- history ----------

  history(actor: string, action: string, h: { node?: string | null; armory?: string | null; summary: string; data?: any; ok?: boolean; error?: string }) {
    this.pendingCache = null; // any armory change: the undeployed changes are counted again
    this.db.addArmoryHistory({ actor, action, ...h });
  }
}

function toolParam(t: any): ToolId {
  if (t === undefined || t === null || t === '') return 'claude';
  if (isToolId(t)) return t;
  throw new HttpError(400, 'PARAMS', `tool: ${TOOL_IDS.join(' | ')}`);
}

/** Errors of an armory metadata file (skills/<name>/longhall.json, mcp/<name>.longhall.json). */
function metaErrors(m: any): string[] {
  const out: string[] = [];
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['must be a JSON object'];
  if (m.tools !== undefined) {
    if (!m.tools || typeof m.tools !== 'object') out.push('tools must be {"only": [...]} or {"except": [...]}');
    for (const k of ['only', 'except']) if (m.tools?.[k] !== undefined && (!Array.isArray(m.tools[k]) || m.tools[k].some((t: any) => !isToolId(t)))) out.push(`tools.${k}: a list of ${TOOL_IDS.join(', ')}`);
    if (m.tools?.only && m.tools?.except) out.push('tools: use only or except, not both');
  }
  if (m.overrides !== undefined) for (const k of Object.keys(m.overrides || {})) if (!isToolId(k)) out.push(`overrides.${k}: unknown tool (${TOOL_IDS.join(', ')})`);
  // 0.25.x: where an imported skill came from (armory-side only: not in the skill's hash, never delivered)
  if (m.source !== undefined) out.push(...sourceErrors(m.source));
  return out;
}

/** Is a change / drift kind a generated rules file (claudeMd, codexMd, antigravityMd)? */
function isRulesKind(kind: string) { return TOOL_META.some(t => t.rulesKind === kind); }

/** armory.nodeFiles params for one tool's skill (the 0.10 / 0.11 kinds for Claude Code and Codex: works with older agents). */
function skillFilesParams(tool: ToolId, name: string) {
  return tool === 'claude' ? { kind: 'skill', name } : tool === 'codex' ? { kind: 'codexSkill', name } : { kind: 'toolSkill', tool, name };
}
