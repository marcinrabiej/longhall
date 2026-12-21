// Longhall routines: pure functions - definition validation, cron tick detection (in the server time zone, DST aware),
// run policies (concurrency, skip while an order is running, weekly limit threshold), and for session routines (0.15.0,
// routines v2) the end-of-run decision, usage snapshot, summary and the max-age alarm.
// The service with the database, hub and orders: routinesvc.mts.
import { createHash } from 'node:crypto';
import { parseCron, findCronTick, nextCronTick, describeCron, localKey, localParts } from '../../collector/src/lib/cron.mjs';
import { ruleListError, envError } from '../../agent/src/recipe.mjs';
import { writablePath } from '../../agent/src/armory/model.mjs';
import { systemTimeZone } from './config.mjs';
import { DEFAULT_LIMIT_ID } from '../../agent/src/limits/model.mjs';
export const DEFAULT_LIMIT_THRESHOLD = 85;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODES = ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk'];

/** Template of the order created on every routine run. */
export interface RoutineTemplate {
  title: string; brief: string; machine: string; cwd: string; role?: string | null;
  model?: string | null; effort?: string | null; permissionMode?: string | null; worktree?: boolean | null;
  /** 0.24.0: account profile of the order's session (none = the default profile, never the active one) */
  profile?: string | null;
}

/**
 * 0.15.0: a session routine - every run is a normal Longhall session (tmux) on `machine`, its first message the prompt
 * file of an armory. `skipPermissions` = `--dangerously-skip-permissions` (set only by the scheduler, see hub SCHEDULER).
 */
export interface RoutineSession {
  machine: string; cwd: string; model?: string | null; effort?: string | null;
  /** 0.24.0: account profile of the runs and their steps (none = the default profile, never the active one) */
  profile?: string | null;
  /** default (ask) / acceptEdits / plan / auto; bypassPermissions is forbidden */
  permissionMode?: string | null;
  skipPermissions?: boolean;
  allowedTools?: string[]; disallowedTools?: string[];
  /** armory name + path of the markdown prompt (default routines/<name>.md) */
  prompt: { armory: string; path?: string | null };
  /**
   * 0.15.1: environment of the run's claude process and of its steps (`{KEY: value}`, LONGHALL_* reserved), e.g.
   * EXAMPLEAPP_SCHEDULER_HOST=0 so a repo's SessionStart hook does not start other scheduled jobs inside the run.
   */
  env?: Record<string, string>;
  /**
   * 0.15.1: deterministic shell steps around the session (bash -lc on the routine's machine, in cwd): `pre` before it
   * (exit 0 = start, exit 3 = not due -> skipped_pre, other = pre_failed), `post` after a successful run (or after any
   * result once the session phase began, with `postAlways`; non-zero = post_failed). Delivery (PDF, e-mail, state
   * stamp, commit) belongs here, not in the prompt, so it never depends on the model.
   */
  pre?: string | null; post?: string | null; postAlways?: boolean;
  /** minutes per step before its process group is killed (default 15) */
  stepTimeoutMin?: number;
  /**
   * 0.29.0: after a successful post step the hub sends a message file from the routine's machine to a Longhall session
   * on any machine (through the session inbox, like a team message). See RoutineDeliver.
   */
  deliver?: RoutineDeliver | null;
}

/**
 * 0.29.0: where the post step's message goes. The message file is the path the post step wrote into
 * `$LONGHALL_DELIVER_FILE` (one line; relative to cwd or absolute), else `file`: a path relative to cwd or absolute
 * with `{date}` (LONGHALL_DATE) and `{run}` (LONGHALL_RUN_ID) placeholders and `*` / `?` wildcards in file and
 * directory names - the newest match changed since the run started. No file = nothing is sent.
 */
export interface RoutineDeliver {
  /** target machine and session (full session id, or the session's exact name) */
  machine: string; sessionId: string;
  file: string | null;
  /** message type, as `team send`: result (default), blocker, question or fyi */
  kind: DeliverKind;
}
export const DELIVER_KINDS = ['result', 'blocker', 'question', 'fyi'] as const;
export type DeliverKind = typeof DELIVER_KINDS[number];
/** 0.29.0: the longest message a routine delivers (characters); a longer file fails the delivery, never cut */
export const DELIVER_TEXT_MAX = 20000;
export const DELIVER_FILE_MAX = 500;

/** Validates `session.deliver` (null = none). */
export function deliverDef(v: any, hasPost: boolean): RoutineDeliver | null {
  const bad = (m: string) => { throw new RoutineError('PARAMS', m); };
  if (v === undefined || v === null) return null;
  if (typeof v !== 'object' || Array.isArray(v)) bad('session.deliver: {machine, sessionId, file?, kind?}');
  if (typeof v.machine !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v.machine.trim())) bad('session.deliver.machine: a machine name');
  if (typeof v.sessionId !== 'string' || !v.sessionId.trim() || v.sessionId.trim().length > 200 || /[\n\r\0]/.test(v.sessionId)) bad('session.deliver.sessionId: the full session id or the exact session name');
  let file: string | null = null;
  if (v.file !== undefined && v.file !== null && !(typeof v.file === 'string' && !v.file.trim())) {
    if (typeof v.file !== 'string') bad('session.deliver.file: a path (text)');
    file = v.file.trim();
    if (file!.length > DELIVER_FILE_MAX) bad(`session.deliver.file: up to ${DELIVER_FILE_MAX} characters`);
    if (/[\n\r\0]/.test(file!)) bad('session.deliver.file: one line');
    if (file!.split('/').includes('..')) bad('session.deliver.file: no ".." in the path');
    if (file!.endsWith('/')) bad('session.deliver.file: a file, not a directory');
  }
  const kind = v.kind === undefined || v.kind === null || v.kind === '' ? 'result' : v.kind;
  if (!(DELIVER_KINDS as readonly string[]).includes(kind)) bad(`session.deliver.kind: one of ${DELIVER_KINDS.join(', ')}`);
  if (!hasPost) bad('session.deliver: needs a post step - the message is read after it (the post step writes the file, or its path into $LONGHALL_DELIVER_FILE)');
  return { machine: v.machine.trim(), sessionId: v.sessionId.trim(), file, kind };
}

export const SESSION_MODES = ['default', 'acceptEdits', 'plan', 'auto'];
/** 0.15.1 steps: the size limit of one step's commands, the default timeout, the "not due" exit code of a pre step */
export const STEP_COMMAND_MAX = 8000;
export const DEFAULT_STEP_TIMEOUT_MIN = 15;
export const STEP_SKIP_EXIT = 3;
export const defaultPromptPath = (name: string) => `routines/${name}.md`;

