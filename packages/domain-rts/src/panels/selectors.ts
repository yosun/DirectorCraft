import { FACTION_ROLES, ROLE_TABLE, type Role } from '../ruleset/roles';
import type { Ruleset, UnitDef } from '../ruleset/schema';
import { withArticle } from '../article';
import { larvaInfo } from '../sim/hooks';
import { cargoOf } from '../sim/transport';
import { entityKey, parseEntityKey, type EngineEvent, type EngineState, type Entity } from '../sim/state';
import { activityText, clockText, costText, entityLabel, entityName, orderText, ownerName, relationTo, relationWord, resourceName, roleLabel, secondsText, sentence, tileText, type Relation } from './labels';

/**
 * View models for the panels: plain data computed from the engine state and the ruleset. Panels render these and know
 * nothing about the engine; a test can feed a model straight into a panel.
 */

/** Wireframe grid size of the multi-selection panel; the rest is summarised as "+N more". */
export const WIREFRAME_MAX = 24;

// ------------------------------------------------------------------------------------------------------ resource bar

export interface ResourceBarModel {
  readonly player: string;
  readonly resources: ReadonlyArray<{ readonly id: string; readonly name: string; readonly amount: number }>;
  readonly supply: { readonly id: string; readonly name: string; readonly used: number; /** Supply of the units waiting in production queues: already spoken for, so not free. */ readonly reserved: number; readonly cap: number; readonly blocked: boolean; readonly hint: string; /** The same advice in a few words, for the one-row top bar; `hint` is the whole sentence. */ readonly short: string };
}

export function resourceBarModel(state: EngineState, rs: Ruleset, player: number): ResourceBarModel {
  const p = state.players[player];
  const supplyBuilding = p ? rs.factions.find((f) => f.id === p.faction)?.roles.supply : undefined;
  const buildName = supplyBuilding && 'def' in supplyBuilding ? (rs.buildings.find((b) => b.id === supplyBuilding.def)?.name ?? 'supply building') : 'supply building';
  const used = p?.supply.used ?? 0;
  const cap = p?.supply.cap ?? 0;
  // the sim refuses a train when used + queued + need > cap (`hasSupplyRoom`), so the label counts queued units too (F-05)
  let reserved = 0;
  if (p) {
    const supplyOf = new Map(rs.units.map((u) => [u.id, u.supply]));
    for (const k in state.entities) {
      const e = state.entities[k] as Entity;
      if (e.kind !== 'building' || e.owner !== player) continue;
      for (const q of e.queue) if (q.kind === 'train') reserved += supplyOf.get(q.def) ?? 0;
    }
  }
  const free = Math.max(0, cap - used - reserved);
  const blocked = !!p && used + reserved >= cap;
  const atMax = cap >= rs.supply.cap;
  return {
    player: p?.name ?? 'Spectator',
    resources: rs.resources.map((r) => ({ id: r.id, name: r.name, amount: p?.resources[r.id] ?? 0 })),
    supply: {
      id: rs.supply.id,
      name: rs.supply.name,
      used,
      reserved,
      cap,
      blocked,
      hint: !p ? 'You are watching: there is no stockpile to show.' : blocked ? (atMax ? `${rs.supply.name} is at its limit of ${rs.supply.cap}.` : `${rs.supply.name} is full. Build ${withArticle(buildName)} to train more units.`) : `${free} ${rs.supply.name.toLowerCase()} free${reserved > 0 ? ` (${reserved} more reserved by units in training)` : ''}.`,
      short: !p ? 'Watching.' : blocked ? (atMax ? `At the limit of ${rs.supply.cap}.` : `Build ${withArticle(buildName)}.`) : `${free} free.`,
    },
  };
}

// ---------------------------------------------------------------------------------------------------------- selection

