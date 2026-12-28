// Armory > Library 0.23.4 (contract C2) and the session view's "answer on another model": the data shaping of the new
// screens, no React and no fetch. The side-by-side diff rows, the file viewer's list, the built-in role model, the
// "Remove from this project" dialog from its dry run, the role prompt / settings bodies, and the state of a question form
// answered on another model with its progress text. Unit tests: web/test/libc2.test.ts.
import type { DiffLine, DiffPart } from './libedit.ts';
import type { LibraryData, LibRole } from './library.ts';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const bytes = (n: number) => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`;

// ---------- the differences view side by side ----------

export interface SbsCell { n: number | null; text: string; t: ' ' | '-' | '+' | null }
export type SbsRow = { kind: 'line'; left: SbsCell; right: SbsCell } | { kind: 'skip'; count: number };
const EMPTY: SbsCell = { n: null, text: '', t: null };

/**
 * The line diff (library -> copy) as rows of two columns: an unchanged line on both sides; inside a changed block the
 * removed lines (left, library) are paired with the added lines (right, copy) in order, the longer side gets empty
 * cells. Folded stretches stay one "skip" row.
 */
export function sideBySide(parts: DiffPart[]): SbsRow[] {
  const rows: SbsRow[] = [];
  for (const p of parts) {
    if (p.kind === 'skip') { rows.push({ kind: 'skip', count: p.count }); continue; }
    rows.push(...sideBySideLines(p.lines));
  }
  return rows;
}

export function sideBySideLines(lines: DiffLine[]): SbsRow[] {
  const rows: SbsRow[] = [];
  for (let k = 0; k < lines.length;) {
    const l = lines[k];
    if (l.t === ' ') { rows.push({ kind: 'line', left: { n: l.a, text: l.text, t: ' ' }, right: { n: l.b, text: l.text, t: ' ' } }); k++; continue; }
    let e = k; while (e < lines.length && lines[e].t !== ' ') e++;
    const del = lines.slice(k, e).filter(x => x.t === '-'), add = lines.slice(k, e).filter(x => x.t === '+');
    for (let i = 0; i < Math.max(del.length, add.length); i++) {
      rows.push({ kind: 'line',
        left: del[i] ? { n: del[i].a, text: del[i].text, t: '-' } : EMPTY,
        right: add[i] ? { n: add[i].b, text: add[i].text, t: '+' } : EMPTY });
    }
    k = e;
  }
  return rows;
}

/** Side by side only where two columns of text fit; a phone gets the unified view first. */
export const defaultDiffMode = (width: number): 'split' | 'unified' => (width >= 900 ? 'split' : 'unified');

// ---------- the file viewer ----------

export interface ViewerSource { path: string; size?: number | null; text?: string | null; encoding?: 'utf8' | 'base64'; content?: string }
export interface ViewerFile { path: string; size: string; text: string | null; loaded: boolean; markdown: boolean; why: string | null }
const FIRST = ['SKILL.md', 'ROLE.md', 'README.md'];
export const VIEW_LIMIT = 256 * 1024;

/**
 * The viewer's file list: SKILL.md / ROLE.md / README.md first, then the rest by path. A file's text is known when the
 * answer carried it (`text`, or `content` in utf8); a binary or large file says why it is not shown. `lazy` files
 * (listed without text, read when picked) are `loaded: false`.
 */
export function viewerFiles(files: ViewerSource[], opts: { lazy?: boolean; hide?: string[] } = {}): ViewerFile[] {
  const rank = (p: string) => { const i = FIRST.indexOf(p); return i < 0 ? FIRST.length : i; };
  return files.filter(f => !(opts.hide || []).includes(f.path))
    .sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path))
    .map(f => {
      const size = typeof f.size === 'number' ? f.size : (f.text ?? f.content ?? '').length;
      const text = typeof f.text === 'string' ? f.text : f.encoding === 'utf8' && typeof f.content === 'string' ? f.content : null;
      const bin = f.encoding === 'base64';
      const why = text !== null ? null : bin ? 'binary file, not shown' : size > VIEW_LIMIT ? 'over 256 KB, not shown' : opts.lazy ? null : 'not shown';
      return { path: f.path, size: bytes(size), text, loaded: text !== null || !opts.lazy || bin || size > VIEW_LIMIT, markdown: /\.(md|markdown|txt)$/i.test(f.path), why };
    });
}

/** The file a viewer opens on: the asked one when it is listed, else the first. */
export const firstFile = (files: { path: string }[], want?: string | null) => (want && files.some(f => f.path === want) ? want : files[0]?.path || null);

// ---------- built-in roles (contract C2, section 1) ----------

export interface BuiltinRole {
  name: string; title: string | null; description: string | null; settings: Record<string, any>;
  machines: { node: string; present: boolean; hash: string | null }[]; same: boolean;
  files: { path: string; size: number }[];
  skills: { name: string; description: string | null; files: number; hash: string }[];
  layer: { section: string; role: string; replacePrompt: boolean; settingsHash: string; skills: string[] } | null;
  overlays: { node: string; bytes: number; hash: string }[];
}
export interface Builtin { roles: BuiltinRole[]; notes: string[] }
export type LibraryC2 = LibraryData & { builtin?: Builtin | null };

export const BUILTIN_INTRO = 'Built-in roles ship with Longhall and are replaced by every update. Your changes live in a role of the same name in your Private section that extends the built-in one.';
export const OVERLAY_HELP = (machine: string) => `Local addition on ${machine}: appended last to the role text on that machine only.`;
export const REPLACE_HELP = 'Off: your text is added after the built-in prompt. On: only your text is used; the built-in skills, agents and hooks still apply.';

export interface BuiltinModel {
  name: string; title: string; description: string | null;
  facts: [string, string][];
  machines: { node: string; present: boolean; text: string }[];
  versions: string;
  present: string[];
  layer: { section: string; sectionTitle: string; role: string; replacePrompt: boolean } | null;
  action: 'customize' | 'open-layer';
  skills: { name: string; description: string | null; files: string; customized: boolean; canCustomize: boolean; paths: string[] }[];
  overlays: { node: string; exists: boolean; text: string }[];
  promptMachine: string | null;
}

/** What the built-in role's detail shows: settings, machines and whether they agree, the layer, skills and local additions. */
export function builtinModel(r: BuiltinRole, lib?: Pick<LibraryData, 'sections'> | null): BuiltinModel {
  const s = r.settings || {};
  const facts = ([['Model', s.model], ['Effort', s.effort], ['Permission mode', s.permissionMode]] as [string, unknown][])
    .filter(([, v]) => typeof v === 'string' && v).map(([k, v]) => [k, String(v)] as [string, string]);
  const present = r.machines.filter(m => m.present).map(m => m.node);
  const hashes = new Set(r.machines.filter(m => m.present && m.hash).map(m => m.hash));
  const versions = !present.length ? 'Not present on any machine that answered.'
    : present.length === 1 ? `Present on ${present[0]} only.`
      : r.same && hashes.size <= 1 ? `The same version on ${present.join(', ')}.`
        : `Different versions: ${r.machines.filter(m => m.present).map(m => `${m.node} ${m.hash ? m.hash.slice(0, 8) : '?'}`).join(', ')}. Update Longhall on the older machines.`;
  const machines = r.machines.map(m => ({ node: m.node, present: m.present, text: m.present ? (m.hash ? `version ${m.hash.slice(0, 8)}` : 'present') : 'not present or offline' }));
  const sec = r.layer ? lib?.sections.find(x => x.id === r.layer!.section) : null;
  const layer = r.layer ? { section: r.layer.section, sectionTitle: sec?.title || r.layer.section, role: r.layer.role, replacePrompt: !!r.layer.replacePrompt } : null;
  const own = new Set(r.layer?.skills || []);
  const skills = r.skills.map(k => ({
    name: k.name, description: k.description, files: plural(k.files, 'file'),
    customized: own.has(k.name), canCustomize: !!r.layer && !own.has(k.name),
    paths: r.files.filter(f => f.path.startsWith(`skills/${k.name}/`)).map(f => f.path),
  }));
  const ov = new Map(r.overlays.map(o => [o.node, o]));
  const overlays = [...new Set([...present, ...r.overlays.map(o => o.node)])].map(node => {
    const o = ov.get(node);
    return { node, exists: !!o, text: o ? `${bytes(o.bytes)}` : 'none' };
  });
  return {
    name: r.name, title: r.title || r.name, description: r.description, facts, machines, versions, present, layer,
    action: r.layer ? 'open-layer' : 'customize', skills, overlays, promptMachine: present[0] || null,
  };
}

export const builtinFileUrl = (role: string, path: string, machine: string) =>
  `/api/armory/library/builtin-file?${new URLSearchParams({ role, path, machine }).toString()}`;
export const builtinCustomizeBody = (lib: Pick<LibraryData, 'bindingsFile'>, role: string) => ({ role, expectHash: lib.bindingsFile?.hash || null });
export const builtinSkillCopyBody = (r: Pick<BuiltinRole, 'name' | 'layer'>, skill: string, machine: string) => ({ role: r.name, skill, machine, expectHash: r.layer?.settingsHash || null });
export const overlayUrl = (role: string, machine: string) => `/api/armory/library/role-overlay?${new URLSearchParams({ role, machine }).toString()}`;
export const overlayBody = (role: string, machine: string, text: string, expectHash: string | null) => ({ role, machine, text, expectHash });
/** The built-in role an armory role extends, when the library lists it. */
export const extendsBuiltin = (lib: LibraryC2, r: Pick<LibRole, 'extends'>) => (r.extends ? lib.builtin?.roles.find(b => b.name === r.extends) || null : null);

// ---------- role files and settings (contract C2, section 2) ----------

export interface RoleRead { section: string; role: string; hash: string; settingsHash: string; settings: Record<string, any>; files: { path: string; size: number; text: string | null }[] }
export const roleUrl = (section: string, role: string) => `/api/armory/library/role?${new URLSearchParams({ section, role }).toString()}`;
/** The files a role editor offers: ROLE.md, README.md and skills/<x>/... (longhall.json is changed through role-settings). */
export const ROLE_EDITABLE = (path: string) => path === 'ROLE.md' || path === 'README.md' || /^skills\/[^/]+\/.+/.test(path);

/** POST /api/armory/library/role: only the files that changed. */
export function roleSaveBody(read: Pick<RoleRead, 'section' | 'role' | 'hash' | 'files'>, drafts: Record<string, string>) {
  const files = Object.entries(drafts).filter(([p, v]) => ROLE_EDITABLE(p) && (read.files.find(f => f.path === p)?.text ?? null) !== v).map(([path, content]) => ({ path, content }));
  return { section: read.section, role: read.role, files, expectHash: read.hash };
}

export interface RoleSettingsForm { title: string; description: string; model: string; effort: string }
export const roleSettingsForm = (s: Record<string, any> | null | undefined): RoleSettingsForm => ({
  title: typeof s?.title === 'string' ? s.title : '', description: typeof s?.description === 'string' ? s.description : '',
  model: typeof s?.model === 'string' ? s.model : '', effort: typeof s?.effort === 'string' ? s.effort : '',
});
/** POST /api/armory/library/role-settings with only the keys that changed (an empty field removes the key). */
export function roleSettingsBody(section: string, role: string, expectHash: string | null | undefined, before: RoleSettingsForm, after: Partial<RoleSettingsForm> & { replacePrompt?: boolean }) {
  const set: Record<string, string | boolean | null> = {};
  for (const k of ['title', 'description', 'model', 'effort'] as const) {
    if (after[k] === undefined) continue;
    const v = after[k]!.trim();
    if (v !== before[k].trim()) set[k] = v || null;
  }
  if (typeof after.replacePrompt === 'boolean') set.replacePrompt = after.replacePrompt;
  return { section, role, set, expectHash: expectHash || null };
}

/** The skills a role carries itself (files under skills/<x>/), each with its files. */
export function roleOwnSkills(files: { path: string }[]): { name: string; paths: string[] }[] {
  const by = new Map<string, string[]>();
  for (const f of files) { const m = /^skills\/([^/]+)\/(.+)$/.exec(f.path); if (m) by.set(m[1], [...(by.get(m[1]) || []), f.path]); }
  return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, paths]) => ({ name, paths: paths.sort((a, b) => (a.endsWith('/SKILL.md') ? -1 : b.endsWith('/SKILL.md') ? 1 : a.localeCompare(b))) }));
}

// ---------- remove a copy from a project (contract C2, section 4) ----------

export interface RemoveDryRun { dryRun: true; path: string; tracked: boolean; link: boolean; files: number; backup: string; branch: string | null; dirty: boolean }
export interface RemoveDone { removed: true; path: string; tracked: boolean; backup: string | null; committed: string | null; notes: string[] }
export const TRACKED_WARNING = 'This folder is tracked in git: the removal will show in git status of that checkout.';
export const COMMIT_LABEL = 'Commit the removal there (local commit, no push)';

export const removeBody = (c: { projectId: string; node: string; dir: 'claude' | 'agents' }, skill: string, opts: { confirm?: boolean; commit?: boolean } = {}) => ({
  project: c.projectId, skill, node: c.node, dir: c.dir, ...(opts.confirm ? { confirm: true } : {}), ...(opts.confirm && opts.commit ? { commit: true } : {}),
});

export interface RemoveModel { title: string; lines: string[]; tracked: string | null; offerCommit: boolean; dirty: string | null; confirm: string }
/** The confirm dialog of "Remove from this project", from the hub's dry run. */
export function removeModel(d: RemoveDryRun, c: { project: string; node: string }, skill: string): RemoveModel {
  const lines = [
    `Folder: ${d.path} on ${c.node}${d.link ? ' (a link: only the link is removed)' : `, ${plural(d.files, 'file')}`}.`,
    d.link ? 'Nothing is copied: the link points elsewhere and that folder stays.' : `It is first copied to ${d.backup}, then removed.`,
  ];
  if (d.branch) lines.push(`The checkout is on the branch ${d.branch}.`);
  return {
    title: `Remove ${skill} from ${c.project} on ${c.node}?`, lines,
    tracked: d.tracked ? TRACKED_WARNING : null, offerCommit: d.tracked,
    dirty: d.dirty ? `The checkout has other uncommitted changes${d.tracked ? ': a commit takes only this folder, the other changes stay as they are' : ''}.` : null,
    confirm: 'Remove from this project',
  };
}
/** What the copy row says after the removal, the hub's notes included. */
export function removedText(r: RemoveDone, c: { project: string; node: string }, skill: string): string {
  const parts = [`${skill} was removed from ${c.project} on ${c.node}.`];
  if (r.backup) parts.push(`A copy is kept in ${r.backup}.`);
  if (r.committed) parts.push(`Committed locally as ${r.committed.slice(0, 12)} (not pushed).`);
  else if (r.tracked) parts.push('The removal shows in git status of that checkout.');
  return [...parts, ...(r.notes || [])].join(' ');
}

// ---------- answer a question on another model (contract C2, section 5) ----------

export const ANSWER_ON_MODEL_HELP = 'The turn is interrupted, the model is switched for this session, and your answers are sent as a message.';
export const QUEUED_NOTE = 'applies when this turn ends';

/** "fable" -> "Fable", "claude-opus-5-5" -> "Opus 5.5" */
export function modelLabel(m: string | null | undefined): string {
  if (!m) return '?';
  // the context window suffix goes first: "claude-sonnet-5-6[1m]" -> "Sonnet 5.6 1M" (before 0.29.7: "Sonnet-5-6 1M")
  const ctx = /\[1m\]$/i.test(m) ? ' 1M' : '';
  const x = m.replace(/\[1m\]$/i, '').replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1') + ctx;
  return x.charAt(0).toUpperCase() + x.slice(1);
}

/** Whether a pending form can be answered on another model: a Claude Code question form, the machine announces the feature. */
export function answerOnModelOffered(x: { tool: string; features: string[] | null | undefined; toolName: string | null | undefined; event?: string | null; canSet: boolean }): boolean {
  return x.tool === 'claude' && x.canSet && x.toolName === 'AskUserQuestion' && x.event !== 'CodexApproval' && !!x.features?.includes('answer-on-model');
}

export interface AnswerOnModel { reqId: string; model: string }
/** The status line's text for a model picked while a question waits. */
export const pendingModelText = (current: string, next: string) => `${modelLabel(current)} -> ${modelLabel(next)}, when you answer`;
export const answerLabel = (model: string | null | undefined) => (model ? `Answer on ${modelLabel(model)}` : 'Send answer');
/** The respond body: the usual answers, plus the model when one was picked. */
export const answerBody = (answers: string[], ui: any, model?: string | null) => ({ decision: 'allow' as const, answers, ...(ui ? { ui } : {}), ...(model ? { model } : {}) });

export type AnswerStep = { step: 'interrupt' | 'idle' | 'model' | 'message'; ok: boolean; detail?: string };
const STEP_TEXT: Record<AnswerStep['step'], string> = { interrupt: 'Interrupting', idle: 'Waiting for the session', model: 'Switching model', message: 'Sending answers' };
/** The progress line while the request runs (the agent answers once, at the end): the step the time suggests. */
export function answerPhase(elapsedMs: number): string {
  return elapsedMs < 1500 ? `${STEP_TEXT.interrupt}…` : elapsedMs < 4000 ? `${STEP_TEXT.model}…` : `${STEP_TEXT.message}…`;
}
/** The result of an answer on another model from its `steps`: tone and one line. */
export function answerResult(r: { mode?: string; model?: string; steps?: AnswerStep[] }, wanted: string): { tone: 'ok' | 'warn'; text: string; steps: string[] } {
  const steps = (r.steps || []).map(s => `${STEP_TEXT[s.step] || s.step}: ${s.ok ? 'done' : 'failed'}${s.detail ? ` (${s.detail})` : ''}`);
  if (r.mode === 'resent-same-model') {
    const why = (r.steps || []).find(s => s.step === 'model' && !s.ok)?.detail;
    return { tone: 'warn', steps, text: `The model could not be switched to ${modelLabel(wanted)}${why ? ` (${why})` : ''}: your answers were sent on the current model.` };
  }
  return { tone: 'ok', steps, text: `Answered on ${modelLabel(r.model || wanted)}: the turn was interrupted, the model switched and your answers sent.` };
}
