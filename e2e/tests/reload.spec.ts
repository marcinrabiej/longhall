// Hard reload (Ctrl+Shift+R) without an animated element at the first paint (0.16.6, 0.16.7): on a reload Chrome drew
// the first frame of an animation layer stretched into a tall wedge in the sidebar (reported 5 and 6.11.2026; the
// screen recording showed the amber connection dot's opacity pulse). Nothing animates while connecting or in the first
// moments after a page load.
// The live connection is held back for 2.5 s so the connecting state lasts; the frames of the reload are recorded
// (CDP screencast) into the screenshots dir for a look. Read-only: nothing is sent, nothing is changed.
import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { E2E } from '../env';
import { guardProtectedSessions } from '../helpers';

guardProtectedSessions();

/** Every animation frame for 4 s after the load: running CSS animations (any: 0.16.7 - the wedge was an opacity pulse) and whether the panel is still connecting. */
const PROBE = `(() => {
  const t0 = performance.now(); const out = []; window.__rot = out;
  const tick = () => {
    const t = Math.round(performance.now() - t0);
    const side = document.querySelector('.sidebar');
    const connecting = !!document.querySelector('[data-testid="connecting"]') || !!(side && /connecting to the server/.test(side.textContent || ''));
    for (const a of document.getAnimations()) {
      if (!a.animationName || a.playState !== 'running') continue;
      const el = a.effect && a.effect.target;
      const name = a.animationName;
      const cls = el ? (el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className) + (a.effect.pseudoElement || '') : '?';
      const inSide = !!(el && el.closest && el.closest('.sidebar'));
      out.push({ t, cls: String(cls) + ' @' + name, inSide, connecting });
    }
    // 0.16.8: the connection dot is not painted before the page has settled (its first paint was the wedge)
    const dot = document.querySelector('.conn-dot');
    if (dot && t < 600 && getComputedStyle(dot).visibility !== 'hidden' && getComputedStyle(dot).display !== 'none') out.push({ t, cls: 'conn-dot painted @first', inSide: true, connecting });
    if (t < 4000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

test('hard reload: no animation while connecting or right after the load; frames recorded', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.locator('.sidebar')).toBeVisible({ timeout: 30_000 });
  // the live connection waits 2.5 s: the sidebar shows its connecting state that long
  await page.routeWebSocket(/\/api\/ws/, ws => { setTimeout(() => { ws.connectToServer(); }, 2500); });
  await page.addInitScript(PROBE);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }); // like Ctrl+Shift+R
  const frames: { t: number; data: string }[] = [];
  const t0 = Date.now();
  cdp.on('Page.screencastFrame', f => { frames.push({ t: Date.now() - t0, data: f.data }); void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await page.reload();
  await expect(page.locator('.sidebar').getByText('connecting to the server').or(page.getByTestId('connecting'))).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(4200);
  await cdp.send('Page.stopScreencast');
  const dir = join(E2E.shotsDir, 'reload-frames');
  mkdirSync(dir, { recursive: true });
  frames.forEach((f, i) => writeFileSync(join(dir, `${String(i).padStart(3, '0')}-${f.t}ms.png`), Buffer.from(f.data, 'base64')));
  const rot: { t: number; cls: string; inSide: boolean; connecting: boolean }[] = await page.evaluate(() => (window as any).__rot || []);
  const bad = rot.filter(r => r.connecting || r.t < 600);
  const sample = [...new Map(bad.map(r => [r.cls, r])).values()];
  expect(sample, `animations while connecting or in the first 600 ms (frames in ${dir})`).toEqual([]);
  // the tree arrived after the delay
  await expect(page.locator('.sidebar [data-machine]').first()).toBeVisible({ timeout: 15_000 });
});

test('diagnostic mode: ?nofx=1 stops every animation and transition before the first paint, ?nofx=0 turns it off', async ({ page }) => {
  await page.goto('/?nofx=1#/');
  await expect(page.getByTestId('nofx-badge')).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => document.documentElement.className)).toContain('nofx1');
  // remembered: a plain reload keeps it
  await page.goto('/#/');
  await expect(page.getByTestId('nofx-badge')).toBeVisible();
  expect(await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length)).toBe(0);
  await page.goto('/?nofx=2#/');
  await expect(page.locator('.btn.new-btn')).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.btn.new-btn')!).boxShadow)).toBe('none');
  expect(await page.evaluate(() => document.documentElement.className)).toContain('nofx2');
  await page.goto('/?nofx=0#/');
  await expect(page.getByTestId('nofx-badge')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.classList.contains('nofx'))).toBe(false);
});