export interface WireRow {
  readonly key: string;
  readonly id: number;
  readonly defId: string;
  readonly name: string;
  readonly role: string;
  readonly relation: Relation;
  readonly hp: number;
  readonly maxHp: number;
  readonly hpPct: number;
  readonly label: string;
}
export interface SubgroupModel {
  readonly defId: string;
  readonly name: string;
  readonly count: number;
}
export interface Vital {
  readonly now: number;
  readonly max: number;
  readonly pct: number;
}
export interface CargoRow {
  readonly key: string;
  readonly name: string;
  readonly hp: number;
  readonly maxHp: number;
}
export interface CargoModel {
  readonly capacity: number;
  readonly items: readonly CargoRow[];
  readonly summary: string;
}
export interface AutoCastRow {
  readonly spell: string;
  readonly name: string;
  readonly on: boolean;
  readonly description: string;
}
export interface SingleModel {
  readonly key: string;
  readonly name: string;
  readonly role: string;
  readonly relation: Relation;
  readonly owner: string;
  readonly hp: Vital | null;
  readonly shield: Vital | null;
  readonly energy: Vital | null;
  /** Construction progress, or a resource node's remaining amount, as a bar. */
  readonly progress: (Vital & { readonly label: string }) | null;
  readonly stats: ReadonlyArray<{ readonly label: string; readonly value: string }>;
  readonly orders: readonly string[];
  readonly status: readonly string[];
  /** Passengers of a transport of yours (null for anything else). */
  readonly cargo: CargoModel | null;
  /** Auto-cast switches of a caster of yours. */
  readonly autos: readonly AutoCastRow[];
  /** The in-place upgrade running in a building of yours, as a bar (null when none). */
  readonly upgrade: (Vital & { readonly label: string; readonly refund: string }) | null;
  readonly description: string;
  readonly note: string;
}
export interface SelectionModel {
  readonly count: number;
  readonly single: SingleModel | null;
  readonly rows: readonly WireRow[];
  readonly overflow: number;
  readonly groups: readonly SubgroupModel[];
  readonly activeGroup: string | null;
  readonly summary: string;
}

/** `id` and the buildings it upgrades into, in order. */
const chainOf = (rs: Ruleset, id: string): string[] => {
  const out: string[] = [];
  for (let cur: string | undefined = id; cur !== undefined && !out.includes(cur); cur = rs.buildings.find((b) => b.id === cur)?.upgradesTo) out.push(cur);
  return out;
};

const pct = (n: number, d: number): number => (d <= 0 ? 0 : Math.max(0, Math.min(100, Math.round((100 * n) / d))));
const ROLE_ORDER: ReadonlyArray<string> = [...FACTION_ROLES];
const roleRank = (r: string): number => {
  const i = ROLE_ORDER.indexOf(r);
  return i < 0 ? 99 : i;
};

/** The entity a core id names, only when the id's kind letter matches (`u1` is not building 1). */
function byKey(state: Pick<EngineState, 'entities'>, key: string | null): Entity | undefined {
  const p = key ? parseEntityKey(key) : null;
  const e = p ? state.entities[p.id] : undefined;
  return e && key === entityKey(e) ? e : undefined;
}

/** "Shieldsman" -> "Shieldsmen", "Marauder" -> "Marauders", "Brute" -> "Brutes", "Mech" -> "Meches". Names are the ruleset's own words. */
const pluralOf = (name: string): string => (/man$/.test(name) ? `${name.slice(0, -3)}men` : /(s|x|ch|sh)$/.test(name) ? `${name}es` : `${name}s`);
const plural = (n: number, one: string): string => (n === 1 ? one : pluralOf(one));

