import { expect, test, type Locator, type Page } from '@playwright/test';

// CrewCraft user tasks (production-bar 4.2). Real pointer and keyboard input, controls found by visible text, role or label.
// window.__dc is read for assertions only. Native <select> values and the 20 KB document text use Playwright's selectOption/fill.
const MAP = { w: 120, h: 80 };
const AT = { W1: [22, 36], W2: [30, 46], W3: [24, 56], W4: [78, 14], REPORT: [92, 52], EMPTY: [60, 70] } as const;
const KEY = { D1: 'LANTERN-ORCHID-4471', D2: 'COPPER-HERON-9082', D3: 'GLACIER-FERN-3315', D4: 'MARBLE-SPARROW-7764' };

type Row = { id: string; worker: string; doc: string; status: string; state: string; effective: boolean; round: number | null; source: string };
type Probe = { stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number }; crewAssignments(): Row[]; crewReport(): { markdown: string } };
const read = <T,>(page: Page, f: (p: Probe) => T): Promise<T> => page.evaluate((src) => new Function('p', `return (${src})(p)`)((window as unknown as { __dc: Probe }).__dc) as T, f.toString());

/** The toolbar's Undo and Redo (queue rows have their own Undo buttons). */
const toolbarUndo = (page: Page) => page.getByTitle(/^Undo the last command/);
const toolbarRedo = (page: Page) => page.getByTitle(/^Redo/);
const work = (page: Page) => page.getByRole('region', { name: 'Crew work' });
const reportPanel = (page: Page) => page.getByRole('region', { name: 'Report', exact: true });
const docsPanel = (page: Page) => page.getByRole('region', { name: 'Documents', exact: true });
const workersPanel = (page: Page) => page.getByRole('region', { name: 'Workers', exact: true });
const rows = (page: Page) => work(page).getByRole('list', { name: 'Assignments' }).getByRole('listitem');
const row = (page: Page, text: string) => rows(page).filter({ hasText: text });
const entries = (page: Page) => reportPanel(page).getByRole('list', { name: /Report entries/ }).getByRole('listitem');

async function openCrew(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'CrewCraft' }).click();
  await expect(page.getByRole('img', { name: 'Project map' })).toBeVisible();
}

/** Map units to page pixels, mirroring the renderer (contain-fit, centred). */
async function mapPoint(page: Page, [x, y]: readonly [number, number]) {
  const box = (await page.getByRole('img', { name: 'Project map' }).boundingBox())!;
  const scale = Math.min(box.width / MAP.w, box.height / MAP.h);
  return { x: box.x + (box.width - MAP.w * scale) / 2 + x * scale, y: box.y + (box.height - MAP.h * scale) / 2 + y * scale };
}
async function clickMap(page: Page, at: readonly [number, number], opts: { button?: 'left' | 'right'; shift?: boolean } = {}) {
  const p = await mapPoint(page, at);
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.click(p.x, p.y, { button: opts.button ?? 'left' });
  if (opts.shift) await page.keyboard.up('Shift');
}
async function dragBox(page: Page, a: readonly [number, number], b: readonly [number, number]) {
  const p = await mapPoint(page, a);
  const q = await mapPoint(page, b);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move((p.x + q.x) / 2, (p.y + q.y) / 2, { steps: 4 });
  await page.mouse.move(q.x, q.y, { steps: 4 });
  await page.mouse.up();
}
/** Type like a person: click the field, clear it and press keys. */
async function typeInto(page: Page, field: Locator, text: string) {
  await field.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}
const supply = (page: Page) => docsPanel(page).getByRole('button', { name: 'Supply fixture documents' }).click();
async function chooseDocs(page: Page, choices: Record<string, string>) {
  for (const [worker, label] of Object.entries(choices)) await work(page).getByRole('combobox', { name: `Document for ${worker}` }).selectOption({ label });
}
const assignSelected = (page: Page) => work(page).getByRole('button', { name: 'Assign to report' }).click();
const pairs = async (page: Page) => (await read(page, (p) => p.crewAssignments())).filter((a) => a.effective).map((a) => `${a.worker}/${a.doc}`);
const D = { D1: 'D1 Harbor inspection memo', D2: 'D2 Greenhouse climate log', D3: 'D3 Archive migration note', D4: 'D4 Observatory night report' };

