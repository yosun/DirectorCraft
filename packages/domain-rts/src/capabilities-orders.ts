import type { StateView } from '@directorcraft/core';
import type { Ruleset } from './ruleset';
import { cloneState, indexRuleset, larvaInfo, type EngineCommand, type EngineState } from './sim';
import { commandsSystem } from './sim/commands';
import type { SystemContext } from './sim/context';
import { engineIdOf } from './runtime-state';
import { reasonWords, type DomainReasonCode } from './reasons-ui';

/**
 * Player orders as engine commands. One function turns what the dispatcher journaled (selected core entity ids, a typed target,
 * the capability's arguments, the tick stamp) into `EngineCommand`s, and it is the only one: `execute` uses it to record the order
 * and the prerequisite uses it to try the order on a copy of the engine first, so the sentence a player reads is the engine's own.
 */

export type OrderKind =
  | 'move'
  | 'attack-move'
  | 'patrol'
  | 'stop'
  | 'hold'
  | 'follow'
  | 'attack'
  | 'harvest'
  | 'return-cargo'
  | 'repair'
  | 'set-stance'
  | 'self-destruct'
  | 'build'
  | 'train'
  | 'cancel-train'
  | 'cancel-build'
  | 'research'
  | 'rally'
  | 'cast'
  | 'liftoff'
  | 'land'
  | 'upgrade'
  | 'load'
  | 'unload'
  | 'autocast'
  | 'resign';

export interface OrderTarget {
  readonly type: string;
  readonly x?: number;
  readonly y?: number;
  readonly tx?: number;
  readonly ty?: number;
  readonly entityId?: string;
}

export interface OrderInput {
  readonly kind: OrderKind;
  readonly ids: readonly string[];
  readonly target?: OrderTarget | undefined;
  readonly args: Readonly<Record<string, unknown>>;
  readonly tick: number;
  readonly player: number;
  readonly view: StateView;
  /** Definition the capability is bound to: a unit to train, a building to build, an upgrade, a spell. */
  readonly def?: string;
  /** The live engine, for the orders that need a position the thin core entities do not carry ("unload here"). */
  readonly engine?: EngineState | undefined;
  readonly ruleset: Ruleset;
}

const MAX_IDS = 400;
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : d);

const numericIds = (ids: readonly string[], prefixes: string): number[] => {
  const out: number[] = [];
  for (const k of ids) {
    if (!prefixes.includes(k[0] ?? '?')) continue;
    const n = engineIdOf(k);
    if (n !== null) out.push(n);
  }
  // G-RTS-74: the core sorts the selection as strings ("u10" before "u2") and loses the order it was made in. The engine gets the ids in
  // numeric order, lowest first, so "the first unit" of an order is the oldest one and never depends on how the strings sort.
  return out.sort((a, b) => a - b).slice(0, MAX_IDS);
};

/** Core entity props written at sync: `kind`, `owner`, `defId`. */
const propsOf = (view: StateView, id: string): { kind?: string; owner?: number; defId?: string } => (view.entity(id)?.props ?? {}) as { kind?: string; owner?: number; defId?: string };

/**
 * The engine commands for an order, or a reason code when it cannot even be formed (no target, nobody who can do it).
 * Pure: reads only its input. The engine decides everything else (cost, supply, range, requirements) when it applies the command.
 */
