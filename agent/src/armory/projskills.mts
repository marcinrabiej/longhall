// Project skills (0.18.0): the skills a git repository carries in <project>/.claude/skills/<name>/. The repository on
// each machine is the source - Longhall keeps no copy of them in an armory. The panel compares the copies of one
// project on every machine and copies a skill's directory from one checkout to another without git (or commits it, so
// git carries it). Every write keeps the previous directory in the armory backups on the node.
// 0.18.2: two skill folders per checkout - .claude/skills (Claude Code) and .agents/skills (Codex and Antigravity read
// it; Antigravity also every folder listed in .agents/skills.json). A skill in .agents/skills may be a symlink to the
// Claude copy (one version for every tool); `armory.projectSkills.link` makes one.
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { homeShort, nowIso, frontmatter, expandHomeWith } from './util.mjs';
import { readDirFiles, writeDirFiles, readText, copyIntoBackup, git } from './fsops.mjs';
import { filesHash, TreeFile } from './model.mjs';
import { readOwnership, LIBRARY_DIR } from './libproj.mjs';
import type { NodeCtx } from './inventory.mjs';

export const SKILLS_REL = '.claude/skills';
/** the skill folders of a checkout: claude = Claude Code, agents = Codex and Antigravity */
export const SKILL_DIRS = { claude: '.claude/skills', agents: '.agents/skills' } as const;
export type SkillDir = keyof typeof SKILL_DIRS;
const dirOf = (d: unknown): SkillDir => {
  if (d === undefined || d === null || d === '' || d === 'claude') return 'claude';
  if (d === 'agents') return 'agents';
  throw new Error('dir: claude (.claude/skills) or agents (.agents/skills)');
};
/** .agents/skills that is itself a link to the checkout's .claude/skills: every Claude skill is a Codex/Antigravity skill too */
function agentsIsClaude(dir: string): boolean {
  try { return lstatSync(join(dir, '.agents', 'skills')).isSymbolicLink() && realpathSync(join(dir, '.agents', 'skills')) === realpathSync(join(dir, '.claude', 'skills')); } catch { return false; }
}
const folderLinked = (ctx: NodeCtx, dir: string) => new Error(`${homeShort(ctx.home, join(dir, '.agents', 'skills'))} is a link to .claude/skills: Codex and Antigravity already read every Claude Code skill there - edit the Claude Code copy`);
/** the path itself is a symbolic link */
const isLink = (p: string) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
/** a skill directory that is a symlink: its target, null for a real directory */
const linkOf = (p: string): string | null => { try { return lstatSync(p).isSymbolicLink() ? realpathSync(p) : null; } catch { return null; } };
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** At most this many files in one project skill (writes; 0.25.0: also library imports). */
export const MAX_FILES = 400;

export type GitState = 'clean' | 'modified' | 'untracked' | 'ignored' | 'no-git';
export interface ProjectSkill { name: string; description: string | null; hash: string; files: number; git: GitState; link?: string | null; symlink?: boolean; tracked?: boolean }

/** 0.23.3: the skill folders under `rel` that git tracks (a tracked file inside, or the folder itself as a tracked link); null = git could not answer. */
async function trackedSkills(dir: string, rel: string): Promise<Set<string> | null> {
  const r = await git(dir, ['ls-files', '-z', '--cached', '--', rel], 15000);
  if (r.code !== 0) return null;
  const out = new Set<string>();
  for (const p of r.stdout.split('\0').filter(Boolean)) if (p.startsWith(rel + '/')) out.add(p.slice(rel.length + 1).split('/')[0]);
  return out;
}

/** A project checkout on this node: an existing directory inside HOME (not HOME itself) with .git. Returns the real path. */
export function projectDir(ctx: NodeCtx, p: unknown): string {
  if (typeof p !== 'string' || !p) throw new Error('project: the path of a project checkout');
  let real: string;
  try { real = realpathSync(expandHomeWith(ctx.home, p)); } catch { throw new Error(`no directory ${p}`); }
  const home = existsSync(ctx.home) ? realpathSync(ctx.home) : ctx.home;
  if (!real.startsWith(home + '/')) throw new Error(`project: ${p} is not inside the home directory`);
  if (!statSync(real).isDirectory() || !existsSync(join(real, '.git'))) throw new Error(`project: ${p} is not a git checkout`);
  return real;
}

