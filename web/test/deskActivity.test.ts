import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPORT_MS, installDeskActivity, shouldReport } from '../src/deskActivity.ts';

test('0.26.4 desk activity: reports input while visible, at most every REPORT_MS', async () => {
  assert.equal(shouldReport(REPORT_MS, 0, true), true);
  assert.equal(shouldReport(REPORT_MS - 1, 0, true), false);
  assert.equal(shouldReport(REPORT_MS * 5, 0, false), false, 'hidden page: no report');
  const listeners = new Map<string, () => void>();
  let visibilityState = 'visible';
  const doc = { get visibilityState() { return visibilityState; }, addEventListener: (e: string, f: () => void) => listeners.set(e, f), removeEventListener: (e: string) => listeners.delete(e) } as unknown as Document;
  let t = 100_000; const sent: number[] = [];
  const stop = installDeskActivity(async () => { sent.push(t); }, doc, () => t);
  assert.deepEqual(sent, [100_000], 'reports at once');
  t += 3000; listeners.get('pointermove')!(); assert.equal(sent.length, 1, 'throttled');
  t += REPORT_MS; listeners.get('keydown')!(); assert.equal(sent.length, 2);
  visibilityState = 'hidden'; t += REPORT_MS; listeners.get('wheel')!(); assert.equal(sent.length, 2, 'not while hidden');
  stop(); assert.equal(listeners.size, 0);
});
