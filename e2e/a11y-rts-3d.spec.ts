import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  FORBIDDEN_VISIBLE,
  clickAtWorld3d,
  dragBoxWorld3d,
  openDrawer,
  openRts,
  pointerClick,
  rtsRenderer,
  rtsStorage,
  selectionOf,
  startLayout,
  startSkirmish,
  worldPx3d,
  clickAt,
  type RtsLabel,
} from './user-helpers';

/**
 * Accessibility of the RTS vertical in the default 3D view (production-bar X9): axe with zero serious or critical violations on the screens a
 * player meets while the WebGL map is on screen, both rulesets, both themes. The 2D view has its own run (a11y-rts.spec.ts, which the suite
 * pins to 2D); this one clears the pin, so the page is the one a new user sees: `data-renderer="rts-webgl"`, its map-control group, its art
 * label and placement status, the canvas with its aria-label. Aimed with the renderer's read-only projection hook (`worldPx3d`).
 * The screens that do not depend on the map renderer (key settings, saved games, Art Studio, help) are in a11y-rts.spec.ts; here they are scanned
 * again only because the 3D map sits behind them.
 */
test.use({ storageState: rtsStorage({ view: null }), actionTimeout: 20_000 });

const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];
const THEMES = [
  { id: 'skeleton-crew', label: 'Skeleton Crew' },
  { id: 'neutral', label: 'Neutral' },
] as const;

const runAxe = (page: Page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();

async function audit(page: Page, screen: string, problems: string[]) {
  expect(await rtsRenderer(page), `${screen}: the 3D map is what is on screen`).toBe('rts-webgl');
  const res = await runAxe(page);
  for (const v of res.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    problems.push(`${screen}: axe ${v.id} (${v.impact}): ${v.help}: ${v.nodes.slice(0, 2).map((n) => `${String(n.target)} ${n.html.slice(0, 100)}`).join(' | ')}`);
  const words = FORBIDDEN_VISIBLE.exec(await page.locator('body').innerText());
  if (words) problems.push(`${screen}: the screen shows "${words[0]}"`);
}

for (const label of RULESETS) {
  for (const t of THEMES) {
    test(`axe 3D: ${label} / ${t.id}: setup, HUD, a box selection, the town hall, drawers, build palette, game menu, game over`, async ({ page }) => {
      test.setTimeout(300_000);
      const problems: string[] = [];
      await openRts(page, label, { width: 1280, height: 720 });
      await pointerClick(page, page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }));
      await expect(page.locator('main.host')).toHaveAttribute('data-theme-id', t.id);
      await audit(page, 'setup dialog over the 3D map', problems);
      await startSkirmish(page);
      const layout = await startLayout(page);
      await audit(page, 'running HUD', problems);

      // a box selection of the starting units, by drag
      const units = layout.filter((e) => e.kind === 'unit');
      const xs = units.map((u) => u.x);
      const ys = units.map((u) => u.y);
      const a = await worldPx3d(page, [Math.min(...xs) - 1, Math.min(...ys) - 2.6]);
      const b = await worldPx3d(page, [Math.max(...xs) + 1, Math.max(...ys) + 1]);
      await page.mouse.move(Math.min(a.x, b.x), Math.min(a.y, b.y));
      await page.mouse.down();
      await page.mouse.move(Math.max(a.x, b.x), Math.max(a.y, b.y), { steps: 6 });
      await page.mouse.up();
      await expect.poll(async () => (await selectionOf(page)).length).toBeGreaterThan(1);
      await audit(page, `HUD with ${(await selectionOf(page)).length} units selected`, problems);

      // the town hall and its command card
      const hall = layout.find((e) => e.kind === 'building')!;
      await clickAtWorld3d(page, [hall.x, hall.y - 0.6]);
      await expect(page.getByRole('group', { name: 'Command card' })).toBeVisible();
      await audit(page, 'HUD with the town hall selected', problems);
      for (const d of ['Orders', 'Queue', 'Units', 'Details'] as const) await openDrawer(page, d);
      await audit(page, 'all four drawer panels open', problems);
      for (const d of ['Orders', 'Queue', 'Units', 'Details'] as const) await pointerClick(page, page.getByRole('group', { name: 'Panels' }).getByRole('button', { name: d, exact: true }));

      // the build palette
      await pointerClick(page, page.getByRole('button', { name: 'Build', exact: true }));
      await expect(page.getByRole('dialog', { name: 'Build palette' }).first()).toBeVisible();
      await audit(page, 'build palette', problems);
      await page.keyboard.press('Escape');

      // the map view controls: the 3D map's own group of buttons is reachable and named
      const controls = page.getByRole('group', { name: 'Map view' });
      await expect(controls.getByRole('button')).not.toHaveCount(0);
      await pointerClick(page, controls.getByRole('button', { name: 'Zoom in', exact: true }));
      await audit(page, 'after zooming in with the map controls', problems);

      // the game menu and the game-over overlay
      await clickAt(page, await worldPx3d(page, [hall.x - 6, hall.y + 6]));
      await page.keyboard.press('Escape');
      const menu = page.getByRole('dialog', { name: 'Game menu' });
      await expect(menu).toBeVisible();
      await audit(page, 'game menu', problems);
      await pointerClick(page, menu.getByRole('button', { name: 'Resign', exact: true }));
      await pointerClick(page, menu.getByRole('button', { name: 'Yes, resign' }));
      await expect(page.getByRole('dialog', { name: 'Defeat' })).toBeVisible();
      await audit(page, 'game-over overlay', problems);
      expect(problems, 'serious or critical axe violations and forbidden words').toEqual([]);
    });
  }
}

// the same Tab walk a keyboard user takes: the 3D map's canvas is not a trap and the map controls are focusable
test('keyboard in 3D: the map controls and the map are reachable with Tab', async ({ page }) => {
  test.setTimeout(180_000);
  await openRts(page, 'RealmCraft', { width: 1280, height: 720 });
  await startSkirmish(page);
  expect(await rtsRenderer(page)).toBe('rts-webgl');
  const seen = new Set<string>();
  for (let i = 0; i < 80 && !(seen.has('Zoom in') && seen.has('map')); i++) {
    await page.keyboard.press('Tab');
    const name = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return '';
      if (el.matches('[role="group"][aria-label*="map. Arrow keys"]')) return 'map';
      return el.getAttribute('aria-label') ?? '';
    });
    if (name) seen.add(name);
  }
  expect([...seen], 'Tab reaches the zoom button and the map').toEqual(expect.arrayContaining(['Zoom in', 'map']));
});
