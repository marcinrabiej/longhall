// Longhall - Claude Code usage collector.
//
// A single self-contained file (only built-in node: modules), so it can run on a remote machine without
// installing anything:  ssh host 'node --input-type=module - --emit --since 7d --machine X' < dist/collect.mjs
//
// Streams ~/.claude/projects/<dir>/<sessionId>.jsonl and <sessionId>/subagents/**.jsonl line by line
// and emits normalized NDJSON records:
//   {t:"msg"}     - one unique API message (deduplicated by message.id), raw tokens
//   {t:"session"} - metadata of a transcript file (main thread or subagent)
//   {t:"limit"}   - a synthetic "You've hit your ... limit" message
//   {t:"stats"}   - scan counters (to verify deduplication and entrypoint values)
// The collector does not weight or convert anything - the report (report.mjs) does that using weights.json.
//
// 0.28.5: records of a session that ran on a Longhall account profile carry `profile: "<id>"` (absent = the machine
// owner's own login). --profile <id> tags every record of the scanned root (a profile with its own projects directory);
// --profile-map <file> ({"<sessionId>": "<id>"}) tags the sessions it names (profiles share ~/.claude/projects).

import { createReadStream, promises as fsp, readFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir, hostname } from 'node:os';

export type FileKind = 'main' | 'subagent';

export interface MsgRecord {
  t: 'msg';
  machine: string;
  sid: string;            // sessionId of the main conversation (for a subagent - its parent)
  agentId: string | null; // subagent id (null for the main thread)
  file: FileKind;
  id: string;             // message.id
  iter: number;           // iteration index (usually 0; >0 only when usage.iterations has several entries, e.g. model fallback)
  ts: string;             // ISO UTC
  model: string;
  entrypoint: string | null;
  sidechain: boolean;
  speed: string | null;
  tier: string | null;
  in: number;             // input_tokens (uncached)
  cw5: number;            // cache write, 5 min TTL
  cw1h: number;           // cache write, 1 h TTL
  cr: number;             // cache read
  out: number;            // output_tokens (including thinking)
  think: number;          // output_tokens_details.thinking_tokens (part of out)
  gapSec: number | null;  // seconds since the previous API message in the same file (null = first)
  profile?: string;       // 0.28.5: account profile of the session (absent = the machine owner's login)
}

export interface SessionRecord {
  t: 'session';
  machine: string;
  sid: string;
  agentId: string | null;
  file: FileKind;
  projectDir: string;      // encoded directory name in ~/.claude/projects
  cwd: string | null;
  entrypoint: string | null;
  version: string | null;
  title: string | null;    // customTitle / agentName / custom-title.json
  firstPrompt: string | null;
  agentType: string | null;
  agentDesc: string | null;
  start: string | null;    // first timestamp in the file (whole history, not just the window)
  end: string | null;      // last timestamp in the file
  msgsInWindow: number;
  profile?: string;
}

export interface StatsRecord {
  t: 'stats';
  machine: string;
  since: string;
  files: number;
  bytes: number;
  assistantLinesWithUsage: number;
  uniqueMessages: number;
  duplicateLines: number;
  idsWithDifferingUsage: number;
  multiIterationMessages: number;
  crossFileDuplicateIds: number;
  entrypoints: Record<string, number>;
  speeds: Record<string, number>;
  parseErrors: number;
  durationMs: number;
  profile?: string;
}

/** Claude Code message about hitting a limit (synthetic assistant message, model "<synthetic>"). */
export interface LimitRecord { t: 'limit'; machine: string; sid: string; ts: string; text: string; profile?: string; }

export type AnyRecord = MsgRecord | SessionRecord | StatsRecord | LimitRecord;

export const LIMIT_RE = /hit your .*limit|out of usage|usage limit reached|limit reached/i;

export interface CollectOptions {
  root?: string;
  sinceMs: number;
  machine: string;
  /** 0.28.5: every record of this root belongs to this account profile */
  profile?: string | null;
  /** 0.28.5: sessionId -> account profile (sessions of profiles in a shared root) */
  profileMap?: Record<string, string> | null;
}

// ---------- helpers ----------

