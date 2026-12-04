import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  clickAt,
  clickAtWorld,
  dragBoxWorld,
  dragBoxWorld3d,
  glInfo3d,
  openRts,
  rtsProbe,
  rtsRenderer,
  rtsStorage,
  selectionOf,
  startLayout,
  startSkirmish,
  worldPx3d,
  type RtsLabel,
} from './user-helpers';

/**
 * Frame cost of the 3D renderer with 400 units on a 128 by 128 map, next to the 2D renderer in the same conditions (same browser flags,
 * same game, same machine). Run alone: `PERF=1 playwright test -c playwright.config.ts perf-rts-3d` (one worker, nothing else running: timings
 * mean nothing under parallel load). Numbers go to `.crew/evidence/perf-rts3d.json`.
 *
 * Chromium runs software WebGL here (SwiftShader, the suite's `--use-angle=swiftshader`): the 3D frame times are a LOWER BOUND on a real GPU
 * and absolute numbers are poor. So the asserted budgets are generous ceilings that catch a regression of kind (a draw call per unit, a layer
 * that rebuilds its geometry every frame), not a frame-rate promise. The real-GPU frame rate is UNVERIFIED.
 *
 * 400 units: the setup dialog offers 4 starting workers, so this test widens the start parameters by rewriting the served script text
 * (a test seam, the same one perf-rts.spec.ts uses); everything else is real input.
 */
const file = resolve(import.meta.dirname, '../.crew/evidence/perf-rts3d.json');
function record(key: string, value: unknown) {
  mkdirSync(resolve(file, '..'), { recursive: true });
  const prev = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  writeFileSync(
    file,
    JSON.stringify({ ...prev, chromium: 'headless, swiftshader WebGL (software): frame numbers are a lower bound, real GPU fps UNVERIFIED', scenario: '400 starting workers, 128 by 128 map, no computer players, 1280x720', [key]: value }, null, 2),
  );
}
const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];
const UNITS = 400;
const SECONDS = Number(process.env.PERF_SECONDS ?? 12);

/** Widen the start parameters in the served script text (the dialog stops at 4 to 12 workers; the engine does not). Test seam only. */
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

