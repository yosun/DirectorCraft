import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * FilmCraft user tasks (production-bar 4.1, tasks 1 to 9). Real pointer and keyboard input only; controls are found by
 * visible text, role or label. window.__dc is read for assertions only: nothing here dispatches, selects, sets time or places.
 * Run: e2e/task-film.playwright.config.ts (own ports 4003 dev / 4013 production build, own dist .tmp/s3-dist).
 */
type Pt = { x: number; y: number };
type Cue = { id: string; time: number; x: number; y: number };
interface Probe {
  selection(): string[];
  hash(): string;
  stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number };
  shotCues(id: string): Cue[];
  shotPositionAt(id: string, t: number): Pt;
  stageRendered(id: string): { x: number; y: number; t: number } | null;
  stageReady(): boolean;
  filmPlayer(): { playing: boolean; time: number; looping: boolean };
  filmCamera(): { azimuth: number; polar: number; radius: number; targetX: number; targetZ: number; director: { visible: boolean; corner: string } };
  groups(): Record<string, string[]>;
  state(): { entities: Record<string, { label?: string }> };
}
const read = <T,>(page: Page, f: (p: Probe) => T): Promise<T> => page.evaluate((src) => new Function('p', `return (${src})(p)`)((window as unknown as { __dc: Probe }).__dc) as T, f.toString());
const cuesOf = (page: Page, id: string) => page.evaluate((i) => (window as unknown as { __dc: Probe }).__dc.shotCues(i), id);
const hashOf = (page: Page) => read(page, (p) => p.hash());
const selection = (page: Page) => read(page, (p) => p.selection());
const GRID = (n: number) => Math.abs(n * 20 - Math.round(n * 20)) < 1e-6;

const map = (page: Page) => page.getByRole('group', { name: /^FilmCraft map/ });
const commands = (page: Page) => page.getByLabel('Commands', { exact: true });
const toolbarUndo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).first();
const toolbarRedo = (page: Page) => page.getByRole('button', { name: 'Redo', exact: true });
const panel = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

async function openFilm(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'FilmCraft' }).click();
  await expect(map(page)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dc?: Probe }).__dc?.stageReady?.() ?? false), { timeout: 40_000 }).toBe(true);
  await expect(page.getByText(/^Mark B/)).toBeVisible();
}

/** A spot on the floor as a fraction of the map box (1440x900: P1..P4 are clear of the marks, the performers and the director inset). */
const SPOT = { P1: [0.62, 0.55], P2: [0.25, 0.62], P3: [0.5, 0.4], P4: [0.12, 0.3], P5: [0.4, 0.6] } as const;
async function spot(page: Page, name: keyof typeof SPOT) {
  const b = (await map(page).boundingBox())!;
  const [fx, fy] = SPOT[name];
  return { x: b.x + b.width * fx, y: b.y + b.height * fy };
}
async function clickSpot(page: Page, name: keyof typeof SPOT, button: 'left' | 'right' = 'left') {
  const p = await spot(page, name);
  await page.mouse.click(p.x, p.y, { button });
}
async function hoverSpot(page: Page, name: keyof typeof SPOT) {
  const p = await spot(page, name);
  await page.mouse.move(p.x, p.y, { steps: 3 });
}
const centerOf = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const nameLabel = (page: Page, name: string) => map(page).getByText(name, { exact: true });

