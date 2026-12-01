import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  FORBIDDEN_VISIBLE,
  RTS_ID,
  cardButton,
  cardOf,
  clickAtWorld,
  findBuildSpot,
  lastResult,
  openRts,
  pointerClick,
  readProbe,
  rtsProbe,
  rtsStatus,
  setSpeedByClick,
  startLayout,
  startSkirmish,
  visibleText,
  type RtsLabel,
} from './user-helpers';

/**
 * Cross-cutting gates for the RTS vertical (quality checks 7, 15, 16; production-bar sections 5 and 7), both rulesets:
 *   - offline: the build loads and plays with zero cross-origin requests and keeps working with the network off;
 *   - the Art Studio makes no network call when it opens or sits idle; with the deployed Content-Security-Policy the Generate button says
 *     in plain words that the policy blocks fal.ai and sends nothing (production build only: the dev server serves inline scripts that the
 *     deployed policy forbids);
 *   - journal compatibility: the golden journal of each ruleset is loaded as a saved game file and replays in the browser to the recorded
 *     tick and hashes with zero jobs and zero adapter calls;
 *   - spec-text parity: the quoted UI words ("Food 4 / 4 (full)", "N of M hit points", "Local simulator", "Live Kiro: not verified",
 *     "AI generated (fal.ai)", "Export the journal first") are checked against the rulings and the plan, and no screen shows
 *     no-op, no-target or ineligible.
 * Real input; `window.__dc` read only. The golden file is read from disk and handed to the page through the saved-game file chooser.
 */
test.use({ actionTimeout: 15_000 });
const PROD = process.env.PROD === '1';
const root = resolve(import.meta.dirname, '..');
const RULESETS: RtsLabel[] = ['RealmCraft', 'OutpostCraft'];

// ---------------------------------------------------------------------------------------------------------------- offline
for (const label of RULESETS) {
  test(`offline: ${label} loads and plays with zero cross-origin requests, then keeps working with the network off`, async ({ page, context, baseURL }) => {
    test.setTimeout(120_000);
    const host = new URL(baseURL!).host;
    const requests: string[] = [];
    const foreign: string[] = [];
    const record = (u: string) => {
      requests.push(u);
      if (/^(data|blob|about):/.test(u)) return;
      if (new URL(u).host !== host) foreign.push(u);
    };
    context.on('request', (r) => record(r.url()));
    page.on('websocket', (ws) => record(ws.url()));
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openRts(page, label);
    await startSkirmish(page);
    const layout = await startLayout(page);
    await setSpeedByClick(page, '4×');
    await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 60_000 }).toBeGreaterThan(150);
    expect(requests.length).toBeGreaterThan(3);
    expect(foreign, 'cross-origin requests while loading and playing').toEqual([]);
    expect(requests.filter((u) => /cdn|unpkg|jsdelivr|googleapis|gstatic|cloudflare|githubusercontent|fal\.(run|ai|media)/i.test(new URL(u.startsWith('http') || u.startsWith('ws') ? u : 'http://x/').host))).toEqual([]);
    // network off after the first load: the game keeps going and takes an order
    await context.setOffline(true);
    const t = (await rtsProbe(page)).tick;
    await expect.poll(async () => (await rtsProbe(page)).tick, { timeout: 30_000 }).toBeGreaterThan(t + 20);
    const w = layout.find((e) => e.kind === 'unit')!;
    await clickAtWorld(page, [w.x, w.y - 0.5]);
    await clickAtWorld(page, [8, 10], 'right');
    await expect.poll(async () => (await lastResult(page))?.capability).toBe('move');
    expect((await lastResult(page))?.ok).toBe(true);
    await context.setOffline(false);
    expect(errors).toEqual([]);
    expect(foreign).toEqual([]);
  });
}

