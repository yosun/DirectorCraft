import type { Entity, StateView } from '@directorcraft/core';
import { EDITABLE_PROPS } from './edit';
import { ARCH } from './ids';
import { readFleet } from './state';

export interface InspectorField {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  /** The capability that changes this field, when the user may change it. */
  readonly edit?: string;
}

/** Props that are bookkeeping, not facts about the resource: never shown (F1-28). `name` is the heading above the facts (RA1 L-4). */
const INTERNAL = new Set(['name', 'x', 'y', 'rect', 'weight', 'unitWeight', 'launchedBy', 'rolledOutBy', 'service', 'resourceType', 'parentService', 'subnet', 'az', 'launchTemplate']);

const EDIT_CAPABILITY: Readonly<Record<string, string>> = { [ARCH.bucket]: 'edit-bucket', [ARCH.rds]: 'edit-rds' };

const LABELS: Readonly<Record<string, string>> = {
  name: 'Name',
  region: 'Region',
  status: 'Status',
  versioning: 'Versioning',
  encryption: 'Default encryption',
  blockPublicAccess: 'Block public access',
  engine: 'Engine',
  instanceClass: 'Instance size',
  multiAz: 'Multi-AZ standby',
  backupRetentionDays: 'Backup retention (days)',
  storageEncrypted: 'Storage encrypted',
  instanceType: 'Instance type',
  cidr: 'Address range',
  tier: 'Tier',
  port: 'Port',
  protocol: 'Protocol',
  min: 'Minimum size',
  max: 'Maximum size',
};

const spaced = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
const show = (v: unknown): string | null => (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'string' || typeof v === 'number' ? String(v) : null);

/**
 * What the inspector shows for an entity: readable facts only (no coordinates, weights or generated ids) and, for
 * created resources, the full set of properties the user can edit with the capability that edits them.
 */
export function inspectorFields(entity: Entity, view: StateView): InspectorField[] {
  const out: InspectorField[] = [];
  const editable = entity.createdBy ? (EDITABLE_PROPS[entity.archetype] ?? []) : [];
  const push = (key: string, value: string | null, label = LABELS[key] ?? spaced(key)) => {
    // One row per key: a fact the entity-specific part already pushed (the unit's own "health") is not pushed again from its props.
    if (value === null || out.some((f) => f.key === key)) return;
    const edit = editable.includes(key) ? EDIT_CAPABILITY[entity.archetype] : undefined;
    out.push({ key, label, value, ...(edit ? { edit } : {}) });
  };
  const subnet = typeof entity.props['subnet'] === 'string' ? view.entity(entity.props['subnet'])?.label : undefined;
  if (entity.archetype === ARCH.unit) {
    const f = readFleet(view);
    push('az', show(entity.props['az'])?.toUpperCase() ?? null, 'Availability zone');
    push('subnet', subnet ?? null, 'Subnet');
    push('inService', f.inService.includes(entity.id) ? 'Yes' : 'No', 'In service');
    push('health', f.health[entity.id] ?? 'unknown', 'Target health');
  } else if (entity.archetype === ARCH.rds) {
    push('subnet', subnet ?? null, 'Subnet');
  } else if (entity.archetype === ARCH.asg) {
    const f = readFleet(view);
    push('desired', String(f.desired), 'Desired size');
    push('inService', String(f.inService.length), 'In service');
    push('healthy', String(f.inService.filter((id) => f.health[id] === 'healthy').length), 'Healthy');
  }
  for (const [k, v] of Object.entries(entity.props)) {
    if (INTERNAL.has(k)) continue;
    push(k, show(v));
  }
  return out;
}
