// Anthropic plan limits through Claude Code (0.13.0): the `/usage` screen parser and the probe driver.
// The statusline only carries rate_limits.five_hour / seven_day; scoped limits such as the weekly Fable limit appear
// only on the `/usage` screen, so a probe opens it in a fresh hidden Claude Code session (haiku, a Longhall-owned empty
// directory) and never submits a prompt: it types `/usage` and `/exit` only, each checked on the input line first.
import { LimitReading, WindowKind, clampPct, parseResetText, plainLines, slug } from './model.mjs';
import { Tty, ProbeEnv, ProbeOutcome, ProbeError, waitFor, waitStable, hasLine } from './tui.mjs';
import { parseInput } from '../screen.mjs';

const BAR = /[█▉▊▋▌▍▎▏▐░▒▓■□─━]/g;
const USED = /(\d{1,3}(?:\.\d+)?)\s*%\s*used\b/i;

/** Limit id, window and models of a `/usage` section label ("Current week (Fable)", "Current session"). */
export function claudeSectionId(label: string): { limitId: string; kind: WindowKind; minutes: number | null; models: string[] } {
  const m = /^current\s+(week|session)\b\s*(?:\(([^)]*)\))?/i.exec(label.trim());
  if (m) {
    const scope = (m[2] || '').trim();
    const all = !scope || /^all(\s+models)?$/i.test(scope);
    const models = all ? [] : [scope.replace(/\s+only$/i, '')];
    if (m[1].toLowerCase() === 'week') return { limitId: `anthropic:week:${all ? 'all' : slug(scope)}`, kind: 'week', minutes: 10080, models };
    return { limitId: all ? 'anthropic:5h' : `anthropic:5h:${slug(scope)}`, kind: '5h', minutes: 300, models };
  }
  return { limitId: `anthropic:${slug(label)}`, kind: 'other', minutes: null, models: [] };
}

/**
 * Every section of the Claude Code `/usage` screen with "N% used": its label (the line with the percentage when it has
 * text before the bar, else the nearest text line above), the percentage and "Resets ..." below it. Generic: new
 * sections get ids from their labels. Throws when the screen has no "Current week" section or a value is out of range.
 */
export function parseClaudeUsage(screen: string, nowMs: number, tz: string, machine: string): LimitReading[] {
  const L = plainLines(screen);
  const at = new Date(nowMs).toISOString();
  const out: LimitReading[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < L.length; i++) {
    const m = USED.exec(L[i]);
    if (!m) continue;
    const pct = Number(m[1]);
    if (!(pct >= 0 && pct <= 100)) throw new Error(`implausible value "${m[0]}"`);
    let label = L[i].slice(0, m.index).replace(BAR, ' ').trim();
    if (!/[a-z]/i.test(label)) {
      label = '';
      for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
        const t = L[j].replace(BAR, ' ').trim();
        if (!t) continue;
        if (USED.test(t) || /^resets?\b/i.test(t)) break;
        if (/[a-z]/i.test(t)) { label = t; break; }
      }
    }
    if (!label) continue;
    let resetsAt: string | null = null;
    for (let j = i + 1; j <= Math.min(L.length - 1, i + 2); j++) {
      const t = L[j].trim();
      if (USED.test(t)) break;
      if (/^resets?\b/i.test(t)) { resetsAt = parseResetText(t, nowMs, tz); break; }
    }
    const id = claudeSectionId(label);
    if (seen.has(id.limitId)) continue;
    seen.add(id.limitId);
    out.push({
      provider: 'anthropic', account: null, tool: 'claude', limitId: id.limitId, label, group: null, models: id.models,
      window: { minutes: id.minutes, kind: id.kind }, usedPct: clampPct(pct), resetsAt, source: { kind: 'probe', machine }, at, order: out.length,
    });
  }
  if (!out.some(r => /^current week/i.test(r.label))) throw new Error('no "Current week" section with "% used" on the /usage screen');
  return out;
}

// ---------- probe driver ----------

const TRUST = /trust this folder|Quick safety check/i;
const LOGIN = /Select login method|Please run \/login|claude\s+\/?login|Invalid API key|OAuth token has expired|not logged in/i;
/** Input box text (null = empty; a dimmed placeholder such as `Try "..."` counts as empty), from an SGR capture. */
async function draftOf(tty: Tty): Promise<{ present: boolean; draft: string | null }> {
  const raw = tty.captureEsc ? await tty.captureEsc() : await tty.capture();
  const pi = parseInput(raw);
  return { present: pi.present, draft: pi.draft };
}
async function waitDraft(tty: Tty, env: ProbeEnv, want: string | null, timeoutMs: number): Promise<boolean> {
  const end = Math.min(env.now() + timeoutMs, env.deadline);
  for (;;) {
    const d = await draftOf(tty).catch(() => ({ present: false, draft: 'x' }));
    if (d.present && d.draft === want) return true;
    if (env.now() >= end) return false;
    await env.sleep(300);
  }
}
const isReady = (s: string) => hasLine(s, /^\s*❯(\s.*)?$/) && /─{10,}/.test(s) && !TRUST.test(s);
const usageShown = (s: string) => /Current week/i.test(s) && USED.test(s.split(/Current week/i).slice(1).join(''));

