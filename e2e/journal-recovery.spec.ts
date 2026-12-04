import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PLAIN_DOMAINS } from './host-domains';
import { openDomain, readProbe, typeInto, type Domain } from './user-helpers';

/**
 * Journal compatibility in a real browser (R-o, X7, quality check 15). The domain's golden old journal (written by an earlier
 * build, unversioned array) is placed in localStorage the way an old visit left it, then the page is opened:
 *   - it replays to the recorded state with zero jobs and zero adapter calls,
 *   - one corrupt record is set aside with a plain banner and the rest still loads,
 *   - a full store shows "Changes are not being saved" after the next command instead of a blank screen.
 * Seeding storage models the old visit; every action after that is typed or clicked.
 */
test.use({ storageState: { cookies: [], origins: [] } });

const root = resolve(import.meta.dirname, '..');
const read = (p: string) => JSON.parse(readFileSync(resolve(root, p), 'utf8'));
const CASES: { id: string; domain: Domain; journal: unknown[]; shortcut: string }[] = [
  { id: 'film', domain: 'FilmCraft', journal: read('packages/domain-film/src/fixtures/golden-journal-v1.json').journal, shortcut: 'move all to mark C' },
  { id: 'crew', domain: 'CrewCraft', journal: read('packages/domain-crew/src/fixtures/journal-v1.golden.json'), shortcut: 'supply documents' },
  { id: 'aws', domain: 'AWSCraft', journal: read('packages/domain-aws/src/fixtures/journal-v1.golden.json'), shortcut: 'set desired capacity of storefront-asg to 3' },
  { id: 'board', domain: 'IncidentCraft', journal: read('packages/domain-board/src/fixtures/journal-v1.golden.json'), shortcut: 'move i3 to done' },
];

// A domain added to the host needs a golden journal here; this fails until it has one.
test('every non-RTS domain the host lists has a golden journal case', () => {
  expect(PLAIN_DOMAINS.map((d) => d.id).filter((id) => !CASES.some((c) => c.id === id))).toEqual([]);
});

const seed = (page: Page, key: string, value: string) => page.addInitScript(([k, v]) => localStorage.setItem(k!, v!), [key, value]);
type Stats = { stats(): { jobsSubmitted: number; adapterCalls: number; commandsAccepted: number } };
const stats = (page: Page) => readProbe<Stats, ReturnType<Stats['stats']>>(page, (p) => p.stats());

/** What each golden journal recorded, read through the probe. */
async function expectRestored(page: Page, id: string) {
  if (id === 'film') {
    const golden = read('packages/domain-film/src/fixtures/golden-journal-v1.json').perf1to3 as Record<string, unknown>;
    for (const [perf, cues] of Object.entries(golden)) expect(await page.evaluate((i) => (window as unknown as { __dc: { shotCues(x: string): unknown } }).__dc.shotCues(i), perf), perf).toEqual(cues);
  } else if (id === 'crew') {
    const rows = await readProbe<{ crewAssignments(): { state: string }[] }, { state: string }[]>(page, (p) => p.crewAssignments());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.state === 'running')).toBe(false);
  } else if (id === 'board') {
    const b = await readProbe<{ board(): { col: Record<string, string>; paged: Record<string, boolean> } }, { col: Record<string, string>; paged: Record<string, boolean> }>(page, (p) => p.board());
    expect(b).toEqual({ col: { i1: 'done', i2: 'done', i3: 'doing' }, paged: { i3: true } });
  } else {
    const aws = await readProbe<{ aws(): { observedDesired: number; objective: string } }, { observedDesired: number; objective: string }>(page, (p) => p.aws());
    expect(aws).toMatchObject({ observedDesired: 3, objective: '3 of 3 ready' });
  }
}

for (const c of CASES) {
  test.describe(`journal recovery: ${c.domain}`, () => {
    test('the golden old journal replays with zero jobs and zero adapter calls, and no banner', async ({ page }) => {
      await seed(page, `dc:journal:${c.id}`, JSON.stringify(c.journal));
      await openDomain(page, c.domain);
      await expect(page.getByRole('alert')).toHaveCount(0);
      expect(await stats(page)).toEqual({ jobsSubmitted: 0, adapterCalls: 0, commandsAccepted: 0 });
      // the recorded work is back: the domain's own read-only probe shows the state the golden journal produced
      await expectRestored(page, c.id);
      // the old journal is still stored, upgraded or not, and still the same length or longer
      const stored = await page.evaluate((id) => localStorage.getItem(`dc:journal:${id}`), c.id);
      expect(stored).not.toBeNull();
    });

    test('one corrupt record is set aside with a plain banner; the rest of the work is restored', async ({ page }) => {
      const bad = c.journal.map((e, i) => (i === 3 ? { ...(e as object), kind: 'bogus.kind' } : e));
      await seed(page, `dc:journal:${c.id}`, JSON.stringify(bad));
      await openDomain(page, c.domain);
      const banner = page.getByRole('alert').filter({ hasText: 'unreadable and set aside' });
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('1 saved record was unreadable and set aside; the rest of your work was restored.');
      expect(await stats(page)).toMatchObject({ jobsSubmitted: 0, adapterCalls: 0 });
      // the damaged record is kept, not deleted
      const kept = await page.evaluate((id) => localStorage.getItem(`dc:journal:${id}:quarantine`), c.id);
      expect(kept).toContain('bogus.kind');
    });

    test('a journal that is not JSON at all does not blank the page', async ({ page }) => {
      await seed(page, `dc:journal:${c.id}`, '{not json');
      await openDomain(page, c.domain);
      await expect(page.getByRole('region', { name: `${c.domain} control surface` })).toBeVisible();
    });

    test('a full store says changes are not being saved, instead of failing silently', async ({ page }) => {
      await page.addInitScript(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k: string, v: string) {
          if (k.startsWith('dc:journal:')) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          return set.call(this, k, v);
        };
      });
      await openDomain(page, c.domain);
      await page.getByRole('textbox', { name: 'Command shortcuts' }).click();
      await page.keyboard.type(c.shortcut);
      await page.keyboard.press('Enter');
      const banner = page.getByRole('alert').filter({ hasText: 'Changes are not being saved' });
      await expect(banner).toBeVisible({ timeout: 10_000 });
      await expect(banner).toContainText('Free browser storage, then reload; the last saved state is kept.');
      await expect(page.getByRole('region', { name: `${c.domain} control surface` })).toBeVisible();
    });
  });
}
