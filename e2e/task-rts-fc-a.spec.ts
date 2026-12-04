import { expect, test, type Page } from '@playwright/test';
import {
  cardButton,
  cardKey,
  clickAtWorld,
  expectNoInternalWords,
  findBuildSpot,
  lastResult,
  openDrawer,
  openRts,
  pointerClick,
  pxToWorld,
  readProbe,
  selectionOf,
  setSpeedByClick,
  shownAmount,
  startLayout,
  startSkirmish,
  type RtsLabel,
} from './user-helpers';

/**
 * RTS finish-core, worker A: the building tier (town hall upgrade) and the cards of the transport and auto-cast features, by the
 * real pointer and keyboard only (`window.__dc` is read for assertions and never called to act; scripts/check-no-driving.mjs scans this file).
 *
 *  - OutpostCraft: raise a Conduit Spire and a Foundry Bay, then upgrade the Anchor Platform from the "Special" card page: the cost is paid,
 *    the queue shows the upgrade with a progress bar and a Cancel that names the refund, a cancel gives the cost back, a second order runs
 *    to the end, the building is an Orbital Platform in the same place, and the card offers the next tier with its plain reason.
 *  - RealmCraft: the same card page offers "Upgrade to Crown Keep" at once, refuses it in words while the Muster Hall is missing, and a worker's
 *    card offers "Load into a transport", which arms a pick that Esc cancels.
 * Not covered here (it needs a dockyard, oil and a tech building, minutes of play): boarding a transport and the auto-cast switch by pointer.
 * Those run in `sim/finish-core.test.ts` (engine) and `capabilities-fc.test.ts` (the real dispatcher).
 */

/** The supply cap the resource bar shows ("Supply 12 / 18"): it rises when a supply building is finished. */
const supplyCap = async (page: Page) => {
  const t = await page.getByRole('region', { name: 'Resources and supply' }).getByRole('status').innerText();
  return Number(/\/\s*(\d+)/.exec(t)![1]);
};
const at = (e: { x: number; y: number }, dx = 0, dy = 0): [number, number] => [e.x + dx, e.y + dy];
const body = (e: { x: number; y: number }): [number, number] => [e.x, e.y - 0.5];

async function rootCard(page: Page) {
  const pageName = await readProbe<any, string>(page, (p) => p.surfaceCard()?.page ?? '');
  if (pageName !== '') await page.keyboard.press('Escape');
  await expect.poll(() => readProbe<any, string>(page, (p) => p.surfaceCard()?.page ?? '')).toBe('');
}

async function start(page: Page, label: RtsLabel) {
  await openRts(page, label);
  await startSkirmish(page);
  const layout = await startLayout(page);
  return { layout, hall: layout.find((e) => e.kind === 'building')!, workers: layout.filter((e) => e.kind === 'unit') };
}