export interface RoutineInput {
  name: string; cron: string; template?: RoutineTemplate | null;
  /** 0.15.0: session routine definition; without it the routine creates orders from `template` (as before) */
  session?: RoutineSession | null;
  /** 0.15.0: time zone of the schedule (IANA); default the server time zone */
  tz?: string | null;
  /** 0.15.0: notify when there was no successful run for this many hours; null = no alarm */
  maxAgeHours?: number | null;
  enabled?: boolean; maxConcurrent?: number; skipIfRunning?: boolean;
  /** % of the limit from which runs are skipped; null = no threshold */
  limitThresholdPct?: number | null;
  /** the plan limit the threshold applies to (0.13.0, e.g. anthropic:week:fable); null = the Anthropic weekly limit */
  limitId?: string | null;
  /**
   * 0.22.0: several limit rules, each with its own limit: `skipAtPct` skips a run that would start at or above it,
   * `stopAtPct` interrupts a running run (the session stays open). A run starts only when every rule allows it.
   * `[]` = no limit conditions; `null` = drop the rules (back to limitThresholdPct / limitId). When given, the legacy
   * fields of the same request are ignored and mirror the first rule.
   */
  limitRules?: LimitRuleInput[] | null;
  /** 0.22.0: retry a cron run skipped at a limit once, within this many hours, when the limit allows it; null = off */
  limitRetryHours?: number | null;
  /**
   * 0.26.15 (owner, 6.12): use what is left of a limit before it resets - one extra run when the limit resets within
   * `hours` and its use is below `belowPct`; once per limit window. With it the cron schedule may be empty ('').
   */
  resetUse?: ResetUse | null;
  /** after this many minutes the order session is interrupted and the order marked; null = no limit */
  maxRuntimeMin?: number | null;
  /** after the report (review) end the order session (result and usage stay in the order) */
  closeSession?: boolean;
  test?: boolean;
}

export class RoutineError extends Error { constructor(public code: string, message: string) { super(message); } }

// ---------- 0.22.0: limit rules ----------

export interface LimitRuleInput { limitId: string; skipAtPct?: number | null; stopAtPct?: number | null }
/** One limit condition of a routine: skip a start at or above `skipAtPct`, stop a running run at or above `stopAtPct`. */
export interface LimitRule { limitId: string; skipAtPct: number | null; stopAtPct: number | null }
export const LIMIT_RULES_MAX = 6;
export const LIMIT_RETRY_HOURS_MAX = 168;
const LIMIT_ID_RE = /^[a-z0-9][a-z0-9:._-]{1,120}$/;

/** Checks a rule list (duplicates, stop above skip); returns an error message or null. */
function ruleSetError(rules: LimitRule[], k = 'limitRules'): string | null {
  const seen = new Set<string>();
  for (const [n, x] of rules.entries()) {
    if (seen.has(x.limitId)) return `${k}[${n}].limitId: ${x.limitId} is used by another rule - one rule per limit`;
    seen.add(x.limitId);
    if (x.skipAtPct === null && x.stopAtPct === null) return `${k}[${n}]: give skipAtPct, stopAtPct or both`;
    if (x.skipAtPct !== null && x.stopAtPct !== null && !(x.stopAtPct > x.skipAtPct)) return `${k}[${n}].stopAtPct: must be greater than skipAtPct (${x.stopAtPct} <= ${x.skipAtPct})`;
  }
  return null;
}

/** Validates and normalizes `limitRules` of a routine input (throws RoutineError PARAMS). */
// ---------- 0.26.15: use what is left before the reset ----------

export interface ResetUse { limitId: string; hours: number; belowPct: number }
export const RESET_USE_HOURS_MAX = 72;
/** No run when the reset is closer than this: too late to do anything useful. */
export const RESET_USE_MIN_LEFT_MS = 10 * 60e3;

export function resetUseInput(v: unknown): ResetUse {
  const bad = (m: string) => { throw new RoutineError('PARAMS', `resetUse${m}`); };
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad(': {limitId, hours, belowPct}, or null (off)');
  const x = v as any;
  if (typeof x.limitId !== 'string' || !LIMIT_ID_RE.test(x.limitId)) bad('.limitId: a limit id such as anthropic:week:all');
  if (!Number.isInteger(x.hours) || x.hours < 1 || x.hours > RESET_USE_HOURS_MAX) bad(`.hours: whole hours 1-${RESET_USE_HOURS_MAX}`);
  if (!Number.isInteger(x.belowPct) || x.belowPct < 1 || x.belowPct > 99) bad('.belowPct: a whole % from 1 to 99');
  return { limitId: x.limitId, hours: x.hours, belowPct: x.belowPct };
}

export function parseResetUse(t: string | null | undefined): ResetUse | null {
  if (!t) return null;
  try { const x = JSON.parse(t); return x && typeof x.limitId === 'string' && Number.isFinite(x.hours) && Number.isFinite(x.belowPct) ? x : null; } catch { return null; }
}

/** The limit window a run belongs to: its reset time to the hour (readings of one window differ by seconds). */
export const resetKey = (resetsAt: string) => new Date(Math.round(Date.parse(resetsAt) / 3600e3) * 3600e3).toISOString();

/**
 * A run is due when the limit resets within `hours` (and not in the last 10 minutes), its use is known and below
 * `belowPct`, and this window has had no run yet (`lastKey`).
 */
export function resetUseDue(ru: ResetUse, l: { pct: number | null; resetsAt: string | null; label?: string | null }, nowMs: number, lastKey: string | null | undefined): { key: string; note: string } | null {
  if (l.pct == null || !l.resetsAt) return null;
  const left = Date.parse(l.resetsAt) - nowMs;
  if (!Number.isFinite(left) || left <= RESET_USE_MIN_LEFT_MS || left > ru.hours * 3600e3) return null;
  if (!(l.pct < ru.belowPct)) return null;
  const key = resetKey(l.resetsAt);
  if (key === lastKey) return null;
  const h = Math.floor(left / 3600e3), m = Math.round((left % 3600e3) / 60e3);
  const name = l.label || ru.limitId;
  return { key, note: `before the reset: ${name} at ${Math.round(l.pct)}% (below ${ru.belowPct}%), resets in ${h ? `${h} h ` : ''}${m} min` };
}

export function limitRulesInput(v: unknown): LimitRule[] {
  const bad = (m: string): never => { throw new RoutineError('PARAMS', m); };
  if (!Array.isArray(v)) bad('limitRules: a list of {limitId, skipAtPct, stopAtPct}, [] or null');
  const list = v as any[];
  if (list.length > LIMIT_RULES_MAX) bad(`limitRules: up to ${LIMIT_RULES_MAX} rules`);
  const pct = (x: unknown, k: string): number | null => {
    if (x === undefined || x === null) return null;
    if (typeof x !== 'number' || !Number.isFinite(x) || !(x > 0 && x <= 100)) bad(`${k}: a % above 0 and up to 100, or null`);
    return x as number;
  };
  const out = list.map((x, n): LimitRule => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) bad(`limitRules[${n}]: {limitId, skipAtPct, stopAtPct}`);
    if (typeof x.limitId !== 'string' || !LIMIT_ID_RE.test(x.limitId)) bad(`limitRules[${n}].limitId: a limit id such as anthropic:week:all`);
    return { limitId: x.limitId, skipAtPct: pct(x.skipAtPct, `limitRules[${n}].skipAtPct`), stopAtPct: pct(x.stopAtPct, `limitRules[${n}].stopAtPct`) };
  });
  const e = ruleSetError(out);
  if (e) bad(e);
  return out;
}

