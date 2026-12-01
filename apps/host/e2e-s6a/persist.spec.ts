import { expect, test } from '@playwright/test';

// Real clicks only; window.__dc is read, never used to drive.
test('reload keeps the active domain and theme, and the lazy domain mounts', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(new URL(page.url() === 'about:blank' ? 'http://localhost' : page.url()).origin) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) external.push(r.url());
  });
  await page.addInitScript(() => localStorage.setItem('dc:help-seen', '1'));
  await page.goto('/');
  await expect(page.getByTestId('host')).toHaveAttribute('data-domain', 'film');
  await page.waitForFunction(() => (window as any).__dc?.domain?.() === 'film');

  await page.getByRole('button', { name: 'AWSCraft' }).click();
  await page.getByRole('button', { name: 'Neutral' }).click();
  await page.waitForFunction(() => (window as any).__dc?.domain?.() === 'aws');
  await expect(page.getByTestId('host')).toHaveAttribute('data-theme-id', 'neutral');

  await page.reload();
  await expect(page.getByTestId('host')).toHaveAttribute('data-domain', 'aws');
  await expect(page.getByTestId('host')).toHaveAttribute('data-theme-id', 'neutral');
  await page.waitForFunction(() => (window as any).__dc?.domain?.() === 'aws');
  expect(await page.evaluate(() => (window as any).__dc.theme())).toBe('neutral');

  // a corrupt value is ignored: back to the defaults, no blank screen
  await page.evaluate(() => localStorage.setItem('dc:host:v1', '{"v":1,"domain":"mars","theme":"x"'));
  await page.reload();
  await expect(page.getByTestId('host')).toHaveAttribute('data-domain', 'film');
  await expect(page.getByTestId('host')).toHaveAttribute('data-theme-id', 'skeleton-crew');
  await page.waitForFunction(() => (window as any).__dc?.domain?.() === 'film');
  expect(external).toEqual([]);
});

test('a failed domain chunk shows a plain error and Retry recovers', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('dc:help-seen', '1');
    localStorage.setItem('dc:host:v1', JSON.stringify({ v: 1, domain: 'crew', theme: 'skeleton-crew' }));
  });
  let blocked = true;
  // Dev serves source modules, prod serves hashed assets: block whichever module holds the crew domain on the first try.
  await page.route(/domain-crew|assets\/src-[\w-]+\.js/, async (route) => {
    if (blocked) await route.abort();
    else await route.continue();
  });
  await page.goto('/');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('could not be loaded');
  blocked = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.waitForFunction(() => (window as any).__dc?.domain?.() === 'crew', undefined, { timeout: 20_000 });
});
