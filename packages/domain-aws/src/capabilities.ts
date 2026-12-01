import { z } from 'zod';
import { defineCapability, type Entity, type StateView } from '@directorcraft/core';
import { ARCH, FLEET_MAX, GRANT_CAPACITY_WRITE, ID, KIND, OP, SRC, UNIT_WEIGHT } from './ids';
import { EditBucketArgsSchema, EditRdsArgsSchema, changedProps, type EditBucketArgs, type EditRdsArgs } from './edit';
import { CreateRdsArgsSchema, duplicateRds, previewRds, privateSubnetAt, type CreateRdsArgs } from './rds';
import { nextObservation, simulatorPending } from './sim';
import { CreateBucketArgsSchema, duplicateBucket, previewBucket, type CreateBucketArgs } from './s3';
import { capacityLabel } from './labels';
import { openCapacityJob, selectFleet } from './state';

/** Capabilities that cannot be undone, with the sentence shown before they run (X5). Registered as `irreversible` on each capability below. */
export const IRREVERSIBLE_NOTE: Readonly<Record<string, string>> = {
  reinforce: 'Cannot be undone. Reinforce starts a fleet size change that runs to completion.',
  'scale-in': 'Cannot be undone. Scale in removes units: they are terminated and their instances are gone.',
  terminate: 'Cannot be undone. Terminate removes this unit: its instance is gone and the fleet shrinks by one.',
  'create-bucket': 'Cannot be undone. Creating a bucket provisions it; you can delete it afterwards.',
  'create-rds': 'Cannot be undone. Creating a database provisions it; you can delete it afterwards.',
  'edit-bucket': 'Cannot be undone. The change is applied to the bucket.',
  'edit-rds': 'Cannot be undone. The change is applied to the database.',
  'delete-resource': 'Cannot be undone. The resource is removed for good and its name becomes free.',
};

const nextProvisionSeq = (view: StateView): number => (view.state.ledger.lastSeq[SRC.provision] ?? -1) + 1;

// ------------------------------------------------------------------ capacity: Reinforce, Scale in, Terminate (R-a, R-p)
const openChange = (f: ReturnType<typeof selectFleet>): string | null =>
  f.jobId ? `a fleet size change to ${f.requested} is already ${f.jobState}: wait until it finishes` : null;

/** Reinforce to N: requested size lives in the command/job; observed desired is only ever projected from observations (R-a). */
export const ReinforceArgsSchema = z.object({
  size: z
    .number({ error: 'Enter a fleet size from 1 to 4' })
    .int('requested size must be a whole number')
    .min(1, 'requested size must be at least 1')
    .max(FLEET_MAX, `fleet maximum is ${FLEET_MAX} units (unit weight ${UNIT_WEIGHT})`)
    .default(3)
    .describe('Fleet size'),
});
export type ReinforceArgs = z.infer<typeof ReinforceArgsSchema>;

const reinforce = defineCapability<ReinforceArgs>({
  id: 'reinforce',
  label: 'Reinforce to 3',
  icon: 'aws:asg:world',
  selection: { archetypes: [ARCH.asg], min: 1, max: 1 },
  argsSchema: ReinforceArgsSchema,
  requires: [GRANT_CAPACITY_WRITE],
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'reinforce-adds-units',
      check: ({ args, view }) => {
        const { size } = args as ReinforceArgs;
        const f = selectFleet(view);
        const open = openChange(f);
        if (open) return open;
        if (size < f.observedDesired) return `Reinforce adds units: requested ${size} is below the current fleet size ${f.observedDesired}. Use Scale in to remove units`;
        if (size === f.observedDesired && f.converged) return `the fleet is already at ${size}: desired, in service and healthy all read ${size}`;
        return true;
      },
    },
  ],
  // One capacity write job. It does not write observed desired; that is projected from the fleet.desired observation.
  // The job input stays {asg, size} so journals written before Scale in replay byte for byte.
  execute: (ctx) => ({ jobs: [{ adapter: SRC.sim, operation: OP.setCapacity, input: { asg: ID.asg, size: ctx.args.size } }] }),
});

export const ScaleInArgsSchema = z.object({
  size: z
    .number({ error: 'Enter the fleet size to scale in to' })
    .int('the fleet size must be a whole number')
    .min(1, 'the fleet cannot go below 1 unit')
    .max(FLEET_MAX, `fleet maximum is ${FLEET_MAX} units`)
    .optional()
    .describe('Scale in to'),
});
export type ScaleInArgs = z.infer<typeof ScaleInArgsSchema>;

