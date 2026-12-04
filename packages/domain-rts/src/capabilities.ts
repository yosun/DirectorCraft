import { z } from 'zod';
import {
  defineCapability,
  type CapabilityRegistration,
  type CardContext,
  type CardRequirement,
  type CheckContext,
  type EntityArchetypeRegistration,
  type Entity,
  type PlacementContract,
  type StateView,
  type TargetTypeRegistration,
} from '@directorcraft/core';
import type { Ruleset } from './ruleset';
import { artSlotId, type ArtSubject } from './ruleset';
import { EV, rtsStateOf, type RtsState } from './runtime-state';
import { reasonWords } from './reasons-ui';
import type { RtsRuntime } from './runtime';
import { dryRun, nextAutoState, toEngineCommands, type OrderKind } from './capabilities-orders';
import { gameCapabilities } from './capabilities-game';
import { CARD_COLUMNS, planFor, type CardPlan, type PlanItem } from './capabilities-card';
import { ART_NEUTRAL_FACTION } from './ruleset/art';
import { isUnitRole } from './ruleset/roles';
import { canAfford, cargoOf, indexRuleset, isUnlocked, requirementsMet, validatePlacement, checkCast, parseEntityKey, type EngineState, type Entity as SimEntity } from './sim';

/**
 * One registered capability per player order (R3). The command card, the right-click scan, the hotkeys and the typed shortcuts all
 * dispatch these; none of them is undoable (an order is final by design, and says so). Each carries `commandCard` metadata from the
 * plan (`capabilities-card.ts`) and refuses an order in the engine's own words: the prerequisite tries the order on a copy of the
 * live engine first (`dryRun`), so a refusal changes nothing in the journal and the sentence is `REASONS` text.
 *
 * Registration order matters for right-click (the surface tries capabilities in order): orders that need a particular target come
 * first (attack an enemy, harvest a resource, repair a building, follow a unit) and the order to a bare spot comes after them.
 */

// ------------------------------------------------------------------------------------------------------------------ targets

const point = z.looseObject({ x: z.number(), y: z.number(), tx: z.number().optional(), ty: z.number().optional(), entityId: z.string().optional() });
const entityTarget = z.looseObject({ entityId: z.string().min(1), x: z.number().optional(), y: z.number().optional() });

/** Target types the renderer's `pick` answers (`render/renderer.ts` PICK_ENTITY_FILTERS and the ground default). */
export const TARGET_TYPES: readonly TargetTypeRegistration[] = [
  { id: 'map-point', label: 'a spot on the map', schema: z.object({ type: z.literal('map-point') }).and(point) },
  { id: 'enemy', label: 'an enemy', schema: z.object({ type: z.literal('enemy') }).and(entityTarget) },
  { id: 'own', label: 'one of your units or buildings', schema: z.object({ type: z.literal('own') }).and(entityTarget) },
  { id: 'unit', label: 'a unit', schema: z.object({ type: z.literal('unit') }).and(entityTarget) },
  { id: 'building', label: 'a building', schema: z.object({ type: z.literal('building') }).and(entityTarget) },
  { id: 'resource', label: 'a resource', schema: z.object({ type: z.literal('resource') }).and(entityTarget) },
  { id: 'entity', label: 'anything on the map', schema: z.object({ type: z.literal('entity') }).and(entityTarget) },
];

// ----------------------------------------------------------------------------------------------------------------- arg schemas

const queue = z.boolean().default(false).describe('Queue behind the current orders');
/**
 * The engine tick the order was given at, captured when the command is issued (`resolveArgs`). The surface's `tick` prop stamps the
 * same number on the command itself; this is the fallback for a host that does not pass it, so an order is never untimed.
 */
