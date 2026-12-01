import { ART_NEUTRAL_FACTION, FACINGS_8, artSlotId, enumerateArtSlots, resolveFacing, type ArtSlot, type ArtState, type StoredFacing } from '../ruleset/art';
import type { Role } from '../ruleset/roles';
import type { Ruleset } from '../ruleset/schema';
import type { Entity } from '../sim/state';
import type { ArtPoseState } from './placeholderArt';
import type { CanvasLike } from './canvasTypes';

/** What to draw for one entity: which art slot, which frame, flipped or not. */
export interface SpriteSpec {
  readonly role: Role;
  readonly kind: 'unit' | 'building' | 'node';
  /** Art slot id to ask the art pack for. */
  readonly slotId: string;
  /** Slot id of the idle pose, the fallback when the pack lacks the animated one. */
  readonly idleSlotId: string;
  readonly state: ArtState;
  readonly pose: ArtPoseState;
  readonly stored: StoredFacing;
  readonly mirrored: boolean;
  readonly frame: number;
  readonly stage: 0 | 1 | 2 | 3 | 'rubble';
  readonly carrying: boolean;
}

const slotTables = new WeakMap<Ruleset, ReadonlyMap<string, ArtSlot>>();
/** Frame count and cell size of a slot, from the ruleset's art slot table (built once per ruleset). */
export function slotOf(ruleset: Ruleset, id: string): ArtSlot | undefined {
  let m = slotTables.get(ruleset);
  if (!m) slotTables.set(ruleset, (m = new Map(enumerateArtSlots(ruleset).slots.map((s) => [s.id, s]))));
  return m.get(id);
}

const BUILDING_ROLES: ReadonlySet<string> = new Set(['town-hall', 'supply', 'production', 'tech', 'air-field', 'shipyard', 'defence-tower', 'extractor']);

/** Role of an entity. A corpse carries the def id of what died; a projectile has no role. */
export function roleOf(e: Entity, ruleset: Ruleset): Role | '' {
  if (e.role) return e.role as Role;
  const u = ruleset.units.find((d) => d.id === e.defId);
  if (u) return u.role;
  const b = ruleset.buildings.find((d) => d.id === e.defId);
  return b ? b.role : '';
}

export const isBuildingRole = (role: string): boolean => BUILDING_ROLES.has(role);

const ticksFrame = (tick: number, id: number): number => ((tick + id) >> 1) & 3;

/**
 * Chooses the pose from what the entity is doing. The engine has no "animation state", so it is inferred: walking when the
 * movement system has a moving `nav`; attacking when the active order is an attack and the unit is standing; working (the
 * harvest strip) when it is gathering, building or repairing and standing. Everything else is idle.
 */
export function unitPose(e: Entity): ArtPoseState {
  if (e.kind === 'corpse') return 'die';
  const moving = e.nav !== null && (e.nav.state === 'moving' || e.nav.state === 'pending');
  if (moving) return 'move';
  const o = e.orders[0];
  if (!o) return 'idle';
  if (o.type === 'attack') return 'attack';
  if (o.type === 'gather' || o.type === 'build' || o.type === 'repair') return 'harvest';
  return 'idle';
}

/** Construction stage 1..3 from progress, or 0 when complete. */
export function constructionStage(e: Pick<Entity, 'construction'>): 0 | 1 | 2 | 3 {
  const c = e.construction;
  if (!c) return 0;
  const f = c.total > 0 ? c.progress / c.total : 1;
  return f < 1 / 3 ? 1 : f < 2 / 3 ? 2 : 3;
}

export interface SpriteContext {
  readonly ruleset: Ruleset;
  readonly tick: number;
  readonly reducedMotion: boolean;
}

export function spriteSpec(e: Entity, cx: SpriteContext): SpriteSpec | null {
  if (e.kind === 'projectile') return null;
  const role = roleOf(e, cx.ruleset);
  if (!role) return null;
  const stored = resolveFacing(FACINGS_8[e.facing] ?? 's');
  const building = isBuildingRole(role);
  const node = role.startsWith('node-');
  const kind = node ? 'node' : building ? 'building' : 'unit';
  const faction = node ? ART_NEUTRAL_FACTION : e.faction;
  const rid = cx.ruleset.id;
  let state: ArtState = 'idle';
  let pose: ArtPoseState = 'idle';
  let stage: SpriteSpec['stage'] = 0;
  let frame = 0;
  if (kind === 'unit') {
    pose = unitPose(e);
    state = pose;
    if (pose === 'die') {
      frame = Math.min(3, Math.floor(Math.max(0, cx.tick - e.bornTick) / 3));
    } else if (pose === 'move') frame = cx.reducedMotion ? 1 : ticksFrame(cx.tick, e.id);
    else if (pose !== 'idle') frame = cx.reducedMotion ? 2 : ticksFrame(cx.tick, e.id);
  } else if (kind === 'building') {
    if (e.kind === 'corpse') {
      stage = 'rubble';
      state = 'die';
    } else {
      stage = constructionStage(e);
      state = stage === 0 ? 'idle' : (`construct-${stage}` as ArtState);
    }
  }
  const direction = kind === 'unit' ? stored.stored : 'none';
  const slotId = artSlotId({ ruleset: rid, faction, subject: role, state, direction });
  const idleSlotId = artSlotId({ ruleset: rid, faction, subject: role, state: 'idle', direction });
  return { role, kind, slotId, idleSlotId, state, pose, stored: stored.stored, mirrored: stored.mirrored, frame, stage, carrying: e.carry !== null && e.carry.amount > 0 };
}

/**
 * Small LRU of prepared sprites (offscreen canvases) so a unit costs one `drawImage` per frame. Keys carry everything that
 * changes the picture (role, style, pose, frame, facing, team, size, tokens).
 */
export class SpriteCache {
  private readonly map = new Map<string, CanvasLike>();
  constructor(private readonly max = 640) {}

  get(key: string, make: () => CanvasLike): CanvasLike {
    const hit = this.map.get(key);
    if (hit) {
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }
    const made = make();
    this.map.set(key, made);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
    return made;
  }

  clear(): void {
    this.map.clear();
  }
  get size(): number {
    return this.map.size;
  }
}
