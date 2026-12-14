// The launch adapter records the files it offers. Transcript evidence is collected separately.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { chainOf, parseRoleSkillRef, readRoleLibrary, roleSkillSet, sessionProjectDirs, type RoleSources, type RoleSkillContext, type RoleSkillTool } from './roles.mjs';
import { remoteIdSync, repoRootSync } from './repos.mjs';
import type { SessionSkill, SessionSkillSnapshot, SkillRead } from './sessionSkillTypes.mjs';
import type { TranscriptEntry } from './transcript.mjs';

function json(path: string) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}
function names(path: string): string[] {
  try { return readdirSync(path).sort(); } catch { return []; }
}
function real(path: string) { try { return realpathSync(path); } catch { return path; } }
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

/** Hash exactly the bytes of this copy, including references. An unreadable or unbounded tree has no verified hash. */
function inspect(directory: string) {
  const files: string[] = [], parts: string[] = [];
  let bytes = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 32) throw new Error('directory nesting limit');
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (['.DS_Store', 'node_modules', '.git'].includes(ent.name) || ent.name.startsWith('._')) continue;
      const path = join(dir, ent.name);
      if (ent.isDirectory()) walk(path, depth + 1);
      else {
        if (!ent.isFile()) throw new Error('unsupported file or nested symbolic link');
        bytes += statSync(path).size;
        if (parts.length >= 2000 || bytes > 32 * 1024 * 1024) throw new Error('skill exceeds inspection limit');
        const rel = relative(directory, path).split('\\').join('/');
        parts.push(rel + '\0' + digest(readFileSync(path)));
        if (rel === 'SKILL.md' || rel.startsWith('references/')) files.push(rel);
      }
    }
  };
  try {
    walk(directory, 0);
    if (!files.includes('SKILL.md')) throw new Error('SKILL.md is missing');
    return { hash: digest(parts.sort().join('\n')), files: files.sort(), skipped: [] as string[] };
  }
  catch (e: any) { return { hash: null, files: [] as string[], skipped: ['Could not verify the copy: ' + e.message] }; }
}

export interface LaunchOptions {
  tool: RoleSkillTool; role?: string | null; ctx: RoleSkillContext; sources: RoleSources; state: string;
  phase: SessionSkillSnapshot['phase']; plugin?: string; delivery?: 'inline' | 'file';
}

