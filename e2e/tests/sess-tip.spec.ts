// Session tree (0.18.4): a row whose name is cut (ellipsis) unfolds the full name in place after the mouse rests on it
// for a moment; a row whose name fits shows no tip at all. The tip holds the name only (no state).
import { test, expect, type Page } from '@playwright/test';
import { guardProtectedSessions } from '../helpers';

guardProtectedSessions();

/** Index of the first row whose name is cut on screen or shortened, and of the first row whose name fits (-1 = none). */
async function findRows(page: Page): Promise<{ cut: number; fits: number }> {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('a.sess')];
    const isCut = (r: HTMLElement) => { const n = r.querySelector<HTMLElement>('.name'); return !!n && (r.dataset.tipCut === '1' || n.scrollWidth > n.clientWidth + 1); };
    return { cut: rows.findIndex(isCut), fits: rows.findIndex(r => !isCut(r)) };
  });
}

test('tree: a cut session name unfolds in place after a long hover, a fitting name shows no tip', async ({ page }) => {
  await page.goto('/#/');
  await expect(page.locator('a.sess').first()).toBeVisible({ timeout: 30_000 });
  // a narrow sidebar makes sure at least one name is cut (the width is remembered in the browser)
  await page.evaluate(() => { localStorage.setItem('longhall-side-w', '220'); });
  await page.reload();
  await expect(page.locator('a.sess').first()).toBeVisible({ timeout: 30_000 });
  const { cut, fits } = await findRows(page);
  const tip = page.getByTestId('sess-tip');

  if (cut >= 0) {
    const row = page.locator('a.sess').nth(cut);
    const label = (await row.getAttribute('aria-label'))!;
    await row.hover();
    // not yet: the tip waits for the mouse to rest on the row
    await page.waitForTimeout(200);
    await expect(tip).toHaveCount(0);
    await expect(tip).toBeVisible({ timeout: 5_000 });
    // the tip is the full name alone; the aria-label is "<name> - <state>" (the name itself may contain " - ")
    const text = (await tip.textContent())!;
    expect(text.length).toBeGreaterThan(0);
    expect(label.startsWith(`${text} - `)).toBe(true);
    // laid over the row, starting where the name starts and reaching right past the row
    const [rb, nb, tb] = await Promise.all([row.boundingBox(), row.locator('.name').boundingBox(), tip.boundingBox()]);
    expect(Math.abs(tb!.y - rb!.y)).toBeLessThan(2);
    expect(Math.abs(tb!.x + 8 - nb!.x)).toBeLessThan(2);
    expect(tb!.x + tb!.width).toBeGreaterThan(nb!.x + nb!.width);
    await page.mouse.move(900, 700);
    await expect(tip).toHaveCount(0);
  } else {
    test.info().annotations.push({ type: 'note', description: 'no row with a cut name on this hub - unfold not exercised' });
  }

  if (fits >= 0) {
    await page.locator('a.sess').nth(fits).hover();
    await page.waitForTimeout(1_000);
    await expect(tip).toHaveCount(0);
  }
  await page.evaluate(() => { localStorage.removeItem('longhall-side-w'); });
});
