import { withArticle } from './article';
import type { Ruleset, UnitDef, BuildingDef, UpgradeDef, SpellDef } from './ruleset';
import type { OrderKind } from './capabilities-orders';

/**
 * The plan of the command card for one ruleset: which capability exists for which order, on which page, in which grid cell, with
 * which key. Pure data (no runtime, no engine), so tests can check the layout and the keys without mounting anything.
 *
 * Two key styles, one per ruleset:
 *  - `mnemonic` (rts-fantasy, Warcraft II style): the key is a letter of the command's name (M move, S stop, A attack, ...).
 *  - `grid` (rts-scifi, StarCraft style): the key is the position of the cell on the left-hand block of the keyboard,
 *    Q W E / A S D / Z X C for rows 0, 1, 2 and columns 0, 1, 2.
 *
 * Keys are unique on every card page (the surface's keymap reports a second use of a key on one page as a conflict and the
 * second command then does nothing). Commands for different kinds of unit share a page, so two commands that can never be on the
 * card together still need different keys; the second one gets the next free key (`KeyAllocator`). The cure is a surface change
 * (conflicts by archetype), filed as request R3-1 in `docs/work-log/surface-requests-r3.md`.
 */

export type KeyStyle = 'mnemonic' | 'grid';
export const styleOfRuleset = (id: string): KeyStyle => (id === 'rts-scifi' ? 'grid' : 'mnemonic');

export const CARD_COLUMNS = 3;
export const CARD_ROWS = 3;
export const GRID_KEYS: readonly (readonly string[])[] = [
  ['Q', 'W', 'E'],
  ['A', 'S', 'D'],
  ['Z', 'X', 'C'],
];
/** Keys handed out when the wanted ones are taken: left hand first. Digits belong to control groups and are never used. */
const FALLBACK_KEYS = 'QWERTASDFGZXCVBYUIOPHJKLNM'.split('');

export interface Slot {
  readonly row: number;
  readonly col: number;
}

/** Hands out keys that are unique inside one card page. */
export class KeyAllocator {
  private readonly used = new Map<string, Set<string>>();
  constructor(private readonly style: KeyStyle) {}

  /** The first free candidate on `page`, else the first free fallback key. Candidates are letters; case is ignored. */
  take(page: string, slot: Slot | undefined, candidates: readonly string[]): string {
    const set = this.used.get(page) ?? new Set<string>();
    this.used.set(page, set);
    const grid = slot ? GRID_KEYS[slot.row]?.[slot.col] : undefined;
    const wanted = (this.style === 'grid' && grid ? [grid, ...candidates] : candidates).map((k) => k.toUpperCase()).filter((k) => /^[A-Z]$/.test(k));
    for (const k of [...wanted, ...FALLBACK_KEYS]) {
      if (!set.has(k)) {
        set.add(k);
        return k;
      }
    }
    throw new Error(`no free key left on card page "${page}"`);
  }
}

/** Letters of a name, first letters of words first: "Muster Hall" gives M, H, U, S, T, E, R, A, L. */
export const lettersOf = (name: string): string[] => {
  const words = name.split(/[^A-Za-z]+/).filter(Boolean);
  const out = new Set<string>();
  for (const w of words) out.add(w[0]!.toUpperCase());
  for (const w of words) for (const ch of w.toUpperCase()) out.add(ch);
  return [...out];
};

export interface PlanItem {
  readonly id: string;
  readonly kind: OrderKind;
  readonly label: string;
  /** Unit, building, upgrade or spell this capability is bound to. */
  readonly def?: string;
  readonly faction?: string;
  /** Archetypes (definition ids) of the entities that can take this order. */
  readonly archetypes: readonly string[];
  readonly page: string;
  readonly slot: Slot;
  readonly hotkey: string;
  readonly tooltip: string;
  readonly cost: readonly { readonly resource: string; readonly amount: number }[];
  readonly time?: number;
  /** Ids of buildings and upgrades the order needs, shown as "Requires" lines. */
  readonly requires: readonly string[];
  /** Target type the order points at (undefined: none). */
  readonly target?: string;
  /** Further target types accepted besides `target`. */
  readonly alsoTargets?: readonly string[];
  readonly prompt?: string;
  readonly queueable: boolean;
  /** On the command card (false: right-click, typed or panel only). */
  readonly card: boolean;
  readonly irreversible?: string;
  readonly icon: string;
}

