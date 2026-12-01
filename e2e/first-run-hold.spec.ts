import { expect, test } from '@playwright/test';
import { helpDialog, openRts, pointerClick, rtsProbe, startSkirmish, type RtsLabel } from './user-helpers';

/**
 * F-10 (final review): on a first visit the help and the setup dialog open together, and the game clock ran while a first-time player read
 * the help (tick 18 with the help on screen). The clock is now held while the help is open. Real pointer input; the probe only reads.
 */
test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });
const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];

for (const label of RULESETS) {
  test(`${label}: the game clock stands still while the first-run help is open, survives a reload at the same tick, and runs after "Got it"`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(helpDialog(page)).toBeVisible({ timeout: 30_000 });
    const setup = page.getByRole('dialog', { name: 'New skirmish' });
    await expect(setup).toBeVisible();
    await setup.getByRole('button', { name: 'Start skirmish' }).click();
    await expect(setup).toHaveCount(0);
    await expect(page.getByRole('timer')).toBeVisible();
    await expect(helpDialog(page)).toBeVisible();
    // the help is still open: three seconds of real time later the game is where it started
    await page.waitForTimeout(3000);
    const held = await rtsProbe(page);
    expect(held.status).toBe('running');
    expect(held.paused, 'the status says paused while the help is open').toBe(true);
    expect(held.tick, 'no game time passed while the help was open').toBeLessThanOrEqual(1);
    // a reload with the help still unseen: the same tick, no drift
    await page.reload();
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(helpDialog(page)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    expect((await rtsProbe(page)).tick, 'the reload came back at the same tick').toBeLessThanOrEqual(held.tick + 1);
    // dismissing the help (its visible button) lets the clock run
    await pointerClick(page, helpDialog(page).getByRole('button', { name: 'Got it', exact: true }));
    await expect(helpDialog(page)).toHaveCount(0);
    await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 20_000 }).toBeGreaterThan(held.tick + 5);
  });
}
