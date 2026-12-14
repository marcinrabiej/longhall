// Node side of armory management: the ownership manifest (what Longhall wrote last), plan (dry run = preview),
// apply (writes with backups, only for the tool targets the node is enrolled for), drift status and enrollment.
// Files outside the manifest are never deleted or overwritten: an unmanaged skill with the same name is a conflict,
// user settings keys and MCP servers belong to the user unless explicitly taken over.
//
// Tool targets (0.12.0): every tool in TOOL_META gets its rules file, its skills and its MCP servers through its
// adapter (./tools/). Claude Code additionally gets settings fragments, team delivery and Longhall-owned directories.
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sha256, homeShort, nowIso, expandHomeWith, stableStringify } from './util.mjs';
import { unifiedDiff, diffStats } from './diff.mjs';
import { merge, driftOf, parseSettings, OwnedState, DesiredItem, Drift, Conflict, itemLabel } from './settings.mjs';
import { redactSettingsText, REDACTED } from './redact.mjs';
import { DesiredNode, DesiredSkill, DesiredFile, DesiredMcp, DesiredTool, DesiredAgent, TreeFile, substitute, filesHash } from './model.mjs';
import { agentItem, agentFileName, agentCanonFiles, AGENT_ITEM_KIND, AGENT_DIRS } from './agentfmt.mjs';
import { baseDirs } from './teams.mjs';
import { readDirFiles, hashDir, writeDirFiles, atomicWrite, readText, copyIntoBackup, fileBuffer } from './fsops.mjs';
import { TOOL_IDS, TOOL_META, ToolId, mcpItem, parseMcpItem, toolMeta, isToolId } from './toolmeta.mjs';
import { ADAPTERS, adapter, NodeToolAdapter } from './tools/index.mjs';
import { realFile } from './tools/adapter.mjs';
import { codexReadsClaudeSkills } from './tools/codex.mjs';
import { resolve as resolvePh, displayServer, comparable, sameServer, withUserKeys } from './mcpcanon.mjs';
import { readSecrets, SecretStore } from './secrets.mjs';
import type { NodeCtx } from './inventory.mjs';
import type { LayerRange } from './layers.mjs';
import { planLibraryProjects, libraryDrift, PLACE_KIND, REASONS as LIB_REASONS } from './libproj.mjs';

export type FileRecord = { path: string; hash: string; content: string; layers: LayerRange[]; at: string; by: string };
export type SkillRecord = { hash: string; armory: string; at: string; preexisting?: boolean };
/** 0.27.0: an agent file Longhall wrote into a tool's agents folder: library hash, sha256 of the written content. */
export type AgentRecord = { hash: string; contentHash: string; armory: string; at: string; preexisting?: boolean };
/** An MCP server Longhall wrote into a tool's config: hash of what it wrote (user-owned keys left out), and its shape. */
export type McpRecord = { hash: string; shape: any; armory: string; at: string; preexisting?: boolean; takenOver?: boolean };
export type Tool = ToolId;
export const TOOLS: Tool[] = TOOL_IDS;

export interface ToolRecord { enrolled: { at: string; by: string } | null; rules: FileRecord | null; skills: Record<string, SkillRecord>; mcp: Record<string, McpRecord>; agents?: Record<string, AgentRecord> }

export interface Manifest {
  version: 1 | 2;
  node: string;
  /** per tool target (0.12.0) */
  tools: Record<string, ToolRecord>;
  settings: { path: string; owned: OwnedState; at: string } | null;
  projects: Record<string, { path: string; team: string; owned: OwnedState; at: string }>;
  dirs: Record<string, { hash: string; armory: string; at: string }>;
  history: { at: string; by: string; summary: string }[];
  // legacy mirror of tools.claude / tools.codex (kept in sync, so a 0.11 agent can still read the manifest)
  enrolled: { at: string; by: string } | null;
  claudeMd: FileRecord | null;
  skills: Record<string, SkillRecord>;
  codex?: { enrolled: { at: string; by: string } | null; agentsMd: FileRecord | null; skills: Record<string, SkillRecord> };
}

/** 0.23.0: a delivered directory (a role) the armory still has but cannot deliver now: kept on the machine. */
export const KEEP_DIR_NOTE = 'the armory cannot deliver it now (see the errors) - the copy on this machine is left as it is until it is fixed';
export const armoryStateDir = (ctx: NodeCtx) => join(ctx.stateDir, 'armory');
const manifestPath = (ctx: NodeCtx) => join(armoryStateDir(ctx), 'manifest.json');
const emptyTool = (): ToolRecord => ({ enrolled: null, rules: null, skills: {}, mcp: {} });

/** Mirrors tools.claude / tools.codex into the 0.10 / 0.11 fields. */
function syncLegacy(m: Manifest): Manifest {
  const c = m.tools.claude, x = m.tools.codex;
  m.enrolled = c.enrolled; m.claudeMd = c.rules; m.skills = c.skills;
  m.codex = { enrolled: x.enrolled, agentsMd: x.rules, skills: x.skills };
  return m;
}

export function readManifest(ctx: NodeCtx): Manifest {
  const t = readText(manifestPath(ctx));
  let raw: any = {};
  if (t !== null) { try { raw = JSON.parse(t) || {}; } catch { raw = {}; } }
  const tools: Record<string, ToolRecord> = {};
  for (const id of TOOL_IDS) tools[id] = { ...emptyTool(), ...(raw.tools?.[id] || {}) };
  if (!raw.tools) {
    // version 1 (0.10 / 0.11): claude fields at the top, codex under `codex`
    tools.claude = { enrolled: raw.enrolled || null, rules: raw.claudeMd || null, skills: raw.skills || {}, mcp: {} };
    tools.codex = { enrolled: raw.codex?.enrolled || null, rules: raw.codex?.agentsMd || null, skills: raw.codex?.skills || {}, mcp: {} };
  }
  for (const id of TOOL_IDS) { tools[id].skills ||= {}; tools[id].mcp ||= {}; }
  const m: Manifest = { version: 2, node: raw.node || ctx.name, tools, settings: raw.settings || null, projects: raw.projects || {}, dirs: raw.dirs || {}, history: raw.history || [], enrolled: null, claudeMd: null, skills: {} };
  return syncLegacy(m);
}

export const codexDirOf = (ctx: NodeCtx) => ctx.codexDir || join(ctx.home, '.codex');
/** Is the node enrolled for this tool? (Claude Code = the original node enrollment.) */
export const enrolledFor = (m: Manifest, tool: string) => !!m.tools?.[tool]?.enrolled;
export const enrolledAny = (m: Manifest) => TOOL_IDS.some(t => enrolledFor(m, t));

export function writeManifest(ctx: NodeCtx, m: Manifest) {
  mkdirSync(armoryStateDir(ctx), { recursive: true, mode: 0o700 });
  m.history = (m.history || []).slice(-50);
  m.version = 2;
  syncLegacy(m);
  atomicWrite(manifestPath(ctx), JSON.stringify(m, null, 2) + '\n', 0o600);
}

const toolName = (t: string) => (t === 'claude' ? '' : `the ${toolMeta(t).label} target `);

export function enroll(ctx: NodeCtx, by: string, tool: Tool = 'claude') {
  const m = readManifest(ctx);
  const r = m.tools[tool];
  if (!r.enrolled) { r.enrolled = { at: nowIso(), by }; m.history.push({ at: r.enrolled.at, by, summary: tool === 'claude' ? 'enrolled in the armory' : `enrolled ${toolName(tool)}in the armory` }); writeManifest(ctx, m); }
  return { enrolled: true, tool, at: r.enrolled!.at };
}