export const PAGES = {
  root: '',
  build: 'build',
  train: 'train',
  research: 'research',
} as const;

const costList = (cost: Readonly<Record<string, number>>): { resource: string; amount: number }[] => Object.entries(cost).map(([resource, amount]) => ({ resource, amount }));

/** Art slot id of a definition's icon (the host's art pack answers it; the surface shows initials until then). */
export const iconOf = (ruleset: string, faction: string, role: string): string => `${ruleset}/${faction}/${role}/icon/none`;

const TRAIN_SLOT: Readonly<Record<string, Slot>> = {
  worker: { row: 0, col: 0 },
  melee: { row: 0, col: 0 },
  ranged: { row: 0, col: 1 },
  siege: { row: 0, col: 2 },
  caster: { row: 1, col: 0 },
  air: { row: 1, col: 1 },
  naval: { row: 1, col: 2 },
  transport: { row: 2, col: 0 },
};
const BUILD_SLOT: Readonly<Record<string, Slot>> = {
  'town-hall': { row: 0, col: 0 },
  supply: { row: 0, col: 1 },
  production: { row: 0, col: 2 },
  tech: { row: 1, col: 0 },
  'air-field': { row: 1, col: 1 },
  shipyard: { row: 1, col: 2 },
  'defence-tower': { row: 2, col: 0 },
  extractor: { row: 2, col: 1 },
};

interface OrderSpec {
  readonly id: OrderKind;
  readonly label: string;
  readonly slot: Slot;
  readonly keys: readonly string[];
  readonly tooltip: string;
  readonly target?: string;
  readonly alsoTargets?: readonly string[];
  readonly prompt?: string;
  readonly queueable?: boolean;
  readonly card?: boolean;
  readonly irreversible?: string;
  readonly role: 'worker' | 'combat' | 'mobile' | 'armed' | 'all' | 'producer' | 'building' | 'hook-building';
}

