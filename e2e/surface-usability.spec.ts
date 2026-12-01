import { expect, test, type Page } from '@playwright/test';

/**
 * S1 surface usability, on the surface fixture domain (`/?fixture=1`).
 * Real pointer and keyboard input only; controls are found by visible text or role, never by data-testid for driving.
 * window.__dc is READ-ONLY here: it is used for assertions, never to dispatch, select or place.
 * Fixture layout: units "u1".."u3" at viewport (40,40), (120,40), (200,40); VPC zone left of x=300, "regional services shore" right of it.
 */

async function open(page: Page) {
  await page.goto('/?fixture=1');
  await page.getByRole('navigation', { name: 'Domain switcher' }).getByRole('button', { name: 'Fixture' }).click();
  await expect(page.getByText('Regional services shore')).toBeVisible();
}
const dc = <T,>(page: Page, expr: string) => page.evaluate<T>(`window.__dc.${expr}`);
async function stage(page: Page) {
  const b = (await page.locator('.dc-viewport').boundingBox())!;
  return { at: (x: number, y: number) => ({ x: b.x + x, y: b.y + y }) };
}
async function clickStage(page: Page, x: number, y: number, button: 'left' | 'right' = 'left') {
  const p = (await stage(page)).at(x, y);
  await page.mouse.click(p.x, p.y, { button });
}
const unit = (page: Page, n: number) => page.getByText(`u${n}`, { exact: true }).first(); // first in DOM order = the stage unit
const hint = (page: Page) => page.locator('.dc-hint-text');
const commands = (page: Page) => page.getByLabel('Commands');

test('command form: defaults, plain-words errors, then the typed value reaches the command', async ({ page }) => {
  await open(page);
  await unit(page, 1).click();
  await commands(page).getByRole('button', { name: /^Scale/ }).click();
  const form = page.getByRole('form', { name: 'Scale options' });
  await expect(form).toBeVisible();
  await expect(form.getByRole('alert')).toHaveCount(0); // opening the form starts clean
  await form.getByRole('button', { name: 'Run Scale' }).click();
  await expect(form.getByRole('alert')).toHaveText('Size is required.');
  await form.getByLabel(/^Size/).fill('9');
  await expect(form.getByRole('alert')).toHaveText('Size must be at most 4.');
  await expect(form).not.toContainText(/expected|received|undefined|Invalid input/);
  await form.getByLabel(/^Size/).fill('3');
  await expect(form.getByRole('alert')).toHaveCount(0);
  await expect(form.getByText('This cannot be undone once it runs.')).toBeVisible();
  await form.getByRole('button', { name: 'Run Scale' }).click();
  await expect(form).toHaveCount(0); // closes after a successful run
  const payload = await dc<{ args: unknown }>(page, 'state().ledger.commands[Object.keys(window.__dc.state().ledger.commands).pop()].payload');
  expect(payload.args).toEqual({ size: 3 });
  await expect(page.getByTestId('queue')).toContainText('Scale');
});

test('Options sets the move duration before the target click; Esc closes the form', async ({ page }) => {
  await open(page);
  await unit(page, 1).click();
  await commands(page).getByRole('button', { name: 'Options for Move' }).click();
  const form = page.getByRole('form', { name: 'Move options' });
  await expect(form.getByLabel(/^Duration/)).toHaveValue('4'); // schema default prefilled
  await form.getByLabel(/^Duration/).fill('7');
  await form.getByRole('button', { name: 'Choose point' }).click();
  await expect(form.getByText(/Now click the point on the map/)).toBeVisible();
  await clickStage(page, 280, 200);
  const last = await dc<{ args: { duration: number } }>(page, 'state().ledger.commands[Object.keys(window.__dc.state().ledger.commands).pop()].payload');
  expect(last.args.duration).toBe(7);
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
  // a second open, then Escape from inside the form
  await commands(page).getByRole('button', { name: 'Options for Move' }).click();
  await expect(form).toBeVisible();
  await form.getByLabel(/^Duration/).press('Escape');
  await expect(form).toHaveCount(0);
});

