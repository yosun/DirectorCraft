import { expect, test } from '@playwright/test';
import { bodyPoint, boxSelectOriginals, dc, openAws, shot } from './aws-helpers';

// AWSCraft column. Local simulator only. State is proven through window.__dc and data-* hooks, never canvas pixels.
const ORIGINALS = ['ec2-1', 'ec2-2'];

test('AWS demo: box-select, group 1, Set desired capacity to 3, 2 of 3 ready, 3 of 3 ready, recall, replay', async ({ page }) => {
  const external: string[] = [];
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await openAws(page);
  const origin = new URL(page.url()).origin;
  page.on('request', (r) => {
    if (r.url().startsWith('http') && new URL(r.url()).origin !== origin) external.push(r.url());
  });
  await page.waitForTimeout(500);

  // The fixture runs in memory with the timeline unmounted.
  await expect(page.locator('[data-testid="widget-timeline"]')).toHaveCount(0);
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveAttribute('data-kind', 'ec2');
  await shot(page, 'aws-01-battlefield');

  // RTS visual acceptance hooks: the battlefield dominates, HUD is persistent.
  const vp = (await page.getByTestId('viewport').boundingBox())!;
  expect(vp.width / 1440).toBeGreaterThan(0.7);
  expect(vp.height / 900).toBeGreaterThan(0.55);
  for (const id of ['hud', 'minimap', 'portrait', 'inspector', 'command-card']) await expect(page.getByTestId(id)).toBeVisible();

  // Idle before any capacity change: no readiness text anywhere, in the HUD readout or in the world.
  await expect(page.getByTestId('aws-objective')).not.toContainText('ready');
  await expect(page.getByTestId('aws-fleet')).toHaveAttribute('data-objective', '');
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-objective', '');

  // Select and group: box-select the two original EC2 instances, Ctrl+1.
  await boxSelectOriginals(page);
  await expect.poll(() => dc(page, (p) => p.selection().slice().sort())).toEqual(ORIGINALS);
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Control+1');
  await expect.poll(() => dc(page, (p) => p.groups()['1'])).toEqual(ORIGINALS);
  await shot(page, 'aws-02-group-selected');

  // Clear, then recall group 1 with the `1` key.
  const empty = await bodyPoint(page, 'rds-storehouse', -150);
  await page.mouse.click(empty.x + 330, empty.y + 20);
  await expect.poll(() => dc(page, (p) => p.selection())).toEqual([]);
  await page.keyboard.press('1');
  await expect.poll(() => dc(page, (p) => p.selection().slice().sort())).toEqual(ORIGINALS);

  // Select the Auto Scaling group and invoke Set desired capacity to 3 through its registered card.
  const asg = await bodyPoint(page, 'asg-barracks', 20);
  await page.mouse.click(asg.x, asg.y);
  await expect.poll(() => dc(page, (p) => p.selection())).toEqual(['asg-barracks']);
  await expect(page.getByTestId('inspector')).toHaveAttribute('data-entity-id', 'asg-barracks');
  const card = page.getByTestId('card-set-desired-capacity');
  await expect(card).toBeVisible();
  const before = await dc(page, (p) => p.stats());
  await card.click();

  // Requested size 3 is shown separately from observed desired 2.
  const fleet = page.getByTestId('aws-fleet');
  await expect(fleet).toHaveAttribute('data-requested', '3');
  await expect(fleet).toHaveAttribute('data-desired', '2');
  // Spec text: "2 of 3 ready" only once three are in service. Until then the label says what it counts.
  await expect(page.getByTestId('aws-objective')).toHaveText('2 healthy of 3 requested, 2 in service');
  await expect(fleet).toHaveAttribute('data-in-service', '2');
  await expect(fleet).toHaveAttribute('data-job-state', /requested|running/);
  await expect(page.getByTestId('result-source')).toHaveText('Local simulator');
  await shot(page, 'aws-03-set-desired-capacity-requested');
  const afterCmd = await dc(page, (p) => p.stats());
  expect(afterCmd.jobsSubmitted - before.jobsSubmitted).toBe(1);

  // Advance the simulator one observation at a time. Each step is a single, independent observation.
  const step = page.getByTestId('aws-clock-step');
  await step.click();
  await expect(fleet).toHaveAttribute('data-desired', '3');
  await expect(fleet).toHaveAttribute('data-in-service', '2');
  await step.click();
  await expect(fleet).toHaveAttribute('data-in-service', '3');
  await expect(fleet).toHaveAttribute('data-objective', '2 of 3 ready');
  await expect(page.getByTestId('aws-objective')).toHaveText('2 of 3 ready');
  // derived from independent observations: 3 in service, only 2 of them healthy, desired 3
  const mid = await dc(page, (p) => p.aws());
  expect(mid).toMatchObject({ observedDesired: 3, objective: '2 of 3 ready', converged: false });
  expect(mid.inService).toHaveLength(3);
  expect(mid.healthy).toHaveLength(2);
  expect(mid.ready).toHaveLength(2);
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-objective', '2 of 3 ready');

  // The new EC2 instance rolled out: a third distinct body in the world, launched by the Auto Scaling group.
  const instances = page.locator('[data-testid^="aws-body-"][data-kind="ec2"]');
  await expect(instances).toHaveCount(3);
  const ids = await instances.evaluateAll((els) => els.map((e) => e.getAttribute('data-entity-id')));
  expect(new Set(ids).size).toBe(3);
  const fresh = ids.find((i) => !ORIGINALS.includes(i!))!;
  await expect(page.getByTestId(`aws-body-${fresh}`)).toHaveAttribute('data-health', 'unknown');
  await page.waitForTimeout(350); // mid-deployment frame
  await shot(page, 'aws-04-deploying-two-of-three');
  await page.waitForTimeout(1800);
  await step.click(); // target warming up
  await expect(fleet).toHaveAttribute('data-objective', '2 of 3 ready');
  await expect(page.getByTestId(`aws-body-${fresh}`)).toHaveAttribute('data-health', 'warming');
  await step.click(); // third target healthy
  await expect(fleet).toHaveAttribute('data-objective', '3 of 3 ready');
  await expect(fleet).toHaveAttribute('data-job-state', '');
  await expect(page.getByTestId(`aws-body-${fresh}`)).toHaveAttribute('data-health', 'healthy');
  await expect(step).toBeDisabled();
  await shot(page, 'aws-05-three-of-three');
  const probe = await dc(page, (p) => p.aws());
  expect(probe).toMatchObject({ requested: null, observedDesired: 3, converged: true, objective: '3 of 3 ready' });
  expect(probe.inService).toHaveLength(3);
  expect(probe.ready).toHaveLength(3);

  // Group 1 still recalls exactly the two original ids (the new instance is not auto-added).
  await page.mouse.click(empty.x + 330, empty.y + 20);
  await expect.poll(() => dc(page, (p) => p.selection())).toEqual([]);
  await page.keyboard.press('1');
  await expect.poll(() => dc(page, (p) => p.selection().slice().sort())).toEqual(ORIGINALS);
  expect(await dc(page, (p) => p.groups()['1'])).toEqual(ORIGINALS);

  // Journal replay (reload): zero capacity writes, zero jobs, zero adapter calls; same fleet.
  await page.reload();
  await page.getByTestId('switch-aws').click();
  await expect(page.getByTestId('aws-fleet')).toHaveAttribute('data-objective', '3 of 3 ready');
  expect(await dc(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0, commandsAccepted: 0 });
  await expect(page.locator('[data-testid^="aws-body-"][data-kind="ec2"]')).toHaveCount(3);
  await expect.poll(() => dc(page, (p) => p.groups()['1'])).toEqual(ORIGINALS);

  expect(external).toEqual([]);
});

