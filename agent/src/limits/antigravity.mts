// Google plan limits through the Antigravity CLI (`agy`, 0.13.0): the `/usage` ("Models & Quota") screen parser and
// the probe driver. The screen lists groups (an uppercase header, "Models within this group: ..."), each with limit
// lines ("Weekly Limit Remaining", "Five Hour Limit Remaining", "Gemini 4 Argon Weekly Limit") followed by a bar with
// the REMAINING percentage and a status line ("Quota available" or a reset time). Everything is derived from the
// labels, so new groups and limits appear without code changes. The probe types only `/usage` and `/exit`.
import { LimitReading, clampPct, parseResetText, plainLines, slug, windowKind, WINDOW_MINUTES } from './model.mjs';
import { Tty, ProbeEnv, ProbeOutcome, ProbeError, waitFor, waitStable, hasLine } from './tui.mjs';

const PCT = /(\d{1,3}(?:\.\d+)?)\s*%/;
const SCROLL = /\((\d+)\s*[–—-]\s*(\d+)\s+of\s+(\d+)\s+lines?\)/;

/** "(9–38 of 38 lines)" -> {from: 9, to: 38, total: 38} */
export function scrollInfo(screen: string): { from: number; to: number; total: number; row: number } | null {
  const L = plainLines(screen);
  for (let i = L.length - 1; i >= 0; i--) { const m = SCROLL.exec(L[i]); if (m) return { from: +m[1], to: +m[2], total: +m[3], row: i }; }
  return null;
}

/**
 * One text from the pages of a scrolled view: the first page up to its "(a–b of N lines)" line, then from every
 * further page the content rows not seen yet (the last `b - prevB` rows above its indicator line).
 */
export function mergeScroll(pages: string[]): string {
  if (!pages.length) return '';
  const first = scrollInfo(pages[0]);
  if (!first) return pages[0];
  const out = plainLines(pages[0]).slice(0, first.row);
  let seen = first.to;
  for (const p of pages.slice(1)) {
    const si = scrollInfo(p);
    if (!si || si.to <= seen) continue;
    const L = plainLines(p);
    const n = Math.min(si.to - seen, si.to - si.from + 1, si.row);
    out.push(...L.slice(si.row - n, si.row));
    seen = si.to;
  }
  return out.join('\n');
}

const isHeader = (t: string) => t.length <= 60 && /[A-Z]{2}/.test(t) && t === t.toUpperCase() && !/[%:\[\]]/.test(t) && /^[A-Z0-9]/.test(t);

/**
 * Limits from the agy `/usage` screen (or a merged scroll text). Percentages are REMAINING unless the label says
 * "used". Throws when no limit with a percentage is found.
 */
