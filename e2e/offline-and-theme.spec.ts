import { expect, test, type Browser, type Page } from '@playwright/test';
import { bodyPoint, boxSelectOriginals, openAws } from './aws-helpers';

/**
 * Cross-domain checks (T-185..T-190 style): offline/no-CDN, theme continuity, typed-shortcut equivalence, reload replay.
 * All state is proven through window.__dc and data-* hooks, never canvas pixels.
 */

type Rec = { payload: Record<string, unknown> };
type AnyProbe = Record<string, (...a: unknown[]) => unknown>;
const dc = <T,>(page: Page, expr: string) => page.evaluate<T>(`window.__dc.${expr}`);
const commandIds = async (page: Page) => Object.keys(await dc<Record<string, Rec>>(page, 'state().ledger.commands')).sort();
const payloads = async (page: Page) => {
  const cmds = await dc<Record<string, Rec>>(page, 'state().ledger.commands');
  // the command id is not part of the payload equality (R-g); everything else must match exactly
  return Object.values(cmds).map((c) => JSON.parse(JSON.stringify(c.payload, (k, v) => (k === 'commandId' ? undefined : v))));
};
const zero = { jobsSubmitted: 0, adapterCalls: 0, commandsAccepted: 0 };

// ------------------------------------------------------------------ Film helpers
const GROUP = ['perf-1', 'perf-2', 'perf-3'];
const center = async (page: Page, testId: string) => {
  const b = (await page.getByTestId(testId).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
async function openFilm(page: Page) {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.getByTestId('switch-film').click();
  await expect(page.getByTestId('film-canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dc: { stageReady(): boolean } }).__dc.stageReady()), { timeout: 20_000 }).toBe(true); // D5: stage rendered with the real camera
  await expect(page.getByTestId('label-perf-1')).toBeVisible();
  await expect(page.getByTestId('mark-B')).toBeVisible();
}
async function boxSelectFilm(page: Page) {
  const labels = await Promise.all(GROUP.map((id) => center(page, `label-${id}`)));
  const x0 = Math.min(...labels.map((l) => l.x)) - 50;
  const x1 = Math.max(...labels.map((l) => l.x)) + 50;
  const y0 = Math.min(...labels.map((l) => l.y)) - 40;
  const y1 = Math.max(...labels.map((l) => l.y)) + 90;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
  expect(((await dc<string[]>(page, 'selection()')) ?? []).slice().sort()).toEqual(GROUP);
}

// ------------------------------------------------------------------ Crew helpers
const MAP = { w: 120, h: 80 };
async function mapPoint(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('viewport').boundingBox())!;
  const scale = Math.min(box.width / MAP.w, box.height / MAP.h);
  return { x: box.x + (box.width - MAP.w * scale) / 2 + x * scale, y: box.y + (box.height - MAP.h * scale) / 2 + y * scale };
}
async function openCrew(page: Page) {
  await page.goto('/');
  await page.getByTestId('switch-crew').click();
  await expect(page.getByTestId('crew-map')).toBeVisible();
}
async function stageCrew(page: Page) {
  const a = await mapPoint(page, 12, 28);
  const b = await mapPoint(page, 40, 66);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => dc<string[]>(page, 'selection()').then((s) => s.slice().sort())).toEqual(['W1', 'W2', 'W3']);
  await page.keyboard.press('Control+1');
  await expect.poll(() => dc<string[]>(page, 'groups()["1"]')).toEqual(['W1', 'W2', 'W3']);
  await page.getByTestId('crew-supply').click();
  await expect(page.getByTestId('crew-doc-D4')).toBeVisible();
}

// ------------------------------------------------------------------ AWS helpers
async function selectBarracks(page: Page) {
  // wait until the camera/layout has settled (the anchor stops moving) so a click right after a domain switch lands on the body
  let prev = '';
  await expect
    .poll(async () => {
      const p = await bodyPoint(page, 'asg-barracks', 20);
      const cur = `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      const stable = cur === prev;
      prev = cur;
      await page.waitForTimeout(120);
      return stable;
    })
    .toBe(true);
  const barracks = await bodyPoint(page, 'asg-barracks', 20);
  await page.mouse.click(barracks.x, barracks.y);
  await expect.poll(() => dc<string[]>(page, 'selection()')).toEqual(['asg-barracks']);
}

// ------------------------------------------------------------------ (a) offline and no CDN
test('offline: all three domains load with zero cross-origin requests, then keep working with the network off', async ({ page, context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const requests: string[] = [];
  const foreign: string[] = [];
  const record = (u: string) => {
    requests.push(u);
    if (/^(data|blob|about):/.test(u)) return;
    const o = new URL(u);
    // the dev server's HMR websocket is same host; anything else is foreign
    if (o.host !== new URL(origin).host) foreign.push(u);
  };
  context.on('request', (r) => record(r.url()));
  page.on('websocket', (ws) => record(ws.url()));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  for (const id of ['film', 'crew', 'aws']) {
    await page.getByTestId(`switch-${id}`).click();
    await expect(page.getByTestId('surface')).toHaveAttribute('data-domain', id);
  }
  await expect(page.getByTestId('aws-battlefield')).toBeVisible();
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveCount(1);
  await page.getByTestId('switch-film').click();
  await expect(page.getByTestId('film-canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dc: { stageReady(): boolean } }).__dc.stageReady()), { timeout: 20_000 }).toBe(true); // D5: stage rendered with the real camera
  await expect.poll(() => dc<unknown>(page, 'stageRendered("perf-1")')).not.toBeNull();
  await page.getByTestId('switch-crew').click();
  await expect(page.getByTestId('crew-map')).toBeVisible();

  expect(requests.length).toBeGreaterThan(3);
  expect(foreign).toEqual([]);
  expect(requests.filter((u) => /cdn|unpkg|jsdelivr|googleapis|gstatic|cloudflare|githubusercontent/i.test(new URL(u.startsWith('http') || u.startsWith('ws') ? u : 'http://x/').host))).toEqual([]);

  // network off after first load: every domain still switches, renders and takes a command
  await context.setOffline(true);
  await page.getByTestId('switch-aws').click();
  await expect(page.getByTestId('aws-battlefield')).toBeVisible();
  await selectBarracks(page);
  await page.getByTestId('card-set-desired-capacity').click();
  await expect(page.getByTestId('aws-fleet')).toHaveAttribute('data-requested', '3');
  await page.getByTestId('switch-crew').click();
  await expect(page.getByTestId('crew-map')).toBeVisible();
  await page.getByTestId('crew-supply').click();
  await expect(page.getByTestId('crew-doc-D4')).toBeVisible();
  await page.getByTestId('switch-film').click();
  await expect(page.getByTestId('film-canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dc: { stageReady(): boolean } }).__dc.stageReady()), { timeout: 20_000 }).toBe(true); // D5: stage rendered with the real camera
  await expect(page.getByTestId('label-perf-1')).toBeVisible();
  await expect(page.getByTestId('transport-play')).toBeVisible();
  await context.setOffline(false);
  expect(errors).toEqual([]);
  expect(foreign).toEqual([]);
});

// ------------------------------------------------------------------ (b) theme continuity with active work
test('theme: Film keeps selection, group and queued move across Skeleton Crew <-> neutral', async ({ page }) => {
  await openFilm(page);
  await boxSelectFilm(page);
  await page.keyboard.press('Control+1');
  const b = await center(page, 'mark-B');
  await page.mouse.click(b.x, b.y, { button: 'right' });
  await expect(page.locator('[data-testid="queue-row"][data-capability="move"]')).toHaveCount(1);
  await page.getByTestId('widget-toggle-timeline').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  const before = { sel: await dc<string[]>(page, 'selection()'), groups: await dc(page, 'groups()'), hash: await dc<string>(page, 'hash()'), queue: await dc<unknown[]>(page, 'queue()'), end: await dc(page, 'shotPositionAt("perf-2", 4)') };
  for (const theme of ['neutral', 'skeleton-crew', 'neutral']) {
    await page.getByTestId(`theme-${theme}`).click();
    await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', theme);
    expect(await dc(page, 'selection()')).toEqual(before.sel);
    expect(await dc(page, 'groups()')).toEqual(before.groups);
    expect(await dc(page, 'hash()')).toBe(before.hash);
    expect(await dc(page, 'queue()')).toEqual(before.queue);
    expect(await dc(page, 'shotPositionAt("perf-2", 4)')).toEqual(before.end);
    await expect(page.getByTestId('timeline')).toBeVisible();
    await expect(page.getByTestId('film-canvas')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __dc: { stageReady(): boolean } }).__dc.stageReady()), { timeout: 20_000 }).toBe(true); // D5: stage rendered with the real camera
  }
  await expect(page.getByTestId('skeleton-portrait')).toHaveCount(0); // neutral preset has no skeletal portraits
  await page.getByTestId('theme-skeleton-crew').click();
  await expect(page.getByTestId('skeleton-portrait').first()).toBeVisible();
  expect(await dc(page, 'stats()')).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
});

test('theme: Crew keeps selection, group, supplied documents and the three queued assignments', async ({ page }) => {
  await openCrew(page);
  await stageCrew(page);
  const obj = await mapPoint(page, 92, 52);
  await page.mouse.click(obj.x, obj.y, { button: 'right' });
  await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);
  const before = { sel: await dc<string[]>(page, 'selection()'), groups: await dc(page, 'groups()'), hash: await dc<string>(page, 'hash()'), rows: await page.getByTestId('crew-queue-row').evaluateAll((els) => els.map((e) => e.outerHTML.replace(/class="[^"]*"/g, ''))) };
  for (const theme of ['neutral', 'skeleton-crew', 'neutral', 'skeleton-crew']) {
    await page.getByTestId(`theme-${theme}`).click();
    await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', theme);
    expect(await dc(page, 'selection()')).toEqual(before.sel);
    expect(await dc(page, 'groups()')).toEqual(before.groups);
    expect(await dc(page, 'hash()')).toBe(before.hash);
    await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);
    await expect(page.getByTestId('crew-queue')).toHaveAttribute('data-job-count', '0');
    await expect(page.getByTestId('crew-doc-D4')).toBeVisible();
  }
  expect(await page.getByTestId('crew-queue-row').evaluateAll((els) => els.map((e) => e.outerHTML.replace(/class="[^"]*"/g, '')))).toEqual(before.rows);
  // active work continues after the switches: the run still goes through
  await page.getByTestId('theme-neutral').click();
  await page.getByTestId('crew-run-queue').click();
  await expect(page.locator('[data-testid=crew-queue-row][data-state=confirmed]')).toHaveCount(3);
});

test('theme: AWS keeps selection, group 1 and the open capacity job (requested 3 vs observed desired 2)', async ({ page }) => {
  await openAws(page);
  await boxSelectOriginals(page);
  await page.keyboard.press('Control+1');
  await expect.poll(() => dc(page, 'groups()["1"]')).toEqual(['ec2-1', 'ec2-2']);
  await selectBarracks(page);
  await page.getByTestId('card-set-desired-capacity').click();
  const fleet = page.getByTestId('aws-fleet');
  await expect(fleet).toHaveAttribute('data-requested', '3');
  await page.getByTestId('aws-clock-step').click(); // desired 3
  await page.getByTestId('aws-clock-step').click(); // 3 in service, 2 healthy
  await expect(fleet).toHaveAttribute('data-objective', '2 of 3 ready');
  const before = await dc<unknown>(page, 'aws()');
  for (const theme of ['neutral', 'skeleton-crew', 'neutral']) {
    await page.getByTestId(`theme-${theme}`).click();
    await expect(page.getByTestId('host')).toHaveAttribute('data-theme-id', theme);
    expect(await dc(page, 'selection()')).toEqual(['asg-barracks']);
    expect(await dc(page, 'groups()["1"]')).toEqual(['ec2-1', 'ec2-2']);
    expect(await dc(page, 'aws()')).toEqual(before);
    await expect(fleet).toHaveAttribute('data-objective', '2 of 3 ready');
    await expect(fleet).toHaveAttribute('data-requested', '3');
  }
  // the work carries on in the other theme: the next observations finish the job
  await page.getByTestId('aws-clock-step').click();
  await page.getByTestId('aws-clock-step').click();
  await expect(fleet).toHaveAttribute('data-objective', '3 of 3 ready');
});

// ------------------------------------------------------------------ (c) typed shortcut equals the card/click path
async function viaFresh<T>(browser: Browser, fn: (p: Page) => Promise<T>) {
  const page = await browser.newPage();
  try {
    return await fn(page);
  } finally {
    await page.close();
  }
}

test('shortcuts: Film "move group 1 to mark B" is labeled command shortcuts and equals the right-click payload', async ({ browser }) => {
  const run = (mode: 'click' | 'typed') =>
    viaFresh(browser, async (page) => {
      await openFilm(page);
      await boxSelectFilm(page);
      await page.keyboard.press('Control+1');
      if (mode === 'click') {
        const b = await center(page, 'mark-B');
        await page.mouse.click(b.x, b.y, { button: 'right' });
      } else {
        await page.mouse.click(700, 600);
        await expect(page.getByTestId('shortcuts-label')).toContainText('Command shortcuts');
        await expect(page.getByTestId('shortcuts-label')).not.toContainText(/\bAI\b/);
        await page.getByTestId('shortcuts-input').fill('move group 1 to mark B');
        await page.getByTestId('shortcuts-input').press('Enter');
        await expect(page.getByTestId('result')).toHaveAttribute('data-origin', 'typed');
      }
      await expect(page.getByTestId('queue-row')).toHaveCount(1);
      return { payloads: await payloads(page), hash: await dc<string>(page, 'hash()') };
    });
  const a = await run('click');
  const b = await run('typed');
  expect(a.payloads).toHaveLength(1);
  expect(b.payloads).toEqual(a.payloads);
  expect(b.hash).toBe(a.hash);
});

test('shortcuts: Crew "assign group 1 to report" is labeled command shortcuts and equals the right-click payload', async ({ browser }) => {
  const run = (mode: 'click' | 'typed') =>
    viaFresh(browser, async (page) => {
      await openCrew(page);
      await stageCrew(page);
      await expect(page.getByTestId('shortcuts-label')).toContainText('Command shortcuts');
      if (mode === 'click') {
        const obj = await mapPoint(page, 92, 52);
        await page.mouse.click(obj.x, obj.y, { button: 'right' });
      } else {
        await page.getByTestId('shortcuts-input').fill('assign group 1 to report');
        await page.getByTestId('shortcuts-run').click();
        await expect(page.getByTestId('result')).toHaveAttribute('data-origin', 'typed');
      }
      await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);
      return { payloads: await payloads(page), hash: await dc<string>(page, 'hash()') };
    });
  const a = await run('click');
  const b = await run('typed');
  expect(a.payloads.length).toBeGreaterThan(0);
  expect(b.payloads).toEqual(a.payloads);
  expect(b.hash).toBe(a.hash);
});

test('shortcuts: AWS "set desired capacity of storefront-asg to 3" is labeled command shortcuts and equals the card payload', async ({ browser }) => {
  const run = (mode: 'card' | 'typed') =>
    viaFresh(browser, async (page) => {
      await openAws(page);
      await selectBarracks(page);
      await expect(page.getByTestId('shortcuts-label')).toContainText('Command shortcuts');
      if (mode === 'card') await page.getByTestId('card-set-desired-capacity').click();
      else {
        await page.getByTestId('shortcuts-input').fill('set desired capacity of storefront-asg to 3');
        await page.getByTestId('shortcuts-run').click();
        await expect(page.getByTestId('result')).toHaveAttribute('data-origin', 'typed');
      }
      await expect(page.getByTestId('aws-fleet')).toHaveAttribute('data-requested', '3');
      return { payloads: await payloads(page), hash: await dc<string>(page, 'hash()') };
    });
  const a = await run('card');
  const b = await run('typed');
  expect(a.payloads).toHaveLength(1);
  expect(b.payloads).toEqual(a.payloads);
  expect(b.hash).toBe(a.hash);
});

// ------------------------------------------------------------------ (d) reload replays with zero new jobs; the next command gets a fresh id
test('reload: Film replays blocking with zero jobs/adapter calls; the next command has a fresh id', async ({ page }) => {
  await openFilm(page);
  await boxSelectFilm(page);
  await page.keyboard.press('Control+1');
  const b = await center(page, 'mark-B');
  await page.mouse.click(b.x, b.y, { button: 'right' });
  await expect(page.locator('[data-testid="queue-row"][data-capability="move"]')).toHaveCount(1);
  const idsBefore = await commandIds(page);
  const end = await dc(page, 'shotPositionAt("perf-2", 4)');
  await page.reload();
  await page.getByTestId('switch-film').click();
  await expect(page.getByTestId('film-canvas')).toBeVisible();
  // no stageReady wait here: no hit-testing after reload, and adding it makes the next typed fill intermittently come back empty (see .crew/done-j.md)
  expect(await dc(page, 'stats()')).toEqual(zero);
  expect(await commandIds(page)).toEqual(idsBefore);
  expect(await dc(page, 'shotPositionAt("perf-2", 4)')).toEqual(end);
  await page.getByTestId('shortcuts-input').fill('move group 1 to mark C');
  await page.getByTestId('shortcuts-input').press('Enter');
  await expect(page.getByTestId('result')).toHaveAttribute('data-ok', 'true');
  const idsAfter = await commandIds(page);
  expect(idsAfter).toHaveLength(idsBefore.length + 1);
  expect(new Set(idsAfter).size).toBe(idsAfter.length);
  expect(await dc(page, 'stats()')).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0, commandsAccepted: 1 });
});

test('reload: Crew replays the queue with zero new submissions; the next command has a fresh id', async ({ page }) => {
  await openCrew(page);
  await stageCrew(page);
  const obj = await mapPoint(page, 92, 52);
  await page.mouse.click(obj.x, obj.y, { button: 'right' });
  await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);
  await page.getByTestId('crew-reassign-doc-W2').selectOption('D4');
  await page.getByTestId('crew-reassign-W2').click();
  await expect(page.locator('[data-testid=crew-queue-row][data-worker=W2][data-doc=D4]')).toHaveAttribute('data-status', 'queued');
  const idsBefore = await commandIds(page);
  await page.reload();
  await page.getByTestId('switch-crew').click();
  await expect(page.getByTestId('crew-map')).toBeVisible();
  expect(await dc(page, 'stats()')).toEqual(zero);
  expect(await commandIds(page)).toEqual(idsBefore);
  await expect(page.locator('[data-testid=crew-queue-row][data-worker=W2][data-doc=D2]')).toHaveAttribute('data-status', 'superseded');
  await expect(page.locator('[data-testid=crew-queue-row][data-worker=W2][data-doc=D4]')).toHaveAttribute('data-status', 'queued');
  await expect(page.getByTestId('crew-queue')).toHaveAttribute('data-job-count', '0');
  // next command after reload: Run queue gets a fresh id and submits exactly the three effective jobs
  await page.getByTestId('crew-run-queue').click();
  await expect(page.locator('[data-testid=crew-queue-row][data-effective=true][data-state=confirmed]')).toHaveCount(3);
  const idsAfter = await commandIds(page);
  expect(idsAfter.length).toBeGreaterThan(idsBefore.length);
  expect(new Set(idsAfter).size).toBe(idsAfter.length);
  expect(idsBefore.every((id) => idsAfter.includes(id))).toBe(true);
  expect(await dc(page, 'stats().jobsSubmitted')).toBe(3);
  expect((await dc<{ doc: string }[]>(page, 'crewJobs()')).some((j) => j.doc === 'D2')).toBe(false);
});

test('reload: AWS replays observations with zero capacity writes; the next command has a fresh id', async ({ page }) => {
  await openAws(page);
  await selectBarracks(page);
  await page.getByTestId('card-set-desired-capacity').click();
  const step = page.getByTestId('aws-clock-step');
  const fleet = page.getByTestId('aws-fleet');
  for (let i = 0; i < 4; i++) await step.click();
  await expect(fleet).toHaveAttribute('data-objective', '3 of 3 ready');
  const idsBefore = await commandIds(page);
  const stateBefore = await dc<unknown>(page, 'aws()');
  await page.reload();
  await page.getByTestId('switch-aws').click();
  await expect(fleet).toHaveAttribute('data-objective', '3 of 3 ready');
  expect(await dc(page, 'stats()')).toEqual(zero);
  expect(await commandIds(page)).toEqual(idsBefore);
  expect(await dc(page, 'aws()')).toEqual(stateBefore);
  // next command after reload: set desired capacity to 4 (the group's maximum) gets a fresh id and does submit work
  await selectBarracks(page);
  await page.getByTestId('shortcuts-input').fill('set desired capacity of storefront-asg to 4');
  await page.getByTestId('shortcuts-run').click();
  await expect(fleet).toHaveAttribute('data-requested', '4');
  const idsAfter = await commandIds(page);
  expect(idsAfter).toHaveLength(idsBefore.length + 1);
  expect(new Set(idsAfter).size).toBe(idsAfter.length);
  expect(await dc(page, 'stats()')).toMatchObject({ jobsSubmitted: 1 });
});

// D1 + D2: argument-level rejection reasons are shown, and a rejected row reads the same after reload
test('AWS: "set desired capacity of storefront-asg to 5" shows the group-maximum reason in the result and queue row, and the row keeps its label after reload', async ({ page }) => {
  await openAws(page);
  await selectBarracks(page);
  await page.getByTestId('shortcuts-input').fill('set desired capacity of storefront-asg to 5');
  await page.getByTestId('shortcuts-run').click();
  await expect(page.getByTestId('result-reason')).toContainText(/maximum size is 4/i);
  const row = page.locator('[data-testid=queue-row][data-state=rejected]');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Set desired capacity to 3');
  await expect(row).toContainText(/maximum size is 4/i);
  await page.reload();
  await page.getByTestId('switch-aws').click();
  const again = page.locator('[data-testid=queue-row][data-state=rejected]');
  await expect(again).toHaveCount(1);
  await expect(again).toContainText('Set desired capacity to 3');
  await expect(again).not.toContainText('unknown command');
  await expect(again).toContainText(/maximum size is 4/i);
});

// ------------------------------------------------------------------ simulator auto-advance (T-149): the local clock can advance observations by itself
test('AWS: auto-advance drives the observations to 3 of 3 ready without Step clicks', async ({ page }) => {
  await openAws(page);
  await selectBarracks(page);
  await page.getByTestId('card-set-desired-capacity').click();
  await expect(page.getByTestId('aws-fleet')).toHaveAttribute('data-requested', '3');
  await page.getByTestId('aws-clock-auto').check();
  await expect(page.getByTestId('aws-fleet')).toHaveAttribute('data-objective', '3 of 3 ready', { timeout: 30_000 });
  const aws = await dc<{ inService: string[]; healthy: string[]; observedDesired: number }>(page, 'aws()');
  expect(aws).toMatchObject({ observedDesired: 3 });
  expect(aws.inService).toHaveLength(3);
  expect(aws.healthy).toHaveLength(3);
});
