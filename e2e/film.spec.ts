import { expect, test, type Page } from '@playwright/test';

/**
 * FilmCraft demo column. Positions are asserted through the read-only window.__dc probe
 * (shotPositionAt / shotCues / stageRendered), never canvas pixels.
 */

type Pt = { x: number; y: number };
type Cue = { id: string; time: number; x: number; y: number };
const GROUP = ['perf-1', 'perf-2', 'perf-3'];
const TIMES = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4];

const dc = <T,>(page: Page, expr: string) => page.evaluate<T>(`window.__dc.${expr}`);
const at = (page: Page, id: string, t: number) => dc<Pt>(page, `shotPositionAt(${JSON.stringify(id)}, ${t})`);
const cues = (page: Page, id: string) => dc<Cue[]>(page, `shotCues(${JSON.stringify(id)})`);
const paths = async (page: Page, ids: string[]) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await Promise.all(TIMES.map((t) => at(page, id, t)))] as const)));
const center = async (page: Page, testId: string) => {
  const b = (await page.getByTestId(testId).boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, b };
};

async function open(page: Page) {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.getByTestId('switch-film').click();
  await expect(page.getByTestId('film-canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __dc: { stageReady(): boolean } }).__dc.stageReady()), { timeout: 20_000 }).toBe(true); // D5: stage rendered with the real camera
  await expect(page.getByTestId('label-perf-1')).toBeVisible();
  await expect(page.getByTestId('mark-B')).toBeVisible();
}

/** Box-select the three performers around mark A by dragging a rectangle that avoids the extra performer. */
async function boxSelectGroup(page: Page) {
  const labels = await Promise.all(GROUP.map((id) => center(page, `label-${id}`)));
  const x0 = Math.min(...labels.map((l) => l.x)) - 50;
  const x1 = Math.max(...labels.map((l) => l.x)) + 50;
  const y0 = Math.min(...labels.map((l) => l.y)) - 40;
  const y1 = Math.max(...labels.map((l) => l.y)) + 90;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
  expect(((await dc<string[]>(page, 'selection()')) ?? []).slice().sort()).toEqual(GROUP);
}

async function playToEnd(page: Page) {
  await page.getByTestId('transport-stop').click();
  await page.getByTestId('transport-play').click();
  await expect(page.getByTestId('film-transport')).toHaveAttribute('data-playing', 'true');
  // the shot plays with the timeline widget unmounted (INV-009)
  await expect(page.getByTestId('timeline')).toHaveCount(0);
  await expect(page.getByTestId('widget-timeline')).toHaveCount(0);
  await expect.poll(() => dc<{ playing: boolean }>(page, 'filmPlayer()').then((p) => p.playing), { timeout: 15_000 }).toBe(false);
}

test.describe('FilmCraft', () => {
  test('full demo: group, 4 s move to B, play, timeline retime, replay', async ({ page }) => {
    await open(page);

    // T-090: shot time 0, timeline unmounted
    await expect(page.getByTestId('widget-timeline')).toHaveCount(0);
    await expect(page.getByTestId('timeline')).toHaveCount(0);
    await expect(page.getByTestId('film-transport')).toHaveAttribute('data-time', '0');

    // T-091: box-select three performers around A, save and recall group 1
    await boxSelectGroup(page);
    await page.keyboard.press('Control+1');
    expect(await dc(page, 'groups()')).toEqual({ '1': GROUP });
    await page.mouse.click(700, 600); // empty ground clears the selection
    expect(await dc(page, 'selection()')).toEqual([]);
    await page.keyboard.press('1');
    expect((await dc<string[]>(page, 'selection()')).slice().sort()).toEqual(GROUP);

    const original = await paths(page, GROUP);
    const starts = GROUP.map((id) => original[id]![0]!);
    const centroid = { x: starts.reduce((s, p) => s + p.x, 0) / 3, y: starts.reduce((s, p) => s + p.y, 0) / 3 };

    // T-092: right-click B issues the 4 s move
    const b = await center(page, 'mark-B');
    await page.mouse.click(b.x, b.y, { button: 'right' });
    await expect(page.getByTestId('result')).toHaveAttribute('data-ok', 'true');
    await expect(page.locator('[data-testid="queue-row"][data-capability="move"]')).toHaveCount(1);
    expect(await dc(page, 'stats().jobsSubmitted')).toBe(0);

    // T-093: each performer keeps the starting offset from the formation anchor; endpoint at 4 s
    const B = await dc<Pt>(page, 'state().domain.film.marks.B');
    for (const id of GROUP) {
      const s = original[id]![0]!;
      const end = await at(page, id, 4);
      expect(end.x).toBeCloseTo(B.x + (s.x - centroid.x), 4);
      expect(end.y).toBeCloseTo(B.y + (s.y - centroid.y), 4);
      expect((await cues(page, id)).map((c) => c.time)).toEqual([0, 4]);
    }
    const afterMove = await paths(page, GROUP);
    // the extra performer is untouched
    expect((await cues(page, 'perf-4')).length).toBe(1);

    // T-094: blocking exists, timeline still absent
    await expect(page.getByTestId('timeline')).toHaveCount(0);

    // play in the director-camera preview; the viewport renders the shot-model position
    await expect(page.getByTestId('director-preview')).toBeVisible();
    await playToEnd(page);
    const end2 = await at(page, 'perf-2', 4);
    await expect.poll(async () => (await dc<{ x: number; y: number; t: number }>(page, 'stageRendered("perf-2")')).t).toBeCloseTo(4, 1);
    const rendered = await dc<{ x: number; y: number }>(page, 'stageRendered("perf-2")');
    expect(rendered.x).toBeCloseTo(end2.x, 1);
    expect(rendered.y).toBeCloseTo(end2.y, 1);
    await page.getByTestId('transport-stop').click();

    // T-095: open the timeline, scrub to 2 s, select one performer
    await page.getByTestId('widget-toggle-timeline').click();
    await expect(page.getByTestId('timeline')).toBeVisible();
    await page.getByTestId('playhead-input').fill('2');
    await expect(page.getByTestId('timeline')).toHaveAttribute('data-playhead', '2');
    expect(await cues(page, 'perf-2')).toHaveLength(2); // scrubbing previews, never authors
    await page.getByTestId('track-label-perf-2').click();
    expect(await dc(page, 'selection()')).toEqual(['perf-2']);

    // T-096/097: Place at playhead, click C: cue at 2 s, 4 s endpoint preserved
    await page.getByTestId('place-at-playhead').click();
    const c = await center(page, 'mark-C');
    await page.mouse.click(c.x, c.y);
    // the earlier move left result data-ok=true, so wait for this command's own queue row (not the stale result)
    await expect(page.locator('[data-testid="queue-row"][data-capability="place-at-playhead"]')).toHaveCount(1);
    await expect(page.getByTestId('result')).toHaveAttribute('data-ok', 'true');
    const C = await dc<Pt>(page, 'state().domain.film.marks.C');
    const placed = await cues(page, 'perf-2');
    expect(placed.map((q) => q.time)).toEqual([0, 2, 4]);
    expect(placed[1]).toMatchObject({ x: C.x, y: C.y });
    expect(placed[2]).toMatchObject({ x: afterMove['perf-2']![8]!.x, y: afterMove['perf-2']![8]!.y });
    const cueId = placed[1]!.id;
    // T-098: piecewise-linear: midpoint of 0-2 segment
    const mid = await at(page, 'perf-2', 1);
    expect(mid.x).toBeCloseTo((placed[0]!.x + C.x) / 2, 5);
    expect(mid.y).toBeCloseTo((placed[0]!.y + C.y) / 2, 5);

    // T-099: drag the cue from 2 s to 3 s: ONE retime command on drop
    const kf = page.locator('[data-testid="keyframe"][data-track="perf-2"][data-time="2"]');
    const kb = (await kf.boundingBox())!;
    const area = (await page.getByTestId('timeline-area').boundingBox())!;
    const retimesBefore = await page.locator('[data-testid="queue-row"][data-capability="retime-cue"]').count();
    const sx = kb.x + kb.width / 2;
    const sy = kb.y + kb.height / 2;
    await page.mouse.move(sx, sy);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * 0.65, sy, { steps: 6 });
    expect((await cues(page, 'perf-2')).map((q) => q.time)).toEqual([0, 2, 4]); // mid-drag nothing is authored
    await page.mouse.move(area.x + area.width * 0.75, sy, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('[data-testid="queue-row"][data-capability="retime-cue"]')).toHaveCount(retimesBefore + 1);
    const retimed = await cues(page, 'perf-2');
    expect(retimed.map((q) => q.time)).toEqual([0, 3, 4]);
    expect(retimed[1]!.id).toBe(cueId);

    // close the widget; the shot still plays with it unmounted
    await page.getByTestId('widget-close-timeline').click();
    await expect(page.getByTestId('widget-timeline')).toHaveCount(0);
    await expect(page.getByTestId('timeline')).toHaveCount(0);

    // T-100/101: replay. C at 3 s, B+offset at 4 s, other two paths equal their originals
    const samples = page.evaluate(
      () =>
        new Promise<{ t: number; x: number; y: number }[]>((resolve) => {
          const out: { t: number; x: number; y: number }[] = [];
          let started = false;
          const tick = () => {
            const w = window as unknown as { __dc: { stageRendered(id: string): { t: number; x: number; y: number }; filmPlayer(): { playing: boolean } } };
            const r = w.__dc.stageRendered('perf-2');
            if (r) out.push({ t: r.t, x: r.x, y: r.y });
            const playing = w.__dc.filmPlayer().playing;
            started = started || playing;
            if (!started || playing) requestAnimationFrame(tick);
            else resolve(out);
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.getByTestId('transport-stop').click();
    await page.getByTestId('transport-play').click();
    const frames = await samples;
    // the viewport draws exactly what the retimed shot model says at every sampled time, bracketing 3 s
    const lerp = (t: number): Pt => {
      const k = retimed.findIndex((q, i) => i > 0 && t <= q.time);
      if (k < 0) return { x: retimed[retimed.length - 1]!.x, y: retimed[retimed.length - 1]!.y };
      const a0 = retimed[k - 1]!;
      const b0 = retimed[k]!;
      const f = (t - a0.time) / (b0.time - a0.time);
      return { x: a0.x + (b0.x - a0.x) * f, y: a0.y + (b0.y - a0.y) * f };
    };
    expect(frames.some((f) => f.t < 3) && frames.some((f) => f.t > 3)).toBe(true);
    for (const f of frames) {
      const e = lerp(f.t);
      expect(Math.hypot(f.x - e.x, f.y - e.y)).toBeLessThan(1e-6);
    }
    const after = await paths(page, GROUP);
    expect(await at(page, 'perf-2', 3)).toEqual({ x: C.x, y: C.y });
    expect(after['perf-2']![8]).toEqual(afterMove['perf-2']![8]); // formation position at B at 4 s
    expect(after['perf-1']).toEqual(afterMove['perf-1']);
    expect(after['perf-3']).toEqual(afterMove['perf-3']);

    // T-102: reopen, the edited cue is inspectable at 3 s
    await page.getByTestId('widget-toggle-timeline').click();
    const reopened = page.locator('[data-testid="keyframe"][data-track="perf-2"][data-time="3"]');
    await expect(reopened).toBeVisible();
    await expect(reopened).toHaveAttribute('data-cue', cueId);
    await expect(page.locator('[data-testid="clip"][data-track="perf-2"]')).toHaveCount(2);

    // zero new jobs, zero adapter calls for the whole film run (replay/scrub/play submit nothing)
    expect(await dc(page, 'stats()')).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
  });

  test('typed "move group 1 to mark B" yields the same blocking as the right-click (T-104)', async ({ browser }) => {
    const run = async (mode: 'click' | 'typed') => {
      const page = await browser.newPage();
      await open(page);
      await boxSelectGroup(page);
      await page.keyboard.press('Control+1');
      if (mode === 'click') {
        const b = await center(page, 'mark-B');
        await page.mouse.click(b.x, b.y, { button: 'right' });
      } else {
        await page.mouse.click(700, 600);
        await expect(page.getByTestId('shortcuts-label')).toContainText('Command shortcuts');
        await page.getByTestId('shortcuts-input').fill('move group 1 to mark B');
        await page.getByTestId('shortcuts-input').press('Enter');
        await expect(page.getByTestId('result')).toHaveAttribute('data-origin', 'typed');
      }
      await expect(page.getByTestId('result')).toHaveAttribute('data-ok', 'true');
      const out = await paths(page, ['perf-1', 'perf-2', 'perf-3', 'perf-4']);
      const payload = await dc<unknown>(page, 'state().ledger.commands');
      await page.close();
      return { out, payload: Object.values(payload as Record<string, { payload: unknown }>).map((r) => r.payload) };
    };
    const a = await run('click');
    const b = await run('typed');
    expect(b.out).toEqual(a.out);
    expect(b.payload).toEqual(a.payload); // equal canonical payloads (origin is not part of the payload)
  });

  test('place at playhead says why it is not available without a shot time, with no state change', async ({ page }) => {
    await open(page);
    await boxSelectGroup(page);
    const before = await dc<string>(page, 'hash()');
    await expect(page.getByTestId('card-place-at-playhead')).toHaveAttribute('data-eligible', 'false');
    expect(await dc<string>(page, 'hash()')).toBe(before);
  });

  test('film stage loads with zero cross-origin requests (bundled GLB, no CDN decoder or font)', async ({ page, baseURL }) => {
    const external: string[] = [];
    const origin = new URL(baseURL!).origin;
    page.on('request', (r) => {
      const u = r.url();
      if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:')) external.push(u);
    });
    const glb = page.waitForResponse((r) => r.url().includes('woman-casual') && r.ok());
    await open(page);
    await glb;
    await expect.poll(() => dc<{ x: number } | null>(page, 'stageRendered("perf-1")')).not.toBeNull();
    expect(external).toEqual([]);
  });
});