const skillName = (n: unknown): string => {
  if (typeof n !== 'string' || !SKILL_NAME.test(n)) throw new Error('name: a skill directory name (letters, digits, . _ -)');
  return n;
};

/** git state of every skill directory of a project, from one `git status` (a skill inherits an untracked parent). */
async function gitStates(dir: string, names: string[], rel: string = SKILLS_REL): Promise<Record<string, GitState>> {
  const out: Record<string, GitState> = {};
  const pre = await git(dir, ['rev-parse', '--show-prefix'], 10000);
  if (pre.code !== 0) { for (const n of names) out[n] = 'no-git'; return out; }
  const prefix = pre.stdout.trim();
  const st = await git(dir, ['status', '--porcelain=v1', '--ignored', '-z', '--', rel], 15000);
  const lines = st.stdout.split('\0').filter(Boolean);
  for (const n of names) {
    const mine = `${prefix}${rel}/${n}/`;
    let s: GitState = 'clean';
    for (const l of lines) {
      const code = l.slice(0, 2), path = l.slice(3);
      // a line naming a parent directory (".claude/") covers the skill; a line inside the skill names one of its files
      // (a symlinked skill is one entry without the trailing slash)
      const hit = mine.startsWith(path.endsWith('/') ? path : path + '/') || path.startsWith(mine) || path === mine.slice(0, -1);
      if (!hit) continue;
      if (code === '!!') { if (s === 'clean') s = 'ignored'; }
      else if (code === '??') { if (s !== 'modified') s = 'untracked'; }
      else s = 'modified';
    }
    out[n] = s;
  }
  return out;
}

