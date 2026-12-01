import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { readdirSync } from 'node:fs';
import { check, checkSource, evalBodies, isUserSpec } from './check-no-driving.mjs';

const repo = resolve(import.meta.dirname, '..');
const rules = (src, file = 'e2e/task-x.spec.ts') => checkSource(src, file).map((v) => v.rule);

describe('T-401: user-task specs do not drive the app through window.__dc or in-page scripts', () => {
  it('the real specs are clean', () => {
    expect(check(repo)).toEqual([]);
  });

  it('allows read-only probe reads, including selection()', () => {
    const src = [
      "const read = (page, f) => page.evaluate((s) => s, f.toString());",
      "expect(await read(page, (p) => p.selection())).toEqual([]);",
      "await page.evaluate(() => window.__dc.state().entities);",
      "await page.evaluate(() => document.documentElement.scrollWidth);",
    ].join('\n');
    expect(checkSource(src)).toEqual([]);
  });

  it('flags a probe that dispatches, selects, sets time or places', () => {
    for (const call of ['dispatch({})', 'select(["a"])', 'setTime(2)', 'seek(2)', 'place("C")', 'undo()', 'assignGroup(1)']) {
      expect(rules(`await page.evaluate(() => window.__dc.${call});`), call).toEqual(expect.arrayContaining([expect.stringContaining('__dc method that drives')]));
    }
    expect(rules('await read(page, (p) => p.setTime(2));')).toContain('probe helper calls a driving method');
  });

  it('flags in-page clicks, synthetic events, value writes and storage writes', () => {
    expect(rules("await page.evaluate(() => document.querySelector('button').click());")).toEqual([expect.stringContaining('in-page click')]);
    expect(rules("await page.evaluate(() => el.dispatchEvent(new MouseEvent('click')));")).toEqual(expect.arrayContaining([expect.stringContaining('dispatchEvent'), expect.stringContaining('synthetic DOM event')]));
    expect(rules("await page.evaluate(() => { input.value = 'x'; });")).toEqual([expect.stringContaining('value write')]);
    expect(rules("await page.evaluate(() => localStorage.setItem('k', 'v'));")).toEqual([expect.stringContaining('localStorage write')]);
    expect(rules("await page.evaluate(() => { window.__dc.x = 1; });")).toContain('evaluate: assignment to __dc');
  });

  it('flags test-id locators', () => {
    expect(rules("await page.getByTestId('x').click();")).toEqual([expect.stringContaining('getByTestId')]);
  });

  it('reports a line number and handles nested parentheses and strings', () => {
    const src = "a();\nawait page.evaluate(() => { const s = ')'; return f(g(1)) && window.__dc.dispatch(s); });";
    expect(evalBodies(src)).toHaveLength(1);
    expect(checkSource(src)[0]).toMatchObject({ line: 2 });
  });

  it('allows the window.print stub that headless Chromium needs', () => {
    const src = "await context.addInitScript(() => { (window).print = () => ((window).__printed = true); });";
    expect(checkSource(src)).toEqual([]);
  });

  it('keyboard-walk.spec.ts: no mouse and no locator actions, only page.keyboard', () => {
    const rulesFor = (src) => checkSource(src, 'e2e/keyboard-walk.spec.ts').map((v) => v.rule);
    expect(rulesFor('await page.keyboard.press("Enter"); await page.keyboard.type("x");')).toEqual([]);
    expect(rulesFor('await page.mouse.click(1, 2);')[0]).toContain('mouse input');
    expect(rulesFor("await page.getByRole('button').click();")).toEqual([expect.stringContaining('locator action')]);
    expect(rulesFor("await page.getByLabel('x').fill('y');")).toEqual([expect.stringContaining('locator action')]);
    expect(checkSource("await page.getByRole('button').click();", 'e2e/other.spec.ts')).toEqual([]);
  });

  it('R7: the RTS specs, their shared suite and the RTS keyboard, axe and window-size specs are all scanned', () => {
    const files = readdirSync(resolve(repo, 'e2e')).filter(isUserSpec);
    for (const f of ['task-rts-fantasy.spec.ts', 'task-rts-scifi.spec.ts', 'task-rts-shared.ts', 'first-run-rts.spec.ts', 'keyboard-walk-rts.spec.ts', 'a11y-rts.spec.ts', 'viewport-rts.spec.ts', 'rts-gates.spec.ts'])
      expect(files, f).toContain(f);
    // the older cross-cutting specs that use test ids on purpose, and config files, stay out
    for (const f of ['a11y.spec.ts', 'viewport.spec.ts', 'task-film.playwright.config.ts', 'user-helpers.ts']) expect(isUserSpec(f), f).toBe(false);
  });

  it('R7: RTS driving is caught: starting, building, training, resigning, advancing time, or a method on a probe result', () => {
    for (const call of ['start({})', 'build("granary")', 'train("serf")', 'research("x")', 'cast("sunflare")', 'resign()', 'advance(100)', 'fastForward(600)', 'tick()', 'speed(4)', 'save()', 'load({})']) {
      expect(rules(`await page.evaluate(() => window.__dc.${call});`), call).toEqual(expect.arrayContaining([expect.stringContaining('__dc method that drives')]));
      expect(rules(`await read(page, (p) => p.${call});`), `probe helper: ${call}`).toContain('probe helper calls a driving method');
    }
    expect(rules('await page.evaluate(() => window.__dc.rts().advance(10));')).toEqual(expect.arrayContaining([expect.stringContaining('__dc result method that drives')]));
    expect(rules("await page.evaluate(() => { window.__dc.rts().tick = 5; });")).toEqual([]); // a write to a returned copy is not driving the page
  });

  it('R7: the read-only RTS probe calls the specs use are allowed', () => {
    const src = [
      "await read(page, (p) => p.rts());",
      "await read(page, (p) => p.surfaceCamera());",
      "await read(page, (p) => p.surfaceCard());",
      "await read(page, (p) => p.surfaceAlerts());",
      "await read(page, (p) => p.selection());",
      "await read(page, (p) => p.placement());",
      "await read(page, (p) => p.armed());",
      "await read(page, (p) => p.last());",
      "await read(page, (p) => p.stats());",
      "await read(page, (p) => p.state().domain[p.domain()].snapshot.data);",
      "await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));",
    ].join('\n');
    expect(checkSource(src, 'e2e/task-rts-shared.ts')).toEqual([]);
  });

  it('R7: a storage-fault injection script is not driving; an in-page click or a storage write still is', () => {
    expect(checkSource("await page.addInitScript(() => { IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); }; });", 'e2e/task-rts-shared.ts')).toEqual([]);
    expect(rules("await page.addInitScript(() => { localStorage.setItem('dc:help-seen', '1'); });", 'e2e/task-rts-shared.ts')).toEqual([expect.stringContaining('localStorage write')]);
    expect(rules("await page.evaluate(() => document.querySelector('button').click());", 'e2e/keyboard-walk-rts.spec.ts')).toEqual(expect.arrayContaining([expect.stringContaining('in-page click')]));
  });

  it('R7: keyboard-walk-rts.spec.ts is keyboard only, like keyboard-walk.spec.ts', () => {
    const rulesFor = (src) => checkSource(src, 'e2e/keyboard-walk-rts.spec.ts').map((v) => v.rule);
    expect(rulesFor('await page.keyboard.press("Enter");')).toEqual([]);
    expect(rulesFor('await page.mouse.click(1, 2);')[0]).toContain('mouse input');
    expect(rulesFor("await page.getByRole('button', { name: 'x' }).click();")).toEqual([expect.stringContaining('locator action')]);
    expect(rulesFor("await page.getByRole('combobox').selectOption('Easy');")).toEqual([expect.stringContaining('locator action')]);
  });
});
