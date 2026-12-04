import { expect, test, type Page } from '@playwright/test';
import {
  FORBIDDEN_VISIBLE,
  RTS_ID,
  cameraOf,
  cardButton,
  cardKey,
  cardOf,
  centreOf,
  clickAt,
  clickAtWorld,
  dragBoxWorld,
  expectNoInternalWords,
  findBuildSpot,
  ghostText,
  lastResult,
  nextFrames,
  openDrawer,
  openRts,
  pointerClick,
  pxToWorld,
  readProbe,
  rtsMap,
  rtsStatus,
  rtsProbe,
  selectionOf,
  setSpeedByClick,
  shownAmount,
  startLayout,
  startSkirmish,
  visibleText,
  worldPx,
  typeInto,
  type Pt,
  type RtsLabel,
} from './user-helpers';

/**
 * The RTS user-task suite, run once per ruleset by `task-rts-fantasy.spec.ts` and `task-rts-scifi.spec.ts` (production-bar section 2).
 * Real pointer and keyboard input only (`page.mouse`, `page.keyboard`); controls are found by visible text, role or label; `window.__dc`
 * is read for assertions and never called to act. `scripts/check-no-driving.mjs` scans this file as it scans the specs.
 *
 * The RTS task list (derived from `.crew/rts/plan.md` section 2, the feature floor, and the F1 and H3 real-browser checks):
 *   1  start a skirmish from the setup dialog
 *   2  select: click, Shift-click, box, double-click the same type
 *   3  control groups: Ctrl+N then N, Shift+N adds, double-tap centres the camera
 *   4  right-click orders: move, harvest, Shift-queue; attack-move and move by hotkey then click; Esc cancels an armed order
 *   5  build from the palette by pointer: ghost valid and invalid with plain reasons, cost paid, repair, completion, alert
 *   6  train by card click and by hotkey, cancel with a refund, set a rally point
 *   7  research an upgrade and cast a spell (the tech chain)
 *   8  pause, resume and speed change; the clock and the tick agree
 *   9  minimap click-to-jump and the camera hotkeys; the alerts feed
 *  10  play to the end at 4x speed and read the game-over overlay (winner and reason)
 *  11  Play again / New skirmish with confirm and the journal export offer; undo is explained for orders
 *  12  save to a file and load it back; reload mid-game continues at the same tick; a failing store shows the banner and pauses
 *
 * Positions on the map come from the read-only camera probe and the journal's first snapshot (`startLayout`): the player's own things
 * before anything moved, and the resource nodes. Everything else is found by looking at the screen.
 */

export interface RtsTaskConfig {
  label: RtsLabel;
  /** The supply building a worker builds first (the card says "Build <name>"). */
  supply: string;
  worker: string;
  hall: string;
  /** Resource the first harvest order gathers, as the bar names it. */
  mined: string;
  /** Resource that needs a second node kind (timber or gas): its name and node defId. */
  second: { name: string; node: string };
  /** The building trained units come from, and the unit a person trains first. */
  trainName: string;
  /** Alert text the finished supply building raises. */
  alertRe: RegExp;
  /** The tech chain of task 7: buildings raised in order after the supply building, then a researcher, a caster, an upgrade and a spell. */
  tech: { nearSupply: number; chain: { name: string; onNode?: string }[]; techBuilding: string; caster: string; research: string; spell: string; spellKind: 'point' | 'unit' };
}

export const FANTASY: RtsTaskConfig = { label: 'RealmCraft', supply: 'Granary', worker: 'Serf', hall: 'Crown Hall', mined: 'Gold', second: { name: 'Lumber', node: 'lumber' }, trainName: 'Train Serf', alertRe: /Granary is ready\./, tech: { nearSupply: 0, chain: [{ name: 'Muster Hall' }, { name: 'Lore Hall' }], techBuilding: 'Lore Hall', caster: 'Lumen Adept', research: 'Keen Sight', spell: 'Sunflare', spellKind: 'point' } };
export const SCIFI: RtsTaskConfig = { label: 'OutpostCraft', supply: 'Conduit Spire', worker: 'Fabricator', hall: 'Anchor Platform', mined: 'Minerals', second: { name: 'Gas', node: 'gas' }, trainName: 'Train Fabricator', alertRe: /Conduit Spire is ready\./, tech: { nearSupply: 6, chain: [{ name: 'Foundry Bay' }, { name: 'Vent Siphon', onNode: 'gas' }, { name: 'Lattice Lab' }], techBuilding: 'Lattice Lab', caster: 'Arcwright', research: 'Wide Scan', spell: 'Drag Field', spellKind: 'point' } };

type Layout = Awaited<ReturnType<typeof startLayout>>;
const workersOf = (l: Layout) => l.filter((e) => e.kind === 'unit');
const hallOf = (l: Layout) => l.find((e) => e.kind === 'building')!;
const nodeOf = (l: Layout, defId: string) => l.filter((e) => e.kind === 'resource' && e.defId === defId).sort((a, b) => Math.hypot(a.x - 12, a.y - 12) - Math.hypot(b.x - 12, b.y - 12))[0]!;
const at = (e: { x: number; y: number }, dx = 0, dy = 0): [number, number] => [e.x + dx, e.y + dy];
/** The body of a unit is drawn above its feet: click there, a little above the spot it stands on. */
const body = (e: { x: number; y: number }): [number, number] => [e.x, e.y - 0.5];
/** Empty ground a few tiles from the base, always explored at the start. */
const GROUND: [number, number] = [8, 10];
const GROUND2: [number, number] = [15, 8];

const supplyShown = async (page: Page) => {
  const t = await page.getByRole('region', { name: 'Resources and supply' }).getByRole('status').innerText();
  const m = /(\d+)\s*\/\s*(\d+)/.exec(t);
  return { used: Number(m![1]), cap: Number(m![2]), text: t };
};
const clockSeconds = async (page: Page) => {
  const t = (await page.getByRole('timer').innerText()).trim();
  const [m, s] = t.split(':').map(Number);
  return m! * 60 + s!;
};
/** Select the whole starting group with a box around the base's workers. */
async function boxWorkers(page: Page, l: Layout) {
  const w = workersOf(l);
  const xs = w.map((e) => e.x);
  const ys = w.map((e) => e.y);
  await dragBoxWorld(page, [Math.min(...xs) - 0.9, Math.min(...ys) - 0.9], [Math.max(...xs) + 0.9, Math.max(...ys) + 0.9]);
  await expect.poll(() => selectionOf(page)).toHaveLength(w.length);
}
/** Click on empty ground: clears the selection and puts keyboard focus on the map. */
async function clickGround(page: Page, w: [number, number] = GROUND) {
  // A unit may be standing on the point (a builder that finished nearby): try a few other bare points before giving up.
  for (const spot of [w, GROUND2, [w[0] - 3, w[1] + 3], [w[0] + 3, w[1] - 3]] as [number, number][]) {
    await clickAtWorld(page, spot);
    await page.waitForTimeout(250);
    if ((await selectionOf(page)).length === 0) return;
  }
  await expect.poll(() => selectionOf(page)).toEqual([]);
}
/** Back to the first page of the card (Esc is the card's Back key while a page is open). */
async function rootCard(page: Page) {
  const pageName = await readProbe<any, string>(page, (p) => p.surfaceCard()?.page ?? '');
  if (pageName !== '') await page.keyboard.press('Escape');
  await expect.poll(() => readProbe<any, string>(page, (p) => p.surfaceCard()?.page ?? '')).toBe('');
}
const speedUp = (page: Page) => setSpeedByClick(page, '4×');
const speedNormal = (page: Page) => setSpeedByClick(page, '1×');

