import type { BuildingDef } from '../ruleset';
import type { SystemContext } from './context';
import { canAfford, extractorOn, pay } from './economy';
import { emit, recomputeSupply, removeEntity } from './entities';
import { TILE, facingOf, fdiv, idiv } from './fixed';
import { isTileExplored, isTileVisible } from './fog';
import { inPowerField, needsPower, onCreep } from './hooks';
import { footprintOrigin, inBounds, isShore } from './map';
import { requestMove } from './move';
import { components, getNavGrid } from './path';
import { ruleParams } from './params';
import { edgeDist, hookOf, isAirborne, numData, popOrder, tileGap } from './production-util';
import type { ReasonCode } from './reasons';
import type { RulesetIndex } from './rules';
import { recomputeStats } from './tech';
import type { EngineState, Entity } from './state';

/**
 * Placement rules, construction and repair.
 *
 * A building is placed when the order is given: cost is paid then, the construction site appears (10 percent hit points, a
 * `construction` block) and the builder is sent to it. A site nobody works on does not progress; `cancel-build` refunds it in
 * full. Where a faction's builder is consumed (see params) the builder becomes the building when it reaches the site and the site
 * then builds itself. Site `data` keys: `paid` (what was paid, a cost record), `bt` last tick a builder worked, `auto` 1 for a
 * self-building site.
 */

export interface PlaceOpts {
  /** A builder standing in the footprint is not "in the way", and it must be able to walk to the site (`unreachable-site` otherwise). */
  builder?: number;
  /** An entity that does not count as an obstacle (a building that is landing). */
  ignore?: number;
  /** Skip the fog rule (landing a building that was already placed). */
  skipFog?: boolean;
}

/** Why `def` cannot go with its footprint origin at (tx, ty) for `owner`, or null when it can. Pure. */
export function validatePlacement(state: EngineState, rx: RulesetIndex, owner: number, def: BuildingDef, tx: number, ty: number, opts: PlaceOpts = {}): ReasonCode | null {
  const t = state.tiles;
  const { w, h } = def.footprint;
  const params = ruleParams(rx.ruleset);
  for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) if (!inBounds(t, x, y)) return 'out-of-bounds';
  if (params.placementFog !== 'none' && !opts.skipFog) {
    const cx = tx + idiv(w, 2);
    const cy = ty + idiv(h, 2);
    if (params.placementFog === 'explored' && !isTileExplored(state, owner, cx, cy)) return 'not-explored';
    if (params.placementFog === 'visible' && !isTileVisible(state, owner, cx, cy)) return 'not-visible';
  }
  if (def.placeOn === 'resource-node') {
    let node: Entity | undefined;
    let taken = false;
    for (const k in state.entities) {
      const e = state.entities[k] as Entity;
      if (e.id === opts.ignore || e.fw === 0) continue;
      const o = footprintOrigin(e);
      if (o.tx !== tx || o.ty !== ty) continue;
      if (e.kind === 'resource' && e.role === 'node-vent' && !!e.node && def.dropOff.includes(e.node.resource)) node = e;
      else if (e.kind === 'building') taken = true;
    }
    if (!node) return 'needs-resource-node';
    if (taken || extractorOn(state, rx, node, owner)) return 'resource-node-taken';
    if (!node.node || node.node.amount <= 0) return 'node-empty';
  } else {
    let shore = false;
    for (let y = ty; y < ty + h; y++)
      for (let x = tx; x < tx + w; x++) {
        const i = y * t.w + x;
        if (t.structure[i] !== 0 && !(opts.ignore !== undefined && coveredBy(state, opts.ignore, x, y))) return 'occupied';
        if (!rx.buildable[t.terrain[i] as number]) return 'terrain-blocked';
        if (def.placeOn === 'shore' && isShore(rx, t, x, y)) shore = true;
      }
    if (def.placeOn === 'shore' && !shore) return 'needs-shore';
    for (const k in state.entities) {
      const u = state.entities[k] as Entity;
      if (u.kind !== 'unit' || u.layer !== 'ground' || u.id === opts.builder || u.id === opts.ignore) continue;
      const ux = fdiv(u.x, TILE);
      const uy = fdiv(u.y, TILE);
      if (ux >= tx && ux < tx + w && uy >= ty && uy < ty + h) return 'unit-in-the-way';
    }
  }

  const who = opts.builder !== undefined ? state.entities[opts.builder] : undefined;
  if (who && def.placeOn !== 'resource-node') {
    const g = getNavGrid(rx, t, 'ground');
    const comp = components(g);
    const here = comp[fdiv(who.y, TILE) * g.w + fdiv(who.x, TILE)] as number;
    if (here <= 0 || here !== (comp[(ty + idiv(h, 2)) * g.w + tx + idiv(w, 2)] as number)) return 'unreachable-site';
  }
  if (def.role === 'town-hall') {
    for (const k in state.entities) {
      const b = state.entities[k] as Entity;
      if (b.kind !== 'building' || b.role !== 'town-hall' || b.id === opts.ignore) continue;
      const o = footprintOrigin(b);
      if (tileGap(tx, ty, w, h, o.tx, o.ty, b.fw, b.fh) < params.townHallGapTiles) return 'too-close-to-base';
    }
  }
  if (def.dropOff.length > 0 && def.role !== 'extractor') {
    for (const k in state.entities) {
      const n = state.entities[k] as Entity;
      if (n.kind !== 'resource') continue;
      const o = footprintOrigin(n);
      if (tileGap(tx, ty, w, h, o.tx, o.ty, n.fw, n.fh) < params.dropOffNodeGapTiles) return 'too-close-to-resources';
    }
  }
  if (params.buildRadiusTiles > 0 && def.role !== 'town-hall') {
    let near = false;
    for (const k in state.entities) {
      const b = state.entities[k] as Entity;
      if (b.kind !== 'building' || b.owner !== owner || b.construction !== null || b.id === opts.ignore) continue;
      const o = footprintOrigin(b);
      if (tileGap(tx, ty, w, h, o.tx, o.ty, b.fw, b.fh) <= params.buildRadiusTiles) {
        near = true;
        break;
      }
    }
    if (!near) return 'too-far-from-base';
  }
  const cx = (tx * 2 + w) * 500;
  const cy = (ty * 2 + h) * 500;
  if (needsPower(rx, def.id) && !inPowerField(state, rx, owner, cx, cy)) return 'no-power-field';
  const larva = hookOf(rx.ruleset, 'larva-creep');
  if (larva && larva.factions.includes(def.faction) && def.role !== 'town-hall') {
    for (let y = ty; y < ty + h; y++) for (let x = tx; x < tx + w; x++) if (!onCreep(state, x, y, owner)) return 'needs-creep';
  }
  return null;
}

