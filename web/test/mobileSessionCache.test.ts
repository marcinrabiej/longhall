// 0.26.6: the phone's session cache - what to prefetch, and that a prefetch keeps earlier pages a view loaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearSnaps, getSnap, prefetch, prefetchPlan, putSnap } from '../src/mobile/sessionCache.ts';

test('prefetch plan: waiting and working sessions first, then the most recent; unchanged copies skipped', async () => {
  clearSnaps();
  const list = [
    { key: 'm/a', activity: '2026-12-04T08:00:00Z', hot: false },
    { key: 'm/b', activity: '2026-12-04T09:00:00Z', hot: false },
    { key: 'm/c', activity: '2026-12-04T07:00:00Z', hot: true },
    { key: 'm/d', activity: null, hot: false },
  ];
  assert.deepEqual(prefetchPlan(list, 3), ['m/c', 'm/b', 'm/a']);
  putSnap('m/b', { latest: [], activity: '2026-12-04T09:00:00Z' });
  assert.deepEqual(prefetchPlan(list, 3), ['m/c', 'm/a']);
  putSnap('m/a', { earlier: [{ line: 1 } as any], noMore: true, activity: 'old' });
  await prefetch(['m/a', 'm/c'], k => (k === 'm/a' ? 'new' : null), async k => { if (k === 'm/c') throw new Error('offline'); return { entries: [{ line: 5 } as any] }; });
  assert.equal(getSnap('m/a')!.activity, 'new'); assert.equal(getSnap('m/a')!.latest[0].line, 5);
  assert.equal(getSnap('m/a')!.earlier.length, 1); assert.equal(getSnap('m/a')!.noMore, true);
  assert.equal(getSnap('m/c'), null);
  clearSnaps(); assert.equal(getSnap('m/a'), null);
});

test('cache keeps the last 20 sessions', () => {
  clearSnaps();
  for (let i = 0; i < 25; i++) putSnap(`m/${i}`, { activity: String(i) });
  assert.equal(getSnap('m/4'), null); assert.ok(getSnap('m/5')); assert.ok(getSnap('m/24'));
  clearSnaps();
});

test('0.26.23: a prefetched session is brought up to date with new entries only, and not more often than every 20 s', async () => {
  clearSnaps();
  const calls: string[] = [];
  const load = async (k: string, after?: number) => { calls.push(`${k}:${after ?? 'page'}`); return after ? { entries: [{ line: after + 2 } as any], totalLines: after + 2 } : { entries: [{ line: 5 } as any, { line: 6 } as any], totalLines: 6 }; };
  const T = Date.parse('2026-12-07T10:00:00Z');
  await prefetch(['m/a'], () => 'a1', load, T);
  assert.deepEqual(calls, ['m/a:page']);
  const list = [{ key: 'm/a', activity: 'a2', hot: true }];
  assert.deepEqual(prefetchPlan(list, 6, T + 5000), [], 'fetched a moment ago');
  assert.deepEqual(prefetchPlan(list, 6, T + 20_000), ['m/a']);
  await prefetch(['m/a'], () => 'a2', load, T + 20_000);
  assert.deepEqual(calls, ['m/a:page', 'm/a:6']);
  assert.deepEqual(getSnap('m/a')!.latest.map(e => e.line), [5, 6, 8]);
  assert.equal(getSnap('m/a')!.activity, 'a2');
  // an answer that cannot be trusted (a transcript that restarted) is replaced by the last page
  const restart = async (k: string, after?: number) => { calls.push(`${k}:${after ?? 'page'}`); return after ? { entries: [], totalLines: 2 } : { entries: [{ line: 1 } as any, { line: 2 } as any], totalLines: 2 }; };
  await prefetch(['m/a'], () => 'a3', restart, T + 60_000);
  assert.deepEqual(calls.slice(-2), ['m/a:8', 'm/a:page']);
  assert.deepEqual(getSnap('m/a')!.latest.map(e => e.line), [1, 2]);
  clearSnaps();
});
