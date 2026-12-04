import { expect, test, type Page } from '@playwright/test';
import {
  cameraOf,
  cardButton,
  clickAt,
  clickAtWorld,
  dragBox,
  findBuildSpot,
  lastResult,
  openDrawer,
  openRts,
  pointerClick,
  pxToWorld3d,
  rtsMap,
  rtsProbe,
  rtsRenderer,
  rtsStorage,
  selectionOf,
  setSpeedByClick,
  startLayout,
  startSkirmish,
  viewToggle,
  worldPx3d,
  clickAtWorld3d,
  type Pt,
  type RtsLabel,
} from './user-helpers';

/**
 * The default RTS view: 3D (three.js, `data-renderer="rts-webgl"`). The suite's storage state pins the 2D view for every other RTS spec; this
 * one clears that pin, so a new user's first visit is what runs. Everything is aimed with the renderer's own read-only projection
 * (`root.__rts3d.toViewport`, see `worldPx3d` in user-helpers.ts) and done with the mouse and keyboard. `window.__dc` and `__rts3d` are only read.
 *
 * Positions of units after a move order: no probe gives live positions (`__dc.state()` holds the journal's snapshot, written once a game minute),
 * so "the units arrived" is read the way a player reads it: a box drag around the target selects every unit that stands in it.
 * Swiftshader (software WebGL) draws 5 to 15 fps here, so waits are generous.
 */
test.use({ storageState: rtsStorage({ view: null }), actionTimeout: 45_000, screenshot: 'off' });
test.describe.configure({ timeout: 240_000 });

const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];
const SETUP: Record<RtsLabel, { supply: string; hall: string }> = {
  RealmCraft: { supply: 'Granary', hall: 'Crown Hall' },
  OutpostCraft: { supply: 'Conduit Spire', hall: 'Anchor Platform' },
};

/** Console errors and uncaught exceptions of the page, collected from the start. */
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });
  return errors;
}

/** Click the ground under a unit and a little above it (the sprite stands up), until something is selected. */
async function selectWorkerByClick(page: Page, at: readonly [number, number]) {
  for (const dy of [0, -0.35, -0.7, 0.3, -1.0]) {
    await clickAtWorld3d(page, [at[0], at[1] + dy]);
    await page.waitForTimeout(150);
    if ((await selectionOf(page)).length > 0) return;
  }
}

/** A screen rectangle that holds the standing sprites of a world rectangle (tiles): the box a player drags. */
async function boxAround(page: Page, min: readonly [number, number], max: readonly [number, number], pad = 1): Promise<[Pt, Pt]> {
  const pts = await Promise.all([
    worldPx3d(page, [min[0] - pad, min[1] - pad - 1.4]),
    worldPx3d(page, [max[0] + pad, min[1] - pad - 1.4]),
    worldPx3d(page, [min[0] - pad, max[1] + pad]),
    worldPx3d(page, [max[0] + pad, max[1] + pad]),
  ]);
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return [{ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) }];
}

const minimapCanvas = (page: Page) => page.locator('canvas[aria-label^="Minimap of the whole map"]');

