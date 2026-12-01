import { validatePlacement } from './build';
import type { SystemContext } from './context';
import { emit } from './entities';
import { approach, stepLength } from './fixed';
import { footprintCentre, footprintOrigin, setStructure } from './map';
import { hookOf, isAirborne, liftOf, type LiftData } from './production-util';
import type { ReasonCode } from './reasons';
import type { RulesetIndex } from './rules';
import type { EngineState, Entity } from './state';

/**
 * The liftoff hook. A building listed in the hook lifts for `liftTicks` (still on the ground, no longer working), then flies
 * as an air-layer entity and no longer blocks its tiles, goes where `land` sends it at `flySpeed`, lands for `landTicks` and is
 * a normal building again. The landing spot is checked when `land` is ordered and again when the landing starts; if it was taken
 * meanwhile the building hovers and an alert says so. State lives in `data.lift` (see `LiftData`).
 */

/** The building when it may lift off, else the reason. */
export function liftoffTarget(state: EngineState, rx: RulesetIndex, owner: number, id: number): Entity | ReasonCode {
  const b = state.entities[id];
  if (!b) return 'target-missing';
  if (b.kind !== 'building') return 'not-a-building';
  if (b.owner !== owner) return 'not-yours';
  const hook = hookOf(rx.ruleset, 'liftoff');
  if (!hook || !hook.factions.includes(b.faction) || !hook.buildings.includes(b.defId)) return 'not-liftable';
  if (b.construction !== null) return 'under-construction';
  if (isAirborne(b)) return 'is-lifted';
  if (b.queue.length > 0) return 'queue-not-empty';
  return b;
}

export function startLiftoff(rx: RulesetIndex, b: Entity): void {
  const hook = hookOf(rx.ruleset, 'liftoff');
  const lift: LiftData = { s: 'lifting', n: hook?.liftTicks ?? 1, dx: -1, dy: -1, rem: 0 };
  b.data.lift = lift as unknown as never;
  delete b.data.tt;
}

/** The airborne building and its destination centre when it may land with its footprint origin at (tx, ty), else the reason. */
export function landTarget(state: EngineState, rx: RulesetIndex, owner: number, id: number, tx: number, ty: number): { b: Entity; x: number; y: number } | ReasonCode {
  const b = state.entities[id];
  if (!b) return 'target-missing';
  if (b.kind !== 'building') return 'not-a-building';
  if (b.owner !== owner) return 'not-yours';
  const lift = liftOf(b);
  if (!lift || lift.s !== 'air') return 'not-lifted';
  const def = rx.buildings.get(b.defId);
  if (!def) return 'unknown-building';
  const why = validatePlacement(state, rx, owner, def, tx, ty, { ignore: b.id });
  if (why) return why;
  const c = footprintCentre(tx, ty, def.footprint.w, def.footprint.h);
  return { b, x: c.x, y: c.y };
}

export function liftSystem(ctx: SystemContext): void {
  const { state, rx, tick } = ctx;
  if (state.match.status === 'ended') return;
  const hook = hookOf(rx.ruleset, 'liftoff');
  if (!hook) return;
  for (const k in state.entities) {
    const b = state.entities[k] as Entity;
    if (b.kind !== 'building' || b.hp <= 0) continue;
    const lift = liftOf(b);
    if (!lift) continue;
    if (lift.s === 'lifting') {
      if (--lift.n > 0) continue;
      const o = footprintOrigin(b);
      setStructure(state.tiles, o.tx, o.ty, b.fw, b.fh, 0);
      b.layer = 'air';
      lift.s = 'air';
      lift.n = 0;
    } else if (lift.s === 'air') {
      if (lift.dx < 0) continue;
      const sl = stepLength(hook.flySpeed, state.ticksPerSecond, lift.rem);
      lift.rem = sl.rem;
      const [nx, ny] = approach(b.x, b.y, lift.dx, lift.dy, sl.step);
      b.x = nx;
      b.y = ny;
      if (nx === lift.dx && ny === lift.dy) {
        const def = rx.buildings.get(b.defId);
        const o = footprintOrigin(b);
        if (def && validatePlacement(state, rx, b.owner, def, o.tx, o.ty, { ignore: b.id, skipFog: true }) === null) {
          lift.s = 'landing';
          lift.n = hook.landTicks;
          setStructure(state.tiles, o.tx, o.ty, b.fw, b.fh, 1); // the tiles are reserved from the start of the landing
        } else {
          lift.dx = -1;
          lift.dy = -1;
          emit(state, { type: 'alert', tick, owner: b.owner, alert: 'cannot-land-here', x: b.x, y: b.y });
        }
      }
    } else if (--lift.n <= 0) {
      b.layer = 'ground';
      delete b.data.lift;
    }
  }
}