test('Task: add my own document, read it in full, and see plain errors for bad input', async ({ page }) => {
  await openCrew(page);
  await expect(docsPanel(page)).toContainText('No documents yet');
  await docsPanel(page).getByRole('button', { name: 'Add document' }).click();
  const form = docsPanel(page).getByRole('form', { name: 'Add document' });

  // Empty form: plain reasons, nothing added.
  await form.getByRole('button', { name: 'Save document' }).click();
  await expect(docsPanel(page).getByRole('alert')).toContainText('Give the document a title.');
  expect(await read(page, (p) => p.crewAssignments())).toEqual([]);

  // Too long: the byte counter turns into a warning and the error names the limit.
  await typeInto(page, form.getByLabel('Title'), 'Big note');
  await form.getByLabel('Document text').fill('a'.repeat(20 * 1024 + 1));
  await expect(form.getByText('Too long: shorten the text.')).toBeVisible();
  await form.getByRole('button', { name: 'Save document' }).click();
  await expect(docsPanel(page).getByRole('alert')).toContainText('The document is too long. Keep it under 20 KB.');

  // A real note: counter, save, read in full.
  const text = 'Field note\nKey fact: Valve 12 leaked at 04:15 under ticket TEAL-OTTER-5521.\nSecond paragraph.';
  await form.getByLabel('Document text').fill(text);
  await expect(form.getByText(`${text.length} bytes of 20,480`)).toBeVisible();
  await form.getByRole('button', { name: 'Save document' }).click();
  await expect(docsPanel(page).getByRole('status')).toContainText('Added U1');
  await docsPanel(page).getByRole('button', { name: /U1 Big note/ }).click();
  const viewer = docsPanel(page).getByRole('region', { name: 'Document U1' });
  await expect(viewer.getByLabel('Text of U1')).toHaveText(text);
  await expect(viewer).toContainText('not assigned');
  await viewer.getByRole('button', { name: 'Close' }).click();
  await expect(viewer).toBeHidden();
});

test('Task: assign any worker to any document, one or several at once, and give a worker a second document', async ({ page }) => {
  await openCrew(page);
  await supply(page);
  await expect(docsPanel(page).getByRole('button', { name: /D4 Observatory night report/ })).toBeVisible();

  // One worker, a chosen document (not D1).
  await clickMap(page, AT.W1);
  await chooseDocs(page, { W1: D.D3 });
  await assignSelected(page);
  await expect(row(page, 'W1/D3')).toContainText('queued');
  await expect(work(page)).toContainText('Round 1: 1 queued');

  // Several at once: W2 and W3 with different documents.
  await clickMap(page, AT.W2);
  await clickMap(page, AT.W3, { shift: true });
  await chooseDocs(page, { W2: D.D4, W3: D.D1 });
  await assignSelected(page);
  await expect(row(page, 'W2/D4')).toBeVisible();
  await expect(row(page, 'W3/D1')).toBeVisible();

  // A worker may hold a second, different document.
  await clickMap(page, AT.W1);
  await chooseDocs(page, { W1: D.D2 });
  await assignSelected(page);
  await expect(row(page, 'W1/D2')).toBeVisible();
  expect((await pairs(page)).sort()).toEqual(['W1/D2', 'W1/D3', 'W2/D4', 'W3/D1']);

  // The same worker and document twice is refused in plain words.
  await clickMap(page, AT.W1);
  await chooseDocs(page, { W1: D.D3 });
  await assignSelected(page);
  await expect(work(page).getByRole('alert')).toContainText('W1 already has queued work (D3)');
  expect(await pairs(page)).toHaveLength(4);
  expect((await read(page, (p) => p.stats())).jobsSubmitted).toBe(0);
});

