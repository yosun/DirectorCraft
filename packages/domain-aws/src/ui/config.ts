/**
 * The settings a person may change after creation, per type: what the Edit form shows. Every key is an ontology `updatableProps` entry
 * and a key of the world's `UPDATE_SCHEMAS` (a test asserts both), so the form can never offer a change the world would refuse by kind.
 * Validation text comes from `updateProblem` (the world's own check), not from this file.
 */
import type { Entity } from '@directorcraft/core';
import { z } from 'zod';
import { typeDef } from '../ontology';
import { UPDATE_SCHEMAS } from '../world/capabilities';
import { cfnTypeOf } from '../world/plan';

export type FieldKind = 'number' | 'text' | 'select' | 'bool' | 'vars';
export interface ConfigField {
  /** The CloudFormation property the change is written to. */
  readonly key: string;
  readonly label: string;
  readonly kind: FieldKind;
  readonly options?: readonly string[];
  /** Short help shown under the field. */
  readonly hint?: string;
  /** The value as the person edits it, from the resource's configuration (`config`) or its older flat props. */
  readonly read: (e: Entity) => string | boolean | undefined;
  /** The value to send for what the person typed or chose. */
  readonly write: (v: string | boolean) => unknown;
}

const cfg = (e: Entity): Record<string, unknown> => ((e.props['config'] ?? {}) as Record<string, unknown>);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);
const prop = (e: Entity, k: string): unknown => e.props[k];
const num = (v: string | boolean): number | string => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : String(v));

/** Enum options of an optional field of the world's update schema (one list, kept in the world). */
function optionsOf(cfnType: string, key: string): string[] {
  const field = UPDATE_SCHEMAS[cfnType]?.shape[key] as z.ZodType | undefined;
  const inner = field && 'unwrap' in field ? (field as unknown as { unwrap(): z.ZodType }).unwrap() : field;
  const opts = (inner as { options?: unknown } | undefined)?.options;
  return Array.isArray(opts) ? opts.map(String) : [];
}
const label = (cfnType: string, key: string): string => UPDATE_SCHEMAS[cfnType]?.shape[key]?.description ?? key;

const LAMBDA = 'AWS::Lambda::Function';
const ASG = 'AWS::AutoScaling::AutoScalingGroup';
const INSTANCE = 'AWS::EC2::Instance';
const BUCKET = 'AWS::S3::Bucket';
const RDS = 'AWS::RDS::DBInstance';

const field = (cfnType: string, f: Omit<ConfigField, 'label'> & { label?: string }): ConfigField => ({ ...f, label: f.label ?? label(cfnType, f.key) });

export const CONFIG_FIELDS: Readonly<Record<string, readonly ConfigField[]>> = {
  [LAMBDA]: [
    field(LAMBDA, { key: 'MemorySize', kind: 'number', hint: '128 to 10240 MB', read: (e) => str(cfg(e)['MemorySize']), write: num }),
    field(LAMBDA, { key: 'Timeout', kind: 'number', hint: '1 to 900 seconds', read: (e) => str(cfg(e)['Timeout']), write: num }),
    field(LAMBDA, { key: 'Runtime', kind: 'select', options: optionsOf(LAMBDA, 'Runtime'), read: (e) => str(cfg(e)['Runtime']), write: String }),
    field(LAMBDA, { key: 'Handler', kind: 'text', hint: 'for example index.handler', read: (e) => str(cfg(e)['Handler']), write: String }),
    field(LAMBDA, { key: 'Description', kind: 'text', read: (e) => str(cfg(e)['Description']) ?? '', write: String }),
    field(LAMBDA, {
      key: 'Environment',
      label: 'Environment variables',
      kind: 'vars',
      hint: 'KEY=value, separated by commas',
      read: (e) => Object.entries(((cfg(e)['Environment'] as { Variables?: Record<string, string> } | undefined)?.Variables ?? {})).map(([k, v]) => `${k}=${v}`).join(', '),
      write: (v) => ({ Variables: Object.fromEntries(String(v).split(',').map((p) => p.trim()).filter(Boolean).map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1).trim()])) }),
    }),
  ],
  [ASG]: [
    field(ASG, { key: 'MinSize', kind: 'number', read: (e) => str(prop(e, 'min') ?? cfg(e)['MinSize']), write: num }),
    field(ASG, { key: 'MaxSize', kind: 'number', read: (e) => str(prop(e, 'max') ?? cfg(e)['MaxSize']), write: num }),
  ],
  [INSTANCE]: [field(INSTANCE, { key: 'InstanceType', kind: 'select', options: optionsOf(INSTANCE, 'InstanceType'), read: (e) => str(cfg(e)['InstanceType'] ?? prop(e, 'instanceType')), write: String })],
  [BUCKET]: [
    field(BUCKET, { key: 'VersioningConfiguration', label: 'Versioning', kind: 'select', options: ['Enabled', 'Suspended'], hint: 'Versioning cannot be removed once enabled, only suspended.', read: (e) => str((cfg(e)['VersioningConfiguration'] as { Status?: string } | undefined)?.Status ?? (prop(e, 'versioning') === 'Disabled' ? undefined : prop(e, 'versioning'))), write: (v) => ({ Status: String(v) }) }),
    field(BUCKET, { key: 'BucketEncryption', label: 'Default encryption', kind: 'select', options: ['SSE-S3', 'SSE-KMS'], read: (e) => str(cfg(e)['BucketEncryption'] ?? prop(e, 'encryption')), write: String }),
  ],
  [RDS]: [
    field(RDS, { key: 'DBInstanceClass', kind: 'select', options: optionsOf(RDS, 'DBInstanceClass'), read: (e) => str(cfg(e)['DBInstanceClass'] ?? prop(e, 'instanceClass')), write: String }),
    field(RDS, { key: 'MultiAZ', kind: 'bool', read: (e) => (typeof cfg(e)['MultiAZ'] === 'boolean' ? (cfg(e)['MultiAZ'] as boolean) : typeof prop(e, 'multiAz') === 'boolean' ? (prop(e, 'multiAz') as boolean) : undefined), write: Boolean }),
    field(RDS, { key: 'BackupRetentionPeriod', kind: 'number', hint: '0 to 35 days', read: (e) => str(cfg(e)['BackupRetentionPeriod'] ?? prop(e, 'backupRetentionDays')), write: num }),
  ],
};

export const fieldsOf = (e: Entity): readonly ConfigField[] => CONFIG_FIELDS[cfnTypeOf(e)] ?? [];

/** Create-only settings of a type (in its create schema, not updatable): shown read-only with the reason. */
export function createOnlyKeys(cfnType: string): string[] {
  const def = typeDef(cfnType);
  const shape = (def?.createSchema as { shape?: Record<string, unknown> } | undefined)?.shape;
  return Object.keys(shape ?? {}).filter((k) => !def!.updatableProps.includes(k));
}

/** A short text for a configuration value. */
export function showValue(v: unknown): string {
  if (v === undefined || v === null || v === '') return 'not reported';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  const s = JSON.stringify(v);
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
}
