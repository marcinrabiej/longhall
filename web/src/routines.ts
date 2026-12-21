// Session routines in the panel (0.15.0, routines v2): permission rule lists, run durations and results, the LU bar
// chart scale, the unsaved-prompt guard; 0.15.1 the environment editor and step labels. Pure functions (tests: web/test/routines.test.ts).
import type { RoutineDeliver, RoutineDeliverRecord, RoutineRun, RoutineSession, RoutineSurface, RoutineView } from './types';

/** Result labels and badge classes of routine runs (order routines and 0.15.0 session runs). */
export const RUN_RESULT_LABEL: Record<string, string> = {
  started: 'started', skipped_running: 'skipped (previous still running)', skipped_limit: 'skipped (limit)', failed: 'failed',
  running: 'running', ok: 'ok', timeout: 'timed out', start_failed: 'start failed', skipped_offline: 'skipped (machine offline)', ended: 'ended early',
  skipped_pre: 'skipped (not due)', pre_failed: 'pre step failed', post_failed: 'post step failed',
  skipped_unapproved: 'skipped (awaiting your approval)',
  auth_expired: 'Claude login expired',
  stopped_limit: 'stopped (limit)',
  deliver_failed: 'delivery failed',
};
export const RUN_RESULT_CLS: Record<string, string> = {
  started: 'good', ok: 'good', running: 'run', skipped_running: 'meh', skipped_limit: 'meh', skipped_offline: 'meh', failed: 'bad', start_failed: 'bad', timeout: 'bad', ended: 'bad',
  skipped_pre: 'meh', pre_failed: 'bad', post_failed: 'bad', skipped_unapproved: 'meh', auth_expired: 'bad',
  stopped_limit: 'bad', deliver_failed: 'bad',
};

/** Examples shown next to the rule lists (Claude Code permission rule syntax). */
export const RULE_EXAMPLES = ['Read', 'Edit', 'Bash(gh:*)', 'Bash(npm run test:*)', 'mcp__tracker__*', 'WebFetch(domain:example.com)'];

/** One rule per line; blank lines and `#` comments ignored; duplicates dropped (first wins). */
export function parseRules(text: string): string[] {
  const out: string[] = [];
  for (const l of text.split(/\r?\n/)) {
    const t = l.trim();
    if (!t || t.startsWith('#') || out.includes(t)) continue;
    out.push(t);
  }
  return out;
}
export const rulesText = (rules: string[] | null | undefined) => (rules || []).join('\n');

/** The same check as the server (agent/src/recipe.mts ruleListError): a tool name with an optional (specifier). */
export function badRules(rules: string[]): string[] {
  return rules.filter(r => r.length > 300 || !/^[A-Za-z_][A-Za-z0-9_*.-]*(\(.*\))?$/.test(r));
}

/** Duration of a run in ms (null while it has no end). */
export function runDurationMs(r: Pick<RoutineRun, 'startedAt' | 'endedAt' | 'at'>): number | null {
  if (!r.endedAt) return null;
  const s = Date.parse(r.startedAt || r.at), e = Date.parse(r.endedAt);
  return Number.isFinite(s) && Number.isFinite(e) && e >= s ? e - s : null;
}

export function fmtDuration(ms: number | null | undefined): string {
  if (ms == null) return '-';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : '-');

/**
 * Bars of the LU-per-run chart: the newest `max` runs with usage, oldest first, heights scaled to the largest run
 * (minimum 2 px so a tiny run stays visible), plus the scale maximum for the axis label.
 */
export function luBars(runs: RoutineRun[], height: number, max = 30): { bars: { id: number; at: string; lu: number; h: number; result: string }[]; maxLu: number } {
  const xs = runs.filter(r => r.usage && typeof r.usage.lu === 'number').slice(0, max).reverse();
  const maxLu = xs.reduce((m, r) => Math.max(m, r.usage!.lu), 0);
  return { maxLu, bars: xs.map(r => ({ id: r.id, at: r.at, lu: r.usage!.lu, result: r.result, h: maxLu > 0 ? Math.max(2, Math.round((r.usage!.lu / maxLu) * height)) : 2 })) };
}

/** Default prompt path of a routine (the server uses the same default). */
export const defaultPromptPath = (name: string) => `routines/${name || '<name>'}.md`;

/** Unsaved prompt: the editor differs from what was last loaded or saved (trailing whitespace counts - it is saved as is). */
export const promptDirty = (editor: string, saved: string | null) => editor !== (saved ?? '');

// ---------- 0.15.1: environment and steps ----------

/** The same checks as the server (agent/src/recipe.mts envError, LONGHALL_* reserved). */
export const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
const ENV_FORBIDDEN = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'PATH', 'HOME'];

/**
 * The environment editor: KEY=VALUE per line (blank lines and `#` comments ignored, the value is everything after the
 * first `=`, kept exactly - no quotes are removed). Returns the map and one message per bad line.
 */