export function parseAgyUsage(screen: string, nowMs: number, tz: string, machine: string): { readings: LimitReading[]; account: string | null; plan: string | null } {
  const raw = plainLines(screen);
  const acc = raw.map(l => /Account:\s*(\S+)/.exec(l)).find(Boolean);
  const account = acc ? acc[1] : null;
  const hdr = raw.map(l => /(\S+@\S+)\s+\(([^)]+)\)/.exec(l)).find(Boolean);
  const plan = hdr && (!account || hdr[1] === account) ? hdr[2].trim() : null;
  let start = raw.findIndex(l => /Models\s*&\s*Quota/i.test(l));
  if (start < 0) start = 0;
  // boxed lines ("│Within each group ...") are explanations, not limits
  const L = raw.slice(start).map(l => (/^\s*[│┃]/.test(l) ? '' : l.replace(/^\s*[└├]\s?/, '').trim()));
  const at = new Date(nowMs).toISOString();
  const out: LimitReading[] = [];
  const ids = new Set<string>();
  let group: string | null = null, models: string[] = [];
  const next = (i: number) => { for (let j = i + 1; j < L.length; j++) if (L[j]) return j; return -1; };
  for (let i = 0; i < L.length; i++) {
    const t = L[i];
    if (!t) continue;
    if (isHeader(t)) { group = t; models = []; continue; }
    const mm = /^Models within this group:\s*(.+)$/i.exec(t);
    if (mm) { models = mm[1].split(/\s*,\s*/).map(x => x.trim()).filter(Boolean); continue; }
    if (!/\blimit\b/i.test(t) || PCT.test(t) || t.startsWith('[')) continue;
    const b = next(i);
    if (b < 0) continue;
    const pm = PCT.exec(L[b]);
    if (!pm || !/[\[█▏▎▍▌▋▊▉░▒▓]/.test(L[b]) && !/^\s*\d/.test(L[b])) continue;
    const v = Number(pm[1]);
    if (!(v >= 0 && v <= 100)) throw new Error(`implausible value "${pm[0]}" for ${t}`);
    const used = /\bused\b/i.test(t) || /\bused\b/i.test(L[b]);
    let resetsAt: string | null = null;
    const st = next(b);
    if (st >= 0 && !isHeader(L[st]) && !/\blimit\b/i.test(L[st]) && !/^Models within/i.test(L[st]) && !PCT.test(L[st])) {
      if (!/quota available/i.test(L[st])) resetsAt = parseResetText(L[st], nowMs, tz);
    }
    const label = t.replace(/\s+remaining\s*$/i, '').trim();
    const kind = windowKind(null, label);
    const groupWords = new Set((group || '').toLowerCase().split(/\s+/));
    const part = kind !== 'other' ? kind : slug(label.split(/\s+/).filter(w => !groupWords.has(w.toLowerCase()) && !/^(limit|remaining)$/i.test(w)).join(' ')) || 'limit';
    let id = group ? `google:${slug(group)}:${part}` : `google:${slug(label)}`;
    for (let n = 2; ids.has(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
    ids.add(id);
    out.push({
      provider: 'google', account, tool: 'antigravity', limitId: id, label, group, models: [...models],
      window: { minutes: kind === 'other' ? null : WINDOW_MINUTES[kind], kind }, usedPct: clampPct(used ? v : 100 - v), resetsAt,
      source: { kind: 'probe', machine }, at, order: out.length,
    });
  }
  if (!out.length) throw new Error('no limit with a percentage on the agy /usage screen');
  return { readings: out, account, plan };
}

// ---------- probe driver ----------

const TRUST = /Do you trust the contents of this project|trust this folder/i;
const LOGIN = /sign in with google|please (log|sign) in|not signed in|authenticate/i;
const INPUT_EMPTY = /^>\s*$/;
const isReady = (s: string) => hasLine(s, /^>(\s.*)?$/) && !TRUST.test(s);
const quotaShown = (s: string) => /Models\s*&\s*Quota/i.test(s) && PCT.test(s.split(/Models\s*&\s*Quota/i).slice(1).join(''));

/**
 * Drives a fresh agy TUI in `tty` (started in the probe directory): confirms the folder trust prompt for that
 * directory only, opens `/usage`, captures every page of the scrolled view, parses it, closes it and exits with `/exit`.
 */
export async function probeAntigravity(tty: Tty, env: ProbeEnv, machine: string): Promise<ProbeOutcome> {
  // a login screen counts only when it stays (startup splashes may say "authenticating")
  const t0 = env.now();
  let s = await waitFor(tty, x => TRUST.test(x) || isReady(x) || (LOGIN.test(x) && env.now() - t0 > 8000), 30000, env);
  if (s === null) {
    const last = await tty.capture().catch(() => '');
    if (!(await tty.alive())) throw new ProbeError('agy exited right after start (not installed or not logged in)', 'unavailable', last);
    throw new ProbeError('agy did not show its input line in time', 'error', last);
  }
  if (!isReady(s) && !TRUST.test(s)) throw new ProbeError('agy is not logged in on this machine', 'unavailable', s);
  if (TRUST.test(s)) {
    // "> Yes, I trust this folder / No, exit": Yes is the default; move up to it when needed, check, confirm
    if (!hasLine(s, /^\s*>\s*Yes\b/i)) { await tty.keys('Up'); await env.sleep(400); s = await tty.capture(); }
    if (!hasLine(s, /^\s*>\s*Yes\b/i)) throw new ProbeError('folder trust prompt: "Yes" is not selected', 'error', s);
    await tty.keys('Enter');
    s = await waitFor(tty, isReady, 20000, env);
    if (s === null) throw new ProbeError('agy did not show its input line after the trust prompt', 'error', await tty.capture().catch(() => ''));
  }
  s = (await waitFor(tty, x => isReady(x) && hasLine(x, INPUT_EMPTY), 5000, env)) ?? s;
  if (!hasLine(s, INPUT_EMPTY)) throw new ProbeError('agy input line is not empty', 'error', s);
  await tty.literal('/usage');
  await env.sleep(700);
  s = await tty.capture();
  if (!hasLine(s, /^>\s*\/usage\s*$/)) { await tty.keys('Escape'); throw new ProbeError('"/usage" did not appear on the input line', 'error', s); }
  await tty.keys('Enter');
  s = await waitFor(tty, quotaShown, 25000, env, 500);
  if (s === null) throw new ProbeError('the agy /usage screen did not show "Models & Quota"', 'error', await tty.capture().catch(() => ''));
  s = await waitStable(tty, env);
  const pages = [s];
  for (let i = 0; i < 8; i++) {
    const si = scrollInfo(pages[pages.length - 1]);
    if (!si || si.to >= si.total) break;
    await tty.keys('NPage');
    await env.sleep(600);
    const p = await tty.capture();
    const pi = scrollInfo(p);
    if (!pi || pi.to <= si.to) break;
    pages.push(p);
  }
  const text = mergeScroll(pages);
  let parsed: ReturnType<typeof parseAgyUsage>;
  try { parsed = parseAgyUsage(text, env.now(), env.tz, machine); } catch (e: any) { throw new ProbeError(`parse: ${e.message}`, 'error', text); }
  await exitAgy(tty, env);
  return { status: 'ok', readings: parsed.readings, account: parsed.account, plan: parsed.plan, raw: null };
}

/** Escape (closes the view), then `/exit` when the input line is empty and shows exactly "/exit". */
export async function exitAgy(tty: Tty, env: ProbeEnv): Promise<void> {
  try {
    await tty.keys('Escape');
    const s = await waitFor(tty, x => isReady(x) && hasLine(x, INPUT_EMPTY), 4000, env);
    if (s === null) return;
    await tty.literal('/exit');
    await env.sleep(500);
    if (!hasLine(await tty.capture(), /^>\s*\/exit\s*$/)) { await tty.keys('Escape'); return; }
    await tty.keys('Enter');
    for (let i = 0; i < 10 && (await tty.alive()); i++) await env.sleep(300);
  } catch {}
}
