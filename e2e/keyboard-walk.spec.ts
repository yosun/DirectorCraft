import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Keyboard-only walk (production-bar X8, quality check 13, T-424): every task of sections 4.1 (FilmCraft), 4.2 (CrewCraft) and
 * 4.3 (AWSCraft) is done with page.keyboard alone. There is no pointer input and no locator action here (scripts/check-no-driving.mjs fails the file if one appears):
 * a control is reached with Tab / Shift+Tab (`tabTo`), operated with Enter, Space, arrows, typing, Escape and the documented
 * shortcuts (Ctrl+1, 1, Ctrl+Z, Ctrl+Shift+Z). Controls are found by role, label or visible text. `window.__dc` is read only.
 * Page loads (`goto`, `reload`) are the browser's address bar, not input to the app.
 */
interface Probe {
  selection(): string[];
  groups(): Record<string, string[]>;
  hash(): string;
  stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number };
  state(): { entities: Record<string, { label?: string }> };
  [name: string]: any; // domain probes (stageReady, shotCues, crewReport, aws, ...) are read-only reads
}
const read = <T,>(page: Page, f: (p: Probe) => T): Promise<T> => page.evaluate((src) => new Function('p', `return (${src})(p)`)((window as unknown as { __dc: Probe }).__dc) as T, f.toString());
const hashOf = (page: Page) => read(page, (p) => p.hash());
const selection = async (page: Page) => (await read(page, (p) => p.selection())).sort();
const isFocused = (l: Locator) => l.evaluate((el) => el === document.activeElement).catch(() => false);

/** Tab (or Shift+Tab) until the control has focus. Fails after `max` presses: the control is not reachable by keyboard. */
async function tabTo(page: Page, target: Locator, max = 160) {
  await expect(target, 'a control to Tab to must exist exactly once').toHaveCount(1);
  for (let i = 0; i < max; i++) {
    if (await isFocused(target)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`not reachable by Tab within ${max} presses: ${target}`);
}
/** Tab to a button and press Enter. */
async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press('Enter');
}
/** Tab to a text field, replace its content and type. */
async function typeIn(page: Page, field: Locator, text: string) {
  await tabTo(page, field);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}
/** Tab to a native <select> and choose the option whose label starts with `label` by typing it (Chromium changes the value on type-ahead). */
async function choose(page: Page, select: Locator, label: string) {
  await tabTo(page, select);
  await page.keyboard.type(label);
  await expect(select).toHaveValue(await select.locator('option', { hasText: label }).first().getAttribute('value') ?? '');
}
/** Move focus to an entity by name within the Entities list (Up/Down), then run `then` (Enter selects, Space toggles). */
async function entity(page: Page, name: string | RegExp, key: 'Enter' | 'Space') {
  const list = page.getByRole('listbox', { name: 'Entities' });
  await tabTo(page, list.locator('[role=option][tabindex="0"]'));
  const want = list.getByRole('option', { name });
  await expect(want).toHaveCount(1);
  for (let i = 0; i < 80 && !(await isFocused(want)); i++) {
    const rows = await list.getByRole('option').all();
    const idx = await Promise.all(rows.map(isFocused)).then((f) => f.indexOf(true));
    const wantIdx = await want.evaluate((el) => [...el.parentElement!.children].indexOf(el));
    await page.keyboard.press(wantIdx > idx ? 'ArrowDown' : 'ArrowUp');
  }
  expect(await isFocused(want), `${name} is reachable in the Entities list`).toBe(true);
  await page.keyboard.press(key);
}
async function openEntities(page: Page) {
  const toggle = page.getByRole('button', { name: /^Entities \(\d+\)$/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await press(page, toggle);
  await expect(page.getByRole('listbox', { name: 'Entities' })).toBeVisible();
}
const undoBtn = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true }).first();
const redoBtn = (page: Page) => page.getByRole('button', { name: 'Redo', exact: true });
const commands = (page: Page) => page.getByLabel('Commands', { exact: true });
const panel = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const mapGroup = (page: Page, domain: string) => page.getByRole('group', { name: new RegExp(`^${domain} map`) });

