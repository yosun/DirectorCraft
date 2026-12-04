import { expect, test, type Page } from '@playwright/test';

/**
 * FilmCraft camera controls: Alt-drag orbit, the view sphere, and the director camera object. Real pointer input;
 * window.__dc is read for assertions only.
 */
type Cam = { azimuth: number; polar: number; radius: number; targetX: number; targetZ: number; director: { visible: boolean; rig?: { x: number; z: number } } };
const cam = (page: Page) => page.evaluate(() => (window as unknown as { __dc: { filmCamera(): Cam } }).__dc.filmCamera());

test('camera: Alt-drag turns the view without selecting, the sphere snaps and drags, the director camera can be moved', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'FilmCraft' }).click();
  const map = page.getByRole('group', { name: /^FilmCraft map/ });
  await expect(map).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dc?: { stageReady?: () => boolean } }).__dc?.stageReady?.() ?? false), { timeout: 40_000 }).toBe(true);
  const box = (await map.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  const c0 = await cam(page);
  await page.keyboard.down('Alt');
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 120, cy + 30, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  expect((await cam(page)).azimuth).not.toBe(c0.azimuth);
  expect(await page.evaluate(() => (window as unknown as { __dc: { selection(): string[] } }).__dc.selection())).toEqual([]);

  await page.getByRole('button', { name: 'View from the top' }).click();
  expect((await cam(page)).polar).toBeCloseTo(0.15, 2);
  await page.getByRole('button', { name: 'View from the front' }).click();
  const front = await cam(page);
  expect(Math.abs(front.azimuth % (2 * Math.PI))).toBeLessThan(1e-6);

  const g = (await page.getByTestId('view-gizmo').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2 - 18, g.y + g.height / 2 - 22);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2 + 7, g.y + g.height / 2 - 22, { steps: 5 });
  await page.mouse.up();
  expect((await cam(page)).azimuth).not.toBe(front.azimuth);

  await page.getByRole('button', { name: 'Reset view' }).click();
  await page.waitForTimeout(600); // handles are re-projected on the next rendered frame
  const foot = (await page.getByTestId('director-base').boundingBox())!;
  const before = await page.evaluate(() => (window as unknown as { __dc: { filmCamera(): Cam } }).__dc.filmCamera().director);
  await page.mouse.move(foot.x + foot.width / 2, foot.y + foot.height / 2);
  await page.mouse.down();
  await page.mouse.move(foot.x + foot.width / 2 + 160, foot.y + foot.height / 2 - 80, { steps: 8 });
  await page.mouse.up();
  const after = await page.evaluate(() => (window as unknown as { __dc: { filmCamera(): Cam } }).__dc.filmCamera().director);
  expect(after.rig).toBeDefined();
  expect(after.rig).not.toEqual(before.rig);
});