function unitStats(e: Entity, u: UnitDef, rs: Ruleset, tps: number): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = [];
  if (u.attack) {
    const a = u.attack;
    const range = a.rangeTiles <= 1 ? 'touching range' : `range ${a.rangeTiles} tiles`;
    out.push({ label: 'Attack', value: `${a.damage} ${a.damageType} damage, ${range}, every ${secondsText(a.cooldownTicks, tps)}` });
  } else out.push({ label: 'Attack', value: 'None' });
  out.push({ label: 'Armour', value: `${u.armour.value} (${u.armour.armourType})` });
  out.push({ label: 'Speed', value: e.speed > 0 ? `${(e.speed / 1000).toFixed(1)} tiles per second` : 'Cannot move' });
  out.push({ label: 'Sight', value: `${e.sight} tiles` });
  if (u.supply > 0) out.push({ label: rs.supply.name, value: `uses ${u.supply}` });
  if (u.layer !== 'ground') out.push({ label: 'Moves on', value: u.layer === 'air' ? 'air' : 'water' });
  if (e.carry && e.carry.amount > 0) out.push({ label: 'Carrying', value: `${e.carry.amount} ${resourceName(rs, e.carry.resource).toLowerCase()}` });
  return out;
}

function single(e: Entity, state: EngineState, rs: Ruleset, local: number): SingleModel {
  const relation = relationTo(state, local, e.owner);
  const unit = e.kind === 'unit' ? rs.units.find((u) => u.id === e.defId) : undefined;
  const building = e.kind === 'building' ? rs.buildings.find((b) => b.id === e.defId) : undefined;
  const stats: Array<{ label: string; value: string }> = [];
  if (unit) stats.push(...unitStats(e, unit, rs, state.ticksPerSecond));
  if (building) {
    if (building.attack) stats.push({ label: 'Attack', value: `${building.attack.damage} ${building.attack.damageType} damage, range ${building.attack.rangeTiles} tiles, every ${secondsText(building.attack.cooldownTicks, state.ticksPerSecond)}` });
    stats.push({ label: 'Armour', value: `${building.armour.value} (${building.armour.armourType})` });
    if (building.supplyProvided > 0) stats.push({ label: rs.supply.name, value: `provides ${building.supplyProvided}` });
    if (building.produces.length > 0) stats.push({ label: 'Trains', value: building.produces.map((id) => rs.units.find((u) => u.id === id)?.name ?? id).join(', ') });
    if (building.researches.length > 0) stats.push({ label: 'Researches', value: building.researches.map((id) => rs.upgrades.find((u) => u.id === id)?.name ?? id).join(', ') });
    const larvae = larvaInfo(rs, e);
    if (larvae) stats.push({ label: 'Larvae', value: `${larvae.count} of ${larvae.cap}${larvae.nextInTicks === null ? ' (full)' : `, next in ${Math.max(1, Math.ceil(larvae.nextInTicks / state.ticksPerSecond))} s`}. Each unit trained uses one.` });
    if (building.dropOff.length > 0) stats.push({ label: 'Accepts', value: building.dropOff.map((id) => resourceName(rs, id).toLowerCase()).join(', ') });
  }
  const own = relation === 'own';
  const cargoCap = own && unit ? unit.carryCapacity : 0;
  const passengers = cargoCap > 0 ? cargoOf(e) : [];
  const cargo: CargoModel | null =
    cargoCap > 0
      ? {
          capacity: cargoCap,
          items: passengers.map((c) => ({ key: entityKey(c), name: rs.units.find((u) => u.id === c.defId)?.name ?? sentence(c.defId), hp: c.hp, maxHp: c.maxHp })),
          summary: passengers.length === 0 ? `Empty. Room for ${cargoCap}.` : `${passengers.length} of ${cargoCap} aboard.`,
        }
      : null;
  const autos: AutoCastRow[] =
    own && unit
      ? unit.spells.flatMap((id) => {
          const s = rs.spells.find((x) => x.id === id);
          if (!s || s.target !== 'unit' || (s.effect.kind !== 'heal' && s.effect.kind !== 'damage')) return [];
          return [{ spell: s.id, name: s.name, on: Array.isArray(e.data.auto) && e.data.auto.includes(s.id), description: s.effect.kind === 'heal' ? 'casts it on a hurt friend when idle' : 'casts it on an enemy in range when idle' }];
        })
      : [];
  const up = own && building ? e.queue.find((q) => q.kind === 'upgrade') : undefined;
  const upgrade = up ? { now: up.progress, max: up.total, pct: pct(up.progress, up.total), label: `Upgrade to ${rs.buildings.find((b) => b.id === up.def)?.name ?? sentence(up.def)}`, refund: costText(up.paid, rs) } : null;
  const energyMax = Math.round(e.maxEnergy / 1000);
  const progress = e.construction
    ? { now: e.construction.progress, max: e.construction.total, pct: pct(e.construction.progress, e.construction.total), label: 'Construction' }
    : e.node
      ? { now: e.node.amount, max: e.node.max, pct: pct(e.node.amount, e.node.max), label: `${resourceName(rs, e.node.resource)} left` }
      : null;
  return {
    key: entityKey(e),
    name: entityName(e, rs),
    role: roleLabel(e.role),
    relation,
    owner: e.owner < 0 ? 'Neutral' : relation === 'own' ? `${ownerName(state, e.owner)} (you)` : ownerName(state, e.owner),
    hp: e.maxHp > 1 && e.kind !== 'resource' ? { now: e.hp, max: e.maxHp, pct: pct(e.hp, e.maxHp) } : null,
    shield: e.maxShield > 0 ? { now: e.shield, max: e.maxShield, pct: pct(e.shield, e.maxShield) } : null,
    energy: energyMax > 0 ? { now: Math.floor(e.energy / 1000), max: energyMax, pct: pct(e.energy, e.maxEnergy) } : null,
    progress,
    stats,
    orders: e.orders.map((o) => orderText(o, state, rs)),
    status: e.status.map((s) => sentence(s.id) + (s.stacks > 1 ? ` x${s.stacks}` : '')),
    cargo,
    autos,
    upgrade,
    description: ROLE_TABLE[e.role as Role]?.description ?? '',
    note: relation === 'own' ? '' : relation === 'ally' ? 'An ally. You can look at it but not give it orders.' : relation === 'enemy' ? 'An enemy. You can look at it but not give it orders.' : 'Neutral. Workers can gather from it.',
  };
}

