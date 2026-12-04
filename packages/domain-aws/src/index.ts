import type { DomainRegistration } from '@directorcraft/core';
import { simulatorAdapters } from './adapters';
import { capabilities } from './capabilities';
import { DOMAIN } from './ids';
import { archetypes, entities, relationships } from './model';
import { observationKinds } from './observations';
import { awsRenderer } from './render';
import { renderResources } from './render/resources';
import { filterResources } from './filter';
import { inspector, probe, shortcut } from './resources';
import { uiResources } from './ui';
import { argsResources } from './argsUi';
import { queueLabelResources } from './queueLabels';
import { rdsArchetype } from './rds';
import { bucketArchetype } from './s3';
import { approveShortcut, rejectShortcut, setDesiredCapacityShortcut } from './shortcuts';
import { domainEvents, initialAwsState, reduceAws, selectFleet } from './state';
import { RESOURCE_TYPES } from './ontology';
import { art } from './art';
import { paletteArchetypes, worldCapabilities } from './world/capabilities';
import { withSupport } from './world/support';
import { clockPending } from './world/route';
import { worldAdapters, worldObservationKinds } from './world/sandbox';
import { liveAdapters } from './live';
import type { EntityArchetypeRegistration } from '@directorcraft/core';

/**
 * One archetype per ontology type, so an entity discovered from the account (archetype = cfnType) is always a registered kind.
 * Later entries replace earlier ones with the same id: the generic entry first, then the seeded base archetypes of model.ts, then the palette.
 */
const genericArchetypes: readonly EntityArchetypeRegistration[] = RESOURCE_TYPES.map((t) => ({ id: t.cfnType, name: t.name, keywords: [t.service.toLowerCase(), t.name.toLowerCase()], art: art(t.assetId ?? 'generic') }));
const byId = (list: readonly EntityArchetypeRegistration[]): EntityArchetypeRegistration[] => [...new Map(list.map((x) => [x.id, x])).values()];

/** AWSCraft: the Local simulator account (stage 2). Live AWS is selectable in the mode bar but not available until src/live has a client, and it is "not verified" until a real account answers. */
export function registerAws(): DomainRegistration {
  return {
    domain: DOMAIN,
    label: 'AWSCraft',
    initialState: initialAwsState,
    domainEvents,
    reduce: reduceAws,
    archetypes: byId([...genericArchetypes, ...archetypes, bucketArchetype, rdsArchetype, ...paletteArchetypes]),
    entities,
    relationships,
    capabilities: withSupport([...capabilities, ...worldCapabilities]),
    adapters: [...simulatorAdapters, ...worldAdapters, ...liveAdapters],
    observations: [...observationKinds, ...worldObservationKinds],
    renderers: [awsRenderer],
    resources: [
      // The Service panel in the inspector slot (src/ui) shows readable facts, so the generic id/props grid is hidden.
      inspector({ hideGrid: true }),
      shortcut(setDesiredCapacityShortcut),
      shortcut(approveShortcut),
      shortcut(rejectShortcut),
      probe({ name: 'aws', fn: (view) => selectFleet(view) }),
      ...argsResources,
      ...queueLabelResources,
      ...uiResources,
      ...filterResources,
      ...renderResources,
    ],
  };
}

export { AwsAcceptanceScene } from './render/AcceptanceScene';
export { selectFleet };
/** True when a clock step would do something (fleet step or world lifecycle step). The host's auto-advance and the clock panel read it. */
export const simulatorPending = clockPending;
export { ARCH, FLEET_MAX, GRANT_CAPACITY_WRITE, ID, KIND, ORIGINAL_UNITS, SRC, UNIT_WEIGHT } from './ids';
export { INTERNET_EDGE, SHORE, SUBNET_RECTS, VPC_FOOTPRINT, WORLD, inRect, subnetAt } from './layout';
export type { TileRect } from './layout';
export { bucketNameProblem, previewBucket } from './s3';
export { previewRds, rdsNameProblem } from './rds';
export { IRREVERSIBLE_NOTE, deleteConfirmText } from './capabilities';
export { EDITABLE_PROPS } from './edit';
export { capacityLabel, stepText, stepsOfJob } from './labels';
export { inspectorFields } from './inspector';
export type { InspectorField } from './inspector';
export { DeploymentManifestSchema, deploymentScene } from './deployment';
export type { DeploymentManifest, DeploymentScene } from './deployment';
export { objectiveLabel } from './state';
export type { AwsState, CapacityChange, FleetStatus, TargetHealth } from './state';

// ------------------------------------------------------------------ stage 2: modes, change sets, capabilities (the UI, filter and gate streams read these)
export { GRANT_LIVE, MODE_INFO, SOURCE_LABEL, liveBackendAvailable, liveUnavailableReason, modeStatus, routeOperation, selectMode } from './world/mode';
export type { ModeInfo, ModeStatus, Route } from './world/mode';
export { agentMarked, itemOutcomes, latestProposed, planOf, selectChangeSets, dependentsOf } from './world/plan';
export type { ItemOutcome, ItemState } from './world/plan';
export { COST_AGENT, UPDATE_SCHEMAS, approvalCapability, hasCapacityItem, idleDevInstances, paletteArchetypes, worldCapabilities } from './world/capabilities';
export { setDesiredCapacityShortcut } from './shortcuts';
