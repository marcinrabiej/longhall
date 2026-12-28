import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, utimesSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { collect, cleanPrompt, parseSince, type MsgRecord, type SessionRecord, type StatsRecord, type AnyRecord } from '../collect.mjs';
import { computeLU, computeUSD, canonicalModel, luParts, type Weights } from '../lib/weights.mjs';
import { parseCron, findCronTick, localDate } from '../lib/cron.mjs';
import { compileRoutines, matchRoutine, type RoutineDef } from '../lib/routines.mjs';
import { aggregate } from '../lib/aggregate.mjs';
import { renderReport, fmtTok, fmtUsd, fmtPct } from '../lib/render.mjs';

const here = dirname(fileURLToPath(import.meta.url));      // dist/test
const collectorDir = join(here, '..', '..');
const root = join(collectorDir, 'test', 'fixtures', 'projects');
const weights: Weights = JSON.parse(readFileSync(join(collectorDir, 'weights.json'), 'utf8'));
const SINCE = Date.parse('2026-01-01T00:00:00Z');
// The old file must have an old mtime regardless of when the repo was cloned.
utimesSync(join(root, '-home-test-dev-proj', '33333333-3333-3333-3333-333333333333.jsonl'), new Date('2020-01-01'), new Date('2020-01-01'));

let cached: AnyRecord[] | null = null;
async function recs() { return cached ??= await collect({ root, sinceMs: SINCE, machine: 'test' }); }
const msgs = async () => (await recs()).filter((r): r is MsgRecord => r.t === 'msg');

test('dedup by message.id: several lines of one message count once, with the largest output_tokens', async () => {
  const a = (await msgs()).filter(m => m.id === 'msg_A');
  assert.equal(a.length, 1);
  assert.equal(a[0].out, 500);
  assert.equal(a[0].think, 100);
  assert.equal(a[0].cw1h, 1000);
  assert.equal(a[0].cr, 5000);
  const st = (await recs()).find((r): r is StatsRecord => r.t === 'stats')!;
  assert.equal(st.duplicateLines, 2);
  assert.equal(st.idsWithDifferingUsage, 1); // only output_tokens differ (streaming)
});

test('multiple iterations (model fallback) give separate records with the iteration models', async () => {
  const c = (await msgs()).filter(m => m.id === 'msg_C').sort((x, y) => x.iter - y.iter);
  assert.equal(c.length, 2);
  assert.equal(c[0].model, 'claude-fable-5-1');
  assert.equal(c[0].out, 300);
  assert.equal(c[0].cw1h, 60);
  assert.equal(c[1].model, 'claude-opus-4-8');
  assert.equal(c[1].in, 410);
});

test('skips files older than --since, synthetic messages are not counted, limit message is detected', async () => {
  const all = await recs();
  assert.ok(!all.some(r => r.t === 'msg' && r.id === 'msg_OLD'));
  assert.ok(!all.some(r => r.t === 'msg' && r.model === '<synthetic>' && r.id === 'synth1' && r.out > 0));
  const lim = all.filter(r => r.t === 'limit');
  assert.equal(lim.length, 1);
});

test('a line with literal U+2028/U+2029 in content does not split (compact JSON, no spaces)', async () => {
  const u = (await msgs()).find(m => m.id === 'msg_U');
  assert.ok(u, 'msg_U must be counted');
  assert.equal(u!.out, 40);
  const st = (await recs()).find((r): r is StatsRecord => r.t === 'stats')!;
  assert.equal(st.parseErrors, 0);
});

test('gap since the previous message (to detect cache writes after idle time)', async () => {
  const b = (await msgs()).find(m => m.id === 'msg_B')!;
  assert.equal(b.gapSec, 7200);
  const a = (await msgs()).find(m => m.id === 'msg_A')!;
  assert.equal(a.gapSec, null);
});

test('session metadata: title, first prompt, subagent from meta.json', async () => {
  const all = await recs();
  const main = all.find((r): r is SessionRecord => r.t === 'session' && r.file === 'main' && r.sid.startsWith('1111'))!;
  assert.equal(main.title, 'Test session');
  assert.equal(main.firstPrompt, 'Fix the bug in the usage report');
  const sub = all.find((r): r is SessionRecord => r.t === 'session' && r.file === 'subagent')!;
  assert.equal(sub.sid, '11111111-1111-1111-1111-111111111111');
  assert.equal(sub.agentId, 'a1');
  assert.equal(sub.agentType, 'Explore');
  assert.equal(sub.agentDesc, 'Log review');
  const s1 = (await msgs()).find(m => m.id === 'msg_S1')!;
  assert.equal(s1.file, 'subagent');
  assert.equal(s1.cw5, 3000);
});

