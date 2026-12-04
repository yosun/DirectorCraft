import { z } from 'zod';
import { defineCapability, type Entity, type StateView } from '@directorcraft/core';
import { ARCH, FLEET_MAX, GRANT_CAPACITY_WRITE, ID, OP, SRC, UNIT_WEIGHT } from './ids';
import { EditBucketArgsSchema, EditRdsArgsSchema, changedProps, type EditBucketArgs, type EditRdsArgs } from './edit';
import { CreateRdsArgsSchema, duplicateRds, previewRds, type CreateRdsArgs } from './rds';
import { nextObservation } from './sim';
import { CreateBucketArgsSchema, duplicateBucket, previewBucket, type CreateBucketArgs } from './s3';
import { capacityLabel } from './labels';
import { openCapacityJob, requestedSize, selectFleet } from './state';
import { advanceWorld } from './world/sandbox';
import { ASG_TYPE, INSTANCE_TYPE, asgBounds, asgOfInstance, cfnTypeOf, desiredOf, planOf } from './world/plan';
import { LEGACY_ARG, clockPending, operate, proposalResult, removalProblem, whyNotBuildable } from './world/route';
import { typeDef } from './ontology';

/** Capabilities that cannot be undone, with the sentence shown before they run (X5). Registered as `irreversible` on each capability below. */
export const IRREVERSIBLE_NOTE: Readonly<Record<string, string>> = {
  // Legacy ids of journals written before R-v: hidden from the card, kept so old journals replay.
  reinforce: 'Cannot be undone. Reinforce starts a fleet size change that runs to completion.',
  'scale-in': 'Cannot be undone. Scale in removes units: they are terminated and their instances are gone.',
  terminate: 'Cannot be undone. Terminate removes this unit: its instance is gone and the fleet shrinks by one.',
  'set-desired-capacity': 'Cannot be undone. A group size change runs to completion; lowering the desired capacity terminates instances.',
  'terminate-instance': 'Cannot be undone. Terminate removes this instance for good and lowers the desired capacity of its Auto Scaling group by one.',
  'create-bucket': 'Cannot be undone. Creating a bucket provisions it; you can delete it afterwards.',
  'create-rds': 'Cannot be undone. Creating a database provisions it; you can delete it afterwards.',
  'edit-bucket': 'Cannot be undone. The change is applied to the bucket.',
  'edit-rds': 'Cannot be undone. The change is applied to the database.',
  'update-resource': 'Cannot be undone. The change is applied to the resource.',
  'invoke-lambda': 'Cannot be undone. The function code runs once and anything it writes stays.',
  'delete-resource': 'Cannot be undone. The resource is removed for good and its name becomes free.',
};

// ------------------------------------------------------------------ capacity: Set desired capacity, Terminate instance (R-a, R-p, R-v)
const openChange = (view: StateView): string | null => {
  const job = openCapacityJob(view);
  if (!job) return null;
  const size = requestedSize(job);
  return `a group size change${size === null ? '' : ` to ${size}`} is already ${job.state}: wait until it finishes`;
};

/** Legacy: requested size lives in the command/job; observed desired is only ever projected from observations (R-a). */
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
  card: false, // hidden (R-v): Set desired capacity replaced it. Registered so old journals replay.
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
        const open = f.jobId ? `a fleet size change to ${f.requested} is already ${f.jobState}: wait until it finishes` : null;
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
  card: false, // hidden (R-v)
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
        const open = f.jobId ? `a fleet size change to ${f.requested} is already ${f.jobState}: wait until it finishes` : null;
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
  card: false, // hidden (R-v): Terminate instance replaced it
  selection: {
    archetypes: [ARCH.unit],
    min: 1,
    max: 1,
    each: (e, view) => {
      if (!view.edges({ type: 'member-of', from: e.id, to: ID.asg }).length) return `${e.label ?? e.id} is not in service in the fleet`;
      // The last unit: the prerequisite below stays the dispatcher's authority.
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
        const open = f.jobId ? `a fleet size change to ${f.requested} is already ${f.jobState}: wait until it finishes` : null;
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

/** Any Auto Scaling group: the seeded one and every discovered one; likewise instances. */
export const ASG_ARCHETYPES: readonly string[] = [ARCH.asg, ASG_TYPE];
export const INSTANCE_ARCHETYPES: readonly string[] = [ARCH.unit, INSTANCE_TYPE];

export const SetDesiredCapacityArgsSchema = z.object({
  desiredCapacity: z
    .number({ error: 'Enter a desired capacity' })
    .int('desired capacity must be a whole number')
    .min(0, 'desired capacity cannot be negative')
    .default(3)
    .describe('Desired capacity'),
});
export type SetDesiredCapacityArgs = z.infer<typeof SetDesiredCapacityArgsSchema>;

/** Set desired capacity: up or down within the group's own MinSize..MaxSize. The requested size lives in the job; observed desired is projected from observations (R-a). */
const setDesiredCapacity = defineCapability<SetDesiredCapacityArgs>({
  id: 'set-desired-capacity',
  label: 'Set desired capacity to 3',
  icon: 'aws:asg:world',
  selection: { archetypes: ASG_ARCHETYPES, min: 1, max: 1 },
  argsSchema: SetDesiredCapacityArgsSchema,
  requires: [GRANT_CAPACITY_WRITE],
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'desired-capacity-within-bounds',
      check: ({ args, command, view }) => {
        const { desiredCapacity } = args as SetDesiredCapacityArgs;
        const asg = command.entityIds[0] ?? '';
        const open = openChange(view);
        if (open) return open;
        const { min, max } = asgBounds(view.entity(asg));
        if (desiredCapacity < min || desiredCapacity > max) return `desired capacity ${desiredCapacity} is outside the group's own limits: its minimum size is ${min} and its maximum size is ${max}`;
        const now = desiredOf(view, asg);
        if (desiredCapacity === now && (asg !== ID.asg || selectFleet(view).converged)) return `the group already has a desired capacity of ${desiredCapacity}`;
        return true;
      },
    },
  ],
  execute: (ctx) => {
    const asg = ctx.command.entityIds[0]!;
    return operate(ctx, [{ operation: 'set-desired-capacity', cfnType: ASG_TYPE, entityId: asg, args: { asg, desiredCapacity: ctx.args.desiredCapacity }, commandId: ctx.commandId }]);
  },
});