const scaleIn = defineCapability<ScaleInArgs>({
  id: 'scale-in',
  label: 'Scale in (removes units)',
  icon: 'aws:asg:world',
  selection: { archetypes: [ARCH.asg], min: 1, max: 1 },
  argsSchema: ScaleInArgsSchema,
  requires: [GRANT_CAPACITY_WRITE],
  source: 'Local simulator',
  // Without a size the card scales in by one unit. The resolved size is captured in the payload at issue time (INV-003).
  resolveArgs: ({ args, view }) => ((args as ScaleInArgs).size === undefined ? { size: selectFleet(view).observedDesired - 1 } : args),
  prerequisites: [
    {
      id: 'scale-in-removes-units',
      check: ({ args, view }) => {
        const f = selectFleet(view);
        const open = openChange(f);
        if (open) return open;
        // The card checks with no size yet: that means "one unit fewer".
        const size = (args as ScaleInArgs).size ?? f.observedDesired - 1;
        if (size < 1) return 'the fleet cannot go below 1 unit: there is only one left';
        if (size >= f.observedDesired) return `Scale in removes units: ${size} is not below the current fleet size ${f.observedDesired}. Use Reinforce to add units`;
        return true;
      },
    },
  ],
  execute: (ctx) => ({ jobs: [{ adapter: SRC.sim, operation: OP.setCapacity, input: { asg: ID.asg, size: ctx.args.size, change: 'scale-in' } }] }),
});

const terminate = defineCapability({
  id: 'terminate',
  label: 'Terminate unit (removes it)',
  icon: 'aws:ec2:world',
  selection: {
    archetypes: [ARCH.unit],
    min: 1,
    max: 1,
    each: (e, view) => {
      if (!view.edges({ type: 'member-of', from: e.id, to: ID.asg }).length) return `${e.label ?? e.id} is not in service in the fleet`;
      // The last unit: the card is switched off with the reason on it (RA1 L-6). The prerequisite below stays the dispatcher's authority.
      return selectFleet(view).inService.length <= 1 ? 'the fleet cannot go below 1 unit: this is the last one' : true;
    },
  },
  // `unit` is the unit's name, captured at issue time so the Queue can still say which unit went after it is gone.
  argsSchema: z.object({ unit: z.string().optional() }).default({}),
  resolveArgs: ({ args, entityIds, view }) => ({ ...(args as object), unit: view.entity(entityIds[0] ?? '')?.label ?? undefined }),
  requires: [GRANT_CAPACITY_WRITE],
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'terminate-keeps-one-unit',
      check: ({ view }) => {
        const f = selectFleet(view);
        const open = openChange(f);
        if (open) return open;
        if (f.observedDesired <= 1 || f.inService.length <= 1) return 'the fleet cannot go below 1 unit: this is the last one';
        return true;
      },
    },
  ],
  execute: (ctx) => ({
    jobs: [{ adapter: SRC.sim, operation: OP.setCapacity, input: { asg: ID.asg, size: selectFleet(ctx.view).observedDesired - 1, change: 'terminate', terminate: ctx.command.entityIds[0] } }],
  }),
});

/** A simulator clock tick (single-step control and the host's auto-advance both dispatch this). */
const advanceSimulator = defineCapability({
  id: 'advance-simulator',
  label: 'Step simulator clock',
  argsSchema: z.object({}).default({}),
  source: 'Local simulator',
  prerequisites: [{ id: 'simulator-has-work', check: ({ view }) => (simulatorPending(view) ? true : 'the simulator has nothing to advance') }],
  execute: (ctx) => {
    const observation = nextObservation(ctx.view, ctx.derive);
    if (!observation) return { outcome: { state: 'confirmed' } };
    // capacityJobId lets the Queue fold the step under the capacity job it advances.
    return { jobs: [{ adapter: SRC.sim, operation: OP.advance, input: { observation, capacityJobId: openCapacityJob(ctx.view)?.jobId } }] };
  },
});

// ------------------------------------------------------------------ resources: create, edit, delete (R-j, R-s)
// A command only asks. The entity, its edges and every change appear through the provisioning observation, never from the command.
const provisioned = (view: StateView, operation: string, input: Record<string, unknown>, kind: string, payload: unknown, eventId: string) => ({
  adapter: SRC.sim,
  operation,
  input: { ...input, observation: { source: SRC.provision, eventId, seq: nextProvisionSeq(view), kind, payload } },
});

const createBucket = defineCapability<CreateBucketArgs>({
  id: 'create-bucket',
  label: 'Create S3 bucket',
  argsSchema: CreateBucketArgsSchema,
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'bucket-placement-and-name',
      check: ({ args, view }) => {
        const a = args as CreateBucketArgs;
        if (duplicateBucket(view, a.name)) return `bucket name "${a.name}" is already taken`;
        const p = previewBucket({ x: a.x, y: a.y }, view, { name: a.name });
        return p.valid ? true : p.reason;
      },
    },
  ],
  execute: (ctx) => {
    const id = ctx.derive('bucket'); // entity id derived from the command id: replay is idempotent (R-j)
    const { name, x, y } = ctx.args;
    return { jobs: [provisioned(ctx.view, OP.provisionBucket, { bucketId: id, name }, KIND.bucket, { bucketId: id, name, x, y, commandId: ctx.commandId }, ctx.derive('provisioned'))] };
  },
});

