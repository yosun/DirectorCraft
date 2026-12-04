import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PLAIN_DOMAINS } from './host-domains';

/** Accessibility: axe, zero serious or critical violations, each domain, both themes (production-bar X9, quality check 12). */
const runAxe = (page: Page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();

// Every non-RTS domain the host lists, read from apps/host/src/domains.ts. A domain with no entry here only has to show its surface.
const READY: Record<string, (p: Page) => Promise<void>> = {
  film: async (p) => expect.poll(() => p.evaluate(() => (window as unknown as { __dc: { stageReady(): boolean } }).__dc.stageReady()), { timeout: 30_000 }).toBe(true),
  crew: async (p) => expect(p.getByTestId('crew-map').or(p.locator('[data-testid^="crew-"]').first())).toBeVisible(),
  aws: async (p) => expect(p.getByTestId('aws-battlefield')).toBeVisible(),
};
const DOMAINS = PLAIN_DOMAINS.map((d) => ({ id: d.id, ready: READY[d.id] ?? (async (p: Page) => expect(p.getByRole('region', { name: `${d.label} control surface` })).toBeVisible()) }));
const THEMES = [
  { id: 'skeleton-crew', label: 'Skeleton Crew' },
  { id: 'neutral', label: 'Neutral' },
] as const;

for (const d of DOMAINS) {
  for (const t of THEMES) {
    test(`axe: ${d.id} / ${t.id}: zero serious or critical`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto('/');
      await page.getByTestId(`switch-${d.id}`).click();
      await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }).click();
      await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', t.id);
      await d.ready(page);
      // open the entity list so its option semantics are covered too
      await page.getByRole('button', { name: /^Entities \(/ }).click();
      const res = await runAxe(page);
      const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(bad.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => `${String(n.target)} ${n.html.slice(0, 120)}`) })), 'serious or critical axe violations').toEqual([]);
    });
  }
}

// Overlays: help panel, build palette with a form, and the command form, on the fixture domain.
for (const t of THEMES) {
  test(`axe: overlays (help, palette, command form, reset dialog) / ${t.id}: zero serious or critical`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/?fixture=1');
    await page.getByRole('navigation', { name: 'Domain switcher' }).getByRole('button', { name: 'Fixture' }).click();
    await page.getByRole('group', { name: 'Theme' }).getByRole('button', { name: t.label }).click();
    await expect(page.getByText('Regional services shore')).toBeVisible();
    await page.getByText('u1', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Help' }).click();
    await page.getByRole('button', { name: 'Build' }).click();
    await page.getByRole('dialog', { name: 'Build palette' }).getByText('Bucket', { exact: true }).click();
    await page.getByLabel('Commands').getByRole('button', { name: /^Scale/ }).click();
    await page.getByRole('form', { name: 'Scale options' }).getByRole('button', { name: 'Run Scale' }).click(); // shows the plain-words error
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    const res = await runAxe(page);
    const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(bad.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => `${String(n.target)} ${n.html.slice(0, 120)}`) }))).toEqual([]);
  });
}