/**
 * Stop managing one tool target: files stay exactly as they are (detachable), its ownership records are archived next
 * to the manifest. Unenrolling Claude Code (the default) keeps the other targets and the other way round.
 */
export function unenroll(ctx: NodeCtx, by: string, tool: Tool = 'claude') {
  const m = readManifest(ctx);
  const r = m.tools[tool];
  const empty = !r.enrolled && !r.rules && !Object.keys(r.skills).length && !Object.keys(r.mcp).length && !Object.keys(r.agents || {}).length && (tool !== 'claude' || (!m.settings && !Object.keys(m.projects).length));
  if (empty) return { enrolled: false, tool, changed: false };
  const archive = join(armoryStateDir(ctx), `manifest-unenrolled-${tool === 'claude' ? '' : tool + '-'}${nowIso().replace(/[:.]/g, '-')}.json`);
  atomicWrite(archive, JSON.stringify(m, null, 2) + '\n', 0o600);
  m.history.push({ at: nowIso(), by, summary: `unenrolled${tool === 'claude' ? '' : ' ' + toolName(tool).trim()} (files left as they are)` });
  m.tools[tool] = emptyTool();
  if (tool === 'claude') { m.settings = null; m.projects = {}; m.dirs = {}; }
  writeManifest(ctx, m);
  return { enrolled: false, tool, changed: true, archive };
}

export interface ChangeFile { path: string; action: 'create' | 'update' | 'delete' | 'none'; before?: string | null; after?: string | null }
export interface Change {
  item: string;
  kind: string;
  /** tool target of the change (claude for everything that is not another tool's) */
  tool?: Tool;
  path: string;
  action: 'create' | 'update' | 'delete' | 'none' | 'skip' | 'unmanage';
  /** for text files: before / after (settings and MCP redacted) and a unified diff */
  before?: string | null;
  after?: string | null;
  diff?: string;
  stats?: { added: number; removed: number };
  files?: ChangeFile[];
  notes?: string[];
  conflicts?: Conflict[] | string[];
  drift?: Drift[] | string[];
  team?: string;
  /** MCP (0.12.0): server name, armory, and whether takeOver would replace an unmanaged server */
  mcp?: { name: string; armory?: string; takeOver?: boolean; secrets?: string[] };
  /** 0.24.0, library skills in projects (kind library-project): the state of the place and why */
  state?: 'create' | 'update' | 'remove' | 'none' | 'conflict' | 'drift' | 'skipped';
  reason?: string | null;
  /** 0.27.0: an agent place has kind "agent", the tool it is for and the file name in `dir` */
  place?: { project: string; dir: string; name: string; worktree: string; section: string; kind: 'link' | 'copy' | 'agent'; tool?: string; file?: string };
}

export interface PlanOpts { only?: string[]; takeOver?: boolean; overwriteDrift?: boolean }
/** `self`: the op decides per tool target itself which of its parts it may write (the project step, 0.24.0). */
interface Op { item: string; tool?: Tool; self?: boolean; run: () => void; backup: { src: string; rel: string }[]; record: (m: Manifest) => void }

const inOnly = (opts: PlanOpts, item: string) => !opts.only?.length || opts.only.some(o => o === item || (o.endsWith('*') && item.startsWith(o.slice(0, -1))));

function listDirs(p: string): string[] {
  try { return readdirSync(p).filter(n => { try { return statSync(join(p, n)).isDirectory(); } catch { return false; } }); } catch { return []; }
}

function showEnvKeys(items: DesiredItem[], owned: OwnedState | null): Set<string> {
  const s = new Set<string>();
  for (const it of [...items, ...(owned?.items || [])]) if (it.kind === 'key' && it.path[0] === 'env' && it.path.length === 2) s.add(it.path[1]);
  return s;
}

function redactDrift(d: Drift[], show: Set<string>): Drift[] {
  return d.map(x => (x.path.startsWith('env.') && !show.has(x.path.slice(4)) ? { ...x, expected: REDACTED, actual: x.actual === undefined ? undefined : REDACTED } : x));
}

