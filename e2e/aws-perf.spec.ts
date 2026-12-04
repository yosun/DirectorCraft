import { chromium, expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

/**
 * AWSCraft gate 2 performance numbers (stream GATE). Run alone with one worker, nothing else running:
 *   dev server:        GATE_SPECS='aws-perf\.spec\.ts$' playwright test -c ../.tmp/gate/playwright.config.ts
 *   production build:  GATE_PROD=1 (build first into .tmp/gate/dist; VITE_DC_FIXTURE is NOT set)
 * Measured: gzip size of the JS the AWS route loads, time to first interaction (cold contexts), discovery of the sandbox account to a drawn
 * map, frame time at 110 bodies (the discovered account) and at 423 bodies (the acceptance scene, dev server or a fixture build only), and a
 * journal of 1,000 commands loading into a page. Numbers go to .crew/evidence/aws-perf-<dev|prod>.json. The frame numbers use Chromium's
 * default headless raster (CPU): the suite's swiftshader flags push 2D canvas through a software GL path (see perf.spec.ts), and are recorded too.
 * The journal comes from packages/domain-aws/src/journal-scale.test.ts (GATE_WRITE_JOURNAL=.tmp/gate/journal-1000.json).
 */
const PROD = process.env['GATE_PROD'] === '1';
const FIXTURE = process.env['GATE_FIXTURE'] === '1'; // a production build made with VITE_DC_FIXTURE=1, which carries the 423-body scene
const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, '.tmp/gate/dist');
const file = resolve(root, `.crew/evidence/aws-perf-${PROD ? (FIXTURE ? 'prod-fixture' : 'prod') : 'dev'}.json`);
const journalFile = resolve(root, '.tmp/gate/journal-1000.json');
const FIRST_INTERACTION_MS = 2500;
const JS_BUDGET_GZIP = 500 * 1024;
const JOURNAL_BUDGET_MS = 1000;

function record(key: string, value: unknown) {
  mkdirSync(resolve(file, '..'), { recursive: true });
  const prev = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>) : {};
  writeFileSync(file, JSON.stringify({ ...prev, mode: PROD ? (FIXTURE ? 'production build with VITE_DC_FIXTURE=1 (vite preview)' : 'production build (vite preview)') : 'dev server', [key]: value }, null, 2));
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const marker = (page: Page, label: string) => page.getByRole('img', { name: new RegExp(`: ${label}$`) });
const CLEAN = { cookies: [], origins: [] };
const HELP_SEEN = (origin: string) => ({ cookies: [], origins: [{ origin, localStorage: [{ name: 'dc:help-seen', value: '1' }] }] });

test.use({ storageState: CLEAN });

