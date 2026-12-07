import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPORT_MS, installDeskActivity, shouldReport, realMove } from '../src/deskActivity.ts';

test('0.26.4 desk activity: reports input while visible, at most every REPORT_MS', async () => {
  assert.equal(shouldReport(REPORT_MS, 0, true), true);
  assert.equal(shouldReport(REPORT_MS - 1, 0, true), false);
  assert.equal(shouldReport(REPORT_MS * 5, 0, false), false, 'hidden page: no report');
  const listeners = new Map<string, () => void>();
  let visibilityState = 'visible';
  const doc = { get visibilityState() { return visibilityState; }, addEventListener: (e: string, f: () => void) => listeners.set(e, f), removeEventListener: (e: string) => listeners.delete(e) } as unknown as Document;
  let t = 100_000; const sent: number[] = [];
  const stop = installDeskActivity(async () => { sent.push(t); }, doc, () => t);
  assert.deepEqual(sent, [], '0.26.16: loading the panel is not input');
  listeners.get('keydown')!(); assert.deepEqual(sent, [100_000]);
  t += 3000; listeners.get('pointermove')!(); assert.equal(sent.length, 1, 'throttled');
  t += REPORT_MS; listeners.get('keydown')!(); assert.equal(sent.length, 2);
  visibilityState = 'hidden'; t += REPORT_MS; listeners.get('wheel')!(); assert.equal(sent.length, 2, 'not while hidden');
  stop(); assert.equal(listeners.size, 0);
});

test('0.26.16: a pointermove with the mouse standing still (WebKit, content scrolling under the cursor) is not input', () => {
  assert.equal(realMove({ screenX: 10, screenY: 20 }, null), true);
  assert.equal(realMove({ screenX: 10, screenY: 20 }, { x: 10, y: 20 }), false);
  assert.equal(realMove({ screenX: 11, screenY: 20 }, { x: 10, y: 20 }), true);
  const listeners = new Map<string, (e?: any) => void>();
  const doc = { visibilityState: 'visible', addEventListener: (e: string, f: any) => listeners.set(e, f), removeEventListener: (e: string) => listeners.delete(e) } as unknown as Document;
  let t = 100_000; const sent: number[] = [];
  installDeskActivity(async () => { sent.push(t); }, doc, () => t);
  const move = (x: number, y: number) => listeners.get('pointermove')!({ type: 'pointermove', screenX: x, screenY: y });
  move(300, 400); assert.equal(sent.length, 1, 'the first move counts');
  for (let i = 0; i < 6; i++) { t += REPORT_MS; move(300, 400); }
  assert.equal(sent.length, 1, 'a streaming transcript under a parked mouse never counts');
  t += REPORT_MS; move(305, 400); assert.equal(sent.length, 2, 'a real move counts');
});