test('Task: cancel, replace, undo and redo before running', async ({ page }) => {
  await openCrew(page);
  await supply(page);
  await dragBox(page, [12, 28], [40, 66]);
  await page.keyboard.press('Control+1');
  await clickMap(page, AT.REPORT, { button: 'right' });
  await expect(rows(page)).toHaveCount(3);

  // Cancel W2, then undo the cancel from the row.
  await work(page).getByRole('button', { name: 'Cancel W2/D2' }).click();
  await expect(row(page, 'W2/D2')).toContainText('cancelled');
  await expect(row(page, 'W2/D2')).toContainText('Operator edit');
  expect(await pairs(page)).toEqual(['W1/D1', 'W3/D3']);
  await work(page).getByRole('button', { name: 'Undo cancel of W2/D2' }).click();
  await expect(row(page, 'W2/D2')).toContainText('queued');

  // Toolbar Undo and Redo, then the keyboard shortcut.
  await work(page).getByRole('button', { name: 'Cancel W2/D2' }).click();
  await expect(row(page, 'W2/D2')).toContainText('cancelled');
  await toolbarUndo(page).click();
  await expect(row(page, 'W2/D2')).toContainText('queued');
  await toolbarRedo(page).click();
  await expect(row(page, 'W2/D2')).toContainText('cancelled');
  await clickMap(page, AT.EMPTY);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(row(page, 'W2/D2')).toContainText('queued');

  // Replace W3's document, then undo the replace.
  await work(page).getByRole('combobox', { name: 'Replace W3 document' }).selectOption({ label: D.D4 });
  await work(page).getByRole('button', { name: 'Replace W3/D3' }).click();
  await expect(row(page, 'W3/D3')).toContainText('replaced by D4');
  await expect(row(page, 'W3/D4')).toContainText('Operator edit');
  expect((await pairs(page)).sort()).toEqual(['W1/D1', 'W2/D2', 'W3/D4']);
  await work(page).getByRole('button', { name: 'Undo replace of W3/D4' }).click();
  expect((await pairs(page)).sort()).toEqual(['W1/D1', 'W2/D2', 'W3/D3']);
  expect((await read(page, (p) => p.stats())).jobsSubmitted).toBe(0);
});

test('Task: the demo cell, run the queue and read the report (W1/D1, W2/D4, W3/D3; D2 absent)', async ({ page }) => {
  await openCrew(page);
  await dragBox(page, [12, 28], [40, 66]);
  await page.keyboard.press('Control+1');
  await supply(page);
  await clickMap(page, AT.EMPTY);
  await page.keyboard.press('1');
  await clickMap(page, AT.REPORT, { button: 'right' });
  await expect(rows(page)).toHaveCount(3);
  await work(page).getByRole('combobox', { name: 'Replace W2 document' }).selectOption({ label: D.D4 });
  await work(page).getByRole('button', { name: 'Replace W2/D2' }).click();
  await expect(row(page, 'W2/D2')).toContainText('replaced by D4');
  expect((await read(page, (p) => p.stats())).adapterCalls).toBe(0);

  await work(page).getByRole('button', { name: 'Run queue' }).click();
  await expect(work(page)).toContainText('Round 1: 3 done');
  await expect(work(page).getByRole('progressbar', { name: 'Run progress' })).toHaveAttribute('aria-valuenow', '3');
  await expect(entries(page)).toHaveCount(3);
  for (const [w, d] of [['W1', 'D1'], ['W3', 'D3'], ['W2', 'D4']] as const) {
    const e = entries(page).filter({ hasText: `${w} / ${d}` });
    await expect(e).toContainText(KEY[d]);
    await expect(e).toContainText('Local simulator');
  }
  await expect(page.locator('body')).not.toContainText(KEY.D2);

  // The large report is readable in full and closes with Escape.
  await reportPanel(page).getByRole('button', { name: 'Open large report' }).click();
  const dialog = page.getByRole('dialog', { name: 'Crew report' });
  await expect(dialog.getByLabel('Report as Markdown')).toContainText('## W2 / D4 - Observatory night report');
  for (const d of ['D1', 'D3', 'D4'] as const) await expect(dialog.getByLabel('Report as Markdown')).toContainText(KEY[d]);
  await expect(dialog.getByLabel('Report as Markdown')).not.toContainText(KEY.D2);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect((await read(page, (p) => p.crewReport())).markdown).not.toContain(KEY.D2);
  expect(await read(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: 3, adapterCalls: 3 });
});