export function parseSince(s: string, now = Date.now()): number {
  const m = /^(\d+(?:\.\d+)?)([dhm])$/.exec(s.trim());
  if (m) {
    const n = parseFloat(m[1]);
    const mult = m[2] === 'd' ? 86400e3 : m[2] === 'h' ? 3600e3 : 60e3;
    return now - n * mult;
  }
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new Error(`Invalid --since: ${s} (e.g. 7d, 48h, 2026-10-25)`);
  return t;
}

/** Cleans the user's first prompt into a session label. Returns null when the line is not usable as a label. */
export function cleanPrompt(raw: string): string | null {
  let x = raw;
  const cmd = /<command-name>\/?([^<]+)<\/command-name>/.exec(x) || /<command-message>([^<]+)<\/command-message>/.exec(x);
  if (cmd) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(x);
    return `/${cmd[1].trim()} ${args ? args[1] : ''}`.replace(/\s+/g, ' ').trim().slice(0, 100);
  }
  if (/^\s*<local-command-(caveat|stdout|stderr)>/.test(x)) return null;
  x = x.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!x) return null;
  return x.replace(/\s+/g, ' ').slice(0, 100);
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

interface UsageLike {
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
  output_tokens_details?: { thinking_tokens?: number };
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number };
  service_tier?: string;
  speed?: string;
  iterations?: Array<UsageLike & { model?: string; type?: string }>;
}

/** Splits usage into token counts. Cache writes: from the TTL breakdown; any remainder without a breakdown counts as 5 min. */
export function splitUsage(u: UsageLike) {
  const total = num(u.cache_creation_input_tokens);
  const cc = u.cache_creation || {};
  let cw5 = num(cc.ephemeral_5m_input_tokens);
  const cw1h = num(cc.ephemeral_1h_input_tokens);
  if (cw5 + cw1h < total) cw5 += total - cw5 - cw1h;
  return {
    in: num(u.input_tokens),
    cw5,
    cw1h,
    cr: num(u.cache_read_input_tokens),
    out: num(u.output_tokens),
    think: num(u.output_tokens_details?.thinking_tokens),
  };
}

// ---------- line reading ----------

/**
 * Lines split on \n only. node:readline is not used because it also splits on U+2028/U+2029, which appear
 * literally in transcript content (e.g. in code) - a JSON line would then fall apart.
 */