test('profile tagging (0.28.5): --profile-map tags the named sessions and their subagents, --profile the whole root', async () => {
  const P = '22222222-2222-2222-2222-222222222222';
  const m = await collect({ root, sinceMs: SINCE, machine: 'test', profileMap: { [P]: 'work' } });
  const withSid = m.filter(r => 'sid' in r) as (MsgRecord | SessionRecord)[];
  assert.ok(withSid.some(r => r.sid === P));
  for (const r of withSid) assert.equal(r.profile, r.sid === P ? 'work' : undefined, `${r.t} ${r.sid}`);
  assert.equal((m.find(r => r.t === 'stats') as StatsRecord).profile, undefined);
  // the owner's records are the same as without a map
  const plain = (await msgs()).filter(r => r.sid !== P).map(r => r.id).sort();
  assert.deepEqual(m.filter((r): r is MsgRecord => r.t === 'msg' && !r.profile).map(r => r.id).sort(), plain);
  const all = await collect({ root, sinceMs: SINCE, machine: 'test', profile: 'work' });
  assert.ok(all.length > 0 && all.every(r => (r as any).profile === 'work'));
  // the CLI reads the map from a file
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'lh-collect-'));
  writeFileSync(join(dir, 'map.json'), JSON.stringify({ [P]: 'work' }));
  const out = execFileSync(process.execPath, [join(here, '..', 'collect.mjs'), '--emit', '--since', '2026-01-01', '--machine', 'test', '--root', root, '--profile-map', join(dir, 'map.json')], { encoding: 'utf8' });
  const lines = out.split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.ok(lines.some(r => r.sid === P && r.profile === 'work'));
  assert.ok(lines.filter(r => r.sid && r.sid !== P).every(r => r.profile === undefined));
});

test('cleanPrompt: commands, system reminders, caveat', () => {
  assert.equal(cleanPrompt('<command-message>nightly-review</command-message>\n<command-name>/nightly-review</command-name>'), '/nightly-review');
  assert.equal(cleanPrompt('<command-name>/triage</command-name><command-args>backlog</command-args>'), '/triage backlog');
  assert.equal(cleanPrompt('<local-command-caveat>Caveat: x</local-command-caveat>'), null);
  assert.equal(cleanPrompt('<system-reminder>a</system-reminder>'), null);
  assert.equal(cleanPrompt('x'.repeat(300))!.length, 100);
});

test('parseSince', () => {
  const now = Date.parse('2026-11-01T12:00:00Z');
  assert.equal(parseSince('7d', now), now - 7 * 86400e3);
  assert.equal(parseSince('48h', now), now - 48 * 3600e3);
  assert.equal(parseSince('2026-10-25T00:00:00Z', now), Date.parse('2026-10-25T00:00:00Z'));
});

test('LU weights: token types and model factor', () => {
  const m = { in: 1000, cw5: 2000, cw1h: 3000, cr: 100000, out: 400, model: 'claude-opus-5' };
  // 1000*1 + 2000*1 + 3000*1 + 100000*0.02 + 400*5 = 10000
  assert.equal(computeLU(m, weights), 10000);
  assert.ok(Math.abs(computeLU({ ...m, model: 'claude-opus-5-5' }, weights) - 6000) < 1e-9); // factor 0.6
  const p = luParts(m, weights);
  assert.equal(p.cacheRead, 2000);
  assert.equal(p.output, 2000);
  // unknown model -> default factor 1.0
  assert.equal(computeLU({ ...m, model: 'claude-new-9' }, weights), 10000);
});

