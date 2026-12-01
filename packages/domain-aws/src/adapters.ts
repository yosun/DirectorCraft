import type { AdapterRegistration, Observation } from '@directorcraft/core';
import { OP, RESOURCE_OPS, SRC } from './ids';

/** An observation source: its id may appear on observations; it never receives jobs. */
const observer = (id: string, label: string): AdapterRegistration => ({
  id,
  label,
  submit: () => ({ state: 'unresolved', reason: `${id} is an observation source and accepts no jobs` }),
});

/**
 * The Local simulator (label "Local simulator"). No network, no AWS credentials, no timers.
 *  - setCapacity: the capacity WRITE. Marks the job running; observations arrive later through advance steps.
 *  - advance: a simulator clock tick. The observation was computed by the capability from observed state and rides in the job input.
 *  - provisionBucket / provisionRds / configureResource / deleteResource: report the change through the provisioning source;
 *    the entity appears, changes or goes away only when that observation is projected (R-s).
 * Live AWS adapter is out of scope (roadmap R4): AWS status is "Local simulator" only.
 */
export const simulatorAdapters: readonly AdapterRegistration[] = [
  {
    id: SRC.sim,
    label: 'Local simulator',
    submit: (job) => {
      const input = job.input as { observation?: Observation } | null;
      switch (job.operation) {
        case OP.setCapacity:
          return { state: 'running' };
        case OP.advance:
          return input?.observation ? { state: 'confirmed', observations: [input.observation] } : { state: 'failed', reason: 'nothing to advance' };
        default:
          if (RESOURCE_OPS.has(job.operation)) return input?.observation ? { state: 'running', observations: [input.observation] } : { state: 'failed', reason: 'missing provisioning observation' };
          return { state: 'failed', reason: `unsupported simulator operation "${job.operation}"` };
      }
    },
  },
  observer(SRC.fleet, 'Local simulator (fleet desired size)'),
  observer(SRC.membership, 'Local simulator (in-service membership)'),
  observer(SRC.health, 'Local simulator (target health)'),
  observer(SRC.provision, 'Local simulator (provisioning)'),
];
