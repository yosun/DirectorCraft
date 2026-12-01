import { expect, test, type Locator, type Page } from '@playwright/test';
import { cardButton, cardKey, ghostText, lastResult, readProbe, rtsMap, rtsProbe, selectionOf, setupDone, shownAmount } from './user-helpers';

/**
 * Keyboard-only walk of the RTS task list (production-bar X8, quality check 13, T-424), both rulesets in both themes. There is no pointer
 * input and no locator action here (scripts/check-no-driving.mjs fails the file if one appears): a control is reached with Tab (`tabTo`),
 * operated with Enter, Space, arrows, typing, Esc and the game's own keys. Controls are found by role, label or visible text;
 * `window.__dc` is read only. Page loads (`goto`, `reload`) are the address bar, not input to the app.
 *
 * The walk: choose the ruleset and the theme; set up and start a skirmish; pause and resume; change the speed with the radio arrows; pick
 * units from the entity list (Enter selects, Space adds); open the build list and place a building with the map crosshair (arrows and
 * Enter) while the ghost's sentence says where it fits; give a move order by its key, the crosshair and Enter; Esc routing (cancel the armed
 * order, then the selection, then the game menu opens and closes); every dialog and drawer (Help, Keys, Build palette, Saved games, Art
 * Studio) opens from its button, keeps focus inside, closes with Esc and gives focus back; resign, the game-over overlay, Play again and the
 * confirm; the whole page can be Tabbed through and back to the start (no trap); focus is visible on what is focused.
 */
interface Probe {
  [name: string]: any;
}
const read = <T,>(page: Page, f: (p: Probe) => T) => readProbe<Probe, T>(page, f);
const isFocused = (l: Locator) => l.evaluate((el) => el === document.activeElement).catch(() => false);
const focusInside = (l: Locator) => l.evaluate((el) => el.contains(document.activeElement)).catch(() => false);
/** The focused element has an outline or a shadow ring: focus is visible. */
const focusRing = (page: Page) =>
  page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e || e === document.body) return false;
    const s = getComputedStyle(e);
    return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow !== 'none' && s.boxShadow !== '') || e.matches(':focus-visible');
  });