test('USD: price list, dated alias, unknown model, fast mode, long context', () => {
  const m = { in: 1e6, cw5: 1e6, cw1h: 1e6, cr: 1e6, out: 1e6, model: 'claude-opus-5-5' };
  assert.ok(Math.abs(computeUSD(m, weights)! - (4 + 5 + 8 + 0.2 + 20)) < 1e-9);
  assert.ok(Math.abs(computeUSD({ ...m, speed: 'fast' }, weights)! - 2 * 37.2) < 1e-9);
  assert.equal(canonicalModel('claude-haiku-4-5-20251001', weights), 'claude-haiku-4-5');
  assert.equal(computeUSD({ ...m, model: 'claude-new-9' }, weights), null);
  const h = { in: 1000, cw5: 0, cw1h: 0, cr: 0, out: 1000, model: 'claude-haiku-5-5' };
  assert.ok(Math.abs(computeUSD(h, weights)! - (1000 * 0.1 + 1000 * 0.5) / 1e6) < 1e-12);
  assert.ok(Math.abs(computeUSD({ ...h, cr: 200000 }, weights)! - 5 * (1000 * 0.1 + 200000 * 0.01 + 1000 * 0.5) / 1e6) < 1e-12);
});

test('0.29.7: Opus 5.6 and Sonnet 5.6 have a model factor and a price (not the default factor 1.0, not null)', () => {
  const m = { in: 1e6, cw5: 1e6, cw1h: 1e6, cr: 1e6, out: 1e6 };
  assert.ok(Math.abs(computeUSD({ ...m, model: 'claude-opus-5-6' }, weights)! - (4 + 5 + 8 + 0.2 + 20)) < 1e-9);
  assert.ok(Math.abs(computeUSD({ ...m, model: 'claude-opus-5-6[1m]', speed: 'fast' }, weights)! - 2 * 37.2) < 1e-9);
  assert.ok(Math.abs(computeUSD({ ...m, model: 'claude-sonnet-5-6' }, weights)! - (2 + 2.5 + 4 + 0.1 + 10)) < 1e-9);
  const t = { in: 1000, cw5: 0, cw1h: 0, cr: 0, out: 0 };
  assert.equal(computeLU({ ...t, model: 'claude-opus-5-6' }, weights), computeLU({ ...t, model: 'claude-opus-5-5' }, weights));
  assert.ok(Math.abs(computeLU({ ...t, model: 'claude-sonnet-5-6' }, weights) - 400) < 1e-9);
});

test('cron: fields, day-of-week 7 = Sunday, tick in the Europe/Warsaw zone', () => {
  const c = parseCron('7,37 * * * *');
  assert.deepEqual([...c.minute], [7, 37]);
  assert.ok(parseCron('0 7 * * 7').dow.has(0));
  assert.deepEqual([...parseCron('*/30 * * * *').minute], [0, 30]);
  assert.deepEqual([...parseCron('23 */6 * * *').hour], [0, 6, 12, 18]);
  // 2026-10-27 10:08:30 UTC = 11:08 CET -> tick at 11:07 local = 10:07 UTC
  const tick = findCronTick(c, Date.parse('2026-10-27T10:08:30Z'), 'Europe/Warsaw', 25);
  assert.equal(tick, Date.parse('2026-10-27T10:07:00Z'));
  // Tuesday 08:00 local (summer, CEST): 2026-10-20 06:00 UTC
  assert.equal(findCronTick(parseCron('0 8 * * 2'), Date.parse('2026-10-20T06:03:00Z'), 'Europe/Warsaw', 20), Date.parse('2026-10-20T06:00:00Z'));
  assert.equal(findCronTick(parseCron('0 8 * * 2'), Date.parse('2026-10-21T06:03:00Z'), 'Europe/Warsaw', 20), null); // Wednesday
  assert.equal(localDate(Date.parse('2026-10-27T23:30:00Z'), 'Europe/Warsaw'), '2026-10-28');
});

const routineDefs: RoutineDef[] = [
  { name: 'nightly-review', machine: 'test', cwd: '/home/test/dev/acme/support', cron: '7,37 * * * *', toleranceMin: 25, prompt: '^/nightly-review' },
  { name: 'keepalive', machine: 'test', cwd: '/home/test', cron: '23 */6 * * *', toleranceMin: 5, prompt: '^ok$' },
  { name: 'audit', machine: 'test', cwd: '/home/test/.local/state/audit*', cron: '0 7 * * 1', toleranceMin: 30 },
];

