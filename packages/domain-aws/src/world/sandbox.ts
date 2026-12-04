/**
 * Local simulator backend of the AWS world (stage 2, WORLD-A). Every function is pure: no clock, no Math.random, no module state.
 *
 * A capability asks (`sandboxJob`, `discoverJob`); the job goes to the `aws-sim-world` adapter, which answers with observations; the
 * observation kinds project them (see observationKinds.ts). Operations are asynchronous the way AWS's are: a create answers with the
 * resource in `creating`, and each simulator step (`advanceWorld`) moves it one lifecycle step on, until the job that started it settles.
 *
 * shortcut: the account is a fixed inventory (sandboxAccount.ts). What a session did to a resource wins over a later discovery of it,
 * and a resource the session deleted stays deleted; there is no account state outside the journal. Upgrade when the Live backend can list.
 */
import type { AdapterRegistration, Entity, Observation, ObservationKindRegistration, StateView } from '@directorcraft/core';
import { DOMAIN, GLOBAL_REGION, ID, KIND, OP, SANDBOX_ACCOUNT_ID, SRC, WORLD_OPS, entityIdOf } from '../ids';
import { ontologyTypeOf, typeDef } from '../ontology';
import { DB_MONTHLY_USD, INSTANCE_MONTHLY_USD, PRIMARY_REGION, functionArn, roleArn, sandboxInventory, sandboxRegions } from './sandboxAccount';
import type { Health, Lifecycle, ResourceRecord } from './contract';
import { containerForRecord, freeSlot, previewPlacement } from './layout';
import { worldKinds, type Step } from './observationKinds';
import { same } from './props';
import { storageCountsOf, type MoveObject } from '../s3Storage';
import { awsId, stableUnit } from './stable';

export interface OpSpec {
  readonly operation: string;
  readonly cfnType: string;
  readonly entityId?: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly commandId: string;
}
/** Same shape as a job request in a capability's `execute` result. */
export interface JobSpec {
  readonly adapter: string;
  readonly operation: string;
  readonly input: Readonly<Record<string, unknown>>;
}

export const worldObservationKinds: ObservationKindRegistration[] = [...worldKinds];

// ------------------------------------------------------------------ sequence numbers
/** Next sequence number of the world source. A command that submits several jobs gives each its `index` so their observations stay in order. */
const nextSeq = (view: StateView): number => (view.state.ledger.lastSeq[SRC.discovery] ?? -1) + 1;
const obs = (view: StateView, kind: string, payload: unknown, eventId: string, offset = 0): Observation => ({ source: SRC.discovery, eventId, seq: nextSeq(view) + offset, kind, payload });
const worldJob = (observation: Observation): JobSpec => ({ adapter: SRC.world, operation: OP.world, input: { observation } });
/** A job the simulator refuses at once, with the reason AWS would give. It still appears in the Queue as failed. */
const refused = (reason: string): JobSpec => ({ adapter: SRC.world, operation: OP.world, input: { fail: reason } });

// ------------------------------------------------------------------ discovery
/** Entity ids a discovery already listed that are no longer in the world: deleted or terminated since, so a new discovery must not bring them back. */
function forgotten(view: StateView): string[] {
  const known = (view.entity(ID.region)?.props['known'] as string[] | undefined) ?? [];
  return known.filter((id) => !view.entity(id));
}

export function moveObjectJob(view: StateView, entityId: string, move: MoveObject, eventId: string): JobSpec {
  return worldJob(obs(view, KIND.objectReclassified, { entityId, ...move }, eventId));
}

export function discoverJob(view: StateView, scope: { regions?: string[] }, derive: (s: string) => string): JobSpec {
  const regions = scope.regions?.length ? [...new Set(scope.regions)].sort() : [...sandboxRegions, GLOBAL_REGION];
  return { adapter: SRC.world, operation: OP.discover, input: { account: SANDBOX_ACCOUNT_ID, regions, skip: forgotten(view), seq: nextSeq(view), prefix: derive('discover') } };
}

