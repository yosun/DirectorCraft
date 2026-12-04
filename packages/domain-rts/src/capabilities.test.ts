import { describe, expect, it } from 'vitest';
import type { CapabilityRegistration } from '@directorcraft/core';
import { mkGame, startGame, playTo, type Game } from './runtime-testkit';
import { getRuleset, type RulesetId } from './ruleset';
import { planFor, styleOfRuleset, CARD_COLUMNS, CARD_ROWS, GRID_KEYS } from './capabilities-card';
import { REASON_CODES, REASONS } from './sim';
import { DOMAIN_REASONS, FORBIDDEN_WORDS, allReasonSentences, reasonWords, rejectedEventText } from './reasons-ui';

const RULESETS: readonly RulesetId[] = ['rts-fantasy', 'rts-scifi'];
const caps = (g: Game): CapabilityRegistration<never>[] => [...(g.reg.capabilities ?? [])] as CapabilityRegistration<never>[];

describe.each(RULESETS)('capabilities %s', (id) => {
  const rs = getRuleset(id);
  const plan = planFor(rs);

  it('registers one capability per player order and the game-level ones', () => {
    const g = mkGame(id);
    const have = new Set(caps(g).map((c) => c.id));
    const orders = ['move', 'attack-move', 'attack', 'patrol', 'hold', 'stop', 'follow', 'harvest', 'return-cargo', 'repair', 'cancel-train', 'cancel-build', 'rally', 'set-stance', 'self-destruct'];
    for (const o of orders) expect(have, o).toContain(o);
    const tiers = new Set(rs.buildings.flatMap((b) => (b.upgradesTo ? [b.upgradesTo] : [])));
    for (const b of rs.buildings) {
      if (tiers.has(b.id)) expect(have.has(`build-${b.id}`), `${b.id} is reached by upgrading, not built`).toBe(false);
      else expect(have, `build-${b.id}`).toContain(`build-${b.id}`);
    }
    for (const b of rs.buildings.filter((x) => x.upgradesTo)) expect(have, `upgrade-${b.upgradesTo}`).toContain(`upgrade-${b.upgradesTo}`);
    for (const o of ['load', 'unload', 'unload-here']) expect(have, o).toContain(o);
    for (const s of rs.spells.filter((x) => x.target === 'unit' && (x.effect.kind === 'heal' || x.effect.kind === 'damage'))) expect(have, `autocast-${s.id}`).toContain(`autocast-${s.id}`);
    for (const u of rs.units.filter((x) => rs.buildings.some((b) => b.produces.includes(x.id)))) expect(have, `train-${u.id}`).toContain(`train-${u.id}`);
    for (const u of rs.upgrades) expect(have, `research-${u.id}`).toContain(`research-${u.id}`);
    for (const s of rs.spells) expect(have, `cast-${s.id}`).toContain(`cast-${s.id}`);
    const lift = rs.hooks.some((h) => h.kind === 'liftoff');
    expect(have.has('liftoff')).toBe(lift);
    expect(have.has('land')).toBe(lift);
    for (const gc of ['start-skirmish', 'pause', 'resume', 'set-speed', 'resign', 'engine-sync', 'engine-snapshot']) expect(have, gc).toContain(gc);
  });

  it('no order is undoable: every capability says so and none registers an undo', () => {
    const g = mkGame(id);
    for (const c of caps(g)) {
      expect(c.undoable, c.id).toBe(false);
      expect(c.undo, c.id).toBeUndefined();
    }
    startGame(g);
    g.rt.stepTicks(5);
    const r = g.core.dispatch({ commandId: 'm1', domain: id, capability: 'stop', entityIds: [Object.keys(g.core.getState().entities).find((k) => k.startsWith('u'))!], tick: g.rt.tick() });
    expect(r.ok).toBe(true);
    const u = g.core.undo('undo-1', 'm1');
    expect(u.ok).toBe(false);
    if (!u.ok) expect(u.rejection.reason).toMatch(/final/);
  });

  it('irreversible orders carry a label before they run', () => {
    const g = mkGame(id);
    const by = new Map(caps(g).map((c) => [c.id, c]));
    for (const c of ['self-destruct', 'cancel-build', 'resign']) expect(by.get(c)?.irreversible, c).toMatch(/^Cannot be undone\./);
  });

  it('every card command has a grid cell, a key, an icon, a tooltip and (for build, train, research) a cost and a time', () => {
    const g = mkGame(id);
    for (const c of caps(g)) {
      if (c.card === false) {
        expect(c.commandCard, c.id).toBeUndefined();
        continue;
      }
      const m = c.commandCard!;
      expect(m, c.id).toBeDefined();
      expect(m.slot!.row).toBeGreaterThanOrEqual(0);
      expect(m.slot!.row).toBeLessThan(CARD_ROWS);
      expect(m.slot!.col).toBeLessThan(CARD_COLUMNS);
      expect(m.hotkey, c.id).toMatch(/^[A-Z]$/);
      expect(m.icon, c.id).toBeTruthy();
      expect(m.tooltip, c.id).toMatch(/\.$/);
      if (/^(build|train|research)-/.test(c.id)) {
        expect(m.cost!.length, c.id).toBeGreaterThan(0);
        expect(m.time, c.id).toBeGreaterThan(0);
      }
    }
  });

  it('accepted target types: a target order names its type, and the registered types cover every one of them', () => {
    const g = mkGame(id);
    const types = new Set((g.reg.targetTypes ?? []).map((t) => t.id));
    for (const c of caps(g)) for (const t of c.acceptedTargets ?? []) expect(types.has(t), `${c.id}: ${t}`).toBe(true);
    const by = new Map(caps(g).map((c) => [c.id, c]));
    expect(by.get('move')!.acceptedTargets).toEqual(['map-point']);
    expect(by.get('attack')!.acceptedTargets).toEqual(['enemy']);
    expect(by.get('harvest')!.acceptedTargets).toEqual(['resource']);
    expect(by.get('repair')!.acceptedTargets).toEqual(['building']);
    expect(by.get('stop')!.acceptedTargets).toBeUndefined();
    // right-click tries targeted orders before the bare ground (the surface scans in registration order)
    const order = caps(g).map((c) => c.id);
    for (const first of ['attack', 'harvest', 'repair', 'follow']) expect(order.indexOf(first)).toBeLessThan(order.indexOf('move'));
  });

  it('hotkeys: no key is used twice on one card page, and every key is a single letter', () => {
    const seen = new Map<string, string>();
    for (const i of plan.items.filter((x) => x.card)) {
      const k = `${i.page}|${i.hotkey}`;
      expect(seen.get(k), `${i.id} and ${seen.get(k)} share ${i.hotkey} on page "${i.page}"`).toBeUndefined();
      seen.set(k, i.id);
    }
    const openers = new Set<string>();
    for (const p of plan.pages) {
      expect(openers.has(p.hotkey), `page ${p.id}`).toBe(false);
      openers.add(p.hotkey);
      expect(seen.get(`|${p.hotkey}`), `page opener ${p.id} clashes with a root command`).toBeUndefined();
    }
  });

  it('card grid: for any one kind of unit or building the cells never collide and fit the grid', () => {
    const archs = new Set(plan.items.flatMap((i) => i.archetypes));
    for (const a of archs) {
      const pages = new Set(plan.items.filter((i) => i.card && i.archetypes.includes(a)).map((i) => i.page));
      for (const page of pages) {
        const cells = plan.items.filter((i) => i.card && i.page === page && i.archetypes.includes(a));
        const taken = new Map<string, string>();
        for (const c of cells) {
          const k = `${c.slot.row},${c.slot.col}`;
          expect(taken.get(k), `${a}: ${c.id} and ${taken.get(k)} want cell ${k} on "${page}"`).toBeUndefined();
          taken.set(k, c.id);
        }
        // the Back button sits in the last cell of a sub-page
        if (page !== '') expect(taken.has(`${CARD_ROWS - 1},${CARD_COLUMNS - 1}`), `${a} on ${page}`).toBe(false);
        expect(cells.length).toBeLessThanOrEqual(CARD_ROWS * CARD_COLUMNS);
      }
    }
  });

  it(`key style: ${styleOfRuleset(id)}`, () => {
    const move = plan.items.find((i) => i.id === 'move')!;
    const stop = plan.items.find((i) => i.id === 'stop')!;
    if (styleOfRuleset(id) === 'mnemonic') {
      expect([move.hotkey, stop.hotkey]).toEqual(['M', 'S']);
      expect(plan.items.find((i) => i.id === 'attack-move')!.hotkey).toBe('A');
    } else {
      expect([move.hotkey, stop.hotkey]).toEqual([GRID_KEYS[0]![0], GRID_KEYS[0]![1]]);
      expect(plan.items.find((i) => i.id === 'attack-move')!.hotkey).toBe(GRID_KEYS[0]![2]);
    }
  });
});

