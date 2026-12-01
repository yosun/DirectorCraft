import { expect, test, type Page } from '@playwright/test';
import { openRts, pointerClick, startSkirmish, type RtsLabel } from './user-helpers';

/**
 * F-01 (final review): the game-over card was clipped to a 43 px strip, so only its two buttons showed while the heading, the sentence,
 * the game length and the results table were cut off. Screen-reader text stayed intact, so `toBeVisible` and axe passed.
 * This spec proves the words are on screen by geometry and pixels: each part is inside the window, inside every scrolling ancestor,
 * and `elementFromPoint` at its centre lands on the part itself (not on something covering it). Everything read from the page only reads.
 */
test.use({ actionTimeout: 15_000 });

const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];
const THEMES = ['Skeleton Crew', 'Neutral'] as const;
const SIZES = [
  { w: 1280, h: 720 },
  { w: 1024, h: 768 },
  { w: 390, h: 844 },
] as const;

interface Seen { part: string; box: { x: number; y: number; w: number; h: number } | null; inWindow: boolean; clippedBy: string | null; onTop: boolean }

/** For each part of the result card: its box, whether any ancestor that clips cuts it, and whether the point at its centre hits it. */
async function readCard(page: Page): Promise<Seen[]> {
  return page.evaluate(() => {
    const dlg = document.querySelector('[data-testid="rts-gameover"] [role="dialog"]') as HTMLElement | null;
    const parts: [string, Element | null | undefined][] = [
      ['heading', dlg?.querySelector('h2')],
      ['sentence', dlg?.querySelector('[data-testid="rts-gameover-reason"]')],
      ['length', [...(dlg?.querySelectorAll('p') ?? [])].find((p) => /^Game length/.test(p.textContent ?? ''))],
      ['table', dlg?.querySelector('table')],
      ['play again', dlg?.querySelector('[data-testid="rts-play-again"]')],
    ];
    return parts.map(([part, el]): Seen => {
      if (!el) return { part, box: null, inWindow: false, clippedBy: 'missing', onTop: false };
      const r = el.getBoundingClientRect();
      const inWindow = r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
      let clippedBy: string | null = null;
      let escaped = false; // below a position:fixed ancestor, outer overflow no longer clips (unless an outer box makes a containing block)
      for (let a = el.parentElement; a && !clippedBy; a = a.parentElement) {
        const cs = getComputedStyle(a);
        const makesBlock = cs.transform !== 'none' || cs.filter !== 'none' || (cs.contain !== 'none' && cs.contain !== '') || cs.willChange.includes('transform');
        if (escaped && !makesBlock) continue;
        if (cs.position === 'fixed') escaped = true;
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const b = a.getBoundingClientRect();
        // a scrolling ancestor is fine only when the part lies inside its visible box
        if (r.top < b.top - 0.5 || r.bottom > b.bottom + 0.5 || r.left < b.left - 0.5 || r.right > b.right + 0.5) clippedBy = `${a.tagName.toLowerCase()}.${a.className}`;
      }
      const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1));
      const onTop = !!hit && (el === hit || el.contains(hit));
      return { part, box: { x: r.x, y: r.y, w: r.width, h: r.height }, inWindow, clippedBy, onTop };
    });
  });
}

for (const label of RULESETS) {
  for (const theme of THEMES) {
    for (const s of SIZES) {
      test(`${label} / ${theme} at ${s.w}x${s.h}: the result card shows its heading, sentence, game length and table on screen (F-01)`, async ({ page }) => {
        await openRts(page, label, { width: s.w, height: s.h });
        await pointerClick(page, page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: theme, exact: true }));
        await startSkirmish(page);
        await page.keyboard.press('Escape');
        const menu = page.getByRole('dialog', { name: 'Game menu' });
        await pointerClick(page, menu.getByRole('button', { name: 'Resign', exact: true }));
        await pointerClick(page, menu.getByRole('button', { name: 'Yes, resign' }));
        const card = page.getByRole('dialog', { name: 'Defeat' });
        await expect(card).toBeVisible();
        await page.waitForTimeout(300); // settle: fonts, the overlay's own layout
        const seen = await readCard(page);
        for (const p of seen) {
          expect(p.box, `${p.part}: has a box`).not.toBeNull();
          expect(p.inWindow, `${p.part} lies inside the ${s.w}x${s.h} window: ${JSON.stringify(p.box)}`).toBe(true);
          expect(p.clippedBy, `${p.part} is not cut by a scrolling ancestor`).toBeNull();
          expect(p.onTop, `${p.part}: the point at its centre hits it, nothing covers it`).toBe(true);
        }
        // the words themselves
        await expect(card.getByRole('heading', { name: 'Defeat' })).toBeInViewport({ ratio: 1 });
        await expect(card.getByRole('table')).toBeInViewport({ ratio: 1 });
      });
    }
  }
}