/** The observations a discovery answers with: one per resource, then the reconciliation. Pure function of the job input. */
export function discoveryObservations(input: { account: string; regions: readonly string[]; skip: readonly string[]; seq: number; prefix: string }): Observation[] {
  const skip = new Set(input.skip);
  const regions = new Set(input.regions);
  const records = sandboxInventory().filter((r) => r.account === input.account && regions.has(r.region) && !skip.has(entityIdOf(r)));
  const out: Observation[] = records.map((r, i) => ({ source: SRC.discovery, eventId: `${input.prefix}:${i}`, seq: input.seq + i, kind: KIND.discovered, payload: r }));
  out.push({ source: SRC.discovery, eventId: `${input.prefix}:reconciled`, seq: input.seq + records.length, kind: KIND.reconciled, payload: { scope: { account: input.account, regions: [...regions].sort() }, seen: records.map(entityIdOf) } });
  return out;
}

// ------------------------------------------------------------------ lookups
const subnetOf = (view: StateView, v: unknown): Entity | undefined => {
  if (typeof v !== 'string') return undefined;
  return view.entities({ domain: DOMAIN }).find((e) => (e.id === v || e.props['resourceId'] === v) && ontologyTypeOf(e.archetype) === 'AWS::EC2::Subnet');
};
const byResource = (view: StateView, cfnType: string, v: unknown): Entity | undefined =>
  typeof v === 'string' ? view.entities({ domain: DOMAIN }).find((e) => ontologyTypeOf(e.archetype) === cfnType && (e.id === v || e.props['resourceId'] === v || e.label === v)) : undefined;
const cfnOf = (e: Entity): string => (typeof e.props['cfnType'] === 'string' ? (e.props['cfnType'] as string) : ontologyTypeOf(e.archetype));
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** Tags from an operation's arguments: a `tags` map, or CloudFormation's `Tags` list of {Key, Value}. */
const tagsOf = (args: Readonly<Record<string, unknown>>, name: string): Record<string, string> => {
  const out: Record<string, string> = { Name: name };
  const map = args['tags'];
  if (map && typeof map === 'object' && !Array.isArray(map)) for (const [k, v] of Object.entries(map)) out[k] = String(v);
  const list = args['Tags'];
  if (Array.isArray(list)) for (const t of list as { Key?: unknown; Value?: unknown }[]) if (typeof t?.Key === 'string') out[t.Key] = String(t.Value ?? '');
  return out;
};
/** The arguments of an operation, flat: the CloudFormation-shaped `config` a capability sends beside its own fields is merged in. */
const flat = (args: Readonly<Record<string, unknown>>): Record<string, unknown> => ({ ...args, ...((args['config'] as Record<string, unknown> | undefined) ?? {}) });

// ------------------------------------------------------------------ create
interface Made {
  readonly record: ResourceRecord;
  readonly steps: Step[];
  readonly failure?: string;
}
const AVAILABLE: Step = { lifecycle: 'available', health: 'healthy' };

/** Why a function cannot be created or updated with this role: the role must exist and be assumable by Lambda. */
const roleProblem = (view: StateView, role: unknown): string | undefined => {
  const name = typeof role === 'string' ? role.split('/').at(-1) : undefined;
  return name && byResource(view, 'AWS::IAM::Role', name) ? undefined : 'The role defined for the function cannot be assumed by Lambda.';
};