/** Page load and domain switch. The switcher buttons are reached with Tab. */
async function open(page: Page, domain: 'FilmCraft' | 'CrewCraft' | 'AWSCraft') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.waitForLoadState('domcontentloaded');
  // First run: the help is a modal dialog that holds Tab until it is dismissed, and "Got it" already has focus (RA1 M-4).
  const got = page.getByRole('button', { name: 'Got it' });
  await got.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  if (await got.isVisible()) {
    expect(await isFocused(got), 'the dialog took focus').toBe(true);
    await page.keyboard.press('Enter');
    await expect(got).toHaveCount(0);
  }
  await press(page, page.getByRole('navigation', { name: 'Domain switcher' }).getByRole('button', { name: domain, exact: true }));
}
/** The inspector's tabs are one tab stop: Tab to the selected one, then arrows to the wanted one. */
async function inspectorTab(page: Page, name: 'Overview' | 'Configuration' | 'Operations' | 'Relationships') {
  const tabs = page.getByRole('tablist', { name: 'Inspector sections' }).getByRole('tab');
  const selected = tabs.and(page.locator('[aria-selected="true"]'));
  await tabTo(page, selected);
  for (let i = 0; i < 4 && (await selected.textContent()) !== name; i++) await page.keyboard.press('ArrowRight');
  await expect(tabs.and(page.getByRole('tab', { name }))).toHaveAttribute('aria-selected', 'true');
}
/** The first-run help is closed from the keyboard (Escape or its button). */
async function closeHelp(page: Page) {
  const got = page.getByRole('button', { name: 'Got it' });
  await got.waitFor({ state: 'visible', timeout: 500 }).catch(() => undefined); // open() already closed the first-run help
  if (await got.isVisible()) await press(page, got);
  await expect(got).toHaveCount(0);
}

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('Keyboard-only: FilmCraft (production-bar 4.1)', () => {
  test('1 select one, several, everyone; save and recall a group', async ({ page }) => {
    await open(page, 'FilmCraft');
    await closeHelp(page);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __dc?: Probe }).__dc?.stageReady?.() ?? false), { timeout: 40_000 }).toBe(true);
    await openEntities(page);
    await entity(page, /^Ada/, 'Enter');
    expect(await selection(page)).toEqual(['perf-1']);
    await entity(page, /^Bo/, 'Space');
    expect(await selection(page)).toEqual(['perf-1', 'perf-2']);
    await page.keyboard.press('Control+1'); // save group 1
    expect((await read(page, (p) => p.groups()))['1']?.slice().sort()).toEqual(['perf-1', 'perf-2']);
    await page.keyboard.press('Control+A'); // everyone
    expect(await selection(page)).toHaveLength(4);
    await entity(page, /^Cy/, 'Enter'); // one performer again
    expect(await selection(page)).toEqual(['perf-3']);
    await page.keyboard.press('1'); // recall group 1
    expect(await selection(page)).toEqual(['perf-1', 'perf-2']);
  });

  async function ready(page: Page) {
    await open(page, 'FilmCraft');
    await closeHelp(page);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __dc?: Probe }).__dc?.stageReady?.() ?? false), { timeout: 40_000 }).toBe(true);
    await openEntities(page);
  }
  const cuesOf = (page: Page, id: string): Promise<{ id: string; time: number; x: number; y: number }[]> => page.evaluate((i) => (window as unknown as { __dc: Probe }).__dc.shotCues(i), id);
  /** Tab to the map, move the crosshair with the arrow keys and press Enter (Shift moves in bigger steps). */
  async function crosshairEnter(page: Page, moves: readonly string[]) {
    await tabTo(page, mapGroup(page, 'FilmCraft'));
    for (const m of moves) await page.keyboard.press(m);
    await page.keyboard.press('Enter');
  }

  test('2 send the selection to a free floor point (card, then crosshair; or crosshair alone) and to a mark (typed shortcut); a destination marker shows first', async ({ page }) => {
    await ready(page);
    await entity(page, /^Ada/, 'Enter');
    await entity(page, /^Bo/, 'Space');
    await entity(page, /^Cy/, 'Space');
    expect(await selection(page)).toEqual(['perf-1', 'perf-2', 'perf-3']);
    // Move to... then the crosshair; the marker names the point before Enter
    await press(page, commands(page).getByRole('button', { name: /^Move to/ }));
    await tabTo(page, mapGroup(page, 'FilmCraft'));
    for (const m of ['Shift+ArrowRight', 'Shift+ArrowDown']) await page.keyboard.press(m);
    await expect(page.getByText(/^Move: (Mark [ABC]|\(-?[\d.]+, -?[\d.]+\))$/), 'a destination marker shows where Enter would send them').toBeVisible();
    await page.keyboard.press('Enter');
    const ends = await Promise.all(['perf-1', 'perf-2', 'perf-3'].map(async (id) => (await cuesOf(page, id)).at(-1)!));
    for (const e of ends) expect(e.time).toBe(4);
    await expect(page.getByText(/^Move Ada, Bo, Cy to (mark [ABC]|\(-?[\d.]+, -?[\d.]+\))$/)).toBeVisible();
    // one performer, crosshair alone (the right-click equivalent)
    await entity(page, /^Ada/, 'Enter');
    const before = (await cuesOf(page, 'perf-1')).at(-1)!;
    await crosshairEnter(page, ['Shift+ArrowLeft', 'Shift+ArrowLeft', 'Shift+ArrowDown', 'Shift+ArrowDown']);
    const after = (await cuesOf(page, 'perf-1')).at(-1)!;
    expect([after.x, after.y]).not.toEqual([before.x, before.y]);
    // a preset mark by the typed command shortcut
    await typeIn(page, page.getByRole('textbox', { name: /Command shortcuts/ }), 'move ada to mark B');
    await page.keyboard.press('Enter');
    expect((await cuesOf(page, 'perf-1')).at(-1)).toMatchObject({ x: 8, y: -4, time: 4 });
  });

  const shotPanel = (page: Page) => panel(page, 'Shot');
  const nameLabel = (page: Page, name: string) => mapGroup(page, 'FilmCraft').getByText(name, { exact: true });
  const openTimeline = async (page: Page) => {
    await press(page, page.getByRole('button', { name: 'Timeline', exact: true }));
    await expect(page.getByLabel('Playhead (s)')).toBeVisible();
  };
  /** Type a playhead time and Tab away to commit it. */
  const setPlayhead = async (page: Page, t: number) => {
    await typeIn(page, page.getByLabel('Playhead (s)'), String(t));
    await page.keyboard.press('Tab');
  };
  const setLength = async (page: Page, seconds: number) => {
    await typeIn(page, shotPanel(page).getByLabel('Shot length (s)'), String(seconds));
    await press(page, shotPanel(page).getByRole('button', { name: 'Set length' }));
  };

  test('3 set the move duration before issuing, and the shot length (1 to 60 s, refusals in words)', async ({ page }) => {
    await ready(page);
    await entity(page, /^Ada/, 'Enter');
    await press(page, commands(page).getByRole('button', { name: 'Options' }).first());
    await typeIn(page, page.getByLabel(/^Move duration/), '2');
    await page.keyboard.press('Escape');
    await crosshairEnter(page, ['Shift+ArrowRight', 'Shift+ArrowDown']);
    expect((await cuesOf(page, 'perf-1')).at(-1)).toMatchObject({ time: 2 });
    await setLength(page, 8);
    await expect(shotPanel(page)).toContainText('The shot is 8 s long');
    await openTimeline(page);
    await expect(page.getByLabel('Playhead (s)')).toHaveAttribute('max', '8');
    await setLength(page, 61);
    await expect(shotPanel(page).getByRole('alert')).toContainText('between 1s and 60s');
    await setLength(page, 1);
    await expect(shotPanel(page).getByRole('alert')).toContainText('has a cue at 2s');
    await setLength(page, 3);
    await expect(shotPanel(page)).toContainText('The shot is 3 s long');
  });

  test('4 add (Build palette), rename and remove a performer, undo it, and find everyone with Show all performers', async ({ page }) => {
    await ready(page);
    await press(page, page.getByRole('button', { name: 'Build', exact: true }));
    await typeIn(page, page.getByRole('textbox', { name: 'Search archetypes' }), 'perf');
    await press(page, page.getByRole('button', { name: /^Performer/ }));
    await typeIn(page, page.getByLabel(/^Name/), 'Eve');
    await crosshairEnter(page, ['Shift+ArrowLeft', 'Shift+ArrowUp']); // place on the floor
    await expect(nameLabel(page, 'Eve')).toBeVisible();
    const eve = (await selection(page))[0]!;
    expect(eve).toMatch(/:performer$/);
    await press(page, commands(page).getByRole('button', { name: /^Rename performer/ }));
    await typeIn(page, page.getByLabel(/^New name/), 'Eva');
    await press(page, page.getByRole('button', { name: 'Run Rename performer' }));
    await expect(nameLabel(page, 'Eva')).toBeVisible();
    await expect(nameLabel(page, 'Eve')).toHaveCount(0);
    await press(page, commands(page).getByRole('button', { name: /^Remove performer/ }));
    await press(page, page.getByRole('button', { name: 'Run Remove performer' }));
    await expect(nameLabel(page, 'Eva')).toHaveCount(0);
    await press(page, undoBtn(page));
    await expect(nameLabel(page, 'Eva')).toBeVisible();
    for (let i = 0; i < 7; i++) await press(page, panel(page, 'Camera').getByRole('button', { name: 'Zoom in' }));
    await press(page, panel(page, 'Camera').getByRole('button', { name: 'Show all performers' }));
    const box = (await mapGroup(page, 'FilmCraft').boundingBox())!;
    for (const n of ['Ada', 'Bo', 'Cy', 'Dee (extra)', 'Eva']) {
      await expect
        .poll(async () => {
          const b = await nameLabel(page, n).boundingBox();
          return !!b && b.x > box.x && b.x < box.x + box.width && b.y > box.y && b.y < box.y + box.height;
        }, { message: `${n} is inside the map after Show all performers`, timeout: 8000 })
        .toBe(true);
    }
  });

  test('5 waypoints: add at the playhead, move one in space and time, nudge and delete its dot, delete from the panel, undo', async ({ page }) => {
    await ready(page);
    await entity(page, /^Ada/, 'Enter');
    await crosshairEnter(page, ['Shift+ArrowRight', 'Shift+ArrowDown']); // path 0 to 4 s
    await openTimeline(page);
    const addAt = async (t: number, moves: readonly string[]) => {
      await setPlayhead(page, t);
      await press(page, panel(page, 'Waypoints').getByRole('button', { name: 'Add waypoint at playhead' }));
      await crosshairEnter(page, moves);
    };
    await addAt(2, ['Shift+ArrowLeft']);
    await addAt(3, ['Shift+ArrowUp']);
    expect((await cuesOf(page, 'perf-1')).map((c) => c.time)).toEqual([0, 2, 3, 4]);
    const way = panel(page, 'Waypoints');
    await expect(way.getByRole('group', { name: 'Ada Start' }).getByRole('button', { name: 'Delete' })).toBeDisabled();
    await expect(way.getByRole('group', { name: 'Ada End' }).getByRole('button', { name: 'Delete' })).toBeDisabled();
    const w1 = way.getByRole('group', { name: 'Ada Waypoint 1' });
    await typeIn(page, w1.getByLabel('Ada Waypoint 1 x'), '3');
    await typeIn(page, w1.getByLabel('Ada Waypoint 1 y'), '1.5');
    await typeIn(page, w1.getByLabel('Ada Waypoint 1 time (s)'), '2.5');
    await press(page, w1.getByRole('button', { name: 'Apply' }));
    expect((await cuesOf(page, 'perf-1'))[1]).toMatchObject({ time: 2.5, x: 3, y: 1.5 });
    const before = await hashOf(page);
    await typeIn(page, w1.getByLabel('Ada Waypoint 1 time (s)'), '3');
    await press(page, w1.getByRole('button', { name: 'Apply' }));
    await expect(way.getByRole('alert')).toContainText('already has a cue');
    expect(await hashOf(page)).toBe(before);
    // the waypoint dot on the stage: arrow keys nudge it (one command each), Delete removes it
    const dot = mapGroup(page, 'FilmCraft').getByRole('button', { name: /^Ada waypoint 2/ });
    await tabTo(page, dot);
    const was = (await cuesOf(page, 'perf-1'))[2]!;
    await page.keyboard.press('ArrowRight');
    const nudged = (await cuesOf(page, 'perf-1'))[2]!;
    expect(nudged.x).toBeCloseTo(was.x + 0.5, 5);
    expect(nudged.time).toBe(3);
    await page.keyboard.press('Delete');
    expect((await cuesOf(page, 'perf-1')).map((c) => c.time)).toEqual([0, 2.5, 4]);
    await press(page, w1.getByRole('button', { name: 'Delete' }));
    expect((await cuesOf(page, 'perf-1')).map((c) => c.time)).toEqual([0, 4]);
    await press(page, undoBtn(page));
    expect((await cuesOf(page, 'perf-1')).map((c) => c.time)).toEqual([0, 2.5, 4]);
    // a whole group keeps its formation
    await entity(page, /^Ada/, 'Enter');
    await entity(page, /^Bo/, 'Space');
    await entity(page, /^Cy/, 'Space');
    await addAt(1, ['Shift+ArrowDown']);
    for (const id of ['perf-2', 'perf-3']) expect((await cuesOf(page, id)).some((c) => c.time === 1)).toBe(true);
  });

  test('6 play, pause, loop, step and scrub by keyboard; viewport and timeline agree on the time', async ({ page }) => {
    await ready(page);
    await entity(page, /^Ada/, 'Enter');
    await entity(page, /^Bo/, 'Space');
    await crosshairEnter(page, ['Shift+ArrowRight', 'Shift+ArrowDown']);
    await openTimeline(page);
    const player = page.getByRole('group', { name: 'Scene player' });
    const filmPlayer = () => read(page, (p) => p.filmPlayer() as { playing: boolean; time: number; looping: boolean });
    await press(page, player.getByRole('button', { name: 'Play shot' }));
    await expect.poll(async () => (await filmPlayer()).playing).toBe(true);
    await expect.poll(async () => (await filmPlayer()).time).toBeGreaterThan(0.3);
    await press(page, player.getByRole('button', { name: 'Pause' }));
    const t = (await filmPlayer()).time;
    await page.waitForTimeout(400);
    expect((await filmPlayer()).time).toBe(t);
    await press(page, player.getByRole('button', { name: /^Step forward/ }));
    const agree = async () => {
      const head = Number(await page.getByLabel('Playhead (s)').inputValue());
      const shown = Number((/([\d.]+)s \//.exec((await player.textContent()) ?? '') ?? [])[1]);
      expect(Math.abs(head - shown)).toBeLessThan(0.011);
      return head;
    };
    expect(await agree()).toBeGreaterThan(0);
    await tabTo(page, player.getByRole('slider', { name: 'Scrub the shot' }));
    await page.keyboard.press('End');
    expect(await agree()).toBe(4);
    await page.keyboard.press('Home');
    expect(await agree()).toBe(0);
    await press(page, player.getByRole('button', { name: /^Step forward/ }));
    await press(page, player.getByRole('button', { name: /^Step forward/ }));
    expect(await agree()).toBeCloseTo(0.2, 5);
    await press(page, player.getByRole('button', { name: /^Step back/ }));
    expect(await agree()).toBeCloseTo(0.1, 5);
    const loop = player.getByRole('button', { name: 'Loop' });
    await press(page, loop);
    await expect(loop).toHaveAttribute('aria-pressed', 'true');
    await tabTo(page, player.getByRole('slider', { name: 'Scrub the shot' }));
    await page.keyboard.press('End');
    await press(page, player.getByRole('button', { name: 'Play shot' }));
    await expect.poll(async () => (await filmPlayer()).looping).toBe(true);
    await page.waitForTimeout(4500); // longer than the 4 s shot: still playing
    expect((await filmPlayer()).playing).toBe(true);
    await press(page, player.getByRole('button', { name: 'Pause' }));
    await press(page, loop);
    await expect(loop).toHaveAttribute('aria-pressed', 'false');
  });

  test('7 camera: orbit, tilt, pan, zoom, reset view, hide, show and move the director inset (buttons; wheel and middle-drag have these as equivalents)', async ({ page }) => {
    await ready(page);
    const cam = panel(page, 'Camera');
    const camera = () => read(page, (p) => p.filmCamera() as { azimuth: number; polar: number; radius: number; targetX: number; targetZ: number; director: { visible: boolean; corner: string } });
    const start = await camera();
    await press(page, cam.getByRole('button', { name: 'Orbit right' }));
    await press(page, cam.getByRole('button', { name: 'Tilt up' }));
    const o = await camera();
    expect(o.azimuth).toBeGreaterThan(start.azimuth);
    expect(o.polar).toBeLessThan(start.polar);
    await press(page, cam.getByRole('button', { name: 'Pan left' }));
    expect((await camera()).targetX).not.toBe(start.targetX);
    await press(page, cam.getByRole('button', { name: 'Zoom in' }));
    expect((await camera()).radius).toBeLessThan(start.radius);
    await press(page, cam.getByRole('button', { name: 'Zoom out' }));
    await press(page, cam.getByRole('button', { name: 'Reset view' }));
    expect(await camera()).toMatchObject({ azimuth: start.azimuth, polar: start.polar, radius: start.radius, targetX: start.targetX });
    await press(page, cam.getByRole('button', { name: 'Hide director camera' }));
    await expect(page.getByText('Director camera', { exact: true })).toHaveCount(0);
    await press(page, cam.getByRole('button', { name: 'Show director camera' }));
    await expect(page.getByText('Director camera', { exact: true })).toBeVisible();
    const corner = (await camera()).director.corner;
    await press(page, cam.getByRole('button', { name: 'Move director camera' }));
    expect((await camera()).director.corner).not.toBe(corner);
    expect(await read(page, (p) => p.stats().commandsAccepted)).toBe(0);
  });

  test('8 every edit undoes and redoes by Ctrl+Z / Ctrl+Shift+Z and by the toolbar buttons; Reset shot starts a new session', async ({ page }) => {
    await ready(page);
    await entity(page, /^Ada/, 'Enter');
    await crosshairEnter(page, ['Shift+ArrowRight', 'Shift+ArrowDown']); // move to a free point
    const h1 = await hashOf(page);
    await page.keyboard.press('Control+z');
    const h0 = await hashOf(page);
    expect(h0).not.toBe(h1);
    await page.keyboard.press('Control+Shift+z'); // redo applies the edit again (a fresh command id, so compare with the start, not the first run)
    await expect.poll(() => hashOf(page)).not.toBe(h0);
    await page.keyboard.press('Control+z');
    expect(await hashOf(page), 'undo, redo, undo returns the same authored state').toBe(h0);
    await press(page, redoBtn(page));
    await expect.poll(() => hashOf(page)).not.toBe(h0);
    await setLength(page, 6);
    const h2 = await hashOf(page);
    await press(page, undoBtn(page));
    expect(await hashOf(page)).not.toBe(h2);
    await press(page, redoBtn(page));
    await expect.poll(() => hashOf(page)).not.toBe(h0);
    // Reset shot: confirm dialog, Escape-free path through Cancel first, then confirm
    await press(page, page.getByRole('button', { name: 'Reset shot', exact: true }));
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await press(page, dialog.getByRole('button', { name: 'Cancel' }));
    await expect(dialog).toHaveCount(0);
    const kept = await hashOf(page);
    expect(kept).not.toBe(h0);
    await press(page, page.getByRole('button', { name: 'Reset shot', exact: true }));
    await press(page, page.getByRole('alertdialog').getByRole('button', { name: 'Reset shot', exact: true }));
    // the reset remounts the surface: wait for the new session's probe
    await expect.poll(() => page.evaluate((k) => (window as unknown as { __dc?: Probe }).__dc?.hash?.() ?? k, kept), { timeout: 40_000 }).not.toBe(kept);
    await expect.poll(async () => (await cuesOf(page, 'perf-1').catch(() => [])).map((c) => c.time)).toEqual([0]);
  });

  test('9 reload and continue exactly where I was', async ({ page }) => {
    await ready(page);
    await entity(page, /^Ada/, 'Enter');
    await crosshairEnter(page, ['Shift+ArrowRight', 'Shift+ArrowDown']);
    await setLength(page, 6);
    const cues = await cuesOf(page, 'perf-1');
    const hash = await hashOf(page);
    await page.reload();
    await expect(mapGroup(page, 'FilmCraft')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __dc?: Probe }).__dc?.stageReady?.() ?? false), { timeout: 40_000 }).toBe(true);
    expect(await cuesOf(page, 'perf-1')).toEqual(cues);
    expect(await hashOf(page)).toBe(hash);
    await expect(shotPanel(page)).toContainText('The shot is 6 s long');
    expect(await read(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
  });
});

