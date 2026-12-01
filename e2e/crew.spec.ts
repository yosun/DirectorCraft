import { expect, test, type Page } from '@playwright/test';

// CrewCraft demo column. Local simulator only, no credentials. State is proven through the read-only window.__dc probe, never canvas pixels.
const MAP = { w: 120, h: 80 };
const KEY = {
  D1: 'LANTERN-ORCHID-4471',
  D2: 'COPPER-HERON-9082',
  D3: 'GLACIER-FERN-3315',
  D4: 'MARBLE-SPARROW-7764',
};

type Probe = { selection(): string[]; groups(): Record<string, string[]>; stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number }; crewJobs(): { doc: string; worker: string; state: string; source: string }[]; crewReport(): { markdown: string; entries: { workerId: string; documentId: string; detail?: string }[] } };
const dc = <T,>(page: Page, f: (p: Probe) => T): Promise<T> => page.evaluate((src) => new Function('p', `return (${src})(p)`)((window as unknown as { __dc: Probe }).__dc) as T, f.toString());

/** Map units to page coordinates, mirroring the renderer layout (contain-fit, centred). */
async function mapPoint(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('viewport').boundingBox())!;
  const scale = Math.min(box.width / MAP.w, box.height / MAP.h);
  return { x: box.x + (box.width - MAP.w * scale) / 2 + x * scale, y: box.y + (box.height - MAP.h * scale) / 2 + y * scale };
}

async function boxSelectWorkers(page: Page) {
  const a = await mapPoint(page, 12, 28);
  const b = await mapPoint(page, 40, 66);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}

async function openCrew(page: Page) {
  await page.goto('/');
  await page.getByTestId('switch-crew').click();
  await expect(page.getByTestId('crew-map')).toBeVisible();
}

/** Select 3 workers, group 1, supply documents, right-click the objective. */
async function stageQueue(page: Page) {
  await boxSelectWorkers(page);
  await expect.poll(() => dc(page, (p) => p.selection().slice().sort())).toEqual(['W1', 'W2', 'W3']);
  await page.keyboard.press('Control+1');
  await expect.poll(() => dc(page, (p) => p.groups()['1'])).toEqual(['W1', 'W2', 'W3']);
  await page.getByTestId('crew-supply').click();
  await expect(page.getByTestId('crew-doc-D4')).toBeVisible();
}