/** Orders that are not bound to a definition, in the order the right-click scan tries them (targets that mean something first, ground last). */
const GENERIC: readonly OrderSpec[] = [
  { id: 'attack', label: 'Attack that target', slot: { row: 0, col: 2 }, keys: ['A'], tooltip: 'Attack an enemy unit or building. Right-click an enemy to give this order.', target: 'enemy', prompt: 'Click an enemy to attack.', queueable: true, card: false, role: 'armed' },
  { id: 'harvest', label: 'Harvest', slot: { row: 1, col: 2 }, keys: ['G', 'H'], tooltip: 'Send workers to gather from a resource. Right-click a resource to give this order.', target: 'resource', prompt: 'Click a resource to harvest.', queueable: true, role: 'worker' },
  { id: 'repair', label: 'Repair', slot: { row: 2, col: 1 }, keys: ['R'], tooltip: 'Workers repair a damaged building of yours, or finish one that was left unbuilt. Costs half of the building over the repair.', target: 'building', prompt: 'Click a building to repair.', queueable: true, role: 'worker' },
  { id: 'follow', label: 'Follow', slot: { row: 0, col: 0 }, keys: ['F'], tooltip: 'Follow one of your units. Right-click a friendly unit to give this order.', target: 'own', prompt: 'Click a unit to follow.', queueable: true, card: false, role: 'mobile' },
  { id: 'move', label: 'Move', slot: { row: 0, col: 0 }, keys: ['M'], tooltip: 'Move to a spot. Right-click the ground to give this order. Several units keep a formation and travel at the slowest speed.', target: 'map-point', prompt: 'Click where to move.', queueable: true, role: 'mobile' },
  { id: 'stop', label: 'Stop', slot: { row: 0, col: 1 }, keys: ['S'], tooltip: 'Stop and drop every waiting order.', role: 'mobile' },
  { id: 'attack-move', label: 'Attack', slot: { row: 0, col: 2 }, keys: ['A'], tooltip: 'Move to a spot and fight anything met on the way.', target: 'map-point', prompt: 'Click where to attack-move.', queueable: true, role: 'armed' },
  { id: 'patrol', label: 'Patrol', slot: { row: 1, col: 0 }, keys: ['P'], tooltip: 'Walk back and forth between here and a spot, fighting on the way.', target: 'map-point', prompt: 'Click where to patrol to.', queueable: true, role: 'combat' },
  { id: 'hold', label: 'Hold position', slot: { row: 1, col: 1 }, keys: ['H'], tooltip: 'Stand still and fight only what comes into range.', role: 'combat' },
  { id: 'set-stance', label: 'Stance', slot: { row: 1, col: 2 }, keys: ['N', 'T'], tooltip: 'Choose how these units react to enemies: aggressive, defensive, hold or passive.', role: 'combat' },
  { id: 'return-cargo', label: 'Return cargo', slot: { row: 2, col: 0 }, keys: ['C'], tooltip: 'Carry what the workers hold to the nearest drop-off, then go back to work.', role: 'worker' },
  { id: 'self-destruct', label: 'Self-destruct', slot: { row: 2, col: 2 }, keys: ['K'], tooltip: 'Destroy this unit or building at once. Nothing is refunded.', irreversible: 'Cannot be undone. This destroys the selected units or buildings for good, with no refund.', role: 'all' },
  { id: 'rally', label: 'Rally point', slot: { row: 0, col: 2 }, keys: ['Y', 'R'], tooltip: 'New units go to this spot. Aim at a resource and new workers harvest it.', target: 'map-point', alsoTargets: ['resource', 'own'], prompt: 'Click where new units should gather.', role: 'producer' },
  { id: 'cancel-train', label: 'Cancel last in queue', slot: { row: 1, col: 0 }, keys: ['X'], tooltip: 'Take the last item out of the production queue and get its cost back.', role: 'producer' },
  { id: 'cancel-build', label: 'Cancel construction', slot: { row: 1, col: 1 }, keys: ['Z', 'C'], tooltip: 'Stop building this and get everything back.', irreversible: 'Cannot be undone. The unfinished building is removed and its full cost is refunded.', role: 'building' },
  { id: 'liftoff', label: 'Lift off', slot: { row: 1, col: 2 }, keys: ['L'], tooltip: 'Lift the building into the air so it can fly to a new spot. The production queue must be empty.', role: 'hook-building' },
  { id: 'land', label: 'Land', slot: { row: 2, col: 0 }, keys: ['D', 'L'], tooltip: 'Land a lifted building on a free spot.', target: 'map-point', prompt: 'Click where to land.', role: 'hook-building' },
];

const unitsBy = (rs: Ruleset, f: (u: UnitDef) => boolean): string[] => rs.units.filter(f).map((u) => u.id);

export interface PagePlan {
  readonly id: string;
  readonly label: string;
  readonly slot: Slot;
  readonly hotkey: string;
  readonly tooltip: string;
}

export interface CardPlan {
  readonly items: readonly PlanItem[];
  readonly pages: readonly PagePlan[];
}

const PAGE_SPECS: readonly { id: string; label: string; slot: Slot; keys: readonly string[]; tooltip: string }[] = [
  { id: PAGES.train, label: 'Train', slot: { row: 0, col: 0 }, keys: ['T'], tooltip: 'Open the list of units this building can train.' },
  { id: PAGES.research, label: 'Research', slot: { row: 0, col: 1 }, keys: ['U'], tooltip: 'Open the list of upgrades this building can research.' },
  { id: PAGES.build, label: 'Build', slot: { row: 1, col: 0 }, keys: ['B'], tooltip: 'Open the list of buildings a worker can raise.' },
];

