import { describe, expect, it } from 'vitest';
import { getRuleset } from '../ruleset';
import { createTestWorld } from '../render/testWorld';
import { emit } from '../sim/entities';
import { entityKey, type EngineEvent, type Entity } from '../sim/state';
import { activityText, clockText, costText, entityLabel, entityName, orderText, relationTo } from './labels';
import { WIREFRAME_MAX, alertFromEvent, gameOverModel, queueModel, researchModel, resourceBarModel, selectionModel } from './selectors';

const rs = getRuleset('rts-fantasy');
const FORBIDDEN = /\b(no-op|no-target|ineligible|undefined|NaN|\[object)/i;

function world() {
  const w = createTestWorld();
  const state = w.view.state();
  return { w, state };
}

describe('labels', () => {
  it('names things as the player knows them', () => {
    const { w, state } = world();
    const u = w.spawnUnit('shieldsman', 0, 10, 10);
    const b = w.spawnBuilding('crown-hall', 0, 20, 10);
    const g = w.spawnNode('node-mined', 30, 10);
    const t = w.spawnNode('node-timber', 34, 10);
    expect(entityName(u, rs)).toBe('Shieldsman');
    expect(entityName(b, rs)).toBe('Crown Hall');
    expect(entityName(g, rs)).toBe('Gold deposit');
    expect(entityName(t, rs)).toBe('Lumber grove');
    expect(entityLabel(u, state, rs, 0)).toBe('Shieldsman, yours, 60 of 60 hit points, idle');
    u.hp = 45;
    u.orders.push({ type: 'move', x: 12500, y: 14500, speedCap: 0 });
    expect(entityLabel(u, state, rs, 0)).toBe('Shieldsman, yours, 45 of 60 hit points, moving to tile 12, 14');
    const e = w.spawnUnit('cleaver', 1, 11, 10);
    expect(entityLabel(e, state, rs, 0)).toContain('enemy');
    expect(entityLabel(g, state, rs, 0)).toBe('Gold deposit, 1000 of 1000 left');
  });

  it('says what each order does', () => {
    const { w, state } = world();
    const u = w.spawnUnit('serf', 0, 10, 10);
    const tgt = w.spawnUnit('cleaver', 1, 12, 10);
    const gold = w.spawnNode('node-mined', 30, 10);
    const hall = w.spawnBuilding('crown-hall', 0, 20, 10);
    const t = (o: Parameters<typeof orderText>[0]) => orderText(o, state, rs);
    expect(t({ type: 'move', x: 1500, y: 2500, speedCap: 0 })).toBe('Moving to tile 1, 2');
    expect(t({ type: 'attack-move', x: 1500, y: 2500, speedCap: 0 })).toBe('Attack-moving to tile 1, 2');
    expect(t({ type: 'patrol', ax: 0, ay: 0, bx: 5500, by: 6500, leg: 0, speedCap: 0 })).toBe('Patrolling to tile 5, 6');
    expect(t({ type: 'hold' })).toBe('Holding position');
    expect(t({ type: 'attack', target: tgt.id })).toBe('Attacking Cleaver');
    expect(t({ type: 'follow', target: tgt.id, dist: 2, speedCap: 0 })).toBe('Following Cleaver');
    expect(t({ type: 'gather', node: gold.id, phase: 'walk', timer: 0 })).toBe('Gathering Gold');
    expect(t({ type: 'return', dropOff: hall.id })).toBe('Returning cargo to Crown Hall');
    expect(t({ type: 'build', def: 'granary', x: 5500, y: 5500, site: 0 })).toBe('Building Granary at tile 5, 5');
    expect(t({ type: 'repair', target: hall.id })).toBe('Repairing Crown Hall');
    expect(t({ type: 'cast', spell: 'sunflare', target: 0, x: 0, y: 0 })).toBe('Casting Sunflare');
    expect(t({ type: 'attack', target: 999 })).toBe('Attacking a target that is gone');
    expect(activityText(u, state, rs)).toBe('Idle');
  });

  it('formats cost, clock and relation', () => {
    expect(costText({ gold: 160, lumber: 150 }, rs)).toBe('160 gold, 150 lumber');
    expect(costText({}, rs)).toBe('free');
    expect(clockText(0, 10)).toBe('0:00');
    expect(clockText(6125, 10)).toBe('10:12');
    const { state } = world();
    expect(relationTo(state, 0, 0)).toBe('own');
    expect(relationTo(state, 0, 1)).toBe('enemy');
    expect(relationTo(state, 0, -1)).toBe('neutral');
    state.players[1]!.team = 0;
    expect(relationTo(state, 0, 1)).toBe('ally');
  });

  it('every entity of a real generated game has a plain label (the entity list can use it)', () => {
    for (const id of ['rts-fantasy', 'rts-scifi'] as const) {
      const w = createTestWorld({ ruleset: id });
      const fresh = w.view; // an empty field: add a representative game by spawning
      void fresh;
      const s = w.view.state();
      const r = getRuleset(id);
      const f = r.factions[0]!;
      for (const role of Object.keys(f.roles)) {
        const m = f.roles[role as keyof typeof f.roles];
        if (m && 'def' in m) {
          const unit = r.units.find((u) => u.id === m.def);
          if (unit) w.spawnUnit(unit.id, 0, 10, 10);
          else w.spawnBuilding(m.def, 0, 20, 20, true);
        }
      }
      for (const k in s.entities) {
        const label = entityLabel(s.entities[k] as Entity, s, r, 0);
        expect(label.length).toBeGreaterThan(3);
        expect(label).not.toMatch(FORBIDDEN);
      }
    }
  });
});

describe('resource bar model', () => {
  it('lists the stockpiles and supply, and says what to do when supply is full', () => {
    const { state } = world();
    state.players[0]!.resources = { gold: 500, lumber: 250, oil: 0 };
    state.players[0]!.supply = { used: 4, cap: 12 };
    const m = resourceBarModel(state, rs, 0);
    expect(m.resources.map((r) => [r.name, r.amount])).toEqual([['Gold', 500], ['Lumber', 250], ['Oil', 0]]);
    expect(m.supply).toMatchObject({ name: 'Food', used: 4, cap: 12, blocked: false });
    state.players[0]!.supply = { used: 12, cap: 12 };
    const b = resourceBarModel(state, rs, 0);
    expect(b.supply.blocked).toBe(true);
    expect(b.supply.hint).toBe('Food is full. Build a Granary to train more units.');
    state.players[0]!.supply = { used: 100, cap: 100 };
    expect(resourceBarModel(state, rs, 0).supply.hint).toBe('Food is at its limit of 100.');
    expect(resourceBarModel(state, rs, -1).supply.hint).toMatch(/watching/);
    expect(resourceBarModel(state, rs, -1).supply.short).toBe('Watching.');
    expect(b.supply.short).toBe('Build a Granary.');
    expect(resourceBarModel(state, rs, 0).supply.short).toBe('At the limit of 100.');
  });
});

describe('resource bar: queued units (F-05)', () => {
  it('counts units in training as reserved, so the label agrees with the refusal "Not enough supply"', () => {
    const { w, state } = world();
    state.players[0]!.supply = { used: 6, cap: 8 };
    const hall = w.spawnBuilding('muster-hall', 0, 20, 10);
    hall.queue.push({ kind: 'train', def: 'shieldsman', progress: 0, total: 180, paid: { gold: 60 } }, { kind: 'train', def: 'shieldsman', progress: 0, total: 180, paid: { gold: 60 } });
    const m = resourceBarModel(state, rs, 0).supply;
    expect(m).toMatchObject({ used: 6, reserved: 2, cap: 8, blocked: true });
    expect(m.short).toBe('Build a Granary.');
    hall.queue.pop();
    const one = resourceBarModel(state, rs, 0).supply;
    expect(one).toMatchObject({ reserved: 1, blocked: false });
    expect(one.hint).toBe('1 food free (1 more reserved by units in training).');
    expect(one.short).toBe('1 free.');
  });
});

describe('the nest panel (F-04) and articles (F-11)', () => {
  it('shows the larva count, the cap and the next hatch on a Brood Nest, and nothing on other buildings', () => {
    const w = createTestWorld({ ruleset: 'rts-scifi' });
    const state = w.view.state();
    const scifi = getRuleset('rts-scifi');
    const nest = w.spawnBuilding('brood-nest', 0, 20, 10);
    nest.data.lv = 2;
    nest.data.lt = 10;
    const stats = selectionModel(state, scifi, [entityKey(nest)], 0).single!.stats;
    expect(stats.find((x) => x.label === 'Larvae')!.value).toBe('2 of 3, next in 10 s. Each unit trained uses one.');
    nest.data.lv = 3;
    expect(selectionModel(state, scifi, [entityKey(nest)], 0).single!.stats.find((x) => x.label === 'Larvae')!.value).toContain('3 of 3 (full)');
    const f = world();
    const hall = f.w.spawnBuilding('crown-hall', 0, 30, 10);
    expect(selectionModel(f.state, rs, [entityKey(hall)], 0).single!.stats.some((x) => x.label === 'Larvae')).toBe(false);
  });
  it('says "an Anchor Platform", "a Granary"', async () => {
    const { withArticle } = await import('../article');
    expect(withArticle('Anchor Platform')).toBe('an Anchor Platform');
    expect(withArticle('Granary')).toBe('a Granary');
  });
});

describe('selection model', () => {
  it('describes a single unit with stats, vitals and orders', () => {
    const { w, state } = world();
    const u = w.spawnUnit('lumen-adept', 0, 10, 10);
    u.hp = 20;
    u.orders.push({ type: 'hold' });
    const m = selectionModel(state, rs, [entityKey(u)], 0);
    expect(m.count).toBe(1);
    expect(m.single).toMatchObject({ name: 'Lumen Adept', role: 'Caster', relation: 'own' });
    expect(m.single!.hp).toEqual({ now: 20, max: 40, pct: 50 });
    expect(m.single!.energy).toEqual({ now: 50, max: 100, pct: 50 });
    expect(m.single!.orders).toEqual(['Holding position']);
    expect(m.single!.stats.find((s) => s.label === 'Attack')!.value).toBe('4 arcane damage, range 4 tiles, every 1.4 s');
    expect(m.single!.stats.map((s) => s.label)).toEqual(expect.arrayContaining(['Armour', 'Speed', 'Sight']));
    expect(JSON.stringify(m)).not.toMatch(FORBIDDEN);
  });

  it('shows a building under construction and a resource node', () => {
    const { w, state } = world();
    const site = w.spawnBuilding('granary', 0, 10, 10, false);
    site.construction = { progress: 150, total: 450, builders: [] };
    const gold = w.spawnNode('node-mined', 30, 10);
    gold.node!.amount = 250;
    expect(selectionModel(state, rs, [entityKey(site)], 0).single!.progress).toMatchObject({ label: 'Construction', pct: 33 });
    const g = selectionModel(state, rs, [entityKey(gold)], 0).single!;
    expect(g.progress).toMatchObject({ label: 'Gold left', now: 250, max: 1000, pct: 25 });
    expect(g.note).toMatch(/Workers can gather/);
  });

  it('an enemy can be looked at and the panel says orders are not possible', () => {
    const { w, state } = world();
    const e = w.spawnUnit('cleaver', 1, 10, 10);
    expect(selectionModel(state, rs, [entityKey(e)], 0).single!.note).toBe('An enemy. You can look at it but not give it orders.');
  });

  it('a big selection shows 24 wireframes, counts the rest, groups by type and picks an active group', () => {
    const { w, state } = world();
    const keys: string[] = [];
    for (let i = 0; i < 30; i++) keys.push(entityKey(w.spawnUnit(i % 3 === 0 ? 'serf' : 'shieldsman', 0, 10 + (i % 10), 10 + Math.floor(i / 10))));
    const m = selectionModel(state, rs, keys, 0);
    expect(m.count).toBe(30);
    expect(m.rows).toHaveLength(WIREFRAME_MAX);
    expect(m.overflow).toBe(6);
    expect(m.groups.map((g) => [g.defId, g.count])).toEqual([['serf', 10], ['shieldsman', 20]]);
    expect(m.activeGroup).toBe('serf');
    expect(selectionModel(state, rs, keys, 0, 'shieldsman').activeGroup).toBe('shieldsman');
    expect(selectionModel(state, rs, keys, 0, 'nope').activeGroup).toBe('serf');
    expect(m.summary).toBe('10 Serfs, 20 Shieldsmen selected');
    expect(m.single).toBeNull();
  });

  it('ignores ids that are gone or malformed', () => {
    const { w, state } = world();
    const u = w.spawnUnit('serf', 0, 10, 10);
    const m = selectionModel(state, rs, [entityKey(u), 'u999', 'b1', '__proto__', 'constructor'], 0);
    expect(m.count).toBe(1);
    expect(selectionModel(state, rs, [], 0).summary).toBe('Nothing selected');
  });
});

describe('production and research models', () => {
  it('lists the queue with progress, refunds and the rally point', () => {
    const { w, state } = world();
    const hall = w.spawnBuilding('muster-hall', 0, 10, 10);
    hall.queue.push({ kind: 'train', def: 'shieldsman', progress: 90, total: 180, paid: { gold: 60 } }, { kind: 'train', def: 'bowman', progress: 0, total: 200, paid: { gold: 60, lumber: 30 } });
    hall.rally = { x: 14500, y: 12500, target: 0 };
    const m = queueModel(state, rs, entityKey(hall), 0);
    expect(m.items).toHaveLength(2);
    expect(m.items[0]).toMatchObject({ index: 0, name: 'Shieldsman', pct: 50, active: true, secondsLeft: '9.0 s', refund: '60 gold' });
    expect(m.items[1]).toMatchObject({ name: 'Bowman', pct: 0, active: false, refund: '60 gold, 30 lumber' });
    expect(m.rally).toBe('Rally point: tile 14, 12');
    expect(m.canRally).toBe(true);
  });

  it('has an empty state with a next step in every case', () => {
    const { w, state } = world();
    const hall = w.spawnBuilding('muster-hall', 0, 10, 10);
    const site = w.spawnBuilding('granary', 0, 20, 10, false);
    site.construction = { progress: 45, total: 450, builders: [] };
    const foe = w.spawnBuilding('moot-hall', 1, 30, 30);
    expect(queueModel(state, rs, null, 0).empty).toMatch(/Select a building/);
    expect(queueModel(state, rs, 'u1', 0).empty).toMatch(/Select a building/);
    expect(queueModel(state, rs, entityKey(hall), 0).empty).toBe('Muster Hall is not making anything. Pick a unit on the command card to start.');
    expect(queueModel(state, rs, entityKey(site), 0).empty).toMatch(/still being built \(10 percent\)/);
    expect(queueModel(state, rs, entityKey(foe), 0).empty).toMatch(/not yours/);
    const granary = w.spawnBuilding('granary', 0, 40, 40);
    expect(queueModel(state, rs, entityKey(granary), 0).empty).toMatch(/does not make units/);
    expect(queueModel(state, rs, entityKey(granary), 0).canRally).toBe(false);
  });

  it('research options are available, locked with a reason, unaffordable with a reason, in progress, or done', () => {
    const { w, state } = world();
    const muster = w.spawnBuilding('muster-hall', 0, 8, 8);
    const lore = w.spawnBuilding('lore-hall', 0, 12, 12);
    state.players[0]!.resources = { gold: 160, lumber: 100, oil: 0 };
    let m = researchModel(state, rs, entityKey(lore), 0);
    const by = (id: string) => m.options.find((o) => o.id === id)!;
    expect(by('tempered-steel')).toMatchObject({ status: 'available', cost: '150 gold, 100 lumber', time: '60.0 s' });
    expect(by('reinforced-plate')).toMatchObject({ status: 'locked', reason: 'Needs Tempered Steel first.' });
    expect(by('keen-sight').status).toBe('available');
    state.players[0]!.resources = { gold: 10, lumber: 0, oil: 0 };
    m = researchModel(state, rs, entityKey(lore), 0);
    expect(by('keen-sight')).toMatchObject({ status: 'unaffordable', reason: 'Not enough gold: it costs 100 and you have 10.' });
    lore.queue.push({ kind: 'research', def: 'keen-sight', progress: 0, total: 500, paid: {} });
    state.players[0]!.upgrades.push('tempered-steel');
    m = researchModel(state, rs, entityKey(lore), 0);
    expect(by('keen-sight').status).toBe('researching');
    expect(by('tempered-steel').status).toBe('done');
    expect(by('tempered-steel').effect).toBe('+2 damage for melee, ranged');
    expect(researchModel(state, rs, entityKey(muster), 0).empty).toMatch(/nothing to research/);
    expect(researchModel(state, rs, null, 0).empty).toMatch(/Select one of your buildings/);
  });
});

describe('alerts', () => {
  it('turns engine events into plain sentences for the local player only', () => {
    const { w, state } = world();
    const hall = w.spawnBuilding('crown-hall', 0, 10, 10);
    const ev = (e: EngineEvent) => alertFromEvent(e, state, rs, 0, 1);
    expect(ev({ type: 'alert', tick: 50, owner: 0, alert: 'under-attack', x: 5000, y: 6000 })).toMatchObject({ text: 'Your forces are under attack.', severity: 'danger', time: '0:05', at: { x: 5000, y: 6000 } });
    expect(ev({ type: 'alert', tick: 50, owner: 1, alert: 'under-attack', x: 0, y: 0 })).toBeNull();
    expect(ev({ type: 'complete', tick: 90, id: hall.id, defId: 'crown-hall', owner: 0 })).toMatchObject({ text: 'Crown Hall is ready.', severity: 'good', at: { x: hall.x, y: hall.y } });
    expect(ev({ type: 'complete', tick: 90, id: 99, defId: 'serf', owner: 1 })).toBeNull();
    expect(ev({ type: 'research', tick: 90, owner: 0, upgrade: 'tempered-steel' })!.text).toBe('Tempered Steel research is complete.');
    expect(ev({ type: 'death', tick: 90, id: 5, defId: 'granary', owner: 0, killer: 1 })!.text).toBe('Granary was destroyed.');
    expect(ev({ type: 'death', tick: 90, id: 5, defId: 'serf', owner: 0, killer: 1 })).toBeNull();
    expect(ev({ type: 'match', tick: 90, status: 'ended', winnerTeam: 0 })!.text).toBe('The match is over.');
    expect(ev({ type: 'spawn', tick: 1, id: 1, kind: 'unit', defId: 'serf', owner: 0, x: 0, y: 0 })).toBeNull();
    expect(ev({ type: 'alert', tick: 5, owner: 0, alert: 'base-lost', x: 0, y: 0 })!.text).toBe('Base lost.');
  });
});

describe('game over model', () => {
  it('is null while the game runs', () => {
    const { state } = world();
    expect(gameOverModel(state, rs, 0)).toBeNull();
  });

  it('says victory, defeat, draw, and game over for a spectator, with each side\'s result', () => {
    const { w, state } = world();
    w.spawnUnit('serf', 0, 10, 10);
    w.spawnBuilding('moot-hall', 1, 30, 30);
    state.players[1]!.alive = false;
    state.match = { status: 'ended', winnerTeam: 0, endedTick: 600 };
    state.gameOver = { winners: [0], winnerTeam: 0, reason: 'elimination', tick: 600 };
    const v = gameOverModel(state, rs, 0)!;
    expect(v).toMatchObject({ outcome: 'victory', title: 'Victory', length: '1:00', winners: ['p0'] });
    expect(v.players.map((p) => [p.name, p.alive, p.units, p.buildings])).toEqual([['p0', true, 1, 0], ['p1', false, 0, 1]]);
    expect(gameOverModel(state, rs, 1)!).toMatchObject({ outcome: 'defeat', title: 'Defeat' });
    expect(gameOverModel(state, rs, -1)!).toMatchObject({ outcome: 'ended', title: 'Game over' });
    state.gameOver = { winners: [], winnerTeam: -1, reason: 'draw', tick: 600 };
    state.match = { status: 'ended', winnerTeam: -1, endedTick: 600 };
    expect(gameOverModel(state, rs, 0)!).toMatchObject({ outcome: 'draw', title: 'Draw' });
    emit(state, { type: 'match', tick: 600, status: 'ended', winnerTeam: -1 });
  });
});
