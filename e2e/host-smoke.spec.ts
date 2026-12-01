import { expect, test } from '@playwright/test';

test('host mounts, switcher lists three domains, no cross-origin requests', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const external: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith('http') && new URL(r.url()).origin !== origin) external.push(r.url());
  });
  await page.goto('/');
  await expect(page.getByTestId('host')).toBeVisible();
  for (const id of ['film', 'crew', 'aws']) await expect(page.getByTestId(`switch-${id}`)).toBeVisible();
  await page.getByTestId('switch-aws').click();
  await expect(page.getByTestId('host')).toHaveAttribute('data-domain', 'aws');
  expect(external).toEqual([]);
});