test('Task: copy, save as .md and print the report', async ({ page, context }) => {
  await context.addInitScript(() => {
    // Headless Chromium has no printer: record the call instead of opening a dialog.
    (window as unknown as { print: () => void }).print = () => ((window as unknown as { __printed: boolean }).__printed = true);
  });
  await openCrew(page);
  await supply(page);
  await expect(reportPanel(page).getByRole('button', { name: 'Copy Markdown' })).toBeDisabled();
  await expect(reportPanel(page)).toContainText('Nothing to copy, save or print yet.');
  await clickMap(page, AT.W1);
  await assignSelected(page);
  await work(page).getByRole('button', { name: 'Run queue' }).click();
  await expect(entries(page).first()).toContainText(KEY.D1);

  await reportPanel(page).getByRole('button', { name: 'Copy Markdown' }).click();
  await expect(reportPanel(page).getByRole('status')).toContainText('Copied the report as Markdown.');
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toBe((await read(page, (p) => p.crewReport())).markdown);
  expect(clip).toContain('# Crew report');

  const [download] = await Promise.all([page.waitForEvent('download'), reportPanel(page).getByRole('button', { name: 'Save as .md' }).click()]);
  expect(download.suggestedFilename()).toBe('crew-report-round-1.md');
  const { readFile } = await import('node:fs/promises');
  expect(await readFile((await download.path())!, 'utf8')).toBe(clip);

  const [popup] = await Promise.all([context.waitForEvent('page'), reportPanel(page).getByRole('button', { name: 'Print' }).click()]);
  await popup.waitForLoadState();
  await expect(popup.getByRole('heading', { name: 'Crew report', level: 1 })).toBeVisible();
  await expect(popup.getByRole('heading', { name: /W1 \/ D1/, level: 2 })).toBeVisible();
  await expect(popup.locator('body')).toContainText(KEY.D1);
});

test('Task: start a new round without stale duplicates, and read the earlier round', async ({ page }) => {
  await openCrew(page);
  await supply(page);
  await expect(work(page).getByRole('button', { name: 'Start new round' })).toBeDisabled();
  await expect(work(page)).toContainText('Nothing has finished yet');
  await clickMap(page, AT.W1);
  await assignSelected(page);
  await work(page).getByRole('button', { name: 'Run queue' }).click();
  await expect(entries(page)).toHaveCount(1);

  await work(page).getByRole('button', { name: 'Start new round' }).click();
  await expect(work(page)).toContainText('Round 2: nothing queued yet');
  await expect(rows(page)).toHaveText(/No assignments yet/);
  await expect(entries(page)).toHaveText(/No results yet/);

  // The same worker and document again: one entry in round 2, round 1 stays readable.
  await clickMap(page, AT.W1);
  await assignSelected(page);
  await work(page).getByRole('button', { name: 'Run queue' }).click();
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toContainText('W1 / D1');
  await reportPanel(page).getByRole('combobox', { name: 'Round' }).selectOption({ label: 'Round 1 (finished)' });
  await expect(entries(page)).toHaveCount(1);
  await expect(entries(page).first()).toContainText(KEY.D1);
  expect((await read(page, (p) => p.crewAssignments())).map((a) => a.round)).toEqual([1, null]);
});

test('Task: plain explanations for no documents, objective in the selection, nothing queued, and a worker with queued work', async ({ page }) => {
  await openCrew(page);
  await expect(work(page).getByRole('button', { name: 'Run queue' })).toBeDisabled();
  await expect(work(page)).toContainText('Nothing is queued. Assign a document to a worker first, then press Run queue.');

  // No documents: the assign box says so, and a right-click on the Report hall explains instead of failing silently.
  await clickMap(page, AT.W1);
  await expect(work(page).getByRole('button', { name: 'Assign to report' })).toBeDisabled();
  await expect(work(page)).toContainText('There are no documents yet.');
  await clickMap(page, AT.REPORT, { button: 'right' });
  await expect(page.getByText(/no documents yet/i).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/no-op|no-target|ineligible/);

  // The Report hall in the selection.
  await supply(page);
  await dragBox(page, [12, 28], [112, 70]);
  await expect(work(page)).toContainText('The Report hall is selected too. Select only workers');
  await expect(work(page).getByRole('button', { name: 'Assign to report' })).toBeDisabled();

  // Queued work blocks a duplicate, and the dispatcher's reason is on screen.
  await clickMap(page, AT.W1);
  await assignSelected(page);
  await expect(row(page, 'W1/D1')).toBeVisible();
  await chooseDocs(page, { W1: D.D1 });
  await assignSelected(page);
  await expect(work(page).getByRole('alert')).toContainText('W1 already has queued work (D1)');
});

