import type { Ruleset } from '../ruleset';
import { TILE, fdiv } from '../sim/fixed';
import { isEntityVisibleTo, isTileExplored, isTileVisible } from '../sim/fog';
import { isEnemy } from '../sim/production-util';
import type { RulesetIndex } from '../sim/rules';
import type { EngineState, Entity } from '../sim/state';
import { MAX_KNOWN, type AiPlayer } from './schema';

/**
 * The fog gate. This is the only file of the AI that walks `state.entities` to learn about the world: it hands the managers
 * a `View` that holds
 *   - the AI's own entities (an owner may always read its own),
 *   - hostile units and buildings that the owner can see through the fog right now (`isEntityVisibleTo`, the same query a
 *     player's client uses), or every hostile entity when the labelled `cheat.fog` flag is on,
 *   - resource nodes on tiles the owner has explored (terrain memory; an amount is read only while the node is in sight).
 * Everything the AI remembers about enemy buildings is written into its own state (`known`), from what it saw.
 * A test scans the other AI files and fails if one of them reads `state.entities` as well.
 */

export interface View {
  readonly tick: number;
  readonly me: number;
  readonly units: Entity[];
  readonly buildings: Entity[];
  readonly workers: Entity[];
  /** Own land and air army units: every unit that is not a worker, a ship or a transport. */
  readonly army: Entity[];
  /** Own warships (naval layer, not transports). The fleet manager (`naval.ts`) commands them; the army manager never does. */
  readonly ships: Entity[];
  /** Own transports (any layer). */
  readonly transports: Entity[];
  /** Finished town halls. */
  readonly halls: Entity[];
  /** Own buildings under construction. */
  readonly sites: Entity[];
  /** Own buildings by definition: finished plus under construction. */
  readonly have: Map<string, number>;
  /** Own finished buildings by definition. */
  readonly done: Map<string, number>;
  /** Own units by definition: alive plus queued. */
  readonly unitsBy: Map<string, number>;
  queuedWorkers: number;
  queuedArmy: number;
  /** Resource nodes on explored ground that still have something (as far as the AI can tell). */
  readonly nodes: Entity[];
  /** Hostile units and buildings in sight. */
  readonly seen: Entity[];
  readonly seenUnits: Entity[];
  /** Centre of the first finished town hall (milli-tiles), or the start position. */
  home: { x: number; y: number };
}

const emptyView = (tick: number, me: number): View => ({
  tick, me, units: [], buildings: [], workers: [], army: [], ships: [], transports: [], halls: [], sites: [], have: new Map(), done: new Map(), unitsBy: new Map(),
  queuedWorkers: 0, queuedArmy: 0, nodes: [], seen: [], seenUnits: [], home: { x: 0, y: 0 },
});

const valueMemo = new WeakMap<Ruleset, Map<string, number>>();

/** Worth of a unit or building definition: the sum of its cost. Integer; the AI compares armies with it. */
export function defValue(rx: RulesetIndex, defId: string): number {
  let m = valueMemo.get(rx.ruleset);
  if (!m) valueMemo.set(rx.ruleset, (m = new Map()));
  let v = m.get(defId);
  if (v === undefined) {
    const d = rx.units.get(defId) ?? rx.buildings.get(defId);
    v = 0;
    if (d) for (const r in d.cost) v += d.cost[r] as number;
    m.set(defId, v);
  }
  return v;
}

/** Fighting worth of an entity: its definition's value scaled by the hit points it has left (at least a quarter). */
export function fightValue(rx: RulesetIndex, e: Entity): number {
  const pct = e.maxHp > 0 ? Math.max(25, Math.trunc(((e.hp + e.shield) * 100) / (e.maxHp + e.maxShield))) : 100;
  return Math.trunc((defValue(rx, e.defId) * pct) / 100);
}

const isArmed = (rx: RulesetIndex, e: Entity): boolean => {
  const d = rx.units.get(e.defId) ?? rx.buildings.get(e.defId);
  return !!d && d.attack !== null;
};

/** Is this hostile entity worth counting as enemy strength: an armed fighter that is not a worker, or an armed building. */
export const isThreat = (rx: RulesetIndex, e: Entity): boolean => e.role !== 'worker' && isArmed(rx, e);

