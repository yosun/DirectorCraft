import type { ResourceRegistration } from '@directorcraft/core';
import { surfaceQueueLabel } from '@directorcraft/surface';
import { INSTANCE_TYPE } from './world/plan';
import { MODE_INFO } from './world/mode';
import type { Mode } from './world/contract';

const n = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const a = (args: unknown) => (args ?? {}) as Record<string, unknown>;
const nameOf = (view: { entity: (id: string) => { label?: string | undefined } | undefined }, id: string | undefined, fallback: string) => (id ? (view.entity(id)?.label ?? id) : fallback);
const TYPE_NAME: Readonly<Record<string, string>> = { [INSTANCE_TYPE]: 'EC2 instance', 'AWS::Lambda::Function': 'Lambda function' };

/** Queue rows read the real size and the real names ("Set desired capacity of storefront-asg to 4"), never a fixed "to 3" (F1-30). */
export const queueLabelResources: readonly ResourceRegistration[] = [
  surfaceQueueLabel({
    capabilityId: 'set-desired-capacity',
    describe: ({ args, entityIds, view }) => `Set desired capacity of ${nameOf(view, entityIds[0], 'the Auto Scaling group')} to ${n(a(args)['desiredCapacity']) ?? 3}`,
  }),
  surfaceQueueLabel({ capabilityId: 'terminate-instance', describe: ({ args }) => `Terminate instance ${str(a(args)['name']) ?? 'in an Auto Scaling group'}`.trim() }),
  // Legacy ids of journals written before R-v: the same effects, said in AWS's words.
  surfaceQueueLabel({ capabilityId: 'reinforce', describe: ({ args }) => `Set desired capacity to ${n(a(args)['size']) ?? 3}` }),
  surfaceQueueLabel({ capabilityId: 'scale-in', describe: ({ args }) => (n(a(args)['size']) === null ? 'Set desired capacity one lower' : `Set desired capacity to ${n(a(args)['size'])}`) }),
  surfaceQueueLabel({ capabilityId: 'terminate', describe: ({ args }) => `Terminate instance ${str(a(args)['unit']) ?? 'in an Auto Scaling group'}` }),
  surfaceQueueLabel({ capabilityId: 'create-bucket', describe: ({ args }) => `Create S3 bucket ${str(a(args)['name']) ?? ''}`.trim() }),
  surfaceQueueLabel({ capabilityId: 'create-rds', describe: ({ args }) => `Create database ${str(a(args)['name']) ?? ''}`.trim() }),
  surfaceQueueLabel({ capabilityId: 'create-resource', describe: ({ args }) => `Create ${TYPE_NAME[str(a(args)['cfnType']) ?? ''] ?? 'resource'} ${str(a(args)['name']) ?? ''}`.trim() }),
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
  surfaceQueueLabel({
    capabilityId: 'update-resource',
    describe: ({ args, entityIds, view }) => `Change ${nameOf(view, entityIds[0], 'a resource')}: ${Object.keys((a(args)['changes'] ?? {}) as object).join(', ')}`,
  }),
  surfaceQueueLabel({ capabilityId: 'add-tag', describe: ({ args, entityIds }) => `Tag ${entityIds.length} resource${entityIds.length === 1 ? '' : 's'} ${str(a(args)['key']) ?? ''}=${str(a(args)['value']) ?? ''}` }),
  surfaceQueueLabel({ capabilityId: 'delete-resource', describe: ({ args, entityIds, view }) => `Propose deleting ${str(a(args)['name']) ?? view.entity(entityIds[0] ?? '')?.label ?? 'a resource'}${entityIds.length > 1 ? ` and ${entityIds.length - 1} more` : ''}` }),
  surfaceQueueLabel({ capabilityId: 'start-instance', describe: ({ entityIds, view }) => `Start instance ${nameOf(view, entityIds[0], '')}${entityIds.length > 1 ? ` and ${entityIds.length - 1} more` : ''}`.trim() }),
  surfaceQueueLabel({ capabilityId: 'stop-instance', describe: ({ entityIds, view }) => `Stop instance ${nameOf(view, entityIds[0], '')}${entityIds.length > 1 ? ` and ${entityIds.length - 1} more` : ''}`.trim() }),
  surfaceQueueLabel({ capabilityId: 'invoke-lambda', describe: ({ entityIds, view }) => `Test invoke ${nameOf(view, entityIds[0], 'a function')}` }),
  surfaceQueueLabel({ capabilityId: 'connect-s3-trigger', describe: ({ args, view }) => `Send events of ${nameOf(view, str(a(args)['bucket']) ?? undefined, 'a bucket')} to ${nameOf(view, str(a(args)['function']) ?? undefined, 'a function')}` }),
  surfaceQueueLabel({ capabilityId: 'register-target', describe: ({ args, view }) => `Register ${nameOf(view, str(a(args)['instance']) ?? undefined, 'an instance')} with ${nameOf(view, str(a(args)['targetGroup']) ?? undefined, 'a target group')}` }),
  surfaceQueueLabel({ capabilityId: 'discover-account', describe: ({ args }) => `Discover account${Array.isArray(a(args)['regions']) ? ` (${(a(args)['regions'] as string[]).join(', ')})` : ''}` }),
  surfaceQueueLabel({ capabilityId: 'set-mode', describe: ({ args }) => `Switch to ${MODE_INFO[(str(a(args)['mode']) ?? 'sandbox') as Mode]?.label ?? 'a mode'} mode` }),
  surfaceQueueLabel({ capabilityId: 'set-mode-live', describe: () => 'Switch to Live mode' }),
  surfaceQueueLabel({ capabilityId: 'propose-change', describe: ({ args }) => `Propose ${((a(args)['operations'] as unknown[] | undefined) ?? []).length} change${((a(args)['operations'] as unknown[] | undefined) ?? []).length === 1 ? '' : 's'}` }),
  surfaceQueueLabel({ capabilityId: 'approve-change-set', describe: () => 'Approve change set' }),
  surfaceQueueLabel({ capabilityId: 'approve-capacity-change-set', describe: () => 'Approve capacity change' }),
  surfaceQueueLabel({ capabilityId: 'reject-change-set', describe: () => 'Reject change set' }),
  surfaceQueueLabel({ capabilityId: 'discard-change-set', describe: () => 'Discard change set' }),
  surfaceQueueLabel({ capabilityId: 'agent-propose-savings', describe: () => 'Cost agent: propose stopping idle dev instances' }),
];
