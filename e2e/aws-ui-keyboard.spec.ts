import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * Keyboard-only walk of the AWSCraft stage 2 tasks (stream UI): discover, search and fly, filter, create an instance, set desired
 * capacity, create and configure a Lambda function, preview and approve a delete. Only `page.keyboard` is used: no pointer input and no
 * locator action. A control is reached with Tab (`tabTo`) and operated with Enter, Space, arrows and typing. `window.__dc` is read only.
 */
interface Probe {
  selection(): string[];
  stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number };
  state(): { entities: Record<string, { label?: string; props: Record<string, unknown> }> };
  aws(): { observedDesired: number; inService: string[]; ready: string[]; converged: boolean };
}
const read = <T,>(page: Page, f: (p: Probe) => T): Promise<T> => page.evaluate((src) => new Function('p', `return (${src})(p)`)((window as unknown as { __dc: Probe }).__dc) as T, f.toString());
const isFocused = (l: Locator) => l.evaluate((el) => el === document.activeElement).catch(() => false);

async function tabTo(page: Page, target: Locator, max = 220) {
  await expect(target, 'a control to Tab to must exist exactly once').toHaveCount(1);
  for (let i = 0; i < max; i++) {
    if (await isFocused(target)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`not reachable by Tab within ${max} presses: ${target}`);
}
async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press('Enter');
}
async function typeIn(page: Page, field: Locator, text: string) {
  await tabTo(page, field);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}