export function parseEnv(text: string): { env: Record<string, string>; errors: string[] } {
  const env: Record<string, string> = {};
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const l = raw.trim();
    if (!l || l.startsWith('#')) return;
    const n = `line ${i + 1}`;
    const eq = raw.indexOf('=');
    if (eq < 0) { errors.push(`${n}: KEY=VALUE`); return; }
    const k = raw.slice(0, eq).trim(), v = raw.slice(eq + 1);
    if (!ENV_KEY_RE.test(k)) errors.push(`${n}: ${k || '(empty)'} is not a variable name (A-Z, 0-9, _)`);
    else if (ENV_FORBIDDEN.includes(k) || k.startsWith('LD_') || k.startsWith('DYLD_')) errors.push(`${n}: ${k} cannot be set by a routine`);
    else if (k.startsWith('LONGHALL_')) errors.push(`${n}: LONGHALL_* variables are set by Longhall`);
    else if (v.length > 2000) errors.push(`${n}: ${k} - up to 2000 characters`);
    else if (k in env) errors.push(`${n}: ${k} is set twice`);
    else env[k] = v;
  });
  if (Object.keys(env).length > 30) errors.push('up to 30 variables');
  return { env, errors };
}
export const envText = (env: Record<string, string> | null | undefined) => Object.entries(env || {}).map(([k, v]) => `${k}=${v}`).join('\n');

/** Short label of a step in the run log: "exit 0 · 3 s", "timed out", "error". */
export function stepLabel(x: { exitCode?: number | null; signal?: string | null; timedOut?: boolean; error?: string | null; ms?: number | null; endedAt?: string | null } | null | undefined): { text: string; cls: string } | null {
  if (!x) return null;
  if (!x.endedAt) return { text: 'running', cls: 'run' };
  const d = x.ms != null ? ` · ${fmtDuration(x.ms)}` : '';
  if (x.error) return { text: `error${d}`, cls: 'bad' };
  if (x.timedOut) return { text: `timed out${d}`, cls: 'bad' };
  if (x.signal) return { text: `${x.signal}${d}`, cls: 'bad' };
  return { text: `exit ${x.exitCode}${d}`, cls: x.exitCode === 0 ? 'good' : x.exitCode === 3 ? 'meh' : 'bad' };
}

// ---------- 0.15.4: one-line summaries of the routine editor's collapsed sections ----------

