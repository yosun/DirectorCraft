import { expect, test } from '@playwright/test';
import { dc, openAws, shot, tilePoint } from './aws-helpers';

// AWSCraft creation fixture: palette search, configure, placement preview, place on the shore, select, inspect, replay.
const NAME = 'demo-assets-001';
const buckets = (page: import('@playwright/test').Page) => dc(page, (p) => Object.values(p.state().entities).filter((e) => e.archetype === 's3-bucket').map((e) => e.id));

test('AWS S3: search, configure, invalid name, subnet is invalid, place on shore, inspect, replay without duplicate', async ({ page }) => {
  await openAws(page);
  await page.waitForTimeout(400);
  const baseHash = await dc(page, (p) => p.hash());
  const baseStats = await dc(page, (p) => p.stats());
  expect(await buckets(page)).toEqual([]);

  // Build palette: search "S3" and pick Bucket.
  await page.getByTestId('palette-toggle').click();
  await expect(page.getByTestId('palette')).toBeVisible();
  await page.getByTestId('palette-search').fill('zzzz');
  await expect(page.getByTestId('palette-empty')).toBeVisible();
  await page.getByTestId('palette-search').fill('S3');
  await expect(page.getByTestId('palette-item-s3-bucket')).toBeVisible();
  await page.getByTestId('palette-item-s3-bucket').click();
  await expect(page.getByTestId('palette-config')).toBeVisible();

  // Invalid name: rejected before placement, no side effects.
  await page.getByTestId('param-name').fill('Bad_Name!');
  await expect(page.getByTestId('param-error')).toBeVisible();
  await expect(page.getByTestId('palette-hint')).toHaveCount(0);
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-placing', '');
  const shore = await tilePoint(page, 18.5, 6.5);
  await page.mouse.click(shore.x, shore.y);
  expect(await buckets(page)).toEqual([]);
  expect(await dc(page, (p) => p.hash())).toBe(baseHash);
  expect(await dc(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: baseStats.jobsSubmitted, adapterCalls: baseStats.adapterCalls });

  // Valid name enters placement.
  await page.getByTestId('param-name').fill(NAME);
  await expect(page.getByTestId('palette-hint')).toBeVisible();
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-placing', 's3-bucket');

  // Hovering a subnet shows an invalid preview with a reason; clicking it creates nothing.
  const subnet = await tilePoint(page, 8.5, 9.5, 10);
  await page.mouse.move(subnet.x - 20, subnet.y);
  await page.mouse.move(subnet.x, subnet.y, { steps: 4 });
  await expect(page.getByTestId('placement-preview')).toHaveAttribute('data-valid', 'false');
  await expect(page.getByTestId('placement-preview')).toContainText(/regional service|subnet/i);
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-placement-valid', 'false');
  await page.waitForTimeout(150);
  await shot(page, 'aws-s3-01-invalid-over-subnet');
  await page.mouse.click(subnet.x, subnet.y);
  expect(await buckets(page)).toEqual([]);
  expect(await dc(page, (p) => p.hash())).toBe(baseHash);

  // The shore is valid.
  await page.mouse.move(shore.x - 30, shore.y - 10);
  await page.mouse.move(shore.x, shore.y, { steps: 4 });
  await expect(page.getByTestId('placement-preview')).toHaveAttribute('data-valid', 'true');
  await expect(page.getByTestId('aws-battlefield')).toHaveAttribute('data-placement-valid', 'true');
  await page.waitForTimeout(150);
  await shot(page, 'aws-s3-02-valid-on-shore');
  await page.mouse.click(shore.x, shore.y);
  await expect.poll(() => buckets(page).then((b) => b.length)).toBe(1);
  const [bucketId] = await buckets(page);
  const ent = await dc(page, (p) => Object.values(p.state().entities).find((e) => e.archetype === 's3-bucket')!);
  expect(ent.props).toMatchObject({ name: NAME, service: 'Amazon S3' });
  expect(Math.floor(ent.props.x as number)).toBeGreaterThanOrEqual(15);

  // Visual position is distinct from logical relationships: bucket is in the region, never in a subnet.
  const edges = await dc(page, (p) => Object.values(p.state().edges));
  expect(edges.filter((e) => e.from === bucketId).map((e) => e.type)).toEqual(['in']);
  expect(edges.some((e) => e.from === bucketId && e.type === 'placed-in')).toBe(false);

  // The bucket stands on the map as an in-world body; select and inspect it.
  const body = page.getByTestId(`aws-body-${bucketId}`);
  await expect(body).toHaveAttribute('data-kind', 's3');
  await expect(page.getByTestId('palette')).toHaveCount(0); // the palette closes itself after a successful place (S1, F1-34)
  const bp = await tilePoint(page, ent.props.x as number, ent.props.y as number);
  await page.waitForTimeout(2200); // deployment animation settles
  await page.mouse.click(bp.x, bp.y - 20);
  await expect.poll(() => dc(page, (p) => p.selection())).toEqual([bucketId]);
  await expect(page.getByTestId('inspector')).toContainText(NAME);
  await expect(page.getByTestId('inspector')).toContainText('Amazon S3');
  await shot(page, 'aws-s3-03-selected-inspected');

  // Duplicate names are rejected at preview.
  await page.getByTestId('palette-toggle').click();
  await page.getByTestId('palette-search').fill('bucket');
  await page.getByTestId('palette-item-s3-bucket').click();
  await page.getByTestId('param-name').fill(NAME);
  const second = await tilePoint(page, 19.5, 9.5);
  await page.mouse.move(second.x - 20, second.y);
  await page.mouse.move(second.x, second.y, { steps: 3 });
  await expect(page.getByTestId('placement-preview')).toHaveAttribute('data-valid', 'false');
  await expect(page.getByTestId('placement-preview')).toContainText(/already taken/i);
  await page.mouse.click(second.x, second.y);
  expect(await buckets(page)).toEqual([bucketId]);
  await page.getByTestId('palette-cancel').click();

  // Reload replays the journal: still exactly one bucket, zero new jobs or commands.
  await page.reload();
  await page.getByTestId('switch-aws').click();
  await expect(page.getByTestId(`aws-body-${bucketId}`)).toHaveCount(1);
  expect(await buckets(page)).toEqual([bucketId]);
  expect(await dc(page, (p) => p.stats())).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0, commandsAccepted: 0 });
});