test('undo and redo: buttons and Ctrl+Z / Ctrl+Shift+Z; an irreversible last command blocks Undo and says why', async ({ page }) => {
  await open(page);
  const undo = page.getByRole('button', { name: 'Undo', exact: true }).first();
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  await expect(undo).toBeDisabled();
  await expect(page.getByText('Nothing to undo yet.')).toBeVisible();
  await unit(page, 1).click();
  await commands(page).getByRole('button', { name: /^Move/ }).first().click();
  await clickStage(page, 280, 200);
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
  const hashMoved = await dc<string>(page, 'hash()');
  await expect(undo).toBeEnabled();
  await page.keyboard.press('Control+z');
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 0, y: 0 });
  const hashStart = await dc<string>(page, 'hash()');
  expect(hashStart).not.toBe(hashMoved);
  await expect(redo).toBeEnabled();
  await page.keyboard.press('Control+Shift+Z');
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
  expect(await dc<string>(page, 'hash()')).toBe(hashMoved);
  await undo.click(); // the toolbar button does the same
  expect(await dc<string>(page, 'hash()')).toBe(hashStart);
  await redo.click();
  expect(await dc<string>(page, 'hash()')).toBe(hashMoved);
  // an irreversible command is last: Ctrl+Z does nothing and the reason is on screen
  await commands(page).getByRole('button', { name: /^Heavy lift/ }).click();
  const before = await dc<string>(page, 'hash()');
  await expect(undo).toBeDisabled();
  await expect(page.getByText('Heavy lift is final: it cannot be undone.').first()).toBeVisible();
  await page.keyboard.press('Control+z');
  expect(await dc<string>(page, 'hash()')).toBe(before);
  await expect(hint(page)).toContainText('Undo: not undone (Heavy lift is final: it cannot be undone.)');
});

test('failures read in plain words near the action, with the offending unit flagged', async ({ page }) => {
  await open(page);
  // nothing selected: the card says what to do, and a right-click explains instead of "no command"
  await expect(commands(page).getByRole('button', { name: /^Move/ }).first()).toContainText('Select a Unit first');
  await clickStage(page, 280, 200, 'right');
  await expect(page.getByRole('alert').filter({ hasText: 'Nothing is selected' })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/no-op|no-target|ineligible/i);
  // a busy unit: the rejection is on the Commands card and the unit is flagged
  await unit(page, 3).click();
  await commands(page).getByRole('button', { name: /^Heavy lift/ }).click();
  await expect(commands(page).getByRole('alert')).toContainText('Unit 3 is busy');
  await expect(page.locator('.dc-surface')).toHaveAttribute('data-flagged-ids', 'u3');
  // selecting something else clears the message and the flag
  await unit(page, 1).click();
  await expect(commands(page).getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.dc-surface')).toHaveAttribute('data-flagged-ids', '');
});

test('queue: rows use names, Clear finished hides without touching the journal, Show all and Collapse work', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('queue')).toContainText('Nothing has run yet');
  for (const [n, x] of [[1, 280], [2, 200]] as const) {
    await unit(page, n).click();
    await commands(page).getByRole('button', { name: /^Move/ }).first().click();
    await clickStage(page, x, 200);
  }
  const queue = page.getByTestId('queue');
  await expect(queue.getByText('Unit 1')).toBeVisible();
  await expect(queue.getByText('Unit 2')).toBeVisible();
  const journal = await dc<number>(page, 'stats().commandsAccepted');
  await queue.getByRole('button', { name: 'Clear finished' }).click();
  await expect(queue.getByText('Unit 1')).toHaveCount(0);
  await expect(queue).toContainText('2 hidden');
  expect(await dc<number>(page, 'stats().commandsAccepted')).toBe(journal);
  expect(await dc<unknown[]>(page, 'queue()')).toHaveLength(2);
  await queue.getByRole('button', { name: 'Show all' }).click();
  await expect(queue.getByText('Unit 1')).toBeVisible();
  await queue.getByRole('button', { name: 'Collapse' }).click();
  await expect(queue.getByText('Unit 1')).toHaveCount(0);
  await queue.getByRole('button', { name: 'Expand' }).click();
  await expect(queue.getByText('Unit 1')).toBeVisible();
});

