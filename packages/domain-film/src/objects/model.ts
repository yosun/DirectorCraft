/**
 * 3D objects on the film stage: props, set pieces and generated models placed by double-clicking the floor.
 *
 * A placed object is a core entity of archetype `3d-object` (stable id from `derive`, INV-008). Its props say where it stands and what
 * it is: a built-in shape, or a file from the object library (a mesh or a Gaussian splat) named by the content hash of its bytes. The
 * bytes never enter the journal; they live in the library (IndexedDB), so a journal stays small and replays without the network.
 * Pure: no React, no three.js, no DOM.
 */
import { z } from 'zod';
import type { Entity, StateView } from '@directorcraft/core';
import { FLOOR } from '../shot';

export const OBJECT_ARCHETYPE = '3d-object';
export const MAX_OBJECTS = 60;
export const MAX_OBJECT_NAME = 60;
export const SIZE_MIN = 0.1;
export const SIZE_MAX = 20;
export const LIFT_MAX = 10;
/** Default largest dimension, in metres (a performer is about 1.8 m tall). */
export const DEFAULT_SIZE = { primitive: 1, mesh: 1.5, splat: 1.5 } as const;

export const SHAPES = ['box', 'sphere', 'cylinder', 'cone', 'torus', 'capsule', 'plane'] as const;
export type Shape = (typeof SHAPES)[number];
export const SHAPE_LABEL: Readonly<Record<Shape, string>> = { box: 'Box', sphere: 'Sphere', cylinder: 'Cylinder', cone: 'Cone', torus: 'Ring', capsule: 'Capsule', plane: 'Flat panel' };
/** Material of a file that has no colours of its own (STL, OBJ without materials, bare PLY), and the base under per-vertex colours. */
export const UNTEXTURED_COLOR = '#b9b4ab';
export const VERTEX_COLOR_BASE = '#ffffff';
export const SHAPE_COLORS = ['#c9b79c', '#8f6b4b', '#7d8c99', '#d0533f', '#4e8a5e', '#3f6fb5', '#e3c454', '#f2f2f2', '#2b2b2b'] as const;

export const ASSET_SOURCES = ['import', 'web', 'text-mesh', 'text-splat', 'image', 'image-cutout'] as const;
export type AssetSource = (typeof ASSET_SOURCES)[number];
export const SOURCE_LABEL: Readonly<Record<AssetSource, string>> = {
  import: 'Imported file',
  web: 'Loaded from a web address',
  'text-mesh': 'AI generated from text (fal.ai)',
  'text-splat': 'AI generated from text (fal.ai)',
  image: 'AI generated from a picture (fal.ai)',
  'image-cutout': 'AI generated from a picture (fal.ai)',
};

const Hex = z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a colour like #c9b79c.');
const Vec3 = z.tuple([z.number(), z.number(), z.number()]);
export const PrimitiveRef = z.object({ kind: z.literal('primitive'), shape: z.enum(SHAPES), color: Hex });
export const FileRef = z.object({
  kind: z.enum(['mesh', 'splat']),
  /** `sha256:<hex>` of the file's bytes: the library key. */
  id: z.string().regex(/^sha256:[0-9a-f]{16,64}$/),
  format: z.enum(['glb', 'gltf', 'obj', 'stl', 'ply-mesh', 'ply-points', 'ply-splat', 'splat']),
  bytes: z.number().int().nonnegative(),
  source: z.enum(ASSET_SOURCES),
  /** Splats only: where the splats are (trimmed), so the stage can size and stand it without reading the file first. */
  bounds: z.object({ min: Vec3, max: Vec3 }).optional(),
});
export const AssetRef = z.discriminatedUnion('kind', [PrimitiveRef, FileRef]);
export type AssetRef = z.infer<typeof AssetRef>;
export type FileAssetRef = z.infer<typeof FileRef>;

/** Props of a placed object entity. `editedBy` is the command that last placed, moved or reshaped it (undo checks it). */
export interface ObjectProps {
  readonly asset: AssetRef;
  readonly x: number;
  readonly y: number;
  /** Largest dimension, metres. */
  readonly size: number;
  /** Turn around the vertical axis, degrees. */
  readonly rotation: number;
  /** Height above the floor, metres. */
  readonly lift: number;
  /** Upside down (many splat tools write y-down). */
  readonly flip: boolean;
  readonly editedBy: string;
}

export interface PlacedObject extends ObjectProps {
  readonly id: string;
  readonly name: string;
}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Placed objects in entity order, with every prop defaulted (journals stay readable when props are added later, R-o). */
export function objectsOf(view: StateView): PlacedObject[] {
  return view.entities({ archetype: OBJECT_ARCHETYPE }).flatMap((e) => {
    const o = asObject(e);
    return o ? [o] : [];
  });
}
export function asObject(e: Entity | undefined): PlacedObject | null {
  if (!e || e.archetype !== OBJECT_ARCHETYPE) return null;
  const a = AssetRef.safeParse(e.props['asset']);
  if (!a.success) return null;
  const p = e.props;
  return {
    id: e.id,
    name: e.label ?? e.id,
    asset: a.data,
    x: num(p['x'], 0),
    y: num(p['y'], 0),
    size: num(p['size'], DEFAULT_SIZE[a.data.kind]),
    rotation: num(p['rotation'], 0),
    lift: num(p['lift'], 0),
    flip: p['flip'] === true,
    editedBy: typeof p['editedBy'] === 'string' ? p['editedBy'] : '',
  };
}
export const objectOf = (view: StateView, id: string): PlacedObject | null => asObject(view.entity(id));

export const onFloor = (p: { x: number; y: number }) => p.x >= FLOOR.x0 && p.x <= FLOOR.x1 && p.y >= FLOOR.y0 && p.y <= FLOOR.y1;

const r = (n: number) => Math.round(n * 100) / 100;
export const objectReasons = {
  offStage: 'That spot is off the stage. Double-click a spot on the floor.',
  tooMany: (max: number) => `The stage holds at most ${max} objects. Remove one first.`,
  nameEmpty: 'Give the object a name.',
  nameTooLong: (max: number) => `An object name can have at most ${max} characters.`,
  sizeRange: `The size must be between ${SIZE_MIN} and ${SIZE_MAX} metres.`,
  liftRange: `The height above the floor must be between 0 and ${LIFT_MAX} metres.`,
  rotationRange: 'The turn must be between -360 and 360 degrees.',
  nothingToChange: 'Nothing to change: give a new size, turn, height or flip.',
  samePlace: (x: number, y: number) => `The object is already at (${r(x)}, ${r(y)}); nothing to change.`,
  undoGone: (name: string) => `${name} is not on the stage any more, so this cannot be undone.`,
  undoLater: (name: string) => `${name} was changed again after this. Undo the later change first.`,
  undoBack: (name: string) => `${name} is already back on the stage.`,
  undoNoDetails: 'The object details were not recorded, so this cannot be undone.',
} as const;