/** "a · b · c" without the empty parts */
export const joinSummary = (parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(' · ');

/** Schedule & session: "At 08:00 on Tuesday · hub · ~/dev/exampleapp · opus/high" (`dir` already shortened). */
export function generalSummary(x: { schedule?: string | null; cron: string; machine: string; dir: string; model: string; effort: string }): string {
  const runs = x.model || x.effort ? `${x.model || 'default model'}/${x.effort || 'default effort'}` : 'default model';
  return joinSummary([x.schedule || x.cron.trim() || 'no schedule', x.machine || 'no machine', x.dir || 'no directory', runs]);
}

/**
 * Run policies: "max 30 min · limit 85% · 1 at a time · skips while running · alarm after 200 h · ends the session".
 * 0.22.0: `limits` is the usage limits' own summary (routineLimits.ts limitsSummary).
 */
export function policiesSummary(f: { enabled: boolean; maxRuntime: string; maxAge: string; limits: string; maxConc: string; skipRunning: boolean; closeSession: boolean }): string {
  const n = (v: string) => v.trim();
  return joinSummary([
    !f.enabled && 'not on schedule',
    n(f.maxRuntime) ? `max ${n(f.maxRuntime)} min` : 'no time limit',
    f.limits,
    `${Number(n(f.maxConc)) || 1} at a time`,
    f.skipRunning && 'skips while running',
    n(f.maxAge) && `alarm after ${n(f.maxAge)} h`,
    f.closeSession ? 'ends the session' : 'keeps the session',
  ]);
}

/** Permissions: "auto · 12 allowed · 5 denied", or the skip warning first. */
export function permissionsSummary(x: { modeLabel: string; skip: boolean; allowed: number; denied: number }): string {
  return joinSummary([x.skip ? 'skips all permission checks' : x.modeLabel, `${x.allowed} allowed`, `${x.denied} denied`]);
}

/** Environment: "2 variables: EXAMPLEAPP_SCHEDULER_HOST, REPORT_TO" (at most 3 names), "none". */
export function envSummary(keys: string[]): string {
  if (!keys.length) return 'none';
  const names = keys.slice(0, 3).join(', ') + (keys.length > 3 ? `, +${keys.length - 3}` : '');
  return `${keys.length} variable${keys.length === 1 ? '' : 's'}: ${names}`;
}

/** Steps: "pre · post · 15 min per step", "post after every result", "none"; 0.29.0 "deliver to <session>". */
export function stepsSummary(x: { pre: string; post: string; postAlways: boolean; timeoutMin: string; deliverTo?: string }): string {
  const pre = !!x.pre.trim(), post = !!x.post.trim();
  if (!pre && !post) return 'none';
  return joinSummary([pre && 'pre', post && (x.postAlways ? 'post after every result' : 'post'), post && !!x.deliverTo?.trim() && `deliver to ${x.deliverTo.trim()}`, `${x.timeoutMin.trim() || '15'} min per step`]);
}

/** 0.29.0: one line of a delivery definition ("node-2/abcd1234 · result · out/{date}-a/message.txt"). */
export function deliverLine(d: RoutineDeliver | null | undefined): string | null {
  if (!d) return null;
  const sid = /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(d.sessionId) ? d.sessionId.slice(0, 8) : d.sessionId;
  return [`${d.machine}/${sid}`, d.kind, d.file || '$LONGHALL_DELIVER_FILE'].join(' · ');
}

/** 0.29.0: the chip of a run's delivery (text and badge class); null = no delivery in this run. */
export function deliverLabel(d: RoutineDeliverRecord | null | undefined): { text: string; cls: string } | null {
  if (!d) return null;
  if (!d.endedAt || !d.status) return { text: 'sending', cls: 'run' };
  if (d.status === 'ok') return { text: 'delivered', cls: 'good' };
  if (d.status === 'queued') return { text: 'queued', cls: 'good' };
  if (d.status === 'none') return { text: 'nothing to send', cls: 'meh' };
  return { text: 'failed', cls: 'bad' };
}

/** 0.29.0: problems of the delivery fields in the editor (empty session = no delivery). */
export function deliverIssues(x: { machine: string; session: string; file: string; post: string }): string[] {
  if (!x.session.trim()) return [];
  const out: string[] = [];
  if (!x.post.trim()) out.push('Delivery: needs a post step');
  if (!x.machine.trim()) out.push('Delivery: target machine');
  if (/[\n\r]/.test(x.session)) out.push('Delivery: one session id or name');
  const f = x.file.trim();
  if (f && f.split('/').includes('..')) out.push('Delivery file: no ".." in the path');
  if (f.length > 500) out.push('Delivery file: up to 500 characters');
  if (f.endsWith('/')) out.push('Delivery file: a file, not a directory');
  return out;
}

/** 0.16.26: one line of what the dispatcher changed, for the approval card (`was` / `now` null = none). */
export interface ApprovalChange { key: string; label: string; was: string | null; now: string | null; block?: boolean }

/**
 * What changed since the user's last approval (`before`; null = never approved) in the parts the user approves: the
 * steps (as blocks), "post after every result", allow rules (added / removed), environment variables (values shown -
 * this is the user's own panel), machine and directory.
 */
export function approvalChanges(before: RoutineSurface | null | undefined, s: RoutineSession): ApprovalChange[] {
  const b = before || null;
  const out: ApprovalChange[] = [];
  if (b && (b.machine !== s.machine || b.cwd !== s.cwd)) out.push({ key: 'where', label: 'Machine and directory', was: `${b.machine}:${b.cwd}`, now: `${s.machine}:${s.cwd}` });
  for (const k of ['pre', 'post'] as const) {
    const was = b?.[k] ?? null, now = s[k] ?? null;
    if (was !== now) out.push({ key: k, label: k === 'pre' ? 'Pre step' : 'Post step', was, now, block: true });
  }
  if (!!b?.postAlways !== !!s.postAlways) out.push({ key: 'postAlways', label: 'Run post after every result', was: b ? (b.postAlways ? 'on' : 'off') : null, now: s.postAlways ? 'on' : 'off' });
  const ba = new Set(b?.allowedTools || []), na = new Set(s.allowedTools || []);
  const added = [...na].filter(x => !ba.has(x)), removed = [...ba].filter(x => !na.has(x));
  if (added.length || removed.length) out.push({ key: 'allow', label: 'Allowed tools', was: removed.length ? removed.join('\n') : null, now: added.length ? added.join('\n') : null, block: true });
  const be = b?.env || {}, ne = s.env || {};
  const envLines = (e: Record<string, string>, keys: string[]) => keys.length ? keys.map(k => `${k}=${e[k]}`).join('\n') : null;
  const ek = Object.keys(ne).filter(k => be[k] !== ne[k]), gone = Object.keys(be).filter(k => !(k in ne));
  if (ek.length || gone.length) out.push({ key: 'env', label: 'Environment', was: envLines(be, [...Object.keys(be).filter(k => ek.includes(k)), ...gone]), now: envLines(ne, ek), block: true });
  // 0.29.0: the post step's message to another session
  const bd = deliverLine(b?.deliver), nd = deliverLine(s.deliver);
  if (bd !== nd) out.push({ key: 'deliver', label: 'Delivery to a session', was: bd, now: nd });
  return out;
}

/** 0.16.27: routines whose changes wait for the user's approval - the count on "Routines" in the sidebar footer. */
export const awaitingApproval = (rs: Pick<RoutineView, 'approval'>[]) => rs.filter(r => !!r.approval).length;
