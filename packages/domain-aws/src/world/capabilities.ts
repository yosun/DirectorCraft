/**
 * Capabilities of the AWS world (stage 2, WORLD-B): modes, change sets, discovery, create / update / delete, the lifecycle verbs
 * (start, stop, invoke), the connect verbs (S3 trigger, register target) and one sandbox agent.
 *
 * Rules every capability here follows:
 *  - It reads its schema, selection rule and support level from the ontology (src/ontology), never from a private table.
 *  - A mutating command goes through `operate` (route.ts): in the sandbox it runs at once unless it is destructive; in Planning and
 *    Live it only proposes a change set. Nothing here submits a job for a destructive operation without an approved change set.
 *  - `source` says what the result is: everything in this build runs against the Local simulator, so it is labelled "simulated".
 *  - Authored state changes are events (mode-set, change-set-*); they are applied by the reducer, so replay re-derives them from
 *    the journal and submits nothing.
 */
import { z } from 'zod';
import { defineCapability, type Entity, type EntityArchetypeRegistration, type StateView } from '@directorcraft/core';
import { art } from '../art';
import { IRREVERSIBLE_NOTE } from '../capabilities';
import { ARCH, DOMAIN, GRANT_CAPACITY_WRITE } from '../ids';
import { ontologyTypeOf, typeDef } from '../ontology';
import {
  CHANGE_SET_DISCARDED_EVENT,
  CHANGE_SET_STATE_EVENT,
  MODE_EVENT,
  type StoredChangeSet,
} from '../state';
import { openCapacityJob, requestedSize } from '../state';
import { MODES, type Mode, type PlanItem } from './contract';
import { containerAt, previewPlacement } from './layout';
import { GRANT_LIVE, MODE_INFO, confirmNameProblem, liveBackendAvailable, liveUnavailableReason, selectMode } from './mode';
import { ASG_TYPE, INSTANCE_TYPE, asgBounds, asgOfInstance, cfnTypeOf, latestProposed, planOf, stateOf, storedChangeSet, type OpSpec } from './plan';
import { jobsOf, liveJobsOf, operate, proposalResult } from './route';
import { discoverJob, moveObjectJob } from './sandbox';
import { MoveObjectSchema, moveProblem, storageCountsOf, type MoveObject } from '../s3Storage';

export const BUCKET_TYPE = 'AWS::S3::Bucket';
export const LAMBDA_TYPE = 'AWS::Lambda::Function';
export const TARGET_GROUP_TYPE = 'AWS::ElasticLoadBalancingV2::TargetGroup';
export const ROLE_TYPE = 'AWS::IAM::Role';
const SUBNET_TYPE = 'AWS::EC2::Subnet';
const SIMULATED = 'Local simulator (simulated)';

/** Archetype ids an entity of a type can have: its cfnType and the seeded base archetypes that map to it. Selection rules use this. */
export const archetypesOf = (...cfnTypes: string[]): string[] => [...new Set(cfnTypes.flatMap((t) => [t, ...Object.values(ARCH).filter((a) => ontologyTypeOf(a) === t)]))];

const typeIs = (e: Entity, ...types: string[]) => types.includes(cfnTypeOf(e));
const nameOf = (e: Entity | undefined, fallback = 'resource') => e?.label ?? e?.id ?? fallback;
const lifecycleOf = (e: Entity): string => (typeof e.props['lifecycle'] === 'string' ? (e.props['lifecycle'] as string) : 'available');
const first = (xs: readonly string[]): string => xs[0] ?? '';
const issueText = (err: z.ZodError): string => err.issues.map((i) => i.message).join('; ');

/**
 * The description line of a capability: what it does and its support level. It is data for the UI stream (the card, the Queue source
 * label), not `commandCard` metadata: a capability with `commandCard` makes the surface switch to the RTS grid card and drop every
 * capability that has none.
 */
export const CAPABILITY_NOTES: Readonly<Record<string, string>> = {
  'discover-account': 'Reads the account and draws every resource it finds, in its region, network and relationships. Simulated: runs only against the Local simulator in this build.',
  'add-tag': 'Adds or replaces one tag on every selected resource. Simulated: runs only against the Local simulator in this build.',
  'start-instance': 'Starts a stopped instance. Simulated: runs only against the Local simulator in this build.',
  'stop-instance': 'Stops the instance; it can be started again. Simulated: runs only against the Local simulator in this build.',
  'invoke-lambda': 'Runs the function once with a test event; the result appears in the Queue. Simulated: runs only against the Local simulator in this build.',
  'connect-s3-trigger': "Sends the bucket's object events to the function. Simulated: runs only against the Local simulator in this build.",
  'register-target': 'Adds the instance as a target of the target group. Simulated: runs only against the Local simulator in this build.',
  'agent-propose-savings': 'The cost agent proposes stopping idle dev instances. Nothing changes until you approve it. Simulated: runs only against the Local simulator in this build.',
};

// ------------------------------------------------------------------ modes
const SetModeArgsSchema = z.object({ mode: z.enum(MODES, { error: 'Choose Sandbox, Planning or Live' }).describe('Mode') });
const modeEffect = (mode: Mode) => [{ kind: 'domain' as const, domain: DOMAIN, type: MODE_EVENT, payload: { mode } }];
const liveCheck = (mode: Mode): true | string => (mode === 'live' && !liveBackendAvailable() ? liveUnavailableReason() : true);

const setMode = defineCapability<z.infer<typeof SetModeArgsSchema>>({
  id: 'set-mode',
  label: 'Set mode',
  card: false, // the mode bar sets it; it is not a command for the selection
  argsSchema: SetModeArgsSchema,
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'mode-can-be-entered',
      check: ({ args, view }) => {
        const { mode } = args as { mode: Mode };
        if (mode === selectMode(view)) return `already in ${MODE_INFO[mode].label} mode`;
        return liveCheck(mode);
      },
    },
  ],
  execute: (ctx) => ({ effects: modeEffect(ctx.args.mode) }),
});