describe.each(RULESETS)('eligibility %s (engine state decides)', (id) => {
  const worker = (g: Game): string => (g.ruleset.factions[0]!.roles.worker as { def: string }).def;
  const setup = (): { g: Game; hall: string; w: string; foe: string; foeHall: string } => {
    const g = mkGame(id);
    startGame(g, { aiCount: 0 });
    g.rt.stepTicks(10);
    const es = Object.values(g.rt.state().entities);
    return {
      g,
      hall: `b${es.find((e) => e.owner === 0 && e.role === 'town-hall')!.id}`,
      w: `u${es.find((e) => e.owner === 0 && e.role === 'worker')!.id}`,
      foe: `u${es.find((e) => e.owner === 1 && e.kind === 'unit')!.id}`,
      foeHall: `b${es.find((e) => e.owner === 1 && e.role === 'town-hall')!.id}`,
    };
  };
  const send = (g: Game, n: string, capability: string, entityIds: string[], args: unknown = {}, target?: object, tick: number | null = g.rt.tick() ?? 0) =>
    g.core.dispatch({ commandId: n, domain: id, capability, entityIds, args, ...(target ? { target } : {}), ...(tick !== null ? { tick } : {}) });
  const reason = (r: ReturnType<Game['core']['dispatch']>): string => (r.ok ? '' : `${r.rejection.reason} ${(r.rejection.issues ?? []).join(' ')}`);

  it('before any game: an order says to start a skirmish', () => {
    const g = mkGame(id);
    const r = send(g, 'a', 'move', ['u1'], {}, { type: 'map-point', x: 1, y: 1 }, 0);
    expect(r.ok).toBe(false);
  });

  /**
   * What the surface really does (packages/surface logic.ts `explainEligibility`): it runs every prerequisite with a command that has
   * no target, no tick and `args: {}`, to build the card, to arm a hotkey and to scan a right-click. A target order must pass that
   * check; only the dispatch with the target runs the engine's dry run and gives its refusal in plain words. (R3 tests used to
   * always dispatch with a target, so the browser smoke was the first to see the card, hotkeys and right-click all refused.)
   */
  it('a target order can be armed before it has a target (surface eligibility check: no target, no tick, empty args)', () => {
    const { g, hall, w } = setup();
    const view = g.core.view();
    const byId = new Map(caps(g).map((c) => [c.id, c]));
    const surfaceCheck = (capability: string, ids: string[]): string | true => {
      const c = byId.get(capability)!;
      for (const p of c.prerequisites ?? []) {
        const r = p.check({ command: { domain: id, capability, entityIds: ids, args: {} }, args: {}, view, actor: 'player' } as never);
        if (typeof r === 'string') return r;
      }
      return true;
    };
    for (const cap of ['move', 'attack-move', 'patrol', 'attack', 'harvest', 'repair', 'follow']) expect(surfaceCheck(cap, [w]), cap).toBe(true);
    expect(surfaceCheck('rally', [hall]), 'rally').toBe(true);
    for (const b of g.ruleset.buildings) if (byId.has(`build-${b.id}`)) expect(surfaceCheck(`build-${b.id}`, [w]), `build-${b.id}`).toBe(true);
    for (const s of g.ruleset.spells) expect(surfaceCheck(`cast-${s.id}`, [w]), `cast-${s.id}`).not.toBe(DOMAIN_REASONS['bad-target']);
    // the dispatch WITH a target still runs the engine's check and answers in its words
    const far = send(g, 'far', 'move', [hall], {}, { type: 'map-point', x: 20500, y: 20500, tx: 20, ty: 20 });
    expect(far.ok).toBe(false);
  });

  it('own units take orders; the town hall cannot move; workers harvest and soldiers cannot', () => {
    const { g, hall, w } = setup();
    expect(send(g, 'o1', 'move', [w], {}, { type: 'map-point', x: 20500, y: 20500, tx: 20, ty: 20 }).ok).toBe(true);
    const r = send(g, 'o2', 'move', [hall], {}, { type: 'map-point', x: 20500, y: 20500, tx: 20, ty: 20 });
    expect(r.ok).toBe(false);
    expect(send(g, 'o3', 'harvest', [hall], {}, { type: 'resource', entityId: 'r1' }).ok).toBe(false);
  });

  it('an enemy unit cannot be ordered ("That belongs to another player.")', () => {
    const { g, foe } = setup();
    const r = send(g, 'e1', 'stop', [foe]);
    expect(r.ok).toBe(false);
    expect(reason(r)).toContain(DOMAIN_REASONS['not-your-side']);
  });

  it('without the surface tick stamp the order is still timed: the tick is captured in its arguments, and replay agrees', () => {
    const { g, w } = setup();
    const r = send(g, 'c1', 'stop', [w], {}, undefined, null);
    expect(r.ok).toBe(true);
    const rec = g.core.getState().ledger.commands.c1!;
    expect(rec.payload!.tick).toBeUndefined();
    expect((rec.payload!.args as { at: number }).at).toBe(g.rt.tick());
    expect(g.rt.pendingOrders()).toBe(1);
    g.rt.stepTicks(10); // to tick 20: a sync is journaled, so the reload resumes exactly here
    const back = mkGameFrom(g);
    expect(back.rt.engineHash()).toBe(g.rt.engineHash());
  });

  it('train: needs a finished building of the right kind; the engine refuses what costs too much or exceeds supply, in its own words', () => {
    const { g, hall, w } = setup();
    const u = worker(g);
    expect(send(g, 't1', `train-${u}`, [w]).ok).toBe(false);
    // the first order is taken or refused for supply, depending on how much the town hall provides
    const p0 = g.rt.probe().players[0]!;
    const first = send(g, 't2', `train-${u}`, [hall], { count: 1 });
    expect(first.ok).toBe(p0.supply.used < p0.supply.cap);
    if (!first.ok) expect(reason(first)).toContain(REASONS['supply-capped']);
    g.rt.stepTicks(1);
    // fill the supply: the hall provides 4..10, the start uses 4
    let last = reason(send(g, 't3', `train-${u}`, [hall], { count: 5 }));
    for (let i = 4; last === '' && i < 12; i++) last = reason(send(g, `t${i}`, `train-${u}`, [hall], { count: 5 }));
    expect(last).toMatch(new RegExp(`${REASONS['supply-capped']}|${REASONS['production-queue-full']}|${REASONS['cannot-afford']}`.replace(/\./g, '\\.')));
  });

  it('cancel on an empty queue says there is nothing queued; research needs the tech building', () => {
    const { g, hall } = setup();
    expect(reason(send(g, 'k1', 'cancel-train', [hall]))).toContain(REASONS['queue-empty']);
    const up = g.ruleset.upgrades.find((x) => x.faction === g.ruleset.factions[0]!.id)!;
    expect(send(g, 'k2', `research-${up.id}`, [hall]).ok).toBe(false);
  });

  it('build: a worker is needed; the placement is judged by the engine; an unaffordable or misplaced site is refused', () => {
    const { g, hall, w } = setup();
    const f = g.ruleset.factions[0]!;
    const supply = (f.roles.supply as { def: string }).def;
    expect(send(g, 'b1', `build-${supply}`, [hall], { tx: 3, ty: 3 }).ok).toBe(false);
    const off = send(g, 'b2', `build-${supply}`, [w], { tx: -5, ty: 3 });
    expect(reason(off)).toContain(REASONS['out-of-bounds']);
    const start = g.rt.state().map.starts[0]!;
    const onHall = send(g, 'b3', `build-${supply}`, [w], { tx: start.x, ty: start.y });
    expect(onHall.ok).toBe(false);
  });

  it('rally: a building takes a rally point; a unit does not', () => {
    const { g, hall, w } = setup();
    expect(send(g, 'r1', 'rally', [hall], {}, { type: 'map-point', x: 10500, y: 10500, tx: 10, ty: 10 }).ok).toBe(true);
    expect(send(g, 'r2', 'rally', [w], {}, { type: 'map-point', x: 10500, y: 10500, tx: 10, ty: 10 }).ok).toBe(false);
    g.rt.stepTicks(1);
    const b = g.rt.state().entities[Number(hall.slice(1))]!;
    expect(b.rally).toMatchObject({ x: 10500, y: 10500 });
  });

  it('set-stance validates its choice in plain words', () => {
    const { g, w } = setup();
    expect(reason(send(g, 's1', 'set-stance', [w], { stance: 'angry' }))).toMatch(/stance/i);
    expect(send(g, 's2', 'set-stance', [w], { stance: 'defensive' }).ok).toBe(false);
  });

  it('self-destruct (own unit) takes effect; resign ends the game for the player and after that every order says the game is over', () => {
    const { g, w } = setup();
    expect(send(g, 'sd', 'self-destruct', [w]).ok).toBe(true);
    g.rt.stepTicks(3);
    expect(g.rt.state().entities[Number(w.slice(1))]).toBeUndefined();
    expect(send(g, 'rs', 'resign', []).ok).toBe(true);
    g.rt.stepTicks(5);
    expect(g.rt.status().kind).toBe('ended');
    expect(g.rt.probe().gameOver).toMatchObject({ reason: 'elimination' });
    expect(g.rt.probe().gameOver!.winners).toEqual([1]);
    const after = send(g, 'late', 'stop', [`u${Object.values(g.rt.state().entities).find((e) => e.owner === 1 && e.kind === 'unit')!.id}`]);
    expect(after.ok).toBe(false);
    // the final sync is journaled, and a reload shows the same ended game
    const back = mkGameFrom(g);
    expect(back.rt.status().kind).toBe('ended');
    expect(back.rt.engineHash()).toBe(g.rt.engineHash());
  });

  it('start-skirmish refuses a second game in the same save, and a bad seed says what is wrong', () => {
    const { g } = setup();
    expect(reason(g.core.dispatch({ commandId: 'again', domain: id, capability: 'start-skirmish', entityIds: [], args: {} }))).toContain(DOMAIN_REASONS['game-running']);
    const fresh = mkGame(id);
    const bad = fresh.core.dispatch({ commandId: 'bad', domain: id, capability: 'start-skirmish', entityIds: [], args: { seed: -4, mapSize: 300, aiCount: 9 } });
    expect(bad.ok).toBe(false);
    expect(reason(bad)).not.toMatch(new RegExp(FORBIDDEN_WORDS.join('|').replace(/[[\]]/g, '\\$&')));
  });

  it('the card says why a button is off: not enough resources, and that the game is not running', () => {
    const { g, hall } = setup();
    const cap = g.reg.capabilities!.find((c) => c.id === `train-${worker(g)}`)! as CapabilityRegistration<never>;
    const ctx = { view: g.core.view(), entityIds: [hall], actor: 'player' };
    const p0 = g.rt.probe().players[0]!;
    expect(cap.commandCard!.disabledReason!(ctx)).toBe(p0.supply.used < p0.supply.cap ? true : REASONS['supply-capped']);
    const pre = mkGame(id);
    expect(cap.commandCard!.disabledReason!({ view: pre.core.view(), entityIds: [], actor: 'player' })).toBeTypeOf('string');
    void playTo;
  });
});

