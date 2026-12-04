/**
 * Machine reason codes the engine reports (`rejected` events, placement checks, production stalls) and the plain words the UI
 * shows for each. The table is the single source: a code that is not here does not type-check, and a test scans the words.
 * Words are for a player: say what is wrong and, where it helps, what to do.
 */
export const REASONS = {
  // generic command problems
  'wrong-tick': 'That order arrived for a different moment of the game and was ignored.',
  'unknown-or-defeated-player': 'That player is not in the game any more.',
  'match-ended': 'The game is over.',
  'no-controllable-units': 'None of the selected units can take that order.',
  'unknown-custom-command': 'The game does not know that command.',
  'target-missing': 'The target is gone.',
  'queue-full': 'That unit already has 16 orders waiting.',
  'invalid-command': 'That command is malformed and was ignored.',
  // money and supply
  'cannot-afford': 'Not enough resources.',
  'supply-capped': 'Not enough supply. Build more supply buildings.',
  // who and what
  'not-yours': 'That belongs to another player.',
  'unknown-building': 'The game has no building of that kind.',
  'unknown-unit': 'The game has no unit of that kind.',
  'unknown-upgrade': 'The game has no upgrade of that kind.',
  'wrong-faction': 'Your faction cannot use that.',
  'under-construction': 'That building is not finished yet.',
  'not-a-building': 'That is not a building.',
  'not-under-construction': 'That building is already finished.',
  'no-cargo': 'These workers carry nothing.',
  'not-a-worker': 'Only workers can do that.',
  'cannot-build': 'These units cannot build that.',
  'unreachable-site': 'The builder cannot walk to that spot.',
  'cannot-harvest-that': 'Workers cannot gather that resource.',
  'node-empty': 'That resource is used up.',
  'needs-extractor': 'Build an extractor on the vent first.',
  // production
  'cannot-train-here': 'This building cannot train that unit.',
  'cannot-research-here': 'This building cannot research that.',
  'requirements-not-met': 'A required building or upgrade is missing.',
  'production-queue-full': 'The production queue holds 5 items. Cancel one or wait.',
  'queue-empty': 'There is nothing queued here.',
  'bad-queue-index': 'There is no such item in the queue.',
  'already-researched': 'That upgrade is already researched.',
  'already-queued': 'That upgrade is already being researched.',
  'no-larva': 'No larva is ready yet. Wait for the nest to produce one.',
  'unpowered': 'This building has no power. Build it inside a power field.',
  'is-lifted': 'This building is in the air.',
  'bad-rally-target': 'The rally point cannot be that.',
  'nothing-to-repair': 'Nothing to repair.',
  'cannot-repair': 'These units cannot repair.',
  'no-upgrade': 'This building has no upgrade.',
  'already-upgrading': 'This building is already being upgraded.',
  // transports
  'not-a-transport': 'That is not a transport.',
  'cannot-be-carried': 'Only ground units can be carried.',
  'transport-full': 'The transport has no room left.',
  'transport-empty': 'Nothing is inside the transport.',
  'not-in-transport': 'That unit is not inside this transport.',
  'cannot-unload-there': 'Units can only be put down on open ground that they can walk on. Pick dry land the transport can reach.',
  'cannot-reach-transport': 'The units cannot walk to the transport. Move it next to the shore or onto land first.',
  'cannot-reach-spot': 'The transport cannot get near that spot.',
  'inside-transport': 'That unit is inside a transport. Unload it first.',
  // placement
  'out-of-bounds': 'That spot is off the map.',
  'terrain-blocked': 'You cannot build on this terrain.',
  'occupied': 'Something is already built there.',
  'unit-in-the-way': 'A unit is standing in the way.',
  'not-explored': 'You have not explored that spot yet.',
  'not-visible': 'You cannot see that spot. Scout it first.',
  'needs-shore': 'This building must touch the shore.',
  'needs-resource-node': 'This building goes on a resource vent.',
  'resource-node-taken': 'That vent already has an extractor.',
  'too-close-to-base': 'Too close to another town hall.',
  'too-close-to-resources': 'Too close to a resource. Leave room for workers.',
  'too-far-from-base': 'Too far from your buildings.',
  'no-power-field': 'Build inside the power field of a power building.',
  'needs-creep': 'This building needs creep under it.',
  // combat
  'invalid-target': 'That cannot be attacked.',
  'cannot-attack-that': 'These units cannot hit that kind of target.',
  'no-weapon': 'These units have no weapon.',
  // spells
  'unknown-spell': 'These units do not know that spell.',
  'spell-locked': 'Research the upgrade that unlocks this spell first.',
  'not-enough-energy': 'Not enough energy.',
  'spell-cooling-down': 'That spell is still recharging.',
  'needs-target': 'Pick a unit to target.',
  'target-full-health': 'The target is already at full health.',
  'bad-spell-target': 'That is not a valid target for this spell.',
  // hooks
  'not-liftable': 'This building cannot lift off.',
  'not-lifted': 'The building must be in the air first.',
  'queue-not-empty': 'Empty the production queue first.',
  'cannot-land-here': 'The building cannot land there.',
} as const;

export type ReasonCode = keyof typeof REASONS;

/** Every code, sorted, for tests and the UI. */
export const REASON_CODES = Object.keys(REASONS).sort() as ReasonCode[];

/** Plain words for a code. An unknown code (a custom command's own reason) is returned as it is. */
export const reasonText = (code: string): string => (Object.hasOwn(REASONS, code) ? REASONS[code as ReasonCode] : code);

export const isReasonCode = (code: string): code is ReasonCode => Object.hasOwn(REASONS, code);
