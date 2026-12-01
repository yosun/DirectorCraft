import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '@directorcraft/core';
import { MAX_SAVE_BYTES, MAX_SAVE_EVENTS, SAVE_FORMAT, SAVE_VERSION, importSave, parseSave, saveSizeProblem, saveText, exportSave } from './save';
import { mkGame, startGame } from './runtime-testkit';
import { rulesetHash } from './sim';
import { getRuleset } from './ruleset';
import { DOMAIN_REASONS } from './reasons-ui';

describe('save files', () => {
  const id = 'rts-scifi';
  const hash = rulesetHash(getRuleset(id));
  const expectation = { rulesetId: id, rulesetHash: hash };
  const make = () => {
    const g = mkGame(id);
    startGame(g, { aiCount: 0 });
    g.rt.stepTicks(45);
    return { g, text: g.rt.exportSave()! };
  };

  it('a save is the journal with a header, and loads into an empty store as the same game', () => {
    const { g, text } = make();
    const p = parseSave(text, expectation);
    expect(p).toMatchObject({ ok: true });
    if (!p.ok) return;
    expect(p.save).toMatchObject({ format: SAVE_FORMAT, version: SAVE_VERSION, domain: id, rulesetId: id, rulesetHash: hash });
    const store = createMemoryStore();
    expect(importSave(store, p.save)).toEqual({ ok: true });
    const back = mkGame(id, store);
    expect(back.rt.tick()).toBe(40);
    expect(back.rt.engineHash()).toBe(g.core.engine(id)!.recorded().find((m) => m.tick === 40)!.hash);
  });

  it('reads an older save version (versions only add) and refuses a newer one with a sentence', () => {
    const { text } = make();
    const raw = JSON.parse(text) as { version: number };
    expect(parseSave(JSON.stringify({ ...raw, version: 1 }), expectation).ok).toBe(true);
    const newer = parseSave(JSON.stringify({ ...raw, version: SAVE_VERSION + 1 }), expectation);
    expect(newer).toEqual({ ok: false, error: DOMAIN_REASONS['save-version'] });
  });

  it('never throws on a bad file: not json, another format, another ruleset, a damaged event', () => {
    const { text } = make();
    expect(parseSave('not json', expectation)).toEqual({ ok: false, error: DOMAIN_REASONS['bad-save'] });
    expect(parseSave('{"format":"something else"}', expectation)).toEqual({ ok: false, error: DOMAIN_REASONS['bad-save'] });
    expect(parseSave(text, { rulesetId: 'rts-fantasy', rulesetHash: hash })).toEqual({ ok: false, error: DOMAIN_REASONS['wrong-ruleset'] });
    const damaged = JSON.parse(text) as { events: unknown[] };
    damaged.events[3] = { seq: 'x' };
    const r = parseSave(JSON.stringify(damaged), expectation);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.startsWith(DOMAIN_REASONS['bad-save'])).toBe(true);
      expect(r.error).not.toMatch(/events|expected|received|Invalid|undefined|\.\d/); // no validator text
    }
  });

  it('size: an empty or oversize file is a sentence before anything is read, and parseSave applies the same limit', () => {
    expect(saveSizeProblem(0)).toBe('That file is empty.');
    expect(saveSizeProblem(MAX_SAVE_BYTES)).toBeNull();
    expect(saveSizeProblem(MAX_SAVE_BYTES + 1)).toMatch(/at most 64\.0 MB/);
    expect(parseSave('', expectation)).toEqual({ ok: false, error: 'That file is empty.' });
  });

  it('a hostile file with millions of bogus events is refused at once and does not exhaust the heap (F-06)', () => {
    const bomb = 5_000_000;
    const text = `{"format":"${SAVE_FORMAT}","version":1,"domain":"${id}","rulesetId":"${id}","rulesetHash":"${hash}","events":[${'{},'.repeat(bomb - 1)}{}]}`;
    expect(text.length).toBeLessThan(MAX_SAVE_BYTES);
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    const p = parseSave(text, expectation);
    const ms = performance.now() - t0;
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.error).toMatch(/at most 100,000/);
    expect(ms, 'a refusal, not a parse of every entry').toBeLessThan(5000);
    expect(process.memoryUsage().heapUsed - heapBefore, 'no per-entry issue objects').toBeLessThan(1.5 * 1024 ** 3);
  });

  it('a file under the cap whose first event is damaged is refused on that event, not after checking them all', () => {
    const { text } = make();
    const parsed = JSON.parse(text) as { events: unknown[] };
    parsed.events = [{ nope: 1 }, ...Array.from({ length: MAX_SAVE_EVENTS - 1 }, () => ({}))];
    const t0 = performance.now();
    const p = parseSave(JSON.stringify(parsed), expectation);
    expect(p.ok).toBe(false);
    expect(performance.now() - t0).toBeLessThan(3000);
  });

  it('a save made with different rules data loads with a warning, not an error', () => {
    const { text } = make();
    const p = parseSave(text, { rulesetId: id, rulesetHash: 'other' });
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.warning).toMatch(/different rules/);
  });

  it('refuses to merge into a store that already has a journal', () => {
    const { g, text } = make();
    const p = parseSave(text, expectation);
    if (!p.ok) throw new Error('parse');
    expect(importSave(g.store, p.save)).toEqual({ ok: false, error: DOMAIN_REASONS['game-running'] });
  });

  it('exportSave and saveText agree with the runtime export', () => {
    const { g, text } = make();
    expect(saveText(exportSave(g.core, id, hash))).toBe(text);
  });
});