function make(view: StateView, op: OpSpec): Made | string {
  const t = typeDef(op.cfnType);
  if (!t) return `The sandbox does not know the resource type ${op.cfnType}`;
  const a = flat(op.args);
  const ident = t.identifier[0] ?? 'Name';
  const given = str(op.args['name']);
  // Where it goes: the container ids the capability found under the placement point, else what the configuration names.
  const cont = (op.args['container'] ?? {}) as { region?: string; subnet?: string };
  const sn = subnetOf(view, a['SubnetId'] ?? cont.subnet ?? (Array.isArray(a['VPCZoneIdentifier']) ? a['VPCZoneIdentifier'][0] : undefined) ?? (a['VpcConfig'] as { SubnetIds?: unknown[] } | undefined)?.SubnetIds?.[0]);
  const regionEntity = cont.region ? view.entity(cont.region) : undefined;
  const region = (regionEntity ? str(regionEntity.props['region']) : undefined) ?? str(a['region']) ?? (sn ? String(sn.props['region']) : undefined) ?? PRIMARY_REGION;
  const sgIds = Array.isArray(a['SecurityGroupIds']) ? (a['SecurityGroupIds'] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  const base = { account: SANDBOX_ACCOUNT_ID, region: t.scope === 'global' ? GLOBAL_REGION : region, lifecycle: 'creating' as Lifecycle, health: 'unknown' as Health, exposure: 'private' as const, findings: 0, x: num(a['x']), y: num(a['y']) };
  const rec = (r: Partial<ResourceRecord> & Pick<ResourceRecord, 'resourceId' | 'name' | 'config'>): ResourceRecord => {
    const { x, y, ...b } = base;
    return { cfnType: op.cfnType, relations: [], tags: tagsOf(a, r.name), ...b, ...(x !== undefined && y !== undefined ? { x, y } : {}), ...r } as ResourceRecord;
  };
  const rels = (extra: ResourceRecord['relations']) => extra;
  const regionRel = t.scope === 'region' && !t.pseudo ? [{ type: 'in', to: region, toCfnType: 'AWS::Region' }] : [];
  const sgRels = sgIds.map((s) => ({ type: 'secured-by', to: s, toCfnType: 'AWS::EC2::SecurityGroup' }));

  switch (op.cfnType) {
    case 'AWS::EC2::Instance': {
      const type = str(a['InstanceType']) ?? 't3.micro';
      const id = awsId('i', op.commandId);
      const name = given ?? tagsOf(a, '')['Name'] ?? id;
      if (!sn) return 'An instance runs in a subnet: choose the subnet to launch it in.';
      const failure = /^(p4|p5|u-|x2)/.test(type) ? `InsufficientInstanceCapacity: We currently do not have sufficient ${type} capacity in the Availability Zone you requested.` : undefined;
      return {
        record: rec({ resourceId: id, name, monthlyCostUsd: INSTANCE_MONTHLY_USD[type] ?? 70, utilization: 0, config: { InstanceType: type, ImageId: str(a['ImageId']) ?? '', SubnetId: String(sn.props['resourceId']), SecurityGroupIds: sgIds, AvailabilityZone: String((sn.props['config'] as { AvailabilityZone?: unknown } | undefined)?.AvailabilityZone ?? `${region}a`) }, relations: rels([{ type: 'placed-in', to: String(sn.props['resourceId']), toCfnType: 'AWS::EC2::Subnet' }, ...sgRels]) }),
        steps: failure ? [{ lifecycle: 'failed', health: 'critical' }] : [AVAILABLE],
        ...(failure ? { failure } : {}),
      };
    }
    case 'AWS::Lambda::Function': {
      const name = str(a['FunctionName']) ?? given;
      if (!name) return 'A function needs a name.';
      const mem = num(a['MemorySize']) ?? 128;
      const vpc = a['VpcConfig'] as { SubnetIds?: unknown[]; SecurityGroupIds?: unknown[] } | undefined;
      const subnets = (vpc?.SubnetIds ?? []).filter((x): x is string => typeof x === 'string');
      const sg = (vpc?.SecurityGroupIds ?? []).filter((x): x is string => typeof x === 'string');
      const problem = roleProblem(view, a['Role']);
      const roleName = str(a['Role'])?.split('/').at(-1);
      return {
        record: rec({
          resourceId: name, name, arn: functionArn(region, name), lifecycle: 'pending', monthlyCostUsd: Math.round((mem / 128) * 30) / 100, utilization: 0,
          config: { FunctionName: name, Runtime: str(a['Runtime']) ?? 'python3.12', Handler: str(a['Handler']) ?? 'index.handler', MemorySize: mem, Timeout: num(a['Timeout']) ?? 3, Role: str(a['Role']) ?? roleArn(''), Description: str(a['Description']) ?? '', Environment: a['Environment'] ?? { Variables: {} }, ...(vpc ? { VpcConfig: vpc } : {}) },
          relations: rels([...regionRel, ...(problem || !roleName ? [] : [{ type: 'assumes', to: roleName, toCfnType: 'AWS::IAM::Role' }]), ...subnets.map((s) => ({ type: 'attached-to', to: s, toCfnType: 'AWS::EC2::Subnet' })), ...sg.map((s) => ({ type: 'secured-by', to: s, toCfnType: 'AWS::EC2::SecurityGroup' }))]),
        }),
        steps: problem ? [{ lifecycle: 'failed', health: 'critical' }] : [AVAILABLE],
        ...(problem ? { failure: problem } : {}),
      };
    }
    case 'AWS::S3::Bucket': {
      const name = str(a['BucketName']) ?? given;
      if (!name) return 'A bucket needs a name.';
      // Bucket names are unique across all of AWS, so a name in use in any region is taken.
      if (view.entities({ domain: DOMAIN }).some((e) => cfnOf(e) === op.cfnType && e.props['resourceId'] === name)) return `BucketAlreadyOwnedByYou: Your previous request to create the named bucket succeeded and you already own it (${name}).`;
      return { record: rec({ resourceId: name, name, monthlyCostUsd: t.cost.defaultMonthlyUsd, utilization: 0, objectStorageClasses: {}, config: { BucketName: name, VersioningConfiguration: a['VersioningConfiguration'] ?? { Status: 'Suspended' }, BucketEncryption: a['BucketEncryption'] ?? { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] } }, relations: rels(regionRel) }), steps: [AVAILABLE] };
    }
    case 'AWS::RDS::DBInstance': {
      const name = str(a['DBInstanceIdentifier']) ?? given;
      if (!name) return 'A database needs an identifier.';
      if (!sn) return 'A DB instance lives in a private subnet: choose the subnet.';
      const cls = str(a['DBInstanceClass']) ?? 'db.t3.micro';
      const multi = a['MultiAZ'] === true;
      return {
        record: rec({ resourceId: name, name, monthlyCostUsd: Math.round((DB_MONTHLY_USD[cls] ?? 124.83) * (multi ? 2 : 1) * 100) / 100, utilization: 0, config: { Engine: str(a['Engine']) ?? 'postgres', DBInstanceClass: cls, MultiAZ: multi, BackupRetentionPeriod: num(a['BackupRetentionPeriod']) ?? 7, AllocatedStorage: num(a['AllocatedStorage']) ?? 20 }, relations: rels([{ type: 'placed-in', to: String(sn.props['resourceId']), toCfnType: 'AWS::EC2::Subnet' }, ...sgRels]) }),
        steps: [{ lifecycle: 'creating', health: 'warning' }, AVAILABLE],
      };
    }
    case 'AWS::AutoScaling::AutoScalingGroup': {
      const name = str(a['AutoScalingGroupName']) ?? given;
      if (!name) return 'A group needs a name.';
      const lt = byResource(view, 'AWS::EC2::LaunchTemplate', (a['LaunchTemplate'] as { LaunchTemplateId?: unknown } | undefined)?.LaunchTemplateId);
      const zones = (Array.isArray(a['VPCZoneIdentifier']) ? (a['VPCZoneIdentifier'] as unknown[]) : []).flatMap((s) => { const e = subnetOf(view, s); return e ? [e] : []; });
      return {
        record: rec({ resourceId: name, name, monthlyCostUsd: 0, config: { AutoScalingGroupName: name, MinSize: num(a['MinSize']) ?? 0, MaxSize: num(a['MaxSize']) ?? 1, DesiredCapacity: num(a['DesiredCapacity']) ?? 0 }, relations: rels([...(lt ? [{ type: 'launched-from', to: String(lt.props['resourceId']), toCfnType: 'AWS::EC2::LaunchTemplate' }] : []), ...zones.map((z) => ({ type: 'placed-in', to: String(z.props['resourceId']), toCfnType: 'AWS::EC2::Subnet' }))]) }),
        steps: [AVAILABLE],
      };
    }
    default: {
      const rid = str(a[ident]) ?? given ?? awsId('res', op.commandId);
      const name = given ?? rid;
      const cost = t.cost.defaultMonthlyUsd;
      return { record: rec({ resourceId: rid, name, monthlyCostUsd: cost, config: { ...a }, relations: rels(regionRel) }), steps: [AVAILABLE] };
    }
  }
}

