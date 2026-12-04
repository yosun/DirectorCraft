import type { RulesetInput } from '../schema';
import { arm, hit } from './helpers';

/**
 * `rts-fantasy`: gold, lumber and oil, a food cap, naval play. Two factions with original names.
 * Highmark Crown (disciplined, tall walls) and Thornveil Clans (raiders, hardy stock).
 */
const HM = 'highmark';
const TV = 'thornveil';

const hmBuilds = ['crown-hall', 'granary', 'muster-hall', 'lore-hall', 'skyroost', 'dockyard', 'watchspire', 'tar-rig'];
const tvBuilds = ['moot-hall', 'longhouse', 'war-pit', 'rune-circle', 'drake-perch', 'slipway', 'spearpost', 'pitch-well'];
const harvest = { resources: ['gold', 'lumber', 'oil'], carry: 10, gatherTicks: 40 };

export const rtsFantasy: RulesetInput = {
  schemaVersion: 1,
  id: 'rts-fantasy',
  name: 'Realm of Banners',
  ticksPerSecond: 10,
  supply: { id: 'food', name: 'Food', cap: 100, startingCap: 0 },
  resources: [
    { id: 'gold', name: 'Gold', nodeRole: 'node-mined', nodeAmount: 10000, gatherAmount: 10, startingStock: 500 },
    { id: 'lumber', name: 'Lumber', nodeRole: 'node-timber', nodeAmount: 300, gatherAmount: 10, startingStock: 250 },
    { id: 'oil', name: 'Oil', nodeRole: 'node-vent', nodeAmount: 5000, gatherAmount: 10, startingStock: 0 },
  ],
  damageTypes: ['edge', 'pierce', 'crush', 'arcane'],
  armourTypes: ['light', 'medium', 'heavy', 'structure'],
  damageMatrix: {
    edge: { light: 125, medium: 100, heavy: 75, structure: 40 },
    pierce: { light: 100, medium: 90, heavy: 80, structure: 50 },
    crush: { light: 70, medium: 90, heavy: 110, structure: 180 },
    arcane: { light: 100, medium: 100, heavy: 100, structure: 60 },
  },
  terrain: [
    { id: 'grass', name: 'Grass', passable: { ground: true, air: true, naval: false }, buildable: true },
    { id: 'dirt', name: 'Dirt', passable: { ground: true, air: true, naval: false }, buildable: true },
    { id: 'road', name: 'Road', passable: { ground: true, air: true, naval: false }, buildable: true, moveCostPct: 75, variants: 2 },
    { id: 'highland', name: 'Highland', passable: { ground: true, air: true, naval: false }, buildable: true, elevation: 1 },
    { id: 'woodland', name: 'Woodland', passable: { ground: false, air: true, naval: false }, buildable: false, blocksSight: true },
    { id: 'crag', name: 'Crag', passable: { ground: false, air: true, naval: false }, buildable: false, elevation: 2 },
    { id: 'shallows', name: 'Shallows', passable: { ground: true, air: true, naval: true }, buildable: false, moveCostPct: 200, variants: 2 },
    { id: 'deep-water', name: 'Deep water', passable: { ground: false, air: true, naval: true }, buildable: false },
  ],
  factions: [
    {
      id: HM,
      name: 'Highmark Crown',
      blurb: 'A disciplined realm of walls and banners. Strong defences, steady armies.',
      roles: {
        worker: { def: 'serf' }, melee: { def: 'shieldsman' }, ranged: { def: 'bowman' }, caster: { def: 'lumen-adept' },
        siege: { def: 'stonehurler' }, air: { def: 'cloudlancer' }, naval: { def: 'warbarque' }, transport: { def: 'cargo-hulk' },
        'town-hall': { def: 'crown-hall' }, supply: { def: 'granary' }, production: { def: 'muster-hall' }, tech: { def: 'lore-hall' },
        'air-field': { def: 'skyroost' }, shipyard: { def: 'dockyard' }, 'defence-tower': { def: 'watchspire' }, extractor: { def: 'tar-rig' },
      },
    },
    {
      id: TV,
      name: 'Thornveil Clans',
      blurb: 'Raiding clans of the briar country. Cheap fighters, fast build-up.',
      roles: {
        worker: { def: 'delver' }, melee: { def: 'cleaver' }, ranged: { def: 'slinger' }, caster: { def: 'hexweaver' },
        siege: { def: 'cragflinger' }, air: { def: 'gale-drake' }, naval: { def: 'wavecleaver' }, transport: { def: 'tideferry' },
        'town-hall': { def: 'moot-hall' }, supply: { def: 'longhouse' }, production: { def: 'war-pit' }, tech: { def: 'rune-circle' },
        'air-field': { def: 'drake-perch' }, shipyard: { def: 'slipway' }, 'defence-tower': { def: 'spearpost' }, extractor: { def: 'pitch-well' },
      },
    },
  ],
  units: [
    // ---- Highmark Crown
    { id: 'serf', name: 'Serf', faction: HM, role: 'worker', layer: 'ground', producedAt: 'crown-hall', cost: { gold: 50 }, buildTicks: 150, hp: 40, armour: arm('light', 0), sightTiles: 4, speed: 2200, supply: 1, attack: hit('edge', 3, 12, 1, ['ground']), harvest, builds: hmBuilds },
    { id: 'shieldsman', name: 'Shieldsman', faction: HM, role: 'melee', layer: 'ground', producedAt: 'muster-hall', cost: { gold: 60 }, buildTicks: 180, hp: 60, armour: arm('heavy', 1), sightTiles: 4, speed: 2000, supply: 1, attack: hit('edge', 6, 12, 1, ['ground']) },
    { id: 'bowman', name: 'Bowman', faction: HM, role: 'ranged', layer: 'ground', producedAt: 'muster-hall', cost: { gold: 60, lumber: 30 }, buildTicks: 200, hp: 40, armour: arm('light', 0), sightTiles: 5, speed: 2200, supply: 1, attack: hit('pierce', 6, 14, 5, ['ground', 'air'], { projectileSpeed: 14000 }) },
    { id: 'lumen-adept', name: 'Lumen Adept', faction: HM, role: 'caster', layer: 'ground', producedAt: 'lore-hall', requires: ['lore-hall'], cost: { gold: 100 }, buildTicks: 300, hp: 40, armour: arm('light', 0), sightTiles: 6, speed: 2200, supply: 2, attack: hit('arcane', 4, 14, 4, ['ground'], { projectileSpeed: 12000 }), energy: { max: 100, start: 50, regenPerSecond: 1 }, spells: ['mending-light', 'sunflare'] },
    { id: 'stonehurler', name: 'Stonehurler', faction: HM, role: 'siege', layer: 'ground', producedAt: 'muster-hall', requires: ['lore-hall'], cost: { gold: 140, lumber: 100 }, buildTicks: 400, hp: 70, armour: arm('medium', 0), sightTiles: 5, speed: 1500, supply: 3, attack: hit('crush', 30, 40, 8, ['ground'], { minRangeTiles: 2, splashRadiusTiles: 1, projectileSpeed: 8000 }) },
    { id: 'cloudlancer', name: 'Cloudlancer', faction: HM, role: 'air', layer: 'air', producedAt: 'skyroost', cost: { gold: 150, lumber: 50 }, buildTicks: 350, hp: 55, armour: arm('light', 0), sightTiles: 6, speed: 3200, supply: 2, attack: hit('pierce', 9, 14, 1, ['ground', 'air']) },
    { id: 'warbarque', name: 'Warbarque', faction: HM, role: 'naval', layer: 'naval', producedAt: 'dockyard', cost: { gold: 120, lumber: 100, oil: 50 }, buildTicks: 450, hp: 120, armour: arm('heavy', 1), sightTiles: 6, speed: 2800, supply: 3, attack: hit('crush', 18, 24, 6, ['naval', 'ground'], { projectileSpeed: 10000 }) },
    { id: 'cargo-hulk', name: 'Cargo Hulk', faction: HM, role: 'transport', layer: 'naval', producedAt: 'dockyard', cost: { gold: 100, lumber: 100, oil: 50 }, buildTicks: 350, hp: 90, armour: arm('medium', 0), sightTiles: 5, speed: 2600, supply: 2, carryCapacity: 6 },
    // ---- Thornveil Clans
    { id: 'delver', name: 'Delver', faction: TV, role: 'worker', layer: 'ground', producedAt: 'moot-hall', cost: { gold: 45 }, buildTicks: 140, hp: 40, armour: arm('light', 0), sightTiles: 4, speed: 2300, supply: 1, attack: hit('edge', 3, 12, 1, ['ground']), harvest, builds: tvBuilds },
    { id: 'cleaver', name: 'Cleaver', faction: TV, role: 'melee', layer: 'ground', producedAt: 'war-pit', cost: { gold: 55 }, buildTicks: 170, hp: 65, armour: arm('medium', 1), sightTiles: 4, speed: 2100, supply: 1, attack: hit('edge', 8, 13, 1, ['ground']) },
    { id: 'slinger', name: 'Slinger', faction: TV, role: 'ranged', layer: 'ground', producedAt: 'war-pit', cost: { gold: 50, lumber: 30 }, buildTicks: 190, hp: 35, armour: arm('light', 0), sightTiles: 5, speed: 2300, supply: 1, attack: hit('pierce', 6, 13, 4, ['ground', 'air'], { projectileSpeed: 13000 }) },
    { id: 'hexweaver', name: 'Hexweaver', faction: TV, role: 'caster', layer: 'ground', producedAt: 'rune-circle', requires: ['rune-circle'], cost: { gold: 110 }, buildTicks: 300, hp: 45, armour: arm('light', 0), sightTiles: 6, speed: 2200, supply: 2, attack: hit('arcane', 4, 14, 4, ['ground'], { projectileSpeed: 12000 }), energy: { max: 100, start: 50, regenPerSecond: 1 }, spells: ['withering-hex', 'warding-chant'] },
    { id: 'cragflinger', name: 'Cragflinger', faction: TV, role: 'siege', layer: 'ground', producedAt: 'war-pit', requires: ['rune-circle'], cost: { gold: 130, lumber: 110 }, buildTicks: 400, hp: 75, armour: arm('medium', 0), sightTiles: 5, speed: 1500, supply: 3, attack: hit('crush', 28, 38, 8, ['ground'], { minRangeTiles: 2, splashRadiusTiles: 1, projectileSpeed: 8000 }) },
    { id: 'gale-drake', name: 'Gale Drake', faction: TV, role: 'air', layer: 'air', producedAt: 'drake-perch', cost: { gold: 160, lumber: 40 }, buildTicks: 360, hp: 60, armour: arm('medium', 0), sightTiles: 6, speed: 3000, supply: 2, attack: hit('arcane', 8, 14, 3, ['ground', 'air'], { projectileSpeed: 14000 }) },
    { id: 'wavecleaver', name: 'Wavecleaver', faction: TV, role: 'naval', layer: 'naval', producedAt: 'slipway', cost: { gold: 110, lumber: 110, oil: 50 }, buildTicks: 430, hp: 110, armour: arm('medium', 1), sightTiles: 6, speed: 3000, supply: 3, attack: hit('pierce', 16, 22, 7, ['naval', 'ground'], { projectileSpeed: 11000 }) },
    { id: 'tideferry', name: 'Tideferry', faction: TV, role: 'transport', layer: 'naval', producedAt: 'slipway', cost: { gold: 90, lumber: 110, oil: 50 }, buildTicks: 340, hp: 85, armour: arm('medium', 0), sightTiles: 5, speed: 2700, supply: 2, carryCapacity: 6 },
  ],
  buildings: [
    // ---- Highmark Crown
    { id: 'crown-hall', name: 'Crown Hall', faction: HM, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 4 }, cost: { gold: 400, lumber: 200 }, buildTicks: 1200, hp: 1200, armour: arm('structure', 3), sightTiles: 7, supplyProvided: 4, dropOff: ['gold', 'lumber', 'oil'], produces: ['serf'], upgradesTo: 'crown-keep' },
    { id: 'granary', name: 'Granary', faction: HM, role: 'supply', placeOn: 'open-ground', footprint: { w: 2, h: 2 }, cost: { gold: 80, lumber: 100 }, buildTicks: 450, hp: 400, armour: arm('structure', 1), sightTiles: 3, supplyProvided: 4 },
    { id: 'muster-hall', name: 'Muster Hall', faction: HM, role: 'production', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['crown-hall'], cost: { gold: 160, lumber: 150 }, buildTicks: 700, hp: 800, armour: arm('structure', 2), sightTiles: 4, produces: ['shieldsman', 'bowman', 'stonehurler'] },
    { id: 'lore-hall', name: 'Lore Hall', faction: HM, role: 'tech', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['muster-hall'], cost: { gold: 200, lumber: 150 }, buildTicks: 800, hp: 700, armour: arm('structure', 2), sightTiles: 4, produces: ['lumen-adept'], researches: ['tempered-steel', 'reinforced-plate', 'keen-sight', 'masonry', 'royal-banner'] },
    { id: 'skyroost', name: 'Skyroost', faction: HM, role: 'air-field', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['lore-hall'], cost: { gold: 250, lumber: 200 }, buildTicks: 900, hp: 700, armour: arm('structure', 2), sightTiles: 4, produces: ['cloudlancer'] },
    { id: 'dockyard', name: 'Dockyard', faction: HM, role: 'shipyard', placeOn: 'shore', footprint: { w: 3, h: 3 }, requires: ['crown-hall'], cost: { gold: 200, lumber: 200 }, buildTicks: 800, hp: 800, armour: arm('structure', 2), sightTiles: 4, produces: ['warbarque', 'cargo-hulk'] },
    { id: 'watchspire', name: 'Watchspire', faction: HM, role: 'defence-tower', placeOn: 'open-ground', footprint: { w: 2, h: 2 }, requires: ['muster-hall'], cost: { gold: 120, lumber: 80 }, buildTicks: 500, hp: 600, armour: arm('structure', 3), sightTiles: 8, attack: hit('pierce', 12, 16, 7, ['ground', 'air'], { projectileSpeed: 14000 }) },
    { id: 'tar-rig', name: 'Tar Rig', faction: HM, role: 'extractor', placeOn: 'resource-node', footprint: { w: 3, h: 3 }, requires: ['dockyard'], cost: { gold: 100, lumber: 200 }, buildTicks: 600, hp: 500, armour: arm('structure', 1), sightTiles: 3, dropOff: ['oil'] },
    // Town hall tiers (BuildingDef.upgradesTo): an upgrade costs the target's cost, takes its buildTicks and keeps the building in place.
    { id: 'crown-keep', name: 'Crown Keep', faction: HM, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 4 }, requires: ['muster-hall'], cost: { gold: 300, lumber: 200 }, buildTicks: 700, hp: 1500, armour: arm('structure', 3), sightTiles: 8, supplyProvided: 4, dropOff: ['gold', 'lumber', 'oil'], produces: ['serf'], upgradesTo: 'crown-citadel' },
    { id: 'crown-citadel', name: 'Crown Citadel', faction: HM, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 4 }, requires: ['lore-hall'], cost: { gold: 500, lumber: 300 }, buildTicks: 900, hp: 2000, armour: arm('structure', 4), sightTiles: 9, supplyProvided: 4, dropOff: ['gold', 'lumber', 'oil'], produces: ['serf'] },
    // ---- Thornveil Clans
    { id: 'moot-hall', name: 'Moot Hall', faction: TV, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 4 }, cost: { gold: 380, lumber: 220 }, buildTicks: 1150, hp: 1100, armour: arm('structure', 2), sightTiles: 7, supplyProvided: 4, dropOff: ['gold', 'lumber', 'oil'], produces: ['delver'], upgradesTo: 'great-moot' },
    { id: 'longhouse', name: 'Longhouse', faction: TV, role: 'supply', placeOn: 'open-ground', footprint: { w: 2, h: 2 }, cost: { gold: 70, lumber: 100 }, buildTicks: 420, hp: 350, armour: arm('structure', 1), sightTiles: 3, supplyProvided: 4 },
    { id: 'war-pit', name: 'War Pit', faction: TV, role: 'production', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['moot-hall'], cost: { gold: 150, lumber: 160 }, buildTicks: 650, hp: 750, armour: arm('structure', 2), sightTiles: 4, produces: ['cleaver', 'slinger', 'cragflinger'] },
    { id: 'rune-circle', name: 'Rune Circle', faction: TV, role: 'tech', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['war-pit'], cost: { gold: 190, lumber: 160 }, buildTicks: 800, hp: 650, armour: arm('structure', 2), sightTiles: 4, produces: ['hexweaver'], researches: ['honed-edges', 'hardened-hide', 'far-eyes', 'thornwall-lore', 'war-horns'] },
    { id: 'drake-perch', name: 'Drake Perch', faction: TV, role: 'air-field', placeOn: 'open-ground', footprint: { w: 3, h: 3 }, requires: ['rune-circle'], cost: { gold: 260, lumber: 190 }, buildTicks: 900, hp: 650, armour: arm('structure', 2), sightTiles: 4, produces: ['gale-drake'] },
    { id: 'slipway', name: 'Slipway', faction: TV, role: 'shipyard', placeOn: 'shore', footprint: { w: 3, h: 3 }, requires: ['moot-hall'], cost: { gold: 190, lumber: 210 }, buildTicks: 780, hp: 750, armour: arm('structure', 2), sightTiles: 4, produces: ['wavecleaver', 'tideferry'] },
    { id: 'spearpost', name: 'Spearpost', faction: TV, role: 'defence-tower', placeOn: 'open-ground', footprint: { w: 2, h: 2 }, requires: ['war-pit'], cost: { gold: 110, lumber: 90 }, buildTicks: 480, hp: 550, armour: arm('structure', 2), sightTiles: 8, attack: hit('pierce', 13, 17, 6, ['ground', 'air'], { projectileSpeed: 14000 }) },
    { id: 'pitch-well', name: 'Pitch Well', faction: TV, role: 'extractor', placeOn: 'resource-node', footprint: { w: 3, h: 3 }, requires: ['slipway'], cost: { gold: 90, lumber: 210 }, buildTicks: 580, hp: 480, armour: arm('structure', 1), sightTiles: 3, dropOff: ['oil'] },
    { id: 'great-moot', name: 'Great Moot', faction: TV, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 4 }, requires: ['war-pit'], cost: { gold: 280, lumber: 220 }, buildTicks: 650, hp: 1400, armour: arm('structure', 2), sightTiles: 8, supplyProvided: 4, dropOff: ['gold', 'lumber', 'oil'], produces: ['delver'], upgradesTo: 'elder-moot' },
    { id: 'elder-moot', name: 'Elder Moot', faction: TV, role: 'town-hall', placeOn: 'open-ground', footprint: { w: 4, h: 4 }, requires: ['rune-circle'], cost: { gold: 460, lumber: 320 }, buildTicks: 850, hp: 1900, armour: arm('structure', 3), sightTiles: 9, supplyProvided: 4, dropOff: ['gold', 'lumber', 'oil'], produces: ['delver'] },
  ],
  upgrades: [
    { id: 'tempered-steel', name: 'Tempered Steel', faction: HM, researchedAt: 'lore-hall', cost: { gold: 150, lumber: 100 }, researchTicks: 600, effects: [{ kind: 'stat', stat: 'damage', add: 2, roles: ['melee', 'ranged'] }] },
    { id: 'reinforced-plate', name: 'Reinforced Plate', faction: HM, researchedAt: 'lore-hall', requires: ['tempered-steel'], cost: { gold: 250, lumber: 150 }, researchTicks: 800, effects: [{ kind: 'stat', stat: 'armour', add: 1, roles: ['melee', 'ranged', 'siege'] }] },
    { id: 'keen-sight', name: 'Keen Sight', faction: HM, researchedAt: 'lore-hall', cost: { gold: 100 }, researchTicks: 500, effects: [{ kind: 'stat', stat: 'sight', add: 1, roles: ['ranged', 'air'] }] },
    { id: 'masonry', name: 'Masonry', faction: HM, researchedAt: 'lore-hall', requires: ['crown-keep'], cost: { gold: 150, lumber: 100 }, researchTicks: 500, effects: [{ kind: 'stat', stat: 'hp', add: 150, roles: ['town-hall', 'defence-tower'] }] },
    { id: 'royal-banner', name: 'Royal Banner', faction: HM, researchedAt: 'lore-hall', requires: ['crown-citadel'], cost: { gold: 250, lumber: 150 }, researchTicks: 700, effects: [{ kind: 'stat', stat: 'damage', add: 1, roles: ['melee', 'ranged', 'siege'] }] },
    { id: 'honed-edges', name: 'Honed Edges', faction: TV, researchedAt: 'rune-circle', cost: { gold: 140, lumber: 110 }, researchTicks: 600, effects: [{ kind: 'stat', stat: 'damage', add: 2, roles: ['melee', 'ranged'] }] },
    { id: 'hardened-hide', name: 'Hardened Hide', faction: TV, researchedAt: 'rune-circle', requires: ['honed-edges'], cost: { gold: 240, lumber: 160 }, researchTicks: 800, effects: [{ kind: 'stat', stat: 'hp', add: 10, roles: ['melee', 'ranged', 'siege'] }] },
    { id: 'far-eyes', name: 'Far Eyes', faction: TV, researchedAt: 'rune-circle', cost: { gold: 100 }, researchTicks: 500, effects: [{ kind: 'stat', stat: 'sight', add: 1, roles: ['ranged', 'air'] }] },
    { id: 'thornwall-lore', name: 'Thornwall Lore', faction: TV, researchedAt: 'rune-circle', requires: ['great-moot'], cost: { gold: 140, lumber: 110 }, researchTicks: 500, effects: [{ kind: 'stat', stat: 'hp', add: 150, roles: ['town-hall', 'defence-tower'] }] },
    { id: 'war-horns', name: 'War Horns', faction: TV, researchedAt: 'rune-circle', requires: ['elder-moot'], cost: { gold: 240, lumber: 140 }, researchTicks: 700, effects: [{ kind: 'stat', stat: 'damage', add: 1, roles: ['melee', 'ranged', 'siege'] }] },
  ],
  spells: [
    { id: 'mending-light', name: 'Mending Light', faction: HM, energyCost: 20, cooldownTicks: 30, castTicks: 5, rangeTiles: 6, target: 'unit', autoCast: true, effect: { kind: 'heal', amount: 20 } },
    { id: 'sunflare', name: 'Sunflare', faction: HM, energyCost: 50, cooldownTicks: 150, castTicks: 8, rangeTiles: 6, target: 'point', effect: { kind: 'damage', amount: 40, damageType: 'arcane', radiusTiles: 1 } },
    { id: 'withering-hex', name: 'Withering Hex', faction: TV, energyCost: 30, cooldownTicks: 100, castTicks: 5, rangeTiles: 6, target: 'unit', effect: { kind: 'damage', amount: 30, damageType: 'arcane' } },
    { id: 'warding-chant', name: 'Warding Chant', faction: TV, energyCost: 40, cooldownTicks: 200, castTicks: 8, rangeTiles: 0, target: 'self', effect: { kind: 'buff', stat: 'armour', add: 2, durationTicks: 300, radiusTiles: 3 } },
  ],
};
