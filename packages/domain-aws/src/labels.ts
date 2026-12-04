import type { Observation, StateView } from '@directorcraft/core';
import { KIND, OP } from './ids';

/**
 * The label a result or queue row shows for a command, with the real size in it (F1-30): "Set desired capacity to 4", never a fixed "3".
 * `reinforce`, `scale-in` and `terminate` are the legacy ids of journals written before R-v; they keep their old text.
 * Pure. Core's capability label is static, so surfaces that can use this per-command text should (see .crew/surface-requests.md).
 */
export function capacityLabel(capability: string, args?: unknown): string {
  const size = (args as { size?: unknown } | null | undefined)?.size;
  const n = typeof size === 'number' ? size : null;
  switch (capability) {
    case 'reinforce':
      return `Reinforce to ${n ?? 3}`;
    case 'scale-in':
      return n === null ? 'Scale in' : `Scale in to ${n}`;
    case 'terminate':
      return 'Terminate unit';
    case 'set-desired-capacity':
      return `Set desired capacity to ${n ?? 3}`;
    case 'terminate-instance':
      return 'Terminate instance in Auto Scaling group';
    default:
      return capability;
  }
}

/** One plain sentence per simulator step, for the step list under a capacity job in the Queue. */
export function stepText(o: Pick<Observation, 'kind' | 'payload'>): string {
  const p = (o.payload ?? {}) as { desired?: number; members?: string[]; targets?: Record<string, string> };
  switch (o.kind) {
    case KIND.desired:
      return `Fleet size set to ${p.desired}`;
    case KIND.membership:
      return 'Fleet membership changed';
    case KIND.health: {
      const states = Object.values(p.targets ?? {});
      return states.includes('healthy') ? 'An instance passed its health check' : states.includes('initial') ? 'An instance is warming up' : 'An instance health reading changed';
    }
    default:
      return 'Simulator step';
  }
}

/**
 * Steps that belong to a capacity job, oldest first. The Queue can fold these under the job's row instead of listing
 * every "Step simulator clock" as its own line (F1-17).
 */
export function stepsOfJob(view: StateView, capacityJobId: string): { jobId: string; text: string }[] {
  return Object.values(view.state.jobs)
    .filter((j) => j.operation === OP.advance && (j.input as { capacityJobId?: unknown } | null)?.capacityJobId === capacityJobId)
    .sort((a, b) => a.jobId.localeCompare(b.jobId, undefined, { numeric: true }))
    .map((j) => ({ jobId: j.jobId, text: stepText((j.input as { observation: Observation }).observation) }));
}