function createJob(view: StateView, op: OpSpec, derive: (s: string) => string, index: number): JobSpec {
  const made = make(view, op);
  if (typeof made === 'string') return refused(made);
  const id = entityIdOf(made.record);
  if (view.entity(id)) return refused(`${typeDef(op.cfnType)?.name ?? op.cfnType} "${made.record.name}" already exists.`);
  // Where it stands: the point the person chose when it is valid, otherwise the first free slot of its container.
  let record = made.record;
  if (record.x === undefined || record.y === undefined) {
    const slot = freeSlot(view, containerForRecord(view, record), record.cfnType);
    if (slot) record = { ...record, x: slot.x, y: slot.y };
  } else if (!previewPlacement(view, record.cfnType, { x: record.x, y: record.y }).valid) {
    const { x: _x, y: _y, ...rest } = record;
    const slot = freeSlot(view, containerForRecord(view, rest), rest.cfnType);
    record = slot ? { ...rest, x: slot.x, y: slot.y } : rest;
  }
  return worldJob(obs(view, KIND.created, { record, commandId: op.commandId, job: `${op.commandId}#job${index}`, steps: made.steps, ...(made.failure ? { failure: made.failure } : {}) }, derive(`world${index}`), index));
}

// ------------------------------------------------------------------ the other operations
function updateJob(view: StateView, op: OpSpec, derive: (s: string) => string, index: number): JobSpec {
  const ent = op.entityId ? view.entity(op.entityId) : undefined;
  if (!ent) return refused('The resource no longer exists.');
  const cfn = cfnOf(ent);
  const updatable = new Set(typeDef(cfn)?.updatableProps ?? []);
  const cur = (ent.props['config'] ?? {}) as Record<string, unknown>;
  const changed: Record<string, unknown> = {};
  const wanted = ((op.args['changes'] as Record<string, unknown> | undefined) ?? op.args) as Record<string, unknown>;
  for (const [k, v] of Object.entries(wanted)) {
    // Desired capacity of a group is a fleet operation (set-desired-capacity), never a property edit.
    if (v !== undefined && updatable.has(k) && !(cfn === 'AWS::AutoScaling::AutoScalingGroup' && k === 'DesiredCapacity') && !same(cur[k], v)) changed[k] = v;
  }
  if (!Object.keys(changed).length) return refused('Nothing to change: these settings already have the values you asked for.');
  if (cfn === 'AWS::Lambda::Function' && 'Role' in changed) {
    const problem = roleProblem(view, changed['Role']);
    if (problem) return refused(problem);
  }
  const lc = ent.props['lifecycle'];
  if (lc === 'deleting' || lc === 'pending' || lc === 'creating' || lc === 'updating') return refused(`ResourceConflictException: the resource is ${String(lc)}; wait until it is available.`);
  return worldJob(obs(view, KIND.configured, { entityId: ent.id, props: changed, job: `${op.commandId}#job${index}`, lifecycle: 'updating', steps: [AVAILABLE] }, derive(`world${index}`), index));
}

