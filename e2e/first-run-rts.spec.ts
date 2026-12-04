import { expect, test } from '@playwright/test';
import {
  cardButton,
  clickAtWorld,
  expectNoInternalWords,
  findBuildSpot,
  helpDialog,
  lastResult,
  openDrawer,
  pointerClick,
  rtsMap,
  rtsProbe,
  setSpeedByClick,
  startLayout,
  rtsStorage,
  type RtsLabel,
} from './user-helpers';

/**
 * First-run gate for the RTS vertical (production-bar section 7, T-402), per ruleset: empty storage (the suite's `dc:help-seen` preset is
 * replaced by nothing, so the first-run help appears), then the goal "start a skirmish, train a unit, build a structure, give a move
 * order" is completed from the words on screen. Things are picked from the Units list by their names, buttons by their labels, the map
 * by right-click; the building spot is found by hovering and reading the ghost's sentence. Real pointer input; `window.__dc` read only.
 * The canvas has no text, so the screen position of the first things (the base and the ground around it) comes from the read-only
 * snapshot probe, the same seam the task specs use.
 */
test.use({ storageState: rtsStorage({ helpSeen: false, view: '2d' }) }); // first-run help shown; the 2D renderer (the helpers aim with 2D pixel maths, 3D is covered by rts-3d.spec.ts)

const SETUPS: { label: RtsLabel; worker: string; hall: string; supply: string; alert: RegExp; mined: string }[] = [
  { label: 'RealmCraft', worker: 'Serf', hall: 'Crown Hall', supply: 'Granary', alert: /Granary is ready\./, mined: 'Gold' },
  { label: 'OutpostCraft', worker: 'Fabricator', hall: 'Anchor Platform', supply: 'Conduit Spire', alert: /Conduit Spire is ready\./, mined: 'Minerals' },
];

for (const s of SETUPS) {
  test.describe(`first run: ${s.label}`, () => {
    test.describe.configure({ timeout: 240_000 });
    test.use({ actionTimeout: 15_000 });
    test(`start a skirmish, build a ${s.supply}, train a ${s.worker}, send a unit with a move order, from the on-screen words`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto('/');
      await page.getByRole('button', { name: s.label, exact: true }).click();
      // the first-run help is there and readable; it is dismissed with its visible button
      const help = helpDialog(page);
      await expect(help).toBeVisible({ timeout: 30_000 });
      await expect(help).toContainText('Select.');
      await expect(help).toContainText('Ctrl+1');
      await expect(help).toContainText('Orders are final');
      await expect(help).toContainText('Esc opens the game menu');
      await expect(help).toContainText('Command shortcuts (typed phrases, not AI)');
      expect(await help.innerText()).not.toMatch(/<\/?code>/);
      await expect(page.getByText('Live Kiro: not verified', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('No Kiro gateway has returned a verified result, so every result is from the Local simulator.')).toBeVisible();
      await pointerClick(page, page.getByRole('button', { name: 'Got it' }));
      await expect(help).toHaveCount(0);
      // 1 start a skirmish: the dialog says what each choice is; the defaults are enough
      const setup = page.getByRole('dialog', { name: 'New skirmish' });
      await expect(setup).toContainText('Set up a game against the computer.');
      await pointerClick(page, setup.getByRole('button', { name: 'Start skirmish' }));
      await expect(setup).toHaveCount(0);
      await expect(page.getByText('Nothing is selected. Click a unit or building, or drag a box around several units.')).toBeVisible();
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 20_000 }).toBeGreaterThan(0);
      const layout = await startLayout(page);
      const hall = layout.find((e) => e.kind === 'building')!;
      await expectNoInternalWords(page);
      // pick the worker by its name in the Units list
      await openDrawer(page, 'Units');
      const entities = page.getByRole('listbox', { name: 'Entities' });
      await pointerClick(page, entities.getByRole('option', { name: new RegExp(`^${s.worker} \\d+`) }).first());
      // 2 build a structure: Build…, then the supply building; the ghost says where it can go
      await pointerClick(page, cardButton(page, 'Build…'));
      await pointerClick(page, cardButton(page, new RegExp(`^Build ${s.supply}`)));
      const spot = await findBuildSpot(page, [hall.x, hall.y], 9);
      await page.mouse.click(spot.x, spot.y);
      await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
      await expect(page.getByText(new RegExp(`Build ${s.supply}|${s.supply}`)).first()).toBeVisible();
      const cap0 = (await rtsProbe(page)).players[0]!.supply.cap;
      // wait for it with the speed buttons: 4x
      await setSpeedByClick(page, '4×');
      await expect(page.getByRole('region', { name: 'Alerts' })).toContainText(s.alert, { timeout: 150_000 });
      await setSpeedByClick(page, '1×');
      expect((await rtsProbe(page)).players[0]!.supply.cap).toBeGreaterThan(cap0);
      expect((await rtsProbe(page)).players[0]!.buildings).toBe(2);
      // 3 train a unit: the town hall by name, Train…, the unit
      await pointerClick(page, entities.getByRole('option', { name: new RegExp(`^${s.hall} \\d+`) }).first());
      await pointerClick(page, cardButton(page, 'Train…'));
      const units0 = (await rtsProbe(page)).players[0]!.units;
      await pointerClick(page, cardButton(page, `Train ${s.worker}`));
      await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
      await expect(page.getByRole('region', { name: /: production$/ })).toContainText(s.worker);
      await setSpeedByClick(page, '4×');
      await expect.poll(async () => (await rtsProbe(page)).players[0]!.units, { timeout: 90_000, intervals: [1000] }).toBe(units0 + 1);
      await setSpeedByClick(page, '1×');
      // 4 give a move order: pick a worker by name, right-click the ground (the hint says how)
      await pointerClick(page, entities.getByRole('option', { name: new RegExp(`^${s.worker} \\d+`) }).first());
      await expect(page.getByText(/Right-click the map to move or attack/)).toBeVisible();
      await clickAtWorld(page, [hall.x - 4, hall.y - 2], 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('move');
      expect((await lastResult(page))?.ok).toBe(true);
      await expect(rtsMap(page)).toBeVisible();
      await expectNoInternalWords(page);
    });
  });
}

test('on a phone the first-run guide hands focus to skirmish setup', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'RealmCraft', exact: true }).click();
  const guide = helpDialog(page);
  await expect(guide).toBeVisible();
  const setup = page.getByRole('dialog', { name: 'New skirmish', exact: true });
  await expect(setup).toHaveCount(0);
  await guide.getByRole('button', { name: 'Got it', exact: true }).click();
  await expect(setup.getByRole('combobox', { name: 'Your faction', exact: true })).toBeFocused();
  await expect(setup.getByRole('button', { name: 'Start skirmish' })).toBeInViewport();
});