test('AWS: hover does not select, the typed shortcut equals the card', async ({ page }) => {
  await openAws(page);
  const asg = await bodyPoint(page, 'asg-barracks', 20);
  await page.mouse.click(asg.x, asg.y);
  await expect(page.getByTestId('aws-body-asg-barracks')).toHaveAttribute('data-selected', 'true');
  // Hover feedback on an instance does not select it.
  const hovered = await bodyPoint(page, 'ec2-1', 20);
  await page.mouse.move(hovered.x, hovered.y);
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveAttribute('data-selected', 'false');
  // Typed shortcut equals the card.
  await page.getByTestId('shortcuts-input').fill('set desired capacity of storefront-asg to 3');
  await page.getByTestId('shortcuts-run').click();
  await expect(page.getByTestId('aws-fleet')).toHaveAttribute('data-requested', '3');
});

test('AWS: theme switch keeps selection and active work; renderer follows the CSS tokens', async ({ page }) => {
  await openAws(page);
  await page.waitForTimeout(300);
  await boxSelectOriginals(page);
  await expect.poll(() => dc(page, (p) => p.selection().slice().sort())).toEqual(ORIGINALS);
  await page.keyboard.press('Control+1');
  const ground = () => page.getByTestId('aws-battlefield').evaluate((el) => getComputedStyle(el).getPropertyValue('--dc-world-ground').trim());
  const g1 = await ground();
  await page.getByTestId('theme-neutral').click();
  await expect(page.getByTestId('host')).toHaveAttribute('data-theme-id', 'neutral');
  expect(await ground()).not.toBe(g1);
  expect(await dc(page, (p) => p.selection().slice().sort())).toEqual(ORIGINALS);
  expect(await dc(page, (p) => p.groups()['1'])).toEqual(ORIGINALS);
  await expect(page.getByTestId('aws-body-ec2-1')).toHaveAttribute('data-selected', 'true');
  await page.waitForTimeout(250);
  await shot(page, 'aws-06-neutral-theme');
  await page.getByTestId('theme-skeleton-crew').click();
  expect(await ground()).toBe(g1);
});