function deleteJob(view: StateView, op: OpSpec, derive: (s: string) => string, index: number): JobSpec {
  const job = `${op.commandId}#job${index}`;
  const ent = op.entityId ? view.entity(op.entityId) : undefined;
  // A resource that is already gone is a no-op that confirms; deleting twice is harmless.
  if (!ent) return worldJob(obs(view, KIND.lifecycle, { entityId: op.entityId ?? 'absent', lifecycle: 'deleted', job }, derive(`world${index}`), index));
  if (ent.props['lifecycle'] === 'deleting') return refused('The resource is already being deleted.');
  const cfn = cfnOf(ent);
  const counts = storageCountsOf(ent.props);
  const objects = counts ? Object.values(counts).some((n) => n > 0) : typeof ent.props['utilization'] === 'number' && (ent.props['utilization'] as number) > 0;
  // S3 refuses to delete a bucket that still holds objects; it goes back to available and the job fails.
  if (cfn === 'AWS::S3::Bucket' && objects) {
    return worldJob(obs(view, KIND.lifecycle, { entityId: ent.id, lifecycle: 'deleting', job, steps: [{ lifecycle: 'available', health: 'healthy' }], failure: 'BucketNotEmpty: The bucket you tried to delete is not empty. Empty it first; objects are not removed for you.' }, derive(`world${index}`), index));
  }
  return worldJob(obs(view, KIND.lifecycle, { entityId: ent.id, lifecycle: 'deleting', job, steps: [{ lifecycle: 'deleted' }] }, derive(`world${index}`), index));
}

