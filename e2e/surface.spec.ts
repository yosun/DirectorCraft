import { expect, test, type Page } from '@playwright/test';

/** Surface e2e on the fixture domain (`/?fixture=1`). Positions and counts are asserted through the read-only window.__dc probe, never pixels. */

async function open(page: Page) {
  await page.goto('/?fixture=1');
  await page.getByTestId('switch-fx').click();
  await expect(page.getByTestId('surface')).toHaveAttribute('data-domain', 'fx');
  await expect(page.getByTestId('fx-stage')).toBeVisible();
}
const dc = <T,>(page: Page, expr: string) => page.evaluate<T>(`window.__dc.${expr}`);
async function vp(page: Page) {
  const b = (await page.getByTestId('viewport').boundingBox())!;
  return { x: b.x, y: b.y, at: (x: number, y: number) => ({ x: b.x + x, y: b.y + y }) };
}
async function drag(page: Page, a: [number, number], b: [number, number], shift = false) {
  const v = await vp(page);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.move(v.at(...a).x, v.at(...a).y);
  await page.mouse.down();
  await page.mouse.move(v.at(...b).x, v.at(...b).y, { steps: 5 });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}
async function click(page: Page, x: number, y: number, opts: { shift?: boolean; button?: 'left' | 'right' } = {}) {
  const v = await vp(page);
  if (opts.shift) await page.keyboard.down('Shift');
  await page.mouse.click(v.at(x, y).x, v.at(x, y).y, { button: opts.button ?? 'left' });
  if (opts.shift) await page.keyboard.up('Shift');
}
// unit centres: u1 (40,40), u2 (120,40), u3 (200,40)

test('click, shift-click toggle, drag box-select', async ({ page }) => {
  await open(page);
  await drag(page, [10, 10], [150, 80]);
  expect(await dc(page, 'selection()')).toEqual(['u1', 'u2']);
  await expect(page.getByTestId('surface')).toHaveAttribute('data-selected-ids', 'u1,u2');
  await click(page, 200, 40, { shift: true });
  expect(await dc(page, 'selection()')).toEqual(['u1', 'u2', 'u3']);
  await click(page, 120, 40, { shift: true });
  expect(await dc(page, 'selection()')).toEqual(['u1', 'u3']);
  await click(page, 40, 40);
  expect(await dc(page, 'selection()')).toEqual(['u1']);
  await click(page, 250, 250);
  expect(await dc(page, 'selection()')).toEqual([]);
  await drag(page, [10, 10], [250, 80], true);
  expect(await dc(page, 'selection()')).toEqual(['u1', 'u2', 'u3']);
});

test('Ctrl+1 assigns, 1 recalls, only while the surface has focus; groups hold IDs and persist', async ({ page }) => {
  await open(page);
  await drag(page, [10, 10], [150, 80]);
  await page.keyboard.press('Control+1');
  expect(await dc(page, 'groups()')).toEqual({ '1': ['u1', 'u2'] });
  await click(page, 200, 40); // select u3 only
  await page.keyboard.press('1');
  expect(await dc(page, 'selection()')).toEqual(['u1', 'u2']);
  // groups are never auto-extended: selecting u3 and recalling does not add it
  expect(await dc(page, 'groups()')).toEqual({ '1': ['u1', 'u2'] });
  // unfocused: focus the page body outside the surface, then press 1 -> no-op
  await click(page, 200, 40);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('1');
  expect(await dc(page, 'selection()')).toEqual(['u3']);
  // reload: groups restored from localStorage
  await page.reload();
  await page.getByTestId('switch-fx').click();
  expect(await dc(page, 'groups()')).toEqual({ '1': ['u1', 'u2'] });
});

test('command card: ineligible group rejected before effects, with reason and source label', async ({ page }) => {
  await open(page);
  await click(page, 200, 40); // u3 is busy for "Heavy lift"
  await expect(page.getByTestId('card-heavy')).toHaveAttribute('data-eligible', 'false');
  const before = await dc<string>(page, 'hash()');
  await page.getByTestId('card-heavy').click();
  const result = page.getByTestId('result');
  await expect(result).toHaveAttribute('data-ok', 'false');
  await expect(result).toHaveAttribute('data-outcome', 'rejected');
  await expect(page.getByTestId('result-reason')).toContainText('busy');
  await expect(page.getByTestId('result-source')).toHaveText('Local simulator');
  expect(await dc<string>(page, 'hash()')).toBe(before);
  expect(await dc(page, 'stats().jobsSubmitted')).toBe(0);
  await expect(page.getByTestId('queue-row').filter({ hasText: 'Heavy lift' })).toHaveAttribute('data-state', 'rejected');
  // eligible selection works
  await click(page, 40, 40);
  await expect(page.getByTestId('card-heavy')).toHaveAttribute('data-eligible', 'true');
  await page.getByTestId('card-heavy').click();
  await expect(result).toHaveAttribute('data-outcome', 'confirmed');
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 9, y: 9 });
});

