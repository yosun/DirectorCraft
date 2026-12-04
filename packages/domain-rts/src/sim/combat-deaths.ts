import type { SystemContext } from './context';
import { restoreStructure } from './economy';
import { emit, recomputeSupply, removeEntity } from './entities';
import { footprintOrigin } from './map';
import { ruleParams } from './params';
import { liftOf, numData } from './production-util';
import { refundQueue } from './production';
import { killCargo } from './transport';
import { blankEntity, type Entity } from './state';

/**
 * Removes what died. A unit or building at 0 hit points, or a summon past its `life`, leaves the table in the deaths system,
 * once: a `death` event (with the owner of the killer), the kill credit (`data.kills` of a killer that still lives), the queue
 * refund of a building, and a corpse that stays for a while and then goes with its own `death` event.
 */

function spawnCorpse(ctx: SystemContext, e: Entity, ticks: number): void {
  const { state, tick } = ctx;
  const c = blankEntity({
    id: state.nextId++,
    kind: 'corpse',
    defId: e.defId,
    role: '',
    faction: e.faction,
    owner: -1,
    layer: e.layer,
    x: e.x,
    y: e.y,
    hp: 0,
    maxHp: 0,
    sight: 0,
    bornTick: tick,
  });
  c.corpse = { ticksLeft: ticks };
  state.entities[c.id] = c;
  emit(state, { type: 'spawn', tick, id: c.id, kind: 'corpse', defId: c.defId, owner: -1, x: c.x, y: c.y });
}

/** Removes one dead unit or building and everything that goes with it. Safe to call for an id that is already gone. */
export function killEntity(ctx: SystemContext, id: number, corpse = true): boolean {
  const { state, tick, rx } = ctx;
  const e = state.entities[id];
  if (!e || (e.kind !== 'unit' && e.kind !== 'building')) return false;
  const killer = numData(e, 'kb') ?? -1;
  const killerUnit = numData(e, 'ku');
  emit(state, { type: 'death', tick, id: e.id, defId: e.defId, owner: e.owner, killer });
  if (killerUnit) {
    const k = state.entities[killerUnit];
    if (k && k.hp > 0) k.data.kills = (numData(k, 'kills') ?? 0) + 1;
  }
  const origin = e.fw > 0 ? footprintOrigin(e) : undefined;
  if (e.kind === 'unit') killCargo(ctx, e);
  if (e.kind === 'building') {
    refundQueue(state, e);
    // A building in the air has already given its tiles back; removing it must not clear tiles of someone else.
    const lift = liftOf(e);
    if (lift && lift.s === 'air') {
      e.fw = 0;
      e.fh = 0;
    }
  }
  removeEntity(state, e.id);
  if (origin) restoreStructure(state, origin.tx, origin.ty);
  const params = ruleParams(rx.ruleset);
  if (corpse && e.data.summoned !== 1) spawnCorpse(ctx, e, e.kind === 'building' ? params.buildingCorpseTicks : params.corpseTicks);
  return true;
}

export function deathsSystem(ctx: SystemContext): void {
  const { state, tick, rx } = ctx;
  if (state.match.status === 'ended') return;
  let supply = false;
  for (const k of Object.keys(state.entities)) {
    const e = state.entities[k] as Entity | undefined;
    if (!e) continue;
    if (e.kind === 'corpse' && e.corpse) {
      if (--e.corpse.ticksLeft <= 0) {
        emit(state, { type: 'death', tick, id: e.id, defId: e.defId, owner: -1, killer: -1 });
        removeEntity(state, e.id);
      }
      continue;
    }
    if (e.kind !== 'unit' && e.kind !== 'building') continue;
    const life = numData(e, 'life');
    if (e.hp > 0 && life !== undefined && tick >= life) {
      e.hp = 0;
      supply = killEntity(ctx, e.id, false) || supply;
      continue;
    }
    if (e.hp <= 0) supply = killEntity(ctx, e.id) || supply;
  }
  if (supply) recomputeSupply(state, rx);
}
