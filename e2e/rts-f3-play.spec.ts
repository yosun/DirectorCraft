import { expect, test, type Page } from '@playwright/test';
import { cameraOf, cardButton, clickAtWorld, openRts, pointerClick, rtsMap, rtsProbe, selectionOf, startLayout, startSkirmish, type RtsLabel } from './user-helpers';

/**
 * F3 fixes seen in a real browser (final review F-04, F-05, F-11). Real pointer and keyboard; every `evaluate` only reads.
 *  - F-05: the supply label counts queued units ("(1 reserved)").
 *  - F-04: a Hollow Brood nest says how many larvae it holds, and a refused train says when the next one comes.
 *  - F-11: Ctrl+P pauses and resumes; F8 centres the camera on the town hall; the ghost over a tree says "A tree is in the way."
 */
test.use({ actionTimeout: 15_000 });
const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];

const supplyText = (page: Page) => page.getByRole('region', { name: 'Resources and supply' }).getByRole('status').innerText();

for (const label of RULESETS) {
  test(`${label}: Ctrl+P pauses and resumes like the Pause button, and F8 centres the camera on the town hall (F-11)`, async ({ page }) => {
    await openRts(page, label);
    await startSkirmish(page);
    const layout = await startLayout(page);
    const hall = layout.find((e) => e.kind === 'building')!;
    await clickAtWorld(page, [8, 10]); // empty ground: the map has keyboard focus
    await expect.poll(async () => (await rtsProbe(page)).paused).toBe(false);
    await page.keyboard.press('Control+P');
    await expect.poll(async () => (await rtsProbe(page)).paused).toBe(true);
    const frozen = (await rtsProbe(page)).tick;
    await page.waitForTimeout(600);
    expect((await rtsProbe(page)).tick, 'the clock stands').toBe(frozen);
    await page.keyboard.press('Control+P');
    await expect.poll(async () => (await rtsProbe(page)).paused).toBe(false);
    // F8: move the camera away with the minimap, then press F8
    // The camera is kept on the map, so for a base near the map's corner "centred" is as near as the map allows: that is where the game started.
    const home = await cameraOf(page);
    const mini = page.getByRole('application', { name: /^Minimap of the whole map/ });
    const mb = (await mini.boundingBox())!;
    await page.mouse.click(mb.x + mb.width * 0.9, mb.y + mb.height * 0.9);
    await expect.poll(async () => Math.hypot((await cameraOf(page)).x - home.x, (await cameraOf(page)).y - home.y)).toBeGreaterThan(8);
    await page.keyboard.press('F8');
    await expect.poll(async () => (await selectionOf(page)).length).toBe(1);
    await expect.poll(async () => { const c = await cameraOf(page); return Math.hypot(c.x - home.x, c.y - home.y); }, { message: 'F8 brings the camera back to the town hall' }).toBeLessThan(1.5);
    expect(Math.hypot(home.x - hall.x, home.y - hall.y), 'the starting view is on the hall (to the map edge limit)').toBeLessThan(9);
  });

  test(`${label}: the ghost over a tree says what is there (F-11)`, async ({ page }) => {
    await openRts(page, label);
    await startSkirmish(page);
    const layout = await startLayout(page);
    const tree = layout.filter((e) => e.kind === 'resource' && /timber|lumber/i.test(e.defId)).sort((a, b) => Math.hypot(a.x - 12, a.y - 12) - Math.hypot(b.x - 12, b.y - 12))[0];
    test.skip(!tree, `${label} has no tree in the start layout`);
    const worker = layout.find((e) => e.kind === 'unit')!;
    await clickAtWorld(page, [worker.x, worker.y - 0.5]);
    await expect.poll(() => selectionOf(page)).toHaveLength(1);
    await pointerClick(page, cardButton(page, 'Build…'));
    await pointerClick(page, cardButton(page, /^Build (Granary|Conduit Spire)/));
    const box = (await rtsMap(page).boundingBox())!;
    const { worldPx } = await import('./user-helpers');
    const p = await worldPx(page, [tree!.x, tree!.y]);
    expect(p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height, 'the tree is on screen').toBe(true);
    await page.mouse.move(p.x, p.y, { steps: 4 });
    await expect.poll(async () => (await rtsMap(page).getByRole('status').allInnerTexts()).join(' ')).toMatch(/A tree is in the way\.|Not explored|have not explored/);
    expect((await rtsMap(page).getByRole('status').allInnerTexts()).join(' ')).toContain('A tree is in the way.');
  });
}

test('OutpostCraft: the supply label counts units in training as reserved (F-05)', async ({ page }) => {
  await openRts(page, 'OutpostCraft');
  await startSkirmish(page);
  const layout = await startLayout(page);
  const hall = layout.find((e) => e.kind === 'building')!;
  await clickAtWorld(page, [hall.x, hall.y - 0.6]);
  await expect.poll(() => selectionOf(page)).toHaveLength(1);
  await pointerClick(page, cardButton(page, 'Train…'));
  await expect(cardButton(page, /^Train Fabricator/)).toBeVisible();
  const before = await supplyText(page);
  expect(before).not.toMatch(/reserved/);
  await pointerClick(page, cardButton(page, /^Train Fabricator/));
  await expect.poll(() => supplyText(page)).toMatch(/\(1 reserved\)/);
  // the card went back to its first page after the order: open the list again for the next one
  await pointerClick(page, cardButton(page, 'Train…'));
  await pointerClick(page, cardButton(page, /^Train Fabricator/));
  await expect.poll(() => supplyText(page)).toMatch(/\(2 reserved\)/);
});

test('OutpostCraft, Hollow Brood: the nest shows its larvae, and a train with none ready says when the next comes (F-04)', async ({ page }) => {
  await openRts(page, 'OutpostCraft');
  await startSkirmish(page, { faction: 'Hollow' });
  const layout = await startLayout(page);
  const nest = layout.find((e) => e.kind === 'building')!;
  await clickAtWorld(page, [nest.x, nest.y - 0.6]);
  await expect.poll(() => selectionOf(page)).toHaveLength(1);
  await expect(page.locator('body')).toContainText(/Larvae\s*:?\s*\d of 3/);
  await pointerClick(page, cardButton(page, 'Train…'));
  await expect(cardButton(page, /^Train /).first()).toBeVisible();
  // use the larvae until none is left; the train button then says when the next one hatches (the card goes back to its first page after each order)
  const train = cardButton(page, /^Train /);
  for (let i = 0; i < 4; i++) {
    if ((await train.first().count()) === 0) await pointerClick(page, cardButton(page, 'Train…'));
    const first = train.first();
    if (!(await first.isEnabled())) break;
    await pointerClick(page, first);
    await page.waitForTimeout(150);
  }
  if ((await train.first().count()) === 0) await pointerClick(page, cardButton(page, 'Train…'));
  await train.first().hover();
  await expect(page.getByRole('tooltip')).toContainText(/No larva is ready yet \(next in \d+ s\)/, { timeout: 10_000 });
});