/** The stored rules (`routines.limit_rules`) or null when the column is empty / unreadable. */
function storedRules(t: unknown): LimitRule[] | null {
  if (t === null || t === undefined || t === '') return null;
  try {
    const x = JSON.parse(String(t));
    if (!Array.isArray(x)) return null;
    return x.filter(r => r && typeof r.limitId === 'string').map(r => ({ limitId: r.limitId, skipAtPct: typeof r.skipAtPct === 'number' ? r.skipAtPct : null, stopAtPct: typeof r.stopAtPct === 'number' ? r.stopAtPct : null }));
  } catch { return null; }
}

/**
 * The effective limit rules of a routine row: `limit_rules` when set; otherwise the legacy single threshold
 * (`limit_threshold` on `limit_id`, default the Anthropic weekly limit) as one skip rule, or none.
 */
export function limitRulesOf(row: { limit_rules?: string | null; limit_threshold?: number | null; limit_id?: string | null } | null | undefined): LimitRule[] {
  if (!row) return [];
  const st = storedRules(row.limit_rules);
  if (st) return st;
  return row.limit_threshold !== null && row.limit_threshold !== undefined ? [{ limitId: row.limit_id || DEFAULT_LIMIT_ID, skipAtPct: row.limit_threshold, stopAtPct: null }] : [];
}

/** The legacy columns mirroring the first rule (an older hub still sees a sensible threshold). */
export function legacyMirror(rules: LimitRule[]): { limit_threshold: number | null; limit_id: string | null } {
  const f = rules[0];
  return { limit_threshold: f?.skipAtPct ?? null, limit_id: f ? (f.limitId === DEFAULT_LIMIT_ID ? null : f.limitId) : null };
}

/**
 * A pending retry of a cron run skipped at a limit (`routines.limit_retry`, JSON): the skipped tick, the end of the
 * retry window, the next check, and the routine's `updated_at` when it was stored (an edit since drops it).
 */
export interface LimitRetry { tickMs: number; key: string; until: number; nextTryMs: number; updatedAt: string | null }
export function parseLimitRetry(t: string | null | undefined): LimitRetry | null {
  if (!t) return null;
  try { const x = JSON.parse(t); return x && Number.isFinite(x.tickMs) && Number.isFinite(x.until) && Number.isFinite(x.nextTryMs) ? x : null; } catch { return null; }
}
/** When a retry checks the limits next: 5 minutes from now, or a minute after the latest known reset of the blocking limits. */
export function retryNextTry(nowMs: number, resets: (string | null | undefined)[]): number {
  const r = resets.map(x => (x ? Date.parse(x) : NaN)).filter(Number.isFinite);
  return Math.max(nowMs + 5 * 60e3, r.length ? Math.max(...r) + 60e3 : 0);
}

/** Validates and normalizes a session definition (the name gives the default prompt path). */
export function sessionDef(x: any, name: string): RoutineSession {
  const bad = (m: string) => { throw new RoutineError('PARAMS', m); };
  if (!x || typeof x !== 'object') bad('session: {machine, cwd, prompt: {armory, path}, ...}');
  for (const k of ['machine', 'cwd'] as const) if (typeof x[k] !== 'string' || !x[k].trim()) bad(`session.${k}: required`);
  if (!x.cwd.startsWith('/')) bad('session.cwd: absolute path');
  if (x.effort && !EFFORTS.includes(x.effort)) bad(`session.effort: one of ${EFFORTS.join(', ')}`);
  if (x.permissionMode === 'bypassPermissions') throw new RoutineError('FORBIDDEN', 'bypassPermissions is forbidden in Longhall (use the skip-permissions switch of the routine)');
  if (x.permissionMode && !SESSION_MODES.includes(x.permissionMode)) bad(`session.permissionMode: one of ${SESSION_MODES.join(', ')}`);
  if (x.skipPermissions !== undefined && typeof x.skipPermissions !== 'boolean') bad('session.skipPermissions: true | false');
  if (x.profile != null && x.profile !== '' && (typeof x.profile !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(x.profile))) bad('session.profile: a profile id');
  if (x.model !== undefined && x.model !== null && (typeof x.model !== 'string' || !/^[A-Za-z0-9._\[\]:-]{1,80}$/.test(x.model))) bad('session.model: a model name');
  const rules = (v: any, k: string) => { const list = v === undefined || v === null ? [] : v; const e = ruleListError(list, `session.${k}`); if (e) bad(e); return [...new Set((list as string[]).map(r => r.trim()))]; };
  const allowedTools = rules(x.allowedTools, 'allowedTools'), disallowedTools = rules(x.disallowedTools, 'disallowedTools');
  // 0.15.1 environment and steps
  const envIn = x.env === undefined || x.env === null ? {} : x.env;
  const ee = envError(envIn, 'session.env', { max: 30, reserved: 'LONGHALL_' });
  if (ee) bad(ee);
  const step = (k: 'pre' | 'post'): string | null => {
    const v = x[k];
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return null;
    if (typeof v !== 'string') bad(`session.${k}: shell commands (text)`);
    if (v.length > STEP_COMMAND_MAX) bad(`session.${k}: up to ${STEP_COMMAND_MAX} characters`);
    if (v.includes('\0')) bad(`session.${k}: no NUL characters`);
    return v.replace(/\r\n/g, '\n');
  };
  const pre = step('pre'), post = step('post');
  const deliver = deliverDef(x.deliver, !!post);
  if (x.postAlways !== undefined && x.postAlways !== null && typeof x.postAlways !== 'boolean') bad('session.postAlways: true | false');
  const stepTimeoutMin = x.stepTimeoutMin === undefined || x.stepTimeoutMin === null ? DEFAULT_STEP_TIMEOUT_MIN : x.stepTimeoutMin;
  if (!Number.isInteger(stepTimeoutMin) || stepTimeoutMin < 1 || stepTimeoutMin > 240) bad('session.stepTimeoutMin: 1-240 minutes');
  const pr = x.prompt;
  if (!pr || typeof pr !== 'object' || typeof pr.armory !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(pr.armory)) bad('session.prompt.armory: armory name');
  const path = pr.path ? String(pr.path).trim() : defaultPromptPath(name);
  if (!path.startsWith('routines/') || !path.endsWith('.md') || !writablePath(path)) bad('session.prompt.path: a markdown file under routines/ (e.g. routines/<name>.md)');
  return {
    machine: x.machine.trim(), cwd: x.cwd.replace(/\/+$/, '') || '/', model: x.model || null, effort: x.effort || null,
    permissionMode: x.permissionMode || 'default', skipPermissions: x.skipPermissions === true, allowedTools, disallowedTools,
    profile: x.profile && x.profile !== 'default' ? x.profile : null,
    prompt: { armory: pr.armory, path },
    env: { ...envIn }, pre, post, postAlways: x.postAlways === true, stepTimeoutMin, deliver,
  };
}

