import type { ReactNode } from 'react';
import { ParamFields, paramFields } from '@directorcraft/surface';
import type { Entity } from '@directorcraft/core';
import { EditBucketArgsSchema, EditRdsArgsSchema } from './edit';
import { ARCH } from './ids';

type Raw = Record<string, unknown>;

/** The edit schema, the current values it starts from, and the capability for an editable resource. */
export function editorFor(entity: Entity | undefined): { capability: 'edit-bucket' | 'edit-rds'; fields: ReturnType<typeof paramFields>; current: Raw } | null {
  if (!entity?.createdBy) return null;
  if (entity.archetype === ARCH.bucket) return { capability: 'edit-bucket', fields: paramFields(EditBucketArgsSchema), current: { versioning: entity.props['versioning'], encryption: entity.props['encryption'] } };
  if (entity.archetype === ARCH.rds) return { capability: 'edit-rds', fields: paramFields(EditRdsArgsSchema), current: { multiAz: entity.props['multiAz'], backupRetentionDays: entity.props['backupRetentionDays'] } };
  return null;
}

/**
 * The edit fields of one resource, showing what it is now until the user changes a value. Only what the user changed
 * leaves in `onChange`, so an untouched form is an empty edit (and says "Nothing to change").
 */
export function EditFields({ entity, value, onChange, errors, testPrefix }: { entity: Entity; value: Raw; onChange: (next: Raw) => void; errors?: Record<string, string>; testPrefix: string }): ReactNode {
  const ed = editorFor(entity);
  if (!ed) return <p>This resource is part of the starter base and cannot be edited.</p>;
  // "Disabled" is what a new bucket shows; it is not a value a user can pick, so the select starts empty until changed.
  const shown: Raw = { ...Object.fromEntries(Object.entries(ed.current).filter(([, v]) => v !== 'Disabled')), ...value };
  return <ParamFields fields={ed.fields} values={shown} onChange={(next) => onChange(Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== ed.current[k] && v !== '')))} errors={errors ?? {}} testPrefix={testPrefix} />;
}