/** Entering Live needs the grant `aws:live`, which the core can only enforce per capability, so it has its own. */
const setModeLive = defineCapability({
  id: 'set-mode-live',
  label: 'Go live',
  card: false,
  argsSchema: z.object({}).default({}),
  requires: [GRANT_LIVE],
  source: 'Live AWS: not verified',
  prerequisites: [
    { id: 'live-can-be-entered', check: ({ view }) => (selectMode(view) === 'live' ? 'already in Live mode' : liveCheck('live')) },
  ],
  execute: () => ({ effects: modeEffect('live') }),
});

// ------------------------------------------------------------------ change sets
const ChangeSetIdArgsSchema = z.object({ id: z.string().min(1).optional() });
/** An id left out means the newest change set still waiting: captured in the payload at issue time (INV-003). */
const resolveChangeSetId = ({ args, view }: { args: unknown; view: StateView }) => {
  const a = (args ?? {}) as { id?: string };
  return a.id ? args : { ...a, ...(latestProposed(view) ? { id: latestProposed(view)!.id } : {}) };
};
const csOf = (view: StateView, args: unknown): StoredChangeSet | string => {
  const id = (args as { id?: string }).id;
  if (!id) return 'there is no change set waiting to be decided';
  return storedChangeSet(view, id) ?? `change set "${id}" does not exist`;
};

const OperationSchema = z.object({
  operation: z.string().min(1, 'Name the operation'),
  cfnType: z.string().optional(),
  entityId: z.string().optional(),
  args: z.record(z.string(), z.unknown()).default({}),
});
const ProposeArgsSchema = z.object({
  author: z.string().regex(/^(user|agent:[a-z0-9-]{1,40})$/, 'The author is "user" or "agent:" and a name').default('user'),
  operations: z.array(OperationSchema).min(1, 'Propose at least one operation').max(50, 'A change set holds at most 50 operations'),
});
type ProposeArgs = z.infer<typeof ProposeArgsSchema>;

/** One proposed operation as the spec the planner takes: the entity's own type unless given, and a capacity operation's group filled in. */
function specOf(view: StateView, op: ProposeArgs['operations'][number], commandId: string): OpSpec | string {
  const e = op.entityId ? view.entity(op.entityId) : undefined;
  if (op.entityId && !e) return `"${op.entityId}" does not exist`;
  const cfnType = op.cfnType ?? (e ? cfnTypeOf(e) : '');
  if (!cfnType) return `"${op.operation}" needs a resource type or an entity`;
  const owner = op.operation === 'terminate-instance' || op.operation === 'set-desired-capacity' ? ASG_TYPE : cfnType;
  const def = typeDef(owner)?.operations.find((o) => o.id === op.operation);
  if (!def) return `${typeDef(cfnType)?.name ?? cfnType} has no operation "${op.operation}"`;
  if (def.support === 'unsupported') return `${def.label} is not supported for ${typeDef(cfnType)?.name ?? cfnType}${def.note ? `: ${def.note}` : ''}`;
  if (op.operation !== 'create' && !e) return `"${op.operation}" needs the resource it acts on`;
  const args: Record<string, unknown> = { ...op.args };
  if (op.operation === 'terminate-instance') args['asg'] = args['asg'] ?? (e ? asgOfInstance(view, e.id) : undefined);
  if (op.operation === 'set-desired-capacity') args['asg'] = args['asg'] ?? e?.id;
  return { operation: op.operation, cfnType, ...(op.entityId ? { entityId: op.entityId } : {}), args, commandId };
}

const proposeChange = defineCapability<ProposeArgs>({
  id: 'propose-change',
  label: 'Propose change',
  card: false, // used by agents and by panels; its argument is a list of operations
  argsSchema: ProposeArgsSchema,
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'operations-are-real',
      check: ({ args, view }) => {
        for (const op of (args as ProposeArgs).operations) {
          const s = specOf(view, op, 'probe');
          if (typeof s === 'string') return s;
        }
        return true;
      },
    },
  ],
  execute: (ctx) => {
    const specs = ctx.args.operations.map((o) => specOf(ctx.view, o, ctx.commandId) as OpSpec);
    return proposalResult(planOf(ctx.view, specs, ctx.args.author, ctx.derive));
  },
});

/** Does a change set change a group's capacity? Capacity items need the capacity grant, so approving them is a separate capability. */
export const hasCapacityItem = (items: readonly PlanItem[]): boolean => items.some((i) => i.operation === 'set-desired-capacity' || i.operation === 'terminate-instance');
/** The capability that approves a change set: the one that needs `aws:capacity:write` when it holds a capacity change. */
export const approvalCapability = (items: readonly PlanItem[]): 'approve-change-set' | 'approve-capacity-change-set' => (hasCapacityItem(items) ? 'approve-capacity-change-set' : 'approve-change-set');

const ApproveArgsSchema = z.object({
  id: z.string().min(1).optional(),
  /** Live only: the name of every destructive resource, typed by the person. */
  confirmNames: z.array(z.string()).optional(),
  confirmName: z.string().optional(),
  /** Live only: the hash of the bridge plan this change set was planned with (src/live), and whether the person accepted its cost. */
  planHash: z.string().regex(/^[a-f0-9]{64}$/, 'The plan hash is the 64-character hash the bridge returned').optional(),
  confirmCost: z.boolean().optional(),
});
type ApproveArgs = z.infer<typeof ApproveArgsSchema>;
/** A group size change is one open capacity job at a time (R-p). */
const capacityItems = (items: readonly PlanItem[]) => items.filter((i) => i.operation === 'set-desired-capacity' || i.operation === 'terminate-instance');

