// Edge cases found by an independent verification of the collector. Fixtures are built on the fly in a temporary
// directory under collector/test/ and removed after the test.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { collect, type MsgRecord, type SessionRecord, type StatsRecord, type AnyRecord } from '../collect.mjs';
import { aggregate, selectMachines, type MachineCfg } from '../lib/aggregate.mjs';
import { weekStartOf, type Weights } from '../lib/weights.mjs';
import type { RoutineDef } from '../lib/routines.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..');
const weights: Weights = JSON.parse(readFileSync(join(collectorDir, 'weights.json'), 'utf8'));
const tmpRoot = mkdtempSync(join(collectorDir, 'test', '.tmp-edge-'));
after(() => rmSync(tmpRoot, { recursive: true, force: true }));

let n = 0;
function makeRoot(files: Record<string, string[]>): string {
  const root = join(tmpRoot, `r${n++}`);
  for (const [rel, lines] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, lines.join('\n') + '\n');
  }
  return root;
}

interface A { id: string; ts: string; out?: number; cr?: number; model?: string; ep?: string; side?: boolean; cwd?: string; iterations?: unknown[]; }
const asst = (a: A) => JSON.stringify({
  parentUuid: null, isSidechain: a.side ?? false, cwd: a.cwd ?? '/home/t/p', sessionId: 's', version: '2.1.312', entrypoint: a.ep ?? 'cli',
  type: 'assistant', timestamp: a.ts,
  message: { id: a.id, model: a.model ?? 'claude-opus-5', role: 'assistant', type: 'message', content: [{ type: 'text', text: 'x' }],
    usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: a.cr ?? 1000, output_tokens: a.out ?? 50,
      cache_creation: { ephemeral_1h_input_tokens: 100, ephemeral_5m_input_tokens: 0 }, service_tier: 'standard', speed: 'standard',
      ...(a.iterations ? { iterations: a.iterations } : {}) } },
});
const user = (ts: string, text: string, ep = 'cli', cwd = '/home/t/p') => JSON.stringify({ type: 'user', timestamp: ts, cwd, entrypoint: ep, isSidechain: false, message: { role: 'user', content: text } });

const SINCE = Date.parse('2026-10-25T22:00:00Z');
const msgsOf = (r: AnyRecord[]) => r.filter((x): x is MsgRecord => x.t === 'msg');
const statsOf = (r: AnyRecord[]) => r.find((x): x is StatsRecord => x.t === 'stats')!;

test('same message.id in the main file and in a subagent (fork): counted once, from the full copy in the main thread', async () => {
  // A subagent fork copies parent messages into its transcript; the copy may be truncated (streaming output_tokens).
  const sid = 'aaaaaaaa-0000-0000-0000-000000000001';
  for (const subFirst of [false, true]) {
    const files: Record<string, string[]> = {};
    const sub = `-home-t-p/${sid}/subagents/agent-f1.jsonl`;
    const main = `-home-t-p/${sid}.jsonl`;
    const mk = () => {
      files[main] = [user('2026-10-27T10:00:00.000Z', 'start'), asst({ id: 'msg_X', ts: '2026-10-27T10:00:05.000Z', out: 7551 })];
      files[sub] = [asst({ id: 'msg_X', ts: '2026-10-27T10:01:00.000Z', out: 2, side: true }), asst({ id: 'msg_Y', ts: '2026-10-27T10:01:10.000Z', out: 30, side: true })];
    };
    mk();
    // write order does not affect readdir, but both variants are checked so the test does not depend on file system order
    const root = makeRoot(subFirst ? { [sub]: files[sub], [main]: files[main] } : files);
    const r = await collect({ root, sinceMs: SINCE, machine: 't' });
    const x = msgsOf(r).filter(m => m.id === 'msg_X');
    assert.equal(x.length, 1);
    assert.equal(x[0].out, 7551, 'full copy from the main thread');
    assert.equal(x[0].file, 'main');
    assert.equal(statsOf(r).crossFileDuplicateIds, 1);
  }
});

