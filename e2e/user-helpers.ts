import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Shared real-input helpers for the user-task and first-run specs (production-bar section 2).
 * Everything here moves the mouse or presses keys and finds controls by visible text, role or label. Nothing dispatches,
 * selects, sets time or places through the page: `readProbe` only reads `window.__dc`.
 * `scripts/check-no-driving.mjs` fails any task-*.spec.ts or first-run.spec.ts that drives the page another way.
 */
export type Pt = { x: number; y: number };
export type Domain = 'FilmCraft' | 'CrewCraft' | 'AWSCraft' | 'IncidentCraft';

/** Words that must never reach a user: internal reason codes and rendering accidents. */
export const FORBIDDEN_VISIBLE = /\bno-op\b|\bno-target\b|\bineligible\b|<\/?code>|\[object Object\]|\bundefined\b|\bNaN\b/;

/** Read-only probe call (window.__dc). `f` runs in the page against the probe and must only read. */
export const readProbe = <P, T>(page: Page, f: (p: P) => T): Promise<T> =>
  page.evaluate((src) => new Function('p', `return (${src})(p)`)((window as unknown as { __dc: unknown }).__dc) as T, f.toString());

/** Open the app, pick a domain by its visible switcher label. */
export async function openDomain(page: Page, domain: Domain, size = { width: 1440, height: 900 }) {
  await page.setViewportSize(size);
  await page.goto('/');
  await page.getByRole('button', { name: domain, exact: true }).click();
  await expect(page.getByRole('region', { name: `${domain} control surface` })).toBeVisible({ timeout: 30_000 });
}

/** The first-run help dialog, found by its role and name. */
export const helpDialog = (page: Page) => page.getByRole('dialog', { name: 'How to direct' });

export const centreOf = async (l: Locator): Promise<Pt> => {
  const b = await l.boundingBox();
  if (!b) throw new Error('element has no box (not visible)');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

export const clickAt = (page: Page, p: Pt, button: 'left' | 'right' = 'left') => page.mouse.click(p.x, p.y, { button });

/** Press the mouse on `a`, drag through the middle to `b`, release. */
export async function dragBox(page: Page, a: Pt, b: Pt) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

/** Type like a person: click the field, select its text, press keys. */
export async function typeInto(page: Page, field: Locator, text: string) {
  await field.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

/** All text a person can read on the page right now. */
export const visibleText = (page: Page) => page.locator('body').innerText();

/** No rendering accident or internal reason code is on screen (X4). */
export async function expectNoInternalWords(page: Page) {
  expect(await visibleText(page)).not.toMatch(FORBIDDEN_VISIBLE);
}

/** No horizontal overflow (X10). */
export const horizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Every enabled-looking control that is disabled must say why: a disabled button has visible or accessible text beyond its label (X3). */
export async function disabledButtonsWithoutReason(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLButtonElement>('button:disabled'))) {
      const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
      const title = el.getAttribute('title') ?? '';
      const described = el.getAttribute('aria-describedby');
      const near = (el.closest('[role="group"], section, li, div')?.textContent ?? '').trim();
      // a reason is longer than the bare label, or the control points at one, or its container explains it
      const explained = title.length > 0 || !!described || label.length > 24 || near.length > label.length + 12;
      if (!explained) out.push(label || el.outerHTML.slice(0, 60));
    }
    return out;
  });
}

// ------------------------------------------------------------------------------------------------------------------ RTS (R7)
// Real-input helpers for the two RTS rulesets. The map is a canvas, so a unit's place on screen comes from the map's own box and the
// read-only camera probe (screen = box centre + (world - camera) * 32 * zoom), the same way a player's eye maps the picture.
// Nothing here drives the page except `page.mouse` and `page.keyboard`; every `evaluate` only reads.

export type RtsLabel = 'RealmCraft' | 'OutpostCraft';
export const RTS_ID: Record<RtsLabel, 'rts-fantasy' | 'rts-scifi'> = { RealmCraft: 'rts-fantasy', OutpostCraft: 'rts-scifi' };

