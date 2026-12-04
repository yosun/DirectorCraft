import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { clickAtWorld, openDrawer, openRts, pointerClick, startLayout, startSkirmish, type RtsLabel } from './user-helpers';

/**
 * Window sizes for the RTS vertical (production-bar X10, quality check 11): 1280x720, 1024x768 and 390x844, both rulesets, both themes.
 * For each: the setup dialog fits the window; the running game has no horizontal overflow, no control overlapped by another, nothing
 * interactive cut off at a side; with the four drawer panels open (1280 and 1024) the same holds. A screenshot of each state goes to
 * `.crew/screenshots/rts-r7-<ruleset>-<theme>-<w>x<h>[-setup|-drawer].png`. At 390 px the surface is stacked (every panel shown, no
 * drawer toggles), so there the full page is shot.
 */
const SIZES = [
  { w: 1280, h: 720 },
  { w: 1024, h: 768 },
  { w: 390, h: 844 },
] as const;
const RULESETS: { label: RtsLabel; id: string }[] = [
  { label: 'RealmCraft', id: 'rts-fantasy' },
  { label: 'OutpostCraft', id: 'rts-scifi' },
];
const THEMES = [
  { id: 'skeleton', label: 'Skeleton Crew' },
  { id: 'neutral', label: 'Neutral' },
] as const;

test.use({ actionTimeout: 15_000 });
const shot = (name: string) => fileURLToPath(new URL(`../.crew/screenshots/rts-r7-${name}.png`, import.meta.url));

/** Same rules as viewport.spec.ts: boxes are clipped by scrolling ancestors; two controls may not share more than 3 px both ways. */
async function layoutReport(page: Page) {
  return page.evaluate(() => {
    const sel = '.dc-surface button, .dc-surface input, .dc-surface select, .dc-surface textarea, .dc-surface [role="option"], .dc-surface [role="radio"], nav button';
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
        if (w > 3 && h > 3) out.push(`${(a.el.getAttribute('aria-label') ?? a.el.textContent ?? '').trim().slice(0, 30)} x ${(b.el.getAttribute('aria-label') ?? b.el.textContent ?? '').trim().slice(0, 30)}`);
      }
    const cutOff = items.filter(({ r }) => r.right > window.innerWidth + 1 || r.left < -1).map(({ el }) => el.outerHTML.slice(0, 90));
    const wide = [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1 && visible(el).right > window.innerWidth + 1)
      .slice(0, 6)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className} right=${Math.round(el.getBoundingClientRect().right)}`);
    return { out, cutOff, wide, scrollW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, innerW: window.innerWidth };
  });
}
async function expectFits(page: Page) {
  const r = await layoutReport(page);
  expect(r.wide, 'elements wider than the window').toEqual([]);
  expect(r.scrollW, 'document scrollWidth').toBeLessThanOrEqual(r.innerW);
  expect(r.bodyW, 'body scrollWidth').toBeLessThanOrEqual(r.innerW);
  expect(r.cutOff, 'controls cut off at a side').toEqual([]);
  expect(r.out, 'overlapped controls').toEqual([]);
}

for (const rs of RULESETS) {
  for (const t of THEMES) {
    for (const s of SIZES) {
      test(`${rs.label} / ${t.id} at ${s.w}x${s.h}: the setup dialog fits; the game has no horizontal overflow and no overlapped controls`, async ({ page }) => {
        test.setTimeout(120_000);
        await openRts(page, rs.label, { width: s.w, height: s.h });
        await pointerClick(page, page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }));
        // the setup dialog: inside the window, nothing past the right edge
        const dlg = page.getByRole('dialog', { name: 'New skirmish' });
        const b = (await dlg.boundingBox())!;
        expect(b.x, 'dialog left edge').toBeGreaterThanOrEqual(0);
        expect(b.x + b.width, 'dialog right edge').toBeLessThanOrEqual(s.w);
        expect(b.y, 'dialog top edge').toBeGreaterThanOrEqual(0);
        expect(b.y + b.height, 'dialog bottom edge').toBeLessThanOrEqual(s.h + 1);
        await expect(dlg.getByRole('button', { name: 'Start skirmish' })).toBeInViewport();
        await page.screenshot({ path: shot(`${rs.id}-${t.id}-${s.w}x${s.h}-setup`), fullPage: s.w < 800 });
        expect((await layoutReport(page)).scrollW).toBeLessThanOrEqual(s.w);
        // the running game
        await startSkirmish(page);
        await startLayout(page);
        await expect(page.getByRole('group', { name: 'Game speed and pause' })).toBeVisible();
        await page.screenshot({ path: shot(`${rs.id}-${t.id}-${s.w}x${s.h}`), fullPage: s.w < 800 });
        await expectFits(page);
        // the minimap sits in the bottom band of the wide layout (the stacked 390 px layout has none: G-RTS-176, checked below)
        if (s.w >= 1000) await expect(page.getByRole('application', { name: /^Minimap of the whole map/ })).toBeVisible();
        // with the drawer panels open (wide windows have the toggles; the narrow, stacked layout shows every panel already)
        if (s.w >= 1000) {
          for (const d of ['Orders', 'Queue', 'Units', 'Details'] as const) await openDrawer(page, d);
          await clickAtWorld(page, [12, 11.4]); // the town hall: its card and details fill the panels
          await page.screenshot({ path: shot(`${rs.id}-${t.id}-${s.w}x${s.h}-drawer`) });
          await expectFits(page);
        }
        await pointerClick(page, page.getByRole('button', { name: 'Help', exact: true }));
        const help = page.getByRole('dialog', { name: 'How to direct' });
        await expect(help).toBeVisible();
        const hb = (await help.boundingBox())!;
        expect(hb.x).toBeGreaterThanOrEqual(0);
        expect(hb.x + hb.width).toBeLessThanOrEqual(s.w);
        expect(hb.y + hb.height).toBeLessThanOrEqual(s.h + 1);
      });
    }
  }
}

for (const rs of RULESETS) {
  test(`${rs.label} at 390x844: the minimap is still there (G-RTS-176: the stacked layout has a minimap)`, async ({ page }) => {
    await openRts(page, rs.label, { width: 390, height: 844 });
    await startSkirmish(page);
    await expect(page.getByRole('application', { name: /^Minimap of the whole map/ })).toBeVisible();
  });
}
