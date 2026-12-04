import type { RulesetInput } from '../schema';
import { arm, hit } from './helpers';

/**
 * `rts-scifi`: minerals, gas and a supply cap, no naval layer. Two factions with original names:
 * Halcyon Ascendancy (powered platforms, shields, liftoff) and Hollow Brood (larvae and spreading biomat).
 * Both factions opt in to their mechanic hooks through the ruleset-level `hooks` list.
 */
const HC = 'halcyon';
const HB = 'hollow';

const hcBuilds = ['anchor-platform', 'conduit-spire', 'foundry-bay', 'lattice-lab', 'launch-cradle', 'pulse-turret', 'vent-siphon'];
const hbBuilds = ['brood-nest', 'brood-pool', 'fang-den', 'gene-vault', 'wing-roost', 'thorn-spire', 'vent-maw'];
const harvest = { resources: ['minerals', 'gas'], carry: 8, gatherTicks: 30 };
const noNaval = { unused: 'No naval layer in this setting.' };
const noShipyard = { unused: 'No naval units, so no shipyard.' };

export const rtsScifi: RulesetInput = {
  schemaVersion: 1,
  id: 'rts-scifi',
  name: 'Frontier Wars',
  ticksPerSecond: 10,
  supply: { id: 'supply', name: 'Supply', cap: 200, startingCap: 0 },
  resources: [
    { id: 'minerals', name: 'Minerals', nodeRole: 'node-mined', nodeAmount: 2500, gatherAmount: 8, startingStock: 400 },
    { id: 'gas', name: 'Gas', nodeRole: 'node-vent', nodeAmount: 2500, gatherAmount: 8, startingStock: 0 },
  ],
  unusedNodeRoles: [{ role: 'node-timber', reason: 'No timber resource in this setting.' }],
  damageTypes: ['kinetic', 'energy', 'blast', 'corrosive'],
  armourTypes: ['light', 'armoured', 'massive', 'structure'],
  damageMatrix: {
    kinetic: { light: 100, armoured: 70, massive: 50, structure: 60 },
    energy: { light: 90, armoured: 100, massive: 100, structure: 90 },
    blast: { light: 60, armoured: 100, massive: 130, structure: 150 },
    corrosive: { light: 130, armoured: 100, massive: 80, structure: 100 },
  },
  terrain: [
    { id: 'plating', name: 'Plating', passable: { ground: true, air: true, naval: false }, buildable: true },
    { id: 'regolith', name: 'Regolith', passable: { ground: true, air: true, naval: false }, buildable: true },
    { id: 'dust', name: 'Dust', passable: { ground: true, air: true, naval: false }, buildable: false, moveCostPct: 125, variants: 3 },
    { id: 'ridge', name: 'Ridge', passable: { ground: true, air: true, naval: false }, buildable: true, elevation: 1 },
    { id: 'cliff', name: 'Cliff', passable: { ground: false, air: true, naval: false }, buildable: false, elevation: 2, blocksSight: true },
    { id: 'chasm', name: 'Chasm', passable: { ground: false, air: true, naval: false }, buildable: false, variants: 2 },
    { id: 'biomat', name: 'Biomat', passable: { ground: true, air: true, naval: false }, buildable: false, overlay: true },
  ],
  hooks: [
    {
      kind: 'larva-creep',
      factions: [HB],
      spawner: 'brood-nest',
      larvaCap: 3,
      larvaTicks: 110,
      creepTerrain: 'biomat',
      creepSources: ['brood-nest', 'brood-pool'],
      creepRadiusTiles: 10,
    },
    {
      kind: 'power-shields',
      factions: [HC],
      powerSource: 'conduit-spire',
      radiusTiles: 6,
      needsPower: ['foundry-bay', 'lattice-lab', 'launch-cradle', 'pulse-turret'],
      shieldPct: 40,
      shieldRegenPerSecond: 2,
    },
    { kind: 'liftoff', factions: [HC], buildings: ['anchor-platform', 'orbital-platform', 'zenith-platform', 'foundry-bay'], liftTicks: 30, landTicks: 30, flySpeed: 800 },
  ],
  factions: [
    {
      id: HC,
      name: 'Halcyon Ascendancy',
      blurb: 'Orbital engineers. Powered platforms, projected shields, buildings that relocate.',
      roles: {
        worker: { def: 'fabricator' }, melee: { def: 'blade-sentinel' }, ranged: { def: 'pulse-rifleman' }, caster: { def: 'arcwright' },
        siege: { def: 'lance-walker' }, air: { def: 'skimmer' }, naval: noNaval, transport: { def: 'hauler-skiff' },
        'town-hall': { def: 'anchor-platform' }, supply: { def: 'conduit-spire' }, production: { def: 'foundry-bay' }, tech: { def: 'lattice-lab' },
        'air-field': { def: 'launch-cradle' }, shipyard: noShipyard, 'defence-tower': { def: 'pulse-turret' }, extractor: { def: 'vent-siphon' },
      },
    },
    {
      id: HB,
      name: 'Hollow Brood',
      blurb: 'A living swarm. Units hatch from larvae and the biomat spreads under every nest.',
      roles: {
        worker: { def: 'gnawer' }, melee: { def: 'rendclaw' }, ranged: { def: 'spitter' }, caster: { def: 'blightcaller' },
        siege: { def: 'mortar-grub' }, air: { def: 'glidemaw' }, naval: noNaval, transport: { def: 'haulwing' },
        'town-hall': { def: 'brood-nest' }, supply: { def: 'brood-pool' }, production: { def: 'fang-den' }, tech: { def: 'gene-vault' },
        'air-field': { def: 'wing-roost' }, shipyard: noShipyard, 'defence-tower': { def: 'thorn-spire' }, extractor: { def: 'vent-maw' },
      },
    },
  ],
  units: [
    // ---- Halcyon Ascendancy
    { id: 'fabricator', name: 'Fabricator', faction: HC, role: 'worker', layer: 'ground', producedAt: 'anchor-platform', cost: { minerals: 50 }, buildTicks: 120, hp: 45, armour: arm('light', 0), sightTiles: 6, speed: 2400, supply: 1, attack: hit('kinetic', 5, 15, 1, ['ground']), harvest, builds: hcBuilds },
    { id: 'blade-sentinel', name: 'Blade Sentinel', faction: HC, role: 'melee', layer: 'ground', producedAt: 'foundry-bay', cost: { minerals: 100 }, buildTicks: 200, hp: 100, armour: arm('armoured', 1), sightTiles: 6, speed: 2300, supply: 2, attack: hit('energy', 16, 15, 1, ['ground']) },
    { id: 'pulse-rifleman', name: 'Pulse Rifleman', faction: HC, role: 'ranged', layer: 'ground', producedAt: 'foundry-bay', cost: { minerals: 60 }, buildTicks: 180, hp: 45, armour: arm('light', 0), sightTiles: 7, speed: 2400, supply: 1, attack: hit('kinetic', 6, 11, 5, ['ground', 'air']) },
    { id: 'arcwright', name: 'Arcwright', faction: HC, role: 'caster', layer: 'ground', producedAt: 'lattice-lab', requires: ['lattice-lab'], cost: { minerals: 50, gas: 100 }, buildTicks: 300, hp: 40, armour: arm('light', 0), sightTiles: 9, speed: 2400, supply: 2, attack: hit('energy', 8, 20, 4, ['ground', 'air']), energy: { max: 200, start: 50, regenPerSecond: 1 }, spells: ['arc-lance', 'drag-field'] },
    { id: 'lance-walker', name: 'Lance Walker', faction: HC, role: 'siege', layer: 'ground', producedAt: 'foundry-bay', requires: ['lattice-lab'], cost: { minerals: 150, gas: 100 }, buildTicks: 350, hp: 175, armour: arm('massive', 1), sightTiles: 10, speed: 1900, supply: 3, attack: hit('blast', 40, 30, 11, ['ground'], { minRangeTiles: 2, splashRadiusTiles: 1, projectileSpeed: 12000 }) },
    { id: 'skimmer', name: 'Skimmer', faction: HC, role: 'air', layer: 'air', producedAt: 'launch-cradle', cost: { minerals: 150, gas: 100 }, buildTicks: 340, hp: 120, armour: arm('armoured', 0), sightTiles: 8, speed: 3600, supply: 2, attack: hit('energy', 10, 12, 4, ['ground', 'air'], { projectileSpeed: 16000 }) },
    { id: 'hauler-skiff', name: 'Hauler Skiff', faction: HC, role: 'transport', layer: 'air', producedAt: 'launch-cradle', cost: { minerals: 100, gas: 100 }, buildTicks: 300, hp: 150, armour: arm('armoured', 1), sightTiles: 8, speed: 3000, supply: 2, carryCapacity: 8 },
    // ---- Hollow Brood
    { id: 'gnawer', name: 'Gnawer', faction: HB, role: 'worker', layer: 'ground', producedAt: 'brood-nest', cost: { minerals: 50 }, buildTicks: 110, hp: 40, armour: arm('light', 0), sightTiles: 6, speed: 2400, supply: 1, attack: hit('corrosive', 5, 15, 1, ['ground']), harvest, builds: hbBuilds },
    { id: 'rendclaw', name: 'Rendclaw', faction: HB, role: 'melee', layer: 'ground', producedAt: 'fang-den', cost: { minerals: 75 }, buildTicks: 160, hp: 80, armour: arm('light', 1), sightTiles: 6, speed: 2800, supply: 1, attack: hit('corrosive', 11, 11, 1, ['ground']) },
    { id: 'spitter', name: 'Spitter', faction: HB, role: 'ranged', layer: 'ground', producedAt: 'fang-den', cost: { minerals: 75, gas: 25 }, buildTicks: 190, hp: 70, armour: arm('light', 0), sightTiles: 7, speed: 2600, supply: 1, attack: hit('corrosive', 9, 14, 5, ['ground', 'air'], { projectileSpeed: 14000 }) },
    { id: 'blightcaller', name: 'Blightcaller', faction: HB, role: 'caster', layer: 'ground', producedAt: 'gene-vault', requires: ['gene-vault'], cost: { minerals: 100, gas: 100 }, buildTicks: 280, hp: 90, armour: arm('light', 0), sightTiles: 9, speed: 2500, supply: 2, attack: hit('corrosive', 6, 18, 4, ['ground', 'air']), energy: { max: 200, start: 75, regenPerSecond: 1 }, spells: ['caustic-bloom', 'spore-sight'] },
    { id: 'mortar-grub', name: 'Mortar Grub', faction: HB, role: 'siege', layer: 'ground', producedAt: 'fang-den', requires: ['gene-vault'], cost: { minerals: 125, gas: 100 }, buildTicks: 330, hp: 130, armour: arm('armoured', 1), sightTiles: 9, speed: 2000, supply: 3, attack: hit('corrosive', 32, 28, 9, ['ground'], { minRangeTiles: 2, splashRadiusTiles: 1, projectileSpeed: 10000 }) },
    { id: 'glidemaw', name: 'Glidemaw', faction: HB, role: 'air', layer: 'air', producedAt: 'wing-roost', cost: { minerals: 125, gas: 75 }, buildTicks: 300, hp: 110, armour: arm('light', 1), sightTiles: 8, speed: 3400, supply: 2, attack: hit('corrosive', 9, 13, 3, ['ground', 'air'], { projectileSpeed: 15000 }) },
    { id: 'haulwing', name: 'Haulwing', faction: HB, role: 'transport', layer: 'air', producedAt: 'wing-roost', cost: { minerals: 100, gas: 75 }, buildTicks: 280, hp: 140, armour: arm('armoured', 0), sightTiles: 8, speed: 2800, supply: 2, carryCapacity: 8 },
  ],
  buildings: [
    // ---- Halcyon Ascendancy
    { id: 'anchor-platform', name: 'Anchor Platform', faction: HC, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 3 }, cost: { minerals: 400 }, buildTicks: 1000, hp: 1500, armour: arm('structure', 1), sightTiles: 9, supplyProvided: 10, dropOff: ['minerals', 'gas'], produces: ['fabricator'], upgradesTo: 'orbital-platform' },
    { id: 'conduit-spire', name: 'Conduit Spire', faction: HC, role: 'supply', placeOn: 'open-ground', footprint: { w: 2, h: 2 }, cost: { minerals: 100 }, buildTicks: 350, hp: 400, armour: arm('structure', 1), sightTiles: 5, supplyProvided: 8 },
    { id: 'foundry-bay', name: 'Foundry Bay', faction: HC, role: 'production', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['conduit-spire'], cost: { minerals: 150 }, buildTicks: 650, hp: 1000, armour: arm('structure', 1), sightTiles: 7, produces: ['blade-sentinel', 'pulse-rifleman', 'lance-walker'] },
    { id: 'lattice-lab', name: 'Lattice Lab', faction: HC, role: 'tech', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['foundry-bay'], cost: { minerals: 150, gas: 100 }, buildTicks: 700, hp: 850, armour: arm('structure', 1), sightTiles: 7, produces: ['arcwright'], researches: ['focused-optics', 'layered-plating', 'wide-scan', 'bulwark-plating', 'overcharge-cells'] },
    { id: 'launch-cradle', name: 'Launch Cradle', faction: HC, role: 'air-field', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['lattice-lab'], cost: { minerals: 150, gas: 100 }, buildTicks: 700, hp: 1000, armour: arm('structure', 1), sightTiles: 7, produces: ['skimmer', 'hauler-skiff'] },
    { id: 'pulse-turret', name: 'Pulse Turret', faction: HC, role: 'defence-tower', placeOn: 'open-ground', footprint: { w: 2, h: 2 }, requires: ['foundry-bay'], cost: { minerals: 100 }, buildTicks: 400, hp: 300, armour: arm('structure', 1), sightTiles: 11, attack: hit('energy', 20, 15, 7, ['ground', 'air'], { projectileSpeed: 16000 }) },
    { id: 'vent-siphon', name: 'Vent Siphon', faction: HC, role: 'extractor', placeOn: 'resource-node', footprint: { w: 3, h: 3 }, requires: ['anchor-platform'], cost: { minerals: 75 }, buildTicks: 480, hp: 450, armour: arm('structure', 1), sightTiles: 6, dropOff: ['gas'] },
    // Town hall tiers (BuildingDef.upgradesTo): an upgrade costs the target's cost, takes its buildTicks and keeps the building in place.
    { id: 'orbital-platform', name: 'Orbital Platform', faction: HC, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 3 }, requires: ['foundry-bay'], cost: { minerals: 150 }, buildTicks: 500, hp: 1800, armour: arm('structure', 1), sightTiles: 10, supplyProvided: 10, dropOff: ['minerals', 'gas'], produces: ['fabricator'], upgradesTo: 'zenith-platform' },
    { id: 'zenith-platform', name: 'Zenith Platform', faction: HC, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 3 }, requires: ['lattice-lab'], cost: { minerals: 200, gas: 150 }, buildTicks: 650, hp: 2200, armour: arm('structure', 2), sightTiles: 11, supplyProvided: 10, dropOff: ['minerals', 'gas'], produces: ['fabricator'] },
    // ---- Hollow Brood
    { id: 'brood-nest', name: 'Brood Nest', faction: HB, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 3 }, cost: { minerals: 300 }, buildTicks: 1100, hp: 1250, armour: arm('structure', 1), sightTiles: 9, supplyProvided: 6, dropOff: ['minerals', 'gas'], produces: ['gnawer'] },
    { id: 'brood-pool', name: 'Brood Pool', faction: HB, role: 'supply', placeOn: 'open-ground', footprint: { w: 2, h: 2 }, cost: { minerals: 100 }, buildTicks: 300, hp: 300, armour: arm('structure', 0), sightTiles: 5, supplyProvided: 8 },
    { id: 'fang-den', name: 'Fang Den', faction: HB, role: 'production', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['brood-nest'], cost: { minerals: 150 }, buildTicks: 600, hp: 800, armour: arm('structure', 1), sightTiles: 7, produces: ['rendclaw', 'spitter', 'mortar-grub'] },
    { id: 'gene-vault', name: 'Gene Vault', faction: HB, role: 'tech', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['fang-den'], cost: { minerals: 100, gas: 100 }, buildTicks: 650, hp: 750, armour: arm('structure', 1), sightTiles: 7, produces: ['blightcaller'], researches: ['sharpened-claws', 'thick-carapace', 'keen-senses'] },
    { id: 'wing-roost', name: 'Wing Roost', faction: HB, role: 'air-field', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['gene-vault'], cost: { minerals: 200, gas: 100 }, buildTicks: 650, hp: 850, armour: arm('structure', 1), sightTiles: 7, produces: ['glidemaw', 'haulwing'] },
    { id: 'thorn-spire', name: 'Thorn Spire', faction: HB, role: 'defence-tower', placeOn: 'open-ground', footprint: { w: 2, h: 2 }, requires: ['fang-den'], cost: { minerals: 100 }, buildTicks: 350, hp: 350, armour: arm('structure', 1), sightTiles: 10, attack: hit('corrosive', 18, 14, 7, ['ground', 'air'], { projectileSpeed: 14000 }) },
    { id: 'vent-maw', name: 'Vent Maw', faction: HB, role: 'extractor', placeOn: 'resource-node', footprint: { w: 3, h: 3 }, requires: ['brood-nest'], cost: { minerals: 25 }, buildTicks: 450, hp: 400, armour: arm('structure', 0), sightTiles: 6, dropOff: ['gas'] },
  ],
  upgrades: [
    { id: 'focused-optics', name: 'Focused Optics', faction: HC, researchedAt: 'lattice-lab', cost: { minerals: 100, gas: 100 }, researchTicks: 600, effects: [{ kind: 'stat', stat: 'damage', add: 2, roles: ['melee', 'ranged', 'air'] }] },
    { id: 'layered-plating', name: 'Layered Plating', faction: HC, researchedAt: 'lattice-lab', requires: ['focused-optics'], cost: { minerals: 150, gas: 150 }, researchTicks: 800, effects: [{ kind: 'stat', stat: 'armour', add: 1, roles: ['melee', 'ranged', 'siege', 'air'] }] },
    { id: 'wide-scan', name: 'Wide Scan', faction: HC, researchedAt: 'lattice-lab', cost: { minerals: 100, gas: 100 }, researchTicks: 500, effects: [{ kind: 'stat', stat: 'sight', add: 2, roles: ['ranged', 'air'] }] },
    { id: 'bulwark-plating', name: 'Bulwark Plating', faction: HC, researchedAt: 'lattice-lab', requires: ['orbital-platform'], cost: { minerals: 100, gas: 75 }, researchTicks: 500, effects: [{ kind: 'stat', stat: 'hp', add: 200, roles: ['town-hall', 'defence-tower'] }] },
    { id: 'overcharge-cells', name: 'Overcharge Cells', faction: HC, researchedAt: 'lattice-lab', requires: ['zenith-platform'], cost: { minerals: 200, gas: 150 }, researchTicks: 700, effects: [{ kind: 'stat', stat: 'damage', add: 1, roles: ['melee', 'ranged', 'siege', 'air'] }] },
    { id: 'sharpened-claws', name: 'Sharpened Claws', faction: HB, researchedAt: 'gene-vault', cost: { minerals: 100, gas: 100 }, researchTicks: 600, effects: [{ kind: 'stat', stat: 'damage', add: 2, roles: ['melee', 'ranged', 'air'] }] },
    { id: 'thick-carapace', name: 'Thick Carapace', faction: HB, researchedAt: 'gene-vault', requires: ['sharpened-claws'], cost: { minerals: 150, gas: 150 }, researchTicks: 800, effects: [{ kind: 'stat', stat: 'armour', add: 1, roles: ['melee', 'ranged', 'siege', 'air'] }] },
    { id: 'keen-senses', name: 'Keen Senses', faction: HB, researchedAt: 'gene-vault', cost: { minerals: 100, gas: 100 }, researchTicks: 500, effects: [{ kind: 'stat', stat: 'sight', add: 2, roles: ['ranged', 'air'] }] },
  ],
  spells: [
    { id: 'arc-lance', name: 'Arc Lance', faction: HC, energyCost: 50, cooldownTicks: 100, castTicks: 5, rangeTiles: 7, target: 'unit', effect: { kind: 'damage', amount: 45, damageType: 'energy' } },
    { id: 'drag-field', name: 'Drag Field', faction: HC, energyCost: 75, cooldownTicks: 200, castTicks: 8, rangeTiles: 8, target: 'point', effect: { kind: 'buff', stat: 'speed', add: -1000, durationTicks: 200, radiusTiles: 2 } },
    { id: 'caustic-bloom', name: 'Caustic Bloom', faction: HB, energyCost: 75, cooldownTicks: 150, castTicks: 8, rangeTiles: 8, target: 'point', effect: { kind: 'damage', amount: 40, damageType: 'corrosive', radiusTiles: 2 } },
    { id: 'spore-sight', name: 'Spore Sight', faction: HB, energyCost: 50, cooldownTicks: 150, castTicks: 5, rangeTiles: 10, target: 'point', effect: { kind: 'reveal', radiusTiles: 5, durationTicks: 300 } },
  ],
};
