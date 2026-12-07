// The sidebar footer (0.16.8): Settings (0.16.27, in place of Audit log), Phone, Usage, Routines, Armory and log out in one row at every sidebar width;
// a label is never cut ("Ar..."): smaller and wrapped in a narrow sidebar, icons only (tooltips) in the narrowest.
import { test, expect } from '@playwright/test';
import { shot, guardProtectedSessions } from '../helpers';

guardProtectedSessions();

for (const w of [296, 250, 220, 420]) {
  test(`sidebar footer at ${w}px: one row, no label cut`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(v => { try { localStorage.setItem('longhall-side-w', String(v)); } catch {} }, w);
    await page.goto('/#/');
    const foot = page.locator('.side-foot');
    await expect(foot).toBeVisible({ timeout: 30_000 });
    const r = await foot.evaluate(el => {
      const items = [...el.children] as HTMLElement[];
      const tops = items.map(i => Math.round(i.getBoundingClientRect().top));
      const labels = items.flatMap(i => [...i.querySelectorAll(':scope > span:not(.pill-n)')] as HTMLElement[])
        .filter(s => getComputedStyle(s).display !== 'none')
        .map(s => ({ t: s.textContent, cut: s.scrollWidth > s.clientWidth + 1, out: s.getBoundingClientRect().right > (s.parentElement as HTMLElement).getBoundingClientRect().right + 1 }));
      return { n: items.length, rows: new Set(tops).size, labels, titles: items.every(i => i.getAttribute('title') || i.getAttribute('aria-label')) };
    });
    expect(r.n).toBe(6);
    expect(r.rows, 'all in one row').toBe(1);
    expect(r.labels.filter(l => l.cut || l.out), 'labels cut').toEqual([]);
    expect(r.titles, 'every item has a tooltip').toBe(true);
    if (w === 296) expect(r.labels.map(l => l.t)).toEqual(['Settings', 'Phone', 'Usage', 'Routines', 'Armory']);
    await shot(page, `sidefoot-${w}`);
  });
}