test('cross-file duplicate of a multi-iteration message: no iteration is counted twice', async () => {
  const sid = 'aaaaaaaa-0000-0000-0000-000000000002';
  const its = [
    { input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 500, cache_creation_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }, type: 'message', model: 'claude-fable-5-1' },
    { input_tokens: 3, output_tokens: 40, cache_read_input_tokens: 400, cache_creation_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }, type: 'fallback_message', model: 'claude-opus-4-8' },
  ];
  const root = makeRoot({
    [`-home-t-p/${sid}.jsonl`]: [asst({ id: 'msg_IT', ts: '2026-10-27T10:00:05.000Z', iterations: its })],
    [`-home-t-p/${sid}/subagents/agent-f2.jsonl`]: [asst({ id: 'msg_IT', ts: '2026-10-27T10:00:06.000Z', iterations: its, side: true })],
  });
  const r = await collect({ root, sinceMs: SINCE, machine: 't' });
  const x = msgsOf(r).filter(m => m.id === 'msg_IT');
  assert.deepEqual(x.map((m: MsgRecord) => m.iter).sort(), [0, 1]);
  assert.ok(x.every((m: MsgRecord) => m.file === 'main'));
});

test('session crossing the window boundary: only messages since --since count, session start from the whole history', async () => {
  const sid = 'aaaaaaaa-0000-0000-0000-000000000003';
  const root = makeRoot({
    [`-home-t-p/${sid}.jsonl`]: [
      user('2026-10-25T21:00:00.000Z', 'long session'),
      asst({ id: 'msg_before', ts: '2026-10-25T21:59:59.999Z' }),
      asst({ id: 'msg_after', ts: '2026-10-25T22:00:00.000Z' }),
      asst({ id: 'msg_later', ts: '2026-10-26T09:00:00.000Z' }),
    ],
  });
  const r = await collect({ root, sinceMs: SINCE, machine: 't' });
  assert.deepEqual(msgsOf(r).map(m => m.id).sort(), ['msg_after', 'msg_later']);
  const s = r.find((x): x is SessionRecord => x.t === 'session')!;
  assert.equal(s.start, '2026-10-25T21:00:00.000Z');
  assert.equal(s.msgsInWindow, 2);
  // msg_after computes its gap from a message before the window too
  assert.equal(msgsOf(r).find(m => m.id === 'msg_after')!.gapSec, 0);
});

test('broken lines: a truncated assistant line and garbage with a type marker count as parseErrors, the rest of the file is counted', async () => {
  const sid = 'aaaaaaaa-0000-0000-0000-000000000004';
  const good = asst({ id: 'msg_ok', ts: '2026-10-27T10:00:05.000Z' });
  const root = makeRoot({
    [`-home-t-p/${sid}.jsonl`]: [good.slice(0, good.indexOf('"usage"')), 'xx{"type":"assistant"', '', '\u0000\u0000', asst({ id: 'msg_ok2', ts: '2026-10-27T10:00:09.000Z' }), good],
  });
  const r = await collect({ root, sinceMs: SINCE, machine: 't' });
  assert.deepEqual(msgsOf(r).map(m => m.id).sort(), ['msg_ok', 'msg_ok2']);
  // lines without a type marker (e.g. zero bytes) are skipped without parsing, so they are not parseErrors
  assert.equal(statsOf(r).parseErrors, 2);
});

test('subagent of a headless session: kind subagent, parent headless, usage added to the parent session and the routine', async () => {
  const sid = 'aaaaaaaa-0000-0000-0000-000000000005';
  const cwd = '/home/t/dev/acme/support';
  const root = makeRoot({
    [`-home-t-dev-acme-support/${sid}.jsonl`]: [
      user('2026-10-27T10:07:30.000Z', '/nightly-review', 'sdk-cli', cwd),
      asst({ id: 'msg_H', ts: '2026-10-27T10:07:40.000Z', ep: 'sdk-cli', cwd }),
    ],
    [`-home-t-dev-acme-support/${sid}/subagents/agent-s1.jsonl`]: [
      asst({ id: 'msg_HS', ts: '2026-10-27T10:08:00.000Z', ep: 'sdk-cli', side: true, cwd }),
    ],
  });
  const recs = await collect({ root, sinceMs: SINCE, machine: 't' });
  const routines: RoutineDef[] = [{ name: 'nightly-review', machine: 't', cwd, cron: '7,37 * * * *', toleranceMin: 25, prompt: '^/nightly-review' }];
  const agg = aggregate(recs, { weights, routines, machines: [{ name: 't', type: 'local', tz: 'Europe/Warsaw' }], sinceMs: SINCE, untilMs: Date.parse('2026-11-01T00:00:00Z'), days: 7 });
  const s = agg.sessions.get(`t|${sid}`)!;
  assert.equal(s.acc.msgs, 2);
  assert.ok(s.subLu > 0 && s.subLu < s.acc.lu);
  assert.equal(agg.byKind.get('subagent')!.msgs, 1);
  assert.equal(agg.subagentByParentKind.get('headless')!.msgs, 1);
  assert.equal(agg.routines.get('nightly-review')!.acc.msgs, 2);
  assert.equal(agg.routines.get('nightly-review')!.runs.size, 1);
});