/** Click a performer's body (it stands below its name label). */
async function selectPerformer(page: Page, name: string, id: string, shift = false) {
  for (const dy of [45, 60, 75, 90, 30, 105]) {
    const l = await centerOf(nameLabel(page, name));
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.click(l.x, l.y + dy);
    if (shift) await page.keyboard.up('Shift');
    if ((await selection(page)).includes(id)) return;
  }
  throw new Error(`could not click-select ${name}`);
}
async function drag(page: Page, a: Pt, b: Pt) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}
/** Box-select the three performers around mark A (Ada, Bo, Cy). */
async function boxSelectGroup(page: Page) {
  const ls = await Promise.all(['Ada', 'Bo', 'Cy'].map((n) => centerOf(nameLabel(page, n))));
  const x0 = Math.min(...ls.map((l) => l.x)) - 45;
  const x1 = Math.max(...ls.map((l) => l.x)) + 45;
  const y0 = Math.min(...ls.map((l) => l.y)) - 35;
  const y1 = Math.max(...ls.map((l) => l.y)) + 90;
  await drag(page, { x: x0, y: y0 }, { x: x1, y: y1 });
  expect((await selection(page)).sort()).toEqual(['perf-1', 'perf-2', 'perf-3']);
}
async function boxSelectEveryone(page: Page) {
  const b = (await map(page).boundingBox())!;
  await drag(page, { x: b.x + 4, y: b.y + 4 }, { x: b.x + b.width - 4, y: b.y + b.height - 4 });
}
const endOf = async (page: Page, id: string) => (await cuesOf(page, id)).at(-1)!;
async function focusSurface(page: Page) {
  await page.getByRole('region', { name: 'FilmCraft control surface' }).focus();
}
const openTimeline = async (page: Page) => {
  await page.getByRole('button', { name: 'Timeline', exact: true }).click();
  await expect(page.getByLabel('Playhead (s)')).toBeVisible();
};
const setPlayhead = async (page: Page, t: number) => {
  const f = page.getByLabel('Playhead (s)');
  await f.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(String(t));
  await page.keyboard.press('Tab');
};

