import { expect, test, type Page } from '@playwright/test';
import { centreOf, clickAt, disabledButtonsWithoutReason, dragBox, expectNoInternalWords, helpDialog, openDomain, readProbe, type Pt } from './user-helpers';

/**
 * First-run gate (production-bar section 7, T-402). Per domain: empty storage, a person who has only the screen to go on
 * completes the goal. Real pointer and keyboard input; controls are found by visible text, role or label; `window.__dc`
 * is read for assertions only. No test-id locators, no storage seeding (the suite's `dc:help-seen` preset is replaced by
 * empty storage here, so the first-run help dialog must appear and be readable).
 */
test.use({ storageState: { cookies: [], origins: [] } });

type Probe = {
  selection(): string[];
  stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number };
};
const stats = (page: Page) => readProbe<Probe, ReturnType<Probe['stats']>>(page, (p) => p.stats());

/** Live Kiro is never claimed: the host says "not verified" and, beside it, why in one line (X12). */
async function expectLiveKiroNotVerified(page: Page) {
  await expect(page.getByText('Live Kiro: not verified', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('No Kiro gateway has returned a verified result, so every result is from the Local simulator.')).toBeVisible();
}

/** The first-run dialog is shown, explains the gestures, and is dismissed with its visible "Got it" button. */
async function readAndDismissHelp(page: Page, mustMention: RegExp) {
  const help = helpDialog(page);
  await expect(help).toBeVisible();
  await expect(help).toContainText('Select.');
  await expect(help).toContainText('Ctrl+1');
  await expect(help).toContainText('Command shortcuts (typed phrases, not AI)');
  await expect(help).toContainText(mustMention);
  expect(await help.innerText()).not.toMatch(/<\/?code>/); // the shortcut examples render as text, not as markup
  expect((await stats(page)).commandsAccepted).toBe(0); // reading help authors nothing
  await page.getByRole('button', { name: 'Got it' }).click();
  await expect(help).toHaveCount(0);
  await expectLiveKiroNotVerified(page);
}

test.describe('first run: FilmCraft', () => {
  test('select performers and send them to a free point on the floor, from the on-screen words only', async ({ page }) => {
    await openDomain(page, 'FilmCraft');
    await readAndDismissHelp(page, /Marks A, B and C/);
    const map = page.getByRole('group', { name: /^FilmCraft map/ });
    await expect(map).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => readProbe<{ stageReady?: () => boolean }, boolean>(page, (p) => p.stageReady?.() ?? false), { timeout: 40_000 }).toBe(true);
    // the hint bar says how to select and send ("drag a box ... Right-click the floor")
    await expect(page.getByText(/drag a box around several to select/)).toBeVisible();
    // Select: drag a box around Ada, Bo and Cy (their names are on the stage)
    const labels = await Promise.all(['Ada', 'Bo', 'Cy'].map((n) => centreOf(map.getByText(n, { exact: true }))));
    const x0 = Math.min(...labels.map((l) => l.x)) - 45;
    const x1 = Math.max(...labels.map((l) => l.x)) + 45;
    const y0 = Math.min(...labels.map((l) => l.y)) - 35;
    const y1 = Math.max(...labels.map((l) => l.y)) + 90;
    await dragBox(page, { x: x0, y: y0 }, { x: x1, y: y1 });
    await expect(page.getByText('3 selected', { exact: true })).toBeVisible();
    // Command: "Move to…" in the Commands box, then click a free point on the floor (a marker previews the destination first)
    const commands = page.getByLabel('Commands', { exact: true });
    await commands.getByRole('button', { name: /^Move to/ }).click();
    const box = (await map.boundingBox())!;
    const free: Pt = { x: box.x + box.width * 0.62, y: box.y + box.height * 0.55 };
    await page.mouse.move(free.x, free.y, { steps: 3 });
    await expect(page.getByText(/^Move: \(-?[\d.]+, -?[\d.]+\)$/)).toBeVisible();
    await clickAt(page, free);
    // The result lands in the Queue with its source label; the Move is a recorded command
    const queue = page.getByRole('complementary', { name: 'Queue, entities and domain panels' });
    await expect(queue.getByText(/Move/).first()).toBeVisible();
    await expect(queue.getByText('Operator edit').first()).toBeVisible(); // an edit by the operator, not a simulator result (RA1 L-3)
    expect((await stats(page)).commandsAccepted).toBe(1);
    // Undo is offered, and says what it will undo
    await expect(page.getByRole('button', { name: 'Undo', exact: true }).first()).toBeEnabled();
    await expectNoInternalWords(page);
    expect(await disabledButtonsWithoutReason(page)).toEqual([]);
  });
});