/** The plan for one ruleset: every capability with its page, cell, key and card text, and the pages. Deterministic. */
export function planFor(rs: Ruleset): CardPlan {
  const style = styleOfRuleset(rs.id);
  const keys = new KeyAllocator(style);
  const out: PlanItem[] = [];
  // page openers keep T, U and B in both styles (they are not grid keys), then the orders take theirs
  const pageKeys = new Map(PAGE_SPECS.map((p) => [p.id, keys.take(PAGES.root, undefined, p.keys)]));
  const liftoff = rs.hooks.find((h) => h.kind === 'liftoff');
  const archetypesFor = (role: OrderSpec['role']): string[] => {
    switch (role) {
      case 'worker':
        return unitsBy(rs, (u) => u.role === 'worker');
      case 'combat':
        return unitsBy(rs, (u) => u.role !== 'worker' && !!u.attack && u.speed > 0);
      case 'armed':
        return unitsBy(rs, (u) => !!u.attack && u.speed > 0);
      case 'mobile':
        return unitsBy(rs, (u) => u.speed > 0);
      case 'all':
        return [...rs.units.map((u) => u.id), ...rs.buildings.map((b) => b.id)];
      case 'producer':
        return rs.buildings.filter((b) => b.produces.length > 0).map((b) => b.id);
      case 'building':
        return rs.buildings.map((b) => b.id);
      case 'hook-building':
        return liftoff && liftoff.kind === 'liftoff' ? [...liftoff.buildings] : [];
    }
  };

  // ---- generic orders (root page)
  for (const g of GENERIC) {
    const archetypes = archetypesFor(g.role);
    if (archetypes.length === 0) continue;
    const hotkey = g.card === false ? '' : keys.take(PAGES.root, g.slot, g.keys);
    out.push({
      id: g.id,
      kind: g.id,
      label: g.label,
      archetypes,
      page: PAGES.root,
      slot: g.slot,
      hotkey,
      tooltip: g.tooltip,
      cost: [],
      requires: [],
      ...(g.target ? { target: g.target } : {}),
      ...(g.alsoTargets ? { alsoTargets: g.alsoTargets } : {}),
      ...(g.prompt ? { prompt: g.prompt } : {}),
      queueable: !!g.queueable,
      card: g.card !== false,
      ...(g.irreversible ? { irreversible: g.irreversible } : {}),
      icon: `${rs.id}/order/${g.id}`,
    });
  }

  // ---- spells: root page, cells below the orders, bound to the units that know them
  const spellSlots: Slot[] = [
    { row: 2, col: 0 },
    { row: 2, col: 1 },
  ];
  for (const f of rs.factions) {
    const casters = rs.units.filter((u) => u.faction === f.id && u.spells.length > 0);
    for (const u of casters) {
      u.spells.forEach((sid, i) => {
        const s = rs.spells.find((x) => x.id === sid) as SpellDef;
        const slot = spellSlots[i % spellSlots.length] as Slot;
        out.push({
          id: `cast-${s.id}`,
          kind: 'cast',
          label: s.name,
          def: s.id,
          faction: f.id,
          archetypes: [u.id],
          page: PAGES.root,
          slot,
          hotkey: keys.take(PAGES.root, slot, lettersOf(s.name)),
          tooltip: `${s.name}: costs ${s.energyCost} energy, recharges in ${Math.round(s.cooldownTicks / rs.ticksPerSecond)} s, reaches ${s.rangeTiles} tiles.`,
          cost: [],
          requires: s.requires ? [s.requires] : [],
          ...(s.target === 'unit' ? { target: 'unit' } : s.target === 'point' ? { target: 'map-point' } : {}),
          ...(s.target !== 'self' ? { prompt: s.target === 'unit' ? `Click a unit to cast ${s.name} on.` : `Click where to cast ${s.name}.` } : {}),
          queueable: s.target !== 'self',
          card: true,
          icon: iconOf(rs.id, f.id, u.role),
        });
      });
    }
  }

  // ---- build (workers), train and research (producers), per definition, on their own pages
  for (const f of rs.factions) {
    const workers = rs.units.filter((u) => u.faction === f.id && u.builds.length > 0).map((u) => u.id);
    const buildings = rs.buildings.filter((b) => b.faction === f.id);
    for (const b of buildings) {
      const slot = BUILD_SLOT[b.role] ?? { row: 2, col: 1 };
      out.push(defItem(rs, 'build', b, `build-${b.id}`, `Build ${b.name}`, workers.filter((w) => (rs.units.find((u) => u.id === w)?.builds ?? []).includes(b.id)), PAGES.build, slot, keys.take(PAGES.build, slot, lettersOf(b.name)), `Raise ${withArticle(b.name)} with a worker. Then click the ground to place it.`));
    }
    for (const b of buildings) {
      for (const uid of b.produces) {
        const u = rs.units.find((x) => x.id === uid);
        if (!u) continue;
        const slot = TRAIN_SLOT[u.role] ?? { row: 2, col: 1 };
        out.push(defItem(rs, 'train', u, `train-${u.id}`, `Train ${u.name}`, [b.id], PAGES.train, slot, keys.take(PAGES.train, slot, lettersOf(u.name)), `Train ${withArticle(u.name)}. It uses ${u.supply} ${rs.supply.name.toLowerCase()}${rs.hooks.some((h) => h.kind === 'larva-creep' && h.spawner === b.id) ? ' and one larva (the nest panel shows how many are ready)' : ''}.`));
      }
      b.researches.forEach((rid, i) => {
        const up = rs.upgrades.find((x) => x.id === rid) as UpgradeDef;
        const slot: Slot = { row: 0, col: i % 3 };
        out.push(upgradeItem(rs, up, b, slot, keys.take(PAGES.research, slot, lettersOf(up.name))));
      });
    }
  }
  const used = new Set(out.map((i) => i.page));
  const pages = PAGE_SPECS.filter((p) => used.has(p.id)).map((p) => ({ id: p.id, label: p.label, slot: p.slot, hotkey: pageKeys.get(p.id) as string, tooltip: p.tooltip }));
  return { items: out, pages };
}

