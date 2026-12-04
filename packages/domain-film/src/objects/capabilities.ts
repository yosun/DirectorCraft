/**
 * Commands for 3D objects. Every edit goes through the one dispatcher (INV-002) and is a local, undoable edit (R-h): placing, moving,
 * reshaping and removing an object change authored state only, never call out, and replay to the same state (INV-014).
 * Values a person types or points at are captured at issue time in the payload (INV-011): the quantised point, the defaults, and
 * for undo the props each object had before.
 */
import { z } from 'zod';
import { defineCapability, type Effect, type Entity, type StateView } from '@directorcraft/core';
import { centroid, quantisePoint, targetPoint, type StageTarget } from '../shot';
import { FILM_DOMAIN, STAGE_POINT, filmState } from '../film';
import {
  AssetRef,
  asObject,
  DEFAULT_SIZE,
  LIFT_MAX,
  MAX_OBJECTS,
  MAX_OBJECT_NAME,
  OBJECT_ARCHETYPE,
  SIZE_MAX,
  SIZE_MIN,
  objectOf,
  objectReasons as why,
  objectsOf,
  onFloor,
} from './model';

const nameOf = (view: StateView, id: string) => view.entity(id)?.label ?? id;
const round2 = (n: number) => Math.round(n * 100) / 100;

const objectsOnly = {
  archetypes: [OBJECT_ARCHETYPE] as const,
  each: (e: Entity) => (asObject(e) ? (true as const) : `${e.label ?? e.id} is not a 3D object.`),
};

// ------------------------------------------------------------------ place

const PlaceObjectArgs = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  name: z.string().max(MAX_OBJECT_NAME, why.nameTooLong(MAX_OBJECT_NAME)),
  asset: AssetRef,
  size: z.number().finite().optional(),
  rotation: z.number().finite().optional(),
  lift: z.number().finite().optional(),
  flip: z.boolean().optional(),
});
type PlaceObjectArgs = z.infer<typeof PlaceObjectArgs>;

function rangeProblem(a: { size?: number | undefined; rotation?: number | undefined; lift?: number | undefined }): string | null {
  if (a.size !== undefined && (a.size < SIZE_MIN || a.size > SIZE_MAX)) return why.sizeRange;
  if (a.lift !== undefined && (a.lift < 0 || a.lift > LIFT_MAX)) return why.liftRange;
  if (a.rotation !== undefined && Math.abs(a.rotation) > 360) return why.rotationRange;
  return null;
}

export const placeObject = defineCapability({
  id: 'place-object',
  label: 'Place 3D object',
  source: 'Operator edit',
  // The "Add 3D object" panel (double-click the floor, or the 3D Objects widget) is this command's form.
  card: false,
  argsSchema: PlaceObjectArgs,
  describe: (a) => `Place ${a.name || 'a 3D object'}`,
  resolveArgs: ({ args }) => {
    const a = args as PlaceObjectArgs;
    if (!a || typeof a !== 'object') return args;
    const kind = (a.asset as { kind?: keyof typeof DEFAULT_SIZE } | undefined)?.kind;
    const out: Record<string, unknown> = { ...a, name: typeof a.name === 'string' ? a.name.trim() : a.name };
    // The point is checked against the floor first (unclamped), then quantised like every stage point (R-q).
    if (Number.isFinite(a.x) && Number.isFinite(a.y) && onFloor(a)) Object.assign(out, quantisePoint(a));
    out['size'] = a.size ?? (kind ? DEFAULT_SIZE[kind] : 1);
    out['rotation'] = a.rotation ?? 0;
    out['lift'] = a.lift ?? 0;
    out['flip'] = a.flip ?? false;
    return out;
  },
  prerequisites: [
    {
      id: 'object-placeable',
      check: (c) => {
        const parsed = PlaceObjectArgs.safeParse(c.args);
        if (!parsed.success) return true; // the dispatcher reports schema problems itself
        const a = parsed.data;
        if (!a.name) return why.nameEmpty;
        if (!onFloor(a)) return why.offStage;
        if (objectsOf(c.view).length >= MAX_OBJECTS) return why.tooMany(MAX_OBJECTS);
        return rangeProblem(a) ?? true;
      },
    },
  ],
  execute: (ctx) => {
    const a = ctx.args;
    const id = ctx.derive('object');
    return {
      effects: [
        {
          kind: 'entity.created',
          entity: {
            id,
            archetype: OBJECT_ARCHETYPE,
            domain: FILM_DOMAIN,
            label: a.name,
            props: { asset: a.asset, x: a.x, y: a.y, size: a.size as number, rotation: a.rotation as number, lift: a.lift as number, flip: a.flip as boolean, editedBy: ctx.commandId },
            createdBy: ctx.commandId,
          },
        },
      ],
    };
  },
  undo: (ctx) => {
    const id = `${ctx.commandId}:object`;
    const o = objectOf(ctx.view, id);
    if (!o) return why.undoGone(ctx.args.name || 'The object');
    if (o.editedBy !== ctx.commandId) return why.undoLater(o.name);
    return [{ kind: 'entity.removed', entityId: id }];
  },
});