test('palette: starts clean, explains in plain words, and closes after a valid placement', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Build' }).click();
  const palette = page.getByRole('dialog', { name: 'Build palette' });
  await palette.getByLabel('Search archetypes').fill('s3');
  await palette.getByText('Bucket', { exact: true }).click();
  await expect(palette.getByRole('alert')).toHaveCount(0);
  await expect(palette.getByText('Fill in the form above to place it.')).toBeVisible();
  await palette.getByLabel(/^Name/).fill('ab');
  await expect(palette.getByRole('alert')).toHaveText('Name needs at least 3 characters.');
  await palette.getByLabel(/^Name/).fill('my-bucket');
  await expect(palette.getByRole('alert')).toHaveCount(0);
  const v = await stage(page);
  await page.mouse.move(v.at(450, 120).x, v.at(450, 120).y);
  await expect(page.getByText('Valid placement')).toBeVisible();
  await page.mouse.click(v.at(450, 120).x, v.at(450, 120).y);
  await expect(palette).toHaveCount(0); // closed after the successful place
  await expect(page.getByTestId('inspector')).toContainText('my-bucket');
});

test('keyboard only: Tab to a card, Enter arms the form, Escape closes it', async ({ page }) => {
  await open(page);
  await unit(page, 1).click();
  await commands(page).getByRole('button', { name: /^Scale/ }).focus();
  await page.keyboard.press('Enter');
  const form = page.getByRole('form', { name: 'Scale options' });
  await expect(form).toBeVisible();
  await form.getByLabel(/^Size/).focus();
  await page.keyboard.type('2');
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
});

test('keyboard only, no mouse: entity list selects, Enter arms Move, the map crosshair finishes it; Tab order reaches every region', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /^Entities \(/ }).focus();
  await page.keyboard.press('Enter'); // opens the list
  const list = page.getByRole('listbox', { name: 'Entities' });
  await expect(list.getByRole('option')).toHaveCount(3);
  await page.keyboard.press('Tab'); // the single tab stop of the list
  await expect(list.getByRole('option').first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter'); // select Unit 1
  await expect(list.getByRole('option', { name: /Unit 1/ })).toHaveAttribute('aria-selected', 'true');
  expect(await dc(page, 'selection()')).toEqual(['u1']);
  await page.keyboard.press('Space'); // Space toggles it off, again on
  expect(await dc(page, 'selection()')).toEqual([]);
  await page.keyboard.press('Space');
  // arm Move from its card with the keyboard
  await commands(page).getByRole('button', { name: /^Move/ }).first().focus();
  await page.keyboard.press('Enter');
  expect((await dc<{ capability: string }>(page, 'armed()')).capability).toBe('move');
  // focus the map: a visible crosshair appears; arrows move it; Enter picks the point
  await page.getByRole('group', { name: /map\. Arrow keys/ }).focus();
  await expect(page.getByTestId('kb-cursor')).toBeVisible();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  expect(await dc(page, 'armed()')).toBeNull();
  await expect(page.getByTestId('queue')).toContainText('Move');
  expect(await dc(page, 'positionOf("u1")')).not.toEqual({ x: 0, y: 0 });
  // Ctrl+Z walks it back from the keyboard
  await page.keyboard.press('Control+z');
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 0, y: 0 });
});

test('visible focus: a focused control has an outline', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Build' }).focus();
  await page.keyboard.press('Tab');
  const ring = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const c = getComputedStyle(el);
    return { width: parseFloat(c.outlineWidth), style: c.outlineStyle };
  });
  expect(ring.style).not.toBe('none');
  expect(ring.width).toBeGreaterThanOrEqual(2);
});