test('gzip size of the JavaScript the AWS route loads (budget 500 kB)', async ({ browser, baseURL }) => {
  test.skip(!PROD, 'sizes are read from the production build');
  const context = await browser.newContext({ storageState: CLEAN });
  const page = await context.newPage();
  const urls = new Set<string>();
  page.on('response', (r) => {
    if (/\.js(\?|$)/.test(new URL(r.url()).pathname)) urls.add(new URL(r.url()).pathname);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  // The AWS route is a direct visit (`/?domain=aws`): FilmCraft's three.js is not part of it. The default landing (FilmCraft) is measured too,
  // and the second route a person pays after switching from it is recorded, not budgeted: the budget is per route.
  await page.goto('/?domain=aws');
  await page.getByRole('button', { name: 'Got it' }).click();
  await expect(marker(page, 'storefront-web-1')).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle');
  const before = new Set<string>();
  await context.close();
  const gz = (p: string) => gzipSync(readFileSync(resolve(dist, `.${p}`))).length;
  const sum = (set: Iterable<string>) => [...set].reduce((n, p) => n + gz(p), 0);
  const initial = sum(before);
  const route = sum(urls);
  record('jsGzipBytes', { initialBeforeChoosingADomain: initial, awsRouteTotal: route, awsRouteOnly: route - initial, files: [...urls].map((p) => ({ file: p, gzip: gz(p) })), budget: JS_BUDGET_GZIP, baseURL });
  expect(route, `gzip JS for the AWS route: ${route} bytes`).toBeLessThan(JS_BUDGET_GZIP);
});

test('time from navigation to the first interaction (median of 5 cold contexts, budget 2.5 s)', async ({ browser, baseURL }) => {
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const context = await browser.newContext({ storageState: CLEAN });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    const t0 = Date.now();
    await page.goto('/');
    await page.getByRole('button', { name: 'AWSCraft', exact: true }).click();
    await page.getByRole('button', { name: 'Got it' }).click(); // the first-run help is part of the first interaction
    const m = marker(page, 'storefront-web-1');
    await m.waitFor();
    const b = (await m.boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await expect(page.getByRole('region', { name: 'Selected resource' })).toContainText('storefront-web-1');
    times.push(Date.now() - t0);
    await context.close();
  }
  record('firstInteraction', { runsMs: times, medianMs: median(times), budgetMs: FIRST_INTERACTION_MS, asserted: PROD, baseURL });
  if (PROD) expect(median(times), `median of ${times.join(', ')} ms`).toBeLessThan(FIRST_INTERACTION_MS);
});

test('discover the sandbox account and have it drawn (median of 3)', async ({ browser }) => {
  const times: number[] = [];
  let entities = 0;
  for (let i = 0; i < 3; i++) {
    const context = await browser.newContext({ storageState: HELP_SEEN(new URL(test.info().project.use.baseURL ?? 'http://localhost:5436').origin) });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: 'AWSCraft', exact: true }).click();
    await marker(page, 'storefront-web-1').waitFor();
    const t0 = Date.now();
    await page.getByRole('region', { name: 'Account' }).getByRole('button', { name: 'Discover account' }).click();
    await expect(page.getByRole('region', { name: 'Account' })).toContainText(/\d+ resources in 2 regions/);
    // drawn: the markers of the discovered resources exist, and two animation frames have passed
    await expect(marker(page, 'storefront-image-resizer')).toBeVisible();
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    times.push(Date.now() - t0);
    entities = await page.locator('[data-entity-id]').count();
    await context.close();
  }
  record('discoverToDrawn', { runsMs: times, medianMs: median(times), bodiesDrawn: entities });
});

/** Mean and tail frame time while the wheel zooms and the middle button pans, then idle. */
async function frameStats(page: Page) {
  const map = page.locator('[data-renderer="aws-iso"]');
  const box = (await map.boundingBox())!;
  const mid = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __rec: boolean };
    w.__frames = [];
    w.__rec = true;
    let last = performance.now();
    const tick = (t: number) => {
      if (!w.__rec) return;
      w.__frames.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(mid.x, mid.y);
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, i < 10 ? -120 : 120);
    await page.waitForTimeout(16);
  }
  await page.mouse.down({ button: 'middle' });
  for (let i = 0; i < 40; i++) {
    await page.mouse.move(mid.x + Math.sin(i / 4) * 120, mid.y + Math.cos(i / 4) * 80);
    await page.waitForTimeout(16);
  }
  await page.mouse.up({ button: 'middle' });
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __rec: boolean };
    w.__rec = false;
    return w.__frames.slice(1);
  });
  const sorted = [...frames].sort((a, b) => a - b);
  const mean = frames.reduce((a, b) => a + b, 0) / frames.length;
  const jsCost = await page.evaluate(() => {
    const r = (window as unknown as { __awsRender?: { frames: number; ms: number; max: number } }).__awsRender;
    return r ? { jsMsPerFrame: +(r.ms / Math.max(1, r.frames)).toFixed(2), maxJsMs: +r.max.toFixed(1), framesDrawn: r.frames } : null;
  });
  return { frames: frames.length, meanMs: +mean.toFixed(2), fps: +(1000 / mean).toFixed(1), p50Ms: +sorted[Math.floor(sorted.length * 0.5)]!.toFixed(2), p95Ms: +sorted[Math.floor(sorted.length * 0.95)]!.toFixed(2), maxMs: +sorted.at(-1)!.toFixed(2), ...(jsCost ? { render: jsCost } : {}) };
}