function powerJob(view: StateView, op: OpSpec, derive: (s: string) => string, index: number, to: 'start' | 'stop'): JobSpec {
  const ent = op.entityId ? view.entity(op.entityId) : undefined;
  if (!ent) return refused('The instance no longer exists.');
  const lc = ent.props['lifecycle'];
  const job = `${op.commandId}#job${index}`;
  if (to === 'stop') {
    if (lc !== 'available' && lc !== 'degraded') return refused(`IncorrectInstanceState: the instance is ${String(lc)}, not running.`);
    return worldJob(obs(view, KIND.lifecycle, { entityId: ent.id, lifecycle: 'stopping', health: 'unknown', job, steps: [{ lifecycle: 'stopped', health: 'unknown' }] }, derive(`world${index}`), index));
  }
  if (lc !== 'stopped') return refused(`IncorrectInstanceState: the instance is ${String(lc)}, not stopped.`);
  return worldJob(obs(view, KIND.lifecycle, { entityId: ent.id, lifecycle: 'pending', health: 'unknown', job, steps: [AVAILABLE] }, derive(`world${index}`), index));
}

function invokeJob(view: StateView, op: OpSpec, derive: (s: string) => string, index: number): JobSpec {
  const ent = op.entityId ? view.entity(op.entityId) : undefined;
  if (!ent) return refused('ResourceNotFoundException: the function no longer exists.');
  const job = `${op.commandId}#job${index}`;
  const requestId = `${stableHex8(op.commandId)}-${stableHex8(ent.id)}`;
  const lc = ent.props['lifecycle'];
  const cfg = (ent.props['config'] ?? {}) as { MemorySize?: number; Timeout?: number; StateReason?: string };
  const memoryMb = cfg.MemorySize ?? 128;
  const failure = lc === 'failed' ? `Function is in Failed state: ${cfg.StateReason ?? 'it cannot run'}` : lc === 'pending' || lc === 'creating' ? 'ResourceConflictException: The function is currently in the following state: Pending' : undefined;
  const durationMs = 20 + Math.floor(stableUnit(`${op.commandId}|${ent.id}`) * 180);
  const payload = { entityId: ent.id, job, requestId, statusCode: failure ? 500 : 200, durationMs: failure ? 0 : durationMs, billedMs: failure ? 0 : durationMs + 1, memoryMb, ...(failure ? { error: failure } : {}) };
  return worldJob(obs(view, KIND.invoked, payload, derive(`world${index}`), index));
}
const stableHex8 = (s: string): string => awsId('r', s).slice(2, 10);

function connectJob(view: StateView, op: OpSpec, derive: (s: string) => string, index: number, kind: 's3-trigger' | 'target'): JobSpec {
  const job = `${op.commandId}#job${index}`;
  const a = op.args;
  const [fromId, toId] = kind === 's3-trigger' ? [str(a['bucket']) ?? op.entityId, str(a['function'])] : [str(a['targetGroup']) ?? op.entityId, str(a['instance'])];
  const from = fromId ? view.entity(fromId) : undefined;
  const to = toId ? view.entity(toId) : undefined;
  if (!from || !to) return refused('One end of the connection no longer exists.');
  // S3 delivers events only to a function in the same region; a target group registers instances of its own VPC's region.
  if (from.props['region'] !== to.props['region']) return refused(`${kind === 's3-trigger' ? 'The bucket and the function must be in the same region' : 'The target group and the instance must be in the same region'} (${String(from.props['region'])} and ${String(to.props['region'])}).`);
  return worldJob(obs(view, KIND.connected, { type: kind === 's3-trigger' ? 'triggers' : 'routes-to', from: from.id, to: to.id, job }, derive(`world${index}`), index));
}

