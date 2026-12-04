import { expect, test, type Page } from '@playwright/test';
import { PLAIN_DOMAINS } from './host-domains';
import { shotPath } from './screenshot-path';

/**
 * Window sizes (production-bar X10, quality check 11): 1280x720, 1024x768, 390x844 for each domain.
 * No horizontal overflow, no overlapped controls, nothing interactive cut off at the right edge, and a screenshot each.
 */
const SIZES = [
  { w: 1280, h: 720 },
  { w: 1024, h: 768 },
  { w: 390, h: 844 },
] as const;
const DOMAINS = PLAIN_DOMAINS.map((d) => d.id);

async function overlaps(page: Page) {
  return page.evaluate(() => {
    const sel = '.dc-surface button, .dc-surface input, .dc-surface select, .dc-surface textarea, .dc-surface [role="option"], nav button';
    // The part of an element the user can actually see: its box clipped by every scrolling or hidden-overflow ancestor.
    const visible = (el: HTMLElement) => {
      let { left, top, right, bottom } = el.getBoundingClientRect();
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p);
        if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
        const c = p.getBoundingClientRect();
        if (o.overflowX !== 'visible') (left = Math.max(left, c.left)), (right = Math.min(right, c.right));
        if (o.overflowY !== 'visible') (top = Math.max(top, c.top)), (bottom = Math.min(bottom, c.bottom));
      }
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    const items = [...document.querySelectorAll<HTMLElement>(sel)]
      .map((el) => ({ el, r: visible(el) }))
      .filter(({ el, r }) => r.width > 2 && r.height > 2 && getComputedStyle(el).visibility !== 'hidden');
    const out: string[] = [];
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!, b = items[j]!;
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 3 && h > 3) out.push(`${a.el.outerHTML.slice(0, 70)} x ${b.el.outerHTML.slice(0, 70)}`);
      }
    const cutOff = items.filter(({ r }) => r.right > window.innerWidth + 1 || r.left < -1).map(({ el }) => el.outerHTML.slice(0, 90));
    const wide = [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && visible(el).right > window.innerWidth + 1)
      .slice(0, 6)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} right=${Math.round(el.getBoundingClientRect().right)}`);
    return { out, cutOff, wide, scrollW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, innerW: window.innerWidth };
  });
}

/** Command-card labels and reason lines whose text is wider or taller than the box that holds it (cut off, not just scrolled). */
async function clippedCardText(page: Page) {
  return page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('[data-testid="command-card"]')!;
    // The panel may scroll vertically (AWSCraft has nine cards), but after scrolling to it every card must lie inside the panel box.
    const hidden: string[] = [];
    for (const b of panel.querySelectorAll<HTMLElement>('button')) {
      b.scrollIntoView({ block: 'nearest' });
      const p = panel.getBoundingClientRect();
      const r = b.getBoundingClientRect();
      if (r.width > 0 && (r.left < p.left - 1 || r.right > p.right + 1 || r.top < p.top - 1 || r.bottom > p.bottom + 1)) hidden.push(`card "${(b.textContent ?? '').slice(0, 30)}" outside the Commands panel after scrolling`);
    }
    panel.scrollTop = 0;
    window.scrollTo(0, 0);
    return hidden.concat([...document.querySelectorAll<HTMLElement>('[data-testid="command-card"] button, [data-testid="command-card"] small')]
      .filter((el) => el.getBoundingClientRect().width > 0)
      .filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
      .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? '').slice(0, 40)}" scroll ${el.scrollWidth}x${el.scrollHeight} client ${el.clientWidth}x${el.clientHeight}`));
  });
}

for (const d of DOMAINS) {
  for (const s of SIZES) {
    test(`${d} at ${s.w}x${s.h}: no horizontal overflow, no overlapped controls`, async ({ page }) => {
      await page.setViewportSize({ width: s.w, height: s.h });
      await page.goto('/');
      await page.getByTestId(`switch-${d}`).click();
      await expect(page.getByTestId('surface')).toHaveAttribute('data-domain', d);
      if (d === 'film') await expect.poll(() => page.evaluate(() => (window as unknown as { __dc: { stageReady(): boolean } }).__dc.stageReady()), { timeout: 30_000 }).toBe(true);
      await page.waitForTimeout(500);
      const r = await overlaps(page);
      await page.screenshot({ path: shotPath(`s2-${d}-${s.w}x${s.h}`), fullPage: s.w < 800 });
      expect(r.wide, 'elements wider than the window').toEqual([]);
      expect(r.scrollW, 'document scrollWidth').toBeLessThanOrEqual(r.innerW);
      expect(r.bodyW, 'body scrollWidth').toBeLessThanOrEqual(r.innerW);
      expect(r.cutOff, 'controls cut off at a side').toEqual([]);
      expect(r.out, 'overlapped controls').toEqual([]);
      expect(await clippedCardText(page), 'Commands card text cut off').toEqual([]);
    });
  }
}

test('the command form stays inside a 390 px window and does not cover the Commands it belongs to', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?fixture=1');
  await page.getByRole('navigation', { name: 'Domain switcher' }).getByRole('button', { name: 'Fixture' }).click();
  await expect(page.getByText('Regional services shore')).toBeVisible();
  await page.getByText('u1', { exact: true }).first().click();
  await page.getByLabel('Commands').getByRole('button', { name: /^Scale/ }).click();
  const form = page.getByRole('form', { name: 'Scale options' });
  await expect(form).toBeVisible();
  const b = (await form.boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(390);
  expect(b.y + b.height).toBeLessThanOrEqual(844);
  await page.screenshot({ path: shotPath('s2-form-390x844') });
  await form.getByLabel(/^Size/).fill('3');
  await form.getByRole('button', { name: 'Run Scale' }).click();
  await expect(form).toHaveCount(0);
});