export interface RtsProbe {
  ruleset: string;
  status: string;
  tick: number;
  hash: string | null;
  paused: boolean;
  speedPermille: number;
  local: number;
  players: { id: number; name: string; faction: string; alive: boolean; resources: Record<string, number>; supply: { used: number; cap: number }; units: number; buildings: number }[];
  entities: { units: number; buildings: number; nodes: number };
  gameOver: { winners: number[]; reason: string; tick: number } | null;
  diverged: boolean;
}
interface Wide {
  [name: string]: any; // the surface's read-only probe: every method only reads
}
/** The engine probe (`window.__dc.rts()`): tick, clock, resources, counts, result. Read only. */
export const rtsProbe = (page: Page) => readProbe<Wide, RtsProbe>(page, (p) => p.rts());
/** The engine's status word, or 'loading' while the page has no probe yet (a reload, a remount after loading a file). */
export const rtsStatus = (page: Page) => page.evaluate(() => ((window as unknown as { __dc?: { rts(): { status: string } } }).__dc?.rts().status ?? 'loading'));
export const lastResult = (page: Page) => readProbe<Wide, { ok: boolean; capability: string; reason?: string; label?: string } | null>(page, (p) => p.last());
export const selectionOf = (page: Page) => readProbe<Wide, string[]>(page, (p) => p.selection());
export const cameraOf = (page: Page) => readProbe<Wide, { x: number; y: number; zoom: number }>(page, (p) => p.surfaceCamera());

/** The map, found by its role and name. */
export const rtsMap = (page: Page) => page.getByRole('group', { name: /map\. Arrow keys/ });
/** The command card, found by its name. */
export const cardOf = (page: Page) => page.getByRole('group', { name: 'Command card' });
export const cardButton = (page: Page, name: string | RegExp) => cardOf(page).getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });

/** Open the app on an RTS ruleset: its setup dialog is the first thing a person sees. */
export async function openRts(page: Page, label: RtsLabel, size = { width: 1280, height: 720 }) {
  await page.setViewportSize(size);
  await page.goto('/');
  await page.getByRole('button', { name: label, exact: true }).click();
  await expect(page.getByRole('region', { name: `${label} control surface` })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: 'New skirmish' })).toBeVisible({ timeout: 30_000 });
}

export interface SetupChoices {
  faction?: string;
  opponent?: string;
  computers?: string;
  difficulty?: 'Easy' | 'Normal' | 'Hard';
  style?: string;
  mapSize?: string;
}
/** Fill the setup dialog by its labels and press "Start skirmish". Returns when the clock shows game time. */
export async function startSkirmish(page: Page, c: SetupChoices = {}) {
  const dlg = page.getByRole('dialog', { name: 'New skirmish' });
  const pick = async (label: string, value: string | undefined, by: 'label' | 'prefix' = 'label') => {
    if (!value) return;
    const sel = dlg.getByRole('combobox', { name: label, exact: true });
    if (by === 'prefix') await sel.selectOption({ label: await sel.locator('option', { hasText: value }).first().innerText() });
    else await sel.selectOption({ label: value });
  };
  await pick('Your faction', c.faction, 'prefix');
  await pick('Opponent faction', c.opponent, 'prefix');
  await pick('Computer players', c.computers, 'prefix');
  await pick('Difficulty', c.difficulty);
  await pick('Computer style', c.style);
  await pick('Map size', c.mapSize, 'prefix');
  await dlg.getByRole('button', { name: 'Start skirmish' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.getByRole('timer')).toBeVisible();
  await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 45_000 }).toBeGreaterThan(0); // 3D under software WebGL and a busy machine starts slowly
}

/** The game is running after the setup dialog closed (the clock is shown and the engine has ticked). Reads only. */
export async function setupDone(page: Page) {
  await expect(page.getByRole('timer')).toBeVisible();
  await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 20_000 }).toBeGreaterThan(0);
}
/** Where a world point (tiles) is on screen now. */
export async function worldPx(page: Page, w: readonly [number, number]): Promise<Pt> {
  const box = await rtsMap(page).boundingBox();
  if (!box) throw new Error('the map is not visible');
  const cam = await cameraOf(page);
  return { x: box.x + box.width / 2 + (w[0] - cam.x) * 32 * cam.zoom, y: box.y + box.height / 2 + (w[1] - cam.y) * 32 * cam.zoom };
}
/** Where the player's own things stood at the start (tiles). Read from the journal's first snapshot, before anything moved. */
export async function startLayout(page: Page) {
  return readProbe<Wide, { id: string; kind: string; defId: string; x: number; y: number; fw: number; fh: number }[]>(page, (p) => {
    const dom = p.domain();
    const snap = p.state().domain[dom].snapshot.data;
    return Object.values(snap.entities as Record<string, any>)
      .filter((e) => e.kind === 'resource' || e.owner === 0)
      .map((e) => ({ id: (e.kind === 'unit' ? 'u' : e.kind === 'building' ? 'b' : 'r') + e.id, kind: e.kind, defId: e.defId, x: e.x / 1000, y: e.y / 1000, fw: e.fw, fh: e.fh }));
  });
}

