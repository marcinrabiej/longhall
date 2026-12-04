// Longhall - usage report: local collector + remote ones over ssh, merge, markdown report.
//   node collector/dist/report.mjs --days 7 [--machines a,b] [--input file.ndjson] [--out file.md] [--no-save] [--top 25] [--fable-separate|--fable-counts]
import { readFileSync, writeFileSync, mkdirSync, createReadStream, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir, hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { collect, type AnyRecord } from './collect.mjs';
import { aggregate, selectMachines, type MachineCfg } from './lib/aggregate.mjs';
import { renderReport, fmtTok, fmtUsd, fmtPct, share } from './lib/render.mjs';
import { type Weights, pctFromLU, pctFromUSD, withSeparatePool } from './lib/weights.mjs';
import { calibration, type RateRec } from './lib/calibration.mjs';
import { localDate, localTime, systemTz } from './lib/cron.mjs';
import { configDir, loadWeightsFile, loadRoutinesFile, loadMachinesFile } from './lib/userconfig.mjs';

const here = dirname(fileURLToPath(import.meta.url));       // collector/dist
const collectorDir = join(here, '..');

const SSH_TIMEOUT_MS = 180e3;

const HELP = `Usage: node dist/report.mjs [options]

Collects Claude Code usage from the configured machines and writes a markdown report.

Options:
  --days N            report window in days (default 7; the collector reads 7 more days for calibration)
  --machines a,b      only these machines from machines.json (unknown names are an error)
  --input FILE        build the report from saved NDJSON records instead of collecting
  --out FILE          report path (default: $LONGHALL_REPORTS_DIR or ~/.local/share/longhall/reports/usage-YYYY-MM-DD.md)
  --no-save           do not save the raw NDJSON records next to the report
  --top N             number of sessions in the top table (default 25)
  --fable-separate    separate-pool models (weekly.separatePoolModels) do not count toward the weekly limit
  --fable-counts      separate-pool models count toward the weekly limit
  -h, --help          show this help

Config (in $LONGHALL_CONFIG_DIR or ~/.config/longhall): machines.json, routines.json, weights.json (overrides).
`;

function arg(name: string): string | undefined { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; }
const expandHome = (p: string) => p.replace(/^~(?=\/|$)/, homedir());

async function collectSsh(m: MachineCfg, sinceIso: string): Promise<AnyRecord[]> {
  const sshArgs = (m.ssh || []).map(expandHome);
  const remoteCmd = `${m.node || 'node'} --input-type=module - --emit --since ${sinceIso} --machine ${m.name}`;
  const child = spawn('ssh', [...sshArgs, remoteCmd], { stdio: ['pipe', 'pipe', 'pipe'] });
  // If ssh dies before reading the script it closes stdin: without handling EPIPE the report process would crash.
  child.stdin.on('error', () => { /* reported via the ssh exit code */ });
  createReadStream(join(here, 'collect.mjs')).pipe(child.stdin);
  // Hard timeout: a hung connection (e.g. host accepts TCP but does not answer) must not stall the report.
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, SSH_TIMEOUT_MS);
  const recs: AnyRecord[] = [];
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', l => { if (l.trim()) { try { recs.push(JSON.parse(l)); } catch { /* skip */ } } });
  const code: number = await new Promise(res => child.on('close', res));
  clearTimeout(timer);
  await new Promise(r => setImmediate(r));
  if (timedOut) throw new Error(`ssh ${m.name}: timed out after ${SSH_TIMEOUT_MS / 1000} s`);
  if (code !== 0) throw new Error(`ssh ${m.name} exited with code ${code}: ${stderr.trim().slice(0, 500)}`);
  return recs;
}