function approvalProblem(view: StateView, args: ApproveArgs, kind: 'plain' | 'capacity'): string | null {
  const cs = csOf(view, args);
  if (typeof cs === 'string') return cs;
  if (cs.state !== 'proposed') return `this change set was already ${stateOf(view, cs)}`;
  const mode = selectMode(view);
  if (mode === 'planning') return 'Planning mode only proposes changes: switch to Sandbox to approve and apply this change set';
  if (mode === 'live' && !liveBackendAvailable()) return liveUnavailableReason();
  if (cs.mode !== mode && !(cs.mode === 'planning' && mode === 'sandbox')) return `this change set was proposed in ${MODE_INFO[cs.mode].label} mode: propose it again in ${MODE_INFO[mode].label} mode`;
  const hasCap = hasCapacityItem(cs.items);
  if (hasCap && kind === 'plain') return 'this change set changes the capacity of an Auto Scaling group: approve it with "Approve capacity change", which needs the grant aws:capacity:write';
  if (!hasCap && kind === 'capacity') return 'this change set changes no group capacity: use "Approve change set"';
  if (capacityItems(cs.items).length > 1) return 'a change set can carry only one group size change at a time: split it into separate change sets';
  if (capacityItems(cs.items).length) {
    const job = openCapacityJob(view);
    if (job) return `a group size change${requestedSize(job) === null ? '' : ` to ${requestedSize(job)}`} is already ${job.state}: wait until it finishes`;
  }
  if (mode === 'live') {
    // Live is plan then approve: the change set must have been planned with the bridge, and a destructive item needs its name typed.
    if (!args.planHash) return 'Plan this change set with the bridge first: approving in Live mode needs the plan hash the bridge returned';
    const typed = new Set([...(args.confirmNames ?? []), ...(args.confirmName ? [args.confirmName] : [])]);
    for (const it of cs.items.filter((x) => x.destructive)) {
      const name = nameOf(it.entityId ? view.entity(it.entityId) : undefined, '');
      const p = confirmNameProblem(name, typed.has(name) ? name : undefined);
      if (p) return p;
    }
    return null;
  }
  const built = jobsOf(view, cs.items, 'probe', (s) => `probe:${s}`);
  return 'reason' in built ? `${built.reason}. Reject this change set and propose it again` : null;
}

const approve = (id: string, kind: 'plain' | 'capacity', label: string, requires: string[]) =>
  defineCapability<ApproveArgs>({
    id,
    label,
    argsSchema: ApproveArgsSchema,
    ...(requires.length ? { requires } : {}),
    resolveArgs: resolveChangeSetId,
    // No static `source`: the label is the adapter's, "Local simulator" for sandbox jobs and "Live AWS: not verified" for Live ones.
    prerequisites: [{ id: 'change-set-can-be-approved', check: ({ args, view }) => approvalProblem(view, args as ApproveArgs, kind) ?? true }],
    execute: (ctx) => {
      const cs = csOf(ctx.view, ctx.args) as StoredChangeSet;
      const live = selectMode(ctx.view) === 'live';
      const names = new Map(cs.items.map((it) => [it.id, nameOf(it.entityId ? ctx.view.entity(it.entityId) : undefined, '')]));
      const built = live ? { jobs: liveJobsOf(cs.items, { planHash: ctx.args.planHash!, confirmCost: ctx.args.confirmCost }, names) } : jobsOf(ctx.view, cs.items, ctx.commandId, ctx.derive);
      if ('reason' in built) return { outcome: { state: 'failed', reason: built.reason } };
      // The command's jobs are numbered `${commandId}#job<i>` in item order: that is how a job is found again from its item.
      const jobs = Object.fromEntries(cs.items.map((it, i) => [it.id, `${ctx.commandId}#job${i}`]));
      return { effects: [{ kind: 'domain', domain: DOMAIN, type: CHANGE_SET_STATE_EVENT, payload: { id: cs.id, state: 'approved', jobs } }], jobs: built.jobs };
    },
  });
const approveChangeSet = approve('approve-change-set', 'plain', 'Approve change set', []);
const approveCapacityChangeSet = approve('approve-capacity-change-set', 'capacity', 'Approve capacity change', [GRANT_CAPACITY_WRITE]);

/** An agent's mark on the resources of a change set it proposed goes away when the change set is rejected or discarded. */
const clearAgentMarks = (view: StateView, cs: StoredChangeSet) =>
  cs.author.startsWith('agent:')
    ? [...new Set(cs.items.map((i) => i.entityId).filter((x): x is string => !!x && !!view.entity(x)))].filter((id) => view.entity(id)?.props['agent'] === cs.author.slice(6)).map((id) => ({ kind: 'entity.updated' as const, entityId: id, props: { agent: '' } }))
    : [];

const rejectChangeSet = defineCapability<{ id?: string | undefined }>({
  id: 'reject-change-set',
  label: 'Reject change set',
  argsSchema: ChangeSetIdArgsSchema,
  resolveArgs: resolveChangeSetId,
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'change-set-is-waiting',
      check: ({ args, view }) => {
        const cs = csOf(view, args);
        return typeof cs === 'string' ? cs : cs.state === 'proposed' ? true : `this change set was already ${stateOf(view, cs)}`;
      },
    },
  ],
  execute: (ctx) => {
    const cs = csOf(ctx.view, ctx.args) as StoredChangeSet;
    return { effects: [{ kind: 'domain', domain: DOMAIN, type: CHANGE_SET_STATE_EVENT, payload: { id: cs.id, state: 'rejected' } }, ...clearAgentMarks(ctx.view, cs)] };
  },
});