/** Selection model for core entity ids (`u12`, `b3`, ...). Ids that no longer exist are ignored. `activeGroup` is a def id. */
export function selectionModel(state: EngineState, rs: Ruleset, keys: readonly string[], local: number, activeGroup: string | null = null): SelectionModel {
  const ents: Entity[] = [];
  for (const k of keys) {
    const p = parseEntityKey(k);
    const e = p ? state.entities[p.id] : undefined;
    if (e && entityKey(e) === k && (e.kind === 'unit' || e.kind === 'building' || e.kind === 'resource')) ents.push(e);
  }
  ents.sort((a, b) => roleRank(a.role) - roleRank(b.role) || a.defId.localeCompare(b.defId) || a.id - b.id);
  const counts = new Map<string, SubgroupModel>();
  for (const e of ents) {
    const g = counts.get(e.defId);
    counts.set(e.defId, { defId: e.defId, name: entityName(e, rs), count: (g?.count ?? 0) + 1 });
  }
  const groups = [...counts.values()];
  const active = activeGroup && counts.has(activeGroup) ? activeGroup : (groups[0]?.defId ?? null);
  const rows: WireRow[] = ents.slice(0, WIREFRAME_MAX).map((e) => ({
    key: entityKey(e),
    id: e.id,
    defId: e.defId,
    name: entityName(e, rs),
    role: e.role,
    relation: relationTo(state, local, e.owner),
    hp: e.hp,
    maxHp: e.maxHp,
    hpPct: pct(e.hp, e.maxHp),
    label: entityLabel(e, state, rs, local),
  }));
  const summary = groups.length === 0 ? 'Nothing selected' : groups.map((g) => `${g.count} ${plural(g.count, g.name)}`).join(', ') + ' selected';
  return {
    count: ents.length,
    single: ents.length === 1 ? single(ents[0] as Entity, state, rs, local) : null,
    rows,
    overflow: Math.max(0, ents.length - WIREFRAME_MAX),
    groups,
    activeGroup: active,
    summary,
  };
}

