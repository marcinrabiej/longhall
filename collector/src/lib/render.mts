// Markdown usage report.
import type { Aggregation, Acc, Kind } from './aggregate.mjs';
import { type Weights, pctFromLU, pctFromUSD } from './weights.mjs';
import { localTime } from './cron.mjs';

export function fmtTok(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' G';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + ' M';
  if (n >= 1e3) return Math.round(n / 1e3) + ' k';
  return String(Math.round(n));
}
export function fmtUsd(n: number): string {
  return '$' + (n >= 100 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2));
}
export function fmtPct(x: number): string {
  if (x === 0) return '0%';
  if (Math.abs(x) < 0.1) return x.toFixed(2) + '%';
  return x.toFixed(1) + '%';
}
export function share(a: number, b: number): string { return b > 0 ? fmtPct((a / b) * 100) : '-'; }
const esc = (s: string) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
export const KIND_LABELS: Record<Kind, string> = { interactive: 'interactive', headless: 'headless (claude -p)', subagent: 'subagent' };
const row = (cells: (string | number)[]) => '| ' + cells.map(c => String(c)).join(' | ') + ' |';
const hdr = (cells: string[]) => row(cells) + '\n' + row(cells.map(() => '---'));

function bar(x: number, max: number, width = 20): string {
  if (max <= 0) return '';
  const n = Math.round((x / max) * width);
  return '█'.repeat(n);
}