for (const raster of ['default', 'swiftshader'] as const) {
  test(`frame time at 110 bodies (the discovered account), ${raster} raster`, async ({ baseURL }) => {
    const browser = await chromium.launch({ args: raster === 'default' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
    try {
      const page = await (await browser.newContext({ baseURL: baseURL!, storageState: HELP_SEEN(new URL(baseURL!).origin) })).newPage();
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/');
      await page.getByRole('button', { name: 'AWSCraft', exact: true }).click();
      await marker(page, 'storefront-web-1').waitFor();
      await page.getByRole('region', { name: 'Account' }).getByRole('button', { name: 'Discover account' }).click();
      await expect(page.getByRole('region', { name: 'Account' })).toContainText(/\d+ resources in 2 regions/);
      await page.waitForTimeout(2500); // the arrival animation has ended
      const bodies = await page.locator('[data-entity-id]').count(); // drawn bodies; regions, VPCs and subnets are terrain, not bodies
      const entities = await page.evaluate(() => Object.keys((window as unknown as { __dc: { state(): { entities: object } } }).__dc.state().entities).length);
      expect(entities).toBeGreaterThanOrEqual(105);
      expect(bodies).toBeGreaterThanOrEqual(90);
      record(`frames110_${raster}`, { entities, bodies, raster, ...(await frameStats(page)) });
    } finally {
      await browser.close();
    }
  });
}

for (const raster of ['default', 'swiftshader'] as const) {
  test(`frame time at 423 bodies (acceptance scene), ${raster} raster`, async ({ baseURL }) => {
    test.skip(PROD && !FIXTURE, 'the scene route exists only on the dev server and in a VITE_DC_FIXTURE=1 build');
    const browser = await chromium.launch({ args: raster === 'default' ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
    try {
      const page = await (await browser.newContext({ baseURL: baseURL!, storageState: HELP_SEEN(new URL(baseURL!).origin) })).newPage();
      await page.setViewportSize({ width: 1440, height: 800 });
      await page.goto('/?aws-scene&n=400&labels=1');
      await page.locator('[data-renderer="aws-iso"]').waitFor();
      await page.waitForTimeout(1500);
      const bodies = Number(await page.locator('[data-renderer="aws-iso"]').getAttribute('data-entity-count'));
      expect(bodies).toBeGreaterThanOrEqual(400);
      await page.evaluate(() => Object.assign((window as unknown as { __awsRender?: Record<string, number> }).__awsRender ?? {}, { frames: 0, ms: 0, max: 0 }));
      record(`frames423_${raster}`, { bodies, raster, ...(await frameStats(page)) });
    } finally {
      await browser.close();
    }
  });
}

test(`a journal of 1,000 commands loads into a page in under ${JOURNAL_BUDGET_MS} ms`, async ({ browser, baseURL }) => {
  test.skip(!existsSync(journalFile), 'run: GATE_WRITE_JOURNAL=.tmp/gate/journal-1000.json npx vitest run packages/domain-aws/src/journal-scale.test.ts');
  const journal = readFileSync(journalFile, 'utf8');
  const origin = new URL(baseURL!).origin;
  const runs: { replayMs: number; totalMs: number }[] = [];
  for (let i = 0; i < 3; i++) {
    // The journal is placed in storage the way an earlier visit left it (journal-recovery.spec.ts does the same); everything after is a page load.
    const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: 'dc:help-seen', value: '1' }, { name: 'dc:journal:aws', value: journal }] }] } });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    const t0 = Date.now();
    await page.goto('/');
    const choose = page.getByRole('button', { name: 'AWSCraft', exact: true });
    await choose.waitFor();
    const t1 = Date.now();
    await choose.click();
    await expect(marker(page, 'storefront-image-resizer')).toBeVisible({ timeout: 20_000 });
    const t2 = Date.now();
    const stats = await page.evaluate(() => (window as unknown as { __dc: { stats(): Record<string, number> } }).__dc.stats());
    expect(stats).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    runs.push({ replayMs: t2 - t1, totalMs: t2 - t0 });
    await context.close();
  }
  record('journal1000', { runs, medianReplayMs: median(runs.map((r) => r.replayMs)), medianTotalMs: median(runs.map((r) => r.totalMs)), budgetMs: JOURNAL_BUDGET_MS, journalBytes: journal.length, note: 'replayMs: choosing AWSCraft (lazy chunk, replay of the journal, first draw) until a resource of the discovered account is on screen' });
  expect(median(runs.map((r) => r.replayMs))).toBeLessThan(JOURNAL_BUDGET_MS);
});