const at = z.number().int().nonnegative().optional();
const ARGS: Readonly<Partial<Record<OrderKind, z.ZodType>>> = {
  move: z.object({ queue, at }),
  'attack-move': z.object({ queue, at }),
  patrol: z.object({ queue, at }),
  follow: z.object({ queue, at }),
  attack: z.object({ queue, at }),
  harvest: z.object({ queue, at }),
  repair: z.object({ queue, at }),
  cast: z.object({ queue, at }),
  build: z.object({
    tx: z.number({ error: 'Choose where to build: click a spot on the map.' }).int('The spot must be a whole tile.'),
    ty: z.number({ error: 'Choose where to build: click a spot on the map.' }).int('The spot must be a whole tile.'),
    queue,
    at,
  }),
  train: z.object({ building: z.string().optional(), count: z.number().int().min(1, 'Train at least one.').max(5, 'A production queue holds 5 items.').default(1).describe('How many'), at }),
  research: z.object({ building: z.string().optional(), at }),
  'cancel-train': z.object({ index: z.number().int().min(-1).default(-1).describe('Queue position (-1 = the last one)'), at }),
  unload: z.object({ unit: z.string().min(2).optional().describe('One passenger to put down (default: all)'), at }),
  autocast: z.object({ on: z.boolean().optional().describe('On or off (default: flip)'), at }),
  'set-stance': z.object({ stance: z.enum(['aggressive', 'defensive', 'hold', 'passive'], { error: 'Choose a stance from the list.' }).describe('Stance'), at }),
};
const NO_ARGS = z.object({ at }).default({});

// -------------------------------------------------------------------------------------------------------------------- helpers

/** The tick an order belongs to: the command's own stamp, else the one captured in its arguments, else 0 (never reached with a game running). */
export const tickOf = (command: { readonly tick?: number | undefined }, args: unknown): number => command.tick ?? (args as { at?: number } | undefined)?.at ?? 0;

export interface Bound {
  readonly rt: RtsRuntime;
  readonly ruleset: Ruleset;
  readonly domain: string;
}

const ownerOf = (e: Entity): number | undefined => (e.props as { owner?: number }).owner;
const localOf = (view: StateView, domain: string): number => rtsStateOf(view, domain).skirmish?.local ?? 0;
const nameOf = (rs: Ruleset, id: string): string => rs.units.find((u) => u.id === id)?.name ?? rs.buildings.find((b) => b.id === id)?.name ?? rs.upgrades.find((u) => u.id === id)?.name ?? id.replace(/-/g, ' ');

/** The building among `ids` that should take a train or research order: finished, of an accepted kind, with the shortest queue; the lowest id on a tie. */
export function chooseProducer(state: EngineState, ids: readonly string[], accepted: readonly string[]): string | undefined {
  let best: { id: string; q: number; n: number } | undefined;
  for (const key of ids) {
    const p = parseEntityKey(key);
    const e: SimEntity | undefined = p ? state.entities[p.id] : undefined;
    if (!e || e.kind !== 'building' || !accepted.includes(e.defId) || e.construction !== null) continue;
    const cand = { id: key, q: e.queue.length, n: e.id };
    if (!best || cand.q < best.q || (cand.q === best.q && cand.n < best.n)) best = cand;
  }
  return best?.id;
}

/** Plain-words reason an order cannot be given, from the engine copy, or null. Memoised per game tick (a card has about nine buttons). */
function memoFor(rt: RtsRuntime): (key: string, f: () => string | null) => string | null {
  let tick = -1;
  let cache = new Map<string, string | null>();
  return (key, f) => {
    const t = rt.tick() ?? -1;
    if (t !== tick || cache.size > 200) {
      tick = t;
      cache = new Map();
    }
    if (!cache.has(key)) cache.set(key, f());
    return cache.get(key) ?? null;
  };
}

function requirementsOf(b: Bound, item: PlanItem): CardRequirement[] {
  return item.requires.map((id) => ({
    label: `${nameOf(b.ruleset, id)}`,
    met: (ctx: CardContext) => {
      if (!b.rt.hasGame()) return false;
      const rx = indexRuleset(b.ruleset);
      return requirementsMet(b.rt.state(), rx, localOf(ctx.view, b.domain), [id]);
    },
  }));
}

// -------------------------------------------------------------------------------------------------------------- capability factory

function buildReason(b: Bound, item: PlanItem, view: StateView, ids: readonly string[]): string | null {
  const { rt, ruleset } = b;
  if (!rt.hasGame()) return reasonWords('no-game');
  const state = rt.state();
  if (state.match.status === 'ended') return reasonWords('game-over');
  const player = localOf(view, b.domain);
  const p = state.players[player];
  const def = ruleset.buildings.find((d) => d.id === item.def);
  if (!p || !def) return reasonWords('bad-target');
  if (def.faction !== p.faction) return reasonWords('wrong-faction');
  if (ids.length === 0) return reasonWords('no-builder');
  const rx = indexRuleset(ruleset);
  if (!requirementsMet(state, rx, player, def.requires) || !isUnlocked(state, rx, player, def.id)) return reasonWords('requirements-not-met');
  if (!canAfford(p, def.cost)) return reasonWords('cannot-afford');
  return null;
}

