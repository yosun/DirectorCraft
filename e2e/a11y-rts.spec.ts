import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  FORBIDDEN_VISIBLE,
  clickAtWorld,
  dragBoxWorld,
  pointerClick,
  selectionOf,
  openDrawer,
  openRts,
  startLayout,
  startSkirmish,
  type RtsLabel,
} from './user-helpers';

/**
 * Accessibility of the RTS vertical (production-bar X9, quality check 12): axe with zero serious or critical violations on every screen
 * a player meets, for both rulesets in both themes. Each screen is also scanned for the words that must never reach a person (X4, spec-text
 * parity): no-op, no-target, ineligible, markup or `undefined` on any RTS screen. Screens: setup dialog, running HUD with a selection and
 * its command card, the four drawer panels, the help overlay, the key settings, the build palette, the game menu, saved games, the Art
 * Studio drawer, the game-over overlay. Screens are opened by clicking, as a person would.
 */
test.use({ actionTimeout: 15_000 });

const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];
const THEMES = [
  { id: 'skeleton-crew', label: 'Skeleton Crew' },
  { id: 'neutral', label: 'Neutral' },
] as const;

const DRAWERS = ['Orders', 'Queue', 'Units', 'Details'] as const;

/** Box-select every unit of the starting group with the mouse (the units are the non-building, non-resource things the player owns). */
async function boxSelectUnits(page: Page) {
  const units = (await startLayout(page)).filter((e) => e.kind === 'unit');
  const xs = units.map((u) => u.x);
  const ys = units.map((u) => u.y);
  await dragBoxWorld(page, [Math.min(...xs) - 0.7, Math.min(...ys) - 0.7], [Math.max(...xs) + 0.7, Math.max(...ys) + 0.7]);
  return units.length;
}

/** The selection grid shows words, each button is named with them first, and nothing in the band needs a scroll. */
async function expectGridReadable(page: Page, count: number) {
  const grid = page.getByRole('group', { name: `Selected: ${count}`, exact: true });
  await expect(grid.getByRole('button')).toHaveCount(Math.min(count, 24));
  const cells = await grid.getByRole('button').evaluateAll((bs) =>
    bs.map((b) => {
      const r = b.getBoundingClientRect();
      return { shown: (b as HTMLElement).innerText.replace(/\s+/g, ' ').trim(), name: b.getAttribute('aria-label') ?? '', w: r.width, h: r.height };
    }),
  );
  const bad = cells.filter((c) => !c.shown || !c.name.startsWith(c.shown) || c.w < 24 || c.h < 24).map((c) => JSON.stringify(c));
  expect(bad, 'every selection button shows a word and is named with it first, at least 24x24').toEqual([]);
  const band = await page.getByRole('group', { name: 'Selection', exact: true }).evaluate((el) => el.scrollHeight - el.clientHeight);
  expect(band, 'the bottom band does not scroll').toBeLessThanOrEqual(1);
}

