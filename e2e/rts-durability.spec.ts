import { expect, test } from '@playwright/test';
import { openRts, pointerClick, rtsProbe, rtsStatus, setSpeedByClick, startSkirmish, type RtsLabel } from './user-helpers';

/**
 * A pause is durable at once (G-RTS-171, G-RTS-182): the Pause button is pressed with the pointer and the page is reloaded straight away,
 * with no wait for the browser's storage. The game must come back paused at the very tick of the pause, with the same engine hash.
 * Real pointer input only; `window.__dc` is read, never called to act.
 */
for (const label of ['RealmCraft', 'OutpostCraft'] as const satisfies readonly RtsLabel[]) {
  test.describe(`${label}: pause then reload at once`, () => {
    test('comes back paused at the tick of the pause, same hash, four times', async ({ page }) => {
      await openRts(page, label);
      await startSkirmish(page);
      await setSpeedByClick(page, '4×');
      await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 60_000 }).toBeGreaterThan(130);
      // Four rounds: the browser's storage write is queued behind the click, so one round can beat it by luck (before the fix 2 of 4 were lost).
      for (let round = 0; round < 4; round++) {
        await pointerClick(page, page.getByRole('button', { name: 'Pause', exact: true }));
        const before = await rtsProbe(page); // read at once: the next line reloads
        expect(before.paused).toBe(true);
        await page.reload();
        await expect(page.getByRole('timer')).toBeVisible({ timeout: 30_000 });
        await expect.poll(() => rtsStatus(page), { timeout: 30_000 }).toBe('running');
        const after = await rtsProbe(page);
        expect({ round, tick: after.tick, hash: after.hash, paused: after.paused }).toEqual({ round, tick: before.tick, hash: before.hash, paused: true });
        await pointerClick(page, page.getByRole('button', { name: 'Resume', exact: true }));
        await page.waitForTimeout(1200); // the game plays on a little before the next pause: a person does not pause twice in the same tick
      }
    });
  });
}

/**
 * A failed write stops the game before the page says so (G-RTS-172). A full disk is simulated as in task-rts-shared 12c: while a flag is up,
 * writes to the game journal fail with QuotaExceededError. The banner polls once a second; the game must already be stopped when it shows.
 */
for (const label of ['RealmCraft', 'OutpostCraft'] as const satisfies readonly RtsLabel[]) {
  test(`${label}: the game is already stopped when the storage banner shows`, async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __e2eFullDisk?: boolean };
      for (const m of ['put', 'add'] as const) {
        const orig = IDBObjectStore.prototype[m];
        IDBObjectStore.prototype[m] = function (this: IDBObjectStore, ...a: [unknown, IDBValidKey?]) {
          if (w.__e2eFullDisk && this.transaction.db.name !== 'dc:host:files') {
            this.transaction.abort();
            throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          }
          return (orig as (...x: unknown[]) => IDBRequest).apply(this, a);
        } as typeof orig;
      }
    });
    await openRts(page, label);
    await startSkirmish(page);
    await setSpeedByClick(page, '4×');
    await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 60_000 }).toBeGreaterThan(30);
    // the first write after the flag goes up is the next order or the next sync (every 20 ticks, a few frames at 4x)
    await page.evaluate(() => ((window as unknown as { __e2eFullDisk?: boolean }).__e2eFullDisk = true));
    const banner = page.getByRole('alert').filter({ hasText: 'Changes are not being saved' });
    await expect(banner).toBeVisible({ timeout: 30_000 });
    const atBanner = await rtsProbe(page); // the first read after the banner showed
    expect(atBanner.status).toBe('storage-failed');
    expect(atBanner.paused).toBe(true);
    await page.waitForTimeout(1500);
    expect((await rtsProbe(page)).tick).toBe(atBanner.tick);
  });
}