type Mode = '3d' | '2d';
/** One game of 400 workers in one mode: select them all with a drag, send them walking, and profile the frames at the start zoom and zoomed out. */
async function measure(page: Page, label: RtsLabel, mode: Mode) {
  const browser = page.context().browser()!;
  const ctx = await browser.newContext({ storageState: rtsStorage({ view: mode }), viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage();
  try {
    await allowManyWorkers(p, UNITS);
    await openRts(p, label);
    await startSkirmish(p, { computers: '0', mapSize: '128' });
    expect(await rtsRenderer(p)).toBe(mode === '3d' ? 'rts-webgl' : 'rts-canvas');
    const r0 = await rtsProbe(p);
    expect(r0.players[0]!.units, 'the widened start gave the player 400 units').toBe(UNITS);
    const base = await startLayout(p);
    const hall = base.find((e) => e.kind === 'building')!;
    const units = base.filter((e) => e.kind === 'unit');
    const xs = units.map((u) => u.x);
    const ys = units.map((u) => u.y);
    const lo: [number, number] = [Math.min(...xs) - 1, Math.min(...ys) - 1];
    const hi: [number, number] = [Math.max(...xs) + 1, Math.max(...ys) + 1];
    // a player's drag around the group, then a right-click: the whole group walks
    if (mode === '3d') await dragBoxWorld3d(p, lo, hi);
    else await dragBoxWorld(p, lo, hi);
    const selected = (await selectionOf(p)).length;
    const target: [number, number] = [hall.x + 6, hall.y - 3];
    if (mode === '3d') await clickAt(p, await worldPx3d(p, target), 'right');
    else await clickAtWorld(p, target, 'right');
    await p.waitForTimeout(1500);
    const atStart = await frameProfile(p, SECONDS);
    const glStart = mode === '3d' ? await glInfo3d(p) : null;
    // zoomed out as far as the buttons go: the whole crowd on screen
    for (let i = 0; i < 6; i++) await p.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await p.waitForTimeout(1000);
    const zoomedOut = await frameProfile(p, SECONDS);
    const glOut = mode === '3d' ? await glInfo3d(p) : null;
    const units2 = (await rtsProbe(p)).entities.units;
    return { mode, selectedByDrag: selected, unitsOnTheField: units2, atStartZoom: atStart, zoomedOut, glAtStartZoom: glStart, glZoomedOut: glOut };
  } finally {
    await ctx.close();
  }
}

for (const label of RULESETS) {
  test(`3D against 2D frame cost with ${UNITS} units on a 128 by 128 map: ${label}`, async ({ page }) => {
    test.setTimeout(10 * 60_000);
    // the ordinary game first (4 workers, 64 map), 3D: the baseline draw-call and triangle count
    const ctx0 = await page.context().browser()!.newContext({ storageState: rtsStorage({ view: '3d' }), viewport: { width: 1280, height: 720 } });
    const p0 = await ctx0.newPage();
    await openRts(p0, label);
    await startSkirmish(p0, { computers: '0' });
    expect(await rtsRenderer(p0)).toBe('rts-webgl');
    await p0.waitForTimeout(1500);
    const ordinary = { profile: await frameProfile(p0, 8), gl: await glInfo3d(p0) };
    await ctx0.close();

    const r3 = await measure(page, label, '3d');
    const r2 = await measure(page, label, '2d');
    const ratio = (a: number, b: number) => +(a / Math.max(0.001, b)).toFixed(2);
    const summary = {
      note: 'Software WebGL (SwiftShader) against Canvas2D: 3D mean frame time divided by 2D mean frame time, same game, same machine. Real GPU numbers are UNVERIFIED.',
      meanFrameMsRatio3dTo2dAtStartZoom: ratio(r3.atStartZoom.meanFrameMs, r2.atStartZoom.meanFrameMs),
      meanFrameMsRatio3dTo2dZoomedOut: ratio(r3.zoomedOut.meanFrameMs, r2.zoomedOut.meanFrameMs),
      drawCalls400Units: r3.glAtStartZoom?.calls ?? null,
      triangles400Units: r3.glAtStartZoom?.triangles ?? null,
      drawCalls400UnitsZoomedOut: r3.glZoomedOut?.calls ?? null,
      triangles400UnitsZoomedOut: r3.glZoomedOut?.triangles ?? null,
      drawCallsOrdinaryGame: ordinary.gl?.calls ?? null,
      trianglesOrdinaryGame: ordinary.gl?.triangles ?? null,
    };
    record(label, { summary, ordinaryGame4Workers3d: ordinary, units400Renderer3d: r3, units400Renderer2d: r2 });

    // Generous ceilings: they catch a change of kind, not a frame rate (software GL, a loaded machine).
    expect(r3.selectedByDrag, 'the drag selected the crowd').toBeGreaterThan(UNITS * 0.5);
    expect(r3.glAtStartZoom, 'the renderer reports its draw calls').not.toBeNull();
    // 400 units must not cost a draw call each: instanced sprites, merged terrain. Ordinary game plus a margin for the extra crowd.
    expect(r3.glAtStartZoom!.calls, `draw calls with ${UNITS} units`).toBeLessThan(300);
    expect(r3.glZoomedOut!.calls, `draw calls with ${UNITS} units, zoomed out`).toBeLessThan(300);
    // the main thread must still finish a game tick's work inside the tick (100 ms of game time) even though the GPU is software
    expect(r3.atStartZoom.mainThreadTaskMsPerTick, `${label}: 3D main-thread ms per tick`).toBeLessThan(100);
    // a frame must not take many seconds even on software GL
    expect(r3.atStartZoom.p95Ms, `${label}: 3D p95 frame ms at the start zoom`).toBeLessThan(3000);
    expect(r3.zoomedOut.p95Ms, `${label}: 3D p95 frame ms zoomed out`).toBeLessThan(3000);
  });
}
