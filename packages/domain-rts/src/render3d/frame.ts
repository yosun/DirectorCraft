import type * as THREE from 'three';
import type { ArtImage, ArtPack, CreateCanvas } from '../render/canvasTypes';
import type { CameraState, Size } from '../render/camera';
import type { RGB } from '../render/color';
import type { EngineView } from '../render/engineView';
import type { Interpolator } from '../render/interp';
import type { UiState } from '../render/renderer';
import type { RtsTokens } from '../render/tokens';

/**
 * The 3D map is a stack of layers drawn into one three.js scene by `Rts3dRenderer`. Each layer owns its own `THREE.Group`
 * (add it to `ctx.scene` in the factory) and is told once per frame what to show. Layers never talk to each other except
 * through `HeightHolder` (ground height) and `Frame3d`.
 *
 * COORDINATES. World position is in tiles, like everywhere else in domain-rts: (wx, wy) with wy growing south (down the
 * screen in the 2D view). Three.js: X = wx, Y = height above the ground base (up), Z = wy. So a unit at tile (12.5, 8.5)
 * standing on flat ground is at THREE.Vector3(12.5, 0, 8.5). One world unit is one tile. The engine's milli-tiles are
 * divided by 1000 first (`e.x / 1000`); `ctx.interp.pos(e, frame.alpha)` gives the tick-interpolated tile position of a
 * unit or projectile.
 * The camera looks north (toward -Z) from the south, pitched down. It never rolls or yaws, so "up the screen" is still north.
 */

/** Ground height in world units (tiles). `at` is flat 0 until the terrain layer installs the real field. */
export interface HeightHolder {
  /** Height of the ground at a world point (tiles). Bilinear over the vertex grid; flat 0 outside the map. */
  at(wx: number, wy: number): number;
  /** Changes whenever the ground shape changes (a building footprint is not ground; terrain edits are rare). */
  readonly version: number;
  /** Used by the terrain layer only. */
  install(at: (wx: number, wy: number) => number): void;
}

export function createHeightHolder(): HeightHolder {
  let fn: (wx: number, wy: number) => number = () => 0;
  let version = 0;
  return {
    at: (wx, wy) => fn(wx, wy),
    get version() {
      return version;
    },
    install(at) {
      fn = at;
      version++;
    },
  };
}

export interface Layer3dContext {
  readonly engine: EngineView;
  readonly scene: THREE.Scene;
  /** The theme tokens now (colours come from here, never as literals; scripts/check-colors.mjs enforces it). */
  readonly tokens: () => RtsTokens;
  readonly reduced: () => boolean;
  readonly createCanvas: CreateCanvas;
  readonly art?: ArtPack | undefined;
  readonly recolour?: ((img: ArtImage, team: RGB) => ArtImage) | undefined;
  readonly height: HeightHolder;
  readonly interp: Interpolator;
}

export interface Frame3d {
  /** performance.now() of this frame. */
  readonly now: number;
  /** Progress from the previous tick to the current one, 0..1 (0 when reduced motion). Pass to `ctx.interp.pos`. */
  readonly alpha: number;
  readonly tick: number;
  readonly ui: UiState;
  /** The camera store's value: x, y = look-at tile, zoom. */
  readonly camera: CameraState;
  /** CSS px. */
  readonly viewport: Size;
  readonly threeCamera: THREE.PerspectiveCamera;
  /** Seconds since the previous frame, capped at 0.1. */
  readonly dt: number;
  /** Live move / target / bad / alert pings (tiles, `born` on the `now` clock), expiring after ~900 ms. */
  readonly pings?: readonly { readonly x: number; readonly y: number; readonly kind: 'move' | 'target' | 'bad' | 'alert'; readonly born: number }[];
}

/** What the picking code needs to know about one drawn thing. Filled by the entity layer every frame. */
export interface Pickable {
  /** The entity key the surface knows (`entityKey(e)`, e.g. `u12`), the same keys the 2D renderer hands the surface. */
  readonly key: string;
  readonly kind: 'unit' | 'building' | 'resource' | 'corpse' | 'projectile';
  /** Ground point of the feet or footprint centre, in tiles. */
  readonly wx: number;
  readonly wy: number;
  /** Height of the feet above the ground base (air units are lifted). */
  readonly lift: number;
  /** Size of the drawn body in tiles: width across, height up. */
  readonly w: number;
  readonly h: number;
  /** Footprint in tiles (0 for units). */
  readonly fw: number;
  readonly fh: number;
}

export interface Layer3d {
  update(frame: Frame3d): void;
  dispose(): void;
  /** Only the entity layer implements this. */
  pickables?(): readonly Pickable[];
}

export type LayerFactory = (ctx: Layer3dContext) => Layer3d;