test.describe('first run: CrewCraft', () => {
  test('assign documents to workers, run the queue and read the report, from the on-screen words only', async ({ page }) => {
    await openDomain(page, 'CrewCraft');
    await readAndDismissHelp(page, /Run queue/);
    const projectMap = page.getByRole('img', { name: 'Project map' });
    await expect(projectMap).toBeVisible();
    // Empty states say what to do next
    await expect(page.getByText('No documents yet.')).toBeVisible();
    await expect(page.getByText(/Nothing is queued\. Assign a document to a worker first/).first()).toBeVisible();
    // "Assign documents" is unavailable until workers are selected, and its name says why (X3)
    await expect(page.getByRole('button', { name: /^Assign documents.*Select a unit first/ })).toBeVisible();
    // Documents: the panel offers fixture documents
    await page.getByRole('button', { name: 'Supply fixture documents' }).click();
    // Select: drag a box around W1, W2 and W3 on the map. Each name plate sits under its ghost, so the box reaches up past the plates to the ghosts.
    const w = await Promise.all(['W1', 'W2', 'W3'].map((n) => centreOf(projectMap.getByText(n, { exact: true }))));
    await dragBox(page, { x: Math.min(...w.map((p) => p.x)) - 30, y: Math.min(...w.map((p) => p.y)) - 75 }, { x: Math.max(...w.map((p) => p.x)) + 30, y: Math.max(...w.map((p) => p.y)) + 25 });
    await expect(page.getByText('3 selected', { exact: true })).toBeVisible();
    // Command: right-click the Report hall, as the help says
    await clickAt(page, await centreOf(projectMap.getByText('Report', { exact: true })), 'right');
    const work = page.getByRole('region', { name: 'Crew work' });
    // A picker offers a document per selected worker; "Assign to report" queues them
    await expect(work.getByRole('combobox', { name: 'Document for W1' })).toBeVisible();
    await work.getByRole('button', { name: 'Assign to report' }).click();
    const assignments = work.getByRole('list', { name: 'Assignments' }).getByRole('listitem');
    await expect(assignments).toHaveCount(3);
    // Nothing has run yet: no jobs
    expect((await stats(page)).jobsSubmitted).toBe(0);
    await work.getByRole('button', { name: 'Run queue' }).click();
    // Run: each assignment shows progress and a result; the report lists them with a detail each
    const report = page.getByRole('region', { name: 'Report', exact: true });
    const entries = report.getByRole('list', { name: /Report entries/ }).getByRole('listitem');
    await expect(entries).toHaveCount(3);
    for (let i = 0; i < 3; i++) await expect(entries.nth(i)).toContainText('Key fact:');
    expect((await stats(page)).jobsSubmitted).toBe(3);
    // The report says where each result came from and can be copied
    await expect(report.getByText('Local simulator').first()).toBeVisible();
    await expect(report.getByRole('button', { name: 'Copy Markdown' })).toBeEnabled();
    // Live Kiro is not verified, with its one-line reason beside it
    await expect(page.getByText('Live Kiro: not verified').first()).toBeVisible();
    await expect(page.getByText('Live Kiro is not connected in this build.')).toBeVisible();
    await expectNoInternalWords(page);
    expect(await disabledButtonsWithoutReason(page)).toEqual([]);
  });
});

test.describe('first run: AWSCraft', () => {
  test('select the Auto Scaling group, Set desired capacity to 3, and read the readiness labels as the fleet fills', async ({ page }) => {
    await openDomain(page, 'AWSCraft');
    await readAndDismissHelp(page, /Set desired capacity to 3/);
    // Nothing is claimed ready before anything runs
    await expect(page.getByText('Idle: no fleet change in progress')).toBeVisible();
    await expect(page.getByText(/\d of \d ready/)).toHaveCount(0);
    // The help names the Auto Scaling group; its marker is on the map
    const asg = page.getByRole('img', { name: /storefront-asg$/ });
    await expect(asg).toBeVisible({ timeout: 15_000 });
    // Set desired capacity is unavailable until something is selected, and its name says why
    await expect(page.getByRole('button', { name: /^Set desired capacity to 3.*Select an Auto Scaling Group/ })).toBeVisible();
    await clickAt(page, await centreOf(asg));
    await expect(page.getByRole('button', { name: /^Set desired capacity to 3/ }).first()).toBeEnabled();
    // The card says it cannot be undone before it runs
    await expect(page.getByText('Cannot be undone').first()).toBeVisible();
    await page.getByRole('button', { name: /^Set desired capacity to 3/ }).click();
    // Requested 3, two in service: the label states what it counts and never says "N of 3 ready"
    await expect(page.getByText('2 healthy of 3 requested, 2 in service')).toBeVisible();
    await expect(page.getByText(/\d of 3 ready/)).toHaveCount(0);
    // Step the simulator clock; whenever "N of 3 ready" is on screen, three instances are in service
    type Aws = { aws(): { inService: string[]; ready: string[]; converged: boolean } };
    const step = page.getByRole('button', { name: 'Step', exact: true });
    const seen = new Set<string>();
    for (let i = 0; i < 12 && !(await page.getByText('3 of 3 ready').first().isVisible()); i++) {
      await step.click();
      const ready = await page.getByText(/\d of 3 ready/).first().textContent({ timeout: 500 }).catch(() => null);
      if (ready) {
        seen.add(ready.trim());
        expect((await readProbe<Aws, string[]>(page, (p) => p.aws().inService)).length, `"${ready.trim()}" shown`).toBe(3);
      }
    }
    await expect(page.getByText('3 of 3 ready').first()).toBeVisible();
    expect([...seen]).toContain('2 of 3 ready'); // two healthy while the third boots
    expect(await readProbe<Aws, boolean>(page, (p) => p.aws().converged)).toBe(true);
    await expectNoInternalWords(page);
    expect(await disabledButtonsWithoutReason(page)).toEqual([]);
  });
});
