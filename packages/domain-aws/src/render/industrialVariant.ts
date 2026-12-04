import type { Edge } from '@directorcraft/core';
import { storageProfileOf, type StorageProfile } from '../s3Storage';
import type { Lifecycle } from '../world/contract';

const bucketArt: Readonly<Record<StorageProfile, string | undefined>> = {
  STANDARD: 's3-standard',
  INTELLIGENT_TIERING: 's3-intelligent-tiering',
  STANDARD_IA: 's3-standard-ia',
  GLACIER_IR: 's3-glacier-instant',
  GLACIER: 's3-glacier-flexible',
  DEEP_ARCHIVE: 's3-deep-archive',
  mixed: 's3-mixed',
  empty: undefined,
  unknown: undefined,
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

const hasIdentifier = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;

function rdsVariant(props: Record<string, unknown>, outgoing: readonly Edge[]): string | undefined {
  const config = asRecord(props.config);
  // A cross-region replica can be present before discovery materializes the edge to its source.
  const replica = outgoing.some((edge) => edge.type === 'replica-of')
    || (Array.isArray(props.relations) && props.relations.some((value: unknown) => {
      const relation = asRecord(value);
      return relation.type === 'replica-of' && hasIdentifier(relation.to);
    }))
    || hasIdentifier(config.SourceDBInstanceIdentifier) || hasIdentifier(config.ReadReplicaSourceDBInstanceIdentifier);
  if (replica) return 'rds-read-replica';
  return (config.MultiAZ ?? props.multiAz) === true ? 'rds-multi-az' : undefined;
}

/** Resolve a painted variation from observed infrastructure facts. The shared asset supplies the default. */
export function industrialVariantOf(assetId: string | null, props: Record<string, unknown>, lifecycle: Lifecycle, outgoing: readonly Edge[]): string | undefined {
  switch (assetId) {
    case 'rds:db-instance':
      return rdsVariant(props, outgoing);
    case 'ec2:instance':
      if (lifecycle === 'pending' || lifecycle === 'creating') return 'ec2-provisioning';
      if (lifecycle === 'stopped' || lifecycle === 'stopping') return 'ec2-stopped';
      return undefined;
    case 's3:bucket':
      return bucketArt[storageProfileOf(props)];
    default:
      return undefined;
  }
}
