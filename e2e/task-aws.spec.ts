import { expect, test, type Page } from '@playwright/test';

/**
 * AWSCraft user tasks (production-bar 4.3). Real pointer and keyboard input only. Controls are found by visible text,
 * role or label. `window.__dc` is read for assertions and never used to drive. Map bodies are clicked at the centre of
 * their accessible marker (role "img", e.g. "Amazon EC2: storefront-web-1"), so no test id is needed.
 */

type Dc = {
  aws(): { requested: number | null; observedDesired: number; inService: string[]; ready: string[]; objective: string; converged: boolean };
  stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number };
  placement(): { preview?: { valid: boolean; reason?: string } } | null;
  state(): { entities: Record<string, { archetype: string; label?: string; props: Record<string, unknown> }> };
};
const read = <T,>(page: Page, f: (dc: Dc) => T): Promise<T> => page.evaluate((src) => new Function('dc', `return (${src})(dc)`)((window as unknown as { __dc: Dc }).__dc) as T, f.toString());

async function openAws(page: Page, size = { width: 1440, height: 900 }) {
  await page.setViewportSize(size);
  await page.goto('/');
  await page.getByRole('button', { name: 'AWSCraft' }).click();
  await expect(page.getByRole('img', { name: body('storefront-web-1') })).toBeVisible({ timeout: 15_000 });
}