/** Terminate instance in Auto Scaling group (TerminateInstanceInAutoScalingGroup, ShouldDecrementDesiredCapacity). Destructive: always a change set. */
const terminateInstance = defineCapability({
  id: 'terminate-instance',
  label: 'Terminate instance in Auto Scaling group',
  icon: 'aws:ec2:world',
  selection: {
    archetypes: INSTANCE_ARCHETYPES,
    min: 1,
    max: 1,
    each: (e, view) => {
      const asg = asgOfInstance(view, e.id);
      if (!asg) return `${e.label ?? e.id} is not in an Auto Scaling group`;
      // The last instance: the card is switched off with the reason on it (RA1 L-6).
      return removalProblem(view, asg) ?? true;
    },
  },
  // `name` is the instance's name, captured at issue time so the Queue can still say which instance went after it is gone.
  argsSchema: z.object({ name: z.string().optional() }).default({}),
  resolveArgs: ({ args, entityIds, view }) => ({ ...(args as object), name: view.entity(entityIds[0] ?? '')?.label ?? undefined }),
  requires: [GRANT_CAPACITY_WRITE],
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'terminate-keeps-the-group-running',
      check: ({ command, view }) => {
        const open = openChange(view);
        if (open) return open;
        const asg = asgOfInstance(view, command.entityIds[0] ?? '');
        return asg ? (removalProblem(view, asg) ?? true) : true;
      },
    },
  ],
  execute: (ctx) => {
    const instance = ctx.command.entityIds[0]!;
    const asg = asgOfInstance(ctx.view, instance) ?? ID.asg;
    return operate(ctx, [{ operation: 'terminate-instance', cfnType: INSTANCE_TYPE, entityId: instance, args: { asg }, commandId: ctx.commandId }]);
  },
});

/**
 * A simulator clock tick (single-step control and the host's auto-advance both dispatch this): the fleet first, when a capacity
 * job is open; otherwise the next step of a world lifecycle (a created resource becoming available, a deleted one going away).
 */
const advanceSimulator = defineCapability({
  id: 'advance-simulator',
  label: 'Step simulator clock',
  argsSchema: z.object({}).default({}),
  source: 'Local simulator',
  prerequisites: [{ id: 'simulator-has-work', check: ({ view }) => (clockPending(view) ? true : 'the simulator has nothing to advance') }],
  execute: (ctx) => {
    const fleet = nextObservation(ctx.view, ctx.derive);
    // capacityJobId lets the Queue fold the step under the capacity job it advances.
    if (fleet) return { jobs: [{ adapter: SRC.sim, operation: OP.advance, input: { observation: fleet, capacityJobId: openCapacityJob(ctx.view)?.jobId } }] };
    const world = advanceWorld(ctx.view, ctx.derive);
    if (!world) return { outcome: { state: 'confirmed' } };
    return { jobs: [{ adapter: SRC.sim, operation: OP.advance, input: { observation: world } }] };
  },
});