for (const label of RULESETS) {
  test.describe(`rts 3d: ${label}`, () => {
    test('the default view is 3D; the toggle switches to 2D and back, and the choice survives a reload', async ({ page }) => {
      const errors = watchErrors(page);
      await openRts(page, label);
      await startSkirmish(page);
      expect(await rtsRenderer(page), 'a new user gets the 3D renderer').toBe('rts-webgl');
      await expect(page.getByTestId('rts-battlefield').locator('canvas').first()).toBeVisible();
      await expect(viewToggle(page)).toHaveText('2D'); // it shows the mode it switches to
      expect(await page.evaluate(() => localStorage.getItem('dc:rts-view'))).toBeNull(); // the default is not written

      await pointerClick(page, viewToggle(page));
      await expect.poll(() => rtsRenderer(page)).toBe('rts-canvas');
      expect(await page.evaluate(() => localStorage.getItem('dc:rts-view'))).toBe('2d');
      await expect(viewToggle(page)).toHaveText('3D');
      // the 2D view is a working game: its pixel maths aims at a worker
      const w = (await startLayout(page)).find((e) => e.kind === 'unit')!;
      await clickAtWorld(page, [w.x, w.y - 0.5]);
      await expect.poll(async () => (await selectionOf(page)).length).toBeGreaterThan(0);

      await page.reload();
      await expect.poll(() => rtsRenderer(page), { timeout: 60_000 }).toBe('rts-canvas');
      await pointerClick(page, viewToggle(page));
      await expect.poll(() => rtsRenderer(page)).toBe('rts-webgl');
      expect(await page.evaluate(() => localStorage.getItem('dc:rts-view'))).toBe('3d');
      await page.reload();
      await expect.poll(() => rtsRenderer(page), { timeout: 60_000 }).toBe('rts-webgl');
      expect(errors, 'no console errors or exceptions').toEqual([]);
    });

    test('?view=2d overrides the saved choice, ?view=3d too, and neither is saved', async ({ page, browser }) => {
      await page.goto('/?view=2d');
      await page.getByRole('button', { name: label, exact: true }).click();
      await expect(page.getByRole('region', { name: `${label} control surface` })).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => rtsRenderer(page), { timeout: 30_000 }).toBe('rts-canvas');
      expect(await page.evaluate(() => localStorage.getItem('dc:rts-view'))).toBeNull();
      // a saved 2D choice, then ?view=3d
      const ctx = await browser.newContext({ storageState: rtsStorage({ view: '2d' }) });
      const p2 = await ctx.newPage();
      await p2.goto('/?view=3d');
      await p2.getByRole('button', { name: label, exact: true }).click();
      await expect(p2.getByRole('region', { name: `${label} control surface` })).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => rtsRenderer(p2), { timeout: 30_000 }).toBe('rts-webgl');
      await ctx.close();
    });

    test('real input in 3D: click-select, box-select, move order, build, minimap, wheel zoom, pan buttons', async ({ page }) => {
      test.setTimeout(420_000);
      const errors = watchErrors(page);
      const s = SETUP[label];
      await openRts(page, label);
      await startSkirmish(page, { computers: '0' });
      expect(await rtsRenderer(page)).toBe('rts-webgl');
      const layout = await startLayout(page);
      const workers = layout.filter((e) => e.kind === 'unit');
      const hall = layout.find((e) => e.kind === 'building')!;
      expect(workers.length).toBeGreaterThan(1);
      await page.screenshot({ path: `.tmp/vis-w6/${label}-0-start.png`, timeout: 60_000 });

      // click-select one worker
      await selectWorkerByClick(page, [workers[0]!.x, workers[0]!.y]);
      await expect.poll(async () => (await selectionOf(page)).length, { message: 'a click on a worker selects it' }).toBe(1);
      await expect(page.getByTestId('rts-battlefield')).toHaveAttribute('data-selected-ids', /\w/);

      // click on bare ground deselects
      await clickAt(page, await worldPx3d(page, [hall.x - 6, hall.y + 6]));
      await expect.poll(async () => (await selectionOf(page)).length).toBe(0);

      // box-select every worker
      const xs = workers.map((w) => w.x);
      const ys = workers.map((w) => w.y);
      const [a, b] = await boxAround(page, [Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]);
      await dragBox(page, a, b);
      await expect.poll(async () => (await selectionOf(page)).length, { message: 'a box around the workers selects all of them' }).toBe(workers.length);
      await page.screenshot({ path: `.tmp/vis-w6/${label}-1-box.png`, timeout: 60_000 });

      // right-click move: the workers end up around the target
      const target: [number, number] = [hall.x - 4, hall.y + 3];
      const tp = await worldPx3d(page, target);
      const box = (await rtsMap(page).boundingBox())!;
      expect(tp.x > box.x + 40 && tp.x < box.x + box.width - 40 && tp.y > box.y + 40 && tp.y < box.y + box.height - 40, 'the target is on screen').toBe(true);
      await clickAt(page, tp, 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('move');
      expect((await lastResult(page))?.ok).toBe(true);
      await setSpeedByClick(page, '4×');
      await expect
        .poll(
          async () => {
            const [p, q] = await boxAround(page, [target[0] - 1.5, target[1] - 1.5], [target[0] + 1.5, target[1] + 1.5], 1.5);
            await clickAt(page, await worldPx3d(page, [hall.x - 7, hall.y + 8])); // deselect first
            await dragBox(page, p, q);
            return (await selectionOf(page)).length;
          },
          { timeout: 90_000, intervals: [1500], message: 'every worker stands at the target after the move order' },
        )
        .toBe(workers.length);
      await setSpeedByClick(page, '1×');
      await page.screenshot({ path: `.tmp/vis-w6/${label}-2-moved.png`, timeout: 60_000 });

      // build through the Build menu: a worker from the Units list, Build…, the supply building, the ghost, a click
      await openDrawer(page, 'Units');
      const entities = page.getByRole('listbox', { name: 'Entities' });
      await pointerClick(page, entities.getByRole('option', { name: /^(Serf|Fabricator) \d+/ }).first());
      const buildings0 = (await rtsProbe(page)).players[0]!.buildings;
      await pointerClick(page, cardButton(page, 'Build…'));
      await pointerClick(page, cardButton(page, new RegExp(`^Build ${s.supply}`)));
      const spot = await findBuildSpot(page, [hall.x, hall.y], 9, [], worldPx3d);
      await expect(page.getByTestId('rts-battlefield')).toHaveAttribute('data-placing', /\w/);
      await expect(page.getByTestId('rts-battlefield')).toHaveAttribute('data-placement-valid', 'true');
      await page.screenshot({ path: `.tmp/vis-w6/${label}-3-ghost.png`, timeout: 60_000 });
      await page.mouse.click(spot.x, spot.y);
      await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
      await setSpeedByClick(page, '4×');
      await expect.poll(async () => (await rtsProbe(page)).players[0]!.buildings, { timeout: 120_000, intervals: [1000], message: `the ${s.supply} appears` }).toBe(buildings0 + 1);
      await setSpeedByClick(page, '1×');
      await page.screenshot({ path: `.tmp/vis-w6/${label}-4-built.png`, timeout: 60_000 });

      // the pan buttons move the camera, "Base" brings it home
      await pointerClick(page, page.getByRole('button', { name: 'Centre on my base', exact: true }));
      await page.waitForTimeout(500);
      const camHome = await cameraOf(page); // "Base" is idempotent: pressing it again after a pan comes back here
      const c0 = camHome;
      await pointerClick(page, page.getByRole('button', { name: 'Pan right', exact: true }));
      await expect.poll(async () => (await cameraOf(page)).x, { message: 'Pan right moves the camera east' }).toBeGreaterThan(c0.x + 0.5);
      await pointerClick(page, page.getByRole('button', { name: 'Pan down', exact: true }));
      await expect.poll(async () => (await cameraOf(page)).y).toBeGreaterThan(c0.y + 0.5);
      await pointerClick(page, page.getByRole('button', { name: 'Centre on my base', exact: true }));
      await expect.poll(async () => Math.hypot((await cameraOf(page)).x - camHome.x, (await cameraOf(page)).y - camHome.y)).toBeLessThan(0.6);

      // wheel zoom over the map: in, then out
      const mc = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await page.mouse.move(mc.x, mc.y);
      const z0 = (await cameraOf(page)).zoom;
      await page.mouse.wheel(0, -300);
      await expect.poll(async () => (await cameraOf(page)).zoom, { message: 'wheel up zooms in' }).toBeGreaterThan(z0 + 0.05);
      const z1 = (await cameraOf(page)).zoom;
      await page.mouse.wheel(0, 600);
      await expect.poll(async () => (await cameraOf(page)).zoom, { message: 'wheel down zooms out' }).toBeLessThan(z1 - 0.05);
      // picking is still exact after the zoom: the projection and its inverse agree
      const probePx = await worldPx3d(page, [hall.x, hall.y]);
      const back = await pxToWorld3d(page, probePx);
      expect(Math.hypot(back[0] - hall.x, back[1] - hall.y), 'toWorld(toViewport(p)) = p').toBeLessThan(0.25);

      // minimap click jumps the camera
      // zoomed far out the whole map fits and the camera is held at its centre, so come back to the start zoom first
      for (let i = 0; i < 8 && (await cameraOf(page)).zoom < camHome.zoom - 0.01; i++) await pointerClick(page, page.getByRole('button', { name: 'Zoom in', exact: true }));
      await pointerClick(page, page.getByRole('button', { name: 'Centre on my base', exact: true }));
      await expect.poll(async () => Math.hypot((await cameraOf(page)).x - camHome.x, (await cameraOf(page)).y - camHome.y)).toBeLessThan(1);
      const mini = minimapCanvas(page);
      await expect(mini).toBeVisible();
      const mb = (await mini.boundingBox())!;
      const before = await cameraOf(page);
      for (const [fx, fy] of [[0.85, 0.85], [0.15, 0.15], [0.5, 0.5]] as const) {
        await clickAt(page, { x: mb.x + mb.width * fx, y: mb.y + mb.height * fy });
        await page.waitForTimeout(400);
        const now = await cameraOf(page);
        if (Math.hypot(now.x - before.x, now.y - before.y) > 3) break;
      }
      const after = await cameraOf(page);
      expect(Math.hypot(after.x - before.x, after.y - before.y), 'a click on the minimap moves the camera').toBeGreaterThan(3);
      await page.screenshot({ path: `.tmp/vis-w6/${label}-5-minimap.png`, timeout: 60_000 });

      expect(errors, 'no console errors or exceptions').toEqual([]);
    });
  });
}