test('Task: Live Kiro is unavailable, says why, records the attempt, and the local run still finishes', async ({ page }) => {
  await openCrew(page);
  await supply(page);
  await expect(work(page)).toContainText('Live Kiro is not connected in this build');
  await expect(work(page).getByRole('button', { name: 'Try Live Kiro' })).toBeDisabled();
  await clickMap(page, AT.W1);
  await assignSelected(page);
  await work(page).getByRole('button', { name: 'Try Live Kiro' }).click();
  await expect(row(page, 'W1/D1')).toContainText('unresolved');
  await expect(row(page, 'W1/D1')).toContainText('Live Kiro: not verified');
  await expect(row(page, 'W1/D1')).toContainText('nothing was sent');
  await expect(page.getByText('Live Kiro: not verified').first()).toBeVisible();
  await expect(entries(page).first()).not.toContainText('Key fact');
  expect((await read(page, (p) => p.crewAssignments()))[0]).toMatchObject({ state: 'unresolved', source: 'Live Kiro: not verified' });

  await work(page).getByRole('button', { name: 'Run queue' }).click();
  await expect(row(page, 'W1/D1')).toContainText('confirmed');
  await expect(entries(page).first()).toContainText(KEY.D1);
});

test('Task: add a worker by name, give it a document, remove it with a confirm, and undo', async ({ page }) => {
  await openCrew(page);
  await supply(page);
  await typeInto(page, workersPanel(page).getByLabel('Worker name (optional)'), 'Ada');
  await workersPanel(page).getByRole('button', { name: 'Add worker' }).click();
  await expect(workersPanel(page).getByRole('status')).toContainText('Added W5 Ada');
  await expect(page.getByRole('img', { name: 'Project map' }).getByText('W5 Ada')).toBeVisible();

  await workersPanel(page).getByRole('button', { name: 'Select W5 Ada' }).click();
  await chooseDocs(page, { W5: D.D2 });
  await assignSelected(page);
  await expect(row(page, 'W5/D2')).toBeVisible();

  // Removing a worker that has queued work is refused with the reason.
  await workersPanel(page).getByRole('button', { name: 'Remove W5 Ada' }).click();
  await workersPanel(page).getByRole('button', { name: 'Yes, remove W5' }).click();
  await expect(workersPanel(page).getByRole('alert')).toContainText('W5 has queued work. Cancel it first');

  // Cancel, remove with confirm, then undo brings the worker back.
  await work(page).getByRole('button', { name: 'Cancel W5/D2' }).click();
  await workersPanel(page).getByRole('button', { name: 'Remove W5 Ada' }).click();
  await expect(workersPanel(page).getByRole('group', { name: 'Confirm removing W5' })).toBeVisible();
  await workersPanel(page).getByRole('button', { name: 'Yes, remove W5' }).click();
  await expect(workersPanel(page).getByRole('status')).toContainText('Removed W5 Ada');
  await expect(workersPanel(page).getByRole('button', { name: 'Select W5 Ada' })).toHaveCount(0);
  await expect(page.getByRole('img', { name: 'Project map' }).getByText('W5 Ada')).toHaveCount(0);
  await toolbarUndo(page).click();
  await expect(workersPanel(page).getByRole('button', { name: 'Select W5 Ada' })).toBeVisible();
  // the removed worker's number is not reused
  await workersPanel(page).getByRole('button', { name: 'Add worker' }).click();
  await expect(workersPanel(page).getByRole('button', { name: 'Select W6 Worker 6' })).toBeVisible();
});

