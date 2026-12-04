import type { z } from 'zod';
import { FACTION_ROLES, NODE_ROLES, ROLE_TABLE, isBuildingRole } from './roles';
import type { Ruleset } from './schema';

type Path = (string | number)[];

/** Cross-reference checks the per-field schemas cannot express. Runs inside RulesetSchema.superRefine. */
export function validateRuleset(r: Ruleset, ctx: z.RefinementCtx): void {
  const bad = (path: Path, message: string) => ctx.addIssue({ code: 'custom', path, message });

  const dupes = (what: string, path: string, ids: readonly string[]) => {
    const seen = new Set<string>();
    ids.forEach((id, i) => {
      if (seen.has(id)) bad([path, i], `duplicate ${what} id "${id}"`);
      seen.add(id);
    });
  };
  dupes('faction', 'factions', r.factions.map((f) => f.id));
  dupes('resource', 'resources', r.resources.map((x) => x.id));
  dupes('terrain', 'terrain', r.terrain.map((x) => x.id));
  dupes('damage type', 'damageTypes', r.damageTypes);
  dupes('armour type', 'armourTypes', r.armourTypes);
  // Units, buildings, upgrades and spells share one id space so `requires` and role maps are unambiguous.
  const shared = [...r.units.map((x) => x.id), ...r.buildings.map((x) => x.id), ...r.upgrades.map((x) => x.id), ...r.spells.map((x) => x.id)];
  dupes('definition', 'units', shared);

  const factions = new Set(r.factions.map((f) => f.id));
  const resources = new Set(r.resources.map((x) => x.id));
  const units = new Map(r.units.map((u) => [u.id, u]));
  const buildings = new Map(r.buildings.map((b) => [b.id, b]));
  const upgrades = new Map(r.upgrades.map((u) => [u.id, u]));
  const spells = new Map(r.spells.map((s) => [s.id, s]));
  const terrain = new Map(r.terrain.map((t) => [t.id, t]));
  const damageTypes = new Set(r.damageTypes);
  const armourTypes = new Set(r.armourTypes);
  // upgrade chains: `from` maps a target to the building that upgrades into it. A chain shares one role and one roster slot.
  const from = new Map<string, string>();
  for (const b of r.buildings) if (b.upgradesTo) from.set(b.upgradesTo, b.id);
  /** Is `anc` the building `id` or one it was upgraded from (any number of steps). */
  const isInChain = (anc: string, id: string): boolean => {
    for (let cur: string | undefined = id, n = 0; cur !== undefined && n < 16; cur = from.get(cur), n++) if (cur === anc) return true;
    return false;
  };
  const factionOf = (id: string): string | undefined => (units.get(id) ?? buildings.get(id) ?? upgrades.get(id) ?? spells.get(id))?.faction;

  // supply is a cap, not a stockpile
  if (resources.has(r.supply.id)) bad(['supply', 'id'], `supply id "${r.supply.id}" is also a resource id`);

  // damage matrix covers every damage type x armour type
  for (const d of r.damageTypes) {
    const rowM = r.damageMatrix[d];
    if (!rowM) bad(['damageMatrix', d], `damage matrix has no row for damage type "${d}"`);
    else for (const a of r.armourTypes) if (rowM[a] === undefined) bad(['damageMatrix', d, a], `damage matrix has no value for "${d}" against "${a}"`);
  }
  for (const d of Object.keys(r.damageMatrix)) {
    if (!damageTypes.has(d)) bad(['damageMatrix', d], `damage matrix names unknown damage type "${d}"`);
    else for (const a of Object.keys(r.damageMatrix[d] ?? {})) if (!armourTypes.has(a)) bad(['damageMatrix', d, a], `damage matrix names unknown armour type "${a}"`);
  }

  const checkCost = (path: Path, cost: Record<string, number>) => {
    for (const k of Object.keys(cost)) if (!resources.has(k)) bad([...path, k], `cost names unknown resource "${k}"`);
  };
  const checkAttack = (path: Path, a: { damageType: string } | null) => {
    if (a && !damageTypes.has(a.damageType)) bad([...path, 'damageType'], `unknown damage type "${a.damageType}"`);
  };
  const checkFaction = (path: Path, f: string) => {
    if (!factions.has(f)) bad([...path, 'faction'], `unknown faction "${f}"`);
  };
  /** A reference to a def of the same faction, of the given kinds. */
  const checkRef = (path: Path, ref: string, owner: string, kinds: ReadonlySet<string>[]) => {
    const f = factionOf(ref);
    if (f === undefined || !kinds.some((k) => k.has(ref))) bad(path, `"${ref}" is not a known definition here`);
    else if (f !== owner) bad(path, `"${ref}" belongs to faction "${f}", not "${owner}"`);
  };
  const ids = (m: Map<string, unknown>) => new Set(m.keys());
  const U = ids(units), B = ids(buildings), UP = ids(upgrades), S = ids(spells);

  r.units.forEach((u, i) => {
    const p: Path = ['units', i];
    checkFaction(p, u.faction);
    checkCost([...p, 'cost'], u.cost);
    checkAttack([...p, 'attack'], u.attack);
    if (!armourTypes.has(u.armour.armourType)) bad([...p, 'armour', 'armourType'], `unknown armour type "${u.armour.armourType}"`);
    if (!ROLE_TABLE[u.role].layers.includes(u.layer)) bad([...p, 'layer'], `role "${u.role}" cannot have layer "${u.layer}"`);
    if (u.energy && u.energy.start > u.energy.max) bad([...p, 'energy', 'start'], 'start energy exceeds max energy');
    if (u.role === 'worker' && !u.harvest) bad([...p, 'harvest'], 'a worker must declare harvest');
    if (u.role !== 'worker' && u.harvest) bad([...p, 'harvest'], 'only the worker role harvests');
    if (u.role === 'caster' && (!u.energy || u.spells.length === 0)) bad(p, 'a caster needs an energy pool and at least one spell');
    if (u.role !== 'caster' && u.spells.length > 0) bad([...p, 'spells'], 'only the caster role has spells');
    if (u.role === 'transport' && u.carryCapacity < 1) bad([...p, 'carryCapacity'], 'a transport must carry at least one unit');
    u.harvest?.resources.forEach((x, j) => !resources.has(x) && bad([...p, 'harvest', 'resources', j], `unknown resource "${x}"`));
    u.spells.forEach((x, j) => checkRef([...p, 'spells', j], x, u.faction, [S]));
    u.builds.forEach((x, j) => checkRef([...p, 'builds', j], x, u.faction, [B]));
    u.requires.forEach((x, j) => checkRef([...p, 'requires', j], x, u.faction, [B, UP]));
    const home = buildings.get(u.producedAt);
    if (!home) bad([...p, 'producedAt'], `unknown building "${u.producedAt}"`);
    else {
      if (home.faction !== u.faction) bad([...p, 'producedAt'], `"${home.id}" belongs to another faction`);
      if (!home.produces.includes(u.id)) bad([...p, 'producedAt'], `"${home.id}" does not list "${u.id}" in produces`);
    }
  });

  r.buildings.forEach((b, i) => {
    const p: Path = ['buildings', i];
    checkFaction(p, b.faction);
    checkCost([...p, 'cost'], b.cost);
    checkAttack([...p, 'attack'], b.attack);
    if (!armourTypes.has(b.armour.armourType)) bad([...p, 'armour', 'armourType'], `unknown armour type "${b.armour.armourType}"`);
    if (b.role === 'defence-tower' && !b.attack) bad([...p, 'attack'], 'a defence tower needs an attack');
    if (b.role === 'extractor' && b.placeOn !== 'resource-node') bad([...p, 'placeOn'], 'an extractor is placed on a resource node');
    if (b.role === 'shipyard' && b.placeOn !== 'shore') bad([...p, 'placeOn'], 'a shipyard is placed on the shore');
    if (b.role === 'supply' && b.supplyProvided < 1) bad([...p, 'supplyProvided'], 'a supply building must provide supply');
    if (b.role === 'town-hall' && b.dropOff.length === 0) bad([...p, 'dropOff'], 'a town hall accepts resources');
    b.dropOff.forEach((x, j) => !resources.has(x) && bad([...p, 'dropOff', j], `unknown resource "${x}"`));
    b.produces.forEach((x, j) => {
      checkRef([...p, 'produces', j], x, b.faction, [U]);
      const home = units.get(x)?.producedAt;
      if (home !== undefined && home !== b.id && !isInChain(home, b.id)) bad([...p, 'produces', j], `"${x}" is produced at "${home}"`);
    });
    b.researches.forEach((x, j) => {
      checkRef([...p, 'researches', j], x, b.faction, [UP]);
      const at = upgrades.get(x)?.researchedAt;
      if (at !== undefined && at !== b.id && !isInChain(at, b.id)) bad([...p, 'researches', j], `"${x}" is researched at "${at}"`);
    });
    b.requires.forEach((x, j) => checkRef([...p, 'requires', j], x, b.faction, [B, UP]));
    // every building can be built by its faction's worker
    const worker = r.units.find((u) => u.faction === b.faction && u.role === 'worker');
    if (from.has(b.id)) {
      if (worker?.builds.includes(b.id)) bad(p, `"${b.id}" is an upgrade target, so no worker may build it from scratch`);
    } else if (worker && !worker.builds.includes(b.id)) bad(p, `no worker of "${b.faction}" can build "${b.id}"`);
    if (b.upgradesTo) {
      const t = buildings.get(b.upgradesTo);
      const up = [...p, 'upgradesTo'];
      if (!t) bad(up, `unknown building "${b.upgradesTo}"`);
      else {
        if (t.id === b.id) bad(up, 'a building cannot upgrade to itself');
        if (t.faction !== b.faction) bad(up, `"${t.id}" belongs to faction "${t.faction}", not "${b.faction}"`);
        if (t.role !== b.role) bad(up, `an upgrade keeps the role: "${t.id}" is "${t.role}", "${b.id}" is "${b.role}"`);
        if (t.footprint.w !== b.footprint.w || t.footprint.h !== b.footprint.h) bad(up, 'an upgrade happens in place, so the footprint must not change');
        if (t.placeOn !== b.placeOn) bad(up, 'an upgrade keeps the place rule');
        if ([...buildings.values()].filter((x) => x.upgradesTo === t.id).length > 1) bad(up, `"${t.id}" is the target of more than one upgrade`);
      }
    }
  });
  // a chain must end: following `upgradesTo` from any building stops within 16 steps
  r.buildings.forEach((b, i) => {
    let cur: string | undefined = b.id;
    let n = 0;
    while (cur !== undefined && n++ < 16) cur = buildings.get(cur)?.upgradesTo;
    if (cur !== undefined) bad(['buildings', i, 'upgradesTo'], 'upgrade chain loops or is longer than 16 steps');
  });

  r.upgrades.forEach((u, i) => {
    const p: Path = ['upgrades', i];
    checkFaction(p, u.faction);
    checkCost([...p, 'cost'], u.cost);
    checkRef([...p, 'researchedAt'], u.researchedAt, u.faction, [B]);
    if (buildings.get(u.researchedAt) && !buildings.get(u.researchedAt)?.researches.includes(u.id)) bad([...p, 'researchedAt'], `"${u.researchedAt}" does not list "${u.id}" in researches`);
    u.requires.forEach((x, j) => checkRef([...p, 'requires', j], x, u.faction, [B, UP]));
    u.effects.forEach((e, j) => {
      if (e.kind === 'unlock') checkRef([...p, 'effects', j, 'def'], e.def, u.faction, [U, B]);
    });
  });

  r.spells.forEach((s, i) => {
    const p: Path = ['spells', i];
    checkFaction(p, s.faction);
    if (s.requires) checkRef([...p, 'requires'], s.requires, s.faction, [UP]);
    if (s.effect.kind === 'damage' && !damageTypes.has(s.effect.damageType)) bad([...p, 'effect', 'damageType'], `unknown damage type "${s.effect.damageType}"`);
    if (s.effect.kind === 'invisibility' && s.target === 'point') bad([...p, 'target'], 'invisibility goes on a unit or on the caster');
    if (s.effect.kind === 'detection' && s.target === 'unit') bad([...p, 'target'], 'detection is cast on the caster or on a point');
    if (s.autoCast && !(s.target === 'unit' && (s.effect.kind === 'heal' || s.effect.kind === 'damage'))) bad([...p, 'autoCast'], 'auto-cast is only for spells on a unit that heal or damage');
    if (s.effect.kind === 'summon') checkRef([...p, 'effect', 'unit'], s.effect.unit, s.faction, [U]);
    if (!r.units.some((u) => u.spells.includes(s.id))) bad(p, `no unit casts spell "${s.id}"`);
  });

  // factions: exhaustive role map, each mapped def is the def of that role and faction, every def is mapped
  r.factions.forEach((f, i) => {
    FACTION_ROLES.forEach((role) => {
      const m = f.roles[role];
      const p: Path = ['factions', i, 'roles', role];
      if (m && 'def' in m) {
        const d = isBuildingRole(role) ? buildings.get(m.def) : units.get(m.def);
        if (!d) bad(p, `role "${role}" maps to unknown ${isBuildingRole(role) ? 'building' : 'unit'} "${m.def}"`);
        else if (d.faction !== f.id) bad(p, `"${m.def}" belongs to faction "${d.faction}"`);
        else if (d.role !== role) bad(p, `"${m.def}" has role "${d.role}", not "${role}"`);
      }
    });
  });
  for (const [kind, defs] of [['units', r.units], ['buildings', r.buildings]] as const) {
    defs.forEach((d, i) => {
      const m = r.factions.find((f) => f.id === d.faction)?.roles[d.role];
      // a tier reached by `upgradesTo` shares the roster slot of the building it grows from
      if (kind === 'buildings' && from.has(d.id)) {
        const root = [...buildings.values()].find((x) => x.id !== d.id && isInChain(x.id, d.id) && !from.has(x.id));
        if (!root || !m || !('def' in m) || m.def !== root.id) bad([kind, i, 'role'], `faction "${d.faction}" must map role "${d.role}" to the start of the chain that reaches "${d.id}"`);
        return;
      }
      if (!m || !('def' in m) || m.def !== d.id) bad([kind, i, 'role'], `faction "${d.faction}" does not map role "${d.role}" to "${d.id}" (one definition per role)`);
    });
  }

  // resources and node roles
  const usedNodeRoles = new Set<string>();
  r.resources.forEach((x, i) => {
    if (usedNodeRoles.has(x.nodeRole)) bad(['resources', i, 'nodeRole'], `node role "${x.nodeRole}" holds more than one resource`);
    usedNodeRoles.add(x.nodeRole);
    // a vent resource needs a mapped extractor in every faction
    if (x.nodeRole === 'node-vent') {
      r.factions.forEach((f, j) => {
        const m = f.roles.extractor;
        if (!m || !('def' in m)) bad(['factions', j, 'roles', 'extractor'], `resource "${x.id}" is a vent resource, so faction "${f.id}" needs an extractor`);
      });
    }
  });
  const declaredUnused = new Set<string>();
  r.unusedNodeRoles.forEach((u, i) => {
    if (declaredUnused.has(u.role)) bad(['unusedNodeRoles', i], `node role "${u.role}" is listed twice`);
    declaredUnused.add(u.role);
    if (usedNodeRoles.has(u.role)) bad(['unusedNodeRoles', i], `node role "${u.role}" is used by a resource and also marked unused`);
  });
  for (const nr of NODE_ROLES) if (!usedNodeRoles.has(nr) && !declaredUnused.has(nr)) bad(['unusedNodeRoles'], `node role "${nr}" is neither used by a resource nor marked unused`);

  // workers may only harvest what some town hall of their faction accepts
  r.units.forEach((u, i) => {
    if (!u.harvest) return;
    for (const res of u.harvest.resources) {
      const ok = r.buildings.some((b) => b.faction === u.faction && b.dropOff.includes(res));
      if (!ok) bad(['units', i, 'harvest', 'resources'], `no building of "${u.faction}" accepts "${res}"`);
    }
  });

  // hooks: at most one per kind, references resolve inside the listed factions
  const hookKinds = new Set<string>();
  r.hooks.forEach((h, i) => {
    const p: Path = ['hooks', i];
    if (hookKinds.has(h.kind)) bad(p, `hook "${h.kind}" is listed twice`);
    hookKinds.add(h.kind);
    h.factions.forEach((f, j) => !factions.has(f) && bad([...p, 'factions', j], `unknown faction "${f}"`));
    const building = (path: Path, id: string) => {
      const b = buildings.get(id);
      if (!b) bad(path, `unknown building "${id}"`);
      else if (!h.factions.includes(b.faction)) bad(path, `"${id}" belongs to a faction that does not opt in to ${h.kind}`);
    };
    if (h.kind === 'larva-creep') {
      building([...p, 'spawner'], h.spawner);
      h.creepSources.forEach((x, j) => building([...p, 'creepSources', j], x));
      const t = terrain.get(h.creepTerrain);
      if (!t) bad([...p, 'creepTerrain'], `unknown terrain "${h.creepTerrain}"`);
      else if (!t.overlay) bad([...p, 'creepTerrain'], `terrain "${t.id}" must be an overlay`);
    } else if (h.kind === 'power-shields') {
      building([...p, 'powerSource'], h.powerSource);
      h.needsPower.forEach((x, j) => building([...p, 'needsPower', j], x));
    } else h.buildings.forEach((x, j) => building([...p, 'buildings', j], x));
  });

  // requires graph has no cycle
  const deps = (id: string): readonly string[] => (units.get(id) ?? buildings.get(id) ?? upgrades.get(id))?.requires ?? [];
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) return void bad(['units'], `requires cycle: ${[...trail, id].join(' -> ')}`);
    state.set(id, 1);
    for (const d of deps(id)) visit(d, [...trail, id]);
    state.set(id, 2);
  };
  for (const id of [...units.keys(), ...buildings.keys(), ...upgrades.keys()]) visit(id, []);
}