test.describe('FilmCraft user tasks', () => {
  test('1. select one, several or everyone; save a group with Ctrl+1 and recall it with 1', async ({ page }) => {
    await openFilm(page);
    await selectPerformer(page, 'Ada', 'perf-1');
    expect(await selection(page)).toEqual(['perf-1']);
    await selectPerformer(page, 'Bo', 'perf-2', true);
    expect((await selection(page)).sort()).toEqual(['perf-1', 'perf-2']);
    await page.keyboard.press('Control+1');
    expect(await read(page, (p) => p.groups())).toMatchObject({ '1': expect.arrayContaining(['perf-1', 'perf-2']) });
    await boxSelectEveryone(page);
    expect((await selection(page)).sort()).toEqual(['perf-1', 'perf-2', 'perf-3', 'perf-4']);
    await boxSelectGroup(page);
    expect(await selection(page)).toHaveLength(3);
    const b = (await map(page).boundingBox())!;
    await page.mouse.click(b.x + 30, b.y + 30); // empty floor clears
    expect(await selection(page)).toEqual([]);
    await page.keyboard.press('1');
    expect((await selection(page)).sort()).toEqual(['perf-1', 'perf-2']);
  });

  test('2. send the selection to any floor point by Move to… and click, by right-click, or to a mark; a destination marker shows first', async ({ page }) => {
    await openFilm(page);
    await boxSelectGroup(page);
    // Move to… then click: the marker previews the point before the click
    await commands(page).getByRole('button', { name: /^Move to/ }).click();
    await hoverSpot(page, 'P1');
    const marker = page.getByText(/^Move: \(-?[\d.]+, -?[\d.]+\)$/);
    await expect(marker).toBeVisible();
    const seen = /\((-?[\d.]+), (-?[\d.]+)\)/.exec((await marker.textContent())!)!;
    await clickSpot(page, 'P1');
    const ends = await Promise.all(['perf-1', 'perf-2', 'perf-3'].map((id) => endOf(page, id)));
    const mean = { x: ends.reduce((s, c) => s + c.x, 0) / 3, y: ends.reduce((s, c) => s + c.y, 0) / 3 };
    expect(Math.abs(mean.x - Number(seen[1]))).toBeLessThan(0.11);
    expect(Math.abs(mean.y - Number(seen[2]))).toBeLessThan(0.11);
    for (const e of ends) expect(e.time).toBe(4);
    // the queue row names the point (on the 0.05 grid), not a mark
    const row = page.getByText(/^Move Ada, Bo, Cy to \(-?[\d.]+, -?[\d.]+\)$/);
    await expect(row).toBeVisible();
    const sent = /\((-?[\d.]+), (-?[\d.]+)\)/.exec((await row.textContent())!)!;
    expect(GRID(Number(sent[1])) && GRID(Number(sent[2]))).toBe(true);

    // right-click sends the selection to another point
    await selectPerformer(page, 'Ada', 'perf-1');
    await hoverSpot(page, 'P2');
    await expect(page.getByText(/^Send here: \(/)).toBeVisible();
    await clickSpot(page, 'P2', 'right');
    const ada = await endOf(page, 'perf-1');
    expect(GRID(ada.x) && GRID(ada.y)).toBe(true);
    expect(ada.x).not.toBeCloseTo(ends[0]!.x, 1);

    // marks A, B and C stay presets: the end cue is exactly the mark's position for one performer
    await commands(page).getByRole('button', { name: /^Move to/ }).click();
    const mb = await centerOf(page.getByText(/^Mark B/));
    await page.mouse.click(mb.x, mb.y);
    expect(await endOf(page, 'perf-1')).toMatchObject({ x: 8, y: -4, time: 4 });
  });

  test('3. set the move duration before issuing and the shot length (1 to 60 s)', async ({ page }) => {
    await openFilm(page);
    await selectPerformer(page, 'Ada', 'perf-1');
    await commands(page).getByRole('button', { name: 'Options' }).first().click();
    await page.getByLabel(/^Move duration/).fill('2');
    await page.keyboard.press('Escape');
    await clickSpot(page, 'P1', 'right');
    expect(await endOf(page, 'perf-1')).toMatchObject({ time: 2 });

    const shot = panel(page, 'Shot');
    await shot.getByLabel('Shot length (s)').fill('8');
    await shot.getByRole('button', { name: 'Set length' }).click();
    await expect(shot).toContainText('The shot is 8 s long');
    await openTimeline(page);
    await expect(page.getByLabel('Playhead (s)')).toHaveAttribute('max', '8');
    // out of range and below an existing cue are refused in plain words
    await shot.getByLabel('Shot length (s)').fill('61');
    await shot.getByRole('button', { name: 'Set length' }).click();
    await expect(shot.getByRole('alert')).toContainText('between 1s and 60s');
    await shot.getByLabel('Shot length (s)').fill('1');
    await shot.getByRole('button', { name: 'Set length' }).click();
    await expect(shot.getByRole('alert')).toContainText('has a cue at 2s');
    await shot.getByLabel('Shot length (s)').fill('3');
    await shot.getByRole('button', { name: 'Set length' }).click();
    await expect(shot).toContainText('The shot is 3 s long');
  });

  test('4. add, rename and remove a performer from the Build palette and the Commands; every performer can be found', async ({ page }) => {
    await openFilm(page);
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search archetypes' }).fill('perf');
    await page.getByRole('button', { name: /^Performer/ }).click();
    await page.getByLabel(/^Name/).fill('Eve');
    await hoverSpot(page, 'P3');
    await expect(page.getByText(/^Place here \(/)).toBeVisible();
    await clickSpot(page, 'P3');
    await expect(nameLabel(page, 'Eve')).toBeVisible();
    const eve = (await selection(page))[0]!;
    expect(eve).toMatch(/:performer$/);
    expect(await cuesOf(page, eve)).toHaveLength(1);

    // rename through the Commands form
    await commands(page).getByRole('button', { name: /^Rename performer/ }).click();
    await page.getByLabel(/^New name/).fill('Eva');
    await page.getByRole('button', { name: 'Run Rename performer' }).click();
    await expect(nameLabel(page, 'Eva')).toBeVisible();
    await expect(nameLabel(page, 'Eve')).toHaveCount(0);

    // remove, then undo brings her back with the same id
    await commands(page).getByRole('button', { name: /^Remove performer/ }).click();
    await expect(page.getByText(/^Remove Eva from the stage\? Undo brings them back/)).toBeVisible(); // asks first (RA1 L-10)
    await expect(nameLabel(page, 'Eva')).toBeVisible(); // nothing removed until the form's Run button
    await page.getByRole('button', { name: 'Run Remove performer' }).click();
    await expect(nameLabel(page, 'Eva')).toHaveCount(0);
    expect(await read(page, (p) => Object.keys(p.state().entities))).not.toContain(eve);
    await toolbarUndo(page).click();
    await expect(nameLabel(page, 'Eva')).toBeVisible();
    expect(await read(page, (p) => Object.keys(p.state().entities))).toContain(eve);

    // zoom the camera in until someone is off screen, then Show all performers frames everybody
    for (let i = 0; i < 7; i++) await panel(page, 'Camera').getByRole('button', { name: 'Zoom in' }).click();
    await panel(page, 'Camera').getByRole('button', { name: 'Show all performers' }).click();
    const box = (await map(page).boundingBox())!;
    for (const n of ['Ada', 'Bo', 'Cy', 'Dee (extra)', 'Eva']) {
      // labels follow the camera on the next frame (slow under software GL), so wait for them to settle inside the map
      await expect(nameLabel(page, n)).toBeVisible();
      await expect
        .poll(async () => {
          const c = await centerOf(nameLabel(page, n));
          return c.x > box.x && c.x < box.x + box.width && c.y > box.y && c.y < box.y + box.height;
        }, { message: `${n} is inside the map after Show all performers`, timeout: 8000 })
        .toBe(true);
    }
  });

  test('5. multi-waypoint paths: add at the playhead, delete a middle waypoint, move one in space and time, drag its dot', async ({ page }) => {
    await openFilm(page);
    await selectPerformer(page, 'Ada', 'perf-1');
    await clickSpot(page, 'P1', 'right'); // path 0 to 4 s
    await openTimeline(page);
    const addAt = async (t: number, at: keyof typeof SPOT) => {
      await setPlayhead(page, t);
      await panel(page, 'Waypoints').getByRole('button', { name: 'Add waypoint at playhead' }).click();
      await clickSpot(page, at);
    };
    await addAt(2, 'P2');
    await addAt(3, 'P3');
    expect((await cuesOf(page, 'perf-1')).map((c) => c.time)).toEqual([0, 2, 3, 4]);

    const way = panel(page, 'Waypoints');
    // the start and end cannot be deleted (disabled with the reason on the control)
    await expect(way.getByRole('group', { name: 'Ada Start' }).getByRole('button', { name: 'Delete' })).toBeDisabled();
    await expect(way.getByRole('group', { name: 'Ada End' }).getByRole('button', { name: 'Delete' })).toBeDisabled();
    // move waypoint 1 in space and time
    const w1 = way.getByRole('group', { name: 'Ada Waypoint 1' });
    await w1.getByLabel('Ada Waypoint 1 x').fill('3');
    await w1.getByLabel('Ada Waypoint 1 y').fill('1.5');
    await w1.getByLabel('Ada Waypoint 1 time (s)').fill('2.5');
    await w1.getByRole('button', { name: 'Apply' }).click();
    expect((await cuesOf(page, 'perf-1'))[1]).toMatchObject({ time: 2.5, x: 3, y: 1.5 });
    // a time on top of another cue is refused in plain words, nothing changes
    const before = await hashOf(page);
    await w1.getByLabel('Ada Waypoint 1 time (s)').fill('3');
    await w1.getByRole('button', { name: 'Apply' }).click();
    await expect(way.getByRole('alert')).toContainText('already has a cue');
    expect(await hashOf(page)).toBe(before);

    // drag the waypoint dot on the stage to another floor point: one command on drop
    const dot = map(page).getByRole('button', { name: /^Ada waypoint 2/ });
    const from = await centerOf(dot);
    const accepted = await read(page, (p) => p.stats().commandsAccepted);
    const to = await spot(page, 'P4');
    await drag(page, from, to);
    const moved = (await cuesOf(page, 'perf-1'))[2]!;
    expect(GRID(moved.x) && GRID(moved.y)).toBe(true);
    expect(moved.time).toBe(3);
    expect(await read(page, (p) => p.stats().commandsAccepted)).toBe(accepted + 1);
    // keyboard: arrow keys nudge a focused dot, Delete removes it
    await dot.focus();
    await page.keyboard.press('Delete');
    expect((await cuesOf(page, 'perf-1')).map((c) => c.time)).toEqual([0, 2.5, 4]);
    // the middle waypoint can be deleted from the panel too, and undo brings it back
    await w1.getByRole('button', { name: 'Delete' }).click();
    expect((await cuesOf(page, 'perf-1')).map((c) => c.time)).toEqual([0, 4]);
    await toolbarUndo(page).click();
    expect((await cuesOf(page, 'perf-1')).map((c) => c.time)).toEqual([0, 2.5, 4]);

    // a whole group gets a waypoint at the playhead and keeps its formation
    await boxSelectGroup(page);
    await setPlayhead(page, 1);
    await panel(page, 'Waypoints').getByRole('button', { name: 'Add waypoint at playhead' }).click();
    await clickSpot(page, 'P5');
    for (const id of ['perf-2', 'perf-3']) expect((await cuesOf(page, id)).some((c) => c.time === 1)).toBe(true);
  });

  test('6. play, pause, loop, step and scrub; viewport and timeline agree on the time', async ({ page }) => {
    await openFilm(page);
    await boxSelectGroup(page);
    await clickSpot(page, 'P1', 'right');
    await openTimeline(page);
    const player = page.getByRole('group', { name: 'Scene player' });
    await player.getByRole('button', { name: 'Play shot' }).click();
    await expect.poll(() => read(page, (p) => p.filmPlayer().playing)).toBe(true);
    await expect.poll(() => read(page, (p) => p.filmPlayer().time)).toBeGreaterThan(0.3);
    await player.getByRole('button', { name: 'Pause' }).click();
    const t = await read(page, (p) => p.filmPlayer().time);
    await page.waitForTimeout(500);
    expect(await read(page, (p) => p.filmPlayer().time)).toBe(t);
    expect(await read(page, (p) => p.filmPlayer().playing)).toBe(false);

    // step and scrub: the transport, the timeline playhead and the drawn position are one time
    await player.getByRole('button', { name: /^Step forward/ }).click();
    const agree = async () => {
      const head = Number(await page.getByLabel('Playhead (s)').inputValue());
      const shown = Number((/([\d.]+)s \//.exec((await player.textContent()) ?? '') ?? [])[1]);
      expect(Math.abs(head - shown)).toBeLessThan(0.011);
      // the stage draws on its next frame (slow under software GL): wait for it to catch up
      await expect.poll(async () => Math.abs(((await read(page, (p) => p.stageRendered('perf-1')))?.t ?? 99) - head), { timeout: 8000 }).toBeLessThan(0.06);
      const drawn = (await read(page, (p) => p.stageRendered('perf-1')))!;
      const model = await page.evaluate((h) => (window as unknown as { __dc: Probe }).__dc.shotPositionAt('perf-1', h), head);
      expect(Math.abs(drawn.x - model.x)).toBeLessThan(0.3);
      return head;
    };
    const h1 = await agree();
    await player.getByRole('slider', { name: 'Scrub the shot' }).focus();
    await page.keyboard.press('End');
    expect(await agree()).toBe(4);
    await page.keyboard.press('Home');
    expect(await agree()).toBe(0);
    await player.getByRole('button', { name: /^Step forward/ }).click();
    await player.getByRole('button', { name: /^Step forward/ }).click();
    expect(await agree()).toBeCloseTo(0.2, 5);
    await player.getByRole('button', { name: /^Step back/ }).click();
    expect(await agree()).toBeCloseTo(0.1, 5);
    expect(h1).toBeGreaterThan(0);

    // loop: with Loop on the shot keeps playing past its 4 s end
    const loop = player.getByRole('button', { name: 'Loop' });
    await loop.click();
    await expect(loop).toHaveAttribute('aria-pressed', 'true');
    await player.getByRole('slider', { name: 'Scrub the shot' }).focus();
    await page.keyboard.press('End');
    await player.getByRole('button', { name: 'Play shot' }).click(); // from the end Play restarts at 0
    await expect.poll(() => read(page, (p) => p.filmPlayer().time)).toBeLessThan(1);
    await expect.poll(() => read(page, (p) => p.filmPlayer().looping)).toBe(true);
    await page.waitForTimeout(4500); // longer than the 4 s shot: it must still be playing
    expect(await read(page, (p) => p.filmPlayer().playing)).toBe(true);
    await player.getByRole('button', { name: 'Pause' }).click();
    await loop.click();
    await expect(loop).toHaveAttribute('aria-pressed', 'false');
  });

  test('7. camera: orbit, pan, zoom (buttons, wheel, middle-drag), reset view, hide and move the director inset', async ({ page }) => {
    await openFilm(page);
    const cam = panel(page, 'Camera');
    const start = await read(page, (p) => p.filmCamera());
    await cam.getByRole('button', { name: 'Orbit right' }).click();
    await cam.getByRole('button', { name: 'Tilt up' }).click();
    const o = await read(page, (p) => p.filmCamera());
    expect(o.azimuth).toBeGreaterThan(start.azimuth);
    expect(o.polar).toBeLessThan(start.polar);
    await cam.getByRole('button', { name: 'Pan left' }).click();
    expect((await read(page, (p) => p.filmCamera())).targetX).not.toBe(start.targetX);
    await cam.getByRole('button', { name: 'Zoom in' }).click();
    expect((await read(page, (p) => p.filmCamera())).radius).toBeLessThan(start.radius);
    // wheel zoom out and middle-drag orbit over the stage
    const b = (await map(page).boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    const r0 = (await read(page, (p) => p.filmCamera())).radius;
    await page.mouse.wheel(0, 300);
    await expect.poll(async () => (await read(page, (p) => p.filmCamera())).radius).toBeGreaterThan(r0);
    const a0 = (await read(page, (p) => p.filmCamera())).azimuth;
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(b.x + b.width / 2 + 80, b.y + b.height / 2, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    expect((await read(page, (p) => p.filmCamera())).azimuth).not.toBe(a0);
    await cam.getByRole('button', { name: 'Reset view' }).click();
    expect(await read(page, (p) => p.filmCamera())).toMatchObject({ azimuth: start.azimuth, polar: start.polar, radius: start.radius, targetX: start.targetX });

    // director inset: hide, show, move to the next corner
    await expect(page.getByText('Director camera', { exact: true })).toBeVisible();
    await cam.getByRole('button', { name: 'Hide director camera' }).click();
    await expect(page.getByText('Director camera', { exact: true })).toHaveCount(0);
    expect((await read(page, (p) => p.filmCamera())).director.visible).toBe(false);
    await cam.getByRole('button', { name: 'Show director camera' }).click();
    await expect(page.getByText('Director camera', { exact: true })).toBeVisible();
    const corner = (await read(page, (p) => p.filmCamera())).director.corner;
    await cam.getByRole('button', { name: 'Move director camera' }).click();
    expect((await read(page, (p) => p.filmCamera())).director.corner).not.toBe(corner);
    // the camera never authors anything
    expect(await read(page, (p) => p.stats().commandsAccepted)).toBe(0);
  });

  test('8. every edit undoes and redoes; undo, redo, undo returns the same authored hash', async ({ page }) => {
    await openFilm(page);
    const edits: { name: string; run: () => Promise<void> }[] = [
      { name: 'move to a free point', run: async () => (await selectPerformer(page, 'Ada', 'perf-1'), await clickSpot(page, 'P1', 'right')) },
      {
        name: 'waypoint at the playhead',
        run: async () => {
          await openTimeline(page);
          await setPlayhead(page, 2);
          await panel(page, 'Waypoints').getByRole('button', { name: 'Add waypoint at playhead' }).click();
          await clickSpot(page, 'P2');
        },
      },
      {
        name: 'move a waypoint',
        run: async () => {
          const w1 = panel(page, 'Waypoints').getByRole('group', { name: 'Ada Waypoint 1' });
          await w1.getByLabel('Ada Waypoint 1 x').fill('2');
          await w1.getByLabel('Ada Waypoint 1 y').fill('2');
          await w1.getByRole('button', { name: 'Apply' }).click();
        },
      },
      { name: 'delete a waypoint', run: () => panel(page, 'Waypoints').getByRole('group', { name: 'Ada Waypoint 1' }).getByRole('button', { name: 'Delete' }).click() },
      {
        name: 'shot length',
        run: async () => {
          await panel(page, 'Shot').getByLabel('Shot length (s)').fill('6');
          await panel(page, 'Shot').getByRole('button', { name: 'Set length' }).click();
        },
      },
      {
        name: 'add a performer',
        run: async () => {
          await page.getByRole('button', { name: 'Build', exact: true }).click();
          await page.getByRole('textbox', { name: 'Search archetypes' }).fill('perf');
          await page.getByRole('button', { name: /^Performer/ }).click();
          await clickSpot(page, 'P3');
        },
      },
      {
        name: 'rename a performer',
        run: async () => {
          await selectPerformer(page, 'Dee (extra)', 'perf-4');
          await commands(page).getByRole('button', { name: /^Rename performer/ }).click();
          await page.getByLabel(/^New name/).fill('Zed');
          await page.getByRole('button', { name: 'Run Rename performer' }).click();
        },
      },
      {
        name: 'remove a performer',
        run: async () => {
          await selectPerformer(page, 'Zed', 'perf-4');
          await commands(page).getByRole('button', { name: /^Remove performer/ }).click();
          await page.getByRole('button', { name: 'Run Remove performer' }).click();
        },
      },
    ];
    for (const e of edits) {
      const h0 = await hashOf(page);
      await e.run();
      const h1 = await hashOf(page);
      expect(h1, `${e.name} changed the authored state`).not.toBe(h0);
      await toolbarUndo(page).click();
      expect(await hashOf(page), `${e.name}: undo`).toBe(h0);
      await toolbarRedo(page).click();
      await expect.poll(() => hashOf(page), { message: `${e.name}: redo applies the edit again` }).not.toBe(h0);
      await toolbarUndo(page).click();
      expect(await hashOf(page), `${e.name}: undo, redo, undo`).toBe(h0);
      await toolbarRedo(page).click(); // keep the edit so the next one builds on it
    }
    // Ctrl+Z works from the keyboard too
    const h = await hashOf(page);
    await focusSurface(page);
    await page.keyboard.press('Control+z');
    expect(await hashOf(page)).not.toBe(h);
    await page.keyboard.press('Control+Shift+z');
    expect(await read(page, (p) => p.stats().jobsSubmitted)).toBe(0);
  });

  test('9. reload and continue exactly where I was', async ({ page }) => {
    await openFilm(page);
    await selectPerformer(page, 'Ada', 'perf-1');
    await clickSpot(page, 'P1', 'right');
    await panel(page, 'Shot').getByLabel('Shot length (s)').fill('6');
    await panel(page, 'Shot').getByRole('button', { name: 'Set length' }).click();
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search archetypes' }).fill('perf');
    await page.getByRole('button', { name: /^Performer/ }).click();
    await page.getByLabel(/^Name/).fill('Eve');
    await clickSpot(page, 'P3');
    const cues = await cuesOf(page, 'perf-1');
    const hash = await hashOf(page);
    await page.reload();
    await expect(map(page)).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __dc?: Probe }).__dc?.stageReady?.() ?? false), { timeout: 40_000 }).toBe(true);
    expect(await cuesOf(page, 'perf-1')).toEqual(cues);
    expect(await hashOf(page)).toBe(hash);
    await expect(nameLabel(page, 'Eve')).toBeVisible();
    await expect(panel(page, 'Shot')).toContainText('The shot is 6 s long');
    expect(await read(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
  });
});