/** The world point (tiles) under a screen point, with the map and camera as they are now. */
export async function pxToWorld(page: Page, p: Pt): Promise<[number, number]> {
  const box = await rtsMap(page).boundingBox();
  if (!box) throw new Error('the map is not visible');
  const cam = await cameraOf(page);
  return [cam.x + (p.x - box.x - box.width / 2) / (32 * cam.zoom), cam.y + (p.y - box.y - box.height / 2) / (32 * cam.zoom)];
}
export const clickAtWorld = async (page: Page, w: readonly [number, number], button: 'left' | 'right' = 'left') => clickAt(page, await worldPx(page, w), button);
export async function dragBoxWorld(page: Page, a: readonly [number, number], b: readonly [number, number]) {
  await dragBox(page, await worldPx(page, a), await worldPx(page, b));
}
/**
 * Move the pointer onto a control and click it, the way a hand does. A hover tooltip of the cell the pointer just left can still cover the
 * target for a moment (G-RTS surface note), so the click waits until the target is what is under the pointer.
 */
export async function pointerClick(page: Page, l: Locator) {
  await l.scrollIntoViewIfNeeded(); // a list row below the fold: a person scrolls the list first
  const c = await centreOf(l);
  const under = () => l.evaluate((el, p) => { const top = document.elementFromPoint(p.x, p.y); return !!top && (el === top || el.contains(top)); }, c);
  await page.mouse.move(c.x, c.y, { steps: 3 });
  // A tooltip that stays under the pointer (it can be hovered) covers the cell next to it: a person goes round, from the map side. (G-RTS-170)
  for (let i = 0; i < 3 && !(await under()); i++) {
    await page.mouse.move(c.x, Math.max(0, c.y - 260), { steps: 4 });
    await page.mouse.move(c.x, c.y, { steps: 6 });
  }
  expect(await under(), 'the control is under the pointer, not covered by a tooltip').toBe(true);
  await page.mouse.click(c.x, c.y);
}
/** Wait for the next two paint frames: the map has drawn what the last pointer move or key changed. */
export const nextFrames = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
/** The placement ghost's sentence, read from the map's status line. Empty when nothing is being placed. */
export async function ghostText(page: Page): Promise<string> {
  const rows = await rtsMap(page).getByRole('status').allInnerTexts();
  return rows.join(' ').trim();
}
/** Hover points around a centre until the ghost reads valid (real pointer moves, read from the on-screen sentence). */
export async function findBuildSpot(page: Page, around: readonly [number, number], radiusTiles = 8, skip: Pt[] = [], aim: (page: Page, w: readonly [number, number]) => Promise<Pt> = worldPx): Promise<Pt> {
  const seen = new Set<string>();
  for (let r = 2.5; r <= radiusTiles; r += 1) {
    for (let a = 0; a < 16; a++) {
      const w: [number, number] = [around[0] + r * Math.cos((a / 16) * Math.PI * 2), around[1] + r * Math.sin((a / 16) * Math.PI * 2)];
      const p = await aim(page, w);
      const box = await rtsMap(page).boundingBox();
      if (!box || p.x < box.x + 80 || p.x > box.x + box.width - 80 || p.y < box.y + 60 || p.y > box.y + box.height - 40) continue; // edge scrolling lives at the border
      if (skip.some((s) => Math.hypot(s.x - p.x, s.y - p.y) < 80)) continue;
      await page.mouse.move(p.x, p.y);
      await nextFrames(page);
      const t = await ghostText(page);
      if (/You can build here/.test(t)) return p;
      seen.add(t);
    }
  }
  throw new Error(`no valid building spot found within ${radiusTiles} tiles of ${around.map((n) => n.toFixed(1)).join(', ')}; the ghost said: ${[...seen].join(' | ')}`);
}
/** The key a command shows on the card ("Key M."), read from the card's own text. */
export async function cardKey(page: Page, name: string): Promise<string> {
  const text = (await cardOf(page).textContent()) ?? '';
  const m = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\…]/g, '\\$&')}[\\s\\S]{0,40}?Key ([^.\\s]+)\\.`).exec(text);
  if (!m) throw new Error(`no key shown for "${name}" on the card: ${text.slice(0, 200)}`);
  return m[1]!;
}
/** Press the speed radio with this label ("4×"). */
export const setSpeedByClick = (page: Page, label: string) => pointerClick(page, page.getByRole('radio', { name: `Speed ${label}`, exact: true }));
/** The amount of a resource, as the bar prints it ("Gold 500"). */
export async function shownAmount(page: Page, name: string): Promise<number> {
  const t = await page.getByRole('region', { name: 'Resources and supply' }).getByRole('list', { name: 'Resources' }).getByRole('listitem').filter({ hasText: name }).innerText();
  return Number(/(\d+)\s*$/.exec(t.trim())![1]);
}
/** Open a drawer panel (Orders, Queue, Units, Details) with the pointer if it is closed. */
export async function openDrawer(page: Page, name: 'Orders' | 'Queue' | 'Units' | 'Details') {
  const b = page.getByRole('group', { name: 'Panels' }).getByRole('button', { name, exact: true });
  if ((await b.getAttribute('aria-pressed')) !== 'true') await pointerClick(page, b);
  await expect(b).toHaveAttribute('aria-pressed', 'true');
}

// ------------------------------------------------------------------------------------------------------------------ RTS 3D (W6)
// The suite's default storage state pins the RTS view to 2D (`dc:rts-view`='2d' in playwright.config.ts) because the helpers above aim with the
// 2D pixel maths. A spec that builds its own state (empty storage, a fresh context) uses `rtsStorage`; a spec for the default 3D view asks for `view: null`.

/** The origin the suite talks to, the way playwright.config.ts picks it. */
export const appOrigin = (): string => new URL(process.env.BASE_URL ?? `http://localhost:${Number(process.env.E2E_PORT) || (process.env.PROD === '1' ? 5301 : 5300)}`).origin;
/** A storage state for a spec or a fresh context: help dismissed (default) and the RTS view pinned (`'2d'` default, `'3d'`, or `null` for the app's own default). */
export function rtsStorage(o: { helpSeen?: boolean; view?: '2d' | '3d' | null } = {}) {
  const view = o.view === undefined ? '2d' : o.view;
  const localStorage: { name: string; value: string }[] = [];
  if (o.helpSeen ?? true) localStorage.push({ name: 'dc:help-seen', value: '1' });
  if (view) localStorage.push({ name: 'dc:rts-view', value: view });
  return { cookies: [], origins: localStorage.length ? [{ origin: appOrigin(), localStorage }] : [] };
}