test('right-click moves the selection, typed shortcut matches, undo restores', async ({ page }) => {
  await open(page);
  await drag(page, [10, 10], [150, 80]);
  await page.keyboard.press('Control+1');
  await click(page, 280, 200, { button: 'right' }); // mark (3,2)
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
  expect(await dc(page, 'positionOf("u2")')).toEqual({ x: 3, y: 2 });
  await expect(page.getByTestId('result')).toHaveAttribute('data-origin', 'viewport');
  await expect(page.getByTestId('result')).toHaveAttribute('data-source', 'Local simulator');
  const q = await dc<{ commandId: string }[]>(page, 'queue()');
  // undo the move
  await page.getByTestId('undo').first().click();
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 0, y: 0 });
  expect(q.length).toBe(1);
  // typed
  await expect(page.getByTestId('shortcuts-label')).toContainText('Command shortcuts');
  await page.getByTestId('shortcuts-input').fill('move group 1 to mark B');
  await page.getByTestId('shortcuts-input').press('Enter');
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
  await expect(page.getByTestId('result')).toHaveAttribute('data-origin', 'typed');
  await page.getByTestId('shortcuts-input').fill('make me a sandwich');
  await page.getByTestId('shortcuts-input').press('Enter');
  await expect(page.getByTestId('result')).toHaveAttribute('data-ok', 'false');
});

test('card arming: Move arms, click supplies the target; Esc cancels', async ({ page }) => {
  await open(page);
  await click(page, 40, 40);
  await page.getByTestId('card-move').click();
  await expect(page.getByTestId('armed-banner')).toBeVisible();
  expect(await dc<{ capability: string }>(page, 'armed()')).toMatchObject({ capability: 'move' });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('armed-banner')).toHaveCount(0);
  await page.getByTestId('card-move').click();
  await click(page, 280, 200);
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
  expect(await dc(page, 'armed()')).toBeNull();
});

test('build palette: search, configure, placement preview valid/invalid, place, select, inspect; reload makes no second bucket', async ({ page }) => {
  await open(page);
  await page.getByTestId('palette-toggle').click();
  await page.getByTestId('palette-search').fill('s3');
  await expect(page.getByTestId('palette-item-bucket')).toBeVisible();
  await page.getByTestId('palette-search').fill('zzz');
  await expect(page.getByTestId('palette-empty')).toBeVisible();
  await page.getByTestId('palette-search').fill('s3');
  await page.getByTestId('palette-item-bucket').click();
  await page.getByTestId('param-name').fill('ab');
  await expect(page.getByTestId('param-error')).toBeVisible();
  expect(await dc(page, 'placement()')).toBeNull();
  await page.getByTestId('param-name').fill('my-bucket');
  await expect(page.getByTestId('palette-hint')).toBeVisible();
  const v = await vp(page);
  // inside the VPC zone (x < 300) and to the right of the palette, which sits over the left edge of a short map (the top bar wraps at 1280x720 since the RTS domain buttons)
  await page.mouse.move(v.at(285, 100).x, v.at(285, 100).y);
  await expect(page.getByTestId('placement-preview')).toHaveAttribute('data-valid', 'false');
  await expect(page.getByTestId('placement-preview')).toContainText('VPC zone');
  // clicking on an invalid spot creates nothing
  await page.mouse.click(v.at(285, 100).x, v.at(285, 100).y);
  expect(await dc<{ entities: Record<string, unknown> }>(page, 'state()').then((s) => Object.keys(s.entities).filter((k) => k.includes('bucket')))).toEqual([]);
  await page.mouse.move(v.at(450, 120).x, v.at(450, 120).y); // shore
  await expect(page.getByTestId('placement-preview')).toHaveAttribute('data-valid', 'true');
  await page.mouse.click(v.at(450, 120).x, v.at(450, 120).y);
  await expect(page.getByTestId('placement-preview')).toHaveCount(0);
  const sel = await dc<string[]>(page, 'selection()');
  expect(sel).toHaveLength(1);
  await expect(page.getByTestId('inspector')).toHaveAttribute('data-entity-id', sel[0]!);
  await expect(page.getByTestId('inspector')).toContainText('my-bucket');
  await expect(page.getByTestId('result')).toHaveAttribute('data-outcome', 'confirmed');
  // duplicate name: preview invalid (the palette closed after the place: open it again)
  await expect(page.getByTestId('palette')).toHaveCount(0);
  await page.getByTestId('palette-toggle').click();
  await page.getByTestId('palette-item-bucket').click();
  await page.getByTestId('param-name').fill('my-bucket');
  await page.mouse.move(v.at(450, 220).x, v.at(450, 220).y);
  await expect(page.getByTestId('placement-preview')).toContainText('already exists');
  await page.keyboard.press('Escape');
  // reload replays the journal: still exactly one bucket, no jobs, no adapter calls
  await page.reload();
  await page.getByTestId('switch-fx').click();
  const ids = await dc<{ entities: Record<string, { archetype: string }> }>(page, 'state()').then((s) => Object.values(s.entities).filter((e) => e.archetype === 'bucket'));
  expect(ids).toHaveLength(1);
  expect(await dc(page, 'stats()')).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
});