const body = (label: string) => new RegExp(`: ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const stepButton = (page: Page) => page.getByRole('button', { name: 'Step', exact: true });
const account = (page: Page) => page.getByRole('region', { name: 'Account' });
const changeSets = (page: Page) => page.getByRole('region', { name: 'Change sets' });
const operations = (page: Page) => page.getByRole('region', { name: 'Operations' });
const inspector = (page: Page) => page.getByTestId('inspector');

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const got = page.getByRole('button', { name: 'Got it' });
  await got.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
  if (await got.isVisible()) await page.keyboard.press('Enter');
  await press(page, page.getByRole('navigation', { name: 'Domain switcher' }).getByRole('button', { name: 'AWSCraft', exact: true }));
  await expect(page.getByRole('img', { name: body('storefront-web-1') })).toBeVisible({ timeout: 15_000 });
}
/** Move the map crosshair until the screen says the spot is valid, then place. */
async function placeByCrosshair(page: Page, want: RegExp = /^Valid:/) {
  await tabTo(page, page.getByRole('group', { name: /^AWSCraft map/ }));
  const valid = () => page.getByRole('status').filter({ hasText: want }).count();
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowLeft');
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowUp');
  for (let row = 0; row < 30; row++) {
    const key = row % 2 === 0 ? 'ArrowRight' : 'ArrowLeft';
    for (let i = 0; i < 50; i++) {
      if (await valid()) return void (await page.keyboard.press('Enter'));
      await page.keyboard.press(key);
    }
    await page.keyboard.press('ArrowDown');
  }
  throw new Error(`the crosshair never reached a spot where the screen says ${want}`);
}
async function buildFrom(page: Page, search: string, item: string) {
  await press(page, page.getByRole('button', { name: 'Build', exact: true }));
  await typeIn(page, page.getByLabel('Search archetypes'), search);
  await press(page, page.getByRole('list').getByRole('button', { name: new RegExp(`^${item}`) }));
}
async function stepUntilIdle(page: Page, scope: Locator) {
  for (let i = 0; i < 10 && (await scope.getByTestId('aws-op-row').count()) > 0; i++) await press(page, stepButton(page));
}
/** Inspector tabs are one tab stop: Tab to the selected one, then arrows (Home/End) to the wanted one. */
async function inspectorTab(page: Page, name: 'Overview' | 'Configuration' | 'Operations' | 'Relationships') {
  const tabs = inspector(page).getByRole('tab');
  const selected = tabs.and(page.locator('[aria-selected="true"]'));
  await tabTo(page, selected);
  for (let i = 0; i < 4 && (await selected.textContent()) !== name; i++) await page.keyboard.press('ArrowRight');
  await expect(inspector(page).getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
}
/** Search with "/" and Enter: flies to the best match and selects it. */
async function search(page: Page, text: string) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  await expect(page.getByRole('combobox', { name: /search resources/i })).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('Keyboard-only: AWSCraft operating the world', () => {
  test('discover, search and fly, filter', async ({ page }) => {
    await open(page);
    await press(page, account(page).getByRole('button', { name: 'Discover account' }));
    await expect(account(page)).toContainText(/\d+ resources in 2 regions/);
    await search(page, 'image-resizer');
    await expect.poll(() => read(page, (p) => p.selection().length)).toBe(1);
    await expect(inspector(page).getByTestId('aws-insp-name')).toHaveText('storefront-image-resizer');
    // the inspector tabs are one tab stop; arrows move between them
    await tabTo(page, inspector(page).getByRole('tab', { name: 'Overview' }));
    await page.keyboard.press('ArrowRight');
    await expect(inspector(page).getByRole('tab', { name: 'Configuration' })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('End');
    await expect(inspector(page).getByRole('tab', { name: 'Relationships' })).toHaveAttribute('aria-selected', 'true');
    await press(page, inspector(page).getByRole('button', { name: /reads from S3 bucket storefront-uploads-prod/ }));
    await expect(inspector(page).getByTestId('aws-insp-name')).toHaveText('storefront-uploads-prod');
    // filter: open the bar, apply a preset, read the ghost chip, show all
    const bar = page.getByRole('region', { name: 'Filters' });
    await press(page, bar.getByRole('button', { name: /Filters/ }));
    await press(page, bar.getByRole('button', { name: 'Critical or degraded' }));
    await expect(bar).toContainText(/\d+ ghosted by filter/);
    await press(page, bar.getByRole('button', { name: 'Show all' }));
    await expect(bar).toContainText('No filter');
  });

  test('create an instance, set desired capacity', async ({ page }) => {
    await open(page);
    await buildFrom(page, 'ec2', 'EC2 Instance');
    await typeIn(page, page.getByLabel(/^Name/), 'kb-instance');
    await placeByCrosshair(page);
    await expect(page.getByRole('img', { name: body('kb-instance') })).toBeVisible();
    await stepUntilIdle(page, operations(page));
    await expect(operations(page).getByTestId('aws-ops-finished')).toContainText('Created kb-instance');

    // set desired capacity of the selected group, through the typed command shortcut
    await typeIn(page, page.getByLabel(/^Command shortcuts/), 'set desired capacity of storefront-asg to 3');
    await press(page, page.getByRole('button', { name: 'Run', exact: true }));
    await expect(page.getByRole('region', { name: /^Fleet of Auto Scaling group/ }).getByTestId('aws-objective')).toHaveText('2 healthy of 3 requested, 2 in service');
    for (let i = 0; i < 12 && (await read(page, (p) => p.aws().ready.length)) < 3; i++) await press(page, stepButton(page));
    expect(await read(page, (p) => p.aws())).toMatchObject({ observedDesired: 3, converged: true });
  });

  test('create and configure a Lambda function, preview and approve a delete', async ({ page }) => {
    await open(page);
    await press(page, account(page).getByRole('button', { name: 'Discover account' }));
    await expect(account(page)).toContainText(/\d+ resources in 2 regions/);
    await buildFrom(page, 'lambda', 'Lambda Function');
    await typeIn(page, page.getByLabel(/^Function name/), 'bad name!');
    await expect(page.getByText(/Use 1 to 64 letters, numbers, hyphens or underscores/).first()).toBeVisible();
    await typeIn(page, page.getByLabel(/^Function name/), 'kb-fn');
    await placeByCrosshair(page);
    await expect(page.getByRole('img', { name: body('kb-fn') })).toBeVisible({ timeout: 15_000 });
    await stepUntilIdle(page, operations(page));

    // select it with the search box, then configure from the inspector
    await search(page, 'kb-fn');
    await expect(inspector(page).getByTestId('aws-insp-name')).toHaveText('kb-fn');
    await inspectorTab(page, 'Configuration');
    await press(page, inspector(page).getByRole('button', { name: 'Edit settings' }));
    await typeIn(page, inspector(page).getByLabel('Memory (MB)'), '64');
    await expect(inspector(page).getByRole('alert')).toContainText('Memory is at least 128 MB');
    await typeIn(page, inspector(page).getByLabel('Memory (MB)'), '512');
    await press(page, inspector(page).getByRole('button', { name: 'Save changes' }));
    await expect(inspector(page).getByTestId('aws-edit-note')).toContainText('Saved');
    await expect(inspector(page).getByRole('button', { name: 'Edit settings' })).toBeFocused(); // focus returns where the form was
    await stepUntilIdle(page, operations(page));
    expect(await read(page, (p) => Object.values(p.state().entities).find((e) => e.label === 'kb-fn')?.props['config'])).toMatchObject({ MemorySize: 512 });

    // preview and approve a delete: propose from the Operations tab, read it in Change sets, tick the box, approve
    await inspectorTab(page, 'Operations');
    await press(page, inspector(page).getByRole('button', { name: /^Delete/ }));
    const preview = page.getByRole('region', { name: /Preview of change set: Delete/ });
    await expect(preview).toContainText('Cannot be undone');
    await tabTo(page, changeSets(page).getByLabel('I understand this cannot be undone'));
    await page.keyboard.press('Space');
    await press(page, changeSets(page).getByRole('button', { name: 'Approve', exact: true }));
    await expect(changeSets(page).getByRole('button', { name: /Delete Lambda function "kb-fn"/ })).toBeFocused(); // focus returns to the change set row
    await expect(changeSets(page).getByTestId('aws-cs-state').first()).not.toHaveText('Waiting for approval');
    for (let i = 0; i < 8 && (await page.getByRole('img', { name: body('kb-fn') }).count()) > 0; i++) await press(page, stepButton(page));
    await expect(page.getByRole('img', { name: body('kb-fn') })).toHaveCount(0);
    await expect(changeSets(page).getByTestId('aws-cs-state').first()).toHaveText('Applied');
  });

  // Gate 2 (stream GATE): the modes, a proposal that only waits, an agent's proposal and the Live dialog, by keyboard alone.
  test('modes: Planning only proposes, the cost agent waits for a person, Live cannot be entered', async ({ page }) => {
    await open(page);
    await press(page, account(page).getByRole('button', { name: 'Discover account' }));
    await expect(account(page)).toContainText(/\d+ resources in 2 regions/);
    const mode = page.getByRole('group', { name: 'Mode' });
    await press(page, mode.getByRole('button', { name: 'Planning' }));
    await expect(mode.getByRole('button', { name: 'Planning' })).toHaveAttribute('aria-pressed', 'true');
    await search(page, 'dev-scratch');
    await expect(inspector(page).getByTestId('aws-insp-name')).toHaveText('dev-scratch');
    await inspectorTab(page, 'Operations');
    const jobs = (await read(page, (p) => p.stats().jobsSubmitted)) as number;
    await press(page, inspector(page).getByRole('button', { name: /^Delete/ }));
    await expect(changeSets(page)).toContainText('proposed in planning mode');
    await expect(changeSets(page).getByRole('button', { name: 'Approve', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await expect(changeSets(page)).toContainText('Planning only proposes changes');
    expect(await read(page, (p) => p.stats().jobsSubmitted)).toBe(jobs);
    await press(page, changeSets(page).getByRole('button', { name: 'Reject', exact: true }));
    await expect(changeSets(page).getByText('Rejected').first()).toBeVisible();
    await press(page, mode.getByRole('button', { name: 'Sandbox' }));

    // the cost agent: its proposal waits, a person rejects it
    await press(page, page.getByRole('button', { name: /^Ask the cost agent for savings/ }));
    await expect(changeSets(page)).toContainText('Nothing happens until you approve it');
    await press(page, changeSets(page).getByRole('button', { name: 'Reject', exact: true }));
    await expect(changeSets(page).getByText('Rejected').first()).toBeVisible();

    // Live opens its dialog, which says why it cannot be entered; Escape closes it and focus returns to the button
    await press(page, mode.getByRole('button', { name: 'Live' }));
    const dialog = page.getByRole('dialog', { name: 'Connect to Live AWS' });
    await expect(dialog).toContainText('Live AWS: not verified');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(mode.getByRole('button', { name: 'Live' })).toBeFocused();
    await expect(mode.getByRole('button', { name: 'Sandbox' })).toHaveAttribute('aria-pressed', 'true');
  });
});