function fileChanges(oldFiles: TreeFile[], newFiles: TreeFile[]): ChangeFile[] {
  const om = new Map(oldFiles.map(f => [f.path, f]));
  const nm = new Map(newFiles.map(f => [f.path, f]));
  const out: ChangeFile[] = [];
  const txt = (f?: TreeFile) => (f && f.encoding === 'utf8' && f.size < 65536 ? f.content : null);
  for (const [p, f] of nm) {
    const o = om.get(p);
    if (!o) out.push({ path: p, action: 'create', before: null, after: txt(f) });
    else if (sha256(fileBuffer(o)) !== sha256(fileBuffer(f))) out.push({ path: p, action: 'update', before: txt(o), after: txt(f) });
    else out.push({ path: p, action: 'none' });
  }
  for (const [p, o] of om) if (!nm.has(p)) out.push({ path: p, action: 'delete', before: txt(o), after: null });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

interface PlanCtx { ctx: NodeCtx; opts: PlanOpts; changes: Change[]; ops: Op[]; hs: (p: string) => string }

/** A generated user-level instructions file (CLAUDE.md / AGENTS.md / GEMINI.md): create / update / drift / unmanage. */
function planUserFile(p: PlanCtx & { by: string; item: string; kind: string; tool: Tool; path: string; backupRel: string; want: DesiredFile | null; rec: FileRecord | null; set: (m: Manifest, r: FileRecord | null) => void }) {
  const { opts, changes, ops, hs, by, item, kind, tool, path, want: wd, rec: mc } = p;
  if (!inOnly(opts, item)) return;
  const cur = readText(path);
  if (wd) {
    const want = wd.content;
    const drifted = !!mc && (cur === null ? true : sha256(cur) !== mc.hash);
    const record = (mm: Manifest) => p.set(mm, { path, hash: wd.hash, content: want, layers: wd.layers, at: nowIso(), by });
    const c: Change = { item, kind, tool, path: hs(path), action: 'none', before: cur, after: want, notes: [] };
    if (cur === want) {
      c.action = 'none';
      if (!mc || mc.hash !== wd.hash || JSON.stringify(mc.layers) !== JSON.stringify(wd.layers)) ops.push({ item, tool, run: () => {}, backup: [], record });
    } else if (drifted && !opts.overwriteDrift) {
      c.action = 'skip';
      c.drift = [`${hs(path)} was ${cur === null ? 'deleted' : 'edited'} on the node after Longhall wrote it - accept the change into the armory or overwrite it with the armory`];
    } else {
      c.action = cur === null ? 'create' : 'update';
      if (!mc && cur !== null && cur.trim() !== '') c.notes!.push('the file is not managed yet: Longhall replaces it (a backup copy is kept)');
      if (drifted) c.notes!.push('overwrites the change made on the node');
      ops.push({ item, tool, run: () => { mkdirSync(join(path, '..'), { recursive: true }); atomicWrite(path, want); }, backup: [{ src: path, rel: p.backupRel }], record });
    }
    if (c.action !== 'none') { c.diff = unifiedDiff(cur || '', want, hs(path), 'armory'); c.stats = diffStats(cur || '', want); }
    changes.push(c);
  } else if (mc) {
    changes.push({ item, kind, tool, path: hs(path), action: 'unmanage', notes: ['no layers for this node any more: the file stays as it is and is no longer managed'] });
    ops.push({ item, tool, run: () => {}, backup: [], record: mm => p.set(mm, null) });
  }
}

/** Global skills of one tool: never overwrite or delete what Longhall does not manage. */
function planSkills(p: PlanCtx & { prefix: string; kind: string; tool: Tool; dir: string; backupRel: string; want: DesiredSkill[]; recs: Record<string, SkillRecord>; get: (m: Manifest) => Record<string, SkillRecord>; reserved?: string[]; viaClaude?: Set<string> }) {
  const { opts, changes, ops, hs, prefix, kind, tool, dir: skillsDir, want: wanted, recs } = p;
  const wantSkills = new Map(wanted.map(s => [s.name, s]));
  for (const s of wanted) {
    const item = `${prefix}${s.name}`;
    if (!inOnly(opts, item)) continue;
    const dir = join(skillsDir, s.name);
    if (p.reserved?.includes(s.name)) { changes.push({ item, kind, tool, path: hs(dir), action: 'skip', conflicts: ['a built-in skill name of the tool - never written by Longhall'] }); continue; }
    const exists = existsSync(dir);
    const curFiles = exists ? readDirFiles(dir) : [];
    const curHash = exists ? filesHash(curFiles) : null;
    const rec = recs[s.name];
    const c: Change = { item, kind, tool, path: hs(dir), action: 'none', notes: [] };
    const record = (preexisting?: boolean) => (mm: Manifest) => { p.get(mm)[s.name] = { hash: s.hash, armory: s.armory, at: nowIso(), ...(preexisting ? { preexisting: true } : {}) }; };
    if (!rec && exists) {
      if (curHash === s.hash) { c.action = 'none'; c.notes!.push('identical skill already on the node - Longhall starts tracking it (it was there before, so Longhall never deletes it)'); ops.push({ item, tool, run: () => {}, backup: [], record: record(true) }); }
      else { c.action = 'skip'; c.conflicts = ['a skill with this name exists on the node and is not managed by Longhall - it is never overwritten; adopt it into the armory first']; c.files = fileChanges(curFiles, s.files); }
    } else if (rec && exists && curHash !== rec.hash && curHash !== s.hash && !opts.overwriteDrift) {
      c.action = 'skip'; c.drift = ['the skill was changed on the node after Longhall wrote it']; c.files = fileChanges(curFiles, s.files);
    } else if (curHash === s.hash) {
      c.action = 'none';
      if (!rec || rec.hash !== s.hash) ops.push({ item, tool, run: () => {}, backup: [], record: record(rec?.preexisting) });
    } else {
      c.action = exists ? 'update' : 'create';
      c.files = fileChanges(curFiles, s.files);
      if (rec && exists && curHash !== rec.hash) c.notes!.push('overwrites the change made on the node');
      ops.push({ item, tool, run: () => writeDirFiles(dir, s.files), backup: exists ? [{ src: dir, rel: `${p.backupRel}/${s.name}` }] : [], record: record(rec?.preexisting) });
    }
    changes.push(c);
  }
  for (const [name, rec] of Object.entries(recs)) {
    if (wantSkills.has(name)) continue;
    const item = `${prefix}${name}`;
    if (!inOnly(opts, item)) continue;
    const dir = join(skillsDir, name);
    const curHash = hashDir(dir);
    const c: Change = { item, kind, tool, path: hs(dir), action: 'unmanage', notes: [] };
    if (p.viaClaude?.has(name)) c.notes!.push('Codex reads this skill from ~/.claude/skills through ~/.agents/skills, so this second copy is not needed');
    if (curHash === null) { c.notes!.push('already gone from the node'); }
    else if (rec.preexisting) c.notes!.push('the skill was on the node before Longhall - it stays, Longhall stops tracking it');
    else if (curHash !== rec.hash) c.notes!.push('changed on the node - it stays, Longhall stops tracking it');
    else { c.action = 'delete'; c.files = readDirFiles(dir).map(f => ({ path: f.path, action: 'delete' as const })); }
    const del = c.action === 'delete';
    ops.push({ item, tool, run: () => { if (del) rmSync(dir, { recursive: true, force: true }); }, backup: del ? [{ src: dir, rel: `${p.backupRel}/${name}` }] : [], record: mm => { delete p.get(mm)[name]; } });
    changes.push(c);
  }
}

/** Agent file names Longhall accepts in a tool's agents folder (the name rule of skills). */
const AGENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * 0.27.0: global agents of one tool (DesiredTool.agents), one file each in the tool's agents folder. The same rules as
 * global skills: a file Longhall does not own is never overwritten (identical content is tracked as preexisting and
 * never deleted), a file changed after Longhall wrote it is drift, an owned file nobody wants any more is removed only
 * while it is unchanged. `want` undefined (an older hub) = agents are left alone.
 */
function planAgents(p: PlanCtx & { tool: Tool; dir: string; backupRel: string; want: DesiredAgent[] | undefined; recs: Record<string, AgentRecord>; get: (m: Manifest) => Record<string, AgentRecord> }) {
  const { opts, changes, ops, hs, tool, dir: agentsDir, want: wanted, recs } = p;
  if (!Array.isArray(wanted)) return;
  const kind = AGENT_ITEM_KIND[tool];
  const wantAgents = new Map(wanted.map(a => [a.name, a]));
  for (const a of wanted) {
    const item = agentItem(tool, a.name);
    if (!inOnly(opts, item)) continue;
    const file = join(agentsDir, agentFileName(tool, AGENT_NAME.test(a.name) ? a.name : 'x'));
    if (!AGENT_NAME.test(a.name) || a.file !== agentFileName(tool, a.name) || typeof a.content !== 'string') {
      changes.push({ item, kind, tool, path: hs(agentsDir), action: 'skip', conflicts: [`not a valid agent for ${toolMeta(tool).label}: the file must be ${AGENT_DIRS[tool].user}/<name>${AGENT_DIRS[tool].ext}`] });
      continue;
    }
    let isDir = false;
    try { isDir = statSync(file).isDirectory(); } catch {}
    if (isDir) { changes.push({ item, kind, tool, path: hs(file), action: 'skip', conflicts: ['a folder with this name exists on the node - Longhall never replaces it'] }); continue; }
    const cur = readText(file);
    const exists = cur !== null;
    const curHash = exists ? sha256(cur!) : null;
    const contentHash = sha256(a.content);
    const rec = recs[a.name];
    const c: Change = { item, kind, tool, path: hs(file), action: 'none', notes: [] };
    const record = (preexisting?: boolean) => (mm: Manifest) => { p.get(mm)[a.name] = { hash: a.hash, contentHash, armory: a.armory, at: nowIso(), ...(preexisting ? { preexisting: true } : {}) }; };
    const diff = () => { c.before = cur; c.after = a.content; c.diff = unifiedDiff(cur || '', a.content, hs(file), 'armory'); c.stats = diffStats(cur || '', a.content); };
    if (!rec && exists) {
      if (curHash === contentHash) { c.action = 'none'; c.notes!.push('identical agent already on the node - Longhall starts tracking it (it was there before, so Longhall never deletes it)'); ops.push({ item, tool, run: () => {}, backup: [], record: record(true) }); }
      else { c.action = 'skip'; c.conflicts = ['an agent with this name exists on the node and is not managed by Longhall - it is never overwritten; adopt it into the armory first']; diff(); }
    } else if (rec && exists && curHash !== rec.contentHash && curHash !== contentHash && !opts.overwriteDrift) {
      c.action = 'skip'; c.drift = ['the agent was changed on the node after Longhall wrote it']; diff();
    } else if (curHash === contentHash) {
      c.action = 'none';
      if (!rec || rec.hash !== a.hash || rec.contentHash !== contentHash || rec.armory !== a.armory) ops.push({ item, tool, run: () => {}, backup: [], record: record(rec?.preexisting) });
    } else {
      c.action = exists ? 'update' : 'create';
      diff();
      if (rec && exists && curHash !== rec.contentHash) c.notes!.push('overwrites the change made on the node');
      const content = a.content;
      ops.push({ item, tool, run: () => { mkdirSync(agentsDir, { recursive: true }); atomicWrite(file, content); }, backup: exists ? [{ src: file, rel: `${p.backupRel}/${a.file}` }] : [], record: record(rec?.preexisting) });
    }
    changes.push(c);
  }
  for (const [name, rec] of Object.entries(recs)) {
    if (wantAgents.has(name)) continue;
    const item = agentItem(tool, name);
    if (!inOnly(opts, item) || !AGENT_NAME.test(name)) continue;
    const fname = agentFileName(tool, name);
    const file = join(agentsDir, fname);
    let isFile = false;
    try { isFile = statSync(file).isFile(); } catch {}
    const cur = isFile ? readText(file) : null;
    const c: Change = { item, kind, tool, path: hs(file), action: 'unmanage', notes: [] };
    if (cur === null) c.notes!.push('already gone from the node');
    else if (rec.preexisting) c.notes!.push('the agent was on the node before Longhall - it stays, Longhall stops tracking it');
    else if (sha256(cur) !== rec.contentHash) c.notes!.push('changed on the node - it stays, Longhall stops tracking it');
    else { c.action = 'delete'; c.before = cur; c.after = null; c.diff = unifiedDiff(cur, '', hs(file), 'armory'); c.stats = diffStats(cur, ''); }
    const del = c.action === 'delete';
    ops.push({ item, tool, run: () => { if (del) rmSync(file, { force: true }); }, backup: del ? [{ src: file, rel: `${p.backupRel}/${fname}` }] : [], record: mm => { delete p.get(mm)[name]; } });
    changes.push(c);
  }
}

// ---------- MCP servers ----------

/** The skeleton of what Longhall set (keys, and tool names under `tools`): decides which user-owned keys are compared. */
function shapeOf(v: any): any {
  if (!v || typeof v !== 'object') return {};
  const out: any = {};
  for (const k of Object.keys(v)) out[k] = k === 'tools' && v.tools && typeof v.tools === 'object' ? Object.fromEntries(Object.keys(v.tools).map(t => [t, true])) : true;
  return out;
}
export const mcpHash = (tool: string, v: any, shape: any) => sha256(stableStringify(comparable(tool, v, shape)));

export const secretsPath = (ctx: NodeCtx) => ctx.secretsFile || join(ctx.home, '.config', 'longhall', 'secrets.env');

/** Reads a live config file, applies `fn`, and writes it back only if nobody changed it meanwhile (retries otherwise). */
export function editLive(path: string, fn: (text: string | null) => string) {
  const real = realFile(path);
  for (let i = 0; i < 4; i++) {
    const t0 = readText(real);
    const next = fn(t0);
    if (readText(real) !== t0) continue;
    if (next === t0) return;
    atomicWrite(real, next, t0 === null ? 0o600 : undefined);
    return;
  }
  throw new Error(`${path} keeps changing while Longhall writes it - try again`);
}

/** MCP servers of one tool: create / update / drift / conflict (takeOver) / remove only what Longhall added. */
function planMcp(p: PlanCtx & { ad: NodeToolAdapter; want: DesiredMcp[]; recs: Record<string, McpRecord>; store: SecretStore }) {
  const { ctx, opts, changes, ops, hs, ad, want, recs, store } = p;
  const tool = ad.id;
  const names = [...new Set([...want.map(w => w.name), ...Object.keys(recs)])].filter(n => inOnly(opts, mcpItem(tool, n)));
  if (!names.length) return;
  const path = ad.mcp.path(ctx);
  const text = readText(realFile(path));
  const parsed = ad.mcp.read(text);
  const pathShown = hs(path);
  if (!parsed.ok) {
    for (const n of names) changes.push({ item: mcpItem(tool, n), kind: 'mcp', tool, path: pathShown, action: 'skip', notes: [`${pathShown} cannot be read (${parsed.error}) - nothing is changed in it`], mcp: { name: n } });
    return;
  }
  const edits: { name: string; native: any | null; item: string }[] = [];
  const records: { item: string; fn: (m: Manifest) => void }[] = [];
  const pending: Change[] = [];
  const secrets = store.ok ? store.values : {};
  const env = ctx.env || process.env;
  for (const w of want) {
    const item = mcpItem(tool, w.name);
    if (!inOnly(opts, item)) continue;
    const cur = parsed.servers[w.name];
    const rec = recs[w.name];
    const c: Change = { item, kind: 'mcp', tool, path: pathShown, action: 'none', notes: [], mcp: { name: w.name, armory: w.armory, secrets: w.secrets } };
    if (w.secrets.length && !store.ok) { c.action = 'skip'; c.notes!.push(`the node's secret store cannot be used: ${store.error}`); pending.push(c); continue; }
    const r = resolvePh(w.native, { home: ctx.home, secrets, env });
    if (r.missing.length) {
      c.action = 'skip';
      c.notes!.push(`missing on this node: ${r.missing.join(', ')}${r.missing.some(x => x.startsWith('secret:')) ? ` - add the secret(s) to ${hs(secretsPath(ctx))} (chmod 600)` : ''}`);
      pending.push(c);
      continue;
    }
    const target = withUserKeys(tool, cur, r.value);
    const shape = shapeOf(r.value);
    const hash = mcpHash(tool, target, shape);
    const show = (v: any) => (v === undefined ? null : ad.mcp.show(w.name, displayServer(v, secrets, w.native)));
    const record = (extra: Partial<McpRecord> = {}) => ({ item, fn: (mm: Manifest) => { mm.tools[tool].mcp[w.name] = { hash, shape, armory: w.armory, at: nowIso(), ...extra }; } });
    const same = cur !== undefined && sameServer(tool, cur, r.value);
    const curHash = cur === undefined ? null : mcpHash(tool, cur, rec?.shape || shape);
    if (same) {
      c.action = 'none';
      if (!rec) { c.notes!.push('the same server is already configured - Longhall starts tracking it (it was there before, so Longhall never removes it)'); records.push(record({ preexisting: true })); }
      else if (rec.hash !== hash) records.push(record({ preexisting: rec.preexisting, takenOver: rec.takenOver }));
    } else if (!rec && cur !== undefined) {
      if (opts.takeOver) {
        c.action = 'update';
        c.notes!.push('takes over a server that was configured by hand (a backup copy is kept; removing it from the canon later leaves it in place)');
        edits.push({ name: w.name, native: target, item });
        records.push(record({ takenOver: true }));
      } else {
        c.action = 'skip';
        c.conflicts = [`${ad.meta.label} already has a different "${w.name}" server that Longhall does not manage - take it over to replace it with the canon, or adopt the node's version into the canon`];
        c.mcp!.takeOver = true;
      }
    } else if (rec && cur === undefined && !opts.overwriteDrift) {
      c.action = 'skip'; c.drift = [`removed from ${pathShown} on the node after Longhall wrote it`];
    } else if (rec && cur !== undefined && curHash !== rec.hash && !opts.overwriteDrift) {
      c.action = 'skip'; c.drift = [`changed in ${pathShown} on the node after Longhall wrote it`];
    } else {
      c.action = cur === undefined ? 'create' : 'update';
      if (rec && curHash !== rec.hash) c.notes!.push('overwrites the change made on the node');
      edits.push({ name: w.name, native: target, item });
      records.push(record({ preexisting: rec?.preexisting, takenOver: rec?.takenOver }));
    }
    if (c.action !== 'none') {
      c.before = show(cur); c.after = c.action === 'skip' && !c.mcp!.takeOver && !c.drift ? null : show(target);
      c.diff = unifiedDiff(c.before || '', c.after || '', `${pathShown} (${w.name})`, 'armory'); c.stats = diffStats(c.before || '', c.after || '');
    }
    pending.push(c);
  }
  const wantNames = new Set(want.map(w => w.name));
  for (const [name, rec] of Object.entries(recs)) {
    if (wantNames.has(name)) continue;
    const item = mcpItem(tool, name);
    if (!inOnly(opts, item)) continue;
    const cur = parsed.servers[name];
    const c: Change = { item, kind: 'mcp', tool, path: pathShown, action: 'unmanage', notes: [], mcp: { name, armory: rec.armory } };
    if (cur === undefined) c.notes!.push('already gone from the node');
    else if (rec.preexisting) c.notes!.push('the server was configured before Longhall - it stays, Longhall stops tracking it');
    else if (rec.takenOver) c.notes!.push('Longhall took this server over from a hand-made one - it stays as it is, Longhall stops tracking it');
    else if (mcpHash(tool, cur, rec.shape) !== rec.hash) c.notes!.push('changed on the node - it stays, Longhall stops tracking it');
    else { c.action = 'delete'; edits.push({ name, native: null, item }); c.before = ad.mcp.show(name, displayServer(cur, secrets, null)); c.after = null; c.diff = unifiedDiff(c.before, '', `${pathShown} (${name})`, 'armory'); }
    records.push({ item, fn: mm => { delete mm.tools[tool].mcp[name]; } });
    pending.push(c);
  }
  // try the edits once now: a server the file format refuses (e.g. an inline TOML table) is skipped with the reason
  let good = edits;
  if (edits.length) {
    try {
      const trial = ad.mcp.write(text, edits);
      for (const err of trial.errors) {
        const bad = edits.find(e => err.startsWith(`${e.name}:`));
        if (!bad) continue;
        good = good.filter(e => e !== bad);
        const c = pending.find(x => x.item === bad.item);
        if (c) { c.action = 'skip'; (c.notes ||= []).push(err); }
      }
    } catch (e: any) {
      for (const c of pending) if (edits.some(x => x.item === c.item)) { c.action = 'skip'; (c.notes ||= []).push(`${pathShown} cannot be edited: ${e.message}`); }
      good = [];
    }
  }
  changes.push(...pending);
  const skipped = new Set(pending.filter(c => c.action === 'skip').map(c => c.item));
  const okEdits = good.filter(e => !skipped.has(e.item));
  const keepRecords = records.filter(r => !skipped.has(r.item));
  if (okEdits.length || keepRecords.length) {
    ops.push({
      item: `mcp:${tool}`, tool,
      run: () => { if (okEdits.length) editLive(path, cur => { const r = ad.mcp.write(cur, okEdits.map(e => ({ name: e.name, native: e.native }))); return r.text; }); },
      backup: okEdits.length ? [{ src: realFile(path), rel: ad.mcp.backupRel }] : [],
      record: mm => { for (const r of keepRecords) r.fn(mm); },
    });
  }
}

/** Desired state of one tool (0.12.0 server: `tools`; older servers: the claude / codex fields). */
export function desiredTool(d: DesiredNode, tool: string): DesiredTool {
  if (d.tools?.[tool]) return { rules: d.tools[tool].rules ?? null, skills: d.tools[tool].skills || [], mcp: d.tools[tool].mcp || [], ...(Array.isArray(d.tools[tool].agents) ? { agents: d.tools[tool].agents } : {}) };
  if (tool === 'claude') return { rules: d.claudeMd, skills: d.skills || [], mcp: [] };
  if (tool === 'codex') return { rules: d.codexMd ?? null, skills: d.codexSkills || [], mcp: [] };
  return { rules: null, skills: [], mcp: [] };
}

/**
 * Codex skills it already gets from ~/.claude/skills: the same content is there, or this deploy writes it. A Claude Code
 * skill that is skipped (conflict, drift) or differs keeps Codex's own copy.
 */
function seenThroughClaude(ctx: NodeCtx, desired: DesiredNode, changes: Change[], codexWant: DesiredSkill[], notes: string[]): Set<string> {
  const claude = new Map(desiredTool(desired, 'claude').skills.map(s => [s.name, s]));
  const names = new Set<string>();
  for (const s of codexWant) {
    if (claude.get(s.name)?.hash !== s.hash) continue;
    const ch = changes.find(c => c.tool === 'claude' && c.item === `${toolMeta('claude').skillPrefix}${s.name}`);
    if (ch?.action === 'skip') continue;
    if (ch?.action === 'create' || ch?.action === 'update' || hashDir(join(ctx.claudeDir, 'skills', s.name)) === s.hash) names.add(s.name);
  }
  const forCodex = new Set(codexWant.map(s => s.name));
  for (const n of claude.keys()) if (!forCodex.has(n)) notes.push(`${n} is excluded from Codex, but Codex still sees it: ~/.agents/skills is a link to ~/.claude/skills`);
  return names;
}

/**
 * Plan for a node: every change Longhall would make, as the panel shows it. `ops` (not returned over RPC) performs it.
 */
export function plan(ctx: NodeCtx, desired0: DesiredNode, opts: PlanOpts = {}): { changes: Change[]; notes: string[]; ops: Op[]; manifest: Manifest } {
  const m = readManifest(ctx);
  const adir = armoryStateDir(ctx);
  const desired: DesiredNode = substitute(desired0, adir);
  const changes: Change[] = [];
  const ops: Op[] = [];
  const notes: string[] = [...(desired.notes || []), ...(desired.errors || []).map(e => `error: ${e}`)];
  const hs = (p: string) => homeShort(ctx.home, p);
  const by = 'longhall';
  const store = readSecrets(secretsPath(ctx));

  // 1. per tool target: rules file, global skills, MCP servers
  for (const ad of ADAPTERS) {
    const t = ad.id;
    const want = desiredTool(desired, t);
    const rec = m.tools[t];
    const n0 = changes.length;
    planUserFile({ ctx, opts, changes, ops, hs, by, item: ad.meta.rulesItem, kind: ad.meta.rulesKind, tool: t, path: ad.rulesPath(ctx), backupRel: ad.rulesBackupRel, want: want.rules, rec: rec.rules, set: (mm, r) => { mm.tools[t].rules = r; } });
    // 0.19.1: one copy per tool - what Codex already reads through the ~/.agents/skills link gets no copy of its own
    const viaClaude = t === 'codex' && enrolledFor(m, 'claude') && codexReadsClaudeSkills(ctx) ? seenThroughClaude(ctx, desired, changes, want.skills, notes) : undefined;
    planSkills({ ctx, opts, changes, ops, hs, prefix: ad.meta.skillPrefix, kind: ad.meta.skillKind, tool: t, dir: ad.skillsDir(ctx), backupRel: ad.skillsBackupRel, want: viaClaude ? want.skills.filter(s => !viaClaude.has(s.name)) : want.skills, recs: rec.skills, get: mm => mm.tools[t].skills, reserved: ad.builtinSkills(ctx), viaClaude });
    planMcp({ ctx, opts, changes, ops, hs, ad, want: want.mcp, recs: rec.mcp, store });
    // 0.27.0: agents (absent field = an older hub: left alone)
    planAgents({ ctx, opts, changes, ops, hs, tool: t, dir: ad.agentsDir(ctx), backupRel: ad.agentsBackupRel, want: want.agents, recs: rec.agents || {}, get: mm => (mm.tools[t].agents ||= {}) });
    if (t !== 'claude' && !enrolledFor(m, t)) for (const c of changes.slice(n0)) if (c.action !== 'none') (c.notes ||= []).push(`this node is not enrolled for ${ad.meta.label} - deploy skips it until the ${ad.meta.label} target is enrolled`);
  }

  // 2. user settings fragments (Claude Code)
  if (inOnly(opts, 'settings')) {
    const path = join(ctx.claudeDir, 'settings.json');
    const cur = readText(path);
    const r = merge(cur, m.settings?.owned || null, desired.settings, opts);
    const show = showEnvKeys(desired.settings, m.settings?.owned || null);
    const c: Change = { item: 'settings', kind: 'settings', path: hs(path), action: r.error ? 'skip' : !r.changed ? 'none' : r.remove ? 'delete' : cur === null ? 'create' : 'update', notes: r.notes, conflicts: r.conflicts, drift: redactDrift(r.drift, show) };
    if (r.error) c.notes = [...(c.notes || []), r.error];
    const before = redactSettingsText(cur, show), after = r.remove ? null : redactSettingsText(r.text, show);
    if (r.changed) { c.before = before; c.after = after; c.diff = unifiedDiff(before || '', after || '', hs(path), 'armory'); c.stats = diffStats(before || '', after || ''); }
    changes.push(c);
    if (!r.error && (r.changed || desired.settings.length || m.settings)) {
      const text = r.text, remove = r.remove, owned = r.owned;
      ops.push({ item: 'settings', run: () => { if (!r.changed) return; if (remove) rmSync(path, { force: true }); else atomicWrite(path, text!); }, backup: r.changed ? [{ src: path, rel: '.claude/settings.json' }] : [], record: mm => { mm.settings = owned.items.length || owned.created.length ? { path, owned, at: nowIso() } : null; } });
    }
  }

  // 3. team delivery: project-local settings for mapped directories (globs expanded on this node)
  const wantProjects = new Map<string, { team: string; items: DesiredItem[]; glob: string }>();
  for (const p of desired.projects) {
    for (const base of baseDirs(p.glob, ctx.home, listDirs)) {
      if (!existsSync(base) || !statSync(base).isDirectory()) { notes.push(`${p.team}: mapped directory ${hs(base)} does not exist on this node - skipped`); continue; }
      const prev = wantProjects.get(base);
      wantProjects.set(base, { team: prev ? `${prev.team},${p.team}` : p.team, items: prev ? [...prev.items, ...p.items] : p.items, glob: p.glob });
    }
  }
  const allBases = new Set([...wantProjects.keys(), ...Object.keys(m.projects)]);
  for (const base of allBases) {
    const item = `project:${base}`;
    if (!inOnly(opts, item)) continue;
    const want = wantProjects.get(base);
    const rec = m.projects[base];
    const path = join(base, '.claude', 'settings.local.json');
    const cur = readText(path);
    const items = want?.items || [];
    const r = merge(cur, rec?.owned || null, items, opts);
    const show = showEnvKeys(items, rec?.owned || null);
    const c: Change = { item, kind: 'project', path: hs(path), team: want?.team || rec?.team, action: r.error ? 'skip' : !r.changed ? 'none' : r.remove ? 'delete' : cur === null ? 'create' : 'update', notes: r.notes, conflicts: r.conflicts, drift: redactDrift(r.drift, show) };
    if (r.error) c.notes = [...(c.notes || []), r.error];
    if (r.changed) { const b = redactSettingsText(cur, show), a = r.remove ? null : redactSettingsText(r.text, show); c.before = b; c.after = a; c.diff = unifiedDiff(b || '', a || '', hs(path), 'armory'); c.stats = diffStats(b || '', a || ''); }
    changes.push(c);
    if (!r.error) {
      const owned = r.owned, team = want?.team || rec?.team || '';
      ops.push({
        item,
        run: () => { if (!r.changed) return; if (r.remove) rmSync(path, { force: true }); else { mkdirSync(join(base, '.claude'), { recursive: true }); atomicWrite(path, r.text!); } },
        backup: r.changed ? [{ src: path, rel: `projects/${base.replace(/[^A-Za-z0-9._-]/g, '_')}/settings.local.json` }] : [],
        record: mm => { if (owned.items.length || owned.created.length) mm.projects[base] = { path, team, owned, at: nowIso() }; else delete mm.projects[base]; },
      });
    }
  }

  // 4. Longhall-owned directories under <stateDir>/armory (team marketplaces, guard scripts)
  const wantDirs = new Map(desired.dirs.map(d => [d.rel, d]));
  const keep = new Set(Array.isArray(desired.keepDirs) ? desired.keepDirs : []);
  for (const rel of new Set([...wantDirs.keys(), ...Object.keys(m.dirs)])) {
    const item = `dir:${rel}`;
    if (!inOnly(opts, item)) continue;
    if (rel.split('/').some(s => s === '..' || s === '')) continue;
    const d = wantDirs.get(rel);
    const dir = join(adir, rel);
    const curFiles = existsSync(dir) ? readDirFiles(dir) : [];
    const curHash = existsSync(dir) ? filesHash(curFiles) : null;
    if (d) {
      const same = curHash === d.hash;
      changes.push({ item, kind: 'dir', path: hs(dir), action: same ? 'none' : curHash ? 'update' : 'create', files: same ? undefined : fileChanges(curFiles, d.files) });
      ops.push({ item, run: () => { if (!same) writeDirFiles(dir, d.files); }, backup: [], record: mm => { mm.dirs[rel] = { hash: d.hash, armory: d.armory, at: nowIso() }; } });
    } else if (keep.has(rel)) {
      // 0.23.0: the armory still has it but cannot deliver it now (errors in the preview): left as it is, record kept
      changes.push({ item, kind: 'dir', path: hs(dir), action: 'none', ...(curHash ? { notes: [KEEP_DIR_NOTE] } : {}) });
    } else {
      changes.push({ item, kind: 'dir', path: hs(dir), action: curHash ? 'delete' : 'none' });
      ops.push({ item, run: () => rmSync(dir, { recursive: true, force: true }), backup: [], record: mm => { delete mm.dirs[rel]; } });
    }
  }

  // 5. 0.24.0: library skills in project checkouts - only when the hub sends the field (absent = never touched)
  if (Array.isArray(desired.libraryProjects)) {
    const lp = planLibraryProjects({ ctx, want: desired.libraryProjects, only: item => inOnly(opts, item), overwriteDrift: !!opts.overwriteDrift, enrolled: t => enrolledFor(m, t), full: !opts.only?.length });
    changes.push(...lp.changes);
    notes.push(...lp.notes);
    if (lp.run) ops.push({ item: 'library-projects', self: true, run: lp.run, backup: lp.backup, record: () => {} });
  }

  return { changes, notes, ops, manifest: m };
}

/** Executes a plan on an enrolled node: backup of every file it changes, then the writes, then the manifest. */
export function apply(ctx: NodeCtx, desired: DesiredNode, opts: PlanOpts & { actor: string }) {
  const p = plan(ctx, desired, opts);
  if (!enrolledAny(p.manifest)) throw new Error(`node ${ctx.name} is not enrolled in the armory - enroll it first (the inventory works without enrolling)`);
  // each tool target is written only when the node is enrolled for that tool
  const allowed = (op: Op) => op.self || enrolledFor(p.manifest, op.tool || 'claude');
  p.ops = p.ops.filter(allowed);
  const placeSkip = (c: Change) => (c.kind === PLACE_KIND && (c.state === 'create' || c.state === 'update' || c.state === 'remove') ? { state: 'skipped' as const, reason: LIB_REASONS.notEnrolled } : {});
  p.changes = p.changes.map(c => (enrolledFor(p.manifest, c.tool || 'claude') || c.action === 'none' ? c : { ...c, action: 'skip' as const, ...placeSkip(c), notes: [...(c.notes || []), `not enrolled for ${toolMeta(c.tool || 'claude').label} - not written`] }));
  const ts = nowIso().replace(/[:.]/g, '-');
  const backupDir = join(armoryStateDir(ctx), 'backups', ts);
  let backedUp = 0;
  for (const op of p.ops) for (const b of op.backup) { if (existsSync(b.src)) { copyIntoBackup(b.src, backupDir, b.rel); backedUp++; } }
  const m = p.manifest;
  for (const op of p.ops) {
    op.run();
    op.record(m);
  }
  const changed = p.changes.filter(c => c.action !== 'none' && c.action !== 'skip');
  m.history.push({ at: nowIso(), by: opts.actor, summary: changed.length ? changed.map(c => `${c.action} ${c.item}`).join(', ') : 'no changes' });
  writeManifest(ctx, m);
  pruneBackups(join(armoryStateDir(ctx), 'backups'), 30);
  return { changes: p.changes, notes: p.notes, applied: changed.length, backupDir: backedUp ? backupDir : null };
}

function pruneBackups(dir: string, keep: number) {
  try {
    const all = readdirSync(dir).sort();
    for (const d of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(dir, d), { recursive: true, force: true });
  } catch {}
}

type DriftItem = { item: string; kind: string; tool?: Tool; path: string; state: 'modified' | 'deleted'; detail?: any; current?: string | null; written?: string | null; layers?: LayerRange[] };

/** Drift of everything Longhall manages on the node (read-only). */
export function status(ctx: NodeCtx) {
  const m = readManifest(ctx);
  const drift: DriftItem[] = [];
  const hs = (p: string) => homeShort(ctx.home, p);
  const tools: Record<string, any> = {};
  for (const ad of ADAPTERS) {
    const t = ad.id;
    const r = m.tools[t];
    if (r.rules) {
      const cur = readText(r.rules.path);
      if (cur === null || sha256(cur) !== r.rules.hash) drift.push({ item: ad.meta.rulesItem, kind: ad.meta.rulesKind, tool: t, path: hs(r.rules.path), state: cur === null ? 'deleted' : 'modified', current: cur, written: r.rules.content, layers: r.rules.layers });
    }
    for (const [name, rec] of Object.entries(r.skills)) {
      const dir = join(ad.skillsDir(ctx), name);
      const h = hashDir(dir);
      if (h !== rec.hash) drift.push({ item: `${ad.meta.skillPrefix}${name}`, kind: ad.meta.skillKind, tool: t, path: hs(dir), state: h === null ? 'deleted' : 'modified', detail: { armory: rec.armory } });
    }
    for (const [name, rec] of Object.entries(r.agents || {})) {
      if (!AGENT_NAME.test(name)) continue;
      const file = join(ad.agentsDir(ctx), agentFileName(t, name));
      let cur: string | null = null;
      try { if (statSync(file).isFile()) cur = readText(file); } catch {}
      if (cur === null || sha256(cur) !== rec.contentHash) drift.push({ item: agentItem(t, name), kind: AGENT_ITEM_KIND[t], tool: t, path: hs(file), state: cur === null ? 'deleted' : 'modified', detail: { armory: rec.armory, name, tool: t } });
    }
    if (Object.keys(r.mcp).length) {
      const path = ad.mcp.path(ctx);
      const parsed = ad.mcp.read(readText(realFile(path)));
      for (const [name, rec] of Object.entries(r.mcp)) {
        const cur = parsed.servers[name];
        if (!parsed.ok) { drift.push({ item: mcpItem(t, name), kind: 'mcp', tool: t, path: hs(path), state: 'modified', detail: { armory: rec.armory, tool: t, name, error: parsed.error } }); continue; }
        if (cur === undefined) drift.push({ item: mcpItem(t, name), kind: 'mcp', tool: t, path: hs(path), state: 'deleted', detail: { armory: rec.armory, tool: t, name } });
        else if (mcpHash(t, cur, rec.shape) !== rec.hash) drift.push({ item: mcpItem(t, name), kind: 'mcp', tool: t, path: hs(path), state: 'modified', detail: { armory: rec.armory, tool: t, name } });
      }
    }
    tools[t] = {
      enrolled: r.enrolled,
      rules: r.rules ? { path: hs(r.rules.path), at: r.rules.at, hash: r.rules.hash, layers: r.rules.layers } : null,
      skills: r.skills,
      agents: r.agents || {},
      mcp: Object.fromEntries(Object.entries(r.mcp).map(([n, x]) => [n, { armory: x.armory, at: x.at, preexisting: !!x.preexisting, takenOver: !!x.takenOver }])),
      dir: hs(ad.home(ctx)),
    };
  }
  // 0.11 shape of the Codex entry
  tools.codex.agentsMd = tools.codex.rules;
  const sdrift = (path: string, owned: OwnedState, item: string, kind: string) => {
    const p = parseSettings(readText(path));
    if (!p.ok) { drift.push({ item, kind, path: hs(path), state: 'modified', detail: { error: p.error } }); return; }
    const d = driftOf(p.value, owned);
    const show = showEnvKeys([], owned);
    if (d.length) drift.push({ item, kind, path: hs(path), state: 'modified', detail: { items: redactDrift(d, show) } });
  };
  if (m.settings) sdrift(m.settings.path, m.settings.owned, 'settings', 'settings');
  for (const [base, rec] of Object.entries(m.projects)) sdrift(rec.path, rec.owned, `project:${base}`, 'project');
  // 0.24.0: library skills Longhall wrote into project checkouts (projects-library.json)
  for (const d of libraryDrift(ctx)) drift.push(d);
  const c = m.tools.claude;
  return {
    node: ctx.name, enrolled: c.enrolled, at: nowIso(),
    tools,
    managed: { claudeMd: c.rules ? { path: hs(c.rules.path), at: c.rules.at, hash: c.rules.hash, layers: c.rules.layers } : null, skills: c.skills, settings: m.settings ? { path: hs(m.settings.path), items: m.settings.owned.items.map(i => ({ label: itemLabel(i.path[0] === 'env' ? { ...i, value: REDACTED } : i), from: i.from, added: i.added })), at: m.settings.at } : null, projects: Object.fromEntries(Object.entries(m.projects).map(([k, v]) => [k, { path: hs(v.path), team: v.team, items: v.owned.items.length, at: v.at }])), dirs: m.dirs },
    drift,
    history: m.history.slice(-20),
  };
}

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Read-only file access for accept/adopt: a global skill's files, a rules file, or unredacted settings drift. */
/**
 * Removes an UNMANAGED skill of one tool from the node (0.17.0, the user's explicit "Remove from machine" in the panel):
 * the directory moves into the armory backups (never deleted), the manifest and history record it. A skill Longhall
 * delivered is refused - it leaves through the node's skill list and a deploy - and so is a built-in skill of the tool.
 */
export function removeSkill(ctx: NodeCtx, p: { tool?: string; name?: string; actor?: string }) {
  const tool = p.tool || 'claude';
  if (!isToolId(tool)) throw new Error(`tool: ${TOOL_IDS.join(' | ')}`);
  const ad = adapter(tool);
  const name = p.name;
  if (!name || !SKILL_NAME.test(name) || ad.builtinSkills(ctx).includes(name)) throw new Error(`name: a ${ad.meta.label} skill directory name (not a built-in one)`);
  const m = readManifest(ctx);
  if (m.tools[tool]?.skills?.[name]) throw new Error(`${name} is delivered by Longhall - turn the machine off for it in Armory > Skills and deploy instead`);
  const dir = join(ad.skillsDir(ctx), name);
  if (!existsSync(dir)) throw new Error(`no skill ${name} in ${ad.meta.skillsDir}`);
  const ts = nowIso().replace(/[:.]/g, '-');
  const backupDir = join(armoryStateDir(ctx), 'backups', ts);
  copyIntoBackup(dir, backupDir, `${ad.skillsBackupRel}/${name}`);
  rmSync(dir, { recursive: true, force: true });
  m.history.push({ at: nowIso(), by: p.actor || 'panel', summary: `removed unmanaged ${ad.meta.label} skill ${name} (backup ${homeShort(ctx.home, backupDir)})` });
  writeManifest(ctx, m);
  return { ok: true, tool, name, path: homeShort(ctx.home, dir), backup: homeShort(ctx.home, join(backupDir, ad.skillsBackupRel, name)) };
}

export function nodeFiles(ctx: NodeCtx, p: { kind: string; name?: string; tool?: string; path?: string }): any {
  const skillOf = (ad: NodeToolAdapter, name: string | undefined, kind: string) => {
    if (!name || !SKILL_NAME.test(name) || ad.builtinSkills(ctx).includes(name)) throw new Error(`name: a ${ad.meta.label} skill directory name (not a built-in one)`);
    const dir = join(ad.skillsDir(ctx), name);
    if (!existsSync(join(dir, 'SKILL.md'))) throw new Error(`no skill ${name} in ${ad.meta.skillsDir}`);
    const files = readDirFiles(dir);
    return { kind, tool: ad.id, name, path: homeShort(ctx.home, dir), hash: filesHash(files), files };
  };
  const rulesOf = (ad: NodeToolAdapter, kind: string) => { const path = ad.rulesPath(ctx); return { kind, tool: ad.id, path: homeShort(ctx.home, path), content: readText(path) }; };
  if (p.kind === 'skillAt') {
    // 0.17.0: read-only view of any skill the inventory lists (project .claude/skills, plugins, tool dirs) - only a
    // directory with SKILL.md inside HOME under a dot-folder of an agent tool; returns SKILL.md and the file names
    const dir = realpathSync(String((p as any).path || ''));
    const home = existsSync(ctx.home) ? realpathSync(ctx.home) : ctx.home;
    if (!dir.startsWith(home + '/') || !/\/\.(claude|codex|gemini|agents)\//.test(dir + '/') || !existsSync(join(dir, 'SKILL.md'))) throw new Error('path: a skill directory (with SKILL.md) of an agent tool inside the home directory');
    const files = readDirFiles(dir);
    return { kind: 'skillAt', path: homeShort(home, dir), files: files.map(f => f.path), skillMd: readText(join(dir, 'SKILL.md')) };
  }
  if (p.kind === 'agent') {
    // 0.27.0: one agent file of a tool's user agents folder (read-only; accept drift, adopt). For Claude Code the file
    // is the canon AGENT.md itself, so `files` and `hash` (the library hash) come with it.
    const tool = p.tool || 'claude';
    if (!isToolId(tool)) throw new Error(`tool: ${TOOL_IDS.join(' | ')}`);
    const ad = adapter(tool);
    if (!p.name || !AGENT_NAME.test(p.name)) throw new Error(`name: an agent name (letters, digits, . _ -)`);
    const file = join(ad.agentsDir(ctx), agentFileName(tool, p.name));
    let content: string | null = null;
    try { if (statSync(file).isFile()) content = readText(file); } catch {}
    if (content === null) throw new Error(`no agent ${p.name} in ${AGENT_DIRS[tool].user}`);
    return { kind: 'agent', tool, name: p.name, path: homeShort(ctx.home, file), content, contentHash: sha256(content), ...(tool === 'claude' ? { files: agentCanonFiles(content), hash: filesHash(agentCanonFiles(content)) } : {}) };
  }
  if (p.kind === 'agentAt') {
    // 0.27.0: read-only view of any agent file the inventory lists (user, project and plugin agents folders) - only a
    // .md or .toml file inside HOME in an agents folder under a dot-folder of an agent tool
    const file = realpathSync(String((p as any).path || ''));
    const home = existsSync(ctx.home) ? realpathSync(ctx.home) : ctx.home;
    if (!file.startsWith(home + '/') || !/\/\.(claude|codex|gemini|agents)\//.test(file) || !/\/agents\/[^/]+\.(md|toml)$/.test(file) || !statSync(file).isFile()) throw new Error('path: an agent file (.md or .toml in an agents folder) of an agent tool inside the home directory');
    const content = readText(file) || '';
    return { kind: 'agentAt', path: homeShort(home, file), content, contentHash: sha256(content) };
  }
  if (p.kind === 'skill') return skillOf(adapter('claude'), p.name, 'skill');
  if (p.kind === 'codexSkill') return skillOf(adapter('codex'), p.name, 'codexSkill');
  if (p.kind === 'claudeMd') return rulesOf(adapter('claude'), 'claudeMd');
  if (p.kind === 'codexMd') return rulesOf(adapter('codex'), 'codexMd');
  if (p.kind === 'toolSkill' || p.kind === 'toolRules') {
    if (!isToolId(p.tool)) throw new Error(`tool: ${TOOL_IDS.join(' | ')}`);
    return p.kind === 'toolSkill' ? skillOf(adapter(p.tool), p.name, 'toolSkill') : rulesOf(adapter(p.tool), 'toolRules');
  }
  if (p.kind === 'settingsDrift') {
    // unredacted drift of owned settings items - only for "accept into canon" (written back into the armory fragment)
    const m = readManifest(ctx);
    const out: { item: string; items: Drift[] }[] = [];
    const one = (path: string, owned: OwnedState, item: string) => { const ps = parseSettings(readText(path)); if (ps.ok) out.push({ item, items: driftOf(ps.value, owned) }); };
    if (m.settings) one(m.settings.path, m.settings.owned, 'settings');
    for (const [base, rec] of Object.entries(m.projects)) one(rec.path, rec.owned, `project:${base}`);
    return { kind: 'settingsDrift', drift: out };
  }
  throw new Error('kind: skill | claudeMd | settingsDrift | codexMd | codexSkill | toolSkill | toolRules | agent | agentAt');
}

export { expandHomeWith, parseMcpItem, TOOL_META };