function defItem(rs: Ruleset, kind: 'build' | 'train', d: BuildingDef | UnitDef, id: string, label: string, archetypes: readonly string[], page: string, slot: Slot, hotkey: string, tooltip: string): PlanItem {
  return {
    id,
    kind,
    label,
    def: d.id,
    faction: d.faction,
    archetypes,
    page,
    slot,
    hotkey,
    tooltip,
    cost: costList(d.cost),
    time: d.buildTicks,
    requires: d.requires,
    queueable: kind === 'build',
    card: true,
    icon: iconOf(rs.id, d.faction, d.role),
  };
}

function upgradeItem(rs: Ruleset, up: UpgradeDef, at: BuildingDef, slot: Slot, hotkey: string): PlanItem {
  return {
    id: `research-${up.id}`,
    kind: 'research',
    label: `Research ${up.name}`,
    def: up.id,
    faction: up.faction,
    archetypes: [at.id],
    page: PAGES.research,
    slot,
    hotkey,
    tooltip: `${up.name}: ${up.effects.map((e) => (e.kind === 'unlock' ? `unlocks ${e.def.replace(/-/g, ' ')}` : `${e.add >= 0 ? '+' : ''}${e.add} ${e.stat} for ${e.roles.join(', ')}`)).join('; ')}.`,
    cost: costList(up.cost),
    time: up.researchTicks,
    requires: up.requires,
    queueable: false,
    card: true,
    icon: iconOf(rs.id, up.faction, at.role),
  };
}

/** The game-level capabilities that are not orders: they carry no card cell. */
export const GAME_CAPABILITIES = ['start-skirmish', 'pause', 'resume', 'set-speed', 'resign', 'engine-sync', 'engine-snapshot'] as const;
