import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createMemoryStore, type JournalEvent } from '@directorcraft/core';
import { mkGame, playTo, startGame } from './runtime-testkit';
import { parseSave, importSave, saveText } from './save';
import { exportSave } from './save';
import { rulesetHash } from './sim';
import { getRuleset, type RulesetId } from './ruleset';

/**
 * Golden journals (R-o). One recorded game per ruleset, written by this build and committed. Every later build must load it and reach the
 * recorded hashes: the engine at the last tick, the authored state of the core, the full state with the ledger. A change to the rules,
 * the map generator or the journal format that alters an old game bumps the relevant version and keeps the old fixture (a new one is
 * added beside it), never silently re-pins this one.
 *
 * To record again (only for a deliberate, versioned change): `UPDATE_GOLDEN=1 npx vitest run packages/domain-rts/src/golden.test.ts`.
 */

const RULESETS: readonly RulesetId[] = ['rts-fantasy', 'rts-scifi'];
const END = 760;
const file = (id: RulesetId): string => new URL(`./testing/golden-${id}.json`, import.meta.url).pathname;

interface Fixture {
  readonly note: string;
  readonly ruleset: string;
  readonly rulesetHash: string;
  readonly journalVersion: number;
  readonly expect: { readonly tick: number; readonly engineHash: string; readonly authoredHash: string; readonly fullHash: string; readonly syncs: number; readonly snapshots: number; readonly orders: number };
  readonly journal: readonly JournalEvent[];
}

describe.each(RULESETS)('golden journal %s', (id) => {
  if (process.env.UPDATE_GOLDEN === '1') {
    it('records the fixture', () => {
      const g = mkGame(id);
      // a practice target (nobody commands the second side): the fixture does not depend on the AI
      startGame(g, { seed: 21, aiCount: 0 });
      playTo(g, END);
      const health = g.core.engineHealth()[0]!;
      const journal = g.core.probe.journal();
      const fx: Fixture = {
        note: 'Written by golden.test.ts with UPDATE_GOLDEN=1. A practice game (no AI) with orders: harvest, build, train, rally.',
        ruleset: id,
        rulesetHash: rulesetHash(getRuleset(id)),
        journalVersion: 3,
        expect: { tick: END, engineHash: g.rt.engineHash()!, authoredHash: g.core.probe.hash(), fullHash: g.core.probe.fullHash(), syncs: health.syncs, snapshots: health.snapshots, orders: journal.filter((e) => e.kind === 'command.accepted' && e.origin === 'sdk').length },
        journal,
      };
      writeFileSync(file(id), JSON.stringify(fx));
    });
  }

  const load = (): Fixture => JSON.parse(readFileSync(file(id), 'utf8')) as Fixture;
  const update = process.env.UPDATE_GOLDEN === '1';

  (update ? it.skip : it)('loads and replays to the recorded hashes with zero adapter calls and zero jobs', () => {
    const fx = load();
    const g = mkGame(id, createMemoryStore(fx.journal as JournalEvent[]));
    expect(g.rt.status()).toMatchObject({ kind: 'running', diverged: false, tick: fx.expect.tick });
    expect(g.rt.engineHash()).toBe(fx.expect.engineHash);
    expect(g.core.probe.hash()).toBe(fx.expect.authoredHash);
    expect(g.core.probe.fullHash()).toBe(fx.expect.fullHash);
    expect(g.core.engineHealth()[0]).toMatchObject({ status: 'ok', syncs: fx.expect.syncs, snapshots: fx.expect.snapshots, mismatches: [] });
    expect(g.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(g.spy.calls).toBe(0);
    expect(g.core.storageHealth().status).toBe('ok');
  });

  (update ? it.skip : it)('the recorded journal is what the fixture says it is: this ruleset, its rules data, orders stamped with a tick', () => {
    const fx = load();
    expect(fx.ruleset).toBe(id);
    expect(fx.rulesetHash).toBe(rulesetHash(getRuleset(id)));
    const orders = fx.journal.filter((e): e is Extract<JournalEvent, { kind: 'command.accepted' }> => e.kind === 'command.accepted' && e.origin === 'sdk');
    expect(orders).toHaveLength(fx.expect.orders);
    expect(orders.every((o) => typeof o.payload.tick === 'number')).toBe(true);
    // the last snapshot is before the last orders, so the reload exercises "snapshot, then re-apply orders, then fast-forward"
    const snapTick = Math.max(...fx.journal.filter((e): e is Extract<JournalEvent, { kind: 'command.accepted' }> => e.kind === 'command.accepted' && e.payload.capability === 'engine-snapshot').map((e) => (e.payload.args as { tick: number }).tick));
    expect(Math.max(...orders.map((o) => o.payload.tick!))).toBeGreaterThan(snapTick);
  });

  (update ? it.skip : it)('continues from the old journal: the same orders played on give the same game as playing it straight through', () => {
    const fx = load();
    const old = mkGame(id, createMemoryStore(fx.journal as JournalEvent[]));
    playTo(old, END + 200);
    const straight = mkGame(id);
    startGame(straight, { seed: 21, aiCount: 0 });
    playTo(straight, END + 200);
    expect(old.rt.engineHash()).toBe(straight.rt.engineHash());
    expect(old.core.probe.hash()).toBe(straight.core.probe.hash());
  });

  (update ? it.skip : it)('a save file of the fixture round-trips: export, parse, import into an empty store, same game', () => {
    const fx = load();
    const g = mkGame(id, createMemoryStore(fx.journal as JournalEvent[]));
    const text = saveText(exportSave(g.core, id, fx.rulesetHash));
    const parsed = parseSave(text, { rulesetId: id, rulesetHash: fx.rulesetHash });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const store = createMemoryStore();
    expect(importSave(store, parsed.save)).toEqual({ ok: true });
    expect(importSave(store, parsed.save).ok).toBe(false);
    const back = mkGame(id, store);
    expect(back.rt.engineHash()).toBe(fx.expect.engineHash);
    expect(back.core.probe.fullHash()).toBe(fx.expect.fullHash);
  });
});