test.describe('Keyboard-only: CrewCraft (production-bar 4.2)', () => {
  const work = (page: Page) => page.getByRole('region', { name: 'Crew work' });
  const reportPanel = (page: Page) => page.getByRole('region', { name: 'Report', exact: true });
  const docsPanel = (page: Page) => page.getByRole('region', { name: 'Documents', exact: true });
  const workersPanel = (page: Page) => page.getByRole('region', { name: 'Workers', exact: true });
  const rows = (page: Page) => work(page).getByRole('list', { name: 'Assignments' }).getByRole('listitem');
  const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
  const entries = (page: Page) => reportPanel(page).getByRole('list', { name: /Report entries/ }).getByRole('listitem');
  const KEY = { D1: 'LANTERN-ORCHID-4471', D2: 'COPPER-HERON-9082', D3: 'GLACIER-FERN-3315', D4: 'MARBLE-SPARROW-7764' };
  const D = { D1: 'D1 Harbor inspection memo', D2: 'D2 Greenhouse climate log', D3: 'D3 Archive migration note', D4: 'D4 Observatory night report' };
  const pairs = async (page: Page) => ((await read(page, (p) => p.crewAssignments())) as { worker: string; doc: string; effective: boolean }[]).filter((a) => a.effective).map((a) => `${a.worker}/${a.doc}`);

  async function crew(page: Page) {
    await open(page, 'CrewCraft');
    await closeHelp(page);
    await expect(page.getByRole('img', { name: 'Project map' })).toBeVisible();
    await openEntities(page);
  }
  const supply = (page: Page) => press(page, docsPanel(page).getByRole('button', { name: 'Supply fixture documents' }));
  const pickWorker = (page: Page, n: number, key: 'Enter' | 'Space' = 'Enter') => entity(page, new RegExp(`^Worker ${n}(?!\\d)`), key);
  const chooseDocs = async (page: Page, choices: Record<string, string>) => {
    for (const [worker, label] of Object.entries(choices)) await choose(page, work(page).getByRole('combobox', { name: `Document for ${worker}` }), label);
  };
  const assignSelected = (page: Page) => press(page, work(page).getByRole('button', { name: 'Assign to report' }));

  test('1 add and remove a worker; add my own document and read it in full', async ({ page }) => {
    await crew(page);
    await typeIn(page, workersPanel(page).getByLabel('Worker name (optional)'), 'Ada');
    await press(page, workersPanel(page).getByRole('button', { name: 'Add worker' }));
    await expect(workersPanel(page).getByRole('status')).toContainText('Added W5 Ada');
    await press(page, workersPanel(page).getByRole('button', { name: 'Remove W5 Ada' }));
    await expect(workersPanel(page).getByRole('group', { name: 'Confirm removing W5' })).toBeVisible();
    await press(page, workersPanel(page).getByRole('button', { name: 'Yes, remove W5' }));
    await expect(workersPanel(page).getByRole('status')).toContainText('Removed W5 Ada');
    await press(page, undoBtn(page));
    await expect(workersPanel(page).getByRole('button', { name: 'Select W5 Ada' })).toBeVisible();

    await press(page, docsPanel(page).getByRole('button', { name: 'Add document' }));
    const form = docsPanel(page).getByRole('form', { name: 'Add document' });
    await press(page, form.getByRole('button', { name: 'Save document' }));
    await expect(docsPanel(page).getByRole('alert')).toContainText('Give the document a title.');
    await typeIn(page, form.getByLabel('Title'), 'Field note');
    const text = 'Field note\nKey fact: Valve 12 leaked at 04:15 under ticket TEAL-OTTER-5521.\nSecond paragraph.';
    await tabTo(page, form.getByLabel('Document text'));
    await page.keyboard.type(text);
    await expect(form.getByText(`${text.length} bytes of 20,480`)).toBeVisible();
    await press(page, form.getByRole('button', { name: 'Save document' }));
    await expect(docsPanel(page).getByRole('status')).toContainText('Added U1');
    await press(page, docsPanel(page).getByRole('button', { name: /U1 Field note/ }));
    const viewer = docsPanel(page).getByRole('region', { name: 'Document U1' });
    await expect(viewer.getByLabel('Text of U1')).toHaveText(text);
    await press(page, viewer.getByRole('button', { name: 'Close' }));
    await expect(viewer).toBeHidden();
  });

  test('2 assign any worker to any document, one or several at once, and a second document for one worker', async ({ page }) => {
    await crew(page);
    await supply(page);
    await pickWorker(page, 1);
    await chooseDocs(page, { W1: D.D3 });
    await assignSelected(page);
    await expect(row(page, 'W1/D3')).toContainText('queued');
    await pickWorker(page, 2);
    await pickWorker(page, 3, 'Space');
    await chooseDocs(page, { W2: D.D4, W3: D.D1 });
    await assignSelected(page);
    await expect(row(page, 'W2/D4')).toBeVisible();
    await expect(row(page, 'W3/D1')).toBeVisible();
    await pickWorker(page, 1);
    await chooseDocs(page, { W1: D.D2 });
    await assignSelected(page);
    expect((await pairs(page)).sort()).toEqual(['W1/D2', 'W1/D3', 'W2/D4', 'W3/D1']);
    await pickWorker(page, 1);
    await chooseDocs(page, { W1: D.D3 });
    await assignSelected(page);
    await expect(work(page).getByRole('alert')).toContainText('W1 already has queued work (D3)');
  });

  test('3 cancel, replace, undo and redo by row buttons, toolbar and Ctrl+Z', async ({ page }) => {
    await crew(page);
    await supply(page);
    await pickWorker(page, 1);
    await pickWorker(page, 2, 'Space');
    await pickWorker(page, 3, 'Space');
    await assignSelected(page); // default documents D1..D3
    await expect(rows(page)).toHaveCount(3);
    await press(page, work(page).getByRole('button', { name: 'Cancel W2/D2' }));
    await expect(row(page, 'W2/D2')).toContainText('cancelled');
    await expect(row(page, 'W2/D2')).toContainText('Operator edit');
    await press(page, work(page).getByRole('button', { name: 'Undo cancel of W2/D2' }));
    await expect(row(page, 'W2/D2')).toContainText('queued');
    await press(page, work(page).getByRole('button', { name: 'Cancel W2/D2' }));
    await press(page, undoBtn(page));
    await expect(row(page, 'W2/D2')).toContainText('queued');
    await press(page, redoBtn(page));
    await expect(row(page, 'W2/D2')).toContainText('cancelled');
    await page.keyboard.press('Control+z'); // Redo just disabled itself, so focus fell to the page body: the shortcut must still work
    await expect(row(page, 'W2/D2')).toContainText('queued');
    await page.keyboard.press('Control+Shift+z');
    await expect(row(page, 'W2/D2')).toContainText('cancelled');
    await page.keyboard.press('Control+z');
    await choose(page, work(page).getByRole('combobox', { name: 'Replace W3 document' }), D.D4);
    await press(page, work(page).getByRole('button', { name: 'Replace W3/D3' }));
    await expect(row(page, 'W3/D3')).toContainText('replaced by D4');
    expect((await pairs(page)).sort()).toEqual(['W1/D1', 'W2/D2', 'W3/D4']);
    await press(page, work(page).getByRole('button', { name: 'Undo replace of W3/D4' }));
    expect((await pairs(page)).sort()).toEqual(['W1/D1', 'W2/D2', 'W3/D3']);
    expect((await read(page, (p) => p.stats())).jobsSubmitted).toBe(0);
  });

  test('4 run the queue (W2 replaced by D4), read the report, open it large, start a new round, read the earlier round', async ({ page }) => {
    await crew(page);
    await supply(page);
    await pickWorker(page, 1);
    await pickWorker(page, 2, 'Space');
    await pickWorker(page, 3, 'Space');
    await assignSelected(page);
    await choose(page, work(page).getByRole('combobox', { name: 'Replace W2 document' }), D.D4);
    await press(page, work(page).getByRole('button', { name: 'Replace W2/D2' }));
    await press(page, work(page).getByRole('button', { name: 'Run queue' }));
    await expect(work(page)).toContainText('Round 1: 3 done');
    await expect(work(page).getByRole('progressbar', { name: 'Run progress' })).toHaveAttribute('aria-valuenow', '3');
    await expect(entries(page)).toHaveCount(3);
    for (const [w, d] of [['W1', 'D1'], ['W3', 'D3'], ['W2', 'D4']] as const) await expect(entries(page).filter({ hasText: `${w} / ${d}` })).toContainText(KEY[d]);
    await expect(page.locator('body')).not.toContainText(KEY.D2);
    await press(page, reportPanel(page).getByRole('button', { name: 'Open large report' }));
    const dialog = page.getByRole('dialog', { name: 'Crew report' });
    await expect(dialog.getByLabel('Report as Markdown')).toContainText('## W2 / D4 - Observatory night report');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await press(page, work(page).getByRole('button', { name: 'Start new round' }));
    await expect(work(page)).toContainText('Round 2: nothing queued yet');
    await expect(entries(page)).toHaveText(/No results yet/);
    await pickWorker(page, 1);
    await assignSelected(page);
    await press(page, work(page).getByRole('button', { name: 'Run queue' }));
    await expect(entries(page)).toHaveCount(1);
    await choose(page, reportPanel(page).getByRole('combobox', { name: 'Round' }), 'Round 1');
    await expect(entries(page)).toHaveCount(3);
  });

  test('5 copy, save as .md and print the report', async ({ page, context }) => {
    await context.addInitScript(() => {
      (window as unknown as { print: () => void }).print = () => undefined; // headless Chromium has no printer
    });
    await crew(page);
    await supply(page);
    await pickWorker(page, 1);
    await assignSelected(page);
    await press(page, work(page).getByRole('button', { name: 'Run queue' }));
    await expect(entries(page).first()).toContainText(KEY.D1);
    await press(page, reportPanel(page).getByRole('button', { name: 'Copy Markdown' }));
    await expect(reportPanel(page).getByRole('status')).toContainText('Copied the report as Markdown.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('# Crew report');
    const [download] = await Promise.all([page.waitForEvent('download'), press(page, reportPanel(page).getByRole('button', { name: 'Save as .md' }))]);
    expect(download.suggestedFilename()).toBe('crew-report-round-1.md');
    const [popup] = await Promise.all([context.waitForEvent('page'), press(page, reportPanel(page).getByRole('button', { name: 'Print' }))]);
    await popup.waitForLoadState();
    await expect(popup.getByRole('heading', { name: 'Crew report', level: 1 })).toBeVisible();
  });

  test('6 explanations: no documents, nothing queued, objective in the selection, worker with queued work; Live Kiro says why it is unavailable', async ({ page }) => {
    await crew(page);
    await expect(work(page).getByRole('button', { name: 'Run queue' })).toBeDisabled();
    await expect(work(page)).toContainText('Nothing is queued. Assign a document to a worker first, then press Run queue.');
    await pickWorker(page, 1);
    await expect(work(page).getByRole('button', { name: 'Assign to report' })).toBeDisabled();
    await expect(work(page)).toContainText('There are no documents yet.');
    await supply(page);
    await entity(page, /^Project report/, 'Space'); // the objective joins the selection
    await expect(work(page)).toContainText('The Report hall is selected too. Select only workers');
    await pickWorker(page, 1); // back to the worker alone
    await assignSelected(page);
    await expect(row(page, 'W1/D1')).toBeVisible();
    await assignSelected(page);
    await expect(work(page).getByRole('alert')).toContainText('W1 already has queued work (D1)');
    await expect(work(page)).toContainText('Live Kiro is not connected in this build');
    // with work queued the button is live: pressing it records the refusal, nothing is sent
    await press(page, work(page).getByRole('button', { name: 'Try Live Kiro' }));
    await expect(row(page, 'W1/D1')).toContainText('unresolved');
    await expect(row(page, 'W1/D1')).toContainText('Live Kiro: not verified');
    await expect(row(page, 'W1/D1')).toContainText('nothing was sent');
  });

  test('7 reload and continue exactly where I was', async ({ page }) => {
    await crew(page);
    await supply(page);
    await pickWorker(page, 1);
    await assignSelected(page);
    await press(page, work(page).getByRole('button', { name: 'Run queue' }));
    await expect(entries(page).first()).toContainText(KEY.D1);
    const before = ((await read(page, (p) => p.crewReport())) as { markdown: string }).markdown;
    await page.reload();
    await expect(entries(page).first()).toContainText(KEY.D1);
    expect(((await read(page, (p) => p.crewReport())) as { markdown: string }).markdown).toBe(before);
    expect(await read(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0, commandsAccepted: 0 });
  });
});

test.describe('Keyboard-only: AWSCraft (production-bar 4.3)', () => {
  type Aws = { requested: number | null; observedDesired: number; inService: string[]; ready: string[]; objective: string; converged: boolean };
  const body = (label: string) => new RegExp(`: ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  const stepButton = (page: Page) => page.getByRole('button', { name: 'Step', exact: true });
  async function aws(page: Page) {
    await open(page, 'AWSCraft');
    await closeHelp(page);
    await expect(page.getByRole('img', { name: body('storefront-web-1') })).toBeVisible({ timeout: 15_000 });
    await openEntities(page);
  }
  const asgGroup = (page: Page) => entity(page, /^storefront-asg/, 'Enter');
  /** Press Step (Enter on the focused button) until the Fleet panel reads `text`. */
  async function stepUntil(page: Page, text: string) {
    const reads = () => page.getByText(text, { exact: true }).first().isVisible().catch(() => false);
    for (let i = 0; i < 12 && !(await reads()); i++) {
      if (!(await stepButton(page).isEnabled())) break;
      await press(page, stepButton(page));
    }
    await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
  }
  const fleet = (page: Page) => read(page, (p) => p.aws() as Aws);

  test('1 set desired capacity (size in the card options), lower it with the terminates-instances warning, terminate one instance by change set, never below the minimum', async ({ page }) => {
    await aws(page);
    await expect(page.getByText('Idle: no fleet change in progress')).toBeVisible();
    await asgGroup(page);
    await press(page, commands(page).getByRole('button', { name: /^Options for Set desired capacity/ }));
    await typeIn(page, page.getByLabel(/^Desired capacity/), '4');
    await press(page, page.getByRole('button', { name: /^Run Set desired capacity/ }));
    await expect(page.getByText('2 healthy of 4 requested, 2 in service')).toBeVisible();
    await expect(page.getByText('2 of 4 ready')).toHaveCount(0);
    await stepUntil(page, '4 of 4 ready');
    expect(await fleet(page)).toMatchObject({ observedDesired: 4, converged: true });
    // lower it: the form says that lowering terminates instances and that it cannot be undone
    await asgGroup(page);
    await press(page, commands(page).getByRole('button', { name: /^Options for Set desired capacity/ }));
    await typeIn(page, page.getByLabel(/^Desired capacity/), '2');
    await expect(page.getByText(/lowering the desired capacity terminates instances/)).toBeVisible();
    await press(page, page.getByRole('button', { name: /^Run Set desired capacity/ }));
    await stepUntil(page, '2 of 2 ready');
    await expect(undoBtn(page)).toBeDisabled(); // irreversible
    // terminate one selected instance: a change set that waits, then is approved by typing
    await entity(page, /^storefront-web-1/, 'Enter');
    await press(page, commands(page).getByRole('button', { name: /^Terminate instance/ }));
    await expect(page.getByText(/Terminate storefront-web-1\?.*cannot be undone/)).toBeVisible();
    await press(page, page.getByRole('button', { name: /^Run Terminate instance/ }));
    await expect(page.getByRole('img', { name: body('storefront-web-1') })).toBeVisible(); // nothing ran yet
    await typeIn(page, page.getByRole('textbox', { name: 'Command shortcuts' }), 'approve change set');
    await page.keyboard.press('Enter');
    await stepUntil(page, '1 of 1 ready');
    await expect(page.getByRole('img', { name: body('storefront-web-1') })).toHaveCount(0);
    await entity(page, /^storefront-web-2/, 'Enter');
    await expect(page.getByText(/the group cannot go below its minimum size: this is the last instance it may keep/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^Move\b/i })).toHaveCount(0);
  });

  test('2 the demo by keyboard: select two instances, group 1, Set desired capacity to 3, "2 of 3 ready" then "3 of 3 ready", group 1 recalls the two instances', async ({ page }) => {
    await aws(page);
    await entity(page, /^storefront-web-1/, 'Enter');
    await entity(page, /^storefront-web-2/, 'Space');
    await page.keyboard.press('Control+1');
    await asgGroup(page);
    await press(page, commands(page).getByRole('button', { name: /^Set desired capacity to 3/ }));
    await expect(page.getByText('2 healthy of 3 requested, 2 in service')).toBeVisible();
    await stepUntil(page, '2 of 3 ready');
    await stepUntil(page, '3 of 3 ready');
    await page.keyboard.press('1');
    expect(await selection(page)).toEqual(['ec2-1', 'ec2-2']);
  });

  const placementStatus = (page: Page) => page.getByRole('status').filter({ hasText: /^(Valid|Invalid|Cannot|[A-Z].*(subnet|shore|VPC))/ });
  /**
   * Tab to the map and sweep the crosshair over it with the arrow keys (top-left corner first, then row by row) until the placement
   * preview on screen says Valid, then place with Enter. `want` is the spot's rule: it is checked on screen before Enter.
   */
  async function placeByCrosshair(page: Page, want: RegExp = /^Valid:/) {
    await tabTo(page, mapGroup(page, 'AWSCraft'));
    const valid = () => page.getByRole('status').filter({ hasText: want }).count();
    for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowLeft');
    for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowUp');
    for (let row = 0; row < 30; row++) {
      const key = row % 2 === 0 ? 'ArrowRight' : 'ArrowLeft';
      for (let i = 0; i < 50; i++) {
        if (await valid()) return void (await page.keyboard.press('Enter'));
        await page.keyboard.press(key);
      }
      await page.keyboard.press('ArrowDown');
    }
    throw new Error(`the crosshair never reached a spot where the screen says ${want}`);
  }
  async function buildFrom(page: Page, search: string, item: string) {
    await press(page, page.getByRole('button', { name: 'Build', exact: true }));
    await typeIn(page, page.getByLabel('Search archetypes'), search);
    await press(page, page.getByRole('list').getByRole('button', { name: new RegExp(`^${item}`) }));
  }

  test('3 create an S3 bucket and an RDS database from the palette with human validation; place with the crosshair (each by its own placement rule)', async ({ page }) => {
    await aws(page);
    await buildFrom(page, 's3', 'S3 Bucket');
    await typeIn(page, page.getByLabel('Bucket name'), 'Bad_Name');
    await expect(page.getByText('use only lowercase letters, digits, hyphens and dots').first()).toBeVisible();
    await typeIn(page, page.getByLabel('Bucket name'), 'my-first-bucket');
    await placeByCrosshair(page);
    await expect(page.getByRole('img', { name: body('my-first-bucket') })).toBeVisible();
    await expect(page.getByText('Create S3 bucket my-first-bucket')).toBeVisible();
    await expect(page.getByLabel('Search archetypes')).toHaveCount(0); // closed after the placement

    await buildFrom(page, 'rds', 'RDS Instance');
    await typeIn(page, page.getByLabel('Database name'), '1bad');
    await expect(page.getByText('database names start with a letter').first()).toBeVisible();
    await typeIn(page, page.getByLabel('Database name'), 'orders-db');
    await placeByCrosshair(page);
    await expect(page.getByRole('img', { name: body('orders-db') })).toBeVisible();
    await expect(page.getByText('Create database orders-db')).toBeVisible();
  });

  test('4 edit a bucket and a database (names never change); delete with a confirmation, then the name is free again', async ({ page }) => {
    await aws(page);
    await buildFrom(page, 's3', 'S3 Bucket');
    await typeIn(page, page.getByLabel('Bucket name'), 'edit-me');
    await placeByCrosshair(page);
    await expect(page.getByRole('img', { name: body('edit-me') })).toBeVisible();
    await entity(page, /^edit-me/, 'Enter');
    await inspectorTab(page, 'Configuration');
    await choose(page, page.getByLabel('Versioning'), 'Enabled');
    await choose(page, page.getByLabel('Default encryption'), 'SSE-KMS');
    await press(page, page.getByRole('button', { name: 'Save changes' }));
    await expect(page.getByText('Edit bucket edit-me: versioning Enabled, encryption SSE-KMS')).toBeVisible();
    await expect(page.getByRole('textbox', { name: /^name$/i })).toHaveCount(0);
    await press(page, page.getByRole('button', { name: 'Delete bucket…' }));
    await expect(page.getByText(/Delete bucket "edit-me"\?.*cannot be undone.*name becomes free/)).toBeVisible();
    await press(page, page.getByRole('button', { name: 'Keep it' }));
    await expect(page.getByRole('img', { name: body('edit-me') })).toBeVisible();
    await press(page, page.getByRole('button', { name: 'Delete bucket…' }));
    await press(page, page.getByRole('button', { name: 'Delete for good' }));
    await expect(page.getByRole('img', { name: body('edit-me') })).toHaveCount(0);
    await buildFrom(page, 's3', 'S3 Bucket'); // the name is free again
    await typeIn(page, page.getByLabel('Bucket name'), 'edit-me');
    await placeByCrosshair(page);
    await expect(page.getByRole('img', { name: body('edit-me') })).toBeVisible();

    await buildFrom(page, 'rds', 'RDS Instance');
    await typeIn(page, page.getByLabel('Database name'), 'orders-db');
    await placeByCrosshair(page);
    await entity(page, /^orders-db/, 'Enter');
    await inspectorTab(page, 'Configuration');
    await tabTo(page, page.getByLabel('Multi-AZ standby'));
    await page.keyboard.press('Space');
    await typeIn(page, page.getByLabel(/Backup retention/), '14');
    await press(page, page.getByRole('button', { name: 'Save changes' }));
    await expect(page.getByText('Edit database orders-db: Multi-AZ on, backups 14 days')).toBeVisible();
  });

  test('5 pan, zoom, jump with the minimap, and reset the view', async ({ page }) => {
    await aws(page);
    const group = page.getByRole('group', { name: 'Map view' });
    const zoom = async () => Number(await group.getAttribute('data-zoom'));
    const instanceX = async () => (await page.getByRole('img', { name: body('storefront-web-1') }).boundingBox())!.x;
    expect(await zoom()).toBe(1);
    await press(page, page.getByRole('button', { name: 'Zoom in' }));
    await press(page, page.getByRole('button', { name: 'Zoom in' }));
    expect(await zoom()).toBeGreaterThan(1);
    const x0 = await instanceX();
    await press(page, page.getByRole('button', { name: 'Pan right' }));
    await expect.poll(instanceX).not.toBe(x0);
    // the minimap: Tab to it and move the view with the arrow keys (the click-to-jump equivalent)
    const mini = page.getByLabel(/^Minimap of the whole map/);
    const x1 = await instanceX();
    await tabTo(page, mini);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(instanceX).not.toBe(x1);
    await press(page, page.getByRole('button', { name: 'Zoom out' }));
    await press(page, page.getByRole('button', { name: 'Reset view' }));
    await expect.poll(zoom).toBe(1);
  });

  test('6 reload and continue: fleet, bucket and queue return; replay submits nothing', async ({ page }) => {
    await aws(page);
    await buildFrom(page, 's3', 'S3 Bucket');
    await typeIn(page, page.getByLabel('Bucket name'), 'keep-me');
    await placeByCrosshair(page);
    await asgGroup(page);
    await press(page, commands(page).getByRole('button', { name: /^Set desired capacity to 3/ }));
    await press(page, stepButton(page));
    await press(page, stepButton(page));
    await expect(page.getByText('2 of 3 ready')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('img', { name: body('keep-me') })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('2 of 3 ready')).toBeVisible();
    expect(await read(page, (p) => p.stats())).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    await stepUntil(page, '3 of 3 ready');
  });
});

