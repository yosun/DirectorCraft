import { createCore, createManualClock, createMemoryStore, type Core, type DomainRegistration, type EventStore } from '@directorcraft/core';
import { getRuleset, type Ruleset, type RulesetId } from './ruleset';
import { registerRtsFantasy, registerRtsScifi, rtsHandleOf } from './register';
import type { RtsRuntime } from './runtime';
import { findPlacement, indexRuleset, type Entity } from './sim';

/** Test helpers for the runtime (not exported from the package). */

export interface Game {
  readonly id: RulesetId;
  readonly ruleset: Ruleset;
  readonly reg: DomainRegistration;
  readonly rt: RtsRuntime;
  core: Core;
  readonly store: EventStore;
  /** Calls an adapter registered on the domain received. Must stay 0: a replay never calls one. */
  readonly spy: { calls: number };
}

const register = (id: RulesetId): DomainRegistration => (id === 'rts-fantasy' ? registerRtsFantasy() : registerRtsScifi());

/** A core with one RTS domain on `store`, with a spy adapter registered so any call is counted. The runtime is attached (it loads what the store holds). */
export function mkGame(id: RulesetId, store: EventStore = createMemoryStore()): Game {
  const spy = { calls: 0 };
  const base = register(id);
  const reg: DomainRegistration = { ...base, adapters: [{ id: 'spy', label: 'Spy', submit: () => void spy.calls++ }] };
  // keep the handle (runtime, renderer) of the original registration
  const handle = rtsHandleOf(base)!;
  const core = createCore({ registrations: [reg], clock: createManualClock(1), store, session: { actor: 'player', grants: ['*'] } });
  handle.runtime.attach(core);
  return { id, ruleset: getRuleset(id), reg, rt: handle.runtime, core, store, spy };
}

/** Closes the game and opens a new core and runtime on the same store: what a page reload does. */
export function reload(g: Game): Game {
  g.rt.detach();
  return mkGame(g.id, g.store);
}

export interface SkirmishChoice {
  readonly seed?: number;
  readonly mapSize?: number;
  readonly aiCount?: number;
  readonly difficulty?: 'easy' | 'normal' | 'hard';
}

export function startGame(g: Game, c: SkirmishChoice = {}): void {
  const r = g.core.dispatch({ commandId: 'start', domain: g.id, capability: 'start-skirmish', entityIds: [], args: { seed: c.seed ?? 7, mapSize: c.mapSize ?? 64, aiCount: c.aiCount ?? 0, difficulty: c.difficulty ?? 'normal' } });
  if (!r.ok) throw new Error(`start-skirmish refused: ${r.rejection.reason}`);
}

// ----------------------------------------------------------------------------------------------------------------------- script

const own = (g: Game, pick: (e: Entity) => boolean): Entity[] => Object.values(g.rt.state().entities).filter((e) => e.owner === 0 && e.hp > 0 && pick(e));
const key = (e: Entity): string => `${e.kind === 'unit' ? 'u' : 'b'}${e.id}`;

/**
 * A scripted opening and attack for player 0, issued through the capabilities at fixed ticks (stable command ids, so doing the same
 * tick twice is a recorded replay and changes nothing). Everything it does it reads from the engine, so a run and a replay agree.
 */