export function validTimeZone(tz: string): boolean { try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; } catch { return false; } }

/** Validates and normalizes a definition (partial = update). Returns database columns. */
export function routineRow(i: Partial<RoutineInput>, partial = false, currentName?: string, cur?: any): Record<string, any> {
  const bad = (m: string) => { throw new RoutineError('PARAMS', m); };
  const out: Record<string, any> = {};
  if (!partial || i.name !== undefined) {
    if (typeof i.name !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,59}$/.test(i.name)) bad('name: 2-60 characters [a-z0-9_-], starting with a letter or digit');
    out.name = i.name;
  }
  if (i.resetUse !== undefined) out.reset_use = i.resetUse === null ? null : JSON.stringify(resetUseInput(i.resetUse));
  if (!partial || i.cron !== undefined) {
    if (typeof i.cron !== 'string') bad('cron: 5-field expression');
    // 0.26.15: no schedule ('') when the routine runs only before the reset
    if (i.cron!.trim() !== '') { try { parseCron(i.cron!); } catch (e: any) { bad(`cron: ${e.message}`); } }
    out.cron = i.cron!.trim().replace(/\s+/g, ' ');
  }
  {
    const cron = out.cron !== undefined ? out.cron : cur?.cron;
    const ru = out.reset_use !== undefined ? out.reset_use : cur?.reset_use;
    if ((!partial || out.cron !== undefined || out.reset_use !== undefined) && cron === '' && !ru) bad('cron: 5-field expression (an empty schedule only with resetUse)');
  }
  if (i.session !== undefined && i.session !== null) {
    out.session = JSON.stringify(sessionDef(i.session, i.name || currentName || 'routine'));
    if (!partial || i.template === undefined) out.template = 'null';
  } else if (!partial && (i.template === undefined || i.template === null)) bad('template or session: a routine creates orders (template) or sessions (session)');
  if (i.template !== undefined && i.template !== null && !out.session) {
    const t = i.template as RoutineTemplate;
    if (!t || typeof t !== 'object') bad('template: {title, brief, machine, cwd, ...}');
    for (const k of ['title', 'brief', 'machine', 'cwd'] as const) if (typeof t[k] !== 'string' || !t[k].trim()) bad(`template.${k}: required`);
    if (t.title.length > 200) bad('template.title: up to 200 characters');
    if (t.brief.length > 20000) bad('template.brief: up to 20000 characters');
    if (!t.cwd.startsWith('/')) bad('template.cwd: absolute path');
    if (t.role && !/^[A-Za-z0-9_-]+$/.test(t.role)) bad('template.role: role name');
    if (t.effort && !EFFORTS.includes(t.effort)) bad(`template.effort: one of ${EFFORTS.join(', ')}`);
    if (t.permissionMode === 'bypassPermissions') throw new RoutineError('FORBIDDEN', 'bypassPermissions is forbidden in Longhall');
    if (t.permissionMode && !MODES.includes(t.permissionMode)) bad(`template.permissionMode: one of ${MODES.join(', ')}`);
    if (t.profile != null && t.profile !== '' && (typeof t.profile !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(t.profile))) bad('template.profile: a profile id');
    const clean: RoutineTemplate = { title: t.title.trim(), brief: t.brief, machine: t.machine, cwd: t.cwd.replace(/\/+$/, '') || '/', role: t.role || null, model: t.model || null, effort: t.effort || null, permissionMode: t.permissionMode || 'default', worktree: t.worktree === undefined ? null : t.worktree, profile: t.profile && t.profile !== 'default' ? t.profile : null };
    out.template = JSON.stringify(clean);
    if (partial) out.session = null; // an order template turns a session routine back into an order routine
  }
  if (i.tz !== undefined && i.tz !== null && i.tz !== '') {
    if (typeof i.tz !== 'string' || !validTimeZone(i.tz)) bad('tz: an IANA time zone such as Europe/Berlin');
    out.tz = i.tz;
  }
  if (i.maxAgeHours !== undefined || (!partial && i.session)) {
    const v = i.maxAgeHours ?? null;
    if (v !== null && (typeof v !== 'number' || !(v > 0 && v <= 24 * 90))) bad('maxAgeHours: 1-2160 or null');
    out.max_age_hours = v;
  }
  if (i.enabled !== undefined || !partial) out.enabled = i.enabled === false ? 0 : 1;
  if (i.maxConcurrent !== undefined || !partial) {
    const n = i.maxConcurrent ?? 1;
    if (!Number.isInteger(n) || n < 1 || n > 10) bad('maxConcurrent: 1-10');
    out.max_concurrent = n;
  }
  if (i.skipIfRunning !== undefined || !partial) out.skip_if_running = i.skipIfRunning === false ? 0 : 1;
  if (i.limitRules !== undefined && i.limitRules !== null) {
    // 0.22.0: the rules win; the legacy columns mirror the first rule
    const rules = limitRulesInput(i.limitRules);
    out.limit_rules = JSON.stringify(rules);
    Object.assign(out, legacyMirror(rules));
  } else {
    if (i.limitRules === null) out.limit_rules = null; // back to the legacy threshold columns
    if (i.limitThresholdPct !== undefined || !partial) {
      const v = i.limitThresholdPct === undefined ? DEFAULT_LIMIT_THRESHOLD : i.limitThresholdPct;
      if (v !== null && (typeof v !== 'number' || !(v > 0 && v <= 100))) bad('limitThresholdPct: 1-100 or null');
      out.limit_threshold = v;
    }
    if (i.limitId !== undefined || !partial) {
      const v = i.limitId === undefined || i.limitId === '' ? null : i.limitId;
      if (v !== null && (typeof v !== 'string' || !LIMIT_ID_RE.test(v))) bad('limitId: a limit id such as anthropic:week:all, or null');
      out.limit_id = v;
    }
    // an update with only the legacy fields of a routine with rules: they rewrite the first rule, the others stay
    const rules0 = i.limitRules === undefined && partial && cur ? storedRules(cur.limit_rules) : null;
    if (rules0 && (i.limitThresholdPct !== undefined || i.limitId !== undefined)) {
      const rules = rules0.map(x => ({ ...x }));
      const first: LimitRule = rules[0] ? { ...rules[0] } : { limitId: DEFAULT_LIMIT_ID, skipAtPct: null, stopAtPct: null };
      if (i.limitId !== undefined) first.limitId = out.limit_id || DEFAULT_LIMIT_ID;
      if (i.limitThresholdPct !== undefined) first.skipAtPct = out.limit_threshold;
      if (first.skipAtPct === null && first.stopAtPct === null) { if (rules.length) rules.shift(); }
      else if (rules.length) rules[0] = first; else rules.push(first);
      const e = ruleSetError(rules);
      if (e) bad(`${e} (after applying limitThresholdPct / limitId to the first rule)`);
      out.limit_rules = JSON.stringify(rules);
      Object.assign(out, legacyMirror(rules));
    }
  }
  if (i.limitRetryHours !== undefined) {
    const v = i.limitRetryHours;
    if (v !== null && (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > LIMIT_RETRY_HOURS_MAX)) bad(`limitRetryHours: whole hours 1-${LIMIT_RETRY_HOURS_MAX}, or null (off)`);
    out.limit_retry_hours = v;
  }
  if (i.maxRuntimeMin !== undefined || !partial) {
    const v = i.maxRuntimeMin === undefined ? 60 : i.maxRuntimeMin;
    if (v !== null && (!Number.isInteger(v) || v < 1 || v > 24 * 60)) bad('maxRuntimeMin: 1-1440 or null');
    out.max_runtime_min = v;
  }
  if (i.closeSession !== undefined || !partial) out.close_session = i.closeSession === false ? 0 : 1;
  if (i.test !== undefined || !partial) out.test = i.test ? 1 : 0;
  return out;
}

