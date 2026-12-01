import { expect, test, type Page } from '@playwright/test';

/**
 * S6b: Reset is a new session, and a reload restores selection, groups, playhead and open widgets.
 * Fixture domain (`/?fixture=1`), real pointer and keyboard input, controls found by visible text or role.
 * window.__dc is read-only here: assertions only.
 */
async function open(page: Page) {
  await page.goto('/?fixture=1');
  await page.getByRole('navigation', { name: 'Domain switcher' }).getByRole('button', { name: 'Fixture' }).click();
  await expect(page.getByText('Regional services shore')).toBeVisible();
}
const dc = <T,>(page: Page, expr: string) => page.evaluate<T>(`window.__dc.${expr}`);
const unit = (page: Page, n: number) => page.getByText(`u${n}`, { exact: true }).first();
const commands = (page: Page) => page.getByLabel('Commands');
async function clickStage(page: Page, x: number, y: number) {
  const b = (await page.locator('.dc-viewport').boundingBox())!;
  await page.mouse.click(b.x + x, b.y + y);
}

test('reload restores the selection, the saved group and the open widget', async ({ page }) => {
  await open(page);
  await unit(page, 2).click();
  await page.keyboard.press('Control+1');
  await page.getByRole('button', { name: 'Fixture timeline' }).click();
  await expect(page.getByRole('button', { name: 'Fixture timeline' })).toHaveAttribute('aria-pressed', 'true');
  expect(await dc(page, 'selection()')).toEqual(['u2']);
  await page.reload();
  await expect(page.getByText('Regional services shore')).toBeVisible(); // the host remembers the domain
  expect(await dc(page, 'selection()')).toEqual(['u2']);
  expect(await dc(page, 'groups()')).toEqual({ '1': ['u2'] });
  expect(await dc(page, 'widgets()')).toEqual(['fx-timeline']);
  await expect(page.getByTestId('surface')).toHaveAttribute('data-selected-ids', 'u2');
});

test('a corrupt saved view and a corrupt group record never blank the page', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('dc:view:fx', '{{{ not json');
    localStorage.setItem('dc:groups:fx', '["x"');
    localStorage.setItem('dc:host:v1', JSON.stringify({ v: 1, domain: 'fx', theme: 'neutral' }));
  });
  await page.goto('/?fixture=1');
  await expect(page.getByText('Regional services shore')).toBeVisible();
  expect(await dc(page, 'selection()')).toEqual([]);
});

test('Reset: cancel keeps everything, the export is offered first, confirm starts a new session and the reload stays clean', async ({ page }) => {
  await open(page);
  await unit(page, 1).click();
  await commands(page).getByRole('button', { name: /^Move/ }).first().click();
  await clickStage(page, 280, 200);
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
  await page.keyboard.press('Control+1'); // save group 1
  expect(await dc(page, 'groups()')).toEqual({ '1': ['u1'] });
  await expect(page.getByTestId('queue')).toContainText('Move');

  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('1 command');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  const [download] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Export journal first' }).click()]);
  expect(download.suggestedFilename()).toBe('directorcraft-fx-journal.json');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 }); // cancel changed nothing

  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect.poll(() => dc(page, 'positionOf("u1")')).toEqual({ x: 0, y: 0 });
  expect(await dc(page, 'selection()')).toEqual([]);
  expect(await dc(page, 'groups()')).toEqual({});
  await expect(page.getByTestId('queue')).toContainText('Nothing has run yet');
  expect(await dc(page, 'stats().commandsAccepted')).toBe(0);
  // the new session keeps working, and the old journal does not come back after a reload
  await unit(page, 2).click();
  await page.reload();
  await expect(page.getByText('Regional services shore')).toBeVisible();
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 0, y: 0 });
  expect(await dc(page, 'selection()')).toEqual(['u2']);
  expect(await page.evaluate(() => localStorage.getItem('dc:groups:fx'))).toBeNull();
});
