import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { bodyPoint, dc, dragBox, openAws } from './aws-helpers';

// RENDER stream: the persistent world on screen. Run with .tmp/render/playwright.config.ts (private port 5433).
// State is proven through data-* hooks and the journal (window.__dc), never canvas pixels; the screenshots are for people.
const shotTo = (name: string) => fileURLToPath(new URL(`../.crew/screenshots/aws-world-${name}.png`, import.meta.url));

const shotPage = (page: Page, name: string) => page.screenshot({ path: shotTo(name) });

async function openScene(page: Page, query = '', size = { width: 1440, height: 800 }) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize(size);
  await page.goto(`/?aws-scene${query ? `&${query}` : ''}`);
  await expect(page.getByTestId('aws-battlefield')).toBeVisible();
  await expect(page.getByTestId('aws-body-i1')).toHaveCount(1);
  await page.waitForTimeout(900); // sprites decode, terrain paints
  return errors;
}

test('scene: two regions, a global strip and the gate resources, labels on and off', async ({ page }) => {
  const errors = await openScene(page);
  const root = page.getByTestId('aws-battlefield');
  await expect(root).toHaveAttribute('data-regions', 'us-east-1,us-west-2');
  await page.screenshot({ path: shotTo('01-two-regions-labels') });
  await page.goto('/?aws-scene&labels=0');
  await expect(page.getByTestId('aws-body-i1')).toHaveCount(1);
  await page.waitForTimeout(900);
  await page.screenshot({ path: shotTo('02-two-regions-labels-off') });
  expect(errors).toEqual([]);
});

test('scene: original pack, ghosts, a selected cross-service relationship', async ({ page }) => {
  const errors = await openScene(page, 'awsArt=original');
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-art-pack', 'original');
  await page.screenshot({ path: shotTo('03-original-pack') });
  await page.goto('/?aws-scene&ghost=prod&select=fn');
  await expect(page.getByTestId('aws-body-i1')).toHaveCount(1);
  await page.waitForTimeout(900);
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-filter-active', 'true');
  await expect(page.getByTestId('aws-body-wi1')).toHaveAttribute('data-visibility', 'ghost');
  await expect(page.getByTestId('aws-body-i1')).toHaveAttribute('data-visibility', 'match');
  await page.screenshot({ path: shotTo('04-ghosted-dr-selected-fn') });
  await page.goto('/?aws-scene&layersOff=traffic,membership,security');
  await expect(page.getByTestId('aws-body-i1')).toHaveCount(1);
  await page.waitForTimeout(900);
  await page.screenshot({ path: shotTo('05-layers-data-invocation-only') });
  expect(errors).toEqual([]);
});

test('app: the world in the real surface (layers panel, arrange, hud)', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('switch-aws').click();
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveCount(1);
  await page.waitForTimeout(800);
  await page.screenshot({ path: shotTo('06-app-surface') });
  const vp = (await page.getByTestId('viewport').boundingBox())!;
  console.log('viewport', JSON.stringify(vp));
  expect(errors).toEqual([]);
});

test('arrange: dragging a body moves the layout only (no command, no journal entry); outside arrange a drag box-selects; layout survives reload and resets', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openAws(page);
  await page.waitForTimeout(600);
  const anchor = async () => {
    const el = page.getByTestId('aws-body-ec2-1');
    return { x: Number(await el.getAttribute('data-anchor-x')), y: Number(await el.getAttribute('data-anchor-y')) };
  };
  const before = await anchor();
  const stats0 = await dc(page, (p) => p.stats());
  const hash0 = await dc(page, (p) => p.hash());

  // not arranging: a drag that starts on a body is the surface's box select, the body stays where it is
  const start = await bodyPoint(page, 'ec2-1', 20);
  await dragBox(page, start, { x: start.x + 60, y: start.y + 30 });
  expect(await anchor()).toEqual(before);
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-arranging', 'false');

  // L turns Arrange mode on and says what it does
  await page.keyboard.press('l');
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-arranging', 'true');
  await expect(page.getByTestId('aws-arrange-banner')).toHaveText('Arranging layout: does not change AWS');
  const grab = await bodyPoint(page, 'ec2-1', 20);
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 20, grab.y + 10, { steps: 4 });
  await page.mouse.move(grab.x + 50, grab.y + 25, { steps: 4 });
  await page.mouse.up();
  const after = await anchor();
  expect(after.x).not.toBe(before.x);
  expect(await dc(page, (p) => p.stats())).toEqual(stats0);
  expect(await dc(page, (p) => p.hash())).toBe(hash0);
  await shotPage(page, '07-arranged');

  // clamped inside its own subnet: a huge drag stops at the subnet edge
  const edge = await bodyPoint(page, 'ec2-1', 20);
  await page.mouse.move(edge.x, edge.y);
  await page.mouse.down();
  await page.mouse.move(edge.x - 700, edge.y - 300, { steps: 6 });
  await page.mouse.up();
  const clamped = Number((await page.getByTestId('aws-body-ec2-1').getAttribute('data-tile-x')));
  const clampedY = Number((await page.getByTestId('aws-body-ec2-1').getAttribute('data-tile-y')));
  expect(clamped).toBeGreaterThanOrEqual(6);
  expect(clampedY).toBeGreaterThanOrEqual(1);
  expect(clampedY).toBeLessThanOrEqual(6);
  expect(await dc(page, (p) => p.stats())).toEqual(stats0);

  // the arrangement is saved per account and comes back after a reload; Reset layout puts everything back
  const arranged = await anchor();
  await page.reload();
  await page.getByTestId('switch-aws').click();
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveCount(1);
  await page.waitForTimeout(400);
  expect(await anchor()).toEqual(arranged);
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-arranging', 'false');
  await page.getByTestId('aws-arrange-toggle').click();
  await page.getByTestId('aws-layout-reset').click();
  expect(await anchor()).toEqual(before);
  expect(await page.evaluate(() => localStorage.getItem('dc:aws:layout'))).toBeNull();
  expect(errors).toEqual([]);
});

