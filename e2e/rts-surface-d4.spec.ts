import { expect, test, type Page } from '@playwright/test';
import { cameraOf, cardOf, openRts, startSkirmish, type RtsLabel } from './user-helpers';

/**
 * D4 regression checks for the RTS surface, real pointer and keyboard input; every `evaluate` only reads geometry.
 * G-RTS-170: a command-card tooltip never covers a card cell, so a pointer that moves from one cell to the one above it is not blocked,
 * and the tooltip stays inside the window, on hover and on keyboard focus.
 * The minimap checks at 390 px (G-RTS-176) are in e2e/viewport-rts.spec.ts and below.
 */
test.use({ actionTimeout: 15_000 });
const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];
const SIZES = [
  { w: 1280, h: 720 },
  { w: 1024, h: 768 },
  { w: 390, h: 844 },
] as const;

interface Box { x: number; y: number; width: number; height: number }
const intersects = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The name of what is on top at a point: the nearest button label, or the tooltip's text. Reads only. */
const topAt = (page: Page, x: number, y: number) =>
  page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return 'nothing';
    if (el.closest('[role="tooltip"]')) return 'tooltip';
    return el.closest('button')?.getAttribute('data-testid') ?? el.tagName;
  }, { x, y });

async function openGame(page: Page, label: RtsLabel, size: { width: number; height: number }) {
  await openRts(page, label, size);
  await startSkirmish(page);
  await page.keyboard.press('F6'); // the idle worker: its card has several rows
  await expect(cardOf(page).getByRole('button').nth(3)).toBeVisible();
}

for (const label of RULESETS) {
  for (const s of SIZES) {
    test(`${label} at ${s.w}x${s.h}: a command-card tooltip never covers a card cell (G-RTS-170)`, async ({ page }) => {
      await openGame(page, label, { width: s.w, height: s.h });
      const cells = cardOf(page).getByRole('button');
      const n = await cells.count();
      for (let i = 0; i < n; i++) {
        await cells.nth(i).scrollIntoViewIfNeeded(); // the stacked page scrolls: a person scrolls the card into view first
        const boxes: Box[] = [];
        for (let k = 0; k < n; k++) boxes.push((await cells.nth(k).boundingBox())!);
        const b = boxes[i]!;
        if (b.width < 2 || b.height < 2) continue;
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 3 });
        const tip = page.getByRole('tooltip');
        await expect(tip).toBeVisible();
        const tb = (await tip.boundingBox())!;
        expect(tb.x, `cell ${i}: tooltip inside the window, left`).toBeGreaterThanOrEqual(0);
        expect(tb.y, `cell ${i}: tooltip inside the window, top`).toBeGreaterThanOrEqual(0);
        expect(tb.x + tb.width, `cell ${i}: tooltip inside the window, right`).toBeLessThanOrEqual(s.w + 0.5);
        expect(tb.y + tb.height, `cell ${i}: tooltip inside the window, bottom`).toBeLessThanOrEqual(s.h + 0.5);
        for (let j = 0; j < n; j++) {
          const o = boxes[j]!;
          expect(intersects(tb, o), `cell ${i}: the tooltip covers card cell ${j}`).toBe(false);
          // and the pointer would reach cell j's centre, not the tooltip
          expect(await topAt(page, o.x + o.width / 2, o.y + o.height / 2), `cell ${i}: what is on top at the centre of cell ${j}`).not.toBe('tooltip');
        }
      }
    });
  }

  test(`${label}: moving the pointer from a card cell straight to the cell above it clicks that cell, and the tooltip shows on keyboard focus too (G-RTS-170)`, async ({ page }) => {
    await openGame(page, label, { width: 1280, height: 720 });
    const cells = cardOf(page).getByRole('button');
    const n = await cells.count();
    const boxes: Box[] = [];
    for (let i = 0; i < n; i++) boxes.push((await cells.nth(i).boundingBox())!);
    // a cell with another cell straight above it
    const pair = boxes.map((b, i) => ({ b, i })).flatMap(({ b, i }) => {
      const above = boxes.findIndex((o) => Math.abs(o.x - b.x) < 3 && o.y < b.y - 3 && b.y - (o.y + o.height) < 12);
      return above >= 0 ? [{ low: i, up: above }] : [];
    })[0];
    expect(pair, 'the worker card has a cell above another').toBeTruthy();
    const low = boxes[pair!.low]!;
    const up = boxes[pair!.up]!;
    await page.mouse.move(low.x + low.width / 2, low.y + low.height / 2, { steps: 3 });
    const lowTip = page.getByRole('tooltip');
    await expect(lowTip).toBeVisible();
    expect(intersects((await lowTip.boundingBox())!, up), 'the tooltip of the lower cell covers the cell above it').toBe(false);
    expect(await lowTip.evaluate((el) => getComputedStyle(el).pointerEvents), 'a tooltip cannot be hovered').toBe('none');
    await page.mouse.move(up.x + up.width / 2, up.y + up.height / 2, { steps: 4 });
    expect(await topAt(page, up.x + up.width / 2, up.y + up.height / 2)).toBe(await cells.nth(pair!.up).getAttribute('data-testid'));
    await expect(page.getByTestId(`cc-tip-${(await cells.nth(pair!.up).getAttribute('data-testid'))!.slice(3)}`)).toBeVisible();
    // keyboard: Tab onto a card cell shows its tooltip, and the tooltip covers no cell
    await page.mouse.move(5, 5);
    await cells.nth(0).focus();
    const tip = page.getByRole('tooltip');
    await expect(tip).toBeVisible();
    const tb = (await tip.boundingBox())!;
    for (const o of boxes) expect(intersects(tb, o)).toBe(false);
  });
}

for (const label of RULESETS) {
  test(`${label} at 390x844: the stacked layout has a minimap under the map that a click and the arrow keys move (G-RTS-176)`, async ({ page }) => {
    await openGame(page, label, { width: 390, height: 844 });
    const mini = page.getByRole('application', { name: /^Minimap of the whole map/ });
    await expect(mini).toBeVisible();
    await mini.scrollIntoViewIfNeeded();
    const b = (await mini.boundingBox())!;
    expect(b.x, 'inside the window, left').toBeGreaterThanOrEqual(0);
    expect(b.x + b.width, 'inside the window, right').toBeLessThanOrEqual(390);
    expect(b.width, 'big enough to aim at').toBeGreaterThanOrEqual(100);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'no horizontal overflow').toBeLessThanOrEqual(390);
    // it is the first panel under the map: reachable without scrolling past the side panels
    const map = (await page.getByRole('group', { name: /map\. Arrow keys/ }).boundingBox())!;
    expect(b.y - (map.y + map.height), 'the minimap follows the map closely').toBeLessThan(200);
    // a click jumps the camera
    const before = await cameraOf(page);
    await page.mouse.click(b.x + b.width * 0.85, b.y + b.height * 0.85);
    await expect.poll(async () => (await cameraOf(page)).x).not.toBe(before.x);
    // the keyboard moves it too
    const mid = await cameraOf(page);
    await mini.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => (await cameraOf(page)).x).toBeLessThan(mid.x);
  });
}
