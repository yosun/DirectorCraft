import { z } from 'zod';
import { defineCapability, type AdapterResponse, type DomainRegistration } from '../registry';
import type { Job, Observation } from '../schema';

/**
 * A tiny fake domain ("fx") for tests of core, surface and hosts. It is NOT a product domain.
 * Units u1..u3 at integer points; Move (undoable), Create bucket (derived id), Scale (job + grant), Link (edge).
 */
export interface FixtureHooks {
  /** Called for every adapter.submit. */
  onSubmit?: (job: Job) => AdapterResponse | void | Promise<AdapterResponse | void>;
}

export interface FxState {
  positions: Record<string, { x: number; y: number }>;
  desired: number | null;
  healthy: number;
}

export function createFixtureDomain(hooks: FixtureHooks = {}): DomainRegistration {
  return {
    domain: 'fx',
    label: 'Fixture',
    initialState: (): FxState => ({ positions: { u1: { x: 0, y: 0 }, u2: { x: 1, y: 0 }, u3: { x: 2, y: 0 } }, desired: null, healthy: 0 }),
    domainEvents: [
      { type: 'moved', schema: z.object({ id: z.string(), x: z.number(), y: z.number() }) },
      { type: 'desired-set', schema: z.object({ desired: z.number() }) },
      { type: 'healthy-set', schema: z.object({ healthy: z.number() }) },
    ],
    reduce: (s, e) => {
      const st = s as FxState;
      const p = e.payload as { id: string; x: number; y: number; desired: number; healthy: number };
      if (e.type === 'moved') return { ...st, positions: { ...st.positions, [p.id]: { x: p.x, y: p.y } } };
      if (e.type === 'desired-set') return { ...st, desired: p.desired };
      if (e.type === 'healthy-set') return { ...st, healthy: p.healthy };
      return st;
    },
    targetTypes: [
      { id: 'point', schema: z.object({ type: z.literal('point'), x: z.number(), y: z.number() }) },
      { id: 'objective', schema: z.object({ type: z.literal('objective'), id: z.string() }) },
    ],
    archetypes: [
      { id: 'unit', name: 'Unit', art: { world: 'unit.svg', portrait: 'unit-p.svg', inspector: 'unit-i.svg' } },
      { id: 'bucket', name: 'Bucket', keywords: ['s3', 'storage'], art: { world: 'b.svg', portrait: 'b-p.svg', inspector: 'b-i.svg' }, createCapability: 'create-bucket', paramsSchema: z.object({ name: z.string().min(3) }) },
    ],
    entities: [
      { id: 'u1', archetype: 'unit', label: 'Unit 1' },
      { id: 'u2', archetype: 'unit', label: 'Unit 2' },
      { id: 'u3', archetype: 'unit', label: 'Unit 3' },
    ],
    relationships: [
      { type: 'routes-to', from: ['unit'], to: ['unit'], validate: (e) => (e.from === e.to ? 'self loop' : true) },
    ],
    capabilities: [
      defineCapability({
        id: 'move',
        label: 'Move',
        acceptedTargets: ['point'],
        selection: { archetypes: ['unit'], min: 1 },
        argsSchema: z.object({ duration: z.number().positive().default(4) }),
        execute: (ctx) => {
          const t = ctx.command.target as unknown as { x: number; y: number };
          return {
            effects: ctx.command.entityIds.map((id) => ({ kind: 'domain' as const, domain: 'fx', type: 'moved', payload: { id, x: t.x, y: t.y } })),
          };
        },
        undo: (ctx) => {
          // Fixture shortcut: restores the seed position (unit N starts at x=N-1). Real domains keep history in domain state.
          return ctx.command.entityIds.map((id) => ({ kind: 'domain' as const, domain: 'fx', type: 'moved', payload: { id, x: Number(id.slice(1)) - 1, y: 0 } }));
        },
      }),
      defineCapability({
        id: 'heavy',
        label: 'Heavy lift',
        selection: { archetypes: ['unit'], min: 1, each: (e) => (e.id === 'u3' ? 'Unit 3 is busy' : true) },
        argsSchema: z.object({}).default({}),
        execute: (ctx) => ({ effects: ctx.command.entityIds.map((id) => ({ kind: 'domain' as const, domain: 'fx', type: 'moved', payload: { id, x: 9, y: 9 } })) }),
      }),
      defineCapability({
        id: 'report',
        label: 'Report',
        acceptedTargets: ['objective'],
        argsSchema: z.object({ docs: z.array(z.string()).default([]) }),
        execute: () => ({}),
      }),
      defineCapability({
        id: 'create-bucket',
        label: 'Create bucket',
        argsSchema: z.object({ name: z.string().min(3) }),
        execute: (ctx) => ({
          effects: [{ kind: 'entity.created' as const, entity: { id: ctx.derive('bucket'), archetype: 'bucket', domain: 'fx', label: ctx.args.name, props: { name: ctx.args.name }, createdBy: ctx.commandId } }],
        }),
        undo: (ctx) => [{ kind: 'entity.removed' as const, entityId: `${ctx.commandId}:bucket` }],
      }),
      defineCapability({
        id: 'scale',
        label: 'Scale',
        requires: ['fx:write'],
        argsSchema: z.object({ size: z.number().int().min(1).max(4) }),
        execute: (ctx) => ({ jobs: [{ adapter: 'sim', operation: 'setDesired', input: { size: ctx.args.size } }] }),
      }),
      defineCapability({
        id: 'link',
        label: 'Link',
        argsSchema: z.object({ from: z.string(), to: z.string() }),
        execute: (ctx) => ({ effects: [{ kind: 'edge.added' as const, edge: { id: ctx.derive('edge'), type: 'routes-to', from: ctx.args.from, to: ctx.args.to } }] }),
      }),
    ],
    adapters: [{ id: 'sim', label: 'Local simulator', submit: (job) => (hooks.onSubmit ? hooks.onSubmit(job) : { state: 'running' as const }) }],
    observations: [
      {
        kind: 'desired',
        schema: z.object({ desired: z.number() }),
        project: (o, p) => [{ kind: 'domain', domain: 'fx', type: 'desired-set', payload: { desired: (p as { desired: number }).desired } }, ...(o.linkedJobId ? [{ kind: 'job.updated' as const, jobId: o.linkedJobId, state: 'running' as const }] : [])],
      },
      {
        kind: 'healthy',
        schema: z.object({ healthy: z.number() }),
        project: (o: Observation, p, view) => {
          const healthy = (p as { healthy: number }).healthy;
          const job = o.linkedJobId ? view.job(o.linkedJobId) : undefined;
          const want = (job?.input as { size?: number } | undefined)?.size;
          return [
            { kind: 'domain', domain: 'fx', type: 'healthy-set', payload: { healthy } },
            ...(job && want !== undefined && healthy >= want ? [{ kind: 'job.updated' as const, jobId: job.jobId, state: 'confirmed' as const }] : []),
          ];
        },
      },
    ],
  };
}