function coveredBy(state: EngineState, id: number, x: number, y: number): boolean {
  const e = state.entities[id];
  if (!e || e.fw === 0) return false;
  const o = footprintOrigin(e);
  return x >= o.tx && x < o.tx + e.fw && y >= o.ty && y < o.ty + e.fh;
}

/**
 * The valid origin for `defId` nearest to (nearTx, nearTy), scanning rings outward up to `maxRing`; ties go to the scan order
 * (top to bottom, left to right). Null when none. For the AI, tests and a "build here" helper in the UI.
 */
export function findPlacement(state: EngineState, rx: RulesetIndex, owner: number, defId: string, nearTx: number, nearTy: number, maxRing = 12, opts: PlaceOpts = {}): { tx: number; ty: number } | null {
  const def = rx.buildings.get(defId);
  if (!def) return null;
  for (let r = 0; r <= maxRing; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (validatePlacement(state, rx, owner, def, nearTx + dx, nearTy + dy, opts) === null) return { tx: nearTx + dx, ty: nearTy + dy };
      }
  return null;
}

// ------------------------------------------------------------------------------------------------------------ construction

const ADJ = 1500;
const ADJ_NEAR = 2600;
const nearSite = (e: Entity, t: Entity): boolean => {
  const d = edgeDist(e.x, e.y, t);
  return d <= ADJ || (e.nav !== null && e.nav.state === 'arrived' && d <= ADJ_NEAR);
};

/** Hit points a site has reached at `progress` of `total`: from 10 percent to full. */
const growth = (maxHp: number, progress: number, total: number): number => {
  const base = Math.max(1, idiv(maxHp, 10));
  return base + idiv((maxHp - base) * progress, total);
};

function advance(ctx: SystemContext, site: Entity): void {
  const { state, rx, tick } = ctx;
  const c = site.construction;
  if (!c) return;
  const before = growth(site.maxHp, c.progress, c.total);
  c.progress++;
  site.hp = Math.min(site.maxHp, site.hp + Math.max(0, growth(site.maxHp, c.progress, c.total) - before));
  if (c.progress < c.total) return;
  const builders = c.builders;
  site.construction = null;
  site.hp = Math.min(site.maxHp, Math.max(site.hp, 1));
  delete site.data.bt;
  delete site.data.auto;
  recomputeStats(state, rx, site);
  recomputeSupply(state, rx);
  emit(state, { type: 'complete', tick, id: site.id, defId: site.defId, owner: site.owner });
  for (const id of builders) {
    const b = state.entities[id];
    const o = b?.orders[0];
    if (b && o && ((o.type === 'build' && o.site === site.id) || (o.type === 'repair' && o.target === site.id))) popOrder(b);
  }
}

