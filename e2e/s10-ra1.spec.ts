import { expect, test, type Page } from '@playwright/test';
import { centreOf, clickAt, helpDialog, openDomain, readProbe } from './user-helpers';

/**
 * RA1 re-audit findings fixed in S10, each reproduced with real pointer and keyboard input (window.__dc is read, never used to act).
 *  H-1 redo chain, M-1 quick-assign with more workers than documents, M-3 visible progress, M-4 help dialog focus and skip links,
 *  L-1 duration 0, L-4 inspector internals, L-5 dismissable notice.
 */
/** Ada's cues as [time, x, y] (read-only probe). */
const cuesIn = async (page: Page): Promise<number[][]> =>
  JSON.parse(await readProbe<{ state(): { domain: { film: { cues: Record<string, { time: number; x: number; y: number }[]> } } } }, string>(page, (p) => JSON.stringify(p.state().domain.film.cues['perf-1']!.map((c) => [c.time, c.x, c.y]))));

async function openFilm(page: Page) {
  await openDomain(page, 'FilmCraft');
  await expect.poll(() => readProbe<{ stageReady(): boolean }, boolean>(page, (p) => p.stageReady()), { timeout: 40_000 }).toBe(true);
  await expect(page.getByText(/^Mark B/)).toBeVisible();
}
const nameLabel = (page: Page, name: string) => page.getByRole('group', { name: /^FilmCraft map/ }).getByText(name, { exact: true });
/** Click a performer's body: it stands below its name label. */
async function selectAda(page: Page) {
  const l = await centreOf(nameLabel(page, 'Ada'));
  for (const dy of [45, 60, 75, 90, 30, 105]) {
    await clickAt(page, { x: l.x, y: l.y + dy });
    if ((await readProbe<{ selection(): string[] }, string[]>(page, (p) => p.selection())).includes('perf-1')) return;
  }
  throw new Error('could not select Ada');
}

