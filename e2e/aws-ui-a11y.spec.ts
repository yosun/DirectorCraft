import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** AWSCraft accessibility (stream UI): axe with zero serious or critical violations, in both themes, on the new panels in use. */
const runAxe = (page: Page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
const THEMES = [
  { id: 'skeleton-crew', label: 'Skeleton Crew' },
  { id: 'neutral', label: 'Neutral' },
] as const;

async function bad(page: Page, where: string) {
  const res = await runAxe(page);
  const hits = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  return hits.map((v) => ({ where, id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => `${String(n.target)} ${n.html.slice(0, 140)}`) }));
}

for (const t of THEMES) {
  test(`axe: AWSCraft panels in use / ${t.id}: zero serious or critical`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: 'AWSCraft' }).click();
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }).click();
    await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', t.id);
    await expect(page.getByRole('img', { name: /: storefront-web-1$/ })).toBeVisible({ timeout: 15_000 });
    const found: unknown[] = [];

    found.push(...(await bad(page, 'starter world')));
    await page.getByRole('region', { name: 'Account' }).getByRole('button', { name: 'Discover account' }).click();
    await expect(page.getByRole('region', { name: 'Account' })).toContainText(/\d+ resources in 2 regions/);
    found.push(...(await bad(page, 'discovered')));

    // filter bar open
    await page.getByRole('region', { name: 'Filters' }).getByRole('button', { name: /Filters/ }).click();
    found.push(...(await bad(page, 'filters open')));
    await page.getByRole('region', { name: 'Filters' }).getByRole('button', { name: /Filters/ }).click();

    // inspector tabs
    await page.keyboard.press('/');
    await page.getByRole('combobox', { name: /search resources/i }).fill('image-resizer');
    await page.keyboard.press('Enter');
    for (const tab of ['Overview', 'Configuration', 'Operations', 'Relationships']) {
      await page.getByTestId('inspector').getByRole('tab', { name: tab }).click();
      if (tab === 'Configuration') {
        await page.getByTestId('inspector').getByRole('button', { name: 'Edit settings' }).click();
        found.push(...(await bad(page, 'inspector edit form')));
      } else found.push(...(await bad(page, `inspector ${tab}`)));
    }

    // a change set with its preview, and an agent's
    await page.getByTestId('inspector').getByRole('tab', { name: 'Operations' }).click();
    await page.getByTestId('inspector').getByRole('button', { name: /^Delete/ }).click();
    await expect(page.getByRole('region', { name: /Preview of change set/ })).toBeVisible();
    found.push(...(await bad(page, 'change set preview')));
    await page.getByRole('region', { name: 'Change sets' }).getByRole('button', { name: 'Reject' }).click();
    await page.getByRole('button', { name: /^Ask the cost agent for savings/ }).click();
    found.push(...(await bad(page, 'agent change set')));

    // the connection dialog
    await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Live' }).click();
    await expect(page.getByRole('dialog', { name: 'Connect to Live AWS' })).toBeVisible();
    found.push(...(await bad(page, 'live dialog')));

    expect(found, 'serious or critical axe violations').toEqual([]);
  });
}

// Gate 2 states (stream GATE): the screens a person sees on the way through the acceptance gate, in both themes.
for (const t of THEMES) {
  test(`axe: AWSCraft gate 2 states / ${t.id}: zero serious or critical`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: 'AWSCraft' }).click();
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }).click();
    await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', t.id);
    await expect(page.getByRole('img', { name: /: storefront-web-1$/ })).toBeVisible({ timeout: 15_000 });
    const found: unknown[] = [];
    const filters = page.getByRole('region', { name: 'Filters' });
    const changeSets = page.getByRole('region', { name: 'Change sets' });
    const inspector = page.getByRole('region', { name: 'Selected resource' });
    const search = async (text: string) => {
      await page.getByRole('combobox', { name: /search resources/i }).click();
      await page.getByRole('combobox', { name: /search resources/i }).fill(text);
      await page.keyboard.press('Enter');
    };

    await page.getByRole('region', { name: 'Account' }).getByRole('button', { name: 'Discover account' }).click();
    await expect(page.getByRole('region', { name: 'Account' })).toContainText(/\d+ resources in 2 regions/);

    // a filter that ghosts most of the map
    await filters.getByRole('button', { name: /Filters/ }).click();
    await filters.getByLabel('Query').fill('env:prod health:critical');
    await expect(filters).toContainText(/\d+ ghosted by filter/);
    found.push(...(await bad(page, 'filter active, ghosts')));
    await filters.getByRole('button', { name: 'Show all' }).click();

    // the Build palette with a form that shows its validation text
    await page.getByRole('button', { name: 'Build' }).click();
    await page.getByLabel('Search archetypes').fill('lambda');
    await page.getByRole('list').getByText('Lambda Function', { exact: true }).click();
    await page.getByLabel(/^Function name/).fill('bad name!');
    await expect(page.getByText(/Use 1 to 64 letters, numbers, hyphens or underscores/).first()).toBeVisible();
    found.push(...(await bad(page, 'palette form with a validation message')));
    await page.keyboard.press('Escape');

    // a failed change set (a bucket that holds objects) and a Planning proposal
    await search('storefront-uploads-prod');
    await inspector.getByRole('tab', { name: 'Operations' }).click();
    await inspector.getByRole('button', { name: /^Delete/ }).click();
    await changeSets.getByLabel('I understand this cannot be undone').check();
    await changeSets.getByRole('button', { name: 'Approve', exact: true }).click();
    for (let i = 0; i < 4 && (await page.getByRole('button', { name: 'Step', exact: true }).isEnabled()); i++) await page.getByRole('button', { name: 'Step', exact: true }).click();
    await expect(changeSets).toContainText('BucketNotEmpty');
    found.push(...(await bad(page, 'failed change set')));
    await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Planning' }).click();
    await search('dev-scratch');
    await inspector.getByRole('tab', { name: 'Operations' }).click();
    await inspector.getByRole('button', { name: /^Delete/ }).click();
    await expect(changeSets).toContainText('proposed in planning mode');
    found.push(...(await bad(page, 'planning mode with a proposal')));

    expect(found, 'serious or critical axe violations').toEqual([]);
  });
}