export function scriptAt(g: Game, t: number): void {
  const { rt, core, ruleset, id } = g;
  const f = ruleset.factions[0]!;
  const def = (role: string): string => (f.roles[role as keyof typeof f.roles] as { def: string }).def;
  const s = rt.state();
  let n = 0;
  const send = (capability: string, entityIds: string[], args: unknown = {}, target?: Record<string, unknown>): void => {
    core.dispatch({ commandId: `sc-${t}-${n++}`, domain: id, capability, entityIds, args, ...(target ? { target } : {}), tick: t, origin: 'sdk' });
  };
  const workers = own(g, (e) => e.kind === 'unit' && e.role === 'worker');
  const hall = own(g, (e) => e.kind === 'building' && e.role === 'town-hall' && e.construction === null)[0];
  const mainRes = ruleset.resources[0]!.id;
  const nodeNear = (e: Entity): Entity | undefined =>
    Object.values(s.entities)
      .filter((x) => x.kind === 'resource' && x.defId === mainRes && x.node && x.node.amount > 0)
      .sort((a, b) => Math.hypot(a.x - e.x, a.y - e.y) - Math.hypot(b.x - e.x, b.y - e.y) || a.id - b.id)[0];
  const buildNear = (role: string, w: Entity | undefined, ox: number): void => {
    if (!w) return;
    const start = s.map.starts[0]!;
    const spot = findPlacement(s, indexRuleset(ruleset), 0, def(role), start.x + ox, start.y + 6, 12, { builder: w.id });
    if (spot) send(`build-${def(role)}`, [key(w)], { tx: spot.tx, ty: spot.ty });
  };
  if (t === 0 && hall) {
    // two workers on the main resource, the others on timber when the ruleset has it
    const second = ruleset.resources.find((r) => r.nodeRole === 'node-timber')?.id ?? mainRes;
    workers.forEach((w, i) => {
      const res = i < 3 ? mainRes : second;
      const node = Object.values(s.entities)
        .filter((x) => x.kind === 'resource' && x.defId === res && x.node && x.node.amount > 0)
        .sort((a, b) => Math.hypot(a.x - w.x, a.y - w.y) - Math.hypot(b.x - w.x, b.y - w.y) || a.id - b.id)[0];
      if (node) send('harvest', [key(w)], {}, { type: 'resource', entityId: `r${node.id}`, x: node.x, y: node.y });
    });
  }
  void nodeNear;
  if (t === 40) buildNear('supply', workers[0], -3);
  if (t === 120) buildNear('supply', workers[1], -6);
  if (t === 700) buildNear('production', workers[1] ?? workers[0], 4);
  if (t === 800 && hall) send(`train-${def('worker')}`, [key(hall)], { count: 2 });
  if (t > 0 && t % 100 === 0 && t >= 1500 && t < 2500) {
    const prod = own(g, (e) => e.kind === 'building' && e.role === 'production' && e.construction === null)[0];
    if (prod) send(`train-${def('melee')}`, [key(prod)], { count: 2 });
  }
  if (t === 2000) {
    const army = own(g, (e) => e.kind === 'unit' && e.role === 'melee').map(key);
    if (army.length) send('set-stance', army, { stance: 'aggressive' });
  }
  if (t === 2200 || t === 2800) {
    const army = own(g, (e) => e.kind === 'unit' && e.role === 'melee').map(key);
    const foe = s.map.starts[1]!;
    if (army.length) send('attack-move', army, { queue: false }, { type: 'map-point', x: foe.x * 1000 + 500, y: foe.y * 1000 + 500, tx: foe.x, ty: foe.y });
  }
  if (t === 2500) {
    const army = own(g, (e) => e.kind === 'unit' && e.role === 'melee').map(key);
    const st = s.map.starts[0]!;
    if (army.length) send('patrol', army, { queue: false }, { type: 'map-point', x: (st.x + 6) * 1000 + 500, y: (st.y + 6) * 1000 + 500, tx: st.x + 6, ty: st.y + 6 });
  }
  if (t === 2900 && hall) send('rally', [key(hall)], {}, { type: 'map-point', x: 20500, y: 20500, tx: 20, ty: 20 });
}

/** Steps tick by tick, running the script at each tick before the step, until the engine is at `tick`. */
export function playTo(g: Game, tick: number, script: (g: Game, t: number) => void = scriptAt): void {
  while ((g.rt.tick() ?? 0) < tick && g.rt.status().kind === 'running') {
    script(g, g.rt.tick() ?? 0);
    g.rt.stepTicks(1);
  }
}