function castReason(b: Bound, item: PlanItem, view: StateView, ids: readonly string[]): string | null {
  const { rt, ruleset } = b;
  if (!rt.hasGame()) return reasonWords('no-game');
  const state = rt.state();
  const spell = ruleset.spells.find((s) => s.id === item.def);
  if (!spell) return reasonWords('bad-target');
  const rx = indexRuleset(ruleset);
  let best: string | null = 'not-enough-energy';
  for (const key of ids) {
    const pk = parseEntityKey(key);
    const e = pk ? state.entities[pk.id] : undefined;
    if (!e) continue;
    // a unit-target or point-target spell is checked without its target here; the engine checks the target when the order is given
    const why = spell.target === 'self' ? checkCast(state, rx, e, spell, 0, 0, 0, state.tick) : checkCast(state, rx, e, { ...spell, target: 'point' }, 0, e.x, e.y, state.tick);
    if (why === null) return null;
    best = why;
  }
  void view;
  return reasonWords(best ?? 'not-enough-energy');
}

/** The reason a card button is switched off, or null. Cheap: no target is needed for any of these. */
function cardReason(b: Bound, item: PlanItem, memo: ReturnType<typeof memoFor>, ctx: CardContext): string | true {
  const { rt, ruleset } = b;
  const ids = ctx.entityIds;
  if (!rt.hasGame()) return reasonWords('no-game');
  const key = `${item.id}|${ids.join(',')}`;
  const r = memo(key, () => {
    switch (item.kind) {
      case 'build':
        return buildReason(b, item, ctx.view, ids);
      case 'cast':
        return castReason(b, item, ctx.view, ids);
      case 'unload': {
        const state = rt.state();
        const ships = ids.map((k) => parseEntityKey(k)).flatMap((p) => (p && state.entities[p.id] ? [state.entities[p.id] as SimEntity] : []));
        if (ships.length > 0 && ships.every((e) => cargoOf(e).length === 0)) return reasonWords('transport-empty');
        if (item.def !== 'here') return null;
        const cmds = toEngineCommands({ kind: 'unload', ids, args: {}, tick: state.tick, player: localOf(ctx.view, b.domain), view: ctx.view, def: 'here', engine: state, ruleset });
        return typeof cmds === 'string' ? reasonWords(cmds) : dryRun(state, ruleset, cmds);
      }
      case 'train':
      case 'research':
      case 'upgrade':
      case 'cancel-train':
      case 'cancel-build':
      case 'liftoff':
      case 'return-cargo': {
        const state = rt.state();
        const args: Record<string, unknown> = {};
        if (item.kind === 'train' || item.kind === 'research') {
          const chosen = chooseProducer(state, ids, item.archetypes);
          if (!chosen) return reasonWords('no-producer');
          args.building = chosen;
        }
        const cmds = toEngineCommands({ kind: item.kind, ids, args, tick: state.tick, player: localOf(ctx.view, b.domain), view: ctx.view, ...(item.def ? { def: item.def } : {}), ruleset });
        return typeof cmds === 'string' ? reasonWords(cmds) : dryRun(state, ruleset, cmds);
      }
      default:
        return rt.state().match.status === 'ended' ? reasonWords('game-over') : null;
    }
  });
  return r ?? true;
}