export function toEngineCommands(i: OrderInput): EngineCommand[] | DomainReasonCode {
  const base = { tick: i.tick, player: i.player };
  const queue = i.args.queue === true;
  const point = (): { x: number; y: number } | null => (i.target && typeof i.target.x === 'number' && typeof i.target.y === 'number' ? { x: Math.trunc(i.target.x), y: Math.trunc(i.target.y) } : null);
  const targetId = (): number | null => (i.target?.entityId ? engineIdOf(i.target.entityId) : null);
  const units = numericIds(i.ids, 'u');
  const buildings = numericIds(i.ids, 'b');
  const make = (c: unknown): EngineCommand[] => [c as EngineCommand];
  switch (i.kind) {
    case 'move':
    case 'attack-move': {
      const p = point();
      if (!p) return 'no-target';
      return units.length ? make({ ...base, type: i.kind, ids: units, x: p.x, y: p.y, queue, formation: true }) : 'nothing-to-do';
    }
    case 'patrol': {
      const p = point();
      if (!p) return 'no-target';
      return units.length ? make({ ...base, type: 'patrol', ids: units, x: p.x, y: p.y, queue }) : 'nothing-to-do';
    }
    case 'stop':
    case 'hold':
    case 'return-cargo':
      return units.length ? make({ ...base, type: i.kind, ids: units }) : 'nothing-to-do';
    case 'self-destruct': {
      const ids = numericIds(i.ids, 'ub');
      return ids.length ? make({ ...base, type: 'self-destruct', ids }) : 'nothing-to-do';
    }
    case 'set-stance': {
      const stance = i.args.stance;
      return units.length && typeof stance === 'string' ? make({ ...base, type: 'set-stance', ids: units, stance }) : units.length ? 'bad-target' : 'nothing-to-do';
    }
    case 'follow':
    case 'attack':
    case 'repair': {
      const t = targetId();
      if (t === null) return 'no-target';
      return units.length ? make({ ...base, type: i.kind, ids: units, target: t, queue }) : 'nothing-to-do';
    }
    case 'harvest': {
      const t = targetId();
      if (t === null) return 'no-target';
      return units.length ? make({ ...base, type: 'harvest', ids: units, node: t, queue }) : 'nothing-to-do';
    }
    case 'build': {
      if (!i.def) return 'bad-target';
      const tx = num(i.args.tx, Number.NaN);
      const ty = num(i.args.ty, Number.NaN);
      if (Number.isNaN(tx) || Number.isNaN(ty)) return 'no-target';
      return units.length ? make({ ...base, type: 'build', ids: units, def: i.def, tx, ty, queue }) : 'no-builder';
    }
    case 'train':
    case 'research': {
      if (!i.def) return 'bad-target';
      const chosen = typeof i.args.building === 'string' ? engineIdOf(i.args.building) : (buildings[0] ?? null);
      if (chosen === null) return 'no-producer';
      if (i.kind === 'research') return make({ ...base, type: 'research', building: chosen, upgrade: i.def });
      // "train 3 workers": one engine command per unit, in the same tick, so the queue fills in order
      const count = Math.min(5, Math.max(1, num(i.args.count, 1)));
      return Array.from({ length: count }, () => ({ ...base, type: 'train', building: chosen, def: i.def }) as EngineCommand);
    }
    case 'cancel-train':
      return buildings.length ? buildings.map((b) => ({ ...base, type: 'cancel-train', building: b, index: num(i.args.index, -1) }) as EngineCommand) : 'no-producer';
    case 'cancel-build':
      return buildings.length ? buildings.map((b) => ({ ...base, type: 'cancel-build', site: b }) as EngineCommand) : 'no-producer';
    case 'rally': {
      const p = point();
      if (!p) return 'no-target';
      const hit = i.target?.entityId;
      const props = hit ? propsOf(i.view, hit) : {};
      // a resource node (workers harvest it) or one of the player's own units (new units follow it); anything else is a ground point
      const follow = hit && (props.kind === 'resource' || (props.kind === 'unit' && props.owner === i.player)) ? engineIdOf(hit) : null;
      return buildings.length ? buildings.map((b) => ({ ...base, type: 'rally', building: b, x: p.x, y: p.y, target: follow ?? 0 }) as EngineCommand) : 'no-producer';
    }
    case 'cast': {
      if (!i.def) return 'bad-target';
      const spell = i.ruleset.spells.find((s) => s.id === i.def);
      if (!spell) return 'bad-target';
      const p = point();
      const t = targetId();
      if (spell.target === 'unit' && t === null) return 'no-target';
      if (spell.target === 'point' && !p) return 'no-target';
      return units.length ? make({ ...base, type: 'cast', ids: units, spell: spell.id, target: spell.target === 'unit' ? (t ?? 0) : 0, x: spell.target === 'point' ? (p?.x ?? 0) : 0, y: spell.target === 'point' ? (p?.y ?? 0) : 0, queue }) : 'nothing-to-do';
    }
    case 'liftoff':
      return buildings.length ? buildings.map((b) => ({ ...base, type: 'liftoff', building: b }) as EngineCommand) : 'no-producer';
    case 'land': {
      const tx = i.target?.tx;
      const ty = i.target?.ty;
      if (typeof tx !== 'number' || typeof ty !== 'number') return 'no-target';
      // the clicked tile is the footprint centre; the engine wants the footprint's top-left tile
      const key = i.ids.find((k) => k.startsWith('b'));
      const b = key ? engineIdOf(key) : null;
      if (!key || b === null) return 'no-producer';
      const def = i.ruleset.buildings.find((d) => d.id === propsOf(i.view, key).defId);
      return make({ ...base, type: 'land', building: b, tx: tx - Math.floor((def?.footprint.w ?? 1) / 2), ty: ty - Math.floor((def?.footprint.h ?? 1) / 2) });
    }
    case 'upgrade':
      return buildings.length ? buildings.map((b) => ({ ...base, type: 'upgrade', building: b }) as EngineCommand) : 'no-producer';
    case 'load': {
      const t = targetId();
      if (t === null) return 'no-target';
      return units.length ? make({ ...base, type: 'load', ids: units, target: t }) : 'nothing-to-do';
    }
    case 'unload': {
      if (units.length === 0) return 'nothing-to-do';
      const passenger = typeof i.args.unit === 'string' ? engineIdOf(i.args.unit) : null;
      // "here" (and one passenger at a time from the panel) puts them down beside the transport
      if (i.def === 'here' || passenger !== null) {
        const ship = i.engine?.entities[units[0] as number];
        if (!ship) return 'no-target';
        return make({ ...base, type: 'unload', ids: units, x: ship.x, y: ship.y, unit: passenger ?? 0 });
      }
      const p = point();
      if (!p) return 'no-target';
      return make({ ...base, type: 'unload', ids: units, x: p.x, y: p.y, unit: 0 });
    }
    case 'autocast': {
      if (!i.def) return 'bad-target';
      return units.length ? make({ ...base, type: 'cast', ids: units, spell: i.def, target: 0, x: 0, y: 0, queue: false, auto: i.args.on !== false }) : 'nothing-to-do';
    }
    case 'resign':
      return make({ ...base, type: 'custom', name: 'resign', ids: [], queue: false, data: {} });
  }
}