/** Sends builders to their sites, starts and advances construction, and completes it. */
export function constructionSystem(ctx: SystemContext): void {
  const { state, rx, tick } = ctx;
  if (state.match.status === 'ended') return;
  const params = ruleParams(rx.ruleset);
  const ids = Object.keys(state.entities);
  for (const k of ids) {
    const e = state.entities[k] as Entity | undefined;
    if (!e || e.kind !== 'unit' || e.hp <= 0) continue;
    const o = e.orders[0];
    if (!o || (o.type !== 'build' && o.type !== 'repair')) continue;
    const siteId = o.type === 'build' ? o.site : o.target;
    const site = state.entities[siteId];
    if (!site || site.kind !== 'building' || site.owner !== e.owner || site.hp <= 0 || (o.type === 'build' && site.construction === null)) {
      popOrder(e);
      continue;
    }
    if (o.type === 'repair' && site.construction === null) continue; // repair is handled by repairSystem
    if (!nearSite(e, site)) {
      if (e.nav && e.nav.state === 'failed') popOrder(e);
      else requestMove(e, site.x, site.y, 0, 0);
      continue;
    }
    e.nav = null;
    e.facing = facingOf(site.x - e.x, site.y - e.y, e.facing);
    const c = site.construction as NonNullable<Entity['construction']>;
    if (params.builderConsumedFactions.includes(e.faction)) {
      site.data.auto = 1;
      emit(state, { type: 'death', tick, id: e.id, defId: e.defId, owner: e.owner, killer: -1 });
      removeEntity(state, e.id);
      recomputeSupply(state, rx);
      continue;
    }
    if (!c.builders.includes(e.id)) c.builders.push(e.id);
    site.data.bt = tick;
  }
  for (const k of ids) {
    const site = state.entities[k] as Entity | undefined;
    if (!site || site.kind !== 'building' || site.construction === null || site.hp <= 0) continue;
    if (site.data.auto === 1 || numData(site, 'bt') === tick) advance(ctx, site);
  }
}

// ----------------------------------------------------------------------------------------------------------------- repair

/** Workers with a `repair` order restore a damaged building in 20 steps, paying `repairCostPct` percent of its cost over the whole repair. */
export function repairSystem(ctx: SystemContext): void {
  const { state, rx, tick } = ctx;
  if (state.match.status === 'ended') return;
  const params = ruleParams(rx.ruleset);
  for (const k of Object.keys(state.entities)) {
    const e = state.entities[k] as Entity | undefined;
    if (!e || e.kind !== 'unit' || e.hp <= 0) continue;
    const o = e.orders[0];
    if (!o || o.type !== 'repair') continue;
    const t = state.entities[o.target];
    if (!t || t.kind !== 'building' || t.owner !== e.owner || t.hp <= 0) {
      popOrder(e);
      continue;
    }
    if (t.construction !== null) continue; // resuming construction: constructionSystem
    if (t.hp >= t.maxHp) {
      popOrder(e);
      continue;
    }
    if (!nearSite(e, t)) {
      if (e.nav && e.nav.state === 'failed') popOrder(e);
      else requestMove(e, t.x, t.y, 0, 0);
      continue;
    }
    e.nav = null;
    const def = rx.buildings.get(t.defId);
    if (!def) {
      popOrder(e);
      continue;
    }
    const every = Math.max(1, idiv(def.buildTicks, 20));
    if ((tick + e.id) % every !== 0) continue;
    const cost: Record<string, number> = {};
    for (const r of Object.keys(def.cost)) cost[r] = idiv((def.cost[r] as number) * params.repairCostPct, 2000);
    const p = state.players[e.owner];
    if (!p || !canAfford(p, cost)) {
      emit(state, { type: 'alert', tick, owner: e.owner, alert: 'cannot-afford-repair', x: t.x, y: t.y });
      popOrder(e);
      continue;
    }
    pay(p, cost);
    t.hp = Math.min(t.maxHp, t.hp + Math.max(1, idiv(t.maxHp, 20)));
  }
}

/** Kept for callers that ask whether a building is built and on the ground. */
export const isOperational = (e: Entity): boolean => e.kind === 'building' && e.construction === null && !isAirborne(e) && e.hp > 0;