export async function* readLines(path: string): AsyncGenerator<string> {
  let rest = '';
  for await (const chunk of createReadStream(path, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
    const data = rest + (chunk as string);
    let start = 0, i: number;
    while ((i = data.indexOf('\n', start)) !== -1) {
      yield data.charCodeAt(i - 1) === 13 ? data.slice(start, i - 1) : data.slice(start, i);
      start = i + 1;
    }
    rest = data.slice(start);
  }
  if (rest) yield rest;
}

// ---------- single file scan ----------

// Claude Code writes compact JSON ("type":"assistant"); the regex also catches the spaced form.
const RE_ASSISTANT = /"type":\s+"assistant"/;
const RE_USER = /"type":\s+"user"/;

interface FileCtx {
  machine: string;
  sid: string;
  agentId: string | null;
  file: FileKind;
  projectDir: string;
  sinceMs: number;
  titleFromJson: string | null;
  agentMeta: { agentType?: string; description?: string } | null;
}

interface FileResult {
  msgs: MsgRecord[];
  limits: LimitRecord[];
  session: SessionRecord;
  assistantLines: number;
  dupLines: number;
  differing: number;
  multiIter: number;
  parseErrors: number;
  entrypoints: Record<string, number>;
  speeds: Record<string, number>;
}

export async function scanFile(path: string, ctx: FileCtx): Promise<FileResult> {
  const byId = new Map<string, { recs: MsgRecord[]; usageKey: string; outTotal: number }>();
  let first: string | null = null, last: string | null = null;
  let cwd: string | null = null, entrypoint: string | null = null, version: string | null = null;
  let title: string | null = null, agentName: string | null = null, firstPrompt: string | null = null;
  let assistantLines = 0, dupLines = 0, differing = 0, multiIter = 0, parseErrors = 0;
  const entrypoints: Record<string, number> = {};
  const speeds: Record<string, number> = {};
  const limits: LimitRecord[] = [];

  for await (const line of readLines(path)) {
    if (!line) continue;
    const isAssistant = line.includes('"type":"assistant"') || RE_ASSISTANT.test(line);
    const isUser = firstPrompt === null && (line.includes('"type":"user"') || RE_USER.test(line));
    const isTitle = line.includes('"customTitle"') || line.includes('"agentName"');
    const needTs = first === null || isAssistant || isUser || line.includes('"timestamp"');
    if (!isAssistant && !isUser && !isTitle && !needTs) continue;

    // Fast timestamp read without parsing the whole line (lines with tool results can be huge).
    if (!isAssistant && !isUser && !isTitle) {
      const m = /"timestamp":"([^"]+)"/.exec(line);
      if (m) { if (!first) first = m[1]; last = m[1]; }
      if (cwd === null) { const c = /"cwd":"([^"]+)"/.exec(line); if (c) cwd = c[1]; }
      continue;
    }

    let d: any;
    try { d = JSON.parse(line); } catch { parseErrors++; continue; }
    if (typeof d.timestamp === 'string') { if (!first) first = d.timestamp; last = d.timestamp; }
    if (cwd === null && typeof d.cwd === 'string') cwd = d.cwd;
    if (entrypoint === null && typeof d.entrypoint === 'string') entrypoint = d.entrypoint;
    if (version === null && typeof d.version === 'string') version = d.version;
    if (d.type === 'custom-title' && typeof d.customTitle === 'string') title = d.customTitle;
    if (typeof d.customTitle === 'string' && d.type !== 'custom-title' && !title) title = d.customTitle;
    if (d.type === 'agent-name' && typeof d.agentName === 'string') agentName = d.agentName;

    if (d.type === 'user' && firstPrompt === null && !d.isMeta && !d.isCompactSummary) {
      const c = d.message?.content;
      let text: string | null = null;
      if (typeof c === 'string') text = c;
      else if (Array.isArray(c)) {
        const tb = c.find((b: any) => b && b.type === 'text' && typeof b.text === 'string');
        if (tb && !c.some((b: any) => b && b.type === 'tool_result')) text = tb.text;
      }
      if (text !== null) firstPrompt = cleanPrompt(text);
    }

    if (d.type !== 'assistant') continue;
    const m = d.message;
    if (m && m.model === '<synthetic>' && typeof d.timestamp === 'string' && Date.parse(d.timestamp) >= ctx.sinceMs) {
      const text = Array.isArray(m.content) ? m.content.map((b: any) => (b && typeof b.text === 'string' ? b.text : '')).join(' ') : '';
      if (LIMIT_RE.test(text)) limits.push({ t: 'limit', machine: ctx.machine, sid: ctx.sid, ts: d.timestamp, text: text.slice(0, 200) });
    }
    const u: UsageLike | undefined = m?.usage;
    if (!m || !u || typeof m.id !== 'string') continue;
    assistantLines++;
    const ep = typeof d.entrypoint === 'string' ? d.entrypoint : '(none)';
    entrypoints[ep] = (entrypoints[ep] || 0) + 1;
    const sp = typeof u.speed === 'string' ? u.speed : '(none)';
    speeds[sp] = (speeds[sp] || 0) + 1;

    const ts: string = typeof d.timestamp === 'string' ? d.timestamp : (last || '');
    const base = {
      t: 'msg' as const, machine: ctx.machine, sid: ctx.sid, agentId: ctx.agentId, file: ctx.file,
      id: m.id, ts, entrypoint: typeof d.entrypoint === 'string' ? d.entrypoint : null,
      sidechain: d.isSidechain === true, speed: u.speed ?? null, tier: u.service_tier ?? null, gapSec: null,
    };
    const its = Array.isArray(u.iterations) ? u.iterations : [];
    let recs: MsgRecord[];
    if (its.length > 1) {
      // Several iterations in one message (e.g. fallback from one model to another): top-level usage
      // describes only the last one, so each iteration is counted separately with its own model.
      recs = its.map((it, i) => ({ ...base, iter: i, model: String(it.model || m.model || 'unknown'), ...splitUsage(it) }));
    } else {
      recs = [{ ...base, iter: 0, model: String(m.model || 'unknown'), ...splitUsage(u) }];
    }
    const outTotal = recs.reduce((a, r) => a + r.out, 0);
    const usageKey = JSON.stringify(recs.map(r => [r.in, r.cw5, r.cw1h, r.cr, r.out]));
    const prev = byId.get(m.id);
    if (prev) {
      dupLines++;
      if (prev.usageKey !== usageKey) differing++;
      if (outTotal > prev.outTotal) byId.set(m.id, { recs, usageKey, outTotal });
    } else {
      byId.set(m.id, { recs, usageKey, outTotal });
      if (its.length > 1) multiIter++;
    }
  }

  // Gaps between API messages in this file (to detect cache writes after idle time).
  const all = [...byId.values()].map(v => v.recs).sort((a, b) => a[0].ts.localeCompare(b[0].ts));
  let prevTs: number | null = null;
  const msgs: MsgRecord[] = [];
  for (const group of all) {
    const t = Date.parse(group[0].ts);
    const gap = prevTs === null || Number.isNaN(t) ? null : Math.round((t - prevTs) / 1000);
    if (!Number.isNaN(t)) prevTs = t;
    if (Number.isNaN(t) || t < ctx.sinceMs) continue;
    for (const r of group) { r.gapSec = gap; msgs.push(r); }
  }

  const session: SessionRecord = {
    t: 'session', machine: ctx.machine, sid: ctx.sid, agentId: ctx.agentId, file: ctx.file,
    projectDir: ctx.projectDir, cwd, entrypoint, version,
    title: title || ctx.titleFromJson || agentName,
    firstPrompt,
    agentType: ctx.agentMeta?.agentType ?? null,
    agentDesc: ctx.agentMeta?.description ?? null,
    start: first, end: last,
    msgsInWindow: new Set(msgs.map(r => r.id)).size,
  };
  return { msgs, limits, session, assistantLines, dupLines, differing, multiIter, parseErrors, entrypoints, speeds };
}