/** Build the supply building with one worker, using only the card and the pointer. Returns the pixel of the building site. */
async function buildSupplyBuilding(page: Page, cfg: RtsTaskConfig, l: Layout): Promise<Pt> {
  const w = workersOf(l)[0]!;
  await clickAtWorld(page, body(w));
  await expect.poll(() => selectionOf(page)).toEqual([w.id]);
  await pointerClick(page, cardButton(page, 'Build…'));
  await pointerClick(page, cardButton(page, new RegExp(`^Build ${cfg.supply}`)));
  await expect.poll(() => readProbe<any, string | undefined>(page, (p) => p.placement()?.archetypeId)).toBeTruthy();
  const spot = await findBuildSpot(page, at(hallOf(l)), 9);
  await page.mouse.click(spot.x, spot.y);
  await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
  return spot;
}
/** Let the builders finish at 4x: the supply cap on the bar goes up. */
async function waitForSupplyBuilding(page: Page, cap0: number) {
  await speedUp(page);
  await expect.poll(async () => (await supplyShown(page)).cap, { timeout: 150_000, intervals: [1000] }).toBeGreaterThan(cap0);
  await speedNormal(page);
}

/**
 * Raise a building with the card and the pointer, as a person does: the worker group on key 2 is the builder; the card says what is missing
 * until it is affordable; the spot is found by hovering and reading the ghost; the call returns when the "<name> is ready." alert shows.
 * `built` collects where each building stands (world tiles).
 */
function raiserFor(page: Page, cfg: RtsTaskConfig, layout: Layout, built: Record<string, [number, number]>) {
  const T = cfg.tech;
  const w = workersOf(layout);
  const hall = hallOf(layout);
  return async (name: string, onNode?: string) => {
    await page.keyboard.press('2');
    await expect.poll(() => selectionOf(page)).toEqual([w[0]!.id]);
    await rootCard(page);
    await pointerClick(page, cardButton(page, 'Build…'));
    const choice = cardButton(page, new RegExp(`^Build ${name}`));
    await expect.poll(() => choice.isEnabled(), { timeout: 180_000, intervals: [1000], message: `${name} becomes affordable (the card says what is missing)` }).toBe(true);
    await pointerClick(page, choice);
    let p: Pt = { x: 0, y: 0 };
    // a unit that walks through the spot between the hover and the click makes the click fail ("A unit is in the way"): look again, as a person would
    for (let attempt = 0; attempt < 6; attempt++) {
      if (onNode) {
        p = await worldPx(page, at(nodeOf(layout, onNode)));
        await page.mouse.move(p.x, p.y);
        await nextFrames(page);
        await expect.poll(() => ghostText(page), { message: `${name} on the ${onNode} node` }).toMatch(/You can build here/);
      } else p = await findBuildSpot(page, T.nearSupply && built[cfg.supply] ? built[cfg.supply]! : at(hall), T.nearSupply || 10, Object.values(built).length ? await Promise.all(Object.values(built).map((q) => worldPx(page, q))) : []);
      await page.mouse.click(p.x, p.y);
      await expect.poll(async () => (await lastResult(page))?.capability, { message: `${name} placed` }).toMatch(/^build-/);
      if ((await lastResult(page))?.ok) break;
      expect((await lastResult(page))?.reason ?? '', `${name} was refused`).toMatch(/in the way/);
      if (!(await readProbe<any, unknown>(page, (q) => q.placement()))) {
        await pointerClick(page, cardButton(page, 'Build…'));
        await pointerClick(page, cardButton(page, new RegExp(`^Build ${name}`)));
      }
    }
    expect((await lastResult(page))?.ok, `${name}: ${(await lastResult(page))?.reason ?? ''}`).toBe(true);
    built[name] = await pxToWorld(page, p);
    await expect(page.getByRole('region', { name: 'Alerts' })).toContainText(new RegExp(`${name} is ready\\.`), { timeout: 150_000 });
  };
}

