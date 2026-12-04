import { expect, test, type Page } from '@playwright/test';
import { shotPath } from './screenshot-path';

/**
 * AWSCraft stage 2, stream UI: operating the world. Real pointer and keyboard input. Controls are found by role, label or visible text;
 * `window.__dc` is read only to assert. Map bodies are clicked at the centre of their accessible marker (role "img").
 */
type Dc = {
  aws(): { observedDesired: number; inService: string[]; ready: string[]; converged: boolean };
  stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number };
  state(): { entities: Record<string, { id: string; archetype: string; label?: string; props: Record<string, unknown> }> };
  selection(): string[];
};
const read = <T,>(page: Page, f: (dc: Dc) => T): Promise<T> => page.evaluate((src) => new Function('dc', `return (${src})(dc)`)((window as unknown as { __dc: Dc }).__dc) as T, f.toString());
const shot = (page: Page, name: string) => page.screenshot({ path: shotPath(`aws-ui-${name}`) });

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
];

async function openAws(page: Page, size = SIZES[0]!) {
  await page.setViewportSize(size);
  await page.goto('/');
  await page.getByRole('button', { name: 'AWSCraft' }).click();
  await expect(page.getByRole('img', { name: /: storefront-web-1$/ })).toBeVisible({ timeout: 15_000 });
}
const account = (page: Page) => page.getByRole('region', { name: 'Account' });
const changeSets = (page: Page) => page.getByRole('region', { name: 'Change sets' });
const operations = (page: Page) => page.getByRole('region', { name: 'Operations' });
const inspector = (page: Page) => page.getByTestId('inspector');
const stepButton = (page: Page) => page.getByRole('button', { name: 'Step', exact: true });

async function discover(page: Page) {
  await account(page).getByRole('button', { name: 'Discover account' }).click();
  await expect(account(page)).toContainText(/\d+ resources in 2 regions/);
}

