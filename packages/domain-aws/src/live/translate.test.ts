import { describe, expect, it } from 'vitest';
import type { PlanItem } from '../world/contract';
import { OpSpecSchema } from './protocol';
import { LiveUnsupportedError, toBridgeItem } from './translate';

const item = (over: Partial<PlanItem>): PlanItem => ({ id: 'i1', operation: 'delete', cfnType: 'AWS::S3::Bucket', summary: '', args: {}, destructive: false, reversible: true, support: 'implemented', dependents: [], costDeltaMonthlyUsd: 0, permissions: [], warnings: [], ...over });
const t = { region: 'us-east-1', resourceId: 'logs' };

describe('toBridgeItem: a world plan item becomes a bridge item, or is refused with the ontology reason', () => {
  it('delete, create and update map to Cloud Control items the bridge schema accepts', () => {
    const del = toBridgeItem(item({}), t);
    expect(del).toEqual({ id: 'i1', operation: 'delete', cfnType: 'AWS::S3::Bucket', region: 'us-east-1', identifier: 'logs', costDeltaMonthlyUsd: 0 });
    const create = toBridgeItem(item({ operation: 'create', cfnType: 'AWS::Lambda::Function', args: { FunctionName: 'f', Runtime: 'nodejs22.x', Description: undefined }, costDeltaMonthlyUsd: 3 }), { region: 'us-west-2' });
    expect(create).toMatchObject({ operation: 'create', region: 'us-west-2', desiredState: { FunctionName: 'f', Runtime: 'nodejs22.x' }, costDeltaMonthlyUsd: 3 });
    expect('Description' in (create.desiredState ?? {})).toBe(false);
    const upd = toBridgeItem(item({ operation: 'update-configuration', cfnType: 'AWS::Lambda::Function', args: { MemorySize: 512, Timeout: 30, NotAProperty: 1 } }), { region: 'us-east-1', resourceId: 'orders' });
    expect(upd.patch).toEqual([{ op: 'replace', path: '/MemorySize', value: 512 }, { op: 'replace', path: '/Timeout', value: 30 }]);
    for (const x of [del, create, upd]) expect(OpSpecSchema.safeParse(x).success).toBe(true);
  });

  it('numbers the form takes but the CloudFormation model holds as strings are converted (Auto Scaling sizes)', () => {
    const c = toBridgeItem(item({ operation: 'create', cfnType: 'AWS::AutoScaling::AutoScalingGroup', args: { AutoScalingGroupName: 'web', MinSize: 1, MaxSize: 4, DesiredCapacity: 2, HealthCheckGracePeriod: 300 } }), { region: 'us-east-1' });
    expect(c.desiredState).toEqual({ AutoScalingGroupName: 'web', MinSize: '1', MaxSize: '4', DesiredCapacity: '2', HealthCheckGracePeriod: 300 });
    const u = toBridgeItem(item({ operation: 'update', cfnType: 'AWS::AutoScaling::AutoScalingGroup', args: { MaxSize: 6 } }), { region: 'us-east-1', resourceId: 'web' });
    expect(u.patch).toEqual([{ op: 'replace', path: '/MaxSize', value: '6' }]);
  });

  it('set desired capacity uses the service call', () => {
    const x = toBridgeItem(item({ operation: 'set-desired-capacity', cfnType: 'AWS::AutoScaling::AutoScalingGroup', args: { asg: 'a', desiredCapacity: 3 } }), { region: 'us-east-1', resourceId: 'web' });
    expect(x).toMatchObject({ operation: 'set-desired-capacity', identifier: 'web', desiredCapacity: 3 });
    expect(OpSpecSchema.safeParse(x).success).toBe(true);
    expect(() => toBridgeItem(item({ operation: 'set-desired-capacity', cfnType: 'AWS::AutoScaling::AutoScalingGroup', args: { desiredCapacity: 2.5 } }), t)).toThrow(LiveUnsupportedError);
  });

  it('refuses what the ontology does not mark implemented, with the ontology reason', () => {
    expect(() => toBridgeItem(item({ operation: 'stop', cfnType: 'AWS::EC2::Instance' }), { region: 'us-east-1', resourceId: 'i-1' })).toThrow(/Stop instance on .* is (simulated|read-only|unsupported) in Live: Not available through Cloud Control/);
    expect(() => toBridgeItem(item({ operation: 'launch-rocket' }), t)).toThrow(/no "launch-rocket" operation/);
    expect(() => toBridgeItem(item({ cfnType: 'AWS::Nope::Thing' }), t)).toThrow(LiveUnsupportedError);
  });

  it('an existing-resource operation without an identifier, and an update with nothing updatable, are refused', () => {
    expect(() => toBridgeItem(item({}), { region: 'us-east-1' })).toThrow(/needs the identifier/);
    expect(() => toBridgeItem(item({ operation: 'update-configuration', cfnType: 'AWS::Lambda::Function', args: { Nope: 1 } }), { region: 'us-east-1', resourceId: 'f' })).toThrow(/None of the changed properties can be updated/);
  });
});
