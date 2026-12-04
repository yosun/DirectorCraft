import { expect, test, type Page } from '@playwright/test';

// Character Caster (FilmCraft widget): dress and pose performers with real clicks, then design characters and draw a first frame.
// fal.ai is MOCKED at the network layer here (no key, no credit, no network): this proves what the page sends and how the result is
// matched back, not the quality of a live GPT Image 2.6 Flare picture. window.__dc is read only.

const look = (page: Page, id: string) => page.evaluate((i) => (window as unknown as { __dc: { filmLook(id: string): Record<string, unknown> } }).__dc.filmLook(i), id);

async function open(page: Page) {
  await page.goto('/?domain=film');
  await page.waitForFunction(() => (window as unknown as { __dc?: { stageReady?: () => boolean } }).__dc?.stageReady?.() === true, null, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Character Caster' }).click();
  await expect(page.getByText('Select a performer on the stage or click a card above')).toBeVisible();
}

/** fal's queue, upload and media hosts, answered locally. The "drawn" picture is the first picture uploaded with the request. */
async function mockFal(page: Page) {
  const sent: { image_urls: string[]; markup_image_url?: string; prompt: string; image_size: unknown }[] = [];
  const bodies = new Map<string, Buffer>();
  let n = 0;
  await page.route(
    (url) => /(^|\.)fal\.(ai|run|media)$/.test(url.hostname),
    async (route) => {
      const r = route.request();
      const u = r.url();
      if (u.startsWith('https://rest.fal.ai/storage/upload/initiate')) {
        n++;
        return route.fulfill({ json: { file_url: `https://v3b.fal.media/files/up-${n}.png`, upload_url: `https://v3b.fal.media/upload/${n}` } });
      }
      if (u.includes('.fal.media/upload/')) {
        bodies.set(u.split('/').pop() as string, r.postDataBuffer() as Buffer);
        return route.fulfill({ status: 200, body: '' });
      }
      if (r.method() === 'POST' && u.startsWith('https://queue.fal.run/openai/gpt-image-2.6/flare/edit')) {
        sent.push(JSON.parse(r.postData() as string));
        const base = `https://queue.fal.run/openai/gpt-image-2.6/requests/r${sent.length}`;
        return route.fulfill({ json: { request_id: `r${sent.length}`, response_url: base, status_url: `${base}/status`, cancel_url: `${base}/cancel` } });
      }
      if (u.endsWith('/status')) return route.fulfill({ json: { status: 'COMPLETED' } });
      const m = /requests\/r(\d+)$/.exec(u);
      if (m) {
        const first = (sent[Number(m[1]) - 1]?.image_urls[0] ?? '').split('up-')[1]?.replace('.png', '');
        return route.fulfill({ json: { images: [{ url: `https://v3b.fal.media/files/result-${first}.png` }] } });
      }
      const res = /result-(\d+)\.png$/.exec(u);
      if (res) return route.fulfill({ status: 200, contentType: 'image/png', body: bodies.get(res[1] as string) as Buffer });
      return route.fulfill({ status: 404, body: 'not mocked' });
    },
  );
  return sent;
}

test('dress and pose a performer with clicks; each change is one undoable command', async ({ page }) => {
  await open(page);
  await page.getByTestId('caster-card-perf-1').click();
  await expect(page.getByText('Editing Ada.')).toBeVisible();
  const caster = page.getByTestId('caster');
  await caster.getByRole('button', { name: 'Bun', exact: true }).click();
  await caster.getByRole('button', { name: 'Cap', exact: true }).click();
  await caster.getByRole('button', { name: 'No glasses' }).click();
  await caster.getByRole('button', { name: 'Top: black (#1f1f1f)' }).click();
  await caster.getByRole('button', { name: 'Sit', exact: true }).click();
  await expect.poll(() => look(page, 'perf-1')).toMatchObject({ hairStyle: 'bun', headwear: 'cap', glasses: true, shirt: '#1f1f1f', pose: 'sitting' });
  await expect(caster.getByRole('button', { name: 'Sit', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Undo' }).first().click();
  await expect.poll(async () => (await look(page, 'perf-1'))['pose']).toBe('idle');
  await page.getByRole('button', { name: 'Redo' }).first().click();
  await expect.poll(async () => (await look(page, 'perf-1'))['pose']).toBe('sitting');
  // Bo is untouched
  expect((await look(page, 'perf-2'))['hairStyle']).toBe('modeled');
  // reload keeps the authored look
  await page.reload();
  await page.waitForFunction(() => (window as unknown as { __dc?: { stageReady?: () => boolean } }).__dc?.stageReady?.() === true, null, { timeout: 60_000 });
  expect(await look(page, 'perf-1')).toMatchObject({ hairStyle: 'bun', headwear: 'cap', pose: 'sitting' });
});

test('without a key, Design is disabled and says what to do; nothing is sent', async ({ page }) => {
  const sent = await mockFal(page);
  await open(page);
  await page.getByTestId('caster-card-perf-2').click();
  await expect(page.getByRole('button', { name: /^Design Bo/ })).toBeDisabled();
  await expect(page.getByTestId('caster-why')).toHaveText('Add your fal key below first.');
  await expect(page.getByRole('button', { name: /^Draw the first frame/ })).toBeDisabled();
  expect(sent).toHaveLength(0);
});

test('design two characters, then the first frame sends each design matched to its numbered performer (fal mocked)', async ({ page }) => {
  const sent = await mockFal(page);
  await open(page);
  await page.getByTestId('caster-card-perf-1').click();
  await page.getByLabel('fal key').fill('fal-mock-key-0000000');
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.getByText('fal key kept until this tab closes.')).toBeVisible();

  await page.getByRole('button', { name: /^Design Ada/ }).click();
  await expect(page.getByText('A design for Ada is ready')).toBeVisible();
  await page.getByRole('button', { name: 'Use this design for Ada' }).click();
  await page.getByTestId('caster-card-perf-3').click();
  await page.getByRole('button', { name: /^Design Cy/ }).click();
  await expect(page.getByText('A design for Cy is ready')).toBeVisible();
  await page.getByRole('button', { name: 'Use this design for Cy' }).click();
  await expect(page.getByTestId('caster-status-perf-3')).toHaveText('Design matches the look');

  const map = page.getByTestId('caster-map');
  await expect(map.getByTestId('caster-map-perf-1')).toContainText('Its design');
  await expect(map.getByTestId('caster-map-perf-2')).toContainText('no design');
  await page.getByLabel('The set').fill('a rainy neon alley at night');
  await page.getByRole('button', { name: /^Draw the first frame/ }).click();
  await expect(page.getByText(/The first frame at 0\.00 s is ready/)).toBeVisible();

  expect(sent).toHaveLength(3);
  const [ada, cy, frame] = sent as [(typeof sent)[0], (typeof sent)[0], (typeof sent)[0]];
  expect(ada.image_size).toEqual({ width: 1024, height: 1536 });
  expect(frame.image_size).toEqual({ width: 1920, height: 1072 });
  // image 1 is the camera picture; images 2 and 3 are Ada's and Cy's designs, which were uploaded with their design requests
  expect(frame.image_urls.slice(1)).toEqual([ada.image_urls[0], cy.image_urls[0]]);
  expect(frame.markup_image_url).toBeTruthy();
  expect(frame.prompt).toMatch(/1\. Ada, .* looks exactly like the character in image 2/);
  expect(frame.prompt).toMatch(/3\. Cy, .* looks exactly like the character in image 3/);
  expect(frame.prompt).toMatch(/2\. Bo, .* Bo has .*skin/);
  expect(frame.prompt).toContain('a rainy neon alley at night');

  // changing Ada's look marks her design as out of date
  await page.getByTestId('caster-card-perf-1').click();
  await page.getByTestId('caster').getByRole('button', { name: 'Top hat', exact: true }).click();
  await expect(page.getByTestId('caster-status-perf-1')).toHaveText('Look changed since the design');
});