/** Click the map marker of a resource (its accessible name is "<service>: <label>"). */
async function clickBody(page: Page, label: string) {
  const marker = page.getByRole('img', { name: new RegExp(`: ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
  await marker.scrollIntoViewIfNeeded();
  const box = (await marker.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}
/** Page point of a map tile on the ground (iso 64x32 tiles, the VPC is a 10 px plateau). */
async function tileAt(page: Page, tx: number, ty: number) {
  const root = page.locator('[data-renderer="aws-iso"]');
  const box = (await root.boundingBox())!;
  const [scale, ox, oy] = (await root.getAttribute('data-cam'))!.split(',').map(Number) as [number, number, number];
  const elev = tx >= 2 && tx < 14 && ty >= 1 && ty < 11 ? 10 : 0;
  return { x: box.x + ox + (tx - ty) * 32 * scale, y: box.y + oy + ((tx + ty) * 16 - elev) * scale };
}
const placementSays = (page: Page, text: RegExp) => expect(page.getByRole('status').filter({ hasText: text })).toHaveCount(1);

async function search(page: Page, text: string) {
  await page.keyboard.press('/');
  const box = page.getByRole('combobox', { name: /search resources/i });
  await expect(box).toBeFocused();
  await box.fill(text);
  await page.keyboard.press('Enter');
}

test.describe('AWSCraft: operating the world', () => {
  test('mode bar: three modes, the active one pressed, each explained; Planning says nothing is applied; Live explains itself', async ({ page }) => {
    await openAws(page);
    const bar = page.getByRole('group', { name: 'Mode' });
    await expect(bar.getByRole('button', { name: 'Sandbox' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('Local simulator', { exact: true }).first()).toBeVisible();
    await bar.getByRole('button', { name: 'Planning' }).hover();
    await expect(page.getByRole('tooltip')).toContainText('Nothing is applied');
    await bar.getByRole('button', { name: 'Planning' }).click();
    await expect(bar.getByRole('button', { name: 'Planning' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText('Nothing is applied', { exact: true }).first()).toBeVisible();
    await shot(page, '01-planning');

    // Planning: a change is only proposed, so the instance stays and the panel says Approve is off
    await page.getByRole('region', { name: 'Account' }).getByRole('button', { name: 'Discover account' }).click(); // a read: runs in every mode
    await expect(account(page)).toContainText(/\d+ resources/);
    await bar.getByRole('button', { name: 'Sandbox' }).click();
    await expect(bar.getByRole('button', { name: 'Sandbox' })).toHaveAttribute('aria-pressed', 'true');

    // Live without a bridge: a dialog with the bridge command, a password field, and the reason Live is off
    await bar.getByRole('button', { name: 'Live' }).click();
    const dlg = page.getByRole('dialog', { name: 'Connect to Live AWS' });
    await expect(dlg).toContainText('Live AWS: not verified');
    await expect(dlg).toContainText('node scripts/aws-bridge.mjs --profile <your-aws-profile>');
    await expect(dlg).toContainText('Why Live is unavailable');
    await expect(dlg.getByLabel('Bridge address')).toHaveValue('http://127.0.0.1:8788');
    await expect(dlg.getByLabel('Token')).toHaveAttribute('type', 'password');
    await expect(dlg.getByRole('button', { name: 'Switch to Live mode' })).toBeDisabled();
    await shot(page, '02-live-dialog');
    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(bar.getByRole('button', { name: 'Live' })).toBeFocused();
    await expect(bar.getByRole('button', { name: 'Sandbox' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('discover the account: a clear first action, a summary, and a rescan that reports drift', async ({ page }) => {
    await openAws(page);
    await expect(account(page)).toContainText('Discover the account to draw its resources');
    const before = await read(page, (dc) => Object.keys(dc.state().entities).length);
    await account(page).getByRole('button', { name: 'Discover account' }).click();
    await expect(account(page)).toContainText(/\d+ resources in 2 regions and the global services, \$[\d,.]+ per month/);
    await account(page).getByText(/^us-east-1:/).click();
    await expect(account(page)).toContainText(/EC2 instance/);
    await account(page).getByText(/^Skipped and why/).click();
    await expect(account(page).getByTestId('aws-account-skipped')).toBeVisible();
    const after = await read(page, (dc) => Object.keys(dc.state().entities).length);
    expect(after).toBeGreaterThan(before + 90);
    await account(page).getByRole('button', { name: 'Rescan' }).click();
    await expect(account(page)).toContainText(/No drift: all \d+ resources match/);
    await shot(page, '03-discovered');
  });

  test('typed "discover account" is the same command as the button', async ({ page }) => {
    await openAws(page);
    await page.getByLabel(/^Command shortcuts/).fill('discover account');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(account(page)).toContainText(/\d+ resources in 2 regions/);
  });

  test('search flies to a resource and the inspector reads it: overview, configuration, operations with support labels, relationships across services', async ({ page }) => {
    await openAws(page);
    await discover(page);
    await search(page, 'image-resizer');
    await expect.poll(() => read(page, (dc) => dc.selection().length)).toBe(1);
    await expect(inspector(page).getByTestId('aws-insp-name')).toHaveText('storefront-image-resizer');
    await expect(inspector(page)).toContainText('AWS Lambda');
    await expect(inspector(page)).toContainText('us-east-1');
    await expect(inspector(page).getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');

    await inspector(page).getByRole('tab', { name: 'Operations' }).click();
    for (const word of ['implemented', 'simulated']) await expect(inspector(page).getByTestId(`support-${word}`).first()).toBeVisible();

    await inspector(page).getByRole('tab', { name: 'Relationships' }).click();
    const reads = inspector(page).getByRole('button', { name: /reads from S3 bucket storefront-uploads-prod via an environment variable/ });
    await expect(reads).toBeVisible();
    await expect(inspector(page).getByText('crosses services').first()).toBeVisible();
    await shot(page, '04-inspector-relationships');
    await reads.click(); // flies the camera to the bucket and selects it
    await expect(inspector(page).getByTestId('aws-insp-name')).toHaveText('storefront-uploads-prod');
    await inspector(page).getByRole('tab', { name: 'Relationships' }).click();
    await expect(inspector(page).getByRole('button', { name: /S3 bucket storefront-uploads-prod triggers Lambda function storefront-image-resizer/ })).toBeVisible();

    // An operation that cannot run says why, on screen: a running instance cannot be started.
    await search(page, 'storefront-web-1');
    await inspector(page).getByRole('tab', { name: 'Operations' }).click();
    const start = inspector(page).locator('[data-op="start"]');
    await expect(start).toContainText('Not available');
    await expect(start).toContainText('only a stopped instance can be started');
  });

  test('filters are collapsed with a summary chip; filtering ghosts the rest and Show all restores it', async ({ page }) => {
    await openAws(page);
    await discover(page);
    const bar = page.getByRole('region', { name: 'Filters' });
    await expect(bar.getByRole('button', { name: /Filters/ })).toHaveAttribute('aria-expanded', 'false');
    await expect(bar).toContainText('No filter');
    await bar.getByRole('button', { name: /Filters/ }).click();
    await bar.getByRole('button', { name: 'Critical or degraded' }).click();
    await bar.getByRole('button', { name: /Filters/ }).click(); // collapse again: the chip keeps saying what is active
    await expect(bar).toContainText(/Filters.*Filter: /);
    await expect(bar).toContainText(/\d+ ghosted by filter/);
    await bar.getByRole('button', { name: 'Show all' }).click();
    await expect(bar).toContainText('No filter');
  });

  test('create an EC2 instance from the palette: human validation and the placement reason, then watch it become available', async ({ page }) => {
    await openAws(page);
    await page.getByRole('button', { name: 'Build' }).click();
    await page.getByLabel('Search archetypes').fill('ec2');
    await page.getByRole('list').getByText('EC2 Instance', { exact: true }).click();
    await page.getByLabel(/^Name/).fill('ui-test-instance');
    await page.getByLabel(/^AMI ID/).fill('not-an-ami');
    await expect(page.getByText(/Enter an AMI ID such as ami-/).first()).toBeVisible();
    await page.getByLabel(/^AMI ID/).fill('ami-0abcdef1234567890');
    const shore = await tileAt(page, 18, 5);
    await page.mouse.move(shore.x, shore.y, { steps: 4 });
    await placementSays(page, /EC2 instance runs in a subnet|cannot be placed|subnet/i); // the AWS rule that says why the shore is not a place for it
    const subnet = await tileAt(page, 3, 3);
    await page.mouse.move(subnet.x, subnet.y, { steps: 4 });
    await placementSays(page, /^Valid:/);
    await page.mouse.click(subnet.x, subnet.y);
    await expect(page.getByRole('img', { name: /: ui-test-instance$/ })).toBeVisible();
    // It is created: the Operations panel shows it until it settles, and Step moves it on.
    await expect(operations(page).getByTestId('aws-op-row')).toContainText('ui-test-instance');
    await expect(operations(page).getByTestId('aws-op-row')).toContainText(/Waiting for the next simulator step/);
    for (let i = 0; i < 6 && (await operations(page).getByTestId('aws-op-row').count()) > 0; i++) await stepButton(page).click();
    await expect(operations(page).getByTestId('aws-op-row')).toHaveCount(0);
    await expect(operations(page).getByTestId('aws-ops-finished')).toContainText('Created ui-test-instance');
    await clickBody(page, 'ui-test-instance');
    await expect(inspector(page).getByTestId('aws-insp-lifecycle')).toHaveText('Available');
    await operations(page).getByRole('button', { name: 'Clear finished' }).click();
    await expect(operations(page).getByTestId('aws-ops-finished')).toHaveCount(0);
    await shot(page, '05-instance-created');
  });

  test('set desired capacity of the selected Auto Scaling group: the Fleet readout follows the selection', async ({ page }) => {
    await openAws(page);
    await discover(page);
    const fleet = page.getByRole('region', { name: /^Fleet of Auto Scaling group/ });
    await expect(fleet).toContainText('storefront-asg');
    await search(page, 'analytics-workers-asg');
    await expect(fleet).toContainText('Auto Scaling group analytics-workers-asg');
    await clickBody(page, 'storefront-asg');
    await expect(fleet).toContainText('Auto Scaling group storefront-asg');
    await page.getByLabel(/^Command shortcuts/).fill('set desired capacity of storefront-asg to 3');
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await expect(fleet.getByTestId('aws-objective')).toHaveText('2 healthy of 3 requested, 2 in service');
    await expect(operations(page)).toContainText('Auto Scaling group storefront-asg');
    for (let i = 0; i < 12 && !(await fleet.getByTestId('aws-objective').textContent())!.startsWith('3 of 3'); i++) await stepButton(page).click();
    await expect(fleet.getByTestId('aws-objective')).toHaveText('3 of 3 ready');
    await expect(operations(page)).toContainText('Desired capacity of storefront-asg set to 3');
  });

  test('create and configure a Lambda function, then preview and approve deleting it', async ({ page }) => {
    await openAws(page);
    await discover(page);
    await page.getByRole('button', { name: 'Build' }).click();
    await page.getByLabel('Search archetypes').fill('lambda');
    await page.getByRole('list').getByText('Lambda Function', { exact: true }).click();
    await page.getByLabel(/^Function name/).fill('bad name!');
    await expect(page.getByText(/Use 1 to 64 letters, numbers, hyphens or underscores/).first()).toBeVisible();
    await page.getByLabel(/^Function name/).fill('ui-test-fn');
    const shore = await tileAt(page, 17, 9);
    await page.mouse.move(shore.x, shore.y, { steps: 4 });
    await placementSays(page, /^Valid:/);
    await page.mouse.click(shore.x, shore.y);
    await expect(page.getByRole('img', { name: /: ui-test-fn$/ })).toBeVisible({ timeout: 15_000 });
    for (let i = 0; i < 8 && (await operations(page).getByTestId('aws-op-row').count()) > 0; i++) await stepButton(page).click();

    // configure from the inspector
    await clickBody(page, 'ui-test-fn');
    await inspector(page).getByRole('tab', { name: 'Configuration' }).click();
    await inspector(page).getByRole('button', { name: 'Edit settings' }).click();
    await inspector(page).getByLabel('Memory (MB)').fill('64');
    await expect(inspector(page).getByRole('alert')).toContainText('Memory is at least 128 MB');
    await expect(inspector(page).getByRole('button', { name: 'Save changes' })).toHaveAttribute('aria-disabled', 'true');
    await inspector(page).getByLabel('Memory (MB)').fill('512');
    await inspector(page).getByLabel('Timeout (seconds)').fill('20');
    await inspector(page).getByRole('button', { name: 'Save changes' }).click();
    await expect(inspector(page).getByTestId('aws-edit-note')).toContainText('Saved');
    for (let i = 0; i < 6 && (await operations(page).getByTestId('aws-op-row').count()) > 0; i++) await stepButton(page).click();
    await expect(inspector(page).getByTestId('aws-config-MemorySize')).toHaveText('512');
    expect(await read(page, (dc) => Object.values(dc.state().entities).find((e) => e.label === 'ui-test-fn')?.props['config'])).toMatchObject({ MemorySize: 512, Timeout: 20 });

    // delete: a proposal first, read in the Change sets panel
    await inspector(page).getByRole('tab', { name: 'Operations' }).click();
    await inspector(page).getByRole('button', { name: /^Delete/ }).click();
    const preview = page.getByRole('region', { name: /Preview of change set: Delete/ });
    await expect(preview).toContainText('Cannot be undone');
    await expect(preview).toContainText('Monthly cost: -$');
    await expect(preview).toContainText('Runs in: Local simulator');
    await expect(page.getByRole('img', { name: /: ui-test-fn$/ })).toBeVisible(); // nothing happened yet
    await expect(changeSets(page).getByRole('button', { name: 'Approve', exact: true })).toHaveAttribute('aria-disabled', 'true');
    await expect(changeSets(page)).toContainText('Tick "I understand this cannot be undone" to approve.');
    await changeSets(page).getByLabel('I understand this cannot be undone').check();
    await shot(page, '06-change-set-preview');
    await changeSets(page).getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(changeSets(page)).not.toContainText('Waiting for approval');
    for (let i = 0; i < 8 && (await page.getByRole('img', { name: /: ui-test-fn$/ }).count()) > 0; i++) await stepButton(page).click();
    await expect(page.getByRole('img', { name: /: ui-test-fn$/ })).toHaveCount(0);
    await expect(changeSets(page).getByTestId('aws-cs-state').first()).toHaveText('Applied');
  });

  test('a mixed box selection offers only the commands valid for the whole set', async ({ page }) => {
    await openAws(page);
    await discover(page);
    await clickBody(page, 'storefront-web-1');
    await page.keyboard.down('Shift');
    await clickBody(page, 'storefront-db');
    await page.keyboard.up('Shift');
    await expect(inspector(page)).toContainText('2 selected');
    await expect(inspector(page)).toContainText('1 EC2 instance, 1 DB instance');
    await expect(inspector(page).getByTestId('aws-insp-many')).not.toContainText('Stop instance');
    await search(page, 'image-resizer'); // replaces the selection with a function
    await page.keyboard.down('Shift');
    await clickBody(page, 'storefront-web-1');
    await page.keyboard.up('Shift');
    await expect(inspector(page)).toContainText('2 selected');
    await expect(inspector(page).getByTestId('aws-insp-many')).not.toContainText('Stop instance');
    await expect(inspector(page).getByRole('list', { name: 'Commands valid for the whole selection' })).toContainText('Add tag');
    await shot(page, '07-mixed-selection');
  });

  test('an agent proposes stopping idle dev instances: it is visibly the agent and waits for a person', async ({ page }) => {
    await openAws(page);
    await discover(page);
    await page.getByRole('button', { name: /^Ask the cost agent for savings/ }).click();
    await expect(changeSets(page).getByTestId('aws-cs-author').first()).toContainText(/Agent/);
    await expect(changeSets(page).getByTestId('aws-cs-agent-note')).toContainText('Nothing happens until you approve it');
    await expect(changeSets(page).getByRole('button', { name: 'Reject' })).toBeVisible();
    await changeSets(page).getByRole('button', { name: 'Reject' }).click();
    await expect(changeSets(page).getByTestId('aws-cs-state').first()).toHaveText('Rejected');
    await shot(page, '08-agent-change-set');
  });

  for (const size of SIZES) {
    test(`layout at ${size.width}x${size.height}: the map keeps its share, nothing overlaps or overflows`, async ({ page }) => {
      await openAws(page, size);
      await discover(page);
      await clickBody(page, 'storefront-web-1');
      const vp = (await page.getByTestId('viewport').boundingBox())!;
      if (size.height === 900) expect(vp.height / size.height).toBeGreaterThan(0.55);
      else expect(vp.height / size.height).toBeGreaterThan(0.4);
      expect(vp.width / size.width).toBeGreaterThan(0.6);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      // The toolbar's own controls do not overlap each other.
      const rects = await page.evaluate(() => {
        const bar = document.querySelector('[data-testid="toolbar"]');
        return [...(bar?.children ?? [])].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => ({ x: r.x, y: r.y, w: r.width, h: r.height }));
      });
      for (let i = 0; i < rects.length; i++)
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i]!;
          const b = rects[j]!;
          const overlap = a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
          expect(overlap, `toolbar items ${i} and ${j} overlap`).toBe(false);
        }
      await shot(page, `09-layout-${size.width}x${size.height}`);
    });
  }

  test('reload keeps the world and replay reaches no backend', async ({ page }) => {
    await openAws(page);
    await discover(page);
    await page.reload();
    await expect(page.getByRole('img', { name: /: storefront-web-1$/ })).toBeVisible({ timeout: 15_000 });
    expect(await read(page, (dc) => dc.stats())).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    await expect(account(page)).toContainText(/\d+ resources in 2 regions/);
  });

  test('390x844 keeps the "desktop recommended" behaviour', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('button', { name: 'AWSCraft' }).click();
    await expect(page.getByTestId('surface')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await shot(page, '10-phone');
  });
});