/** What the auto-cast switch should do now: off when every selected caster has the spell on, on otherwise (journaled, so a replay does not look). */
export function nextAutoState(state: EngineState, keys: readonly string[], spell: string): boolean {
  const casters = keys.flatMap((k) => {
    const id = engineIdOf(k);
    const e = id === null ? undefined : state.entities[id];
    return e ? [e] : [];
  });
  return !(casters.length > 0 && casters.every((e) => Array.isArray(e.data.auto) && e.data.auto.includes(spell)));
}

/**
 * Tries the commands on a copy of the engine state and returns the plain-words reason of the first refusal, or null when they all
 * would take effect. The live engine is never touched. Cost is one state copy (about a millisecond at 400 units), so it runs once per
 * order and once per visible card button per game tick, not per frame.
 */
export function dryRun(state: EngineState, ruleset: Ruleset, cmds: readonly EngineCommand[]): string | null {
  if (state.match.status === 'ended') return reasonWords('match-ended');
  const draft = cloneState(state);
  const before = draft.events.length;
  const ctx: SystemContext = { state: draft, rx: indexRuleset(ruleset), ruleset, tick: draft.tick, commands: cmds.map((c) => ({ ...c, tick: draft.tick })), scratch: new Map() };
  commandsSystem(ctx);
  for (let n = before; n < draft.events.length; n++) {
    const ev = draft.events[n]!;
    if (ev.type === 'rejected') return ev.reason === 'no-larva' ? noLarvaText(state, ruleset, cmds) : reasonWords(ev.reason);
  }
  return null;
}

/** "No larva is ready yet (next in 8 s)": the engine knows when the nest hatches the next one (F-04). */
function noLarvaText(state: EngineState, ruleset: Ruleset, cmds: readonly EngineCommand[]): string {
  const c = cmds.find((x) => x.type === 'train') as { building?: number } | undefined;
  const nest = c?.building === undefined ? undefined : state.entities[c.building];
  const info = nest ? larvaInfo(ruleset, nest) : null;
  if (!info || info.nextInTicks === null) return reasonWords('no-larva');
  return `No larva is ready yet (next in ${Math.max(1, Math.ceil(info.nextInTicks / state.ticksPerSecond))} s). The nest holds ${info.count} of ${info.cap}.`;
}
