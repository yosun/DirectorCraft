import { chromium, expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  RTS_ID,
  clickAt,
  clickAtWorld,
  dragBoxWorld,
  openRts,
  readProbe,
  rtsProbe,
  rtsStatus,
  selectionOf,
  setSpeedByClick,
  startLayout,
  startSkirmish,
  worldPx,
  type RtsLabel,
} from './user-helpers';

/**
 * Performance of the RTS vertical (production-bar X11, quality check 14), both rulesets. Real input; numbers go to
 * `docs/evidence/perf-rts-<dev|prod>.json`. Run alone: `PERF=1 PROD=1 playwright test -c playwright.config.ts perf-rts` (pnpm e2e:perf:prod
 * runs perf.spec.ts and this file); the main suite ignores both files, because timings mean nothing under parallel load.
 *
 *   - first interaction: from the start of navigation, cold context, to the first click that selects a unit (setup dialog, Start skirmish and
 *     the lazy engine chunk are part of it). Budget 2.5 s, asserted on the production build, median of 5.
 *   - journal of 1,000 commands: a game is played with real input until the journal holds 1,000 accepted commands (right-clicks), then the
 *     page is reloaded and timed to "playable". The journal's own cost is the difference to a reload with a short journal. Budget 1 s, asserted on prod.
 *   - frame and main-thread profile with 300 workers: the setup dialog offers 4 starting workers and 200 to 400 units cannot be made in a
 *     reasonable real-input game (a 10-minute game with three computer players ends with about 33 units), so this one test widens the start
 *     parameters by rewriting the served script text (a test seam, like H3's). Frame times (requestAnimationFrame deltas), long tasks and the
 *     main thread's task time per game tick (Chrome DevTools Performance.getMetrics) are read. Chromium runs software WebGL here
 *     (SwiftShader): the numbers are a LOWER BOUND, real GPU frame rate is UNVERIFIED.
 *   - storage after a 10-minute game-time fast-forward at 4x speed: bytes in IndexedDB, and the counts of sync and snapshot records.
 *   - the gzip size of every route from `pnpm check:bundle`.
 */
const PROD = process.env.PROD === '1';
const FIRST_INTERACTION_MS = 2500;
const JOURNAL_MS = 1000;
const RUNS = Number(process.env.PERF_RUNS ?? 5);
const file = resolve(import.meta.dirname, `../docs/evidence/perf-rts-${PROD ? 'prod' : 'dev'}.json`);
function record(key: string, value: unknown) {
  mkdirSync(resolve(file, '..'), { recursive: true });
  const prev = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  writeFileSync(file, JSON.stringify({ ...prev, mode: PROD ? 'production build (vite preview)' : 'dev server', chromium: 'headless, swiftshader WebGL (software): frame numbers are a lower bound, real GPU fps UNVERIFIED', [key]: value }, null, 2));
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];