// ------------------------------------------------------------------------------------------------------------------ no WebGL
test.describe('rts 3d: no WebGL', () => {
  for (const label of RULESETS) {
    test(`${label}: with WebGL refused, the 2D renderer draws and the game plays`, async ({ page }) => {
      const errors = watchErrors(page);
      // a browser without WebGL: every webgl context request returns null (what `canvas.getContext` does when it cannot make one)
      await page.addInitScript(() => {
        const real = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
          if (/webgl/i.test(type)) return null;
          return (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
        } as typeof real;
      });
      await openRts(page, label);
      await startSkirmish(page);
      expect(await rtsRenderer(page), 'falls back to the 2D canvas').toBe('rts-canvas');
      await expect(viewToggle(page), 'with no WebGL there is no 2D/3D switch to press').toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem('dc:rts-view')), 'the fallback is not saved as a preference').toBeNull();
      // and it is a working game: the 2D pixel maths aims at a worker and a move order is accepted
      const layout = await startLayout(page);
      const w = layout.find((e) => e.kind === 'unit')!;
      const hall = layout.find((e) => e.kind === 'building')!;
      await clickAtWorld(page, [w.x, w.y - 0.5]);
      await expect.poll(async () => (await selectionOf(page)).length).toBeGreaterThan(0);
      await clickAtWorld(page, [hall.x - 4, hall.y - 2], 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('move');
      expect((await lastResult(page))?.ok).toBe(true);
      expect(errors.filter((e) => !/WebGL|webgl/i.test(e)), 'no other console errors').toEqual([]);
    });
  }
});