export function rtsTaskSuite(cfg: RtsTaskConfig) {
  const id = RTS_ID[cfg.label];
  test.describe(`${cfg.label}: RTS user tasks (real pointer and keyboard)`, () => {
    test.describe.configure({ timeout: 240_000 });
    test.use({ actionTimeout: 15_000 });
    let layout: Layout;

    test.beforeEach(async ({ page }) => {
      await openRts(page, cfg.label);
    });

    // ------------------------------------------------------------------------------------------------------------ 1 setup
    test('1 start a skirmish from the setup dialog', async ({ page }) => {
      const dlg = page.getByRole('dialog', { name: 'New skirmish' });
      for (const f of ['Your faction', 'Opponent faction', 'Computer players', 'Difficulty', 'Computer style', 'Map size']) await expect(dlg.getByRole('combobox', { name: f, exact: true })).toBeVisible();
      await expect(dlg.getByLabel('Map seed (the same seed gives the same map)')).toBeVisible();
      expect(await dlg.innerText()).not.toMatch(FORBIDDEN_VISIBLE);
      // Random seed changes the number the person sees
      const seed = dlg.getByLabel('Map seed (the same seed gives the same map)');
      const before = await seed.inputValue();
      await pointerClick(page, dlg.getByRole('button', { name: 'Random seed' }));
      await expect.poll(() => seed.inputValue()).not.toBe(before);
      await seed.fill(before); // typing the original seed back
      await startSkirmish(page, { difficulty: 'Easy', style: 'Turtle', mapSize: '96' });
      const r = await rtsProbe(page);
      expect(r.status).toBe('running');
      expect(r.players).toHaveLength(2);
      expect(r.players[0]!.units).toBe(4);
      expect(r.players[0]!.buildings).toBe(1);
      // the bar and the clock say so in words
      await expect(page.getByRole('region', { name: 'Resources and supply' })).toContainText(cfg.mined);
      await expect(page.getByRole('timer')).toHaveAccessibleName(/^Game time \d+:\d\d$/);
      await expectNoInternalWords(page);
    });

    // ------------------------------------------------------------------------------------------------------------ 2 select
    test('2 select by click, Shift-click, box and double-click of the same type', async ({ page }) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      const w = workersOf(layout);
      const hall = hallOf(layout);
      await clickAtWorld(page, body(w[0]!));
      await expect.poll(() => selectionOf(page)).toEqual([w[0]!.id]);
      await expect(page.getByText('1 selected.', { exact: false }).first()).toBeVisible();
      // Shift-click adds a second worker
      await page.keyboard.down('Shift');
      await clickAtWorld(page, body(w[1]!));
      await page.keyboard.up('Shift');
      await expect.poll(async () => (await selectionOf(page)).sort()).toEqual([w[0]!.id, w[1]!.id].sort());
      // Shift-click on its wireframe in the Selection box takes it out again (a second Shift-click on the map within the double-click time would select all)
      await page.keyboard.down('Shift');
      await pointerClick(page, page.getByRole('button', { name: new RegExp(`^${cfg.worker} ${w[1]!.id.slice(1)}[.,]`) })); // the grid names a unit "Serf 79. Click to..." (F-03)
      await page.keyboard.up('Shift');
      await expect.poll(() => selectionOf(page)).toEqual([w[0]!.id]);
      // click empty ground clears
      await clickGround(page);
      // box select takes all four workers and not the hall
      await boxWorkers(page, layout);
      expect((await selectionOf(page)).sort()).toEqual(w.map((e) => e.id).sort());
      await expect(page.getByRole('group', { name: 'Selection' }).filter({ hasText: /Selected: 4|4 selected/ }).or(page.getByText(/4 selected/).first())).toBeVisible();
      await clickGround(page);
      // double-click one worker selects all workers of that type on screen
      const p = await worldPx(page, body(w[2]!));
      await page.mouse.dblclick(p.x, p.y);
      await expect.poll(async () => (await selectionOf(page)).sort()).toEqual(w.map((e) => e.id).sort());
      // click the hall: the card changes to the hall's commands
      await clickAtWorld(page, at(hall));
      await expect.poll(() => selectionOf(page)).toEqual([hall.id]);
      await expect(cardButton(page, 'Train…')).toBeVisible();
      await expectNoInternalWords(page);
    });

    // ------------------------------------------------------------------------------------------------------------ 3 groups
    test('3 control groups: Ctrl+N saves, N recalls, Shift+N adds, a double-tap centres the camera', async ({ page }) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      const w = workersOf(layout);
      // two workers by box (the two on the left of the group)
      await clickAtWorld(page, body(w[1]!));
      await page.keyboard.down('Shift');
      await clickAtWorld(page, body(w[0]!));
      await page.keyboard.up('Shift');
      const pair = (await selectionOf(page)).sort();
      expect(pair).toHaveLength(2);
      await page.keyboard.press('Control+1');
      await clickGround(page);
      await page.keyboard.press('1');
      await expect.poll(async () => (await selectionOf(page)).sort()).toEqual(pair);
      // the other two go to group 2 and are added to group 1 with Shift+1
      await clickGround(page);
      const rest = w.map((e) => e.id).filter((k) => !pair.includes(k));
      await clickAtWorld(page, body(w.find((e) => e.id === rest[0])!));
      await page.keyboard.down('Shift');
      await clickAtWorld(page, body(w.find((e) => e.id === rest[1])!));
      await page.keyboard.up('Shift');
      await page.keyboard.press('Control+2');
      await page.keyboard.press('Shift+1');
      await clickGround(page);
      await page.keyboard.press('1');
      await expect.poll(async () => (await selectionOf(page)).sort()).toEqual(w.map((e) => e.id).sort());
      // double-tap: pan the camera away with the Pan buttons, then press the group key twice
      await clickGround(page);
      const c0 = await cameraOf(page);
      for (let i = 0; i < 6; i++) await pointerClick(page, page.getByRole('button', { name: 'Pan right', exact: true }));
      await expect.poll(async () => (await cameraOf(page)).x).toBeGreaterThan(c0.x + 3);
      await clickAt(page, await centreOf(rtsMap(page)).then((c) => ({ x: c.x, y: c.y - 200 }))); // focus the map
      const cx = w.reduce((a, e) => a + e.x, 0) / w.length;
      // a double-tap is two presses close together; on a slow frame the second press can arrive too late, so a person taps again
      for (let attempt = 0; attempt < 3 && Math.abs((await cameraOf(page)).x - cx) >= 2.5; attempt++) {
        await page.keyboard.press('1');
        await page.keyboard.press('1');
        await expect.poll(async () => Math.abs((await cameraOf(page)).x - cx), { timeout: 2500 }).toBeLessThan(2.5).catch(() => undefined);
      }
      expect(Math.abs((await cameraOf(page)).x - cx), 'the camera centred on the group').toBeLessThan(2.5);
    });

    // ------------------------------------------------------------------------------------------------------------ 4 orders
    test('4 right-click move, harvest and Shift-queue; attack-move and move by hotkey then click; Esc cancels', async ({ page }) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      const mine = nodeOf(layout, cfg.mined === 'Gold' ? 'gold' : 'minerals');
      await boxWorkers(page, layout);
      const base = (await rtsProbe(page)).tick;
      await clickAtWorld(page, GROUND, 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('move');
      expect((await lastResult(page))?.ok).toBe(true);
      await expect(page.getByText(/Move/).first()).toBeVisible();
      // right-click the resource: harvest
      await clickAtWorld(page, at(mine), 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('harvest');
      expect((await lastResult(page))?.ok).toBe(true);
      // Shift+right-click queues a move behind the harvest
      await page.keyboard.down('Shift');
      await clickAtWorld(page, GROUND2, 'right');
      await page.keyboard.up('Shift');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('move');
      const queued = await readProbe<any, any>(page, (p) => {
        const cmds = p.state().ledger.commands;
        return cmds[p.last().commandId]?.payload?.args?.queue;
      });
      expect(queued).toBe(true);
      // attack-move: the key on the card arms it, the next click sends it
      const keyA = await cardKey(page, 'Attack');
      await page.keyboard.press(keyA);
      await expect.poll(() => readProbe<any, string | undefined>(page, (p) => p.armed()?.capability)).toBe('attack-move');
      await expect(page.getByText(/Click|click/).first()).toBeVisible(); // the hint says where to click
      await clickAtWorld(page, GROUND2);
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('attack-move');
      expect((await lastResult(page))?.ok).toBe(true);
      // move by hotkey, then Esc cancels before the click
      const keyM = await cardKey(page, 'Move');
      await page.keyboard.press(keyM);
      await expect.poll(() => readProbe<any, string | undefined>(page, (p) => p.armed()?.capability)).toBe('move');
      await page.keyboard.press('Escape');
      await expect.poll(() => readProbe<any, unknown>(page, (p) => p.armed())).toBeNull();
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 15_000 }).toBeGreaterThan(base); // the game kept running through all of it
      await expectNoInternalWords(page);
    });

    // ------------------------------------------------------------------------------------------------------------ 5 build
    test('5 build from the palette: ghost reasons in plain words, cost paid, repair, completion and its alert', async ({ page }) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      const hall = hallOf(layout);
      // with nothing selected the palette says why every building is unavailable (X3)
      await pointerClick(page, page.getByRole('button', { name: 'Build', exact: true }));
      const palette = page.getByRole('dialog', { name: 'Build palette' });
      await expect(palette).toBeVisible();
      await expect(palette.getByRole('button', { name: new RegExp(`${cfg.supply} Not available: Select a worker`) })).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(palette).toHaveCount(0);
      // one worker, Build…, the supply building
      const w = workersOf(layout)[0]!;
      await clickAtWorld(page, body(w));
      await pointerClick(page, cardButton(page, 'Build…'));
      await pointerClick(page, cardButton(page, new RegExp(`^Build ${cfg.supply}`)));
      await expect.poll(() => readProbe<any, string | undefined>(page, (p) => p.placement()?.archetypeId)).toBeTruthy();
      // valid over open ground
      const spot = await findBuildSpot(page, at(hall), 9);
      expect(await ghostText(page)).toMatch(/You can build here/);
      // invalid over the hall: the reason is a sentence
      const over = await worldPx(page, at(hall));
      await page.mouse.move(over.x, over.y);
      await nextFrames(page);
      await expect.poll(() => ghostText(page)).toMatch(/already built|in the way|There is something/i);
      const reasons = [await ghostText(page)];
      // invalid in the fog (far corner of the map is unexplored)
      const fog = await worldPx(page, [30, 12]);
      await page.mouse.move(fog.x, fog.y);
      await nextFrames(page);
      await expect.poll(() => ghostText(page)).toMatch(/not explored/i);
      reasons.push(await ghostText(page));
      for (const t of reasons) expect(t).not.toMatch(FORBIDDEN_VISIBLE);
      // Esc leaves placing, the worker stays selected
      await page.keyboard.press('Escape');
      await expect.poll(() => readProbe<any, unknown>(page, (p) => p.placement())).toBeNull();
      // place it for real: if Esc also let go of the worker, pick the worker again and open the list again
      if ((await selectionOf(page)).length === 0) await clickAtWorld(page, body(w));
      const open = cardButton(page, 'Build…');
      if (await open.isVisible()) await pointerClick(page, open);
      await pointerClick(page, cardButton(page, new RegExp(`^Build ${cfg.supply}`)));
      const mined = cfg.mined;
      const before = await shownAmount(page, mined);
      const cap0 = (await supplyShown(page)).cap;
      await page.mouse.move(spot.x, spot.y);
      await nextFrames(page);
      await page.mouse.click(spot.x, spot.y);
      await expect.poll(async () => (await lastResult(page))?.capability).toBe(`build-${cfg.supply.toLowerCase().replace(/ /g, '-')}`);
      expect((await lastResult(page))?.ok).toBe(true);
      await expect.poll(() => shownAmount(page, mined)).toBeLessThan(before); // the cost came off the bar
      // the other workers help: right-click the site
      await boxWorkers(page, layout);
      await page.mouse.click(spot.x, spot.y, { button: 'right' });
      await expect.poll(async () => (await lastResult(page))?.capability).toMatch(/repair|build-assist/);
      await waitForSupplyBuilding(page, cap0);
      await expect(page.getByRole('region', { name: 'Alerts' })).toContainText(cfg.alertRe);
      expect((await rtsProbe(page)).players[0]!.buildings).toBe(2);
      await expectNoInternalWords(page);

      // the alert has a Go button that takes the camera to the place (the camera is moved away first with the Pan buttons)
      for (let i = 0; i < 8; i++) await pointerClick(page, page.getByRole('button', { name: 'Pan left', exact: true }));
      const site = await readProbe<any, { x: number; y: number }>(page, (p) => p.surfaceCamera());
      await pointerClick(page, page.getByRole('button', { name: new RegExp(`^Go to: ${cfg.supply} is ready`) }).first());
      await expect.poll(async () => Math.abs((await cameraOf(page)).x - site.x), { timeout: 5000 }).toBeGreaterThan(3);
    });

    // A building that needs a power field: the ghost may not promise a spot the command then refuses (G-RTS-173).
    if (cfg.tech.nearSupply > 0) {
      test('5b the ghost of a building that needs power says so outside the power field (G-RTS-173: the ghost and the order agree)', async ({ page }) => {
        await startSkirmish(page, { computers: '0' });
        layout = await startLayout(page);
        const spire = await buildSupplyBuilding(page, cfg, layout);
        const spireAt = await pxToWorld(page, spire);
        await waitForSupplyBuilding(page, (await supplyShown(page)).cap);
        await clickAtWorld(page, body(workersOf(layout)[1]!));
        await expect.poll(() => selectionOf(page), { message: 'an idle worker is selected' }).toEqual([workersOf(layout)[1]!.id]);
        await rootCard(page);
        await pointerClick(page, cardButton(page, 'Build…'));
        await pointerClick(page, cardButton(page, /^Build Foundry Bay/));
        // a spot 8 to 9 tiles from the spire: outside the 6 tile field. The ghost must not promise it: it says the power field is missing.
        // (If a spot were ever offered as buildable, the order must be accepted: the ghost and the order agree.)
        let spot: Pt | null = null;
        let said = '';
        for (let a = 0; a < 16 && !spot; a++) {
          const w: [number, number] = [spireAt[0] + 8.5 * Math.cos((a / 16) * Math.PI * 2), spireAt[1] + 8.5 * Math.sin((a / 16) * Math.PI * 2)];
          const p = await worldPx(page, w);
          await page.mouse.move(p.x, p.y);
          await nextFrames(page);
          said = await ghostText(page);
          if (/You can build here|power field/.test(said)) spot = p;
        }
        expect(spot, 'open ground 8 tiles from the spire').not.toBeNull();
        if (/You can build here/.test(said)) {
          await page.mouse.click(spot!.x, spot!.y);
          await expect.poll(async () => (await lastResult(page))?.capability).toMatch(/^build-/);
          expect((await lastResult(page))?.ok, `ghost said valid, order said: ${(await lastResult(page))?.reason}`).toBe(true);
        } else {
          expect(said).toContain('Build inside the power field of a power building.');
          await page.mouse.click(spot!.x, spot!.y);
          await expect.poll(async () => (await lastResult(page))?.capability).toMatch(/^build-/);
          expect((await lastResult(page))?.reason, 'the order says the same as the ghost').toContain('Build inside the power field of a power building.');
        }
      });
    }

    // ------------------------------------------------------------------------------------------------------------ 6 train
    test('6 train by card click and by hotkey, cancel with a refund, set a rally point', async ({ page }) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      const hall = hallOf(layout);
      const cap0 = (await supplyShown(page)).cap;
      await buildSupplyBuilding(page, cfg, layout);
      await waitForSupplyBuilding(page, cap0);
      // select the hall, open its Train list
      await clickAtWorld(page, at(hall));
      await expect.poll(() => selectionOf(page)).toEqual([hall.id]);
      await pointerClick(page, cardButton(page, 'Train…'));
      const gold0 = await shownAmount(page, cfg.mined);
      await pointerClick(page, cardButton(page, cfg.trainName));
      await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
      await expect.poll(() => shownAmount(page, cfg.mined)).toBeLessThan(gold0);
      const paid = gold0 - (await shownAmount(page, cfg.mined));
      // the queue shows it, in words, with a Cancel that names the refund
      await openDrawer(page, 'Queue');
      const queue = page.getByRole('region', { name: /: production$/ });
      await expect(queue.getByRole('listitem').first()).toContainText(cfg.worker);
      await expect(queue.getByRole('button', { name: new RegExp(`^Cancel ${cfg.worker}\\. You get ${paid} \\w+ back\\.`) })).toBeVisible();
      // cancel with the card's key: the cost comes back
      await rootCard(page);
      const keyX = await cardKey(page, 'Cancel last in queue');
      await page.keyboard.press(keyX);
      await expect.poll(() => shownAmount(page, cfg.mined)).toBe(gold0);
      await expect(queue.getByText(/is not making anything\. Pick a unit on the command card to start\./)).toBeVisible();
      // train by hotkeys: the key of Train…, then the key of the unit
      const keyT = await cardKey(page, 'Train…');
      await page.keyboard.press(keyT);
      const keyU = await cardKey(page, cfg.trainName);
      const units0 = (await rtsProbe(page)).players[0]!.units;
      await page.keyboard.press(keyU);
      await expect.poll(async () => (await lastResult(page))?.capability).toBe(`train-${cfg.worker.toLowerCase()}`);
      await speedUp(page);
      await expect.poll(async () => (await rtsProbe(page)).players[0]!.units, { timeout: 90_000, intervals: [1000] }).toBe(units0 + 1);
      await speedNormal(page);
      // rally point: the card's Rally point arms it, the next map click sets it, the panel says where
      await rootCard(page);
      await expect(queue.getByText(/No rally point/)).toBeVisible();
      await pointerClick(page, cardButton(page, 'Rally point'));
      await expect.poll(() => readProbe<any, string | undefined>(page, (p) => p.armed()?.capability)).toBe('rally');
      await clickAtWorld(page, GROUND2);
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('rally');
      await expect(queue.getByText(/No rally point/)).toHaveCount(0);
      await expectNoInternalWords(page);
    });

    // ------------------------------------------------------------------------------------------------------------ 8 pause and speed
    test('8 pause, resume, step and speed change: the clock and the tick agree', async ({ page }) => {
      await startSkirmish(page);
      const pause = page.getByRole('button', { name: 'Pause', exact: true });
      await pointerClick(page, pause);
      const resume = page.getByRole('button', { name: 'Resume', exact: true });
      await expect(resume).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('status').filter({ hasText: 'Paused' }).first()).toBeVisible();
      const t0 = await rtsProbe(page);
      expect(t0.paused).toBe(true);
      const secs = await clockSeconds(page);
      await page.waitForTimeout(1500); // nothing may happen while paused: the only wait here is for "nothing"
      expect((await rtsProbe(page)).tick).toBe(t0.tick);
      expect(await clockSeconds(page)).toBe(secs);
      // step one tick moves the tick by exactly one
      await pointerClick(page, page.getByRole('button', { name: 'Step one tick', exact: true }));
      await expect.poll(async () => (await rtsProbe(page)).tick).toBe(t0.tick + 1);
      // resume runs it again and the clock follows the tick (10 ticks a second)
      await pointerClick(page, resume);
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 15_000 }).toBeGreaterThan(t0.tick + 20);
      const r = await rtsProbe(page);
      expect(Math.abs((await clockSeconds(page)) - Math.floor(r.tick / 10))).toBeLessThanOrEqual(2);
      // speed by pointer: 2x, then by keyboard: arrows move along the radio group
      await setSpeedByClick(page, '2×');
      await expect.poll(async () => (await rtsProbe(page)).speedPermille).toBe(2000);
      await expect(page.getByRole('radio', { name: 'Speed 2×', exact: true })).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await rtsProbe(page)).speedPermille).toBe(3000);
      await page.keyboard.press('End');
      await expect.poll(async () => (await rtsProbe(page)).speedPermille).toBe(4000);
      // 4x really runs faster than 1x: measure game seconds per real second for both and record the ratio
      const m = async (label: string) => {
        await setSpeedByClick(page, label);
        const a = await rtsProbe(page);
        const t = Date.now();
        await expect.poll(async () => (await rtsProbe(page)).tick - a.tick, { timeout: 30_000, intervals: [250] }).toBeGreaterThan(40);
        const b = await rtsProbe(page);
        return (b.tick - a.tick) / ((Date.now() - t) / 1000);
      };
      const r1 = await m('1×');
      const r4 = await m('4×');
      test.info().annotations.push({ type: 'measured', description: `ticks per real second: 1x ${r1.toFixed(1)}, 4x ${r4.toFixed(1)}` });
      expect(r4).toBeGreaterThan(r1 * 1.8);
    });

    // ------------------------------------------------------------------------------------------------------------ 9 minimap and camera
    test('9 minimap click-to-jump, camera hotkeys and buttons, idle-worker and town-hall keys', async ({ page }) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      const hall = hallOf(layout);
      const mini = page.getByRole('application', { name: /^Minimap of the whole map/ });
      const c0 = await cameraOf(page);
      const b = (await mini.boundingBox())!;
      await page.mouse.click(b.x + b.width * 0.8, b.y + b.height * 0.8);
      await expect.poll(async () => (await cameraOf(page)).x).toBeGreaterThan(c0.x + 8);
      expect((await cameraOf(page)).y).toBeGreaterThan(c0.y + 8);
      // "Centre on my base" brings the camera home
      await pointerClick(page, page.getByRole('button', { name: 'Centre on my base', exact: true }));
      await expect.poll(async () => Math.abs((await cameraOf(page)).x - c0.x)).toBeLessThan(0.6); // the first view already shows the base (the map's left edge limits the camera)
      // zoom with the buttons
      await pointerClick(page, page.getByRole('button', { name: 'Zoom in', exact: true }));
      await expect.poll(async () => (await cameraOf(page)).zoom).toBeGreaterThan(c0.zoom);
      await pointerClick(page, page.getByRole('button', { name: 'Zoom out', exact: true }));
      await pointerClick(page, page.getByRole('button', { name: 'Zoom out', exact: true }));
      await expect.poll(async () => (await cameraOf(page)).zoom).toBeLessThan(c0.zoom);
      // camera hotkeys: Alt+arrows move, Shift+F2 saves a place, F2 goes back to it
      await clickGround(page);
      const home = await cameraOf(page);
      await page.keyboard.press('Shift+F2');
      await page.keyboard.press('Alt+ArrowRight');
      await page.keyboard.press('Alt+ArrowRight');
      await expect.poll(async () => (await cameraOf(page)).x).toBeGreaterThan(home.x + 0.5);
      await page.keyboard.press('F2');
      await expect.poll(async () => Math.abs((await cameraOf(page)).x - home.x)).toBeLessThan(0.6);
      // F8 selects the town hall, F6 an idle worker, F7 the army (nothing yet: it says so)
      await page.keyboard.press('F8');
      await expect.poll(() => selectionOf(page)).toEqual([hall.id]);
      await page.keyboard.press('F6');
      await expect.poll(async () => (await selectionOf(page))[0]?.startsWith('u')).toBe(true);
      await expectNoInternalWords(page);
    });

    // ------------------------------------------------------------------------------------------------------------ 10 play to the end
    test('10 fast-forward at 4x until a side is eliminated: the game-over overlay names the winner and the reason', async ({ page }) => {
      test.setTimeout(14 * 60_000);
      await startSkirmish(page, { difficulty: 'Hard', style: 'Rusher' });
      layout = await startLayout(page);
      // the player does what a patient person does: sends the workers to mine and lets the computer come
      const mine = nodeOf(layout, cfg.mined === 'Gold' ? 'gold' : 'minerals');
      await boxWorkers(page, layout);
      await clickAtWorld(page, at(mine), 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('harvest');
      await speedUp(page);
      const over = page.getByRole('dialog', { name: /^(Victory|Defeat|Draw)$/ });
      const t0 = Date.now();
      await expect(over).toBeVisible({ timeout: 12 * 60_000 });
      const r = await rtsProbe(page);
      test.info().annotations.push({ type: 'measured', description: `game over after ${((Date.now() - t0) / 1000).toFixed(0)} real s, game tick ${r.tick} (${(r.tick / 10 / 60).toFixed(1)} game minutes), reason ${r.gameOver?.reason}` });
      expect(r.gameOver).not.toBeNull();
      expect(['elimination', 'draw']).toContain(r.gameOver!.reason);
      const title = await over.getByRole('heading', { level: 2 }).innerText();
      expect(['Victory', 'Defeat', 'Draw']).toContain(title);
      // the overlay says who won and why, in words
      if (title === 'Defeat') {
        await expect(over).toContainText('Your side was eliminated. The other side has nothing left to fight.');
        await expect(over.getByRole('row', { name: /Computer 1 \(enemy\) Won/ })).toBeVisible();
        await expect(over.getByRole('row', { name: /^You \(yours\) Eliminated/ })).toBeVisible();
      } else if (title === 'Victory') {
        await expect(over).toContainText('Every opposing side was eliminated.');
        await expect(over.getByRole('row', { name: /^You \(yours\) Won/ })).toBeVisible();
      } else await expect(over).toContainText('No side was left standing, so nobody wins.');
      await expect(over).toContainText(/Game length \d+:\d\d\./);
      // the alerts feed told the person about the fight on the way
      const alerts = await readProbe<any, { text: string; kind: string }[]>(page, (p) => p.surfaceAlerts());
      test.info().annotations.push({ type: 'measured', description: `alerts raised: ${alerts.map((a) => a.kind + ': ' + a.text).slice(0, 6).join(' | ')}` });
      expect(alerts.length).toBeGreaterThan(0);
      expect(await visibleText(page)).not.toMatch(FORBIDDEN_VISIBLE);
    });

    // ------------------------------------------------------------------------------------------------------------ 13 victory by play (T-516)
    test('13 win by play: build a barracks, train an army, send it at the practice target at 4x; the game-over card says Victory, why, and shows both sides', async ({ page }) => {
      test.setTimeout(14 * 60_000);
      const T = cfg.tech;
      await startSkirmish(page, { computers: '0' }); // a practice target: it never acts, so the economy and the army are the whole game
      layout = await startLayout(page);
      const w = workersOf(layout);
      const mineId = cfg.mined === 'Gold' ? 'gold' : 'minerals';
      // group 2 is the builder (the first worker), group 1 the other three, who gather
      await clickAtWorld(page, body(w[0]!));
      await page.keyboard.press('Control+2');
      await clickAtWorld(page, body(w[1]!));
      for (const e of w.slice(2)) {
        await page.keyboard.down('Shift');
        await clickAtWorld(page, body(e));
        await page.keyboard.up('Shift');
      }
      await expect.poll(() => selectionOf(page)).toHaveLength(3);
      await page.keyboard.press('Control+1');
      await clickAtWorld(page, at(nodeOf(layout, mineId)), 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('harvest');
      await speedUp(page);
      const built: Record<string, [number, number]> = {};
      const raise = raiserFor(page, cfg, layout, built);
      await raise(cfg.supply);
      const barracks = T.chain[0]!.name;
      await raise(barracks);
      // train with the card: the building, Train…, the first unit that can be paid for (the card goes back to its first page after each order)
      await clickAtWorld(page, built[barracks]!);
      // one supply building lifts the cap from 4 to 8: the four free food points are four soldiers
      for (let n = 0; n < 4; n++) {
        await rootCard(page);
        await pointerClick(page, cardButton(page, 'Train…'));
        const unit = cardButton(page, /^Train /).first();
        await expect.poll(() => unit.isEnabled(), { timeout: 150_000, intervals: [1000], message: 'a unit becomes affordable' }).toBe(true);
        await pointerClick(page, unit);
        await expect.poll(async () => (await lastResult(page))?.capability).toMatch(/^train-/);
        expect((await lastResult(page))?.ok).toBe(true);
      }
      // the army: F7 selects it, the typed shortcut sends it at the enemy base
      await expect.poll(async () => (await rtsProbe(page)).players[0]!.units, { timeout: 240_000, intervals: [1000], message: 'the army is trained' }).toBeGreaterThanOrEqual(w.length + 4);
      await clickGround(page);
      // F7 again until it holds all four: a soldier that has just left the barracks is not in the army yet
      await expect.poll(async () => { await page.keyboard.press('F7'); return (await selectionOf(page)).length; }, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
      await openDrawer(page, 'Orders');
      await typeInto(page, page.getByRole('textbox').first(), 'attack selection to enemy base');
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
      const over = page.getByRole('dialog', { name: /^(Victory|Defeat|Draw)$/ });
      await expect(over).toBeVisible({ timeout: 10 * 60_000 });
      await expect(over.getByRole('heading', { level: 2 })).toHaveText('Victory');
      await expect(over).toContainText('Every opposing side was eliminated.');
      await expect(over.getByRole('row', { name: /^You \(yours\) Won/ })).toBeVisible();
      await expect(over.getByRole('row', { name: /Practice target \(enemy\) Eliminated/ })).toBeVisible();
      await expect(over).toContainText(/Game length \d+:\d\d\./);
      const r = await rtsProbe(page);
      expect(r.gameOver).toMatchObject({ reason: 'elimination' });
      expect(r.players[0]!.alive).toBe(true);
    });

    // ------------------------------------------------------------------------------------------------------------ 11 menu, resign, play again, undo
    test('11 game menu, resign with confirm, Play again asks first and offers the journal export; orders say there is no undo', async ({ page }, info) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      // undo: orders are final, and the screen says so (no Undo button, Orders panel sentence, Ctrl+Z changes nothing)
      await boxWorkers(page, layout);
      await clickAtWorld(page, GROUND, 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('move');
      await expect(page.getByRole('button', { name: /^Undo|^Redo/ })).toHaveCount(0);
      await openDrawer(page, 'Orders');
      await expect(page.getByText('Orders are final here, so there is no Undo.')).toBeVisible();
      const before = (await readProbe<any, { commandsAccepted: number }>(page, (p) => p.stats())).commandsAccepted;
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+Shift+z');
      expect((await readProbe<any, { commandsAccepted: number }>(page, (p) => p.stats())).commandsAccepted).toBe(before);
      expect((await rtsProbe(page)).status).toBe('running');
      // Esc with nothing selected opens the game menu; Back to the game closes it and the clock runs again
      await clickGround(page);
      await page.keyboard.press('Escape');
      const menu = page.getByRole('dialog', { name: 'Game menu' });
      await expect(menu).toBeVisible();
      await expect.poll(async () => (await rtsProbe(page)).paused).toBe(true); // the menu holds the game
      await pointerClick(page, menu.getByRole('button', { name: 'Back to the game' }));
      await expect(menu).toHaveCount(0);
      await expect.poll(async () => (await rtsProbe(page)).paused).toBe(false);
      // Resign asks first
      await page.keyboard.press('Escape');
      await pointerClick(page, menu.getByRole('button', { name: 'Resign', exact: true }));
      await expect(menu).toContainText('Resigning destroys everything you own and cannot be undone.');
      await pointerClick(page, menu.getByRole('button', { name: 'No, keep playing' }));
      expect((await rtsProbe(page)).gameOver).toBeNull();
      await pointerClick(page, menu.getByRole('button', { name: 'Resign', exact: true }));
      await pointerClick(page, menu.getByRole('button', { name: 'Yes, resign' }));
      const over = page.getByRole('dialog', { name: 'Defeat' });
      await expect(over).toBeVisible();
      await expect(over).toContainText('Your side was eliminated. The other side has nothing left to fight.');
      await expect(over.getByRole('row', { name: /Computer 1 \(enemy\) Won/ })).toBeVisible();
      expect((await rtsProbe(page)).gameOver).toMatchObject({ reason: 'elimination' });
      // Play again asks before it replaces anything, and offers the journal as a file first
      await pointerClick(page, over.getByRole('button', { name: 'Play again' }));
      const confirm = page.getByRole('alertdialog', { name: 'New skirmish?' });
      await expect(confirm).toBeVisible();
      await expect(confirm).toContainText('Export the journal first');
      const dl = page.waitForEvent('download');
      await pointerClick(page, confirm.getByRole('button', { name: 'Export journal first' }));
      const file = await dl;
      const saved = info.outputPath('journal-export.json');
      await file.saveAs(saved);
      const exported = JSON.parse((await import('node:fs')).readFileSync(saved, 'utf8')) as { events?: unknown[] };
      expect(Array.isArray(exported.events) && exported.events.length > 0, 'the exported journal holds the recorded events').toBe(true);
      // Cancel keeps the finished game on screen; confirming starts over with the setup dialog
      await pointerClick(page, confirm.getByRole('button', { name: 'Cancel' }));
      await expect(confirm).toHaveCount(0);
      expect((await rtsProbe(page)).gameOver).not.toBeNull();
      await pointerClick(page, page.getByRole('button', { name: 'New skirmish', exact: true }).first());
      await pointerClick(page, page.getByRole('alertdialog', { name: 'New skirmish?' }).getByRole('button', { name: 'New skirmish', exact: true }));
      await expect(page.getByRole('dialog', { name: 'New skirmish' })).toBeVisible();
      await expect.poll(async () => (await rtsProbe(page)).status).toBe('idle');
      await startSkirmish(page);
      expect((await rtsProbe(page)).gameOver).toBeNull();
      expect(await visibleText(page)).not.toMatch(FORBIDDEN_VISIBLE);
    });

    // ------------------------------------------------------------------------------------------------------------ 12 save, load, reload, storage failure
    const pauseNow = async (page: Page) => {
      const pause = page.getByRole('button', { name: 'Pause', exact: true });
      if (await pause.isVisible()) await pointerClick(page, pause);
      await expect.poll(async () => (await rtsProbe(page)).paused).toBe(true);
    };
    const counts = async (page: Page) => {
      const r = await rtsProbe(page);
      return { tick: r.tick, hash: r.hash, units: r.entities.units, buildings: r.entities.buildings, resources: r.players[0]!.resources, supply: r.players[0]!.supply };
    };

    test('12a save to a file, play on, load the file: the game is back as it was saved', async ({ page }, info) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      await boxWorkers(page, layout);
      await clickAtWorld(page, at(nodeOf(layout, cfg.mined === 'Gold' ? 'gold' : 'minerals')), 'right');
      await speedUp(page);
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 60_000 }).toBeGreaterThan(300);
      await pauseNow(page);
      const saved = await counts(page);
      // game menu -> Save game to a file
      await clickGround(page);
      await page.keyboard.press('Escape');
      const menu = page.getByRole('dialog', { name: 'Game menu' });
      await expect(menu).toBeVisible();
      const dl = page.waitForEvent('download');
      await pointerClick(page, menu.getByRole('button', { name: 'Save game to a file' }));
      const file = await dl;
      const path = info.outputPath('saved-game.json');
      await file.saveAs(path);
      await expect(menu.getByRole('status')).toContainText('The game was saved to a file in your downloads.');
      const text = (await import('node:fs')).readFileSync(path, 'utf8');
      expect(() => JSON.parse(text)).not.toThrow();
      expect(text.length).toBeGreaterThan(500);
      await pointerClick(page, menu.getByRole('button', { name: 'Back to the game' }));
      // play on: the game moves away from the saved moment
      await pointerClick(page, page.getByRole('button', { name: 'Resume', exact: true }));
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 60_000 }).toBeGreaterThan(saved.tick + 200);
      await pauseNow(page);
      expect((await counts(page)).hash).not.toBe(saved.hash);
      // Saved games -> load from a file, confirm the replacement
      await pointerClick(page, page.getByRole('button', { name: 'Saved games', exact: true }));
      const drawer = page.getByRole('dialog', { name: `${cfg.label}: saved games` });
      await expect(drawer).toBeVisible();
      const chooser = page.waitForEvent('filechooser');
      await pointerClick(page, drawer.getByLabel('Saved game file'));
      await (await chooser).setFiles(path);
      const ask = page.getByRole('alertdialog', { name: /^Load / });
      await expect(ask).toBeVisible();
      await expect(ask).toContainText('This replaces the game you are playing');
      await pointerClick(page, ask.getByRole('button', { name: 'Replace the game' }));
      await expect(ask).toHaveCount(0);
      await expect.poll(() => rtsStatus(page), { timeout: 30_000 }).toBe('running');
      // The file holds the journal; a loaded game stands at the journal's last sync (every 2 s of game time), so it is the saved game
      // up to 19 ticks earlier (G-RTS-171). The same game: same units and buildings, never later than the save, resources never ahead.
      const back = await counts(page);
      expect(back.tick).toBeLessThanOrEqual(saved.tick);
      expect(saved.tick - back.tick).toBeLessThan(20);
      expect(back.buildings).toBe(saved.buildings);
      expect(back.units).toBe(saved.units);
      expect(back.resources.gold ?? back.resources.minerals ?? 0).toBeLessThanOrEqual(saved.resources.gold ?? saved.resources.minerals ?? 0);
      expect(await visibleText(page)).not.toMatch(FORBIDDEN_VISIBLE);
    });

    /** How many times a command of this kind is in the stored journal (IndexedDB, read only). The store writes behind; a reload right after a pause can beat the write (G-RTS-182). */
    const storedCount = (page: Page, capability: string) =>
      page.evaluate(
        async ([name, cap]) => {
          const db = await new Promise<IDBDatabase>((ok, no) => {
            const r = indexedDB.open(name!);
            r.onsuccess = () => ok(r.result);
            r.onerror = () => no(r.error);
          });
          const all = await new Promise<{ kind: string; payload?: { capability?: string } }[]>((ok) => {
            const r = db.transaction('events').objectStore('events').getAll();
            r.onsuccess = () => ok(r.result);
          });
          db.close();
          return all.filter((e) => e.kind === 'command.accepted' && e.payload?.capability === cap).length;
        },
        [`dc:journal:${id}`, capability],
      );

    /** Pause at some tick, reload, read what came back. */
    const reloadPaused = async (page: Page) => {
      await startSkirmish(page);
      layout = await startLayout(page);
      await boxWorkers(page, layout);
      await clickAtWorld(page, at(nodeOf(layout, cfg.mined === 'Gold' ? 'gold' : 'minerals')), 'right');
      await speedUp(page);
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 60_000 }).toBeGreaterThan(250);
      await pauseNow(page);
      const before = await counts(page);
      const clock = await page.getByRole('timer').innerText();
      await expect.poll(() => storedCount(page, 'pause'), { message: 'the pause is in the stored journal' }).toBeGreaterThan(0);
      await page.reload();
      await expect(page.getByRole('timer')).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => rtsStatus(page), { timeout: 30_000 }).toBe('running');
      return { before, clock, after: await counts(page) };
    };

    test('12b reload mid-game: same tick, same hash, same counts (G-RTS-171: a reload stands at the tick of the pause)', async ({ page }) => {
      const { before, after } = await reloadPaused(page);
      expect(after).toEqual(before);
    });

    test('12b2 reload mid-game: the game comes back paused at its last sync, the same game, and continues with zero adapter work', async ({ page }) => {
      const { before, after } = await reloadPaused(page);
      expect(after.tick).toBeLessThanOrEqual(before.tick);
      expect(before.tick - after.tick).toBeLessThan(20);
      expect(after.units).toBe(before.units);
      expect(after.buildings).toBe(before.buildings);
      expect((await rtsProbe(page)).status).toBe('running');
      await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible(); // it is paused
      await pointerClick(page, page.getByRole('button', { name: 'Resume', exact: true }));
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 20_000 }).toBeGreaterThan(after.tick + 10);
      const stats = await readProbe<any, { jobsSubmitted: number; adapterCalls: number }>(page, (p) => p.stats());
      expect(stats.jobsSubmitted).toBe(0);
    });

    test('12c a store that cannot save shows the recoverable banner, pauses the game, and recovers on Try again', async ({ page }) => {
      // Simulates a full disk: while the flag is up, writes to the game journal fail with QuotaExceededError. Nothing is dispatched or selected.
      await page.addInitScript(() => {
        const w = window as unknown as { __e2eFullDisk?: boolean };
        for (const m of ['put', 'add'] as const) {
          const orig = IDBObjectStore.prototype[m];
          IDBObjectStore.prototype[m] = function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
            if (w.__e2eFullDisk && this.transaction.db.name !== 'dc:host:files') {
              this.transaction.abort();
              throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
            }
            return (orig as (...x: unknown[]) => IDBRequest).apply(this, a);
          } as typeof orig;
        }
      });
      await openRts(page, cfg.label);
      await startSkirmish(page);
      layout = await startLayout(page);
      await page.evaluate(() => ((window as unknown as { __e2eFullDisk?: boolean }).__e2eFullDisk = true));
      await boxWorkers(page, layout);
      await clickAtWorld(page, GROUND, 'right');
      const banner = page.getByRole('alert').filter({ hasText: 'Changes are not being saved' });
      await expect(banner).toBeVisible({ timeout: 30_000 });
      await expect(banner).toContainText('A game in progress is paused until saving works.');
      // the banner shows within about 2 s; the game itself stops a few seconds later, when the runtime sees the failed write (G-RTS-172)
      await expect.poll(() => rtsStatus(page), { timeout: 30_000 }).toBe('storage-failed');
      await expect(page.getByRole('status').filter({ hasText: 'Paused' }).first()).toBeVisible();
      await expect(page.getByText(/The game is paused because it could not be saved\./)).toBeVisible();
      const t = (await rtsProbe(page)).tick;
      await page.waitForTimeout(1500); // nothing may happen while it is stopped
      expect((await rtsProbe(page)).tick).toBe(t);
      // Try again while the disk is still full: the banner stays and the game stays paused
      await pointerClick(page, banner.getByRole('button', { name: 'Try again' }));
      await expect(banner).toBeVisible();
      expect((await rtsProbe(page)).tick).toBe(t);
      // space is freed: Try again clears the banner and Resume plays on
      await page.evaluate(() => ((window as unknown as { __e2eFullDisk?: boolean }).__e2eFullDisk = false));
      await pointerClick(page, banner.getByRole('button', { name: 'Try again' }));
      await expect(banner).toHaveCount(0, { timeout: 15_000 });
      await expect.poll(() => rtsStatus(page)).toBe('running');
      const resume = page.getByRole('button', { name: 'Resume', exact: true });
      if (await resume.isVisible()) await pointerClick(page, resume);
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 15_000 }).toBeGreaterThan(t + 10);
      expect(await visibleText(page)).not.toMatch(FORBIDDEN_VISIBLE);
    });

    // ------------------------------------------------------------------------------------------------------------ 7 tech chain
    test('7 research an upgrade and cast a spell: the tech chain, built, trained and cast with the pointer and the card', async ({ page }) => {
      test.setTimeout(8 * 60_000);
      const T = cfg.tech;
      await startSkirmish(page, { computers: '0' }); // a calm game: the practice target never acts, so the chain is not interrupted
      layout = await startLayout(page);
      const w = workersOf(layout);
      const hall = hallOf(layout);
      const mineId = cfg.mined === 'Gold' ? 'gold' : 'minerals';
      const timber = cfg.second.node === 'lumber' ? nodeOf(layout, 'lumber') : null;
      // group 2 is the builder (the first worker), group 1 the other three, who gather
      await clickAtWorld(page, body(w[0]!));
      await page.keyboard.press('Control+2');
      await clickAtWorld(page, body(w[1]!));
      for (const e of w.slice(2)) {
        await page.keyboard.down('Shift');
        await clickAtWorld(page, body(e));
        await page.keyboard.up('Shift');
      }
      await expect.poll(() => selectionOf(page)).toHaveLength(3);
      await page.keyboard.press('Control+1');
      await clickAtWorld(page, at(timber ?? nodeOf(layout, mineId)), 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('harvest');
      await speedUp(page);
      const built: Record<string, [number, number]> = {};
      const raise = raiserFor(page, cfg, layout, built);
      // supply first, then the chain
      await raise(cfg.supply);
      for (const step of T.chain) {
        // wait for what the next building costs, shown on the bar (the gatherers bring it)
        await raise(step.name, step.onNode);
        if (step.onNode) {
          // the extractor is done: the gatherers move to it
          await page.keyboard.press('1');
          await expect.poll(() => selectionOf(page)).toHaveLength(3);
          await rootCard(page);
          // A right-click on the finished extractor, which stands on the vent, sends the gatherers to harvest it (G-RTS-174).
          await clickAtWorld(page, at(nodeOf(layout, step.onNode)), 'right');
          await expect.poll(async () => JSON.stringify(await lastResult(page)), { message: 'gatherers sent to the finished extractor' }).toMatch(/"capability":"harvest".*"ok":true|"ok":true.*"capability":"harvest"/);
          await clickGround(page); // the keys go to the map again
        }
      }
      // gatherers go back to the main resource until the caster and the upgrade are paid for
      await page.keyboard.press('1');
      await clickAtWorld(page, at(nodeOf(layout, mineId)), 'right');
      await expect.poll(async () => (await lastResult(page))?.capability).toBe('harvest');
      // select the tech building by clicking it
      const techAt = built[T.techBuilding]!;
      await clickAtWorld(page, techAt);
      await rootCard(page);
      // research: Research… then the upgrade. The card names the cost and, if it cannot be paid, why.
      await pointerClick(page, cardButton(page, 'Research…'));
      const up = cardButton(page, new RegExp(`^Research ${T.research}`));
      await expect(up).toBeVisible();
      await expect.poll(async () => await up.isEnabled(), { timeout: 150_000, intervals: [1000], message: 'the upgrade becomes affordable' }).toBe(true);
      const paidFrom = await shownAmount(page, cfg.mined);
      await pointerClick(page, up);
      await expect.poll(async () => (await lastResult(page))?.capability).toMatch(/^research-/);
      expect((await lastResult(page))?.ok).toBe(true);
      // the bar redraws a moment after the order is accepted: poll on the amount it shows (F-15)
      await expect.poll(() => shownAmount(page, cfg.mined)).toBeLessThan(paidFrom + 5);
      await openDrawer(page, 'Queue');
      const research = page.getByRole('region', { name: /: research$/ });
      await expect(research).toContainText(T.research);
      await expect(research.getByText('In progress').or(research.getByText('Done')).first()).toBeVisible();
      await expect(research.getByText('Done')).toBeVisible({ timeout: 120_000 });
      // train the caster
      await rootCard(page);
      await pointerClick(page, cardButton(page, 'Train…'));
      const train = cardButton(page, new RegExp(`^Train ${T.caster}`));
      await expect.poll(async () => await train.isEnabled(), { timeout: 150_000, intervals: [1000], message: 'the caster becomes affordable' }).toBe(true);
      const casters0 = (await rtsProbe(page)).players[0]!.units;
      await pointerClick(page, train);
      await expect.poll(async () => (await rtsProbe(page)).players[0]!.units, { timeout: 150_000, intervals: [1000] }).toBe(casters0 + 1);
      // select the caster from the Units list, read its energy, cast
      await openDrawer(page, 'Units');
      await pointerClick(page, page.getByRole('listbox', { name: 'Entities' }).getByRole('option', { name: new RegExp(`^${T.caster} \\d+`) }).first());
      await expect(page.getByRole('progressbar', { name: 'Energy' }).first()).toBeVisible();
      const energyOf = async () => Number(await page.getByRole('progressbar', { name: 'Energy' }).first().getAttribute('aria-valuenow'));
      await expect.poll(energyOf, { timeout: 150_000, intervals: [1000], message: 'enough energy for the spell' }).toBeGreaterThanOrEqual(75);
      await speedNormal(page);
      const e0 = await energyOf();
      const spell = cardButton(page, T.spell);
      await expect(spell).toBeEnabled();
      await pointerClick(page, spell);
      await expect.poll(() => readProbe<any, string | undefined>(page, (p) => p.armed()?.capability)).toBeTruthy();
      const ground = await worldPx(page, at(hall, 2, 5));
      await page.mouse.click(ground.x, ground.y);
      await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
      await expect.poll(energyOf, { timeout: 20_000 }).toBeLessThan(e0 - 20); // the spell cost energy
      await expectNoInternalWords(page);
    });
  });
}

export { visibleText, cardOf };
