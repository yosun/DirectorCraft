import { describe, expect, it } from 'vitest';
import { newEntityProps } from '../world/props';
import { sandboxInventory } from '../world/sandboxAccount';
import type { Lifecycle } from '../world/contract';
import { industrialVariantOf } from './industrialVariant';

describe('industrial resource art', () => {
  it('reads all three database topologies from the discovered account, including the cross-region replica', () => {
    const databases = sandboxInventory().filter((entry) => entry.cfnType === 'AWS::RDS::DBInstance');
    const variants = Object.fromEntries(databases.map((record) => [
      record.name, industrialVariantOf('rds:db-instance', newEntityProps(record, 'discovered', {}), record.lifecycle, []),
    ]));
    expect(variants).toEqual({
      'analytics-warehouse': undefined,
      'storefront-db': 'rds-multi-az',
      'storefront-db-replica': 'rds-read-replica',
    });
  });

  it('keeps replica identity when a replica also has a standby, and honors observed configuration over legacy mirrors', () => {
    const edge = { id: 'replication', type: 'replica-of', from: 'reader', to: 'writer' };
    const select = (props: Record<string, unknown>) => industrialVariantOf('rds:db-instance', props, 'available', []);
    expect(industrialVariantOf('rds:db-instance', { multiAz: true }, 'available', [edge])).toBe('rds-read-replica');
    expect(select({ config: { MultiAZ: true, SourceDBInstanceIdentifier: 'primary' } })).toBe('rds-read-replica');
    expect(select({ config: { ReadReplicaSourceDBInstanceIdentifier: 'primary' } })).toBe('rds-read-replica');
    expect(select({ multiAz: true })).toBe('rds-multi-az');
    expect(select({ multiAz: true, config: { MultiAZ: false } })).toBeUndefined();
    expect(select({ name: 'looks-like-a-replica', config: { MultiAZ: 'false', SourceDBInstanceIdentifier: ' ' }, relations: [null] })).toBeUndefined();
  });

  it.each<[Lifecycle, string | undefined]>([
    ['pending', 'ec2-provisioning'], ['creating', 'ec2-provisioning'], ['stopping', 'ec2-stopped'], ['stopped', 'ec2-stopped'],
    ['available', undefined], ['updating', undefined], ['degraded', undefined], ['failed', undefined], ['deleting', undefined], ['unknown', undefined],
  ])('uses the observed EC2 lifecycle %s', (lifecycle, variant) => {
    expect(industrialVariantOf('ec2:instance', {}, lifecycle, [])).toBe(variant);
  });

  it('uses observed object storage classes, including mixed-class buckets, and keeps the default for empty or unobserved buckets', () => {
    const select = (props: Record<string, unknown>) => industrialVariantOf('s3:bucket', props, 'available', []);
    const classes = {
      STANDARD: 's3-standard', INTELLIGENT_TIERING: 's3-intelligent-tiering', STANDARD_IA: 's3-standard-ia',
      GLACIER_IR: 's3-glacier-instant', GLACIER: 's3-glacier-flexible', DEEP_ARCHIVE: 's3-deep-archive',
    };
    for (const [storageClass, variant] of Object.entries(classes)) {
      expect(select({ objectStorageClasses: { [storageClass]: 2 } })).toBe(variant);
    }
    expect(select({ objectStorageClasses: { STANDARD: 1, DEEP_ARCHIVE: 2 } })).toBe('s3-mixed');
    expect(select({ objectStorageClasses: {} })).toBeUndefined();
    expect(select({ config: { StorageClass: 'GLACIER' } })).toBeUndefined();
    expect(industrialVariantOf('lambda:function', { objectStorageClasses: { STANDARD: 5 } }, 'stopped', [])).toBeUndefined();
    expect(industrialVariantOf(null, {}, 'available', [])).toBeUndefined();
  });
});