test.describe('FilmCraft', () => {
  test('H-1: Move, add a waypoint, drag it, Undo x3, Redo x3 (keys) brings the same shot back, and Undo x3 again returns to the start', async ({ page }) => {
    await openFilm(page);
    const start = await cuesIn(page);
    await selectAda(page);
    const map = (await page.getByRole('group', { name: /^FilmCraft map/ }).boundingBox())!;
    await clickAt(page, { x: map.x + map.width * 0.6, y: map.y + map.height * 0.5 }, 'right'); // Move to a floor point
    await expect.poll(async () => (await cuesIn(page)).length).toBe(2);
    // Add a waypoint at the middle of the shot
    const scrub = page.getByRole('slider', { name: /Scrub the shot/ });
    const sb = (await scrub.boundingBox())!;
    await clickAt(page, { x: sb.x + sb.width * 0.5, y: sb.y + sb.height / 2 });
    await page.getByRole('button', { name: 'Add waypoint at playhead' }).click();
    const waypointAt = { x: map.x + map.width * 0.45, y: map.y + map.height * 0.3 };
    await clickAt(page, waypointAt);
    await expect.poll(async () => (await cuesIn(page)).length).toBe(3);
    // Drag the new waypoint dot to another spot
    await page.mouse.move(waypointAt.x, waypointAt.y);
    await page.mouse.down();
    await page.mouse.move(waypointAt.x - 60, waypointAt.y + 50, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => JSON.stringify((await cuesIn(page))[1])).not.toBe(JSON.stringify([2, 0, 0]));
    const full = await cuesIn(page);
    expect(full).toHaveLength(3);

    await page.getByRole('region', { name: 'FilmCraft control surface' }).focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+z');
    expect(await cuesIn(page)).toEqual(start);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+Shift+z');
    // every redo was accepted: the shot is exactly what it was before the undos
    expect(await cuesIn(page)).toEqual(full);
    await expect(page.getByText(/rejected/i)).toHaveCount(0);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+z');
    expect(await cuesIn(page)).toEqual(start);
  });

  test('L-1: a move duration of 0 says it must be more than 0, and "Choose stage point" says nothing was sent', async ({ page }) => {
    await openFilm(page);
    await selectAda(page);
    await page.getByRole('button', { name: 'Options for Move' }).click();
    const field = page.getByLabel(/^Move duration/);
    await field.fill('0');
    await expect(page.getByText('Move duration (seconds) must be more than 0.')).toBeVisible();
    await page.getByRole('button', { name: 'Choose stage point' }).click();
    await expect(page.getByTestId('arg-error-summary')).toHaveText('Not sent: Move duration (seconds) must be more than 0.');
    await field.fill('0.01');
    await expect(page.getByText('must be more than 0')).toHaveCount(0);
  });

  test('L-4: the inspector shows the performer by name and type, without an id or a colour code', async ({ page }) => {
    await openFilm(page);
    await selectAda(page);
    const inspector = page.getByTestId('inspector');
    await expect(inspector).toContainText('Ada');
    const text = await inspector.innerText();
    expect(text).not.toMatch(/perf-1|#[0-9a-f]{6}|\bcolor\b|\bid\b/i);
  });
});

test.describe('CrewCraft', () => {
  test('M-1 and M-3: five workers and four documents queue together, documents cycle, and the rows show running before confirmed', async ({ page }) => {
    await openDomain(page, 'CrewCraft');
    const projectMap = page.getByRole('img', { name: 'Project map' });
    await page.getByRole('button', { name: 'Supply fixture documents' }).click();
    await page.getByRole('button', { name: 'Add worker' }).click();
    await expect(projectMap.getByText('W5', { exact: true })).toBeVisible();
    // select the five workers from the Entities list: click the first, Shift-click the others
    await page.getByRole('button', { name: /^Entities \(\d+\)$/ }).click();
    const options = page.getByRole('listbox', { name: 'Entities' }).getByRole('option').filter({ hasText: /^Worker \d/ });
    await expect(options).toHaveCount(5);
    await options.first().click();
    await page.keyboard.down('Shift');
    for (let i = 1; i < 5; i++) await options.nth(i).click();
    await page.keyboard.up('Shift');
    await page.getByRole('button', { name: /^Entities \(\d+\)$/ }).click(); // close the list again so the map is as it was
    await expect(page.getByText('5 selected', { exact: true })).toBeVisible();
    const hall = await centreOf(projectMap.getByText('Report', { exact: true }));
    await clickAt(page, { x: hall.x, y: hall.y - 50 }, 'right'); // the hall's body is above its label: quick-assign, no picker
    const work = page.getByRole('region', { name: 'Crew work' });
    const rows = work.getByRole('list', { name: 'Assignments' }).getByRole('listitem');
    await expect(rows).toHaveCount(5);
    await expect(work.getByText(/is not available/)).toHaveCount(0);
    await expect(rows.nth(4)).toContainText('W5/D1'); // past the last document it starts again
    // Run: each row passes through a running state a person can see, then confirms; the count of done work grows step by step
    await work.getByRole('button', { name: 'Run queue' }).click();
    await expect(work.locator('.crew-state', { hasText: 'running' }).first()).toBeVisible({ timeout: 5_000 });
    await expect(work.getByText(/running/).first()).toBeVisible();
    await expect(work.locator('.crew-state', { hasText: 'confirmed' })).toHaveCount(5, { timeout: 15_000 });
    await expect(work.getByTestId('crew-progress')).toContainText('5 done');
  });
});

test.describe('first run keyboard (M-4)', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('the help dialog takes focus, keeps Tab inside, and hands focus to the map when it closes', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(helpDialog(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Got it' })).toBeFocused();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]')), `Tab ${i + 1} stays in the dialog`).toBe(true);
    }
    await page.keyboard.press('Shift+Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(helpDialog(page)).toHaveCount(0);
    await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeFocused();
  });
});

test.describe('skip links (M-4)', () => {
  test('the first Tab reaches "Skip to the map"; Enter puts focus on the map; the entity-list link lands on its toggle', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to the map' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeFocused();
    await page.reload();
    await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to the entity list' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /^Entities \(\d+\)$/ })).toBeFocused();
  });
});

test.describe('set-aside notice (L-5)', () => {
  test('the notice about unreadable records can be dismissed and does not come back on the next load', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => localStorage.setItem('dc:journal:film', '{{{not json'));
    await page.reload();
    const banner = page.getByTestId('storage-banner');
    await expect(banner).toContainText('unreadable and set aside');
    await banner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('storage-banner')).toHaveCount(0);
  });
});