// ------------------------------------------------------------------ resources made from the palette: create, edit, delete (R-j, R-s)
// A command only asks. The entity, its edges and every change appear through the provisioning observation, never from the command.
// In the sandbox these run at once (creates and edits are not destructive); in Planning and Live they only propose a change set.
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
    const { name, x, y } = ctx.args;
    return operate(ctx, [{ operation: 'create', cfnType: 'AWS::S3::Bucket', args: { [LEGACY_ARG]: 'create-bucket', name, x, y }, commandId: ctx.commandId }]);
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
    const { name, x, y, engine, instanceClass } = ctx.args;
    return operate(ctx, [{ operation: 'create', cfnType: 'AWS::RDS::DBInstance', args: { [LEGACY_ARG]: 'create-rds', name, x, y, engine, instanceClass }, commandId: ctx.commandId }]);
  },
});

/** The seeded starter base: its ids are the ones journals and the demo flows rely on, so it cannot be edited or deleted from the palette flows. */
const STARTER_BASE: ReadonlySet<string> = new Set(Object.values(ID));

/** Only resources made from the palette or found by discovery can be edited or deleted. A discovered resource has a cfnType; the starter base has one too (stage 2 re-expresses it) and stays protected. */
const createdResource = (e: Entity) =>
  !STARTER_BASE.has(e.id) && (e.createdBy || e.props['cfnType']) ? true : `${e.label ?? e.id} is part of the starter base and cannot be changed here`;

const editSpec = (view: StateView, commandId: string, entityId: string, props: Record<string, unknown>) => ({
  operation: 'update',
  cfnType: cfnTypeOf(view.entity(entityId)!),
  entityId,
  args: { ...props },
  commandId,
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
  execute: (ctx) => operate(ctx, [editSpec(ctx.view, ctx.commandId, ctx.command.entityIds[0]!, changedProps(ctx.view.entity(ctx.command.entityIds[0]!)?.props ?? {}, ctx.args))]),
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
  execute: (ctx) => operate(ctx, [editSpec(ctx.view, ctx.commandId, ctx.command.entityIds[0]!, changedProps(ctx.view.entity(ctx.command.entityIds[0]!)?.props ?? {}, ctx.args))]),
});

/** The sentence the delete confirmation shows (R-s: delete needs a confirm). */
export const deleteConfirmText = (e: Pick<Entity, 'label' | 'archetype' | 'id'> & { props?: Readonly<Record<string, unknown>> }): string => {
  const noun = e.archetype === ARCH.rds ? 'database' : e.archetype === ARCH.bucket ? 'bucket' : (typeDef(cfnTypeOf({ archetype: e.archetype, props: e.props ?? {} }))?.name ?? 'resource').toLowerCase();
  return `Delete ${noun} "${e.label ?? e.id}"? It is removed for good, cannot be undone, and its name becomes free to use again.`;
};

/** A resource a person can delete: palette-made or discovered, of a type the ontology can delete (not a Region or Availability Zone). */
export const deletable = (e: Entity): true | string => {
  const owned = createdResource(e);
  if (owned !== true) return owned;
  const def = typeDef(cfnTypeOf(e));
  if (def && !def.operations.some((o) => o.id === 'delete' && o.support !== 'unsupported')) return `${e.label ?? e.id} cannot be deleted: AWS does not support deleting a ${def.name.toLowerCase()} here`;
  return true;
};

/** Delete: always a change set (preview, then approval); never a direct delete, in any mode. */
const deleteResource = defineCapability({
  id: 'delete-resource',
  label: 'Delete resource (cannot be undone)',
  selection: { min: 1, each: (e) => deletable(e) },
  // `name` is captured at issue time so the Queue can still say what was deleted once it is gone.
  argsSchema: z.object({ name: z.string().optional() }).default({}),
  resolveArgs: ({ args, entityIds, view }) => ({ ...(args as object), name: view.entity(entityIds[0] ?? '')?.label ?? undefined }),
  source: 'Local simulator',
  execute: (ctx) => {
    const specs = ctx.command.entityIds.map((entityId) => ({ operation: 'delete', cfnType: cfnTypeOf(ctx.view.entity(entityId)!), entityId, args: {}, commandId: ctx.commandId }));
    return proposalResult(planOf(ctx.view, specs, 'user', ctx.derive));
  },
});

export { whyNotBuildable };

/** The text of a capacity command with its real size in it ("Set desired capacity to 4"); the static `label` stays "...to 3". */
const DESCRIBED = new Set(['reinforce', 'scale-in', 'terminate', 'set-desired-capacity', 'terminate-instance']);
export const capabilities = [reinforce, scaleIn, terminate, setDesiredCapacity, terminateInstance, advanceSimulator, createBucket, createRds, editBucket, editRds, deleteResource].map((c) => ({
  ...c,
  ...(IRREVERSIBLE_NOTE[c.id] ? { irreversible: IRREVERSIBLE_NOTE[c.id] } : {}),
  ...(DESCRIBED.has(c.id) ? { describe: (args: never) => capacityLabel(c.id, c.id === 'set-desired-capacity' ? { size: (args as { desiredCapacity?: number } | undefined)?.desiredCapacity } : args) } : {}),
}));
