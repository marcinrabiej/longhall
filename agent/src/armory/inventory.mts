// Inventory of a node's Claude Code setup - ALWAYS READ-ONLY (works without any armory and never writes):
// user CLAUDE.md with resolved @imports, ~/.codex/AGENTS.md, skills by scope (global, per project, plugins, Longhall
// roles, claude.ai), MCP servers (user / project / local, redacted), settings files (redacted), permission rules.
import { readFileSync, existsSync, readdirSync, statSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { join, dirname, resolve, isAbsolute, basename } from 'node:path';
import { sha256, frontmatter, expandHomeWith } from './util.mjs';
import { hashDir, readText } from './fsops.mjs';
import { redactMcp, redactSettings, redactString, redactToml } from './redact.mjs';
import { RESERVED_CODEX_SKILLS } from './model.mjs';
import { ADAPTERS } from './tools/index.mjs';
import { codexReadsClaudeSkills } from './tools/codex.mjs';
import { realFile } from './tools/adapter.mjs';
import { toCanon, canonKey } from './mcpcanon.mjs';
import { readSecrets } from './secrets.mjs';
import { AGENT_DIRS, agentFileName, projectAgentDir } from './agentfmt.mjs';
import { readOwnership } from './libproj.mjs';
import type { ToolId } from './toolmeta.mjs';

export interface NodeCtx {
  name: string;
  home: string;
  claudeDir: string;
  stateDir: string;
  rolesDir: string | null;
  directories: string[];
  /** Codex home (default ~/.codex) */
  codexDir?: string;
  /** Antigravity / Gemini home (default ~/.gemini) */
  geminiDir?: string;
  /** Claude Code user config with the user-scope MCP servers (default ~/.claude.json) */
  claudeJson?: string;
  /** node-local secret store (default ~/.config/longhall/secrets.env) */
  secretsFile?: string;
  /** environment for ${env:NAME} (default process.env; tests) */
  env?: Record<string, string | undefined>;
  /** where to look for the Antigravity app bundle (tests) */
  antigravityApps?: string[];
  agyBins?: string[];
}

export interface ImportNode { ref: string; path: string; exists: boolean; symlink: string | null; hash: string | null; content: string | null; imports: ImportNode[]; error?: string }

const MAX_DEPTH = 5;

/** `@path` imports outside code spans and fenced blocks (Claude Code memory import syntax). */
export function findImports(text: string): string[] {
  const out: string[] = [];
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const noCode = line.replace(/`[^`]*`/g, ' ');
    const re = /(^|\s)@((?:~\/|\/|\.{1,2}\/)?[A-Za-z0-9_.~\-/]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(noCode))) {
      const ref = m[2].replace(/[.,;:)]+$/, '');
      if (ref.includes('/') || /\.[A-Za-z0-9]+$/.test(ref)) out.push(ref);
    }
  }
  return out;
}

function resolveRef(ref: string, fromFile: string, home: string): string {
  if (ref.startsWith('~/')) return expandHomeWith(home, ref);
  if (isAbsolute(ref)) return ref;
  return resolve(dirname(fromFile), ref);
}

export function importTree(file: string, home: string, depth = 0, seen = new Set<string>()): ImportNode[] {
  const text = readText(file);
  if (text === null || depth >= MAX_DEPTH) return [];
  const out: ImportNode[] = [];
  for (const ref of findImports(text)) {
    const p = resolveRef(ref, file, home);
    let symlink: string | null = null;
    try { if (lstatSync(p).isSymbolicLink()) symlink = readlinkSync(p); } catch {}
    const content = readText(p);
    if (content === null) { out.push({ ref, path: p, exists: false, symlink, hash: null, content: null, imports: [] }); continue; }
    const real = (() => { try { return realpathSync(p); } catch { return p; } })();
    if (seen.has(real)) { out.push({ ref, path: p, exists: true, symlink, hash: sha256(content), content: null, imports: [], error: 'circular import' }); continue; }
    const s2 = new Set(seen); s2.add(real);
    out.push({ ref, path: p, exists: true, symlink, hash: sha256(content), content, imports: importTree(p, home, depth + 1, s2) });
  }
  return out;
}

/** What Claude Code effectively loads: the file with every import line replaced by the imported content (recursively). */
export function effectiveText(text: string, imports: ImportNode[]): string {
  const byRef = new Map(imports.map(i => [i.ref, i]));
  const used = new Set<string>();
  const lines = text.split('\n').map(line => {
    const m = /^\s*@(\S+)\s*$/.exec(line);
    const imp = m ? byRef.get(m[1].replace(/[.,;:)]+$/, '')) : undefined;
    if (imp && imp.content !== null) { used.add(imp.ref); return effectiveText(imp.content, imp.imports).replace(/\n$/, ''); }
    return line;
  });
  let out = lines.join('\n');
  for (const imp of imports) if (!used.has(imp.ref) && imp.content !== null) out += `\n\n${effectiveText(imp.content, imp.imports)}`;
  return out;
}

export interface SkillEntry {
  name: string;
  scope: 'global' | 'project' | 'plugin' | 'role' | 'claude.ai';
  project?: string; plugin?: string; pluginScope?: string;
  path: string | null;
  description: string | null;
  hash: string | null;
  managed?: boolean;
  adoptable?: boolean;
  source?: string;
}

function skillsIn(dir: string, scope: SkillEntry['scope'], extra: Partial<SkillEntry> = {}): SkillEntry[] {
  const out: SkillEntry[] = [];
  let names: string[] = [];
  try { names = readdirSync(dir).sort(); } catch { return out; }
  for (const n of names) {
    if (n.startsWith('.') || n === 'synced') continue;
    const p = join(dir, n);
    const md = join(p, 'SKILL.md');
    if (!existsSync(md)) continue;
    const fm = frontmatter(readText(md) || '');
    out.push({ name: fm.name || n, scope, path: p, description: fm.description ? fm.description.slice(0, 300) : null, hash: hashDir(p), ...extra });
  }
  return out;
}

function readJson(p: string): any { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } }

/** 0.27.0: one agent (custom subagent) file the inventory found: a tool's user folder, a project folder or a plugin. */
export interface AgentEntry { name: string; description: string | null; tool: ToolId; scope: 'global' | 'project' | 'plugin'; path: string; project?: string; plugin?: string; managed: boolean }

/** Agent files (<name>.md or .toml) in one folder: real files only, the description from the frontmatter or TOML. */
function agentsIn(dir: string, tool: ToolId, scope: AgentEntry['scope'], managed: (name: string) => boolean, extra: Partial<AgentEntry> = {}): AgentEntry[] {
  const out: AgentEntry[] = [];
  const ext = AGENT_DIRS[tool].ext;
  let names: string[] = [];
  try { names = readdirSync(dir).sort(); } catch { return out; }
  for (const f of names) {
    if (f.startsWith('.') || !f.endsWith(ext)) continue;
    const p = join(dir, f);
    try { const st = statSync(p); if (!st.isFile() || st.size > 1 << 20) continue; } catch { continue; }
    const text = readText(p) || '';
    const name = f.slice(0, -ext.length);
    let description: string | null = null;
    if (ext === '.toml') { const m = /^description\s*=\s*"((?:[^"\\]|\\.)*)"/m.exec(text); if (m) { try { description = JSON.parse(`"${m[1]}"`); } catch { description = m[1]; } } }
    else description = frontmatter(text).description || null;
    out.push({ name, description: description ? description.slice(0, 300) : null, tool, scope, path: p, ...extra, managed: managed(name) });
  }
  return out;
}

export function knownProjects(ctx: NodeCtx, claudeJson: any): { path: string; configured: boolean }[] {
  const seen = new Map<string, boolean>();
  for (const d of ctx.directories) seen.set(d.replace(/\/+$/, ''), true);
  for (const p of Object.keys(claudeJson?.projects || {})) {
    const c = p.replace(/\/+$/, '');
    if (!seen.has(c)) seen.set(c, false);
  }
  const out: { path: string; configured: boolean }[] = [];
  for (const [path, configured] of seen) {
    if (out.length >= 400) break;
    try { if (!statSync(path).isDirectory()) continue; } catch { continue; }
    out.push({ path, configured });
  }
  return out.sort((a, b) => Number(b.configured) - Number(a.configured) || a.path.localeCompare(b.path));
}

export interface PermissionRule { rule: string; kind: 'allow' | 'deny' | 'ask'; scope: 'user' | 'project' | 'local'; project: string | null; path: string; redacted?: boolean }
export interface SettingsEntry { scope: 'user' | 'project' | 'local'; project: string | null; path: string; exists: boolean; hash: string | null; data: any; error?: string }

function settingsEntry(path: string, scope: SettingsEntry['scope'], project: string | null): SettingsEntry | null {
  const t = readText(path);
  if (t === null) return scope === 'user' ? { scope, project, path, exists: false, hash: null, data: null } : null;
  try { return { scope, project, path, exists: true, hash: sha256(t), data: redactSettings(JSON.parse(t)) }; }
  catch (e: any) { return { scope, project, path, exists: true, hash: sha256(t), data: null, error: `invalid JSON: ${e.message}` }; }
}

function rulesOf(path: string, scope: PermissionRule['scope'], project: string | null): PermissionRule[] {
  const j = readJson(path);
  const out: PermissionRule[] = [];
  for (const kind of ['allow', 'deny', 'ask'] as const) for (const r of j?.permissions?.[kind] || []) {
    if (typeof r !== 'string') continue;
    // "allow always" rules can capture whole command lines, credentials included: never show those
    const safe = redactString(r);
    out.push({ rule: safe, kind, scope, project, path, ...(safe !== r ? { redacted: true } : {}) });
  }
  return out;
}

/**
 * Read-only inventory of the Codex home: skills (managed by Longhall, built-in, or unmanaged), config.toml with every
 * value that could be a secret redacted (auth.json is never read), rules files, and the presence of the thread store.
 */
export function codexInventory(dir: string, cman: any) {
  const exists = existsSync(dir);
  const managed = cman?.skills || {};
  const skills: any[] = [];
  let names: string[] = [];
  try { names = readdirSync(join(dir, 'skills')).sort(); } catch {}
  for (const n of names) {
    const p = join(dir, 'skills', n);
    try { if (!statSync(p).isDirectory()) continue; } catch { continue; }
    const builtin = RESERVED_CODEX_SKILLS.includes(n);
    if (builtin && n === '.system') {
      let sys: string[] = [];
      try { sys = readdirSync(p).filter(x => existsSync(join(p, x, 'SKILL.md'))).sort(); } catch {}
      for (const x of sys) skills.push({ name: x, path: join(p, x), description: frontmatter(readText(join(p, x, 'SKILL.md')) || '').description?.slice(0, 300) || null, hash: null, builtin: true, managed: false, adoptable: false });
      continue;
    }
    const md = join(p, 'SKILL.md');
    if (!existsSync(md)) continue;
    const fm = frontmatter(readText(md) || '');
    skills.push({ name: n, path: p, description: fm.description ? fm.description.slice(0, 300) : null, hash: hashDir(p), builtin, managed: !!managed[n], adoptable: !builtin && !managed[n] });
  }
  const cfgPath = join(dir, 'config.toml');
  const cfgText = readText(cfgPath);
  const config = cfgText === null ? { path: cfgPath, exists: false, redacted: null, sections: [], keys: 0 } : { path: cfgPath, exists: true, ...(() => { const r = redactToml(cfgText); return { redacted: r.text, sections: r.sections, keys: r.keys }; })() };
  const rules: { path: string; lines: number }[] = [];
  try { for (const f of readdirSync(join(dir, 'rules')).sort()) { const t = readText(join(dir, 'rules', f)); if (t !== null) rules.push({ path: join(dir, 'rules', f), lines: t.split('\n').filter(Boolean).length }); } } catch {}
  return {
    home: dir, exists, skills, config, rules,
    sessions: existsSync(join(dir, 'sessions')), authFile: existsSync(join(dir, 'auth.json')),
    enrolled: !!cman?.enrolled, enrolledAt: cman?.enrolled?.at || null,
    note: 'Read-only. config.toml values that could be secrets are redacted; auth.json is never read. config.toml is not managed by Longhall yet.',
  };
}

/**
 * Every tool's setup through its adapter (0.12.0, read-only): detection, rules file, global skills (managed, built-in
 * or adoptable), user-scope MCP servers (redacted, with `sameAs` = whether the same name has the same definition in
 * the other tools, compared on the node), project-scoped MCP configs (read-only) and adapter extras.
 */
export function toolInventory(ctx: NodeCtx, manifest: any, projects: string[]) {
  const out: Record<string, any> = {};
  const keys: Record<string, Record<string, string>> = {};
  for (const ad of ADAPTERS) {
    const rec = manifest?.tools?.[ad.id] || null;
    const det = ad.detect(ctx);
    const rp = ad.rulesPath(ctx);
    const rt = readText(rp);
    const builtin = new Set(ad.builtinSkills(ctx));
    const skills: any[] = [];
    let names: string[] = [];
    try { names = readdirSync(ad.skillsDir(ctx)).sort(); } catch {}
    for (const n of names) {
      const p = join(ad.skillsDir(ctx), n);
      try { if (!statSync(p).isDirectory()) continue; } catch { continue; }
      if (builtin.has(n)) { skills.push({ name: n, path: p, description: null, hash: null, builtin: true, managed: false, adoptable: false }); continue; }
      if (!existsSync(join(p, 'SKILL.md'))) continue;
      const fm = frontmatter(readText(join(p, 'SKILL.md')) || '');
      skills.push({ name: n, path: p, description: fm.description ? fm.description.slice(0, 300) : null, hash: hashDir(p), builtin: false, managed: !!rec?.skills?.[n], adoptable: !rec?.skills?.[n] });
    }
    // 0.19.1: skills Codex reads through the ~/.agents/skills link count as present
    if (ad.id === 'codex' && codexReadsClaudeSkills(ctx)) {
      const have = new Set(skills.map(s => s.name));
      const root = join(ctx.claudeDir, 'skills');
      let viaNames: string[] = [];
      try { viaNames = readdirSync(root).sort(); } catch {}
      for (const n of viaNames) {
        const p = join(root, n);
        if (have.has(n) || builtin.has(n) || !existsSync(join(p, 'SKILL.md'))) continue;
        const fm = frontmatter(readText(join(p, 'SKILL.md')) || '');
        skills.push({ name: n, path: p, description: fm.description ? fm.description.slice(0, 300) : null, hash: hashDir(p), builtin: false, managed: !!manifest?.tools?.claude?.skills?.[n], adoptable: false, via: '~/.agents/skills' });
      }
    }
    const mp = ad.mcp.path(ctx);
    const mt = readText(realFile(mp));
    const parsed = ad.mcp.read(mt);
    keys[ad.id] = {};
    const servers = Object.entries<any>(parsed.servers).map(([n, c]) => {
      const canon = toCanon(ad.id, c);
      keys[ad.id][n] = canonKey(canon.server);
      return { ...redactMcp(n, canon.server), native: ad.id, overrides: Object.keys(canon.overrides), managed: !!rec?.mcp?.[n], preexisting: !!rec?.mcp?.[n]?.preexisting };
    });
    out[ad.id] = {
      id: ad.id, label: ad.meta.label, detected: det, enrolled: !!rec?.enrolled, enrolledAt: rec?.enrolled?.at || null,
      rules: { path: rp, exists: rt !== null, hash: rt !== null ? sha256(rt) : null, managed: rec?.rules ? { at: rec.rules.at, drift: rt === null ? 'deleted' : sha256(rt) !== rec.rules.hash ? 'modified' : null } : null },
      skillsDir: ad.skillsDir(ctx), skills,
      mcp: { path: mp, exists: mt !== null, ok: parsed.ok, error: parsed.error || null, servers },
      projectMcp: ad.projectMcp(ctx, projects).map(x => ({ project: x.project, path: x.path, error: x.error || null, servers: Object.entries<any>(x.servers).map(([n, c]) => redactMcp(n, toCanon(ad.id, c).server)) })),
      extra: ad.inventoryExtra(ctx),
    };
  }
  for (const [t, ks] of Object.entries(keys)) for (const s of out[t].mcp.servers) {
    s.sameAs = {};
    for (const [t2, ks2] of Object.entries(keys)) if (t2 !== t && ks2[s.name] !== undefined) s.sameAs[t2] = ks2[s.name] === ks[s.name];
  }
  return out;
}

export function buildInventory(ctx: NodeCtx, opts: { manifest?: any } = {}) {
  const t0 = Date.now();
  const home = ctx.home;
  const claudeJson = readJson(join(home, '.claude.json')) || {};
  const manifest = opts.manifest || null;

  // user-level instructions
  const cmPath = join(ctx.claudeDir, 'CLAUDE.md');
  const cmText = readText(cmPath);
  const imports = cmText !== null ? importTree(cmPath, home) : [];
  const claudeMd = {
    path: cmPath, exists: cmText !== null, content: cmText, hash: cmText !== null ? sha256(cmText) : null, imports,
    effective: cmText !== null ? effectiveText(cmText, imports) : null,
    effectiveHash: cmText !== null ? sha256(effectiveText(cmText, imports)) : null,
    managed: manifest?.claudeMd ? { hash: manifest.claudeMd.hash, at: manifest.claudeMd.at, drift: cmText === null ? 'deleted' : sha256(cmText) !== manifest.claudeMd.hash ? 'modified' : null } : null,
  };
  const codexDir = ctx.codexDir || join(home, '.codex');
  const agPath = join(codexDir, 'AGENTS.md');
  const agText = readText(agPath);
  const cman = manifest?.codex || null;
  const codexAgentsMd = {
    path: agPath, exists: agText !== null, content: agText, hash: agText !== null ? sha256(agText) : null,
    managed: cman?.agentsMd ? { hash: cman.agentsMd.hash, at: cman.agentsMd.at, drift: agText === null ? 'deleted' : sha256(agText) !== cman.agentsMd.hash ? 'modified' : null } : null,
    note: cman?.enrolled ? 'managed by Longhall from the armory layers (Codex target)' : 'not managed: enroll the Codex target of this node (Armory > Layers) to generate it from the armory layers',
  };
  const codex = codexInventory(codexDir, cman);

  const projects = knownProjects(ctx, claudeJson);
  const managedSkills = manifest?.skills || {};

  // skills by scope
  const skills: SkillEntry[] = [];
  for (const s of skillsIn(join(ctx.claudeDir, 'skills'), 'global')) {
    const dirName = basename(s.path!);
    const m = managedSkills[dirName];
    skills.push({ ...s, name: dirName, managed: !!m, adoptable: !m });
  }
  // a session started in the home directory has ~/.claude as its project dir: those skills and settings.json ARE the
  // user scope, so the home "project" contributes only its settings.local.json
  const isHome = (p: string) => p.replace(/\/+$/, '') === home.replace(/\/+$/, '');
  for (const p of projects) if (!isHome(p.path)) skills.push(...skillsIn(join(p.path, '.claude', 'skills'), 'project', { project: p.path }));
  const installed = readJson(join(ctx.claudeDir, 'plugins', 'installed_plugins.json'));
  const seenPluginPaths = new Set<string>();
  for (const [id, entries] of Object.entries<any>(installed?.plugins || {})) {
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!e?.installPath || seenPluginPaths.has(`${id}\0${e.installPath}\0${e.projectPath || ''}`)) continue;
      seenPluginPaths.add(`${id}\0${e.installPath}\0${e.projectPath || ''}`);
      skills.push(...skillsIn(join(e.installPath, 'skills'), 'plugin', { plugin: id, pluginScope: e.scope || null, project: e.projectPath || undefined }));
    }
  }
  if (ctx.rolesDir) {
    let roles: string[] = [];
    try { roles = readdirSync(ctx.rolesDir); } catch {}
    for (const r of roles.sort()) skills.push(...skillsIn(join(ctx.rolesDir, r, 'skills'), 'role', { plugin: r }));
  }
  // claude.ai skills: synced by Claude Code into ~/.claude/skills/synced/<org>_<user>/ with a manifest.json
  const claudeAi = { detected: false, note: '', count: 0 };
  try {
    for (const d of readdirSync(join(ctx.claudeDir, 'skills', 'synced'))) {
      const man = readJson(join(ctx.claudeDir, 'skills', 'synced', d, 'manifest.json'));
      if (!man?.skills) continue;
      claudeAi.detected = true;
      for (const s of man.skills) {
        claudeAi.count++;
        skills.push({ name: s.name || s.skillId, scope: 'claude.ai', path: join(ctx.claudeDir, 'skills', 'synced', d, s.skillId || s.name), description: typeof s.description === 'string' ? s.description.slice(0, 300) : null, hash: null, source: s.source || null, adoptable: false });
      }
    }
  } catch {}
  claudeAi.note = claudeAi.detected
    ? 'claude.ai skills synced by Claude Code (~/.claude/skills/synced); read-only, managed on claude.ai, never adopted or written by Longhall.'
    : 'No synced claude.ai skills on this node (Claude Code keeps them in ~/.claude/skills/synced when syncClaudeAiSkills is on).';

  // MCP servers (redacted)
  const mcp: any[] = [];
  for (const [n, c] of Object.entries<any>(claudeJson.mcpServers || {})) mcp.push({ ...redactMcp(n, c), scope: 'user', project: null });
  for (const p of projects) {
    const pj = readJson(join(p.path, '.mcp.json'));
    for (const [n, c] of Object.entries<any>(pj?.mcpServers || {})) mcp.push({ ...redactMcp(n, c), scope: 'project', project: p.path });
    for (const [n, c] of Object.entries<any>(claudeJson.projects?.[p.path]?.mcpServers || {})) mcp.push({ ...redactMcp(n, c), scope: 'local', project: p.path });
  }

  // settings files and permission rules
  const settings: SettingsEntry[] = [];
  const permissions: PermissionRule[] = [];
  const userSettings = join(ctx.claudeDir, 'settings.json');
  const us = settingsEntry(userSettings, 'user', null);
  if (us) settings.push(us);
  permissions.push(...rulesOf(userSettings, 'user', null));
  for (const p of projects) {
    for (const [file, scope] of [['settings.json', 'project'], ['settings.local.json', 'local']] as const) {
      if (scope === 'project' && isHome(p.path)) continue;
      const path = join(p.path, '.claude', file);
      const e = settingsEntry(path, scope, p.path);
      if (e) { settings.push(e); permissions.push(...rulesOf(path, scope, p.path)); }
    }
  }
  // ~/.claude/settings.local.json is the local settings of a session started in the home directory
  if (!projects.some(p => p.path === home)) {
    const path = join(ctx.claudeDir, 'settings.local.json');
    const e = settingsEntry(path, 'local', home);
    if (e) { settings.push(e); permissions.push(...rulesOf(path, 'local', home)); }
  }

  // 0.27.0: agents - every tool's user folder, the project agents folders, Claude Code plugins
  const agents: AgentEntry[] = [];
  for (const ad of ADAPTERS) agents.push(...agentsIn(ad.agentsDir(ctx), ad.id, 'global', n => !!manifest?.tools?.[ad.id]?.agents?.[n]));
  const own = readOwnership(ctx) || {};
  for (const p of projects) {
    if (isHome(p.path)) continue;
    let real = p.path;
    try { real = realpathSync(p.path); } catch {}
    for (const t of ['claude', 'codex', 'antigravity'] as ToolId[]) agents.push(...agentsIn(join(p.path, projectAgentDir(t)), t, 'project', n => own[real]?.[`${projectAgentDir(t)}/${agentFileName(t, n)}`]?.kind === 'agent', { project: p.path }));
  }
  const seenAgentPlugins = new Set<string>();
  for (const [id, entries] of Object.entries<any>(installed?.plugins || {})) {
    for (const e of Array.isArray(entries) ? entries : []) if (e?.installPath && !seenAgentPlugins.has(`${id}\0${e.installPath}\0${e.projectPath || ''}`) && seenAgentPlugins.add(`${id}\0${e.installPath}\0${e.projectPath || ''}`)) agents.push(...agentsIn(join(e.installPath, 'agents'), 'claude', 'plugin', () => false, { plugin: id, ...(e.projectPath ? { project: e.projectPath } : {}) }));
  }

  const tools = toolInventory(ctx, manifest, projects.map(p => p.path));
  const st = readSecrets(ctx.secretsFile || join(home, '.config', 'longhall', 'secrets.env'));
  const secrets = { path: st.path, exists: st.exists, ok: st.ok, error: st.error || null, names: Object.keys(st.values).sort(), note: 'Names only - secret values never leave the node.' };
  return {
    node: ctx.name, home, at: new Date().toISOString(), tookMs: Date.now() - t0,
    claudeMd, codexAgentsMd, codex, tools, secrets,
    skills, claudeAi, mcp, settings, permissions, agents,
    projects: projects.map(p => ({ ...p, hasClaudeDir: existsSync(join(p.path, '.claude')) })),
    managed: manifest ? { enrolled: !!manifest.enrolled, enrolledAt: manifest.enrolled?.at || null, skills: Object.keys(managedSkills), claudeMd: !!manifest.claudeMd, settings: (manifest.settings?.owned?.items || []).length, projects: Object.keys(manifest.projects || {}) } : { enrolled: false, enrolledAt: null, skills: [], claudeMd: false, settings: 0, projects: [] },
  };
}
