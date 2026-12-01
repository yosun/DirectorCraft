import type { BuildingDef, Ruleset } from '../ruleset/schema';
import { indexRuleset } from '../sim/rules';
import { inBounds, isShore, footprintOrigin } from '../sim/map';
import { isTileExplored } from '../sim/fog';
import { validatePlacement } from '../sim/build';
import { reasonText } from '../sim/reasons';
import type { EngineState, Entity } from '../sim/state';

export interface PlacementCell {
  readonly tx: number;
  readonly ty: number;
  readonly ok: boolean;
}

export interface PlacementEval {
  readonly def: BuildingDef;
  /** Footprint origin tile. */
  readonly tx: number;
  readonly ty: number;
  readonly cells: readonly PlacementCell[];
  readonly valid: boolean;
  /** Plain-words reason, set when not valid. */
  readonly reason?: string;
}

/** Archetype ids reach the renderer as `domain/def-id` (or the bare id); the ruleset keys on the bare id. */
export function buildingDefFor(ruleset: Ruleset, archetypeId: string): BuildingDef | undefined {
  const bare = archetypeId.split(/[/:]/).pop() ?? archetypeId;
  return ruleset.buildings.find((b) => b.id === bare);
}

/** Footprint origin that centres the footprint under a world point (tiles). */
export function snapFootprintOrigin(def: Pick<BuildingDef, 'footprint'>, wx: number, wy: number): { tx: number; ty: number } {
  return { tx: Math.round(wx - def.footprint.w / 2), ty: Math.round(wy - def.footprint.h / 2) };
}

/** What a blocked tile holds, in words: the resource that stands on it (a tree, a deposit), else a building. */
function blockerWords(state: EngineState, x: number, y: number): string {
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.kind !== 'resource' || e.fw === 0) continue;
    const o = footprintOrigin(e);
    if (x < o.tx || y < o.ty || x >= o.tx + e.fw || y >= o.ty + e.fh) continue;
    return e.role === 'node-timber' ? 'A tree is in the way.' : e.role === 'node-vent' ? 'A vent is in the way.' : 'A resource deposit is in the way.';
  }
  return 'Something is already built there.';
}

const groundUnitsOn = (state: EngineState, tx: number, ty: number, w: number, h: number): Entity | undefined => {
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.kind !== 'unit' || e.layer !== 'ground') continue;
    const ux = Math.floor(e.x / 1000);
    const uy = Math.floor(e.y / 1000);
    if (ux >= tx && ux < tx + w && uy >= ty && uy < ty + h) return e;
  }
  return undefined;
};

/**
 * Can `def` be raised with its footprint origin at (tx, ty), and which tiles are the problem. Mirrors the sim's own check
 * (`canPlaceFootprint`: buildable terrain, free structure layer, shore for shipyards) and adds what the sim leaves to the
 * caller: the player must have explored the ground, and no ground unit may stand on it. The surface's placement preview, when
 * there is one, has the last word on `valid` and `reason`; this supplies the per-tile picture.
 *
 * `valid` is the sim's own `validatePlacement`, the function the order is refused or accepted by (single source of truth,
 * G-RTS-173): the power field, the fog rule of the ruleset, the base radius, the gaps to bases and resources all count, so the
 * ghost can never promise a spot the order then refuses. The per-tile checks above only colour the cells and word the reason.
 */
export function evaluatePlacement(state: EngineState, ruleset: Ruleset, player: number, def: BuildingDef, tx: number, ty: number): PlacementEval {
  const rx = indexRuleset(ruleset);
  const t = state.tiles;
  const { w, h } = def.footprint;
  const cells: PlacementCell[] = [];
  let reason: string | undefined;
  const fail = (r: string): void => {
    reason ??= r;
  };

  if (def.placeOn === 'resource-node') {
    let node: Entity | undefined;
    for (const k in state.entities) {
      const e = state.entities[k] as Entity;
      if (e.kind === 'resource' && e.role === 'node-vent') {
        const o = footprintOrigin(e);
        if (o.tx === tx && o.ty === ty) {
          node = e;
          break;
        }
      }
    }
    for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) cells.push({ tx: x, ty: y, ok: node !== undefined });
    if (!node) fail(`${def.name} can only be built on a vent. Move the outline over one.`);
    return verdict(state, rx, player, def, tx, ty, cells, reason);
  }

  let shore = false;
  for (let y = ty; y < ty + h; y++) {
    for (let x = tx; x < tx + w; x++) {
      let ok = true;
      if (!inBounds(t, x, y)) {
        ok = false;
        fail('That spot is off the map.');
      } else {
        const i = y * t.w + x;
        if (player >= 0 && !isTileExplored(state, player, x, y)) {
          ok = false;
          fail('You have not explored that ground yet.');
        } else if (t.structure[i] !== 0) {
          ok = false;
          fail(blockerWords(state, x, y));
        } else if (!rx.buildable[t.terrain[i] as number]) {
          ok = false;
          const name = ruleset.terrain[t.terrain[i] as number]?.name ?? 'That ground';
          fail(`${name} cannot be built on.`);
        } else if (groundUnitsOn(state, x, y, 1, 1)) {
          ok = false;
          fail('A unit is in the way. Wait for it to move.');
        }
        if (def.placeOn === 'shore' && isShore(rx, t, x, y)) shore = true;
      }
      cells.push({ tx: x, ty: y, ok });
    }
  }
  if (def.placeOn === 'shore' && !shore && reason === undefined) fail(`${def.name} must touch the shore. Move the outline next to deep water.`);
  return verdict(state, rx, player, def, tx, ty, cells, reason);
}

/** The sim's refusals that are about the tiles themselves: the tile picture words these more exactly (it names the terrain, and says "not explored" for ground never seen). Every other code is worded by the sim, as the refused order is. */
const TILE_CODES: ReadonlySet<string> = new Set(['out-of-bounds', 'not-explored', 'not-visible', 'occupied', 'terrain-blocked', 'unit-in-the-way', 'needs-shore', 'needs-resource-node']);

/** The verdict is the sim's; see `evaluatePlacement`. */
function verdict(state: EngineState, rx: ReturnType<typeof indexRuleset>, player: number, def: BuildingDef, tx: number, ty: number, cells: readonly PlacementCell[], local: string | undefined): PlacementEval {
  const code = player >= 0 ? validatePlacement(state, rx, player, def, tx, ty) : null;
  if (code === null && (player >= 0 || local === undefined)) return { def, tx, ty, cells: cells.map((c) => (c.ok ? c : { ...c, ok: true })), valid: true };
  const reason = (code === null || TILE_CODES.has(code)) && local ? local : reasonText(code!);
  return { def, tx, ty, cells, valid: false, reason };
}
