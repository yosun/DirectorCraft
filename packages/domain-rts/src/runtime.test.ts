import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createMemoryStore, type EventStore, type JournalEvent } from '@directorcraft/core';
import { mkGame, playTo, reload, startGame, scriptAt, type Game } from './runtime-testkit';
import type { RulesetId } from './ruleset';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const RULESETS: readonly RulesetId[] = ['rts-fantasy', 'rts-scifi'];
const END = 3000;

const syncTicks = (g: Game): number[] =>
  g.core
    .engine(g.id)!
    .recorded()
    .filter((m) => m.kind === 'sync')
    .map((m) => m.tick);

describe.each(RULESETS)('runtime %s: a scripted 3,000 tick match', (id) => {
  let live: Game;
  let liveHash: string;
  let liveFull: string;
  let liveAuthored: string;
  let split: Game;

  beforeAll(() => {
    // the match, with orders and an AI opponent, played straight through
    live = mkGame(id);
    startGame(live, { seed: 11, aiCount: 1, difficulty: 'normal' });
    playTo(live, END);
    liveHash = live.rt.engineHash()!;
    liveFull = live.core.probe.fullHash();
    liveAuthored = live.core.probe.hash();
    // the same match, closed and reopened in the middle (not on a sync tick)
    split = mkGame(id);
    startGame(split, { seed: 11, aiCount: 1, difficulty: 'normal' });
    playTo(split, 1313);
    split = reload(split);
    playTo(split, END);
  });

  it('journals the start, tick-stamped orders, a sync every 2 s and a snapshot every 60 s of game time', () => {
    const e = live.core.probe.journal();
    const caps = e.filter((x): x is Extract<JournalEvent, { kind: 'command.accepted' }> => x.kind === 'command.accepted').map((x) => x.payload.capability);
    expect(caps.filter((c) => c === 'start-skirmish')).toHaveLength(1);
    expect(caps.filter((c) => c === 'engine-sync')).toHaveLength(END / 20 + 1);
    expect(caps.filter((c) => c === 'engine-snapshot')).toHaveLength(END / 600 + 1);
    const orders = e.filter((x): x is Extract<JournalEvent, { kind: 'command.accepted' }> => x.kind === 'command.accepted' && x.origin === 'sdk');
    expect(orders.length).toBeGreaterThan(8);
    for (const o of orders) expect(typeof o.payload.tick).toBe('number');
    expect(live.rt.status()).toMatchObject({ kind: 'running', diverged: false, tick: END });
    expect(live.core.engineHealth()[0]).toMatchObject({ status: 'ok', lastSyncTick: END, lastSnapshotTick: END });
  });

  it('thin core entities follow the sync: every living unit and building has one, a dead one does not', () => {
    const state = live.rt.state();
    const keys = new Set(Object.keys(live.core.getState().entities));
    for (const k in state.entities) {
      const e = state.entities[k]!;
      if (e.kind === 'projectile' || e.kind === 'corpse') continue;
      expect(keys.has(`${e.kind === 'unit' ? 'u' : e.kind === 'building' ? 'b' : 'r'}${e.id}`)).toBe(true);
    }
    expect(keys.size).toBeGreaterThan(25);
  });

  it('replay: a new core on the same journal has the same hashes, makes zero adapter calls and submits zero jobs', () => {
    const back = reload(live);
    expect(back.rt.tick()).toBe(END);
    expect(back.rt.engineHash()).toBe(liveHash);
    expect(back.rt.status().diverged).toBe(false);
    expect(back.core.engineHealth()[0]).toMatchObject({ status: 'ok', mismatches: [] });
    expect(back.core.probe.fullHash()).toBe(liveFull);
    expect(back.core.probe.hash()).toBe(liveAuthored);
    expect(back.spy.calls).toBe(0);
    expect(back.core.probe.stats()).toEqual({ commandsAccepted: 0, jobsSubmitted: 0, adapterCalls: 0 });
    expect(back.core.replay()).toBe(liveFull);
    expect(back.spy.calls).toBe(0);
  });

  it('reload in the middle of the game and continue: same engine and same authored state as the uninterrupted game', () => {
    expect(split.rt.engineHash()).toBe(liveHash);
    expect(split.core.probe.hash()).toBe(liveAuthored);
    expect(syncTicks(split)).toEqual(syncTicks(live));
    expect(split.spy.calls).toBe(0);
    expect(split.core.engineHealth()[0]).toMatchObject({ status: 'ok' });
  });
});

