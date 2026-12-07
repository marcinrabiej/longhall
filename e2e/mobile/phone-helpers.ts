// Shared checks of the phone UI specs (phone.spec.ts, native.spec.ts).
import { expect, type Page } from '@playwright/test';
export const shots = process.env.LONGHALL_MOBILE_SHOTS || 'screenshots/phone';
/** No horizontal page scroll and nothing wider than the viewport outside its own scroll box. */
export async function fits(page: Page) {
  const r = await page.evaluate(() => {
    const w = innerWidth;
    const wide = [...document.querySelectorAll<HTMLElement>('.m-app *')].filter(el => {
      const b = el.getBoundingClientRect();
      if (!b.width || b.right <= w + 1) return false;
      // inside a block that scrolls or clips by design (code, filter pills, an ellipsis line) is fine; the page-level
      // containers do not count (they would hide a real overflow)
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        const own = o === 'auto' || o === 'scroll' || ((o === 'hidden' || o === 'clip') && !p.matches('.m-app, .m-main, .m-main-session, .m-session'));
        if (own && p.getBoundingClientRect().right <= w + 1) return false;
      }
      return true;
    }).map(el => `${el.tagName.toLowerCase()}.${el.className}`).slice(0, 5);
    return { doc: document.documentElement.scrollWidth <= w, main: [...document.querySelectorAll('.m-main, .m-scroll')].every(m => m.scrollWidth <= m.clientWidth + 1), wide };
  });
  expect(r.wide).toEqual([]);
  expect(r.doc).toBe(true);
  expect(r.main).toBe(true);
}
export const shot = (page: Page, vp: { width: number }, name: string) => page.screenshot({ path: `${shots}/${vp.width}-${name}.png` });
export const tabs = (page: Page) => page.getByRole('navigation', { name: 'Phone navigation' });
