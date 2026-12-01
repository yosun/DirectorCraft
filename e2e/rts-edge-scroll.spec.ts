import { expect, test, type Page } from '@playwright/test';
import { cameraOf, openRts, pointerClick, rtsMap, startSkirmish, type RtsLabel } from './user-helpers';

/**
 * F-02 (final review): edge scrolling was off in the shipped game. Real pointer only: the mouse is moved to each border of the map and the
 * camera is read through the read-only probe (`surfaceCamera`). The scroll must also stay still while a dialog is open, while the pointer is
 * over the HUD, and while the window is not the active one.
 */
test.use({ actionTimeout: 15_000 });
const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];

/** Jump the camera to the middle of the map with a minimap click, so no edge is against the map's own limit. */
async function centreCamera(page: Page) {
  const mini = page.getByRole('application', { name: /^Minimap of the whole map/ });
  await mini.scrollIntoViewIfNeeded();
  const b = (await mini.boundingBox())!;
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  // the jump is done when two reads 150 ms apart agree
  let c = await cameraOf(page);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(150);
    const n = await cameraOf(page);
    if (n.x === c.x && n.y === c.y) return n;
    c = n;
  }
  return c;
}

for (const label of RULESETS) {
  test(`${label}: the map scrolls when the real pointer rests at each of its four edges (F-02)`, async ({ page }) => {
    await openRts(page, label, { width: 1280, height: 720 });
    await startSkirmish(page);
    const box = (await rtsMap(page).boundingBox())!;
    const edges = [
      { name: 'left', x: box.x + 2, y: box.y + box.height / 2, axis: 'x', sign: -1 },
      { name: 'right', x: box.x + box.width - 3, y: box.y + box.height / 2, axis: 'x', sign: 1 },
      { name: 'top', x: box.x + box.width / 2, y: box.y + 2, axis: 'y', sign: -1 },
      { name: 'bottom', x: box.x + box.width / 2, y: box.y + box.height - 3, axis: 'y', sign: 1 },
    ] as const;
    for (const e of edges) {
      await centreCamera(page);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      const before = await cameraOf(page);
      await page.mouse.move(e.x, e.y, { steps: 4 });
      await expect.poll(async () => ((await cameraOf(page))[e.axis] - before[e.axis]) * e.sign, { message: `${e.name} edge: camera moves ${e.sign < 0 ? 'down' : 'up'} the ${e.axis} axis`, timeout: 5000 }).toBeGreaterThan(0.5);
      // leaving the edge stops it
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
      const stopped = await cameraOf(page);
      await page.waitForTimeout(400);
      expect(await cameraOf(page), `${e.name}: still after the pointer leaves the edge`).toEqual(stopped);
    }
  });

  test(`${label}: edge scroll waits while a dialog is open, while the pointer is over the HUD, and while the window is not active (F-02)`, async ({ page }) => {
    await openRts(page, label, { width: 1280, height: 720 });
    await startSkirmish(page);
    const box = (await rtsMap(page).boundingBox())!;
    await centreCamera(page);
    const still = async (why: string, ms = 900) => {
      const a = await cameraOf(page);
      await page.waitForTimeout(ms);
      expect(await cameraOf(page), why).toEqual(a);
    };

    // 1. a dialog (the game menu) is open and the pointer rests at the left edge
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Game menu' })).toBeVisible();
    await page.mouse.move(box.x + 2, box.y + box.height / 2, { steps: 4 });
    await still('the game menu is open: the camera stays');
    // closing it lets the same resting pointer scroll again once it moves
    await pointerClick(page, page.getByRole('dialog', { name: 'Game menu' }).getByRole('button', { name: 'Back to the game' }));
    await expect(page.getByRole('dialog', { name: 'Game menu' })).toHaveCount(0);
    const c0 = await centreCamera(page);
    await page.mouse.move(box.x + 2, box.y + box.height / 2, { steps: 4 });
    await expect.poll(async () => c0.x - (await cameraOf(page)).x, { timeout: 5000 }).toBeGreaterThan(0.5);

    // 2. the pointer is over the HUD (the band under the map), at the window's bottom edge
    await centreCamera(page);
    const hud = page.locator('.dc-hud').first();
    const hb = (await hud.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(hb.x + hb.width / 2, Math.min(hb.y + hb.height - 2, 718), { steps: 5 });
    await still('the pointer is over the HUD: the camera stays');

    // 3. the window is no longer the active one while the pointer rests at the edge. Headless Chromium reports focus as always on and has no
    //    way to take it away, so the one stand-in here is the window's own `blur` event (the unit test covers `document.hasFocus() === false`).
    const c3 = await centreCamera(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(box.x + 2, box.y + box.height / 2, { steps: 4 });
    await expect.poll(async () => c3.x - (await cameraOf(page)).x, { timeout: 5000 }).toBeGreaterThan(0.5);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(150);
    await still('the window lost focus: the camera stays');
  });
}
