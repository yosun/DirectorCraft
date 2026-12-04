import { expect, test, type Page } from '@playwright/test';
import { shotPath } from './screenshot-path';
import { bodyPoint, boxSelectOriginals, openAws, tilePoint } from './aws-helpers';

/** Fresh screenshots for the RTS visual acceptance review (.crew/screenshots/final-*.png). Assertions are on probes; the images are for a human. */
const out = (name: string) => shotPath(`final-${name}`);
const snap = (page: Page, name: string) => page.screenshot({ path: out(name) });
const center = async (page: Page, id: string) => {
  const b = (await page.getByTestId(id).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

test('screenshots: Film with the timeline closed and open', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('switch-film').click();
  await expect(page.getByTestId('label-perf-1')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dc: { stageReady(): boolean } }).__dc.stageReady()), { timeout: 20_000 }).toBe(true); // D5: stage rendered with the real camera
  await page.waitForTimeout(800);
  await snap(page, 'film-1-start-timeline-closed');
  const labels = await Promise.all(['perf-1', 'perf-2', 'perf-3'].map((id) => center(page, `label-${id}`)));
  const x0 = Math.min(...labels.map((l) => l.x)) - 50, x1 = Math.max(...labels.map((l) => l.x)) + 50;
  const y0 = Math.min(...labels.map((l) => l.y)) - 40, y1 = Math.max(...labels.map((l) => l.y)) + 90;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Control+1');
  const b = await center(page, 'mark-B');
  await page.mouse.click(b.x, b.y, { button: 'right' });
  await expect(page.locator('[data-testid="queue-row"][data-capability="move"]')).toHaveCount(1);
  await page.getByTestId('transport-play').click();
  await page.waitForTimeout(1800);
  await snap(page, 'film-2-playing-move-to-B');
  await page.getByTestId('transport-stop').click();
  await page.getByTestId('widget-toggle-timeline').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await page.getByTestId('playhead-input').fill('2');
  await page.getByTestId('track-label-perf-2').click();
  await page.getByTestId('place-at-playhead').click();
  const c = await center(page, 'mark-C');
  await page.mouse.click(c.x, c.y);
  await expect(page.locator('[data-testid="queue-row"][data-capability="place-at-playhead"]')).toHaveCount(1);
  await page.waitForTimeout(500);
  await snap(page, 'film-3-timeline-open-cue-at-2s');
});

test('screenshots: Crew with the report', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('switch-crew').click();
  await expect(page.getByTestId('crew-map')).toBeVisible();
  const box = (await page.getByTestId('viewport').boundingBox())!;
  const s = Math.min(box.width / 120, box.height / 80);
  const pt = (x: number, y: number) => ({ x: box.x + (box.width - 120 * s) / 2 + x * s, y: box.y + (box.height - 80 * s) / 2 + y * s });
  await snap(page, 'crew-1-map');
  const a = pt(12, 28), z = pt(40, 66);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(z.x, z.y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Control+1');
  await page.getByTestId('crew-supply').click();
  const o = pt(92, 52);
  await page.mouse.click(o.x, o.y, { button: 'right' });
  await expect(page.getByTestId('crew-queue-row')).toHaveCount(3);
  await page.getByTestId('crew-reassign-doc-W2').selectOption('D4');
  await page.getByTestId('crew-reassign-W2').click();
  await snap(page, 'crew-2-queue-awaiting-run');
  await page.getByTestId('crew-run-queue').click();
  await expect(page.locator('[data-testid=crew-queue-row][data-effective=true][data-state=confirmed]')).toHaveCount(3);
  await expect(page.getByTestId('crew-report-panel')).toContainText('MARBLE-SPARROW-7764');
  await snap(page, 'crew-3-report');
});

test('screenshots: AWS battlefield, HUD, deployment and S3 placement', async ({ page }) => {
  await openAws(page);
  await page.waitForTimeout(600);
  await snap(page, 'aws-1-battlefield-hud');
  await boxSelectOriginals(page);
  await page.keyboard.press('Control+1');
  await snap(page, 'aws-2-two-instances-selected');
  const asg = await bodyPoint(page, 'asg-barracks', 20);
  await page.mouse.click(asg.x, asg.y);
  await page.getByTestId('card-set-desired-capacity').click();
  await page.getByTestId('aws-clock-step').click();
  await page.getByTestId('aws-clock-step').click();
  await page.waitForTimeout(450);
  await snap(page, 'aws-3-deploying-two-of-three');
  await page.waitForTimeout(1800);
  await page.getByTestId('aws-clock-step').click();
  await page.getByTestId('aws-clock-step').click();
  await expect(page.getByTestId('aws-fleet')).toHaveAttribute('data-objective', '3 of 3 ready');
  await snap(page, 'aws-4-three-of-three');
  // S3 placement: palette, search, Bucket, name, hover subnet (invalid) then shore (valid)
  await page.getByTestId('palette-toggle').click();
  await page.getByTestId('palette-search').fill('S3');
  await snap(page, 'aws-5-palette-search-s3');
  await page.getByTestId('palette-item-s3-bucket').click();
  await page.getByTestId('param-name').fill('demo-bucket-01');
  await expect(page.getByTestId('palette-hint')).toBeVisible();
  const sub = await tilePoint(page, 8.5, 9.5, 10);
  await page.mouse.move(sub.x - 20, sub.y);
  await page.mouse.move(sub.x, sub.y, { steps: 4 });
  await expect(page.getByTestId('placement-preview')).toHaveAttribute('data-valid', 'false');
  await snap(page, 'aws-6-s3-preview-invalid-over-subnet');
  const shore = await tilePoint(page, 18.5, 6.5);
  await page.mouse.move(shore.x, shore.y, { steps: 6 });
  await expect(page.getByTestId('placement-preview')).toHaveAttribute('data-valid', 'true');
  await snap(page, 'aws-7-s3-preview-valid-on-shore');
  await page.mouse.click(shore.x, shore.y);
  await page.waitForTimeout(600);
  await snap(page, 'aws-8-s3-placed');
});