/** Limit % log written by the Longhall statusline (~/.local/state/longhall/rate-limits.jsonl) - read only. */
async function readRateLimits(machines: MachineCfg[]): Promise<RateRec[]> {
  const out: RateRec[] = [];
  const parse = (txt: string, machine: string) => { for (const l of txt.split('\n')) { try { if (l.trim()) out.push({ ...JSON.parse(l), machine }); } catch { /* */ } } };
  for (const m of machines) {
    try {
      if (m.type === 'local') {
        const p = join(homedir(), '.local', 'state', 'longhall', 'rate-limits.jsonl');
        if (existsSync(p)) parse(readFileSync(p, 'utf8'), m.name);
      } else {
        const sshArgs = (m.ssh || []).map(expandHome);
        const child = spawn('ssh', [...sshArgs, 'cat ~/.local/state/longhall/rate-limits.jsonl 2>/dev/null || true'], { stdio: ['ignore', 'pipe', 'ignore'] });
        let txt = ''; child.stdout.on('data', d => { txt += d; });
        const timer = setTimeout(() => child.kill('SIGKILL'), 30e3);
        await new Promise(res => child.on('close', res));
        clearTimeout(timer);
        parse(txt, m.name);
      }
    } catch { /* a missing log is not an error */ }
  }
  return out;
}

/** Machines from <configDir>/machines.json; without the file a single local machine named after the host. */
export function resolveMachines(fromFile: MachineCfg[] | null): MachineCfg[] {
  const tz = systemTz();
  if (!fromFile || !fromFile.length) return [{ name: hostname().replace(/\.local$/, ''), type: 'local', tz }];
  return fromFile.map(m => ({ ...m, type: m.type || 'local', tz: m.tz || tz }));
}