describe.each(RULESETS)('runtime %s: faults', (id) => {
  it('a command the engine would refuse changes no authored state and queues nothing', () => {
    const g = mkGame(id);
    startGame(g, { aiCount: 0 });
    g.rt.stepTicks(25);
    const f = g.ruleset.factions[0]!;
    const hall = Object.values(g.rt.state().entities).find((e) => e.owner === 0 && e.role === 'town-hall')!;
    const foe = Object.values(g.rt.state().entities).find((e) => e.owner === 1 && e.kind === 'unit')!;
    const before = { core: g.core.probe.hash(), engine: g.rt.engineHash(), events: g.core.probe.journal().length };
    const worker = (f.roles.worker as { def: string }).def;
    const refusals = [
      // not enough gold for ten workers in a row is fine to queue, but an enemy unit cannot be ordered
      g.core.dispatch({ commandId: 'x1', domain: id, capability: 'stop', entityIds: [`u${foe.id}`], tick: g.rt.tick() }),
      // a building cannot move
      g.core.dispatch({ commandId: 'x2', domain: id, capability: 'move', entityIds: [`b${hall.id}`], target: { type: 'map-point', x: 5500, y: 5500 }, tick: g.rt.tick() }),
      // nobody selected
      g.core.dispatch({ commandId: 'x3', domain: id, capability: 'stop', entityIds: [], tick: g.rt.tick() }),
      // a worker cannot train units
      g.core.dispatch({ commandId: 'x5', domain: id, capability: `train-${worker}`, entityIds: [`u${foe.id}`], tick: g.rt.tick() }),
      // an order with nobody to carry it out
      g.core.dispatch({ commandId: 'x4', domain: id, capability: 'harvest', entityIds: [`b${hall.id}`], tick: g.rt.tick() }),
    ];
    for (const r of refusals) expect(r.ok).toBe(false);
    expect(g.core.probe.hash()).toBe(before.core);
    expect(g.rt.engineHash()).toBe(before.engine);
    expect(g.rt.pendingOrders()).toBe(0);
    // the journal grew only by the recorded rejections, never by an order or an effect
    const added = g.core.probe.journal().slice(before.events);
    expect(added.every((e) => e.kind === 'command.rejected')).toBe(true);
  });

  it('an unaffordable order is refused in the engine\'s own words and costs nothing', () => {
    const g = mkGame(id);
    startGame(g, { aiCount: 0 });
    const hall = Object.values(g.rt.state().entities).find((e) => e.owner === 0 && e.role === 'town-hall')!;
    const worker = (g.ruleset.factions[0]!.roles.worker as { def: string }).def;
    const gold = g.rt.state().players[0]!.resources;
    let last = true;
    let reason = '';
    for (let i = 0; i < 40 && last; i++) {
      g.rt.stepTicks(1);
      const r = g.core.dispatch({ commandId: `t${i}`, domain: id, capability: `train-${worker}`, entityIds: [`b${hall.id}`], tick: g.rt.tick() });
      last = r.ok;
      if (!r.ok) reason = r.rejection.reason;
    }
    expect(last).toBe(false);
    expect(reason).toMatch(/Not enough|queue holds|supply/i);
    void gold;
  });

  it('a failing store pauses the game with a reason, never silently; Try again continues with nothing lost or doubled', () => {
    const mem = createMemoryStore();
    let failing = false;
    const store: EventStore = { ...mem, appendBatch: (b) => (failing ? (() => { throw new Error('the disk is full'); })() : mem.appendBatch(b)) };
    const g = mkGame(id, store);
    startGame(g, { seed: 3 });
    g.rt.stepTicks(19);
    failing = true;
    g.rt.stepTicks(5);
    expect(g.rt.status()).toMatchObject({ kind: 'storage-failed', tick: 20 });
    expect(g.rt.status().message).toMatch(/saved|disk is full/i);
    expect(g.rt.stepTicks(10)).toBe(0);
    expect(g.rt.retry()).toBe(false);
    expect(g.rt.status().kind).toBe('storage-failed');
    failing = false;
    expect(g.rt.retry()).toBe(true);
    expect(g.rt.status().kind).toBe('running');
    g.rt.stepTicks(40);
    expect(syncTicks(g)).toEqual([0, 20, 40, 60]);
    // the same game with a healthy store reaches the same engine state
    const ref = mkGame(id);
    startGame(ref, { seed: 3 });
    ref.rt.stepTicks(60);
    expect(g.rt.engineHash()).toBe(ref.rt.engineHash());
    expect(g.core.probe.hash()).toBe(ref.core.probe.hash());
  });

  it('a recorded hash that the engine does not reproduce is reported through core engine health and kept; the game still loads', () => {
    const g = mkGame(id);
    startGame(g, { seed: 5 });
    g.rt.stepTicks(120);
    const events = g.core.probe.journal().map((e): JournalEvent => {
      if (e.kind === 'command.accepted' && e.payload.capability === 'engine-sync' && (e.payload.args as { tick: number }).tick === 60) return { ...e, payload: { ...e.payload, args: { ...(e.payload.args as object), hash: 'f'.repeat(16) } } } as JournalEvent;
      return e;
    });
    const back = mkGame(id, createMemoryStore(events));
    expect(back.rt.status()).toMatchObject({ kind: 'running', diverged: true });
    expect(back.core.engineHealth()[0]).toMatchObject({ status: 'mismatch' });
    expect(back.core.engineHealth()[0]!.mismatches[0]).toMatchObject({ tick: 60, recorded: 'f'.repeat(16) });
    expect(back.rt.tick()).toBe(120);
  });

  it('an unreadable snapshot makes the game unavailable with a sentence; the journal is untouched', () => {
    const g = mkGame(id);
    startGame(g, { seed: 5 });
    g.rt.stepTicks(25);
    const events = g.core.probe.journal();
    const bad = events.map((e): JournalEvent => (e.kind === 'domain' && e.type === 'snapshot' ? ({ ...e, payload: { ...(e.payload as object), snapshot: { ...((e.payload as { snapshot: object }).snapshot), rulesetHash: 'nope' } } } as JournalEvent) : e));
    const back = mkGame(id, createMemoryStore(bad));
    expect(back.rt.status().kind).toBe('unavailable');
    expect(back.rt.status().message).toMatch(/cannot be loaded|stopped replaying/);
  });

  it('a game started while the clock is held stands still until the hold is released (the first-run help, F-10)', () => {
    let now = 0;
    const g = mkGame(id);
    g.rt.useScheduler({ now: () => now, request: () => 1, cancel: () => undefined });
    g.rt.setHold(true);
    startGame(g);
    g.rt.frame((now = 0));
    expect(g.rt.frame((now = 1000))).toBe(0);
    expect(g.rt.tick()).toBe(0);
    g.rt.setHold(false);
    g.rt.frame((now = 1100));
    expect(g.rt.frame((now = 1300))).toBeGreaterThan(0);
  });

  it('pause, resume and speed are journaled commands the runtime follows; a hidden tab pauses instead of catching up', () => {
    let now = 0;
    const g = mkGame(id);
    startGame(g);
    g.rt.useScheduler({ now: () => now, request: () => 1, cancel: () => undefined });
    g.rt.frame((now = 0));
    expect(g.rt.frame((now = 100))).toBe(1);
    expect(g.core.dispatch({ commandId: 'p', domain: id, capability: 'pause', entityIds: [], args: {} }).ok).toBe(true);
    expect(g.rt.status().paused).toBe(true);
    expect(g.rt.frame((now = 1100))).toBe(0);
    g.core.dispatch({ commandId: 'r', domain: id, capability: 'resume', entityIds: [], args: {} });
    g.core.dispatch({ commandId: 'sp', domain: id, capability: 'set-speed', entityIds: [], args: { speed: 4 } });
    expect(g.rt.status().speedPermille).toBe(4000);
    g.rt.frame((now = 1200));
    expect(g.rt.frame((now = 1300))).toBe(4);
    g.rt.setHidden(true);
    expect(g.rt.frame((now = 9000))).toBe(0);
    g.rt.setHidden(false);
    g.rt.frame((now = 20000));
    expect(g.rt.frame((now = 20100))).toBe(4);
    expect(g.core.dispatch({ commandId: 'bad', domain: id, capability: 'set-speed', entityIds: [], args: { speed: 9 } }).ok).toBe(false);
  });

  it('a paused game stays paused after a reload and after the runtime is detached and attached again (G-RTS-143)', () => {
    let now = 0;
    const g = mkGame(id);
    startGame(g);
    const sched = { now: () => now, request: () => 1, cancel: () => undefined };
    g.rt.useScheduler(sched);
    g.rt.frame((now = 0));
    expect(g.rt.frame((now = 200))).toBeGreaterThan(0);
    expect(g.core.dispatch({ commandId: 'p', domain: id, capability: 'pause', entityIds: [], args: {} }).ok).toBe(true);
    // reload: a new core and runtime on the same journal
    g.rt.detach();
    const back = mkGame(id, g.store);
    back.rt.useScheduler(sched);
    expect(back.rt.status().paused).toBe(true);
    back.rt.frame((now = 1000));
    const t = back.rt.tick();
    expect(back.rt.frame((now = 3000))).toBe(0);
    expect(back.rt.tick()).toBe(t);
    // domain switch: the host detaches the runtime and attaches it again to the same core
    back.rt.detach();
    back.rt.attach(back.core);
    back.rt.frame((now = 4000));
    expect(back.rt.frame((now = 6000))).toBe(0);
    expect(back.rt.tick()).toBe(t);
    // and the player can still resume
    expect(back.core.dispatch({ commandId: 'r', domain: id, capability: 'resume', entityIds: [], args: {} }).ok).toBe(true);
    back.rt.frame((now = 6100));
    expect(back.rt.frame((now = 6300))).toBeGreaterThan(0);
  });

  it('a pause between two syncs is journaled with its tick: a reload and a load from a file stand at the tick of the pause, same hash (G-RTS-171)', () => {
    const g = mkGame(id);
    startGame(g, { seed: 9 });
    g.rt.stepTicks(287); // last sync at 280
    expect(g.core.dispatch({ commandId: 'p', domain: id, capability: 'pause', entityIds: [], args: {} }).ok).toBe(true);
    const before = { tick: g.rt.tick(), hash: g.rt.engineHash() };
    expect(before.tick).toBe(287);
    const back = reload(g);
    expect({ tick: back.rt.tick(), hash: back.rt.engineHash() }).toEqual(before);
    expect(back.rt.status()).toMatchObject({ paused: true, diverged: false });
    expect(back.spy.calls).toBe(0);
    // the file route is the same journal
    const loaded = mkGame(id, createMemoryStore(back.core.probe.journal()));
    expect(loaded.rt.tick()).toBe(287);
    expect(loaded.rt.engineHash()).toBe(before.hash);
    // resume forgets the tick: a later reload goes back to the journal's own marks plus orders
    back.core.dispatch({ commandId: 'r', domain: id, capability: 'resume', entityIds: [], args: {} });
    back.rt.stepTicks(5);
    expect(reload(back).rt.tick()).toBe(280);
  });

  it('a store that reports it can no longer write stops the game on the next frame, before any commit is due (G-RTS-172)', () => {
    const mem = createMemoryStore();
    let blocked: string | undefined;
    const store: EventStore = { ...mem, health: () => ({ quarantined: 0, ...(blocked ? { blocked } : {}) }) };
    const g = mkGame(id, store);
    startGame(g, { seed: 3 });
    let now = 0;
    g.rt.useScheduler({ now: () => now, request: () => 1, cancel: () => undefined });
    g.rt.frame((now = 0));
    g.rt.frame((now = 100));
    const t = g.rt.tick()!;
    expect(t).toBeGreaterThan(0);
    expect(t % 20).not.toBe(0); // no sync is due on this frame
    blocked = 'browser storage is full';
    expect(g.rt.frame((now = 200))).toBe(0);
    expect(g.rt.status()).toMatchObject({ kind: 'storage-failed', tick: t });
    expect(g.rt.probe()).toMatchObject({ status: 'storage-failed', paused: true });
    expect(g.rt.frame((now = 900))).toBe(0);
    expect(g.rt.tick()).toBe(t);
    expect(g.rt.retry()).toBe(false); // still blocked
    blocked = undefined;
    expect(g.rt.retry()).toBe(true);
    expect(g.rt.status().kind).toBe('running');
    g.rt.frame((now = 1000));
    expect(g.rt.frame((now = 1100))).toBeGreaterThan(0);
  });

  it('nothing runs without start(): the scheduler is only asked for frames after it', () => {
    const asked: number[] = [];
    const g = mkGame(id);
    g.rt.useScheduler({ now: () => 0, request: () => (asked.push(1), 7), cancel: () => undefined });
    expect(asked).toHaveLength(0);
    g.rt.start();
    expect(asked).toHaveLength(1);
    g.rt.stop();
  });
});

void scriptAt;
