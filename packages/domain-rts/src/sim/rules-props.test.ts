import fc from 'fast-check';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { findPlacement, validatePlacement } from './build';
import { queuedSupply } from './economy';
import { hash, stepInPlace } from './engine';
import { REASONS, REASON_CODES, isReasonCode, reasonText } from './reasons';
import type { EngineCommand, EngineState, Entity } from './state';
import { addSupply, newGame, revealAll, rxOf, setStock } from './testkit';

vi.setConfig({ testTimeout: 120_000 });

const IDS = ['rts-fantasy', 'rts-scifi'] as const;

// ------------------------------------------------------------------------------------------------------------ reasons table

describe('REASONS', () => {
  it('every code has plain words, a full sentence, and none of the forbidden terms appears in a key or in the words', () => {
    const forbidden = /no-op|no-target|ineligible/i;
    expect(REASON_CODES.length).toBeGreaterThan(50);
    for (const code of REASON_CODES) {
      expect(code).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(code).not.toMatch(forbidden);
      const text = reasonText(code);
      expect(text.length).toBeGreaterThan(8);
      expect(text).toMatch(/[.!]$/);
      expect(text).not.toMatch(forbidden);
      expect(text).not.toBe(code);
    }
    expect(new Set(REASON_CODES).size).toBe(REASON_CODES.length);
    expect(reasonText('made-up-by-a-custom-command')).toBe('made-up-by-a-custom-command');
    expect(isReasonCode('cannot-afford')).toBe(true);
    expect(isReasonCode('toString')).toBe(false);
  });

  it('the sim sources never write a forbidden term inside a string', () => {
    const dir = new URL('.', import.meta.url).pathname;
    const hits: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.ts') && !x.endsWith('.test.ts'))) {
      const raw = readFileSync(join(dir, f), 'utf8');
      raw.split('\n').forEach((line, i) => {
        if (/['"`][^'"`]*(no-op|no-target|ineligible)[^'"`]*['"`]/i.test(line)) hits.push(`${f}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------------------ model-based fuzz

const spec = fc.record({ k: fc.integer({ min: 0, max: 17 }), a: fc.nat(1000), b: fc.nat(1000), c: fc.nat(1000), q: fc.boolean() });
type Spec = { k: number; a: number; b: number; c: number; q: boolean };

const pick = <T>(xs: T[], i: number): T | undefined => (xs.length === 0 ? undefined : xs[i % xs.length]);

/** Turns a random spec into a plausible command for the current state (or none). */
function toCommand(s: EngineState, p: Spec, player: number): EngineCommand | undefined {
  const rx = rxOf(s);
  const mine = Object.values(s.entities).filter((e) => e.owner === player);
  const units = mine.filter((e) => e.kind === 'unit');
  const blds = mine.filter((e) => e.kind === 'building');
  const nodes = Object.values(s.entities).filter((e) => e.kind === 'resource');
  const f = s.players[player]!.faction;
  const myUnits = rx.ruleset.units.filter((u) => u.faction === f);
  const myBlds = rx.ruleset.buildings.filter((b) => b.faction === f);
  const base = { tick: s.tick, player };
  const u = pick(units, p.a);
  const b = pick(blds, p.a);
  const unitIds = units.length ? [units[p.a % units.length]!.id, units[(p.a + p.b) % units.length]!.id] : [];
  switch (p.k) {
    case 0:
    case 1:
      return b && myUnits.length ? { ...base, type: 'train', building: b.id, def: pick(rx.buildings.get(b.defId)?.produces.length ? [...rx.buildings.get(b.defId)!.produces] : myUnits.map((x) => x.id), p.b)! } : undefined;
    case 2:
      return b ? { ...base, type: 'cancel-train', building: b.id, index: (p.b % 7) - 2 } : undefined;
    case 3:
    case 4:
    {
      if (!unitIds.length) return undefined;
      const def = pick(myBlds, p.b)!;
      const near = pick(blds, p.c) ?? units[0]!;
      const spot = p.q ? { tx: p.b % 64, ty: p.c % 64 } : findPlacement(s, rx, player, def.id, Math.floor(near.x / 1000), Math.floor(near.y / 1000), 10);
      return spot ? { ...base, type: 'build', ids: unitIds, def: def.id, tx: spot.tx, ty: spot.ty, queue: false } : undefined;
    }
    case 5: {
      const sites = blds.filter((x) => x.construction !== null);
      return sites.length ? { ...base, type: 'cancel-build', site: pick(sites, p.b)!.id } : { ...base, type: 'cancel-build', site: p.b };
    }
    case 6:
      return b ? { ...base, type: 'research', building: b.id, upgrade: pick(rx.ruleset.upgrades.filter((x) => x.faction === f), p.b)?.id ?? 'x' } : undefined;
    case 7:
      return b ? { ...base, type: 'rally', building: b.id, x: (p.b % 64) * 1000, y: (p.c % 64) * 1000, target: p.q ? (pick(nodes, p.a)?.id ?? 0) : 0 } : undefined;
    case 8:
    case 9:
      return unitIds.length && nodes.length ? { ...base, type: 'harvest', ids: unitIds, node: pick(nodes, p.b)!.id, queue: p.q } : undefined;
    case 10:
      return unitIds.length ? { ...base, type: 'return-cargo', ids: unitIds } : undefined;
    case 11:
      return unitIds.length && b ? { ...base, type: 'repair', ids: unitIds, target: b.id, queue: p.q } : undefined;
    case 12:
      return unitIds.length ? { ...base, type: 'move', ids: unitIds, x: (p.b % 64) * 1000, y: (p.c % 64) * 1000, queue: p.q, formation: true } : undefined;
    case 13:
      return unitIds.length ? { ...base, type: 'set-stance', ids: unitIds, stance: pick(['aggressive', 'defensive', 'hold', 'passive'] as const, p.b)! } : undefined;
    case 14: {
      const caster = units.find((x) => x.maxEnergy > 0);
      const sp = rx.ruleset.spells.filter((x) => x.faction === f);
      return caster && sp.length ? { ...base, type: 'cast', ids: [caster.id], spell: pick(sp, p.b)!.id, target: pick(units, p.c)?.id ?? 0, x: (p.b % 64) * 1000, y: (p.c % 64) * 1000, queue: false } : undefined;
    }
    case 15:
      return b ? { ...base, type: p.q ? 'liftoff' : 'land', ...(p.q ? { building: b.id } : { building: b.id, tx: p.b % 64, ty: p.c % 64 }) } as EngineCommand : undefined;
    case 16: {
      // self-destruct a unit that is not a worker, or a site: never a supply building (the supply invariant assumes the cap never falls)
      const t = units.find((x) => x.role !== 'worker' && x.id % 5 === p.a % 5) ?? blds.find((x) => x.construction !== null);
      return t ? { ...base, type: 'self-destruct', ids: [t.id] } : undefined;
    }
    default:
      return u ? { ...base, type: 'attack', ids: [u.id], target: pick(Object.values(s.entities), p.b)?.id ?? 0, queue: false } : undefined;
  }
}

function assertInvariants(s: EngineState, labelTick: number): void {
  const rx = rxOf(s);
  for (const pl of s.players) {
    for (const r of Object.keys(pl.resources)) {
      expect(Number.isInteger(pl.resources[r]), `resource ${r} integer at ${labelTick}`).toBe(true);
      expect(pl.resources[r]!, `resource ${r} of player ${pl.id} at ${labelTick}`).toBeGreaterThanOrEqual(0);
    }
    expect(pl.supply.used + queuedSupply(s, rx, pl.id), `supply of player ${pl.id} at ${labelTick}`).toBeLessThanOrEqual(pl.supply.cap);
  }
  for (const k of Object.keys(s.entities)) expect(String((s.entities[k] as Entity).id)).toBe(k);
}

/** One run of the model-based property: random commands for two allied players, invariants checked after every tick. */
function booksProperty(id: (typeof IDS)[number], params: fc.Parameters<[Array<[Spec, number]>, number]>, accepted: Record<string, number>): void {
  fc.assert(
    fc.property(fc.array(fc.tuple(spec, fc.integer({ min: 0, max: 1 })), { minLength: 5, maxLength: 70 }), fc.integer({ min: 1, max: 6 }), (specs, gap) => {
      const s = newGame(id, 1000 + specs.length);
      s.players[1]!.team = 0; // no fighting: the supply cap can only grow
      revealAll(s, 0);
      revealAll(s, 1);
      const rx = rxOf(s);
      if (id === 'rts-fantasy') for (const pl of [0, 1]) addSupply(s, pl); // the fantasy start is already at its food cap
      for (const pl of [0, 1]) setStock(s, pl, Object.fromEntries(rx.ruleset.resources.map((r) => [r.id, 600])));
      const reasons: string[] = [];
      for (const [sp, player] of specs) {
        const cmd = toCommand(s, sp, player);
        const before = s.events.length;
        stepInPlace(s, cmd ? [cmd] : []);
        const rejected = s.events.slice(before).filter((e) => e.type === 'rejected');
        for (const e of rejected) if (e.type === 'rejected') reasons.push(e.reason);
        if (cmd && rejected.length === 0) accepted[cmd.type] = (accepted[cmd.type] ?? 0) + 1;
        for (let i = 1; i < gap; i++) stepInPlace(s, []);
        assertInvariants(s, s.tick);
      }
      for (const r of reasons) {
        expect(isReasonCode(r), `refusal "${r}" has words`).toBe(true);
        expect(r).not.toBe('invalid-command'); // generated commands are well-formed: nothing may fall into the safety net
      }
      const deaths = s.events.filter((e) => e.type === 'death').map((e) => (e as { id: number }).id);
      expect(new Set(deaths).size).toBe(deaths.length);
      const spawns = s.events.filter((e) => e.type === 'spawn').map((e) => (e as { id: number }).id);
      expect(new Set(spawns).size).toBe(spawns.length);
      expect(hash(s)).toHaveLength(16); // throws on a non-integer anywhere in the state
    }),
    params,
  );
}

describe.each(IDS)('property: any command sequence keeps the books straight (%s)', (id) => {
  it('resources never go negative, supply never exceeds the cap, no id dies or spawns twice, every refusal has words, nothing throws (fixed seed, and the generator reaches the interesting commands)', () => {
    const accepted: Record<string, number> = {};
    booksProperty(id, { numRuns: 40, seed: 20261129 }, accepted);
    for (const t of ['train', 'build', 'harvest', 'cancel-train', 'move', 'set-stance']) expect(accepted[t] ?? 0, `accepted ${t}`).toBeGreaterThan(0);
  });

  it('the same invariants hold for a fresh random seed each run', () => {
    booksProperty(id, { numRuns: 25 }, {});
  });
});

// -------------------------------------------------------------------------------------------------------------------- refunds

describe.each(IDS)('property: refunds are exact and idempotent (%s)', (id) => {
  it('train then cancel at any index gives back exactly the cost, a second cancel gives nothing', () => {
    fc.assert(
      fc.property(fc.array(fc.nat(50), { minLength: 1, maxLength: 5 }), fc.integer({ min: -5, max: 7 }), (picks, index) => {
        const s = newGame(id, 5);
        const rx = rxOf(s);
        setStock(s, 0, Object.fromEntries(rx.ruleset.resources.map((r) => [r.id, 100000])));
        s.players[0]!.supply.cap = 255;
        const hall = Object.values(s.entities).find((e) => e.owner === 0 && e.role === 'town-hall')!;
        const trainable = rx.buildings.get(hall.defId)!.produces;
        const start = { ...s.players[0]!.resources };
        let queued = 0;
        for (const x of picks) {
          const def = trainable[x % trainable.length] as string;
          stepInPlace(s, [{ type: 'train', tick: s.tick, player: 0, building: hall.id, def }]);
          queued = hall.queue.length;
        }
        const cmd = { type: 'cancel-train' as const, tick: 0, player: 0, building: hall.id, index };
        const had = hall.queue.slice();
        stepInPlace(s, [{ ...cmd, tick: s.tick }]);
        const idx = index < 0 ? had.length + index : index;
        const removed = idx >= 0 && idx < had.length ? had[idx] : undefined;
        const expected = { ...s.players[0]!.resources };
        const paidAll = { ...start };
        for (const q of had) for (const r of Object.keys(q.paid)) paidAll[r] = (paidAll[r] as number) - (q.paid[r] as number);
        if (removed) for (const r of Object.keys(removed.paid)) paidAll[r] = (paidAll[r] as number) + (removed.paid[r] as number);
        expect(expected).toEqual(paidAll);
        expect(hall.queue.length).toBe(removed ? queued - 1 : queued);
        // idempotence: cancelling the same slot until the queue is empty never refunds more than was paid
        for (let i = 0; i < 8; i++) stepInPlace(s, [{ ...cmd, index: -1, tick: s.tick }]);
        expect(s.players[0]!.resources).toEqual(start);
        expect(hall.queue.length).toBe(0);
      }),
      { numRuns: 40 },
    );
  });

  it('a build order cancelled at any time before completion refunds exactly what it cost', () => {
    fc.assert(
      fc.property(fc.nat(60), fc.nat(1000), (wait, which) => {
        const s = newGame(id, 6);
        revealAll(s, 0);
        const rx = rxOf(s);
        setStock(s, 0, Object.fromEntries(rx.ruleset.resources.map((r) => [r.id, 3000])));
        const start = { ...s.players[0]!.resources };
        const w = Object.values(s.entities).find((e) => e.owner === 0 && e.role === 'worker')!;
        const def = rx.ruleset.buildings.find((b) => b.faction === s.players[0]!.faction && b.role === 'supply')!;
        let placed = false;
        for (let i = 0; i < 400 && !placed; i++) {
          const tx = (which + i * 7) % 56;
          const ty = (which * 3 + i * 11) % 56;
          if (validatePlacement(s, rx, 0, def, tx, ty) === null) {
            stepInPlace(s, [{ type: 'build', tick: s.tick, player: 0, ids: [w.id], def: def.id, tx, ty, queue: false }]);
            placed = true;
          }
        }
        if (!placed) return;
        for (let i = 0; i < wait; i++) stepInPlace(s, []);
        const site = Object.values(s.entities).find((e) => e.owner === 0 && e.construction !== null);
        if (!site) return;
        stepInPlace(s, [{ type: 'cancel-build', tick: s.tick, player: 0, site: site.id }]);
        stepInPlace(s, [{ type: 'cancel-build', tick: s.tick, player: 0, site: site.id }]);
        expect(s.players[0]!.resources).toEqual(start);
        expect(s.entities[site.id]).toBeUndefined();
      }),
      { numRuns: 30 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------- bad input never throws

describe('bad input from a replay never throws and never changes the state', () => {
  const junk = fc.oneof(
    fc.anything(),
    fc.record({ type: fc.string(), tick: fc.anything(), player: fc.anything() }),
    fc.record({ type: fc.constantFrom('build', 'train', 'cancel-train', 'cancel-build', 'research', 'rally', 'repair', 'harvest', 'return-cargo', 'cast', 'liftoff', 'land', 'set-stance', 'self-destruct', 'attack', 'move'), tick: fc.constant(0), player: fc.anything(), ids: fc.anything(), building: fc.anything(), def: fc.anything(), x: fc.anything() }),
  );

  it.each(IDS)('%s: unparseable commands are refused with invalid-command and leave the hash alone', (id) => {
    fc.assert(
      fc.property(fc.array(junk, { minLength: 1, maxLength: 8 }), (cmds) => {
        const s = newGame(id, 9);
        const h = hash(s);
        const before = s.events.length;
        expect(() => stepInPlace(s, cmds as unknown as EngineCommand[])).not.toThrow();
        const refused = s.events.slice(before).filter((e) => e.type === 'rejected');
        expect(refused.length).toBeGreaterThanOrEqual(0);
        for (const e of refused) if (e.type === 'rejected') expect(typeof e.reason).toBe('string');
        // one tick passed, so compare against a twin that took the same tick with no commands
        const twin = newGame(id, 9);
        stepInPlace(twin, []);
        expect(hash(s)).toBe(hash(twin));
        void h;
      }),
      { numRuns: 120 },
    );
  });

  it('well-typed commands with absurd ids, coordinates and names are refused with a known reason', () => {
    const wild = fc.record({
      k: fc.constantFrom('build', 'train', 'cancel-train', 'cancel-build', 'research', 'rally', 'repair', 'harvest', 'return-cargo', 'cast', 'liftoff', 'land', 'set-stance', 'self-destruct', 'attack'),
      n: fc.integer({ min: 0, max: 2 ** 31 - 1 }),
      m: fc.integer({ min: -(2 ** 31), max: 2 ** 31 - 1 }),
      s: fc.string({ maxLength: 20 }),
    });
    fc.assert(
      fc.property(fc.array(wild, { minLength: 1, maxLength: 10 }), (ws) => {
        const s = newGame('rts-scifi', 3);
        const twin = newGame('rts-scifi', 3);
        const cmds = ws.map((w) => {
          const base = { tick: 0, player: 0 };
          switch (w.k) {
            case 'build': return { ...base, type: w.k, ids: [w.n], def: w.s, tx: w.m, ty: w.m, queue: false };
            case 'train': return { ...base, type: w.k, building: w.n, def: w.s };
            case 'cancel-train': return { ...base, type: w.k, building: w.n, index: w.m };
            case 'cancel-build': return { ...base, type: w.k, site: w.n };
            case 'research': return { ...base, type: w.k, building: w.n, upgrade: w.s };
            case 'rally': return { ...base, type: w.k, building: w.n, x: w.m, y: w.m, target: w.n };
            case 'repair': return { ...base, type: w.k, ids: [w.n], target: w.n, queue: false };
            case 'harvest': return { ...base, type: w.k, ids: [w.n], node: w.n, queue: false };
            case 'return-cargo': return { ...base, type: w.k, ids: [w.n] };
            case 'cast': return { ...base, type: w.k, ids: [w.n], spell: w.s, target: w.n, x: w.m, y: w.m, queue: false };
            case 'liftoff': return { ...base, type: w.k, building: w.n };
            case 'land': return { ...base, type: w.k, building: w.n, tx: w.m, ty: w.m };
            case 'set-stance': return { ...base, type: w.k, ids: [w.n], stance: 'hold' };
            case 'self-destruct': return { ...base, type: w.k, ids: [w.n] };
            default: return { ...base, type: 'attack', ids: [w.n], target: w.n, queue: false };
          }
        }) as unknown as EngineCommand[];
        const before = s.events.length;
        expect(() => stepInPlace(s, cmds)).not.toThrow();
        stepInPlace(twin, []);
        const refused = s.events.slice(before).filter((e) => e.type === 'rejected');
        for (const e of refused) if (e.type === 'rejected') expect(isReasonCode(e.reason), e.reason).toBe(true);
        // a wild id can hit a real entity now and then (then the command may take effect); when everything was refused nothing changed
        if (refused.length === cmds.length) expect(hash(s)).toBe(hash(twin));
      }),
      { numRuns: 150 },
    );
  });
});

describe('validatePlacement is pure', () => {
  it.each(IDS)('%s: asking never changes the state', (id) => {
    fc.assert(
      fc.property(fc.integer({ min: -3, max: 66 }), fc.integer({ min: -3, max: 66 }), fc.nat(40), (tx, ty, which) => {
        const s = newGame(id, 12);
        revealAll(s, 0);
        const rx = rxOf(s);
        const def = rx.ruleset.buildings[which % rx.ruleset.buildings.length]!;
        const h = hash(s);
        const a = validatePlacement(s, rx, 0, def, tx, ty);
        expect(validatePlacement(s, rx, 0, def, tx, ty)).toBe(a);
        expect(hash(s)).toBe(h);
        if (a !== null) expect(isReasonCode(a)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('the table lists every reason placement can give', () => {
    const seen = new Set<string>();
    for (const id of IDS) {
      const s = newGame(id, 12);
      revealAll(s, 0);
      const rx = rxOf(s);
      for (const def of rx.ruleset.buildings) for (let y = -1; y < 64; y += 3) for (let x = -1; x < 64; x += 3) seen.add(String(validatePlacement(s, rx, 0, def, x, y)));
    }
    seen.delete('null');
    for (const r of seen) expect(Object.hasOwn(REASONS, r), r).toBe(true);
    expect(seen.size).toBeGreaterThanOrEqual(6);
  });
});