const discardChangeSet = defineCapability<{ id?: string | undefined }>({
  id: 'discard-change-set',
  label: 'Discard change set',
  card: false,
  argsSchema: ChangeSetIdArgsSchema,
  source: 'Local simulator',
  prerequisites: [
    {
      id: 'change-set-is-finished',
      check: ({ args, view }) => {
        const cs = csOf(view, args);
        if (typeof cs === 'string') return cs;
        const s = stateOf(view, cs);
        return s === 'proposed' || s === 'approved' || s === 'applying' ? `this change set is still ${s === 'proposed' ? 'waiting for a decision: reject it first' : s}` : true;
      },
    },
  ],
  execute: (ctx) => {
    const cs = csOf(ctx.view, ctx.args) as StoredChangeSet;
    return { effects: [{ kind: 'domain', domain: DOMAIN, type: CHANGE_SET_DISCARDED_EVENT, payload: { id: cs.id } }, ...clearAgentMarks(ctx.view, cs)] };
  },
});

// ------------------------------------------------------------------ discovery
const DiscoverArgsSchema = z.object({ regions: z.array(z.string().min(1)).optional().describe('Regions to discover (leave empty for all)') }).default({});
/** Discovery is a read: it runs in every mode. The result is observations, so nothing is drawn by the command itself. */
const discoverAccount = defineCapability<z.infer<typeof DiscoverArgsSchema>>({
  id: 'discover-account',
  label: 'Discover account',
  argsSchema: DiscoverArgsSchema,
  source: 'Local simulator (simulated)',
  execute: (ctx) => ({ jobs: [discoverJob(ctx.view, ctx.args.regions ? { regions: [...ctx.args.regions] } : {}, ctx.derive)] }),
});

// ------------------------------------------------------------------ create: the palette archetypes
const INSTANCE_TYPES = ['t3.micro', 't3.small', 't3.medium', 't3.large', 'm5.large', 'c5.large'] as const;
const LAMBDA_RUNTIMES = ['nodejs22.x', 'nodejs20.x', 'python3.13', 'python3.12', 'java21', 'dotnet8', 'ruby3.3', 'provided.al2023'] as const;
const ENVIRONMENTS = ['prod', 'staging', 'dev'] as const;
const taggable = {
  environment: z.enum(ENVIRONMENTS, { error: 'Choose prod, staging or dev' }).optional().describe('Environment tag (optional)'),
  application: z.string().max(64, 'Use at most 64 characters').optional().describe('Application tag (optional)'),
};

/** Configuration collected before placement for an EC2 instance. */
export const InstanceParamsSchema = z.object({
  name: z.string({ error: 'Enter a name for the instance' }).min(1, 'Enter a name for the instance').max(255, 'Use at most 255 characters').describe('Name'),
  instanceType: z.enum(INSTANCE_TYPES, { error: 'Choose an instance type from the list' }).default('t3.micro').describe('Instance type'),
  imageId: z.string().regex(/^ami-[0-9a-f]{8,17}$/, 'Enter an AMI ID such as ami-0123456789abcdef0').default('ami-0abcdef1234567890').describe('AMI ID'),
  ...taggable,
});
/** Configuration collected before placement for a Lambda function. */
export const LambdaParamsSchema = z.object({
  name: z.string({ error: 'Enter a name for the function' }).regex(/^[a-zA-Z0-9-_]{1,64}$/, 'Use 1 to 64 letters, numbers, hyphens or underscores').describe('Function name'),
  runtime: z.enum(LAMBDA_RUNTIMES, { error: 'Choose a runtime from the list' }).default('nodejs22.x').describe('Runtime'),
  handler: z.string().min(1, 'Enter the handler, for example index.handler').default('index.handler').describe('Handler'),
  memory: z.number({ error: 'Enter the memory in MB' }).int('Use a whole number').min(128, 'Memory is at least 128 MB').max(10240, 'Memory is at most 10240 MB').default(128).describe('Memory (MB)'),
  timeout: z.number({ error: 'Enter the timeout in seconds' }).int('Use a whole number').min(1, 'Timeout is at least 1 second').max(900, 'Timeout is at most 900 seconds').default(3).describe('Timeout (seconds)'),
  role: z.string().optional().describe('Execution role (an existing IAM role; empty for the default)'),
  environmentVariables: z.string().optional().describe('Environment variables (KEY=value, comma separated)'),
  subnetIds: z.string().optional().describe('Subnet IDs for a VPC function (comma separated, optional)'),
  ...taggable,
});

const PARAMS: Readonly<Record<string, z.ZodType>> = { [INSTANCE_TYPE]: InstanceParamsSchema, [LAMBDA_TYPE]: LambdaParamsSchema };
const CreateArgsSchema = z.looseObject({
  cfnType: z.enum([INSTANCE_TYPE, LAMBDA_TYPE], { error: 'Only EC2 instances and Lambda functions can be created from the palette' }),
  x: z.number({ error: 'Place it on the map' }).finite(),
  y: z.number({ error: 'Place it on the map' }).finite(),
});
type CreateArgs = z.infer<typeof CreateArgsSchema>;

const rolesOf = (view: StateView): Entity[] => view.entities({ domain: DOMAIN }).filter((e) => typeIs(e, ROLE_TYPE)).sort((a, b) => a.id.localeCompare(b.id));
const parseKv = (s: string | undefined): Record<string, string> => Object.fromEntries((s ?? '').split(',').map((p) => p.trim()).filter(Boolean).map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1).trim()]));
const tagsOf = (p: { environment?: string | undefined; application?: string | undefined; name: string }): Record<string, string> => ({ Name: p.name, ...(p.environment ? { Environment: p.environment } : {}), ...(p.application ? { Application: p.application } : {}) });
const tagList = (t: Record<string, string>) => Object.entries(t).map(([Key, Value]) => ({ Key, Value }));
const resourceIdOf = (e: Entity | undefined): string => (typeof e?.props['resourceId'] === 'string' ? (e.props['resourceId'] as string) : (e?.id ?? ''));