function orderCapability(b: Bound, item: PlanItem, memo: ReturnType<typeof memoFor>): CapabilityRegistration<never> {
  const { rt, ruleset, domain } = b;
  const argsSchema = (ARGS[item.kind] ?? NO_ARGS) as z.ZodType<Record<string, unknown>>;
  const targets = item.target ? [item.target, ...(item.alsoTargets ?? [])] : undefined;
  const isTrainLike = item.kind === 'train' || item.kind === 'research';

  /** Everything the dispatcher and the card need to try this order on the engine. */
  const commandsFor = (ctx: CheckContext): ReturnType<typeof toEngineCommands> => {
    const target = ctx.command.target as { type: string; entityId?: string; x?: number; y?: number; tx?: number; ty?: number } | undefined;
    return toEngineCommands({
      kind: item.kind,
      ids: ctx.command.entityIds,
      ...(target ? { target } : {}),
      args: (ctx.args ?? {}) as Record<string, unknown>,
      tick: tickOf(ctx.command, ctx.args),
      player: localOf(ctx.view, domain),
      view: ctx.view,
      ...(item.def ? { def: item.def } : {}),
      ...(rt.hasGame() ? { engine: rt.state() } : {}),
      ruleset,
    });
  };

  return defineCapability<Record<string, unknown>>({
    id: item.id,
    label: item.label,
    icon: item.icon,
    undoable: false,
    source: 'Local simulator',
    ...(item.card
      ? {
          commandCard: {
            slot: item.slot,
            ...(item.page ? { page: item.page } : {}),
            hotkey: item.hotkey,
            icon: item.icon,
            cost: item.cost,
            ...(item.time !== undefined ? { time: item.time } : {}),
            tooltip: item.tooltip,
            requirements: requirementsOf(b, item),
            disabledReason: (ctx: CardContext) => cardReason(b, item, memo, ctx),
          },
        }
      : { card: false as const }),
    ...(targets ? { acceptedTargets: targets, arming: { pick: item.target!, ...(item.prompt ? { prompt: item.prompt } : {}) } } : {}),
    selection: {
      archetypes: item.archetypes,
      min: 1,
      each: (e: Entity, view: StateView) => (ownerOf(e) === localOf(view, domain) ? true : reasonWords('not-your-side')),
    },
    argsSchema,
    ...(item.irreversible ? { irreversible: item.irreversible } : {}),
    // Captured when the order is given, so replay depends on neither the live engine nor the host: the tick (`at`) and, for train and
    // research, the producer (the live queue lengths decide which of the selected buildings takes it).
    resolveArgs: ({ args, entityIds }: { args: unknown; entityIds: readonly string[] }) => {
      if (!rt.hasGame()) return args;
      const next: Record<string, unknown> = { ...(args as object), at: rt.tick() };
      if (isTrainLike) {
        const chosen = chooseProducer(rt.state(), entityIds, item.archetypes);
        if (chosen) next.building = chosen;
      }
      // The switch flips what the selected casters have now: all on gives off, anything else gives on. Journaled, so replay does not look.
      if (item.kind === 'autocast' && next.on === undefined) next.on = nextAutoState(rt.state(), entityIds, item.def as string);
      return next;
    },
    prerequisites: [
      {
        id: 'order-would-take-effect',
        check: (ctx: CheckContext) => {
          const st = rtsStateOf(ctx.view, domain);
          if (!st.skirmish || !rt.hasGame()) return reasonWords('no-game');
          const live = rt.state();
          if (live.match.status === 'ended') return reasonWords('game-over');
          const cmds = commandsFor(ctx);
          // The surface runs this check with no target to build the card, arm a hotkey and scan a right-click (it has nothing to
          // aim yet). An order that needs a target is then armable; the dispatch WITH its target runs the dry run below and gives the
          // engine's refusal in plain words. A command that carries a target but no usable point is still refused.
          if (typeof cmds === 'string') return cmds === 'no-target' && ctx.command.target === undefined ? true : reasonWords(cmds);
          return dryRun(live, ruleset, cmds) ?? true;
        },
      },
    ],
    describe: (a: Record<string, unknown>) => `${item.label}${a?.queue === true ? ' (queued)' : ''}`,
    execute: (ctx) => {
      const cmds = commandsFor({ command: ctx.command, args: ctx.args, view: ctx.view, actor: ctx.actor });
      if (typeof cmds === 'string') return { effects: [], outcome: { state: 'failed' as const, reason: reasonWords(cmds) } };
      return { effects: cmds.map((cmd) => ({ kind: 'domain' as const, domain, type: EV.order, payload: { tick: cmd.tick, cmd } })) };
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------------- archetypes

const art = (rs: Ruleset, faction: string, role: string): { world: string; portrait: string; inspector: string } => ({
  world: artSlotId({ ruleset: rs.id, faction, subject: role as ArtSubject, state: 'idle', direction: isUnitRole(role) ? 's' : 'none' }),
  portrait: artSlotId({ ruleset: rs.id, faction, subject: role as ArtSubject, state: 'portrait', direction: 'none' }),
  inspector: artSlotId({ ruleset: rs.id, faction, subject: role as ArtSubject, state: 'portrait', direction: 'none' }),
});

function buildingArchetype(b: Bound, d: Ruleset['buildings'][number], plan: CardPlan): EntityArchetypeRegistration {
  const { rt, ruleset, domain } = b;
  const item = plan.items.find((i) => i.kind === 'build' && i.def === d.id);
  if (!item) return { id: d.id, name: d.name, keywords: [ruleset.factions.find((f) => f.id === d.faction)?.name ?? d.faction, d.role.replace(/-/g, ' '), 'building', 'tier'], art: art(ruleset, d.faction, d.role) };
  const memo = memoFor(rt);
  const builders = (selection: readonly string[], view: StateView): string[] =>
    selection.filter((id) => {
      const props = (view.entity(id)?.props ?? {}) as { defId?: string; owner?: number };
      return props.owner === localOf(view, domain) && item.archetypes.includes(props.defId ?? '');
    });
  const placement: PlacementContract = {
    kind: 'spatial',
    // `point` is the footprint origin tile the renderer snapped to (render/placement.ts), so preview, ghost and command agree.
    preview: (pt, view, _params, selection) => {
      if (!rt.hasGame()) return { valid: false, reason: reasonWords('no-game') };
      const ids = builders(selection ?? [], view);
      const player = localOf(view, domain);
      const why = validatePlacement(rt.state(), indexRuleset(ruleset), player, d, Math.round(pt.x), Math.round(pt.y), ids[0] ? { builder: parseEntityKey(ids[0])?.id ?? 0 } : {});
      return why ? { valid: false, reason: reasonWords(why) } : { valid: true };
    },
    toCommand: (pt, _params, ctx) => ({
      domain,
      capability: item.id,
      entityIds: ctx ? builders(ctx.selection, ctx.view) : [],
      args: { tx: Math.round(pt.x), ty: Math.round(pt.y) },
      origin: 'viewport' as const,
    }),
  };
  return {
    id: d.id,
    name: d.name,
    keywords: [ruleset.factions.find((f) => f.id === d.faction)?.name ?? d.faction, d.role.replace(/-/g, ' '), 'build', 'building'],
    art: art(ruleset, d.faction, d.role),
    createCapability: item.id,
    placement,
    // Point-independent checks, the same sentences as the card's: right faction, a builder selected, tech, cost.
    prerequisites: [
      {
        id: 'can-start-building',
        check: (ctx) => memo(`b|${d.id}|${ctx.command.entityIds.join(',')}`, () => buildReason(b, item, ctx.view, builders(ctx.command.entityIds, ctx.view))) ?? true,
      },
    ],
  };
}

export function archetypesOf(b: Bound, plan: CardPlan): EntityArchetypeRegistration[] {
  const { ruleset } = b;
  const out: EntityArchetypeRegistration[] = [];
  for (const u of ruleset.units) out.push({ id: u.id, name: u.name, keywords: [ruleset.factions.find((f) => f.id === u.faction)?.name ?? u.faction, u.role, 'unit'], art: art(ruleset, u.faction, u.role) });
  for (const d of ruleset.buildings) out.push(buildingArchetype(b, d, plan));
  // neutral nodes: the thin entity's archetype is the resource id
  for (const r of ruleset.resources) {
    out.push({
      id: r.id,
      name: `${r.name} node`,
      keywords: [r.name, 'resource', 'node'],
      art: { world: artSlotId({ ruleset: ruleset.id, faction: ART_NEUTRAL_FACTION, subject: r.nodeRole, state: 'idle', direction: 'none' }), portrait: artSlotId({ ruleset: ruleset.id, faction: ART_NEUTRAL_FACTION, subject: r.nodeRole, state: 'icon', direction: 'none' }), inspector: artSlotId({ ruleset: ruleset.id, faction: ART_NEUTRAL_FACTION, subject: r.nodeRole, state: 'icon', direction: 'none' }) },
    });
  }
  return out;
}

/** Every capability of a domain, in right-click order, plus the plan they come from. */
export function capabilitiesOf(rt: RtsRuntime, ruleset: Ruleset): { capabilities: CapabilityRegistration<never>[]; plan: CardPlan } {
  const b: Bound = { rt, ruleset, domain: ruleset.id };
  const plan = planFor(ruleset);
  const memo = memoFor(rt);
  const orders = plan.items.map((i) => orderCapability(b, i, memo));
  return { capabilities: [...orders, ...gameCapabilities(rt, ruleset)], plan };
}

export { CARD_COLUMNS };
export type { RtsState };