test('Crew demo: group, supply, queue W1/D1 W2/D2 W3/D3, replace W2 with D4, run, report', async ({ page }) => {
  const external: string[] = [];
  await openCrew(page);
  const base = new URL(page.url()).origin;
  page.on('request', (r) => {
    if (r.url().startsWith('http') && new URL(r.url()).origin !== base) external.push(r.url());
  });

  // Select and group. Decoy W4 is on the map but outside the box.
  await expect(page.getByTestId('entity-W4')).toBeVisible();
  await stageQueue(page);
  await expect(page.getByTestId('entity-W4')).toHaveAttribute('data-selected', 'false');

  // Group 1 recall after clearing the selection.
  const empty = await mapPoint(page, 60, 70);
  await page.mouse.click(empty.x, empty.y);
  await expect.poll(() => dc(page, (p) => p.selection())).toEqual([]);
  await page.keyboard.press('1');
  await expect.poll(() => dc(page, (p) => p.selection().slice().sort())).toEqual(['W1', 'W2', 'W3']);

  // Right-click the report objective: three assignments await Run queue, no work started.
  const obj = await mapPoint(page, 92, 52);
  await page.mouse.click(obj.x, obj.y, { button: 'right' });
  const rows = page.getByTestId('crew-queue-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute('data-worker', 'W1');
  await expect(rows.nth(0)).toHaveAttribute('data-doc', 'D1');
  await expect(rows.nth(1)).toHaveAttribute('data-doc', 'D2');
  await expect(rows.nth(2)).toHaveAttribute('data-doc', 'D3');
  await expect(page.getByTestId('crew-queue')).toHaveAttribute('data-job-count', '0');
  expect(await dc(page, (p) => p.stats().jobsSubmitted)).toBe(0);
  expect(await dc(page, (p) => p.stats().adapterCalls)).toBe(0);

  // Replace W2's queued document with D4: a new authored edit, source "Operator edit".
  await page.getByTestId('crew-reassign-doc-W2').selectOption('D4');
  await page.getByTestId('crew-reassign-W2').click();
  const w2d2 = page.locator('[data-testid=crew-queue-row][data-worker=W2][data-doc=D2]');
  const w2d4 = page.locator('[data-testid=crew-queue-row][data-worker=W2][data-doc=D4]');
  await expect(w2d2).toHaveAttribute('data-status', 'superseded');
  await expect(w2d2).toHaveAttribute('data-effective', 'false');
  await expect(w2d4).toHaveAttribute('data-status', 'queued');
  await expect(w2d4).toHaveAttribute('data-source', 'Operator edit');
  expect(await dc(page, (p) => p.stats().jobsSubmitted)).toBe(0);

  // Run queue: three jobs on the Local simulator, none for D2.
  await page.getByTestId('crew-run-queue').click();
  await expect(page.getByTestId('crew-queue')).toHaveAttribute('data-job-count', '3');
  await expect(page.locator('[data-testid=crew-queue-row][data-effective=true][data-state=confirmed]')).toHaveCount(3);
  const jobs = await dc(page, (p) => p.crewJobs());
  expect(jobs.map((j) => `${j.worker}/${j.doc}`).sort()).toEqual(['W1/D1', 'W2/D4', 'W3/D3']);
  expect(jobs.every((j) => j.source === 'Local simulator' && j.state === 'confirmed')).toBe(true);
  expect(jobs.some((j) => j.doc === 'D2')).toBe(false);

  // Report: entries W1/D1, W2/D4, W3/D3 with verifiable details; D2's detail absent.
  await page.getByRole('button', { name: 'Open large report' }).click();
  const report = await page.getByTestId('crew-report').innerText();
  await page.keyboard.press('Escape');
  for (const [w, d] of [['W1', 'D1'], ['W2', 'D4'], ['W3', 'D3']] as const) {
    expect(report).toContain(`## ${w} / ${d}`);
    expect(report).toContain(KEY[d]);
    await expect(page.locator(`[data-testid=crew-report-entry][data-worker=${w}][data-doc=${d}]`)).toHaveAttribute('data-has-detail', 'true');
  }
  expect(report).not.toContain(KEY.D2);
  expect(report).not.toMatch(/\bD2\b/);
  const probeReport = await dc(page, (p) => p.crewReport());
  expect(probeReport.entries.map((e) => `${e.workerId}/${e.documentId}`)).toEqual(['W1/D1', 'W2/D4', 'W3/D3']); // worker order: the replacement keeps W2's place (RA1 L-11)
  expect(probeReport.markdown).not.toContain(KEY.D2);

  // Inspector identifies W2/D4 with its detail.
  const w2 = await mapPoint(page, 30, 46);
  await page.mouse.click(w2.x, w2.y);
  await expect(page.getByTestId('crew-inspect-W2')).toContainText('W2/D4');
  await expect(page.getByTestId('crew-inspect-W2')).toContainText(KEY.D4);
  await expect(page.getByTestId('crew-inspect-W2')).not.toContainText(KEY.D2);

  // Status labelling.
  await expect(page.getByTestId('crew-live-status')).toHaveText('Live Kiro: not verified');
  await expect(page.getByTestId('result-source')).not.toHaveText(/^Live Kiro$/);

  // Reload restores from the journal: zero new jobs, zero adapter calls, same report.
  await page.reload();
  await page.getByTestId('switch-crew').click();
  await expect(page.getByTestId('crew-report-panel')).toContainText(KEY.D4);
  expect(await dc(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0, commandsAccepted: 0 });
  expect((await dc(page, (p) => p.crewJobs())).length).toBe(3);

  expect(external).toEqual([]);
});

test('Crew: typed "assign group 1 to report" equals the right-click path', async ({ page }) => {
  await openCrew(page);
  await stageQueue(page);
  await page.getByTestId('shortcuts-input').fill('assign group 1 to report');
  await page.getByTestId('shortcuts-run').click();
  await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);
  await expect(page.locator('[data-testid=crew-queue-row][data-worker=W3]')).toHaveAttribute('data-doc', 'D3');
  await expect(page.getByTestId('crew-queue')).toHaveAttribute('data-job-count', '0');
});

test('Crew: Live Kiro is unavailable without credentials, recorded as unresolved, and the local demo still finishes', async ({ page }) => {
  await openCrew(page);
  await stageQueue(page);
  const obj = await mapPoint(page, 92, 52);
  await page.mouse.click(obj.x, obj.y, { button: 'right' });
  await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);

  await page.getByTestId('crew-run-live').click();
  await expect(page.locator('[data-testid=crew-queue-row][data-state=unresolved]')).toHaveCount(3);
  await expect(page.locator('[data-testid=crew-queue-row]').first()).toContainText('not verified');
  await expect(page.getByTestId('crew-live-status')).toHaveText('Live Kiro: not verified');
  const jobs = await dc(page, (p) => p.crewJobs());
  expect(jobs.every((j) => j.state === 'unresolved' && j.source !== 'Live Kiro')).toBe(true);
  expect(await page.getByTestId('crew-report-panel').innerText()).not.toContain('Key fact:');

  // The local demo finishes on the Local simulator.
  await page.getByTestId('crew-run-queue').click();
  await expect(page.locator('[data-testid=crew-queue-row][data-state=confirmed]')).toHaveCount(3);
  expect(await page.getByTestId('crew-report-panel').innerText()).toContain(KEY.D1);
});

test('Crew: an ineligible group is rejected with a reason and changes nothing', async ({ page }) => {
  await openCrew(page);
  await stageQueue(page);
  // Workers that already have queued work cannot be assigned again.
  const obj = await mapPoint(page, 92, 52);
  await page.mouse.click(obj.x, obj.y, { button: 'right' });
  await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);
  const before = await dc(page, (p) => p.stats().commandsAccepted);
  await page.getByTestId('shortcuts-input').fill('assign group 1 to report');
  await page.getByTestId('shortcuts-run').click();
  await expect(page.getByTestId('result')).toContainText('already has queued work');
  await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);
  expect(await dc(page, (p) => p.stats().commandsAccepted)).toBe(before);
});