/**
 * The job for one operation, with its first observation attached. `index` is the position of the job in its command's job list (a change set
 * submits one per item): it keeps the observations of one command in sequence order and makes the job id the observation names.
 * Unknown operations and refusals AWS would give become a failed job with the reason, never an exception.
 */
export function sandboxJob(view: StateView, op: OpSpec, derive: (s: string) => string, index = 0): JobSpec {
  switch (op.operation) {
    case 'create':
      return createJob(view, op, derive, index);
    case 'update':
    case 'update-configuration':
      return updateJob(view, op, derive, index);
    case 'delete':
      return deleteJob(view, op, derive, index);
    case 'start':
    case 'start-instance':
      return powerJob(view, op, derive, index, 'start');
    case 'stop':
    case 'stop-instance':
      return powerJob(view, op, derive, index, 'stop');
    case 'invoke':
    case 'invoke-lambda':
      return invokeJob(view, op, derive, index);
    case 'connect-trigger':
    case 'connect-s3-trigger':
      return connectJob(view, op, derive, index, 's3-trigger');
    case 'register-target':
    case 'register-targets':
      return connectJob(view, op, derive, index, 'target');
    default:
      return refused(`The sandbox does not simulate "${op.operation}" on ${op.cfnType}.`);
  }
}

// ------------------------------------------------------------------ the simulator clock
const pendingOf = (e: Entity): { job?: string; steps: Step[]; failure?: string } | undefined => {
  const p = e.props['pending'] as { job?: string; steps?: Step[]; failure?: string } | null | undefined;
  return p && Array.isArray(p.steps) && p.steps.length ? { ...(p.job ? { job: p.job } : {}), steps: p.steps, ...(p.failure ? { failure: p.failure } : {}) } : undefined;
};
/** Resources with lifecycle steps still to run, in the order they are stepped: oldest job first, then entity id. */
const waiting = (view: StateView): { e: Entity; p: NonNullable<ReturnType<typeof pendingOf>> }[] =>
  view
    .entities({ domain: DOMAIN })
    .flatMap((e) => { const p = pendingOf(e); return p ? [{ e, p }] : []; })
    .sort((a, b) => (a.p.job ?? '').localeCompare(b.p.job ?? '') || a.e.id.localeCompare(b.e.id));

/** The next lifecycle step of the world, or null when nothing is waiting. Derived from state alone: replaying the same state steps the same way. */
export function advanceWorld(view: StateView, derive: (s: string) => string): Observation | null {
  const next = waiting(view)[0];
  if (!next) return null;
  const [step, ...rest] = next.p.steps;
  return obs(view, KIND.lifecycle, { entityId: next.e.id, lifecycle: step!.lifecycle, ...(step!.health ? { health: step!.health } : {}), ...(next.p.job ? { job: next.p.job } : {}), steps: rest, ...(next.p.failure ? { failure: next.p.failure } : {}) }, derive('world'));
}
export const worldPending = (view: StateView): boolean => waiting(view).length > 0;

// ------------------------------------------------------------------ adapters
/** Source ids that may appear on observations but never receive jobs. */
const observer = (id: string, label: string): AdapterRegistration => ({ id, label, submit: () => ({ state: 'unresolved', reason: `${id} is an observation source and accepts no jobs` }) });

export const worldAdapters: AdapterRegistration[] = [
  {
    id: SRC.world,
    label: 'Local simulator',
    submit: (job) => {
      const input = (job.input ?? {}) as { observation?: Observation; fail?: string } & Record<string, unknown>;
      if (!WORLD_OPS.has(job.operation)) return { state: 'failed', reason: `unsupported simulator operation "${job.operation}"` };
      if (job.operation === OP.discover) return { state: 'confirmed', observations: discoveryObservations(input as never) };
      if (input.fail) return { state: 'failed', reason: input.fail };
      return input.observation ? { state: 'running', observations: [input.observation] } : { state: 'failed', reason: 'missing world observation' };
    },
  },
  observer(SRC.discovery, 'Local simulator (discovery)'),
];