test('director camera: tap for full screen, save the image, close with the X and with Escape', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'FilmCraft' }).click();
  await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeVisible({ timeout: 30_000 });
  const save = page.getByRole('button', { name: 'Save director camera image' });
  await expect(save).toBeEnabled({ timeout: 40_000 });

  await page.getByRole('button', { name: 'Show director camera full screen' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Director camera, full screen' });
  await expect(dialog).toBeVisible();
  const pic = (await dialog.locator('.film-monitor-picture').boundingBox())!;
  expect(pic.width / pic.height).toBeCloseTo(16 / 9, 1);
  expect(pic.width).toBeGreaterThan(700);

  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Save director camera image' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^director-camera-\d+\.\d+s\.png$/);
  const path = await file.path();
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync(path);
  expect(bytes.subarray(1, 4).toString()).toBe('PNG');
  expect(bytes.readUInt32BE(16)).toBe(1920);
  expect(bytes.readUInt32BE(20)).toBe(1080); // 1080p

  await dialog.getByRole('button', { name: 'Close full screen' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Show director camera full screen' }).first().click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('director camera: Export movie renders the whole shot to a 1080p MP4, and the shot length can be typed in the toolbar', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'FilmCraft' }).click();
  await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Save director camera image' })).toBeEnabled({ timeout: 40_000 });

  // The length field in the toolbar: a shot can be longer than 4 s (1 to 60), and a move with no duration then fills it.
  const length = page.getByRole('spinbutton', { name: 'Shot length in seconds' });
  await length.fill('2');
  await length.press('Enter');
  await expect(page.getByTestId('transport-time')).toContainText('/ 2.0s');

  await page.getByRole('button', { name: 'Show director camera full screen' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Director camera, full screen' });
  const exportBtn = dialog.getByRole('button', { name: 'Export movie (MP4, 1080p)' });
  await expect(exportBtn).toBeEnabled({ timeout: 15_000 });
  const download = page.waitForEvent('download', { timeout: 200_000 });
  await exportBtn.click();
  await expect(dialog.getByRole('button', { name: 'Cancel the movie export' })).toBeVisible();
  const file = await download;
  expect(file.suggestedFilename()).toBe('director-shot-2s.mp4');
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync((await file.path())!);
  const text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  expect(text(4)).toBe('ftyp');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // top-level order: ftyp, moov, mdat (fast start)
  const order: string[] = [];
  for (let at = 0; at + 8 <= bytes.length; at += v.getUint32(at)) order.push(text(at + 4));
  expect(order).toEqual(['ftyp', 'moov', 'mdat']);
  const stsz = bytes.indexOf(Buffer.from('stsz')) + 4;
  expect(v.getUint32(stsz + 8)).toBe(2 * 30 + 1); // 61 frames: 0 s through 2 s at 30 fps
  const tkhd = bytes.indexOf(Buffer.from('tkhd')) + 4;
  expect(v.getUint32(tkhd + 4 + 72) >>> 16).toBe(1920);
  expect(v.getUint32(tkhd + 4 + 76) >>> 16).toBe(1080);
  await expect(dialog.getByTestId('director-movie-note')).toHaveText('Movie saved.');
  // the stage still works afterwards
  await dialog.getByRole('button', { name: 'Close full screen' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('transport-time')).toContainText('0.00s / 2.0s');
});

test('Export movie is also a button on the mini camera and on the timeline', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'FilmCraft' }).click();
  await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Save director camera image' })).toBeEnabled({ timeout: 40_000 });
  const length = page.getByRole('spinbutton', { name: 'Shot length in seconds' });
  await length.fill('1');
  await length.press('Enter');

  // the mini camera
  const mini = page.getByTestId('director-preview').getByRole('button', { name: 'Export movie (MP4, 1080p)' });
  await expect(mini).toBeEnabled({ timeout: 15_000 });
  let download = page.waitForEvent('download', { timeout: 120_000 });
  await mini.click();
  expect((await download).suggestedFilename()).toBe('director-shot-1s.mp4');
  await expect(page.getByTestId('director-movie-note')).toHaveText('Movie saved.');

  // the timeline
  await page.getByRole('button', { name: 'Timeline', exact: true }).click();
  const tl = page.getByTestId('timeline-export');
  await expect(tl).toBeVisible();
  await expect(tl).toBeEnabled();
  download = page.waitForEvent('download', { timeout: 120_000 });
  await tl.click();
  await expect(tl).toHaveText(/Cancel|Export movie/);
  expect((await download).suggestedFilename()).toBe('director-shot-1s.mp4');
  await expect(page.getByTestId('timeline-export-note')).toHaveText('Movie saved.');
  await expect(tl).toHaveText('Export movie');
});

test('timeline: auto keyframe is on by default, keys a send or a drag at the playhead, and keyframes can be added by double-click', async ({ page }) => {
  test.setTimeout(120_000);
  type Cue = { id: string; time: number; x: number; y: number };
  const cues = (id: string) => page.evaluate((i) => (window as unknown as { __dc: { shotCues(id: string): Cue[] } }).__dc.shotCues(i), id);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('button', { name: 'FilmCraft' }).click();
  await expect(page.getByRole('group', { name: /^FilmCraft map/ })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dc?: { stageReady?: () => boolean } }).__dc?.stageReady?.() ?? false), { timeout: 40_000 }).toBe(true);
  await page.getByRole('button', { name: 'Timeline', exact: true }).click();
  const auto = page.getByRole('checkbox', { name: 'Auto keyframe' });
  await expect(auto).toBeChecked();

  // Select Ada from the timeline and put the playhead at 2 s: a "key here" dot appears on her.
  await page.getByTestId('track-label-perf-1').click();
  await page.getByTestId('playhead-input').fill('2');
  const dot = page.getByTestId('keyhere-perf-1');
  await expect(dot).toBeVisible();
  expect((await cues('perf-1')).map((c) => c.time)).not.toContain(2);
  const box = (await dot.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 - 40, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await cues('perf-1')).map((c) => c.time)).toContain(2);
  await expect(page.getByTestId('keyhere-perf-1')).toHaveCount(0); // it is a real keyframe now

  // A send with the playhead at 3 s keys at 3 s and keeps the 2 s keyframe.
  await page.getByTestId('playhead-input').fill('3');
  const map = (await page.getByRole('group', { name: /^FilmCraft map/ }).boundingBox())!;
  await page.mouse.click(map.x + map.width * 0.7, map.y + map.height * 0.75, { button: 'right' });
  await expect.poll(async () => (await cues('perf-1')).map((c) => c.time)).toEqual(expect.arrayContaining([0, 2, 3]));

  // Switched off: no "key here" dot.
  await auto.uncheck();
  await page.getByTestId('track-label-perf-2').click();
  await page.getByTestId('playhead-input').fill('1');
  await expect(page.getByTestId('keyhere-perf-2')).toHaveCount(0);

  // Double-click a track: a keyframe at that time, where the performer already is (the path does not change).
  const track = (await page.getByTestId('track-perf-2').boundingBox())!;
  await page.mouse.dblclick(track.x + track.width * 0.5, track.y + track.height / 2);
  await expect.poll(async () => (await cues('perf-2')).length).toBeGreaterThan(1);
  const added = (await cues('perf-2')).find((c) => c.time > 1.5 && c.time < 2.5);
  expect(added).toBeTruthy();
});