const createRds = defineCapability<CreateRdsArgs>({
  id: 'create-rds',
  label: 'Create RDS database',
  argsSchema: CreateRdsArgsSchema,
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'rds-placement-and-name',
      check: ({ args, view }) => {
        const a = args as CreateRdsArgs;
        if (duplicateRds(view, a.name)) return `database name "${a.name}" is already taken`;
        const p = previewRds({ x: a.x, y: a.y }, view, { name: a.name });
        return p.valid ? true : p.reason;
      },
    },
  ],
  execute: (ctx) => {
    const id = ctx.derive('rds');
    const { name, x, y, engine, instanceClass } = ctx.args;
    const where = privateSubnetAt({ x, y }, ctx.view);
    if ('reason' in where) return { outcome: { state: 'failed' as const, reason: where.reason } };
    const payload = { rdsId: id, name, x, y, subnet: where.subnet, engine, instanceClass, multiAz: false, backupRetentionDays: 7, commandId: ctx.commandId };
    return { jobs: [provisioned(ctx.view, OP.provisionRds, { rdsId: id, name }, KIND.rds, payload, ctx.derive('provisioned'))] };
  },
});

/** Only resources made from the palette can be edited or deleted; the starter base stays. */
const createdResource = (e: Entity) => (e.createdBy ? true : `${e.label ?? e.id} is part of the starter base and cannot be changed here`);

const configure = (view: StateView, ctx: { commandId: string; derive: (s: string) => string }, entityId: string, props: Record<string, unknown>) => ({
  jobs: [provisioned(view, OP.configureResource, { entityId }, KIND.configured, { entityId, props }, ctx.derive('configured'))],
});

const editBucket = defineCapability<EditBucketArgs>({
  id: 'edit-bucket',
  label: 'Edit bucket',
  selection: { archetypes: [ARCH.bucket], min: 1, max: 1, each: createdResource },
  argsSchema: EditBucketArgsSchema,
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'bucket-edit-changes-something',
      check: ({ args, command, view }) => {
        const a = args as EditBucketArgs;
        const cur = view.entity(command.entityIds[0] ?? '')?.props ?? {};
        if (a.versioning === 'Suspended' && cur['versioning'] !== 'Enabled') return 'Versioning can only be suspended after it has been enabled';
        return Object.keys(changedProps(cur, a)).length ? true : 'Nothing to change: choose a different versioning or encryption setting';
      },
    },
  ],
  execute: (ctx) => configure(ctx.view, ctx, ctx.command.entityIds[0]!, changedProps(ctx.view.entity(ctx.command.entityIds[0]!)?.props ?? {}, ctx.args)),
});

const editRds = defineCapability<EditRdsArgs>({
  id: 'edit-rds',
  label: 'Edit database',
  selection: { archetypes: [ARCH.rds], min: 1, max: 1, each: createdResource },
  argsSchema: EditRdsArgsSchema,
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'rds-edit-changes-something',
      check: ({ args, command, view }) => (Object.keys(changedProps(view.entity(command.entityIds[0] ?? '')?.props ?? {}, args as EditRdsArgs)).length ? true : 'Nothing to change: choose a different Multi-AZ or backup retention setting'),
    },
  ],
  execute: (ctx) => configure(ctx.view, ctx, ctx.command.entityIds[0]!, changedProps(ctx.view.entity(ctx.command.entityIds[0]!)?.props ?? {}, ctx.args)),
});

/** The sentence the delete confirmation shows (R-s: delete needs a confirm). */
export const deleteConfirmText = (e: Pick<Entity, 'label' | 'archetype' | 'id'>): string =>
  `Delete ${e.archetype === ARCH.rds ? 'database' : 'bucket'} "${e.label ?? e.id}"? It is removed for good, cannot be undone, and its name becomes free to use again.`;

const deleteResource = defineCapability({
  id: 'delete-resource',
  label: 'Delete resource (cannot be undone)',
  selection: { archetypes: [ARCH.bucket, ARCH.rds], min: 1, max: 1, each: createdResource },
  // `name` is captured at issue time so the Queue can still say what was deleted once it is gone.
  argsSchema: z.object({ name: z.string().optional() }).default({}),
  resolveArgs: ({ args, entityIds, view }) => ({ ...(args as object), name: view.entity(entityIds[0] ?? '')?.label ?? undefined }),
  source: 'Local simulator',
  execute: (ctx) => {
    const entityId = ctx.command.entityIds[0]!;
    return { jobs: [provisioned(ctx.view, OP.deleteResource, { entityId }, KIND.deleted, { entityId }, ctx.derive('deleted'))] };
  },
});

/** The text of a capacity command with its real size in it ("Reinforce to 4"); the static `label` stays "Reinforce to 3". */
const DESCRIBED = new Set(['reinforce', 'scale-in', 'terminate']);
export const capabilities = [reinforce, scaleIn, terminate, advanceSimulator, createBucket, createRds, editBucket, editRds, deleteResource].map((c) => ({
  ...c,
  ...(IRREVERSIBLE_NOTE[c.id] ? { irreversible: IRREVERSIBLE_NOTE[c.id] } : {}),
  ...(DESCRIBED.has(c.id) ? { describe: (args: never) => capacityLabel(c.id, args) } : {}),
}));