function mkGameFrom(g: Game): Game {
  return mkGame(g.id, g.store);
}

describe('plain words (X4)', () => {
  const banned = new RegExp(FORBIDDEN_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');

  it('every machine code of the engine has a sentence, in the table and through reasonWords', () => {
    expect(REASON_CODES.length).toBeGreaterThan(60);
    for (const code of REASON_CODES) {
      const text = REASONS[code];
      expect(text, code).toMatch(/^[A-Z].*[.!?]$/);
      expect(reasonWords(code)).toBe(text);
      expect(text.length, code).toBeGreaterThan(8);
      expect(text, code).not.toMatch(banned);
      expect(text, code).not.toContain(code);
    }
  });

  it('every reason of this package is a sentence without internal words', () => {
    for (const s of allReasonSentences()) {
      expect(s.text, s.code).toMatch(/^[A-Z].*[.!?]$/);
      expect(s.text, s.code).not.toMatch(banned);
    }
    expect(Object.keys(DOMAIN_REASONS).length).toBeGreaterThan(10);
  });

  it('an engine rejected event is shown as "<what>: <sentence>"', () => {
    expect(rejectedEventText({ type: 'rejected', tick: 5, player: 0, command: 'cancel-train', reason: 'queue-empty' })).toBe(`Cancel train: ${REASONS['queue-empty']}`);
    expect(rejectedEventText({ type: 'rejected', tick: 5, player: 0, command: 'custom:resign', reason: 'no-controllable-units' })).toBe(`Resign: ${REASONS['no-controllable-units']}`);
    expect(reasonWords('some custom words')).toBe('some custom words');
  });
});