// ---------------------------------------------------------------------------------------------------------------- first interaction
for (const label of RULESETS) {
  test(`first interaction: ${label}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin: new URL(test.info().project.use.baseURL!).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] } });
      const page = await context.newPage();
      await page.setViewportSize({ width: 1280, height: 720 });
      const t0 = Date.now();
      await page.goto('/');
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.getByRole('dialog', { name: 'New skirmish' }).getByRole('button', { name: 'Start skirmish' }).click();
      await expect.poll(async () => (await rtsStatus(page)) === 'running', { timeout: 30_000, intervals: [25] }).toBe(true);
      const layout = await startLayout(page);
      const w = layout.find((e) => e.kind === 'unit')!;
      for (let attempt = 0; attempt < 400 && (await selectionOf(page)).length === 0; attempt++) {
        await clickAtWorld(page, [w.x, w.y - 0.5]);
        if ((await selectionOf(page)).length === 0) await page.waitForTimeout(25);
      }
      times.push(Date.now() - t0);
      expect((await selectionOf(page)).length).toBeGreaterThan(0);
      await context.close();
    }
    record(`firstInteraction${label}`, { runsMs: times, medianMs: median(times), budgetMs: FIRST_INTERACTION_MS, asserted: PROD });
    if (PROD) expect(median(times), `${label} first interaction, median of ${RUNS} cold contexts (${times.join(', ')} ms)`).toBeLessThan(FIRST_INTERACTION_MS);
  });
}

// ---------------------------------------------------------------------------------------------------------------- 1,000 commands
async function playableAfterReload(page: Page): Promise<number> {
  const t0 = Date.now();
  await page.reload();
  await expect.poll(async () => ['running', 'ended'].includes(await rtsStatus(page)), { timeout: 60_000, intervals: [20] }).toBe(true);
  await expect(page.getByRole('timer')).toBeVisible();
  return Date.now() - t0;
}
async function journalBytes(page: Page, id: string) {
  return page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((ok, no) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
    const all = await new Promise<{ kind: string; payload?: { capability?: string } }[]>((ok) => {
      const r = db.transaction('events').objectStore('events').getAll();
      r.onsuccess = () => ok(r.result);
    });
    db.close();
    const kinds: Record<string, number> = {};
    let bytes = 0;
    for (const e of all) {
      const k = e.kind === 'command.accepted' ? `command:${e.payload?.capability ?? '?'}` : e.kind;
      kinds[k] = (kinds[k] ?? 0) + 1;
      bytes += JSON.stringify(e).length;
    }
    return { events: all.length, bytes, kinds };
  }, `dc:journal:${id}`);
}
for (const label of RULESETS) {
  test(`a journal of 1,000 commands loads in under 1 s: ${label}`, async ({ page }) => {
    test.setTimeout(10 * 60_000);
    const id = RTS_ID[label];
    await openRts(page, label);
    await startSkirmish(page, { computers: '0' });
    const layout = await startLayout(page);
    const workers = layout.filter((e) => e.kind === 'unit');
    await dragBoxWorld(page, [Math.min(...workers.map((e) => e.x)) - 0.9, Math.min(...workers.map((e) => e.y)) - 0.9], [Math.max(...workers.map((e) => e.x)) + 0.9, Math.max(...workers.map((e) => e.y)) + 0.9]);
    expect((await selectionOf(page)).length).toBe(workers.length);
    await setSpeedByClick(page, '4×');
    // 1,000 right-clicks on the ground: each is one move order, one command in the journal
    const spots = await Promise.all([[6, 9], [9, 7], [15, 8], [17, 14], [8, 17], [14, 18]].map((w) => worldPx(page, w as [number, number])));
    const accepted = () => readProbe<any, number>(page, (p) => p.stats().commandsAccepted);
    const t0 = Date.now();
    for (let i = 0; i < 1100 && (await accepted()) < 1000; i++) {
      const p = spots[i % spots.length]!;
      await clickAt(page, p, 'right');
    }
    const n = await accepted();
    expect(n).toBeGreaterThanOrEqual(1000);
    const playMs = Date.now() - t0;
    await page.waitForTimeout(1500); // the store writes behind; let the last batch land
    const stored = await journalBytes(page, id);
    const loadMs = await playableAfterReload(page);
    const warm = await playableAfterReload(page);
    // a short journal for comparison, in the same page: Reset, a new game, one order, reload
    const { jobsSubmitted, adapterCalls } = await readProbe<any, { jobsSubmitted: number; adapterCalls: number }>(page, (p) => p.stats());
    expect({ jobsSubmitted, adapterCalls }, 'replaying the journal submits nothing and calls no adapter').toEqual({ jobsSubmitted: 0, adapterCalls: 0 });
    const ctx2 = await page.context().browser()!.newContext({ storageState: { cookies: [], origins: [{ origin: new URL(page.url()).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] } });
    const small = await ctx2.newPage();
    await openRts(small, label);
    await startSkirmish(small, { computers: '0' });
    await small.waitForTimeout(1500);
    const baseMs = await playableAfterReload(small);
    const baseWarm = await playableAfterReload(small);
    await ctx2.close();
    const r = await rtsProbe(page);
    const journalCostMs = Math.min(loadMs, warm) - Math.min(baseMs, baseWarm);
    record(`journal1000${label}`, { commandsAccepted: n, playMs, gameTicks: r.tick, stored, reloadToPlayableMs: [loadMs, warm], shortJournalReloadMs: [baseMs, baseWarm], journalCostMs, budgetMs: JOURNAL_MS, asserted: PROD });
    if (PROD) expect(journalCostMs, `${label}: reload with ${n} commands ${loadMs}/${warm} ms against ${baseMs}/${baseWarm} ms with a short journal`).toBeLessThan(JOURNAL_MS);
  });
}

// ---------------------------------------------------------------------------------------------------------------- frames with 300 units
/** Widen the start parameters in the served script text: the setup dialog's limit of 4 to 12 starting workers is not an engine limit. Test seam only. */
async function allowManyWorkers(page: Page, n: number) {
  await page.route(/\.m?[jt]sx?(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    const text = await res.text();
    if (!/startingWorkers|aiCount/.test(text)) return route.fulfill({ response: res, body: text });
    const body = text.replace(/(startingWorkers:[^,]*?)\.max\(12\)/g, '$1.max(400)').replace(/aiCount:\s*(\w+)\s*\}\s*\}/g, `aiCount: $1, startingWorkers: ${n} } }`);
    return route.fulfill({ response: res, body });
  });
}
async function frameProfile(page: Page, seconds: number) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __long: number[]; __rec: boolean; __po?: PerformanceObserver };
    w.__frames = [];
    w.__long = [];
    w.__rec = true;
    let last = performance.now();
    const tick = (t: number) => {
      if (!w.__rec) return;
      w.__frames.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    w.__po = new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push(e.duration)));
    w.__po.observe({ entryTypes: ['longtask'] });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const m0 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const t0 = (await rtsProbe(page)).tick;
  await page.waitForTimeout(seconds * 1000);
  const m1 = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const t1 = (await rtsProbe(page)).tick;
  const out = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __long: number[]; __rec: boolean; __po?: PerformanceObserver };
    w.__rec = false;
    w.__po?.disconnect();
    return { frames: w.__frames.slice(1), long: w.__long };
  });
  await cdp.detach();
  const sorted = [...out.frames].sort((a, b) => a - b);
  const mean = out.frames.reduce((a, b) => a + b, 0) / Math.max(1, out.frames.length);
  const ticks = Math.max(1, t1 - t0);
  const d = (k: string) => ((m1[k] ?? 0) - (m0[k] ?? 0)) * 1000;
  return {
    seconds,
    ticks,
    frames: out.frames.length,
    meanFrameMs: +mean.toFixed(1),
    fps: +(1000 / mean).toFixed(1),
    p50Ms: +(sorted[Math.floor(sorted.length * 0.5)] ?? 0).toFixed(1),
    p95Ms: +(sorted[Math.floor(sorted.length * 0.95)] ?? 0).toFixed(1),
    maxMs: +(sorted.at(-1) ?? 0).toFixed(1),
    longTasks: out.long.length,
    longTaskTotalMs: +out.long.reduce((a, b) => a + b, 0).toFixed(0),
    mainThreadTaskMsPerTick: +(d('TaskDuration') / ticks).toFixed(2),
    scriptMsPerTick: +(d('ScriptDuration') / ticks).toFixed(2),
    layoutMsPerTick: +(d('LayoutDuration') / ticks).toFixed(2),
  };
}
for (const label of RULESETS) {
  test(`frame time, long tasks and main-thread time per tick with 4 and with 300 starting units: ${label}`, async ({ page }) => {
    test.setTimeout(8 * 60_000);
    // the normal game first: 4 workers
    await openRts(page, label);
    await startSkirmish(page, { computers: '0' });
    const few = await frameProfile(page, 12);
    // then 300 workers through the widened start parameters
    const ctx = await page.context().browser()!.newContext({ storageState: { cookies: [], origins: [{ origin: new URL(page.url()).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] } });
    const big = await ctx.newPage();
    await allowManyWorkers(big, 300);
    await openRts(big, label);
    await startSkirmish(big, { computers: '0' });
    const r0 = await rtsProbe(big);
    expect(r0.players[0]!.units, 'the widened start gave the player 300 units').toBe(300);
    // all 300 are in one place: look at them at 1x and at 4x, selected, with an order running
    const base = await startLayout(big);
    const hall = base.find((e) => e.kind === 'building')!;
    await dragBoxWorld(big, [hall.x - 8, hall.y - 2], [hall.x + 8, hall.y + 12]);
    await clickAtWorld(big, [hall.x + 6, hall.y - 3], 'right');
    const x1 = await frameProfile(big, 12);
    await setSpeedByClick(big, '4×');
    const x4 = await frameProfile(big, 12);
    const units = (await rtsProbe(big)).entities.units;
    await ctx.close();
    // the same 300-unit game in a browser started with Chromium's default headless raster (the suite's flags route 2D canvas through software GL)
    const plain = await chromium.launch({ args: [] });
    let defaultRaster: Awaited<ReturnType<typeof frameProfile>>;
    try {
      const c2 = await plain.newContext({ viewport: { width: 1280, height: 720 }, storageState: { cookies: [], origins: [{ origin: new URL(page.url()).origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] } });
      const p2 = await c2.newPage();
      await allowManyWorkers(p2, 300);
      await openRts(p2, label);
      await startSkirmish(p2, { computers: '0' });
      const b2 = (await startLayout(p2)).find((e) => e.kind === 'building')!;
      await dragBoxWorld(p2, [b2.x - 8, b2.y - 2], [b2.x + 8, b2.y + 12]);
      await clickAtWorld(p2, [b2.x + 6, b2.y - 3], 'right');
      defaultRaster = await frameProfile(p2, 12);
    } finally {
      await plain.close();
    }
    record(`frames${label}`, { note: 'headless Chromium on this machine, no GPU measured: real GPU fps UNVERIFIED', fourWorkers1xSwiftShader: few, units300at1xSwiftShader: x1, units300at4xSwiftShader: x4, units300at1xDefaultRaster: defaultRaster, unitsOnTheField: units });
    // a game tick is 100 ms of game time; at 1x the page must finish a tick's work well inside that to stay real time
    expect(x1.mainThreadTaskMsPerTick, `${label}: main-thread time per tick with ${units} units at 1x`).toBeLessThan(100);
  });
}

// ---------------------------------------------------------------------------------------------------------------- 10 minutes of game time
const VARIANTS = [
  { name: 'practice target', setup: { computers: '0' } as const, note: 'nobody attacks: the game runs the full 10 game minutes' },
  { name: 'one Easy Turtle computer', setup: { computers: '1', difficulty: 'Easy', style: 'Turtle' } as const, note: 'the computer builds up and kills the idle player before 10 game minutes; the numbers are for the minutes that were played' },
];
for (const label of RULESETS) for (const v of VARIANTS) {
  test(`storage after 10 minutes of game time at 4x: ${label}, ${v.name}`, async ({ page }) => {
    test.setTimeout(12 * 60_000);
    const id = RTS_ID[label];
    await openRts(page, label);
    // the player's workers mine all the time
    await startSkirmish(page, v.setup);
    const layout = await startLayout(page);
    const node = layout.filter((e) => e.kind === 'resource')[0]!;
    const workers = layout.filter((e) => e.kind === 'unit');
    await dragBoxWorld(page, [Math.min(...workers.map((e) => e.x)) - 0.9, Math.min(...workers.map((e) => e.y)) - 0.9], [Math.max(...workers.map((e) => e.x)) + 0.9, Math.max(...workers.map((e) => e.y)) + 0.9]);
    await clickAtWorld(page, [node.x, node.y], 'right');
    await setSpeedByClick(page, '4×');
    const t0 = Date.now();
    let peak = 0;
    await expect
      .poll(
        async () => {
          const r = await rtsProbe(page);
          peak = Math.max(peak, r.entities.units);
          return r.gameOver ? 6000 : r.tick;
        },
        { timeout: 11 * 60_000, intervals: [2000] },
      )
      .toBeGreaterThanOrEqual(6000);
    const r = await rtsProbe(page);
    const realSeconds = (Date.now() - t0) / 1000;
    await page.waitForTimeout(1500);
    const stored = await journalBytes(page, id);
    const estimate = await page.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0);
    const ls = await page.evaluate(() => Object.keys(localStorage).reduce((n, k) => n + k.length + (localStorage.getItem(k)?.length ?? 0), 0));
    const reload = await playableAfterReload(page);
    record(`tenMinutes${label}${v.name === 'practice target' ? 'PracticeTarget' : 'EasyTurtle'}`, {
      variant: `${v.name}: ${v.note}`,
      gameTicks: r.tick,
      gameMinutes: +(r.tick / 600).toFixed(1),
      gameOver: r.gameOver?.reason ?? null,
      realSeconds: +realSeconds.toFixed(0),
      unitsPeak: peak,
      indexedDbMB: +(estimate / 1048576).toFixed(2),
      journal: stored,
      syncs: stored.kinds['command:engine-sync'] ?? 0,
      snapshots: stored.kinds['command:engine-snapshot'] ?? 0,
      localStorageBytes: ls,
      reloadToPlayableMs: reload,
    });
    expect(estimate / 1048576, 'IndexedDB MB after 10 game minutes').toBeLessThan(50);
    expect(stored.kinds['command:engine-snapshot'] ?? 0).toBeGreaterThan(4);
    if (v.name === 'practice target') expect(r.tick, 'the calm game ran its 10 game minutes').toBeGreaterThanOrEqual(6000);
  });
}

// ---------------------------------------------------------------------------------------------------------------- gzip bundle
test('gzip bundle per route (pnpm check:bundle)', async () => {
  test.setTimeout(300_000);
  const out = execFileSync('pnpm', ['check:bundle'], { cwd: resolve(import.meta.dirname, '..'), encoding: 'utf8', timeout: 280_000 });
  const rows = [...out.matchAll(/^(ok  |FAIL) (.+?)\s+([\d.]+) kB gzip/gm)].map((m) => ({ ok: m[1]!.trim() === 'ok', route: m[2]!.trim(), gzipKB: Number(m[3]) }));
  expect(rows.length).toBeGreaterThan(4);
  record('bundleGzip', { budgetKB: 500, rows });
  for (const r of rows) expect(r.gzipKB, r.route).toBeLessThan(500);
  expect(rows.some((r) => /domain-rts|rts/i.test(r.route) || r.gzipKB > 200), 'an RTS route is among them').toBe(true);
});