/**
 * Tick to run: the last cron tick in the window [now - lookbackMin, now] whose key (wall clock in tz) differs from the
 * last executed one and that is not earlier than notBeforeMs (routine creation/enable time).
 * Ticks missed before the window (server down) are not caught up.
 */
export function dueTick(cron: string, nowMs: number, lastKey: string | null, notBeforeMs: number, tz = systemTimeZone(), lookbackMin = 2): { tickMs: number; key: string } | null {
  const spec = parseCron(cron);
  const t = findCronTick(spec, nowMs, tz, lookbackMin);
  if (t === null || t < Math.floor(notBeforeMs / 60000) * 60000 + (notBeforeMs % 60000 ? 60000 : 0)) return null;
  const key = localKey(t, tz);
  if (key === lastKey) return null;
  return { tickMs: t, key };
}

/**
 * 0.17.2: catching up a tick lost in a server restart (15.11: a daily 22:30 tick was taken by the old
 * process, which a deploy killed during the limit probe, before the run was recorded; the new process saw the tick as
 * done). A minute after the scheduler starts, once: the latest tick within CATCHUP_MIN that no run of the routine (of
 * any result) was recorded at or after, and not before the routine's last edit, runs once. Older ticks are not caught
 * up: a report hours late is worse than the next one on time, and only the latest tick ever runs, never a backlog.
 */
export const CATCHUP_MIN = 30;
export const CATCHUP_DELAY_MS = 60e3;
export function missedTick(cron: string, nowMs: number, notBeforeMs: number, lastRunAtMs: number | null, tz = systemTimeZone(), windowMin = CATCHUP_MIN): { tickMs: number; key: string } | null {
  const t = findCronTick(parseCron(cron), nowMs, tz, windowMin);
  if (t === null || t < Math.floor(notBeforeMs / 60000) * 60000 + (notBeforeMs % 60000 ? 60000 : 0)) return null;
  if (lastRunAtMs !== null && lastRunAtMs >= t) return null;
  return { tickMs: t, key: localKey(t, tz) };
}

/** HH:MM of a tick on the routine's wall clock. */
export function tickLabel(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

export interface PolicyCtx {
  /** 0.15.0: what a running unit is called in reasons (order routines: "order", session routines: "run") */
  unit?: 'order' | 'run';
  /** orders of this routine whose session is working or waiting (in_progress, waiting) + starts in flight */
  running: number;
  /** current % of the routine's limit (reconciled reading or test override); null = no reading */
  limitPct: number | null;
  limitSource?: string | null;
  /** label of a limit other than the default weekly one (0.13.0), for the skip reason */
  limitLabel?: string | null;
  /**
   * 0.22.0: the routine's effective limit rules with their readings. When given, they replace the single threshold
   * (`limit_threshold` with limitPct / limitSource / limitLabel).
   */
  rules?: RuleReading[];
}

/** One limit rule with the reading of its limit at decision time. */
export interface RuleReading extends LimitRule {
  pct: number | null;
  /** the limit's name in reasons: null = "weekly limit" (the default limit) */
  label?: string | null;
  /** where the reading came from, e.g. "statusline mac", "test override"; null = none */
  source?: string | null;
  resetsAt?: string | null;
}

/** The name of a rule's limit in reasons: "weekly limit" for the default one, as before 0.22.0. */
export const ruleLabel = (x: Pick<RuleReading, 'limitId' | 'label'>) => (x.limitId !== DEFAULT_LIMIT_ID ? x.label || x.limitId : 'weekly limit');
const skipReached = (x: RuleReading) => x.skipAtPct !== null && x.pct !== null && x.pct >= x.skipAtPct;
const stopReached = (x: RuleReading) => x.stopAtPct !== null && x.pct !== null && x.pct >= x.stopAtPct;
/**
 * Rules that block a start: a skip threshold reached by a reading, or a stop threshold already reached (the run would
 * be interrupted seconds after it started). No reading never blocks.
 */
export const blockingRules = (rs: RuleReading[]) => rs.filter(x => skipReached(x) || stopReached(x));
/** How a blocking rule reads in a skip reason. */
export const blockText = (x: RuleReading) => `${ruleLabel(x)} ${x.pct}% >= ${skipReached(x) ? `threshold ${x.skipAtPct}%` : `stop threshold ${x.stopAtPct}%`}${x.source ? ` (${x.source})` : ''}`;
/** The first rule whose stop threshold the reading reached (no reading never stops). */
export const stoppingRule = (rs: RuleReading[]) => rs.find(x => x.stopAtPct !== null && x.pct !== null && x.pct >= x.stopAtPct) || null;

export type PolicyDecision = { run: true; note?: string } | { run: false; result: 'skipped_running' | 'skipped_limit'; reason: string };

/** Run policies (the same for cron and "run now"). */
export function evaluatePolicies(r: { max_concurrent: number; skip_if_running: number; limit_threshold: number | null }, ctx: PolicyCtx): PolicyDecision {
  if (r.skip_if_running && ctx.running > 0) return { run: false, result: 'skipped_running', reason: `previous routine ${ctx.unit || 'order'} still running (${ctx.running})` };
  if (ctx.running >= (r.max_concurrent || 1)) return { run: false, result: 'skipped_running', reason: `concurrency limit reached (${ctx.running}/${r.max_concurrent || 1})` };
  if (ctx.rules) {
    const block = blockingRules(ctx.rules);
    if (block.length) return { run: false, result: 'skipped_limit', reason: block.map(blockText).join('; ') };
    const unread = ctx.rules.filter(x => x.skipAtPct !== null && x.pct === null);
    if (!unread.length) return { run: true, note: undefined };
    return { run: true, note: ctx.rules.length > 1 ? `no limit reading for ${unread.map(ruleLabel).join(', ')} - started without checking the threshold` : 'no limit reading - started without checking the threshold' };
  }
  if (r.limit_threshold !== null && r.limit_threshold !== undefined && ctx.limitPct !== null && ctx.limitPct >= r.limit_threshold) {
    return { run: false, result: 'skipped_limit', reason: `${ctx.limitLabel || 'weekly limit'} ${ctx.limitPct}% >= threshold ${r.limit_threshold}%${ctx.limitSource ? ` (${ctx.limitSource})` : ''}` };
  }
  return { run: true, note: ctx.limitPct === null && r.limit_threshold !== null ? 'no limit reading - started without checking the threshold' : undefined };
}

/** Whether a routine order exceeded its maximum runtime (since the session started). */
export function overRuntime(o: { started_at: string | null; status: string; timeout_at?: string | null }, maxMin: number | null, nowMs: number): boolean {
  if (!maxMin || !o.started_at || o.timeout_at) return false;
  if (o.status !== 'in_progress' && o.status !== 'waiting') return false;
  return nowMs - Date.parse(o.started_at) > maxMin * 60e3;
}

export const RESULT_LABEL: Record<string, string> = {
  started: 'started', skipped_running: 'skipped (previous run still active)', skipped_limit: 'skipped (limit)', failed: 'start failed',
  // 0.15.0 session runs
  running: 'running', ok: 'ok', timeout: 'timed out', start_failed: 'start failed', skipped_offline: 'skipped (machine offline)', ended: 'session ended early',
  // 0.15.1 steps
  skipped_pre: 'skipped (not due)', pre_failed: 'pre step failed', post_failed: 'post step failed',
  // 0.16.26
  skipped_unapproved: 'skipped (awaiting your approval)',
  // 0.17.1
  auth_expired: 'Claude login expired',
  // 0.22.0: a running run interrupted at a limit's stop threshold (the session stays open)
  stopped_limit: 'stopped (limit)',
  // 0.29.0: the post step succeeded, the message to the session could not be sent
  deliver_failed: 'delivery failed',
};

// ---------- 0.15.0: session routines ----------

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Name of a run's session: `<routine> · HH:MM` (wall clock of the schedule's time zone). */
export function runSessionName(name: string, atMs: number, tz: string): string {
  const p = localParts(atMs, tz);
  const z = (n: number) => String(n).padStart(2, '0');
  return `${name} · ${z(p.hour)}:${z(p.minute)}`;
}