test('Task: the inspector shows task facts, not coordinates or internal flags', async ({ page }) => {
  await openCrew(page);
  await clickMap(page, AT.W4);
  const inspector = page.getByRole('heading', { name: 'Inspector' }).locator('..');
  await expect(inspector).toContainText('Worker 4');
  await expect(inspector).not.toContainText(/decoy|\bx\b|\by\b|\border\b/);
  await expect(inspector).toContainText('has no documents in this round');
});

test('Task: reload and continue exactly where I was, with no new work submitted', async ({ page }) => {
  await openCrew(page);
  await supply(page);
  await docsPanel(page).getByRole('button', { name: 'Add document' }).click();
  const form = docsPanel(page).getByRole('form', { name: 'Add document' });
  await typeInto(page, form.getByLabel('Title'), 'Kept note');
  await form.getByLabel('Document text').fill('Kept line one\nsecond');
  await form.getByRole('button', { name: 'Save document' }).click();
  await clickMap(page, AT.W1);
  await chooseDocs(page, { W1: 'U1 Kept note' });
  await assignSelected(page);
  await work(page).getByRole('button', { name: 'Run queue' }).click();
  await expect(entries(page).first()).toContainText('Kept line one');
  const before = (await read(page, (p) => p.crewReport())).markdown;

  await page.reload();
  if (!(await page.getByRole('img', { name: 'Project map' }).isVisible().catch(() => false))) await page.getByRole('button', { name: 'CrewCraft' }).click();
  await expect(entries(page).first()).toContainText('Kept line one');
  await expect(docsPanel(page).getByRole('button', { name: /U1 Kept note/ })).toBeVisible();
  expect((await read(page, (p) => p.crewReport())).markdown).toBe(before);
  expect(await read(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0, commandsAccepted: 0 });

  // The next command works with a fresh id.
  await clickMap(page, AT.W2);
  await assignSelected(page);
  await expect(row(page, 'W2/')).toBeVisible();
});

test('Task: keyboard only, select a worker, choose its document and assign', async ({ page }) => {
  await openCrew(page);
  await supply(page);
  /** Tab until the focused control has this accessible name (the key press is the input). */
  const tabTo = async (name: RegExp, key = 'Tab') => {
    for (let i = 0; i < 160; i++) {
      await page.keyboard.press(key);
      const label = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        return el ? (el.getAttribute('aria-label') ?? el.textContent ?? '').trim() : '';
      });
      if (name.test(label)) return;
    }
    throw new Error(`never reached ${name}`);
  };
  await tabTo(/^Select W2 Worker 2$/);
  await page.keyboard.press('Enter');
  await expect(workersPanel(page).getByRole('button', { name: 'Select W2 Worker 2' })).toHaveAttribute('aria-pressed', 'true');
  await tabTo(/^Document for W2$/, 'Shift+Tab'); // the Assign box sits above the Workers panel
  await tabTo(/^Assign to report$/);
  await page.keyboard.press('Enter');
  expect(await pairs(page)).toHaveLength(1);
  await expect(rows(page).first()).toContainText('W2/');
  await expect(rows(page).first()).toContainText('queued');
});

for (const vp of [{ width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
  test(`Task: the report is readable in full at ${vp.width}x${vp.height} with four or more rows`, async ({ page }) => {
    await page.setViewportSize(vp);
    await openCrew(page);
    await supply(page);
    await dragBox(page, [12, 28], [40, 66]);
    await clickMap(page, AT.W4, { shift: true });
    await expect(work(page).getByRole('combobox', { name: /Document for/ })).toHaveCount(4);
    await assignSelected(page);
    await work(page).getByRole('button', { name: 'Run queue' }).click();
    await expect(entries(page)).toHaveCount(4);

    await reportPanel(page).getByRole('button', { name: 'Open large report' }).click();
    const body = page.getByRole('dialog', { name: 'Crew report' }).getByLabel('Report as Markdown');
    const box = (await body.boundingBox())!;
    expect(box.height).toBeGreaterThan(Math.min(360, vp.height * 0.5));
    // every row's Key fact is visible without scrolling the dialog
    for (const d of ['D1', 'D2', 'D3', 'D4'] as const) await expect(body).toContainText(KEY[d]);
    expect(await body.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `../.tmp/s4-crew-${vp.width}x${vp.height}.png` });
  });
}