// ------------------------------------------------------------------------------------------------------- production

export interface QueueItemModel {
  readonly index: number;
  readonly kind: 'train' | 'research' | 'custom' | 'upgrade';
  readonly name: string;
  readonly pct: number;
  readonly secondsLeft: string;
  readonly refund: string;
  readonly active: boolean;
}
export interface QueueModel {
  readonly key: string | null;
  readonly name: string;
  readonly mine: boolean;
  readonly items: readonly QueueItemModel[];
  readonly rally: string | null;
  /** True when the building can train and so a rally point makes sense. */
  readonly canRally: boolean;
  /** Plain-words reason there is nothing to show or do. */
  readonly empty: string;
}

export function queueModel(state: EngineState, rs: Ruleset, key: string | null, local: number): QueueModel {
  const none = (empty: string, name = '', k: string | null = null, mine = false): QueueModel => ({ key: k, name, mine, items: [], rally: null, canRally: false, empty });
  if (!key) return none('Select a building to see what it is making. Click one of your buildings on the map.');
  const e = byKey(state, key);
  if (!e || e.kind !== 'building') return none('Select a building to see what it is making. Click one of your buildings on the map.');
  const name = entityName(e, rs);
  if (relationTo(state, local, e.owner) !== 'own') return none(`${name} is not yours, so you cannot see its queue.`, name, key);
  if (e.construction) return none(`${name} is still being built (${pct(e.construction.progress, e.construction.total)} percent). It can make things when it is finished.`, name, key, true);
  const def = rs.buildings.find((b) => b.id === e.defId);
  const canRally = !!def && def.produces.length > 0;
  const items: QueueItemModel[] = e.queue.map((q, index) => ({
    index,
    kind: q.kind,
    name: q.kind === 'research' ? (rs.upgrades.find((u) => u.id === q.def)?.name ?? q.def) : q.kind === 'upgrade' ? `Upgrade to ${rs.buildings.find((b) => b.id === q.def)?.name ?? sentence(q.def)}` : (rs.units.find((u) => u.id === q.def)?.name ?? sentence(q.def)),
    pct: pct(q.progress, q.total),
    secondsLeft: secondsText(Math.max(0, q.total - q.progress), state.ticksPerSecond),
    refund: costText(q.paid, rs),
    active: index === 0,
  }));
  const rally = e.rally ? (e.rally.target ? `Rally point: on ${state.entities[e.rally.target] ? entityName(state.entities[e.rally.target] as Entity, rs) : 'a target that is gone'}` : `Rally point: tile ${tileText(e.rally.x, e.rally.y)}`) : null;
  return {
    key,
    name,
    mine: true,
    items,
    rally,
    canRally,
    empty: items.length > 0 ? '' : canRally ? `${name} is not making anything. Pick a unit on the command card to start.` : `${name} does not make units. Use the command card for what it can research.`,
  };
}

// --------------------------------------------------------------------------------------------------------- research

export type ResearchStatus = 'available' | 'researching' | 'done' | 'locked' | 'unaffordable';
export interface ResearchOption {
  readonly id: string;
  readonly name: string;
  readonly status: ResearchStatus;
  readonly cost: string;
  readonly time: string;
  readonly effect: string;
  /** Plain-words reason when the option cannot be started. */
  readonly reason: string;
}
export interface ResearchModel {
  readonly key: string | null;
  readonly name: string;
  readonly options: readonly ResearchOption[];
  readonly empty: string;
}

const EFFECT_STAT: Readonly<Record<string, string>> = { damage: 'damage', armour: 'armour', hp: 'hit points', speed: 'speed', range: 'range', sight: 'sight' };