/** What the scheduler sees of a run's session (a node of the machine tree) and of its transcript. */
export interface RunObservation {
  /** null = the session is not in the tree */
  state: string | null; pending: number; dialog: boolean; lastEvent: string | null; eventAt: string | null;
  /** from the transcript: the last main-thread assistant message after the prompt ended its turn (end_turn) */
  historyEnded?: boolean;
}

/**
 * End of a run: the session is idle after its first turn (a Stop hook after the start, or the transcript says the turn
 * ended) with no pending permission and no open dialog -> `ok`; the session is gone or ended before that -> `ended`;
 * otherwise still running (null). A pending request or dialog keeps the run going until maxRuntimeMin.
 */
export function runEnd(o: RunObservation, startedAtMs: number): 'ok' | 'ended' | null {
  const stopAfterStart = o.lastEvent === 'Stop' && !!o.eventAt && Date.parse(o.eventAt) >= startedAtMs;
  if (o.state === null || o.state === 'ended') return stopAfterStart || o.historyEnded ? 'ok' : 'ended';
  if (o.state !== 'idle' || o.pending > 0 || o.dialog) return null;
  return stopAfterStart || o.historyEnded ? 'ok' : null;
}

/** Summary of a run: the last assistant message, trimmed. */
export function runSummary(text: string | null | undefined, max = 2000): string | null {
  const t = (text || '').trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

/** Usage snapshot of a run from the server's per-session usage (UsageService.session). */
export function runUsage(u: any): any {
  if (!u) return null;
  if (u.tool === 'codex' || u.tool === 'antigravity') return { tool: u.tool, at: new Date().toISOString() };
  const models = (u.main?.models || []) as any[];
  return {
    tokens: u.tokens ?? null, lu: u.lu ?? 0, usd: u.usd ?? 0, usdUnknown: !!u.usdUnknown, pctWeekLu: u.pctWeekLu ?? null, pctWeekUsd: u.pctWeekUsd ?? null,
    model: models[0]?.model ?? null, messages: u.messages ?? null, subagentsLu: u.subagents?.lu ?? 0, calibration: u.calibration?.source ?? null, at: new Date().toISOString(),
  };
}

/**
 * Max-age alarm: an enabled routine with maxAgeHours and no successful run for that long (counted from the last ok run,
 * or from creation / the last edit when it never succeeded). The key dedupes one notice per missed period.
 */
export function ageOverdue(r: { enabled: number | boolean; max_age_hours: number | null; last_ok_at: string | null; created_at: string; updated_at?: string | null }, nowMs: number): { overdue: boolean; sinceIso: string; hours: number } | null {
  if (!r.enabled || !r.max_age_hours) return null;
  const since = r.last_ok_at || (r.updated_at && Date.parse(r.updated_at) > Date.parse(r.created_at) ? r.updated_at : r.created_at);
  const hours = (nowMs - Date.parse(since)) / 3600e3;
  return { overdue: hours > r.max_age_hours, sinceIso: since, hours };
}

// ---------- 0.15.1: routine steps ----------

/** One pre / post step of a run as stored in `routine_runs.steps` (output = the last 8 KB of stdout + stderr). */
export interface StepRecord {
  startedAt: string; endedAt?: string | null; exitCode?: number | null; signal?: string | null; timedOut?: boolean;
  ms?: number | null; output?: string; truncated?: boolean; error?: string | null;
}
/**
 * 0.29.0: the delivery of a run's message (`routine_runs.steps.deliver`): `ok` = typed into the session, `queued` =
 * kept in the hub inbox for it, `none` = no message file, `failed` = not sent (`error`). The start is stored before
 * the send, so a hub restart in the middle never sends it twice.
 */
export interface DeliverRecord {
  startedAt: string; endedAt?: string | null; status?: 'ok' | 'queued' | 'none' | 'failed' | null;
  target: string; kind: string; path?: string | null; chars?: number | null; inboxId?: number | null;
  /** why it is queued, or why there was nothing to send */
  note?: string | null; error?: string | null;
}
/** `routine_runs.steps`: the steps and, while the post step runs, the session's result it runs after. */
export interface RunSteps { pre?: StepRecord; post?: StepRecord; deliver?: DeliverRecord; session?: { result: string; reason: string | null } }

export function parseSteps(t: string | null | undefined): RunSteps {
  if (!t) return {};
  try { const x = JSON.parse(t); return x && typeof x === 'object' ? x : {}; } catch { return {}; }
}

/** A step that exited 0 by itself (no timeout, signal or call error). */
export const stepOk = (x: StepRecord | undefined | null) => !!x && !x.error && !x.timedOut && !x.signal && x.exitCode === 0;

/** The pre step's verdict: exit 0 = start the session, exit 3 = not due (`skipped_pre`), anything else = `pre_failed`. */
export function preDecision(x: StepRecord): 'start' | 'skipped_pre' | 'pre_failed' {
  if (x.error || x.timedOut || x.signal) return 'pre_failed';
  return x.exitCode === 0 ? 'start' : x.exitCode === STEP_SKIP_EXIT ? 'skipped_pre' : 'pre_failed';
}

/**
 * Whether the post step runs after the session phase ended with `result`: only when the routine has one, its pre step
 * (if any) said "start", and the result is `ok` - or any result with `postAlways` (cleanup such as releasing a lock).
 * Never after a skip or a failed pre step: the session phase did not begin.
 */
export function postDue(s: Pick<RoutineSession, 'pre' | 'post' | 'postAlways'>, steps: RunSteps, result: string): boolean {
  if (!s.post) return false;
  if (s.pre && !(steps.pre && preDecision(steps.pre) === 'start')) return false;
  if (['skipped_pre', 'pre_failed', 'skipped_running', 'skipped_limit', 'skipped_offline'].includes(result)) return false;
  return result === 'ok' || !!s.postAlways;
}

/** Short text of a step's outcome for reasons and notifications. */
export function stepText(x: StepRecord): string {
  const t = x.ms != null ? ` after ${x.ms < 1000 ? `${x.ms} ms` : `${Math.round(x.ms / 1000)} s`}` : '';
  if (x.error) return `error: ${x.error}`;
  if (x.timedOut) return `timed out${t}`;
  if (x.signal) return `killed by ${x.signal}${t}`;
  const last = (x.output || '').trim().split('\n').pop()?.slice(0, 200);
  return `exit ${x.exitCode}${t}${x.exitCode !== 0 && last ? ` - ${last}` : ''}`;
}

/** Local date (YYYY-MM-DD) of an instant in a time zone. */
export function localDate(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/**
 * Environment of a run (session and steps): the routine's variables plus LONGHALL_ROUTINE, LONGHALL_RUN_ID,
 * LONGHALL_DATE (the run's start date in the routine's time zone) and LONGHALL_STARTED_AT; `extra` for the post step.
 */
export function runEnv(s: Pick<RoutineSession, 'env'>, name: string, runId: number, startedAtMs: number, tz: string, extra: Record<string, string> = {}): Record<string, string> {
  return { ...(s.env || {}), LONGHALL_ROUTINE: name, LONGHALL_RUN_ID: String(runId), LONGHALL_DATE: localDate(startedAtMs, tz), LONGHALL_STARTED_AT: new Date(startedAtMs).toISOString(), ...extra };
}

/** 0.29.0: the line above a delivered message (who sent it; the session cannot answer a routine). */
export function deliverHeader(name: string, runId: number, machine: string, kind: string, path: string | null): string {
  return `[Longhall message from routine "${name}" (run #${runId} on ${machine}${path ? `, file ${path}` : ''}); type: ${kind}; sent by the routine's post step - a routine cannot read replies]`;
}

/** 0.29.0: short text of a delivery for reasons and the panel. */
export function deliverText(d: DeliverRecord): string {
  const to = `${d.target} (${d.kind})`;
  if (d.status === 'ok') return `delivered to ${to}${d.chars != null ? `, ${d.chars} characters` : ''}`;
  if (d.status === 'queued') return `queued for ${to}${d.note ? ` - ${d.note}` : ''}`;
  if (d.status === 'none') return `nothing to deliver${d.note ? ` - ${d.note}` : ''}`;
  if (d.status === 'failed') return `delivery to ${to} failed: ${d.error || 'unknown error'}`;
  return `delivery to ${to} started at ${d.startedAt}`;
}

/** Does a session definition need the agent's `routine-steps` feature (0.15.1)? */
export const needsSteps = (s: RoutineSession) => !!(s.pre || s.post || Object.keys(s.env || {}).length);

/**
 * What a service token (dispatcher MCP) sees of a routine: environment names without values and whether steps exist,
 * never the step commands (defined by the user in the panel).
 */
export function routineForService<T extends { session?: any; createdBy?: string | null; approval?: any } | null>(v: T): T {
  if (!v) return v;
  // 0.16.26: a pending approval without the approved surface (it holds the user's steps and values)
  const approval = v.approval ? { pending: true, changedAt: v.approval.changedAt, changedBy: v.approval.changedBy, fields: v.approval.fields } : v.approval;
  if (!v.session) return v.approval === undefined ? v : { ...v, approval };
  const s = v.session;
  // 0.16.26: the steps of a routine the dispatcher created are its own text - it sees them to edit them; the steps of
  // the user's routines stay hidden. Environment values are never shown.
  const own = String(v.createdBy || '').startsWith('service:');
  return { ...v, ...(v.approval === undefined ? {} : { approval }), session: { ...s, env: Object.fromEntries(Object.keys(s.env || {}).map(k => [k, HIDDEN])), pre: s.pre ? (own ? s.pre : HIDDEN) : null, post: s.post ? (own ? s.post : HIDDEN) : null } };
}

/** Description and the next n runs of a cron expression (the panel's schedule preview). */
export function cronPreview(cron: string, tz: string, n = 5, fromMs = Date.now()): { ok: boolean; schedule: string | null; next: string[]; error: string | null } {
  try {
    const spec = parseCron(cron);
    const next: string[] = [];
    let t = fromMs;
    for (let i = 0; i < n; i++) { const x = nextCronTick(spec, t, tz); if (x === null) break; next.push(new Date(x).toISOString()); t = x; }
    return { ok: true, schedule: describeCron(cron.trim().replace(/\s+/g, ' ')), next, error: null };
  } catch (e: any) { return { ok: false, schedule: null, next: [], error: e.message }; }
}

export function routineView(row: any, extra: Record<string, any> = {}, defaultTz = systemTimeZone()) {
  if (!row) return null;
  let template: RoutineTemplate | null = null;
  try { template = JSON.parse(row.template); } catch {}
  let session: RoutineSession | null = null;
  try { session = row.session ? JSON.parse(row.session) : null; } catch {}
  const now = Date.now();
  let next: number | null = null;
  try { next = row.enabled && row.cron ? nextCronTick(parseCron(row.cron), now, row.tz || defaultTz) : null; } catch {}
  return {
    id: row.id, name: row.name, kind: session ? 'session' : 'order', cron: row.cron, tz: row.tz || defaultTz, schedule: row.cron ? describeCron(row.cron) : 'only before the reset', template, session,
    prompt: session ? { armory: session.prompt.armory, path: session.prompt.path, sha: row.prompt_sha ?? null, readAt: row.prompt_read_at ?? null, bytes: row.prompt_content != null ? Buffer.byteLength(row.prompt_content) : null } : null,
    maxAgeHours: row.max_age_hours ?? null, lastOkAt: row.last_ok_at ?? null,
    // 0.16.26: dispatcher changes awaiting the user's approval (runs are skipped until then)
    approval: parseApproval(row.approval),
    enabled: !!row.enabled, maxConcurrent: row.max_concurrent, skipIfRunning: !!row.skip_if_running, limitThresholdPct: row.limit_threshold, limitId: row.limit_id ?? null,
    // 0.22.0: the effective limit rules, the retry after a limit skip and the pending retry
    limitRules: limitRulesOf(row), limitRetryHours: row.limit_retry_hours ?? null, limitRetry: retryView(row.limit_retry),
    // 0.26.15: the run before the reset and the window it last ran in
    resetUse: parseResetUse(row.reset_use), resetUseLast: row.reset_use_key ?? null,
    maxRuntimeMin: row.max_runtime_min, closeSession: !!row.close_session, test: !!row.test,
    nextRunAt: next ? new Date(next).toISOString() : null, lastRunAt: row.last_run_at, lastResult: row.last_result, lastOrderId: row.last_order_id,
    createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at, ...extra,
  };
}
export type RoutineView = NonNullable<ReturnType<typeof routineView>>;

function retryView(t: string | null | undefined): { tickAt: string; until: string; nextTryAt: string } | null {
  const p = parseLimitRetry(t);
  return p ? { tickAt: new Date(p.tickMs).toISOString(), until: new Date(p.until).toISOString(), nextTryAt: new Date(p.nextTryMs).toISOString() } : null;
}

// ---------- 0.16.26: routines managed by the dispatcher ----------

/**
 * What a routine runs outside Claude Code's permission checks: pre / post shell steps, allow rules (commands run
 * without asking) and the environment of the claude process and of the steps - plus where they run (machine and
 * directory). The dispatcher may write them, but a run waits for the user's approval in the panel (`approval`).
 */
export interface RoutineSurface { machine: string; cwd: string; pre: string | null; post: string | null; postAlways: boolean; allowedTools: string[]; env: Record<string, string>; deliver?: RoutineDeliver | null }
export const surfaceOf = (s: RoutineSession): RoutineSurface =>
  ({ machine: s.machine, cwd: s.cwd, pre: s.pre ?? null, post: s.post ?? null, postAlways: !!s.postAlways, allowedTools: [...(s.allowedTools || [])], env: { ...(s.env || {}) }, deliver: s.deliver ?? null });

/**
 * A dispatcher change awaiting the user's approval (column `routines.approval`, JSON; null = nothing pending).
 * `before` = the surface last approved by the user (null = never approved: a routine the dispatcher created).
 */
export interface RoutineApproval { pending: true; changedAt: string; changedBy: string; fields: string[]; before: RoutineSurface | null }

export function parseApproval(t: string | null | undefined): RoutineApproval | null {
  if (!t) return null;
  try { const x = JSON.parse(t); return x && x.pending ? x : null; } catch { return null; }
}

/**
 * Which parts of the surface `after` widens compared with the approved `before` (null = nothing approved yet): a new or
 * changed pre / post step, "post after every result" turned on, a new allow rule, a new or changed variable, a new or
 * changed delivery to a session (0.29.0), or a new machine / directory for a routine that has any of those. Removing steps, rules or variables (narrowing), deny rules,
 * the prompt, the mode, the model and the schedule never need an approval.
 */
export function surfaceWidening(before: RoutineSurface | null, after: RoutineSurface | null): string[] {
  if (!after) return [];
  const out: string[] = [];
  if (after.pre && after.pre !== before?.pre) out.push('pre step');
  if (after.post && after.post !== before?.post) out.push('post step');
  if (after.post && after.postAlways && !before?.postAlways) out.push('post after every result');
  const allowed = new Set(before?.allowedTools || []);
  if (after.allowedTools.some(r => !allowed.has(r))) out.push('allowed tools');
  if (Object.entries(after.env).some(([k, v]) => before?.env?.[k] !== v)) out.push('environment');
  // 0.29.0: a new or changed delivery types text into another session - the user approves it like a step
  if (after.deliver && JSON.stringify(after.deliver) !== JSON.stringify(before?.deliver ?? null)) out.push('delivery to a session');
  const any = !!(after.pre || after.post || after.allowedTools.length || Object.keys(after.env).length || after.deliver);
  if (any && before && (before.machine !== after.machine || before.cwd !== after.cwd)) out.push('machine or directory');
  return out;
}

/** Definition fields of a routine view, flat (`session.x`, `template.x`), without environment values. */
function flatDef(v: any): Record<string, any> {
  if (!v) return {};
  const out: Record<string, any> = {
    name: v.name, cron: v.cron, tz: v.tz, enabled: v.enabled, maxConcurrent: v.maxConcurrent, skipIfRunning: v.skipIfRunning, limitThresholdPct: v.limitThresholdPct,
    limitId: v.limitId, limitRules: v.limitRules, limitRetryHours: v.limitRetryHours, resetUse: v.resetUse ?? null, maxRuntimeMin: v.maxRuntimeMin, closeSession: v.closeSession, maxAgeHours: v.maxAgeHours, test: v.test,
  };
  if (v.session) for (const [k, x] of Object.entries(v.session)) if (k !== 'env') out[`session.${k}`] = x;
  if (v.template) for (const [k, x] of Object.entries(v.template)) out[`template.${k}`] = x;
  return out;
}

const clipText = (x: any, n = 1500) => (typeof x === 'string' && x.length > n ? x.slice(0, n) + `… [+${x.length - n}]` : x);

/**
 * The audit diff of a routine change: `{field: {was, now}}` for every definition field that changed (long texts
 * clipped), and for the environment only the names of the variables added, changed and removed - never values.
 */
export function definitionDiff(before: any, after: any): Record<string, any> {
  const a = flatDef(before), b = flatDef(after);
  const out: Record<string, any> = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) out[k] = { was: clipText(a[k] ?? null), now: clipText(b[k] ?? null) };
  }
  const ea: Record<string, string> = before?.session?.env || {}, eb: Record<string, string> = after?.session?.env || {};
  const added = Object.keys(eb).filter(k => !(k in ea)), removed = Object.keys(ea).filter(k => !(k in eb)), changed = Object.keys(eb).filter(k => k in ea && ea[k] !== eb[k]);
  if (added.length || removed.length || changed.length) out['session.env'] = { added, changed, removed };
  return out;
}