// ------------------------------------------------------------------ move

const Before = z.record(z.string(), z.object({ x: z.number(), y: z.number(), editedBy: z.string() }));
const MoveObjectArgs = z.object({ anchor: z.object({ x: z.number(), y: z.number() }).optional(), before: Before.optional() });

export const moveObject = defineCapability({
  id: 'move-object',
  label: 'Move object',
  source: 'Operator edit',
  acceptedTargets: [STAGE_POINT],
  selection: { ...objectsOnly, min: 1 },
  argsSchema: MoveObjectArgs,
  arming: { pick: STAGE_POINT, prompt: 'Click a spot on the floor to move the selected objects there', cardLabel: 'Move object to…' },
  describe: () => 'Move object',
  // The group keeps its layout around the point (as performers do, R-c): the anchor is the centroid at issue time.
  resolveArgs: ({ args, entityIds, view }) => {
    const objs = entityIds.map((id) => objectOf(view, id));
    if (objs.some((o) => !o)) return args;
    const before: z.infer<typeof Before> = {};
    for (const o of objs) before[o!.id] = { x: o!.x, y: o!.y, editedBy: o!.editedBy };
    return { ...((args ?? {}) as object), anchor: centroid(objs.map((o) => ({ x: o!.x, y: o!.y }))), before };
  },
  prerequisites: [
    {
      id: 'object-moves',
      check: (c) => {
        const t = c.command.target as unknown as StageTarget | undefined;
        if (!t || c.command.entityIds.length !== 1) return true;
        const o = objectOf(c.view, c.command.entityIds[0] as string);
        const p = targetPoint(filmState(c.view), t);
        return o && o.x === p.x && o.y === p.y ? why.samePlace(p.x, p.y) : true;
      },
    },
  ],
  execute: (ctx) => {
    const to = targetPoint(filmState(ctx.view), ctx.command.target as unknown as StageTarget);
    const anchor = ctx.args.anchor ?? to;
    const effects: Effect[] = ctx.command.entityIds.map((id) => {
      const o = objectOf(ctx.view, id)!;
      const p = quantisePoint({ x: to.x + (o.x - anchor.x), y: to.y + (o.y - anchor.y) });
      return { kind: 'entity.updated', entityId: id, props: { x: p.x, y: p.y, editedBy: ctx.commandId } };
    });
    return { effects };
  },
  undo: (ctx) => {
    const before = ctx.args.before;
    if (!before) return why.undoNoDetails;
    for (const id of ctx.command.entityIds) {
      const o = objectOf(ctx.view, id);
      if (!o) return why.undoGone(nameOf(ctx.view, id));
      if (o.editedBy !== ctx.commandId) return why.undoLater(o.name);
    }
    return Object.entries(before).map(([id, b]) => ({ kind: 'entity.updated' as const, entityId: id, props: { x: b.x, y: b.y, editedBy: b.editedBy } }));
  },
});

// ------------------------------------------------------------------ reshape (size, turn, height, flip)

const Shape = z.object({ size: z.number(), rotation: z.number(), lift: z.number(), flip: z.boolean(), editedBy: z.string() });
const TransformArgs = z.object({
  size: z.number().finite().optional().describe(`Size: the longest side, in metres (${SIZE_MIN} to ${SIZE_MAX})`),
  rotation: z.number().finite().optional().describe('Turn, in degrees (-360 to 360)'),
  lift: z.number().finite().optional().describe(`Height above the floor, in metres (0 to ${LIFT_MAX})`),
  flip: z.boolean().optional().describe('Upside down'),
  before: z.record(z.string(), Shape).optional(),
}).refine((a) => a.size !== undefined || a.rotation !== undefined || a.lift !== undefined || a.flip !== undefined, why.nothingToChange);
type TransformArgs = z.infer<typeof TransformArgs>;