/**
 * Builds the view and updates the AI's memory (known enemy buildings, first contact, the last enemy army estimate). Called once
 * per decision. Own entities are read freely; everything else goes through the visibility query.
 */
export function observe(state: EngineState, rx: RulesetIndex, ai: AiPlayer): View {
  const me = ai.player;
  const tick = state.tick;
  const v = emptyView(tick, me);
  const seeAll = ai.cheat.fog;
  const seenBuildings = new Set<number>();
  let threatValue = 0;
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.hp <= 0 && e.kind !== 'resource') continue;
    if (e.owner === me) {
      if (e.kind === 'unit') {
        v.units.push(e);
        if (e.role === 'worker') v.workers.push(e);
        else if (e.role === 'transport') v.transports.push(e);
        else if (e.layer === 'naval') v.ships.push(e);
        else v.army.push(e);
        v.unitsBy.set(e.defId, (v.unitsBy.get(e.defId) ?? 0) + 1);
      } else if (e.kind === 'building') {
        v.buildings.push(e);
        v.have.set(e.defId, (v.have.get(e.defId) ?? 0) + 1);
        if (e.construction === null) {
          v.done.set(e.defId, (v.done.get(e.defId) ?? 0) + 1);
          if (e.role === 'town-hall') v.halls.push(e);
        } else v.sites.push(e);
        for (const q of e.queue) {
          if (q.kind !== 'train') continue;
          v.unitsBy.set(q.def, (v.unitsBy.get(q.def) ?? 0) + 1);
          const d = rx.units.get(q.def);
          if (d?.role === 'worker') v.queuedWorkers++;
          else if (d?.role !== 'transport' && d?.layer !== 'naval') v.queuedArmy++;
        }
      }
      continue;
    }
    if (e.kind === 'resource') {
      if (e.node && (seeAll || isTileExplored(state, me, fdiv(e.x, TILE), fdiv(e.y, TILE)))) v.nodes.push(e);
      continue;
    }
    if ((e.kind !== 'unit' && e.kind !== 'building') || !isEnemy(state, me, e.owner)) continue;
    if (!seeAll && !isEntityVisibleTo(state, me, e)) continue;
    v.seen.push(e);
    if (e.kind === 'unit') {
      v.seenUnits.push(e);
      if (isThreat(rx, e)) threatValue += fightValue(rx, e);
    } else {
      seenBuildings.add(e.id);
      if (isThreat(rx, e)) threatValue += fightValue(rx, e);
      remember(ai, e, tick);
    }
  }
  v.home = homeOf(state, v, ai);
  if (v.seen.length > 0 && ai.contact < 0) ai.contact = tick;
  if (threatValue > 0) ai.enemy = { value: threatValue, at: tick };
  forget(state, ai, seenBuildings, seeAll);
  return v;
}

function homeOf(state: EngineState, v: View, ai: AiPlayer): { x: number; y: number } {
  const hall = v.halls[0];
  if (hall) return { x: hall.x, y: hall.y };
  const s = state.map.starts[ai.player];
  return { x: (s?.x ?? 0) * TILE + 500, y: (s?.y ?? 0) * TILE + 500 };
}

/** Writes or refreshes a known enemy building, newest last, at most MAX_KNOWN. */
function remember(ai: AiPlayer, e: Entity, tick: number): void {
  const x = fdiv(e.x, TILE);
  const y = fdiv(e.y, TILE);
  const i = ai.known.findIndex((k) => k.id === e.id);
  const entry = { id: e.id, def: e.defId, owner: e.owner, x, y, seen: tick };
  if (i >= 0) ai.known.splice(i, 1);
  else if (ai.known.length >= MAX_KNOWN) ai.known.shift();
  ai.known.push(entry);
}

/** Drops remembered buildings whose ground is in sight now but which were not seen: they are gone. */
function forget(state: EngineState, ai: AiPlayer, seen: ReadonlySet<number>, seeAll: boolean): void {
  if (ai.known.length === 0) return;
  ai.known = ai.known.filter((k) => seen.has(k.id) || !(seeAll || isTileVisible(state, ai.player, k.x, k.y)));
}

/** Best guess of the enemy army the AI will meet: the last sighting, grown a little with time since. Integer. */
export function enemyEstimate(ai: AiPlayer, tick: number): number {
  return ai.enemy.value + Math.min(600, Math.trunc((tick - ai.enemy.at) / 10));
}