/** The value a service token sees instead of an environment value or a step it may not read. */
export const HIDDEN = '[hidden]';

/**
 * A dispatcher update of a session routine is a partial definition merged over the current one: omitted fields stay,
 * `null` clears a step, an environment value `[hidden]` keeps the current value of that variable, a step `[hidden]`
 * keeps the current step (the dispatcher may not see steps the user wrote).
 */
export function mergeSessionPatch(cur: RoutineSession, patch: any): any {
  if (!patch || typeof patch !== 'object') return patch;
  const out: any = { ...cur, ...patch };
  if (patch.prompt && typeof patch.prompt === 'object') out.prompt = { ...cur.prompt, ...patch.prompt };
  for (const k of ['pre', 'post'] as const) if (patch[k] === HIDDEN) out[k] = cur[k] ?? null;
  if (patch.env && typeof patch.env === 'object' && !Array.isArray(patch.env)) {
    const env: Record<string, any> = {};
    for (const [k, v] of Object.entries(patch.env)) {
      if (v === HIDDEN) { if (!(cur.env && k in cur.env)) throw new RoutineError('PARAMS', `session.env.${k}: "${HIDDEN}" keeps the current value, but ${k} is not set - give a value`); env[k] = cur.env![k]; }
      else env[k] = v;
    }
    out.env = env;
  }
  return out;
}
