import type { ResourceRegistration } from '@directorcraft/core';
import { surfaceQueueLabel } from '@directorcraft/surface';

const n = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const units = (k: number) => `${k} unit${k === 1 ? '' : 's'}`;
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const a = (args: unknown) => (args ?? {}) as Record<string, unknown>;

/** Queue rows read the real size and the real names ("Reinforce the fleet to 4 units"), never a fixed "Reinforce to 3" (F1-30). */
export const queueLabelResources: readonly ResourceRegistration[] = [
  surfaceQueueLabel({ capabilityId: 'reinforce', describe: ({ args }) => `Reinforce the fleet to ${units(n(a(args)['size']) ?? 3)}` }),
  surfaceQueueLabel({ capabilityId: 'scale-in', describe: ({ args }) => (n(a(args)['size']) === null ? 'Scale in the fleet' : `Scale in the fleet to ${units(n(a(args)['size'])!)}`) }),
  surfaceQueueLabel({ capabilityId: 'terminate', describe: ({ args }) => `Terminate ${str(a(args)['unit']) ?? 'a unit'}` }),
  surfaceQueueLabel({ capabilityId: 'create-bucket', describe: ({ args }) => `Create S3 bucket ${str(a(args)['name']) ?? ''}`.trim() }),
  surfaceQueueLabel({ capabilityId: 'create-rds', describe: ({ args }) => `Create database ${str(a(args)['name']) ?? ''}`.trim() }),
  surfaceQueueLabel({
    capabilityId: 'edit-bucket',
    describe: ({ args, entityIds, view }) => {
      const x = a(args);
      const what = [x['versioning'] && `versioning ${x['versioning']}`, x['encryption'] && `encryption ${x['encryption']}`].filter(Boolean).join(', ');
      return `Edit bucket ${view.entity(entityIds[0] ?? '')?.label ?? ''}${what ? `: ${what}` : ''}`.trim();
    },
  }),
  surfaceQueueLabel({
    capabilityId: 'edit-rds',
    describe: ({ args, entityIds, view }) => {
      const x = a(args);
      const what = [x['multiAz'] !== undefined && `Multi-AZ ${x['multiAz'] ? 'on' : 'off'}`, x['backupRetentionDays'] !== undefined && `backups ${x['backupRetentionDays']} days`].filter(Boolean).join(', ');
      return `Edit database ${view.entity(entityIds[0] ?? '')?.label ?? ''}${what ? `: ${what}` : ''}`.trim();
    },
  }),
  surfaceQueueLabel({ capabilityId: 'delete-resource', describe: ({ args, entityIds, view }) => `Delete ${str(a(args)['name']) ?? view.entity(entityIds[0] ?? '')?.label ?? 'a resource'}` }),
];