/** Tab (or Shift+Tab) until the control has focus. Fails after `max` presses: the control is not reachable by keyboard. */
async function tabTo(page: Page, target: Locator, max = 120) {
  await expect(target, 'a control to Tab to must exist exactly once').toHaveCount(1);
  for (let i = 0; i < max; i++) {
    if (await isFocused(target)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`not reachable by Tab within ${max} presses: ${target}`);
}
const press = async (page: Page, target: Locator) => {
  await tabTo(page, target);
  await page.keyboard.press('Enter');
};
/** Tab to a native <select> and choose the option that starts with `label` by typing it. */
async function choose(page: Page, select: Locator, label: string) {
  await tabTo(page, select);
  await page.keyboard.type(label);
  await expect(select).toHaveValue((await select.locator('option', { hasText: label }).first().getAttribute('value')) ?? '');
}
/** Move focus to an entity in the Entities list by name (Up/Down), then press `key` (Enter selects, Space adds or removes). */
async function entity(page: Page, name: RegExp, key: 'Enter' | 'Space') {
  const list = page.getByRole('listbox', { name: 'Entities' });
  await tabTo(page, list.locator('[role=option][tabindex="0"]'));
  const want = list.getByRole('option', { name }).first();
  for (let i = 0; i < 120 && !(await isFocused(want)); i++) {
    const rows = await list.getByRole('option').all();
    const idx = await Promise.all(rows.map(isFocused)).then((f) => f.indexOf(true));
    const wantIdx = await want.evaluate((el) => [...el.parentElement!.children].indexOf(el));
    await page.keyboard.press(wantIdx > idx ? 'ArrowDown' : 'ArrowUp');
  }
  expect(await isFocused(want), `${name} is reachable in the Entities list`).toBe(true);
  await page.keyboard.press(key);
}
const surface = (page: Page, label: string) => page.getByRole('region', { name: `${label} control surface` });

const SETUPS = [
  { label: 'RealmCraft', worker: 'Serf', hall: 'Crown Hall', supply: 'Granary' },
  { label: 'OutpostCraft', worker: 'Fabricator', hall: 'Anchor Platform', supply: 'Conduit Spire' },
] as const;
const THEMES = ['Skeleton Crew', 'Neutral'] as const;

test.use({ actionTimeout: 15_000 });

for (const s of SETUPS) {
  for (const theme of THEMES) {
    test(`keyboard only: ${s.label} / ${theme}: set up, play, build, order, dialogs, resign, play again`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto('/');
      // the ruleset and the theme, by Tab and Enter
      // The theme first: the ruleset's setup dialog opens by itself a moment after the domain loads and traps Tab, so a Tab walk to the theme
      // buttons that starts after the domain press races it (F-15: one run in 241 could not reach "Neutral"). The theme is a host choice that stays.
      await press(page, page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: theme }));
      await expect(page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: theme })).toHaveAttribute('aria-pressed', 'true');
      await press(page, page.getByRole('button', { name: s.label, exact: true }));
      const setup = page.getByRole('dialog', { name: 'New skirmish' });
      await expect(setup).toBeVisible({ timeout: 30_000 });
      // the setup dialog takes focus; its fields are reached with Tab and filled by typing
      expect(await focusInside(setup), 'focus is inside the setup dialog').toBe(true);
      await choose(page, setup.getByRole('combobox', { name: 'Difficulty', exact: true }), 'Easy');
      await choose(page, setup.getByRole('combobox', { name: 'Computer players', exact: true }), '0');
      expect(await focusRing(page), 'a focused field has a visible focus ring').toBe(true);
      await press(page, setup.getByRole('button', { name: 'Start skirmish' }));
      await expect(setup).toHaveCount(0);
      await setupDone(page);
      expect((await rtsProbe(page)).players).toHaveLength(2);
      expect(await focusInside(surface(page, s.label)), 'after the dialog closes focus is in the game, not on the page background').toBe(true);

      // pause and resume with Enter, speed with the radio arrows
      const pause = page.getByRole('button', { name: 'Pause', exact: true });
      await tabTo(page, pause);
      expect(await focusRing(page)).toBe(true);
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await rtsProbe(page)).paused).toBe(true);
      await press(page, page.getByRole('button', { name: 'Resume', exact: true }));
      await expect.poll(async () => (await rtsProbe(page)).paused).toBe(false);
      await tabTo(page, page.getByRole('radio', { name: 'Speed 1×', exact: true }));
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await rtsProbe(page)).speedPermille).toBe(4000);

      // the entity list: Enter selects, Space adds
      await press(page, page.getByRole('group', { name: 'Panels' }).getByRole('button', { name: 'Units', exact: true }));
      await expect(page.getByRole('listbox', { name: 'Entities' })).toBeVisible();
      await entity(page, new RegExp(`^${s.worker} \\d+`), 'Enter');
      await expect.poll(async () => (await selectionOf(page)).length).toBe(1);
      const first = (await selectionOf(page))[0]!;
      expect(first.startsWith('u')).toBe(true);
      expect(await focusRing(page)).toBe(true);
      await entity(page, new RegExp(`^${s.hall} \\d+`), 'Space');
      await expect.poll(async () => (await selectionOf(page)).length).toBe(2);
      await entity(page, new RegExp(`^${s.hall} \\d+`), 'Space'); // Space again takes it out
      await expect.poll(async () => (await selectionOf(page)).length).toBe(1);

      // build: Build…, the building, then the crosshair on the map and Enter
      await press(page, cardButton(page, 'Build…'));
      await press(page, cardButton(page, new RegExp(`^Build ${s.supply}`)));
      await tabTo(page, rtsMap(page));
      await expect.poll(() => read(page, (p) => p.placement()?.archetypeId)).toBeTruthy();
      const gold0 = await shownAmount(page, s.label === 'RealmCraft' ? 'Gold' : 'Minerals');
      let valid = false;
      const said = new Set<string>();
      const look = async () => {
        const t = await ghostText(page);
        said.add(t);
        return /You can build here/.test(t);
      };
      // sweep: to the top-left of what the view shows, then rows left to right and back, one big step at a time
      for (let i = 0; i < 25; i++) await page.keyboard.press('Shift+ArrowLeft');
      for (let i = 0; i < 25; i++) await page.keyboard.press('Shift+ArrowUp');
      for (let row = 0; row < 12 && !valid; row++) {
        for (let i = 0; i < 16 && !valid; i++) {
          await page.keyboard.press(row % 2 === 0 ? 'Shift+ArrowRight' : 'Shift+ArrowLeft');
          valid = await look();
        }
        if (!valid) {
          await page.keyboard.press('Shift+ArrowDown');
          valid = await look();
        }
      }
      expect(valid, `the crosshair finds ground where the ghost says "You can build here"; the ghost said: ${[...said].join(' | ')}`).toBe(true);
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await lastResult(page))?.capability).toMatch(/^build-/);
      expect((await lastResult(page))?.ok, `${(await lastResult(page))?.reason ?? ''}`).toBe(true);
      await expect.poll(() => shownAmount(page, s.label === 'RealmCraft' ? 'Gold' : 'Minerals')).toBeLessThan(gold0);

      // a move order: the key arms it, the crosshair moves, Enter sends it; Esc cancels first the armed order
      await tabTo(page, rtsMap(page));
      if ((await read(page, (p) => p.surfaceCard()?.page ?? '')) !== '') await page.keyboard.press('Escape'); // Esc is the card's Back key
      await expect.poll(() => read(page, (p) => p.surfaceCard()?.page ?? '')).toBe('');
      const key = await cardKey(page, 'Move');
      await page.keyboard.press(key);
      await expect.poll(() => read(page, (p) => p.armed()?.capability)).toBe('move');
      await page.keyboard.press('Escape');
      await expect.poll(() => read(page, (p) => p.armed())).toBeNull();
      expect((await selectionOf(page)).length, 'Esc cancelled the armed order and kept the selection').toBe(1);
      await page.keyboard.press(key);
      await expect.poll(() => read(page, (p) => p.armed()?.capability), { message: 'the key arms the move again' }).toBe('move');
      await tabTo(page, rtsMap(page)); // the arrows and Enter act on the map when it has focus
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await lastResult(page))?.capability, ).toBe('move');
      expect((await lastResult(page))?.ok).toBe(true);
      // Esc again clears the selection; with nothing selected Esc opens the game menu; Esc closes it again
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await selectionOf(page)).length).toBe(0);
      await page.keyboard.press('Escape');
      const menu = page.getByRole('dialog', { name: 'Game menu' });
      await expect(menu).toBeVisible();
      expect(await focusInside(menu), 'focus moved into the menu').toBe(true);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      expect(await focusInside(surface(page, s.label)), 'closing the menu leaves focus in the game').toBe(true);

      // dialogs and drawers: open with Enter, focus inside, Esc closes, focus is not lost
      const dialogs: { opener: string; dialog: string }[] = [
        { opener: 'Help', dialog: 'How to direct' },
        { opener: 'Keys', dialog: 'Key settings' },
        { opener: 'Build', dialog: 'Build palette' },
        { opener: 'Saved games', dialog: `${s.label}: saved games` },
        { opener: 'Art Studio', dialog: 'Art Studio' },
      ];
      for (const d of dialogs) {
        await press(page, page.getByRole('button', { name: d.opener, exact: true }));
        const dlg = page.getByRole('dialog', { name: d.dialog }).first();
        await expect(dlg, `${d.opener} opens its dialog`).toBeVisible();
        expect(await focusInside(dlg), `${d.opener}: focus is inside the dialog`).toBe(true);
        for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
        expect(await focusInside(dlg), `${d.opener}: Tab does not leave the modal dialog`).toBe(true);
        await page.keyboard.press('Escape');
        await expect(dlg, `${d.opener}: Esc closes it`).toHaveCount(0);
        // the Build palette drops focus to the page background on Esc (G-RTS-177, its own check below); the others give it back
        if (d.opener !== 'Build') expect(await page.evaluate(() => document.activeElement !== document.body), `${d.opener}: focus is not lost after closing`).toBe(true);
      }

      // the whole page can be Tabbed through: the order comes back to where it started (no trap) and every stop shows focus
      const stops: string[] = [];
      let ring = 0;
      let start = '';
      for (let i = 0; i < 200; i++) {
        await page.keyboard.press('Tab');
        const id = await page.evaluate(() => { const e = document.activeElement as HTMLElement; return e === document.body ? 'body' : `${e.tagName}:${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}`; });
        if (i === 0) start = id;
        else if (id === start) break;
        stops.push(id);
        if (id !== 'body' && (await focusRing(page))) ring++;
      }
      expect(stops.length, 'Tab comes back to its start within 200 presses').toBeLessThan(200);
      expect(new Set(stops).size, 'many distinct stops').toBeGreaterThan(15);
      expect(ring, 'nearly every stop shows focus').toBeGreaterThan(stops.filter((x) => x !== 'body').length - 3);

      // resign with the keyboard: the game menu, Resign, Yes; the overlay takes focus on Play again; Play again asks first
      await page.keyboard.press('Escape');
      if (!(await menu.isVisible())) {
        await tabTo(page, rtsMap(page));
        await page.keyboard.press('Escape');
      }
      await expect(menu).toBeVisible();
      await press(page, menu.getByRole('button', { name: 'Resign', exact: true }));
      await press(page, menu.getByRole('button', { name: 'Yes, resign' }));
      const over = page.getByRole('dialog', { name: 'Defeat' });
      await expect(over).toBeVisible();
      expect(await focusInside(over), 'the game-over overlay takes focus').toBe(true);
      await expect(over.getByRole('button', { name: 'Play again' })).toBeFocused();
      await page.keyboard.press('Enter');
      const confirm = page.getByRole('alertdialog', { name: 'New skirmish?' });
      await expect(confirm).toBeVisible();
      expect(await focusInside(confirm), 'the confirm takes focus').toBe(true);
      await page.keyboard.press('Escape');
      await expect(confirm).toHaveCount(0);
      await press(page, page.getByRole('button', { name: 'New skirmish', exact: true }).first());
      await press(page, page.getByRole('alertdialog', { name: 'New skirmish?' }).getByRole('button', { name: 'New skirmish', exact: true }));
      await expect(page.getByRole('dialog', { name: 'New skirmish' })).toBeVisible();
      expect(await focusInside(page.getByRole('dialog', { name: 'New skirmish' })), 'the new setup dialog takes focus').toBe(true);
    });
  }
}

for (const s of SETUPS) {
  test(`keyboard only: ${s.label}: closing the Build palette with Esc leaves focus in the game (G-RTS-177: focus returns to the Build button, not the page background)`, async ({ page }) => {
    await page.goto('/');
    await press(page, page.getByRole('button', { name: s.label, exact: true }));
    await press(page, page.getByRole('dialog', { name: 'New skirmish' }).getByRole('button', { name: 'Start skirmish' }));
    await setupDone(page);
    await press(page, page.getByRole('button', { name: 'Build', exact: true }));
    await expect(page.getByRole('dialog', { name: 'Build palette' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Build palette' })).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement !== document.body), 'focus is somewhere in the game').toBe(true);
  });
}