// ---------------------------------------------------------------------------------------------------------------- Art Studio
test.describe('Art Studio network behaviour', () => {
  for (const label of RULESETS) {
    test(`${label}: opening the Art Studio and leaving it idle makes no network call`, async ({ page, context }) => {
      await openRts(page, label);
      await startSkirmish(page);
      // the drawer's own code may load once (a script of this site); after that nothing may leave the page, not even to this site
      const calls: { url: string; type: string }[] = [];
      context.on('request', (r) => calls.push({ url: r.url(), type: r.resourceType() }));
      page.on('websocket', (ws) => calls.push({ url: ws.url(), type: 'websocket' }));
      await pointerClick(page, page.getByRole('button', { name: 'Art Studio', exact: true }));
      const drawer = page.getByRole('dialog', { name: 'Art Studio' });
      await expect(drawer).toBeVisible();
      await expect(drawer).toContainText('Nothing is sent until you press a Generate button.');
      await expect(drawer.getByText('Generate stays off until a key is set.')).toBeVisible();
      const mark = calls.length;
      await page.waitForTimeout(4000); // idle: nothing may happen
      expect(calls.slice(mark), 'requests while the Art Studio sat idle').toEqual([]);
      const data = calls.filter((c) => c.type === 'fetch' || c.type === 'xhr' || c.type === 'websocket' || c.type === 'ping' || c.type === 'eventsource');
      expect(data, 'data requests (fetch, XHR, sockets) from opening the Art Studio').toEqual([]);
      expect(calls.filter((c) => !c.url.startsWith(new URL(page.url()).origin) && !/^(data|blob|about):/.test(c.url)), 'requests to another site').toEqual([]);
      // the placeholder label is honest about what is on the map
      await page.keyboard.press('Escape');
      await expect(page.getByText('Placeholder art (not generated)')).toBeVisible();
    });
  }

  test('with the deployed Content-Security-Policy, Generate says in plain words that the policy blocks fal.ai, and sends nothing', async ({ page, context }) => {
    test.skip(!PROD, 'needs the production build: the dev server serves inline scripts that the deployed policy forbids. Run pnpm e2e:prod.');
    const policy = (JSON.parse(readFileSync(resolve(root, 'infra/hosting.config.json'), 'utf8')) as { securityHeaders: { contentSecurityPolicy: string } }).securityHeaders.contentSecurityPolicy;
    expect(policy).toContain("connect-src 'self' blob:");
    // the hosting stack sets this header on the page; the preview server does not, so the document is served with it the way the deployed site is
    await page.route(
      (u) => u.pathname === '/',
      async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': policy.replace('; upgrade-insecure-requests', '') } });
      },
    );
    const falCalls: string[] = [];
    context.on('request', (r) => {
      if (/fal\.(run|ai|media)/.test(r.url())) falCalls.push(r.url());
    });
    await openRts(page, 'RealmCraft');
    await startSkirmish(page);
    await pointerClick(page, page.getByRole('button', { name: 'Art Studio', exact: true }));
    const drawer = page.getByRole('dialog', { name: 'Art Studio' });
    await expect(drawer).toBeVisible();
    // a key (a made-up one: it is never sent) turns Generate on, then Generate is pressed
    await drawer.getByLabel('fal key').click();
    await page.keyboard.type('fal-key-for-the-test-only');
    await pointerClick(page, drawer.getByRole('button', { name: /^(Save key|Use this key|Save)/ }).first());
    // The first Generate button a person meets is "Generate style anchor options" (every other picture copies the chosen anchor). Estimate
    // it, then press it: the policy check comes before any call.
    await pointerClick(page, drawer.getByRole('button', { name: 'Estimate anchor cost' }));
    const spend = drawer.getByRole('checkbox', { name: /This is more than/ });
    if (await spend.isVisible()) await pointerClick(page, spend);
    const generate = drawer.getByRole('button', { name: 'Generate style anchor options' });
    await expect(generate, 'the anchor button is enabled once a key is set (and the spend confirmed, if asked)').toBeEnabled();
    await pointerClick(page, generate);
    await expect(drawer).toContainText("Art generation needs network access to fal.ai; this site's security policy blocks it.");
    await expect(drawer).toContainText('Run locally or ask the owner to allow queue.fal.run.');
    expect(falCalls, 'requests to fal.ai').toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------- golden journals
for (const label of RULESETS) {
  test(`journal compatibility: the golden ${RTS_ID[label]} journal replays in the browser with zero jobs and zero adapter calls`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const id = RTS_ID[label];
    const golden = JSON.parse(readFileSync(resolve(root, `packages/domain-rts/src/testing/golden-${id}.json`), 'utf8')) as {
      rulesetHash: string;
      journalVersion: number;
      expect: { tick: number; engineHash: string; authoredHash: string; fullHash: string; syncs: number; snapshots: number; orders: number };
      journal: unknown[];
    };
    const file = info.outputPath(`golden-${id}-save.json`);
    writeFileSync(file, JSON.stringify({ format: 'directorcraft-rts-save', version: 1, domain: id, rulesetId: id, rulesetHash: golden.rulesetHash, journalVersion: golden.journalVersion, events: golden.journal }));
    await openRts(page, label);
    // no game yet: Saved games, Load a game from a file (the file's own check runs first, then the confirmation)
    await pointerClick(page, page.getByRole('button', { name: 'Saved games', exact: true }));
    const drawer = page.getByRole('dialog', { name: `${label}: saved games` });
    await expect(drawer).toBeVisible();
    const chooser = page.waitForEvent('filechooser');
    await pointerClick(page, drawer.getByLabel('Saved game file'));
    await (await chooser).setFiles(file);
    const ask = page.getByRole('alertdialog', { name: /^Load / });
    await expect(ask).toBeVisible();
    await expect(ask).toContainText('This starts');
    await pointerClick(page, ask.getByRole('button', { name: 'Load', exact: true }));
    await expect.poll(() => rtsStatus(page), { timeout: 60_000 }).toBe('running');
    const r = await rtsProbe(page);
    expect(r.gameOver).toBeNull();
    // the old journal replays to the state it recorded; reading it authors nothing
    const stats = await readProbe<any, { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number }>(page, (p) => p.stats());
    expect(stats).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    test.info().annotations.push({ type: 'measured', description: `golden ${id}: recorded tick ${golden.expect.tick}, replayed tick ${r.tick}, engine hash ${r.hash === golden.expect.engineHash ? 'equal to the recorded one' : 'differs (replay stands at an earlier sync)'}` });
    // the golden journals end on a sync, so the replay stands exactly where the recorded game did
    expect(r.tick, 'the replay stands at the recorded tick').toBe(golden.expect.tick);
    expect(r.hash, 'the engine hash is the recorded one').toBe(golden.expect.engineHash);
    const hashes = await readProbe<any, { authored: string; full: string }>(page, (p) => ({ authored: p.hash(), full: p.fullHash() }));
    expect(hashes.authored, 'authored state hash').toBe(golden.expect.authoredHash);
    expect(hashes.full, 'full state hash').toBe(golden.expect.fullHash);
    await expect(page.getByRole('alert').filter({ hasText: 'unreadable and set aside' })).toHaveCount(0);
    expect(await visibleText(page)).not.toMatch(FORBIDDEN_VISIBLE);
  });
}

// ---------------------------------------------------------------------------------------------------------------- spec-text parity
for (const label of RULESETS) {
  test(`spec-text parity: ${label}: quoted wording is on screen only when it is true, and the reasons are plain words`, async ({ page }) => {
    test.setTimeout(180_000);
    await openRts(page, label);
    await startSkirmish(page);
    const layout = await startLayout(page);
    const bar = page.getByRole('region', { name: 'Resources and supply' });
    // "<Supply> used / cap", with "(full)" exactly when used reaches the cap (the plain-words analogue of "N of T ready")
    const supply = async () => {
      const t = (await bar.getByRole('status').innerText()).replace(/\s+/g, ' ');
      const m = /(\d+) \/ (\d+)( \(full\))?/.exec(t)!;
      return { used: Number(m[1]), cap: Number(m[2]), full: !!m[3], text: t };
    };
    const s0 = await supply();
    expect(s0.full).toBe(s0.used >= s0.cap);
    const probe0 = (await rtsProbe(page)).players[0]!.supply;
    expect([s0.used, s0.cap]).toEqual([probe0.used, probe0.cap]);
    // a wrong "full" would show here once the cap is raised: build the supply building and look again
    const hall = layout.find((e) => e.kind === 'building')!;
    await clickAtWorld(page, [hall.x, hall.y - 0.6]);
    await expect(cardButton(page, 'Train…')).toBeVisible();
    // every card cell on every page: disabled cells say why in plain words; no reason holds an internal word (X3, X4)
    const bad: string[] = [];
    const sweep = async (name: string) => {
      const cells = await readProbe<any, { id: string; label: string; reason: string | null }[]>(page, (p) => p.surfaceCard()?.cells ?? []);
      for (const c of cells) if (c.reason && (FORBIDDEN_VISIBLE.test(c.reason) || /[a-z]_[a-z]|::/.test(c.reason))) bad.push(`${name}: ${c.label}: ${c.reason}`);
      // a disabled button is described by a sentence that starts "Not available:" (X3)
      const disabled = await cardOf(page).getByRole('button').evaluateAll((els) =>
        els.filter((e) => (e as HTMLButtonElement).disabled).map((e) => [e.getAttribute('aria-label') ?? e.textContent ?? '', (e.getAttribute('aria-describedby') ?? '').split(' ').map((i) => document.getElementById(i)?.textContent ?? '').join(' ')]),
      );
      for (const [label, why] of disabled) if (!/Not available: \S/.test(why!)) bad.push(`${name}: the disabled button "${label}" does not say why (${why})`);
    };
    await sweep('hall root');
    await pointerClick(page, cardButton(page, 'Train…'));
    await sweep('hall train page');
    expect(await visibleText(page)).not.toMatch(FORBIDDEN_VISIBLE);
    await page.keyboard.press('Escape');
    const w = layout.find((e) => e.kind === 'unit')!;
    await clickAtWorld(page, [w.x, w.y - 0.5]);
    await sweep('worker root');
    await pointerClick(page, cardButton(page, 'Build…'));
    await sweep('worker build page');
    expect(await visibleText(page)).not.toMatch(FORBIDDEN_VISIBLE);
    expect(bad, 'card reasons that are not plain words').toEqual([]);
    // the entity list: "N of M hit points" never reads N above M; resource nodes "N of M left"
    await pointerClick(page, page.getByRole('group', { name: 'Panels' }).getByRole('button', { name: 'Units', exact: true }));
    const labels = await page.getByRole('listbox', { name: 'Entities' }).getByRole('option').evaluateAll((els) => els.map((e) => (e.textContent ?? '') + ' ' + (e.getAttribute('aria-label') ?? '')));
    for (const t of labels) for (const m of t.matchAll(/(\d+) of (\d+) (?:hit points|left)/g)) expect(Number(m[1]), t).toBeLessThanOrEqual(Number(m[2]));
    // the words the plan and the rulings quote
    await expect(page.getByText('Live Kiro: not verified', { exact: true })).toBeVisible();
    await expect(page.getByText('No Kiro gateway has returned a verified result, so every result is from the Local simulator.')).toBeVisible();
    await expect(page.getByText(/Start a skirmish on a 64 tile map/).first()).toBeVisible();
    await expect(page.getByText('Local simulator').first()).toBeVisible();
    await expect(page.getByText('Orders are final here, so there is no Undo.').or(page.getByText(/Orders are final/)).first()).toBeAttached();
    await pointerClick(page, page.getByRole('button', { name: 'Art Studio', exact: true }));
    await expect(page.getByRole('dialog', { name: 'Art Studio' })).toContainText('"AI generated (fal.ai)"');
    await page.keyboard.press('Escape');
    // the Reset dialog (R-m): it offers the export first
    await pointerClick(page, page.getByRole('button', { name: 'New skirmish', exact: true }).first());
    const confirm = page.getByRole('alertdialog', { name: 'New skirmish?' });
    await expect(confirm).toContainText('Export the journal first');
    await expect(confirm.getByRole('button', { name: 'Export journal first' })).toBeVisible();
    await page.keyboard.press('Escape');
    // after the supply cap is raised the "(full)" mark goes away: it was the state, not a constant
    await page.keyboard.press('Escape');
    await rtsStatusAfterBuild(page, label);
  });
}

/** Build the supply building and let it finish: "(full)" disappears when the cap is above the use. */
async function rtsStatusAfterBuild(page: Page, label: RtsLabel) {
  const bar = page.getByRole('region', { name: 'Resources and supply' });
  const supplyName = label === 'RealmCraft' ? 'Granary' : 'Conduit Spire';
  const layout = await startLayout(page);
  const w = layout.find((e) => e.kind === 'unit')!;
  await clickAtWorld(page, [w.x, w.y - 0.5]);
  const open = cardButton(page, 'Build…');
  if (await open.isVisible()) await pointerClick(page, open);
  await pointerClick(page, cardButton(page, new RegExp(`^Build ${supplyName}`)));
  const hall = layout.find((e) => e.kind === 'building')!;
  const spot = await findBuildSpot(page, [hall.x, hall.y], 9);
  await page.mouse.click(spot.x, spot.y);
  await expect.poll(async () => (await lastResult(page))?.ok).toBe(true);
  await setSpeedByClick(page, '4×');
  await expect(bar.getByRole('status')).not.toContainText('(full)', { timeout: 150_000 });
  const t = (await bar.getByRole('status').innerText()).replace(/\s+/g, ' ');
  const m = /(\d+) \/ (\d+)/.exec(t)!;
  expect(Number(m[1])).toBeLessThan(Number(m[2]));
}