function listIn(dir: string, rel: string = SKILLS_REL): { name: string; description: string | null; hash: string; files: number; link: string | null }[] {
  const root = isAbsolute(rel) ? rel : join(dir, rel);
  if (!existsSync(root)) return [];
  const claude = (() => { try { return realpathSync(join(dir, SKILL_DIRS.claude)); } catch { return null; } })();
  const out: { name: string; description: string | null; hash: string; files: number; link: string | null }[] = [];
  for (const f of readdirSync(root)) {
    if (!SKILL_NAME.test(f) || !existsSync(join(root, f, 'SKILL.md'))) continue;
    const files = readDirFiles(join(root, f));
    const fm = frontmatter(readText(join(root, f, 'SKILL.md')) || '');
    const real = linkOf(join(root, f));
    // a link into the checkout's own .claude/skills = "claude" (a link on the skill, or the whole folder is a link to
    // .claude/skills), any other target = its path relative to the checkout
    let resolved: string | null = null;
    try { resolved = realpathSync(join(root, f)); } catch {}
    const viaClaude = !!claude && resolved === join(claude, f) && rel !== SKILLS_REL && !(isAbsolute(rel) && (() => { try { return realpathSync(rel) === claude; } catch { return false; } })());
    const link = viaClaude ? 'claude' : real === null ? null : relative(dir, real) || real;
    out.push({ name: f, description: fm.description ? fm.description.slice(0, 400) : null, hash: filesHash(files), files: files.length, link });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The extra skill folders Antigravity reads from .agents/skills.json ({entries: [{path}]}): each with the skills in it
 * (name + hash). `.claude/skills` there means Antigravity sees every Claude skill of the project.
 */
function agySources(dir: string): { path: string; skills: { name: string; hash: string }[]; error?: string }[] {
  const t = readText(join(dir, '.agents', 'skills.json'));
  if (t === null) return [];
  let entries: any[] = [];
  try { const j = JSON.parse(t); entries = Array.isArray(j?.entries) ? j.entries : Array.isArray(j) ? j : []; }
  catch (e: any) { return [{ path: '.agents/skills.json', skills: [], error: `invalid JSON: ${e.message}` }]; }
  return entries.slice(0, 20).map(e => String(e?.path ?? e ?? '')).filter(Boolean).map(p => {
    const abs = isAbsolute(p) ? p : join(dir, p);
    try { return { path: p, skills: listIn(dir, abs).map(s => ({ name: s.name, hash: s.hash })) }; }
    catch (err: any) { return { path: p, skills: [], error: String(err?.message || err) }; }
  });
}

/** armory.projectSkills.list {paths}: the skills of each project checkout (.claude/skills, .agents/skills and the
 * folders .agents/skills.json adds for Antigravity) with a content hash and their git state. */
export async function listProjectSkills(ctx: NodeCtx, p: { paths?: unknown }) {
  const paths = Array.isArray(p.paths) ? p.paths.map(String).slice(0, 200) : [];
  const projects = await Promise.all(paths.map(async path => {
    try {
      const dir = projectDir(ctx, path);
      const skills = listIn(dir);
      const agents = listIn(dir, SKILL_DIRS.agents);
      const none = Promise.resolve({} as Record<string, GitState>);
      const [g, ga, t, ta] = await Promise.all([
        gitStates(dir, skills.map(s => s.name)), agents.length ? gitStates(dir, agents.map(s => s.name), SKILL_DIRS.agents) : none,
        skills.length ? trackedSkills(dir, SKILL_DIRS.claude) : Promise.resolve(null), agents.length ? trackedSkills(dir, SKILL_DIRS.agents) : Promise.resolve(null),
      ]);
      // 0.23.3: symlink (the skill folder is a symbolic link) and tracked (git tracks it) for every entry
      const extra = (s: { name: string; link: string | null }, ts: Set<string> | null, gs: GitState | undefined) => ({ symlink: s.link !== null || isLink(join(dir, SKILL_DIRS.claude, s.name)), tracked: ts ? ts.has(s.name) : gs === 'clean' || gs === 'modified' });
      return {
        path, dir, short: homeShort(ctx.home, dir),
        skills: skills.map(({ link, ...s }) => ({ ...s, git: g[s.name] || 'clean', ...extra({ name: s.name, link }, t, g[s.name]) })) as ProjectSkill[],
        agents: agents.map(s => ({ ...s, git: ga[s.name] || 'clean', symlink: s.link !== null || isLink(join(dir, SKILL_DIRS.agents, s.name)), tracked: ta ? ta.has(s.name) : ['clean', 'modified'].includes(ga[s.name] || 'clean') })) as ProjectSkill[],
        agySources: agySources(dir),
        agentsFolder: agentsIsClaude(dir) ? 'claude' : null,
      };
    } catch (e: any) { return { path, dir: null, short: path, skills: [], agents: [], agySources: [], agentsFolder: null, error: String(e?.message || e) }; }
  }));
  return { node: ctx.name, projects };
}

/** armory.projectSkills.read {project, name}: every file of one project skill (for copying and editing). */
export function readProjectSkill(ctx: NodeCtx, p: { project?: unknown; name?: unknown; dir?: unknown }) {
  const dir = projectDir(ctx, p.project);
  const name = skillName(p.name);
  const rel = SKILL_DIRS[dirOf(p.dir)];
  const sdir = join(dir, rel, name);
  if (!existsSync(join(sdir, 'SKILL.md'))) throw new Error(`no skill ${name} in ${homeShort(ctx.home, dir)}/${rel}`);
  const files = readDirFiles(sdir);
  const real = linkOf(sdir);
  return { node: ctx.name, project: homeShort(ctx.home, dir), name, dir: dirOf(p.dir), path: homeShort(ctx.home, sdir), hash: filesHash(files), files, link: real ? homeShort(ctx.home, real) : null };
}

const backupOf = (ctx: NodeCtx, sdir: string, dir: string, name: string) => {
  const ts = nowIso().replace(/[:.]/g, '-');
  const b = join(ctx.stateDir, 'armory', 'backups', ts);
  const rel = `projects/${homeShort(ctx.home, dir).replace(/^~\//, '').replace(/\//g, '__')}/${name}`;
  copyIntoBackup(sdir, b, rel);
  return homeShort(ctx.home, join(b, rel));
};

/**
 * armory.projectSkills.write {project, name, files | file+content, expectHash?, actor}: writes one project skill.
 * `files` replaces the whole directory (a copy from another machine); `file` + `content` changes one file (an edit in
 * the panel). `expectHash` refuses the write when the skill changed on the node since it was read. A previous version
 * goes into the armory backups first.
 */
export function writeProjectSkill(ctx: NodeCtx, p: { project?: unknown; name?: unknown; files?: unknown; file?: unknown; content?: unknown; expectHash?: unknown; dir?: unknown }) {
  const dir = projectDir(ctx, p.project);
  const name = skillName(p.name);
  const SKILLS_REL = SKILL_DIRS[dirOf(p.dir)];
  if (dirOf(p.dir) === 'agents' && agentsIsClaude(dir)) throw folderLinked(ctx, dir);
  const sdir = join(dir, SKILLS_REL, name);
  const linked = linkOf(sdir);
  // a symlinked skill (e.g. .agents/skills/x -> .claude/skills/x): an edit would change the link's target, so only a
  // whole copy replaces it - the link goes (its target stays as it is), a real directory takes its place
  if (linked && !Array.isArray(p.files)) throw new Error(`${homeShort(ctx.home, sdir)} is a link to ${homeShort(ctx.home, linked)} - edit that copy`);
  const had = existsSync(sdir);
  const cur = had ? readDirFiles(sdir) : [];
  if (typeof p.expectHash === 'string' && (had ? filesHash(cur) : '') !== p.expectHash) {
    throw new Error(p.expectHash === '' ? `${name} already exists in ${homeShort(ctx.home, dir)}/${SKILLS_REL}` : had ? `${name} changed in ${homeShort(ctx.home, dir)} since it was read - reload and try again` : `${name} is gone from ${homeShort(ctx.home, dir)}/${SKILLS_REL}`);
  }
  let next: TreeFile[];
  if (Array.isArray(p.files)) {
    next = (p.files as any[]).map(f => ({ path: String(f?.path || ''), content: String(f?.content ?? ''), encoding: f?.encoding === 'base64' ? 'base64' : 'utf8', ...(f?.mode === 0o755 ? { mode: 0o755 } : {}) })) as TreeFile[];
    if (next.length > MAX_FILES) throw new Error(`files: at most ${MAX_FILES}`);
  } else if (typeof p.file === 'string' && typeof p.content === 'string') {
    if (!had && p.file !== 'SKILL.md') throw new Error(`no skill ${name} yet - write its SKILL.md first`);
    next = [...cur.filter(f => f.path !== p.file), { path: p.file, content: p.content, encoding: 'utf8' } as TreeFile];
  } else throw new Error('files: [{path, content, encoding}] or file + content');
  if (!next.some(f => f.path === 'SKILL.md')) throw new Error('a skill needs SKILL.md');
  const backup = had && !linked ? backupOf(ctx, sdir, dir, name) : null;
  if (linked) unlinkSync(sdir);
  writeDirFiles(sdir, next);
  const files = readDirFiles(sdir);
  return { ok: true, node: ctx.name, project: homeShort(ctx.home, dir), name, path: homeShort(ctx.home, sdir), created: !had, hash: filesHash(files), backup, ...(linked ? { unlinked: homeShort(ctx.home, linked) } : {}) };
}

/** 0.23.4: the backup path a removal would use now (homeShort), without copying anything. */
const backupPathOf = (ctx: NodeCtx, dir: string, name: string) => {
  const ts = nowIso().replace(/[:.]/g, '-');
  const rel = `projects/${homeShort(ctx.home, dir).replace(/^~\//, '').replace(/\//g, '__')}/${name}`;
  return { abs: join(ctx.stateDir, 'armory', 'backups', ts), rel, short: homeShort(ctx.home, join(ctx.stateDir, 'armory', 'backups', ts, rel)) };
};

/** 0.23.4 (contract C2 section 4): the refusal for a folder Longhall delivered itself (a library link or copy). */
export const MANAGED_REFUSAL = 'delivered by Longhall: untick the project in Where it goes instead';

/**
 * 0.23.4: is this skill folder one Longhall delivered (the ownership file of library links and copies, or a link into
 * Longhall's own library copies)?
 */
function deliveredByLonghall(ctx: NodeCtx, root: string, rel: string, sdir: string): boolean {
  if (readOwnership(ctx)?.[root]?.[rel]) return true;
  const to = linkOf(sdir);
  if (!to) return false;
  let lib: string | null = null;
  try { lib = realpathSync(join(ctx.stateDir, 'armory', LIBRARY_DIR)); } catch {}
  return !!lib && (to === lib || to.startsWith(lib + '/'));
}

/** 0.23.4: git facts of a checkout for a removal: is the path tracked, the branch, other uncommitted changes. */
async function removalGit(dir: string, rel: string): Promise<{ git: boolean; tracked: boolean; branch: string | null; dirty: boolean }> {
  const ls = await git(dir, ['ls-files', '-z', '--cached', '--', rel], 15000);
  if (ls.code !== 0) return { git: false, tracked: false, branch: null, dirty: false };
  const tracked = ls.stdout.split('\0').some(x => x === rel || x.startsWith(rel + '/'));
  const br = await git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 10000);
  const branch = br.code === 0 ? br.stdout.trim() : 'HEAD';
  const st = await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=no'], 20000);
  const others = st.stdout.split('\0').filter(Boolean).filter(l => /^[ MADRCUT?!]{2} /.test(l)).map(l => l.slice(3)).filter(x => x !== rel && !x.startsWith(rel + '/'));
  return { git: true, tracked, branch, dirty: others.length > 0 };
}

/**
 * armory.projectSkills.remove {project, name, dir, confirm, commit}: removes a project skill from a checkout.
 * 0.23.4 (contract C2 section 4): without confirm a dry run (path, tracked, link, files, backup, branch, dirty). With
 * confirm a real folder is copied into the armory backups first and then removed; a link goes alone (its target
 * stays). With commit and a folder git tracks, the removal is committed locally in that checkout: only that path
 * (`git add -A -- <path>`, `git commit --only -- <path>`), whatever else is staged or changed stays as it was; never
 * pushed. A folder Longhall delivered itself (a library link or copy) is refused: `refused: "MANAGED"`.
 */
export async function removeProjectSkill(ctx: NodeCtx, p: { project?: unknown; name?: unknown; confirm?: unknown; dir?: unknown; commit?: unknown; author?: unknown }) {
  const dir = projectDir(ctx, p.project);
  const name = skillName(p.name);
  const rel = SKILL_DIRS[dirOf(p.dir)];
  if (dirOf(p.dir) === 'agents' && agentsIsClaude(dir)) throw folderLinked(ctx, dir);
  const sdir = join(dir, rel, name);
  const path = homeShort(ctx.home, sdir);
  const linked = linkOf(sdir);
  const isLinkNow = linked !== null || isLink(sdir);
  if (!isLinkNow && !existsSync(sdir)) throw new Error(`no skill ${name} in ${homeShort(ctx.home, dir)}/${rel}`);
  const base = { ok: true, node: ctx.name, project: homeShort(ctx.home, dir), name, dir: dirOf(p.dir), path };
  if (deliveredByLonghall(ctx, dir, `${rel}/${name}`, sdir)) return { ...base, refused: 'MANAGED', message: MANAGED_REFUSAL };
  const g = await removalGit(dir, `${rel}/${name}`);
  const files = (() => { try { return existsSync(sdir) ? readDirFiles(sdir).length : 0; } catch { return 0; } })();
  const planned = backupPathOf(ctx, dir, name);
  if (p.confirm !== true) return { ...base, dryRun: true, tracked: g.tracked, link: isLinkNow, files, backup: isLinkNow ? null : planned.short, branch: g.branch, dirty: g.dirty };
  const notes: string[] = [];
  let backup: string | null = null;
  // a symlink goes alone (its target is another copy that stays); a real directory goes into the backups first
  if (isLinkNow) unlinkSync(sdir);
  else {
    copyIntoBackup(sdir, planned.abs, planned.rel);
    backup = planned.short;
    rmSync(sdir, { recursive: true, force: true });
  }
  let committed: string | null = null;
  if (p.commit === true) {
    if (!g.tracked) notes.push('not committed: git does not track this folder');
    else {
      const target = `${rel}/${name}`;
      const add = await git(dir, ['add', '-A', '--', target]);
      if (add.code !== 0) notes.push(`removed, but not committed: git add: ${add.stderr.trim()}`);
      else {
        const ident = (await git(dir, ['config', 'user.email'])).code === 0 ? [] : ['-c', 'user.name=Longhall', '-c', 'user.email=longhall@localhost'];
        const c = await git(dir, [...ident, 'commit', '-m', `Remove skill ${name}`, ...(typeof p.author === 'string' && p.author ? ['--author', p.author] : []), '--only', '--', target]);
        if (c.code !== 0) notes.push(`removed, but not committed: git commit: ${(c.stderr || c.stdout).trim().slice(0, 500)}`);
        else {
          committed = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim() || null;
          notes.push(`committed on ${g.branch} in this checkout only (not pushed)`);
        }
      }
    }
  } else if (g.tracked) notes.push('git tracks this folder: the removal shows as a change in the checkout until it is committed');
  if (g.dirty && committed) notes.push('the other uncommitted changes of the checkout were left as they were');
  return { ...base, removed: true, tracked: g.tracked, link: isLinkNow, backup, committed, notes, ...(linked ? { unlinked: homeShort(ctx.home, linked) } : {}) };
}

/**
 * armory.projectSkills.commit {project, name, message}: commits only .claude/skills/<name> (`git add -A -- <dir>` and
 * `git commit --only -- <dir>`), so whatever else is staged in the repository stays as it was. Never pushes.
 */
export async function commitProjectSkill(ctx: NodeCtx, p: { project?: unknown; name?: unknown; message?: unknown; author?: unknown; dir?: unknown }) {
  const dir = projectDir(ctx, p.project);
  const name = skillName(p.name);
  const rel = `${SKILL_DIRS[dirOf(p.dir)]}/${name}`;
  const add = await git(dir, ['add', '-A', '--', rel]);
  if (add.code !== 0) throw new Error(`git add: ${add.stderr.trim()}`);
  const staged = await git(dir, ['diff', '--cached', '--name-only', '--', rel]);
  if (!staged.stdout.trim()) return { ok: true, committed: false, reason: 'nothing to commit', node: ctx.name, name };
  const ident = (await git(dir, ['config', 'user.email'])).code === 0 ? [] : ['-c', 'user.name=Longhall', '-c', 'user.email=longhall@localhost'];
  const msg = String(p.message || `Skill ${name} (Longhall)`).slice(0, 2000);
  const c = await git(dir, [...ident, 'commit', '-m', msg, ...(typeof p.author === 'string' && p.author ? ['--author', p.author] : []), '--only', '--', rel]);
  if (c.code !== 0) throw new Error(`git commit: ${(c.stderr || c.stdout).trim()}`);
  const head = await git(dir, ['rev-parse', '--short', 'HEAD']);
  const br = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return { ok: true, committed: true, node: ctx.name, name, head: head.stdout.trim(), branch: br.stdout.trim(), files: staged.stdout.trim().split('\n') };
}

/**
 * armory.projectSkills.link {project, name}: makes .agents/skills/<name> a relative symlink to .claude/skills/<name>,
 * so Codex and Antigravity read the same skill as Claude Code (one version to edit). A real directory there goes into
 * the backups first; an existing link to the same place is left as it is.
 */
export function linkProjectSkill(ctx: NodeCtx, p: { project?: unknown; name?: unknown }) {
  const dir = projectDir(ctx, p.project);
  const name = skillName(p.name);
  const src = join(dir, SKILL_DIRS.claude, name);
  if (!existsSync(join(src, 'SKILL.md'))) throw new Error(`no skill ${name} in ${homeShort(ctx.home, dir)}/${SKILL_DIRS.claude} to link to`);
  if (agentsIsClaude(dir)) return { ok: true, node: ctx.name, name, path: homeShort(ctx.home, join(dir, SKILL_DIRS.agents, name)), linked: false, reason: 'the whole .agents/skills is a link to .claude/skills' };
  const parent = join(dir, SKILL_DIRS.agents);
  const at = join(parent, name);
  const target = relative(parent, src);
  const cur = linkOf(at);
  if (cur && cur === realpathSync(src)) return { ok: true, node: ctx.name, name, path: homeShort(ctx.home, at), linked: false, reason: 'already linked' };
  let backup: string | null = null;
  if (cur) unlinkSync(at);
  else if (existsSync(at)) { backup = backupOf(ctx, at, dir, `agents__${name}`); rmSync(at, { recursive: true, force: true }); }
  else { try { if (lstatSync(at)) unlinkSync(at); } catch {} }
  mkdirSync(parent, { recursive: true });
  symlinkSync(target, at, 'dir');
  return { ok: true, node: ctx.name, project: homeShort(ctx.home, dir), name, path: homeShort(ctx.home, at), target, linked: true, backup };
}
