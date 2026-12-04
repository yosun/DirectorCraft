import { expect, test, type Page } from '@playwright/test';
import { clickAt, clickAtWorld, dragBoxWorld, findBuildSpot, ghostText, openRts, readProbe, startLayout, startSkirmish, type RtsLabel } from './user-helpers';

/**
 * F-12: after an order was sent (train, research, build) or cancelled (Esc, Cancel) the command card shows its root page again, so the
 * next hotkey means what it meant before. A person pressing T then B twice used to train once and then press B on the Train page.
 * Real keyboard and mouse; `surfaceCard` is the read-only probe of what the card shows.
 */
test.use({ actionTimeout: 15_000 });

type Card = { page: string; cells: { id: string; hotkey: string | null; reason: string | null }[] } | null;
const card = (page: Page) => readProbe<{ surfaceCard(): Card }, Card>(page, (p) => p.surfaceCard());
const cardPage = async (page: Page) => (await card(page))?.page;
/** The key of the first order on the open page that is allowed now (not Back, not a page). */
const firstOrderKey = async (page: Page) => (await card(page))!.cells.find((c) => c.id !== 'back' && !c.id.startsWith('page:') && !c.reason && c.hotkey)!.hotkey!.toLowerCase();
/** The key of one named order (the supply building needs no town-hall distance, so a spot is easy to find: Granary in RealmCraft, Conduit Spire in OutpostCraft), else the first allowed one. */
const buildKey = async (page: Page, id: string) => (await card(page))!.cells.find((c) => c.id === id && !c.reason && c.hotkey)?.hotkey?.toLowerCase() ?? firstOrderKey(page);
const pageKey = async (page: Page, kind: string) => (await card(page))!.cells.find((c) => c.id === `page:${kind}`)!.hotkey!.toLowerCase();

/** Start a game, box-select the starting workers and open the Build page with its key. Returns the hall's place. */
async function workersOnBuildPage(page: Page, label: RtsLabel) {
  await openRts(page, label);
  await startSkirmish(page);
  const layout = await startLayout(page);
  const units = layout.filter((e) => e.kind === 'unit');
  const xs = units.map((u) => u.x);
  const ys = units.map((u) => u.y);
  await dragBoxWorld(page, [Math.min(...xs) - 0.7, Math.min(...ys) - 0.7], [Math.max(...xs) + 0.7, Math.max(...ys) + 0.7]);
  await expect.poll(async () => (await card(page))?.cells.some((c) => c.id === 'page:build')).toBe(true);
  await page.keyboard.press(await pageKey(page, 'build'));
  await expect.poll(() => cardPage(page)).toBe('build');
  const hall = layout.find((e) => e.kind === 'building')!;
  return { hall, units };
}

for (const label of ['RealmCraft', 'OutpostCraft'] as RtsLabel[]) {
  test(`${label}: a placed building leaves the Build page`, async ({ page }) => {
    const { hall } = await workersOnBuildPage(page, label);
    await page.keyboard.press(await buildKey(page, label === 'RealmCraft' ? 'build-granary' : 'build-conduit-spire'));
    await expect.poll(() => ghostText(page)).not.toBe('');
    expect(await cardPage(page), 'the page stays while the ghost is being placed').toBe('build');
    await clickAt(page, await findBuildSpot(page, [hall.x, hall.y], 9));
    await expect.poll(() => ghostText(page), 'the building was ordered').toBe('');
    await expect.poll(() => cardPage(page), 'the card is back on its root page after the order').toBe('');
  });

  test(`${label}: a build ghost cancelled with Esc leaves the Build page`, async ({ page }) => {
    await workersOnBuildPage(page, label);
    await page.keyboard.press(await firstOrderKey(page));
    await expect.poll(() => ghostText(page)).not.toBe('');
    await page.keyboard.press('Escape');
    await expect.poll(() => ghostText(page)).toBe('');
    await expect.poll(() => cardPage(page), 'Esc leaves the Build page').toBe('');
  });
}

// RealmCraft starts with no free supply, so its first train order is refused (a refused order keeps the page: covered in the jsdom test).
test('OutpostCraft: a train order leaves the Train page, twice in a row', async ({ page }) => {
  await openRts(page, 'OutpostCraft');
  await startSkirmish(page);
  const hall = (await startLayout(page)).find((e) => e.kind === 'building')!;
  await clickAtWorld(page, [hall.x, hall.y - 0.6]);
  await expect.poll(() => cardPage(page)).toBe('');
  const t = await pageKey(page, 'train');
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press(t);
    await expect.poll(() => cardPage(page)).toBe('train');
    await page.keyboard.press(await firstOrderKey(page));
    await expect.poll(() => cardPage(page), 'the card is back on its root page after the order').toBe('');
  }
});