export type RtsMode = 'rts-webgl' | 'rts-canvas';
/** Which renderer draws the map now: the `data-renderer` of the battlefield root. */
export const rtsRenderer = (page: Page) => page.getByTestId('rts-battlefield').getAttribute('data-renderer') as Promise<RtsMode | null>;
/** The 2D/3D switch button in the map controls (shows the mode it switches TO). */
export const viewToggle = (page: Page) => page.getByTestId('rts-view-toggle');

/**
 * Where a world point (tiles) is on screen in the 3D view, from the renderer's own read-only projection hook (`root.__rts3d.toViewport`).
 * The point is in CSS px of the battlefield root, so the root's box is added. In 2D mode use `worldPx`.
 */
export async function worldPx3d(page: Page, w: readonly [number, number]): Promise<Pt> {
  const root = page.getByTestId('rts-battlefield');
  const box = await root.boundingBox();
  if (!box) throw new Error('the 3D map is not visible');
  const v = await root.evaluate((el, p) => {
    const hook = (el as unknown as { __rts3d?: { toViewport(x: number, y: number): { x: number; y: number } } }).__rts3d;
    return hook ? hook.toViewport(p[0], p[1]) : null;
  }, [w[0], w[1]] as [number, number]);
  if (!v) throw new Error('no __rts3d hook on the battlefield: the map is not in 3D mode');
  return { x: box.x + v.x, y: box.y + v.y };
}
/** The world point (tiles) under a screen point in the 3D view (read-only `__rts3d.toWorld`). */
export async function pxToWorld3d(page: Page, p: Pt): Promise<[number, number]> {
  const root = page.getByTestId('rts-battlefield');
  const box = await root.boundingBox();
  if (!box) throw new Error('the 3D map is not visible');
  const w = await root.evaluate((el, q) => {
    const hook = (el as unknown as { __rts3d?: { toWorld(x: number, y: number): { x: number; y: number } } }).__rts3d;
    return hook ? hook.toWorld(q[0], q[1]) : null;
  }, [p.x - box.x, p.y - box.y] as [number, number]);
  if (!w) throw new Error('no __rts3d hook on the battlefield: the map is not in 3D mode');
  return [w.x, w.y];
}
/** Draw-call and triangle counts of the last 3D frame (`renderer.info`), read only. */
export const glInfo3d = (page: Page) => page.getByTestId('rts-battlefield').evaluate((el) => (el as unknown as { __rts3d?: { info(): { calls: number; triangles: number } | null } }).__rts3d?.info() ?? null);
export const clickAtWorld3d = async (page: Page, w: readonly [number, number], button: 'left' | 'right' = 'left') => clickAt(page, await worldPx3d(page, w), button);
export async function dragBoxWorld3d(page: Page, a: readonly [number, number], b: readonly [number, number]) {
  await dragBox(page, await worldPx3d(page, a), await worldPx3d(page, b));
}
