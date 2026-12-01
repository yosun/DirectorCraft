import type { DomainRegistration } from '@directorcraft/core';
import { simulatorAdapters } from './adapters';
import { capabilities } from './capabilities';
import { DOMAIN } from './ids';
import { archetypes, entities, relationships } from './model';
import { observationKinds } from './observations';
import { AwsInspectorPanel, FleetReadoutPanel, SimulatorClockPanel } from './panels';
import { awsRenderer } from './render';
import { help, inspector, panel, probe, shortcut } from './resources';
import { argsResources } from './argsUi';
import { queueLabelResources } from './queueLabels';
import { rdsArchetype } from './rds';
import { bucketArchetype } from './s3';
import { reinforceShortcut, scaleInShortcut } from './shortcuts';
import { simulatorPending } from './sim';
import { domainEvents, initialAwsState, reduceAws, selectFleet } from './state';

/** AWSCraft: two-zone VPC seeded in the Local simulator. Live AWS adapter is out of scope. */
export function registerAws(): DomainRegistration {
  return {
    domain: DOMAIN,
    label: 'AWSCraft',
    initialState: initialAwsState,
    domainEvents,
    reduce: reduceAws,
    archetypes: [...archetypes, bucketArchetype, rdsArchetype],
    entities,
    relationships,
    capabilities,
    adapters: simulatorAdapters,
    observations: observationKinds,
    renderers: [awsRenderer],
    resources: [
      help({
        line: 'Select the Barracks (Auto Scaling group) and press Reinforce to 3 (Options sets another size, 1 to 4) or Scale in to remove units; step the Simulator clock to watch units join or leave and turn healthy. Open Build to place an S3 bucket on the shore, or an RDS database in a private subnet.',
        idle: 'Click a unit or building, or drag a box around several units to select. Shift-click adds.',
        selected: 'Pick a command below: select the Barracks to Reinforce or Scale in, a unit to Terminate it, or open Build to place a resource.',
      }),
      panel({ id: 'aws-clock', title: 'Simulator clock', slot: 'clock', component: SimulatorClockPanel }),
      panel({ id: 'aws-fleet', title: 'Fleet', slot: 'side', component: FleetReadoutPanel }),
      panel({ id: 'aws-inspector', title: 'Service', slot: 'inspector', component: AwsInspectorPanel }),
      // The Service panel in the inspector slot shows readable facts, so the generic id/props grid is hidden.
      inspector({ hideGrid: true }),
      shortcut(reinforceShortcut),
      shortcut(scaleInShortcut),
      probe({ name: 'aws', fn: (view) => selectFleet(view) }),
      ...argsResources,
      ...queueLabelResources,
    ],
  };
}

export { selectFleet };
export { simulatorPending };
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
