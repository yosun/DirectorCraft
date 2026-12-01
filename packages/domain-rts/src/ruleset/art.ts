import { ROLES, ROLE_TABLE, type Role } from './roles';
import type { Ruleset } from './schema';

/**
 * Art slot table: one slot per `ruleset x faction x subject x state x direction`. Art (bundled, hand-drawn or generated)
 * is keyed by the slot id, so a template remaps either game. The table is derived from a ruleset and is deterministic.
 *
 * Facings: five are drawn (N, NE, E, SE, S) and the other three are mirrors (NW of NE, W of E, SW of SE), so art is
 * authored for 5 and shown at 8.
 */

export const STORED_FACINGS = ['n', 'ne', 'e', 'se', 's'] as const;
export const FACINGS_8 = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const;
export type StoredFacing = (typeof STORED_FACINGS)[number];
export type Facing = (typeof FACINGS_8)[number];
export type ArtDirection = StoredFacing | 'none';

const MIRRORED: Readonly<Record<'sw' | 'w' | 'nw', StoredFacing>> = { sw: 'se', w: 'e', nw: 'ne' };

/** Which stored facing draws `facing`, and whether to flip it horizontally. */
export function resolveFacing(facing: Facing): { readonly stored: StoredFacing; readonly mirrored: boolean } {
  const m = MIRRORED[facing as keyof typeof MIRRORED];
  return m ? { stored: m, mirrored: true } : { stored: facing as StoredFacing, mirrored: false };
}

export const ART_STATES = ['idle', 'move', 'attack', 'harvest', 'die', 'construct-1', 'construct-2', 'construct-3', 'icon', 'portrait', 'terrain-tile'] as const;
export type ArtState = (typeof ART_STATES)[number];
export const CONSTRUCT_STATES = ['construct-1', 'construct-2', 'construct-3'] as const;
/** Unit states drawn per facing. Every other state, and every non-unit subject, uses direction `none`. */
const DIRECTIONAL: ReadonlySet<ArtState> = new Set(['idle', 'move', 'attack', 'harvest', 'die']);

export const ART_NEUTRAL_FACTION = 'neutral';
/** A role id, or `terrain:<terrainId>`. */
export type ArtSubject = Role | `terrain:${string}`;

export interface ArtSlotKey {
  readonly ruleset: string;
  readonly faction: string;
  readonly subject: ArtSubject;
  readonly state: ArtState;
  readonly direction: ArtDirection;
}

export interface ArtSlot {
  /** `ruleset/faction/subject/state/direction`. */
  readonly id: string;
  readonly key: ArtSlotKey;
  /** Animation frames in the slot's strip (terrain: the number of tile variants). */
  readonly frames: number;
  /** Pixel size of one frame. */
  readonly cell: { readonly w: number; readonly h: number };
}

export interface ArtSlotTable {
  readonly ruleset: string;
  readonly slots: readonly ArtSlot[];
}

export const TILE_PX = 32;
const FRAMES: Readonly<Partial<Record<ArtState, number>>> = { move: 4, attack: 4, harvest: 4, die: 4 };
const UNIT_CELL = { w: 64, h: 64 };
const ICON_CELL = { w: 48, h: 48 };
const PORTRAIT_CELL = { w: 64, h: 64 };
const NODE_CELL = { w: 64, h: 64 };

export const artSlotId = (k: ArtSlotKey): string => `${k.ruleset}/${k.faction}/${k.subject}/${k.state}/${k.direction}`;

const slot = (key: ArtSlotKey, cell: ArtSlot['cell'], frames?: number): ArtSlot => ({ id: artSlotId(key), key, frames: frames ?? FRAMES[key.state] ?? 1, cell });

/** Only units have facings; buildings and nodes are drawn once per state. */
function* expand(ruleset: string, faction: string, subject: ArtSubject, states: readonly ArtState[], cell: ArtSlot['cell'], facings = false): Generator<ArtSlot> {
  for (const state of states) {
    const sized = state === 'icon' ? ICON_CELL : state === 'portrait' ? PORTRAIT_CELL : cell;
    if (facings && DIRECTIONAL.has(state)) for (const direction of STORED_FACINGS) yield slot({ ruleset, faction, subject, state, direction }, sized);
    else yield slot({ ruleset, faction, subject, state, direction: 'none' }, sized);
  }
}

const byId = <T extends { id: string }>(a: readonly T[]): T[] => [...a].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));

/**
 * Every art slot a ruleset needs. Order is fixed: factions by id, then subjects in role-table order, then states in
 * ART_STATES order, then stored facings; then neutral node slots in role-table order, then terrain by id.
 * Roles a faction marks unused produce no slots.
 */
export function enumerateArtSlots(ruleset: Ruleset): ArtSlotTable {
  const out: ArtSlot[] = [];
  const unitsById = new Map(ruleset.units.map((u) => [u.id, u]));
  const buildingsById = new Map(ruleset.buildings.map((b) => [b.id, b]));
  const liftoff = ruleset.hooks.find((h) => h.kind === 'liftoff');

  for (const f of byId(ruleset.factions)) {
    for (const role of ROLES) {
      const info = ROLE_TABLE[role];
      if (info.category === 'node') continue;
      const m = f.roles[role as keyof typeof f.roles];
      if (!m || !('def' in m)) continue;
      if (info.category === 'unit') {
        const u = unitsById.get(m.def);
        if (!u) continue;
        const states: ArtState[] = ['idle', 'move'];
        if (u.attack) states.push('attack');
        if (u.harvest) states.push('harvest');
        states.push('die', 'icon', 'portrait');
        out.push(...expand(ruleset.id, f.id, role, ART_STATES.filter((s) => states.includes(s)), UNIT_CELL, true));
      } else {
        const b = buildingsById.get(m.def);
        if (!b) continue;
        const states: ArtState[] = ['idle', ...CONSTRUCT_STATES, 'die', 'icon', 'portrait'];
        if (b.attack) states.push('attack');
        // a building that lifts off is drawn in flight
        if (liftoff?.kind === 'liftoff' && liftoff.buildings.includes(b.id)) states.push('move');
        out.push(...expand(ruleset.id, f.id, role, ART_STATES.filter((s) => states.includes(s)), { w: b.footprint.w * TILE_PX, h: b.footprint.h * TILE_PX }));
      }
    }
  }

  const usedNodes = new Set(ruleset.resources.map((x) => x.nodeRole));
  for (const role of ROLES) {
    if (ROLE_TABLE[role].category === 'node' && usedNodes.has(role as never)) out.push(...expand(ruleset.id, ART_NEUTRAL_FACTION, role, ['idle', 'die', 'icon'], NODE_CELL));
  }
  for (const t of byId(ruleset.terrain)) {
    out.push(slot({ ruleset: ruleset.id, faction: ART_NEUTRAL_FACTION, subject: `terrain:${t.id}`, state: 'terrain-tile', direction: 'none' }, { w: TILE_PX, h: TILE_PX }, t.variants));
  }
  return { ruleset: ruleset.id, slots: out };
}