const runAxe = (page: Page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();

async function audit(page: Page, screen: string, problems: string[]) {
  const res = await runAxe(page);
  for (const v of res.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical'))
    problems.push(`${screen}: axe ${v.id} (${v.impact}): ${v.help}: ${v.nodes.slice(0, 2).map((n) => `${String(n.target)} ${n.html.slice(0, 100)}`).join(' | ')}`);
  const words = FORBIDDEN_VISIBLE.exec(await page.locator('body').innerText());
  if (words) problems.push(`${screen}: the screen shows "${words[0]}"`);
}

for (const label of RULESETS) {
  for (const t of THEMES) {
    // The help overlay is its own check: its key list scrolls, so it must have a keyboard stop (G-RTS-175, fixed in D4).
    test(`axe: ${label} / ${t.id}: help overlay (G-RTS-175: the scrolling key list has a keyboard stop)`, async ({ page }) => {
      const problems: string[] = [];
      await openRts(page, label, { width: 1280, height: 720 });
      await pointerClick(page, page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }));
      await startSkirmish(page);
      await pointerClick(page, page.getByRole('button', { name: 'Help', exact: true }));
      await expect(page.getByRole('dialog', { name: 'How to direct' })).toBeVisible();
      await audit(page, 'help overlay', problems);
      expect(problems).toEqual([]);
    });

    // F-03: the normal play state is a group of several units. axe saw label-content-name-mismatch on every selection button.
    test(`axe: ${label} / ${t.id}: a box selection of several units: HUD, each drawer, help, zero serious or critical`, async ({ page }) => {
      test.setTimeout(120_000);
      const problems: string[] = [];
      await openRts(page, label, { width: 1280, height: 720 });
      await pointerClick(page, page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }));
      await startSkirmish(page);
      const n = await boxSelectUnits(page);
      expect(n).toBeGreaterThan(1);
      await expect.poll(async () => (await selectionOf(page)).length).toBe(n);
      await expectGridReadable(page, n);
      await audit(page, `HUD with ${n} units selected`, problems);
      for (const d of DRAWERS) {
        await openDrawer(page, d);
        await audit(page, `drawer ${d} with ${n} units selected`, problems);
        await pointerClick(page, page.getByRole('group', { name: 'Panels' }).getByRole('button', { name: d, exact: true }));
      }
      await pointerClick(page, page.getByRole('button', { name: 'Help', exact: true }));
      await expect(page.getByRole('dialog', { name: 'How to direct' })).toBeVisible();
      await audit(page, `help with ${n} units selected`, problems);
      expect(problems).toEqual([]);
    });

    // 24 units fill the grid. The setup dialog offers at most 4 starting workers, so this dev-server-only test widens the setup limits in the
    // served source (a test seam like H3's); the production bundle has no such source files, so it is skipped under PROD=1 (jsdom: hud.test.tsx, axeRts.test.tsx).
    test(`axe: ${label} / ${t.id}: 24 selected units: the grid is readable, fits the band, zero serious or critical`, async ({ page }) => {
      test.skip(process.env.PROD === '1', 'needs the dev server (module source rewrite)');
      test.setTimeout(120_000);
      const problems: string[] = [];
      const widen = async (glob: string, from: RegExp, to: string) =>
        page.route(glob, async (r) => {
          const x = await r.fetch();
          await r.fulfill({ response: x, body: (await x.text()).replace(from, to) });
        });
      await widen('**/domain-rts/src/register-panels.tsx*', /aiCount: ais(\s*)\}/, 'aiCount: ais, startingWorkers: 24 }');
      await widen('**/domain-rts/src/skirmish.ts*', /\.max\(12\)/, '.max(40)');
      await widen('**/domain-rts/src/sim/state.ts*', /(startingWorkers: z\.int\(\)\.min\(0\)\.)max\(12\)/, '$1max(40)');
      await openRts(page, label, { width: 1280, height: 720 });
      await pointerClick(page, page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }));
      await startSkirmish(page);
      const n = await boxSelectUnits(page);
      expect(n, 'the seam gave 24 starting units').toBe(24);
      await expect.poll(async () => (await selectionOf(page)).length).toBe(24);
      await expectGridReadable(page, 24);
      await audit(page, 'HUD with 24 units selected', problems);
      await pointerClick(page, page.getByRole('button', { name: 'Help', exact: true }));
      await expect(page.getByRole('dialog', { name: 'How to direct' })).toBeVisible();
      await audit(page, 'help with 24 units selected', problems);
      expect(problems).toEqual([]);
    });

    test(`axe and plain words: ${label} / ${t.id}: every screen, zero serious or critical`, async ({ page }) => {
      test.setTimeout(180_000);
      const problems: string[] = [];
      await openRts(page, label, { width: 1280, height: 720 });
      await pointerClick(page, page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }));
      await expect(page.locator('main.host')).toHaveAttribute('data-theme-id', t.id);
      await audit(page, 'setup dialog', problems);
      await startSkirmish(page);
      const layout = await startLayout(page);
      await audit(page, 'running HUD', problems);
      // a selection: the hall and its command card
      const hall = layout.find((e) => e.kind === 'building')!;
      await clickAtWorld(page, [hall.x, hall.y - 0.6]);
      await expect(page.getByRole('group', { name: 'Command card' })).toBeVisible();
      await audit(page, 'HUD with the town hall selected', problems);
      for (const d of ['Orders', 'Queue', 'Units', 'Details'] as const) await openDrawer(page, d);
      await audit(page, 'all four drawer panels open', problems);
      for (const d of ['Orders', 'Queue', 'Units', 'Details'] as const) await pointerClick(page, page.getByRole('group', { name: 'Panels' }).getByRole('button', { name: d, exact: true }));
      // overlays opened with their buttons
      const overlay = async (open: () => Promise<unknown>, dialog: string | RegExp, screen: string, close: () => Promise<unknown>) => {
        await open();
        await expect(page.getByRole('dialog', { name: dialog }).first()).toBeVisible();
        await audit(page, screen, problems);
        await close();
      };
      await overlay(() => pointerClick(page, page.getByRole('button', { name: 'Keys', exact: true })), 'Key settings', 'key settings', () => page.keyboard.press('Escape'));
      await overlay(() => pointerClick(page, page.getByRole('button', { name: 'Build', exact: true })), 'Build palette', 'build palette', () => page.keyboard.press('Escape'));
      await clickAtWorld(page, [8, 10]);
      await overlay(() => page.keyboard.press('Escape'), 'Game menu', 'game menu', () => pointerClick(page, page.getByRole('dialog', { name: 'Game menu' }).getByRole('button', { name: 'Back to the game' })));
      await overlay(() => pointerClick(page, page.getByRole('button', { name: 'Saved games', exact: true })), `${label}: saved games`, 'saved games drawer', () => pointerClick(page, page.getByRole('dialog', { name: `${label}: saved games` }).getByRole('button', { name: 'Close' })));
      await overlay(() => pointerClick(page, page.getByRole('button', { name: 'Art Studio', exact: true })), 'Art Studio', 'Art Studio drawer', () => pointerClick(page, page.getByRole('dialog', { name: 'Art Studio' }).getByRole('button', { name: 'Close' })));
      // the game-over overlay: resign through the menu
      await clickAtWorld(page, [8, 10]);
      await page.keyboard.press('Escape');
      const menu = page.getByRole('dialog', { name: 'Game menu' });
      await pointerClick(page, menu.getByRole('button', { name: 'Resign', exact: true }));
      await pointerClick(page, menu.getByRole('button', { name: 'Yes, resign' }));
      await expect(page.getByRole('dialog', { name: 'Defeat' })).toBeVisible();
      await audit(page, 'game-over overlay', problems);
      expect(problems, 'serious or critical axe violations and forbidden words').toEqual([]);
    });
  }
}
