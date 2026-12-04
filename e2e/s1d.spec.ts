import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * S1d: the user-visible parts of the capability hooks. Real pointer and keyboard input; controls found by visible text,
 * role or label. window.__dc is read for assertions only.
 *   1. Film: dragging a selected performer to a floor point sends it there (same as right-click).
 *   2. AWS: Set desired capacity is labelled "Cannot be undone" on its card and in its form before it runs.
 *   3. AWS: the simulator steps fold under the capacity row in the Queue and expand on click.
 *   4. Crew: Run queue is labelled irreversible, and the cards the panels cover are not on the Commands card.
 */
type Probe = { selection(): string[]; shotCues(id: string): { time: number; x: number; y: number }[]; stageReady(): boolean };
const dc = <T,>(page: Page, f: (p: Probe) => T): Promise<T> => page.evaluate((src) => new Function('p', `return (${src})(p)`)((window as unknown as { __dc: Probe }).__dc) as T, f.toString());

const centerOf = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test('1. Film: drag a selected performer to a floor point and it goes there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'FilmCraft' }).click();
  const map = page.getByRole('group', { name: /^FilmCraft map/ });
  await expect(map).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => dc(page, (p) => p.stageReady()), { timeout: 40_000 }).toBe(true);
  const label = await centerOf(map.getByText('Ada', { exact: true }));
  let grab: { x: number; y: number } | null = null;
  for (const dy of [45, 60, 75, 90, 30, 105]) {
    await page.mouse.click(label.x, label.y + dy);
    if ((await dc(page, (p) => p.selection())).includes('perf-1')) {
      grab = { x: label.x, y: label.y + dy };
      break;
    }
  }
  expect(grab, 'could not click-select Ada').not.toBeNull();
  const before = await dc(page, (p) => p.shotCues('perf-1'));
  const b = (await map.boundingBox())!;
  const to = { x: b.x + b.width * 0.62, y: b.y + b.height * 0.55 };
  await page.mouse.move(grab!.x, grab!.y);
  await page.mouse.down();
  await page.mouse.move((grab!.x + to.x) / 2, (grab!.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByText(/^Move Ada to \(-?[\d.]+, -?[\d.]+\)$/)).toBeVisible();
  const after = await dc(page, (p) => p.shotCues('perf-1'));
  expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
  expect(after.at(-1)!.time).toBe(4);
  expect(await dc(page, (p) => p.selection())).toEqual(['perf-1']); // still selected, not replaced by a box
});

const body = (label: string) => new RegExp(`: ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

async function openAws(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'AWSCraft' }).click();
  await expect(page.getByRole('img', { name: body('storefront-web-1') })).toBeVisible({ timeout: 15_000 });
  const box = (await page.getByRole('img', { name: body('storefront-asg') }).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}
const commands = (page: Page) => page.getByLabel('Commands', { exact: true });

test('2. AWS: Set desired capacity says it cannot be undone on its card and in its form, before it runs', async ({ page }) => {
  await openAws(page);
  await expect(commands(page).getByRole('button', { name: /^Set desired capacity to 3/ })).toContainText('Cannot be undone');
  await page.getByRole('button', { name: /^Options for Set desired capacity/ }).click();
  await expect(page.getByRole('form', { name: /Set desired capacity to 3 options/ })).toContainText('Cannot be undone. A group size change runs to completion');
  // nothing has run yet: the Queue is still empty
  await expect(page.getByText('Nothing has run yet')).toBeVisible();
});

test('3. AWS: simulator steps fold under the capacity row and open on click', async ({ page }) => {
  await openAws(page);
  await commands(page).getByRole('button', { name: /^Set desired capacity to 3/ }).click();
  await expect(page.getByText('Set desired capacity of storefront-asg to 3')).toBeVisible();
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Step', exact: true }).click();
  const queue = page.locator('[data-testid="queue"]');
  const fold = queue.getByText(/^\d+ simulator steps?$/);
  await expect(fold).toBeVisible();
  await expect(queue.getByText('Step simulator clock').first()).toBeHidden();
  await fold.click();
  await expect(queue.getByText('Step simulator clock').first()).toBeVisible();
});

test('4. Crew: Run queue is labelled irreversible; cards the panels cover are not on the Commands card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'CrewCraft' }).click();
  await expect(commands(page)).toBeVisible({ timeout: 15_000 });
  await expect(commands(page).getByRole('button', { name: /^Run queue/ })).toContainText('Cannot be undone');
  await expect(commands(page).getByRole('button', { name: /^Start new round/ })).toContainText('Cannot be undone');
  for (const name of [/^Remove worker/, /^Remove document/, /^Cancel assignment/, /^Reassign document/]) await expect(commands(page).getByRole('button', { name })).toHaveCount(0);
  await expect(commands(page).getByRole('button', { name: /^Assign documents/ })).toBeVisible();
});