/** Report output dir: $LONGHALL_REPORTS_DIR or ~/.local/share/longhall/reports. */
export function reportsDir(): string {
  return process.env.LONGHALL_REPORTS_DIR ? expandHome(process.env.LONGHALL_REPORTS_DIR) : join(homedir(), '.local', 'share', 'longhall', 'reports');
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) { process.stdout.write(HELP); return; }
  const days = parseFloat(arg('--days') || '7');
  const top = parseInt(arg('--top') || '25', 10);
  const untilMs = Date.now();
  const sinceMs = untilMs - days * 86400e3;
  // The collector reads 7 days more than the report window, so calibration has the full previous limit week.
  const collectSinceMs = sinceMs - 7 * 86400e3;
  const sinceIso = new Date(collectSinceMs).toISOString();
  const cfgDir = configDir();
  let weights: Weights = loadWeightsFile(join(collectorDir, 'weights.json'), join(cfgDir, 'weights.json'));
  // --fable-separate: Fable 5.1 (weekly.separatePoolModels) does NOT count toward the weekly limit (separate credit pool);
  // --fable-counts: forces counting. Default: weekly.separatePoolCounts from weights.json (true).
  if (process.argv.includes('--fable-separate')) weights = withSeparatePool(weights, false);
  if (process.argv.includes('--fable-counts')) weights = withSeparatePool(weights, true);
  const routines = loadRoutinesFile(join(cfgDir, 'routines.json'));
  const machines: MachineCfg[] = selectMachines(resolveMachines(loadMachinesFile(join(cfgDir, 'machines.json'))), arg('--machines'));
  const tz = machines[0]?.tz || systemTz();

  const errors: Record<string, string> = {};
  let records: AnyRecord[] = [];
  const input = arg('--input');
  if (input) {
    for (const l of readFileSync(input, 'utf8').split('\n')) if (l.trim()) records.push(JSON.parse(l));
  } else {
    const results = await Promise.all(machines.map(async m => {
      const t0 = Date.now();
      try {
        const r = m.type === 'local' ? await collect({ sinceMs: collectSinceMs, machine: m.name }) : await collectSsh(m, sinceIso);
        process.stderr.write(`[longhall] ${m.name}: ${r.length} records in ${((Date.now() - t0) / 1000).toFixed(1)} s\n`);
        return r;
      } catch (e: any) {
        errors[m.name] = String(e?.message || e);
        process.stderr.write(`[longhall] ${m.name}: ERROR ${errors[m.name]}\n`);
        return [] as AnyRecord[];
      }
    }));
    records = results.flat();
  }

  const agg = aggregate(records, { weights, routines, machines, sinceMs, untilMs, days });
  const rate = input ? [] : await readRateLimits(machines);
  const cal = calibration(rate, records, weights, input ? sinceMs : collectSinceMs, tz, Object.keys(errors));
  const md = renderReport(agg, weights, { tz, generatedAt: untilMs, errors, top, measured: cal.pts[0] ?? null }) + cal.md + '\n';
  const stamp = localDate(untilMs, tz);
  const outArg = arg('--out');
  const dir = outArg ? dirname(expandHome(outArg)) : reportsDir();
  mkdirSync(dir, { recursive: true });
  const out = outArg ? expandHome(outArg) : join(dir, `usage-${stamp}.md`);
  writeFileSync(out, md);
  if (!input && !process.argv.includes('--no-save')) {
    writeFileSync(join(dir, `usage-${stamp}.ndjson`), records.map(r => JSON.stringify(r)).join('\n') + '\n');
  }

  // Console summary.
  const T = agg.total;
  const p = (lu: number, usd: number) => `${fmtPct(pctFromLU(lu, weights))} (LU) / ${fmtPct(pctFromUSD(usd, weights))} (USD)`;
  const lines: string[] = [];
  lines.push(`Longhall - Claude Code usage, last ${days} days (${localTime(sinceMs, tz)} - ${localTime(untilMs, tz)})`);
  lines.push(`Total: ${T.msgs} msgs, ${fmtTok(T.lu)} LU, ${fmtUsd(T.usd)} => ${p(T.luWeekly, T.usdWeekly)} of the weekly limit${weights.weekly.separatePoolCounts === false ? ' (without the separate pool)' : ''}`);
  if (cal.pts[0]) lines.push(`By measurement (${cal.pts[0].label}: 1% = ${fmtTok(cal.pts[0].luPer)} LU / ${fmtUsd(cal.pts[0].usdPer)}): ${fmtPct(T.luWeekly / cal.pts[0].luPer)} (LU) / ${fmtPct(T.usdWeekly / cal.pts[0].usdPer)} (USD)`);
  if (cal.variants) {
    const v = (x: { pts: { label: string; luPer: number }[] }) => x.pts[0] ? `${x.pts[0].label}: 1% = ${fmtTok(x.pts[0].luPer)} LU` : 'no measurement';
    lines.push(`Calibration - Fable counted: ${v(cal.variants.separateCounts)}; Fable from a separate pool: ${v(cal.variants.separateExcluded)}`);
  }
  lines.push(`Tokens: input ${fmtTok(T.in)}, cache write ${fmtTok(T.cw5 + T.cw1h)}, cache read ${fmtTok(T.cr)}, output ${fmtTok(T.out)}`);
  lines.push(`LU structure: output ${share(T.luOut, T.lu)}, cache write ${share(T.luCw, T.lu)}, input ${share(T.luIn, T.lu)}, cache read ${share(T.luCr, T.lu)}`);
  for (const [k, v] of agg.byKind) lines.push(`  ${k}: ${fmtTok(v.lu)} LU (${share(v.lu, T.lu)})`);
  lines.push('Top 5 sessions:');
  [...agg.sessions.values()].sort((a, b) => b.acc.lu - a.acc.lu).slice(0, 5).forEach((s, i) =>
    lines.push(`  ${i + 1}. ${s.machine} ${s.project} "${(s.routine ? `[${s.routine.routine}] ` : '') + s.label.slice(0, 50)}" ${fmtTok(s.acc.lu)} LU, ${p(s.acc.lu, s.acc.usd)}`));
  const rs = [...agg.routines.values()].sort((a, b) => b.acc.lu - a.acc.lu);
  if (rs.length) {
    lines.push('Routines:');
    for (const r of rs) lines.push(`  ${r.name}: ${r.runs.size} runs${r.blocked.size ? ` (+${r.blocked.size} blocked by limit)` : ''}, ${fmtTok(r.acc.lu)} LU, ${p(r.acc.luWeekly, r.acc.usdWeekly)}`);
  }
  for (const [m, e] of Object.entries(errors)) lines.push(`ERROR ${m}: ${e.slice(0, 200)}`);
  lines.push(`Report: ${out}`);
  process.stdout.write(lines.join('\n') + '\n');
}

const isMain = /report\.m?js$/.test(process.argv[1] || '');
if (isMain) main().catch(e => { process.stderr.write(`longhall report: ${process.env.LONGHALL_DEBUG ? e?.stack || e : e?.message || e}\n`); process.exit(1); });