test.describe('RTS tier upgrade and special cards (real pointer and keyboard)', () => {
  test.use({ actionTimeout: 15_000 });

  test('OutpostCraft: upgrade the Anchor Platform from the Special page, cancel with a refund, finish, then see the next tier', async ({ page }) => {
    test.setTimeout(420_000);
    const { hall, workers } = await start(page, 'OutpostCraft');
    const built: Record<string, [number, number]> = {};
    const cap0 = await supplyCap(page);

    const raise = async (name: string, around: [number, number], radius: number, waitFor: 'alert' | 'later' = 'alert') => {
      // the worker may have walked off since the game started (it built the last building): click where it stands now
      for (let attempt = 0; attempt < 5 && (await selectionOf(page)).join() !== workers[0]!.id; attempt++) {
        const here = (await startLayout(page)).find((e) => e.id === workers[0]!.id) ?? workers[0]!;
        await clickAtWorld(page, body(here));
        await page.waitForTimeout(300);
      }
      await expect.poll(() => selectionOf(page)).toEqual([workers[0]!.id]);
      await rootCard(page);
      await pointerClick(page, cardButton(page, 'Build…'));
      const choice = cardButton(page, new RegExp(`^Build ${name}`));
      await expect.poll(() => choice.isEnabled(), { timeout: 120_000, intervals: [1000] }).toBe(true);
      await pointerClick(page, choice);
      // a unit that walks through the spot between the hover and the click makes the click fail: look again, as a person would
      let spot = { x: 0, y: 0 };
      for (let attempt = 0; attempt < 4; attempt++) {
        spot = await findBuildSpot(page, around, radius).catch(async () => {
          await page.waitForTimeout(1500);
          return findBuildSpot(page, around, radius);
        });
        await page.mouse.click(spot.x, spot.y);
        await expect.poll(async () => (await lastResult(page))?.capability).toMatch(/^build-/);
        if ((await lastResult(page))?.ok) break;
        if (!(await readProbe<any, unknown>(page, (q) => q.placement()))) {
          await pointerClick(page, cardButton(page, 'Build…'));
          await pointerClick(page, choice);
        }
      }
      await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
      built[name] = await pxToWorld(page, spot);
      if (waitFor === 'later') return;
      await setSpeedByClick(page, '4×');
      await expect.poll(() => supplyCap(page), { timeout: 150_000, intervals: [1000] }).toBeGreaterThan(cap0);
      await setSpeedByClick(page, '1×');
    };
    await raise('Conduit Spire', at(hall), 9);
    await raise('Foundry Bay', built['Conduit Spire']!, 6, 'later');

    // select the hall: its Special page offers the tier; the button stays off, with the plain reason, until the Foundry Bay stands
    await clickAtWorld(page, at(hall));
    await expect.poll(() => selectionOf(page)).toEqual([hall.id]);
    await rootCard(page);
    await pointerClick(page, cardButton(page, 'Special…'));
    const upgrade = cardButton(page, 'Upgrade to Orbital Platform');
    await expect(upgrade).toBeVisible();
    await expect(upgrade).toHaveAccessibleDescription(/required building or upgrade is missing/i);
    await setSpeedByClick(page, '4×');
    // the card can fall back to its first page while the game runs: open the Special page again whenever it is not showing
    await expect
      .poll(
        async () => {
          if ((await upgrade.count()) === 0) {
            await clickAtWorld(page, at(hall));
            await rootCard(page);
            await pointerClick(page, cardButton(page, 'Special…'));
          }
          return (await upgrade.count()) > 0 && (await upgrade.getAttribute('aria-disabled')) !== 'true';
        },
        { timeout: 200_000, intervals: [1000] },
      )
      .toBe(true);
    await setSpeedByClick(page, '1×');
    const minerals0 = await shownAmount(page, 'Minerals');
    await expect(upgrade).toContainText(/150/);
    await pointerClick(page, upgrade);
    await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
    await expect.poll(() => shownAmount(page, 'Minerals')).toBe(minerals0 - 150);

    // the queue names the upgrade, shows a bar and a Cancel that says what comes back
    await openDrawer(page, 'Queue');
    const queue = page.getByRole('region', { name: /: production$/ });
    await expect(queue.getByRole('listitem').first()).toContainText('Upgrade to Orbital Platform');
    await expect(queue.getByRole('progressbar', { name: /Upgrade to Orbital Platform progress/ })).toBeVisible();
    await pointerClick(page, queue.getByRole('button', { name: /^Cancel Upgrade to Orbital Platform\. You get 150 minerals back\./ }));
    await expect.poll(() => shownAmount(page, 'Minerals')).toBe(minerals0);
    await openDrawer(page, 'Queue'); // the drawer may close after a button inside it was used
    await expect(queue.getByText(/is not making anything/)).toBeVisible();

    // order it again by the card's own keys (Special page, then the key of the tier) and let it finish at 4x
    await clickAtWorld(page, at(hall)); // focus back on the map, the hall selected
    await expect.poll(() => selectionOf(page)).toEqual([hall.id]);
    await rootCard(page);
    await page.keyboard.press(await cardKey(page, 'Special…'));
    await expect(cardButton(page, 'Upgrade to Orbital Platform')).toBeVisible();
    await page.keyboard.press(await cardKey(page, 'Upgrade to Orbital Platform'));
    await expect.poll(async () => (await lastResult(page))?.capability).toBe('upgrade-orbital-platform');
    await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
    await setSpeedByClick(page, '4×');
    // the same building, now a tier up: still selected, still the hall (role), and the card offers the next step with its reason
    await expect(page.getByRole('region', { name: 'Selection' }).getByRole('heading', { name: 'Orbital Platform' })).toBeVisible({ timeout: 150_000 });
    await setSpeedByClick(page, '1×');
    await expect.poll(() => selectionOf(page)).toEqual([hall.id]);
    const next = cardButton(page, 'Upgrade to Zenith Platform');
    await expect
      .poll(
        async () => {
          if ((await next.count()) === 0) {
            await rootCard(page);
            await pointerClick(page, cardButton(page, 'Special…'));
          }
          return (await next.count()) > 0;
        },
        { timeout: 30_000, intervals: [500] },
      )
      .toBe(true);
    await expect(next).toBeVisible();
    await expect(next).toHaveAttribute('aria-disabled', 'true');
    await expect(next).toHaveAccessibleDescription(/required building or upgrade is missing/i);
    await expectNoInternalWords(page);
  });

  test('RealmCraft: the tier is on the Special page and refused in words without a Muster Hall; a worker offers Load and Esc cancels the pick', async ({ page }) => {
    const { hall, workers } = await start(page, 'RealmCraft');
    await clickAtWorld(page, at(hall));
    await expect.poll(() => selectionOf(page)).toEqual([hall.id]);
    await rootCard(page);
    await pointerClick(page, cardButton(page, 'Special…'));
    const upgrade = cardButton(page, 'Upgrade to Crown Keep');
    await expect(upgrade).toBeVisible();
    await expect(upgrade).toContainText(/300/);
    await expect(upgrade).toHaveAttribute('aria-disabled', 'true');
    await expect(upgrade).toHaveAccessibleDescription(/required building or upgrade is missing/i);
    // the keyboard path says the same thing
    const gold0 = await shownAmount(page, 'Gold');
    await page.keyboard.press(await cardKey(page, 'Upgrade to Crown Keep'));
    await expect.poll(async () => (await lastResult(page))?.capability).toBe('upgrade-crown-keep');
    expect((await lastResult(page))?.ok).toBe(false);
    expect((await lastResult(page))?.reason ?? '').toMatch(/required building or upgrade is missing/);
    expect(await shownAmount(page, 'Gold')).toBe(gold0);
    // a worker can load into a transport: the card arms a pick for a transport, and Esc drops it
    await clickAtWorld(page, body(workers[0]!));
    await expect.poll(() => selectionOf(page)).toEqual([workers[0]!.id]);
    await rootCard(page);
    await pointerClick(page, cardButton(page, 'Special…'));
    await pointerClick(page, cardButton(page, 'Load into a transport'));
    await expect.poll(() => readProbe<any, string | undefined>(page, (p) => p.armed()?.capability)).toBe('load');
    await page.keyboard.press('Escape');
    await expect.poll(() => readProbe<any, string | undefined>(page, (p) => p.armed()?.capability)).toBeUndefined();
    await expectNoInternalWords(page);
  });
});