/**
 * Drives a fresh Claude Code TUI in `tty` (started in the probe directory): answers the folder trust dialog for that
 * directory only, opens `/usage`, captures and parses it, then closes the dialog and exits with `/exit`. The caller
 * kills the tmux session afterwards in any case.
 */
export async function probeClaude(tty: Tty, env: ProbeEnv, machine: string): Promise<ProbeOutcome> {
  // a login screen counts only when it stays (startup splashes may mention logging in)
  const t0 = env.now();
  let s = await waitFor(tty, x => TRUST.test(x) || isReady(x) || (LOGIN.test(x) && env.now() - t0 > 8000), 30000, env);
  if (s === null) {
    const last = await tty.capture().catch(() => '');
    if (!(await tty.alive())) throw new ProbeError('claude exited right after start (not installed or not working)', 'unavailable', last);
    throw new ProbeError('Claude Code did not show its input box in time', 'error', last);
  }
  if (!isReady(s) && !TRUST.test(s)) throw new ProbeError('Claude Code is not logged in on this machine', 'unavailable', s);
  if (TRUST.test(s)) {
    // "❯ 1. No, exit / 2. Yes, I trust this folder" - move to Yes, check, confirm (the probe's own directory only)
    await tty.keys('Down');
    await env.sleep(400);
    s = await tty.capture();
    if (!hasLine(s, /❯\s*(\d+\.\s*)?Yes\b/i)) throw new ProbeError('folder trust dialog: could not select "Yes"', 'error', s);
    await tty.keys('Enter');
    s = await waitFor(tty, isReady, 20000, env);
    if (s === null) throw new ProbeError('Claude Code did not show its input box after the trust dialog', 'error', await tty.capture().catch(() => ''));
  }
  // the input must be empty before typing the slash command, and show exactly "/usage" before Enter
  if (!(await waitDraft(tty, env, null, 5000))) throw new ProbeError('Claude Code input box is not empty', 'error', await tty.capture().catch(() => ''));
  await tty.literal('/usage');
  await env.sleep(500);
  if (!(await waitDraft(tty, env, '/usage', 3000))) { await tty.keys('Escape'); throw new ProbeError('"/usage" did not appear on the input line', 'error', await tty.capture().catch(() => '')); }
  await tty.keys('Enter');
  s = await waitFor(tty, usageShown, 25000, env, 500);
  if (s === null) throw new ProbeError('the /usage screen did not show "Current week"', 'error', await tty.capture().catch(() => ''));
  s = await waitSections(tty, env);
  let readings: LimitReading[];
  try { readings = parseClaudeUsage(s, env.now(), env.tz, machine); } catch (e: any) { throw new ProbeError(`parse: ${e.message}`, 'error', s); }
  await exitClaude(tty, env);
  return { status: 'ok', readings, raw: null };
}

/**
 * 0.27.3: the `/usage` screen loads its sections one by one: "Current week (Fable)" came about 2 s after
 * "Current week (all models)" on a second account, and a probe that took the first quiet half second as the end read
 * only the latter (the Fable limit missing). Waits until the number of "% used" sections has stayed the same for
 * `quietMs` (at most `maxMs`), then for a stable screen.
 */
export async function waitSections(tty: Tty, env: ProbeEnv, quietMs = 3000, maxMs = 12000, intervalMs = 500): Promise<string> {
  const count = (x: string) => plainLines(x).filter(l => USED.test(l)).length;
  let s = await tty.capture();
  let n = count(s);
  let since = env.now();
  const end = Math.min(env.now() + maxMs, env.deadline);
  while (env.now() < end && env.now() - since < quietMs) {
    await env.sleep(intervalMs);
    s = await tty.capture();
    const k = count(s);
    if (k !== n) { n = k; since = env.now(); }
  }
  return waitStable(tty, env);
}

/** Escape (closes /usage), then `/exit` when the input line is empty and shows exactly "/exit". */
export async function exitClaude(tty: Tty, env: ProbeEnv): Promise<void> {
  try {
    await tty.keys('Escape');
    if (!(await waitFor(tty, isReady, 4000, env)) || !(await waitDraft(tty, env, null, 3000))) return;
    await tty.literal('/exit');
    await env.sleep(400);
    if (!(await waitDraft(tty, env, '/exit', 2000))) { await tty.keys('Escape'); return; }
    await tty.keys('Enter');
    for (let i = 0; i < 10 && (await tty.alive()); i++) await env.sleep(300);
  } catch {}
}