export function sessionSkills(o: LaunchOptions): SessionSkillSnapshot {
  const { tool, ctx, role } = o;
  const armory = join(o.state, 'armory');
  const manifest = json(join(armory, 'manifest.json')) || {};
  const ownership = json(join(armory, 'projects-library.json')) || {};
  const skills: SessionSkill[] = [], notes: string[] = [], instructionsFrom: string[] = [];
  const byName = new Map<string, SessionSkill>();
  const facts = new Map<string, ReturnType<typeof inspect>>();
  function add(name: string, id: string | null, scope: SessionSkill['scope'], directory: string, delivery: SessionSkill['delivery'], invocation?: string) {
    const location = real(directory);
    let info = facts.get(location);
    if (!info) { info = inspect(directory); facts.set(location, info); }
    const item = { name, id, scope, directory, delivery, invocation, ...info, skipped: [...info.skipped] };
    skills.push(item);
    return item;
  }
  const projectDirs = sessionProjectDirs(ctx);
  const root = ctx.cwd && repoRootSync(ctx.cwd);
  const remote = root && remoteIdSync(root);
  const claudeGlobal = join(manifest.claudeMd?.path ? dirname(manifest.claudeMd.path) : dirname(ctx.globalDirs[0] || ''), 'skills');
  const projectClaudeFolders = projectDirs.map(d => join(dirname(dirname(d)), '.claude', 'skills'));
  const folders = [...ctx.globalDirs, ...projectDirs];
  const folderProjects = new Map(projectDirs.map(d => [d, dirname(dirname(d))]));
  if (tool === 'antigravity') for (const dir of projectDirs) {
    const checkout = dirname(dirname(dir));
    const cfg = json(join(checkout, '.agents', 'skills.json'));
    for (const e of Array.isArray(cfg) ? cfg : Array.isArray(cfg?.entries) ? cfg.entries : []) {
      const path = typeof e === 'string' ? e : e?.path;
      if (typeof path === 'string' && path) {
        const folder = resolve(checkout, path);
        folderProjects.set(folder, checkout);
        folders.push(folder);
      }
    }
  }
  // Repository-mode skills live in .claude/skills. Other tools receive their explicit file path.
  if (tool !== 'claude') folders.push(...projectClaudeFolders);
  for (const folder of new Set(folders)) {
    const global = ctx.globalDirs.includes(folder);
    const checkout = folderProjects.get(folder) || dirname(dirname(folder));
    const marker = json(join(checkout, '.claude', 'skills', '.library.json'))?.skills;
    for (const name of names(folder)) {
      if (!/^[\w.-]+$/.test(name) || name.startsWith('.') || !existsSync(join(folder, name, 'SKILL.md'))) continue;
      const directory = join(folder, name);
      const deployed = global ? (folder === ctx.globalDirs[0] && manifest.tools?.[tool]?.skills?.[name]) ||
        (real(folder) === real(claudeGlobal) ? manifest.tools?.claude?.skills?.[name] || manifest.skills?.[name] : null)
        : ownership[checkout]?.[relative(checkout, directory)] ||
          (real(directory) === real(join(checkout, '.claude', 'skills', name)) ? marker?.[name] : null);
      const owner = deployed?.armory || deployed?.section;
      const id = owner ? owner + '/' + name : !global && remote ? 'repo:' + remote + '/' + name : null;
      const prev = skills.find(s => s.name === name && s.id === id) || byName.get(name);
      const item = add(name, id, global ? 'global' : 'project', directory, tool === 'claude' ? 'native' : 'file', tool === 'claude' ? name : undefined);
      if (deployed?.hash && deployed.hash !== item.hash) item.skipped.push('Version conflict with deployed hash ' + deployed.hash);
      if (prev && (prev.id === id || !id || !prev.id)) {
        const same = !!prev.hash && prev.hash === item.hash;
        prev.skipped.push((same ? 'Duplicate' : 'Version conflict') + ': ' + directory + ' (' + (item.hash || 'unverified') + ')');
        if (!same) { prev.delivery = 'file'; delete prev.invocation; }
        if (same || !id || prev.id === id) { if (!prev.id && same) prev.id = id; prev.skipped.push(...item.skipped); skills.pop(); continue; }
      }
      if (!prev) byName.set(name, item);
      if (prev && real(prev.directory) !== real(directory)) {
        // A bare native command cannot distinguish two copies with the same name.
        prev.delivery = item.delivery = 'file'; delete prev.invocation; delete item.invocation;
        item.skipped.push('Native name conflict with ' + prev.directory + '. Use the explicit file for this copy.');
        prev.skipped.push('Native name conflict with ' + directory + '. Use the explicit file for this copy.');
      }
    }
  }
  if (role) {
    const chain = chainOf(o.sources, role);
    const set = roleSkillSet(chain, { ...ctx, notes: undefined });
    for (const [name, source] of set.skills) {
      const layer = [...chain].reverse().find(l => join(l.path, 'skills', name) === source);
      const lib = layer && readRoleLibrary(layer.path)?.skills[name];
      const repo = !layer && chain.flatMap(l => readRoleLibrary(l.path)?.repo || []).find(r => r.name === name);
      const id = lib ? lib.section + '/' + name : repo ? 'repo:' + repo.project + '/' + name : null;
      const directory = o.plugin ? join(o.plugin, 'skills', name) : source;
      const delivery = tool === 'claude' ? 'plugin' : o.delivery || 'file';
      const skill = add(name, id, 'role', directory, delivery, tool === 'claude' ? role + ':' + name : undefined);
      if (lib && lib.hash !== skill.hash) skill.skipped.push('Version conflict with library hash ' + lib.hash);
    }
    for (const skip of set.skipped) {
      const visible = byName.get(skip.name);
      const lib = chain.map(l => readRoleLibrary(l.path)?.skills[skip.name]).filter(Boolean).pop();
      const id = lib ? lib.section + '/' + skip.name : skip.ref;
      if (visible && ['same', 'differs', 'inside'].includes(skip.reason)) {
        if (!visible.id && skip.reason === 'same') visible.id = id;
        if (skip.reason === 'differs' && visible.id !== id && lib) {
          const source = [...chain].reverse().find(l => readRoleLibrary(l.path)?.skills[skip.name]?.ref === skip.ref);
          if (source) {
            const copy = add(skip.name, id, 'role', join(source.path, 'skills', skip.name), 'file');
            copy.skipped.push('Native name conflict: ' + visible.directory + ' (' + (visible.hash || 'unverified') + '). Use the explicit file for this ID.');
          }
        }
        visible.skipped.push((skip.reason === 'differs' ? 'Version conflict' : 'Duplicate') + ': role reference ' + id + (lib ? ' (' + lib.hash + ')' : ''));
      } else notes.push(skip.ref + ': ' + skip.reason);
    }
  }
  const ids = new Set(skills.map(s => s.id).filter(Boolean));
  const sections = new Set([...ids].map(id => id!.split('/')[0]));
  for (const installed of Object.values<any>(manifest.tools || {})) {
    for (const record of Object.values<any>(installed?.skills || {})) if (record?.armory) sections.add(record.armory);
  }
  // Shared instructions name skills by their plain name; library IDs still resolve (private files, picking one of two copies).
  const mapped = new Set(skills.filter(s => s.id && s.hash).map(s => s.name));
  for (const folder of projectDirs) {
    const path = join(dirname(dirname(folder)), 'CLAUDE.md');
    let body: string;
    try { body = readFileSync(path, 'utf8'); } catch { continue; }
    const uses = () => { if (!instructionsFrom.includes(path)) instructionsFrom.push(path); };
    for (const m of body.matchAll(/`(skill:)?([^`\n]+)`/g)) {
      if (!m[2].includes('/')) { if (mapped.has(m[2])) uses(); continue; }
      const ref = parseRoleSkillRef(m[2]);
      if (typeof ref === 'string' || !(m[1] || ref.kind === 'repo' || sections.has(ref.section))) continue;
      uses();
      if (!ids.has(ref.ref)) notes.push(ref.ref + ': unavailable in this session (' + path + ')');
    }
  }
  return { tool, phase: o.phase, at: new Date().toISOString(), skills, notes: [...new Set(notes)], instructionsFrom };
}

export function skillInstructions(s: SessionSkillSnapshot) {
  const listed = s.skills.filter(x => x.id && x.hash);
  const copies = new Map<string, Set<string>>();
  for (const x of listed) copies.set(x.name, (copies.get(x.name) || new Set()).add(real(x.directory)));
  const lines = listed.map(x => {
    const file = join(x.directory, 'SKILL.md');
    const ambiguous = copies.get(x.name)!.size > 1 ? ' (several copies share this name: use the ID)' : '';
    return JSON.stringify(x.name) + ' = ' + JSON.stringify(x.id) + ambiguous + ' → ' + (x.invocation ? 'Skill(' + JSON.stringify(x.invocation) + '), ' : '') + JSON.stringify(file);
  });
  if (!lines.length && !s.instructionsFrom.length) return '';
  return ['Longhall skills for this session. When instructions name a skill, by its plain name or by a library ID, open the mapped copy; resolve relative references beside its SKILL.md.',
    ...s.instructionsFrom.map(p => 'Read the shared project instructions at ' + JSON.stringify(p)), ...lines, ...s.notes.map(n => 'Skipped: ' + n)].join('\n');
}

export function saveSkillLaunch(state: string, snapshot: SessionSkillSnapshot, prompt: string) {
  const key = randomUUID();
  const dir = join(state, 'skill-launches', key);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, 'snapshot.json'), JSON.stringify(snapshot), { mode: 0o600 });
  writeFileSync(join(dir, 'instructions.md'), prompt, { mode: 0o600 });
  return { key, promptPath: join(dir, 'instructions.md') };
}

export function readSkillLaunch(state: string, key: unknown): SessionSkillSnapshot | null {
  return typeof key === 'string' && /^[0-9a-f-]{36}$/.test(key) ? json(join(state, 'skill-launches', key, 'snapshot.json')) : null;
}

export function skillReads(s: SessionSkillSnapshot, entries: TranscriptEntry[]): SkillRead[] {
  const paths = new Map<string, { directory: string; file: string }>();
  for (const skill of s.skills) for (const file of skill.files) paths.set(join(skill.directory, file), { directory: skill.directory, file });
  const calls = new Map<string, { directory: string; file: string }>();
  const reads: SkillRead[] = [];
  for (const entry of entries) {
    if (entry.isSidechain || entry.isMeta || !entry.timestamp || !(Date.parse(entry.timestamp) >= Date.parse(s.at))) continue;
    for (const b of entry.blocks || []) {
      if (entry.type === 'assistant' && b.kind === 'tool_use') {
        let file: unknown;
        if (['Read', 'view_file', 'read_file'].includes(b.name)) file = b.input?.file_path ?? b.input?.AbsolutePath ?? b.input?.Path ?? b.input?.path;
        if (b.name === 'Bash' || b.name === 'run_command') {
          const cmd = b.input?.command ?? b.input?.CommandLine;
          // Only a single literal cat command. Redirects, substitutions, pipes and other commands prove nothing.
          const m = typeof cmd === 'string' && /^cat\s+(?:--\s+)?(?:'([^'\n]+)'|"([^"$`\\\n]+)"|([/\w.~-]+))$/.exec(cmd);
          file = m && (m[1] || m[2] || m[3]);
        }
        const hit = typeof file === 'string' && isAbsolute(file) && paths.get(file);
        if (hit) calls.set(b.id, hit);
        else if (b.name === 'Skill') {
          const skill = s.skills.find(x => x.invocation && x.invocation === b.input?.skill);
          if (skill) calls.set(b.id, { directory: skill.directory, file: 'Skill(' + skill.invocation + ')' });
        }
      }
      if (b.kind !== 'tool_result') continue;
      const hit = calls.get(b.toolUseId);
      if (hit && !b.isError && b.content.trim() && !/^(?:Error:|Exit code [1-9]|Process exited with code [1-9]|Command exited with code [1-9])/im.test(b.content)) reads.push({ ...hit, line: entry.line, callId: b.toolUseId });
      calls.delete(b.toolUseId);
    }
  }
  return reads;
}