test('widget slot: unmounted by default, arm "Place at playhead", close keeps state', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('widget-fx-timeline')).toHaveCount(0);
  await click(page, 40, 40);
  await page.getByTestId('widget-toggle-fx-timeline').click();
  await expect(page.getByTestId('widget-fx-timeline')).toBeVisible();
  await page.getByTestId('fx-playhead').fill('2');
  expect(await dc(page, 'playhead()')).toBe(2);
  await page.getByTestId('fx-widget-place').click();
  expect(await dc<{ origin: string; needsPlayhead: boolean }>(page, 'armed()')).toMatchObject({ origin: 'widget', needsPlayhead: true });
  await click(page, 280, 200);
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
  const journal = await dc<{ payload?: { shotTime?: number } }[]>(page, 'state().ledger.commands && Object.values(window.__dc.state().ledger.commands)');
  expect(journal.some((c) => c.payload?.shotTime === 2)).toBe(true);
  await page.getByTestId('widget-close-fx-timeline').click();
  await expect(page.getByTestId('widget-fx-timeline')).toHaveCount(0);
  expect(await dc(page, 'positionOf("u1")')).toEqual({ x: 3, y: 2 });
});

test('theme switch preserves selection, queue and open widget; renderer colours follow the theme variables', async ({ page }) => {
  await open(page);
  await drag(page, [10, 10], [150, 80]);
  await click(page, 280, 200, { button: 'right' });
  await page.getByTestId('widget-toggle-fx-timeline').click();
  await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', 'skeleton-crew');
  await expect(page.getByTestId('skeleton-portrait').first()).toBeVisible();
  const unitBg = () => page.getByTestId('fx-unit-u1').evaluate((e) => getComputedStyle(e).backgroundColor);
  const skeletonBg = await unitBg();
  const rows = await page.getByTestId('queue-row').count();
  await page.getByTestId('theme-neutral').click();
  await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', 'neutral');
  expect(await dc(page, 'theme()')).toBe('neutral');
  expect(await dc(page, 'selection()')).toEqual(['u1', 'u2']);
  expect(await page.getByTestId('queue-row').count()).toBe(rows);
  await expect(page.getByTestId('widget-fx-timeline')).toBeVisible();
  await expect(page.getByTestId('skeleton-portrait')).toHaveCount(0);
  expect(await unitBg()).not.toBe(skeletonBg);
  await page.getByTestId('theme-skeleton-crew').click();
  expect(await dc(page, 'selection()')).toEqual(['u1', 'u2']);
});

test('HUD hooks exist and the probe cannot dispatch', async ({ page }) => {
  await open(page);
  for (const id of ['hud', 'minimap', 'portrait', 'inspector', 'command-card', 'queue', 'widget-toolbar', 'clock-slot', 'fx-step']) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
  const keys = await page.evaluate(() => Object.keys((window as unknown as { __dc: object }).__dc));
  expect(keys.filter((k) => /dispatch|undo|ingest|arm$/i.test(k))).toEqual([]);
});

for (const id of ['film', 'crew', 'aws']) {
  test(`host mounts the exported surface with only the ${id} registration; themes switch (T-080, T-188)`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await page.getByTestId(`switch-${id}`).click();
    await expect(page.getByTestId('surface')).toHaveAttribute('data-domain', id);
    for (const hook of ['viewport', 'hud', 'command-card', 'queue', 'inspector', 'minimap', 'shortcuts-input']) await expect(page.getByTestId(hook)).toBeVisible();
    await page.getByTestId('theme-neutral').click();
    await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', 'neutral');
    await page.getByTestId('theme-skeleton-crew').click();
    await expect(page.getByTestId('surface')).toHaveAttribute('data-theme', 'skeleton-crew');
    expect(await dc(page, 'domain()')).toBe(id);
    expect(errors).toEqual([]);
  });
}

test('reload-safe command ids: act, reload, act again gives a fresh id and the reload itself submits nothing', async ({ page }) => {
  await open(page);
  await click(page, 40, 40);
  await click(page, 280, 200, { button: 'right' });
  const first = (await dc<{ commandId: string }[]>(page, 'queue()')).map((r) => r.commandId);
  expect(first).toHaveLength(1);
  await page.reload();
  await page.getByTestId('switch-fx').click();
  expect(await dc(page, 'stats()')).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
  expect((await dc<unknown[]>(page, 'queue()')).length).toBe(1);
  await click(page, 120, 40);
  await click(page, 280, 200, { button: 'right' });
  const ids = (await dc<{ commandId: string; state: string }[]>(page, 'queue()'));
  expect(ids).toHaveLength(2);
  expect(new Set(ids.map((r) => r.commandId)).size).toBe(2);
  expect(ids.every((r) => r.state === 'confirmed')).toBe(true);
  expect(await dc(page, 'positionOf("u2")')).toEqual({ x: 3, y: 2 });
});