export function researchModel(state: EngineState, rs: Ruleset, key: string | null, local: number): ResearchModel {
  const none = (empty: string, name = '', k: string | null = null): ResearchModel => ({ key: k, name, options: [], empty });
  const e = byKey(state, key);
  if (!e || e.kind !== 'building') return none('Select one of your buildings that researches upgrades, for example a hall of lore or a rune circle.');
  const name = entityName(e, rs);
  if (relationTo(state, local, e.owner) !== 'own') return none(`${name} is not yours, so you cannot research there.`, name, key);
  const def = rs.buildings.find((b) => b.id === e.defId);
  if (!def || def.researches.length === 0) return none(`${name} has nothing to research. Select a building that researches upgrades.`, name, key);
  if (e.construction) return none(`${name} is still being built. It can research when it is finished.`, name, key);
  const player = state.players[local];
  const owned = new Set<string>();
  for (const k in state.entities) {
    const o = state.entities[k] as Entity;
    if (o.kind === 'building' && o.owner === local && !o.construction) {
      // a tier counts for the buildings it grew from (a Keep satisfies "Hall")
      for (const b of rs.buildings) if (chainOf(rs, b.id).includes(o.defId)) owned.add(b.id);
    }
  }
  const options: ResearchOption[] = def.researches.map((id) => {
    const u = rs.upgrades.find((x) => x.id === id);
    if (!u) return { id, name: id, status: 'locked', cost: '', time: '', effect: '', reason: 'This upgrade is not part of the game.' };
    const done = !!player?.upgrades.includes(id);
    const busy = e.queue.some((q) => q.kind === 'research' && q.def === id);
    const missing = u.requires.find((r) => !(player?.upgrades.includes(r) || owned.has(r)));
    const short = player ? Object.entries(u.cost).find(([r, n]) => (player.resources[r] ?? 0) < n) : undefined;
    const status: ResearchStatus = done ? 'done' : busy ? 'researching' : missing ? 'locked' : short ? 'unaffordable' : 'available';
    const missingName = missing ? (rs.upgrades.find((x) => x.id === missing)?.name ?? rs.buildings.find((b) => b.id === missing)?.name ?? missing) : '';
    const effect = u.effects
      .map((f) => (f.kind === 'stat' ? `${f.add >= 0 ? '+' : ''}${f.add} ${EFFECT_STAT[f.stat] ?? f.stat} for ${f.roles.map((r) => roleLabel(r as Role).toLowerCase()).join(', ')}` : `unlocks ${rs.units.find((x) => x.id === f.def)?.name ?? rs.buildings.find((x) => x.id === f.def)?.name ?? f.def}`))
      .join('; ');
    return {
      id,
      name: u.name,
      status,
      cost: costText(u.cost, rs),
      time: secondsText(u.researchTicks, state.ticksPerSecond),
      effect,
      reason: done ? 'Already researched.' : busy ? 'Being researched now.' : missing ? `Needs ${missingName} first.` : short ? `Not enough ${resourceName(rs, short[0]).toLowerCase()}: it costs ${short[1]} and you have ${player?.resources[short[0]] ?? 0}.` : '',
    };
  });
  return { key, name, options, empty: '' };
}

// -------------------------------------------------------------------------------------------------------------- alerts

export interface AlertItem {
  readonly id: number;
  readonly tick: number;
  readonly time: string;
  readonly text: string;
  readonly severity: 'danger' | 'good' | 'info';
  /** World milli-tiles of the event, when it has a place (the alert can then jump the camera there). */
  readonly at: { readonly x: number; readonly y: number } | null;
}

