import { z } from 'zod';
import type { EntityArchetypeRegistration, PlacementPreview, Point, StateView } from '@directorcraft/core';
import { art } from './art';
import { ARCH, DOMAIN, OP } from './ids';
import { VPC_FOOTPRINT, inRect, subnetAt } from './layout';

/**
 * RDS DB instance identifier rules: 1-63 characters, letters, digits and hyphens, first character a letter,
 * no trailing hyphen, no two hyphens in a row. Stored lowercase, so uppercase is rejected rather than folded.
 */
export function rdsNameProblem(name: string): string | null {
  if (name.length < 1 || name.length > 63) return 'database names are 1 to 63 characters long';
  if (!/^[a-z0-9-]+$/.test(name)) return 'use only lowercase letters, digits and hyphens';
  if (!/^[a-z]/.test(name)) return 'database names start with a letter';
  if (name.endsWith('-')) return 'database names cannot end with a hyphen';
  if (name.includes('--')) return 'database names cannot contain two hyphens in a row';
  return null;
}

export const RDS_ENGINES = ['postgres', 'mysql', 'mariadb'] as const;
export const RDS_CLASSES = ['db.t3.micro', 'db.t3.small', 'db.t3.medium'] as const;

export const RdsNameSchema = z
  .string({ error: 'Enter a database name' })
  .superRefine((v, ctx) => {
    const p = rdsNameProblem(v);
    if (p) ctx.addIssue({ code: 'custom', message: p });
  })
  .describe('Database name');

const engine = z.enum(RDS_ENGINES, { error: 'Choose postgres, mysql or mariadb' }).default('postgres').describe('Engine');
const instanceClass = z.enum(RDS_CLASSES, { error: 'Choose a size from the list' }).default('db.t3.micro').describe('Instance size');

/** Configuration collected before placement (build palette). */
export const RdsParamsSchema = z.object({ name: RdsNameSchema, engine, instanceClass });
/** Command args: the configuration plus where the icon stands on the map. */
export const CreateRdsArgsSchema = z.object({
  name: RdsNameSchema,
  engine,
  instanceClass,
  x: z.number({ error: 'Place the database on the map' }).finite(),
  y: z.number({ error: 'Place the database on the map' }).finite(),
});
export type CreateRdsArgs = z.infer<typeof CreateRdsArgsSchema>;

export const duplicateRds = (view: StateView, name: string): boolean =>
  view.entities({ archetype: ARCH.rds }).some((r) => (r.props['name'] ?? r.id) === name) ||
  Object.values(view.state.jobs).some((j) => j.operation === OP.provisionRds && (j.state === 'requested' || j.state === 'running') && (j.input as { name?: unknown } | null)?.name === name);

/** The private subnet under a point, or the reason there is none. */
export function privateSubnetAt(point: Point, view: StateView): { subnet: string } | { reason: string } {
  const sub = subnetAt(point);
  if (!sub) return { reason: inRect(point, VPC_FOOTPRINT) ? 'Place the database inside a private subnet' : 'An RDS instance lives inside a private subnet of the VPC, not outside it' };
  if (view.entity(sub)?.props['tier'] !== 'private') return { reason: `An RDS instance belongs in a private subnet, and ${view.entity(sub)?.label ?? sub} is public` };
  return { subnet: sub };
}

/** Placement is valid only inside a private subnet (R-s per-archetype table). */
export function previewRds(point: Point, view: StateView, params: unknown): PlacementPreview {
  const where = privateSubnetAt(point, view);
  if ('reason' in where) return { valid: false, reason: where.reason };
  const name = (params as { name?: unknown } | undefined)?.name;
  if (typeof name === 'string') {
    const problem = rdsNameProblem(name);
    if (problem) return { valid: false, reason: `Invalid database name: ${problem}` };
    if (duplicateRds(view, name)) return { valid: false, reason: `Database name "${name}" is already taken` };
  }
  const near = [...view.entities({ archetype: ARCH.rds }), ...view.entities({ archetype: ARCH.unit }), ...view.entities({ archetype: ARCH.asg })].some(
    (b) => Math.hypot(Number(b.props['x']) - point.x, Number(b.props['y']) - point.y) < 1,
  );
  return near ? { valid: false, reason: 'Another resource stands here' } : { valid: true };
}

export const rdsArchetype: EntityArchetypeRegistration = {
  id: ARCH.rds,
  name: 'RDS Instance',
  keywords: ['rds', 'database', 'storehouse', 'sql', 'postgres', 'mysql'],
  art: art('rds'),
  paramsSchema: RdsParamsSchema,
  createCapability: 'create-rds',
  placement: {
    kind: 'spatial',
    preview: previewRds,
    toCommand: (point, params) => {
      const p = params as { name: string; engine?: string; instanceClass?: string };
      return { domain: DOMAIN, capability: 'create-rds', entityIds: [], args: { name: p.name, engine: p.engine, instanceClass: p.instanceClass, x: point.x, y: point.y }, origin: 'viewport' };
    },
  },
};