// ---------- directory scan ----------

async function listJsonlRecursive(dir: string, sinceMs: number, out: string[]): Promise<void> {
  let ents;
  try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'tool-results') continue;
      await listJsonlRecursive(p, sinceMs, out);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      try { if ((await fsp.stat(p)).mtimeMs >= sinceMs) out.push(p); } catch { /* vanished */ }
    }
  }
}

function readJsonSafe(p: string): any {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
}

export async function collect(opts: CollectOptions, onRecord?: (r: AnyRecord) => void): Promise<AnyRecord[]> {
  const t0 = Date.now();
  const root = opts.root || join(homedir(), '.claude', 'projects');
  const out: AnyRecord[] = [];
  const map = opts.profileMap || {};
  const emit0 = (r: AnyRecord) => { if (onRecord) onRecord(r); else out.push(r); };
  // 0.28.5: tag the records of a profile's session (subagent records carry the parent's sid)
  const emit = (r: AnyRecord) => {
    const p = opts.profile || ('sid' in r ? map[r.sid] : undefined);
    emit0(p ? { ...r, profile: p } : r);
  };
  const stats: StatsRecord = {
    t: 'stats', machine: opts.machine, since: new Date(opts.sinceMs).toISOString(), files: 0, bytes: 0,
    assistantLinesWithUsage: 0, uniqueMessages: 0, duplicateLines: 0, idsWithDifferingUsage: 0,
    multiIterationMessages: 0, crossFileDuplicateIds: 0, entrypoints: {}, speeds: {}, parseErrors: 0, durationMs: 0,
  };
  const seen = new Set<string>();
  let projects: string[] = [];
  try { projects = (await fsp.readdir(root, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name); } catch { /* no directory */ }

  for (const proj of projects.sort()) {
    const pdir = join(root, proj);
    let ents;
    try { ents = await fsp.readdir(pdir, { withFileTypes: true }); } catch { continue; }
    // Main thread files first, then subagent directories: a subagent fork copies parent messages (same message.id,
    // sometimes with a truncated output_tokens), and on a cross-file duplicate the first file read wins.
    // Without sorting the order depends on the file system (APFS returns "sid" before "sid.jsonl").
    ents.sort((a, b) => (Number(b.isFile()) - Number(a.isFile())) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      const tasks: Array<{ path: string; ctx: FileCtx }> = [];
      if (e.isFile() && e.name.endsWith('.jsonl')) {
        const p = join(pdir, e.name);
        let st; try { st = await fsp.stat(p); } catch { continue; }
        if (st.mtimeMs < opts.sinceMs) continue;
        const sid = basename(e.name, '.jsonl');
        const tj = readJsonSafe(join(pdir, sid, 'custom-title.json'));
        tasks.push({ path: p, ctx: { machine: opts.machine, sid, agentId: null, file: 'main', projectDir: proj, sinceMs: opts.sinceMs, titleFromJson: tj?.customTitle ?? null, agentMeta: null } });
      } else if (e.isDirectory()) {
        const sid = e.name;
        const files: string[] = [];
        await listJsonlRecursive(join(pdir, sid), opts.sinceMs, files);
        for (const p of files) {
          const agentId = basename(p, '.jsonl').replace(/^agent-/, '');
          const meta = readJsonSafe(p.replace(/\.jsonl$/, '.meta.json'));
          tasks.push({ path: p, ctx: { machine: opts.machine, sid, agentId, file: 'subagent', projectDir: proj, sinceMs: opts.sinceMs, titleFromJson: null, agentMeta: meta } });
        }
      }
      for (const { path, ctx } of tasks) {
        try { stats.bytes += (await fsp.stat(path)).size; } catch { /* */ }
        const r = await scanFile(path, ctx);
        stats.files++;
        stats.assistantLinesWithUsage += r.assistantLines;
        stats.duplicateLines += r.dupLines;
        stats.idsWithDifferingUsage += r.differing;
        stats.multiIterationMessages += r.multiIter;
        stats.parseErrors += r.parseErrors;
        for (const [k, v] of Object.entries(r.entrypoints)) stats.entrypoints[k] = (stats.entrypoints[k] || 0) + v;
        for (const [k, v] of Object.entries(r.speeds)) stats.speeds[k] = (stats.speeds[k] || 0) + v;
        const decided = new Map<string, boolean>(); // message.id -> emit or not (all iterations share the decision)
        for (const m of r.msgs) {
          let keep = decided.get(m.id);
          if (keep === undefined) {
            keep = !seen.has(m.id);
            if (keep) { seen.add(m.id); stats.uniqueMessages++; } else stats.crossFileDuplicateIds++;
            decided.set(m.id, keep);
          }
          if (keep) emit(m);
        }
        for (const l of r.limits) emit(l);
        emit(r.session);
      }
    }
  }
  stats.durationMs = Date.now() - t0;
  emit(stats);
  return out;
}

// ---------- CLI ----------

function parseArgs(argv: string[]) {
  const a = argv.filter(x => x !== '-');
  const get = (k: string) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  return {
    emit: a.includes('--emit'),
    since: get('--since') || '7d',
    machine: get('--machine') || hostname(),
    root: get('--root'),
    profile: get('--profile'),
    profileMap: get('--profile-map'),
  };
}

function isMain(): boolean {
  const a1 = process.argv[1];
  return a1 === undefined || a1 === '-' || /collect\.m?js$/.test(a1) || process.argv.includes('--emit');
}

if (isMain() && !process.argv.some(x => /report\.m?js$/.test(x))) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.emit) {
    process.stderr.write('Usage: node collect.mjs --emit [--since 7d] [--machine name] [--root ~/.claude/projects] [--profile id] [--profile-map file.json]\n');
    process.exit(2);
  }
  const sinceMs = parseSince(args.since);
  let buf: string[] = [];
  const flush = () => { if (buf.length) { process.stdout.write(buf.join('')); buf = []; } };
  let profileMap: Record<string, string> | null = null;
  if (args.profileMap) { try { const j = JSON.parse(readFileSync(args.profileMap, 'utf8')); if (j && typeof j === 'object') profileMap = j; } catch { /* no map: nothing tagged */ } }
  await collect({ sinceMs, machine: args.machine, root: args.root, profile: args.profile || null, profileMap }, r => {
    buf.push(JSON.stringify(r) + '\n');
    if (buf.length >= 500) flush();
  });
  flush();
}