export const transformObject = defineCapability({
  id: 'transform-object',
  label: 'Size and turn',
  source: 'Operator edit',
  selection: { ...objectsOnly, min: 1 },
  argsSchema: TransformArgs,
  describe: (a) => {
    const parts = [a.size !== undefined ? `size ${round2(a.size)} m` : '', a.rotation !== undefined ? `turn ${round2(a.rotation)}°` : '', a.lift !== undefined ? `height ${round2(a.lift)} m` : '', a.flip !== undefined ? (a.flip ? 'upside down' : 'upright') : ''].filter(Boolean);
    return parts.length ? `Object: ${parts.join(', ')}` : 'Size and turn';
  },
  resolveArgs: ({ args, entityIds, view }) => {
    const a = (args ?? {}) as TransformArgs;
    const before: Record<string, z.infer<typeof Shape>> = {};
    for (const id of entityIds) {
      const o = objectOf(view, id);
      if (o) before[id] = { size: o.size, rotation: o.rotation, lift: o.lift, flip: o.flip, editedBy: o.editedBy };
    }
    const out: TransformArgs = { ...a, before };
    if (a.size !== undefined) out.size = round2(a.size);
    if (a.rotation !== undefined) out.rotation = round2(a.rotation);
    if (a.lift !== undefined) out.lift = round2(a.lift);
    return out;
  },
  prerequisites: [
    {
      id: 'object-reshape',
      check: (c) => {
        const parsed = TransformArgs.safeParse(c.args);
        if (!parsed.success) return true;
        const a = parsed.data;
        const bad = rangeProblem(a);
        if (bad) return bad;
        const changes = c.command.entityIds.some((id) => {
          const o = objectOf(c.view, id);
          return !!o && ((a.size !== undefined && a.size !== o.size) || (a.rotation !== undefined && a.rotation !== o.rotation) || (a.lift !== undefined && a.lift !== o.lift) || (a.flip !== undefined && a.flip !== o.flip));
        });
        return changes ? true : why.nothingToChange;
      },
    },
  ],
  execute: (ctx) => {
    const { size, rotation, lift, flip } = ctx.args;
    const props: Record<string, unknown> = { editedBy: ctx.commandId };
    if (size !== undefined) props['size'] = size;
    if (rotation !== undefined) props['rotation'] = rotation;
    if (lift !== undefined) props['lift'] = lift;
    if (flip !== undefined) props['flip'] = flip;
    return { effects: ctx.command.entityIds.map((id) => ({ kind: 'entity.updated' as const, entityId: id, props })) };
  },
  undo: (ctx) => {
    const before = ctx.args.before;
    if (!before) return why.undoNoDetails;
    for (const id of ctx.command.entityIds) {
      const o = objectOf(ctx.view, id);
      if (!o) return why.undoGone(nameOf(ctx.view, id));
      if (o.editedBy !== ctx.commandId) return why.undoLater(o.name);
    }
    return Object.entries(before).map(([id, b]) => ({ kind: 'entity.updated' as const, entityId: id, props: { ...b } }));
  },
});

// ------------------------------------------------------------------ remove

const Saved = z.object({ label: z.string().optional(), props: z.record(z.string(), z.unknown()), createdBy: z.string().optional() });
const RemoveObjectArgs = z.object({ restore: z.record(z.string(), Saved).optional() }).default({});

export const removeObject = defineCapability({
  id: 'remove-object',
  label: 'Remove object',
  source: 'Operator edit',
  selection: { ...objectsOnly, min: 1 },
  argsSchema: RemoveObjectArgs,
  describe: () => 'Remove object',
  // Captured at issue time so undo puts the object back exactly as it was (INV-011).
  resolveArgs: ({ args, entityIds, view }) => {
    const restore: Record<string, z.infer<typeof Saved>> = {};
    for (const id of entityIds) {
      const e = view.entity(id);
      if (e?.archetype !== OBJECT_ARCHETYPE) continue;
      restore[id] = { ...(e.label !== undefined ? { label: e.label } : {}), props: { ...e.props }, ...(e.createdBy !== undefined ? { createdBy: e.createdBy } : {}) };
    }
    return { ...((args ?? {}) as object), restore };
  },
  execute: (ctx) => ({ effects: ctx.command.entityIds.map((id) => ({ kind: 'entity.removed' as const, entityId: id })) }),
  undo: (ctx) => {
    const restore = ctx.args.restore;
    if (!restore || !Object.keys(restore).length) return why.undoNoDetails;
    const back = Object.entries(restore).filter(([id]) => !ctx.view.entity(id));
    if (!back.length) return why.undoBack(Object.values(restore)[0]?.label ?? 'The object');
    return back.map(([id, r]) => ({
      kind: 'entity.created' as const,
      entity: { id, archetype: OBJECT_ARCHETYPE, domain: FILM_DOMAIN, ...(r.label !== undefined ? { label: r.label } : {}), props: r.props, ...(r.createdBy !== undefined ? { createdBy: r.createdBy } : {}) },
    }));
  },
});

export const objectCapabilities = [placeObject, moveObject, transformObject, removeObject];

export const objectArchetype = {
  id: OBJECT_ARCHETYPE,
  name: '3D object',
  keywords: ['3d', 'object', 'prop', 'model', 'mesh', 'splat', 'set piece'],
  art: { world: 'film/object', portrait: 'film/object-portrait', inspector: 'film/object-inspector' },
};
