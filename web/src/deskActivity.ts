// 0.26.4: the web panel tells the hub when the user is at the computer (mouse, keys, scroll, touch while the page is
// visible), at most every REPORT_MS. A phone with "Quiet while at the computer" holds its alerts while the last report
// is recent, so a decision answered at the desk does not also buzz the phone.
export const REPORT_MS = 10_000;
const EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

/** Whether an input at `now` should be reported, given the last report and the page visibility. */
export function shouldReport(now: number, last: number, visible: boolean): boolean {
  return visible && now - last >= REPORT_MS;
}

/**
 * 0.26.16 (owner, 6.12: no phone alerts at all): WebKit - Safari and the Mac app's panel - fires trusted pointermove
 * events with the mouse standing still whenever the page scrolls or changes under the cursor, so a streaming session
 * in an open panel counted as "at the computer" all the time and held every phone alert. A pointermove counts only
 * when the pointer really moved (its screen position changed).
 */
export function realMove(e: { screenX: number; screenY: number }, last: { x: number; y: number } | null): boolean {
  return !last || e.screenX !== last.x || e.screenY !== last.y;
}

/** Starts reporting; returns a stop function. `send` failures are ignored (the next input tries again). */
export function installDeskActivity(send: () => Promise<unknown>, doc: Document = document, now = () => Date.now()): () => void {
  let last = 0;
  let pos: { x: number; y: number } | null = null;
  const report = (e?: Event) => {
    if (e?.type === 'pointermove') {
      const p = e as PointerEvent;
      const moved = realMove(p, pos);
      pos = { x: p.screenX, y: p.screenY };
      if (!moved) return;
    }
    const t = now();
    if (!shouldReport(t, last, doc.visibilityState === 'visible')) return;
    last = t;
    send().catch(() => { last = 0; });
  };
  for (const e of EVENTS) doc.addEventListener(e, report, { passive: true, capture: true });
  doc.addEventListener('visibilitychange', report);
  return () => { for (const e of EVENTS) doc.removeEventListener(e, report, { capture: true }); doc.removeEventListener('visibilitychange', report); };
}