/** Everything that must hold before a create is accepted, as one plain sentence or null. Pure; the placement check is the layout engine's. */
export function createProblem(view: StateView, args: CreateArgs): string | null {
  const parsed = PARAMS[args.cfnType]!.safeParse(args);
  if (!parsed.success) return issueText(parsed.error);
  const p = parsed.data as { name: string; subnetIds?: string; role?: string; environmentVariables?: string };
  const where = previewPlacement(view, args.cfnType, { x: args.x, y: args.y });
  if (!where.valid) return where.reason;
  if (view.entities({ domain: DOMAIN }).some((e) => cfnTypeOf(e) === args.cfnType && e.label === p.name)) return `a ${typeDef(args.cfnType)?.name.toLowerCase() ?? 'resource'} named "${p.name}" already exists`;
  const at = containerAt(view, { x: args.x, y: args.y });
  if (args.cfnType === INSTANCE_TYPE && !at.subnet) return 'An EC2 instance runs in a subnet: place it inside a subnet of a VPC';
  if (args.cfnType === LAMBDA_TYPE) {
    if (!at.region) return 'A Lambda function belongs to a region: place it on the shore of a region';
    if (p.role && !rolesOf(view).some((r) => r.id === p.role || r.label === p.role)) return `the execution role "${p.role}" does not exist in this account`;
    if (!p.role && !rolesOf(view).length) return 'This account has no IAM role a function could run as: discover the account first, or create a role';
    if ((p.environmentVariables ?? '').split(',').map((x) => x.trim()).filter(Boolean).some((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x))) return 'Write environment variables as KEY=value, separated by commas';
    for (const s of (p.subnetIds ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
      if (!view.entities({ domain: DOMAIN }).some((e) => typeIs(e, SUBNET_TYPE) && (e.id === s || resourceIdOf(e) === s))) return `subnet "${s}" does not exist in this account`;
    }
  }
  return null;
}

/**
 * The OpSpec for a create. The args are CloudFormation-shaped at the top level (the ontology's createSchema keys: ImageId, InstanceType,
 * SubnetId, FunctionName, Runtime, Role, VpcConfig...), plus `name`, `region` and the map point `x`,`y`, which is how the simulator world reads them.
 */
export function createSpec(view: StateView, args: CreateArgs, commandId: string): OpSpec {
  const parsed = PARAMS[args.cfnType]!.parse(args) as Record<string, unknown> & { name: string; environment?: string; application?: string };
  const at = containerAt(view, { x: args.x, y: args.y });
  const tags = tagsOf(parsed);
  const regionEntity = at.region ? view.entity(at.region) : undefined;
  const region = typeof regionEntity?.props['region'] === 'string' ? (regionEntity.props['region'] as string) : regionEntity?.label;
  const where = { ...(region ? { region } : {}), x: args.x, y: args.y };
  if (args.cfnType === INSTANCE_TYPE) {
    const config = { ImageId: parsed['imageId'], InstanceType: parsed['instanceType'], SubnetId: resourceIdOf(at.subnet ? view.entity(at.subnet) : undefined), Tags: tagList(tags) };
    return { operation: 'create', cfnType: INSTANCE_TYPE, args: { name: parsed.name, ...config, ...where }, commandId };
  }
  const roles = rolesOf(view);
  const wanted = String(parsed['role'] ?? '');
  const role = roles.find((r) => r.id === wanted || r.label === wanted) ?? roles.find((r) => (r.label ?? '').toLowerCase().includes('lambda')) ?? roles[0];
  const subnetEntity = (s: string) => view.entities({ domain: DOMAIN }).find((e) => typeIs(e, SUBNET_TYPE) && (e.id === s || resourceIdOf(e) === s));
  const subnets = String(parsed['subnetIds'] ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => resourceIdOf(subnetEntity(s)) || s);
  const vars = parseKv(parsed['environmentVariables'] as string | undefined);
  const config = {
    FunctionName: parsed.name,
    Runtime: parsed['runtime'],
    Handler: parsed['handler'],
    Role: typeof role?.props['arn'] === 'string' ? role.props['arn'] : resourceIdOf(role),
    MemorySize: parsed['memory'],
    Timeout: parsed['timeout'],
    ...(Object.keys(vars).length ? { Environment: { Variables: vars } } : {}),
    ...(subnets.length ? { VpcConfig: { SubnetIds: subnets, SecurityGroupIds: [] as string[] } } : {}),
    Tags: tagList(tags),
  };
  return { operation: 'create', cfnType: LAMBDA_TYPE, args: { name: parsed.name, ...config, ...where }, commandId };
}

const createResource = defineCapability<CreateArgs>({
  id: 'create-resource',
  label: 'Create resource',
  card: false, // the Build palette places it
  argsSchema: CreateArgsSchema,
  source: SIMULATED,
  prerequisites: [{ id: 'create-is-valid', check: ({ args, view }) => createProblem(view, args as CreateArgs) ?? true }],
  execute: (ctx) => operate(ctx, [createSpec(ctx.view, ctx.args, ctx.commandId)]),
});

const paletteArchetype = (cfnType: string, name: string, keywords: string[], artKey: string, schema: z.ZodType): EntityArchetypeRegistration => ({
  id: cfnType,
  name,
  keywords,
  art: art(artKey),
  paramsSchema: schema,
  createCapability: 'create-resource',
  placement: {
    kind: 'spatial',
    preview: (point, view, params) => {
      const where = previewPlacement(view, cfnType, point);
      if (!where.valid) return where;
      const p = schema.safeParse({ ...(params as object) });
      if (!p.success) return { valid: false, reason: issueText(p.error) };
      const taken = view.entities({ domain: DOMAIN }).some((e) => cfnTypeOf(e) === cfnType && e.label === (p.data as { name: string }).name);
      return taken ? { valid: false, reason: `a ${name.toLowerCase()} named "${(p.data as { name: string }).name}" already exists` } : { valid: true };
    },
    toCommand: (point, params) => ({ domain: DOMAIN, capability: 'create-resource', entityIds: [], args: { ...(params as object), cfnType, x: point.x, y: point.y }, origin: 'viewport' }),
  },
});

/** Palette entries added by stage 2. The S3 bucket and RDS database entries stay as they were (s3.ts, rds.ts). */
export const paletteArchetypes: readonly EntityArchetypeRegistration[] = [
  paletteArchetype(INSTANCE_TYPE, 'EC2 Instance', ['ec2', 'instance', 'virtual machine', 'compute', 'server'], 'ec2', InstanceParamsSchema),
  paletteArchetype(LAMBDA_TYPE, 'Lambda Function', ['lambda', 'function', 'serverless', 'compute'], 'lambda', LambdaParamsSchema),
];

// ------------------------------------------------------------------ update (ontology updatableProps)
const memory = z.number().int('Use a whole number').min(128, 'Memory is at least 128 MB').max(10240, 'Memory is at most 10240 MB');
const sizeN = (what: string) => z.number().int('Use a whole number').min(0, `${what} cannot be negative`);
/** Friendly, validated shapes of the properties a person may change per type. Every key is an ontology `updatableProps` entry (a test asserts it). */
export const UPDATE_SCHEMAS: Readonly<Record<string, z.ZodObject>> = {
  [LAMBDA_TYPE]: z.object({
    MemorySize: memory.optional().describe('Memory (MB)'),
    Timeout: z.number().int('Use a whole number').min(1, 'Timeout is at least 1 second').max(900, 'Timeout is at most 900 seconds').optional().describe('Timeout (seconds)'),
    Runtime: z.enum(LAMBDA_RUNTIMES, { error: 'Choose a runtime from the list' }).optional().describe('Runtime'),
    Handler: z.string().min(1, 'Enter the handler, for example index.handler').optional().describe('Handler'),
    Description: z.string().max(256, 'Use at most 256 characters').optional().describe('Description'),
    Environment: z.object({ Variables: z.record(z.string(), z.string()) }).optional().describe('Environment variables'),
  }),
  [ASG_TYPE]: z.object({ MinSize: sizeN('Minimum size').optional().describe('Minimum size'), MaxSize: sizeN('Maximum size').optional().describe('Maximum size') }),
  [INSTANCE_TYPE]: z.object({ InstanceType: z.enum(INSTANCE_TYPES, { error: 'Choose an instance type from the list' }).optional().describe('Instance type') }),
  [BUCKET_TYPE]: z.object({
    VersioningConfiguration: z.object({ Status: z.enum(['Enabled', 'Suspended'], { error: 'Choose Enabled or Suspended' }) }).optional().describe('Versioning'),
    BucketEncryption: z.enum(['SSE-S3', 'SSE-KMS'], { error: 'Choose SSE-S3 or SSE-KMS' }).optional().describe('Default encryption'),
  }),
  'AWS::RDS::DBInstance': z.object({
    DBInstanceClass: z.enum(['db.t3.micro', 'db.t3.small', 'db.t3.medium'], { error: 'Choose a size from the list' }).optional().describe('Instance size'),
    MultiAZ: z.boolean({ error: 'Choose on or off' }).optional().describe('Multi-AZ standby'),
    BackupRetentionPeriod: z.number().int('Use a whole number of days').min(0, 'Backup retention cannot be negative').max(35, 'Backups can be kept for at most 35 days').optional().describe('Backup retention (days)'),
  }),
};

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const currentConfig = (e: Entity): Record<string, unknown> => ({ ...((e.props['config'] ?? {}) as Record<string, unknown>) });

/** Why these changes cannot be made to this entity, or null. */
export function updateProblem(e: Entity, changes: Record<string, unknown>): string | null {
  const cfn = cfnTypeOf(e);
  const schema = UPDATE_SCHEMAS[cfn];
  const def = typeDef(cfn);
  if (!schema || !def) return `${nameOf(e)} (${def?.name ?? cfn}) has no settings that can be changed here`;
  const allowed = def.updatableProps;
  const unknown = Object.keys(changes).filter((k) => !allowed.includes(k) || !(k in schema.shape));
  if (unknown.length) return `${unknown.join(', ')} cannot be changed on a ${def.name.toLowerCase()}`;
  const parsed = schema.safeParse(changes);
  if (!parsed.success) return issueText(parsed.error);
  const cfg = currentConfig(e);
  const changed = Object.entries(parsed.data).filter(([k, v]) => v !== undefined && !sameValue(cfg[k], v));
  if (!changed.length) return 'Nothing to change: choose a different value';
  if (cfn === ASG_TYPE) {
    const b = asgBounds(e);
    const min = (changes['MinSize'] as number | undefined) ?? b.min;
    const max = (changes['MaxSize'] as number | undefined) ?? b.max;
    if (min > max) return `the minimum size ${min} cannot be larger than the maximum size ${max}`;
  }
  return null;
}

const UpdateArgsSchema = z.object({ changes: z.record(z.string(), z.unknown()).describe('Settings to change') });
const updatable = (e: Entity): true | string => (UPDATE_SCHEMAS[cfnTypeOf(e)] ? true : `${nameOf(e)} has no settings that can be changed here`);

const updateResource = defineCapability<z.infer<typeof UpdateArgsSchema>>({
  id: 'update-resource',
  label: 'Change settings',
  selection: { min: 1, max: 1, each: (e) => updatable(e) },
  argsSchema: UpdateArgsSchema,
  source: SIMULATED,
  prerequisites: [{ id: 'update-is-valid', check: ({ args, command, view }) => updateProblem(view.entity(command.entityIds[0] ?? '')!, (args as { changes: Record<string, unknown> }).changes) ?? true }],
  execute: (ctx) => {
    const e = ctx.view.entity(ctx.command.entityIds[0]!)!;
    const cfn = cfnTypeOf(e);
    const op = typeDef(cfn)?.operations.some((o) => o.id === 'update-configuration') ? 'update-configuration' : 'update';
    return operate(ctx, [{ operation: op, cfnType: cfn, entityId: e.id, args: { ...ctx.args.changes }, commandId: ctx.commandId }]);
  },
});

const AddTagArgsSchema = z.object({
  key: z.string().min(1, 'Enter a tag key').max(128, 'A tag key has at most 128 characters').describe('Tag key'),
  value: z.string().max(256, 'A tag value has at most 256 characters').default('').describe('Tag value'),
});
const taggableType = (e: Entity): true | string => (typeDef(cfnTypeOf(e))?.updatableProps.some((p) => p === 'Tags' || p === 'HostedZoneTags') ? true : `${nameOf(e)} cannot be tagged`);
/** Add or replace one tag on every selected resource: valid for any mix of types that all take tags. */
const addTag = defineCapability<z.infer<typeof AddTagArgsSchema>>({
  id: 'add-tag',
  label: 'Add tag',
  selection: { min: 1, each: (e) => taggableType(e) },
  argsSchema: AddTagArgsSchema,
  source: SIMULATED,
  execute: (ctx) =>
    operate(
      ctx,
      ctx.command.entityIds.map((id) => {
        const e = ctx.view.entity(id)!;
        const tags = { ...((e.props['tags'] ?? {}) as Record<string, string>), [ctx.args.key]: ctx.args.value };
        return { operation: 'update', cfnType: cfnTypeOf(e), entityId: id, args: { Tags: tagList(tags) }, commandId: ctx.commandId };
      }),
    ),
});

// ------------------------------------------------------------------ lifecycle verbs
const instanceVerb = (id: 'start' | 'stop', label: string, okFrom: (l: string) => boolean, why: (e: Entity) => string) =>
  defineCapability({
    id: `${id}-instance`,
    label,
    icon: 'aws:ec2:world',
    selection: { archetypes: archetypesOf(INSTANCE_TYPE), min: 1, each: (e) => (okFrom(lifecycleOf(e)) ? true : why(e)) },
    argsSchema: z.object({}).default({}),
    source: SIMULATED,
    execute: (ctx) => operate(ctx, ctx.command.entityIds.map((entityId) => ({ operation: id, cfnType: INSTANCE_TYPE, entityId, args: {}, commandId: ctx.commandId }))),
  });
const stopInstance = instanceVerb('stop', 'Stop instance', (l) => l === 'available', (e) => `${nameOf(e)} is ${lifecycleOf(e)}: only a running instance can be stopped`);
const startInstance = instanceVerb('start', 'Start instance', (l) => l === 'stopped', (e) => `${nameOf(e)} is ${lifecycleOf(e)}: only a stopped instance can be started`);

const reclassifyObject = defineCapability<MoveObject>({
  id: 'reclassify-object',
  label: 'Move one simulated object',
  card: false,
  selection: { archetypes: archetypesOf(BUCKET_TYPE), min: 1, max: 1, each: (e) => lifecycleOf(e) === 'available' || 'Wait until the bucket is available.' },
  argsSchema: MoveObjectSchema,
  source: SIMULATED,
  prerequisites: [{
    id: 'sandbox-object-inventory',
    check: ({ view, command, args }) => {
      if (selectMode(view) !== 'sandbox') return 'Object reclassification is available in Sandbox.';
      return moveProblem(storageCountsOf(view.entity(first(command.entityIds))?.props ?? {}), args as MoveObject) ?? true;
    },
  }],
  execute: (ctx) => ({ jobs: [moveObjectJob(ctx.view, first(ctx.command.entityIds), ctx.args, ctx.derive('object-storage'))] }),
});

const InvokeArgsSchema = z.object({ payload: z.string().max(4096, 'The test event is at most 4096 characters').default('{}').describe('Test event (JSON)') });
const invokeLambda = defineCapability<z.infer<typeof InvokeArgsSchema>>({
  id: 'invoke-lambda',
  label: 'Test invoke',
  icon: 'aws:lambda:world',
  selection: { archetypes: archetypesOf(LAMBDA_TYPE), min: 1, max: 1, each: (e) => (lifecycleOf(e) === 'available' ? true : `${nameOf(e)} is ${lifecycleOf(e)}: it can be invoked once it is available`) },
  argsSchema: InvokeArgsSchema,
  prerequisites: [
    {
      id: 'event-is-json',
      check: ({ args }) => {
        try {
          JSON.parse((args as { payload: string }).payload);
          return true;
        } catch {
          return 'The test event must be valid JSON, for example {"key": "value"}';
        }
      },
    },
  ],
  source: SIMULATED,
  execute: (ctx) => operate(ctx, [{ operation: 'invoke', cfnType: LAMBDA_TYPE, entityId: ctx.command.entityIds[0]!, args: { payload: ctx.args.payload }, commandId: ctx.commandId }]),
});

// ------------------------------------------------------------------ connect verbs
const pairOf = (view: StateView, ids: readonly string[], a: string[], b: string[]): { a?: Entity; b?: Entity } => {
  const es = ids.map((i) => view.entity(i)).filter((e): e is Entity => !!e);
  return { a: es.find((e) => typeIs(e, ...a)), b: es.find((e) => typeIs(e, ...b)) };
};

const ConnectTriggerArgsSchema = z.object({ bucket: z.string().optional(), function: z.string().optional() }).default({});
type ConnectTriggerArgs = z.infer<typeof ConnectTriggerArgsSchema>;
/** Send the events of an S3 bucket to a Lambda function: S3 event notification, edge `triggers`, layer invocation. */
const connectS3Trigger = defineCapability<ConnectTriggerArgs>({
  id: 'connect-s3-trigger',
  label: 'Connect bucket to function',
  selection: { archetypes: archetypesOf(BUCKET_TYPE, LAMBDA_TYPE), min: 2, max: 2 },
  argsSchema: ConnectTriggerArgsSchema,
  resolveArgs: ({ entityIds, view }) => {
    const p = pairOf(view, entityIds, [BUCKET_TYPE], [LAMBDA_TYPE]);
    return { ...(p.a ? { bucket: p.a.id } : {}), ...(p.b ? { function: p.b.id } : {}) };
  },
  prerequisites: [
    {
      id: 'bucket-and-function',
      check: ({ args, view }) => {
        const { bucket, function: fn } = args as ConnectTriggerArgs;
        const b = bucket ? view.entity(bucket) : undefined;
        const f = fn ? view.entity(fn) : undefined;
        if (!b || !f) return 'Select one S3 bucket and one Lambda function';
        if (view.edges({ type: 'triggers', from: b.id, to: f.id }).length) return `${nameOf(b)} already sends events to ${nameOf(f)}`;
        const rb = b.props['region'];
        const rf = f.props['region'];
        if (typeof rb === 'string' && typeof rf === 'string' && rb !== rf) return `An S3 event notification can only reach a function in the bucket's own region (${rb}), and ${nameOf(f)} is in ${rf}`;
        return true;
      },
    },
  ],
  source: SIMULATED,
  execute: (ctx) => {
    const { bucket, function: fn } = ctx.args as { bucket: string; function: string };
    return operate(ctx, [{ operation: 'connect-trigger', cfnType: BUCKET_TYPE, entityId: bucket, args: { bucket, function: fn }, commandId: ctx.commandId }]);
  },
});

const RegisterTargetArgsSchema = z.object({ targetGroup: z.string().optional(), instance: z.string().optional() }).default({});
type RegisterTargetArgs = z.infer<typeof RegisterTargetArgsSchema>;
/** Register an instance with a target group so the load balancer routes traffic to it. */
const registerTarget = defineCapability<RegisterTargetArgs>({
  id: 'register-target',
  label: 'Register instance with target group',
  selection: { archetypes: archetypesOf(TARGET_GROUP_TYPE, INSTANCE_TYPE), min: 2, max: 2 },
  argsSchema: RegisterTargetArgsSchema,
  resolveArgs: ({ entityIds, view }) => {
    const p = pairOf(view, entityIds, [TARGET_GROUP_TYPE], [INSTANCE_TYPE]);
    return { ...(p.a ? { targetGroup: p.a.id } : {}), ...(p.b ? { instance: p.b.id } : {}) };
  },
  prerequisites: [
    {
      id: 'target-group-and-instance',
      check: ({ args, view }) => {
        const { targetGroup, instance } = args as RegisterTargetArgs;
        const g = targetGroup ? view.entity(targetGroup) : undefined;
        const i = instance ? view.entity(instance) : undefined;
        if (!g || !i) return 'Select one target group and one EC2 instance';
        if (view.edges({ type: 'routes-to', from: g.id, to: i.id }).length) return `${nameOf(g)} already routes traffic to ${nameOf(i)}`;
        return true;
      },
    },
  ],
  source: SIMULATED,
  execute: (ctx) => {
    const { targetGroup, instance } = ctx.args as { targetGroup: string; instance: string };
    return operate(ctx, [{ operation: 'register-targets', cfnType: TARGET_GROUP_TYPE, entityId: targetGroup, args: { targetGroup, instance }, commandId: ctx.commandId }]);
  },
});

// ------------------------------------------------------------------ the sandbox agent
export const COST_AGENT = 'cost-optimizer';
const IDLE_BELOW = 0.05;

/** `dev` instances that are running and almost idle: what the cost agent would stop. */
export function idleDevInstances(view: StateView): Entity[] {
  return view
    .entities({ domain: DOMAIN })
    .filter((e) => typeIs(e, INSTANCE_TYPE) && lifecycleOf(e) === 'available')
    .filter((e) => (e.props['environment'] ?? (e.props['tags'] as Record<string, string> | undefined)?.['Environment']) === 'dev')
    .filter((e) => typeof e.props['utilization'] === 'number' && (e.props['utilization'] as number) < IDLE_BELOW)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * A sandbox agent. It proposes a change set that stops the idle `dev` instances and marks them (`props.agent`) so the person can
 * see and filter what it touched. It waits like any change set: a person approves it, or rejects it.
 */
const agentProposeSavings = defineCapability({
  id: 'agent-propose-savings',
  label: 'Ask the cost agent for savings',
  argsSchema: z.object({}).default({}),
  source: SIMULATED,
  prerequisites: [
    {
      id: 'agents-run-in-the-sandbox',
      check: ({ view }) => {
        if (selectMode(view) !== 'sandbox') return 'The cost agent runs in the sandbox only: switch to Sandbox mode';
        return idleDevInstances(view).length ? true : 'The cost agent found no idle dev instances: nothing to propose';
      },
    },
  ],
  execute: (ctx) => {
    const idle = idleDevInstances(ctx.view);
    const specs = idle.map((e) => ({ operation: 'stop', cfnType: INSTANCE_TYPE, entityId: e.id, args: {}, commandId: ctx.commandId }));
    const plan = planOf(ctx.view, specs, `agent:${COST_AGENT}`, ctx.derive);
    return proposalResult(plan, idle.map((e) => ({ kind: 'entity.updated' as const, entityId: e.id, props: { agent: COST_AGENT } })));
  },
});

// ------------------------------------------------------------------ registration
export const worldCapabilities = [
  setMode,
  setModeLive,
  proposeChange,
  approveChangeSet,
  approveCapacityChangeSet,
  rejectChangeSet,
  discardChangeSet,
  discoverAccount,
  createResource,
  updateResource,
  addTag,
  startInstance,
  stopInstance,
  invokeLambda,
  reclassifyObject,
  connectS3Trigger,
  registerTarget,
  agentProposeSavings,
].map((c) => (IRREVERSIBLE_NOTE[c.id] ? { ...c, irreversible: IRREVERSIBLE_NOTE[c.id] } : c));
