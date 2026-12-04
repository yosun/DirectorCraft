/**
 * A world plan item -> the item the bridge understands. Which operations Live can really perform is decided by the ontology
 * (`support: 'implemented'`); anything else is refused here with the ontology's own reason, before a bridge call is made.
 */
import { typeDef } from '../ontology';
import type { PlanItem } from '../world/contract';
import type { BridgeOpSpec } from './protocol';

export class LiveUnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveUnsupportedError';
  }
}

export interface PlanTarget {
  /** AWS region of the resource ("global" for IAM, Route 53, CloudFront). For a create: where to create it. */
  readonly region: string;
  /** Primary identifier of the resource as AWS reports it (`WorldProps.resourceId`). Absent for a create. */
  readonly resourceId?: string;
}

/**
 * Properties whose CloudFormation model is a string although the create form takes a number (docs/aws-resource-ontology.md, "Models use
 * CloudFormation's own shapes"). shortcut: a hand-kept list of the one known case; replace it with the property types of the registry
 * schema when the ONT script records them.
 */
const STRING_IN_MODEL: Readonly<Record<string, readonly string[]>> = { 'AWS::AutoScaling::AutoScalingGroup': ['MinSize', 'MaxSize', 'DesiredCapacity', 'Cooldown'] };
const modelValue = (cfnType: string, key: string, v: unknown): unknown => (typeof v === 'number' && STRING_IN_MODEL[cfnType]?.includes(key) ? String(v) : v);

/** Operations the bridge performs with a service call instead of Cloud Control. */
const SERVICE_CALLS = new Set(['set-desired-capacity']);

export function toBridgeItem(item: PlanItem, target: PlanTarget): BridgeOpSpec {
  const def = typeDef(item.cfnType);
  const op = def?.operations.find((o) => o.id === item.operation);
  if (!def || !op) throw new LiveUnsupportedError(`${item.cfnType} has no "${item.operation}" operation in the ontology, so Live will not attempt it.`);
  if (op.support !== 'implemented') throw new LiveUnsupportedError(`${op.label} on ${def.name} is ${op.support} in Live${op.note ? `: ${op.note}` : '.'}`);
  const base = { id: item.id, cfnType: item.cfnType, region: target.region, costDeltaMonthlyUsd: item.costDeltaMonthlyUsd } as const;
  const need = (): string => {
    if (!target.resourceId) throw new LiveUnsupportedError(`${op.label} needs the identifier of an existing ${def.name}.`);
    return target.resourceId;
  };
  if (SERVICE_CALLS.has(item.operation)) {
    const n = item.args['desiredCapacity'];
    if (!Number.isInteger(n)) throw new LiveUnsupportedError('Set desired capacity needs a whole number.');
    return { ...base, operation: 'set-desired-capacity', identifier: need(), desiredCapacity: n as number };
  }
  if (op.kind === 'create') return { ...base, operation: 'create', desiredState: Object.fromEntries(Object.entries(item.args).filter(([, v]) => v !== undefined).map(([k, v]) => [k, modelValue(item.cfnType, k, v)])) };
  if (op.kind === 'delete') return { ...base, operation: 'delete', identifier: need() };
  if (op.kind === 'update') {
    const patch = Object.entries(item.args)
      .filter(([k, v]) => def.updatableProps.includes(k) && v !== undefined)
      .map(([k, value]) => ({ op: 'replace' as const, path: `/${k}`, value: modelValue(item.cfnType, k, value) ?? null }));
    if (patch.length === 0) throw new LiveUnsupportedError(`None of the changed properties can be updated on a ${def.name} (updatable: ${def.updatableProps.join(', ') || 'none'}).`);
    return { ...base, operation: 'update', identifier: need(), patch };
  }
  throw new LiveUnsupportedError(`${op.label} is not a create, update or delete that Cloud Control performs, and the bridge has no service call for it yet.`);
}