test('layers: switching a layer changes no position and is remembered', async ({ page }) => {
  await openAws(page);
  const pos = () => page.locator('[data-testid^="aws-body-"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-entity-id')}:${e.getAttribute('data-anchor-x')},${e.getAttribute('data-anchor-y')}`).join('|'));
  const p0 = await pos();
  await page.getByTestId('aws-layer-traffic').click();
  await expect(page.getByTestId('aws-battlefield')).not.toHaveAttribute('data-layers', /traffic/);
  expect(await pos()).toBe(p0);
  expect(await page.evaluate(() => localStorage.getItem('dc:aws:layers'))).toContain('"traffic":false');
  await page.reload();
  await page.getByTestId('switch-aws').click();
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveCount(1);
  await expect(page.getByTestId('aws-battlefield')).not.toHaveAttribute('data-layers', /traffic/);
  await page.getByTestId('aws-layer-traffic').click();
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-layers', /traffic/);
});

test('perf: 400 bodies in two regions keep the frame rate up', async ({ page }) => {
  const errors = await openScene(page, process.env.PQ ?? 'n=400&labels=1');
  // The renderer's frame counters exist only on the dev server; the production build is measured by e2e/aws-perf.spec.ts.
  test.skip(!(await page.evaluate(() => Boolean((window as unknown as { __awsRender?: object }).__awsRender))), 'frame counters exist only on the dev server (see e2e/aws-perf.spec.ts)');
  const cdp = process.env.PROF ? await page.context().newCDPSession(page) : null;
  if (cdp) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.start');
  }
  await page.evaluate(() => Object.assign((window as unknown as { __awsRender: Record<string, number> }).__awsRender, { frames: 0, ms: 0, max: 0 }));
  const bodies = Number(await page.getByTestId('aws-battlefield').getAttribute('data-entity-count'));
  const fps = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let frames = 0;
        const t0 = performance.now();
        const tick = () => {
          frames++;
          if (performance.now() - t0 < 3000) requestAnimationFrame(tick);
          else resolve((frames * 1000) / (performance.now() - t0));
        };
        requestAnimationFrame(tick);
      }),
  );
  if (cdp) {
    const { profile } = (await cdp.send('Profiler.stop')) as { profile: { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount?: number }[]; samples: number[]; timeDeltas: number[] } };
    const self = new Map<number, number>();
    profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
    const rows = profile.nodes.map((n) => ({ f: `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-2).join('/')}:${n.callFrame.lineNumber}`, t: (self.get(n.id) ?? 0) / 1000 })).sort((a, b) => b.t - a.t).slice(0, 14);
    console.log('PROFILE\n' + rows.map((r) => `${r.t.toFixed(0).padStart(6)}ms ${r.f}`).join('\n'));
  }
  const cost = await page.evaluate(() => (window as unknown as { __awsRender: { frames: number; ms: number; max: number } }).__awsRender);
  console.log(`PERF jsMsPerFrame=${(cost.ms / Math.max(1, cost.frames)).toFixed(2)} maxMs=${cost.max.toFixed(1)} framesDrawn=${cost.frames}`);
  console.log(`PERF fps=${fps.toFixed(1)} bodies=${bodies}`);
  await page.screenshot({ path: shotTo('08-400-bodies') });
  expect(bodies).toBeGreaterThanOrEqual(Number(/n=(\d+)/.exec(process.env.PQ ?? 'n=400')?.[1] ?? 400));
  expect(fps).toBeGreaterThan(Number(process.env.MIN_FPS ?? 4));
  expect(errors).toEqual([]);
});

test('production build: the default is industrial and no 2014 artwork is requested', async ({ page }) => {
  test.skip(!process.env.PREVIEW_DIST, 'needs PREVIEW_DIST=<a vite build of apps/host>');
  const errors: string[] = [];
  const requested: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requested.push(r.url()));
  await openAws(page);
  await page.waitForTimeout(800);
  const pack = process.env.EXPECT_PACK ?? 'industrial';
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-art-pack', pack);
  if (pack === 'historical') await expect.poll(() => requested.some((u) => /h2014/.test(u))).toBe(true);
  else expect(requested.filter((u) => /h2014/.test(u))).toEqual([]);
  if (pack === 'industrial') {
    await expect.poll(
      () => requested.some((url) => /\/ec2-instance-[^/]+\.png$/.test(new URL(url).pathname)),
      { timeout: 15_000 },
    ).toBe(true);
  }
  await shotPage(page, `production-${pack}`);
  expect(errors).toEqual([]);
});