/** Accessible name of a map body marker: "<service>: <label>" (for example "Amazon EC2: storefront-web-1"). */
const body = (label: string) => new RegExp(`: ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);

/** Centre of a body marker on the page. */
async function centreOf(page: Page, name: string | RegExp) {
  const box = await page.getByRole('img', { name }).boundingBox();
  if (!box) throw new Error(`no marker for ${String(name)}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function clickBody(page: Page, name: string | RegExp) {
  const c = await centreOf(page, name);
  await page.mouse.click(c.x, c.y);
}

const stepButton = (page: Page) => page.getByRole('button', { name: 'Step', exact: true });
const step = async (page: Page, times = 1) => {
  for (let i = 0; i < times; i++) await stepButton(page).click();
};
/** Press Step until the Fleet panel reads `text` (at most 12 presses). */
async function stepUntil(page: Page, text: string) {
  const reads = () => page.getByText(text, { exact: true }).first().isVisible().catch(() => false);
  for (let i = 0; i < 12 && !(await reads()); i++) {
    if (!(await stepButton(page).isEnabled())) break;
    await stepButton(page).click();
  }
  await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
}

const selectAsg = (page: Page) => clickBody(page, body('storefront-asg'));
/** Destructive changes wait as a change set. They are read and approved in the Change sets panel: the acknowledgement box, then Approve. */
const approveChangeSet = async (page: Page) => {
  const panel = page.getByRole('region', { name: 'Change sets' });
  await panel.getByLabel('I understand this cannot be undone').check();
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
};
/** The inspector's tabs: Overview, Configuration, Operations, Relationships. */
const openTab = (page: Page, name: string) => page.getByRole('tab', { name }).click();

/** Page point of a map tile on the ground, from the renderer's camera (iso 64x32 tiles, the VPC is a 10 px plateau). */
async function tileAt(page: Page, tx: number, ty: number) {
  const root = page.locator('[data-renderer="aws-iso"]');
  const box = (await root.boundingBox())!;
  const [scale, ox, oy] = (await root.getAttribute('data-cam'))!.split(',').map(Number) as [number, number, number];
  const elev = tx >= 2 && tx < 14 && ty >= 1 && ty < 11 ? 10 : 0;
  return { x: box.x + ox + (tx - ty) * 32 * scale, y: box.y + oy + ((tx + ty) * 16 - elev) * scale };
}

/** The map's placement status line (what the pointer would do here). */
const placementSays = (page: Page, text: RegExp) => expect(page.getByRole('status').filter({ hasText: text })).toHaveCount(1);

async function createBucket(page: Page, name: string, tx: number, ty: number) {
  await page.getByRole('button', { name: 'Build' }).click();
  await page.getByLabel('Search archetypes').fill('s3');
  await page.getByRole('list').getByText('S3 Bucket', { exact: true }).click();
  await page.getByLabel('Bucket name').fill(name);
  const p = await tileAt(page, tx, ty);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.mouse.click(p.x, p.y);
  await expect(page.getByRole('img', { name: body(name) })).toBeVisible();
}

async function createRds(page: Page, name: string, tx: number, ty: number) {
  await page.getByRole('button', { name: 'Build' }).click();
  await page.getByLabel('Search archetypes').fill('rds');
  await page.getByRole('list').getByText('RDS Instance', { exact: true }).click();
  await page.getByLabel('Database name').fill(name);
  const p = await tileAt(page, tx, ty);
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.mouse.click(p.x, p.y);
  await expect(page.getByRole('img', { name: body(name) })).toBeVisible();
}

test.describe('AWSCraft user tasks', () => {
  test('set desired capacity to 4: the size is set in the card options, labels read the real N, and the label rule holds', async ({ page }) => {
    await openAws(page);
    await expect(page.getByText('Idle: no fleet change in progress')).toBeVisible();
    await selectAsg(page);
    await page.getByRole('button', { name: /^Options for Set desired capacity/ }).click();
    await page.getByLabel(/^Desired capacity/).fill('4');
    await page.getByRole('button', { name: /^Run Set desired capacity/ }).click();
    // requested 4 and still two in service: the label says what it counts instead of "N of 4 ready"
    await expect(page.getByText('2 healthy of 4 requested, 2 in service')).toBeVisible();
    await expect(page.getByText('Set desired capacity of storefront-asg to 4')).toBeVisible();
    await expect(page.getByText('2 of 4 ready')).toHaveCount(0);
    await step(page, 2); // desired 4, then one instance in service
    await expect(page.getByText('2 healthy of 4 requested, 3 in service')).toBeVisible();
    await stepUntil(page, '4 of 4 ready');
    expect(await read(page, (dc) => dc.aws())).toMatchObject({ observedDesired: 4, requested: null, converged: true });
    await expect(page.getByText(/Simulator steps \(\d+\)/)).toBeVisible(); // collapsed step list under the job
  });

  test('the demo still reads "2 of 3 ready" then "3 of 3 ready", and group 1 recalls the original two instances', async ({ page }) => {
    await openAws(page);
    await expect(page.getByText(/of \d+ ready/)).toHaveCount(0);
    // box-select the two original instances, save group 1, clear, recall with 1
    const a = await centreOf(page, body('storefront-web-1'));
    const b = await centreOf(page, body('storefront-web-2'));
    await page.mouse.move(Math.min(a.x, b.x) - 40, Math.min(a.y, b.y) - 15);
    await page.mouse.down();
    await page.mouse.move(Math.max(a.x, b.x) + 40, Math.max(a.y, b.y) + 15, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press('Control+1');
    await selectAsg(page);
    await page.getByRole('button', { name: /^Set desired capacity to 3/ }).click();
    await expect(page.getByText('2 healthy of 3 requested, 2 in service')).toBeVisible();
    await stepUntil(page, '2 of 3 ready');
    await stepUntil(page, '3 of 3 ready');
    await page.keyboard.press('1');
    // the recall lands after the press: poll on the selection it reads (F-15)
    await expect.poll(() => read(page, (dc) => (window as unknown as { __dc: { selection(): string[] } }).__dc.selection())).toEqual(['ec2-1', 'ec2-2']);
  });

  test('lowering the desired capacity says it terminates instances, runs from observations only, and cannot be undone', async ({ page }) => {
    await openAws(page);
    await selectAsg(page);
    await page.getByRole('button', { name: /^Set desired capacity to 3/ }).click();
    await stepUntil(page, '3 of 3 ready');
    await page.getByRole('button', { name: /^Options for Set desired capacity/ }).click();
    await page.getByLabel(/^Desired capacity/).fill('1');
    await expect(page.getByText(/^Cannot be undone\. A group size change runs to completion; lowering the desired capacity terminates instances/)).toBeVisible(); // the capability's own irreversible sentence
    await page.getByRole('button', { name: /^Run Set desired capacity/ }).click();
    await expect(page.getByText('Set desired capacity of storefront-asg to 1')).toBeVisible();
    await expect(page.getByText('Scaling in to 1: 3 healthy, 3 in service')).toBeVisible();
    await stepUntil(page, '1 of 1 ready');
    expect(await read(page, (dc) => dc.aws())).toMatchObject({ observedDesired: 1, converged: true });
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    // the group's own minimum size is 1: 0 is refused with the limits in the sentence
    await page.getByRole('button', { name: /^Options for Set desired capacity/ }).click();
    await page.getByLabel(/^Desired capacity/).fill('0');
    await page.getByRole('button', { name: /^Run Set desired capacity/ }).click();
    await expect(page.getByText(/minimum size is 1 and its maximum size is 4/).first()).toBeVisible();
  });

  test('terminate one instance is a change set you approve; the last instance cannot be terminated; there is no move command', async ({ page }) => {
    await openAws(page);
    await clickBody(page, body('storefront-web-1'));
    await page.getByRole('button', { name: /^Terminate instance/ }).click();
    await expect(page.getByText(/Terminate storefront-web-1\?.*cannot be undone/)).toBeVisible();
    await page.getByRole('button', { name: /^Run Terminate instance/ }).click();
    await expect(page.getByText('Terminate instance storefront-web-1', { exact: true })).toBeVisible(); // queue row names the instance
    // destructive: nothing has happened yet, the change set waits for approval, and the panel shows what it would do first
    const preview = page.getByRole('region', { name: /Preview of change set: Terminate instance/ });
    await expect(preview).toContainText('Cannot be undone');
    await expect(preview).toContainText('Runs in: Local simulator');
    await expect(page.getByRole('img', { name: body('storefront-web-1') })).toBeVisible();
    expect(await read(page, (dc) => dc.aws())).toMatchObject({ observedDesired: 2, requested: null });
    await approveChangeSet(page);
    await stepUntil(page, '1 of 1 ready');
    await expect(page.getByRole('img', { name: body('storefront-web-1') })).toHaveCount(0);
    await clickBody(page, body('storefront-web-2'));
    await expect(page.getByText(/the group cannot go below its minimum size: this is the last instance it may keep/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^Terminate instance/ })).toBeDisabled(); // the last instance: the card is off, with the reason on it (RA1 L-6)
    await expect(page.getByRole('button', { name: /^Move\b/i })).toHaveCount(0);
  });

  test('create an S3 bucket and an RDS database from the palette, with human validation and placement rules', async ({ page }) => {
    await openAws(page);
    await page.getByRole('button', { name: 'Build' }).click();
    await page.getByLabel('Search archetypes').fill('s3');
    await page.getByRole('list').getByText('S3 Bucket', { exact: true }).click();
    await page.getByLabel('Bucket name').fill('Bad_Name');
    await expect(page.getByText('use only lowercase letters, digits, hyphens and dots').first()).toBeVisible();
    await page.getByLabel('Bucket name').fill('my-first-bucket');
    const shore = await tileAt(page, 18, 5);
    const subnet = await tileAt(page, 9, 3.5);
    await page.mouse.move(subnet.x, subnet.y, { steps: 4 });
    await placementSays(page, /cannot be placed inside subnet/);
    await page.mouse.move(shore.x, shore.y, { steps: 4 });
    await placementSays(page, /^Valid:/);
    await page.mouse.click(shore.x, shore.y);
    await expect(page.getByRole('img', { name: body('my-first-bucket') })).toBeVisible();
    await expect(page.getByText('Create S3 bucket my-first-bucket')).toBeVisible();
    await expect(page.getByLabel('Search archetypes')).toHaveCount(0); // closed after the placement

    await page.getByRole('button', { name: 'Build' }).click();
    await page.getByLabel('Search archetypes').fill('rds');
    await page.getByRole('list').getByText('RDS Instance', { exact: true }).click();
    await page.getByLabel('Database name').fill('1bad');
    await expect(page.getByText('database names start with a letter').first()).toBeVisible();
    await page.getByLabel('Database name').fill('orders-db');
    const publicSubnet = await tileAt(page, 3, 3);
    const shoreAgain = await tileAt(page, 19, 8);
    const privateB = await tileAt(page, 11, 9.5);
    await page.mouse.move(publicSubnet.x, publicSubnet.y, { steps: 4 });
    await placementSays(page, /belongs in a private subnet/);
    await page.mouse.move(shoreAgain.x, shoreAgain.y, { steps: 4 });
    await placementSays(page, /private subnet of the VPC, not outside it/);
    await page.mouse.move(privateB.x, privateB.y, { steps: 4 });
    await placementSays(page, /^Valid:/);
    await page.mouse.click(privateB.x, privateB.y);
    await expect(page.getByRole('img', { name: body('orders-db') })).toBeVisible();
    await expect(page.getByText('Create database orders-db')).toBeVisible();
  });

  test('edit a bucket and a database from the inspector (names never change), then delete with a confirmation', async ({ page }) => {
    await openAws(page);
    await createBucket(page, 'edit-me', 18, 5);
    await clickBody(page, body('edit-me'));
    await openTab(page, 'Configuration');
    await page.getByLabel('Versioning').selectOption('Enabled');
    await page.getByLabel('Default encryption').selectOption('SSE-KMS');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Edit bucket edit-me: versioning Enabled, encryption SSE-KMS')).toBeVisible();
    await expect(page.getByLabel('Versioning')).toHaveValue('Enabled');
    expect(await read(page, (dc) => Object.values(dc.state().entities).find((e) => e.label === 'edit-me')?.props['versioning'])).toBe('Enabled');
    await expect(page.getByRole('textbox', { name: /^name$/i })).toHaveCount(0); // no way to rename
    await page.getByRole('button', { name: 'Delete bucket…' }).click();
    await expect(page.getByText(/Delete bucket "edit-me"\?.*cannot be undone.*name becomes free/)).toBeVisible();
    await page.getByRole('button', { name: 'Keep it' }).click();
    await expect(page.getByRole('img', { name: body('edit-me') })).toBeVisible();
    await page.getByRole('button', { name: 'Delete bucket…' }).click();
    await page.getByRole('button', { name: 'Delete for good' }).click();
    await expect(page.getByRole('img', { name: body('edit-me') })).toHaveCount(0);
    await createBucket(page, 'edit-me', 19, 8); // the name is free again
    await expect(page.getByRole('img', { name: body('edit-me') })).toBeVisible();

    await createRds(page, 'orders-db', 11, 9.5);
    await clickBody(page, body('orders-db'));
    await openTab(page, 'Configuration');
    await page.getByLabel('Multi-AZ standby').check();
    await page.getByLabel(/Backup retention/).fill('14');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Edit database orders-db: Multi-AZ on, backups 14 days')).toBeVisible();
    // the starter base cannot be edited or deleted
    await clickBody(page, body('storefront-db'));
    await openTab(page, 'Configuration');
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await expect(page.getByText(/starter base and cannot be changed here/).first()).toBeVisible();
  });

  test('pan, zoom, minimap jump and reset view', async ({ page }) => {
    await openAws(page, { width: 1280, height: 720 });
    const group = page.getByRole('group', { name: 'Map view' });
    const zoom = async () => Number(await group.getAttribute('data-zoom'));
    expect(await zoom()).toBe(1);
    await expect(page.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
    const home = await centreOf(page, body('storefront-web-1'));
    await page.mouse.move(home.x, home.y);
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -200);
    await expect.poll(zoom).toBeGreaterThan(2);
    const zoomed = await centreOf(page, body('storefront-web-1')); // zoom is about the pointer: the instance stays near it
    expect(Math.hypot(zoomed.x - home.x, zoomed.y - home.y)).toBeLessThan(120);
    await page.mouse.move(home.x, home.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(home.x - 160, home.y - 90, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    const panned = await centreOf(page, body('storefront-web-1'));
    expect(panned.x).toBeLessThan(zoomed.x - 100);
    await page.getByRole('button', { name: 'Pan right' }).click();
    await expect.poll(async () => (await centreOf(page, body('storefront-web-1'))).x).toBeLessThan(panned.x - 20);
    const mm = (await page.getByLabel('minimap').boundingBox())!;
    const before = await centreOf(page, body('storefront-web-1'));
    await page.mouse.click(mm.x + mm.width * 0.8, mm.y + mm.height * 0.62); // minimap click jumps toward the east shore
    await expect.poll(async () => Math.abs((await centreOf(page, body('storefront-web-1'))).x - before.x)).toBeGreaterThan(40);
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Reset view' }).click();
    await expect.poll(zoom).toBe(1);
    const back = await centreOf(page, body('storefront-web-1'));
    expect(Math.hypot(back.x - home.x, back.y - home.y)).toBeLessThan(2);
    // selecting still works with a moved camera
    await page.mouse.move(home.x, home.y);
    await page.mouse.wheel(0, -300);
    const z = await centreOf(page, body('storefront-web-1'));
    await page.mouse.click(z.x, z.y);
    await expect(page.getByRole('button', { name: /^Terminate instance/ })).not.toHaveAttribute('aria-disabled', 'true');
  });

  test('reload and continue: fleet, bucket and queue return; replay submits nothing', async ({ page }) => {
    await openAws(page);
    await createBucket(page, 'keep-me', 18, 5);
    await selectAsg(page);
    await page.getByRole('button', { name: /^Set desired capacity to 3/ }).click();
    await step(page, 2);
    await expect(page.getByText('2 of 3 ready')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('img', { name: body('keep-me') })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('2 of 3 ready')).toBeVisible();
    expect(await read(page, (dc) => dc.stats())).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    await stepUntil(page, '3 of 3 ready'); // continue where we left off
    await expect(page.getByText('Set desired capacity of storefront-asg to 3')).toBeVisible();
    await page.reload();
    await expect(page.getByText('3 of 3 ready')).toBeVisible({ timeout: 15_000 });
    expect(await read(page, (dc) => dc.stats())).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  });

  for (const size of [{ width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
    test(`the map has no horizontal overflow and its name plates are legible at ${size.width}x${size.height}`, async ({ page }) => {
      await openAws(page, size);
      await page.screenshot({ path: `../.tmp/s5-labels-${size.width}x${size.height}.png` });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await expect(page.getByRole('group', { name: 'Map view' })).toBeVisible();
    });
  }
});