test('day split in Europe/Warsaw around the DST change (2026-10-25)', async () => {
  const sid = 'aaaaaaaa-0000-0000-0000-000000000006';
  const root = makeRoot({
    [`-home-t-p/${sid}.jsonl`]: [
      asst({ id: 'd1', ts: '2026-10-24T21:59:00.000Z' }), // 23:59 CEST 24.10
      asst({ id: 'd2', ts: '2026-10-24T22:01:00.000Z' }), // 00:01 CEST 25.10
      asst({ id: 'd3', ts: '2026-10-25T22:59:00.000Z' }), // 23:59 CET 25.10
      asst({ id: 'd4', ts: '2026-10-25T23:01:00.000Z' }), // 00:01 CET 26.10
    ],
  });
  const since = Date.parse('2026-10-20T00:00:00Z');
  const recs = await collect({ root, sinceMs: since, machine: 't' });
  const agg = aggregate(recs, { weights, routines: [], machines: [{ name: 't', type: 'local', tz: 'Europe/Warsaw' }], sinceMs: since, untilMs: Date.parse('2026-11-01T00:00:00Z'), days: 7 });
  assert.deepEqual([...agg.byDay.entries()].map(([d, a]) => [d, a.msgs]).sort(), [['2026-10-24', 1], ['2026-10-25', 2], ['2026-10-26', 1]]);
});

test('--machines: an unknown machine name is an error, not an empty report', () => {
  const ms: MachineCfg[] = [{ name: 'laptop', type: 'local', tz: 'Europe/Warsaw' }, { name: 'devbox', type: 'ssh', tz: 'Europe/Warsaw' }];
  assert.deepEqual(selectMachines(ms, undefined).map(m => m.name), ['laptop', 'devbox']);
  assert.deepEqual(selectMachines(ms, 'devbox').map(m => m.name), ['devbox']);
  assert.throws(() => selectMachines(ms, 'laptop,remote-1'), /Unknown machines in --machines: remote-1/);
});

// Synthetic weekly account timeline, independent of the calendar-only tests above.
test('limit week start from the reset anchor (fixed 7 x 24 h step in UTC)', () => {
  const anchor = Date.parse('2024-11-09T10:00:00Z');
  // Synthetic hit at 1 Nov 2024 12:00 UTC -> week from 26 Oct 10:00 UTC (12:00 CEST).
  assert.equal(weekStartOf(anchor, Date.parse('2024-11-01T12:00:00Z')), Date.parse('2024-10-26T10:00:00Z'));
  // a new week starts exactly at the reset instant
  assert.equal(weekStartOf(anchor, Date.parse('2024-11-02T10:00:00Z')), Date.parse('2024-11-02T10:00:00Z'));
  assert.equal(weekStartOf(anchor, Date.parse('2024-11-02T09:59:59Z')), Date.parse('2024-10-26T10:00:00Z'));
  // after the anchor (statusline log older than the data)
  assert.equal(weekStartOf(anchor, Date.parse('2024-11-11T10:00:00Z')), anchor);
  // A synthetic September hit uses the same weekly grid: reset 14 Sep 2024 10:00 UTC.
  assert.equal(weekStartOf(anchor, Date.parse('2024-09-13T12:00:00Z')) + 7 * 86400e3, Date.parse('2024-09-14T10:00:00Z'));
  assert.ok(Number.isNaN(weekStartOf(NaN, Date.now())));
});