export function renderReport(a: Aggregation, w: Weights, opts: { tz: string; generatedAt: number; errors: Record<string, string>; top: number; measured?: { label: string; luPer: number; usdPer: number } | null }): string {
  const T = a.total;
  const K = KIND_LABELS;
  // weekly % is computed from LU/USD that count toward the limit (without separate-pool models when weekly.separatePoolCounts = false)
  const pL = (acc: Acc) => fmtPct(pctFromLU(acc.luWeekly ?? acc.lu, w));
  const pU = (acc: Acc) => fmtPct(pctFromUSD(acc.usdWeekly ?? acc.usd, w)) + (acc.usdUnknownMsgs ? '*' : '');
  const L: string[] = [];
  const day = new Date(opts.generatedAt).toISOString().slice(0, 10);
  L.push(`# Claude Code usage - report ${day}`);
  L.push('');
  L.push(`Window: ${localTime(a.sinceMs, opts.tz)} - ${localTime(a.untilMs, opts.tz)} (${a.days} days, time zone ${opts.tz}). Machines: ${a.machines.join(', ')}. Generated ${localTime(opts.generatedAt, opts.tz)}.`);
  L.push('');
  L.push(`Weekly % estimated two independent ways: **% (LU)** = LU / ${fmtTok(w.weekly.luPerPercent)} LU per 1%, **% (USD)** = API-equivalent cost / $${w.weekly.usdPerPercent} per 1%. Both are priors for calibration (collector/weights.json, overrides in ~/.config/longhall/weights.json).`);
  const errs = Object.entries(opts.errors);
  if (errs.length) {
    L.push('');
    L.push('**Warning - no data from some machines:**');
    for (const [m, e] of errs) L.push(`- ${m}: ${esc(e).slice(0, 300)}`);
  }

  // ---- Summary
  L.push('', '## Window summary', '');
  L.push(hdr(['Token type', 'Tokens', 'LU', 'Share of LU']));
  L.push(row(['Input (uncached)', fmtTok(T.in), fmtTok(T.luIn), share(T.luIn, T.lu)]));
  L.push(row(['Cache write 5 min', fmtTok(T.cw5), '', '']));
  L.push(row(['Cache write 1 h', fmtTok(T.cw1h), '', '']));
  L.push(row(['Cache write total', fmtTok(T.cw5 + T.cw1h), fmtTok(T.luCw), share(T.luCw, T.lu)]));
  L.push(row(['Cache read', fmtTok(T.cr), fmtTok(T.luCr), share(T.luCr, T.lu)]));
  L.push(row([`Output (incl. thinking ${fmtTok(T.think)})`, fmtTok(T.out), fmtTok(T.luOut), share(T.luOut, T.lu)]));
  L.push(row(['**Total**', fmtTok(T.in + T.cw5 + T.cw1h + T.cr + T.out), `**${fmtTok(T.lu)}**`, '100%']));
  L.push('');
  L.push(`- API messages (unique): **${T.msgs.toLocaleString('en-US')}**`);
  L.push(`- Total LU: **${fmtTok(T.lu)}**, USD equivalent: **${fmtUsd(T.usd)}**${T.usdUnknownMsgs ? ` (+${T.usdUnknownMsgs} messages without a price, *)` : ''}`);
  L.push(`- Estimated % of the weekly Max limit (${a.days}-day window): **${pL(T)} by LU** and **${pU(T)} by USD**`);
  if (w.weekly.separatePoolCounts === false && (w.weekly.separatePoolModels || []).length) L.push(`- Separate-pool models (${(w.weekly.separatePoolModels || []).join(', ')}) are not counted toward the weekly %: ${fmtTok(T.luWeekly)} LU of ${fmtTok(T.lu)} LU count toward the limit.`);
  if (opts.measured) L.push(`- By measurement from the data (${opts.measured.label}, see "Calibration": 1% = ${fmtTok(opts.measured.luPer)} LU / ${fmtUsd(opts.measured.usdPer)}): **${fmtPct(T.luWeekly / opts.measured.luPer)} (LU)** / **${fmtPct(T.usdWeekly / opts.measured.usdPer)} (USD)**`);
  L.push(`- Daily average: ${fmtTok(T.lu / a.days)} LU = ${fmtPct(pctFromLU(T.luWeekly, w) / a.days)} (LU) / ${fmtPct(pctFromUSD(T.usdWeekly, w) / a.days)} (USD)`);

  // ---- Daily trend
  L.push('', '## Daily trend', '');
  L.push(hdr(['Day', 'Msgs', 'Input', 'Cache write', 'Cache read', 'Output', 'LU', 'USD', '% (LU)', '% (USD)', '']));
  const days = [...a.byDay.entries()].sort((x, y) => x[0].localeCompare(y[0]));
  const maxDay = Math.max(0, ...days.map(([, v]) => v.lu));
  for (const [d, v] of days) L.push(row([d, v.msgs, fmtTok(v.in), fmtTok(v.cw5 + v.cw1h), fmtTok(v.cr), fmtTok(v.out), fmtTok(v.lu), fmtUsd(v.usd), pL(v), pU(v), bar(v.lu, maxDay)]));

  // ---- Machines and directories
  L.push('', '## Machines and directories', '');
  L.push(hdr(['Machine', 'Directory', 'Sessions', 'Msgs', 'LU', 'USD', '% (LU)', '% (USD)', 'Share']));
  for (const v of [...a.byMachineProject.values()].sort((x, y) => y.acc.lu - x.acc.lu))
    L.push(row([v.machine, esc(v.project), v.sessions.size, v.acc.msgs, fmtTok(v.acc.lu), fmtUsd(v.acc.usd), pL(v.acc), pU(v.acc), share(v.acc.lu, T.lu)]));
  const byMachine = new Map<string, Acc>();
  for (const v of a.byMachineProject.values()) {
    const m = byMachine.get(v.machine) || ({ ...v.acc, msgs: 0, in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, lu: 0, luIn: 0, luCw: 0, luCr: 0, luOut: 0, usd: 0, usdUnknownMsgs: 0, luWeekly: 0, usdWeekly: 0 });
    for (const k of Object.keys(m) as (keyof Acc)[]) (m[k] as number) += v.acc[k] as number;
    byMachine.set(v.machine, m);
  }
  L.push('');
  L.push('Total per machine: ' + [...byMachine.entries()].map(([m, v]) => `**${m}** ${fmtTok(v.lu)} LU, ${fmtUsd(v.usd)} (${pL(v)} / ${pU(v)}, share ${share(v.lu, T.lu)})`).join('; ') + '.');

  // ---- Kind of work
  L.push('', '## Kind of work', '');
  L.push(hdr(['Kind', 'Msgs', 'Input', 'Cache write', 'Output', 'LU', 'USD', '% (LU)', '% (USD)', 'Share']));
  for (const k of ['interactive', 'headless', 'subagent'] as Kind[]) {
    const v = a.byKind.get(k); if (!v) continue;
    L.push(row([K[k], v.msgs, fmtTok(v.in), fmtTok(v.cw5 + v.cw1h), fmtTok(v.out), fmtTok(v.lu), fmtUsd(v.usd), pL(v), pU(v), share(v.lu, T.lu)]));
  }
  const sp = [...a.subagentByParentKind.entries()];
  if (sp.length) L.push('', 'Subagents by parent session kind: ' + sp.map(([k, v]) => `${K[k]} ${fmtTok(v.lu)} LU (${share(v.lu, T.lu)})`).join('; ') + '.');

  // ---- Models
  L.push('', '## Models', '');
  L.push(hdr(['Model', 'Msgs', 'Input', 'Cache write', 'Cache read', 'Output', 'LU factor', 'LU', 'USD', 'Share of LU']));
  for (const [m, v] of [...a.byModel.entries()].sort((x, y) => y[1].acc.lu - x[1].acc.lu)) {
    const f = w.lu.modelFactors[m];
    L.push(row([m, v.acc.msgs, fmtTok(v.acc.in), fmtTok(v.acc.cw5 + v.acc.cw1h), fmtTok(v.acc.cr), fmtTok(v.acc.out),
      f ? `${f.factor} (${f.status})` : `${w.lu.defaultModelFactor} (default)`,
      fmtTok(v.acc.lu), v.priceKnown ? fmtUsd(v.acc.usd) : 'unknown price', share(v.acc.lu, T.lu)]));
  }

  // ---- Top sessions
  L.push('', `## Top ${opts.top} sessions (LU, including subagents)`, '');
  L.push(hdr(['#', 'Machine', 'Directory', 'Label', 'Kind', 'Model', 'Start - end (in window)', 'Msgs', 'LU', '% (LU)', '% (USD)', 'Subag.']));
  const sessions = [...a.sessions.values()].sort((x, y) => y.acc.lu - x.acc.lu);
  sessions.slice(0, opts.top).forEach((s, i) => {
    const model = Object.entries(s.modelsLu).sort((x, y) => y[1] - x[1])[0]?.[0] ?? '?';
    const label = (s.routine ? `[${s.routine.routine}] ` : '') + s.label;
    L.push(row([i + 1, s.machine, esc(s.project), esc(label).slice(0, 70), K[s.kind], model.replace('claude-', ''),
      `${localTime(s.first, opts.tz)} - ${localTime(s.last, opts.tz)}`, s.acc.msgs, fmtTok(s.acc.lu), pL(s.acc), pU(s.acc), share(s.subLu, s.acc.lu)]));
  });

  // ---- Routines
  L.push('', '## Routines (background jobs)', '');
  const rs = [...a.routines.values()].sort((x, y) => y.acc.lu - x.acc.lu);
  if (!rs.length) L.push('No matched routines in the window.');
  else {
    L.push(hdr(['Routine', 'Runs', 'Blocked by limit', 'Sessions', 'LU total', 'LU / run', '% (LU) total', '% (LU) / run', '% (USD) total', 'USD / run', 'Match']));
    for (const r of rs) {
      const n = r.runs.size || 1;
      L.push(row([r.name, r.runs.size, r.blocked?.size || 0, r.sessions, fmtTok(r.acc.lu), fmtTok(r.acc.lu / n), pL(r.acc), fmtPct(pctFromLU(r.acc.luWeekly, w) / n), pU(r.acc), fmtUsd(r.acc.usd / n),
        Object.entries(r.by).map(([k, v]) => `${k}: ${v}`).join(', ')]));
    }
    const rt = rs.reduce((s, r) => s + r.acc.lu, 0);
    const ru = rs.reduce((s, r) => s + r.acc.usd, 0);
    L.push('', `Routines total: **${fmtTok(rt)} LU = ${fmtPct(pctFromLU(rt, w))} (LU) / ${fmtPct(pctFromUSD(ru, w))} (USD)**, ${share(rt, T.lu)} of all usage.`);
    const blocked = a.blockedSessions.filter(b => b.kind === 'headless');
    if (blocked.length) L.push('', `Runs blocked by the limit (headless session with only the limit message, no usage): ${blocked.length} sessions, ${blocked.filter(b => b.routine).length} of them attributed to routines. Not included in the "Runs" column.`);
  }
  const um = [...a.unmatchedHeadless.values()].sort((x, y) => y.acc.lu - x.acc.lu);
  if (um.length) {
    L.push('', 'Headless sessions without a matched routine (grouped by the start of the first prompt):', '');
    L.push(hdr(['Machine', 'Directory', 'Prompt start', 'Sessions', 'LU', '% (LU)', '% (USD)']));
    for (const [k, v] of [...a.unmatchedHeadless.entries()].sort((x, y) => y[1].acc.lu - x[1].acc.lu).slice(0, 15))
      L.push(row([v.machine, esc(v.cwd), esc(k.split('|').slice(2).join('|')), v.sessions.size, fmtTok(v.acc.lu), pL(v.acc), pU(v.acc)]));
  }

  // ---- Suspects
  L.push('', '## Suspects (facts computed from the data)', '');
  L.push(`- **LU structure**: output ${share(T.luOut, T.lu)}, cache writes ${share(T.luCw, T.lu)}, uncached input ${share(T.luIn, T.lu)}, cache reads ${share(T.luCr, T.lu)}. In USD cache reads weigh much more than in LU (a cache read costs 5-10% of the input price, while its LU weight is only 2%).`);
  L.push(`- **Thinking**: ${fmtTok(T.think)} thinking tokens = ${share(T.think, T.out)} of output, i.e. about ${share(T.think / Math.max(T.out, 1) * T.luOut, T.lu)} of all LU.`);
  L.push(`- **Cache writes after a gap > 1 h in the same session** (the 1 h cache expired, the whole context written again): ${a.idle1h.msgs} messages, ${fmtTok(a.idle1h.cwTokens)} write tokens, ${fmtTok(a.idle1h.lu)} LU = ${share(a.idle1h.lu, T.lu)} of the total (${fmtPct(pctFromLU(a.idle1h.lu, w))} of the week by LU).`);
  L.push(`- **5 min cache writes after a 5-60 min gap**: ${a.idle5m.msgs} messages, ${fmtTok(a.idle5m.cw5Tokens)} tokens, ${fmtTok(a.idle5m.lu)} LU (${share(a.idle5m.lu, T.lu)}).`);
  L.push(`- **Large cache writes** (>= ${fmtTok(a.bigWrites.threshold)} tokens in one message: session start, resume, compaction, model switch): ${a.bigWrites.msgs} messages, ${fmtTok(a.bigWrites.cwTokens)} tokens, ${fmtTok(a.bigWrites.lu)} LU = ${share(a.bigWrites.lu, T.lu)}.`);
  const ttl = (['interactive', 'headless', 'subagent'] as Kind[]).filter(k => a.byKind.get(k)).map(k => { const v = a.byKind.get(k)!; return `${K[k]}: 5 min ${fmtTok(v.cw5)} / 1 h ${fmtTok(v.cw1h)}`; });
  L.push(`- **Cache write TTL by kind** (a 5 min TTL expires after a short pause, e.g. waiting for a long tool or a subagent): ${ttl.join('; ')}.`);
  const subAcc = a.byKind.get('subagent');
  L.push(`- **Subagents**: ${subAcc ? `${fmtTok(subAcc.lu)} LU = ${share(subAcc.lu, T.lu)} of the total (${pL(subAcc)} / ${pU(subAcc)} of the week)` : 'none'}.`);
  const hl = a.byKind.get('headless');
  L.push(`- **Headless (claude -p)**: ${hl ? `${fmtTok(hl.lu)} LU = ${share(hl.lu, T.lu)} (excluding their subagents)` : 'none'}.`);
  const top5 = sessions.slice(0, 5).reduce((s, x) => s + x.acc.lu, 0);
  L.push(`- **Concentration**: the 5 largest sessions = ${share(top5, T.lu)} of LU; sessions with activity: ${a.sessions.size}.`);

  const subs = [...a.subagents.values()].sort((x, y) => y.acc.lu - x.acc.lu).slice(0, 10);
  if (subs.length) {
    L.push('', 'Most expensive subagent runs:', '');
    L.push(hdr(['Machine', 'Type', 'Description', 'Parent session', 'Msgs', 'LU', '% (LU)']));
    for (const s of subs) L.push(row([s.machine, s.agentType || '?', esc(s.label).slice(0, 60), esc(s.parentLabel).slice(0, 40), s.acc.msgs, fmtTok(s.acc.lu), pL(s.acc)]));
  }
  L.push('', 'Sessions with the most API messages:', '');
  L.push(hdr(['Machine', 'Label', 'Msgs', 'LU', 'LU / msg', 'Avg cache read / msg']));
  for (const s of [...a.sessions.values()].sort((x, y) => y.acc.msgs - x.acc.msgs).slice(0, 10))
    L.push(row([s.machine, esc(s.label).slice(0, 60), s.acc.msgs, fmtTok(s.acc.lu), fmtTok(s.acc.lu / Math.max(s.acc.msgs, 1)), fmtTok(s.acc.cr / Math.max(s.acc.msgs, 1))]));

  // ---- Coverage
  L.push('', '## Data coverage and method', '', 'Scan counters cover the report window plus 7 days back (calibration data); the tables above count only the window.', '');
  L.push(hdr(['Machine', 'Files', 'MB', 'Assistant lines with usage', 'Unique msgs (scan)', 'Duplicate lines', 'Differing usage in duplicate', 'Multiple iterations', 'Entrypoint', 'Speed', 'Scan time']));
  for (const s of a.stats)
    L.push(row([s.machine, s.files, Math.round(s.bytes / 1e6), s.assistantLinesWithUsage, s.uniqueMessages, s.duplicateLines, s.idsWithDifferingUsage, s.multiIterationMessages,
      Object.entries(s.entrypoints).map(([k, v]) => `${k}: ${v}`).join(', '), Object.entries(s.speeds).map(([k, v]) => `${k}: ${v}`).join(', '), `${(s.durationMs / 1000).toFixed(1)} s`]));
  L.push('');
  const tw = w.lu.tokenWeights;
  L.push(`- LU weights (priors): input ${tw.input}, cache write 5 min ${tw.cacheWrite5m}, cache write 1 h ${tw.cacheWrite1h}, cache read ${tw.cacheRead}, output ${tw.output}; model factors in the "Models" table. 1% of the week = ${fmtTok(w.weekly.luPerPercent)} LU or $${w.weekly.usdPerPercent}.`);
  L.push('- Deduplication: one API message is written as several lines (one per content block) with the same message.id; it is counted once, using the line with the largest output_tokens (earlier lines carry an incomplete streaming output count).');
  L.push('- Kind: subagent = file in <session>/subagents/ or isSidechain; headless = entrypoint starting with "sdk" (claude -p gives "sdk-cli"); the rest is interactive. Routines: cwd + session start relative to the cron schedule (+ first prompt), configured in ~/.config/longhall/routines.json.');
  L.push('- Gaps: claude.ai chat and the mobile app leave no files on these machines but share the same limit. Internal Claude Code calls (e.g. Haiku for web search and titles) are not in transcripts - they only show up in the aggregate cost-state entry at the end of some files. Claude Desktop/Cowork sessions and machines not listed in machines.json are not counted either.');
  if (a.unknownModels.size) L.push(`- Models without a price or without an LU factor (default factor used): ${[...a.unknownModels].join(', ')}.`);
  L.push('');
  return L.join('\n');
}