/** Plain-words alert for an engine event, or null when the local player should not hear about it. */
export function alertFromEvent(ev: EngineEvent, state: Pick<EngineState, 'entities' | 'players' | 'ticksPerSecond'>, rs: Ruleset, local: number, id: number): AlertItem | null {
  const time = clockText(ev.tick, state.ticksPerSecond);
  const mine = (owner: number): boolean => local < 0 || relationTo(state, local, owner) === 'own' || relationTo(state, local, owner) === 'ally';
  switch (ev.type) {
    case 'alert': {
      if (!mine(ev.owner)) return null;
      const text = ev.alert === 'under-attack' ? 'Your forces are under attack.' : `${sentence(ev.alert)}.`;
      return { id, tick: ev.tick, time, text, severity: 'danger', at: { x: ev.x, y: ev.y } };
    }
    case 'complete': {
      if (!mine(ev.owner)) return null;
      const name = rs.units.find((u) => u.id === ev.defId)?.name ?? rs.buildings.find((b) => b.id === ev.defId)?.name ?? ev.defId;
      const e = state.entities[ev.id];
      return { id, tick: ev.tick, time, text: `${name} is ready.`, severity: 'good', at: e ? { x: e.x, y: e.y } : null };
    }
    case 'research': {
      if (!mine(ev.owner)) return null;
      return { id, tick: ev.tick, time, text: `${rs.upgrades.find((u) => u.id === ev.upgrade)?.name ?? sentence(ev.upgrade)} research is complete.`, severity: 'good', at: null };
    }
    case 'death': {
      if (ev.owner !== local && local >= 0) return null;
      const e = rs.buildings.find((b) => b.id === ev.defId);
      if (!e) return null; // lost units are not announced one by one
      return { id, tick: ev.tick, time, text: `${e.name} was destroyed.`, severity: 'danger', at: null };
    }
    case 'match':
      return ev.status === 'ended' ? { id, tick: ev.tick, time, text: 'The match is over.', severity: 'info', at: null } : null;
    default:
      return null;
  }
}

// ------------------------------------------------------------------------------------------------------------ game over

export interface GameOverModel {
  readonly outcome: 'victory' | 'defeat' | 'draw' | 'ended';
  readonly title: string;
  readonly reason: string;
  readonly winners: readonly string[];
  readonly length: string;
  readonly players: ReadonlyArray<{ readonly id: number; readonly name: string; readonly relation: Relation; readonly alive: boolean; readonly units: number; readonly buildings: number }>;
}

/** Null while the game runs. */
export function gameOverModel(state: EngineState, rs: Ruleset, local: number): GameOverModel | null {
  void rs;
  const over = state.gameOver ?? null;
  if (state.match.status !== 'ended' && !over) return null;
  const winnerTeam = over ? over.winnerTeam : state.match.winnerTeam;
  const winnerIds = over ? over.winners : state.players.filter((p) => p.team === winnerTeam && winnerTeam >= 0).map((p) => p.id);
  const winners = winnerIds.map((id) => ownerName(state, id));
  const draw = winnerTeam < 0 || winnerIds.length === 0 || over?.reason === 'draw';
  const mineWon = local >= 0 && winnerIds.some((id) => relationTo(state, local, id) !== 'enemy');
  const outcome: GameOverModel['outcome'] = draw ? 'draw' : local < 0 ? 'ended' : mineWon ? 'victory' : 'defeat';
  const counts = new Map<number, { units: number; buildings: number }>();
  for (const k in state.entities) {
    const e = state.entities[k] as Entity;
    if (e.owner < 0 || (e.kind !== 'unit' && e.kind !== 'building')) continue;
    const c = counts.get(e.owner) ?? { units: 0, buildings: 0 };
    if (e.kind === 'unit') c.units++;
    else c.buildings++;
    counts.set(e.owner, c);
  }
  const end = over?.tick ?? (state.match.endedTick >= 0 ? state.match.endedTick : state.tick);
  return {
    outcome,
    title: outcome === 'victory' ? 'Victory' : outcome === 'defeat' ? 'Defeat' : outcome === 'draw' ? 'Draw' : 'Game over',
    reason:
      outcome === 'victory' ? 'Every opposing side was eliminated.' : outcome === 'defeat' ? 'Your side was eliminated. The other side has nothing left to fight.' : outcome === 'draw' ? 'No side was left standing, so nobody wins.' : `${winners.join(' and ')} won: every opposing side was eliminated.`,
    winners,
    length: clockText(end, state.ticksPerSecond),
    players: state.players.map((p) => ({ id: p.id, name: p.name, relation: relationTo(state, local, p.id), alive: p.alive, ...(counts.get(p.id) ?? { units: 0, buildings: 0 }) })),
  };
}

export { relationWord };