test('routine matching: cron+prompt, prompt only outside the schedule, wrong prompt, cwd pattern', () => {
  const R = compileRoutines(routineDefs);
  const tz = 'Europe/Warsaw';
  const m1 = matchRoutine({ machine: 'test', cwd: '/home/test/dev/acme/support', start: Date.parse('2026-10-27T10:08:30Z'), firstPrompt: '/nightly-review' }, R, tz)!;
  assert.equal(m1.routine, 'nightly-review');
  assert.equal(m1.by, 'cron+prompt');
  // keepalive at 06:24 local (CET) -> 05:24 UTC
  assert.equal(matchRoutine({ machine: 'test', cwd: '/home/test', start: Date.parse('2026-10-27T05:24:10Z'), firstPrompt: 'ok' }, R, tz)!.by, 'cron+prompt');
  // the same prompt in the middle of the day -> prompt only (manual / catch-up run)
  assert.equal(matchRoutine({ machine: 'test', cwd: '/home/test', start: Date.parse('2026-10-27T13:00:00Z'), firstPrompt: 'ok' }, R, tz)!.by, 'prompt');
  // a different prompt in the same directory -> no routine
  assert.equal(matchRoutine({ machine: 'test', cwd: '/home/test', start: Date.parse('2026-10-27T05:24:10Z'), firstPrompt: 'do something' }, R, tz), null);
  // another machine -> none
  assert.equal(matchRoutine({ machine: 'other', cwd: '/home/test/dev/acme/support', start: Date.parse('2026-10-27T10:08:30Z'), firstPrompt: '/nightly-review' }, R, tz), null);
  // cwd pattern with *, Monday 07:12 CET
  const b = matchRoutine({ machine: 'test', cwd: '/home/test/.local/state/audit/2026-10-26', start: Date.parse('2026-10-26T06:12:00Z'), firstPrompt: 'You are an auditor' }, R, tz)!;
  assert.equal(b.routine, 'audit');
  assert.equal(b.by, 'cron');
});

test('end-to-end aggregation on the fixture', async () => {
  const all = await recs();
  const agg = aggregate(all, {
    weights, routines: routineDefs, machines: [{ name: 'test', type: 'local', tz: 'Europe/Warsaw' }],
    sinceMs: SINCE, untilMs: Date.parse('2027-01-01T00:00:00Z'), days: 7,
  });
  const ms = await msgs();
  const expected = ms.filter(m => m.model !== '<synthetic>').reduce((s, m) => s + computeLU(m, weights), 0);
  assert.ok(Math.abs(agg.total.lu - expected) < 1e-6);
  assert.equal(agg.total.msgs, 6); // A, B, C (two iterations = one message), S1, U, H1
  assert.ok(agg.byKind.get('subagent')!.lu > 0);
  assert.ok(agg.byKind.get('headless')!.lu > 0);
  const r = agg.routines.get('nightly-review')!;
  assert.equal(r.runs.size, 1);
  assert.equal(agg.idle1h.msgs, 1);       // msg_B after a 2 h gap
  assert.equal(agg.idle1h.cwTokens, 20000);
  const s = agg.sessions.get('test|11111111-1111-1111-1111-111111111111')!;
  assert.equal(s.label, 'Test session');
  assert.ok(s.subLu > 0);
});

test('markdown report renders in English with LU units', async () => {
  const all = await recs();
  const agg = aggregate(all, {
    weights, routines: routineDefs, machines: [{ name: 'test', type: 'local', tz: 'UTC' }],
    sinceMs: SINCE, untilMs: Date.parse('2027-01-01T00:00:00Z'), days: 7,
  });
  const md = renderReport(agg, weights, { tz: 'UTC', generatedAt: Date.parse('2026-11-02T08:00:00Z'), errors: { devbox: 'ssh failed' }, top: 5 });
  for (const h of ['# Claude Code usage - report 2026-11-02', '## Window summary', '## Daily trend', '## Machines and directories', '## Kind of work', '## Models', '## Top 5 sessions', '## Routines (background jobs)', '## Suspects', '## Data coverage and method']) assert.ok(md.includes(h), h);
  assert.match(md, /\| Token type \| Tokens \| LU \| Share of LU \|/);
  assert.match(md, /no data from some machines/);
  assert.match(md, /\[nightly-review\]/);
  assert.doesNotMatch(md, /\bJL\b/);
  assert.equal(fmtTok(1234567), '1.2 M');
  assert.equal(fmtUsd(1234.4), '$1,234');
  assert.equal(fmtUsd(12.5), '$12.50');
  assert.equal(fmtPct(0.05), '0.05%');
});
